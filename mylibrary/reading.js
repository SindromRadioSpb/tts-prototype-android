'use strict';
// What the reader sees: the home screen, a shelf, a book opened at the reading place shared by all devices.
const { shelfTitle } = require('./shelves');
const fail = code => Object.assign(new Error(code), { code });
const HOME_BOOKS = 12, SHELF_PAGE = 60, LEAVES_MAX = 40, AROUND = 2, LIVE_MS = 5 * 60 * 1000;
const letters = s => String(s).replace(/^[^\p{L}\p{N}]+/u, '');
const collator = new Intl.Collator(['he', 'ru', 'en'], { numeric: true });
const integer = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

function createReading({ db, store, now = () => new Date().toISOString(), portions = {} }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const catalogs = new WeakMap();

  // The list of books without texts, kept while the file does not change.
  async function catalog(userId) {
    const lib = await store.has(userId) ? await store.open(userId) : null;
    if (!lib) return { books: [], byShelf: new Map(), bySha: new Map() };
    const { data_version: version } = await lib.get('PRAGMA data_version');
    const kept = catalogs.get(lib);
    if (kept?.version === version) return kept;
    const books = (await lib.all('SELECT sha,title,title_ru,author,author_ru,shelf,folder,pages,format,added_at FROM books')).map(b => ({ sha: b.sha, title: b.title, titleRu: b.title_ru,
      author: b.author, authorRu: b.author_ru, pages: b.pages, format: b.format, shelf: b.shelf, folder: b.folder, addedAt: b.added_at, key: letters(b.title) }));
    books.sort((a, b) => collator.compare(a.key, b.key));
    const byShelf = new Map();
    for (const b of books) { if (!byShelf.has(b.shelf)) byShelf.set(b.shelf, []); byShelf.get(b.shelf).push(b); }
    const next = { lib, version, books, byShelf, bySha: new Map(books.map(b => [b.sha, b])) };
    catalogs.set(lib, next);
    return next;
  }
  const card = b => ({ sha: b.sha, title: b.title, titleRu: b.titleRu, author: b.author, authorRu: b.authorRu });

  async function opened(userId, sha) {
    const lib = await store.has(userId) ? await store.open(userId) : null;
    const book = lib && await lib.book(String(sha));
    if (!book) throw fail('BOOK_NOT_FOUND');
    return { lib, book };
  }
  async function place(userId, sha, pages) {
    const [row] = await all('SELECT n,off,at FROM library_positions WHERE user_id=? AND sha=?', [userId, sha]);
    if (!row) return null;
    return row.n < pages ? { n: row.n, offset: row.off, at: row.at } : { n: pages - 1, offset: 0, at: row.at };
  }
  const leafOf = (starts, n) => { let a = 0, b = starts.length - 1; while (a < b) { const m = (a + b + 1) >> 1; if (starts[m] <= n) a = m; else b = m - 1; } return a; };
  async function leavesFrom(lib, book, starts, from, count) {
    const last = Math.min(starts.length, from + count);
    if (from >= last) return [];
    const end = starts[last] ?? book.pages, pages = await lib.pages(book.sha, starts[from], end - starts[from]);
    return Array.from({ length: last - from }, (_, k) => {
      const i = from + k, stop = starts[i + 1] ?? book.pages;
      return { i, pages: pages.filter(p => p.n >= starts[i] && p.n < stop)
        .map(p => ({ n: p.n, printed: p.printed, chapter: p.chapter, text: p.needsOcr ? '' : p.text, needsOcr: p.needsOcr })) };
    });
  }
  async function pageOfAnchor(lib, book, anchor) {
    const pdf = /^pdf:(\d+)/.exec(anchor);
    if (pdf) return Math.min(Number(pdf[1]) - 1, book.pages - 1);
    for (const wanted of [anchor, anchor.split(':').slice(0, anchor.startsWith('epub') ? 3 : 2).join(':')])
      for (let n = 0; n < book.pages; n += 160) { const hit = (await lib.pages(book.sha, n, 160)).find(p => p.anchor === wanted); if (hit) return hit.n; }
    return 0;
  }

  return {
    async home(userId) {
      const { lib, books, byShelf, bySha } = await catalog(userId);
      const read = (await all('SELECT sha,n FROM library_positions WHERE user_id=? ORDER BY at DESC LIMIT 200', [userId])).filter(p => bySha.has(p.sha));
      const recent = new Map(read.map((p, i) => [p.sha, i]));
      const shelves = [...byShelf].map(([id, list]) => ({ id, title: shelfTitle(id, list[0].folder), count: list.length,
        rank: Math.min(...list.map(b => recent.get(b.sha) ?? Infinity)),
        books: [...list.filter(b => recent.has(b.sha)).sort((a, b) => recent.get(a.sha) - recent.get(b.sha)), ...list.filter(b => !recent.has(b.sha))].slice(0, HOME_BOOKS).map(card) }))
        .sort((a, b) => a.rank - b.rank || b.count - a.count || (a.id < b.id ? -1 : 1)).map(({ rank, ...s }) => s);
      let reading = null;
      if (read[0]) {
        const b = bySha.get(read[0].sha), n = Math.min(read[0].n, b.pages - 1), chapters = await lib.chapters(b.sha);
        reading = { ...card(b), page: n + 1, pages: b.pages, format: b.format, percent: b.pages > 1 ? Math.round(100 * n / (b.pages - 1)) : 0,
          chapter: chapters.filter(c => c.n <= n).at(-1)?.title || null };
      }
      return { reading, shelves, total: books.length, upload: lib ? await uploading(lib) : null };
    },
    async shelf(userId, id, { sort = 'title', offset = 0 } = {}) {
      const { byShelf } = await catalog(userId), list = byShelf.get(id);
      if (!list) throw fail('SHELF_NOT_FOUND');
      const order = sort === 'author' ? [...list].sort((a, b) => !a.author - !b.author || collator.compare(letters(a.author), letters(b.author)))
        : sort === 'recent' ? [...list].sort((a, b) => a.addedAt < b.addedAt ? 1 : a.addedAt > b.addedAt ? -1 : 0) : list;
      const from = integer(offset, 1e6) ? offset : 0;
      return { id, title: shelfTitle(id, list[0].folder), count: list.length, books: order.slice(from, from + SHELF_PAGE).map(card) };
    },
    async book(userId, sha, { n, anchor } = {}) {
      const { lib, book } = await opened(userId, sha);
      const starts = await lib.leaves(sha), saved = await place(userId, sha, book.pages);
      const target = typeof anchor === 'string' && anchor.length < 60 ? await pageOfAnchor(lib, book, anchor) : integer(n, book.pages - 1) ? n : null;
      const leaf = leafOf(starts, target ?? saved?.n ?? 0);
      const from = Math.max(0, Math.min(leaf - AROUND, starts.length - 2 * AROUND - 1));
      return { book: { ...card(book), format: book.format, pages: book.pages, version: book.textSha, needsOcr: book.needsOcr, removable: await lib.removable(sha), year: book.year, description: book.description },
        chapters: await lib.chapters(sha), place: saved || { n: 0, offset: 0 }, target, leaf, leafCount: starts.length,
        starts: book.format === 'pdf' ? null : starts, leaves: await leavesFrom(lib, book, starts, from, 2 * AROUND + 1) };
    },
    async pages(userId, sha, { from = 0, count = 4 } = {}) {
      const { lib, book } = await opened(userId, sha);
      if (!integer(from, 1e6)) throw fail('PLACE_INVALID');
      return { leaves: await leavesFrom(lib, book, await lib.leaves(sha), from, Math.min(LEAVES_MAX, Math.max(1, count | 0))) };
    },
    // The later reading wins whatever order the devices report in; a clock ahead of the server counts as now.
    async setPlace(userId, sha, { n, offset, at } = {}) {
      if (!integer(n, 65535) || !integer(offset, 1e8) || typeof at !== 'string' || !(Date.parse(at) > 0)) throw fail('PLACE_INVALID');
      const { book } = await opened(userId, sha);
      const when = new Date(Math.min(Date.parse(at), Date.parse(now()))).toISOString();
      const changed = await run(`INSERT INTO library_positions(user_id,sha,n,off,at) VALUES(?,?,?,?,?)
        ON CONFLICT(user_id,sha) DO UPDATE SET n=excluded.n,off=excluded.off,at=excluded.at WHERE excluded.at>=library_positions.at`,
        [userId, sha, Math.min(n, book.pages - 1), offset, when]);
      const saved = await place(userId, sha, book.pages);
      if (changed) await portions.advance?.(userId, sha, saved);
      return { place: saved };
    }
  };

  // «2 214 из 6 503»: a scan that is still bringing books in.
  async function uploading(lib) {
    const [scan] = await lib.all(`SELECT s.id,MAX(COUNT(DISTINCT f.sha),s.listed) total,COUNT(DISTINCT b.sha) done,MAX(s.started_at,COALESCE(MAX(b.added_at),'')) at
      FROM scans s JOIN files f ON f.scan_id=s.id LEFT JOIN books b ON b.sha=f.sha WHERE s.finished_at IS NULL GROUP BY s.id ORDER BY at DESC LIMIT 1`);
    if (!scan || scan.done >= scan.total || Date.parse(now()) - Date.parse(scan.at) > LIVE_MS) return null;
    return { done: scan.done, total: scan.total };
  }
}

module.exports = { createReading };
