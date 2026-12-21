import json, pathlib, threading, unittest
from unittest.mock import patch
import archive, asr_preflight, folders, mentor
from ready import (Batch,approved_catalog_archive,receipt_path,review_progress_form,review_selected,
                   write_review_progress,legacy_review_lock,run_graph)
import test_ready_legacy_integration as fixture

VID=fixture.VID
def report(root,n,data):
 p=root/"reports"/f"20261220-2200{n:02d}-000001.json"
 archive.save(p,data)
 return p

class Durable(unittest.TestCase):
 def setup_case(self):
  x=fixture.LegacyReviewHandoffTests()
  x.setUp();self.addCleanup(x.doCleanups)
  return x
 def first_archive(self,x):
  data=json.loads(x.snapshot.read_text('utf8')); p=report(x.root,0,data)
  return data,p
 def next_run(self,x,ids=()):
  archive.save(x.snapshot,dict(started="new",ids=list(ids) or ["Qstuvwxyz01"],results={},complete=False))
 def check(self,x,b):
  return review_selected(x.root,b.run_id,b.freeze_reviews(),x.stop,lambda *_:None,x.runner)
 def test_recheck_once_survives_pause_resume_restart_and_alias_without_rewrite(self):
  x=self.setup_case(); data,hist=self.first_archive(x)
  self.assertEqual(self.check(x,x.batch),{VID:"Готов к передаче"})
  original_calls=len(x.calls); r0=receipt_path(x.old).read_bytes(); h0=hist.read_bytes()
  derived=approved_catalog_archive(x.root,VID)
  self.next_run(x)
  restart=Batch(x.data);restart.update()
  self.assertEqual(restart.ready[VID][0],derived);self.assertFalse(restart.review_selection)
  new_alias=dict(data,started="another run same parent")
  archive.save(x.snapshot,new_alias)
  restart.update()
  self.assertEqual(restart.ready[VID][0],derived)
  self.assertEqual(len(x.calls),original_calls)
  self.assertEqual(receipt_path(x.old).read_bytes(),r0)
  self.assertEqual(hist.read_bytes(),h0)
  self.assertEqual(asr_preflight.digest(x.old),x.parent_sha)
 def test_historical_unprepared_selection_survives_and_proves_same_parent(self):
  x=self.setup_case(); data,hist=self.first_archive(x)
  self.next_run(x)
  b=Batch(x.data);b.update();self.assertEqual(b.legacy[VID][0],x.old)
  b.review_selection.add(VID)
  self.assertEqual(self.check(x,b),{VID:"Готов к передаче"})
  fresh=Batch(x.data);fresh.update()
  self.assertIn(VID,fresh.ready)
  self.assertEqual(x.calls[0][0],x.old)
 def test_replacement_or_conflicting_copies_do_not_promote(self):
  x=self.setup_case(); data,hist=self.first_archive(x)
  self.assertEqual(self.check(x,x.batch),{VID:"Готов к передаче"})
  derived=approved_catalog_archive(x.root,VID)
  x.old.write_bytes(x.old.read_bytes()+b"changed")
  self.next_run(x)
  self.assertIsNone(approved_catalog_archive(x.root,VID))
  # Neither Mentor path reaches even a mocked send.
  with patch.object(mentor,"send",side_effect=AssertionError("must not transmit")):
   for kw in ({},{"completed":(derived,{"zip":derived.name})}):
    with self.assertRaises(mentor.TransferError):mentor.upload("test-only",x.data,x.item,**kw)
 def test_fresh_catalog_99_plus_79_and_original_ordered_history(self):
  x=self.setup_case()
  ids=[f"{i:011d}" for i in range(178)]
  items=[dict(video_id=v,title="Fixture",reason=None,duration_sec=6,index=i+1) for i,v in enumerate(ids)]
  x.data["items"]=items
  records=[]
  for ix in (0,1):
   seq=items[:99] if ix==0 else items[99:]
   rows={}
   for item in seq:
    v=item["video_id"]; d=x.root/v;d.mkdir()
    p=d/(v+"_ASR.zip")
    aud=d/(v+".m4a");aud.write_bytes(b"fixture")
    fixture.legacy(p,aud,[fixture.row(fixture.word(' שלום',1,2))])
    sha=asr_preflight.digest(p)
    asr_preflight.proof_path(p).write_text(json.dumps(dict(schema_version=1,status="ready",archive_sha256=sha)),encoding='utf-8')
    rows[v]=dict(status="done",zip=p.name,folder=d.name,preflight_archive_sha256=sha)
   data=dict(started="fixture-run-"+str(ix),ids=[a["video_id"] for a in seq],complete=ix!=0,results=rows)
   records.append((data,report(x.root,ix,data)))
  archive.save(x.snapshot,records[1][0])
  b=Batch(x.data);b.update()
  self.assertEqual(len(b.ready),178)
  self.assertEqual(set(b.ready),set(ids))
  self.assertFalse(b.selection);self.assertFalse(b.review_selection)
 def test_future_runner_journal_distinguishes_active_from_stale(self):
  x=self.setup_case(); self.first_archive(x)
  # Retained without a live mutex: stale progress reports counts, not activity.
  write_review_progress(x.root,dict(schema_version=1,state="running",checked=4,held=3,ready=1))
  self.assertFalse(review_progress_form(x.root)[0])
  active=[]
  def worker(*args,**kw):
   a,p=review_progress_form(x.root);active.append((a,p["target_video_id"]))
   return x.runner(*args,**kw)
  b=Batch(x.data);b.update();b.review_selection={VID}
  res=review_selected(x.root,b.run_id,b.freeze_reviews(),x.stop,lambda *_:None,worker)
  self.assertEqual(res,{VID:"Готов к передаче"});self.assertEqual(active,[(True,VID)])
  a,p=review_progress_form(x.root);self.assertFalse(a)
  self.assertEqual((p["state"],p["checked"],p["held"],p["ready"]),("completed",1,0,1))
 def test_historical_hold_reason_persists_no_false_ready(self):
  x=self.setup_case();self.first_archive(x)
  def runner(*_,**kw):return dict(status="review_required",reason="Остался пропуск реплики")
  b=Batch(x.data);b.update();b.review_selection={VID}
  review_selected(x.root,b.run_id,b.freeze_reviews(),x.stop,lambda *_:None,runner)
  self.next_run(x);b=Batch(x.data);b.update()
  self.assertEqual(b.legacy[VID],(x.old,"Остался пропуск реплики"))
  self.assertNotIn(VID,b.ready)
 def test_matching_existing_archive_never_uploaded_again_or_assigned(self):
  x=self.setup_case();self.first_archive(x);self.check(x,x.batch);p=approved_catalog_archive(x.root,VID)
  with patch.object(mentor,"send",side_effect=AssertionError("network denied")):
   old={VID:dict(asset_id="already",zip_sha=asr_preflight.digest(p),status="published")}
   self.assertEqual(mentor.upload("test",x.data,x.item,receipts=old)["asset_id"],"already")
   self.assertFalse(mentor.transfer_batch("test",x.data,[x.item],"assign",lambda *_:None,receipts=old)[2])
   old[VID]["zip_sha"]="f"*64
   with self.assertRaises(mentor.TransferError):mentor.upload("test",x.data,x.item,receipts=old)

 def test_legacy_derivative_cannot_be_adopted_by_unpinned_or_pinned_auto(self):
  x=self.setup_case();self.first_archive(x);self.check(x,x.batch)
  p=approved_catalog_archive(x.root,VID);self.assertIsNotNone(p)
  self.assertIsNone(mentor.pending_auto_path(x.root,VID))
  self.assertIsNone(mentor.pending_auto_path(x.root,dict(video_id=VID,archive_sha256=asr_preflight.digest(p),source_kind="first_asr")))
  self.assertIsNone(mentor.pending_auto_path(x.root,dict(video_id=VID,archive_sha256="f"*64)))
 def test_auto_accepts_exact_nonlegacy_only_and_rejects_bad_pin(self):
  x=self.setup_case()
  p=x.old
  sha=asr_preflight.digest(p)
  asr_preflight.proof_path(p).write_text(json.dumps(dict(schema_version=1,status="ready",archive_sha256=sha)),encoding='utf-8')
  self.assertEqual(mentor.pending_auto_path(x.root,dict(video_id=VID,archive_sha256=sha,source_kind="first_asr")),p)
  self.assertIsNone(mentor.pending_auto_path(x.root,dict(video_id=VID,archive_sha256="f"*64)))
 def test_remote_multiple_revisions_are_exact_and_order_independent(self):
  x=self.setup_case();self.first_archive(x);self.check(x,x.batch);p=approved_catalog_archive(x.root,VID)
  sig=asr_preflight.digest(p)
  rows=[dict(video_id=VID,asset_id="exact",zip_sha=sig,status="stored"),
        dict(video_id=VID,asset_id="other",zip_sha="f"*64,status="published")]
  for order in (rows,list(reversed(rows))):
   remote=mentor.group_receipts(order)
   with patch.object(mentor,"send",side_effect=AssertionError("must not send duplicate")):
    self.assertEqual(mentor.upload("mock",x.data,x.item,receipts=remote)["asset_id"],"exact")
    self.assertFalse(mentor.transfer_batch("mock",x.data,[x.item],"assign",lambda *_:None,receipts=remote)[2])
 def test_safe_diagnostic_label_survives_restart_without_becoming_ready(self):
  x=self.setup_case(); self.first_archive(x)
  fake_id="a"*16+"-"+"b"*32
  def runner(*_,**kw):
   return dict(status="review_required",reason="Спорная реплика",diagnostic_id=fake_id,diagnostic_status="saved_local")
  b=Batch(x.data);b.update();b.review_selection={VID}
  review_selected(x.root,b.run_id,b.freeze_reviews(),x.stop,lambda *_:None,runner)
  self.next_run(x);fresh=Batch(x.data);fresh.update()
  self.assertNotIn(VID,fresh.ready)
  self.assertEqual(fresh.legacy[VID][1],"Спорная реплика · Диагностика сохранена на ПК")
  hold=json.loads(x.old.with_name(x.old.name+".legacy-hold.json").read_text('utf8'))
  self.assertEqual(hold["diagnostic_id"],fake_id)
  self.assertNotIn(fake_id,fresh.legacy[VID][1])
if __name__=="__main__":unittest.main()
