"""Run the installed ASR unchanged, sharing one verified GPU model within a small batch."""
import contextlib
import gc
import json
import os
import sys
import time
from pathlib import Path

ROOT = Path(os.environ.get("LINGUIST_ASR_ROOT", r"F:\datasets_models\LinguistPro_ASR_Tool"))
sys.path.insert(0, str(ROOT))
import asr_tool as tool
import windowed_backend as windows

Windowed = windows.make_backend(tool.RealBackend, tool)


class WarmBackend(Windowed):
    def prepare(self):
        if self.model is None:
            return super().prepare()
        return self.versions.copy()

    def load(self):
        if self.model is None:
            super().load()

    def close(self):
        # The batch owns the model. Do not retain PCM, callbacks or a job between files.
        self.job = self.event = None

    def release(self):
        tool.RealBackend.close(self)
        gc.collect()


@contextlib.contextmanager
def gpu_batch(stop, report):
    """Hold the installed cross-process lock continuously until the GPU model is gone."""
    lock_type = tool.RunLock
    while not stop.is_set():
        lock = lock_type(tool.APP_ROOT)
        try:
            lock.__enter__()
            break
        except tool.UserIssue as exc:
            if exc.code != "busy":
                raise
            report("Видеокарта занята очередью. Жду освобождения…")
            stop.wait(10)
    else:
        yield None
        return
    # The playlist app is a dedicated single-worker process. Nested run_job calls
    # borrow the held lock on this thread only. Other processes use the original lock.
    import threading
    owner = threading.get_ident()

    def borrow(root):
        if threading.get_ident() == owner and root == tool.APP_ROOT and lock.file is not None:
            return contextlib.nullcontext(lock)
        return lock_type(root)

    backend = WarmBackend()
    try:
        tool.RunLock = borrow

        def recognize(source):
            retry = {}
            def event(text):
                if text.startswith("Перепроверка речи"):
                    retry.setdefault("start", time.monotonic())
                if text.startswith("Перепроверено участков") and "start" in retry:
                    retry["seconds"] = round(time.monotonic() - retry["start"], 3)
                report(text)
            reused = backend.model is not None
            result = tool.run_job(source, backend_factory=lambda: backend, announce=event)
            if not result["completed"] or not result["archive"]:
                backend.release()
                raise RuntimeError((result["manifest"].get("error") or {}).get("message", "Нет полного ASR-архива"))
            data = json.loads((Path(result["job_dir"]) / "review.json").read_text(encoding="utf-8"))
            gaps = data["gap_retry"]
            return dict(zip=Path(result["archive"]).name, timings=result["manifest"]["timings"],
                        words=result["manifest"]["words"], reused_model=reused,
                        retry_seconds=retry.get("seconds", 0), retry_count=len(gaps["attempts"]),
                        recovered_words=gaps["recovered_words"])
        yield recognize
    finally:
        try:
            backend.release()
        finally:
            tool.RunLock = lock_type
            lock.__exit__(None, None, None)
