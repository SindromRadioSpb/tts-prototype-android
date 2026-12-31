'use strict';
// Owner, 2026-12-16: a 40-minute recording is 768 rows (~190 KB in one tool answer); 4000 rows would be ~1 MB.
// A correction order is read in pages of 200 rows: next_order gives the first page, order_status { row_from } the next.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createOrderWork, CORRECTION_PAGE_ROWS } = require('../assistant/orderWork');
const { createPersonalCorrections } = require('../lib/personalCorrections');
const { TOOLS } = require('../assistant/mcp');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));

async function setup(n) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('105_publication_corrections.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('own','owner')");
  const rows = Array.from({ length: n }, (_, i) => ({ row_id: 's' + i, order_index: i, hebrew_plain: 'שורה ' + i, hebrew_niqqud: '', russian: '', translit: '', translit_ru: '' }));
  const cloud = new Map([['tk-1', JSON.stringify({ texts: [{ title: 'Запись', rows }] })]]);
  const artifacts = {
    hasConsentVersioned: async () => ({ ok: true }), put: async (uid, device, a) => { cloud.set(a.artifact_key, JSON.stringify(a.payload)); return { ok: true }; },
    listWithMeta: async () => [...cloud.keys()].map(k => ({ artifact_key: k, updated_at: 'x', title: 'Запись' })),
    get: async (uid, key) => cloud.has(key) ? { artifact_key: key, payload_json: cloud.get(key), updated_at: 'x' } : null,
    payloadJsonFor: async row => row.payload_json,
  };
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => 'own' });
  const w = createOrderWork({ repo: createOrdersRepo({ db }), artifacts, assistantName: async () => 'ChatGPT', corrections: async uid => pc.forUser(uid) });
  return w;
}

test('a long correction order comes in pages: the first with next_order, the rest through order_status', async () => {
  assert.equal(CORRECTION_PAGE_ROWS, 200);
  const w = await setup(450);
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'Перевод распознанной записи.', fields: ['russian'] });
  const n = await w.nextOrder('ua');
  const t = n.order.text;
  assert.equal(t.rows.length, 200);
  assert.equal(t.rows_total, 450);
  assert.equal(t.row_from, 0);
  assert.equal(t.next_row_from, 200);
  const p2 = await w.orderStatus('ua', n.order.order_id, { row_from: 200 });
  assert.equal(p2.text.rows.length, 200);
  assert.equal(p2.text.rows[0].order_index, 200);
  assert.equal(p2.text.next_row_from, 400);
  const p3 = await w.orderStatus('ua', n.order.order_id, { row_from: 400 });
  assert.equal(p3.text.rows.length, 50);
  assert.equal(p3.text.next_row_from, null);
  assert.equal((await w.orderStatus('ua', n.order.order_id)).text, undefined, 'without row_from the status stays small');
});

test('a short correction order still comes whole, with next_row_from null', async () => {
  const w = await setup(3);
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const t = (await w.nextOrder('ua')).order.text;
  assert.equal(t.rows.length, 3);
  assert.equal(t.rows_total, 3);
  assert.equal(t.next_row_from, null);
});

test('order_status takes an optional row_from', () => {
  const tool = TOOLS.find(x => x.name === 'order_status');
  assert.equal(tool.inputSchema.properties.row_from.type, 'integer');
  assert.deepEqual(tool.inputSchema.required, ['order_id']);
});

test('instruction tells the assistant to read long corrections in pages and to rebuild consonant-only transliteration', () => {
  const text = fs.readFileSync(path.join(__dirname, '..', 'assistant', 'instruction.md'), 'utf8');
  assert.match(text, /^version: 26\b/);
  assert.match(text, /next_row_from/);
  assert.match(text, /order_status` с `order_id` и `row_from`/);
  assert.match(text, /по одним согласным/);
});

// Owner 2026-12-16: the recognized recording came back without the «В контексте (ИИ)» layer — the «Перевод» order
// did not allow the field and the instruction did not ask for it.
test('the «Перевод» order of a recognized recording asks for the «В контексте (ИИ)» layer in every row', () => {
  const T = require('../public/js/assistant-translation.js');
  assert.ok(T.FIELDS.includes('gloss'));
  assert.match(T.NOTE, /В контексте \(ИИ\)/);
  const text = require('fs').readFileSync(require('path').join(__dirname, '../assistant/instruction.md'), 'utf8');
  assert.match(text, /^version: 26\b/m);
  const section = text.slice(text.indexOf('## Перевод распознанной записи'), text.indexOf('## Опечатки'));
  assert.match(section, /`gloss`/);
  assert.match(section, /в каждой\*\* строке/);
});
