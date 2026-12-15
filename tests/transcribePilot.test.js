const { test } = require('node:test');
const assert = require('node:assert/strict');
const P = require('../scripts/research/transcribe-pilot.cjs');

test('skeleton drops niqqud, punctuation, final-letter forms', () => {
  assert.equal(P.skeleton('הַמְּכוֹנָה עוֹבֶדֶת.'), 'המכונה עובדת');
  assert.equal(P.skeleton('שָׁלוֹם, עוֹלָם!'), 'שלומ עולמ');
  assert.equal(P.skeleton('  כֵּן  '), 'כנ');
});

test('alignWords counts edits and pairs matched words with both timings', () => {
  const w = (t, s) => ({ text: t, start_ms: s, end_ms: s + 200 });
  const a = [w('אחד', 0), w('שניים', 500), w('שלושה', 1000), w('ארבע', 1500)];
  const b = [w('אחד', 100), w('שְׁנַיִם', 600), w('חמש', 1100), w('ארבע', 1450), w('שש', 2000)];
  const r = P.alignWords(a, b);
  assert.equal(r.substitutions, 2); // שלושה→חמש; שניים vs שנים differs in spelling
  assert.equal(r.insertions, 1);
  assert.equal(r.deletions, 0);
  assert.deepEqual(r.pairs.map(p => [p.a.text, p.deltaMs]), [['אחד', 100], ['ארבע', -50]]);
  assert.equal(r.disagreement, 3 / 4);
});

test('coverageGaps reports silent stretches longer than the threshold', () => {
  const w = (s) => ({ text: 'x', start_ms: s, end_ms: s + 500 });
  const gaps = P.coverageGaps([w(1000), w(2000), w(70000), w(71000)], 120, 30);
  assert.deepEqual(gaps, [{ fromSec: 2.5, toSec: 70 }, { fromSec: 71.5, toSec: 120 }]);
});

test('median', () => {
  assert.equal(P.median([3, 1, 2]), 2);
  assert.equal(P.median([4, 1, 2, 3]), 2.5);
  assert.equal(P.median([]), null);
});
