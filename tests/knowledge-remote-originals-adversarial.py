"""Independent R1c original page fixture. Synthetic PDF only, no real profile."""
import base64
import contextlib
import csv
import hashlib
import json
import os
from pathlib import Path
import random
import sys
import tempfile
import unittest
from unittest.mock import patch

import fitz
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
from bridge import Library
from catalog_db import connect,refresh,append_page
from remote_router import RemoteRouter
from remote_source import render_pdf_page

MAX_BYTES=2*1024*1024
MAX_CHUNK=72*1024

class OriginalsAdversarial(unittest.TestCase):
    def setUp(self):
        tmp=tempfile.TemporaryDirectory(prefix="kr-original-adversarial-")
        self.addCleanup(tmp.cleanup)
        self.base=Path(tmp.name).resolve()
        self.source=self.base/"source";self.source.mkdir()
        self.data=self.base/"index";self.data.mkdir()
        self.catalog=self.data/"catalog.csv"
        self.file=self.source/"sample.pdf"
        rng=random.Random(1234)
        with fitz.open() as doc:
            page=doc.new_page(width=500,height=500)
            image=fitz.Pixmap(fitz.csRGB,400,400,rng.randbytes(400*400*3),False)
            page.insert_image(fitz.Rect(0,0,500,500),stream=image.tobytes("png"))
            doc.new_page(width=200,height=300).insert_text((30,40),"SYNTHETIC SECOND PAGE")
            self.payload=doc.tobytes()
        self.file.write_bytes(self.payload)
        self.sha=hashlib.sha256(self.payload).hexdigest()
        self.now=1000.0
        self.allowed=False
        self.set_catalog()
        with contextlib.closing(connect(self.data)) as db:
            refresh(db,self.data,self.catalog,root=self.source)
            with db:
                db.execute("UPDATE files SET status='ready',bytes=?,modified_ns=?",
                           (self.file.stat().st_size,self.file.stat().st_mtime_ns))
                db.execute("UPDATE docs SET active=1,count=2 WHERE sha=?",(self.sha,))
                append_page(db,self.sha,0,"pdf:1",None,"SYNTHETIC FIRST",0)
                append_page(db,self.sha,1,"pdf:2",None,"SYNTHETIC SECOND",0)
                self.revision=db.execute("SELECT pid FROM pages WHERE anchor='pdf:1' AND sha=?",(self.sha,)).fetchone()[0]
        with patch("bridge.Retrieval"):
            self.lib=Library(self.data,self.catalog,source_root=self.source)
        self.lib.engine.query.return_value={"hits":[{"sha256":self.sha,"anchor":"pdf:1","revision":self.revision,
          "title":"synthetic title","author":"fixture","metadata":{"format":"pdf"},"snippet":"SYNTHETIC FIRST","physical":1,"reason":"lexical"}],"more":False}
        self.router=self.fresh()
    def fresh(self):
        router=RemoteRouter(self.lib,"synthetic-session",clock=lambda:self.now,render_allowed=lambda:self.allowed)
        self.addCleanup(router.close)
        return router
    def set_catalog(self,include=True):
        with self.catalog.open("w",encoding="utf8",newline="") as f:
            writer=csv.writer(f,delimiter=";");writer.writerow(["status","id","title","local","sha256"])
            if include:writer.writerow(["saved","fixture","synthetic","sample.pdf",self.sha])
    def handle(self,router=None):
        return (router or self.router).dispatch("search",{"query":"synthetic"})["hits"][0]["handle"]
    def start(self):
        self.allowed=True
        return self.router.dispatch("original_start",{"handle":self.handle()})
    def chunk(self,m,index=0,router=None):
        return (router or self.router).dispatch("original_chunk",{"transferId":m["transferId"],"index":index})
    def test_01_opt_in_default_false_no_files_or_render(self):
        h=self.handle()
        with patch("remote_router.render_pdf_page",side_effect=AssertionError("render called without opt-in")):
            with self.assertRaises(ValueError):self.router.dispatch("original_start",{"handle":h})
        self.allowed=True
        m=self.router.dispatch("original_start",{"handle":h})
        self.assertGreater(m["totalBytes"],0)
    def test_02_schema_invalid_no_arbitrary_source_or_index(self):
        self.allowed=True;h=self.handle()
        variants=[
          ("original",{"handle":h}),("file",{"handle":h}),("reveal",{"handle":h}),
          ("original_start",{"handle":h,"path":"C:/outside.pdf"}),
          ("original_start",{"handle":h,"sha256":self.sha}),
          ("original_start",{"handle":h,"index":1}),
          ("original_start",{"handle":h,"url":"https://fixture.invalid/"}),
          ("original_start",{"handle":h,"anchor":"pdf:2"}),
          ("original_start",{"handle":"a"*32}),("original_start",{"handle":h[:20]}),
          ("original_chunk",{"transferId":"a"*32,"index":0}),
          ("original_chunk",{"transferId":"a"*32,"index":True}),
          ("original_cancel",{"transferId":"a"*32,"path":"../x"}),
        ]
        with patch("remote_router.render_pdf_page",side_effect=AssertionError("render on invalid request")):
            for action,args in variants:
                with self.subTest(action=action,args=args):
                    with self.assertRaises(ValueError):self.router.dispatch(action,args)
    def test_03_bounded_exact_image_chunks_no_full_file(self):
        m=self.start()
        self.assertEqual(set(m),{"transferId","mime","totalBytes","sha256","chunkBytes","count"})
        self.assertIn(m["mime"],("image/png","image/jpeg"))
        self.assertLessEqual(m["totalBytes"],MAX_BYTES)
        self.assertLessEqual(m["chunkBytes"],MAX_CHUNK)
        self.assertEqual(m["count"],(m["totalBytes"]+m["chunkBytes"]-1)//m["chunkBytes"])
        self.assertGreater(m["count"],1,"fixture must exercise multiple frames")
        image=b""
        for i in range(m["count"]):
            c=self.chunk(m,i)
            self.assertEqual(c["transferId"],m["transferId"])
            self.assertEqual(c["index"],i)
            self.assertEqual(c["final"],i==m["count"]-1)
            raw=base64.b64decode(c["base64"],validate=True)
            self.assertLessEqual(len(raw),MAX_CHUNK);image+=raw
        self.assertEqual(len(image),m["totalBytes"])
        self.assertEqual(hashlib.sha256(image).hexdigest(),m["sha256"])
        mime,expected=render_pdf_page(self.payload,0)
        self.assertEqual((m["mime"],image),(mime,expected))
        self.assertNotEqual(image,self.payload)
        self.assertLessEqual(max(fitz.Pixmap(image).width,fitz.Pixmap(image).height),1601)
        with self.assertRaises(ValueError):self.chunk(m,m["count"]-1)
    def test_04_transfer_scope_expiry_mixed_id_and_order(self):
        m=self.start()
        with self.assertRaises(ValueError):self.chunk(m,0,router=self.fresh())
        with self.assertRaises(ValueError):self.chunk({"transferId":"a"*32},0)
        with self.assertRaises(ValueError):self.chunk(m,1) # skip first
        # A protocol error may cancel the transfer; get fresh one and replay.
        m=self.start()
        self.chunk(m,0)
        with self.assertRaises(ValueError):self.chunk(m,0)
        m=self.start();self.now+=121
        with self.assertRaises(ValueError):self.chunk(m,0)
    def test_05_disable_mid_transfer_discard(self):
        m=self.start();self.chunk(m,0)
        self.allowed=False
        with self.assertRaises(ValueError):self.chunk(m,1)
        self.allowed=True
        with self.assertRaises(ValueError):self.chunk(m,1)
    def test_06_cancel_and_session_close(self):
        m=self.start()
        self.router.dispatch("original_cancel",{"transferId":m["transferId"]})
        with self.assertRaises(ValueError):self.chunk(m,0)
        m=self.start();self.router.close()
        with self.assertRaises(ValueError):self.chunk(m,0)
    def test_07_current_membership_removed_mid_transfer(self):
        m=self.start();self.chunk(m,0)
        self.set_catalog(False)
        with self.assertRaises(ValueError):self.chunk(m,1)
    def test_08_current_revision_removed_mid_transfer(self):
        m=self.start();self.chunk(m,0)
        with contextlib.closing(connect(self.data)) as db:
            with db:db.execute("UPDATE pages SET active=0 WHERE pid=?",(self.revision,))
        with self.assertRaises(ValueError):self.chunk(m,1)
    def test_09_same_size_same_mtime_mutation_mid_transfer(self):
        m=self.start();self.chunk(m,0)
        info=self.file.stat()
        body=bytearray(self.file.read_bytes());body[-20]^=1
        try:
            self.file.write_bytes(body);os.utime(self.file,ns=(info.st_atime_ns,info.st_mtime_ns))
        except PermissionError:
            # Windows verified source handle denies writes/deletes until done.
            self.assertEqual(self.file.read_bytes(),self.payload)
            self.router.dispatch("original_cancel",{"transferId":m["transferId"]})
            self.file.write_bytes(body)  # no leaked lock after cancellation
            return
        # POSIX cannot deny arbitrary same-user writes: final chunk must be
        # withheld on persistent digest mismatch; no complete raster delivered.
        denied=False
        for i in range(1,m["count"]):
            try:self.chunk(m,i)
            except ValueError:denied=True;break
        self.assertTrue(denied,"tampered source completed raster transfer")
    def test_10_reparse_or_symlink_source_outside_root_denied(self):
        self.allowed=True;h=self.handle()
        other=self.base/"outside.pdf";other.write_bytes(self.payload)
        self.file.unlink()
        try:self.file.symlink_to(other)
        except OSError:self.skipTest("fixture symlink creation unavailable")
        with self.assertRaises(ValueError):self.router.dispatch("original_start",{"handle":h})




    def test_11_cancel_expiry_and_close_release_any_source_handle(self):
        m=self.start();self.router.dispatch("original_cancel",{"transferId":m["transferId"]})
        self.file.write_bytes(self.payload)
        # Rewriting identical bytes changes mtime; restore fixture catalog metadata.
        with contextlib.closing(connect(self.data)) as db:
            with db:db.execute("UPDATE files SET modified_ns=?",(self.file.stat().st_mtime_ns,))
        m=self.start();self.now+=121;self.router.expire_original()
        self.file.write_bytes(self.payload)
        with contextlib.closing(connect(self.data)) as db:
            with db:db.execute("UPDATE files SET modified_ns=?",(self.file.stat().st_mtime_ns,))
        m=self.start();self.router.close()
        self.file.write_bytes(self.payload)

if __name__=="__main__":unittest.main(verbosity=2)
