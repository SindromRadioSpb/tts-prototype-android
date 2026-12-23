"""Generate local test inputs for context-check.cjs. No user records, network or gold columns.
Run from the repository root after the public corpus check and review of the pinned local model code.
"""
import hashlib
import importlib
import json
import os
from pathlib import Path
import re
import sys
import types

os.environ.update(HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1", HF_HUB_DISABLE_TELEMETRY="1",
                  HF_HUB_DISABLE_PROGRESS_BARS="1", TOKENIZERS_PARALLELISM="false")
sys.dont_write_bytecode = True
import torch
from huggingface_hub.constants import HF_HUB_CACHE
from transformers import AutoTokenizer, PreTrainedTokenizerFast

HERE = Path(__file__).resolve().parent
CACHE = HERE.parents[3] / ".tmp" / "mentor" / "adaptive"
MANIFEST = json.loads((HERE / "model-pins.json").read_text(encoding="utf8"))
DIACRITICS = re.compile(r"[\u05b0-\u05bd\u05c1\u05c2\u05c7]")
VOWEL = re.compile(r"[\u05b0-\u05bb\u05c7]")
torch.set_num_threads(3)


def digest(filename):
    with filename.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def model_files(key):
    entry = MANIFEST[key]
    snap = Path(HF_HUB_CACHE) / ("models--dicta-il--" + key) / "snapshots" / entry["revision"]
    for name, expected in entry["files"].items():
        if digest(snap / name) != expected:
            raise ValueError("Different model asset: " + name)
    if {p.name for p in snap.glob("*.py")} != {s for s in entry["files"] if s.endswith(".py")}:
        raise ValueError("Unpinned Python source in model folder")
    return snap


def initialize(name, code, weights, chars=False):
    # Run strictly locally with pinned source and safetensors. No auto-loading of remote code.
    pkg = "lp_" + name
    module = types.ModuleType(pkg)
    module.__path__ = [str(code)]
    sys.modules[pkg] = module
    cls = getattr(importlib.import_module(pkg + "." + name), name)
    if chars:
        # A generic BertTokenizer may replace the original character split in Transformers 5.
        tokenizer = PreTrainedTokenizerFast(
            tokenizer_file=str(weights / "tokenizer.json"), model_max_length=2048,
            cls_token="[CLS]", sep_token="[SEP]", unk_token="[UNK]", mask_token="[MASK]", pad_token="[PAD]")
    else:
        tokenizer = AutoTokenizer.from_pretrained(str(weights), local_files_only=True, trust_remote_code=False)
    model = cls.from_pretrained(str(weights), use_safetensors=True, local_files_only=True)
    return model.eval(), tokenizer


def sentences(domain, split, expected):
    path = CACHE / ("he_" + domain.lower() + "-ud-" + split + ".conllu")
    if digest(path) != expected:
        raise ValueError("Unexpected UD text revision")
    rows = path.read_text(encoding="utf8").strip().split("\n\n")
    result = []
    for row in rows:
        text, = [line[9:] for line in row.splitlines() if line.startswith("# text = ")]
        result.append(DIACRITICS.sub("", text))
    return result


def pack(text, marked, parsed):
    # Matres lectionis must remain in place. Fail the run on any altered letter.
    if DIACRITICS.sub("", marked) != text or parsed["text"] != text:
        raise ValueError("Orthographic mismatch")
    chars = []
    for c in marked:
        if DIACRITICS.match(c):
            chars[-1] += c
        else:
            chars.append(c)
    if len(chars) != len(text):
        raise ValueError("Unexpected character offset")
    facts = []
    previous = 0
    for t in parsed["tokens"]:
        a, b = t["offsets"]["start"], t["offsets"]["end"]
        if not 0 <= previous <= a < b <= len(text):
            return dict(reason="offset")
        previous = b
        raw = text[a:b]
        if not re.search(r"[א-ת]", raw):
            continue
        if raw != t["token"] or raw != "".join(t["seg"]):
            return dict(reason="token")
        facts.append([a, b, t["morph"]["pos"], t["lex"], "".join(t["seg"][:-1]), "".join(chars[a:b])])
    return dict(marked=marked, facts=facts)


def infer(domain, split, sha, parse, point):
    lines = sentences(domain, split, sha)
    target = CACHE / ("lp-parse-" + domain + "-" + split + ".json")
    if target.exists():
        raise FileExistsError(target.name)
    rows = [dict(reason="length") for _ in lines]
    order = sorted((i for i, line in enumerate(lines) if 0 < len(line) <= 440), key=lambda i: len(lines[i]))
    for j in range(0, len(order), 8):
        indices = order[j:j+8]
        texts = [lines[i] for i in indices]
        labels = parse[0].predict(texts, parse[1], compute_syntax_mst=False)
        marked = point[0].predict(texts, point[1], mark_matres_lectionis="")
        for i, raw, nq, token_pred in zip(indices, texts, marked, labels, strict=True):
            rows[i] = pack(raw, nq, token_pred)
        if j % 80 == 0:
            print(domain, j+len(indices), "/", len(order), flush=True)
    result = dict(source=sha, models=digest(HERE/"model-pins.json"), rows=rows)
    payload = json.dumps(result, ensure_ascii=False, separators=(",", ":")).encode("utf8")
    with target.open("xb") as out:
        out.write(payload)
    print(domain, len(lines), "complete", sum("facts" in r for r in rows), digest(target), flush=True)


@torch.inference_mode()
def main():
    if sys.flags.optimize:
        raise ValueError("Run with validation enabled")
    split = sys.argv[1] if len(sys.argv) > 1 else "test"
    sources = json.loads((HERE/"ud-pins.json").read_text(encoding="utf8"))[split]
    parse = initialize("BertForJointParsing", model_files("dictabert-joint"), model_files("dictabert-parse"))
    path = model_files("dictabert-large-char-menaked")
    point = initialize("BertForDiacritization", path, path, True)
    probe = "הבוקר הוא קרא ספר טוב."
    nq, = point[0].predict([probe], point[1], mark_matres_lectionis="")
    if not VOWEL.search(nq) or DIACRITICS.sub("", nq) != probe:
        raise RuntimeError("Check the local character tokenizer")
    for domain, sha in sources.items():
        infer(domain, split, sha, parse, point)


if __name__ == "__main__":
    main()
