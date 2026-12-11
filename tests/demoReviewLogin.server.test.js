'use strict';
// Sign-in for the ChatGPT plugin reviewer (spec 2026-12-11-openai-catalog-prep §1, §3): login + password from the
// environment only, a fixed learner account, the domain challenge served from the environment.
const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { mountDemoReviewLogin, mountAppsChallenge, DEMO_USER_ID, demoEnabled } = require('../auth/demoReviewLogin');

const GOOD = { DEMO_REVIEW_LOGIN: 'reviewer', DEMO_REVIEW_PASSWORD: 'correct-horse-battery' };

async function harness({ env = GOOD, seed = async () => 'seeded', failMax = 20 } = {}) {
  const calls = { create: [], ensure: [], consent: [], seed: [], audit: [] };
  const app = express();
  app.use(express.json());
  mountDemoReviewLogin(app, {
    env,
    failMax,
    ensureUser: async (id) => { calls.ensure.push(id); },
    sessions: { create: async (userId, o) => { calls.create.push([userId, o.deviceLabel]); return { cookieValue: 'c.secret', sessionId: 's1' }; } },
    sessionTtlSec: 3600,
    setSessionCookie: (req, res, value) => res.append('Set-Cookie', 'lp_session=' + value + '; Path=/; HttpOnly'),
    cloudConsent: { ensure: async (id) => { calls.consent.push(id); return 'on'; } },
    seed: async (id) => { calls.seed.push(id); return seed(id); },
    audit: (...a) => calls.audit.push(a[0]),
  });
  mountAppsChallenge(app, { env });
  const server = await new Promise(r => { const s = app.listen(0, () => r(s)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const login = (body) => fetch(base + '/api/auth/demo-login', { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) })
    .then(async r => ({ status: r.status, body: await r.json(), setCookie: r.headers.get('set-cookie') || '' }));
  return { base, calls, login, close: () => new Promise(r => server.close(r)) };
}

test('demoEnabled needs both values and a password of 16+ characters', () => {
  assert.equal(demoEnabled(GOOD), true);
  assert.equal(demoEnabled({}), false);
  assert.equal(demoEnabled({ DEMO_REVIEW_LOGIN: 'r', DEMO_REVIEW_PASSWORD: 'short' }), false);
  assert.equal(demoEnabled({ DEMO_REVIEW_PASSWORD: 'correct-horse-battery' }), false);
});

test('disabled when the environment has no credentials: 404, even with an empty password', async (t) => {
  const h = await harness({ env: {} }); t.after(h.close);
  const r = await h.login({ login: '', password: '' });
  assert.equal(r.status, 404);
  assert.equal(r.body.error, 'DEMO_DISABLED');
  assert.equal(h.calls.create.length, 0);
});

test('wrong password → 401, no session', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await h.login({ login: 'reviewer', password: 'nope' });
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'BAD_CREDENTIALS');
  assert.equal(h.calls.create.length, 0);
  assert.equal(r.setCookie, '');
});

test('right login → session for the fixed learner, cloud consent, sample seeded, safe return', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await h.login({ login: 'reviewer', password: 'correct-horse-battery', return: '/assistant-consent.html?i=abc' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
  assert.equal(r.body.return, '/assistant-consent.html?i=abc');
  assert.match(r.setCookie, /lp_session=c\.secret/);
  assert.deepEqual(h.calls.ensure, [DEMO_USER_ID]);
  assert.deepEqual(h.calls.create, [[DEMO_USER_ID, 'Review']]);
  assert.deepEqual(h.calls.consent, [DEMO_USER_ID]);
  assert.deepEqual(h.calls.seed, [DEMO_USER_ID]);
});

test('an off-site return falls back to the Room cloud dialog', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await h.login({ login: 'reviewer', password: 'correct-horse-battery', return: '//evil.example/x' });
  assert.equal(r.body.return, '/library.html#cloud');
});

test('a failing seed does not block the sign-in', async (t) => {
  const h = await harness({ seed: async () => { throw new Error('boom'); } }); t.after(h.close);
  const r = await h.login({ login: 'reviewer', password: 'correct-horse-battery' });
  assert.equal(r.status, 200);
  assert.equal(r.body.ok, true);
});

test('after the failure budget even the right password is refused with 429', async (t) => {
  const h = await harness({ failMax: 3 }); t.after(h.close);
  for (let i = 0; i < 3; i++) assert.equal((await h.login({ login: 'reviewer', password: 'x' })).status, 401);
  const r = await h.login({ login: 'reviewer', password: 'correct-horse-battery' });
  assert.equal(r.status, 429);
  assert.equal(r.body.error, 'TOO_MANY_AUTH_FAILURES');
  assert.equal(h.calls.create.length, 0);
});

test('a cross-origin post is refused', async (t) => {
  const h = await harness(); t.after(h.close);
  const r = await fetch(h.base + '/api/auth/demo-login', { method: 'POST', headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
    body: JSON.stringify({ login: 'reviewer', password: 'correct-horse-battery' }) });
  assert.equal(r.status, 403);
});

test('challenge: 404 when unset, the exact token as plain text when set', async (t) => {
  const off = await harness({ env: {} }); t.after(off.close);
  assert.equal((await fetch(off.base + '/.well-known/openai-apps-challenge')).status, 404);
  const on = await harness({ env: { OPENAI_APPS_CHALLENGE: '  tok_123abc\n' } }); t.after(on.close);
  const r = await fetch(on.base + '/.well-known/openai-apps-challenge');
  assert.equal(r.status, 200);
  assert.match(r.headers.get('content-type'), /^text\/plain/);
  assert.equal(await r.text(), 'tok_123abc');
  assert.match(r.headers.get('cache-control'), /no-store/);
});
