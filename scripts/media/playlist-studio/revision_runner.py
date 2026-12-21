"""Immutable ASR source revision runner. No publication or parent modification.

Full-v3 and explicitly selected pinned Turbo may produce standard preflight evidence.
Two-model targeted decode is separate diagnostic evidence, never an attestation
of human listening or an alternate timestamp source for a production ZIP.
"""
import dataclasses
import hashlib
import json
import math
import os
import re
import tempfile
import zipfile
from pathlib import Path

import asr_preflight

SCHEMA = "lp-source-revision-runner-v1"
FULL_PROFILE = "full-v3"
EVIDENCE_NAME = "revision-evidence.json"
FULL_ID = "ivrit-ai/whisper-large-v3-ct2"
FULL_COMMIT = "e9ed4a4a98d761b0f617d668303de2c514236c66"
FULL_SHA = "765965efd777190f76e8b337520056f00d68e48bb99b2f95d28670b2364a02ce"
FULL_ASSETS = {"model.bin":FULL_SHA,"config.json":"806f7e8837f03fca9aedfefc226a2bf5a3eff974402962776a5b1ef574aa8afc","tokenizer.json":"6d8cbd7cd0d8d5815e478dac67b85a26bbe77c1f5e0c6d76d1ce2abc0e5f21ca","vocabulary.json":"c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1"}
TURBO_ID = "ivrit-ai/whisper-large-v3-turbo-ct2"
TURBO_COMMIT = "72ad623a37947395efcc3933132353790e5a12f5"
TURBO_ASSETS = {
    "model.bin":"db2a2265aa012c16c7db9edda3d699c99f984efdd3f2e22a72a8ce7e9720f3a2",
    "config.json":"c805eff43fc2a1d00d5cfa315e4b2230895f34994257c185959808a116e7c4f0",
    "tokenizer.json":"297b13372ac43916285644fb9687add3cc62ee2a1adb60da3dc25cc94c1871fd",
    "vocabulary.json":"c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
}

class RevisionError(ValueError):
    """Fail closed; caller may request a new operation, not mutate old evidence."""


def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def atomic_new_json(path, value):
    path = Path(path)
    with tempfile.NamedTemporaryFile(mode="w",encoding="utf-8",newline="\n",dir=path.parent,
                                     prefix=".revision-",suffix=".pending",delete=False) as f:
        temp=Path(f.name)
        json.dump(value,f,ensure_ascii=False,sort_keys=True,indent=2)
        f.flush(); os.fsync(f.fileno())
    try:
        # Hard link is exclusive even if another process races us. Same volume.
        os.link(temp,path)
    finally:
        temp.unlink(missing_ok=True)


def checked_file(path):
    path=Path(path)
    if not path.is_file() or path.is_symlink():
        raise RevisionError("missing, non-regular or linked source/artifact")
    return path.resolve()


def manifest_rows(path):
    with zipfile.ZipFile(path) as z:
        if len(z.namelist()) != len(set(z.namelist())) or z.testzip() is not None:
            raise RevisionError("damaged or duplicate ZIP member")
        manifest=json.loads(z.read("manifest.json"))
        rows=json.loads(z.read("raw/segments.json"))
        if isinstance(rows,dict):
            rows=rows["segments"]
        line_rows=[json.loads(line) for line in z.read("raw/segments.jsonl").splitlines() if line.strip()]
        if rows != line_rows:
            raise RevisionError("raw representations disagree")
        if not manifest.get("completed") or not manifest.get("generator_exhausted") or manifest.get("archive_state")!="verified_and_placed":
            raise RevisionError("ASR archive incomplete")
        return manifest, rows


def identity(source_audio, original_zip, video_id, model_profile):
    source=checked_file(source_audio); parent=checked_file(original_zip)
    if not re.fullmatch(r"[A-Za-z0-9_-]{11}",video_id) or source.stem!=video_id or not re.fullmatch(re.escape(video_id)+r"_ASR(?:_[0-9]+)?\.zip", parent.name):
        raise RevisionError("source/video/parent identity mismatch")
    if model_profile not in (FULL_PROFILE,"turbo"):
        raise RevisionError("unsupported pinned model profile")
    manifest,_=manifest_rows(parent)
    source_sha=digest(source)
    pcm=manifest["pcm"]
    if manifest["audio"]["sha256"]!=source_sha or pcm["belongs_to_audio_sha256"]!=source_sha or pcm["sample_rate"]!=16000 or pcm["sample_format"]!="float32_le" or pcm["channels"]!=1 or pcm["bytes"]!=pcm["samples"]*4:
        raise RevisionError("parent does not bind this exact audio/PCM")
    return dict(video_id=video_id, model_profile=model_profile, parent_archive_sha256=digest(parent),source_audio_sha256=source_sha,pcm_sha256=pcm["sha256"])


def validate_ready(output_dir, evidence, expected, *, allow_hold=False):
    """Check all fingerprints and existing preflight gate, never invent proof."""
    output_dir=Path(output_dir).resolve()
    if any(evidence.get(k)!=v for k,v in expected.items()) or evidence.get("schema")!=SCHEMA:
        raise RevisionError("revision evidence does not bind input")
    status=evidence.get("status")
    if status!="ready" and not (allow_hold and status=="review_required"):
        raise RevisionError("revision is not ready")
    name=evidence["zip"]
    if not re.fullmatch(re.escape(expected["video_id"])+r"_ASR(?:_[0-9]+)?\.zip", name):
        raise RevisionError("invalid candidate ZIP name")
    archive=checked_file(output_dir/name)
    if archive.parent!=output_dir or digest(archive)!=evidence["archive_sha256"]:
        raise RevisionError("candidate archive hash mismatch")
    proof_path=checked_file(asr_preflight.proof_path(archive))
    if proof_path.name!=evidence["proof_path"] or digest(proof_path)!=evidence["proof_sha256"]:
        raise RevisionError("candidate proof hash mismatch")
    if status=="ready" and not asr_preflight.verified_archive(archive):
        raise RevisionError("standard preflight gate rejected revision")
    proof=read_json(proof_path)
    if (proof.get("schema_version")!=asr_preflight.VERSION or proof.get("status")!=status
        or proof.get("archive_sha256")!=evidence["archive_sha256"] or proof.get("unresolved_issue_indices")!=evidence.get("unresolved")):
        raise RevisionError("standard proof status, hash or unresolved issues disagree")
    manifest,rows=manifest_rows(archive)
    pcm=manifest["pcm"]
    if (pcm["sha256"]!=expected["pcm_sha256"] or pcm["belongs_to_audio_sha256"]!=expected["source_audio_sha256"]
        or manifest["audio"]["sha256"]!=expected["source_audio_sha256"] or proof.get("source_audio_sha256")!=expected["source_audio_sha256"]):
        raise RevisionError("candidate does not bind original exact audio and decoded PCM")
    model=manifest["model"]
    profile=expected["model_profile"]
    model_id,commit,pins=(FULL_ID,FULL_COMMIT,FULL_ASSETS) if profile==FULL_PROFILE else (TURBO_ID,TURBO_COMMIT,TURBO_ASSETS)
    if (model["id"]!=model_id or model["commit"]!=commit or model["model_bin_sha256"]!=pins["model.bin"]
        or model["asset_sha256"]!=pins or model["expected_asset_sha256"]!=pins
        or model!=proof.get("model") or model!=evidence.get("model")
        or manifest.get("execution_kind")!="cuda_real_windowed_review"
        or manifest.get("compute",{}).get("effective_type")!="float16"):
        raise RevisionError("pinned execution model mismatch")
    method="pinned_full_v3_native_windowed_preflight" if profile==FULL_PROFILE else "pinned_turbo_native_windowed_preflight"
    if evidence.get("human_audio_verified") is not False or evidence.get("method")!=method:
        raise RevisionError("invalid revision evidence method")
    original_view=checked_file(archive.with_name(archive.name+".preflight-original.json"))
    if digest(original_view)!=proof.get("original_view_sha256"):
        raise RevisionError("original ASR view fingerprint mismatch")
    if proof.get("vtt",{}).get("state")=="ok":
        caption=checked_file(archive.with_name(archive.name+".original.iw-orig.vtt"))
        if digest(caption)!=proof["vtt"].get("sha256"):
            raise RevisionError("caption fingerprint mismatch")
    if proof.get("human_audio_verified") is not False or (status=="ready" and proof.get("unresolved_issue_indices")!=[]):
        raise RevisionError("wrong evidence method or unresolved preflight")
    if status=="ready" and (not asr_preflight.baseline_valid(rows,pcm["duration_seconds"]) or proof.get("canonical_rows")!=len(rows)):
        raise RevisionError("invalid source rows, overlaps or duplicate repeated interval")
    return evidence


def caption_input(video_id, parent, stop, vtt):
    """Only a verified parent cache may be reused; otherwise fetch as normal."""
    if vtt is not None:
        cache=checked_file(vtt)
        proof=read_json(asr_preflight.proof_path(parent))
        previous=proof.get("vtt",{})
        if (cache.parent!=parent.parent.resolve() or cache.name!=parent.name+".original.iw-orig.vtt"
            or proof.get("archive_sha256")!=digest(parent) or previous.get("state")!="ok"
            or previous.get("language")!="iw-orig" or previous.get("sha256")!=digest(cache)
            or previous.get("url")!="https://www.youtube.com/watch?v="+video_id):
            raise RevisionError("caption cache not proved by exact parent")
        raw=cache.read_bytes()
        return dict(previous, text=raw.decode("utf-8-sig"),_raw=raw)
    from audio_only_preflight import inventory_for_missing_caption
    return inventory_for_missing_caption(asr_preflight.fetch(video_id,stop=stop),video_id,stop=stop)


def make_revision(source_audio, original_zip, video_id, stop, notify, model_profile=FULL_PROFILE, *, output_dir, vtt=None, expected_parent_archive_sha256=None):
    source=checked_file(source_audio); parent=checked_file(original_zip)
    input_identity=identity(source,parent,video_id,model_profile)
    if expected_parent_archive_sha256 is not None and input_identity["parent_archive_sha256"] != expected_parent_archive_sha256:
        raise RevisionError("selected parent archive SHA mismatch")
    output_dir=Path(output_dir)
    if output_dir.is_symlink():
        raise RevisionError("linked output directory")
    output_dir=output_dir.resolve()
    if output_dir==source.parent or output_dir==parent.parent:
        raise RevisionError("revision must be separate from original")
    output_dir.mkdir(parents=True,exist_ok=True)
    record=output_dir/EVIDENCE_NAME
    if record.exists():
        previous=read_json(checked_file(record))
        if any(previous.get(k)!=v for k,v in input_identity.items()) or previous.get("schema")!=SCHEMA:
            raise RevisionError("operation identity mismatch")
        return validate_ready(output_dir,previous,input_identity,allow_hold=True)
    if any(output_dir.iterdir()):
        raise RevisionError("partial previous attempt: use new revision directory")
    if stop.is_set(): return {"status":"cancelled"}
    caption=caption_input(video_id,parent,stop,vtt)
    if stop.is_set(): return {"status":"cancelled"}
    from audio_only_preflight import CAPTION_INVENTORY_HOLDS
    if caption.get("state") in CAPTION_INVENTORY_HOLDS:
        return {"status":caption["state"]}
    if caption.get("state") in {"network_paused","network_review_required","cancelled"}:
        return {"status":caption["state"]}
    from batch_asr import gpu_batch
    with gpu_batch(stop,notify,wait_if_busy=False,model_profile=model_profile) as recognize:
        if recognize is None or stop.is_set():
            return {"status":"cancelled" if stop.is_set() else "busy"}
        result=recognize(source,caption,output_parent=output_dir,expected_pcm_sha256=input_identity["pcm_sha256"])
    if stop.is_set(): return {"status":"cancelled"}
    if identity(source,parent,video_id,model_profile)!=input_identity:
        raise RevisionError("source or parent changed during execution")
    archive=checked_file(output_dir / result["zip"])
    proof_path=checked_file(asr_preflight.proof_path(archive))
    proof=read_json(proof_path)
    manifest,_=manifest_rows(archive)
    if manifest["pcm"]["sha256"]!=input_identity["pcm_sha256"]:
        raise RevisionError("new decode PCM differs from original")
    evidence=dict(input_identity,schema=SCHEMA,status=result["preflight_status"],
        zip=archive.name,archive_sha256=digest(archive),proof_path=proof_path.name,proof_sha256=digest(proof_path),
        model=manifest["model"],human_audio_verified=False,
        method="pinned_full_v3_native_windowed_preflight" if model_profile==FULL_PROFILE else "pinned_turbo_native_windowed_preflight", unresolved=proof.get("unresolved_issue_indices",[]))
    validate_ready(output_dir,evidence,input_identity,allow_hold=True)
    atomic_new_json(record,evidence)
    return evidence


def diagnostic_spans(rows, row_indices, duration, padding=2.0):
    """Whole neighboring source rows with bounded exact sample spans; no interpolation."""
    if not row_indices or len(row_indices)>6 or any(type(i)!=int or not 0<=i<len(rows) for i in row_indices):
        raise RevisionError("invalid bounded row indices")
    spans=[]
    for i in sorted(set(row_indices)):
        a=max(0,min(rows[max(0,i-1)]["start"],rows[i]["start"]-padding))
        b=min(duration,max(rows[min(len(rows)-1,i+1)]["end"],rows[i]["end"]+padding))
        lo,hi=max(0,math.floor(a*16000)),min(round(duration*16000),math.ceil(b*16000))
        if lo>=hi or hi-lo>30*16000: raise RevisionError("diagnostic span exceeds 30 seconds")
        if spans and lo<=spans[-1][1]:
            spans[-1]=(spans[-1][0],max(spans[-1][1],hi))
        else: spans.append((lo,hi))
    if any(b-a>30*16000 for a,b in spans) or sum(b-a for a,b in spans)>60*16000:
        raise RevisionError("diagnostic spans too large")
    return spans


def run_targeted_diagnostic(source_audio, original_zip, video_id, row_indices, stop, notify, *, output_dir):
    """Decode exact once-normalized PCM in FullV3 & Turbo with original neighbors.
    Report observations only, including conflicts; no changes to source or proof.
    """
    source=checked_file(source_audio); parent=checked_file(original_zip)
    bound=identity(source,parent,video_id,FULL_PROFILE)
    manifest,rows=manifest_rows(parent)
    spans=diagnostic_spans(rows,row_indices,manifest["pcm"]["duration_seconds"])
    out=Path(output_dir).resolve()
    if out in (source.parent,parent.parent) or out.exists() and any(out.iterdir()):
        raise RevisionError("diagnostic needs new separate directory")
    out.mkdir(parents=True,exist_ok=True)
    from batch_asr import tool,windows
    backend=tool.RealBackend()
    with tool.RunLock(tool.APP_ROOT):
        if stop.is_set():return {"status":"cancelled"}
        gpu=backend.gpu()
        if gpu["free_mib"]<6000:return {"status":"busy"}
        backend.prepare()
        import numpy as np
        from faster_whisper import WhisperModel
        private=out/"private";private.mkdir()
        pcm_path=private/"decoded.pcm"
        try:
            tool.decode(source,pcm_path,private)
            if digest(pcm_path)!=bound["pcm_sha256"]:
                raise RevisionError("targeted decode PCM hash mismatch")
            pcm=np.fromfile(pcm_path,dtype="<f4")
            turbo=tool.DATA_ROOT/"stt"/"whisper-large-v3-turbo-he"/"models--ivrit-ai--whisper-large-v3-turbo-ct2"/"snapshots"/TURBO_COMMIT
            models=[("full-v3",tool.MODEL,tool.REVISION,tool.MODEL_ASSET_PINS),("turbo",turbo,TURBO_COMMIT,TURBO_ASSETS)]
            results=[]
            for name,path,commit,pins in models:
                hashes=tool.measure_model_assets(path)
                if hashes!=pins:raise RevisionError("diagnostic model asset mismatch")
                if stop.is_set():return {"status":"cancelled"}
                backend.ct2.set_random_seed(tool.SEED)
                wm=WhisperModel(str(path),device="cuda",device_index=0,compute_type="float16",cpu_threads=2,num_workers=1,local_files_only=True)
                if wm.model.device!="cuda" or wm.model.compute_type!="float16":raise RevisionError("effective model mismatch")
                try:
                    for lo,hi in spans:
                        if stop.is_set():return {"status":"cancelled"}
                        clip=pcm[lo:hi].copy()
                        backend.ct2.set_random_seed(tool.SEED)
                        args=dict(tool.PARAMS,temperature=0.0,max_new_tokens=100,vad_filter=False,condition_on_previous_text=False)
                        it,_=wm.transcribe(clip,**args); local=[dataclasses.asdict(x) for x in it]
                        results.append(dict(model=name,model_commit=commit,assets=hashes,sample_start=lo,sample_end=hi,
                            clip_sha256=hashlib.sha256(clip.tobytes()).hexdigest(),parameters=args,
                            local_model_segments=local,absolute_model_segments=windows.absolute_rows(local,lo,hi)))
                        notify(f"Diagnostic {name}: samples {lo}..{hi}")
                finally:
                    del wm
                    import gc;gc.collect()
            if identity(source,parent,video_id,FULL_PROFILE)!=bound:raise RevisionError("input changed")
            report=dict(bound,schema="lp-targeted-diagnostic-v1",status="diagnostic_only",human_audio_verified=False,
                        independent_lexical_validation=False,method="same_family_model_corroboration", row_indices=sorted(set(row_indices)),runs=results)
            atomic_new_json(out/"diagnostic-evidence.json",report)
            return report
        finally:
            backend.close()
            # private PCM remains within explicit isolated output until normal cleanup.
