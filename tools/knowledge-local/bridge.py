"""Loopback-only, explicitly paired. No remote network clients or general file API."""
import asyncio
import re
import contextlib
import csv
import io
from dataclasses import dataclass
from urllib.parse import quote
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import sqlite3
import subprocess
import threading
import time

from catalog_db import atom, confirmed, connect, safe_source, catalog_metadata
from retrieval import Retrieval, SELECT, LIVE, hit

PRODUCTION='https://linguistpro.kolosei.com'
PORT=47839
FILE_LIMIT=64*1024*1024
REVEAL_LIMIT=512*1024*1024
ALLOWED_FILE_EXTENSIONS={'.pdf','.epub','.docx','.html','.htm','.txt'}

@dataclass(frozen=True)
class FileDownload:
    body: bytes
    name: str
    mime: str


def display_filename(file):
    # Never leak a directory or allow control characters inside HTTP headers.
    name=re.sub(r'[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]', '_', file.name)
    return name[:240] or 'document'


def windows_reveal_supported():
    return os.name=='nt'


def reveal_in_explorer(file):
    if not windows_reveal_supported():raise ValueError('unavailable')
    # A single verified local path, not an executable, user-provided command,
    # URL, or shell expression. No remote OS action or printing.
    explorer=Path(os.environ.get('SystemRoot',r'C:\Windows'))/'explorer.exe'
    if not explorer.is_file():raise ValueError('unavailable')
    subprocess.Popen([str(explorer),'/select,'+str(file)],shell=False,
                     stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)

def read_state(path):
    try:return json.loads(path.read_text(encoding='utf-8'))
    except (OSError,ValueError):return {}

def private_hash(value):
    return hashlib.sha256(value.encode('utf-8')).digest()

class Denied(PermissionError):
    """Only these fixed classifications cross the local HTTP boundary."""
    def __init__(self, code):
        super().__init__(code)
        self.code = code


def check_proof(public_key, challenge=None, signature=None):
    if not isinstance(public_key, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{122}', public_key):
        return False
    payload = {'action': 'validate', 'publicKey': public_key}
    if challenge is not None:
        if not isinstance(signature, str) or not re.fullmatch(r'[a-zA-Z0-9_-]{86}', signature):
            return False
        payload.update(action='verify', challenge=challenge, signature=signature)
    # No request material in command-line arguments, environment or logs.
    helper = Path(__file__).resolve().with_name('verify.cjs')
    if not helper.is_file():
        raise RuntimeError('verify-unavailable')
    result = subprocess.run(['node', str(helper)], input=json.dumps(payload).encode('utf-8'),
                            timeout=5, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
                            creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0),
                            env={k: v for k, v in os.environ.items() if k.upper() not in ('NODE_OPTIONS', 'NODE_PATH')})
    if result.returncode not in (0, 2):
        raise RuntimeError('verify-unavailable')
    return result.returncode == 0


class Access:
    """A local profile trusts one browser key, with independent leases for its tabs.

    Durable state contains only a hashed account binding, random public identifiers
    and the verified public key. Neither codes, challenges nor sessions survive exit.
    """
    SESSION_TTL = 600
    CHALLENGE_TTL = 45
    MAX_LIVE = 64

    def __init__(self, folder, clock=time.monotonic):
        self.lock = threading.Lock()
        self.clock = clock
        self.owner_path = folder / 'paired-account.json'
        self.sessions = {}
        self.challenges = {}
        self.code, self.expires, self.attempts = '', 0, 0
        self.profile_id = secrets.token_hex(16)
        self.account = self.device_id = self.public_key = None
        self.requires_key = False
        # Permission/format failures must never look like a new, unbound library.
        try:
            with self.owner_path.open('r', encoding='utf-8') as source:
                record = json.loads(source.read(8192))
        except FileNotFoundError:
            pass
        except (OSError, ValueError) as exc:
            raise RuntimeError('invalid-pairing-state') from exc
        else:
            if not isinstance(record, dict) or not self._hex(record.get('account'), 64):
                raise RuntimeError('invalid-pairing-state')
            self.account = record['account']
            # An earlier installation has only the account hash. Keep its binding;
            # it needs one new code to enroll a browser public key.
            if set(record) != {'account'}:
                if (record.get('version') != 2 or not self._hex(record.get('profileId'), 32)
                        or type(record.get('requiresKey')) is not bool):
                    raise RuntimeError('invalid-pairing-state')
                self.profile_id = record['profileId']
                self.requires_key = record['requiresKey']
                if 'publicKey' in record or 'deviceId' in record:
                    if (not self.requires_key or not self._hex(record.get('deviceId'), 32)
                            or not check_proof(record.get('publicKey'))):
                        raise RuntimeError('invalid-pairing-state')
                    self.device_id = record['deviceId']
                    self.public_key = record['publicKey']
        if not self.public_key:
            self.issue()

    @staticmethod
    def _hex(value, size):
        return isinstance(value, str) and len(value) == size and re.fullmatch('[a-f0-9]+', value)

    def _save(self, account, key=None, device=None):
        record = dict(version=2, account=account, profileId=self.profile_id,
                      requiresKey=self.requires_key or key is not None)
        if key is not None:
            record.update(publicKey=key, deviceId=device)
        atom(self.owner_path, record)
        self.account, self.public_key, self.device_id = account, key, device
        self.requires_key = record['requiresKey']

    def _revoke(self):
        if self.public_key:
            # Keep the owner and anti-downgrade marker even on an explicit revoke.
            self._save(self.account)
        self.sessions.clear()
        self.challenges.clear()
        self.code = ''
        self.expires = self.attempts = 0

    def revoke_all(self):
        with self.lock:
            self._revoke()

    def issue(self):
        """Operator-only action. This is never exposed as an HTTP endpoint."""
        with self.lock:
            self._revoke()
            self.code = secrets.token_hex(6)
            self.expires = self.clock() + 600
            return self.code

    def _lease(self):
        token = secrets.token_urlsafe(36)
        if len(self.sessions) >= self.MAX_LIVE:
            del self.sessions[next(iter(self.sessions))]
        now = self.clock()
        self.sessions[private_hash('Bearer ' + token)] = (now + self.SESSION_TTL, now)
        return {'token': token, 'expiresIn': self.SESSION_TTL}

    def _pair(self, data, account):
        if not self.code or self.clock() >= self.expires or self.attempts >= 7:
            raise Denied('pair')
        self.attempts += 1
        candidate = data.get('code')
        if not isinstance(candidate, str) or not secrets.compare_digest(self.code.encode(), candidate.lower().encode()):
            raise Denied('pair')
        if self.account and self.account != account:
            raise Denied('account')
        if 'publicKey' in data:
            if not check_proof(data['publicKey']):
                raise ValueError('invalid')
            self._save(account, data['publicKey'], secrets.token_hex(16))
        elif self.requires_key:
            raise Denied('revoked')
        else:
            # An unupgraded client may finish a temporary session only before
            # persistent trust has ever been granted to this profile.
            self._save(account)
        self.code = ''
        result = self._lease()
        if self.public_key:
            result.update(profileId=self.profile_id, deviceId=self.device_id)
        return result

    def _trust(self, data, account):
        if data.get('profileId') != self.profile_id:
            raise Denied('profile')
        if self.account != account:
            raise Denied('account')
        if not self.public_key or data.get('deviceId') != self.device_id:
            raise Denied('revoked')

    def _challenge(self):
        if len(self.challenges) >= self.MAX_LIVE:
            del self.challenges[next(iter(self.challenges))]
        value = ':'.join(('LinguistPro-Knowledge-v1', self.profile_id, self.device_id,
                          self.account, secrets.token_urlsafe(32)))
        self.challenges[value] = self.clock() + self.CHALLENGE_TTL
        return {'challenge': value}

    def confirm_read(self, bearer):
        # Search, page rendering and OCR can take seconds. Do not send their
        # result if the tab signed out or its trust was revoked in the meantime.
        with self.lock:
            lease = self.sessions.get(private_hash(bearer))
            if not lease or lease[0] <= self.clock():
                raise Denied('expired')

    def perform_confirmed(self,bearer,operation):
        # Revocation and explicit local action are ordered under the same lock.
        with self.lock:
            lease=self.sessions.get(private_hash(bearer))
            if not lease or lease[0]<=self.clock():raise Denied('expired')
            return operation()

    def authorize(self, action, data, bearer):
        uid = data.get('owner')
        if not isinstance(uid, str) or not 1 <= len(uid) <= 160:
            raise Denied('account')
        account = private_hash('LinguistPro library/' + uid).hex()
        with self.lock:
            now = self.clock()
            self.sessions = {k: v for k, v in self.sessions.items() if v[0] > now}
            self.challenges = {k: until for k, until in self.challenges.items() if until > now}
            if action == 'pair':
                return self._pair(data, account)
            if action in ('challenge', 'reconnect'):
                self._trust(data, account)
                if action == 'challenge':
                    return self._challenge()
                challenge = data.get('challenge')
                until = self.challenges.pop(challenge, None) if isinstance(challenge, str) else None
                if until is None:
                    raise Denied('challenge')
                # Consume before verification. A concurrent retry cannot use the
                # same challenge. A subsequent local revoke must win this race.
                key = self.public_key
            else:
                sid = private_hash(bearer)
                if sid not in self.sessions:
                    raise Denied('expired')
                if self.account != account:
                    raise Denied('account')
                if action == 'unpair':
                    self._revoke()
                    return {}
                if action == 'end-session':
                    del self.sessions[sid]
                    return {}
                self.sessions[sid] = (self.sessions[sid][0], now)
                return None
        if not check_proof(key, challenge, data.get('signature')):
            raise Denied('challenge')
        with self.lock:
            self._trust(data, account)
            if self.clock() >= until or self.public_key != key:
                raise Denied('challenge')
            return self._lease()

def matches(row,data):
    # Browsers report UTF-16 code units. Never split a surrogate pair.
    start,end=data.get('start'),data.get('end')
    digest=data.get('excerptSha256')
    if not isinstance(start,int) or not isinstance(end,int) or not 0<=start<end or end-start>24000:
        return False
    if not isinstance(digest,str) or len(digest)!=64:return False
    try:
        raw=row['body'].encode('utf-16-le')
        if len(raw)<2*end:return False
        quote=raw[start*2:end*2].decode('utf-16-le')
    except UnicodeError:return False
    return hashlib.sha256(quote.encode('utf-8')).hexdigest()==digest

def compare_layers(folder,db,row):
    if not row['ocr'] and not row['needs_ocr']:return []
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='ocr_revision_decisions'").fetchone():return []
    decision=db.execute("""SELECT source_pid,selected_pid FROM ocr_revision_decisions
        WHERE sha=? AND n=? AND anchor=?""",(row['sha'],row['n'],row['anchor'])).fetchone()
    if not decision:return []
    output=[]
    for model,file in [('Tesseract Fast','ocr.sqlite'),('Rivok Hebrew 2.2','ocr-rivok-2.2.sqlite')]:
        path=folder/file
        if not path.is_file():continue
        try:
            with contextlib.closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.5)) as reader:
                record=reader.execute("SELECT body,quality,status FROM results WHERE pid=? AND sha=? AND n=?",
                  (decision[0],row['sha'],row['n'])).fetchone()
                if record:
                    selected=db.execute('SELECT ocr FROM pages WHERE pid=?',(decision[1],)).fetchone()
                    output.append(dict(model=model,text=record[0],quality=record[1],status=record[2],
                        selected=bool(selected and selected[0]==(1 if model=='Tesseract Fast' else 2))))
        except sqlite3.Error:continue
    return output

class Library:
    def __init__(self,folder,catalog,model=None,interpreter=None,device='cpu',ensure_jobs=None,source_root=None):
        self.folder=folder.resolve()
        self.root=(source_root or catalog.parent).resolve(strict=True)
        self.catalog=catalog.resolve()
        self.russian=None
        for directory in (getattr(getattr(ensure_jobs,'args',None),'models',None),self.folder/'tessdata_fast'):
            if directory and (directory/'rus.traineddata').is_file():
                self.russian=directory
                break
        self.access=Access(self.folder)
        self.search_lock=threading.Lock()
        self.draw_lock=threading.Lock()
        self.file_lock=threading.Lock()
        self.ensure_jobs=ensure_jobs
        self.engine=Retrieval(self.folder,model,interpreter,device)
        self.last_attempt=time.monotonic()
        self.last_lexical=time.monotonic()
        self.coverage=None
        self.coverage_time=0
        self.measuring=False

    def measure(self):
        try:
            with contextlib.closing(connect(self.folder,True)) as reader:
                side=(self.folder/'neural.sqlite').as_uri()+'?mode=ro'
                reader.execute('ATTACH DATABASE ? AS ai',(side,))
                # Each PID is immutable. An old OCR result must stop contributing
                # immediately to search and be excluded from measured coverage.
                visible=reader.execute('''SELECT count(*) FROM ai.done n
                  WHERE n.segments>0 AND n.pid NOT IN (
                    SELECT pid FROM pages INDEXED BY pages_ocr WHERE active=0)
                  AND n.sha NOT IN (SELECT sha FROM docs WHERE active=0)''').fetchone()[0]
                self.coverage=visible
        except sqlite3.Error:self.coverage=None
        finally:
            self.coverage_time=time.monotonic()
            self.measuring=False

    def status(self):
        text=read_state(self.folder/'text-status.json')
        rivok=read_state(self.folder/'ocr-rivok-state.json')
        ocr=rivok or read_state(self.folder/'ocr-state.json')
        ocr_model='Rivok Hebrew 2.2' if rivok else 'Tesseract Fast' if ocr else None
        neural=read_state(self.folder/'neural-status.json')
        counts=text.get('counts',{})
        done=counts.get('ready',0)+counts.get('error',0)
        pages=text.get('pages',0)
        documents=text.get('documents',0)
        recognized=text.get('ocrPages',0)
        fast,new=recognized,0
        if rivok:
            # Inspect only known OCR source locators, not every page body.
            with contextlib.closing(connect(self.folder,True)) as db:
                by_model=dict(db.execute('''SELECT cur.ocr,count(*) FROM ocr_import i
                  CROSS JOIN pages orig ON orig.pid=i.pid
                  CROSS JOIN pages cur INDEXED BY pages_n ON cur.sha=orig.sha AND cur.n=orig.n AND cur.active=1
                  CROSS JOIN docs d ON d.sha=orig.sha AND d.active=1 GROUP BY cur.ocr'''))
                fast,new=by_model.get(1,0),by_model.get(2,0)
                recognized=fast+new
        considered=ocr.get('prior_processed',0)+ocr.get('processed',0)
        backlog=max(0,text.get('ocrPending',0)+recognized-considered)
        embedded=neural.get('pages',0)
        if (self.folder/'neural.sqlite').exists() and not self.measuring and time.monotonic()-self.coverage_time>45:
            self.measuring=True
            threading.Thread(target=self.measure,daemon=True).start()
        if self.coverage is not None:embedded=self.coverage
        if not self.engine.lex.ready and time.monotonic()-self.last_lexical>20:
            self.last_lexical=time.monotonic()
            self.engine.lex.start()
        ready=bool(self.engine.neural and self.engine.neural.ready)
        if not ready and self.engine.neural and time.monotonic()-self.last_attempt>90:
            self.last_attempt=time.monotonic()
            self.engine.neural.start()
        files_busy=text.get('state')=='running' or (self.folder/'scan-request').exists()
        state='running' if files_busy else 'idle'
        if (ocr.get('state') in ('running','ready') and time.time()-ocr.get('at',0)<150) or (
            neural.get('state') in ('loading','indexing','waiting-gpu') and time.time()-neural.get('updated',0)<150):state='running'
        if self.ensure_jobs and self.ensure_jobs.failed:state='error'
        if (self.folder/'paused').exists() or text.get('state')=='paused':state='paused'
        if not files_busy and (ocr.get('state')=='error' or neural.get('state')=='failed'):state='error'
        return dict(state=state,filesBusy=files_busy,done=done,total=sum(counts.values()),documents=documents,pages=pages,
                    errors=counts.get('error',0),duplicates=max(0,counts.get('ready',0)-documents),
                    ocrPages=recognized,ocrPending=backlog,ocrReview=max(0,considered-(new if rivok else recognized)),
                    ocrFastPages=fast,ocrRivokPages=new,ocrProcessed=considered,ocrModel=ocr_model,
                    ocrLanguages=ocr.get('languages','').split('+') if ocr.get('languages') else [],
                    embedded=embedded,neuralPending=max(0,pages-text.get('ocrPending',0)-embedded),
                    model='multilingual-e5-large-instruct' if ready else None,
                    device=self.engine.neural.info.get('device') if ready else None,indexDevice=neural.get('device'))

    def catalog_paths(self,sha):
        # Active SQLite rows are necessary but not sufficient: the live CSV
        # may have changed before the asynchronous index has refreshed.
        try:
            raw=self.catalog.read_bytes()
            if self.catalog.read_bytes()!=raw:raise ValueError('version')
            reader=csv.DictReader(io.StringIO(raw.decode('utf-8-sig')),delimiter=';')
            if not {'status','local','sha256'}<=set(reader.fieldnames or []):raise ValueError('version')
            result=set()
            for item in reader:
                if item['status']!='saved' or item['sha256'].lower()!=sha:continue
                relative=Path(item['local'])
                if (not item['local'] or relative.anchor or '..' in relative.parts or
                        any(':' in part for part in relative.parts) or relative.suffix.lower() not in ALLOWED_FILE_EXTENSIONS):continue
                try:result.add(safe_source(self.root,self.root/relative))
                except (OSError,ValueError):continue
            return result
        except (OSError,UnicodeError,TypeError,AttributeError,csv.Error):raise ValueError('version')

    def current_files(self,db,sha):
        catalog=self.catalog_paths(sha)
        for item in db.execute("SELECT path,bytes FROM files WHERE active=1 AND sha=? AND status='ready' ORDER BY path",(sha,)):
            try:
                path=safe_source(self.root,item['path'])
                if path in catalog and path.suffix.lower() in ALLOWED_FILE_EXTENSIONS:yield path,item['bytes'],item['path']
            except (OSError,ValueError):continue

    def file_capabilities(self,db,sha):
        # These are only hints; every action checks the current file and hash.
        try:path,_,_=next(self.current_files(db,sha));size=path.stat().st_size
        except (StopIteration,OSError,ValueError):
            return dict(canDownload=False,canReveal=False,canPrintFile=False,fileName=None,fileBytes=None)
        can_download=0<=size<=FILE_LIMIT
        return dict(canDownload=can_download,canReveal=windows_reveal_supported() and size<=REVEAL_LIMIT,
                    canPrintFile=can_download and path.suffix.lower()=='.pdf',
                    fileName=display_filename(path),fileBytes=size)

    def whole_file(self,db,sha,action,bearer):
        if not self.file_lock.acquire(timeout=.5):raise ValueError('busy')
        try:
            oversize=False
            limit=FILE_LIMIT if action=='file' else REVEAL_LIMIT
            if action=='reveal' and not windows_reveal_supported():raise ValueError('unavailable')
            for path,_,registered_path in self.current_files(db,sha):
                try:
                    with path.open('rb') as source:
                        start=os.fstat(source.fileno())
                        if start.st_size>limit:oversize=True;continue
                        digest=hashlib.sha256()
                        payload=bytearray() if action=='file' else None
                        total=0
                        while (chunk:=source.read(1024*1024)):
                            total+=len(chunk)
                            if total>limit:oversize=True;break
                            digest.update(chunk)
                            if payload is not None:payload.extend(chunk)
                        end=os.fstat(source.fileno())
                    if total>limit:continue
                    if (total!=start.st_size or end.st_size!=start.st_size or
                            end.st_mtime_ns!=start.st_mtime_ns or digest.hexdigest()!=sha):continue
                    # Recheck both membership and the file identity after the hash.
                    if path not in self.catalog_paths(sha) or not db.execute(
                        "SELECT 1 FROM files WHERE active=1 AND sha=? AND status='ready' AND path=?",(sha,registered_path)).fetchone():
                        continue
                    if action=='verify':return True
                    if action=='file':
                        body=bytes(payload)
                        mime='application/pdf' if path.suffix.lower()=='.pdf' and body.startswith(b'%PDF-') else 'application/octet-stream'
                        return FileDownload(body,display_filename(path),mime)
                    def reveal():
                        if safe_source(self.root,registered_path)!=path or path not in self.catalog_paths(sha):raise ValueError('version')
                        current=path.stat()
                        if (current.st_dev,current.st_ino,current.st_size,current.st_mtime_ns)!=(end.st_dev,end.st_ino,end.st_size,end.st_mtime_ns):raise ValueError('version')
                        reveal_in_explorer(path)
                        return {}
                    return self.access.perform_confirmed(bearer,reveal)
                except Denied:raise
                except OSError:continue
            if oversize:raise ValueError('file-too-large')
            raise ValueError('version')
        finally:self.file_lock.release()

    def document_info(self,db,data):
        sha=data.get('sha256')
        if (not isinstance(sha,str) or not re.fullmatch(r'[0-9a-f]{64}',sha) or
                not set(data)<={'owner','sha256'}):raise ValueError('invalid')
        # A bounded metadata-only response: follow page prev/next locally for
        # actual content, rather than returning the whole document here.
        row=db.execute('SELECT document_id,edition_id FROM docs WHERE sha=? AND active=1',(sha,)).fetchone()
        first=db.execute('SELECT anchor FROM pages WHERE sha=? AND active=1 ORDER BY n LIMIT 1',(sha,)).fetchone()
        count=db.execute('SELECT count(*) FROM pages WHERE sha=? AND active=1',(sha,)).fetchone()[0]
        if not row or not first or not count:raise ValueError('unavailable')
        try:verified=self.whole_file(db,sha,'verify',None)
        except ValueError as exc:
            if str(exc)=='busy':raise
            verified=False
        result=dict(sha256=sha,documentId=row['document_id'],editionId=row['edition_id'],
                    count=count,firstAnchor=first['anchor'],sourceVerified=verified)
        if verified:
            from remote_router import document_snapshot_sha256
            result['snapshotSha256']=document_snapshot_sha256(db,sha,row['document_id'],row['edition_id'],count)
        return result

    def operate(self,action,data,bearer=None):
        if action=='status':return self.status()
        if action in ('scan','pause','resume'):
            flag=self.folder/'paused'
            if action=='pause':flag.touch()
            else:
                flag.unlink(missing_ok=True)
                if action=='scan':(self.folder/'scan-request').touch()
                if self.ensure_jobs:self.ensure_jobs.wake()
            return {}
        with contextlib.closing(connect(self.folder,True)) as db:
            if action=='search':
                if not self.search_lock.acquire(timeout=.5):raise ValueError('busy')
                try:return self.engine.query(db,data)
                finally:self.search_lock.release()
            if action=='document-info':return self.document_info(db,data)
            if action not in ('page','original','russian','file','reveal'):raise ValueError('invalid')
            sha=data.get('sha256')
            anchor=data.get('anchor')
            if not isinstance(sha,str) or not isinstance(anchor,str):raise ValueError('invalid')
            row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND '+LIVE,(sha,anchor)).fetchone()
            if row is None:raise ValueError('unavailable')
            if action in ('file','reveal'):
                if (data.get('userGesture') is not True or not re.fullmatch(r'[0-9a-f]{64}',sha) or
                        not set(data)<= {'owner','sha256','anchor','userGesture'}):raise ValueError('invalid')
                return self.whole_file(db,sha,action,bearer)
            historical=False
            scan_docx=row['format']=='docx' and (row['needs_ocr'] or row['ocr'])
            if action=='page':
                if data.get('revision') is not None and data['revision']!=row['pid']:raise ValueError('version')
                if data.get('excerptSha256') and not matches(row,data):
                    # Limited historical lookup, never return an arbitrary inactive row.
                    prior=db.execute(SELECT+''' WHERE p.sha=? AND p.anchor=? AND p.active=0
                       AND p.needs_ocr=0 AND d.active=1 ORDER BY p.pid DESC LIMIT 16''',(sha,anchor))
                    row=next((p for p in prior if matches(p,data)),None)
                    if not row:raise ValueError('version')
                    historical=True
            if action in ('original','russian'):
                if action=='russian' and (not self.russian or row['format']!='pdf' or not row['needs_ocr']
                        or data.get('language')!='rus' or data.get('revision')!=row['pid']):
                    raise ValueError('unavailable')
                if row['format']!='pdf' and not scan_docx:raise ValueError('unavailable')
                if not self.draw_lock.acquire(timeout=.5):raise ValueError('busy')
                try:
                    import fitz
                    binary=None
                    for path,_,registered_path in self.current_files(db,sha):
                        try:binary,_=confirmed(self.root,path,sha);break
                        except (OSError,ValueError):continue
                    if not binary:raise ValueError('version')
                    fitz.TOOLS.mupdf_display_errors(False)
                    fitz.TOOLS.mupdf_display_warnings(False)
                    if scan_docx:
                        from docx_scans import ImageDocument
                        with contextlib.closing(ImageDocument(binary)) as doc:
                            pixels=doc.pixels(row['n'],anchor)
                            if not pixels:raise ValueError('unavailable')
                            return fitz.Pixmap(pixels).tobytes('png')
                    with fitz.open(stream=binary,filetype='pdf') as doc:
                        if action=='russian':
                            # Explicit preview only. Never add Russian to the Rivok language set.
                            from ocr import Engine, raster, grade
                            pixels=raster(doc,row['n'])
                            if not pixels:raise ValueError('unavailable')
                            async def read():
                                engine=Engine(self.russian,'rus')
                                try:return await engine.read(pixels)
                                finally:await engine.close()
                            body,confidence=asyncio.run(read())
                            cyrillic=len(re.findall('[А-Яа-яёЁ]',body))
                            if grade(body,confidence)!='ok' or cyrillic<max(12,sum(c.isalpha() for c in body)*.75):
                                raise ValueError('unavailable')
                            return dict(text=body,quality=confidence)
                        p=doc[row['n']]
                        scale=min(2.5,2400/max(1,p.rect.width),3200/max(1,p.rect.height))
                        return p.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False,annots=False).tobytes('png')
                finally:self.draw_lock.release()
            def sibling(delta):
                r=db.execute('SELECT anchor FROM pages WHERE sha=? AND n=? AND active=1',(sha,row['n']+delta)).fetchone()
                return r[0] if r else None
            # Reader metadata is the same confirmed catalogue snapshot as search.
            # No path/source URLs or free-form private notes are needed in the reader.
            details=catalog_metadata(self.folder,db).get(sha,{})
            metadata={sha:{k:details[k] for k in ('title_ru','author_ru','year','section','description_ru') if k in details}}
            return dict(hit(row,metadata),documentId=row['document_id'],editionId=row['edition_id'],
                        text='' if row['needs_ocr'] else row['body'],prev=sibling(-1),next=sibling(1),
                        canReadRussian=bool(self.russian and row['format']=='pdf' and row['needs_ocr']),
                        canRender=row['format']=='pdf' or bool(scan_docx),historical=historical,
                        revisions=compare_layers(self.folder,db,row),
                        needsOcr=bool(row['needs_ocr']),quality=row['quality'],layer='layout' if row['derived'] and not row['ocr'] and not row['needs_ocr'] else None,
                        ocrModel={1:'Tesseract Fast',2:'Rivok Hebrew 2.2'}.get(row['ocr']),
                        **self.file_capabilities(db,sha))

class Handler(BaseHTTPRequestHandler):
    server_version='Knowledge'
    sys_version=''
    def log_message(self,*_):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def authorized_origin(self):
        return (self.headers.get_all('Host')==['127.0.0.1:'+str(self.server.server_port)] and
                self.headers.get_all('Origin')==[self.server.origin] and
                self.path in ['/v1/'+a for a in ('pair','challenge','reconnect','end-session','status','pause','resume','scan','search','page','original','unpair','russian','file','reveal','document-info')])

    def send(self,status,result):
        file=isinstance(result,FileDownload)
        raw=isinstance(result,bytes)
        body=result.body if file else result if raw else json.dumps(result,ensure_ascii=False,allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Content-Type',result.mime if file else 'image/png' if raw else 'application/json; charset=utf-8')
        if file:
            self.send_header('Content-Disposition',"attachment; filename=\"document\"; filename*=UTF-8''"+quote(result.name,safe=''))
        self.send_header('Cache-Control','private, no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'")
        self.send_header('Vary','Origin')
        if self.authorized_origin():
            self.send_header('Access-Control-Allow-Origin',self.server.origin)
            self.send_header('Access-Control-Allow-Methods','POST')
            self.send_header('Access-Control-Allow-Headers','Content-Type,Authorization')
            self.send_header('Access-Control-Expose-Headers','Content-Disposition,Content-Length')
            self.send_header('Access-Control-Allow-Private-Network','true')
            self.send_header('Access-Control-Max-Age','300')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if self.authorized_origin() and self.headers.get('Access-Control-Request-Method')=='POST':return self.send(204,b'')
        self.send(403,{'ok':False,'error':'access'})

    def do_POST(self):
        if not self.authorized_origin():
            # Drain only a tiny, explicitly framed body. Closing with unread
            # bytes can turn the denial into a TCP reset on Windows.
            size=self.headers.get('Content-Length','')
            if not self.headers.get('Transfer-Encoding') and size.isascii() and size.isdecimal() and len(size)<=4 and int(size)<8192:
                self.rfile.read(int(size))
            return self.send(403,{'ok':False,'error':'access'})
        try:
            if self.headers.get_content_type()!='application/json' or self.headers.get('Transfer-Encoding') or len(self.headers.get_all('Content-Length',[]))!=1:
                raise ValueError('invalid')
            size=int(self.headers['Content-Length'])
            if not 0<size<8192:raise ValueError('invalid')
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict):raise ValueError('invalid')
            action=self.path[4:]
            lib=self.server.library
            if len(self.headers.get_all('Authorization') or []) > 1:
                raise Denied('expired')
            bearer=self.headers.get('Authorization','')
            result=lib.access.authorize(action,data,bearer)
            if result is None:
                result=lib.operate(action,data,bearer) if action=='reveal' else lib.operate(action,data)
                if action in ('status','search','page','original','russian','file','document-info'):
                    lib.access.confirm_read(bearer)
            self.send(200,result if isinstance(result,(bytes,FileDownload)) else {'ok':True,**result})
        except Denied as e:
            self.send(409 if e.code=='profile' else 401,{'ok':False,'error':e.code})
        except (ValueError,TypeError) as e:
            error=str(e)
            self.send(400,{'ok':False,'error':error if error in ('version','unavailable','busy','file-too-large') else 'invalid'})
        except (BrokenPipeError,ConnectionError,TimeoutError):return
        except Exception:self.send(503,{'ok':False,'error':'unavailable'})

class Bridge(ThreadingHTTPServer):
    daemon_threads=True
    allow_reuse_address=False
    def __init__(self,library,port=PORT,origin=PRODUCTION):
        self.library=library
        self.origin=origin
        super().__init__(('127.0.0.1',port),Handler)

    def handle_error(self,*_):pass
    def server_close(self):
        if self.library is not None:self.library.engine.close()
        super().server_close()
