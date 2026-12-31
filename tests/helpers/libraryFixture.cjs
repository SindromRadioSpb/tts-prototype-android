'use strict';
// Synthetic people, consent and books for the account library. Real migrations, orders and artifacts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sql = require('../../db/sqlite');
const artifacts = require('../../db/learnerArtifactsRepo');
const { createLibraryStore } = require('../../mylibrary/store');

const dirMigrations = path.join(__dirname, '..', '..', 'migrations');
const MIGRATIONS = [20, 21, 22, 23, 48, 50, 105, 122, 123, 124, 125, 130, 143, 144, 145, 147, 152, 153];
const read = (n, dir = dirMigrations) => fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.startsWith(String(n).padStart(3, '0') + '_'))), 'utf8');

async function people(t, { upTo = 999 } = {}) {
  await sql.initDb(':memory:');
  const db = sql.getDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-library-'));
  const store = createLibraryStore({ dir });
  t.after(async () => { await store.closeAll(); await sql.closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });
  const exec = s => new Promise((ok, no) => db.exec(s, e => e ? no(e) : ok()));
  const run = (s, p = []) => new Promise((ok, no) => db.run(s, p, function (e) { e ? no(e) : ok(this); }));
  const all = (s, p = []) => new Promise((ok, no) => db.all(s, p, (e, r) => e ? no(e) : ok(r)));
  for (const n of MIGRATIONS) if (n <= upTo) await exec(read(n));
  await exec("INSERT INTO users(id, role) VALUES ('owner','owner'),('u1','learner'),('u2','learner')");
  let tick = 0;
  const grant = (user, on = true, version = artifacts.REQUIRED_CONSENT_VERSION) =>
    run('INSERT INTO consent_records(id,user_id,consent_key,granted,consent_version,created_at) VALUES(?,?,?,?,?,?)',
      ['grant-' + ++tick, user, 'cloud_texts', Number(on), version, new Date(Date.UTC(2026, 0, 1) + tick * 1000).toISOString()]);
  for (const u of ['owner', 'u1', 'u2']) await grant(u);
  return { db, dir, store, artifacts, exec, run, all, grant, migration: read, down: n => read(n, path.join(dirMigrations, 'down')) };
}

const sha = c => String(c).repeat(64).slice(0, 64);
const page = (n, text = `זה עמוד מספר ${n} של הספר.`, extra = {}) => ({ n, anchor: `pdf:${n + 1}`, printed: String(n + 1), chapter: null, text, needsOcr: false, ocr: false, ...extra });
const meta = (extra = {}) => ({ title: 'ספר בדיקה', titleRu: 'Проверочная книга', author: 'פלוני', authorRu: 'Автор', format: 'pdf', kind: 'Книга',
  folder: '', year: '1970', section: '', description: '', shelf: 'books', ...extra });
const book = ({ id = 'a', pages = 3, list, ...extra } = {}) => ({ sha: sha(id), meta: meta(extra), pages: list || Array.from({ length: pages }, (_, n) => page(n)) });

module.exports = { people, sha, page, meta, book };
