"""Read-only E5 search. UTF-8 JSON Lines on pipes; no socket or query log."""
import json
import sys
import sqlite3
import time
from pathlib import Path
from neural import connect, signature, Encoder, DIM

BLOCK = 4096
# A bounded reusable local cache. Further blocks are streamed from SQLite,
# rather than allocating another matrix for the whole collection.
MAX_CACHED = 64


class Search:
    def __init__(self, db, model, device="cpu", threads=4):
        import numpy as np
        self.np = np
        self.cache = []
        model = Path(model)
        model_id = signature(model)
        self.encoder = Encoder(model,device,threads)
        # The first launch starts builder and reader concurrently. Never
        # create the empty store here or fail immediately if GPU setup is slow.
        deadline=time.monotonic()+50
        while True:
            try:
                self.db=connect(Path(db),model_id)
                break
            except sqlite3.OperationalError:
                if time.monotonic()>=deadline:
                    raise
                time.sleep(.5)

    def close(self):
        self.db.close()
        self.cache.clear()

    def indexed(self):
        return self.db.execute("SELECT count(*) FROM done WHERE segments>0").fetchone()[0]

    def blocks(self):
        # Vectors are append-only; never cache visibility, metadata or text.
        end = self.db.execute("SELECT max(vid) FROM vectors").fetchone()[0] or 0
        after=0
        for block in self.cache:
            after=block[0]
            yield block
        while after<end:
            rows=self.db.execute(
                "SELECT vid,pid,begin,finish,vec FROM vectors WHERE vid>? AND vid<=? ORDER BY vid LIMIT ?",
                (after,end,BLOCK)).fetchall()
            if not rows:
                break
            after=rows[-1][0]
            loc=self.np.array([r[1:4] for r in rows],dtype=self.np.int64)
            data=self.np.frombuffer(b"".join(r[4] for r in rows),dtype="<f2").copy()
            matrix=self.encoder.torch.from_numpy(data.reshape(-1,DIM))
            block=after,loc,matrix
            if len(rows)==BLOCK and len(self.cache)<MAX_CACHED:
                self.cache.append(block)
            yield block

    def active(self,pids):
        # Verify the identity from the live catalogue, including replacements
        # produced by OCR and folders that have just been disconnected.
        if not pids:
            return {}
        rows=self.db.execute("""
          SELECT p.pid,p.sha FROM src.pages p JOIN src.docs d ON d.sha=p.sha
          JOIN done n ON n.pid=p.pid AND n.sha=p.sha
          WHERE p.active=1 AND d.active=1 AND p.needs_ocr=0 AND p.pid IN ("""
          + ",".join("?" for _ in pids) + ")", pids)
        return dict(rows)

    def query(self, query, limit=40):
        if not isinstance(query,str) or not query.strip() or len(query)>4096:
            raise ValueError("query")
        limit=max(1,min(int(limit),200))
        torch=self.encoder.torch
        q=torch.from_numpy(self.encoder.query(query))
        matches={}
        pending=[]
        for _,loc,matrix in self.blocks():
            # FP16 storage, FP32 accumulation for reliable ordering even if
            # many passages are translations or near-duplicates.
            pending.append((loc,torch.mv(matrix.float(),q).numpy()))
            if len(pending)>=64:
                self._rank_window(pending,limit,matches)
                pending.clear()
        if pending:
            self._rank_window(pending,limit,matches)
        best=sorted(matches.values(), key=lambda v:(-v["score"],v["pid"]))[:limit]
        visible=self.active([hit["pid"] for hit in best])
        return [hit for hit in best if visible.get(hit["pid"])==hit["sha"]]

    def _rank_window(self, pending, limit, matches):
        # Score a bounded 262k-vector window before opening source pages.
        # On a million passages this normally requires four small visibility
        # probes instead of a separate live metadata read per matrix block.
        loc=self.np.concatenate([pair[0] for pair in pending])
        scores=self.np.concatenate([pair[1] for pair in pending])
        order=self.np.argsort(-scores,kind="stable")
        got=set()
        for i in range(0,len(order),256):
            indices=order[i:i+256]
            active=self.active(list({int(p) for p in loc[indices,0]}))
            for k in indices:
                pid,a,b=map(int,loc[k])
                if pid not in active or pid in got:
                    continue
                score=float(scores[k])
                if not -1.001 <= score <= 1.001:
                    continue
                if pid not in matches or score>matches[pid]["score"]:
                    matches[pid]=dict(pid=pid,sha=active[pid],start=a,end=b,score=score)
                got.add(pid)
                if len(got)>=limit:
                    return


def serve(args):
    def reply(data):
        sys.stdout.buffer.write((json.dumps(data,allow_nan=False)+"\n").encode("utf-8"))
        sys.stdout.buffer.flush()

    device=args.device or "cpu"
    engine=Search(args.db,args.model,device,args.threads)
    try:
        reply({"ready":True,"indexed":engine.indexed(),"device":device})
        for raw in sys.stdin.buffer:
            ident=None
            try:
                start=time.monotonic()
                if len(raw)>65536:
                    raise ValueError("size")
                request=json.loads(raw.decode("utf-8"))
                if request.get("stop") is True:
                    break
                ident=request.get("id")
                if not isinstance(ident,(int,str)):
                    ident=None
                hits=engine.query(request.get("query"),request.get("limit",40))
                reply(dict(id=ident,hits=hits,ms=round((time.monotonic()-start)*1000),
                           indexed=engine.indexed()))
            except Exception as e:
                reply(dict(id=ident,hits=[],error=type(e).__name__))
    finally:
        engine.close()
