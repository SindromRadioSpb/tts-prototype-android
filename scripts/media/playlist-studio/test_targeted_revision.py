import json
import tempfile
import unittest
from pathlib import Path

import targeted_revision as t
import revision_runner as rr


class TargetedEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.bound={"video_id":"22IN4a3bWmc","sample_count":160000,"sample_rate":16000}
        self.rows=[{"start":1.0,"end":2.5,"text":" a"},{"start":1.5,"end":2.5,"text":" a"}]
        self.scope=[{"parent_row_index":i,"before_row_sha256":t.object_sha(r),"issue_code":"duplicate"}
                    for i,r in enumerate(self.rows)]
        self.span={"window_start_sample":0,"window_end_sample":64000}
        self.plan={"schema":t.PLAN,"binding":self.bound,"source_rows":self.scope,"spans":[self.span]}
        self.raw=[{"start":1.0,"end":2.5,"text":" a","words":[{"start":1.0,"end":2.5,"word":" a","probability":0.8}]}]
        self.ob=[t.observation(name,0,self.span,self.raw,{},"a"*64,prof[2]) for name,prof in t.PROFILES.items()]
        self.op={"operation_id":"nested","kind":"dedup","source_rows":[0,1],"retain_row":0,
                 "replacement":[],"evidence_refs":[x["id"] for x in self.ob]}

    def test_canonical_js(self):
        self.assertEqual(t.canonical({"z":1.0,"b":-0.0,"e":[1e-7,1e-6,1e20,1e21]}),
                         '{"b":0,"e":[1e-7,0.000001,100000000000000000000,1e+21],"z":1}')
        with self.assertRaises(rr.RevisionError):t.canonical(float("nan"))

    def test_bound_plan(self):
        self.assertEqual(t.check_plan(self.plan,self.bound,self.rows),[0,1])
        bad=dict(self.plan,binding=dict(self.bound,sample_count=123))
        with self.assertRaises(rr.RevisionError):t.check_plan(bad,self.bound,self.rows)

    def test_row_hash_and_scope(self):
        for scope in [[dict(self.scope[0],before_row_sha256="a"*64),self.scope[1]],
                      [self.scope[0],self.scope[0]],[self.scope[1],self.scope[0]]]:
            with self.assertRaises(rr.RevisionError):t.check_plan(dict(self.plan,source_rows=scope),self.bound,self.rows)

    def test_spans(self):
        for spans in [[dict(window_start_sample=0,window_end_sample=100)],
                      [self.span,self.span],
                      [dict(window_start_sample=-1,window_end_sample=100)]]:
            with self.assertRaises(rr.RevisionError):t.check_plan(dict(self.plan,spans=spans),self.bound,self.rows)

    def test_full_coverage_gap_boundaries(self):
        rows=[{"start":0,"end":30},{"start":39,"end":59},{"start":61,"end":70}]
        result=t.coverage_spans(rows,80*t.RATE,[])
        self.assertEqual(result,[{"window_start_sample":0,"window_end_sample":59*t.RATE},
                                 {"window_start_sample":59*t.RATE,"window_end_sample":80*t.RATE}])
        with self.assertRaises(rr.RevisionError):
            t.coverage_spans([{"start":0,"end":61}],80*t.RATE,[])
    def test_observation_pins(self):
        for x,(name,prof) in zip(self.ob,t.PROFILES.items()):
            self.assertEqual(t.verify_observation(x,name,0,self.span),x)
            for y in [dict(x,raw_payload_json="{}"),dict(x,asset_sha256={}),dict(x,window_end_sample=1)]:
                with self.assertRaises(rr.RevisionError):t.verify_observation(y,name,0,self.span)

    def test_explicit_envelope_idempotent(self):
        with tempfile.TemporaryDirectory() as d:
            e=t.make_envelope(self.plan,self.ob,[self.op],d)
            self.assertEqual(e,t.make_envelope(self.plan,self.ob,[self.op],d))
            self.assertEqual(json.loads((Path(d)/"targeted-evidence.json").read_text(encoding="utf8")),e)
            with self.assertRaises(rr.RevisionError):
                t.make_envelope(self.plan,self.ob,[dict(self.op,operation_id="different")],d)

    def test_editorial_display_only(self):
        plan=dict(self.plan,source_rows=[dict(self.scope[0],issue_code="lexical")])
        op={"operation_id":"editorial","kind":"editorial","source_rows":[0],"replacement":[],
            "classification":"lexical_observed","display_text":"שלום","word_refs":[{"observation_id":"full-v3-00","segment_index":0,"word_index":0}],
            "evidence_refs":[x["id"] for x in self.ob]}
        with tempfile.TemporaryDirectory() as d:
            e=t.make_envelope(plan,self.ob,[op],d)
            self.assertEqual(e["operations"][0]["replacement"],[])
            self.assertEqual(e["operations"][0]["display_text"],"שלום")
        with tempfile.TemporaryDirectory() as d:
            e=t.make_envelope(plan,self.ob,[dict(op,word_refs=[])],d)
            self.assertEqual(e["operations"][0]["word_refs"],[])
        for bad in [dict(op,word_refs=[{"observation_id":"full-v3-00","segment_index":0,"word_index":100}]),
                    dict(op,replacement=[{"observation_id":"full-v3-00","segment_index":0}])]:
            with tempfile.TemporaryDirectory() as d:
                with self.assertRaises(rr.RevisionError):t.make_envelope(plan,self.ob,[bad],d)
    def test_editorial_model_review_proposal_only(self):
        plan=dict(self.plan,source_rows=[dict(self.scope[0],issue_code="lexical")])
        op={"operation_id":"model-editorial","kind":"editorial","source_rows":[0],"replacement":[],
            "classification":"editorial_model_review","editorial_kind":"phonetic_spelling","display_text":"שלום",
            "evidence_refs":[x["id"] for x in self.ob]}
        with tempfile.TemporaryDirectory() as d:
            e=t.make_envelope(plan,self.ob,[op],d)
            self.assertEqual(e["operations"][0]["editorial_kind"],"phonetic_spelling")
            self.assertNotIn("review",e["operations"][0])
        for bad in [dict(op,editorial_kind="invent"),dict(op,review={"pass":True}),dict(op,word_refs=[{"observation_id":"full-v3-00","segment_index":0,"word_index":0}])]:
            with tempfile.TemporaryDirectory() as d:
                with self.assertRaises(rr.RevisionError):t.make_envelope(plan,self.ob,[bad],d)
    def test_no_fake_review_or_ref(self):
        with tempfile.TemporaryDirectory() as d:
            for op in (dict(self.op,review={"human":True}),dict(self.op,evidence_refs=["fake"]),
                       dict(self.op,source_rows=[0]),dict(self.op,replacement=[{"observation_id":"full-v3-00","segment_index":99}])):
                with self.assertRaises(rr.RevisionError):t.make_envelope(self.plan,self.ob,[op],d)
            self.assertFalse((Path(d)/"targeted-evidence.json").exists())


if __name__=="__main__":unittest.main()
