'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const H=require('./helpers/publicationHarness.cjs');

test('migration 105 creates correction tables',async t=>{
  const h=await H.setup(t);
  const names=(await H.all(h.db,"SELECT name FROM sqlite_master WHERE type='table'")).map(r=>r.name);
  for(const n of ['publication_correction_batches','publication_corrections','publication_snapshot_lineage'])assert.ok(names.includes(n),n);
  await H.run(h.db,"INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,created_at) VALUES('b','L','R','owner','owner','x')");
  await assert.rejects(H.run(h.db,`INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,status,created_at)
    VALUES('c','b','pc','s','w',0,'russian','a','b','x','x')`),/CHECK/);
});

const fs = require('node:fs');
const Portable = require('../public/js/studio-portable-learning-package');
const ROW0 = title => 'привет ' + title;
const ru0 = w => w.item.snapshot.library.texts[0].rows[0].russian;
function batch(targets, label = 'аудит') { return { batch: { label, reason: 'тест', source: 'dot' }, targets }; }
function fix(a, expected, replacement) {
  return { slug: a.item.ref.slug, workId: a.item.ref.workId, expectedSnapshotHash: a.item.ref.snapshotHash,
    changes: [{ order_index: 0, field: 'russian', expected, replacement, defect: 'оговорка', start_ms: 1200 }] };
}
const edition = async (h, slug = H.SLUG) => (await H.all(h.db, 'SELECT e.edition_number n FROM published_corpora c JOIN published_corpus_editions e ON e.edition_id=c.current_edition_id WHERE c.slug=?', [slug]))[0].n;
const activeDraftItems = h => H.all(h.db, "SELECT item_id,snapshot_sha256,position_no FROM publication_draft_items WHERE draft_id=(SELECT draft_id FROM publication_drafts WHERE state='ACTIVE') ORDER BY item_id");

test('applies, republishes same link', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const out = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'Ты должен понять')]), { idempotencyKey: 'c1' });
  assert.equal(out.applied, 1); assert.equal(out.targets[0].results[0].status, 'applied');
  const w = await h.repo.getPublicWork(a.item.ref.slug, a.item.ref.workId);
  assert.equal(ru0(w), 'Ты должен понять');
  assert.notEqual(w.item.snapshot_sha256, a.item.ref.snapshotHash);
  assert.equal(out.targets[0].snapshotAfter, w.item.snapshot_sha256);
  assert.ok((await h.repo.getPublicMediatheque()).items.some(i => i.ref.workId === a.item.ref.workId && i.ref.slug === a.item.ref.slug));
  const lineage = await H.all(h.db, 'SELECT * FROM publication_snapshot_lineage');
  assert.equal(lineage.length, 1); assert.equal(lineage[0].from_sha256, a.item.ref.snapshotHash); assert.equal(lineage[0].to_sha256, w.item.snapshot_sha256);
  assert.deepEqual(JSON.parse(lineage[0].changes_json), [{ order_index: 0, field: 'russian', from: ROW0('A'), to: 'Ты должен понять' }]);
  const rows = await H.all(h.db, 'SELECT * FROM publication_corrections');
  assert.equal(rows.length, 1); assert.equal(rows[0].status, 'applied'); assert.equal(rows[0].start_ms, 1200); assert.equal(rows[0].defect, 'оговорка');
});

test('two lessons one corpus → one edition', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a'), b = await H.publishArchive(h, 'B', 'b');
  const n = await edition(h);
  const out = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2'), fix(b, ROW0('B'), 'B2')]), { idempotencyKey: 'c2' });
  assert.equal(out.applied, 2);
  assert.equal(await edition(h), n + 1);
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, b.item.ref.workId)), 'B2');
});

test('second batch on changed snapshot', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'c3' });
  const out = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, 'A2', 'A3')]), { idempotencyKey: 'c4' });
  assert.equal(out.targets[0].results[0].status, 'applied');
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)), 'A3');
  const stale = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'X')]), { idempotencyKey: 'c5' });
  assert.equal(stale.targets[0].results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
});

test('owner draft blocks', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  await H.publishArchive(h, 'B', 'b');
  const corpus = (await h.repo.listPublisherCorpora(h.owner)).find(c => c.slug === H.SLUG);
  await h.repo.createRevisionDraft(h.owner, corpus.corpus_id, { idempotencyKey: 'own-draft' });
  // the owner's own pending edit of the other lesson
  const items = await activeDraftItems(h);
  await H.run(h.db, 'UPDATE publication_draft_items SET title=? WHERE item_id=?', ['Owner edit', items[1].item_id]);
  const other = (await H.all(h.db, 'SELECT item_id,snapshot_json FROM publication_draft_items WHERE item_id=?', [items[1].item_id]))[0];
  const snap = JSON.parse(other.snapshot_json); snap.library.texts[0].title = 'Owner edit';
  const json = JSON.stringify(snap), sha = require('node:crypto').createHash('sha256').update(json).digest('hex');
  await H.run(h.db, 'UPDATE publication_draft_items SET snapshot_json=?,snapshot_sha256=?,source_hash=? WHERE item_id=?', [json, sha, sha, items[1].item_id]);
  const before = await activeDraftItems(h);
  const out = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'c6' });
  assert.equal(out.targets[0].results[0].code, 'DRAFT_VERSION_CONFLICT');
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)), ROW0('A'));
  assert.deepEqual(await activeDraftItems(h), before);
});

test('archive follows the lesson', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'Исправлено')]), { idempotencyKey: 'c7' });
  const file = await h.repo.mediathequeMaterialArchive(h.owner, { slug: H.SLUG, workId: a.item.ref.workId, part: 'package' });
  const v = await Portable.verifyZip(fs.readFileSync(file.absolute_path));
  assert.equal(v.payload.text_card.card.rows[0].russian, 'Исправлено');
  const w = await h.repo.getPublicWork(H.SLUG, a.item.ref.workId, { fieldEvidence: true });
  assert.equal(w.item.snapshot.library.texts[0].source_meta.publication_archive.previous_package_sha256s.length, 1);
  assert.equal(w.field_evidence.rows[0].field_meta.ru.provider, 'dot');
});

test('deleting a corrected lesson erases every archive and the journal text', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  await H.publishArchive(h, 'Keep', 'k');
  await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'p1' });
  const pkgDir = require('node:path').join(h.dir, 'publication-imports', 'packages');
  const before = fs.readdirSync(pkgDir).length;
  const out = await h.repo.deleteMediathequeMaterials(h.owner, { items: [{ slug: H.SLUG, workId: a.item.ref.workId }] }, { idempotencyKey: 'p2' });
  assert.deepEqual(out.failed, []);
  assert.equal(fs.readdirSync(pkgDir).length, before - 2, 'original and corrected archive both gone');
  const rows = await H.all(h.db, 'SELECT before_text,after_text,defect FROM publication_corrections WHERE public_work_id=?', [a.item.ref.workId]);
  assert.ok(rows.length && rows.every(r => r.before_text === null && r.after_text === null && r.defect === null));
  assert.equal((await H.all(h.db, 'SELECT 1 FROM publication_snapshot_lineage WHERE public_work_id=?', [a.item.ref.workId])).length, 0);
});

test('rollback batch restores text', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a'), b = await H.publishArchive(h, 'B', 'b');
  const one = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2'), fix(b, ROW0('B'), 'B2')], 'аудит 28–30'), { idempotencyKey: 'r1' });
  const back = await h.repo.rollbackCorrections(h.owner, { batchId: one.batch_id }, { idempotencyKey: 'r2' });
  assert.equal(back.applied, 2); assert.equal(back.rolled_back_of, one.batch_id);
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)), ROW0('A'));
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, b.item.ref.workId)), ROW0('B'));
  const statuses = await H.all(h.db, 'SELECT status,rolled_back_by FROM publication_corrections WHERE batch_id=?', [one.batch_id]);
  assert.ok(statuses.every(s => s.status === 'rolled_back' && s.rolled_back_by === back.batch_id));
  const journal = await h.repo.listCorrectionBatches();
  assert.equal(journal[0].batch_id, back.batch_id); assert.equal(journal[1].rolled_back, 2);
  assert.match(journal[0].label, /^Откат: аудит 28–30/);
  await assert.rejects(h.repo.rollbackCorrections(h.owner, { batchId: one.batch_id }, { idempotencyKey: 'r3' }), /CORRECTION_NOT_FOUND/);
});

test('rollback refuses overwritten row', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const first = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'o1' });
  await h.repo.correctMediathequeRows(h.owner, batch([fix(a, 'A2', 'A3')]), { idempotencyKey: 'o2' });
  const back = await h.repo.rollbackCorrections(h.owner, { batchId: first.batch_id }, { idempotencyKey: 'o3' });
  assert.equal(back.targets[0].results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)), 'A3');
  assert.equal((await H.all(h.db, 'SELECT status FROM publication_corrections WHERE batch_id=?', [first.batch_id]))[0].status, 'applied');
});

test('rollback single correction', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a'), b = await H.publishArchive(h, 'B', 'b');
  const one = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2'), fix(b, ROW0('B'), 'B2')]), { idempotencyKey: 's1' });
  const cid = one.targets.find(x => x.workId === a.item.ref.workId).results[0].correction_id;
  await h.repo.rollbackCorrections(h.owner, { correctionId: cid }, { idempotencyKey: 's2' });
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)), ROW0('A'));
  assert.equal(ru0(await h.repo.getPublicWork(H.SLUG, b.item.ref.workId)), 'B2');
});

test('one-hop continuity', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  assert.equal((await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)).continuity, undefined);
  await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'h1' });
  const w = await h.repo.getPublicWork(H.SLUG, a.item.ref.workId);
  assert.deepEqual(w.continuity, { predecessors: [{ snapshot_sha256: a.item.ref.snapshotHash, changes: [{ order_index: 0, field: 'russian', from: ROW0('A'), to: 'A2' }] }] });
});

test('two-hop continuity', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const one = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'h2' });
  await h.repo.correctMediathequeRows(h.owner, batch([fix(a, 'A2', 'A3')]), { idempotencyKey: 'h3' });
  const p = (await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)).continuity.predecessors;
  assert.equal(p.length, 2);
  assert.equal(p[0].snapshot_sha256, one.targets[0].snapshotAfter);
  assert.deepEqual(p[0].changes, [{ order_index: 0, field: 'russian', from: 'A2', to: 'A3' }]);
  assert.equal(p[1].snapshot_sha256, a.item.ref.snapshotHash);
  assert.deepEqual(p[1].changes, [{ order_index: 0, field: 'russian', from: ROW0('A'), to: 'A3' }]);
});

test('reverted row dropped; card edit keeps continuity', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const one = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'h4' });
  await h.repo.rollbackCorrections(h.owner, { batchId: one.batch_id }, { idempotencyKey: 'h5' });
  let p = (await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)).continuity.predecessors;
  assert.deepEqual(p[1], { snapshot_sha256: a.item.ref.snapshotHash, changes: [] });
  const cur = await h.repo.getPublicWork(H.SLUG, a.item.ref.workId);
  await h.repo.updateMediathequeMaterial(h.owner, { slug: H.SLUG, workId: a.item.ref.workId, expectedSnapshotHash: cur.item.snapshot_sha256, fields: { title: 'Новое название' } }, { idempotencyKey: 'h6' });
  p = (await h.repo.getPublicWork(H.SLUG, a.item.ref.workId)).continuity.predecessors;
  assert.equal(p.length, 3);
  assert.equal(p[0].snapshot_sha256, cur.item.snapshot_sha256);
  assert.deepEqual(p[0].changes, []);
});

test('a batch refused for the owner draft applies when resent after the draft is gone', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const corpus = (await h.repo.listPublisherCorpora(h.owner)).find(c => c.slug === H.SLUG);
  await h.repo.createRevisionDraft(h.owner, corpus.corpus_id, { idempotencyKey: 'owner-open' });
  const body = batch([fix(a, ROW0('A'), 'A2')]);
  const first = await h.repo.correctMediathequeRows(h.owner, body, { idempotencyKey: 'same-file' });
  assert.equal(first.targets[0].results[0].code, 'DRAFT_VERSION_CONFLICT');
  // the owner's draft is discarded by publishing it unchanged
  const d = await h.repo.getPublisherCorpus(h.owner, corpus.corpus_id);
  await h.repo.publish(h.owner, corpus.corpus_id, { expectedVersion: d.draft.version }, { idempotencyKey: 'owner-pub' });
  const second = await h.repo.correctMediathequeRows(h.owner, body, { idempotencyKey: 'same-file' });
  assert.notEqual(second.batch_id, first.batch_id);
  assert.equal(second.targets[0].results[0].status, 'applied');
  const third = await h.repo.correctMediathequeRows(h.owner, body, { idempotencyKey: 'same-file' });
  assert.equal(third.batch_id, second.batch_id, 'a finished batch is replayed');
});

test('a replay after rollback reports rolled_back, not applied', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const body = batch([fix(a, ROW0('A'), 'A2')]);
  const one = await h.repo.correctMediathequeRows(h.owner, body, { idempotencyKey: 'rb-file' });
  await h.repo.rollbackCorrections(h.owner, { batchId: one.batch_id }, { idempotencyKey: 'rb-1' });
  const again = await h.repo.correctMediathequeRows(h.owner, body, { idempotencyKey: 'rb-file' });
  assert.equal(again.targets[0].results[0].status, 'rolled_back');
});

test('an interrupted batch is reconciled from the live lesson', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  // a batch that published A2 and died before settling its rows
  const done = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'ok' });
  await H.run(h.db, "UPDATE publication_corrections SET status='pending',snapshot_after=NULL WHERE batch_id=?", [done.batch_id]);
  await H.run(h.db, "UPDATE publication_correction_batches SET state='pending' WHERE batch_id=?", [done.batch_id]);
  await H.run(h.db, "DELETE FROM publication_snapshot_lineage");
  // and one whose text never reached the site
  await H.run(h.db, `INSERT INTO publication_correction_batches(batch_id,label,actor_id,source,state,created_at) VALUES('pcb_dead','x','owner','dot','pending','x')`);
  await H.run(h.db, `INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,status,snapshot_before,created_at)
    VALUES('pcr_dead','pcb_dead','c',?,?,0,'russian','A2','never','pending',?,'x')`, [H.SLUG, a.item.ref.workId, a.item.ref.snapshotHash]);
  await H.publishArchive(h, 'B', 'b');
  await h.repo.correctMediathequeRows(h.owner, batch([]), { idempotencyKey: 'trigger' }).catch(() => {});
  const b2 = (await h.repo.getPublicMediatheque()).items.find(i => i.title === 'B');
  await h.repo.correctMediathequeRows(h.owner, batch([{ slug: H.SLUG, workId: b2.ref.workId, changes: [{ order_index: 0, field: 'russian', expected: ROW0('B'), replacement: 'B2' }] }]), { idempotencyKey: 'trigger2' });
  const rows = await H.all(h.db, 'SELECT correction_id,status,reject_code,snapshot_after FROM publication_corrections WHERE batch_id IN (?,?) ORDER BY correction_id', [done.batch_id, 'pcb_dead']);
  assert.equal(rows.find(r => r.correction_id === 'pcr_dead').reject_code, 'CORRECTION_INTERRUPTED');
  const ok = rows.find(r => r.correction_id !== 'pcr_dead');
  assert.equal(ok.status, 'applied'); assert.ok(ok.snapshot_after);
  assert.equal((await H.all(h.db, "SELECT state FROM publication_correction_batches WHERE batch_id=?", [done.batch_id]))[0].state, 'done');
  assert.equal((await H.all(h.db, 'SELECT COUNT(*) n FROM publication_snapshot_lineage WHERE from_sha256=?', [a.item.ref.snapshotHash]))[0].n, 1, 'lineage restored');
});

test('idempotent', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const n = await edition(h);
  const one = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'same' });
  const two = await h.repo.correctMediathequeRows(h.owner, batch([fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'same' });
  assert.deepEqual(two, one);
  assert.equal(await edition(h), n + 1);
});

test('non-owner refused, unknown lesson rejected per item', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  await assert.rejects(h.repo.correctMediathequeRows({ id: 'member', role: 'user' }, batch([fix(a, ROW0('A'), 'x')]), { idempotencyKey: 'm' }), /PUBLISHER_FORBIDDEN/);
  const ghost = { slug: H.SLUG, workId: 'work-' + 'f'.repeat(24), changes: [{ order_index: 0, field: 'russian', expected: 'a', replacement: 'b' }] };
  const out = await h.repo.correctMediathequeRows(h.owner, batch([ghost, fix(a, ROW0('A'), 'A2')]), { idempotencyKey: 'g' });
  assert.equal(out.applied, 1); assert.equal(out.rejected, 1);
  assert.equal(out.targets.find(x => x.workId === ghost.workId).results[0].code, 'MATERIAL_NOT_FOUND');
});
