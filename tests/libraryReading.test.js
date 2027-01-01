'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, page, book } = require('./helpers/libraryFixture.cjs');

async function setup(t, books = [], options) {
  const h = await serve(t, options), lib = await h.store.open('u1');
  for (const b of books) await lib.putBook(b);
  const get = async (url, user = 'u1', extra) => (await h.call(user, 'GET', url, null, extra)).body;
  const place = (id, body, user = 'u1') => h.call(user, 'PUT', `/books/${sha(id)}/place`, body);
  return { ...h, lib, get, place };
}

test('более позднее чтение побеждает независимо от порядка прихода', async t => {
  const h = await setup(t, [book({ id: 'a', pages: 50 })], { now: () => '2026-12-31T00:00:00.000Z' });
  await h.place('a', { n: 40, offset: 7, at: '2026-12-30T10:00:00.000Z' });
  const late = await h.place('a', { n: 12, offset: 0, at: '2026-12-30T09:00:00.000Z' });
  assert.deepEqual(late.body.place, { n: 40, offset: 7, at: '2026-12-30T10:00:00.000Z' });
  assert.deepEqual((await h.get(`/books/${sha('a')}`)).place, { n: 40, offset: 7, at: '2026-12-30T10:00:00.000Z' });
});

test('время из будущего приравнивается ко времени сервера', async t => {
  let now = '2026-12-31T00:00:00.000Z';
  const h = await setup(t, [book({ id: 'a', pages: 50 })], { now: () => now });
  await h.place('a', { n: 40, offset: 0, at: '2030-01-01T00:00:00.000Z' });
  now = '2026-12-31T01:00:00.000Z';
  assert.equal((await h.place('a', { n: 41, offset: 0, at: '2026-12-31T00:30:00.000Z' })).body.place.n, 41);
});

test('книга стала короче: место — последняя страница', async t => {
  const h = await setup(t, [book({ id: 'a', pages: 50 })]);
  await h.place('a', { n: 40, offset: 90, at: '2026-01-01T00:00:00.000Z' });
  await h.lib.putBook(book({ id: 'a', pages: 5 }));
  const r = await h.get(`/books/${sha('a')}`);
  assert.deepEqual(r.place, { n: 4, offset: 0, at: '2026-01-01T00:00:00.000Z' });
  assert.equal(r.leaf, 4);
});

test('книга открывается на месте чтения одним ответом: соседние листы, оглавление', async t => {
  const list = Array.from({ length: 30 }, (_, n) => page(n, 'טקסט ' + n, { chapter: n < 10 ? 'א' : 'ב' }));
  const h = await setup(t, [book({ id: 'a', list })]);
  await h.place('a', { n: 20, offset: 3, at: '2026-01-01T00:00:00.000Z' });
  const r = await h.get(`/books/${sha('a')}`);
  assert.equal(r.book.title, 'ספר בדיקה');
  assert.deepEqual(r.chapters, [{ n: 0, title: 'א' }, { n: 10, title: 'ב' }]);
  assert.equal(r.leafCount, 30); assert.equal(r.starts, null);
  assert.deepEqual(r.leaves.map(l => l.i), [18, 19, 20, 21, 22]);
  assert.deepEqual(r.leaves[2].pages, [{ n: 20, printed: '21', chapter: 'ב', text: 'טקסט 20', needsOcr: false }]);
  assert.deepEqual((await h.get(`/books/${sha('a')}?n=2`)).leaves.map(l => l.i), [0, 1, 2, 3, 4]);
  assert.equal((await h.get(`/books/${sha('a')}?anchor=pdf:8`)).leaf, 7);
  assert.deepEqual((await h.get(`/books/${sha('a')}/pages?from=28&count=8`)).leaves.map(l => l.i), [28, 29]);
  assert.equal((await h.get(`/books/${sha('a')}/pages?from=0&count=50`)).leaves.length, 30);
});

test('книга из абзацев открывается листами по старой ссылке', async t => {
  const list = Array.from({ length: 40 }, (_, n) => ({ ...page(n, 'מ'.repeat(300)), anchor: `epub:2:${n + 1}`, printed: null }));
  const h = await setup(t, [book({ id: 'a', list, format: 'epub' })]);
  const r = await h.get(`/books/${sha('a')}?anchor=epub:2:15`);
  assert.equal(r.starts[r.leaf] <= 14 && (r.starts[r.leaf + 1] ?? 40) > 14, true);
  assert.equal(r.target, 14);
  assert.ok(r.leaves[0].pages.length > 1);
});

test('страница без надёжного текста приходит с отметкой, а не пропадает', async t => {
  const h = await setup(t, [book({ id: 'a', list: [page(0), page(1, 'צגהכ', { needsOcr: true }), page(2)] })]);
  const r = await h.get(`/books/${sha('a')}`);
  assert.deepEqual(r.leaves.map(l => [l.pages[0].n, l.pages[0].needsOcr, l.pages[0].text]), [[0, false, 'זה עמוד מספר 0 של הספר.'], [1, true, ''], [2, false, 'זה עמוד מספר 2 של הספר.']]);
});

test('главный экран: что читаю, полки по чтению и размеру', async t => {
  const h = await setup(t, [...['a', 'b', 'c'].map(id => book({ id, shelf: 'fiction', title: 'ת' + id })), book({ id: 'd', shelf: 'poetry', pages: 11 }), book({ id: 'e', shelf: 'history' }), book({ id: 'f', shelf: 'history' })]);
  const fresh = await h.get('/home');
  assert.equal(fresh.reading, null);
  assert.deepEqual(fresh.shelves.map(s => [s.id, s.count]), [['fiction', 3], ['history', 2], ['poetry', 1]]);
  assert.equal(fresh.total, 6); assert.equal(fresh.dot, false); assert.equal(fresh.consent, true);
  assert.equal(fresh.shelves[0].title.ru, 'Проза');
  await h.place('d', { n: 5, offset: 0, at: '2026-01-02T00:00:00.000Z' });
  const r = await h.get('/home');
  assert.deepEqual(r.shelves.map(s => s.id), ['poetry', 'fiction', 'history']);
  assert.equal(r.reading.sha, sha('d')); assert.equal(r.reading.percent, 50);
  assert.equal(r.reading.page, 6); assert.equal(r.reading.pages, 11);
  assert.equal((await h.get('/home', 'owner')).dot, true);
  assert.equal((await h.get('/home', 'u2')).total, 0);
});

test('полка: по 60 книг, сортировка по названию и автору', async t => {
  const { randomUUID } = require('node:crypto');
  const books = Array.from({ length: 65 }, (_, i) => ({ ...book({ title: 'א' + String(i).padStart(2, '0'), author: 'ש' + (99 - i) }), sha: (randomUUID() + randomUUID()).replaceAll('-', '').slice(0, 64) }));
  const h = await setup(t, books);
  const r = await h.get('/shelves/books');
  assert.equal(r.books.length, 60); assert.equal(r.count, 65); assert.equal(r.books[0].title, 'א00');
  assert.equal((await h.get('/shelves/books?offset=60')).books.length, 5);
  assert.equal((await h.get('/shelves/books?sort=author')).books[0].title, 'א64');
  assert.equal((await h.call('u1', 'GET', '/shelves/none')).status, 404);
});

test('6 500 книг: главный экран быстро, без изменений — 304', async t => {
  const h = await setup(t);
  await h.lib.write(async (db, run) => {
    await run(`WITH RECURSIVE i(n) AS (SELECT 1 UNION ALL SELECT n+1 FROM i WHERE n<6500)
      INSERT INTO books(sha,text_sha,title,title_ru,author,author_ru,format,kind,folder,year,section,description,shelf,pages,needs_ocr,chapters_json,added_at)
      SELECT printf('%064x',n),'x','ספר '||n,'Книга '||n,'מחבר','Автор','pdf','k','','','',printf('%.*c',400,'d'),'s'||(n%12),10,0,'[]','2026-01-01' FROM i`);
  });
  const t0 = performance.now(), first = await h.call('u1', 'GET', '/home'), cold = performance.now() - t0;
  assert.equal(first.body.total, 6500);
  assert.ok(cold < 400, `cold ${cold}`);
  const t1 = performance.now(), again = await h.call('u1', 'GET', '/home', null, { headers: { 'if-none-match': first.headers.get('etag') } });
  assert.equal(again.status, 304);
  assert.ok(performance.now() - t1 < 150);
});

test('загрузка видна на другом устройстве, пока идёт', async t => {
  const h = await setup(t), a = book({ id: 'a' }), b = book({ id: 'b' });
  const { scanId } = await h.api.uploads.begin('u1', { sourceId: 's', kind: 'folder', name: '' });
  await h.api.uploads.list('u1', scanId, [a, b].map((x, i) => ({ key: sha(i + 1), sha: x.sha, folder: '', meta: x.meta })));
  await h.api.uploads.book('u1', scanId, a.sha, { pages: a.pages });
  assert.deepEqual((await h.get('/home')).upload, { done: 1, total: 2 });
  // Files are listed by portions: the sender says at once how many there are in all.
  await h.api.uploads.list('u1', scanId, [{ key: sha(1), sha: a.sha, folder: '', meta: a.meta }], { total: 6503 });
  assert.deepEqual((await h.get('/home')).upload, { done: 1, total: 6503 });
  await assert.rejects(h.api.uploads.list('u1', scanId, [{ key: sha(1), sha: a.sha, folder: '', meta: a.meta }], { total: 'many' }), { code: 'LIST_INVALID' });
  await h.api.uploads.finish('u1', scanId, {});
  assert.equal((await h.get('/home')).upload, null);
});

test('чужая и несуществующая книга — 404, без согласия библиотека закрыта', async t => {
  const h = await setup(t, [book({ id: 'a' })]);
  for (const [user, id] of [['u2', 'a'], ['u1', 'b']]) {
    assert.equal((await h.call(user, 'GET', `/books/${sha(id)}`)).status, 404);
    assert.equal((await h.call(user, 'GET', `/books/${sha(id)}/pages?from=0`)).status, 404);
    assert.equal((await h.place(id, { n: 0, offset: 0, at: '2026-01-01T00:00:00.000Z' }, user)).status, 404);
  }
  for (const bad of [{ n: -1, offset: 0, at: 'x' }, { n: 0, offset: 0, at: 'x' }, {}]) assert.equal((await h.place('a', bad)).status, 400);
  await h.grant('u1', false);
  assert.equal((await h.get('/home')).consent, false);
  assert.equal((await h.call('u1', 'GET', `/books/${sha('a')}`)).status, 409);
});

test('ответ о книге несёт время места и говорит, можно ли убрать её отдельно', async t => {
  const h = await serve(t), lib = await h.store.open('u1');
  await lib.putBook(book({ id: 'a' }));
  const open = async () => (await h.call('u1', 'GET', '/books/' + sha('a'))).body;
  assert.equal((await open()).place.at, undefined);
  const at = '2026-01-02T03:04:05.000Z';
  assert.equal((await h.call('u1', 'PUT', `/books/${sha('a')}/place`, { n: 1, offset: 0, at })).body.place.at, at);
  const r = await open();
  assert.deepEqual(r.place, { n: 1, offset: 0, at });
  assert.equal(r.book.removable, true);
  assert.equal((await h.call('u2', 'DELETE', '/books/' + sha('a'), {})).status, 404);
  assert.equal((await h.call('u1', 'DELETE', '/books/' + sha('a'), {}, { csrf: 'bad' })).status, 403);
  assert.equal((await h.call('u1', 'DELETE', '/books/' + sha('a'), {})).status, 200);
  assert.equal((await h.call('u1', 'GET', '/books/' + sha('a'))).status, 404);
});

test('список книг по фильтру: тема, год, числа; чужой и гость ничего не видят', async t => {
  const h = await setup(t, [book({ id: 'a', section: 'industry', year: '2020', title: 'אלף' }), book({ id: 'b', section: 'industry', year: 'б. г.', title: 'בית' }), book({ id: 'c', section: 'aliyah', year: '2021', title: 'גימל' })]);
  const list = async (body, user = 'u1') => (await h.call(user, 'POST', '/books/list', body)).body, ids = r => r.books.map(b => b.sha[0]);
  assert.deepEqual(ids(await list({})), ['a', 'b', 'c']);
  const r = await list({ filter: { section: ['industry'], from: 2000 }, facets: true });
  assert.deepEqual([ids(r), r.total], [['a'], 1]);
  assert.deepEqual(r.facets.section.map(s => [s.value, s.n]), [['aliyah', 1], ['industry', 1]]);
  assert.equal(r.facets.section[0].title.ru, 'Алия и местная история'); assert.equal(r.facets.shelf[0].title.ru, 'Книги');
  await h.place('c', { n: 1, offset: 0, at: '2026-01-01T00:00:00.000Z' });
  assert.deepEqual(ids(await list({ filter: { read: ['opened'] } })), ['c']); assert.deepEqual(ids(await list({ filter: { read: ['new'] } })), ['a', 'b']);
  assert.equal(r.books[0].year, '2020');
  assert.deepEqual((await list({}, 'u2')).books, []); assert.equal((await h.call('guest', 'POST', '/books/list', {})).status, 401);
  assert.equal((await h.call('u1', 'POST', '/books/list', {}, { csrf: 'bad' })).status, 200, 'it changes nothing');
  assert.deepEqual((await h.call('u1', 'POST', '/authors', { text: 'פלו' })).body.authors, [{ name: 'פלוני', n: 3 }]);
});
