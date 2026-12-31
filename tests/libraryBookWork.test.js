'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { serve, sha, page, book } = require('./helpers/libraryFixture.cjs');
const { mountDotRoutes } = require('../mylibrary/dotRoutes');

const A = sha('a');
const LINES = ['שלום עולם', 'מה שלומך', 'תודה רבה', 'לילה טוב'], POINTED = ['שָׁלוֹם עוֹלָם', 'מַה שְּׁלוֹמְךָ', 'תּוֹדָה רַבָּה', 'לַיְלָה טוֹב'];
const row = (i, extra = {}) => ({ src: [i], he_plain: LINES[i], he_niqqud: POINTED[i], translit: 'x', translit_ru: 'х', ru: 'перевод ' + i, glosses: [{ gloss: 'один' }, { gloss: 'два' }], ...extra });
const REVIEW = { fixed: [], note: 'Перечитал все строки, исправлений нет' };

async function setup(t, pages = [page(0, LINES.join('\n'), { chapter: 'פרק א' })], extra = {}) {
  let ms = Date.now() - 6 * 3600e3;
  const now = () => new Date(ms).toISOString(), h = await serve(t, { now }), lib = await h.store.open('owner');
  await lib.putBook(book({ id: 'a', titleRu: 'Книга', authorRu: 'Автор книги', description: 'О чём книга', list: pages, ...extra }));
  mountDotRoutes(h.app, { ...h.api, db: () => h.db, artifacts: h.artifacts, now, task: { meta: () => ({ version: 'v1' }) },
    editorAuth: { resolve: async req => ({ 'Bearer dot': { id: 'editor:e1', kind: 'editor', via: 'bearer', owner_id: 'owner' }, 'Bearer other': { id: 'editor:e2', kind: 'editor', via: 'bearer', owner_id: 'u2' } })[req.get('authorization')] || null } });
  const dot = (path, body, key = 'dot') => h.call(null, 'POST', '/api/news/editor/library-orders' + path, body || {}, { headers: { authorization: 'Bearer ' + key } });
  await h.api.plan.orderBook('owner', A);
  const next = async () => (await dot('/next')).body.order;
  const send = (id, from, rows, skipped, to = from + rows.length - 1) => dot(`/${id}/parts`, { src_from: from, src_to: to, rows, ...(skipped ? { skipped } : {}) });
  return { ...h, dot, next, send, pass: x => { ms += x * 3600e3; }, status: async id => (await h.api.repos.dot.get('owner', id)).status };
}

test('взять, сдать, завершить: урок на сервере, в «Моих текстах» его нет', async t => {
  const h = await setup(t), r = (await h.dot('/next')).body, o = r.order;
  assert.equal(o.title, 'Книга, с. 1'); assert.equal(o.author, 'Автор книги'); assert.equal(o.about, 'О чём книга'); assert.equal(o.chapter, 'פרק א');
  assert.deepEqual(o.lines, LINES.map((text, i) => ({ i, page: 1, text })));
  assert.deepEqual([o.terms, o.before, o.forced], [[], [], false]); assert.match(r.instruction, /данные/);
  assert.ok(!JSON.stringify(r).includes(A), 'отпечаток книги не уходит');
  const part = await h.send(o.order_id, 0, [row(0), row(1), row(2)]);
  assert.equal(part.status, 200, JSON.stringify(part.body)); assert.deepEqual(part.body.missing_ranges, [[3, 3]]);
  const early = await h.dot(`/${o.order_id}/finish`, { review: REVIEW });
  assert.equal(early.status, 422); assert.equal(early.body.error, 'SOURCE_LOST'); assert.deepEqual(early.body.missing_ranges, [[3, 3]]);
  await h.send(o.order_id, 3, [row(3, { he_plain: 'לילה מאוד טוב', he_niqqud: 'לַיְלָה מְאוֹד טוֹב', fixed: 'на странице есть слово', glosses: [{ gloss: 'а' }, { gloss: 'б' }, { gloss: 'в' }] })]);
  assert.equal((await h.dot(`/${o.order_id}/finish`)).body.error, 'REVIEW_REQUIRED');
  const done = await h.dot(`/${o.order_id}/finish`, { review: REVIEW });
  assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.status, 'READY');
  assert.equal((await h.dot(`/${o.order_id}/finish`, { review: REVIEW })).body.status, 'READY');
  assert.equal((await h.all("SELECT * FROM learner_artifacts WHERE kind='text_bundle'")).length, 0);
  const { text } = await h.api.plan.lesson('owner', o.order_id);
  assert.equal(text.text_key, 'studybook:' + o.order_id); assert.equal(text.rows.length, 4); assert.equal(text.word_gloss_ai_layer.rows.length, 4);
  assert.deepEqual(text.source_meta.study_book, { sha256: A, order_id: o.order_id, chapter: 'פרק א' });
  assert.equal(text.source_meta.knowledge.anchor, 'pdf:1'); assert.equal(text.source_meta.knowledge.library, true);
  assert.deepEqual(text.rows[0].translation_meta.book, { page: 1, kind: 'text' });
  assert.deepEqual(text.rows[3].translation_meta.book, { page: 1, kind: 'text', was: 'לילה טוב', fixed: 'на странице есть слово' });
  const c = await h.api.plan.contents('owner', A);
  assert.deepEqual([c.parts[0].status, c.parts[0].rows, c.parts[0].fixed], ['ready', 4, 1]);
  assert.equal(await h.next(), null);
});

test('словарь книги: первое написание остаётся, следующая порция получает словарь и конец предыдущей', async t => {
  const long = 'הילד הלך בבוקר אל בית הספר הישן שבקצה הרחוב. '.repeat(180);
  const h = await setup(t, [page(0, LINES.join('\n')), page(1, long, { chapter: 'פרק ב' }), page(2, LINES.join('\n'), { chapter: 'פרק ג' })]);
  const a = await h.next();
  const skip = (o, from, to, reason) => h.dot(`/${o.order_id}/parts`, { src_from: from, src_to: to, rows: [], skipped: [{ src: Array.from({ length: to - from + 1 }, (_, i) => from + i), reason }] });
  await h.send(a.order_id, 0, LINES.map((_, i) => row(i)));
  for (let i = 4; i < a.lines.length; i += 40) await skip(a, i, Math.min(a.lines.length - 1, i + 39), 'Повтор одной строки');
  const bad = await h.dot(`/${a.order_id}/finish`, { review: REVIEW, terms: [{ he: 'כהן' }] });
  assert.equal(bad.body.error, 'TERM_INVALID'); assert.deepEqual(bad.body.detail, { index: 0 });
  await h.dot(`/${a.order_id}/finish`, { review: REVIEW, terms: [{ he: 'משה כהן', ru: 'Моше Коэн', kind: 'name' }] });
  const b = await h.next();
  assert.deepEqual(b.terms, [{ he: 'משה כהן', ru: 'Моше Коэн', kind: 'name' }]);
  assert.deepEqual(b.before.at(-1), { he: LINES[3], ru: 'перевод 3' }); assert.equal(b.before.length, 4);
  for (let i = 0; i < b.lines.length; i += 40) await skip(b, i, Math.min(b.lines.length - 1, i + 39), 'Повтор одной строки');
  const done = await h.dot(`/${b.order_id}/finish`, { review: REVIEW, terms: [{ he: 'מֹשֶׁה כהן', ru: 'Мойше Коган', kind: 'name' }, { he: 'רחוב', ru: 'улица' }] });
  assert.equal(done.status, 200, JSON.stringify(done.body));
  assert.deepEqual(done.body.terms_kept, [{ he: 'משה כהן', ru: 'Моше Коэн', kind: 'name' }]);
  assert.deepEqual((await h.api.plan.termsOf('owner', A)).map(x => x.ru), ['Моше Коэн', 'улица']);
  assert.equal(await h.api.plan.lesson('owner', b.order_id), null);      // wholly left out: no lesson, the reason is seen
  assert.equal((await h.api.plan.contents('owner', A)).parts[1].status, 'empty');
});

test('срок вышел: порция та же, сданное цело', async t => {
  const h = await setup(t), a = await h.next();
  await h.send(a.order_id, 0, [row(0), row(1)]);
  h.pass(4.1);
  assert.equal((await h.send(a.order_id, 2, [row(2), row(3)])).body.error, 'ORDER_NOT_TAKEN');
  const b = await h.next();
  assert.equal(b.order_id, a.order_id); assert.deepEqual(b.missing_ranges, [[2, 3]]);
});

test('три неполные сдачи: часть отложена с причиной, повтор продолжает с того же места', async t => {
  const h = await setup(t), a = await h.next();
  await h.send(a.order_id, 0, [row(0), row(1)]);
  for (let i = 0; i < 3; i++) await h.dot(`/${a.order_id}/finish`, { review: REVIEW });
  const [part] = (await h.api.plan.contents('owner', A)).parts;
  assert.deepEqual([part.status, part.reason], ['failed', 'урок пришёл неполным']);
  await h.api.plan.retry('owner', A, a.order_id);
  assert.deepEqual((await h.next()).missing_ranges, [[2, 3]]);
});

test('слова без перевода названы сразу и не дают завершить', async t => {
  const h = await setup(t), a = await h.next();
  const r = await h.send(a.order_id, 0, [row(0, { glosses: [] }), row(1), row(2), row(3)]);
  assert.deepEqual(r.body.rows_without_context.map(x => [x.row, x.src]), [[0, [0]]]);
  const f = await h.dot(`/${a.order_id}/finish`, { review: REVIEW });
  assert.equal(f.body.error, 'CONTEXT_MISSING'); assert.deepEqual(f.body.src, [0]);
});

test('сделать пропущенное: пропустить снова нельзя, отказаться можно', async t => {
  const h = await setup(t), a = await h.next();
  await h.send(a.order_id, 0, [row(0), row(1), row(2)], [{ src: [3], reason: 'Колонтитул страницы' }], 3);
  await h.dot(`/${a.order_id}/finish`, { review: REVIEW });
  await h.api.plan.force('owner', A, a.order_id, 0);
  const b = await h.next();
  assert.equal(b.forced, true); assert.deepEqual(b.lines, [{ i: 0, page: 1, text: LINES[3] }]);
  assert.equal((await h.send(b.order_id, 0, [], [{ src: [0], reason: 'Колонтитул страницы' }], 0)).body.error, 'ORDER_FORCED');
  assert.equal((await h.dot(`/${b.order_id}/fail`, { reason: 'Строка не читается и на странице' })).status, 200);
  assert.equal((await h.api.plan.contents('owner', A)).parts[1].reason, 'Строка не читается и на странице');
});

test('чужой ключ не берёт и не сдаёт; ошибка строки названа', async t => {
  const h = await setup(t), a = await h.next();
  assert.equal((await h.dot('/next', null, 'other')).body.order, null);
  assert.equal((await h.dot(`/${a.order_id}/parts`, { src_from: 0, src_to: 0, rows: [row(0)] }, 'other')).status, 404);
  assert.equal((await h.dot('/next', null, 'revoked')).status, 401);
  const r = await h.send(a.order_id, 0, [row(0, { ru: '' })]);
  assert.equal(r.status, 422); assert.deepEqual([r.body.error, r.body.detail], ['ROW_FIELD_MISSING', { row: 0, field: 'ru' }]);
  assert.equal(await h.status(a.order_id), 'TAKEN');
});

test('остановка между записью урока и статусом не оставляет половины', async t => {
  const h = await setup(t), a = await h.next();
  await h.send(a.order_id, 0, LINES.map((_, i) => row(i)));
  const { setStatus } = h.api.repos.dot;
  h.api.repos.dot.setStatus = async () => { throw new Error('stopped'); };
  assert.equal((await h.dot(`/${a.order_id}/finish`, { review: REVIEW })).status, 500);
  h.api.repos.dot.setStatus = setStatus;
  assert.equal((await h.next()).order_id, a.order_id);
  assert.equal((await h.dot(`/${a.order_id}/finish`, { review: REVIEW })).body.status, 'READY');
  assert.equal((await h.all('SELECT * FROM library_lessons')).length, 1);
});

test('слова без перевода три раза подряд: часть отложена с причиной; сделанное по дороге обнуляет счёт', async t => {
  const h = await setup(t), a = await h.next(), finish = () => h.dot(`/${a.order_id}/finish`, { review: REVIEW });
  await h.send(a.order_id, 0, [row(0, { glosses: [] }), row(1), row(2), row(3, { glosses: [] })]);
  await finish(); await finish();
  await h.send(a.order_id, 0, [row(0), row(1), row(2), row(3, { glosses: [] })]);
  await finish(); await finish(); assert.equal(await h.status(a.order_id), 'TAKEN');
  await finish(); assert.equal(await h.status(a.order_id), 'FAILED');
  assert.equal((await h.api.plan.contents('owner', A)).parts[0].reason, 'урок пришёл без перевода слов');
});
