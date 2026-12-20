"""Playlist destinations. An immutable video ID identifies files, never a mutable title."""
from functools import lru_cache
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tempfile
import unicodedata

from playlist_catalog import LIST_ID, VIDEO_ID

STYLES = {"number": "Номер и название", "title": "Только название", "id": "Код YouTube"}
BAD = re.compile(r'[\x00-\x1f<>:"/\\|?*\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]+')
RESERVED = re.compile(r"^(?:CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])(?:[ .]|$)", re.I)
ENTRY = re.compile(r"^([A-Za-z0-9_-]{11})(?:\.(?:mp4|webm|m4a|ogg|opus|aac|mp3)(?:\.part.*)?|_ASR(?:_\d+)?(?:_partial)?\.zip)$")
# Leave room for yt-dlp intermediates and ASR/private/current_input_16k_f32le.pcm.
MAX_MATERIAL = 180
MARKER = "Источник.txt"


def units(value):
    return len(str(value).encode("utf-16-le")) // 2


def trim(value, budget):
    return value.encode("utf-16-le")[:budget * 2].decode("utf-16-le", "ignore").rstrip(" .—-\u200d")


def safe(value, fallback):
    text = unicodedata.normalize("NFC", value or "")
    text = re.sub(r"(?:\s*—\s*)+", " — ", BAD.sub(" — ", text))
    text = " ".join(text.split()).strip(" .—") or fallback
    return "_" + text if RESERVED.match(text) else text


def linked(p):
    return p.is_symlink() or (p.exists() and bool(getattr(p.stat(follow_symlinks=False), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT))


def path_key(base, key):
    if not LIST_ID.fullmatch(key):
        raise ValueError("Неверный идентификатор плейлиста")
    return base / ".playlists" / (key + ".json")


def atomic_save(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False) as tmp:
        json.dump(data, tmp, ensure_ascii=False, indent=2)
        tmp.flush()
        os.fsync(tmp.fileno())
    Path(tmp.name).replace(path)


def setting(base, key):
    file = path_key(base, key)
    if not file.exists():
        return base / key, "number"
    saved = json.loads(file.read_text(encoding="utf-8"))
    root = Path(saved["folder"])
    if not root.is_absolute() or saved.get("playlist_id") != key or saved.get("style") not in STYLES:
        raise ValueError("Проверьте настройки папки плейлиста")
    return root, saved["style"]


def remember(base, key, root, style):
    atomic_save(path_key(base,key), dict(playlist_id=key,folder=str(root),style=style))


def validate_root(base, path):
    full = Path(path)
    if not full.is_absolute() or ".." in full.parts or not full.name or str(full).startswith("\\\\"):
        raise ValueError("Укажите полный путь к папке на локальном диске")
    if any(BAD.search(p) or p.endswith((" ", ".")) or RESERVED.match(p) for p in full.parts[1:]):
        raise ValueError("Недопустимое имя папки Windows")
    if linked(full) or full.resolve() != full:
        raise ValueError("Выберите обычную папку без ссылок и перенаправлений")
    if full == base or full == base / ".playlists" or base / ".playlists" in full.parents:
        raise ValueError("Для каждого плейлиста нужна отдельная папка")
    if units(full)>MAX_MATERIAL-24:
        raise ValueError("Выберите более короткий путь к плейлисту")
    return full


def ensure_bound(root, key):
    if linked(root) or not root.is_dir() or not (root/"playlist.json").is_file():
        raise ValueError("Архив недоступен. Проверьте подключение диска и путь.")
    file = root/"playlist.json"
    if linked(file) or json.loads(file.read_text(encoding="utf-8")).get("playlist_id") != key:
        raise ValueError("В этой папке находится другой плейлист")


def unique(root, name, occupied, limit):
    for i in range(1,10001):
        suffix="" if i==1 else f" ({i})"
        stem=trim(name, limit-units(suffix))
        if not stem:
            raise ValueError("Выберите более короткий путь")
        title=stem+suffix
        if title.casefold() not in occupied and not os.path.lexists(root/title):
            occupied.add(title.casefold())
            return root/title
    raise ValueError("Слишком много совпадающих названий")


def init_playlist(base, data):
    key = data["playlist_id"]
    root, style = setting(base,key)
    if path_key(base,key).exists() or root.exists():
        ensure_bound(root,key)
    else:
        base.mkdir(exist_ok=True,parents=True)
        title=data.get("title") if data.get("title")!=key else None
        root=unique(base,safe(title,"Плейлист"),set(),min(96,MAX_MATERIAL-units(base)-26))
        validate_root(base,root)
        root.mkdir()
    atomic_save(root/"playlist.json",data)
    remember(base,key,root,style)
    index.cache_clear()
    return root


def material_name(root, item, style="number"):
    vid=item["video_id"]
    if not VIDEO_ID.fullmatch(vid) or style not in STYLES:
        raise ValueError("Не удалось определить видео")
    if style=="id":
        return vid
    limit=MAX_MATERIAL-units(root)-1
    if limit<20:
        raise ValueError("Путь слишком длинный. Выберите папку ближе к корню диска.")
    prefix=f"{int(item['index']):03d} — " if style=="number" else ""
    return trim(prefix+safe(item.get("title"),"Видео"),min(120,limit))


def identify(folder):
    if not folder.is_dir() or linked(folder) or folder.name=="reports":
        return None
    # An old download may still contain only a partial stream.
    found=set()
    for p in folder.iterdir():
        hit=ENTRY.fullmatch(p.name)
        if hit and p.is_file() and not linked(p):
            found.add(hit.group(1))
    marker=folder/MARKER
    if marker.is_file() and not linked(marker):
        with marker.open("r",encoding="utf-8-sig",errors="replace") as f:
            url=f.readline(200).strip()
        m=re.fullmatch(r"https://www\.youtube\.com/watch\?v=([\w-]{11})",url,re.ASCII)
        if m:
            found.add(m.group(1))
    if len(found)>1:
        raise ValueError("В папке есть файлы разных видео: "+folder.name)
    if found:
        return next(iter(found))
    return None


@lru_cache(maxsize=16)
def index(root):
    result={}
    if root.is_dir():
        for folder in root.iterdir():
            vid=identify(folder)
            if vid:
                if vid in result:
                    raise ValueError("Есть две папки одного видео: "+vid)
                result[vid]=folder.name
    return result


def item_folder(root, vid):
    if not VIDEO_ID.fullmatch(vid or ""):
        raise ValueError("Неверный идентификатор видео")
    name=index(root).get(vid)
    if name:
        return root/name
    legacy=root/vid
    return legacy if legacy.is_dir() and not linked(legacy) else None


def obtain(root, item, style):
    vid=item["video_id"]
    folder=item_folder(root,vid)
    if folder:
        if not folder.is_dir() or linked(folder) or (identify(folder) or folder.name)!=vid:
            raise ValueError("Папка изменилась. Откройте плейлист заново.")
        return folder
    name=material_name(root,item,style)
    folder=unique(root,name,set(),MAX_MATERIAL-units(root)-1)
    folder.mkdir()
    with (folder/MARKER).open("x",encoding="utf-8") as f:
        f.write("https://www.youtube.com/watch?v="+vid+"\n"+item["title"]+"\n")
    index(root)[vid]=folder.name
    return folder


def checked_members(entry):
    candidates=[entry]
    if entry.is_dir():
        candidates.extend(entry.rglob("*"))
    for p in candidates:
        if linked(p) or not (p.is_file() or p.is_dir()) or not p.resolve().is_relative_to(entry):
            raise ValueError("В архиве найдена ссылка или специальный файл")
    return candidates


def choose(base, data, destination, style):
    """Move by rename within a volume. On a different volume verify copies and keep originals."""
    key=data["playlist_id"]
    old, prior=setting(base,key)
    if style not in STYLES:
        raise ValueError("Неизвестный формат названия")
    ensure_bound(old,key)
    if old.resolve()!=old:
        raise ValueError("Проверьте исходную папку")
    old=old.resolve()
    new=validate_root(base,Path(destination))
    if not old.is_absolute() or old==base.resolve():
        raise ValueError("Проверьте исходную папку")
    if old!=new:
        if old in new.parents or new in old.parents:
            raise ValueError("Папки не должны находиться одна в другой")
        if new.exists() and (not new.is_dir() or any(new.iterdir())):
            raise ValueError("Папка занята. Создайте отдельную пустую папку для плейлиста.")
        for parent in new.parents:
            if (parent/"playlist.json").exists():
                raise ValueError("Эта папка находится внутри другого плейлиста")
    index.cache_clear()
    by_id=index(old)
    items={x["video_id"]:x for x in data["items"] if not x["reason"]}
    changes=[]
    taken=set()
    for vid,name in by_id.items():
        src=old/name
        title=name
        if vid in items and (prior!=style or name==vid):
            title=material_name(new,items[vid],style)
        if new==old and title==name:
            continue
        dest=unique(new,title,taken,MAX_MATERIAL-units(new)-1)
        changes.append((src,dest))
    if old!=new:
        for name in ("last-run.json","reports","playlist.json"):
            src=old/name
            if src.exists():
                changes.append((src,new/name))
    for src,dst in changes:
        if src.parent!=old or dst.parent!=new or linked(src) or dst.exists():
            raise ValueError("Проверьте папки. Существующие файлы не заменяются.")
        for p in checked_members(src):
            if units(dst/p.relative_to(src))>247:
                raise ValueError("Слишком длинный путь. Выберите более короткое название.")
    new.mkdir(exist_ok=True,parents=True)
    copying=old.stat().st_dev!=new.stat().st_dev
    moved=[]
    try:
        for src,dst in changes:
            if os.path.lexists(dst):
                raise FileExistsError(str(dst))
            if copying:
                if src.is_dir():
                    shutil.copytree(src,dst)
                else:
                    shutil.copy2(src,dst)
                for p in checked_members(src):
                    if not p.is_file():
                        continue
                    other=dst/p.relative_to(src) if src.is_dir() else dst
                    with p.open("rb") as a, other.open("rb") as b:
                        if hashlib.file_digest(a,"sha256").digest()!=hashlib.file_digest(b,"sha256").digest():
                            raise OSError("Проверка копии не пройдена")
            else:
                src.rename(dst)
                moved.append((src,dst))
        ensure_bound(new,key)
        index.cache_clear()
        if not set(by_id).issubset(index(new)):
            raise ValueError("Не удалось найти все файлы на новом месте")
        remember(base,key,new,style)
    except Exception:
        for src,dst in reversed(moved):
            if dst.exists() and not os.path.lexists(src):
                dst.rename(src)
        raise
    finally:
        index.cache_clear()
    if old!=new and not copying and old.parent==base and old.name==key:
        try:
            old.rmdir()  # Only the now empty legacy playlist folder.
        except OSError:
            pass
    return new,copying
