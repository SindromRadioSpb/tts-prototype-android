"""Run the exact offline legacy archive/transfer suites without installed dependencies.

Only interfaces to the external Windows ASR runtime and Tk are fixture-bound.
The repository's Ready, archive, legacy preflight, and Mentor guards are real.
"""
import hashlib
import json
import os
from pathlib import Path
import sys
import tempfile
from types import ModuleType
import unittest
from unittest.mock import patch


def prohibited(*_args, **_kwargs):
    raise AssertionError("Synthetic legacy CI must not use a model, audio decoder, GUI or network")


def json_save(path, value):
    path.write_text(json.dumps(value, ensure_ascii=False, allow_nan=False), encoding="utf-8")


def fixture_views(root, rows, info):
    json_save(root / "raw/segments.json", {"segments": rows, "transcription_info": info})
    for suffix in ("txt", "srt", "vtt"):
        (root / ("transcript." + suffix)).write_text("synthetic representation", encoding="utf-8")


def fixture_verify(root, rows, duration):
    assert 0 < duration and all(0 <= r["start"] < r["end"] <= duration for r in rows)
    assert json.loads((root / "raw/segments.json").read_text(encoding="utf-8"))["segments"] == rows
    return {"fixture_validated": True}


def module(name, **attributes):
    m = ModuleType(name)
    m.__dict__.update(attributes)
    return m


class UserIssue(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


class EngineFixture:
    model = None
    prepare = load = prohibited

    def set_job_context(self, job, event):
        self.job, self.event = job, event


def run(*, targeted=False):
    with tempfile.TemporaryDirectory() as temp:
        engine = module("asr_tool", ALLOWED=("raw/segments.json", "raw/segments.jsonl", "raw/windows.jsonl",
            "transcript.txt", "transcript.srt", "transcript.vtt", "review.json", "qc.json", "report.txt", "run.log", "README.txt"),
            MODEL_ID="synthetic", REVISION="fixture-v1", MODEL_SHA="f"*64, MODEL_ASSET_PINS={"fixture": "e"*64},
            APP_ROOT=Path(temp), RealBackend=EngineFixture, RunLock=prohibited, UserIssue=UserIssue,
            save_json=json_save, write_views=fixture_views, verify_outputs=fixture_verify, qc=lambda *_: {},
            privacy_ok=lambda path: path.is_file(), run_job=prohibited, decode=prohibited,
            configure_environment=prohibited, digest=lambda path: hashlib.sha256(path.read_bytes()).hexdigest())
        windows = module("windowed_backend", make_backend=lambda *_: EngineFixture,
                         timing_flags=lambda rows: (0, 0))
        tk = module("tkinter", ttk=module("ttk"), messagebox=module("messagebox"), Tk=prohibited)
        numpy = module("numpy", asarray=lambda pcm, **_: pcm, array=prohibited, float32=object())
        previous_modules = {"asr_tool": engine, "windowed_backend": windows, "numpy": numpy, "tkinter": tk}
        with patch.dict(sys.modules, previous_modules), patch.dict(os.environ,
             {"LOCALAPPDATA": temp, "LINGUIST_ASR_ROOT": temp, "LP_PLAYLIST_DIR": temp}), \
             patch.object(sys, "path", list(sys.path)), \
             patch("subprocess.Popen", side_effect=prohibited), \
             patch("urllib.request.urlopen", side_effect=prohibited):
            suite = unittest.defaultTestLoader.loadTestsFromNames(
                ["test_targeted_revision", "test_targeted_desktop", "test_targeted_review_ledger"] if targeted else
                ["test_ready", "test_legacy_preflight", "test_ready_legacy_integration",
                 "test_ready_history", "test_ready_transfer_guards", "test_handoff_capability", "test_ready_site_status", "test_source_revision"])
            return unittest.TextTestRunner(verbosity=2).run(suite).wasSuccessful()


if __name__ == "__main__":
    if sys.argv[1:] not in ([], ["--targeted"]):
        raise SystemExit("usage: run_legacy_contract_tests.py [--targeted]")
    raise SystemExit(0 if run(targeted=sys.argv[1:] == ["--targeted"]) else 1)
