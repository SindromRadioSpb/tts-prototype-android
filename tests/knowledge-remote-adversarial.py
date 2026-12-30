"""Independent adversarial R1 local router fixtures. No real profile or data."""
import contextlib
import csv
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "tools" / "knowledge-local"))
from remote_router import RemoteRouter, MAX_HANDLES
from bridge import Library
from catalog_db import connect, refresh, append_page

class AdversarialRouter(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name).resolve()
        self.source = self.root / "source"
        self.source.mkdir()
        self.data = self.root / "index"
        self.data.mkdir()
        self.catalog = self.data / "catalog.csv"
        self.file = self.source / "synthetic.txt"
        self.file.write_text("SYNTHETIC-FILE-MARKER", encoding="utf-8")
        self.sha = hashlib.sha256(self.file.read_bytes()).hexdigest()
        self.body = "SYNTHETIC-PAGE-MARKER " + "🧪" * 40000
        self.now = 1000.0
        self.set_catalog()
        with contextlib.closing(connect(self.data)) as db:
            refresh(db, self.data, self.catalog, root=self.source)
            with db:
                db.execute("UPDATE files SET status='ready', bytes=?, modified_ns=?",
                           (self.file.stat().st_size, self.file.stat().st_mtime_ns))
                db.execute("UPDATE docs SET active=1,count=1 WHERE sha=?", (self.sha,))
                append_page(db, self.sha, 0, "txt:1", None, self.body, 0)
                self.revision=db.execute("SELECT pid FROM pages WHERE sha=?", (self.sha,)).fetchone()[0]
        with patch("bridge.Retrieval"):
            self.library = Library(self.data, self.catalog, source_root=self.source)
        self.library.engine.query.return_value={"hits":[{
            "sha256":self.sha,"anchor":"txt:1","revision":self.revision,
            "title":"synthetic title","author":"synthetic author","metadata":{"format":"txt","path":"PRIVATE-NEVER"},
            "snippet":"synthetic sample","reason":"lexical","path":"PRIVATE-NEVER","revisions":["PRIVATE-NEVER"]
        }], "more":False}
        self.router = self.fresh()
    def set_catalog(self, include=True):
        with self.catalog.open("w",encoding="utf8",newline="") as f:
            w=csv.writer(f,delimiter=";")
            w.writerow(["status","id","title","local","sha256"])
            if include:w.writerow(["saved","fixture","synthetic","synthetic.txt",self.sha])
    def fresh(self):
        return RemoteRouter(self.library,"synthetic-session",clock=lambda:self.now)
    def handle(self,router=None):
        return (router or self.router).dispatch("search",{"query":"synthetic","mode":"lexical"})["hits"][0]["handle"]
    def test_01_reject_arbitrary_proxy_before_library_access(self):
        actions=[
            ("file",{"path":"C:/outside.pdf"}),("reveal",{}),("scan",{}),("pause",{}),("resume",{}),
            ("russian",{}),("original",{}),("document-info",{"sha256":self.sha}),
            ("sql",{"sql":"SELECT * FROM pages"}),("status",{"folder":"../"}),
            ("page",{"sha256":self.sha,"anchor":"txt:1"}),("page",{"handle":"a"*32,"path":"../outside"}),
            ("search",{"query":"ok","url":"https://example.invalid/"}),
            ("search",{"query":"ok","path":"\\\\example.invalid\\x"}),
            ("search",{"query":"ok","command":"bad"}),
            ("search",{"query":"ok","sql":"bad"})]
        with patch.object(self.library,"operate", wraps=self.library.operate) as op:
            for action,args in actions:
                with self.subTest(action=action,args=args):
                    with self.assertRaises(ValueError): self.router.dispatch(action,args)
            op.assert_not_called()
    def test_02_search_validate_types_lengths(self):
        cases=[{"query":""},{"query":"    "},{"query":"x"*181},{"query":"x\n"},
               {"query":1},{"query":"x","limit":31},{"query":"x","limit":True},
               {"query":"x","offset":501},{"query":"x","offset":-1},
               {"query":"x","mode":"raw"},{"query":"x","field":"xyz"}]
        with patch.object(self.library,"operate", wraps=self.library.operate) as op:
            for args in cases:
                with self.subTest(args=args):
                    with self.assertRaises(ValueError): self.router.dispatch("search",args)
            op.assert_not_called()
    def test_03_status_side_effect_free(self):
        with patch.object(self.library,"status",side_effect=AssertionError("must not start workers")):
            self.assertFalse(self.router.dispatch("status",{})["canRender"])
    def test_04_handles_private_scoped_expiry(self):
        result=self.router.dispatch("search",{"query":"synthetic"})
        encoded=json.dumps(result,ensure_ascii=False)
        for marker in ("PRIVATE-NEVER", self.sha, "txt:1", str(self.root)):
            self.assertNotIn(marker,encoded)
        handle=result["hits"][0]["handle"]
        with self.assertRaises(ValueError):self.fresh().dispatch("page",{"handle":handle})
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":"a"*32})
        self.now+=121
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":handle})
    def test_05_current_catalog_and_integrity(self):
        handle=self.handle()
        self.file.write_text("SYNTHETIC-TAMPERED",encoding="utf8")
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":handle})
        self.assertEqual(self.router.dispatch("search",{"query":"synthetic"})["hits"],[])
    def test_06_remove_catalog_membership(self):
        handle=self.handle()
        self.set_catalog(False)
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":handle})
        self.assertEqual(self.router.dispatch("search",{"query":"synthetic"})["hits"],[])
    def test_07_old_revision_rejected(self):
        handle=self.handle()
        with contextlib.closing(connect(self.data)) as db:
            with db:db.execute("UPDATE pages SET active=0 WHERE pid=?",(self.revision,))
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":handle})
    def test_08_bounded_response_and_no_raw_original(self):
        handle=self.handle()
        p=self.router.dispatch("page",{"handle":handle})
        result=p["text"]
        while p.get("continuation"):
            self.assertLessEqual(len(json.dumps(p,ensure_ascii=False).encode("utf8")),128*1024)
            for flag in ("canRender","canDownload","canReveal"):
                self.assertFalse(p[flag])
            p=self.router.dispatch("page",{"handle":p["continuation"]})
            result+=p["text"]
        self.assertEqual(result,self.body)
    def test_09_close_discards_handles_and_work(self):
        h=self.handle()
        self.router.close()
        self.assertEqual(len(self.router.handles),0)
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":h})
        with self.assertRaises(ValueError):self.router.dispatch("status",{})
    def test_10_handle_capacity_and_rate(self):
        for _ in range(MAX_HANDLES+20):self.router._handle(self.sha,"txt:1",self.revision)
        self.assertLessEqual(len(self.router.handles),MAX_HANDLES)
        for _ in range(30):self.router.dispatch("status",{})
        with self.assertRaises(ValueError):self.router.dispatch("status",{})
        self.now+=61
        self.router.dispatch("status",{})
    def test_11_same_size_same_mtime_tamper_page(self):
        handle=self.handle()
        st=self.file.stat()
        self.file.write_bytes(b"X"*st.st_size)
        os.utime(self.file,ns=(st.st_atime_ns,st.st_mtime_ns))
        with self.assertRaises(ValueError):self.router.dispatch("page",{"handle":handle})



@unittest.skipUnless(os.name=="nt","Windows CurrentUser DPAPI fixture only; no plaintext fallback")
class AdversarialVault(unittest.TestCase):
    def setUp(self):
        from remote_vault import RemoteVault
        import subprocess
        temp=tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder=Path(temp.name)
        self.account="a"*64;self.profile="b"*32;self.local="c"*64
        self.vault=RemoteVault(self.folder,self.account,self.profile,self.local)
        # Disposable generated P-256 key; never touches actual user identity.
        snippet="""const c=require('node:crypto');const k=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),p=c.generateKeyPairSync('ec',{namedCurve:'prime256v1'});console.log(JSON.stringify({publicKey:k.publicKey.export({format:'jwk'}),privateKeyDer:k.privateKey.export({format:'der',type:'pkcs8'}).toString('base64url'),phoneSigningKey:p.publicKey.export({format:'jwk'})}));"""
        keys=json.loads(subprocess.check_output(["node","-e",snippet],text=True))
        self.record={"version":1,"pcId":"d"*32,"profileId":self.profile,"accountBinding":self.account,"localKeyHash":self.local,
            "publicKey":keys["publicKey"],"privateKeyDer":keys["privateKeyDer"],"generation":1,"allowLocked":False,
            "pins":[{"phoneId":"e"*32,"phoneSigningKey":keys["phoneSigningKey"]}]}
    def test_12_windows_seal_roundtrip_no_plain_keys_and_wrong_binding(self):
        from remote_vault import RemoteVault
        self.assertIsNone(self.vault.load())
        self.vault.save(self.record,new_grant=True)
        self.assertTrue(self.vault.exists())
        self.assertEqual(self.vault.load(),self.record)
        blob=self.vault.path.read_bytes()
        for marker in (self.record["privateKeyDer"],self.account,self.profile,self.local,self.record["publicKey"]["x"]):
            self.assertNotIn(marker.encode("ascii"),blob)
        for a,p,k in (("f"*64,self.profile,self.local),(self.account,"f"*32,self.local),(self.account,self.profile,"f"*64)):
            with self.assertRaises(ValueError):RemoteVault(self.folder,a,p,k).load()
    def test_13_tamper_ciphertext_and_reject_secret_session_fields(self):
        self.vault.save(self.record,new_grant=True)
        blob=bytearray(self.vault.path.read_bytes());blob[len(blob)//2]^=1
        self.vault.path.write_bytes(blob)
        with self.assertRaises(ValueError):self.vault.load()
        with self.assertRaises(ValueError):self.vault.save({**self.record,"sessionKey":"SYNTHETIC-MUST-NOT-PERSIST"})
        with self.assertRaises(ValueError):self.vault.save({**self.record,"pins":self.record["pins"]*2})
        with self.assertRaises(ValueError):self.vault.save({**self.record,"generation":True})
    def test_14_tombstone_wins_copied_old_blob(self):
        self.vault.save(self.record,new_grant=True)
        old=self.vault.path.read_bytes()
        self.vault.forget()
        self.assertFalse(self.vault.exists());self.assertIsNone(self.vault.load())
        self.vault.path.write_bytes(old) # simulate offline backup rollback
        self.assertFalse(self.vault.exists());self.assertIsNone(self.vault.load())
        with self.assertRaises(ValueError):self.vault.save(self.record)
        self.vault.save(self.record,new_grant=True)
        self.assertEqual(self.vault.load(),self.record)





class AdversarialPersistentCrypto(unittest.TestCase):
    def process(self):
        from remote_worker import CryptoProcess
        p=CryptoProcess();self.addCleanup(p.close);return p
    def test_15_ephemeral_default_no_export_and_explicit_static_restore(self):
        p=self.process()
        ephemeral=p.call("init",profileId="a"*32,accountBinding="b"*64)
        self.assertNotIn("privateKeyDer",ephemeral)
        remembered=self.process().call("init",profileId="a"*32,accountBinding="b"*64,remember=True)
        self.assertIsInstance(remembered["privateKeyDer"],str)
        identity={k:remembered[k] for k in ("pcId","profileId","accountBinding","publicKey","privateKeyDer")}
        identity["pins"]=[]
        restored=self.process().call("restore",**identity)
        self.assertEqual(restored["publicKey"],identity["publicKey"])
        self.assertNotIn("privateKeyDer",restored)
        self.assertNotIn("claimSecret",restored)
        with self.assertRaises(ValueError):self.process().call("restore",**{**identity,"publicKey":ephemeral["publicKey"]})
        with self.assertRaises(ValueError):self.process().call("restore",**{**identity,"privateKeyDer":"A"*80})
    def test_16_restore_pin_intersection_only_never_adopt_server_key(self):
        old=self.process().call("init",profileId="a"*32,accountBinding="b"*64,remember=True)
        pk=[self.process().call("init",profileId="a"*32,accountBinding="b"*64)["publicKey"] for _ in range(4)]
        p=self.process()
        identity={k:old[k] for k in ("pcId","profileId","accountBinding","publicKey","privateKeyDer")}
        pins=[{"phoneId":str(i)*32,"phoneSigningKey":pk[i-1]} for i in (1,2,3)]
        p.call("restore",**identity,pins=pins)
        result=p.call("prune-pins",phones=[pins[0],{"phoneId":pins[1]["phoneId"],"phoneSigningKey":pk[3]},
                                         {"phoneId":"4"*32,"phoneSigningKey":pk[3]}])
        self.assertEqual(result["phones"],[pins[0]])
        self.assertEqual(set(result["revoke"]),{"2"*32,"4"*32})
        self.assertEqual(p.call("export-pins")["phones"],[pins[0]])





class AdversarialWorkerPolicy(unittest.TestCase):
    def setUp(self):
        import threading
        from types import SimpleNamespace
        from remote_worker import RemoteWorker
        self.screen=True
        self.transport_calls=[]
        self.vault_calls=[]
        self.access=SimpleNamespace(lock=threading.RLock(),account="a"*64,profile_id="b"*32,
            public_key="synthetic-local-browser-key",clock=lambda:1000,sessions={"fixture":(1100,)})
        self.library=SimpleNamespace(access=self.access,folder=Path(tempfile.gettempdir()))
        self.worker=RemoteWorker(self.library,transport=lambda *a:self.transport_calls.append(a),
            desktop_unlocked=lambda:self.screen,vault_factory=lambda *args:self.vault_calls.append(args))
    def test_17_non_opt_in_no_vault_network_or_unlocked_bypass(self):
        self.assertEqual(self.worker.state,"off")
        self.assertEqual(self.transport_calls,[])
        self.assertEqual(self.vault_calls,[])
        self.screen=False
        with self.assertRaises(ValueError):self.worker.enable(remember=True,allow_locked=True)
        self.assertEqual(self.transport_calls,[])
        self.assertEqual(self.vault_calls,[])
        self.screen=True
        self.access.sessions={}
        with self.assertRaises(ValueError):self.worker.enable()
        self.assertEqual(self.transport_calls,[])
        self.assertEqual(self.vault_calls,[])
    def test_18_explicit_lock_opt_in_only_existing_claim_no_pair_approval(self):
        self.worker.account,self.worker.profile,self.worker.local_key=self.worker._binding()
        self.worker.claimed=True
        self.screen=False
        self.assertFalse(self.worker._enabled())
        self.worker.allow_locked=True
        self.assertTrue(self.worker._enabled())
        self.worker.claimPending=True
        self.worker.pairs={"a"*32:{"sas":"A"*16,"local":False,"phoneId":"c"*32}}
        with self.assertRaises(ValueError):self.worker.approve_claim()
        with self.assertRaises(ValueError):self.worker.approve_pair("a"*32,"A"*16)
        self.worker.claimed=False
        self.assertFalse(self.worker._enabled())
        self.worker.claimed=True
        self.access.account="d"*64
        self.assertFalse(self.worker._enabled())
        self.access.account="a"*64
        self.worker.disable()
        self.assertFalse(self.worker._enabled())

if __name__=="__main__":unittest.main(verbosity=2)
