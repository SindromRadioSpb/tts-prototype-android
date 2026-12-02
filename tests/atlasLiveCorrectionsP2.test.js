'use strict';
// Live corrections, phase 2: the atlas 97002 (in place) and the RC3.2 pointer on the client
// (docs/superpowers/plans/2026-12-02-live-corpora-p2-rc32-97002.md). The RC3.2 builder was proved on the real edition
// from production (commit message); its edition is not in git.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), { execFileSync } = require('node:child_process');
const { openDb } = require('./helpers/newsDb.cjs');
const { createLiveEditions } = require('../publication/liveEditions');
const { createAtlasCorrections, normalize } = require('../lib/atlasCorrections');
const M = require('../lib/atlas97002Live');
const B = require('../scripts/atlas/build-train-bank.cjs');
const AW = require('../public/js/atlas-words.js');
const RM = require('../public/js/reader-morph.js');
const AT = require('../public/js/atlas-train');
const { rowGlossKey } = require('../publication/glossRowKey');
const ROOT = path.join(__dirname, '..');

const WORDS = [['מבוא', 'מָבוֹא', 'Введение'], ['ספר טוב', 'סֵפֶר טוֹב', 'Заклёпка'], ['שלום עולם', 'שָׁלוֹם עוֹלָם', 'Болт']];
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'atlas-97002-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'atlas', 'a97002');
  const write = (n, v) => { const p = path.join(dir, n); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, typeof v === 'string' ? v : JSON.stringify(v)); };
  const sections = Array.from({ length: 3 }, (_, i) => ({ schema: 'linguistpro.atlas-reader-section.1.0.0', atlas_id: 'a97002', id: 's0' + i + '-fx', title_he: 'פרק', title_ru: 'Раздел', first: i + 1, last: i + 1,
    content_pack_sha256: require('node:crypto').createHash('sha256').update('pack' + i).digest('hex'), terms: {},
    pages: [{ page: i + 1, image: '/data/atlas/a97002/assets/x.png', items: WORDS.map((w, k) => ({ id: 'a97002:p' + (i + 1) + ':b00' + (k + 1), type: 'block', kind: 'prose', y: k, he: w[0], he_niqqud: w[1], ru: w[2] + ' ' + i })) }] }));
  for (const s of sections) write('sections/' + s.id + '.json', s);
  write('index.json', { schema: 'linguistpro.atlas-reader-index.1.0.0', atlas_id: 'a97002', sections: sections.map(s => ({ id: s.id })) });
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/atlas/build-search-index.cjs'), dir], { stdio: 'ignore' });
  write('train/find.json', B.buildFindBank(sections, JSON.parse(fs.readFileSync(path.join(dir, 'index.json'))).sections_sha256, 'a97002'));
  for (const s of sections) {
    const rows = AW.glossRows(AW.sectionContext('a97002', s, null));
    write('context-ai/' + s.id + '.json', { schema: 'word-gloss-ai-layer-v1', atlas: 'a97002', section: s.id, content_pack_sha256: s.content_pack_sha256,
      rows: rows.map(r => ({ order_index: r.order_index, key: rowGlossKey(r), model: 'fx', glosses: RM.words(r.he_niqqud).map(() => ({ gloss: 'слово' })), mwe: [] })) });
  }
  return { root, dir, sections };
}
const read = (f, n) => JSON.parse(fs.readFileSync(path.join(f.dir, n)));
const batch = (atlas, changes) => ({ batch: { label: 'аудит' }, targets: [{ atlas_id: atlas, changes }] });

async function setup(t) {
  const f = fixture(t);
  const db = await openDb(['105_publication_corrections.sql', '107_live_edition_pointers.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const live = createLiveEditions({ db });
  const corr = createAtlasCorrections({ db, liveEditions: live,
    genesis: async id => { assert.equal(id, 'a97002'); return { revision: M.revisionOf(f.dir), mutable: true }; },
    build: opts => M.buildCorrected97002({ dir: f.dir, historyDir: path.join(f.root, 'history'), ...opts }) });
  return { f, live, corr };
}

test('97002: a translation correction replaces the files in place and keeps every mark key', async t => {
  const { f, live, corr } = await setup(t);
  const before = Object.fromEntries(f.sections.map(s => [s.id, read(f, 'sections/' + s.id + '.json')]));
  const rev0 = M.revisionOf(f.dir);
  const r = await corr.apply({ id: 'ed', kind: 'editor' }, batch('a97002', [{ item_id: 'a97002:p2:b002', field: 'russian', expected: 'Заклёпка 1', replacement: 'Заклёпочное соединение 1' }]), { idempotencyKey: 'k1' });
  assert.equal(r.applied, 1);
  assert.equal(r.edition, M.revisionOf(f.dir)); assert.notEqual(r.edition, rev0);
  const p = await live.get('atlas', 'a97002');
  assert.equal(p.payload.revision, r.edition); assert.equal(p.payload.in_place, true);
  const after = read(f, 'sections/s01-fx.json');
  assert.equal(after.pages[0].items[1].ru, 'Заклёпочное соединение 1');
  assert.equal(after.content_pack_sha256, before['s01-fx'].content_pack_sha256);
  for (const s of f.sections) {
    const a = AW.sectionContext('a97002', before[s.id], null), b = AW.sectionContext('a97002', read(f, 'sections/' + s.id + '.json'), null);
    assert.deepEqual([...b.textKeys], [...a.textKeys]); assert.deepEqual([...b.order], [...a.order]);
  }
  const occ = AW.occurrence(AW.sectionContext('a97002', before['s01-fx'], RM), 'a97002:p2:b002', 0, 'ספר', 'he');
  assert.ok(AW.verifyOccurrence(occ, AW.sectionContext('a97002', after, RM)), 'a mark on the corrected row survives');
  // the layer row of the corrected item carries the new key; search and the Find bank follow
  const layer = read(f, 'context-ai/s01-fx.json'), rows = AW.glossRows(AW.sectionContext('a97002', after, null));
  for (const e of layer.rows) assert.equal(e.key, rowGlossKey(rows.find(x => x.order_index === e.order_index)));
  const index = read(f, 'index.json');
  assert.equal(AT.findBankStatus(read(f, 'train/find.json'), index, 'a97002'), 'ready');
  assert.match(fs.readFileSync(path.join(f.dir, 'search-previews.json'), 'utf8') + fs.readFileSync(path.join(f.dir, 'search.json'), 'utf8'), /Заклёпочное/);
  // the replaced files are kept for a manual restore
  const hist = fs.readdirSync(path.join(f.root, 'history'));
  assert.equal(hist.length, 1);
  assert.equal(JSON.parse(fs.readFileSync(path.join(f.root, 'history', hist[0], 'sections/s01-fx.json'))).pages[0].items[1].ru, 'Заклёпка 1');
  // rollback: the reverse correction
  const back = await corr.rollback({ id: 'ed', kind: 'editor' }, { batchId: r.batch_id });
  assert.equal(back.applied, 1);
  assert.equal(read(f, 'sections/s01-fx.json').pages[0].items[1].ru, 'Заклёпка 1');
});

test('97002: a gloss correction finds the row by its order and checks the expected value', async t => {
  const { f, corr } = await setup(t);
  const layer = read(f, 'context-ai/s00-fx.json'), row = layer.rows.find(r => r.order_index === 1);
  const expected = { glosses: row.glosses, mwe: [] }, replacement = { glosses: [{ gloss: 'книга' }, { gloss: 'хорошая' }], mwe: [] };
  const wrong = await corr.apply({ id: 'ed', kind: 'editor' }, batch('a97002', [{ item_id: 'a97002:p1:b002', field: 'gloss', expected: { glosses: [{ gloss: 'x' }, { gloss: 'y' }], mwe: [] }, replacement }]), { idempotencyKey: 'g0' });
  assert.equal(wrong.results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
  const r = await corr.apply({ id: 'ed', kind: 'editor' }, batch('a97002', [{ item_id: 'a97002:p1:b002', field: 'gloss', expected, replacement }]), { idempotencyKey: 'g1' });
  assert.equal(r.applied, 1);
  assert.deepEqual(read(f, 'context-ai/s00-fx.json').rows.find(x => x.order_index === 1).glosses, replacement.glosses);
  const short = await corr.apply({ id: 'ed', kind: 'editor' }, batch('a97002', [{ item_id: 'a97002:p1:b002', field: 'gloss', expected: replacement, replacement: { glosses: [{ gloss: 'одна' }], mwe: [] } }]), { idempotencyKey: 'g2' });
  assert.equal(short.results[0].code, 'CORRECTION_GLOSS_INVALID');
});

test('a batch names one atlas, and an item id must belong to its atlas', () => {
  assert.throws(() => normalize({ batch: { label: 'x' }, targets: [
    { atlas_id: 'a97001', changes: [{ item_id: 'a97001:p1:b001', expected: 'a', replacement: 'b' }] },
    { atlas_id: 'a97002', changes: [{ item_id: 'a97002:p1:b001', expected: 'a', replacement: 'b' }] }] }), /PUBLICATION_INPUT_INVALID/);
  const n = normalize(batch('a97001rc32', [{ item_id: 'a97001:p1:b001', expected: 'a', replacement: 'b' }, { item_id: 'a97001rc32:p1:b001', expected: 'a', replacement: 'b' }]));
  assert.equal(n.changes[0].item_id, '', 'a 97001 id is not an RC3.2 item');
  assert.equal(n.changes[1].item_id, 'a97001rc32:p1:b001');
});

test('RC3.2 on the client: the pointer names the revision, its context pin and a source binding to that edition', async () => {
  delete require.cache[require.resolve('../public/js/atlas-edition.js')];
  const E = require('../public/js/atlas-edition.js');
  const basis = E.basisFor('a97001rc32'), hex = c => c.repeat(64);
  assert.equal(E.pinFor('a97001rc32').revision, basis.revision);
  const payload = { atlas_id: 'a97001rc32', revision: hex('a'), manifest_sha256: hex('b'), context_pin: hex('c'), basis: basis.revision };
  const fetch = async () => ({ status: 200, ok: true, json: async () => ({ ok: true, payload }) });
  const pin = await E.resolve('a97001rc32', { fetch, force: true });
  assert.equal(pin.revision, hex('a'));
  const rel = E.nativeReleaseFor(hex('a'));
  assert.equal(rel.contextPin, hex('c'));
  assert.equal(rel.sourceBinding.edition_revision, hex('a')); assert.equal(rel.sourceBinding.edition_manifest_sha256, hex('b'));
  assert.equal(rel.sourceBinding.source_pdf_sha256, E.rc32SourceBinding.source_pdf_sha256, 'the PDF binding stays the code one');
  // the 97001 pointer is independent
  assert.equal(E.pinFor('a97001').revision, E.pin.revision);
  // a pointer of another basis (a newer release in code) is not adopted
  const stale = { ...payload, revision: hex('d'), basis: hex('e') };
  const pin2 = await E.resolve('a97001rc32', { fetch: async () => ({ status: 200, ok: true, json: async () => ({ ok: true, payload: stale }) }), force: true });
  assert.equal(pin2.revision, basis.revision);
  delete require.cache[require.resolve('../public/js/atlas-edition.js')];
});
