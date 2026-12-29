"""Loopback-only, explicitly paired. No remote network clients or general file API."""
import asyncio
import re
import contextlib
import hashlib
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time

from catalog_db import atom, confirmed, connect
from retrieval import Retrieval, SELECT, LIVE, hit

PRODUCTION='https://linguistpro.kolosei.com'
PORT=47839
def read_state(path):
    try:return json.loads(path.read_text(encoding='utf-8'))
    except (OSError,ValueError):return {}

def private_hash(value):
    return hashlib.sha256(value.encode('utf-8')).digest()

class Access:
    """The one-time code is available to the local operator, never over HTTP."""
    def __init__(self,folder,clock=time.monotonic):
        self.lock=threading.Lock()
        self.clock=clock
        self.owner_path=folder/'paired-account.json'
        self.token=None
        self.issue()

    def issue(self):
        with self.lock:
            self.code=secrets.token_hex(6)
            self.expires=self.clock()+600
            self.attempts=0
            return self.code

    def authorize(self,action,data,bearer):
        uid=data.get('owner')
        if not isinstance(uid,str) or not 1<=len(uid)<=160: raise PermissionError()
        account=private_hash('LinguistPro library/'+uid).hex()
        with self.lock:
            if action=='pair':
                candidate=data.get('code')
                if not self.code or self.clock()>=self.expires or self.attempts>=7:raise PermissionError()
                self.attempts+=1
                if not isinstance(candidate,str) or not secrets.compare_digest(self.code.encode(),candidate.lower().encode()):raise PermissionError()
                if self.owner_path.exists():
                    if read_state(self.owner_path).get('account')!=account:raise PermissionError()
                else:atom(self.owner_path,{'account':account})
                self.code=''
                token=secrets.token_urlsafe(36)
                self.token=private_hash('Bearer '+token)
                self.account=account
                self.until=self.clock()+43200
                return {'token':token}
            if not self.token or self.clock()>=self.until or self.account!=account or not secrets.compare_digest(self.token,private_hash(bearer)):raise PermissionError()
            if action=='unpair':
                self.token=None
                return {}
            return None

def matches(row,data):
    # Browsers report UTF-16 code units. Never split a surrogate pair.
    start,end=data.get('start'),data.get('end')
    digest=data.get('excerptSha256')
    if not isinstance(start,int) or not isinstance(end,int) or not 0<=start<end or end-start>24000:
        return False
    if not isinstance(digest,str) or len(digest)!=64:return False
    try:
        raw=row['body'].encode('utf-16-le')
        if len(raw)<2*end:return False
        quote=raw[start*2:end*2].decode('utf-16-le')
    except UnicodeError:return False
    return hashlib.sha256(quote.encode('utf-8')).hexdigest()==digest

def compare_layers(folder,db,row):
    if not row['ocr'] and not row['needs_ocr']:return []
    if not db.execute("SELECT 1 FROM sqlite_master WHERE name='ocr_revision_decisions'").fetchone():return []
    decision=db.execute("""SELECT source_pid,selected_pid FROM ocr_revision_decisions
        WHERE sha=? AND n=? AND anchor=?""",(row['sha'],row['n'],row['anchor'])).fetchone()
    if not decision:return []
    output=[]
    for model,file in [('Tesseract Fast','ocr.sqlite'),('Rivok Hebrew 2.2','ocr-rivok-2.2.sqlite')]:
        path=folder/file
        if not path.is_file():continue
        try:
            with contextlib.closing(sqlite3.connect(path.as_uri()+'?mode=ro',uri=True,timeout=.5)) as reader:
                record=reader.execute("SELECT body,quality,status FROM results WHERE pid=? AND sha=? AND n=?",
                  (decision[0],row['sha'],row['n'])).fetchone()
                if record:
                    selected=db.execute('SELECT ocr FROM pages WHERE pid=?',(decision[1],)).fetchone()
                    output.append(dict(model=model,text=record[0],quality=record[1],status=record[2],
                        selected=bool(selected and selected[0]==(1 if model=='Tesseract Fast' else 2))))
        except sqlite3.Error:continue
    return output

class Library:
    def __init__(self,folder,catalog,model=None,interpreter=None,device='cpu',ensure_jobs=None,source_root=None):
        self.folder=folder.resolve()
        self.root=(source_root or catalog.parent).resolve(strict=True)
        self.russian=None
        for directory in (getattr(getattr(ensure_jobs,'args',None),'models',None),self.folder/'tessdata_fast'):
            if directory and (directory/'rus.traineddata').is_file():
                self.russian=directory
                break
        self.access=Access(self.folder)
        self.search_lock=threading.Lock()
        self.draw_lock=threading.Lock()
        self.ensure_jobs=ensure_jobs
        self.engine=Retrieval(self.folder,model,interpreter,device)
        self.last_attempt=time.monotonic()
        self.last_lexical=time.monotonic()
        self.coverage=None
        self.coverage_time=0
        self.measuring=False

    def measure(self):
        try:
            with contextlib.closing(connect(self.folder,True)) as reader:
                side=(self.folder/'neural.sqlite').as_uri()+'?mode=ro'
                reader.execute('ATTACH DATABASE ? AS ai',(side,))
                # Each PID is immutable. An old OCR result must stop contributing
                # immediately to search and be excluded from measured coverage.
                visible=reader.execute('''SELECT count(*) FROM ai.done n
                  WHERE n.segments>0 AND n.pid NOT IN (
                    SELECT pid FROM pages INDEXED BY pages_ocr WHERE active=0)
                  AND n.sha NOT IN (SELECT sha FROM docs WHERE active=0)''').fetchone()[0]
                self.coverage=visible
        except sqlite3.Error:self.coverage=None
        finally:
            self.coverage_time=time.monotonic()
            self.measuring=False

    def status(self):
        text=read_state(self.folder/'text-status.json')
        rivok=read_state(self.folder/'ocr-rivok-state.json')
        ocr=rivok or read_state(self.folder/'ocr-state.json')
        ocr_model='Rivok Hebrew 2.2' if rivok else 'Tesseract Fast' if ocr else None
        neural=read_state(self.folder/'neural-status.json')
        counts=text.get('counts',{})
        done=counts.get('ready',0)+counts.get('error',0)
        pages=text.get('pages',0)
        documents=text.get('documents',0)
        recognized=text.get('ocrPages',0)
        fast,new=recognized,0
        if rivok:
            # Inspect only known OCR source locators, not every page body.
            with contextlib.closing(connect(self.folder,True)) as db:
                by_model=dict(db.execute('''SELECT cur.ocr,count(*) FROM ocr_import i
                  CROSS JOIN pages orig ON orig.pid=i.pid
                  CROSS JOIN pages cur INDEXED BY pages_n ON cur.sha=orig.sha AND cur.n=orig.n AND cur.active=1
                  CROSS JOIN docs d ON d.sha=orig.sha AND d.active=1 GROUP BY cur.ocr'''))
                fast,new=by_model.get(1,0),by_model.get(2,0)
                recognized=fast+new
        considered=ocr.get('prior_processed',0)+ocr.get('processed',0)
        backlog=max(0,text.get('ocrPending',0)+recognized-considered)
        embedded=neural.get('pages',0)
        if (self.folder/'neural.sqlite').exists() and not self.measuring and time.monotonic()-self.coverage_time>45:
            self.measuring=True
            threading.Thread(target=self.measure,daemon=True).start()
        if self.coverage is not None:embedded=self.coverage
        if not self.engine.lex.ready and time.monotonic()-self.last_lexical>20:
            self.last_lexical=time.monotonic()
            self.engine.lex.start()
        ready=bool(self.engine.neural and self.engine.neural.ready)
        if not ready and self.engine.neural and time.monotonic()-self.last_attempt>90:
            self.last_attempt=time.monotonic()
            self.engine.neural.start()
        files_busy=text.get('state')=='running' or (self.folder/'scan-request').exists()
        state='running' if files_busy else 'idle'
        if (ocr.get('state') in ('running','ready') and time.time()-ocr.get('at',0)<150) or (
            neural.get('state') in ('loading','indexing','waiting-gpu') and time.time()-neural.get('updated',0)<150):state='running'
        if self.ensure_jobs and self.ensure_jobs.failed:state='error'
        if (self.folder/'paused').exists() or text.get('state')=='paused':state='paused'
        if not files_busy and (ocr.get('state')=='error' or neural.get('state')=='failed'):state='error'
        return dict(state=state,filesBusy=files_busy,done=done,total=sum(counts.values()),documents=documents,pages=pages,
                    errors=counts.get('error',0),duplicates=max(0,counts.get('ready',0)-documents),
                    ocrPages=recognized,ocrPending=backlog,ocrReview=max(0,considered-(new if rivok else recognized)),
                    ocrFastPages=fast,ocrRivokPages=new,ocrProcessed=considered,ocrModel=ocr_model,
                    ocrLanguages=ocr.get('languages','').split('+') if ocr.get('languages') else [],
                    embedded=embedded,neuralPending=max(0,pages-text.get('ocrPending',0)-embedded),
                    model='multilingual-e5-large-instruct' if ready else None,
                    device=self.engine.neural.info.get('device') if ready else None,indexDevice=neural.get('device'))

    def operate(self,action,data):
        if action=='status':return self.status()
        if action in ('scan','pause','resume'):
            flag=self.folder/'paused'
            if action=='pause':flag.touch()
            else:
                flag.unlink(missing_ok=True)
                if action=='scan':(self.folder/'scan-request').touch()
                if self.ensure_jobs:self.ensure_jobs.wake()
            return {}
        with contextlib.closing(connect(self.folder,True)) as db:
            if action=='search':
                if not self.search_lock.acquire(timeout=.5):raise ValueError('busy')
                try:return self.engine.query(db,data)
                finally:self.search_lock.release()
            if action not in ('page','original','russian'):raise ValueError('invalid')
            sha=data.get('sha256')
            anchor=data.get('anchor')
            if not isinstance(sha,str) or not isinstance(anchor,str):raise ValueError('invalid')
            row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND '+LIVE,(sha,anchor)).fetchone()
            if row is None:raise ValueError('unavailable')
            historical=False
            scan_docx=row['format']=='docx' and (row['needs_ocr'] or row['ocr'])
            if action=='page':
                if data.get('revision') is not None and data['revision']!=row['pid']:raise ValueError('version')
                if data.get('excerptSha256') and not matches(row,data):
                    # Limited historical lookup, never return an arbitrary inactive row.
                    prior=db.execute(SELECT+''' WHERE p.sha=? AND p.anchor=? AND p.active=0
                       AND p.needs_ocr=0 AND d.active=1 ORDER BY p.pid DESC LIMIT 16''',(sha,anchor))
                    row=next((p for p in prior if matches(p,data)),None)
                    if not row:raise ValueError('version')
                    historical=True
            if action in ('original','russian'):
                if action=='russian' and (not self.russian or row['format']!='pdf' or not row['needs_ocr']
                        or data.get('language')!='rus' or data.get('revision')!=row['pid']):
                    raise ValueError('unavailable')
                if row['format']!='pdf' and not scan_docx:raise ValueError('unavailable')
                if not self.draw_lock.acquire(timeout=.5):raise ValueError('busy')
                try:
                    import fitz
                    binary=None
                    for r in db.execute("SELECT path FROM files WHERE active=1 AND sha=? AND status='ready'",(sha,)):
                        try:binary,_=confirmed(self.root,r[0],sha);break
                        except (OSError,ValueError):continue
                    if not binary:raise ValueError('version')
                    fitz.TOOLS.mupdf_display_errors(False)
                    fitz.TOOLS.mupdf_display_warnings(False)
                    if scan_docx:
                        from docx_scans import ImageDocument
                        with contextlib.closing(ImageDocument(binary)) as doc:
                            pixels=doc.pixels(row['n'],anchor)
                            if not pixels:raise ValueError('unavailable')
                            return fitz.Pixmap(pixels).tobytes('png')
                    with fitz.open(stream=binary,filetype='pdf') as doc:
                        if action=='russian':
                            # Explicit preview only. Never add Russian to the Rivok language set.
                            from ocr import Engine, raster, grade
                            pixels=raster(doc,row['n'])
                            if not pixels:raise ValueError('unavailable')
                            async def read():
                                engine=Engine(self.russian,'rus')
                                try:return await engine.read(pixels)
                                finally:await engine.close()
                            body,confidence=asyncio.run(read())
                            cyrillic=len(re.findall('[А-Яа-яёЁ]',body))
                            if grade(body,confidence)!='ok' or cyrillic<max(12,sum(c.isalpha() for c in body)*.75):
                                raise ValueError('unavailable')
                            return dict(text=body,quality=confidence)
                        p=doc[row['n']]
                        scale=min(2.5,2400/max(1,p.rect.width),3200/max(1,p.rect.height))
                        return p.get_pixmap(matrix=fitz.Matrix(scale,scale),alpha=False,annots=False).tobytes('png')
                finally:self.draw_lock.release()
            def sibling(delta):
                r=db.execute('SELECT anchor FROM pages WHERE sha=? AND n=? AND active=1',(sha,row['n']+delta)).fetchone()
                return r[0] if r else None
            return dict(hit(row),documentId=row['document_id'],editionId=row['edition_id'],
                        text='' if row['needs_ocr'] else row['body'],prev=sibling(-1),next=sibling(1),
                        canReadRussian=bool(self.russian and row['format']=='pdf' and row['needs_ocr']),
                        canRender=row['format']=='pdf' or bool(scan_docx),historical=historical,
                        revisions=compare_layers(self.folder,db,row),
                        quality=row['quality'],layer='layout' if row['derived'] and not row['ocr'] and not row['needs_ocr'] else None,
                        ocrModel={1:'Tesseract Fast',2:'Rivok Hebrew 2.2'}.get(row['ocr']))

class Handler(BaseHTTPRequestHandler):
    server_version='Knowledge'
    sys_version=''
    def log_message(self,*_):
        pass

    def setup(self):
        super().setup()
        self.connection.settimeout(8)

    def authorized_origin(self):
        return (self.headers.get_all('Host')==['127.0.0.1:'+str(self.server.server_port)] and
                self.headers.get_all('Origin')==[self.server.origin] and
                self.path in ['/v1/'+a for a in ('pair','status','pause','resume','scan','search','page','original','unpair','russian')])

    def send(self,status,result):
        raw=isinstance(result,bytes)
        body=result if raw else json.dumps(result,ensure_ascii=False,allow_nan=False).encode()
        self.send_response(status)
        self.send_header('Content-Length',str(len(body)))
        self.send_header('Content-Type','image/png' if raw else 'application/json; charset=utf-8')
        self.send_header('Cache-Control','private, no-store')
        self.send_header('X-Content-Type-Options','nosniff')
        self.send_header('Content-Security-Policy',"default-src 'none'; frame-ancestors 'none'")
        self.send_header('Vary','Origin')
        if self.authorized_origin():
            self.send_header('Access-Control-Allow-Origin',self.server.origin)
            self.send_header('Access-Control-Allow-Methods','POST')
            self.send_header('Access-Control-Allow-Headers','Content-Type,Authorization')
            self.send_header('Access-Control-Allow-Private-Network','true')
            self.send_header('Access-Control-Max-Age','300')
        self.end_headers()
        self.wfile.write(body)

    def do_OPTIONS(self):
        if self.authorized_origin() and self.headers.get('Access-Control-Request-Method')=='POST':return self.send(204,b'')
        self.send(403,{'ok':False,'error':'access'})

    def do_POST(self):
        if not self.authorized_origin():
            # Drain only a tiny, explicitly framed body. Closing with unread
            # bytes can turn the denial into a TCP reset on Windows.
            size=self.headers.get('Content-Length','')
            if not self.headers.get('Transfer-Encoding') and size.isascii() and size.isdecimal() and len(size)<=4 and int(size)<8192:
                self.rfile.read(int(size))
            return self.send(403,{'ok':False,'error':'access'})
        try:
            if self.headers.get_content_type()!='application/json' or self.headers.get('Transfer-Encoding') or len(self.headers.get_all('Content-Length',[]))!=1:
                raise ValueError('invalid')
            size=int(self.headers['Content-Length'])
            if not 0<size<8192:raise ValueError('invalid')
            data=json.loads(self.rfile.read(size))
            if not isinstance(data,dict):raise ValueError('invalid')
            action=self.path[4:]
            lib=self.server.library
            result=lib.access.authorize(action,data,self.headers.get('Authorization',''))
            if result is None:result=lib.operate(action,data)
            self.send(200,result if isinstance(result,bytes) else {'ok':True,**result})
        except PermissionError:self.send(401,{'ok':False,'error':'account'})
        except (ValueError,TypeError) as e:
            error=str(e)
            self.send(400,{'ok':False,'error':error if error in ('version','unavailable','busy') else 'invalid'})
        except (BrokenPipeError,ConnectionError,TimeoutError):return
        except Exception:self.send(503,{'ok':False,'error':'unavailable'})

class Bridge(ThreadingHTTPServer):
    daemon_threads=True
    allow_reuse_address=False
    def __init__(self,library,port=PORT,origin=PRODUCTION):
        self.library=library
        self.origin=origin
        super().__init__(('127.0.0.1',port),Handler)

    def handle_error(self,*_):pass
    def server_close(self):
        if self.library is not None:self.library.engine.close()
        super().server_close()
