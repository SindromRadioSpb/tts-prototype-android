'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { people, serve, sha, page, book } = require('./helpers/libraryFixture.cjs');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createPortions } = require('../mylibrary/portions');

const SHA = sha('a'), owner = { id: 'owner', role: 'owner' }, learner = { id: 'u1', role: 'learner' };
const SENTENCE = 'הילד הלך בבוקר אל בית הספר הישן שבקצה הרחוב. ';
const long = (pages, chars = 2000, extra = {}) => Array.from({ length: pages }, (_, n) => page(n, `עמוד ${n}. ` + SENTENCE.repeat(Math.ceil(chars / SENTENCE.length)).slice(0, chars), extra));

async function setup(t, list = long(20), { user = 'owner', ...options } = {}) {
  const f = await people(t);
  let ms = Date.parse('2026-12-31T10:00:00Z');
  const now = () => new Date(ms).toISOString();
  const repos = { dot: createOrdersRepo({ db: f.db, executor: 'dot', now }), assistant: createOrdersRepo({ db: f.db, now }) };
  const lib = await f.store.open(user);
  const put = (pages, extra = {}) => lib.putBook(book({ id: 'a', list: pages, title: 'ספר', titleRu: 'Книга', ...extra }));
  await put(list);
  const p = createPortions({ db: f.db, store: f.store, artifacts: f.artifacts, repos, now, nextLook: () => Date.parse('2026-12-31T16:45:00Z'), connected: async () => false, ...options });
  const orders = () => f.all('SELECT * FROM assistant_orders ORDER BY created_at,rowid');
  const input = o => JSON.parse(o.inputs_json)[0];
  const portions = () => f.all('SELECT * FROM library_portions ORDER BY ordinal');
  const place = (n, offset = 0) => f.run('INSERT OR REPLACE INTO library_positions(user_id,sha,n,off,at) VALUES(?,?,?,?,?)', [user, SHA, n, offset, now()]);
  const ready = async id => {
    await repos.dot.takeById(user, id);
    await f.run("INSERT INTO learner_artifacts(user_id,kind,artifact_key,updated_at,payload_json) VALUES(?,'text_bundle',?,?,'{}')", [user, 'assistant:' + id, now()]);
    assert.ok(await repos.dot.setStatus(user, id, ['TAKEN'], 'READY', { result_key: 'assistant:' + id, inputs_json: null }));
  };
  return { ...f, p, repos, lib, put, orders, input, portions, place, ready, pass: h => { ms += h * 3600e3; } };
}

test('два одновременных нажатия создают один заказ', async t => {
  const h = await setup(t);
  const [a, b] = await Promise.all([h.p.order(owner, SHA), h.p.order(owner, SHA)]);
  assert.equal(a.status, 'queued'); assert.deepEqual(a, b);
  assert.equal(a.lookAt, '2026-12-31T16:45:00.000Z');
  const orders = await h.orders();
  assert.equal(orders.length, 1);
  assert.equal(orders[0].executor, 'dot'); assert.equal(orders[0].user_id, 'owner');
  assert.match(orders[0].title, /^Книга/);
  const { source, text } = h.input(orders[0]);
  assert.equal(source.kind, 'knowledge'); assert.equal(source.library, true); assert.equal(source.sha256, SHA);
  assert.equal(source.anchor, 'pdf:1'); assert.equal(source.physical, 1); assert.equal(source.end - source.start, text.length);
  assert.equal(source.excerptSha256, createHash('sha256').update(text).digest('hex'));
  assert.deepEqual(JSON.parse(orders[0].options_json).context, true);
  assert.equal(JSON.parse(orders[0].options_json).en, false);
});

test('порция не длиннее 8000 знаков и кончается на границе', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const { text } = h.input((await h.orders())[0]);
  assert.ok(text.length <= 8000 && text.length > 4000, String(text.length));
  assert.match(text.trimEnd(), /[.\n]$/);
  // the end of a chapter wins over a longer portion
  const c = await setup(t, long(20).map((p, n) => ({ ...p, chapter: n < 3 ? 'א' : 'ב' })));
  await c.p.order(owner, SHA);
  assert.deepEqual((await c.portions()).map(x => [x.from_n, x.to_n, x.to_off]), [[0, 3, 0]]);
});

test('порции подряд покрывают книгу без пропусков и повторов', async t => {
  const list = [...long(9, 1700), ...long(3, 30), page(12, ''), ...long(2, 9500)].map((p, n) => ({ ...p, n, anchor: `pdf:${n + 1}` }));
  const h = await setup(t, list);
  let pieces = '';
  for (let i = 0; i < 30; i++) {
    const s = await h.p.order(owner, SHA).catch(e => { assert.equal(e.code, 'BOOK_END'); return null; });
    if (!s) break;
    const o = (await h.orders()).at(-1);
    pieces += h.input(o).text;
    await h.ready(o.order_id); h.pass(1);
  }
  const squash = s => s.replace(/\s+/g, '');
  assert.equal(squash(pieces), squash(list.map(p => p.text).join('')));
  assert.equal((await h.portions()).at(-1).last, 1);
});

test('половина прочитана — одна следующая порция, повторный сигнал ничего не добавляет', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [first] = await h.orders();
  await h.p.advance('owner', SHA, { n: 3, offset: 0 });
  assert.equal((await h.orders()).length, 1);            // still being prepared
  await h.ready(first.order_id);
  await h.p.advance('owner', SHA, { n: 0, offset: 500 });
  assert.equal((await h.orders()).length, 1);            // hardly started
  await Promise.all([h.p.advance('owner', SHA, { n: 3, offset: 0 }), h.p.advance('owner', SHA, { n: 3, offset: 5 })]);
  await h.p.advance('owner', SHA, { n: 9, offset: 0 });
  assert.equal((await h.orders()).length, 2);
  const s = await h.p.state('owner', SHA);
  assert.equal(s.status, 'ready'); assert.equal(s.next, 'queued'); assert.equal(s.textKey, 'assistant:' + first.order_id);
});

test('сигнал урока: половина строк заказывает следующую, дочитанный урок уступает новому', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [first] = await h.orders();
  await h.ready(first.order_id);
  await h.p.progress('owner', first.order_id, { row: 10, rows: 100 });
  assert.equal((await h.orders()).length, 1);
  await h.p.progress('u1', first.order_id, { row: 60, rows: 100 }).catch(() => {});
  assert.equal((await h.orders()).length, 1);
  await h.p.progress('owner', first.order_id, { row: 55, rows: 100 });
  const second = (await h.orders())[1];
  await h.ready(second.order_id);
  assert.equal((await h.p.state('owner', SHA)).textKey, 'assistant:' + first.order_id);
  await h.p.progress('owner', first.order_id, { row: 97, rows: 100 });
  assert.equal((await h.p.state('owner', SHA)).textKey, 'assistant:' + second.order_id);
});

test('брошенная книга: без чтения второй порции нет', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  await h.ready((await h.orders())[0].order_id);
  h.pass(24 * 30);
  await h.p.state('owner', SHA);
  assert.equal((await h.orders()).length, 1);
});

test('отмена снимает порцию и продолжение; взятую отменить нельзя', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [first] = await h.orders();
  await h.p.cancel('owner', SHA);
  assert.equal((await h.p.state('owner', SHA)).status, 'none');
  assert.equal((await h.orders())[0].inputs_json, null);
  await h.p.order(owner, SHA);
  const again = (await h.orders())[1];
  assert.notEqual(again.order_id, first.order_id);
  await h.repos.dot.takeById('owner', again.order_id);
  assert.equal((await h.p.state('owner', SHA)).status, 'taken');
  await assert.rejects(h.p.cancel('owner', SHA), { code: 'ORDER_TAKEN' });
  h.pass(5);
  assert.equal((await h.p.state('owner', SHA)).status, 'queued');   // the lease has run out
  await h.p.cancel('owner', SHA);
  assert.equal((await h.p.state('owner', SHA)).status, 'none');
});

test('после отмены продолжения готовый урок остаётся, следующую часть можно заказать самому', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  await h.ready((await h.orders())[0].order_id);
  await h.p.advance('owner', SHA, { n: 9, offset: 0 });
  await h.p.cancel('owner', SHA);
  await h.p.advance('owner', SHA, { n: 10, offset: 0 });
  const s = await h.p.state('owner', SHA);
  assert.equal(s.status, 'ready'); assert.equal(s.next, undefined); assert.equal(s.more, true);
  assert.equal((await h.p.order(owner, SHA)).next, 'queued');
});

test('отказ виден с причиной, повтор возвращает тот же заказ', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [{ order_id }] = await h.orders();
  await h.repos.dot.setStatus('owner', order_id, ['QUEUED'], 'DECLINED', { last_error: 'Текст нечитаем' });
  assert.deepEqual(await h.p.state('owner', SHA), { status: 'failed', reason: 'Текст нечитаем' });
  await h.p.advance('owner', SHA, { n: 9, offset: 0 });
  assert.equal((await h.orders()).length, 1);
  assert.equal((await h.p.retry('owner', SHA)).status, 'queued');
  assert.equal((await h.orders())[0].order_id, order_id);
  await h.repos.dot.setStatus('owner', order_id, ['QUEUED'], 'FAILED', { last_error: 'ORDER_ROWS_MISSING' });
  assert.equal((await h.p.state('owner', SHA)).reason, 'урок пришёл неполным');
});

test('двадцать первая книга и книга без иврита', async t => {
  const h = await setup(t);
  for (let i = 0; i < 20; i++) await h.repos.dot.create('owner', { inputs: [{ type: 'text', text: 'שלום' }] });
  await assert.rejects(h.p.order(owner, SHA), { code: 'QUEUE_FULL' });
  assert.equal((await h.p.state('owner', SHA)).status, 'none');
  const e = await setup(t, [page(0, 'English only'), page(1, 'Ещё страница')]);
  await assert.rejects(e.p.order(owner, SHA), { code: 'NO_HEBREW' });
});

test('начало: место чтения, глава с ним; книгу не открывали — первая страница с ивритом', async t => {
  const h = await setup(t, [page(0, 'Title page'), page(1, 'Contents'), ...long(10).map(p => ({ ...p, n: p.n + 2, anchor: `pdf:${p.n + 3}` }))]);
  await h.p.order(owner, SHA);
  assert.equal((await h.portions())[0].from_n, 2);
  const c = await setup(t, long(20).map((p, n) => ({ ...p, chapter: 'פרק ' + Math.floor(n / 5) })));
  await c.place(12);
  await c.p.order(owner, SHA);
  assert.equal((await c.portions())[0].from_n, 10);
  const d = await setup(t);
  await d.place(7, 300);
  await d.p.order(owner, SHA);
  assert.deepEqual((await d.portions()).map(x => [x.from_n, x.from_off]), [[7, 0]]);
});

test('ненадёжная страница не попадает в порцию', async t => {
  const list = long(6, 1000);
  list[2] = { ...list[2], text: 'צגהכ', needsOcr: true };
  const h = await setup(t, list);
  await h.p.order(owner, SHA);
  const [o] = await h.orders();
  assert.ok(!h.input(o).text.includes('צגהכ'));
  assert.deepEqual((await h.portions()).map(x => [x.from_n, x.to_n]), [[0, 2]]);
  await h.ready(o.order_id);
  await h.p.order(owner, SHA);
  assert.equal((await h.portions())[1].from_n, 3);
});

test('файл заменили: заказ хранит свой текст, следующая порция идёт со страницы конца прежней', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [o] = await h.orders(), text = h.input(o).text, [before] = await h.portions();
  await h.put(long(20).map(p => ({ ...p, text: 'חדש. ' + p.text })));
  assert.equal(h.input((await h.orders())[0]).text, text);
  await h.ready(o.order_id);
  await h.p.order(owner, SHA);
  const next = (await h.portions())[1];
  assert.deepEqual([next.from_n, next.from_off], [before.to_n, 0]);
  await h.put(long(1));
  await h.ready((await h.orders())[1].order_id);
  await assert.rejects(h.p.order(owner, SHA), { code: 'BOOK_END' });
});

test('не владелец не может заказать у dot: его заказ идёт помощнику', async t => {
  const h = await setup(t, long(20), { user: 'u1' });
  await assert.rejects(h.p.order(learner, SHA), { code: 'NO_CONNECTION' });
  const g = await setup(t, long(20), { user: 'u1', connected: async () => true });
  const s = await g.p.order(learner, SHA);
  assert.equal(s.status, 'queued'); assert.equal(s.lookAt, undefined);
  assert.equal((await g.orders())[0].executor, 'assistant');
});

test('уроки книги видны на главном экране и после ухода книги с полок', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [{ order_id }] = await h.orders();
  assert.deepEqual((await h.p.lessons('owner')).map(x => [x.sha, x.title, x.status]), [[SHA, 'ספר', 'queued']]);
  await h.ready(order_id);
  await h.lib.dropBooks([SHA]);
  assert.deepEqual((await h.p.lessons('owner')).map(x => [x.status, x.textKey, x.here]), [['ready', 'assistant:' + order_id, false]]);
  await h.run('DELETE FROM learner_artifacts');
  assert.deepEqual(await h.p.lessons('owner'), []);
});

test('урок удалили — книгу можно заказать снова', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  await h.ready((await h.orders())[0].order_id);
  await h.run('DELETE FROM learner_artifacts');
  assert.equal((await h.p.state('owner', SHA)).status, 'none');
  assert.equal((await h.p.order(owner, SHA)).status, 'queued');
  assert.deepEqual((await h.portions()).map(x => x.from_n), [0, 0]);
});

test('библиотеку удалили: ожидающий заказ снят вместе с текстом, готовый урок остаётся', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  await h.ready((await h.orders())[0].order_id);
  await h.p.advance('owner', SHA, { n: 9, offset: 0 });
  await h.p.forget('owner');
  assert.deepEqual((await h.orders()).map(o => [o.status, o.inputs_json]), [['READY', null], ['CANCELLED', null]]);
  assert.equal((await h.all('SELECT * FROM learner_artifacts')).length, 1);
  assert.deepEqual(await h.p.lessons('owner'), []);
});

test('joinLines сохраняет длину, склеивает строки абзаца и не трогает абзацы, списки и стихи', async () => {
  const { joinLines } = await import('../public/js/knowledge/paragraphs.mjs');
  const L = 'זו שורה ארוכה למדי שנחתכה באמצע המשפט על ידי';
  const text = [L, L, 'סוף הפסקה.', L, L, '', '1. פריט ראשון ברשימה שאורכו כמעט כשורה', '2. פריט שני ברשימה שאורכו כמעט כשורה'].join('\n');
  const out = joinLines(text);
  assert.equal(out.length, text.length);
  assert.equal(out, [L + ' ' + L + ' ' + 'סוף הפסקה.', L + ' ' + L, '', '1. פריט ראשון ברשימה שאורכו כמעט כשורה', '2. פריט שני ברשימה שאורכו כמעט כשורה'].join('\n'));
  const poem = 'שורה קצרה\nועוד שורה\nוסוף השיר';
  assert.equal(joinLines(poem), poem);
  assert.equal(joinLines(L + '\r\n' + L).length, (L + '\r\n' + L).length);
});

test('маршруты: заказ, состояние в книге, отмена, чужая книга', async t => {
  const h = await serve(t, { connected: async () => true }), lib = await h.store.open('u1');
  await lib.putBook(book({ id: 'a', list: long(20) }));
  const r = await h.call('u1', 'POST', `/books/${SHA}/order`);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.order.status, 'queued');
  assert.equal((await h.call('u1', 'GET', `/books/${SHA}`)).body.order.status, 'queued');
  assert.equal((await h.call('u1', 'GET', `/books/${SHA}/order`)).body.order.status, 'queued');
  assert.equal((await h.call('u1', 'GET', '/home')).body.lessons.length, 1);
  assert.equal((await h.call('u2', 'POST', `/books/${SHA}/order`)).status, 404);
  assert.equal((await h.call('u1', 'POST', `/books/${SHA}/order`, null, { csrf: 'bad' })).status, 403);
  assert.equal((await h.call('u1', 'POST', `/books/${SHA}/order/cancel`)).body.order.status, 'none');
});

test('a page whose every word is on its own line reads as paragraphs', async () => {
  const { joinLines } = await import('../public/js/knowledge/paragraphs.mjs');
  const words = 'בבוקר ההוא יצאתי מן הבית מוקדם מן הרגיל. הרחוב היה ריק, ורק מוכר העיתונים עמד בפינה וחיכה לקונה הראשון.'.split(' ');
  const long = Array.from({ length: 8 }, () => words).flat();
  for (const [name, text] of [['words', long.join('\n')], ['with empty lines between', long.join('\n \n')], ['after an ordinary line', 'שורה רגילה וארוכה של טקסט מודפס בספר שנסרקה כראוי והיא נמשכת\n' + long.join('\n')]]) {
    const out = joinLines(text), rows = out.split('\n').filter(r => r.trim());
    assert.equal(out.length, text.length, name);
    assert.ok(rows.length >= 2 && rows.length <= 5, name + ' ' + rows.length);
    assert.ok(rows.slice(0, -1).every(r => /[.]\s*$/.test(r)), name);
  }
  // pieces of one printed line on lines of their own, between ordinary pieces
  const torn = ['הילד הלך אל ', 'הבית', ' הישן', ', ', 'שעמד ליד הנהר ', 'ו', 'ראה את ', 'אמו', '. ', 'היא חיכתה לו ', 'שם', ' זמן רב', '.'], text = Array.from({ length: 6 }, () => torn).flat().join('\n');
  const out = joinLines(text); assert.equal(out.length, text.length); assert.ok(out.split('\n').length <= 3, String(out.split('\n').length));
  // a poem and a short list of words stay as they are printed
  const poem = Array.from({ length: 12 }, (_, i) => ['שיר קטן בלילה', 'ירח מעל הים', 'ואני הולך לבד'][i % 3]).join('\n');
  assert.equal(joinLines(poem), poem);
  const few = 'שלום\nבית\nילד\nספר\nשורה אחרונה של הרשימה';
  assert.equal(joinLines(few), few);
});

const unread = n => page(n, '', { needsOcr: true });
const numbered = list => list.map((p, n) => ({ ...p, n, anchor: `pdf:${n + 1}` }));

test('нечитаемая обложка или начало главы не мешают заказу с открытой страницы', async t => {
  const h = await setup(t, numbered([unread(0), ...long(10)]));
  await h.place(0);
  await h.p.order(owner, SHA);
  assert.equal((await h.portions())[0].from_n, 1);
  const c = await setup(t, numbered([...long(5), unread(5), unread(6), ...long(8)]).map((p, n) => ({ ...p, chapter: n < 5 ? 'א' : 'ב' })));
  await c.place(8);
  await c.p.order(owner, SHA);
  assert.equal((await c.portions())[0].from_n, 7);
});

test('титул и пустая страница не становятся уроком из одной строки', async t => {
  const h = await setup(t, numbered([page(0, 'ספר הזיכרונות'), unread(1), ...long(10)]));
  await h.place(0);
  await h.p.order(owner, SHA);
  const { text } = h.input((await h.orders())[0]), [p] = await h.portions();
  assert.match(text, /ספר הזיכרונות/); assert.ok(text.length > 4000, String(text.length));
  assert.equal(p.from_n, 0);
});

test('длинная глава: заказ начинается там, где человек читает, и продолжение идёт за ним', async t => {
  const h = await setup(t, long(200).map(p => ({ ...p, chapter: 'כל הספר' })));
  await h.place(150);
  await h.p.order(owner, SHA);
  const [first] = await h.portions();
  assert.equal(first.from_n, 150);
  await h.ready(first.order_id);
  h.pass(1); await h.place(first.to_n + 1);                      // a little ahead: nothing is skipped
  await h.p.advance('owner', SHA, { n: first.to_n + 1, offset: 0 });
  const second = (await h.portions())[1];
  assert.deepEqual([second.from_n, second.from_off], [first.to_n, first.to_off]);
  await h.ready(second.order_id);
  h.pass(1); await h.place(190);                                 // far ahead: the lesson is where the reader is
  await h.p.advance('owner', SHA, { n: 190, offset: 0 });
  assert.equal((await h.portions())[2].from_n, 190);
  await h.ready((await h.portions())[2].order_id);
  h.pass(1); await h.place(10);                                  // back to pages that have no lesson yet
  await h.p.advance('owner', SHA, { n: 10, offset: 0 });
  assert.equal((await h.portions())[3].from_n, 10);
  await h.ready((await h.portions())[3].order_id);
  h.pass(1); await h.place(151);                                 // a page that already is a lesson orders nothing
  await h.p.advance('owner', SHA, { n: 151, offset: 0 });
  assert.equal((await h.portions()).length, 4);
});

test('кто учится по урокам, получает части подряд, даже если книга открыта далеко впереди', async t => {
  const h = await setup(t);
  await h.p.order(owner, SHA);
  const [first] = await h.portions();
  await h.ready(first.order_id);
  await h.place(17);
  await h.p.progress('owner', first.order_id, { row: 60, rows: 100 });
  const second = (await h.portions())[1];
  assert.deepEqual([second.from_n, second.from_off], [first.to_n, first.to_off]);
});
