'use strict';
// YAEL lessons over the dot editor API (docs/planning/YAEL_LESSONS_V2.md §5): dot validates and saves drafts; a
// second editor (an independent reviewer) approves; only then the draft is published. dot cannot review itself.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const express = require('express');
const sqlite3 = require('sqlite3');
const { openDb } = require('./helpers/newsDb.cjs');
const { createRelayAuth } = require('../news/newsRelayAuth');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { createMediaQueue } = require('../mediaqueue/mediaQueueRepo');
const { mountMediaQueueRoutes } = require('../mediaqueue/mediaQueueRoutes');
const { createLessons } = require('../yael-staging/lessons.cjs');

const exec = (db, s) => new Promise((resolve, reject) => db.exec(s, e => e ? reject(e) : resolve()));
const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const seeds = path.join(__dirname, '..', 'yael-staging', 'lessons', 'v2');
const seed = n => JSON.parse(fs.readFileSync(path.join(seeds, n), 'utf8'));

test('dot drafts a lesson, an independent editor reviews, then it goes live', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-yael-ed-'));
  const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(':memory:', e => e ? reject(e) : resolve(d)); });
  await exec(db, mig('115_yael_lessons.sql') + mig('116_yael_lesson_drafts.sql'));
  const lessons = createLessons({ getDb: () => db });
  await lessons.seedDir(seeds);
  const qdb = await openDb();
  const queue = createMediaQueue({ db: qdb, dataDir: dir }), relayAuth = createRelayAuth({ db: qdb }), editorAuth = createNewsEditorAuth({ db: qdb });
  const app = express(), audits = [];
  mountMediaQueueRoutes(app, { queue, relayAuth, resolveUser: async () => null, audit: (...x) => audits.push(x), editorAuth,
    dailyPublisher: { publish: async () => { throw new Error('unused'); }, withdraw: async () => { throw new Error('unused'); } },
    yaelCatalog: () => ({ list: async () => [] }), yaelLessons: () => lessons });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(async () => { await new Promise(x => db.close(x)); qdb.close(); fs.rmSync(dir, { recursive: true, force: true }); r(); })));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = (method, url, key, json) => fetch(base + url, { method, headers: { ...(json !== undefined ? { 'content-type': 'application/json' } : {}), ...(key ? { authorization: 'Bearer ' + key } : {}) },
    body: json !== undefined ? JSON.stringify(json) : undefined }).then(async r => ({ status: r.status, body: await r.json().catch(() => null) }));
  const dot = (await editorAuth.createEditor('owner', 'dot')).key, reviewer = (await editorAuth.createEditor('owner', 'reviewer')).key;
  const lb = '/api/corpora/dot/editor/yael/lessons';

  assert.equal((await call('PUT', lb, null, {})).status, 401);
  const bad = await call('POST', lb + '/validate', dot, { ...seed('10-logic-cause.json'), part: 'x' });
  assert.equal(bad.status, 400); assert.equal(bad.body.error, 'YAEL_LESSON_INVALID'); assert.equal(bad.body.detail.field, 'part');
  const ok = await call('POST', lb + '/validate', dot, seed('10-logic-cause.json'));
  assert.equal(ok.body.lint.ok, true);

  const edit = { ...seed('10-logic-cause.json'), minutes: 16 };
  const put = await call('PUT', lb, dot, edit);
  assert.equal(put.status, 200); assert.equal(put.body.next, 'review'); assert.equal(put.body.preview, '/yael#draft=logic-cause');
  const one = await call('GET', lb + '/logic-cause', dot);
  assert.equal(one.body.live.data.minutes, 15); assert.equal(one.body.draft.data.minutes, 16);
  const version = one.body.draft.draft.version;

  const self = await call('POST', lb + '/logic-cause/review', dot, { version, verdict: 'approve', notes: '' });
  assert.equal(self.status, 403); assert.equal(self.body.error, 'YAEL_REVIEW_NOT_INDEPENDENT');
  assert.equal((await call('POST', lb + '/logic-cause/publish', dot)).body.error, 'YAEL_REVIEW_REQUIRED');
  const rv = await call('POST', lb + '/logic-cause/review', reviewer, { version, verdict: 'approve', notes: 'Проверено: иврит, ключи, объяснения.' });
  assert.equal(rv.status, 200);
  const pub = await call('POST', lb + '/logic-cause/publish', dot);
  assert.equal(pub.status, 200); assert.equal(pub.body.lesson.minutes, 16);
  assert.equal((await lessons.get('logic-cause')).minutes, 16);
  assert.ok(audits.some(a => a[0] === 'yael_lesson_published'));
  const list = await call('GET', lb, dot);
  assert.equal(list.body.lessons.find(l => l.slug === 'logic-cause').author !== 'seed', true);
});
