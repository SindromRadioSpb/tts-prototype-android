'use strict';
// The ChatGPT plugin reviewer's sign-in page (spec 2026-12-11-openai-catalog-prep §1).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { parseHTML } = require('linkedom');

async function page({ search = '?return=%2Fassistant-consent.html%3Fi%3Dr1', lang = 'ru', answer }) {
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'review-login.html'), 'utf8').replace(/<script[\s\S]*?<\/script>/g, '');
  const { window, document } = parseHTML(html);
  const calls = [];
  const ctx = { window, document, console, URLSearchParams, JSON, Promise,
    navigator: { language: lang },
    location: { search, replace: u => calls.push(['replace', u]) },
    fetch: async (u, opt = {}) => { calls.push([opt.method || 'GET', u, opt.body ? JSON.parse(opt.body) : null]); return { status: answer.status, json: async () => answer.body }; } };
  ctx.window.location = ctx.location;
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'review-login.js'), 'utf8'), ctx);
  return { document, calls, ctx };
}
const fill = (d) => { d.getElementById('rlLogin').value = 'reviewer'; d.getElementById('rlPassword').value = 'secret-password-123'; };

test('a right sign-in posts the return path and goes back to it', async () => {
  const p = await page({ answer: { status: 200, body: { ok: true, return: '/assistant-consent.html?i=r1' } } });
  fill(p.document);
  await p.ctx.window.ReviewLogin.submit();
  const post = p.calls.find(c => c[0] === 'POST');
  assert.equal(post[1], '/api/auth/demo-login');
  assert.deepEqual(post[2], { login: 'reviewer', password: 'secret-password-123', return: '/assistant-consent.html?i=r1' });
  assert.deepEqual(p.calls.at(-1), ['replace', '/assistant-consent.html?i=r1']);
});

test('a wrong password says so and stays on the page', async () => {
  const p = await page({ answer: { status: 401, body: { ok: false, error: 'BAD_CREDENTIALS' } } });
  fill(p.document);
  await p.ctx.window.ReviewLogin.submit();
  assert.equal(p.document.getElementById('rlError').hidden, false);
  assert.match(p.document.getElementById('rlError').textContent, /неверн/i);
  assert.ok(!p.calls.some(c => c[0] === 'replace'));
});

test('disabled and locked answers have their own words; English follows the browser language', async () => {
  const off = await page({ lang: 'en-US', answer: { status: 404, body: { ok: false, error: 'DEMO_DISABLED' } } });
  fill(off.document);
  await off.ctx.window.ReviewLogin.submit();
  assert.match(off.document.getElementById('rlError').textContent, /not available/i);
  assert.equal(off.document.getElementById('rlTitle').textContent, 'Reviewer sign-in');
  const locked = await page({ answer: { status: 429, body: { ok: false, error: 'TOO_MANY_AUTH_FAILURES' } } });
  fill(locked.document);
  await locked.ctx.window.ReviewLogin.submit();
  assert.match(locked.document.getElementById('rlError').textContent, /15 минут/);
});
