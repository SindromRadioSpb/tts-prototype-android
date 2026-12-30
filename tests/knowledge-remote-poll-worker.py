"""Real PC worker loop scheduling benchmark; synthetic relay/files only.

Actual signed PoP process and local PDF page/raster work, simulated 30ms RTT.
The synthetic relay doesn't implement phone AEAD; encrypted browser/TLS E2E is
covered separately. No operator data, no external network.
"""
import contextlib,csv,hashlib,json,statistics,sys,tempfile,threading,time,unittest
from collections import deque
from pathlib import Path
from unittest.mock import Mock
import fitz
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/'tools/knowledge-local'))
from bridge import Library
from catalog_db import connect,refresh,append_page
from remote_router import RemoteRouter
from remote_worker import RemoteWorker,RemoteError,BASE,strict_json,POLL_WAIT_MS,ACTIVE_FILE_WAIT_MS

_fixture_lock=threading.Lock()

class SyntheticRelay:
    def __init__(self,wait):
        self.wait=wait;self.cv=threading.Condition();self.pending=deque();self.claim_sent=False;self.approved=False;self.counts={'poll':0,'wait':0,'event':0};self.posted={};self.condition=threading.Event();self.rtt=.030
    def queue(self,index):
        with self.cv:self.posted[index]=time.perf_counter();self.pending.append({'eventId':f'{index:032x}','kind':'bench','payload':{'index':index}});self.cv.notify_all()
    def transport(self,path,body,headers):
        # Same interface as fixed-origin production transport; no socket.
        assert all(k in headers for k in ('X-LP-PC-ID','X-LP-PC-TS','X-LP-PC-Nonce','X-LP-PC-Sig'))
        time.sleep(self.rtt/2);data=strict_json(body);route=path[len(BASE):]
        if route=='claim-start':value={'ok':True,'claimId':'b'*32}
        elif route=='claim-approve':
            self.approved=True;value={'ok':True,'accountBinding':'a'*64,'generation':1}
            if self.wait:value['pollWaitVersion']=1
        elif route=='poll':
            self.counts['poll']+=1
            if data:
                assert self.wait and self.approved and data=={'waitVersion':1,'waitMs':POLL_WAIT_MS};self.counts['wait']+=1
            if not self.claim_sent:
                events=[{'eventId':'c'*32,'kind':'claim','payload':{'claimId':'b'*32,'accountBinding':'a'*64}}];self.claim_sent=True
            else:
                with self.cv:
                    if data and not self.pending:self.cv.wait_for(lambda:bool(self.pending),data['waitMs']/1000)
                    events=[self.pending.popleft()] if self.pending else []
            value={'ok':True,'generation':1,'events':events}
        elif route=='event':self.counts['event']+=1;value={'ok':True}
        elif route=='revoke':value={'ok':True,'generation':2}
        else:raise AssertionError('unexpected route')
        time.sleep(self.rtt/2);return 200,json.dumps(value).encode()

class BenchWorker(RemoteWorker):
    def __init__(self,library,relay,router,ops):
        super().__init__(library,transport=relay.transport,desktop_unlocked=lambda:True)
        self._binding=Mock(return_value=('a'*64,'d'*32,'synthetic-public-key'))
        self.relay=relay;self.router=router;self.ops=ops;self.done=threading.Event();self.latencies=[];self.local=[];self.err=None;self.raster=None
    def _consume(self,event):
        if event['kind']!='bench':return super()._consume(event)
        i=event['payload']['index'];op,args=self.ops[i];args=dict(args)
        try:
            self._limit(op)
            if op=='original_chunk':args['transferId']=self.raster['transferId']
            started=time.perf_counter();result=self.router.dispatch(op,args);self.local.append((time.perf_counter()-started)*1000)
            if op=='original_start':self.raster=result;assert result['count']==1
            # Real PC PoP signing and relay request RTT. Never print/send source
            # text or raster in the synthetic event; E2E separately covers AES.
            self._post('event',{'fixtureIndex':i})
            self.latencies.append((time.perf_counter()-self.relay.posted[i])*1000)
        except Exception as e:self.err=e
        finally:self.done.set()

def fixture(base):
    root=base/'src';root.mkdir();data=base/'index';data.mkdir();catalog=data/'catalog.csv';file=root/'fixture.pdf'
    d=fitz.open();p=d.new_page(width=180,height=200);p.insert_text((25,40),'Synthetic page');d.save(file);d.close()
    sha=hashlib.sha256(file.read_bytes()).hexdigest()
    with catalog.open('w',encoding='utf8',newline='') as f:
        w=csv.writer(f,delimiter=';');w.writerow(['status','id','title','local','sha256']);w.writerow(['saved','synthetic','Fixture',file.name,sha])
    with contextlib.closing(connect(data)) as db:
        refresh(db,data,catalog,root=root)
        with db:
            st=file.stat();db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=?",(st.st_size,st.st_mtime_ns));db.execute('UPDATE docs SET active=1,count=1');pid=append_page(db,sha,0,'pdf:1',None,'Synthetic text',0)
    from unittest.mock import patch
    with _fixture_lock,patch('bridge.Retrieval'):lib=Library(data,catalog,source_root=root)
    lib.engine.neural=None;lib.engine.query.return_value={'hits':[dict(sha256=sha,anchor='pdf:1',revision=pid,title='Fixture',author='',metadata={'format':'pdf'},snippet='Synthetic')],'more':False}
    router=RemoteRouter(lib,'fixture-session',render_allowed=lambda:True)
    handle=router.dispatch('search',{'query':'synthetic'})['hits'][0]['handle']
    return lib,router,handle

def percentile(values,p):return sorted(values)[min(len(values)-1,max(0,int(len(values)*p+.999)-1))]

def run_variant(wait,results):
    with tempfile.TemporaryDirectory() as temp:
        lib,router,h=fixture(Path(temp));ops=[('page',{'handle':h})]*25+[pair for _ in range(6) for pair in [('original_start',{'handle':h}),('original_chunk',{'index':0})]]+[('status',{})]*13
        assert len(ops)==50
        relay=SyntheticRelay(wait);worker=BenchWorker(lib,relay,router,ops)
        try:
            worker.enable();deadline=time.monotonic()+12
            while not worker.snapshot()['claimPending'] and time.monotonic()<deadline:time.sleep(.01)
            worker.approve_claim()
            while worker.snapshot()['state']!='ready' and time.monotonic()<deadline:time.sleep(.01)
            assert worker.snapshot()['state']=='ready';assert worker.poll_wait_version==(1 if wait else 0)
            start=time.perf_counter()
            for i in range(len(ops)):
                worker.done.clear();relay.queue(i)
                assert worker.done.wait(5),'bench event timeout'
                if worker.err:raise worker.err
            elapsed=time.perf_counter()-start;stop=time.perf_counter();worker.disable();worker.join(8);stopped=(time.perf_counter()-stop)*1000
            assert not worker.thread.is_alive();assert relay.counts['event']==50
            results[wait]={'requests':len(ops),'seconds':round(elapsed,3),'p50_ms':round(statistics.median(worker.latencies),2),'p95_ms':round(percentile(worker.latencies,.95),2),'local_p50_ms':round(statistics.median(worker.local),2),'polls':relay.counts['poll'],'wake_polls':relay.counts['wait'],'stop_ms':round(stopped,2)}
            print(json.dumps({'variant':'wake' if wait else 'legacy',**results[wait]}),flush=True)
        finally:worker.disable();worker.join(8);router.close()

class PollTests(unittest.TestCase):
    def test_worker_gate_after_wait_and_no_auth_fallback(self):
        with tempfile.TemporaryDirectory() as temp:
            lib,router,_=fixture(Path(temp));desktop=[True];w=RemoteWorker(lib,desktop_unlocked=lambda:desktop[0]);w._binding=Mock(return_value=('a','b','c'));w.account,w.profile,w.local_key='a','b','c';w.claimed=True;w.poll_wait_version=1;w.generation=1;w._consume=Mock()
            for reason in ('stop','lock','account'):
                w.stop.clear();desktop[0]=True;w._binding.return_value=('a','b','c')
                def reply(route,args):
                    self.assertEqual(args,{'waitVersion':1,'waitMs':POLL_WAIT_MS})
                    if reason=='stop':w.stop.set()
                    elif reason=='lock':desktop[0]=False
                    else:w._binding.return_value=('other','b','c')
                    return {'ok':True,'generation':2,'events':[{'eventId':'x','kind':'request','payload':{}}]}
                w._post=reply;w._poll();self.assertEqual(w.generation,1);w._consume.assert_not_called()
            w.stop.clear();desktop[0]=True;w._binding.return_value=('a','b','c');w._post=Mock(side_effect=RemoteError(404))
            with self.assertRaises(RemoteError):w._poll()
            w._post.assert_called_once_with('poll',{'waitVersion':1,'waitMs':POLL_WAIT_MS})
            w._post=Mock(return_value={'ok':True,'generation':1,'events':[]})
            w.file_active={'ready':True,'pending':None};w._poll();w._post.assert_called_once_with('poll',{})
            w._post.reset_mock();w.file_active['pending']=1;w._poll();w._post.assert_called_once_with('poll',{'waitVersion':1,'waitMs':POLL_WAIT_MS})
            w._post.reset_mock();w.file_active['opened']=True;w._poll();w._post.assert_called_once_with('poll',{'waitVersion':1,'waitMs':ACTIVE_FILE_WAIT_MS});router.close()
    def test_50_same_operations_legacy_vs_wake(self):
        results={};errors=[]
        def run(wait):
            try:run_variant(wait,results)
            except BaseException as e:errors.append(e)
        threads=[threading.Thread(target=run,args=(v,),daemon=True) for v in (False,True)]
        for t in threads:t.start()
        for t in threads:t.join(90)
        if errors:raise errors[0]
        self.assertTrue(all(not t.is_alive() for t in threads));self.assertEqual(set(results),{False,True})
        print(json.dumps({'legacy':results[False],'wake':results[True]},indent=2))
        self.assertEqual(results[False]['requests'],results[True]['requests']);self.assertEqual(results[False]['wake_polls'],0);self.assertGreater(results[True]['wake_polls'],0)
        self.assertLess(results[True]['p95_ms'],results[False]['p95_ms']*.7)

if __name__=='__main__':unittest.main(verbosity=2)
