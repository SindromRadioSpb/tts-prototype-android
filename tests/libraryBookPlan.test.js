'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { people, sha, page, book } = require('./helpers/libraryFixture.cjs');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createBookPlan } = require('../mylibrary/bookPlan');

const A = sha('a'), B = sha('b'), C = sha('c');
const SENTENCE = 'הילד הלך בבוקר אל בית הספר הישן שבקצה הרחוב. ';
const text = (chars, mark = '') => (mark + SENTENCE.repeat(Math.ceil(chars / SENTENCE.length))).slice(0, chars);
const list = (pages, chars = 2000, extra = () => ({})) => Array.from({ length: pages }, (_, n) => page(n, text(chars, `עמוד ${n}. `), extra(n)));
const code = c => e => e.code === c;

async function setup(t, books = { a: list(40) }) {
  const f = await people(t);
  let ms = Date.parse('2026-12-31T10:00:00Z');
  const now = () => new Date(ms).toISOString();
  const repo = createOrdersRepo({ db: f.db, executor: 'dot', now }), lib = await f.store.open('owner');
  const put = (id, pages, extra = {}) => lib.putBook(book({ id, list: pages, title: 'ספר', titleRu: 'Книга ' + id, ...extra }));
  for (const [id, pages] of Object.entries(books)) await put(id, pages);
  const plan = createBookPlan({ db: f.db, store: f.store, artifacts: f.artifacts, repo, now });
  const portions = (s = A) => f.all('SELECT * FROM library_portions WHERE sha=? ORDER BY ordinal', [s]);
  const orders = () => f.all('SELECT * FROM assistant_orders ORDER BY created_at,rowid');
  const next = () => plan.nextFor('owner');
  const done = (o, extra = {}) => plan.complete('owner', o.order_id, { payload: { text: { rows: [] }, layers: [] }, rows: o.lines.length, fixed: 0, skipped: [], ...extra });
  const step = async extra => { const o = await next(); if (o) await done(o, extra); return o; };
  return { ...f, plan, repo, lib, put, portions, orders, next, done, step, now, pass: h => { ms += h * 3600e3; } };
}
const shaOf = async (h, o) => (await h.all('SELECT sha FROM library_portions WHERE order_id=?', [o.order_id]))[0].sha;

test('вся книга: порции подряд с первой страницы покрывают каждую страницу ровно один раз', async t => {
  const h = await setup(t);
  await h.run("INSERT INTO library_positions(user_id,sha,n,off,at) VALUES('owner',?,20,0,?)", [A, h.now()]);
  const s = await h.plan.orderBook('owner', A);
  assert.equal(s.scope, 'book'); assert.equal(s.status, 'active'); assert.equal(s.percent, 0);
  const seen = [];
  for (let o; (o = await h.step());) seen.push(...new Set(o.lines.map(l => l.page)));
  assert.deepEqual(seen, Array.from({ length: 40 }, (_, i) => i + 1));
  const end = await h.plan.contents('owner', A);
  assert.equal(end.status, 'done'); assert.equal(end.percent, 100);
  assert.deepEqual(end.parts.map(p => p.number), end.parts.map((_, i) => i + 1));
  assert.equal(end.parts[0].from, 1); assert.equal(end.parts.at(-1).to, 40);
});

test('длинная страница делится, ни один знак не потерян и не повторён', async t => {
  const one = text(30000, 'התחלה. ');
  const h = await setup(t, { a: [page(0, one), page(1, 'סוף הספר כאן. ' + SENTENCE)] });
  await h.plan.orderBook('owner', A);
  let all = '';
  for (let o; (o = await h.step());) { assert.ok(o.lines.reduce((n, l) => n + l.text.length, 0) <= 8000); all += o.lines.map(l => l.text).join(' ') + ' '; }
  assert.equal(all.replace(/\s/g, ''), (one + 'סוף הספר כאן. ' + SENTENCE).replace(/\s/g, ''));
});

test('книга в 5000 страниц: нажатие не создаёт заказов, порция появляется, когда dot её просит', async t => {
  const h = await setup(t, { a: list(5000, 300) });
  await h.plan.orderBook('owner', A);
  assert.equal((await h.orders()).length, 0);
  const o = await h.next();
  assert.equal((await h.orders()).length, 1); assert.ok(o.lines.length > 10);
  assert.equal(o.pages.from, 1); assert.equal(o.pages.to, 12);      // no more than 12 pages
});

test('ничего не пропущено: титул, оглавление, литература, английский и нераспознанная страница входят', async t => {
  const pages = [page(0, 'דן כהן'), page(1, 'תוכן העניינים\nפרק א 3'), page(2, '', { needsOcr: true }), page(3, 'Only English here.'), page(4, 'ביבליוגרפיה\nכהן, ד. (1970)'), page(5, ''), page(6, 'סוף')];
  const h = await setup(t, { a: pages });
  await h.plan.orderBook('owner', A);
  const o = await h.step();
  assert.deepEqual([...new Set(o.lines.map(l => l.page))], [1, 2, 3, 4, 5, 7]);
  assert.equal(o.lines.find(l => l.page === 3).text, null);
  assert.deepEqual([o.pages.from, o.pages.to], [1, 7]);
  assert.equal(await h.next(), null);
  assert.equal((await h.plan.contents('owner', A)).status, 'done');
});

test('книга целиком из картинок заказывается, по 12 страниц', async t => {
  const h = await setup(t, { a: list(30, 0, () => ({ text: '', needsOcr: true })) });
  assert.equal((await h.plan.volume('owner', A)).scans, 30);
  await h.plan.orderBook('owner', A);
  const o = await h.step();
  assert.ok(o.lines.length <= 12 && o.lines.every(l => l.text === null));
});

test('срочное раньше длинного: страницы, первые две части новых книг, читаемая, остальные', async t => {
  const h = await setup(t, { a: list(60), b: list(60), c: list(60) });
  await h.plan.orderBook('owner', A);
  await h.step(); await h.step(); await h.step();
  h.pass(0.1); await h.plan.orderPages('owner', B, 9, 9);
  h.pass(0.1); await h.plan.orderBook('owner', C);
  const p = await h.next(); assert.equal(await shaOf(h, p), B); assert.deepEqual([p.pages.from, p.pages.to], [10, 10]); await h.done(p);
  assert.equal(await shaOf(h, await h.step()), C); assert.equal(await shaOf(h, await h.step()), C);
  assert.equal(await shaOf(h, await h.step()), A);                 // the older one
  const [first] = await h.portions(C);
  await h.plan.place('owner', first.order_id, { row: 3, rows: 10, at: h.now() });
  assert.equal(await shaOf(h, await h.step()), C);                 // being read, one part ahead
  assert.equal(await shaOf(h, await h.step()), A);                 // now two parts are ahead of the reader
});

test('взятая порция возвращается, пока не сдана; срок продлевается', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A);
  const a = await h.next(); h.pass(5);
  const b = await h.next();
  assert.equal(b.order_id, a.order_id); assert.ok(b.lease_until > h.now());
  assert.equal((await h.portions()).length, 1);
});

test('неудачная часть не останавливает книгу, повтор возвращает именно её', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A);
  const a = await h.next();
  await h.repo.setStatus('owner', a.order_id, ['TAKEN'], 'DECLINED', { last_error: 'Страница не читается' });
  const b = await h.next();
  assert.notEqual(b.order_id, a.order_id); assert.equal(b.lines[0].page, a.lines.at(-1).page + 1);
  const c = await h.plan.contents('owner', A);
  assert.deepEqual([c.parts[0].status, c.parts[0].reason, c.parts[1].status], ['failed', 'Страница не читается', 'taken']);
  await h.done(b);
  await h.plan.retry('owner', A, a.order_id);
  assert.equal((await h.next()).order_id, a.order_id);
});

test('остановить и продолжить: взятая доделывается, новых нет, ничего не потеряно и не повторено', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A);
  await h.step();
  const held = await h.next();
  assert.equal((await h.plan.stop('owner', A)).status, 'stopped');
  assert.equal((await h.next()).order_id, held.order_id);
  await h.done(held);
  assert.equal(await h.next(), null);
  await h.plan.resume('owner', A); await h.plan.resume('owner', A);
  const seen = [];
  for (let o; (o = await h.step());) seen.push(...new Set(o.lines.map(l => l.page)));
  assert.deepEqual(seen, Array.from({ length: 40 - held.lines.at(-1).page }, (_, i) => held.lines.at(-1).page + 1 + i));
});

test('новая редакция книги: готовое остаётся, дальше режется новый текст', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A);
  const a = await h.step();
  await h.put('a', list(40).map(p => ({ ...p, text: 'מהדורה חדשה. ' + p.text })));
  const b = await h.next();
  assert.equal(b.lines[0].page, a.lines.at(-1).page + 1); assert.match(b.lines[0].text, /^מהדורה חדשה/);
  assert.equal((await h.portions()).length, 2);
});

test('страницы: длинный промежуток делится, соседние не берутся, готовое не делается дважды', async t => {
  const h = await setup(t);
  const s = await h.plan.orderPages('owner', A, 2, 11);
  assert.equal(s.scope, 'pages');
  const seen = [];
  for (let o; (o = await h.step());) seen.push(...new Set(o.lines.map(l => l.page)));
  assert.deepEqual(seen, [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  await h.plan.orderPages('owner', A, 2, 4);
  assert.equal(await h.next(), null);
  await h.plan.orderBook('owner', A);      // the whole book goes round what is already done
  const rest = [];
  for (let o; (o = await h.step());) rest.push(...new Set(o.lines.map(l => l.page)));
  assert.deepEqual(rest, [1, 2, ...Array.from({ length: 28 }, (_, i) => 13 + i)]);
  const c = await h.plan.contents('owner', A);
  assert.deepEqual(c.parts.map(p => p.from), c.parts.map(p => p.from).sort((x, y) => x - y));
  for (const [a, b] of [[-1, 2], [3, 2], [0, 40], ['1', 2]]) await assert.rejects(h.plan.orderPages('owner', A, a, b), code('PLACE_INVALID'));
});

test('пропуск dot виден с причиной; «всё равно сделать» заказывает именно эти строки', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A);
  const a = await h.next();
  await h.done(a, { skipped: [{ reason: 'Повтор обложки', lines: a.lines.slice(0, 2).map(({ page, text }) => ({ page, text })) }] });
  let c = await h.plan.contents('owner', A);
  assert.deepEqual(c.skipped, [{ orderId: a.order_id, index: 0, reason: 'Повтор обложки', from: 1, to: 1, lines: 2 }]);
  await h.plan.force('owner', A, a.order_id, 0); await h.plan.force('owner', A, a.order_id, 0);
  c = await h.plan.contents('owner', A);
  assert.deepEqual(c.skipped, []);
  const b = await h.next();
  assert.equal(b.forced, true); assert.deepEqual(b.lines.map(l => l.text), a.lines.slice(0, 2).map(l => l.text));
  await h.done(b);
  assert.equal((await h.next()).lines[0].page, a.lines.at(-1).page + 1);
});

test('прогноз только после трёх сданных частей за неделю', async t => {
  const h = await setup(t, { a: list(200) });
  await h.plan.orderBook('owner', A);
  await h.step(); h.pass(12); await h.step();
  assert.equal((await h.plan.contents('owner', A)).days, null);
  h.pass(12); await h.step();
  const c = await h.plan.contents('owner', A);
  assert.equal(c.days, 16);      // 12 of 200 pages in a day
  h.pass(24 * 8);
  assert.equal((await h.plan.contents('owner', A)).days, null);
});

test('два одновременных нажатия и две просьбы dot: одна книга, одна порция', async t => {
  const h = await setup(t);
  await Promise.all([h.plan.orderBook('owner', A), h.plan.orderBook('owner', A)]);
  const [a, b] = await Promise.all([h.next(), h.next()]);
  assert.equal(a.order_id, b.order_id); assert.equal((await h.orders()).length, 1);
});

test('книгу убрали с полки: готовое остаётся; библиотеку удалили: исчезает всё', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A);
  await h.step(); await h.next();
  await h.lib.dropBooks([A]); await h.plan.forget('owner', A);
  assert.equal(await h.next(), null);
  assert.deepEqual((await h.portions()).length, 1); assert.equal((await h.all('SELECT * FROM library_lessons')).length, 1);
  assert.equal((await h.plan.books('owner')).length, 1);
  await h.plan.forget('owner');
  for (const table of ['library_lessons', 'library_portions', 'library_courses']) assert.equal((await h.all('SELECT * FROM ' + table)).length, 0, table);
  await h.put('a', list(40)); await h.plan.orderBook('owner', A);
  assert.equal((await h.step()).lines[0].page, 1);      // the same text may be ordered again
});

test('без согласия на облачные тексты и без книги заказа нет', async t => {
  const h = await setup(t);
  await assert.rejects(h.plan.orderBook('owner', B), code('BOOK_NOT_FOUND'));
  await h.grant('owner', false);
  await assert.rejects(h.plan.orderBook('owner', A), code('CLOUD_CONSENT_REQUIRED'));
});

test('часть, которая никак не получается, откладывается с причиной и не держит остальные книги', async t => {
  const h = await setup(t, { a: list(40), b: list(3) });
  await h.plan.orderBook('owner', A);
  const a = await h.next();
  for (let i = 0; i < 4; i++) { h.pass(0.05); assert.equal((await h.next()).order_id, a.order_id); }   // the same run asks again
  await h.plan.orderPages('owner', B, 0, 0);
  h.pass(1); assert.equal((await h.next()).order_id, a.order_id);
  h.pass(1); assert.equal((await h.next()).order_id, a.order_id);
  h.pass(1); assert.equal(await shaOf(h, await h.next()), B);
  const [part] = (await h.plan.contents('owner', A)).parts;
  assert.equal(part.status, 'failed'); assert.match(part.reason, /не смог/);
});

test('остановка снимает и ту часть, которую dot бросил', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A); await h.next(); h.pass(5);
  assert.deepEqual((await h.plan.stop('owner', A)).parts, []);
  assert.equal(await h.next(), null);
  await h.plan.resume('owner', A);
  assert.equal((await h.next()).lines[0].page, 1);
});

test('«всё равно сделать», остановить, продолжить: пропущенные строки снова видны, а не потеряны', async t => {
  const h = await setup(t, { a: list(8) });
  await h.plan.orderBook('owner', A);
  const a = await h.next();
  await h.done(a, { skipped: [{ reason: 'Повтор обложки', lines: a.lines.slice(0, 2) }] });
  await h.plan.force('owner', A, a.order_id, 0);
  assert.equal((await h.plan.contents('owner', A)).skipped.length, 0);
  assert.equal((await h.plan.stop('owner', A)).skipped.length, 1);
  await h.plan.resume('owner', A);
  await h.plan.force('owner', A, a.order_id, 0);
  let forced = 0;
  for (let o; (o = await h.step());) forced += o.forced;
  assert.equal(forced, 1);
});

test('страницы: остановить и продолжить не теряет заказ, даже повторённый', async t => {
  const h = await setup(t);
  await h.plan.orderPages('owner', A, 2, 9);
  const stopped = await h.plan.stop('owner', A);
  assert.equal(stopped.status, 'stopped'); assert.deepEqual(stopped.waiting, []);
  assert.equal(await h.plan.waiting('owner'), false); assert.equal(await h.next(), null);
  assert.equal((await h.plan.resume('owner', A)).status, 'active');
  const a = await h.step(), b = await h.next();
  await h.repo.setStatus('owner', b.order_id, ['TAKEN'], 'DECLINED', { last_error: 'Не вышло' });
  while (await h.step());
  await h.plan.retry('owner', A, b.order_id); await h.plan.stop('owner', A); await h.plan.resume('owner', A);
  const c = await h.step();
  assert.deepEqual([a.lines[0].page, c.lines[0].page, c.lines.at(-1).page], [3, b.lines[0].page, b.lines.at(-1).page]);
  assert.equal(await h.next(), null); assert.equal((await h.plan.contents('owner', A)).status, 'done');
});

test('файл книги заменили на ПК: заказ не висит, готовое остаётся; файл вернулся — продолжается', async t => {
  const h = await setup(t);
  await h.plan.orderBook('owner', A); const a = await h.step();
  await h.lib.dropBooks([A]);
  assert.equal(await h.next(), null); assert.equal(await h.plan.waiting('owner'), false);
  const c = await h.plan.contents('owner', A);
  assert.deepEqual([c.status, c.here, c.parts.length], ['stopped', false, 1]);
  assert.equal((await h.plan.books('owner'))[0].status, 'stopped');
  await h.put('a', list(40));
  assert.equal(await h.plan.waiting('owner'), true); assert.equal((await h.next()).lines[0].page, a.lines.at(-1).page + 1);
});
