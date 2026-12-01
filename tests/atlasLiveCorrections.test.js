'use strict';
// Live corrections of the engineering atlas 97001 (docs/superpowers/plans/2026-12-01-live-corpora-p1-atlas.md).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { atlasLiveFixture } = require('./helpers/atlasLiveFixture.cjs');
const { openDb } = require('./helpers/newsDb.cjs');
const { createLiveEditions } = require('../publication/liveEditions');
const { createAtlasCorrections } = require('../lib/atlasCorrections');
const P = require('../lib/atlasEdition');
const E = require('../public/js/atlas-edition.js');
const AW = require('../public/js/atlas-words.js');
const Contract = require('../public/js/atlas-context-contract.js');
const L = require('../lib/atlasLiveEdition');

const OWNER = { id: 'owner', kind: 'owner' }, DOT = { id: 'ed_dot', kind: 'editor' };
const ITEM = 'a97001:p2:b002';
const sectionOf = (f, revision, sid = 's01-fixture') => JSON.parse(fs.readFileSync(path.join(f.editions, 'a97001', revision, 'sections', sid + '.json')));
const itemOf = (s, id = ITEM) => s.pages.flatMap(p => p.items).find(i => i.id === id);

async function setup(t) {
  const f = await atlasLiveFixture(t);
  const db = await openDb(['105_publication_corrections.sql', '107_live_edition_pointers.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const live = createLiveEditions({ db });
  const corr = createAtlasCorrections({ db, liveEditions: live, build: f.builder, genesis: async () => f.base });
  return { f, db, live, corr };
}
const batch = (changes, label = 'аудит атласа') => ({ batch: { label }, targets: [{ atlas_id: 'a97001', changes }] });

test('a translation correction builds a new edition, moves the pointer and keeps learner mark keys', async t => {
  const { f, live, corr } = await setup(t);
  assert.equal(await live.get('atlas', 'a97001'), null);
  const r = await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1', defect: 'термин' }]), { idempotencyKey: 'k1' });
  assert.equal(r.applied, 1); assert.equal(r.rejected, 0); assert.equal(r.source, 'dot');
  const p = await live.get('atlas', 'a97001');
  assert.equal(p.payload.revision, r.edition); assert.notEqual(p.payload.revision, f.base.revision);
  const before = sectionOf(f, f.base.revision), after = sectionOf(f, p.payload.revision);
  assert.equal(itemOf(after).ru, 'Сила и масса 1');
  // every key of every item, both purposes, is the key a learner's mark already carries
  for (const sid of f.sections.map(s => s.id)) {
    const a = sectionOf(f, f.base.revision, sid), b = sectionOf(f, p.payload.revision, sid);
    for (const opts of [undefined, { purpose: 'term_context' }]) {
      const ka = AW.sectionContext('a97001', a, null, opts), kb = AW.sectionContext('a97001', b, null, opts);
      assert.deepEqual([...kb.textKeys], [...ka.textKeys]); assert.deepEqual([...kb.order], [...ka.order]);
    }
  }
  // a mark made on the corrected row before the correction still verifies
  const RM = require('../public/js/reader-morph.js');
  const occ = AW.occurrence(AW.sectionContext('a97001', before, RM), ITEM, 0, 'ספר', 'he');
  assert.ok(occ);
  assert.ok(AW.verifyOccurrence(occ, AW.sectionContext('a97001', after, RM)), 'mark on the corrected row survives');
  // the search carries the new translation; the page image is the same file (hard link)
  const dir = path.join(f.editions, 'a97001', p.payload.revision);
  assert.match(fs.readFileSync(path.join(dir, 'search-previews.json'), 'utf8') + fs.readFileSync(path.join(dir, 'search.json'), 'utf8'), /масса/);
  const img = 'assets/' + f.pngName;
  assert.equal(fs.statSync(path.join(dir, img)).ino, fs.statSync(path.join(f.editions, 'a97001', f.base.revision, img)).ino);
  assert.equal(P.verifyDirectory(dir, p.payload.manifest_sha256).structure_revision, p.payload.revision);
  // the context pack names the new edition and validates against the corrected rows
  const ctxDir = path.join(f.context, 'a97001', p.payload.context_pin);
  const m = JSON.parse(fs.readFileSync(path.join(ctxDir, 'manifest.json')));
  assert.equal(P.sha(fs.readFileSync(path.join(ctxDir, 'manifest.json'))), p.payload.context_pin);
  assert.equal(m.edition_revision, p.payload.revision); assert.equal(m.edition_manifest_sha256, p.payload.manifest_sha256);
  const layer = JSON.parse(fs.readFileSync(path.join(ctxDir, 's01-fixture.json')));
  const expected = Contract.describe(AW.glossRows(AW.sectionContext('a97001', after, null)), L.AI), rev = await Contract.revision(expected);
  assert.equal(layer.source_revision, rev); assert.equal(m.files['s01-fixture.json'].source_revision, rev);
  assert.equal(Contract.validate(layer, expected, { atlas: 'a97001', section: 's01-fixture', revision: rev }).ok, true);
  // a repeat of the key returns the stored batch and builds nothing
  const again = await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]), { idempotencyKey: 'k1' });
  assert.equal(again.batch_id, r.batch_id);
  assert.equal((await live.get('atlas', 'a97001')).payload.revision, p.payload.revision);
});

test('the pinned client opens the corrected edition and its context by the pointer', async t => {
  const { f, live, corr } = await setup(t);
  await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]));
  const p = (await live.get('atlas', 'a97001')).payload;
  const fetcher = async url => {
    const m = /\/data\/atlas-editions\/a97001\/([0-9a-f]{64})\/(.+)$/.exec(url) || /\/data\/atlas-context\/a97001\/([0-9a-f]{64})\/(.+)$/.exec(url);
    const file = url.includes('atlas-context') ? path.join(f.context, 'a97001', m[1], m[2]) : path.join(f.editions, 'a97001', m[1], m[2]);
    return fs.existsSync(file) ? new Response(fs.readFileSync(file)) : new Response('', { status: 404 });
  };
  const client = E.createClient('a97001', { pin: { atlas_id: 'a97001', revision: p.revision, manifest_sha256: p.manifest_sha256 }, contextPin: p.context_pin, fetch: fetcher, crypto: crypto.webcrypto });
  assert.equal(itemOf(await client.json('sections/s01-fixture.json')).ru, 'Сила и масса 1');
  assert.equal((await client.contextJson('s01-fixture.json')).atlas, 'a97001');
});

test('gloss correction, rejections and rollback', async t => {
  const { f, live, corr } = await setup(t);
  const two = { glosses: [{ gloss: 'слово' }, { gloss: 'слово' }], mwe: [] };
  const r = await corr.apply(DOT, batch([
    { item_id: ITEM, field: 'gloss', expected: two, replacement: { glosses: [{ gloss: 'сила' }, { gloss: 'и вес' }], mwe: [] } },
    { item_id: 'a97001:p3:b001', field: 'gloss', expected: { glosses: [{ gloss: 'слово' }], mwe: [] }, replacement: { glosses: [{ gloss: 'а' }, { gloss: 'б' }], mwe: [] } },
    { item_id: 'a97001:p99:b001', field: 'russian', expected: 'x', replacement: 'y' },
    { item_id: 'a97001:p3:b002', field: 'russian', expected: 'не то', replacement: 'y' },
    { item_id: 'a97001:p3:b003', field: 'russian', expected: 'Скорость тела 2', replacement: 'Скорость тела 2' },
  ]));
  assert.deepEqual(r.results.map(x => x.status + (x.code ? ':' + x.code : '')),
    ['applied', 'rejected:CORRECTION_GLOSS_INVALID', 'rejected:ATLAS_ITEM_NOT_FOUND', 'rejected:CORRECTION_EXPECTED_MISMATCH', 'noop']);
  assert.deepEqual(r.results[0].after, { glosses: [{ gloss: 'сила' }, { gloss: 'и вес' }], mwe: [] });
  const p1 = (await live.get('atlas', 'a97001')).payload;
  const layer = JSON.parse(fs.readFileSync(path.join(f.context, 'a97001', p1.context_pin, 's01-fixture.json')));
  assert.deepEqual(layer.rows.find(x => x.row_id === ITEM).glosses, [{ gloss: 'сила' }, { gloss: 'и вес' }]);
  // a second batch on the same row: its expected is the text after the first
  await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]));
  // rolling back the first batch restores the gloss row; the later translation stays
  const back = await corr.rollback(OWNER, { batchId: r.batch_id });
  assert.equal(back.applied, 1); assert.equal(back.rolled_back_of, r.batch_id);
  const p2 = (await live.get('atlas', 'a97001')).payload;
  const layer2 = JSON.parse(fs.readFileSync(path.join(f.context, 'a97001', p2.context_pin, 's01-fixture.json')));
  assert.deepEqual(layer2.rows.find(x => x.row_id === ITEM).glosses, two.glosses);
  assert.equal(itemOf(sectionOf(f, p2.revision)).ru, 'Сила и масса 1');
  const list = await corr.list({});
  assert.equal(list[0].rolled_back_of, r.batch_id);
  assert.equal(list.find(b => b.batch_id === r.batch_id).rolled_back, 1);
  assert.equal(await corr.owns({ batchId: r.batch_id }), true);
  assert.equal(await corr.owns({ batchId: 'pcb_none' }), false);
  // a repeated rollback returns the same batch
  assert.equal((await corr.rollback(OWNER, { batchId: r.batch_id })).batch_id, back.batch_id);
});

test('rolling back an older correction keeps a later one of the same item', async t => {
  const { f, live, corr } = await setup(t);
  const a = await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]));
  await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и масса 1', replacement: 'Сила и тяжесть 1' }]));
  const back = await corr.rollback(OWNER, { batchId: a.batch_id });
  assert.deepEqual(back.results.map(x => x.status + ':' + (x.code || '')), ['rejected:CORRECTION_EXPECTED_MISMATCH']);
  assert.equal(itemOf(sectionOf(f, (await live.get('atlas', 'a97001')).payload.revision)).ru, 'Сила и тяжесть 1');
});

test('a correction of an edition whose base was removed from the volume still opens (hard links are files)', async t => {
  const { f, live, corr } = await setup(t);
  await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]));
  const p = (await live.get('atlas', 'a97001')).payload;
  fs.rmSync(path.join(f.editions, 'a97001', f.base.revision), { recursive: true, force: true });
  assert.equal(P.verifyDirectory(path.join(f.editions, 'a97001', p.revision), p.manifest_sha256).structure_revision, p.revision);
});

test('input validation', async t => {
  const { corr } = await setup(t);
  await assert.rejects(corr.apply(DOT, { batch: { label: '' }, targets: [] }), /PUBLICATION_INPUT_INVALID/);
  await assert.rejects(corr.apply(DOT, { batch: { label: 'x' }, targets: [{ atlas_id: 'a97002', changes: [{ item_id: 'x' }] }] }), /PUBLICATION_INPUT_INVALID/);
  const r = await corr.apply(DOT, batch([{ item_id: ITEM, field: 'title', expected: 'a', replacement: 'b' }]));
  assert.equal(r.results[0].code, 'CORRECTION_FIELD_UNSUPPORTED');
});

test('public pointer route: code edition until a correction, then the pointer; a pointer of an older basis is ignored', async t => {
  const express = require('express');
  const { installLiveEditionRoutes } = require('../publication/liveEditions');
  const { f, live, corr } = await setup(t);
  const app = express();
  let basis = f.base.revision;
  installLiveEditionRoutes(app, { liveEditions: () => live, genesis: { atlas: async id => id === 'a97001' ? { atlas_id: id, ...f.base, revision: basis === f.base.revision ? f.base.revision : basis } : null } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(r => server.once('listening', r)); t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port + '/api/live-editions/atlas/';
  let j = await (await fetch(url + 'a97001')).json();
  assert.equal(j.live, false); assert.equal(j.payload.revision, f.base.revision); assert.equal(j.payload.basis, f.base.revision);
  assert.equal((await fetch(url + 'a97002')).status, 404);
  assert.equal((await fetch(url + '..%2Fx')).status, 404);
  await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]));
  const res = await fetch(url + 'a97001'); j = await res.json();
  assert.equal(j.live, true); assert.notEqual(j.payload.revision, f.base.revision); assert.equal(j.payload.basis, f.base.revision);
  assert.equal(res.headers.get('etag'), '"' + j.payload.manifest_sha256 + '"');
  assert.equal((await fetch(url + 'a97001', { headers: { 'if-none-match': '"' + j.payload.manifest_sha256 + '"' } })).status, 304);
  basis = 'e'.repeat(64);   // a release shipped another edition in code
  j = await (await fetch(url + 'a97001')).json();
  assert.equal(j.live, false); assert.equal(j.payload.revision, basis);
});

test('client resolve: adopts a pointer of its basis, keeps the last one offline, ignores another basis', async t => {
  const store = new Map();
  global.localStorage = { getItem: k => store.has(k) ? store.get(k) : null, setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  t.after(() => { delete global.localStorage; });
  const fresh = () => { delete require.cache[require.resolve('../public/js/atlas-edition.js')]; return require('../public/js/atlas-edition.js'); };
  let A = fresh();
  const code = A.pinFor('a97001'), hex = c => c.repeat(64);
  const pointer = { atlas_id: 'a97001', revision: hex('1'), manifest_sha256: hex('2'), context_pin: hex('3'), basis: code.revision };
  const answer = (status, body) => async () => new Response(JSON.stringify(body), { status });
  assert.equal((await A.resolve('a97001', { fetch: answer(200, { ok: true, payload: pointer }) })).revision, hex('1'));
  assert.equal(A.client('a97001').revision, hex('1'));
  // a new page load offline: the stored pointer opens
  A = fresh();
  assert.equal((await A.resolve('a97001', { fetch: async () => { throw new Error('offline'); } })).revision, hex('1'));
  // another basis (a newer release in code would not match): back to the code pin, the stored pointer is dropped
  assert.equal((await A.resolve('a97001', { force: true, fetch: answer(200, { ok: true, payload: { ...pointer, basis: hex('9') } }) })).revision, code.revision);
  assert.equal(store.size, 0);
  // the code edition itself (live:false)
  assert.equal((await A.resolve('a97001', { force: true, fetch: answer(200, { ok: true, live: false, payload: { atlas_id: 'a97001', revision: code.revision, manifest_sha256: code.manifest_sha256, context_pin: A.contextPin, basis: code.revision } }) })).revision, code.revision);
  fresh();
});

test('the Mediatheque journal hands an atlas rollback to the atlas', async t => {
  const { createMediaCorrections } = require('../mediaqueue/mediaCorrections');
  const { corr } = await setup(t);
  const r = await corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }]));
  const media = createMediaCorrections({ repo: { rollbackCorrections: async () => { throw new Error('not the Mediatheque'); } }, ownerActor: async () => ({ id: 'owner' }), delegates: [corr] });
  const back = await media.rollback({ batchId: r.batch_id }, {});
  assert.equal(back.rolled_back_of, r.batch_id); assert.equal(back.applied, 1); assert.equal(back.source, 'owner');
});

test('a batch whose journal write fails leaves no orphan edition', async t => {
  const f = await atlasLiveFixture(t);
  const db = await openDb(['105_publication_corrections.sql', '107_live_edition_pointers.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const live = createLiveEditions({ db });
  const broken = { get: live.get, set: async () => { throw new Error('disk full'); } };
  let discarded = null;
  const corr = createAtlasCorrections({ db, liveEditions: broken, build: f.builder, genesis: async () => f.base,
    discard: built => { discarded = built.revision; L.discardBuilt({ editionsDir: f.editions, contextRoot: f.context, ...built }); } });
  await assert.rejects(corr.apply(DOT, batch([{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }])), /disk full/);
  assert.ok(discarded);
  assert.deepEqual(fs.readdirSync(path.join(f.editions, 'a97001')).filter(n => !n.startsWith('.')), [f.base.revision]);
  assert.equal((await (new Promise((res, rej) => db.get('SELECT COUNT(*) n FROM publication_correction_batches', (e, r) => e ? rej(e) : res(r))))).n, 0);
});

test('a malformed gloss expression rejects only that change', async t => {
  const { corr } = await setup(t);
  const two = { glosses: [{ gloss: 'слово' }, { gloss: 'слово' }], mwe: [] };
  const r = await corr.apply(DOT, batch([
    { item_id: ITEM, field: 'gloss', expected: two, replacement: { glosses: [{ gloss: 'а' }, { gloss: 'б' }], mwe: [null] } },
    { item_id: 'a97001:p3:b002', field: 'gloss', expected: two, replacement: { glosses: [{ gloss: 'а' }, { gloss: 'б' }], mwe: [{ from: 5, to: 9, gloss: 'x' }] } },
    { item_id: 'a97001:p4:b002', field: 'gloss', expected: two, replacement: { glosses: [{ gloss: 'а' }, { gloss: 'б' }], mwe: [{ from: 0, to: 1, gloss: 'хорошая книга' }] } },
    { item_id: 'a97001:p3:b001', field: 'russian', expected: 'Введение 2', replacement: 'Вступление 2' },
    { item_id: 'not-an-id', field: 'russian', expected: 'x', replacement: 'y' },
  ]));
  assert.deepEqual(r.results.map(x => x.status + (x.code ? ':' + x.code : '')),
    ['rejected:CORRECTION_GLOSS_INVALID', 'rejected:CORRECTION_GLOSS_INVALID', 'applied', 'applied', 'rejected:ATLAS_ITEM_NOT_FOUND']);
});

test('the build runs in a child process with the same result', async t => {
  const f = await atlasLiveFixture(t);
  const L2 = require('../lib/atlasLiveEdition');
  const r = await L2.buildInChild({ editionsDir: f.editions, contextRoot: f.context, gitContextRoot: f.gitContext, base: f.base, batchId: 'pcb_child',
    changes: [{ item_id: ITEM, field: 'russian', expected: 'Сила и вес 1', replacement: 'Сила и масса 1' }] });
  assert.equal(r.results[0].status, 'applied');
  assert.equal(itemOf(sectionOf(f, r.revision)).ru, 'Сила и масса 1');
  await assert.rejects(L2.buildInChild({ editionsDir: f.editions, contextRoot: f.context, gitContextRoot: f.gitContext, base: { ...f.base, revision: 'x' }, batchId: 'b', changes: [] }), /ATLAS_BASE_INVALID/);
});
