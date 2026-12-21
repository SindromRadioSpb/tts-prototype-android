"""Offline transfer tests. No user credentials, YouTube calls, model, or site writes."""
import hashlib
import json
import tempfile
import threading
import unittest
from pathlib import Path
from unittest.mock import patch
import zipfile

import archive
import asr_preflight
import folders
import mentor
from ready import Batch, receipt_path, review_selected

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

    def legacy_video(self, n):
        vid=IDS[n]
        target=self.video(n)
        asr_preflight.proof_path(target).unlink()
        audio=target.parent/(vid+".m4a")
        audio.write_bytes(b"synthetic audio bytes")
        with zipfile.ZipFile(target,"w") as z:
            z.writestr("manifest.json",json.dumps(dict(completed=True, status="completed",
                processing_profile="windowed-review", archive_name=target.name,
                audio={"sha256":asr_preflight.digest(audio)})))
            for name in ("raw/windows.jsonl","raw/segments.json","review.json","qc.json"):
                z.writestr(name, "{}")
        return target, audio

    def derived(self, original, vid, parent_sha):
        fresh=original.with_name(vid+"_ASR_2.zip")
        with zipfile.ZipFile(fresh,"w") as z:
            z.writestr("manifest.json",json.dumps(dict(completed=True, status="completed",
                processing_profile="windowed-review", archive_name=fresh.name,
                legacy_preflight={"parent_sha256":parent_sha})))
            for name in ("raw/windows.jsonl","raw/segments.json","review.json","qc.json"):
                z.writestr(name, "{}")
        sha=asr_preflight.digest(fresh)
        asr_preflight.proof_path(fresh).write_text(json.dumps({
            "schema_version":asr_preflight.VERSION,"status":"ready","archive_sha256":sha,"parent_archive_sha256":parent_sha}))
        return {"status":"ready","zip":fresh.name,"parent_archive_sha256":parent_sha,"archive_sha256":sha}

    def test_legacy_is_visible_selective_and_only_derived_proof_can_enter_ready(self):
        first,audio=self.legacy_video(0)
        second,_=self.legacy_video(1)
        self.video(2)
        saved=self.file.read_bytes()
        original=first.read_bytes()
        self.batch.update()
        self.assertEqual(list(self.batch.legacy),IDS[:2])
        self.assertEqual(list(self.batch.ready),[IDS[2]])
        self.assertEqual(self.batch.legacy[IDS[0]][1],"Требует проверки ASR")
        self.batch.review_selection.add(IDS[0])
        calls=[]
        def runner(src, aud, vid, *, source_sha256, stop, notify):
            calls.append((src,aud,vid))
            return self.derived(src,vid,source_sha256)
        with patch.object(mentor,"send") as send:
            result=review_selected(self.root,self.batch.run_id,self.batch.freeze_reviews(),
                threading.Event(),lambda x:None,runner)
            send.assert_not_called()
        self.assertEqual(calls,[(first,audio,IDS[0])])
        self.assertEqual(result, {IDS[0]:"Готов к передаче"})
        self.assertEqual(self.file.read_bytes(),saved)
        self.assertEqual(first.read_bytes(),original)
        self.assertFalse(receipt_path(second).exists())
        self.batch.update()
        self.assertIn(IDS[0],self.batch.ready)
        self.assertNotEqual(self.batch.ready[IDS[0]][0],first)
        self.assertFalse(self.batch.selection)
        self.batch.selection={IDS[0]}
        _, entries=self.batch.freeze()
        self.assertEqual(entries[IDS[0]][0].name,IDS[0]+"_ASR_2.zip")
        first.write_bytes(first.read_bytes()+b"changed")
        self.batch.update()
        self.assertNotIn(IDS[0],self.batch.ready)

    def test_cancel_stale_batch_and_missing_audio_never_add_ready_receipt(self):
        first,audio=self.legacy_video(0)
        self.batch.update()
        self.batch.review_selection.add(IDS[0])
        selection=self.batch.freeze_reviews()
        stop=threading.Event()
        def cancelled(src, aud, vid, *, source_sha256, stop, notify):
            result=self.derived(src,vid,source_sha256)
            stop.set()
            return result
        review_selected(self.root,self.batch.run_id,selection,stop,lambda x:None,cancelled)
        self.assertFalse(receipt_path(first).exists())
        self.assertFalse(asr_preflight.verified_archive(first.with_name(IDS[0]+"_ASR_2.zip")))
        self.batch.update()
        self.assertNotIn(IDS[0],self.batch.ready)
        audio.unlink()
        def prohibited(*args,**kwargs):
            self.fail("no decoder or network calls until the upstream source is verified")
        result=review_selected(self.root,self.batch.run_id,selection,threading.Event(),lambda x:None,prohibited)
        self.assertEqual(result[IDS[0]],"Нет подходящего исходного аудио на ПК")
        archive.save(self.file,dict(self.run,started="new-run"))
        result=review_selected(self.root,self.batch.run_id,selection,threading.Event(),lambda x:None,prohibited)
        self.assertEqual(result[IDS[0]],"Партия изменилась; архив не проверен")
        self.assertTrue(first.exists())

    def test_unresolved_or_untrusted_output_never_becomes_ready(self):
        first,_=self.legacy_video(0)
        self.batch.update()
        self.batch.review_selection.add(IDS[0])
        selection=self.batch.freeze_reviews()
        for outcome in ({"status":"review_required"}, {"status":"ready","zip":first.name},
                        {"status":"ready","zip":"../another.zip"}):
            review_selected(self.root,self.batch.run_id,selection,threading.Event(),lambda x:None,
                            lambda *args,**kwargs:outcome)
            self.assertFalse(receipt_path(first).exists())
            self.batch.update()
            self.assertNotIn(IDS[0],self.batch.ready)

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
            if method=="status":return dict(ok=True,capabilities={"handoff_operation_v1":True})
            self.assertEqual(method,"handoff-v1")
            self.assertRegex(body["operation_id"],r"^h1_[0-9]{13}_[0-9a-f]{32}$")
            self.assertEqual(body["ids"],["asr_a","asr_c"])
            self.assertFalse(body["course"])
            return dict(batch_id="mb_"+"1"*32,replayed=False)
        receipt={IDS[0]:dict(zip_sha=hashlib.sha256(first.read_bytes()).hexdigest(),asset_id="asr_a")}
        with patch.object(mentor,"send",send),patch.object(mentor.time,"sleep",return_value=None):
            note,url,ok=mentor.transfer_batch("test",self.data,items,"assign",lambda *_:None,
                                            completed=entries,receipts=receipt)
        self.assertTrue(ok)
        self.assertIn("mentor_request=mb_",url)
        self.assertEqual(seen,["archive","status","handoff-v1"])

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
