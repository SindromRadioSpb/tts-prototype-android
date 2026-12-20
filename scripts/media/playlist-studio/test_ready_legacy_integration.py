"""Offline end-to-end: list -> local checked legacy ZIP -> Ready, no server or model."""
import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

import archive
import asr_preflight
import folders
import legacy_preflight
import mentor
from ready import Batch, receipt_path, review_selected
from test_legacy_preflight import VID, cap, legacy, row, word


class LegacyReviewHandoffTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.base = Path(temp.name)
        self.enterContext(patch.object(archive, "BASE", self.base))
        self.addCleanup(folders.index.cache_clear)
        self.item = dict(video_id=VID, title="Fixture video", reason=None, index=1, duration_sec=6)
        self.data = dict(playlist_id="PLexample000123", title="Fixture playlist", channel="Demo", items=[self.item])
        self.root = folders.init_playlist(self.base, self.data)
        self.folder = folders.obtain(self.root, self.item, "number")
        self.old = self.folder / (VID + "_ASR.zip")
        self.audio = self.folder / (VID + ".m4a")
        self.audio.write_bytes(b"synthetic source audio placeholder")
        legacy(self.old, self.audio, [row(word(" שלום", 1, 2)), row(word(" עולם", 4, 5))])
        self.parent_sha = asr_preflight.digest(self.old)
        self.snapshot = self.root / "last-run.json"
        archive.save(self.snapshot, {"started": "synthetic", "ids": [VID], "complete": True,
                "results": {VID: {"status": "done", "zip": self.old.name, "folder": self.folder.name}}})
        self.record = self.snapshot.read_bytes()
        self.orphan = self.folder / "Yexample000_ASR.zip"
        self.orphan.write_bytes(b"not bound to any current checkpoint row")
        self.batch = Batch(self.data)
        self.batch.update()
        self.batch.review_selection = {VID}
        self.stop = threading.Event()
        self.calls = []

    def runner(self, original, audio, video_id, **kw):
        self.calls.append((original, audio, video_id, kw["source_sha256"]))
        subs = cap("00:00:01.000 --> 00:00:06.000\n<00:00:01.100><c>שלום</c><00:00:04.360><c>עולם</c>")
        with patch.object(legacy_preflight.tool, "run_job", side_effect=AssertionError("no full ASR")), \
             patch.object(legacy_preflight.WarmBackend, "load", side_effect=AssertionError("no GPU")), \
             patch.object(mentor, "send", side_effect=AssertionError("no server calls")):
            return legacy_preflight.review_legacy(original, audio, video_id, **kw,
                _pcm_reader=lambda *_: range(96000), _caption_reader=lambda _: subs,
                target_decode=lambda *_: self.fail("no targeted retry needed"))

    def test_actual_runner_result_enters_ready_only_as_derived_source(self):
        self.assertEqual(self.batch.legacy[VID][0], self.old)
        self.assertEqual(self.batch.unbound_count, 1)
        result = review_selected(self.root, self.batch.run_id, self.batch.freeze_reviews(),
                                 self.stop, lambda *_: None, self.runner)
        self.assertEqual(result, {VID: "Готов к передаче"})
        self.assertEqual(self.calls, [(self.old, self.audio, VID, self.parent_sha)])
        self.batch.update()
        self.assertFalse(self.batch.selection)
        self.assertEqual(self.batch.unbound_count, 1)
        derived = self.batch.ready[VID][0]
        self.assertNotEqual(derived, self.old)
        receipt = json.loads(receipt_path(self.old).read_bytes())
        self.assertEqual(receipt["parent_archive_sha256"], self.parent_sha)
        self.assertEqual(receipt["archive_sha256"], asr_preflight.digest(derived))
        self.assertEqual(receipt["zip"], derived.name)
        with zipfile.ZipFile(derived) as z, zipfile.ZipFile(self.old) as parent:
            self.assertEqual(z.read("raw/windows.jsonl"), parent.read("raw/windows.jsonl"))
            reviewed = json.loads(z.read("review.json"))["preflight_v1"]
            self.assertEqual(reviewed["status"], "ready")
        self.assertEqual(asr_preflight.digest(self.old), self.parent_sha)
        self.assertEqual(self.snapshot.read_bytes(), self.record)
        self.assertTrue(self.orphan.is_file())

    def test_late_stop_never_publishes_a_receipt_or_replaces_source(self):
        def cancelled(*_):
            self.stop.set()
            return False
        with patch.object(asr_preflight, "commit_proof", side_effect=cancelled):
            result = review_selected(self.root, self.batch.run_id, self.batch.freeze_reviews(),
                                     self.stop, lambda *_: None, self.runner)
        self.assertEqual(result, {VID: "Проверка отменена"})
        self.assertFalse(receipt_path(self.old).exists())
        self.batch.update()
        self.assertFalse(self.batch.ready)
        self.assertEqual(set(self.folder.glob("*.zip")), {self.old, self.orphan})
        self.assertEqual(asr_preflight.digest(self.old), self.parent_sha)
        self.assertEqual(self.snapshot.read_bytes(), self.record)


    def test_after_runner_checkpoint_cas_failure_revokes_proof_and_blocks_all_transfer_routes(self):
        made = []
        def mutate_checkpoint(*args, **kwargs):
            result = self.runner(*args, **kwargs)
            made.append(self.folder / result["zip"])
            snap = json.loads(self.snapshot.read_text(encoding="utf-8"))
            snap["ids"] = ["zzzzzzzzzzz", VID]
            archive.save(self.snapshot, snap)
            return result
        review_selected(self.root, self.batch.run_id, self.batch.freeze_reviews(),
                        self.stop, lambda *_: None, mutate_checkpoint)
        self.assertEqual(len(made), 1)
        made = made[0]
        self.assertFalse(asr_preflight.verified_archive(made))
        self.assertFalse(receipt_path(self.old).exists())
        self.assertEqual(asr_preflight.digest(self.old), self.parent_sha)
        # Even with a mechanically valid old sidecar left by another version, a
        # missing current parent receipt must never allow explicit or fallback upload.
        asr_preflight.proof_path(made).write_text(json.dumps(dict(schema_version=1, status="ready",
            archive_sha256=asr_preflight.digest(made), parent_archive_sha256=self.parent_sha)), encoding="utf-8")
        from types import SimpleNamespace
        with patch.object(mentor, "inspect_files", return_value=SimpleNamespace(archive=made)), \
             patch.object(mentor, "send") as send:
            for completed in (None, (made, {"zip": made.name})):
                with self.assertRaises(mentor.TransferError):
                    mentor.upload("test", self.data, self.item, completed=completed)
            send.assert_not_called()

    def test_same_name_replacement_between_selection_and_run_never_enters_runner(self):
        chosen = self.batch.freeze_reviews()
        self.old.write_bytes(self.old.read_bytes() + b"explicitly changed test fixture")
        result = review_selected(self.root, self.batch.run_id, chosen, self.stop, lambda *_: None,
                                 lambda *_a, **_kw: self.fail("runner called for replaced source"))
        self.assertIn("заменён после выбора", result[VID])
        self.assertFalse(receipt_path(self.old).exists())

    def test_existing_legacy_receipt_is_not_portable_to_reordered_ids_same_timestamp(self):
        snap = json.loads(self.snapshot.read_bytes())
        snap["ids"] = [VID, "zzzzzzzzzzz"]
        archive.save(self.snapshot, snap)
        self.batch = Batch(self.data)
        self.batch.update()
        self.batch.review_selection = {VID}
        review_selected(self.root, self.batch.run_id, self.batch.freeze_reviews(),
                        self.stop, lambda *_: None, self.runner)
        self.batch.update()
        derived = self.batch.ready[VID][0]
        # Both genuine transfer paths can send when the local proof and receipt are current.
        with patch.object(mentor, "send", return_value={"asset_id":"fixture_asset"}) as send:
            for completed in (None, (derived, {"zip": derived.name})):
                self.assertEqual(mentor.upload("test", self.data, self.item, completed=completed)["asset_id"], "fixture_asset")
            self.assertEqual(send.call_count, 2)
        snap["ids"].reverse()
        archive.save(self.snapshot, snap)
        from types import SimpleNamespace
        with patch.object(mentor, "inspect_files", return_value=SimpleNamespace(archive=derived)), \
             patch.object(mentor, "send") as send:
            for completed in (None, (derived, {"zip": derived.name})):
                with self.assertRaises(mentor.TransferError):
                    mentor.upload("test", self.data, self.item, completed=completed)
            send.assert_not_called()
