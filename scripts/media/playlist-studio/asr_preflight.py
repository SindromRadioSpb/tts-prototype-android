"""Conservative local ASR commissioning. Never constructs timestamps from captions."""
import copy, difflib, dataclasses, hashlib, html, json, math, re, subprocess, tempfile, time, unicodedata
from pathlib import Path
from collections import Counter

VERSION = 1
VID = re.compile(r"[A-Za-z0-9_-]{11}\Z")
STAMP = r"\d\d:\d\d:\d\d\.\d{3}"
INLINE = re.compile(r"<("+STAMP+r")>")
TOKEN = re.compile(r"[\u05d0-\u05ea]+|[0-9]+")
TRANSLATION = str.maketrans("ךםןףץ", "כמנפצ")

def norm(text):
    return TOKEN.findall("".join(c for c in unicodedata.normalize("NFD", str(text)) if unicodedata.category(c)!="Mn").translate(TRANSLATION))

def number(x):
    return isinstance(x,(int,float)) and not isinstance(x,bool) and math.isfinite(x)

def digest(path):
    with Path(path).open("rb") as f:
        return hashlib.file_digest(f,"sha256").hexdigest()

def seconds(s):
    h,m,t=s.split(":")
    return 3600*int(h)+60*int(m)+float(t)

def anchors(text):
    """Only inline word anchors (not display boundaries or echo-only cues)."""
    if not text.startswith("WEBVTT") or not re.search(r"(?im)^Language:\s*(?:iw|he)(?:-orig)?\s*$",text):
        raise ValueError("Не подтверждена дорожка оригинального иврита.")
    out=set()
    for line in text.splitlines():
        pieces=INLINE.split(line)
        for i in range(1,len(pieces),2):
            t=seconds(pieces[i])
            content=html.unescape(re.sub(r"<[^>]*>","",pieces[i+1])).strip()
            if not content or re.search(r"\[[^\]]+\]", content): continue
            tokens=norm(content)
            if len(tokens)==1 and not tokens[0].isdigit(): out.add((round(t,3),tokens[0]))
    return sorted(out)

def _owned_caption_process(args,*,stop,timeout,capture_output,encoding,errors,creationflags):
    with subprocess.Popen(args,stdout=subprocess.PIPE,stderr=subprocess.PIPE,
                          encoding=encoding,errors=errors,creationflags=creationflags) as child:
        deadline=time.monotonic()+timeout
        while time.monotonic()<deadline:
            if stop is not None and stop.is_set():
                child.terminate()
                try:child.communicate(timeout=2)
                except subprocess.TimeoutExpired:
                    child.kill();child.communicate()
                return None
            try:
                out,err=child.communicate(timeout=.25)
                return subprocess.CompletedProcess(args,child.returncode,out,err)
            except subprocess.TimeoutExpired:continue
        child.terminate()
        try:child.communicate(timeout=2)
        except subprocess.TimeoutExpired:
            child.kill();child.communicate()
        raise subprocess.TimeoutExpired(args,timeout)

def speaker_anchors(text):
    """Only inline token groups within one VTT payload line and one speaker."""
    for line in text.splitlines():
        pieces=INLINE.split(line)
        if len(pieces)<5:continue
        # An unanchored spoken prefix may be a rolling echo or first word omitted by
        # the VTT's inline clocks. Do not interpret its absence as a deleted negation.
        prefix=html.unescape(re.sub(r"<[^>]*>","",pieces[0])).strip()
        group=[]
        complete=not bool(norm(prefix))
        for i in range(1,len(pieces),2):
            t=seconds(pieces[i])
            payload=html.unescape(re.sub(r"<[^>]*>","",pieces[i+1])).strip()
            marker=re.search(r">>|\[[^\]]+\]",payload)
            if marker:
                if group:yield group,complete,False
                group=[]
                complete=marker.group().startswith(">>")
                payload=payload[marker.end():].strip()
            toks=norm(payload)
            if len(toks)==1 and not toks[0].isdigit():
                if group and (t<=group[-1][0] or t-group[-1][0]>.85):
                    yield group,complete,False
                    group=[];complete=False
                group.append((t,toks[0]))
            elif toks:
                if group:yield group,complete,False
                group=[];complete=False
        if group:yield group,complete,True

def edge_negations(row,groups):
    """Disagreements only, never an inferred negation correction."""
    negatives={"לא","אל","אינ","בלי"}
    a,b=row["start"],row["end"]
    source=norm(row.get("text",""))
    if not 2<=len(source)<=20:return []
    found=set()
    for group,complete_start,complete_end in groups:
        # Speaker line must give the target clause in full; insufficient evidence
        # when only a sub-sequence matches or a nearby response is in a different group.
        if not group or not all(a+.035<=t<=b-.035 for t,_ in group):continue
        cap=[w for _,w in group]
        if len(cap)==len(source)+1:
            if cap[0] in negatives and cap[1:]==source:
                found.add(("leading","caption_only",cap[0]))
            if cap[-1] in negatives and cap[:-1]==source:
                found.add(("trailing","caption_only",cap[-1]))
        elif len(cap)+1==len(source) and len(cap)>=2 and complete_start and complete_end:
            # Deletion candidates require a completely anchored payload and known
            # timing of the original edge token; a rolling caption fragment isn't enough.
            words=row.get("words") or []
            if not words or validate_words(row):continue
            first,last=words[0],words[-1]
            if source[0] in negatives and source[1:]==cap and first["end"]<=group[0][0]<=first["end"]+.45:
                found.add(("leading","source_only",source[0]))
            if source[-1] in negatives and source[:-1]==cap and group[-1][0]<=last["start"]<=group[-1][0]+.60:
                found.add(("trailing","source_only",source[-1]))
    return sorted(found)

def fetch(vid, runner=None, *, stop=None, yt_dlp='yt-dlp.exe'):
    if not VID.fullmatch(vid): raise ValueError("Invalid video id")
    if stop is not None and stop.is_set(): return {"state":"cancelled"}
    with tempfile.TemporaryDirectory(prefix="lp-vtt-") as folder:
        output=Path(folder)
        args=[str(yt_dlp),"--ignore-config","--no-cache-dir","--no-playlist","--skip-download","--no-progress",
              "--write-auto-subs","--sub-langs","iw-orig","--sub-format","vtt","--retries","0","--extractor-retries","0",
              "-P",folder,"-o","%(id)s.%(ext)s","--","https://www.youtube.com/watch?v="+vid]
        try:
            kwargs=dict(capture_output=True,encoding="utf-8",errors="replace",timeout=75,
                        creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
            r=runner(args,**kwargs) if runner else _owned_caption_process(args,stop=stop,**kwargs)
            if r is None or (stop is not None and stop.is_set()): return {"state":"cancelled"}
        except (OSError, subprocess.TimeoutExpired):
            return {"state":"network_review_required"}
        log=(r.stdout+"\n"+r.stderr).lower()
        if re.search(r"\b(?:429|403)\b|sign in|not a bot|private video|captcha",log):
            return {"state":"network_paused"}
        if r.returncode:
            return {"state":"network_review_required"}
        p=output/(vid+".iw-orig.vtt")
        if not p.is_file() or p.stat().st_size>5_000_000:
            return {"state":"vtt_unavailable"}
        data=p.read_bytes()
        try:
            txt=data.decode("utf-8-sig")
            if not anchors(txt): return {"state":"vtt_no_word_anchors"}
        except (UnicodeError,ValueError):
            return {"state":"vtt_invalid"}
        return {"state":"ok","url":"https://www.youtube.com/watch?v="+vid,"language":"iw-orig",
                "sha256":hashlib.sha256(data).hexdigest(),"text":txt,"_raw":data}

def validate_words(row):
    a,b=row.get("start"),row.get("end")
    if not (number(a) and number(b) and 0<=a<b): return ["row_invalid"]
    words=row.get("words") or []
    last=a
    flags=[]
    for w in words:
        if not isinstance(w,dict) or not isinstance(w.get("word"),str) or not w["word"].strip():
            flags.append("word_invalid");continue
        x,y=w.get("start"),w.get("end")
        if not (number(x) and number(y) and a<=x<y<=b):
            flags.append("word_invalid")
            continue
        if x<last-0.001: flags.append("word_overlap")
        last=max(last,y)
    if words and norm(row.get("text","")) != norm(" ".join(w.get("word","") for w in words if isinstance(w,dict) and isinstance(w.get("word"),str))):
        flags.append("word_text_mismatch")
    return sorted(set(flags))

def baseline_valid(rows,duration):
    return bool(rows) and all(number(r.get("start")) and number(r.get("end")) and 0<=r["start"]<r["end"]<=duration+.001 for r in rows) and all(a["end"]<=b["start"]+.035 for a,b in zip(rows,rows[1:]))

def analyze(rows,vtt,duration,raw_windows=()):
    issues=[]
    def issue(code,a,b,rows=(),**details):
        issues.append(dict(code=code,start=a,end=b,rows=list(rows),**details))
    if not isinstance(rows,list) or not number(duration) or duration<=0:
        return [dict(code="invalid_source",start=0,end=0,rows=[])]
    for i,r in enumerate(rows):
        a,b=r.get("start"),r.get("end")
        if not (number(a) and number(b) and 0<=a<b<=duration+.001):
            issue("row_invalid",0,duration,[i]);continue
        for code in validate_words(r):
            issue(code,a,b,[i],advisory=code!="row_invalid",line_only=code!="row_invalid")
        w=r.get("words") or []
        low=[j for j,x in enumerate(w) if isinstance(x,dict) and number(x.get("probability")) and x["probability"]<.5]
        if low or (number(r.get("avg_logprob")) and r["avg_logprob"]<-.95):
            issue("low_confidence",a,b,[i],word_indices=low,advisory=bool(norm(r.get("text",""))))
        if any(word in r.get("text","") for word in ("…","[...]")):
            issue("ambiguous_source",a,b,[i])
        if i:
            prev=rows[i-1]
            if number(prev.get("end")) and number(prev.get("start")):
                overlap=prev["end"]-a
                nt,pt=norm(r.get("text","")),norm(prev.get("text",""))
                if overlap>.001: issue("row_overlap",min(a,prev["start"]),max(b,prev["end"]),[i-1,i],advisory=overlap<=.035)
                if nt and pt and overlap>.03 and (nt==pt or (overlap>.03 and nt[0]==pt[-1]) or any(len(nt)>=k and len(pt)>=k and nt[:k]==pt[-k:] for k in (3,4,5))):
                    issue("stitch_duplicate_candidate",min(a,prev["start"]),max(b,prev["end"]),[i-1,i])
    if vtt.get("state")!="ok":
        issue(vtt.get("state","vtt_unavailable"),0,0)
        return issues
    original=anchors(vtt["text"])
    speaker_groups=list(speaker_anchors(vtt["text"]))
    for i in range(len(rows)+1):
        a=rows[i-1].get("end") if i else 0
        b=rows[i].get("start") if i<len(rows) else duration
        if not (number(a) and number(b) and b-a>=.5):continue
        # The 160 ms margins exclude ordinary alternate timing near the audible edge.
        missing=[(t,w) for t,w in original if a+.16<t<b-.16]
        if missing: issue("uncovered_caption_speech_candidate",a,b,[],anchors=missing,advisory=len(missing)==1 and b-a<4)
    for i,r in enumerate(rows):
        a,b=r.get("start"),r.get("end")
        if not (number(a) and number(b) and b>a):continue
        nt=norm(r.get("text",""))
        vw=[w for t,w in original if a+.16<t<b-.16]
        for edge,source,negative in edge_negations(r,speaker_groups):
            issue("anchored_edge_negation_disagreement",a,b,[i],edge=edge,negative_source=source,negative=negative)
        if len(vw)>=2 and nt and not any(w in nt for w in vw):
            issue("caption_disagreement",a,b,[i],caption_words=vw,advisory=True)
        if len(vw)>=2 and nt and any(w in nt for w in vw):
            # Anchor-aware text disagreement (diagnostic, not automatic rewriting).
            # Ignore prefixes/suffixes of rolling cues; retain substitutions supported
            # by nearby agreement, especially lost negation.
            diff=difflib.SequenceMatcher(a=nt,b=vw,autojunk=False)
            agrees=sum(x.size for x in diff.get_matching_blocks())
            for tag,x,y,u,v in diff.get_opcodes():
                if tag=="equal":continue
                left=nt[x:y];right=vw[u:v]
                internal=(x>0 and u>0 and y<len(nt) and v<len(vw))
                fuzzy=tag=="replace" and len(left)==len(right)==1 and min(len(left[0]),len(right[0]))>=3 and difflib.SequenceMatcher(a=left[0],b=right[0]).ratio()>=.60
                negation=set(left+right)&{"לא","אל","אינ","בלי"}
                if (agrees>=2 and internal and (negation or tag=="replace" and 0<len(right)<=2 and 0<len(left)<=3)
                    or agrees>=1 and fuzzy):
                    issue("caption_lexical_candidate",a,b,[i],source_words=left,caption_words=right,advisory=not bool(negation))
        if nt and len(nt)<=4:
            for w in r.get("words") or []:
                if not isinstance(w,dict):continue
                raw=norm(w.get("word",""))
                a0,b0=w.get("start"),w.get("end")
                if len(raw)!=1 or not (number(a0) and number(b0) and b0>a0):continue
                z=[(abs(t-a0),v) for t,v in original if a0-.10<=t<=min(a0+.28,b0)]
                if not z:continue
                _,v=min(z)
                if raw[0]!=v and min(len(raw[0]),len(v))>=3 and difflib.SequenceMatcher(a=raw[0], b=v).ratio()>=.78:
                    issue("caption_lexical_candidate",a,b,[i],source_words=raw,caption_words=[v],advisory=True)
                    break
    if raw_windows:
        for i,r in enumerate(rows):
            a,b=r.get("start"),r.get("end")
            if not (number(a) and number(b) and 0<b-a<=1.5):continue
            nt=norm(r.get("text",""))
            if len(nt)!=1: continue
            for window in raw_windows:
                observations=window.get("model_segments_absolute",[])
                if not isinstance(observations,list):continue
                if any((number(o.get("start")) and number(o.get("end")) and
                        max(a,o["start"])<min(b,o["end"]) and
                        len(norm(o.get("text","")))>=2 and
                        norm(o.get("text",""))[0]==nt[0] and
                        o["end"]>b+.25) for o in observations):
                    matches=[o for o in observations if (number(o.get("start")) and number(o.get("end"))
                        and max(a,o["start"])<min(b,o["end"]) and len(norm(o.get("text","")))>=2
                        and norm(o.get("text",""))[0]==nt[0] and o["end"]>b+.25)]
                    repeated=any(len(norm(m["text"]))>=2 and norm(m["text"])[:2]==nt*2 for m in matches)
                    issue("source_window_truncation_candidate",a,b,[i],window_index=window.get("window_index"),advisory=not repeated)
                    break
    return issues

def recoverable(candidate,a,b):
    return (number(candidate.get("start")) and number(candidate.get("end"))
            and a<=candidate["start"]<candidate["end"]<=b
            and bool(candidate.get("words")) and not validate_words(candidate)
            and all(number(w.get("probability")) and w["probability"]>=.8 for w in candidate["words"])
            and len(norm(candidate.get("text","")))>=2)

def run(rows,vtt,duration,decode,stop,notify,*,max_targets=6,max_seconds=60,raw_windows=()):
    issues=analyze(rows,vtt,duration,raw_windows)
    canonical=copy.deepcopy(rows)
    attempts=[]; used=0; selected=set(); resolved=set()
    exact_duplicates=[]; removed=set(); changed={}
    if vtt.get("state")=="ok" and not stop.is_set():
        def fingerprint(row):
            if validate_words(row):return []
            return [(w["start"],w["end"],tuple(norm(w.get("word","")))) for w in row.get("words",[])]
        for j in range(1,len(rows)):
            if j-1 in removed:continue
            left,right=fingerprint(rows[j-1]),fingerprint(rows[j])
            if not (left and right):continue
            discard=None
            if len(right)<=len(left) and left[-len(right):]==right:
                discard=j
            elif len(left)<len(right) and right[:len(left)]==left:
                discard=j-1
            if discard is None:continue
            if rows[discard].get("start")!=min(t[0] for t in fingerprint(rows[discard])) or rows[discard].get("end")!=max(t[1] for t in fingerprint(rows[discard])):continue
            removed.add(discard);exact_duplicates.append(dict(removed=discard,kept=2*j-1-discard,reason="same_words_same_source_times"))
            for i,d in enumerate(issues):
                if d["rows"]==[j-1,j] and d["code"] in {"row_overlap","stitch_duplicate_candidate"}:resolved.add(i)
                elif d["rows"]==[discard] and d["code"] not in {"row_invalid"}:resolved.add(i)
        canonical=[r for j,r in enumerate(canonical) if j not in removed]
    for i, defect in sorted(enumerate(issues),key=lambda x:(x[1].get("advisory",False),x[1]["code"]!="uncovered_caption_speech_candidate",x[0])):
        if stop.is_set() or vtt.get("state")!="ok": break
        if i in resolved:continue
        if defect["code"] not in {"uncovered_caption_speech_candidate","low_confidence","ambiguous_source","caption_disagreement","caption_lexical_candidate","anchored_edge_negation_disagreement","source_window_truncation_candidate","row_overlap","word_invalid","word_overlap","word_text_mismatch","stitch_duplicate_candidate"}:continue
        a,b=defect["start"],defect["end"]
        if defect["code"]=="uncovered_caption_speech_candidate":
            ts=[t for t,_ in defect["anchors"]]
            a=max(a,min(ts)-.6);b=min(b,max(ts)+1.1)
            if b-a>10:
                # Only a bounded cluster for diagnostics; entire gap cannot be marked resolved from it.
                groups=[]
                for t in ts:
                    if not groups or t-groups[-1][-1]>1.25 or t-groups[-1][0]>8.0:groups.append([])
                    groups[-1].append(t)
                pick=max(groups,key=len)
                a=max(a,pick[0]-.6);b=min(b,pick[-1]+1.1)
        lo,hi=max(0,a-.55),min(duration,b+.55)
        key=(round(lo,2),round(hi,2))
        if key in selected or len(attempts)>=max_targets or not (0<hi-lo<=12 and used+hi-lo<=max_seconds): continue
        selected.add(key);used+=hi-lo
        notify(f"Контроль ASR: {lo:.2f}–{hi:.2f} с.")
        item=dict(issue=i,start=lo,end=hi,passes=[])
        attempts.append(item)
        try:
            for beam in (5,3):
                if stop.is_set(): break
                item["passes"].append(dict(beam=beam,rows=decode(lo,hi,beam)))
        except Exception as e:
            item["error_class"]=type(e).__name__
            break
        if stop.is_set():break
        if len(item["passes"])!=2 or defect["code"] not in {"uncovered_caption_speech_candidate","caption_lexical_candidate"}:continue
        a,b=defect["start"],defect["end"]
        j=defect["rows"][0] if defect["code"]=="caption_lexical_candidate" else None
        def scoped(v):
            if j is None:return [r for r in v["rows"] if recoverable(r,a,b)]
            result=[]
            for r in v["rows"]:
                words=r.get("words") or []
                if not words or validate_words(r):continue
                inside=[i for i,w in enumerate(words) if a<=w["start"]<w["end"]<=b]
                if not inside or inside!=list(range(inside[0],inside[-1]+1)):continue
                pre,post=words[:inside[0]],words[inside[-1]+1:]
                if any(w["end"]>a for w in pre) or any(w["start"]<b for w in post):continue
                pn=norm("".join(w["word"] for w in pre));qn=norm("".join(w["word"] for w in post))
                def neighbour_equivalent(left,right):
                    return len(left)==len(right) and all(u==v or
                        (min(len(u),len(v))>=4 and (u=="ה"+v or v=="ה"+u)) for u,v in zip(left,right))
                if pre and (not pn or j==0 or not neighbour_equivalent(norm(rows[j-1]["text"])[-len(pn):],pn)):continue
                if post and (not qn or j+1==len(rows) or not neighbour_equivalent(norm(rows[j+1]["text"])[:len(qn)],qn)):continue
                keep=[words[i] for i in inside]
                derived=dict(r,start=keep[0]["start"],end=keep[-1]["end"],text="".join(w["word"] for w in keep),
                             words=keep,_preflight_word_indices=inside)
                if recoverable(derived,a,b):result.append(derived)
            return result
        p,q=map(scoped,item["passes"])
        if len(p)!=1 or len(q)!=1:continue
        x,y=p[0],q[0]
        tx=norm(x["text"])
        if tx!=norm(y["text"]) or len(x["words"])!=len(y["words"]):continue
        if not all(abs(u["start"]-v["start"])<=.08 and abs(u["end"]-v["end"])<=.08 for u,v in zip(x["words"],y["words"])):continue
        if defect["code"]=="caption_lexical_candidate":
            j=defect["rows"][0]
            if j in removed or j in changed or b-a>12: continue
            old=norm(rows[j]["text"])
            av=[w for t,w in anchors(vtt["text"]) if x["start"]-.10<=t<=x["end"]+.16]
            if len(old)<3 or old==tx or len(av)<3:continue
            matcher=iter(tx)
            if not all(any(word==token for token in matcher) for word in av):continue
            # Only a single supported substitution; no polarity, deletions, or added clauses.
            edits=[(tag,k,l,u,v) for tag,k,l,u,v in difflib.SequenceMatcher(a=old,b=tx,autojunk=False).get_opcodes() if tag!="equal"]
            if len(edits)!=1:continue
            tag,k,l,u,v=edits[0]
            if not (tag=="replace" and l-k==v-u==1 and k>0 and l<len(old) and tx[u] in av
                    and not ({old[k],tx[u]}&{"לא","אל","אינ","בלי"})):continue
            if not any(token==tx[u] and x["words"][u]["start"]-.18<=t<=x["words"][u]["end"]+.18
                       for t, token in anchors(vtt["text"])):continue
            new=copy.deepcopy(x)
            # Only exact original row boundaries; never cut or expand a neighbouring cue.
            new.update(start=a,end=b)
            slot=j-sum(k<j for k in removed)
            oldrow=canonical[slot]
            if oldrow.get("id")!=rows[j].get("id"):
                slot=next((k for k,r in enumerate(canonical) if r.get("id")==rows[j].get("id") and r["start"]==a and r["end"]==b),-1)
            if slot<0:continue
            if not (0<=a<b<=duration+.001 and (slot==0 or canonical[slot-1]["end"]<=a+.001)
                    and (slot+1==len(canonical) or b<=canonical[slot+1]["start"]+.001)):
                continue
            canonical[slot]=new
            changed[j]=i;resolved.add(i);item["accepted"]=True;item["repair"]="corroborated_single_word_substitution";item["selected_word_indices"]=[x["_preflight_word_indices"],y["_preflight_word_indices"]]
            continue
        # Captions only corroborate the lexical sequence; original observed times remain unchanged.
        av=[w for t,w in defect["anchors"] if x["start"]-.20<=t<=x["end"]+.20]
        if av!=tx and av!=tx[1:]:continue
        if len(defect["anchors"])!=len(av) or not baseline_valid(canonical,duration):continue
        canonical.append(copy.deepcopy(x));canonical.sort(key=lambda r:r["start"])
        if not baseline_valid(canonical,duration):
            canonical.remove(x);continue
        resolved.add(i);item["accepted"]=True;item["repair"]="recovered_source_gap"
    if stop.is_set():
        canonical=copy.deepcopy(rows);resolved.clear();exact_duplicates.clear()
        for attempt in attempts:attempt.pop("accepted",None)
    # Never pass an unsafe word layer, even in candidate canonical output.
    line_only=[]
    if not stop.is_set():
        for index,row in enumerate(canonical):
            if validate_words(row) and number(row.get("start")) and number(row.get("end")):
                row["words"]=[];row["word_provenance"]=[]
                line_only.append(index)
    status="cancelled" if stop.is_set() else ("ready" if vtt.get("state")=="ok" and all(i in resolved or issue.get("advisory") for i,issue in enumerate(issues)) and baseline_valid(canonical,duration) else "review_required")
    return canonical, dict(schema_version=VERSION,status=status,vtt={k:v for k,v in vtt.items() if k not in {"text","_raw"}},human_audio_verified=False,
                           original_rows=len(rows),canonical_rows=len(canonical),issues=issues,two_pass_attempts=attempts,
                           recovered_issue_indices=sorted(resolved),unresolved_issue_indices=[i for i in range(len(issues)) if i not in resolved and not issues[i].get("advisory")],
                           targeted_audio_seconds=round(used,3),caption_anchor_count=len(anchors(vtt["text"])) if vtt.get("state")=="ok" else 0,caption_has_unanchored_cues=(vtt.get("state")=="ok"),line_only_rows=line_only,exact_duplicate_repairs=exact_duplicates)

def proof_path(path):
    return path.with_name(path.name+".preflight.json")

def verified_archive(path):
    try:
        p=proof_path(path)
        if p.is_symlink() or p.stat().st_size>2_000_000:return False
        d=json.loads(p.read_text(encoding="utf-8"))
        return d["schema_version"]==VERSION and d["status"]=="ready" and d["archive_sha256"]==digest(path)
    except (OSError,ValueError,KeyError,TypeError):
        return False

def inspect_archive(path,vtt_path):
    import zipfile
    with zipfile.ZipFile(path) as z:
        rows=json.loads(z.read("raw/segments.json"))
        if isinstance(rows,dict): rows=rows["segments"]
        manifest=json.loads(z.read("manifest.json"))
        windows=[json.loads(line) for line in z.read("raw/windows.jsonl").splitlines() if line.strip()]
    data=vtt_path.read_bytes()
    vtt=dict(state="ok",sha256=hashlib.sha256(data).hexdigest(),text=data.decode("utf-8-sig"))
    stop=__import__("threading").Event()
    _,report=run(rows,vtt,manifest["pcm"]["duration_seconds"],lambda *_:[],stop,lambda _:None,max_targets=0,raw_windows=windows)
    report["candidate_only"]=True
    report["status"]="diagnostic_only"
    report["archive_sha256"]=digest(path)
    return report


def commit_proof(archive_path, proof, stop):
    """Ready is never published for a cancelled fresh output; retain the ZIP/evidence."""
    path=proof_path(Path(archive_path))
    if path.exists():
        raise FileExistsError("fresh ASR proof unexpectedly already exists")
    if stop.is_set() or proof.get("status")=="cancelled":
        return False
    tmp=None
    try:
        with tempfile.NamedTemporaryFile(prefix=path.name+".",suffix=".pending",dir=path.parent,
                                         delete=False,encoding="utf-8",mode="w") as handle:
            tmp=Path(handle.name)
            json.dump(proof,handle,ensure_ascii=False,indent=2)
            handle.flush()
        if stop.is_set():
            return False
        tmp.replace(path)
        if stop.is_set():
            revoke_fresh_proof(archive_path,proof["archive_sha256"])
            return False
        return True
    finally:
        if tmp is not None:tmp.unlink(missing_ok=True)

def revoke_fresh_proof(archive_path, expected_sha):
    """Discard only the exact just-created proof; never remove archive, raw or prior proof."""
    path=proof_path(Path(archive_path))
    try:
        found=json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return
    if found.get("archive_sha256")==expected_sha:
        path.unlink()
