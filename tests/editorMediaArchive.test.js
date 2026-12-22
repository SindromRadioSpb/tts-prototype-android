'use strict';
// Editor connector, Task 9: the server builds the Mediatheque lesson from the assistant's rows and publishes it
// into «Видео дня» (plan 2026-12-11-editor-connector).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sqlite3 = require('sqlite3');
const AdmZip = require('adm-zip');
const { createPublicationRepo } = require('../db/publicationRepo');
const { createMediaQueue } = require('../mediaqueue/mediaQueueRepo');
const { createDailyPublisher } = require('../mediaqueue/dailyPublisher');
const { createWorkspace } = require('../editor/workspace');
const { createEditorTools } = require('../editor/tools');
const { rowGlossKey } = require('../publication/glossRowKey');

const MIGRATIONS = ['020_identity.sql', '056_group_song_corpus_p0.sql', '057_group_corpus_audio_revisions.sql', '058_group_corpus_catalog_metadata.sql',
  '063_publication_domain.sql', '067_mediatheque_structure.sql', '068_mediatheque_material_purge.sql', '069_mediatheque_purge_sources.sql',
  '099_media_queue.sql', '100_media_queue_publish.sql', '101_media_channels.sql', '102_media_worker_seen.sql', '103_media_daily_seen.sql', '105_publication_corrections.sql', '114_media_translation_review.sql', '132_mentor_archive.sql', '133_media_asr_repairs.sql','135_media_targeted_asr.sql','136_media_targeted_ingress.sql','137_editorial_model_review.sql','138_mentor_private_delivery.sql','139_media_translation_review_handoff.sql'];
const exec = (db, s) => new Promise((resolve, reject) => db.exec(s, e => e ? reject(e) : resolve()));
const VIDEO = 'sYd4zgR7f6w';
const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };
const SEGS = [{ start: 0.48, end: 3, text: ' שלום לכולם,' }, { start: 3.5, end: 6.2, text: ' (מוזיקה)' }, { start: 6.4, end: 9.9, text: 'היום נדבר על הים.' }, { start: 10.1, end: 12.4, text: 'תודה רבה.' }];

function asrZip() {
  const z = new AdmZip();
  z.addFile('manifest.json', Buffer.from(JSON.stringify({ completed: true, audio: { sha256: 'a1'.repeat(32), bytes: 99999, container_duration_seconds: 13 } })));
  z.addFile('raw/segments.json', Buffer.from(JSON.stringify({ segments: SEGS })));
  return z.toBuffer();
}
async function setup(t, { url = 'https://youtu.be/' + VIDEO, build = null } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-mpub-'));
  const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(':memory:', e => e ? reject(e) : resolve(d)); });
  await exec(db, 'PRAGMA foreign_keys=ON');
  for (const m of MIGRATIONS) await exec(db, fs.readFileSync(path.join(__dirname, '..', 'migrations', m), 'utf8'));
  await exec(db, "INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
  t.after(async () => { await new Promise(r => db.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const clock = { now: Date.parse('2026-12-11T08:00:00Z') };
  const repo = createPublicationRepo({ db, dataDir: dir });
  const queue = createMediaQueue({ db, dataDir: dir, now: () => clock.now });
  const dailyPublisher = createDailyPublisher({ repo, queue, ownerActor: async () => ({ id: 'owner', role: 'owner' }), now: () => clock.now });
  const { job } = await queue.enqueue({ url: 'https://youtu.be/' + VIDEO, source: 'owner', actorId: 'owner' });
  const l = await queue.lease('k1');
  await queue.step(l.job_id, 'k1', { status: 'acquiring', meta: { title: 'Сюжет', duration_sec: 13, channel_title: 'Kan 11' } });
  await queue.acceptAsrZip(job.job_id, 'k1', asrZip());
  // A queue whose job says another video: the archive's YouTube link then does not match the job.
  const q = url === 'https://youtu.be/' + VIDEO ? queue : new Proxy(queue, { get: (o, k) => k === 'takeForDot' ? async (...a) => ({ ...(await o.takeForDot(...a)), url }) : o[k] });
  const ws = createWorkspace({ root: path.join(dir, 'work'), now: () => clock.now });
  const later = [];
  let pub = dailyPublisher;
  const tools = createEditorTools({ ws, queue: q, dailyPublisher: { publish: (...x) => pub.publish(...x) }, ...(build ? { buildMediaArchive: build } : {}), now: () => clock.now, later: fn => later.push(fn) });
  const call = (name, args = {}) => tools.call(ACTOR, name, args);
  const { work_id } = await call('media_take_job', { job_id: job.job_id });
  return { repo, queue, job, ws, work_id, later, call, dailyPublisher, setPublisher: p => { pub = p; } };
}
const row = (he, niq, ru) => ({ he_plain: he, he_niqqud: niq, translit: 't', translit_ru: 'т', ru, glosses: niq.split(' ').map(w => ({ gloss: 'г' })) });
async function fill(h) {
  return h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 3, rows: [
    row('שלום לכולם,', 'שָׁלוֹם לְכֻלָּם,', 'Всем привет,'), { drop: true },
    row('היום נדבר על הים.', 'הַיּוֹם נְדַבֵּר עַל הַיָּם.', 'Сегодня поговорим о море.'), row('תודה רבה.', 'תּוֹדָה רַבָּה.', 'Большое спасибо.')] });
}
const daily = async h => ((await h.repo.getPublicMediatheque()).structure.categories.find(c => c.id === 'm_daily_video') || { items: [] }).items;
const textOf = async (h, m) => { const w = await h.repo.getPublicWork(m.slug, m.workId); const s = typeof w.snapshot === 'string' ? JSON.parse(w.snapshot) : (w.snapshot || w.item.snapshot); return (typeof s === 'string' ? JSON.parse(s) : s).library.texts[0]; };

test('publish: a material in «Видео дня» with one row per kept segment, ASR timing, the assistant\'s layers', async t => {
  const h = await setup(t);
  assert.deepEqual((await fill(h)).problems, []);
  assert.equal((await h.call('media_set_quality', { work_id: h.work_id, limitations: ['музыка 00:03–00:06'] })).ok, true);
  const r = await h.call('media_publish', { work_id: h.work_id, title_ru: 'Море' });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal((await daily(h)).length, 1);
  assert.match(r.url, /^\/library\.html\?public_corpus=media-[a-f0-9]{20}&public_work=work-[a-f0-9]{24}$/);
  const text = await textOf(h, r.material);
  assert.equal(text.title, 'Море');
  assert.deepEqual(text.rows.map(x => x.russian), ['Всем привет,', 'Сегодня поговорим о море.', 'Большое спасибо.']);
  assert.equal(text.rows[0].edit_meta._studio_material.field_meta.ru.provider, 'Claude');
  const segs = text.source_meta.source.audio.segments;
  assert.deepEqual(segs.map(s => [s.start, s.end]), [[0.48, 3], [6.4, 9.9], [10.1, 12.4]]);
  assert.equal(text.source_meta.playback_source.history[0].source.video_id, VIDEO);
  assert.equal(text.word_gloss_ai_layer.rows.length, 3);
  assert.equal(text.word_gloss_ai_layer.rows[1].key, rowGlossKey({ he_niqqud: 'הַיּוֹם נְדַבֵּר עַל הַיָּם.', ru: 'Сегодня поговорим о море.' }));
  assert.equal((await h.queue.get(h.job.job_id)).status, 'published');
});

test('a dropped segment is absent from the table and kept in the raw track', async t => {
  const h = await setup(t);
  await fill(h);
  const dir = h.ws.dir('ned_1', h.work_id);
  const { buildMediaArchive } = require('../editor/mediaArchive');
  const job = JSON.parse(fs.readFileSync(path.join(dir, 'job.json'), 'utf8')), seg = JSON.parse(fs.readFileSync(path.join(dir, 'segments.json'), 'utf8'));
  const { input } = await buildMediaArchive({ job, segments: seg.segments, audio: seg.audio, rows: JSON.parse(fs.readFileSync(path.join(dir, 'rows.json'), 'utf8')), limitations: [], label: 'Claude', exportedAt: '2026-12-11T08:00:00.000Z' });
  assert.equal(input.raw_revisions[0].segments.length, 4);
  assert.equal(input.corrected_revisions[0].segments.length, 3);
  assert.equal(input.table_revisions[0].rows.length, 3);
  assert.deepEqual(input.quality_report.limitations, []);
});

test('unfinished rows are refused before anything is published', async t => {
  const h = await setup(t);
  await h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 0, rows: [row('שלום לכולם,', 'שָׁלוֹם לְכֻלָּם,', 'Всем привет,')] });
  const r = await h.call('media_publish', { work_id: h.work_id });
  assert.equal(r.ok, false); assert.equal(r.error, 'MEDIA_ROWS_INCOMPLETE'); assert.deepEqual(r.missing, [1, 2, 3]);
  assert.equal((await daily(h)).length, 0);
});

test('publishing twice gives one material; the second answer is the same', async t => {
  const h = await setup(t);
  await fill(h);
  const [a, b] = await Promise.all([h.call('media_publish', { work_id: h.work_id }), h.call('media_publish', { work_id: h.work_id })]);
  assert.equal(a.ok, true, JSON.stringify(a)); assert.deepEqual(b.material, a.material);
  const c = await h.call('media_publish', { work_id: h.work_id });
  assert.equal(c.already, true); assert.deepEqual(c.material, a.material);
  assert.equal((await daily(h)).length, 1);
  assert.equal(h.later.length, 1);
});

test('a job whose link is another video → MATERIAL_SOURCE_MISMATCH, nothing published', async t => {
  const h = await setup(t, { url: 'https://youtu.be/AAAAAAAAAAA' });
  await fill(h);
  const r = await h.call('media_publish', { work_id: h.work_id });
  assert.equal(r.ok, false, JSON.stringify(r)); assert.equal(r.error, 'MATERIAL_SOURCE_MISMATCH');
  assert.equal((await daily(h)).length, 0);
});

// Final review I4: once an archive was sent, rows stay as sent until the server refuses the archive itself —
// a changed archive after MEDIA_PUBLISH_RETRY could become a second public material.
test('after a send that must be repeated, rows are frozen and the same bytes go again', async t => {
  const h = await setup(t);
  await fill(h);
  const real = h.dailyPublisher;
  const sent = [];
  let failOnce = true;
  h.setPublisher({ publish: async (id, ed, bytes) => { sent.push(require('node:crypto').createHash('sha256').update(bytes).digest('hex'));
    if (failOnce) { failOnce = false; throw Object.assign(new Error('MEDIA_PUBLISH_RETRY'), { code: 'MEDIA_PUBLISH_RETRY', status: 409 }); } return real.publish(id, ed, bytes); } });
  assert.equal((await h.call('media_publish', { work_id: h.work_id })).error, 'MEDIA_PUBLISH_RETRY');
  const frozen = await h.call('media_submit_rows', { work_id: h.work_id, from: 0, to: 0, rows: [{ he_plain: 'שלום', ru: 'Привет' }] });
  assert.equal(frozen.ok, false); assert.equal(frozen.error, 'MEDIA_PUBLISH_PENDING');
  assert.equal((await h.call('media_publish', { work_id: h.work_id })).ok, true);
  assert.equal(sent[0], sent[1]);
});

// Polish 3.11.994: a failure inside the archive build is named, not a SERVER_ERROR to be retried forever.
test('a failing archive build answers MEDIA_ARCHIVE_BUILD_FAILED with the cause', async t => {
  const h = await setup(t, { build: async () => { throw Object.assign(new Error('x'), { code: 'SEGMENT_TIMING_INVALID' }); } });
  await fill(h);
  const r = await h.call('media_publish', { work_id: h.work_id });
  assert.equal(r.ok, false); assert.equal(r.error, 'MEDIA_ARCHIVE_BUILD_FAILED'); assert.equal(r.cause, 'SEGMENT_TIMING_INVALID');
});

// Polish 3.11.994: after a send the archive cannot change, so a new title then is refused, not silently dropped.
test('a different title while the sent archive waits for a retry is refused', async t => {
  const h = await setup(t);
  await fill(h);
  const real = h.dailyPublisher;
  let failOnce = true;
  h.setPublisher({ publish: async (...x) => { if (failOnce) { failOnce = false; throw Object.assign(new Error('MEDIA_PUBLISH_RETRY'), { code: 'MEDIA_PUBLISH_RETRY', status: 409 }); } return real.publish(...x); } });
  assert.equal((await h.call('media_publish', { work_id: h.work_id, title_ru: 'Первое' })).error, 'MEDIA_PUBLISH_RETRY');
  const other = await h.call('media_publish', { work_id: h.work_id, title_ru: 'Второе' });
  assert.equal(other.ok, false); assert.equal(other.error, 'MEDIA_PUBLISH_PENDING'); assert.equal(other.title_ru, 'Первое');
  const same = await h.call('media_publish', { work_id: h.work_id, title_ru: 'Первое' });
  assert.equal(same.ok, true, JSON.stringify(same));
  assert.equal((await textOf(h, same.material)).title, 'Первое');
});
