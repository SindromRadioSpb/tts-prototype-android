'use strict';
// Accounts for everyone (plan 2026-12-10, Task 1): requireUser is deny-by-default. A route reaches
// learners and reading-group members only when it passes the 'account' policy explicitly; every
// such route is listed here on purpose, so opening a new one to learners is a reviewed change.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { makeRequireUser, ROLE_POLICIES } = require('../auth/rolePolicy');

const fakeRes = () => { const r = { code: 200, body: null }; r.status = c => { r.code = c; return r; }; r.json = b => { r.body = b; return r; }; return r; };
const gate = role => makeRequireUser({ validateSession: async () => role ? { user: { id: 'u1', role }, session: { csrf: 'c' } } : null, getSessionCookie: () => 'x' });

// Final review I-1: the default admits exactly the roles that existed before accounts opened
// (owner, reading-group member), so members keep every feature; only the new learner is refused.
test('requireUser defaults to the pre-existing roles', async () => {
  const res = fakeRes();
  assert.equal(await gate('learner')({}, res), null);
  assert.equal(res.code, 403);
  assert.deepEqual(res.body, { ok: false, error: 'ROLE_FORBIDDEN' });
  assert.ok(await gate('owner')({}, fakeRes()));
  assert.ok(await gate('member')({}, fakeRes()));
  assert.deepEqual(ROLE_POLICIES.trusted, ['owner', 'member']);
});

test('no session is 401 whatever the policy', async () => {
  const res = fakeRes();
  assert.equal(await gate(null)({}, res, 'account'), null);
  assert.equal(res.code, 401);
  assert.equal(res.body.error, 'UNAUTHENTICATED');
});

test('account admits learner and member', async () => {
  for (const role of ['owner', 'learner', 'member']) assert.ok(await gate(role)({}, fakeRes(), 'account'), role);
  assert.deepEqual(ROLE_POLICIES.account, ['owner', 'learner', 'member']);
});

test('unknown policy is a programming error', async () => {
  await assert.rejects(() => gate('owner')({}, fakeRes(), 'everyone'), /UNKNOWN_ROLE_POLICY/);
});

// Route → policy of the first requireUser call inside its handler.
function routePolicies() {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const re = /app\.(get|post|put|delete|patch)\(\s*["'](\/api\/[^"']+)["']/g;
  const hits = [];
  let m;
  while ((m = re.exec(src))) hits.push({ verb: m[1], path: m[2], at: m.index });
  const out = [];
  hits.forEach((h, i) => {
    const body = src.slice(h.at, i + 1 < hits.length ? hits[i + 1].at : src.length);
    const call = body.match(/requireUser\(\s*req\s*,\s*res\s*(?:,\s*["']([a-z]+)["'])?\s*\)/);
    if (call) out.push({ key: h.verb.toUpperCase() + ' ' + h.path, policy: call[1] || 'trusted' });
  });
  return out;
}

const ACCOUNT_ROUTES = [
  'GET /api/auth/me', 'POST /api/auth/logout', 'GET /api/auth/sessions', 'POST /api/auth/sessions/revoke', 'POST /api/auth/consent',
  'GET /api/account/export', 'POST /api/account/delete',
  'POST /api/learner/ingest', 'GET /api/learner/projections', 'POST /api/learner/projections/rebuild', 'GET /api/learner/oracle',
  'GET /api/learner/due', 'GET /api/learner/known', 'GET /api/learner/weak', 'GET /api/learner/context',
  'POST /api/learner/keying/resolve', 'GET /api/learner/keying/status',
  'GET /api/learner/artifacts', 'GET /api/learner/artifacts/get', 'POST /api/learner/artifacts/delete',
  'GET /api/learner/course-progress/:courseId', 'PUT /api/learner/course-progress/:courseId',
  'GET /api/learner/log', 'GET /api/learner/counts',
  'GET /api/push/vapid-key', 'POST /api/push/subscribe', 'POST /api/push/unsubscribe', 'GET /api/push/status',
  'GET /api/group-corpora', 'GET /api/group-corpora/:corpusId/works', 'GET /api/group-corpora/:corpusId/learning-index',
  'GET /api/group-corpora/:corpusId/works/:workId', 'GET /api/group-corpora/:corpusId/audio/:assetKey/timing',
  'GET /api/group-corpora/:corpusId/audio/:assetKey',
];

test('every account route is deliberate', () => {
  const account = routePolicies().filter(r => r.policy === 'account').map(r => r.key).sort();
  assert.deepEqual(account, [...ACCOUNT_ROUTES].sort());
});

test('learner is refused owner routes', () => {
  const byKey = new Map(routePolicies().map(r => [r.key, r.policy]));
  for (const k of ['POST /api/agent/plan', 'POST /api/agent/explain', 'POST /api/niqqud/on-demand', 'GET /api/agent-access/connections',
    'POST /api/push/test', 'POST /api/agent/telegram/pair', 'POST /api/media-acquisition/capability']) {
    assert.equal(byKey.get(k), 'trusted', k);
  }
});

test('artifact upload (path held in a constant) admits accounts', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const mw = src.slice(src.indexOf('const _mwArtifactsUser'), src.indexOf('app.post(LEARNER_ARTIFACTS_PUT_PATH'));
  assert.match(mw, /requireUser\(req, res, "account"\)/);
});

test('member keeps group routes', () => {
  const group = routePolicies().filter(r => r.key.includes('/api/group-corpora'));
  assert.ok(group.length >= 6);
  for (const r of group) assert.equal(r.policy, 'account', r.key);
});
