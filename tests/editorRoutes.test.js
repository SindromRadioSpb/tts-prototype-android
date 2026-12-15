'use strict';
// Editor connector, Task 3 wiring: real OAuth + real news editors + /mcp/editor (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const express = require('express');
const sqlite3 = require('sqlite3');
const { createAssistantOAuth } = require('../assistant/oauth');
const { createNewsEditorAuth } = require('../news/newsEditorAuth');
const { installEditorConnector } = require('../editor/routes');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const all = (db, s, p = []) => new Promise((res, rej) => db.all(s, p, (e, r) => e ? rej(e) : res(r)));
const b64u = b => Buffer.from(b).toString('base64url');
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback';

async function harness({ globalJson = false } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql') + mig('125_assistant_connection_scope.sql') + mig('130_assistant_receiver.sql') + mig('078_news.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('uo','owner')");
  const oauth = createAssistantOAuth({ db });
  const editorAuth = createNewsEditorAuth({ db });
  const app = express();
  // The app's global JSON parser, as in server.js, when a test asks for it (review C1).
  if (globalJson) app.use(express.json({ limit: '10mb' }));
  let base = '';
  oauth.install(app, { origin: () => base,
    requireUser: async req => ({ user: { id: 'uo', role: 'owner' }, session: { csrf: 'c' } }), requireCsrf: () => true });
  const calls = [];
  const connector = installEditorConnector(app, { origin: () => base, oauth, editorAuth: () => editorAuth,
    services: () => ({
      harvester: { nextEdition: async () => null }, orders: { list: async () => [], fail: async (...a) => { calls.push(a); return {}; } },
      cardTranslations: { next: async () => [], submit: async () => [] },
      newsRepo: {}, queue: { nextForDot: async () => null, dotQuota: async () => ({}) }, channels: { candidates: async () => [] },
      candidateRound: async () => ({}), mediaCorrections: {}, ws: { list: () => [] }, packRate: { over: () => false }, dailyPublisher: {}, translationReview: {},
    }) });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const j = (p, opt = {}) => fetch(base + p, { redirect: 'manual', ...opt });
  async function connect() {
    const c = await (await j('/assistant-oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: [REDIRECT] }) })).json();
    const verifier = b64u(crypto.randomBytes(32)), challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
    const qs = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', resource: base + '/mcp/editor' });
    const id = new URL((await j('/assistant-oauth/authorize?' + qs)).headers.get('location'), base).searchParams.get('i');
    const ok = await (await j('/assistant-oauth/request/' + id + '/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).json();
    const code = new URL(ok.redirect).searchParams.get('code');
    const tok = await (await j('/assistant-oauth/token', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, client_id: c.client_id, redirect_uri: REDIRECT }).toString() })).json();
    return { c, tok };
  }
  const call = async (tok, name, args = {}) => {
    const r = await j('/mcp/editor', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: 'Bearer ' + tok },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) });
    const t = await r.text();
    const data = t.startsWith('event:') ? JSON.parse(t.split(/\r?\n/).filter(l => l.startsWith('data:')).map(l => l.slice(5)).join('')) : (t ? JSON.parse(t) : null);
    return { status: r.status, body: data };
  };
  return { db, oauth, editorAuth, connector, calls, connect, call, close: () => new Promise(r => server.close(r)) };
}

test('an owner\'s editor connection works on /mcp/editor as its own news editor', async (t) => {
  const h = await harness(); t.after(h.close);
  const { tok } = await h.connect();
  assert.equal(tok.scope, 'editor');
  const r = await h.call(tok.access_token, 'news_fail_order', { order_id: 'no1', reason: 'нет текста' });
  assert.equal(r.status, 200);
  const eds = await all(h.db, 'SELECT editor_id, label, status FROM news_editors');
  assert.equal(eds.length, 1); assert.equal(eds[0].label, 'Claude'); assert.equal(eds[0].status, 'ACTIVE');
  assert.equal(h.calls[0][0].editor_id, eds[0].editor_id);
});

test('disconnecting revokes the editor: 401 on /mcp/editor and the news editor is REVOKED', async (t) => {
  const h = await harness(); t.after(h.close);
  const { tok } = await h.connect();
  await h.call(tok.access_token, 'editor_status');
  await h.oauth.revokeForUser('uo');
  assert.equal((await h.call(tok.access_token, 'editor_status')).status, 401);
  assert.equal((await all(h.db, 'SELECT status FROM news_editors'))[0].status, 'REVOKED');
});

test('the owner revoking that editor on the news page stops the connection too', async (t) => {
  const h = await harness(); t.after(h.close);
  const { tok } = await h.connect();
  await h.call(tok.access_token, 'editor_status');
  const [ed] = await all(h.db, 'SELECT editor_id FROM news_editors');
  await h.editorAuth.revokeEditor('uo', ed.editor_id);
  assert.equal((await h.call(tok.access_token, 'editor_status')).status, 401);
});

// Review C1 (2026-12-11): a global JSON parser that already read the body must not leave /mcp/editor waiting forever.
test('a body already parsed by a global JSON parser does not hang /mcp/editor', async (t) => {
  const h = await harness({ globalJson: true }); t.after(h.close);
  const { tok } = await h.connect();
  const r = await Promise.race([h.call(tok.access_token, 'editor_status'), new Promise(res => setTimeout(() => res('timeout'), 3000))]);
  assert.notEqual(r, 'timeout');
  assert.equal(r.status, 200);
  assert.equal(r.body.result.structuredContent.ok, true);
});

// Polish 3.11.994: the editor revoked on the News page takes its connection with it (the assistant page agrees).
test('revoking the connection\'s editor on the News page retires the connection', async (t) => {
  const h = await harness(); t.after(h.close);
  const { tok } = await h.connect();
  assert.equal((await h.call(tok.access_token, 'news_orders_list')).status, 200);
  const [ed] = await all(h.db, 'SELECT editor_id FROM news_editors');
  await h.editorAuth.revokeEditor('uo', ed.editor_id);
  await h.connector.editorRevoked(ed.editor_id);
  const [c] = await all(h.db, "SELECT revoked_at FROM assistant_connections WHERE scope='editor'");
  assert.ok(c.revoked_at);
  assert.equal((await h.call(tok.access_token, 'news_orders_list')).status, 401);
  await h.connector.editorRevoked('ned_unknown');
});
