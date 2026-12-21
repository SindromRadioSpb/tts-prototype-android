"""Run the installed ASR unchanged, sharing one verified GPU model within a small batch."""
import contextlib
import dataclasses
import asr_preflight
import audio_only_preflight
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
        expected_pcm = getattr(self, "revision_expected_pcm_sha256", None)
        if expected_pcm and asr_preflight.digest(self.job / "private/current_input_16k_f32le.pcm") != expected_pcm:
            raise RuntimeError("Revision decoded PCM fingerprint mismatch before model preparation.")
        if self.model is None:
            return super().prepare()
        return self.versions.copy()

    def load(self):
        if self.model is None:
            super().load()

    def transcribe(self, pcm):
        original, info = super().transcribe(pcm)
        return self.preflight_from_original(pcm, original, info)

    def preflight_from_original(self, pcm, original, info, *, decoder=None):
        """Apply normal preflight to an already verified canonical baseline."""
        def generate():
            import numpy as np
            rows = list(original)
            self.preflight_original = rows
            def decode(start, end, beam):
                if decoder is not None:
                    return decoder(start,end,beam)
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
            window_file = self.job/"raw/windows.jsonl"
            raw_windows = [json.loads(line) for line in window_file.read_text(encoding="utf-8").splitlines() if line.strip()]
            audio_only = self.preflight_vtt["state"] == "audio_only"
            if audio_only:
                try:
                    vad = audio_only_preflight.vad_intervals_from_pcm(np.asarray(pcm, dtype=np.float32), windows)
                except (AttributeError, ImportError, ValueError, TypeError, RuntimeError, OSError):
                    vad = None
                def audio_decode(start, end, beam):
                    return [r for r in decode(start, end, beam)] if not self.preflight_stop.is_set() else []
                canonical, self.preflight_result = audio_only_preflight.run_audio_only(
                    rows, len(pcm)/16000, raw_windows, vad, audio_decode, self.preflight_stop, self.event,
                    self.preflight_vtt["inventory"], video_id=self.preflight_vtt["video_id"],
                    source_audio_sha256=self.preflight_source_sha)
                self.preflight_result["raw_windows_file_sha256"] = asr_preflight.digest(window_file)
                if self.preflight_result["status"] == "ready":
                    # The existing importer maps each recovery row to one real model segment.
                    for recovered in self.preflight_result["recoveries"]:
                        target = next((r for r in canonical if r == recovered["row"]), None)
                        indices = recovered["pass0_word_indices"]
                        si = indices[0][0]
                        passage = self.preflight_result["attempts"][recovered["attempt"]]["passes"][0]
                        provenance = passage["model_rows"][si].get("_preflight_origin")
                        if target is None or provenance is None or any(seg != si for seg, _ in indices):
                            self.preflight_result["unresolved_issue_indices"] = [recovered["issue"]]
                            self.preflight_result["status"] = "review_required"
                            break
                        target["_preflight_origin"] = provenance
                        target["_preflight_word_indices"] = [wi for _, wi in indices]
            else:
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
                if audio_only:
                    sealed = self.preflight_result
                    keep = ("mode", "video_id", "caption", "inventory", "raw_windows_sha256", "raw_windows_file_sha256",
                            "vad_sha256", "independent_lexical_validation", "policy", "bounded_target_count", "targeted_unique_seconds")
                    review["preflight_v1"].update({k: sealed[k] for k in keep})
                    for k in ("caption_language", "caption_sha256", "caption_url"):
                        del review["preflight_v1"][k]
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
def gpu_batch(stop, report, *, wait_if_busy=True, model_profile="full-v3"):
    """Hold the installed cross-process lock continuously until the GPU model is gone."""
    spec = tool.model_spec_for(model_profile) if model_profile!="full-v3" else None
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

    backend = WarmBackend() if spec is None else WarmBackend(spec)
    try:
        tool.RunLock = borrow

        def recognize(source, vtt, *, output_parent=None, expected_pcm_sha256=None):
            backend.revision_expected_pcm_sha256=expected_pcm_sha256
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
            output_args = {} if output_parent is None else {"output_parent": output_parent}
            if spec is not None: output_args["model_spec"] = spec
            result = tool.run_job(source, backend_factory=lambda: backend, announce=event, **output_args)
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
