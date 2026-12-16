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

// Ф1.2b: before saving, the Studio rebuilds the passport from the media package; facts only this import knows
// (the recognized words, the person's YouTube link) must ride over, or a re-imported file loses them.
const ref = (p, r) => ({ package_id: p, revision_id: r });
test('Ф1.2b the import\'s words and YouTube link ride over to the package passport of the same media', () => {
  const prior = { media_package_ref: ref('mpkg:a', 'rev:1'), audio: { asr: { words: [{ w: 'שלום', s: 0, e: 400 }] },
    video: { platform: 'youtube', videoId: 'D_AshyGgtzY', url: 'https://www.youtube.com/watch?v=D_AshyGgtzY', binding: 'owner-asserted' } } };
  const passport = { asr: { method: 'gemini-transcribe' }, media: { opfsPath: 'media/x.mp3' } };
  const out = MS.carryImportFacts(prior, 'mpkg:a', passport);
  assert.deepEqual(out.asr.words, [{ w: 'שלום', s: 0, e: 400 }]);
  assert.equal(out.video.videoId, 'D_AshyGgtzY');
  assert.equal(out.asr.method, 'gemini-transcribe');
});
test('Ф1.2b another media package carries nothing; the package\'s own link wins', () => {
  const prior = { media_package_ref: ref('mpkg:a', 'rev:1'), audio: { asr: { words: [{ w: 'x', s: 0, e: 1 }] }, video: { platform: 'youtube', videoId: 'AAAAAAAAAAA' } } };
  assert.deepEqual(MS.carryImportFacts(prior, 'mpkg:b', { asr: {} }), { asr: {} });
  const own = { asr: {}, video: { platform: 'youtube', videoId: 'BBBBBBBBBBB' } };
  assert.equal(MS.carryImportFacts(prior, 'mpkg:a', own).video.videoId, 'BBBBBBBBBBB');
  assert.equal(MS.carryImportFacts(null, 'mpkg:a', { asr: {} }).asr.words, undefined);
});

// 2026-12-15 TASK_SAVE_INCOMPLETE: the word-gloss layer stamps a draft row's occurrence id when the table is painted —
// a presentation identity, not content. A save started right after renderTable must not call that «the table changed».
test("capture: the gloss layer's occurrence stamp is not a change; a content change still is", () => {
  const MS = require("../public/js/material-save.js");
  const rows = [{ he: "שלום", ru: "" }];
  const state = { session: { mode: "draft" }, operation: null, rows, sourceText: "שלום", tableModelMeta: null, audio: null, ttsProfile: null };
  const save = MS.capture(() => state);
  rows[0]._lpGlossOccurrenceId = "draft:s1:1";
  assert.equal(save.isCurrent(), true);
  rows[0].ru = "мир";
  assert.equal(save.isCurrent(), false);
});
