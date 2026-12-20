import json
from pathlib import Path
import tempfile
import threading
import unittest
from unittest.mock import patch
import zipfile

import archive
import folders
import batch_asr
from playlist_view import Files, inspect_files, sorted_rows, video_url
from preview import clip
from playlist_catalog import normalize, playlist_id

KEY = "PLabcdefghijklmn"
ONE, TWO = "abcdefghijk", "zyxwvutsrqp"


def demo():
    return normalize(KEY, [dict(id=ONE, title="a", duration=30), dict(id=TWO, title="b", duration=90)])


class ArchiveTests(unittest.TestCase):
    def test_playlist_root_and_material_name_survive_title_and_order_changes(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive, "BASE", Path(tmp)):
            data=demo()
            data["title"]="מילים / Мультфильмы"
            item=data["items"][0]
            item["title"]="פרק: \"יום\" | אביב? 🧽"
            root=folders.init_playlist(Path(tmp),data)
            self.assertEqual(root.name,"מילים — Мультфильмы")
            first=folders.obtain(root,item,"number")
            self.assertTrue(first.name.startswith("001 — פרק"))
            self.assertIsNone(folders.BAD.search(first.name))
            (first/(ONE+".m4a")).write_bytes(b"fixture")
            item.update(index=20,title="Новый заголовок")
            data["title"]="Другое имя"
            self.assertEqual(folders.init_playlist(Path(tmp),data),root)
            self.assertEqual(folders.obtain(root,item,"number"),first)
            self.assertEqual(inspect_files(root,ONE).audio,first/(ONE+".m4a"))
            self.assertIn(video_url(ONE),(first/folders.MARKER).read_text(encoding="utf8"))

    def test_duplicate_and_reserved_titles_stay_distinct_and_bounded(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            self.assertEqual(folders.safe("CON","Видео"),"_CON")
            self.assertEqual(folders.safe("..","Видео"),"Видео")
            for title in ("Тест/урок", "Вопрос? "*90, "🧽"*200):
                path=folders.material_name(root,dict(index=9,video_id=ONE,title=title))
                self.assertLessEqual(folders.units(root/path),folders.MAX_MATERIAL)
                self.assertFalse(folders.BAD.search(path))
            a,b=demo()["items"]
            a["title"]=b["title"]="Одинаково"
            first=folders.obtain(root,a,"title")
            second=folders.obtain(root,b,"title")
            self.assertEqual((first.name,second.name),("Одинаково","Одинаково (2)"))
            folders.index.cache_clear()
            self.assertEqual(folders.item_folder(root,TWO),second)

    def test_change_destination_keeps_ids_reports_and_ignores_unrelated_files(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive, "BASE", Path(tmp)):
            data=demo()
            old=Path(tmp)/KEY
            (old/ONE).mkdir(parents=True)
            (old/(ONE)/(ONE+".m4a")).write_bytes(b"audio")
            (old/"note.txt").write_bytes(b"mine")
            archive.save(old/"playlist.json",data)
            archive.save(old/"last-run.json",{"ids":[ONE]})
            new=Path(tmp)/"Мультфильмы"/"Губка Боб"
            new.mkdir(parents=True)
            folders.choose(Path(tmp),data,new,"number")
            self.assertEqual(archive.directory(data),new)
            self.assertEqual(inspect_files(new,ONE).audio.read_bytes(),b"audio")
            self.assertEqual((old/"note.txt").read_bytes(),b"mine")
            self.assertEqual(archive.read(new/"last-run.json")["ids"],[ONE])
            folders.choose(Path(tmp),data,new,"title")
            self.assertEqual(inspect_files(new,ONE).folder.name,"a")
            self.assertFalse((new/TWO).exists())

    def test_refuse_occupied_nested_folders_and_roll_back_failed_move(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(archive, "BASE", Path(tmp)):
            data=demo()
            root=folders.init_playlist(Path(tmp),data)
            folder=folders.obtain(root,data["items"][0],"number")
            dest=Path(tmp)/"full"
            dest.mkdir()
            (dest/"personal.txt").write_bytes(b"keep")
            for bad in (dest,root/"inside",Path(tmp),Path("relative")):
                with self.assertRaises(ValueError):
                    folders.choose(Path(tmp),data,bad,"number")
            with patch.object(folders,"remember",side_effect=OSError("busy")):
                with self.assertRaises(OSError):
                    folders.choose(Path(tmp),data,Path(tmp)/"new","number")
            self.assertEqual(archive.directory(data),root)
            self.assertTrue(folder.is_dir())
            self.assertEqual((dest/"personal.txt").read_bytes(),b"keep")

    def test_visual_sort_keeps_stable_indices_and_unknown_times_last(self):
        rows = [dict(index=i,title="פרק " + str(n),duration_sec=s)
                for i,(n,s) in enumerate([(11,95),(2,None),(1,24),(7,24)])]
        def order(key, descending=False):
            return [x["index"] for x in sorted_rows(rows,key,descending,lambda x:"new")]
        self.assertEqual(order("title"),[2,1,3,0])
        self.assertEqual(order("duration",True),[0,2,3,1])
        self.assertEqual(order("duration"),[2,3,0,1])
        self.assertEqual(order("index"),[0,1,2,3])

    def test_folder_state_is_based_on_exact_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.assertEqual(inspect_files(root,ONE),Files())
            folder = root / ONE
            folder.mkdir()
            (folder / (ONE + ".mp4.part")).write_bytes(b"incomplete")
            (folder / (TWO + ".mp4")).write_bytes(b"unrelated")
            (folder / (ONE + "_ASR.zip")).write_bytes(b"broken")
            self.assertEqual(inspect_files(root,ONE).state,"new")
            (folder / (ONE + ".m4a")).write_bytes(b"audio")
            self.assertEqual(inspect_files(root,ONE).state,"saved")
            with zipfile.ZipFile(folder / (ONE + "_ASR_2.zip"),"w") as z:
                z.writestr("manifest.json",json.dumps({"completed":True}))
                for file in ("review.json","raw/windows.jsonl"):
                    z.writestr(file,b"test")
            self.assertEqual(inspect_files(root,ONE).state,"ready")
            self.assertEqual(inspect_files(root,".."), Files())

    def test_preview_is_bounded_and_separate_from_the_archive(self):
        self.assertEqual(video_url(ONE), "https://www.youtube.com/watch?v=" + ONE)
        with self.assertRaises(ValueError):
            video_url("x&list=bad")
        with patch("preview.subprocess.run") as run:
            run.return_value.returncode = 0
            with self.assertRaises(ValueError):
                clip(ONE)
            args = run.call_args.args[0]
            self.assertIn("--no-playlist",args)
            self.assertEqual(args[args.index("--download-sections")+1], "*0-30")
            target = Path(args[args.index("-o")+1])
            self.assertTrue(target.parent.name.startswith("lp-preview-"))
            self.assertFalse(target.parent.exists())
            self.assertEqual(args[-1], video_url(ONE))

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
                self.assertEqual(archive.read(archive.directory(demo())/"last-run.json")["ids"], [ONE,TWO])
                self.assertEqual(len(list((archive.directory(demo())/"reports").glob("*.json"))), 2)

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
