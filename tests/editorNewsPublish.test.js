'use strict';
// Editor connector, Task 7: check and publish a News pack built on the server (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sqlite3 = require('sqlite3');
const AdmZip = require('adm-zip');
const { createNewsRepo } = require('../db/newsRepo');
const { createWorkspace } = require('../editor/workspace');
const { createEditorTools } = require('../editor/tools');
const { createPackRate } = require('../news/newsPackRate');
const { fixtureArticle, SOURCE } = require('./helpers/newsFixture.cjs');

const NOW = Date.parse('2026-11-12T08:00:00+02:00');
const ACTOR = { id: 'editor:ned_1', editor_id: 'ned_1', label: 'Claude', kind: 'editor', via: 'connection' };
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const get = (db, sql) => new Promise((res, rej) => db.get(sql, (e, r) => e ? rej(e) : res(r)));
const draft = over => { const a = fixtureArticle(over); delete a.check; return { ...a, source_text_he: SOURCE }; };

async function setup(t, { limit = 20 } = {}) {
  const db = await new Promise((res, rej) => { const d = new sqlite3.Database(':memory:', e => e ? rej(e) : res(d)); });
  for (const m of ['078_news.sql', '079_news_manage.sql', '080_news_images.sql']) await exec(db, fs.readFileSync(path.join(__dirname, '..', 'migrations', m), 'utf8'));
  t.after(() => new Promise(r => db.close(r)));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-pub-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const z = new AdmZip();
  z.addFile('ynet-0001.draft.json', Buffer.from(JSON.stringify(draft())));
  z.addFile('ynet-0002.draft.json', Buffer.from(JSON.stringify(draft({ source: { url: 'https://www.ynet.co.il/news/article/n2', canonical_url: 'https://www.ynet.co.il/news/article/n2' }, learning: { title_ru: '' } }))));
  const ws = createWorkspace({ root, now: () => NOW });
  const { work_id } = ws.open('ned_1', 'order', 'no_1', z.toBuffer());
  const packRate = createPackRate({ limitPerHour: limit, now: () => NOW });
  const later = [];
  const tools = createEditorTools({ ws, newsRepo: createNewsRepo({ db, now: () => NOW }), packRate, now: () => NOW, later: fn => later.push(fn) });
  return { db, ws, work_id, packRate, later, call: (name, args = {}) => tools.call(ACTOR, name, { work_id, ...args }) };
}

test('news_check reports each draft and what is missing, writes nothing', async t => {
  const h = await setup(t);
  const r = await h.call('news_check');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.articles.map(a => [a.draft, a.ok]), [['ynet-0001.draft.json', true], ['ynet-0002.draft.json', false]]);
  assert.ok(r.articles[1].problems.length);
  assert.deepEqual(r.missing, [{ draft: 'ynet-0002.draft.json', fields_missing: ['title_ru'] }]);
  assert.equal((await get(h.db, 'SELECT COUNT(*) n FROM news_packs')).n, 0);
});

test('news_publish ingests under the assistant\'s name and closes the folder an hour later', async t => {
  const h = await setup(t);
  const r = await h.call('news_publish');
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.ok(r.receipt.totals.published >= 1);
  const row = await get(h.db, 'SELECT producer_json, uploaded_by FROM news_packs');
  assert.equal(JSON.parse(row.producer_json).name, 'Claude');
  assert.ok(r.links.length >= 1 && r.links.every(l => l.startsWith('/library.html?news=')));
  assert.ok(fs.existsSync(path.join(h.ws.dir('ned_1', h.work_id), '.receipt.json')));
  assert.equal(h.later.length, 1);
  h.later[0]();
  assert.equal(h.ws.dir('ned_1', h.work_id), null);
});

test('publishing twice gives the same receipt and one pack; the folder no longer takes changes', async t => {
  const h = await setup(t);
  const a = await h.call('news_publish'), b = await h.call('news_publish');
  assert.deepEqual(b.receipt, a.receipt);
  assert.equal(b.already, true);
  assert.equal((await get(h.db, 'SELECT COUNT(*) n FROM news_packs')).n, 1);
  assert.equal((await h.call('news_submit_article', { draft: 'ynet-0002.draft.json', fields: { title_ru: 'x' } })).error, 'WORK_PUBLISHED');
});

test('the pack rate limit is the one the HTTP upload uses', async t => {
  const h = await setup(t, { limit: 1 });
  assert.equal(h.packRate.over(ACTOR.id), false);
  const r = await h.call('news_publish');
  assert.equal(r.ok, false); assert.equal(r.error, 'NEWS_PACK_RATE_LIMIT');
  assert.equal((await get(h.db, 'SELECT COUNT(*) n FROM news_packs')).n, 0);
});

// Final review I1: a phone retry while the first publish is still running.
test('two news_publish at once make one pack and the same receipt', async t => {
  const h = await setup(t);
  const [a, b] = await Promise.all([h.call('news_publish'), h.call('news_publish')]);
  assert.equal(a.ok, true, JSON.stringify(a)); assert.equal(b.ok, true, JSON.stringify(b));
  assert.deepEqual(b.receipt, a.receipt);
  assert.equal((await get(h.db, 'SELECT COUNT(*) n FROM news_packs')).n, 1);
});

// Final review I4: build-pack's own refusals reach the assistant by code, not as SERVER_ERROR.
test('an expired archive order is refused by code in check and publish', async t => {
  const h = await setup(t);
  const dir = h.ws.dir('ned_1', h.work_id);
  fs.rmSync(path.join(dir, 'ynet-0002.draft.json'));
  fs.writeFileSync(path.join(dir, 'archive-order.json'), JSON.stringify({ order_id: 'nso_' + 'a'.repeat(32), item_key: 'na_' + 'b'.repeat(24), draft: 'ynet-0001.draft.json', expires_at: '2026-11-12T05:00:00+02:00' }));
  for (const tool of ['news_check', 'news_publish']) {
    const r = await h.call(tool);
    assert.equal(r.ok, false, tool); assert.equal(r.error, 'ARCHIVE_ORDER_EXPIRED', tool + ' ' + JSON.stringify(r));
  }
});
