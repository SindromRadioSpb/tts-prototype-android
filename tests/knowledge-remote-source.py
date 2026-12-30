"""Synthetic R2 verified-handle foundation; not enabled in R1."""
import hashlib
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
from remote_source import MAX_RASTER_BYTES, render_pdf_page, verified_bytes, verify_digest

def sha(data): return hashlib.sha256(data).hexdigest()

class VerifiedSource(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(prefix="lp-remote-source-")
        self.addCleanup(self.tmp.cleanup)
        self.base=Path(self.tmp.name).resolve()
        self.root=self.base/"books"; self.root.mkdir()
        self.sub=self.root/"sub"; self.sub.mkdir()
        self.data=b"synthetic document bytes; not a user file"
        self.file=self.sub/"sample.txt"; self.file.write_bytes(self.data)

    def denied(self,path,digest=None,limit=1024):
        with self.assertRaisesRegex(ValueError,"^unavailable$"):
            verified_bytes(self.root,path,digest or sha(self.data),limit)

    def test_verified_handle_exact(self):
        self.assertEqual(verified_bytes(self.root,self.file,sha(self.data)),self.data)

    def test_streaming_digest_deadline_scope_and_limit(self):
        self.assertTrue(verify_digest(self.root,self.file,sha(self.data)))
        self.assertFalse(verify_digest(self.root,self.file,sha(self.data),deadline=time.monotonic()-1))
        self.assertFalse(verify_digest(self.root,self.file,sha(self.data),max_bytes=1))
        self.assertFalse(verify_digest(self.root,self.file,"0"*64))
        self.assertFalse(verify_digest(self.root,self.root/".."/"outside.txt",sha(self.data)))

    def test_wrong_sha_and_mutation(self):
        self.denied(self.file,"0"*64)
        self.file.write_bytes(self.data[::-1]);self.denied(self.file)

    def test_outside_root_and_relative_and_parent(self):
        outside=self.base/"outside.txt";outside.write_bytes(self.data)
        self.denied(outside)
        self.denied(Path("sub")/"sample.txt")
        self.denied(self.root/".."/"outside.txt")
        self.denied(self.sub/".."/"sub"/"sample.txt")

    def test_type_and_limits(self):
        self.denied(self.sub)
        self.denied(self.file,limit=len(self.data)-1)
        self.denied(self.file,limit=True)
        self.denied(self.file,"not-a-hash")

    def test_symlink_file_and_directory(self):
        external=self.base/"external";external.mkdir()
        (external/"sample.txt").write_bytes(self.data)
        try:
            (self.root/"link.txt").symlink_to(external/"sample.txt")
            (self.root/"linkdir").symlink_to(external,target_is_directory=True)
        except OSError as exc:
            self.skipTest("OS does not permit symlink fixture")
        self.denied(self.root/"link.txt")
        self.denied(self.root/"linkdir"/"sample.txt")

    @unittest.skipUnless(os.name=="nt","Windows only")
    def test_windows_junction(self):
        import subprocess
        external=self.base/"other";external.mkdir()
        (external/"sample.txt").write_bytes(self.data)
        junction=self.root/"junction"
        # Fixture-only creation; no system folders or target mutations.
        r=subprocess.run(["powershell.exe","-NoProfile","-Command",
                          "New-Item -ItemType Junction -Path $env:LP_FIXTURE_JUNCTION -Target $env:LP_FIXTURE_TARGET | Out-Null",
                          ],capture_output=True,env={**os.environ,"LP_FIXTURE_JUNCTION":str(junction),"LP_FIXTURE_TARGET":str(external)})
        if not junction.is_dir():self.skipTest("junction fixture unavailable")
        try:self.denied(junction/"sample.txt")
        finally:junction.rmdir() # removes junction, not target

    def test_raster_is_one_page_bounded(self):
        import fitz
        with fitz.open() as doc:
            p=doc.new_page(width=500,height=1200)
            p.insert_text((60,80),"SYNTHETIC test page")
            doc.new_page(width=100,height=100)
            payload=doc.tobytes()
        file=self.root/"sample.pdf";file.write_bytes(payload)
        opened=verified_bytes(self.root,file,sha(payload))
        mime,image=render_pdf_page(opened,0)
        self.assertIn(mime,("image/png","image/jpeg"))
        self.assertLessEqual(len(image),MAX_RASTER_BYTES)
        pix=fitz.Pixmap(image)
        self.assertLessEqual(max(pix.width,pix.height),1601)
        with self.assertRaisesRegex(ValueError,"^unavailable$"):render_pdf_page(opened,2)
        with self.assertRaisesRegex(ValueError,"^unavailable$"):render_pdf_page(b"not a pdf",0)

if __name__=="__main__":unittest.main(verbosity=2)
