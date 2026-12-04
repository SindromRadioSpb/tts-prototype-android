#!/usr/bin/env python3
"""Poll for current news-card text and translate it with an installed MADLAD model."""
from __future__ import annotations

import argparse
import contextlib
import json
import logging
from logging.handlers import RotatingFileHandler
import os
from pathlib import Path
import re
import sys
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlsplit
from urllib.request import HTTPRedirectHandler, ProxyHandler, Request, build_opener

BASE = "/api/news/editor/card-translations"
PROD_ORIGIN = "https://linguistpro.kolosei.com"
FIELDS = {"title_he": "title", "subtitle_he": "subtitle", "lead_he": "lead"}
MAX_RESPONSE = 2 * 1024 * 1024
MAX_POST = 450 * 1024
DRAIN_DELAY = 3
LOG = logging.getLogger("news-live-cards")


class WorkerError(Exception):
    pass


class RejectRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        # No redirects, including same-origin redirects, are needed for these endpoints.
        return None


def https_origin(value):
    if not value or any(c.isspace() for c in value) or "\\" in value:
        raise ValueError("Configure an HTTPS origin without credentials, path, query or fragment")
    url = urlsplit(value)
    if (url.scheme != "https" or not url.hostname or url.username is not None or
            url.password is not None or url.path not in ("", "/") or url.query or
            url.fragment or "?" in value or "#" in value or url.port == 0):
        raise ValueError("Configure an HTTPS origin without credentials, path, query or fragment")
    return f"https://{url.netloc}"


class NewsApi:
    def __init__(self, origin, token, timeout=25, opener=None):
        self.origin = https_origin(origin)
        if opener is None and self.origin != PROD_ORIGIN:
            raise ValueError("authenticated news worker only accepts the LinguistPro production origin")
        self.headers = {"Authorization": "Bearer " + token, "Accept": "application/json"}
        self.timeout = timeout
        self.last_post = None
        self.throttle_posts = opener is None
        self.opener = opener or build_opener(ProxyHandler({}), RejectRedirects())

    def _request(self, path, payload=None):
        body = None if payload is None else json.dumps(payload, ensure_ascii=False).encode("utf-8")
        headers = {**self.headers}
        if body is not None:
            headers["Content-Type"] = "application/json"
        request = Request(self.origin + path, data=body, headers=headers)
        if body is not None and self.throttle_posts:
            if self.last_post is not None:
                time.sleep(max(0, DRAIN_DELAY - (time.monotonic() - self.last_post)))
            self.last_post = time.monotonic()
        try:
            with self.opener.open(request, timeout=self.timeout) as response:
                raw = response.read(MAX_RESPONSE + 1)
        except HTTPError as exc:
            exc.close()
            raise WorkerError(f"HTTP {exc.code}") from None
        except (URLError, OSError):
            raise WorkerError("network error or timeout") from None
        if len(raw) > MAX_RESPONSE:
            raise WorkerError("response is too large")
        try:
            result = json.loads(raw)
        except (ValueError, UnicodeError):
            raise WorkerError("invalid JSON response") from None
        if not isinstance(result, dict) or result.get("ok") is not True:
            raise WorkerError("API returned an unsuccessful result")
        return result

    def next_batch(self, limit):
        result = self._request(f"{BASE}/next?limit={limit}").get("items")
        if not isinstance(result, list) or len(result) > limit:
            raise WorkerError("invalid queue response")
        return result

    def submit(self, items):
        # Stay below the server's byte limit even for many long UTF-8 leads.
        published = 0
        group, size = [], 16
        for item in items:
            item_size = len(json.dumps(item, ensure_ascii=False).encode("utf-8")) + 2
            if group and size + item_size > MAX_POST:
                result = self._request(BASE, {"items": group})
                published += self._published(result)
                group, size = [], 16
            group.append(item)
            size += item_size
        if group:
            published += self._published(self._request(BASE, {"items": group}))
        return {"published": published}

    @staticmethod
    def _published(result):
        count = result.get("published")
        if type(count) is not int or count < 0:
            raise WorkerError("invalid publication acknowledgement")
        return count


class Madlad:
    def __init__(self, model_dir, device):
        if not all((model_dir / name).is_file() for name in ("model.bin", "spiece.model", "config.json")):
            raise WorkerError("local MADLAD model not found or incomplete")
        self.model_dir = model_dir
        self.device = device
        self.model = self.sp = None

    def __call__(self, texts):
        if self.model is None:
            try:
                import ctranslate2
                import sentencepiece
            except ImportError:
                raise WorkerError("installed Python lacks ctranslate2 or sentencepiece") from None
            compute_type = "int8" if self.device == "cpu" else "int8_float16"
            model = ctranslate2.Translator(str(self.model_dir), device=self.device, compute_type=compute_type)
            sp = sentencepiece.SentencePieceProcessor(model_file=str(self.model_dir / "spiece.model"))
            self.model, self.sp = model, sp
        tokens = [self.sp.encode("<2ru> " + source, out_type=str) for source in texts]
        results = self.model.translate_batch(tokens, beam_size=4, max_batch_size=4, max_decoding_length=384)
        return [self.sp.decode(result.hypotheses[0]) for result in results]


class HelsinkiOpus:
    """The existing local Helsinki-NLP/opus-mt-he-ru Marian checkpoint, Safetensors only."""
    def __init__(self, model_dir, device, weights=None):
        self.model_dir = model_dir
        self.device = device
        self.weights = weights or model_dir / "model.safetensors"
        if not self.weights.is_file() or not all((model_dir / name).is_file() for name in
                ("config.json", "source.spm", "target.spm", "vocab.json")):
            raise WorkerError("local Helsinki OPUS model or Safetensors weights not found")
        self.model = self.tokenizer = self.torch = None

    def __call__(self, texts):
        if self.model is None:
            try:
                import torch
                from safetensors.torch import load_model
                from transformers import MarianConfig, MarianMTModel, MarianTokenizer
            except ImportError:
                raise WorkerError("installed Python lacks the Helsinki OPUS runtime dependencies") from None
            if self.device == "cpu":
                torch.set_num_threads(min(4, torch.get_num_threads()))
            kwargs = {"local_files_only": True}
            config = MarianConfig.from_pretrained(str(self.model_dir), **kwargs)
            tokenizer = MarianTokenizer.from_pretrained(str(self.model_dir), **kwargs)
            model = MarianMTModel(config)
            # Marian ties an encoder/decoder weight; Transformers models can report such an alias
            # as missing when a SafeTensors file stores only one copy. Only known ties are allowed.
            missing, unexpected = load_model(model, str(self.weights), strict=False)
            allowed_missing = {"model.encoder.embed_tokens.weight", "model.decoder.embed_tokens.weight",
                               "model.shared.weight", "lm_head.weight",
                               # This checkpoint omits deterministic sinusoidal positions.
                               "model.encoder.embed_positions.weight", "model.decoder.embed_positions.weight"}
            if set(missing) - allowed_missing or unexpected:
                raise WorkerError("local Helsinki OPUS weights do not match its config")
            self.model = model.eval().to(self.device)
            self.tokenizer, self.torch = tokenizer, torch
        outputs = []
        with self.torch.inference_mode():
            for i in range(0, len(texts), 8):
                chunk = texts[i:i + 8]
                max_length = self.model.config.max_position_embeddings
                lens = self.tokenizer(chunk, return_length=True, verbose=False)["length"]
                valid = [j for j in range(len(chunk)) if lens[j] <= max_length]
                translated = [""] * len(chunk)
                if valid:
                    tokens = self.tokenizer([chunk[j] for j in valid], padding=True, return_tensors="pt")
                    tokens = {k: v.to(self.device) for k, v in tokens.items()}
                    generated = self.model.generate(**tokens, num_beams=4, max_new_tokens=max_length - 1)
                    for j, text in zip(valid, self.tokenizer.batch_decode(generated, skip_special_tokens=True)):
                        translated[j] = text
                outputs.extend(translated)
        return outputs


def translate_cycle(api, translate, limit):
    items = api.next_batch(limit)
    requests = []
    skipped = 0
    for item in items:
        if (not isinstance(item, dict) or not isinstance(item.get("item_key"), str) or
                not item["item_key"] or not isinstance(item.get("fields"), dict)):
            raise WorkerError("invalid card in queue response")
        for field, name in FIELDS.items():
            if field in item["fields"]:
                source = item["fields"][field]
                if not isinstance(source, str) or not source.strip():
                    raise WorkerError("invalid source field in queue response")
                # This worker is Hebrew-to-Russian. Leave Arabic-only and other sources to the editor.
                if not re.search(r"[א-ת]", source):
                    skipped += 1
                    continue
                requests.append((item["item_key"], name, source))
    if not requests:
        return len(items), 0, skipped, None

    # Batch exact duplicate sources once, preserving the original string for CAS.
    sources = list(dict.fromkeys(source for _, _, source in requests))
    results = translate(sources)
    if len(results) != len(sources):
        raise WorkerError("local translator returned the wrong number of results")
    by_source = dict(zip(sources, results))
    by_item = {}
    for key, field, source in requests:
        output = by_source[source]
        output = " ".join(output.split()) if isinstance(output, str) else ""
        # Do not publish unchanged Hebrew or blank/truncated-to-nothing as Russian.
        if not output or output == source.strip() or not re.search(r"[А-Яа-яЁё]", output):
            skipped += 1
            continue
        by_item.setdefault(key, {})[field] = {"source": source, "translation": output}
    if not by_item:
        raise WorkerError("local translator produced no usable Russian fields")
    response = api.submit([{"item_key": key, "fields": fields} for key, fields in by_item.items()])
    return len(items), len(by_item), skipped, response


def next_poll_delay(response, queued, limit, interval):
    return DRAIN_DELAY if response and response["published"] > 0 and queued == limit else interval


def setting(name):
    value = os.environ.get(name)
    if value or os.name != "nt":
        return value
    import winreg

    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            value, kind = winreg.QueryValueEx(key, name)
        return winreg.ExpandEnvironmentStrings(value) if kind == winreg.REG_EXPAND_SZ else value
    except FileNotFoundError:
        return None


@contextlib.contextmanager
def instance_lock():
    # Lock releases on process exit, so stale files never leave the worker disabled.
    root = Path(os.environ.get("LOCALAPPDATA", str(Path.home()))) / "LinguistPro"
    root.mkdir(exist_ok=True)
    with (root / "news-live-card-worker.lock").open("a+b") as handle:
        handle.seek(0)
        try:
            if os.name == "nt":
                import msvcrt

                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl

                fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise WorkerError("another worker is active for this user") from None
        yield


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--once", action="store_true", help="run one poll and exit")
    parser.add_argument("--origin", default=PROD_ORIGIN)
    parser.add_argument("--engine", choices=("madlad", "helsinki-opus"), default="madlad")
    parser.add_argument("--model-dir", type=Path, default=setting("LINGUISTPRO_MADLAD_DIR"))
    parser.add_argument("--weights", type=Path, help="separate local Helsinki OPUS Safetensors file")
    parser.add_argument("--device", choices=("cpu", "cuda"), default="cpu")
    parser.add_argument("--interval", type=int, default=120, help="seconds between polls (60-180)")
    parser.add_argument("--limit", type=int, default=25, help="cards per poll (1-25)")
    parser.add_argument("--timeout", type=int, default=25, help="HTTP socket timeout in seconds")
    parser.add_argument("--log-file", type=Path, help="rotating worker log; default is stderr")
    args = parser.parse_args()
    if not 1 <= args.limit <= 25 or not 60 <= args.interval <= 180 or not 1 <= args.timeout <= 90:
        parser.error("expected limit 1-25, interval 60-180, timeout 1-90")
    try:
        origin = https_origin(args.origin)
        if origin != PROD_ORIGIN:
            raise ValueError("unapproved origin")
    except ValueError:
        parser.error("only https://linguistpro.kolosei.com is allowed for authenticated requests")
    if not args.model_dir:
        parser.error("set --model-dir to the installed model directory")
    if args.weights and args.engine != "helsinki-opus":
        parser.error("--weights is only for --engine helsinki-opus")
    if args.log_file:
        try:
            handler = RotatingFileHandler(args.log_file, maxBytes=512 * 1024, backupCount=2, encoding="utf-8")
        except OSError:
            parser.error("cannot open the worker log")
        logging.basicConfig(handlers=[handler], level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    else:
        logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
    token = setting("LINGUISTPRO_EDITOR_TOKEN")
    if not isinstance(token, str) or not re.fullmatch(r"lpne_[A-Za-z0-9_-]{43}", token.strip()):
        parser.error("provide a valid editor key in LINGUISTPRO_EDITOR_TOKEN environment")
    try:
        api = NewsApi(origin, token.strip(), timeout=args.timeout)
        translator = (Madlad(args.model_dir, args.device) if args.engine == "madlad" else
                      HelsinkiOpus(args.model_dir, args.device, args.weights))
        with instance_lock():
            backoff = args.interval
            while True:
                try:
                    queued, sent, skipped, response = translate_cycle(api, translator, args.limit)
                    if response is None:
                        LOG.info("Queue empty")
                    else:
                        LOG.info("Submitted %d cards; published %d fields; skipped %d invalid local fields",
                                 sent, response["published"], skipped)
                    code = 0
                    delay = args.interval
                except Exception as exc:
                    # Never log arbitrary exceptions, which may contain request headers or data.
                    LOG.warning("%s", exc if isinstance(exc, WorkerError) else type(exc).__name__)
                    code = 1
                    backoff = min(backoff * 2, 600)
                    delay = backoff
                if args.once:
                    return code
                time.sleep(delay)
    except WorkerError as exc:
        LOG.error("%s", exc)
        return 1
    except OSError:
        LOG.error("Worker could not acquire its local lock")
        return 1
    except KeyboardInterrupt:
        return 130


if __name__ == "__main__":
    sys.exit(main())
