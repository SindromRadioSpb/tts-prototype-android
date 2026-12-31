"""Keep the account's library equal to this computer's catalogue: quietly, at Windows sign-in and every fifteen minutes.

A new or changed book of the catalogue is read into the index (build.py), its text and its file go to the account.
Nothing is asked, no window opens, no name or path is printed or kept. Without the key of this computer it only waits.
  --once     one look, then the end
  --install  start with Windows (a shortcut in the Startup folder);  --remove  takes it away and stops the running copy
"""
from __future__ import annotations

import argparse
import contextlib
import csv
import hashlib
import io
import json
import os
import shutil
import sqlite3
from pathlib import Path
import subprocess
import sys
import threading
import time

import cloud_upload as cloud
from build import priority
from catalog_db import atom, connect

HERE = Path(__file__).resolve().parent
EVERY, HOUR, DAY = 15 * 60, 3600, 24 * 3600
HANGS, GRACE, ROOM = 30 * 60, 30, 6 * 1024 ** 3   # no file read for so long; time to end by itself; build.py waits below 5 GB
BOOKS = ('.pdf', '.epub', '.docx', '.html', '.htm', '.txt')
LINK = 'LinguistPro Library.lnk'
HIDDEN = getattr(subprocess, 'CREATE_NO_WINDOW', 0)


@contextlib.contextmanager
def held(path):
    """True while the file's lock is ours; False when somebody else holds it."""
    with Path(path).open('a+b') as f:
        try:
            if os.name == 'nt':
                import msvcrt
                f.seek(0)
                msvcrt.locking(f.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(f, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            yield False
            return
        yield True


def python(windowed=False):
    exe = Path(sys.executable)
    other = exe.with_name('pythonw.exe' if windowed else 'python.exe')
    return str(other if os.name == 'nt' and other.is_file() else exe)


def reading(profile):
    folder, models = Path(profile['data']), profile.get('models')
    command = [python(), '-B', str(HERE / 'build.py'), '--data', str(folder), '--catalog', profile['catalog'], '--workers', '2', '--follow']
    if profile.get('root'):
        command += ['--root', profile['root']]
    if models and (Path(models) / 'heb_rivok.traineddata').is_file():
        command.append('--rivok')
    return command


def build_index(profile, stop):
    """Reads the new files into the index. Ended when the program is stopped or when a file hangs it."""
    folder, flag = Path(profile['data']), Path(profile['data']) / 'stop-text'
    flag.unlink(missing_ok=True)   # the program that asked to stop has ended: nobody holds the index
    child = subprocess.Popen(reading(profile), stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, cwd=HERE, start_new_session=os.name != 'nt',
                             creationflags=HIDDEN | getattr(subprocess, 'BELOW_NORMAL_PRIORITY_CLASS', 0), env={**os.environ, 'PYTHONDONTWRITEBYTECODE': '1', 'PYTHONUTF8': '1'})
    done, moved = None, time.monotonic()
    while child.poll() is None:
        try:
            now = json.loads((folder / 'text-status.json').read_text('utf-8')).get('processed')
        except (OSError, ValueError, AttributeError):
            now = done
        if now != done:
            done, moved = now, time.monotonic()
        if stop.is_set() or time.monotonic() - moved > HANGS:
            flag.touch()
            try:
                child.wait(GRACE)
            except subprocess.TimeoutExpired:   # it waits for its own children, one of them is stuck
                if os.name == 'nt':
                    subprocess.run(['taskkill', '/PID', str(child.pid), '/T', '/F'], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, creationflags=HIDDEN)
                else:
                    os.killpg(child.pid, 9)
                child.wait(10)
            flag.unlink(missing_ok=True)
            raise OSError('ended')
        stop.wait(.5)
    if child.returncode:
        raise OSError('failed')


class Sync:
    def __init__(self, folder, site=cloud.SITE, stop=None, build=build_index):
        self.folder, self.site, self.stop, self.build = Path(folder), site, stop or threading.Event(), build
        self.profile = json.loads((self.folder / 'profile.json').read_text('utf-8'))
        self.catalog = Path(self.profile['catalog'])
        self.root = Path(self.profile['root']) if self.profile.get('root') else self.catalog.parent
        self.state = self._json('cloud-sync.json')

    def _json(self, name):
        try:
            value = json.loads((self.folder / name).read_text('utf-8'))
            return value if isinstance(value, dict) else {}
        except (OSError, ValueError):
            return {}

    def note(self, **values):
        self.state.update(values, at=time.time())
        atom(self.folder / 'cloud-sync.json', self.state)

    # What the catalogue says now: away, odd (it cannot be a finished one), new or same.
    def _catalogue(self):
        try:
            if not self.root.is_dir():
                return 'away'
            raw = self.catalog.read_bytes()
        except OSError:
            return 'away'
        known = self._json('catalog-state.json')
        try:
            rows = csv.DictReader(io.StringIO(raw.decode('utf-8-sig')), delimiter=';', strict=True)
            if not {'status', 'id', 'title', 'local', 'sha256'} <= set(rows.fieldnames or []):
                return 'odd'
            saved = [r for r in rows if r['status'] == 'saved']
        except (ValueError, csv.Error):
            return 'odd'
        if not saved or any(r['sha256'] is None or len(r['sha256']) != 64 for r in saved):
            return 'odd'
        now = hashlib.sha256(raw).hexdigest()
        # Written a moment at a time by another program: a sudden loss of books is more likely a file cut short. The same
        # short catalogue a day later is what the person wanted.
        if len(saved) < .95 * known.get('valid', 0) and now != known.get('hash'):
            if (self.state.get('short') or [None])[0] != now:
                self.state['short'] = [now, time.time()]
            if time.time() - self.state['short'][1] < DAY:
                return 'odd'
        return 'same' if now == known.get('hash') else 'new'

    def _signature(self):
        db = connect(self.folder, readonly=True)
        try:
            row = db.execute('SELECT (SELECT MAX(seq) FROM events),(SELECT MAX(pid) FROM pages),(SELECT COUNT(*) FROM files WHERE active=1),'
                             "(SELECT COUNT(*) FROM files WHERE active=1 AND status='ready')").fetchone()
        finally:
            db.close()
        return [self._json('catalog-state.json').get('hash'), *row]

    def _unlisted(self):
        """Book-like files beside the catalogue: only their number."""
        if self.profile.get('root'):
            return 0
        db = connect(self.folder, readonly=True)
        try:
            known = {os.path.normcase(r['path']) for r in db.execute('SELECT path FROM files WHERE active=1')}
        finally:
            db.close()
        return sum(os.path.splitext(name)[1].lower() in BOOKS and os.path.normcase(os.path.join(at, name)) not in known
                   for at, _, names in os.walk(self.root) for name in names)

    def _unread(self):
        """Files the index knows of but has not read: the computer was switched off, or somebody held them."""
        db = connect(self.folder, readonly=True)
        try:
            waits, held_by = db.execute("SELECT SUM(status='pending'),SUM(status='error' AND error IN ('missing','denied')) FROM files WHERE active=1").fetchone()
        finally:
            db.close()
        return time.time() - self.state.get('stuck', 0) > DAY and (bool(waits) or (bool(held_by) and time.time() - self.state.get('retried', 0) > HOUR))

    def _index(self, new):
        """Reads what the index lacks. A word when it cannot be done now; what the index already has is sent all the same."""
        with held(self.folder / 'writer.lock') as free:
            pass
        if not free and new:
            (self.folder / 'scan-request').touch()
        if not free or (self.folder / 'paused').exists() or shutil.disk_usage(self.folder).free < ROOM:
            return 'busy'
        self.state['retried'] = time.time()
        try:
            self.build(self.profile, self.stop)
            self.state.pop('stuck', None)
        except (OSError, ValueError, sqlite3.Error, subprocess.SubprocessError):
            if self.stop.is_set():
                return 'stopped'
            self.state['stuck'] = time.time()   # the same file would hang it every time: once a day is enough
            return 'failed'
        return None

    def look(self):
        """One look; the answer is one word for the state file."""
        word = self._look()
        self.note(state=word)
        return word

    def _look(self):
        key = cloud.saved_key(self.folder)
        if not key:
            return 'disconnected'
        catalogue = self._catalogue()
        if catalogue in ('away', 'odd'):
            return catalogue
        try:
            word, empty = None, not (self.folder / 'index.sqlite').is_file()
            if catalogue == 'new' or empty or self._unread():
                word = self._index(catalogue == 'new' or empty)
                if word == 'stopped' or not (self.folder / 'index.sqlite').is_file():
                    return word or 'failed'
                if catalogue == 'same' and word == 'busy':   # the library program is reading them itself
                    word = None
            sent, now = False, self._signature()
            # Comparing the texts reads the whole index: only when something in it has changed, and once a day in any case.
            if self.state.get('signature') != now or time.time() - self.state.get('texts', 0) > DAY:
                cloud.upload(self.folder, self.site, key, stop=self.stop)
                self.note(signature=now, texts=time.time())
                sent = True
            files = cloud.send_originals(self.folder, self.site, key, self._progress, self.stop, unlisted=self._unlisted())
            self.note(files=files.total, postponed=files.postponed)
            return word or ('sent' if sent or files.sent else 'quiet')
        except cloud.CloudError as e:
            return {'cloudDisconnected': 'disconnected', 'cloudOffline': 'offline', 'cloudStopped': 'stopped', 'cloudBusy': 'busy', 'cloudFull': 'full', 'cloudConsent': 'consent'}.get(str(e), 'failed')
        except Exception:   # one bad look, whatever it was: nobody would see this program end
            return 'failed'

    def _progress(self, state):
        if time.time() - self.state.get('at', 0) > 10:
            self.note(state='sending', done=state['done'], files=state['total'])


# ── start with Windows ──
def _startup():
    return Path(os.environ['APPDATA']) / 'Microsoft/Windows/Start Menu/Programs/Startup'


def _shell(script, **values):
    """The names go through the environment: nothing in them can become a command."""
    r = subprocess.run(['powershell', '-NoProfile', '-NonInteractive', '-Command', '[Console]::OutputEncoding=[Text.Encoding]::UTF8;' + script], capture_output=True, check=True,
                       creationflags=HIDDEN, env={**os.environ, **{'LP_' + k.upper(): str(v) for k, v in values.items()}})
    return r.stdout.decode('utf-8').splitlines()


def install(folder, startup=None):
    link = Path(startup or _startup()) / LINK
    arguments = subprocess.list2cmdline(['-B', str(HERE / 'cloud_sync.py'), '--data', str(Path(folder).resolve())])
    # WScript.Shell writes a name in the language of the system only: the shortcut is made beside its place and moved there.
    _shell("$t=Join-Path $env:LP_TEMP 'lp-sync.lnk';$s=(New-Object -ComObject WScript.Shell).CreateShortcut($t);$s.TargetPath=$env:LP_TARGET;$s.Arguments=$env:LP_ARGUMENTS;"
           "$s.WorkingDirectory=$env:LP_WORK;$s.WindowStyle=7;$s.Save();Move-Item -LiteralPath $t -Destination $env:LP_LINK -Force",
           temp=folder, target=python(windowed=True), arguments=arguments, work=HERE, link=link)
    (Path(folder) / 'cloud-sync.stop').unlink(missing_ok=True)
    return link


def shortcut(link):
    return _shell("$t=Join-Path $env:TEMP ('lp-'+[guid]::NewGuid()+'.lnk');Copy-Item -LiteralPath $env:LP_LINK $t;$s=(New-Object -ComObject WScript.Shell).CreateShortcut($t);"
                  "$s.TargetPath;$s.Arguments;Remove-Item $t", link=link)


def remove(folder, startup=None):
    (Path(startup or _startup()) / LINK).unlink(missing_ok=True)
    (Path(folder) / 'cloud-sync.stop').touch()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('--data', type=Path, required=True, help='the folder of the library profile, with profile.json in it')
    parser.add_argument('--site', default=cloud.SITE)
    for name in ('once', 'install', 'remove'):
        parser.add_argument('--' + name, action='store_true')
    args = parser.parse_args(argv)
    if args.install or args.remove:
        (install if args.install else remove)(args.data)
        return 0
    if os.name == 'nt':
        priority()
    ending = args.data / 'cloud-sync.stop'
    with held(args.data / 'cloud-sync.lock') as mine:
        if not mine:
            return 3
        ending.unlink(missing_ok=True)
        stop = threading.Event()
        if not args.once:
            def watch():
                while not stop.wait(5):
                    if ending.exists():
                        stop.set()
            threading.Thread(target=watch, daemon=True).start()
        while True:
            try:
                word = Sync(args.data, args.site, stop).look()
            except Exception:   # the profile is being written, the disk is asleep
                word = 'failed'
            if sys.stdout:
                print(json.dumps({'state': word}), flush=True)
            if args.once:
                return 0
            if stop.wait(EVERY):
                return 0


if __name__ == '__main__':
    raise SystemExit(main())
