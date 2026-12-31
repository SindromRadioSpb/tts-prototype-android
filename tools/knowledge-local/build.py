"""Incremental engine. Only saved rows of the explicitly selected manifest are eligible."""
import argparse
import csv
import hashlib
from concurrent.futures import ProcessPoolExecutor, wait, FIRST_COMPLETED
from concurrent.futures.process import BrokenProcessPool
from collections import Counter
import contextlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import time
import json
import sqlite3
from catalog_db import append_page, atom, connect, confirmed, refresh, safe_source

HERE=Path(__file__).resolve().parent
CODE=re.compile(r'^[a-z-]{2,36}$')

def priority():
    if os.name=='nt':
        import ctypes
        k=ctypes.windll.kernel32
        k.GetCurrentProcess.restype=ctypes.c_void_p   # a handle is 64 bits wide; cut to 32 it names nobody
        k.SetPriorityClass(ctypes.c_void_p(k.GetCurrentProcess()),0x4000)

def extract_pdf(data):
    import fitz
    from layout import reason, inspect_layer
    fitz.TOOLS.mupdf_display_errors(False)
    fitz.TOOLS.mupdf_display_warnings(False)
    pages=[]
    with fitz.open(stream=data,filetype='pdf') as pdf:
        if pdf.needs_pass: raise ValueError('password')
        if len(pdf)>20000: raise ValueError('page-limit')
        for index in range(len(pdf)):
            printed=original=None
            try:
                page=pdf[index]
                body=page.get_text('text',sort=False)
                try:
                    label=page.get_label()
                    if label and len(label)<=32 and all(c.isalnum() or c in '. -' for c in label): printed=label
                except Exception: pass
                letters=sum(c.isalpha() for c in body)
                invalid=sum(c=='\ufffd' or '\ue000'<=c<='\uf8ff' or c=='\x00' for c in body)
                suspicious=(letters<5 and bool(page.get_images())) or invalid>max(1,letters*.15)
                if not body.strip() and not suspicious:
                    # Vector-only pages might contain outlined glyphs. Skip truly blank pages.
                    suspicious=bool(page.get_contents())
                needs=int(suspicious or bool(re.fullmatch(r'(\s*\(cid:\d+\))+\s*',body)))
                if len(body)>1000000: raise ValueError('large-page')
                if not needs and body.strip():
                    flag=reason(body)
                    if flag:
                        original=body
                        repaired=inspect_layer(page,body,flag)
                        if repaired:body=repaired
                        else:needs=1
            except Exception:
                body=''; needs=1
            pages.append((index,'pdf:'+str(index+1),printed,body,needs,None,original))
    return pages

def extract(task):
    root,path,sha,reuse=task
    try:
        data,st=confirmed(root,path,sha)
        if reuse:return ('ready',st.st_size,st.st_mtime_ns,None)
        ext=Path(path).suffix[1:].lower()
        if ext=='pdf': pages=extract_pdf(data)
        else:
            proc=subprocess.run(['node',str(HERE/'extract-local.mjs'),ext],input=data,
                stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,timeout=90,
                creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0))
            if proc.returncode and ext=='docx':
                from docx_scans import scan_pages
                return ('ready',st.st_size,st.st_mtime_ns,scan_pages(data))
            proc.check_returncode()
            pages=[(n,p['anchor'],None,p['text'],0,p.get('chapter')) for n,p in enumerate(json.loads(proc.stdout))]
        if not pages:raise ValueError('empty')
        return ('ready',st.st_size,st.st_mtime_ns,pages)
    except FileNotFoundError:return ('missing',0,0,None)
    except PermissionError:return ('denied',0,0,None)
    except Exception as e:
        code=str(e) if isinstance(e,ValueError) and CODE.fullmatch(str(e)) else 'extract-'+type(e).__name__.lower()
        return (code,0,0,None)

def store(db,task,value):
    root,path,sha,reuse=task
    status,size,modified,pages=value
    with db:
        if pages is not None:
            if not db.execute('SELECT count FROM docs WHERE sha=?',(sha,)).fetchone()[0]:
                for n,anchor,label,body,needs,chapter,*evidence in pages:
                    append_page(db,sha,n,anchor,label,body,needs,chapter,original=evidence[0] if evidence else None)
                db.execute('UPDATE docs SET count=?,indexed=? WHERE sha=?',(len(pages),time.time(),sha))
        db.execute('UPDATE files SET status=?,error=?,bytes=?,modified_ns=?,updated=? WHERE path=? AND sha=?',
                   ('ready' if status=='ready' else 'error',None if status=='ready' else status,size,modified,time.time(),path,sha))
        db.execute("UPDATE docs SET active=EXISTS(SELECT 1 FROM files WHERE sha=? AND status='ready' AND active=1) WHERE sha=?",(sha,sha))
        db.execute('INSERT INTO events(kind,sha,at,count) VALUES(?,?,?,?)',(status,sha,time.time(),len(pages or [])))

def import_ocr(db,folder):
    sidecar=folder/'ocr.sqlite'
    if not sidecar.is_file(): return 0
    try:
        with contextlib.closing(sqlite3.connect(sidecar.as_uri()+'?mode=ro',uri=True,timeout=1)) as other:
            processed={r[0] for r in db.execute('SELECT pid FROM ocr_import')}
            ids=[r[0] for r in other.execute('SELECT pid FROM results WHERE status=?',('ok',)) if r[0] not in processed][:200]
            if not ids:return 0
            rows=other.execute('SELECT pid,sha,n,body,quality FROM results WHERE pid IN ('+','.join('?' for _ in ids)+')',ids).fetchall()
    except sqlite3.OperationalError:return 0
    with db:
        for pid,sha,n,body,quality in rows:
            old=db.execute('SELECT * FROM pages WHERE pid=? AND sha=? AND n=? AND active=1 AND needs_ocr=1',(pid,sha,n)).fetchone()
            if not old or not body.strip():continue
            db.execute('UPDATE pages SET active=0 WHERE pid=?',(pid,))
            replacement=append_page(db,sha,n,old['anchor'],old['printed'],body,0,old['chapter'],1,quality,old['body'])
            db.execute("INSERT INTO ocr_import VALUES(?,'ok',?)",(pid,replacement))
    return len(rows)

@contextlib.contextmanager
def writer(folder):
    lock=(folder/'writer.lock').open('a+b')
    try:
        if os.name=='nt':
            import msvcrt
            lock.seek(0);msvcrt.locking(lock.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield
    finally:
        lock.close()

def status(db,folder,stage,started,done):
    counts=dict(db.execute('SELECT status,count(*) FROM files WHERE active=1 GROUP BY status').fetchall())
    ready,pages=db.execute('SELECT count(*),coalesce(sum(count),0) FROM docs WHERE active=1').fetchone()
    needs=db.execute('SELECT count(*) FROM pages WHERE needs_ocr=1 AND active=1').fetchone()[0]
    ocr=db.execute('SELECT count(*) FROM ocr_import').fetchone()[0]
    elapsed=time.monotonic()-started
    summary=dict(state=stage,counts=counts,documents=ready,pages=pages,ocrPending=needs,ocrPages=ocr,
        at=time.time(),seconds=round(elapsed,1),processed=done)
    atom(folder/'text-status.json',summary)
    print(json.dumps(summary),flush=True)

def folder_catalog(root,dest,folder):
    # Explicit folder mode only. The saved registry lives outside the source.
    if not root.is_dir() or root.parent==root or folder.is_relative_to(root) or dest.resolve()!=folder/'folder.csv':
        raise ValueError('unsafe-folder')
    tmp=folder/'folder.csv.partial'
    def fail(error):raise error
    with tmp.open('w',encoding='utf-8',newline='') as stream:
        out=csv.writer(stream,delimiter=';')
        out.writerow(['status','id','title','local','sha256','bytes'])
        for current,dirs,files in os.walk(root,onerror=fail,followlinks=False):
            dirs[:]=sorted(d for d in dirs if not (Path(current)/d).is_symlink() and
                            (Path(current)/d).resolve(strict=True).is_relative_to(root))
            for name in sorted(files):
                if (folder/'stop-text').exists(): raise InterruptedError()
                while (folder/'paused').exists():
                    if (folder/'stop-text').exists(): raise InterruptedError()
                    time.sleep(1)
                path=Path(current)/name
                if path.suffix.lower() not in ('.pdf','.html','.htm','.epub','.txt','.docx') or path.is_symlink():continue
                with safe_source(root,path).open('rb') as source:
                    sha=hashlib.file_digest(source,'sha256').hexdigest()
                rel=str(path.relative_to(root))
                out.writerow(['saved',hashlib.sha256(rel.encode()).hexdigest()[:24],path.stem,rel,sha,path.stat().st_size])
    os.replace(tmp,dest)

def main(args):
    folder=args.data.resolve();folder.mkdir(parents=True,exist_ok=True)
    root=args.root.resolve(strict=True) if args.root else args.catalog.resolve(strict=True).parent
    with writer(folder),contextlib.closing(connect(folder)) as db:
        start=time.monotonic();last=0;done=0
        def scan():
            for key in ('text-complete','source-complete','scan-request'):
                (folder/key).unlink(missing_ok=True)
            if args.root:folder_catalog(root,args.catalog,folder)
            valid=refresh(db,folder,args.catalog,args.initial,root)
            args.initial=False
            pending=[]
            old={f['path']:f for f in db.execute('SELECT f.*,d.count AS parts FROM files f JOIN docs d ON f.sha=d.sha WHERE f.active=1')}
            for path,sha,r in valid:
                f=old[path]
                if f['status']=='ready' and not args.verify:
                    try:
                        st=safe_source(root,path).stat()
                        if st.st_size==f['bytes'] and st.st_mtime_ns==f['modified_ns']:continue
                    except OSError:pass
                pending.append((root,path,sha,bool(f['parts'])))
            return iter(pending)
        while True:
            tasks=scan()
            status(db,folder,'running',start,done)
            with ProcessPoolExecutor(max_workers=args.workers,initializer=priority) as pool:
                futures={}; exhausted=False
                while futures or not exhausted:
                    if (folder/'stop-text').exists():return
                    if (folder/'paused').exists() or shutil.disk_usage(folder).free<5*1024**3:
                        status(db,folder,'paused',start,done);time.sleep(4);continue
                    while not exhausted and len(futures)<args.workers:
                        task=next(tasks,None)
                        if task is None:exhausted=True;break
                        futures[pool.submit(extract,task)]=task
                    if futures:
                        for f in wait(futures,timeout=3,return_when=FIRST_COMPLETED).done:
                            task=futures.pop(f)
                            try:store(db,task,f.result())
                            except sqlite3.IntegrityError:store(db,task,('duplicate-anchor',0,0,None))
                            done+=1
                    if time.monotonic()-last>5:
                        if not args.rivok:import_ocr(db,folder)
                        status(db,folder,'running',start,done);last=time.monotonic()
            (folder/'text-complete').touch()
            while True:
                if not args.rivok and not (folder/'paused').exists():
                    while import_ocr(db,folder):pass
                status(db,folder,'idle' if args.follow else 'ready',start,done)
                if not args.follow or (folder/'stop-text').exists():return
                if (folder/'scan-request').exists():break
                if args.await_ocr:
                    state_path=folder/('revisions-status.json' if args.rivok else 'ocr-state.json')
                    try:state=json.loads(state_path.read_bytes())
                    except (OSError,ValueError):state={}
                    if state.get('state')!='complete' or state.get('at',0)<(folder/'text-complete').stat().st_mtime:
                        time.sleep(6);continue
                    if not args.rivok:
                        while import_ocr(db,folder):pass
                if (folder/'scan-request').exists():break
                (folder/'source-complete').touch()
                status(db,folder,'ready',start,done)
                return

if __name__=='__main__':
    priority()
    parser=argparse.ArgumentParser()
    parser.add_argument('--data',type=Path,required=True)
    parser.add_argument('--catalog',type=Path,required=True)
    parser.add_argument('--root',type=Path)
    parser.add_argument('--rivok',action='store_true')
    parser.add_argument('--await-ocr',action='store_true')
    parser.add_argument('--workers',type=int,choices=range(1,5),default=2)
    for flag in ('initial','follow','verify'):parser.add_argument('--'+flag,action='store_true')
    main(parser.parse_args())
