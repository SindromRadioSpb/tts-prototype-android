"""Authenticated pre-mutation poll throttling, no blind replay (synthetic)."""
import importlib.util,json,sys,tempfile,threading,time,unittest
from pathlib import Path
from unittest.mock import Mock
spec=importlib.util.spec_from_file_location('poll_fixture',Path(__file__).with_name('knowledge-remote-poll-worker.py'))
fixturemod=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixturemod)
from remote_worker import RemoteWorker,RemoteError,PollRate,BASE

SAFE={'ok':False,'error':'KR_RATE','retryAfterMs':1000,'retrySafe':True}

class RateRelay(fixturemod.SyntheticRelay):
    def __init__(self):
        super().__init__(True);self.rate_sent=threading.Event();self.rate_time=0;self.nonces=[];self.next_poll_time=0;self.claim_calls=0
    def transport(self,path,body,headers):
        if path==BASE+'claim-start':self.claim_calls+=1
        if path==BASE+'poll' and self.approved:
            self.nonces.append(headers['X-LP-PC-Nonce'])
            if not self.rate_sent.is_set():
                self.rate_time=time.monotonic();self.rate_sent.set();return 429,json.dumps(SAFE).encode()
            if not self.next_poll_time:self.next_poll_time=time.monotonic()
        return super().transport(path,body,headers)

class RateTests(unittest.TestCase):
    def fixture(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        lib,router,h=fixturemod.fixture(Path(temp.name));self.addCleanup(router.close)
        return lib,router,h
    def test_exact_rate_shape_poll_only_and_no_ambiguous_replay(self):
        lib,_,_=self.fixture();w=RemoteWorker(lib,desktop_unlocked=lambda:True);w.pcId='a'*32
        w.crypto=Mock();w.crypto.call.return_value={'ts':1,'nonce':'x','sig':'y'}
        for body in (SAFE,{**SAFE,'retrySafe':False},{**SAFE,'retryAfterMs':True},{**SAFE,'retryAfterMs':60001},{**SAFE,'retryAfterMs':999},{**SAFE,'extra':1},{'error':'KR_RATE'},None):
            w.transport=Mock(return_value=(429,json.dumps(body).encode()))
            with self.assertRaises(RemoteError) as err:w._post('poll',{})
            self.assertEqual(isinstance(err.exception,PollRate),body is SAFE);self.assertEqual(w.transport.call_count,1)
        for route in ('event','claim-start','claim-approve','restore','revoke'):
            w.transport=Mock(return_value=(429,json.dumps(SAFE).encode()))
            with self.assertRaises(RemoteError) as err:w._post(route,{})
            self.assertNotIsInstance(err.exception,PollRate);self.assertEqual(w.transport.call_count,1)
        w.transport=Mock(side_effect=TimeoutError());
        with self.assertRaises(RemoteError) as err:w._post('poll',{})
        self.assertNotIsInstance(err.exception,PollRate);self.assertEqual(w.transport.call_count,1)
    def test_actual_worker_rate_wait_recovers_same_grant_fresh_proof(self):
        lib,router,_=self.fixture();relay=RateRelay();w=fixturemod.BenchWorker(lib,relay,router,[('status',{})]);self.addCleanup(w.disable)
        w.enable();deadline=time.monotonic()+12
        while not w.snapshot()['claimPending'] and time.monotonic()<deadline:time.sleep(.01)
        w.approve_claim();self.assertTrue(relay.rate_sent.wait(10))
        self.assertEqual(w.snapshot()['state'],'ready');self.assertEqual(w.generation,1);self.assertEqual(w.poll_wait_version,1)
        relay.queue(0);self.assertTrue(w.done.wait(6));self.assertIsNone(w.err)
        self.assertGreaterEqual(relay.next_poll_time-relay.rate_time,.99)
        self.assertGreaterEqual(len(relay.nonces),2);self.assertNotEqual(relay.nonces[0],relay.nonces[1]);self.assertEqual(relay.claim_calls,1)
        self.assertEqual(w.generation,1);self.assertEqual(w.poll_wait_version,1);self.assertEqual(w.snapshot()['state'],'ready')
        w.disable();w.join(8);self.assertFalse(w.thread.is_alive())
    def test_rejected_or_uncertain_encrypted_response_drops_only_affected_session(self):
        lib,_,_=self.fixture()
        for status in (429,0,500,401):
            w=RemoteWorker(lib,desktop_unlocked=lambda:True);w._binding=Mock(return_value=('a','b','c'));w.account,w.profile,w.local_key='a','b','c';w.claimed=True;w.generation=1;w.pcId='a'*32
            phone1,phone2,sid1,sid2,rid='1'*32,'2'*32,'3'*32,'4'*32,'5'*32
            w.phones={phone1,phone2};r1=Mock();r2=Mock();r1.dispatch.return_value={'state':'ready'}
            now=time.monotonic();until=int(time.time())+600
            w.sessions={sid1:{'phoneId':phone1,'generation':1,'until':until,'last':now,'router':r1,'seen':set()},sid2:{'phoneId':phone2,'generation':1,'until':until,'last':now,'router':r2,'seen':set()}}
            w.crypto=Mock()
            def crypto(action,**kwargs):
                if action=='decrypt':return {'data':{'op':'status'}}
                if action=='encrypt':return {'seq':0,'ciphertext':'synthetic'}
                if action=='session-drop':return {}
                self.fail('unexpected crypto action')
            w.crypto.call.side_effect=crypto;w._event=Mock(side_effect=RemoteError(status))
            packet={'pcId':w.pcId,'phoneId':phone1,'sessionId':sid1,'requestId':rid,'seq':0,'ciphertext':'synthetic'}
            if status==401:
                with self.assertRaises(RemoteError):w._request(packet)
            else:w._request(packet)
            self.assertEqual(set(w.sessions),{sid2});self.assertEqual(w.phones,{phone1,phone2});r1.close.assert_called_once();r2.close.assert_not_called()
            self.assertEqual(w._event.call_count,1);self.assertEqual(sum(c.args[0]=='encrypt' for c in w.crypto.call.call_args_list),1)

    def test_control_ack_waits_for_actual_relay_invalidation(self):
        lib,_,_=self.fixture();w=RemoteWorker(lib,desktop_unlocked=lambda:True);w._binding=Mock(return_value=('a','b','c'));w.account,w.profile,w.local_key='a','b','c';w.claimed=True;w.generation=1;w.state='ready';w.pcId='a'*32;w.crypto=Mock()
        phone='1'*32;w.phones={phone};router=Mock();now=time.monotonic();w.sessions={'sid':{'phoneId':phone,'generation':1,'until':int(time.time())+600,'last':now,'router':router}}
        control_sent=threading.Event();control_release=threading.Event();completed=threading.Event();errors=[]
        def post(route,body):
            self.assertEqual(route,'revoke');self.assertEqual(body,{'phoneId':phone});control_sent.set();self.assertTrue(control_release.wait(2));return {'ok':True,'generation':2}
        w._post=post
        def control():
            action,args=w.urgent_commands.get(timeout=2);w._command(action,args)
        w.thread=threading.Thread(target=control,daemon=True);w.thread.start()
        def user():
            try:w.revoke_phone(phone)
            except Exception as e:errors.append(e)
            finally:completed.set()
        caller=threading.Thread(target=user);caller.start();self.assertTrue(control_sent.wait(2));self.assertFalse(completed.is_set());self.assertIn(phone,w.blocked);self.assertNotIn(phone,w.phones);router.cancel_file.assert_called_once();control_release.set();caller.join(3);w.thread.join(3)
        self.assertTrue(completed.is_set());self.assertEqual(errors,[]);self.assertEqual(w.generation,2);self.assertFalse(w.sessions)

    def test_rate_wait_stop_lock_account_and_local_one_phone_revoke(self):
        lib,_,_=self.fixture();desktop=[True];w=RemoteWorker(lib,desktop_unlocked=lambda:desktop[0],transport=lambda *_:self.fail('rate wait sent network'))
        w._binding=Mock(return_value=('a','b','c'));w.account,w.profile,w.local_key='a','b','c';w.claimed=True;w.generation=1;w.state='ready';w.crypto=Mock()
        for reason in ('stop','lock','account','generation'):
            w.stop.clear();desktop[0]=True;w._binding.return_value=('a','b','c');w.generation=1
            def interrupt():
                if reason=='stop':w.stop.set()
                elif reason=='lock':desktop[0]=False
                elif reason=='account':w._binding.return_value=('other','b','c')
                else:w.generation=2
            timer=threading.Timer(.05,interrupt);timer.start();start=time.monotonic();self.assertFalse(w._wait_poll_rate(60000));timer.join();self.assertLess(time.monotonic()-start,.6)
        w.stop.clear();desktop[0]=True;w._binding.return_value=('a','b','c');w.generation=1
        w.phones={'phone1','phone2'};r1=Mock();r2=Mock();r3=Mock()
        now=time.monotonic();until=int(time.time())+600
        w.sessions={'sid1':{'phoneId':'phone1','generation':1,'until':until,'last':now,'router':r1},'sid2':{'phoneId':'phone2','generation':1,'until':until,'last':now,'router':r2},'expired':{'phoneId':'phone2','generation':1,'until':time.time()+.1,'last':now,'router':r3}}
        timer=threading.Timer(.05,lambda:w.revoke_phone('phone1'));timer.start();self.assertTrue(w._wait_poll_rate(1000));timer.join()
        self.assertEqual(set(w.sessions),{'sid2'});r1.close.assert_called_once();r3.close.assert_called_once();r2.close.assert_not_called();self.assertIn('phone1',w.blocked);self.assertEqual(w.phones,{'phone2'});self.assertEqual(w.commands.get_nowait()[0],'revoke-phone')
        self.assertEqual(w.sessions['sid2']['until'],until);self.assertEqual(w.sessions['sid2']['last'],now)

if __name__=='__main__':unittest.main(verbosity=2)
