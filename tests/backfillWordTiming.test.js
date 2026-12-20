'use strict';
// Mediatheque word sync, Task 5: word timing for Mediatheque videos published before word sync — a card edit
// (TEXT_ONLY lineage) through updateMediathequeMaterial, driven by publication/wordTimingBackfill.js.
const test = require('node:test'), assert = require('node:assert/strict');
const { backfillWordTiming } = require('../publication/wordTimingBackfill');
const { ROWS, setup, textOf } = require('./helpers/mediathequeWordSyncHarness.cjs');

const OWNER = { id: 'owner', role: 'owner' };
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));
const itemOf = async (h, m) => (await all(h.db, `SELECT i.snapshot_sha256 FROM published_corpus_edition_items i JOIN published_corpora c
  ON c.current_edition_id=i.edition_id WHERE c.slug=? AND i.public_work_id=?`, [m.slug, m.workId]))[0];

// A published video as it was before word sync: the same lesson with its layer taken away by a card edit.
async function oldPublished(t) {
  const h = await setup(t);
  await h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 3, rows: ROWS });
  const r = await h.call('media_publish', { work_id: h.work_id });
  assert.equal(r.ok, true, JSON.stringify(r));
  const m = r.material;
  await h.repo.updateMediathequeMaterial(OWNER, { slug: m.slug, workId: m.workId, expectedSnapshotHash: (await itemOf(h, m)).snapshot_sha256,
    fields: { word_timing: null } }, { idempotencyKey: 'strip-layer' });
  assert.equal((await textOf(h, m)).source_meta.word_timing, undefined);
  return { h, m };
}

test('updateMediathequeMaterial sets word_timing and records TEXT_ONLY lineage', async t => {
  const { h, m } = await oldPublished(t);
  const before = (await itemOf(h, m)).snapshot_sha256;
  const layer = require('../public/js/row-word-timing').buildLayer([{ order_index: 2, words: ['תּוֹדָה', 'רַבָּה'] }], { 2: [10000, 12500] },
    [{ w: 'תודה', s: 10200, e: 10900 }, { w: 'רבה', s: 11000, e: 12200 }]);
  await h.repo.updateMediathequeMaterial(OWNER, { slug: m.slug, workId: m.workId, expectedSnapshotHash: before, fields: { word_timing: layer } }, { idempotencyKey: 'set-layer' });
  const text = await textOf(h, m);
  assert.deepEqual(text.source_meta.word_timing, layer);
  const after = (await itemOf(h, m)).snapshot_sha256;
  const hop = await all(h.db, 'SELECT kind FROM publication_snapshot_lineage WHERE public_work_id=? AND from_sha256=? AND to_sha256=?', [m.workId, before, after]);
  assert.equal(hop[0].kind, 'TEXT_ONLY');
});

test('invalid word_timing is refused', async t => {
  const { h, m } = await oldPublished(t);
  await assert.rejects(h.repo.updateMediathequeMaterial(OWNER, { slug: m.slug, workId: m.workId, expectedSnapshotHash: (await itemOf(h, m)).snapshot_sha256,
    fields: { word_timing: { schema: 'row-word-timing-v1', rows: [{ o: 99, k: 'w100000000:1', t: 0, w: [0, 1] }] } } }, { idempotencyKey: 'bad' }),
    e => e.code === 'PUBLICATION_INPUT_INVALID');
});

test('backfill dry run changes nothing and reports counts', async t => {
  const { h, m } = await oldPublished(t);
  const before = (await itemOf(h, m)).snapshot_sha256;
  const report = await backfillWordTiming({ db: h.db, repo: h.repo, dataDir: h.dir, actor: OWNER, apply: false });
  assert.deepEqual(report.items.map(x => [x.slug, x.workId, x.status, x.rowsWithWords, x.rows]), [[m.slug, m.workId, 'planned', 2, 3]]);
  assert.equal((await itemOf(h, m)).snapshot_sha256, before);
});

test('backfill apply is idempotent', async t => {
  const { h, m } = await oldPublished(t);
  const first = await backfillWordTiming({ db: h.db, repo: h.repo, dataDir: h.dir, actor: OWNER, apply: true });
  assert.equal(first.items[0].status, 'applied');
  assert.deepEqual((await textOf(h, m)).source_meta.word_timing.rows.map(r=>r.o), [0,2]);
  const second = await backfillWordTiming({ db: h.db, repo: h.repo, dataDir: h.dir, actor: OWNER, apply: true });
  assert.equal(second.items[0].status, 'same');
});

test('backfill skips a job whose ASR-ZIP is gone, per item', async t => {
  const { h } = await oldPublished(t);
  await new Promise((res, rej) => h.db.run("UPDATE media_jobs SET asr_zip_sha256=?", ['f'.repeat(64)], e => e ? rej(e) : res()));
  const report = await backfillWordTiming({ db: h.db, repo: h.repo, dataDir: h.dir, actor: OWNER, apply: true });
  assert.equal(report.items[0].status, 'asr_missing');
});

test('a video published with word sync is already the same as the backfill would make it', async t => {
  const h = await setup(t);
  await h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 3, rows: ROWS });
  assert.equal((await h.call('media_publish', { work_id: h.work_id })).ok, true);
  const report = await backfillWordTiming({ db: h.db, repo: h.repo, dataDir: h.dir, actor: OWNER, apply: true });
  assert.equal(report.items[0].status, 'same');
});

test('backfill reports a purged material as not public, not as a failure', async t => {
  const { h } = await oldPublished(t);
  // A purge rewrites the published body (the immutability triggers are lifted for it, as the purge path does).
  for (const { name } of await all(h.db, "SELECT name FROM sqlite_master WHERE type='trigger' AND tbl_name='published_corpus_edition_items'"))
    await new Promise((res, rej) => h.db.run('DROP TRIGGER "' + name + '"', e => e ? rej(e) : res()));
  await new Promise((res, rej) => h.db.run(`UPDATE published_corpus_edition_items SET snapshot_json='{"purged":true}'`, e => e ? rej(e) : res()));
  const report = await backfillWordTiming({ db: h.db, repo: h.repo, dataDir: h.dir, actor: OWNER, apply: false });
  assert.equal(report.items[0].status, 'not_public');
});
