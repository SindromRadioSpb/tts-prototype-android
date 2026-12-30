"""Real R1 PC worker + synthetic disposable index, via loopback test transport.

No live mode, no production paths or credentials. JSON-lines IPC is confined
to the owning Node test process; do not print this fixture's output to users.
"""
import contextlib
import copy
import json
import pathlib
import random
import hashlib
import re
import ssl
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'tools' / 'knowledge-local'))
from bridge import Library
from build import extract, status, store
from catalog_db import connect, digest, refresh
from remote_worker import RemoteWorker

BASE = '/api/knowledge-remote/v1'
OWNER = 'synthetic-remote-a'
TITLE = 'SyntheticRemotePrivateTitle'
PAGE = 'SyntheticRemotePageBody. SyntheticRemoteQuery. שלום עולם.'


class FixtureVault:
    """Injected synthetic vault, survives worker restart in this process only.

    Production DPAPI and actual process/device persistence are separate tests.
    Never write a synthetic private key to disk, stdout or a browser response.
    """
    def __init__(self):
        self.record = None
        self.invalid = False
        self.saved = None
        self.identity = None

    def for_profile(self, folder, accountBinding, profileId, localKeyHash):
        identity = (str(folder), accountBinding, profileId, localKeyHash)
        if self.identity is not None and identity != self.identity:
            raise ValueError('fixture identity mismatch')
        self.identity = identity
        return self

    def exists(self):
        return self.record is not None or self.invalid

    def load(self):
        if self.invalid:
            raise ValueError('fixture vault unseal failed')
        return copy.deepcopy(self.record)

    def save(self, record, new_grant=False):
        if self.invalid:
            raise ValueError('fixture vault unseal failed')
        self.record = copy.deepcopy(record)

    def forget(self):
        self.record = None
        self.invalid = False


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def reply(**body):
    print(json.dumps(body, ensure_ascii=True), flush=True)


def main():
    if sys.stdout.isatty() or len(sys.argv) not in (3,4) or not re.fullmatch(r'[0-9]{4,5}', sys.argv[1]):
        raise ValueError('test harness only')
    port = int(sys.argv[1])
    if not 1024 < port < 65536 or port == 47839:
        raise ValueError('fixture port')
    # Cannot be redirected, redirected through environment proxies or switched
    # to any real host. This injection is not accessible through app UI/options.
    cert = pathlib.Path(sys.argv[2]).resolve(strict=True)
    if cert.name != 'fixture-cert.pem' or not cert.parent.name.startswith('lp-remote-e2e-'):
        raise ValueError('fixture CA')
    tls = ssl.create_default_context(cafile=str(cert))
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect(),
                                        urllib.request.HTTPSHandler(context=tls))

    def transport(path, raw_body, headers):
        if not re.fullmatch(re.escape(BASE) + r'/[a-z/-]+', path):
            raise ValueError('fixture route')
        req = urllib.request.Request(f'https://127.0.0.1:{port}' + path,
                                     data=raw_body, headers=headers, method='POST')
        try:
            with opener.open(req, timeout=5) as res:
                return res.status, res.read(262145)
        except urllib.error.HTTPError as err:
            return err.code, err.read(262145)

    with tempfile.TemporaryDirectory(prefix='lp-remote-pc-fixture-') as directory:
        root = pathlib.Path(directory).resolve()
        source = root / 'books'
        source.mkdir()
        data = root / 'index'
        data.mkdir()
        catalog = data / 'catalog.csv'
        # Generated, harmless source files only. Large HTML padding is a
        # comment; the actual visible source text is known and bounded.
        specs=[('tiny',1),('boundary',262145),('multi',2*1024*1024+1)]
        if len(sys.argv)>3 and sys.argv[3]=='large': specs.append(('large',64*1024*1024))
        expected={}
        rows=['status;id;local;sha256;title;author;rights']
        for name,size in specs:
            title=TITLE+name
            visible=PAGE+' '+name
            if size==1:
                file=name+'.txt';blob=b'X'
            else:
                file=name+'.html'
                start=('<!doctype html><html><body><p>'+visible+'</p><!--').encode('utf8')
                end=b'--></body></html>'
                blob=start+b'Z'*(size-len(start)-len(end))+end
            (source/file).write_bytes(blob)
            sha=hashlib.sha256(blob).hexdigest()
            rows.append(f'saved;{name};{file};{sha};{title};Fixture;fixture owner generated public domain')
            expected[name]=dict(bytes=len(blob),sha256=sha,filename=file,title=title,query=title,visible=('X' if size==1 else visible))
            del blob
        catalog.write_text('\n'.join(rows)+'\n',encoding='utf8')
        with contextlib.closing(connect(data)) as db:
            for path, sha, row in refresh(db, data, catalog, root=source):
                task=(source,path,sha,False)
                # Use actual extraction for small cases. For the 64MiB
                # generated HTML comment, insert its exact known visible text
                # through the real index writer, not a synthetic HTTP page.
                if pathlib.Path(path).name=='large.html':
                    st=pathlib.Path(path).stat()
                    store(db,task,('ready',st.st_size,st.st_mtime_ns,[(0,'fixture-large',None,expected['large']['visible'],0,None)]))
                else:
                    store(db,task,extract(task))
            with contextlib.redirect_stdout(sys.stderr):
                status(db, data, 'ready', time.monotonic(), len(specs))
        library = Library(data, catalog, source_root=source)
        worker = None
        try:
            # Real local binding via the same authorization path; synthetic SPKI
            # only, no actual browser account and no durable test private key.
            spki = subprocess.check_output(['node', '-e', "const c=require('node:crypto');const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});process.stdout.write(k.publicKey.export({format:'der',type:'spki'}).toString('base64url'))"], timeout=5).decode('ascii')
            library.access.authorize('pair', {'owner':OWNER,'code':library.access.code,'publicKey':spki}, '')
            deadline = time.monotonic() + 30
            while not library.engine.lex.ready and time.monotonic() < deadline:
                time.sleep(.1)
            if not library.engine.lex.ready:
                raise RuntimeError('fixture index unavailable')
            vault = FixtureVault()
            def new_worker():
                return RemoteWorker(library, transport=transport, desktop_unlocked=lambda:True,
                                    vault_factory=vault.for_profile)
            worker = new_worker()
            reply(ready=True,expected=expected)
            for line in sys.stdin:
                msg = json.loads(line)
                action = msg.get('action')
                if action == 'stop':
                    break
                if action == 'enable':
                    worker.enable(remember=True)
                elif action == 'file_allow':
                    worker.set_file_allowed(msg['allowed'])
                elif action == 'snapshot':
                    pass
                elif action == 'approve_claim':
                    worker.approve_claim()
                elif action == 'approve_pair':
                    worker.approve_pair(msg['pairId'], msg['sas'])
                elif action == 'revoke_phone':
                    worker.revoke_phone(msg['phoneId'])
                elif action == 'disable':
                    if worker.disable() is not True:
                        raise ValueError('fixture relay stop not confirmed')
                elif action == 'forget':
                    worker.disable(forget=True)
                elif action == 'snapshot_vault':
                    if not vault.exists():raise ValueError('fixture vault not recorded')
                    if len(vault.record.get('pins',[]))!=2:raise ValueError('fixture must snapshot both pins')
                    vault.saved = copy.deepcopy(vault.record)
                elif action == 'save_stale_vault':
                    if vault.saved is None:raise ValueError('fixture vault backup absent')
                    worker.disable()
                    worker.join(10)
                    vault.record = copy.deepcopy(vault.saved)
                elif action == 'restart':
                    worker.disable()
                    worker.join(10)
                    worker = new_worker()
                    worker.enable(remember=True)
                elif action == 'invalid_vault':
                    worker.disable()
                    worker.join(10)
                    vault.invalid = True
                    worker = new_worker()
                    try:
                        worker.enable(remember=True)
                    except (ValueError,RuntimeError,OSError):
                        pass
                elif action == 'missing_vault':
                    worker.disable()
                    worker.join(10)
                    vault.forget()
                    worker = new_worker()
                    try:
                        worker.enable(remember=True)
                    except (ValueError,RuntimeError,OSError):
                        pass
                else:
                    raise ValueError('test command')
                reply(snapshot=worker.snapshot() | (worker.claim_data() or {}))
        finally:
            if worker is not None:
                worker.disable(forget=True)
                worker.join(5)
            library.engine.close()


if __name__ == '__main__':
    main()
