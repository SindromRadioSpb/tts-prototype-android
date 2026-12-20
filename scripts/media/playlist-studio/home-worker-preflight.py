"""Site queue bridge to the shared Playlists preflight (one local audio file)."""
import argparse
import json
import re
import signal
import sys
import threading
from pathlib import Path

import asr_preflight
from audio_only_preflight import CAPTION_INVENTORY_HOLDS, inventory_for_missing_caption


MARKER = "LP_ASR_PREFLIGHT "


def emit(vid, status, **extra):
    print(MARKER + json.dumps({"schema_version": asr_preflight.VERSION, "video_id": vid,
                              "status": status, **extra}, ensure_ascii=True), flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--audio", type=Path, required=True)
    parser.add_argument("--video-id", required=True)
    parser.add_argument("--yt-dlp", required=True)
    args = parser.parse_args()
    vid = args.video_id
    audio = args.audio.resolve()
    if (not re.fullmatch(r"[A-Za-z0-9_-]{11}", vid) or audio.stem != vid or
            not audio.is_file() or args.audio.is_symlink()):
        emit(vid, "invalid")
        return 0
    stop = threading.Event()

    def on_signal(*unused):
        stop.set()

    for sig in [signal.SIGINT, signal.SIGTERM, getattr(signal, "SIGBREAK", None)]:
        if sig is not None:
            signal.signal(sig, on_signal)

    def report(message):
        print(message, file=sys.stderr, flush=True)

    try:
        vtt = asr_preflight.fetch(vid, stop=stop, yt_dlp=args.yt_dlp)
        vtt = inventory_for_missing_caption(vtt, vid, stop=stop, yt_dlp=args.yt_dlp)
        if stop.is_set() or vtt["state"] == "cancelled":
            emit(vid, "cancelled")
            return 0
        if vtt["state"] in {"network_paused", "network_review_required"}:
            emit(vid, vtt["state"])
            return 0
        # Imported only after the caption request: an upstream refusal needs no GPU.
        from batch_asr import gpu_batch
        with gpu_batch(stop, report, wait_if_busy=False) as recognize:
            if recognize is None or stop.is_set():
                emit(vid, "cancelled" if stop.is_set() else "busy")
                return 0
            result = recognize(audio, vtt)
        status = result["preflight_status"]
        if stop.is_set():
            emit(vid, "cancelled")
            return 0
        if status in {"review_required", "ready"} and vtt["state"] in CAPTION_INVENTORY_HOLDS:
            emit(vid, vtt["state"], unresolved=result["preflight_unresolved"])
            return 0
        if status != "ready":
            emit(vid, status, unresolved=result["preflight_unresolved"])
            return 0
        name = result["zip"]
        if not re.fullmatch(re.escape(vid) + r"_ASR(?:_[0-9]+)?\.zip", name):
            emit(vid, "invalid")
            return 0
        archive = audio.parent / name
        if archive.is_symlink() or not asr_preflight.verified_archive(archive):
            emit(vid, "invalid")
            return 0
        proof = json.loads(asr_preflight.proof_path(archive).read_text(encoding="utf-8"))
        if proof.get("source_audio_sha256") != asr_preflight.digest(audio):
            emit(vid, "invalid")
            return 0
        emit(vid, "ready", archive=name, archive_sha256=proof["archive_sha256"], unresolved=0, mode=proof.get("mode", "captioned"))
        return 0
    except KeyboardInterrupt:
        emit(vid, "cancelled")
        return 0
    except Exception as error:
        # Exception message may contain external URLs or local data, not a wire field.
        print("Preflight failed: " + type(error).__name__, file=sys.stderr, flush=True)
        emit(vid, "invalid")
        return 0


if __name__ == "__main__":
    raise SystemExit(main())
