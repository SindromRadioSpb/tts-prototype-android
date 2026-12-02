'use strict';
// dot corpora over HTTP (spec 2026-12-02-dot-corpora-design.md, K1): dot's key creates, uploads, hides; it reaches no
// owner route; the owner deletes and restores with a session + CSRF.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express');
const sqlite3 = require('sqlite3');
const { openDb } = require('./helpers/newsDb.cjs');
const { createRelayAuth } = require('../news/newsRelayAuth');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { createMediaQueue } = require('../mediaqueue/mediaQueueRepo');
const { mountMediaQueueRoutes } = require('../mediaqueue/mediaQueueRoutes');
const { createPublicationRepo } = require('../db/publicationRepo');
const { createDotCorpora } = require('../mediaqueue/dotCorpora');

const OWNER_COOKIE = 'lp_session=owner-session', OWNER_CSRF = 'owner-csrf';
const exec = (db, s) => new Promise((resolve, reject) => db.exec(s, e => e ? reject(e) : resolve()));
const MIGRATIONS = fs.readdirSync(path.join(__dirname, '..', 'migrations')).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-dotc-routes-'));
  const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(':memory:', e => e ? reject(e) : resolve(d)); });
  await exec(db, 'PRAGMA foreign_keys=ON');
  for (const m of MIGRATIONS) await exec(db, fs.readFileSync(path.join(__dirname, '..', 'migrations', m), 'utf8'));
  await exec(db, "INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
  const repo = createPublicationRepo({ db, dataDir: dir });
  const dotCorpora = createDotCorpora({ db, repo, ownerActor: async () => ({ id: 'owner', role: 'owner' }) });
  const qdb = await openDb();
  const queue = createMediaQueue({ db: qdb, dataDir: dir }), relayAuth = createRelayAuth({ db: qdb }), editorAuth = createNewsEditorAuth({ db: qdb });
  const resolveUser = async req => String(req.headers.cookie || '').includes(OWNER_COOKIE) ? { user: { id: 'owner', role: 'owner' }, session: { csrf: OWNER_CSRF } } : null;
  const app = express(), audits = [];
  mountMediaQueueRoutes(app, { queue, relayAuth, resolveUser, audit: (...x) => audits.push(x), editorAuth,
    dailyPublisher: { publish: async () => { throw new Error('unused'); }, withdraw: async () => { throw new Error('unused'); } }, dotCorpora });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(async () => { await new Promise(x => db.close(x)); qdb.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); })));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (method, url, { headers = {}, json } = {}) => fetch(base + url, { method, headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
    body: json !== undefined ? JSON.stringify(json) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  const { key } = await editorAuth.createEditor('owner', 'dot');
  return { repo, call, key, audits, owner: { cookie: OWNER_COOKIE, 'x-lp-csrf': OWNER_CSRF, origin: base } };
}
const bearer = k => ({ authorization: 'Bearer ' + k });
const mat = n => ({ title: 'T' + n, source: { kind: 'generated' }, rows: [{ he_plain: 'שלום ' + n, ru: 'привет' }] });

test('dot creates, uploads and hides; cannot delete; owner deletes and restores', async t => {
  const s = await setup(t);
  assert.equal((await s.call('POST', '/api/corpora/dot/editor/corpora', { json: { title: 'X' } })).status, 401);
  const c = await s.call('POST', '/api/corpora/dot/editor/corpora', { headers: bearer(s.key), json: { title: 'Песни', category: 'Музыка' } });
  assert.equal(c.status, 200);
  const id = c.body.corpus.corpus_id;
  const up = await s.call('POST', `/api/corpora/dot/editor/corpora/${id}/materials`, { headers: bearer(s.key), json: { materials: [mat(1), mat(2)] } });
  assert.equal(up.status, 200); assert.equal(up.body.results.filter(r => r.ok).length, 2);
  const m1 = up.body.results[0].material_id;
  const hide = await s.call('POST', `/api/corpora/dot/editor/corpora/${id}/materials/hide`, { headers: bearer(s.key), json: { material_ids: [m1] } });
  assert.deepEqual(hide.body.changed, [m1]);
  // no delete route for dot's key; the owner routes refuse the key
  assert.equal((await s.call('POST', `/api/corpora/dot/editor/corpora/${id}/materials/delete`, { headers: bearer(s.key), json: { material_ids: [m1] } })).status, 404);
  assert.equal((await s.call('POST', `/api/corpora/dot/owner/corpora/${id}/delete`, { headers: bearer(s.key), json: {} })).status, 401);
  // owner without CSRF is refused, with it deletes
  assert.equal((await s.call('POST', `/api/corpora/dot/owner/corpora/${id}/materials/delete`, { headers: { cookie: OWNER_COOKIE, origin: s.owner.origin }, json: { material_ids: [m1] } })).status, 403);
  const del = await s.call('POST', `/api/corpora/dot/owner/corpora/${id}/materials/delete`, { headers: s.owner, json: { material_ids: [m1] } });
  assert.deepEqual(del.body.changed, [m1]);
  const delC = await s.call('POST', `/api/corpora/dot/owner/corpora/${id}/delete`, { headers: s.owner, json: {} });
  assert.equal(delC.body.corpus.status, 'deleted');
  const ownList = await s.call('GET', '/api/corpora/dot/owner/corpora', { headers: { cookie: OWNER_COOKIE } });
  assert.equal(ownList.body.corpora[0].status, 'deleted');
  assert.equal((await s.call('GET', '/api/corpora/dot/editor/corpora', { headers: bearer(s.key) })).body.corpora.length, 0);
  const back = await s.call('POST', `/api/corpora/dot/owner/corpora/${id}/restore`, { headers: s.owner, json: {} });
  assert.equal(back.body.corpus.status, 'hidden');
  assert.ok(s.audits.some(a => a[0] === 'dot_corpus_deleted'));
  const bad = await s.call('POST', `/api/corpora/dot/editor/corpora/${id}/materials`, { headers: bearer(s.key), json: { materials: [] } });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'DOT_CORPUS_INPUT_INVALID');
});
