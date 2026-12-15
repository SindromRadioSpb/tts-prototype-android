#!/usr/bin/env node
'use strict';
// Пилот Ф0.4 (решение владельца 2026-12-15): ОДНА длинная запись готового материала Медиатеки.
// Сравнивает три варианта на одном звуке:
//   A — нынешний движок Медиатеки (локальный whisper, raw/segments.json со словами);
//   B — gemini-transcribe-1 одним запросом на всю запись;
//   C — gemini-transcribe-1 окнами по 15 мин (mp3-нарезка, как в Студии).
// Метрики — не WER (эталона нет): доля расхождений слов по согласному скелету, дыры покрытия,
// расхождение меток совпавших слов. Сырые тексты пишутся в --raw-dir (вне репозитория).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const NIQQUD = /[֑-ׇ]/g;
const FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

function skeleton(text) {
  return String(text || '').normalize('NFC').replace(NIQQUD, '').replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/[ךםןףץ]/g, ch => FINALS[ch]).replace(/\s+/g, ' ').trim();
}

function median(xs) {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

// Пословное выравнивание (Левенштейн по токенам-скелетам) с обратным ходом.
function alignWords(a, b) {
  const A = a.map(w => skeleton(w.text)), B = b.map(w => skeleton(w.text));
  const n = A.length, m = B.length, W = m + 1;
  const dp = new Uint32Array((n + 1) * W);
  for (let j = 0; j <= m; j++) dp[j] = j;
  for (let i = 1; i <= n; i++) {
    dp[i * W] = i;
    for (let j = 1; j <= m; j++) {
      const sub = dp[(i - 1) * W + j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1);
      const del = dp[(i - 1) * W + j] + 1, ins = dp[i * W + j - 1] + 1;
      dp[i * W + j] = Math.min(sub, del, ins);
    }
  }
  let i = n, j = m, substitutions = 0, insertions = 0, deletions = 0;
  const pairs = [];
  while (i > 0 || j > 0) {
    if (i > 0 && j > 0 && dp[i * W + j] === dp[(i - 1) * W + j - 1] + (A[i - 1] === B[j - 1] ? 0 : 1)) {
      if (A[i - 1] === B[j - 1]) pairs.push({ a: a[i - 1], b: b[j - 1], deltaMs: b[j - 1].start_ms - a[i - 1].start_ms });
      else substitutions++;
      i--; j--;
    } else if (i > 0 && dp[i * W + j] === dp[(i - 1) * W + j] + 1) { deletions++; i--; }
    else { insertions++; j--; }
  }
  pairs.reverse();
  return { substitutions, insertions, deletions, pairs, disagreement: n ? (substitutions + insertions + deletions) / n : null };
}

function coverageGaps(words, durationSec, minGapSec) {
  const gaps = [];
  let prevEnd = 0;
  for (const w of words) {
    if ((w.start_ms - prevEnd) / 1000 > minGapSec) gaps.push({ fromSec: prevEnd / 1000, toSec: w.start_ms / 1000 });
    prevEnd = Math.max(prevEnd, w.end_ms);
  }
  if (durationSec - prevEnd / 1000 > minGapSec) gaps.push({ fromSec: prevEnd / 1000, toSec: durationSec });
  return gaps;
}

function timingStats(pairs) {
  const abs = pairs.map(p => Math.abs(p.deltaMs));
  return { matched: pairs.length, medianAbsMs: median(abs), shareOver2s: abs.length ? abs.filter(x => x > 2000).length / abs.length : null };
}

function opt(name) { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null; }

async function main() {
  const audio = opt('--audio'), whisper = opt('--whisper'), out = opt('--out'), rawDir = opt('--raw-dir') || os.tmpdir();
  const DRY = process.argv.includes('--dry');
  if (!audio || !whisper || !out) throw new Error('needs --audio <file> --whisper <raw/segments.json> --out <dir> [--raw-dir <dir>] [--dry]');
  const durationSec = Number(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', audio]).toString().trim());
  const est = Math.round(durationSec * 25);
  console.log(`audio ${(durationSec / 60).toFixed(1)} min; transcribe-1 ≈${est} input tokens per full pass (free tier TPM 100 000)`);
  if (DRY) { console.log('DRY RUN — plan: B = 1 upload + 1 call; C = mp3 via ffmpeg, ' + Math.ceil(durationSec / 900) + ' windows, 65 s apart. No network.'); return; }

  const ROOT = path.resolve(__dirname, '../..');
  globalThis.Mp3Slice = require(path.join(ROOT, 'public/js/mp3-slice.js'));
  globalThis.AsrTranscript = require(path.join(ROOT, 'public/js/asr-transcript.js'));
  const TC = require(path.join(ROOT, 'public/js/transcribe-client.js'));
  const key = (fs.readFileSync(path.join(ROOT, '.env'), 'utf8').match(/^GEMINI_API_KEY=(.+)$/m) || [])[1];
  if (!key) throw new Error('GEMINI_API_KEY not found in .env');
  let lastCall = 0;
  const pacedFetch = async (url, init) => {
    if (/\/interactions$/.test(url)) {
      const wait = lastCall + 65000 - Date.now();
      if (lastCall && wait > 0) await new Promise(r => setTimeout(r, wait));
      lastCall = Date.now();
    }
    return fetch(url, init);
  };
  // Пилот терпеливее продукта: свежая модель часто отвечает 503 (2026-12-15) — повторы до ~40 мин на окно.
  const deps = { apiKey: key.trim(), fetch: pacedFetch, retryDelaysMs: [60000, 120000, 300000, 600000, 900000, 900000] };

  const seg = JSON.parse(fs.readFileSync(whisper, 'utf8'));
  const A = (Array.isArray(seg) ? seg : seg.segments).flatMap(s => (s.words || []).map(w => ({ text: String(w.word).trim(), start_ms: Math.round(w.start * 1000), end_ms: Math.round(w.end * 1000) })));

  const mp3 = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'lp-pilot-')), 'a.mp3');
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-i', audio, '-ac', '1', '-b:a', '64k', mp3]);
  const t1 = Date.now();
  const C = await TC.transcribeFile(deps, { blob: new Blob([fs.readFileSync(mp3)], { type: 'audio/mpeg' }), mimeType: 'audio/mpeg', durationSec, onProgress: p => console.log(`C window ${p.window + 1}/${p.windows}`) });
  const tC = Date.now() - t1;
  fs.rmSync(path.dirname(mp3), { recursive: true, force: true });
  console.log(`C windowed: ${C.words.length} words, ${C.windows} windows, ${(tC / 1000).toFixed(0)} s`);

  const t0 = Date.now();
  const mime = /\.m4a$/i.test(audio) ? 'audio/mp4' : /\.mp3$/i.test(audio) ? 'audio/mpeg' : 'audio/wav';
  let B, errB = null;
  try {
    B = await TC.transcribeFile(deps, { blob: new Blob([fs.readFileSync(audio)], { type: mime }), mimeType: mime, durationSec });
  } catch (e) {
    errB = { code: e.code || null, status: e.status || null, message: e.message, afterSec: Math.round((Date.now() - t0) / 1000) };
    B = { words: [], windows: 1, text: '' };
  }
  const tB = Date.now() - t0;
  console.log(errB ? `B single: FAILED ${JSON.stringify(errB)}` : `B single: ${B.words.length} words, ${(tB / 1000).toFixed(0)} s`);

  fs.mkdirSync(rawDir, { recursive: true });
  fs.writeFileSync(path.join(rawDir, 'pilot-B-single.json'), JSON.stringify(B));
  fs.writeFileSync(path.join(rawDir, 'pilot-C-windowed.json'), JSON.stringify(C));

  const ab = alignWords(A, B.words), bc = alignWords(B.words, C.words), ac = alignWords(A, C.words);
  const gaps = w => { const g = coverageGaps(w, durationSec, 30); return { count: g.length, totalSec: Math.round(g.reduce((s, x) => s + x.toSec - x.fromSec, 0)), list: g.map(x => [Math.round(x.fromSec), Math.round(x.toSec)]) }; };
  const result = {
    audio: path.basename(audio), durationSec: Math.round(durationSec), date: new Date().toISOString(),
    words: { A_whisper: A.length, B_single: B.words.length, C_windowed: C.words.length },
    seconds: { B_single: Math.round(tB / 1000), C_windowed: Math.round(tC / 1000) },
    B_single_error: errB,
    gaps30s: { A_whisper: gaps(A), B_single: gaps(B.words), C_windowed: gaps(C.words) },
    A_vs_B: { disagreement: ab.disagreement, substitutions: ab.substitutions, insertions: ab.insertions, deletions: ab.deletions, timing: timingStats(ab.pairs) },
    A_vs_C: { disagreement: ac.disagreement, timing: timingStats(ac.pairs) },
    B_vs_C: { disagreement: bc.disagreement, timing: timingStats(bc.pairs) },
  };
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify(result, null, 2));
  console.log(JSON.stringify(result, null, 2));
}

module.exports = { skeleton, median, alignWords, coverageGaps, timingStats };
if (require.main === module) main().catch(e => { console.error('FAIL', e.code || '', e.message); process.exitCode = 1; });
