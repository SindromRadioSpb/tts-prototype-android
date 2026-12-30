"""Independent R2 PC source lease fixture: only generated TXT files."""
import contextlib,csv,hashlib,json,os
from pathlib import Path
import sys,tempfile,time,unittest
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
from bridge import Library
from catalog_db import connect,refresh,append_page
from remote_router import RemoteRouter

CHUNK=256*1024
CAP=64*1024*1024
def manifest_hash(m):
    keys=("transferId","totalBytes","sha256","filename","mime","chunkBytes","count","expiresAt")
    return hashlib.sha256(json.dumps(["LP-KR-FILE-MANIFEST2",*[m[k] for k in keys]],ensure_ascii=False,separators=(",",":")).encode("utf8")).hexdigest()

class WholeFileAdversarial(unittest.TestCase):
    def setUp(self):
        temp=tempfile.TemporaryDirectory(prefix="kr-file-adversarial-");self.addCleanup(temp.cleanup)
        self.root=Path(temp.name).resolve();self.source=self.root/"source";self.source.mkdir()
        self.data=self.root/"index";self.data.mkdir();self.catalog=self.data/"catalog.csv"
        self.allowed=False;self.render=True
        self.now=time.monotonic();self.session_end=int(time.time())+600
    def fixture(self,size=CHUNK+1,filename="synthetic.txt"):
        self.file=self.source/filename
        units=b"synthetic! "*23831
        sha=hashlib.sha256()
        with self.file.open("wb") as out:
            remain=size
            while remain:
                chunk=units[:min(remain,len(units))];out.write(chunk);sha.update(chunk);remain-=len(chunk)
        self.sha=sha.hexdigest();self.set_catalog()
        with contextlib.closing(connect(self.data)) as db:
            refresh(db,self.data,self.catalog,root=self.source)
            with db:
                db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=?",(self.file.stat().st_size,self.file.stat().st_mtime_ns))
                db.execute("UPDATE docs SET active=1,count=1 WHERE sha=?",(self.sha,))
                append_page(db,self.sha,0,"txt:1",None,"SYNTHETIC PAGE",0)
                self.revision=db.execute("SELECT pid FROM pages WHERE sha=?",(self.sha,)).fetchone()[0]
        with patch("bridge.Retrieval"):
            self.lib=Library(self.data,self.catalog,source_root=self.source)
        self.lib.engine.query.return_value={"hits":[{"sha256":self.sha,"anchor":"txt:1","revision":self.revision,"title":"synthetic","author":"fixture","metadata":{"format":"txt"},"snippet":"SYNTHETIC PAGE","reason":"lexical"}],"more":False}
        self.router=self.fresh()
    def fresh(self):
        r=RemoteRouter(self.lib,"synthetic-session",clock=lambda:self.now,render_allowed=lambda:self.render,
                        file_allowed=lambda:self.allowed,session_expires=lambda:self.session_end)
        self.addCleanup(r.close);return r
    def set_catalog(self,include=True):
        with self.catalog.open("w",encoding="utf8",newline="") as f:
            w=csv.writer(f,delimiter=";");w.writerow(["status","id","title","local","sha256"])
            if include:w.writerow(["saved","fixture","synthetic",self.file.name,self.sha])
    def handle(self,r=None):
        return (r or self.router).dispatch("search",{"query":"synthetic"})["hits"][0]["handle"]
    def prepare(self):
        self.allowed=True
        return self.router.dispatch("file_prepare",{"handle":self.handle()})
    def accept(self,m):
        return self.router.dispatch("file_accept",{"transferId":m["transferId"],"manifestSha256":manifest_hash(m)})
    def complete(self,m):
        i=0;received=0;sha=hashlib.sha256()
        while i<m["count"]:
            frames=self.router.next_file_batch(m["transferId"],i)
            self.assertGreaterEqual(len(frames),1);self.assertLessEqual(len(frames),8)
            for frame in frames:
                self.assertIsInstance(frame,bytes)
                self.assertEqual(len(frame),min(CHUNK,m["totalBytes"]-received))
                sha.update(frame);received+=len(frame);i+=1
            self.assertEqual(self.router.file_acked(m["transferId"],i),i==m["count"])
        self.assertEqual(received,m["totalBytes"]);self.assertEqual(sha.hexdigest(),m["sha256"])
    def test_01_default_separate_off_and_explicit_accept(self):
        self.fixture()
        h=self.handle()
        self.assertTrue(self.render)
        with self.assertRaises(ValueError):self.router.dispatch("file_prepare",{"handle":h})
        m=self.prepare()
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],0)
        # A rejected pre-accept call may cancel the prepared transfer.
        m=self.prepare()
        self.accept(m);self.complete(m)
    def test_02_selector_exact_and_scoped(self):
        self.fixture();self.allowed=True;h=self.handle()
        for args in [{"handle":h,"path":"C:/outside.txt"},{"handle":h,"sha256":self.sha},{"handle":h,"filename":"outside.txt"},
                     {"handle":h,"url":"https://fixture.invalid/"},{"handle":h,"index":1},{"handle":"a"*32}]:
            with self.subTest(args=args):
                with self.assertRaises(ValueError):self.router.dispatch("file_prepare",args)
        with self.assertRaises(ValueError):self.fresh().dispatch("file_prepare",{"handle":h})
    def test_03_wrong_manifest_hash_or_extra_accept(self):
        self.fixture();m=self.prepare();tid=m["transferId"]
        with self.assertRaises(ValueError):self.router.dispatch("file_accept",{"transferId":tid,"manifestSha256":"0"*64})
        m=self.prepare()
        with self.assertRaises(ValueError):self.router.dispatch("file_accept",{"transferId":m["transferId"],"manifestSha256":manifest_hash(m),"path":"bad"})
    def test_04_exact_boundary_and_final_digest(self):
        self.fixture(CHUNK+1);m=self.prepare()
        required={"transferId","totalBytes","sha256","filename","mime","chunkBytes","count","expiresAt"}
        self.assertTrue(required<=set(m))
        self.assertEqual(m["totalBytes"],CHUNK+1);self.assertEqual(m["chunkBytes"],CHUNK);self.assertEqual(m["count"],2)
        self.assertEqual(m["sha256"],self.sha);self.assertEqual(m["filename"],self.file.name)
        self.assertLessEqual(m["expiresAt"],self.session_end)
        self.accept(m);self.complete(m)
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],0)
    def test_05_wrong_ack_replay_and_backpressure(self):
        self.fixture(9*CHUNK+1);m=self.prepare();self.accept(m)
        frames=self.router.next_file_batch(m["transferId"],0);n=len(frames);self.assertGreater(n,0)
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],n)
        # Error can discard the transfer; use a fresh prepared/accepted one.
        m=self.prepare();self.accept(m);frames=self.router.next_file_batch(m["transferId"],0)
        with self.assertRaises(ValueError):self.router.file_acked(m["transferId"],len(frames)-1)
    def test_06_membership_and_revision_checked(self):
        self.fixture(9*CHUNK+1);m=self.prepare();self.accept(m)
        frames=self.router.next_file_batch(m["transferId"],0);n=len(frames)
        self.router.file_acked(m["transferId"],n)
        self.set_catalog(False)
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],n)
        self.set_catalog();m=self.prepare();self.accept(m)
        with contextlib.closing(connect(self.data)) as db:
            with db:db.execute("UPDATE pages SET active=0 WHERE pid=?",(self.revision,))
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],0)
    def test_07_source_tamper_or_lock_and_cancel_release(self):
        self.fixture(9*CHUNK+1);m=self.prepare();self.accept(m)
        frames=self.router.next_file_batch(m["transferId"],0);n=len(frames)
        self.router.file_acked(m["transferId"],n)
        info=self.file.stat()
        try:
            with self.file.open("r+b") as out:out.seek(-1,2);out.write(b"X")
            os.utime(self.file,ns=(info.st_atime_ns,info.st_mtime_ns))
        except PermissionError:
            self.router.dispatch("file_cancel",{"transferId":m["transferId"]})
            with self.file.open("r+b") as out:out.seek(-1,2);out.write(b"X")
            return
        # POSIX cannot enforce mandatory write deny. Final digest must fail.
        with self.assertRaises(ValueError):
            while n<m["count"]:
                frames=self.router.next_file_batch(m["transferId"],n);n+=len(frames)
                self.router.file_acked(m["transferId"],n)
    def test_08_disable_and_session_close_release(self):
        self.fixture();m=self.prepare();self.accept(m)
        self.allowed=False
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],0)
        self.allowed=True
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],0)
        m=self.prepare();self.accept(m);self.router.close()
        with self.file.open("ab") as out:out.write(b"!")
        with self.assertRaises(ValueError):self.router.next_file_batch(m["transferId"],0)
    def test_09_outside_root_symlink_denied(self):
        self.fixture();self.allowed=True;h=self.handle();other=self.root/"outside.txt";other.write_bytes(self.file.read_bytes());self.file.unlink()
        try:self.file.symlink_to(other)
        except OSError:self.skipTest("symlink fixture unavailable")
        with self.assertRaises(ValueError):self.router.dispatch("file_prepare",{"handle":h})
    def test_10_64MiB_cap_stream_and_over_cap_denial(self):
        self.fixture(CAP)
        m=self.prepare();self.assertEqual(m["count"],256);self.accept(m);self.complete(m);h=self.handle()
        # Grow current file beyond allowed size, catalogue now stale; no transfer.
        with self.file.open("ab") as out:out.write(b"!")
        with self.assertRaises(ValueError):self.router.dispatch("file_prepare",{"handle":h})
    def test_11_invalid_bidi_filename_sanitized(self):
        self.fixture(filename="synthetic\u202Etxt.txt");m=self.prepare()
        self.assertEqual(m["filename"],"document.txt");self.assertNotIn("\u202E",m["filename"])



    def test_12_one_byte_valid(self):
        self.fixture(1);m=self.prepare();self.assertEqual(m["count"],1);self.accept(m);self.complete(m)
    def test_13_exact_256KiB_valid(self):
        self.fixture(CHUNK);m=self.prepare();self.assertEqual(m["count"],1);self.accept(m);self.complete(m)
    def test_14_verified_catalog_above_cap_denied(self):
        self.fixture(CAP+1);self.allowed=True;h=self.handle()
        page=self.router.dispatch("page",{"handle":h});self.assertFalse(page["canDownload"]);self.assertEqual(page["downloadReason"],"size")
        with self.assertRaises(ValueError):self.router.dispatch("file_prepare",{"handle":h})




    def test_15_online_only_and_revoked_rights_denied(self):
        self.fixture();self.allowed=True;h=self.handle()
        with contextlib.closing(connect(self.data)) as db:
            with db:db.execute("UPDATE docs SET rights=? WHERE sha=?",("online only; no download",self.sha))
        page=self.router.dispatch("page",{"handle":h});self.assertFalse(page["canDownload"]);self.assertEqual(page["downloadReason"],"unavailable")
        with self.assertRaises(ValueError):self.router.dispatch("file_prepare",{"handle":h})
    def test_16_parent_expired_and_idle_prepared_handle_release(self):
        self.fixture();self.allowed=True;h=self.handle();self.session_end=int(time.time())-1
        with self.assertRaises(ValueError):self.router.dispatch("file_prepare",{"handle":h})
        self.session_end=int(time.time())+600;m=self.prepare();self.now+=61
        self.router.expire_file()
        with self.assertRaises(ValueError):self.accept(m)
        with self.file.open("ab") as out:out.write(b"!")
    def test_17_cancel_prepared_without_accept_releases_source(self):
        self.fixture();m=self.prepare()
        self.router.dispatch("file_cancel",{"transferId":m["transferId"]})
        with self.assertRaises(ValueError):self.accept(m)
        with self.file.open("ab") as out:out.write(b"!")

if __name__=="__main__":unittest.main(verbosity=2)
