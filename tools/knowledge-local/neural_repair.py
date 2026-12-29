"""Diagnose horizontal Hebrew PDF layout without ever modifying a PDF or index."""
from collections import Counter,defaultdict
import argparse
import contextlib
import hashlib
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
import unicodedata
from neural import readonly
from neural_audit import HE, classify, evidence

def raw_lines(page):
    import fitz
    raw=page.get_text("rawdict",flags=fitz.TEXTFLAGS_TEXT)
    return [line for block in raw["blocks"] if block["type"]==0 for line in block["lines"]]


def flat(line):
    return [char for span in line["spans"] for char in span["chars"]]


def shape(text):
    flags,_=classify(text)
    return next((k for k in ("reverse","fragmented","mixed","forward","badGlyphs") if k in flags),"other")


# Only homogeneous Hebrew lines with explicit physical evidence are eligible.
# Preserve digit groups. Leave foreign words, bidi controls, marks and rotated
# headers untouched. Never infer a line sequence, a missing glyph or a word.
PARTS = re.compile(r"[א-ת]+|[0-9]+(?:[.,/:\-][0-9]+)*|[ \t]+|.")
CORRUPTION = {"badGlyphs","encodingRisk","joined","repetitive","mixed"}


def _right_to_left(line,chars,text):
    if line.get("wmode")!=0 or len(chars)!=len(text):
        return None
    direction=line.get("dir",())
    if len(direction)!=2 or abs(direction[1])>.02 or abs(direction[0])<.98:
        return None
    words=HE.findall(text)
    if sum(map(len,words))<3:
        return None
    f,r,w,v=evidence(words)
    if f>r or w>v:
        return None
    groups=[]
    letters=[]
    for m in PARTS.finditer(text):
        word=m.group()
        hebrew=HE.fullmatch(word)
        if not hebrew and not word.isspace() and not word[0].isdigit():
            if unicodedata.category(word[0])[0] not in ('P','S'):
                return None
        glyphs=[]
        for char in chars[m.start():m.end()]:
            x0,y0,x1,y1=char["bbox"]
            if not all(map(math.isfinite,(x0,y0,x1,y1))) or x0>x1 or y0>=y1:
                return None
            center=(x0+x1)/2
            glyphs.append((center,y0,y1,char["c"]))
            if hebrew:
                if x0==x1 or (letters and center<=letters[-1][0]+.001):
                    return None
                letters.append(glyphs[-1])
        # Word boundaries are fixed by source spans. Punctuation and digit
        # groups stay intact: only an individual Hebrew run is ordered by x.
        if hebrew:
            word="".join(g[3] for g in sorted(glyphs,key=lambda g:-g[0]))
        groups.append((sum(g[0] for g in glyphs)/len(glyphs),word))
    if not letters or max(g[1] for g in letters)>=min(g[2] for g in letters):
        return None
    if any(b[0]-a[0]>4*max(a[2]-a[1],b[2]-b[1]) for a,b in zip(letters,letters[1:])):
        return None
    logical=sorted(groups,key=lambda g:-g[0])
    result="".join(g[1] for g in logical)
    if HE.findall(result)!=[s for _,s in logical if HE.fullmatch(s)]:
        return None
    return result


def project(lines,original,inhibited=None):
    """Pure, conservative projection. Returns None on ambiguous or mixed layout."""
    flags,before=classify(original)
    if flags & CORRUPTION or not flags & {"reverse","fragmented"}:
        return None
    rows=[flat(line) for line in lines]
    texts=["".join(ch["c"] for ch in chars) for chars in rows]
    if "\n".join(texts).rstrip("\n")!=original.rstrip("\n"):
        return None
    if "fragmented" in flags:
        if "reverse" in flags or not inhibited:
            return None
        # This mode suppresses only whitespace synthesized by MuPDF. Check
        # both the raw glyph flags and the alternative extraction independently.
        compact=["".join(ch["c"] for ch in row if not (
            ch["c"]==" " and ch.get("synthetic") is True)) for row in rows]
        if "\n".join(compact).rstrip("\n")!=inhibited.rstrip("\n"):
            return None
        repaired=inhibited
        if repaired.replace(" ","")!=original.replace(" ",""):
            return None
    else:
        # Reject mixed prose or chunks of two scripts within a page. The
        # occasional unsupported running header is left verbatim.
        if before[0]>max(1,before[1]*.04) or before[2]>max(1,before[3]*.04):
            return None
        changed=total=0
        fixed=[]
        for line,chars,text in zip(lines,rows,texts):
            count=sum(map(len,HE.findall(text)))
            total+=count
            row=_right_to_left(line,chars,text)
            if row is not None:
                changed+=count
            fixed.append(row if row is not None else text)
        if not total or changed<.88*total:
            return None
        repaired="\n".join(fixed).rstrip("\n")+original[len(original.rstrip("\n")):]
        if Counter(repaired)!=Counter(original):
            return None
    after,counts=classify(repaired)
    if "forward" not in after or after & (CORRUPTION|{"fragmented"}):
        return None
    if counts[0]<.85*before[1] or counts[2]<.85*before[3]:
        return None
    if counts[1]>max(1,.07*counts[0]) or counts[3]>max(1,.07*counts[2]):
        return None
    return repaired if repaired!=original else None


def candidate(fitz_page,original):
    """Return an evidence-backed derivative, never replace original in place."""
    try:
        import fitz
        flags,_=classify(original)
        if flags & CORRUPTION or not flags & {"reverse","fragmented"}:
            return None
        if fitz_page.get_text("text",sort=False)!=original:
            return None
        alt=None
        if "fragmented" in flags:
            alt=fitz_page.get_text("text",flags=fitz.TEXTFLAGS_TEXT|fitz.TEXT_INHIBIT_SPACES)
        return project(raw_lines(fitz_page),original,alt)
    except (ValueError,TypeError,KeyError,IndexError,RuntimeError,OverflowError):
        return None


def measure(page,original):
    import fitz
    results=Counter()
    result=shape(original)
    results["candidate"]+=candidate(page,original) is not None
    results["page"]=1
    by_y=page.get_text("text",sort=True)
    results["sorted_"+shape(by_y)]+=1
    flags=fitz.TEXTFLAGS_TEXT|fitz.TEXT_INHIBIT_SPACES
    results["inhibit_"+shape(page.get_text("text",flags=flags))]+=1
    lines=raw_lines(page)
    ordered=[]
    original_rows=[]
    for line in lines:
        chars=flat(line)
        text="".join(ch["c"] for ch in chars)
        original_rows.append(text)
        centers=[(ch['bbox'][0]+ch['bbox'][2])/2 for ch in chars if HE.fullmatch(ch["c"])]
        if len(centers)<4:
            ordered.append(text)
            continue
        results["heLines"]+=1
        dx=[b-a for a,b in zip(centers,centers[1:])]
        ltr=sum(d>.01 for d in dx)/len(dx)
        rtl=sum(d<-.01 for d in dx)/len(dx)
        direction="ltr" if ltr>.9 else "rtl" if rtl>.9 else "mixed"
        results[direction]+=1
        results["space"]+=text.count(" ")
        results["synthetic"]+=sum(ch.get('synthetic',False) for ch in chars)
        if re.search(r'[0-9A-Za-zа-яА-Я]',text): results["latinOrNum"]+=1
        if re.search(r'[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]',text):results["marks"]+=1
        sorted_chars=sorted(chars,key=lambda ch:-(ch['bbox'][0]+ch['bbox'][2]))
        ordered.append(''.join(ch['c'] for ch in sorted_chars))
    results["geometry_"+shape('\n'.join(ordered))]+=1
    results["rawSame"]+=('\n'.join(original_rows).strip()==original.strip())
    return result,results


def samples(db,limit,before):
    # Batched probes at multiple positions rather than exporting all content.
    seen=set()
    totals=Counter()
    targets={"reverse":limit-3,"fragmented":3}
    with contextlib.closing(sqlite3.connect(readonly(db),uri=True)) as con:
        con.execute("PRAGMA query_only=ON")
        docs=con.execute("""SELECT d.sha,d.count,f.path FROM docs d JOIN files f ON f.sha=d.sha
            WHERE d.format='pdf' AND d.active=1 AND f.active=1 AND f.status='ready'
              AND f.bytes<134217728 AND d.indexed<=? GROUP BY d.sha ORDER BY d.sha""",(before,)).fetchall()
        for offset in (0,1,2):
            for sha,n,file in docs:
                if sha in seen:
                    continue
                probes=sorted(set(min(n-1, (n*i)//12+offset) for i in range(1,12)))
                fetched=con.execute("""SELECT n,body FROM pages INDEXED BY pages_n WHERE active=1 AND needs_ocr=0
                    AND ocr=0 AND sha=? AND n IN ("""+",".join("?" for _ in probes)+")",
                    (sha,*probes)).fetchall()
                pages=[]
                for num,body in fetched:
                    kind=shape(body)
                    if totals[kind]<targets.get(kind,0):
                        pages.append((kind,num,body))
                    if len(pages)==3:
                        break
                if pages:
                    totals[pages[0][0]]+=1
                    seen.add(sha)
                    yield sha,Path(file),pages
                    if len(seen)>=limit:
                        return


def run(db,limit,before):
    import fitz
    fitz.TOOLS.mupdf_display_errors(False)
    fitz.TOOLS.mupdf_display_warnings(False)
    counts=Counter()
    report=defaultdict(Counter)
    start=time.monotonic()
    for sha,path,pages in samples(db,limit,before):
        try:
            if path.suffix.lower()!='.pdf' or path.stat().st_size>134217728:
                counts['skipped']+=1
                continue
            raw=path.read_bytes()
            if hashlib.sha256(raw).hexdigest()!=sha:
                counts['changed']+=1
                continue
            with fitz.open(stream=raw,filetype='pdf') as book:
                counts['documents']+=1
                counts[pages[0][0]]+=1
                for kind,n,body in pages:
                    page=book[n]
                    if page.get_text("text",sort=False)!=body:
                        counts["mismatch"]+=1
                        continue
                    source,metrics=measure(page,body)
                    report[source].update(metrics)
            time.sleep(.03)
        except Exception:
            counts['failed']+=1
    return dict(counts=dict(counts),results={k:dict(v) for k,v in report.items()},
                elapsed=round(time.monotonic()-start,1))


if __name__=='__main__':
    cli=argparse.ArgumentParser()
    cli.add_argument('--db',type=Path,required=True)
    cli.add_argument('--limit',type=int,default=15,choices=range(4,16))
    cli.add_argument('--before',type=float,default=time.time())
    args=cli.parse_args()
    try:
        if os.name=='nt':
            import ctypes
            k=ctypes.windll.kernel32
            k.SetPriorityClass(k.GetCurrentProcess(),0x4000)
        print(json.dumps(run(args.db,args.limit,args.before)))
    except Exception as e:
        print(json.dumps({'error':type(e).__name__}),file=sys.stderr)
        sys.exit(1)
