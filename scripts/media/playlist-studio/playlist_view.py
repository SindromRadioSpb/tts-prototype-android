"""Stable ordering, filters and per-video disk state for the playlist table."""
from dataclasses import dataclass
import json
from pathlib import Path
import re
import unicodedata
import zipfile

from archive import CACHED, VIDEO_ID
from folders import item_folder

STATES = {"all": "Все статусы", "new": "Не скачано", "active": "В работе", "saved": "Скачано",
          "ready": "ASR готов", "pending": "На паузе", "error": "С ошибкой", "excluded": "Недоступно"}
RANK = ("active", "pending", "error", "ready", "saved", "new", "excluded")
STEPS = {"queued": "В очереди", "loading": "Скачиваю…", "waiting": "Скачано · ждёт ASR",
         "asr": "Распознаю…", "busy": "Ждёт видеокарту", "error": "Ошибка · см. отчёт"}
REASONS = {"unavailable": "Недоступно", "duplicate": "Повтор", "live": "Прямой эфир"}


def video_url(vid):
    if not VIDEO_ID.fullmatch(vid or ""):
        raise ValueError("Неверный идентификатор видео")
    return "https://www.youtube.com/watch?v=" + vid


def natural_key(value):
    value = unicodedata.normalize("NFD", value.casefold())
    value = "".join(c for c in value if unicodedata.category(c) != "Mn")
    return tuple((1, int(part)) if part.isdecimal() else (0, part)
                 for part in re.findall(r"\d+|[^\W\d_]+", value))


def sorted_rows(rows, key, descending, state):
    if key == "index":
        return sorted(rows, key=lambda x: x["index"], reverse=descending)
    if key == "status":
        return sorted(rows, key=lambda x: RANK.index(state(x)), reverse=descending)
    field = "title" if key == "title" else "duration_sec"
    known = [x for x in rows if x.get(field)]
    unknown = [x for x in rows if not x.get(field)]
    known.sort(key=lambda x: natural_key(x[field]) if field == "title" else x[field], reverse=descending)
    return known + unknown


def valid_asr(path):
    """Quick UI check only. Full input hash + ZIP checks still run before reuse."""
    try:
        with zipfile.ZipFile(path) as z:
            if z.getinfo("manifest.json").file_size > 1024 * 1024:
                return False
            data = json.loads(z.read("manifest.json"))
            return data.get("completed") is True and {"raw/windows.jsonl","review.json"} <= set(z.namelist())
    except (ValueError, KeyError, OSError, RuntimeError, zipfile.BadZipFile):
        return False


@dataclass(frozen=True)
class Files:
    folder: Path = None
    video: Path = None
    audio: Path = None
    archive: Path = None

    @property
    def state(self):
        if self.archive:
            return "ready"
        return "saved" if self.video or self.audio else "new"

    @property
    def description(self):
        if self.archive:
            return "Скачано · ASR готов" if self.video or self.audio else "Только ASR"
        if self.video and self.audio:
            return "Скачано · видео и звук"
        if self.video or self.audio:
            return "Видео скачано" if self.video else "Аудио скачано"
        return "Не скачано"


def inspect_files(root, vid):
    if not VIDEO_ID.fullmatch(vid or ""):
        return Files()
    folder = item_folder(root,vid)
    if folder is None:
        return Files()
    try:
        if not folder.is_dir() or folder.resolve().parent != root.resolve():
            return Files()
        files = {p.name: p for p in folder.iterdir() if p.is_file() and not p.is_symlink() and p.stat().st_size}
    except OSError:
        return Files()
    video = files.get(vid + ".mp4")
    audio = next((files[vid + "." + ext] for ext in CACHED if vid + "." + ext in files), None)
    results = (p for name,p in files.items() if re.fullmatch(re.escape(vid) + r"_ASR(?:_\d+)?\.zip", name))
    archive = next((p for p in results if valid_asr(p)), None)
    return Files(folder, video, audio, archive)
