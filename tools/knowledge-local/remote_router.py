"""Read-only R1 dispatcher; input is authenticated/decrypted by remote_worker.

No general operation proxy, browser locator, path, raw file, OCR job or SQL.
All handles are ephemeral, per-session, current active indexed page capabilities.
"""
import base64
import csv
import io
import hashlib
import os
import re
import unicodedata
from pathlib import Path
import contextlib
import json
import secrets
import threading
import time
from collections import OrderedDict, deque

from catalog_db import connect, catalog_metadata, _metadata_value, safe_source
from remote_source import verify_digest, verified_bytes, render_pdf_page, MAX_RASTER_BYTES, MAX_ORIGINAL_BYTES, _valid_parts, _windows_open, VerifiedStream, FILE_CHUNK, FILE_BATCH
from retrieval import SELECT, LIVE

HANDLE_TTL=120
MAX_HANDLES=256
PAGE_CHARS=24000  # at most 96KB UTF-8, JSON escaping separately bounded
MAX_RESPONSE_BYTES=128*1024
MAX_SEARCH_OFFSET=1_000_000
MAX_HIT_BYTES=2300
MAX_CATALOG_BYTES=32*1024*1024
ALLOWED_SEARCH_EXTENSIONS={'.pdf','.epub','.docx','.html','.htm','.txt'}
CHUNK_BYTES=72*1024
TRANSFER_TTL=120
DOCUMENT_MAX_PAGES=10000
DOCUMENT_MAX_TEXT=32*1024*1024
DOCUMENT_MAX_PAGE=2*1024*1024
DOCUMENT_SEGMENT_CHARS=12000
RATES={"status":30,"search":12,"page":30,"original_start":6,"original_chunk":240,"original_cancel":30,"file_prepare":4,"file_accept":4,"file_cancel":12,"document_info":4,"document_page":120,"document_validate":8,"document_cancel":12}



def document_snapshot_sha256(db,sha,document_id,edition_id,count,allowed=lambda:True,deadline=None):
    # Compact ordered fingerprint includes held/raw indexed text, revision and
    # source identity. No text or per-page hashes are returned to the browser.
    if type(count) is not int or not 1<=count<=DOCUMENT_MAX_PAGES:raise ValueError('version')
    deadline=deadline if deadline is not None else time.monotonic()+25
    digest=hashlib.sha256()
    def add(value):
        data=json.dumps(value,ensure_ascii=True,separators=(',',':')).encode('utf8')
        digest.update(len(data).to_bytes(8,'big'));digest.update(data)
    add(['LP-document-snapshot-v1',sha,document_id,edition_id,count]);n=0;total=0
    for row in db.execute('SELECT n,pid,anchor,printed,needs_ocr,body FROM pages WHERE sha=? AND active=1 ORDER BY n',(sha,)):
        if not allowed() or time.monotonic()>=deadline or row['n']!=n or n>=count:raise ValueError('version')
        raw=row['body']
        if not isinstance(raw,str):raise ValueError('version')
        text=raw.encode('utf8','surrogatepass');total+=len(text)
        if len(text)>DOCUMENT_MAX_PAGE or total>DOCUMENT_MAX_TEXT:raise ValueError('unavailable')
        add([n,row['pid'],row['anchor'],row['printed'],bool(row['needs_ocr']),hashlib.sha256(text).hexdigest(),len(text)])
        n+=1
    if n!=count or not allowed() or time.monotonic()>=deadline:raise ValueError('version')
    return digest.hexdigest()

def _snapshot(path):
    try:
        with path.open('r',encoding='utf8') as f:
            data=json.loads(f.read(65536))
        return data if isinstance(data,dict) else {}
    except (OSError,ValueError):return {}


def _counter(value):
    return value if type(value) is int and 0<=value<=10**9 else None


def read_summary(folder):
    # Never call Library.status(), which starts workers. Aggregates are only
    # status snapshots; no file names, paths, worker PIDs or detailed diagnostics.
    summary=_snapshot(folder/'text-status.json')
    neural=_snapshot(folder/'neural-status.json')
    state=summary.get('state')
    if state not in ('running','ready','idle','paused','error','stopped'):state='unavailable'
    data={'state':state,'canRender':False,'canDownload':False,'canReveal':False,'indexStatsSnapshot':True}
    for field in ('pages','documents','ocrPending','ocrPages'):
        value=_counter(summary.get(field))
        if value is not None:data[field]=value
    counts=summary.get('counts')
    if isinstance(counts,dict):
        for name,key in (('ready','indexedFiles'),('pending','pendingFiles'),('error','errorFiles')):
            value=_counter(counts.get(name))
            if value is not None:data[key]=value
    for name,key in (('pages','embedded'),('vectors','vectors')):
        value=_counter(neural.get(name))
        if value is not None:data[key]=value
    return data


def string(value,max_chars):
    if not isinstance(value,str):return ''
    value=_metadata_value(value,max_chars)
    # Reject lone UTF-16 surrogate values before UTF-8 encryption.
    return ''.join(c for c in value if not 0xd800<=ord(c)<=0xdfff)


def _json_bytes(value):
    return len(json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf8'))


def fit_hit(hit):
    """Trim optional list-only text, never the capability or numeric locator."""
    if _json_bytes(hit)<=MAX_HIT_BYTES:return hit
    meta=hit['metadata'];hit['displayTrimmed']=True
    # Preserve identifiers, titles and meaningful snippets where possible.
    candidates=[(meta,'description_ru',48),(meta,'note_ru',24),(meta,'section',24),
                (meta,'author_ru',32),(hit,'snippet',100),(hit,'author',40),
                (meta,'title_ru',64),(hit,'title',80),(hit,'printed',16)]
    for container,key,minimum in candidates:
        value=container.get(key)
        while isinstance(value,str) and len(value)>minimum and _json_bytes(hit)>MAX_HIT_BYTES:
            value=value[:max(minimum,len(value)//2)];container[key]=value
        if _json_bytes(hit)<=MAX_HIT_BYTES:return hit
    # Unknown/excess fields must never cause a larger encrypted response.
    if _json_bytes(hit)>MAX_HIT_BYTES:raise ValueError('unavailable')
    return hit


def bounded_int(value,lo,hi):
    if type(value) is not int or not lo<=value<=hi:raise ValueError('invalid')
    return value


class FileEligibilityError(ValueError):
    """Non-sensitive eligibility reason returned only in encrypted page metadata."""


class RemoteRouter:
    def __init__(self,library,session_id,clock=time.monotonic,render_allowed=None,file_allowed=None,session_expires=None,document_allowed=None):
        if not isinstance(session_id,str) or not session_id:raise ValueError('invalid')
        self.library=library
        self.session_id=session_id
        self.clock=clock
        self.handles=OrderedDict()
        self.rate={name:deque() for name in RATES}
        self.render_allowed=render_allowed or (lambda:False)
        self.transfer=None
        self.transfer_lock=threading.RLock()
        self.file_allowed=file_allowed or (lambda:False)
        self.session_expires=session_expires or (lambda:int(time.time())+600)
        self.file_transfer=None
        self.file_transfer_lock=threading.RLock()
        self.document_allowed=document_allowed or (lambda:True)
        self.document=None
        self.document_lock=threading.RLock()
        self.lock=threading.RLock()
        self.closed=False

    def close(self):
        with self.lock:
            self.closed=True
            self.cancel_original()
            self.cancel_file()
            self.cancel_document()
            self.handles.clear()
            self.rate.clear()

    def _check(self,action):
        if self.closed:raise ValueError('unavailable')
        now=self.clock()
        if action not in self.rate:raise ValueError('invalid')
        rate=self.rate[action]
        while rate and now-rate[0]>=60:rate.popleft()
        if len(rate)>=RATES[action]:raise ValueError('rate')
        rate.append(now)
        self.expire_original()
        self.expire_file()
        self.expire_document()
        for h,record in list(self.handles.items()):
            if record[-1]<=now:self.handles.pop(h,None)

    def _handle(self,sha,anchor,revision,start=0):
        if len(self.handles)>=MAX_HANDLES:self.handles.popitem(last=False)
        handle=secrets.token_urlsafe(24)
        self.handles[handle]=(sha,anchor,revision,start,self.clock()+HANDLE_TTL)
        return handle

    def _current(self,db,sha):
        # Verify active catalog membership and cheap indexed size/time before
        # exposing a search snippet. Full source SHA is checked on page reads.
        for path,_,registered in self.library.current_files(db,sha):
            row=db.execute('SELECT bytes,modified_ns FROM files WHERE path=? AND active=1 AND sha=? AND status=\'ready\'',(registered,sha)).fetchone()
            if not row:continue
            try:stat=path.stat()
            except OSError:continue
            if row['bytes']==stat.st_size and row['modified_ns']==stat.st_mtime_ns:return True
        return False

    @staticmethod
    def _display(row,detail=False):
        metadata=row.get('metadata',{})
        data={'title':string(row.get('title'),300),'author':string(row.get('author'),160),
              'metadata':{'format':string(metadata.get('format'),12)}}
        # Catalogue snapshot already validates its own source. Keep only named
        # bibliographic strings; no private path, URLs, raw notes or worker data.
        for name,limit in {'title_ru':240,'author_ru':160,'year':40,'section':160,
                           'description_ru':1200 if detail else 420,'note_ru':180}.items():
            value=string(metadata.get(name),limit)
            if value:data['metadata'][name]=value
        if type(row.get('physical')) is int:data['physical']=row['physical']
        if isinstance(row.get('printed'),str):data['printed']=string(row['printed'],50)
        return data

    def _catalog_state(self):
        value=_snapshot(self.library.folder/'catalog-state.json').get('hash')
        return value if isinstance(value,str) and re.fullmatch(r'[0-9a-f]{64}',value) else None

    def _catalog_bytes(self):
        # One bounded live-catalogue snapshot per search, instead of parsing
        # the entire CSV twice for every hit (up to 50 separate documents).
        path=self.library.catalog
        try:
            with path.open('rb') as f:raw=f.read(MAX_CATALOG_BYTES+1)
            if len(raw)>MAX_CATALOG_BYTES:raise ValueError('version')
            return raw
        except (OSError,AttributeError):raise ValueError('version')

    def _catalog_paths_for(self,raw,shas):
        # Same saved/current membership and containment checks as
        # Library.catalog_paths; resolve only candidate sources, never scan or
        # hash original files as part of browsing. Re-read CSV before issuing
        # the capability so a concurrent catalogue edit invalidates the result.
        try:
            reader=csv.DictReader(io.StringIO(raw.decode('utf-8-sig')),delimiter=';')
            if not {'status','local','sha256'}<=set(reader.fieldnames or []):raise ValueError('version')
            result={}
            for item in reader:
                if item['status']!='saved' or not isinstance(item['sha256'],str):continue
                sha=item['sha256'].lower()
                if sha not in shas:continue
                local=item['local']
                if not local:continue
                rel=Path(local)
                if rel.anchor or '..' in rel.parts or any(':' in part for part in rel.parts) or rel.suffix.lower() not in ALLOWED_SEARCH_EXTENSIONS:continue
                try:result.setdefault(sha,set()).add(safe_source(self.library.root,self.library.root/rel))
                except (OSError,ValueError):continue
            return result
        except (UnicodeError,TypeError,AttributeError,csv.Error):raise ValueError('version')

    def _current_from_catalog(self,db,sha,paths):
        if not paths:return False
        for row in db.execute("SELECT path,bytes,modified_ns FROM files WHERE active=1 AND sha=? AND status='ready'",(sha,)):
            try:
                path=safe_source(self.library.root,row['path'])
                if path not in paths or path.suffix.lower() not in ALLOWED_SEARCH_EXTENSIONS:continue
                stat=path.stat()
                if row['bytes']==stat.st_size and row['modified_ns']==stat.st_mtime_ns:return True
            except (OSError,ValueError):continue
        return False

    def _search(self,args):
        if not set(args)<={'query','field','mode','offset','limit'}:raise ValueError('invalid')
        q=args.get('query')
        if not isinstance(q,str) or len(q)>180 or any(ord(c)<32 for c in q):raise ValueError('invalid')
        q=q.strip()
        field=args.get('field','');mode=args.get('mode','lexical')
        if field not in ('','all','author','title','text') or mode not in ('lexical','hybrid','semantic'):raise ValueError('invalid')
        field='' if field=='all' else field
        document_browse=not q or field in ('author','title')
        # Metadata/browse is lexical in the underlying engine regardless of
        # mode selection. Other modes never trigger remote model startup.
        if not q:field=''
        if document_browse:mode='lexical'
        if mode!='lexical' and not bool(self.library.engine.neural and self.library.engine.neural.ready):raise ValueError('unavailable')
        offset=bounded_int(args.get('offset',0),0,MAX_SEARCH_OFFSET)
        limit=bounded_int(args.get('limit',25),1,50)
        prior_manifest=self._catalog_state()
        result=self.library.operate('search',{'query':q,'field':field,'mode':mode,'offset':offset,'limit':limit})
        candidates=result.get('hits',[])
        if not isinstance(candidates,list):raise ValueError('unavailable')
        candidates=candidates[:limit]
        shas={source.get('sha256') for source in candidates if isinstance(source,dict) and
              isinstance(source.get('sha256'),str) and re.fullmatch(r'[0-9a-f]{64}',source['sha256'])}
        catalog=self._catalog_bytes()
        paths=self._catalog_paths_for(catalog,shas)
        found=[];checked={}
        with contextlib.closing(connect(self.library.folder,True)) as db:
            for source in candidates:
                if not isinstance(source,dict):continue
                sha=source.get('sha256');anchor=source.get('anchor');revision=source.get('revision')
                if not isinstance(sha,str) or sha not in shas or not isinstance(anchor,str) or type(revision) is not int:continue
                row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(sha,anchor,revision)).fetchone()
                if row is None:continue
                if sha not in checked:checked[sha]=self._current_from_catalog(db,sha,paths.get(sha))
                if not checked[sha]:continue
                hit=self._display(source)
                if isinstance(source.get('snippet'),str):hit['snippet']=string(source['snippet'],300)
                if source.get('reason') in ('lexical','vector','hybrid'):hit['reason']=source['reason']
                if source.get('reading') in ('pointed','unpointed'):hit['reading']=source['reading']
                found.append((hit,sha,anchor,revision))
            # Aggregates describe the active indexed ranking, not verified
            # current on-disk originals. Hide all such totals if the live
            # catalogue differs from the confirmed index snapshot.
            current_manifest=self._catalog_state()
            index_counts=bool(prior_manifest and current_manifest==prior_manifest and
                hashlib.sha256(catalog).hexdigest()==prior_manifest and
                db.execute('SELECT 1 FROM manifests WHERE hash=?',(prior_manifest,)).fetchone())
        if self._catalog_bytes()!=catalog:raise ValueError('version')
        hits=[]
        for hit,sha,anchor,revision in found:
            hit['handle']=self._handle(sha,anchor,revision)
            hits.append(fit_hit(hit))
        raw_more=result.get('more') is True
        next_at=offset+limit
        cap_reached=raw_more and next_at>MAX_SEARCH_OFFSET
        more=raw_more and not cap_reached
        scope=result.get('countScope')
        scope=scope if index_counts and scope in ('exact','semantic-shortlist','partial') else 'partial'
        total=_counter(result.get('total')) if index_counts and result.get('totalExact') is True and scope=='exact' else None
        lexical=_counter(result.get('lexicalTotal')) if index_counts and result.get('lexicalTotalExact') is True else None
        data={'mode':result.get('mode') if result.get('mode') in ('lexical','hybrid','semantic') else mode,
              'hits':hits,'more':more,'offset':offset,'limit':limit,'nextOffset':next_at if more else None,'capReached':cap_reached,
              'scanned':len(candidates),'skippedUnavailable':len(candidates)-len(hits),
              'indexCounts':index_counts,'countUnit':'documents' if document_browse else 'pages',
              'total':total,'totalExact':total is not None,'countScope':scope,
              'lexicalTotal':lexical,'lexicalTotalExact':lexical is not None}
        if index_counts:
            for name in ('matchedPages','matchedDocuments','lexicalMatchedDocuments'):
                value=_counter(result.get(name))
                if value is not None:data[name]=value
        # Include worker-added ok:true and actual compact UTF-8 JSON syntax.
        if _json_bytes({'ok':True,**data})>MAX_RESPONSE_BYTES:raise ValueError('unavailable')
        return data

    def _page(self,args):
        if set(args)!={'handle'} or not isinstance(args['handle'],str) or len(args['handle'])!=32:raise ValueError('invalid')
        handle=args['handle'];record=self.handles.get(handle)
        if not record or record[-1]<=self.clock():raise ValueError('unavailable')
        sha,anchor,revision,start,_=record
        with contextlib.closing(connect(self.library.folder,True)) as db:
            row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(sha,anchor,revision)).fetchone()
            if row is None:raise ValueError('version')
            verified=False
            deadline=time.monotonic()+25
            try:
                for _,__,registered in self.library.current_files(db,sha):
                    try:
                        if verify_digest(self.library.root,registered,sha,deadline=deadline):
                            # The same registered path must still be live after
                            # the hash, not a newly substituted catalogue file.
                            verified=any(r==registered for _,__,r in self.library.current_files(db,sha))
                            if verified:break
                    except (OSError,ValueError):continue
            except (ValueError,OSError):pass
            if not verified or not self._current(db,sha):raise ValueError('version')
            # Full source check and another live revision read, fail closed if
            # OCR/index changed while the file was being hashed.
            row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(sha,anchor,revision)).fetchone()
            if row is None:raise ValueError('version')
            text='' if row['needs_ocr'] else row['body']
            if not 0<=start<=len(text):raise ValueError('version')
            end=min(start+PAGE_CHARS,len(text))
            # Cap UTF-8 JSON including control characters (ensure_ascii=False).
            while len(json.dumps(text[start:end],ensure_ascii=False).encode('utf8'))>MAX_RESPONSE_BYTES-8192:
                end=start+max(1,(end-start)//2)
            def neighbor(delta):
                page=db.execute('SELECT anchor,pid FROM pages WHERE sha=? AND n=? AND active=1',(sha,row['n']+delta)).fetchone()
                return self._handle(sha,page['anchor'],page['pid']) if page else None
            from retrieval import hit
            data=self._display(hit(row,catalog_metadata(self.library.folder,db)),detail=True)
            eligible=False
            if self.render_allowed() and row['format']=='pdf':
                try:self._raster_current(db,sha,anchor,revision);eligible=True
                except (OSError,ValueError):pass
            download=False;download_reason='permission'
            if self.file_allowed():
                try:self._file_current(db,sha,anchor,revision);download=True;download_reason='eligible'
                except FileEligibilityError as exc:download_reason=str(exc)
                except (OSError,ValueError):download_reason='unavailable'
            if not self.file_allowed():download=False;download_reason='permission'
            data.update(handle=handle,text=text[start:end],needsOcr=bool(row['needs_ocr']),
                        prev=neighbor(-1),next=neighbor(1),continuation=self._handle(sha,anchor,revision,end) if end<len(text) else None,
                        canRender=bool(eligible and self.render_allowed()),canDownload=bool(download and self.file_allowed()),downloadReason=download_reason,canReveal=False,canReadRussian=False,canOrderDocument=bool(self.document_allowed()))
            # Provenance is encrypted with the page, used only by an explicit
            # browser consent dialog. No lesson creation operation on the PC.
            if start==0 and end==len(text) and text and not row['needs_ocr']:
                source=dict(documentId=row['document_id'],editionId=row['edition_id'],sha256=sha,anchor=anchor)
                for field in ('physical','printed'):
                    if field in data:source[field]=data[field]
                data['lessonSource']=source
            return data

    def cancel_original(self):
        # The UI can revoke consent concurrently with a slow render. Dropping
        # the reference is immediate; the in-flight result checks consent epoch.
        with self.transfer_lock:
            data=self.transfer;self.transfer=None
            if data and data.get('lease'):
                data['lease'].close()

    def expire_original(self):
        data=self.transfer
        if data and (data['until']<=self.clock() or data['consent']!=self.render_allowed()):self.cancel_original()

    def _raster_current(self,db,sha,anchor,revision,registered=None):
        row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(sha,anchor,revision)).fetchone()
        if row is None or row['format']!='pdf' or type(row['n']) is not int or row['n']<0:raise ValueError('version')
        current=[]
        for path,_,name in self.library.current_files(db,sha):
            if registered is not None and name!=registered:continue
            rec=db.execute("SELECT bytes,modified_ns FROM files WHERE path=? AND active=1 AND sha=? AND status='ready'",(name,sha)).fetchone()
            if not rec:continue
            try:st=path.stat()
            except OSError:continue
            if 0<st.st_size<=MAX_ORIGINAL_BYTES and rec['bytes']==st.st_size and rec['modified_ns']==st.st_mtime_ns:current.append(name)
        if not current:raise ValueError('version')
        return row,current

    def _original_start(self,args):
        if set(args)!={'handle'} or not isinstance(args['handle'],str) or len(args['handle'])!=32:raise ValueError('invalid')
        self.cancel_original()
        consent=self.render_allowed()
        if not consent:raise ValueError('unavailable')
        record=self.handles.get(args['handle'])
        if not record or record[-1]<=self.clock():raise ValueError('unavailable')
        sha,anchor,revision,_,expires=record;start=self.clock()
        try:
            return self._render_snapshot(sha,anchor,revision,expires,start,consent)
        except Exception:self.cancel_original();raise

    def _render_snapshot(self,sha,anchor,revision,expires,start,consent):
        with contextlib.ExitStack() as stack,contextlib.closing(connect(self.library.folder,True)) as db:
            row,current=self._raster_current(db,sha,anchor,revision)
            for registered in current:
                if self.render_allowed()!=consent:raise ValueError('unavailable')
                try:
                    lease=None
                    if os.name=='nt':
                        root,parts=_valid_parts(self.library.root,registered)
                        lease=stack.enter_context(_windows_open(root,parts))
                    payload=verified_bytes(self.library.root,registered,sha)
                except (OSError,ValueError):
                    if lease:lease.close()
                    continue
                break
            else:raise ValueError('version')
            if self.render_allowed()!=consent or self.clock()>=expires:raise ValueError('unavailable')
            self._raster_current(db,sha,anchor,revision,registered)
            mime,image=render_pdf_page(payload,row['n']);del payload
            self._raster_current(db,sha,anchor,revision,registered)
            if (self.render_allowed()!=consent or self.clock()>=expires or self.clock()-start>=25 or
                    mime not in ('image/png','image/jpeg') or not 0<len(image)<=MAX_RASTER_BYTES):raise ValueError('unavailable')
            transferId=secrets.token_urlsafe(24);count=(len(image)+CHUNK_BYTES-1)//CHUNK_BYTES
            with self.transfer_lock:
                if self.render_allowed()!=consent:raise ValueError('unavailable')
                self.transfer=dict(transferId=transferId,consent=consent,until=self.clock()+TRANSFER_TTL,sha=sha,
                                   anchor=anchor,revision=revision,registered=registered,image=image,index=0,count=count,lease=lease)
                # Transfer owns the already verified read-only lease now.
                stack.pop_all()
            if self.render_allowed()!=consent:self.cancel_original();raise ValueError('unavailable')
            return dict(transferId=transferId,mime=mime,totalBytes=len(image),sha256=hashlib.sha256(image).hexdigest(),chunkBytes=CHUNK_BYTES,count=count)

    def _original_chunk(self,args):
        if set(args)!={'transferId','index'} or not isinstance(args['transferId'],str) or len(args['transferId'])!=32 or type(args['index']) is not int:raise ValueError('invalid')
        data=self.transfer
        if not data or data['transferId']!=args['transferId']:raise ValueError('unavailable')
        if args['index']!=data['index']:self.cancel_original();raise ValueError('invalid')
        try:
            if self.clock()>=data['until'] or self.render_allowed()!=data['consent']:raise ValueError('unavailable')
            with contextlib.closing(connect(self.library.folder,True)) as db:
                self._raster_current(db,data['sha'],data['anchor'],data['revision'],data['registered'])
                # Windows shares read-only and denies write/delete for the
                # live verified source through the transfer. POSIX cannot
                # guarantee that lease; rehash before completion, which is
                # the only time the client may expose the verified image.
                if data['index']+1==data['count'] and not verify_digest(self.library.root,data['registered'],data['sha'],max_bytes=MAX_ORIGINAL_BYTES,deadline=time.monotonic()+10):raise ValueError('version')
                self._raster_current(db,data['sha'],data['anchor'],data['revision'],data['registered'])
            if self.transfer is not data or self.clock()>=data['until'] or self.render_allowed()!=data['consent']:raise ValueError('unavailable')
            index=data['index'];raw=data['image'][index*CHUNK_BYTES:(index+1)*CHUNK_BYTES];final=index+1==data['count']
            result=dict(transferId=data['transferId'],index=index,base64=base64.b64encode(raw).decode('ascii'),final=final)
            if self.transfer is not data or self.render_allowed()!=data['consent']:raise ValueError('unavailable')
            if final:self.cancel_original()
            else:data['index']+=1
            return result
        except Exception:self.cancel_original();raise

    def _original_cancel(self,args):
        if set(args)!={'transferId'} or not isinstance(args['transferId'],str) or len(args['transferId'])!=32:raise ValueError('invalid')
        data=self.transfer
        if data and data['transferId']==args['transferId']:self.cancel_original()
        return {'cancelled':True}

    FILE_MIMES={'pdf':'application/pdf','epub':'application/epub+zip','docx':'application/vnd.openxmlformats-officedocument.wordprocessingml.document','txt':'text/plain','html':'text/html','htm':'text/html'}

    @staticmethod
    def file_name(registered,format):
        name=Path(registered).name
        unsafe=not name or name[0] in ' .' or name[-1] in ' .' or any(unicodedata.category(c).startswith('C') or c in '<>:"/\\|?*' for c in name)
        if re.fullmatch(r'(?i)(CON|PRN|AUX|NUL|COM[1-9\u00b9\u00b2\u00b3]|LPT[1-9\u00b9\u00b2\u00b3])',name.split('.')[0].strip()):unsafe=True
        if unsafe or len(name.encode('utf8'))>180:return 'document.'+format
        if Path(name).suffix.lower()!='.'+format:raise ValueError('version')
        return name

    @staticmethod
    def file_manifest_hash(m):
        value=['LP-KR-FILE-MANIFEST2']+[m[k] for k in ('transferId','totalBytes','sha256','filename','mime','chunkBytes','count','expiresAt')]
        return hashlib.sha256(json.dumps(value,ensure_ascii=False,separators=(',',':'),allow_nan=False).encode('utf8')).hexdigest()

    def _file_current(self,db,sha,anchor,revision,registered=None):
        row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(sha,anchor,revision)).fetchone()
        if row is None:raise FileEligibilityError('unavailable')
        if row['format'] not in self.FILE_MIMES:raise FileEligibilityError('unsupported')
        rights=db.execute('SELECT rights FROM docs WHERE sha=? AND active=1',(sha,)).fetchone()
        if rights and re.search(r'(?i)online.only|no.downlod|no.download|download.prohibited|no.local.copy|禁止下载|אסור להוריד|только онлайн|скачивание запрещено',rights['rights'] or ''):raise FileEligibilityError('unavailable')
        current=[];over_cap=False
        for path,_,name in self.library.current_files(db,sha):
            if registered is not None and name!=registered:continue
            if path.suffix.lower()!='.'+row['format']:continue
            rec=db.execute("SELECT bytes,modified_ns FROM files WHERE path=? AND active=1 AND sha=? AND status='ready'",(name,sha)).fetchone()
            try:st=path.stat()
            except OSError:continue
            if rec and rec['bytes']==st.st_size and rec['modified_ns']==st.st_mtime_ns:
                if 0<st.st_size<=MAX_ORIGINAL_BYTES:current.append(name)
                elif st.st_size>MAX_ORIGINAL_BYTES:over_cap=True
        if not current:raise FileEligibilityError('size' if over_cap else 'unavailable')
        return row,current

    def cancel_file(self):
        with self.file_transfer_lock:
            data=self.file_transfer;self.file_transfer=None
            if data:data['stream'].close()

    def expire_file(self):
        d=self.file_transfer
        if d and (d['consent']!=self.file_allowed() or d['manifest']['expiresAt']<=time.time() or self.clock()-d['last']>=60):self.cancel_file()

    def _file_check(self,d):
        if self.file_transfer is not d or not d['consent'] or d['consent']!=self.file_allowed() or d['manifest']['expiresAt']<=time.time() or self.clock()-d['last']>=60:raise ValueError('unavailable')
        with contextlib.closing(connect(self.library.folder,True)) as db:self._file_current(db,d['sha'],d['anchor'],d['revision'],d['registered'])
        d['stream'].check()

    def _file_prepare(self,args):
        if set(args)!={'handle'} or not isinstance(args['handle'],str) or len(args['handle'])!=32:raise ValueError('invalid')
        self.cancel_file();consent=self.file_allowed()
        if not consent:raise ValueError('unavailable')
        record=self.handles.get(args['handle'])
        if not record or record[-1]<=self.clock():raise ValueError('unavailable')
        sha,anchor,revision,_,expires=record;stream=None
        try:
            with contextlib.closing(connect(self.library.folder,True)) as db:
                row,current=self._file_current(db,sha,anchor,revision)
                for registered in current:
                    try:stream=VerifiedStream(self.library.root,registered,sha,allowed=lambda:self.file_allowed()==consent and self.clock()<expires)
                    except ValueError:continue
                    break
                else:raise ValueError('version')
                self._file_current(db,sha,anchor,revision,registered)
                name=self.file_name(registered,row['format']);mime=self.FILE_MIMES[row['format']]
            until=min(int(self.session_expires()),int(time.time())+600)
            if self.file_allowed()!=consent or self.clock()>=expires or until<=time.time():raise ValueError('unavailable')
            manifest=dict(transferId=secrets.token_hex(16),totalBytes=stream.size,sha256=sha,filename=name,mime=mime,chunkBytes=FILE_CHUNK,count=(stream.size+FILE_CHUNK-1)//FILE_CHUNK,expiresAt=until)
            with self.file_transfer_lock:
                if self.file_allowed()!=consent:raise ValueError('unavailable')
                self.file_transfer=dict(manifest=manifest,hash=self.file_manifest_hash(manifest),consent=consent,sha=sha,anchor=anchor,revision=revision,registered=registered,stream=stream,last=self.clock(),accepted=False,index=0,pending=None)
            return manifest
        except Exception:
            if stream:stream.close()
            self.cancel_file();raise

    def _file_accept(self,args):
        if set(args)!={'transferId','manifestSha256'} or not isinstance(args['transferId'],str) or not isinstance(args['manifestSha256'],str):raise ValueError('invalid')
        d=self.file_transfer
        if not d or args['transferId']!=d['manifest']['transferId'] or args['manifestSha256']!=d['hash'] or d['accepted']:raise ValueError('invalid')
        try:self._file_check(d)
        except Exception:self.cancel_file();raise
        d['accepted']=True;d['last']=self.clock();return {'transferId':args['transferId']}

    def next_file_batch(self,transferId,firstIndex):
        with self.lock:
            d=self.file_transfer
            if not d or d['manifest']['transferId']!=transferId or not d['accepted'] or d['pending'] is not None or type(firstIndex) is not int or firstIndex!=d['index']:raise ValueError('invalid')
            try:
                self._file_check(d)
                frames=d['stream'].batch(min(FILE_BATCH,d['manifest']['count']-firstIndex),allowed=lambda:self.file_transfer is d and self.file_allowed()==d['consent'] and time.time()<d['manifest']['expiresAt'])
                self._file_check(d);d['pending']=firstIndex+len(frames);d['last']=self.clock();return frames
            except Exception:self.cancel_file();raise

    def validate_file_batch(self,transferId):
        d=self.file_transfer
        if not d or d['manifest']['transferId']!=transferId or d['pending'] is None:raise ValueError('unavailable')
        self._file_check(d)
        return self.file_transfer is d and d['consent']==self.file_allowed()

    def file_acked(self,transferId,nextIndex):
        with self.lock:
            d=self.file_transfer
            if not d or d['manifest']['transferId']!=transferId or type(nextIndex) is not int or d['pending']!=nextIndex:raise ValueError('invalid')
            try:self._file_check(d)
            except Exception:self.cancel_file();raise
            d['index']=nextIndex;d['pending']=None;d['last']=self.clock()
            if nextIndex==d['manifest']['count']:self.cancel_file();return True
            return False

    def _file_cancel(self,args):
        if set(args)!={'transferId'} or not isinstance(args['transferId'],str) or not re.fullmatch(r'[0-9a-f]{32}',args['transferId']):raise ValueError('invalid')
        d=self.file_transfer
        if d and args['transferId']==d['manifest']['transferId']:self.cancel_file()
        return {}

    def cancel_document(self):
        with self.document_lock:
            current=self.document;self.document=None
            if current:current['stream'].close()

    def expire_document(self):
        d=self.document
        if d and (not self.document_allowed() or d['expiresAt']<=time.time() or self.clock()-d['last']>=120):self.cancel_document()

    @staticmethod
    def _document_segments(text):
        # Python Unicode scalar slices never split a JS UTF-16 surrogate pair.
        # 12k code points <=72k escaped bytes, well under 128KiB plaintext.
        return [text[i:i+DOCUMENT_SEGMENT_CHARS] for i in range(0,len(text),DOCUMENT_SEGMENT_CHARS)] or ['']

    @staticmethod
    def _document_text(row):
        raw='' if row['needs_ocr'] else row['body']
        unreadable=not isinstance(raw,str) or '\0' in raw or any(0xd800<=ord(c)<=0xdfff for c in raw)
        text='' if unreadable else raw
        data=text.encode('utf8')
        if len(data)>DOCUMENT_MAX_PAGE:raise ValueError('unavailable')
        return text,unreadable,len(data),hashlib.sha256(data).hexdigest(),len(text.encode('utf-16-le'))//2

    @staticmethod
    def _document_ids(db,sha):
        return [(r['n'],r['pid'],r['anchor']) for r in db.execute('SELECT n,pid,anchor FROM pages WHERE sha=? AND active=1 ORDER BY n',(sha,))]

    def _document_current(self,db,d,full=False):
        if self.document is not d or not self.document_allowed() or d['expiresAt']<=time.time():raise ValueError('unavailable')
        row,paths=self._file_current(db,d['sha'],d['sourceAnchor'],d['sourceRevision'],d['registered'])
        if row['document_id']!=d['documentId'] or row['edition_id']!=d['editionId']:raise ValueError('version')
        if full:
            doc=db.execute('SELECT count FROM docs WHERE sha=? AND active=1',(d['sha'],)).fetchone()
            if not doc or doc['count']!=len(d['ids']) or self._document_ids(db,d['sha'])!=d['ids']:raise ValueError('version')
        d['stream'].check()
        return row

    def _document_info(self,args):
        if set(args)!={'handle'} or not isinstance(args['handle'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}',args['handle']):raise ValueError('invalid')
        self.cancel_document()
        if not self.document_allowed():raise ValueError('unavailable')
        record=self.handles.get(args['handle'])
        if not record or record[-1]<=self.clock():raise ValueError('unavailable')
        sha,anchor,revision,_,expires=record;stream=None;deadline=time.monotonic()+25
        try:
            with contextlib.closing(connect(self.library.folder,True)) as db:
                row,current=self._file_current(db,sha,anchor,revision)
                for registered in current:
                    try:stream=VerifiedStream(self.library.root,registered,sha,allowed=lambda:self.document_allowed() and self.clock()<expires,deadline=deadline)
                    except ValueError:continue
                    break
                else:raise ValueError('version')
                self._file_current(db,sha,anchor,revision,registered)
                doc=db.execute('SELECT count,document_id,edition_id FROM docs WHERE sha=? AND active=1',(sha,)).fetchone()
                if not doc or not 1<=doc['count']<=DOCUMENT_MAX_PAGES:raise ValueError('unavailable')
                ids=[];pages=[];readable=0;total=0;segments_total=0
                # One bounded, ordered active revision snapshot. Never retain
                # body text across requests: only range/hash descriptors.
                for r in db.execute(SELECT+' WHERE p.sha=? AND '+LIVE+' ORDER BY p.n',(sha,)):
                    if not self.document_allowed() or time.monotonic()>=deadline or len(ids)>=DOCUMENT_MAX_PAGES:raise ValueError('unavailable')
                    if r['n']!=len(ids) or not re.fullmatch(r'(?:pdf|txt|html|docx):[1-9]\d{0,8}(?::\d{1,10})?|epub:[1-9]\d{0,8}:[1-9]\d{0,8}(?::\d{1,10})?',r['anchor']):raise ValueError('version')
                    if r['format']=='pdf' and r['anchor']!=f"pdf:{r['n']+1}":raise ValueError('version')
                    text,unreadable,size,digest,length=self._document_text(r);total+=size;segments_total+=max(1,(len(text)+DOCUMENT_SEGMENT_CHARS-1)//DOCUMENT_SEGMENT_CHARS)
                    if total>DOCUMENT_MAX_TEXT:raise ValueError('unavailable')
                    good=not r['needs_ocr'] and not unreadable and bool(text.strip());readable+=int(good)
                    ids.append((r['n'],r['pid'],r['anchor']))
                    pages.append((r['pid'],r['anchor'],r['printed'],bool(r['needs_ocr']),unreadable,digest,length))
                if len(ids)!=doc['count'] or not ids or ids!=self._document_ids(db,sha):raise ValueError('version')
                if row['document_id']!=doc['document_id'] or row['edition_id']!=doc['edition_id']:raise ValueError('version')
                snapshot=document_snapshot_sha256(db,sha,doc['document_id'],doc['edition_id'],len(ids),self.document_allowed,deadline)
            until=min(int(self.session_expires()),int(time.time())+600)
            if until<=time.time() or self.clock()>=expires or not self.document_allowed():raise ValueError('unavailable')
            d=dict(documentHandle=secrets.token_urlsafe(24),sha=sha,sourceAnchor=anchor,sourceRevision=revision,registered=registered,documentId=doc['document_id'],editionId=doc['edition_id'],stream=stream,ids=ids,pages=pages,snapshotSha256=snapshot,segmentsTotal=segments_total,expiresAt=until,last=self.clock())
            with self.document_lock:
                if not self.document_allowed():raise ValueError('unavailable')
                self.document=d
            return dict(documentHandle=d['documentHandle'],sha256=sha,documentId=d['documentId'],editionId=d['editionId'],count=len(ids),sourceVerified=True,firstAnchor=ids[0][2],readableCount=readable,missingCount=len(ids)-readable,snapshotSha256=snapshot,segmentsTotal=segments_total)
        except Exception:
            if stream:stream.close()
            self.cancel_document();raise

    def _document_page(self,args):
        if set(args)!={'documentHandle','index','segment'} or not isinstance(args['documentHandle'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}',args['documentHandle']) or type(args['index']) is not int or type(args['segment']) is not int:raise ValueError('invalid')
        d=self.document
        if not d or args['documentHandle']!=d['documentHandle']:raise ValueError('unavailable')
        index=args['index'];segment=args['segment']
        if not 0<=index<len(d['ids']) or segment<0:raise ValueError('invalid')
        try:
            with contextlib.closing(connect(self.library.folder,True)) as db:
                self._document_current(db,d,full=True)
                pid,anchor,printed,needs,unreadable,digest,length=d['pages'][index]
                row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(d['sha'],anchor,pid)).fetchone()
                if row is None or row['n']!=index or row['printed']!=printed or bool(row['needs_ocr'])!=needs:raise ValueError('version')
                text,bad,_,current_sha,current_length=self._document_text(row)
                if (bad,current_sha,current_length)!=(unreadable,digest,length):raise ValueError('version')
                segments=self._document_segments(text)
                if segment>=len(segments):raise ValueError('invalid')
                # Windows holds original read-only deny-write/delete lease.
                # POSIX cannot deny same-user writes; rehash same descriptor
                # before each completed page (not every piece) to catch tamper.
                if os.name!='nt' and segment==len(segments)-1:d['stream']._digest(self.document_allowed,time.monotonic()+15)
                self._document_current(db,d,full=True)
                result=dict(index=index,n=index,anchor=anchor,revision=pid,sha256=d['sha'],documentId=d['documentId'],editionId=d['editionId'],needsOcr=needs,unreadable=unreadable,historical=False,text=segments[segment],totalLength=length,textSha256=digest,segment=segment,segments=len(segments),prev=d['ids'][index-1][2] if index else None,next=d['ids'][index+1][2] if index+1<len(d['ids']) else None)
                if row['format']=='pdf':
                    result['physical']=index+1
                    if printed is not None and 0<len(str(printed))<=32 and all(c.isalnum() or unicodedata.category(c).startswith('M') or c in ' .-' for c in str(printed)):result['printed']=str(printed)
                if _json_bytes({'ok':True,**result})>MAX_RESPONSE_BYTES:raise ValueError('unavailable')
            if self.document is not d or not self.document_allowed():raise ValueError('unavailable')
            d['last']=self.clock();return result
        except Exception:self.cancel_document();raise

    def validate_document(self,documentHandle):
        d=self.document
        if not d or d['documentHandle']!=documentHandle:raise ValueError('unavailable')
        try:
            with contextlib.closing(connect(self.library.folder,True)) as db:self._document_current(db,d,full=True)
            return self.document is d and self.document_allowed()
        except Exception:self.cancel_document();raise

    def _document_validate(self,args):
        if set(args)!={'documentHandle'} or not isinstance(args['documentHandle'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}',args['documentHandle']):raise ValueError('invalid')
        d=self.document
        if not d or args['documentHandle']!=d['documentHandle']:raise ValueError('unavailable')
        deadline=time.monotonic()+25
        try:
            with contextlib.closing(connect(self.library.folder,True)) as db:
                self._document_current(db,d,full=True)
                actual=document_snapshot_sha256(db,d['sha'],d['documentId'],d['editionId'],len(d['ids']),self.document_allowed,deadline)
                if actual!=d['snapshotSha256']:raise ValueError('version')
                d['stream']._digest(self.document_allowed,deadline)
                self._document_current(db,d,full=True)
                # Re-read fingerprint after source verification, so a text/OCR
                # mutation while original hash was computed cannot pass unnoticed.
                if document_snapshot_sha256(db,d['sha'],d['documentId'],d['editionId'],len(d['ids']),self.document_allowed,deadline)!=actual:raise ValueError('version')
            if self.document is not d or not self.document_allowed():raise ValueError('unavailable')
            d['last']=self.clock()
            return dict(documentHandle=d['documentHandle'],sha256=d['sha'],documentId=d['documentId'],editionId=d['editionId'],count=len(d['ids']),firstAnchor=d['ids'][0][2],sourceVerified=True,snapshotSha256=actual,segmentsTotal=d['segmentsTotal'])
        except Exception:self.cancel_document();raise

    def _document_cancel(self,args):
        if set(args)!={'documentHandle'} or not isinstance(args['documentHandle'],str) or not re.fullmatch(r'[A-Za-z0-9_-]{32}',args['documentHandle']):raise ValueError('invalid')
        d=self.document
        if d and d['documentHandle']==args['documentHandle']:self.cancel_document()
        return {'cancelled':True}

    def dispatch(self,action,args):
        if not isinstance(args,dict):raise ValueError('invalid')
        with self.lock:
            self._check(action)
            if action=='status' and not args:
                result=read_summary(self.library.folder)
                neural=getattr(self.library.engine,'neural',None)
                result['semanticAvailable']=bool(neural and neural.ready)
                result['canRender']=bool(self.render_allowed())
                result['canDownload']=bool(self.file_allowed())
                return result
            if action=='search':return self._search(args)
            if action=='page':return self._page(args)
            if action=='original_start':return self._original_start(args)
            if action=='original_chunk':return self._original_chunk(args)
            if action=='original_cancel':return self._original_cancel(args)
            if action=='file_prepare':return self._file_prepare(args)
            if action=='file_accept':return self._file_accept(args)
            if action=='file_cancel':return self._file_cancel(args)
            if action=='document_info':return self._document_info(args)
            if action=='document_page':return self._document_page(args)
            if action=='document_validate':return self._document_validate(args)
            if action=='document_cancel':return self._document_cancel(args)
            raise ValueError('invalid')
