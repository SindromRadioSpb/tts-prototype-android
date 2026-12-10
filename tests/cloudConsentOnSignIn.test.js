'use strict';
// Plan 2026-12-10 assistant connector, Task 0 (owner): the cloud copy turns on at Google sign-in, so
// an assistant's material has somewhere honest to land. A person who once turned it off keeps it off.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { createCloudConsentOnSignIn } = require('../auth/cloudConsentOnSignIn');
const VERSION = require('../public/js/cloud-sync.js').CLOUD_TEXTS_CONSENT_VERSION;

function store(history = []) {
  const rows = history.slice();
  return {
    rows,
    listConsents: async () => { const current = {}; for (const r of rows) current[r.consent_key] = { granted: !!r.granted, version: r.consent_version }; return { current, history: rows }; },
    recordConsent: async (userId, key, granted, version) => { rows.push({ user_id: userId, consent_key: key, granted: granted ? 1 : 0, consent_version: version }); return 'c'; },
  };
}

test('first Google sign-in grants cloud_texts at the current map version', async () => {
  const s = store();
  const c = createCloudConsentOnSignIn(s);
  assert.equal(await c.ensure('u1'), 'granted');
  assert.deepEqual(s.rows, [{ user_id: 'u1', consent_key: 'cloud_texts', granted: 1, consent_version: VERSION }]);
});

test('a person who once refused keeps it off', async () => {
  const s = store([{ consent_key: 'cloud_texts', granted: 1, consent_version: 'v1' }, { consent_key: 'cloud_texts', granted: 0, consent_version: VERSION }]);
  assert.equal(await createCloudConsentOnSignIn(s).ensure('u1'), 'refused-before');
  assert.equal(s.rows.length, 2);
});

test('an existing grant is not rewritten, an old-version grant is not silently upgraded', async () => {
  const cur = store([{ consent_key: 'cloud_texts', granted: 1, consent_version: VERSION }]);
  assert.equal(await createCloudConsentOnSignIn(cur).ensure('u1'), 'kept');
  const old = store([{ consent_key: 'cloud_texts', granted: 1, consent_version: 'v1' }]);
  assert.equal(await createCloudConsentOnSignIn(old).ensure('u1'), 'kept');
  assert.equal(cur.rows.length + old.rows.length, 2);
});

test('other consents do not count as a cloud decision', async () => {
  const s = store([{ consent_key: 'telegram_link', granted: 1, consent_version: 'v1' }]);
  assert.equal(await createCloudConsentOnSignIn(s).ensure('u1'), 'granted');
});

test('sign-in routes call it on login and on link, and the server passes it in', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'auth', 'googleSignInRoutes.js'), 'utf8');
  assert.equal((src.match(/cloudConsent\.ensure\(/g) || []).length, 2);
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srv, /cloudConsent:\s*require\("\.\/auth\/cloudConsentOnSignIn"\)\.createCloudConsentOnSignIn\(/);
});

test('privacy page says the cloud copy turns on at Google sign-in and how to turn it off', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'privacy.html'), 'utf8');
  assert.match(html, /При входе через Google облачная копия[^<]*включается сразу/);
  assert.match(html, /When you sign in with Google, the cloud copy[^<]*turns on/);
});
