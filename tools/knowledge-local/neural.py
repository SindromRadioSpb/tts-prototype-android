"""Offline E5-large-instruct passage builder. No network or text/path logs.

The authoritative source SQLite is opened read-only. Passages store Python
Unicode offsets referring to exactly pages.body[begin:finish]. New or replaced
source pages must receive fresh pid values. Disconnecting a source removes it
from search immediately via a live visibility check, even with the daemon open.
"""
import argparse
import contextlib
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import time

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
                  HF_HUB_DISABLE_TELEMETRY="1", TOKENIZERS_PARALLELISM="false",
                  TRANSFORMERS_VERBOSITY="error", HF_HUB_DISABLE_PROGRESS_BARS="1")
os.environ.pop("TRANSFORMERS_CACHE", None)
DIM = 1024
TOKENS = 384
OVERLAP = 32
SCHEMA = 1
PROMPT = ("Instruct: Given a question in Hebrew or Russian, retrieve relevant "
          "passages that answer the question, regardless of their language.\nQuery: ")
STATUS = "neural-status.json"
STORE = "neural.sqlite"
STOP = "stop-neural"
PAUSE = "paused"
COMPLETE = "source-complete"


def readonly(path):
    return path.resolve().as_uri() + "?mode=ro"


# Revision metadata: https://huggingface.co/api/models/intfloat/multilingual-e5-large-instruct/revision/274baa43b0e13e37fafa6428dbc7938e62e5c439?blobs=true
# Pinned LFS SHA-256 plus SHA-256 of files whose Git blob IDs were compared
# with that revision (config: f92397ec9462da6e5e34fa22a43cf234093481e8,
# special tokens: b1879d702821e753ffe4245048eee415d54a9385,
# tokenizer config: bc9cb006ea6982868d4e32f58506b1d17873b21f).
# A content match does not attest to where a user obtained their files.
REVISION = "274baa43b0e13e37fafa6428dbc7938e62e5c439"
EXPECTED = {
    "config.json":"d185df634c872f06fc6dcb3bad4375d3c447234baea8a6e548103f653b595a35",
    "model.safetensors":"dd6b6e4f52db0a7aff83a13d10e6c5342ef9f6ab799bad3221f4b35ef390fa85",
    "tokenizer.json":"f59925fcb90c92b894cb93e51bb9b4a6105c5c249fe54ce1c704420ac39b81af",
    "tokenizer_config.json":"49f06d15a18f81855c338f8ab6241ca2e502a65b62968be69b74f094489f8175",
    "special_tokens_map.json":"8c785abebea9ae3257b61681b4e6fd8365ceafde980c21970d001e834cf10835",
    "sentencepiece.bpe.model":"cfc8146abe2a0488e9e2a0c56de7952f7c11ab059eca145a0a727afce0db2865",
}


def signature(model):
    """Check the expected snapshot before loading any tokenizer or weights."""
    if any((model / name).exists() for name in ("adapter_config.json","added_tokens.json")):
        raise ValueError("unexpected-model")
    sha = hashlib.sha256()
    sha.update(f"{SCHEMA}:{DIM}:{TOKENS}:{OVERLAP}".encode("ascii"))
    for name, expected in EXPECTED.items():
        file_hash = hashlib.sha256()
        with (model / name).open("rb") as src:
            for block in iter(lambda: src.read(4 << 20), b""):
                file_hash.update(block)
                if name!="sentencepiece.bpe.model":  # Fast tokenizer uses tokenizer.json.
                    sha.update(block)
        if file_hash.hexdigest() != expected:
            raise ValueError("unexpected-model")
    return sha.hexdigest()


def connect(source, model_id, write=False):
    # No implicit index.sqlite creation, even if given a mistyped path.
    dest = source.parent / STORE
    if source.resolve() == dest.resolve() or not source.is_file():
        raise ValueError("source")
    db = sqlite3.connect(dest.resolve().as_uri() if write else readonly(dest),
                         uri=True, timeout=15)
    db.execute("ATTACH DATABASE ? AS src", (readonly(source),))
    if write:
        db.execute("PRAGMA main.page_size=16384")
        db.execute("PRAGMA main.journal_mode=WAL")
        db.execute("PRAGMA main.synchronous=NORMAL")
        db.execute("PRAGMA main.cache_size=-32768")
        db.executescript("""
        CREATE TABLE IF NOT EXISTS config(singleton INTEGER PRIMARY KEY CHECK(singleton=1),
          version INTEGER NOT NULL, model_id TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS done(pid INTEGER PRIMARY KEY, sha TEXT NOT NULL,
          segments INTEGER NOT NULL, tokens INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS vectors(vid INTEGER PRIMARY KEY, pid INTEGER NOT NULL,
          begin INTEGER NOT NULL, finish INTEGER NOT NULL, vec BLOB NOT NULL,
          CHECK(begin>=0 AND finish>begin AND length(vec)=2048));
        CREATE INDEX IF NOT EXISTS by_page ON vectors(pid);
        """)
        with db:
            db.execute("INSERT OR IGNORE INTO config VALUES(1,?,?)", (SCHEMA,model_id))
    if db.execute("SELECT version,model_id FROM config WHERE singleton=1").fetchone() != (SCHEMA,model_id):
        db.close()
        raise ValueError("model-mismatch")
    return db


def windows(offsets, limit=TOKENS, overlap=OVERLAP):
    """Chunk token IDs once; never derive character offsets by decoding tokens."""
    if not 0 <= overlap < limit:
        raise ValueError("overlap")
    i = 0
    while i < len(offsets):
        j = min(i + limit, len(offsets))
        if j < len(offsets):
            # Prefer a whole word; consecutive tokens may share a Unicode span.
            for k in range(j, max(i+overlap+1, j-32), -1):
                if offsets[k][0] > offsets[k-1][1]:
                    j = k
                    break
        if offsets[j-1][1] > offsets[i][0]:
            yield i, j, offsets[i][0], offsets[j-1][1]
        if j == len(offsets):
            break
        i = j-overlap


class Encoder:
    def __init__(self, directory, device="cpu", threads=4):
        import torch
        from transformers import AutoModel, AutoTokenizer
        self.torch = torch
        self.device = device
        self.cuda = device == "cuda"
        torch.set_num_threads(threads)
        if self.cuda:
            torch.cuda.set_per_process_memory_fraction(0.36)
        dtype = torch.float16
        opts = dict(local_files_only=True, trust_remote_code=False)
        self.tok = AutoTokenizer.from_pretrained(directory, use_fast=True, **opts)
        if not self.tok.is_fast:
            raise ValueError("offsets-required")
        self.model = AutoModel.from_pretrained(
            directory, use_safetensors=True, torch_dtype=dtype,
            attn_implementation="sdpa", **opts).to(device).eval()
        if self.model.config.hidden_size != DIM or self.model.config.model_type != "xlm-roberta":
            raise ValueError("wrong-model")

    def passages(self, body):
        # Fast tokenizer byte-pair offsets are Unicode code point positions.
        encoded = self.tok.backend_tokenizer.encode(body, add_special_tokens=False)
        ids = encoded.ids
        for i,j,a,b in windows(encoded.offsets):
            yield a,b,[self.tok.bos_token_id,*ids[i:j],self.tok.eos_token_id]

    def encode(self, rows):
        import numpy as np
        torch = self.torch
        length = (max(map(len,rows)) + 7) // 8 * 8
        batch = np.full((len(rows),length), self.tok.pad_token_id, dtype=np.int64)
        for i,ids in enumerate(rows):
            batch[i,:len(ids)] = ids
        with torch.inference_mode():
            data = torch.from_numpy(batch).to(self.device)
            mask = data.ne(self.tok.pad_token_id)
            hidden = self.model(input_ids=data, attention_mask=mask).last_hidden_state
            # E5-instruct uses a task instruction only for the query, and
            # masked mean pooling followed by L2 normalization on both sides.
            hidden.masked_fill_(~mask[...,None], 0)
            pooled = hidden.sum(dim=1,dtype=torch.float32) / mask.sum(dim=1,keepdim=True)
            vectors = torch.nn.functional.normalize(pooled,dim=1)
            output = vectors.cpu().numpy()
        if not np.isfinite(output).all() or (np.linalg.norm(output,axis=1) < .99).any():
            raise ValueError("invalid-vectors")
        return output

    def query(self, query):
        tokens = self.tok(PROMPT + query, truncation=True, max_length=512)
        return self.encode([tokens.input_ids])[0]


def pending(db, after=0, limit=128):
    return db.execute("""
      SELECT p.pid,p.sha,p.body FROM src.pages p
      JOIN src.docs d ON d.sha=p.sha AND d.active=1
      LEFT JOIN done n ON n.pid=p.pid
      WHERE p.pid>? AND n.pid IS NULL AND p.active=1 AND p.needs_ocr=0 AND length(p.body)>0
      ORDER BY p.pid LIMIT ?""", (after,limit)).fetchall()


def commit(db, completed, vectors):
    with db:
        db.executemany("INSERT INTO done(pid,sha,segments,tokens) VALUES (?,?,?,?)", completed)
        db.executemany("INSERT INTO vectors(pid,begin,finish,vec) VALUES(?,?,?,?)", vectors)


class Interrupted(Exception):
    pass


def gpu_status():
    """Poll locally. Leave memory headroom for ASR and other desktop apps."""
    try:
        r = subprocess.run(["nvidia-smi","-i","0","--format=csv,noheader,nounits",
            "--query-gpu=memory.free,temperature.gpu,utilization.gpu"],
            capture_output=True, timeout=4, check=True,
            creationflags=getattr(subprocess,"CREATE_NO_WINDOW",0))
        return tuple(int(val) for val in r.stdout.splitlines()[0].split(b","))
    except (OSError, ValueError, IndexError, subprocess.SubprocessError):
        return None


@contextlib.contextmanager
def writer(folder):
    """A second launch must not consume GPU memory or overwrite job state."""
    with (folder / "neural.lock").open("a+b") as handle:
        if os.name == "nt":
            import msvcrt
            handle.seek(0)
            msvcrt.locking(handle.fileno(),msvcrt.LK_NBLCK,1)
        else:
            import fcntl
            fcntl.flock(handle,fcntl.LOCK_EX|fcntl.LOCK_NB)
        yield


class Build:
    def __init__(self, args):
        self.args = args
        self.root = args.db.parent
        self.info = dict(process=os.getpid(), pages=0, vectors=0, tokens=0, sessionPages=0,
                         sessionTokens=0, device=args.device)
        self.last = self.started = self.checked = time.monotonic()
        self.db = self.model = None
        self.active_seconds = 0

    def status(self, state, **extra):
        now = time.monotonic()
        self.info.update(state=state, updated=int(time.time()),
                         elapsed=round(now-self.started,1), **extra)
        n = self.info["sessionPages"]
        if self.active_seconds and n:
            self.info.update(pagesPerSecond=round(n/self.active_seconds,2),
                tokensPerSecond=round(self.info["sessionTokens"]/self.active_seconds,1))
        path = self.root / STATUS
        tmp = path.with_suffix(f".{os.getpid()}.partial")
        # Windows observers can briefly lock the target or the scratch file.
        # Status is disposable; the transaction in neural.sqlite is authoritative.
        for delay in (0,0.03,0.08,0.18):
            try:
                if delay:
                    time.sleep(delay)
                tmp.write_text(json.dumps(self.info,ensure_ascii=True),encoding="ascii")
                tmp.replace(path)
                break
            except OSError:
                continue
        self.last=now

    def checkpoint(self, initial=False):
        if (self.root / STOP).exists():
            raise Interrupted
        while (self.root / PAUSE).exists():
            self.status("paused")
            time.sleep(2)
            if (self.root / STOP).exists():
                raise Interrupted
        if self.args.device != "cuda":
            return
        if not initial and time.monotonic()-self.checked < 12:
            return
        while True:
            stats = gpu_status()
            self.checked = time.monotonic()
            if stats:
                free,temp,util = stats
                self.info.update(gpuFreeMiB=free,gpuC=temp,gpuBusyPercent=util)
                wait = free < (4100 if initial else 2200) or temp >= 79 or (initial and util>74)
            else:
                # CUDA memory API is the fallback on systems without nvidia-smi.
                import torch
                wait = torch.cuda.mem_get_info()[0] < (4100 if initial else 2200)*1024**2
            if not wait:
                return
            if self.model is not None:
                self.model.torch.cuda.empty_cache()
            self.status("waiting-gpu")
            time.sleep(5)
            if (self.root / STOP).exists():
                raise Interrupted

    def process(self, pages):
        todo, completed, vectors = [],[],[]
        for pid,sha,body in pages:
            parts = 0
            tokens = 0
            for a,b,ids in self.model.passages(body):
                todo.append((pid,a,b,ids))
                parts += 1
                tokens += len(ids)
            completed.append((pid,sha,parts,tokens))
        todo.sort(key=lambda r:len(r[3]))
        i=0
        while i<len(todo):
            self.checkpoint()
            j=i+1
            while j<min(i+64,len(todo)) and (j-i+1)*len(todo[j][3])<=self.args.batch_tokens:
                j+=1
            chunk=todo[i:j]
            for (pid,a,b,_),v in zip(chunk,self.model.encode([r[3] for r in chunk])):
                vectors.append((pid,a,b,v.astype("<f2").tobytes()))
            i=j
            if self.args.device=="cuda":
                time.sleep(.004)
        commit(self.db, completed,vectors)
        n=sum(row[3] for row in completed)
        for k,delta in (("pages",len(pages)), ("sessionPages",len(pages)),
                        ("tokens",n),("sessionTokens",n),("vectors",len(vectors))):
            self.info[k]+=delta
        self.info["pid"]=pages[-1][0]

    def run(self):
        self.status("loading")
        self.checkpoint(initial=True)
        model_id=signature(self.args.model)
        self.checkpoint(initial=True)
        self.model=Encoder(self.args.model,self.args.device,self.args.threads)
        self.status("waiting-source")
        while not self.args.db.is_file():
            self.checkpoint()
            if not self.args.follow:
                raise ValueError("source-missing")
            time.sleep(2)
        self.db=connect(self.args.db,model_id,write=True)
        totals=self.db.execute("SELECT count(*),sum(segments),sum(tokens) FROM done").fetchone()
        self.info.update(pages=totals[0],vectors=totals[1] or 0,tokens=totals[2] or 0)
        cursor=0
        while True:
            self.checkpoint()
            start=time.monotonic()
            rows=pending(self.db,cursor)
            if not rows:
                if not self.args.follow or (self.root/COMPLETE).exists():
                    # One final full scan catches rows reactivated after the cursor.
                    rows=pending(self.db)
                    if not rows:
                        self.status("complete")
                        return
                else:
                    self.status("waiting-source")
                    time.sleep(3)
                    continue
            # Limit work lost to a crash, including on unusually long pages.
            size=0
            for i,row in enumerate(rows):
                size+=len(row[2])
                if size>600000 and i:
                    rows=rows[:i]
                    break
            self.process(rows)
            self.active_seconds+=time.monotonic()-start
            cursor=rows[-1][0]
            if time.monotonic()-self.last>5:
                self.status("indexing")

    def execute(self):
        try:
            self.run()
        except (Interrupted,KeyboardInterrupt):
            self.status("stopped")
        except Exception as e:
            self.status("failed",error=type(e).__name__)
            raise
        finally:
            if self.db:
                self.db.close()


def main():
    cli = argparse.ArgumentParser(description="Offline multilingual E5 retrieval")
    cli.add_argument("mode", choices=["build","serve","verify"])
    cli.add_argument("--db", type=Path)
    cli.add_argument("--model", type=Path, required=True)
    cli.add_argument("--device", choices=["cpu","cuda"])
    cli.add_argument("--threads", type=int, default=4)
    cli.add_argument("--batch-tokens", type=int, default=4800)
    cli.add_argument("--follow", action="store_true")
    args=cli.parse_args()
    if not args.model.is_dir() or args.threads not in range(1,33) or not 512 <= args.batch_tokens <= 8192:
        raise ValueError("arguments")
    if args.mode=="verify":
        signature(args.model)
        print(json.dumps(dict(verified=True,revision=REVISION,files=len(EXPECTED))))
        return
    if not args.db:
        raise ValueError("source-missing")
    if args.mode=="build":
        args.device=args.device or "cuda"
        with writer(args.db.parent):
            Build(args).execute()
    else:
        from neural_query import serve
        serve(args)


if __name__=="__main__":
    try:
        main()
    except Exception as e:
        # Never print an exception string that could include content or paths.
        print(json.dumps({"error":type(e).__name__}),file=sys.stderr,flush=True)
        sys.exit(1)
