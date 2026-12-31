"""Run python -B tests/library-cloud-upload.py. A stub site on this computer, synthetic books only."""
import gzip
import hashlib
import io
import json
import sys
import tempfile
import threading
import unittest
from contextlib import redirect_stdout
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / 'tools/knowledge-local'))
import catalog_db
import cloud_upload as cloud

sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
KEY = 'lpl_' + 'k' * 43


class Site:
    """Answers as the real routes do; `trouble(method, path, count)` may return a status to fail with."""
    def __init__(self):
        self.books, self.files, self.puts, self.calls = {}, {}, [], []
        self.trouble = lambda *_: None
        self.key, self.challenge, self.finished = KEY, None, 0
        site, lock = self, threading.Lock()

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_): pass
            def answer(self, status, body):
                raw = json.dumps(body).encode()
                self.send_response(status); self.send_header('Content-Length', str(len(raw))); self.end_headers(); self.wfile.write(raw)
            def handle_one(self):
                raw = self.rfile.read(int(self.headers.get('Content-Length') or 0))
                path = self.path.replace('/api/me/library', '')
                with lock:
                    site.calls.append((self.command, path))
                    bad = site.trouble(self.command, path, len(site.calls))
                    if bad == 'cut': self.close_connection = True; self.connection.close(); return
                    if bad == 'gone': self.send_response(404); self.send_header('Content-Length', '19'); self.end_headers(); self.wfile.write(b'404 page not found\n'); return
                    if bad: return self.answer(bad, {'ok': False, 'error': {507: 'LIBRARY_FULL', 413: 'BOOK_TOO_LARGE'}.get(bad, 'BUSY')})
                    if path == '/api/library-connect':
                        known = hashlib.sha256(json.loads(raw)['verifier'].encode()).hexdigest() == site.challenge
                        return self.answer(200, {'ok': True, 'key': site.key, 'deviceId': 'd'} if known else {'ok': True, 'pending': True})
                    if self.headers.get('Authorization') != 'Library ' + site.key: return self.answer(401, {'ok': False, 'error': 'DEVICE_DISCONNECTED'})
                    if path == '/scans': site.source = json.loads(raw); return self.answer(200, {'ok': True, 'scanId': 's1'})
                    if path == '/scans/s1/files':
                        rows = json.loads(raw)['files']; assert len(rows) <= 1000
                        site.files.update({r['key']: r for r in rows})
                        return self.answer(200, {'ok': True, 'missing': sorted({r['sha'] for r in rows if site.books.get(r['sha'], {}).get('textSha') != r['textSha']})})
                    if path.startswith('/scans/s1/books/'):
                        body = json.loads(gzip.decompress(raw)); site.puts.append(path[-64:])
                        if cloud.text_version(body['pages']) != body['textSha']: return self.answer(400, {'ok': False, 'error': 'BOOK_DAMAGED'})
                        site.books[path[-64:]] = body
                        return self.answer(200, {'ok': True})
                    if path == '/scans/s1/finish': site.finished += 1; return self.answer(200, {'ok': True, 'books': len(site.books), 'removed': 0})
                    self.answer(404, {'ok': False})
            do_GET = do_POST = do_PUT = handle_one

        self.server = ThreadingHTTPServer(('127.0.0.1', 0), Handler)
        self.url = 'http://127.0.0.1:%d' % self.server.server_port
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self): self.server.shutdown(); self.server.server_close()


class Upload(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); self.folder = Path(self.tmp.name)
        self.site = Site(); self.addCleanup(self.tmp.cleanup); self.addCleanup(self.site.close)
        self.pause, cloud.PAUSE = cloud.PAUSE, .01
        self.addCleanup(lambda: setattr(cloud, 'PAUSE', self.pause))
        db = catalog_db.connect(self.folder)
        for i in range(12):
            s = sha('book%d' % i)
            db.execute("INSERT INTO docs(sha,title,author,format,active,kind,year) VALUES(?,?,?,'pdf',?,?,?)", (s, 'ספר %d' % i if i != 3 else '', 'מחבר', int(i != 11), 'Книга', '1999'))
            db.execute("INSERT INTO files(path,sha,active,status) VALUES(?,?,?,'ready')", (str(self.folder / 'books' / ('Проза' if i % 2 else 'Стихи') / ('file%d.pdf' % i)), s, int(i != 11)))
            for n in range(3):
                catalog_db.append_page(db, s, n, 'pdf:%d' % (n + 1), str(n + 1), 'עמוד %d של ספר %d' % (n, i), 0)
        # a scanned page recognised later: the old layer is switched off, the recognised text is the active one
        s = sha('book0')
        db.execute('UPDATE pages SET active=0 WHERE sha=? AND n=1', (s,))
        catalog_db.append_page(db, s, 1, 'pdf:2', '2', 'טקסט שזוהה', 0, ocr=1)
        db.commit(); db.close()
        self.said = []

    def send(self, **options):
        return cloud.upload(self.folder, self.site.url, KEY, self.said.append, **options)

    def test_text_version_is_the_same_as_on_the_server(self):
        fixture = json.loads((HERE / 'tests/fixtures/library-text-version.json').read_text('utf-8'))
        self.assertEqual(cloud.text_version(fixture['pages']), fixture['textSha'])

    def test_whole_library_once_with_its_descriptions(self):
        meta = {sha('book1'): {'title_ru': 'Книга первая', 'author_ru': 'Автор', 'section': 'Проза', 'description_ru': 'О чём книга'}}
        before = {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in self.folder.glob('index.sqlite')}
        original, cloud.catalog_metadata = cloud.catalog_metadata, lambda *_: meta
        try: r = self.send()
        finally: cloud.catalog_metadata = original
        self.assertEqual((r.books, r.pages, r.sent, r.skipped, r.failed), (11, 33, 11, 0, 0))
        self.assertEqual(self.site.source['kind'], 'program'); self.assertEqual(self.site.finished, 1)
        self.assertEqual(self.site.books[sha('book0')]['pages'][1]['text'], 'טקסט שזוהה'); self.assertTrue(self.site.books[sha('book0')]['pages'][1]['ocr'])
        rows = {f['sha']: f for f in self.site.files.values()}
        self.assertEqual((rows[sha('book1')]['meta']['titleRu'], rows[sha('book1')]['meta']['description'], rows[sha('book1')]['folder']), ('Книга первая', 'О чём книга', 'Проза'))
        self.assertEqual(rows[sha('book3')]['meta']['title'], 'file3')
        self.assertNotIn(str(self.folder), json.dumps(list(self.site.files.values())))
        self.assertEqual(before, {p.name: hashlib.sha256(p.read_bytes()).hexdigest() for p in self.folder.glob('index.sqlite')})
        again = self.send(); self.assertEqual((again.sent, again.skipped), (0, 11)); self.assertEqual(len(self.site.puts), 11)

    def test_restart_and_a_cut_line_in_the_middle(self):
        hits = {}
        def trouble(method, path, count):
            hits[path] = hits.get(path, 0) + 1
            if 'books' in path and hits[path] <= 2: return 'cut' if hits[path] == 1 else 503
            return 502 if path.endswith('finish') and hits[path] == 1 else None
        self.site.trouble = trouble
        r = self.send(); self.assertEqual((r.sent, r.failed), (11, 0)); self.assertEqual(len(self.site.puts), 11); self.assertEqual(self.site.finished, 1)

    def test_a_disk_that_went_away_takes_no_book_off_the_shelves(self):
        self.send()
        db = catalog_db.connect(self.folder)
        for i, status in ((1, 'missing'), (2, 'denied')):   # exactly what the indexer writes
            db.execute("UPDATE files SET status='error',error=? WHERE sha=?", (status, sha('book%d' % i)))
            db.execute('UPDATE docs SET active=0 WHERE sha=?', (sha('book%d' % i),))
        db.commit(); self.site.files.clear()
        r = self.send(); self.assertEqual((r.books, r.sent, r.failed), (11, 0, 0)); self.assertEqual(self.site.finished, 2)
        self.assertIn(sha('book1'), {f['sha'] for f in self.site.files.values()}); self.assertIn(sha('book2'), {f['sha'] for f in self.site.files.values()})
        # files still being read: what they replace is not known yet, so nothing is taken away
        db.execute("UPDATE files SET status='pending',sha=? WHERE sha=?", (sha('new'), sha('book4'))); db.commit(); db.close()
        self.assertEqual(self.send().books, 10); self.assertEqual(self.site.finished, 2)

    def test_the_site_is_being_replaced_by_a_new_version(self):
        self.site.trouble = lambda m, p, c: 'gone' if c <= 2 else None
        self.assertEqual(self.send().sent, 11)

    def test_stopping_and_going_on(self):
        stop = threading.Event()
        self.site.trouble = lambda m, p, c: stop.set() if len(self.site.puts) >= 4 else None
        with self.assertRaises(cloud.Stopped): self.send(stop=stop)
        self.assertEqual(self.site.finished, 0); first = len(self.site.puts); self.assertLess(first, 11)
        self.site.trouble = lambda *_: None
        r = self.send(); self.assertEqual(r.sent, 11 - first); self.assertEqual(sorted(self.site.puts), sorted(set(self.site.puts)))

    def test_a_book_recognised_while_it_is_being_sent(self):
        s, changed = sha('book5'), []
        def trouble(method, path, count):
            if path.endswith('/files') and not changed:
                changed.append(1); db = catalog_db.connect(self.folder); db.execute("UPDATE pages SET body='טקסט חדש' WHERE sha=? AND n=0", (s,)); db.commit(); db.close()
        self.site.trouble = trouble
        self.assertEqual(self.send().failed, 0); self.assertEqual(self.site.books[s]['pages'][0]['text'], 'טקסט חדש')

    def test_one_bad_book_does_not_stop_the_rest_but_no_room_does(self):
        bad = sha('book2'); self.site.trouble = lambda m, p, c: 413 if p.endswith(bad) else None
        r = self.send(); self.assertEqual((r.sent, r.failed), (10, 1)); self.assertEqual(self.site.finished, 1)
        self.site.books.clear(); self.site.trouble = lambda m, p, c: 507 if 'books' in p else None
        with self.assertRaisesRegex(cloud.CloudError, 'cloudFull'): self.send()

    def test_a_disconnected_computer_asks_to_connect_again(self):
        cloud.keep_key(self.folder, KEY); self.site.key = 'lpl_' + 'z' * 43
        with self.assertRaisesRegex(cloud.CloudError, 'cloudDisconnected'): self.send()
        self.assertIsNone(cloud.saved_key(self.folder))

    def test_an_empty_index_never_empties_the_account(self):
        db = catalog_db.connect(self.folder); db.execute('UPDATE files SET active=0'); db.commit(); db.close()
        with self.assertRaisesRegex(cloud.CloudError, 'cloudEmpty'): self.send()
        self.assertEqual(self.site.calls, [])

    def test_connecting_shows_the_site_only_a_hash(self):
        opened = []
        def browser(url):
            opened.append(url); self.site.challenge = url.split('#connect=')[1][:64]
        self.assertEqual(cloud.connect_account(self.site.url, self.folder, browser, label='Стол'), self.site.key)
        self.assertEqual(cloud.saved_key(self.folder), self.site.key)
        self.assertRegex(opened[0], r'^http://127\.0\.0\.1:\d+/knowledge\.html#connect=[a-f0-9]{64}&name=%D0%A1%D1%82%D0%BE%D0%BB$')
        stored = b''.join(p.read_bytes() for p in self.folder.glob('cloud-*'))
        if sys.platform == 'win32': self.assertNotIn(self.site.key.encode(), stored)

    def test_dry_run_prints_numbers_only(self):
        out = io.StringIO()
        with redirect_stdout(out): code = cloud.main(['--data', str(self.folder), '--site', self.site.url, '--dry-run'])
        self.assertEqual(code, 0); self.assertEqual(json.loads(out.getvalue()), {'books': 11, 'pages': 33}); self.assertEqual(self.site.calls, [])
        self.assertTrue(all(set(x) <= {'done', 'total', 'waiting'} for x in self.said))

    def test_only_the_site_or_this_computer(self):
        for bad in ('http://example.test', 'ftp://linguistpro.kolosei.com', 'https://user@linguistpro.kolosei.com'):
            with self.assertRaisesRegex(cloud.CloudError, 'cloudFailed'): cloud.upload(self.folder, bad, KEY, self.said.append)


if __name__ == '__main__':
    unittest.main()
