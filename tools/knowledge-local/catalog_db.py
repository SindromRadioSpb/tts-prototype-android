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
from urllib.parse import urlsplit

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


def _metadata_value(value, limit):
    """Bound ordinary catalogue fields; never expose local paths."""
    value="".join(c for c in str(value or "") if c >= " " or c in "\n\t").strip()
    if re.search(r"(?i)(?:file:/{1,3}|(?<![a-z0-9])[a-z]:[\\/]|\\\\[^\s])",value):return ""
    return value[:limit]


def _metadata_url(value):
    value=_metadata_value(value,2048)
    try:
        parts=urlsplit(value)
        return value if parts.scheme in ('http','https') and parts.hostname and not parts.username and not parts.password else ''
    except ValueError:return ''


def _companion_metadata(rows, db):
    """Resolve the operator's optional registry within a confirmed source root."""
    if not rows or not {'author','year','note'}<=set(rows[0]):return {}
    paths={(r['source_id'],r['sha']):Path(r['path']) for r in db.execute(
        "SELECT source_id,sha,path FROM files WHERE active=1 AND status='ready'")}
    root=None
    for r in rows:
        if not r.get('local'):continue
        rel=Path(r['local'])
        full=paths.get((r.get('id'),r.get('sha256','').lower()))
        if full is None or not full.is_absolute() or rel.anchor or '..' in rel.parts:continue
        if len(rel.parts)>=len(full.parts):continue
        candidate=full.parents[len(rel.parts)-1]
        if candidate/rel!=full:continue
        if root is not None and candidate!=root:return {}
        root=candidate
    if root is None:return {}
    try:
        root=root.resolve(strict=True)
        path=(root/'Отчёты библиотеки'/'Мастер-реестр.csv').resolve(strict=True)
        if not path.is_relative_to(root) or not path.is_file() or path.stat().st_size>32*1024*1024:return {}
        with path.open(encoding='utf-8-sig',newline='') as f:
            reader=csv.DictReader(f,delimiter=';')
            if not {'id','title','author','year','status','titleRu','topic','description'}<=set(reader.fieldnames or []):return {}
            out={}; duplicate=set()
            for row in reader:
                key=row.get('id')
                if key in out:duplicate.add(key)
                out[key]=row
            return {key:row for key,row in out.items() if key not in duplicate and row['status']=='file'}
    except (OSError,ValueError,csv.Error):return {}


def catalog_metadata(folder, db):
    """Read the confirmed catalogue snapshot and optionally its companion registry.

    No migration or reindex, no translated values inferred or generated.
    """
    try:
        state=json.loads((Path(folder)/'catalog-state.json').read_text('utf-8'))
        sha=state.get('hash','')
        if not re.fullmatch('[0-9a-f]{64}',sha):return {}
        if not db.execute('SELECT 1 FROM manifests WHERE hash=?',(sha,)).fetchone():return {}
        raw=(Path(folder)/('catalog-'+sha+'.csv')).read_bytes()
        if digest(raw)!=sha:return {}
        reader=csv.DictReader(io.StringIO(raw.decode('utf-8-sig')),delimiter=';')
        rows=[r for r in reader if r.get('status')=='saved' and re.fullmatch('[0-9a-fA-F]{64}',r.get('sha256') or '')]
        companion=_companion_metadata(rows,db)
        out={}
        aliases={
            'title_ru':('title_ru','titleRu'),
            'author_ru':('author_ru','authorRu'),
            'year':('year',),
            'section':('section',),
            'description_ru':('description_ru','descriptionRu','summary_ru','summaryRu'),
            'source_url':('source_url','sourceUrl','source'),
        }
        limits={'title_ru':320,'author_ru':240,'year':40,'section':240,'description_ru':1600,'source_url':2048,'note_ru':1600}
        for row in rows:
            m={}
            for key, names in aliases.items():
                val=next((row.get(n) for n in names if row.get(n)),None)
                val=_metadata_url(val) if key=='source_url' else _metadata_value(val,limits[key])
                if val:m[key]=val
            extra=companion.get(row.get('id'),{})
            if extra and all(row.get(k)==extra.get(k) for k in ('title','author','year')):
                for key, source in (('title_ru','titleRu'),('section','topic'),('description_ru','description'),('source_url','url')):
                    val=_metadata_url(extra.get(source)) if key=='source_url' else _metadata_value(extra.get(source),limits[key])
                    if val and (key!='description_ru' or re.search('[А-Яа-яЁё]',val)):m.setdefault(key,val)
            if 'description_ru' not in m:
                note=_metadata_value(row.get('note'),limits['note_ru'])
                if re.search('[А-Яа-яЁё]',note):m['note_ru']=note
            out[row['sha256'].lower()]=m
        return out
    except (OSError,ValueError,TypeError,csv.Error):return {}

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
