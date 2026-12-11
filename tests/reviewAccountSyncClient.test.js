'use strict';
// Signing in to the review account on a browser: the server refuses uploads (REVIEW_ACCOUNT_READ_ONLY). The browser
// takes that as "stays on this device", not as a sync failure, and keeps its up-cursor, so the browser's own
// account later still receives every row.
const test = require('node:test');
const assert = require('node:assert/strict');

function load(fetchImpl) {
  delete require.cache[require.resolve('../public/js/cloud-sync')];
  global.fetch = fetchImpl;
  return require('../public/js/cloud-sync');
}
const refuse = async () => ({ status: 403, json: async () => ({ ok: false, error: 'REVIEW_ACCOUNT_READ_ONLY' }) });

test('word memory refused by the review account: ok, read-only, cursor untouched', async (t) => {
  t.after(() => { delete global.fetch; });
  const Cloud = load(refuse);
  const state = new Map([[Cloud.KEYS.UP_CURSOR, '7']]);
  const ldb = {
    getSyncState: async k => state.get(k) || null,
    setSyncState: async (k, v) => { state.set(k, v); },
    listReviewLogAfterRowid: async (cur) => cur < 9 ? [{ id: 'r8', rid: 8, item_key: 'w:1', meta: '{}' }] : [],
  };
  const out = await Cloud.syncUp(ldb);
  assert.equal(out.ok, true);
  assert.equal(out.readOnly, true);
  assert.equal(state.get(Cloud.KEYS.UP_CURSOR), '7');
  assert.equal(state.get(Cloud.KEYS.CUTOVER_OK) || null, null);
});

test('any other refusal is still a failure', async (t) => {
  t.after(() => { delete global.fetch; });
  const Cloud = load(async () => ({ status: 403, json: async () => ({ ok: false, error: 'CONSENT_REQUIRED' }) }));
  const state = new Map();
  const ldb = {
    getSyncState: async k => state.get(k) || null, setSyncState: async (k, v) => { state.set(k, v); },
    listReviewLogAfterRowid: async (cur) => cur < 1 ? [{ id: 'r1', rid: 1, item_key: 'w:1', meta: '{}' }] : [],
  };
  const out = await Cloud.syncUp(ldb);
  assert.equal(out.ok, false);
  assert.equal(out.error, 'CONSENT_REQUIRED');
});
