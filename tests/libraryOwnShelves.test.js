'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, book } = require('./helpers/libraryFixture.cjs');

async function setup(t) {
  let at = Date.parse('2026-12-31T10:00:00.000Z');
  const now = () => new Date(at).toISOString(), h = await serve(t, { now }), lib = await h.store.open('u1');
  const put = async (id, extra) => { await lib.putBook(book({ id, ...extra })); await lib.write((db, run) => run('UPDATE books SET added_at=? WHERE sha=?', [now(), sha(id)])); };
  for (const [id, section] of [['a', 'industry'], ['b', 'industry'], ['c', 'society']]) await put(id, { section, title: 'ספר ' + id, year: '20' + (10 + 'abc'.indexOf(id)) });
  const call = (method, url, body, user = 'u1') => h.call(user, method, url, body), own = async user => (await call('GET', '/home', null, user)).body.own;
  return { ...h, lib, put, call, own, later: ms => { at += ms; }, save: async (name, query, extra = {}) => (await call('POST', '/own-shelves', { name, query, ...extra })) };
}
const names = list => list.map(s => s.name).join(' ');

test('полка хранит условие: новая книга приходит сама и видна как новая, пока полку не открыли', async t => {
  const h = await setup(t);
  const r = await h.save('Завод', { filter: { section: ['industry'] }, sort: 'new' }); assert.equal(r.status, 200);
  const [s] = r.body.own; assert.deepEqual([s.name, s.count, s.fresh, s.books.map(b => b.sha[0]).join('')], ['Завод', 2, 0, 'ba']);
  h.later(60000); await h.put('d', { section: 'industry', title: 'ספר ד', year: '2025' }); await h.put('e', { section: 'society' });
  const [after] = await h.own(); assert.deepEqual([after.count, after.fresh, after.books[0].sha], [3, 1, sha('d')]);
  h.later(60000); await h.call('POST', `/own-shelves/${s.id}/seen`, {}); assert.equal((await h.own())[0].fresh, 0);
  assert.deepEqual(await h.own('u2'), []); assert.equal((await h.call('DELETE', '/own-shelves/' + s.id, null, 'u2')).status, 404); assert.equal((await h.own()).length, 1);
});

test('полка со словами стоит строкой и не запускает поиск', async t => {
  const h = await setup(t); let asked = 0;
  const { query } = h.api.search; h.api.search.query = (...a) => { asked++; return query(...a); };
  await h.save('Вода', { q: '  מים ', filter: { section: ['industry'] } });
  const [s] = await h.own(); assert.deepEqual([s.words, s.query.q, s.count, s.books, asked], [true, 'מים', undefined, undefined, 0]);
});

test('★ Избранное появляется само и стоит первым', async t => {
  const h = await setup(t); await h.save('Завод', { filter: { section: ['industry'] } });
  await h.call('PUT', `/books/${sha('c')}/tags`, { label: '★', on: true });
  const [star, other] = await h.own(); assert.deepEqual([star.id, star.name, star.count, star.query.filter.tags, other.name], ['star', '', 1, ['★'], 'Завод']);
  await h.lib.dropBooks([sha('c')]); assert.equal(names(await h.own()), 'Завод');
});

test('порядок, имя и условие меняются; удалённая полка возвращается на своё место', async t => {
  const h = await setup(t), q = { filter: { section: ['industry'] } };
  for (const n of ['1', '2', '3']) await h.save(n, q);
  const ids = Object.fromEntries((await h.own()).map(s => [s.name, s.id])), put = (n, body) => h.call('PUT', '/own-shelves/' + ids[n], body);
  assert.equal(names((await put('3', { move: -1 })).body.own), '1 3 2'); assert.equal(names((await put('1', { move: -1 })).body.own), '1 3 2'); assert.equal(names((await put('2', { move: 1 })).body.own), '1 3 2');
  assert.equal(names((await put('3', { name: ' Три ' })).body.own), '1 Три 2');
  assert.equal((await put('1', { query: { filter: { section: ['society'] } } })).body.own[0].count, 1);
  const gone = await h.call('DELETE', '/own-shelves/' + ids['3']); assert.equal(names(gone.body.own), '1 2');
  assert.equal(names((await h.call('POST', '/own-shelves', gone.body.shelf)).body.own), '1 Три 2'); assert.equal((await h.own())[1].id, ids['3']);
  assert.equal((await h.call('POST', '/own-shelves', gone.body.shelf)).body.own.length, 3, 'pressed twice');
  assert.equal((await put('1', { name: '' })).body.error, 'SHELF_INVALID');
});

test('пустое условие и лишняя полка отклоняются', async t => {
  const h = await setup(t);
  for (const [name, query] of [['x', {}], ['x', { q: '  ', filter: {} }], ['', { q: 'מים' }], ['я'.repeat(81), { q: 'מים' }], ['x', null], ['x', { q: 'א'.repeat(181) }]]) assert.equal((await h.save(name, query)).body.error, 'SHELF_INVALID', JSON.stringify(query));
  await h.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<200) INSERT INTO library_own_shelves SELECT 'u1','s'||i,'n'||i,'{"q":"x","filter":{},"sort":"title"}',i,'','' FROM n`);
  assert.equal((await h.save('201', { q: 'מים' })).body.error, 'SHELVES_FULL');
});

test('тег переименован: полка следует за ним; тег удалён: полка остаётся с нулём', async t => {
  const h = await setup(t); await h.call('PUT', `/books/${sha('a')}/tags`, { label: 'вода', on: true });
  await h.save('Моё', { filter: { tags: ['вода'] } }); await h.save('Слова', { q: 'מים', filter: { tags: ['вода'] } });
  await h.call('POST', '/tags/rename', { tag: 'вода', label: 'Реки' });
  let own = await h.own(); assert.deepEqual([own[0].count, own[0].query.filter.tags, own[1].query.filter.tags], [1, ['реки'], ['реки']]);
  await h.call('POST', '/tags/remove', { tag: 'реки' }); own = await h.own(); assert.deepEqual([own[0].count, own[0].query.filter.tags, own[0].books], [0, ['реки'], []]);
});

test('десять полок на 6581 книге почти не замедляют главный экран, а без перемен он не пересылается', async t => {
  const h = await setup(t);
  await h.lib.write(async (db, run) => { for (let i = 0; i < 6578; i++) await run(`INSERT INTO books(sha,text_sha,title,title_ru,author,author_ru,format,kind,folder,year,section,description,shelf,pages,needs_ocr,chapters_json,added_at)
    VALUES(?,?,?,'',?,'','pdf','','',?,?,'','history',?,0,'[]','2026-12-31')`, ['x' + i, 'x', 'ספר ' + i, 'מחבר ' + i % 900, String(1990 + i % 36), ['industry', 'society', 'other'][i % 3], i % 400 + 1]); });
  const time = async () => { let best = Infinity; for (let i = 0; i < 5; i++) { const at = performance.now(); await h.call('GET', '/home'); best = Math.min(best, performance.now() - at); } return best; };
  await time(); const before = await time();
  for (let i = 0; i < 10; i++) await h.save('п' + i, { filter: { section: ['industry'], from: 1990 + i, author: 'מחבר ' + i }, sort: 'new' });
  const after = await time(); assert.ok(after - before < 100, `${before.toFixed(0)} → ${after.toFixed(0)} ms`);
  const tag = (await h.call('GET', '/home')).headers.get('etag');
  const again = await fetch(h.base + '/api/me/library/home', { headers: { 'x-test-user': 'u1', 'if-none-match': tag } }); assert.equal(again.status, 304);
});
