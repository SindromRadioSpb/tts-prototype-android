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
  const h = await serve(t), lib = await h.store.open('owner'), ids = [];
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
      const r = await fetch(h.base + pathname, { method: req.method, headers: { 'x-test-user': 'owner', 'x-lp-csrf': req.headers['x-lp-csrf'] || '', 'content-type': 'application/json' }, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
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
  return { ids, asked, device, h };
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
