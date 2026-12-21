import json,re,time,unittest
from unittest.mock import patch
import mentor
import test_ready_legacy_integration as fixture

READY="mb_"+"c"*32
class ClientHandoff(unittest.TestCase):
 def setUp(self):
  self.x=fixture.LegacyReviewHandoffTests();self.x.setUp();self.addCleanup(self.x.doCleanups)
  self.api=[];self.cap=True;self.revoked=False
  self.ids=["alpha","beta"]
 def call(self,action,ids=None,mode="assign",token="mock"):
  def fake(_token,method,body):
   self.api.append((method,dict(body)))
   if method=="status":
    if self.revoked:raise mentor.TransferError("revoked")
    return {"ok":True,"items":[],"capabilities":{"handoff_operation_v1":self.cap}}
   return action(method,body)
  with patch.object(mentor,"send",side_effect=fake):
   return mentor.handoff_once(token,self.x.data,list(ids or self.ids),mode)
 def posts(self):return [(m,b) for m,b in self.api if m!="status"]
 def ledger(self):return next((self.x.root/".mentor-handoff").glob("*.json"))
 def record(self):return json.loads(self.ledger().read_text('utf-8'))
 def test_lost_keyed_request_reuses_exact_bytes_key_and_returns_original(self):
  def lost(method,body):
   self.assertEqual(method,"handoff-v1")
   self.assertEqual(self.record()["operation_id"],body["operation_id"])
   self.assertEqual(self.record()["request"]["ids"],self.ids)
   raise TimeoutError("lost")
  with self.assertRaises(mentor.TransferError):
   self.call(lost)
  self.assertEqual(self.call(lambda m,b:{"batch_id":READY,"replayed":True}),READY)
  requests=self.posts()
  self.assertEqual(len(requests),2);self.assertEqual(requests[0],requests[1])
  self.assertRegex(requests[0][1]["operation_id"],r"^h1_\d{13}_[a-f0-9]{32}$")
 def test_downgrade_after_uncertain_key_never_uses_legacy_endpoint(self):
  with self.assertRaises(mentor.TransferError):
   self.call(lambda m,b:(_ for _ in ()).throw(TimeoutError()))
  self.cap=False
  with self.assertRaises(mentor.TransferError):
   self.call(lambda *_:self.fail("POST after downgrade"))
  self.assertEqual([m for m,b in self.posts()],["handoff-v1"])
 def test_404_or_missing_keyed_replayed_flag_never_creates_new_key(self):
  def older(m,b):
   self.assertEqual(m,"handoff-v1")
   return {"batch_id":READY}
  with self.assertRaises(mentor.TransferError):self.call(older)
  first=self.record()["operation_id"]
  self.assertEqual(self.record()["state"],"pending_or_unknown")
  with self.assertRaises(mentor.TransferError):
   self.call(lambda m,b:(_ for _ in ()).throw(mentor.TransferError("404")))
  self.assertEqual(self.record()["operation_id"],first)
  self.assertTrue(all(m=="handoff-v1" and r["operation_id"]==first for m,r in self.posts()))
 def test_changed_order_pairing_and_revocation_are_no_send(self):
  with self.assertRaises(mentor.TransferError):
   self.call(lambda m,b:(_ for _ in ()).throw(TimeoutError()))
  for args in (dict(ids=["beta","alpha"]),dict(token="other")):
   with self.assertRaises(mentor.TransferError):self.call(lambda *_:self.fail("payload changed"),**args)
  self.revoked=True
  with self.assertRaises(mentor.TransferError):
   self.call(lambda *_:self.fail("revoked device"))
  self.assertEqual(len(self.posts()),1)
 def test_terminal_server_conflict_or_expiry_quarantines_key(self):
  for n,code in enumerate(("MENTOR_HANDOFF_CONFLICT","MENTOR_HANDOFF_EXPIRED")):
   ids=["alpha",str(n)]
   with self.assertRaises(mentor.TransferError) as caught:
    self.call(lambda m,b:(_ for _ in ()).throw(mentor.TransferError("stop",code=code)),ids=ids)
   self.assertEqual(caught.exception.code,code)
   with self.assertRaises(mentor.TransferError):
    self.call(lambda *_:self.fail("terminal operation repeated"),ids=ids)
  self.assertEqual(len(self.posts()),2)
 def test_legacy_ambiguous_ledger_never_retried_after_upgrade(self):
  self.cap=False
  with self.assertRaises(mentor.TransferError):
   self.call(lambda m,b:(_ for _ in ()).throw(TimeoutError()))
  self.assertNotIn("operation_id",self.posts()[0][1]);self.assertEqual(self.posts()[0][0],"handoff")
  row=self.record();row["schema_version"]=1;row.pop("operation_id");row.pop("request")
  self.ledger().write_text(json.dumps(row),encoding="utf-8")
  self.cap=True
  with self.assertRaises(mentor.TransferError):
   self.call(lambda *_:self.fail("no trusted operation ID"))
  self.assertEqual(len(self.posts()),1)
 def test_stale_key_never_posts_again_even_with_capability(self):
  with self.assertRaises(mentor.TransferError):
   self.call(lambda m,b:(_ for _ in ()).throw(TimeoutError()))
  row=self.record();prior=row["operation_id"]
  row["operation_id"]=re.sub(r"h1_\d{13}_",f"h1_{int((time.time()-86401)*1000):013d}_",prior)
  self.ledger().write_text(json.dumps(row),encoding="utf-8")
  with self.assertRaises(mentor.TransferError):self.call(lambda *_:self.fail("expired key"))
  self.assertEqual(len(self.posts()),1)
 def test_preflight_revoked_does_not_reserve_or_post(self):
  self.revoked=True
  with self.assertRaises(mentor.TransferError):self.call(lambda *_:self.fail("revoked"))
  self.assertEqual(self.posts(),[])
  self.assertFalse(list((self.x.root/".mentor-handoff").glob("*.json")))
if __name__=="__main__":unittest.main()
