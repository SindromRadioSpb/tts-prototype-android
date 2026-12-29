"""Run the actual portable ZIP from an isolated directory with no site checkout on its path."""
import argparse
import csv
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import time
import zipfile
from types import SimpleNamespace

parser=argparse.ArgumentParser()
parser.add_argument('archive',type=Path)
parser.add_argument('--models',type=Path)
args=parser.parse_args()
source=Path(__file__).resolve().parent
with tempfile.TemporaryDirectory(prefix='lp-portable-') as work:
    root=Path(work).resolve()
    directory=root/'package'
    with zipfile.ZipFile(args.archive) as package:
        listing=package.read('SHA256SUMS.txt').decode().splitlines()
        assert len(listing)==len(package.namelist())-1
        for line in listing:
            sha,filename=line.split('  ',1)
            assert (directory/filename).resolve().is_relative_to(directory)
            assert hashlib.sha256(package.read(filename)).hexdigest()==sha
            assert not filename.endswith(('.sqlite','.db','.traineddata','.safetensors'))
        package.extractall(directory)
    docs=root/'books';docs.mkdir()
    (docs/'test.txt').write_text('שלום\nבקרת־איכות',encoding='utf-8')
    (docs/'article.html').write_text('<p>מֵסַב הגלגל</p>',encoding='utf-8')
    if args.models:
        subprocess.run([sys.executable,'-B',str(source/'knowledge-ocr-raster.py'),'--models',str(args.models),
            '--output',str(docs/'test.pdf')],check=True,capture_output=True,timeout=120)
    # Children select the isolated package as their own working directory.
    sys.path.insert(0,str(directory/'tools'/'knowledge-local'))
    import jobs
    from catalog_db import connect
    from retrieval import Retrieval
    from bridge import Library
    data=root/'private'
    options=SimpleNamespace(data=data,root=docs,catalog=data/'folder.csv',models=args.models,
       interpreter=None,model=None,device='cpu',workers=1)
    tasks=jobs.Jobs(options)
    tasks.start()
    try:
        for _ in range(600):
            if tasks.failed:raise RuntimeError(str({k:v.poll() for k,v in tasks.pending.items()}))
            if (data/'source-complete').exists():break
            time.sleep(.2)
        if not (data/'source-complete').exists():
            print([f.name for f in data.iterdir()])
            raise RuntimeError('checkpoint timeout')
        for job in tasks.pending.values():assert job.wait(timeout=10)==0
        db=connect(data,True)
        assert db.execute('SELECT count(*) FROM docs WHERE active=1').fetchone()[0]==(3 if args.models else 2)
        if args.models:
            rows=list(db.execute("SELECT n,body,ocr FROM pages WHERE active=1 AND anchor LIKE 'pdf:%' ORDER BY n"))
            assert len(rows)==2 and all(r['ocr']==2 for r in rows)
            assert '472815' in rows[0]['body'] and '936254' in rows[1]['body']
        lib=Library(data,options.catalog,source_root=docs)
        try:
            for _ in range(100):
                if lib.engine.lex.ready:break
                time.sleep(.2)
            assert lib.engine.lex.ready
            assert lib.operate('search',{'query':'подшипник'})['hits'][0]['anchor']=='html:1'
            if args.models:
                first=lib.operate('search',{'query':'936254'})['hits'][0]
                assert first['anchor']=='pdf:2'
                assert lib.operate('original',first).startswith(b'\x89PNG')
        finally:
            lib.engine.close()
        before=list(map(tuple,db.execute('SELECT pid,sha FROM pages ORDER BY pid')))
        tasks.start()
        for _ in range(300):
            if tasks.failed:raise RuntimeError('resume failure')
            if not tasks.guard.locked() and all(p.poll() is not None for p in tasks.pending.values()):break
            time.sleep(.2)
        if not all(p.poll()==0 for p in tasks.pending.values()):
            print({k:p.poll() for k,p in tasks.pending.items()})
            print([json.loads(f.read_bytes()).get('state') for f in data.glob('*.json')])
            raise RuntimeError('second launch did not drain')
        assert before==list(map(tuple,db.execute('SELECT pid,sha FROM pages ORDER BY pid')))
        db.close()
        print('Portable ZIP verified: isolated launch, extraction, lexical search, stable PIDs, OCR='+str(bool(args.models)))
    finally:
        if 'db' in locals():db.close()
        tasks.stop()
        for job in tasks.pending.values():
            try:job.wait(timeout=15)
            except subprocess.TimeoutExpired:job.terminate()
