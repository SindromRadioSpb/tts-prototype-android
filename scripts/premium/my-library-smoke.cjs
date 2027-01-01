'use strict';
// «Моя библиотека» in real browsers against a disposable server: shelves, search, reading, words, no network, another person.
// LP_LIBRARY_SHOTS=<folder> also saves pictures of the screens. LP_LIBRARY_ENGINES=chromium,webkit
const assert = require('node:assert/strict');
const path = require('node:path'), fs = require('node:fs');
const playwright = require('playwright');
const { start, books, sha, H } = require('./my-library-fixture.cjs');
const shots = process.env.LP_LIBRARY_SHOTS, engines = (process.env.LP_LIBRARY_ENGINES || 'chromium,webkit').split(',');
const list = books(), A = list[0], problems = [];
const own = (id, format, titleRu) => ({ file: id, sha: sha(id), meta: { ...list[1].meta, title: 'ספר עם עמודים', titleRu, format }, pages: list[1].pages.map(p => p.n === 2 && format === 'pdf' ? { ...p, text: '???', needsOcr: true } : p) });
const S = own('scan', 'pdf', 'Книга со страницами'), U = own('epub', 'epub', 'Книга-файл');
const L = { ...A, sha: sha('study'), meta: { ...A.meta, title: 'ספר לימוד', titleRu: 'Книга для учёбы' } };   // ordered as a whole, so nobody else reads it
const POLICY = {
  '/knowledge.html': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' https://nakdan-5-1.loadbalancer.dicta.org.il; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' data: blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'",
  '/knowledge-classic.html': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self' http://127.0.0.1:47839; img-src 'self' blob:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'none'" };
let srv;
const only = process.env.LP_LIBRARY_ONLY?.split(',');

async function device(browser, { width = 380, height = 780, lang = 'ru', theme = 'light', who = 'owner', agreed = false, quiet = [], shell = false } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600, serviceWorkers: shell ? 'allow' : 'block' });
  const user = who === 'owner' ? await srv.owner(context) : who ? await srv.learner(context, who, agreed) : null;
  await context.addInitScript(({ lang, theme }) => { if (location.protocol === 'about:') return; localStorage.setItem('app.locale', lang); localStorage.setItem('appTheme_v1', theme); }, { lang, theme });
  context.setDefaultTimeout(12000);
  const p = await context.newPage();
  p.on('pageerror', e => { if (!/due to access control checks/.test(e.message)) problems.push('error ' + e.message.slice(0, 200)); });   // WebKit: a request cut by leaving the page
  p.on('console', m => { if (['error', 'warning'].includes(m.type()) && !/status of (4|5)\d\d|ERR_(FAILED|INTERNET)|Failed to load resource|due to access control|frame-ancestors' is ignored|AccessHandlePool/.test(m.text()) && !quiet.some(q => q.test(m.text()))) problems.push(m.type() + ' ' + m.text().slice(0, 240)); });
  p.on('dialog', d => { problems.push('dialog'); d.dismiss(); });
  return { context, p, user };
}
const shot = async (p, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' }); } };
async function fits(p, name) {
  const wide = await p.evaluate(() => [document.documentElement.scrollWidth, document.documentElement.clientWidth]);
  if (wide[0] > wide[1]) problems.push(`${name}: wider than the screen ${wide}`);
  const small = await p.evaluate(() => [...document.querySelectorAll('#lib button, #lib a, #libHead button, dialog[open] button')].filter(b => b.getClientRects().length).map(b => [b.textContent.slice(0, 24), b.getBoundingClientRect()])
    .filter(([, r]) => r.height < 43 || r.width < 43).map(([x, r]) => `${x} ${Math.round(r.width)}x${Math.round(r.height)}`));
  if (small.length) problems.push(`${name}: small targets ${small.slice(0, 4).join('; ')}`);
}
const home = p => p.waitForSelector('.lib-shelf .lib-book');

async function looks(browser, engine) {
  const NAME = { ru: 'Моя библиотека', en: 'My library', he: 'הספרייה שלי' };
  const cases = engine === 'webkit' ? [[390, 'ru', 'light'], [390, 'he', 'dark']] : [[380, 'ru', 'light'], [1280, 'ru', 'light'], [380, 'he', 'dark'], [1280, 'en', 'dark'], [380, 'en', 'light']];
  await Promise.all(cases.map(async ([width, lang, theme]) => {
    const name = [engine, width, lang, theme].join('-'), { p, context } = await device(browser, { width, lang, theme });
    await p.goto(srv.base + '/knowledge.html'); await home(p);
    assert.equal((await p.textContent('#libTitle')), NAME[lang]);
    assert.equal(await p.evaluate(() => document.documentElement.dir), lang === 'he' ? 'rtl' : 'ltr');
    await fits(p, name + ' home'); await shot(p, name + '-1-home');
    await p.fill('.lib-search input', 'קונה'); await p.press('.lib-search input', 'Enter');
    await p.waitForSelector('.lib-snippet mark');
    await fits(p, name + ' search'); await shot(p, name + '-2-search');
    await p.goto(srv.base + '/knowledge.html#s/books'); await p.waitForSelector('.lib-list-page .lib-line');
    await fits(p, name + ' shelf'); await shot(p, name + '-3-shelf');
    await p.goto(srv.base + '/knowledge.html#b/' + A.sha); await p.waitForSelector('.lib-page p'); await p.waitForSelector('.lib-order .lib-key');
    await fits(p, name + ' book'); await shot(p, name + '-4-book');
    await context.close();
  }));
}

async function reading(browser, engine) {
  const { p, context } = await device(browser), asked = [];
  p.on('request', r => { if (r.url().includes('/api/me/library')) asked.push(r.method() + ' ' + new URL(r.url()).pathname + new URL(r.url()).search); });
  await p.goto(srv.base + '/knowledge.html#b/' + A.sha); await p.waitForSelector('.lib-page p');
  // the next page is already here: what is on the screen now, the page after it
  await p.goto(srv.base + '/knowledge.html#b/' + A.sha + '/0'); await p.waitForFunction(() => /עמוד 1 /.test(document.querySelector('.lib-page p')?.textContent));
  await p.waitForSelector('.lib-order .lib-key');
  const t = await p.evaluate(async () => { const a = performance.now(); document.querySelectorAll('.lib-turn')[1].click(); await new Promise(r => requestAnimationFrame(r)); return [document.querySelector('.lib-page p').textContent, performance.now() - a]; });
  assert.match(t[0], /עמוד 2 /); assert.ok(t[1] < 200, 'next page ' + t[1]);
  for (let i = 0; i < 4; i++) await p.click('.lib-turn >> nth=1');
  await p.waitForSelector('.lib-unread'); assert.match(await p.textContent('.lib-unread'), /не распознан/);
  await p.click('.lib-turn >> nth=1');
  await p.waitForFunction(() => /עמוד 7 /.test(document.querySelector('.lib-page p').textContent));
  assert.equal(await p.evaluate(() => document.querySelector('.lib-page').dir), 'rtl');
  // the place goes to the account and another device opens there
  await p.waitForResponse(r => r.request().method() === 'PUT' && r.url().includes('/place') && r.ok());
  const other = await device(browser);
  await other.p.goto(srv.base + '/knowledge.html'); await other.p.waitForSelector('.lib-now');
  assert.match(await other.p.textContent('.lib-now'), /Книга тоски/);
  await shot(other.p, engine + '-5-reading-home');
  await other.p.click('.lib-now'); await other.p.waitForSelector('.lib-page p');
  await other.p.waitForFunction(() => /עמוד 7 /.test(document.querySelector('.lib-page p').textContent));
  await other.context.close();
  // contents, a quotation from search and from an old lesson's link
  await p.click('.lib-reader-tools .lib-icon'); await p.click('.lib-chapters button >> nth=2');
  await p.waitForFunction(() => /עמוד 21 /.test(document.querySelector('.lib-page p').textContent));
  const { start, end } = await p.evaluate(async sha => { const r = await (await fetch(`/api/me/library/books/${sha}/pages?from=2&count=1`)).json(); const s = r.leaves[0].pages[0].text, a = s.indexOf('לקונה'); return { start: a, end: a + 5 }; }, A.sha);
  await p.goto(srv.base + '/knowledge.html'); await home(p);
  await p.goto(`${srv.base}/knowledge.html#${A.sha}/pdf%3A3/${start}/${end}/${'0'.repeat(64)}`);
  await p.waitForSelector('.lib-page mark'); assert.equal(await p.textContent('.lib-page mark'), 'לקונה');
  await context.close();
}

// The page of the original beside its text.
async function original(browser, engine) {
  const { p, context } = await device(browser, { width: engine === 'webkit' ? 390 : 380 }), url = srv.base + '/knowledge.html#b/', here = '.lib-scan img:not([hidden])';
  const text = n => p.waitForFunction(n => new RegExp(`עמוד ${n} `).test(document.querySelector('.lib-page p')?.textContent), n);
  const picture = n => p.waitForFunction(n => document.querySelector('.lib-scan img:not([hidden])')?.naturalWidth === 1000 + n, n).catch(async e => { throw Error(`picture ${n}: ` + await p.evaluate(() => [document.querySelector('.lib-counter').textContent, document.querySelector('.lib-scan img')?.naturalWidth, document.querySelector('.lib-scan')?.textContent, location.hash.slice(-4)].join(' | ')) + e.stack.split('\n').filter(x => /original/.test(x))[0]); });
  const mode = name => p.click(`.lib-mode button:has-text("${name}")`), next = () => p.click('.lib-turn >> nth=1');
  await p.goto(url + S.sha + '/0'); await text(1); await p.waitForSelector('.lib-mode');
  await p.click('.lib-size'); for (let i = 0; i < 3; i++) await p.click('dialog >> text=Крупнее'); await p.click('dialog .lib-icon');
  const top = await p.evaluate(() => { const s = document.querySelector('.lib-paper'); s.scrollTop = 90; return s.scrollTop; }); assert.ok(top > 20, 'the text is longer than the screen');
  await mode('Страница'); await picture(1); await fits(p, engine + ' page'); await shot(p, engine + '-20-page');
  assert.equal(await p.locator('.lib-page p').count(), 0);
  await mode('Текст'); await text(1); assert.equal(await p.evaluate(() => document.querySelector('.lib-paper').scrollTop), top, 'the same place in the text');
  await mode('Страница'); await picture(1);
  // the neighbour is already here
  await p.waitForFunction(() => document.querySelector('.lib-reader').dataset.ahead === '1');
  const ms = await p.evaluate(async () => { const a = performance.now(); document.querySelectorAll('.lib-turn')[1].click(); while (document.querySelector('.lib-scan img:not([hidden])')?.naturalWidth !== 1002) { await new Promise(requestAnimationFrame); if (performance.now() - a > 5000) break; } return performance.now() - a; });
  assert.ok(ms < 300, 'next picture ' + ms);
  // ten quick presses: the last page wins, no more than three pictures are kept
  await p.evaluate(() => { const b = document.querySelectorAll('.lib-turn'); for (let i = 0; i < 10; i++) b[1].click(); for (let i = 0; i < 5; i++) b[0].click(); });
  await picture(7); await p.waitForTimeout(900); await picture(7);
  assert.ok(Number(await p.getAttribute('.lib-reader', 'data-held')) <= 3); assert.match(await p.textContent('.lib-counter'), /7 из 12/);
  // the text comes back on the page reached by pictures; the choice is remembered for this book only
  await mode('Текст'); await text(7); await mode('Страница'); await picture(7);
  await p.goto(srv.base + '/knowledge.html'); await home(p); await p.goto(url + S.sha + '/6'); await picture(7);
  await p.goto(url + A.sha + '/0'); await text(1); assert.equal(await p.locator('.lib-mode').count(), 0, 'no file, no switch');
  // the page that was not recognised is a picture at once
  await p.goto(url + S.sha + '/0'); await picture(1); await mode('Текст'); await text(1); await next(); await text(2); await next();
  await picture(3); assert.match(await p.textContent('.lib-page'), /не распознан/); await shot(p, engine + '-21-unread'); await next(); await text(4);
  // a page that cannot be drawn; the file is still there
  await next(); await mode('Страница'); await p.waitForSelector('text=Эту страницу показать нельзя'); assert.equal(await p.getAttribute('.lib-scan a', 'href'), `/api/me/library/books/${S.sha}/original`); await fits(p, 'broken page'); await shot(p, engine + '-22-broken');
  // the storage is silent
  await context.route('**/image/**', r => r.fulfill({ status: 503, contentType: 'application/json', body: '{"ok":false,"error":"BOX_OFFLINE"}' }));
  for (let i = 0; i < 4; i++) await next();
  await p.waitForSelector('text=Оригинал сейчас недоступен'); await context.unroute('**/image/**');
  await p.click('.lib-scan button'); await picture(9);
  // larger: the picture grows, the page of the site does not
  await p.click('.lib-size'); await p.click('dialog >> text=Крупнее'); await p.click('dialog .lib-icon');
  assert.ok(await p.evaluate(() => { const s = document.querySelector('.lib-paper'); return s.scrollWidth > s.clientWidth + 50 && document.documentElement.scrollWidth <= innerWidth; }));
  await shot(p, engine + '-23-larger');
  if (engine === 'chromium') {   // two fingers
    const cdp = await context.newCDPSession(p), touch = (type, ...xs) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: xs.map((x, id) => ({ x, y: 300, id })) }), wide = () => p.evaluate(() => document.querySelector('.lib-scan img:not([hidden])').getBoundingClientRect().width);
    const before = await wide(); await touch('touchStart', 150, 230); await touch('touchMove', 170, 210); await touch('touchEnd'); const after = await wide();
    assert.ok(after < before * .75, `${before} → ${after}`); assert.equal(await p.evaluate(() => visualViewport.scale), 1);
  }
  // a book without pages opens as a file
  await p.goto(url + U.sha); await p.waitForSelector('.lib-page p'); await p.click('.lib-reader-tools .lib-icon'); await p.waitForSelector('dialog a:has-text("Открыть файл")');
  assert.equal(await p.locator('.lib-mode').count(), 0);
  const file = await p.evaluate(async () => { const r = await fetch(document.querySelector('dialog a.lib-file').href); return [r.status, r.headers.get('content-disposition').slice(0, 10), await r.text()]; });
  assert.deepEqual(file, [200, 'attachment', 'epub']); await shot(p, engine + '-24-file');
  await context.close();
  await Promise.all([[1280, 'ru', 'light'], [390, 'he', 'dark']].map(async ([width, lang, theme]) => {
    const { p, context } = await device(browser, { width, lang, theme }); await p.goto(url + S.sha + '/0'); await p.waitForSelector('.lib-mode');
    if (!await p.locator(here).count()) await p.click('.lib-mode button:nth-child(2)');
    await p.waitForSelector(here); await p.waitForTimeout(500); await fits(p, `${engine} page ${lang}`); await shot(p, `${engine}-25-page-${width}-${lang}`); await context.close();
  }));
}

async function word(browser, engine) {
  const { p, context } = await device(browser);
  await p.goto(srv.base + '/knowledge.html#b/' + A.sha); await p.waitForSelector('.lib-page p >> nth=1');
  const at = await p.evaluate(() => { const n = document.querySelectorAll('.lib-page p')[1].querySelector('.lib-s').firstChild, i = n.data.indexOf('הבית'), r = document.createRange(); r.setStart(n, i); r.setEnd(n, i + 4); const b = r.getBoundingClientRect(); return [b.x + b.width / 2, b.y + b.height / 2]; });
  await p.mouse.click(...at);
  await p.waitForSelector('.rm-sheet.rm-open', { timeout: 30000 });
  await p.waitForFunction(() => /[א-ת]/.test(document.querySelector('.rm-sheet.rm-open').textContent), null, { timeout: 30000 });
  // the next word opens by the card's own listener, on another page too
  await p.keyboard.press('Escape'); await p.waitForSelector('.rm-sheet.rm-open', { state: 'detached' }).catch(() => {});
  assert.ok(await p.locator('.lib-page .rm-w').count() > 20);
  assert.equal(await p.evaluate(() => document.querySelector('.lib-page p:nth-of-type(2)').textContent.slice(0, 160)), H.slice(0, 160));
  await p.locator('.lib-page .rm-w', { hasText: 'הרחוב' }).first().click(); await p.waitForFunction(() => /הרחוב/.test(document.querySelector('.rm-sheet.rm-open')?.textContent));
  await p.waitForTimeout(700); await shot(p, engine + '-6-word');
  await context.close();
}

async function away(browser, engine) {
  const { p, context, user } = await device(browser, { quiet: [/./], who: 'smokeA' + engine });
  await srv.consent(context, user.csrf); await srv.fill(context, user.csrf, list.slice(0, 6));
  await p.goto(srv.base + '/knowledge.html'); await home(p);
  for (const b of list.slice(0, 6)) { await p.goto(srv.base + '/knowledge.html#b/' + b.sha + '/0'); await p.waitForFunction(x => document.querySelector('.lib-page p')?.textContent.includes(x), b.pages[0].text.split('\n')[0].slice(0, 12)); await p.waitForSelector('.lib-order'); }
  await p.waitForSelector('.lib-reader[data-kept]', { timeout: 15000 });
  // the page itself comes from the test server; only the library stops answering
  await context.route('**/api/**', r => r.abort());
  await p.goto(srv.base + '/library.html', { waitUntil: 'commit' }); await p.goto(srv.base + '/knowledge.html');
  await p.waitForSelector('#libBanner:not([hidden])'); await home(p); await shot(p, engine + '-7-offline');
  await p.goto(srv.base + '/knowledge.html#b/' + list[5].sha); await p.waitForFunction(() => /עמוד 1 /.test(document.querySelector('.lib-page p')?.textContent));
  await p.click('.lib-turn >> nth=1'); await p.waitForFunction(() => /עמוד 2 /.test(document.querySelector('.lib-page p')?.textContent));
  await p.goto(srv.base + '/knowledge.html#b/' + list[0].sha); await p.waitForFunction(() => /Нужен интернет/.test(document.querySelector('.lib-page')?.textContent), null, { timeout: 20000 });
  await context.unroute('**/api/**');
  // another person signs in on the same device: not one name of the previous reader, from the first frame on
  await srv.learner(context, 'smokeB' + engine);
  await context.addInitScript(() => { window.seen = ''; new MutationObserver(() => { window.seen += document.body?.innerText || ''; }).observe(document, { childList: true, subtree: true, characterData: true }); });
  await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html'); await p.waitForSelector('.lib-empty');
  const seen = await p.evaluate(() => window.seen + document.body.innerText);
  assert.doesNotMatch(seen, /Книга тоски|ספר הגעגועים|Начало/);
  const kept = () => p.evaluate(async () => (await indexedDB.databases()).filter(d => d.name.startsWith('lp-library-')).length);
  assert.equal(await kept(), 1);
  await p.addScriptTag({ url: '/js/cloud-sync.js' }); await p.evaluate(() => window.CloudSync.logout());
  assert.equal(await kept(), 0, 'signing out clears the books');
  await context.close();
}

// What the reader must not lose or see by surprise: the text being typed, the later place, another person's shelves.
async function rules(browser, engine) {
  const who = 'smokeR' + engine, { p, context, user } = await device(browser, { quiet: [/./], who }), B = list[1], extra = list[3];
  const api = async (method, url, data) => (await context.request.fetch(srv.base + '/api/me/library' + url, { method, data, headers: { 'X-LP-CSRF': user.csrf } })).json();
  const placeOf = async b => (await api('GET', '/books/' + b.sha)).place.n, rest = () => p.waitForTimeout(2600);
  const db = (name, work) => p.evaluate(async ([name, work]) => { const d = await new Promise((ok, no) => { const r = indexedDB.open('lp-library-' + localStorage.getItem('lp.library.user')); r.onsuccess = () => ok(r.result); r.onerror = no; });
    const s = d.transaction(name, 'readwrite').objectStore(name), r = work.put ? s.put(work.put, work.key) : work.get ? s.get(work.get) : s.count(); const v = await new Promise(ok => { r.onsuccess = () => ok(r.result ?? null); }); d.close(); return v; }, [name, work]);
  const page = n => p.waitForFunction(n => new RegExp(`עמוד ${n} `).test(document.querySelector('.lib-page p')?.textContent), n);
  await srv.consent(context, user.csrf); await srv.fill(context, user.csrf, [A, B, ...list.slice(4, 12)]);
  await p.goto(srv.base + '/knowledge.html'); await home(p);
  // books keep arriving while a question is being typed
  await p.fill('.lib-search input', 'קיב'); await p.focus('.lib-search input'); await p.evaluate(() => { document.querySelector('.lib-row').scrollLeft = 260; });
  const left = await p.evaluate(() => document.querySelector('.lib-row').scrollLeft); assert.ok(left);
  await srv.fill(context, user.csrf, [extra], 'files');
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await p.waitForFunction(x => [...document.querySelectorAll('.lib-book')].some(b => b.textContent.includes(x)), extra.meta.titleRu);
  assert.deepEqual(await p.evaluate(() => [document.querySelector('.lib-search input').value, document.activeElement === document.querySelector('.lib-search input'), document.querySelector('.lib-row').scrollLeft]), ['קיב', true, left], 'the search box and the shelf stay as they were');
  // the PC read further while this phone still keeps an older unsent place
  await api('PUT', `/books/${B.sha}/place`, { n: 8, offset: 0, at: new Date().toISOString() });
  await db('places', { put: { n: 3, offset: 0, at: '2026-01-01T10:00:00.000Z' }, key: B.sha });
  await p.goto(srv.base + '/knowledge.html#b/' + B.sha); await page(9); await p.waitForSelector('.lib-order .lib-key'); await rest(); assert.equal(await placeOf(B), 8);
  // a look at a page found by search is not a reading place, turning a page from there is
  await p.goto(srv.base + '/knowledge.html#b/' + B.sha + '/1'); await page(2); await p.waitForSelector('.lib-order .lib-key'); await rest(); assert.equal(await placeOf(B), 8, 'a look does not move the place');
  await p.click('.lib-turn >> nth=1'); await page(3); await rest(); assert.equal(await placeOf(B), 2);
  assert.equal((await db('books', { get: B.sha })).detail.place.n, 2, 'the place sent is the place kept for the road');
  // one book added as a file is removed by itself, a book of a folder is not offered for that
  await p.click('.lib-reader-tools .lib-icon'); assert.equal(await p.locator('dialog >> text=Удалить эту книгу').count(), 0); await p.click('dialog .lib-icon');
  await p.goto(srv.base + '/knowledge.html#b/' + extra.sha); await p.waitForSelector('.lib-order .lib-key');
  await p.click('.lib-reader-tools .lib-icon'); await p.click('dialog >> text=Удалить эту книгу'); await fits(p, 'remove one'); await p.click('dialog .lib-danger'); await home(p);
  await p.waitForFunction(x => ![...document.querySelectorAll('.lib-book')].some(b => b.textContent.includes(x)), extra.meta.titleRu);
  assert.equal((await api('GET', '/home')).total, 10);
  // the server answers with an error: whose device this is cannot be known, nothing is shown until it can
  await p.waitForSelector('.lib-now');
  await context.route('**/api/auth/me', r => r.fulfill({ status: 503, body: 'restart' }));
  await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html'); await p.waitForSelector('.lib-empty'); assert.equal(await p.locator('.lib-book, .lib-now').count(), 0);
  await context.unroute('**/api/auth/me'); await home(p);
  // somebody else signs in on another page of the site: the copy of this person goes at once
  await srv.learner(context, 'smokeS' + engine); await p.goto(srv.base + '/news.html');
  await p.waitForFunction(() => !localStorage.getItem('lp.library.user')); assert.equal(await p.evaluate(async () => (await indexedDB.databases()).filter(d => d.name.startsWith('lp-library-')).length), 0);
  await context.route('**/api/**', r => r.abort()); await p.goto(srv.base + '/knowledge.html'); await p.waitForSelector('.lib-empty'); assert.equal(await p.locator('.lib-book, .lib-now').count(), 0);
  await context.unroute('**/api/**');
  // removing everything also clears the device
  await srv.learner(context, who); await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html#b/' + B.sha); await page(3); await p.waitForSelector('.lib-order .lib-key');
  await p.waitForSelector('.lib-reader[data-kept]', { timeout: 15000 }); await db('one', { put: { name: 'Книги' }, key: 'set-folder' });
  await p.click('.lib-reader-head .lib-icon'); await home(p); await p.click('#libTools .lib-icon'); await p.click('text=Удалить все книги из аккаунта'); await p.click('dialog .lib-danger');
  await p.waitForFunction(() => /Соберите свои книги/.test(document.querySelector('.lib-empty')?.textContent));
  assert.deepEqual([await db('books', {}), await db('leaves', {}), await db('one', { get: 'set-folder' })], [0, 0, null]);
  await context.close();
}

// With the installed app shell and no network at all.
async function installed(browser, engine) {
  if (engine !== 'chromium') return;   // Playwright's WebKit has no service workers here
  const { p, context, user } = await device(browser, { quiet: [/./], who: 'smokeD', shell: true });
  await srv.consent(context, user.csrf); await srv.fill(context, user.csrf, list.slice(0, 2));
  await p.goto(srv.base + '/knowledge.html#b/' + list[1].sha); await p.waitForSelector('.lib-reader[data-kept]', { timeout: 20000 });
  await p.evaluate(async () => { const r = await navigator.serviceWorker.register('/sw.js'); await Promise.race([navigator.serviceWorker.ready, new Promise((_, no) => setTimeout(() => no(Error('worker not ready')), 45000))]); void r; });
  await context.setOffline(true); await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html'); await home(p);
  await p.click('.lib-book[href$="' + list[1].sha + '"]'); await p.waitForSelector('.lib-page p .lib-s');
  await context.close();
}

// A new version waits for a press here as well; the open book is not covered by the offer.
async function update(browser, engine) {
  const { p, context } = await device(browser);
  await p.addInitScript(() => {
    if (sessionStorage.getItem('updated')) return;
    const sw = new EventTarget(), reg = new EventTarget();
    sw.controller = {}; sw.getRegistration = async () => reg; reg.update = async () => { window.asked = (window.asked || 0) + 1; };
    window.arrive = () => { reg.installing = Object.assign(new EventTarget(), { state: 'installed' }); reg.dispatchEvent(new Event('updatefound')); reg.waiting = { postMessage: m => { if (m.type === 'SKIP_WAITING') { sessionStorage.setItem('updated', '1'); sw.dispatchEvent(new Event('controllerchange')); } } }; reg.installing.dispatchEvent(new Event('statechange')); };
    Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  });
  await p.goto(srv.base + '/knowledge.html'); await home(p);
  assert.equal(await p.isVisible('#libUpdate'), false);
  await p.evaluate(() => window.arrive()); await p.waitForSelector('#libUpdate button');
  assert.match(await p.textContent('#libUpdate'), /Вышла новая версия/); await fits(p, 'update'); await shot(p, engine + '-17-update');
  assert.ok((await p.locator('#libUpdate button').boundingBox()).height >= 44);
  await p.evaluate(sha => { location.hash = 'b/' + sha; }, A.sha); await p.waitForSelector('.lib-page p'); assert.equal(await p.isVisible('#libUpdate'), false);
  await p.goBack(); await home(p); await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForFunction(() => window.asked > 0);
  await Promise.all([p.waitForNavigation(), p.click('#libUpdate button')]); await home(p);
  assert.equal(await p.isVisible('#libUpdate'), false);
  await context.close();
}

// One press → the helper's real channel → the lesson in the Room → half of it read → the next part → back to the place in the book.
async function order(browser, engine) {
  if (engine !== engines[0]) return;
  const { p, context, user } = await device(browser, { who: 'smokeE', quiet: [/./] }), B = A;
  await srv.consent(context, user.csrf); await srv.fill(context, user.csrf, list.slice(0, 2));
  await p.goto(srv.base + '/knowledge.html#b/' + B.sha + '/0'); await p.click('text=Сделать учебной');
  await p.waitForFunction(() => /подключ/i.test(document.querySelector('.lib-order').textContent));   // no helper yet
  const ask = await srv.helper('smokeE'), posts = [];
  p.on('request', r => { if (r.method() === 'POST' && /\/order|\/progress/.test(r.url())) posts.push(r.url().split('/library/')[1]); });
  await p.locator('.lib-order button', { hasText: 'Сделать учебной' }).dblclick(); await p.waitForSelector('text=Заказано, ждёт помощника');
  assert.deepEqual(posts, [`books/${B.sha}/order`]); await fits(p, 'ordered'); await shot(p, engine + '-13-ordered');
  await p.click('text=Отменить'); await p.waitForSelector('.lib-order button:has-text("Сделать учебной")');
  await p.click('.lib-order button'); await p.waitForSelector('text=Заказано, ждёт помощника');
  const { order } = await ask('next_order'), lines = order.lines;
  assert.ok(lines.length > 8, 'lines ' + lines.length);
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForSelector('text=Помощник готовит урок');
  for (let from = 0; from < lines.length; from += 20) {
    const rows = lines.slice(from, from + 20).map(he => ({ he_plain: he, he_niqqud: he, translit: 'x', translit_ru: 'х', ru: 'Строка урока', glosses: he.split(/\s+/).map(() => ({ gloss: 'слово' })) }));
    const give = () => ask('submit_part', { order_id: order.order_id, row_from: from, row_to: from + rows.length - 1, rows });
    let r = await give(); assert.ok(r.ok, JSON.stringify(r).slice(0, 400));
    if (r.gloss_rows_rejected?.length) { for (const x of r.gloss_rows_rejected) rows[x.row - from].glosses = x.words.map(() => ({ gloss: 'слово' })); r = await give(); assert.equal(r.gloss_rows_rejected?.length || 0, 0, JSON.stringify(r).slice(0, 400)); }
  }
  const done = await ask('finish_order', { order_id: order.order_id }); assert.equal(done.status, 'READY', JSON.stringify(done).slice(0, 300));
  await p.goto(srv.base + '/knowledge.html'); await home(p); await p.locator('#lib a[href^="/library.html?open="]').scrollIntoViewIfNeeded(); await shot(p, engine + '-14-lessons'); await shot(p, engine + '-14-lessons');
  posts.length = 0; await p.click('#lib a[href^="/library.html?open="]');
  const table = '#roomReaderTable tbody tr[data-row-idx]'; await p.waitForSelector(table, { timeout: 40000 });
  assert.equal(await p.locator(table).count(), lines.length);
  await p.waitForTimeout(1500); assert.deepEqual(posts, [], 'opening a lesson is not reading it');
  const half = p.waitForResponse(r => /\/progress$/.test(r.url()), { timeout: 15000 });
  await p.locator(table).nth(Math.ceil(lines.length / 2) + 1).scrollIntoViewIfNeeded(); await p.locator(table).nth(Math.ceil(lines.length / 2) + 1).click({ position: { x: 12, y: 6 } });
  assert.equal((await half).status(), 200);
  const back = p.locator('#readerAssistantSlot a[href^="/knowledge.html#"]'); await back.waitFor({ state: 'attached' });
  await p.goto(await back.evaluate(a => a.href)); await p.waitForFunction(() => /עמוד 1 /.test(document.querySelector('.lib-page p')?.textContent));
  await p.waitForSelector('text=Открыть урок');
  const { order: state } = await (await context.request.get(srv.base + `/api/me/library/books/${B.sha}/order`)).json();
  assert.equal(state.status, 'ready'); assert.equal(state.next, 'queued', JSON.stringify(state)); assert.match(await p.textContent('.lib-order'), /Следующая часть/); await shot(p, engine + '-15-back');
  await context.close();
}

// «Сделать учебной»: the whole book by one press, its parts as dot finishes them, what was left out, some pages only.
async function course(browser, engine) {
  if (engine !== engines[0]) return;
  const { p, context, user } = await device(browser), B = L, C = list[12], ask = await srv.dot(context, user.csrf);
  const back = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))), order = '.lib-order', url = x => srv.base + '/knowledge.html#' + x;
  await p.goto(url('b/' + B.sha + '/20')); await p.waitForFunction(() => /Вся книга: строк: \d/.test(document.querySelector('.lib-order')?.textContent)); await fits(p, 'before the order'); await shot(p, engine + '-30-order');
  const posts = []; p.on('request', r => { if (r.method() === 'POST') posts.push(new URL(r.url()).pathname.split('/library/')[1]); });
  await p.locator(order + ' .lib-key').dblclick(); await p.waitForSelector('text=Заказана вся книга'); assert.deepEqual(posts, [`books/${B.sha}/order`]);
  await p.click(order + ' a:has-text("Все части")'); await p.waitForSelector('.lib-course-card .lib-bar'); assert.match(await p.textContent('.lib-course-card'), /Готово частей: 0 · 0 %/);
  const first = await srv.make(ask, { skip: [0, 3] }); assert.equal(first.lines[0].page, 1, 'from the very first page');
  await back(); await p.waitForSelector('.lib-part[data-status="ready"]'); assert.match(await p.textContent('.lib-course-card'), /Читать часть 1/);
  const second = (await ask('/next')).order; await back(); await p.waitForFunction(() => /Сейчас dot делает: с\. \d+–\d+/.test(document.querySelector('.lib-course-card').textContent));
  assert.equal(await p.locator('.lib-part').count(), 2); await fits(p, 'course'); await shot(p, engine + '-31-course');
  await ask(`/${second.order_id}/fail`, { reason: 'Страница не открывается' }); await back(); await p.waitForSelector('text=Страница не открывается'); await shot(p, engine + '-32-failed');
  await p.click('.lib-part[data-status="failed"] button'); await p.waitForSelector('.lib-part[data-status="queued"]');
  await p.click('text=Пропущено строк: 2'); await p.waitForSelector('dialog >> text=Колонтитул повторяется'); await fits(p, 'left out'); await shot(p, engine + '-33-left-out');
  await p.click('dialog >> text=Всё равно сделать'); await p.waitForFunction(() => document.querySelectorAll('.lib-part').length === 3); assert.equal(await p.locator('text=Пропущено строк').count(), 0);
  await p.click('text=Остановить'); await p.waitForSelector('text=Продолжить'); assert.equal(await p.locator('text=Пропущено строк: 2').count(), 1, 'withdrawn lines are listed again'); assert.equal((await ask('/next')).order, null, 'stopped'); await p.click('text=Продолжить'); await p.waitForSelector('text=Заказана вся книга');
  while (await srv.make(ask)); await back(); await p.waitForSelector('text=Всё заказанное готово'); assert.match(await p.textContent('.lib-course-card'), /100 %/);
  // «Исправить урок» at a part: asked, taken back, asked again, and dot finds nothing wrong
  const row = `.lib-part[data-part="${first.order_id}"] `; await p.click(row + '.lib-fix-line >> text=Исправить урок'); await p.fill('dialog textarea', 'Проверь имена'); await fits(p, 'correction'); await shot(p, engine + '-33-correction');
  await p.click('dialog .lib-key'); await p.waitForSelector(row + '>> text=Исправление ждёт dot'); await p.click(row + '.lib-fix-line >> text=Исправить урок'); await p.click('dialog >> text=Отменить исправление'); await p.waitForFunction(r => !document.querySelector(r + '.lib-fix-line small'), row);
  await p.click(row + '.lib-fix-line >> text=Исправить урок'); await p.click('dialog .lib-key'); await p.waitForSelector(row + '>> text=Исправление ждёт dot'); const fixed = await srv.correct(ask, '', 'Всё сверено, ошибок нет'); assert.equal(fixed.order_id, first.order_id);
  await back(); await p.waitForSelector(row + '>> text=Проверено, ошибок нет'); assert.match(await p.textContent('.lib-course-card'), /100 %/); await p.click(row + '.lib-fix-line >> text=Исправить урок'); await p.waitForSelector('dialog >> text=Всё сверено, ошибок нет'); await fits(p, 'corrected'); await shot(p, engine + '-33-corrected'); await p.keyboard.press('Escape');
  await p.goto(url('')); await p.waitForSelector(`[data-course="${B.sha}"]`); await p.locator(`[data-course="${B.sha}"]`).scrollIntoViewIfNeeded(); await shot(p, engine + '-34-home');
  // only some pages of another book, the open one is offered
  await p.goto(url('b/' + C.sha + '/2')); await p.waitForSelector(order + ' .lib-key'); await p.click('text=Только страницы…');
  assert.equal(await p.inputValue('dialog input >> nth=0'), '3'); await p.fill('dialog input >> nth=1', '4'); await p.waitForSelector('dialog >> text=/^строк: \\d+$/'); await fits(p, 'pages'); await shot(p, engine + '-35-pages');
  await p.click('dialog .lib-key'); await p.waitForSelector('text=Страницы заказаны'); const pages = await srv.make(ask); assert.deepEqual([...new Set(pages.lines.map(l => l.page))], [3, 4]); assert.equal((await ask('/next')).order, null);
  await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); await p.waitForSelector(order + ' a:has-text("Читать часть 1")'); await p.waitForSelector('text=Сделать всю книгу'); await fits(p, 'pages ready'); await shot(p, engine + '-36-pages-ready');
  await context.close();
}
// A very long book: 384 parts, few rows on the screen at a time.
async function parts(browser, engine) {
  for (const [width, lang, theme] of engine === 'webkit' ? [[390, 'ru', 'light']] : [[380, 'he', 'dark'], [1280, 'ru', 'light']]) {
    const { p, context } = await device(browser, { width, lang, theme }), id = n => 'ao_' + String(n).padStart(24, '0');
    const all = Array.from({ length: 384 }, (_, i) => ({ orderId: id(i), number: i + 1, status: i < 120 ? 'ready' : 'queued', chapter: 'פרק ' + (1 + i % 9), from: i * 12 + 1, to: i * 12 + 12, rows: 90, fixed: i % 7, progress: i < 70 ? 100 : 0 }));
    await p.route('**/api/me/library/study/*', r => r.fulfill({ json: { ok: true, course: { status: 'active', scope: 'book', title: 'Очень длинная книга с названием на две строки экрана телефона', author: '', here: true, rows: 47025, percent: 31, days: 9, lookAt: null, waiting: [], reading: { orderId: id(69), row: 90 }, parts: all, skipped: [{ orderId: id(75), index: 0, reason: 'Колонтитул', from: 900, to: 912, lines: 12 }] } } }));
    await p.goto(srv.base + '/knowledge.html#c/' + 'b'.repeat(64)); await p.waitForSelector('.lib-part');
    const drawn = () => p.locator('.lib-part').count(); assert.ok(await drawn() <= 80, 'rows ' + await drawn()); assert.equal(await p.getAttribute('.lib-part', 'data-part'), id(50), 'the group being read is open');
    assert.match(await p.getAttribute('.lib-course-card .lib-key', 'href'), new RegExp(id(70))); await fits(p, 'parts ' + lang); await shot(p, `${engine}-37-parts-${width}-${lang}`);
    await p.locator('.lib-part-group > button').last().click(); assert.equal(await p.getAttribute('.lib-part', 'data-part'), id(350)); assert.ok(await drawn() <= 80);
    assert.ok(await p.evaluate(() => { const r = document.querySelector('.lib-part').getBoundingClientRect(); return r.top >= 0 && r.top < innerHeight; }), 'the opened group is on the screen');
    await context.close();
  }
}

// The look to the end: the number becomes exact, better pages wait for a press and move nothing.
async function whole(browser, engine) {
  const { p, context } = await device(browser, { width: 390 }); let turn = 0, done = false; const asked = [];
  const hit = (n, title) => ({ sha: sha('whole' + n), places: 1, star: false, tags: [], title, titleRu: '', author: '', authorRu: '', n, snippet: 'מילה ' + n, mark: [0, 4], start: 0, end: 4, field: 'text' });
  await p.route('**/api/me/library/search', async r => {
    const b = r.request().postDataJSON(); asked.push(b); let body;
    if (b.more) { turn++; await new Promise(ok => setTimeout(ok, 400)); done = turn > 1; body = { hits: [], total: done ? 5000 : 3000, exact: done, better: done ? 2 : 0, done }; }
    else body = { total: done ? 5000 : 900, exact: done, hits: Array.from({ length: 25 }, (_, i) => hit(b.offset + i, (done && !b.offset ? 'טוב ' : 'ראשון ') + (b.offset + i))) };
    await r.fulfill({ json: body });
  });
  await p.goto(srv.base + '/knowledge.html'); await home(p); await p.fill('.lib-search input', 'קונה'); await p.press('.lib-search input', 'Enter'); await p.waitForSelector('.lib-line');
  await p.waitForFunction(() => /Досматриваю… книг уже: 3.000/.test(document.querySelector('.lib-status').textContent));
  const place = () => p.evaluate(() => document.querySelectorAll('.lib-line')[3].getBoundingClientRect().top), before = await place();
  await p.waitForSelector('.lib-better:not([hidden])'); assert.match(await p.textContent('.lib-status'), /^Книг: 5.000$/); assert.equal(await place(), before);
  assert.ok(await p.evaluate(() => { const r = document.querySelector('.lib-better').getBoundingClientRect(); return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('.lib-better'); }), 'the button can be pressed');
  await fits(p, 'whole'); await shot(p, engine + '-27-better');
  await p.click('text=Показать ещё'); await p.waitForFunction(() => document.querySelectorAll('.lib-line').length === 50); assert.equal(asked.at(-1).offset, 25);
  await p.click('.lib-better'); await p.waitForFunction(() => /טוב 0/.test(document.querySelector('.lib-line').textContent)); assert.equal(await p.locator('.lib-line').count(), 25); assert.equal(await p.isVisible('.lib-better'), false);
  const calls = asked.length; await p.waitForTimeout(700); assert.equal(asked.length, calls, 'nothing is asked after the end');
  await context.close();
}

// Filter, ★, tags, everything found at once, own shelves: one person's whole way, and what another person sees.
async function shelves(browser, engine) {
  const small = engine === 'webkit' ? 390 : 380, { p, context, user } = await device(browser, { width: small, who: 'smokeShelves' + engine, agreed: true });
  const mine = books().map((b, i) => ({ ...b, meta: { ...b.meta, section: ['industry', 'society', 'other'][i % 3], year: String(2008 + i), description: i === 3 ? 'Книга о плотинах' : '' } }));
  await srv.fill(context, user.csrf, mine);
  const at = s => srv.base + '/knowledge.html' + s, lines = () => p.locator('.lib-item').count(), status = text => p.waitForFunction(x => document.querySelector('.lib-status')?.textContent.replace(/\s/g, ' ') === x, text), toast = text => p.waitForFunction(x => { const e = document.getElementById('libToast'); return !e.hidden && e.textContent.includes(x); }, text);
  const heads = () => p.evaluate(() => [...document.querySelectorAll('.lib-home .lib-shelf h2 bdi')].map(b => b.textContent)), closed = () => p.waitForFunction(() => !document.querySelector('dialog'));
  await p.goto(at('')); await home(p); await p.click('.lib-ask .lib-filter-key'); await p.waitForSelector('.lib-sheet .lib-pick');
  await p.click('[data-key="section-industry"]'); await p.waitForFunction(() => document.querySelector('[data-key="section-industry"]').getAttribute('aria-pressed') === 'true');
  await p.fill('.lib-years input >> nth=0', '2010'); await p.press('.lib-years input >> nth=0', 'Tab'); await p.waitForFunction(() => /: 4$/.test(document.querySelector('.lib-sheet-foot').textContent)); await fits(p, engine + ' sheet'); await shot(p, engine + '-40-filter');
  await p.click('.lib-sheet-foot button'); await closed(); await status('Книг: 4'); assert.equal(await lines(), 4); assert.match(p.url(), /#f\/about=industry&from=2010$/); await fits(p, engine + ' list');
  await p.goBack(); await status('Книг: 15'); await p.goForward(); await status('Книг: 4');   // the whole sheet is one step
  // ★ and a tag travel between the list, the open book and another visit
  const first = p.locator('.lib-item').first(); await first.locator('.lib-star').click(); await p.waitForFunction(() => document.querySelector('.lib-item .lib-star[aria-pressed="true"]')); await p.waitForResponse(r => r.url().endsWith('/tags')).catch(() => {});
  const y = await p.evaluate(() => { scrollTo(0, 60); return scrollY; });
  await first.locator('.lib-line').click(); await p.waitForSelector('.lib-page p'); await p.click('.lib-reader-tools .lib-icon'); await p.waitForSelector('dialog .lib-star[aria-pressed="true"]'); await fits(p, engine + ' book menu'); await shot(p, engine + '-41-book-menu');
  await p.click('dialog >> text=Добавить теги'); await p.fill('dialog input', ' Вода '); await p.press('dialog input', 'Enter'); await p.waitForSelector('dialog .lib-pick[aria-pressed="true"]'); await fits(p, engine + ' tags'); await p.click('dialog .lib-icon'); await closed();
  await p.click('.lib-reader-head > .lib-icon'); await p.waitForSelector('.lib-list-page'); assert.equal(await lines(), 4, 'the same list, not asked again'); assert.match(await first.textContent(), /#Вода/); assert.ok(Math.abs(await p.evaluate(() => scrollY) - y) < 3, 'the same place');
  await p.reload(); await status('Книг: 4'); assert.equal(await first.locator('.lib-star').getAttribute('aria-pressed'), 'true');
  // everything found: one press, taken back, done again; the number is known before
  const all = async () => { await p.click('text=Отметить все'); await p.waitForFunction(() => /\(4\)/.test(document.querySelector('dialog h2').textContent)); await p.click('dialog .lib-pick >> text=#Вода'); await fits(p, engine + ' all'); await p.click('dialog >> text="Отметить"'); await toast('Отмечено книг: 3'); await closed(); await p.waitForFunction(() => document.querySelectorAll('.lib-tags').length === 4); };
  await all(); await shot(p, engine + '-42-marked'); await fits(p, engine + ' toast'); await p.click('.lib-toast-key'); await toast('Отменено'); await p.waitForFunction(() => document.querySelectorAll('.lib-tags').length === 1); await all();
  // no network: the star says so and stays as it was
  await context.route('**/books/*/tags', r => r.abort()); const last = p.locator('.lib-item').last().locator('.lib-star'); await last.click(); await toast('Нужен интернет'); assert.equal(await last.getAttribute('aria-pressed'), 'false'); await context.unroute('**/books/*/tags');
  // an own shelf
  await p.click('text=Сохранить как полку'); assert.equal(await p.inputValue('dialog input'), 'Промышленность · с 2010 года'); await p.fill('dialog input', 'Завод'); await p.press('dialog input', 'Enter'); await closed(); await p.waitForFunction(() => document.querySelector('.lib-list-title h2')?.textContent === 'Завод');
  await p.goto(at('#q/' + encodeURIComponent('плотинах'))); await p.waitForSelector('.lib-from'); await p.waitForFunction(() => /^Книг: 1/.test(document.querySelector('.lib-status').textContent)); await p.click('text=Сохранить как полку'); await p.press('dialog input', 'Enter'); await closed();
  await p.goto(at('#')); await home(p); assert.deepEqual(await heads(), ['★ Избранное', 'Завод', '«плотинах»']); await fits(p, engine + ' own'); await shot(p, engine + '-43-own');
  assert.equal(await p.evaluate(() => document.querySelector('.lib-home .lib-shelf h2').textContent), '★ Избранное1', 'own shelves stand before the others');
  const menu = async (name, item) => { await p.click(`[aria-label="Изменить полку «${name}»"]`); await p.click(`dialog >> text="${item}"`); };
  await menu('«плотинах»', 'Выше'); await p.waitForFunction(() => document.querySelectorAll('.lib-home .lib-shelf h2 bdi')[1].textContent === '«плотинах»');
  await menu('Завод', 'Переименовать'); await p.fill('dialog input', 'Заводы'); await p.press('dialog input', 'Enter'); await closed(); await p.waitForFunction(() => document.querySelectorAll('.lib-home .lib-shelf h2 bdi')[2].textContent === 'Заводы');
  await p.click('.lib-shelf h2 a:has-text("Заводы")'); await status('Книг: 4'); await p.click('.lib-chosen-one >> nth=1'); await status('Книг: 5'); await p.click('text=Обновить полку'); await toast('Полка обновлена');
  await p.goto(at('#')); await home(p); await p.waitForFunction(() => /Заводы5/.test(document.querySelector('.lib-home').textContent));
  await menu('Заводы', 'Удалить полку'); await toast('Полка удалена'); assert.deepEqual(await heads(), ['★ Избранное', '«плотинах»']); await p.click('.lib-toast-key'); await p.waitForFunction(() => document.querySelectorAll('.lib-home .lib-shelf h2 bdi').length === 3); assert.deepEqual(await heads(), ['★ Избранное', '«плотинах»', 'Заводы']);
  // the places of one book open under it and lead to the page
  await p.goto(at('#q/' + encodeURIComponent('קונה'))); await p.waitForSelector('.lib-more-places button'); await p.click('.lib-more-places button'); await p.waitForSelector('.lib-place'); await fits(p, engine + ' places'); await shot(p, engine + '-44-places');
  assert.match(await p.textContent('.lib-place'), /^с\. \d/); await p.click('.lib-place >> nth=1'); await p.waitForSelector('.lib-page mark');
  await p.click('.lib-reader-head > .lib-icon'); await p.waitForSelector('.lib-place'); assert.match(p.url(), /#f\/q=/);
  // the list of all tags
  await p.click('.lib-tag-key'); await p.click('dialog >> text=Все теги'); await p.waitForSelector('.lib-tag-row'); await fits(p, engine + ' all tags'); await shot(p, engine + '-45-all-tags'); await p.fill('.lib-tag-row input', 'Реки'); await p.press('.lib-tag-row input', 'Enter'); await p.waitForFunction(() => [...document.querySelectorAll('.lib-tags')].some(x => x.textContent === '#Реки'));
  // words typed while the numbers of the filter are still on their way are not lost, nor is the focus of the order
  await context.route('**/books/list', async r => { await new Promise(ok => setTimeout(ok, 700)); await r.continue(); });
  const slow = await context.newPage(); await slow.goto(at('#f/')); await slow.waitForSelector('.lib-page-head input'); await slow.fill('.lib-page-head input', 'מים'); await slow.focus('.lib-list-tools select'); await slow.waitForSelector('.lib-item');
  assert.equal(await slow.inputValue('.lib-page-head input'), 'מים'); assert.equal(await slow.evaluate(() => document.activeElement.tagName), 'SELECT'); await slow.close(); await context.unroute('**/books/list');
  // a wide screen: the filter stands beside the list and works from the keyboard without losing its place
  const wide = await context.newPage(); await wide.setViewportSize({ width: 1280, height: 800 }); await wide.goto(at('#f/')); await wide.waitForSelector('.lib-side [data-key="section-society"]'); await wide.focus('[data-key="section-society"]'); await wide.keyboard.press('Enter');
  await wide.waitForFunction(() => /: 5$/.test(document.querySelector('.lib-status').textContent) && document.activeElement?.dataset.key === 'section-society'); await fits(wide, engine + ' wide'); await shot(wide, engine + '-46-wide'); await wide.close();
  const other = await device(browser, { who: 'smokeNeighbour' + engine, agreed: true }); await srv.fill(other.context, other.user.csrf, mine.slice(0, 2)); await other.p.goto(at('#f/')); await other.p.waitForSelector('.lib-item'); assert.equal(await other.p.locator('.lib-tags, .lib-star[aria-pressed="true"]').count(), 0); await other.p.goto(at('#')); await home(other.p); assert.equal(await other.p.locator('.lib-shelf-more').count(), 0);
  await other.context.close(); await context.close();
}

// Finds: saved from a search, from a selection and as a page; found again, copied, noted, removed and brought back.
async function finds(browser, engine) {
  const small = engine === 'webkit' ? 390 : 380, { p, context, user } = await device(browser, { width: small, who: 'smokeFinds' + engine, agreed: true }), at = s => srv.base + '/knowledge.html' + s;
  const epub = own('finds-epub', 'epub', 'Книга-файл'); await srv.fill(context, user.csrf, [list[0], list[1], epub]);
  if (engine === 'chromium') await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const toast = text => p.waitForFunction(x => { const e = document.getElementById('libToast'); return !e.hidden && e.textContent.includes(x); }, text), closed = () => p.waitForFunction(() => !document.querySelector('dialog')), mark = () => p.evaluate(() => [...document.querySelectorAll('.lib-page mark')].map(m => m.textContent).join(' '));
  await p.goto(at('#q/' + encodeURIComponent('קונה'))); await p.waitForSelector('.lib-item .lib-save'); await p.click('.lib-item .lib-save'); await toast('Сохранено в «Находках»'); await fits(p, engine + ' save');
  await p.click('.lib-toast-key'); await p.fill('dialog textarea', 'Про покупателя'); await p.click('dialog button[type=submit]'); await closed();
  await p.click('.lib-item .lib-save'); await toast('уже сохранено');
  // a selection inside one paragraph, then one that runs over two; the words of the page are wrapped after the first tap
  await p.goto(at('#b/' + list[1].sha + '/0')); await p.waitForSelector('.lib-page .lib-s');
  const select = (from, to, a, b) => p.evaluate(([from, to, a, b]) => { const s = [...document.querySelectorAll('.lib-page .lib-s')], point = (span, n) => { const w = document.createTreeWalker(span, 4); let x, left = n; while ((x = w.nextNode())) { if (left <= x.data.length) return [x, left]; left -= x.data.length; } }; const r = document.createRange(); r.setStart(...point(s[from], a)); r.setEnd(...point(s[to < 0 ? s.length + to : to], b)); getSelection().removeAllRanges(); getSelection().addRange(r); return getSelection().toString(); }, [from, to, a, b]);
  const inside = (await select(1, 1, 7, 20)).trim(); await p.waitForSelector('.lib-keep:not([hidden])'); await fits(p, engine + ' selection'); await shot(p, engine + '-50-selection'); await p.click('.lib-keep'); await toast('Сохранено'); await p.waitForSelector('.lib-keep', { state: 'hidden' });
  await select(0, 2, 2, 9); await p.waitForSelector('.lib-keep:not([hidden])'); await p.click('.lib-keep'); await toast('Сохранено');
  await p.click('.lib-turn >> nth=1'); await p.waitForFunction(() => /עמוד 2 /.test(document.querySelector('.lib-page p').textContent)); await p.click('.lib-reader-tools .lib-icon'); await p.click('dialog >> text=Сохранить эту страницу'); await toast('Сохранено');
  await p.goto(at('#b/' + epub.sha + '/0')); await p.waitForFunction(() => document.querySelector('.lib-reader-head')?.textContent.includes('Книга-файл') && document.querySelector('.lib-page .lib-s')); await select(0, -1, 3, 4); await p.waitForSelector('.lib-keep:not([hidden])'); await p.click('.lib-keep'); await toast('Сохранено');
  // the first screen shows the last three; a press opens the place
  await p.goto(at('#')); await p.waitForSelector('.lib-finds .lib-kept'); assert.equal(await p.isVisible('.lib-ask .lib-find'), false, 'the search key is the keyboard here'); assert.equal(await p.locator('.lib-finds .lib-kept').count(), 3); await fits(p, engine + ' home finds'); await p.evaluate(() => { document.getElementById('libToast').hidden = true; document.querySelector('.lib-finds').scrollIntoView({ block: 'center' }); }); await shot(p, engine + '-51-home-finds');
  await p.click('.lib-finds h2 a'); await p.waitForFunction(() => document.querySelector('.lib-status')?.textContent === 'Находок: 5'); await fits(p, engine + ' finds'); await shot(p, engine + '-52-finds');
  const quote = f => p.locator('.lib-kept').filter({ has: p.locator('.lib-kept-quote').getByText(f, { exact: true }) }), clean = s => s.replace(/\s+/g, ' ').trim();
  await quote(inside).click(); await p.waitForSelector('.lib-page mark'); assert.equal(clean(await mark()), clean(inside)); await p.click('.lib-reader-head > .lib-icon'); await p.waitForSelector('.lib-kept-box'); assert.match(p.url(), /#finds$/);
  await p.fill('.lib-finds-page input', 'покупат'); await p.waitForFunction(() => document.querySelectorAll('.lib-kept-box').length === 1); await p.click('.lib-kept'); await p.waitForSelector('.lib-page mark'); await p.click('.lib-reader-head > .lib-icon'); await p.waitForSelector('.lib-kept-box'); assert.equal(await p.inputValue('.lib-finds-page input'), 'покупат'); assert.equal(await p.locator('.lib-kept-box').count(), 1);
  let free; const held = new Promise(ok => { free = ok; }); await p.route('**/finds/*/place', async r => { await held; await r.continue().catch(() => {}); }); await p.click('.lib-kept'); await p.waitForFunction(() => location.hash.startsWith('#n/')); await p.evaluate(() => { location.hash = ''; }); await p.waitForSelector('.lib-finds'); free(); await p.waitForTimeout(600); assert.equal(await p.evaluate(() => location.hash), ''); await p.unroute('**/finds/*/place'); await p.goto(at('#finds')); await p.waitForSelector('.lib-kept-box');
  await p.fill('.lib-finds-page input', 'покупат'); await p.waitForFunction(() => document.querySelectorAll('.lib-kept-box').length === 1); assert.match(await p.textContent('.lib-kept'), /Про покупателя/); await p.fill('.lib-finds-page input', ''); await p.waitForFunction(() => document.querySelectorAll('.lib-kept-box').length === 5);
  await p.selectOption('.lib-list-tools select >> nth=0', list[1].sha); await p.waitForFunction(() => document.querySelectorAll('.lib-kept-box').length === 3);
  const box = p.locator('.lib-kept-box').filter({ has: quote(inside) }); await box.locator('button').click(); await fits(p, engine + ' find menu'); await p.click('dialog >> text=Скопировать с источником');
  if (engine === 'chromium') { await toast('Скопировано'); assert.match(await p.evaluate(() => navigator.clipboard.readText()), /^«[^»]+»\r?\n.*התחלה, 2008, с\. 1$/); } else { await p.waitForFunction(() => document.querySelector('.lib-copy') || /Скопировано/.test(document.getElementById('libToast').textContent)); if (await p.locator('dialog .lib-icon').count()) await p.click('dialog .lib-icon'); await closed(); }
  await box.locator('button').click(); await p.click('dialog >> text=Удалить находку'); await toast('Находка удалена'); await p.waitForFunction(() => document.querySelectorAll('.lib-kept-box').length === 2); await p.click('.lib-toast-key'); await p.waitForFunction(() => document.querySelectorAll('.lib-kept-box').length === 3);
  await context.close();
}

// The computer's line: how many files have come, when it was last heard, what lies outside the catalogue.
async function computer(browser, engine) {
  const { p, context } = await device(browser, { width: 390 });
  const say = async originals => {
    await p.unroute('**/api/me/library/home').catch(() => {}); await p.goto('about:blank'); await p.goto(srv.base + '/knowledge.html'); await home(p);
    await p.route('**/api/me/library/home', async r => { const a = await r.fetch({ headers: { ...r.request().headers(), 'if-none-match': '' } }); await r.fulfill({ response: a, json: { ...await a.json(), originals } }); });
    await p.click('#libTools .lib-icon:last-child'); await p.click('dialog >> text=Книги с компьютера'); await p.waitForSelector('.lib-device, .lib-files');
    return p.textContent('dialog[open]');
  };
  const near = new Date(Date.now() - 3600e3).toISOString(), long = new Date(Date.now() - 9 * 864e5).toISOString();
  const now = (await say({ ready: 3120, total: 6503, seenAt: near, unlisted: 1428 })).replace(/\s/g, ' ');
  assert.match(now, /Оригиналы: 3 120 из 6 503/); assert.match(now, /Был на связи/); assert.match(now, /вне каталога: 1 428/); assert.doesNotMatch(now, /давно/); await fits(p, 'computer'); await shot(p, engine + '-26-computer');
  assert.match(await say({ ready: 6503, total: 6503, seenAt: long, unlisted: 0 }), /давно не выходил на связь/); assert.doesNotMatch(await p.textContent('dialog[open]'), /вне каталога/);
  assert.doesNotMatch(await say(null), /Оригиналы/);
  await context.close();
}

async function doors(browser, engine) {
  const guest = await device(browser, { who: null });
  await guest.p.goto(srv.base + '/knowledge.html#connect=' + 'a'.repeat(64) + '&name=' + encodeURIComponent('Стол'));
  assert.match(await guest.p.getAttribute('.lib-empty .lib-key', 'href'), /^\/api\/auth\/google\/start\?return=/);
  await fits(guest.p, 'guest'); await shot(guest.p, engine + '-8-guest'); await guest.context.close();

  const fresh = await device(browser, { who: 'smokeC' + engine });
  await fresh.p.goto(srv.base + '/knowledge.html'); await fresh.p.waitForSelector('.lib-empty');
  assert.match(await fresh.p.textContent('.lib-empty'), /хранение текстов/i); await shot(fresh.p, engine + '-9-consent');
  await fresh.p.click('.lib-empty .lib-key'); await fresh.p.waitForFunction(() => /Соберите свои книги/.test(document.querySelector('.lib-empty').textContent));
  await fits(fresh.p, 'empty'); await shot(fresh.p, engine + '-10-empty'); await fresh.context.close();

  const { p, context } = await device(browser, { width: 1280 });
  await p.goto(srv.base + '/knowledge.html#connect=' + 'b'.repeat(64) + '&name=' + encodeURIComponent('Рабочий стол'));
  await p.waitForSelector('.lib-empty'); assert.match(await p.textContent('.lib-empty'), /Рабочий стол/); await shot(p, engine + '-11-connect');
  await p.click('.lib-empty .lib-key'); await p.waitForFunction(() => /Готово/.test(document.querySelector('.lib-empty').textContent));
  await p.click('.lib-empty button'); await home(p);
  await p.click('#libTools .lib-icon'); await fits(p, 'menu'); await shot(p, engine + '-12-menu');
  assert.equal(await p.getAttribute('dialog a', 'href'), '/knowledge-classic.html');
  await context.close();
}

async function main() {
  srv = await start();
  for (const [url, policy] of Object.entries(POLICY)) assert.equal((await fetch(srv.base + url)).headers.get('content-security-policy'), policy, url);
  await Promise.all(engines.map(async engine => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      if (engine === engines[0]) { const c = await browser.newContext(); const who = await srv.owner(c); await srv.consent(c, who.csrf); await srv.fill(c, who.csrf, [...list, S, U, L]); await srv.originals(c, who.csrf, [S, U], { unlisted: 1428 }); await c.close(); ready(); }
      await filled;
      const run = async (name, step) => { if (only && !only.includes(name)) return; const at = Date.now(); try { await step(browser, engine); console.log('ok', engine, name, Date.now() - at + ' ms'); } catch (e) { problems.push(`${engine} ${name}: ${e.message.slice(0, 500)} ${e.stack.split('\n').find(l => l.includes('my-library-smoke')) || ''}`); } };
      // Reading places belong to one account, so the two engines take turns at the step that moves them.
      await Promise.all([run('looks', looks), run('word', word), run('doors', doors), run('update', update), run('computer', computer), run('whole', whole), run('shelves', shelves), run('finds', finds), run('installed', installed), run('order', order), run('course', course), run('parts', parts), run('away', away), run('rules', rules), places = places.then(() => run('reading', reading)).then(() => run('original', original))]);
    } finally { await browser.close(); }
  }));
  if (problems.length) throw Error([...new Set(problems)].join('\n'));
  console.log('PASS: library shelves, search, reading, words, offline, another person; ' + engines.join(', '));
}
let places = Promise.resolve(), ready; const filled = new Promise(ok => { ready = ok; });
main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(() => srv?.stop());
