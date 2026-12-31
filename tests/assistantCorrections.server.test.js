'use strict';
// Assistant corrections, release A, Task 2 (plan docs/superpowers/plans/2026-12-11-assistant-corrections.md): a correction
// order on a whole material, the assistant's submit_correction, finish, the person's view of the changes and rollback.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { createOrderWork, INSTRUCTION_VERSION } = require('../assistant/orderWork');
const { createPersonalCorrections } = require('../lib/personalCorrections');
const { TOOLS } = require('../assistant/mcp');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));

function copy(rows) {
  return JSON.stringify({ texts: [{ title: 'Рассказ', rows: rows.map((r, i) => ({ row_id: 's' + i, order_index: i, hebrew_plain: r[0], hebrew_niqqud: r[0],
    russian: r[1], translit: 'tr' + i, translit_ru: 'тр' + i })) }] });
}
const ROWS = [['מחסום', 'шлагбаум'], ['יש מחסום', 'есть шлагбаум'], ['ים', 'море']];

async function setup({ wrap = j => j } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('105_publication_corrections.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner'),('own','owner')");
  const clouds = { ua: new Map([['tk-1', copy(ROWS)]]), ub: new Map([['tk-b', copy([['ים', 'море']])]]) };
  const artifacts = {
    hasConsentVersioned: async () => ({ ok: true }), put: async (uid, device, artifact) => {
      clouds[uid].set(artifact.artifact_key, JSON.stringify(artifact.payload));
      return { ok: true };
    },
    listWithMeta: async uid => [...(clouds[uid] || new Map()).keys()].map(k => ({ artifact_key: k, updated_at: 'x', title: 'Рассказ' })),
    get: async (uid, key) => clouds[uid] && clouds[uid].has(key) ? { artifact_key: key, payload_json: clouds[uid].get(key), updated_at: 'x' } : null,
    payloadJsonFor: async row => row.payload_json,
  };
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => 'own' });
  const repo = createOrdersRepo({ db });
  const w = createOrderWork({ repo, artifacts, assistantName: async () => 'ChatGPT', corrections: async uid => wrap(await pc.forUser(uid)) });
  return { db, repo, w, pc, clouds };
}
const ALL = ['russian', 'hebrew_niqqud', 'translit', 'translit_ru'];

test('a correction order: note and fields required, the text must be in the person\'s cloud copy', async () => {
  const { w } = await setup();
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: '  ', fields: ALL })).error, 'NOTE_REQUIRED');
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: [] })).error, 'FIELDS_REQUIRED');
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['english'] })).error, 'FIELDS_REQUIRED');
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-b', note: 'x', fields: ALL })).error, 'PERSONAL_TEXT_NOT_FOUND', 'another person\'s text');
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ALL, rows: [7] })).error, 'ROWS_INVALID');
  const r = await w.orderCorrection('ua', { text_key: 'tk-1', note: 'Слово מחסום везде — «блокпост»\u0007', fields: ['russian'], rows: [1, 0, 1] });
  assert.equal(r.ok, true);
  assert.equal(r.order.kind, 'correction');
  assert.equal(r.order.title, 'Рассказ');
  assert.deepEqual(r.order.inputs, [{ type: 'correction', text_key: 'tk-1', note: 'Слово מחסום везде — «блокпост»', fields: ['russian'], rows: [0, 1] }]);
});

test('next_order hands the material with its scope; submit_correction journals the changes, out-of-order ones are refused', async () => {
  const { w, pc } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'мחסום — блокпост', fields: ['russian', 'translit'], rows: [0, 1] });
  const n = await w.nextOrder('ua');
  assert.equal(n.order.kind, 'correction');
  assert.equal(n.order.note, 'мחסום — блокпост');
  assert.deepEqual(n.order.fields, ['russian', 'translit']);
  assert.deepEqual(n.order.text.rows.map(r => [r.order_index, r.in_scope, r.russian, r.translit]), [[0, true, 'шлагбаум', 'tr0'], [1, true, 'есть шлагбаум', 'tr1'], [2, false, 'море', 'tr2']]);
  assert.ok(!('lines' in n.order));
  assert.equal(n.instruction.version, INSTRUCTION_VERSION);
  assert.match(n.instruction.text, /submit_correction/);
  const id = n.order.order_id;
  const r = await w.submitCorrection('ua', id, { changes: [
    { order_index: 0, field: 'russian', replacement: 'блокпост' },
    { order_index: 1, field: 'russian', replacement: 'есть блокпост' },
    { order_index: 2, field: 'russian', replacement: 'морской' },
    { order_index: 0, field: 'hebrew_niqqud', replacement: 'מַחְסוֹם' },
    { order_index: 1, field: 'translit', replacement: 'yesh makhsom' },
  ] });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')), ['pending:', 'pending:', 'rejected:ROW_NOT_IN_ORDER', 'rejected:FIELD_NOT_IN_ORDER', 'pending:']);
  assert.equal(r.accepted, 3);
  const mine = await (await pc.forUser('ua')).pending();
  assert.deepEqual(mine.map(c => [c.order_index, c.field, c.expected, c.replacement]), [[0, 'russian', 'шлагбаум', 'блокпост'], [1, 'russian', 'есть шлагбаум', 'есть блокпост'], [1, 'translit', 'tr1', 'yesh makhsom']]);
  const again = await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }, { order_index: 1, field: 'russian', replacement: 'есть блокпост' },
    { order_index: 2, field: 'russian', replacement: 'морской' }, { order_index: 0, field: 'hebrew_niqqud', replacement: 'מַחְסוֹם' }, { order_index: 1, field: 'translit', replacement: 'yesh makhsom' }] });
  assert.equal(again.accepted, 3, 'resending the same changes is safe');
  assert.equal((await (await pc.forUser('ua')).pending()).length, 3);
  assert.equal((await w.submitCorrection('ub', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'x' }] })).error, 'ORDER_NOT_FOUND');
  assert.equal((await w.submitCorrection('ua', id, { changes: [] })).error, 'CHANGES_INVALID');
});

test('finish: READY with the number of changes; no accepted change → NO_CHANGES; the person sees and rolls back the changes', async () => {
  const { w, pc, repo } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'переведи проще', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  assert.equal((await w.finishOrder('ua', id)).error, 'NO_CHANGES');
  await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }, { order_index: 2, field: 'russian', replacement: 'морюшко' }] });
  const f = await w.finishOrder('ua', id);
  assert.deepEqual([f.ok, f.status, f.changes], [true, 'READY', 2]);
  assert.equal((await repo.get('ua', id)).status, 'READY');
  const seen = await w.correctionChanges('ua', id);
  assert.deepEqual(seen.request, { note: 'переведи проще', fields: ['russian'], rows: null }, 'the request itself travels with its changes');
  assert.deepEqual(seen.changes.map(c => [c.order_index, c.field, c.before, c.after, c.status]), [[0, 'russian', 'шлагбаум', 'блокпост', 'pending'], [2, 'russian', 'море', 'морюшко', 'pending']]);
  assert.equal((await w.correctionChanges('ub', id)).error, 'ORDER_NOT_FOUND');
  // one place back: a waiting change is withdrawn
  const one = await w.rollbackCorrection('ua', id, { correction_id: seen.changes[1].correction_id });
  assert.equal(one.ok, true);
  assert.deepEqual((await (await pc.forUser('ua')).pending()).map(c => c.order_index), [0]);
  assert.equal((await w.rollbackCorrection('ua', id, { correction_id: 'pcr_000000000000000000000000' })).error, 'CORRECTION_NOT_FOUND');
  // everything back
  assert.equal((await w.rollbackCorrection('ua', id, {})).ok, true);
  assert.deepEqual(await (await pc.forUser('ua')).pending(), []);
});

test('submit_correction among the tools, annotated; instruction version 25', () => {
  const names = TOOLS.map(t => t.name);
  assert.deepEqual(names, ['read_study_profile','read_learning_plan','propose_learning_plan','suggest_plan_materials','propose_learning_result','start_word_review','save_word_review','undo_word_review','read_grammar_topic','preview_video_order','read_video_lesson','preview_video_edit','apply_video_edit','prepare_study_page_upload','read_study_guide','change_study_guide','read_study_page','create_study_chapter','start_personal_atlas','prepare_personal_atlas_image_upload','personal_atlas_draft_status','submit_personal_atlas_part','validate_personal_atlas','finish_personal_atlas','preview_personal_catalog','personal_catalog_status','search_public_materials','read_public_fragment','start_hebrew_practice','prepare_spoken_dialogue', 'find_spoken_examples', 'search_personal_lessons', 'open_line_correction', 'line_correction_status', 'undo_line_correction', 'create_material', 'next_order', 'submit_part', 'submit_correction', 'finish_order', 'decline_order', 'order_status']);
  const t = TOOLS.find(x => x.name === 'submit_correction');
  assert.deepEqual(t.annotations, { readOnlyHint: false, destructiveHint: true, openWorldHint: false });
  assert.deepEqual(t.inputSchema.required, ['order_id', 'changes']);
  assert.equal(INSTRUCTION_VERSION, 26);
});

// ── the person's routes ──
test('routes: order a correction, see its changes, roll back; another person gets 404', async (t) => {
  const express = require('express');
  const { install } = require('../assistant/routes');
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql') + mig('125_assistant_connection_scope.sql') + mig('130_assistant_receiver.sql') + mig('105_publication_corrections.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner'),('own','owner')");
  const clouds = { ua: new Map([['tk-1', copy(ROWS)]]) };
  const artifacts = {
    hasConsentVersioned: async () => ({ ok: true }), put: async (uid, device, artifact) => {
      clouds[uid].set(artifact.artifact_key, JSON.stringify(artifact.payload));
      return { ok: true };
    },
    listWithMeta: async uid => [...(clouds[uid] || new Map()).keys()].map(k => ({ artifact_key: k, updated_at: 'x', title: 'Рассказ' })),
    get: async (uid, key) => clouds[uid] && clouds[uid].has(key) ? { artifact_key: key, payload_json: clouds[uid].get(key), updated_at: 'x' } : null,
    payloadJsonFor: async row => row.payload_json,
  };
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => 'own' });
  const app = express();
  let base = '';
  const hooks = install(app, { db, origin: () => base, artifacts, corrections: uid => pc.forUser(uid),
    requireUser: async (req, res) => { const id = req.get('x-test-user'); if (!id) { res.status(401).json({ ok: false }); return null; } return { user: { id, role: 'learner' }, session: { csrf: 'c-' + id } }; },
    requireCsrf: (req, res, auth) => (req.get('X-LP-CSRF') === auth.session.csrf ? true : (res.status(403).json({ ok: false }), false)) });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  t.after(() => new Promise(r => server.close(r)));
  base = 'http://127.0.0.1:' + server.address().port;
  const as = (user, method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json', 'x-test-user': user, 'X-LP-CSRF': 'c-' + user }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  assert.equal((await as('ua', 'POST', '/api/me/assistant/corrections', { text_key: 'tk-1', note: 'x', fields: ['russian'] })).body.error, 'NO_CONNECTION');
  await exec(db, "INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at) VALUES ('c1','ua','cl','ChatGPT','2026-12-11')");
  assert.equal((await as('ua', 'POST', '/api/me/assistant/corrections', { text_key: 'tk-1', note: '', fields: ['russian'] })).status, 400);
  assert.equal((await as('ua', 'POST', '/api/me/assistant/corrections', { text_key: 'nope', note: 'x', fields: ['russian'] })).status, 404);
  const made = await as('ua', 'POST', '/api/me/assistant/corrections', { text_key: 'tk-1', note: 'проще', fields: ['russian'] });
  assert.equal(made.status, 201);
  assert.equal(made.body.order.kind, 'correction');
  assert.deepEqual(made.body.order.correction, { text_key: 'tk-1', note: 'проще', fields: ['russian'], rows: null });
  const id = made.body.order.order_id;
  const list = await as('ua', 'GET', '/api/me/assistant');
  assert.equal(list.body.orders[0].kind, 'correction');
  assert.equal(list.body.orders[0].lines, null);
  // the assistant works through the order work the routes use
  await hooks.work.nextOrder('ua');
  await hooks.work.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] });
  await hooks.work.finishOrder('ua', id);
  const seen = await as('ua', 'GET', `/api/me/assistant/orders/${id}/changes`);
  assert.equal(seen.status, 200);
  assert.deepEqual(seen.body.changes.map(c => [c.order_index, c.before, c.after]), [[0, 'шлагбаум', 'блокпост']]);
  assert.equal((await as('ub', 'GET', `/api/me/assistant/orders/${id}/changes`)).status, 404);
  assert.equal((await as('ub', 'POST', `/api/me/assistant/orders/${id}/rollback`, {})).status, 404);
  const back = await as('ua', 'POST', `/api/me/assistant/orders/${id}/rollback`, { correction_id: seen.body.changes[0].correction_id });
  assert.equal(back.status, 200);
  assert.equal(back.body.rolled_back, 1);
});

test('undo of an applied change the cloud copy does not show yet says so, and can be retried later', async () => {
  const { w, pc, clouds } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] });
  await w.finishOrder('ua', id);
  const mine = await pc.forUser('ua');
  const c = (await mine.pending())[0];
  await mine.receipt(c.correction_id, { result: 'applied' });
  // the device applied it but its upload did not reach the cloud copy yet
  const r = await w.rollbackCorrection('ua', id, { correction_id: c.correction_id });
  assert.equal(r.error, 'ROLLBACK_REJECTED');
  assert.equal(r.detail.code, 'CORRECTION_EXPECTED_MISMATCH');
  clouds.ua.set('tk-1', copy([['מחסום', 'блокпост'], ['יש מחסום', 'есть шлагбаум'], ['ים', 'море']]));
  const again = await w.rollbackCorrection('ua', id, { correction_id: c.correction_id });
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.deepEqual((await mine.pending()).map(x => [x.field, x.replacement]), [['russian', 'шлагбаум']]);
});

test('a declined correction takes back the changes it had already submitted', async () => {
  const { w, pc } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] });
  assert.equal((await (await pc.forUser('ua')).pending()).length, 1);
  const d = await w.declineOrder('ua', id, 'пожелание не о материале');
  assert.equal(d.ok, true);
  assert.deepEqual(await (await pc.forUser('ua')).pending(), [], 'nothing half-done reaches the device');
});


test('correction work reads the plain cloud copy, never the per-row AI layer', async () => {
  const { w } = await setup({ wrap: j => Object.assign(Object.create(j), { text: async () => { throw new Error('layer read'); } }) });
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] })).ok, true);
  const id = (await w.nextOrder('ua')).order.order_id;
  assert.equal((await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] })).accepted, 1);
});

test('next_order never hands a correction out as a material, however many lost their text', async () => {
  const { w, clouds } = await setup();
  for (let i = 0; i < 7; i++) assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x' + i, fields: ['russian'] })).ok, true);
  clouds.ua.delete('tk-1');
  assert.deepEqual(await w.nextOrder('ua'), { order: null });
});

test('a change the device found already in place counts as applied: shown, undoable, in the feed', async () => {
  const { w, pc, clouds } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] });
  await w.finishOrder('ua', id);
  const mine = await pc.forUser('ua');
  const c = (await mine.pending())[0];
  await mine.receipt(c.correction_id, { result: 'noop' });
  const seen = await w.correctionChanges('ua', id);
  assert.deepEqual(seen.changes.map(x => [x.order_index, x.before, x.after, x.status]), [[0, 'шлагбаум', 'блокпост', 'applied']]);
  assert.deepEqual((await mine.applied({ after: 0 })).map(x => x.correction_id), [c.correction_id]);
  clouds.ua.set('tk-1', copy([['מחסום', 'блокпост'], ['יש מחסום', 'есть шлагбаум'], ['ים', 'море']]));
  assert.equal((await w.rollbackCorrection('ua', id, { correction_id: c.correction_id })).ok, true);
  const rev = (await mine.pending())[0];
  assert.equal(rev.replacement, 'шлагбаум');
  await mine.receipt(rev.correction_id, { result: 'applied' });
  assert.equal((await w.correctionChanges('ua', id)).changes[0].status, 'rolled_back', 'the reverse closes the original');
});

test('changes journaled as «noop» by the 3.11.976–977 race are shown and undoable', async () => {
  const { w, pc, db, clouds } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] });
  await w.finishOrder('ua', id);
  await exec(db, "UPDATE publication_corrections SET status='noop' WHERE status='pending'");
  const seen = await w.correctionChanges('ua', id);
  assert.deepEqual(seen.changes.map(x => x.status), ['applied']);
  clouds.ua.set('tk-1', copy([['מחסום', 'блокпост'], ['יש מחסום', 'есть шлагбаум'], ['ים', 'море']]));
  assert.equal((await w.rollbackCorrection('ua', id, {})).ok, true);
  assert.equal((await (await pc.forUser('ua')).pending())[0].replacement, 'шлагбаум');
});

// ── release B: the «В контексте (ИИ)» layer of the rows the assistant changes ──
test('layer: the assistant sees each row\'s words and layer, and sends the new layer with the new translation', async () => {
  const { rowGlossInput } = require('../publication/glossRowKey');
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('105_publication_corrections.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('own','owner')");
  const clouds = { ua: new Map([['tk-1', copy([['יש מחסום', 'есть шлагбаум'], ['ים', 'море']])]]) };
  const artifacts = { listWithMeta: async () => [], payloadJsonFor: async r => r.payload_json,
    get: async (uid, key) => clouds[uid] && clouds[uid].has(key) ? { artifact_key: key, payload_json: clouds[uid].get(key), updated_at: 'x' } : null };
  const L = (...g) => ({ glosses: g.map(x => ({ gloss: x })), mwe: [] });
  const cache = new Map([['יש מחסום|есть шлагбаум', L('есть', 'шлагбаум')]]);
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => 'own', aiRow: row => cache.get(row.he + '|' + row.ru) || null });
  const w = createOrderWork({ repo: createOrdersRepo({ db }), artifacts, assistantName: async () => 'ChatGPT', corrections: uid => pc.forUser(uid) });
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'מחסום — блокпост', fields: ['russian', 'gloss'] })).ok, true);
  const n = await w.nextOrder('ua');
  assert.deepEqual(n.order.fields, ['russian', 'gloss']);
  assert.deepEqual(n.order.text.rows[0].words, rowGlossInput({ hebrew_niqqud: 'יש מחסום', russian: 'x' }).words.map(x => x.w));
  assert.deepEqual(n.order.text.rows[0].context_ai, L('есть', 'шлагбаум'));
  assert.equal(n.order.text.rows[1].context_ai, null);
  assert.match(n.instruction.text, /context_ai/);
  const id = n.order.order_id;
  const r = await w.submitCorrection('ua', id, { changes: [
    { order_index: 0, field: 'russian', replacement: 'есть блокпост' },
    { order_index: 0, field: 'gloss', replacement: L('есть', 'блокпост') },
    { order_index: 1, field: 'gloss', replacement: L('море') },
    { order_index: 0, field: 'gloss', replacement: L('только одно') },
  ] });
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')), ['pending:', 'pending:', 'pending:', 'rejected:CORRECTION_ROW_DUPLICATE'], 'a row without a layer gets one');
  const mine = await (await pc.forUser('ua')).pending();
  assert.deepEqual(mine.find(c => c.field === 'gloss').replacement, L('есть', 'блокпост'));
  assert.deepEqual(mine.find(c => c.field === 'gloss').expected, L('есть', 'шлагбаум'));
  // a wrong word count is refused
  const bad = await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'gloss', replacement: L('одно') }] });
  assert.equal(bad.results[0].code, 'PERSONAL_ROW_PENDING');
});

test('layer: an order without the layer field refuses gloss changes; the tool takes an object replacement', async () => {
  const { w } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  const r = await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'gloss', replacement: { glosses: [{ gloss: 'x' }], mwe: [] } }] });
  assert.equal(r.results[0].code, 'FIELD_NOT_IN_ORDER');
  const t = TOOLS.find(x => x.name === 'submit_correction');
  assert.ok(t.inputSchema.properties.changes.items.properties.field.enum.includes('gloss'));
  assert.equal(t.inputSchema.properties.changes.items.properties.replacement.type, undefined, 'string or object');
  assert.equal(INSTRUCTION_VERSION, 26);
});

// Live 3.11.979: a material the assistant built keeps its layer on the device only (the server has no paid answer for it),
// so the order carried context_ai: null. The device sends the current layer of the rows with the order.
test('layer: the device sends the rows\' current layer with the order; the assistant sees it and may change it', async () => {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql') + mig('105_publication_corrections.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('own','owner')");
  const clouds = { ua: new Map([['tk-1', copy([['יש מחסום', 'есть шлагбаум'], ['ים', 'море']])]]) };
  const artifacts = { listWithMeta: async () => [], payloadJsonFor: async r => r.payload_json,
    get: async (uid, key) => clouds[uid] && clouds[uid].has(key) ? { artifact_key: key, payload_json: clouds[uid].get(key), updated_at: 'x' } : null };
  const L = (...g) => ({ glosses: g.map(x => ({ gloss: x })), mwe: [] });
  const pc = createPersonalCorrections({ db, artifacts, ownerId: async () => 'own', aiRow: () => null });
  const w = createOrderWork({ repo: createOrdersRepo({ db }), artifacts, assistantName: async () => 'ChatGPT', corrections: uid => pc.forUser(uid) });
  const layer = [
    { order_index: 0, context_ai: { glosses: [{ gloss: 'есть' }, { gloss: 'шлагбаум', wrong_hint: true }], mwe: [], model: 'ChatGPT' } },
    { order_index: 1, context_ai: { glosses: [{ gloss: 'ים' }], mwe: [] } },          // Hebrew in a gloss: not a layer
    { order_index: 7, context_ai: L('x') },                                             // no such row
  ];
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'блокпост', fields: ['russian', 'gloss'], layer })).ok, true);
  const n = await w.nextOrder('ua');
  assert.deepEqual(n.order.text.rows.map(r => r.context_ai), [{ glosses: [{ gloss: 'есть' }, { gloss: 'шлагбаум', wrong_hint: true }], mwe: [] }, null]);
  const r = await w.submitCorrection('ua', n.order.order_id, { changes: [
    { order_index: 0, field: 'russian', replacement: 'есть блокпост' },
    { order_index: 0, field: 'gloss', replacement: { glosses: [{ gloss: 'есть' }, { gloss: 'блокпост', wrong_hint: true }], mwe: [] } }] });
  assert.deepEqual(r.results.map(x => x.status), ['pending', 'pending']);
  const g = (await (await pc.forUser('ua')).pending()).find(c => c.field === 'gloss');
  assert.equal(g.expected.glosses[1].gloss, 'шлагбаум');
  assert.equal(g.replacement.glosses[1].gloss, 'блокпост');
});

test('layer: without the layer field the device\'s layer is not kept', async () => {
  const { w } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'], layer: [{ order_index: 0, context_ai: { glosses: [{ gloss: 'a' }], mwe: [] } }] });
  const n = await w.nextOrder('ua');
  assert.equal(n.order.text.rows[0].context_ai, undefined);
});

// Item 4 (3.11.981): the order title is the material's own (the client words the kind in its language);
// a person orders at most 30 corrections an hour.
test('a correction order is titled by the material; the 31st correction within an hour is refused', async () => {
  const { w, db } = await setup();
  const first = await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  assert.equal(first.order.title, (await w.nextOrder('ua')).order.text.title);
  assert.doesNotMatch(first.order.title, /^Правка/);
  // 29 more in the last hour (closed ones count too)
  await exec(db, "UPDATE assistant_orders SET status='READY'");
  for (let i = 0; i < 29; i++) {
    const r = await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x' + i, fields: ['russian'] });
    assert.equal(r.ok, true, 'order ' + (i + 2));
    await exec(db, "UPDATE assistant_orders SET status='READY'");
  }
  const over = await w.orderCorrection('ua', { text_key: 'tk-1', note: 'y', fields: ['russian'] });
  assert.equal(over.error, 'CORRECTIONS_RATE_LIMIT');
  await exec(db, "UPDATE assistant_orders SET created_at='2000-01-01T00:00:00Z'");
  assert.equal((await w.orderCorrection('ua', { text_key: 'tk-1', note: 'z', fields: ['russian'] })).ok, true, 'an hour later');
});

test('the device is told which pending change is a reverse one', async () => {
  const { w, pc, clouds } = await setup();
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'x', fields: ['russian'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  await w.submitCorrection('ua', id, { changes: [{ order_index: 0, field: 'russian', replacement: 'блокпост' }] });
  await w.finishOrder('ua', id);
  const mine = await pc.forUser('ua');
  const c = (await mine.pending())[0];
  assert.equal(c.reverse, false);
  await mine.receipt(c.correction_id, { result: 'applied' });
  clouds.ua.set('tk-1', copy([['מחסום', 'блокпост'], ['יש מחסום', 'есть шлагбаум'], ['ים', 'море']]));
  await w.rollbackCorrection('ua', id, {});
  assert.equal((await mine.pending())[0].reverse, true);
});

// Item 3 (3.11.981): the material's title and tags are fields of a correction; they belong to the text, not to a row.
test('title and tags: the assistant sees them and changes them; checked; marked rows do not limit them; undo', async () => {
  const { w, pc, clouds } = await setup();
  clouds.ua.set('tk-1', JSON.stringify({ texts: [{ ...JSON.parse(copy(ROWS)).texts[0], tags: ['армия'] }] }));
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'Название и теги', fields: ['title', 'tags'], rows: [2] });
  const n = await w.nextOrder('ua');
  assert.equal(n.order.text.title, 'Рассказ');
  assert.deepEqual(n.order.text.tags, ['армия']);
  assert.match(n.instruction.text, /"title"/);
  const id = n.order.order_id;
  const bad = await w.submitCorrection('ua', id, { changes: [
    { field: 'title', replacement: 'две\nстроки' },
    { field: 'tags', replacement: ['a', 7] },
    { field: 'tags', replacement: Array.from({ length: 13 }, (_, i) => 't' + i) },
  ] });
  assert.deepEqual(bad.results.map(x => x.code), ['CORRECTION_REPLACEMENT_INVALID', 'CORRECTION_REPLACEMENT_INVALID', 'CORRECTION_ROW_DUPLICATE']);
  const ok = await w.submitCorrection('ua', id, { changes: [{ field: 'title', replacement: '  Блокпост  ' }, { field: 'tags', replacement: ['армия', ' юмор ', 'армия'] }] });
  assert.deepEqual(ok.results.map(x => x.status), ['pending', 'pending']);
  const mine = await pc.forUser('ua');
  const p = await mine.pending();
  assert.deepEqual(p.map(c => [c.field, c.expected, c.replacement]), [['title', 'Рассказ', 'Блокпост'], ['tags', ['армия'], ['армия', 'юмор']]]);
  for (const c of p) await mine.receipt(c.correction_id, { result: 'applied' });
  await w.finishOrder('ua', id);
  const seen = await w.correctionChanges('ua', id);
  assert.deepEqual(seen.changes.map(c => [c.field, c.before, c.after]), [['title', 'Рассказ', 'Блокпост'], ['tags', ['армия'], ['армия', 'юмор']]]);
  clouds.ua.set('tk-1', JSON.stringify({ texts: [{ ...JSON.parse(copy(ROWS)).texts[0], title: 'Блокпост', tags: ['армия', 'юмор'] }] }));
  assert.equal((await w.rollbackCorrection('ua', id, {})).ok, true);
  assert.deepEqual((await mine.pending()).map(c => [c.field, c.replacement, c.reverse]), [['title', 'Рассказ', true], ['tags', ['армия'], true]]);
});

test('submit_correction takes title and tags without a row number', () => {
  const t = TOOLS.find(x => x.name === 'submit_correction');
  const item = t.inputSchema.properties.changes.items;
  assert.ok(item.properties.field.enum.includes('title') && item.properties.field.enum.includes('tags'));
  assert.deepEqual(item.required, ['field', 'replacement']);
});

// Item 2 (3.11.981): a typo in the row's Hebrew. The letters may change a little (same words, a few letters), and the
// row's niqqud comes in the same submit, pointing the new letters.
test('hebrew typos: a small fix with its niqqud is taken; a different text or a fix without niqqud is refused', async () => {
  const { w, pc } = await setup();
  const o = await w.orderCorrection('ua', { text_key: 'tk-1', note: 'опечатка', fields: ['hebrew_plain'] });
  assert.deepEqual(o.order.inputs[0].fields, ['hebrew_niqqud', 'hebrew_plain'], 'fixing letters brings the niqqud along');
  const n = await w.nextOrder('ua');
  assert.match(n.instruction.text, /hebrew_plain/);
  const id = n.order.order_id;
  const r = await w.submitCorrection('ua', id, { changes: [
    { order_index: 0, field: 'hebrew_plain', replacement: 'מחסומים' },                 // no niqqud with it
    { order_index: 1, field: 'hebrew_plain', replacement: 'שלום עולם' },               // another text
    { order_index: 2, field: 'hebrew_plain', replacement: 'יום ולילה' },               // other words
  ] });
  assert.deepEqual(r.results.map(x => x.code), ['CORRECTION_HEBREW_NEEDS_NIQQUD', 'CORRECTION_HEBREW_TOO_DIFFERENT', 'CORRECTION_HEBREW_TOO_DIFFERENT']);
  const bad = await w.submitCorrection('ua', id, { changes: [
    { order_index: 1, field: 'hebrew_plain', replacement: 'יש מחסומים' },
    { order_index: 1, field: 'hebrew_niqqud', replacement: 'יֵשׁ מַחְסוֹם' },             // points the old letters
  ] });
  assert.deepEqual(bad.results.map(x => x.code), ['CORRECTION_HEBREW_NEEDS_NIQQUD', 'CORRECTION_NIQQUD_TEXT_MISMATCH']);
  const ok = await w.submitCorrection('ua', id, { changes: [
    { order_index: 1, field: 'hebrew_niqqud', replacement: 'יֵשׁ מַחְסוֹמִים' },
    { order_index: 1, field: 'hebrew_plain', replacement: 'יש מחסומים' },
  ] });
  assert.deepEqual(ok.results.map(x => x.status), ['pending', 'pending']);
  assert.deepEqual((await (await pc.forUser('ua')).pending()).map(c => [c.field, c.replacement]), [['hebrew_niqqud', 'יֵשׁ מַחְסוֹמִים'], ['hebrew_plain', 'יש מחסומים']]);
});

// Live 3.11.981: the commonest typo in a built material is a word split or joined by a space ("ה רגיז" for "הרגיז").
test('hebrew typos: a split or joined word is a typo; many space changes or a different word are not', async () => {
  const { w, clouds } = await setup();
  clouds.ua.set('tk-1', JSON.stringify({ texts: [{ title: 'Рассказ', rows: [
    { row_id: 's0', order_index: 0, hebrew_plain: 'וזה כל כך ה רגיז', hebrew_niqqud: 'וְזֶה כָּל כָּךְ הִרְגִּיז', russian: 'и это так злило', translit: '', translit_ru: '' },
    { row_id: 's1', order_index: 1, hebrew_plain: 'הוא היה קטן', hebrew_niqqud: 'הוּא הָיָה קָטָן', russian: 'он был маленьким', translit: '', translit_ru: '' }] }] }));
  await w.orderCorrection('ua', { text_key: 'tk-1', note: 'опечатки', fields: ['hebrew_plain'] });
  const id = (await w.nextOrder('ua')).order.order_id;
  const r = await w.submitCorrection('ua', id, { changes: [
    { order_index: 0, field: 'hebrew_plain', replacement: 'וזה כל כך הרגיז' },
    { order_index: 0, field: 'hebrew_niqqud', replacement: 'וְזֶה כָּל כָּךְ הִרְגִּיז' },
    { order_index: 1, field: 'hebrew_plain', replacement: 'ה ו א היה קטן' },
    { order_index: 1, field: 'hebrew_niqqud', replacement: 'הוּא הָיָה קָטָן' },
  ] });
  assert.deepEqual(r.results.map(x => x.status + ':' + (x.code || '')),
    ['pending:', 'noop:', 'rejected:CORRECTION_HEBREW_TOO_DIFFERENT', 'noop:']);
});

// Live 3.11.982: a word gloss came back as «не (в составе угрозы: только)», tags as «Средний уровень» in capitals.
test('instruction v8+: a gloss is the word\'s short translation without remarks; tags are short, lowercase, in the library\'s style', () => {
  const text = require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'assistant', 'instruction.md'), 'utf8');
  assert.equal(INSTRUCTION_VERSION, 26);
  assert.match(text, /без пояснений в скобках/);
  assert.match(text, /строчными/);
});

test('linked photo lesson: learner ownership, stale row, pending, device receipt and undo', async () => {
  const { w, clouds, pc } = await setup();
  const uid = 'ua';
  const material = await w.createMaterial(uid, { text: 'ים', source: { kind: 'image' }, options: { niqqud: false, translit: false, en: false } });
  const sourceId = material.order.order_id;
  await w.submitPart(uid, sourceId, { row_from: 0, row_to: 0, rows: [{ he_plain: 'ים', ru: 'море', glosses: [{ gloss: 'море' }], mwe: [] }] });
  const lesson = await w.finishOrder(uid, sourceId);
  assert.ok(lesson.text_key);
  const gloss = await w.linkedCorrection(uid, lesson.text_key, { row: 1, field: 'gloss', note: 'Уточни подсказку' });
  assert.deepEqual(gloss.current.glosses, [{ gloss: 'море' }]);
  const fix = await w.submitCorrection(uid, gloss.order_id, { changes: [{ field: 'gloss', order_index: 0, replacement: { glosses: [{ gloss: 'водоём' }], mwe: [] } }] });
  assert.equal(fix.accepted, 1);
  await w.finishOrder(uid, gloss.order_id);
  const withdrawn = await w.linkedReceipt(uid, gloss.order_id, true);
  assert.equal(withdrawn.receipts[0].results[0].status, 'rolled_back');
  const save = translation => clouds.ua.set(lesson.text_key, copy([['ים', translation]]));
  save('море');
  const args = { row: 'last', field: 'russian', note: 'Уточни перевод' };
  assert.equal((await w.linkedCorrection('ub', lesson.text_key, args)).error, 'PERSONAL_TEXT_NOT_FOUND');
  const open = () => w.linkedCorrection(uid, lesson.text_key, args);
  const submit = id => w.submitCorrection(uid, id, { changes: [{ order_index: 0, field: 'russian', replacement: 'синее море' }] });
  const stale = await open();
  save('моя ручная правка');
  assert.equal((await submit(stale.order_id)).results[0].status, 'rejected');
  const mine = await pc.forUser(uid);
  assert.equal((await mine.pending()).length, 0);
  const { order_id: id, current } = await open();
  assert.equal(current, 'моя ручная правка');
  assert.equal((await submit(id)).accepted, 1);
  assert.equal((await w.finishOrder(uid, id)).ok, true);
  const receipt = undo => w.linkedReceipt(uid, id, undo);
  assert.equal((await receipt(false)).receipts[0].results[0].status, 'pending');
  assert.equal((await w.linkedReceipt('ub', id, true)).error, 'ORDER_NOT_FOUND');
  await mine.receipt((await mine.pending())[0].correction_id, { result: 'applied' });
  save('синее море');
  assert.equal((await receipt(false)).receipts[0].results[0].status, 'applied');
  assert.equal((await receipt(true)).receipts.find(r => r.undo).results[0].status, 'pending');
  const reverse = (await mine.pending())[0];
  assert.equal(reverse.replacement, current);
  await mine.receipt(reverse.correction_id, { result: 'applied' });
  assert.equal((await receipt(false)).receipts.find(r => r.undo).results[0].status, 'applied');
});
