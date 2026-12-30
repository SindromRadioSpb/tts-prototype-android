"""Explicitly enabled outbound-only PC remote reader (R1, volatile pilot).

Separate from loopback Access, never a general HTTP/file/command proxy. Key
material, claimed identity, approved phone pins and sessions live only in RAM.
"""
from collections import deque
import base64
import ctypes
import http.client
import hashlib
import json
import math
import os
from pathlib import Path
from queue import Empty, Full, Queue
import re
import secrets
import ssl
import subprocess
import threading
import time

from remote_router import RemoteRouter,RATES
from remote_vault import RemoteVault, forget_profile

HOST='linguistpro.kolosei.com'
BASE='/api/knowledge-remote/v1/pc/'
ROUTES={'claim-start','claim-approve','poll','event','revoke','restore-challenge','restore','suspend','file-open','file-put','file-cancel'}
MAX_HTTP=2*1024*1024
MAX_OUT=256*1024
POLL_WAIT_VERSION=1
POLL_WAIT_MS=2500
ACTIVE_FILE_WAIT_MS=1000
CONTROL_ACK_TIMEOUT=5
POLL_HTTP_TIMEOUT=8
MIN_EMPTY_POLL_SECONDS=1
MAX_POLL_RATE_RETRIES=3
MAX_POLL_RATE_WAIT=120
MAX_RESTORE_ATTEMPTS=6
MAX_RESTORE_WAIT=120
MAX_FILE_WIRE=2100000
FILE_IPC=4*1024*1024
KEY_ID=re.compile(r'[a-f0-9]{32}\Z')
HASH=re.compile(r'[a-f0-9]{64}\Z')
SAS=re.compile(r'[0-9A-F]{16}\Z')


def valid_id(value):return isinstance(value,str) and KEY_ID.fullmatch(value) is not None


def exact(obj,keys):return isinstance(obj,dict) and set(obj)==set(keys)


def strict_json(raw):
    def object_hook(items):
        result={}
        for key,value in items:
            if key in result:raise ValueError('invalid')
            result[key]=value
        return result
    def invalid(_):raise ValueError('invalid')
    return json.loads(raw,object_pairs_hook=object_hook,parse_constant=invalid)


def compact(data):return json.dumps(data,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf8')


def windows_input_desktop():
    """Fail closed when Windows is locked, switched or desktop inaccessible."""
    if os.name!='nt':return False
    handle=None
    try:
        u=ctypes.windll.user32
        u.OpenInputDesktop.restype=ctypes.c_void_p
        u.OpenInputDesktop.argtypes=[ctypes.c_ulong,ctypes.c_int,ctypes.c_ulong]
        u.GetUserObjectInformationW.argtypes=[ctypes.c_void_p,ctypes.c_int,ctypes.c_void_p,ctypes.c_ulong,ctypes.c_void_p]
        u.CloseDesktop.argtypes=[ctypes.c_void_p]
        handle=u.OpenInputDesktop(0,False,0x0001)
        if not handle:return False
        name=ctypes.create_unicode_buffer(128);needed=ctypes.c_ulong()
        ok=u.GetUserObjectInformationW(handle,2,name,ctypes.sizeof(name),ctypes.byref(needed))
        return bool(ok and name.value.casefold()=='default')
    except (OSError,AttributeError):return False
    finally:
        if handle:ctypes.windll.user32.CloseDesktop(handle)


def production_transport(path,body,headers):
    if not path.startswith(BASE) or path[len(BASE):] not in ROUTES or len(body)>(MAX_FILE_WIRE if path==BASE+'file-put' else MAX_OUT):raise ValueError('invalid')
    # Fixed host, ordinary certificate/hostname validation, no proxy/redirect
    # handling, no URL or endpoint address supplied by browser/relay payloads.
    ctx=ssl.create_default_context();ctx.minimum_version=ssl.TLSVersion.TLSv1_2
    conn=http.client.HTTPSConnection(HOST,443,timeout=POLL_HTTP_TIMEOUT if path==BASE+'poll' and body!=b'{}' else 24,context=ctx)
    try:
        conn.request('POST',path,body,headers)
        response=conn.getresponse()
        data=response.read(MAX_HTTP+1)
        if len(data)>MAX_HTTP:raise ValueError('invalid')
        return response.status,data
    finally:conn.close()


class RemoteError(Exception):
    def __init__(self,status=0):super().__init__('remote-unavailable');self.status=status


class PollRate(RemoteError):
    # Only a verified exact pre-mutation rate response on the poll route.
    def __init__(self,retry_after_ms):
        super().__init__(429);self.retry_after_ms=retry_after_ms


class RestoreRetry(RemoteError):
    def __init__(self,retry_after_ms):super().__init__(503);self.retry_after_ms=retry_after_ms


class RestoreRevoked(RemoteError):
    """Positive retained durable revocation, bound to this fresh signed request."""
    def __init__(self):super().__init__(410)


class CryptoProcess:
    def __init__(self):
        path=Path(__file__).with_name('remote_crypto.cjs')
        self.proc=subprocess.Popen(['node',str(path)],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                                  text=True,encoding='utf8',bufsize=1,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
        self.responses=Queue(maxsize=1)
        def read():
            for line in self.proc.stdout:
                try:self.responses.put_nowait(line)
                except Full:break
            try:self.responses.put_nowait(None)
            except Full:pass
        threading.Thread(target=read,daemon=True).start()

    def call(self,action,**data):
        if self.proc.poll() is not None:raise RemoteError()
        line=compact(dict(action=action,**data)).decode('utf8')
        cap=FILE_IPC if action in ('file-batch','file-pop') else 2*1024*1024
        if len(line)>cap:raise RemoteError()
        try:
            self.proc.stdin.write(line+'\n');self.proc.stdin.flush()
            response=self.responses.get(timeout=10)
            if response is None or len(response)>cap:raise RemoteError()
            value=strict_json(response)
            if not isinstance(value,dict) or value.get('ok') is not True or not isinstance(value.get('result'),dict):raise ValueError('invalid')
            return value['result']
        except (OSError,Empty):raise RemoteError() from None

    def close(self):
        try:self.proc.terminate();self.proc.wait(timeout=2)
        except (OSError,subprocess.TimeoutExpired):
            try:self.proc.kill()
            except OSError:pass
        for stream in (self.proc.stdin,self.proc.stdout):
            try:stream.close()
            except OSError:pass


class RemoteWorker:
    """No network requests/process creation until explicit enable()."""
    def __init__(self,library,transport=None,desktop_unlocked=None,vault_factory=None):
        self.library=library
        self.transport=transport or production_transport
        self.desktop_unlocked=desktop_unlocked or windows_input_desktop
        self.vault_factory=vault_factory or RemoteVault
        self.resume_existing_only=False;self.resume_pcId=None;self.remember=False;self.allow_locked=False;self.allow_render=False;self.render_epoch=0;self.allow_file=False;self.file_epoch=0;self.file_active=None;self.forget_requested=False;self.vault=None;self.pending_identity=None
        self.lock=threading.RLock();self.stop=threading.Event();self.thread=None
        self.commands=Queue(maxsize=16);self.urgent_commands=Queue(maxsize=8);self.shutdown_done=threading.Event();self.shutdown_confirmed=False
        self.state='off';self.last_error=None;self.pcId=self.claimId=self.claimSecret=None;self.claimPending=False;self.claim_approving=False;self.claim_until=None
        self.claimed=False;self.account=self.profile=self.local_key=None;self.generation=None
        self.pairs={};self.phones=set();self.blocked=set();self.sessions={};self.seen_sessions=set();self.seen_pairs=set()
        self.crypto=None
        self.poll_wait_version=0
        self.rate={name:deque() for name in RATES}

    def _binding(self,require_live=False):
        access=self.library.access
        with access.lock:
            if not access.account or not access.public_key:raise ValueError('unavailable')
            if not HASH.fullmatch(access.account) or not valid_id(access.profile_id):raise ValueError('unavailable')
            if require_live and not any(v[0]>access.clock() for v in access.sessions.values()):raise ValueError('unavailable')
            return access.account,access.profile_id,access.public_key

    def _enabled(self):
        if self.stop.is_set() or (not self.desktop_unlocked() and not (self.allow_locked and self.claimed)):return False
        try:return self._binding()==(self.account,self.profile,self.local_key)
        except ValueError:return False

    @staticmethod
    def _record_scope(record):
        return (record.get('allowLocked',False) is True,record.get('allowRender',False) is True,record.get('allowFile',False) is True)

    def _existing_record(self,binding):
        account,profile,key=binding;keyhash=hashlib.sha256(key.encode('utf8')).hexdigest()
        vault=self.vault_factory(self.library.folder,account,profile,keyhash)
        record=vault.load()
        if (not record or record.get('accountBinding')!=account or record.get('profileId')!=profile or
                record.get('localKeyHash')!=keyhash or not valid_id(record.get('pcId')) or
                not isinstance(record.get('pins'),list) or not record['pins']):raise ValueError('unavailable')
        return vault,record

    def can_resume_existing(self):
        if not self.desktop_unlocked():return False
        try:self._existing_record(self._binding());return True
        except (ValueError,OSError):return False

    def resume_existing(self):
        # Explicit one-shot upgrade handoff. No browser session needed only
        # when local owner/key binding and existing DPAPI-approved pins match.
        with self.lock:
            if self.thread and self.thread.is_alive():raise ValueError('busy')
            if not self.desktop_unlocked():raise ValueError('unavailable')
            binding=self._binding();vault,record=self._existing_record(binding)
            scope=self._record_scope(record);pcId=record['pcId'];del record
            self._start_locked(binding,True,*scope,existing_only=True,expected_pc=pcId,vault=vault)

    def enable(self,remember=False,allow_locked=False,allow_render=False,allow_file=False):
        with self.lock:
            if self.thread and self.thread.is_alive():raise ValueError('busy')
            if not self.desktop_unlocked():raise ValueError('unavailable')
            if type(remember) is not bool or type(allow_locked) is not bool or type(allow_render) is not bool or type(allow_file) is not bool:raise ValueError('invalid')
            try:binding=self._binding(True)
            except ValueError:
                if not remember:raise
                # Explicit manual resume without live browser may only retain or
                # reduce the saved permissions, never enroll or widen scope.
                binding=self._binding();vault,record=self._existing_record(binding)
                if any(requested and not prior for requested,prior in zip((allow_locked,allow_render,allow_file),self._record_scope(record))):raise ValueError('unavailable')
                self._start_locked(binding,True,allow_locked,allow_render,allow_file,existing_only=True,expected_pc=record['pcId'],vault=vault);return
            self._start_locked(binding,remember,allow_locked,allow_render,allow_file)

    def _start_locked(self,binding,remember,allow_locked,allow_render,allow_file,existing_only=False,expected_pc=None,vault=None):
        self.account,self.profile,self.local_key=binding
        self.resume_existing_only=existing_only;self.resume_pcId=expected_pc
        self.remember=remember;self.allow_locked=allow_locked;self.allow_render=allow_render;self.render_epoch+=1;self.allow_file=allow_file;self.file_epoch+=1;self.file_active=None;self.forget_requested=False
        self.vault=(vault or self._vault()) if remember else None;self.pending_identity=None;self.persisted_generation=None
        self.poll_wait_version=0
        self.stop.clear();self.commands=Queue(maxsize=16);self.urgent_commands=Queue(maxsize=8);self.shutdown_done.clear();self.shutdown_confirmed=False;self.state='restoring' if existing_only else 'starting';self.last_error=None
        self.pcId=self.claimId=self.claimSecret=None;self.claimPending=self.claimed=False;self.claim_approving=False;self.claim_until=None
        self.generation=None;self.pairs.clear();self.phones.clear();self.blocked.clear();self.sessions.clear();self.seen_sessions.clear();self.seen_pairs.clear()
        for q in self.rate.values():q.clear()
        self.thread=threading.Thread(target=self._run,daemon=True);self.thread.start()

    def _expire_claim_locked(self):
        # This is the same claim deadline as the worker loop, never a UI timer.
        if self.state=='claim' and not self.claimed and self.claim_until is not None and time.monotonic()>=self.claim_until:
            self.state='expired';self.claimSecret=None;self.claimPending=False;self.claim_approving=False;self.stop.set()
            return True
        return False

    def _claim_available_locked(self):
        self._expire_claim_locked()
        return bool(self.state=='claim' and not self.stop.is_set() and not self.claimed and self.claimSecret and self.claim_until is not None and time.monotonic()<self.claim_until)

    def claim_data(self):
        # Only the explicit copy action needs the private enrollment payload.
        # General launcher status deliberately excludes it.
        with self.lock:
            if not self._claim_available_locked() or self.claimPending or self.claim_approving:return None
            return dict(pcId=self.pcId,claimId=self.claimId,claimSecret=self.claimSecret,claimMillis=max(0,int((self.claim_until-time.monotonic())*1000)))

    def can_enable(self,remember=False):
        if not self.desktop_unlocked():return False
        try:self._binding(True);return True
        except ValueError:return bool(remember and self.can_resume_existing())

    def snapshot(self):
        with self.lock:
            available=self._claim_available_locked()
            seconds=max(0,math.ceil(self.claim_until-time.monotonic())) if available else 0
            return dict(state=self.state,error=self.last_error,closing=bool(self.thread and self.thread.is_alive() and self.stop.is_set()),pcId=self.pcId,claimId=self.claimId,claimSecret=None,
                        claimAvailable=available,claimCopyAllowed=available and not self.claimPending and not self.claim_approving,claimApproving=available and self.claim_approving,claimSeconds=seconds,canEnable=self.can_enable() if self.state in ('off','expired') else False,canResume=self.can_resume_existing() if self.state in ('off','expired') else False,
                        claimPending=self.claimPending and available,remember=self.remember,restoredOnly=self.resume_existing_only,allowLocked=self.allow_locked,allowRender=self.allow_render,allowFile=self.allow_file,pairs=[dict(pairId=key,phoneId=value['phoneId'],sas=value.get('sas'),approved=value.get('local',False))
                          for key,value in self.pairs.items()],phones=sorted(self.phones))

    def _render_consent(self,phone,generation):
        if (self.allow_render and self._enabled() and self.claimed and phone in self.phones and
                phone not in self.blocked and generation==self.generation):return self.render_epoch
        return False

    def remembered_locked_allowed(self):
        try:
            account,profile,key=self._binding()
            record=self.vault_factory(self.library.folder,account,profile,hashlib.sha256(key.encode('utf8')).hexdigest()).load()
            return bool(record and record.get('allowLocked',False) is True)
        except (ValueError,OSError):return False

    def remembered_render_allowed(self):
        try:
            account,profile,key=self._binding()
            record=self.vault_factory(self.library.folder,account,profile,hashlib.sha256(key.encode('utf8')).hexdigest()).load()
            return bool(record and record.get('allowRender',False) is True)
        except (ValueError,OSError):return False

    def set_render_allowed(self,allowed):
        with self.lock:
            if type(allowed) is not bool or (allowed and not self.desktop_unlocked()) or not self._enabled():raise ValueError('unavailable')
            if allowed and not self.allow_render and self.resume_existing_only:self._binding(True)
            self.allow_render=allowed;self.render_epoch+=1
            for session in list(self.sessions.values()):session['router'].cancel_original()
            if self.remember and self.claimed and self.vault:
                try:
                    record=self.vault.load()
                    if not record:raise ValueError('unavailable')
                    record['allowRender']=allowed;self.vault.save(record)
                except (ValueError,OSError):
                    self.allow_render=False;self.render_epoch+=1;self.disable(forget=True,wait=False);raise ValueError('unavailable') from None

    def _file_consent(self,phone,generation):
        if (self.allow_file and self._enabled() and self.claimed and phone in self.phones and phone not in self.blocked and generation==self.generation):return self.file_epoch
        return False

    def remembered_file_allowed(self):
        try:
            account,profile,key=self._binding()
            record=self.vault_factory(self.library.folder,account,profile,hashlib.sha256(key.encode('utf8')).hexdigest()).load()
            return bool(record and record.get('allowFile',False) is True)
        except (ValueError,OSError):return False

    def set_file_allowed(self,allowed):
        completion=None
        with self.lock:
            if type(allowed) is not bool or (allowed and not self.desktop_unlocked()) or not self._enabled():raise ValueError('unavailable')
            if allowed and not self.allow_file and self.resume_existing_only:self._binding(True)
            self.allow_file=allowed;self.file_epoch+=1
            for session in list(self.sessions.values()):session['router'].cancel_file()
            if self.remember and self.claimed and self.vault:
                try:
                    record=self.vault.load()
                    if not record:raise ValueError('unavailable')
                    record['allowFile']=allowed;self.vault.save(record)
                except (ValueError,OSError):
                    self.allow_file=False;self.file_epoch+=1;self.disable(forget=True,wait=False);raise ValueError('unavailable') from None
            a=self.file_active
            if a and a.get('opened') and self.thread and self.thread.is_alive() and self.thread is not threading.current_thread():
                completion={'event':threading.Event(),'ok':False}
                self._queue('file-cancel-local',route=self._file_route(a),completion=completion)
        if completion and (not completion['event'].wait(CONTROL_ACK_TIMEOUT) or not completion['ok']):raise ValueError('unavailable')

    def _commands_empty(self):return self.commands.empty() and self.urgent_commands.empty()

    def _queue(self,action,**kwargs):
        if self.stop.is_set() or self.state=='off':raise ValueError('unavailable')
        target=self.urgent_commands if action in ('revoke-phone','file-cancel-local') and self.thread and self.thread.is_alive() else self.commands
        try:target.put_nowait((action,kwargs))
        except Full:raise ValueError('busy') from None

    def approve_claim(self):
        with self.lock:
            if not self.desktop_unlocked() or not self._claim_available_locked() or not self.claimPending:raise ValueError('unavailable')
            self._queue('claim-approve');self.claimPending=False;self.claim_approving=True

    def approve_pair(self,pairId,typed_sas):
        with self.lock:
            p=self.pairs.get(pairId)
            if not self.desktop_unlocked() or not p or not p.get('sas') or p.get('local'):raise ValueError('unavailable')
            code=''.join(str(typed_sas).upper().split())
            if not SAS.fullmatch(code) or not secrets.compare_digest(p['sas'],code):
                p['attempts']=p.get('attempts',0)+1
                if p['attempts']>=3:self._queue('pair-reject',pairId=pairId);p['local']=True
                raise ValueError('invalid')
            self._queue('local-confirm',pairId=pairId,sas=code);p['local']=True

    def reject_pair(self,pairId):
        with self.lock:
            if pairId not in self.pairs:raise ValueError('unavailable')
            self._queue('pair-reject',pairId=pairId);self.pairs[pairId]['local']=True

    def revoke_phone(self,phoneId):
        with self.lock:
            if phoneId not in self.phones:raise ValueError('unavailable')
            # Local denial is immediate even if worker is busy searching.
            self.blocked.add(phoneId);self.phones.discard(phoneId)
            for session in list(self.sessions.values()):
                if session['phoneId']==phoneId:
                    session['router'].cancel_original();session['router'].cancel_file();session['router'].cancel_document()
            if self.remember and self.vault:
                try:
                    record=self.vault.load()
                    if not record:raise ValueError('unavailable')
                    record['pins']=[p for p in record['pins'] if p['phoneId']!=phoneId]
                    self.vault.save(record)
                except (ValueError,OSError):
                    self.disable(forget=True,wait=False);raise ValueError('unavailable') from None
            completion={'event':threading.Event(),'ok':False}
            self._queue('revoke-phone',phoneId=phoneId,completion=completion)
            live=bool(self.thread and self.thread.is_alive() and self.thread is not threading.current_thread())
        # Local denial preceded this wait. Successful return means relay
        # confirmed revocation, not merely that a command was enqueued.
        if live and (not completion['event'].wait(CONTROL_ACK_TIMEOUT) or not completion['ok']):raise ValueError('unavailable')

    def _vault(self):
        keyhash=hashlib.sha256(self.local_key.encode('utf8')).hexdigest()
        return self.vault_factory(self.library.folder,self.account,self.profile,keyhash)

    def has_remembered_grant(self):
        try:
            account,profile,key=self._binding()
            return self.vault_factory(self.library.folder,account,profile,hashlib.sha256(key.encode('utf8')).hexdigest()).exists()
        except (ValueError,OSError):return False

    def disable(self,forget=False,wait=True):
        self.stop.set()
        with self.lock:
            need_ack=bool(self.file_active or self.sessions)
            live=bool(self.thread and self.thread.is_alive() and self.thread is not threading.current_thread())
            self.forget_requested=self.forget_requested or bool(forget)
            self.state='off';self.claimSecret=None;self.claimPending=False;self.claim_approving=False;self.claim_until=None
            self.allow_render=False;self.render_epoch+=1;self.allow_file=False;self.file_epoch+=1
            for session in list(self.sessions.values()):session['router'].cancel_original();session['router'].cancel_file();session['router'].cancel_document()
            self.pairs.clear();self.phones.clear()
            if forget and self.vault:self.vault.forget()
        # Bounded wait only for active sessions/transfers; all local permissions
        # are already off. An unconfirmed server stop is not reported as success.
        if wait and live and need_ack:return bool(self.shutdown_done.wait(CONTROL_ACK_TIMEOUT) and self.shutdown_confirmed)
        return True

    def forget_saved(self):
        # Explicit UI action. Seal deletion/tombstone first, then best-effort
        # signed durable revocation; no local grant survives a network failure.
        with self.lock:
            if self.thread and self.thread.is_alive():
                if self.vault is None and self.has_remembered_grant():
                    self.vault=self._vault();self.vault.forget()
                self.disable(forget=True,wait=False);return
            try:
                self.account,self.profile,self.local_key=self._binding()
                vault=self._vault();self.vault=vault
                if not vault.exists():return
                try:record=vault.load()
                except (ValueError,OSError):record=None
                vault.forget()
            except (ValueError,OSError):
                if (self.library.folder/'remote-trust.dpapi').exists():forget_profile(self.library.folder)
                return
            if not record or not self.desktop_unlocked():return
            self.pcId=record['pcId'];self.forget_requested=True
            def revoke():
                try:
                    self.crypto=CryptoProcess();self.crypto.call('restore',**{k:record[k] for k in ('pcId','profileId','accountBinding','publicKey','privateKeyDer','pins')})
                    body=self._restore_body(record['generation'])
                    self._post('revoke',body)
                except Exception:pass
                finally:
                    if self.crypto:self.crypto.close();self.crypto=None
                    with self.lock:self.pcId=None;self.account=self.profile=self.local_key=None
            self.thread=threading.Thread(target=revoke,daemon=True);self.thread.start()

    def join(self,timeout=3):
        if self.thread and self.thread is not threading.current_thread():self.thread.join(timeout)

    def _post(self,route,data):
        if route not in ROUTES:raise RemoteError()
        path=BASE+route;body=compact(data)
        if len(body)>MAX_OUT:raise RemoteError()
        proof=self.crypto.call('pop',path=path,raw=body.decode('utf8'))
        headers={'Content-Type':'application/json','Cache-Control':'no-store','Accept':'application/json',
                 'X-LP-PC-ID':self.pcId,'X-LP-PC-TS':proof['ts'],'X-LP-PC-Nonce':proof['nonce'],'X-LP-PC-Sig':proof['sig']}
        try:status,raw=self.transport(path,body,headers)
        except (OSError,ValueError,http.client.HTTPException,TimeoutError):raise RemoteError() from None
        if route in ('restore-challenge','restore') and status in (410,503) and isinstance(raw,bytes) and len(raw)<=2048:
            try:evidence=strict_json(raw)
            except (ValueError,TypeError,UnicodeError):evidence=None
            if (status==503 and exact(evidence,('ok','error','restartChallenge','retryAfterMs')) and evidence['ok'] is False and
                    evidence['error']=='KR_RESTORE_RETRY' and evidence['restartChallenge'] is True and
                    type(evidence['retryAfterMs']) is int and 1000<=evidence['retryAfterMs']<=60000):
                raise RestoreRetry(evidence['retryAfterMs'])
            if (status==410 and exact(evidence,('ok','error','pcId','profileId','accountBinding','generation','nonce')) and
                    evidence['ok'] is False and evidence['error']=='KR_REVOKED' and
                    evidence['pcId']==data.get('pcId')==self.pcId and evidence['profileId']==data.get('profileId')==self.profile and
                    evidence['accountBinding']==data.get('accountBinding')==self.account and evidence['nonce']==proof['nonce'] and
                    type(evidence['generation']) is int and type(data.get('generation')) is int and data['generation']<evidence['generation']<=2**53-1):
                raise RestoreRevoked()
        if status==429 and route=='poll' and isinstance(raw,bytes) and len(raw)<=1024:
            try:rate=strict_json(raw)
            except (ValueError,TypeError,UnicodeError):rate=None
            if (exact(rate,('ok','error','retryAfterMs','retrySafe')) and rate['ok'] is False and rate['error']=='KR_RATE' and
                    rate['retrySafe'] is True and type(rate['retryAfterMs']) is int and 1000<=rate['retryAfterMs']<=60000):
                raise PollRate(rate['retryAfterMs'])
        if status!=200:raise RemoteError(status)
        if not isinstance(raw,bytes) or len(raw)>MAX_HTTP:raise RemoteError()
        result=strict_json(raw)
        if not isinstance(result,dict) or result.get('ok') is not True:raise RemoteError()
        return result

    def _event(self,kind,phoneId,payload,pairId=None,sessionId=None,requestId=None):
        if not self._enabled():raise ValueError('unavailable')
        data=dict(kind=kind,pcId=self.pcId,phoneId=phoneId,payload=payload)
        if pairId:data['pairId']=pairId
        if sessionId:data['sessionId']=sessionId
        if requestId:data['requestId']=requestId
        return self._post('event',data)

    def _drop_session(self,sessionId,notify_file=True):
        if self.file_active and self.file_active['sessionId']==sessionId:self._drop_file(notify=notify_file)
        session=self.sessions.pop(sessionId,None)
        if session:session['router'].close()
        self.crypto.call('session-drop',sessionId=sessionId)

    def _drop_sessions(self,notify_file=True):
        self._drop_file(notify=notify_file)
        for session in self.sessions.values():session['router'].close()
        self.sessions.clear()
        self.crypto.call('drop-sessions')
        with self.lock:self.pairs.clear()

    def _pin(self,result):
        if result.get('pinned'):
            phone=result.get('phoneId')
            with self.lock:
                if phone not in self.blocked:self.phones.add(phone)
                for key,p in list(self.pairs.items()):
                    if p['phoneId']==phone:self.pairs.pop(key,None)
            self._persist_pins()

    def _command(self,action,args):
        if action=='claim-approve':
            with self.lock:
                if not self.desktop_unlocked() or not self._claim_available_locked() or not self.claimId:return
            reply=self._post('claim-approve',{'claimId':self.claimId})
            if reply.get('accountBinding')!=self.account or type(reply.get('generation')) is not int or reply['generation']<1:raise RemoteError()
            self.generation=reply['generation']
            with self.lock:
                if self.stop.is_set() or self._expire_claim_locked():return
                self.claimed=True;self.claimSecret=None;self.claim_until=None;self.claim_approving=False
                self.poll_wait_version=POLL_WAIT_VERSION if type(reply.get('pollWaitVersion')) is int and reply['pollWaitVersion']==POLL_WAIT_VERSION else 0
                if self.remember:
                    try:
                        ident=self.pending_identity
                        record=dict(version=1,pcId=self.pcId,profileId=self.profile,accountBinding=self.account,
                            localKeyHash=hashlib.sha256(self.local_key.encode('utf8')).hexdigest(),publicKey=ident['publicKey'],
                            privateKeyDer=ident['privateKeyDer'],generation=self.generation,pins=[],allowLocked=self.allow_locked,allowRender=self.allow_render,allowFile=self.allow_file)
                        self.vault.save(record,new_grant=True)
                    except (ValueError,OSError,KeyError,TypeError):
                        self.last_error='vault';self.disable(forget=True);raise RemoteError() from None
                self.pending_identity=None;self.state='ready'
        elif action in ('local-confirm','pair-reject'):
            pairId=args['pairId']
            with self.lock:p=self.pairs.get(pairId)
            if not p:return
            if action=='local-confirm':
                if not self.desktop_unlocked():return
                result=self.crypto.call(action,**args)
                self._event('pc-confirm',p['phoneId'],{'signature':result['signature']},pairId=pairId)
                self._pin(result)
            else:
                self.crypto.call(action,**args)
                self._event('pair-reject',p['phoneId'],{},pairId=pairId)
                with self.lock:self.pairs.pop(pairId,None)
        elif action=='revoke-phone':
            phone=args['phoneId'];completion=args.get('completion');confirmed=False
            try:
                self.crypto.call('drop-phone',phoneId=phone)
                # The relay revocation destroys any already buffered batch.
                # Send before redundant local file-cancel to minimize exposure.
                response=self._post('revoke',{'phoneId':phone})
                if type(response.get('generation')) is not int or response['generation']<self.generation:raise RemoteError()
                self.generation=response['generation'];confirmed=True
                self._drop_sessions(notify_file=False);self._persist_pins()
            finally:
                if not confirmed:self._drop_sessions()
                if completion:completion['ok']=confirmed;completion['event'].set()
        elif action=='file-cancel-local':
            route=args['route'];completion=args['completion'];confirmed=False
            try:
                a=self.file_active
                if a and a['transferId']==route['transferId']:self._drop_file(notify=False)
                try:self._post('file-cancel',route);confirmed=True
                except RemoteError as exc:
                    if exc.status==404:confirmed=True  # exact slot no longer exists
                    else:raise
            finally:completion['ok']=confirmed;completion['event'].set()

    def _route(self,p):
        if p.get('pcId')!=self.pcId or not valid_id(p.get('phoneId')):raise ValueError('invalid')

    def _context(self,p,key):
        self._route(p)
        if not valid_id(p.get(key)) or p.get('accountBinding')!=self.account or p.get('profileId')!=self.profile or type(p.get('generation')) is not int or p['generation']!=self.generation:raise ValueError('invalid')
        return {k:p[k] for k in ('accountBinding','pcId','profileId','phoneId',key,'generation')}

    def _consume(self,event):
        if not exact(event,('eventId','kind','payload')) or not isinstance(event['payload'],dict):raise ValueError('invalid')
        kind,p=event['kind'],event['payload']
        if kind=='claim':
            if not self.desktop_unlocked():return
            if not exact(p,('claimId','accountBinding')) or p['claimId']!=self.claimId or p['accountBinding']!=self.account or self.claimed:raise ValueError('invalid')
            with self.lock:
                if not self._claim_available_locked() or self.claim_approving:return
                self.claimPending=True
            return
        if not self.claimed:raise ValueError('invalid')
        if kind=='revoked':
            phone=p.get('phoneId')
            if not valid_id(phone):raise ValueError('invalid')
            self.crypto.call('drop-phone',phoneId=phone)
            with self.lock:self.phones.discard(phone);self.blocked.add(phone)
            self._drop_sessions();self._persist_pins();return
        self._route(p)
        phone=p['phoneId']
        if phone in self.blocked:return
        if kind in ('pair-start','phone-reveal','phone-confirm') and not self.desktop_unlocked():
            pid=p.get('pairId')
            if valid_id(pid):
                self.crypto.call('pair-reject',pairId=pid)
                with self.lock:self.pairs.pop(pid,None)
                self._event('pair-reject',phone,{},pairId=pid)
            return
        if kind=='pair-start':
            if not exact(p,('pcId','profileId','accountBinding','phoneId','pairId','phoneSigningKey','phoneCommit','generation')):raise ValueError('invalid')
            ctx=self._context(p,'pairId');pid=p['pairId']
            if not isinstance(p['phoneCommit'],str) or not HASH.fullmatch(p['phoneCommit']):raise ValueError('invalid')
            with self.lock:
                if len(self.pairs)>=4 or len(self.phones)>=3 or phone in self.phones or pid in self.seen_pairs or len(self.seen_pairs)>=256:raise ValueError('busy')
                self.seen_pairs.add(pid)
            result=self.crypto.call('pair-start',ctx=ctx,phoneSigningKey=p['phoneSigningKey'],phoneCommit=p['phoneCommit'])
            self._event('pc-commit',phone,result,pairId=pid)
            with self.lock:self.pairs[pid]={'phoneId':phone,'until':time.monotonic()+120}
        elif kind in ('phone-reveal','phone-confirm'):
            pid=p.get('pairId');pair=self.pairs.get(pid)
            if not pair or pair['phoneId']!=phone or pair['until']<=time.monotonic():raise ValueError('invalid')
            if kind=='phone-reveal':
                if not exact(p,('pcId','phoneId','pairId','ephemeralPub','salt')):raise ValueError('invalid')
                result=self.crypto.call('pair-reveal',pairId=pid,ephemeralPub=p['ephemeralPub'],salt=p['salt'])
                code=result.get('sas')
                if not isinstance(code,str) or not SAS.fullmatch(code):raise ValueError('invalid')
                self._event('pc-reveal',phone,{'ephemeralPub':result['ephemeralPub'],'salt':result['salt']},pairId=pid)
                with self.lock:pair['sas']=code
            else:
                if not exact(p,('pcId','phoneId','pairId','signature')):raise ValueError('invalid')
                self._pin(self.crypto.call('phone-confirm',pairId=pid,signature=p['signature']))
        elif kind=='pair-cancel':
            if not exact(p,('pcId','phoneId','pairId')):raise ValueError('invalid')
            pid=p['pairId'];pair=self.pairs.get(pid)
            if pair and pair['phoneId']==phone:
                self.crypto.call('pair-reject',pairId=pid)
                with self.lock:self.pairs.pop(pid,None)
        elif kind=='session-start':
            if not exact(p,('pcId','profileId','accountBinding','phoneId','sessionId','ephemeralPub','phoneNonce','phoneSig','expiresAt','generation')):raise ValueError('invalid')
            ctx=self._context(p,'sessionId');sid=p['sessionId']
            if phone not in self.phones or len(self.sessions)>=8 or sid in self.seen_sessions or len(self.seen_sessions)>=2048:raise ValueError('invalid')
            self.seen_sessions.add(sid)
            expires=p['expiresAt'];now=int(time.time())
            if type(expires) is not int or not now<expires<=now+600:raise ValueError('invalid')
            result=self.crypto.call('session-start',ctx=ctx,ephemeralPub=p['ephemeralPub'],phoneNonce=p['phoneNonce'],phoneSig=p['phoneSig'],expiresAt=expires)
            self._event('session-accept',phone,result,sessionId=sid)
            self.sessions[sid]={'phoneId':phone,'generation':self.generation,'until':expires,'last':time.monotonic(),'router':RemoteRouter(self.library,sid,render_allowed=lambda phone=phone,generation=self.generation:self._render_consent(phone,generation),file_allowed=lambda phone=phone,generation=self.generation:self._file_consent(phone,generation),session_expires=lambda expires=expires:expires,document_allowed=lambda phone=phone,generation=self.generation,expires=expires:bool(self._enabled() and phone in self.phones and phone not in self.blocked and generation==self.generation and time.time()<expires)),'seen':set()}
        elif kind=='session-end':
            if not exact(p,('pcId','phoneId','sessionId')):raise ValueError('invalid')
            sid=p['sessionId'];session=self.sessions.get(sid)
            if session and session['phoneId']==phone:self._drop_session(sid)
        elif kind in ('file-ready','file-ack','file-cancel'):self._file_event(kind,p)
        elif kind=='request':self._request(p)
        else:raise ValueError('invalid')

    def _file_route(self,a):
        return {k:a[k] for k in ('phoneId','sessionId','transferId')}|{'pcId':self.pcId}

    def _drop_file(self,notify=True):
        a=self.file_active;self.file_active=None
        if not a:return
        session=self.sessions.get(a['sessionId'])
        if session:session['router'].cancel_file()
        if self.crypto:
            try:self.crypto.call('file-drop',sessionId=a['sessionId'],transferId=a['transferId'])
            except Exception:pass
        if notify and a.get('opened') and self.crypto:
            try:self._post('file-cancel',self._file_route(a))
            except Exception:pass

    def _file_event(self,kind,p):
        keys=('pcId','phoneId','sessionId','transferId')+ (('nextIndex',) if kind=='file-ack' else ())
        if not exact(p,keys):raise ValueError('invalid')
        a=self.file_active
        if not a or not a.get('opened') or any(p[k]!=self._file_route(a)[k] for k in ('pcId','phoneId','sessionId','transferId')):raise ValueError('invalid')
        if kind=='file-cancel':self._drop_file(notify=False);return
        s=self.sessions.get(a['sessionId'])
        if not s or not self._file_consent(a['phoneId'],s['generation']):self._drop_file();return
        if kind=='file-ready':
            if a.get('ready'):self._drop_file();return
            a['ready']=True;a['last']=time.monotonic();return
        if type(p['nextIndex']) is not int or a.get('pending')!=p['nextIndex']:self._drop_file();return
        try:done=s['router'].file_acked(a['transferId'],p['nextIndex'])
        except (ValueError,OSError):self._drop_file();return
        a['index']=p['nextIndex'];a['pending']=None;a['last']=time.monotonic()
        if done:self._drop_file(notify=False)

    def _put_file(self,body64,allowed):
        if not isinstance(body64,str) or len(body64)>2800000:raise RemoteError()
        try:body=base64.b64decode(body64+'='*((-len(body64))%4),altchars=b'-_',validate=True)
        except Exception:raise RemoteError() from None
        if not 66<len(body)<=MAX_FILE_WIRE or base64.urlsafe_b64encode(body).decode().rstrip('=')!=body64:raise RemoteError()
        path=BASE+'file-put';proof=self.crypto.call('file-pop',path=path,body=body64)
        headers={'Content-Type':'application/octet-stream','Cache-Control':'no-store','Accept':'application/json','X-LP-PC-ID':self.pcId,'X-LP-PC-TS':proof['ts'],'X-LP-PC-Nonce':proof['nonce'],'X-LP-PC-Sig':proof['sig']}
        if not allowed():raise ValueError('unavailable')
        try:status,raw=self.transport(path,body,headers)
        except (OSError,ValueError,http.client.HTTPException,TimeoutError):raise RemoteError() from None
        if status!=200 or not isinstance(raw,bytes) or len(raw)>MAX_HTTP:raise RemoteError(status)
        result=strict_json(raw)
        if not isinstance(result,dict) or result.get('ok') is not True:raise RemoteError()
        return result

    def _drive_file(self):
        a=self.file_active
        if not a:return
        s=self.sessions.get(a['sessionId'])
        allowed=lambda:bool(s and self.file_active is a and s['router'].file_transfer and self._file_consent(a['phoneId'],s['generation'])==a['consent'] and time.time()<s['until'])
        if not allowed() or time.monotonic()-a['last']>=60:self._drop_file();return
        if not a.get('ready') or a.get('pending') is not None:return
        try:
            frames=s['router'].next_file_batch(a['transferId'],a['index'])
            if not allowed():raise ValueError('unavailable')
            result=self.crypto.call('file-batch',sessionId=a['sessionId'],transferId=a['transferId'],firstIndex=a['index'],frames=[base64.urlsafe_b64encode(f).decode().rstrip('=') for f in frames])
            if result.get('firstIndex')!=a['index'] or result.get('nextIndex')!=a['index']+len(frames):raise ValueError('invalid')
            del frames
            if not allowed():raise ValueError('unavailable')
            put=self._put_file(result['body'],lambda:allowed() and s['router'].validate_file_batch(a['transferId']))
            if put.get('nextAck')!=a['index']:raise ValueError('invalid')
            a['pending']=result['nextIndex'];a['last']=time.monotonic();s['last']=a['last']
        except Exception:self._drop_file()

    def _limit(self,op):
        now=time.monotonic();q=self.rate[op]
        while q and now-q[0]>=60:q.popleft()
        if len(q)>=RATES[op]:raise ValueError('rate')
        q.append(now)

    def _request(self,p):
        if not exact(p,('pcId','phoneId','sessionId','requestId','seq','ciphertext')):raise ValueError('invalid')
        phone,sid,rid=p['phoneId'],p['sessionId'],p['requestId']
        s=self.sessions.get(sid)
        if (not valid_id(sid) or not valid_id(rid) or not s or s['phoneId']!=phone or phone not in self.phones or phone in self.blocked or
                s['generation']!=self.generation or s['until']<=time.time() or s['last']+120<=time.monotonic() or rid in s['seen'] or len(s['seen'])>=512):raise ValueError('invalid')
        if type(p['seq']) is not int or not isinstance(p['ciphertext'],str) or len(p['ciphertext'])>MAX_OUT:raise ValueError('invalid')
        try:data=self.crypto.call('decrypt',sessionId=sid,phoneId=phone,generation=self.generation,requestId=rid,seq=p['seq'],ciphertext=p['ciphertext'])['data']
        except (ValueError,KeyError):self._drop_session(sid);raise ValueError('invalid') from None
        s['seen'].add(rid);s['last']=time.monotonic();started=s['last']
        if not self._enabled():self._drop_session(sid);return
        render_token=False;file_token=False;op=None
        try:
            if not isinstance(data,dict) or data.get('op') not in RATES:raise ValueError('invalid')
            op=data['op'];self._limit(op)
            if op in ('original_start','original_chunk'):
                render_token=self._render_consent(phone,s['generation'])
                if not render_token:raise ValueError('unavailable')
            if op in ('file_prepare','file_accept'):
                file_token=self._file_consent(phone,s['generation'])
                if not file_token:raise ValueError('unavailable')
                if op=='file_prepare' and self.file_active:raise ValueError('busy')
                if op=='file_accept' and (not self.file_active or self.file_active['sessionId']!=sid):raise ValueError('unavailable')
            result={'ok':True,**s['router'].dispatch(op,{k:v for k,v in data.items() if k!='op'})}
            if op=='file_prepare':
                self.file_active=dict(phoneId=phone,sessionId=sid,transferId=result['transferId'],consent=file_token,index=0,pending=None,last=time.monotonic(),opened=False,ready=False)
            elif op=='file_accept':
                a=self.file_active;manifest=s['router'].file_transfer['manifest']
                if file_token!=self._file_consent(phone,s['generation']):raise ValueError('unavailable')
                self.crypto.call('file-start',sessionId=sid,manifest=manifest,manifestSha256=data['manifestSha256'])
                # Treat uncertain open outcome as possibly allocated; cancel
                # best effort if response is lost or consent changes.
                a['opened']=True
                self._post('file-open',self._file_route(a)|dict(requestId=rid,**{k:manifest[k] for k in ('totalBytes','chunkBytes','count','expiresAt')}))
                a['last']=time.monotonic()
            elif op=='file_cancel' and self.file_active and self.file_active['sessionId']==sid and data.get('transferId')==self.file_active['transferId']:self._drop_file()
            if op in ('document_info','document_page','document_validate') and not s['router'].validate_document(result.get('documentHandle') if op=='document_info' else data.get('documentHandle')):raise ValueError('unavailable')
            if len(compact(result))>128*1024:raise ValueError('unavailable')
        except ValueError as exc:
            result={'ok':False,'error':str(exc) if str(exc) in ('invalid','rate','version','unavailable','busy') else 'unavailable'}
        except Exception:result={'ok':False,'error':'unavailable'}
        if op in ('file_prepare','file_accept') and not result.get('ok') and self.file_active and self.file_active['sessionId']==sid and op=='file_accept':self._drop_file()
        # A local revoke/off/lock or old session invalidates result even after a
        # long search. Relay independently rejects stale account/session traffic.
        if (not self._enabled() or phone in self.blocked or phone not in self.phones or
                s['generation']!=self.generation or s['until']<=time.time() or time.monotonic()-started>=30):
            if file_token:self._drop_file()
            if op in ('document_info','document_page','document_validate'):s['router'].cancel_document()
            self._drop_session(sid);return
        if render_token and render_token!=self._render_consent(phone,s['generation']):
            s['router'].cancel_original();result={'ok':False,'error':'unavailable'};render_token=False
        if file_token and file_token!=self._file_consent(phone,s['generation']):self._drop_file();result={'ok':False,'error':'unavailable'};file_token=False
        result=self.crypto.call('encrypt',sessionId=sid,phoneId=phone,generation=self.generation,requestId=rid,data=result)
        if not self._enabled() or phone in self.blocked:
            if file_token:self._drop_file()
            if op in ('document_info','document_page','document_validate'):s['router'].cancel_document()
            self._drop_session(sid);return
        if render_token and render_token!=self._render_consent(phone,s['generation']):
            self._drop_session(sid);return
        if file_token and file_token!=self._file_consent(phone,s['generation']):self._drop_file();self._drop_session(sid);return
        try:self._event('response',phone,result,sessionId=sid,requestId=rid)
        except (RemoteError,ValueError) as exc:
            # Encrypt advanced this session's sequence. A rejected or uncertain
            # delivery must never be replayed or leave that crypto session live.
            # Other approved phones remain intact; explicit PC auth denial is
            # still handled by the existing fail-closed registry path.
            self._drop_session(sid)
            if isinstance(exc,RemoteError) and exc.status in (401,403):raise

    def _poll(self):
        # Only an authenticated successful claim/restore can negotiate wait.
        # A legacy PC/relay keeps precisely the old empty poll request.
        ready_to_send=bool(self.file_active and self.file_active.get('ready') and self.file_active.get('pending') is None)
        waiting=bool(self.claimed and self.poll_wait_version==POLL_WAIT_VERSION and self._commands_empty() and not self.pairs and not ready_to_send)
        started=time.monotonic()
        wait_ms=ACTIVE_FILE_WAIT_MS if self.file_active and self.file_active.get('opened') else POLL_WAIT_MS
        result=self._post('poll',{'waitVersion':POLL_WAIT_VERSION,'waitMs':wait_ms} if waiting else {})
        elapsed=time.monotonic()-started
        # Local stop, lock and profile/account changes may occur during wait.
        # Never process a returned event or generation after authorization ends.
        if not self._enabled():return (waiting,False,elapsed)
        generation=result.get('generation');events=result.get('events')
        if type(generation) is not int or generation<0 or not isinstance(events,list) or len(events)>8:raise RemoteError()
        if self.generation is not None and generation!=self.generation:
            if generation<self.generation:raise RemoteError()
            self._drop_sessions()
            revoked={e.get('payload',{}).get('phoneId') for e in events if isinstance(e,dict) and e.get('kind')=='revoked' and isinstance(e.get('payload'),dict)}
            if not revoked:
                # A missing revocation record cannot confer authorization.
                for phone in list(self.phones):self.crypto.call('drop-phone',phoneId=phone)
                with self.lock:self.phones.clear()
        self.generation=generation
        for event in events:
            if not self._enabled():return (waiting,False,elapsed)
            try:self._consume(event)
            except (ValueError,KeyError,TypeError):continue
            except RemoteError as exc:
                if exc.status in (401,403):raise
                payload=event.get('payload') if isinstance(event,dict) else None
                sid=payload.get('sessionId') if isinstance(payload,dict) else None
                if event.get('kind') in ('session-start','request') and valid_id(sid):
                    self._drop_session(sid);continue
                if exc.status in (400,404,409,429):continue
                raise
        if self.remember and self.claimed and self.generation is not None and result.get('generation')!=None:
            # Persist only when the stored generation differs or pin events explicitly changed it.
            if getattr(self,'persisted_generation',None)!=self.generation:self._persist_pins()
        now=time.monotonic()
        for sid,s in list(self.sessions.items()):
            s['router'].expire_original();s['router'].expire_file();s['router'].expire_document()
            if s['until']<=time.time() or s['last']+120<=now:self._drop_session(sid)
        for pid,p in list(self.pairs.items()):
            if p['until']<=now:
                self.crypto.call('pair-reject',pairId=pid)
                with self.lock:self.pairs.pop(pid,None)
        return (waiting,bool(events),elapsed)

    def _rate_expire(self):
        # Wait is local only; no heartbeat/content or extended lease. A revoked
        # phone is denied immediately, while other enrolled phones are retained.
        now=time.monotonic()
        for sid,s in list(self.sessions.items()):
            s['router'].expire_original();s['router'].expire_file();s['router'].expire_document()
            if s['phoneId'] in self.blocked or s['phoneId'] not in self.phones or s['generation']!=self.generation or s['until']<=time.time() or s['last']+120<=now:
                self._drop_session(sid,notify_file=False)
        for pid,p in list(self.pairs.items()):
            if p['phoneId'] in self.blocked or p['until']<=now:
                self.crypto.call('pair-reject',pairId=pid)
                with self.lock:self.pairs.pop(pid,None)

    def _wait_poll_rate(self,retry_after_ms):
        # Recheck the local authority throughout the bounded Retry-After. No
        # new PoP is created until the next fresh poll; no ciphertext replay.
        if type(retry_after_ms) is not int or not 1000<=retry_after_ms<=60000:return False
        generation=self.generation;deadline=time.monotonic()+retry_after_ms/1000
        while self._enabled() and self.generation==generation:
            with self.lock:
                if self._expire_claim_locked():return False
            self._rate_expire()
            remaining=deadline-time.monotonic()
            if remaining<=0:return self._enabled() and self.generation==generation
            self.stop.wait(min(.25,remaining))
        return False

    def _persist_pins(self):
        if not self.remember or not self.claimed or not self.vault:return
        with self.lock:
            if self.stop.is_set():return
            try:
                record=self.vault.load()
                if not record:raise ValueError('unavailable')
                record['pins']=[p for p in self.crypto.call('export-pins')['phones'] if p['phoneId'] in self.phones and p['phoneId'] not in self.blocked]
                record['generation']=self.generation;record['allowLocked']=self.allow_locked;record['allowRender']=self.allow_render;record['allowFile']=self.allow_file
                self.vault.save(record);self.persisted_generation=self.generation
            except (ValueError,OSError,KeyError,TypeError):
                self.last_error='vault';self.disable(forget=True);raise RemoteError() from None

    def _restore_body(self,generation):
        body=dict(pcId=self.pcId,profileId=self.profile,accountBinding=self.account,generation=generation)
        challenge=self._post('restore-challenge',body).get('challenge')
        if not isinstance(challenge,str) or not re.fullmatch(r'[A-Za-z0-9_-]{43}',challenge):raise RemoteError()
        return dict(body,challenge=challenge)

    def _restore_registry(self):
        if not self.vault or not self.remember:raise RemoteError()
        record=self.vault.load()
        if not record:raise RemoteError(404)
        if record['pcId']!=self.pcId or record['accountBinding']!=self.account or record['profileId']!=self.profile:raise RemoteError(404)
        prior=record['generation'];self.crypto.call('prune-pins',phones=record['pins']);del record
        response=self._post('restore',self._restore_body(prior))
        generation=response.get('generation');phones=response.get('phones')
        if type(generation) is not int or generation<prior or not isinstance(phones,list) or len(phones)>3:raise RemoteError(404)
        self._drop_sessions()
        checked=self.crypto.call('prune-pins',phones=phones)
        # Unknown or changed server approval must be revoked; never import it.
        for phone in checked['revoke']:
            reply=self._post('revoke',{'phoneId':phone})
            if type(reply.get('generation')) is not int or reply['generation']<generation:raise RemoteError(404)
            generation=reply['generation']
        with self.lock:
            if self.stop.is_set():return
            self.generation=generation;self.phones={p['phoneId'] for p in checked['phones'] if p['phoneId'] not in self.blocked}
            self.claimed=True;self.state='ready';self.claimSecret=None;self.claim_until=None
            self.poll_wait_version=POLL_WAIT_VERSION if type(response.get('pollWaitVersion')) is int and response['pollWaitVersion']==POLL_WAIT_VERSION else 0
        self._persist_pins()
        if self.resume_existing_only and not self.phones:
            # A successful restore with zero matching pins authoritatively
            # removes those pins, not the PC identity. Never enroll a new phone
            # in existing-only mode or erase the sealed PC merely on this fact.
            self.last_error='restore';self.disable(wait=False)

    def _run(self):
        restore_mode=False;rate_failures=0;rate_wait=0;restore_failures=0;restore_wait=0
        try:
            self.crypto=CryptoProcess()
            try:record=self.vault.load() if self.remember else None
            except (ValueError,OSError):self.last_error='restore' if self.resume_existing_only else 'vault';return
            if self.resume_existing_only:
                if (not record or record.get('pcId')!=self.resume_pcId or not record.get('pins') or
                        any(requested and not prior for requested,prior in zip((self.allow_locked,self.allow_render,self.allow_file),self._record_scope(record)))):
                    self.last_error='restore';return
            if record:
                if record['accountBinding']!=self.account or record['profileId']!=self.profile or record['localKeyHash']!=hashlib.sha256(self.local_key.encode('utf8')).hexdigest():raise ValueError('unavailable')
                ident=self.crypto.call('restore',**{k:record[k] for k in ('pcId','profileId','accountBinding','publicKey','privateKeyDer','pins')})
                del record
                with self.lock:self.pcId=ident['pcId'];self.state='restoring' if self.resume_existing_only else 'offline'
                restore_mode=True;backoff=2
            else:
                ident=self.crypto.call('init',profileId=self.profile,accountBinding=self.account,remember=self.remember)
                with self.lock:self.pcId=ident['pcId']
                if not self._enabled():return
                # Count from before the network request, conservatively no
                # later than the server's actual 120-second claim deadline.
                claim_until=time.monotonic()+120
                claim=self._post('claim-start',{k:ident[k] for k in ('pcId','profileId','accountBinding','publicKey','claimHash')})
                if not valid_id(claim.get('claimId')):raise RemoteError()
                with self.lock:
                    self.claimId=claim['claimId'];self.claimSecret=ident['claimSecret'];self.state='claim';self.claim_until=claim_until
                    self._expire_claim_locked()
                    self.pending_identity={k:ident[k] for k in ('privateKeyDer','publicKey')} if self.remember else None
                del ident
            backoff=2
            while self._enabled():
                with self.lock:
                    if self._expire_claim_locked():break
                try:
                    if restore_mode:
                        self._restore_registry();restore_mode=False;backoff=2;restore_failures=0;restore_wait=0
                    for _ in range(8):
                        try:action,args=self.urgent_commands.get_nowait()
                        except Empty:
                            try:action,args=self.commands.get_nowait()
                            except Empty:break
                        if not self._enabled():break
                        try:self._command(action,args)
                        except (ValueError,KeyError,TypeError):pass
                        except RemoteError as exc:
                            if exc.status not in (400,404,409,429) or action=='claim-approve':raise
                    if not self._enabled():break
                    waiting,events,elapsed=self._poll();rate_failures=0;rate_wait=0
                    if not self._enabled():break
                    if not self.urgent_commands.empty():continue
                    self._drive_file();backoff=2
                    if self.claimed:
                        with self.lock:self.state='ready'
                    if waiting:
                        # Event-ready and normal idle waits have already paced
                        # the connection; don't add the old artificial second.
                        # A misbehaving negotiated server returning empty polls
                        # immediately must not create a heartbeat tight loop.
                        if not events and elapsed<MIN_EMPTY_POLL_SECONDS and self._commands_empty():self.stop.wait(MIN_EMPTY_POLL_SECONDS-elapsed)
                    elif self._commands_empty() and not (self.poll_wait_version==POLL_WAIT_VERSION and self.file_active and self.file_active.get('ready')):
                        self.stop.wait(.5 if self.file_active and self.file_active.get('ready') else 1)
                except RemoteError as e:
                    if isinstance(e,PollRate):
                        # Exact relay contract confirms no mutation at admission.
                        # Only poll may retry, and every later poll gets new PoP.
                        rate_failures+=1;rate_wait+=e.retry_after_ms/1000
                        if rate_failures<=MAX_POLL_RATE_RETRIES and rate_wait<=MAX_POLL_RATE_WAIT:
                            if not self._wait_poll_rate(e.retry_after_ms):break
                            continue
                        # Repeated admission failures exceed the bounded retry
                        # budget. Stop; never downgrade a negotiated waiter to
                        # faster legacy polling just because it was throttled.
                        self.last_error='rate';break
                    rate_failures=0;rate_wait=0
                    self.poll_wait_version=0
                    with self.lock:self._expire_claim_locked()
                    if restore_mode:
                        # A rolling relay may lose a volatile challenge or
                        # feature gate. Generic HTTP denial is not durable
                        # revocation evidence and must never erase DPAPI.
                        if isinstance(e,RestoreRevoked):
                            self.last_error='restore';self.disable(forget=True,wait=False);break
                        restore_failures+=1
                        retry=max(backoff,e.retry_after_ms/1000) if isinstance(e,RestoreRetry) else backoff
                        restore_wait+=retry
                        self._drop_sessions()
                        if restore_failures>=MAX_RESTORE_ATTEMPTS or restore_wait>MAX_RESTORE_WAIT:
                            self.last_error='restore';break
                        with self.lock:self.state='offline'
                        self.stop.wait(retry+secrets.randbelow(250)/1000);backoff=min(30,backoff*2)
                        # Next loop obtains a fresh signed restore-challenge;
                        # never reuse a challenge or downgrade to fresh claim.
                        continue
                    if e.status in (401,403,404,409):
                        if not self.remember or not self.claimed:break
                    if not self.claimed and not restore_mode:break
                    self._drop_sessions()
                    if self.remember and self.claimed:restore_mode=True
                    with self.lock:self.state='offline'
                    self.stop.wait(backoff+secrets.randbelow(500)/1000);backoff=min(30,backoff*2)
        except Exception:
            if self.remember and not self.claimed and not self.stop.is_set():self.last_error='restore' if self.resume_existing_only else 'vault'
            # no raw exceptions, requests or content in logs
        finally:
            self.stop.set()
            self.shutdown_confirmed=not bool(self.pcId)
            if self.crypto:
                if self.pcId:
                    try:
                        # Invalidate relay grants/slots first, including buffered
                        # binary frames. A remembered grant is only suspended.
                        if self.remember and self.vault and self.vault.exists() and not self.forget_requested:
                            self._post('suspend',{})
                        else:self._post('revoke',{})
                        self.shutdown_confirmed=True
                    except Exception:pass
                self._drop_file(notify=not self.shutdown_confirmed)
                for session in self.sessions.values():session['router'].close()
                self.sessions.clear();self.crypto.close();self.crypto=None
            with self.lock:
                self.pending_identity=None;self.claimSecret=None;self.claimPending=False;self.claim_approving=False;self.claimed=False;self.pairs.clear();self.phones.clear();self.allow_render=False;self.render_epoch+=1;self.allow_file=False;self.file_epoch+=1;self.file_active=None;self.claim_until=None
                self.poll_wait_version=0
                if self.state!='expired':self.state='off'
                self.pcId=self.claimId=self.account=self.profile=self.local_key=None
            self.shutdown_done.set()
