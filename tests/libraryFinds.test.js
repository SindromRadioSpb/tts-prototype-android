'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, page, book } = require('./helpers/libraryFixture.cjs');

const TEXT = 'בַּבֹּקֶר הַהוּא יָצָאתִי מִן הַבַּיִת. הרחוב היה ריק, ורק מוכר העיתונים עמד בפינה.\nאמרתי לו שלום 👩‍🚀 והלכתי.';
async function setup(t) {
  let at = Date.parse('2026-12-31T10:00:00.000Z');
  const now = () => new Date(at++).toISOString(), h = await serve(t, { now }), lib = await h.store.open('u1');
  const pages = (...texts) => texts.map((x, n) => page(n, x, { chapter: n ? 'שער שני' : 'שער ראשון' }));
  await lib.putBook(book({ id: 'a', title: 'ספר א', titleRu: 'Книга А', list: pages('עמוד ראשון', TEXT, 'עמוד שלישי') }));
  await lib.putBook(book({ id: 'b', title: 'ספר ב', titleRu: 'Книга Б', author: '', authorRu: '' }));
  const save = async (word, extra = {}) => { const start = TEXT.indexOf(word); return (await h.call('u1', 'POST', '/finds', { sha: sha('a'), n: 1, start, end: start + word.length, ...extra })).body; };
  return { ...h, lib, pages, save, list: async (body = {}, user) => (await h.call(user || 'u1', 'POST', '/finds/list', body)).body, place: async id => (await h.call('u1', 'GET', `/finds/${id}/place`)).body };
}

test('цитату берёт сервер со своей страницы, с огласовками и источником', async t => {
  const h = await setup(t), { find, already } = await h.save('הַהוּא יָצָאתִי', { note: '  начало ' });
  assert.equal(already, false); assert.deepEqual([find.quote, find.note, find.n, find.printed, find.chapter, find.titleRu, find.author, find.year, find.format, find.here], ['הַהוּא יָצָאתִי', 'начало', 1, '2', 'שער שני', 'Книга А', 'פלוני', '1970', 'pdf', true]);
  const spaces = await h.save(' הרחוב היה ריק, '); assert.equal(spaces.find.quote, 'הרחוב היה ריק,');
  const cut = TEXT.indexOf('👩') + 1;
  const r = (await h.call('u1', 'POST', '/finds', { sha: sha('a'), n: 1, start: cut, end: cut + 1 })).body; assert.ok(r.find.quote.isWellFormed()); assert.ok(r.find.quote.startsWith('👩'));
  const whole = (await h.call('u1', 'POST', '/finds', { sha: sha('a'), n: 2 })).body.find; assert.deepEqual([whole.quote, whole.start, whole.end, whole.n], ['', null, null, 2]);
  for (const bad of [{ sha: sha('a'), n: 9 }, { sha: sha('a'), n: 1, start: 5, end: 5 }, { sha: sha('a'), n: 1, start: 0, end: 99999 }, { sha: sha('a'), n: 'x' }, { sha: sha('a'), n: 1, start: 0 }, { sha: sha('a'), n: 1, note: 'я'.repeat(2001) }]) assert.equal((await h.call('u1', 'POST', '/finds', bad)).body.error, 'FIND_INVALID', JSON.stringify(bad).slice(0, 80));
  assert.equal((await h.call('u1', 'POST', '/finds', { sha: sha('z'), n: 0 })).body.error, 'BOOK_NOT_FOUND');
});

test('длинная цитата сокращается по слову и говорит об этом', async t => {
  const h = await setup(t), long = 'מילה ארוכה '.repeat(80); await h.lib.putBook(book({ id: 'd', list: [page(0, long)] }));
  const { find, cut } = (await h.call('u1', 'POST', '/finds', { sha: sha('d'), n: 0, start: 0, end: long.length })).body;
  assert.equal(cut, true); assert.ok(find.quote.length <= 600 && find.quote.length > 580); assert.match(find.quote, /(מילה|ארוכה)$/); assert.equal(find.end, find.quote.length);
});

test('тот же отрывок второй раз не появляется, прежняя пометка цела', async t => {
  const h = await setup(t), a = await h.save('הרחוב', { note: 'моё' }), b = await h.save('הרחוב', { note: 'другое' });
  assert.deepEqual([b.already, b.find.id, b.find.note], [true, a.find.id, 'моё']); assert.equal((await h.list()).total, 1);
  assert.equal((await h.call('u1', 'PUT', '/finds/' + a.find.id, { note: 'новое' })).body.find.note, 'новое');
});

test('список: по цитате без огласовок, по пометке, по одной книге, по порядку', async t => {
  const h = await setup(t); await h.save('הַהוּא יָצָאתִי'); await h.save('שלום', { note: 'Приветствие' }); await h.call('u1', 'POST', '/finds', { sha: sha('b'), n: 0 });
  const quotes = async body => (await h.list(body)).finds.map(f => f.quote || f.titleRu);
  assert.deepEqual(await quotes(), ['Книга Б', 'שלום', 'הַהוּא יָצָאתִי']); assert.deepEqual(await quotes({ text: 'ההוא יצאתי' }), ['הַהוּא יָצָאתִי']); assert.deepEqual(await quotes({ text: 'приветст' }), ['שלום']);
  assert.deepEqual(await quotes({ sha: sha('b') }), ['Книга Б']); assert.deepEqual(await quotes({ sort: 'book' }), ['הַהוּא יָצָאתִי', 'שלום', 'Книга Б']);
  const all = await h.list(); assert.deepEqual(all.books.map(b => [b.titleRu, b.n]), [['Книга А', 2], ['Книга Б', 1]]);
  for (let n = 0; n < 45; n++) await h.run(`INSERT INTO library_finds(id,user_id,sha,n,text_sha,created_at,updated_at) VALUES('x${n}','u1','${sha('c')}',${n},'','2020','2020')`);
  const one = await h.list(); assert.deepEqual([one.total, one.finds.length, (await h.list({ offset: 40 })).finds.length], [48, 40, 8]);
  const home = (await h.call('u1', 'GET', '/home')).body.finds; assert.deepEqual([home.total, home.last.length, home.last[0].titleRu], [48, 3, 'Книга Б']);
});

test('текст обновился: место находится по цитате, не нашлось — прежняя страница и честный ответ', async t => {
  const h = await setup(t), { find } = await h.save('יָצָאתִי מִן הַבַּיִת'), lost = (await h.save('מוכר העיתונים')).find;
  assert.deepEqual(await h.place(find.id).then(({ ok, ...p }) => p), { sha: sha('a'), n: 1, start: find.start, end: find.end, moved: false, lost: false, here: true });
  await h.lib.putBook(book({ id: 'a', list: h.pages('חדש', 'עוד', 'כאן: יצאתי  מן\nהבית, וזהו') }));
  const p = await h.place(find.id); assert.deepEqual([p.n, p.moved, p.lost], [2, true, false]); assert.equal('כאן: יצאתי  מן\nהבית, וזהו'.slice(p.start, p.end), 'יצאתי  מן\nהבית');
  assert.equal((await h.place(find.id)).moved, false, 'the new place is remembered'); assert.equal((await h.list()).finds.find(f => f.id === find.id).quote, 'יָצָאתִי מִן הַבַּיִת');
  const gone = await h.place(lost.id); assert.deepEqual([gone.n, gone.start, gone.lost], [1, null, true]);
  await h.lib.dropBooks([sha('a')]); const away = await h.place(find.id); assert.deepEqual([away.here, away.lost], [false, true]); assert.equal((await h.list()).finds.find(f => f.id === find.id).here, false);
});

test('файл заменили: находка переходит к новому; старый ещё лежит рядом — остаётся с ним', async t => {
  const h = await setup(t), { find } = await h.save('הרחוב');
  await h.api.finds.replace('u1', [[sha('a'), sha('b')]], new Set()); assert.equal((await h.list()).finds[0].sha, sha('a'));
  await h.api.finds.replace('u1', [[sha('a'), sha('b')]], new Set([sha('a')])); const [f] = (await h.list()).finds; assert.deepEqual([f.id, f.sha, f.titleRu], [find.id, sha('b'), 'Книга Б']);
});

test('удаление возвращается целиком; чужое не видно и не трогается', async t => {
  const h = await setup(t), { find } = await h.save('הרחוב', { note: 'моё' });
  for (const [m, u, b] of [['PUT', '', { note: 'x' }], ['DELETE', '', {}], ['GET', '/place', null]]) assert.equal((await h.call('u2', m, '/finds/' + find.id + u, b)).status, 404);
  assert.equal((await h.list({}, 'u2')).total, 0);
  const gone = (await h.call('u1', 'DELETE', '/finds/' + find.id)).body.find; assert.equal((await h.list()).total, 0);
  await h.call('u1', 'POST', '/finds/back', { find: gone }); await h.call('u1', 'POST', '/finds/back', { find: gone }); const [back] = (await h.list()).finds; assert.deepEqual(back, find); assert.equal((await h.list()).total, 1);
  assert.equal((await h.call('u2', 'POST', '/finds/back', { find: gone })).body.error, 'FIND_INVALID'); assert.equal((await h.call('u1', 'POST', '/finds/back', { find: { id: 'x' } })).body.error, 'FIND_INVALID');
});

test('«Удалить все книги» и отзыв согласия стирают цитаты, метки остаются; пять тысяч — предел', async t => {
  const h = await setup(t); await h.save('הרחוב'); await h.call('u1', 'PUT', `/books/${sha('a')}/tags`, { label: '★', on: true });
  await h.run(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<4999) INSERT INTO library_finds(id,user_id,sha,n,text_sha,created_at,updated_at) SELECT 'y'||i,'u1','q',i,'','2020','2020' FROM n`);
  assert.equal((await h.save('שלום')).error, 'FINDS_FULL'); assert.equal((await h.save('הרחוב')).already, true);
  await h.call('u1', 'DELETE', '', { confirm: 'DELETE' }); assert.equal((await h.list()).total, 0); assert.equal((await h.all('SELECT * FROM library_marks')).length, 1);
});

test('место из поиска сохраняется предложением, а не одним словом', async t => {
  const h = await setup(t), { find } = await h.save('מוכר', { around: true }); assert.equal(find.quote, 'הרחוב היה ריק, ורק מוכר העיתונים עמד בפינה.');
  const first = await h.save('יָצָאתִי', { around: true }); assert.equal(first.find.quote, 'בַּבֹּקֶר הַהוּא יָצָאתִי מִן הַבַּיִת.');
  const long = 'מילה '.repeat(300) + 'יעד ' + 'מילה '.repeat(300); await h.lib.putBook(book({ id: 'e', list: [page(0, long)] }));
  const start = long.indexOf('יעד'), r = (await h.call('u1', 'POST', '/finds', { sha: sha('e'), n: 0, start, end: start + 3, around: true })).body; assert.ok(r.find.quote.length <= 600 && r.find.quote.includes('יעד') && /^מילה .* מילה$/.test(r.find.quote)); assert.equal(r.cut, false);
});
