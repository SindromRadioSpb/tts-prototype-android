'use strict';
// Accounts for everyone (plan 2026-12-10, Task 6): the ☁ dialog of the Reading Room leads with
// "Sign in with Google"; the owner's secret moves into a folded block; the owner can link Google.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

test('cloud dialog leads with google and folds the owner secret', () => {
  const html = read('public/library.html');
  const box = html.slice(html.indexOf('id="roomCloudLoginBox"'), html.indexOf('id="roomCloudPanel"'));
  const g = box.indexOf('id="roomCloudGoogle"'), owner = box.indexOf('<details id="roomCloudOwnerLogin"');
  assert.ok(g > 0 && owner > g, 'google button first, owner block after it');
  assert.match(box, /id="roomCloudGoogle"[^>]*href="\/api\/auth\/google\/start\?return=%2Flibrary\.html%23cloud&amp;mode=login"/);
  const ownerBlock = box.slice(owner);
  assert.ok(ownerBlock.includes('id="roomCloudSecret"') && ownerBlock.includes('id="roomCloudLoginBtn"'));
  assert.doesNotMatch(box.slice(owner, box.indexOf('>', owner)), /\bopen\b/, 'owner block folded by default');
});

test('owner can link google from the panel', () => {
  const html = read('public/library.html');
  const panel = html.slice(html.indexOf('id="roomCloudPanel"'));
  assert.match(panel, /id="roomCloudGoogleLink"[^>]*href="\/api\/auth\/google\/start\?return=%2Flibrary\.html%23cloud&amp;mode=link"[^>]*hidden/);
  assert.match(panel, /id="roomCloudGoogleLinked"[^>]*hidden/);
});

test('room ui handles the return from google', () => {
  const js = read('public/js/library-ui.js');
  assert.match(js, /function roomCloudSigninReturn\(/);
  const fn = js.slice(js.indexOf('function roomCloudSigninReturn('), js.indexOf('function roomCloudSigninReturn(') + 2500);
  assert.match(fn, /signin_error/);
  assert.match(fn, /_cloudRunSync\(false\)/);
  assert.match(fn, /history\.replaceState/);
  assert.match(fn, /room\.cloud\.googleErrState/);
  assert.match(fn, /room\.cloud\.googleErrGeneric/);
  assert.match(js, /roomCloudSigninReturn\(\)/, 'called at init');
  // the #cloud deep-link opener must not render a second time and wipe the sign-in message
  assert.match(fn, /location\.hash === '#cloud' \? '' : location\.hash/);
  const init = js.slice(js.indexOf('function roomCloudInit('));
  assert.ok(init.indexOf('roomCloudSigninReturn()') < init.indexOf('openCloudByHash();'), 'return handled before the hash opener');
});

test('learner role is named and owner cannot see delete-account', () => {
  const js = read('public/js/library-ui.js');
  assert.match(js, /room\.groupAccess\.learnerRole/);
  assert.match(js, /session\.user\.id === 'u_demo_review' \? tt\('assistantConsent\.reviewAccount'/);
  assert.doesNotMatch(js, /Вы вошли через Google/);
  for (const lang of ['ru','he','en']) {
    const src = read('public/i18n/locales/' + lang + '.js');
    assert.doesNotMatch(src, /learnerRole: "[^"]*Google/);
  }
  assert.match(js, /els\.accountDelete\.hidden\s*=\s*isOwner/);
  assert.match(js, /CS\.providers\(\)/);
});

test('cloud-sync exposes providers()', () => {
  const cs = read('public/js/cloud-sync.js');
  assert.match(cs, /async function providers\(/);
  assert.match(cs, /\/api\/auth\/providers/);
});

test('new locale keys exist in ru, en, he', () => {
  for (const l of ['ru', 'en', 'he']) {
    const src = read(`public/i18n/locales/${l}.js`);
    for (const k of ['googleLogin:', 'ownerLogin:', 'googleLink:', 'googleLinked:', 'learnerRole:', 'googleErrState:', 'googleErrCancelled:', 'googleErrGeneric:', 'googleErrTaken:']) {
      assert.ok(src.includes(k), `${l}: ${k}`);
    }
  }
});

// Owner 2026-12-10: the link was a small underlined line; it must be the big button at the top of
// the signed-in panel, and the intro must not tell the owner to "sign in with Google".
test('owner link is a big button above the role line, intro speaks to the role', () => {
  const html = read('public/library.html');
  const panel = html.slice(html.indexOf('id="roomCloudPanel"'));
  const link = panel.indexOf('id="roomCloudGoogleLink"'), role = panel.indexOf('id="roomCloudRole"');
  assert.ok(link > 0 && link < role, 'link before the role line');
  assert.match(panel.slice(link, link + 200), /class="room-cloud-google[^"]*"/);
  assert.match(html, /id="roomCloudIntro"/);
  const js = read('public/js/library-ui.js');
  const r = js.slice(js.indexOf('async function _cloudRender()'), js.indexOf('async function _cloudRender()') + 6000);
  assert.match(r, /room\.cloud\.introOwnerLink/);
  assert.match(r, /room\.cloud\.introSignedIn/);
  assert.match(r, /LpAppNav\.refreshAccount/);
  for (const l of ['ru', 'en', 'he']) {
    const src = read(`public/i18n/locales/${l}.js`);
    for (const k of ['introOwnerLink:', 'introSignedIn:', 'signIn:', 'linkGoogle:', 'account:']) assert.ok(src.includes(k), `${l}: ${k}`);
  }
});

// Final review I-2: a learner (signed in with Google) is refused the server's AI; say so honestly.
test('ai refusal for learners is an honest message, not a raw code', () => {
  const js = read('public/js/library-ui.js');
  assert.match(js, /function roomAiErrorText\(code\)/);
  const fn = js.slice(js.indexOf('function roomAiErrorText(code)'), js.indexOf('function roomAiErrorText(code)') + 600);
  assert.match(fn, /ROLE_FORBIDDEN/);
  assert.match(fn, /room\.explain\.learnerOnly/);
  const raw = js.split("'✗ ' + tt('room.explain.err', 'Не удалось получить объяснение') + (code ?").length - 1;
  assert.equal(raw, 1, 'only the helper itself builds the raw-code message');
  for (const l of ['ru', 'en', 'he']) assert.ok(read(`public/i18n/locales/${l}.js`).includes('learnerOnly:'), l);
});

test('push test button is hidden for learners', () => {
  const js = read('public/js/library-ui.js');
  const fn = js.slice(js.indexOf('async function _cloudRenderPush()'), js.indexOf('async function _cloudPushEnable()'));
  assert.match(fn, /roomSessionRole/);
});

test('tutor capability is refused to learners', () => {
  const src = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  const line = src.slice(src.indexOf('require("./agent/tutor/routes").installRoutes'), src.indexOf('enrollmentLimiter:makeRateLimiter'));
  assert.match(line, /learner/);
});

// 2026-12-11 catalog prep: the ChatGPT plugin reviewer signs in with a login and password, offered only while enabled.
test('reviewer sign-in link in the cloud dialog follows providers().demo', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'library.html'), 'utf8');
  const js = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'library-ui.js'), 'utf8');
  const cs = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'cloud-sync.js'), 'utf8');
  assert.match(html, /<a id="roomCloudReview"[^>]*hidden[^>]*href="\/review-login\.html/);
  assert.match(cs, /demo: \{ enabled: !!\(d && d\.enabled\) \}/);
  assert.match(js, /els\.review\.hidden = !\(providers\.demo && providers\.demo\.enabled\)/);
});
