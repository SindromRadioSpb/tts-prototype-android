'use strict';
// The person's catalogue without texts, kept in memory while the library file does not change.
const { projection } = require('./textIndex');
const letters = s => String(s).replace(/^[^\p{L}\p{N}]+/u, '');
const collator = new Intl.Collator(['he', 'ru', 'en'], { numeric: true });

// The first year of the common era in the field: «2013–2014», «не ранее 2009», «б. г.».
const yearOf = text => { const m = /(?<!\d)(1[5-9]\d\d|20\d\d)(?!\d)/.exec(String(text ?? '')); return m ? Number(m[1]) : null; };
const sizeOf = n => n <= 20 ? 's' : n <= 60 ? 'm' : n <= 200 ? 'l' : 'x';
// Several people stand in one field: «דוד לוי; שרה כהן (עורכת)». «Smith, John» is one person.
function namesOf(...fields) {
  const out = new Map();
  for (const field of fields) for (const part of String(field || '').split(';')) {
    const pieces = part.replace(/\([^)]*\)/g, ' ').split(',').map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean);
    const list = pieces.length === 2 && pieces.every(p => !p.includes(' ')) ? [pieces.join(', ')] : pieces;
    for (const name of list) { const key = projection(name); if (key && !out.has(key)) out.set(key, name); }
  }
  return [...out].map(([key, name]) => ({ key, name }));
}

function createCatalog({ store }) {
  const kept = new WeakMap();
  return {
    async load(userId) {
      const lib = await store.has(userId) ? await store.open(userId) : null;
      if (!lib) return { lib: null, version: null, books: [], byShelf: new Map(), bySha: new Map() };
      const { data_version: version } = await lib.get('PRAGMA data_version');
      const before = kept.get(lib);
      if (before?.version === version) return before;
      const rows = await lib.all(`SELECT id,sha,title,title_ru,author,author_ru,shelf,folder,pages,format,added_at,year,section,needs_ocr,
        CASE WHEN leaves_json IS NULL THEN pages ELSE json_array_length(leaves_json) END leaves FROM books`);
      const books = rows.map(b => ({ id: b.id, sha: b.sha, title: b.title, titleRu: b.title_ru, author: b.author, authorRu: b.author_ru, pages: b.pages, format: b.format, shelf: b.shelf, folder: b.folder,
        addedAt: b.added_at, key: letters(b.title), year: b.year, yearN: yearOf(b.year), section: b.section, scans: b.needs_ocr, sizeN: b.leaves, size: sizeOf(b.leaves), names: namesOf(b.author, b.author_ru) }));
      books.sort((a, b) => collator.compare(a.key, b.key));
      const byShelf = new Map();
      for (const b of books) { if (!byShelf.has(b.shelf)) byShelf.set(b.shelf, []); byShelf.get(b.shelf).push(b); }
      const next = { lib, version, books, byShelf, bySha: new Map(books.map(b => [b.sha, b])) };
      kept.set(lib, next);
      return next;
    }
  };
}

module.exports = { createCatalog, yearOf, sizeOf, namesOf, letters, collator };
