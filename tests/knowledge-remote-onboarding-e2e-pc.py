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
        # 61 independent complete synthetic texts exercise real lexical search,
        # exact source metadata, translated title and multiple result pages.
        expected={}
        rows=['status;id;local;sha256;title;author;rights;title_ru;author_ru;year;section;description_ru;source_url']
        for n in range(1,62):
            ident=f'onboard-{n:02d}'
            title=f'SyntheticOnboardingTitle {n:02d}'
            title_ru=f'Тестовая книга {n:02d}'
            author=f'SyntheticOnboardingAuthor {n:02d}'
            author_ru=f'Тестовый автор {n:02d}'
            body=f'SyntheticOnboardingQuery. SyntheticOnboardingPage {n:02d}. ספר בדיקה.'
            desc=f'Тестовое описание {n:02d}'
            file=ident+'.txt';blob=body.encode('utf8');sha=hashlib.sha256(blob).hexdigest()
            (source/file).write_bytes(blob)
            rows.append(f'saved;{ident};{file};{sha};{title};{author};fixture owner;{title_ru};{author_ru};2024;SyntheticOnboardingSection;{desc};https://example.invalid/{ident}')
            expected[ident]=dict(title=title,title_ru=title_ru,author=author,author_ru=author_ru,body=body,description_ru=desc,sha256=sha,file=file)
        catalog.write_text('\n'.join(rows)+'\n',encoding='utf8')
        with contextlib.closing(connect(data)) as db:
            for path, sha, row in refresh(db, data, catalog, root=source):
                task=(source,path,sha,False)
                store(db,task,extract(task))
            with contextlib.redirect_stdout(sys.stderr):
                status(db,data,'ready',time.monotonic(),len(expected))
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
                elif action == 'rate_counts':
                    # Observational only: neither advance clock nor mutate the
                    # real worker's shared operation quotas.
                    now = time.monotonic()
                    reply(snapshot={name:sum(now-t<60 for t in tuple(q)) for name,q in worker.rate.items()})
                    continue
                elif action == 'claim_data':
                    reply(claim=worker.claim_data());continue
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
                elif action == 'resume_existing':
                    worker.disable()
                    worker.join(10)
                    # Simulate updated/restarted launcher with durable pairing,
                    # but no live loopback browser lease.
                    library.access.sessions.clear()
                    worker = new_worker()
                    worker.resume_existing()
                elif action == 'can_resume':
                    reply(resume=worker.can_resume_existing());continue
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
                reply(snapshot=worker.snapshot())
        finally:
            if worker is not None:
                worker.disable(forget=True)
                worker.join(5)
            library.engine.close()


if __name__ == '__main__':
    main()
