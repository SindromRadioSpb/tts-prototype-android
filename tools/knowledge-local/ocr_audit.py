"""Read-only aggregate comparison on previously processed, verified PDF pages."""
import argparse
import asyncio
import json
from pathlib import Path
import sqlite3
import time
from ocr import Engine, approved, grade, raster, verified_document, model_check, inspect_text, RIVOK


async def check(args):
    data, catalog = args.data.resolve(), args.catalog.resolve(strict=True)
    model_check(args.models,args.languages)
    root = args.root.resolve(strict=True) if args.root else catalog.parent
    _, allow = approved(data,catalog,root)
    db = sqlite3.connect((data/"ocr.sqlite").as_uri()+"?mode=ro",uri=True,timeout=10)
    db.execute("ATTACH DATABASE ? AS src", ((data/"index.sqlite").as_uri()+"?mode=ro",))
    # Compare against the exact scan previously processed. The original pid
    # remains as evidence even when the accepted page got a new active pid.
    pages = []
    for status in ["ok","low-confidence","empty"]:
        pages.extend(db.execute("""SELECT r.n,r.sha,r.quality,length(r.body),r.status FROM results r
            JOIN src.pages p ON p.pid=r.pid AND p.n=r.n AND p.sha=r.sha AND p.needs_ocr=1
            JOIN src.docs d ON d.sha=p.sha AND d.active=1
            WHERE d.format='pdf' AND r.status=? AND p.anchor='pdf:'||(p.n+1)
            ORDER BY length(r.body) DESC, r.pid LIMIT ?""", (status,args.each)).fetchall())
    engine = Engine(args.models,args.languages,args.mode)
    try:
        await engine.start()
        for n,sha,quality,size,status in pages:
            doc,failure = await verified_document(db,root,allow,sha,"pdf")
            if failure:
                print(json.dumps(dict(status=failure)))
                continue
            with doc:
                start = time.monotonic()
                pixels = raster(doc,n,args.dpi)
                source_empty = not doc[n].get_text().strip()
                raster_ms = round(1000*(time.monotonic()-start))
            if pixels:
                start = time.monotonic()
                text,new = await engine.read(pixels)
                flags = inspect_text(text,new)[-1] if args.languages == RIVOK else []
                detail = dict(flags=flags,ocr_ms=round(1000*(time.monotonic()-start)),quality=new,
                              grade=flags[0] if flags else grade(text,new),chars=len(text),
                              hebrew=sum("א" <= c <= "ת" for c in text))
            else:
                detail = dict(grade="blank")
            print(json.dumps(dict(prior_grade=status,prior_quality=quality,prior_chars=size,
                                  empty_layer=source_empty,raster_ms=raster_ms,**detail)),flush=True)
    finally:
        db.close()
        await engine.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data",type=Path,required=True)
    parser.add_argument("--catalog",type=Path,required=True)
    parser.add_argument("--root",type=Path)
    parser.add_argument("--models",type=Path,required=True)
    parser.add_argument("--languages",default=RIVOK)
    parser.add_argument("--dpi",type=int,default=200)
    parser.add_argument("--mode",choices=["auto","block"],default="auto")
    parser.add_argument("--each",type=int,choices=range(1,6),default=2)
    asyncio.run(check(parser.parse_args()))
