#!/usr/bin/env node
'use strict';
// Gemini Transcribe Ф0 — живые проверки на ключе GEMINI_API_KEY из .env (ключ не печатается).
// --dry: только план запросов, сеть не трогается. Без --dry — 3 проверки, ≈5 запросов к Google.
// Спека: docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md (§2, §8).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '../..');
globalThis.Mp3Slice = require(path.join(ROOT, 'public/js/mp3-slice.js'));
globalThis.AsrTranscript = require(path.join(ROOT, 'public/js/asr-transcript.js'));
const TC = require(path.join(ROOT, 'public/js/transcribe-client.js'));
const LC = require(path.join(ROOT, 'public/js/live-transcribe-client.js'));

const SAMPLE = path.join(ROOT, 'scripts/premium/fixtures/ingest/audio/he-sample.mp3');
const YT = 'https://www.youtube.com/watch?v=eLYgTqNFn-s';
const DRY = process.argv.includes('--dry');

function readKey() {
  for (const file of ['.env']) {
    const p = path.join(ROOT, file);
    if (!fs.existsSync(p)) continue;
    const m = fs.readFileSync(p, 'utf8').match(/^GEMINI_API_KEY=(.+)$/m);
    if (m && m[1].trim()) return m[1].trim();
  }
  return process.env.GEMINI_API_KEY || '';
}

const results = [];
const report = (name, ok, note) => { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${note ? ' — ' + note : ''}`); };

async function fileWords(deps) {
  const blob = new Blob([fs.readFileSync(SAMPLE)], { type: 'audio/mpeg' });
  const r = await TC.transcribeFile(deps, { blob, mimeType: 'audio/mpeg', durationSec: 18 });
  const monotonic = r.words.every((w, i) => w.start_ms <= w.end_ms && (i === 0 || w.start_ms >= r.words[i - 1].start_ms));
  report('file-words', r.words.length >= 30 && monotonic && r.text.includes('מחר יום חדש'), `${r.words.length} words`);
}

async function youtubeGate(deps) {
  try {
    await TC.transcribeOnce(deps, { fileUri: YT, mimeType: 'audio/mpeg', durationSec: 60 });
    console.log('YOUTUBE NOW SUPPORTED — Google accepted a YouTube link; owner decision needed (spec §8)');
    report('youtube-not-ingested', true, 'provider behaviour changed');
  } catch (e) {
    report('youtube-not-ingested', e.code === 'AUDIO_NOT_INGESTED', e.code || e.message);
  }
}

async function liveStream(deps) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-live-'));
  const pcmPath = path.join(tmp, 'he16k.pcm');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', SAMPLE, '-ac', '1', '-ar', '16000', '-f', 's16le', pcmPath]);
  const pcm = fs.readFileSync(pcmPath);
  fs.rmSync(tmp, { recursive: true, force: true });
  let interims = 0;
  const ended = new Promise(async (resolve, reject) => {
    try {
      const s = await LC.startSession(deps, { setup: LC.buildSetup({}), onInterim: () => { interims++; }, onEnd: resolve });
      for (let i = 0; i < pcm.length; i += 3200) {
        const chunk = pcm.subarray(i, i + 3200);
        s.sendPcm(new Int16Array(chunk.buffer.slice(chunk.byteOffset, chunk.byteOffset + chunk.length - (chunk.length % 2))));
        await new Promise(r => setTimeout(r, 100));
      }
      s.end();
      setTimeout(() => s.close(), 8000);
    } catch (e) { reject(e); }
  });
  const r = await ended;
  report('live-token-stream', interims >= 1 && r.text.includes('שורף'), `interims=${interims} endReason=${r.endReason}${r.unconfirmed ? ' (unconfirmed)' : ''}`);
}

async function main() {
  if (DRY) {
    console.log('DRY RUN — no network. Planned checks:');
    console.log('  1 file-words: Files API upload + 1 interactions call (~460 audio tokens)');
    console.log('  2 youtube-not-ingested: 1 interactions call with a YouTube link (expected AUDIO_NOT_INGESTED)');
    console.log('  3 live-token-stream: 1 auth_tokens call + 1 live session, ~18 s of audio (~460 tokens)');
    return;
  }
  const apiKey = readKey();
  if (!apiKey) { console.log('FAIL no GEMINI_API_KEY'); process.exitCode = 1; return; }
  console.log('key found');
  const deps = { apiKey, fetch: globalThis.fetch, WebSocket: globalThis.WebSocket };
  for (const fn of [fileWords, youtubeGate, liveStream]) {
    try { await fn(deps); } catch (e) { report(fn.name, false, (e.code ? e.code + ' ' : '') + e.message); }
  }
  const ok = results.every(Boolean);
  console.log(ok ? 'RESULT: PASS' : 'RESULT: FAIL');
  process.exitCode = ok ? 0 : 1;
}
main();
