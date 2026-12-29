'use strict';
// Accounts for everyone, owner 2026-12-10: "Войти" must be in plain sight in every section, not
// hidden in the Room. The shared section strip (public/js/app-nav.js) carries it at its end.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');
const SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'app-nav.js'), 'utf8');

async function page({ url = 'https://lp.test/', me = null, google = { enabled: true, linked: false }, body = '<main></main>' } = {}) {
  const { window, document } = parseHTML('<!doctype html><html><head></head><body>' + body + '</body></html>');
  const u = new URL(url);
  const replaced = [], states = [];
  const location = { pathname: u.pathname, search: u.search, hash: u.hash, href: u.href, replace: (x) => replaced.push(x) };
  const history = { replaceState: (_s, _t, x) => { states.push(x); const n = new URL(x, u.origin); location.pathname = n.pathname; location.search = n.search; location.hash = n.hash; } };
  const requested = [];
  const fetch = async (p) => {
    requested.push(p);
    if (p.startsWith('/api/auth/me')) return { ok: !!me, status: me ? 200 : 401, json: async () => (me ? { ok: true, user: me } : { ok: false, error: 'UNAUTHENTICATED' }) };
    if (p.startsWith('/api/auth/providers')) return { ok: true, status: 200, json: async () => ({ ok: true, google }) };
    throw new Error('unexpected ' + p);
  };
  void window;
  const ctx = {
    document, location, history, fetch, URLSearchParams, setTimeout: () => 0, console,
    localStorage: { getItem: () => null, setItem() {} }, MutationObserver: undefined, WeakSet,
    addEventListener() {},
  };
  ctx.window = ctx;
  vm.createContext(ctx);
  vm.runInContext(SRC, ctx);
  await ctx.window.LpAppNav.accountReady;
  return { document, replaced, states, location, requested };
}
const account = d => d.querySelector('nav.lp-app-nav .lp-app-nav-account');

test('guest sees "Войти" leading straight to Google and back to this page', async () => {
  const { document } = await page({ url: 'https://lp.test/' });
  const a = account(document);
  assert.ok(a, 'account item exists');
  assert.equal(a.getAttribute('href'), '/api/auth/google/start?return=%2F&mode=login');
  assert.match(a.textContent, /Войти/);
  assert.ok(a.classList.contains('lp-app-nav-account-signin'));
});

test('return keeps the section path and hash', async () => {
  const { document } = await page({ url: 'https://lp.test/news.html#today' });
  assert.equal(account(document).getAttribute('href'), '/api/auth/google/start?return=%2Fnews.html%23today&mode=login');
});

test('owner without Google is asked to link it, from the cloud dialog', async () => {
  const { document } = await page({ me: { id: 'u_o', role: 'owner' } });
  const a = account(document);
  assert.equal(a.getAttribute('href'), '/library.html#cloud');
  assert.match(a.textContent, /Привяжите Google/);
  assert.ok(a.classList.contains('lp-app-nav-account-alert'));
});

test('signed-in account opens the cloud dialog', async () => {
  for (const me of [{ id: 'u_l', role: 'learner' }, { id: 'u_o', role: 'owner' }]) {
    const { document } = await page({ me, google: { enabled: true, linked: true } });
    const a = account(document);
    assert.equal(a.getAttribute('href'), '/library.html#cloud');
    assert.match(a.textContent, /Аккаунт/);
    assert.ok(!a.classList.contains('lp-app-nav-account-alert'));
  }
});

test('no Google on the server: a guest gets no sign-in item', async () => {
  const { document } = await page({ google: { enabled: false, linked: false } });
  assert.equal(account(document), null);
});

test('a sign-in error outside the Room goes to the cloud dialog that explains it', async () => {
  const { replaced } = await page({ url: 'https://lp.test/?signin_error=GOOGLE_STATE_MISMATCH' });
  assert.deepEqual(replaced, ['/library.html?signin_error=GOOGLE_STATE_MISMATCH#cloud']);
});

test('a successful sign-in outside the Room drops the marker from the address', async () => {
  const { states, location } = await page({ url: 'https://lp.test/news.html?signin=ok#x', me: { id: 'u_l', role: 'learner' } });
  assert.deepEqual(states, ['/news.html#x']);
  assert.equal(location.search, '');
});

test('the Room handles its own return (library-ui), app-nav leaves it alone', async () => {
  const { replaced, states } = await page({ url: 'https://lp.test/library.html?signin_error=X#cloud' });
  assert.deepEqual(replaced, []);
  assert.deepEqual(states, []);
});

// A new guest on a phone first sees the Studio welcome sheet, which covers the strip: it offers
// Google sign-in itself, and only to a guest (app-nav hides [data-lp-guest-only] once signed in).
test('studio welcome sheet offers Google sign-in to a guest', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8');
  const sheet = html.slice(html.indexOf('id="v3OnboardingModal"'), html.indexOf('<!-- ── App footer'));
  assert.match(sheet, /id="v3OnbSignin"[^>]*data-lp-guest-only/);
  assert.match(sheet, /v3OnboardingGo\('signin'\)/);
  const go = html.slice(html.indexOf('function v3OnboardingGo('), html.indexOf('function v3OnboardingGo(') + 900);
  assert.match(go, /\/api\/auth\/google\/start\?return=%2F&mode=login/);
  for (const l of ['ru', 'en', 'he']) assert.ok(fs.readFileSync(path.join(__dirname, '..', 'public', 'i18n', 'locales', l + '.js'), 'utf8').includes('signInGoogle:'), l);
});

test('guest-only elements are hidden once signed in, shown to a guest', async () => {
  const body = '<p id="g" data-lp-guest-only hidden>x</p>';
  const signed = await page({ me: { id: 'u_l', role: 'learner' }, body });
  assert.equal(signed.document.getElementById('g').hasAttribute('hidden'), true);
  const guest = await page({ body });
  assert.equal(guest.document.getElementById('g').hasAttribute('hidden'), false);
  const noGoogle = await page({ body, google: { enabled: false, linked: false } });
  assert.equal(noGoogle.document.getElementById('g').hasAttribute('hidden'), true);
});

test('private library does not request account data again or pass local quotation hashes to login URLs', async () => {
  const { document, requested } = await page({ url: 'https://lp.test/knowledge.html#local-quotation' });
  assert.deepEqual(requested, []);
  assert.equal(account(document), null);
  assert.equal(document.querySelector('nav.lp-app-nav [aria-current]').getAttribute('href'), '/knowledge.html');
  assert.equal(document.querySelector('nav.lp-app-nav [data-nav-id="studio"]').getAttribute('href'), '/');
  assert.equal(document.querySelector('a[href*="local-quotation"]'), null);
});
