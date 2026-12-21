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

    def test_format_error_is_specific_and_access_errors_win(self):
        from subprocess import CompletedProcess
        cmd = ["yt-dlp.exe", "--", video_url(ONE)]
        for stderr, cls in (
            ("ERROR: Requested format is not available. Use --list-formats", archive.AudioFormatUnavailable),
            ("ERROR: Private video. Sign in", RuntimeError),
            ("ERROR: Video unavailable", RuntimeError),
            ("ERROR: HTTP Error 429\nERROR: Requested format is not available", BlockingIOError),
            ("ERROR: Sign in to confirm you're not a bot\nERROR: Requested format is not available", BlockingIOError),
            ("ERROR: HTTP Error 403\nERROR: Requested format is not available", RuntimeError),
            ("ERROR: Network connection failed", RuntimeError),
        ):
            with self.subTest(stderr=stderr), patch("archive.subprocess.run", return_value=CompletedProcess(cmd,1,"",stderr)):
                with self.assertRaises(cls) as caught:
                    archive.execute(cmd,10)
                if cls is RuntimeError:
                    self.assertNotIsInstance(caught.exception,archive.AudioFormatUnavailable)

    def test_normal_audio_download_unchanged_and_no_fallback_on_other_errors(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td)
            audio=folder/(ONE+".m4a")
            with patch.object(archive,"download",return_value=audio) as download:
                self.assertEqual(archive.acquire(folder,ONE,"audio",{},lambda *_:None),audio)
                self.assertEqual(download.call_args.args,(folder,ONE,False))
                self.assertIsNone(download.call_args.kwargs["expected_duration"])
            for exc in (RuntimeError("unavailable"),BlockingIOError("quota"),
                        RuntimeError("HTTP Error 403")):
                with patch.object(archive,"download",side_effect=exc) as download:
                    with self.assertRaises(type(exc)):
                        archive.acquire(folder,ONE,"audio",{},lambda *_:None)
                    self.assertEqual(download.call_count,1)

    def test_combined_fallback_ordinary_public_format_and_separate_audio(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); logs=[]; times={}; commands=[]
            unrelated=folder/"personal.mp4"
            unrelated.write_bytes(b"keep")
            def execute(cmd,timeout):
                commands.append(cmd)
                if cmd[0]=="yt-dlp.exe":
                    fmt=cmd[cmd.index("-f")+1]
                    if fmt==archive.AUDIO:
                        raise archive.AudioFormatUnavailable("no ba")
                    self.assertEqual(fmt,archive.COMBINED_AUDIO)
                    self.assertIn("availability =? public",cmd[cmd.index("--match-filter")+1])
                    self.assertIn("--no-overwrites",cmd)
                    self.assertIn("--no-playlist",cmd)
                    self.assertEqual(cmd[-1],video_url(ONE))
                    stage=Path(cmd[cmd.index("-P")+1])
                    self.assertEqual(stage.parent,folder)
                    path=stage/(ONE+".mp4")
                    path.write_bytes(b"combined")
                    return str(path)
                self.assertIn("-n",cmd)
                self.assertIn("-vn",cmd)
                self.assertEqual(cmd[cmd.index("-map")+1],"0:a:0")
                Path(cmd[-1]).write_bytes(b"audio")
                return ""
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",side_effect=lambda p,v=False,d=None:p.is_file()):
                audio=archive.acquire(folder,ONE,"audio",times,logs.append)
            self.assertEqual(audio,folder/(ONE+".m4a"))
            self.assertEqual(audio.read_bytes(),b"audio")
            self.assertEqual(unrelated.read_bytes(),b"keep")
            self.assertFalse((folder/(ONE+".mp4")).exists())
            self.assertEqual(len(commands),3)
            self.assertEqual(set(times),{"audio_download","audio_combined_download","audio_combined_extract"})
            self.assertTrue(any("Отдельной аудиодорожки нет" in s for s in logs))
            self.assertFalse(list(folder.glob(".audio-*")))

    def test_fallback_rejects_outside_path_wrong_id_and_unvalidated_tracks(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td)
            for variant in ("outside","wrong_id","bad_tracks"):
                def execute(cmd,timeout):
                    if cmd[cmd.index("-f")+1]==archive.AUDIO:
                        raise archive.AudioFormatUnavailable("no ba")
                    stage=Path(cmd[cmd.index("-P")+1])
                    path=(folder if variant=="outside" else stage)/((TWO if variant=="wrong_id" else ONE)+".mp4")
                    return str(path)
                with patch.object(archive,"execute",side_effect=execute) as call,patch.object(archive,"valid_file",return_value=variant!="bad_tracks"):
                    with self.assertRaisesRegex(RuntimeError,"резервный формат"):
                        archive.acquire(folder,ONE,"audio",{},lambda *_:None)
                    self.assertEqual(call.call_count,2)
                self.assertFalse((folder/(ONE+".m4a")).exists())
                self.assertFalse(list(folder.glob(".audio-*")))

    def test_fallback_does_not_overwrite_audio_arriving_during_download(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".m4a")
            def download(stage,vid,video,**kwargs):
                if not video:
                    raise archive.AudioFormatUnavailable("no ba")
                path=stage/(ONE+".mp4")
                path.write_bytes(b"combined")
                return path
            def extract(cmd,timeout):
                final.write_bytes(b"other process")
                Path(cmd[-1]).write_bytes(b"new audio")
                return ""
            with patch.object(archive,"download_file",side_effect=download),patch.object(archive,"execute",side_effect=extract),patch.object(archive,"valid_file",return_value=True):
                with self.assertRaisesRegex(RuntimeError,"не будет перезаписан"):
                    archive.acquire(folder,ONE,"audio",{},lambda *_:None)
            self.assertEqual(final.read_bytes(),b"other process")
            self.assertFalse(list(folder.glob(".audio-*")))

    def test_failed_extraction_never_creates_final_audio_and_cleans_staging(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td)
            def download(stage,vid,video,**kwargs):
                if not video:
                    raise archive.AudioFormatUnavailable("no ba")
                path=stage/(ONE+".mp4")
                path.write_bytes(b"combined")
                return path
            with patch.object(archive,"download_file",side_effect=download),patch.object(archive,"execute",side_effect=RuntimeError("extract error")):
                with self.assertRaisesRegex(RuntimeError,"extract error"):
                    archive.acquire(folder,ONE,"audio",{},lambda *_:None)
            self.assertFalse((folder/(ONE+".m4a")).exists())
            self.assertFalse(list(folder.glob(".audio-*")))


    def test_catalog_duration_tolerance_and_missing_duration(self):
        with tempfile.TemporaryDirectory() as td:
            video=Path(td)/(ONE+".mp4")
            video.write_bytes(b"existing")
            def desc(duration):
                return json.dumps({"format":{"duration":str(duration)},"streams":[{"codec_type":"video"},{"codec_type":"audio"}]})
            for actual,expected,valid in ((807.966,820,False),(619.230,620,True),
                                          (30.5,30,True),(30.5,None,True),(float("nan"),None,False)):
                with self.subTest(actual=actual,expected=expected),patch.object(archive,"execute",return_value=desc(actual)):
                    self.assertEqual(archive.valid_file(video,True,expected),valid)
            partial=video.with_name(video.name+".part-Frag45.part")
            partial.write_bytes(b"partial")
            with patch.object(archive,"execute") as run:
                self.assertFalse(archive.valid_file(video,True,None))
                run.assert_not_called()
            self.assertEqual(video.read_bytes(),b"existing")
            self.assertEqual(partial.read_bytes(),b"partial")

    def test_cached_incomplete_video_never_used_or_overwritten(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); video=folder/(ONE+".mp4")
            video.write_bytes(b"existing")
            with patch.object(archive,"execute",return_value=json.dumps({"format":{"duration":"807.966"},
                         "streams":[{"codec_type":"video"},{"codec_type":"audio"}]})),patch.object(archive,"download") as download:
                for mode in ("video","audio","both"):
                    with self.assertRaisesRegex(RuntimeError,"неполное"):
                        archive.acquire(folder,ONE,mode,{},lambda *_:None,820)
                download.assert_not_called()
            self.assertEqual(video.read_bytes(),b"existing")

    def test_new_video_is_committed_only_after_complete_valid_download(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".mp4")
            args=[]
            def execute(cmd,timeout):
                args.append(cmd)
                stage=Path(cmd[cmd.index("-P")+1])
                self.assertEqual(stage.parent,folder)
                self.assertNotEqual(stage,folder)
                self.assertFalse(final.exists())
                self.assertIn("--abort-on-unavailable-fragments",cmd)
                video=stage/final.name
                video.write_bytes(b"new")
                return str(video)
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",return_value=True) as valid:
                self.assertEqual(archive.acquire(folder,ONE,"video",{},lambda *_:None,620),final)
                self.assertEqual(valid.call_args.args[1:],(True,620))
            self.assertEqual(final.read_bytes(),b"new")
            self.assertTrue(list(folder.glob(".download-*")))

    def test_503_in_new_download_cannot_leave_final_or_partial(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".mp4")
            def execute(cmd,timeout):
                stage=Path(cmd[cmd.index("-P")+1])
                (stage/final.name).write_bytes(b"incomplete")
                (stage/(final.name+".part-Frag45.part")).write_bytes(b"partial")
                raise RuntimeError("HTTP Error 503")
            with patch.object(archive,"execute",side_effect=execute) as run:
                with self.assertRaisesRegex(RuntimeError,"HTTP Error 503"):
                    archive.acquire(folder,ONE,"video",{},lambda *_:None,820)
                self.assertEqual(run.call_count,1)
            self.assertFalse(final.exists())
            self.assertTrue(list(folder.glob(".download-*")))

    def test_new_download_does_not_hide_preexisting_partial(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".mp4")
            partial=folder/(final.name+".part-Frag45.part")
            partial.write_bytes(b"prior partial")
            def execute(cmd,timeout):
                stage=Path(cmd[cmd.index("-P")+1]); path=stage/final.name
                path.write_bytes(b"new")
                return str(path)
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",return_value=True):
                with self.assertRaisesRegex(RuntimeError,"незавершённая загрузка"):
                    archive.download(folder,ONE,True,expected_duration=620)
            self.assertEqual(partial.read_bytes(),b"prior partial")
            self.assertFalse(final.exists())
            self.assertTrue(list(folder.glob(".download-*")))

    def test_new_download_never_overwrites_final_arriving_concurrently(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".mp4")
            def execute(cmd,timeout):
                stage=Path(cmd[cmd.index("-P")+1]); path=stage/final.name
                path.write_bytes(b"new"); final.write_bytes(b"existing")
                return str(path)
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",return_value=True):
                with self.assertRaisesRegex(RuntimeError,"не будет перезаписан"):
                    archive.download(folder,ONE,True,expected_duration=620)
            self.assertEqual(final.read_bytes(),b"existing")
            self.assertTrue(list(folder.glob(".download-*")))


    def test_transient_classification_and_access_precedence(self):
        from subprocess import CompletedProcess, TimeoutExpired
        cmd=["yt-dlp.exe","--",video_url(ONE)]
        for msg in ("HTTP Error 408","HTTP Error 502","HTTP Error 503","HTTP Error 504",
                    "connection reset by peer","Read timed out","fragment 45 not found, unable to continue"):
            with patch("archive.subprocess.run",return_value=CompletedProcess(cmd,1,"",msg)):
                with self.assertRaises(archive.TransientDownloadError):
                    archive.execute(cmd,10)
        with patch("archive.subprocess.run",side_effect=TimeoutExpired(cmd,1)):
            with self.assertRaises(archive.TransientDownloadError):
                archive.execute(cmd,1)
        for msg in ("HTTP Error 503\nHTTP Error 403","HTTP Error 503\nSign in",
                    "HTTP Error 503\nHTTP Error 429","HTTP Error 503\nRequested format is not available",
                    "Private video", "HTTP Error 404"):
            with patch("archive.subprocess.run",return_value=CompletedProcess(cmd,1,"",msg)):
                with self.assertRaises((RuntimeError,BlockingIOError)) as err:
                    archive.execute(cmd,10)
                self.assertNotIsInstance(err.exception,archive.TransientDownloadError)

    def test_two_transient_failures_then_success_with_proven_partial_resume(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".mp4"); calls=[]; attempts=[]; reports=[]
            def execute(cmd,timeout):
                stage=Path(cmd[cmd.index("-P")+1]); calls.append(stage)
                self.assertIn("--continue",cmd)
                partial=stage/(final.name+".part")
                if len(calls)==1:
                    partial.write_bytes(b"resume bytes")
                    (stage/final.name).write_bytes(b"failed final")
                    raise archive.TransientDownloadError("HTTP 503")
                self.assertEqual(partial.read_bytes(),b"resume bytes")
                self.assertFalse((stage/final.name).exists())
                if len(calls)==2: raise archive.TransientDownloadError("HTTP 502")
                partial.unlink()
                path=stage/final.name;path.write_bytes(b"complete")
                return str(path)
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",return_value=True),patch.object(archive.time,"sleep") as sleep:
                self.assertEqual(archive.acquire(folder,ONE,"video",{},reports.append,620,None,attempts),final)
            self.assertEqual(final.read_bytes(),b"complete")
            self.assertEqual(len(set(calls)),1)
            self.assertEqual([x["status"] for x in attempts],["retryable","retryable","verified"])
            self.assertEqual([x.args[0] for x in sleep.call_args_list],[2,4])
            self.assertEqual(next(calls[0].glob("failed-*-"+final.name)).read_bytes(),b"failed final")
            self.assertEqual(len((calls[0]/"attempts.jsonl").read_text(encoding="utf-8").splitlines()),6)

    def test_retry_exhaustion_and_explicit_next_run_resume(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".mp4"); stage=folder/(".download-"+ONE+"-v"); calls=[]
            def execute(cmd,timeout):
                p=Path(cmd[cmd.index("-P")+1]);calls.append(p)
                partial=p/(final.name+".part")
                if len(calls)==1: partial.write_bytes(b"resume")
                else: self.assertEqual(partial.read_bytes(),b"resume")
                if len(calls)<=3: raise archive.TransientDownloadError("HTTP 503")
                partial.unlink();path=p/final.name;path.write_bytes(b"complete");return str(path)
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",return_value=True),patch.object(archive.time,"sleep"):
                with self.assertRaisesRegex(RuntimeError,"Три попытки"):
                    archive.acquire(folder,ONE,"video",{},lambda *_:None,620)
                self.assertFalse(final.exists())
                self.assertEqual((stage/(final.name+".part")).read_bytes(),b"resume")
                self.assertEqual(len(calls),3)
                self.assertEqual(archive.acquire(folder,ONE,"video",{},lambda *_:None,620),final)
            self.assertEqual(len(calls),4)
            self.assertEqual(len(set(calls)),1)

    def test_retry_pause_during_backoff_and_permanent_failure_no_retry(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); stop=threading.Event(); seen=[]
            def execute(cmd,timeout):
                stage=Path(cmd[cmd.index("-P")+1]);(stage/(ONE+".mp4.part")).write_bytes(b"keep")
                raise archive.TransientDownloadError("HTTP 503")
            def report(message):
                seen.append(message)
                if "Повтор через" in message: stop.set()
            with patch.object(archive,"execute",side_effect=execute) as run:
                with self.assertRaises(archive.DownloadPaused):
                    archive.acquire(folder,ONE,"video",{},report,620,stop)
                self.assertEqual(run.call_count,1)
            self.assertTrue((folder/(".download-"+ONE+"-v")/(ONE+".mp4.part")).is_file())
            with patch.object(archive,"execute",side_effect=RuntimeError("HTTP 403")) as run,patch.object(archive.time,"sleep") as sleep:
                with self.assertRaisesRegex(RuntimeError,"HTTP 403"):
                    archive.acquire(folder,ONE,"video",{},lambda *_:None,620)
                self.assertEqual(run.call_count,1);sleep.assert_not_called()

    def test_pipeline_records_retry_exhaustion_as_resumable_pending(self):
        with tempfile.TemporaryDirectory() as tmp,patch.object(archive,"BASE",Path(tmp)):
            def acquire(folder,vid,*_args):
                if vid==ONE:raise archive.DownloadRetryExhausted("Три попытки")
                return folder/(vid+".mp4")
            with patch.object(archive,"acquire",side_effect=acquire):
                result=archive.process(demo(),[ONE,TWO],"video",False,threading.Event(),lambda *_:None)
            self.assertEqual(result["results"][ONE]["status"],"pending")
            self.assertIn("Три попытки",result["results"][ONE]["detail"])
            self.assertEqual(result["results"][TWO]["status"],"done")
            self.assertFalse(result["complete"])

    def test_stage_binding_mismatch_corruption_and_lock_refuse(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td)
            with archive.download_lock(folder):
                stage=archive.bound_stage(folder,ONE,"v",620)
                self.assertEqual(archive.bound_stage(folder,ONE,"v",620),stage)
                with self.assertRaisesRegex(RuntimeError,"уже выполняется"):
                    with archive.download_lock(folder):pass
                with self.assertRaisesRegex(RuntimeError,"не соответствует"):
                    archive.bound_stage(folder,ONE,"v",621)
                (stage/"owner.json").write_bytes(b"invalid")
                with self.assertRaisesRegex(RuntimeError,"не соответствует"):
                    archive.bound_stage(folder,ONE,"v",620)


    def test_stage_reparse_and_unknown_file_fail_closed(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td)
            with archive.download_lock(folder):
                stage=archive.bound_stage(folder,ONE,"v",620)
                with patch.object(archive.folders,"linked",side_effect=lambda path:path==stage):
                    with self.assertRaisesRegex(RuntimeError,"не соответствует"):
                        archive.bound_stage(folder,ONE,"v",620)
                stranger=stage/"unowned.txt";stranger.write_bytes(b"keep")
                with self.assertRaisesRegex(RuntimeError,"Неизвестный файл"):
                    archive.bound_stage(folder,ONE,"v",620)
                self.assertEqual(stranger.read_bytes(),b"keep")

    def test_rc_zero_but_short_or_partial_does_not_publish_or_retry(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td);final=folder/(ONE+".mp4")
            def execute(cmd,timeout):
                if cmd[0]=="yt-dlp.exe":
                    stage=Path(cmd[cmd.index("-P")+1]);path=stage/final.name
                    path.write_bytes(b"short");return str(path)
                return json.dumps({"format":{"duration":"807.966"},"streams":[{"codec_type":"video"},{"codec_type":"audio"}]})
            with patch.object(archive,"execute",side_effect=execute) as run,patch.object(archive.time,"sleep") as sleep:
                with self.assertRaisesRegex(RuntimeError,"длительность"):
                    archive.acquire(folder,ONE,"video",{},lambda *_:None,820)
                self.assertEqual(run.call_count,2);sleep.assert_not_called()
            self.assertFalse(final.exists())
            stage=folder/(".download-"+ONE+"-v")
            self.assertEqual(next(stage.glob("failed-*-"+final.name)).read_bytes(),b"short")

    def test_verified_cached_final_skips_download_even_with_owned_staging(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td);path=folder/(ONE+".mp4");path.write_bytes(b"existing")
            with archive.download_lock(folder):archive.bound_stage(folder,ONE,"v",620)
            with patch.object(archive,"valid_file",return_value=True),patch.object(archive,"download",side_effect=AssertionError("do not duplicate")):
                self.assertEqual(archive.acquire(folder,ONE,"video",{},lambda *_:None,620),path)
            self.assertEqual(path.read_bytes(),b"existing")

    def test_combined_extraction_failure_reuses_verified_combined_without_download(self):
        with tempfile.TemporaryDirectory() as td:
            folder=Path(td); final=folder/(ONE+".m4a"); downloads=[]; extracts=[]
            def execute(cmd,timeout):
                if cmd[0]=="yt-dlp.exe":
                    if cmd[cmd.index("-f")+1]==archive.AUDIO:
                        raise archive.AudioFormatUnavailable("no ba")
                    stage=Path(cmd[cmd.index("-P")+1]);path=stage/(ONE+".mp4")
                    downloads.append(path);path.write_bytes(b"verified combined");return str(path)
                extracts.append(cmd)
                if len(extracts)==1: raise RuntimeError("extraction failure")
                Path(cmd[-1]).write_bytes(b"audio");return ""
            with patch.object(archive,"execute",side_effect=execute),patch.object(archive,"valid_file",side_effect=lambda p,*_:p.is_file()):
                with self.assertRaisesRegex(RuntimeError,"extraction failure"):
                    archive.acquire(folder,ONE,"audio",{},lambda *_:None,620)
                self.assertTrue(downloads[0].is_file())
                self.assertEqual(archive.acquire(folder,ONE,"audio",{},lambda *_:None,620),final)
            self.assertEqual(len(downloads),1)
            self.assertEqual(final.read_bytes(),b"audio")
            self.assertFalse(downloads[0].exists())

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
            self.assertEqual(inspect_files(root,ONE).state,"error")
            (folder / (ONE + ".m4a")).write_bytes(b"audio")
            self.assertEqual(inspect_files(root,ONE).state,"error")
            self.assertEqual(inspect_files(root,ONE).audio,folder/(ONE+".m4a"))
            with zipfile.ZipFile(folder / (ONE + "_ASR_2.zip"),"w") as z:
                z.writestr("manifest.json",json.dumps({"completed":True}))
                for file in ("review.json","raw/windows.jsonl"):
                    z.writestr(file,b"test")
            self.assertEqual(inspect_files(root,ONE).state,"ready")
            self.assertEqual(inspect_files(root,".."), Files())


    def test_ui_exact_partial_companion_does_not_claim_video_saved(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td); folder=root/ONE; folder.mkdir()
            video=folder/(ONE+".mp4"); video.write_bytes(b"existing")
            (folder/(TWO+".mp4.part")).write_bytes(b"unrelated ID")
            (folder/(ONE+"-backup.mp4.part")).write_bytes(b"unrelated name")
            # This unit tests companion matching, not the separate folder-identity
            # gate (which itself rejects conflicting video IDs).
            with patch("playlist_view.item_folder",return_value=folder), patch.object(archive,"execute",side_effect=AssertionError("UI must not run ffprobe")):
                self.assertEqual(inspect_files(root,ONE).state,"saved")
                for suffix in (".part",".part-Frag45.part",".part-Frag45",".ytdl"):
                    partial=video.with_name(video.name+suffix)
                    partial.touch()
                    files=inspect_files(root,ONE)
                    self.assertTrue(files.incomplete)
                    self.assertEqual(files.state,"error")
                    self.assertIsNone(files.video)
                    self.assertIn("Незавершённая загрузка",files.description)
                    partial.unlink()
                self.assertEqual(inspect_files(root,ONE).video,video)
            self.assertEqual(video.read_bytes(),b"existing")

    def test_ui_incomplete_download_does_not_disable_existing_asr(self):
        with tempfile.TemporaryDirectory() as td:
            root=Path(td); folder=root/ONE; folder.mkdir()
            (folder/(ONE+".mp4")).write_bytes(b"previous partial")
            (folder/(ONE+".mp4.part-Frag45.part")).write_bytes(b"fragment")
            asr=folder/(ONE+"_ASR.zip")
            with zipfile.ZipFile(asr,"w") as z:
                z.writestr("manifest.json",json.dumps({"completed":True}))
                z.writestr("raw/windows.jsonl",b"test")
                z.writestr("review.json",b"test")
            files=inspect_files(root,ONE)
            self.assertEqual(files.state,"ready")
            self.assertEqual(files.archive,asr)
            self.assertIsNone(files.video)
            self.assertIn("ASR готов",files.description)
            self.assertIn("не завершена",files.description)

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
