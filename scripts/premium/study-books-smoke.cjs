'use strict';
// Study books in the Reading Room and in the Studio: real browsers, a disposable server, a book made part by part as dot makes it.
// LP_STUDY_SHOTS=<folder> also saves pictures. LP_STUDY_ENGINES=chromium,webkit  LP_STUDY_ONLY=room,studio,...
const assert = require('node:assert/strict'), path = require('node:path'), fs = require('node:fs'), playwright = require('playwright');
const { start, books, sha, H } = require('./my-library-fixture.cjs');
const shots = process.env.LP_STUDY_SHOTS, engines = (process.env.LP_STUDY_ENGINES || 'chromium,webkit').split(','), only = process.env.LP_STUDY_ONLY?.split(','), problems = [];
const PARTS = 12, HE = H.split('. ')[0];
// Twelve parts: every chapter is long enough to be a part of its own.
const bookOf = id => ({ sha: sha(id), meta: { title: 'ספר לימוד', titleRu: 'Книга для учёбы', author: 'פלוני', authorRu: 'Имярек', kind: 'Книга', format: 'pdf' },
  pages: Array.from({ length: PARTS * 5 }, (_, n) => ({ n, anchor: `pdf:${n + 1}`, printed: String(n + 1), chapter: n % 5 ? null : `פרק ${n / 5 + 1}`, needsOcr: false, ocr: false,
    text: Array.from({ length: 18 }, (_, i) => `${HE} ${n + 1} ${i + 1}.`).join('\n\n') })) });
let srv; const made = {};

async function device(browser, { width = 380, height = 780, lang = 'ru', theme = 'light', who = 'owner' } = {}) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: width < 600, serviceWorkers: 'block' });
  if (who === 'owner') await srv.owner(context); else if (who) await srv.learner(context, who);
  await context.addInitScript(({ lang, theme }) => { if (location.protocol === 'about:') return; localStorage.setItem('app.locale', lang); localStorage.setItem('appTheme_v1', theme); localStorage.setItem('onboardingSeen_v1', '1'); }, { lang, theme });
  context.setDefaultTimeout(20000);
  const p = await context.newPage();
  p.on('pageerror', e => { if (!/access control checks/.test(e.message)) problems.push('error ' + e.message.slice(0, 200)); });
  return { p, context };
}
const shot = async (p, name) => { if (shots) { fs.mkdirSync(shots, { recursive: true }); await p.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' }); } };
async function fits(p, name) {
  const r = await p.evaluate(() => ({ wide: document.documentElement.scrollWidth - document.documentElement.clientWidth, small: [...document.querySelectorAll('.study-books button, .study-books a, .study-dialog button, .study-dialog a')].filter(b => b.getClientRects().length)
    .map(b => [b.textContent.slice(0, 20), Math.round(b.getBoundingClientRect().width), Math.round(b.getBoundingClientRect().height)]).filter(x => x[1] < 43 || x[2] < 43) }));
  if (r.wide > 0) problems.push(`${name}: wider than the screen by ${r.wide}`);
  if (r.small.length) problems.push(`${name}: small targets ${JSON.stringify(r.small.slice(0, 4))}`);
}
const table = p => p.waitForSelector('#roomReaderTable tr[data-row-idx]');
const q = (p, sql) => p.evaluate(sql => window.__localDB.dbQuery(sql, []), sql);

// The corpus in the Room: books, parts in order, reading, the next part that was not on the device, the place on another device.
async function room(browser, engine) {
  const { p, context } = await device(browser), { book, ids } = made[engine], other = (await device(browser, { who: 'reader-' + engine }));
  await p.goto(srv.base + '/library.html'); await p.click('[data-corpus="studybooks"]'); await p.waitForSelector(`[data-book="${book.sha}"]`); await fits(p, 'books'); await shot(p, engine + '-1-books');
  await p.fill('.study-find', 'нет такой'); await p.waitForSelector('text=Ничего не найдено'); await p.fill('.study-find', 'учёбы');
  await p.click(`[data-book="${book.sha}"]`); await p.waitForSelector('[data-part]');
  assert.deepEqual(await p.$$eval('[data-part]', x => x.map(e => e.dataset.part)), ids); await fits(p, 'parts'); await shot(p, engine + '-2-parts');
  assert.match(p.url(), new RegExp('room=studybooks&bk=' + book.sha)); await p.reload(); await p.waitForSelector('[data-part]');
  await p.click(`[data-part="${ids[2]}"]`); await table(p); assert.match(await p.textContent('#roomPartBar'), /Часть 3 из 12/); assert.match(p.url(), new RegExp('study_book=' + ids[2])); await shot(p, engine + '-3-reading');
  // only the corrected row carries a mark; without a network there is no picture of the page
  await p.waitForSelector('.study-mark'); assert.equal(await p.locator('.study-mark').count(), 1); assert.equal(await p.locator('tr.study-row-heading').count(), 1);
  await p.click('.study-mark'); await p.waitForFunction(() => document.querySelector('.study-page img')?.naturalWidth > 0); assert.match(await p.textContent('.study-dialog'), /Было в файле.*Что исправлено/s); await fits(p, 'mark'); await shot(p, engine + '-4-mark');
  assert.match(await p.getAttribute('.study-dialog a', 'href'), new RegExp(`#b/${book.sha}/\\d+$`)); await p.click('.study-dialog button');
  // "my texts" know nothing of it
  assert.equal((await p.evaluate(() => window.__localDB.listPersonalTextsPage({ limit: 5, sort: 'opened_desc' }))).matchedTotal, 0);
  // the next part, and one that never was on this device
  await p.click('#roomPartBar .room-part-next'); await p.waitForFunction(() => /Часть 4 из 12/.test(document.querySelector('#roomPartBar')?.textContent)); await table(p);
  await p.goto(srv.base + '/library.html?study_book=' + ids[8]); await table(p); await p.waitForFunction(() => /Часть 9 из 12/.test(document.querySelector('#roomPartBar')?.textContent));
  await p.evaluate(() => { const S = window.__localDB; return S.dbQuery("SELECT id FROM texts WHERE text_key=?", ['studybook:' + new URLSearchParams(location.search).get('study_book')]).then(r => S.setProgress(r[0].id, { last_row_idx: 40 })); });
  await p.waitForResponse(r => r.url().includes('/place') && r.ok());
  // another device opens where this one stopped
  const second = await device(browser); await second.p.goto(srv.base + '/library.html?study_book=' + ids[8]); await table(second.p);
  assert.equal((await q(second.p, "SELECT last_row_idx i FROM text_progress"))[0].i, 40); await second.p.waitForFunction(() => { const r = document.querySelector('#roomReaderTable tr[data-row-idx="40"]')?.getBoundingClientRect(); return r && r.top < innerHeight && r.bottom > 0; });
  await second.context.close();
  // back to the contents from the reader
  await p.click('#roomPartBar .room-part-toc'); await p.waitForSelector('[data-part]');
  // ★ and a tag at the open book, then the list: the star chooses, a reload keeps it, the library has the same marks
  const tag = 'вода ' + engine, line = `.study-line:has([data-book="${book.sha}"])`, saved = () => p.waitForResponse(r => r.url().endsWith('/tags') && r.request().method() === 'PUT' && r.ok());
  await Promise.all([saved(), p.click('.study-marks .study-star')]); await p.waitForSelector('.study-marks .study-star[aria-pressed="true"]');
  await p.click('.study-marks .study-back'); await p.fill('.study-dialog .study-find', tag); await Promise.all([saved(), p.click('.study-dialog form button')]); await p.waitForSelector('.study-dialog .study-chip[aria-pressed="true"]'); await fits(p, 'tags'); await shot(p, engine + '-9-tags');
  await p.click('.study-dialog-head button'); await p.waitForSelector(`.study-marks >> text=#${tag}`); await shot(p, engine + '-9-head');
  await p.click('.study-head .study-back'); await p.waitForSelector(line + ` >> text=#${tag}`); await p.click('.study-chips .study-chip'); await p.waitForSelector(line); await fits(p, 'starred'); await shot(p, engine + '-9-list');
  await p.reload(); await p.waitForSelector(line + ' .study-star[aria-pressed="true"]');
  const same = await (await context.request.get(srv.base + '/api/me/library/books/' + book.sha + '/lessons')).json(); assert.equal(same.ok, true);
  await context.setOffline(true); await p.click(line + ' .study-star'); await p.waitForSelector(line + ' >> text=/когда есть интернет/'); await p.waitForSelector(line + ' .study-star[aria-pressed="true"]'); await context.setOffline(false);
  await p.click(`[data-book="${book.sha}"]`); await p.waitForSelector('[data-part]');
  // without a network: what is here opens, the picture says why it is not
  await p.click(`[data-part="${ids[4]}"]`); await table(p); await p.waitForSelector('.study-mark'); await context.setOffline(true); await p.click('.study-mark'); await p.waitForSelector('.study-dialog >> text=Нужен интернет'); await context.setOffline(false);
  // another person and a guest see no such corpus
  await other.p.goto(srv.base + '/library.html'); await other.p.waitForSelector('[data-corpus="mytexts"]'); await other.p.waitForTimeout(1500); assert.equal(await other.p.locator('[data-corpus="studybooks"]').count(), 0);
  await other.p.goto(srv.base + '/library.html?study_book=' + ids[2]); await other.p.waitForSelector('text=/Часть недоступна/'); await other.context.close();
  const guest = await device(browser, { who: null }), asked = []; guest.p.on('request', r => { if (r.url().includes('/library/study')) asked.push(r.url()); });
  await guest.p.goto(srv.base + '/library.html'); await guest.p.waitForSelector('[data-corpus="mytexts"]'); await guest.p.waitForTimeout(1000); assert.equal(await guest.p.locator('[data-corpus="studybooks"]').count(), 0); assert.deepEqual(asked, []);
  await guest.context.close();
  // the same browser after signing out, and with another person signed in: nothing of the owner's books is shown or opens
  const textId = (await q(p, `SELECT id FROM texts WHERE text_key='studybook:${ids[4]}'`))[0].id; let tab = p;
  // a new tab opens the home, not the section that was open last
  const home = async () => { await tab.close(); tab = await context.newPage(); await tab.goto(srv.base + '/library.html'); await tab.waitForSelector('.learning-corpus-list [data-corpus="mytexts"]'); };
  await home(); await tab.waitForSelector('.learning-corpus-list [data-corpus="studybooks"]'); await tab.waitForSelector('#roomContent >> text=/Книга для учёбы/');
  const closed = async name => {
    await home(); await tab.waitForTimeout(1500); await shot(tab, `${engine}-8-${name}`);
    assert.equal(await tab.locator('[data-corpus="studybooks"]').count(), 0, name); assert.equal(await tab.locator('text=/Книга для учёбы/').count(), 0, name + ' sees the book');
    await tab.goto(srv.base + '/library.html?study_book=' + ids[4]); await tab.waitForSelector('text=/Часть недоступна/');
    assert.equal(await tab.evaluate(id => MaterialOpen.load(id, { localDb: window.__localDB }).then(r => r.reason), textId), 'notFound', name);
  };
  await tab.evaluate(() => CloudSync.logout()); await closed('signed-out');
  await srv.learner(context, 'same-browser-' + engine); await closed('another');
  await context.close();
}

async function studio(browser, engine) {
  const { p, context } = await device(browser, { width: engine === 'webkit' ? 390 : 1280 }), { book, ids } = made[engine];
  await p.goto(srv.base + '/index.html'); await p.waitForFunction(() => window.__localDB && window.v3LibraryOpen); await p.evaluate(() => v3LibraryOpen());
  await p.click('#studyBooksTab'); await p.waitForSelector(`.study-line:has([data-book="${book.sha}"]) .study-star`); await fits(p, 'studio books'); await shot(p, engine + '-5-studio-books'); await p.click(`[data-book="${book.sha}"]`); await p.waitForSelector('[data-part]'); assert.equal(await p.locator('[data-part]').count(), PARTS);
  assert.equal(await p.isVisible('.sc-shell'), false); await fits(p, 'studio'); await shot(p, engine + '-5-studio');
  await p.click(`[data-part="${ids[1]}"]`); await p.waitForFunction(() => document.querySelector('#v3LibraryModal').classList.contains('hidden') && document.querySelectorAll('#proTable tr[data-row-idx]').length > 20);
  // O-219: the text of a row is edited, the rows stay where they are; an ordinary text keeps all the buttons.
  await p.evaluate(() => tableEditModeEnter()); await p.waitForSelector('#tableEditRowsNote:visible', { state: 'attached' });
  const edit = await p.evaluate(() => { const before = currentTableData.map(r => r._v3_sentenceId).join(), shown = s => [...document.querySelectorAll(s)].filter(e => e.getClientRects().length).length;
    tableEditMoveRowByOne(0, 1); tableEditMoveRow(0, 1); tableEditAddRow(); tableEditDeleteRow(0);
    return { same: before === currentTableData.map(r => r._v3_sentenceId).join(), moves: shown('#tableEditAddBtn,.btn-up,.btn-down,.btn-del,.tbl-reorder-mobile-ctrls'), note: shown('#tableEditRowsNote') }; });
  assert.deepEqual(edit, { same: true, moves: 0, note: 1 }); await p.locator('#tableEditToolbar').scrollIntoViewIfNeeded(); await shot(p, engine + '-5-studio-edit'); await p.evaluate(() => tableEditModeExit(true));
  assert.equal(await p.evaluate(() => { const was = v3StudyPartId; v3StudyPartId = ''; tableEditModeEnter(); const n = [...document.querySelectorAll('#tableEditAddBtn,#proTable .btn-del')].filter(e => e.getClientRects().length).length; tableEditModeExit(true); v3StudyPartId = was; return n > 1; }), true);
  await p.evaluate(() => v3LibraryOpen()); await p.click('#myTextsTab'); await p.waitForSelector('.sc-shell'); await p.waitForTimeout(800); assert.deepEqual((await p.locator('#v3LibraryList .v3-lib-card').allTextContents()).filter(x => /учёбы|לימוד/.test(x)), [], 'a part is not among my texts');
  await context.close();
}

// 300 books and a book of 384 parts: few rows at a time; Hebrew, dark, a narrow phone.
async function many(browser, engine) {
  const { p, context } = await device(browser, { width: engine === 'webkit' ? 390 : 380, lang: 'he', theme: 'dark' }), id = n => 'ao_' + String(n).padStart(24, '0');
  const list = Array.from({ length: 300 }, (_, i) => ({ sha: sha('many' + i), title: 'ספר ' + (i + 1), titleRu: 'Книга ' + (i + 1), author: 'פלוני', authorRu: '', here: true, status: 'active', percent: i % 100, ready: i, rows: 90, failed: 0, reading: null, star: i % 50 === 0, tags: i % 3 ? [] : i % 2 ? ['מים'] : ['מים', 'תגית ארוכה מאוד של ספר ' + (i % 12)], opened: i % 7 ? null : '2026-12-' + String(10 + i % 20) }));
  await p.route('**/api/me/library/study', r => r.fulfill({ json: { ok: true, books: list } }));
  await p.route('**/api/me/library/study/*', r => r.fulfill({ json: { ok: true, course: { status: 'active', scope: 'book', title: 'ספר ארוך מאוד עם שם של שתי שורות על מסך הטלפון', here: true, percent: 31, waiting: [], skipped: [], reading: { orderId: id(69), row: 90 },
    parts: Array.from({ length: 384 }, (_, i) => ({ orderId: id(i), number: i + 1, status: i < 120 ? 'ready' : 'queued', chapter: 'פרק ' + (1 + i % 9), from: i * 12 + 1, to: i * 12 + 12, rows: 90, progress: i < 70 ? 100 : 0 })) } } }));
  await p.goto(srv.base + '/library.html#room=studybooks'); await p.waitForSelector('[data-book]'); assert.ok(await p.locator('.study-row').count() <= 80); await fits(p, 'many'); await shot(p, engine + '-6-many');
  await p.click('.study-chip[aria-expanded]'); await fits(p, 'many filter'); await shot(p, engine + '-6-many-filter'); const first = () => p.getAttribute('.study-row', 'data-book');
  await p.click('.study-chip:has-text("#מים")'); await p.click('.study-chips .study-chip >> nth=0'); await p.waitForFunction(() => document.querySelectorAll('.study-row').length === 2);
  await p.selectOption('.study-tools select', 'title'); assert.equal(await first(), list[0].sha); await p.click('.study-chip:has-text("#מים")'); await p.waitForFunction(() => document.querySelectorAll('.study-row').length === 6); await p.selectOption('.study-tools select', 'ready'); assert.equal(await first(), list[50].sha); await p.click('.study-chips .study-chip >> nth=0'); await p.selectOption('.study-tools select', 'recent');
  await p.click('[data-book]'); await p.waitForSelector('[data-part]'); assert.ok(await p.locator('.study-row').count() <= 80); assert.equal(await p.getAttribute('.study-row', 'data-part'), id(50)); await fits(p, 'long'); await shot(p, engine + '-7-long');
  await context.close();
}

// «Исправить урок»: asked from a row, read meanwhile, renewed by a press, taken back and asked again. One browser at a time: dot has one queue.
let dotTurn = Promise.resolve();
function fix(browser, engine) { return dotTurn = dotTurn.catch(() => {}).then(() => correction(browser, engine)); }
async function correction(browser, engine) {
  const { p, context } = await device(browser, engine === 'webkit' ? { width: 390, theme: 'dark' } : {}), { ids, ask } = made[engine], id = ids[6], ROW = 5;
  const line = text => p.waitForFunction(t => document.querySelector('#roomStudyLine')?.textContent.includes(t), text), back = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))), has = text => p.waitForFunction(t => document.querySelector('#roomReaderTable')?.textContent.includes(t), text);
  await p.goto(srv.base + '/library.html?study_book=' + id); await table(p); await line('Исправить урок'); await fits(p, 'line'); await shot(p, engine + '-10-line');
  await p.evaluate(async ({ id, row }) => { const D = window.__localDB, t = (await D.dbQuery("SELECT id FROM texts WHERE text_key=?", ['studybook:' + id]))[0].id, r = await D.getSentences(t); await D.upsertNote(t, r[row].id, 'моя заметка'); await D.setProgress(t, { last_row_idx: row }); }, { id, row: ROW });
  await p.waitForResponse(r => r.url().includes('/place') && r.ok()); await p.reload(); await table(p); await line('Исправить урок');
  await p.locator(`#roomReaderTable tr[data-row-idx="${ROW}"] td`).first().click(); await p.keyboard.press('Escape');
  await p.evaluate(() => document.querySelector('#roomStudyLine button').click()); await p.waitForSelector('.study-dialog textarea'); await p.fill('.study-dialog textarea', 'Имя переведено неверно');
  const at = await p.locator('.study-check input').count(); if (at) await p.check('.study-check input'); await fits(p, 'ask'); await shot(p, engine + '-11-ask');
  assert.equal(at, 1, 'the row is offered'); await p.click('.study-dialog .study-go'); await p.waitForSelector('.study-dialog >> text=Исправление ждёт dot'); await fits(p, 'waits'); await shot(p, engine + '-12-waits');
  await p.click('.study-dialog-head button'); await line('Исправление ждёт dot');
  const order = await srv.correct(ask, 'Исправленный перевод', 'Имя исправлено по странице книги', async () => { await back(); await line('dot исправляет урок'); });
  assert.equal(order.order_id, id); assert.equal(order.fix.wish, 'Имя переведено неверно'); assert.equal(order.fix.row, ROW);
  await back(); await line('Урок исправлен.'); assert.ok(!(await p.textContent('#roomReaderTable')).includes('Исправленный перевод'), 'the open part does not change by itself'); await shot(p, engine + '-13-ready');
  await p.evaluate(() => document.querySelector('#roomStudyLine button').click()); await has('Исправленный перевод'); await line('Исправлено строк: 1');
  const kept = () => q(p, `SELECT s.order_index i,json_extract(n.body_json,'$.markdown') note,(SELECT last_row_idx FROM text_progress WHERE text_id=t.id) at FROM texts t JOIN notes_v2 n ON n.text_id=t.id JOIN sentences s ON s.id=n.target_id WHERE t.text_key='studybook:${id}'`);
  assert.deepEqual(await kept(), [{ i: ROW, note: 'моя заметка', at: ROW }]);
  await p.click('#roomStudyLine button'); await p.waitForSelector('.study-dialog >> text=Имя исправлено по странице книги'); await fits(p, 'answer'); await shot(p, engine + '-14-answer');
  await p.click('.study-dialog >> text=Вернуть прежний вариант'); await line('Открыт прежний вариант'); await p.waitForFunction(() => !document.querySelector('#roomReaderTable').textContent.includes('Исправленный перевод')); await table(p);
  await p.click('#roomStudyLine button'); await p.click('.study-dialog >> text=Вернуть исправленный вариант'); await line('Исправлено строк: 1'); await has('Исправленный перевод');
  assert.deepEqual(await kept(), [{ i: ROW, note: 'моя заметка', at: ROW }]);
  // without a network it says so and the wish stays
  await p.click('#roomStudyLine button'); await p.click('.study-dialog summary'); await p.fill('.study-dialog textarea', 'ещё'); await context.setOffline(true); await p.click('.study-dialog .study-go'); await p.waitForSelector('.study-dialog >> text=Нужен интернет'); assert.equal(await p.inputValue('.study-dialog textarea'), 'ещё'); await context.setOffline(false);
  await context.close();
}

async function prepare(engine) {
  const c = await (await playwright[engines[0]].launch()).newContext(), who = await srv.owner(c), book = bookOf('study-' + engine);
  await srv.consent(c, who.csrf); await srv.fill(c, who.csrf, [book]); await c.request.post(srv.base + `/api/me/library/books/${book.sha}/order`, { headers: { 'X-LP-CSRF': who.csrf }, data: {} });
  await srv.originals(c, who.csrf, [{ ...book, file: 'study-' + engine }]);
  const ask = await srv.dot(c, who.csrf), ids = [];
  for (let o; (o = await srv.make(ask, { change: r => r.src[0] === 0 ? { ...r, kind: 'heading' } : r.src[0] === 3 ? { ...r, he_plain: r.he_plain + '!', he_niqqud: r.he_niqqud + '!', fixed: 'Восстановлен знак' } : r }));) ids.push(o.order_id);
  assert.equal(ids.length, PARTS, 'parts ' + ids.length); made[engine] = { book, ids, ask };
  await c.browser().close();
}

async function main() {
  srv = await start();
  for (const engine of engines) await prepare(engine);
  await Promise.all(engines.map(async engine => {
    const browser = await playwright[engine].launch({ headless: true });
    try {
      await Promise.all(Object.entries({ room, studio, many, fix }).filter(([n]) => !only || only.includes(n)).map(async ([name, step]) => { const at = Date.now();
        try { await step(browser, engine); console.log('ok', engine, name, Date.now() - at + ' ms'); } catch (e) { for (const [i, c] of browser.contexts().entries()) for (const x of c.pages()) await shot(x, `fail-${engine}-${name}-${i}`).catch(() => {}); problems.push(`${engine} ${name}: ${e.message.slice(0, 500)} ${(e.stack || '').split('\n').find(x => x.includes('study-books-smoke')) || ''}`); } }));
    } finally { await Promise.race([browser.close(), new Promise(r => setTimeout(r, 8000))]); }   // WebKit on Windows sometimes never answers here
  }));
  if (problems.length) throw Error([...new Set(problems)].join('\n'));
  console.log('PASS: study books in the Room and in the Studio; ' + engines.join(', '));
}
main().catch(e => { console.error(e.message); process.exitCode = 1; }).finally(async () => { await srv?.stop(); process.exit(); });
