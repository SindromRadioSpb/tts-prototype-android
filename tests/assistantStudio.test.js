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
  return { A: window.AssistantStudio, document, calls };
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

test('order dialog refuses empty and over-400 texts', async () => {
  const { A, document } = boot({ 'GET /api/me/assistant': st() });
  await A.load();
  A.openOrder({ text: '  \n \n' });
  assert.equal(document.querySelector('.lp-assistant-send').disabled, true);
  assert.match(document.querySelector('.lp-assistant-msg').textContent, /assistantStudio\.emptyText/);
  A.openOrder({ text: Array.from({ length: 401 }, (_, i) => 'שורה ' + i).join('\n') });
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
