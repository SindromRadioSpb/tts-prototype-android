'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { people, serve, sha, page, book } = require('./helpers/libraryFixture.cjs');
const { createSearch } = require('../mylibrary/search');

async function setup(t, books, options = {}) {
  const f = await people(t), lib = await f.store.open('u1');
  for (const b of books) await lib.putBook(b);
  const search = createSearch({ store: f.store, testing: true, ...options });
  f.closing.push(() => search.close());
  const ask = (q, extra = {}) => search.query('u1', { q, lang: 'ru', ...extra });
  return { ...f, lib, search, ask };
}
const one = (id, text, extra = {}) => book({ id, list: (Array.isArray(text) ? text : [text]).map((x, n) => page(n, x)), title: 'כותר ' + id, titleRu: '', author: '', authorRu: '', ...extra });

test('форма слова, приставка, перевод и точная фраза находят страницу', async t => {
  const { ask } = await setup(t, [one('a', 'הילדים הלכו לבית הספר בבוקר'), one('b', 'אין כאן דבר'), one('c', 'הספר היה בבית')]);
  const top = async q => (await ask(q)).hits.map(h => h.sha[0]);
  assert.ok((await top('ילד')).includes('a'));
  assert.ok((await top('ספר')).includes('a'));
  assert.ok((await top('дети')).includes('a') || (await top('ребёнок')).includes('a'));
  assert.deepEqual(await top('"לבית הספר"'), ['a']);
  const [h] = (await ask('"לבית הספר"')).hits;
  assert.equal('הילדים הלכו לבית הספר בבוקר'.slice(h.start, h.end), 'לבית הספר');
  assert.equal(h.snippet.slice(...h.mark), 'לבית הספר');
  assert.equal(h.n, 0);
});

test('редкое чтение с огласовками находится среди 500 страниц омографа', async t => {
  const noise = Array.from({ length: 500 }, (_, i) => `סֵפֶר ${i} על השולחן`);
  noise[437] = 'הוא היה סַפָּר טוב';
  const { ask } = await setup(t, [one('a', noise)]);
  const r = await ask('סַפָּר');
  assert.equal(r.hits[0].n, 437);
  assert.ok(!r.hits.some(h => h.n === 5));
});

test('название и автор находятся по-русски и на иврите', async t => {
  const { ask } = await setup(t, [one('a', 'טקסט', { title: 'ספר הגעגועים', titleRu: 'Книга тоски', author: 'דוד לוי', authorRu: 'Давид Леви' }), one('b', 'אחר')]);
  for (const q of ['Книга тоски', 'тоск', 'הגעגועים', 'Леви', 'דוד לוי']) {
    const [h] = (await ask(q)).hits;
    assert.equal(h?.sha[0], 'a', q);
    assert.ok(['title', 'author'].includes(h.field), q);
    assert.equal(h.titleRu, 'Книга тоски');
  }
});

test('чужая книга не даёт ни результата, ни числа', async t => {
  const { search, store } = await setup(t, [one('a', 'סוד גדול')]);
  assert.deepEqual(await search.query('u2', { q: 'סוד' }), { hits: [], total: 0, exact: true });
  assert.equal(await store.has('u2'), false);
  assert.equal((await search.query('u1', { q: 'סוד' })).total, 1);
});

test('постранично и точное число', async t => {
  const { ask } = await setup(t, [one('a', Array.from({ length: 60 }, (_, i) => `מילה מיוחדת ${i}`))]);
  const first = await ask('מיוחדת', { limit: 25 }), last = await ask('מיוחדת', { offset: 50, limit: 25 });
  assert.equal(first.hits.length, 25); assert.equal(first.total, 60); assert.equal(first.exact, true);
  assert.equal(last.hits.length, 10);
  assert.equal(new Set([...first.hits, ...last.hits].map(h => h.n)).size, 35);
});

test('«ещё» продолжает тот же список, даже когда время поиска вышло', async t => {
  const { ask } = await setup(t, Array.from({ length: 6 }, (_, b) => one('abcdef'[b], Array.from({ length: 300 }, (_, i) => 'מילה מיוחדת ' + 'עוד '.repeat(i % 7) + i))), { budgetMs: 25 });
  const seen = [], first = await ask('מיוחדת', { limit: 20 });
  for (let at = 0; at < first.total && at < 200; at += 20) { const r = at ? await ask('מיוחדת', { offset: at, limit: 20 }) : first; assert.equal(r.total, first.total); seen.push(...r.hits.map(h => h.sha + h.n)); }
  assert.equal(new Set(seen).size, seen.length); assert.ok(seen.length >= Math.min(200, first.total));
});

test('предел времени: число честное, exact=false', async t => {
  const { ask } = await setup(t, [one('a', Array.from({ length: 2000 }, (_, i) => `מילה מיוחדת ${i}`))], { budgetMs: 1 });
  const r = await ask('מיוחדת');
  assert.equal(r.exact, false);
  assert.ok(r.total > 0 && r.total < 2000);
  assert.equal(r.hits.length > 0, true);
});

// Goes on with a question to its end, as the screen does.
async function finish(ask, q) { let r; for (let i = 0; i < 200; i++) { r = await ask(q, { more: true }); if (r.done) return r; } throw Error('never ends'); }

test('поиск досматривает всё: точное число, лучшая страница за пределом, «ещё» без повторов и потерь', async t => {
  // Longer pages come later in the first look; the best of them, two words side by side, is beyond its limit.
  const texts = Array.from({ length: 5000 }, (_, i) => 'מילה אחת ואחר כך ' + 'עוד '.repeat(1 + i % 5) + 'מיוחדת ' + i);
  texts[4990] = 'עוד '.repeat(900) + 'מילה מיוחדת';
  const { ask } = await setup(t, [0, 1, 2, 3, 4].map(b => one('abcde'[b], texts.slice(b * 1000, b * 1000 + 1000))));
  const at = performance.now(), first = await ask('מילה מיוחדת');
  assert.ok(performance.now() - at < 9000); assert.equal(first.exact, false); assert.ok(first.total < 5000);
  const key = h => h.sha[0] + h.n; assert.ok(!first.hits.some(h => key(h) === 'e990'));
  const end = await finish(ask, 'מילה מיוחדת');
  assert.deepEqual([end.total, end.exact], [5000, true]); assert.ok(end.better >= 1, 'better ' + end.better);
  const more = await ask('מילה מיוחדת', { offset: 25 }); assert.equal(more.total, 5000); assert.equal(more.exact, true);
  const seen = [...first.hits, ...more.hits].map(key); assert.equal(new Set(seen).size, 50); assert.ok(seen.includes('e990'), 'the better page is next in the list');
  const anew = await ask('מילה מיוחדת'); assert.equal(key(anew.hits[0]), 'e990'); assert.deepEqual([anew.total, anew.exact], [5000, true]);
  assert.match(anew.hits[0].snippet, /מילה מיוחדת/); assert.equal(anew.hits[0].snippet.slice(...anew.hits[0].mark).length > 3, true);
});

test('короткий поиск продолжать нечего', async t => {
  const { ask } = await setup(t, [one('a', 'שלום עולם')]);
  const r = await ask('שלום'); assert.deepEqual([r.total, r.exact], [1, true]);
  assert.deepEqual(await ask('שלום', { more: true }), { hits: [], total: 1, exact: true, better: 0, done: true });
});

test('новый вопрос прерывает продолжение, другой человек его не ждёт', async t => {
  const { ask, search, store } = await setup(t, 'abcdef'.split('').map(id => one(id, Array.from({ length: 1000 }, (_, i) => 'מילה מיוחדת ' + 'עוד '.repeat(120) + i))), { budgetMs: 20 });
  await (await store.open('u2')).putBook(one('z', 'שלום עולם')); await search.query('u2', { q: 'עולם' });
  const alone = []; for (let i = 0; i < 9; i++) { const at = performance.now(); await search.query('u2', { q: i % 2 ? 'שלום' : 'עולם' }); alone.push(performance.now() - at); }
  assert.equal((await ask('מיוחדת')).exact, false);
  const going = finish(ask, 'מיוחדת').then(() => 'finished', e => e.code), beside = [];
  for (let i = 0; i < 9; i++) { const at = performance.now(); assert.equal((await search.query('u2', { q: i % 2 ? 'שלום' : 'עולם' })).total, 1); beside.push(performance.now() - at); }
  const middle = a => a.sort((x, y) => x - y)[4]; assert.ok(middle(beside) - middle(alone) < 50, `${middle(alone)} → ${middle(beside)}`);
  assert.equal((await ask('מילה')).exact, false);
  assert.equal(await going, 'SEARCH_SUPERSEDED');
});

test('библиотека изменилась: старое продолжение не выдаёт чужое число', async t => {
  const { ask, lib } = await setup(t, [one('a', Array.from({ length: 2000 }, (_, i) => `מילה מיוחדת ${i}`))], { budgetMs: 1 });
  await ask('מיוחדת'); await lib.putBook(one('b', 'מיוחדת'));
  await assert.rejects(ask('מיוחדת', { more: true }), { code: 'SEARCH_SUPERSEDED' });
});

test('у продолжения есть предел работы, и число остаётся честным', async t => {
  const { ask } = await setup(t, [one('a', Array.from({ length: 3000 }, (_, i) => `מילה מיוחדת ${i}`))], { budgetMs: 1, wholeMs: 10 });
  await ask('מיוחדת'); const r = await finish(ask, 'מיוחדת'); assert.equal(r.exact, false); assert.ok(r.total < 3000);
});

test('знаки запроса, пустая и длинная строка не ломают поиск', async t => {
  const { ask } = await setup(t, [one('a', 'שלום עולם')]);
  for (const q of ['"', '*', 'NEAR(', 'a AND', '^', 'שלום*', "'; DROP TABLE books;--", '«»']) assert.ok(Array.isArray((await ask(q)).hits), q);
  assert.deepEqual(await ask('  '), { hits: [], total: 0, exact: true });
  await assert.rejects(ask('א'.repeat(181)), { code: 'QUERY_INVALID' });
  await assert.rejects(ask(5), { code: 'QUERY_INVALID' });
});

test('после падения и зависания потока следующий запрос отвечает', async t => {
  const { ask, search } = await setup(t, [one('a', 'שלום עולם')], { hangMs: 300 });
  await ask('שלום');
  search.worker().send({ type: 'hang' });
  await assert.rejects(ask('שלום'), { code: 'SEARCH_BUSY' });
  assert.equal((await ask('שלום')).total, 1);
  await new Promise(ok => { const w = search.worker(); w.ref(); w.once('exit', ok); w.kill('SIGKILL'); });
  assert.equal((await ask('שלום')).total, 1);
});

test('новый запрос человека отменяет его ожидающий прежний', async t => {
  const { ask } = await setup(t, [one('a', 'שלום עולם')]);
  const all = await Promise.allSettled([ask('שלום'), ask('של'), ask('עולם')]);
  assert.equal(all[2].value.total, 1);
  assert.equal(all[1].reason?.code, 'SEARCH_SUPERSEDED');
});

test('изменения библиотеки видны сразу, удалённая книга исчезает', async t => {
  const { ask, lib, search, store } = await setup(t, [one('a', 'שלום עולם')]);
  assert.equal((await ask('שלום')).total, 1);
  await lib.putBook(one('b', 'שלום רב', { title: 'חדש' }));
  assert.equal((await ask('שלום')).total, 2);
  await lib.dropBooks([sha('a')]);
  assert.deepEqual((await ask('שלום')).hits.map(h => h.title), ['חדש']);
  await search.drop('u1');
  await store.remove('u1');
  assert.equal((await ask('שלום')).total, 0);
});

test('маршрут: сессия, запрос в теле, ключ компьютера не ищет', async t => {
  const h = await serve(t);
  await (await h.store.open('u1')).putBook(one('a', 'שלום עולם'));
  const r = await h.call('u1', 'POST', '/search', { q: 'שלום', lang: 'ru' });
  assert.equal(r.status, 200); assert.equal(r.body.total, 1);
  assert.equal((await h.call('u2', 'POST', '/search', { q: 'שלום' })).body.total, 0);
  assert.equal((await h.call(null, 'POST', '/search', { q: 'שלום' }, { headers: { authorization: 'Library lpl_' + 'a'.repeat(43) } })).status, 401);
  assert.equal((await h.call('u1', 'POST', '/search', { q: 'א'.repeat(181) })).status, 400);
});

test('поток, который не может запуститься, отвечает отказом, а не запускается без конца', async t => {
  const fs = require('node:fs'), path = require('node:path');
  const f = await people(t), lib = await f.store.open('u1');
  await lib.putBook(one('a', 'מילה'));
  const script = path.join(f.dir, 'broken.cjs'), starts = path.join(f.dir, 'starts.txt');
  fs.writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(starts)}, 'x'); throw Error('no memory');`);
  const search = createSearch({ store: f.store, script });
  f.closing.push(() => search.close());
  const asked = search.query('u1', { q: 'מילה' }).then(() => 'answer', e => e.code);
  assert.equal(await Promise.race([asked, new Promise(ok => setTimeout(ok, 3000, 'silence'))]), 'SEARCH_BUSY');
  await new Promise(ok => setTimeout(ok, 300));
  assert.equal(fs.readFileSync(starts, 'utf8').length, 1);
});

test('подогретый, но не спрошенный поиск отдаёт память', async t => {
  const { search } = await setup(t, [one('a', 'מילה')], { idleMs: 60 });
  search.warm();
  assert.equal(search.awake(), true);
  await new Promise(ok => setTimeout(ok, 400));
  assert.equal(search.awake(), false);
});

test('по словам названий отбираются все книги, которые нашла бы полная сверка', async () => {
  const { plan, rank, reach } = await import('../public/js/knowledge/search.mjs');
  const titles = ['ספר הגעגועים', 'הילדים והים', 'לילדים שבבית', 'סֵפֶר הַיָּם', 'ובספרים', 'התחלה חדשה', 'Книга тоски', 'Книги о море', 'Дети и книги', 'Ёлка для детей', 'שלום עליכם: כתבים', 'Hebrew reader 2024', 'מספר ימים בקיבוץ', 'הקיבוץ והכפר'];
  const queries = ['ספר', 'ילד', 'дети', 'книга', 'книга дети', '"שלום עליכם"', 'סֵפֶר', 'ים', 'קיבוץ', 'елка', '2024', 'ספר ילדים', 'море', 'התחלה'];
  let hits = 0;
  for (const query of queries) for (const text of titles) {
    const q = plan(query, 'ru'), keys = reach(text), chosen = q.parts.every(p => [...p.keys()].some(k => keys.has(k)));
    if (rank(q, { text: '' }, { title: text })) { hits++; assert.ok(chosen, query + ' / ' + text); }
  }
  assert.ok(hits > 15, 'hits ' + hits);
});

test('названия большой библиотеки не разбираются заново при каждом вопросе', async t => {
  const { plan, rank } = await import('../public/js/knowledge/search.mjs');
  const name = i => `מחקר ${i} על החינוך, החברה והתרבות בישראל: עיונים במקורות היסטוריים, כרך ${i % 40}`;
  const { ask } = await setup(t, Array.from({ length: 6000 }, (_, i) => one(String(i).padStart(4, '0'), 'טקסט', { title: name(i), titleRu: `Исследование ${i} об образовании, обществе и культуре Израиля` })));
  const q = plan('горы', 'ru');
  let whole = Infinity;
  for (let k = 0; k < 3; k++) { const from = performance.now(); for (let i = 0; i < 6000; i++) rank(q, { text: '' }, { title: name(i) + `\nИсследование ${i} об образовании, обществе и культуре Израиля` }); whole = Math.min(whole, performance.now() - from); }
  await ask('море');
  const times = []; for (const w of ['горы', 'река', 'поле', 'небо', 'снег']) { const at = performance.now(); await ask(w); times.push(performance.now() - at); }
  const best = Math.min(...times);
  assert.ok(best < whole / 2, `${Math.round(best)} ms, every title again takes ${Math.round(whole)} ms`);
  assert.equal((await ask('исследование 77 образование')).hits[0].titleRu.includes('77'), true);
});

test('подогрев открывает библиотеку человека до первого вопроса', async t => {
  const { search } = await setup(t, [one('a', 'טקסט')]);
  assert.equal(await search.warm('u1'), true);
  assert.equal(await search.warm('u1'), false, 'already awake');
  assert.equal(await search.warm('nobody'), false);
  // the server wakes the search by itself; the books of a person are read when that person comes
  await search.close();
  assert.equal(await search.warm(), false); assert.equal(search.awake(), true);
  assert.equal(await search.warm('u1'), true);
});

test('закрытый поиск не просыпается ради тех, кто ждал в очереди', async t => {
  const { search, ask } = await setup(t, [one('a', 'טקסט')]);
  const waiting = search.warm('u1'), asked = ask('טקסט').then(() => 'answered', e => e.code);
  await new Promise(ok => setTimeout(ok, 5));
  await search.close();
  assert.equal(await asked, 'SEARCH_BUSY'); assert.equal(await waiting, false);
  assert.equal(search.awake(), false);
});

test('остановка посреди чтения базы не роняет сервер', async t => {
  const f = await people(t), lib = await f.store.open('u1');
  for (const id of ['a', 'b', 'c']) await lib.putBook(book({ id, pages: 60 }));
  // In a process of its own: what is checked is whether it survives.
  const code = `const { createLibraryStore } = require('./mylibrary/store'), { createSearch } = require('./mylibrary/search');
    (async () => { const store = createLibraryStore({ dir: process.argv[1] });
      for (let i = 0; i < 8; i++) { const s = createSearch({ store }); await s.query('u1', { q: 'ספר' }); s.query('u1', { q: 'עמוד' }).catch(() => {}); await new Promise(ok => setTimeout(ok, i * 2)); await s.close(); }
      await store.closeAll(); })();`;
  const { spawn } = require('node:child_process'), path = require('node:path');
  const codes = await Promise.all([1, 2, 3].map(() => new Promise(ok => spawn(process.execPath, ['-e', code, f.dir], { cwd: path.join(__dirname, '..'), stdio: 'ignore' }).on('exit', ok))));
  assert.deepEqual(codes, [0, 0, 0]);
});
