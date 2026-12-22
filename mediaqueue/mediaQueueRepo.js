'use strict';
// The Mediatheque video queue (docs/superpowers/specs/2026-11-27-mediatheque-video-pipeline-design.md §5.1, stage M1).
// One job per YouTube video. The owner's home PC leases a job with its relay key, downloads the audio, runs ASR
// and hands in the ASR ZIP; the server never downloads from YouTube and never stores audio or video.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const { audioEvidence, windowsCover } = require('./asrAudioOnlyEvidence');
const { dbGet, dbAll, dbRun } = require('../db/newsRepo');

class MediaQueueError extends Error {
  constructor(code, status = 400, detail = null) { super(code); this.code = code; this.status = status; this.detail = detail; }
}
const fail = (code, status, detail) => { throw new MediaQueueError(code, status, detail); };

const LEASE_MS = 30 * 60 * 1000;
const MAX_ATTEMPTS = 3;
const OWNER_OPEN_LIMIT = 100;
const OWNER_PRIORITY = 100;
// dot's own picks from the channels (stage M3, owner decision 2026-11-27): up to 5 per Israel day, each up to 2 hours,
// after the owner's orders.
const DOT_PRIORITY = 10;
const DOT_DAILY = 5;
const DOT_MAX_DURATION_SEC = 2 * 3600;
const SOURCES = ['owner', 'dot'];
const israelDay = ms => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(ms));
const ASR_ZIP_MAX = 50 * 1024 * 1024;
// A small deflated ZIP can unpack to gigabytes: sizes are checked from the headers before anything is unpacked.
const ASR_ZIP_UNPACKED_MAX = 500 * 1024 * 1024;
const ASR_ZIP_MANIFEST_MAX = 1024 * 1024;
const ASR_ZIP_ENTRIES_MAX = 2000;
const OPEN = ['queued', 'acquiring', 'asr'];
// A video that is open, has its ASR, is with dot or is published is not queued a second time.
const DEDUPE = [...OPEN, 'asr_ready', 'dot_taken', 'needs_review', 'publishing', 'published', 'owner_deleted'];
const DOT_LEASE_MS = 4 * 3600 * 1000;
// A publish that has not finished in 30 minutes died with the process: dot may take the job again.
const STALE_PUBLISH_MS = 30 * 60 * 1000;
// The owner may cancel until dot has taken the job.
const CANCELLABLE = [...OPEN, 'asr_ready'];
const FAILED_OF = { queued: 'failed_acquire', acquiring: 'failed_acquire', asr: 'failed_asr' };
const AUDIO_EXT = /\.(wav|mp3|m4a|aac|opus|ogg|webm|flac|mp4|pcm)$/i;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const JOB_ID = /^mj_[a-f0-9]{16}$/;

// → { video_id, url } | null. Only single videos of youtube.com/watch and youtu.be; a playlist's list= is ignored.
function parseYoutubeUrl(s) {
  let u;
  try { u = new URL(String(s || '').trim()); } catch (_) { return null; }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  const host = u.hostname.toLowerCase();
  let id = null;
  if (['www.youtube.com', 'youtube.com', 'm.youtube.com'].includes(host)) { if (u.pathname === '/watch') id = u.searchParams.get('v'); }
  else if (host === 'youtu.be') id = u.pathname.slice(1);
  if (!id || !VIDEO_ID.test(id)) return null;
  return { video_id: id, url: 'https://www.youtube.com/watch?v=' + id };
}

const clip = (s, n) => s == null ? null : String(s).slice(0, n);
function publicJob(row) {
  if (!row) return null;
  const { lease_key_id, dot_editor_id, dot_lease_generation, mentor_json, ...job } = row;
  if (mentor_json) job.mentor = JSON.parse(mentor_json);
  // The PC learns the length only from yt-dlp: it is told the limit with the job.
  return { ...job, max_duration_sec: job.source === 'dot' ? DOT_MAX_DURATION_SEC : null };
}

function inspectAsrZip(bytes, { maxUnpacked = ASR_ZIP_UNPACKED_MAX } = {}) {
  if (!Buffer.isBuffer(bytes) || !bytes.length) fail('MEDIA_ASR_ZIP_INVALID', 400, 'empty');
  if (bytes.length > ASR_ZIP_MAX) fail('MEDIA_ASR_ZIP_INVALID', 400, 'too_large');
  let entries;
  try { entries = new AdmZip(bytes).getEntries(); } catch (_) { fail('MEDIA_ASR_ZIP_INVALID', 400, 'not_zip'); }
  if (entries.length > ASR_ZIP_ENTRIES_MAX) fail('MEDIA_ASR_ZIP_INVALID', 400, 'too_many_entries');
  let total = 0;
  for (const e of entries) total += Number(e.header && e.header.size) || 0;
  if (total > maxUnpacked) fail('MEDIA_ASR_ZIP_INVALID', 400, 'too_large_unpacked');
  let manifest = null;
  for (const e of entries) {
    const name = e.entryName;
    if (!name || name.startsWith('/') || name.includes('\\') || /^[A-Za-z]:/.test(name) || name.split('/').includes('..')) fail('MEDIA_ASR_ZIP_INVALID', 400, 'bad_path');
    if (AUDIO_EXT.test(name)) fail('MEDIA_ASR_ZIP_INVALID', 400, 'audio_inside');
    if (name === 'manifest.json' && Number(e.header && e.header.size) > ASR_ZIP_MANIFEST_MAX) fail('MEDIA_ASR_ZIP_INVALID', 400, 'manifest_too_large');
    if (name === 'manifest.json') { try { manifest = JSON.parse(e.getData().toString('utf8')); } catch (_) { fail('MEDIA_ASR_ZIP_INVALID', 400, 'manifest_unreadable'); } }
  }
  if (!manifest) fail('MEDIA_ASR_ZIP_INVALID', 400, 'no_manifest');
  if (manifest.completed !== true) fail('MEDIA_ASR_ZIP_INVALID', 400, 'not_completed');
  return manifest;
}

// Safe rolling activation. A date is set only after the host worker and server are upgraded.
function inspectPreflightMembers(bytes, manifest, proof, job) {
  try {
    const zip = new AdmZip(bytes), present = new Set();
    const allowed = new Set(['manifest.json', 'raw/segments.json', 'raw/segments.jsonl', 'raw/windows.jsonl',
      'transcript.txt', 'transcript.srt', 'transcript.vtt', 'review.json', 'qc.json', 'README.txt', 'report.txt', 'run.log']);
    for (const e of zip.getEntries()) {
      if (!allowed.has(e.entryName) || present.has(e.entryName) || e.isDirectory) return false;
      present.add(e.entryName);
      if (e.entryName === 'manifest.json') continue;
      const record = manifest.files?.[e.entryName];
      if (record?.bytes !== e.header.size || crypto.createHash('sha256').update(e.getData()).digest('hex') !== record.sha256) return false;
    }
    const required = ['raw/segments.json', 'raw/segments.jsonl', 'raw/windows.jsonl', 'transcript.srt', 'review.json', 'qc.json'];
    if (required.some(name => !present.has(name)) || zip.getEntry('review.json').header.size > 16 * 1024 * 1024) return false;
    const report = JSON.parse(zip.readAsText('review.json')).preflight_v1;
    const decoded = JSON.parse(zip.readAsText('raw/segments.json'));
    const rows = Array.isArray(decoded) ? decoded : decoded.segments;
    let signal;
    if (proof.mode === 'audio_only') {
      const evidence = audioEvidence(report, job.video_id);
      signal = evidence && proof.captions === undefined && proof.captions_sha256 === undefined &&
        Object.entries(evidence).every(([k, value]) => proof[k] === value) &&
        windowsCover(zip.readFile('raw/windows.jsonl'), manifest.pcm.duration_seconds, evidence.windows_sha256) &&
        Array.isArray(rows) && rows.every((row, i) => row && Number.isFinite(row.start) &&
          (i === 0 || rows[i - 1].end <= row.start + 0.001) &&
          Array.isArray(row.words) && row.words.every((word, j) => word && typeof word.word === 'string' && word.word.trim() &&
            Number.isFinite(word.start) && Number.isFinite(word.end) && word.start >= row.start - 0.001 &&
            word.start < word.end && word.end <= row.end + 0.001 &&
            (j === 0 || row.words[j - 1].end <= word.start + 0.001)));
    } else {
      signal = proof.mode === undefined && report?.mode === undefined &&
        proof.captions === 'iw-orig' && typeof proof.captions_sha256 === 'string' && /^[a-f0-9]{64}$/.test(proof.captions_sha256) &&
        report?.caption_language === 'iw-orig' && report.caption_sha256 === proof.captions_sha256 && report.caption_url === job.url;
    }
    return signal && report?.schema_version === 1 && report.status === 'ready' &&
      report.source_audio_sha256 === proof.audio_sha256 &&
      report.human_audio_verified === false && Array.isArray(report.unresolved_issue_indices) &&
      report.unresolved_issue_indices.length === 0 && Array.isArray(rows) &&
      rows.length > 0 && rows.length <= 30000 && Number.isFinite(manifest.pcm?.duration_seconds) &&
      manifest.pcm.duration_seconds > 0 && manifest.pcm.duration_seconds <= 43200 &&
      rows.length === manifest.segments && rows.length === report.canonical_rows &&
      rows.every(row => row && typeof row.text === 'string' && row.text.trim() &&
        Number.isFinite(row.start) && Number.isFinite(row.end) && row.start >= 0 &&
        Math.round(row.start * 1000) < Math.round(row.end * 1000) &&
        row.end <= manifest.pcm.duration_seconds + 0.15);
  } catch { return false; }
}


function verifyPreflightArchive(bytes, job, preflight, manifest=inspectAsrZip(bytes), sha=crypto.createHash('sha256').update(bytes).digest('hex')) {
  if(manifest.targeted_v1) fail('MEDIA_ASR_PREFLIGHT_INVALID',422);
  if (typeof preflight !== 'string' || preflight.length > 1024 || !/^[A-Za-z0-9_-]+$/.test(preflight))
    fail('MEDIA_ASR_PREFLIGHT_REQUIRED',409);
  let proof;
  try { proof = JSON.parse(Buffer.from(preflight, 'base64url').toString('utf8')); }
  catch { fail('MEDIA_ASR_PREFLIGHT_INVALID', 422); }
  const sha256 = s => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
  if (!proof || proof.version !== 1 || proof.status !== 'ready' || proof.unresolved !== 0 ||
      proof.video_id !== job.video_id || proof.zip_sha256 !== sha ||
      !sha256(proof.audio_sha256) || proof.audio_sha256 !== manifest.audio?.sha256 ||
      manifest.pcm?.belongs_to_audio_sha256 !== proof.audio_sha256 ||
      manifest.processing_profile !== 'windowed-review' ||
      manifest.effective_transcribe_options?.language !== 'he' ||
      !new RegExp('^' + job.video_id + '_ASR(?:_[0-9]+)?\\.zip$').test(manifest.archive_name || '') ||
      !inspectPreflightMembers(bytes, manifest, proof, job)) fail('MEDIA_ASR_PREFLIGHT_INVALID', 422);
  return proof;
}

function createMediaQueue({ db, dataDir, now = () => Date.now(), preflightRequiredFrom = process.env.MEDIA_QUEUE_PREFLIGHT_REQUIRED_FROM || null, targetedEnabled = process.env.MEDIA_TARGETED_ASR_REPAIR_ENABLED === '1', modelReviewEnabled=process.env.MEDIA_EDITORIAL_MODEL_REVIEW_ENABLED==='1' } = {}) {
  if (preflightRequiredFrom != null &&
      (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(preflightRequiredFrom) ||
       !Number.isFinite(Date.parse(preflightRequiredFrom)) ||
       new Date(preflightRequiredFrom).toISOString() !== preflightRequiredFrom)) {
    throw new Error('MEDIA_QUEUE_PREFLIGHT_REQUIRED_FROM must be an exact UTC ISO instant');
  }
  const requiresPreflight = r => preflightRequiredFrom != null && r.created_at >= preflightRequiredFrom;
  const iso = (ms = now()) => new Date(ms).toISOString();
  const asrDir = path.join(dataDir, 'media-queue', 'asr');
  const row = jobId => dbGet(db, 'SELECT * FROM media_jobs WHERE job_id=?', [String(jobId)]);
  async function mustRow(jobId) {
    if (!JOB_ID.test(String(jobId || ''))) fail('MEDIA_JOB_NOT_FOUND', 404);
    const r = await row(jobId); if (!r) fail('MEDIA_JOB_NOT_FOUND', 404); return r;
  }
  const get = async jobId => publicJob(await row(jobId));
  const repair = require('./asrRepair').createAsrRepair({db,asrDir,now,ErrorClass:MediaQueueError,verifyPreflightArchive,targetedEnabled,modelReviewEnabled});
  const generationOf = r => String(r.dot_lease_generation || '');
  const liveLease = (r,t=iso()) => !!r.dot_lease_until && r.dot_lease_until > t;
  const staleEditor = r => fail(r.asr_repair_count > 0 ? 'MEDIA_ASR_REPAIR_EDITOR_STALE' : 'MEDIA_MENTOR_EDITOR_STALE',409);
  const boundMentor = r => !!r.mentor_json && !!r.dot_lease_generation;
  const rejectDeleted = r => { if (r.status==='owner_deleted') fail('MEDIA_JOB_OWNER_DELETED',409); };
  const assertDotSource = (r, input) => {
    rejectDeleted(r);
    // A prior binding must never become valid again on a released legacy-shaped row.
    const required = r.asr_repair_count > 0 || boundMentor(r) || (!!r.mentor_json && input != null);
    if (required && (!input?.generation || input.generation !== r.dot_lease_generation ||
        !r.asr_zip_sha256 || input.asrSha !== r.asr_zip_sha256)) staleEditor(r);
  };
  async function requireDotSource(jobId, editorId, input) {
    const r=await mustRow(jobId);
    assertDotSource(r,input);
    if((r.asr_repair_count > 0 || r.mentor_json) && r.dot_editor_id!==String(editorId)) fail('MEDIA_JOB_NOT_TAKEN',409);
    if(r.mentor_json && r.status==='dot_taken' && !liveLease(r)) staleEditor(r);
    return publicJob(r);
  }
  const inList = list => list.map(() => '?').join(',');

  // Enqueues run one at a time: the duplicate check, the limits and the insert never interleave (two picks at the quota edge).
  let chain = Promise.resolve();
  const exclusive = fn => { const r = chain.then(fn, fn); chain = r.catch(() => {}); return r; };
  const quotaUsed = day => dbGet(db, "SELECT COUNT(*) n FROM media_jobs WHERE source='dot' AND pick_day=? AND COALESCE(error_code,'')<>'MEDIA_TOO_LONG'", [day]).then(r => r.n);
  async function dotQuota() {
    const day = israelDay(now()), used = await quotaUsed(day);
    return { limit: DOT_DAILY, used, left: Math.max(0, DOT_DAILY - used), day, max_duration_sec: DOT_MAX_DURATION_SEC };
  }
  const enqueue = (opts = {}) => exclusive(() => enqueueNow(opts));
  async function enqueueNow({ url, source = 'owner', actorId = null } = {}) {
    if (!SOURCES.includes(source)) fail('MEDIA_INPUT_INVALID', 400, 'source');
    const parsed = parseYoutubeUrl(url);
    if (!parsed) fail('MEDIA_URL_INVALID', 400);
    const existing = await dbGet(db, `SELECT * FROM media_jobs WHERE video_id=? AND status IN (${inList(DEDUPE)}) ORDER BY created_at DESC LIMIT 1`, [parsed.video_id, ...DEDUPE]);
    if (existing) return { job: publicJob(existing), existing: true };
    const day = israelDay(now());
    if (source === 'owner') {
      const open = await dbGet(db, `SELECT COUNT(*) n FROM media_jobs WHERE source='owner' AND status IN (${inList(OPEN)})`, OPEN);
      if (open.n >= OWNER_OPEN_LIMIT) fail('MEDIA_QUEUE_FULL', 409, { limit: OWNER_OPEN_LIMIT });
    } else if (await quotaUsed(day) >= DOT_DAILY) fail('MEDIA_DOT_DAILY_LIMIT', 409, { limit: DOT_DAILY, day });
    // A video from a channel starts with the title and channel its feed gave.
    const cand = await dbGet(db, `SELECT c.title, c.channel_id, ch.title AS channel_title FROM media_candidates c
      LEFT JOIN media_channels ch ON ch.channel_id=c.channel_id WHERE c.video_id=?`, [parsed.video_id]).catch(() => null);
    const jobId = 'mj_' + crypto.randomBytes(8).toString('hex'), t = iso();
    await dbRun(db, `INSERT INTO media_jobs(job_id,video_id,url,source,priority,status,attempts,created_by,created_at,updated_at,pick_day,channel_id,title,channel_title)
      VALUES(?,?,?,?,?,'queued',0,?,?,?,?,?,?,?)`, [jobId, parsed.video_id, parsed.url, source, source === 'owner' ? OWNER_PRIORITY : DOT_PRIORITY,
      actorId == null ? null : String(actorId), t, t, source === 'dot' ? day : null, cand && cand.channel_id || null, cand && cand.title || null, cand && cand.channel_title || null]);
    return { job: await get(jobId), existing: false };
  }

  async function playlistCapacity(items) {
    const ids = JSON.stringify(items.map(item => item.video_id));
    const rows = await dbAll(db, `SELECT video_id, job_id, status FROM media_jobs
      WHERE video_id IN (SELECT value FROM json_each(?))
      ORDER BY status IN (${inList(DEDUPE)}) DESC, created_at DESC, rowid DESC`, [ids, ...DEDUPE]);
    const states = new Map(), existing = new Set();
    for (const row of rows) {
      if (!states.has(row.video_id)) states.set(row.video_id, { job_id: row.job_id, status: row.status });
      if (DEDUPE.includes(row.status)) existing.add(row.video_id);
    }
    const open = await dbGet(db, `SELECT COUNT(*) n FROM media_jobs WHERE source='owner' AND status IN (${inList(OPEN)})`, OPEN);
    return { existing, states, slots: Math.max(0, OWNER_OPEN_LIMIT - open.n) };
  }

  // Recheck capacity under the same lock as single-video orders. One insert, in playlist order.
  const enqueuePlaylist = (actorId, items, channel) => exclusive(async () => {
    const { existing, slots } = await playlistCapacity(items);
    const jobs = items.filter(x => !existing.has(x.video_id)).map(x => ({
      job_id: 'mj_' + crypto.randomBytes(8).toString('hex'), video_id: x.video_id,
      title: clip(x.title, 500), duration_sec: x.duration_sec
    }));
    if (jobs.length > slots) fail('MEDIA_QUEUE_FULL', 409, { limit: OWNER_OPEN_LIMIT, slots });
    const t = iso();
    if (jobs.length) await dbRun(db, `INSERT INTO media_jobs
      (job_id,video_id,url,source,priority,status,attempts,created_by,created_at,updated_at,title,channel_title,duration_sec)
      SELECT json_extract(value,'$.job_id'), json_extract(value,'$.video_id'),
        'https://www.youtube.com/watch?v=' || json_extract(value,'$.video_id'), 'owner', ?, 'queued', 0, ?, ?, ?,
        json_extract(value,'$.title'), ?, json_extract(value,'$.duration_sec')
      FROM json_each(?) ORDER BY key`, [OWNER_PRIORITY, String(actorId), t, t, clip(channel, 200), JSON.stringify(jobs)]);
    return { jobs, skipped: items.length - jobs.length };
  });

  // Reading the list also returns abandoned leases to the queue, so a job never shows «on the PC» forever.
  const list = async ({ limit = 200, includeActive = false } = {}) => {
    await reclaimExpired();
    const count = Math.max(1, Math.min(500, Number(limit) || 200));
    // The calendar's current work must not disappear behind newer completed jobs.
    const window = includeActive ? `WHERE j.status NOT IN ('published','cancelled','withdrawn','owner_deleted') OR j.job_id IN
      (SELECT job_id FROM media_jobs WHERE status IN ('published','cancelled','withdrawn','owner_deleted') ORDER BY created_at DESC, rowid DESC LIMIT ?)` : '';
    return (await dbAll(db, `SELECT j.*, c.title_ru FROM media_jobs j LEFT JOIN media_candidates c ON c.video_id=j.video_id
      ${window} ORDER BY j.created_at DESC, j.rowid DESC ${includeActive ? '' : 'LIMIT ?'}`, [count])).map(publicJob);
  };

  // A lease whose time ran out (the PC went off mid-job) goes back to the queue and counts as an attempt.
  async function reclaimExpired() {
    const t = iso();
    await dbRun(db, `UPDATE media_jobs SET
        attempts=attempts+1,
        status=CASE WHEN attempts+1>=? THEN (CASE status WHEN 'asr' THEN 'failed_asr' ELSE 'failed_acquire' END) ELSE 'queued' END,
        error_code='LEASE_EXPIRED', error_detail=NULL, lease_key_id=NULL, lease_until=NULL, progress=NULL, step_detail=NULL, updated_at=?
      WHERE status IN ('acquiring','asr') AND lease_until IS NOT NULL AND lease_until<?`, [MAX_ATTEMPTS, t, t]);
  }

  // Every lease, with work or without, is the PC saying «I am on»: the owner sees when it last came (stage M4).
  async function markSeen(keyId, ytdlpVersion) {
    const v = typeof ytdlpVersion === 'string' && ytdlpVersion.trim() ? ytdlpVersion.trim().slice(0, 40) : null;
    await dbRun(db, `INSERT INTO media_worker_seen(key_id,seen_at,ytdlp_version) VALUES(?,?,?)
      ON CONFLICT(key_id) DO UPDATE SET seen_at=excluded.seen_at, ytdlp_version=excluded.ytdlp_version`, [String(keyId), iso(), v]);
  }
  const workerStatus = async () => (await dbGet(db, 'SELECT seen_at, ytdlp_version FROM media_worker_seen ORDER BY seen_at DESC LIMIT 1')) || null;

  async function lease(keyId, { ytdlpVersion = null, preflightVersion = null } = {}) {
    await markSeen(keyId, ytdlpVersion);
    await reclaimExpired();
    // A conditional update hands each job to one key even if two leases race.
    for (let i = 0; i < 5; i++) {
      const limited = preflightVersion !== 1 && preflightRequiredFrom != null;
      const next = await dbGet(db, "SELECT job_id FROM media_jobs WHERE status='queued'" +
        (limited ? ' AND created_at<?' : '') + ' ORDER BY priority DESC, created_at, rowid LIMIT 1',
        limited ? [preflightRequiredFrom] : []);
      if (!next) return null;
      const t = iso();
      const r = await dbRun(db, `UPDATE media_jobs SET status='acquiring', lease_key_id=?, lease_until=?, progress=NULL, step_detail=NULL, error_code=NULL, error_detail=NULL, updated_at=?
        WHERE job_id=? AND status='queued'`, [String(keyId), iso(now() + LEASE_MS), t, next.job_id]);
      if (r.changes === 1) return get(next.job_id);
    }
    return null;
  }

  async function leased(jobId, keyId, expectedLeaseUntil = null) {
    const r = await mustRow(jobId);
    if (!OPEN.includes(r.status) || r.status === 'queued' || r.lease_key_id !== String(keyId) ||
        !r.lease_until || r.lease_until < iso() || (requiresPreflight(r) && expectedLeaseUntil == null) ||
        (expectedLeaseUntil != null && r.lease_until !== expectedLeaseUntil)) fail('MEDIA_JOB_NOT_LEASED', 409);
    return r;
  }

  async function step(jobId, keyId, { status, progress = null, detail = null, meta = null, expected_lease_until = null } = {}) {
    if (!['acquiring', 'asr'].includes(status)) fail('MEDIA_INPUT_INVALID', 400, 'status');
    if (progress != null && !(Number.isFinite(Number(progress)) && progress >= 0 && progress <= 1)) fail('MEDIA_INPUT_INVALID', 400, 'progress');
    const r = await leased(jobId, keyId, expected_lease_until);
    const m = meta && typeof meta === 'object' ? meta : {};
    const dur = Number.isFinite(Number(m.duration_sec)) && Number(m.duration_sec) >= 0 ? Math.round(Number(m.duration_sec)) : null;
    const t = now(), stamp = iso(t);
    const guarded = [r.job_id, r.status, r.lease_key_id, r.lease_until, stamp];
    let u;
    if (r.source === 'dot' && dur != null && dur > DOT_MAX_DURATION_SEC) {
      // Keep the metadata, but close the pick atomically before its media is downloaded.
      u = await dbRun(db, `UPDATE media_jobs SET status='failed_acquire', error_code='MEDIA_TOO_LONG', error_detail=?,
          title=COALESCE(?,title), duration_sec=?, channel_title=COALESCE(?,channel_title), lease_key_id=NULL, lease_until=NULL,
          progress=NULL, step_detail=NULL, updated_at=?
          WHERE job_id=? AND status=? AND lease_key_id=? AND lease_until=? AND lease_until>=?`,
        [String(dur), clip(m.title, 500), dur, clip(m.channel_title, 200), stamp, ...guarded]);
    } else {
      const nextLease = iso(Math.max(t + LEASE_MS, Date.parse(r.lease_until) + 1));
      u = await dbRun(db, `UPDATE media_jobs SET status=?, progress=?, step_detail=?, title=COALESCE(?,title), duration_sec=COALESCE(?,duration_sec),
          channel_title=COALESCE(?,channel_title), lease_until=?, updated_at=?
          WHERE job_id=? AND status=? AND lease_key_id=? AND lease_until=? AND lease_until>=?`,
        [status, progress == null ? null : Number(progress), clip(detail, 300), clip(m.title, 500), dur, clip(m.channel_title, 200),
          nextLease, stamp, ...guarded]);
    }
    if (!u.changes) fail('MEDIA_JOB_NOT_LEASED', 409);
    return get(r.job_id);
  }

  async function failJob(jobId, keyId, { code, detail = null, retryable = false, countAttempt = true, expected_lease_until = null } = {}) {
    if (!/^[A-Z][A-Z0-9_]{1,40}$/.test(String(code || ''))) fail('MEDIA_INPUT_INVALID', 400, 'code');
    const r = await leased(jobId, keyId, expected_lease_until);
    const attempts = r.attempts + (countAttempt ? 1 : 0);
    const final = !retryable || attempts >= MAX_ATTEMPTS;
    const status = final ? (/^UPLOAD/.test(code) ? 'failed_upload' : FAILED_OF[r.status]) : 'queued';
    const stamp = iso();
    const u = await dbRun(db, `UPDATE media_jobs SET status=?, attempts=?, error_code=?, error_detail=?, lease_key_id=NULL, lease_until=NULL,
        progress=NULL, step_detail=NULL, updated_at=?
        WHERE job_id=? AND status=? AND lease_key_id=? AND lease_until=? AND lease_until>=?`,
    [status, attempts, String(code), clip(detail, 300), stamp, r.job_id, r.status, r.lease_key_id, r.lease_until, stamp]);
    if (!u.changes) fail('MEDIA_JOB_NOT_LEASED', 409);
    return get(r.job_id);
  }

  async function acceptAsrZip(jobId, keyId, bytes, expectedLeaseUntil = null, preflight = null) {
    const r = await leased(jobId, keyId, expectedLeaseUntil);
    const manifest = inspectAsrZip(bytes);
    if(manifest.targeted_v1) fail('MEDIA_ASR_TARGETED_OWNER_ONLY',422);
    const sha = crypto.createHash('sha256').update(bytes).digest('hex');
    if(requiresPreflight(r)){
      if(expectedLeaseUntil==null) fail('MEDIA_ASR_PREFLIGHT_REQUIRED',409);
      verifyPreflightArchive(bytes,r,preflight,manifest,sha);
    }
    await fs.promises.mkdir(asrDir, { recursive: true });
    await fs.promises.writeFile(path.join(asrDir, sha + '.zip'), bytes, { flag: 'wx' }).catch(e => { if (e.code !== 'EEXIST') throw e; });
    // The owner's cancellation (or a new lease) may occur while ZIP bytes are being written.
    // Never resurrect that job or publish a result under a different lease snapshot.
    const stamp = iso();
    const u = await dbRun(db, `UPDATE media_jobs SET status='asr_ready', asr_zip_sha256=?, asr_zip_bytes=?, lease_key_id=NULL, lease_until=NULL,
        progress=NULL, step_detail=NULL, error_code=NULL, error_detail=NULL, updated_at=?
      WHERE job_id=? AND status=? AND lease_key_id=? AND lease_until=? AND lease_until>=?
        AND COALESCE(asr_zip_sha256,'')=?`,
    [sha, bytes.length, stamp, r.job_id, r.status, r.lease_key_id, r.lease_until, stamp, r.asr_zip_sha256 || '']);
    if (!u.changes) fail('MEDIA_JOB_NOT_LEASED', 409);
    return get(r.job_id);
  }

  async function asrZipPath(jobId, expectedSha = null) {
    const r = await mustRow(jobId);
    rejectDeleted(r);
    // The ZIP stays downloadable after dot took the job (and for the owner later).
    if (!r.asr_zip_sha256 || (expectedSha && r.asr_zip_sha256!==expectedSha)) fail('MEDIA_JOB_STATE', 409);
    return path.join(asrDir, r.asr_zip_sha256 + '.zip');
  }

  async function retry(jobId) {
    const r = await mustRow(jobId);
    rejectDeleted(r);
    if (!/^failed_/.test(r.status)) fail('MEDIA_JOB_STATE', 409);
    const dup = await dbGet(db, `SELECT job_id FROM media_jobs WHERE video_id=? AND job_id<>? AND status IN (${inList(DEDUPE)})`, [r.video_id, r.job_id, ...DEDUPE]);
    if (dup) fail('MEDIA_JOB_STATE', 409, { existing: dup.job_id });
    // A job that failed at dot's step already has its ASR: it goes back to dot, not to the PC.
    const back = r.status === 'failed_publish' && r.asr_zip_sha256 ? 'asr_ready' : 'queued';
    // The owner retrying dot's pick that was too long wants it anyway: it becomes the owner's order, without the limit.
    const own = r.error_code === 'MEDIA_TOO_LONG';
    const u=await dbRun(db, `UPDATE media_jobs SET status=?, attempts=0, error_code=NULL, error_detail=NULL, dot_editor_id=NULL, dot_lease_until=NULL,dot_lease_generation=NULL,
        source=CASE WHEN ? THEN 'owner' ELSE source END, priority=CASE WHEN ? THEN ? ELSE priority END, updated_at=?
        WHERE job_id=? AND status=? AND COALESCE(asr_zip_sha256,'')=? AND asr_repair_count=?`,
      [back,own?1:0,own?1:0,OWNER_PRIORITY,iso(),r.job_id,r.status,r.asr_zip_sha256||'',r.asr_repair_count]);
    if(!u.changes) fail('MEDIA_JOB_STATE',409);
    return get(r.job_id);
  }

  async function cancel(jobId) {
    const r = await mustRow(jobId);
    if (!CANCELLABLE.includes(r.status)) fail('MEDIA_JOB_STATE', 409);
    const updated = await dbRun(db, `UPDATE media_jobs SET status='cancelled', lease_key_id=NULL, lease_until=NULL, progress=NULL, updated_at=?
      WHERE job_id=? AND status=? AND lease_key_id IS ? AND lease_until IS ?
        AND asr_zip_sha256 IS ? AND dot_editor_id IS ? AND dot_lease_until IS ?
        AND asr_repair_count=? AND dot_lease_generation IS ?`,
      [iso(), r.job_id, r.status, r.lease_key_id, r.lease_until,
        r.asr_zip_sha256,r.dot_editor_id,r.dot_lease_until,r.asr_repair_count,r.dot_lease_generation]);
    if (updated.changes !== 1) fail('MEDIA_JOB_STATE', 409);
    return get(r.job_id);
  }

  // ---- dot (spec §5.4): take a job with ASR ready, upload the learning archive, the server publishes ----
  // → the oldest ready job (owner orders first), else a job whose dot lease ran out (retry: true).
  async function nextForDot(editorId) {
    const t = iso(), target = 'editor:' + String(editorId || '');
    const scope = "(mentor_json IS NULL OR json_extract(mentor_json,'$.assignee') IN ('editor:*',?))";
    const ready = await dbGet(db, "SELECT * FROM media_jobs WHERE status='asr_ready' AND NOT EXISTS(SELECT 1 FROM media_asr_repairs r WHERE r.job_id=media_jobs.job_id AND r.mode='targeted_v1' AND r.status IN ('requested','staged')) AND "+scope+" ORDER BY priority DESC, created_at, rowid LIMIT 1",[target]);
    if (ready) return { ...publicJob(ready), retry: false };
    const stale = await dbGet(db, `SELECT * FROM media_jobs WHERE ((status='dot_taken' AND dot_lease_until<=?) OR (status='publishing' AND asr_repair_count=0
      AND (mentor_json IS NULL OR dot_lease_generation IS NULL) AND updated_at<?))
      AND ${scope} ORDER BY priority DESC, created_at, rowid LIMIT 1`, [t, iso(now() - STALE_PUBLISH_MS),target]);
    return stale ? { ...publicJob(stale), retry: true } : null;
  }
  // Owner handoff CAS uses MAX(task.updated_at, job.updated_at). Advance that
  // revision inside each write, independently of the wall clock used for leases.
  const nextStamp = (...stamps) => `MAX(?,COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',
    MAX(${stamps.map(s=>`COALESCE(${s},'')`).join(',')}),'+0.001 seconds'),''))`;
  const jobStamp = `CASE WHEN mentor_json IS NULL THEN ? ELSE ${nextStamp('media_jobs.updated_at',
    "(SELECT t.updated_at FROM mentor_tasks t WHERE t.task_id=json_extract(media_jobs.mentor_json,'$.task_id') AND t.job_id=media_jobs.job_id)")} END`;
  const taskStamp = nextStamp('mentor_tasks.updated_at',
    '(SELECT j.updated_at FROM media_jobs j WHERE j.job_id=mentor_tasks.job_id)');
  async function takeForDot(jobId, editorId, source=null) {
    const r = await mustRow(jobId), t = iso(), ed = String(editorId);
    rejectDeleted(r);
    if(r.mentor_json && source!=null) {
      assertDotSource(r,source);
      if(r.dot_editor_id!==ed||r.status!=='dot_taken'||!liveLease(r,t)) staleEditor(r);
    }
    if (r.mentor_json && !['editor:*','editor:'+ed].includes(JSON.parse(r.mentor_json).assignee)) fail('MEDIA_JOB_NOT_TAKEN',403);
    const ok = r.status === 'asr_ready' || (r.status === 'dot_taken' && (r.dot_editor_id === ed || !r.dot_lease_until || r.dot_lease_until <= t))
      || (r.asr_repair_count===0 && !boundMentor(r) && r.status === 'publishing' && r.updated_at < iso(now() - STALE_PUBLISH_MS));
    if (!ok) fail('MEDIA_JOB_NOT_TAKEN', 409);
    const preserveGeneration = !!r.mentor_json && r.asr_repair_count===0 && r.status==='dot_taken'
      && r.dot_editor_id===ed && liveLease(r,t) && !!r.dot_lease_generation;
    const generation = preserveGeneration ? r.dot_lease_generation :
      (r.asr_repair_count>0 || r.mentor_json) ? crypto.randomBytes(24).toString('hex') : null;
    const u = await dbRun(db, `UPDATE media_jobs SET status='dot_taken', dot_editor_id=?, dot_lease_until=?, dot_lease_generation=?, updated_at=${jobStamp}
      WHERE job_id=? AND status=? AND COALESCE(dot_editor_id,'')=? AND COALESCE(dot_lease_until,'')=?
        AND COALESCE(asr_zip_sha256,'')=? AND COALESCE(dot_lease_generation,'')=? AND mentor_json IS ?
        AND NOT EXISTS(SELECT 1 FROM media_asr_repairs r WHERE r.job_id=media_jobs.job_id AND r.mode='targeted_v1' AND r.status IN ('requested','staged'))`,
      [ed, iso(now() + DOT_LEASE_MS), generation, t, t, r.job_id, r.status, r.dot_editor_id || '', r.dot_lease_until || '',r.asr_zip_sha256 || '',generationOf(r),r.mentor_json]);
    if (u.changes !== 1) fail('MEDIA_JOB_NOT_TAKEN', 409);
    if(!generation) return get(r.job_id);
    const taken=await mustRow(r.job_id);
    if(taken.status!=='dot_taken'||taken.dot_editor_id!==ed||taken.dot_lease_generation!==generation||
      taken.asr_zip_sha256!==r.asr_zip_sha256||taken.mentor_json!==r.mentor_json) staleEditor(r);
    return {...publicJob(taken),editor_asr_binding:{asrSha:taken.asr_zip_sha256,generation}};
  }
  // → { job, uploadNo, repeat }. The same archive sent again (dot did not see the answer) is a repeat, not a second material.
  async function renewForDot(jobId,editorId,source=null) {
    const r=await mustRow(jobId);
    if(r.asr_repair_count===0 && !r.mentor_json) return takeForDot(jobId,editorId);
    assertDotSource(r,source);
    const t=iso();
    const x=await dbRun(db, `UPDATE media_jobs SET dot_lease_until=?,updated_at=${jobStamp}
      WHERE job_id=? AND status='dot_taken' AND dot_editor_id=? AND asr_zip_sha256 IS ?
        AND dot_lease_generation IS ? AND mentor_json IS ? AND dot_lease_until>?`,
      [iso(now()+DOT_LEASE_MS),t,t,jobId,String(editorId),r.asr_zip_sha256,r.dot_lease_generation,r.mentor_json,t]);
    if(!x.changes) staleEditor(r);
    return get(jobId);
  }
  async function beginPublish(jobId, editorId, archiveSha, input = null) {
    const r = await mustRow(jobId), ed = String(editorId), sha = String(archiveSha || '');
    if (!/^[a-f0-9]{64}$/.test(sha)) fail('MEDIA_INPUT_INVALID', 400, 'archive_sha256');
    assertDotSource(r,input);
    if (r.mentor_json && r.status==='dot_taken' && !liveLease(r)) staleEditor(r);
    if ((r.status === 'publishing' || r.status === 'published') && r.archive_sha256 === sha && r.dot_editor_id === ed)
      return { job: publicJob(r), uploadNo: r.upload_count, repeat: true };
    if (r.status === 'publishing' || r.status === 'published') fail('MEDIA_JOB_STATE', 409);
    if (r.status !== 'dot_taken' || r.dot_editor_id !== ed || (r.asr_repair_count>0 && (!r.dot_lease_until || r.dot_lease_until<=iso()))) fail('MEDIA_JOB_NOT_TAKEN', 409);
    const t=iso(), u = await dbRun(db, `UPDATE media_jobs SET status='publishing', upload_count=upload_count+1, archive_sha256=?, error_code=NULL, error_detail=NULL, updated_at=${jobStamp}
      WHERE job_id=? AND status='dot_taken' AND dot_editor_id=? AND COALESCE(asr_zip_sha256,'')=?
        AND COALESCE(dot_lease_generation,'')=? AND mentor_json IS ?
        AND ((asr_repair_count=0 AND mentor_json IS NULL) OR dot_lease_until>?)`,
      [sha,t,t,r.job_id,ed,r.asr_zip_sha256||'',generationOf(r),r.mentor_json,t]);
    if (u.changes !== 1) fail('MEDIA_JOB_NOT_TAKEN', 409);
    const job = await get(r.job_id);
    return { job, uploadNo: job.upload_count, repeat: false };
  }
  async function publishFailed(jobId, code, detail = null, input = null, preservePublishing = false) {
    const r = await mustRow(jobId); assertDotSource(r,input);
    const t=iso();
    const u=await dbRun(db, `UPDATE media_jobs SET status=CASE WHEN asr_repair_count>0 OR ?=1 THEN 'publishing' ELSE 'dot_taken' END, error_code=?, error_detail=?, updated_at=${jobStamp} WHERE job_id=? AND status='publishing'
      AND COALESCE(asr_zip_sha256,'')=? AND COALESCE(dot_lease_generation,'')=? AND mentor_json IS ? AND dot_editor_id IS ?`,
      [preservePublishing===true?1:0,clip(code, 60), clip(detail, 300), t, t, r.job_id,r.asr_zip_sha256||'',generationOf(r),r.mentor_json,r.dot_editor_id]);
    if(r.mentor_json && !u.changes) staleEditor(r);
    return get(r.job_id);
  }
  async function markPublished(jobId, { slug, workId }, transactionDb = db, input = null) {
    if (transactionDb !== db) throw new Error('Media queue finalization must use the publication transaction connection');
    const r = await mustRow(jobId), t = iso();
    assertDotSource(r,input);
    // The same result recorded twice (a resend raced the first answer) is not an error.
    if (r.status === 'published' && r.published_slug === String(slug) && r.published_work_id === String(workId)) return publicJob(r);
    if (r.status !== 'publishing') fail('MEDIA_JOB_STATE', 409);
    const u=await dbRun(db, `UPDATE media_jobs SET status='published', published_slug=?, published_work_id=?, published_at=?, error_code=NULL, error_detail=NULL, updated_at=${jobStamp}
      WHERE job_id=? AND status='publishing' AND COALESCE(asr_zip_sha256,'')=? AND COALESCE(dot_lease_generation,'')=?
      AND mentor_json IS ? AND dot_editor_id IS ?`,
      [String(slug), String(workId), t, t, t, r.job_id,r.asr_zip_sha256||'',generationOf(r),r.mentor_json,r.dot_editor_id]);
    if(!u.changes) {
      if(r.mentor_json) staleEditor(r);
      fail('MEDIA_ASR_REPAIR_EDITOR_STALE',409);
    }
    if(r.asr_repair_count>0 && r.mentor_json) {
      const tid=JSON.parse(r.mentor_json).task_id;
      await dbRun(transactionDb,`UPDATE mentor_tasks SET review_zip=NULL,asr_review_token=NULL,asr_approved_generation=NULL
        WHERE task_id=? AND job_id=? AND review_sha=? AND asr_approved_generation=?`,
        [tid,r.job_id,r.archive_sha256,generationOf(r)]);
    }
    return get(r.job_id);
  }
  async function dotFail(jobId, editorId, { reason = null, source = null } = {}) {
    const r = await mustRow(jobId); assertDotSource(r,source);
    if (r.status !== 'dot_taken' || r.dot_editor_id !== String(editorId)) fail('MEDIA_JOB_NOT_TAKEN', 409);
    const t=iso();
    const u = await dbRun(db, `UPDATE media_jobs SET status='failed_publish', error_code='DOT_REFUSED', error_detail=?, dot_lease_until=NULL, dot_lease_generation=NULL, updated_at=${jobStamp}
      WHERE job_id=? AND status='dot_taken' AND dot_editor_id=? AND COALESCE(asr_zip_sha256,'')=? AND COALESCE(dot_lease_generation,'')=?
      AND mentor_json IS ? AND (mentor_json IS NULL OR dot_lease_until>?)`,
      [clip(reason, 300), t, t, r.job_id,String(editorId),r.asr_zip_sha256||'',generationOf(r),r.mentor_json,t]);
    if(!u.changes) {
      if(r.mentor_json) staleEditor(r);
      fail('MEDIA_JOB_NOT_TAKEN',409);
    }
    return get(r.job_id);
  }
  const checkpointLive = `j.job_id=? AND j.status='dot_taken' AND j.dot_editor_id=?
    AND j.asr_zip_sha256=? AND j.dot_lease_generation=? AND j.mentor_json IS ? AND j.dot_lease_until>?`;
  const checkpointLimit = 8 * 1024 * 1024;
  const checkpointParams = (r,editorId,t) => [r.job_id,String(editorId),r.asr_zip_sha256,r.dot_lease_generation,r.mentor_json,t];
  async function checkpointTask(jobId,editorId,source) {
    const r=await mustRow(jobId);
    if(!r.mentor_json) return null;
    assertDotSource(r,source);
    if(!r.dot_lease_generation || !r.asr_zip_sha256) staleEditor(r);
    const tid=JSON.parse(r.mentor_json).task_id;
    const task=await dbGet(db,`SELECT t.rows_json FROM mentor_tasks t JOIN media_jobs j ON j.job_id=t.job_id
      WHERE t.task_id=? AND t.audience='public' AND ${checkpointLive}`,[tid,...checkpointParams(r,editorId,iso())]);
    if(!task) staleEditor(r);
    return {r,tid,encoded:task.rows_json};
  }
  const checkpointRevision = encoded => crypto.createHash('sha256').update(encoded).digest('hex');
  const checkpointValue = t => {
    if(!t?.encoded || Buffer.byteLength(t.encoded)>checkpointLimit) return null;
    try {
      const value=JSON.parse(t.encoded);
      return value?.source_sha===t.r.asr_zip_sha256 && value.rows && typeof value.rows==='object' ?
        {...value,revision:checkpointRevision(t.encoded)} : null;
    } catch(_) { return null; }
  };
  async function readMentorCheckpoint(jobId,editorId,source) {
    return checkpointValue(await checkpointTask(jobId,editorId,source));
  }
  async function saveMentorCheckpoint(jobId,editorId,source,payload={}) {
    const t=await checkpointTask(jobId,editorId,source);
    if(!t) return null;
    const {rows,quality,expectedRevision}=payload||{};
    if(!rows || typeof rows!=='object' || Object.keys(rows).length>30000 ||
      !quality || typeof quality!=='object' || Array.isArray(quality) ||
      (expectedRevision!==undefined&&expectedRevision!==null&&
        (typeof expectedRevision!=='string'||!/^[a-f0-9]{64}$/.test(expectedRevision))))
      fail('MEDIA_MENTOR_CHECKPOINT_INVALID',400);
    if(expectedRevision!==undefined && expectedRevision!==(checkpointValue(t)?.revision??null))
      fail('MEDIA_MENTOR_CHECKPOINT_CONFLICT',409);
    let encoded;
    try { encoded=JSON.stringify({source_sha:t.r.asr_zip_sha256,rows,quality}); }
    catch(_) { fail('MEDIA_MENTOR_CHECKPOINT_INVALID',400); }
    if(Buffer.byteLength(encoded)>checkpointLimit) fail('MEDIA_MENTOR_CHECKPOINT_TOO_LARGE',413);
    const stamp=iso();
    const u=await dbRun(db,`UPDATE mentor_tasks SET rows_json=?,updated_at=${taskStamp}
      WHERE task_id=? AND job_id=? AND audience='public' AND rows_json IS ?
      AND EXISTS(SELECT 1 FROM media_jobs j WHERE ${checkpointLive})`,
      [encoded,stamp,t.tid,jobId,t.encoded,...checkpointParams(t.r,editorId,stamp)]);
    if(u.changes!==1) staleEditor(t.r);
    return {...JSON.parse(encoded),revision:checkpointRevision(encoded)};
  }
  async function withdraw(jobId) {
    const r = await mustRow(jobId), t = iso();
    rejectDeleted(r);
    if (r.status !== 'published') fail('MEDIA_JOB_STATE', 409);
    const changed=await dbRun(db, "UPDATE media_jobs SET status='withdrawn', withdrawn_at=?, updated_at=? WHERE job_id=? AND status='published'",
      [t, t, r.job_id]);
    if (changed.changes!==1) fail('MEDIA_JOB_STATE',409);
    return get(r.job_id);
  }
  // dot's publications older than the cut and still shown: they leave «Видео дня» (spec §5.5, 30 days).
  const retireCandidates = beforeIso => dbAll(db, `SELECT job_id, published_slug, published_work_id FROM media_jobs
    WHERE status='published' AND published_at<? ORDER BY published_at`, [String(beforeIso)]);

  return { repair, requireDotSource, enqueue, mentorExclusive: exclusive, playlistCapacity, enqueuePlaylist, dotQuota, workerStatus, list, get, lease, step, fail: failJob, acceptAsrZip, asrZipPath, retry, cancel,
    nextForDot, takeForDot, renewForDot, beginPublish, publishFailed, markPublished, dotFail, readMentorCheckpoint, saveMentorCheckpoint, withdraw, retireCandidates };
}

module.exports = { parseYoutubeUrl, createMediaQueue, MediaQueueError, inspectAsrZip, verifyPreflightArchive, LIMITS: { DOT_DAILY, DOT_MAX_DURATION_SEC, LEASE_MS, MAX_ATTEMPTS, OWNER_OPEN_LIMIT, ASR_ZIP_MAX, ASR_ZIP_UNPACKED_MAX, ASR_ZIP_MANIFEST_MAX, ASR_ZIP_ENTRIES_MAX } };
