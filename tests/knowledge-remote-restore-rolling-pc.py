"""Actual Windows DPAPI rolling-relay restoration: synthetic identities only."""
import base64,hashlib,importlib.util,json,os,subprocess,time,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location('pc_fixture',Path(__file__).with_name('knowledge-remote-pc.py'));fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
from remote_worker import RemoteWorker,BASE,strict_json
from remote_vault import RemoteVault

@unittest.skipUnless(os.name=='nt','Actual DPAPI CurrentUser Windows fixture')
class RollingRestore(unittest.TestCase):
    def setup_grant(self):
        case=fixture.PcTests();case.setUp();self.addCleanup(case.doCleanups);lib=case.lib
        keys=json.loads(subprocess.check_output(['node','-e',"const c=require('node:crypto');const make=()=>{const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});const j=k.publicKey.export({format:'jwk'});return {publicKey:{kty:j.kty,crv:j.crv,x:j.x,y:j.y},privateKeyDer:k.privateKey.export({format:'der',type:'pkcs8'}).toString('base64url'),spki:k.publicKey.export({format:'der',type:'spki'}).toString('base64url')}};process.stdout.write(JSON.stringify([make(),make(),make()]))"],timeout=5).decode())
        local,pc,phone=keys;lib.access.authorize('pair',{'owner':'synthetic-roll-owner','code':lib.access.code,'publicKey':local['spki']},'');lib.access.sessions.clear()
        account=lib.access.account;profile=lib.access.profile_id;keyhash=hashlib.sha256(local['spki'].encode()).hexdigest();vault=RemoteVault(case.data,account,profile,keyhash)
        pins=[{'phoneId':'b'*32,'phoneSigningKey':phone['publicKey']}]
        record=dict(version=1,pcId='a'*32,profileId=profile,accountBinding=account,localKeyHash=keyhash,publicKey=pc['publicKey'],privateKeyDer=pc['privateKeyDer'],generation=1,pins=pins,allowLocked=False,allowRender=True)
        vault.save(record,new_grant=True);return lib,vault,pins
    @staticmethod
    def wait(worker,predicate,seconds=20):
        deadline=time.monotonic()+seconds
        while not predicate() and time.monotonic()<deadline:time.sleep(.05)
        if not predicate():raise AssertionError('restore state timeout: '+str(worker.snapshot()['state']))
    def test_two_rolling_relays_and_ambiguous_denial_preserve_sealed_grant(self):
        lib,vault,pins=self.setup_grant();calls=[];challenges=[];nonces=[];attempts=0
        def transport(path,raw,headers):
            nonlocal attempts
            data=strict_json(raw);calls.append(path)
            if path==BASE+'restore-challenge':
                self.assertTrue(vault.exists());challenge=base64.urlsafe_b64encode(bytes([len(challenges)+1])*32).decode().rstrip('=');challenges.append(challenge);nonces.append(headers['X-LP-PC-Nonce']);return 200,json.dumps({'ok':True,'challenge':challenge}).encode()
            if path==BASE+'restore':
                attempts+=1;self.assertTrue(vault.exists());self.assertFalse(vault.revoked.exists());self.assertEqual(data['challenge'],challenges[-1]);nonces.append(headers['X-LP-PC-Nonce'])
                # First relay's volatile challenge lost on rolling switch;
                # second generic gate/proof denial is not revoke evidence.
                if attempts==1:return 503,b'{"ok":false,"error":"KR_RESTORE_RETRY","restartChallenge":true,"retryAfterMs":1000}'
                if attempts==2:return 401,b'{"ok":false,"error":"KR_PROOF"}'
                if attempts==3:return 410,json.dumps({'ok':False,'error':'KR_REVOKED','pcId':data['pcId'],'profileId':data['profileId'],'accountBinding':data['accountBinding'],'generation':2,'nonce':'wrong-nonce'}).encode()
                return 200,json.dumps({'ok':True,'generation':1,'phones':pins,'pollWaitVersion':1}).encode()
            if path==BASE+'poll':return 200,b'{"ok":true,"generation":1,"events":[]}'
            if path==BASE+'suspend':return 200,b'{"ok":true}'
            self.fail('unexpected enrollment/control route')
        w=RemoteWorker(lib,transport=transport,desktop_unlocked=lambda:True);self.addCleanup(w.disable);w.resume_existing()
        self.wait(w,lambda:w.snapshot()['state']=='ready',30)
        self.assertEqual(w.snapshot()['pcId'],'a'*32);self.assertEqual(w.snapshot()['phones'],['b'*32]);self.assertEqual(len(challenges),4);self.assertEqual(len(set(challenges)),4);self.assertEqual(len(set(nonces)),len(nonces));self.assertNotIn(BASE+'claim-start',calls)
        self.assertTrue(vault.exists());self.assertFalse(vault.revoked.exists());w.disable();w.join(8)
    def test_positive_durable_revoke_bound_to_nonce_erases(self):
        lib,vault,pins=self.setup_grant();calls=[]
        def transport(path,raw,headers):
            data=strict_json(raw);calls.append(path)
            if path==BASE+'restore-challenge':return 410,json.dumps({'ok':False,'error':'KR_REVOKED','pcId':data['pcId'],'profileId':data['profileId'],'accountBinding':data['accountBinding'],'generation':2,'nonce':headers['X-LP-PC-Nonce']}).encode()
            if path==BASE+'revoke':return 404,b'{"ok":false}'
            self.fail('unexpected route')
        w=RemoteWorker(lib,transport=transport,desktop_unlocked=lambda:True);self.addCleanup(w.disable);w.resume_existing();self.wait(w,lambda:w.thread is not None and not w.thread.is_alive())
        self.assertFalse(vault.exists());self.assertTrue(vault.revoked.exists());self.assertFalse(w.can_resume_existing());self.assertNotIn(BASE+'claim-start',calls)
        with self.assertRaises(ValueError):w.resume_existing()
    def test_valid_reduced_pins_preserve_pc_identity_not_phone(self):
        lib,vault,pins=self.setup_grant();calls=[]
        def transport(path,raw,headers):
            calls.append(path)
            if path==BASE+'restore-challenge':return 200,json.dumps({'ok':True,'challenge':base64.urlsafe_b64encode(b'x'*32).decode().rstrip('=')}).encode()
            if path==BASE+'restore':return 200,b'{"ok":true,"generation":2,"phones":[]}'
            if path==BASE+'suspend':return 200,b'{"ok":true}'
            self.fail('unexpected route')
        w=RemoteWorker(lib,transport=transport,desktop_unlocked=lambda:True);self.addCleanup(w.disable);w.resume_existing();self.wait(w,lambda:w.thread is not None and not w.thread.is_alive())
        self.assertTrue(vault.exists());saved=vault.load();self.assertEqual(saved['pins'],[]);self.assertEqual(saved['generation'],2);self.assertEqual(saved['pcId'],'a'*32);self.assertFalse(w.can_resume_existing());self.assertFalse(vault.revoked.exists())

if __name__=='__main__':unittest.main(verbosity=2)
