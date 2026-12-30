"""Windows CurrentUser DPAPI vault for explicitly remembered R1 grants only.

Secrets never persist outside a DPAPI envelope. No portable/plain fallback,
no session or ECDH state, no credentials exposed to browser APIs or logs.
"""
import base64
import ctypes
from ctypes import wintypes
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import stat

MAX_BLOB=128*1024
REPARSE=0x400
RECORD_KEYS={'version','pcId','profileId','accountBinding','localKeyHash','publicKey','privateKeyDer','generation','pins','allowLocked'}


def _fixed(value,size):return isinstance(value,str) and re.fullmatch('[a-f0-9]{'+str(size)+'}',value) is not None


def _b64(value,size=None):
    if not isinstance(value,str) or not re.fullmatch('[A-Za-z0-9_-]+',value) or len(value)>2048:return False
    try:data=base64.urlsafe_b64decode(value+'='*(-len(value)%4))
    except (ValueError,TypeError):return False
    return (size is None or len(data)==size) and base64.urlsafe_b64encode(data).decode('ascii').rstrip('=')==value


def _pub(key):return isinstance(key,dict) and set(key)=={'kty','crv','x','y'} and key['kty']=='EC' and key['crv']=='P-256' and _b64(key['x'],32) and _b64(key['y'],32)


def _json(raw):
    def strict(items):
        result={}
        for key,value in items:
            if key in result:raise ValueError('unavailable')
            result[key]=value
        return result
    return json.loads(raw,object_pairs_hook=strict)


def _check_regular(path):
    info=path.lstat()
    if not stat.S_ISREG(info.st_mode) or getattr(info,'st_file_attributes',0)&REPARSE:raise ValueError('unavailable')
    if info.st_size>MAX_BLOB:raise ValueError('unavailable')


class _Blob(ctypes.Structure):
    _fields_=[('cbData',wintypes.DWORD),('pbData',ctypes.POINTER(ctypes.c_ubyte))]


def _dpapi(raw,entropy,decrypt=False):
    if os.name!='nt':raise ValueError('unavailable')
    crypt=ctypes.WinDLL('crypt32',use_last_error=True);kernel=ctypes.WinDLL('kernel32',use_last_error=True)
    inp_buffer=(ctypes.c_ubyte*len(raw)).from_buffer_copy(raw)
    entropy_buffer=(ctypes.c_ubyte*len(entropy)).from_buffer_copy(entropy)
    inp=_Blob(len(raw),inp_buffer);extra=_Blob(len(entropy),entropy_buffer);out=_Blob()
    kernel.LocalFree.argtypes=[ctypes.c_void_p];kernel.LocalFree.restype=ctypes.c_void_p
    fn=crypt.CryptUnprotectData if decrypt else crypt.CryptProtectData
    fn.argtypes=[ctypes.POINTER(_Blob),ctypes.c_void_p,ctypes.POINTER(_Blob),ctypes.c_void_p,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(_Blob)]
    fn.restype=wintypes.BOOL
    try:
        if not fn(ctypes.byref(inp),None,ctypes.byref(extra),None,None,1,ctypes.byref(out)):raise ValueError('unavailable')
        if not out.pbData or not 0<out.cbData<=MAX_BLOB:raise ValueError('unavailable')
        return ctypes.string_at(out.pbData,out.cbData)
    finally:
        ctypes.memset(inp_buffer,0,len(raw));ctypes.memset(entropy_buffer,0,len(entropy))
        if out.pbData:
            ctypes.memset(out.pbData,0,out.cbData);kernel.LocalFree(out.pbData)


def _private_acl(path):
    """Protected DACL with a single current-process user SID full access ACE."""
    if os.name!='nt':raise ValueError('unavailable')
    kernel=ctypes.WinDLL('kernel32',use_last_error=True);advapi=ctypes.WinDLL('advapi32',use_last_error=True)
    kernel.GetCurrentProcess.restype=wintypes.HANDLE
    kernel.CloseHandle.argtypes=[wintypes.HANDLE];kernel.CloseHandle.restype=wintypes.BOOL
    kernel.LocalFree.argtypes=[ctypes.c_void_p];kernel.LocalFree.restype=ctypes.c_void_p
    token=wintypes.HANDLE();sid_string=ctypes.c_void_p();descriptor=ctypes.c_void_p()
    advapi.OpenProcessToken.argtypes=[wintypes.HANDLE,wintypes.DWORD,ctypes.POINTER(wintypes.HANDLE)];advapi.OpenProcessToken.restype=wintypes.BOOL
    advapi.GetTokenInformation.argtypes=[wintypes.HANDLE,ctypes.c_int,ctypes.c_void_p,wintypes.DWORD,ctypes.POINTER(wintypes.DWORD)];advapi.GetTokenInformation.restype=wintypes.BOOL
    advapi.ConvertSidToStringSidW.argtypes=[ctypes.c_void_p,ctypes.POINTER(ctypes.c_void_p)];advapi.ConvertSidToStringSidW.restype=wintypes.BOOL
    advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,ctypes.POINTER(ctypes.c_void_p),ctypes.c_void_p];advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW.restype=wintypes.BOOL
    advapi.SetFileSecurityW.argtypes=[wintypes.LPCWSTR,wintypes.DWORD,ctypes.c_void_p];advapi.SetFileSecurityW.restype=wintypes.BOOL
    try:
        if not advapi.OpenProcessToken(kernel.GetCurrentProcess(),0x0008,ctypes.byref(token)):raise ValueError('unavailable')
        needed=wintypes.DWORD();advapi.GetTokenInformation(token,1,None,0,ctypes.byref(needed))
        if not 0<needed.value<65536:raise ValueError('unavailable')
        info=ctypes.create_string_buffer(needed.value)
        if not advapi.GetTokenInformation(token,1,info,needed,ctypes.byref(needed)):raise ValueError('unavailable')
        sid=ctypes.cast(info,ctypes.POINTER(ctypes.c_void_p))[0]
        if not sid or not advapi.ConvertSidToStringSidW(sid,ctypes.byref(sid_string)):raise ValueError('unavailable')
        sddl='D:P(A;;FA;;;'+ctypes.wstring_at(sid_string)+')'
        if not advapi.ConvertStringSecurityDescriptorToSecurityDescriptorW(sddl,1,ctypes.byref(descriptor),None):raise ValueError('unavailable')
        if not advapi.SetFileSecurityW(str(path),0x80000004,descriptor):raise ValueError('unavailable')
    finally:
        if descriptor:kernel.LocalFree(descriptor)
        if sid_string:kernel.LocalFree(sid_string)
        if token:kernel.CloseHandle(token)


class RemoteVault:
    def __init__(self,folder,accountBinding,profileId,localKeyHash):
        self.folder=Path(folder).resolve(strict=True)
        if not _fixed(accountBinding,64) or not _fixed(profileId,32) or not _fixed(localKeyHash,64):raise ValueError('unavailable')
        self.account=accountBinding;self.profile=profileId;self.localKeyHash=localKeyHash
        self.path=self.folder/'remote-trust.dpapi';self.revoked=self.folder/'remote-trust.revoked'
        self.entropy=hashlib.sha256(('LinguistPro remote trust v1:'+accountBinding+':'+profileId+':'+localKeyHash).encode()).digest()

    def _validate(self,record):
        if (not isinstance(record,dict) or not RECORD_KEYS<=set(record)<=RECORD_KEYS|{'allowRender','allowFile'} or type(record['version']) is not int or record['version']!=1 or
                not _fixed(record['pcId'],32) or record['profileId']!=self.profile or record['accountBinding']!=self.account or record['localKeyHash']!=self.localKeyHash or
                not _pub(record['publicKey']) or not _b64(record['privateKeyDer']) or type(record['generation']) is not int or not 1<=record['generation']<=2**53-1 or
                type(record['allowLocked']) is not bool or type(record.get('allowRender',False)) is not bool or type(record.get('allowFile',False)) is not bool or not isinstance(record['pins'],list) or len(record['pins'])>3):raise ValueError('unavailable')
        seen=set()
        for pin in record['pins']:
            if (not isinstance(pin,dict) or set(pin)!={'phoneId','phoneSigningKey'} or not _fixed(pin['phoneId'],32) or
                    pin['phoneId'] in seen or not _pub(pin['phoneSigningKey'])):raise ValueError('unavailable')
            seen.add(pin['phoneId'])
        return record

    def exists(self):
        # No decrypt on UI refresh. Tombstone always wins an old sealed file.
        return not os.path.lexists(self.revoked) and self.path.is_file()

    def load(self):
        if os.name!='nt':raise ValueError('unavailable')
        if os.path.lexists(self.revoked) or not self.path.exists():return None
        try:
            _check_regular(self.path)
            from remote_source import _windows_open
            with _windows_open(self.folder,(self.path.name,)) as src:blob=src.read(MAX_BLOB+1)
            if not blob or len(blob)>MAX_BLOB:raise ValueError('unavailable')
            return self._validate(_json(_dpapi(blob,self.entropy,True)))
        except (OSError,ValueError,TypeError):raise ValueError('unavailable') from None

    def save(self,record,new_grant=False):
        if os.name!='nt' or os.path.lexists(self.revoked) and not new_grant:raise ValueError('unavailable')
        self._validate(record)
        # Only encrypted bytes ever reach a temporary file; install exact DACL
        # before exposing it at the final path. Atomic replacement, no fallback.
        blob=_dpapi(json.dumps(record,ensure_ascii=True,separators=(',',':'),allow_nan=False).encode(),self.entropy)
        tmp=self.folder/('remote-trust-'+secrets.token_hex(12)+'.tmp')
        try:
            if self.path.exists():_check_regular(self.path)
            with tmp.open('xb') as f:f.write(blob);f.flush();os.fsync(f.fileno())
            _private_acl(tmp);os.replace(tmp,self.path);_check_regular(self.path)
            if new_grant and os.path.lexists(self.revoked):self.revoked.unlink()
        except (OSError,ValueError):raise ValueError('unavailable') from None
        finally:
            try:tmp.unlink(missing_ok=True)
            except OSError:pass

    def forget(self):
        forget_profile(self.folder)


def forget_profile(folder):
        folder=Path(folder).resolve(strict=True)
        path=folder/'remote-trust.dpapi';revoked=folder/'remote-trust.revoked'
        # Tombstone precedes deletion. Even if a scanner locks the ciphertext,
        # future loads fail closed. No secret in this marker.
        try:
            if os.path.lexists(revoked):_check_regular(revoked)
            else:
                with revoked.open('xb') as f:f.write(b'revoked\n');f.flush();os.fsync(f.fileno())
            _private_acl(revoked)
        except (OSError,ValueError):raise ValueError('unavailable') from None
        try:
            if path.exists():_check_regular(path);path.unlink()
        except (OSError,ValueError):pass
