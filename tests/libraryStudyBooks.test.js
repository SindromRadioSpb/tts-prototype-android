'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, page, book } = require('./helpers/libraryFixture.cjs');

const A = sha('a'), API = '/study';
async function setup(t) {
  let ms = Date.now() - 6 * 3600e3;
  const h = await serve(t, { now: () => new Date(ms).toISOString() }), lib = await h.store.open('owner');
  await lib.putBook(book({ id: 'a', titleRu: 'Книга', authorRu: 'Автор', list: [page(0, 'שלום עולם')] }));
  await h.api.plan.orderBook('owner', A);
  const o = await h.api.plan.nextFor('owner');
  const text = { title: 'Книга, с. 1', text_key: 'studybook:' + o.order_id, rows: [{ order_index: 0, hebrew_plain: 'שלום עולם' }, { order_index: 1, hebrew_plain: 'שלום' }] };
  await h.api.plan.complete('owner', o.order_id, { payload: { text }, rows: 2, fixed: 0, skipped: [], terms: [] });
  return { ...h, id: o.order_id, at: x => new Date(ms + x * 60e3).toISOString(), pass: x => { ms += x * 60e3; } };
}

test('готовая часть открывается владельцу и не меняется; чужому её нет', async t => {
  const h = await setup(t), url = `${API}/parts/${h.id}`;
  const list = (await h.call('owner', 'GET', API)).body.books;
  assert.deepEqual(list.map(b => [b.titleRu, b.ready, b.rows, b.percent]), [['Книга', 1, 2, 100]]);
  assert.equal((await h.call('owner', 'GET', API + '/' + A)).body.course.parts[0].orderId, h.id);
  const r = await h.call('owner', 'GET', url);
  assert.equal(r.body.library.texts[0].text_key, 'studybook:' + h.id);
  const tag = r.headers.get('etag'); assert.match(tag, /^"[0-9a-f]{64}"$/);
  assert.equal((await h.call('owner', 'GET', url, undefined, { headers: { 'if-none-match': tag } })).status, 304);
  assert.deepEqual((await h.call('u1', 'GET', API)).body.books, []);
  for (const [m, tail, body] of [['GET', ''], ['GET', '/marks'], ['PUT', '/marks', { marks: [] }], ['PUT', '/place', { row: 1, rows: 2, at: h.at(0) }]])
    assert.equal((await h.call('u1', m, url + tail, body)).status, 404, m + tail);
  assert.equal((await h.call(null, 'GET', API)).status, 401);
});

test('место и заметки: позднее побеждает, удалённое не возвращается', async t => {
  const h = await setup(t), url = `${API}/parts/${h.id}`;
  const place = async (row, at) => (await h.call('owner', 'PUT', url + '/place', { row, rows: 2, at })).body.place.row;
  assert.equal(await place(2, h.at(-1)), 2); assert.equal(await place(0, h.at(-5)), 2); assert.equal(await place(1, h.at(0)), 1);
  const put = async (...marks) => h.call('owner', 'PUT', url + '/marks', { marks });
  const note = (body, at, extra) => ({ row: 1, kind: 'note', body, at, ...extra });
  await put(note('первая', h.at(-10)), { row: 0, kind: 'bookmark', at: h.at(-10) });
  await put(note('', h.at(-5), { deleted: true }));
  const got = (await put(note('старая с другого устройства', h.at(-7)))).body.marks;
  assert.deepEqual(got.map(m => [m.row, m.kind, m.body, m.deleted]), [[0, 'bookmark', '', false], [1, 'note', '', true]]);
  assert.equal((await put(note('часы спешат', h.at(600)))).body.marks[1].at, h.at(0));
  for (const m of [note('x', 'никогда'), note('x', h.at(0), { row: 2 }), note('x', h.at(0), { kind: 'flag' }), note('x'.repeat(20001), h.at(0)), null])
    assert.equal((await put(m)).status, 400);
});

test('книга ушла с полки — уроки остались; библиотека удалена — удалены и они', async t => {
  const h = await setup(t);
  assert.equal((await h.call('owner', 'DELETE', '/books/' + A)).status, 200);
  assert.equal((await h.call('owner', 'GET', `${API}/parts/${h.id}`)).status, 200);
  assert.equal((await h.call('owner', 'DELETE', '', { confirm: 'DELETE' })).status, 200);
  assert.deepEqual((await h.call('owner', 'GET', API)).body.books, []);
  for (const table of ['library_lessons', 'library_lesson_marks', 'library_portions']) assert.equal((await h.all('SELECT * FROM ' + table)).length, 0, table);
});

test('список не читает сами уроки', async t => {
  const h = await setup(t);
  await h.run("UPDATE library_lessons SET payload=x'00'");
  assert.equal((await h.call('owner', 'GET', API)).body.books.length, 1);
});
