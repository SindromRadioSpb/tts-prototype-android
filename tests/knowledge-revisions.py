"""python -B tests/knowledge-revisions.py. Disposable synthetic OCR only."""
from contextlib import closing
import json
from pathlib import Path
import sqlite3
import sys
from tempfile import TemporaryDirectory
import time
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"tools"/"knowledge-local"))
import revisions as rev
from catalog_db import connect,append_page

PAGE="הם כתבו ספרים חדשים על החיים בעיר ירושלים ועל ההיסטוריה של ילדים בארץ ישראל."
OLD=PAGE.replace("חדשים","חדшים")
KEY="a"*64


class Revisions(unittest.TestCase):
    def setUp(self):
        temp=TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder=Path(temp.name)
        self.db=connect(self.folder)
        self.addCleanup(self.db.close)
        with self.db:
            self.db.execute("INSERT INTO docs(sha,active,format) VALUES(?,1,'pdf')",(KEY,))
        self.side=sqlite3.connect(self.folder/rev.RIVOK)
        self.addCleanup(self.side.close)
        self.side.executescript("""
          CREATE TABLE results(pid INTEGER PRIMARY KEY,sha,n,body,quality,status);
          CREATE TABLE checks(pid INTEGER PRIMARY KEY,current_pid,anchor,flags);""")

    def put(self,n=0,text=PAGE,fast=None,status="ok",flags="[]",original=""):
        anchor=f"pdf:{n+1}"
        with self.db:
            pid=active=append_page(self.db,KEY,n,anchor,"xiii",original,1,chapter="Volume I")
            if fast is not None:
                with closing(sqlite3.connect(self.folder/rev.FAST)) as old,old:
                    old.execute("CREATE TABLE IF NOT EXISTS results(pid INTEGER PRIMARY KEY,sha,n,body,quality,status)")
                    old.execute("INSERT INTO results VALUES(?,?,?,?,99,'ok')",(pid,KEY,n,fast))
                self.db.execute("UPDATE pages SET active=0 WHERE pid=?",(pid,))
                active=append_page(self.db,KEY,n,anchor,"xiii",fast,0,"Volume I",1,99,original)
                self.db.execute("INSERT INTO ocr_import VALUES(?,'ok',?)",(pid,active))
        with self.side:
            self.side.execute("INSERT INTO results VALUES(?,?,?,?,71,?)",(pid,KEY,n,text,status))
            self.side.execute("INSERT INTO checks VALUES(?,?,?,?)",(pid,active,anchor,flags))
        return pid,active

    def current(self,n=0):
        rows=self.db.execute("SELECT * FROM pages WHERE n=? AND active=1",(n,)).fetchall()
        self.assertEqual(len(rows),1)
        return rows[0]

    def decision(self,pid):
        return self.db.execute("SELECT * FROM ocr_revision_decisions WHERE source_pid=?",(pid,)).fetchone()

    def fts(self,text):
        return [r[0] for r in self.db.execute("SELECT rowid FROM terms WHERE terms MATCH ?",(text,))]

    def test_upgrade_fast_preserves_source_hash_and_rolls_back(self):
        pid,prior=self.put(fast=OLD,original="raw")
        old=(self.folder/rev.FAST).read_bytes()
        new=(self.folder/rev.RIVOK).read_bytes()
        self.assertEqual(self.fts("חדшים"),[prior])
        self.assertEqual(rev.promote(self.db,self.folder)["promoted"],1)
        row=self.current()
        self.assertGreater(row["pid"],prior)
        self.assertEqual((row["ocr"],row["quality"],row["body"],row["original_layer"]),(2,71,PAGE,"raw"))
        self.assertEqual((row["anchor"],row["printed"],row["chapter"]),("pdf:1","xiii","Volume I"))
        self.assertEqual(self.fts("חדשים"),[row["pid"]])
        self.assertEqual(self.fts("חדшים"),[])
        decision=self.decision(pid)
        self.assertEqual(decision["winner"],"rivok-2.2")
        self.assertEqual(decision["previous_pid"],prior)
        self.assertEqual(decision["rationale"],"less-contamination")
        self.assertEqual(rev.promote(self.db,self.folder)["checked"],0)
        self.assertEqual(rev.rollback(self.db,pid)["rolledBack"],1)
        self.assertEqual(self.current()["pid"],prior)
        self.assertEqual(rev._page(self.db,row["pid"])["body"],PAGE)
        self.assertEqual(self.fts("חדשים"),[])
        self.assertEqual(self.fts("חדшים"),[prior])
        self.assertEqual(rev.promote(self.db,self.folder)["checked"],0)
        self.assertEqual(rev.rollback(self.db,pid)["checked"],0)
        self.assertEqual(old,(self.folder/rev.FAST).read_bytes())
        self.assertEqual(new,(self.folder/rev.RIVOK).read_bytes())

    def test_first_revision_without_fast_and_empty_sidecar(self):
        pid,_=self.put()
        with self.side:
            self.side.execute("DROP TABLE checks")
        self.assertEqual(rev.promote(self.db,self.folder)["promoted"],1)
        self.assertFalse((self.folder/rev.FAST).exists())
        row=self.current()
        self.assertEqual(row["ocr"],2)
        self.assertEqual(tuple(self.db.execute("SELECT * FROM ocr_import").fetchone()),(pid,"rivok-2.2",row["pid"]))
        rev.rollback(self.db,pid)
        self.assertEqual(self.current()["pid"],pid)
        self.assertEqual(self.fts("חדשים"),[])
        self.assertEqual(self.decision(pid)["status"],"rolled-back")
        self.assertEqual(self.db.execute("SELECT status FROM ocr_import").fetchone()[0],"rolled-back")

    def test_protect_digits_columns_niqqud_language_and_direction(self):
        for old,new in [
            (PAGE+" 1992",PAGE+" 1993"),
            (PAGE+" 12.6",PAGE+" 126"),
            (PAGE+" סֵפֶר", PAGE+" ספר"),
            (PAGE+" סֵפֶר", PAGE+" סַפָּר"),
            (PAGE, PAGE[::-1]),
            (PAGE,PAGE+" \u202e"),
            (PAGE,PAGE+" \ufffd"),
            (PAGE,PAGE+" తెలుగు Latin English text without evidence "*8),
            ("כותרת   מילה\nשלום   עולם\n"+PAGE,"כותרת מילה\nשלום עולם\n"+PAGE),
            (PAGE," ".join(reversed(PAGE.split()))),
            (PAGE,"только русский текст без иврита"),
            (PAGE+" полноценное русское предложение о путешествиях",PAGE),
            (PAGE,PAGE[:20]),
            (PAGE,"שולחן חביתה זיכרונות משחקים מטפחת מדינה חביתה קשתות מחשבים חדשים ארכיון"),
        ]:
            self.assertFalse(rev.choose(old,new)[0])
        self.assertTrue(rev.choose(OLD,PAGE)[0])

    def test_idempotent_held_conflict_and_retry(self):
        p0,_=self.put(text=PAGE,fast=PAGE)
        p1,_=self.put(1,text=PAGE,status="ocr-error",flags='["ocr-error"]')
        p2,_=self.put(2)
        p3,_=self.put(3)
        with self.side:
            self.side.execute("UPDATE checks SET anchor='pdf:99' WHERE pid=?",(p2,))
            self.side.execute("UPDATE results SET sha='mismatch' WHERE pid=?",(p3,))
        results=rev.promote(self.db,self.folder)
        self.assertEqual((results["kept"],results["rejected"],results["conflict"]),(1,1,2))
        self.assertEqual(self.decision(p0)["rationale"],"identical")
        self.assertEqual(self.current(2)["pid"],p2)
        self.assertEqual(self.current(3)["pid"],p3)
        with self.side:
            self.side.execute("UPDATE checks SET flags='[]' WHERE pid=?",(p1,))
            self.side.execute("UPDATE results SET status='ok' WHERE pid=?",(p1,))
        self.assertEqual(rev.promote(self.db,self.folder)["promoted"],1)
        self.assertEqual(rev.promote(self.db,self.folder)["checked"],0)

    def test_atomic_failure_and_rollback_conflict(self):
        pid,prior=self.put(fast=OLD)
        self.db.execute("CREATE TRIGGER deny BEFORE INSERT ON pages BEGIN SELECT RAISE(ABORT,'fixture');END")
        with self.assertRaises(sqlite3.IntegrityError):
            rev.promote(self.db,self.folder)
        self.assertEqual(self.current()["pid"],prior)
        self.assertEqual(self.fts("חדшים"),[prior])
        self.assertIsNone(self.decision(pid))
        self.db.execute("DROP TRIGGER deny")
        rev.promote(self.db,self.folder)
        selected=self.current()["pid"]
        with self.db:self.db.execute("UPDATE pages SET active=0 WHERE pid=?",(selected,))
        self.assertEqual(rev.rollback(self.db,pid)["conflict"],1)

    def test_pause_lock_and_completion(self):
        self.put()
        (self.folder/"paused").touch()
        self.assertEqual(rev.work(self.db,self.folder)["state"],"paused")
        (self.folder/"paused").unlink()
        (self.folder/"text-complete").touch()
        path=self.folder/"ocr-rivok-state.json"
        path.write_text(json.dumps(dict(state="complete",at=0)))
        self.assertEqual(rev.work(self.db,self.folder)["state"],"waiting")
        path.write_text(json.dumps(dict(state="complete",at=time.time()+2)))
        result=rev.work(self.db,self.folder,True)
        self.assertEqual((result["state"],result["processed"]),("complete",1))
        self.assertEqual(json.loads((self.folder/"revisions-status.json").read_bytes()),result)
        (self.folder/"stop-revisions").touch()
        self.assertEqual(rev.work(self.db,self.folder,True)["state"],"stopped")
        with rev._lease(self.folder):
            with self.assertRaises(OSError):
                with rev._lease(self.folder):
                    self.fail("duplicate writer")


if __name__=="__main__":
    unittest.main()
