'use strict';
// What a person chose in «Фильтр», the books that fit, and how many books stand behind every other choice.
// ctx: tagsOf(sha) → Set of tag keys, opened → Set of sha (the last opened first), studyOf(sha) → Set of states, year → this year.
const { projection } = require('./textIndex');
const { letters, collator } = require('./catalog');

const KNOWN = { size: ['s', 'm', 'l', 'x'], read: ['new', 'opened'], study: ['ordered', 'parts', 'whole'] };
const LISTS = ['section', 'shelf', 'size', 'read', 'study'], MANY = 40;
const SORTS = ['title', 'author', 'new', 'old', 'added', 'opened', 'short'];
const words = (v, known) => [...new Set((Array.isArray(v) ? v : []).filter(x => typeof x === 'string' && x && x.length <= 240 && (!known || known.includes(x))))].slice(0, MANY);
const year = v => Number.isInteger(v) && v >= 1000 && v <= 2999 ? v : null;

function cleanFilter(raw) {
  const r = raw && typeof raw === 'object' ? raw : {}, out = { tags: words(r.tags) };
  for (const g of LISTS) out[g] = words(r[g], KNOWN[g]);
  return { ...out, from: year(r.from), to: year(r.to), author: typeof r.author === 'string' ? r.author.trim().slice(0, 120) : '', text: r.text === true };
}
const isEmpty = f => !f.tags.length && LISTS.every(g => !f[g].length) && f.from == null && f.to == null && !f.author && !f.text;

const valueOf = { section: b => b.section, shelf: b => b.shelf, size: b => b.size, read: (b, ctx) => ctx.opened.has(b.sha) ? 'opened' : 'new' };
const wrote = (b, author) => { b.wrote ??= projection(b.author + '\n' + b.authorRu); return b.wrote.includes(author); };
const between = (b, from, to) => (from == null && to == null) || (b.yearN != null && (from == null || b.yearN >= from) && (to == null || b.yearN <= to));

// Which conditions a book fails: none, exactly one of them by name, or several.
function check(f, ctx) {
  const author = projection(f.author).trim(), lists = LISTS.filter(g => g !== 'study' && f[g].length).map(g => [g, new Set(f[g]), valueOf[g]]);
  return b => {
    let failed = null;
    const fail = g => { if (failed) return true; failed = g; return false; };
    for (const [g, wanted, value] of lists) if (!wanted.has(value(b, ctx)) && fail(g)) return 'several';
    if (!between(b, f.from, f.to) && fail('years')) return 'several';
    if (f.text && b.scans && fail('text')) return 'several';
    if (author && !wrote(b, author) && fail('author')) return 'several';
    if (f.study.length) { const s = ctx.studyOf(b.sha); if (!f.study.some(x => s.has(x)) && fail('study')) return 'several'; }
    if (f.tags.length) { const s = ctx.tagsOf(b.sha); if (!f.tags.every(x => s.has(x)) && fail('tags')) return 'several'; }
    return failed;
  };
}
function choose(books, filter, ctx) {
  if (isEmpty(filter)) return books;
  const why = check(filter, ctx);
  return books.filter(b => why(b) === null);
}
// One look at every book: it counts in every group when it fits, and only in the group it fails when there is one such group.
function facets(books, filter, ctx) {
  const why = check(filter, ctx), n = Object.fromEntries(['tags', ...LISTS].map(g => [g, new Map(filter[g].map(v => [v, 0]))]));
  const years = { min: null, max: null, recent3: 0, recent10: 0 };
  let text = 0, scans = 0;
  const add = (g, v) => n[g].set(v, (n[g].get(v) || 0) + 1);
  for (const b of books) {
    const failed = why(b);
    if (failed === 'several') continue;
    for (const g of LISTS) if (g !== 'study' && (failed === null || failed === g)) { const v = valueOf[g](b, ctx); if (v) add(g, v); }
    if (failed === null || failed === 'study') for (const v of ctx.studyOf(b.sha)) add('study', v);
    if (failed === null) for (const v of ctx.tagsOf(b.sha)) add('tags', v);
    if ((failed === null || failed === 'text') && !b.scans) text++;
    if ((failed === null || failed === 'text') && b.scans) scans++;
    if ((failed === null || failed === 'years') && b.yearN != null) {
      if (years.min == null || b.yearN < years.min) years.min = b.yearN;
      if (years.max == null || b.yearN > years.max) years.max = b.yearN;
      if (b.yearN >= ctx.year - 2) years.recent3++;
      if (b.yearN >= ctx.year - 9) years.recent10++;
    }
  }
  const list = g => [...n[g]].map(([value, count]) => ({ value, n: count }));
  const often = g => list(g).sort((a, b) => b.n - a.n || (a.value < b.value ? -1 : 1)), given = g => list(g).sort((a, b) => KNOWN[g].indexOf(a.value) - KNOWN[g].indexOf(b.value));
  return { tags: often('tags'), section: often('section'), shelf: often('shelf'), size: given('size'), read: given('read'), study: given('study'), years, text, scans };
}

// A book without a year or an author comes last whichever way the list goes.
function sortBooks(books, sort, ctx) {
  const by = (missing, compare) => [...books].sort((a, b) => missing(a) - missing(b) || compare(a, b));
  if (sort === 'author') return by(b => !b.author, (a, b) => collator.compare(letters(a.author), letters(b.author)));
  if (sort === 'new' || sort === 'old') return by(b => b.yearN == null, (a, b) => sort === 'new' ? b.yearN - a.yearN : a.yearN - b.yearN);
  if (sort === 'added') return by(() => 0, (a, b) => a.addedAt < b.addedAt ? 1 : a.addedAt > b.addedAt ? -1 : 0);
  if (sort === 'short') return by(() => 0, (a, b) => a.sizeN - b.sizeN);
  if (sort === 'opened') { const at = new Map([...ctx.opened].map((s, i) => [s, i])); return by(b => !at.has(b.sha), (a, b) => (at.get(a.sha) ?? 0) - (at.get(b.sha) ?? 0)); }
  return books;
}

// Names that begin a word with what has been typed, the most frequent first.
const NAMES = 12;
function authors(books, text, filter, ctx) {
  const typed = projection(text).trim();
  if (!typed) return [];
  const fits = choose(books, { ...filter, author: '' }, ctx), found = new Map();
  for (const b of fits) for (const { key, name } of b.names) if (key.startsWith(typed) || key.includes(' ' + typed)) { const f = found.get(key); if (f) f.n++; else found.set(key, { name, n: 1 }); }
  return [...found].sort((a, b) => b[1].n - a[1].n || collator.compare(a[0], b[0])).slice(0, NAMES)
    .map(([key, { name }]) => ({ name, n: fits.filter(b => wrote(b, key)).length }));
}

module.exports = { cleanFilter, isEmpty, choose, facets, sortBooks, authors, SORTS };
