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

def _rolling_negation_hints(text):
    """Return lexical hints with a cue interval, never a word timestamp."""
    previous=None
    def clean(x):
        return html.unescape(re.sub(r"<[^>]*>","",x)).strip()
    def has_marker(x):
        # WebVTT speaker turns can occur anywhere in a payload and can be
        # escaped. Inspect both structural tags and the decoded display text.
        return (re.search(r"<v(?:\s|>)",html.unescape(x),re.I)
                or re.search(r">>|\[[^\]]+\]",clean(x)))
    # Native rolling VTT may contain a space-only placeholder immediately
    # after the timing header, before a line with inline anchors. Treat just
    # that placeholder as payload padding, rather than a cue separator.
    text=re.sub(r"(?m)(^"+STAMP+r" --> "+STAMP+r"[^\r\n]*\r?\n)[ \t]+\r?\n(?=[^\r\n]*<"+STAMP+r">)",
                r"\1",text)
    for block in re.split(r"\r?\n[ \t]*\r?\n",text):
        lines=block.lstrip("\r\n").splitlines()
        if not lines:continue
        cue=re.match(r"^("+STAMP+r") --> ("+STAMP+r")",lines[0])
        if not cue:continue
        start,end=map(seconds,cue.groups())
        payload=[line for line in lines[1:] if line.strip()]
        if any(has_marker(x) for x in payload):
            previous=None
            continue
        if end-start<=.011:
            # YouTube emits a 10 ms display-only echo between rolling steps.
            if not (previous and len(payload)==1 and not INLINE.search(payload[0])
                    and norm(clean(payload[0]))==previous[1] and abs(start-previous[0])<=.012):
                previous=None
            elif .009<=end-start<=.011 and abs(start-previous[0])<=.001:
                # Record the exact bridge for the longer-prefix lexical-only case.
                previous=(*previous[:4],end)
            continue
        fresh=payload[-1] if payload else ""
        prefix=clean(INLINE.split(fresh)[0])
        anchors_in_line=INLINE.split(fresh)
        if (previous and len(payload)==2 and 0<=start-previous[0]<=.012
                and not INLINE.search(payload[0]) and norm(clean(payload[0]))==previous[1]
                and norm(prefix)==[prefix] and prefix in {"לא","אין","אינו","אינה"}
                and len(anchors_in_line)>=3):
            first=seconds(anchors_in_line[1])
            right=norm(clean(anchors_in_line[2]))
            left=previous[2]
            if len(left)==len(right)==1 and start<first<=end:
                if first-start<=.6:
                    yield prefix,round(start,3),round(first,3),left[0],right[0]
                elif (first-start<=.85 and previous[3] is not None
                      and previous[4] is not None and abs(start-previous[4])<=.001
                      and previous[3]<start):
                    # A longer unclocked prefix is only a lexical hint with an
                    # exact display bridge and both neighboring anchor clocks.
                    # Do not infer the negative's time from the cue interval.
                    yield prefix,round(start,3),round(first,3),left[0],right[0],previous[3]
        previous=None
        if fresh:
            previous=(end,norm(clean(fresh)),norm(clean(anchors_in_line[-1])) if len(anchors_in_line)>=3 else [],
                      round(seconds(anchors_in_line[-2]),3) if len(anchors_in_line)>=3 else None,None)


def _confirms_source_negation(row, source_index, token, hints):
    words=row.get("words") or []
    if validate_words(row) or not words:return False
    # Map the normalized lexical index to unchanged source word objects. Only
    # standalone bidi formatting may be skipped; other empty/multi-token words
    # still make this evidence ambiguous. No word object is removed from output.
    lexical=[]
    bidi_controls="\u061c\u200e\u200f\u202a\u202b\u202c\u202d\u202e\u2066\u2067\u2068\u2069"
    for w in words:
        tokens=norm(w["word"])
        if len(tokens)==1:lexical.append(w)
        elif not tokens and w["word"].strip() and all(c in bidi_controls for c in w["word"].strip()):
            continue
        else:return False
    if not 0<source_index<len(lexical)-1:return False
    before,word,after=lexical[source_index-1:source_index+2]
    left,right=norm(before["word"])[0],norm(after["word"])[0]
    if norm(word["word"])!=[token]:return False
    source_tokens=[norm(w["word"])[0] for w in lexical]
    if sum(source_tokens[j:j+3]==[left,token,right] for j in range(len(source_tokens)-2))!=1:
        return False
    matching=[]
    for x in hints:
        if not (x[0]==token and x[3:5]==(left,right)
                and row["start"]<=x[1]<x[2]<=row["end"]):
            continue
        if len(x)==5:
            if (word["start"]-.12<=x[1]<=word["end"]
                    and word["start"]<x[2]<=word["end"]+.10
                    and abs(after["start"]-x[2])<=.12
                    and before["end"]-.12<=x[1] and before["start"]<x[1]):
                matching.append(x)
        elif (len(x)==6 and token=="לא"
              and before["start"]<=x[5]<before["end"]
              and after["start"]<=x[2]<after["end"]
              and before["end"]-.12<=x[1] and word["start"]-x[1]<=.12
              and x[5]<x[1]<=word["start"]<word["end"]<=x[2]):
            # Long-prefix case: both actual neighbor intervals contain their
            # own native clock, and the entire existing negative interval is
            # inside the unclocked cue prefix. Only classify a lexical omission.
            matching.append(x)
    return len(matching)==1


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
    rolling_negations=list(_rolling_negation_hints(vtt["text"]))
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
                # A lexical hint may disprove apparent deletion, but can neither
                # add a word nor license automatic edits or timing.
                if (tag=="delete" and len(left)==1 and negation and
                        _confirms_source_negation(r,x,left[0],rolling_negations)):
                    issue("caption_rolling_negation_preserved",a,b,[i],source_word_index=x,
                          source_words=left,advisory=True)
                    continue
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
        for i,r in enumerate(rows):
            extra=_uncovered_source_tail(rows,i,raw_windows)
            if extra is not None:
                wi,mi,tail,substantive=extra
                issue("source_tail_uncovered",tail[0]["start"],tail[-1]["end"],[i],
                      window_index=wi,model_segment_index=mi,
                      source_words=[w["word"] for w in tail],advisory=not substantive)
    return issues

def recoverable(candidate,a,b):
    return (number(candidate.get("start")) and number(candidate.get("end"))
            and a<=candidate["start"]<candidate["end"]<=b
            and bool(candidate.get("words")) and not validate_words(candidate)
            and all(number(w.get("probability")) and w["probability"]>=.8 for w in candidate["words"])
            and len(norm(candidate.get("text","")))>=2)


def _same_source_time(a,b):
    return number(a) and number(b) and abs(a-b)<=.001

def _exact_model_source(window, index):
    """Validate unchanged absolute/local decoder observations, not derived VTT time."""
    if window.get("status")!="decoded" or window.get("selected_by_vad") is not True:
        return None
    wi=window.get("window_index")
    lo,hi=window.get("context_start_sample"),window.get("context_end_sample")
    if not all(isinstance(x,int) and not isinstance(x,bool) for x in (wi,lo,hi)) or not (wi>=0 and 0<=lo<hi):
        return None
    absolute,local=window.get("model_segments_absolute"),window.get("model_segments_local")
    if not isinstance(absolute,list) or not isinstance(local,list) or index>=min(len(absolute),len(local)):
        return None
    a,b=absolute[index],local[index]
    if not isinstance(a,dict) or not isinstance(b,dict) or not isinstance(a.get("text"),str) or norm(a["text"])!=norm(b.get("text","")):
        return None
    offset=lo/16000
    if (validate_words(a) or not _same_source_time(offset,window.get("absolute_offset_seconds"))
        or not _same_source_time(a.get("start"),offset+b["start"] if number(b.get("start")) else None)
        or not _same_source_time(a.get("end"),offset+b["end"] if number(b.get("end")) else None)
        or a["start"]<offset-.001 or a["end"]>hi/16000+.001):
        return None
    aw,bw=a.get("words"),b.get("words")
    if not isinstance(aw,list) or not isinstance(bw,list) or not aw or len(aw)!=len(bw):
        return None
    for x,y in zip(aw,bw):
        if (not isinstance(y,dict) or x.get("word")!=y.get("word") or not isinstance(x.get("word"),str)
            or not _same_source_time(x["start"],offset+y["start"] if number(y.get("start")) else None)
            or not _same_source_time(x["end"],offset+y["end"] if number(y.get("end")) else None)):
            return None
    return a

def _uncovered_source_tail(rows,index,windows):
    """Require exact source attribution; additional decoder words are review only."""
    r=rows[index]
    words=r.get("words") or []
    wi,mi=r.get("source_window_index"),r.get("source_model_segment_index")
    if not (2<=len(words)<=30 and isinstance(wi,int) and not isinstance(wi,bool)
            and isinstance(mi,int) and not isinstance(mi,bool) and 0<=wi<len(windows) and mi>=0):
        return None
    w=windows[wi]
    if not isinstance(w,dict) or w.get("window_index")!=wi:return None
    if validate_words(r):return None
    raw=_exact_model_source(w,mi)
    if not raw:return None
    observed=raw["words"]
    def same(a,b):
        return (norm(a["word"])==norm(b["word"])
                and _same_source_time(a["start"],b["start"])
                and _same_source_time(a["end"],b["end"]))
    # Prefix starts at the source segment start, not at a repeated substring.
    if len(observed)<=len(words) or not all(same(a,b) for a,b in zip(words,observed)):
        return None
    tail=observed[len(words):]
    if not (_same_source_time(tail[0]["start"],r["end"])
            and .25 < tail[-1]["end"]-r["end"] <= 10):
        return None
    uncovered=[]; wholly_uncovered=[]
    for token in tail:
        owners=[n for n in rows[index+1:] if number(n.get("start")) and
                number(n.get("end")) and n["start"]<token["end"]-.001 and
                n["end"]>token["start"]+.001]
        # A different window can timestamp a real same occurrence slightly
        # differently. Require actual lexical overlap, not positional matching.
        def same_occurrence(v):
            return norm(v["word"])==norm(token["word"]) and (
                same(v,token) or (min(v["end"],token["end"])-max(v["start"],token["start"])
                                 >=.55*(token["end"]-token["start"])))
        if any(not validate_words(n) and any(same_occurrence(v) for v in n.get("words") or [])
               for n in owners):
            continue
        uncovered.append(token)
        if not owners:wholly_uncovered.append(token)
    # A single dangling word or a conflicting overlap still merits diagnostics,
    # but only a contiguous multiword gap from this one window is a hard hold.
    wholly_ids={id(t) for t in wholly_uncovered}
    substantive=any(id(a) in wholly_ids and id(b) in wholly_ids and b["start"]-a["end"]<=.30
                    for a,b in zip(tail,tail[1:]))
    return (wi,mi,uncovered,substantive) if uncovered else None


def _candidate_observations(windows, start, end):
    k=int(start//15)
    for win in windows[max(0,k-1):k+3]:
        if not isinstance(win,dict):continue
        for i,s in enumerate(win.get("model_segments_absolute") or []):
            if (not isinstance(s,dict) or not number(s.get("start")) or not number(s.get("end"))
                or max(start,s["start"])>=min(end,s["end"])):
                continue
            check=_exact_model_source(win,i)
            if check is not None:
                yield win["window_index"],i,check

def _equivalent_caption_token(left,right):
    if left==right:return True
    if min(len(left),len(right))<5 or abs(len(left)-len(right))!=1:return False
    longer,shorter=(left,right) if len(left)>len(right) else (right,left)
    return any(ch in "יו" and longer[:i]+longer[i+1:]==shorter for i,ch in enumerate(longer))

def _merge_caption_agrees(cap,start,end,words,split):
    seen=[(t,v) for t,v in cap if start+.01<t<end-.01]
    used=[];last=-1
    for when,token in seen:
        hits=[i for i,w in enumerate(words) if i>last and
              _equivalent_caption_token(token,norm(w["word"])[0]) and w["start"]-.30<=when<=w["end"]+.30]
        if len(hits)!=1:return False
        last=hits[0];used.append(last)
    return len(used)>=3 and min(used)<split<=max(used)


def _speaker_boundary(text,start,end):
    """A VTT speaker change can veto, but never supplies output times."""
    for block in re.split(r"\r?\n\r?\n",text):
        lines=block.splitlines()
        cue=next((i for i,line in enumerate(lines) if re.match(r"^"+STAMP+r" --> "+STAMP,line)),None)
        if cue is None:continue
        clocks=lines[cue].split()
        a,b=seconds(clocks[0]),seconds(clocks[2])
        if not max(a,start)<min(b,end):continue
        count=0
        for line in lines[cue+1:]:
            decoded=html.unescape(line)
            for m in re.finditer(r">>|<v(?:[ .\t][^>]*)?>",decoded,re.I):
                count+=1
                before=list(INLINE.finditer(decoded[:m.start()]))
                after=INLINE.search(decoded[m.end():])
                located=before[-1].group(1) if before else after.group(1) if after else None
                if located is not None and start+.001<seconds(located)<end-.001:return True
                if located is None and (count>1 or start+.001<a<end-.001):return True
    return False


def _same_speaker_caption_agrees(text,cap,groups,start,end,words,split):
    if _speaker_boundary(text,start,end):return False
    scoped={(t,w) for t,w in cap if start+.01<t<end-.01}
    return any(scoped <= {(round(t,3),w) for t,w in group}
               and _merge_caption_agrees(group,start,end,words,split)
               for group,_,_ in groups)


def _conflicting_original(candidate,observations,support_windows):
    """Confident alternative observation of the same speech, not parallel voting."""
    expected=candidate["words"]
    for wi,_,other in observations:
        ww=other["words"]
        for observed in ww:
            if not number(observed.get("probability")) or observed["probability"]<.8:continue
            ts=norm(observed["word"])
            if len(ts)!=1:continue
            relevant=[]
            for ref in expected:
                overlap=min(ref["end"],observed["end"])-max(ref["start"],observed["start"])
                if overlap>=.75*max(ref["end"]-ref["start"],observed["end"]-observed["start"]):
                    relevant.append(ref)
            if len(relevant)==1 and ts!=norm(relevant[0]["word"]):
                return True
        if (len(expected)>=4 and len(ww)>=2 and
            abs(candidate["start"]-other["start"])<=.12 and abs(candidate["end"]-other["end"])<=.12
            and all(number(w.get("probability")) and w["probability"]>=.8 for w in ww)
            and norm(other["text"])!=norm(candidate["text"])):
            return True
        if (wi not in support_windows and len(ww)==len(expected)
            and norm(other["text"])==norm(candidate["text"])
            and all(number(w.get("probability")) and w["probability"]>=.8 for w in ww)
            and abs(candidate["start"]-other["start"])<=.40 and abs(candidate["end"]-other["end"])<=.40
            and any(abs(u["start"]-v["start"])>.26 or abs(u["end"]-v["end"])>.26
                    for u,v in zip(expected,ww))):
            return True
    return False


def _scoped_caption_occurrence(text,tokens,start,end):
    """One new whole caption utterance in scope, not rolling copies or word timing."""
    hits=[];previous=set()
    for block in re.split(r"\r?\n\r?\n",text):
        lines=block.splitlines()
        if not lines or not re.match(r"^"+STAMP+r" --> ",lines[0]):continue
        a=seconds(lines[0].split()[0]);current=set()
        for source in lines[1:]:
            line=html.unescape(re.sub(r"<[^>]*>","",source)).strip()
            if not line or re.search(r"\[[^\]]+\]",line):continue
            ct=tuple(norm(line))
            if not ct:continue
            current.add(ct)
            if ct==tokens and ct not in previous and line.startswith(">>") and start<=a<end:
                hits.append(a)
        previous=current
    return len(hits)==1

def _proved_jittered_duplicates(rows,vtt,windows,issues):
    result={}
    candidates=[x["rows"] for x in issues if x["code"]=="stitch_duplicate_candidate" and len(x["rows"])==2]
    for a,b in candidates:
        left,right=rows[a],rows[b]
        if (a in result or b in result or validate_words(left) or validate_words(right)
            or not (number(left.get("start")) and number(right.get("start")) and
                    left["start"]<right["start"]<left["end"] and abs(left["end"]-right["end"])<=.035)):
            continue
        lw,rw=left.get("words") or [],right.get("words") or []
        if not (len(lw)>len(rw)>0):continue
        tail=lw[-len(rw):]
        def spoken(w): return tuple(norm(w.get("word","")))
        def same_event(x,y):
            joined=min(x["end"],y["end"])-max(x["start"],y["start"])
            return (spoken(x)==spoken(y) and bool(spoken(x)) and
                    joined>=.85*min(x["end"]-x["start"],y["end"]-y["start"]))
        if not all(same_event(x,y) for x,y in zip(tail,rw)):continue
        if (not _same_source_time(right["start"],rw[0]["start"]) or not _same_source_time(right["end"],rw[-1]["end"])
            or b+1<len(rows) and left["end"]>rows[b+1]["start"]+.001
            or a and rows[a-1]["end"]>left["start"]+.001):continue
        tokens=tuple(norm(right["text"]))
        if not _scoped_caption_occurrence(vtt["text"],tokens,rw[0]["start"]-.07,rw[-1]["end"]+.07):continue
        corroborated=set(); exact=[]
        observations=list(_candidate_observations(windows,left["start"],left["end"]))
        for wi,si,model in observations:
            ww=model["words"]
            # The whole kept utterance occurs once as one contiguous source observation;
            # a different earlier use of the same word outside this event isn't counted.
            for ix in range(len(ww)-len(lw)+1):
                sequence=ww[ix:ix+len(lw)]
                if not all(same_event(u,v) for u,v in zip(lw,sequence)):continue
                in_event=[q for q in ww if spoken(q)==spoken(rw[-1]) and max(q["start"],right["start"])<min(q["end"],right["end"])]
                if len(in_event)!=1:continue
                corroborated.add(wi)
                if (_same_source_time(model["start"],left["start"]) and _same_source_time(model["end"],left["end"])
                    and all(_same_source_time(u["start"],v["start"]) and _same_source_time(u["end"],v["end"])
                            for u,v in zip(lw,sequence)) and len(ww)==len(lw)):
                    exact.append((wi,si))
        if len(corroborated)>=2 and exact and not _conflicting_original(left,observations,corroborated):
            wi,si=min(exact)
            result[b]=dict(removed=b,kept=a,reason="same_sourced_event_with_boundary_jitter",
                           window_index=wi,model_segment_index=si,corroborating_windows=sorted(corroborated),
                           caption_role="single_scoped_lexical_occurrence_only")
    return result

def _source_window_coalescences(rows,vtt,duration,raw_windows,issues):
    """Rejoin a split with two independently stored decoder windows + VTT lexical support."""
    result={}
    if not raw_windows:return result
    cap=anchors(vtt["text"])
    groups=list(speaker_anchors(vtt["text"]))
    occupied=set()
    for j in range(len(rows)-1):
        left,right=rows[j:j+2]
        if j in occupied or j+1 in occupied or validate_words(left) or validate_words(right):continue
        if not (.001<left["end"]-right["start"]<=.12 and
                left["start"]<right["start"]<left["end"]<right["end"]):continue
        if any(x.get("code")=="stitch_duplicate_candidate" and x.get("rows")==[j,j+1] for x in issues):continue
        lw,rw=left.get("words") or [],right.get("words") or []
        original=lw+rw
        if len(original)<4 or not (lw and rw) or any(len(norm(w.get("word","")))!=1 for w in original):continue
        raw_text=norm(left.get("text",""))+norm(right.get("text",""))
        if len(raw_text)!=len(original):continue
        # A speaker-marker or candidate touching other rows is not a proved split.
        if any(">>" in r["text"] or re.search(r"(^|\s)[\u202a-\u202e]*[-–—]\s*",r["text"]) for r in (left,right)):continue
        lo=rows[j-1]["end"] if j else 0
        hi=rows[j+2]["start"] if j+2<len(rows) else duration
        cand=[]
        observations=list(_candidate_observations(raw_windows,left["start"],right["end"]))
        for wi,si,x in observations:
            tw=x["words"]
            if not(len(tw)==len(original) and norm(x["text"])==raw_text and lo<=x["start"]<x["end"]<=hi and
                   all(len(norm(w.get("word","")))==1 and number(w.get("probability")) and w["probability"]>=.8 for w in tw)):
                continue
            if (abs(x["start"]-left["start"])>.26 or abs(x["end"]-right["end"])>.15 or
                any(abs(a["start"]-b["start"])>(.26 if i==0 else .12) or abs(a["end"]-b["end"])>.12
                    for i,(a,b) in enumerate(zip(tw,original)))):
                continue
            if not _same_speaker_caption_agrees(vtt["text"],cap,groups,x["start"],x["end"],tw,len(lw)):continue
            cand.append((wi,si,x))
        if len({c[0] for c in cand})<2:continue
        wi,si,chosen=min(cand,key=lambda q:
                         (abs(q[2]["start"]-left["start"])+abs(q[2]["end"]-right["end"]),q[0],q[1]))
        if _conflicting_original(chosen,observations,{c[0] for c in cand}):continue
        w=copy.deepcopy(chosen);w.pop("tokens",None)
        w.update(id=left.get("id",j+1),source_window_index=wi,source_model_segment_index=si,
                 derived_by="preflight_exact_source_window_join",
                 word_provenance=[dict(assignment="preflight_exact_source_window",window_index=wi,
                   model_segment_index=si,model_word_index=z,raw_word=copy.deepcopy(q)) for z,q in enumerate(w["words"])])
        ref=dict(rows=[j,j+1],window_index=wi,model_segment_index=si,start=w["start"],end=w["end"],
                 corroborating_windows=sorted({c[0] for c in cand}),caption_role="lexical_only",
                 decision="coalesced_two_splits_using_original_window")
        result[j]=(w,ref)
        occupied.update({j,j+1})
    return result

def run(rows,vtt,duration,decode,stop,notify,*,max_targets=6,max_seconds=60,raw_windows=()):
    issues=analyze(rows,vtt,duration,raw_windows)
    canonical=copy.deepcopy(rows)
    attempts=[]; used=0; selected=set(); resolved=set()
    exact_duplicates=[]; removed=set(); changed={}
    source_repairs=[]; source_replacements={}; skipped_targets={}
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
        for j,reference in _proved_jittered_duplicates(rows,vtt,raw_windows,issues).items():
            a=reference["kept"]
            if j in removed or a in removed:continue
            removed.add(j);exact_duplicates.append(reference);source_repairs.append(reference)
            for i,d in enumerate(issues):
                if d["rows"]==[a,j] and d["code"] in {"row_overlap","stitch_duplicate_candidate"}:resolved.add(i)
        for j,(replacement,reference) in _source_window_coalescences(rows,vtt,duration,raw_windows,issues).items():
            if j in removed or j+1 in removed:continue
            source_replacements[j]=replacement;removed.add(j+1);changed[j]=-1
            source_repairs.append(reference)
            for i,d in enumerate(issues):
                if d["rows"]==[j,j+1] and d["code"]=="row_overlap":resolved.add(i)
        canonical=[source_replacements.get(j,r) for j,r in enumerate(canonical) if j not in removed]
    for i, defect in sorted(enumerate(issues),key=lambda x:(x[1].get("advisory",False),x[1]["code"]!="uncovered_caption_speech_candidate",x[0])):
        if stop.is_set() or vtt.get("state")!="ok": break
        if i in resolved:continue
        if defect["code"] not in {"uncovered_caption_speech_candidate","low_confidence","ambiguous_source","caption_disagreement","caption_lexical_candidate","anchored_edge_negation_disagreement","source_window_truncation_candidate","source_tail_uncovered","row_overlap","word_invalid","word_overlap","word_text_mismatch","stitch_duplicate_candidate"}:continue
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
        if key in selected:
            skipped_targets[i]="shared_interval_already_targeted";continue
        if len(attempts)>=max_targets or not (0<hi-lo<=12 and used+hi-lo<=max_seconds):
            skipped_targets[i]="target_budget_or_bounds";continue
        selected.add(key);used+=hi-lo
        notify(f"Контроль ASR: {lo:.2f}–{hi:.2f} с.")
        item=dict(issue=i,start=lo,end=hi,passes=[],decision="not_evaluated")
        attempts.append(item)
        try:
            for beam in (5,3):
                if stop.is_set(): break
                item["passes"].append(dict(beam=beam,rows=decode(lo,hi,beam)))
        except Exception as e:
            item["error_class"]=type(e).__name__
            item["decision"]="decoder_error";break
        if stop.is_set():
            item["decision"]="cancelled";break
        if len(item["passes"])!=2:
            item["decision"]="both_passes_required";continue
        if defect["code"] not in {"uncovered_caption_speech_candidate","caption_lexical_candidate"}:
            item["decision"]="manual_proof_required_for_issue_type";continue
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
        if len(p)!=1 or len(q)!=1:
            item["decision"]="not_one_eligible_bounded_candidate_per_pass";continue
        x,y=p[0],q[0]
        tx=norm(x["text"])
        if tx!=norm(y["text"]) or len(x["words"])!=len(y["words"]):
            item["decision"]="decoder_lexical_disagreement";continue
        if not all(abs(u["start"]-v["start"])<=.08 and abs(u["end"]-v["end"])<=.08 for u,v in zip(x["words"],y["words"])):
            item["decision"]="decoder_timing_disagreement";continue
        if defect["code"]=="caption_lexical_candidate":
            item["decision"]="lexical_edit_did_not_meet_strict_constraints"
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
            changed[j]=i;resolved.add(i);item["accepted"]=True;item["decision"]="accepted";item["repair"]="corroborated_single_word_substitution";item["selected_word_indices"]=[x["_preflight_word_indices"],y["_preflight_word_indices"]]
            continue
        # Captions only corroborate the lexical sequence; original observed times remain unchanged.
        av=[w for t,w in defect["anchors"] if x["start"]-.20<=t<=x["end"]+.20]
        if av!=tx and av!=tx[1:]:
            item["decision"]="caption_lexical_disagreement";continue
        if len(defect["anchors"])!=len(av) or not baseline_valid(canonical,duration):
            item["decision"]="candidate_does_not_cover_gap_or_other_overlap_remains";continue
        canonical.append(copy.deepcopy(x));canonical.sort(key=lambda r:r["start"])
        if not baseline_valid(canonical,duration):
            canonical.remove(x);item["decision"]="candidate_would_overlap";continue
        resolved.add(i);item["accepted"]=True;item["decision"]="accepted";item["repair"]="recovered_source_gap"
    if stop.is_set():
        canonical=copy.deepcopy(rows);resolved.clear();exact_duplicates.clear();source_repairs.clear()
        for attempt in attempts:
            if attempt.pop("accepted",None):attempt["decision"]="cancelled_not_committed"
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
                           targeted_audio_seconds=round(used,3),caption_anchor_count=len(anchors(vtt["text"])) if vtt.get("state")=="ok" else 0,caption_has_unanchored_cues=(vtt.get("state")=="ok"),line_only_rows=line_only,exact_duplicate_repairs=exact_duplicates,
                           source_window_repairs=source_repairs,untargeted_issue_reasons=skipped_targets)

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


def _numpy_proof_scalar(value):
    """JSON accepts native numbers; decoder evidence can retain NumPy scalars."""
    try:
        import numpy as np
    except ImportError:
        np = None
    if np is not None:
        if isinstance(value,np.bool_):
            return bool(value)
        if isinstance(value,np.integer):
            return int(value)
        if isinstance(value,np.floating) and math.isfinite(float(value)):
            return float(value)
    raise TypeError("unsupported proof scalar: "+type(value).__name__)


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
            try:
                json.dump(proof,handle,ensure_ascii=False,indent=2,default=_numpy_proof_scalar,allow_nan=False)
            except (TypeError,ValueError) as exc:
                # archive.process handles RuntimeError per item. Preserve the
                # original ZIP, withhold the proof, and let later items proceed.
                raise RuntimeError("ASR preflight: cannot encode proof; source ZIP retained, transfer blocked.") from exc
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
