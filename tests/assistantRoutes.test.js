'use strict';
// Assistant connector stage A, Task 5: the person's routes, the probe page and the server wiring.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const express = require('express');
const sqlite3 = require('sqlite3');
const { parseHTML } = require('linkedom');
const { install } = require('../assistant/routes');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));

async function harness({ consent = true } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql') + mig('125_assistant_connection_scope.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner')");
  const app = express();
  let base = '';
  const wired = install(app, {
    db, origin: () => base,
    requireUser: async (req, res) => { const id = req.get('x-test-user'); if (!id) { res.status(401).json({ ok: false, error: 'AUTH_REQUIRED' }); return null; } return { user: { id, role: 'learner' }, session: { csrf: 'c-' + id } }; },
    requireCsrf: (req, res, auth) => (req.get('X-LP-CSRF') === auth.session.csrf ? true : (res.status(403).json({ ok: false, error: 'BAD_CSRF' }), false)),
    artifacts: { hasConsentVersioned: async () => (consent === 'old' ? { ok: false, reconsent: true } : { ok: !!consent, reconsent: false }), put: async () => ({ ok: true, stored: true }) },
  });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const as = (user, method, p, body) => fetch(base + p, { method, headers: { 'content-type': 'application/json', ...(user ? { 'x-test-user': user, 'X-LP-CSRF': 'c-' + user } : {}) }, body: body ? JSON.stringify(body) : undefined })
    .then(async r => ({ status: r.status, body: await r.json() }));
  return { base, db, wired, as, close: () => new Promise(r => server.close(r)) };
}

test('guest gets 401; a learner can create, list and cancel own orders, not another\'s', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.equal((await h.as(null, 'GET', '/api/me/assistant')).status, 401);
  const c = await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום\nתודה', title: 'Проба' });
  assert.equal(c.status, 201); assert.equal(c.body.order.status, 'QUEUED');
  const me = await h.as('ua', 'GET', '/api/me/assistant');
  assert.equal(me.body.mcp_url, h.base + '/mcp/assistant');
  assert.equal(me.body.connection, null);
  assert.equal(me.body.open_orders, 1);
  assert.equal(me.body.orders[0].lines, 2); assert.equal(me.body.orders[0].inputs, undefined);
  assert.ok(Array.isArray(me.body.orders[0].events));
  assert.equal((await h.as('ub', 'GET', '/api/me/assistant')).body.orders.length, 0);
  assert.equal((await h.as('ub', 'POST', `/api/me/assistant/orders/${c.body.order.order_id}/cancel`)).status, 404);
  assert.equal((await h.as('ua', 'POST', `/api/me/assistant/orders/${c.body.order.order_id}/cancel`)).status, 200);
  assert.equal((await h.as('ua', 'POST', '/api/me/assistant/orders', { text: '' })).body.error, 'ORDER_EMPTY');
});

test('mutations need CSRF', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await fetch(h.base + '/api/me/assistant/orders', { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-user': 'ua' }, body: '{"text":"שלום"}' });
  assert.equal(r.status, 403);
});

test('order without cloud consent → 409 CLOUD_CONSENT_REQUIRED', async (t) => {
  const h = await harness({ consent: false }); t.after(h.close);
  const r = await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'CLOUD_CONSENT_REQUIRED');
});

test('disconnect revokes at once', async (t) => {
  const h = await harness(); t.after(h.close);
  await exec(h.db, "INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at) VALUES('cn1','ua','ac1','dot','2026-12-10T00:00:00Z')");
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.connection.client_name, 'dot');
  assert.equal((await h.as('ua', 'DELETE', '/api/me/assistant/connection')).status, 200);
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.connection, null);
});

test('install mounts the connector: discovery, MCP challenge and registration', async (t) => {
  const h = await harness(); t.after(h.close);
  assert.equal((await fetch(h.base + '/.well-known/oauth-protected-resource/mcp/assistant')).status, 200);
  assert.equal((await fetch(h.base + '/mcp/assistant', { method: 'POST', body: '{}' })).status, 401);
  const reg = await fetch(h.base + '/assistant-oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['https://chatgpt.com/cb'] }) });
  assert.equal(reg.status, 201);
});

test('server installs the assistant routes', () => {
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srv, /require\("\.\/assistant\/routes"\)\.install\(app,/);
});

async function page(state) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'assistant.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const { window, document } = parseHTML(html);
  const ctx = { window, document, console, URLSearchParams, setTimeout, clearTimeout, setInterval: () => 0, Date,
    location: { href: 'https://lp.test/assistant.html', pathname: '/assistant.html', search: '' },
    navigator: { clipboard: { writeText: async () => {} } },
    fetch: async (u) => { if (u === '/api/auth/me') return { ok: true, status: 200, json: async () => ({ ok: true, user: { id: 'ua' }, csrf: 'c' }) };
      return { ok: true, status: 200, json: async () => state }; } };
  window.t = (k, p) => k + (p ? ' ' + JSON.stringify(p) : '');
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'assistant-page.js'), 'utf8'), ctx);
  await window.AssistantPage.ready;
  return document;
}

test('page renders connection and order statuses from the API', async () => {
  const now = Date.now();
  const doc = await page({ ok: true, mcp_url: 'https://lp.test/mcp/assistant', open_orders: 1,
    connection: { client_name: 'dot', last_seen_at: new Date(now - 3 * 3600 * 1000).toISOString() },
    orders: [
      { order_id: 'o1', status: 'TAKEN', title: 'Первый', lines: 3, taken_at: new Date(now - 5 * 60000).toISOString(), events: [] },
      { order_id: 'o2', status: 'FAILED', title: 'Второй', lines: 3, attempts: 3, last_error: 'ORDER_ROWS_MISSING', events: [] },
      { order_id: 'o3', status: 'DECLINED', title: 'Третий', lines: 1, last_error: 'не иврит', events: [] },
      { order_id: 'o4', status: 'READY', title: 'Четвёртый', lines: 1, events: [] },
    ] });
  assert.equal(doc.getElementById('apMcpUrl').textContent, 'https://lp.test/mcp/assistant');
  assert.match(doc.getElementById('apConn').textContent, /assistantPage\.connected/);
  assert.equal(doc.getElementById('apHint').hidden, false);
  const rows = [...doc.querySelectorAll('#apOrders li')].map(li => li.textContent);
  assert.match(rows[0], /assistantPage\.status\.TAKEN/); assert.match(rows[0], /"min":5/);
  assert.match(rows[1], /assistantPage\.status\.FAILED/); assert.match(rows[1], /ORDER_ROWS_MISSING/);
  assert.match(rows[2], /не иврит/);
  assert.match(rows[3], /assistantPage\.status\.READY/);
  assert.equal(doc.querySelectorAll('#apOrders li button[data-cancel]').length, 1);
});

test('page without a connection waits for the first call and hides the hint', async () => {
  const doc = await page({ ok: true, mcp_url: 'u', open_orders: 0, connection: null, orders: [] });
  assert.match(doc.getElementById('apConn').textContent, /assistantPage\.waiting/);
  assert.equal(doc.getElementById('apHint').hidden, true);
  assert.equal(doc.getElementById('apDisconnect').hidden, true);
});

// ── final review fixes ──
test('review: an old-version cloud grant → 409 CLOUD_RECONSENT_REQUIRED', async (t) => {
  const h = await harness({ consent: 'old' }); t.after(h.close);
  const r = await h.as('ua', 'POST', '/api/me/assistant/orders', { text: 'שלום' });
  assert.equal(r.status, 409); assert.equal(r.body.error, 'CLOUD_RECONSENT_REQUIRED');
  assert.equal((await h.as('ua', 'GET', '/api/me/assistant')).body.cloud, 'reconsent');
});

test('review: a database failure answers 500 on every surface and the process keeps serving', async (t) => {
  const app = express();
  let base = '';
  const broken = { run: (s, p, cb) => cb(new Error('SQLITE_BUSY')), get: (s, p, cb) => cb(new Error('SQLITE_BUSY')), all: (s, p, cb) => cb(new Error('SQLITE_BUSY')) };
  install(app, { db: broken, origin: () => base,
    requireUser: async () => ({ user: { id: 'ua', role: 'learner' }, session: { csrf: 'c' } }), requireCsrf: () => true,
    artifacts: { hasConsentVersioned: async () => { throw new Error('DB_NOT_AVAILABLE'); }, put: async () => ({ ok: true }) } });
  app.get('/alive', (req, res) => res.json({ ok: true }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); }); t.after(() => new Promise(r => server.close(r)));
  base = 'http://127.0.0.1:' + server.address().port;
  const j = { 'content-type': 'application/json' };
  const hits = [
    fetch(base + '/api/me/assistant'),
    fetch(base + '/api/me/assistant/orders', { method: 'POST', headers: j, body: '{"text":"שלום"}' }),
    fetch(base + '/assistant-oauth/register', { method: 'POST', headers: j, body: JSON.stringify({ redirect_uris: ['https://chatgpt.com/cb'] }) }),
    fetch(base + '/assistant-oauth/authorize?client_id=x', { redirect: 'manual' }),
    fetch(base + '/assistant-oauth/token', { method: 'POST', headers: j, body: '{"grant_type":"refresh_token","refresh_token":"x"}' }),
    fetch(base + '/mcp/assistant', { method: 'POST', headers: { ...j, authorization: 'Bearer abc' }, body: '{}' }),
  ];
  for (const r of await Promise.all(hits)) assert.equal(r.status, 500, r.url);
  assert.equal((await fetch(base + '/alive')).status, 200);
});
