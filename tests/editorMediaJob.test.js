'use strict';
// Editor connector, Task 8: a Mediatheque job's ASR segments in the workspace (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const AdmZip = require('adm-zip');
const { segmentsFromAsrZip } = require('../editor/mediaJob');
const { createWorkspace } = require('../editor/workspace');
const { createEditorTools } = require('../editor/tools');

const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };
const AUDIO = 'f'.repeat(64);
function asrZip({ jsonl = false, segs } = {}) {
  const z = new AdmZip();
  z.addFile('manifest.json', Buffer.from(JSON.stringify({ completed: true, audio: { sha256: AUDIO, bytes: 1234, container_duration_seconds: 12.5 } })));
  const list = segs || [{ start: 4.5, end: 7, text: ' שני ' }, { start: 0.48, end: 3, text: ' ראשון,' }, { start: 7, end: 8, text: '   ' }, { start: 8.2, end: 11.9, text: 'שלישי.' }];
  if (jsonl) z.addFile('raw/segments.jsonl', Buffer.from(list.map(s => JSON.stringify(s)).join('\n') + '\n'));
  else z.addFile('raw/segments.json', Buffer.from(JSON.stringify({ schema_version: 1, segments: list })));
  z.addFile('review.json', Buffer.from(JSON.stringify({ skipped_regions: [{ start: 11.9, end: 12.5, verified_silence: false }] })));
  z.addFile('qc.json', Buffer.from(JSON.stringify({ diagnostic_only: true, segments: 4 })));
  return z.toBuffer();
}

test('segments.json: seconds become ms, sorted by start, empty dropped; audio, gaps and qc kept', () => {
  const r = segmentsFromAsrZip(asrZip());
  assert.deepEqual(r.segments, [{ i: 0, start_ms: 480, end_ms: 3000, text: 'ראשון,' }, { i: 1, start_ms: 4500, end_ms: 7000, text: 'שני' }, { i: 2, start_ms: 8200, end_ms: 11900, text: 'שלישי.' }]);
  assert.deepEqual(r.gaps, [{ start_ms: 11900, end_ms: 12500, verified_silence: false }]);
  assert.deepEqual(r.audio, { sha256: AUDIO, bytes: 1234, duration_ms: 12500 });
  assert.equal(r.qc.segments, 4);
});

test('the jsonl variant reads the same', () => {
  assert.deepEqual(segmentsFromAsrZip(asrZip({ jsonl: true })).segments, segmentsFromAsrZip(asrZip()).segments);
});

test('a zip without segments is refused by code', () => {
  const z = new AdmZip(); z.addFile('manifest.json', Buffer.from('{}'));
  assert.throws(() => segmentsFromAsrZip(z.toBuffer()), e => e.code === 'MEDIA_ASR_UNREADABLE');
});

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-media-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const zipFile = path.join(root, 'asr.zip'); fs.writeFileSync(zipFile, asrZip());
  const calls = [];
  const JOB = { job_id: 'mj_1', video_id: 'sYd4zgR7f6w', url: 'https://youtu.be/sYd4zgR7f6w', title: 'Сюжет', channel_title: 'Kan 11', duration_sec: 13, status: 'asr_ready' };
  const queue = {
    nextForDot: async () => ({ ...JOB, retry: false }),
    takeForDot: async (id, ed) => { calls.push(['take', id, ed]); if (id !== 'mj_1') throw Object.assign(new Error('x'), { code: 'MEDIA_JOB_NOT_TAKEN', status: 409 }); return { ...JOB, status: 'dot_taken' }; },
    asrZipPath: async () => zipFile,
    dotFail: async (id, ed, o) => { calls.push(['fail', id, ed, o]); return { ...JOB, status: 'failed_publish' }; },
  };
  const ws = createWorkspace({ root: path.join(root, 'work') });
  const tools = createEditorTools({ ws, queue });
  return { calls, ws, call: (name, args = {}) => tools.call(ACTOR, name, args) };
}

test('media_take_job takes the next job with the connection\'s editor and opens a folder', async t => {
  const h = setup(t);
  const r = await h.call('media_take_job');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(h.calls[0], ['take', 'mj_1', 'ned_1']);
  assert.equal(r.work_id, 'm_mj_1');
  assert.deepEqual(r.job, { job_id: 'mj_1', url: 'https://youtu.be/sYd4zgR7f6w', title: 'Сюжет', channel_title: 'Kan 11', duration_sec: 13 });
  assert.equal(r.segment_count, 3);
  assert.equal(r.gaps.length, 1);
  const s = await h.call('media_read_segments', { work_id: r.work_id, from: 1, to: 5 });
  assert.deepEqual(s.segments.map(x => [x.i, x.text, x.start_ms]), [[1, 'שני', 4500], [2, 'שלישי.', 8200]]);
});

test('rows are one per segment; timing in a row is not taken, the ASR timing stays', async t => {
  const h = setup(t);
  const { work_id } = await h.call('media_take_job', { job_id: 'mj_1' });
  const row = i => ({ he_plain: 'שורה ' + i, he_niqqud: 'שׁוּרָה', translit: 'shura', translit_ru: 'шура', ru: 'Строка ' + i, glosses: [{ gloss: 'строка' }] });
  const r = await h.call('media_submit_rows', { work_id, from: 0, to: 2, rows: [{ ...row(0), start_ms: 1 }, { drop: true }, row(2)] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.problems, [{ row: 0, code: 'TIMING_FROM_ASR' }]);
  assert.deepEqual(r.left, { rows_done: 3, rows_total: 3, dropped: 1 });
  const s = await h.call('media_read_segments', { work_id, from: 0, to: 2 });
  assert.equal(s.segments[0].start_ms, 480);
  assert.equal(s.segments[0].row.ru, 'Строка 0'); assert.equal(s.segments[0].row.start_ms, undefined);
  assert.equal(s.segments[1].row.drop, true);
  const bad = await h.call('media_submit_rows', { work_id, from: 0, to: 1, rows: [row(0)] });
  assert.equal(bad.ok, false); assert.equal(bad.error, 'ROWS_RANGE_MISMATCH'); assert.equal(bad.segment_count, 3);
  const g = await h.call('media_submit_rows', { work_id, from: 0, to: 0, rows: [{ ...row(0), glosses: [{ gloss: 'a' }, { gloss: 'b' }] }] });
  assert.deepEqual(g.problems, [{ row: 0, code: 'GLOSS_COUNT_MISMATCH', words: ['שׁוּרָה'] }]);
});

test('quality limitations are kept; media_fail_job passes the reason and closes the folder', async t => {
  const h = setup(t);
  const { work_id } = await h.call('media_take_job');
  assert.equal((await h.call('media_set_quality', { work_id, limitations: ['тихая речь 03:10–03:40'] })).ok, true);
  assert.equal((await h.call('media_set_quality', { work_id, limitations: ['x'.repeat(301)] })).error, 'QUALITY_INVALID');
  const f = await h.call('media_fail_job', { job_id: 'mj_1', reason: 'речь не на иврите' });
  assert.equal(f.ok, true);
  assert.deepEqual(h.calls.at(-1), ['fail', 'mj_1', 'ned_1', { reason: 'речь не на иврите' }]);
  assert.equal(h.ws.dir('ned_1', work_id), null);
});

// Final review I3: a row is one line, like its segment (the 3.11.615 collapse came from a line break inside a row).
test('row text is one line: line breaks and runs of spaces collapse', async t => {
  const h = setup(t);
  const { work_id } = await h.call('media_take_job');
  await h.call('media_submit_rows', { work_id, from: 0, to: 0, rows: [{ he_plain: 'שורה\nשנייה  כאן', ru: 'Строка\r\nвторая' }] });
  const s = await h.call('media_read_segments', { work_id, from: 0, to: 0 });
  assert.equal(s.segments[0].row.he_plain, 'שורה שנייה כאן'); assert.equal(s.segments[0].row.ru, 'Строка вторая');
});

// Final review I1: writing rows keeps the video held (a 2938-segment video takes longer than one 4-hour hold).
test('saving rows or quality renews the hold on the job', async t => {
  const h = setup(t);
  const { work_id } = await h.call('media_take_job');
  const before = h.calls.filter(c => c[0] === 'take').length;
  await h.call('media_submit_rows', { work_id, from: 0, to: 0, rows: [{ he_plain: 'א', ru: 'а' }] });
  await h.call('media_set_quality', { work_id, limitations: [] });
  assert.equal(h.calls.filter(c => c[0] === 'take').length, before + 2);
});

// Final review I2: an unusable ASR is reported with the job it belongs to, so the assistant can refuse that job.
test('an empty ASR answers with the job_id to refuse', async t => {
  const h = setup(t);
  const root = path.dirname(h.ws.dir('ned_1', (await h.call('media_take_job')).work_id));
  const z = new AdmZip(); z.addFile('manifest.json', Buffer.from('{}')); z.addFile('raw/segments.json', Buffer.from('{"segments":[{"start":0,"end":1,"text":"  "}]}'));
  fs.writeFileSync(path.join(root, '..', '..', 'asr.zip'), z.toBuffer());
  h.ws.close('ned_1', 'm_mj_1');
  const r = await h.call('media_take_job');
  assert.equal(r.ok, false); assert.equal(r.error, 'MEDIA_ASR_EMPTY'); assert.equal(r.job_id, 'mj_1');
});
