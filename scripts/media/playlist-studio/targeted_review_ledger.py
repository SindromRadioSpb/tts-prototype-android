"""Export immutable source + measured evidence for an independent editor.

This packet is not a verdict, attestation, candidate, or authorization to submit.
CTC text belongs to the entire clip, never to a specific word or row.
No private audio or PCM bytes are included.
"""
import argparse
import json
import zipfile
from pathlib import Path
import re

import targeted_revision as tr
import revision_runner as rr
from targeted_ctc import verify as verify_ctc

SCHEMA="lp-targeted-review-packet-v1"


def samples(value):
    # Seconds are finite, non-negative and on the original measured clock.
    tr.require(isinstance(value,(int,float)) and not isinstance(value,bool) and value>=0,"invalid source seconds")
    return int(value*tr.RATE+0.5)


def row_span(row):
    return samples(row["start"]),samples(row["end"])


def interval_overlap(a,b):
    return a[0]<b[1] and b[0]<a[1]


def gap_spans(rows,count):
    """Exact complement of the union of canonical row intervals."""
    gaps=[];edge=0
    for row in rows:
        lo,hi=row_span(row)
        tr.require(0<=lo<hi<=count,"source row outside exact PCM")
        if lo>edge:gaps.append((edge,lo))
        edge=max(edge,hi)
    if edge<count:gaps.append((edge,count))
    return gaps


def clip_hash(pcm,lo,hi):
    with Path(pcm).open("rb") as f:
        f.seek(lo*4);b=f.read((hi-lo)*4)
    tr.require(len(b)==(hi-lo)*4,"short exact PCM read")
    return tr.sha_bytes(b)


def verify_observations(pcm,plan,scoped,full):
    tr.require(len(full)==len(plan["coverage_spans"]) and full,"complete coverage observations required")
    byid={o["id"]:o for o in scoped}
    tr.require(len(byid)==len(scoped),"duplicate scoped evidence")
    edge=0
    for i,(span,o) in enumerate(zip(plan["coverage_spans"],full)):
        lo,hi=span["window_start_sample"],span["window_end_sample"]
        tr.require(lo==edge and 0<hi-lo<=60*tr.RATE,"coverage discontinuity")
        verify_ctc(o,span,i,clip_hash(pcm,lo,hi),coverage=True)
        edge=hi
    tr.require(edge==plan["binding"]["sample_count"],"incomplete full coverage")
    for i,span in enumerate(plan["spans"]):
        lo,hi=span["window_start_sample"],span["window_end_sample"]
        sha=clip_hash(pcm,lo,hi)
        for name in tr.PROFILES:
            o=byid.get(f"{name}-{i:02d}")
            tr.require(o is not None,"primary scoped observation missing")
            tr.verify_observation(o,name,i,span)
            tr.require(o["clip_sha256"]==sha,"primary scoped clip mismatch")
        c=byid.get(f"gigaam-he-ctc-{i:02d}")
        tr.require(c is not None,"independent scoped observation missing")
        verify_ctc(c,span,i,sha)
    tr.require(len(byid)==3*len(plan["spans"]),"unbound scoped observation")
    return byid


def raw_members(parent):
    with zipfile.ZipFile(parent) as z:
        windows_bytes=z.read("raw/windows.jsonl")
        windows=[json.loads(x) for x in windows_bytes.splitlines() if x.strip()]
        review=json.loads(z.read("review.json"))
    return windows,review


def native_core_words(windows,count,*,include_context=False):
    """Exact native core-owned word events, including unowned gap hypotheses."""
    out=[];edge=0
    for w in windows:
        lo=samples(w["core_start"]) if "core_start" in w else w["core_start_sample"]
        hi=samples(w["core_end"]) if "core_end" in w else w["core_end_sample"]
        tr.require(lo==edge and lo<hi<=count,"raw window core discontinuity")
        edge=hi
        for si,seg in enumerate(w.get("model_segments_absolute",[])):
            for wi,word in enumerate(seg.get("words") or []):
                a,b=samples(word["start"]),samples(word["end"])
                owned=lo<=(a+b)/2<hi
                if owned or include_context:
                    out.append(dict(core_owned=owned,window_index=w["window_index"],segment_index=si,word_index=wi,
                                    start_sample=a,end_sample=b,text=word["word"],raw_word_sha256=tr.object_sha(word)))
    tr.require(edge==count,"raw window coverage incomplete")
    return out


def make_packet(audio,parent,pcm,video,plan,scoped,full,proposal=None):
    bound,rows=tr.bound_parent(audio,parent,video)
    tr.require(bound==plan["binding"] and rr.digest(rr.checked_file(pcm))==bound["pcm_sha256"]
               and Path(pcm).stat().st_size==bound["sample_count"]*4,"review packet exact source mismatch")
    tr.require(plan.get("ctc") is True and plan.get("coverage_spans")==tr.coverage_spans(rows,bound["sample_count"],plan["spans"]),"review packet plan coverage")
    verify_observations(pcm,plan,scoped,full)
    windows,review=raw_members(parent)
    core=native_core_words(windows,bound["sample_count"])
    context=native_core_words(windows,bound["sample_count"],include_context=True)
    retry_refs=[]
    for idx,attempt in enumerate(review.get("gap_retry",{}).get("attempts",[])):
        a,b=samples(attempt["start"]),samples(attempt["end"])
        retry_refs.append({"retry_index":idx,"start_sample":a,"end_sample":b,"status":attempt.get("status"),"attempt_sha256":tr.object_sha(attempt)})
    scopes={x["parent_row_index"]:x for x in plan["source_rows"]}
    for i,s in scopes.items():
        tr.require(0<=i<len(rows) and s["before_row_sha256"]==tr.object_sha(rows[i]),"review scope mismatch")
    proposed={}
    for p in proposal or []:
        i=p["parent_row_index"];tr.require(0<=i<len(rows) and p["before_row_sha256"]==tr.object_sha(rows[i]),"proposal does not bind original")
        proposed[i]={"display_text":p["editorial_after"],"classification":p["classification"],"reason":p.get("evidence",""),
                     "status":"unreviewed_proposal","row_only":True}
    def refs(interval):
        lo,hi=interval
        return {"native_core_words":[w for w in core if interval_overlap((w["start_sample"],w["end_sample"]),(lo,hi))],
                "native_context_words":[w for w in context if not w["core_owned"] and interval_overlap((w["start_sample"],w["end_sample"]),(lo,hi))],
                "gap_retry_refs":[r for r in retry_refs if interval_overlap((r["start_sample"],r["end_sample"]),(lo,hi))],
                "scoped_observation_ids":[o["id"] for o in scoped if interval_overlap((o["window_start_sample"],o["window_end_sample"]),(lo,hi))],
                "full_ctc_clip_ids":[o["id"] for o in full if interval_overlap((o["window_start_sample"],o["window_end_sample"]),(lo,hi))]}
    rrrows=[]
    for i,row in enumerate(rows):
        a,b=row_span(row);sha=tr.object_sha(row)
        entry=dict(entry_id=f"row-{i}-{sha[:16]}",parent_row_index=i,source_row_sha256=sha,source_row=row,
                   start_sample=a,end_sample=b,scope=scopes.get(i),proposed_display=proposed.get(i),
                   evidence_refs=refs((a,b)),resolution="unreviewed")
        rrrows.append(entry)
    gaps=[]
    for i,(a,b) in enumerate(gap_spans(rows,bound["sample_count"])):
        identity=tr.object_sha({"parent_archive_sha256":bound["parent_archive_sha256"],"start_sample":a,"end_sample":b})
        ref=refs((a,b))
        gaps.append(dict(entry_id=f"gap-{i}-{identity[:16]}",gap_sha256=identity,start_sample=a,end_sample=b,
                         evidence_refs=ref,resolution="unreviewed",native_word_hypotheses=bool(ref["native_core_words"] or ref["native_context_words"]),
                         disclaimer="No native word hypothesis is not proof of silence; CTC clip text has no word clocks."))
    overlap=[]
    for i,row in enumerate(rows[1:],1):
        a,b=row_span(row);pa,pb=row_span(rows[i-1])
        if a<pb:overlap.append({"previous_row":i-1,"row":i,"overlap_start_sample":a,"overlap_end_sample":min(pb,b),"resolution":"unreviewed"})
    packet={"schema":SCHEMA,"binding":bound,"source_rows":rrrows,"source_gaps":gaps,"source_overlaps":overlap,
            "native_windows":[{"window_index":w["window_index"],"window_sha256":tr.object_sha(w),"window":w} for w in windows],
            "source_review":review,"scoped_observations":scoped,"full_source_coverage":full,
            "coverage_samples":bound["sample_count"],"status":"awaiting_independent_editor","human_audio_verified":False,
            "model_linguistic_review_completed":False,"ctc_word_timing":False}
    return packet


def main():
    p=argparse.ArgumentParser()
    for n in ("audio","parent","pcm","plan","scoped","full","output"):p.add_argument("--"+n,type=Path,required=True)
    p.add_argument("--video-id",required=True);p.add_argument("--proposals",type=Path)
    a=p.parse_args();plan=rr.read_json(a.plan)
    packet=make_packet(a.audio,a.parent,a.pcm,a.video_id,plan,rr.read_json(a.scoped),rr.read_json(a.full),
                       rr.read_json(a.proposals) if a.proposals else None)
    tr.require(not a.output.exists(),"immutable review packet already exists")
    rr.atomic_new_json(a.output,packet)
    print(json.dumps({"status":packet["status"],"packet_sha256":tr.object_sha(packet),"rows":len(packet["source_rows"]),
                      "gaps":len(packet["source_gaps"]),"overlaps":len(packet["source_overlaps"]),"human_audio_verified":False}))


if __name__=="__main__":main()
