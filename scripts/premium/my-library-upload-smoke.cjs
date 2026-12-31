'use strict';
// «Указать папку один раз» in Chromium (WebKit: single files) against a disposable server.
// The folder is the browser's own private file system, so no window of the operating system is needed.
const assert = require('node:assert/strict');
const playwright = require('playwright');
const { start } = require('./my-library-fixture.cjs');
const problems = [], only = process.env.LP_LIBRARY_ONLY?.split(',');
const word = 'הלכתי לשוק וקניתי לחם וחלב. ';
let srv;

async function device(browser, who, { width = 1280, small = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height: 800 }, hasTouch: small, isMobile: small && browser.browserType().name() === 'webkit', serviceWorkers: 'block' });
  const user = await srv.learner(context, who); await srv.consent(context, user.csrf);
  context.setDefaultTimeout(20000);
  await context.addInitScript(() => { if (location.protocol === 'about:') return; localStorage.setItem('app.locale', 'ru');
    if (window.showDirectoryPicker) window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Книги', { create: true }); });
  const p = await context.newPage(), puts = [];
  p.on('pageerror', e => problems.push(who + ' error ' + e.message.slice(0, 200)));
  p.on('request', r => { if (r.method() === 'PUT' && r.url().includes('/books/')) puts.push(r.url()); });
  return { context, p, puts, user };
}
const write = (p, files) => p.evaluate(async files => {
  const root = await (await navigator.storage.getDirectory()).getDirectoryHandle('Книги', { create: true });
  for (const [path, text] of Object.entries(files)) {
    let dir = root; const parts = path.split('/'); for (const d of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(d, { create: true });
    if (text === null) { await dir.removeEntry(parts.at(-1)); continue; }
    const w = await (await dir.getFileHandle(parts.at(-1), { create: true })).createWritable(); await w.write(text); await w.close();
  }
}, files);
const text = n => Array.from({ length: 30 }, (_, i) => `פסקה ${i + 1} בקובץ ${n}. ` + word.repeat(4)).join('\n');
const panel = p => p.textContent('.lib-upload');
const until = (p, re) => p.waitForFunction(s => new RegExp(s).test(document.querySelector('.lib-upload')?.textContent || ''), re.source);
const total = async p => (await (await p.request.get(srv.base + '/api/me/library/home')).json()).total;

const steps = {
  async folder(browser) {
    const { p, puts, context, user } = await device(browser, 'upA');
    await p.goto(srv.base + '/knowledge.html'); await p.waitForSelector('.lib-empty');
    await write(p, { 'Проза/ראשון.txt': text(1), 'Проза/שני.html': '<h1>שני</h1><p>' + text(2) + '</p>', 'שלישי.txt': text(3), 'битый.pdf': 'not a pdf', 'пустой.txt': '   ', 'картинка.jpg': 'x' });
    await p.click('text=Выбрать папку'); await until(p, /Готово/);
    assert.match(await panel(p), /Не удалось прочитать: 2/); await p.click('.lib-upload summary');
    assert.match(await panel(p), /битый\.pdf — Файл повреждён/); assert.match(await panel(p), /пустой\.txt — В файле нет текста/);
    assert.equal(await total(p), 3); assert.equal(puts.length, 3);
    await p.waitForFunction(() => document.querySelectorAll('.lib-shelf .lib-book').length === 3);
    assert.match(await p.textContent('#lib'), /Проза/);
    // the same folder next time: what is new comes, what is gone leaves, nothing is sent twice
    await write(p, { 'שלישי.txt': null, 'Проза/רביעי.txt': text(4) });
    await p.click('text=Добавить книги'); await p.click('dialog >> text=Выбрать папку'); await until(p, /Готово/);
    await p.waitForFunction(() => /רביעי/.test(document.querySelector('#lib').textContent) && !/שלישי/.test(document.querySelector('#lib').textContent));
    assert.equal(puts.length, 4); assert.equal(await total(p), 3);
    // single files only add
    await Promise.all([p.waitForEvent('filechooser').then(c => c.setFiles({ name: 'חמישי.txt', mimeType: 'text/plain', buffer: Buffer.from(text(5)) })), p.click('text=Добавить книги').then(() => p.click('dialog >> text=Выбрать файлы'))]);
    await p.waitForFunction(() => /חמישי/.test(document.querySelector('#lib').textContent)); assert.equal(await total(p), 4);
    // a book opens
    await p.click('.lib-book:has-text("חמישי")'); await p.waitForSelector('.lib-page p .lib-s');
    assert.match(await p.textContent('.lib-page'), /פסקה 1 בקובץ 5/);
    // later the folder is looked at by itself; an unreachable one removes nothing
    await write(p, { 'Проза/שישי.txt': text(6) });
    await p.evaluate(async () => { const who = localStorage.getItem('lp.library.user'), db = await new Promise(ok => { const r = indexedDB.open('lp-library-' + who); r.onsuccess = () => ok(r.result); }); await new Promise(ok => { const s = db.transaction('one', 'readwrite').objectStore('one'), g = s.get('set-folder'); g.onsuccess = () => { s.put({ ...g.result, at: 0 }, 'set-folder').onsuccess = ok; }; }); db.close(); });
    await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html'); await until(p, /Готово/); assert.equal(await total(p), 5);
    // everything was removed on the phone: this computer asks first instead of bringing the books back
    await p.evaluate(async () => { const who = localStorage.getItem('lp.library.user'), db = await new Promise(ok => { const r = indexedDB.open('lp-library-' + who); r.onsuccess = () => ok(r.result); }); await new Promise(ok => { const s = db.transaction('one', 'readwrite').objectStore('one'), g = s.get('set-folder'); g.onsuccess = () => { s.put({ ...g.result, at: 0 }, 'set-folder').onsuccess = ok; }; }); db.close(); });
    const r = await context.request.fetch(srv.base + '/api/me/library', { method: 'DELETE', data: { confirm: 'DELETE' }, headers: { 'X-LP-CSRF': user.csrf } }); assert.equal(r.status(), 200);
    await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html'); await until(p, /Проверить папку/); await p.waitForTimeout(1500); assert.equal(await total(p), 0);
    await p.click('.lib-upload button'); await until(p, /Готово/); assert.equal(await total(p), 4);   // the fifth was a single file, not of the folder
    await context.close();
  },
  async broken(browser) {
    const { p, puts, context } = await device(browser, 'upB');
    await p.goto(srv.base + '/knowledge.html'); await p.waitForSelector('.lib-empty');
    await write(p, Object.fromEntries(Array.from({ length: 6 }, (_, i) => [`ספר${i}.txt`, text('b' + i)])));
    // the site restarts: four answers 503, then it is back
    let no = 0; const seen = [];
    await context.route('**/api/me/library/scans/*/books/*', r => no++ < 4 ? r.fulfill({ status: 503, body: 'restart' }) : r.continue());
    const watch = p.evaluate(() => new Promise(ok => { const all = new Set(); const o = new MutationObserver(() => all.add(document.querySelector('.lib-upload')?.textContent)); o.observe(document.body, { subtree: true, childList: true }); window.done = () => { o.disconnect(); ok([...all]); }; }));
    await p.click('text=Выбрать папку'); await until(p, /Готово/); await p.evaluate(() => window.done()); seen.push(...await watch);
    assert.ok(!seen.some(s => /Не удалось|Не получилось/.test(s || '')), seen.join('|')); assert.equal(await total(p), 6); void puts;
    // the line goes away in the middle
    await context.unroute('**/api/me/library/scans/*/books/*');
    await write(p, Object.fromEntries(Array.from({ length: 4 }, (_, i) => [`עוד${i}.txt`, text('c' + i)])));
    await context.route('**/api/me/library/scans/**', r => r.abort());
    await p.click('text=Добавить книги'); await p.click('dialog >> text=Выбрать папку'); await until(p, /Продолжим, когда появится связь/);
    await context.unroute('**/api/me/library/scans/**'); await p.evaluate(() => dispatchEvent(new Event('online')));
    await until(p, /Готово/); assert.equal(await total(p), 10);
    // no room left
    await write(p, { 'אחרון.txt': text('z') });
    await context.route('**/api/me/library/scans/*/books/*', r => r.fulfill({ status: 507, json: { ok: false, error: 'LIBRARY_FULL' } }));
    await p.click('text=Добавить книги'); await p.click('dialog >> text=Выбрать папку'); await until(p, /Место для книг закончилось/); assert.equal(await total(p), 10);
    await context.close();
  },
  async moved(browser) {
    const { p, context } = await device(browser, 'upC');
    await p.goto(srv.base + '/knowledge-classic.html'); await p.locator('#pickFiles').waitFor();
    await p.setInputFiles('#files', [1, 2].map(n => ({ name: `ישן${n}.txt`, mimeType: 'text/plain', buffer: Buffer.from(text('old' + n)) })));
    await p.waitForFunction(() => document.querySelectorAll('#results .open').length === 2);
    await p.goto(srv.base + '/knowledge.html'); await until(p, /уже прочитано книг: 2/);
    await p.click('text=Перенести в аккаунт'); await until(p, /Готово/); assert.equal(await total(p), 2);
    await p.click('.lib-book >> nth=0'); await p.waitForSelector('.lib-page p .lib-s'); assert.match(await p.textContent('.lib-page'), /פסקה 1 בקובץ old/);
    await context.close();
  },
  async phone(browser) {
    const { p, context } = await device(browser, 'upD', { width: 390, small: true });
    await p.goto(srv.base + '/knowledge.html'); await p.waitForSelector('.lib-empty');
    assert.match(await p.textContent('.lib-empty'), /Добавьте книги на компьютере, здесь они появятся сами/);
    assert.deepEqual(await p.locator('.lib-empty button').allTextContents(), ['Выбрать файлы']);
    await Promise.all([p.waitForEvent('filechooser').then(c => c.setFiles({ name: 'טלפון.txt', mimeType: 'text/plain', buffer: Buffer.from(text(9)) })), p.click('text=Выбрать файлы')]);
    await p.waitForSelector('.lib-shelf .lib-book'); assert.equal(await total(p), 1);
    await context.close();
  }
};
async function main() {
  srv = await start();
  const engines = (process.env.LP_LIBRARY_ENGINES || 'chromium,webkit').split(',');
  const browsers = Object.fromEntries(await Promise.all(engines.map(async e => [e, await playwright[e].launch()])));
  try {
    await Promise.all(Object.entries(steps).filter(([n]) => (!only || only.includes(n)) && (n !== 'phone' || browsers.webkit)).map(async ([name, step]) => { const at = Date.now();
      try { await step(browsers[name === 'phone' ? 'webkit' : 'chromium']); console.log('ok', name, Date.now() - at + ' ms'); }
      catch (e) { problems.push(`${name}: ${e.message.slice(0, 600)} ${e.stack.split('\n').find(l => l.includes('upload-smoke')) || ''}`); } }));
  } finally { for (const b of Object.values(browsers)) await b.close(); }
  if (problems.length) throw Error(problems.join('\n'));
  console.log('PASS: folder, broken connection, books of the previous screen, phone');
}
main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => srv?.stop());
