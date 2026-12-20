"""List public YouTube metadata only. Shared by the Windows app and the owner preview."""
import json
import re
import subprocess
import sys
from urllib.parse import parse_qs, urlsplit

LIST_ID = re.compile(r"(?:PL|UU|OLAK5uy_)[A-Za-z0-9_-]{8,80}")
VIDEO_ID = re.compile(r"[A-Za-z0-9_-]{11}")
MAX_ENTRIES = 2000
FIELDS = "%(.{id,title,duration,playlist_index,playlist_title,playlist_channel,live_status,availability,playlist_count})j"
FLAGS = ["--ignore-config", "--no-plugin-dirs", "--no-cache-dir", "--no-warnings",
         "--socket-timeout", "12", "--retries", "1", "--extractor-retries", "1"]


def playlist_id(url):
    u = urlsplit(url.strip())
    if (u.scheme not in ("https", "http") or u.netloc.lower() not in
            ("www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be")
            or not (u.path in ("/playlist", "/watch") or
                    (u.hostname == "youtu.be" and VIDEO_ID.fullmatch(u.path[1:])))):
        raise ValueError("url")
    ids = parse_qs(u.query).get("list", [])
    if len(ids) != 1 or not LIST_ID.fullmatch(ids[0]):
        raise ValueError("url")
    return ids[0]


def normalize(key, rows):
    items, seen = [], set()
    if len(rows) > MAX_ENTRIES:
        raise ValueError("limit")
    if not rows or (rows[0].get("playlist_count") or 0) > len(rows):
        raise ValueError("incomplete")
    for index, row in enumerate(rows, 1):
        vid, title, duration = row.get("id"), row.get("title"), row.get("duration")
        valid = bool(VIDEO_ID.fullmatch(vid or ""))
        if not valid or not title or title in ("[Deleted video]", "[Private video]") or row.get("availability") in ("private", "needs_auth", "subscriber_only", "premium_only"):
            reason = "unavailable"
        elif row.get("live_status") in ("is_live", "is_upcoming"):
            reason = "live"
        elif vid in seen:
            reason = "duplicate"
        else:
            reason = None
            seen.add(vid)
        items.append(dict(index=index, video_id=vid if valid else None, title=(title or "")[:500],
                          duration_sec=round(duration) if isinstance(duration, (int, float)) and duration > 0 else None,
                          reason=reason))
    return dict(playlist_id=key, title=(rows[0].get("playlist_title") or key)[:300],
                channel=(rows[0].get("playlist_channel") or "")[:200], items=items)


def catalog(key):
    if not LIST_ID.fullmatch(key):
        raise ValueError("url")
    tool = ["yt-dlp.exe"] if sys.platform == "win32" else [sys.executable, "-I", "-m", "yt_dlp"]
    cmd = tool + FLAGS + ["--flat-playlist", "--skip-download", "--abort-on-error",
                          "--playlist-end", str(MAX_ENTRIES + 1), "--print", FIELDS, "--",
                          "https://www.youtube.com/playlist?list=" + key]
    result = subprocess.run(cmd, capture_output=True, check=True, timeout=60,
                            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    return normalize(key, [json.loads(line) for line in result.stdout.splitlines() if line.strip()])


if __name__ == "__main__":
    try:
        print(json.dumps(catalog(sys.argv[1])))
    except ValueError as error:
        sys.exit(2 if str(error) == "limit" else 1)
    except (OSError, subprocess.SubprocessError):
        sys.exit(1)
