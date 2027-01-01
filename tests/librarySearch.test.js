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
  assert.deepEqual(await search.query('u2', { q: 'סוד' }), { hits: [], total: 0, places: 0, exact: true });
  assert.equal(await store.has('u2'), false);
  assert.equal((await search.query('u1', { q: 'סוד' })).total, 1);
});

test('постранично и точное число', async t => {
  const { ask } = await setup(t, Array.from({ length: 60 }, (_, i) => one(String(i).padStart(4, '0'), `מילה מיוחדת ${i}`)));
  const first = await ask('מיוחדת', { limit: 25 }), last = await ask('מיוחדת', { offset: 50, limit: 25 });
  assert.equal(first.hits.length, 25); assert.equal(first.total, 60); assert.equal(first.exact, true);
  assert.equal(last.hits.length, 10);
  assert.equal(new Set([...first.hits, ...last.hits].map(h => h.sha)).size, 35);
});

test('«ещё» продолжает тот же список, даже когда время поиска вышло', async t => {
  const { ask } = await setup(t, Array.from({ length: 120 }, (_, b) => one(String(b).padStart(4, '0'), Array.from({ length: 15 }, (_, i) => 'מילה מיוחדת ' + 'עוד '.repeat(i % 7) + i))), { budgetMs: 25 });
  const seen = [], first = await ask('מיוחדת', { limit: 20 });
  for (let at = 0; at < first.total && at < 200; at += 20) { const r = at ? await ask('מיוחדת', { offset: at, limit: 20 }) : first; assert.equal(r.total, first.total); seen.push(...r.hits.map(h => h.sha + h.n)); }
  assert.equal(new Set(seen).size, seen.length); assert.ok(seen.length >= Math.min(200, first.total));
});

test('предел времени: число честное, exact=false', async t => {
  const { ask } = await setup(t, [one('a', Array.from({ length: 2000 }, (_, i) => `מילה מיוחדת ${i}`))], { budgetMs: 1 });
  const r = await ask('מיוחדת');
  assert.equal(r.exact, false);
  assert.ok(r.places > 0 && r.places < 2000);
  assert.equal(r.hits.length > 0, true);
});

// Goes on with a question to its end, as the screen does.
async function finish(ask, q) { let r; for (let i = 0; i < 200; i++) { r = await ask(q, { more: true }); if (r.done) return r; } throw Error('never ends'); }

test('поиск досматривает всё: точное число, лучшая книга за пределом, «ещё» без повторов и потерь', async t => {
  // Longer pages come later in the first look; the best of them, two words side by side, is beyond its limit.
  const texts = Array.from({ length: 5000 }, (_, i) => 'מילה אחת ואחר כך ' + 'עוד '.repeat(1 + i % 5) + 'מיוחדת ' + i), name = b => String(b).padStart(4, '0');
  texts[4990] = 'עוד '.repeat(900) + 'מילה מיוחדת';
  const { ask } = await setup(t, Array.from({ length: 50 }, (_, b) => one(name(b), texts.slice(b * 100, b * 100 + 100)))), best = sha(name(49));
  const first = await ask('מילה מיוחדת');
  assert.equal(first.exact, false); assert.ok(first.places < 5000);
  assert.ok(!first.hits.some(h => h.sha === best && h.n === 90));
  const end = await finish(ask, 'מילה מיוחדת');
  assert.deepEqual([end.total, end.places, end.exact], [50, 5000, true]);
  const seen = first.hits.map(h => h.sha);
  for (let at = 25; at < 50; at += 25) { const more = await ask('מילה מיוחדת', { offset: at }); assert.deepEqual([more.total, more.exact, more.anew], [50, true, undefined]); seen.push(...more.hits.map(h => h.sha)); }
  assert.equal(new Set(seen).size, 50);
  const anew = await ask('מילה מיוחדת'); assert.deepEqual([anew.hits[0].sha, anew.hits[0].n, anew.hits[0].places], [best, 90, 100]); assert.deepEqual([anew.total, anew.exact], [50, true]);
  assert.match(anew.hits[0].snippet, /מילה מיוחדת/); assert.equal(anew.hits[0].snippet.slice(...anew.hits[0].mark).length > 3, true);
});

test('короткий поиск продолжать нечего', async t => {
  const { ask } = await setup(t, [one('a', 'שלום עולם')]);
  const r = await ask('שלום'); assert.deepEqual([r.total, r.exact], [1, true]);
  assert.deepEqual(await ask('שלום', { more: true }), { hits: [], total: 1, places: 1, exact: true, better: 0, done: true });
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
  await ask('מיוחדת'); const r = await finish(ask, 'מיוחדת'); assert.equal(r.exact, false); assert.ok(r.places < 3000);
});

test('знаки запроса, пустая и длинная строка не ломают поиск', async t => {
  const { ask } = await setup(t, [one('a', 'שלום עולם')]);
  for (const q of ['"', '*', 'NEAR(', 'a AND', '^', 'שלום*', "'; DROP TABLE books;--", '«»']) assert.ok(Array.isArray((await ask(q)).hits), q);
  assert.deepEqual(await ask('  '), { hits: [], total: 0, places: 0, exact: true });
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

test('одна строка на книгу с лучшим местом; все места книги по порядку страниц', async t => {
  const list = Array.from({ length: 60 }, (_, i) => i === 33 ? 'מילה מיוחדת' : `מילה ועוד כמה דברים אחרים מיוחדת ${i}`);
  const { ask, search } = await setup(t, [one('a', list), one('b', 'מילה מיוחדת')]);
  const r = await ask('מילה מיוחדת');
  assert.deepEqual([r.total, r.places, r.hits.length], [2, 61, 2]);
  const a = r.hits.find(h => h.sha === sha('a')); assert.deepEqual([a.n, a.places, a.field], [33, 60, 'text']);
  const all = []; for (let at = 0; ; at += 25) { const p = await search.inBook('u1', { q: 'מילה מיוחדת', lang: 'ru', sha: sha('a'), offset: at }); all.push(...p.hits); assert.equal(p.more, at < 50); if (!p.more) break; }
  assert.deepEqual(all.map(h => h.n), Array.from({ length: 60 }, (_, i) => i)); assert.equal(all[33].snippet.slice(...all[33].mark), 'מילה מיוחדת');
  await assert.rejects(search.inBook('u1', { q: 'מילה', sha: sha('z') }), { code: 'BOOK_NOT_FOUND' });
});

test('книга, найденная по названию, открывается как книга, места в тексте при ней', async t => {
  const { ask } = await setup(t, [one('a', ['פתיחה', 'הגעגועים באים'], { title: 'ספר הגעגועים' }), one('b', 'הגעגועים שלי')]);
  const [h, second] = (await ask('הגעגועים')).hits;
  assert.deepEqual([h.sha, h.field, h.start, h.snippet, h.places], [sha('a'), 'title', null, null, 1]); assert.equal(second.sha, sha('b'));
});

test('поиск с фильтром равен поиску без него, из которого убраны лишние книги', async t => {
  const words = 'ים הר עיר ילד ספר בית דרך לילה בוקר שיר'.split(' '), name = b => String(b).padStart(4, '0');
  const { ask, lib } = await setup(t, Array.from({ length: 40 }, (_, b) => one(name(b), Array.from({ length: 4 }, (_, n) => words.filter((_, i) => (b * 7 + n * 3 + i) % 4 === 0).join(' ועוד ') + ' ' + b), { title: 'כותר ' + b, description: b % 9 ? '' : 'Рассказ о дороге' })), { budgetMs: 20000 });
  const ids = new Map((await lib.all('SELECT id,sha FROM books')).map(b => [b.sha, b.id])), only = [...ids].filter(([, id]) => id % 3 === 1);
  const inside = new Set(only.map(o => o[0]));
  for (const q of [...words, 'ים ועוד', 'כותר', 'дорога', 'כותר 7', '"ים ועוד"']) {
    const whole = await ask(q, { limit: 50 }), part = await ask(q, { limit: 50, only: only.map(o => o[1]) }), wanted = whole.hits.filter(h => inside.has(h.sha));
    assert.deepEqual([...part.hits].map(h => [h.sha, h.n, h.places, h.field]).sort(), wanted.map(h => [h.sha, h.n, h.places, h.field]).sort(), q);
    assert.equal(part.total, wanted.length, q);
  }
  assert.deepEqual((await ask('ים', { only: [] })).hits, []);
});

test('редкая книга не теряется за тысячами страниц частого слова', async t => {
  const { ask, lib } = await setup(t, [...Array.from({ length: 12 }, (_, b) => one('0' + b.toString(16), Array.from({ length: 500 }, (_, i) => 'של של של ' + i))), one('f', ['אין', 'משהו של מישהו ' + 'עוד '.repeat(400)])]);
  const { id } = await lib.get('SELECT id FROM books WHERE sha=?', [sha('f')]), r = await ask('של', { only: [id] });
  assert.deepEqual([r.hits.map(h => h.sha), r.total, r.places, r.exact], [[sha('f')], 1, 1, true]);
});

test('слово только в описании: книга находится ниже названия и показывает кусок описания', async t => {
  const about = 'Хроника кибуца. ' + 'Подробности о людях. '.repeat(12) + 'Глава об осушении болот и эвакуации жителей.';
  const { ask } = await setup(t, [one('a', 'טקסט', { description: about }), one('b', 'טקסט', { titleRu: 'Эвакуация севера' }), one('c', 'טקסט')]);
  const r = await ask('эвакуация');
  assert.deepEqual(r.hits.map(h => [h.sha[0], h.field]), [['b', 'title'], ['a', 'about']]);
  assert.equal(r.hits[1].snippet.slice(...r.hits[1].mark), 'эвакуации'); assert.deepEqual([r.hits[1].start, r.hits[1].places, r.places], [null, 0, 0]);
  assert.deepEqual((await ask('осушение болот')).hits.map(h => h.sha[0]), ['a']); assert.equal((await ask('"болот осушении"')).total, 0);
});

test('сначала новые и сначала старые: без года в конце, «ещё» без повторов', async t => {
  const year = b => b % 10 === 0 ? 'б. г.' : String(1990 + b % 31), name = b => String(b).padStart(4, '0');
  const { ask } = await setup(t, Array.from({ length: 60 }, (_, b) => one(name(b), 'מילה', { year: year(b) })), { budgetMs: 20000 }), years = new Map(Array.from({ length: 60 }, (_, b) => [sha(name(b)), b % 10 === 0 ? null : 1990 + b % 31]));
  for (const [sort, sign] of [['new', -1], ['old', 1]]) {
    const list = [...(await ask('מילה', { sort })).hits, ...(await ask('מילה', { sort, offset: 25 })).hits, ...(await ask('מילה', { sort, offset: 50 })).hits].map(h => h.sha);
    assert.equal(new Set(list).size, 60); const got = list.map(s => years.get(s)); assert.ok(got.slice(54).every(y => y === null));
    assert.deepEqual(got.slice(0, 54), [...got.slice(0, 54)].sort((a, b) => sign * (a - b)));
  }
});

test('набор книг изменился между страницами: список начинается заново, а не теряет строки', async t => {
  const name = b => String(b).padStart(4, '0'), { ask } = await setup(t, Array.from({ length: 40 }, (_, b) => one(name(b), 'מילה')));
  const all = Array.from({ length: 40 }, (_, i) => i + 1); await ask('מילה', { only: all });
  const r = await ask('מילה', { only: all.slice(5), offset: 25 }); assert.deepEqual([r.anew, r.total, r.hits.length], [true, 35, 25]);
});

test('все найденные книги целиком, даже когда первый взгляд был коротким', async t => {
  const name = b => String(b).padStart(4, '0'), { search } = await setup(t, Array.from({ length: 80 }, (_, b) => one(name(b), Array.from({ length: 40 }, () => 'מילה מיוחדת'))), { budgetMs: 1 });
  const got = await search.found('u1', { q: 'מיוחדת', lang: 'ru' }); assert.deepEqual([...got].sort(), Array.from({ length: 80 }, (_, b) => sha(name(b))).sort());
  assert.deepEqual(await search.found('u1', { q: 'אין כזה' }), []);
});

test('a word of every page is not weighed: one page of every book at once, the rest by the look to the end', async t => {
  const f = await people(t), lib = await f.store.open('u1');
  for (let b = 0; b < 30; b++) await lib.putBook(book({ id: 'abcdef'[b % 6] + b, title: 'כותר ' + b, list: Array.from({ length: 5 }, (_, n) => page(n, n ? 'וזה של הבית' : 'כאן אין')) }));
  const search = createSearch({ store: f.store, many: 50, budgetMs: 20000 }); f.closing.push(() => search.close());
  const only = (await lib.all('SELECT id FROM books ORDER BY id LIMIT 3')).map(b => b.id);
  const first = await search.query('u1', { q: 'של', limit: 50 }); assert.equal(first.exact, false); assert.ok(first.total > 10); assert.equal(first.places, first.total, 'different books');
  const end = await search.query('u1', { q: 'של', more: true }); assert.deepEqual([end.total, end.places, end.exact, end.done], [30, 120, true, true]);
  assert.deepEqual(await search.query('u1', { q: 'של', only }).then(r => [r.total, r.places, r.exact]), [3, 12, true], 'a few books are read whole');
});
