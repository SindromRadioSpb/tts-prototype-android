"""A ranked passage always points to an active page. No generated book text."""
from concurrent.futures import ThreadPoolExecutor
import json
import math
import os
from pathlib import Path
import queue
import re
import sqlite3
import subprocess
import threading
import time
import unicodedata

from catalog_db import projection, catalog_metadata

HERE=Path(__file__).resolve().parent
COLUMNS="""SELECT p.pid,p.sha,p.n,p.anchor,p.printed,p.body,p.ocr,p.quality, p.original_layer IS NOT NULL AS derived,p.needs_ocr,d.title,d.author,d.format,
 d.document_id,d.edition_id"""
# Starting at the FTS match is important on large catalogues. Otherwise the
# planner can choose pages_ocr and probe FTS separately for every page.
FROM_TERMS=COLUMNS+' FROM terms CROSS JOIN pages p ON p.pid=terms.rowid CROSS JOIN docs d ON d.sha=p.sha'
SELECT=COLUMNS+' FROM pages p JOIN docs d ON d.sha=p.sha'
LIVE=" p.active=1 AND d.active=1 "
def utf16(s):
    return len(s.encode('utf-16-le'))//2

def hit(row, metadata=None):
    result=dict(revision=row['pid'],sha256=row['sha'],title=row['title'],author=row['author'],anchor=row['anchor'],ocr=bool(row['ocr']))
    result['metadata']=dict((metadata or {}).get(row['sha'],{}),format=row['format'])
    if row['format']=='pdf':
        result['physical']=row['n']+1
        if row['printed']:result['printed']=row['printed']
    return result

class Pipe:
    """Serialize requests to a single bounded local inference process."""
    def __init__(self,cmd,timeout=30):
        self.cmd=cmd
        self.lock=threading.Lock()
        self.process=None
        self.ready=False
        self.info={}
        self.timeout=timeout
        self.starting=False
        self.closed=False

    def close(self):
        self.closed=True
        self.ready=False
        if self.process:
            self.process.terminate()
            self.process.wait(timeout=10)
            self.process.stdin.close()
            self.process.stdout.close()

    def start(self):
        if self.starting or self.ready or self.closed:return
        self.starting=True
        def boot():
            try:
                with self.lock:
                    out=queue.Queue()
                    self.out=out
                    proc=subprocess.Popen(self.cmd,creationflags=getattr(subprocess,'CREATE_NO_WINDOW',0),
                       stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,
                       env={**os.environ,'PYTHONUTF8':'1','PYTHONDONTWRITEBYTECODE':'1','HF_HUB_OFFLINE':'1','TRANSFORMERS_OFFLINE':'1'})
                    self.process=proc
                    def listen():
                        try:
                            for line in proc.stdout:out.put(json.loads(line))
                        finally:out.put(None)
                    threading.Thread(target=listen,daemon=True).start()
                    if self.closed:proc.terminate();return
                    self.info=out.get(timeout=150) or {}
                    self.ready=bool(self.info.get('ready')) and not self.closed
            except Exception:
                self.ready=False
                if self.process:self.process.terminate()
            finally:self.starting=False
        threading.Thread(target=boot,daemon=True).start()

    def ask(self,**payload):
        if not self.ready:return {}
        with self.lock:
            try:
                self.process.stdin.write((json.dumps(payload)+'\n').encode());self.process.stdin.flush()
                line=self.out.get(timeout=self.timeout)
                if not line:
                    self.ready=False
                    return {}
                if line.get('error'):return {}
                return line
            except (BrokenPipeError,OSError,queue.Empty,ValueError):
                self.ready=False
                if self.process:self.process.terminate()
                return {}

def lexical_expression(groups):
    # Field names and syntax are fixed. Only dictionary tokens enter the FTS grammar.
    expressions=[]
    for group in groups:
        forms=[]
        for token in group:
            if not re.fullmatch(r'[^\W_]{1,180}',token):continue
            forms.append('"'+token+'"'+('*' if re.fullmatch('[а-я]+',token) else ''))
            if re.fullmatch('[א-ת]{2,}',token):
                # Match the shared lexical matcher's supported compound prefixes too.
                prefixes=set('בהוכלמש') | {w+x+y for w in ('','ו') for x in ('','ש') for y in 'בכלמה'}
                forms.extend('"'+prefix+token+'"' for prefix in sorted(prefixes))
        if forms:expressions.append('('+' OR '.join(dict.fromkeys(forms))+')')
    return ' AND '.join(expressions)

def candidates(db,expr):
    """Stream every FTS candidate; no arbitrary rank shortlist."""
    if not expr:return
    cursor=db.execute(FROM_TERMS+" WHERE terms MATCH ? AND "+LIVE+
                      " AND p.needs_ocr=0 ORDER BY terms.rowid",(expr,))
    while True:
        rows=cursor.fetchmany(32)
        if not rows:return
        yield rows


POINTED=re.compile(r'[א-ת][א-ת\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c5\u05c7]*')
VOWELS=re.compile(r'[\u05b0-\u05bc\u05c1\u05c2\u05c7]')

def pointed_rows(db,query):
    """Find rare readings before generic FTS rank truncates the homograph set.

    Keep the same projection index. Only pages with this spelling are probed,
    then the shared matcher checks exact words, contradictory vowels and spans.
    """
    words=[w for w in POINTED.findall(query) if VOWELS.search(w) and len(projection(w))>=2]
    if not words:return []
    word=max(words,key=lambda w:len(projection(w)))
    normalized=unicodedata.normalize('NFKC',word)
    # A dagesh can precede the vowel in the source glyph order.
    variants=sorted({word,normalized,re.sub(r'([\u05b0-\u05bb\u05c7])\u05bc','\u05bc'+r'\1',normalized)})
    stem=projection(normalized)
    if not re.fullmatch('[א-ת]+',stem):return []
    condition=' OR '.join('instr(p.body,?)>0' for _ in variants)
    deadline=time.monotonic()+9
    db.set_progress_handler(lambda:int(time.monotonic()>deadline),5000)
    found=[]
    try:
        # Exact bare spelling first, then attached prepositions. Keep the
        # short-list if a frequent prefix exhausts the time budget.
        for expr in ('"'+stem+'"',' OR '.join('"'+prefix+stem+'"' for prefix in 'בהוכלמש')):
            for row in db.execute(FROM_TERMS+' WHERE terms MATCH ? AND '+
                                  LIVE+' AND p.needs_ocr=0 AND ('+condition+') LIMIT 96',[expr,*variants]):
                found.append(row)
                if len(found)>=96:return found
            if any(normalized in POINTED.findall(unicodedata.normalize('NFKC',r['body'])) for r in found):
                break
    except sqlite3.OperationalError as error:
        if getattr(error,'sqlite_errorcode',None)!=sqlite3.SQLITE_INTERRUPT:raise
    finally:db.set_progress_handler(None,0)
    return found

def lookup(db,pids):
    if not pids:return {}
    rows=db.execute(SELECT+' WHERE '+LIVE+' AND p.pid IN ('+','.join('?' for _ in pids)+')',tuple(pids))
    return {r['pid']:r for r in rows}

def meta(db,query,field,metadata=None):
    keys=['author','title'] if not field else [field]
    test=projection(query.strip('"«»“”״')).strip()
    marked=VOWELS.search(query)
    for r in db.execute("""SELECT d.title,d.author,d.sha,p.n,p.anchor,p.printed,p.ocr,p.pid,d.format
      FROM docs d CROSS JOIN pages p INDEXED BY pages_n ON d.sha=p.sha AND p.n=0 AND p.active=1 WHERE d.active=1 ORDER BY d.title,p.pid"""):
        extra=(metadata or {}).get(r['sha'],{})
        values=[v for k in keys for v in (r[k] or '',extra.get(k+'_ru',''))]
        if marked and not field and not any(unicodedata.normalize('NFKC',query.strip('"«»“”״')) in
                              unicodedata.normalize('NFKC',v) for v in values):continue
        if not test or any(test in projection(v) for v in values):
            yield r


class Retrieval:
    def __init__(self,folder,model=None,interpreter=None,device='cpu'):
        self.folder=Path(folder)
        self.cache=None
        self.lex=Pipe(['node',str(HERE/'lexical.mjs')],10)
        self.lex.start()
        self.neural=None
        self.pool=ThreadPoolExecutor(max_workers=1)
        if model and interpreter:
            self.neural=Pipe([str(interpreter),'-B','-u',str(HERE/'neural.py'),'serve',
             '--db',str(folder/'index.sqlite'),'--model',str(model),'--device',device,'--threads','3'],25)
            self.neural.start()

    def close(self):
        self.lex.close()
        if self.neural:self.neural.close()
        self.pool.shutdown(wait=False,cancel_futures=True)

    def fingerprint(self):
        # WAL changes invalidate cached rankings; no stale inactive revision can
        # remain after a catalogue refresh, OCR promotion or ordinary indexing.
        def stamp(name):
            try:
                st=(self.folder/name).stat()
                return st.st_mtime_ns,st.st_size
            except OSError:return None
        return tuple(stamp(n) for n in ('index.sqlite','index.sqlite-wal','catalog-state.json','neural.sqlite','neural.sqlite-wal'))

    @staticmethod
    def response(mode,results,offset,limit,scope,lexical_stats=None):
        n=len(results)
        return dict(mode=mode,hits=results[offset:offset+limit],more=offset+limit<n,
                    offset=offset,limit=limit,total=n if scope=='exact' else None,
                    totalExact=scope=='exact',matchedPages=n,
                    matchedDocuments=len({r['sha256'] for r in results}),countScope=scope,
                    **(lexical_stats or {}))

    def query(self,db,req):
        query=req.get('query','')
        if not isinstance(query,str) or len(query)>180:raise ValueError('invalid')
        query=query.strip()
        field=req.get('field','')
        if field not in ('','author','title','text'):raise ValueError('invalid')
        offset=max(0,int(req.get('offset',0)))
        limit=max(1,min(50,int(req.get('limit',25))))
        key=(query,field,req.get('mode',''),bool(self.lex.ready),bool(self.neural and self.neural.ready))
        fingerprint=self.fingerprint()
        if offset and self.cache and self.cache[:2]==(key,fingerprint):
            return self.response(*self.cache[2:4],offset,limit,self.cache[4],self.cache[5])
        # One read transaction keeps the source revision, metadata and result
        # total consistent while a writer may be adding OCR/index revisions.
        own_transaction=not db.in_transaction
        if own_transaction:db.execute('BEGIN')
        try:
            mode,results,scope,lexical_stats=self.search(db,query,field,req)
        finally:
            if own_transaction:db.rollback()
        if self.fingerprint()==fingerprint:self.cache=(key,fingerprint,mode,results,scope,lexical_stats)
        return self.response(mode,results,offset,limit,scope,lexical_stats)

    def search(self,db,query,field,req):
        metadata=catalog_metadata(self.folder,db)
        if not query or field in ('title','author'):
            rows=meta(db,query,field,metadata)
            results=[dict(hit(r,metadata),reason='lexical') for r in rows]
            return 'lexical',results,'exact',dict(lexicalTotal=len(results),lexicalTotalExact=True,lexicalMatchedDocuments=len({r['sha256'] for r in results}))
        plan=self.lex.ask(query=query)
        complete=bool(plan)
        if not plan:
            words=re.findall(r'[^\W_]+',projection(query))
            plan={'groups':[[w] for w in words],'exact':True}
        # A vector always has nearest neighbours, even for a random identifier.
        # Require at least one known term for a one-word question.
        words=re.findall(r'[^\W_]+',projection(query))
        want_vector=not plan['exact'] and req.get('mode') in ('hybrid','semantic') and self.neural and self.neural.ready
        known=want_vector and any(len(g)>1 for g in plan['groups'])
        if want_vector and not known and len(words)>1:
            known=any(db.execute('SELECT 1 FROM terms JOIN pages p ON p.pid=terms.rowid JOIN docs d ON d.sha=p.sha WHERE '+LIVE+' AND terms MATCH ? LIMIT 1',('"'+word+'"',)).fetchone()
                      for word in words[:8] if len(word)>=3)
        if want_vector and not known and len(words)==1:
            known=db.execute('SELECT 1 FROM terms JOIN pages p ON p.pid=terms.rowid JOIN docs d ON d.sha=p.sha WHERE '+LIVE+' AND terms MATCH ? LIMIT 1',('"'+words[0]+'"',)).fetchone() is not None
        use=known and want_vector
        future=self.pool.submit(self.neural.ask,query=query,limit=100,id=1) if use else None
        lexical={}
        by_id={}
        # A bounded deadline avoids freezing the UI on exceptional corpora.
        # Partial results are explicitly not a global total.
        deadline=time.monotonic()+20
        db.set_progress_handler(lambda:int(time.monotonic()>deadline),10000)
        try:
            for rows in candidates(db,lexical_expression(plan['groups'])):
                batch=[{'pid':r['pid'],'text':r['body']} for r in rows]
                response=self.lex.ask(query=query,pages=batch)
                hits=response.get('hits',[])
                if not response:
                    complete=False
                    for item in batch:
                        position=item['text'].casefold().find(query.casefold())
                        if position<0:continue
                        text=item['text']
                        hits.append(dict(pid=item['pid'],start=utf16(text[:position]),end=utf16(text[:position+len(query)]),
                            snippet=text[max(0,position-70):position+len(query)+90],score=10))
                hit_ids={h['pid'] for h in hits}
                for r in rows:
                    if r['pid'] in hit_ids:by_id[r['pid']]={k:r[k] for k in r.keys() if k!='body'}
                for h in hits:lexical[h['pid']]=h
                if time.monotonic()>deadline:
                    complete=False
                    break
        except sqlite3.OperationalError as error:
            if getattr(error,'sqlite_errorcode',None)!=sqlite3.SQLITE_INTERRUPT:raise
            complete=False
        finally:db.set_progress_handler(None,0)
        vector=future.result() if future else {}
        neural_hits=vector.get('hits',[])
        semantic=bool(vector) and req.get('mode')=='semantic'

        lexical_stats=dict(lexicalTotal=len(lexical) if complete else None,lexicalTotalExact=complete,
                           lexicalMatchedDocuments=len({by_id[pid]['sha'] for pid in lexical}))
        if semantic:lexical.clear()
        by_id.update(lookup(db,[h['pid'] for h in neural_hits]))
        scores={}; results={}
        for k,h in enumerate(sorted(lexical.values(),key=lambda h:(-h['score'],h['pid']))):
            if 'pid' not in h:continue
            pid=h['pid']
            r=by_id[pid]
            results[pid]=dict(hit(r,metadata),snippet=h['snippet'],start=h['start'],end=h['end'],reason='lexical')
            scores[pid]=1.3/(12+k)+h['score']*.002
            if h.get('reading'):
                results[pid]['reading']=h['reading']
                if h['reading']=='pointed':scores[pid]+=.30
        if not field and words and not semantic:
            for k,r in enumerate(meta(db,query,'',metadata)):
                pid=r['pid']
                results.setdefault(pid,dict(hit(r,metadata),reason='lexical'))
                scores[pid]=max(scores.get(pid,0),1.3/(12+k)+.018)
        peak=max((h['score'] for h in neural_hits),default=0)
        for k,h in enumerate(neural_hits):
            pid=h['pid']; r=by_id.get(pid)
            if r is None or r['sha']!=h['sha'] or r['needs_ocr']:continue
            if not math.isfinite(h['score']) or h['score']<max(.78,peak-.036):continue
            start,end=h['start'],h['end']
            if not 0<=start<end<=len(r['body']):continue
            if pid in results:
                results[pid]['reason']='hybrid'
            else:
                body=r['body'];snippet=body[start:end]
                results[pid]=dict(hit(r,metadata),reason='vector',start=utf16(body[:start]),end=utf16(body[:end]),
                    snippet=snippet[:290]+('…' if len(snippet)>290 else ''))
            scores[pid]=scores.get(pid,0)+1/(12+k)+.18*max(h['score']-.8,0)
        order=sorted(results,key=lambda pid:(-scores[pid],pid))
        scope='semantic-shortlist' if vector else 'exact' if complete else 'partial'
        return ('semantic' if semantic else 'hybrid' if vector else 'lexical',
                [results[pid] for pid in order],scope,lexical_stats)
