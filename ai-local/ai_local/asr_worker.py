"""Isolated process owner for the pinned faster-whisper model."""

from __future__ import annotations

import multiprocessing as mp
import queue
import threading
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .asr_constants import (
    ASR_BEAM_SIZE,
    ASR_COMPUTE_TYPE,
    ASR_CONDITION_ON_PREVIOUS_TEXT,
    ASR_DEVICE,
    ASR_LANGUAGE,
    ASR_NUM_WORKERS,
    ASR_VAD_FILTER,
    ASR_WORD_TIMESTAMPS,
)


def _worker_main(commands, responses) -> None:
    model = None
    model_path: str | None = None
    while True:
        command = commands.get()
        request_id = command.get("request_id")
        action = command.get("action")
        try:
            if action == "shutdown":
                responses.put({"request_id": request_id, "ok": True, "state": "stopped"})
                return
            if action == "ping":
                responses.put({"request_id": request_id, "ok": True, "state": "ready" if model else "unloaded"})
                continue
            if action == "load":
                requested = str(command["model_path"])
                if model is None or model_path != requested:
                    from faster_whisper import WhisperModel

                    started = time.perf_counter()
                    model = WhisperModel(
                        requested,
                        device=ASR_DEVICE,
                        compute_type=ASR_COMPUTE_TYPE,
                        num_workers=ASR_NUM_WORKERS,
                    )
                    model_path = requested
                    load_sec = time.perf_counter() - started
                else:
                    load_sec = 0.0
                responses.put({"request_id": request_id, "ok": True, "state": "ready", "load_sec": load_sec})
                continue
            if action == "transcribe":
                path = Path(str(command["chunk_path"]))
                if not path.is_file():
                    raise FileNotFoundError("physical chunk is unavailable")
                started = time.perf_counter()
                from .asr_modes import maximum, verified_full, visible_token
                mode = command.get("mode", "fast")
                if mode not in ("fast", "quality", "maximum"):
                    raise ValueError("ASR_MODE")
                requested = command.get("turbo_path") if mode == "fast" else verified_full()
                if not requested or (model is not None and requested != model_path):
                    raise RuntimeError("ASR model pin mismatch")
                if model is None:
                    from faster_whisper import WhisperModel
                    model = WhisperModel(requested, device=ASR_DEVICE, compute_type=ASR_COMPUTE_TYPE,
                                         num_workers=ASR_NUM_WORKERS, local_files_only=True)
                    model_path = requested
                options = dict(
                    language=ASR_LANGUAGE,
                    beam_size=ASR_BEAM_SIZE,
                    condition_on_previous_text=ASR_CONDITION_ON_PREVIOUS_TEXT,
                    vad_filter=ASR_VAD_FILTER,
                    word_timestamps=ASR_WORD_TIMESTAMPS,
                )
                if mode == "maximum":
                    segments, review = maximum(model, path, options)
                    responses.put(dict(request_id=request_id, ok=True, state="ready",
                                       elapsed_sec=time.perf_counter()-started, language=ASR_LANGUAGE,
                                       language_probability=1.0, segments=segments, review=review))
                    continue
                stream, info = model.transcribe(str(path), **options)
                segments = []
                for ordinal, segment in enumerate(stream):
                    segments.append({
                        "ordinal": ordinal,
                        "start": float(segment.start),
                        "end": float(segment.end),
                        "text": segment.text.strip(),
                        "words": [
                            {"text": word.word.strip(), "start_ms": round(word.start * 1000),
                             "end_ms": round(word.end * 1000)}
                            for word in (getattr(segment, "words", None) or [])
                            if visible_token(word.word) and word.end > word.start >= 0
                        ],
                    })
                responses.put({
                    "request_id": request_id,
                    "ok": True,
                    "state": "ready",
                    "elapsed_sec": time.perf_counter() - started,
                    "language": info.language,
                    "language_probability": info.language_probability,
                    "segments": segments,
                })
                continue
            raise ValueError(f"unknown worker action: {action}")
        except BaseException as exc:
            responses.put({
                "request_id": request_id,
                "ok": False,
                "error_type": type(exc).__name__,
                "error": str(exc)[:500],
            })


@dataclass(frozen=True)
class WorkerStatus:
    state: str
    pid: int | None


class AsrWorkerManager:
    def __init__(self) -> None:
        self._ctx = mp.get_context("spawn")
        self._commands = None
        self._responses = None
        self._process = None
        self._call_lock = threading.Lock()
        self._turbo_path = None
        self._full = False

    def status(self) -> WorkerStatus:
        process = self._process
        if process is None:
            return WorkerStatus("unloaded", None)
        if not process.is_alive():
            return WorkerStatus("error", process.pid)
        return WorkerStatus("running", process.pid)

    def _ensure_process(self) -> None:
        if self._process is not None and self._process.is_alive():
            return
        self._commands = self._ctx.Queue()
        self._responses = self._ctx.Queue()
        self._process = self._ctx.Process(
            target=_worker_main,
            args=(self._commands, self._responses),
            name="linguistpro-asr-worker",
            daemon=True,
        )
        self._process.start()

    def call(self, action: str, *, timeout_sec: float = 30, **payload: Any) -> dict[str, Any]:
        with self._call_lock:
            # Never unload a live CTranslate2 CUDA model to switch weights in
            # place. One process owns one snapshot for its entire lifetime.
            if action == "load":
                path = str(payload["model_path"])
                if self._full or self._turbo_path != path:
                    self.hard_cancel()
                self._turbo_path = path
                self._full = False
            if action == "transcribe":
                full = payload.get("mode", "fast") in ("quality", "maximum")
                if self._turbo_path is None:
                    raise RuntimeError("ASR model is not loaded")
                if full != self._full:
                    self.hard_cancel()
                    self._full = full
                payload["turbo_path"] = self._turbo_path
            self._ensure_process()
            assert self._commands is not None and self._responses is not None
            request_id = uuid.uuid4().hex
            self._commands.put({"request_id": request_id, "action": action, **payload})
            deadline = time.monotonic() + timeout_sec
            while True:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    raise TimeoutError(f"ASR worker {action} timed out")
                try:
                    response = self._responses.get(timeout=min(remaining, 0.2))
                except queue.Empty:
                    if self._process is None or not self._process.is_alive():
                        raise RuntimeError(f"ASR worker stopped during {action}")
                    continue
                if response.get("request_id") == request_id:
                    return response

    def load(self, model_path: Path, timeout_sec: float = 120) -> dict[str, Any]:
        return self.call("load", timeout_sec=timeout_sec, model_path=str(model_path))

    def ping(self, timeout_sec: float = 5) -> dict[str, Any]:
        return self.call("ping", timeout_sec=timeout_sec)

    def transcribe(self, chunk_path: Path, timeout_sec: float = 360, mode: str = "fast") -> dict[str, Any]:
        return self.call("transcribe", timeout_sec=timeout_sec if mode == "fast" else 1500, chunk_path=str(chunk_path), mode=mode)

    def hard_cancel(self, timeout_sec: float = 5) -> None:
        process = self._process
        if process is None:
            return
        if process.is_alive():
            process.terminate()
            process.join(timeout=timeout_sec)
            if process.is_alive():
                process.kill()
                process.join(timeout=timeout_sec)
        self._close_queues()

    def shutdown(self, timeout_sec: float = 5) -> None:
        process = self._process
        if process is None:
            return
        if process.is_alive() and self._turbo_path is not None:
            # CUDA destructors can abort at interpreter shutdown on Windows.
            self.hard_cancel(timeout_sec=timeout_sec)
            return
        if process.is_alive():
            try:
                self.call("shutdown", timeout_sec=timeout_sec)
            except (TimeoutError, OSError):
                pass
            process.join(timeout=timeout_sec)
        if process.is_alive():
            self.hard_cancel(timeout_sec=timeout_sec)
        else:
            self._close_queues()

    def _close_queues(self) -> None:
        for channel in (self._commands, self._responses):
            if channel is not None:
                try:
                    channel.close()
                except (OSError, ValueError):
                    pass
        self._commands = None
        self._responses = None
        self._process = None


asr_worker = AsrWorkerManager()
