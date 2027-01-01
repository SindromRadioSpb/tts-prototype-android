'use strict';
// What the reader sees: the home screen, a shelf, a book opened at the reading place shared by all devices.
const { shelfTitle, sectionTitle } = require('./shelves');
const { createCatalog, collator } = require('./catalog');
const { STAR } = require('./marks');
const { cleanFilter, isEmpty, choose, facets, sortBooks, authors } = require('./filter');
const fail = code => Object.assign(new Error(code), { code });
const HOME_BOOKS = 12, SHELF_PAGE = 60, LEAVES_MAX = 40, AROUND = 2, LIVE_MS = 5 * 60 * 1000;
const integer = (v, max) => Number.isInteger(v) && v >= 0 && v <= max;

function createReading({ db, store, now = () => new Date().toISOString(), portions = {}, study = async () => [], marks = null, shelves = null, finds = null }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const { load: catalog } = createCatalog({ store });

  // What the filter needs beside the catalogue: the opened books, the last first, and what dot has done.
  async function context(userId) {
    const [positions, courses, tags, labels] = await Promise.all([all('SELECT sha FROM library_positions WHERE user_id=? ORDER BY at DESC', [userId]), study(userId), marks?.of(userId), marks?.labels(userId)]);
    const states = new Map(courses.map(c => [c.sha, new Set(['ordered', ...(c.ready ? ['parts'] : []), ...(c.status === 'done' ? ['whole'] : [])])])), none = new Set();
    return { opened: new Set(positions.map(p => p.sha)), studyOf: sha => states.get(sha) || none, tagsOf: sha => tags?.get(sha) || none, labels: labels || new Map(), year: Number(now().slice(0, 4)) };
  }
  // The star and the names of the other tags of a book.
  const marked = (ctx, sha) => { const own = ctx.tagsOf(sha); return { star: own.has(STAR), tags: [...own].filter(t => t !== STAR).map(t => ctx.labels.get(t) || t).sort(collator.compare) }; };
  const line = (b, ctx) => ({ ...card(b), year: b.year, pages: b.format === 'pdf' ? b.pages : null, ...marked(ctx, b.sha) });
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

  // «Мои полки»: the starred books by themselves first. A shelf with words is only named: a search for each would hold the screen.
  async function own(userId) {
    const [{ books }, list, ctx] = [await catalog(userId), await shelves?.list(userId) || [], await context(userId)];
    const star = { id: 'star', name: '', query: { q: '', filter: cleanFilter({ tags: [STAR] }), sort: 'title' }, seenAt: null };
    return [star, ...list].flatMap(({ id, name, query, seenAt }) => {
      if (query.q) return [{ id, name, query, words: true }];
      const found = choose(books, query.filter, ctx);
      if (id === 'star' && !found.length) return [];
      return [{ id, name, query, count: found.length, fresh: seenAt ? found.filter(b => b.addedAt > seenAt).length : 0, books: sortBooks(found, query.sort, ctx).slice(0, HOME_BOOKS).map(card) }];
    });
  }

  return {
    catalog, own,
    async home(userId) {
      const { lib, books, byShelf, bySha } = await catalog(userId);
      const read = (await all('SELECT sha,n FROM library_positions WHERE user_id=? ORDER BY at DESC LIMIT 200', [userId])).filter(p => bySha.has(p.sha));
      const recent = new Map(read.map((p, i) => [p.sha, i]));
      const standing = [...byShelf].map(([id, list]) => ({ id, title: shelfTitle(id, list[0].folder), count: list.length,
        rank: Math.min(...list.map(b => recent.get(b.sha) ?? Infinity)),
        books: [...list.filter(b => recent.has(b.sha)).sort((a, b) => recent.get(a.sha) - recent.get(b.sha)), ...list.filter(b => !recent.has(b.sha))].slice(0, HOME_BOOKS).map(card) }))
        .sort((a, b) => a.rank - b.rank || b.count - a.count || (a.id < b.id ? -1 : 1)).map(({ rank, ...s }) => s);
      let reading = null;
      if (read[0]) {
        const b = bySha.get(read[0].sha), n = Math.min(read[0].n, b.pages - 1), chapters = await lib.chapters(b.sha);
        reading = { ...card(b), page: n + 1, pages: b.pages, format: b.format, percent: b.pages > 1 ? Math.round(100 * n / (b.pages - 1)) : 0,
          chapter: chapters.filter(c => c.n <= n).at(-1)?.title || null };
      }
      return { reading, own: await own(userId), finds: await finds?.home(userId), shelves: standing, total: books.length, upload: lib ? await uploading(lib) : null };
    },
    async list(userId, { filter, sort, offset, facets: counted } = {}) {
      const { books, byShelf } = await catalog(userId), ctx = await context(userId), wanted = cleanFilter(filter);
      const found = sortBooks(choose(books, wanted, ctx), sort, ctx), from = integer(offset, 1e6) ? offset : 0;
      const named = (list, title) => list.map(x => ({ ...x, title: title(x.value) }));
      const n = counted === true && facets(books, wanted, ctx);
      return { total: found.length, books: found.slice(from, from + SHELF_PAGE).map(b => line(b, ctx)),
        ...(n && { facets: { ...n, tags: n.tags.map(x => ({ ...x, label: ctx.labels.get(x.value) || x.value })), section: named(n.section, sectionTitle), shelf: named(n.shelf, id => shelfTitle(id, byShelf.get(id)?.[0].folder)) } }) };
    },
    // The same marks beside anything that names books.
    async withMarks(userId, list) { const ctx = await context(userId); return list.map(x => ({ ...x, ...marked(ctx, x.sha) })); },
    async chosen(userId, filter) { return choose((await catalog(userId)).books, cleanFilter(filter), await context(userId)).map(b => b.sha); },
    // The books the filter leaves for the search; null when there is no filter.
    async only(userId, filter) {
      const wanted = cleanFilter(filter);
      if (isEmpty(wanted)) return null;
      return choose((await catalog(userId)).books, wanted, await context(userId)).map(b => b.id);
    },
    async authors(userId, { text, filter } = {}) {
      const { books } = await catalog(userId);
      return { authors: typeof text === 'string' && text.length < 120 ? authors(books, text, cleanFilter(filter), await context(userId)) : [] };
    },
    async shelf(userId, id, { sort = 'title', offset = 0 } = {}) {
      const { byShelf } = await catalog(userId), list = byShelf.get(id);
      if (!list) throw fail('SHELF_NOT_FOUND');
      const order = sortBooks(list, sort === 'recent' ? 'added' : sort);
      const from = integer(offset, 1e6) ? offset : 0;
      return { id, title: shelfTitle(id, list[0].folder), count: list.length, books: order.slice(from, from + SHELF_PAGE).map(card) };
    },
    async book(userId, sha, { n, anchor } = {}) {
      const { lib, book } = await opened(userId, sha);
      const starts = await lib.leaves(sha), saved = await place(userId, sha, book.pages);
      const target = typeof anchor === 'string' && anchor.length < 60 ? await pageOfAnchor(lib, book, anchor) : integer(n, book.pages - 1) ? n : null;
      const leaf = leafOf(starts, target ?? saved?.n ?? 0);
      const from = Math.max(0, Math.min(leaf - AROUND, starts.length - 2 * AROUND - 1));
      return { book: { ...card(book), ...marked(await context(userId), sha), format: book.format, pages: book.pages, version: book.textSha, needsOcr: book.needsOcr, removable: await lib.removable(sha), year: book.year, description: book.description },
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
