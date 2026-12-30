"""Synthetic PC worker onboarding state, no network/actual credentials."""
import json
from pathlib import Path
import sys
import tempfile
import threading
from types import SimpleNamespace
import unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
from remote_worker import RemoteWorker

class OnboardingWorker(unittest.TestCase):
    def setUp(self):
        self.now=1000.;self.unlocked=True;self.calls=[]
        self.access=SimpleNamespace(lock=threading.RLock(),account="a"*64,profile_id="b"*32,public_key="synthetic-browser-key",
            clock=lambda:self.now,sessions={"fixture":(1200.,)})
        self.library=SimpleNamespace(access=self.access,folder=Path(tempfile.gettempdir()))
        self.worker=RemoteWorker(self.library,transport=lambda *a:self.calls.append(a),desktop_unlocked=lambda:self.unlocked)
        self.worker.account,self.worker.profile,self.worker.local_key=self.worker._binding()
        self.worker.state="claim";self.worker.claim_until=self.now+120
        self.worker.pcId="c"*32;self.worker.claimId="d"*32;self.worker.claimSecret="SYNTHETIC-ONE-TIME-CODE"
        p=patch("remote_worker.time.monotonic",side_effect=lambda:self.now);p.start();self.addCleanup(p.stop)
    def test_snapshot_no_secret_explicit_copy_and_exact_deadline(self):
        snap=self.worker.snapshot()
        self.assertEqual(snap["state"],"claim");self.assertTrue(snap["claimAvailable"])
        self.assertEqual(snap["claimSeconds"],120)
        self.assertNotIn(self.worker.claimSecret,json.dumps(snap))
        code=self.worker.claim_data();self.assertEqual(code["claimSecret"],self.worker.claimSecret);self.assertLessEqual(code["claimMillis"],120000)
        self.now+=119.5;self.assertEqual(self.worker.snapshot()["claimSeconds"],1)
        self.now+=.5;snap=self.worker.snapshot()
        self.assertEqual(snap["state"],"expired");self.assertFalse(snap["claimAvailable"]);self.assertEqual(snap["claimSeconds"],0)
        self.assertIsNone(self.worker.claim_data());self.assertIsNone(self.worker.claimSecret)
        self.assertTrue(self.worker.stop.is_set());self.assertEqual(self.calls,[])
    def test_late_queued_approval_does_not_network(self):
        self.worker.claimPending=True
        self.worker.approve_claim()
        self.assertFalse(self.worker.claimPending)
        action,args=self.worker.commands.get_nowait()
        self.now+=120
        with patch.object(self.worker,"_post",side_effect=AssertionError("expired claim was sent")):
            self.worker._command(action,args)
        self.assertEqual(self.worker.snapshot()["state"],"expired")
        with self.assertRaises(ValueError):self.worker.approve_claim()
    def test_consumed_pending_code_no_longer_copyable_and_approval_single_use(self):
        self.worker.claimPending=True
        self.assertIsNone(self.worker.claim_data())
        self.assertFalse(self.worker.snapshot()["claimCopyAllowed"])
        self.worker.approve_claim()
        self.assertTrue(self.worker.snapshot()["claimApproving"])
        self.assertIsNone(self.worker.claim_data())
        with self.assertRaises(ValueError):self.worker.approve_claim()

    def test_no_approval_without_browser_claim_or_while_locked(self):
        with self.assertRaises(ValueError):self.worker.approve_claim()
        self.worker.claimPending=True;self.unlocked=False
        with self.assertRaises(ValueError):self.worker.approve_claim()
        self.assertTrue(self.worker.commands.empty())
        self.assertEqual(self.calls,[])



class OnboardingClipboard(unittest.TestCase):
    def test_copy_uses_remaining_deadline_not_new_two_minutes_and_preserves_foreign_clipboard(self):
        import launch
        class Root:
            def __init__(self):self.value="USER COPY";self.events=[]
            def clipboard_get(self):return self.value
            def clipboard_clear(self):self.value=""
            def clipboard_append(self,v):self.value+=v
            def after(self,ms,callback):self.events.append((ms,callback))
        root=Root();calls=[]
        code=dict(pcId="a"*32,claimId="b"*32,claimSecret="SYNTHETIC-ONLY",claimMillis=3210)
        remote=SimpleNamespace(claim_data=lambda:code.copy())
        shell=SimpleNamespace(root=root,remote_clipboard=None,active=SimpleNamespace(remote=remote),
            tk=SimpleNamespace(TclError=RuntimeError),remote_refresh=lambda:calls.append("refresh"))
        shell.remote_clean_clipboard=lambda:launch.Window.remote_clean_clipboard(shell)
        launch.Window.remote_copy_data(shell)
        self.assertEqual(root.events[0][0],3210,"clipboard expiry must use remaining claim TTL")
        self.assertEqual(set(json.loads(root.value)),{"pcId","claimId","claimSecret"})
        root.value="USER NEW COPY";root.events[0][1]()
        self.assertEqual(root.value,"USER NEW COPY")
        self.assertIsNone(shell.remote_clipboard)
        remote.claim_data=lambda:None
        launch.Window.remote_copy_data(shell)
        self.assertEqual(root.value,"USER NEW COPY");self.assertEqual(len(root.events),1)





class SearchBounds(unittest.TestCase):
    def setUp(self):
        import csv,contextlib,hashlib
        from bridge import Library
        from catalog_db import connect,refresh,append_page
        from remote_router import RemoteRouter
        tmp=tempfile.TemporaryDirectory(prefix="onboarding-search-fixture-")
        self.addCleanup(tmp.cleanup);root=Path(tmp.name).resolve()
        self.source=root/"source";self.source.mkdir();self.data=root/"index";self.data.mkdir()
        self.file=self.source/"synthetic.txt";self.file.write_bytes(b"synthetic")
        self.sha=hashlib.sha256(self.file.read_bytes()).hexdigest()
        self.catalog=self.data/"catalog.csv"
        with self.catalog.open("w",encoding="utf8",newline="") as f:
            w=csv.writer(f,delimiter=";");w.writerow(["status","id","title","local","sha256"]);w.writerow(["saved","fixture","synthetic","synthetic.txt",self.sha])
        self.ordered=[]
        with contextlib.closing(connect(self.data)) as db:
            refresh(db,self.data,self.catalog,root=self.source)
            with db:
                db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=?",(self.file.stat().st_size,self.file.stat().st_mtime_ns))
                db.execute("UPDATE docs SET active=1,count=565 WHERE sha=?",(self.sha,))
                for i in range(565):append_page(db,self.sha,i,f"txt:{i+1}",None,"synthetic text",0)
                for r in db.execute("SELECT pid,anchor FROM pages ORDER BY n"):
                    self.ordered.append(dict(sha256=self.sha,anchor=r["anchor"],revision=r["pid"],title="🧪"*300,
                        author="🧪"*160,metadata={"format":"txt","title_ru":"🧪"*300,"description_ru":"🧪"*500,"path":"PRIVATE FORBIDDEN"},
                        snippet="🧪"*300,reason="lexical"))
        with patch("bridge.Retrieval"):self.library=Library(self.data,self.catalog,source_root=self.source)
        self.mode="exact"
        def query(db,args):
            self.last_args=args
            at=args.get("offset",0);limit=args.get("limit",25);browse=not args.get("query")
            entries=self.ordered[:1] if browse else self.ordered
            n=len(entries);exact=self.mode=="exact" or browse
            return {"mode":"lexical" if exact else "hybrid","hits":entries[at:at+limit],"offset":at,"limit":limit,
                "more":at+limit<n,"total":n if exact else None,"totalExact":exact,"matchedPages":n,"matchedDocuments":1,
                "countScope":"exact" if exact else "semantic-shortlist","lexicalTotal":n if exact else None,"lexicalTotalExact":exact}
        self.library.engine.query.side_effect=query
        self.router=RemoteRouter(self.library,"onboarding-search")
        self.addCleanup(self.router.close)
    def test_25_50_and_deep_offset_safe_wire_bound(self):
        for limit,at in [(25,0),(50,25),(50,510)]:
            r=self.router.dispatch("search",{"query":"synthetic","limit":limit,"offset":at})
            self.assertEqual(self.last_args["limit"],limit)
            self.assertEqual(len(r["hits"]),limit)
            self.assertLessEqual(len(json.dumps(r,ensure_ascii=False,separators=(",",":")).encode("utf8")),128*1024)
            self.assertEqual(r.get("nextOffset"),at+limit)
            self.assertTrue(r["more"])
            self.assertNotIn("PRIVATE FORBIDDEN",json.dumps(r,ensure_ascii=False))
        with self.assertRaises(ValueError):self.router.dispatch("search",{"query":"synthetic","limit":51})
    def test_exact_indexed_ranked_and_stale_counts_not_misrepresented(self):
        r=self.router.dispatch("search",{"query":"synthetic","limit":25})
        self.assertTrue(r.get("indexCounts"))
        self.assertEqual(r.get("total"),565)
        self.assertTrue(r.get("totalExact"))
        self.mode="ranked"
        r=self.router.dispatch("search",{"query":"synthetic","limit":25})
        self.assertTrue(r.get("indexCounts"))
        self.assertFalse(r.get("totalExact"));self.assertEqual(r.get("countScope"),"semantic-shortlist")
        self.assertIsNone(r.get("total"))
        self.catalog.write_text("status;id;title;local;sha256\n",encoding="utf8")
        r=self.router.dispatch("search",{"query":"synthetic","limit":25})
        self.assertFalse(r.get("indexCounts"));self.assertFalse(r.get("totalExact"));self.assertIsNone(r.get("total"))
        self.assertEqual(r["hits"],[])
    def test_empty_query_document_browse_does_not_imply_all_pages(self):
        r=self.router.dispatch("search",{"query":"","limit":25})
        self.assertEqual(r.get("countUnit"),"documents")
        self.assertEqual(r.get("total"),1)
        self.assertEqual(len(r["hits"]),1)




    def test_navigation_cap_and_invalid_count_not_advertised(self):
        self.library.engine.query.side_effect=lambda db,args:{"mode":"lexical","hits":[],"more":True,"total":2**60,"totalExact":True,"countScope":"exact","matchedPages":-10}
        r=self.router.dispatch("search",{"query":"synthetic","limit":50,"offset":999999})
        self.assertTrue(r["capReached"]);self.assertFalse(r["more"]);self.assertIsNone(r["nextOffset"])
        self.assertFalse(r["totalExact"]);self.assertIsNone(r["total"]);self.assertNotIn("matchedPages",r)
        with self.assertRaises(ValueError):self.router.dispatch("search",{"query":"x","offset":1000001})

if __name__=="__main__":unittest.main(verbosity=2)
