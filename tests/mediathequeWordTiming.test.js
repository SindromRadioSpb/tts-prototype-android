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

async function archiveBytes(quality = null) {
  const segments = MediaJob.segmentsFromAsrZip(asrZip()).segments;
  const rows = Object.fromEntries(ROWS.map((r, i) => [segments[i].i, r]));
  const { bytes, input } = await buildMediaArchive({ job: { job_id: 'job_1', video_id: VIDEO, url: 'https://youtu.be/' + VIDEO, title: 'Сюжет' }, segments, audio: null, rows, exportedAt: '2026-12-15T08:00:00.000Z' });
  if(!quality)return bytes;
  input.quality_report={...input.quality_report,...quality};
  const files=await require('../public/js/portable-learning-package-core').buildPackageFiles(input,{mode:'snapshot',exported_at:'2026-12-15T08:00:00.000Z',app_version:'editor-connector'});
  return Buffer.from(await require('../public/js/studio-portable-learning-package').zipFiles(files,'nodebuffer'));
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


test('explicit final row-only indices suppress even exact matching words; preserve original timing and other rows',async()=>{
  const opts={mode:'youtube',youtubeUrl:'https://youtu.be/'+VIDEO,asrWords:MediaJob.asrWordsFromZip(asrZip())};
  const before=await MaterialArchive.inspectArchive(await archiveBytes(),opts);
  const after=await MaterialArchive.inspectArchive(await archiveBytes({required_row_only_indices:[0]}),opts);
  const a=after.snapshot.library.texts[0],b=before.snapshot.library.texts[0];
  assert.deepEqual(a.source_meta.word_timing_excluded_rows,[0]);
  assert.deepEqual(a.source_meta.word_timing.rows,b.source_meta.word_timing.rows.filter(r=>r.o!==0));
  assert.deepEqual(a.source_meta.source.audio.timing,b.source_meta.source.audio.timing);
  assert.deepEqual(a.rows,b.rows);assert.equal(after.wordTimingRows,1);
  const covered=await MaterialArchive.inspectArchive(await archiveBytes({required_row_only_indices:[2,0]}),opts);
  assert.equal(covered.wordTimingRows,0);assert.equal(covered.snapshot.library.texts[0].source_meta.word_timing,undefined);
  assert.deepEqual(covered.snapshot.library.texts[0].source_meta.word_timing_excluded_rows,[0,2]);
});

test('row-only metadata must name existing final table rows, never ASR indices; invalid shapes fail even with no word timing',async()=>{
  for(const bad of [[-1],[3],[0,0],['0'],[0.5],null,true,{0:true},[{order_index:0}]]){
    await assert.rejects(async()=>MaterialArchive.inspectArchive(await archiveBytes({required_row_only_indices:bad}),{youtubeUrl:'https://youtu.be/'+VIDEO}),{code:'MATERIAL_WORD_TIMING_OPT_OUT_INVALID'});
  }
});

test('quality report cannot grant positive timing; unrelated uncertain_rows journal and old packages do not suppress',async()=>{
  const opts={youtubeUrl:'https://youtu.be/'+VIDEO,asrWords:MediaJob.asrWordsFromZip(asrZip())};
  const base=await MaterialArchive.inspectArchive(await archiveBytes(),opts);
  const fake=await MaterialArchive.inspectArchive(await archiveBytes({uncertain_rows:[0],word_timing:{schema:'row-word-timing-v1',rows:[{o:1,k:'fake',t:0,w:[1,2]}]}}),opts);
  assert.deepEqual(fake.snapshot.library.texts[0].source_meta.word_timing,base.snapshot.library.texts[0].source_meta.word_timing);
  assert.equal(fake.snapshot.library.texts[0].source_meta.word_timing_excluded_rows,undefined);
  const noSource=await MaterialArchive.inspectArchive(await archiveBytes({required_row_only_indices:[0],word_timing:{schema:'row-word-timing-v1',rows:[{o:2,t:0,w:[1,2]}]}}),{youtubeUrl:'https://youtu.be/'+VIDEO});
  assert.equal(noSource.wordTimingRows,0);
  assert.equal(noSource.snapshot.library.texts[0].source_meta.word_timing,undefined);
});

test('row-only opt-out wins over recovered words and preserves lexical and interval validation',async()=>{
  const bytes=await archiveBytes({required_row_only_indices:[0]});
  const words=MediaJob.asrWordsFromZip(asrZip());
  const recovered=new Map([[0,words.slice(0,2)],[2,[{...words[6],s:1},words[7]]]]);
  const out=await MaterialArchive.inspectArchive(bytes,{youtubeUrl:'https://youtu.be/'+VIDEO,asrWords:words,recoveredWords:recovered});
  assert.equal(out.wordTimingRows,0);
});

test('real queue publication persists opt-out and backfill does not reintroduce karaoke',async t=>{
  const h=await setup(t);
  const bytes=await archiveBytes({required_row_only_indices:[0]});
  const result=await h.dailyPublisher.publish(h.job.job_id,'ned_1',bytes);
  assert.equal(result.job.status,'published');
  const text=await textOf(h,result.material);
  assert.deepEqual(text.source_meta.word_timing_excluded_rows,[0]);
  assert.deepEqual(text.source_meta.word_timing.rows.map(x=>x.o),[2]);
  const backfill=await require('../publication/wordTimingBackfill').backfillWordTiming({db:h.db,repo:h.repo,dataDir:h.dir,actor:{id:'owner',role:'owner'},apply:true});
  assert.equal(backfill.items[0].status,'same');
  assert.deepEqual((await textOf(h,result.material)).source_meta.word_timing.rows.map(x=>x.o),[2]);
});

test('row-only report does not excuse foreign video or expected original ASR binding',async()=>{
  const bytes=await archiveBytes({required_row_only_indices:[0]});
  await assert.rejects(MaterialArchive.inspectArchive(bytes,{youtubeUrl:'https://youtu.be/xxxxxxxxxxx'}),{code:'MATERIAL_SOURCE_MISMATCH'});
  await assert.rejects(MaterialArchive.inspectArchive(bytes,{youtubeUrl:'https://youtu.be/'+VIDEO,expectedAsrSha:'a'.repeat(64),expectedAudioSha:'b'.repeat(64),verifyAsrSegments:()=>true}),{code:'MATERIAL_ASR_REVISION_MISMATCH'});
});
