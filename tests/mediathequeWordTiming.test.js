'use strict';
// Mediatheque word sync, Task 2 (plan 2026-12-15-mediatheque-word-sync): whisper word timing from the home PC's
// ASR-ZIP rides into the published card as source_meta.word_timing.
const test = require('node:test'), assert = require('node:assert/strict');
const { buildMediaArchive } = require('../editor/mediaArchive');
const MediaJob = require('../editor/mediaJob');
const MaterialArchive = require('../publication/materialArchive');
const RowWordTiming = require('../public/js/row-word-timing');
const { VIDEO, SEGS, ROWS, asrZip, setup, textOf } = require('./helpers/mediathequeWordSyncHarness.cjs');


test('asrWordsFromZip reads whisper words in ms', () => {
  const words = MediaJob.asrWordsFromZip(asrZip());
  assert.equal(words.length, 8);
  assert.deepEqual(words[0], { w: 'שלום', s: 500, e: 1200 });
  assert.deepEqual(words.map(x => x.s), [...words.map(x => x.s)].sort((a, b) => a - b));
});

test('asrWordsFromZip without words gives an empty list', () => {
  assert.deepEqual(MediaJob.asrWordsFromZip(asrZip(SEGS.map(({ words, ...s }) => s))), []);
});

async function archiveBytes() {
  const segments = MediaJob.segmentsFromAsrZip(asrZip()).segments;
  const rows = Object.fromEntries(ROWS.map((r, i) => [segments[i].i, r]));
  const { bytes } = await buildMediaArchive({ job: { job_id: 'job_1', video_id: VIDEO, url: 'https://youtu.be/' + VIDEO, title: 'Сюжет' }, segments, audio: null, rows, exportedAt: '2026-12-15T08:00:00.000Z' });
  return bytes;
}

test('inspectArchive puts word timing into source_meta for matching rows', async () => {
  const r = await MaterialArchive.inspectArchive(await archiveBytes(), { mode: 'youtube', youtubeUrl: 'https://youtu.be/' + VIDEO, asrWords: MediaJob.asrWordsFromZip(asrZip()) });
  const text = r.snapshot.library.texts[0], layer = text.source_meta.word_timing;
  assert.equal(r.wordTimingRows, 2);
  assert.deepEqual(layer.rows.map(x => x.o), [0, 2]);
  // על → אל is a different word. The whole row stays playable without invented karaoke.
  assert.equal(RowWordTiming.wordsFor(layer, 1, ['הַיּוֹם', 'נְדַבֵּר', 'אֶל', 'הַיָּם']), null);
  const entry=text.source_meta.source.audio.timing.entries.find(e=>e.o===1);
  assert.equal(entry.t,6.4);assert.equal(entry.end,9.9);
  assert.equal(RowWordTiming.validateLayer(layer, text.rows.length).rows.length, 2);
});

test('inspectArchive without asrWords leaves no layer and the same snapshot', async () => {
  const bytes = await archiveBytes();
  const a = await MaterialArchive.inspectArchive(bytes, { mode: 'youtube', youtubeUrl: 'https://youtu.be/' + VIDEO });
  const b = await MaterialArchive.inspectArchive(bytes, { mode: 'youtube', youtubeUrl: 'https://youtu.be/' + VIDEO, asrWords: [] });
  assert.equal(a.snapshot.library.texts[0].source_meta.word_timing, undefined);
  assert.equal(a.wordTimingRows, 0);
  assert.deepEqual(a.snapshot, b.snapshot);
});

test('publish from the queue carries the job ASR words into the public card', async t => {
  const h = await setup(t);
  assert.deepEqual((await h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 3, rows: ROWS })).problems, []);
  const r = await h.call('media_publish', { work_id: h.work_id, title_ru: 'Море' });
  assert.equal(r.ok, true, JSON.stringify(r));
  const text = await textOf(h, r.material);
  assert.equal(text.source_meta.word_timing.schema, 'row-word-timing-v1');
  assert.equal(text.source_meta.word_timing.rows.length, 2);
});

test('publish still works when the ASR has no word timing', async t => {
  const h = await setup(t, asrZip(SEGS.map(({ words, ...s }) => s)));
  await h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 3, rows: ROWS });
  const r = await h.call('media_publish', { work_id: h.work_id });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await textOf(h, r.material)).source_meta.word_timing, undefined);
});
