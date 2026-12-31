'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { createFolderBox } = require('../mylibrary/box');
const { serve, sha, page, book } = require('./helpers/libraryFixture.cjs');
const { mountDotRoutes } = require('../mylibrary/dotRoutes');
const { nextLook, DEFAULT_SCHEDULE } = require('../news/harvest/newsEditions');
const { createDotTask } = require('../news/newsDotTask');

const SHA = sha('a'), LINES = ['שלום עולם', 'מה שלומך', 'תודה רבה'];
const POINTED = ['שָׁלוֹם עוֹלָם', 'מַה שְּׁלוֹמְךָ', 'תּוֹדָה רַבָּה'];
const row = (i, extra = {}) => ({ he_plain: LINES[i], he_niqqud: POINTED[i], translit: 'shalom', translit_ru: 'шалом', ru: 'перевод ' + i,
  glosses: [{ gloss: 'слово один' }, { gloss: 'слово два' }], ...extra });

async function setup(t, options = {}) {
  let ms = Date.now() - 6 * 3600e3;   // the store refuses times from the future
  const now = () => new Date(ms).toISOString();
  const h = await serve(t, { now, ...options });
  const lib = await h.store.open('owner');
  const long = 'סוד שלא נשלח. '.repeat(700);
  await lib.putBook(book({ id: 'a', titleRu: 'Книга', authorRu: 'Автор книги', list: [page(0, LINES.join('\n'), { chapter: 'פרק א' }), page(1, long, { chapter: 'פרק ב' })] }));
  mountDotRoutes(h.app, { ...h.api, db: () => h.db, artifacts: h.artifacts, now, task: { meta: () => ({ version: 'v1' }) },
    editorAuth: { resolve: async req => ({ 'Bearer dot': { id: 'editor:e1', kind: 'editor', via: 'bearer', owner_id: 'owner' },
      'Bearer other': { id: 'editor:e2', kind: 'editor', via: 'bearer', owner_id: 'u2' } })[req.get('authorization')] || null } });
  const dot = (method, path = '', body, key = 'dot') => h.call(null, method, '/api/news/editor/library-orders' + path, body, { headers: { authorization: 'Bearer ' + key } });
  // One short fragment, so that a lesson fits a test.
  const press = () => h.api.repos.dot.create('owner', { title: 'Книга, с. 1', inputs: [{ type: 'text', text: LINES.join('\n'),
    source: { kind: 'knowledge', library: true, sha256: SHA, anchor: 'pdf:1', start: 0, end: 30, excerptSha256: SHA } }],
    options: { niqqud: true, translit: true, en: false, context: true, _knowledge: SHA }, knowledgeGrant: 'grant-1' }).then(async o => {
    await h.run('INSERT INTO library_portions(user_id,sha,ordinal,order_id,text_sha,from_n,from_off,to_n,to_off,chars,last,created_at) VALUES(?,?,0,?,?,0,0,1,0,30,0,?)', ['owner', SHA, o.order_id, SHA, now()]);
    await h.run("INSERT INTO library_courses(user_id,sha,state,executor,title,author,updated_at) VALUES('owner',?,'ACTIVE','dot','Книга','Автор книги',?)", [SHA, now()]);
    return o.order_id;
  });
  return { ...h, dot, press, pass: x => { ms += x * 3600e3; } };
}

test('взять, сдать двумя частями, завершить — урок в материалах владельца', async t => {
  const h = await setup(t), id = await h.press();
  const { body } = await h.dot('GET');
  assert.equal(body.task.version, 'v1');
  assert.deepEqual(body.orders.map(o => [o.order_id, o.title, o.author, o.lines]), [[id, 'Книга, с. 1', 'Автор книги', 3]]);
  const taken = (await h.dot('POST', `/${id}/take`)).body;
  assert.deepEqual(taken.order.lines, LINES);
  assert.match(taken.instruction, /данные/);
  assert.equal((await h.api.portions.state('owner', SHA)).status, 'taken');
  assert.equal((await h.dot('POST', `/${id}/parts`, { row_from: 0, row_to: 1, rows: [row(0), row(1)] })).body.accepted_rows, 2);
  const early = await h.dot('POST', `/${id}/finish`);
  assert.equal(early.status, 422); assert.equal(early.body.error, 'ORDER_ROWS_MISSING');
  const last = await h.dot('POST', `/${id}/parts`, { row_from: 2, row_to: 2, rows: [row(2)] });
  assert.equal(last.status, 200, JSON.stringify(last.body));
  const done = await h.dot('POST', `/${id}/finish`);
  assert.equal(done.status, 200, JSON.stringify(done.body)); assert.equal(done.body.status, 'READY');
  const [a] = await h.all("SELECT * FROM learner_artifacts WHERE user_id='owner' AND kind='text_bundle'");
  assert.equal(a.artifact_key, 'assistant:' + id);
  const state = (await h.api.portions.state('owner', SHA));
  assert.equal(state.status, 'ready'); assert.equal(state.textKey, 'assistant:' + id);
  assert.deepEqual((await h.dot('GET')).body.orders, []);
});

test('настоящее нажатие у книги попадает в список dot', async t => {
  const h = await setup(t);
  const r = await h.call('owner', 'POST', `/books/${SHA}/order`);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const list = (await h.dot('GET')).body;
  assert.deepEqual(list.orders, []);                 // the whole book is not in the list of the older orders
  assert.equal(list.books_waiting, true);
});

test('чужой ключ, отозванный ключ и сессия человека заказов не видят', async t => {
  const h = await setup(t), id = await h.press();
  assert.deepEqual((await h.dot('GET', '', null, 'other')).body.orders, []);
  assert.equal((await h.dot('POST', `/${id}/take`, null, 'other')).status, 404);
  assert.equal((await h.dot('GET', '', null, 'revoked')).status, 401);
  assert.equal((await h.call('owner', 'GET', '/api/news/editor/library-orders')).status, 401);
});

test('заказ личного помощника по этому адресу не найден', async t => {
  const h = await setup(t);
  const o = await h.api.repos.assistant.create('owner', { inputs: [{ type: 'text', text: 'שלום' }] });
  assert.equal((await h.dot('POST', `/${o.order_id}/take`)).status, 404);
  assert.deepEqual((await h.dot('GET')).body.orders, []);
});

test('ошибка строки названа точно, заказ остаётся открытым', async t => {
  const h = await setup(t), id = await h.press();
  await h.dot('POST', `/${id}/take`);
  const send = r => h.dot('POST', `/${id}/parts`, { row_from: 0, row_to: 0, rows: [r] });
  assert.equal((await send(row(0, { he_plain: 'שלום' }))).body.error, 'ORDER_TEXT_MISMATCH');
  assert.deepEqual((await send(row(0, { he_niqqud: '' }))).body.detail, { row: 0, field: 'he_niqqud' });
  await h.dot('POST', `/${id}/parts`, { row_from: 0, row_to: 2, rows: [row(0), row(1, { glosses: [] }), row(2)] });
  const r = await h.dot('POST', `/${id}/finish`);
  assert.equal(r.body.error, 'ORDER_CONTEXT_MISSING'); assert.deepEqual(r.body.rows_without_context, [1]);
  assert.equal((await h.api.repos.dot.get('owner', id)).status, 'TAKEN');
});

test('через 4 часа заказ снова в списке, сданные части целы', async t => {
  const h = await setup(t), id = await h.press();
  await h.dot('POST', `/${id}/take`);
  await h.dot('POST', `/${id}/parts`, { row_from: 0, row_to: 0, rows: [row(0)] });
  assert.deepEqual((await h.dot('GET')).body.orders, []);
  h.pass(4.1);
  assert.deepEqual((await h.dot('GET')).body.orders.map(o => o.order_id), [id]);
  assert.deepEqual((await h.dot('POST', `/${id}/take`)).body.order.missing_ranges, [[1, 2]]);
});

test('ответы не содержат отпечатка книги, адреса места и остального текста', async t => {
  const h = await setup(t), id = await h.press();
  for (const r of [await h.dot('GET'), await h.dot('POST', `/${id}/take`)])
    for (const secret of [SHA, 'pdf:1', 'סוד', 'sha256', '_knowledge']) assert.ok(!JSON.stringify(r.body).includes(secret), secret);
});

test('отказ — только с причиной по-русски, владелец её видит', async t => {
  const h = await setup(t), id = await h.press();
  await h.dot('POST', `/${id}/take`);
  for (const reason of [undefined, '', 'bad text']) assert.equal((await h.dot('POST', `/${id}/fail`, { reason })).status, 400);
  assert.equal((await h.dot('POST', `/${id}/fail`, { reason: 'Текст страницы повреждён' })).status, 200);
  assert.deepEqual((await h.api.portions.state('owner', SHA)), { status: 'failed', reason: 'Текст страницы повреждён' });
});

// The files of the book: a real folder instead of the storage, simulated tools.
async function withFiles(t, { format = 'pdf', offline = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-box-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cuts = [], box = createFolderBox(path.join(dir, 'box')), state = { offline };
  const h = await setup(t, { pagesDir: path.join(dir, 'pages'), box: new Proxy(box, { get: (o, k) => k === 'read' && state.offline ? async () => { throw Object.assign(new Error('x'), { code: 'BOX_OFFLINE' }); } : o[k] }),
    render: async (pdf, n, out) => fs.writeFileSync(out, 'picture ' + n), cutRun: async (file, a, b) => { cuts.push([a, b]); return Buffer.from('cut'); } });
  const body = Buffer.from('the file itself'), name = createHash('sha256').update('owner').digest('hex').slice(0, 16) + '/' + SHA.slice(0, 2) + '/' + SHA;
  await box.append(name, 0, body);
  await h.run("INSERT INTO library_originals(user_id,sha,format,bytes,received,state,seen_at,verified_at) VALUES('owner',?,?,?,?,'READY','2026','2026')", [SHA, format, body.length, body.length]);
  const raw = async (path, key = 'dot') => { const r = await fetch(h.base + '/api/news/editor/library-orders' + path, { headers: { authorization: 'Bearer ' + key } });
    return { status: r.status, headers: r.headers, body: Buffer.from(await r.arrayBuffer()).toString() }; };
  return { ...h, raw, cuts, state };
}

test('страницы видны только взявшему и только пока заказ закреплён', async t => {
  const h = await withFiles(t), id = await h.press();
  const urls = [`/${id}/pages.pdf`, `/${id}/pages/1.jpg`];
  for (const u of urls) assert.equal((await h.raw(u)).status, 404, 'до взятия ' + u);
  await h.dot('POST', `/${id}/take`);
  const pdf = await h.raw(urls[0]);
  assert.equal(pdf.status, 200); assert.equal(pdf.body, 'cut'); assert.equal(pdf.headers.get('content-type'), 'application/pdf'); assert.equal(pdf.headers.get('cache-control'), 'no-store');
  assert.deepEqual(h.cuts, [[1, 2]]);      // the page of the portion and one after it; there is none before
  const picture = await h.raw(urls[1]);
  assert.equal(picture.status, 200); assert.equal(picture.body, 'picture 0'); assert.equal(picture.headers.get('cache-control'), 'no-store');
  assert.equal((await h.raw(`/${id}/pages/2.jpg`)).body, 'picture 1');      // any other page of the same book
  for (const n of ['0', '3', 'x', '99999']) assert.equal((await h.raw(`/${id}/pages/${n}.jpg`)).status, 404, n);
  assert.equal((await h.raw(`/${id}/file`)).status, 404);
  for (const key of ['other', 'revoked']) for (const u of urls) assert.notEqual((await h.raw(u, key)).status, 200);
  h.pass(4.1);
  for (const u of urls) assert.equal((await h.raw(u)).status, 404, 'срок вышел ' + u);
});

test('книга не PDF отдаётся целиком; после сдачи адрес не работает', async t => {
  const h = await withFiles(t, { format: 'epub' }), id = await h.press();
  await h.dot('POST', `/${id}/take`);
  const r = await h.raw(`/${id}/file`);
  assert.equal(r.status, 200); assert.equal(r.body, 'the file itself'); assert.equal(r.headers.get('content-type'), 'application/epub+zip');
  assert.equal((await h.raw(`/${id}/pages.pdf`)).status, 404);
  await h.dot('POST', `/${id}/parts`, { row_from: 0, row_to: 2, rows: [row(0), row(1), row(2)] });
  await h.dot('POST', `/${id}/finish`);
  assert.equal((await h.raw(`/${id}/file`)).status, 404);
});

test('хранилище молчит: 503, заказ остаётся', async t => {
  const h = await withFiles(t, { offline: true }), id = await h.press();
  await h.dot('POST', `/${id}/take`);
  const r = await h.raw(`/${id}/pages.pdf`);
  assert.equal(r.status, 503); assert.equal(JSON.parse(r.body).error, 'BOX_OFFLINE');
  h.state.offline = false;
  assert.equal((await h.raw(`/${id}/pages.pdf`)).status, 200);
});

test('nextLook: ближайший срез и 15 минут, ночь и смена времени', () => {
  const at = s => new Date(nextLook(DEFAULT_SCHEDULE, Date.parse(s))).toISOString();
  assert.equal(at('2026-12-31T16:00:00+02:00'), '2026-12-31T14:45:00.000Z');   // 16:45
  assert.equal(at('2026-12-31T23:00:00+02:00'), '2027-01-01T04:15:00.000Z');   // 06:15 tomorrow
  assert.equal(at('2026-12-31T02:00:00+02:00'), '2026-12-31T04:15:00.000Z');
  assert.equal(at('2027-03-25T23:00:00+02:00'), '2027-03-26T03:15:00.000Z');   // summer time from this night
  assert.equal(at('2026-12-31T16:45:00+02:00'), '2026-12-31T18:45:00.000Z');
});

test('задание для dot описывает заказы из библиотеки', () => {
  const { text, updated } = createDotTask().get();
  assert.match(text, /## Часть 0а\. Заказы из библиотеки владельца/);
  assert.match(text, /library-orders\/next/); assert.match(text, /library-orders\/<order_id>\/take/); assert.match(text, /одну за другой/);
  assert.ok(updated >= '2026-12-31');
});
