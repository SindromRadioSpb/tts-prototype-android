'use strict';
// dot's corrections of a Ben-Yehuda work (plan docs/superpowers/plans/2026-12-02-live-corpora-p3-benyehuda.md).
// A correction writes a new immutable body works/<id>-<sha32>.json next to the old one (+ a new preview when its rows
// changed, + a new «В контексте (ИИ)» sidecar when the layer changed). text_key, learning_edition_id and the number of
// rows stay: the learner's copy is the same text, updated in place by the Room (corpus-materialize rebase).
//
// The pointer payload carries the cumulative row changes from the catalog body (basis): {order_index, field,
// from:[every earlier published text], to}, so a copy of any age is brought up to date and a row the learner edited
// (its text is none of the published ones) keeps the learner's text.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const L = require('./atlasLiveEdition');
const { rowGlossKey } = require('../publication/glossRowKey');

const HASH = /^[a-f0-9]{64}$/, ID = /^\d{1,8}$/, MAX_TEXT = 4000;
const PREVIEW_FIELDS = ['hebrew_plain', 'hebrew_niqqud', 'russian', 'translit', 'translit_ru'];
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });

function readVerified(worksDir, file, expected) {
  if (!/^works\/\d{1,8}-[a-f0-9]{16,32}(-preview)?\.json$/.test(String(file || ''))) throw coded('BY_BASE_INVALID', 500);
  const bytes = fs.readFileSync(path.join(worksDir, path.basename(file)));
  if (expected && sha(bytes) !== expected) throw coded('BY_BASE_HASH', 500);
  return JSON.parse(bytes.toString('utf8'));
}
// Writes bytes under a content-addressed name (immutable: an existing file of that name has these bytes).
function publish(worksDir, name, bytes) {
  const to = path.join(worksDir, name);
  if (fs.existsSync(to)) return;
  const tmp = to + '.tmp-' + process.pid + '-' + crypto.randomUUID();
  fs.writeFileSync(tmp, bytes, { flag: 'wx' });
  fs.renameSync(tmp, to);
}
const previewRows = rows => rows.map(r => Object.fromEntries(PREVIEW_FIELDS.map(f => [f, r[f]])));

function problemOf(c, allowEmpty) {
  if (c.field === 'russian') {
    if (typeof c.expected !== 'string' || typeof c.replacement !== 'string') return 'CORRECTION_INPUT_INVALID';
    const r = c.replacement.trim();
    if ((!r && !allowEmpty) || r.length > MAX_TEXT || /[\r\n]/.test(c.replacement)) return 'CORRECTION_REPLACEMENT_INVALID';
    return null;
  }
  return L.replacementProblem(c, allowEmpty);
}

// base: { work_id, file, bundle_sha256, preview_file?, preview_sha256?, word_gloss_ai?, segments, revision, changes, basis }
// changes: [{ order_index, field: 'russian'|'gloss', expected, replacement }]
// → { unchanged:true, results } | { payload, results }
function buildCorrectedWork({ worksDir, base, changes, allowRemove = false }) {
  if (!base || !ID.test(String(base.work_id)) || !HASH.test(String(base.bundle_sha256))) throw coded('BY_BASE_INVALID', 500);
  const id = String(base.work_id);
  const bundle = readVerified(worksDir, base.file, base.bundle_sha256);
  const text = bundle && bundle.library && bundle.library.texts && bundle.library.texts[0];
  if (!text || !Array.isArray(text.rows) || String(text.corpus && text.corpus.byehuda_id) !== id) throw coded('BY_BASE_INVALID', 500);
  const layer = text.word_gloss_ai_layer && Array.isArray(text.word_gloss_ai_layer.rows) ? text.word_gloss_ai_layer : null;
  const byOrder = new Map(text.rows.map(r => [Number(r.order_index), r]));
  const out = new Array(changes.length), seen = new Set(), applied = [];
  let layerChanged = false;
  const ordered = changes.map((c, i) => ({ c, i })).sort((a, b) => (a.c.field === 'gloss') - (b.c.field === 'gloss'));
  for (const { c, i } of ordered) {
    const put = (status, code, before, after) => { out[i] = { order_index: c.order_index, field: c.field, status, ...(code ? { code } : {}), before, after }; };
    const row = Number.isInteger(c.order_index) ? byOrder.get(c.order_index) : null;
    if (!row) { put('rejected', 'BY_ROW_NOT_FOUND', null, null); continue; }
    const dupKey = c.field + '\u0000' + c.order_index;
    const problem = problemOf(c, allowRemove) || (seen.has(dupKey) ? 'CORRECTION_ROW_DUPLICATE' : null);
    if (c.field === 'russian') {
      const before = String(row.russian == null ? '' : row.russian);
      if (problem) { put('rejected', problem, before, null); continue; }
      seen.add(dupKey);
      const after = c.replacement.trim();
      if (before === after) { put('noop', null, before, after); continue; }
      if (before !== c.expected) { put('rejected', 'CORRECTION_EXPECTED_MISMATCH', before, null); continue; }
      row.russian = after;
      applied.push({ order_index: c.order_index, field: 'russian', before, after });
      put('applied', null, before, after);
      continue;
    }
    if (!layer) { put('rejected', 'BY_CONTEXT_NOT_PUBLISHED', null, null); continue; }
    const entry = layer.rows.find(r => Number(r.order_index) === c.order_index);
    const before = entry ? L.canonical(L.glossValue(entry)) : null;
    if (problem) { put('rejected', problem, before, null); continue; }
    seen.add(dupKey);
    if (c.replacement != null && c.replacement !== '') {
      const words = (L.AI.rowPayloadFromData(row) || { words: [] }).words.length;
      const v = L.glossValue(c.replacement), rawMwe = c.replacement.mwe || [];
      if (v.glosses.length !== words || v.glosses.some(g => L.badGloss(g.gloss)) || rawMwe.some(m => !m || typeof m !== 'object')
        || v.mwe.some(m => !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 0 || m.to <= m.from || m.to >= words || L.badGloss(m.gloss))) { put('rejected', 'CORRECTION_GLOSS_INVALID', before, null); continue; }
    }
    const after = L.glossText(c.replacement);
    if (before === after) { put('noop', null, before, after); continue; }
    if (before !== L.glossText(c.expected)) { put('rejected', 'CORRECTION_EXPECTED_MISMATCH', before, null); continue; }
    const value = after == null ? null : JSON.parse(after);
    if (value == null) layer.rows = layer.rows.filter(r => r !== entry);
    else if (entry) { entry.glosses = value.glosses; entry.mwe = value.mwe; entry.model = 'dot'; }
    else layer.rows.push({ order_index: c.order_index, key: '', model: 'dot', glosses: value.glosses, mwe: value.mwe });
    layerChanged = true;
    applied.push({ order_index: c.order_index, field: 'gloss', before, after });
    put('applied', null, before, after);
  }
  if (!applied.length) return { unchanged: true, results: out };

  // Every layer row's key follows its row's Hebrew and (corrected) Russian.
  if (layer) {
    for (const r of layer.rows) { const src = byOrder.get(Number(r.order_index)); const k = src && rowGlossKey(src); if (k && r.key !== k) { r.key = k; layerChanged = true; } }
    layer.rows.sort((a, b) => a.order_index - b.order_index);
  }
  const revision = Number(base.revision || 0) + 1;
  const meta = text.source_meta && typeof text.source_meta === 'object' ? text.source_meta : null;
  if (meta && meta.public_learning && typeof meta.public_learning === 'object') meta.public_learning.correction_revision = revision;
  else if (meta) meta.correction_revision = revision;

  const bodyBytes = Buffer.from(JSON.stringify(bundle)), bodySha = sha(bodyBytes);
  const file = 'works/' + id + '-' + bodySha.slice(0, 32) + '.json';
  publish(worksDir, path.basename(file), bodyBytes);
  const payload = { work_id: id, file, bundle_sha256: bodySha, segments: text.rows.length, revision, basis: base.basis,
    text_key: text.text_key, learning_edition_id: meta && meta.public_learning && meta.public_learning.edition_id || null };

  if (base.preview_file) {
    const old = readVerified(worksDir, base.preview_file, base.preview_sha256);
    const n = old && old.library && old.library.texts && old.library.texts[0] && Array.isArray(old.library.texts[0].rows) ? old.library.texts[0].rows.length : 0;
    const touched = applied.some(a => a.field === 'russian' && a.order_index < n);
    if (n && touched) {
      const bytes = Buffer.from(JSON.stringify({ library: { texts: [{ rows: previewRows(text.rows.slice(0, n)) }] } })), h = sha(bytes);
      const name = id + '-' + h.slice(0, 16) + '-preview.json';
      publish(worksDir, name, bytes);
      payload.preview_file = 'works/' + name; payload.preview_sha256 = h;
    } else { payload.preview_file = base.preview_file; payload.preview_sha256 = base.preview_sha256; }
  }
  if (base.word_gloss_ai) {
    if (layerChanged && layer) {
      const bytes = Buffer.from(JSON.stringify({ library: { texts: [{ text_key: text.text_key, corpus: text.corpus, word_gloss_ai_layer: layer }] } })), h = sha(bytes);
      const name = id + '-' + h.slice(0, 32) + '.json';
      publish(worksDir, name, bytes);
      payload.word_gloss_ai = { rows: layer.rows.length, file: 'works/' + name, sha256: h };
    } else payload.word_gloss_ai = base.word_gloss_ai;
  }
  // Cumulative changes from the basis: every earlier published text of a row, newest last.
  const history = (base.changes || []).map(c => ({ ...c, from: [...c.from] }));
  for (const a of applied) {
    const h = history.find(x => x.order_index === a.order_index && x.field === a.field);
    if (h) { if (!h.from.includes(a.before)) h.from.push(a.before); h.from = h.from.filter(v => v !== a.after); h.to = a.after; }
    else history.push({ order_index: a.order_index, field: a.field, from: [a.before], to: a.after });
  }
  payload.changes = history.sort((a, b) => a.order_index - b.order_index || (a.field < b.field ? -1 : 1));
  return { payload, results: out };
}

module.exports = { buildCorrectedWork, previewRows };
