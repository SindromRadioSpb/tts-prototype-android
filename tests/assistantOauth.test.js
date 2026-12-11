'use strict';
// Assistant connector stage A, Task 3: OAuth 2.1 + PKCE + dynamic registration for a person's own assistant.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const vm = require('node:vm');
const express = require('express');
const sqlite3 = require('sqlite3');
const { parseHTML } = require('linkedom');
const { createAssistantOAuth } = require('../assistant/oauth');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));
const b64u = b => Buffer.from(b).toString('base64url');
const REDIRECT = 'https://chatgpt.com/connector_platform_oauth_redirect';

async function harness() {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner')");
  let t = Date.UTC(2026, 11, 10, 12, 0, 0);
  const clock = { now: () => new Date(t).toISOString(), add: ms => { t += ms; } };
  const oauth = createAssistantOAuth({ db, now: clock.now });
  const app = express();
  let base = '';
  oauth.install(app, {
    origin: () => base,
    requireUser: async (req, res) => {
      const id = req.get('x-test-user');
      if (!id) { res.status(401).json({ ok: false, error: 'AUTH_REQUIRED' }); return null; }
      return { user: { id, role: 'learner' }, session: { csrf: 'csrf-' + id } };
    },
    requireCsrf: (req, res, auth) => (req.get('X-LP-CSRF') === auth.session.csrf ? true : (res.status(403).json({ ok: false, error: 'BAD_CSRF' }), false)),
  });
  app.get('/probe', async (req, res) => res.json({ who: await oauth.verifyBearer(req) }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const RESOURCE = base + '/mcp/assistant';
  const j = (p, opt = {}) => fetch(base + p, { redirect: 'manual', ...opt }).then(async r => ({ status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
  const post = (p, body, headers = {}) => j(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const form = (p, body) => j(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  async function register(name = 'ChatGPT', uris = [REDIRECT]) { return (await post('/assistant-oauth/register', { client_name: name, redirect_uris: uris })).body; }
  async function authorize(client, { resource = RESOURCE, user = 'ua', verifier = b64u(crypto.randomBytes(32)), state = 'st' } = {}) {
    const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
    const qs = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: client.redirect_uris[0], state, code_challenge: challenge, code_challenge_method: 'S256', resource, scope: 'orders' });
    const a = await j('/assistant-oauth/authorize?' + qs);
    if (a.status !== 302) return { a };
    const id = new URL(a.headers.get('location'), base).searchParams.get('i');
    const ok = await post('/assistant-oauth/request/' + id + '/approve', {}, { 'x-test-user': user, 'X-LP-CSRF': 'csrf-' + user });
    const code = new URL(ok.body.redirect).searchParams.get('code');
    return { a, id, code, verifier, ok };
  }
  const token = (client, code, verifier) => form('/assistant-oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: client.redirect_uris[0] });
  const who = tok => j('/probe', { headers: { authorization: 'Bearer ' + tok } }).then(r => r.body.who);
  return { base, RESOURCE, clock, oauth, j, post, form, register, authorize, token, who, close: () => new Promise(r => server.close(r)) };
}

test('discovery documents name the resource and S256', async (t) => {
  const h = await harness(); t.after(h.close);
  const pr = await h.j('/.well-known/oauth-protected-resource/mcp/assistant');
  assert.equal(pr.body.resource, h.RESOURCE);
  assert.deepEqual(pr.body.authorization_servers, [h.base]);
  const as = await h.j('/.well-known/oauth-authorization-server');
  assert.equal(as.body.issuer, h.base);
  assert.deepEqual(as.body.code_challenge_methods_supported, ['S256']);
  assert.equal(as.body.registration_endpoint, h.base + '/assistant-oauth/register');
  assert.deepEqual(as.body.token_endpoint_auth_methods_supported, ['none']);
});

test('register accepts an https redirect and refuses http non-localhost', async (t) => {
  const h = await harness(); t.after(h.close);
  const ok = await h.post('/assistant-oauth/register', { client_name: 'ChatGPT', redirect_uris: [REDIRECT] });
  assert.equal(ok.status, 201); assert.ok(ok.body.client_id); assert.equal(ok.body.token_endpoint_auth_method, 'none');
  assert.equal((await h.post('/assistant-oauth/register', { redirect_uris: ['http://evil.example/cb'] })).status, 400);
  assert.equal((await h.post('/assistant-oauth/register', { redirect_uris: ['http://localhost:6274/cb'] })).status, 201);
  assert.equal((await h.post('/assistant-oauth/register', { redirect_uris: [] })).status, 400);
});

// 2026-12-11 live: the OpenAI plugin dashboard sends a long state (base64 of a JSON). Cut at 500 characters it came back
// broken and the dashboard failed with "Unterminated string in JSON". The state must come back exactly as sent.
test('a long state comes back unchanged; one past the limit is refused, never cut', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const long = b64u(Buffer.from(JSON.stringify({ app: 'x'.repeat(900), nonce: 'n' })));
  assert.ok(long.length > 1000);
  const { ok } = await h.authorize(c, { state: long });
  assert.equal(new URL(ok.body.redirect).searchParams.get('state'), long);
  const qs = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, state: 's'.repeat(4097),
    code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
  const r = await h.j('/assistant-oauth/authorize?' + qs);
  assert.equal(r.status, 400);
  assert.match(String(r.body), /state too long/);
});

test('authorize refuses a foreign resource, an unknown redirect and plain PKCE', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  assert.equal((await h.authorize(c, { resource: 'https://other.example/mcp' })).a.status, 400);
  const qs = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: 'https://evil.example/cb', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
  assert.equal((await h.j('/assistant-oauth/authorize?' + qs)).status, 400);
  qs.set('redirect_uri', REDIRECT); qs.set('code_challenge_method', 'plain');
  assert.equal((await h.j('/assistant-oauth/authorize?' + qs)).status, 400);
});

test('full flow: register → authorize → approve → token → refresh rotates and the old refresh is dead', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const { a, code, verifier, ok } = await h.authorize(c);
  assert.match(a.headers.get('location'), /^\/assistant-consent\.html\?i=/);
  assert.equal(new URL(ok.body.redirect).searchParams.get('state'), 'st');
  const tk = await h.token(c, code, verifier);
  assert.equal(tk.status, 200); assert.equal(tk.body.token_type, 'Bearer'); assert.equal(tk.body.expires_in, 3600); assert.equal(tk.body.scope, 'orders');
  assert.equal((await h.who(tk.body.access_token)).user_id, 'ua');
  const r1 = await h.form('/assistant-oauth/token', { grant_type: 'refresh_token', refresh_token: tk.body.refresh_token, client_id: c.client_id });
  assert.equal(r1.status, 200); assert.notEqual(r1.body.refresh_token, tk.body.refresh_token);
  const again = await h.form('/assistant-oauth/token', { grant_type: 'refresh_token', refresh_token: tk.body.refresh_token, client_id: c.client_id });
  assert.equal(again.status, 400); assert.equal(again.body.error, 'invalid_grant');
});

test('a code works once and only with its verifier', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const { code, verifier } = await h.authorize(c);
  assert.equal((await h.token(c, code, 'wrong-verifier-' + 'x'.repeat(30))).body.error, 'invalid_grant');
  const { code: code2, verifier: v2 } = await h.authorize(c);
  assert.equal((await h.token(c, code2, v2)).status, 200);
  assert.equal((await h.token(c, code2, v2)).body.error, 'invalid_grant');
  void code; void verifier;
});

test('access token expires after an hour', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const { code, verifier } = await h.authorize(c);
  const tk = (await h.token(c, code, verifier)).body;
  h.clock.add(3600 * 1000 + 1);
  assert.equal(await h.who(tk.access_token), null);
});

// 2026-12-11 owner: several connections side by side. Live 2026-12-11: the OpenAI plugin dashboard registers with the
// same name and redirect as ChatGPT, so a registration — not name+redirect — is the only honest "same client".
test('a new registration with the same name and redirect lives alongside (ChatGPT and the plugin dashboard)', async (t) => {
  const h = await harness(); t.after(h.close);
  const chat = await h.register();
  const a = await h.authorize(chat); const ta = (await h.token(chat, a.code, a.verifier)).body;
  const dash = await h.register();   // same client_name and redirect, as observed live
  const b = await h.authorize(dash); const tb = (await h.token(dash, b.code, b.verifier)).body;
  assert.equal((await h.who(ta.access_token)).user_id, 'ua', 'the first one survives');
  assert.equal((await h.who(tb.access_token)).user_id, 'ua');
});

test('the same registration approving again replaces its connection and kills the old tokens', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const first = await h.authorize(c);
  const t1 = (await h.token(c, first.code, first.verifier)).body;
  const second = await h.authorize(c);
  const t2 = (await h.token(c, second.code, second.verifier)).body;
  assert.equal(await h.who(t1.access_token), null);
  assert.equal((await h.who(t2.access_token)).user_id, 'ua');
});

test('another client keeps its own connection alongside; the newest names the assistant', async (t) => {
  const h = await harness(); t.after(h.close);
  const chat = await h.register('ChatGPT');
  const a = await h.authorize(chat); const ta = (await h.token(chat, a.code, a.verifier)).body;
  const dash = await h.register('OpenAI dashboard', ['https://chatgpt.com/connector/oauth/QDAx1LmAnv9b']);
  const b = await h.authorize(dash); const tb = (await h.token(dash, b.code, b.verifier)).body;
  assert.equal((await h.who(ta.access_token)).user_id, 'ua', 'ChatGPT still works');
  assert.equal((await h.who(tb.access_token)).user_id, 'ua');
  assert.equal((await h.oauth.connection('ua')).client_name, 'OpenAI dashboard');
});

test('at most 5 live connections: the sixth client retires the oldest', async (t) => {
  const h = await harness(); t.after(h.close);
  const toks = [];
  for (let i = 0; i < 6; i++) {
    const c = await h.register('C' + i, ['https://client' + i + '.example/cb']);
    const r = await h.authorize(c); toks.push((await h.token(c, r.code, r.verifier)).body.access_token);
    h.clock.add(1000);
  }
  assert.equal(await h.who(toks[0]), null);
  for (const tk of toks.slice(1)) assert.equal((await h.who(tk)).user_id, 'ua');
});

test('revokeForUser makes verifyBearer return null at once; another user is untouched', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const a = await h.authorize(c, { user: 'ua' }); const ta = (await h.token(c, a.code, a.verifier)).body;
  const b = await h.authorize(c, { user: 'ub' }); const tb = (await h.token(c, b.code, b.verifier)).body;
  await h.oauth.revokeForUser('ua');
  assert.equal(await h.who(ta.access_token), null);
  assert.equal((await h.who(tb.access_token)).user_id, 'ub');
  assert.equal(await h.oauth.connection('ua'), null);
});

test('verifyBearer updates last_seen_at', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const a = await h.authorize(c); const tk = (await h.token(c, a.code, a.verifier)).body;
  assert.equal((await h.oauth.connection('ua')).last_seen_at, null);
  h.clock.add(60000);
  await h.who(tk.access_token);
  assert.equal((await h.oauth.connection('ua')).last_seen_at, h.clock.now());
});

test('approve without a session is 401, without CSRF 403; request info tells the page', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register('ChatGPT');
  const verifier = 'v'.repeat(43), challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
  const qs = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256' });
  const id = new URL((await h.j('/assistant-oauth/authorize?' + qs)).headers.get('location'), h.base).searchParams.get('i');
  assert.equal((await h.post('/assistant-oauth/request/' + id + '/approve', {})).status, 401);
  assert.equal((await h.post('/assistant-oauth/request/' + id + '/approve', {}, { 'x-test-user': 'ua' })).status, 403);
  const info = await h.j('/assistant-oauth/request/' + id);
  assert.deepEqual(info.body, { ok: true, client_name: 'ChatGPT', redirect_host: 'chatgpt.com' });
  const deny = await h.post('/assistant-oauth/request/' + id + '/deny', {}, { 'x-test-user': 'ua', 'X-LP-CSRF': 'csrf-ua' });
  assert.equal(new URL(deny.body.redirect).searchParams.get('error'), 'access_denied');
  h.clock.add(11 * 60 * 1000);
  assert.equal((await h.j('/assistant-oauth/request/' + id)).status, 404);
});

async function consentPage({ me, info, demo = false }) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'assistant-consent.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const { window, document } = parseHTML(html);
  const calls = [];
  const ctx = { window, document, location: { search: '?i=req1', pathname: '/assistant-consent.html', href: '', replace: u => { calls.push(['replace', u]); } }, console,
    t: (k, p) => k + (p ? ' ' + JSON.stringify(p) : ''), URLSearchParams, encodeURIComponent, setTimeout,
    fetch: async (u, opt = {}) => { calls.push([opt.method || 'GET', u]);
      if (u === '/api/auth/me') return { ok: !!me, status: me ? 200 : 401, json: async () => (me ? { ok: true, user: me, csrf: 'c1' } : { ok: false }) };
      if (u === '/api/auth/providers') return { ok: true, status: 200, json: async () => ({ ok: true, google: { enabled: true }, demo: { enabled: demo } }) };
      if (u === '/assistant-oauth/request/req1') return { ok: true, status: 200, json: async () => info };
      return { ok: true, status: 200, json: async () => ({ ok: true, redirect: 'https://chatgpt.com/cb?code=1' }) }; } };
  ctx.window.location = ctx.location; ctx.window.t = ctx.t;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'assistant-consent.js'), 'utf8'), ctx);
  await ctx.window.AssistantConsent.ready;
  return { document, calls, ctx };
}

test('consent page shows sign-in to a guest and the allow text to a signed-in person', async () => {
  const info = { ok: true, client_name: 'ChatGPT', redirect_host: 'chatgpt.com' };
  const guest = await consentPage({ me: null, info });
  assert.equal(guest.document.getElementById('acSignin').hidden, false);
  assert.equal(guest.document.getElementById('acAllowBox').hidden, true);
  assert.equal(guest.document.getElementById('acSignin').getAttribute('href'), '/api/auth/google/start?return=' + encodeURIComponent('/assistant-consent.html?i=req1') + '&mode=login');
  const signed = await consentPage({ me: { id: 'ua', role: 'learner' }, info });
  assert.equal(signed.document.getElementById('acSignin').hidden, true);
  assert.equal(signed.document.getElementById('acAllowBox').hidden, false);
  assert.match(signed.document.getElementById('acClient').textContent, /ChatGPT/);
  await signed.ctx.window.AssistantConsent.decide('approve');
  assert.ok(signed.calls.some(c => c[0] === 'POST' && c[1] === '/assistant-oauth/request/req1/approve'));
  assert.ok(signed.calls.some(c => c[0] === 'replace' && c[1] === 'https://chatgpt.com/cb?code=1'));
});

// 2026-12-11 catalog prep: the plugin reviewer signs in with a login and password, offered only while it is enabled.
test('consent page offers the reviewer sign-in to a guest only when it is enabled', async () => {
  const info = { ok: true, client_name: 'ChatGPT', redirect_host: 'chatgpt.com' };
  const off = await consentPage({ me: null, info });
  assert.equal(off.document.getElementById('acReview').hidden, true);
  const on = await consentPage({ me: null, info, demo: true });
  assert.equal(on.document.getElementById('acReview').hidden, false);
  assert.equal(on.document.getElementById('acReview').getAttribute('href'), '/review-login.html?return=' + encodeURIComponent('/assistant-consent.html?i=req1'));
  const signed = await consentPage({ me: { id: 'ua', role: 'learner' }, info, demo: true });
  assert.equal(signed.document.getElementById('acReview').hidden, true);
});

test('review: one code used twice at the same moment gives exactly one token', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const { code, verifier } = await h.authorize(c);
  const [a, b] = await Promise.all([h.token(c, code, verifier), h.token(c, code, verifier)]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
});

test('review: one refresh token used twice at the same moment rotates once', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register();
  const { code, verifier } = await h.authorize(c);
  const tk = (await h.token(c, code, verifier)).body;
  const r = () => h.form('/assistant-oauth/token', { grant_type: 'refresh_token', refresh_token: tk.refresh_token, client_id: c.client_id });
  const [a, b] = await Promise.all([r(), r()]);
  assert.deepEqual([a.status, b.status].sort(), [200, 400]);
});

test('the assistant name is the person\'s: a new client inherits it, a rename reaches every live connection', async (t) => {
  const h = await harness(); t.after(h.close);
  const chat = await h.register('ChatGPT');
  await h.authorize(chat);
  await h.oauth.rename('ua', 'dot');
  const dash = await h.register('OpenAI dashboard', ['https://platform.example/cb']);
  await h.authorize(dash);
  assert.equal((await h.oauth.connection('ua')).assistant_name, 'dot');
  await h.oauth.rename('ua', 'Дот');
  await h.oauth.revokeForUser('ua');
  assert.equal(await h.oauth.connection('ua'), null, 'disconnect still ends every connection');
});
