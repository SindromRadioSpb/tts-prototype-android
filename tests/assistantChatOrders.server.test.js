'use strict';
// Material orders straight from the assistant's chat (spec 2026-12-11-assistant-chat-orders-design.md).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createOrderWork, INSTRUCTION_VERSION } = require('../assistant/orderWork');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const TEXT = 'שָׁלוֹם עוֹלָם\nמה שלומך';
const MIN = 60e3;

async function setup({ consent = { ok: true } } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner')");
  let t = Date.parse('2026-12-11T10:00:00Z');
  const clock = { now: () => new Date(t).toISOString(), add: ms => { t += ms; } };
  const repo = createOrdersRepo({ db, now: clock.now });
  const puts = [];
  const w = createOrderWork({ repo, now: clock.now, assistantName: async () => 'dot',
    artifacts: { hasConsentVersioned: async () => consent, put: async (u, d, art) => { puts.push(art); return { ok: true }; } } });
  return { repo, w, puts, clock };
}
const row = he => ({ he_plain: he, he_niqqud: he, translit: 'x', translit_ru: 'х', ru: 'п', en: 'e' });
async function finish(w, id, lines) {
  const r = await w.submitPart('ua', id, { row_from: 0, row_to: lines.length - 1, rows: lines.map(row) });
  assert.equal(r.ok, true, JSON.stringify(r));
  return w.finishOrder('ua', id);
}

test('create_material creates an order and hands it taken to this conversation', async () => {
  const { w, repo } = await setup();
  const r = await w.createMaterial('ua', { text: TEXT, title: 'Привет' });
  assert.ok(r.order && r.order.order_id, JSON.stringify(r));
  assert.equal(JSON.stringify(r.order.lines), JSON.stringify(['שָׁלוֹם עוֹלָם', 'מה שלומך']));
  assert.equal(r.instruction.version, INSTRUCTION_VERSION);
  assert.match(r.instruction.text, /best available/);
  assert.match(r.instruction.text, /Не откладывай доставку только из-за остаточных смысловых расхождений/);
  assert.match(r.instruction.text, /не создавай дубликат/);
  assert.equal(r.order.options._chat, undefined, 'the duplicate key stays on the server');
  assert.equal((await repo.get('ua', r.order.order_id)).status, 'TAKEN');
});

test('a taken older order does not replace the new one', async () => {
  const { w, repo } = await setup();
  const old = await repo.create('ua', { inputs: [{ type: 'text', text: 'ישן' }] });
  await repo.take('ua');
  const r = await w.createMaterial('ua', { text: TEXT });
  assert.notEqual(r.order.order_id, old.order_id);
  assert.equal((await repo.get('ua', r.order.order_id)).status, 'TAKEN');
});

test('the same text within 30 minutes returns the same order', async () => {
  const { w, clock } = await setup();
  const a = await w.createMaterial('ua', { text: TEXT });
  clock.add(5 * MIN);
  const b = await w.createMaterial('ua', { text: '‏שלום   עולם\n\nמה שלומך ' });
  assert.equal(b.order.order_id, a.order.order_id);
  clock.add(31 * MIN);
  const c = await w.createMaterial('ua', { text: TEXT });
  assert.notEqual(c.order.order_id, a.order.order_id);
});

test('a ready duplicate answers with the material', async () => {
  const { w } = await setup();
  const a = await w.createMaterial('ua', { text: TEXT });
  assert.equal((await finish(w, a.order.order_id, a.order.lines)).ok, true);
  const b = await w.createMaterial('ua', { text: TEXT });
  assert.equal(JSON.stringify(b), JSON.stringify({ ok: true, status: 'READY', order_id: a.order.order_id, text_key: 'assistant:' + a.order.order_id }));
});

test('no cloud consent: nothing is created', async () => {
  const s1 = await setup({ consent: { ok: false } });
  assert.equal((await s1.w.createMaterial('ua', { text: TEXT })).error, 'CLOUD_CONSENT_REQUIRED');
  assert.equal((await s1.repo.list('ua')).length, 0);
  const s2 = await setup({ consent: { ok: false, reconsent: true } });
  assert.equal((await s2.w.createMaterial('ua', { text: TEXT })).error, 'CLOUD_RECONSENT_REQUIRED');
});

test('limits: empty, too long, 20 an hour', async () => {
  const { w, clock } = await setup();
  assert.equal((await w.createMaterial('ua', { text: ' \n ' })).error, 'ORDER_EMPTY');
  assert.equal((await w.createMaterial('ua', { text: Array.from({ length: 1001 }, (_, i) => 'שורה ' + i).join('\n') })).error, 'ORDER_TOO_LONG');
  for (let i = 0; i < 20; i++) {
    const r = await w.createMaterial('ua', { text: 'מספר ' + i });
    assert.ok(r.order, JSON.stringify(r));
    await w.declineOrder('ua', r.order.order_id, 'test');   // keep under the open-orders limit
    clock.add(MIN);
  }
  const over = await w.createMaterial('ua', { text: 'עוד אחד' });
  assert.equal(over.error, 'CHAT_ORDERS_RATE_LIMIT');
  assert.equal(over.detail.limit, 20);
});

test('1000 rows in one personal lesson survive multipart delivery with all contextual glosses', async () => {
  const { w, puts, repo } = await setup();
  const lines = Array.from({ length: 1000 }, (_, i) => 'שלום עולם ' + (i + 1));
  const overflow = await w.createMaterial('ua', { text: lines.concat('עוד').join('\n') });
  assert.equal(overflow.error, 'ORDER_TOO_LONG');
  assert.deepEqual(overflow.detail, { limit: 1000, lines: 1001 });
  const { order } = await w.createMaterial('ua', { text: lines.join('\n'), title: 'Long private lesson' });
  assert.deepEqual(order.lines, lines);
  for (let from = 0; from < lines.length; from += 20) {
    const rows = lines.slice(from, from + 20).map(he => ({
      ...row(he), glosses: [{ gloss: 'привет' }, { gloss: 'мир' }],
    }));
    const part = await w.submitPart('ua', order.order_id, { row_from: from, row_to: from + rows.length - 1, rows });
    assert.equal(part.ok, true);
    assert.equal(part.accepted_rows, rows.length);
    assert.equal(part.gloss_rows_rejected, undefined);
    assert.deepEqual(part.missing_ranges, from + rows.length === 1000 ? [] : [[from + rows.length, 999]]);
  }
  const done = await w.finishOrder('ua', order.order_id);
  assert.equal(done.status, 'READY');
  assert.equal(puts.length, 1);
  const saved = puts[0].payload.texts[0];
  assert.equal(saved.rows.length, 1000);
  assert.equal(saved.word_gloss_ai_layer.rows.length, 1000);
  assert.deepEqual(saved.rows.map(r => r.hebrew_plain), lines);
  assert.equal((await repo.get('ua', order.order_id)).status, 'READY');
});

test('the source reaches the material', async () => {
  const { w, puts } = await setup();
  const a = await w.createMaterial('ua', { text: TEXT, source: { kind: 'image', name: 'page.jpg' } });
  await finish(w, a.order.order_id, a.order.lines);
  const meta = puts[0].payload.texts[0].source_meta.assistant;
  assert.equal(JSON.stringify(meta.source), JSON.stringify({ kind: 'image', name: 'page.jpg' }));
  assert.equal(meta.ordered_from, 'chat');
  const b = await w.createMaterial('ua', { text: 'אחר', source: { kind: 'video' } });
  await finish(w, b.order.order_id, b.order.lines);
  assert.equal(JSON.stringify(puts[1].payload.texts[0].source_meta.assistant.source), JSON.stringify({ kind: 'chat' }));
});

test('confirmed bibliography and batch cross delivery; changing them cannot silently duplicate or overwrite it', async () => {
  const { w, puts } = await setup();
  const catalog={publication:'נכון',issue:'1',year:2024,author:'תמר רז',pages:'9–13',genre:'סיפור',position:10,batch_id:'first-batch'};
  assert.equal((await w.createMaterial('ua',{text:TEXT,catalog:{...catalog,position:1.3}})).error,'ORDER_CATALOG_INVALID');
  const r=await w.createMaterial('ua',{text:TEXT,catalog});
  const done=await finish(w,r.order.order_id,r.order.lines);
  const {batch_id,...bibliography}=catalog, meta=puts[0].payload.texts[0].source_meta;
  assert.deepEqual(meta.bibliography,bibliography);
  assert.deepEqual(meta.intake,{batch:batch_id});
  assert.equal(meta.assistant.order_id,r.order.order_id);
  assert.equal((await w.createMaterial('ua',{text:TEXT,catalog})).text_key,done.text_key);
  const conflict=await w.createMaterial('ua',{text:TEXT,catalog:{...catalog,position:12}});
  assert.equal(conflict.error,'ORDER_CATALOG_CONFLICT');
  assert.equal(conflict.text_key,done.text_key);
  assert.equal(puts.length,1);
});

test('an order from the site carries no chat source', async () => {
  const { w, repo, puts } = await setup();
  const o = await repo.create('ua', { inputs: [{ type: 'text', text: 'מהאתר' }] });
  const n = await w.nextOrder('ua');
  await finish(w, o.order_id, n.order.lines);
  assert.equal(puts[0].payload.texts[0].source_meta.assistant.ordered_from, undefined);
});

test('instruction advertises the current personal order limit', () => {
  assert.equal(INSTRUCTION_VERSION, 26);
  const text = fs.readFileSync(path.join(__dirname, '..', 'assistant', 'instruction.md'), 'utf8');
  assert.match(text, /create_material/);
  assert.match(text, /\[\?\]/);
  assert.match(text, /1000/);
});

test('order_status of a ready order names the material', async () => {
  const { w } = await setup();
  const a = await w.createMaterial('ua', { text: TEXT });
  await finish(w, a.order.order_id, a.order.lines);
  assert.equal((await w.orderStatus('ua', a.order.order_id)).text_key, 'assistant:' + a.order.order_id);
});

test('a complete personal chapter survives delivery, same request reopens its link', async () => {
  const { w, repo, puts } = await setup();
  const chapter = { title: 'Practice', source_name: 'sheet', page: 3, source_he: 'שאלה', translation: 'Вопрос',
    goal: 'Цель', explanation: 'Разбор', example: 'Пример', question: 'Сколько?', choices: ['4','6'], correct: 2, feedback: 'Расчёт' };
  const result = await w.createStudyChapter('ua', chapter);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.deepEqual(puts[0].payload.texts[0].source_meta.study_chapter, chapter);
  assert.equal((await w.createStudyChapter('ua', chapter)).text_key, result.text_key);
  assert.equal((await repo.list('ua')).length, 1);
  assert.equal((await repo.get('ua',result.text_key.slice('assistant:'.length))).inputs, null);
});

test('study-page references cannot cross accounts and choices need one valid answer', () => {
  const { sourcePages, chapterFrom } = require('../assistant/studyChapter');
  const pages = sourcePages(), image = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z';
  const ticket=pages.prepare('ua');
  assert.equal(pages.ticketOwner(ticket),'ua');
  assert.equal(pages.upload(ticket,Buffer.from('not an image')),null);
  const ref = pages.upload(ticket,Buffer.from(image.split(',')[1],'base64'));
  assert.equal(pages.ticketOwner(ticket),undefined);
  assert.ok(ref);
  assert.equal(pages.read('ub',ref), null);
  assert.equal(pages.read('ua',ref), image);
  assert.equal(chapterFrom({choices:['a','a'], correct:1}), null);
});

// Ф1.2c (spec 2026-12-16 Д8): the «Перевод» order of a recognized recording.
test('instruction explains the translation order of a recognized recording', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'assistant', 'instruction.md'), 'utf8');
  const AT = require('../public/js/assistant-translation.js');
  const sec = text.slice(text.indexOf('## Перевод распознанной записи'));
  assert.ok(sec.length > 200, 'section present');
  assert.ok(sec.includes(AT.NOTE.slice(0, 30)), 'names the order by its fixed request');
  assert.match(sec, /hebrew_plain/);
  assert.match(sec, /Dicta/);
  assert.match(sec, /Возьми мои заказы в LinguistPro/);
});
