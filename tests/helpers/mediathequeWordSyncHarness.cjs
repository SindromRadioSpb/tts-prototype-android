'use strict';
// Mediatheque word sync (plan 2026-12-15): a queue job with a whisper ASR-ZIP (word timing included), the editor tools
// and the daily publisher over an in-memory database. Used by mediathequeWordTiming and backfillWordTiming tests.
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sqlite3 = require('sqlite3');
const AdmZip = require('adm-zip');
const { createPublicationRepo } = require('../../db/publicationRepo');
const { createMediaQueue } = require('../../mediaqueue/mediaQueueRepo');
const { createDailyPublisher } = require('../../mediaqueue/dailyPublisher');
const { createWorkspace } = require('../../editor/workspace');
const { createEditorTools } = require('../../editor/tools');

const MIGRATIONS = ['020_identity.sql', '056_group_song_corpus_p0.sql', '057_group_corpus_audio_revisions.sql', '058_group_corpus_catalog_metadata.sql',
  '063_publication_domain.sql', '067_mediatheque_structure.sql', '068_mediatheque_material_purge.sql', '069_mediatheque_purge_sources.sql',
  '099_media_queue.sql', '100_media_queue_publish.sql', '101_media_channels.sql', '102_media_worker_seen.sql', '103_media_daily_seen.sql', '105_publication_corrections.sql', '114_media_translation_review.sql', '132_mentor_archive.sql', '133_media_asr_repairs.sql','135_media_targeted_asr.sql','136_media_targeted_ingress.sql','137_editorial_model_review.sql','138_mentor_private_delivery.sql','139_media_translation_review_handoff.sql'];
const exec = (db, s) => new Promise((resolve, reject) => db.exec(s, e => e ? reject(e) : resolve()));
const VIDEO = 'sYd4zgR7f6w';
const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };
const w = (word, start, end) => ({ word: ' ' + word, start, end, probability: 0.9 });
const SEGS = [
  { start: 0.48, end: 3, text: ' שלום לכולם,', words: [w('שלום', 0.5, 1.2), w('לכולם,', 1.3, 2.8)] },
  { start: 3.5, end: 6.2, text: ' (מוזיקה)', words: [] },
  { start: 6.4, end: 9.9, text: 'היום נדבר על הים.', words: [w('היום', 6.5, 7), w('נדבר', 7.1, 7.9), w('על', 8, 8.3), w('הים.', 8.4, 9.6)] },
  { start: 10.1, end: 12.4, text: 'תודה רבה.', words: [w('תודה', 10.2, 10.9), w('רבה.', 11, 12.2)] },
];
function asrZip(segs = SEGS) {
  const z = new AdmZip();
  z.addFile('manifest.json', Buffer.from(JSON.stringify({ completed: true, audio: { sha256: 'a1'.repeat(32), bytes: 99999, container_duration_seconds: 13 } })));
  z.addFile('raw/segments.json', Buffer.from(JSON.stringify({ segments: segs })));
  return z.toBuffer();
}
const row = (he, niq, ru) => ({ he_plain: he, he_niqqud: niq, translit: 't', translit_ru: 'т', ru });
// Row 2 has a corrected word (הים → הימים would change it; here נדבר → נדבר stays, על is corrected to אל).
const ROWS = [row('שלום לכולם,', 'שָׁלוֹם לְכֻלָּם,', 'Всем привет,'), { drop: true },
  row('היום נדבר אל הים.', 'הַיּוֹם נְדַבֵּר אֶל הַיָּם.', 'Сегодня поговорим о море.'), row('תודה רבה.', 'תּוֹדָה רַבָּה.', 'Большое спасибо.')];

async function setup(t, zip = asrZip()) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-word-sync-'));
  const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(':memory:', e => e ? reject(e) : resolve(d)); });
  await exec(db, 'PRAGMA foreign_keys=ON');
  for (const m of MIGRATIONS) await exec(db, fs.readFileSync(path.join(__dirname, '..', '..', 'migrations', m), 'utf8'));
  await exec(db, "INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
  t.after(async () => { await new Promise(r => db.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const clock = { now: Date.parse('2026-12-15T08:00:00Z') };
  const repo = createPublicationRepo({ db, dataDir: dir });
  const queue = createMediaQueue({ db, dataDir: dir, now: () => clock.now });
  const dailyPublisher = createDailyPublisher({ repo, queue, ownerActor: async () => ({ id: 'owner', role: 'owner' }), now: () => clock.now });
  const { job } = await queue.enqueue({ url: 'https://youtu.be/' + VIDEO, source: 'owner', actorId: 'owner' });
  const l = await queue.lease('k1');
  await queue.step(l.job_id, 'k1', { status: 'acquiring', meta: { title: 'Сюжет', duration_sec: 13, channel_title: 'Kan 11' } });
  await queue.acceptAsrZip(job.job_id, 'k1', zip);
  const ws = createWorkspace({ root: path.join(dir, 'work'), now: () => clock.now });
  const tools = createEditorTools({ ws, queue, dailyPublisher, now: () => clock.now, later: () => {} });
  const call = (name, args = {}) => tools.call(ACTOR, name, args);
  const { work_id } = await call('media_take_job', { job_id: job.job_id });
  return { repo, queue, job, call, work_id, db, dir, dailyPublisher };
}
const textOf = async (h, m) => { const x = await h.repo.getPublicWork(m.slug, m.workId); const s = typeof x.snapshot === 'string' ? JSON.parse(x.snapshot) : (x.snapshot || x.item.snapshot); return (typeof s === 'string' ? JSON.parse(s) : s).library.texts[0]; };

module.exports = { VIDEO, SEGS, ROWS, asrZip, setup, textOf };
