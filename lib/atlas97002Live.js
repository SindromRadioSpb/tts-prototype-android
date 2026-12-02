'use strict';
// dot's corrections of the engineering atlas 97002 (plan docs/superpowers/plans/2026-12-02-live-corpora-p2-rc32-97002.md).
// 97002 has no pinned edition: the Room reads DATA_DIR/atlas/a97002/ directly (no-cache). A correction therefore replaces
// the affected files in place — new files are built in a work folder, the files they replace are copied to
// DATA_DIR/atlas-history/a97002/<batch>/, then each one is renamed into place, index.json last. The journal's revision
// is sha256(index.json), which binds every section and the search.
//
// What must not move for a learner:
//  - word marks: keyed by content_pack_sha256 (unchanged by a correction); the section gets identity "hebrew", so
//    verifyOccurrence no longer compares the corrected translation;
//  - the «В контексте (ИИ)» rows: keyed by rowGlossKey (Hebrew + Russian) — rows of a corrected item get the new key.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const AW = require('../public/js/atlas-words.js');
const L = require('./atlasLiveEdition');
const { rowGlossKey } = require('../publication/glossRowKey');

const ATLAS = 'a97002', HASH = /^[a-f0-9]{64}$/, SID = /^s[0-9]{2}-[a-z0-9-]+$/;
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));
const revisionOf = dir => sha(fs.readFileSync(path.join(dir, 'index.json')));

function hebrewIdentity(section) {
  const c = section.occurrence_compatibility;
  if (!c) { section.occurrence_compatibility = { identity: 'hebrew' }; return; }
  if (c.identity !== 'hebrew') throw coded('ATLAS_COMPATIBILITY_UNSUPPORTED', 500);
}

// base: { revision } (= sha256 of index.json). → { unchanged:true, results } | { revision, results, sections }
async function buildCorrected97002({ dir, historyDir, base, changes, batchId, allowRemove = false, searchScript }) {
  if (!base || !HASH.test(String(base.revision))) throw coded('ATLAS_BASE_INVALID', 500);
  const indexBytes = fs.readFileSync(path.join(dir, 'index.json'));
  if (sha(indexBytes) !== base.revision) throw coded('ATLAS_BASE_CHANGED', 409);
  const index = JSON.parse(indexBytes);
  if (index.atlas_id !== ATLAS || !Array.isArray(index.sections)) throw coded('ATLAS_BASE_INVALID', 500);
  const sections = index.sections.map(s => { if (!SID.test(s.id)) throw coded('ATLAS_BASE_INVALID', 500); return readJson(path.join(dir, 'sections', s.id + '.json')); });
  const layers = new Map();
  const layerOf = sid => {
    if (!layers.has(sid)) { const p = path.join(dir, 'context-ai', sid + '.json'); layers.set(sid, fs.existsSync(p) ? readJson(p) : null); }
    return layers.get(sid);
  };
  const contextOf = s => AW.sectionContext(ATLAS, s, null);

  const touched = new Set(), touchedLayers = new Set(), seen = new Set(), out = new Array(changes.length);
  const ordered = changes.map((c, i) => ({ c, i })).sort((a, b) => (a.c.field === 'gloss') - (b.c.field === 'gloss'));
  for (const { c, i } of ordered) {
    const put = (status, code, before, after) => { out[i] = { item_id: c.item_id, field: c.field, status, ...(code ? { code } : {}), before, after }; };
    const id = String(c.item_id || ''), dupKey = c.field + '\u0000' + id;
    const problem = L.replacementProblem(c, allowRemove) || (seen.has(dupKey) ? 'CORRECTION_ROW_DUPLICATE' : null);
    const found = id ? L.locateItems(sections, id) : [];
    if (!found.length) { put('rejected', 'ATLAS_ITEM_NOT_FOUND', null, null); continue; }
    if (c.field === 'russian') {
      const before = String(found[0].item.ru || '');
      if (problem) { put('rejected', problem, before, null); continue; }
      seen.add(dupKey);
      const after = c.replacement.trim();
      if (before === after) { put('noop', null, before, after); continue; }
      if (before !== c.expected) { put('rejected', 'CORRECTION_EXPECTED_MISMATCH', before, null); continue; }
      for (const f of found) { f.item.ru = after; touched.add(f.section.id); }
      put('applied', null, before, after);
      continue;
    }
    const section = found[0].section, layer = layerOf(section.id);
    if (!layer || !Array.isArray(layer.rows)) { put('rejected', 'ATLAS_CONTEXT_NOT_PUBLISHED', null, null); continue; }
    const ctx = contextOf(section), order = ctx.order.get(id);
    if (!Number.isInteger(order)) { put('rejected', 'ATLAS_ITEM_NOT_FOUND', null, null); continue; }
    const row = layer.rows.find(r => Number(r.order_index) === order);
    const before = row ? L.canonical(L.glossValue(row)) : null;
    if (problem) { put('rejected', problem, before, null); continue; }
    seen.add(dupKey);
    if (c.replacement != null && c.replacement !== '') {
      const words = (L.AI.rowPayloadFromData(found[0].item) || { words: [] }).words.length;
      const v = L.glossValue(c.replacement), rawMwe = c.replacement.mwe || [];
      if (v.glosses.length !== words || v.glosses.some(g => L.badGloss(g.gloss)) || rawMwe.some(m => !m || typeof m !== 'object')
        || v.mwe.some(m => !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 0 || m.to <= m.from || m.to >= words || L.badGloss(m.gloss))) { put('rejected', 'CORRECTION_GLOSS_INVALID', before, null); continue; }
    }
    const after = L.glossText(c.replacement);
    if (before === after) { put('noop', null, before, after); continue; }
    if (before !== L.glossText(c.expected)) { put('rejected', 'CORRECTION_EXPECTED_MISMATCH', before, null); continue; }
    const value = after == null ? null : JSON.parse(after);
    if (value == null) layer.rows = layer.rows.filter(r => r !== row);
    else if (row) { row.glosses = value.glosses; row.mwe = value.mwe; row.model = 'dot'; }
    else layer.rows.push({ order_index: order, key: '', model: 'dot', glosses: value.glosses, mwe: value.mwe });
    touchedLayers.add(section.id);
    put('applied', null, before, after);
  }
  if (!touched.size && !touchedLayers.size) return { unchanged: true, results: out };

  // A corrected section: marks keep their key (content_pack_sha256 unchanged), the translation is not part of a mark.
  for (const s of sections) if (touched.has(s.id)) hebrewIdentity(s);
  // Every layer of a changed section: each row's key follows its item's Hebrew and (corrected) Russian.
  for (const sid of new Set([...touched, ...touchedLayers])) {
    const layer = layerOf(sid); if (!layer) continue;
    const s = sections.find(x => x.id === sid), byOrder = new Map(AW.glossRows(contextOf(s)).map(r => [r.order_index, r]));
    layer.rows = layer.rows.map(r => { const src = byOrder.get(Number(r.order_index)); return src ? { ...r, key: rowGlossKey(src) } : r; })
      .sort((a, b) => a.order_index - b.order_index);
    touchedLayers.add(sid);
  }

  const work = path.join(dir, '..', '.work-' + ATLAS + '-' + crypto.randomUUID());
  try {
    const write = (n, v) => { const p = path.join(work, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' || Buffer.isBuffer(v) ? v : JSON.stringify(v)); };
    // The search builder reads every section; only the touched ones are new bytes.
    for (const s of sections) {
      if (touched.has(s.id)) write('sections/' + s.id + '.json', s);
      else { fs.mkdirSync(path.join(work, 'sections'), { recursive: true }); fs.copyFileSync(path.join(dir, 'sections', s.id + '.json'), path.join(work, 'sections', s.id + '.json')); }
    }
    write('index.json', indexBytes);
    execFileSync(process.execPath, [searchScript || path.join(__dirname, '..', 'scripts', 'atlas', 'build-search-index.cjs'), work], { stdio: 'ignore' });
    const nextIndex = readJson(path.join(work, 'index.json')), search = readJson(path.join(work, 'search.json'));
    for (const s of sections) if (nextIndex.sections_sha256[s.id] !== sha(fs.readFileSync(path.join(work, 'sections', s.id + '.json')))) throw coded('ATLAS_EDITION_SECTION', 500);
    if (nextIndex.search_sha256 !== sha(fs.readFileSync(path.join(work, 'search.json')))) throw coded('ATLAS_EDITION_SEARCH', 500);
    for (const [n, h] of Object.entries(search.shards || {})) if (!/^search-[a-z-]+\.json$/.test(n) || sha(fs.readFileSync(path.join(work, n))) !== h) throw coded('ATLAS_EDITION_SHARD', 500);
    const replaced = [...touched].map(sid => 'sections/' + sid + '.json')
      .concat([...touchedLayers].map(sid => 'context-ai/' + sid + '.json'))
      .concat(Object.keys(search.shards || {}), ['search.json']);
    for (const sid of touchedLayers) write('context-ai/' + sid + '.json', layerOf(sid));
    if (fs.existsSync(path.join(dir, 'train', 'find.json'))) {
      const find = readJson(path.join(dir, 'train', 'find.json'));
      find.built_from = { ...(find.built_from || {}), sections: nextIndex.sections_sha256 };
      write('train/find.json', find);
      replaced.push('train/find.json');
    }
    replaced.push('index.json');
    // The previous bytes of every file this batch replaces, for a manual restore; then the switch, index.json last.
    const history = path.join(historyDir, String(batchId || crypto.randomUUID()).replace(/[^A-Za-z0-9_-]/g, '_'));
    for (const n of replaced) {
      const from = path.join(dir, n);
      if (!fs.existsSync(from)) continue;
      fs.mkdirSync(path.dirname(path.join(history, n)), { recursive: true });
      fs.copyFileSync(from, path.join(history, n));
    }
    fs.writeFileSync(path.join(history, 'REVISION.json'), JSON.stringify({ before: base.revision, after: sha(fs.readFileSync(path.join(work, 'index.json'))) }));
    for (const n of replaced) {
      const to = path.join(dir, n), tmp = to + '.next-' + process.pid;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(path.join(work, n), tmp);
      fs.renameSync(tmp, to);
    }
    return { revision: revisionOf(dir), results: out, sections: [...new Set([...touched, ...touchedLayers])].sort() };
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

module.exports = { buildCorrected97002, revisionOf, ATLAS };
