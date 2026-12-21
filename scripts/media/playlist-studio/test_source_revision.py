"""Revision selection admission and preservation contract tests."""
import hashlib, json, tempfile, unittest
from pathlib import Path
from unittest.mock import patch
import source_revision as r
import audio_only_preflight as a

VID="ABCDEFGHIJK"

class RevisionChecks(unittest.TestCase):
    def test_audio_only_inventory_exact(self):
        inv=dict(availability="public",extractor="Youtube",live_status="not_live",
                 track_languages=dict(automatic=["en"],manual=[]),video_id=VID)
        raw=(json.dumps(dict(window_index=0,core_start=0,core_end=6,status="decoded",model_segments_absolute=[]))+"\n").encode()
        p=dict(mode="audio_only",video_id=VID,caption=dict(state="confirmed_absent",inventory_sha256=a._json_hash(inv)),inventory=inv,
            canonical_rows=1,bounded_target_count=0,targeted_unique_seconds=0,raw_windows_sha256="a"*64,
            raw_windows_file_sha256=hashlib.sha256(raw).hexdigest(),vad_sha256="b"*64,
            human_audio_verified=False,independent_lexical_validation=False)
        self.assertEqual(r.checked_audio_only(p,p,VID,raw,6),a._json_hash(inv))
        p2=dict(p,canonical_rows=2)
        with self.assertRaises(r.RevisionError):r.checked_audio_only(p,p2,VID,raw,6)
        with self.assertRaises(r.RevisionError):r.checked_audio_only(p,p,VID,raw+b" ",6)
        inv["track_languages"]["manual"]=["he"]
        p["caption"]["inventory_sha256"]=a._json_hash(inv)
        with self.assertRaises(r.RevisionError):r.checked_audio_only(p,p,VID,raw,6)

    def test_keep_prior_cas_no_transfer(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            d=dict(schema_version=1,video_id=VID,operation_id="a"*32,status="candidate",history=[],parent={},candidate={"sha256":"b"*64})
            token=r.write_state(root,VID,d)
            with patch.object(r,"revalidate_parent") as check:
                with self.assertRaises(r.RevisionError):r.keep_prior(root,VID,"stale",lambda _:True)
                kept,new=r.keep_prior(root,VID,token,lambda _:True)
                check.assert_called_once()
            self.assertNotEqual(token,new);self.assertEqual(kept["status"],"held")
            self.assertFalse("candidate" in kept);self.assertEqual(kept["editorial_status"],"prior_retained_not_approved")
            self.assertEqual(kept["history"][0]["candidate"]["sha256"],"b"*64)
            self.assertIsNone(r.selected(root,VID,lambda _:True,lambda _:True))

    def test_profile_pins_exact(self):
        for name,(mid,commit,pins,_) in r.PROFILES.items():
            model=dict(id=mid,commit=commit,asset_sha256=pins,expected_asset_sha256=pins,model_bin_sha256=pins["model.bin"])
            self.assertEqual(r.model_profile(model),name)
            self.assertIsNone(r.model_profile(dict(model,commit="x")))
            self.assertIsNone(r.model_profile(dict(model,expected_asset_sha256={})))
        self.assertIsNone(r.model_profile({"id":r.TURBO_ID}))

    def test_explicit_prior_selection_historical_ready_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);c={"sha256":"b"*64}
            old=dict(schema_version=1,video_id=VID,operation_id="a"*32,status="candidate",parent={},candidate=c,model_profile="full-v3")
            current=dict(schema_version=1,video_id=VID,operation_id="c"*32,status="held",history=[old],parent={},model_profile="turbo")
            token=r.write_state(root,VID,current)
            with patch.object(r,"verify_candidate",return_value=c),patch.object(r,"revalidate_parent"):
                with self.assertRaises(r.RevisionError):r.reselect_previous(root,VID,token,"c"*32,c["sha256"],lambda _:True)
                with self.assertRaises(r.RevisionError):r.reselect_previous(root,VID,token,"a"*32,"wrong",lambda _:True)
                selected,new=r.reselect_previous(root,VID,token,"a"*32,c["sha256"],lambda _:True)
            self.assertNotEqual(token,new);self.assertEqual(selected["status"],"selected")
            self.assertEqual(selected["model_profile"],"full-v3")
            self.assertEqual(selected["history"][-1]["status"],"held")

if __name__=="__main__":unittest.main()
