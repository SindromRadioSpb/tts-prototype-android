"""R1 PC read-only dispatcher and explicit worker lifecycle synthetic tests.

Never opens a real library, uses production network, or prints keys/content.
"""
import contextlib
import csv
import hashlib
import json
from pathlib import Path
import os
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest.mock import Mock, patch

ROOT=Path(__file__).resolve().parents[1]
sys.path.insert(0,str(ROOT/'tools/knowledge-local'))
from bridge import Library
from catalog_db import connect,refresh,append_page
from remote_router import RemoteRouter
from remote_worker import RemoteWorker,BASE,strict_json
from remote_vault import RemoteVault

class PcTests(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory();self.addCleanup(temp.cleanup)
        self.root=Path(temp.name).resolve();self.source=self.root/'source';self.source.mkdir()
        self.data=self.root/'index';self.data.mkdir();self.catalog=self.data/'catalog.csv'
        self.file=self.source/'synthetic.txt';self.file.write_bytes(b'synthetic original')
        self.sha=hashlib.sha256(self.file.read_bytes()).hexdigest()
        self.text='Hebrew practice text. ' + 'שלום'
        self.write_catalog()
        with contextlib.closing(connect(self.data)) as db:
            refresh(db,self.data,self.catalog,root=self.source)
            with db:
                st=self.file.stat()
                db.execute("UPDATE files SET active=1,status='ready',bytes=?,modified_ns=?",(st.st_size,st.st_mtime_ns))
                db.execute('UPDATE docs SET active=1,count=2')
                self.pid=append_page(db,self.sha,0,'txt:1',None,self.text,0)
                self.second=append_page(db,self.sha,1,'txt:2',None,'ש'*30000,0)
        with patch('bridge.Retrieval'):
            self.lib=Library(self.data,self.catalog,source_root=self.source)
        self.lib.engine.neural=None
        self.lib.status=Mock(side_effect=AssertionError('Remote status must not start a worker'))
        self.hit=dict(sha256=self.sha,anchor='txt:1',revision=self.pid,title='Synthetic',author='Fixture',snippet=self.text,
                      metadata={'format':'txt','title_ru':'Пробный текст','description_ru':'Учебное описание','source_url':'https://private.invalid','path':str(self.file)})
        self.lib.engine.query.return_value={'hits':[self.hit],'mode':'lexical','more':False}
        self.router=RemoteRouter(self.lib,'session-a')
        self.addCleanup(self.router.close)

    def write_catalog(self,include=True):
        with self.catalog.open('w',encoding='utf8',newline='') as f:
            w=csv.writer(f,delimiter=';')
            w.writerow(['status','id','title','author','local','sha256','year','title_ru','description_ru'])
            if include:w.writerow(['saved','one','Synthetic','Fixture',self.file.name,self.sha,'2025','Пробный текст','Учебное описание'])

    def search(self):return self.router.dispatch('search',{'query':'practice','mode':'lexical','limit':3})

    def test_metadata_opaque_handle_provenance_and_continuation(self):
        self.assertFalse(self.router.dispatch('status',{})['semanticAvailable']);self.lib.status.assert_not_called()
        result=self.search();self.assertEqual(len(result['hits']),1)
        hit=result['hits'][0];self.assertNotIn('sha256',hit);self.assertNotIn('anchor',hit)
        self.assertEqual(hit['metadata']['title_ru'],'Пробный текст')
        self.assertNotIn('source_url',hit['metadata']);self.assertNotIn('path',hit['metadata'])
        with self.assertRaises(ValueError):RemoteRouter(self.lib,'other-session').dispatch('page',{'handle':hit['handle']})
        page=self.router.dispatch('page',{'handle':hit['handle']})
        self.assertEqual(page['text'],self.text);self.assertEqual(page['metadata']['description_ru'],'Учебное описание')
        self.assertEqual(page['lessonSource']['sha256'],self.sha);self.assertEqual(page['lessonSource']['anchor'],'txt:1')
        self.assertNotIn('endAnchor',page['lessonSource']);self.assertFalse(page['canRender'])
        large=self.router.dispatch('page',{'handle':page['next']})
        self.assertNotIn('lessonSource',large);self.assertIsNotNone(large['continuation'])
        tail=self.router.dispatch('page',{'handle':large['continuation']})
        self.assertNotIn('lessonSource',tail);self.assertEqual(len(large['text'])+len(tail['text']),30000)

    def test_invalid_schema_and_rate_limits(self):
        for op,args in [('open',{}),('original',{'handle':'x'}),('page',{'sha256':self.sha,'anchor':'txt:1'}),
                        ('page',{'handle':'a'*32,'path':'outside'}),('search',{'query':'','limit':3}),
                        ('search',{'query':'x','limit':True}),('search',{'query':'x','offset':501}),
                        ('search',{'query':'x','url':'http://example.invalid'}),('status',{'path':'x'})]:
            with self.assertRaises(ValueError):self.router.dispatch(op,args)
        router=RemoteRouter(self.lib,'rate',clock=lambda:10.)
        for _ in range(12):router.dispatch('search',{'query':'x'})
        with self.assertRaisesRegex(ValueError,'rate'):router.dispatch('search',{'query':'x'})
        router.close()
        with self.assertRaises(ValueError):router.dispatch('status',{})

    def test_stale_revision_catalog_and_same_size_hash_tamper(self):
        handle=self.search()['hits'][0]['handle']
        with contextlib.closing(connect(self.data)) as db,db:
            db.execute('UPDATE pages SET active=0 WHERE pid=?',(self.pid,))
            append_page(db,self.sha,0,'txt:1',None,'revised text',0)
        with self.assertRaisesRegex(ValueError,'version'):self.router.dispatch('page',{'handle':handle})
        # Existing second page handle is current until source changes.
        self.hit['anchor']='txt:2';self.hit['revision']=self.second
        handle=self.search()['hits'][0]['handle'];st=self.file.stat()
        self.file.write_bytes(b'x'*st.st_size);os.utime(self.file,ns=(st.st_atime_ns,st.st_mtime_ns))
        with self.assertRaisesRegex(ValueError,'version'):self.router.dispatch('page',{'handle':handle})
        self.write_catalog(False)
        self.assertEqual(self.search()['hits'],[])

    def test_explicit_off_and_claim_approval(self):
        calls=[];claim='a'*32;account=None;pending=threading.Event();approved=threading.Event()
        def transport(path,raw,headers):
            data=strict_json(raw);calls.append(path)
            # Synthetic local injection only; assert proof exists, never log.
            self.assertEqual(set(k for k in headers if k.startswith('X-LP-PC-')),
                             {'X-LP-PC-ID','X-LP-PC-TS','X-LP-PC-Nonce','X-LP-PC-Sig'})
            if path==BASE+'claim-start':
                self.assertIn('claimHash',data);self.assertNotIn('claimSecret',data)
                return 200,json.dumps({'ok':True,'claimId':claim}).encode()
            if path==BASE+'poll':
                events=[]
                if not pending.is_set() and not approved.is_set():
                    pending.set();events=[{'eventId':'b'*32,'kind':'claim','payload':{'claimId':claim,'accountBinding':account}}]
                return 200,json.dumps({'ok':True,'generation':1,'events':events}).encode()
            if path==BASE+'claim-approve':
                approved.set();return 200,json.dumps({'ok':True,'generation':1,'accountBinding':account}).encode()
            if path==BASE+'revoke':return 200,b'{"ok":true,"generation":2}'
            raise AssertionError('unexpected route')
        worker=RemoteWorker(self.lib,transport=transport,desktop_unlocked=lambda:True)
        self.addCleanup(worker.disable);self.assertEqual(worker.snapshot()['state'],'off');self.assertEqual(calls,[])
        with self.assertRaises(ValueError):worker.enable()
        self.assertEqual(calls,[])
        spki=subprocess.check_output(['node','-e',"const c=require('node:crypto');const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});process.stdout.write(k.publicKey.export({format:'der',type:'spki'}).toString('base64url'))"],timeout=5).decode('ascii')
        self.lib.access.authorize('pair',{'owner':'synthetic-owner','code':self.lib.access.code,'publicKey':spki},'')
        account=self.lib.access.account
        worker.enable()
        def wait(fn):
            until=time.monotonic()+12
            while time.monotonic()<until:
                if fn():return
                time.sleep(.05)
            self.fail('worker state timeout')
        wait(lambda:worker.snapshot()['claimPending'])
        self.assertNotIn(BASE+'claim-approve',calls)
        worker.approve_claim();wait(lambda:worker.snapshot()['state']=='ready')
        self.assertTrue(approved.is_set());self.assertIsNone(worker.snapshot()['claimSecret'])
        worker.disable();self.assertEqual(worker.snapshot()['state'],'off');worker.join(12)
        self.assertIn(BASE+'revoke',calls)
        self.assertFalse(worker.thread.is_alive())
        self.assertIsNone(worker.snapshot()['pcId'])

    def test_locked_opt_in_only_existing_approval(self):
        unlocked=[True]
        worker=RemoteWorker(self.lib,desktop_unlocked=lambda:unlocked[0],transport=lambda *_:self.fail('network'))
        # Test the pure control gate without starting a network/crypto process.
        worker._binding=Mock(return_value=('a','b','c'))
        worker.account,worker.profile,worker.local_key='a','b','c';worker.claimed=True
        self.assertTrue(worker._enabled());unlocked[0]=False
        self.assertFalse(worker._enabled())
        worker.allow_locked=True;self.assertTrue(worker._enabled())
        worker.claimed=False;self.assertFalse(worker._enabled())
        worker.claimed=True;worker.claimPending=True
        with self.assertRaises(ValueError):worker.approve_claim()
        worker.pairs['p']={'sas':'0123456789ABCDEF','phoneId':'phone'}
        with self.assertRaises(ValueError):worker.approve_pair('p','0123456789ABCDEF')
        worker.disable();self.assertFalse(worker._enabled())
        with self.assertRaises(ValueError):worker.enable(allow_locked=True)

    def test_live_raster_consent_epoch_revoke_and_default(self):
        unlocked=[True]
        worker=RemoteWorker(self.lib,desktop_unlocked=lambda:unlocked[0],transport=lambda *_:self.fail('network'))
        worker._binding=Mock(return_value=('a','b','c'))
        worker.account,worker.profile,worker.local_key='a','b','c';worker.claimed=True;worker.generation=1;worker.phones={'phone'}
        router=Mock();worker.sessions={'sid':{'phoneId':'phone','router':router}}
        self.assertFalse(worker.snapshot()['allowRender']);self.assertFalse(worker._render_consent('phone',1))
        worker.set_render_allowed(True);token=worker._render_consent('phone',1)
        self.assertTrue(token);self.assertFalse(worker._render_consent('other',1));self.assertFalse(worker._render_consent('phone',2))
        worker.set_render_allowed(False);self.assertFalse(worker._render_consent('phone',1));router.cancel_original.assert_called()
        worker.set_render_allowed(True);self.assertNotEqual(token,worker._render_consent('phone',1))
        unlocked[0]=False;worker.allow_locked=True
        with self.assertRaises(ValueError):worker.set_render_allowed(True)
        self.assertTrue(worker._render_consent('phone',1)) # approved locked access separately opted in
        worker.set_render_allowed(False);self.assertFalse(worker._render_consent('phone',1))
        worker.disable();self.assertFalse(worker.snapshot()['allowRender'])

    @unittest.skipUnless(os.name=='nt','DPAPI CurrentUser is Windows-only; no plaintext fallback')
    def test_real_dpapi_vault_tamper_binding_and_forget(self):
        vault=RemoteVault(self.data,'a'*64,'b'*32,'c'*64)
        key=json.loads(subprocess.check_output(['node','-e',"const c=require('node:crypto');const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=k.publicKey.export({format:'jwk'});process.stdout.write(JSON.stringify({publicKey:{kty:j.kty,crv:j.crv,x:j.x,y:j.y},privateKeyDer:k.privateKey.export({format:'der',type:'pkcs8'}).toString('base64url')}))"],timeout=5).decode('ascii'))
        record=dict(version=1,pcId='d'*32,accountBinding='a'*64,profileId='b'*32,localKeyHash='c'*64,generation=1,pins=[],allowLocked=False,**key)
        self.assertIsNone(vault.load());vault.save(record,new_grant=True);self.assertEqual(vault.load(),record)
        self.assertNotIn(record['privateKeyDer'].encode(),vault.path.read_bytes())
        self.assertFalse(vault.load().get('allowRender',False))
        vault.save(dict(record,allowRender=True));self.assertIs(vault.load()['allowRender'],True)
        with self.assertRaises(ValueError):vault.save(dict(record,allowRender='true'))
        wrong=RemoteVault(self.data,'a'*64,'b'*32,'e'*64)
        with self.assertRaises(ValueError):wrong.load()
        data=bytearray(vault.path.read_bytes());data[len(data)//2]^=1;vault.path.write_bytes(data)
        with self.assertRaises(ValueError):vault.load()
        vault.forget();self.assertIsNone(vault.load())
        with self.assertRaises(ValueError):vault.save(record)
        vault.save(dict(record,allowLocked=True),new_grant=True)
        self.assertTrue(vault.load()['allowLocked']);vault.forget();self.assertFalse(vault.exists())

if __name__=='__main__':unittest.main()
