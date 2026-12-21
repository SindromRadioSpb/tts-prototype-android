import json,pathlib,tempfile,unittest,zipfile
from unittest.mock import patch
import archive,asr_preflight,ready,mentor,source_revision
from test_ready_legacy_integration import LegacyReviewHandoffTests, VID
from test_legacy_preflight import legacy,row,word

class CombinedSource(unittest.TestCase):
    def setup_case(self):
        x=LegacyReviewHandoffTests();x.setUp()
        self.addCleanup(x.doCleanups)
        x.audio.rename(x.audio.with_suffix(".mp4"))
        x.audio=x.audio.with_suffix(".mp4")
        x.old.unlink()
        legacy(x.old,x.audio,[row(word(" אחד",1,2)),row(word(" שני",4,5))])
        with zipfile.ZipFile(x.old) as z:
            data={n:z.read(n) for n in z.namelist()}
        m=json.loads(data["manifest.json"])
        m["archive_state"]="verified_and_placed"
        m["audio"]["container_duration_seconds"]=6
        m["pcm"].update(sha256="c"*64,belongs_to_audio_sha256=m["audio"]["sha256"],
            sample_rate=16000,channels=1,sample_format="float32_le",samples=96000,bytes=384000)
        x.old.unlink()
        self.write_manifest(x,m,data)
        x.parent_sha=asr_preflight.digest(x.old)
        return x,m,data

    def write_manifest(self,x,m,data):
        data["manifest.json"]=json.dumps(m).encode()
        with zipfile.ZipFile(x.old,"w") as z:
            for name,raw in data.items():z.writestr(name,raw)

    def test_combined_input_reuses_exact_bytes_and_best_available_path(self):
        x,m,data=self.setup_case()
        original=x.old.read_bytes()
        before=x.audio.read_bytes()
        with patch.object(archive,"valid_file",return_value=True) as probe:
            self.assertEqual(ready.source_audio(x.old,VID),x.audio)
            probe.assert_called_with(x.audio,video=True,expected_duration=6)
            b=ready.Batch(x.data);b.update()
            self.assertEqual(b.legacy[VID][0],x.old)
            v,p,d,i=b.freeze_reviews()[0] if b.review_selection else (VID,x.old,x.parent_sha,b.review_runs[VID])
            hold=x.old.with_name(x.old.name+".legacy-hold.json")
            hold.write_text(json.dumps(dict(parent_archive_sha256=d,run_sha256=ready.run_identity(i),reason="Unresolved lexical source")),encoding="utf8")
            with patch.object(source_revision,"archive_info",return_value={"sha256":d}), patch.object(mentor,"send",side_effect=AssertionError("no network")):
                admission=mentor.best_available_source(x.root,v,p,d,i)
            self.assertEqual(admission["source_zip_sha256"],d)
        self.assertEqual(x.old.read_bytes(),original)
        self.assertEqual(x.audio.read_bytes(),before)
        self.assertFalse(x.audio.with_suffix(".m4a").exists())

    def test_wrong_digest_or_no_track_is_rejected(self):
        x,m,data=self.setup_case()
        with patch.object(archive,"valid_file",return_value=False):
            self.assertIsNone(ready.source_audio(x.old,VID))
        x.audio.write_bytes(b"wrong bytes")
        with patch.object(archive,"valid_file",side_effect=AssertionError("must not probe mismatching bytes")):
            self.assertIsNone(ready.source_audio(x.old,VID))

    def test_missing_pcm_or_wrong_video_id_is_rejected(self):
        x,m,data=self.setup_case()
        with patch.object(archive,"valid_file",side_effect=AssertionError("unbound media not probed")):
            self.assertIsNone(ready.source_audio(x.old,"../outside"))
            m["pcm"]["belongs_to_audio_sha256"]="e"*64
            self.write_manifest(x,m,data)
            self.assertIsNone(ready.source_audio(x.old,VID))

    def test_refresh_includes_mp4_source_stamp(self):
        x,m,data=self.setup_case()
        with patch.object(archive,"valid_file",return_value=True):
            b=ready.Batch(x.data);b.update()
            self.assertEqual(b.legacy[VID][0],x.old)
            x.audio.unlink();b.update()
            self.assertIsNone(b.legacy[VID][0])
            x.audio.write_bytes(b"synthetic source audio placeholder");b.update()
            self.assertEqual(b.legacy[VID][0],x.old)

if __name__=="__main__":unittest.main()
