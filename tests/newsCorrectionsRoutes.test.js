'use strict';
// dot-editor corrections of News over HTTP (wave 2): dot's key applies, lists and rolls back; the owner rolls back
// with a session and CSRF; the public article carries the lineage; the Mediatheque journal tab hands News rollbacks on.
const test = require('node:test'), assert = require('node:assert/strict');
const express = require('express');
const { createNewsRepo } = require('../db/newsRepo');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { mountNewsRoutes } = require('../news/newsRoutes');
const { createMediaCorrections } = require('../mediaqueue/mediaCorrections');
const { openDb } = require('./helpers/newsDb.cjs');
const { fixtureArticle, fixturePack } = require('./helpers/newsFixture.cjs');

const NOW = Date.parse('2026-11-12T08:00:00+02:00');
const OWNER_COOKIE = 'lp_session=owner-session', OWNER_CSRF = 'owner-csrf';

async function setup(t) {
  const db = await openDb(['086_news_offloads.sql', '105_publication_corrections.sql', '106_news_overview_corrected.sql']);
  const repo = createNewsRepo({ db, now: () => NOW }), auth = createNewsEditorAuth({ db, now: () => NOW });
  const ingest = await repo.ingestPack({ id: 'owner', kind: 'owner' }, fixturePack([fixtureArticle()]));
  const app = express(), audits = [];
  const resolveUser = async req => String(req.headers.cookie || '').includes(OWNER_COOKIE) ? { user: { id: 'owner', role: 'owner' }, session: { csrf: OWNER_CSRF } } : null;
  mountNewsRoutes(app, { repo, editorAuth: auth, resolveUser, audit: (...a) => audits.push(a) });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(() => db.close(r))));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (method, url, { headers = {}, json } = {}) => fetch(base + url, { method, headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  const { key } = await auth.createEditor('owner', 'dot');
  return { repo, call, key, audits, workId: ingest.items[0].article_id + '.b1' };
}
const bearer = k => ({ authorization: 'Bearer ' + k });
const batch = workId => ({ batch: { label: 'Аудит Новостей' }, targets: [{ work_id: workId, changes: [{ order_index: 1, expected: 'Это был только первый этап.', replacement: 'Это был лишь первый этап.' }] }] });

test('dot key applies, lists and rolls back; the public article shows the text and its lineage', async t => {
  const s = await setup(t);
  assert.equal((await s.call('POST', '/api/news/editor/corrections', { json: batch(s.workId) })).status, 401);
  const r = await s.call('POST', '/api/news/editor/corrections', { headers: bearer(s.key), json: batch(s.workId) });
  assert.equal(r.status, 200); assert.equal(r.body.applied, 1); assert.equal(r.body.source, 'dot');
  const again = await s.call('POST', '/api/news/editor/corrections', { headers: bearer(s.key), json: batch(s.workId) });
  assert.equal(again.body.batch_id, r.body.batch_id);
  const pub = await s.call('GET', '/api/public-corpora/news-ynet/works/' + s.workId);
  assert.equal(pub.body.item.snapshot.library.texts[0].rows[1].russian, 'Это был лишь первый этап.');
  assert.equal(pub.body.continuity.predecessors.length, 1);
  const list = await s.call('GET', '/api/news/editor/corrections', { headers: bearer(s.key) });
  assert.equal(list.body.batches[0].corrections[0].before_text, 'Это был только первый этап.');
  const back = await s.call('POST', '/api/news/editor/corrections/rollback', { headers: bearer(s.key), json: { batchId: r.body.batch_id } });
  assert.equal(back.status, 200); assert.equal(back.body.applied, 1);
  assert.ok(s.audits.some(a => a[0] === 'news_corrections_applied') && s.audits.some(a => a[0] === 'news_corrections_rolled_back'));
});

test('owner needs CSRF; bad input is a 400; unknown batch a 404', async t => {
  const s = await setup(t);
  const r = await s.call('POST', '/api/news/editor/corrections', { headers: bearer(s.key), json: batch(s.workId) });
  assert.equal((await s.call('POST', '/api/news/editor/corrections/rollback', { headers: { cookie: OWNER_COOKIE }, json: { batchId: r.body.batch_id } })).status, 403);
  const ok = await s.call('POST', '/api/news/editor/corrections/rollback', { headers: { cookie: OWNER_COOKIE, 'x-lp-csrf': OWNER_CSRF }, json: { batchId: r.body.batch_id } });
  assert.equal(ok.status, 200); assert.equal(ok.body.source, 'owner');
  assert.equal((await s.call('POST', '/api/news/editor/corrections', { headers: bearer(s.key), json: { batch: {}, targets: [] } })).status, 400);
  assert.equal((await s.call('POST', '/api/news/editor/corrections/rollback', { headers: bearer(s.key), json: {} })).status, 400);
  assert.equal((await s.call('POST', '/api/news/editor/corrections/rollback', { headers: bearer(s.key), json: { batchId: 'pcb_nope' } })).status, 404);
});

test('the Mediatheque journal tab hands a News rollback to News', async t => {
  const s = await setup(t);
  const r = await s.repo.applyCorrections({ id: 'ed', kind: 'editor' }, batch(s.workId), {});
  const media = createMediaCorrections({ repo: { rollbackCorrections: async () => { throw new Error('must not reach the Mediatheque'); } },
    ownerActor: async () => ({ id: 'owner', role: 'owner' }), news: { owns: ref => s.repo.ownsCorrection(ref), rollback: (...a) => s.repo.rollbackCorrections(...a) } });
  const back = await media.rollback({ correctionId: r.targets[0].results[0].correction_id }, {});
  assert.equal(back.applied, 1); assert.equal(back.source, 'owner'); assert.equal(back.rolled_back_of, r.batch_id);
});
