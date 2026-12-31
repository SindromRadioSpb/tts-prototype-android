'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { cleanFilter, isEmpty, choose, facets, sortBooks, authors } = require('../mylibrary/filter');
const { yearOf, namesOf, sizeOf } = require('../mylibrary/catalog');
const { sectionTitle } = require('../mylibrary/shelves');

const YEAR = 2027;
function dice(seed) { return () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; }; }
function library(count) {
  const r = dice(7), pick = a => a[Math.floor(r() * a.length)], sections = ['other', 'literature', 'industry', 'aliyah', ''], shelves = ['research', 'history', 'fiction', 'children'];
  const people = Array.from({ length: 60 }, (_, i) => `מחבר${i} כהן${i % 7}`), tags = new Map(), study = new Map(), opened = new Set(), books = [];
  for (let i = 0; i < count; i++) {
    const sha = 'b' + i, author = r() < 0.05 ? '' : r() < 0.3 ? pick(people) + '; ' + pick(people) : pick(people);
    books.push({ id: i + 1, sha, title: 'ספר ' + i, titleRu: '', author, authorRu: '', key: 'ספר ' + i, section: pick(sections), shelf: pick(shelves), size: pick(['s', 'm', 'l', 'x']), sizeN: Math.floor(r() * 900) + 1,
      yearN: r() < 0.05 ? null : 1990 + Math.floor(r() * 37), scans: r() < 0.2 ? 3 : 0, addedAt: '2026-12-' + (10 + i % 20), names: namesOf(author, '') });
    if (r() < 0.3) tags.set(sha, new Set(['★', 'курсовая', 'вода'].filter(() => r() < 0.5)));
    if (r() < 0.1) opened.add(sha);
    if (r() < 0.05) study.set(sha, new Set(pick([['ordered'], ['ordered', 'parts'], ['ordered', 'parts', 'whole']])));
  }
  return { books, ctx: { tagsOf: s => tags.get(s) || new Set(), opened, studyOf: s => study.get(s) || new Set(), year: YEAR } };
}
// The rules of the project written a second time, plainly.
function plain(b, f, ctx) {
  const any = (list, v) => !list.length || list.includes(v);
  return f.tags.every(t => ctx.tagsOf(b.sha).has(t)) && any(f.section, b.section) && any(f.shelf, b.shelf) && any(f.size, b.size)
    && any(f.read, ctx.opened.has(b.sha) ? 'opened' : 'new') && (!f.study.length || f.study.some(s => ctx.studyOf(b.sha).has(s)))
    && (f.from == null || (b.yearN != null && b.yearN >= f.from)) && (f.to == null || (b.yearN != null && b.yearN <= f.to))
    && (!f.author || b.author.includes(f.author)) && (!f.text || b.scans === 0);
}

test('перебор фильтров совпадает с простым отбором, числа рядом со значениями верны', () => {
  const { books, ctx } = library(6581), r = dice(99), some = (list, p) => list.filter(() => r() < p);
  let longest = 0;
  for (let i = 0; i < 300; i++) {
    const f = cleanFilter({ tags: some(['★', 'курсовая', 'вода'], 0.15), section: some(['other', 'industry', 'aliyah'], 0.2), shelf: some(['history', 'fiction'], 0.2), size: some(['s', 'x'], 0.15),
      read: some(['new', 'opened'], 0.1), study: some(['ordered', 'whole'], 0.05), from: r() < 0.3 ? 2000 + Math.floor(r() * 20) : null, to: r() < 0.2 ? 2015 : null, author: r() < 0.1 ? 'כהן3' : '', text: r() < 0.2 });
    const at = performance.now(), got = choose(books, f, ctx), n = facets(books, f, ctx);
    longest = Math.max(longest, performance.now() - at);
    assert.deepEqual(got.map(b => b.sha), books.filter(b => plain(b, f, ctx)).map(b => b.sha));
    if (i % 10) continue;
    const count = g => books.filter(b => plain(b, g, ctx)).length;
    for (const group of ['section', 'shelf', 'size', 'read', 'study']) for (const { value, n: shown } of n[group]) assert.equal(shown, count({ ...f, [group]: [value] }), group + ' ' + value);
    for (const { value, n: shown } of n.tags) assert.equal(shown, count({ ...f, tags: [...new Set([...f.tags, value])] }), value);
    assert.equal(n.text, count({ ...f, text: true }));
    assert.equal(n.years.recent3, count({ ...f, from: YEAR - 2, to: null }));
    assert.equal(n.years.recent10, count({ ...f, from: YEAR - 9, to: null }));
    for (const group of ['tags', 'section', 'shelf', 'size', 'read', 'study']) for (const v of f[group]) assert.ok(n[group].some(x => x.value === v), 'a chosen value stays in sight');
    for (const group of ['section', 'shelf']) assert.ok(n[group].every(x => x.n > 0 || f[group].includes(x.value)));
  }
  assert.ok(longest < 150, 'the longest filter took ' + longest.toFixed(0) + ' ms');
});

test('год и объём', () => {
  for (const [text, year] of [['2008', 2008], ['2013–2014', 2013], ['не ранее 2009', 2009], ['б. г.', null], ['', null], ['5768', null]]) assert.equal(yearOf(text), year, text);
  assert.deepEqual([1, 20, 21, 60, 61, 200, 201].map(sizeOf), ['s', 's', 'm', 'm', 'l', 'l', 'x']);
});

test('порядок: без года и автора всегда в конце', () => {
  const { books, ctx } = library(200);
  for (const [sort, empty] of [['new', b => b.yearN == null], ['old', b => b.yearN == null], ['author', b => !b.author]]) {
    const list = sortBooks(books, sort, ctx), first = list.findIndex(empty);
    assert.ok(first > 0 && list.slice(first).every(empty), sort); assert.equal(list.length, 200);
  }
  const years = sortBooks(books, 'new', ctx).filter(b => b.yearN).map(b => b.yearN);
  assert.deepEqual(years, [...years].sort((a, b) => b - a));
  const long = sortBooks(books, 'short', ctx).map(b => b.sizeN); assert.deepEqual(long, [...long].sort((a, b) => a - b));
  assert.deepEqual(sortBooks(books, 'что-то', ctx).map(b => b.sha), books.map(b => b.sha));
  const order = [books[5].sha, books[2].sha], opened = { ...ctx, opened: new Set(order) };
  assert.deepEqual(sortBooks(books, 'opened', opened).slice(0, 2).map(b => b.sha), order);
});

test('негодное условие ничего не ломает', () => {
  for (const raw of [null, undefined, 5, [], { section: 'x' }, { from: '1e9', tags: [1, {}, ''] }, { author: {} }, { read: ['done'], size: ['huge'] }]) assert.ok(isEmpty(cleanFilter(raw)), JSON.stringify(raw));
  assert.deepEqual(cleanFilter({ tags: ['я'], from: 2000, extra: 1 }).tags, ['я']);
  assert.equal(cleanFilter({ section: Array.from({ length: 90 }, (_, i) => 's' + i) }).section.length, 40);
});

test('автор находится внутри строки с несколькими именами', () => {
  const books = [['דוד לוי; שרה כהן', 'Давид Леви; Сара Коэн'], ['דוד לוי (עורך)', ''], ['Smith, John', ''], ['שרה כהן, דוד לוי, משה בר', '']].map(([author, authorRu], i) => ({ id: i, sha: 's' + i, author, authorRu, names: namesOf(author, authorRu) }));
  const ctx = { tagsOf: () => new Set(), opened: new Set(), studyOf: () => new Set(), year: YEAR }, who = author => choose(books, cleanFilter({ author }), ctx).map(b => b.sha);
  assert.deepEqual(who('כהן'), ['s0', 's3']); assert.deepEqual(who('דוד לוי'), ['s0', 's1', 's3']); assert.deepEqual(who('сара коэн'), ['s0']);
  assert.deepEqual(authors(books, 'דוד', cleanFilter({}), ctx), [{ name: 'דוד לוי', n: 3 }]);
  assert.deepEqual(authors(books, 'коэ', cleanFilter({}), ctx), [{ name: 'Сара Коэн', n: 1 }]);
  assert.deepEqual(authors(books, 'smith', cleanFilter({}), ctx), [{ name: 'Smith, John', n: 1 }]);
  assert.deepEqual(authors(books, 'וי', cleanFilter({}), ctx), [], 'only from the beginning of a word');
});

test('темы на трёх языках, незнакомая видна как есть', () => {
  for (const id of ['other', 'literature', 'history_books', 'industry', 'middle_east', 'literary_journals', 'society', 'aliyah', 'recovery', 'children', 'modern_translation', 'modern_original', 'historical_memoirs'])
    for (const l of ['ru', 'en', 'he']) assert.ok(sectionTitle(id)[l] && sectionTitle(id)[l] !== id, id + ' ' + l);
  assert.equal(sectionTitle('Моя тема').ru, 'Моя тема');
});
