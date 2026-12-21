'use strict';
// Video queue routes (spec 2026-11-27 §5.1, §6; plan M1 Task 3): the owner orders and watches, the home PC's relay
// key leases and hands in the ASR ZIP, and neither key reaches the other's routes.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express');
const AdmZip = require('adm-zip');
const { openDb } = require('./helpers/newsDb.cjs');
const { createRelayAuth } = require('../news/newsRelayAuth');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { createMediaQueue } = require('../mediaqueue/mediaQueueRepo');
const { mountMediaQueueRoutes } = require('../mediaqueue/mediaQueueRoutes');
const { createChannels } = require('../mediaqueue/mediaChannelsRepo');

const OWNER_COOKIE = 'lp_session=owner-session', OWNER_CSRF = 'owner-csrf', READER_COOKIE = 'lp_session=reader-session';
const ID = 'dQw4w9WgXcQ';
const C14 = 'UCKEImtWikw9usC1pl_9m1nQ';
const V = n => 'c' + String(n).padStart(10, '0');
const FEED = '<feed xmlns="http://www.w3.org/2005/Atom"><author><name>C14</name></author>' + [1, 2, 3, 4, 5, 6, 7].map(n =>
  `<entry><yt:videoId>${V(n)}</yt:videoId><title>כותרת ${n}</title><link rel="alternate" href="https://www.youtube.com/watch?v=${V(n)}"/><published>2026-11-2${n % 7}T10:00:00+00:00</published></entry>`).join('') + '</feed>';

async function setup(t, readPlaylist) {
  const db = await openDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-media-routes-'));
  const now = () => Date.parse('2026-11-27T08:00:00Z');
  const queue = createMediaQueue({ db, dataDir, now }), relayAuth = createRelayAuth({ db, now }), editorAuth = createNewsEditorAuth({ db, now });
  const app = express(), audits = [];
  const resolveUser = async req => {
    const c = String(req.headers.cookie || '');
    if (c.includes(OWNER_COOKIE)) return { user: { id: 'owner', role: 'owner' }, session: { csrf: OWNER_CSRF } };
    if (c.includes(READER_COOKIE)) return { user: { id: 'reader', role: 'user' }, session: { csrf: 'r' } };
    return null;
  };
  // dot's publisher is a stand-in here (the real one is tested in mediaDailyPublisher.test.js).
  const published = [], withdrawn = [];
  const dailyPublisher = {
    publish: async (jobId, editorId, bytes) => { published.push({ jobId, editorId, bytes }); await queue.beginPublish(jobId, editorId, require('node:crypto').createHash('sha256').update(bytes).digest('hex')); return { job: await queue.markPublished(jobId, { slug: 'media-x', workId: 'work-y' }), material: { slug: 'media-x', workId: 'work-y', title: 'T' } }; },
    withdraw: async jobId => { withdrawn.push(jobId); return queue.withdraw(jobId); },
  };
  // A fake YouTube for the channels: C14's feed with three fresh videos.
  const fetchText = async url => url.includes('channel_id=' + C14) ? { status: 200, text: FEED } : { status: 404, text: '' };
  const channels = createChannels({ db, fetchText, now });
  mountMediaQueueRoutes(app, { queue, relayAuth, resolveUser, readPlaylist, audit: (...a) => audits.push(a), editorAuth, dailyPublisher, channels, translationReview: {
    get: async id => ({id,mode:'shadow'}), draft: async (id,editor,bytes) => ({id,editor,n:bytes.length}),
    inspectPublished: async id => ({id,origin:'published'}), submit: async (id,editor,body) => ({id,editor,body}),
  } });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(() => { fs.rmSync(dataDir, { recursive: true, force: true }); db.close(); r(); })));
  const base = 'http://127.0.0.1:' + server.address().port;
  const owner = { cookie: OWNER_COOKIE, 'x-lp-csrf': OWNER_CSRF, origin: base };
  const call = (method, url, { headers = {}, json, body, type } = {}) => fetch(base + url, { method,
    headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(type ? { 'content-type': type } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : body }).then(async r => {
    const buf = Buffer.from(await r.arrayBuffer());
    let parsed = null; try { parsed = JSON.parse(buf.toString('utf8')); } catch (_) {}
    return { status: r.status, body: parsed, raw: buf, headers: r.headers };
  });
  const { key } = await relayAuth.issue('home PC', 'owner');
  const { key: editorKey } = await editorAuth.createEditor('owner', 'dot');
  return { call, owner, base, key, editorKey, audits, queue, published, withdrawn, channels };
}
const bearer = k => ({ authorization: 'Bearer ' + k });

test('playlist preview is owner-only, order is durable, and only selected snapshot IDs can be enqueued', async t => {
  let reads = 0;
  const { call, owner, key, editorKey, queue, audits } = await setup(t, async id => {
    reads++;
    return { playlist_id: id, title: 'Demo', channel: 'Test', items: [1,2,3,4].map(n =>
      ({ video_id: V(n), title: 'Item ' + n, duration_sec: n * 45, reason: n === 3 ? 'unavailable' : null })) };
  });
  const url = 'https://www.youtube.com/playlist?list=PL01234567890';
  const preview = (headers, link = url) => call('POST', '/api/media-queue/playlists/preview', { headers, json: { url: link } });
  const send = (headers, token, ids) => call('POST', '/api/media-queue/playlists/enqueue', { headers, json: { token, video_ids: ids } });
  for (const h of [{}, bearer(key), bearer(editorKey), { ...owner, cookie: READER_COOKIE }, { ...owner, 'x-lp-csrf': '' }]) {
    assert.ok([401,403].includes((await preview(h)).status));
    assert.ok([401,403].includes((await send(h, '', [V(1)])).status));
  }
  for (const bad of ['https://evil.example/?list=PL1234567890',url + '&list=PL9999999999','file:///playlist?list=PL1234567890',url.replace('PL0','--0')])
    assert.equal((await preview(owner, bad)).status, 400);
  assert.equal(reads, 0);
  const p = await preview(owner);
  assert.equal(p.status, 200); assert.equal(p.body.slots, 100); assert.equal(p.body.items.length, 4);
  const { token } = p.body;
  assert.equal((await send(owner, 'expired', [V(1)])).status, 409);
  for (const ids of [[], [V(1),V(1)], [V(3)], [V(4),V(6)]]) assert.equal((await send(owner, token, ids)).status, 400);
  assert.equal((await queue.list()).length, 0);
  const add = await send(owner, token, [V(4),V(1)]);
  assert.equal(add.body.added, 2);
  assert.equal((await send(owner, token, [V(1)])).body.skipped, 1);
  assert.equal(audits.filter(x => x[0] === 'media_job_enqueued').length, 2);
  const after = await preview(owner);
  assert.equal(after.body.slots, 98); assert.equal(after.body.items[0].existing, true);
  assert.equal(after.body.limit, 100);
  assert.equal(after.body.items[0].job.status, 'queued');
  assert.equal(after.body.items[1].job, null);
  const first = await queue.lease('home');
  assert.deepEqual((await preview(owner)).body.items[0].job, {job_id:first.job_id,status:'acquiring'});
  assert.equal(first.video_id, V(1)); assert.equal(first.duration_sec, 45);
  assert.equal(first.title, 'Item 1'); assert.equal(first.source, 'owner');
  assert.equal((await queue.lease('home')).video_id, V(4));
  assert.equal(await queue.lease('home'), null);
});

test('playlist submission rechecks the limit without inserting part of a selection', async t => {
  const { queue } = await setup(t);
  const items = n => Array.from({length:n}, (_,i) => ({video_id: V(i), duration_sec: 30, title: 'demo'}));
  await queue.enqueuePlaylist('owner', items(99), 'demo');
  await assert.rejects(queue.enqueuePlaylist('owner', items(101).slice(99), 'demo'), { code:'MEDIA_QUEUE_FULL' });
  assert.equal((await queue.list()).length,99);
});
function asrZip() {
  const z = new AdmZip();
  z.addFile('manifest.json', Buffer.from(JSON.stringify({ completed: true })));
  z.addFile('raw/segments.json', Buffer.from('[]'));
  return z.toBuffer();
}

test('owner enqueues and lists', async t => {
  const { call, owner, audits } = await setup(t);
  const a = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: owner });
  assert.equal(a.status, 200); assert.equal(a.body.ok, true); assert.equal(a.body.existing, false); assert.equal(a.body.job.video_id, ID);
  assert.equal(a.headers.get('cache-control'), 'no-store');
  const b = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://www.youtube.com/watch?v=' + ID }, headers: owner });
  assert.equal(b.body.existing, true);
  const list = await call('GET', '/api/media-queue/jobs', { headers: owner });
  assert.equal(list.status, 200); assert.equal(list.body.jobs.length, 1);
  assert.ok(audits.some(x => x[0] === 'media_job_enqueued'));
  const bad = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://www.youtube.com/@kan11' }, headers: owner });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'MEDIA_URL_INVALID');
});

test('worker routes need a relay key', async t => {
  const { call, owner, editorKey } = await setup(t);
  for (const headers of [{}, bearer(editorKey), owner]) {
    assert.equal((await call('POST', '/api/media-queue/worker/lease', { json: {}, headers })).status, 401);
    assert.equal((await call('PUT', '/api/media-queue/worker/jobs/mj_0000000000000000/asr-zip', { body: asrZip(), type: 'application/zip', headers })).status, 401);
  }
});

test('owner routes refuse relay key, editor key and a reader', async t => {
  const { call, key, editorKey, base } = await setup(t);
  for (const headers of [bearer(key), bearer(editorKey), { cookie: READER_COOKIE, 'x-lp-csrf': 'r', origin: base }]) {
    const g = await call('GET', '/api/media-queue/jobs', { headers });
    assert.ok([401, 403].includes(g.status), 'GET ' + g.status);
    const p = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers });
    assert.ok([401, 403].includes(p.status), 'POST ' + p.status);
  }
});

test('owner POST needs CSRF and same origin', async t => {
  const { call, owner } = await setup(t);
  const noCsrf = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: { cookie: owner.cookie, origin: owner.origin } });
  assert.equal(noCsrf.status, 403); assert.equal(noCsrf.body.error, 'BAD_CSRF');
  const cross = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: { ...owner, origin: 'https://evil.example' } });
  assert.equal(cross.status, 403); assert.equal(cross.body.error, 'BAD_ORIGIN');
  const site = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: { ...owner, 'sec-fetch-site': 'cross-site' } });
  assert.equal(site.status, 403);
});

test('home PC leases, steps and hands in the ASR zip; owner downloads it', async t => {
  const { call, owner, key, audits } = await setup(t);
  const { body: { job } } = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: owner });
  const l = await call('POST', '/api/media-queue/worker/lease', { json: {}, headers: bearer(key) });
  assert.equal(l.status, 200); assert.equal(l.body.job.job_id, job.job_id);
  const s = await call('POST', '/api/media-queue/worker/jobs/' + job.job_id + '/step', { json: { status: 'asr', progress: 0.5, meta: { title: 'T' } }, headers: bearer(key) });
  assert.equal(s.status, 200); assert.equal(s.body.job.status, 'asr');
  const notReady = await call('GET', '/api/media-queue/jobs/' + job.job_id + '/asr-zip', { headers: owner });
  assert.equal(notReady.status, 409);
  const bytes = asrZip();
  const up = await call('PUT', '/api/media-queue/worker/jobs/' + job.job_id + '/asr-zip', { body: bytes, type: 'application/zip', headers: bearer(key) });
  assert.equal(up.status, 200); assert.equal(up.body.job.status, 'asr_ready');
  assert.ok(audits.some(x => x[0] === 'media_job_asr_ready'));
  const dl = await call('GET', '/api/media-queue/jobs/' + job.job_id + '/asr-zip', { headers: owner });
  assert.equal(dl.status, 200); assert.deepEqual(dl.raw, bytes);
  assert.match(dl.headers.get('content-disposition'), new RegExp('attachment; filename="' + ID + '_ASR\\.zip"'));
  assert.equal((await call('GET', '/api/media-queue/jobs/' + job.job_id + '/asr-zip', { headers: bearer(key) })).status, 401);
});

test('worker fail, owner retry and cancel', async t => {
  const { call, owner, key, audits } = await setup(t);
  const { body: { job } } = await call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: owner });
  await call('POST', '/api/media-queue/worker/lease', { json: {}, headers: bearer(key) });
  const f = await call('POST', '/api/media-queue/worker/jobs/' + job.job_id + '/fail', { json: { code: 'ACQUIRE_FAILED', detail: 'Video unavailable', retryable: false, countAttempt: true }, headers: bearer(key) });
  assert.equal(f.status, 200); assert.equal(f.body.job.status, 'failed_acquire');
  const r = await call('POST', '/api/media-queue/jobs/' + job.job_id + '/retry', { json: {}, headers: owner });
  assert.equal(r.status, 200); assert.equal(r.body.job.status, 'queued');
  const c = await call('POST', '/api/media-queue/jobs/' + job.job_id + '/cancel', { json: {}, headers: owner });
  assert.equal(c.body.job.status, 'cancelled');
  assert.ok(audits.some(x => x[0] === 'media_job_retry') && audits.some(x => x[0] === 'media_job_cancel'));
});

test('MediaQueueError maps to its status and code', async t => {
  const { call, owner, key } = await setup(t);
  const nf = await call('POST', '/api/media-queue/jobs/mj_0000000000000000/cancel', { json: {}, headers: owner });
  assert.equal(nf.status, 404); assert.equal(nf.body.error, 'MEDIA_JOB_NOT_FOUND');
  const nl = await call('POST', '/api/media-queue/worker/jobs/mj_0000000000000000/step', { json: { status: 'asr' }, headers: bearer(key) });
  assert.equal(nl.status, 404);
});

// ---- M2 Task 5: dot's routes, the owner's withdraw, the instruction ---------------------------------------
async function readyJob(h, zip = asrZip()) {
  const { body: { job } } = await h.call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: h.owner });
  await h.call('POST', '/api/media-queue/worker/lease', { json: {}, headers: bearer(h.key) });
  await h.call('PUT', '/api/media-queue/worker/jobs/' + job.job_id + '/asr-zip', { body: zip, type: 'application/zip', headers: bearer(h.key) });
  return job;
}
test('dot takes the next job and downloads the ASR zip', async t => {
  const h = await setup(t);
  const empty = await h.call('GET', '/api/media-queue/editor/jobs/next', { headers: bearer(h.editorKey) });
  assert.equal(empty.status, 200); assert.equal(empty.body.job, null); assert.match(empty.body.task.version, /^[a-f0-9]{12}$/);
  assert.equal(empty.body.task.url, '/api/media-queue/dot-task.md');
  // Compare the uploaded bytes: regenerated ZIP entries can have different timestamps.
  const zip = asrZip();
  const job = await readyJob(h, zip);
  const n = await h.call('GET', '/api/media-queue/editor/jobs/next', { headers: bearer(h.editorKey) });
  assert.equal(n.body.job.job_id, job.job_id); assert.equal(n.body.job.retry, false);
  assert.equal(n.body.job.asr_zip, '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip');
  assert.equal(n.body.job.archive, '/api/media-queue/editor/jobs/' + job.job_id + '/archive');
  const dl = await h.call('GET', n.body.job.asr_zip, { headers: bearer(h.editorKey) });
  assert.equal(dl.status, 200); assert.deepEqual(dl.raw, zip);
  assert.equal((await h.queue.get(job.job_id)).status, 'dot_taken');
  assert.ok(h.audits.some(a => a[0] === 'media_job_dot_taken'));
});
test('dot uploads an archive and the job is published', async t => {
  const h = await setup(t);
  const job = await readyJob(h);
  await h.call('GET', '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip', { headers: bearer(h.editorKey) });
  const up = await h.call('POST', '/api/media-queue/editor/jobs/' + job.job_id + '/archive', { body: Buffer.from('PK-archive'), type: 'application/zip', headers: bearer(h.editorKey) });
  assert.equal(up.status, 200); assert.equal(up.body.job.status, 'published'); assert.deepEqual(up.body.material, { slug: 'media-x', workId: 'work-y', title: 'T' });
  assert.equal(h.published.length, 1); assert.match(h.published[0].editorId, /^ned_/); assert.deepEqual(h.published[0].bytes, Buffer.from('PK-archive'));
  assert.ok(h.audits.some(a => a[0] === 'media_job_published'));
});
test('dot refuses a job with a reason', async t => {
  const h = await setup(t);
  const job = await readyJob(h);
  await h.call('GET', '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip', { headers: bearer(h.editorKey) });
  const f = await h.call('POST', '/api/media-queue/editor/jobs/' + job.job_id + '/fail', { json: { reason: 'музыка без речи' }, headers: bearer(h.editorKey) });
  assert.equal(f.status, 200); assert.equal(f.body.job.status, 'failed_publish'); assert.equal(f.body.job.error_detail, 'музыка без речи');
});
test('withdraw by the owner calls the publisher and marks the job', async t => {
  const h = await setup(t);
  const job = await readyJob(h);
  await h.call('GET', '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip', { headers: bearer(h.editorKey) });
  await h.call('POST', '/api/media-queue/editor/jobs/' + job.job_id + '/archive', { body: Buffer.from('PK'), type: 'application/zip', headers: bearer(h.editorKey) });
  const w = await h.call('POST', '/api/media-queue/jobs/' + job.job_id + '/withdraw', { json: {}, headers: h.owner });
  assert.equal(w.status, 200); assert.equal(w.body.job.status, 'withdrawn'); assert.deepEqual(h.withdrawn, [job.job_id]);
  assert.ok(h.audits.some(a => a[0] === 'media_job_withdrawn'));
});
test('relay key cannot reach editor routes; editor key cannot reach owner and worker routes', async t => {
  const h = await setup(t);
  const job = await readyJob(h);
  for (const [m, u] of [['GET', '/api/media-queue/editor/jobs/next'], ['GET', '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip']])
    assert.equal((await h.call(m, u, { headers: bearer(h.key) })).status, 401, u);
  assert.equal((await h.call('POST', '/api/media-queue/editor/jobs/' + job.job_id + '/archive', { body: Buffer.from('x'), type: 'application/zip', headers: bearer(h.key) })).status, 401);
  assert.equal((await h.call('POST', '/api/media-queue/jobs', { json: { url: 'https://youtu.be/' + ID }, headers: bearer(h.editorKey) })).status, 401);
  assert.equal((await h.call('POST', '/api/media-queue/jobs/' + job.job_id + '/withdraw', { json: {}, headers: bearer(h.editorKey) })).status, 401);
  assert.equal((await h.call('POST', '/api/media-queue/worker/lease', { json: {}, headers: bearer(h.editorKey) })).status, 401);
  // the owner may look at what dot would get, but cannot take it
  assert.equal((await h.call('GET', '/api/media-queue/editor/jobs/next', { headers: h.owner })).status, 200);
  assert.equal((await h.call('GET', '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip', { headers: h.owner })).status, 403);
});
test('dot-task.md is public, versioned, 304 on If-None-Match', async t => {
  const h = await setup(t);
  const r = await h.call('GET', '/api/media-queue/dot-task.md');
  assert.equal(r.status, 200); assert.match(r.headers.get('content-type'), /text\/markdown/);
  assert.match(r.raw.toString('utf8'), /Задание для dot: видео для Медиатеки/);
  const instruction = r.raw.toString('utf8');
  assert.match(instruction, /best available/);
  assert.match(instruction, /Не останавливай выпуск только из-за остаточных смысловых расхождений/);
  assert.match(instruction, /не подделывай proof/);
  const etag = r.headers.get('etag');
  assert.match(etag, /^"[a-f0-9]{12}"$/);
  assert.equal((await h.call('GET', '/api/media-queue/dot-task.md', { headers: { 'if-none-match': etag } })).status, 304);
});

test('an anonymous archive upload is refused before its body is read', async t => {
  const h = await setup(t);
  const http = require('node:http'), u = new URL(h.base);
  const status = await new Promise((resolve, reject) => {
    const req = http.request({ host: u.hostname, port: u.port, method: 'POST', path: '/api/media-queue/editor/jobs/mj_0000000000000000/archive',
      headers: { 'content-type': 'application/zip', 'content-length': String(600 * 1024 * 1024) } }, res => { resolve(res.statusCode); res.resume(); req.destroy(); });
    req.on('error', e => (e.code === 'ECONNRESET' || e.code === 'EPIPE') ? null : reject(e));
    req.write(Buffer.alloc(1024));
    setTimeout(() => { resolve('no answer: the server is reading the body'); req.destroy(); }, 3000);
  });
  assert.equal(status, 401);
});

// ---- M3 Task 3: channels, candidates and dot's picks over HTTP ------------------------------------------------------
test('owner adds, lists and removes a channel; candidates come with the quota', async t => {
  const { call, owner, audits } = await setup(t);
  const a = await call('POST', '/api/media-queue/channels', { json: { url: 'https://www.youtube.com/channel/' + C14 }, headers: owner });
  assert.equal(a.status, 200); assert.equal(a.body.channel.title, 'C14'); assert.equal(a.body.existing, false);
  assert.ok(audits.some(x => x[0] === 'media_channel_added'));
  const bad = await call('POST', '/api/media-queue/channels', { json: { url: 'https://youtu.be/' + ID }, headers: owner });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'MEDIA_CHANNEL_URL_INVALID');
  const list = await call('GET', '/api/media-queue/channels', { headers: owner });
  assert.equal(list.body.channels.length, 1);
  const c = await call('GET', '/api/media-queue/candidates', { headers: owner });
  assert.equal(c.status, 200); assert.ok(c.body.candidates.length >= 5); assert.equal(c.body.quota.limit, 5);
  const r = await call('POST', '/api/media-queue/channels/' + C14 + '/remove', { json: {}, headers: owner });
  assert.equal(r.status, 200);
  assert.equal((await call('GET', '/api/media-queue/channels', { headers: owner })).body.channels.length, 0);
  assert.equal((await call('POST', '/api/media-queue/channels/' + C14 + '/remove', { json: {}, headers: owner })).status, 404);
});

test('channel routes refuse the relay key, the editor key, a reader and a missing CSRF', async t => {
  const { call, owner, key, editorKey } = await setup(t);
  for (const headers of [{}, bearer(key), bearer(editorKey), { cookie: READER_COOKIE }]) {
    assert.ok([401, 403].includes((await call('GET', '/api/media-queue/channels', { headers })).status));
    assert.ok([401, 403].includes((await call('GET', '/api/media-queue/candidates', { headers })).status));
    assert.ok([401, 403].includes((await call('POST', '/api/media-queue/channels', { json: { url: C14 }, headers })).status));
  }
  const noCsrf = await call('POST', '/api/media-queue/channels', { json: { url: C14 }, headers: { cookie: owner.cookie, origin: owner.origin } });
  assert.equal(noCsrf.status, 403);
});

test('dot reads candidates, translates titles and picks within the quota', async t => {
  const { call, owner, editorKey, audits } = await setup(t);
  await call('POST', '/api/media-queue/channels', { json: { url: C14 }, headers: owner });
  const g = await call('GET', '/api/media-queue/editor/candidates', { headers: bearer(editorKey) });
  assert.equal(g.status, 200); assert.equal(g.body.quota.left, 5); assert.ok(g.body.task.version);
  const ids = g.body.candidates.map(c => c.video_id);
  const p = await call('POST', '/api/media-queue/editor/candidates', { headers: bearer(editorKey),
    json: { translations: [{ video_id: ids[0], title_ru: 'Заголовок 1' }], picks: ids.slice(0, 3) } });
  assert.equal(p.status, 200); assert.equal(p.body.translated, 1);
  assert.deepEqual(p.body.picks.map(x => x.ok), [true, true, true]);
  assert.equal(p.body.picks[0].job.source, 'dot'); assert.equal(p.body.quota.left, 2);
  assert.ok(audits.some(x => x[0] === 'media_dot_picked'));
  const more = await call('POST', '/api/media-queue/editor/candidates', { headers: bearer(editorKey), json: { picks: [ids[3], ids[4], ids[5]] } });
  assert.deepEqual(more.body.picks.map(x => x.ok ? 'ok' : x.error), ['ok', 'ok', 'MEDIA_DOT_DAILY_LIMIT']);
  const unknown = await call('POST', '/api/media-queue/editor/candidates', { headers: bearer(editorKey), json: { picks: [ID] } });
  assert.equal(unknown.body.picks[0].error, 'MEDIA_CANDIDATE_NOT_FOUND');
  const big = await call('POST', '/api/media-queue/editor/candidates', { headers: bearer(editorKey), json: { picks: ids.slice(0, 6) } });
  assert.equal(big.status, 400); assert.equal(big.body.error, 'MEDIA_INPUT_INVALID');
  const c = await call('GET', '/api/media-queue/candidates', { headers: owner });
  const first = c.body.candidates.find(x => x.video_id === ids[0]);
  assert.equal(first.title_ru, 'Заголовок 1'); assert.equal(first.job_source, 'dot');
});

test('dot candidate routes: the owner may look but not pick; the relay key and anonymous get 401', async t => {
  const { call, owner, key } = await setup(t);
  assert.equal((await call('GET', '/api/media-queue/editor/candidates', { headers: { cookie: owner.cookie } })).status, 200);
  const o = await call('POST', '/api/media-queue/editor/candidates', { headers: owner, json: { picks: [] } });
  assert.equal(o.status, 403); assert.equal(o.body.error, 'EDITOR_ONLY');
  for (const headers of [{}, bearer(key)]) {
    assert.equal((await call('GET', '/api/media-queue/editor/candidates', { headers })).status, 401);
    assert.equal((await call('POST', '/api/media-queue/editor/candidates', { headers, json: { picks: [] } })).status, 401);
  }
});

// ---- M4 Task 1 -----------------------------------------------------------------------------------------------------
test('the worker lease reports its yt-dlp version; the owner list shows the PC', async t => {
  const { call, owner, key } = await setup(t);
  assert.equal((await call('GET', '/api/media-queue/jobs', { headers: owner })).body.worker, null);
  await call('POST', '/api/media-queue/worker/lease', { headers: bearer(key), json: { ytdlp_version: '2026.11.23' } });
  const w = (await call('GET', '/api/media-queue/jobs', { headers: owner })).body.worker;
  assert.equal(w.ytdlp_version, '2026.11.23'); assert.ok(w.seen_at);
});

// 2026-11-29: the prod disk filled up and every «В очередь» answered MEDIA_QUEUE_INTERNAL, which the page showed as
// «Проверьте поля». A full disk or a locked database is the server's state, not the owner's input: it gets its own code.
test('a full disk or a busy database is named, not hidden behind MEDIA_QUEUE_INTERNAL', async t => {
  const sqliteError = code => Object.assign(new Error(code + ': database or disk is full'), { code });
  let next = null;
  const queue = { enqueue: async () => { throw next; }, list: async () => [], workerStatus: async () => null };
  const app = express();
  const resolveUser = async () => ({ user: { id: 'owner', role: 'owner' }, session: { csrf: OWNER_CSRF } });
  const warned = [], warn = console.warn; console.warn = (...a) => warned.push(a);
  t.after(() => { console.warn = warn; });
  mountMediaQueueRoutes(app, { queue, relayAuth: { resolve: async () => null }, resolveUser });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(r)));
  const base = 'http://127.0.0.1:' + server.address().port;
  const post = () => fetch(base + '/api/media-queue/jobs', { method: 'POST', headers: { 'content-type': 'application/json', 'x-lp-csrf': OWNER_CSRF, origin: base },
    body: JSON.stringify({ url: 'https://youtu.be/' + ID }) }).then(async r => ({ status: r.status, body: await r.json(), retry: r.headers.get('retry-after') }));
  for (const [code, expected] of [['SQLITE_FULL', 'MEDIA_STORAGE_FULL'], ['SQLITE_IOERR', 'MEDIA_STORAGE_FULL'], ['SQLITE_BUSY', 'MEDIA_STORAGE_BUSY'], ['SQLITE_LOCKED', 'MEDIA_STORAGE_BUSY']]) {
    next = sqliteError(code);
    const r = await post();
    assert.equal(r.status, 503, code); assert.equal(r.body.error, expected, code); assert.ok(Number(r.retry) > 0, code);
  }
  next = new Error('boom');
  const other = await post();
  assert.equal(other.status, 500); assert.equal(other.body.error, 'MEDIA_QUEUE_INTERNAL');
  assert.equal(warned.length, 5, 'every server-side failure is still logged');
});

test('editor preview flows to owner list without making a job or consuming quota', async t => {
  const { call, owner, editorKey, audits } = await setup(t);
  await call('POST', '/api/media-queue/channels', { json: { url: C14 }, headers: owner });
  const first = (await call('GET', '/api/media-queue/editor/candidates', { headers: bearer(editorKey) })).body.candidates[0];
  const preview = { video_id: first.video_id, source_title: first.title, source_description: first.description, no_description: true };
  const posted = await call('POST', '/api/media-queue/editor/candidates', { headers: bearer(editorKey), json: { translations: [{ video_id: first.video_id, title_ru: 'Русский заголовок' }], previews: [preview], picks: [] } });
  assert.equal(posted.status, 200);
  assert.deepEqual(posted.body.previews, [{ video_id: first.video_id, ok: true, state: 'unavailable' }]);
  assert.equal(posted.body.quota.used, 0);
  assert.deepEqual(posted.body.picks, []);
  assert.ok(!audits.some(x => x[0] === 'media_dot_picked'));
  const row = (await call('GET', '/api/media-queue/candidates', { headers: owner })).body.candidates.find(x => x.video_id === first.video_id);
  assert.equal(row.title_ru, 'Русский заголовок');
  assert.equal(row.preview_state, 'unavailable');
  assert.equal(row.job_status, null);
  assert.equal((await call('POST', '/api/media-queue/editor/candidates', { headers: owner, json: { previews: [preview] } })).status, 403);
});

test('shadow review HTTP routes are isolated from guests, relay and owner write access', async t=>{
  const h=await setup(t), id='mj_1234567890123456';
  const editor='/api/media-queue/editor/jobs/'+id+'/translation-review';
  const owner='/api/media-queue/jobs/'+id+'/translation-review';
  assert.equal((await h.call('GET',owner)).status,401);
  assert.equal((await h.call('GET',owner,{headers:{cookie:READER_COOKIE}})).status,403);
  assert.equal((await h.call('GET',owner,{headers:h.owner})).body.review.mode,'shadow');
  assert.equal((await h.call('GET',editor,{headers:bearer(h.key)})).status,401);
  assert.equal((await h.call('GET',editor,{headers:bearer(h.editorKey)})).status,200);
  assert.equal((await h.call('PUT',editor+'/draft',{headers:h.owner,type:'application/zip',body:Buffer.from('x')})).status,403);
  assert.equal((await h.call('PUT',editor+'/draft',{headers:bearer(h.editorKey),type:'application/zip',body:Buffer.from('x')})).body.review.n,1);
  assert.equal((await h.call('POST',editor+'/verdict',{headers:bearer(h.editorKey),json:{evidence:'asr'}})).body.review.body.evidence,'asr');
  assert.equal((await h.call('POST',editor+'/published',{headers:bearer(h.editorKey)})).body.review.origin,'published');
  assert.equal(h.published.length,0);
});

test('ASR repair HTTP is opt-in, owner CSRF scoped, and relay-only for staging', async t=>{
 const {call,owner,key,editorKey,queue}=await setup(t);
 const {job}=await queue.enqueue({url:'https://youtu.be/'+ID,source:'owner',actorId:'owner'});
 const id=job.job_id,rid='repair-http-example-1',url='/api/media-queue/jobs/'+id+'/asr-repairs';
 const body={request_id:rid,expected_asr_sha256:'a'.repeat(64),reason:'Missing speech'};
 for(const who of [{},bearer(key),bearer(editorKey)]) assert.equal((await call('POST',url,{headers:who,json:body})).status,401);
 assert.equal((await call('POST',url,{headers:{...owner,'x-lp-csrf':'wrong'},json:body})).body.error,'BAD_CSRF');
 assert.equal((await call('POST',url,{headers:{...owner,origin:'https://example.org'},json:body})).body.error,'BAD_ORIGIN');
 assert.equal((await call('POST',url,{headers:owner,json:body})).body.error,'MEDIA_ASR_REPAIR_NOT_FOUND');
 const worker='/api/media-queue/worker/jobs/'+id+'/asr-repairs/'+rid;
 for(const who of [{},owner,bearer(editorKey)]) {
   assert.equal((await call('POST',worker+'/claim',{headers:who})).status,401);
   assert.equal((await call('PUT',worker+'/candidate',{headers:who,body:Buffer.from('no'),type:'application/zip'})).status,401);
 }
 assert.equal((await call('POST',worker+'/claim',{headers:bearer(key)})).body.error,'MEDIA_ASR_REPAIR_NOT_FOUND');
 assert.equal((await queue.get(id)).status,'queued');
});
