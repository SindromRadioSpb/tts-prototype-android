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
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('123_assistant_oauth.sql') + mig('124_assistant_display_name.sql') + mig('125_assistant_connection_scope.sql') + mig('130_assistant_receiver.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner'),('uo','owner')");
  let t = Date.UTC(2026, 11, 10, 12, 0, 0);
  const clock = { now: () => new Date(t).toISOString(), add: ms => { t += ms; } };
  const oauth = createAssistantOAuth({ db, now: clock.now });
  const app = express();
  let base = '';
  const study = {};
  oauth.install(app, {
    grantStudy: async (...a) => study.grant && study.grant(...a),
    origin: () => base,
    requireUser: async (req, res) => {
      const id = req.get('x-test-user');
      if (!id) { res.status(401).json({ ok: false, error: 'AUTH_REQUIRED' }); return null; }
      return { user: { id, role: id === 'uo' ? 'owner' : 'learner' }, session: { csrf: 'csrf-' + id } };
    },
    requireCsrf: (req, res, auth) => (req.get('X-LP-CSRF') === auth.session.csrf ? true : (res.status(403).json({ ok: false, error: 'BAD_CSRF' }), false)),
  });
  app.get('/probe', async (req, res) => res.json({ who: await oauth.verifyBearer(req, req.query.scope ? { scope: req.query.scope } : undefined) }));
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  base = 'http://127.0.0.1:' + server.address().port;
  const RESOURCE = base + '/mcp/assistant';
  const j = (p, opt = {}) => fetch(base + p, { redirect: 'manual', ...opt }).then(async r => ({ status: r.status, headers: r.headers, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text() }));
  const post = (p, body, headers = {}) => j(p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const form = (p, body) => j(p, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body).toString() });
  async function register(name = 'ChatGPT', uris = [REDIRECT]) { return (await post('/assistant-oauth/register', { client_name: name, redirect_uris: uris })).body; }
  async function authorize(client, { resource = RESOURCE, user = 'ua', verifier = b64u(crypto.randomBytes(32)), state = 'st', scope = 'orders' } = {}) {
    const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
    const qs = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: client.redirect_uris[0], state, code_challenge: challenge, code_challenge_method: 'S256' });
    if (resource) qs.set('resource', resource);
    if (scope) qs.set('scope', scope);
    const a = await j('/assistant-oauth/authorize?' + qs);
    if (a.status !== 302 || !String(a.headers.get('location')).startsWith('/assistant-consent.html')) return { a };
    const id = new URL(a.headers.get('location'), base).searchParams.get('i');
    const ok = await post('/assistant-oauth/request/' + id + '/approve', {}, { 'x-test-user': user, 'X-LP-CSRF': 'csrf-' + user });
    const code = new URL(ok.body.redirect).searchParams.get('code');
    return { a, id, code, verifier, ok };
  }
  const token = (client, code, verifier) => form('/assistant-oauth/token', { grant_type: 'authorization_code', code, code_verifier: verifier, client_id: client.client_id, redirect_uri: client.redirect_uris[0] });
  const who = (tok, scope) => j('/probe' + (scope ? '?scope=' + scope : ''), { headers: { authorization: 'Bearer ' + tok } }).then(r => r.body.who);
  return { study, db, base, RESOURCE, EDITOR: base + '/mcp/editor', clock, oauth, j, post, form, register, authorize, token, who, close: () => new Promise(r => server.close(r)) };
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
  assert.deepEqual(info.body, { ok: true, client_name: 'ChatGPT', redirect_host: 'chatgpt.com', scope: 'orders', known: true });
  const deny = await h.post('/assistant-oauth/request/' + id + '/deny', {}, { 'x-test-user': 'ua', 'X-LP-CSRF': 'csrf-ua' });
  assert.equal(new URL(deny.body.redirect).searchParams.get('error'), 'access_denied');
  h.clock.add(11 * 60 * 1000);
  assert.equal((await h.j('/assistant-oauth/request/' + id)).status, 404);
});

async function consentPage({ me, info, demo = false, study = false }) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'assistant-consent.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const { window, document } = parseHTML(html);
  const calls = [];
  const ctx = { window, document, location: { search: '?i=req1', pathname: '/assistant-consent.html', href: '', replace: u => { calls.push(['replace', u]); } }, console,
    t: (k, p) => k + (p ? ' ' + JSON.stringify(p) : ''), URLSearchParams, encodeURIComponent, setTimeout,
    fetch: async (u, opt = {}) => { calls.push([opt.method || 'GET', u, opt.body && JSON.parse(opt.body)]);
      if (u === '/api/me/assistant/study-access') return { ok: study, status: 200, json: async () => ({ ok: true, cloud: true, connections: [] }) };
      if (u === '/api/auth/me') return { ok: !!me, status: me ? 200 : 401, json: async () => (me ? { ok: true, user: me, csrf: 'c1' } : { ok: false }) };
      if (u === '/api/auth/providers') return { ok: true, status: 200, json: async () => ({ ok: true, google: { enabled: true }, demo: { enabled: demo } }) };
      if (u === '/assistant-oauth/request/req1') return { ok: true, status: 200, json: async () => info };
      return { ok: true, status: 200, json: async () => ({ ok: true, redirect: 'https://chatgpt.com/cb?code=1' }) }; } };
  ctx.window.location = ctx.location; ctx.window.t = ctx.t;
  for (const f of ['study-items.js', 'assistant-consent.js']) vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', f), 'utf8'), ctx);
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

// Editor connector (plan 2026-12-11-editor-connector, Task 1): a second resource, scope "editor", owner only.
async function connect(h, { user = 'uo', name = 'Claude', scope = 'editor', resource } = {}) {
  const c = await h.register(name);
  const r = await h.authorize(c, { user, scope, resource: resource === undefined ? (scope === 'editor' ? h.EDITOR : h.RESOURCE) : resource });
  if (!r.code) return { c, r };
  const tok = (await h.token(c, r.code, r.verifier)).body;
  return { c, r, tok };
}

test('editor resource metadata names /mcp/editor and scope editor; AS lists both scopes', async (t) => {
  const h = await harness(); t.after(h.close);
  const pr = await h.j('/.well-known/oauth-protected-resource/mcp/editor');
  assert.equal(pr.body.resource, h.EDITOR);
  assert.deepEqual(pr.body.scopes_supported, ['editor']);
  assert.deepEqual((await h.j('/.well-known/oauth-protected-resource/mcp/assistant')).body.scopes_supported, ['orders']);
  assert.deepEqual((await h.j('/.well-known/oauth-authorization-server')).body.scopes_supported, ['orders', 'editor']);
});

test('authorize: resource /mcp/editor or scope editor makes an editor request; mixing scopes is refused', async (t) => {
  const h = await harness(); t.after(h.close);
  const byResource = await connect(h, { scope: null, resource: h.EDITOR });
  assert.equal((await h.j('/assistant-oauth/request/' + byResource.r.id)).status, 404); // consumed by approve
  assert.equal((await h.who(byResource.tok.access_token, 'editor')).scope, 'editor');
  const byScope = await connect(h, { scope: 'editor', resource: null });
  assert.equal((await h.who(byScope.tok.access_token, 'editor')).scope, 'editor');
  const c = await h.register('Mixed');
  const mixed = await h.authorize(c, { user: 'uo', scope: 'orders editor', resource: null });
  assert.equal(mixed.a.status, 302);
  assert.equal(new URL(mixed.a.headers.get('location')).searchParams.get('error'), 'invalid_scope');
  const wrong = await h.authorize(c, { user: 'uo', scope: 'orders', resource: h.EDITOR });
  assert.equal(new URL(wrong.a.headers.get('location')).searchParams.get('error'), 'invalid_scope');
});

test('request info tells the consent page the scope', async (t) => {
  const h = await harness(); t.after(h.close);
  const c = await h.register('Claude');
  const qs = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: REDIRECT, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource: h.EDITOR });
  const a = await h.j('/assistant-oauth/authorize?' + qs);
  const id = new URL(a.headers.get('location'), h.base).searchParams.get('i');
  assert.equal((await h.j('/assistant-oauth/request/' + id)).body.scope, 'editor');
});

test('a learner approving an editor request gets access_denied and no connection', async (t) => {
  const h = await harness(); t.after(h.close);
  const { r } = await connect(h, { user: 'ua' });
  assert.equal(r.ok.status, 200);
  assert.equal(new URL(r.ok.body.redirect).searchParams.get('error'), 'access_denied');
  assert.equal(await h.oauth.connection('ua'), null);
});

test('an editor token verifies only for scope editor; an orders token never for editor', async (t) => {
  const h = await harness(); t.after(h.close);
  const ed = await connect(h);
  const who = await h.who(ed.tok.access_token, 'editor');
  assert.equal(who.user_id, 'uo'); assert.equal(who.scope, 'editor'); assert.equal(who.client_name, 'Claude');
  assert.equal(await h.who(ed.tok.access_token), null);
  const ord = await connect(h, { scope: 'orders', name: 'ChatGPT' });
  assert.equal((await h.who(ord.tok.access_token)).scope, 'orders');
  assert.equal(await h.who(ord.tok.access_token, 'editor'), null);
});

test('an owner demoted to learner loses the editor token at once', async (t) => {
  const h = await harness(); t.after(h.close);
  const ed = await connect(h);
  await new Promise((res, rej) => h.db.run("UPDATE users SET role='learner' WHERE id='uo'", e => e ? rej(e) : res()));
  assert.equal(await h.who(ed.tok.access_token, 'editor'), null);
});

test('the limit of 5 counts per scope: 5 orders + editors live side by side; a sixth editor retires the oldest editor', async (t) => {
  const h = await harness(); t.after(h.close);
  const orders = []; for (let i = 0; i < 5; i++) orders.push(await connect(h, { scope: 'orders', name: 'O' + i }));
  const eds = []; for (let i = 0; i < 6; i++) { eds.push(await connect(h, { name: 'E' + i })); h.clock.add(1000); }
  for (const o of orders) assert.ok(await h.who(o.tok.access_token), 'orders connection kept');
  assert.equal(await h.who(eds[0].tok.access_token, 'editor'), null);
  for (const e of eds.slice(1)) assert.ok(await h.who(e.tok.access_token, 'editor'));
});

test('retiring an editor connection calls onRetire with its id', async (t) => {
  const h = await harness(); t.after(h.close);
  const seen = []; h.oauth.onRetire(ids => seen.push(...ids));
  const a = await connect(h, { name: 'Claude' });
  const again = await h.authorize(a.c, { user: 'uo', scope: 'editor', resource: h.EDITOR }); // same registration replaces its own
  assert.ok(again.code);
  assert.equal(seen.length, 1);
  await h.oauth.revokeForUser('uo');
  assert.equal(seen.length, 2);
});

test('consent page for the editor scope: the owner sees the editor rights, anyone else only the owner-only note', async () => {
  const info = { ok: true, client_name: 'Claude', redirect_host: 'claude.ai', scope: 'editor' };
  const owner = await consentPage({ me: { id: 'uo', role: 'owner' }, info });
  assert.equal(owner.document.getElementById('acAllowBox').hidden, false);
  assert.match(owner.document.getElementById('acClient').textContent, /^assistantConsent\.editorClient .*Claude/);
  assert.equal(owner.document.getElementById('acCan').textContent, 'assistantConsent.editorCan');
  assert.equal(owner.document.getElementById('acCannot').textContent, 'assistantConsent.editorCannot');
  const learner = await consentPage({ me: { id: 'ua', role: 'learner' }, info });
  assert.equal(learner.document.getElementById('acAllowBox').hidden, true);
  assert.equal(learner.document.getElementById('acOwnerOnly').hidden, false);
  const orders = await consentPage({ me: { id: 'uo', role: 'owner' }, info: { ...info, scope: 'orders' } });
  assert.match(orders.document.getElementById('acClient').textContent, /^assistantConsent\.client /);
  assert.equal(orders.document.getElementById('acOwnerOnly').hidden, true);
});

test('every consent locale has the editor strings', () => {
  for (const lang of ['ru', 'en', 'he']) {
    const window = { I18N_LOCALES: {} };
    window.I18N_LOCALES[lang] = {};
    vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', 'locales', lang + '.js'), 'utf8'), { window });
    const c = window.I18N_LOCALES[lang].assistantConsent;
    for (const k of ['editorClient', 'editorCan', 'editorCannot', 'ownerOnly']) assert.ok(c && typeof c[k] === 'string' && c[k].length > 10, lang + '.' + k);
  }
});

// Review I1 (2026-12-11): editor rights reach public content, so only known assistant hosts may receive an editor code.
test('editor scope only for known assistant redirect hosts; orders stays open to any https client', async (t) => {
  const h = await harness(); t.after(h.close);
  const ask = async (uri, resource) => {
    const c = await h.register('Claude', [uri]);
    const qs = new URLSearchParams({ response_type: 'code', client_id: c.client_id, redirect_uri: uri, code_challenge: 'x'.repeat(43), code_challenge_method: 'S256', resource });
    return h.j('/assistant-oauth/authorize?' + qs);
  };
  const evil = await ask('https://evil.example/cb', h.EDITOR);
  assert.equal(evil.status, 400);
  assert.match(evil.body, /invalid_redirect_uri/);
  for (const ok of ['https://claude.ai/api/mcp/auth_callback', 'https://claude.com/api/mcp/auth_callback', 'https://chatgpt.com/connector_platform_oauth_redirect', 'http://localhost:6274/oauth/callback']) {
    const r = await ask(ok, h.EDITOR);
    assert.equal(r.status, 302, ok);
    assert.match(r.headers.get('location'), /^\/assistant-consent\.html/, ok);
  }
  assert.equal((await ask('https://evil.example/cb', h.RESOURCE)).status, 302);
  assert.equal((await ask('https://claude.ai.evil.example/cb', h.EDITOR)).status, 400);
  for (const uri of [
    'https://agent.meta.ai/',
    'https://agent.meta.ai/api/hatch/oauth/callback/',
    'https://agent.meta.ai/api/hatch/oauth/callback?next=https://example.com',
    'https://agent.meta.ai:443/api/hatch/oauth/callback',
    'https://user@agent.meta.ai/api/hatch/oauth/callback',
    'https://agent.meta.ai.example.com/api/hatch/oauth/callback',
  ]) {
    const rejected = await ask(uri, h.EDITOR);
    assert.equal(rejected.status, 400, uri);
    assert.match(rejected.body, /invalid_redirect_uri/, uri);
  }
});

test('exact Muse editor callback requires owner consent and a matching PKCE verifier', async (t) => {
  const h = await harness(); t.after(h.close);
  const uri = 'https://agent.meta.ai/api/hatch/oauth/callback';
  const client = await h.register('Muse', [uri]);
  const nonOwner = await h.authorize(client, { user: 'ua', scope: 'editor', resource: h.EDITOR });
  assert.equal(new URL(nonOwner.ok.body.redirect).searchParams.get('error'), 'access_denied');
  const owner = await h.authorize(client, { user: 'uo', scope: 'editor', resource: h.EDITOR });
  const redirect = new URL(owner.ok.body.redirect);
  assert.equal(redirect.origin + redirect.pathname, uri);
  assert.ok(owner.code);
  assert.equal((await h.token(client, owner.code, 'x'.repeat(43))).status, 400);
  const retry = await h.authorize(client, { user: 'uo', scope: 'editor', resource: h.EDITOR });
  const issued = await h.token(client, retry.code, retry.verifier);
  assert.equal(issued.status, 200);
  assert.equal((await h.who(issued.body.access_token, 'editor')).user_id, 'uo');
  assert.equal(await h.who(issued.body.access_token, 'orders'), null);
});

// ── Ф1.2a: the chosen assistant receives orders (spec 2026-12-16 Д1) ──
async function connectAs(h, name, uri, scope) {
  const c = await h.register(name, [uri || 'https://' + name.toLowerCase() + '.example/cb']);
  const a = await h.authorize(c, scope ? { scope } : {});
  return { client: c, token: (await h.token(c, a.code, a.verifier)).body.access_token };
}

test('receiver: without a choice the most recently seen assistant receives', async (t) => {
  const h = await harness(); t.after(h.close);
  const chat = await connectAs(h, 'ChatGPT'); h.clock.add(1000);
  const claude = await connectAs(h, 'Claude'); h.clock.add(1000);
  await h.who(claude.token); h.clock.add(1000);
  await h.who(chat.token);
  assert.equal((await h.oauth.connection('ua')).client_name, 'ChatGPT');
});

test('receiver: a choice wins and survives reconnecting', async (t) => {
  const h = await harness(); t.after(h.close);
  const chat = await connectAs(h, 'ChatGPT'); h.clock.add(1000);
  await connectAs(h, 'Claude'); h.clock.add(1000);
  assert.deepEqual(await h.oauth.setReceiver('ua', 'Claude'), { ok: true });
  await h.who(chat.token);
  assert.equal((await h.oauth.connection('ua')).client_name, 'Claude');
  h.clock.add(1000); await connectAs(h, 'Claude', 'https://claude2.example/cb');
  assert.equal((await h.oauth.connection('ua')).client_name, 'Claude');
});

test('receiver: a revoked choice falls back to the most active live one', async (t) => {
  const h = await harness(); t.after(h.close);
  await connectAs(h, 'ChatGPT'); h.clock.add(1000);
  await connectAs(h, 'Claude');
  await h.oauth.setReceiver('ua', 'Claude');
  await h.oauth.revokeForUser('ua', 'Claude');
  assert.equal((await h.oauth.connection('ua')).client_name, 'ChatGPT');
});

test('receiver: an unknown name is refused', async (t) => {
  const h = await harness(); t.after(h.close);
  await connectAs(h, 'ChatGPT');
  assert.deepEqual(await h.oauth.setReceiver('ua', 'Gemini'), { ok: false, error: 'UNKNOWN_ASSISTANT' });
  const n = await new Promise((res, rej) => h.db.get('SELECT COUNT(*) n FROM assistant_receiver', (e, r) => e ? rej(e) : res(r.n)));
  assert.equal(n, 0);
});

test('connections: one entry per assistant name, the receiver first, editor scope excluded', async (t) => {
  const h = await harness(); t.after(h.close);
  await connectAs(h, 'ChatGPT'); h.clock.add(1000);
  await connectAs(h, 'ChatGPT', 'https://chatgpt2.example/cb'); h.clock.add(1000);
  await connectAs(h, 'Claude'); h.clock.add(1000);
  await h.oauth.setReceiver('ua', 'ChatGPT');
  const list = await h.oauth.connections('ua');
  assert.deepEqual(list.map(c => [c.client_name, c.receiver]), [['ChatGPT', true], ['Claude', false]]);
});

test('rename touches only the receiver\'s connections', async (t) => {
  const h = await harness(); t.after(h.close);
  await connectAs(h, 'ChatGPT'); h.clock.add(1000);
  await connectAs(h, 'Claude');
  await h.oauth.setReceiver('ua', 'ChatGPT');
  await h.oauth.rename('ua', 'dot');
  const list = await h.oauth.connections('ua');
  assert.deepEqual(list.map(c => [c.client_name, c.assistant_name]), [['ChatGPT', 'dot'], ['Claude', 'Claude']]);
});

test('revokeForUser with a name leaves the other assistant connected', async (t) => {
  const h = await harness(); t.after(h.close);
  const chat = await connectAs(h, 'ChatGPT'); h.clock.add(1000);
  const claude = await connectAs(h, 'Claude');
  await h.oauth.revokeForUser('ua', 'ChatGPT');
  assert.equal(await h.who(chat.token), null);
  assert.equal((await h.who(claude.token)).client_name, 'Claude');
  await h.oauth.revokeForUser('ua');
  assert.equal(await h.who(claude.token), null);
});

test('consent distinguishes the reviewer by account ID, never by display name', async () => {
  const info = { ok: true, client_name: 'ChatGPT', redirect_host: 'chatgpt.com' };
  for (const [id, role, label] of [['u_demo_review','learner','reviewAccount'], ['ordinary','learner','personalAccount'], ['account-owner','owner','ownerAccount']]) {
    const { document } = await consentPage({ me: { id, role, displayName: '<em>Review</em>' }, info });
    const profile = document.getElementById('acAccount');
    assert.ok(profile.textContent.startsWith('assistantConsent.' + label));
    assert.equal(profile.querySelector('em'), null);
    assert.equal(profile.textContent.includes(id), false);
    assert.equal(!!profile.querySelector('bdi'), id !== 'u_demo_review');
  }
});

test('study access chosen on the connection screen reaches the new connection only', async (t) => {
  const h = await harness(); t.after(h.close);
  for (const f of ['143_assistant_study_access', '144_learning_plans', '145_learning_plan_continuity', '147_word_review']) await exec(h.db, mig(f + '.sql'));
  let cloud = null;
  const study = require('../assistant/studyProfile').createStudyProfile({ db: h.db, currentGrant: async () => cloud });
  h.study.grant = study.grantNew;
  const client = await h.register();
  const approve = async body => {
    const qs = new URLSearchParams({ response_type: 'code', client_id: client.client_id, redirect_uri: REDIRECT, state: 's', code_challenge: b64u(crypto.createHash('sha256').update('v').digest()), code_challenge_method: 'S256', resource: h.RESOURCE, scope: 'orders' });
    const a = await h.j('/assistant-oauth/authorize?' + qs);
    const id = new URL(a.headers.get('location'), h.base).searchParams.get('i');
    assert.equal((await h.j('/assistant-oauth/request/' + id)).body.known, true);
    assert.equal((await h.post('/assistant-oauth/request/' + id + '/approve', body, { 'x-test-user': 'ua', 'X-LP-CSRF': 'csrf-ua' })).status, 200);
    return (await study.settings('ua')).connections;
  };
  const everything = { plan: true, review: true, catalog: true, selection: true, words: true, progress: true };
  let rows = await approve({});
  assert.equal(rows.length, 1); assert.equal(rows[0].allowed, null, 'a screen without the choice gives nothing');
  rows = await approve({ study: everything });
  assert.deepEqual(rows.map(r => r.allowed), [{ catalog: false, selection: false, words: true, progress: true, plan: true, review: true }], 'no catalog without cloud storage');
  assert.equal(rows[0].expires, null, 'no end date');
  cloud = 'receipt';
  rows = await approve({ study: everything });
  assert.deepEqual(rows[0].allowed, everything);
  rows = await approve({ study: { plan: 'yes', words: true } });
  assert.deepEqual(rows[0].allowed, { catalog: false, selection: false, words: true, progress: false, plan: false, review: false });
});

test('the connection screen preselects study data for a known assistant only and sends the choice', async () => {
  const info = { ok: true, client_name: 'ChatGPT', redirect_host: 'chatgpt.com', scope: 'orders' };
  const sent = async (known, decision) => {
    const { document, calls, ctx } = await consentPage({ me: { id: 'ua', role: 'learner' }, info: { ...info, known }, study: true });
    const names = [...document.querySelectorAll('#acStudy .study-seen li')].length;
    await ctx.window.AssistantConsent.decide(decision);
    return { names, body: calls.find(c => c[0] === 'POST')[2] };
  };
  const yes = await sent(true, 'approve');
  assert.equal(yes.names, 6);
  assert.equal(Object.values(yes.body.study).every(Boolean), true);
  const unknown = await sent(false, 'approve');
  assert.equal(unknown.names, 0);
  assert.equal(Object.values(unknown.body.study).some(Boolean), false);
  assert.equal((await sent(true, 'deny')).body.study, undefined);
});
