"""Send the texts of this computer's library to the person's own LinguistPro account.

Reads the index only (mode=ro), so the library program keeps working beside it. Paths and search queries never
leave the computer; the files themselves go only through send_originals, to a site that asks for them.
Standard library only; no titles in any output.
"""
from __future__ import annotations

import argparse
import gzip
import hashlib
import http.client
import json
import os
from collections import namedtuple
from concurrent.futures import FIRST_COMPLETED, ThreadPoolExecutor, wait
from pathlib import Path
import platform
import secrets
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import webbrowser

from catalog_db import catalog_metadata, connect

SITE = 'https://linguistpro.kolosei.com'
API = '/api/me/library'
PAUSE, PATIENCE, THREADS, BATCH = 1.0, 900, 4, 500
PART, WHOLE, SENDERS = 8 * 1024 * 1024, 64 * 1024 * 1024, 2
Summary = namedtuple('Summary', 'books pages sent skipped failed')
Files = namedtuple('Files', 'total sent postponed')


class CloudError(RuntimeError):
    """The message is the name of a text shown to the person; `answer` is what the site said."""
    answer = {}


class Stopped(CloudError):
    pass


def checked_site(url):
    part = urllib.parse.urlsplit(url)
    if part.username or part.password or part.path.strip('/') or not (part.scheme == 'https' or (part.scheme == 'http' and part.hostname == '127.0.0.1')):
        raise CloudError('cloudFailed')
    return url.rstrip('/')


# ── the key of this computer: readable only by the Windows account that made it ──
def _protect(data, back=False):
    if sys.platform != 'win32':
        return data
    import ctypes
    from ctypes import wintypes

    class Blob(ctypes.Structure):
        _fields_ = [('size', wintypes.DWORD), ('data', ctypes.POINTER(ctypes.c_char))]
    source, result = Blob(len(data), ctypes.cast(ctypes.create_string_buffer(data, len(data)), ctypes.POINTER(ctypes.c_char))), Blob()
    call = ctypes.windll.crypt32.CryptUnprotectData if back else ctypes.windll.crypt32.CryptProtectData
    if not call(ctypes.byref(source), None, None, None, None, 1, ctypes.byref(result)):
        raise OSError('dpapi')
    try:
        return ctypes.string_at(result.data, result.size)
    finally:
        ctypes.windll.kernel32.LocalFree(ctypes.cast(result.data, ctypes.c_void_p))


def _key_file(folder):
    return Path(folder) / 'cloud-key.bin'


def keep_key(folder, key):
    path = _key_file(folder)
    tmp = path.with_suffix('.tmp')
    tmp.write_bytes(_protect(key.encode('ascii')))
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def saved_key(folder):
    try:
        return _protect(_key_file(folder).read_bytes(), back=True).decode('ascii') or None
    except (OSError, ValueError):
        return None


def forget_key(folder):
    _key_file(folder).unlink(missing_ok=True)


# ── requests: a restart of the site or a broken line is waited out ──
def _request(site, method, path, body=None, key=None, stop=None, packed=False, on_wait=None):
    data = body if packed else json.dumps(body, ensure_ascii=False).encode('utf-8')
    headers = {'Content-Type': 'application/octet-stream' if packed else 'application/json', 'User-Agent': 'LinguistPro-Library'}
    if key:
        headers['Authorization'] = 'Library ' + key
    pause, give_up = PAUSE, time.monotonic() + PATIENCE
    while True:
        if stop and stop.is_set():
            raise Stopped('cloudStopped')
        try:
            with urllib.request.urlopen(urllib.request.Request(site + path, data=data, headers=headers, method=method), timeout=180) as r:
                return json.loads(r.read())
        except urllib.error.HTTPError as e:
            with e:
                raw = e.read() if e.code not in (429, 502, 503, 504) else None
            if raw is not None:
                try:
                    answer = json.loads(raw)
                    code = answer.get('error')
                except (ValueError, AttributeError):
                    answer, code = {}, None
                if code or e.code != 404:   # a bare 404 is the proxy between two versions of the site
                    trouble = CloudError({'DEVICE_DISCONNECTED': 'cloudDisconnected', 'LIBRARY_FULL': 'cloudFull', 'CLOUD_CONSENT_REQUIRED': 'cloudConsent',
                                      'CONNECT_EXPIRED': 'cloudExpired', 'SCAN_STALE': 'cloudBusy'}.get(code, 'cloudFailed:' + str(code or e.code)))
                    trouble.answer = answer
                    raise trouble from None
        except (OSError, ValueError, http.client.HTTPException):   # also an answer cut off in the middle
            pass
        if time.monotonic() > give_up:
            raise CloudError('cloudOffline')
        if on_wait:
            on_wait()
        if stop:
            stop.wait(pause)
        else:
            time.sleep(pause)
        pause = min(30 * PAUSE, pause * 2)


# ── the books ──
def clean(text):
    """The same normalisation as mylibrary/textVersion.js."""
    text = str('' if text is None else text).replace('\0', '\ufffd')
    try:
        text.encode('utf-8')
        return text
    except UnicodeEncodeError:   # halves of surrogate pairs: a whole pair is a character, a half is not
        return text.encode('utf-16-le', 'surrogatepass').decode('utf-16-le', 'replace')


def text_version(pages):
    h = hashlib.sha256()
    for p in pages:
        body = clean(p['text']).encode('utf-8')
        h.update(('%d|%s|%d|%d|' % (p['n'], p['anchor'], 1 if p['needsOcr'] else 0, len(body))).encode('utf-8'))
        h.update(body)
    return h.hexdigest()


def pages_of(db, sha):
    return [{'n': r['n'], 'anchor': r['anchor'], 'printed': r['printed'], 'chapter': r['chapter'], 'text': clean(r['body']),
             'needsOcr': bool(r['needs_ocr']), 'ocr': bool(r['ocr'])}
            for r in db.execute('SELECT n,anchor,printed,body,ocr,needs_ocr,chapter FROM pages WHERE sha=? AND active=1 ORDER BY n', (sha,))]


def books_of(folder, db):
    """One row for each file of a book; no paths in it, only the name of the top folder."""
    extra = catalog_metadata(folder, db)
    # A file that cannot be reached now (its disk is off, another program holds it) is still a book of the library.
    rows = [dict(r) for r in db.execute("""SELECT d.sha,d.title,d.author,d.format,d.kind,d.year,f.path FROM docs d JOIN files f ON f.sha=d.sha AND f.active=1
        WHERE EXISTS(SELECT 1 FROM pages p WHERE p.sha=d.sha AND p.active=1) ORDER BY d.sha,f.path""")]
    split = [Path(r['path'].replace('\\', '/')).parts for r in rows]
    root = os.path.commonprefix([p[:-1] for p in split]) if split else ()
    out = []
    for r, parts in zip(rows, split):
        m, inside = extra.get(r['sha'], {}), parts[len(root):-1]
        title = clean(r['title']).strip() or Path(parts[-1]).stem
        out.append({'key': hashlib.sha256(os.path.normcase(r['path']).encode('utf-8', 'replace')).hexdigest(), 'sha': r['sha'], 'folder': clean(inside[0])[:240] if inside else '',
                    'meta': {'title': title[:320], 'titleRu': m.get('title_ru', ''), 'author': clean(r['author']), 'authorRu': m.get('author_ru', ''), 'kind': clean(r['kind']),
                             'year': clean(m.get('year') or r['year']), 'section': m.get('section', ''), 'description': m.get('description_ru') or m.get('note_ru', ''), 'format': r['format']}})
    return out


def upload(folder, site, key, progress=lambda _: None, stop=None):
    site = checked_site(site)
    stop = stop or threading.Event()
    db = connect(folder, readonly=True)
    try:
        files = books_of(folder, db)
        # While files are being read it is not known what they replace: such a look only adds books.
        whole = not db.execute("SELECT 1 FROM files WHERE active=1 AND status='pending' LIMIT 1").fetchone()
        order = list(dict.fromkeys(f['sha'] for f in files))
        if not order:
            raise CloudError('cloudEmpty')   # an empty index is a trouble here, not a wish to clear the account
        done, total = {'books': 0, 'pages': 0, 'sent': 0, 'failed': 0}, len(order)
        say = lambda waiting=False: progress({'done': done['books'], 'total': total, **({'waiting': True} if waiting else {})})
        ask = lambda method, path, body=None, packed=False: _request(site, method, API + path, body, key, stop, packed, lambda: say(True))
        source = 'program-' + hashlib.sha256(os.path.normcase(str(Path(folder).resolve())).encode('utf-8')).hexdigest()[:24]
        scan = '/scans/' + ask('POST', '/scans', {'sourceId': source, 'kind': 'program', 'name': platform.node()[:60] or 'PC'})['scanId']
        by_sha = {}
        for f in files:
            by_sha.setdefault(f['sha'], []).append(f)

        def put(sha, body):
            ask('PUT', scan + '/books/' + sha, body, packed=True)

        def settle(jobs, all_of_them=False):
            while jobs and (all_of_them or len(jobs) >= THREADS * 2):
                ready, _ = wait(jobs, return_when=FIRST_COMPLETED)
                for job in ready:
                    jobs.pop(job)
                    try:
                        job.result()
                        done['sent'] += 1
                    except CloudError as e:
                        if str(e).split(':')[0] != 'cloudFailed':
                            raise
                        done['failed'] += 1
                    done['books'] += 1
                    say()

        with ThreadPoolExecutor(THREADS) as pool:
            jobs = {}
            try:
                for at in range(0, total, BATCH):
                    part, listed = order[at:at + BATCH], []
                    for sha in part:
                        if stop.is_set():
                            raise Stopped('cloudStopped')
                        pages = pages_of(db, sha)
                        done['pages'] += len(pages)
                        version = text_version(pages)
                        listed += [{**f, 'textSha': version} for f in by_sha[sha]]
                    missing = set()
                    for i in range(0, len(listed), 1000):
                        missing.update(ask('POST', scan + '/files', {'files': listed[i:i + 1000], 'total': total})['missing'])
                    done['books'] += len(part) - len(missing)
                    say()
                    for sha in part:
                        if sha not in missing:
                            continue
                        pages = pages_of(db, sha)   # read again: recognition may have changed the text since the listing
                        body = gzip.compress(json.dumps({'textSha': text_version(pages), 'pages': pages}, ensure_ascii=False).encode('utf-8'), 6)
                        jobs[pool.submit(put, sha, body)] = sha
                        settle(jobs)
                settle(jobs, True)
            except BaseException:
                stop_all = [j for j in jobs if not j.cancel()]
                wait(stop_all, timeout=30)
                raise
        if whole:
            ask('POST', scan + '/finish', {})
        return Summary(total, done['pages'], done['sent'], total - done['sent'] - done['failed'], done['failed'])
    except CloudError as e:
        if str(e) == 'cloudDisconnected':
            forget_key(folder)
        raise
    finally:
        db.close()


# ── the files themselves ──
def _digest(stream):
    return hashlib.file_digest(stream, 'sha256').hexdigest()


def _send_file(f, offset, ask, stop):
    """True when the site has the whole file; False when the file is not the one of the index now."""
    path = Path(f['path'])
    same = lambda: (lambda st: st.st_size == f['bytes'] and st.st_mtime_ns == f['modified_ns'])(path.stat())
    try:
        if not same():
            return False
        with path.open('rb') as source:
            data = source.read() if f['bytes'] <= WHOLE else None
            if (hashlib.sha256(data).hexdigest() if data is not None else _digest(source)) != f['sha']:
                return False
            for _ in range(f['bytes'] // PART + 20):   # every part and a few corrections of the place
                if stop.is_set():
                    raise Stopped('cloudStopped')
                if data is not None:
                    part = data[offset:offset + PART]
                else:
                    source.seek(offset)
                    part = source.read(min(PART, f['bytes'] - offset))
                    if not same():
                        return False
                try:
                    r = ask('PUT', '/originals/%s?offset=%d&total=%d' % (f['sha'], offset, f['bytes']), part, True)
                except CloudError as e:
                    if e.answer.get('error') != 'ORIGINAL_OFFSET':
                        raise
                    offset = int(e.answer.get('offset', 0))
                    continue
                if r['ready']:
                    return True
                offset = r['offset']
    except OSError:   # the disk is off, another program holds the file
        return False
    return False


class _Either:
    """Set when the person stops the program or when one of these files met trouble; the program itself goes on."""
    def __init__(self, outer):
        self.outer, self.own = outer, threading.Event()

    def set(self):
        self.own.set()

    def is_set(self):
        return self.own.is_set() or self.outer.is_set()

    def wait(self, seconds):
        until = time.monotonic() + seconds
        while not self.is_set() and time.monotonic() < until:
            self.own.wait(min(.5, max(0, until - time.monotonic())))
        return self.is_set()


def send_originals(folder, site, key, progress=lambda _: None, stop=None, unlisted=None):
    """The site names what it lacks and from which place; what is read or ordered there goes first."""
    site, stop = checked_site(site), _Either(stop or threading.Event())
    db = connect(folder, readonly=True)
    try:
        rows = {r['sha']: dict(r) for r in db.execute("""SELECT f.path,f.sha,f.bytes,f.modified_ns,d.format FROM files f JOIN docs d ON d.sha=f.sha
            WHERE f.active=1 AND f.status='ready' AND f.bytes>0 ORDER BY f.path DESC""")}
    finally:
        db.close()
    files = list(rows.values())
    done = {'sent': 0, 'postponed': 0}
    say = lambda left, waiting=False: progress({'done': len(files) - left, 'total': len(files), **({'waiting': True} if waiting else {})})
    ask = lambda method, path, body, packed=False: _request(site, method, API + path, body, key, stop, packed)
    missing, first = {}, []
    try:
        for i in range(0, len(files), 1000):
            r = ask('POST', '/originals/wanted', {'files': [{'sha': f['sha'], 'bytes': f['bytes'], 'format': {'htm': 'html'}.get(f['format'], f['format'])} for f in files[i:i + 1000]],
                                                  **({} if unlisted is None else {'unlisted': unlisted})})
            missing.update((m['sha'], m['offset']) for m in r['missing'])
            first += r['first']
        order = list(dict.fromkeys(first + list(missing)))
        say(len(order))
        with ThreadPoolExecutor(SENDERS) as pool:
            def one(sha):
                if stop.is_set():   # the thousands still in the queue are not read any more
                    raise Stopped('cloudStopped')
                try:
                    return _send_file(rows[sha], missing[sha], ask, stop)
                except CloudError as e:
                    if str(e).split(':')[0] != 'cloudFailed':
                        stop.set()   # no net, no key: the other files would only wait for the same
                        raise
                    return False
            jobs = [pool.submit(one, sha) for sha in order]
            trouble = None
            for n, job in enumerate(jobs, 1):
                try:
                    done['sent' if job.result() else 'postponed'] += 1
                    say(len(order) - n)
                except CloudError as e:
                    if trouble is None or isinstance(trouble, Stopped):
                        trouble = e
            if trouble:
                raise trouble
    except CloudError as e:
        if str(e) == 'cloudFailed:BOOK_NOT_FOUND':   # this site keeps no files
            return Files(0, 0, 0)
        if str(e) == 'cloudDisconnected':
            forget_key(folder)
        raise
    return Files(len(files), done['sent'], done['postponed'])


def connect_account(site, folder, browser=webbrowser.open_new_tab, label=None, stop=None, patience=600):
    """The site sees only a hash of our secret; the person presses one button there, then the key comes here."""
    site, verifier = checked_site(site), secrets.token_urlsafe(32)
    challenge = hashlib.sha256(verifier.encode('ascii')).hexdigest()
    browser('%s/knowledge.html#connect=%s&name=%s' % (site, challenge, urllib.parse.quote((label or platform.node())[:60], safe='')))
    until = time.monotonic() + patience
    while time.monotonic() < until:
        r = _request(site, 'POST', '/api/library-connect', {'verifier': verifier}, stop=stop)
        if r.get('key'):
            keep_key(folder, r['key'])
            return r['key']
        (stop or threading.Event()).wait(3 * PAUSE)
    raise CloudError('cloudExpired')


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--data', type=Path, required=True, help='the folder of the library profile, with index.sqlite in it')
    parser.add_argument('--site', default=SITE)
    parser.add_argument('--dry-run', action='store_true', help='count the books and pages, send nothing')
    args = parser.parse_args(argv)
    if not (args.data / 'index.sqlite').is_file():
        print(json.dumps({'error': 'cloudEmpty'}))
        return 1
    try:
        if args.dry_run:
            db = connect(args.data, readonly=True)
            try:
                shas = {f['sha'] for f in books_of(args.data, db)}
                pages = sum(r['c'] for r in db.execute('SELECT sha,COUNT(*) c FROM pages WHERE active=1 GROUP BY sha') if r['sha'] in shas)
            finally:
                db.close()
            print(json.dumps({'books': len(shas), 'pages': pages}))
            return 0
        key = saved_key(args.data) or connect_account(args.site, args.data)
        shown = [0.0]

        def progress(state):
            if time.monotonic() - shown[0] > 10 or state['done'] == state['total']:
                shown[0] = time.monotonic()
                print(json.dumps(state), flush=True)
        print(json.dumps(upload(args.data, args.site, key, progress)._asdict()))
        return 0
    except CloudError as e:
        print(json.dumps({'error': str(e)}))
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
