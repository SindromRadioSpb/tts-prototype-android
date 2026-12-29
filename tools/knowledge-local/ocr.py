"""Local, resumable OCR for a SHA-verified Knowledge Library catalog.

Render in one process (MuPDF is not thread safe), use bounded asynchronous
Tesseract.js workers, commit each page individually to a separate WAL. Only
the coordinator may promote accepted pages to the active search index.
"""
from __future__ import annotations

import argparse
import asyncio
import csv
import hashlib
import json
import shutil
import math
import os
from pathlib import Path
import re
import sqlite3
import struct
import subprocess
import sys
import time

import fitz

fitz.TOOLS.mupdf_display_errors(False)
fitz.TOOLS.mupdf_display_warnings(False)
ENGINE = Path(__file__).with_name("ocr-engine.cjs")
MAX_PIXELS = 6_000_000
MIN_QUALITY = 65
CODES = re.compile(r"heb_rivok|(?:heb|eng|rus)(?:\+(?:heb|eng|rus)){0,2}")
RIVOK = "heb_rivok"
RIVOK_SHA = "48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e"


class Engine:
    def __init__(self, models, languages, mode="auto"):
        self.models, self.languages, self.mode = models, languages, mode
        self.process = None

    async def start(self):
        if not CODES.fullmatch(self.languages):
            raise ValueError("models")
        self.process = await asyncio.create_subprocess_exec(
            "node", str(ENGINE), str(self.models), self.languages, self.mode,
            stdin=asyncio.subprocess.PIPE, stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL, limit=4 * 1024 * 1024,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0) | getattr(subprocess, "BELOW_NORMAL_PRIORITY_CLASS", 0),
        )
        if not json.loads(await asyncio.wait_for(self.process.stdout.readline(), 45)).get("ready"):
            raise RuntimeError("models")

    async def close(self):
        p, self.process = self.process, None
        if p is None:
            return
        p.stdin.close()
        try:
            await asyncio.wait_for(p.wait(), 3)
        except TimeoutError:
            p.kill()
            await p.wait()

    async def read(self, pixels):
        if self.process is None:
            await self.start()
        self.process.stdin.write(struct.pack(">I", len(pixels)) + pixels)
        await asyncio.wait_for(self.process.stdin.drain(), 15)
        response = json.loads(await asyncio.wait_for(self.process.stdout.readline(), 240))
        text = response["body"]
        quality = float(response["quality"] or 0)
        if not isinstance(text, str) or len(text) > 512 * 1024 or not 0 <= quality <= 100:
            raise ValueError("engine-output")
        return text, quality


def inspect_text(text, quality):
    """Independent warning signals, never silently reverse Hebrew or alter the evidence."""
    compact = "".join(c for c in text if not c.isspace() and c not in "\u200e\u200f")
    letters = sum(c.isalpha() for c in compact)
    hebrew = sum("א" <= c <= "ת" for c in compact)
    bare = re.sub(r"[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]", "", text)
    tokens = re.findall("[א-ת]+",bare)
    words = len(text.split())
    # Medial final forms often expose visual-order OCR. A single unusual
    # spelling is insufficient evidence. Do not confuse bidi marks with
    # overrides or malformed directional isolates.
    violations = sum(bool(re.search("[ךםןףץ][א-ת]",token)) for token in tokens)
    overrides = len(re.findall(r"[\u202d\u202e]",text))
    flags = []
    if not compact:
        flags.append("empty")
    elif letters < 8 or words < 2:
        flags.append("too-short")
    elif letters < len(compact) * 0.5 or "\ufffd" in text:
        flags.append("sparse")
    if re.search(r"[\x00-\x08\x0b\x0e-\x1f\x7f\ue000-\uf8ff]",text):
        flags.append("bad-controls")
    if re.search(r"([^\s])\1{9,}",text) or (len(tokens) >= 12 and len(set(tokens)) < 3):
        flags.append("repetition")
    if overrides or (violations >= 3 and violations >= 0.2 * len(tokens)):
        flags.append("rtl-suspect")
    if compact and not hebrew:
        flags.append("no-hebrew")
    if quality < MIN_QUALITY:
        flags.append("low-confidence")
    return (letters,hebrew,words,len(tokens),violations+overrides,flags)


def model_check(directory, languages):
    if not directory or not CODES.fullmatch(languages or ""):
        raise ValueError("model")
    if languages == RIVOK:
        path = directory / "heb_rivok.traineddata"
        if path.stat().st_size != 5679029 or hashlib.sha256(path.read_bytes()).hexdigest() != RIVOK_SHA:
            raise ValueError("rivok-integrity")


def grade(text, quality):
    # Tesseract's page-level estimate is not an accuracy measurement.
    clean = "".join(c for c in text if not c.isspace())
    letters = sum(c.isalpha() for c in clean)
    if not clean:
        return "empty"
    if letters < 8 or len(text.split()) < 2:
        return "too-short"
    if letters < len(clean) * 0.5 or "\ufffd" in text:
        return "sparse"
    if quality < MIN_QUALITY:
        return "low-confidence"
    return "ok"


def raster(doc, n, dpi=200):
    page = doc.load_page(n)
    width, height = page.rect.width, page.rect.height
    if not (0 < width < 1e6 and 0 < height < 1e6):
        raise ValueError("bounds")
    scale = min(dpi / 72, 4096 / max(width, height), math.sqrt(MAX_PIXELS / (width * height)))
    # Require a fresh full-resolution raster even for a previous blank.
    display = page.get_displaylist(annots=0)
    pix = display.get_pixmap(matrix=fitz.Matrix(scale, scale), colorspace=fitz.csGRAY, alpha=False)
    return gray_pgm(pix)


def gray_pgm(pix):
    # Pixmap.is_unicolor traverses every pixel in Python in some PyMuPDF
    # builds. Count the very same full-resolution grayscale bytes in C.
    if pix.n != 1 or pix.stride != pix.width:
        raise ValueError("grayscale")
    raw = pix.samples
    if not raw or raw.count(raw[0]) == len(raw):
        return None
    return b"P5\n%d %d\n255\n" % (pix.width,pix.height) + raw


def print_stats(**status):
    print(json.dumps(status, ensure_ascii=True), flush=True)


def controls(folder, rivok=False):
    if (folder / ("stop-rivok" if rivok else "stop-ocr")).exists():
        return "stopped"
    if (folder / "paused").exists():
        return "paused"
    return None


def ensure_lease(folder, rivok=False):
    # OS-held exclusive lease, automatically released on an unclean exit.
    lease = (folder / ("ocr-rivok.lock" if rivok else "ocr.lock")).open("a+b")
    if os.name == "nt":
        import msvcrt
        if not lease.tell():
            lease.write(b"\0")
            lease.flush()
        lease.seek(0)
        msvcrt.locking(lease.fileno(), msvcrt.LK_NBLCK, 1)
    else:
        import fcntl
        fcntl.flock(lease.fileno(),fcntl.LOCK_EX | fcntl.LOCK_NB)
    return lease


def approved(folder, catalog, root=None):
    import io
    state = json.loads((folder / "catalog-state.json").read_text("utf-8"))
    digest = state["hash"]
    if not re.fullmatch("[a-f0-9]{64}",digest):
        raise ValueError("manifest")
    data = (folder / ("catalog-" + digest + ".csv")).read_bytes()
    if hashlib.sha256(data).hexdigest() != digest:
        raise ValueError("snapshot")
    root = root or catalog.parent
    good = set()
    for row in csv.DictReader(io.StringIO(data.decode("utf-8-sig")),delimiter=";"):
        if row["status"] != "saved":
            continue
        rel = Path(row["local"])
        if rel.suffix.lower() not in (".pdf",".docx") or rel.anchor or ".." in rel.parts or any(":" in s for s in rel.parts[:-1]):
            continue
        good.add((str(root / rel),row["sha256"].lower()))
    if not good:
        raise ValueError("empty-manifest")
    return digest, good


def connect(folder, retry=False, rivok=False):
    filename = "ocr-rivok-2.2.sqlite" if rivok else "ocr.sqlite"
    result = sqlite3.connect((folder/filename).as_uri(),uri=True,timeout=30)
    result.row_factory = sqlite3.Row
    if result.execute("PRAGMA user_version").fetchone()[0] not in (0,1):
        raise RuntimeError("schema")
    result.execute("PRAGMA journal_mode=WAL")
    result.executescript("""
        CREATE TABLE IF NOT EXISTS results(
          pid INTEGER PRIMARY KEY, sha TEXT NOT NULL, n INTEGER NOT NULL,
          body TEXT NOT NULL, quality REAL NOT NULL, status TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS timing(
          pid INTEGER PRIMARY KEY, kind TEXT NOT NULL, duration REAL NOT NULL);
        CREATE TEMP TABLE retry(pid INTEGER PRIMARY KEY);
        PRAGMA user_version=1;
    """)
    result.execute("CREATE TEMP TABLE previous(pid INTEGER PRIMARY KEY)")
    if rivok:
        result.executescript("""
            CREATE TABLE IF NOT EXISTS checks(
                pid INTEGER PRIMARY KEY,current_pid INTEGER NOT NULL,anchor TEXT NOT NULL,
                letters INTEGER,hebrew INTEGER,words INTEGER,hebrew_words INTEGER,
                rtl_violations INTEGER,flags TEXT NOT NULL);
            CREATE TABLE IF NOT EXISTS revision(id INTEGER PRIMARY KEY,model TEXT NOT NULL,sha256 TEXT NOT NULL);
        """)
        with result:
            result.execute("INSERT OR IGNORE INTO revision VALUES(1,'heb_rivok-2.2-full-int8',?)",(RIVOK_SHA,))
        if result.execute("SELECT sha256 FROM revision WHERE id=1").fetchone()[0] != RIVOK_SHA:
            raise RuntimeError("rivok-integrity")
        previous = folder/"ocr.sqlite"
        # Read only prior IDs for scheduling, never reuse an older text, blank
        # decision or score. The previous revision can be entirely absent.
        if previous.exists():
            old = sqlite3.connect(previous.as_uri()+"?mode=ro",uri=True)
            try:
                with result:
                    result.executemany("INSERT INTO temp.previous VALUES(?)",old.execute("SELECT pid FROM results"))
            finally:
                old.close()
    if retry:
        result.execute("""INSERT INTO temp.retry SELECT pid FROM results WHERE status IN
                          ('source-unavailable','sha-mismatch','render-error','ocr-error','path-rejected')""")
        result.commit()
    path = (folder / "index.sqlite").as_uri() + "?mode=ro"
    result.execute("ATTACH DATABASE ? AS src",(path,))
    return result


def next_batch(db, limit, rivok=False):
    # Snapshot only scalar IDs. Never block the index writer while doing OCR.
    return db.execute("""
        WITH workload AS (
          SELECT sha,count(*) AS flagged FROM src.pages
          WHERE needs_ocr=1 AND ocr=0 GROUP BY sha
        )
        SELECT p.pid,p.sha,p.n,p.anchor,d.format,current.pid AS current_pid
        FROM src.pages p
        JOIN workload w ON w.sha=p.sha
        JOIN src.docs d ON d.sha=p.sha
        JOIN src.pages current ON current.sha=p.sha AND current.n=p.n AND current.anchor=p.anchor AND current.active=1
        WHERE p.needs_ocr=1 AND p.ocr=0
          AND (p.active=1 OR (? AND p.pid IN (SELECT pid FROM src.ocr_import)))
          AND d.format IN ('pdf','docx') AND d.active=1
          AND EXISTS (SELECT 1 FROM src.files f WHERE f.sha=p.sha AND f.active=1 AND f.status='ready')
          AND (NOT EXISTS (SELECT 1 FROM results r WHERE r.pid=p.pid)
               OR EXISTS (SELECT 1 FROM temp.retry r WHERE r.pid=p.pid))
        ORDER BY CASE WHEN d.format='docx' THEN -2 WHEN EXISTS (SELECT 1 FROM previous v WHERE v.pid=p.pid) THEN -1 WHEN w.flagged<5 THEN 0 WHEN w.flagged<50 THEN 1 ELSE 2 END, p.pid LIMIT ?
        """,(int(rivok),limit)).fetchall()


async def verified_document(db,root,allow,sha,fmt):
    from catalog_db import confirmed
    candidates = db.execute(
        "SELECT path FROM src.files WHERE active=1 AND status='ready' AND sha=?", (sha,)
    ).fetchall()
    status = "path-rejected"
    for (path,) in candidates:
        if (path,sha) not in allow or Path(path).suffix.lower() != "." + fmt:
            continue
        try:
            data,_ = await asyncio.to_thread(confirmed,root,path,sha)
            if fmt == "docx":
                from docx_scans import ImageDocument
                return ImageDocument(data), None
            return fitz.open(stream=data,filetype="pdf"), None
        except OSError:
            status = "source-unavailable"
        except ValueError as error:
            status = "sha-mismatch" if str(error) == "sha-mismatch" else "path-rejected"
        except Exception:
            status = "invalid-document"
    return None, status


async def recognize(engine,pixels):
    if not pixels:
        return "",0,"blank"
    try:
        text,quality = await engine.read(pixels)
        return text,quality,grade(text,quality)
    except Exception:
        await engine.close()
        return "",0,"ocr-error"


async def work(args, folder, catalog, db):
    from catalog_db import atom
    rivok = args.languages == RIVOK
    progress_file = folder / ("ocr-rivok-state.json" if rivok else "ocr-state.json")
    engines = [Engine(args.models,args.languages) for _ in range(args.workers)]
    processed = accepted = replaced = 0
    started = time.time()
    categories = {}
    open_seconds = 0
    opened = 0
    prior = db.execute("SELECT count(*),count(*) FILTER (WHERE status='ok') FROM results").fetchone()
    def report(state):
        value = dict(state=state, processed=processed, accepted=accepted, started=started, at=time.time(),
                     languages=args.languages, workers=args.workers, min_quality=MIN_QUALITY, pid=os.getpid(),
                     verified_seconds=round(open_seconds,3), opened=opened,
                     prior_processed=prior[0]-replaced, prior_accepted=prior[1], categories=categories)
        try:
            atom(progress_file,value)
        except PermissionError:
            # The shared writer already retries atomic replaces. A Windows viewer
            # can still hold a non-delete-shared progress file. The database is
            # authoritative. Completion also gates the downstream queue, so
            # allow a second attempt for that transition.
            if state == "complete":
                time.sleep(1)
                atom(progress_file,value)
        return value

    manifest,allow = approved(folder,catalog,args.root)
    document = None
    try:
        if controls(folder,rivok) != "stopped":
            try:
                await asyncio.gather(*(engine.start() for engine in engines))
            except Exception:
                report("model-error")
                raise
        print_stats(**report("ready"))
        while True:
            ctrl = controls(folder,rivok)
            if ctrl == "stopped":
                return report(ctrl)
            if ctrl == "paused" or shutil.disk_usage(folder).free < 5 * 1024**3:
                report("paused")
                await asyncio.sleep(3)
                continue
            if args.limit and processed >= args.limit:
                return report("limit")
            state = json.loads((folder/"catalog-state.json").read_text("utf-8"))
            if state["hash"] != manifest:
                manifest,allow = approved(folder,catalog,args.root)
            rows = next_batch(db,min(256,args.limit-processed) if args.limit else 256,rivok)
            if not rows:
                if not args.follow or (folder/"text-complete").exists():
                    return report("complete")
                report("waiting")
                await asyncio.sleep(5)
                continue

            active_sha, failure = None,None
            available = engines.copy()
            outstanding = {}
            async def drain():
                nonlocal processed, accepted, replaced
                done,_ = await asyncio.wait(outstanding,return_when=asyncio.FIRST_COMPLETED)
                for task in done:
                    item, engine, before = outstanding.pop(task)
                    available.append(engine)
                    text,quality,status = task.result()
                    if rivok:
                        *signals,flags = inspect_text(text,quality)
                        if status not in ("ok","low-confidence","too-short","empty","sparse"):
                            flags = [status]
                        status = flags[0] if flags else "ok"
                    duration = time.monotonic() - before
                    bucket = categories.setdefault(status,dict(pages=0,seconds=0.0))
                    bucket["pages"] += 1
                    bucket["seconds"] = round(bucket["seconds"]+duration,3)
                    with db:
                        db.execute("""INSERT INTO results(pid,sha,n,body,quality,status)
                                      VALUES(?,?,?,?,?,?) ON CONFLICT(pid) DO UPDATE SET
                                        body=excluded.body, quality=excluded.quality,status=excluded.status""",
                                   (item["pid"],item["sha"],item["n"],text,quality,status))
                        db.execute("INSERT OR REPLACE INTO timing(pid,kind,duration) VALUES(?,?,?)",
                                   (item["pid"],status,duration))
                        if rivok:
                            db.execute("INSERT OR REPLACE INTO checks VALUES(?,?,?,?,?,?,?,?,?)",
                                       (item["pid"],item["current_pid"],item["anchor"],*signals,json.dumps(flags)))
                        replaced += db.execute("DELETE FROM temp.retry WHERE pid=?",(item["pid"],)).rowcount
                    processed += 1
                    accepted += int(status == "ok")
                    if processed < 10 or processed % 10 == 0:
                        report("running")

            async def fail(code):
                return "",0,code

            for row in rows:
                while not available:
                    await drain()
                if controls(folder,rivok):
                    break
                if active_sha != row["sha"]:
                    started_reading = time.monotonic()
                    if document is not None:
                        document.close()
                    active_sha = row["sha"]
                    document, failure = await verified_document(db,args.root,allow,active_sha,row["format"])
                    open_seconds += time.monotonic()-started_reading
                    opened += 1
                before = time.monotonic()
                engine = available.pop()
                n = row["n"]
                if failure:
                    job = fail(failure)
                elif n < 0 or n >= len(document) or (row["format"] == "pdf" and row["anchor"] != "pdf:" + str(n+1)):
                    job = fail("bad-locator")
                else:
                    try:
                        pixels = (document.pixels(n,row["anchor"]) if row["format"] == "docx"
                                  else raster(document,n))
                        job = recognize(engine,pixels)
                    except Exception:
                        job = fail("render-error")
                outstanding[asyncio.create_task(job)] = (row,engine,before)
                await asyncio.sleep(0)
            while outstanding:
                await drain()
            if document is not None:
                document.close()
                document = None
            report("running")
    finally:
        if document is not None:
            document.close()
        await asyncio.gather(*(engine.close() for engine in engines))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--index-dir","--data", type=Path, required=True)
    parser.add_argument("--catalog", type=Path, required=True)
    parser.add_argument("--root", type=Path, help="user-selected source root for a separate catalog snapshot")
    parser.add_argument("--models", type=Path, required=True)
    parser.add_argument("--languages", default=RIVOK, help="heb_rivok only, or explicitly select Fast language codes for a separate run")
    parser.add_argument("--workers",type=int,choices=range(1,5),default=2)
    parser.add_argument("--limit",type=int,default=0)
    parser.add_argument("--follow",action="store_true",help="poll until text-complete and eligible jobs exhausted")
    parser.add_argument("--retry-transient",action="store_true",help="retry previously inaccessible/render-failed pages once")
    args = parser.parse_args()
    folder = args.index_dir.resolve(strict=True)
    catalog = args.catalog.resolve(strict=True)
    args.root = args.root.resolve(strict=True) if args.root else catalog.parent
    if not args.root.is_dir() or not catalog.is_file() or not (folder/"index.sqlite").is_file() or folder.is_relative_to(args.root):
        raise ValueError("scope")
    model_check(args.models,args.languages)
    rivok = args.languages == RIVOK
    with ensure_lease(folder,rivok):
        db = connect(folder,args.retry_transient,rivok)
        try:
            print_stats(**asyncio.run(work(args,folder,catalog,db)))
        finally:
            db.close()


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        sys.exit(130)
    except Exception as error:
        # Avoid untrusted text, paths and the OCR payload in terminal logs.
        print_stats(state="error", category=type(error).__name__)
        sys.exit(1)
