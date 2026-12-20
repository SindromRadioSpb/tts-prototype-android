"""Offline transfer tests. No user credentials, YouTube calls, model, or site writes."""
import hashlib
import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import zipfile

import archive
import asr_preflight
import folders
import mentor
from ready import Batch

IDS = ["a0000000001", "b0000000002", "c0000000003", "d0000000004"]


class LiveTransferTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name)
        base = patch.object(archive, "BASE", self.base)
        base.start()
        self.addCleanup(base.stop)
        self.addCleanup(folders.index.cache_clear)
        self.data = dict(playlist_id="PLdemotest000123", title="Тест", channel="Demo", items=[
            dict(video_id=vid, title="Ролик "+vid[0], reason=None, index=i+1, duration_sec=45)
            for i,vid in enumerate(IDS)])
        self.root=folders.init_playlist(self.base,self.data)
        self.run=dict(started="2026-12-20T22:00:00", asr=True, ids=IDS[:3], results={})
        self.file=self.root/"last-run.json"
        self.batch=Batch(self.data)

    def video(self, n, state="done", complete=True):
        vid=IDS[n]
        folder=folders.obtain(self.root,self.data["items"][n],"number")
        target=folder/(vid+"_ASR.zip")
        with zipfile.ZipFile(target,"w") as z:
            z.writestr("manifest.json",json.dumps(dict(completed=complete, status="completed",
                processing_profile="windowed-review", archive_name=target.name)))
            for name in ("raw/windows.jsonl","raw/segments.json","review.json","qc.json"):
                z.writestr(name, "{}")
        asr_preflight.proof_path(target).write_text(json.dumps({
            "schema_version": asr_preflight.VERSION, "status": "ready",
            "archive_sha256": asr_preflight.digest(target),
        }), encoding="utf-8")
        self.run["results"][vid]=dict(status=state,zip=target.name,folder=folder.name)
        archive.save(self.file,self.run)
        return target

    def test_verified_and_checkpointed_files_of_current_batch_only(self):
        self.video(0)
        self.video(1,"waiting")
        self.video(2,complete=False)
        self.video(3)  # former batch
        before=self.file.read_bytes()
        self.batch.update()
        self.assertEqual(list(self.batch.ready),[IDS[0]])
        self.assertFalse(self.batch.selection)
        self.assertEqual(self.batch.rejected,1)
        self.assertEqual(self.file.read_bytes(),before)

    def test_new_results_are_not_silently_selected_and_changed_batch_is_blocked(self):
        self.video(0)
        self.batch.update()
        self.batch.selection.add(IDS[0])
        self.video(1)
        items,entries=self.batch.freeze()
        self.video(2)
        self.batch.update()
        self.assertEqual(len(self.batch.ready),3)
        self.assertEqual([x["video_id"] for x in items],[IDS[0]])
        self.assertEqual(list(entries),[IDS[0]])
        self.assertEqual(self.batch.selection,{IDS[0]})
        archive.save(self.file,dict(self.run,started="later"))
        with self.assertRaises(ValueError):
            self.batch.freeze()

    def test_corrupt_partial_and_foreign_names_are_excluded(self):
        self.video(0).write_bytes(b"incomplete")
        self.video(1)
        self.video(2)
        self.run["results"][IDS[1]]["folder"]="../outside"
        self.run["results"][IDS[2]]["zip"]=IDS[2]+"_ASR_partial.zip"
        archive.save(self.file,self.run)
        self.batch.update()
        self.assertEqual(len(self.batch.ready),0)

    def test_only_selected_files_go_to_handoff_with_verified_server_reuse(self):
        first=self.video(0)
        self.video(1)
        self.video(2)
        self.batch.update()
        self.batch.selection={IDS[0],IDS[2]}
        items,entries=self.batch.freeze()
        seen=[]
        def send(token,method,body,meta=None):
            seen.append(method)
            if method=="archive":
                self.assertEqual(meta["video_id"],IDS[2])
                self.assertEqual(meta["sha256"],hashlib.sha256(body).hexdigest())
                return dict(asset_id="asr_c")
            self.assertEqual(body["ids"],["asr_a","asr_c"])
            self.assertFalse(body["course"])
            return dict(batch_id="mb_"+"1"*32)
        receipt={IDS[0]:dict(zip_sha=hashlib.sha256(first.read_bytes()).hexdigest(),asset_id="asr_a")}
        with patch.object(mentor,"send",send),patch.object(mentor.time,"sleep",return_value=None):
            note,url,ok=mentor.transfer_batch("test",self.data,items,"assign",lambda *_:None,
                                            completed=entries,receipts=receipt)
        self.assertTrue(ok)
        self.assertIn("mentor_request=mb_",url)
        self.assertEqual(seen,["archive","handoff"])

    def test_failure_does_not_stage_partial_order(self):
        self.video(0)
        self.video(1)
        self.batch.update()
        self.batch.selection=set(self.batch.ready)
        items,entries=self.batch.freeze()
        with patch.object(mentor,"send",side_effect=[dict(asset_id="asr_a"),mentor.TransferError("busy")]) as send, \
                patch.object(mentor.time,"sleep",return_value=None):
            _,url,ok=mentor.transfer_batch("test",self.data,items,"course",lambda *_:None,completed=entries)
            self.assertFalse(ok)
            self.assertIsNone(url)
            self.assertEqual([c.args[1] for c in send.call_args_list],["archive","archive"])
