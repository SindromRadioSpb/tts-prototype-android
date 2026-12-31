'use strict';
// Assistant stage B, Tasks 2–3: the Studio module — state, statuses, the order and connect dialogs, the chip.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'assistant-studio.js'), 'utf8');
const H = 3600 * 1000;

// fetch router: routes[method + ' ' + url] → { status, json } or a function(body) → { status, json } / throws
function boot(routes) {
  const { window, document } = parseHTML('<!doctype html><html><body><div id="bar"></div></body></html>');
  const calls = [];
  const fetch = async (url, init = {}) => {
    const key = (init.method || 'GET') + ' ' + url;
    calls.push({ key, body: init.body ? JSON.parse(init.body) : null, headers: init.headers || {} });
    let r = routes[key];
    if (typeof r === 'function') r = await r(init.body ? JSON.parse(init.body) : null);
    if (!r) r = { status: 404, json: { ok: false } };
    return { status: r.status, json: async () => r.json };
  };
  window.t = (k, p) => k + (p ? ' ' + JSON.stringify(p) : '');
  const store = new Map(); const localStorage = { getItem: k => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: k => store.delete(k) };
  const ctx = { window, document, console, Date, localStorage, location: { pathname: '/', search: '' }, setTimeout, clearTimeout, setInterval: () => 0, clearInterval: () => {},
    navigator: { clipboard: { writeText: async () => {} } }, fetch };
  ctx.globalThis = ctx;
  vm.runInNewContext(SRC, ctx);
  return { A: window.AssistantStudio, window, document, calls };
}
const me = { status: 200, json: { ok: true, user: { id: 'ua' }, csrf: 'c1' } };
const st = (over = {}) => ({ status: 200, json: { ok: true, mcp_url: 'https://lp.test/mcp/assistant', cloud: true, open_orders: 0, orders: [],
  connection: { client_name: 'ChatGPT', assistant_name: 'dot', last_seen_at: new Date(Date.now() - 60000).toISOString() }, ...over } });
const settle = () => new Promise(r => setTimeout(r, 0));

test('statusText speaks the five statuses', () => {
  const { A } = boot({});
  const now = Date.now();
  assert.equal(A.statusText({ status: 'QUEUED' }), 'assistantPage.status.QUEUED');
  assert.match(A.statusText({ status: 'TAKEN', taken_at: new Date(now - 5 * 60000).toISOString() }, now), /TAKEN \{"min":5\}/);
  assert.equal(A.statusText({ status: 'READY' }), 'assistantPage.status.READY');
  assert.match(A.statusText({ status: 'FAILED', attempts: 3, last_error: 'ORDER_ROWS_MISSING' }), /"n":3,"reason":"ORDER_ROWS_MISSING"/);
  assert.match(A.statusText({ status: 'DECLINED', last_error: 'не иврит' }), /"reason":"не иврит"/);
});

test('silentTooLong: open orders and no call for over 2 hours', () => {
  const { A } = boot({});
  const now = Date.now();
  const s = seen => ({ openOrders: 1, connection: { last_seen_at: new Date(now - seen).toISOString() } });
  assert.equal(A.silentTooLong(s(1 * H), now), false);
  assert.equal(A.silentTooLong(s(3 * H), now), true);
  assert.equal(A.silentTooLong({ ...s(3 * H), openOrders: 0 }, now), false);
});

test('load on 401 → signed out', async () => {
  const { A } = boot({ 'GET /api/me/assistant': { status: 401, json: { ok: false } } });
  assert.equal((await A.load()).signedIn, false);
});

test('order dialog refuses empty and over-1000 texts', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st() });
  await A.load();
  A.openOrder({ text: '  \n \n' });
  assert.equal(document.querySelector('.lp-assistant-send').disabled, true);
  assert.match(document.querySelector('.lp-assistant-msg').textContent, /assistantStudio\.emptyText/);
  A.openOrder({ text: Array.from({ length: 1000 }, (_, i) => 'שורה ' + i).join('\n') });
  assert.equal(document.querySelector('.lp-assistant-send').disabled, false);
  A.openOrder({ text: Array.from({ length: 1001 }, (_, i) => 'שורה ' + i).join('\n') });
  assert.equal(document.querySelectorAll('dialog.lp-assistant-order').length, 1);
  assert.equal(document.querySelector('.lp-assistant-send').disabled, true);
  assert.match(document.querySelector('.lp-assistant-msg').textContent, /assistantStudio\.tooLong/);
});

test('order dialog sends all four options on by default and the title/tags', async () => {
  let sent = null;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'POST /api/me/assistant/orders': b => { sent = b; return { status: 201, json: { ok: true, order: { order_id: 'o1' } } }; } });
  await A.load();
  A.openOrder({ text: 'שלום\n\nתודה', title: 'Урок' });
  assert.match(document.querySelector('.lp-assistant-lines').textContent, /"n":2/);
  document.querySelector('.lp-assistant-tags').value = 'иврит, новое';
  document.querySelector('.lp-assistant-send').click();
  await settle(); await settle(); await settle();
  assert.deepEqual(sent, { text: 'שלום\nתודה', title: 'Урок', tags: ['иврит', 'новое'], options: { niqqud: true, translit: true, en: true, context: true } });
  assert.equal(document.querySelector('dialog.lp-assistant-order'), null);
});

test('a 401 on ordering turns into the sign-in prompt', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'POST /api/me/assistant/orders': { status: 401, json: { ok: false, error: 'AUTH_REQUIRED' } } });
  await A.load();
  A.openOrder({ text: 'שלום' });
  document.querySelector('.lp-assistant-send').click();
  await settle(); await settle(); await settle();
  assert.ok(document.querySelector('dialog.lp-assistant-signin'));
  assert.equal(document.querySelector('dialog.lp-assistant-order'), null);
});

test('double submit creates one order; a network failure re-enables the button', async () => {
  let posts = 0;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'POST /api/me/assistant/orders': () => { posts++; throw new Error('offline'); } });
  await A.load();
  const a = A.order({ text: 'שלום' }), b = A.order({ text: 'שלום' });
  assert.equal(a, b);
  const r = await a;
  assert.equal(posts, 1); assert.equal(r.ok, false); assert.equal(r.error, 'NETWORK');
  A.openOrder({ text: 'שלום' });
  const send = document.querySelector('.lp-assistant-send');
  send.click(); send.click();
  await settle(); await settle(); await settle();
  assert.equal(posts, 2);
  assert.equal(send.disabled, false);
  assert.match(document.querySelector('.lp-assistant-msg').textContent, /assistantPage\.error\.NETWORK/);
});

test('cloud off blocks the order with a way to the ☁ dialog', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st({ cloud: 'reconsent' }) });
  await A.load();
  A.openOrder({ text: 'שלום' });
  assert.equal(document.querySelector('.lp-assistant-send').disabled, true);
  assert.match(document.querySelector('.lp-assistant-msg').textContent, /CLOUD_RECONSENT_REQUIRED/);
  assert.ok(document.querySelector('dialog.lp-assistant-order a[href="/library.html#cloud"]'));
});

test('assistant name is rendered as text, not HTML', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st({ connection: { client_name: 'x', assistant_name: '<img src=x onerror=1>', last_seen_at: null } }) });
  await A.load();
  A.openConnect(); A.openOrder({ text: 'שלום' });
  assert.equal(document.querySelectorAll('img').length, 0);
  assert.match(document.querySelector('.lp-assistant-connect .lp-assistant-status').textContent, /<img src=x onerror=1>/);
});

test('chip shows the open count and the silence hint after 2 h', async () => {
  const old = new Date(Date.now() - 3 * H).toISOString();
  const { A, document } = boot({ 'GET /api/me/assistant': st({ open_orders: 2,
    connection: { client_name: 'ChatGPT', assistant_name: 'dot', last_seen_at: old },
    orders: [{ order_id: 'o1', status: 'QUEUED', created_at: old }, { order_id: 'o2', status: 'FAILED', lines: 3, attempts: 3, last_error: 'X', created_at: old }] }) });
  const chip = A.mountChip(document.getElementById('bar'));
  assert.equal(chip.hidden, true);
  await A.load();
  assert.equal(chip.hidden, false);
  assert.match(chip.textContent, /assistantStudio\.chip \{"n":2\}/);
  assert.ok(chip.classList.contains('lp-assistant-chip-alert'));
  chip.click();
  const dlg = document.querySelector('dialog.lp-assistant-orders');
  assert.equal(dlg.querySelector('.lp-assistant-hint').hidden, false);
  assert.ok(dlg.querySelector('button[data-cancel="o1"]'));
  assert.ok(dlg.querySelector('button[data-retry="o2"]'));
});

test('onProviderChosen: signed out → sign in; no connection → connect; else ready', async () => {
  let s = { status: 401, json: {} };
  const { A, document } = boot({ 'GET /api/me/assistant': () => s });
  assert.equal(await A.onProviderChosen(), 'signin');
  assert.ok(document.querySelector('dialog.lp-assistant-signin'));
  s = st({ connection: null });
  assert.equal(await A.onProviderChosen(), 'connect');
  assert.ok(document.querySelector('dialog.lp-assistant-connect'));
  s = st();
  assert.equal(await A.onProviderChosen(), 'ready');
});

test('a failed order whose text is gone offers no retry; a refused retry says why', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st({ open_orders: 0, orders: [
      { order_id: 'g', status: 'FAILED', lines: null, attempts: 3, last_error: 'X', created_at: new Date().toISOString() },
      { order_id: 'k', status: 'DECLINED', lines: 2, last_error: 'нет', created_at: new Date().toISOString() }] }),
    'GET /api/auth/me': me,
    'POST /api/me/assistant/orders/k/retry': { status: 409, json: { ok: false, error: 'ORDER_STATE' } } });
  await A.load();
  A.openOrders();
  const dlg = document.querySelector('dialog.lp-assistant-orders');
  assert.equal(dlg.querySelector('button[data-retry="g"]'), null);
  assert.match(dlg.textContent, /assistantStudio\.textGone/);
  dlg.querySelector('button[data-retry="k"]').click();
  await settle(); await settle(); await settle();
  assert.match(dlg.querySelector('.lp-assistant-msg').textContent, /assistantPage\.error\.ORDER_STATE/);
});

test('Studio connects through the public listing, with manual MCP details opt-in and no scheduled task', async () => {
  const { A, document }=boot({ 'GET /api/me/assistant':st({connection:null}) });
  await A.load();
  A.openConnect();
  const dlg=document.querySelector('.lp-assistant-connect');
  const card=dlg.querySelector('.lp-connect-guide a');
  assert.equal(card.getAttribute('href'),'https://chatgpt.com/plugins/plugin_asdk_app_6b1c03877ff0819196088765f24a56bc');
  assert.equal(card.getAttribute('rel'),'noopener noreferrer');
  assert.equal(dlg.querySelector('.lp-connect-guide').hidden,false);
  assert.equal(dlg.querySelector('details').hasAttribute('open'),false);
  assert.equal(dlg.querySelector('details code').textContent,'https://lp.test/mcp/assistant');
  assert.equal(dlg.querySelectorAll('.lp-assistant-copy').length,1);
  assert.ok(dlg.querySelector('a[href="/assistant.html"]'));
  assert.ok(dlg.querySelector('a[href="/chatgpt/#tools"]'));
  assert.doesNotMatch(dlg.textContent,/schedulePhrase|scheduleLead/);
});

test('rename failure is shown, not swallowed', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'PATCH /api/me/assistant/connection': { status: 400, json: { ok: false, error: 'NAME_REQUIRED' } } });
  await A.load();
  A.openConnect();
  const dlg = document.querySelector('dialog.lp-assistant-connect');
  dlg.querySelector('.lp-assistant-name button').click();
  await settle(); await settle(); await settle();
  assert.match(dlg.querySelector('.lp-assistant-msg').textContent, /assistantPage\.error\.NAME_REQUIRED/);
});

test('offline is a network error, not a request to connect', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': () => { throw new Error('offline'); } });
  assert.equal(await A.onProviderChosen(), 'offline');
  assert.equal(document.querySelector('dialog.lp-assistant-connect'), null);
});

// Delivery reaches the device only through a cloud sync; the Studio never synced by itself (owner 2026-12-10).
test('a newly READY order triggers one delivery sync; a failed sync is retried next time', async () => {
  const at = new Date(Date.now() - 60000).toISOString();
  const ready = st({ open_orders: 0, orders: [{ order_id: 'r1', status: 'READY', title: 'Проба', lines: 11, created_at: at, delivered_at: at }] });
  const { A } = boot({ 'GET /api/me/assistant': ready });
  const calls = [];
  let ok = false;
  A.watch({ onDelivered: async list => { calls.push(list.map(o => o.order_id)); return ok; }, intervalMs: 0 });
  await A.checkDeliveries();
  assert.deepEqual(calls, [['r1']]);
  ok = true;
  await A.checkDeliveries();
  assert.deepEqual(calls, [['r1'], ['r1']]);
  await A.checkDeliveries();
  assert.equal(calls.length, 2, 'a synced delivery is not synced again');
});

test('no READY orders, no sync', async () => {
  const { A } = boot({ 'GET /api/me/assistant': st({ open_orders: 1, orders: [{ order_id: 'q', status: 'QUEUED', lines: 2, created_at: new Date().toISOString() }] }) });
  let n = 0;
  A.watch({ onDelivered: async () => { n++; return true; }, intervalMs: 0 });
  await A.checkDeliveries();
  assert.equal(n, 0);
});

// Spec §7.1 п.1: after connecting, the provider item carries the assistant's name.
test('the provider option shows the assistant name once connected', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st() });
  document.body.insertAdjacentHTML('beforeend', '<select id="providerSelect"><option value="gemini">G</option><option value="assistant" data-i18n="assistantStudio.provider">ИИ-ассистент</option></select>');
  await A.load();
  const opt = document.querySelector('#providerSelect option[value="assistant"]');
  assert.equal(opt.textContent, 'assistantStudio.providerNamed {"name":"dot"}');
  assert.equal(opt.getAttribute('data-i18n'), null, 'the i18n pass must not reset the named label');
});

test('no connection: the provider option keeps the plain label', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st({ connection: null }) });
  document.body.insertAdjacentHTML('beforeend', '<select id="providerSelect"><option value="assistant" data-i18n="assistantStudio.provider">x</option></select>');
  await A.load();
  assert.equal(document.querySelector('#providerSelect option[value="assistant"]').textContent, 'assistantStudio.provider');
});

// ── corrections (plan 2026-12-11-assistant-corrections, Task 4) ──
function table(document, n) {
  const tb = document.createElement('tbody');
  for (let i = 0; i < n; i++) { const tr = document.createElement('tr'); tr.appendChild(document.createElement('td')); tb.appendChild(tr); }
  document.body.appendChild(tb);
  return [...tb.querySelectorAll('tr')].map((el, i) => ({ el, order_index: i }));
}

test('correction dialog: wish, scope by marked rows, chosen fields go to the server', async () => {
  let sent = null;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'POST /api/me/assistant/corrections': b => { sent = b; return { status: 201, json: { ok: true, order: { order_id: 'ao_1', kind: 'correction' } } }; } });
  await A.load();
  const rows = table(document, 3);
  const ctx = { text_key: 'tk-1', title: 'Рассказ', rows: () => rows };
  assert.equal(await A.askCorrection(ctx), 'ready');
  let d = document.querySelector('dialog.lp-assistant-correct');
  d.querySelector('.lp-assistant-note').value = 'מחסום — блокпост';
  d.querySelector('[data-field="translit"]').checked = false;
  // empty wish is refused before any request
  assert.equal(d.querySelector('.lp-assistant-markbtn').hasAttribute('hidden'), true, 'no marks yet: the radio itself starts marking');
  const some = d.querySelector('input[value="marked"]'); some.checked = true; some.dispatchEvent(new window_Event(document, 'change'));
  assert.equal(document.querySelector('dialog.lp-assistant-correct'), null, 'marking closes the dialog');
  assert.equal(document.querySelectorAll('.lp-assistant-mark input').length, 3);
  const boxes = document.querySelectorAll('.lp-assistant-mark input');
  boxes[2].checked = true; boxes[2].dispatchEvent(new window_Event(document, 'change'));
  boxes[0].checked = true; boxes[0].dispatchEvent(new window_Event(document, 'change'));
  document.querySelector('.lp-assistant-markbar .btn-success').click();
  assert.equal(document.querySelectorAll('.lp-assistant-mark').length, 0, 'the checkboxes leave the table');
  d = document.querySelector('dialog.lp-assistant-correct');
  assert.equal(d.querySelector('.lp-assistant-note').value, 'מחסום — блокпост', 'the wish survives marking');
  assert.equal(d.querySelector('[data-field="translit"]').checked, false, 'the fields survive marking');
  assert.equal(d.querySelector('input[value="marked"]').checked, true);
  assert.equal(d.querySelector('.lp-assistant-markbtn').hasAttribute('hidden'), false, 'marked: «Изменить отметки» is offered');
  d.querySelector('.lp-assistant-send').click();
  await settle(); await settle();
  assert.deepEqual(sent, { text_key: 'tk-1', note: 'מחסום — блокпост', fields: ['russian', 'hebrew_niqqud', 'translit_ru', 'gloss'], rows: [0, 2] }, 'the layer is updated by default');
  assert.match(d.querySelector('.lp-assistant-status').textContent, /assistantStudio\.correctSent/);
});
function window_Event(document, type) { const e = document.createEvent('Event'); e.initEvent(type, true, true); return e; }

test('correction dialog: an empty wish or no field is said, nothing is sent', async () => {
  let n = 0;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me, 'POST /api/me/assistant/corrections': () => { n++; return { status: 201, json: { ok: true, order: {} } }; } });
  await A.load();
  A.openCorrection({ text_key: 'tk-1', title: 'x', rows: () => [] }, null);
  const d = document.querySelector('dialog.lp-assistant-correct');
  d.querySelector('.lp-assistant-send').click(); await settle();
  assert.match(d.querySelector('.lp-assistant-msg').textContent, /NOTE_REQUIRED/);
  d.querySelector('.lp-assistant-note').value = 'проще';
  d.querySelectorAll('[data-field]').forEach(cb => { cb.checked = false; });
  d.querySelector('.lp-assistant-send').click(); await settle();
  assert.match(d.querySelector('.lp-assistant-msg').textContent, /FIELDS_REQUIRED/);
  assert.equal(n, 0);
});

test('changes view: «было → стало», undo one place, undo all; the page re-syncs after each', async () => {
  let changes = [{ correction_id: 'pcr_a', batch_id: 'b1', order_index: 0, field: 'russian', before: 'шлагбаум', after: 'блокпост', status: 'applied' },
    { correction_id: 'pcr_b', batch_id: 'b1', order_index: 2, field: 'translit', before: 'yam', after: 'yám', status: 'pending' }];
  const undone = [];
  let synced = 0;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'GET /api/me/assistant/orders/ao_1/changes': () => ({ status: 200, json: { ok: true, changes, request: { note: 'מחסום — блокпост', fields: ['russian', 'translit'], rows: [0, 2] } } }),
    'POST /api/me/assistant/orders/ao_1/rollback': b => { undone.push(b); changes = changes.map(c => (!b.correction_id || c.correction_id === b.correction_id ? { ...c, status: 'rolled_back' } : c)); return { status: 200, json: { ok: true, rolled_back: 1 } }; } });
  A.watch({ onDelivered: async () => true, onChanged: async () => { synced++; }, intervalMs: 0 });
  await A.openChanges('ao_1');
  const d = document.querySelector('dialog.lp-assistant-changes');
  assert.match(d.querySelector('.lp-assistant-status').textContent, /changesCount \{"n":2\}/);
  const task = d.querySelector('.lp-assistant-task');
  assert.equal(task.querySelector('.lp-assistant-task-note').textContent, 'מחסום — блокпост');
  assert.match(task.textContent, /assistantStudio\.taskRows \{"rows":"1, 3"\}/);
  assert.match(task.textContent, /assistantStudio\.field\.russian, assistantStudio\.field\.translit/);
  const items = d.querySelectorAll('.lp-assistant-change');
  assert.equal(items[0].querySelector('del').textContent, 'шлагбаум');
  assert.equal(items[0].querySelector('ins').textContent, 'блокпост');
  items[0].querySelector('[data-undo]').click();
  await settle(); await settle(); await settle();
  assert.deepEqual(undone[0], { correction_id: 'pcr_a' });
  assert.equal(synced, 1);
  assert.equal(d.querySelectorAll('[data-undo]').length, 1);
  assert.equal(d.querySelector('.lp-assistant-undoall').hasAttribute('hidden'), true, 'one place left: no «undo all»');
});

test('the correct button shows only for an own open material of a signed-in person', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': { status: 401, json: { ok: false } } });
  const slot = document.getElementById('bar');
  let ctx = { text_key: 'tk-1', title: 'x', rows: () => [] };
  const b = A.mountCorrect(slot, async () => ctx);
  await A.load(); await settle();
  assert.equal(b.hasAttribute('hidden'), true, 'signed out');
  const { A: A2, document: d2 } = boot({ 'GET /api/me/assistant': st() });
  const b2 = A2.mountCorrect(d2.getElementById('bar'), async () => ctx);
  await A2.load(); await settle();
  assert.equal(b2.hasAttribute('hidden'), false);
  ctx = null; A2.refreshCorrect(); await settle();
  assert.equal(b2.hasAttribute('hidden'), true, 'no own material open');
});

test('a delivered correction opens its changes; the orders list offers them later', async () => {
  const order = { order_id: 'ao_1', kind: 'correction', status: 'READY', title: 'Правка: x', created_at: new Date().toISOString() };
  const { A, document } = boot({ 'GET /api/me/assistant': st({ orders: [order], open_orders: 0 }),
    'GET /api/me/assistant/orders/ao_1/changes': { status: 200, json: { ok: true, changes: [] } } });
  A.watch({ onDelivered: async () => true, intervalMs: 0 });
  await A.checkDeliveries(); await settle(); await settle();
  assert.ok(document.querySelector('dialog.lp-assistant-changes'));
  document.querySelector('dialog.lp-assistant-changes .lp-assistant-x').click();
  A.openOrders();
  assert.ok(document.querySelector('[data-changes="ao_1"]'));
  // the kind is worded in the person's language; a title stored with the old Russian prefix loses it
  assert.match(document.querySelector('[data-changes="ao_1"]').closest('li').querySelector('strong').textContent, /^assistantStudio\.correctionOf \{"title":"x"\}$/);
});

test('marking ends when the page changes material: no bar, no checkboxes left behind', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st() });
  await A.load();
  const rows = table(document, 2);
  A.markRows({ text_key: 'tk-1', title: 'x', rows: () => rows }, null);
  assert.ok(document.querySelector('.lp-assistant-markbar'));
  A.refreshCorrect();
  assert.equal(document.querySelector('.lp-assistant-markbar'), null);
  assert.equal(document.querySelectorAll('.lp-assistant-mark').length, 0);
  assert.equal(document.querySelector('dialog.lp-assistant-correct'), null, 'no dialog reopens for a material that is gone');
});

test('changes view: a layer change reads as the words\' translations, not as an object', async () => {
  const L = (...g) => ({ glosses: g.map(x => ({ gloss: x })), mwe: [] });
  const changes = [{ correction_id: 'pcr_g', batch_id: 'b1', order_index: 0, field: 'gloss', before: L('есть', 'шлагбаум'), after: L('есть', 'блокпост'), status: 'applied' }];
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'GET /api/me/assistant/orders/ao_1/changes': () => ({ status: 200, json: { ok: true, changes, request: { note: 'x', fields: ['gloss'], rows: null } } }) });
  await A.openChanges('ao_1');
  const it = document.querySelector('dialog.lp-assistant-changes .lp-assistant-change');
  assert.equal(it.querySelector('del').textContent, 'шлагбаум', 'only the changed word');
  assert.equal(it.querySelector('ins').textContent, 'блокпост');
});

test('correction dialog: with the layer field the device\'s current layer of the rows goes with the order', async () => {
  let sent = null, asked = null;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'POST /api/me/assistant/corrections': b => { sent = b; return { status: 201, json: { ok: true, order: { order_id: 'ao_1', kind: 'correction' } } }; } });
  await A.load();
  const L = { glosses: [{ gloss: 'дом' }], mwe: [] };
  A.openCorrection({ text_key: 'tk-1', title: 'x', rows: () => [], layer: async rows => { asked = rows; return [{ order_index: 0, context_ai: L }]; } }, null);
  let d = document.querySelector('dialog.lp-assistant-correct');
  d.querySelector('.lp-assistant-note').value = 'проще';
  d.querySelector('.lp-assistant-send').click();
  await settle(); await settle(); await settle();
  assert.equal(asked, null, 'the whole material');
  assert.deepEqual(sent.layer, [{ order_index: 0, context_ai: L }]);
  sent = null;
  A.openCorrection({ text_key: 'tk-1', title: 'x', rows: () => [], layer: async () => { throw new Error('x'); } }, null);
  d = document.querySelector('dialog.lp-assistant-correct');
  d.querySelector('.lp-assistant-note').value = 'проще';
  d.querySelector('[data-field="gloss"]').checked = false;
  d.querySelector('.lp-assistant-send').click();
  await settle(); await settle(); await settle();
  assert.equal(sent.layer, undefined, 'no layer field: nothing read');
});

// Item 1 (3.11.981): the Room's correction context sends the device layer too, through the shared reader.
test('layerOf reads the device layer of the asked rows, in the order\'s shape', async () => {
  const { A } = boot({});
  const rows = [{ _v3_sentenceId: 's1', _v3_orderIndex: 0, ru: 'море' }, { _v3_sentenceId: 's2', _v3_orderIndex: 1, ru: 'дом' }, null];
  const seen = [];
  const ai = { readData: async r => { seen.push(r._v3_sentenceId); if (r.ru === 'дом') throw new Error('x'); return { glosses: [{ gloss: 'море' }], mwe: null, model: 'm' }; } };
  assert.deepEqual(JSON.parse(JSON.stringify(await A.layerOf(ai, rows, null, r => r._v3_orderIndex))), [{ order_index: 0, context_ai: { glosses: [{ gloss: 'море' }], mwe: [] } }]);
  assert.deepEqual(seen, ['s1', 's2']);
  seen.length = 0;
  await A.layerOf(ai, rows, [1], r => r._v3_orderIndex);
  assert.deepEqual(seen, ['s2']);
  assert.equal((await A.layerOf(null, rows, null, r => r._v3_orderIndex)).length, 0);
});

test('title and tags: offered in the order dialog, off unless asked; the changes view reads tags as a list', async () => {
  let sent = null;
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'POST /api/me/assistant/corrections': b => { sent = b; return { status: 201, json: { ok: true, order: { order_id: 'ao_1', kind: 'correction' } } }; },
    'GET /api/me/assistant/orders/ao_2/changes': () => ({ status: 200, json: { ok: true, request: { note: 'x', fields: ['tags'], rows: null },
      changes: [{ correction_id: 'pcr_t', batch_id: 'b', order_index: 0, field: 'tags', before: ['армия'], after: ['армия', 'юмор'], status: 'applied' }] } }) });
  await A.load();
  A.openCorrection({ text_key: 'tk-1', title: 'x', rows: () => [] }, null);
  const d = document.querySelector('dialog.lp-assistant-correct');
  assert.equal(d.querySelector('[data-field="title"]').checked, false);
  assert.equal(d.querySelector('[data-field="tags"]').checked, false);
  d.querySelector('.lp-assistant-note').value = 'теги';
  d.querySelector('[data-field="tags"]').checked = true;
  d.querySelector('.lp-assistant-send').click();
  await settle(); await settle(); await settle();
  assert.ok(sent.fields.includes('tags') && !sent.fields.includes('title'));
  await A.openChanges('ao_2');
  const it = document.querySelector('dialog.lp-assistant-changes .lp-assistant-change');
  assert.equal(it.querySelector('del').textContent, 'армия');
  assert.equal(it.querySelector('ins').textContent, 'армия, юмор');
});

test('hebrew typos: offered off by default; checked, the «Hebrew is kept» note gives way to the typo rule', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me });
  await A.load();
  A.openCorrection({ text_key: 'tk-1', title: 'x', rows: () => [] }, null);
  const d = document.querySelector('dialog.lp-assistant-correct');
  const box = d.querySelector('[data-field="hebrew_plain"]');
  assert.equal(box.checked, false);
  const note = d.querySelector('.lp-assistant-hebrew-note');
  assert.match(note.textContent, /correctHebrewKept/);
  box.checked = true; box.dispatchEvent(new window_Event(document, 'change'));
  assert.match(note.textContent, /correctHebrewTypos/);
});

// Live 3.11.982: a title or tags change is the material's, not «row 1»'s.
test('changes view: title and tags are labelled by the field alone', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'GET /api/me/assistant/orders/ao_3/changes': () => ({ status: 200, json: { ok: true, request: { note: 'x', fields: ['title', 'russian'], rows: null },
      changes: [{ correction_id: 'pcr_a', batch_id: 'b', order_index: 0, field: 'title', before: 'a', after: 'b', status: 'applied' },
        { correction_id: 'pcr_b', batch_id: 'b', order_index: 0, field: 'russian', before: 'a', after: 'b', status: 'applied' }] } }) });
  await A.openChanges('ao_3');
  const where = [...document.querySelectorAll('dialog.lp-assistant-changes .lp-assistant-change-where')].map(x => x.textContent);
  assert.equal(where[0], 'assistantStudio.field.title');
  assert.match(where[1], /^assistantStudio\.changeWhere/);
});

// Live 3.11.983: a layer change listed every word of the row; the person looks for what changed.
test('changes view: a layer change shows only the changed words (or the changed phrases), under a short label', async () => {
  const W = (g, m = []) => ({ glosses: g.map(x => ({ gloss: x })), mwe: m });
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'GET /api/me/assistant/orders/ao_4/changes': () => ({ status: 200, json: { ok: true, request: { note: 'x', fields: ['gloss'], rows: [3] },
      changes: [
        { correction_id: 'pcr_a', batch_id: 'b', order_index: 3, field: 'gloss', before: W(['лаял', 'пинчер (начало)', 'пинчер (конец)', 'маленький']), after: W(['лаял', 'пинчер', 'пинчер', 'маленький']), status: 'applied' },
        { correction_id: 'pcr_b', batch_id: 'b', order_index: 6, field: 'gloss', before: W(['не', 'смей'], []), after: W(['не', 'смей'], [{ from: 0, to: 1, gloss: 'только посмей' }]), status: 'applied' }] } }) });
  await A.openChanges('ao_4');
  const items = document.querySelectorAll('dialog.lp-assistant-changes .lp-assistant-change');
  assert.match(items[0].querySelector('.lp-assistant-change-where').textContent, /assistantStudio\.changeWhere \{"n":4,"field":"assistantStudio\.fieldShort\.gloss"\}.*assistantStudio\.changeWords \{"list":"2, 3"\}/);
  assert.equal(items[0].querySelector('del').textContent, 'пинчер (начало) · пинчер (конец)');
  assert.equal(items[0].querySelector('ins').textContent, 'пинчер · пинчер');
  assert.equal(items[1].querySelector('del').textContent, '');
  assert.equal(items[1].querySelector('ins').textContent, 'только посмей');
  assert.match(document.querySelector('.lp-assistant-task').textContent, /assistantStudio\.fieldShort\.gloss/);
});

// Owner 2026-12-11: no manual sync in a premium app — the Studio applies waiting corrections by itself
// (opened, or back on the tab), asking the server one light question first.
test('watch({ pending: true }) syncs when corrections wait, and stays quiet otherwise', async () => {
  let waiting = [{ correction_id: 'pcr_1' }];
  const { A, calls } = boot({ 'GET /api/me/assistant': st(), 'GET /api/personal-corrections/pending': () => ({ status: 200, json: { ok: true, pending: waiting } }) });
  let synced = 0;
  A.watch({ onDelivered: async () => true, onChanged: async () => { synced++; }, intervalMs: 0, pending: true });
  assert.equal(await A.checkPending(true), true);
  assert.equal(synced, 1);
  assert.equal(await A.checkPending(), false, 'asked again within a minute: no second request');
  waiting = [];
  assert.equal(await A.checkPending(true), false);
  assert.equal(synced, 1);
  assert.equal(calls.filter(c => c.key === 'GET /api/personal-corrections/pending').length, 2);
});

test('watch without pending never asks for waiting corrections (the Room syncs by itself)', async () => {
  const { A, calls } = boot({ 'GET /api/me/assistant': st() });
  A.watch({ onDelivered: async () => true, onChanged: async () => {}, intervalMs: 0 });
  assert.equal(await A.checkPending(true), false);
  assert.equal(calls.filter(c => c.key === 'GET /api/personal-corrections/pending').length, 0);
});

test('changes view: a layer change of both words and phrases shows both', async () => {
  const W = (g, m = []) => ({ glosses: g.map(x => ({ gloss: x })), mwe: m });
  const { A, document } = boot({ 'GET /api/me/assistant': st(), 'GET /api/auth/me': me,
    'GET /api/me/assistant/orders/ao_5/changes': () => ({ status: 200, json: { ok: true, request: { note: 'x', fields: ['gloss'], rows: [6] },
      changes: [{ correction_id: 'pcr_a', batch_id: 'b', order_index: 6, field: 'gloss', before: W(['не (угроза)', 'смей'], [{ from: 0, to: 1, gloss: 'не смей' }]),
        after: W(['не', 'смей'], [{ from: 0, to: 1, gloss: 'только посмей' }]), status: 'applied' }] } }) });
  await A.openChanges('ao_5');
  const it = document.querySelector('dialog.lp-assistant-changes .lp-assistant-change');
  assert.match(it.querySelector('.lp-assistant-change-where').textContent, /changeWords \{"list":"1"\} · assistantStudio\.changePhrases/);
  assert.equal(it.querySelector('del').textContent, 'не (угроза) · не смей');
  assert.equal(it.querySelector('ins').textContent, 'не · только посмей');
});

// 2026-12-11 chat orders: a material the assistant read from a photo or a document says so beside «Ask the assistant».
test('sourceNote names a photo or a document source, nothing else', () => {
  const { A } = boot({});
  assert.equal(A.sourceNote({ assistant: { source: { kind: 'image', name: 'p.jpg' } } }), 'assistantStudio.source.image');
  assert.equal(A.sourceNote(JSON.stringify({ assistant: { source: { kind: 'document' } } })), 'assistantStudio.source.document');
  assert.equal(A.sourceNote({ assistant: { source: { kind: 'chat' } } }), '');
  assert.equal(A.sourceNote('{bad'), '');
  assert.equal(A.sourceNote(null), '');
});

test('the correct button carries the source note of the open material', async () => {
  let ctx = { text_key: 'assistant:ao_1', title: 'x', source_meta: { assistant: { source: { kind: 'image' } } } };
  const { A, document } = boot({ 'GET /api/me/assistant': st() });
  A.mountCorrect(document.getElementById('bar'), async () => ctx);
  await A.load(); await settle();
  const note = document.querySelector('#bar .lp-assistant-source');
  assert.equal(note.textContent, 'assistantStudio.source.image');
  assert.equal(note.hasAttribute('hidden'), false);
  ctx = { text_key: 'k', title: 'y', source_meta: null }; A.refreshCorrect(); await settle();
  assert.equal(note.hasAttribute('hidden'), true);
});

// Ф1.2c (spec 2026-12-16 Д6): the plaque of a material whose translation is the assistant's order.
function plaqueBoot(record, over) {
  const b = boot({ 'GET /api/me': me, 'GET /api/me/assistant': st(over) });
  b.window.AssistantTranslation = require('../public/js/assistant-translation.js');
  b.A.__queue = { forText: () => record, forget: () => { record = null; }, list: () => (record ? [record] : []) };
  return b;
}
test('the plaque: waiting for the cloud copy, then queued with the chat phrase', async () => {
  const { A, document } = plaqueBoot({ text_id: 't1', state: 'waiting' });
  await A.load();
  const box = document.getElementById('bar');
  const p = A.mountTranslationPlaque(box, () => 't1', { queue: A.__queue });
  await settle();
  assert.equal(p.hidden, false);
  assert.match(p.textContent, /assistantStudio\.translation\.waiting/);
  assert.match(p.textContent, /"name":"dot"/);
});
test('the plaque: a queued order offers to copy the phrase for the assistant', async () => {
  const { A, document } = plaqueBoot({ text_id: 't1', state: 'ordered', order_id: 'ao_1' }, { orders: [{ order_id: 'ao_1', status: 'QUEUED', kind: 'correction' }] });
  await A.load();
  const p = A.mountTranslationPlaque(document.getElementById('bar'), () => 't1', { queue: A.__queue });
  await settle();
  assert.match(p.textContent, /assistantStudio\.translation\.queued/);
  assert.ok(p.querySelector('[data-copy-phrase]'), 'copy button');
});
test('the plaque: done hides it and forgets the material; no record → hidden', async () => {
  const { A, document } = plaqueBoot({ text_id: 't1', state: 'ordered', order_id: 'ao_1' }, { orders: [{ order_id: 'ao_1', status: 'RECEIVED', kind: 'correction' }] });
  await A.load();
  const q = A.__queue;
  const p = A.mountTranslationPlaque(document.getElementById('bar'), () => 't1', { queue: q });
  await settle();
  assert.equal(p.hidden, true);
  assert.equal(q.forText('t1'), null);
});
test('the plaque: a declined order says why and offers to try again', async () => {
  const { A, document } = plaqueBoot({ text_id: 't1', state: 'ordered', order_id: 'ao_1' }, { orders: [{ order_id: 'ao_1', status: 'DECLINED', kind: 'correction', last_error: 'нет связи' }] });
  await A.load();
  const p = A.mountTranslationPlaque(document.getElementById('bar'), () => 't1', { queue: A.__queue });
  await settle();
  assert.match(p.textContent, /assistantStudio\.translation\.failed/);
  assert.ok(p.querySelector('[data-retry-translation]'));
});

const lessonMeta = (over = {}) => ({ knowledge: { kind: 'knowledge', library: true, sha256: 'a'.repeat(64), anchor: 'pdf:3', endAnchor: 'pdf:5', start: 10, end: 7000, excerptSha256: 'b'.repeat(64), ...over } });
const LESSON = 'assistant:ao_' + 'c'.repeat(24);

test('a lesson made from a library PDF of several pages links back to its place', () => {
  const { A } = boot({});
  const link = m => A.knowledgeLink({ text_key: LESSON, source_meta: m });
  assert.equal(link(lessonMeta()).getAttribute('href'), '/knowledge.html#' + ['a'.repeat(64), 'pdf%3A3', 10, 7000, 'b'.repeat(64), 'pdf%3A5'].join('/'));
  // the PC program never cuts a PDF passage across pages, so such a mark is still refused there
  assert.equal(link(lessonMeta({ library: undefined })), null);
  assert.equal(link(lessonMeta({ endAnchor: 'javascript:1' })), null);
});

test('the Room reports half of a library lesson once', async () => {
  const url = 'POST /api/me/library/lessons/ao_' + 'c'.repeat(24) + '/progress';
  let status = 503;
  const { A, calls } = boot({ 'GET /api/auth/me': me, [url]: () => ({ status, json: { ok: status === 200 } }) });
  const at = (row, over = {}) => A.lessonRow({ text_key: LESSON, source_meta: lessonMeta(), row, rows: 20, ...over });
  const sent = () => calls.filter(c => c.key === url);
  await at(8); assert.equal(sent().length, 0);
  await at(9); assert.deepEqual(sent().map(c => c.body), [{ row: 10, rows: 20 }]);
  status = 200; await at(10); assert.equal(sent().length, 2, 'a failed report is repeated');
  await at(15); await Promise.all([at(19), at(19)]); assert.equal(sent().length, 2);
  await at(19, { source_meta: lessonMeta({ library: undefined }), text_key: 'assistant:ao_' + 'd'.repeat(24) });
  await at(19, { source_meta: null }); await at(19, { text_key: 'my-text' });
  assert.equal(calls.filter(c => c.key.startsWith('POST')).length, 2);
});
