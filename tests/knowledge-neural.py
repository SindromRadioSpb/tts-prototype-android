"""Run with python -B tests/knowledge-neural.py. Synthetic SQLite, no torch/model required."""
from argparse import Namespace
import os
from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest
from unittest.mock import patch

sys.path.insert(0,str(Path(__file__).resolve().parents[1] / "tools" / "knowledge-local"))
import neural
from neural_query import Search


class NeuralChecks(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.folder=Path(self.temp.name)
        self.source=self.folder/"index.sqlite"
        self.db=sqlite3.connect(self.source)
        self.addCleanup(self.db.close)
        self.db.executescript("""
            PRAGMA journal_mode=WAL;
            CREATE TABLE docs(sha TEXT PRIMARY KEY,active INTEGER);
            CREATE TABLE pages(pid INTEGER PRIMARY KEY,sha TEXT,body TEXT,active INTEGER,needs_ocr INTEGER);
            INSERT INTO docs VALUES('a',1),('b',0);
            INSERT INTO pages VALUES
              (1,'a','🗃 בקרת־איכות',1,0),
              (2,'a','awaiting OCR',1,1),
              (3,'a','old',0,0),
              (4,'b','disconnected',1,0),
              (5,'a','',1,0);
        """)
        self.side=neural.connect(self.source,"synthetic",write=True)
        self.addCleanup(self.side.close)

    def test_source_is_readonly_and_model_is_pinned(self):
        with self.assertRaises(sqlite3.OperationalError):
            self.side.execute("UPDATE src.docs SET active=0")
        self.side.rollback()
        with self.assertRaises(ValueError):
            neural.connect(self.source,"other")
        (self.folder/"config.json").write_bytes(b"not a supported model")
        with self.assertRaisesRegex(ValueError,"unexpected-model"):
            neural.signature(self.folder)
        self.assertEqual(os.environ["HF_HUB_OFFLINE"],"1")
        self.assertEqual(os.environ["TRANSFORMERS_OFFLINE"],"1")

    def test_atomic_commit_resume_and_live_visibility(self):
        self.assertEqual([row[0] for row in neural.pending(self.side)],[1])
        with self.assertRaises(sqlite3.IntegrityError):
            neural.commit(self.side,[(1,"a",1,5)],[(1,0,5,b"partial")])
        self.assertEqual(len(neural.pending(self.side)),1)
        neural.commit(self.side,[(1,"a",1,5)],[(1,0,5,bytes(2048))])
        self.assertEqual(neural.pending(self.side),[])
        self.side.close()
        reader=Search.__new__(Search)
        reader.db=neural.connect(self.source,"synthetic")
        self.addCleanup(reader.close)
        reader.cache=[]
        self.assertEqual(reader.indexed(),1)
        self.assertEqual(reader.active([1,2,3,4]),{1:"a"})
        with self.db:
            self.db.execute("UPDATE pages SET active=0 WHERE pid IN (1,2)")
            self.db.execute("INSERT INTO pages VALUES(6,'a','fresh OCR',1,0)")
        self.assertEqual(reader.active([1]),{})
        self.assertEqual(neural.pending(reader.db),[(6,"a","fresh OCR")])
        with self.db:
            self.db.execute("UPDATE docs SET active=0")
        self.assertEqual(neural.pending(reader.db),[])

    def test_layout_cues_do_not_flip_ambiguous_short_text(self):
        import neural_audit as audit
        text="הם היו בישראל במשך ימים רבים והם כתבו ספרים טובים על ירושלים ועל החיים בעיר. אני יודע כי עוד היום הם שם."
        for body,expected in [(text,'forward'),(text[::-1],'reverse'),
                             (text+'\n'+text[::-1],'mixed'),('םולש','uncertain'),
                             ('א '*100,'fragmented'),('א'*250,'joined'),('(cid:203) '*15,'badGlyphs')]:
            self.assertIn(expected,audit.classify(body)[0])
        with self.db:
            self.db.execute("ALTER TABLE docs ADD COLUMN format TEXT DEFAULT 'pdf'")
            self.db.execute("ALTER TABLE pages ADD COLUMN ocr INTEGER DEFAULT 0")
        report=audit.audit(self.source)
        self.assertEqual(report["counts"]["active"],3)
        self.assertEqual(report["counts"]["pendingOCR"],1)

    def test_geometry_requires_agreement_and_preserves_words(self):
        from neural_repair import project
        original="הם היו בישראל במשך ימים רבים והם כתבו ספרים טובים על ירושלים ועל החיים בעיר. אני יודע כי עוד היום הם שם."
        visual="2026 "+original[::-1]
        def line(text,inc=1):
            chars=[dict(c=c,bbox=(inc*i,5,inc*i+.9,7)) for i,c in enumerate(text)]
            return dict(wmode=0,dir=(1,0),spans=[dict(chars=chars)])
        self.assertEqual(project([line(visual)],visual),original+" 2026")
        self.assertIsNone(project([line(visual,-1)],visual))
        self.assertIsNone(project([line(visual)],visual+"!"))
        self.assertIsNone(project([line(original)],original))
        self.assertIsNone(project([line(visual),line(original)],visual+"\n"+original))
        self.assertIsNone(project([dict(line(visual),dir=(0,1))],visual))
        self.assertIsNone(project([line(visual+" English")],visual+" English"))
        self.assertIsNone(project([line(visual,0)],visual))

    def test_fragmented_requires_explicit_synthetic_space_evidence(self):
        from neural_repair import project
        expected="הם היו בישראל במשך ימים רבים והם כתבו ספרים טובים על ירושלים ועל החיים בעיר אני יודע כי עוד היום הם שם"
        chars=[]
        for i,c in enumerate(expected):
            if i and expected[i-1]!=" " and c!=" ":
                chars.append(dict(c=" ",synthetic=True))
            chars.append(dict(c=c,synthetic=False))
        source="".join(ch["c"] for ch in chars)
        lines=[dict(spans=[dict(chars=chars)])]
        self.assertEqual(project(lines,source,expected),expected)
        self.assertIsNone(project(lines,source,None))
        self.assertIsNone(project(lines,source,expected+" הם"))
        chars[1]["synthetic"]=False
        self.assertIsNone(project(lines,source,expected))

    def test_unicode_overlap_offsets(self):
        text="א📚ב ג דהו ז ח"
        offsets=[(i,i+1) for i,c in enumerate(text) if not c.isspace()]
        result=list(neural.windows(offsets,limit=5,overlap=2))
        self.assertGreater(len(result),1)
        self.assertEqual(result[0][2],0)
        self.assertEqual(result[-1][-1],len(text))
        for first,second in zip(result,result[1:]):
            self.assertEqual(first[1]-second[0],2)
        for i,j,a,b in result:
            self.assertLessEqual(j-i,5)
            self.assertEqual(text[a:b].replace(" ",""),text.replace(" ","")[i:j])

    def test_controls_and_single_writer(self):
        with neural.writer(self.folder):
            with self.assertRaises(OSError):
                with neural.writer(self.folder):
                    self.fail("duplicate writer")
        with neural.writer(self.folder):
            job=neural.Build(Namespace(db=self.source,device="cpu"))
            (self.folder/neural.PAUSE).touch()
            with patch("time.sleep",side_effect=lambda _: (self.folder/neural.STOP).touch()):
                with self.assertRaises(neural.Interrupted):
                    job.checkpoint()
        self.assertEqual(job.info["state"],"paused")

    def test_status_is_optional_on_windows_sharing_conflicts(self):
        job=neural.Build(Namespace(db=self.source,device="cpu"))
        with patch("time.sleep"),patch.object(Path,"replace",side_effect=PermissionError(5,"busy")) as ren:
            job.status("indexing")
            self.assertEqual(ren.call_count,4)
        with patch("time.sleep"),patch.object(Path,"write_text",side_effect=OSError(5,"busy")):
            job.status("indexing")
        job.status("complete")
        self.assertTrue((self.folder/neural.STATUS).is_file())

    def test_reader_waits_for_initial_store(self):
        with patch('neural_query.signature',return_value="synthetic"), \
             patch('neural_query.Encoder'), patch('neural_query.connect',side_effect=[
                sqlite3.OperationalError("creating"),self.side]) as calls, \
             patch('neural_query.time.sleep'), patch.dict(sys.modules,{"numpy":object()}):
            engine=Search(self.source,self.folder)
            self.assertEqual(calls.call_count,2)
            self.assertEqual(engine.indexed(),0)
            engine.close()

    def test_model_free_follow_restart(self):
        # No embeddings are mocked here. Exercise the no-input control path.
        neural.commit(self.side,[(1,"a",1,5)],[(1,0,5,bytes(2048))])
        self.side.close()
        args=Namespace(db=self.source,device="cpu",threads=1,model=self.folder,follow=True)
        (self.folder/neural.COMPLETE).touch()
        with patch("neural.signature",return_value="synthetic"), patch("neural.Encoder") as model:
            job=neural.Build(args)
            job.execute()
            self.assertFalse(model.return_value.encode.called)
        self.assertEqual(job.info["state"],"complete")
        self.assertEqual(job.info["sessionPages"],0)
        self.assertEqual(job.info["pages"],1)


if __name__=="__main__":
    unittest.main()
