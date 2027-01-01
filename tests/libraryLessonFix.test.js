'use strict';
// «Исправить урок»: the same lesson in a new edition, read all the while, with the place and the marks on their rows.
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, page, book } = require('./helpers/libraryFixture.cjs');
const { mountDotRoutes } = require('../mylibrary/dotRoutes');
const { mapRows } = require('../mylibrary/lessonFixes');

const A = sha('a'), B = sha('b'), REVIEW = { note: 'Сверил со страницей и перечитал' };
const HE = { 'שלום עולם': 'שָׁלוֹם עוֹלָם', 'מה שלומך': 'מַה שְּׁלוֹמְךָ', 'תודה רבה': 'תּוֹדָה רַבָּה', 'לילה טוב': 'לַיְלָה טוֹב' }, LINES = Object.keys(HE);
const gloss = he => he.split(' ').map((_, i) => ({ gloss: 'слово ' + 'абвгдежз'[i] }));
const row = (src, he = LINES[src[0]], extra = {}) => ({ src, he_plain: he, he_niqqud: he.split(' ').map((w, i) => HE[he]?.split(' ')[i] || w[0] + 'ָ' + w.slice(1)).join(' '), translit: 'x', translit_ru: 'х', ru: 'перевод ' + src[0], glosses: gloss(he), ...extra });

async function world(t, { pages = [page(0, LINES.join('\n'))], id = 'a' } = {}) {
  let ms = Date.now() - 6 * 3600e3;
  const now = () => new Date(ms).toISOString(), h = await serve(t, { now }), lib = await h.store.open('owner');
  await lib.putBook(book({ id, titleRu: 'Книга', list: pages }));
  mountDotRoutes(h.app, { ...h.api, db: () => h.db, artifacts: h.artifacts, now, task: { meta: () => ({}) },
    editorAuth: { resolve: async req => req.get('authorization') === 'Bearer dot' ? { kind: 'editor', via: 'bearer', owner_id: 'owner' } : null } });
  const dot = (url, body) => h.call(null, 'POST', '/api/news/editor/library-orders' + url, body || {}, { headers: { authorization: 'Bearer dot' } });
  const w = { ...h, lib, dot, pass: x => { ms += x * 3600e3; }, plan: h.api.plan,
    next: async () => (await dot('/next')).body.order,
    send: (o, from, to, rows, skipped) => dot(`/${o.order_id}/parts`, { src_from: from, src_to: to, rows, ...(skipped ? { skipped } : {}) }),
    finish: (o, note = REVIEW.note) => dot(`/${o.order_id}/finish`, { review: { note } }),
    ask: (o, body = {}, user = 'owner') => h.call(user, 'POST', `/study/parts/${o.order_id}/fix`, body),
    part: async (o, n = 0) => (await h.api.plan.contents('owner', A)).parts[n],
    text: async o => (await h.call('owner', 'GET', `/study/parts/${o.order_id}`)).body.library.texts[0],
    marks: async o => (await h.call('owner', 'GET', `/study/parts/${o.order_id}/marks`)).body,
    put: (o, marks, tag) => h.call('owner', 'PUT', `/study/parts/${o.order_id}/marks`, { marks, tag }) };
  await h.api.plan.orderBook('owner', sha(id));
  return w;
}
async function ready(t, options) {
  const w = await world(t, options), o = await w.next();
  const r = await w.send(o, 0, 3, LINES.map((_, i) => row([i])));
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal((await w.finish(o)).status, 200);
  return { w, o };
}
const words = text => text.rows.map(r => r.hebrew_plain);

test('связь строк: та же, разделённая, объединённая, исключённая', () => {
  assert.deepEqual(mapRows([[0], [1], [2]], [[0], [1], [2]]), [0, 1, 2]);
  assert.deepEqual(mapRows([[0], [1]], [[0], [1], [1], [1]]), [0, 1]);
  assert.deepEqual(mapRows([[0], [1], [2]], [[0, 1], [2]]), [0, 0, 1]);
  assert.deepEqual(mapRows([[0], [0], [0], [1]], [[0], [0], [0], [1]]), [0, 1, 2, 3]);
  assert.deepEqual(mapRows([[0], [1], [2]], [[0], [2]]), [0, 1, 1]);
  assert.deepEqual(mapRows([[0], [1]], [[0]]), [0, 0], 'после последней строки ничего нет: остаётся на последней');
});

test('исправление: dot получает просьбу и готовые строки, присылает только изменённое; урок всё время открыт', async t => {
  const { w, o } = await ready(t), before = await w.text(o);
  const asked = await w.ask(o, { wish: ' Имя переведено\nневерно ', row: 1 });
  assert.equal(asked.status, 200, JSON.stringify(asked.body)); assert.equal(asked.body.fix.status, 'queued');
  let p = await w.part(o);
  assert.deepEqual([p.status, p.rows, p.fix.status], ['ready', 4, 'queued']);
  assert.deepEqual(words(await w.text(o)), LINES);
  const again = await w.next();
  assert.equal(again.order_id, o.order_id); assert.equal(again.fix.wish, 'Имя переведено неверно'); assert.equal(again.fix.row, 1);
  assert.deepEqual(again.fix.rows.map(r => [r.src, r.he_plain, r.ru, r.glosses.length]), LINES.map((x, i) => [[i], x, 'перевод ' + i, 2]));
  assert.deepEqual(again.lines.map(l => l.text), LINES); assert.ok(!again.missing_ranges);
  assert.equal((await w.part(o)).fix.status, 'taken');
  assert.deepEqual(words(await w.text(o)), LINES, 'пока dot работает, урок прежний');
  await w.send(o, 1, 1, [row([1], 'מה שלומך', { ru: 'Как поживаешь' })]);
  assert.equal((await w.finish(o, 'Исправил перевод второй строки')).status, 200);
  p = await w.part(o);
  assert.deepEqual([p.status, p.fix.status, p.fix.answer, p.fix.changed, p.fix.back, p.fix.undone], ['ready', 'done', 'Исправил перевод второй строки', 1, true, false]);
  const after = await w.text(o);
  assert.deepEqual(after.rows.map(r => r.russian), ['перевод 0', 'Как поживаешь', 'перевод 2', 'перевод 3']);
  assert.equal(after.text_key, before.text_key); assert.notEqual(after.source_meta.study_book.tag, before.source_meta.study_book.tag);
  assert.equal((await w.plan.contents('owner', A)).parts.length, 1, 'второго урока нет'); assert.equal(await w.next(), null);
});

test('место, заметки и закладки переходят на свои строки; «Вернуть» возвращает и текст, и отметки', async t => {
  const { w, o } = await ready(t), at = new Date(Date.now() - 7 * 3600e3).toISOString();
  await w.put(o, [{ row: 0, kind: 'note', body: 'первая', at }, { row: 1, kind: 'note', body: 'вторая', at }, { row: 2, kind: 'bookmark', body: '', at }, { row: 3, kind: 'note', body: 'четвёртая', at }]);
  await w.call('owner', 'PUT', `/study/parts/${o.order_id}/place`, { row: 3, rows: 4, at });
  await w.ask(o); await w.next();
  // 0 and 1 become one row, 2 becomes two, 3 is left out.
  await w.send(o, 0, 3, [row([0, 1], 'שלום עולם מה שלומך'), row([2], 'תודה', { fixed: 'две фразы' }), row([2], 'רבה', { fixed: 'две фразы' })], [{ src: [3], reason: 'Колонтитул' }]);
  const done = await w.finish(o); assert.equal(done.status, 200, JSON.stringify(done.body));
  const list = m => m.marks.filter(x => !x.deleted).map(x => [x.row, x.kind, x.body]);
  let m = await w.marks(o);
  assert.deepEqual(list(m), [[0, 'note', 'первая\n\nвторая'], [1, 'bookmark', ''], [2, 'note', 'четвёртая']]);
  assert.equal(m.place.row, 2); assert.equal((await w.part(o)).progress, 75);
  const back = await w.call('owner', 'POST', `/study/parts/${o.order_id}/fix/swap`);
  assert.equal(back.status, 200, JSON.stringify(back.body)); assert.equal(back.body.fix.undone, true);
  assert.deepEqual(words(await w.text(o)), LINES); m = await w.marks(o);
  assert.equal(m.place.row, 3); assert.ok(list(m).some(x => x[2] === 'первая\n\nвторая'));
  const forth = await w.call('owner', 'POST', `/study/parts/${o.order_id}/fix/swap`);
  assert.equal(forth.body.fix.undone, false); assert.equal((await w.text(o)).rows.length, 3);
});

test('отметки со старой копии приходят с её меткой и встают на новые строки', async t => {
  const { w, o } = await ready(t), old = (await w.marks(o)).tag;
  await w.ask(o); await w.next(); await w.send(o, 0, 1, [row([0, 1], 'שלום עולם מה שלומך')]); await w.finish(o);
  const at = new Date(Date.now() - 6 * 3600e3).toISOString();
  assert.equal((await w.put(o, [{ row: 3, kind: 'note', body: 'без сети', at }], old)).status, 200);
  await w.call('owner', 'PUT', `/study/parts/${o.order_id}/place`, { row: 4, rows: 4, at, tag: old });
  const m = await w.marks(o);
  assert.deepEqual(m.marks.map(x => [x.row, x.body]), [[2, 'без сети']]); assert.equal(m.place.row, 3); assert.notEqual(m.tag, old);
  const moved = (await w.call('owner', 'GET', `/study/parts/${o.order_id}?from=${old}`)).body;
  assert.deepEqual(moved.map, [0, 0, 1, 2]);
  assert.equal((await w.put(o, [{ row: 0, kind: 'note', body: 'x', at }], 'f'.repeat(64))).status, 409);
});

test('dot не нашёл ошибок: новой редакции нет, ответ виден', async t => {
  const { w, o } = await ready(t), tag = (await w.marks(o)).tag;
  await w.ask(o, { wish: 'проверь' }); await w.next();
  assert.equal((await w.finish(o, 'Проверил все строки, ошибок нет')).status, 200);
  const { fix } = await w.part(o);
  assert.deepEqual([fix.status, fix.answer, fix.changed, fix.back], ['done', 'Проверил все строки, ошибок нет', 0, false]);
  assert.equal((await w.marks(o)).tag, tag);
  assert.equal((await w.call('owner', 'POST', `/study/parts/${o.order_id}/fix/swap`)).status, 409);
});

test('отменить, отказ dot и повтор: готовый урок цел', async t => {
  const { w, o } = await ready(t);
  await w.ask(o);
  const off = await w.call('owner', 'DELETE', `/study/parts/${o.order_id}/fix`);
  assert.equal(off.status, 200); assert.equal(off.body.fix, null); assert.equal(await w.next(), null);
  await w.ask(o); await w.next();
  assert.equal((await w.call('owner', 'DELETE', `/study/parts/${o.order_id}/fix`)).status, 409, 'взятое не отменяется');
  await w.dot(`/${o.order_id}/fail`, { reason: 'Страница не читается' });
  let p = await w.part(o);
  assert.deepEqual([p.status, p.fix.status, p.fix.reason], ['ready', 'failed', 'Страница не читается']); assert.deepEqual(words(await w.text(o)), LINES);
  assert.equal((await w.ask(o, { wish: 'ещё раз' })).body.fix.status, 'queued');
  assert.equal((await w.next()).fix.wish, 'ещё раз');
});

test('«Остановить» и уход книги из библиотеки не стирают готовый урок; библиотеку удалили — исчезает всё', async t => {
  const { w, o } = await ready(t);
  await w.ask(o); await w.plan.stop('owner', A);
  assert.equal((await w.part(o)).status, 'ready'); assert.deepEqual(words(await w.text(o)), LINES);
  assert.equal((await w.next()).order_id, o.order_id, 'исправление просили отдельно: оно не снято');
  w.pass(5);
  await w.plan.forget('owner', A);
  assert.equal((await w.part(o)).status, 'ready'); assert.deepEqual(words(await w.text(o)), LINES); assert.equal((await w.part(o)).fix, null);
  await w.plan.forget('owner');
  for (const name of ['library_lessons', 'library_lesson_versions', 'library_lesson_fixes', 'library_lesson_marks']) assert.deepEqual(await w.all('SELECT * FROM ' + name), [], name);
});

test('исправление раньше новых частей; прогноз и проценты книги от него не меняются', async t => {
  const pages = Array.from({ length: 30 }, (_, n) => page(n, LINES.join('\n'))), w = await world(t, { pages });
  const o = await w.next();
  for (let from = 0; from < o.lines.length; from += 40) { const to = Math.min(o.lines.length, from + 40) - 1; await w.send(o, from, to, o.lines.slice(from, to + 1).map(l => row([l.i], l.text))); }
  assert.equal((await w.finish(o)).status, 200);
  const was = await w.plan.contents('owner', A), stamp = await w.all('SELECT finished_at FROM library_portions');
  w.pass(1); await w.ask(o);
  const c = await w.plan.contents('owner', A);
  assert.deepEqual([c.percent, c.status, c.fixing], [was.percent, 'active', true]);
  assert.equal((await w.next()).order_id, o.order_id);
  await w.send(o, 0, 0, [row([0], LINES[0], { ru: 'Здравствуй, мир' })]); await w.finish(o);
  assert.deepEqual(await w.all('SELECT finished_at FROM library_portions WHERE order_id=?', [o.order_id]), stamp);
  assert.notEqual((await w.next()).order_id, o.order_id);
});

test('чужой урок, чужая строка, длинная просьба и книга без файла', async t => {
  const { w, o } = await ready(t);
  assert.equal((await w.ask(o, {}, 'u1')).status, 404); assert.equal((await w.ask({ order_id: 'нет' })).status, 404);
  assert.equal((await w.ask(o, { row: 4 })).status, 400);
  await w.ask(o, { wish: 'я'.repeat(900) }); assert.equal((await w.next()).fix.wish.length, 500);
});

test('потерянная строка книги не даёт завершить исправление, урок прежний', async t => {
  const { w, o } = await ready(t);
  await w.ask(o); await w.next(); await w.send(o, 0, 1, [row([0, 1], 'שלום עולם מה שלומך')]); await w.send(o, 0, 0, [row([0])]);
  const r = await w.finish(o);
  assert.deepEqual([r.body.error, r.body.missing_ranges], ['SOURCE_LOST', [[1, 1]]]); assert.deepEqual(words(await w.text(o)), LINES);
});
