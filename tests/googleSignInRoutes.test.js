'use strict';
// Accounts for everyone (plan 2026-12-10, Task 4): sign in with Google by full-page redirect
// (id_token in the URL fragment), finished by a same-origin POST. No popup, no client secret.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { mountGoogleSignIn } = require('../auth/googleSignInRoutes');

const CLIENT = 'cid.apps.googleusercontent.com';

async function harness({ session = null, limit = 1000, subjects = {}, demo = false } = {}) {
  const calls = { create: [], revoke: [], link: [], audit: [] };
  let sessions = [];
  const app = express();
  app.use(express.json());
  mountGoogleSignIn(app, {
    clientId: CLIENT,
    demoEnabled: () => demo,
    redirectUri: () => 'http://127.0.0.1/api/auth/google/callback',
    verifier: { verify: async (tok, { nonce }) => {
      const [sub, n] = String(tok).split(':');
      if (n !== nonce) throw Object.assign(new Error('x'), { code: 'GOOGLE_TOKEN_NONCE' });
      return { sub };
    } },
    identities: {
      findOrCreateBySubject: async ({ subject }) => ({ user: { id: 'u_' + subject, role: subject === 'own' ? 'owner' : 'learner' }, created: subject === 'new' }),
      linkSubject: async (a) => { calls.link.push(a); return { ok: true }; },
      subjectForUser: async (userId) => subjects[userId] || null,
    },
    sessions: {
      create: async (userId) => { const s = { id: 's' + calls.create.length, user_id: userId, created_at: new Date(Date.UTC(2026, 0, 1, 0, calls.create.length)).toISOString(), expires_at: '2999-01-01T00:00:00Z', revoked_at: null };
        calls.create.push(userId); sessions.push(s); return { cookieValue: s.id + '.secret', sessionId: s.id }; },
      list: async (userId) => sessions.filter(s => s.user_id === userId).slice().reverse(),
      revoke: async (userId, id) => { calls.revoke.push(id); const s = sessions.find(x => x.id === id); if (s) s.revoked_at = 'now'; return true; },
    },
    sessionTtlSec: 3600,
    setSessionCookie: (req, res, value) => res.append('Set-Cookie', 'lp_session=' + value + '; Path=/; HttpOnly; SameSite=Lax'),
    readSession: async () => session,
    audit: (...a) => calls.audit.push(a),
    limiter: (() => { let n = 0; return (req, res, next) => (++n > limit ? res.status(429).json({ ok: false, error: 'RATE_LIMITED' }) : next()); })(),
  });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const start = async (qs) => {
    const r = await fetch(base + '/api/auth/google/start?' + qs, { redirect: 'manual' });
    const cookie = (r.headers.get('set-cookie') || '').split(';')[0];
    return { r, cookie, loc: new URL(r.headers.get('location')) };
  };
  const finish = (cookie, body) => fetch(base + '/api/auth/google/finish', { method: 'POST', headers: { 'content-type': 'application/json', cookie, origin: base }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json(), setCookie: r.headers.get('set-cookie') || '' }));
  return { base, calls, start, finish, close: () => new Promise(r => server.close(r)) };
}

test('start redirects to google with fragment id_token flow', async (t) => {
  const h = await harness(); t.after(h.close);
  const { r, loc, cookie } = await h.start('return=%2Flibrary.html%23cloud&mode=login');
  assert.equal(r.status, 302);
  assert.equal(loc.origin + loc.pathname, 'https://accounts.google.com/o/oauth2/v2/auth');
  const p = loc.searchParams;
  assert.equal(p.get('client_id'), CLIENT);
  assert.equal(p.get('redirect_uri'), 'http://127.0.0.1/api/auth/google/callback');
  assert.equal(p.get('response_type'), 'id_token');
  assert.equal(p.get('response_mode'), 'fragment');
  assert.equal(p.get('scope'), 'openid');
  assert.equal(p.get('prompt'), 'select_account');
  assert.ok(p.get('state').length >= 32 && p.get('nonce').length >= 32);
  assert.match(r.headers.get('set-cookie'), /^lp_g_state=[^;]+;.*HttpOnly.*SameSite=Lax/);
  assert.ok(cookie.startsWith('lp_g_state='));
});

test('return path is same-origin only', async (t) => {
  const h = await harness(); t.after(h.close);
  for (const bad of ['//evil.example', 'https://evil.example/', '/\\evil', 'javascript:x', '']) {
    const { loc, cookie } = await h.start('return=' + encodeURIComponent(bad));
    const out = await h.finish(cookie, { id_token: 'new:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') });
    assert.equal(out.body.return, '/library.html#cloud', bad);
  }
  const { loc, cookie } = await h.start('return=' + encodeURIComponent('/index.html#studio'));
  const out = await h.finish(cookie, { id_token: 'new:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') });
  assert.equal(out.body.return, '/index.html#studio');
});

test('finish logs in and sets session', async (t) => {
  const h = await harness(); t.after(h.close);
  const { loc, cookie } = await h.start('return=%2Flibrary.html%23cloud');
  const out = await h.finish(cookie, { id_token: 'new:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') });
  assert.equal(out.status, 200);
  assert.equal(out.body.ok, true);
  assert.equal(out.body.created, true);
  assert.match(out.setCookie, /lp_session=s0\.secret/);
  assert.match(out.setCookie, /lp_g_state=;/, 'state cookie is cleared');
});

test('state is single-use', async (t) => {
  const h = await harness(); t.after(h.close);
  const { loc, cookie } = await h.start('mode=login');
  const body = { id_token: 'new:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') };
  assert.equal((await h.finish(cookie, body)).status, 200);
  const again = await h.finish(cookie, body);
  assert.equal(again.status, 400);
  assert.equal(again.body.error, 'GOOGLE_STATE_MISMATCH');
  assert.equal(h.calls.create.length, 1);
});

test('wrong state or no cookie is refused', async (t) => {
  const h = await harness(); t.after(h.close);
  const { loc, cookie } = await h.start('mode=login');
  assert.equal((await h.finish(cookie, { id_token: 'new:' + loc.searchParams.get('nonce'), state: 'x'.repeat(43) })).body.error, 'GOOGLE_STATE_MISMATCH');
  assert.equal((await h.finish('', { id_token: 'new:n', state: 's' })).body.error, 'GOOGLE_STATE_MISMATCH');
});

test('token error is reported with its code', async (t) => {
  const h = await harness(); t.after(h.close);
  const { loc, cookie } = await h.start('mode=login');
  const out = await h.finish(cookie, { id_token: 'new:wrongnonce', state: loc.searchParams.get('state') });
  assert.equal(out.status, 401);
  assert.equal(out.body.error, 'GOOGLE_TOKEN_NONCE');
});

test('link requires a session', async (t) => {
  const h = await harness(); t.after(h.close);
  const { loc, cookie } = await h.start('mode=link');
  const out = await h.finish(cookie, { id_token: 'g1:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') });
  assert.equal(out.status, 401);
  assert.equal(out.body.error, 'GOOGLE_LINK_NEEDS_SESSION');
});

test('link with the owner session binds google and keeps the owner', async (t) => {
  const h = await harness({ session: { user: { id: 'u_owner', role: 'owner' }, session: { id: 'sx' } } }); t.after(h.close);
  const { loc, cookie } = await h.start('mode=link');
  const out = await h.finish(cookie, { id_token: 'g1:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') });
  assert.equal(out.status, 200);
  assert.equal(out.body.linked, true);
  assert.deepEqual(h.calls.link, [{ userId: 'u_owner', provider: 'google', subject: 'g1' }]);
  assert.equal(h.calls.create.length, 0, 'linking does not open a new session');
});

test('learner sessions capped at 10', async (t) => {
  const h = await harness(); t.after(h.close);
  for (let i = 0; i < 11; i++) {
    const { loc, cookie } = await h.start('mode=login');
    await h.finish(cookie, { id_token: 'same:' + loc.searchParams.get('nonce'), state: loc.searchParams.get('state') });
  }
  assert.deepEqual(h.calls.revoke, ['s0']);
});

test('finish is rate limited', async (t) => {
  const h = await harness({ limit: 2 }); t.after(h.close);
  await h.start('mode=login');
  await h.start('mode=login');
  const r = await fetch(h.base + '/api/auth/google/start?mode=login', { redirect: 'manual' });
  assert.equal(r.status, 429);
});

test('providers reports google', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await fetch(h.base + '/api/auth/providers').then(x => x.json());
  assert.deepEqual(r, { ok: true, google: { enabled: true, linked: false }, demo: { enabled: false } });
});

test('providers reports the review sign-in when the environment enables it', async (t) => {
  const h = await harness({ demo: true }); t.after(h.close);
  const r = await fetch(h.base + '/api/auth/providers').then(x => x.json());
  assert.deepEqual(r.demo, { enabled: true });
});

test('providers tells a signed-in user whether google is linked', async (t) => {
  const h = await harness({ session: { user: { id: 'u_owner', role: 'owner' } }, subjects: { u_owner: 'g1' } }); t.after(h.close);
  const r = await fetch(h.base + '/api/auth/providers').then(x => x.json());
  assert.deepEqual(r.google, { enabled: true, linked: true });
});
