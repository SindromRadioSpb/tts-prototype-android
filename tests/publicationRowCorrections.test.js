'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const Portable = require('../public/js/studio-portable-learning-package');
const Playback = require('../public/js/playback-source');
const { inspectArchive } = require('../publication/materialArchive');
const { applyRowChanges, patchPackage } = require('../publication/rowCorrections');
const { rowGlossKey } = require('../publication/glossRowKey');
const H = require('./helpers/publicationHarness.cjs');

const RU = 'привет L';
function layerFor(ru) {
  return { schema: 'word-gloss-ai-layer-v1', rows: [{ order_index: 0, key: rowGlossKey({ he_niqqud: 'שָׁלוֹם', ru }), model: 'm', glosses: [{ gloss: 'мир', wrong_hint: false }], mwe: [] }] };
}
async function inspected() { return inspectArchive(await H.archiveBytes('L', { glossLayer: layerFor(RU) }), { mode: 'youtube' }); }
const row0 = s => s.library.texts[0].rows[0];

test('applies only matching rows', async () => {
  const { snapshot } = await inspected();
  const ok = applyRowChanges(snapshot, [{ order_index: 0, field: 'russian', expected: RU, replacement: 'Ты должен понять' }]);
  assert.equal(ok.results[0].status, 'applied');
  assert.equal(row0(ok.snapshot).russian, 'Ты должен понять');
  for (const f of ['hebrew_plain', 'hebrew_niqqud', 'translit', 'translit_ru', 'order_index']) assert.equal(row0(ok.snapshot)[f], row0(snapshot)[f], f);
  assert.equal(ok.snapshot.library.texts[0].rows.length, snapshot.library.texts[0].rows.length);
  assert.equal(row0(snapshot).russian, RU, 'input snapshot not mutated');
  assert.equal(row0(ok.snapshot).edit_meta._studio_material.field_meta.ru.provider, 'dot');
  const miss = applyRowChanges(snapshot, [{ order_index: 0, field: 'russian', expected: 'другое', replacement: 'X' }]);
  assert.deepEqual([miss.results[0].status, miss.results[0].code], ['rejected', 'CORRECTION_EXPECTED_MISMATCH']);
  assert.equal(row0(miss.snapshot).russian, RU);
  const same = applyRowChanges(snapshot, [{ order_index: 0, field: 'russian', expected: 'whatever', replacement: RU }]);
  assert.equal(same.results[0].status, 'noop');
  const out = applyRowChanges(snapshot, [{ order_index: 5, field: 'russian', expected: '', replacement: 'X' }]);
  assert.equal(out.results[0].code, 'CORRECTION_ROW_NOT_FOUND');
  const nl = applyRowChanges(snapshot, [{ order_index: 0, field: 'russian', expected: RU, replacement: 'a\nb' }]);
  assert.equal(nl.results[0].code, 'CORRECTION_REPLACEMENT_INVALID');
});

test('forbidden field', async () => {
  const { snapshot } = await inspected();
  const r = applyRowChanges(snapshot, [{ order_index: 0, field: 'hebrew_plain', expected: 'שלום', replacement: 'X' }]);
  assert.deepEqual([r.results[0].status, r.results[0].code], ['rejected', 'CORRECTION_FIELD_FORBIDDEN']);
  assert.equal(row0(r.snapshot).hebrew_plain, 'שלום');
});

test('gloss layer follows the row', async () => {
  const { snapshot } = await inspected();
  assert.equal(snapshot.library.texts[0].word_gloss_ai_layer.rows[0].key, rowGlossKey(row0(snapshot)));
  const r = applyRowChanges(snapshot, [{ order_index: 0, field: 'russian', expected: RU, replacement: 'Мир вам' }]);
  const layer = r.snapshot.library.texts[0].word_gloss_ai_layer;
  assert.equal(layer.rows[0].key, rowGlossKey(row0(r.snapshot)));
  assert.deepEqual(layer.rows[0].glosses, [{ gloss: 'мир', wrong_hint: false }]);
});

test('patched package verifies', async () => {
  const bytes = await H.archiveBytes('L', { glossLayer: layerFor(RU) });
  const before = await inspectArchive(bytes, { mode: 'youtube' });
  const patched = await patchPackage(before.packageBytes, [{ order_index: 0, ru: 'Мир вам' }]);
  const v = await Portable.verifyZip(patched.bytes);
  const table = v.payload.table_revisions.find(t => t.portable_table_revision_id === v.manifest.roots.table_revision);
  assert.equal(table.rows[0].ru, 'Мир вам');
  assert.equal(v.payload.text_card.card.rows[0].russian, 'Мир вам');
  assert.equal(v.payload.word_gloss_ai_layer.rows[0].key, rowGlossKey({ he_niqqud: 'שָׁלוֹם', ru: 'Мир вам' }));
  assert.equal(v.manifest.content_root_sha256, patched.contentRoot);
  assert.notEqual(patched.contentRoot, before.contentRoot);
  const after = await inspectArchive(patched.bytes, { mode: 'youtube' });
  assert.equal(after.rowCount, before.rowCount);
  assert.equal(row0(after.snapshot).russian, 'Мир вам');
  assert.equal(row0(after.snapshot).hebrew_niqqud, row0(before.snapshot).hebrew_niqqud);
  const audio = s => s.library.texts[0].source_meta.source.audio;
  assert.equal(await Playback.timingBasis(audio(after.snapshot), after.snapshot.library.texts[0].rows),
    await Playback.timingBasis(audio(before.snapshot), before.snapshot.library.texts[0].rows));
});
