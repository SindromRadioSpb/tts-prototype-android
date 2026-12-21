import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import contextlib

import targeted_desktop as d
import targeted_revision as t
import revision_runner as rr


class DesktopTargetedTests(unittest.TestCase):
    def setUp(self):
        self.vid="22IN4a3bWmc";self.pid="playlist-12345678";self.did="device-123456789";self.rid="request-123456789012"
        self.scope=[{"parent_row_index":1,"issue_code":"duplicate","before_row_sha256":"a"*64},
                    {"parent_row_index":2,"issue_code":"duplicate","before_row_sha256":"b"*64}]
        self.binding={"video_id":self.vid,"parent_archive_sha256":"c"*64,"source_audio_sha256":"d"*64,"pcm_sha256":"e"*64,"sample_rate":16000,"sample_count":160000}
        self.plan={"schema":t.PLAN,"binding":self.binding,"source_rows":self.scope}
        self.meta={"playlist_id":self.pid,"video_id":self.vid,"sha256":self.binding["parent_archive_sha256"]}
    def status(self,cap=True,items=None):
        return lambda *a,**k:{"ok":True,"items":items or [],"capabilities":{d.CAPABILITY:cap},"device_id":self.did}
    def test_missing_capability_closed(self):
        self.assertFalse(d.fresh_status("token",self.pid,self.vid,send=self.status(False))["eligible"])
        remote=[{"video_id":self.vid,"status":"published"}]
        self.assertFalse(d.fresh_status("token",self.pid,self.vid,send=self.status(True,remote))["eligible"])
        self.assertTrue(d.fresh_status("token",self.pid,self.vid,send=self.status())["eligible"])
    def test_registration_exact_meta(self):
        reg={"request_id":self.rid,"status":"requested","meta":self.meta,"scope":self.scope}
        self.assertEqual(d.verify_registration(reg,self.rid,self.pid,self.vid,self.plan),reg)
        for bad in [dict(reg,scope=[]),dict(reg,meta=dict(self.meta,sha256="0"*64)),dict(reg,status="admitted")]:
            with self.assertRaises(rr.RevisionError):d.verify_registration(bad,self.rid,self.pid,self.vid,self.plan)
        stored=dict(reg,status="source_stored",parent={k:v for k,v in self.binding.items() if k!="video_id"})
        self.assertEqual(d.verify_registration(stored,self.rid,self.pid,self.vid,self.plan),stored)
        with self.assertRaises(rr.RevisionError):d.verify_registration(dict(stored,parent={}),self.rid,self.pid,self.vid,self.plan)
    def test_registration_draft_no_credentials(self):
        playlist={"playlist_id":self.pid,"title":"test","channel":"test channel"}
        item={"video_id":self.vid,"title":"title","duration_sec":60,"index":7}
        a=d.registration_draft(playlist,item,self.plan,self.did)
        self.assertEqual(a,d.registration_draft(playlist,item,self.plan,self.did))
        self.assertEqual(a["meta"]["position"],7);self.assertEqual(a["device_id"],self.did)
        self.assertNotIn("token",json.dumps(a))
    def test_specific_reviewer_registration(self):
        playlist={"playlist_id":self.pid,"title":"test","channel":"test channel"}
        item={"video_id":self.vid,"title":"title","duration_sec":60,"index":7}
        a=d.registration_draft(playlist,item,self.plan,self.did,reviewer_id="editor:abc123")
        self.assertEqual(a["review_mode"],"editorial_model_review")
        self.assertEqual(a["reviewer_id"],"editor:abc123")
        self.assertNotEqual(a["request_id"],d.registration_draft(playlist,item,self.plan,self.did)["request_id"])
        for reviewer in ("editor:*","editor:","any","editor:abc def"):
            with self.assertRaises(rr.RevisionError):d.registration_draft(playlist,item,self.plan,self.did,reviewer_id=reviewer)
    def test_native_preview_exact(self):
        o={"id":"full-v3-00","method":"full-v3","window_start_sample":32000,
           "raw_payload_json":json.dumps({"segments":[{"start":.5,"end":1.5,"text":"שלום","words":[]}]})}
        v=d.observations_preview([o]);self.assertEqual((v[0]["start"],v[0]["end"]),(2.5,3.5))
        op=d.operation(self.plan,[o],"dedup",retain_row=1)[0]
        self.assertEqual(op["retain_row"],1);self.assertEqual(op["replacement"],[])
        self.assertEqual(op["source_rows"],[1,2])
    def test_ctc_text_only_cannot_be_timing(self):
        o={"id":"gigaam-he-ctc-00","method":"gigaam-he-ctc","window_start_sample":32000,
           "window_end_sample":64000,"raw_payload_json":json.dumps({"text":"שלום"})}
        item=d.observations_preview([o])[0]
        self.assertIsNone(item["segment_index"])
        self.assertEqual(item["text"],"שלום")
        with self.assertRaises(rr.RevisionError):d.operation(self.plan,[o],"replace",replacement=[item])
    def test_no_transfer_before_capability(self):
        with tempfile.TemporaryDirectory() as z:
            root=Path(z);a=root/"audio";p=root/"zip";out=d.attempt_path(root,self.vid,self.plan)
            calls=[]
            with patch.object(d.revisions,"guard",return_value=contextlib.nullcontext()):
                with self.assertRaises(rr.RevisionError):
                    d.stage_first_ingress("token",self.pid,root,a,p,self.vid,self.plan,out,self.rid,
                                          send=self.status(False),call=lambda *x:calls.append(x))
            self.assertEqual(calls,[])
    def test_evidence_only_routes(self):
        with tempfile.TemporaryDirectory() as z:
            root=Path(z);a=root/"audio";p=root/"parent.zip";p.write_bytes(b"parent")
            self.binding["parent_archive_sha256"]=hashlib.sha256(b"parent").hexdigest()
            self.meta["sha256"]=self.binding["parent_archive_sha256"]
            out=d.attempt_path(root,self.vid,self.plan);out.mkdir(parents=True)
            (out/"observations-complete.json").write_text("{}")
            e={"schema":t.SCHEMA,**self.binding,"operations":[],"observations":[]}
            (out/"targeted-evidence.json").write_text(json.dumps(e))
            base={"request_id":self.rid,"status":"requested","meta":self.meta,"scope":self.scope}
            bound={k:v for k,v in self.binding.items() if k!="video_id"}
            stored=dict(base,status="source_stored",parent=bound)
            staged=dict(stored,status="staged",candidate_sha256="f"*64,evidence_sha256=t.object_sha(e),review_status="pending")
            calls=[]
            def call(token,rid,action="",payload=None):
                calls.append(action)
                if action=="source":self.assertEqual(payload,b"parent");return stored
                if action=="evidence":self.assertEqual(payload,e);return staged
                return base
            with patch.object(d.revisions,"guard",return_value=contextlib.nullcontext()),patch.object(t,"bound_parent",return_value=(self.binding,[])),patch.object(t,"check_plan"),patch.object(t,"run_complete_observations",return_value=[]),patch.object(t,"make_envelope",return_value=e),patch.object(rr,"atomic_new_json",side_effect=lambda p,x:p.write_text(json.dumps(x))):
                v=d.stage_first_ingress("token",self.pid,root,a,p,self.vid,self.plan,out,self.rid,
                                          send=self.status(),call=call)
            self.assertEqual(v,staged);self.assertEqual(calls,["","source","evidence"])
            self.assertTrue((out/"first-ingress-receipt.json").exists())
if __name__=="__main__":unittest.main()
