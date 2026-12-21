"""Bounded, immutable targeted ASR evidence producer. No candidate ZIP or review verdict.

Only the server may construct the canonical candidate from these observations.
A completed inference is not a human or independent linguistic review.
"""
import argparse
import dataclasses
import decimal
import gc
import hashlib
import json
import math
import subprocess
import time
import unicodedata
import re
import signal
import sys
import threading
import zipfile
from pathlib import Path

import revision_runner as rr

RATE = 16000
MAX_SPAN = 30 * RATE
MAX_TOTAL = 60 * RATE
MAX_BYTES = 2 * 1024 * 1024
SCHEMA = "lp-targeted-asr-evidence-v1"
SCOPE_CODES={"omission","lexical","timing","duplicate","segmentation","non_speech","other"}
PLAN = "lp-targeted-asr-plan-v1"
PROFILES = {
    "full-v3": (rr.FULL_ID, rr.FULL_COMMIT, rr.FULL_ASSETS),
    "turbo": (rr.TURBO_ID, rr.TURBO_COMMIT, rr.TURBO_ASSETS),
}


def require(ok, reason):
    if not ok:
        raise rr.RevisionError(reason)


def js_number(x):
    """Canonical ECMAScript finite JSON number representation, including -0."""
    if type(x) is int:
        require(abs(x) <= 9007199254740991, "unsafe integer")
        return str(x)
    require(type(x) is float and math.isfinite(x), "invalid JSON number")
    if x == 0:
        return "0"
    d = decimal.Decimal(repr(x))
    if 1e-6 <= abs(x) < 1e21:
        s = format(d, "f")
        return s.rstrip("0").rstrip(".") if "." in s else s
    s, exp = format(d.normalize(), "e").split("e")
    n = int(exp)
    return s + "e" + ("+" if n >= 0 else "-") + str(abs(n))


def canonical(value):
    if value is None:
        return "null"
    if value is True:
        return "true"
    if value is False:
        return "false"
    if type(value) in (float, int):
        return js_number(value)
    if isinstance(value, str):
        return json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    if isinstance(value, list):
        return "[" + ",".join(map(canonical, value)) + "]"
    require(isinstance(value, dict) and all(isinstance(k, str) for k in value), "bad JSON object")
    return "{" + ",".join(canonical(k) + ":" + canonical(value[k])
                          for k in sorted(value, key=lambda k: k.encode("utf-16-be"))) + "}"


def sha_bytes(b):
    return hashlib.sha256(b).hexdigest()


def object_sha(x):
    return sha_bytes(canonical(x).encode("utf8"))


def bound_parent(audio, parent, video):
    bound = rr.identity(audio, parent, video, rr.FULL_PROFILE)
    manifest, rows = rr.manifest_rows(parent)
    pcm = manifest["pcm"]
    with zipfile.ZipFile(parent) as archive:
        bound.update(parent_manifest_sha256=sha_bytes(archive.read("manifest.json")),
                     parent_segments_sha256=sha_bytes(archive.read("raw/segments.json")),
                     parent_segments_jsonl_sha256=sha_bytes(archive.read("raw/segments.jsonl")),
                     parent_windows_sha256=sha_bytes(archive.read("raw/windows.jsonl")),
                     sample_count=pcm["samples"], sample_rate=RATE)
    bound.pop("model_profile")
    return bound, rows


def check_plan(plan, bound, rows):
    require(plan.get("schema") == PLAN and plan.get("binding") == bound, "plan parent/PCM binding mismatch")
    require(plan.get("ctc",False) in (True,False) and type(plan.get("ctc",False)) is bool,"invalid CTC mode")
    scope = plan.get("source_rows")
    require(isinstance(scope, list) and 1 <= len(scope) <= 12, "invalid scope size")
    indices = []
    for entry in scope:
        i = entry.get("parent_row_index")
        require(type(i) is int and 0 <= i < len(rows) and i not in indices, "invalid or duplicate row scope")
        require(entry.get("before_row_sha256") == object_sha(rows[i]), "source row changed")
        require(entry.get("issue_code") in SCOPE_CODES, "invalid issue code")
        indices.append(i)
    require(indices == sorted(indices), "unordered scope")
    spans = plan.get("spans")
    require(isinstance(spans, list) and 1 <= len(spans) <= 6, "invalid span count")
    last, total = -1, 0
    for span in spans:
        lo, hi = span.get("window_start_sample"), span.get("window_end_sample")
        require(type(lo) is int and type(hi) is int and 0 <= lo < hi <= bound["sample_count"]
                and lo >= last and hi-lo <= MAX_SPAN, "invalid or overlapping bounded clip")
        total += hi-lo
        last = hi
    require(total <= MAX_TOTAL, "total targeted duration exceeds policy")
    for i in indices:
        lo,hi = round(rows[i]["start"]*RATE),round(rows[i]["end"]*RATE)
        require(any(s["window_start_sample"] <= lo and s["window_end_sample"] >= hi for s in spans),
                "targeted source row not covered")
    if "coverage_spans" in plan:
        require(plan.get("ctc") is True and plan["coverage_spans"]==coverage_spans(rows,bound["sample_count"],spans),"full coverage plan mismatch")
    return indices


def coverage_spans(rows,sample_count,targets):
    """Partition entire PCM at exact gap boundaries, not inside rows or targets."""
    intervals=sorted([(max(0,round(r["start"]*RATE)),min(sample_count,round(r["end"]*RATE))) for r in rows]+
                     [(s["window_start_sample"],s["window_end_sample"]) for s in targets])
    edges=[0];end=0
    for lo,hi in intervals:
        if lo>=end and lo>0:
            edges.extend([end,lo])
        end=max(end,hi)
    edges.extend([end,sample_count]);edges=sorted(set(edges))
    result=[];lo=0
    while lo<sample_count:
        possible=[e for e in edges if lo<e<=lo+60*RATE]
        require(possible,"no safe full-coverage boundary within 60 seconds")
        hi=max(possible)
        result.append(dict(window_start_sample=lo,window_end_sample=hi))
        lo=hi
    require(len(result)<=200,"full coverage too many spans")
    return result


def make_plan(audio, parent, video, source_rows, *, spans=None, ctc=False, full_source_ctc=False):
    bound, rows = bound_parent(audio, parent, video)
    indices = [x["parent_row_index"] for x in source_rows]
    if spans is None:
        spans = [dict(window_start_sample=lo,window_end_sample=hi)
                 for lo,hi in rr.diagnostic_spans(rows, indices, bound["sample_count"]/RATE)]
    plan = dict(schema=PLAN,binding=bound,source_rows=source_rows,spans=spans)
    if ctc or full_source_ctc:plan["ctc"]=True
    if full_source_ctc:plan["coverage_spans"]=coverage_spans(rows,bound["sample_count"],spans)
    check_plan(plan,bound,rows)
    return plan


def native_payload(segments):
    # Keep only the native fields admitted by the server contract, unchanged.
    return {"segments": [{"start":s["start"],"end":s["end"],"text":s["text"],
                           "words":[{k:w[k] for k in ("start","end","word","probability") if k in w}
                                    for w in (s.get("words") or [])]} for s in segments]}


def observation(name, idx, span, native, args, clip_sha, pins):
    mid, commit, expected = PROFILES[name]
    require(pins == expected, "model asset pin mismatch")
    raw = json.dumps(native_payload(native), ensure_ascii=False, separators=(",",":"), allow_nan=False)
    return dict(id=f"{name}-{idx:02d}",method=name,
                model={"id":mid,"commit":commit,"compute":"float16"}, parameters=args,
                asset_sha256=pins,**span,raw_payload_json=raw,raw_sha256=sha_bytes(raw.encode("utf8")),
                clip_sha256=clip_sha)


def verify_observation(obs, name, idx, span):
    mid, commit, expected = PROFILES[name]
    require(obs.get("id")==f"{name}-{idx:02d}" and obs.get("method")==name
            and obs.get("asset_sha256")==expected and obs.get("model",{}).get("id")==mid
            and obs["model"].get("commit")==commit and obs["model"].get("compute")=="float16"
            and all(obs.get(k)==v for k,v in span.items())
            and obs.get("raw_sha256")==sha_bytes(obs.get("raw_payload_json","").encode("utf8")), "checkpoint mismatch")
    require(re.fullmatch(r"[0-9a-f]{64}",obs.get("clip_sha256","")), "clip SHA invalid")
    return obs


def output_dir(path,audio,parent):
    p=Path(path)
    require(not p.is_symlink(), "linked output")
    p=p.resolve()
    require(p not in (Path(audio).resolve().parent,Path(parent).resolve().parent), "isolated output required")
    p.mkdir(parents=True,exist_ok=True)
    return p


def run_observations(audio,parent,video,plan,out,stop,notify):
    bound,rows=bound_parent(audio,parent,video)
    check_plan(plan,bound,rows)
    out=output_dir(out,audio,parent)
    plan_path=out/"plan.json"
    if plan_path.exists():
        require(rr.read_json(rr.checked_file(plan_path))==plan,"different plan in output")
    else:
        require(not any(out.iterdir()),"unrelated output exists")
        rr.atomic_new_json(plan_path,plan)
    checkpoints=out/"observations"
    checkpoints.mkdir(exist_ok=True)
    require(not checkpoints.is_symlink(),"linked checkpoint directory")
    pairs=[(name,i,s) for name in PROFILES for i,s in enumerate(plan["spans"])]
    expected_names={f"{name}-{i:02d}.json" for name,i,_ in pairs}
    require(all(x.name in expected_names and x.is_file() and not x.is_symlink()
                for x in checkpoints.iterdir()),"unknown checkpoint")
    complete=out/"observations-complete.json"
    if complete.exists():
        record=rr.read_json(rr.checked_file(complete))
        require(record.get("plan_sha256")==object_sha(plan) and set(record.get("files",{}))==expected_names,"completed plan mismatch")
        pcm_path=rr.checked_file(out/"private"/"decoded.pcm")
        require(rr.digest(pcm_path)==bound["pcm_sha256"] and pcm_path.stat().st_size==bound["sample_count"]*4,"completed PCM mismatch")
        observed=[]
        for name,i,s in pairs:
            cp=checkpoints/f"{name}-{i:02d}.json"
            require(rr.digest(rr.checked_file(cp))==record["files"][cp.name],"completed checkpoint altered")
            o=verify_observation(rr.read_json(cp),name,i,s)
            with pcm_path.open("rb") as f:
                f.seek(s["window_start_sample"]*4)
                require(sha_bytes(f.read((s["window_end_sample"]-s["window_start_sample"])*4))==o["clip_sha256"],"completed clip mismatch")
            observed.append(o)
        return observed
    if stop.is_set():
        return None
    from batch_asr import tool
    backend=tool.RealBackend()
    with tool.RunLock(tool.APP_ROOT):
        if stop.is_set() or backend.gpu()["free_mib"]<6000:
            return None
        private=out/"private"
        private.mkdir(exist_ok=True)
        require(not private.is_symlink(),"linked private directory")
        pcm_path=private/"decoded.pcm"
        if not pcm_path.exists():
            tool.decode(Path(audio),pcm_path,private)
        require(rr.digest(rr.checked_file(pcm_path))==bound["pcm_sha256"] and
                pcm_path.stat().st_size==bound["sample_count"]*4,"actual decoded PCM mismatch")
        import numpy as np
        pcm=np.memmap(str(pcm_path),mode="r",dtype="<f4")
        try:
            backend.prepare()
            from faster_whisper import WhisperModel
            turbo=tool.DATA_ROOT/"stt"/"whisper-large-v3-turbo-he"/"models--ivrit-ai--whisper-large-v3-turbo-ct2"/"snapshots"/rr.TURBO_COMMIT
            paths={"full-v3":tool.MODEL,"turbo":turbo}
            result=[]
            for name, (mid,commit,pins) in PROFILES.items():
                actual=tool.measure_model_assets(paths[name])
                require(actual==pins,"installed pinned assets mismatch")
                model=None
                try:
                    for _,i,span in (q for q in pairs if q[0]==name):
                        if stop.is_set():
                            return None
                        lo,hi=span["window_start_sample"],span["window_end_sample"]
                        clip=np.array(pcm[lo:hi],dtype="<f4")
                        clip_sha=sha_bytes(clip.tobytes())
                        cp=checkpoints/f"{name}-{i:02d}.json"
                        if cp.exists():
                            o=verify_observation(rr.read_json(rr.checked_file(cp)),name,i,span)
                            require(o["clip_sha256"]==clip_sha,"checkpoint clip mismatch")
                        else:
                            if model is None:
                                backend.ct2.set_random_seed(tool.SEED)
                                model=WhisperModel(str(paths[name]),device="cuda",device_index=0,
                                    compute_type="float16",cpu_threads=2,num_workers=1,local_files_only=True)
                                require(model.model.device=="cuda" and model.model.compute_type=="float16",
                                        "effective inference profile mismatch")
                            args=dict(tool.PARAMS,temperature=0.0,max_new_tokens=100,
                                      vad_filter=False,condition_on_previous_text=False)
                            backend.ct2.set_random_seed(tool.SEED)
                            it,_=model.transcribe(clip,**args)
                            native=[dataclasses.asdict(x) for x in it]
                            if stop.is_set():
                                return None
                            o=observation(name,i,span,native,args,clip_sha,actual)
                            rr.atomic_new_json(cp,o)
                        result.append(o)
                        notify(f"Observed {name} {lo}..{hi}; not linguistic verification")
                finally:
                    del model
                    gc.collect()
            require(bound_parent(audio,parent,video)[0]==bound,"source mutated during inference")
            rr.atomic_new_json(complete,dict(plan_sha256=object_sha(plan),
                files={p.name:rr.digest(p) for p in sorted(checkpoints.iterdir())}))
            return result
        finally:
            del pcm
            backend.close()
            gc.collect()


def ctc_runtime():
    root=Path(r"F:\datasets_models\LinguistPro_ASR_experiment_20261221\gigaam")
    return root/"venv/Scripts/python.exe",root/"weights"


def ctc_available():
    python,weights=ctc_runtime()
    return python.is_file() and all((weights/name).is_file() for name in ("model.int8.onnx","tokens.txt"))


def run_ctc_child(python,weights,pcm,plan_file,folder,stop,notify,*,coverage=False):
    marker=folder/"STOP"
    if marker.exists():
        require(marker.is_file() and not marker.is_symlink(),"invalid CTC stop marker")
        marker.unlink()
    args=[str(python),"-B","-X","utf8",str(Path(__file__).with_name("targeted_ctc.py")),
          "--pcm",str(pcm),"--plan",str(plan_file),"--output",str(folder),
          "--weights",str(weights),"--stop-marker",str(marker)]
    if coverage:args.append("--coverage")
    proc=subprocess.Popen(args,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
    last=-1
    while proc.poll() is None:
        if stop.is_set() and not marker.exists():marker.touch(exist_ok=True)
        n=len(list(folder.glob("*.json")))
        if n!=last:notify(f"Independent CTC: {n} completed clips");last=n
        time.sleep(.2)
    if marker.exists():marker.unlink()
    if stop.is_set():return False
    require(proc.returncode==0,"CTC observation failed")
    return True


def run_complete_observations(audio,parent,video,plan,out,stop,notify):
    obs=run_observations(audio,parent,video,plan,out,stop,notify)
    if obs is None or not plan.get("ctc"):
        return obs
    require(ctc_available(),"pinned CTC runtime unavailable")
    from targeted_ctc import verify
    out=Path(out)
    folder=out/"ctc"
    require(not folder.is_symlink(),"linked CTC output")
    folder.mkdir(exist_ok=True)
    pcm=rr.checked_file(out/"private/decoded.pcm")
    expected={f"gigaam-he-ctc-{i:02d}.json" for i,_ in enumerate(plan["spans"])}
    require(all((x.name in expected or x.name=="STOP") and x.is_file() and not x.is_symlink() for x in folder.iterdir()),
            "unknown CTC checkpoint")
    if not expected <= {x.name for x in folder.iterdir()}:
        if stop.is_set():return None
        python,weights=ctc_runtime()
        notify("Independent CTC text-only observation (CPU)")
        if not run_ctc_child(python,weights,pcm,out/"plan.json",folder,stop,notify):return None
    for i,span in enumerate(plan["spans"]):
        lo,hi=span["window_start_sample"],span["window_end_sample"]
        with pcm.open("rb") as f:
            f.seek(lo*4); clip=sha_bytes(f.read((hi-lo)*4))
        o=rr.read_json(rr.checked_file(folder/f"gigaam-he-ctc-{i:02d}.json"))
        obs.append(verify(o,span,i,clip))
    if plan.get("coverage_spans"):
        folder=out/"ctc-coverage"
        require(not folder.is_symlink(),"linked coverage output")
        folder.mkdir(exist_ok=True)
        expected={f"gigaam-he-ctc-coverage-{i:02d}.json" for i,_ in enumerate(plan["coverage_spans"])}
        require(all((x.name in expected or x.name=="STOP") and x.is_file() and not x.is_symlink() for x in folder.iterdir()),"unknown coverage checkpoint")
        if not expected <= {x.name for x in folder.iterdir()}:
            if stop.is_set():return None
            python,weights=ctc_runtime()
            notify("Independent full-source CTC text coverage (CPU, no word timings)")
            if not run_ctc_child(python,weights,pcm,out/"plan.json",folder,stop,notify,coverage=True):return None
        read_coverage(plan,out)
    return obs


def read_coverage(plan,out):
    if not plan.get("coverage_spans"):return []
    from targeted_ctc import verify
    out=Path(out);pcm=rr.checked_file(out/"private/decoded.pcm")
    require(rr.digest(pcm)==plan["binding"]["pcm_sha256"],"coverage PCM mismatch")
    result=[]
    for i,span in enumerate(plan["coverage_spans"]):
        lo,hi=span["window_start_sample"],span["window_end_sample"]
        with pcm.open("rb") as f:
            f.seek(lo*4);clip=sha_bytes(f.read((hi-lo)*4))
        o=rr.read_json(rr.checked_file(out/"ctc-coverage"/f"gigaam-he-ctc-coverage-{i:02d}.json"))
        result.append(verify(o,span,i,clip,coverage=True))
    return result


def make_envelope(plan, observations, operations, out):
    # The operation list is an explicit selection, not generated from model similarity.
    # Server independently verifies exact source scope, full projection and review policy.
    require(isinstance(operations,list) and 1<=len(operations)<=6,"explicit operation selection required")
    scoped={x["parent_row_index"] for x in plan["source_rows"]}
    seen=set(); used_obs=set(); change_ids=set(); used_replacements=set()
    codes={x["parent_row_index"]:x["issue_code"] for x in plan["source_rows"]}
    allowed={"dedup":{"duplicate"},"drop":{"non_speech"},"insert":{"omission"},"replace":{"lexical","timing"},"merge":{"segmentation"},"split":{"segmentation"},"editorial":{"lexical","segmentation"}}
    obs={x["id"]:x for x in observations}
    require(len(obs)==len(observations),"duplicate observations")
    for op in operations:
        indices=op.get("source_rows")
        require(isinstance(indices,list) and len(indices)>0 and sorted(set(indices))==indices
                and all(type(i) is int and i in scoped and i not in seen for i in indices)
                and all(b==a+1 for a,b in zip(indices,indices[1:])),
                "operation scope mismatch")
        seen.update(indices)
        kind=op.get("kind"); oid=op.get("operation_id")
        require(isinstance(oid,str) and re.fullmatch(r"[a-zA-Z0-9_-]{1,96}",oid) and oid not in change_ids,"invalid operation id")
        change_ids.add(oid)
        require(kind in allowed and all(codes[i] in allowed[kind] for i in indices),"operation not authorized by scope")
        replacement=op.get("replacement")
        require(isinstance(replacement,list) and len(replacement)<=8,"invalid replacement")
        n=len(indices); k=len(replacement)
        require((kind=="dedup" and n==2 and k==0 and op.get("retain_row") in indices) or
                (kind=="drop" and n==1 and k==0 and op.get("classification")=="no_lexical_speech") or
                (kind=="insert" and n==2 and k>=1 and op.get("insert_after_row")==indices[0]) or
                (kind=="editorial" and n==1 and k==0 and isinstance(op.get("display_text"),str) and 0<len(op["display_text"].encode("utf8"))<=8000 and " ".join(unicodedata.normalize("NFC",op["display_text"]).split())==op["display_text"] and op.get("classification") in {"spelling","spacing","lexical_observed","editorial_model_review"}) or
                (kind=="replace" and n==1 and k==1) or
                (kind=="merge" and n>=2 and k==1) or (kind=="split" and n==1 and k>=2),"invalid operation shape")
        require(not ("review" in op or "human_audio_verified" in op),"worker cannot issue review")
        refs=op.get("evidence_refs",[])
        require(isinstance(refs,list) and refs and len(set(refs))==len(refs) and set(refs)<=set(obs),"invalid evidence refs")
        used_obs.update(refs)
        if kind=="editorial":
            wrefs=op.get("word_refs",[])
            require(isinstance(wrefs,list) and len(wrefs)<=20,"invalid editorial word references")
            require(len(wrefs)<=1 if op["classification"]=="lexical_observed" else not wrefs,"editorial correction may use one exact observed word; otherwise server must prove row-level evidence")
            if op["classification"]=="editorial_model_review":
                require(op.get("editorial_kind") in {"phonetic_spelling","name_representation","word_join","minor_filler"},"bounded editorial model review classification required")
            else:
                require("editorial_kind" not in op,"editorial_kind requires model review classification")
            for ref in wrefs:
                o=obs.get(ref.get("observation_id")); si=ref.get("segment_index");wi=ref.get("word_index")
                require(o and o["method"] in PROFILES and o["id"] in refs and type(si) is int and type(wi) is int,"invalid editorial word reference")
                segments=json.loads(o["raw_payload_json"])["segments"]
                require(0<=si<len(segments) and 0<=wi<len(segments[si].get("words",[])),"invalid editorial word index")
        for ref in replacement:
            o=obs.get(ref.get("observation_id"))
            idx=ref.get("segment_index"); pair=(ref.get("observation_id"),idx)
            require(pair not in used_replacements,"reused measured segment")
            used_replacements.add(pair)
            require(o and o["method"] in PROFILES and o["id"] in refs and type(idx) is int and 0<=idx<len(json.loads(o["raw_payload_json"])["segments"]),
                    "invalid replacement reference")
    require(seen==scoped and used_obs==set(obs),"operation selection must reconcile complete approved scope and observations")
    envelope=dict(schema=SCHEMA,**plan["binding"],observations=observations,operations=operations)
    if plan.get("coverage_spans"):envelope["full_source_coverage"]=read_coverage(plan,out)
    require(len(canonical(envelope).encode("utf8"))<=MAX_BYTES,"evidence exceeds policy")
    target=Path(out)/"targeted-evidence.json"
    if target.exists():
        require(rr.read_json(rr.checked_file(target))==envelope,"immutable evidence already exists")
    else:
        rr.atomic_new_json(target,envelope)
    return envelope


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--audio",type=Path,required=True)
    p.add_argument("--parent",type=Path,required=True)
    p.add_argument("--video-id",required=True)
    p.add_argument("--plan",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--operations",type=Path)
    p.add_argument("--make-plan-scope",type=Path)
    p.add_argument("--ctc",action="store_true")
    p.add_argument("--full-source-ctc",action="store_true")
    a=p.parse_args()
    stop=threading.Event()
    for sig in (signal.SIGINT,signal.SIGTERM,getattr(signal,"SIGBREAK",None)):
        if sig is not None:signal.signal(sig,lambda *_:stop.set())
    if a.make_plan_scope:
        require(not a.plan.exists(),"plan output already exists")
        rr.atomic_new_json(a.plan,make_plan(a.audio,a.parent,a.video_id,rr.read_json(a.make_plan_scope),ctc=a.ctc,full_source_ctc=a.full_source_ctc))
        print("LP_ASR_TARGETED "+json.dumps({"status":"plan_created"}))
        return
    plan=rr.read_json(a.plan)
    obs=run_complete_observations(a.audio,a.parent,a.video_id,plan,a.output,stop,
                         lambda m:print(m,file=sys.stderr,flush=True))
    if obs is None:
        print("LP_ASR_TARGETED "+json.dumps({"status":"cancelled" if stop.is_set() else "busy"}))
        return
    if a.operations:
        envelope=make_envelope(plan,obs,rr.read_json(a.operations),a.output)
        print("LP_ASR_TARGETED "+json.dumps({"status":"evidence_prepared","evidence_sha256":object_sha(envelope)}))
    else:
        print("LP_ASR_TARGETED "+json.dumps({"status":"observations_only","observation_count":len(obs)}))


if __name__=="__main__":
    try:
        main()
    except Exception as e:
        print("Targeted ASR failed: "+(str(e) if isinstance(e,rr.RevisionError) else type(e).__name__),file=sys.stderr)
        raise SystemExit(1)
