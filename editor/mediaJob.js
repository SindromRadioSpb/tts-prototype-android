'use strict';
// A Mediatheque job through the editor connector (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 8):
// the ASR ZIP the home PC made becomes a list of timed segments in the editor's workspace; the assistant writes one
// table row per segment (or drops a segment without speech). Timing is always the ASR's, never the assistant's.
const AdmZip = require('adm-zip');
const { rowGlossInput } = require('../publication/glossRowKey');

const ROW_FIELDS = new Set(['he_plain', 'he_niqqud', 'translit', 'translit_ru', 'ru', 'en', 'glosses', 'mwe', 'drop']);
const TIMING_FIELDS = new Set(['start_ms', 'end_ms', 'start', 'end']);
const TEXT_FIELDS = ['he_plain', 'he_niqqud', 'translit', 'translit_ru', 'ru', 'en'];
const fail = code => { throw Object.assign(new Error(code), { code, status: 422 }); };
const ms = v => (Number.isFinite(Number(v)) ? Math.round(Number(v) * 1000) : null);
const str = v => typeof v === 'string' && v.trim().length > 0;

function readJson(zip, name) {
  const e = zip.getEntry(name);
  if (!e) return null;
  try { return JSON.parse(zip.readAsText(e).replace(/^﻿/, '')); } catch (_) { return null; }
}

// → { segments: [{ i, start_ms, end_ms, text }], gaps: [{ start_ms, end_ms, verified_silence }], qc, audio }
function segmentArray(value) {
  const rows = Array.isArray(value) ? value : value?.segments;
  return Array.isArray(rows) ? rows : null;
}
function rawSegments(zip) {
  let raw = segmentArray(readJson(zip, 'raw/segments.json'));
  if (!Array.isArray(raw)) {
    const e = zip.getEntry('raw/segments.jsonl');
    if (e) raw = zip.readAsText(e).split(/\r?\n/).filter(l => l.trim()).map(l => { try { return JSON.parse(l); } catch (_) { return null; } });
  }
  return Array.isArray(raw) ? raw : null;
}

// Whisper's per-word timing (spec 2026-12-15-mediatheque-word-sync): every segment's words, in ms, by start.
// → [{ w, s, e }]; [] when the ASR has no words or the ZIP cannot be read (word sync is optional).
function asrWordsFromZip(buffer) {
  let zip; try { zip = new AdmZip(buffer); } catch (_) { return []; }
  const out = [];
  for (const seg of rawSegments(zip) || []) {
    for (const x of (seg && Array.isArray(seg.words) ? seg.words : [])) {
      const w = String(x && (x.word != null ? x.word : x.text) || '').trim(), s = ms(x && x.start), e = ms(x && x.end);
      if (w && s != null && e != null && e >= s) out.push({ w, s, e });
    }
  }
  return out.sort((a, b) => a.s - b.s || a.e - b.e);
}

function segmentsFromAsrZip(buffer) {
  let zip; try { zip = new AdmZip(buffer); } catch (_) { fail('MEDIA_ASR_UNREADABLE'); }
  const raw = rawSegments(zip);
  if (!raw) fail('MEDIA_ASR_UNREADABLE');
  const segments = raw.filter(s => s && typeof s === 'object')
    .map(s => ({ start_ms: ms(s.start), end_ms: ms(s.end), text: String(s.text == null ? '' : s.text).replace(/\s+/g, ' ').trim() }))
    .filter(s => s.text && s.start_ms != null && s.end_ms != null && s.end_ms > s.start_ms)
    .sort((a, b) => a.start_ms - b.start_ms || a.end_ms - b.end_ms)
    .map((s, i) => ({ i, ...s }));
  if (!segments.length) fail('MEDIA_ASR_EMPTY');
  const review = readJson(zip, 'review.json') || {};
  const gaps = (Array.isArray(review.skipped_regions) ? review.skipped_regions : [])
    .map(g => ({ start_ms: ms(g && g.start), end_ms: ms(g && g.end), verified_silence: !!(g && g.verified_silence) }))
    .filter(g => g.start_ms != null && g.end_ms != null);
  const manifest = readJson(zip, 'manifest.json') || {};
  const a = manifest.audio || {};
  const audio = /^[a-f0-9]{64}$/.test(String(a.sha256 || '')) ? { sha256: a.sha256, bytes: Number(a.bytes) || null, duration_ms: ms(a.container_duration_seconds) } : null;
  return { segments, gaps, qc: readJson(zip, 'qc.json'), audio };
}

// One submitted row checked on its own → { row | null, problems: [] }. Gloss words are counted against he_niqqud
// (or he_plain) exactly as the reader will count them; the layer's key is built at publish time from the final row.
function checkRow(item, i) {
  const problems = [];
  if (!item || typeof item !== 'object' || Array.isArray(item)) return { row: null, problems: [{ row: i, code: 'ROW_INVALID' }] };
  if (Object.keys(item).some(k => TIMING_FIELDS.has(k))) problems.push({ row: i, code: 'TIMING_FROM_ASR' });
  const bad = Object.keys(item).find(k => !ROW_FIELDS.has(k) && !TIMING_FIELDS.has(k));
  if (bad) return { row: null, problems: [...problems, { row: i, code: 'FIELD_FORBIDDEN', field: bad }] };
  if (item.drop === true) return { row: { drop: true }, problems };
  const row = {};
  // One row = one line, like its segment: a line break inside a row once collapsed a whole track (3.11.615).
  for (const f of TEXT_FIELDS) if (item[f] != null) row[f] = String(item[f]).normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!str(row.he_plain) || !str(row.ru)) return { row: null, problems: [...problems, { row: i, code: 'ROW_TEXT_REQUIRED' }] };
  if (Array.isArray(item.glosses)) {
    const input = rowGlossInput({ he_niqqud: row.he_niqqud, he_plain: row.he_plain, ru: row.ru });
    const words = input ? input.words.map(w => w.w) : [];
    if (item.glosses.length !== words.length || !item.glosses.every(g => g && str(g.gloss) && g.gloss.length <= 120)) {
      problems.push({ row: i, code: 'GLOSS_COUNT_MISMATCH', words });
    } else {
      row.glosses = item.glosses.map(g => ({ gloss: String(g.gloss), ...(g.wrong_hint ? { wrong_hint: true } : {}) }));
      if (Array.isArray(item.mwe)) row.mwe = item.mwe.filter(m => m && Number.isInteger(m.from) && Number.isInteger(m.to) && m.from >= 0 && m.from <= m.to && m.to < words.length && str(m.gloss))
        .map(m => ({ from: m.from, to: m.to, gloss: String(m.gloss) }));
    }
  }
  return { row, problems };
}

module.exports = { segmentArray, segmentsFromAsrZip, asrWordsFromZip, checkRow };
