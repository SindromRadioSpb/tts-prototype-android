import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

import archive
import batch_asr
from playlist_catalog import normalize, playlist_id

KEY = "PLabcdefghijklmn"
ONE, TWO = "abcdefghijk", "zyxwvutsrqp"


def demo():
    return normalize(KEY, [dict(id=ONE, title="a", duration=30), dict(id=TWO, title="b", duration=90)])


class ArchiveTests(unittest.TestCase):
    def test_links_and_incomplete(self):
        self.assertEqual(playlist_id("https://www.youtube.com/watch?v=abcdefghijk&list=" + KEY), KEY)
        for bad in ("https://no.example/playlist?list=", "https://youtube.com@no.example/playlist?list=",
                    "file:///playlist?list=", "https://www.youtube.com/watch?list=no&list="):
            with self.assertRaises(ValueError):
                playlist_id(bad + KEY)
        with self.assertRaises(ValueError):
            normalize(KEY, [dict(playlist_count=5, id=ONE)])
        entries = normalize(KEY, [dict(id=ONE,title="a"), dict(id=ONE,title="b"), dict(id=TWO),
                                  dict(id=TWO,title="live",live_status="is_live")])
        self.assertEqual([x["reason"] for x in entries["items"]], [None,"duplicate","unavailable","live"])

    def test_short_batches_and_long_solo(self):
        self.assertEqual([len(x) for x in archive.groups([dict(duration_sec=20)]*9 + [dict(duration_sec=700)])], [8,1,1])

    def test_pause_persists_unfinished_and_skips_after_failure(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive, "BASE", Path(tmp)):
            stop = threading.Event()
            def fake(folder, vid, *_):
                if vid == ONE:
                    raise RuntimeError("unavailable")
                return folder / (vid + ".m4a")
            with patch.object(archive, "acquire", fake):
                run = archive.process(demo(), [ONE,TWO], "audio", False, stop, lambda *_:None)
                self.assertEqual(run["results"][ONE]["status"], "error")
                self.assertEqual(run["results"][TWO]["status"], "done")
                self.assertFalse(run["complete"])
                def pause(*_):
                    stop.set()
                run = archive.process(demo(), [ONE,TWO], "audio", False, stop, pause)
                self.assertNotIn(TWO, run["results"])
                self.assertEqual(archive.read(Path(tmp)/KEY/"last-run.json")["ids"], [ONE,TWO])
                self.assertEqual(len(list((Path(tmp)/KEY/"reports").glob("*.json"))), 2)

    def test_completed_zip_for_same_input_only(self):
        with tempfile.TemporaryDirectory() as tmp:
            folder = Path(tmp)
            source = folder / "input.m4a"
            source.write_bytes(b"test")
            for suffix in ("_partial",""):
                path = folder / ("input_ASR"+suffix+".zip")
                with zipfile.ZipFile(path, "w") as z:
                    z.writestr("manifest.json", json.dumps(dict(completed=True, processing_profile="windowed-review",
                        model=dict(id=archive.tool.MODEL_ID, commit=archive.tool.REVISION), audio=dict(sha256=archive.tool.digest(source)))))
                    for name in ["raw/windows.jsonl","review.json","transcript.srt"]:
                        z.writestr(name,"test")
                self.assertEqual(archive.archived(folder, source), None if suffix else path.name)
            source.write_bytes(b"changed")
            self.assertIsNone(archive.archived(folder, source))

    def test_batch_holds_real_lock_even_between_jobs_and_restores_it_on_failure(self):
        original = archive.tool.RunLock
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive.tool,"APP_ROOT",Path(tmp)):
            with self.assertRaisesRegex(RuntimeError, "test"):
                with batch_asr.gpu_batch(threading.Event(), print):
                    with archive.tool.RunLock(Path(tmp)):
                        pass
                    with self.assertRaises(archive.tool.UserIssue):
                        with original(Path(tmp)):
                            pass
                    raise RuntimeError("test")
            self.assertIs(original, archive.tool.RunLock)
            with original(Path(tmp)):
                pass
