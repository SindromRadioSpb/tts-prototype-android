'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, book } = require('./helpers/libraryFixture.cjs');
const { createMarks, tagKey } = require('../mylibrary/marks');

const IDS = 'abcdef'.split('');
async function setup(t, options) {
  const h = await serve(t, options), lib = await h.store.open('u1');
  for (const id of IDS) await lib.putBook(book({ id, title: 'ספר ' + id, section: id < 'd' ? 'industry' : 'society' }));
  const call = async (method, url, body, user = 'u1') => (await h.call(user, method, url, body)), post = async (url, body, user) => (await call('POST', url, body, user)).body;
  const tag = async (id, label, on = true, user) => (await call('PUT', `/books/${sha(id)}/tags`, { label, on }, user));
  const having = async (tags, user) => (await post('/books/list', { filter: { tags } }, user)).books.map(b => b.sha[0]).join('');
  return { ...h, lib, post, tag, having, tags: async user => (await call('GET', '/tags', null, user)).body.tags };
}

test('регистр, пробелы и ё не создают второй тег; знаки, эмодзи и иврит проходят туда и обратно', async t => {
  const h = await setup(t);
  assert.deepEqual((await h.tag('a', 'Ёлка  зимой')).body.tags, ['Ёлка зимой']); await h.tag('b', ' елка ЗИМОЙ ');
  assert.deepEqual(await h.tags(), [{ tag: 'елка зимой', label: 'Ёлка зимой', n: 2 }]);
  for (const label of ['a/b&c#💧', 'מים ואדמה', '100%', '"кавычки"']) { const r = await h.tag('c', label); assert.ok(r.body.tags.includes(label), label); assert.equal(await h.having([tagKey(label)]), 'c', label); }
  assert.equal(tagKey('#курсовая'), 'курсовая');
  for (const bad of ['', '   ', '#', 5, null, 'я'.repeat(41)]) assert.equal((await h.tag('a', bad)).body.error, 'TAG_INVALID', String(bad));
  const line = (await h.post('/books/list', {})).books[0]; assert.deepEqual([line.star, line.tags], [false, ['Ёлка зимой']]);
  await h.tag('a', '★'); const { book: open } = (await h.call('u1', 'GET', '/books/' + sha('a'))).body; assert.deepEqual([open.star, open.tags], [true, ['Ёлка зимой']]);
  assert.equal((await h.tag('z', 'x')).status, 404);
});

test('пределы: 30 тегов у книги и 300 у человека, прежние целы', async t => {
  const h = await setup(t);
  for (let i = 0; i < 30; i++) assert.equal((await h.tag('a', 'т' + i)).status, 200);
  assert.equal((await h.tag('a', 'лишний')).body.error, 'TAGS_FULL'); assert.equal((await h.tag('a', '★')).status, 200, 'the star is not one of them'); assert.equal((await h.tag('a', 'т5')).status, 200);
  await h.run(`WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i+1 FROM n WHERE i<369) INSERT INTO library_tags(user_id,tag,label,created_at) SELECT 'u1','к'||i,'к'||i,'' FROM n`);
  await h.run(`WITH RECURSIVE n(i) AS (SELECT 100 UNION ALL SELECT i+1 FROM n WHERE i<369) INSERT INTO library_marks(user_id,sha,tag,at) SELECT 'u1',substr('bcdef',1+i%5,1)||i,'к'||i,'' FROM n`);
  assert.equal((await h.tag('b', 'новый')).body.error, 'TAGS_FULL'); assert.equal((await h.tag('b', 'т5')).status, 200);
});

test('отметить все: отмена убирает только поставленное этим нажатием', async t => {
  const h = await setup(t);
  await h.tag('a', 'курс');
  const all = await h.post('/marks/all', { filter: { section: ['industry'] }, label: 'Курс', on: true });
  assert.equal(all.changed, 2); assert.equal(await h.having(['курс']), 'abc');
  await h.tag('b', 'курс');   // by hand, from another device, after the press
  assert.equal((await h.post('/marks/undo', { act: all.act }, 'u2')).changed, 0);
  assert.equal((await h.post('/marks/undo', { act: all.act })).changed, 1); assert.equal(await h.having(['курс']), 'ab');
  assert.equal((await h.post('/marks/undo', { act: all.act })).changed, 0); assert.equal(await h.having(['курс']), 'ab');
});

test('снять со всех и вернуть; два нажатия сразу ставят по одному разу', async t => {
  const h = await setup(t);
  const both = await Promise.all([1, 2].map(() => h.post('/marks/all', { label: 'два', on: true }))); assert.equal(both[0].changed + both[1].changed, 6);
  const off = await h.post('/marks/all', { filter: { section: ['society'] }, label: 'два', on: false });
  assert.equal(off.changed, 3); assert.equal(await h.having(['два']), 'abc');
  await h.tag('d', 'два'); assert.equal((await h.post('/marks/undo', { act: off.act })).changed, 2); assert.equal(await h.having(['два']), 'abcdef');
  assert.equal((await h.post('/marks/undo', { act: off.act })).changed, 0);
});

test('отметить все найденные словом', async t => {
  const h = await setup(t);
  await h.lib.putBook(book({ id: 'a', title: 'מיוחד', section: 'industry' })); await h.lib.putBook(book({ id: 'd', title: 'מיוחד', section: 'society' }));
  assert.equal((await h.post('/marks/all', { q: 'מיוחד', lang: 'ru', filter: { section: ['society'] }, label: '★', on: true })).changed, 1); assert.equal(await h.having(['★']), 'd');
  const [hit] = (await h.post('/search', { q: 'מיוחד', filter: { tags: ['★'] } })).hits; assert.deepEqual([hit.sha, hit.star, hit.tags], [sha('d'), true, []]);
});

test('переименование, объединение и удаление тега', async t => {
  const h = await setup(t);
  await h.tag('a', 'вода'); await h.tag('b', 'вода'); await h.tag('b', 'Реки'); await h.tag('c', 'реки');
  assert.equal((await h.call('u1', 'POST', '/tags/rename', { tag: 'вода', label: 'Вода' })).status, 200); assert.deepEqual((await h.tags()).map(x => [x.label, x.n]), [['Вода', 2], ['Реки', 2]]);
  await h.post('/tags/rename', { tag: 'вода', label: 'реки' }); assert.deepEqual(await h.tags(), [{ tag: 'реки', label: 'Реки', n: 3 }]);
  assert.equal((await h.call('u1', 'POST', '/tags/rename', { tag: '★', label: 'звезда' })).body.error, 'TAG_INVALID'); assert.equal((await h.call('u1', 'POST', '/tags/rename', { tag: 'нет', label: 'x' })).body.error, 'TAG_INVALID');
  await h.tag('a', 'реки', true, 'u1'); await h.post('/tags/remove', { tag: 'реки' }); assert.deepEqual(await h.tags(), []); assert.equal(await h.having(['реки']), '');
  const r = await h.post('/books/list', { filter: { tags: ['реки'] }, facets: true }); assert.deepEqual(r.facets.tags, [{ value: 'реки', n: 0, label: 'реки' }]);
});

test('чужие метки не видны; удаление аккаунта стирает всё', async t => {
  const h = await setup(t); await (await h.store.open('u2')).putBook(book({ id: 'a' }));
  await h.tag('a', 'тайна'); assert.deepEqual(await h.tags('u2'), []); assert.equal(await h.having(['тайна'], 'u2'), '');
  assert.equal((await h.call('u1', 'PUT', `/books/${sha('a')}/tags`, { label: 'x', on: true }, { csrf: 'bad' })).status, 403);
  await h.post('/marks/all', { label: 'тайна', on: false }); await h.run("DELETE FROM users WHERE id='u1'");
  for (const table of ['library_tags', 'library_marks', 'library_marks_removed']) assert.equal((await h.all(`SELECT count(*) n FROM ${table}`))[0].n, 0, table);
});

test('замена файла: метки переходят, а если прежний есть в другой папке, остаются и у него', async t => {
  const f = await setup(t), marks = createMarks({ db: f.db });
  await marks.set('u1', sha('a'), 'вода', true); await marks.set('u1', sha('b'), 'реки', true); await marks.set('u1', sha('n'), 'вода', true);
  await marks.replace('u1', [[sha('a'), sha('n')], [sha('b'), sha('m')]], new Set([sha('a')]));
  const of = await marks.of('u1'), list = id => [...(of.get(sha(id)) || [])];
  assert.deepEqual([list('a'), list('n'), list('b'), list('m')], [[], ['вода'], ['реки'], ['реки']]);
});
