"""Local, resumable playlist archive. No account, server or publishing capability."""
import datetime
import contextlib
import asr_preflight
from audio_only_preflight import CAPTION_INVENTORY_HOLDS, inventory_for_missing_caption
import json
import math
import os
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
import uuid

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
# Only ordinary public, progressive MP4 with AAC. No alternate clients, credentials,
# HLS retry, or access-control changes; keep video small when we only need sound.
# Normal anonymous metadata sometimes omits availability; =? public admits only
# that unknown case or explicit public, never explicit private/auth-only/premium.
COMBINED_AUDIO = ("b[ext=mp4][height<=360][protocol=https][acodec^=mp4a]/"
                  "b[ext=mp4][height<=720][protocol=https][acodec^=mp4a]")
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


class AudioFormatUnavailable(RuntimeError):
    """The requested format is absent; not a network/access error."""


class TransientDownloadError(RuntimeError):
    """Only an ordinary public download's retryable transport failure."""


class DownloadPaused(RuntimeError):
    """User requested pause; existing partial state remains available."""


class DownloadRetryExhausted(RuntimeError):
    """Bounded operation failed, but can resume on an explicit later run."""


def execute(cmd, timeout):
    yt = Path(cmd[0]).name.casefold() == "yt-dlp.exe"
    try:
        result = subprocess.run(cmd, capture_output=True, creationflags=subprocess.CREATE_NO_WINDOW,
                                encoding="utf-8", errors="replace", timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        if yt:
            raise TransientDownloadError("Истекло время ожидания загрузки") from exc
        raise
    if result.returncode:
        error = result.stderr.strip().splitlines()
        msg = error[-1] if error else "Ошибка загрузки"
        diagnostic = result.stderr.casefold()
        if "not a bot" in diagnostic or re.search(r"http (?:error|status(?: code)?)[: ]+429\b", diagnostic):
            raise BlockingIOError("YouTube временно приостановил загрузку. Повторите позже.")
        if ("private video" in diagnostic or "sign in" in diagnostic
                or re.search(r"http (?:error|status(?: code)?)[: ]+(?:401|403)\b", diagnostic)
                or "video unavailable" in diagnostic
                or "login required" in diagnostic or "age-restricted" in diagnostic):
            raise RuntimeError("Видео недоступно без входа или удалено")
        if (yt and "requested format is not available" in msg.casefold()):
            raise AudioFormatUnavailable("Отдельный запрошенный формат недоступен")
        if yt:
            http = re.search(r"http (?:error|status(?: code)?)[: ]+(408|502|503|504)\b", diagnostic)
            if http:
                raise TransientDownloadError("HTTP " + http.group(1))
            if any(x in diagnostic for x in ("connection reset", "connection aborted",
                    "connection was forcibly closed", "timed out", "timeout",
                    "temporarily unavailable", "fragment not found; unable to continue",
                    "fragment not found, unable to continue")) or ("fragment" in diagnostic and "unable to continue" in diagnostic):
                raise TransientDownloadError("Временная ошибка соединения или фрагмента")
        if "unavailable" in msg.casefold():
            raise RuntimeError("Видео недоступно без входа или удалено")
        raise RuntimeError(msg.split("http")[0].strip()[:180] or "Не удалось получить файл")
    return result.stdout.strip()


def has_partial(path):
    # Exact output-name companions left by interrupted yt-dlp downloads.
    return any(p.name.casefold().startswith(path.name.casefold() + ".")
               and (".part" in p.name.casefold()[len(path.name):]
                    or p.name.casefold().endswith(".ytdl"))
               for p in path.parent.glob(path.name + ".*"))


def duration_matches(actual, expected):
    if not math.isfinite(actual) or actual <= 0:
        return False
    if expected is None:
        return True  # No catalog duration: structure + absence of partials only.
    if not isinstance(expected, (int, float)) or not math.isfinite(expected) or expected <= 0:
        return False
    return abs(actual - expected) <= max(2.0, expected * 0.005)


def valid_file(path, video=False, expected_duration=None):
    if not path.is_file() or path.is_symlink() or not path.stat().st_size or has_partial(path):
        return False
    try:
        desc = json.loads(execute([str(tool.FFPROBE), "-v", "error", "-show_entries",
                                   "format=duration:stream=codec_type", "-of", "json", str(path)], 30))
        types = {x["codec_type"] for x in desc["streams"]}
        return duration_matches(float(desc["format"]["duration"]), expected_duration) and "audio" in types and ("video" in types if video else "video" not in types)
    except (RuntimeError, ValueError, KeyError):
        return False


def download_file(folder, vid, video, *, combined_audio=False, expected_duration=None):
    if not VIDEO_ID.fullmatch(vid):
        raise ValueError("Некорректный идентификатор видео")
    # Fixed single-video URL and output path. Never run a playlist in download mode.
    args = ["yt-dlp.exe", *FLAGS, "--encoding", "utf-8", "--no-playlist", "--no-progress", "--no-overwrites", "--abort-on-unavailable-fragments", "--continue",
            "--match-filter", ("!is_live & !is_upcoming & !post_live & availability =? public"
                               if combined_audio else "!is_live & !is_upcoming & !post_live"),
            "--ffmpeg-location", str(tool.FFMPEG.parent), "-P", str(folder), "-o", FORMAT,
            "-f", COMBINED_AUDIO if combined_audio else (VIDEO if video else AUDIO),
            "--print", "after_move:filepath"]
    if video and not combined_audio:
        args.extend(["--merge-output-format", "mp4"])
    output = execute([*args, "--", "https://www.youtube.com/watch?v=" + vid], 3600)
    if not output:
        raise RuntimeError("Прямой эфир или недоступная запись")
    path = Path(output.splitlines()[-1])
    if (path.parent.resolve() != folder.resolve() or path.stem != vid or not safe_regular(path)
            or (combined_audio and path.suffix != ".mp4") or not valid_file(path, video, expected_duration)):
        raise RuntimeError("Не удалось проверить дорожки, длительность или завершённость файла")
    return path


def commit_new_file(temp, final):
    """Atomic same-filesystem placement; never replace existing user data."""
    if has_partial(final):
        raise RuntimeError("В папке осталась незавершённая загрузка. Для восстановления нужна проверка; файлы оставлены без изменений.")
    try:
        if os.name == "nt":
            temp.rename(final)
        else:
            os.link(temp, final)
            temp.unlink()
    except FileExistsError:
        raise RuntimeError("Сохранённый файл не будет перезаписан") from None
    return final


def safe_regular(path):
    return path.is_file() and not folders.linked(path) and path.stat().st_nlink == 1


@contextlib.contextmanager
def download_lock(folder):
    """Kernel-held per-video lock, released even after process termination."""
    if not folder.is_dir() or folders.linked(folder):
        raise RuntimeError("Небезопасная папка загрузки")
    lock = folder / ".lp-download.lock"
    if lock.exists() and not safe_regular(lock) or folders.linked(lock):
        raise RuntimeError("Небезопасный файл блокировки")
    fd = os.open(lock, os.O_RDWR | os.O_CREAT | getattr(os, "O_NOFOLLOW", 0)
                 | getattr(os, "O_NOINHERIT", 0), 0o600)
    with os.fdopen(fd, "r+b") as handle:
        if not safe_regular(lock):
            raise RuntimeError("Небезопасный файл блокировки")
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            raise RuntimeError("Загрузка этого видео уже выполняется") from exc
        try:
            yield
        finally:
            if os.name == "nt":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, 1)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def stage_owner(folder, vid, route, expected_duration):
    if not VIDEO_ID.fullmatch(vid) or route not in ("a", "v", "c"):
        raise ValueError("Некорректный идентификатор видео или режим")
    if expected_duration is not None and not duration_matches(float(expected_duration), expected_duration):
        raise ValueError("Некорректная длительность видео")
    return {"version": 1, "folder": str(folder.resolve()), "video_id": vid,
            "url": "https://www.youtube.com/watch?v=" + vid, "route": route,
            "selector": {"a": AUDIO, "v": VIDEO, "c": COMBINED_AUDIO}[route],
            "expected_duration": expected_duration}


def bound_stage(folder, vid, route, expected_duration):
    owner = stage_owner(folder, vid, route, expected_duration)
    stage = folder / (".download-" + vid + "-" + route)
    marker = stage / "owner.json"
    try:
        stage.mkdir()
    except FileExistsError:
        if (not stage.is_dir() or folders.linked(stage) or stage.resolve().parent != folder.resolve()
                or not safe_regular(marker) or read(marker) != owner):
            raise RuntimeError("Архив возобновления не соответствует выбранному видео; файлы оставлены без изменений")
    else:
        temp_marker = stage / "owner.tmp"
        with temp_marker.open("x", encoding="utf-8") as f:
            json.dump(owner, f, ensure_ascii=False, allow_nan=False)
            f.flush()
            os.fsync(f.fileno())
        commit_new_file(temp_marker, marker)
    # Admit only exact downloader-owned names; reject unexpected links, folders,
    # data files and hardlinks rather than risk modifying somebody else's file.
    media_ext = r"(?:mp4|m4a|webm|opus|ogg|aac|mp3|mkv|mov|ts)"
    candidate = re.compile(re.escape(vid) + r"(?:\.f[\w-]+)?(?:\.temp)?\." + media_ext +
                           r"(?:\.part(?:-Frag\d+(?:\.part)?)?|\.ytdl|\.temp)?")
    quarantined = re.compile(r"failed-[0-9a-f]{32}-" + re.escape(vid) + r"(?:\.f[\w-]+)?(?:\.temp)?\.(?:" + media_ext + r"|json)")
    for item in stage.iterdir():
        if not safe_regular(item) or not (item.name in ("owner.json","attempts.jsonl","verified-combined.json")
                or candidate.fullmatch(item.name) or quarantined.fullmatch(item.name)):
            raise RuntimeError("Неизвестный файл в папке возобновления; данные оставлены без изменений")
    return stage


def quarantine_final(stage, vid):
    # Never resume an apparently complete file after a failed command. Preserve
    # it byte-for-byte separately; genuine .part/.ytdl companions remain.
    final = re.compile(re.escape(vid) + r"(?:\.f[\w-]+)?(?:\.temp)?\.(?:mp4|m4a|webm|opus|ogg|aac|mp3|mkv|mov|ts)")
    for p in stage.iterdir():
        if final.fullmatch(p.name) and p.suffix.casefold() not in (".part",".ytdl",".temp"):
            if not safe_regular(p):
                raise RuntimeError("Небезопасный файл в папке возобновления")
            p.rename(stage / ("failed-" + uuid.uuid4().hex + "-" + p.name))


def record_attempt(stage, attempts, **record):
    record["at"] = datetime.datetime.now().isoformat(timespec="seconds")
    log = stage / "attempts.jsonl"
    if log.exists() and not safe_regular(log) or folders.linked(log):
        raise RuntimeError("Небезопасный журнал загрузки")
    with log.open("a", encoding="utf-8") as f:
        f.write(json.dumps(record, ensure_ascii=False) + "\n")
        f.flush()
        os.fsync(f.fileno())
    if attempts is not None:
        attempts.append(record)


def retry_download(stage, vid, route, expected_duration, report, stop, attempts):
    # Any step in this operation is capped at three external attempts. A new
    # explicit user run can resume the same pinned partial bytes.
    operation = uuid.uuid4().hex
    if stop is not None and stop.is_set():
        raise DownloadPaused("Загрузка приостановлена; незавершённые данные сохранены")
    quarantine_final(stage, vid)
    for n in range(1, 4):
        if stop is not None and stop.is_set():
            raise DownloadPaused("Загрузка приостановлена; незавершённые данные сохранены")
        report(f"Загрузка: попытка {n}/3")
        began = time.monotonic()
        record_attempt(stage, None, operation=operation, route=route, attempt=n, status="started")
        try:
            path = download_file(stage, vid, route != "a", combined_audio=route == "c",
                                 expected_duration=expected_duration)
        except (RuntimeError, OSError, subprocess.TimeoutExpired) as exc:
            record_attempt(stage, attempts, operation=operation, route=route, attempt=n,
                           status="retryable" if isinstance(exc,TransientDownloadError) else "failed",
                           reason=str(exc)[:160], seconds=round(time.monotonic()-began,3))
            quarantine_final(stage, vid)
            if not isinstance(exc, TransientDownloadError):
                raise
            if n == 3:
                raise DownloadRetryExhausted("Три попытки загрузки не удались: " + str(exc)
                                   + ". Данные незавершённой загрузки сохранены, если они получены; можно продолжить.") from exc
            delay = n * 2
            report(f"Временная ошибка: {exc}. Повтор через {delay} с (попытка {n+1}/3).")
            if stop is not None:
                if stop.wait(delay):
                    raise DownloadPaused("Загрузка приостановлена; незавершённые данные сохранены")
            else:
                time.sleep(delay)
        else:
            record_attempt(stage, attempts, operation=operation, route=route, attempt=n,
                           status="verified", seconds=round(time.monotonic()-began,3))
            return path


def download(folder, vid, video, *, combined_audio=False, expected_duration=None,
             report=lambda _s: None, stop=None, attempts=None):
    if combined_audio:
        raise ValueError("Резервное видео скачивается только внутри закрытой папки")
    route = "v" if video else "a"
    with download_lock(folder):
        stage = bound_stage(folder, vid, route, expected_duration)
        path = retry_download(stage, vid, route, expected_duration, report, stop, attempts)
        return commit_new_file(path, folder / path.name)


def timed(timings, key, fn):
    start = time.monotonic()
    try:
        return fn()
    finally:
        timings[key] = round(time.monotonic() - start, 3)


def download_combined_audio(folder, vid, timings, report, expected_duration=None, stop=None, attempts=None):
    final = folder / (vid + ".m4a")
    if final.exists() or final.is_symlink():
        raise RuntimeError("Сохранённое аудио не будет перезаписано")
    report("Отдельной аудиодорожки нет. Скачиваю общедоступное видео для извлечения звука…")
    try:
        with download_lock(folder):
            stage = bound_stage(folder, vid, "c", expected_duration)
            combined = stage / (vid + ".mp4")
            receipt = stage / "verified-combined.json"
            proof = read(receipt)
            if not (isinstance(proof,dict) and safe_regular(combined)
                    and proof == {"file": combined.name, "sha256": tool.digest(combined)}
                    and valid_file(combined, True, expected_duration)):
                combined = timed(timings, "audio_combined_download",
                    lambda: retry_download(stage, vid, "c", expected_duration, report, stop, attempts))
                # Immutable receipt for a verified complete combined file. A
                # stale/corrupt receipt is not reused or overwritten silently.
                if receipt.exists():
                    receipt.rename(stage / ("failed-" + uuid.uuid4().hex + "-" + vid + ".json"))
                with receipt.open("x",encoding="utf-8") as f:
                    json.dump({"file":combined.name,"sha256":tool.digest(combined)},f)
                    f.flush()
                    os.fsync(f.fileno())
            else:
                report("Использую ранее проверенное видео для извлечения звука…")
            if stop is not None and stop.is_set():
                raise DownloadPaused("Загрузка приостановлена; проверенное видео сохранено")
            def extract():
                with tempfile.TemporaryDirectory(prefix=".audio-", dir=folder) as td:
                    temp = Path(td) / (vid + ".m4a")
                    execute([str(tool.FFMPEG), "-nostdin", "-v", "error", "-n", "-i", str(combined),
                             "-map", "0:a:0", "-c:a", "copy", "-vn", str(temp)], 300)
                    if not valid_file(temp, False, expected_duration):
                        raise RuntimeError("Извлечённое аудио не прошло проверку")
                    result = commit_new_file(temp, final)
                    # Only this tool-owned verified temporary AV is removed,
                    # and only after successful atomic publication of audio.
                    combined.unlink()
                    receipt.unlink()
                    return result
            return timed(timings, "audio_combined_extract", extract)
    except (BlockingIOError, DownloadPaused, DownloadRetryExhausted):
        raise
    except (RuntimeError, subprocess.TimeoutExpired, OSError) as exc:
        raise RuntimeError("Отдельной аудиодорожки нет; резервный формат: " + str(exc)[:135]) from exc


def acquire(folder, vid, mode, timings, report, expected_duration=None, stop=None, attempts=None):
    video = folder / (vid + ".mp4")
    audio = next((folder / (vid + "." + ext) for ext in CACHED if (folder / (vid + "." + ext)).exists()), None)
    if mode != "audio":
        report("Проверяю видео со звуком…")
        if not video.exists():
            video = timed(timings, "video_download", lambda: download(folder, vid, True, expected_duration=expected_duration, report=report,
                                                                            stop=stop, attempts=attempts))
        elif not valid_file(video, True, expected_duration):
            raise RuntimeError("Сохранённое видео неполное или повреждено. Для восстановления нужна проверка; файл оставлен без изменений.")
        if mode == "video":
            return video
    if audio:
        if not valid_file(audio, False, expected_duration):
            raise RuntimeError("Сохранённое аудио неполное или повреждено. Для восстановления нужна проверка; файл оставлен без изменений.")
        return audio
    if video.exists():
        if not valid_file(video, True, expected_duration):
            raise RuntimeError("Сохранённое видео неполное или повреждено. Для восстановления нужна проверка; файл оставлен без изменений.")
        report("Извлекаю звук из видео…")
        def extract():
            with tempfile.TemporaryDirectory(prefix=".audio-", dir=folder) as td:
                temp = Path(td) / (vid + ".m4a")
                execute([str(tool.FFMPEG), "-nostdin", "-v", "error", "-n", "-i", str(video),
                         "-map", "0:a:0", "-c:a", "copy", "-vn", str(temp)], 300)
                if not valid_file(temp, False, expected_duration):
                    raise RuntimeError("Звуковая дорожка не прошла проверку")
                return commit_new_file(temp, folder / (vid + ".m4a"))
        return timed(timings, "extract_audio", extract)
    report("Скачиваю аудио…")
    try:
        return timed(timings, "audio_download", lambda: download(folder, vid, False, expected_duration=expected_duration, report=report,
                                                                            stop=stop, attempts=attempts))
    except AudioFormatUnavailable:
        return download_combined_audio(folder, vid, timings, report, expected_duration, stop, attempts)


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
                info = run["results"][vid] = {"title": item["title"], "folder": folder.name, "times": {}, "download_attempts": [], "status": "loading"}
                try:
                    source = acquire(folder, vid, mode, info["times"], lambda s: notify(vid, "loading", s),
                                     item.get("duration_sec"), stop, info["download_attempts"])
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
                except DownloadPaused as exc:
                    finish(vid, info, "pending", str(exc))
                    return run
                except DownloadRetryExhausted as exc:
                    finish(vid, info, "pending", str(exc))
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
