import contextlib,json,pathlib,threading,unittest
from unittest.mock import patch
import archive,asr_preflight,mentor
from ready import approved_catalog_archive
import test_ready_legacy_integration as fixture
from test_ready_history import report
VID=fixture.VID

class Transfers(unittest.TestCase):
 def setup_case(self):
  x=fixture.LegacyReviewHandoffTests();x.setUp(); self.addCleanup(x.doCleanups)
  return x
 def test_reuse_not_fresh_explicit_event(self):
  x=self.setup_case(); x.orphan.unlink(); seen=[]
  def never(*_):
   self.fail("no model or provider for reused ZIP")
  with patch.object(archive,"acquire",return_value=x.audio),patch.object(archive,"archived",return_value=x.old.name), \
       patch.object(asr_preflight,"verified_archive",return_value=True),patch.object(archive,"gpu_batch",side_effect=never), \
       patch.object(asr_preflight,"fetch",side_effect=never):
   run=archive.process(x.data,[VID],"audio",True,threading.Event(),lambda *event:seen.append(event))
  self.assertEqual(run["results"][VID]["archive_origin"],"reused")
  self.assertTrue(any(event[1]=="done" for event in seen))
  self.assertFalse(any(event[1]=="fresh_asr" for event in seen))
 def test_true_new_zip_emits_exact_fresh_pin_once(self):
  x=self.setup_case(); x.orphan.unlink(); seen=[];sha="b"*64
  @contextlib.contextmanager
  def gpu(*_):
   yield lambda *_: dict(zip=x.old.name,words=2,preflight_status="ready",preflight_archive_sha256=sha)
  with patch.object(archive,"acquire",return_value=x.audio),patch.object(archive,"archived",return_value=None), \
       patch.object(asr_preflight,"fetch",return_value={"state":"ok"}),patch.object(archive,"gpu_batch",gpu):
   run=archive.process(x.data,[VID],"audio",True,threading.Event(),lambda *event:seen.append(event))
  self.assertEqual(run["results"][VID]["archive_origin"],"new_asr")
  self.assertEqual([event for event in seen if event[1]=="fresh_asr"],[(VID,"fresh_asr",sha)])
 def test_auto_swap_after_path_pin_cannot_send_other_bytes(self):
  x=self.setup_case(); sha=x.parent_sha
  proof_path=asr_preflight.proof_path(x.old)
  def pin(p,h):
   proof_path.write_text(json.dumps(dict(schema_version=1,status="ready",archive_sha256=h)),encoding='utf-8')
  pin(x.old,sha)
  folder=x.root/"temporary-replacement";folder.mkdir()
  tmp=folder/x.old.name
  fixture.legacy(tmp,x.audio,[fixture.row(fixture.word(" בית",1,2))])
  changed=tmp.read_bytes()
  read_bytes=pathlib.Path.read_bytes
  def swapped(path):
   if path==x.old:
    # Race after all path, current-history, and proof readiness checks,
    # but before exact bytes are held by the sender.
    x.old.write_bytes(changed);pin(x.old,asr_preflight.digest(x.old))
   return read_bytes(path)
  with patch.object(pathlib.Path,"read_bytes",swapped),patch.object(mentor,"send",side_effect=AssertionError("wrong bytes sent")) as send:
   with self.assertRaisesRegex(mentor.TransferError,"Содержимое ASR"):
    mentor.upload("mock",x.data,x.item,completed=(x.old,{"auto_archive_sha256":sha}))
   send.assert_not_called()
 def test_handoff_lost_response_and_reordered_retry_never_send_twice(self):
  x=self.setup_case()
  def fake(_token,method,_body):
   if method=="status":return {"ok":True,"items":[]}
   raise TimeoutError("reply lost")
  with patch.object(mentor,"send",side_effect=fake) as send:
   with self.assertRaises(mentor.TransferError):
    mentor.handoff_once("mock",x.data,["a","b"],"assign")
   with self.assertRaises(mentor.TransferError):
    mentor.handoff_once("mock",x.data,["b","a"],"assign")
   self.assertEqual([x.args[1] for x in send.call_args_list],["status","handoff"])
 def test_confirmed_handoff_reused_and_new_pairing_does_not_adopt(self):
  x=self.setup_case(); expected="mb_"+"f"*32
  def fake(_token,method,_body):
   return {"ok":True,"items":[]} if method=="status" else {"batch_id":expected}
  with patch.object(mentor,"send",side_effect=fake) as send:
   self.assertEqual(mentor.handoff_once("mock",x.data,["a","b"],"course"),expected)
   self.assertEqual(mentor.handoff_once("mock",x.data,["a","b"],"course"),expected)
   with self.assertRaises(mentor.TransferError):
    mentor.handoff_once("other",x.data,["a","b"],"course")
   self.assertEqual([x.args[1] for x in send.call_args_list],["status","handoff","status"])
 def test_identical_verified_copy_reuses_verified_original(self):
  x=self.setup_case(); current=json.loads(x.snapshot.read_text('utf8'));report(x.root,0,current)
  parent=x.old
  original=fixture.review_selected(x.root,x.batch.run_id,x.batch.freeze_reviews(),x.stop,lambda *_:None,x.runner)
  self.assertEqual(original,{VID:"Готов к передаче"})
  derived=approved_catalog_archive(x.root,VID)
  newfolder=x.root/"other";newfolder.mkdir()
  copied=newfolder/parent.name;copied.write_bytes(parent.read_bytes())
  (newfolder/x.audio.name).write_bytes(x.audio.read_bytes())
  archive.save(x.snapshot,dict(started="different",ids=[VID],results={VID:dict(status="done",zip=copied.name,folder=newfolder.name)}))
  self.assertEqual(approved_catalog_archive(x.root,VID),derived)
  self.assertEqual(len(x.calls),1)
 def test_conflicting_pin_cannot_be_rehabilitated_by_later_alias(self):
  import copy
  x=self.setup_case(); current=json.loads(x.snapshot.read_text('utf8'))
  current["results"][VID]["preflight_archive_sha256"]=x.parent_sha
  archive.save(x.snapshot,current)
  other=copy.deepcopy(current)
  other["results"][VID]["preflight_archive_sha256"]="b"*64
  report(x.root,0,current);report(x.root,1,other);report(x.root,2,current)
  batch=fixture.Batch(x.data);batch.update()
  self.assertIsNone(batch.legacy[VID][0]);self.assertNotIn(VID,batch.ready)
if __name__=="__main__":unittest.main()


class BestAvailableTransfers(unittest.TestCase):
 def test_explicit_hold_and_receipt_binding_without_standard_ready(self):
  x=fixture.LegacyReviewHandoffTests();x.setUp();self.addCleanup(x.doCleanups)
  entry=x.batch.freeze_reviews()[0]
  vid,source,digest,ident=entry
  self.assertFalse(asr_preflight.verified_archive(source))
  import ready,source_revision as revisions
  hold=source.with_name(source.name+".legacy-hold.json")
  with patch.object(revisions,"archive_info",return_value={"sha256":digest}):
   with self.assertRaises(mentor.TransferError):mentor.best_available_source(x.root,vid,source,digest,ident)
   hold.write_text(json.dumps(dict(parent_archive_sha256=digest,run_sha256=ready.run_identity(ident),reason="Residual lexical uncertainty")),encoding="utf8")
   a=mentor.best_available_source(x.root,vid,source,digest,ident);self.assertEqual(a["source_review_status"],"review_required")
   self.assertEqual(a["hold_sha256"],asr_preflight.digest(hold));self.assertEqual(a["source_zip_sha256"],digest)
   self.assertEqual(asr_preflight.digest(source),digest);self.assertFalse(asr_preflight.verified_archive(source))
   with patch.object(mentor,"send",return_value={"capabilities":{},"items":[]}) as send:
    result=mentor.transfer_best_available("test",x.data,[x.item],[entry],lambda *_:None);self.assertFalse(result[2]);self.assertEqual(send.call_count,1)
   with patch.object(mentor,"send",return_value={"capabilities":{"best_available_v1":True},"items":[dict(video_id=vid,asset_id="stored",zip_sha=digest,status="published")]}) as send:
    result=mentor.transfer_best_available("test",x.data,[x.item],[entry],lambda *_:None);self.assertFalse(result[2]);self.assertEqual(send.call_count,1)
   hold.write_text(json.dumps(dict(parent_archive_sha256="b"*64,run_sha256=ready.run_identity(ident),reason="Stale")),encoding="utf8")
   with self.assertRaises(mentor.TransferError):mentor.best_available_source(x.root,vid,source,digest,ident)
