'use strict';
// Mediatheque word sync, Task 3: a published lesson's corrections change only translations and glosses (never Hebrew),
// so the rows' word timing stays valid; this guards that a correction keeps source_meta.word_timing as it was.
const test = require('node:test'), assert = require('node:assert/strict');
const { applyRowChanges } = require('../publication/rowCorrections');
const R = require('../public/js/row-word-timing');

function snapshot() {
  const rows = [{ order_index: 0, hebrew_plain: 'שלום לכולם', hebrew_niqqud: 'שָׁלוֹם לְכֻלָּם', russian: 'Привет всем' }];
  const layer = R.buildLayer([{ order_index: 0, words: ['שָׁלוֹם', 'לְכֻלָּם'] }], [[0, 3000]], [{ w: 'שלום', s: 500, e: 1200 }, { w: 'לכולם', s: 1300, e: 2800 }]);
  return { library: { texts: [{ title: 't', rows, source_meta: { word_timing: layer } }] } };
}

test('translation correction keeps word timing', () => {
  const before = snapshot();
  const { snapshot: after, results } = applyRowChanges(before, [{ order_index: 0, field: 'russian', expected: 'Привет всем', replacement: 'Всем привет' }]);
  assert.equal(results[0].status, 'applied');
  assert.deepEqual(after.library.texts[0].source_meta.word_timing, before.library.texts[0].source_meta.word_timing);
  assert.deepEqual(R.wordsFor(after.library.texts[0].source_meta.word_timing, 0, ['שָׁלוֹם', 'לְכֻלָּם']), [[500, 1200], [1300, 2800]]);
});

test('a Hebrew field cannot be corrected, so timing keys cannot go stale through corrections', () => {
  const { results } = applyRowChanges(snapshot(), [{ order_index: 0, field: 'hebrew_plain', expected: 'שלום לכולם', replacement: 'שלום' }]);
  assert.equal(results[0].code, 'CORRECTION_FIELD_FORBIDDEN');
});
