"""Regression against existing real exact ASR artifacts, no GPU or publication."""
import json
import pathlib
import shutil
import tempfile
import threading
import unittest
from unittest.mock import patch
import os,dataclasses
import revision_runner as r

FIXTURE=os.environ.get("LP_ASR_REVISION_TEST_FIXTURE")

@unittest.skipUnless(FIXTURE,"Set LP_ASR_REVISION_TEST_FIXTURE to an authorized local fixture JSON")
class RealProofTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        spec=json.loads(pathlib.Path(FIXTURE).read_text(encoding="utf8"))
        cls.vid=spec["video_id"];cls.parent=pathlib.Path(spec["parent"])
        cls.source=cls.parent.with_name(cls.vid+'.m4a')
        cls.bound=r.identity(cls.source,cls.parent,cls.vid,r.FULL_PROFILE)
        cls.fixture=pathlib.Path(spec['candidate_directory'])
        cls.candidate=cls.fixture/(cls.vid+'_ASR.zip')
        cls.proof=r.asr_preflight.proof_path(cls.candidate)
        m,_=r.manifest_rows(cls.candidate)
        cls.evidence=dict(cls.bound,schema=r.SCHEMA,status='ready',zip=cls.candidate.name,
            archive_sha256=r.digest(cls.candidate),proof_path=cls.proof.name,proof_sha256=r.digest(cls.proof),
            model=m['model'],human_audio_verified=False,method='pinned_full_v3_native_windowed_preflight',unresolved=[])
    def test_real_proof(self):
        self.assertEqual(r.validate_ready(self.fixture,self.evidence,self.bound),self.evidence)
    def test_wrong_selected_parent(self):
        with tempfile.TemporaryDirectory() as d:
            with self.assertRaisesRegex(r.RevisionError,'selected parent'):
                r.make_revision(self.source,self.parent,self.vid,threading.Event(),print,output_dir=d,expected_parent_archive_sha256='bad')
    def test_wrong_audio(self):
        with tempfile.TemporaryDirectory() as d:
            f=pathlib.Path(d)/self.source.name
            shutil.copyfile(self.source,f)
            with f.open('r+b') as stream:
                stream.seek(200); old=stream.read(1);stream.seek(200);stream.write(bytes([old[0]^1]))
            with self.assertRaisesRegex(r.RevisionError,'exact audio'):
                r.identity(f,self.parent,self.vid,r.FULL_PROFILE)
    def test_wrong_profile(self):
        with self.assertRaisesRegex(r.RevisionError,'unsupported pinned model'):
            r.identity(self.source,self.parent,self.vid,'unknown')
    def test_turbo_identity(self):
        self.assertEqual(r.identity(self.source,self.parent,self.vid,"turbo")["model_profile"],"turbo")
    def test_full_cannot_be_relabelled_turbo(self):
        wrong=dict(self.bound,model_profile="turbo")
        with self.assertRaisesRegex(r.RevisionError,"model mismatch"):
            r.validate_ready(self.fixture,dict(self.evidence,model_profile="turbo"),wrong)
    def test_immutable_spec_and_default(self):
        from batch_asr import tool as asr_tool
        full=asr_tool.RealBackend().model_spec;turbo=asr_tool.RealBackend(asr_tool.model_spec_for("turbo")).model_spec
        self.assertEqual(full.model_id,r.FULL_ID);self.assertEqual(turbo.model_id,r.TURBO_ID)
        self.assertEqual(full.pins,r.FULL_ASSETS);self.assertEqual(turbo.pins,r.TURBO_ASSETS)
        with self.assertRaises(dataclasses.FrozenInstanceError):turbo.model_id="wrong"
        self.assertEqual(asr_tool.RealBackend().model_spec,full)
    def test_tampered_model_spec_rejected(self):
        from batch_asr import tool as asr_tool
        real=asr_tool.model_spec_for("turbo");forged=dataclasses.replace(real,revision="wrong")
        with self.assertRaisesRegex(ValueError,"Unapproved model specification"):
            asr_tool.RealBackend(forged)
    def test_actual_backend_cannot_be_relabelled(self):
        from batch_asr import tool as asr_tool
        turbo=asr_tool.RealBackend(asr_tool.model_spec_for("turbo"));full=asr_tool.model_spec_for("full-v3")
        with self.assertRaisesRegex(ValueError,"manifest model specification differ"):
            asr_tool.require_backend_model_spec(turbo,full)
        asr_tool.require_backend_model_spec(turbo,turbo.model_spec,explicit=True)
    def test_tampered_asset_pin_rejected(self):
        from batch_asr import tool as asr_tool
        real=asr_tool.model_spec_for("turbo");forged=dataclasses.replace(real,asset_pins=(("model.bin","wrong"),))
        with self.assertRaisesRegex(ValueError,"Unapproved model specification"):
            asr_tool.RealBackend(forged)
    def test_candidate_archive_hash(self):
        with self.assertRaisesRegex(r.RevisionError,'candidate archive hash'):
            r.validate_ready(self.fixture,dict(self.evidence,archive_sha256='x'),self.bound)
    def test_bad_evidence_model(self):
        model=dict(self.evidence['model'],commit='forged')
        with self.assertRaisesRegex(r.RevisionError,'model mismatch'):
            r.validate_ready(self.fixture,dict(self.evidence,model=model),self.bound)
    def test_wrong_proof_digest(self):
        with self.assertRaisesRegex(r.RevisionError,'proof hash'):
            r.validate_ready(self.fixture,dict(self.evidence,proof_sha256='bad'),self.bound)
    def test_wrong_pcm(self):
        wrong=dict(self.bound,pcm_sha256='bad')
        with self.assertRaisesRegex(r.RevisionError,'exact audio and decoded PCM'):
            r.validate_ready(self.fixture,dict(self.evidence,pcm_sha256='bad'),wrong)
    def test_missing_proof(self):
        with tempfile.TemporaryDirectory() as d:
            shutil.copyfile(self.candidate,pathlib.Path(d)/self.candidate.name)
            with self.assertRaisesRegex(r.RevisionError,'missing'):
                r.validate_ready(d,self.evidence,self.bound)
    def test_false_human_audio(self):
        with self.assertRaisesRegex(r.RevisionError,'invalid revision evidence method'):
            r.validate_ready(self.fixture,dict(self.evidence,human_audio_verified=True),self.bound)
    def test_duplicate_overlap(self):
        m,rows=r.manifest_rows(self.candidate)
        rows[1]=dict(rows[0])
        with patch.object(r,'manifest_rows',return_value=(m,rows)):
            with self.assertRaisesRegex(r.RevisionError,'invalid source rows'):
                r.validate_ready(self.fixture,self.evidence,self.bound)
    def test_cancel(self):
        with tempfile.TemporaryDirectory() as d:
            stop=threading.Event();stop.set()
            self.assertEqual(r.make_revision(self.source,self.parent,self.vid,stop,print,output_dir=d),{'status':'cancelled'})
            self.assertEqual(list(pathlib.Path(d).iterdir()),[])
    def test_partial_no_overwrite(self):
        with tempfile.TemporaryDirectory() as d:
            f=pathlib.Path(d)/'partial';f.write_text('keep')
            with self.assertRaisesRegex(r.RevisionError,'partial previous'):
                r.make_revision(self.source,self.parent,self.vid,threading.Event(),print,output_dir=d)
            self.assertEqual(f.read_text(),'keep')
    def test_exact_span_union(self):
        rows=[dict(start=1,end=2),dict(start=3,end=4),dict(start=5,end=6),dict(start=7,end=8)]
        self.assertEqual(r.diagnostic_spans(rows,[1,2],10),[(16000,128000)])
    def test_pcm_guard_before_model_prepare(self):
        import batch_asr
        backend=batch_asr.WarmBackend()
        with tempfile.TemporaryDirectory() as d:
            backend.job=pathlib.Path(d)
            (backend.job/"private").mkdir()
            (backend.job/"private/current_input_16k_f32le.pcm").write_bytes(b"wrong")
            backend.revision_expected_pcm_sha256="bad"
            with self.assertRaisesRegex(RuntimeError,"before model preparation"):
                backend.prepare()
    def test_excess_span(self):
        rows=[dict(start=1,end=2),dict(start=3,end=40),dict(start=50,end=60)]
        with self.assertRaisesRegex(r.RevisionError,'exceeds'):
            r.diagnostic_spans(rows,[1],60)

if __name__=='__main__':unittest.main(verbosity=2)
