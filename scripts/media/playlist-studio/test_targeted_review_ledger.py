import json
import tempfile
import unittest
from pathlib import Path

import targeted_review_ledger as l
import targeted_revision as t
import revision_runner as rr
from targeted_ctc import MODEL,ASSETS

class ReviewLedgerTests(unittest.TestCase):
    def test_gap_union_and_no_inference(self):
        rows=[{"start":1,"end":3},{"start":2,"end":4},{"start":5,"end":6}]
        self.assertEqual(l.gap_spans(rows,7*t.RATE),[(0,t.RATE),(4*t.RATE,5*t.RATE),(6*t.RATE,7*t.RATE)])
    def test_raw_core_vs_context(self):
        windows=[{"core_start":0,"core_end":1,"window_index":0,"model_segments_absolute":[{"words":[{"start":.3,"end":.5,"word":"א"},{"start":1.1,"end":1.2,"word":"ב"}]}]},
                 {"core_start":1,"core_end":2,"window_index":1,"model_segments_absolute":[]}]
        self.assertEqual(len(l.native_core_words(windows,2*t.RATE)),1)
        self.assertEqual([x["core_owned"] for x in l.native_core_words(windows,2*t.RATE,include_context=True)],[True,False])
    def test_exact_clip_binding(self):
        with tempfile.TemporaryDirectory() as z:
            pcm=Path(z)/"pcm"; pcm.write_bytes(b"\0"*64000)
            span={"window_start_sample":0,"window_end_sample":16000}
            sha=l.clip_hash(pcm,0,16000)
            plan={"binding":{"sample_count":16000},"spans":[span],"coverage_spans":[span]}
            native=[{"start":0.2,"end":0.8,"text":"א","words":[]}]
            scoped=[t.observation(name,0,span,native,{},sha,prof[2]) for name,prof in t.PROFILES.items()]
            raw='{"text":"א"}'; o=dict(id="gigaam-he-ctc-00",method="gigaam-he-ctc",model=MODEL,asset_sha256=ASSETS,**span,clip_sha256=sha,raw_payload_json=raw,raw_sha256=t.sha_bytes(raw.encode("utf8")))
            scoped.append(o);full=[dict(o,id="gigaam-he-ctc-coverage-00")]
            self.assertEqual(len(l.verify_observations(pcm,plan,scoped,full)),3)
            with self.assertRaises(rr.RevisionError):l.verify_observations(pcm,plan,scoped,[dict(full[0],clip_sha256="0"*64)])
            with self.assertRaises(rr.RevisionError):l.verify_observations(pcm,plan,scoped[:-1],full)
if __name__=="__main__":unittest.main()
