"""Read-only R1 dispatcher; input is authenticated/decrypted by remote_worker.

No general operation proxy, browser locator, path, raw file, OCR job or SQL.
All handles are ephemeral, per-session, current active indexed page capabilities.
"""
import contextlib
import json
import secrets
import threading
import time
from collections import OrderedDict, deque

from catalog_db import connect, catalog_metadata, _metadata_value
from remote_source import verify_digest
from retrieval import SELECT, LIVE

HANDLE_TTL=120
MAX_HANDLES=256
PAGE_CHARS=24000  # at most 96KB UTF-8, JSON escaping separately bounded
MAX_RESPONSE_BYTES=128*1024


def read_summary(folder):
    # Never call Library.status(), which starts workers.
    path=folder/'text-status.json'
    try:
        with path.open('r',encoding='utf8') as f:
            summary=json.loads(f.read(65536))
        if not isinstance(summary,dict):summary={}
    except (OSError,ValueError):summary={}
    state=summary.get('state')
    if state not in ('running','ready','idle','paused','error','stopped'):state='unavailable'
    data={'state':state,'canRender':False,'canDownload':False,'canReveal':False}
    for field in ('pages','documents','ocrPending'):
        value=summary.get(field)
        if type(value) is int and 0<=value<=10**9:data[field]=value
    return data


def string(value,max_chars):
    if not isinstance(value,str):return ''
    return _metadata_value(value,max_chars)


def bounded_int(value,lo,hi):
    if type(value) is not int or not lo<=value<=hi:raise ValueError('invalid')
    return value


class RemoteRouter:
    def __init__(self,library,session_id,clock=time.monotonic):
        if not isinstance(session_id,str) or not session_id:raise ValueError('invalid')
        self.library=library
        self.session_id=session_id
        self.clock=clock
        self.handles=OrderedDict()
        self.rate={name:deque() for name in ('status','search','page')}
        self.lock=threading.RLock()
        self.closed=False

    def close(self):
        with self.lock:
            self.closed=True
            self.handles.clear()
            self.rate.clear()

    def _check(self,action):
        if self.closed:raise ValueError('unavailable')
        now=self.clock()
        if action not in self.rate:raise ValueError('invalid')
        rate=self.rate[action]
        while rate and now-rate[0]>=60:rate.popleft()
        if len(rate)>={'status':30,'search':12,'page':30}[action]:raise ValueError('rate')
        rate.append(now)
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

    def _search(self,args):
        if not set(args)<={'query','field','mode','offset','limit'}:raise ValueError('invalid')
        q=args.get('query')
        if not isinstance(q,str) or not 1<=len(q.strip())<=180 or len(q)>180:raise ValueError('invalid')
        if any(ord(c)<32 for c in q):raise ValueError('invalid')
        field=args.get('field',''); mode=args.get('mode','lexical')
        if field not in ('','all','author','title','text') or mode not in ('lexical','hybrid','semantic'):raise ValueError('invalid')
        # R1 lexical first: no remote-triggered model startup. Existing loaded
        # search engines may serve semantic only when explicitly requested.
        if mode!='lexical' and not bool(self.library.engine.neural and self.library.engine.neural.ready):raise ValueError('unavailable')
        offset=bounded_int(args.get('offset',0),0,500)
        limit=bounded_int(args.get('limit',20),1,30)
        result=self.library.operate('search',{'query':q.strip(),'field':'' if field=='all' else field,'mode':mode,'offset':offset,'limit':limit})
        hits=[]; checked={}
        with contextlib.closing(connect(self.library.folder,True)) as db:
            for source in result.get('hits',[])[:limit]:
                sha=source.get('sha256');anchor=source.get('anchor');revision=source.get('revision')
                if not isinstance(sha,str) or not isinstance(anchor,str) or type(revision) is not int:continue
                row=db.execute(SELECT+' WHERE p.sha=? AND p.anchor=? AND p.pid=? AND '+LIVE,(sha,anchor,revision)).fetchone()
                if row is None:continue
                if sha not in checked:
                    try:checked[sha]=self._current(db,sha)
                    except (ValueError,OSError):checked[sha]=False
                if not checked[sha]:continue
                hit=self._display(source)
                hit['handle']=self._handle(sha,anchor,revision)
                if isinstance(source.get('snippet'),str):hit['snippet']=string(source['snippet'],300)
                if source.get('reason') in ('lexical','vector','hybrid'):hit['reason']=source['reason']
                if source.get('reading') in ('pointed','unpointed'):hit['reading']=source['reading']
                # Bound each hit independently so a 30-hit response is bounded.
                while len(json.dumps(hit,ensure_ascii=False).encode('utf8'))>3500:
                    meta=hit['metadata']
                    longest=max(meta,key=lambda k:len(meta[k]))
                    if longest=='format' or len(meta[longest])<20:break
                    meta[longest]=meta[longest][:len(meta[longest])//2]
                hits.append(hit)
        # Internal counts may include items removed since indexing. Do not
        # disclose counts for stale/unauthorised catalog rows as exact totals.
        return {'mode':mode,'hits':hits,'more':bool(result.get('more')) and offset+limit<=500,'offset':offset,'limit':limit,'totalExact':False}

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
            data.update(handle=handle,text=text[start:end],needsOcr=bool(row['needs_ocr']),
                        prev=neighbor(-1),next=neighbor(1),continuation=self._handle(sha,anchor,revision,end) if end<len(text) else None,
                        canRender=False,canDownload=False,canReveal=False,canReadRussian=False)
            # Provenance is encrypted with the page, used only by an explicit
            # browser consent dialog. No lesson creation operation on the PC.
            if start==0 and end==len(text) and text and not row['needs_ocr']:
                source=dict(documentId=row['document_id'],editionId=row['edition_id'],sha256=sha,anchor=anchor)
                for field in ('physical','printed'):
                    if field in data:source[field]=data[field]
                data['lessonSource']=source
            return data

    def dispatch(self,action,args):
        if not isinstance(args,dict):raise ValueError('invalid')
        with self.lock:
            self._check(action)
            if action=='status' and not args:
                result=read_summary(self.library.folder)
                neural=getattr(self.library.engine,'neural',None)
                result['semanticAvailable']=bool(neural and neural.ready)
                return result
            if action=='search':return self._search(args)
            if action=='page':return self._page(args)
            raise ValueError('invalid')
