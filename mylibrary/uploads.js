'use strict';
// Books come in from the site or from the PC program by the same door: a scan lists the files, the server answers
// what it lacks, each book is taken whole or not at all, and only a finished scan removes what has disappeared.
const { randomUUID } = require('node:crypto');
const { textVersion, cleanText } = require('./textVersion');
const { shelfOf } = require('./shelves');

const SHA = /^[a-f0-9]{64}$/;
const ANCHOR = /^(?:(?:pdf|txt|docx|html):[1-9]\d{0,8}|epub:[1-9]\d{0,8}:[1-9]\d{0,8})(?::\d{1,10})?$/;
const FORMATS = { pdf: 'pdf', epub: 'epub', docx: 'docx', html: 'html', htm: 'html', txt: 'txt' };
const LIMITS = { title: 320, titleRu: 320, author: 240, authorRu: 240, kind: 160, year: 40, section: 240, description: 1600 };
const LIST_MAX = 1000, PAGES_MAX = 65535;
const fail = (code, detail) => Object.assign(new Error(code), { code, ...(detail ? { detail } : {}) });
const isText = (v, max) => typeof v === 'string' && v.length > 0 && v.length <= max;
const line = (v, max) => cleanText(typeof v === 'string' ? v : '').replace(/[\u0001-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, max).toWellFormed();

function cleanMeta(meta, folder) {
  const out = Object.fromEntries(Object.entries(LIMITS).map(([key, max]) => [key, line(meta?.[key], max)]));
  out.format = FORMATS[String(meta?.format || '').toLowerCase()];
  out.folder = folder;
  if (!out.format || !(out.title || out.titleRu)) throw fail('LIST_INVALID');
  out.title ||= out.titleRu;
  out.shelf = shelfOf(out).id;
  return out;
}
const metaOf = book => Object.fromEntries([...Object.keys(LIMITS), 'format', 'folder', 'shelf'].map(key => [key, book[key]]));
const sameMeta = (book, meta) => Object.keys(meta).every(key => book[key] === meta[key]);

// `replaced(user, [[old, new]…], gone)`: another file lies where a book was; told once, after the look is over.
function createUploads({ store, limits, now = () => new Date().toISOString(), replaced = async () => {} }) {
  // `program`: the request comes with a computer's key, which knows nothing but its own books.
  async function current(userId, scanId, program) {
    const lib = await store.has(userId) ? await store.open(userId) : null;
    const scan = lib && await lib.get('SELECT scans.*,sources.kind FROM scans JOIN sources ON sources.id=scans.source_id WHERE scans.id=?', [String(scanId)]);
    if (!scan || (program && scan.kind !== 'program')) throw fail('SCAN_NOT_FOUND');
    const last = await lib.get('SELECT id FROM scans WHERE source_id=? ORDER BY rowid DESC LIMIT 1', [scan.source_id]);
    if (last.id !== scan.id || scan.finished_at) throw fail('SCAN_STALE');
    return { lib, scan };
  }
  async function room(userId) {
    if (await store.freeBytes() < limits.minFree || await store.bytes(userId) >= await limits.bytesFor(userId)) throw fail('LIBRARY_FULL');
  }

  return {
    async begin(userId, { sourceId, kind, name } = {}, { program = false } = {}) {
      if (!isText(sourceId, 80) || !/^[\w.-]+$/.test(sourceId) || !['folder', 'files', 'program'].includes(kind) || (program && kind !== 'program')) throw fail('SCAN_INVALID');
      await room(userId);
      const lib = await store.open(userId), scanId = randomUUID(), at = now();
      const known = await lib.get('SELECT kind FROM sources WHERE id=?', [sourceId]);
      if (known && known.kind !== kind) throw fail('SCAN_INVALID');
      await lib.write(async (db, run) => {
        await run('INSERT INTO sources(id,kind,name,updated_at) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name', [sourceId, kind, line(name, 200), at]);
        await run('DELETE FROM scans WHERE source_id=? AND rowid<(SELECT MAX(rowid) FROM scans WHERE source_id=?)', [sourceId, sourceId]);
        await run('INSERT INTO scans(id,source_id,started_at) VALUES(?,?,?)', [scanId, sourceId, at]);
      });
      return { scanId };
    },

    async list(userId, scanId, files, { program = false, total } = {}) {
      const { lib, scan } = await current(userId, scanId, program);
      if (!Array.isArray(files) || !files.length || files.length > LIST_MAX || (total != null && !(Number.isSafeInteger(total) && total > 0))) throw fail('LIST_INVALID');
      const rows = files.map(f => {
        if (!f || !SHA.test(f.key) || !SHA.test(f.sha) || (f.textSha != null && !SHA.test(f.textSha))) throw fail('LIST_INVALID');
        const folder = line(f.folder, 200);
        return { key: f.key, sha: f.sha, textSha: f.textSha || null, folder, meta: f.meta == null ? null : cleanMeta(f.meta, folder) };
      });
      const have = new Map((await lib.books({ ids: rows.map(r => r.sha) })).map(b => [b.sha, b]));
      // The site asks by the fingerprint alone before it reads a file: a book on the shelves keeps its description.
      const missing = new Set(rows.filter(r => !r.meta && !have.has(r.sha)).map(r => r.sha)), listed = rows.filter(r => r.meta || have.has(r.sha));
      await lib.write(async (db, run) => {
        if (total) await run('UPDATE scans SET listed=? WHERE id=?', [total, scan.id]);
        // A book that is on the shelves already has only changed its place.
        const fresh = JSON.stringify(listed.filter(r => !have.has(r.sha)).map(r => [r.key, r.sha]));
        await run(`INSERT OR IGNORE INTO replaced(old,new) SELECT f.sha,value->>1 FROM json_each(?) JOIN files f ON f.source_id=? AND f.file_key=value->>0 AND f.sha<>value->>1`, [fresh, scan.source_id]);
        for (const r of listed) await run(`INSERT INTO files(source_id,file_key,sha,folder,scan_id,text_sha,meta_json) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(source_id,file_key) DO UPDATE SET sha=excluded.sha,folder=excluded.folder,scan_id=excluded.scan_id,text_sha=excluded.text_sha,meta_json=excluded.meta_json`,
          [scan.source_id, r.key, r.sha, r.folder, scan.id, r.textSha, JSON.stringify(r.meta || metaOf(have.get(r.sha)))]);
      });
      // The PC program knows the person's catalogue; a file name from the site does not replace it.
      const known = scan.kind === 'program' ? new Set() : new Set((await lib.all(`SELECT DISTINCT f.sha FROM files f JOIN sources s ON s.id=f.source_id WHERE s.kind='program'`)).map(f => f.sha));
      for (const r of listed) {
        const book = have.get(r.sha);
        if (!book || (r.textSha && r.textSha !== book.textSha)) missing.add(r.sha);
        else if (r.meta && !known.has(r.sha) && !sameMeta(book, r.meta)) await lib.setMeta(r.sha, r.meta);
      }
      return { missing: [...missing] };
    },

    async book(userId, scanId, sha, { textSha, pages } = {}, { program = false } = {}) {
      const { lib, scan } = await current(userId, scanId, program);
      const listed = SHA.test(sha) && await lib.get('SELECT meta_json FROM files WHERE source_id=? AND scan_id=? AND sha=? LIMIT 1', [scan.source_id, scan.id, sha]);
      if (!listed) throw fail('BOOK_NOT_LISTED');
      if (!Array.isArray(pages) || !pages.length || pages.length > PAGES_MAX ||
        pages.some((p, i) => !p || p.n !== i || typeof p.text !== 'string' || !ANCHOR.test(p.anchor))) throw fail('BOOK_INVALID');
      if (textSha != null && textSha !== textVersion(pages)) throw fail('BOOK_DAMAGED');
      await room(userId);
      const saved = await lib.putBook({ sha, meta: JSON.parse(listed.meta_json), pages });
      return { textSha: saved.textSha, pages: saved.pages, needsOcr: saved.needsOcr };
    },

    // An unplugged disk looks like an empty folder: nothing is removed unless the person said the folder is empty.
    async finish(userId, scanId, { emptied = false } = {}, { program = false } = {}) {
      const { lib, scan } = await current(userId, scanId, program);
      const seen = await lib.get('SELECT COUNT(*) n FROM files WHERE scan_id=?', [scan.id]);
      if (!seen.n && (program || emptied !== true)) throw fail('SCAN_EMPTY');
      await lib.write(async (db, run) => {
        if (scan.kind !== 'files') await run('DELETE FROM files WHERE source_id=? AND scan_id<>?', [scan.source_id, scan.id]);
        await run('UPDATE scans SET finished_at=? WHERE id=?', [now(), scan.id]);
        await run('UPDATE sources SET updated_at=? WHERE id=?', [now(), scan.source_id]);
      });
      const gone = await lib.all('SELECT sha FROM books WHERE sha NOT IN (SELECT sha FROM files)');
      await lib.dropBooks(gone.map(b => b.sha));
      const pairs = await lib.all('SELECT id,old,new FROM replaced WHERE new IN (SELECT sha FROM books) ORDER BY id');
      if (pairs.length) try {
        const kept = new Set((await lib.all('SELECT DISTINCT sha FROM files WHERE sha IN (SELECT old FROM replaced)')).map(f => f.sha));
        await replaced(userId, pairs.map(p => [p.old, p.new]), new Set(pairs.map(p => p.old).filter(s => !kept.has(s))));
        await lib.write((db, run) => run('DELETE FROM replaced WHERE id<=?', [pairs.at(-1).id]));
      } catch (e) { console.error('[library] replaced', String(e?.code || e?.name || 'ERROR').replace(/[^\w.-]/g, '').slice(0, 40)); }   // told again after the next look
      return { books: (await lib.get('SELECT COUNT(*) n FROM books')).n, removed: gone.length };
    },

    // One book chosen by itself. A book of a folder would only come back with the next look at the folder.
    async remove(userId, sha) {
      const lib = await store.has(userId) ? await store.open(userId) : null;
      if (!lib || !await lib.book(String(sha))) throw fail('BOOK_NOT_FOUND');
      if (!await lib.removable(sha)) throw fail('BOOK_FROM_FOLDER');
      await lib.write((db, run) => run('DELETE FROM files WHERE sha=?', [sha]));
      await lib.dropBooks([sha]);
    }
  };
}

module.exports = { createUploads, SHA };
