"""Owner-facing site/local status and selection policy; no GUI, server or GPU."""
from types import SimpleNamespace
import time
import unittest
from unittest.mock import patch
import archive
from ready import Batch,ReadyWindow,review_partition,site_label,site_states,review_selected
import test_ready_legacy_integration as fixtures
from test_ready_history import report

class Memo:
 def set(self,value):self.value=value

class ReadySiteStatus(unittest.TestCase):
 def make(self):
  ui=ReadyWindow.__new__(ReadyWindow)
  ui.remote={}
  ui.batch=SimpleNamespace(ready={},legacy={},review_attempted=set(),selection=set(),review_selection=set())
  ui.note=Memo();ui.item_detail=Memo();ui.confirmed=True;ui.offline=False
  ui.remote_checked_at=time.monotonic();ui.sending=False;ui.review_stop=None;ui.err="";ui.win=None;ui.visible=[]
  ui.render=lambda:None;return ui

 def test_imported_84_not_retried_and_ten_published_excluded(self):
  local={str(i):("matching-zip","Нужна сверка") for i in range(94)}
  remote={str(i):{"status":"published" if i%2==0 else "delivered"} for i in range(10)}
  remote.update({str(i):{"status":"dot_taken"} for i in range(10,32)})
  attempted=set(local)-set(remote.keys()&set(str(i) for i in range(10)))
  first,retry,terminal,unknown=review_partition(local,local,attempted,remote,True)
  self.assertEqual((len(first),len(retry),len(terminal),len(unknown)),(0,84,10,0))
  self.assertTrue(set(str(i) for i in range(10,32))<=retry)

 def test_unknown_remote_never_means_not_sent(self):
  self.assertEqual(site_label(None,False),"Статус не подтверждён")
  self.assertEqual(site_label(None,True),"Нет записи на сайте")
  self.assertEqual(site_label({"status":"published"},False),"Последнее: Опубликовано")
  self.assertEqual(site_label({"status":"stored"},True),"В архиве сайта")
  local={"old":("checked","Нужна сверка"),"published":("zip","old"),"missing":(None,"ZIP из отчёта не найден")}
  first,retry,terminal,unknown=review_partition(local,local,set(),{"published":{"status":"published"}},False)
  self.assertEqual((first,retry,terminal,unknown),(set(),set(),{"published"},{"old"}))

 def test_site_badge_remains_separate_from_legacy_reason(self):
  ui=self.make();ui.batch.legacy["old"]=("zip","Требует проверки ASR: подробная причина")
  ui.remote["old"]={"status":"published"}
  ui.show_detail("old")
  self.assertEqual(ui.label("old"),"Требует проверки ASR: подробная причина")
  self.assertEqual(ui.site("old"),"Опубликовано")
  self.assertIn("На сайте: Опубликовано",ui.item_detail.value)
  self.assertIn("подробная причина",ui.item_detail.value)
  ui.remote_checked_at-=100
  self.assertEqual(ui.site("old"),"Последнее: Опубликовано")

 def test_exact_different_archive_is_not_claimed_to_be_published(self):
  remote={"revisions":[{"status":"published","zip_sha":"sha1","asset_id":"one"},{"status":"stored","zip_sha":"sha2","asset_id":"two"}]}
  self.assertEqual(site_states(remote),{"published","stored"})
  self.assertEqual(site_label(remote,True,"sha2"),"В архиве сайта")
  self.assertIn("Другая/неясная версия",site_label(remote,True,"sha3"))

 def test_separate_bulk_buttons_preserve_existing_manual_selection(self):
  ui=self.make();ui.visible=["never","held","active","published","missing"]
  ui.batch.legacy={vid:("zip","hold") for vid in ui.visible}
  ui.batch.legacy["missing"]=(None,"Исходный ZIP из отчёта не найден")
  ui.batch.review_attempted={"held"}
  ui.remote={"active":{"status":"dot_taken"},"published":{"status":"published"}}
  ui.batch.review_selection={"manually-picked"}
  ui.select_all_eligible_reviews()
  self.assertEqual(ui.batch.review_selection,{"manually-picked","never"})
  ui.select_retries()
  self.assertEqual(ui.batch.review_selection,{"manually-picked","never","held","active"})
  ui.offline=True
  ui.select_all_eligible_reviews();ui.select_retries()
  self.assertEqual(ui.batch.review_selection,{"manually-picked","never","held","active"})

 def test_when_site_becomes_published_in_dialog_do_not_start(self):
  ui=self.make()
  ui.batch.freeze_reviews=lambda:[("id","archive","sha","run")]
  def confirm(*a,**kw):
   ui.remote["id"]={"status":"published"}
   return True
  with patch("ready.messagebox.askokcancel",side_effect=confirm,create=True),patch("ready.threading.Thread",side_effect=AssertionError("must not launch")):
   ui.begin_review()
  self.assertIsNone(ui.review_stop)
  self.assertIn("публикации",ui.note.value)

 def test_historical_hold_preserves_attempt_marker_after_new_run(self):
  x=fixtures.LegacyReviewHandoffTests();x.setUp();self.addCleanup(x.doCleanups)
  archive.save(x.root/"reports"/"20261220-224156-051437.json",archive.read(x.snapshot))
  b=Batch(x.data);b.update();b.review_selection={fixtures.VID}
  review_selected(x.root,b.run_id,b.freeze_reviews(),x.stop,lambda *_:None,
                  lambda *a,**kw:dict(status="review_required",reason="Предыдущая проверка выявила спорную реплику"))
  archive.save(x.snapshot,dict(started="new",ids=["Yexample000"],results={}))
  b=Batch(x.data);b.update()
  self.assertIn(fixtures.VID,b.review_attempted)
  self.assertEqual(b.legacy[fixtures.VID][0],x.old)
  groups=review_partition(b.legacy,b.legacy,b.review_attempted,{fixtures.VID:{"status":"published"}},True)
  self.assertEqual(groups,(set(),set(),{fixtures.VID},set()))

if __name__=="__main__":unittest.main()
