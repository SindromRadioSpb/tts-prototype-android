'use strict';
// Row corrections of a published lesson (docs/superpowers/specs/2026-12-01-dot-corrections-design.md §6.1, §6.6).
// Pure: a snapshot in, a corrected snapshot out; a learning package in, the same package with the corrected
// translations out. Only the translation of a row changes — Hebrew, transliteration, order, timing and media stay.
const Core = require('../public/js/portable-learning-package-core');
const Portable = require('../public/js/studio-portable-learning-package');
const { rowGlossKey } = require('./glossRowKey');
const crypto = require('node:crypto');

const FIELDS = new Set(['russian']);
const MAX_TEXT = 2000;
const WORD_GLOSS_PATH = 'learning/word-gloss-ai.json';
const DOT_FIELD_META = Object.freeze({ authority: 'provider', provider: 'dot', locked: false, status: 'current' });
const clone = v => JSON.parse(JSON.stringify(v));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

function changeProblem(c, rowCount) {
  if (!c || !Number.isInteger(c.order_index) || c.order_index < 0) return 'CORRECTION_INPUT_INVALID';
  if (!FIELDS.has(String(c.field || 'russian'))) return 'CORRECTION_FIELD_FORBIDDEN';
  if (c.order_index >= rowCount) return 'CORRECTION_ROW_NOT_FOUND';
  if (typeof c.expected !== 'string' || typeof c.replacement !== 'string') return 'CORRECTION_INPUT_INVALID';
  const r = c.replacement.trim();
  if (!r || r.length > MAX_TEXT || /[\r\n]/.test(c.replacement)) return 'CORRECTION_REPLACEMENT_INVALID';
  return null;
}

// changes: [{order_index, field:'russian', expected, replacement, defect?}] → { snapshot, results }
// results[i]: { order_index, status:'applied'|'rejected'|'noop', code?, before, after }. The input snapshot is not mutated.
function applyRowChanges(snapshotIn, changes) {
  const snapshot = clone(snapshotIn);
  const text = snapshot && snapshot.library && snapshot.library.texts && snapshot.library.texts[0];
  if (!text || !Array.isArray(text.rows)) throw Object.assign(new Error('SOURCE_SNAPSHOT_INVALID'), { code: 'SOURCE_SNAPSHOT_INVALID', status: 400 });
  const seen = new Set(), results = [];
  for (const c of changes || []) {
    const problem = changeProblem(c, text.rows.length) || (seen.has(c.order_index) ? 'CORRECTION_ROW_DUPLICATE' : null);
    const row = !problem ? text.rows[c.order_index] : null;
    const before = row ? String(row.russian == null ? '' : row.russian) : null;
    if (problem) { results.push({ order_index: c && c.order_index, status: 'rejected', code: problem, before, after: null }); continue; }
    seen.add(c.order_index);
    const replacement = c.replacement.trim();
    if (before === replacement) { results.push({ order_index: c.order_index, status: 'noop', before, after: before }); continue; }
    if (before !== c.expected) { results.push({ order_index: c.order_index, status: 'rejected', code: 'CORRECTION_EXPECTED_MISMATCH', before, after: null }); continue; }
    const oldKey = rowGlossKey(row);
    row.russian = replacement;
    const sm = row.edit_meta && row.edit_meta._studio_material;
    if (sm && sm.field_meta) sm.field_meta.ru = { ...DOT_FIELD_META };
    rekeyGloss(text.word_gloss_ai_layer, c.order_index, oldKey, rowGlossKey(row));
    results.push({ order_index: c.order_index, status: 'applied', before, after: replacement });
  }
  return { snapshot, results };
}

// The layer row keeps its glosses (they describe the Hebrew words, which did not change); only its content key follows.
function rekeyGloss(layer, orderIndex, oldKey, newKey) {
  if (!layer || !Array.isArray(layer.rows) || !newKey) return;
  for (const r of layer.rows) if (r && r.order_index === orderIndex && (!oldKey || r.key === oldKey)) r.key = newKey;
}

// appliedRows: [{order_index, ru}] — the corrected translations. → { bytes, sha256, contentRoot }.
// The result passes Portable.verifyZip (the archive's own integrity check).
async function patchPackage(packageBytes, appliedRows) {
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
  if (gloss) files[WORD_GLOSS_PATH] = Core.canonicalJson(gloss);
  const enc = s => Buffer.byteLength(s, 'utf8');
  for (const entry of manifest.entries) { entry.sha256 = await Core.sha256Hex(files[entry.path]); entry.size_bytes = enc(files[entry.path]); }
  const semantic = manifest.entries.filter(e => e.semantic).map(e => [e.path, e.sha256, e.size_bytes, e.media_type]);
  manifest.content_root_sha256 = await Core.hashObject(semantic);
  files['manifest.json'] = Core.canonicalJson(manifest);
  const bytes = Buffer.from(await Portable.zipFiles(files, 'nodebuffer'));
  await Portable.verifyZip(bytes);
  return { bytes, sha256: sha(bytes), contentRoot: manifest.content_root_sha256 };
}

module.exports = { applyRowChanges, patchPackage, DOT_FIELD_META, FIELDS };
