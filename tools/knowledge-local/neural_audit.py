"""Offline, read-only aggregate layout audit. Does not log any text or file names."""
from collections import Counter, defaultdict
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
import time
from neural import EXPECTED, STATUS, readonly, windows

# U+05BE MAQAF intentionally remains a boundary. NFC/NFKC is not applied to
# the original. These counts describe extraction order, not reading quality.
MARKS = re.compile('[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7'
                   '\u200b-\u200f\u202a-\u202e\u2066-\u2069]')
HE = re.compile('[א-ת]+')
FINALS = frozenset('ךםןףץ')
FUNCTION = set("""
אבל אחד אחת אנחנו אני אתה אנחנו עכשיו אפשר אשר בגלל אחרי לפני יותר מתוך
גם אין אם עם היה היתה הייתה היו להיות זאת אינה אינו הוא היא אנחנו אלה
כאן כמו לכם לפי ולא כמה מאד מאוד עוד מול משום עצמם כאשר בתוך בזמן צריך
של שלא שלו שלה שלהם ידי הזה הזאת אנשים ילדים אנחנו מקום מספר אתה אתם
כבר ירושלים דבר ישראל הארץ עולם בתוך נמצא לראות עבודה אפשרית עברית
ישראל מדינה המדינה ראשון הספר אנחנו החיים היהודים עיר העיר המילה השנים
שנים היתה שם תחת אלה אחרי כמעט בתוך אותם אותה אותו אותו בגלל בין דרך
אפשר אחד חלק לאחר חדשים במקום מהם יותר אין בתוך תהיה יהיה כמה בדיוק
מחוץ לפני לכן צריך עדיין אותם למה יודע גדול יודעת יותר תמיד דבר ביום
""".split())
# Palindromes and pairs that are themselves common tokens cannot vote.
FUNCTION -= {s for s in FUNCTION if s[::-1] in FUNCTION}
BACKWARDS = frozenset(s[::-1] for s in FUNCTION)
BAD = re.compile(r'[\ufffd\ue000-\uf8ff\x00-\x08\x0e-\x1f]')
GLYPH = re.compile(r'\(cid:\d+\)')
MOJI = re.compile('[×][\x80-¿\u2010-\u203a]|[ÐÑ][\x80-¿\u2010-\u203a]')
REPEAT = re.compile(r'([^\s\d])\1{11,}')


def evidence(tokens):
    """Forward final, reversed final, forward word, reversed word votes."""
    ff=rf=fw=rw=0
    for word in tokens:
        if len(word)<2:
            continue
        left,right = word[0] in FINALS,word[-1] in FINALS
        ff += right and not left
        rf += left and not right
        fw += word in FUNCTION
        rw += word in BACKWARDS
    return ff,rf,fw,rw


def strong(f,r,w,v):
    """Both independent cues must agree and dominate, never flip isolated words."""
    return f>=4 and f>=5*r and w>=3 and w>=4*v


def classify(body):
    """Flags are non-exclusive. A flagged page is a review candidate only."""
    flags=set()
    text=MARKS.sub('',body)
    if not text.strip():
        return {'blank'},(0,0,0,0)
    size=max(len(text),1)
    if len(BAD.findall(text))>=max(3,.025*size) or len(GLYPH.findall(text))>=3:
        flags.add('badGlyphs')
    if len(MOJI.findall(text))>=max(12,.15*size):
        flags.add('encodingRisk')
    if sum(len(m[0]) for m in REPEAT.finditer(text))>.35*size:
        flags.add('repetitive')
    if not any(c.isalpha() for c in text):
        flags.add('noLetters')
    words=HE.findall(text)
    if not words:
        return flags,(0,0,0,0)
    flags.add('hebrew')
    chars=sum(map(len,words))
    if len(words)>=20 and chars<1.4*len(words):
        flags.add('fragmented')
    if chars>=160 and sum(len(w) for w in words if len(w)>=48)>.45*chars:
        flags.add('joined')
    ff,rf,fw,rw=evidence(words)
    if strong(rf,ff,rw,fw):
        flags.add('reverse')
    elif strong(ff,rf,fw,rw):
        flags.add('forward')
    elif ff>=4 and rf>=4 and fw>=2 and rw>=2:
        flags.add('mixed')
    elif rf>=4 and rf>4*ff and rw>=fw:
        flags.add('reversePossible')
    else:
        flags.add('uncertain')
    return flags,(ff,rf,fw,rw)


def audit(source, model=None, until=None, step=181):
    started=time.monotonic()
    tokenizer=None
    if model:
        from tokenizers import Tokenizer
        file=model/'tokenizer.json'
        if hashlib.sha256(file.read_bytes()).hexdigest()!=EXPECTED['tokenizer.json']:
            raise ValueError('model')
        tokenizer=Tokenizer.from_file(str(file))
    initial={}
    with contextlib.suppress(OSError,ValueError):
        initial=json.loads((source.parent/STATUS).read_text('utf-8'))
    cursor=initial.get('pid',0)
    counts=Counter()
    confidence=Counter()
    per_doc=defaultdict(Counter)
    unusable={'badGlyphs','encodingRisk','repetitive','fragmented','joined'}
    with contextlib.closing(sqlite3.connect(readonly(source),uri=True,timeout=8)) as db:
        db.execute('PRAGMA query_only=ON')
        db.execute('PRAGMA cache_size=-4096')
        upper=until or db.execute('SELECT max(pid) FROM pages').fetchone()[0] or 0
        after=0
        while after<upper:
            rows=db.execute("""SELECT p.pid,p.sha,d.format,p.needs_ocr,p.ocr,p.body
               FROM pages p JOIN docs d ON p.sha=d.sha AND d.active=1
               WHERE p.active=1 AND p.pid>? AND p.pid<=? ORDER BY p.pid LIMIT 128""",
               (after,upper)).fetchall()
            if not rows:
                break
            for pid,sha,fmt,needs,ocr,body in rows:
                after=pid
                counts['active']+=1
                if needs:
                    counts['pendingOCR']+=1
                    continue
                flags,votes=classify(body)
                counts.update(flags)
                if 'blank' in flags:
                    continue
                counts['nonblank']+=1
                if 'badGlyphs' in flags:
                    hebrew=sum(map(len,HE.findall(MARKS.sub('',body))))
                    invalid=len(BAD.findall(body))
                    if hebrew>=80 and hebrew>=.75*(sum(c.isalpha() for c in body)+invalid):
                        counts['badButHebrewDominant']+=1
                        counts['badButForward']+='forward' in flags
                if flags&unusable:
                    counts['layerRisk']+=1
                if 'reverse' in flags or flags&unusable:
                    counts['review']+=1
                    counts['reviewPDF']+=fmt=='pdf'
                if 'hebrew' in flags:
                    per_doc[sha]['hebrew']+=1
                    per_doc[sha]['reverse']+='reverse' in flags
                    counts['hebrewPDF']+=fmt=='pdf'
                    counts['reversePDF']+=fmt=='pdf' and 'reverse' in flags
                    counts['reverseOCR']+=ocr and 'reverse' in flags
                    counts['hebrewOCR']+=bool(ocr)
                    confidence.update(dict(zip(('finalForward','finalReverse','wordForward','wordReverse'),votes)))
                if pid>cursor:
                    counts['backlog']+=1
                    if tokenizer and counts['backlog']%step==1%step:
                        offsets=tokenizer.encode(body,add_special_tokens=False).offsets
                        counts['samples']+=1
                        counts['sampleTokens']+=sum(j-i+2 for i,j,_,_ in windows(offsets))
            # Yield to the active indexer; no long-lived WAL read transaction.
            time.sleep(.005)
    counts['documentsWithHebrew']=len(per_doc)
    counts['documentsWithReverse']=sum(d['reverse']>0 for d in per_doc.values())
    counts['mostlyReverseDocuments']=sum(
        d['reverse']>=3 and d['reverse']>=.9*d['hebrew'] for d in per_doc.values())
    report=dict(upperPid=upper,cursor=cursor,counts=dict(counts),evidence=dict(confidence),
                seconds=round(time.monotonic()-started,2))
    if counts['samples'] and initial.get('tokensPerSecond'):
        mean=counts['sampleTokens']/counts['samples']
        report.update(meanBacklogTokens=round(mean,1),
            estimatedSecondsAtStart=round(mean*counts['backlog']/initial['tokensPerSecond']))
    return report


if __name__=='__main__':
    cli=argparse.ArgumentParser()
    cli.add_argument('--db',type=Path,required=True)
    cli.add_argument('--model',type=Path)
    cli.add_argument('--until',type=int)
    cli.add_argument('--step',type=int,default=181)
    args=cli.parse_args()
    try:
        if os.name=='nt':
            import ctypes
            k=ctypes.windll.kernel32
            k.SetPriorityClass(k.GetCurrentProcess(),0x4000)
        print(json.dumps(audit(args.db,args.model,args.until,max(1,args.step))))
    except Exception as e:
        print(json.dumps({'error':type(e).__name__}),file=sys.stderr)
        sys.exit(1)
