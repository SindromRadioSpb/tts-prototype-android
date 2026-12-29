"""Local-only job launcher. Processes survive closing the control window."""
from contextlib import closing,contextmanager
from pathlib import Path
import os
import json
import sys
import subprocess
import threading
import time
from catalog_db import atom,connect

HERE=Path(__file__).resolve().parent
PYTHON=Path(sys.executable)
if PYTHON.name.lower()=='pythonw.exe':PYTHON=PYTHON.with_name('python.exe')

def locked(directory,name):
    # Each writer acquires its own lifetime lock as well. Checking here avoids
    # loading a second model just to discover a busy writer.
    with (directory/name).open('a+b') as f:
        try:
            if os.name=='nt':
                import msvcrt
                f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
            else:
                import fcntl
                fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        except OSError:return True
    return False

def launch(argv):
    flags=getattr(subprocess,'CREATE_NO_WINDOW',0)|getattr(subprocess,'BELOW_NORMAL_PRIORITY_CLASS',0)
    return subprocess.Popen(list(map(str,argv)),stdin=subprocess.DEVNULL,stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,creationflags=flags,start_new_session=os.name!='nt',
        cwd=HERE,env={**os.environ,'PYTHONDONTWRITEBYTECODE':'1','PYTHONUTF8':'1',
                      'HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'})

class Jobs:
    def __init__(self,args):
        self.args=args
        self.folder=Path(args.data).resolve()
        self.guard=threading.Lock()
        self.failed=False
        self.pending={}
        self.stopping=False

    def start(self):
        a=self.args
        folder=self.folder
        source=(a.root or a.catalog.parent).resolve(strict=True)
        if not source.is_dir() or folder.is_relative_to(source) or source.is_relative_to(folder):
            raise ValueError('unsafe-profile')
        if a.root and (a.catalog.resolve()!=folder/'folder.csv' or a.root.resolve()==Path(a.root.anchor)):
            raise ValueError('unsafe-folder')
        if not a.root and not a.catalog.is_file():raise ValueError('catalog')
        folder.mkdir(parents=True,exist_ok=True)
        with closing(connect(folder)):pass
        self.stopping=False
        for flag in ('stop-text','stop-neural','stop-rivok','stop-revisions') if a.models and (a.models/'heb_rivok.traineddata').is_file() else ('stop-text','stop-neural','stop-ocr'):
            (folder/flag).unlink(missing_ok=True)
        self.wake()

    def wake(self):
        if not self.guard.acquire(blocking=False):return
        threading.Thread(target=self._start_pending,daemon=True).start()

    def _start_pending(self):
        folder=self.folder
        a=self.args
        def start(key,lock,argv):
            if self.stopping:return
            if not locked(folder,lock) and (key not in self.pending or self.pending[key].poll() is not None):
                self.pending[key]=launch(argv)
        try:
            self.failed=False
            text=[PYTHON,'-B',HERE/'build.py','--data',folder,'--catalog',a.catalog,'--workers',a.workers,'--follow']
            if a.root:text+=['--root',a.root]
            rivok=bool(a.models and (a.models/'heb_rivok.traineddata').is_file())
            if a.models:text+=['--await-ocr']
            if rivok:text+=['--rivok']
            # Only the writer owns its progress markers while a scan is live.
            if not locked(folder,'writer.lock'):
                for name in ('source-complete','text-complete'):
                    (folder/name).unlink(missing_ok=True)
            start('text','writer.lock',text)
            # OCR reads only the exact manifest published by the writer.
            while not self.stopping and not (folder/'catalog-state.json').is_file():
                if 'text' in self.pending and self.pending['text'].poll() is not None:
                    self.failed=True;return
                time.sleep(.5)
            if a.models:
                languages=[code for code in ('heb','eng','rus') if (a.models/(code+'.traineddata')).is_file()]
                if rivok:languages=['heb_rivok']
                elif 'heb' not in languages:raise ValueError('no-hebrew')
                ocr=[PYTHON,'-B',HERE/'ocr.py','--data',folder,'--catalog',a.catalog,'--models',a.models,
                     '--workers',min(2,a.workers),'--languages','+'.join(languages),'--follow','--retry-transient']
                if a.root:ocr+=['--root',a.root]
                if rivok:
                    start('ocr','ocr-rivok.lock',ocr)
                    start('review','revisions.lock',[sys.executable,'-B',HERE/'revisions.py','--data',folder,'--follow'])
                else:start('ocr','ocr.lock',ocr)
            if a.interpreter and a.model:
                start('neural','neural.lock',[a.interpreter,'-B',HERE/'neural.py','build','--db',folder/'index.sqlite',
                    '--model',a.model,'--device',a.device,'--follow'])
            for key,child in list(self.pending.items()):
                def watch(name,proc):
                    if proc.wait()!=0 and not self.stopping and self.pending.get(name) is proc:
                        self.failed=True
                threading.Thread(target=watch,args=(key,child),daemon=True).start()
        except (OSError,ValueError):
            self.failed=True
        finally:self.guard.release()

    def stop(self):
        self.stopping=True
        for name in ('stop-neural','stop-ocr','stop-text','stop-rivok','stop-revisions'):(self.folder/name).touch()
        (self.folder/'paused').unlink(missing_ok=True)
