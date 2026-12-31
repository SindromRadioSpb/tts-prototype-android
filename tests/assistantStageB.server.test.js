'use strict';
// Assistant stage B, Task 1: order options, retry, assistant name, provider provenance.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const sqlite3 = require('sqlite3');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createOrderWork, INSTRUCTION_VERSION } = require('../assistant/orderWork');
const { install } = require('../assistant/routes');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const LINES = ['שלום עולם', 'מה שלומך'];

async function work({ options = {}, name = 'dot (ChatGPT)' } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner')");
  const repo = createOrdersRepo({ db });
  const puts = [];
  const w = createOrderWork({ repo, assistantName: async () => name,
    artifacts: { hasConsentVersioned: async () => ({ ok: true }), put: async (u, d, art) => { puts.push(art); return { ok: true }; } } });
  const o = await repo.create('ua', { inputs: [{ type: 'text', text: LINES.join('\n') }], options, title: 'Урок' });
  await w.nextOrder('ua');
  return { repo, w, o, puts, db };
}
const full = (he, extra = {}) => ({ he_plain: he, he_niqqud: he, translit: 'x', translit_ru: 'х', ru: 'п', en: 'e', ...extra });

test('instruction is version 25 and explains every option', () => {
  assert.equal(INSTRUCTION_VERSION, 26);
  const text = fs.readFileSync(path.join(__dirname, '..', 'assistant', 'instruction.md'), 'utf8');
  for (const k of ['niqqud', 'translit', 'en', 'context']) assert.match(text, new RegExp('options\\.' + k));
});

test('options switch required fields: niqqud/translit/en off → only he_plain and ru are required', async () => {
  const { w, o } = await work({ options: { niqqud: false, translit: false, en: false } });
  const r = await w.submitPart('ua', o.order_id, { row_from: 0, row_to: 1, rows: LINES.map(he => ({ he_plain: he, ru: 'п' })) });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('en is required by default (options.en absent) — matches the instruction', async () => {
  const { w, o } = await work();
  const r = await w.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [full(LINES[0], { en: '' })] });
  assert.equal(r.error, 'ROW_FIELD_MISSING'); assert.equal(r.detail.field, 'en');
});

test('context:false drops a submitted AI layer without a defect', async () => {
  const { w, o, repo } = await work({ options: { context: false } });
  const glosses = [{ gloss: 'мир' }, { gloss: 'мир' }];
  const r = await w.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [full(LINES[0], { glosses })] });
  assert.equal(r.ok, true, JSON.stringify(r));
  const ev = (await repo.events('ua', o.order_id)).find(e => e.type === 'part_accepted');
  assert.equal(ev.detail.gloss_rows, 0);
});

test('finish marks provider assistant on the text and every row', async () => {
  const { w, o, puts } = await work();
  const glosses = [{ gloss: 'привет' }, { gloss: 'мир' }];
  await w.submitPart('ua', o.order_id, { row_from: 0, row_to: 1, rows: [full(LINES[0], { glosses }), full(LINES[1])] });
  assert.equal((await w.finishOrder('ua', o.order_id)).ok, true);
  const text = puts[0].payload.texts[0];
  assert.equal(text.source_meta.provider, 'assistant');
  assert.equal(text.source_meta.assistant.name, 'dot (ChatGPT)');
  assert.equal(text.source_meta.assistant.gloss_rows, 1);
  for (const r of text.rows) {
    assert.equal(r.translation_provider, 'assistant');
    assert.deepEqual(r.translation_meta, { assistant_name: 'dot (ChatGPT)', order_id: o.order_id });
  }
});

test('a FAILED or DECLINED order keeps its text so it can be retried', async () => {
  const { w, o, repo } = await work();
  assert.equal((await w.declineOrder('ua', o.order_id, 'не иврит')).ok, true);
  const back = await repo.retry('ua', o.order_id);
  assert.equal(back.status, 'QUEUED'); assert.equal(back.attempts, 0); assert.equal(back.last_error, null);
  assert.deepEqual((await w.nextOrder('ua')).order.lines, LINES);
  assert.equal(await repo.retry('ua', o.order_id), null);
});

// ── routes ──
async function harness() {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql') + mig('125_assistant_connection_scope.sql') + mig('130_assistant_receiver.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner')");
  const app = express();
  let base = '';
  install(app, {
    db, origin: () => base,
    requireUser: async (req, res) => { const id = req.get('x-test-user'); if (!id) { res.status(401).json({ ok: false }); return null; } return { user: { id, role: 'learner' }, session: { csrf: 'c-' + id } }; },
    requireCsrf: (req, res, auth) => (req.get('X-LP-CSRF') === auth.session.csrf ? true : (res.status(403).json({ ok: false }), false)),
    artifacts: { hasConsentVersioned: async () => ({ ok: true }), put: async () => ({ ok: true }) },
  });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const as = (user, method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-test-user': user, 'X-LP-CSRF': 'c-' + user }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { db, as, close: () => new Promise(r => server.close(r)) };
}

test('retry puts a FAILED order back in the queue with a clean slate', async (t) => {
  const h = await harness(); t.after(h.close);
  const id = (await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום' })).body.order.order_id;
  assert.equal((await h.as('ua', 'POST', `/api/me/assistant/orders/${id}/retry`)).body.error, 'ORDER_STATE');
  await exec(h.db, `UPDATE assistant_orders SET status='FAILED', attempts=3, last_error='ORDER_ROWS_MISSING' WHERE order_id='${id}'`);
  assert.equal((await h.as('ub', 'POST', `/api/me/assistant/orders/${id}/retry`)).status, 404);
  const r = await h.as('ua', 'POST', `/api/me/assistant/orders/${id}/retry`);
  assert.equal(r.status, 200);
  assert.equal(r.body.order.status, 'QUEUED'); assert.equal(r.body.order.attempts, 0); assert.equal(r.body.order.last_error, null);
  assert.ok(r.body.order.events.some(e => e.type === 'retried'));
});

test('assistant name is trimmed to 40 and stored as plain text', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.equal((await h.as('ua', 'PATCH', '/api/me/assistant/connection', { assistant_name: 'dot' })).body.error, 'NO_CONNECTION');
  await exec(h.db, "INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at) VALUES('cn1','ua','ac1','ChatGPT','2026-12-10T00:00:00Z')");
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.connection.assistant_name, 'ChatGPT');
  assert.equal((await h.as('ua', 'PATCH', '/api/me/assistant/connection', { assistant_name: '   ' })).body.error, 'NAME_REQUIRED');
  const r = await h.as('ua', 'PATCH', '/api/me/assistant/connection', { assistant_name: '  <b>dot</b>\n' + 'x'.repeat(60) });
  assert.equal(r.status, 200);
  assert.equal(r.body.connection.assistant_name.length, 40);
  assert.ok(!r.body.connection.assistant_name.includes('\n'));
  assert.ok(r.body.connection.assistant_name.startsWith('<b>dot</b> x'));
});

// ChatGPT's directory review requires explicit tool annotations that match behaviour (plugin guidelines 6.3).
test('every MCP tool carries explicit annotations; only order_status is read-only; decline, submit_correction and finish_order are destructive (a correction overwrites the material)', () => {
  const { TOOLS } = require('../assistant/mcp');
  for (const t of TOOLS) {
    for (const k of ['readOnlyHint', 'destructiveHint', 'openWorldHint']) assert.equal(typeof t.annotations[k], 'boolean', t.name + '.' + k);
    assert.equal(t.annotations.openWorldHint, false);
    assert.equal(t.annotations.readOnlyHint, ['read_grammar_topic','start_word_review','read_study_profile','read_learning_plan','suggest_plan_materials','preview_video_order','read_video_lesson','preview_video_edit','read_study_guide','read_study_page', 'search_public_materials','read_public_fragment','start_hebrew_practice','prepare_spoken_dialogue', 'find_spoken_examples', 'search_personal_lessons', 'order_status', 'line_correction_status', 'personal_catalog_status'].includes(t.name), t.name);
    assert.equal(t.annotations.destructiveHint, ['undo_word_review','submit_personal_atlas_part','apply_video_edit','change_study_guide','decline_order', 'submit_correction', 'finish_order', 'undo_line_correction'].includes(t.name), t.name);
  }
  assert.doesNotMatch(TOOLS.find(t => t.name === 'submit_part').description, /optional en/);
});

// Probe 3.11.971: the assistant lost the thread mid-order and next_order answered {order:null} for 4 hours.
test('next_order gives back the assistant\'s own unfinished order with what is still missing', async () => {
  const { w, o } = await work();
  await w.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [full(LINES[0])] });
  const again = await w.nextOrder('ua');
  assert.equal(again.order.order_id, o.order_id);
  assert.equal(again.order.retry, true);
  assert.deepEqual(again.order.missing_ranges, [[1, 1]]);
  assert.match(again.instruction.text, /missing_ranges/);
});
