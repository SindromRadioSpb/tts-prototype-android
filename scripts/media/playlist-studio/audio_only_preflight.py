"""Follow-up: bounded audio-only preflight. Captioned pipeline stays unchanged."""
import copy, hashlib, json, math, re, subprocess
from pathlib import Path

import asr_preflight as base

SCHEMA = 1
POLICY = {"sample_rate": 16000, "vad_uncovered_min_s": .30, "short_word_min_s": .15,
          "timestamp_tolerance_s": .08, "boundary_allowance_s": .12,
          "min_word_probability": .80, "short_word_probability": .96,
          "max_targets": 6, "max_target_s": 12.0, "max_unique_target_s": 60.0,
          "beams": [5,3], "no_vad_retry": True, "carry_context": False}
HE = re.compile(r"^(?:iw|he|heb)(?:$|[-_])", re.I)
HASH = re.compile(r"[0-9a-f]{64}\Z")
ABSENT = "confirmed_absent"
CAPTION_INVENTORY_HOLDS = {
    "original_track_present": "Исходная дорожка заявлена, но её не удалось получить.",
    "alternative_hebrew_track_present": "Найдена другая дорожка на иврите, без исходных автосубтитров.",
    "inventory_unknown": "Не удалось подтвердить список дорожек субтитров.",
}

def _json_hash(obj):
    return hashlib.sha256(json.dumps(obj,ensure_ascii=False,sort_keys=True,separators=(",",":")).encode("utf-8")).hexdigest()

def confirm_missing_track(vid, *, yt_dlp="yt-dlp.exe", stop=None, runner=None):
    """No cookies/config/download. Verify negative evidence, never infer from failure."""
    if not base.VID.fullmatch(vid):
        raise ValueError("invalid video id")
    if stop is not None and stop.is_set(): return {"state":"cancelled"}
    args=[str(yt_dlp),"--ignore-config","--no-cache-dir","--no-playlist","--skip-download",
          "--dump-single-json","--no-progress","--retries","0","--extractor-retries","0","--",
          "https://www.youtube.com/watch?v="+vid]
    try:
        kw=dict(capture_output=True,encoding="utf-8",errors="replace",timeout=65,
                creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        result=runner(args,**kw) if runner else base._owned_caption_process(args,stop=stop,**kw)
    except (OSError,subprocess.TimeoutExpired):
        return {"state":"inventory_unknown"}
    if result is None or (stop is not None and stop.is_set()):return {"state":"cancelled"}
    error=result.stderr.lower()
    if re.search(r"\b(?:429|403)\b|sign in|not a bot|private video|captcha",error):
        return {"state":"provider_paused"}
    if result.returncode!=0 or len(result.stdout)>16_000_000:
        return {"state":"inventory_unknown"}
    try:
        record=json.loads(result.stdout)
        if not isinstance(record,dict):return {"state":"inventory_unknown"}
        auto,manual=record.get("automatic_captions"),record.get("subtitles")
        # Both explicit dictionaries, exact ID, public non-live full availability;
        # an incomplete yt-dlp extraction must never turn into false absence.
        if (record.get("id")!=vid or str(record.get("extractor_key","")).lower()!="youtube"
            or not isinstance(auto,dict) or not isinstance(manual,dict)
            or record.get("availability")!="public"
            or record.get("live_status") not in {"not_live","was_live"}
            or not base.number(record.get("duration")) or record["duration"]<=0):
            return {"state":"inventory_unknown"}
        groups={"automatic":sorted(auto),"manual":sorted(manual)}
        if any(not isinstance(values,list) or not values for mapping in (auto,manual) for values in mapping.values()):
            return {"state":"inventory_unknown"}
        data={"video_id":vid,"extractor":"Youtube","availability":"public",
              "live_status":record["live_status"],"track_languages":groups}
        all_langs=set(groups["automatic"]+groups["manual"])
        if "iw-orig" in all_langs: return {"state":"original_track_present","inventory":data,"inventory_sha256":_json_hash(data)}
        if any(HE.match(l) for l in all_langs):
            return {"state":"alternative_hebrew_track_present","inventory":data,"inventory_sha256":_json_hash(data)}
        return {"state":ABSENT,"inventory":data,"inventory_sha256":_json_hash(data)}
    except (ValueError,TypeError,AttributeError):
        return {"state":"inventory_unknown"}

def inventory_for_missing_caption(caption, vid, *, stop=None, yt_dlp="yt-dlp.exe"):
    if caption.get("state") != "vtt_unavailable":
        return caption
    inventory = confirm_missing_track(vid, stop=stop, yt_dlp=yt_dlp)
    if inventory["state"] == ABSENT:
        return {"state": "audio_only", "video_id": vid, "inventory": inventory}
    if inventory["state"] == "provider_paused":
        return {"state": "network_paused"}
    if inventory["state"] == "cancelled":
        return {"state": "cancelled"}
    # No usable caption signal, but never promote this outcome to audio-only.
    return {"state": inventory["state"] if inventory["state"] in CAPTION_INVENTORY_HOLDS else "inventory_unknown"}


def _union(spans):
    out=[]
    for a,b in sorted(spans):
        if out and a<=out[-1][1]:
            out[-1]=(out[-1][0], max(b,out[-1][1]))
        else:out.append((a,b))
    return out

def _full_window_coverage(raw,duration,expected_core=15):
    if not isinstance(raw,list) or not raw:return False
    n=math.ceil(duration/expected_core)
    if len(raw)!=n:return False
    for i,w in enumerate(raw):
        if not isinstance(w,dict):return False
        a,b=w.get("core_start"),w.get("core_end")
        if (w.get("window_index")!=i or not (base.number(a) and base.number(b))
            or abs(a-i*expected_core)>1/16000 or abs(b-min(duration,(i+1)*expected_core))>1/16000
            or w.get("status") not in {"decoded","skipped_review_pending"}):
            return False
        if w.get("status")=="decoded" and not isinstance(w.get("model_segments_absolute"),list):return False
    return True

def _split_against_gap(a,b,intervals,minimum):
    clipped=[(max(a,x),min(b,y)) for x,y in intervals if min(b,y)>max(a,x)]
    rate=POLICY["sample_rate"]
    min_samples=math.ceil(minimum*rate)
    return [(x,y) for x,y in clipped if round(y*rate)-round(x*rate)>=min_samples]

def _check_inventory(v,vid):
    original=v.get("inventory")
    if v.get("state")!=ABSENT or not isinstance(original,dict):return False
    groups=original.get("track_languages")
    if not isinstance(groups,dict) or set(groups)!={"automatic","manual"}:return False
    if not all(isinstance(z,list) and all(isinstance(x,str) and not HE.match(x) for x in z) for z in groups.values()):return False
    return (base.VID.fullmatch(vid) and original.get("video_id")==vid and original.get("extractor")=="Youtube"
            and original.get("availability")=="public" and original.get("live_status") in {"not_live","was_live"}
            and v.get("inventory_sha256")==_json_hash(original))

def vad_intervals_from_pcm(pcm, windows):
    """Same CPU Silero already installed/used by the windowed backend."""
    from faster_whisper.vad import get_speech_timestamps,VadOptions
    return [[v["start"],v["end"]] for v in get_speech_timestamps(pcm,VadOptions(**windows.POLICY["vad"]))]

def _word_items(windows):
    for w in windows:
        for si,raw in enumerate(w.get("model_segments_absolute",[])):
            if not isinstance(raw,dict):continue
            for wi,word in enumerate(raw.get("words") or []):
                if (isinstance(word,dict) and isinstance(word.get("word"),str) and base.norm(word["word"])
                    and base.number(word.get("start")) and base.number(word.get("end"))
                    and base.number(word.get("probability")) and word["probability"]>=.65
                    and 0<=word["start"]<word["end"]):
                    yield w["window_index"],si,wi,word

def _freeze_json(items):
    # Retain only finite model/provenance evidence; malformed data is a review hold.
    json.dumps(items,ensure_ascii=False,allow_nan=False)
    return copy.deepcopy(items)

def run_audio_only(rows,duration,raw_windows,vad_intervals,decode,stop,notify,inventory,*,video_id,source_audio_sha256):
    """Pure release-level decision; caller must still bind resulting ZIP and deployment proof."""
    issues=[];attempts=[]; canonical=copy.deepcopy(rows) if isinstance(rows,list) else []
    proof={"schema_version":SCHEMA,"mode":"audio_only","video_id":video_id,
           "source_audio_sha256":source_audio_sha256,
           "evidence_independence":"same_pinned_asr_model_with_different_beams_and_context; not human verification",
           "caption":{"state":inventory.get("state","inventory_unknown"),"inventory_sha256":inventory.get("inventory_sha256")},
           "policy":POLICY,"human_audio_verified":False,"independent_lexical_validation":False,"issues":issues,
           "attempts":attempts,"recoveries":[],"line_only_rows":[]}
    def issue(code,**details):
        issues.append(dict(code=code,**details))
    if (not isinstance(source_audio_sha256,str) or not HASH.fullmatch(source_audio_sha256)
        or not _check_inventory(inventory,video_id)):
        issue("source_or_caption_inventory_not_proven")
    contour_ok=base.number(duration) and duration>0
    if not contour_ok or not isinstance(rows,list) or not rows or not all(isinstance(r,dict) for r in rows):
        issue("invalid_source_rows");contour_ok=False
    if not contour_ok or not _full_window_coverage(raw_windows,duration):
        issue("original_windows_unavailable")
    samples=round(duration*16000) if contour_ok else 0
    va_ok=(isinstance(vad_intervals,list) and all(isinstance(q,(list,tuple)) and len(q)==2 and
           all(isinstance(z,int) and not isinstance(z,bool) for z in q) and 0<=q[0]<q[1]<=samples for q in vad_intervals))
    if not va_ok:issue("vad_evidence_invalid")
    if issues or stop.is_set():
        proof.update(status="cancelled" if stop.is_set() else "review_required",unresolved_issue_indices=list(range(len(issues))))
        return canonical,proof
    try:
        proof.update(raw_windows_sha256=_json_hash(_freeze_json(raw_windows)),vad_sha256=_json_hash(vad_intervals),
                     inventory=inventory["inventory"])
    except (TypeError,ValueError):
        issue("raw_evidence_invalid")
        proof.update(status="review_required",unresolved_issue_indices=list(range(len(issues))))
        return canonical,proof
    vad=_union([(a/16000,b/16000) for a,b in vad_intervals])
    if not base.baseline_valid(rows,duration):
        issue("source_row_order_or_overlap")
    for i,r in enumerate(rows):
        flags=base.validate_words(r)
        if "row_invalid" in flags or not base.norm(r.get("text","")):
            issue("invalid_or_empty_row",row=i);continue
        if flags:
            canonical[i]["words"]=[];canonical[i]["word_provenance"]=[]
            proof["line_only_rows"].append(i)
        source=base.norm(r.get("text",""))
        negatives={"לא","אל","אינ","בלי"}
        for w0 in raw_windows:
            for m in w0.get("model_segments_absolute",[]):
                if not isinstance(m,dict) or not isinstance(m.get("words"),list):continue
                tokens=[(j,w,base.norm(w["word"])) for j,w in enumerate(m["words"])
                        if isinstance(w,dict) and isinstance(w.get("word"),str)
                        and base.number(w.get("start")) and base.number(w.get("end"))
                        and 0<=w["start"]<w["end"]]
                a,b=r["start"],r["end"]
                observed=[(j,w,t) for j,w,t in tokens if a<=w["start"]<w["end"]<=b]
                if not observed:continue
                positions={j:(w,t) for j,w,t in tokens}
                first,last=observed[0][0],observed[-1][0]
                def owned_by_neighbor(w,t,neighbor):
                    lo,hi=neighbor.get("start"),neighbor.get("end")
                    if not (base.number(lo) and base.number(hi) and
                            max(lo,w["start"])<min(hi,w["end"]) and t[0] in base.norm(neighbor.get("text",""))):
                        return False
                    for old in neighbor.get("words") or []:
                        if not isinstance(old,dict) or not isinstance(old.get("word"),str): continue
                        x,y=old.get("start"),old.get("end")
                        if (base.number(x) and base.number(y) and base.norm(old["word"])==t and
                            round(min(y,w["end"])*16000)-round(max(x,w["start"])*16000)>=640):
                            return True
                    # Row-level evidence only when the adjacent canonical cue is a
                    # standalone response without its own reliable word layer.
                    return not neighbor.get("words") and base.norm(neighbor.get("text",""))==t

                # Material overlap (>=80 ms of the actual word inside this cue),
                # not a small fixed offset from the cue edge, determines eligibility.
                # Same raw segment + immediate lexical neighbor are mandatory.
                if first-1 in positions:
                    w,t=positions[first-1]
                    if (len(t)==1 and t[0] in negatives and w["start"]<a<w["end"]<=b
                        and round(w["end"]*16000)-round(a*16000)>=1280
                        and 0<=observed[0][1]["start"]-w["end"]<=.24
                        and not (i and owned_by_neighbor(w,t,rows[i-1]))):
                        observed.insert(0,(first-1,w,t))
                if last+1 in positions:
                    w,t=positions[last+1]
                    if (len(t)==1 and t[0] in negatives and a<=w["start"]<b<w["end"]
                        and round(b*16000)-round(w["start"]*16000)>=1280
                        and 0<=w["start"]-observed[-1][1]["end"]<=.24
                        and not (i+1<len(rows) and owned_by_neighbor(w,t,rows[i+1]))):
                        observed.append((last+1,w,t))
                if any(z[0]!=y[0]+1 or z[1]["start"]-y[1]["end"]>.45 for y,z in zip(observed,observed[1:])):
                    continue
                t=[v for _,__,piece in observed for v in piece]
                if (([x for x in t if x not in negatives]==[x for x in source if x not in negatives])
                    and len([x for x in t if x not in negatives])>=2
                    and [x for x in t if x in negatives]!=[x for x in source if x in negatives]):
                    issue("raw_window_negation_disagreement",row=i,window_index=w0["window_index"])
                    break
            else:continue
            break
        probs=[w.get("probability") for w in (r.get("words") or []) if isinstance(w,dict)]
        if (base.number(r.get("avg_logprob")) and r["avg_logprob"]<-.95
            or len([x for x in probs if base.number(x) and x<.5])>=max(2,math.ceil(len(probs)/2))):
            issue("ambiguous_lexical_row",row=i,start=r["start"],end=r["end"])
    if stop.is_set():
        proof.update(status="cancelled",unresolved_issue_indices=list(range(len(issues))))
        proof["line_only_rows"]=[]
        return copy.deepcopy(rows),proof
    if any(x["code"] in {"source_row_order_or_overlap","invalid_or_empty_row"} for x in issues):
        proof.update(status="review_required",unresolved_issue_indices=list(range(len(issues))))
        return canonical,proof
    # A good row boundary is sufficient coverage even when karaoke is suppressed.
    # A gap containing only visual/auditory effects without a VAD/raw signal does not
    # constitute verified silence; it merely did not trigger a source-review finding.
    coverage=_union([(r["start"],r["end"]) for r in rows]); raw=list(_word_items(raw_windows))
    for j in range(len(coverage)+1):
        a=coverage[j-1][1] if j else 0
        b=coverage[j][0] if j<len(coverage) else duration
        if b-a<.15:continue
        found_vad=_split_against_gap(a,b,vad,POLICY["vad_uncovered_min_s"])
        observations=[dict(window_index=k,segment_index=s,word_index=q,raw_word=w) for k,s,q,w in raw
                      if a<=w["start"]<w["end"]<=b]
        if found_vad or observations:
            issue("uncovered_audio_speech",start=a,end=b,vad_intersections=found_vad,raw_observations=observations)
    targets=0;budget=0.;resolved=set();added=[]
    for i,d in enumerate(issues):
        if stop.is_set():break
        if d["code"] not in {"uncovered_audio_speech","ambiguous_lexical_row"}:continue
        a,b=d["start"],d["end"]
        if d["code"]=="uncovered_audio_speech":
            islands=_union(d["vad_intersections"]+[(r["raw_word"]["start"],r["raw_word"]["end"]) for r in d["raw_observations"]])
            if not islands:continue
            # A single uncovered island is not evidence for unrelated portions of a huge gap.
            left,right=islands[0][0],islands[-1][1]
            if right-left>10:
                largest=max(islands,key=lambda x:x[1]-x[0])
                left,right=largest[0],min(largest[1],largest[0]+9.0)
        else:left,right=a,b
        planned=[(max(0,left-.45),min(duration,right+.45),5),
                 (max(0,left-.65),min(duration,right+.30),3)]
        consumed=max(z[1] for z in planned)-min(z[0] for z in planned)
        if (consumed>POLICY["max_target_s"] or budget+consumed>POLICY["max_unique_target_s"]
            or targets>=POLICY["max_targets"]):continue
        targets+=1;budget+=consumed
        attempt=dict(issue=i,passes=[]);attempts.append(attempt)
        try:
            for lo,hi,beam in planned:
                if stop.is_set():break
                lo,hi=round(lo*16000)/16000,min(samples,round(hi*16000))/16000
                notify(f"Контроль речи без субтитров: {lo:.2f}–{hi:.2f} с.")
                attempt["passes"].append(dict(beam=beam,lo_sample=round(lo*16000),hi_sample=round(hi*16000),
                                              model_rows=_freeze_json(decode(lo,hi,beam))))
        except (ValueError,TypeError,RuntimeError,OSError) as e:
            attempt["error_class"]=type(e).__name__
            continue
        if stop.is_set() or len(attempt["passes"])!=2:break
        def qualify(pass_data):
            items=[]
            lo=pass_data["lo_sample"]/16000;hi=pass_data["hi_sample"]/16000
            for si,r in enumerate(pass_data["model_rows"]):
                if not isinstance(r,dict):return []
                if not (base.number(r.get("start")) and base.number(r.get("end"))):return []
                if max(a,r["start"])<min(b,r["end"]) and (base.validate_words(r) or (base.norm(r.get("text","")) and not r.get("words"))):return []
                for wi,w in enumerate(r.get("words") or []):
                    x,y=w["start"],w["end"]; p=w.get("probability")
                    if max(a,x)>=min(b,y):continue
                    if not (a<=x<y<=b and lo<=x<y<=hi and base.number(p) and p>=POLICY["min_word_probability"]):return []
                    items.append((si,wi,w))
            return items
        x,y=map(qualify,attempt["passes"])
        if not x or len(x)!=len(y):continue
        if len(x)==1 and not all(v[0][2]["probability"]>=POLICY["short_word_probability"] and
                                    v[0][2]["end"]-v[0][2]["start"]>=POLICY["short_word_min_s"] for v in (x,y)):continue
        if any(not base.norm(t["word"]) or base.norm(t["word"])!=base.norm(u["word"]) or
               abs(t["start"]-u["start"])>POLICY["timestamp_tolerance_s"] or
               abs(t["end"]-u["end"])>POLICY["timestamp_tolerance_s"]
               for (_,_,t),(_,_,u) in zip(x,y)):continue
        original=[v[2] for v in x]
        start,end=original[0]["start"],original[-1]["end"]
        text="".join(w["word"] for w in original)
        if any(l["end"]>r["start"]+.001 for l,r in zip(original,original[1:])):continue
        if d["code"]=="ambiguous_lexical_row":
            # Can clear ambiguity when both decodes independently reproduce the
            # entire original row. No audio-only substitution or polarity change.
            if base.norm(text)==base.norm(rows[d["row"]]["text"]):
                resolved.add(i);attempt["confirmed"]="same_lexical_row"
            continue
        # No acceptance if any positive island or raw observation is outside the
        # recovered interval, or uncovered internal voiced intervals are material.
        if any(l<start-POLICY["boundary_allowance_s"] or h>end+POLICY["boundary_allowance_s"] for l,h in islands):continue
        word_gaps=[(l["end"],r["start"]) for l,r in zip(original,original[1:]) if r["start"]-l["end"]>=.35]
        if any(_split_against_gap(l,h,islands,.35) for l,h in word_gaps):continue
        if any(r[0]-l[1]>.85 and any(u["start"]<l[1] for u in original) and any(u["end"]>r[0] for u in original)
               for l,r in zip(islands,islands[1:])):continue
        if any(not any(base.norm(q["raw_word"]["word"])==base.norm(w["word"]) and
                       max(q["raw_word"]["start"],w["start"])<min(q["raw_word"]["end"],w["end"])
                       for w in original) for q in d["raw_observations"]):continue
        row=dict(start=start,end=end,text=text,words=copy.deepcopy(original))
        if not base.baseline_valid(sorted(canonical+added+[row],key=lambda r:r["start"]),duration):continue
        added.append(row);resolved.add(i)
        proof["recoveries"].append(dict(issue=i,attempt=len(attempts)-1,row=copy.deepcopy(row),
             pass0_word_indices=[(si,wi) for si,wi,_ in x],pass1_word_indices=[(si,wi) for si,wi,_ in y]))
    if stop.is_set():
        proof["recoveries"]=[];proof["line_only_rows"]=[];canonical=copy.deepcopy(rows);resolved.clear();added=[]
    canonical.extend(added);canonical.sort(key=lambda r:r["start"])
    pending=[i for i in range(len(issues)) if i not in resolved]
    proof.update(status="cancelled" if stop.is_set() else ("review_required" if pending else "ready"),
                 unresolved_issue_indices=pending,canonical_rows=len(canonical),
                 bounded_target_count=targets,targeted_unique_seconds=round(budget,3))
    return canonical,proof
