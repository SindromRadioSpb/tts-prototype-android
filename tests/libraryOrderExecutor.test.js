'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { people, sha } = require('./helpers/libraryFixture.cjs');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createOrderWork } = require('../assistant/orderWork');
const { createDocumentOrders } = require('../assistant/documentOrders');

const grantOf = f => async u => (await f.all("SELECT id FROM consent_records WHERE user_id=? ORDER BY created_at DESC LIMIT 1", [u]))[0]?.id;
const plain = (text = 'שלום עולם') => ({ inputs: [{ type: 'text', text }], title: 'T' });
const quote = (text = 'שלום עולם', key = sha('7')) => ({ inputs: [{ type: 'text', text, source: { kind: 'knowledge', excerptSha256: sha('1') } }],
  options: { _knowledge: key, niqqud: true, translit: true, en: false, context: true }, title: 'Книга' });
const answer = { row_from: 0, row_to: 0, rows: [{ he_plain: 'שלום עולם', he_niqqud: 'שָׁלוֹם עוֹלָם', translit: 'shalom olam',
  translit_ru: 'шалом олам', ru: 'Привет, мир', glosses: [{ gloss: 'привет' }, { gloss: 'мир' }] }] };

async function setup(t) {
  const f = await people(t);
  const assistant = createOrdersRepo({ db: f.db }), dot = createOrdersRepo({ db: f.db, executor: 'dot' });
  return { ...f, assistant, dot };
}

test('помощник не получает и не видит заказ dot, а dot — заказ помощника', async t => {
  const { assistant, dot } = await setup(t);
  const o = await dot.create('u1', quote());
  assert.equal(await assistant.take('u1'), null);
  assert.equal(await assistant.takeById('u1', o.order_id), null);
  assert.equal(await assistant.get('u1', o.order_id), null);
  assert.deepEqual(await assistant.list('u1'), []);
  assert.deepEqual(await assistant.listOpen('u1'), []);
  assert.equal(await assistant.cancel('u1', o.order_id), false);
  assert.equal((await dot.get('u1', o.order_id)).status, 'QUEUED');
  const mine = await assistant.create('u1', plain());
  assert.equal(await dot.get('u1', mine.order_id), null);
  assert.equal((await dot.take('u1')).order_id, o.order_id);
});

test('20 заказов dot не расходуют лимит помощника, и наоборот', async t => {
  const { assistant, dot } = await setup(t);
  for (let i = 0; i < 20; i++) await dot.create('u1', plain());
  for (let i = 0; i < 20; i++) await assistant.create('u1', plain());
  await assert.rejects(dot.create('u1', plain()), { code: 'OPEN_ORDERS_LIMIT' });
  await assert.rejects(assistant.create('u1', plain()), { code: 'OPEN_ORDERS_LIMIT' });
});

test('одна и та же цитата у dot и у помощника — разные заказы, у одного исполнителя — один', async t => {
  const f = await setup(t), knowledgeGrant = await grantOf(f)('u1');
  const a = await f.assistant.create('u1', { ...quote(), knowledgeGrant });
  const d = await f.dot.create('u1', { ...quote(), knowledgeGrant });
  assert.notEqual(a.order_id, d.order_id);
  assert.equal((await f.dot.create('u1', { ...quote(), knowledgeGrant })).order_id, d.order_id);
});

test('часть большого документа считает и повторно использует только заказы помощника', async t => {
  const f = await setup(t), text = 'שלום עולם';
  const { createHash } = require('node:crypto');
  const h = s => createHash('sha256').update(s).digest('hex');
  const file = sha('c'), chunk = { anchor: 'txt:1', index: 0, start: 0, end: text.length, excerptSha256: h(text), rows: 1, rawLines: 1 };
  chunk.id = h(JSON.stringify([file, chunk.anchor, 0, text.length, chunk.excerptSha256]));
  const plan = { version: 1, scope: 'whole-document', ownerId: 'u1', documentId: 'b2acdc90-1122-4133-a38c-80c2420ec3e9', editionId: 'cf50a38d-b888-4f00-8e13-56c3f451b599',
    sha256: file, title: 'Документ', count: 1, pages: [{ anchor: 'txt:1', index: 0, revision: null, textSha256: h(text), length: text.length, status: 'readable' }],
    chunks: [chunk], gaps: [], coverage: { anchors: 1, readableAnchors: 1, eligibleAnchors: 1, chars: text.length, plannedChars: text.length, heldChars: 0, verifiedBlank: 0, unresolvedAnchors: 0, nonHebrewRanges: 0 } };
  plan.planId = h(JSON.stringify(plan));
  await f.dot.create('u1', quote(text, chunk.id));
  for (let i = 0; i < 19; i++) await f.dot.create('u1', plain());
  const docs = createDocumentOrders({ db: f.db, currentGrant: grantOf(f) });
  const made = await docs.create('u1', { plan, confirmed: true, acceptGaps: false, privateLesson: true });
  assert.equal(made.ok, true, made.error);
  await docs.append('u1', made.id, { parts: [{ chunkId: chunk.id, text }] });
  const done = await docs.commit('u1', made.id, { planId: plan.planId });
  assert.equal(done.receipts[0].status, 'QUEUED');
  assert.ok(await f.assistant.get('u1', done.receipts[0].order_id));
});

test('takeOrder берёт названный заказ и показывает, чего не хватает', async t => {
  const f = await setup(t);
  const work = createOrderWork({ repo: f.dot, artifacts: f.artifacts, assistantName: async () => 'dot' });
  await f.dot.create('u1', quote('ראשון', sha('2')));
  const second = await f.dot.create('u1', quote('שלום עולם\nשלום עולם', sha('3')));
  const taken = await work.takeOrder('u1', second.order_id);
  assert.equal(taken.order.order_id, second.order_id);
  assert.deepEqual(taken.order.lines, ['שלום עולם', 'שלום עולם']);
  assert.equal(taken.order.options._knowledge, undefined);
  assert.equal((await work.submitPart('u1', second.order_id, answer)).ok, true);
  assert.deepEqual((await work.takeOrder('u1', second.order_id)).order.missing_ranges, [[1, 1]]);
  assert.equal((await work.takeOrder('u1', 'ao_none')).error, 'ORDER_NOT_FOUND');
  assert.equal((await work.takeOrder('u2', second.order_id)).error, 'ORDER_NOT_FOUND');
});

test('урок, который сделал dot, можно исправить из чата с помощником', async t => {
  const f = await setup(t);
  const byDot = createOrderWork({ repo: f.dot, artifacts: f.artifacts, assistantName: async () => 'dot' });
  const o = await f.dot.create('u1', quote());
  await byDot.takeOrder('u1', o.order_id);
  await byDot.submitPart('u1', o.order_id, answer);
  const done = await byDot.finishOrder('u1', o.order_id);
  assert.equal(done.status, 'READY', done.error);
  const copy = { text_key: done.text_key, title: 'Книга', rows: [{ order_index: 0, row_id: 's0', hebrew_plain: 'שלום עולם', russian: 'Привет, мир' }] };
  const chat = createOrderWork({ repo: f.assistant, artifacts: f.artifacts, corrections: async () => ({ copy: async k => k === done.text_key ? copy : null }) });
  const fix = await chat.linkedCorrection('u1', done.text_key, { row: 1, field: 'russian', note: 'Уточни' });
  assert.equal(fix.ok, true, fix.error);
  assert.equal((await chat.linkedCorrection('u2', done.text_key, { row: 1, field: 'russian', note: 'Уточни' })).error, 'PERSONAL_TEXT_NOT_FOUND');
});

test('отзыв согласия и удаление аккаунта убирают заказы и порции dot', async t => {
  const f = await setup(t);
  const portion = (user, id) => f.run(`INSERT INTO library_portions(user_id,sha,ordinal,order_id,text_sha,from_n,from_off,to_n,to_off,chars,last,created_at)
    VALUES(?,?,0,?,?,0,0,0,9,9,0,'2026-12-31')`, [user, sha('a'), id, sha('b')]);
  for (const u of ['u1', 'u2']) await portion(u, (await f.dot.create(u, quote())).order_id);
  await f.artifacts.purgeAllForUser('u1');
  assert.deepEqual((await f.all('SELECT user_id FROM library_portions')).map(r => r.user_id), ['u2']);
  assert.deepEqual((await f.all('SELECT user_id FROM assistant_orders')).map(r => r.user_id), ['u2']);
  await f.run("INSERT INTO library_marks(user_id,sha,tag,at) VALUES('u2','a','x','')"); await f.run("INSERT INTO library_own_shelves VALUES('u2','i','x','{}',0,'','')");
  await require('../db/identityRepo').deleteUserData('u2');
  for (const table of ['library_tags', 'library_marks', 'library_marks_removed', 'library_own_shelves', 'library_portions', 'library_courses', 'library_positions', 'library_devices', 'library_connects', 'assistant_orders'])
    assert.deepEqual(await f.all('SELECT * FROM ' + table), [], table);
});

test('миграция вниз и вверх сохраняет старые заказы', async t => {
  const f = await people(t, { upTo: 152 });
  await f.run("INSERT INTO assistant_orders(order_id,user_id,inputs_json,title,created_at) VALUES('ao_old','u1','[]','Старый','2026-12-01')");
  await f.exec(f.migration(153));
  assert.equal((await createOrdersRepo({ db: f.db }).get('u1', 'ao_old')).title, 'Старый');
  await f.exec(f.down(153));
  assert.deepEqual((await f.all('SELECT * FROM assistant_orders')).map(r => [r.order_id, r.executor]), [['ao_old', undefined]]);
  await f.exec(f.migration(153));
  assert.equal((await createOrdersRepo({ db: f.db }).get('u1', 'ao_old')).title, 'Старый');
});
