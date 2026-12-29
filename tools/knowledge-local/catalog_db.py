"""Private, local-only source manifest and restartable SQLite FTS5 catalogue."""
import contextlib
import csv
import hashlib
import io
import json
import os
from pathlib import Path
import re
import sqlite3
import time
import unicodedata
import uuid

SCHEMA = """
CREATE TABLE docs(sha TEXT PRIMARY KEY, title TEXT, author TEXT, format TEXT,
 active INTEGER NOT NULL DEFAULT 0, kind TEXT, year TEXT, rights TEXT, count INTEGER,
 document_id TEXT UNIQUE, edition_id TEXT UNIQUE, indexed REAL);
CREATE TABLE files(path TEXT PRIMARY KEY, sha TEXT NOT NULL, active INTEGER NOT NULL,
 status TEXT NOT NULL, source_id TEXT, error TEXT, bytes INTEGER, modified_ns INTEGER, updated REAL);
CREATE INDEX files_sha ON files(sha,active,status);
CREATE TABLE pages(pid INTEGER PRIMARY KEY AUTOINCREMENT,sha TEXT NOT NULL,n INTEGER NOT NULL,anchor TEXT NOT NULL,
 printed TEXT,body TEXT NOT NULL,ocr INTEGER NOT NULL DEFAULT 0,needs_ocr INTEGER NOT NULL DEFAULT 0,
 active INTEGER NOT NULL DEFAULT 1,quality REAL, chapter TEXT, original_layer TEXT);
CREATE UNIQUE INDEX pages_n ON pages(sha,n) WHERE active=1;
CREATE UNIQUE INDEX pages_anchor ON pages(sha,anchor) WHERE active=1;
CREATE INDEX pages_ocr ON pages(needs_ocr,active,pid);
CREATE VIRTUAL TABLE terms USING fts5(projection, content='', tokenize='unicode61 remove_diacritics 0');
CREATE TABLE events(seq INTEGER PRIMARY KEY,kind TEXT,sha TEXT,at REAL,count INTEGER);
CREATE TABLE manifests(hash TEXT PRIMARY KEY,at REAL,counts TEXT);
CREATE TABLE ocr_import(pid INTEGER PRIMARY KEY,status TEXT,replacement INTEGER);
PRAGMA user_version=1;
"""

def connect(folder, readonly=False):
    path = Path(folder)/'index.sqlite'
    db = sqlite3.connect(path.as_uri() + ('?mode=ro' if readonly else '?mode=rwc'),uri=True,timeout=30)
    db.row_factory=sqlite3.Row
    if not readonly:
        db.execute('PRAGMA journal_mode=WAL')
        db.execute('PRAGMA synchronous=NORMAL')
        version=db.execute('PRAGMA user_version').fetchone()[0]
        if not version:
            db.executescript('BEGIN IMMEDIATE;\n'+SCHEMA+'\nCOMMIT;')
        elif version!=1:
            raise RuntimeError('unsupported-schema')
    return db

def digest(data):
    return hashlib.sha256(data).hexdigest()

def atom(path, value):
    tmp=path.with_suffix('.tmp-'+uuid.uuid4().hex)
    tmp.write_text(json.dumps(value,ensure_ascii=False),encoding='utf-8')
    for attempt in range(12):
        try:
            os.replace(tmp,path)
            return
        except PermissionError:
            # Windows readers can briefly deny rename. Never lose the index
            # worker over a progress display, but fail closed for identity.
            if attempt<11:time.sleep(.04*(attempt+1))
            elif path.name.endswith('-status.json'):
                with contextlib.suppress(OSError):tmp.unlink()
                return
            else:raise

def snapshot(folder, catalog, initial=False, root=None):
    original=catalog.resolve(strict=True)
    raw=(folder/('catalog-'+(folder/'initial.sha256').read_text('ascii').strip()+'.csv')).read_bytes() if initial and (folder/'initial.sha256').exists() else original.read_bytes()
    sha=digest(raw)
    if initial and (folder/'initial.sha256').exists():
        if (folder/'initial.sha256').read_text('ascii').strip()!=sha: raise ValueError('snapshot-changed')
    elif original.read_bytes()!=raw:
        raise ValueError('catalog-writing')
    rows=csv.DictReader(io.StringIO(raw.decode('utf-8-sig')),delimiter=';')
    if not {'status','id','title','local','sha256'}<=set(rows.fieldnames or []): raise ValueError('wrong-catalog')
    valid=[]; counts={}; seen=set()
    for r in rows:
        status=r['status']
        counts[status]=counts.get(status,0)+1
        if status!='saved':continue
        rel=Path(r['local'])
        if not r['local'] or rel.anchor or '..' in rel.parts or any(':' in segment for segment in rel.parts[:-1]) or not re.fullmatch('[0-9a-fA-F]{64}',r['sha256']):
            counts['rejected']=counts.get('rejected',0)+1;continue
        full=(root or original.parent)/rel
        if rel.suffix.lower() not in ('.pdf','.epub','.docx','.html','.htm','.txt') or full==original:
            counts['rejected']=counts.get('rejected',0)+1;continue
        if full in seen:raise ValueError('duplicate-source-path')
        seen.add(full)
        valid.append((str(full),r['sha256'].lower(),r))
    if not valid:raise ValueError('empty-catalog')
    dest=folder/('catalog-'+sha+'.csv')
    if not dest.exists():
        tmp=folder/'catalog.tmp'; tmp.write_bytes(raw);os.replace(tmp,dest)
    if digest(dest.read_bytes())!=sha:raise ValueError('corrupt-snapshot')
    if not (folder/'initial.sha256').exists():(folder/'initial.sha256').write_text(sha,encoding='ascii')
    return sha,counts,valid

def refresh(db,folder,catalog,initial=False,root=None):
    manifest,counts,valid=snapshot(folder,catalog,initial,root)
    stamp=time.time()
    with db:
        db.execute('UPDATE files SET active=0 WHERE active=1')
        for path,sha,r in valid:
            db.execute("""INSERT INTO files(path,sha,active,status,source_id,updated) VALUES(?,?,1,'pending',?,?)
             ON CONFLICT(path) DO UPDATE SET active=1,source_id=excluded.source_id,sha=excluded.sha,
             status=CASE WHEN files.sha=excluded.sha AND files.status='ready' THEN 'ready' ELSE 'pending' END""",
             (path,sha,r['id'],stamp))
            db.execute("""INSERT INTO docs(sha,title,author,format,kind,year,rights,document_id,edition_id)
             VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(sha) DO UPDATE SET title=excluded.title,author=excluded.author,
             kind=excluded.kind,year=excluded.year,rights=excluded.rights""",
             (sha,r['title'] or Path(path).stem,r.get('author',''),Path(path).suffix[1:].lower(),
              r.get('kind',''),r.get('year',''),r.get('rights',''),str(uuid.uuid4()),str(uuid.uuid4())))
        db.execute("UPDATE docs SET active=EXISTS(SELECT 1 FROM files f WHERE f.sha=docs.sha AND f.active=1 AND f.status='ready')")
        db.execute('INSERT OR IGNORE INTO manifests VALUES(?,?,?)',(manifest,stamp,json.dumps(counts)))
    atom(folder/'catalog-state.json',dict(hash=manifest,counts=counts,valid=len(valid),at=stamp))
    return valid

HE_MARKS=re.compile('[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]')
BIDI=re.compile('[\u00ad\u200c-\u200f\u202a-\u202e\u2066-\u2069]')
def projection(body):
    s=HE_MARKS.sub('',BIDI.sub('',unicodedata.normalize('NFKC',body))).lower().replace('ё','е').replace('־',' ')
    return s

def append_page(db,sha,n,anchor,printed,body,needs,chapter=None,ocr=0,quality=None,original=None):
    pid=db.execute("""INSERT INTO pages(sha,n,anchor,printed,body,needs_ocr,chapter,ocr,quality,original_layer)
       VALUES(?,?,?,?,?,?,?,?,?,?)""",(sha,n,anchor,printed,body,needs,chapter,ocr,quality,original)).lastrowid
    if body.strip() and not needs:
        db.execute("INSERT INTO terms(rowid,projection) VALUES(?,?)",(pid,projection(body)))
    return pid

def safe_source(root,path):
    full=Path(path).resolve(strict=True)
    if not full.is_relative_to(root) or not full.is_file(): raise ValueError('outside-root')
    return full

def confirmed(root,path,sha):
    file=safe_source(root,path)
    st=file.stat()
    if st.st_size>512*1024*1024: raise ValueError('too-large')
    data=file.read_bytes()
    if digest(data)!=sha: raise ValueError('sha-mismatch')
    return data,st
