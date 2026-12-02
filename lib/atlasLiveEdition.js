'use strict';
// A corrected edition of the engineering atlas 97001 (spec docs/superpowers/specs/2026-12-01-live-corpora-design.md §4,
// plan docs/superpowers/plans/2026-12-01-live-corpora-p1-atlas.md). dot corrects the Russian of a page item (`russian`)
// or its «В контексте (ИИ)» row (`gloss`); the result is a new immutable edition next to the old one plus a new prepared
// context pack, and the caller moves the live pointer to both.
//
// What must not move for a learner:
//  - word marks: they are keyed by the section's edition key, which changes with every revision. Every section of the
//    new edition carries scoped occurrence_compatibility with the exact previous keys and identity "hebrew", so a
//    mark keeps its key and a corrected translation does not invalidate it (atlas-words.js sameSource);
//  - the Find bank and the glossary (no translation in them): kept, only the section hashes are re-bound;
//  - page images: hard links to the previous edition.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto'), { execFileSync } = require('node:child_process');
const Edition = require('./atlasEdition');
const AW = require('../public/js/atlas-words.js');
const Contract = require('../public/js/atlas-context-contract.js');
const Addressed = require('../public/js/atlas-context-addressed.js');
const ReaderMorph = require('../public/js/reader-morph.js');
const { rowGlossKey } = require('../publication/glossRowKey');

const ATLAS = 'a97001', RC32 = 'a97001rc32', HASH = /^[a-f0-9]{64}$/, MAX_TEXT = 2000, BUILDER = 'atlas-live-correction-1';
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])]));
  return v;
}
const canonical = v => JSON.stringify(stable(v));
const readJson = p => JSON.parse(fs.readFileSync(p, 'utf8'));

// The browser's WordGlossAI.rowPayloadFromData for the context contract: the same key and words (tests prove the
// recomputed source_revision equals the published one).
const AI = {
  rowPayloadFromData(row) {
    const niq = String(row && (row.he_niqqud || row.hebrew_niqqud) || '').trim();
    const words = niq ? ReaderMorph.words(niq) : ReaderMorph.words(String(row && (row.he || row.he_plain) || ''));
    if (!words.length) return null;
    return { key: rowGlossKey(row), words: words.map(w => ({ w })) };
  },
};
const PURPOSES = [['lexical', undefined], ['term_context', { purpose: 'term_context' }]];
// RC3.2 (plan 2026-12-02-live-corpora-p2) is the native edition of the same book stored under a97001 and projected by the
// Room into a97001rc32 identities (AtlasEdition.projectCorpus). Its learners' keys and context rows live on the projection.
const EditionClient = require('../public/js/atlas-edition.js');
const viewOf = (atlas, section) => atlas === RC32 ? EditionClient.projectCorpus(section, '/data/atlas-editions/a97001/' + section.structure_revision + '/') : section;
const unproject = v => JSON.parse(JSON.stringify(v).replace(/a97001rc32(?=[:/"])/g, 'a97001'));
const rawIdOf = (atlas, id) => atlas === RC32 ? String(id).replace(/^a97001rc32:/, 'a97001:') : String(id);
const contextOf = (section, opts, atlas = ATLAS) => AW.sectionContext(atlas, viewOf(atlas, section), null, opts);
async function sourceRevision(section) {
  return Contract.revision(Contract.describe(AW.glossRows(contextOf(section)), AI));
}
async function expectedRows(section) { return Contract.describe(AW.glossRows(contextOf(section)), AI); }

// {glosses:[{gloss, wrong_hint?}], mwe:[{from,to,gloss}]} | null — compared on these two fields only.
function glossValue(row) { return row ? { glosses: (row.glosses || []).map(g => ({ gloss: String(g && g.gloss || ''), ...(g && g.wrong_hint ? { wrong_hint: true } : {}) })), mwe: (row.mwe || []).map(m => ({ from: m && m.from, to: m && m.to, gloss: String(m && m.gloss || '') })) } : null; }
const badGloss = g => !g.trim() || g.length > 120 || /[א-ת]/.test(g);
const glossText = v => v == null || v === '' ? null : canonical(glossValue(v));

function locateItems(sections, id) {
  const out = [];
  for (const s of sections) for (const p of s.pages || []) for (const it of p.items || []) if (it && it.id === id) out.push({ section: s, item: it });
  return out;
}
function replacementProblem(c, allowEmpty) {
  if (c.field === 'russian') {
    if (typeof c.expected !== 'string' || typeof c.replacement !== 'string') return 'CORRECTION_INPUT_INVALID';
    const r = c.replacement.trim();
    if ((!r && !allowEmpty) || r.length > MAX_TEXT || /[\r\n]/.test(c.replacement)) return 'CORRECTION_REPLACEMENT_INVALID';
    return null;
  }
  if (c.field === 'gloss') {
    if (c.replacement == null || c.replacement === '') return allowEmpty ? null : 'CORRECTION_REPLACEMENT_INVALID';
    const v = c.replacement;
    if (typeof v !== 'object' || !Array.isArray(v.glosses) || (v.mwe != null && !Array.isArray(v.mwe))) return 'CORRECTION_REPLACEMENT_INVALID';
    return null;
  }
  return 'CORRECTION_FIELD_UNSUPPORTED';
}

// Scoped compatibility with the keys the learner's marks carry now (computed from the previous section).
function compatibilityFor(previous, atlas = ATLAS) {
  const purposes = {}, prior = previous.occurrence_compatibility || {};
  const list = atlas === RC32 ? Object.keys(prior.purposes || {}).map(n => [n, n === 'lexical' ? undefined : { purpose: n }]) : PURPOSES;
  for (const [name, opts] of list) {
    const ctx = contextOf(previous, opts, atlas);
    const rows = [];
    ctx.items.forEach((it, id) => rows.push({ id, order_index: ctx.order.get(id), text_key: ctx.textKeys.get(id), he: String(it.he || ''), he_niqqud: String(it.he_niqqud || '') }));
    rows.sort((a, b) => a.order_index - b.order_index);
    purposes[name] = { rows };
  }
  return atlas === RC32 ? unproject({ ...prior, identity: 'hebrew', purposes }) : { identity: 'hebrew', purposes };
}

function contextPackDir(roots, pin, atlas = ATLAS) {
  for (const r of roots) { const d = r && path.join(r, atlas, pin); if (d && fs.existsSync(path.join(d, 'manifest.json'))) return d; }
  throw coded('ATLAS_CONTEXT_UNAVAILABLE', 503);
}

// The published edition was made by earlier builders; today's glossary builder would write a different terms.json.
// So the corrected edition publishes exactly the files of the previous one: those it rewrote (sections, index, search,
// Find bank binding, structure migration) with new hashes, every other file (glossary, page images) as a hard link.
function stageCorrected(work, editionsDir, baseDir, baseManifest, revision, sections) {
  const files = {};
  for (const [n, entry] of Object.entries(baseManifest.files)) {
    const p = path.join(work, n);
    if (fs.existsSync(p)) { const b = fs.readFileSync(p); files[n] = { sha256: sha(b), bytes: b.length }; }
    else files[n] = { ...entry };
  }
  const index = readJson(path.join(work, 'index.json')), search = readJson(path.join(work, 'search.json'));
  // A shard the search names but the previous edition never published (search-phrases.json) is published now.
  for (const n of Object.keys(search.shards || {})) if (!files[n] && /^search-[a-z-]+\.json$/.test(n) && fs.existsSync(path.join(work, n))) { const b = fs.readFileSync(path.join(work, n)); files[n] = { sha256: sha(b), bytes: b.length }; }
  for (const s of sections) if (index.sections_sha256[s.id] !== files['sections/' + s.id + '.json'].sha256) throw coded('ATLAS_EDITION_SECTION', 500);
  if (index.search_sha256 !== files['search.json'].sha256 || JSON.stringify(search.sections_sha256) !== JSON.stringify(index.sections_sha256)) throw coded('ATLAS_EDITION_SEARCH', 500);
  for (const [n, h] of Object.entries(search.shards || {})) if (!files[n] || files[n].sha256 !== h) throw coded('ATLAS_EDITION_SHARD', 500);
  if (require('../public/js/atlas-train').findBankStatus(readJson(path.join(work, 'train/find.json')), index, ATLAS) !== 'ready') throw coded('ATLAS_EDITION_FIND', 500);
  const manifest = { schema: 'linguistpro.atlas-edition.1', atlas_id: ATLAS, structure_revision: revision, files };
  const manifestBytes = Buffer.from(JSON.stringify(manifest)), manifestSha = sha(manifestBytes);
  const dest = path.join(editionsDir, ATLAS, revision);
  if (fs.existsSync(dest)) { Edition.verifyDirectory(dest, manifestSha); return { destination: dest, manifest_sha256: manifestSha }; }
  const staging = path.join(editionsDir, ATLAS, '.install-' + crypto.randomUUID());
  try {
    for (const n of Object.keys(files)) {
      const to = path.join(staging, n), from = path.join(work, n);
      fs.mkdirSync(path.dirname(to), { recursive: true });
      if (fs.existsSync(from)) fs.copyFileSync(from, to); else fs.linkSync(path.join(baseDir, n), to);
    }
    fs.writeFileSync(path.join(staging, 'manifest.json'), manifestBytes, { flag: 'wx' });
    fs.writeFileSync(path.join(staging, 'READY.json'), JSON.stringify({ manifest_sha256: manifestSha }), { flag: 'wx' });
    Edition.verifyDirectory(staging, manifestSha);
    fs.renameSync(staging, dest);
  } catch (e) { fs.rmSync(staging, { recursive: true, force: true }); throw e; }
  return { destination: dest, manifest_sha256: manifestSha };
}

// base: { revision, manifest_sha256, context_pin }. changes: [{ item_id, field, expected, replacement }].
// allowRemove: a rollback may remove a gloss row it had added / restore an empty one.
// → { unchanged:true, results } | { revision, manifest_sha256, context_pin, results, sections }
async function buildCorrected({ editionsDir, contextRoot, gitContextRoot, audioRoot = null, base, changes, batchId, allowRemove = false, searchScript, atlas = ATLAS }) {
  if (atlas !== ATLAS && atlas !== RC32) throw coded('ATLAS_UNSUPPORTED', 400);
  if (!base || !HASH.test(String(base.revision)) || !HASH.test(String(base.manifest_sha256)) || !HASH.test(String(base.context_pin))) throw coded('ATLAS_BASE_INVALID', 500);
  const baseDir = path.join(editionsDir, ATLAS, base.revision);
  const manifest = Edition.verifyDirectory(baseDir, base.manifest_sha256);
  const index = readJson(path.join(baseDir, 'index.json'));
  const previous = index.sections.map(s => readJson(path.join(baseDir, 'sections', s.id + '.json')));
  const sections = previous.map(s => JSON.parse(JSON.stringify(s)));
  const packDir = contextPackDir([contextRoot, gitContextRoot], base.context_pin, atlas);
  const packManifestBytes = fs.readFileSync(path.join(packDir, 'manifest.json'));
  if (sha(packManifestBytes) !== base.context_pin) throw coded('ATLAS_CONTEXT_MANIFEST_HASH', 500);
  const packManifest = JSON.parse(packManifestBytes);
  const layers = new Map(); // section id → layer (loaded lazily)
  const layerOf = sid => {
    if (!layers.has(sid)) {
      const entry = packManifest.files[sid + '.json'];
      layers.set(sid, entry ? readJson(path.join(packDir, sid + '.json')) : null);
    }
    return layers.get(sid);
  };

  const results = [], seen = new Set(), touched = new Set(), touchedLayers = new Set();
  const ordered = changes.map((c, i) => ({ c, i })).sort((a, b) => (a.c.field === 'gloss') - (b.c.field === 'gloss'));
  const out = new Array(changes.length);
  for (const { c, i } of ordered) {
    const put = (status, code, before, after) => { out[i] = { item_id: c.item_id, field: c.field, status, ...(code ? { code } : {}), before, after }; };
    const id = String(c.item_id || '');
    const dupKey = c.field + '\u0000' + id;
    const problem = replacementProblem(c, allowRemove) || (seen.has(dupKey) ? 'CORRECTION_ROW_DUPLICATE' : null);
    const found = id ? locateItems(sections, rawIdOf(atlas, id)) : [];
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
    } else {
      const sid = found[0].section.id, layer = layerOf(sid);
      if (!layer) { put('rejected', 'ATLAS_CONTEXT_NOT_PUBLISHED', null, null); continue; }
      const row = layer.rows.find(r => r.row_id === id);
      const before = row ? canonical(glossValue(row)) : null;
      if (problem) { put('rejected', problem, before, null); continue; }
      seen.add(dupKey);
      // The shape the context contract accepts: one gloss per word of the row, short Russian text.
      if (c.replacement != null && c.replacement !== '') {
        const words = (AI.rowPayloadFromData(found[0].item) || { words: [] }).words.length;
        const v = glossValue(c.replacement);
        const rawMwe = c.replacement.mwe || [];
        if (v.glosses.length !== words || v.glosses.some(g => badGloss(g.gloss))
          || rawMwe.some(m => !m || typeof m !== 'object') || v.mwe.some(m => !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 0 || m.to <= m.from || m.to >= words || badGloss(m.gloss))) { put('rejected', 'CORRECTION_GLOSS_INVALID', before, null); continue; }
      }
      const after = glossText(c.replacement);
      if (before === after) { put('noop', null, before, after); continue; }
      if (before !== glossText(c.expected)) { put('rejected', 'CORRECTION_EXPECTED_MISMATCH', before, null); continue; }
      const value = after == null ? null : JSON.parse(after);
      if (value == null) layer.rows = layer.rows.filter(r => r.row_id !== id);
      else if (row) { row.glosses = value.glosses; row.mwe = value.mwe; row.model = 'dot'; }
      else layer.rows.push({ row_id: id, order_index: -1, key: '', model: 'dot', glosses: value.glosses, mwe: value.mwe });
      touchedLayers.add(sid);
      put('applied', null, before, after);
    }
  }
  results.push(...out);
  if (!touched.size && !touchedLayers.size) return { unchanged: true, results };

  // New sections: every one is re-bound to the new revision, so every one keeps its learners' keys.
  for (let k = 0; k < sections.length; k++) {
    const s = sections[k];
    s.occurrence_compatibility = compatibilityFor(previous[k], atlas);
    if (touched.has(s.id)) s.content_pack_sha256 = sha(canonical({ pages: s.pages, terms: s.terms }));
    delete s.structure_revision;
  }
  const revision = sha(canonical({ builder: BUILDER, ...(atlas === RC32 ? { atlas } : {}), base_revision: base.revision, batch_id: String(batchId || ''), sections }));
  for (const s of sections) s.structure_revision = revision;

  const work = path.join(editionsDir, ATLAS, '.work-' + crypto.randomUUID());
  try {
    const write = (n, bytes) => { const p = path.join(work, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, bytes); };
    for (const s of sections) write('sections/' + s.id + '.json', JSON.stringify(s));
    write('index.json', JSON.stringify({ ...index, structure_revision: revision }));
    const migration = readJson(path.join(baseDir, 'structure-migration.json'));
    write('structure-migration.json', JSON.stringify({ ...migration, revision }));
    // The search index carries the translation: rebuilt by the atlas's own builder (it also re-binds index.json).
    execFileSync(process.execPath, [searchScript || path.join(__dirname, '..', 'scripts', 'atlas', 'build-search-index.cjs'), work], { stdio: 'ignore' });
    const rebuiltIndex = readJson(path.join(work, 'index.json'));
    const find = readJson(path.join(baseDir, 'train/find.json'));
    find.built_from = { ...(find.built_from || {}), sections: rebuiltIndex.sections_sha256 };
    write('train/find.json', JSON.stringify(find));
    const staged = stageCorrected(work, editionsDir, baseDir, manifest, revision, sections);
    let tmp = null;
    try {
    // The prepared context pack follows: changed sections get the new source revision and row keys.
    const files = { ...packManifest.files };
    const packOut = new Map();
    let describe = expectedRows, extra = {};
    if (atlas === RC32) {
      // RC3.2 reads its layer through the addressed map: every entry's guard is the exact row (its id, key, Russian and
      // source_context, which names the edition revision). A guard that matched the previous row is re-bound to the
      // corrected one; the map names the new revision.
      const am = packManifest.alignment_adapter;
      if (!am || am.path !== 'addressed-map.json') throw coded('ATLAS_CONTEXT_ADAPTER', 500);
      const mapIn = fs.readFileSync(path.join(packDir, am.path));
      if (sha(mapIn) !== am.sha256) throw coded('ATLAS_CONTEXT_ADAPTER', 500);
      const doc = JSON.parse(mapIn);
      const rowsOf = list => { const m = new Map(); for (const sec of list) for (const r of AW.glossRows(contextOf(sec, { purpose: 'inspection' }, RC32))) m.set(r.id, r); return m; };
      const oldRows = rowsOf(previous), newRows = rowsOf(sections);
      const tuple = (r, key) => JSON.stringify([String(r.id), r.order_index, key, r.he || '', r.he_niqqud || '', r.ru || '', r.row_type || 'block', r.source_context || null]);
      doc.edition_revision = revision;
      for (const e of doc.entries) {
        const o = oldRows.get(e.row_id), n = newRows.get(e.row_id), po = o && AI.rowPayloadFromData(o), pn = n && AI.rowPayloadFromData(n);
        if (!po || !pn || tuple(o, po.key) !== tuple(e.guard, e.guard.key)) continue;
        e.guard = { ...e.guard, id: n.id, order_index: n.order_index, key: pn.key, he: n.he, he_niqqud: n.he_niqqud, ru: n.ru, row_type: n.row_type, source_context: n.source_context };
      }
      const mapBytes = Buffer.from(JSON.stringify(doc));
      const adapter = await Addressed.create({ purpose: Addressed.PURPOSE, bytes: mapBytes, sha256: sha(mapBytes), editionRevision: revision,
        sourcePdfSha256: packManifest.source_pdf_sha256, sourceOverlayManifestSha256: packManifest.source_overlay_manifest_sha256 || null,
        crypto: crypto.webcrypto, contract: Contract, ai: AI });
      describe = async sec => adapter.describe(AW.glossRows(contextOf(sec, { purpose: 'inspection' }, RC32)));
      extra = { alignment_adapter: { ...am, sha256: sha(mapBytes), bytes: mapBytes.length } };
      packOut.set(am.path, mapBytes);
    }
    for (const s of sections) {
      const name = s.id + '.json';
      if (!files[name]) continue;
      // Every section: its rows' source_context names the edition revision, which is part of the source revision.
      const layer = JSON.parse(JSON.stringify(layerOf(s.id)));
      const expected = await describe(s), rev = await Contract.revision(expected);
      const byId = new Map(expected.map(r => [r.id, r]));
      layer.rows = layer.rows.filter(r => byId.has(r.row_id)).map(r => ({ ...r, order_index: byId.get(r.row_id).order_index, key: byId.get(r.row_id).key }))
        .sort((a, b) => a.order_index - b.order_index);
      layer.source_revision = rev;
      const checked = Contract.validate(layer, expected, { atlas, section: s.id, revision: rev, allowPartial: atlas === RC32 || layer.coverage_mode === 'partial' });
      if (!checked.ok) throw Object.assign(coded('ATLAS_CONTEXT_INVALID', 500), { detail: checked.errors && checked.errors.slice(0, 5) });
      const bytes = Buffer.from(JSON.stringify(layer));
      files[name] = { ...files[name], sha256: sha(bytes), bytes: bytes.length, source_revision: rev };
      packOut.set(name, bytes);
    }
    const nextManifest = { ...packManifest, ...extra, edition_revision: revision, edition_manifest_sha256: staged.manifest_sha256, files };
    const nextManifestBytes = Buffer.from(JSON.stringify(nextManifest));
    const contextPin = sha(nextManifestBytes);
    const dest = path.join(contextRoot, atlas, contextPin);
    if (!fs.existsSync(dest)) {
      tmp = path.join(contextRoot, atlas, '.install-' + crypto.randomUUID());
      fs.mkdirSync(tmp, { recursive: true });
      if (extra.alignment_adapter) fs.writeFileSync(path.join(tmp, extra.alignment_adapter.path), packOut.get(extra.alignment_adapter.path), { flag: 'wx' });
      for (const name of Object.keys(files)) {
        if (packOut.has(name)) fs.writeFileSync(path.join(tmp, name), packOut.get(name), { flag: 'wx' });
        else fs.copyFileSync(path.join(packDir, name), path.join(tmp, name));
      }
      fs.writeFileSync(path.join(tmp, 'manifest.json'), nextManifestBytes, { flag: 'wx' });
      fs.renameSync(tmp, dest);
      tmp = null;
    }
    // RC3.2 recordings are accepted for one revision (atlas-reader audioSource); the Hebrew is unchanged, so the new
    // revision gets the same section files (hard links) and an index naming it.
    if (atlas === RC32 && audioRoot) carryAudio(audioRoot, base.revision, revision);
    return { revision, manifest_sha256: staged.manifest_sha256, context_pin: contextPin, results, sections: [...new Set([...touched, ...touchedLayers])].sort() };
    } catch (e) {
      // The edition's revision names this batch: nothing else uses it, so a failed context step removes it.
      if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
      fs.rmSync(staged.destination, { recursive: true, force: true });
      throw e;
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function carryAudio(audioRoot, from, to) {
  const src = path.join(audioRoot, RC32, from), dest = path.join(audioRoot, RC32, to);
  if (!fs.existsSync(path.join(src, 'index.json')) || fs.existsSync(dest)) return;
  const ix = readJson(path.join(src, 'index.json'));
  if (ix.atlas_id !== RC32 || ix.edition_revision !== from) return;
  const tmp = path.join(audioRoot, RC32, '.install-' + crypto.randomUUID());
  try {
    fs.mkdirSync(tmp, { recursive: true });
    for (const n of fs.readdirSync(src)) if (n !== 'index.json' && /^[A-Za-z0-9_.-]+\.json$/.test(n)) fs.linkSync(path.join(src, n), path.join(tmp, n));
    fs.writeFileSync(path.join(tmp, 'index.json'), JSON.stringify({ ...ix, edition_revision: to }));
    fs.renameSync(tmp, dest);
  } catch (e) { fs.rmSync(tmp, { recursive: true, force: true }); throw e; }
}

// An edition built for a batch that was never journaled: its revision names that batch, so nothing else uses it.
function discardBuilt({ editionsDir, contextRoot, audioRoot = null, atlas = ATLAS, revision, context_pin }) {
  if (HASH.test(String(revision))) fs.rmSync(path.join(editionsDir, ATLAS, revision), { recursive: true, force: true });
  if (HASH.test(String(context_pin))) fs.rmSync(path.join(contextRoot, atlas === RC32 ? RC32 : ATLAS, context_pin), { recursive: true, force: true });
  if (atlas === RC32 && audioRoot && HASH.test(String(revision))) fs.rmSync(path.join(audioRoot, RC32, revision), { recursive: true, force: true });
}

// The same build in a child process (lib/atlasLiveEditionWorker.js), so the server keeps answering meanwhile.
function buildInChild(opts, { timeoutMs = 120000 } = {}) {
  const { fork } = require('node:child_process');
  return new Promise((resolve, reject) => {
    const child = fork(path.join(__dirname, 'atlasLiveEditionWorker.js'), [], { stdio: ['ignore', 'ignore', 'inherit', 'ipc'] });
    let done = false;
    const finish = (fn, v) => { if (done) return; done = true; clearTimeout(timer); fn(v); };
    const timer = setTimeout(() => { child.kill(); finish(reject, coded('ATLAS_BUILD_TIMEOUT', 500)); }, timeoutMs);
    child.once('message', m => m && m.ok ? finish(resolve, m.result)
      : finish(reject, Object.assign(new Error(m && m.message || 'ATLAS_BUILD_FAILED'), { code: m && m.code, status: m && m.status, detail: m && m.detail })));
    child.once('error', e => finish(reject, e));
    child.once('exit', code => finish(reject, coded('ATLAS_BUILD_EXIT_' + code, 500)));
    child.send(opts);
  });
}

module.exports = { buildCorrected, buildInChild, discardBuilt, compatibilityFor, sourceRevision, glossValue, glossText, AI, ATLAS, RC32, viewOf,
  replacementProblem, badGloss, canonical, locateItems };
