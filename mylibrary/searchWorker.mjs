// Search over one person's books, in a process of its own (see search.js). The same matcher as the browser and the PC program
// (public/js/knowledge/search.mjs); FTS only picks the pages to look at. Nothing about a query is ever logged.
import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';
import { plan, rank, reach, prepareSearch } from '../public/js/knowledge/search.mjs';

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const { projection, pointedTokens, expression } = require('./textIndex');
const { yearOf } = require('./catalog');

const SHORTLIST = 4000, STEP = 48, POINTED_BONUS = 0.3;
globalThis.fetch = async path => {
  if (path !== '/data/inflection/pealim-infl-v12.json.gz') throw Error('offline');
  return new Response(await readFile(new URL('../public' + path, import.meta.url)));
};
await prepareSearch();

const files = new Map();
const all = (db, sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));
const close = db => new Promise(ok => db.close(() => ok()));
async function open(file) {
  let entry = files.get(file);
  if (!entry) {
    if (files.size >= 6) { const [old, e] = files.entries().next().value; files.delete(old); await close(e.db); }
    const db = await new Promise((ok, no) => { const d = new sqlite3.Database(file, sqlite3.OPEN_READONLY, e => e ? no(e) : ok(d)); });
    db.configure('busyTimeout', 2000);
    entry = { db, version: null, books: null, byId: null };
  }
  files.delete(file); files.set(file, entry);
  const [{ data_version: version }] = await all(entry.db, 'PRAGMA data_version');
  if (version !== entry.version || !entry.books) {
    entry.books = (await all(entry.db, 'SELECT id,sha,title,title_ru,author,author_ru,year,description,format,pages FROM books ORDER BY title,id')).map(b => ({ ...b, yearN: yearOf(b.year),
      names: [b.title, b.title_ru, b.author, b.author_ru].map(projection) }));
    entry.words = new Map(); entry.about = new Map();   // a word of a name or of a description → the books that have it, in the order of the list
    const put = (map, k, i) => { const at = map.get(k); if (at) at.push(i); else map.set(k, [i]); };
    entry.books.forEach((b, i) => { for (const k of reach([b.title, b.title_ru, b.author, b.author_ru].join('\n'))) put(entry.words, k, i); for (const k of reach(b.description)) put(entry.about, k, i); });
    entry.byId = new Map(entry.books.map(b => [b.id, b]));
    entry.version = version;
    entry.last = null;
  }
  return entry;
}

const isMarked = /[\u05b0-\u05bc\u05c1\u05c2\u05c7]/;
// rank() cuts its preview 75 characters before the match; where the match stands inside the preview:
function markIn(text, hit) {
  let a = Math.max(0, hit.start - 75);
  if (a && /[\uDC00-\uDFFF]/.test(text[a])) a--;
  const from = hit.start - a + (a ? 1 : 0);
  return [from, from + hit.end - hit.start];
}

function namesFound({ books, words }, q, query) {
  const wanted = projection(query.replace(/["«»“”״]/g, '')).trim();
  if (!wanted) return [];
  const pointed = isMarked.test(query), literal = [], forms = [];
  // Only a book whose name has a word for every part of the question can match by its forms.
  const parts = q.parts.map(p => new Set([...p.keys()].flatMap(k => words.get(k) || [])));
  for (const [i, b] of books.entries()) {
    if (b.names.some(n => n.includes(wanted))) {
      if (pointed && ![b.title, b.title_ru, b.author, b.author_ru].some(v => v.normalize('NFKC').includes(query.normalize('NFKC')))) continue;
      literal.push({ book: b, field: b.names[0].includes(wanted) || b.names[1].includes(wanted) ? 'title' : 'author' });
    } else if (parts.every(p => p.has(i))) {
      const hit = rank(q, { text: '' }, { title: b.title + '\n' + b.title_ru, author: b.author + '\n' + b.author_ru });
      if (hit) forms.push({ book: b, field: hit.field });
    }
  }
  return [...literal, ...forms];
}

// Books whose description has every word of the question. A single word is taken by its key alone: thousands of
// descriptions are not read again for it, the place in the text is found when the book is shown.
function aboutFound({ books, about }, q, query, taken) {
  const wanted = projection(query.replace(/["«»“”״]/g, '')).trim(), out = [];
  if (!wanted || isMarked.test(query)) return out;
  const parts = q.parts.map(p => new Set([...p.keys()].flatMap(k => about.get(k) || [])));
  for (const i of [...(parts[0] || [])].sort((a, b) => a - b)) {
    const b = books[i];
    if (taken(b) || !parts.every(p => p.has(i)) || ((parts.length > 1 || q.exact) && !rank(q, { text: b.description }))) continue;
    out.push(b);
  }
  return out;
}

// One question: what has been looked at, how many pages match, the best page of every book. A page is kept as its
// number and its score only; its words are read again when it is shown.
const FEW = 1000;
const better = (a, b) => (b.pointed - a.pointed) || b.score - a.score || a.n - b.n;
function question(entry, asked, m) {
  const q = plan(m.q, m.lang), only = m.only ? new Set(m.only) : null, mine = b => !only || only.has(b.id);
  const names = new Map(q.parts.length ? namesFound(entry, q, m.q).filter(f => mine(f.book)).map((f, k) => [f.book.id, { field: f.field, k }]) : []);
  const abouts = new Map(q.parts.length ? aboutFound(entry, q, m.q, b => !mine(b) || names.has(b.id)).map((b, k) => [b.id, k]) : []);
  return { asked, q, only: only && JSON.stringify(m.only), sort: m.sort, names, abouts, marked: pointedTokens(m.q), expr: q.parts.length ? expression(q.groups) : '', checked: new Set(), found: new Map(), pages: 0,
    from: -1, complete: true, spent: 0, order: [], shown: 0, better: 0 };
}
// The pages of these books only.
const within = (s, sql) => [sql.replace('/*only*/', s.only ? 'AND (rowid>>16) IN (SELECT value FROM json_each(?))' : ''), s.only ? [s.only] : []];
async function readBlock(entry, bookId, first) {
  const [row] = await all(entry.db, 'SELECT data FROM blocks WHERE book_id=? AND first=?', [bookId, first]);
  return row ? JSON.parse(inflateRawSync(row.data)) : null;
}
async function look(entry, s, rowids, each) {
  const wanted = new Map();   // pages of one block are unpacked together
  for (const rowid of rowids) {
    const bookId = Math.floor(rowid / 65536), n = rowid % 65536, key = bookId + ':' + (n - n % 16);
    if (!wanted.has(key)) wanted.set(key, { bookId, first: n - n % 16, pages: [] });
    wanted.get(key).pages.push(n);
  }
  for (const { bookId, first, pages } of wanted.values()) {
    const block = entry.byId.has(bookId) && await readBlock(entry, bookId, first);
    if (!block) continue;
    for (const n of pages) {
      const text = block[n - first]?.text, hit = text && rank(s.q, { text });
      if (!hit) continue;
      if (each) { each(n, text, hit); continue; }
      const read = s.marked.length ? pointedTokens(text.slice(hit.start, hit.end)) : null, page = { n, score: hit.score, pointed: read && s.marked.every(w => read.includes(w)) ? 1 : 0 };
      const book = s.found.get(bookId);
      s.pages++;
      if (!book) s.found.set(bookId, { places: 1, best: page }); else { book.places++; if (better(book.best, page) > 0) book.best = page; }
    }
  }
}
// One line for a book: found by its name, by its text, by both, or by its description.
function ordered(entry, s) {
  const lines = new Map(), at = (id, score, field, n) => { const l = lines.get(id); if (l) { l.score += score; l.field = field; l.n = n; } else lines.set(id, { id, score, field, n }); };
  [...s.found].sort((a, b) => b[1].best.score - a[1].best.score || a[0] - b[0]).forEach(([id, { best }], k) => at(id, 1.3 / (12 + k) + best.score * 0.002 + (best.pointed ? POINTED_BONUS : 0), 'text', best.n));
  for (const [id, { field, k }] of s.names) at(id, 1.3 / (12 + k) + 0.018, field, 0);
  for (const [id, k] of s.abouts) if (!lines.has(id)) at(id, 1.3 / (12 + k) + 0.010, 'about', 0);
  const list = [...lines.values()].sort((a, b) => b.score - a.score || a.id - b.id);
  if (s.sort !== 'new' && s.sort !== 'old') return list;
  const year = l => entry.byId.get(l.id)?.yearN ?? null, sign = s.sort === 'new' ? -1 : 1;
  return list.sort((a, b) => (year(a) === null) - (year(b) === null) || sign * ((year(a) ?? 0) - (year(b) ?? 0)));
}
const totals = s => { let extra = 0; for (const id of s.names.keys()) if (!s.found.has(id)) extra++; for (const id of s.abouts.keys()) if (!s.found.has(id)) extra++; return { total: s.found.size + extra, places: s.pages, exact: s.complete }; };
const place = (n, text, hit) => ({ n, snippet: hit.snippet, mark: markIn(text, hit), start: hit.start, end: hit.end });
const nowhere = { n: 0, snippet: null, mark: null, start: null, end: null };
async function screen(entry, s, offset, limit) {
  const hits = [];
  for (const l of s.order.slice(offset, offset + limit)) {
    const book = entry.byId.get(l.id);
    const text = l.field === 'text' ? (await readBlock(entry, book.id, l.n - l.n % 16))?.[l.n % 16]?.text : l.field === 'about' ? book.description : null, hit = text && rank(s.q, { text });
    hits.push({ sha: book.sha, title: book.title, titleRu: book.title_ru, author: book.author, authorRu: book.author_ru, year: book.year, pages: book.format === 'pdf' ? book.pages : null, ...(hit ? place(l.n, text, hit) : { ...nowhere, n: l.n }),
      ...(l.field === 'about' && { start: null, end: null, snippet: hit?.snippet ?? book.description.slice(0, 170), mark: hit ? markIn(text, hit) : [0, 0] }), field: l.field, places: s.found.get(l.id)?.places || 0 });
  }
  s.shown = Math.max(s.shown, offset + hits.length);
  return { ...totals(s), hits };
}

const name = m => [m.lang, m.sort || 'match', m.q, m.only ? createHash('sha256').update(m.only.join()).digest('hex') : '*'].join('|');
async function search(m) {
  const { file, offset, limit, budgetMs, many, id } = m, entry = await open(file), asked = name(m), last = entry.last;
  // «Ещё» goes on with the same list: a new look would stop at another page and repeat or lose books.
  if (last?.asked === asked && (offset || last.ended)) {
    if (!offset && last.final) { last.order = last.final; last.shown = 0; last.better = 0; }
    return screen(entry, last, offset, limit);
  }
  const started = performance.now(), late = () => performance.now() - started > budgetMs, s = question(entry, asked, m);
  async function walk(expr, cap) {
    if (!expr) return;
    const [few, only] = within(s, `SELECT rowid FROM terms WHERE terms MATCH ? /*only*/ ORDER BY rowid LIMIT ${FEW + 1}`), [best] = within(s, 'SELECT rowid FROM terms WHERE terms MATCH ? /*only*/ ORDER BY rank LIMIT ?'), [each] = within(s, 'SELECT rowid FROM terms WHERE terms MATCH ? /*only*/ ORDER BY rowid LIMIT ?');
    // A few books of a very frequent word: their pages are taken as they stand, weighing all the others takes seconds.
    let rows = s.only ? await all(entry.db, few, [expr, ...only]) : null;
    if (!rows || rows.length > FEW) {
      const [{ n }] = await all(entry.db, 'SELECT count(*) n FROM (SELECT 1 FROM terms WHERE terms MATCH ? LIMIT ?)', [expr, many]);
      if (n >= many) {
        // A word of nearly every page: weighing takes seven seconds and says nothing. One page of each book is enough for
        // the first screen, the rest comes with the look to the end.
        const books = new Set();
        rows = (await all(entry.db, each, [expr, ...only, many])).filter(r => { const b = Math.floor(r.rowid / 65536); return !books.has(b) && books.add(b); });
        s.complete = false;
      } else rows = await all(entry.db, best, [expr, ...only, cap]);
    }
    if (rows.length === cap) s.complete = false;
    for (let i = 0; i < rows.length; i += STEP) {
      if (cancelled.has(id)) return;
      const part = rows.slice(i, i + STEP).map(r => r.rowid).filter(r => !s.checked.has(r));
      for (const r of part) s.checked.add(r);
      await look(entry, s, part);
      if (late() && i + STEP < rows.length) { s.complete = false; return; }
    }
  }
  if (s.marked.length) await walk(s.marked.map(t => `"${t}"`).join(' AND '), 400);
  if (!cancelled.has(id)) await walk(s.expr, SHORTLIST);
  if (cancelled.has(id)) return null;
  s.order = ordered(entry, s); s.ended = s.complete;
  entry.last = s;
  // The set of books has changed since the first screen: the list begins anew and says so.
  return offset ? { ...await screen(entry, s, 0, limit), anew: true } : screen(entry, s, 0, limit);
}
// The rest of the same question, a few hundredths of a second at a time: somebody else's question may stand between two
// parts. The pages go in the order of the books, so a block is unpacked once.
async function goOn(m) {
  const { file, sliceMs, wholeMs } = m, entry = await open(file), s = entry.last;
  if (s?.asked !== name(m)) return null;
  const started = performance.now(), [next, only] = within(s, 'SELECT rowid FROM terms WHERE terms MATCH ? /*only*/ AND rowid>? ORDER BY rowid LIMIT 2000');
  while (!s.ended && performance.now() - started < sliceMs) {
    s.rows ||= []; s.at ||= 0;
    if (s.at >= s.rows.length) {
      s.rows = (await all(entry.db, next, [s.expr, ...only, s.from])).map(r => r.rowid); s.at = 0;
      if (!s.rows.length) { s.complete = s.ended = true; break; }
      s.from = s.rows[s.rows.length - 1];
    }
    const part = s.rows.slice(s.at, s.at += 16).filter(r => !s.checked.has(r));
    if (part.length) await look(entry, s, part);
  }
  s.spent += performance.now() - started;
  if (!s.ended && s.spent > wholeMs) s.ended = true;   // the number stays «more than»
  if (s.ended && !s.final) {
    // What has been shown stays where it is; the rest follows in the true order.
    const shown = s.order.slice(0, s.shown), seen = new Set(shown.map(l => l.id));
    s.final = ordered(entry, s); s.better = s.final.slice(0, s.shown).filter(l => !seen.has(l.id)).length;
    s.order = [...shown, ...s.final.filter(l => !seen.has(l.id))]; s.rows = []; s.checked.clear();
  }
  if (m.books) return { done: s.ended, books: s.ended ? s.order.map(l => entry.byId.get(l.id).sha) : null };
  return { hits: [], ...totals(s), better: s.better, done: s.ended };
}
// Every place in one book, in the order of its pages.
async function inBook({ file, q: query, lang, sha, offset, limit }) {
  const entry = await open(file), book = entry.books.find(b => b.sha === sha), q = plan(query, lang), hits = [];
  if (!book) return { missing: true };
  if (!q.parts.length) return { hits, more: false };
  const rows = (await all(entry.db, 'SELECT rowid FROM terms WHERE terms MATCH ? AND rowid BETWEEN ? AND ? ORDER BY rowid', [expression(q.groups), book.id * 65536, book.id * 65536 + 65535])).map(r => r.rowid);
  for (let i = 0; i < rows.length && hits.length <= offset + limit; i += 16) await look(entry, { q, marked: [] }, rows.slice(i, i + 16), (n, text, hit) => hits.push(place(n, text, hit)));
  return { hits: hits.slice(offset, offset + limit), more: hits.length > offset + limit };
}

const cancelled = new Set();
const say = m => { if (process.connected) process.send(m, () => {}); };
process.on('disconnect', () => process.exit());   // the server is gone
process.on('message', async m => {
  if (m.type === 'cancel') { cancelled.add(m.id); return; }
  if (m.type === 'hang' && process.argv[2] === 'testing') for (;;); // the test of a stuck thread
  if (m.type === 'drop') {
    const e = files.get(m.file); files.delete(m.file);
    if (e) await close(e.db);
    say({ id: m.id, result: {} });
    return;
  }
  try { say({ id: m.id, result: m.type === 'warm' ? (await open(m.file), {}) : m.type === 'more' ? await goOn(m) : m.type === 'book' ? await inBook(m) : await search(m) }); }
  catch (e) { say({ id: m.id, error: String(e?.code || e?.name || 'ERROR').slice(0, 40) }); }
  finally { cancelled.delete(m.id); }
});
say({ ready: true });
