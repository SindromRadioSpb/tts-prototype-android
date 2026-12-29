"""Choose an OCR revision without modifying either provider's evidence.

The only mutable target is the separate local Knowledge catalogue. A new
accepted rendering always has a fresh PID. Old text is retained for quotation
hashes. No user selections, lesson records or neural sidecar are modified.
"""
import argparse
import contextlib
from bisect import bisect_left
from collections import Counter
from contextlib import closing, contextmanager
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

from catalog_db import append_page, atom, connect, projection
from neural_audit import BAD, HE, classify

RIVOK = "ocr-rivok-2.2.sqlite"
FAST = "ocr.sqlite"
SCHEMA = """
CREATE TABLE IF NOT EXISTS ocr_revision_decisions(
 source_pid INTEGER PRIMARY KEY, sha TEXT NOT NULL, n INTEGER NOT NULL,
 anchor TEXT, previous_pid INTEGER, selected_pid INTEGER, promoted_pid INTEGER,
 previous_hash TEXT, result_hash TEXT NOT NULL, selected_hash TEXT,
 result_status TEXT NOT NULL, winner TEXT NOT NULL, status TEXT NOT NULL,
 rationale TEXT NOT NULL, metrics TEXT NOT NULL, removed_posting INTEGER NOT NULL DEFAULT 0,
 at REAL NOT NULL, rolled_back REAL
)"""
HEBREW = re.compile("[א-ת]")
RUS = re.compile("[а-яёА-ЯЁ]")
EN = re.compile("[a-zA-Z]")
NUMBERS = re.compile(r"\d+(?:[./,:-]\d+)*")
VOCAL = re.compile(r"[\u05b0-\u05bc\u05c1\u05c2\u05c7]")
MARKED = re.compile(r"[א-ת][א-ת\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]*")
BREAKS = re.compile(r"\S(?:\t| {3,}|\s*\|\s*)\S")
MIXED = re.compile(r"[a-zA-Zа-яёА-ЯЁ][א-ת]|[א-ת][a-zA-Zа-яёА-ЯЁ]")
FORBIDDEN = re.compile(r"[\u202a-\u202e\u2066-\u2069]")


def sha_text(body):
    return hashlib.sha256(body.encode("utf-8")).hexdigest()


def metrics(body):
    flags,(ff,rf,fw,rw)=classify(body)
    normalized=projection(body)
    words=HE.findall(normalized)
    letters=sum(map(len,words))
    lines=body.splitlines()
    vowels=len(VOCAL.findall(body))
    valid=sum(len(VOCAL.findall(t)) for t in MARKED.findall(body))
    return dict(he=letters,words=len(words),vowels=vowels,orphans=vowels-valid,
        en=len(EN.findall(body)),ru=len(RUS.findall(body)),mixed=len(MIXED.findall(body)),
        digits=len(NUMBERS.findall(body)),letters=sum(c.isalpha() for c in body),
        lines=sum(bool(l.strip()) for l in lines),columns=sum(bool(BREAKS.search(l)) for l in lines),
        finalRight=ff,finalWrong=rf,wordsKnown=fw,wordsReversed=rw,
        invalid=len(BAD.findall(body)),flags=sorted(flags))


def _sequence(body):
    return [w for w in HE.findall(projection(body)) if len(w)>=3]


def _correspondence(old,new):
    """Page evidence and column order via shared distinctive word landmarks."""
    a,b=_sequence(old),_sequence(new)
    aa,bb=Counter(a),Counter(b)
    retained=sum((aa & bb).values())/max(1,len(a))
    pos={word:i for i,word in enumerate(a) if aa[word]==bb[word]==1}
    tails=[]
    for word in b:
        if word not in pos:
            continue
        where=bisect_left(tails,pos[word])
        if where==len(tails):
            tails.append(pos[word])
        else:
            tails[where]=pos[word]
    return len(a),retained,len(pos),len(tails)/max(1,len(pos))


def choose(previous,body):
    """Return accept, reason code, aggregate evidence. Confidence is not a vote."""
    new=metrics(body)
    old=metrics(previous)
    evidence={"new":new,"old":old}
    def verdict(reason,accepted=False):
        return accepted,reason,evidence
    if not body.strip() or new["letters"]<8 or new["he"]<6 or new["words"]<2:
        return verdict("insufficient-hebrew")
    if new["he"]<.25*new["letters"] or new["ru"]>max(2,.04*new["he"]):
        return verdict("language-risk")
    if new["invalid"] or FORBIDDEN.search(body) or new["orphans"]>max(1,.04*new["vowels"]):
        return verdict("unsafe-glyphs")
    if {"encodingRisk","badGlyphs","joined","fragmented","repetitive"} & set(new["flags"]):
        return verdict("unusable-text")
    if ({"reverse","reversePossible","mixed"} & set(new["flags"]) or
        new["finalWrong"]>max(1,.20*new["finalRight"]) or
        new["wordsReversed"]>max(2,.25*new["wordsKnown"])):
        return verdict("rtl-risk")
    if new["mixed"]>max(1,.02*new["words"]):
        return verdict("mixed-words")
    if not previous.strip():
        return verdict("first-usable",True)
    if body==previous:
        return verdict("identical")
    # No image/column coordinates are present here. Preserve substantive
    # conflicting numbers, vowels, other languages and reading order for review.
    if old["digits"] and NUMBERS.findall(previous)!=NUMBERS.findall(body):
        return verdict("numeric-conflict")
    if old["vowels"]>=2 and new["vowels"]<.85*old["vowels"]:
        return verdict("vowel-loss")
    if old["vowels"] and projection(body)==projection(previous):
        if unicodedata.normalize("NFC",body)!=unicodedata.normalize("NFC",previous):
            return verdict("vowel-conflict")
    if old["columns"]>=2 and new["columns"]<old["columns"]*.7:
        return verdict("column-loss")
    if old["lines"]>=8 and new["lines"]<.55*old["lines"]:
        return verdict("line-loss")
    if old["ru"]>=20 and old["ru"]>.12*old["letters"] and new["ru"]<.75*old["ru"]:
        return verdict("cyrillic-loss")
    if old["en"]>=25 and old["en"]>.15*old["letters"] and new["en"]<.65*old["en"]:
        return verdict("english-loss")
    if old["he"]>=12 and new["he"]<.82*old["he"]:
        return verdict("hebrew-loss")
    if old["he"]>=100 and new["he"]>1.65*old["he"] and not old["invalid"]:
        return verdict("length-conflict")
    if new["mixed"]>old["mixed"] or new["finalWrong"]>old["finalWrong"]+1:
        return verdict("increased-noise")
    if old["wordsKnown"]>=5 and new["wordsKnown"]<.65*old["wordsKnown"]:
        return verdict("word-loss")
    count,coverage,landmarks,order=_correspondence(previous,body)
    evidence.update(overlap=round(coverage,3),landmarks=landmarks,order=round(order,3))
    if landmarks>=6 and order<.85:
        return verdict("order-conflict")
    if count>=8 and coverage<.42 and not ({"reverse","fragmented","badGlyphs"} & set(old["flags"])):
        return verdict("different-content")
    if old["mixed"]>new["mixed"] or old["invalid"]>new["invalid"] or old["ru"]>new["ru"]:
        return verdict("less-contamination",True)
    return verdict("rivok-comparable",True)


def _side(path):
    connection=sqlite3.connect(path.resolve().as_uri()+"?mode=ro",uri=True,timeout=8)
    connection.row_factory=sqlite3.Row
    connection.execute("PRAGMA query_only=ON")
    return connection


@contextmanager
def _write(db):
    # Hold the writer for one source page only. Recheck the live owner under
    # this transaction; never switch away from a row on a stale assumption.
    db.execute("BEGIN IMMEDIATE")
    try:
        yield
        db.commit()
    except BaseException:
        db.rollback()
        raise


def _page(db,pid):
    return db.execute("SELECT * FROM pages WHERE pid=?",(pid,)).fetchone()


def _same_location(a,b):
    return all(a[k]==b[k] for k in ("sha","n","anchor","printed","chapter"))


def _remove_posting(db,page):
    # FTS5 contentless deletion requires the exact old projection. Call only
    # for immutable OCR rows whose body hash is known, never unindexed scans.
    if not page["ocr"] or page["needs_ocr"] or not page["body"].strip():
        return False
    if not db.execute("SELECT 1 FROM terms WHERE rowid=?",(page["pid"],)).fetchone():
        return False
    db.execute("INSERT INTO terms(terms,rowid,projection) VALUES('delete',?,?)",
               (page["pid"],projection(page["body"])))
    return True


def _apply(db,result,check,fast):
    pid,sha,n=result["pid"],result["sha"],result["n"]
    source=_page(db,pid)
    previous=None
    evidence={}
    body=result["body"]
    digest=sha_text(body)
    def record(state,reason,selected=None,removed=False):
        chosen=selected if selected is not None else previous
        winner=("rivok-2.2" if selected is not None else
                "fast" if chosen is not None and chosen["ocr"]==1 else
                "source" if chosen is not None else "none")
        db.execute("""INSERT INTO ocr_revision_decisions(
         source_pid,sha,n,anchor,previous_pid,selected_pid,promoted_pid,previous_hash,result_hash,
         selected_hash,result_status,winner,status,rationale,metrics,removed_posting,at)
         VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",(
         pid,sha,n,source["anchor"] if source else None,
         previous["pid"] if previous else None,chosen["pid"] if chosen else None,
         selected["pid"] if selected else None,sha_text(previous["body"]) if previous else None,
         digest,sha_text(chosen["body"]) if chosen else None,result["status"],winner,state,reason,
         json.dumps(evidence,separators=(",",":")),int(removed),time.time()))
        return state

    if not source or source["sha"]!=sha or source["n"]!=n or not source["needs_ocr"] or source["ocr"]:
        return record("conflict","source-identity")
    doc=db.execute("SELECT active,format FROM docs WHERE sha=?",(sha,)).fetchone()
    if not doc or not doc["active"]:
        return record("inactive","disconnected")
    if not ((doc["format"]=="pdf" and source["anchor"]==f"pdf:{n+1}") or
            (doc["format"]=="docx" and re.fullmatch(r"docx:[1-9]\d*(?::[1-9]\d*)?",source["anchor"]))):
        return record("conflict","locator")
    mapping=db.execute("SELECT * FROM ocr_import WHERE pid=?",(pid,)).fetchone()
    if source["active"]:
        if mapping:
            return record("conflict","stale-map")
        if fast and fast["status"]=="ok":
            # An old profile may have an accepted Fast sidecar result which
            # has not yet been linked into the primary page table. Do not
            # guess that the unlinked result is safe to supersede.
            return record("conflict","fast-link-missing")
        previous=source
    else:
        if not mapping or mapping["status"]!="ok":
            return record("conflict","unmapped")
        active=_page(db,mapping["replacement"])
        if not active or not active["active"] or active["ocr"]!=1 or active["needs_ocr"] or not _same_location(active,source):
            return record("conflict","not-fast")
        if (not fast or fast["status"]!="ok" or fast["sha"]!=sha or fast["n"]!=n
                or fast["body"]!=active["body"]):
            return record("conflict","fast-evidence")
        previous=active
    if check is not None:
        if check["anchor"]!=source["anchor"] or check["current_pid"] not in (pid,previous["pid"]):
            return record("conflict","ocr-locator")
        if check["flags"] not in (None,"","[]"):
            return record("rejected","ocr-flags")
    if result["status"]!="ok":
        return record("rejected","ocr-status")
    quality=result["quality"]
    if not isinstance(quality,(float,int)) or not math.isfinite(quality) or not 0<=quality<=100 or len(body)>524288:
        return record("rejected","invalid-result")
    accepted,reason,evidence=choose(previous["body"],body)
    if not accepted:
        # Same text as an unindexed source can still become newly usable.
        if reason=="identical" and previous["needs_ocr"]:
            reason="validated-source"
        else:
            return record("kept" if previous["ocr"] else "rejected",reason)
    removed=_remove_posting(db,previous)
    if db.execute("UPDATE pages SET active=0 WHERE pid=? AND active=1",(previous["pid"],)).rowcount!=1:
        raise RuntimeError("stale-active")
    fresh=append_page(db,sha,n,source["anchor"],source["printed"],body,0,
                      source["chapter"],2,quality,source["body"])
    if mapping is None:
        db.execute("INSERT INTO ocr_import VALUES(?,'rivok-2.2',?)",(pid,fresh))
    return record("promoted",reason,_page(db,fresh),removed)


def _tables(conn):
    return {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}


def promote(db,folder,limit=120):
    """Consume one bounded batch and return counts. Never auto-replay a rollback."""
    folder=Path(folder)
    rivok=folder/RIVOK
    if not rivok.is_file():
        return {"checked":0,"remaining":0,"waiting":1}
    if db.in_transaction:
        raise RuntimeError("active-transaction")
    counts=Counter()
    db.execute(SCHEMA)
    with closing(_side(rivok)) as reader, contextlib.ExitStack() as stack:
        tables=_tables(reader)
        if "results" not in tables:
            return {"checked":0,"remaining":0,"waiting":1}
        if "revision" in tables:
            row=reader.execute("SELECT sha256 FROM revision WHERE id=1").fetchone()
            if not row or row[0]!="48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e":
                raise ValueError("model-mismatch")
        fast_path=folder/FAST
        fast_db=stack.enter_context(closing(_side(fast_path))) if fast_path.is_file() else None
        if fast_db and "results" not in _tables(fast_db):
            return {"checked":0,"remaining":0,"waiting":1}
        prior={r[0]:(r[1],r[2]) for r in db.execute(
           "SELECT source_pid,status,result_status FROM ocr_revision_decisions")}
        retry={r[0] for r in db.execute("""SELECT source_pid FROM ocr_revision_decisions x
          JOIN docs d ON d.sha=x.sha WHERE x.status='inactive' AND d.active=1""")}
        todo=[]
        # Successful results are immutable. The OCR worker retries only
        # transient failures, which can transition from rejected to 'ok'.
        for pid,status in reader.execute("SELECT pid,status FROM results ORDER BY pid"):
            known=prior.get(pid)
            if not known or pid in retry or (known[0]=="rejected" and known[1]!="ok" and status=="ok"):
                todo.append(pid)
        counts["remaining"]=len(todo)
        for pid in todo[:max(1,min(500,limit))]:
            if (folder/"paused").exists() or (folder/"stop-revisions").exists():
                break
            # Read checks/result in one sidecar snapshot.
            reader.execute("BEGIN")
            try:
                result=reader.execute("SELECT * FROM results WHERE pid=?",(pid,)).fetchone()
                check=(reader.execute("SELECT * FROM checks WHERE pid=?",(pid,)).fetchone()
                       if "checks" in tables else None)
            finally:
                reader.rollback()
            if not result or ("checks" in tables and not check):
                continue
            fast=(fast_db.execute("SELECT * FROM results WHERE pid=?",(pid,)).fetchone()
                  if fast_db is not None else None)
            with _write(db):
                current=db.execute("SELECT status,result_status FROM ocr_revision_decisions WHERE source_pid=?",(pid,)).fetchone()
                if current is not None:
                    if tuple(current)!=prior.get(pid) or current[0] not in ("inactive","rejected"):
                        continue
                    db.execute("DELETE FROM ocr_revision_decisions WHERE source_pid=?",(pid,))
                outcome=_apply(db,result,check,fast)
            counts[outcome]+=1
            counts["remaining"]-=1
    return dict(counts,checked=len(todo)-counts["remaining"])


def rollback(db,source_pid=None,limit=120):
    """Explicitly revert active promotions. Keep both page revisions and evidence."""
    db.execute(SCHEMA)
    counts=Counter()
    pids=db.execute("""SELECT source_pid FROM ocr_revision_decisions
        WHERE status='promoted' AND (? IS NULL OR source_pid=?)
        ORDER BY at DESC LIMIT ?""",(source_pid,source_pid,limit)).fetchall()
    for (pid,) in pids:
        with _write(db):
            row=db.execute("SELECT * FROM ocr_revision_decisions WHERE source_pid=? AND status='promoted'",(pid,)).fetchone()
            if row is None:
                continue
            old=_page(db,row["previous_pid"])
            promoted=_page(db,row["promoted_pid"])
            mapping=db.execute("SELECT * FROM ocr_import WHERE pid=?",(pid,)).fetchone()
            direct=pid==row["previous_pid"]
            if (not old or old["active"] or not promoted or not promoted["active"]
                or promoted["ocr"]!=2 or not _same_location(old,promoted)
                or promoted["sha"]!=row["sha"] or promoted["anchor"]!=row["anchor"] or promoted["n"]!=row["n"]
                or sha_text(promoted["body"])!=row["result_hash"]
                or sha_text(old["body"])!=row["previous_hash"]
                or not mapping or mapping["status"]!=("rivok-2.2" if direct else "ok")
                or mapping["replacement"]!=(promoted["pid"] if direct else old["pid"])):
                counts["conflict"]+=1
                continue
            _remove_posting(db,promoted)
            db.execute("UPDATE pages SET active=0 WHERE pid=?",(promoted["pid"],))
            db.execute("UPDATE pages SET active=1 WHERE pid=?",(old["pid"],))
            if row["removed_posting"]:
                db.execute("INSERT INTO terms(rowid,projection) VALUES(?,?)",(old["pid"],projection(old["body"])))
            if direct:
                db.execute("UPDATE ocr_import SET status='rolled-back',replacement=? WHERE pid=?",(pid,pid))
            db.execute("""UPDATE ocr_revision_decisions SET selected_pid=previous_pid,selected_hash=previous_hash,
                winner=?, status='rolled-back',rolled_back=? WHERE source_pid=?""",
                ("source" if direct else "fast",time.time(),pid))
            counts["rolledBack"]+=1
    return dict(counts,checked=len(pids))


@contextmanager
def _lease(folder):
    with (folder/"revisions.lock").open("a+b") as f:
        if os.name=="nt":
            import msvcrt
            f.seek(0)
            msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(f,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield


def _drained(folder):
    try:
        status=json.loads((folder/"ocr-rivok-state.json").read_bytes())
        stamp=folder/"text-complete"
        return (status.get("state")=="complete" and
                (stamp.exists() and status.get("at",0)>=stamp.stat().st_mtime))
    except (ValueError,OSError):
        return False


def _report(db,folder,state,remaining=0):
    statuses={}
    if "ocr_revision_decisions" in _tables(db):
        statuses=dict(db.execute("SELECT status,count(*) FROM ocr_revision_decisions GROUP BY status"))
    info=dict(state=state,at=time.time(),processed=sum(statuses.values()),counts=statuses,remaining=remaining)
    atom(folder/"revisions-status.json",info)
    return info


def work(db,folder,follow=False):
    retries=0
    while True:
        try:
            if (folder/"stop-revisions").exists():
                return _report(db,folder,"stopped")
            if (folder/"paused").exists():
                info=_report(db,folder,"paused")
            else:
                # The completion marker must predate the sidecar read, else
                # a final producer commit can slip through between observations.
                drained=_drained(folder)
                summary=promote(db,folder)
                remaining=summary["remaining"]
                if not remaining and drained and not summary.get("waiting"):
                    return _report(db,folder,"complete")
                state="running" if remaining else "waiting"
                info=_report(db,folder,state,remaining)
                if remaining and summary["checked"]:
                    continue
            retries=0
            if not follow:
                return info
            time.sleep(6)
        except (PermissionError,sqlite3.OperationalError):
            if retries>=7:
                raise
            time.sleep(min(5,.1*2**retries))
            retries+=1


def main():
    parser=argparse.ArgumentParser()
    parser.add_argument("--data",type=Path,required=True)
    mode=parser.add_mutually_exclusive_group()
    mode.add_argument("--follow",action="store_true")
    mode.add_argument("--rollback-pid",type=int)
    args=parser.parse_args()
    folder=args.data.resolve(strict=True)
    if not (folder/"index.sqlite").is_file():
        raise ValueError("missing-source")
    with _lease(folder),closing(connect(folder)) as db:
        if args.rollback_pid is not None:
            return rollback(db,args.rollback_pid)
        return work(db,folder,args.follow)


if __name__=="__main__":
    try:
        print(json.dumps(main()))
    except Exception as exc:
        print(json.dumps({"error":type(exc).__name__}),file=sys.stderr)
        sys.exit(1)
