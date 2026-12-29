"""Private-profile OCR integration on synthetic data. Run with --models <directory>."""
from contextlib import closing
import hashlib
import json
from pathlib import Path
import runpy
import sqlite3
import subprocess
import sys
from tempfile import TemporaryDirectory

HERE = Path(__file__).resolve().parent
LOCAL = HERE.parent / "tools"/"knowledge-local"
sys.path.insert(0,str(LOCAL))
from catalog_db import connect, append_page

def check(models, folder):
    fixture = runpy.run_path(str(HERE/"knowledge-ocr-raster.py"))
    sample = fixture["make_sample"]("arial.ttf")
    sha = hashlib.sha256(sample).hexdigest()
    profile = folder / "profile"
    root = folder / "originals"
    root.mkdir()
    profile.mkdir()
    source = root/"sample.pdf"
    source.write_bytes(sample)
    payload = ("status;local;sha256\nsaved;sample.pdf;" + sha + "\n").encode()
    digest = hashlib.sha256(payload).hexdigest()
    catalog = profile/"folder.csv"
    catalog.write_bytes(payload)
    (profile/f"catalog-{digest}.csv").write_bytes(payload)
    (profile/"catalog-state.json").write_text(json.dumps({"hash":digest}),encoding="utf8")
    with closing(connect(profile)) as db, db:
        db.execute("INSERT INTO docs(sha,format,active) VALUES(?,'pdf',1)",(sha,))
        db.execute("INSERT INTO files(path,sha,active,status) VALUES(?,?,1,'ready')",(str(source),sha))
        append_page(db,sha,0,"pdf:1","5","",1)
        append_page(db,sha,1,"pdf:2","6","",1)
        append_page(db,sha,2,"pdf:3","7","normal text layer",0)
        outside = hashlib.sha256(b"not a PDF").hexdigest()
        db.execute("INSERT INTO docs(sha,format,active) VALUES(?,'pdf',1)",(outside,))
        db.execute("INSERT INTO files(path,sha,active,status) VALUES(?,?,1,'ready')",(str(folder/"outside.pdf"),outside))
        append_page(db,outside,0,"pdf:1","1","",1)
        db.execute("UPDATE pages SET active=0 WHERE pid=1")
        replacement=append_page(db,sha,0,"pdf:1","5","legacy OCR",0,ocr=1,quality=80,original="")
        db.execute("INSERT INTO ocr_import VALUES(1,'ok',?)",(replacement,))
    legacy=profile/"ocr.sqlite"
    with closing(sqlite3.connect(legacy)) as old,old:
        old.execute("CREATE TABLE results(pid INTEGER PRIMARY KEY,status TEXT)")
        old.executemany("INSERT INTO results VALUES(?,?)",[(1,"ok"),(2,"blank")])
    previous = legacy.read_bytes()
    (profile/"stop-ocr").touch()
    def run(*flags):
        result = subprocess.run([sys.executable,"-B",str(LOCAL/"ocr.py"),"--data",str(profile),
                                 "--root",str(root),"--catalog",str(catalog),"--models",str(models),
                                 "--workers","2",*flags],check=True,capture_output=True,timeout=120)
        return json.loads(result.stdout.splitlines()[-1])
    source.write_bytes(sample+b"changed")
    assert run("--limit","1")["processed"] == 1
    with closing(sqlite3.connect(profile/"ocr-rivok-2.2.sqlite")) as ocr:
        assert ocr.execute("SELECT status FROM results").fetchone()[0] == "sha-mismatch"
        source.write_bytes(sample)
        assert run("--retry-transient")["accepted"] == 2
        results = ocr.execute("SELECT n,body,quality FROM results WHERE status='ok' ORDER BY n").fetchall()
        assert len(results) == 2
        assert ocr.execute("SELECT current_pid,anchor,flags FROM checks WHERE pid=1").fetchone()==(replacement,"pdf:1","[]")
        assert ocr.execute("SELECT current_pid,anchor,flags FROM checks WHERE pid=2").fetchone()==(2,"pdf:2","[]")
        for n,body,q in results:
            words, number = fixture["MARKERS"][n]
            assert number in body and words in body and q >= 65
        assert ocr.execute("SELECT status FROM results WHERE sha=?",(outside,)).fetchone()[0] == "path-rejected"
        assert run()["processed"] == 0
        assert ocr.execute("SELECT count(*) FROM results").fetchone()[0] == 3
    with closing(connect(profile,readonly=True)) as db:
        assert db.execute("SELECT count(*) FROM pages WHERE active=1 AND needs_ocr=1 AND body=''").fetchone()[0] == 2
        assert db.execute("SELECT body FROM pages WHERE pid=?",(replacement,)).fetchone()[0] == "legacy OCR"
    assert legacy.read_bytes() == previous and (profile/"stop-ocr").exists()
    from ocr import inspect_text, gray_pgm
    import fitz
    with fitz.open() as test:
        for n in range(2):
            page = test.new_page(width=160,height=80)
            if n:
                page.insert_text((4,60),"test")
            pix = page.get_pixmap(colorspace=fitz.csGRAY,alpha=False)
            assert gray_pgm(pix) == (None if pix.is_unicolor else pix.tobytes("pnm"))
    assert "rtl-suspect" in inspect_text("ךלש םולש ןוכנ םויה",99)[-1]
    assert source.read_bytes() == sample
    print("Rivok-only repeat: inactive original + previous blank, previous checkpoint unchanged, explicit root, verified paths, wrong SHA, retry, original preservation, skip unchanged and existing layer OK")


if __name__ == "__main__":
    import argparse
    parser=argparse.ArgumentParser()
    parser.add_argument("--models",required=True,type=Path)
    with TemporaryDirectory() as tmp:
        check(parser.parse_args().models, Path(tmp).resolve())
