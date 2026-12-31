// Search over one person's books, in a process of its own (see search.js). The same matcher as the browser and the PC program
// (public/js/knowledge/search.mjs); FTS only picks the pages to look at. Nothing about a query is ever logged.
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { inflateRawSync } from 'node:zlib';
import { plan, rank, reach, prepareSearch } from '../public/js/knowledge/search.mjs';

const require = createRequire(import.meta.url);
const sqlite3 = require('sqlite3');
const { projection, pointedTokens, expression } = require('./textIndex');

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
    entry.books = (await all(entry.db, 'SELECT id,sha,title,title_ru,author,author_ru FROM books ORDER BY title,id')).map(b => ({ ...b,
      names: [b.title, b.title_ru, b.author, b.author_ru].map(projection) }));
    entry.words = new Map();   // a word of a name → the books that have it, in the order of the list
    entry.books.forEach((b, i) => { for (const k of reach([b.title, b.title_ru, b.author, b.author_ru].join('\n'))) { const at = entry.words.get(k); if (at) at.push(i); else entry.words.set(k, [i]); } });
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

async function search({ file, q: query, lang, offset, limit, budgetMs, id }) {
  const entry = await open(file), q = plan(query, lang);
  // «Ещё» goes on with the same list: a new look would stop at another page and repeat or lose books.
  const asked = lang + '|' + query;
  if (offset && entry.last?.asked === asked) return screen(entry.last, offset, limit);
  const started = performance.now(), late = () => performance.now() - started > budgetMs;
  const hits = new Map(), checked = new Set();
  let complete = true;
  const marked = pointedTokens(query);

  async function look(rows) {
    // Pages of one block are unpacked together.
    const wanted = new Map();
    for (const { rowid } of rows) {
      if (checked.has(rowid)) continue;
      checked.add(rowid);
      const bookId = Math.floor(rowid / 65536), n = rowid % 65536, key = bookId + ':' + (n - n % 16);
      if (!wanted.has(key)) wanted.set(key, { bookId, first: n - n % 16, pages: [] });
      wanted.get(key).pages.push(n);
    }
    for (const { bookId, first, pages } of wanted.values()) {
      const book = entry.byId.get(bookId);
      const [row] = book ? await all(entry.db, 'SELECT data FROM blocks WHERE book_id=? AND first=?', [bookId, first]) : [];
      if (!row) continue;
      const block = JSON.parse(inflateRawSync(row.data));
      for (const n of pages) {
        const text = block[n - first]?.text, hit = text && rank(q, { text });
        if (!hit) continue;
        const found = pointedTokens(text.slice(hit.start, hit.end));
        hits.set(bookId * 65536 + n, { book, n, hit, mark: markIn(text, hit), pointed: marked.length > 0 && marked.every(w => found.includes(w)) });
      }
    }
  }
  async function walk(expr, cap) {
    if (!expr) return;
    const rows = await all(entry.db, 'SELECT rowid FROM terms WHERE terms MATCH ? ORDER BY rank LIMIT ?', [expr, cap]);
    if (rows.length === cap) complete = false;
    for (let i = 0; i < rows.length; i += STEP) {
      if (cancelled.has(id)) return;
      await look(rows.slice(i, i + STEP));
      if (late() && i + STEP < rows.length) { complete = false; return; }
    }
  }
  if (q.parts.length) {
    if (marked.length) await walk(marked.map(t => `"${t}"`).join(' AND '), 400);
    if (cancelled.has(id)) return null;
    await walk(expression(q.groups), SHORTLIST);
  }
  if (cancelled.has(id)) return null;

  // The order of the PC program: retrieval.py, search().
  const results = new Map();
  [...hits].sort((a, b) => b[1].hit.score - a[1].hit.score || a[0] - b[0]).forEach(([key, h], k) => results.set(key, {
    score: 1.3 / (12 + k) + h.hit.score * 0.002 + (h.pointed ? POINTED_BONUS : 0),
    book: h.book, n: h.n, snippet: h.hit.snippet, mark: h.mark, start: h.hit.start, end: h.hit.end, field: 'text' }));
  if (q.parts.length) namesFound(entry, q, query).forEach(({ book, field }, k) => {
    const key = book.id * 65536, prior = results.get(key), score = 1.3 / (12 + k) + 0.018;
    if (prior) { prior.score = Math.max(prior.score, score); prior.field = field; }
    else results.set(key, { score, book, n: 0, snippet: null, mark: null, start: null, end: null, field });
  });
  entry.last = { asked, complete, order: [...results].sort((a, b) => b[1].score - a[1].score || a[0] - b[0]) };
  return screen(entry.last, offset, limit);
}
function screen({ order, complete }, offset, limit) {
  return { total: order.length, exact: complete, hits: order.slice(offset, offset + limit).map(([, r]) => ({ sha: r.book.sha, title: r.book.title,
    titleRu: r.book.title_ru, author: r.book.author, authorRu: r.book.author_ru, n: r.n, snippet: r.snippet, mark: r.mark, start: r.start, end: r.end, field: r.field })) };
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
  try { say({ id: m.id, result: m.type === 'warm' ? (await open(m.file), {}) : await search(m) }); }
  catch (e) { say({ id: m.id, error: String(e?.code || e?.name || 'ERROR').slice(0, 40) }); }
  finally { cancelled.delete(m.id); }
});
say({ ready: true });
