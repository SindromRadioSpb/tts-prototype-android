'use strict';
// 2026-12-11 chat orders: the link the assistant gives (/library.html?open=assistant:…) opens the material even before
// it reached this device — the Room syncs first; signed out, it invites to sign in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8').replace(/\r\n/g, '\n');
const fnAt = src.indexOf('function roomAssistantLinkPlan(');
const plan = (() => { assert.ok(fnAt >= 0, 'roomAssistantLinkPlan is defined');
  const end = src.indexOf('\n}\n', fnAt) + 2; const ctx = {}; vm.runInNewContext(src.slice(fnAt, end) + '\nthis.f = roomAssistantLinkPlan;', ctx); return ctx.f; })();

test('the plan of an opened link', () => {
  assert.equal(plan('assistant:ao_1', { local: true, signedIn: false }), 'open');
  assert.equal(plan('assistant:ao_1', { local: false, signedIn: true }), 'sync');
  assert.equal(plan('assistant:ao_1', { local: false, signedIn: false }), 'signin');
  assert.equal(plan('news:abc', { local: false, signedIn: true }), 'none', 'other links behave as before');
  assert.equal(plan('', { local: false, signedIn: true }), 'none');
});

test('the boot path syncs, looks again, and speaks through the locale', () => {
  const at = src.indexOf('async function roomAssistantLinkOpen(');
  assert.ok(at >= 0);
  const body = src.slice(at, at + 2500);
  assert.doesNotMatch(body, /roomCloudMaybeResync\(true\)/);
  assert.match(body, /fetchAssistantMaterial\(key, session\)/);
  assert.match(body, /SELECT id, title FROM texts WHERE text_key = \? LIMIT 1/);
  for (const k of ['loading', 'signIn', 'signInAction', 'missing', 'retry']) assert.match(body, new RegExp("room\\.assistantLink\\." + k));
  assert.match(src, /roomAssistantLinkOpen\(initialQuery\.get\('open'\)\)/);
});

test('the locales carry the link texts', () => {
  for (const l of ['ru', 'en', 'he']) {
    const s = fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', 'locales', l + '.js'), 'utf8');
    assert.match(s, /"assistantLink":\{[^\n]*"loading":/, l);
  }
});


test('cold Room does not wait for a stalled full sync or another artifact', async () => {
  const CloudSync = require('../public/js/cloud-sync.js');
  const key = 'assistant:ao_' + 'a'.repeat(24);
  const target = { text_key: key, rows: [{ hebrew_plain: 'שלום' }] };
  const calls = [];
  const session = { user: { id: 'fixture' }, consents: {
    cloud_texts: { granted: true, version: CloudSync.CLOUD_TEXTS_CONSENT_VERSION },
  } };
  const fullSync = () => new Promise(() => {});
  global.fetch = async (url, options) => {
    calls.push([url, options]);
    if (url !== '/api/learner/artifacts/get?key=' + encodeURIComponent(key) + '&catalog=1') {
      return { status: 500, json: async () => ({ ok: false }) };
    }
    return { status: 200, json: async () => ({ ok: true, artifact_key: key, payload: { texts: [target] } }) };
  };
  let local = null;
  const context = vm.createContext({ URLSearchParams, location: { search: '?open=' + encodeURIComponent(key) },
    window: { CloudSync: { ...CloudSync, me: async () => session } },
    roomCloudMaybeResync: fullSync, roomCloudAccountBinding: () => ({ ok: true }),
    roomToast() {}, tt: k => k,
    localDb: {
      async importBundle(payload, opts) {
        assert.equal(opts.mode, 'skip'); assert.equal(payload.texts[0], target);
        local = { id: 'installed', title: 'Fixture' }; return { imported: 1 };
      },
      async dbQuery(_sql, [found]) { assert.equal(found, key); return local ? [local] : []; },
    },
  });
  vm.runInContext(src.slice(fnAt, src.indexOf('function roomToast(msg', fnAt)), context);
  try {
    assert.equal((await context.roomAssistantLinkOpen(key)).id, 'installed');
    assert.equal(calls.length, 1); assert.equal(calls[0][1].method, 'GET');
    assert.equal(calls[0][1].credentials, 'same-origin'); assert.equal(calls[0][1].cache, 'no-store');
    assert.equal((await CloudSync.fetchAssistantMaterial(key, { ...session, consents: {} })).error, 'ARTIFACT_CONSENT_REQUIRED');
    assert.equal(calls.length, 1);
  } finally { delete global.fetch; }
});
