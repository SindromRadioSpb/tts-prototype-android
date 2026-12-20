"""Run the installed ASR unchanged, sharing one verified GPU model within a small batch."""
import contextlib
import dataclasses
import asr_preflight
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

    def transcribe(self, pcm):
        original, info = super().transcribe(pcm)
        def generate():
            import numpy as np
            rows = list(original)
            self.preflight_original = rows
            def decode(start, end, beam):
                lo, hi = round(start*16000), round(end*16000)
                self.ct2.set_random_seed(tool.SEED)
                it, _ = self.model.transcribe(np.array(pcm[lo:hi]), **dict(
                    tool.PARAMS, beam_size=beam, vad_filter=False, condition_on_previous_text=False))
                local = [dataclasses.asdict(s) for s in it]
                absolute = windows.absolute_rows(local, lo, hi)
                for si, row in enumerate(absolute):
                    row["_preflight_origin"] = dict(local_model_segments=local, sample_start=lo,
                                                    sample_end=hi, segment_index=si)
                return absolute
            raw_windows = [json.loads(line) for line in (self.job/"raw/windows.jsonl").read_text(encoding="utf-8").splitlines() if line.strip()]
            canonical, self.preflight_result = asr_preflight.run(
                rows, self.preflight_vtt, len(pcm)/16000, decode, self.preflight_stop, self.event, raw_windows=raw_windows)
            if self.preflight_stop.is_set():
                self.preflight_result["status"]="cancelled"
            if self.preflight_result["status"] == "ready":
                path = self.job / "review.json"
                review = json.loads(path.read_text(encoding="utf-8"))
                attempts = review["gap_retry"]["attempts"]
                added = 0
                for row in canonical:
                    prov = row.pop("_preflight_origin", None)
                    if not prov:
                        continue
                    index = len(attempts)
                    si = prov["segment_index"]
                    source_word_indices=row.pop("_preflight_word_indices",list(range(len(row["words"]))))
                    row.pop("tokens",None)
                    row.update(source_retry_index=index, source_model_segment_index=si,
                               derived_by="gap_retry",
                               word_provenance=[dict(assignment="gap_retry",retry_index=index,
                                  model_segment_index=si,model_word_index=source_word_indices[wi],raw_word=w)
                                  for wi,w in enumerate(row["words"])])
                    attempts.append(dict(start=row["start"],end=row["end"],status="recovered",
                        context_start_sample=prov["sample_start"],context_end_sample=prov["sample_end"],
                        model_segments_local=prov["local_model_segments"],accepted=len(row["words"])))
                    added+=len(row["words"])
                if added:
                    review["gap_retry"]["recovered_words"]+=added
                    info.update(retry_windows=len(attempts),recovered_words=review["gap_retry"]["recovered_words"])
                    for i,row in enumerate(canonical,1):
                        row["id"]=i
                    review["overlapping_cues"],review["zero_duration_words"]=windows.timing_flags(canonical)
                review["preflight_v1"] = {
                    "schema_version": asr_preflight.VERSION, "status": self.preflight_result["status"],
                    "source_audio_sha256": self.preflight_source_sha,
                    "caption_language": self.preflight_vtt.get("language"),
                    "caption_sha256": self.preflight_vtt.get("sha256"),
                    "caption_url": self.preflight_vtt.get("url"),
                    "canonical_rows": len(canonical),
                    "unresolved_issue_indices": self.preflight_result["unresolved_issue_indices"],
                    "human_audio_verified": False,
                }
                if self.preflight_stop.is_set():
                    self.preflight_result["status"]="cancelled"
                else:
                    tool.save_json(path,review)
            # The archive remains readable by all existing contract consumers.
            # Model-window raw entries are preserved byte-for-byte by the original generator.
            # A held package is written with original rows only, never with unaccepted edits.
            if self.preflight_stop.is_set():
                self.preflight_result["status"]="cancelled"
            yield from canonical if self.preflight_result["status"] == "ready" else rows
        return generate(), info

    def close(self):
        # The batch owns the model. Do not retain PCM, callbacks or a job between files.
        self.job = self.event = None

    def release(self):
        tool.RealBackend.close(self)
        gc.collect()


@contextlib.contextmanager
def gpu_batch(stop, report, *, wait_if_busy=True):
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
            if not wait_if_busy:
                yield None
                return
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

        def recognize(source, vtt):
            backend.preflight_vtt, backend.preflight_stop = vtt, stop
            backend.preflight_original = None
            backend.preflight_result = None
            backend.preflight_source_sha = asr_preflight.digest(source)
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
            path = Path(result["archive"])
            result_proof = backend.preflight_result
            if result_proof is None:
                raise RuntimeError("Контроль ASR не завершён.")
            if result["manifest"]["audio"]["sha256"] != backend.preflight_source_sha:
                raise RuntimeError("ASR source changed during preflight.")
            original = json.dumps(backend.preflight_original, ensure_ascii=False, separators=(",",":")).encode("utf-8")
            result_proof.update(archive_sha256=asr_preflight.digest(path),source_audio_sha256=result["manifest"]["audio"]["sha256"],
                                model=result["manifest"]["model"],original_view_sha256=asr_preflight.hashlib.sha256(original).hexdigest())
            # Local immutable evidence, outside ZIP: server importer allowlist stays unchanged.
            path.with_name(path.name+".preflight-original.json").write_bytes(original)
            if vtt.get("state")=="ok":
                path.with_name(path.name+".original.iw-orig.vtt").write_bytes(vtt["_raw"])
            if stop.is_set() or not asr_preflight.commit_proof(path,result_proof,stop):
                result_proof["status"]="cancelled"
            backend.preflight_original = None
            backend.preflight_result = None
            return dict(zip=Path(result["archive"]).name, timings=result["manifest"]["timings"],
                        words=result["manifest"]["words"], reused_model=reused,
                        retry_seconds=retry.get("seconds", 0), retry_count=len(gaps["attempts"]),
                        recovered_words=gaps["recovered_words"], preflight_status=result_proof["status"],
                        preflight_archive_sha256=result_proof["archive_sha256"],
                        preflight_unresolved=len(result_proof["unresolved_issue_indices"]),
                        preflight_advisories=sum(bool(x.get("advisory")) for x in result_proof["issues"]))
        yield recognize
    finally:
        try:
            backend.release()
        finally:
            tool.RunLock = lock_type
            lock.__exit__(None, None, None)
