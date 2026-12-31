'use strict';
// Rehearsal of «Моя библиотека» on a whole real library, on this computer only. Prints numbers, never titles or texts.
//   node scripts/premium/library-rehearsal.cjs fill  <index.sqlite> <folder outside the repository>
//   node scripts/premium/library-rehearsal.cjs check <index.sqlite> <folder>
//   node scripts/premium/library-rehearsal.cjs search <folder> <queries.json>
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createLibraryStore } = require('../../mylibrary/store');
const { textVersion } = require('../../mylibrary/textVersion');
const { shelfOf } = require('../../mylibrary/shelves');
const { createSearch } = require('../../mylibrary/search');
const USER = 'rehearsal';
const [mode, ...args] = process.argv.slice(2);
const outside = dir => { const p = path.resolve(dir); if (p.startsWith(path.resolve(__dirname, '../..') + path.sep)) throw Error('Choose a folder outside the repository'); return p; };
const open = file => new Promise((ok, no) => { const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, e => e ? no(e) : ok(db)); });
const all = (db, sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));
const pagesOf = async (db, sha) => (await all(db, 'SELECT n,anchor,printed,body,ocr,needs_ocr,chapter FROM pages WHERE sha=? AND active=1 ORDER BY n', [sha]))
  .map(r => ({ n: r.n, anchor: r.anchor, printed: r.printed, chapter: r.chapter, text: r.body, needsOcr: !!r.needs_ocr, ocr: !!r.ocr }));
const DOCS = "SELECT sha,title,author,format,kind,year FROM docs WHERE active=1 ORDER BY sha";

async function fill(index, dir) {
  const db = await open(index), store = createLibraryStore({ dir: outside(dir) }), lib = await store.open(USER);
  const docs = await all(db, DOCS), t = Date.now();
  let books = 0, pages = 0;
  for (const d of docs) {
    const meta = { title: d.title || '', author: d.author || '', format: d.format, kind: d.kind || '', year: d.year || '' };
    const list = await pagesOf(db, d.sha);
    if (list.length) { await lib.putBook({ sha: d.sha, meta: { ...meta, shelf: shelfOf(meta).id }, pages: list }); books++; pages += list.length; }
    if (books % 500 === 0) console.log(JSON.stringify({ books, pages, seconds: Math.round((Date.now() - t) / 1000), mb: Math.round(await store.bytes(USER) / 1e6) }));
  }
  await store.closeAll();
  console.log(JSON.stringify({ done: true, books, pages, seconds: Math.round((Date.now() - t) / 1000), mb: Math.round(fs.statSync(store.fileOf(USER)).size / 1e6) }));
}
async function check(index, dir) {
  const db = await open(index), store = createLibraryStore({ dir: outside(dir) }), lib = await store.open(USER);
  const out = { books: 0, pages: 0, needsOcr: 0, missing: 0, different: 0 };
  for (const d of await all(db, DOCS)) {
    const list = await pagesOf(db, d.sha), book = await lib.book(d.sha);
    if (!book) { out.missing++; continue; }
    out.books++; out.pages += book.pages; out.needsOcr += book.needsOcr;
    if (textVersion(list) !== book.textSha || textVersion(await lib.pages(d.sha, 0, book.pages)) !== book.textSha) out.different++;
  }
  await store.closeAll();
  console.log(JSON.stringify(out));
}
async function search(dir, file) {
  const store = createLibraryStore({ dir: outside(dir) }), s = createSearch({ store }), times = [];
  const warm = Date.now(); await s.query(USER, { q: 'שלום' });
  console.log(JSON.stringify({ firstMs: Date.now() - warm }));
  for (const [i, q] of JSON.parse(fs.readFileSync(file, 'utf8')).entries()) {
    const t = performance.now(), r = await s.query(USER, { q });
    times.push(performance.now() - t);
    console.log(JSON.stringify({ i, ms: Math.round(times.at(-1)), total: r.total, exact: r.exact, shown: r.hits.length }));
  }
  times.sort((a, b) => a - b);
  console.log(JSON.stringify({ p50: Math.round(times[times.length >> 1]), p95: Math.round(times[Math.floor(times.length * 0.95)]), rssMb: Math.round(process.memoryUsage().rss / 1e6) }));
  await s.close(); await store.closeAll();
}
({ fill, check, search })[mode](...args).catch(e => { console.error(e.code || e.name, mode); process.exitCode = 1; });
