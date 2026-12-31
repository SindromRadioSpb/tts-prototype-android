'use strict';
// Study books on the device: the real browser database, the real server routes, two devices of one person.
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http'), fs = require('node:fs'), path = require('node:path');
const { serve, sha, page: bookPage, book } = require('./helpers/libraryFixture.cjs');
let chromium;
try { ({ chromium } = require('playwright')); } catch {}
const chrome = process.env.LP_UI_CHROME || chromium?.executablePath();
const skip = !chromium || !chrome || !fs.existsSync(chrome) ? 'Playwright Chromium is not installed' : false;
const A = sha('a'), PARTS = 4;

async function world(t) {
  const h = await serve(t), lib = await h.store.open('owner'), ids = [], w = { user: 'owner' };
  await lib.putBook(book({ id: 'a', titleRu: 'Книга', list: Array.from({ length: PARTS * 12 }, (_, n) => bookPage(n, 'שלום עולם')) }));
  await h.api.plan.orderBook('owner', A);
  for (let o; (o = await h.api.plan.nextFor('owner'));) {
    ids.push(o.order_id);
    const text = { title: 'Книга ' + ids.length, language: 'he', text_key: 'studybook:' + o.order_id, provider: 'assistant',
      source_meta: { study_book: { sha256: A, order_id: o.order_id }, knowledge: { physical: o.pages.from } },
      rows: [0, 1, 2].map(i => ({ order_index: i, hebrew_plain: 'שלום עולם', hebrew_niqqud: 'שָׁלוֹם עוֹלָם', translit: 'x', translit_ru: 'х', russian: 'строка ' + i,
        translation_meta: { book: { page: o.pages.from, kind: 'text', ...(i ? {} : { was: 'םולש' }) } } })) };
    await h.api.plan.complete('owner', o.order_id, { payload: { text }, rows: 3, fixed: 1, skipped: [], terms: [] });
  }
  assert.equal(ids.length, PARTS);
  const root = path.resolve(__dirname, '../public'), asked = [];
  const server = http.createServer(async (req, res) => {
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin'); res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    const { pathname } = new URL(req.url, 'http://localhost');
    if (pathname === '/') { res.setHeader('Content-Type', 'text/html'); return res.end('<!DOCTYPE html>'); }
    if (pathname === '/api/auth/me') { res.setHeader('Content-Type', 'application/json'); return res.end('{"csrf":"csrf-owner"}'); }
    if (pathname.startsWith('/api/')) {
      asked.push(req.method + ' ' + pathname);
      const chunks = []; for await (const c of req) chunks.push(c);
      const r = await fetch(h.base + pathname, { method: req.method, headers: { ...(w.user ? { 'x-test-user': w.user } : {}), 'x-lp-csrf': req.headers['x-lp-csrf'] || '', 'content-type': 'application/json' }, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
      res.writeHead(r.status, { 'Content-Type': 'application/json' }); return res.end(Buffer.from(await r.arrayBuffer()));
    }
    const file = path.resolve(root, '.' + pathname);
    if (!file.startsWith(root + path.sep) || !fs.existsSync(file)) return res.writeHead(404).end();
    res.setHeader('Content-Type', file.endsWith('.wasm') ? 'application/wasm' : 'text/javascript'); fs.createReadStream(file).pipe(res);
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const browser = await chromium.launch({ executablePath: chrome, headless: true });
  t.after(async () => { await browser.close(); server.closeAllConnections(); await new Promise(r => server.close(r)); });
  async function device() {
    const context = await browser.newContext(), p = await context.newPage();
    p.on('pageerror', e => console.error(e.stack));
    await p.goto('http://127.0.0.1:' + server.address().port + '/');
    for (const f of ['reader-morph', 'word-gloss-ai', 'study-books']) await p.addScriptTag({ path: path.join(root, 'js/' + f + '.js') });
    await p.evaluate(async () => { const db = window.db = window.__localDB = await import('/db/local-db.js'); await db.initLocalDB();
      window.marksOf = async id => ({ notes: (await db.listNotes(id)).map(n => n.note), bookmarks: (await db.listBookmarks(id)).map(b => b.order_index), at: (await db.getProgress(id))?.last_row_idx ?? null }); });
    return { p, offline: on => context.setOffline(on) };
  }
  return Object.assign(w, { ids, asked, device, h });
}

test('часть загружается одна, следующие две — тихо; без сети открывается; в «Моих текстах» её нет', { skip, timeout: 60000 }, async t => {
  const w = await world(t), d = await w.device();
  const first = await d.p.evaluate(id => StudyBooks.ensurePart(id), w.ids[0]);
  assert.equal(first.title, 'Книга 1');
  assert.deepEqual(w.asked, ['GET /api/me/library/study/parts/' + w.ids[0]]);
  await d.p.evaluate(([a, id]) => StudyBooks.ahead(a, id), [A, w.ids[0]]);
  const loaded = () => w.asked.filter(x => x.includes('/parts/')).map(x => w.ids.indexOf(x.split('/').at(-1)));
  assert.deepEqual(loaded(), [0, 1, 2]);
  await d.offline(true);
  assert.deepEqual(await d.p.evaluate(id => StudyBooks.ensurePart(id), w.ids[0]), first);
  const off = await d.p.evaluate(a => StudyBooks.contents(a), A);
  assert.equal(off.ok, false); assert.deepEqual(off.parts.map(p => p.orderId), w.ids.slice(0, 3));
  await d.offline(false);
  const on = await d.p.evaluate(a => StudyBooks.contents(a), A);
  assert.deepEqual(on.parts.map(p => p.here), [true, true, true, false]);
  const own = await d.p.evaluate(async id => ({ sync: await db.listOwnTextsForSync(), count: await db.countPersonalTextsExact(), meta: JSON.parse((await db.getSentences(id))[0].translation_meta_json) }), first.localId);
  assert.deepEqual([own.sync, own.count], [[], 0]); assert.equal(own.meta.book.was, 'םולש');
});

test('заметка, закладка и место видны на втором устройстве; удалённое не возвращается; сделанное без сети доезжает', { skip, timeout: 60000 }, async t => {
  const w = await world(t), id = w.ids[0], one = await w.device(), two = await w.device();
  const open = d => d.p.evaluate(async id => { const { localId } = await StudyBooks.ensurePart(id); const r = await StudyBooks.sync(id); return { localId, r, ...await marksOf(localId) }; }, id);
  const a = await open(one);
  assert.deepEqual([a.notes, a.bookmarks, a.at], [[], [], null]);
  const act = (d, code) => d.p.evaluate(`(async()=>{const {localId}=await StudyBooks.ensurePart('${id}'),rows=await db.getSentences(localId);${code}})()`);
  const settle = d => d.p.waitForTimeout(2300);
  await act(one, "await db.upsertNote(localId,rows[1].id,'моя заметка');await db.addBookmark({text_id:localId,sentence_id:rows[2].id,order_index:2});await db.setProgress(localId,{last_row_idx:1})");
  await settle(one);
  const b = await open(two);
  assert.deepEqual([b.notes, b.bookmarks, b.at], [['моя заметка'], [2], 1]);
  await act(two, 'await db.deleteNote(localId,rows[1].id)'); await settle(two);
  assert.deepEqual((await open(one)).notes, []);
  await one.offline(true);
  await act(one, "await db.upsertNote(localId,rows[0].id,'без сети');await db.removeBookmark(localId,rows[2].id)"); await settle(one);
  await one.offline(false);
  await one.p.evaluate(() => StudyBooks.flush());
  const c = await open(two);
  assert.deepEqual([c.notes, c.bookmarks], [['без сети'], []]);
  // The part was deleted from this device and loaded again: its emptiness is not a deletion.
  await act(one, 'await db.deleteText(localId)');
  assert.deepEqual((await open(one)).notes, ['без сети']);
});

const openPart = (d, id) => d.p.evaluate(async id => { const { localId } = await StudyBooks.ensurePart(id); await StudyBooks.sync(id); return { localId, ...await marksOf(localId) }; }, id);
const inPart = (d, id, code) => d.p.evaluate(`(async()=>{const {localId}=await StudyBooks.ensurePart('${id}'),rows=await db.getSentences(localId);${code}})()`);

test('две заметки у строки: ездит одна, правка и удаление с другого устройства не трогают вторую', { skip, timeout: 60000 }, async t => {
  const w = await world(t), id = w.ids[0], one = await w.device(), two = await w.device();
  const note = body => `await db.createNote({target_kind:'sentence',target_id:rows[1].id,text_id:localId,note_type:'free',body:'${body}'});await new Promise(r=>setTimeout(r,20));`;
  await openPart(one, id); await inPart(one, id, note('первая') + note('вторая')); await openPart(one, id);
  assert.deepEqual((await openPart(two, id)).notes, ['вторая']);
  await inPart(two, id, "await db.upsertNote(localId,rows[1].id,'вторая, дополнена')"); await openPart(two, id);
  assert.deepEqual((await openPart(one, id)).notes.sort(), ['вторая, дополнена', 'первая']);
  await inPart(two, id, 'await db.deleteNote(localId,rows[1].id)'); await openPart(two, id);
  assert.deepEqual((await openPart(one, id)).notes, ['первая']);
});

test('побеждает более поздняя правка, а не то устройство, что вышло в сеть последним', { skip, timeout: 60000 }, async t => {
  const w = await world(t), id = w.ids[0], one = await w.device(), two = await w.device(), wait = () => one.p.waitForTimeout(2000);
  await openPart(one, id); await openPart(two, id);
  await inPart(two, id, "await db.upsertNote(localId,rows[2].id,'общая')"); await openPart(two, id); await openPart(one, id);
  await one.offline(true);
  await inPart(one, id, "await db.upsertNote(localId,rows[0].id,'понедельник');await db.deleteNote(localId,rows[2].id)"); await wait();
  await inPart(two, id, "await db.upsertNote(localId,rows[0].id,'вторник');await db.upsertNote(localId,rows[2].id,'общая, вторник')"); await openPart(two, id);
  await inPart(one, id, "await db.addBookmark({text_id:localId,sentence_id:rows[1].id,order_index:1})"); await wait();
  await one.offline(false);
  const a = await openPart(one, id), b = await openPart(two, id);
  assert.deepEqual([a.notes.sort(), b.notes.sort()], [['вторник', 'общая, вторник'], ['вторник', 'общая, вторник']]);
  assert.deepEqual(b.bookmarks, [1]);
});

test('другой человек и гость в том же браузере не видят и не открывают чужие части', { skip, timeout: 60000 }, async t => {
  const w = await world(t), id = w.ids[0], d = await w.device();
  const look = () => d.p.evaluate(async ([a, id]) => ({ open: await StudyBooks.ensurePart(id).then(() => true, () => false), parts: (await StudyBooks.contents(a)).parts.length,
    shelf: StudyBooks.remembered().length, books: (await StudyBooks.list()).books.length, others: (await StudyBooks.others()).length, sync: (await StudyBooks.sync(id)).ok }), [A, id]);
  await d.p.evaluate(() => StudyBooks.list()); await openPart(d, id);
  assert.deepEqual(await look(), { open: true, parts: 4, shelf: 1, books: 1, others: 0, sync: true });
  await d.offline(true); assert.equal((await look()).open, true); await d.offline(false);
  await d.p.evaluate(() => StudyBooks.forget());
  for (const user of [null, 'u2']) { w.user = user; assert.deepEqual(await look(), { open: false, parts: 0, shelf: 0, books: 0, others: 1, sync: false }, String(user)); }
  await d.offline(true); assert.deepEqual(await look(), { open: false, parts: 0, shelf: 0, books: 0, others: 1, sync: false }, 'offline'); await d.offline(false);
  w.user = 'owner'; await d.p.evaluate(() => StudyBooks.list());
  assert.equal((await look()).open, true);
});
