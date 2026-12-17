"""Offline Hebrew profiles. Each job owns its immutable decode policy."""
import hashlib
import re
import os
from pathlib import Path
from functools import lru_cache

from .asr_constants import model_identity, decode_parameters
from . import companion_settings

FULL = "ivrit-ai/whisper-large-v3-ct2"
REV = "e9ed4a4a98d761b0f617d668303de2c514236c66"
HASHES = {
    "model.bin": "765965efd777190f76e8b337520056f00d68e48bb99b2f95d28670b2364a02ce",
    "config.json": "806f7e8837f03fca9aedfefc226a2bf5a3eff974402962776a5b1ef574aa8afc",
    "tokenizer.json": "6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca",
    "vocabulary.json": "c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
    "preprocessor_config.json": "7ccc62c6f2765af1f3b46c00c9b5894426835a05021c8b9c01eecb6dfb542711",
}
SIZES = dict(zip(HASHES, (3087284276, 1536, 2480617, 1068114, 340)))
VAD = dict(threshold=.3, min_silence_duration_ms=500, speech_pad_ms=400)


def full_path():
    roots = [Path(os.environ.get("HF_HOME") or Path.home()/".cache"/"huggingface")/"hub"]
    if os.environ.get("HF_HUB_CACHE"):
        roots.insert(0, Path(os.environ["HF_HUB_CACHE"]))
    if os.name == "nt":
        from ctypes import windll
        roots.extend(Path(d + ":/huggingface/hub") for d in "CDEFGHIJKLMNOPQRSTUVWXYZ"
                     if windll.kernel32.GetDriveTypeW(d + ":/") == 3)
    for root in roots:
        folder = root / ("models--" + FULL.replace("/", "--")) / "snapshots" / REV
        if all((folder / name).is_file() for name in HASHES):
            return folder
    return None


@lru_cache(maxsize=10)
def _verify(path, size, modified, inode):
    if size != SIZES[path.name]:
        raise ValueError("FULL_MODEL_SIZE: " + path.name)
    digest = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(4194304), b""):
            digest.update(block)
    if digest.hexdigest() != HASHES[path.name]:
        raise ValueError("FULL_MODEL_HASH: " + path.name)


def verified_full():
    folder = full_path()
    if folder is None:
        raise FileNotFoundError("Install " + FULL + "@" + REV + " or select Fast")
    for name in HASHES:
        path = folder / name
        st = path.stat()
        _verify(path, st.st_size, st.st_mtime_ns, st.st_ino)
    return str(folder)


def identity(mode):
    if mode == "fast":
        return dict(model_identity(), mode="fast")
    if mode not in ("quality", "maximum"):
        raise ValueError("ASR_MODE")
    decode = decode_parameters()
    if mode == "maximum":
        decode.update(core_sec=15, context_sec=4, selection=dict(VAD), gap_ms=1800, seed=20261012)
    return dict(mode=mode, model_id=FULL, revision=REV, model_bin_sha256=HASHES["model.bin"],
                model_bin_repository_bytes=SIZES["model.bin"], runtime_file_sha256=dict(HASHES),
                runtime_file_bytes=dict(SIZES), snapshot_bytes=sum(SIZES.values()),
                format="CTranslate2", decode=decode)


def selected():
    mode = companion_settings.resolve("asr_mode")["value"]
    if mode != "fast" and full_path() is None:
        # Legacy Turbo-only installations show the limited choice in Settings.
        return identity("fast")
    return identity(mode)


def compatible(model):
    return model == model_identity() or (isinstance(model, dict) and
        model.get("mode") in ("fast", "quality", "maximum") and model == identity(model["mode"]))


def uncovered(words, speech, length):
    cursor = 0
    for w in words + [dict(start_ms=length, end_ms=length)]:
        end = w["start_ms"]
        if end - cursor >= 1800 and any(min(b, end)-max(a, cursor) >= 1400 for a,b in speech):
            for a in range(cursor, end, 15000):
                yield a, min(a + 15000, end)
        cursor = max(cursor, w["end_ms"])


def visible_token(text):
    # A standalone RTL control is formatting, never a spoken word.
    return bool(re.sub(r"[\s\u200e\u200f\u202a-\u202e]", "", text))


def grouped(words):
    rows = []
    for w in sorted(words, key=lambda x: x["start_ms"]):
        start, end = w["start_ms"], w["end_ms"]
        if end <= start or not visible_token(w["text"]):
            continue
        if rows:
            prev = rows[-1]["words"][-1]
            if start < prev["end_ms"]:
                # Two views of one boundary word may differ in punctuation.
                # Never dedupe by text alone. Keep disjoint repeated replies.
                if re.sub(r"\W", "", prev["text"]) == re.sub(r"\W", "", w["text"]):
                    continue
                # Restrict the incoming mark to its measured, unshared tail.
                # Preserve an ambiguous contained token as text without a fake clock.
                if end <= prev["end_ms"]:
                    rows[-1]["text"] += " " + w["text"]
                    continue
                start = prev["end_ms"]
                w = dict(w, start_ms=start)
        if (not rows or start-prev["end_ms"] > 550 or len(rows[-1]["words"]) >= 12
                or prev["text"].endswith((".", "?", "!"))):
            rows.append(dict(ordinal=len(rows), start=start/1000, text="", words=[]))
        row = rows[-1]
        row["words"].append(w)
        row["text"] = (row["text"] + " " + w["text"]).strip()
        row["end"] = max(row.get("end", 0), end/1000)
    return rows


def maximum(model, path, options):
    import ctranslate2
    from faster_whisper.audio import decode_audio
    from faster_whisper.vad import get_speech_timestamps, VadOptions
    pcm = decode_audio(str(path), sampling_rate=16000)
    length = len(pcm)//16
    speech = [(c["start"]//16, c["end"]//16) for c in
              get_speech_timestamps(pcm, VadOptions(**VAD))]

    def window(a, b, context, repair=False):
        lo = max(0, a-context)
        ctranslate2.set_random_seed(20261012)
        stream, _ = model.transcribe(pcm[lo*16:(b+context)*16].copy(), **options)
        for segment in stream:
            for w in segment.words or []:
                start, end = lo+round(w.start*1000), lo+round(w.end*1000)
                if not (0 <= start < end <= length and 2*a <= start+end < 2*b):
                    continue
                if repair and (start < a or end > b or w.probability < .45):
                    continue
                if w.word.strip():
                    yield dict(text=w.word.strip(), start_ms=start, end_ms=end)

    words = []
    for a in range(0, length, 15000):
        b = min(length, a+15000)
        if any(left < b and right > a for left,right in speech):
            words.extend(window(a, b, 4000))
    gaps = list(uncovered(words, speech, length))
    extra = [w for a,b in gaps for w in window(a, b, 2000, True)]
    return grouped(words + extra), dict(reviewed=len(gaps), recovered=len(extra))
