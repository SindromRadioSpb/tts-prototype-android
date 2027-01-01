'use strict';
// Finds: a place in a book, its quotation and the person's note. The quotation is always taken from the stored page, and it
// is what the place is found again by when the text of the book has been read anew.
const { randomUUID } = require('node:crypto');
const { projection } = require('./textIndex');
const { collator } = require('./catalog');
const QUOTE_MAX = 600, NOTE_MAX = 2000, FINDS_MAX = 5000, SCREEN = 40, UNDO_MS = 10 * 60 * 1000, STEP = 48;
const fail = code => Object.assign(new Error(code), { code });
const whole = v => Number.isInteger(v) && v >= 0;
const low = c => c >= 0xDC00 && c <= 0xDFFF;
const MARK = /[\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7]/;

// The letters alone, with the way back to their places.
function folded(text) {
  let out = '';
  const at = [];
  for (let i = 0; i < text.length; i += text.codePointAt(i) > 0xFFFF ? 2 : 1) {
    const c = projection(String.fromCodePoint(text.codePointAt(i))).replace(/\s+/g, ' ');
    if (!c || (c === ' ' && (!out || out.endsWith(' ')))) continue;
    for (let k = 0; k < c.length; k++) at.push(i);
    out += c;
  }
  return { out, at };
}
function within(text, quote, near) {
  const { out, at } = folded(text), wanted = folded(quote).out.trim();
  if (!wanted) return null;
  let best = null;
  for (let i = out.indexOf(wanted); i >= 0; i = out.indexOf(wanted, i + 1)) if (best === null || Math.abs(at[i] - near) < Math.abs(at[best] - near)) best = i;
  if (best === null) return null;
  const last = at[best + wanted.length - 1];
  let end = last + (text.codePointAt(last) > 0xFFFF ? 2 : 1);
  while (end < text.length && MARK.test(text[end])) end++;
  return { start: at[best], end };
}
// The sentence around a word found by the search; a sentence without an end is cut at a word.
const END = /[.!?…׃]["'”״»)\]]*\s|\n\s*\n/g, SIDE = 280;
function sentence(text, start, end) {
  const from = Math.max(0, start - SIDE), to = Math.min(text.length, end + SIDE), before = text.slice(from, start), after = text.slice(end, to + 1);
  const last = [...before.matchAll(END)].at(-1), next = after.match(new RegExp(END.source));
  return { start: last ? from + last.index + last[0].length : from ? from + Math.max(0, before.search(/\s/)) : 0, end: next ? end + next.index + next[0].length : to < text.length ? end + Math.max(0, after.search(/\s\S*$/)) : to };
}
// What was marked, without the spaces around it, without half a letter, and no longer than a quotation may be.
function trimmed(text, start, end) {
  if (low(text.charCodeAt(start)) && start) start--;
  if (end < text.length && low(text.charCodeAt(end))) end++;
  while (start < end && /\s/.test(text[start])) start++;
  while (end > start && /\s/.test(text[end - 1])) end--;
  const cut = end - start > QUOTE_MAX;
  if (cut) {
    const gap = text.slice(start, start + QUOTE_MAX + 1).search(/\s\S*$/);
    end = gap > QUOTE_MAX / 2 ? start + gap : start + QUOTE_MAX - (low(text.charCodeAt(start + QUOTE_MAX)) ? 1 : 0);
    while (/\s/.test(text[end - 1])) end--;
  }
  return { start, end, cut };
}

function createFinds({ db, store, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this.changes); }));
  const removed = new Map();   // the last ones taken away, for «Отменить»
  const library = async user => await store.has(user) ? store.open(user) : null;
  const view = (r, here) => ({ id: r.id, sha: r.sha, n: r.n, start: r.start_at, end: r.end_at, quote: r.quote, note: r.note, title: r.title, titleRu: r.title_ru, author: r.author, authorRu: r.author_ru, year: r.year, printed: r.printed, chapter: r.chapter, format: r.format, at: r.created_at, here });
  async function present(user, rows) {
    const lib = rows.length ? await library(user) : null;
    const have = new Set(lib ? (await lib.all('SELECT sha FROM books WHERE sha IN (SELECT value FROM json_each(?))', [JSON.stringify([...new Set(rows.map(r => r.sha))])])).map(b => b.sha) : []);
    return rows.map(r => view(r, have.has(r.sha)));
  }
  const note = raw => { const s = raw == null ? '' : typeof raw === 'string' ? raw.toWellFormed().trim() : null; if (s === null || s.length > NOTE_MAX) throw fail('FIND_INVALID'); return s; };
  async function one(user, id) { const [r] = await all('SELECT * FROM library_finds WHERE user_id=? AND id=?', [user, String(id)]); if (!r) throw fail('FIND_NOT_FOUND'); return r; }
  const chapterOf = async (lib, sha, page) => page.chapter || (await lib.chapters(sha)).filter(c => c.n <= page.n).at(-1)?.title || null;

  return {
    async add(user, { sha, n, start = null, end = null, note: words, around = false } = {}) {
      const clean = note(words), lib = await library(user), book = typeof sha === 'string' && lib && await lib.book(sha);
      if (!book) throw fail('BOOK_NOT_FOUND');
      const [page] = whole(n) ? await lib.pages(sha, n, 1) : [];
      if (!page) throw fail('FIND_INVALID');
      let place = { start: null, end: null, cut: false };
      if (start !== null || end !== null) {
        if (!whole(start) || !whole(end) || start >= end || end > page.text.length) throw fail('FIND_INVALID');
        const wider = around === true ? sentence(page.text, start, end) : { start, end };
        place = trimmed(page.text, wider.start, wider.end);
        if (place.start >= place.end) throw fail('FIND_INVALID');
      }
      const same = async () => (await all('SELECT * FROM library_finds WHERE user_id=? AND sha=? AND n=? AND start_at IS ? AND end_at IS ?', [user, sha, n, place.start, place.end]))[0];
      const before = await same();
      if (before) return { find: view(before, true), already: true, cut: place.cut };
      if ((await all('SELECT COUNT(*) n FROM library_finds WHERE user_id=?', [user]))[0].n >= FINDS_MAX) throw fail('FINDS_FULL');
      const at = now(), added = await run(`INSERT OR IGNORE INTO library_finds(id,user_id,sha,n,start_at,end_at,text_sha,quote,note,title,title_ru,author,author_ru,year,printed,chapter,format,created_at,updated_at)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [randomUUID(), user, sha, n, place.start, place.end, book.textSha, place.start === null ? '' : page.text.slice(place.start, place.end), clean,
        book.title, book.titleRu, book.author, book.authorRu, book.year, page.printed, await chapterOf(lib, sha, page), book.format, at, at]);
      return { find: view(await same(), true), already: !added, cut: place.cut };
    },
    async change(user, id, { note: words } = {}) {
      const clean = note(words), r = await one(user, id);
      await run('UPDATE library_finds SET note=?,updated_at=? WHERE user_id=? AND id=?', [clean, now(), user, r.id]);
      return (await present(user, [{ ...r, note: clean }]))[0];
    },
    async remove(user, id) {
      const r = await one(user, id);
      for (const [k, v] of removed) if (Date.now() - v.at > UNDO_MS) removed.delete(k);
      removed.set(user + '|' + r.id, { row: r, at: Date.now() });
      await run('DELETE FROM library_finds WHERE user_id=? AND id=?', [user, r.id]);
      return (await present(user, [r]))[0];
    },
    async back(user, id) {
      const r = removed.get(user + '|' + id)?.row;
      if (!r) throw fail('FIND_INVALID');
      await run(`INSERT OR IGNORE INTO library_finds(${Object.keys(r).join(',')}) VALUES(${Object.keys(r).map(() => '?').join(',')})`, Object.values(r));
    },
    async list(user, { text = '', sha = null, sort = 'new', offset = 0 } = {}) {
      const rows = await all('SELECT * FROM library_finds WHERE user_id=? ORDER BY created_at DESC,id', [user]), wanted = typeof text === 'string' ? projection(text).replace(/\s+/g, ' ').trim() : '';
      const books = new Map();
      for (const r of rows) { const b = books.get(r.sha); if (b) b.n++; else books.set(r.sha, { sha: r.sha, title: r.title, titleRu: r.title_ru, n: 1 }); }
      const found = rows.filter(r => (!sha || r.sha === sha) && (!wanted || projection([r.quote, r.note, r.title, r.title_ru, r.author, r.author_ru].join('\n')).replace(/\s+/g, ' ').includes(wanted)));
      if (sort === 'book') found.sort((a, b) => collator.compare(a.title, b.title) || (a.sha < b.sha ? -1 : a.sha > b.sha ? 1 : a.n - b.n || (a.start_at ?? -1) - (b.start_at ?? -1)));
      const from = whole(offset) ? offset : 0;
      return { total: found.length, finds: await present(user, found.slice(from, from + SCREEN)), books: [...books.values()].sort((a, b) => b.n - a.n || collator.compare(a.title, b.title)) };
    },
    async home(user) {
      const rows = await all('SELECT * FROM library_finds WHERE user_id=? ORDER BY created_at DESC,id LIMIT 3', [user]);
      return { total: rows.length < 3 ? rows.length : (await all('SELECT COUNT(*) n FROM library_finds WHERE user_id=?', [user]))[0].n, last: await present(user, rows) };
    },
    // Where the find is now. The text has been read anew: the quotation is looked for from its page in both directions.
    async place(user, id) {
      const r = await one(user, id), lib = await library(user), book = lib && await lib.book(r.sha), at = (p, extra = {}) => ({ sha: r.sha, n: r.n, start: r.start_at, end: r.end_at, moved: false, lost: false, here: !!book, ...p, ...extra });
      if (!book) return at({ start: null, end: null }, { lost: true });
      if (r.start_at === null) return at({ n: Math.min(r.n, book.pages - 1) });
      if (r.text_sha === book.textSha) return at({});
      const first = Math.min(r.n, book.pages - 1);
      let found = null;
      for (let near = 0; !found && (first - near >= 0 || first + near < book.pages); near += STEP) {
        const from = Math.max(0, first - near - STEP), pages = near ? [...await lib.pages(r.sha, from, first - near - from), ...await lib.pages(r.sha, first + near, STEP)] : await lib.pages(r.sha, Math.max(0, first - STEP), first - Math.max(0, first - STEP) + STEP);
        for (const p of pages.sort((a, b) => Math.abs(a.n - first) - Math.abs(b.n - first))) { const hit = p.text && within(p.text, r.quote, r.start_at); if (hit) { found = { n: p.n, ...hit, page: p }; break; } }
      }
      if (!found) return at({ n: first, start: null, end: null }, { lost: true });
      const { page, ...place } = found;
      await run('UPDATE OR IGNORE library_finds SET n=?,start_at=?,end_at=?,text_sha=?,printed=?,chapter=? WHERE user_id=? AND id=?', [place.n, place.start, place.end, book.textSha, page.printed, await chapterOf(lib, r.sha, page), user, r.id]);
      return at(place, { moved: place.n !== r.n || place.start !== r.start_at });
    },
    // Another file lies where a book was. While the old one is still somewhere in the library, its finds stay with it.
    async replace(user, pairs, gone) {
      const lib = await library(user);
      for (const [from, to] of pairs) {
        const book = gone.has(from) && lib && await lib.book(to);
        if (!book) continue;
        await run('UPDATE OR IGNORE library_finds SET sha=?,title=?,title_ru=?,author=?,author_ru=?,year=? WHERE user_id=? AND sha=?', [to, book.title, book.titleRu, book.author, book.authorRu, book.year, user, from]);
      }
    },
    async forget(user) { for (const k of removed.keys()) if (k.startsWith(user + '|')) removed.delete(k); await run('DELETE FROM library_finds WHERE user_id=?', [user]); }
  };
}

module.exports = { createFinds };
