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
    const { pathname, search } = new URL(req.url, 'http://localhost');
    if (pathname === '/') { res.setHeader('Content-Type', 'text/html'); return res.end('<!DOCTYPE html>'); }
    if (pathname === '/api/auth/me') { res.setHeader('Content-Type', 'application/json'); return res.end('{"csrf":"csrf-owner"}'); }
    if (pathname.startsWith('/api/')) {
      asked.push(req.method + ' ' + pathname);
      const chunks = []; for await (const c of req) chunks.push(c);
      const r = await fetch(h.base + pathname + search, { method: req.method, headers: { ...(w.user ? { 'x-test-user': w.user } : {}), 'x-lp-csrf': req.headers['x-lp-csrf'] || '', 'content-type': 'application/json' }, ...(chunks.length ? { body: Buffer.concat(chunks) } : {}) });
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
    for (const f of ['reader-morph', 'word-gloss-ai', 'study-books', 'study-books-ui']) await p.addScriptTag({ path: path.join(root, 'js/' + f + '.js') });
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

test('отбор и порядок учебных книг: два тега вместе, состояния, готовность, автор', { skip, timeout: 60000 }, async t => {
  const d = await (await world(t)).device();
  const books = [{ sha: '1', title: 'ב', titleRu: 'Бета', authorRu: 'Яков', star: true, tags: ['вода', 'курс'], status: 'active', percent: 40, opened: '2026-12-30' },
    { sha: '2', title: 'א', titleRu: 'Альфа', authorRu: '', star: false, tags: ['вода'], status: 'done', percent: 100, opened: null },
    { sha: '3', title: 'ג', titleRu: 'Гамма', authorRu: 'Анна', status: 'stopped', percent: 70, opened: '2026-12-31' }, { sha: '4', title: 'ד', titleRu: 'Дельта', authorRu: 'Борис', status: 'done', percent: null, opened: null }];
  const pick = about => d.p.evaluate(([b, a]) => StudyBooksUI.pick(b, a).map(x => x.sha).join(''), [books, about]);
  assert.equal(await pick({}), '1234', 'the order of the server is kept');
  assert.deepEqual([await pick({ tags: ['вода'] }), await pick({ tags: ['вода', 'курс'] }), await pick({ tags: ['★'] }), await pick({ tags: ['★', 'нет'] })], ['12', '1', '1', '']);
  assert.deepEqual([await pick({ state: 'opened' }), await pick({ state: 'whole' }), await pick({ state: 'making' })], ['13', '2', '1']);
  assert.deepEqual([await pick({ sort: 'title' }), await pick({ sort: 'author' }), await pick({ sort: 'ready' }), await pick({ sort: 'opened' })], ['2134', '3412', '2314', '3124']);
  assert.deepEqual([await pick({ query: 'яков' }), await pick({ query: 'бета вода' }), await pick({ query: 'альф', tags: ['курс'] })], ['1', '', '']);
  assert.equal(await d.p.evaluate(b => { StudyBooksUI.pick(b, { sort: 'title' }); return b.map(x => x.sha).join(''); }, books), '1234', 'the list itself is not touched');
});

test('★ и теги одни и те же в Зале и в библиотеке; книги в библиотеке уже нет — метка ставится; без сети отказ; выход стирает', { skip, timeout: 60000 }, async t => {
  const w = await world(t), d = await w.device(), of = async () => (await w.h.call('owner', 'POST', '/books/list', { filter: {} })).body.books.map(b => [b.star, b.tags]);
  const setTag = (label, on) => d.p.evaluate(([a, l, on]) => StudyBooks.setTag(a, l, on).then(b => b.map(x => [x.star, x.tags]), e => 'refused ' + !!e), [A, label, on]), seen = () => d.p.evaluate(() => StudyBooks.remembered().map(x => [x.star, x.tags]));
  await d.p.evaluate(() => StudyBooks.list()); assert.deepEqual(await seen(), [[false, []]]);
  assert.deepEqual(await setTag('★', true), [[true, []]]); assert.deepEqual(await setTag('вода', true), [[true, ['вода']]]); assert.deepEqual(await of(), [[true, ['вода']]]);
  await w.h.call('owner', 'PUT', `/books/${A}/tags`, { label: 'курс', on: true }); assert.deepEqual((await d.p.evaluate(() => StudyBooks.list())).books.map(b => b.tags), [['вода', 'курс']]);
  await d.offline(true); assert.equal(await setTag('вода', false), 'refused true'); assert.deepEqual(await seen(), [[true, ['вода', 'курс']]]); await d.offline(false);
  await (await w.h.store.open('owner')).dropBooks([A]); assert.deepEqual(await setTag('вода', false), [[true, ['курс']]]);
  assert.equal((await w.h.call('owner', 'PUT', `/books/${sha('f')}/tags`, { label: 'x', on: true })).body.error, 'BOOK_NOT_FOUND'); assert.equal((await w.h.call('u1', 'PUT', `/books/${A}/tags`, { label: 'x', on: true })).status, 404);
  const [b] = (await w.h.call('owner', 'GET', '/study')).body.books; assert.equal(b.opened, null);
  await w.h.call('owner', 'PUT', `/study/parts/${w.ids[1]}/place`, { row: 2, rows: 3, at: '2026-12-30T10:00:00.000Z' }); assert.equal((await w.h.call('owner', 'GET', '/study')).body.books[0].opened, '2026-12-30T10:00:00.000Z');
  w.user = null; await d.p.evaluate(() => StudyBooks.list()); assert.deepEqual(await seen(), []);
});

test('исправленный урок: копия обновляется на месте, заметка, закладка, место и карточка на своих строках, сделанное без сети доезжает', { skip, timeout: 60000 }, async t => {
  const w = await world(t), id = w.ids[0], one = await w.device(), two = await w.device(), HE = ['שלום', 'עולם', 'תודה', 'רבה'];
  // The part as if dot had made it from four lines of the book, then corrected: 0 and 1 joined, 2 split, 3 left out.
  const { pack } = require('../mylibrary/lessonFixes'), { createHash } = require('node:crypto'), { rowGlossKey } = require('../publication/glossRowKey');
  const edition = async (src, words) => {
    const { tag, sha: _, ...payload } = await w.h.api.plan.lesson('owner', id);
    payload.text.rows = words.map((he, i) => ({ ...payload.text.rows[0], order_index: i, hebrew_plain: he, hebrew_niqqud: he, russian: 'перевод ' + he }));
    payload.text.word_gloss_ai_layer = { schema: 'word-gloss-ai-layer-v1', rows: payload.text.rows.map((r, i) => ({ order_index: i, key: rowGlossKey(r), model: 'dot', glosses: r.hebrew_plain.split(' ').map(x => ({ gloss: words.length + ':' + x })), mwe: [] })) };
    const data = await pack(payload);
    return { payload, work: { source: {}, parts: [], src }, data, tag: createHash('sha256').update(data).digest('hex') };
  };
  const a = await edition([[0], [1], [2], [3]], HE);
  await w.h.run('UPDATE library_lessons SET payload=?,payload_sha256=?,work=? WHERE order_id=?', [a.data, a.tag, await pack(a.work), id]);
  await w.h.run('UPDATE library_portions SET rows=4 WHERE order_id=?', [id]);
  const open = d => d.p.evaluate(async id => { const p = await StudyBooks.fresh(id), rows = await db.getSentences(p.localId);
    return { localId: p.localId, he: rows.map(r => r.he_plain), ids: rows.map(r => r.id), ...await marksOf(p.localId) }; }, id);
  const first = await open(one), other = await open(two);
  assert.deepEqual(first.he, HE);
  await one.p.evaluate(async ({ localId, ids }) => {
    await db.upsertNote(localId, ids[0], 'первая'); await db.upsertNote(localId, ids[1], 'вторая'); await db.addBookmark({ text_id: localId, sentence_id: ids[2], order_index: 2 });
    await db.setProgress(localId, { last_row_idx: 2 }); await db.dbRun("INSERT INTO srs_cards(id,entity_type,entity_id,template_id,source_sentence_id) VALUES('c1','lemma','x','tpl_audio_to_he',?)", [ids[1]]);
  }, first);
  await one.p.waitForTimeout(2300);
  // Typed in the Studio by the person, and a word translated by hand.
  await one.p.evaluate(async ({ localId, ids }) => { await db.updateSentence(localId, ids[2], { ru: 'мой перевод', edit_meta_json: JSON.stringify({ edited: { ru: true } }) }); }, first);
  const b = await edition([[0, 1], [2], [2]], ['שלום עולם', 'תודה', 'תודה רבה']);
  await two.offline(true);
  await two.p.evaluate(({ localId, ids }) => db.upsertNote(localId, ids[3], 'без сети'), other); await two.p.waitForTimeout(1800);
  await w.h.run("INSERT INTO library_lesson_fixes(order_id,user_id,asked_at) VALUES(?,'owner','2026-01-01T00:00:00.000Z')", [id]);
  await w.h.run("UPDATE assistant_orders SET status='TAKEN' WHERE order_id=?", [id]);
  await w.h.api.plan.complete('owner', id, { payload: b.payload, work: b.work, rows: 3, fixed: 0, skipped: [], answer: 'исправил', changed: 3 });
  await two.offline(false);
  const d2 = await open(two), d1 = await open(one);
  assert.equal(d1.localId, first.localId); assert.deepEqual(d1.he, ['שלום עולם', 'תודה', 'תודה רבה']);
  assert.deepEqual([d1.ids[0], d1.ids[1]], [first.ids[0], first.ids[2]], 'строки те же'); assert.equal(d1.ids[2], first.ids[3], 'пропущенная строка отдала своё место следующей');
  assert.deepEqual([d1.notes.sort(), d1.bookmarks, d1.at], [['без сети', 'первая\n\nвторая'], [1], 1]);
  assert.equal((await one.p.evaluate(() => db.dbQuery("SELECT source_sentence_id s FROM srs_cards WHERE id='c1'")))[0].s, d1.ids[0], 'карточка стоит на объединённой строке');
  const words = d => d.p.evaluate(async id => { const r = await db.dbQuery('SELECT * FROM sentences WHERE text_id=(SELECT id FROM texts WHERE text_key=?) ORDER BY order_index', ['studybook:' + id]), l = await WordGlossAI.portable(r); return [r.map(x => x.ru), l.rows.map(x => [x.order_index, ...x.glosses.map(g => g.gloss)])]; }, id);
  const own = await words(one); assert.equal(own[0][1], 'мой перевод', 'своя правка строки цела');
  assert.deepEqual((await words(two))[1], [[0, '3:שלום', '3:עולם'], [1, '3:תודה'], [2, '3:תודה', '3:רבה']], 'переводы слов новой редакции');
  const again = await open(two);
  assert.deepEqual([again.he, again.notes.sort(), again.bookmarks], [d1.he, ['без сети', 'первая\n\nвторая'], [1]]); assert.equal(d2.localId, other.localId);
  await w.h.api.plan.swapFix('owner', id);
  const back = await open(one); assert.deepEqual(back.he, HE); assert.equal(back.localId, first.localId);
  const left = await one.p.evaluate(() => db.dbQuery("SELECT COUNT(*) n FROM texts")); assert.equal(left[0].n, 1, 'временная копия убрана');
});

test('в части учебной книги строки не добавляются, не удаляются, не меняются местами и не заменяются; текст строки правится', { skip, timeout: 60000 }, async t => {
  const w = await world(t), d = await w.device();
  const got = await d.p.evaluate(async id => {
    const { localId } = await StudyBooks.ensurePart(id), before = await db.getSentences(localId), ids = before.map(r => r.id);
    const code = f => f().then(() => 'done', e => e.code || e.message);
    const text = await db.getTextById(localId);
    const out = { add: await code(() => db.addSentence(localId, { id: crypto.randomUUID() })), del: await code(() => db.deleteSentence(localId, ids[0])),
      move: await code(() => db.reorderSentences(localId, [...ids].reverse())),
      all: await code(() => db.replaceStudioText(localId, { expectedUpdatedAt: text.updated_at, fields: {}, rows: [{ id: crypto.randomUUID() }] })) };
    await db.updateSentence(localId, ids[1], { ru: 'моя строка' });
    const after = await db.getSentences(localId);
    // An ordinary text is not touched by the rule.
    await db.createText({ id: 'own', text_key: 'own', title: 'x' }); await db.addSentence('own', { id: 's1' }); await db.addSentence('own', { id: 's2' });
    await db.reorderSentences('own', ['s2', 's1']); await db.deleteSentence('own', 's1');
    return { out, same: JSON.stringify(after.map(r => r.id)) === JSON.stringify(ids), ru: after[1].ru, own: (await db.getSentences('own')).map(r => r.id) };
  }, w.ids[0]);
  assert.deepEqual(got, { out: { add: 'STUDY_ROWS_FIXED', del: 'STUDY_ROWS_FIXED', move: 'STUDY_ROWS_FIXED', all: 'STUDY_ROWS_FIXED' }, same: true, ru: 'моя строка', own: ['s2'] });
});
