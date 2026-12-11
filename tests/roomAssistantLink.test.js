'use strict';
// 2026-12-11 chat orders: the link the assistant gives (/library.html?open=assistant:…) opens the material even before
// it reached this device — the Room syncs first; signed out, it invites to sign in.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const src = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8');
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
  assert.match(body, /roomCloudMaybeResync\(true\)/);
  assert.match(body, /SELECT id, title FROM texts WHERE text_key = \? LIMIT 1/);
  for (const k of ['loading', 'signIn', 'signInAction', 'missing', 'retry']) assert.match(body, new RegExp("room\\.assistantLink\\." + k));
  assert.match(src, /roomAssistantLinkOpen\(initialQuery\.get\('open'\)\)/);
});

test('the locales carry the link texts', () => {
  for (const l of ['ru', 'en', 'he']) {
    const s = fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', 'locales', l + '.js'), 'utf8');
    assert.match(s, /"assistantLink":\{"loading":/, l);
  }
});
