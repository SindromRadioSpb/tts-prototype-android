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

// One question: what has been looked at, how many pages match, the best of them. A page is kept as its number and its
// score only; its words are read again when it is shown, so half a million found pages cost nothing.
const KEEP = 4000;
const better = (a, b) => (b.pointed - a.pointed) || b.score - a.score || a.key - b.key;
function question(entry, asked, query, lang) {
  const q = plan(query, lang), names = new Map(q.parts.length ? namesFound(entry, q, query).map((f, k) => [f.book.id * 65536, { ...f, k }]) : []);
  return { asked, q, names, marked: pointedTokens(query), expr: q.parts.length ? expression(q.groups) : '', checked: new Set(), best: [], pages: 0, both: 0,
    from: -1, complete: true, spent: 0, order: [], shown: 0, better: 0 };
}
async function readBlock(entry, bookId, first) {
  const [row] = await all(entry.db, 'SELECT data FROM blocks WHERE book_id=? AND first=?', [bookId, first]);
  return row ? JSON.parse(inflateRawSync(row.data)) : null;
}
async function look(entry, s, rowids) {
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
      const key = bookId * 65536 + n, found = s.marked.length ? pointedTokens(text.slice(hit.start, hit.end)) : null;
      s.pages++; if (s.names.has(key)) s.both++;
      s.best.push({ key, score: hit.score, pointed: found && s.marked.every(w => found.includes(w)) ? 1 : 0 });
    }
  }
  if (s.best.length > KEEP * 2) { s.best.sort(better); s.best = s.best.filter((h, i) => i < KEEP || s.names.has(h.key)); }
}
// The order of the PC program: retrieval.py, search().
function ordered(s) {
  const results = new Map();
  s.best.sort((a, b) => b.score - a.score || a.key - b.key).forEach((h, k) => results.set(h.key, { key: h.key, score: 1.3 / (12 + k) + h.score * 0.002 + (h.pointed ? POINTED_BONUS : 0), field: 'text' }));
  for (const [key, { field, k }] of s.names) {
    const prior = results.get(key), score = 1.3 / (12 + k) + 0.018;
    if (prior) { prior.score = Math.max(prior.score, score); prior.field = field; } else results.set(key, { key, score, field, name: true });
  }
  return [...results.values()].sort((a, b) => b.score - a.score || a.key - b.key);
}
async function screen(entry, s, offset, limit) {
  const hits = [];
  for (const r of s.order.slice(offset, offset + limit)) {
    const book = entry.byId.get(Math.floor(r.key / 65536)), n = r.key % 65536;
    const text = r.name ? null : (await readBlock(entry, book.id, n - n % 16))?.[n % 16]?.text, hit = text && rank(s.q, { text });
    hits.push({ sha: book.sha, title: book.title, titleRu: book.title_ru, author: book.author, authorRu: book.author_ru, n,
      snippet: hit ? hit.snippet : null, mark: hit ? markIn(text, hit) : null, start: hit ? hit.start : null, end: hit ? hit.end : null, field: r.field });
  }
  s.shown = Math.max(s.shown, offset + hits.length);
  return { total: s.pages + s.names.size - s.both, exact: s.complete, hits };
}

async function search({ file, q: query, lang, offset, limit, budgetMs, id }) {
  const entry = await open(file), asked = lang + '|' + query, last = entry.last;
  // «Ещё» goes on with the same list: a new look would stop at another page and repeat or lose books.
  if (last?.asked === asked && (offset || last.ended)) {
    if (!offset && last.final) { last.order = last.final; last.shown = 0; last.better = 0; }
    return screen(entry, last, offset, limit);
  }
  const started = performance.now(), late = () => performance.now() - started > budgetMs, s = question(entry, asked, query, lang);
  async function walk(expr, cap) {
    if (!expr) return;
    const rows = await all(entry.db, 'SELECT rowid FROM terms WHERE terms MATCH ? ORDER BY rank LIMIT ?', [expr, cap]);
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
  s.order = ordered(s); s.ended = s.complete;
  entry.last = s;
  return screen(entry, s, offset, limit);
}
// The rest of the same question, a few hundredths of a second at a time: somebody else's question may stand between two
// parts. The pages go in the order of the books, so a block is unpacked once.
async function goOn({ file, q: query, lang, sliceMs, wholeMs }) {
  const entry = await open(file), s = entry.last;
  if (s?.asked !== lang + '|' + query) return null;
  const started = performance.now();
  while (!s.ended && performance.now() - started < sliceMs) {
    s.rows ||= []; s.at ||= 0;
    if (s.at >= s.rows.length) {
      s.rows = (await all(entry.db, 'SELECT rowid FROM terms WHERE terms MATCH ? AND rowid>? ORDER BY rowid LIMIT 2000', [s.expr, s.from])).map(r => r.rowid); s.at = 0;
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
    const shown = s.order.slice(0, s.shown), seen = new Set(shown.map(r => r.key));
    s.final = ordered(s); s.better = s.final.slice(0, s.shown).filter(r => !seen.has(r.key)).length;
    s.order = [...shown, ...s.final.filter(r => !seen.has(r.key))]; s.rows = []; s.checked.clear();
  }
  return { hits: [], total: s.pages + s.names.size - s.both, exact: s.complete, better: s.better, done: s.ended };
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
  try { say({ id: m.id, result: m.type === 'warm' ? (await open(m.file), {}) : m.type === 'more' ? await goOn(m) : await search(m) }); }
  catch (e) { say({ id: m.id, error: String(e?.code || e?.name || 'ERROR').slice(0, 40) }); }
  finally { cancelled.delete(m.id); }
});
say({ ready: true });
