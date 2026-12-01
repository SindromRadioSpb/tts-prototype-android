'use strict';
// dot corrects the «В контексте (ИИ)» layer of a published lesson or article (2026-12-01, after wave 2): a row of the
// layer is replaced (or added) by the same "expected" rule as a translation; the lesson archive carries the corrected
// layer; a rollback restores the earlier row, or removes a row the correction added.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs');
const R = require('../publication/rowCorrections');
const { rowGlossKey } = require('../publication/glossRowKey');
const Portable = require('../public/js/studio-portable-learning-package');
const H = require('./helpers/publicationHarness.cjs');

const words = row => Number(rowGlossKey(row).split(':')[1]);
const glossesFor = (row, word) => ({ glosses: Array.from({ length: words(row) }, (_, i) => ({ gloss: word + i })), mwe: [] });
function snap(withLayer = true) {
  const rows = [{ order_index: 0, hebrew_plain: 'שלום לכם חברים', hebrew_niqqud: 'שלום לכם חברים', russian: 'привет вам, друзья' },
    { order_index: 1, hebrew_plain: 'מה שלומכם', hebrew_niqqud: 'מה שלומכם', russian: 'как дела' }];
  const text = { rows };
  if (withLayer) text.word_gloss_ai_layer = { schema: 'word-gloss-ai-layer-v1', rows: [{ order_index: 0, key: rowGlossKey(rows[0]), model: 'm', ...glossesFor(rows[0], 'старое') }] };
  return { library: { texts: [text] } };
}

test('a gloss row is replaced by "expected"; a row without one is added; malformed and miscounted rows are refused', () => {
  const s = snap(), row0 = s.library.texts[0].rows[0], row1 = s.library.texts[0].rows[1];
  const current = glossesFor(row0, 'старое');
  const r = R.applyRowChanges(s, [
    { order_index: 0, field: 'gloss', expected: current, replacement: { ...glossesFor(row0, 'новое'), mwe: [{ from: 0, to: 1, gloss: 'привет вам' }] } },
    { order_index: 1, field: 'gloss', expected: null, replacement: glossesFor(row1, 'добав') },
  ]);
  assert.deepEqual(r.results.map(x => x.status), ['applied', 'applied']);
  const layer = r.snapshot.library.texts[0].word_gloss_ai_layer.rows;
  assert.equal(layer[0].glosses[0].gloss, 'новое0'); assert.equal(layer[0].mwe[0].gloss, 'привет вам'); assert.equal(layer[0].model, 'dot');
  assert.equal(layer[1].order_index, 1); assert.equal(layer[1].key, rowGlossKey(row1));
  assert.equal(R.glossCompareText(r.results[0].before), R.glossCompareText(current));
  assert.equal(JSON.parse(r.results[0].before).model, 'm', 'the journal keeps the whole row');
  // The input is untouched; a stale expected, a wrong count, a missing replacement are refused.
  assert.equal(s.library.texts[0].word_gloss_ai_layer.rows[0].glosses[0].gloss, 'старое0');
  const bad = R.applyRowChanges(s, [
    { order_index: 0, field: 'gloss', expected: glossesFor(row0, 'другое'), replacement: glossesFor(row0, 'x') },
    { order_index: 1, field: 'gloss', expected: null, replacement: { glosses: [{ gloss: 'одно' }] } },
  ]);
  assert.deepEqual(bad.results.map(x => x.code), ['CORRECTION_EXPECTED_MISMATCH', 'CORRECTION_GLOSS_INVALID']);
  assert.equal(R.applyRowChanges(s, [{ order_index: 0, field: 'gloss', expected: current, replacement: null }]).results[0].code, 'CORRECTION_GLOSS_INVALID');
  assert.equal(R.applyRowChanges(s, [{ order_index: 0, field: 'gloss', expected: current, replacement: 'не json' }]).results[0].code, 'CORRECTION_GLOSS_INVALID');
});

test('translation and gloss of one row in one batch: the gloss row gets the corrected key; a rollback may remove a row', () => {
  const s = snap(), row0 = s.library.texts[0].rows[0];
  const r = R.applyRowChanges(s, [
    { order_index: 0, field: 'gloss', expected: glossesFor(row0, 'старое'), replacement: glossesFor(row0, 'новое') },
    { order_index: 0, field: 'russian', expected: 'привет вам, друзья', replacement: 'здравствуйте, друзья' }]);
  assert.deepEqual(r.results.map(x => x.status), ['applied', 'applied']);
  const t = r.snapshot.library.texts[0];
  assert.equal(t.word_gloss_ai_layer.rows[0].key, rowGlossKey(t.rows[0]));
  const back = R.applyRowChanges(r.snapshot, [{ order_index: 0, field: 'gloss', expected: r.results[0].after, replacement: '' }], { allowRemove: true });
  assert.equal(back.results[0].status, 'applied');
  assert.equal(back.snapshot.library.texts[0].word_gloss_ai_layer, undefined, 'the last row gone → no layer');
});

// The published lesson: the snapshot, the archive and the lineage.
const ROW0 = title => 'привет ' + title;
test('Mediatheque: a gloss correction reaches the snapshot and the archive; rollback restores; lineage has no row text change', async t => {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const w0 = await h.repo.getPublicWork(H.SLUG, a.item.ref.workId);
  const row0 = w0.item.snapshot.library.texts[0].rows[0];
  const before = (w0.item.snapshot.library.texts[0].word_gloss_ai_layer || { rows: [] }).rows.find(r => r.order_index === 0) || null;
  const replacement = { ...glossesFor(row0, 'смысл'), mwe: [] };
  const r = await h.repo.correctMediathequeRows(h.owner, { batch: { label: 'слой', reason: 'тест', source: 'dot' }, targets: [{ slug: H.SLUG, workId: a.item.ref.workId,
    changes: [{ order_index: 0, field: 'gloss', expected: before ? { glosses: before.glosses, mwe: before.mwe } : null, replacement }] }] }, { idempotencyKey: 'g1' });
  assert.equal(r.applied, 1, JSON.stringify(r.targets));
  assert.equal(r.targets[0].results[0].field, 'gloss');
  const w = await h.repo.getPublicWork(H.SLUG, a.item.ref.workId);
  const text = w.item.snapshot.library.texts[0];
  assert.equal(text.word_gloss_ai_layer.rows.find(x => x.order_index === 0).glosses[0].gloss, 'смысл0');
  assert.equal(ru0(w), ROW0('A'), 'the translation stays');
  assert.deepEqual(w.continuity.predecessors[0].changes.map(c => c.field), ['gloss'], 'only the layer row; the Room rewrites or drops it');
  const file = await h.repo.mediathequeMaterialArchive(h.owner, { slug: H.SLUG, workId: a.item.ref.workId, part: 'package' });
  const v = await Portable.verifyZip(fs.readFileSync(file.absolute_path));
  assert.equal(v.payload.word_gloss_ai_layer.rows.find(x => x.order_index === 0).glosses[0].gloss, 'смысл0');
  const back = await h.repo.rollbackCorrections(h.owner, { batchId: r.batch_id }, { idempotencyKey: 'g1-back' });
  assert.equal(back.applied, 1, JSON.stringify(back.targets));
  const w2 = await h.repo.getPublicWork(H.SLUG, a.item.ref.workId);
  const row = (w2.item.snapshot.library.texts[0].word_gloss_ai_layer || { rows: [] }).rows.find(x => x.order_index === 0) || null;
  assert.equal(R.glossCompareText(R.glossRecord(row)), R.glossCompareText(R.glossRecord(before)));
  if (before) assert.equal(row.model, before.model, 'the rollback restores the row exactly');
  const list = await h.repo.listCorrectionBatches({});
  assert.equal(list.find(b => b.batch_id === r.batch_id).corrections[0].status, 'rolled_back');
});
const ru0 = w => w.item.snapshot.library.texts[0].rows[0].russian;
