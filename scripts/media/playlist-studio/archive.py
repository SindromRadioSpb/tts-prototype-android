"""Local, resumable playlist archive. No account, server or publishing capability."""
import datetime
import asr_preflight
from audio_only_preflight import CAPTION_INVENTORY_HOLDS, inventory_for_missing_caption
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import time
import zipfile

HERE = Path(__file__).resolve().parent
if not (HERE / "playlist_catalog.py").is_file():
    sys.path.insert(0, str(HERE.parents[2] / "mediaqueue"))
from playlist_catalog import LIST_ID, VIDEO_ID, FLAGS, catalog, playlist_id
from batch_asr import tool, gpu_batch
import folders

BASE = Path(os.environ.get("LP_PLAYLIST_DIR", r"F:\LinguistPro_Playlists"))
MODES = ("audio", "video", "both")
VIDEO = "bv[ext=mp4][height<=1080]+ba[ext=m4a]/b[ext=mp4][height<=1080]"
AUDIO = "ba[ext=m4a]/ba"
FORMAT = "%(id)s.%(ext)s"
CACHED = ("m4a", "webm", "opus", "ogg", "aac", "mp3")


def read(path, default=None):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return default


def save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")
    tmp.replace(path)


def directory(data):
    return folders.setting(BASE, data["playlist_id"])[0]


def load_list(url):
    data = catalog(playlist_id(url))
    folders.init_playlist(BASE, data)
    save(BASE / "last.json", {"playlist_id": data["playlist_id"]})
    return data


def execute(cmd, timeout):
    result = subprocess.run(cmd, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW,
                            encoding="utf-8", errors="replace", timeout=timeout)
    if result.returncode:
        error = result.stderr.strip().splitlines()
        msg = error[-1] if error else "Ошибка загрузки"
        if "not a bot" in msg or "HTTP Error 429" in msg:
            raise BlockingIOError("YouTube временно приостановил загрузку. Повторите позже.")
        if "Private video" in msg or "unavailable" in msg or "Sign in" in msg:
            raise RuntimeError("Видео недоступно без входа или удалено")
        raise RuntimeError(msg.split("http")[0].strip()[:180] or "Не удалось получить файл")
    return result.stdout.strip()


def valid_file(path, video=False):
    if not path.is_file() or not path.stat().st_size:
        return False
    try:
        desc = json.loads(execute([str(tool.FFPROBE), "-v", "error", "-show_entries",
                                   "format=duration:stream=codec_type", "-of", "json", str(path)], 30))
        types = {x["codec_type"] for x in desc["streams"]}
        return float(desc["format"]["duration"]) > 0 and "audio" in types and ("video" in types if video else "video" not in types)
    except (RuntimeError, ValueError, KeyError):
        return False


def download(folder, vid, video):
    # Fixed single-video URL and output path. Never run a playlist in download mode.
    args = ["yt-dlp.exe", *FLAGS, "--encoding", "utf-8", "--no-playlist", "--no-progress", "--no-overwrites",
            "--match-filter", "!is_live & !is_upcoming & !post_live",
            "--ffmpeg-location", str(tool.FFMPEG.parent), "-P", str(folder), "-o", FORMAT,
            "-f", VIDEO if video else AUDIO, "--print", "after_move:filepath"]
    if video:
        args.extend(["--merge-output-format", "mp4"])
    output = execute([*args, "--", "https://www.youtube.com/watch?v=" + vid], 3600)
    if not output:
        raise RuntimeError("Прямой эфир или недоступная запись")
    path = Path(output.splitlines()[-1])
    if path.parent.resolve() != folder.resolve() or path.stem != vid or not valid_file(path, video):
        raise RuntimeError("Не удалось проверить дорожки файла")
    return path


def timed(timings, key, fn):
    start = time.monotonic()
    try:
        return fn()
    finally:
        timings[key] = round(time.monotonic() - start, 3)


def acquire(folder, vid, mode, timings, report):
    video = folder / (vid + ".mp4")
    audio = next((folder / (vid + "." + ext) for ext in CACHED if (folder / (vid + "." + ext)).exists()), None)
    if mode != "audio":
        report("Проверяю видео со звуком…")
        if not video.exists():
            video = timed(timings, "video_download", lambda: download(folder, vid, True))
        elif not valid_file(video, True):
            raise RuntimeError("Проверьте сохранённое видео. Файл оставлен без изменений.")
        if mode == "video":
            return video
    if audio:
        if not valid_file(audio):
            raise RuntimeError("Проверьте сохранённое аудио. Файл оставлен без изменений.")
        return audio
    if video.exists() and valid_file(video, True):
        report("Извлекаю звук из видео…")
        temp = folder / (vid + ".part.m4a")
        def extract():
            execute([str(tool.FFMPEG), "-nostdin", "-v", "error", "-y", "-i", str(video),
                     "-map", "0:a:0", "-c:a", "copy", "-vn", str(temp)], 300)
            if not valid_file(temp):
                raise RuntimeError("Звуковая дорожка не прошла проверку")
            final = folder / (vid + ".m4a")
            temp.rename(final)
            return final
        return timed(timings, "extract_audio", extract)
    report("Скачиваю аудио…")
    return timed(timings, "audio_download", lambda: download(folder, vid, False))


def archived(folder, source):
    # Match the actual input and completed ASR profile, never a partial ZIP.
    for path in sorted(folder.glob("*_ASR*.zip"), reverse=True):
        if "_partial" in path.name:
            continue
        try:
            with zipfile.ZipFile(path) as z:
                manifest = json.loads(z.read("manifest.json"))
                # Legacy derivatives are Ready only through a matching local parent receipt.
                if "legacy_preflight" in manifest:
                    continue
                if (manifest["completed"] is True and manifest["processing_profile"] == "windowed-review"
                        and manifest["model"]["id"] == tool.MODEL_ID and manifest["model"]["commit"] == tool.REVISION
                        and manifest["audio"]["sha256"] == tool.digest(source)
                        and {"raw/windows.jsonl", "review.json", "transcript.srt"} <= set(z.namelist())
                        and not z.testzip()):
                    return path.name
        except (OSError, KeyError, ValueError, zipfile.BadZipFile):
            continue
    return None


def groups(items):
    chunk, seconds = [], 0
    for item in items:
        length = item.get("duration_sec") or 600
        if chunk and (len(chunk) >= 8 or seconds + length > 600):
            yield chunk
            chunk, seconds = [], 0
        chunk.append(item)
        seconds += length
    if chunk:
        yield chunk


def process(data, ids, mode, asr, stop, notify):
    root, style = folders.setting(BASE, data["playlist_id"])
    wanted = set(ids)
    items = [x for x in data["items"] if x["video_id"] in wanted and not x["reason"]]
    if not items or len(items) != len(wanted) or mode not in MODES or any(not VIDEO_ID.fullmatch(x["video_id"]) for x in items):
        raise ValueError("Проверьте выбор")
    if not root.exists() and not folders.path_key(BASE,data["playlist_id"]).exists():
        root = folders.init_playlist(BASE, data)
    folders.ensure_bound(root, data["playlist_id"])
    folders.index.cache_clear()
    start = time.monotonic()
    run = {"mode": mode, "asr": asr, "ids": [x["video_id"] for x in items], "results": {},
           "started": datetime.datetime.now().isoformat(timespec="seconds")}
    history = root / "reports" / (datetime.datetime.now().strftime("%Y%m%d-%H%M%S-%f") + ".json")

    def checkpoint():
        run["seconds"] = round(time.monotonic() - start, 2)
        save(history, run)
        save(root / "last-run.json", run)

    def finish(vid, entry, status, text):
        entry.update(status=status, detail=text)
        checkpoint()
        notify(vid, status, text)

    checkpoint()
    try:
        for chunk in groups(items):
            pending = []
            last_vtt_at = None
            for item in chunk:
                if stop.is_set():
                    break
                vid = item["video_id"]
                if shutil.disk_usage(root).free < 3 * 1024**3:
                    raise OSError("Свободно менее 3 ГБ. Освободите место и продолжите.")
                folder = folders.obtain(root, item, style)
                info = run["results"][vid] = {"title": item["title"], "folder": folder.name, "times": {}, "status": "loading"}
                try:
                    source = acquire(folder, vid, mode, info["times"], lambda s: notify(vid, "loading", s))
                    info["source"] = source.name
                    existing = archived(folder, source) if asr else None
                    if existing:
                        info.update(zip=existing,archive_origin="reused")
                        if asr_preflight.verified_archive(folder / existing):
                            finish(vid, info, "done", "ASR уже проверен")
                        else:
                            finish(vid, info, "review", "Сохранённый ASR без действующей проверки; не передаётся")
                    elif asr:
                        if last_vtt_at is not None and stop.wait(max(0, 5-(time.monotonic()-last_vtt_at))):
                            break
                        notify(vid, "loading", "Проверка дорожки оригинальных субтитров…")
                        caption = inventory_for_missing_caption(asr_preflight.fetch(vid, stop=stop), vid, stop=stop)
                        last_vtt_at = time.monotonic()
                        if caption["state"]=="cancelled":
                            finish(vid, info, "waiting", "Проверка субтитров отменена. Можно продолжить.")
                            return run
                        if caption["state"] in {"network_paused","network_review_required"}:
                            finish(vid, info, "review", "YouTube недоступен: проверка и передача приостановлены")
                            return run
                        pending.append((vid, source, info, caption))
                        info["status"] = "waiting"
                        notify(vid, "waiting", "Ждёт ASR")
                        checkpoint()
                    else:
                        finish(vid, info, "done", "Скачано")
                except BlockingIOError:
                    raise
                except (RuntimeError, subprocess.TimeoutExpired) as exc:
                    finish(vid, info, "error", str(exc)[:200])
            if stop.is_set():
                break
            if not pending:
                continue
            vid = pending[0][0]
            with gpu_batch(stop, lambda s: notify(vid, "asr", s)) as recognize:
                for vid, source, info, caption in pending:
                    if stop.is_set() or not recognize:
                        break
                    notify(vid, "asr", "Распознаю речь…")
                    try:
                        detail = timed(info["times"], "asr_total", lambda: recognize(source, caption))
                        info.update(detail)
                        caption_issue = CAPTION_INVENTORY_HOLDS.get(caption["state"])
                        if caption_issue:
                            info["caption_inventory_issue"] = caption["state"]
                        if stop.is_set() or detail["preflight_status"]=="cancelled":
                            asr_preflight.revoke_fresh_proof(source.parent / detail["zip"],detail["preflight_archive_sha256"])
                            info["preflight_status"]="cancelled"
                            finish(vid, info, "review", "Проверка отменена. Архив сохранён, передача отключена.")
                        elif detail["preflight_status"] != "ready" and caption_issue:
                            finish(vid, info, "review", caption_issue + " Черновое ASR сохранено; отправка недоступна.")
                        elif detail["preflight_status"] == "ready":
                            info["archive_origin"]="new_asr"
                            finish(vid, info, "done", "ASR проверен — " + str(detail["words"]) + " слов")
                            # Separate typed event: download/reuse may also finish as done.
                            if not stop.is_set():
                                notify(vid,"fresh_asr",detail["preflight_archive_sha256"])
                        else:
                            finish(vid, info, "review", "ASR сохранён; нужна проверка: " + str(detail["preflight_unresolved"]))
                    except (RuntimeError, tool.UserIssue) as exc:
                        finish(vid, info, "error", str(exc)[:200])
            if stop.is_set():
                break
    finally:
        run["complete"] = sum(x["status"] == "done" for x in run["results"].values()) == len(items)
        checkpoint()
    return run
