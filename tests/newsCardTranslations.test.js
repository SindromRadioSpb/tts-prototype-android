'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { openDb } = require('./helpers/newsDb.cjs');
const { createNewsIndex } = require('../db/newsIndex');
const { createNewsList } = require('../db/newsList');
const { createNewsCardTranslations } = require('../db/newsCardTranslations');
const { mountNewsRoutes } = require('../news/newsRoutes');

const NOW = Date.parse('2026-12-04T08:05:00+02:00');
const KEY = 'na_' + '1'.repeat(24);
const URL = 'https://www.ynet.co.il/news/article/news-example';
const HEADLINE = 'כותרת אחרי סגירת המהדורה';
const NEW_HEADLINE = 'כותרת מעודכנת אחרי סגירת המהדורה';
const SUB = 'כותרת משנה', LEAD = 'פתיח של הכתבה';
const ru = { title: 'Заголовок после отсечки', subtitle: 'Подзаголовок', lead: 'Вступление статьи' };
const run = (db, sql, args = []) => new Promise((ok, no) => db.run(sql, args, e => e ? no(e) : ok()));
const count = (db, table) => new Promise((ok, no) => db.get('SELECT COUNT(*) n FROM ' + table, (e, r) => e ? no(e) : ok(r.n)));
const pair = (source, translation) => ({ source, translation });
const batch = fields => ({ items: [{ item_key: KEY, fields }] });

async function scenario(t) {
  const db = await openDb(['106_news_overview_corrected.sql', '111_news_card_translations.sql']);
  t.after(() => new Promise((ok, no) => db.close(e => e ? no(e) : ok())));
  const index = createNewsIndex({ db, now: () => NOW });
  const list = createNewsList({ db, now: () => NOW });
  const queue = createNewsCardTranslations({ db, index, now: () => NOW });
  await run(db, `INSERT INTO news_harvest_items(url_key, outlet_id, url, first_seen_at, status, title_he, subtitle_he, lead_he, full_ok, paywalled)
    VALUES (?, 'ynet', ?, ?, 'ready', ?, ?, ?, 0, 1)`, [KEY, URL, new Date(NOW - 180000).toISOString(), HEADLINE, SUB, LEAD]);
  await index.refresh([KEY]);
  const app = express();
  mountNewsRoutes(app, {
    repo: {}, list, cardTranslations: queue, resolveUser: async () => null,
    editorAuth: { resolve: async req => req.get('authorization') === 'Bearer test-editor' ? { id: 'editor:test', kind: 'editor', via: 'bearer' } : null },
  });
  const server = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise(ok => server.close(ok)));
  const u = 'http://127.0.0.1:' + server.address().port;
  const request = async (path, opts) => {
    const res = await fetch(u + path, opts);
    return { status: res.status, data: await res.json() };
  };
  const path = '/api/news/editor/card-translations';
  const H = { authorization: 'Bearer test-editor' };
  const next = async () => (await request(path + '/next?limit=25', { headers: H })).data.items;
  const submit = async fields => (await request(path, { method: 'POST', headers: { ...H, 'Content-Type': 'application/json' }, body: JSON.stringify(batch(fields)) })).data;
  const live = async () => (await request('/api/news/list?day=2026-12-04&kind=slice')).data.items;
  return { db, index, next, submit, live, request, path, H };
}

test('all editions follows live translations while an edition stays frozen', async t => {
  const s = await scenario(t);
  const overview = async filters => (await s.request('/api/news/list?day=2026-12-04' + filters)).data;
  assert.deepEqual((await overview('')).translation, { total: 1, complete: 0, pending: 1 });
  await s.submit({ title: pair(HEADLINE, ru.title), subtitle: pair(SUB, ru.subtitle) });
  const hidden = await overview('&translated=1');
  assert.equal(hidden.items.length, 0);
  assert.equal(hidden.translation.pending, 1);
  assert.equal((await overview('&edition=midday')).translation.total, 0);
  await s.submit({ lead: pair(LEAD, ru.lead) });
  const ready = await overview('&translated=1');
  assert.equal(ready.items.length, 1);
  assert.deepEqual(ready.translation, { total: 1, complete: 1, pending: 0 });
  assert.equal((await overview('&edition=midday')).translation.total, 0);
  assert.equal(await count(s.db, 'news_editions'), 0);
});

test('post-cutoff paid card gains bilingual metadata and searchable Russian without a release or lesson', async t => {
  const s = await scenario(t);
  const [before] = await s.live();
  assert.equal(before.paywalled, 1);
  assert.equal(before.edition_slot, null);
  assert.equal(before.work_id, null);
  assert.equal(before.translation_pending, true);
  assert.equal(before.title_ru, null);
  assert.deepEqual(await s.next(), [{ item_key: KEY, fields: { title_he: HEADLINE, subtitle_he: SUB, lead_he: LEAD } }]);
  const received = await s.submit({ title: pair(HEADLINE, ru.title), subtitle: pair(SUB, ru.subtitle), lead: pair(LEAD, ru.lead) });
  assert.equal(received.published, 3);
  const [after] = await s.live();
  assert.equal(after.item_key, before.item_key);
  assert.equal(after.title_ru, ru.title);
  assert.equal(after.subtitle_ru, ru.subtitle);
  assert.equal(after.lead_ru, ru.lead);
  assert.equal(after.translation_pending, false);
  assert.equal(after.work_id, null);
  assert.equal(after.edition_slot, null);
  assert.deepEqual(await s.next(), []);
  assert.equal(await count(s.db, 'news_editions'), 0);
  assert.equal(await count(s.db, 'news_articles'), 0);
  assert.equal(await count(s.db, 'news_overview_items'), 0);
  const query = await s.request('/api/news/list?day=2026-12-04&q=' + encodeURIComponent('Заголовок'));
  assert.equal(query.data.items[0].item_key, KEY);
});

test('late result after a headline change is rejected, unchanged subtitle and lead remain, edition wins when it arrives', async t => {
  const s = await scenario(t);
  const original = { title: pair(HEADLINE, ru.title), subtitle: pair(SUB, ru.subtitle), lead: pair(LEAD, ru.lead) };
  await s.submit(original);
  await run(s.db, 'UPDATE news_harvest_items SET title_he=? WHERE url_key=?', [NEW_HEADLINE, KEY]);
  // Late result, even before the new raw headline was projected into the index.
  assert.equal((await s.submit(original)).items[0].fields.title, 'source_changed');
  await s.index.refresh([KEY]);
  assert.equal((await s.live())[0].title_ru, null);
  assert.equal((await s.live())[0].subtitle_ru, ru.subtitle);
  assert.equal((await s.live())[0].lead_ru, ru.lead);
  assert.deepEqual(await s.next(), [{ item_key: KEY, fields: { title_he: NEW_HEADLINE } }]);
  const newer = { title: pair(NEW_HEADLINE, 'Исправленный заголовок') };
  assert.equal((await s.submit(newer)).items[0].fields.title, 'published');
  assert.equal((await s.submit(newer)).items[0].fields.title, 'already_translated');
  assert.equal((await s.submit(original)).items[0].fields.title, 'source_changed');
  assert.equal((await s.live())[0].title_ru, 'Исправленный заголовок');
  const columns = 'item_key,day,story_key,outlet_id,url,title_he,title_ru,created_at,updated_at';
  await run(s.db, `INSERT INTO news_overview_items(${columns}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [KEY, '2026-12-04','story','ynet',URL,NEW_HEADLINE,'Заголовок из редакционного обзора',new Date(NOW).toISOString(),new Date(NOW).toISOString()]);
  await s.index.refresh([KEY]);
  const [one] = await s.live();
  assert.equal(one.title_ru, 'Заголовок из редакционного обзора');
  assert.equal(one.subtitle_ru, ru.subtitle);
  assert.equal(one.lead_ru, ru.lead);
  assert.equal((await s.live()).length, 1);
});

test('editor endpoints reject anonymous and invalid input; pending raw card survives', async t => {
  const s = await scenario(t);
  assert.equal((await s.request(s.path + '/next')).status, 401);
  assert.equal((await s.request(s.path, { method: 'POST' })).status, 401);
  assert.equal((await s.request(s.path + '/next?limit=51', { headers: s.H })).status, 400);
  assert.equal((await s.request(s.path, { method: 'POST', headers: { ...s.H, 'Content-Type': 'application/json' },
    body: JSON.stringify(batch({ unrelated: pair('x', 'y') })) })).status, 400);
  assert.equal((await s.live())[0].translation_pending, true);
});


test('live editorial change requires exact previous translation and never overrides an edition', async t => {
  const s = await scenario(t);
  const edit = (expected, source = HEADLINE) => ({ title: { source, translation: 'Проверенный текст', expected } });
  assert.equal((await s.submit(edit(ru.title))).items[0].fields.title, 'translation_changed');
  await s.submit({ title: pair(HEADLINE, ru.title), lead: pair(LEAD, ru.lead) });
  assert.equal((await s.submit(edit('Не текущий'))).items[0].fields.title, 'translation_changed');
  assert.equal((await s.submit(edit(ru.title, NEW_HEADLINE))).items[0].fields.title, 'source_changed');
  assert.equal((await s.submit(edit(ru.title))).published, 1);
  assert.equal((await s.submit(edit(ru.title))).items[0].fields.title, 'already_translated');
  assert.equal((await s.live())[0].lead_ru, ru.lead);
  const response = await s.request('/api/news/list?day=2026-12-04&q=' + encodeURIComponent('Проверенный'));
  assert.equal(response.data.items[0].title_ru, 'Проверенный текст');
  await run(s.db, `INSERT INTO news_overview_items(item_key,day,story_key,outlet_id,url,title_he,title_ru,created_at,updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`, [KEY,'2026-12-04','story','ynet',URL,HEADLINE,'Из выпуска',new Date(NOW).toISOString(),new Date(NOW).toISOString()]);
  await s.index.refresh([KEY]);
  const field = { source: HEADLINE, translation: 'Пытаться заменить', expected: 'Проверенный текст' };
  assert.equal((await s.submit({title: field})).items[0].fields.title, 'already_translated');
  assert.equal((await s.live())[0].title_ru, 'Из выпуска');
});
