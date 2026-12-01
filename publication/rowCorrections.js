'use strict';
// Row corrections of a published lesson (docs/superpowers/specs/2026-12-01-dot-corrections-design.md §6.1, §6.6).
// Pure: a snapshot in, a corrected snapshot out; a learning package in, the same package with the corrected
// translations out. Only the translation of a row changes — Hebrew, transliteration, order, timing and media stay.
const Core = require('../public/js/portable-learning-package-core');
const Portable = require('../public/js/studio-portable-learning-package');
const { rowGlossKey } = require('./glossRowKey');
const crypto = require('node:crypto');

// russian — the row translation; gloss — the row of the «В контексте (ИИ)» layer (word glosses and expressions).
const FIELDS = new Set(['russian', 'gloss']);
const MAX_TEXT = 2000;
const WORD_GLOSS_PATH = 'learning/word-gloss-ai.json';
const LAYER_SCHEMA = 'word-gloss-ai-layer-v1';
const DOT_FIELD_META = Object.freeze({ authority: 'provider', provider: 'dot', locked: false, status: 'current' });
const clone = v => JSON.parse(JSON.stringify(v));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });

function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') return '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  return JSON.stringify(v === undefined ? null : v);
}
// A layer row as dot reads, sends and compares it: the glosses (one per Hebrew word) and the expressions. Extra fields
// of a stored row (key, model, shared, manual marks) are not part of the comparison. A string is parsed (the journal
// keeps the row as JSON text); '' or null = no row. → { glosses, mwe } | null; throws GLOSS_SHAPE on a malformed value.
function glossValue(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { throw coded('GLOSS_SHAPE'); } if (v == null) return null; }
  if (typeof v !== 'object' || !Array.isArray(v.glosses)) throw coded('GLOSS_SHAPE');
  const glosses = v.glosses.map(g => {
    if (!g || typeof g.gloss !== 'string') throw coded('GLOSS_SHAPE');
    return { gloss: g.gloss.trim(), wrong_hint: !!g.wrong_hint };
  });
  const mwe = (Array.isArray(v.mwe) ? v.mwe : v.mwe == null ? [] : (() => { throw coded('GLOSS_SHAPE'); })()).map(m => {
    if (!m || !Number.isInteger(m.from) || !Number.isInteger(m.to) || typeof m.gloss !== 'string') throw coded('GLOSS_SHAPE');
    return { from: m.from, to: m.to, gloss: m.gloss.trim() };
  });
  return { glosses, mwe };
}
const glossText = v => v ? canonical(v) : '';
// A gloss of a stored row as the archive import bounds it (materialArchive.wordGlossLayerReport): a learner-facing
// manual mark keeps its AI original.
function boundedGloss(g) {
  const gloss = String(g.gloss).trim();
  return g.manual ? { gloss, wrong_hint: !!g.wrong_hint, manual: true, ai_gloss: String(g.ai_gloss || ''), ai_wrong_hint: !!g.ai_wrong_hint } : { gloss, wrong_hint: !!g.wrong_hint };
}
// '' / null / JSON text / object → the object (or null). Throws GLOSS_SHAPE on unreadable text.
function parsedGloss(v) {
  if (v == null || v === '') return null;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch (_) { throw coded('GLOSS_SHAPE'); } }
  if (v == null) return null;
  if (typeof v !== 'object' || !Array.isArray(v.glosses)) throw coded('GLOSS_SHAPE');
  return v;
}
// The whole layer row the journal keeps: glosses (with manual marks), expressions, model, shared. null = no row.
function glossRecord(entry) {
  if (!entry) return null;
  const value = glossValue({ glosses: entry.glosses, mwe: entry.mwe });
  return { glosses: entry.glosses.map(boundedGloss), mwe: value.mwe, model: String(entry.model || ''), ...(entry.shared === true ? { shared: true } : {}) };
}
const recordText = r => r ? canonical(r) : '';
// The compared part of a journal text, a stored row or dot's value.
const glossCompareText = v => glossText(glossValue(parsedGloss(v)));
// The same bounds the archive import applies (publication/materialArchive.js layerRowProblem), on the row to be stored.
function glossEntryProblem(entry, rowCount) {
  const { layerRowProblem } = require('./materialArchive');
  if (entry.glosses.some(g => !g.gloss)) return 'GLOSS_INVALID';
  return layerRowProblem(entry, rowCount);
}

function changeProblem(c, rowCount) {
  if (!c || !Number.isInteger(c.order_index) || c.order_index < 0) return 'CORRECTION_INPUT_INVALID';
  const field = String(c.field || 'russian');
  if (!FIELDS.has(field)) return 'CORRECTION_FIELD_FORBIDDEN';
  if (c.order_index >= rowCount) return 'CORRECTION_ROW_NOT_FOUND';
  if (field === 'gloss') return null; // shaped and bounded in applyGloss
  if (typeof c.expected !== 'string' || typeof c.replacement !== 'string') return 'CORRECTION_INPUT_INVALID';
  const r = c.replacement.trim();
  if (!r || r.length > MAX_TEXT || /[\r\n]/.test(c.replacement)) return 'CORRECTION_REPLACEMENT_INVALID';
  return null;
}

// One gloss change on the text (after the translations of the batch, so the row key is the corrected one).
// allowRemove: a rollback may take away a row the correction added. The journal keeps the whole row (model, shared,
// a learner-facing manual mark) so a rollback restores it exactly; "expected" compares only glosses and expressions.
function applyGloss(text, c, allowRemove) {
  const row = text.rows[c.order_index];
  const layer = text.word_gloss_ai_layer && Array.isArray(text.word_gloss_ai_layer.rows) ? text.word_gloss_ai_layer : null;
  const current = layer ? layer.rows.find(r => r && r.order_index === c.order_index) : null;
  const reject = (code, before, detail) => ({ order_index: c.order_index, status: 'rejected', code, ...(detail ? { detail } : {}), before, after: null });
  let currentRecord, beforeCmp;
  try { currentRecord = glossRecord(current); beforeCmp = glossText(glossValue(currentRecord)); }
  catch (_) { return reject('CORRECTION_GLOSS_INVALID', null, 'STORED_ROW_INVALID'); }
  const before = recordText(currentRecord);
  let expected, replacement, raw;
  try { expected = glossValue(c.expected); raw = parsedGloss(c.replacement); replacement = glossValue(raw); }
  catch (_) { return reject('CORRECTION_GLOSS_INVALID', before); }
  if (!replacement && !allowRemove) return reject('CORRECTION_GLOSS_INVALID', before);
  if (beforeCmp === glossText(replacement)) return { order_index: c.order_index, status: 'noop', before, after: before };
  if (beforeCmp !== glossText(expected)) return reject('CORRECTION_EXPECTED_MISMATCH', before);
  if (!replacement) {
    layer.rows = layer.rows.filter(r => r !== current);
    if (!layer.rows.length) delete text.word_gloss_ai_layer;
    return { order_index: c.order_index, status: 'applied', before, after: '' };
  }
  const model = typeof raw.model === 'string' && raw.model.trim() ? raw.model.trim().slice(0, 80) : 'dot';
  const entry = { order_index: c.order_index, key: rowGlossKey(row), ...(raw.shared === true ? { shared: true } : {}), model,
    glosses: raw.glosses.map(boundedGloss), mwe: replacement.mwe };
  const problem = glossEntryProblem(entry, text.rows.length);
  if (problem) return reject('CORRECTION_GLOSS_INVALID', before, problem);
  if (!layer) text.word_gloss_ai_layer = { schema: LAYER_SCHEMA, rows: [entry] };
  else if (current) layer.rows[layer.rows.indexOf(current)] = entry;
  else { layer.rows.push(entry); layer.rows.sort((a, b) => a.order_index - b.order_index); }
  return { order_index: c.order_index, status: 'applied', before, after: recordText(glossRecord(entry)) };
}

// changes: [{order_index, field:'russian'|'gloss', expected, replacement, defect?}] → { snapshot, results }
// results[i]: { order_index, field, status:'applied'|'rejected'|'noop', code?, before, after }. The input snapshot is not
// mutated. A gloss row's before/after is its canonical JSON text ('' = no row). opts.allowRemove: rollback only.
function applyRowChanges(snapshotIn, changes, opts = {}) {
  const snapshot = clone(snapshotIn);
  const text = snapshot && snapshot.library && snapshot.library.texts && snapshot.library.texts[0];
  if (!text || !Array.isArray(text.rows)) throw Object.assign(new Error('SOURCE_SNAPSHOT_INVALID'), { code: 'SOURCE_SNAPSHOT_INVALID', status: 400 });
  const seen = new Set(), results = new Array((changes || []).length), glossLater = [];
  (changes || []).forEach((c, i) => {
    const field = String(c && c.field || 'russian');
    const problem = changeProblem(c, text.rows.length) || (seen.has(field + ':' + c.order_index) ? 'CORRECTION_ROW_DUPLICATE' : null);
    if (problem) { results[i] = { order_index: c && c.order_index, field, status: 'rejected', code: problem, before: null, after: null }; return; }
    seen.add(field + ':' + c.order_index);
    if (field === 'gloss') { glossLater.push(i); return; }
    const row = text.rows[c.order_index];
    const before = String(row.russian == null ? '' : row.russian);
    const replacement = c.replacement.trim();
    if (before === replacement) { results[i] = { order_index: c.order_index, field, status: 'noop', before, after: before }; return; }
    if (before !== c.expected) { results[i] = { order_index: c.order_index, field, status: 'rejected', code: 'CORRECTION_EXPECTED_MISMATCH', before, after: null }; return; }
    const oldKey = rowGlossKey(row);
    row.russian = replacement;
    const sm = row.edit_meta && row.edit_meta._studio_material;
    if (sm && sm.field_meta) sm.field_meta.ru = { ...DOT_FIELD_META };
    rekeyGloss(text.word_gloss_ai_layer, c.order_index, oldKey, rowGlossKey(row));
    results[i] = { order_index: c.order_index, field, status: 'applied', before, after: replacement };
  });
  for (const i of glossLater) results[i] = { field: 'gloss', ...applyGloss(text, changes[i], !!opts.allowRemove) };
  return { snapshot, results };
}

// The layer row keeps its glosses (they describe the Hebrew words, which did not change); only its content key follows.
function rekeyGloss(layer, orderIndex, oldKey, newKey) {
  if (!layer || !Array.isArray(layer.rows) || !newKey) return;
  for (const r of layer.rows) if (r && r.order_index === orderIndex && (!oldKey || r.key === oldKey)) r.key = newKey;
}

// appliedRows: [{order_index, ru}] — the corrected translations. opts.glossLayer: when given, the lesson's corrected
// «В контексте (ИИ)» layer replaces the archive's (null = the lesson has none now); the layer file is not semantic, so
// the content root does not move for it. → { bytes, sha256, contentRoot }.
// The result passes Portable.verifyZip (the archive's own integrity check).
async function patchPackage(packageBytes, appliedRows, opts = {}) {
  const verified = await Portable.verifyZip(packageBytes);
  const files = { ...verified.files }, manifest = clone(verified.manifest);
  const rootTable = manifest.roots.table_revision;
  const tablePath = Object.keys(files).find(p => /^learning\/table\/revisions\//.test(p) && JSON.parse(files[p]).portable_table_revision_id === rootTable);
  const table = JSON.parse(files[tablePath]);
  const card = JSON.parse(files['learning/text-card.json']);
  const artifacts = JSON.parse(files['graph/artifacts.json']), edges = JSON.parse(files['graph/edges.json']);
  const gloss = files[WORD_GLOSS_PATH] ? JSON.parse(files[WORD_GLOSS_PATH]) : null;
  const changedRowIds = new Map();
  for (const a of appliedRows) {
    const row = table.rows[a.order_index], cardRow = card.card.rows[a.order_index];
    if (!row || !cardRow) throw Object.assign(new Error('PACKAGE_ROW_NOT_FOUND'), { code: 'PACKAGE_ROW_NOT_FOUND', status: 400 });
    const oldKey = rowGlossKey(row);
    row.ru = a.ru;
    rekeyGloss(gloss, a.order_index, oldKey, rowGlossKey(row)); row.field_meta = { ...(row.field_meta || {}), ru: { ...DOT_FIELD_META } };
    cardRow.russian = a.ru;
    const payload = { portable_row_id: row.portable_row_id, he_plain: row.he_plain, he_niqqud: row.he_niqqud, translit: row.translit, translit_ru: row.translit_ru, ru: row.ru, field_meta: row.field_meta };
    changedRowIds.set(row.portable_row_id, await Core.sha256Hex(Core.canonicalJson(payload)));
  }
  const body = clone(table); delete body.schema; delete body.portable_body_sha256;
  table.portable_body_sha256 = await Core.hashObject(body);
  files[tablePath] = Core.canonicalJson(table);
  const oldCardHash = await Core.hashObject(JSON.parse(verified.files['learning/text-card.json']));
  files['learning/text-card.json'] = Core.canonicalJson(card);
  const newCardHash = await Core.hashObject(card);
  const oldCardId = 'projection:text_card:sha256:' + oldCardHash, newCardId = 'projection:text_card:sha256:' + newCardHash;
  for (const n of artifacts.artifacts) {
    if (n.id === rootTable) n.metadata.portable_body_sha256 = table.portable_body_sha256;
    if (changedRowIds.has(n.id)) n.canonical_hash = changedRowIds.get(n.id);
    if (n.id === oldCardId) { n.id = newCardId; n.canonical_hash = newCardHash; }
  }
  for (const e of edges.edges) {
    if (e.from === oldCardId) { e.from = newCardId; e.source_hash = newCardHash; }
    if (e.to === oldCardId) e.to = newCardId;
    if (e.relation === 'maps_to_segment' && changedRowIds.has(e.from)) e.source_hash = changedRowIds.get(e.from);
  }
  files['graph/artifacts.json'] = Core.canonicalJson(artifacts);
  files['graph/edges.json'] = Core.canonicalJson(edges);
  if (opts.glossLayer !== undefined) {
    const layer = opts.glossLayer && Array.isArray(opts.glossLayer.rows) && opts.glossLayer.rows.length ? opts.glossLayer : null;
    if (layer) {
      files[WORD_GLOSS_PATH] = Core.canonicalJson(layer);
      if (!manifest.entries.some(e => e.path === WORD_GLOSS_PATH)) {
        manifest.entries.push({ path: WORD_GLOSS_PATH, sha256: '', size_bytes: 0, media_type: 'application/json', semantic: false });
        manifest.entries.sort((a, b) => codepointCompare(a.path, b.path));
      }
    } else {
      delete files[WORD_GLOSS_PATH];
      manifest.entries = manifest.entries.filter(e => e.path !== WORD_GLOSS_PATH);
    }
  } else if (gloss) files[WORD_GLOSS_PATH] = Core.canonicalJson(gloss);
  const enc = s => Buffer.byteLength(s, 'utf8');
  for (const entry of manifest.entries) { entry.sha256 = await Core.sha256Hex(files[entry.path]); entry.size_bytes = enc(files[entry.path]); }
  const semantic = manifest.entries.filter(e => e.semantic).map(e => [e.path, e.sha256, e.size_bytes, e.media_type]);
  manifest.content_root_sha256 = await Core.hashObject(semantic);
  files['manifest.json'] = Core.canonicalJson(manifest);
  const bytes = Buffer.from(await Portable.zipFiles(files, 'nodebuffer'));
  await Portable.verifyZip(bytes);
  return { bytes, sha256: sha(bytes), contentRoot: manifest.content_root_sha256 };
}

// The package's own path order (portable-learning-package-core keyCompare).
function codepointCompare(left, right) {
  const a = Array.from(left, v => v.codePointAt(0)), b = Array.from(right, v => v.codePointAt(0));
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i] - b[i];
  return a.length - b.length;
}

module.exports = { applyRowChanges, patchPackage, glossValue, glossText, glossRecord, glossCompareText, DOT_FIELD_META, FIELDS };
