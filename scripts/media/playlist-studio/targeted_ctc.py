"""Pinned independent text-only CTC decoder for exact local targeted PCM spans."""
import argparse
import array
import sys
import hashlib
import json
import os
from pathlib import Path

import revision_runner as rr
import targeted_revision as tr

MODEL_ID="krut42/voice-gigaam-he-ctc-int8"
ASSETS={"model.int8.onnx":"ddca78a9cac8eb80e0dd30fa9f099d45050d5e915f535dbc2b29b2245d83e200",
        "tokens.txt":"9d0174ecf30074cf5fe7e05da1c4402e09f50beec816b94e4e4369e146b4c728"}
MODEL={"id":MODEL_ID,"engine":"sherpa_onnx","version":"2.0.4","compute":"int8"}


def verify(obs,span,index,clip_sha,*,coverage=False):
    prefix="gigaam-he-ctc-coverage" if coverage else "gigaam-he-ctc"
    tr.require(obs.get("id")==f"{prefix}-{index:02d}" and obs.get("method")=="gigaam-he-ctc"
               and obs.get("model")==MODEL and obs.get("asset_sha256")==ASSETS
               and all(obs.get(k)==v for k,v in span.items()) and obs.get("clip_sha256")==clip_sha,
               "CTC observation binding mismatch")
    raw=obs.get("raw_payload_json","")
    tr.require(tr.sha_bytes(raw.encode("utf8"))==obs.get("raw_sha256") and
               isinstance(json.loads(raw).get("text"),str),"CTC raw text mismatch")
    return obs


def main():
    p=argparse.ArgumentParser()
    p.add_argument("--pcm",type=Path,required=True)
    p.add_argument("--plan",type=Path,required=True)
    p.add_argument("--output",type=Path,required=True)
    p.add_argument("--weights",type=Path,required=True)
    p.add_argument("--coverage",action="store_true")
    p.add_argument("--stop-marker",type=Path)
    a=p.parse_args()
    os.environ.update(HF_HUB_OFFLINE="1",TRANSFORMERS_OFFLINE="1",CUDA_VISIBLE_DEVICES="-1",
                      OMP_NUM_THREADS="1",MKL_NUM_THREADS="1",OPENBLAS_NUM_THREADS="1")
    if os.name=="nt":
        import ctypes
        from ctypes import wintypes
        kernel=ctypes.WinDLL("kernel32",use_last_error=True)
        kernel.GetCurrentProcess.restype=wintypes.HANDLE
        kernel.SetPriorityClass.argtypes=[wintypes.HANDLE,wintypes.DWORD]
        tr.require(kernel.SetPriorityClass(kernel.GetCurrentProcess(),0x4000),"CTC CPU priority")
    plan=rr.read_json(a.plan);binding=plan["binding"]
    tr.require(plan.get("ctc") is True and plan.get("schema")==tr.PLAN and
               rr.digest(rr.checked_file(a.pcm))==binding["pcm_sha256"] and
               a.pcm.stat().st_size==binding["sample_count"]*4,"CTC PCM mismatch")
    tr.require(not a.output.is_symlink(),"CTC linked output")
    a.output.mkdir(exist_ok=True)
    for name,sha in ASSETS.items():tr.require(rr.digest(rr.checked_file(a.weights/name))==sha,"CTC asset pin mismatch")
    import sherpa_onnx
    tr.require(sherpa_onnx.__version__==MODEL["version"],"CTC engine version mismatch")
    sample_count=binding["sample_count"]
    recognizer=None
    spans=plan["coverage_spans"] if a.coverage else plan["spans"]
    prefix="gigaam-he-ctc-coverage" if a.coverage else "gigaam-he-ctc"
    if a.coverage:
        tr.require(1<=len(spans)<=200 and spans[0]["window_start_sample"]==0 and spans[-1]["window_end_sample"]==sample_count and all(a["window_end_sample"]==b["window_start_sample"] for a,b in zip(spans,spans[1:])),"coverage must partition full PCM")
    for i,span in enumerate(spans):
        if a.stop_marker and a.stop_marker.exists():return
        lo,hi=span["window_start_sample"],span["window_end_sample"]
        tr.require(type(lo) is int and type(hi) is int and 0<=lo<hi<=sample_count and hi-lo<=(60*tr.RATE if a.coverage else tr.MAX_SPAN),"CTC bounds")
        with a.pcm.open("rb") as f:
            f.seek(lo*4);raw_pcm=f.read((hi-lo)*4)
        tr.require(len(raw_pcm)==(hi-lo)*4,"CTC clip size")
        clip=array.array("f");clip.frombytes(raw_pcm)
        if sys.byteorder!="little":clip.byteswap()
        clip_sha=hashlib.sha256(raw_pcm).hexdigest()
        out=a.output/f"{prefix}-{i:02d}.json"
        if out.exists():
            verify(rr.read_json(rr.checked_file(out)),span,i,clip_sha,coverage=a.coverage)
            continue
        if recognizer is None:
            recognizer=sherpa_onnx.OfflineRecognizer.from_nemo_ctc(model=str(a.weights/"model.int8.onnx"),
                tokens=str(a.weights/"tokens.txt"),num_threads=1,sample_rate=16000,feature_dim=64,provider="cpu",debug=False)
        stream=recognizer.create_stream();stream.accept_waveform(16000,clip.tolist());recognizer.decode_stream(stream)
        raw=json.dumps({"text":stream.result.text},ensure_ascii=False,separators=(",",":"))
        obs=dict(id=f"{prefix}-{i:02d}",method="gigaam-he-ctc",model=MODEL,
                 asset_sha256=ASSETS,**span,clip_sha256=clip_sha,
                 raw_payload_json=raw,raw_sha256=tr.sha_bytes(raw.encode("utf8")))
        rr.atomic_new_json(out,obs)
        print(f"CTC observation {i+1}/{len(spans)}",flush=True)


if __name__=="__main__":main()
