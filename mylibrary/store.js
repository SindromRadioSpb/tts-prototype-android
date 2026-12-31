'use strict';
// One SQLite file per person with the texts of their own books: compressed page blocks and a full-text index
// without a second copy of the text. Reading places, orders and devices live in app.db (migration 153).
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const sqlite3 = require('sqlite3');
const { textVersion, cleanText } = require('./textVersion');
const { indexText } = require('./textIndex');

const deflate = promisify(zlib.deflateRaw), inflate = promisify(zlib.inflateRaw);
const BLOCK = 16, PAGES_MAX = 65535, LEAF_CHARS = 1800, IDLE_MS = 10 * 60 * 1000;
const fail = code => Object.assign(new Error(code), { code });

const SCHEMA = `
CREATE TABLE IF NOT EXISTS books(id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, text_sha TEXT NOT NULL,
  title TEXT NOT NULL, title_ru TEXT NOT NULL, author TEXT NOT NULL, author_ru TEXT NOT NULL, format TEXT NOT NULL,
  kind TEXT NOT NULL, folder TEXT NOT NULL, year TEXT NOT NULL, section TEXT NOT NULL, description TEXT NOT NULL,
  shelf TEXT NOT NULL, pages INTEGER NOT NULL, needs_ocr INTEGER NOT NULL, chapters_json TEXT NOT NULL,
  leaves_json TEXT, added_at TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS books_shelf ON books(shelf);
CREATE TABLE IF NOT EXISTS blocks(book_id INTEGER NOT NULL, first INTEGER NOT NULL, count INTEGER NOT NULL,
  data BLOB NOT NULL, PRIMARY KEY(book_id, first)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS sources(id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL, updated_at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS scans(id TEXT PRIMARY KEY, source_id TEXT NOT NULL, started_at TEXT NOT NULL,
  listed INTEGER NOT NULL DEFAULT 0, finished_at TEXT);
CREATE TABLE IF NOT EXISTS files(source_id TEXT NOT NULL, file_key TEXT NOT NULL, sha TEXT NOT NULL, folder TEXT NOT NULL,
  scan_id TEXT NOT NULL, text_sha TEXT, meta_json TEXT NOT NULL, PRIMARY KEY(source_id, file_key));
CREATE INDEX IF NOT EXISTS files_sha ON files(sha);
CREATE TABLE IF NOT EXISTS replaced(id INTEGER PRIMARY KEY, old TEXT NOT NULL, new TEXT NOT NULL, UNIQUE(old, new));
CREATE VIRTUAL TABLE IF NOT EXISTS terms USING fts5(projection, content='', contentless_delete=1,
  tokenize='unicode61 remove_diacritics 0');
`;

const META = [['title', 'title'], ['titleRu', 'title_ru'], ['author', 'author'], ['authorRu', 'author_ru'], ['format', 'format'],
  ['kind', 'kind'], ['folder', 'folder'], ['year', 'year'], ['section', 'section'], ['description', 'description'], ['shelf', 'shelf']];
const metaValues = meta => META.map(([key]) => cleanText(meta?.[key] ?? ''));
const bookView = r => r && { id: r.id, sha: r.sha, textSha: r.text_sha, ...Object.fromEntries(META.map(([key, col]) => [key, r[col]])),
  pages: r.pages, needsOcr: r.needs_ocr, addedAt: r.added_at };
const BOOK_COLUMNS = `id,sha,text_sha,${META.map(m => m[1]).join(',')},pages,needs_ocr,added_at`;
const ORDER = { title: 'title COLLATE NOCASE, id', author: "author='', author COLLATE NOCASE, title COLLATE NOCASE, id", recent: 'added_at DESC, id DESC' };

const cleanPage = (p, n) => ({ n, anchor: String(p.anchor ?? ''), printed: p.printed == null || p.printed === '' ? null : cleanText(p.printed).slice(0, 64),
  chapter: p.chapter == null || p.chapter === '' ? null : cleanText(p.chapter).slice(0, 300), text: cleanText(p.text), needsOcr: !!p.needsOcr, ocr: !!p.ocr });

// What is shown at once. A PDF page is a page; EPUB, DOCX and HTML come as paragraphs, so neighbours are put together.
function leavesOf(pages, format) {
  if (format === 'pdf') return null;
  const out = [];
  let chars = Infinity, chapter;
  for (const p of pages) {
    if (chars + p.text.length > LEAF_CHARS || p.chapter !== chapter) { out.push(p.n); chars = 0; chapter = p.chapter; }
    chars += p.text.length;
  }
  return out;
}
function chaptersOf(pages) {
  const out = [];
  let last = null;
  for (const p of pages) if (p.chapter && p.chapter !== last) { out.push({ n: p.n, title: p.chapter }); last = p.chapter; }
  return out;
}

function connect(file, mode) {
  return new Promise((ok, no) => {
    const db = new sqlite3.Database(file, mode, e => { if (e) return no(e); db.configure('busyTimeout', 10000); ok(db); });
  });
}
const run = (db, sql, p = []) => new Promise((ok, no) => db.run(sql, p, function (e) { e ? no(e) : ok(this); }));
const all = (db, sql, p = []) => new Promise((ok, no) => db.all(sql, p, (e, r) => e ? no(e) : ok(r)));
const get = (db, sql, p = []) => new Promise((ok, no) => db.get(sql, p, (e, r) => e ? no(e) : ok(r)));
const exec = (db, sql) => new Promise((ok, no) => db.exec(sql, e => e ? no(e) : ok()));
const close = db => new Promise(ok => db.close(() => ok()));

async function openLibrary(file, now) {
  const w = await connect(file, sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE);
  await exec(w, 'PRAGMA auto_vacuum=INCREMENTAL; PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA cache_size=-8000;');
  await exec(w, SCHEMA);
  // A second connection, so a reader never sees a book that is only half written.
  const r = await connect(file, sqlite3.OPEN_READONLY);
  await exec(r, 'PRAGMA cache_size=-8000;');

  let queue = Promise.resolve();
  const write = work => {
    const next = queue.then(async () => {
      await run(w, 'BEGIN IMMEDIATE');
      try { const value = await work(w, (sql, p) => run(w, sql, p)); await run(w, 'COMMIT'); return value; }
      catch (error) { await run(w, 'ROLLBACK').catch(() => {}); throw error; }
    });
    queue = next.catch(() => {});
    return next;
  };

  async function dropText(db, id) {
    await run(db, 'DELETE FROM terms WHERE rowid>=?*65536 AND rowid<(?+1)*65536', [id, id]);
    await run(db, 'DELETE FROM blocks WHERE book_id=?', [id]);
  }
  const cache = { sha: null, textSha: null, first: -1, pages: null };
  async function block(book, first) {
    if (cache.sha === book.sha && cache.textSha === book.textSha && cache.first === first) return cache.pages;
    const row = await get(r, 'SELECT data FROM blocks WHERE book_id=? AND first=?', [book.id, first]);
    if (!row) return [];
    const pages = JSON.parse(await inflate(row.data));
    Object.assign(cache, { sha: book.sha, textSha: book.textSha, first, pages });
    return pages;
  }

  const lib = {
    write,
    all: (sql, p) => all(r, sql, p),
    get: (sql, p) => get(r, sql, p),
    async putBook({ sha, meta, pages }) {
      if (!pages.length) throw fail('BOOK_EMPTY');
      if (pages.length > PAGES_MAX) throw fail('BOOK_TOO_LONG');
      const clean = pages.map(cleanPage), textSha = textVersion(clean);
      const needsOcr = clean.filter(p => p.needsOcr).length, leaves = leavesOf(clean, meta?.format);
      const blocks = [];
      for (let first = 0; first < clean.length; first += BLOCK) {
        const part = clean.slice(first, first + BLOCK);
        blocks.push([first, part.length, await deflate(JSON.stringify(part))]);
      }
      return write(async db => {
        const old = await get(db, 'SELECT id FROM books WHERE sha=?', [sha]);
        if (old) await dropText(db, old.id);
        const values = [textSha, ...metaValues(meta), clean.length, needsOcr, JSON.stringify(chaptersOf(clean)), leaves && JSON.stringify(leaves)];
        const columns = ['text_sha', ...META.map(m => m[1]), 'pages', 'needs_ocr', 'chapters_json', 'leaves_json'];
        let id = old?.id;
        if (old) await run(db, `UPDATE books SET ${columns.map(c => c + '=?').join(',')} WHERE id=?`, [...values, id]);
        else id = (await run(db, `INSERT INTO books(sha,added_at,${columns.join(',')}) VALUES(?,?${',?'.repeat(columns.length)})`, [sha, now(), ...values])).lastID;
        for (const [first, count, data] of blocks) await run(db, 'INSERT INTO blocks(book_id,first,count,data) VALUES(?,?,?,?)', [id, first, count, data]);
        for (const p of clean) if (!p.needsOcr && p.text.trim())
          await run(db, 'INSERT INTO terms(rowid,projection) VALUES(?*65536+?,?)', [id, p.n, indexText(p.text)]);
        return { id, textSha, pages: clean.length, needsOcr };
      });
    },
    setMeta: (sha, meta) => write(db => run(db, `UPDATE books SET ${META.map(m => m[1] + '=?').join(',')} WHERE sha=?`, [...metaValues(meta), sha])),
    // Only a book that no folder and no program keeps bringing can be removed by itself.
    removable: async sha => !await get(r, "SELECT 1 FROM files f JOIN sources s ON s.id=f.source_id WHERE f.sha=? AND s.kind<>'files' LIMIT 1", [sha]),
    async dropBooks(shas) {
      for (const sha of shas) await write(async db => {
        const old = await get(db, 'SELECT id FROM books WHERE sha=?', [sha]);
        if (!old) return;
        await dropText(db, old.id);
        await run(db, 'DELETE FROM books WHERE id=?', [old.id]);
      });
      if (shas.length) await (queue = queue.then(() => exec(w, 'PRAGMA incremental_vacuum; PRAGMA wal_checkpoint(TRUNCATE);')).catch(() => {}));
    },
    async book(sha) { return bookView(await get(r, `SELECT ${BOOK_COLUMNS} FROM books WHERE sha=?`, [sha])) || null; },
    async books({ ids, shelf, sort = 'title', offset = 0, limit = 100000 } = {}) {
      const where = [], p = [];
      if (ids) { where.push('sha IN (SELECT value FROM json_each(?))'); p.push(JSON.stringify(ids)); }
      if (shelf) { where.push('shelf=?'); p.push(shelf); }
      return (await all(r, `SELECT ${BOOK_COLUMNS} FROM books ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
        ORDER BY ${ORDER[sort] || ORDER.title} LIMIT ? OFFSET ?`, [...p, limit, offset])).map(bookView);
    },
    async pages(sha, from, count) {
      const book = await lib.book(sha), out = [];
      if (!book) return out;
      const start = Math.max(0, from), end = Math.min(book.pages, start + count);
      for (let first = start - start % BLOCK; first < end; first += BLOCK)
        out.push(...(await block(book, first)).filter(p => p.n >= start && p.n < end));
      return out;
    },
    async chapters(sha) {
      const row = await get(r, 'SELECT chapters_json FROM books WHERE sha=?', [sha]);
      return row ? JSON.parse(row.chapters_json) : [];
    },
    async leaves(sha) {
      const row = await get(r, 'SELECT leaves_json,pages FROM books WHERE sha=?', [sha]);
      if (!row) return [];
      return row.leaves_json ? JSON.parse(row.leaves_json) : Array.from({ length: row.pages }, (_, n) => n);
    },
    async close() { await queue; await close(r); await close(w); }
  };
  return lib;
}

function createLibraryStore({ dir, now = () => new Date().toISOString() }) {
  const opened = new Map();
  const fileOf = userId => path.join(dir, createHash('sha256').update(String(userId)).digest('hex') + '.sqlite');
  const shut = async userId => {
    const entry = opened.get(userId);
    if (!entry) return;
    opened.delete(userId);
    clearTimeout(entry.timer);
    await (await entry.lib.catch(() => null))?.close();
  };
  return {
    fileOf,
    async open(userId) {
      let entry = opened.get(userId);
      if (!entry) {
        fs.mkdirSync(dir, { recursive: true });
        entry = { lib: openLibrary(fileOf(userId), now) };
        opened.set(userId, entry);
        entry.lib.catch(() => opened.delete(userId));
      }
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => shut(userId), IDLE_MS);
      entry.timer.unref();
      return entry.lib;
    },
    async has(userId) { return fs.existsSync(fileOf(userId)); },
    async remove(userId) {
      await shut(userId);
      for (const tail of ['-wal', '-shm', '']) fs.rmSync(fileOf(userId) + tail, { force: true });
    },
    async bytes(userId) {
      let sum = 0;
      for (const tail of ['', '-wal']) try { sum += fs.statSync(fileOf(userId) + tail).size; } catch (_) { /* no such file */ }
      return sum;
    },
    async freeBytes() { const s = fs.statfsSync(fs.existsSync(dir) ? dir : path.dirname(dir)); return s.bavail * s.bsize; },
    async closeAll() { for (const id of [...opened.keys()]) await shut(id); }
  };
}

module.exports = { createLibraryStore };
