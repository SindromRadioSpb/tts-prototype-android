'use strict';
// YAEL exam catalog (migration 113): exams authored by dot or imported by the operator, plus the r1 diagnostic that
// lives as a private file on the volume. Keys never leave the server before an answer is given.
const fs = require('node:fs');
const path = require('node:path');
const { normalizeExam, versionOf, KINDS } = require('./exams.cjs');

const run = (db, sql, args = []) => new Promise((res, rej) => db.run(sql, args, function (e) { e ? rej(e) : res(this.changes); }));
const all = (db, sql, args = []) => new Promise((res, rej) => db.all(sql, args, (e, r) => e ? rej(e) : res(r)));
const get = (db, sql, args = []) => new Promise((res, rej) => db.get(sql, args, (e, r) => e ? rej(e) : res(r)));
const fail = (status, code, detail) => { throw Object.assign(new Error(code), { status, code, detail }); };

const DIAGNOSTIC_META = Object.freeze({
  slug: 'diagnostic', kind: 'diagnostic', level: 2, ord: 0, minutes: 0, status: 'live',
  title: { ru: 'Стартовая диагностика', en: 'Starting diagnostic', he: 'אבחון פתיחה' },
  description: { ru: 'Три раздела экзамена на коротком наборе. Покажет, с чего начать.', en: 'All three sections on a short set. Shows where to start.', he: '' },
});

function meta(row) {
  return {
    slug: row.slug, kind: row.kind, level: row.level, ord: row.ord, status: row.status, minutes: row.minutes,
    title: JSON.parse(row.title_json), description: JSON.parse(row.description_json), item_count: row.item_count,
    sections: JSON.parse(row.sections_json), version: row.version, updated_at: row.updated_at,
  };
}

function createCatalog({ getDb, loadDiagnostic = async () => null, now = () => new Date().toISOString() }) {
  const db = () => { const d = getDb(); if (!d) fail(503, 'YAEL_DB_UNAVAILABLE'); return d; };
  async function diagnostic() {
    const bank = await loadDiagnostic().catch(() => null);
    if (!bank) return null;
    const sections = bank.blocks.map(b => ({ id: b.id, kind: KINDS[b.kind] ? b.kind : (KINDS[b.id[0]] ? b.id[0] : 'C'), title: b.title, count: b.items.length }));
    return { meta: { ...DIAGNOSTIC_META, item_count: sections.reduce((n, s) => n + s.count, 0), sections, version: versionOf(bank), writing: Boolean(bank.writing) }, bank };
  }
  return {
    async list({ includeHidden = false } = {}) {
      const rows = await all(db(), `SELECT slug,kind,level,ord,status,minutes,title_json,description_json,item_count,sections_json,version,updated_at,
        json_extract(bank_json,'$.writing') IS NOT NULL AS writing FROM yael_exams ${includeHidden ? '' : "WHERE status='live'"} ORDER BY ord, created_at`).catch(e => {
        if (/no such table/.test(String(e && e.message))) return []; throw e;
      });
      const out = rows.map(r => ({ ...meta(r), writing: Boolean(r.writing) }));
      const d = await diagnostic();
      if (d) out.unshift(d.meta);
      return out;
    },
    /** → { meta, bank } of a live exam (hidden ones only for the editor). */
    async get(slug, { includeHidden = false } = {}) {
      if (slug === 'diagnostic') { const d = await diagnostic(); if (!d) fail(503, 'YAEL_BANK_UNAVAILABLE'); return d; }
      if (typeof slug !== 'string' || !/^[a-z0-9-]{2,64}$/.test(slug)) fail(404, 'YAEL_EXAM_NOT_FOUND');
      const row = await get(db(), 'SELECT * FROM yael_exams WHERE slug=?', [slug]);
      if (!row || (row.status !== 'live' && !includeHidden)) fail(404, 'YAEL_EXAM_NOT_FOUND');
      const bank = JSON.parse(row.bank_json);
      return { meta: { ...meta(row), writing: Boolean(bank.writing) }, bank };
    },
    /** Create or replace an exam (dot / operator). A replaced exam keeps old attempts on their frozen version. */
    async upsert(actor, input) {
      const ex = normalizeExam(input);
      const version = versionOf(ex.bank), t = now();
      await run(db(), `INSERT INTO yael_exams(slug,kind,level,ord,status,title_json,description_json,minutes,bank_json,version,item_count,sections_json,created_by,created_at,updated_at)
        VALUES (?,?,?,?,'live',?,?,?,?,?,?,?,?,?,?)
        ON CONFLICT(slug) DO UPDATE SET kind=excluded.kind, level=excluded.level, ord=excluded.ord, title_json=excluded.title_json,
          description_json=excluded.description_json, minutes=excluded.minutes, bank_json=excluded.bank_json, version=excluded.version,
          item_count=excluded.item_count, sections_json=excluded.sections_json, updated_at=excluded.updated_at
        WHERE yael_exams.version <> excluded.version OR yael_exams.ord <> excluded.ord`,
      [ex.slug, ex.kind, ex.level, ex.ord, JSON.stringify(ex.title), JSON.stringify(ex.description), ex.minutes, JSON.stringify(ex.bank), version,
        ex.item_count, JSON.stringify(ex.sections), String(actor), t, t]);
      return (await this.get(ex.slug, { includeHidden: true })).meta;
    },
    async setStatus(slug, status) {
      if (!['live', 'hidden'].includes(status)) fail(400, 'YAEL_INVALID_INPUT');
      const changed = await run(db(), 'UPDATE yael_exams SET status=?, updated_at=? WHERE slug=?', [status, now(), String(slug)]);
      if (!changed) fail(404, 'YAEL_EXAM_NOT_FOUND');
      return (await this.get(slug, { includeHidden: true })).meta;
    },
    /** Operator provisioning: every *.json in DATA_DIR/yael/exams is upserted (unchanged ones are no-ops). */
    async importDir(dir) {
      let names = [];
      try { names = fs.readdirSync(dir).filter(n => /^[a-z0-9-]+\.json$/.test(n)).sort(); } catch (_) { return { imported: 0, failed: [] }; }
      let imported = 0; const failed = [];
      for (const name of names) {
        // At boot other writers share the database: a busy lock is retried (3.11.963 lost mock-1 to SQLITE_BUSY once).
        for (let attempt = 1; ; attempt++) {
          try { await this.upsert('operator', JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))); imported++; break; }
          catch (e) {
            if (e.code === 'SQLITE_BUSY' && attempt < 5) { await new Promise(r => setTimeout(r, 400 * attempt)); continue; }
            failed.push({ name, code: e.code || 'PARSE', detail: e.detail || null }); break;
          }
        }
      }
      return { imported, failed };
    },
  };
}

module.exports = { createCatalog, DIAGNOSTIC_META };
