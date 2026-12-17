'use strict';
// dot-editor corrections over HTTP (spec 2026-12-01-dot-corrections §6.1–§6.2): dot's key applies a batch (also as
// dot's audit file v1) and rolls back; the owner rolls back with a session; dot's key reaches no owner route.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express');
const { openDb } = require('./helpers/newsDb.cjs');
const { createRelayAuth } = require('../news/newsRelayAuth');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { createMediaQueue } = require('../mediaqueue/mediaQueueRepo');
const { mountMediaQueueRoutes } = require('../mediaqueue/mediaQueueRoutes');
const { createMediaCorrections, normalize, PROPOSAL_V1 } = require('../mediaqueue/mediaCorrections');
const H = require('./helpers/publicationHarness.cjs');

const OWNER_COOKIE = 'lp_session=owner-session', OWNER_CSRF = 'owner-csrf';

async function setup(t) {
  const h = await H.setup(t);
  const a = await H.publishArchive(h, 'A', 'a');
  const qdb = await openDb();
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-corr-routes-'));
  const queue = createMediaQueue({ db: qdb, dataDir }), relayAuth = createRelayAuth({ db: qdb }), editorAuth = createNewsEditorAuth({ db: qdb });
  const resolveUser = async req => String(req.headers.cookie || '').includes(OWNER_COOKIE) ? { user: { id: 'owner', role: 'owner' }, session: { csrf: OWNER_CSRF } } : null;
  const corrections = createMediaCorrections({ repo: h.repo, ownerActor: async () => h.owner });
  const app = express(), audits = [];
  mountMediaQueueRoutes(app, { queue, relayAuth, resolveUser, audit: (...x) => audits.push(x), editorAuth,
    dailyPublisher: { publish: async () => { throw new Error('unused'); }, withdraw: async () => { throw new Error('unused'); } }, corrections });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(() => { fs.rmSync(dataDir, { recursive: true, force: true }); qdb.close(); r(); })));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (method, url, { headers = {}, json } = {}) => fetch(base + url, { method, headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  const { key } = await editorAuth.createEditor('owner', 'dot');
  return { h, a, call, base, key, audits, owner: { cookie: OWNER_COOKIE, 'x-lp-csrf': OWNER_CSRF, origin: base } };
}
const bearer = k => ({ authorization: 'Bearer ' + k });
const proposal = a => ({ format: PROPOSAL_V1, scope: '28–30 ноября', status: 'review_proposals_only_not_deployed',
  targets: [{ public_work_id: a.item.ref.workId, slug: a.item.ref.slug, title: 'A', expected_snapshot_sha256: a.item.ref.snapshotHash,
    changes: [{ order_index: 0, caption_segment_id: 'caption:0', start_ms: 0, end_ms: 1000, expected_current_ru: 'привет A', replacement_ru: 'Привет, A', defect: 'тест' }] }] });

test('dot key applies its audit file as is; journal readable; dot rolls back', async t => {
  const s = await setup(t);
  assert.equal((await s.call('POST', '/api/media-queue/editor/corrections', { json: proposal(s.a) })).status, 401);
  const r = await s.call('POST', '/api/media-queue/editor/corrections', { headers: bearer(s.key), json: proposal(s.a) });
  assert.equal(r.status, 200); assert.equal(r.body.applied, 1);
  const again = await s.call('POST', '/api/media-queue/editor/corrections', { headers: bearer(s.key), json: proposal(s.a) });
  assert.equal(again.body.batch_id, r.body.batch_id, 'the same file twice is one batch');
  const w = await s.h.repo.getPublicWork(s.a.item.ref.slug, s.a.item.ref.workId);
  assert.equal(w.item.snapshot.library.texts[0].rows[0].russian, 'Привет, A');
  const list = await s.call('GET', '/api/media-queue/editor/corrections', { headers: bearer(s.key) });
  assert.equal(list.body.batches[0].label, '28–30 ноября');
  assert.equal(list.body.batches[0].corrections[0].before_text, 'привет A');
  const back = await s.call('POST', '/api/media-queue/editor/corrections/rollback', { headers: bearer(s.key), json: { batchId: r.body.batch_id } });
  assert.equal(back.status, 200); assert.equal(back.body.applied, 1);
  assert.ok(s.audits.some(a => a[0] === 'media_corrections_applied') && s.audits.some(a => a[0] === 'media_corrections_rolled_back'));
});

test('owner rolls back with a session; dot key refused on the owner route; bad input is a 400', async t => {
  const s = await setup(t);
  const r = await s.call('POST', '/api/media-queue/editor/corrections', { headers: bearer(s.key), json: proposal(s.a) });
  const one = r.body.targets[0].results[0].correction_id;
  assert.equal((await s.call('POST', '/api/media-queue/corrections/rollback', { headers: bearer(s.key), json: { correctionId: one } })).status, 401);
  assert.equal((await s.call('POST', '/api/media-queue/corrections/rollback', { headers: { cookie: OWNER_COOKIE }, json: { correctionId: one } })).status, 403);
  const ok = await s.call('POST', '/api/media-queue/corrections/rollback', { headers: s.owner, json: { correctionId: one } });
  assert.equal(ok.status, 200); assert.equal(ok.body.applied, 1);
  const owners = await s.call('GET', '/api/media-queue/editor/corrections', { headers: { cookie: OWNER_COOKIE } });
  assert.equal(owners.status, 200); assert.equal(owners.body.batches.length, 2);
  const first = await s.call('GET', '/api/media-queue/editor/corrections?limit=1', { headers: { cookie: OWNER_COOKIE } });
  const second = await s.call('GET', '/api/media-queue/editor/corrections?limit=1&before=' + encodeURIComponent(first.body.batches[0].batch_id), { headers: { cookie: OWNER_COOKIE } });
  assert.equal(second.body.batches.length, 1);
  assert.notEqual(second.body.batches[0].batch_id, first.body.batches[0].batch_id);
  const end = await s.call('GET', '/api/media-queue/editor/corrections?before=' + encodeURIComponent(second.body.batches[0].batch_id), { headers: { cookie: OWNER_COOKIE } });
  assert.deepEqual(end.body.batches, []);

  assert.equal((await s.call('POST', '/api/media-queue/editor/corrections', { headers: bearer(s.key), json: { batch: {}, targets: [] } })).status, 400);
  assert.equal((await s.call('POST', '/api/media-queue/editor/corrections/rollback', { headers: bearer(s.key), json: { batchId: 'pcb_nope' } })).status, 404);
});

test('normalize maps the audit file fields', () => {
  const n = normalize({ format: PROPOSAL_V1, scope: 'S', targets: [{ slug: 's', public_work_id: 'w', expected_snapshot_sha256: 'h',
    changes: [{ order_index: 3, expected_current_ru: 'a', replacement_ru: 'b', defect: 'd', start_ms: 7 }] }] });
  assert.deepEqual(n, { batch: { label: 'S', reason: PROPOSAL_V1, source: 'dot' }, targets: [{ slug: 's', workId: 'w', expectedSnapshotHash: 'h',
    changes: [{ order_index: 3, field: 'russian', expected: 'a', replacement: 'b', defect: 'd', start_ms: 7 }] }] });
});
