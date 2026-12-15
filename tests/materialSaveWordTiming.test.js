'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const MS = require('../public/js/material-save.js');
const RWT = require('../public/js/row-word-timing.js');
const RM = require('../public/js/reader-morph.js');

const meta = () => ({ source: { audio: { timing: { entries: [{ o: 0, t: 0, end: 2 }, { o: 1, t: 2, end: 4 }] },
  asr: { method: 'gemini-transcribe', words: [{ w: 'שלום', s: 100, e: 500 }, { w: 'לכולם', s: 600, e: 1200 }, { w: 'היום', s: 2100, e: 2500 }, { w: 'נדבר', s: 2600, e: 3000 }] } } } });

test('Ф1.1 saving a recognized recording stores the word layer and drops the raw words', () => {
  const rows = [{ he: 'שלום לכולם' }, { he: 'היום נדבר' }];
  const out = MS.withWordTiming(meta(), rows);
  assert.equal(out.source.audio.asr.words, undefined);
  const layer = RWT.validateLayer(out.word_timing, 2);
  const words = i => RWT.rowWords(RM.words(rows[i].he), RM.words(''));
  assert.deepEqual(RWT.wordsFor(layer, 0, words(0)), [[100, 500], [600, 1200]]);
  assert.deepEqual(RWT.wordsFor(layer, 1, words(1)), [[2100, 2500], [2600, 3000]]);
});

test('Ф1.1 a row edited before saving gets no borrowed word times', () => {
  const rows = [{ he: 'שלום לכולם' }, { he: 'מחר נדבר על משהו אחר' }];
  const layer = RWT.validateLayer(MS.withWordTiming(meta(), rows).word_timing, 2);
  assert.ok(RWT.wordsFor(layer, 0, RWT.rowWords(RM.words(rows[0].he), [])));
  assert.equal(RWT.wordsFor(layer, 1, RWT.rowWords(RM.words(rows[1].he), [])), null);
});

test('Ф1.1 a recording without words is left as it was', () => {
  const m = { source: { audio: { timing: { entries: [] }, asr: { method: 'gemini-asr' } } } };
  assert.deepEqual(MS.withWordTiming(m, [{ he: 'א' }]), m);
});

test('Ф1.1 rows not timed yet at save: the words stay for the Room to time at open', () => {
  const m = meta(); m.source.audio.timing = null;
  const out = MS.withWordTiming(m, [{ he: 'שלום לכולם' }]);
  assert.equal(out.source.audio.asr.words.length, 4);
  assert.equal(out.word_timing, undefined);
});
