'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../public/js/row-word-timing.js');

const asr = (list) => list.map(([w, s, e]) => ({ w, s, e }));

test('skeleton strips niqqud and final letters', () => {
  assert.equal(R.skeleton('שָׁלוֹם,'), 'שלומ');
  assert.equal(R.skeleton('בֵּית־סֵפֶר'), 'ביתספר');
});

test('alignRow matches by skeleton and interpolates a corrected word', () => {
  const got = R.alignRow(['אני', 'הולך', 'הביתה', 'עכשיו'],
    asr([['אני', 0, 400], ['הולכת', 400, 900], ['הביתה', 900, 1500], ['עכשיו', 1500, 1900]]));
  assert.deepEqual(got, [[0, 400], [400, 900], [900, 1500], [1500, 1900]]);
});

test('alignRow interpolates two corrected words equally between anchors', () => {
  const got = R.alignRow(['א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז'],
    asr([['א', 0, 100], ['XX', 100, 300], ['ד', 300, 400], ['ה', 400, 500], ['ו', 500, 600], ['ז', 600, 700]]));
  // 5 of 7 matched (71%); ב and ג share the gap 100..300
  assert.deepEqual(got.slice(0, 4), [[0, 100], [100, 200], [200, 300], [300, 400]]);
});

test('alignRow matches defective niqqud spelling against whisper full spelling', () => {
  assert.deepEqual(R.alignRow(['שָׁלוֹם', 'לְכֻלָּם'], asr([['שלום', 500, 1200], ['לכולם,', 1300, 2800]])), [[500, 1200], [1300, 2800]]);
  assert.deepEqual(R.alignRow(['מִסְפָּר', 'שְׁנַיִם'], asr([['מיספר', 0, 10], ['שניים', 10, 20]])), [[0, 10], [10, 20]]);
});

test('alignRow refuses below 70 percent', () => {
  assert.equal(R.alignRow(['אני', 'הולך', 'הביתה'], asr([['אני', 0, 400], ['רץ', 400, 900], ['לשם', 900, 1500]])), null);
});

test('alignRow refuses without first-or-last anchor', () => {
  const row = ['א1', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט9', 'י10'];
  const words = asr([['Q', 0, 10], ['ב', 10, 20], ['ג', 20, 30], ['ד', 30, 40], ['ה', 40, 50], ['ו', 50, 60], ['ז', 60, 70], ['ח', 70, 80], ['R', 80, 90], ['S', 90, 100]]);
  assert.equal(R.alignRow(row, words), null);
});

test('spansFromEntries skips merged and blind entries', () => {
  const entries = [{ o: 0, t: 0, end: 2 }, { o: 1, t: 2, end: 4, end_o: 3 }, { o: 3, t: 4, end: 6, blind: true }];
  assert.deepEqual(R.spansFromEntries(entries, 4), [[0, 2000], null, null, null]);
});

test('spansFromEntries: an entry covering two rows by the next o gives no span', () => {
  assert.deepEqual(R.spansFromEntries([{ o: 0, t: 0, end: 2 }, { o: 2, t: 2, end: 3 }], 3), [null, null, [2000, 3000]]);
});

test('buildLayer then wordsFor round-trips and a changed word drops the row', () => {
  const rows = [{ order_index: 0, words: ['אני', 'הולך'] }, { order_index: 1, words: ['הביתה', 'עכשיו'] }];
  const layer = R.buildLayer(rows, [[0, 1000], [1000, 2000]],
    asr([['אני', 0, 400], ['הולך', 400, 900], ['הביתה', 1000, 1500], ['עכשיו', 1500, 1900]]));
  assert.equal(layer.schema, 'row-word-timing-v1');
  assert.equal(layer.rows.length, 2);
  assert.deepEqual(R.wordsFor(layer, 1, ['הביתה', 'עכשיו']), [[1000, 1500], [1500, 1900]]);
  assert.equal(R.wordsFor(layer, 1, ['הביתה', 'מחר']), null);
  assert.equal(R.wordsFor(layer, 5, ['x']), null);
});

test('buildLayer returns null when no row aligns', () => {
  assert.equal(R.buildLayer([{ order_index: 0, words: ['א'] }], [null], asr([['א', 0, 10]])), null);
});

test('wordsFor keeps the layer when only niqqud changed', () => {
  const layer = R.buildLayer([{ order_index: 0, words: ['שלום', 'לך'] }], [[0, 1000]], asr([['שלום', 0, 500], ['לך', 500, 900]]));
  assert.deepEqual(R.wordsFor(layer, 0, ['שָׁלוֹם', 'לְךָ']), [[0, 500], [500, 900]]);
});

test('activeWord inside, in a gap, and after the row', () => {
  const w = [[0, 400], [500, 900]];
  assert.equal(R.activeWord(w, 100), 0);
  assert.equal(R.activeWord(w, 450), 0);   // gap: last started word, within 250 ms of its end
  assert.equal(R.activeWord(w, 600), 1);
  assert.equal(R.activeWord(w, 1300), -1);
  assert.equal(R.activeWord(w, -5), -1);
  assert.equal(R.activeWord(null, 5), -1);
});

test('validateLayer drops a row whose w length disagrees with its key', () => {
  const good = R.buildLayer([{ order_index: 0, words: ['א', 'ב'] }], [[0, 100]], asr([['א', 0, 50], ['ב', 50, 100]]));
  const k = good.rows[0].k;
  const bad = { schema: R.SCHEMA, rows: [good.rows[0], { o: 1, k, t: 0, w: [0, 1] }, { o: 9, k, t: 0, w: [0, 1, 0, 1] }] };
  assert.deepEqual(R.validateLayer(bad, 2).rows, [good.rows[0]]);
  assert.equal(R.validateLayer({ schema: 'x', rows: [] }, 2), null);
  assert.equal(R.validateLayer({ schema: R.SCHEMA, rows: [{ o: 0, k, t: 5, w: [0, -1, 0, 3] }] }, 1), null);   // negative duration
  assert.equal(R.validateLayer({ schema: R.SCHEMA, rows: [{ o: 0, k, t: 5, w: [-9, 1, 0, 3] }] }, 1), null);   // starts before 0
});

test('spansFromEntries gives no span to a row split over two timing entries', () => {
  const entries = [{ o: 0, t: 0, end: 1 }, { o: 0, t: 1, end: 3 }, { o: 1, t: 3, end: 4 }];
  assert.deepEqual(R.spansFromEntries(entries, 2), [null, [3000, 4000]]);
});

test('a one-hour video layer stays within 120 KB', () => {
  const rows = [], spans = [], asrWords = [];
  for (let r = 0; r < 963; r++) {
    const words = [], t0 = r * 3736;
    for (let k = 0; k < 8; k++) { const w = 'מילה' + String.fromCharCode(0x05D0 + ((r + k) % 22)); words.push(w); asrWords.push({ w, s: t0 + k * 450, e: t0 + k * 450 + 400 }); }
    rows.push({ order_index: r, words }); spans.push([t0, t0 + 3736]);
  }
  const layer = R.buildLayer(rows, spans, asrWords);
  assert.equal(layer.rows.length, 963);
  assert.ok(JSON.stringify(layer).length <= 120000, 'size ' + JSON.stringify(layer).length);
  const last = R.wordsFor(layer, 962, rows[962].words)[7], at = 962 * 3736 + 7 * 450;   // stored in 1/100 s
  assert.ok(Math.abs(last[0] - at) <= 10 && Math.abs(last[1] - (at + 400)) <= 10, JSON.stringify(last));
});

test('rowWords: the vocalized words, only when the plain cell counts the same words', () => {
  assert.deepEqual(R.rowWords(['שלום', 'לכולם'], ['שָׁלוֹם', 'לְכֻלָּם']), ['שָׁלוֹם', 'לְכֻלָּם']);
  assert.deepEqual(R.rowWords([], ['שָׁלוֹם']), ['שָׁלוֹם']);
  assert.equal(R.rowWords(['צה', 'ל'], ['צה״ל']), null);   // ASCII quote splits the plain word: offsets would shift
});

test('Ф1.1 layerFromPassport: a personal recording builds its layer at open from the rows timing and the recognized words', () => {
  const R = require('../public/js/row-word-timing.js');
  const audio = { timing: { entries: [{ o: 0, t: 0, end: 2 }, { o: 1, t: 2, end: 4 }] },
    asr: { words: [{ w: 'שלום', s: 100, e: 500 }, { w: 'לכולם', s: 600, e: 1200 }, { w: 'היום', s: 2100, e: 2500 }, { w: 'נדבר', s: 2600, e: 3000 }] } };
  const rowsWords = [['שלום', 'לכולם'], ['היום', 'נדבר']];
  const layer = R.layerFromPassport(audio, rowsWords);
  assert.deepEqual(R.wordsFor(layer, 1, rowsWords[1]), [[2100, 2500], [2600, 3000]]);
  assert.equal(R.layerFromPassport({ timing: null, asr: audio.asr }, rowsWords), null);
  assert.equal(R.layerFromPassport({ timing: audio.timing, asr: {} }, rowsWords), null);
});

test('Ф1.1 Studio row timing has no end: a row ends where the next begins, the last runs to the end', () => {
  const R = require('../public/js/row-word-timing.js');
  assert.deepEqual(R.spansFromEntries([{ o: 0, t: 0.64 }, { o: 1, t: 15.4 }, { o: 2, t: 20 }], 3), [[640, 15400], [15400, 20000], [20000, Infinity]]);
  assert.deepEqual(R.spansFromEntries([{ o: 0, t: 1, end: 2 }, { o: 1, t: 3, end: 4 }], 2), [[1000, 2000], [3000, 4000]]);
});
