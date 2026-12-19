"""Offline inspection only. No model or corpus downloads, references never go
into the recognizer. ASR differences flag files for listening, not student errors.

Run practice-voices.cjs sheet first. The JSON must contain public prompts only.
"""
import argparse
from difflib import SequenceMatcher
import hashlib
import json
from pathlib import Path
import re
import sys
import time
import unicodedata

import numpy as np
from faster_whisper import WhisperModel
from faster_whisper.audio import decode_audio


def words(text):
    plain = re.sub(r'[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]', '', unicodedata.normalize("NFC", text))
    return re.findall('[א-ת]+|[0-9]+', plain)


def skeleton(text):
    return ''.join(words(text)).replace('י', '').replace('ו', '')


def inspect(job, folder, recognizer):
    digest = job['sha256']
    if not re.fullmatch('[a-f0-9]{64}', digest):
        raise ValueError('Invalid filename')
    file = folder / (digest + '.mp3')
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError('Drift in ' + job['ref'])
    signal = decode_audio(str(file), sampling_rate=16000)
    peak = float(np.max(np.abs(signal)))
    duration = len(signal) / 16000
    rms = float(np.sqrt(np.mean(signal * signal)))
    if not (0.28 <= duration <= 20 and peak > 0.025 and rms > 0.002 and np.isfinite(signal).all()):
        raise ValueError('Inspect loudness/duration of ' + job['ref'])
    out = {'ref': job['ref'], 'sha256': digest, 'seconds': duration, 'peak': round(peak, 3),
           'rms': round(rms, 4), 'clipped': int(np.sum(np.abs(signal) >= .999))}
    if recognizer:
        padded = np.pad(signal, (3200, 5600))
        segments, _ = recognizer.transcribe(padded, language='he', task='transcribe', beam_size=2, temperature=0,
                                           condition_on_previous_text=False, without_timestamps=True,
                                           vad_filter=False)
        heard = ' '.join(s.text.strip() for s in segments).strip()
        a, b = words(job['text']), words(heard)
        out.update(reference=job['text'], asr=heard, literal=a == b, skeleton=skeleton(job['text']) == skeleton(heard),
                   similarity=round(SequenceMatcher(None, ' '.join(a), ' '.join(b)).ratio(), 3))
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('sheet', type=Path)
    parser.add_argument('audio', type=Path)
    parser.add_argument('output', type=Path)
    parser.add_argument('--model', type=Path)
    parser.add_argument('--device', choices=['cuda', 'cpu'], default='cpu')
    parser.add_argument('--limit', type=int, default=0)
    p = parser.parse_args()
    jobs = json.loads(p.sheet.read_text(encoding='utf-8'))
    if p.limit:
        jobs = jobs[:p.limit]
    model = None
    if p.model:
        assert p.model.is_dir() and (p.model / 'model.bin').is_file()
        model = WhisperModel(str(p.model), local_files_only=True, device=p.device, cpu_threads=2,
                             compute_type='float16' if p.device == 'cuda' else 'int8')
    previous = {}
    if p.output.is_file():
        for line in p.output.read_text(encoding='utf-8').splitlines():
            row = json.loads(line)
            if not model or 'asr' in row:
                previous[row['sha256']] = row
    start = time.monotonic()
    records = []
    with p.output.open('a', encoding='utf-8') as f:
        for i, j in enumerate(jobs):
            if j['sha256'] in previous:
                row = previous[j['sha256']]
                assert hashlib.sha256((p.audio / (j['sha256'] + '.mp3')).read_bytes()).hexdigest() == j['sha256']
            else:
                row = inspect(j, p.audio, model)
                print(json.dumps(row, ensure_ascii=False), file=f, flush=True)
            records.append(row)
            if (i+1) % 100 == 0:
                print(i+1, round(time.monotonic()-start), flush=True)
    print(json.dumps(dict(total=len(records), duration=round(sum(x['seconds'] for x in records), 3),
                          literal=sum(x.get('literal', 0) for x in records),
                          skeleton=sum(x.get('skeleton', 0) for x in records),
                          clipping=sum(x['clipped'] for x in records), device=p.device if model else None,
                          elapsed=round(time.monotonic()-start))))


if __name__ == '__main__':
    sys.exit(main())
