"""Run python -B tests/library-cloud-sync.py. The quiet program of the computer: a stub site, synthetic books, no autostart touched."""
import csv
import hashlib
import importlib.util
import io
import json
from contextlib import redirect_stdout
from pathlib import Path
import sys
import tempfile
import time
import unittest

HERE = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(HERE / 'tools/knowledge-local'))
import catalog_db
import cloud_sync as sync
import cloud_upload as cloud
spec = importlib.util.spec_from_file_location('upload_tests', HERE / 'tests/library-cloud-upload.py')
stand = importlib.util.module_from_spec(spec); spec.loader.exec_module(stand)


class Sync(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory(); base = Path(self.tmp.name); self.folder, self.root = base / 'profile', base / 'books'
        self.folder.mkdir(); self.root.mkdir(); self.site = stand.Site(); self.addCleanup(self.tmp.cleanup); self.addCleanup(self.site.close)
        old = cloud.PAUSE; cloud.PAUSE = .01; self.addCleanup(setattr, cloud, 'PAUSE', old)
        self.catalog = self.root / 'каталог.csv'; self.rows = []
        for i in range(30): self.add(i)
        self.write()
        (self.folder / 'profile.json').write_text(json.dumps({'data': str(self.folder), 'catalog': str(self.catalog), 'root': None, 'models': None}), 'utf-8')
        cloud.keep_key(self.folder, stand.KEY)
        self.built = 0
        self.sync = sync.Sync(self.folder, self.site.url, build=self.build)
        self.assertEqual(self.sync.look(), 'sent')

    def add(self, i):
        name = 'סוד%d.txt' % i; data = ('טקסט %d' % i).encode(); (self.root / name).write_bytes(data)
        self.rows.append({'status': 'saved', 'id': str(i), 'title': 'סוד %d' % i, 'local': name, 'sha256': hashlib.sha256(data).hexdigest()})

    def write(self):
        with self.catalog.open('w', encoding='utf-8', newline='') as f:
            w = csv.DictWriter(f, ['status', 'id', 'title', 'local', 'sha256'], delimiter=';'); w.writeheader(); w.writerows(self.rows)

    def build(self, profile, stop=None):   # what build.py leaves behind, without its processes
        self.built += 1; db = catalog_db.connect(self.folder)
        for path, sha, r in catalog_db.refresh(db, self.folder, self.catalog):
            if db.execute('SELECT status FROM files WHERE path=?', (path,)).fetchone()[0] == 'ready': continue
            if not db.execute('SELECT 1 FROM pages WHERE sha=?', (sha,)).fetchone(): catalog_db.append_page(db, sha, 0, 'txt:1', None, Path(path).read_text('utf-8'), 0)
            st = Path(path).stat()
            db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=? WHERE path=?", (st.st_size, st.st_mtime_ns, path)); db.execute('INSERT INTO events(kind) VALUES(?)', ('ready',))
        db.commit(); db.close()

    def test_a_new_book_of_the_catalogue_arrives_and_a_quiet_look_reads_no_texts(self):
        self.assertEqual((self.built, len(self.site.books), self.site.finished), (1, 30, 1)); self.assertTrue(all(o['ready'] for o in self.site.originals.values()))
        self.site.calls.clear(); self.assertEqual(self.sync.look(), 'quiet'); self.assertEqual({p for _, p in self.site.calls}, {'/originals/wanted'})
        self.add(30); (self.root / 'לא בקטלוג.html').write_text('x'); self.write(); self.assertEqual(self.sync.look(), 'sent')
        self.assertEqual((self.built, len(self.site.books), len(self.site.originals), self.site.unlisted), (2, 31, 31, 1))

    def test_the_disk_is_off(self):
        away = self.root.with_name('away'); self.root.rename(away); self.site.calls.clear()
        self.assertEqual(self.sync.look(), 'away'); self.assertEqual((self.site.calls, self.built), ([], 1))
        away.rename(self.root); self.assertEqual(self.sync.look(), 'quiet')

    def test_a_catalogue_half_written_or_cut_short_waits(self):
        whole = self.catalog.read_bytes(); self.site.calls.clear()
        for broken in (whole[:len(whole) // 2], b'', b'\xff\xfe nonsense', b'\n'.join(whole.split(b'\n')[:28]) + b'\n'):
            self.catalog.write_bytes(broken); self.assertEqual(self.sync.look(), 'odd', len(broken))
        self.assertEqual((self.site.calls, self.built, self.site.finished), ([], 1, 1))
        self.rows.pop(); self.write(); self.assertEqual(self.sync.look(), 'sent'); self.assertEqual(self.built, 2)

    def test_the_library_program_is_reading_now(self):
        self.add(30); self.write()
        with sync.held(self.folder / 'writer.lock') as mine:
            self.assertTrue(mine); self.assertEqual(self.sync.look(), 'busy'); self.assertTrue((self.folder / 'scan-request').exists()); self.assertEqual(self.built, 1)
        self.assertEqual(self.sync.look(), 'sent')

    def test_texts_recognised_later_are_sent_without_a_new_catalogue(self):
        db = catalog_db.connect(self.folder); s = self.rows[3]['sha256']; db.execute('UPDATE pages SET active=0 WHERE sha=?', (s,)); catalog_db.append_page(db, s, 0, 'txt:1', None, 'זוהה', 0, ocr=1); db.commit(); db.close()
        self.assertEqual(self.sync.look(), 'sent'); self.assertEqual((self.built, self.site.books[s]['pages'][0]['text']), (1, 'זוהה'))

    def test_reading_that_was_cut_off_is_finished_at_the_next_look(self):
        self.add(30); self.add(31); self.write(); whole = self.sync.build
        def cut(profile, stop=None):   # the computer is switched off right after the catalogue was taken in
            db = catalog_db.connect(self.folder); catalog_db.refresh(db, self.folder, self.catalog); db.close(); raise OSError
        self.sync.build = cut; self.sync.look(); self.sync.build = whole
        self.assertEqual(len(self.site.books), 30); self.sync.state['stuck'] = 0
        self.assertEqual(self.sync.look(), 'sent'); self.assertEqual(len(self.site.books), 32)
        db = catalog_db.connect(self.folder); db.execute("UPDATE files SET status='error',error='denied' WHERE path LIKE '%31.txt'"); db.commit(); db.close()
        self.sync.state['retried'] = 0
        built = self.built; self.sync.look(); self.assertEqual(self.built, built + 1); self.assertEqual(self.sync.look(), 'quiet'); self.assertEqual(self.built, built + 1)

    def test_a_reading_that_fails_every_time_does_not_stop_the_sending(self):
        self.add(30); self.write(); tries = []
        def bad(profile, stop=None):
            tries.append(1); db = catalog_db.connect(self.folder); catalog_db.refresh(db, self.folder, self.catalog); db.close(); raise OSError
        self.sync.build = bad; next(iter(self.site.originals.values())).update(ready=False, data=b'')
        self.sync.look(); self.assertTrue(all(o['ready'] for o in self.site.originals.values()))
        self.sync.look(); self.assertEqual(len(tries), 1)

    def test_the_reading_is_ended_when_asked_or_when_it_hangs(self):
        old = sync.reading, sync.HANGS, sync.GRACE; self.addCleanup(lambda: (setattr(sync, 'reading', old[0]), setattr(sync, 'HANGS', old[1]), setattr(sync, 'GRACE', old[2])))
        sync.reading = lambda profile: [sys.executable, '-c', 'import subprocess,sys;subprocess.run([sys.executable,"-c","import time;time.sleep(60)"])']; sync.GRACE = .3
        profile = json.loads((self.folder / 'profile.json').read_text('utf-8')); stop = sync.threading.Event(); stop.set()
        at = time.monotonic()
        with self.assertRaises(OSError): sync.build_index(profile, stop)
        sync.HANGS = .5
        with self.assertRaises(OSError): sync.build_index(profile, sync.threading.Event())
        self.assertLess(time.monotonic() - at, 15); self.assertFalse((self.folder / 'stop-text').exists())

    def test_no_room_on_the_disk_only_postpones_the_reading(self):
        old = sync.shutil.disk_usage; self.addCleanup(setattr, sync.shutil, 'disk_usage', old); sync.shutil.disk_usage = lambda _: type('U', (), {'free': 10 ** 9})()
        self.add(30); self.write(); self.assertEqual(self.sync.look(), 'busy'); self.assertEqual(self.built, 1)
        sync.shutil.disk_usage = old; self.assertEqual(self.sync.look(), 'sent')

    def test_a_shorter_catalogue_that_stays_a_day_is_the_new_one(self):
        self.rows = self.rows[:20]; self.write(); self.assertEqual(self.sync.look(), 'odd'); self.assertEqual(self.sync.look(), 'odd')
        self.sync.state['short'][1] -= sync.DAY + 1; self.assertEqual(self.sync.look(), 'sent'); self.assertEqual((self.built, self.site.finished), (2, 2))

    def test_an_unforeseen_trouble_is_only_one_bad_look(self):
        old = cloud.upload, sync.EVERY; self.addCleanup(lambda: (setattr(cloud, 'upload', old[0]), setattr(sync, 'EVERY', old[1]))); looks = []
        def bad(*_, **__):
            looks.append(1)
            if len(looks) == 3: (self.folder / 'cloud-sync.stop').touch()
            raise sync.sqlite3.OperationalError('locked')
        cloud.upload, sync.EVERY = bad, .05; (self.folder / 'cloud-sync.json').unlink()
        with redirect_stdout(io.StringIO()): self.assertEqual(sync.main(['--data', str(self.folder), '--site', self.site.url]), 0)
        self.assertGreaterEqual(len(looks), 3)

    def test_no_key_nothing_is_asked_and_no_window_opens(self):
        self.site.key = 'other'; self.assertEqual(self.sync.look(), 'disconnected'); self.assertIsNone(cloud.saved_key(self.folder))
        self.site.calls.clear(); self.assertEqual(self.sync.look(), 'disconnected'); self.assertEqual(self.site.calls, [])

    def test_a_site_without_the_net_is_tried_at_the_next_look(self):
        old = cloud.PATIENCE; cloud.PATIENCE = 0; self.addCleanup(setattr, cloud, 'PATIENCE', old); self.site.trouble = lambda *_: 503
        self.assertEqual(self.sync.look(), 'offline'); self.site.trouble = lambda *_: None; self.assertEqual(self.sync.look(), 'quiet')

    def test_one_copy_only_and_no_names_in_the_output(self):
        out = io.StringIO(); args = ['--data', str(self.folder), '--site', self.site.url, '--once']
        with redirect_stdout(out):
            self.assertEqual(sync.main(args), 0)
            with sync.held(self.folder / 'cloud-sync.lock'): self.assertEqual(sync.main(args), 3)
        said = out.getvalue() + (self.folder / 'cloud-sync.json').read_text('utf-8')
        self.assertNotIn('סוד', said); self.assertNotIn(str(self.root).replace('\\', '\\\\'), said); self.assertNotIn('каталог', said)

    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')
    def test_it_works_below_the_other_programs(self):
        import subprocess
        code = 'import sys,ctypes;sys.path.insert(0,sys.argv[1]);from build import priority;priority();k=ctypes.windll.kernel32;k.GetCurrentProcess.restype=ctypes.c_void_p;print(hex(k.GetPriorityClass(ctypes.c_void_p(k.GetCurrentProcess()))))'
        self.assertEqual(subprocess.run([sys.executable, '-B', '-c', code, str(HERE / 'tools/knowledge-local')], capture_output=True, text=True, creationflags=0x20).stdout.strip(), '0x4000')

    @unittest.skipUnless(sys.platform == 'win32', 'Windows only')
    def test_autostart_is_a_shortcut_that_can_be_removed(self):
        startup = Path(self.tmp.name) / 'Автозагрузка'; startup.mkdir()
        link = sync.install(self.folder, startup); self.assertTrue(link.is_file()); target, arguments = sync.shortcut(link)
        self.assertTrue(target.lower().endswith('pythonw.exe')); self.assertIn('cloud_sync.py', arguments); self.assertIn('--data', arguments); self.assertIn(str(self.folder), arguments)
        self.assertEqual(sync.install(self.folder, startup), link); sync.remove(self.folder, startup); self.assertFalse(link.exists()); self.assertTrue((self.folder / 'cloud-sync.stop').exists())


if __name__ == '__main__':
    unittest.main()
