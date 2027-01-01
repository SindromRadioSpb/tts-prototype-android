'use strict';
// Synthetic people, consent and books for the account library. Real migrations, orders and artifacts.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sql = require('../../db/sqlite');
const artifacts = require('../../db/learnerArtifactsRepo');
const { createLibraryStore } = require('../../mylibrary/store');

const dirMigrations = path.join(__dirname, '..', '..', 'migrations');
const MIGRATIONS = [20, 21, 22, 23, 48, 50, 105, 122, 123, 124, 125, 130, 143, 144, 145, 147, 152, 153, 154, 155, 156, 157, 158];
const read = (n, dir = dirMigrations) => fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.startsWith(String(n).padStart(3, '0') + '_'))), 'utf8');

async function people(t, { upTo = 999 } = {}) {
  await sql.closeDb();   // a second library inside one test starts from nothing
  await sql.initDb(':memory:');
  const db = sql.getDb();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-library-'));
  const store = createLibraryStore({ dir });
  const closing = [];   // what holds the files goes first
  t.after(async () => { for (const stop of closing) await stop(); await store.closeAll(); await sql.closeDb(); fs.rmSync(dir, { recursive: true, force: true }); });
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
  return { closing, db, dir, store, artifacts, exec, run, all, grant, migration: read, down: n => read(n, path.join(dirMigrations, 'down')) };
}

const sha = c => String(c).repeat(64).slice(0, 64);
const page = (n, text = `זה עמוד מספר ${n} של הספר.`, extra = {}) => ({ n, anchor: `pdf:${n + 1}`, printed: String(n + 1), chapter: null, text, needsOcr: false, ocr: false, ...extra });
const meta = (extra = {}) => ({ title: 'ספר בדיקה', titleRu: 'Проверочная книга', author: 'פלוני', authorRu: 'Автор', format: 'pdf', kind: 'Книга',
  folder: '', year: '1970', section: '', description: '', shelf: 'books', ...extra });
const book = ({ id = 'a', pages = 3, list, ...extra } = {}) => ({ sha: sha(id), meta: meta(extra), pages: list || Array.from({ length: pages }, (_, n) => page(n)) });

// The real routes on a random port. Only the two sessions are simulated.
async function serve(t, options = {}) {
  const f = await people(t), express = require('express'), app = express();
  app.use(express.json({ limit: '10mb' }));
  const api = require('../../mylibrary/routes').install(app, {
    store: f.store, db: () => f.db, artifacts: f.artifacts,
    requireUser: async (req, res) => {
      const id = req.get('x-test-user');
      if (['owner', 'u1', 'u2'].includes(id)) return { user: { id, role: id === 'owner' ? 'owner' : 'learner' } };
      res.status(401).json({ ok: false, error: 'AUTH_REQUIRED' }); return null;
    },
    requireCsrf: (req, res, auth) => req.get('X-LP-CSRF') === 'csrf-' + auth.user.id || (res.status(403).json({ ok: false, error: 'BAD_CSRF' }), false),
    ...options
  });
  f.closing.push(() => api.search.close());
  const server = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => new Promise(ok => { server.close(ok); server.closeAllConnections(); }));
  const base = 'http://127.0.0.1:' + server.address().port;
  const call = async (user, method, url, body, { csrf = 'csrf-' + user, headers = {} } = {}) => {
    const raw = Buffer.isBuffer(body);
    const r = await fetch(base + (url.startsWith('/api/') ? url : '/api/me/library' + url), { method,
      headers: { ...(user ? { 'x-test-user': user, 'X-LP-CSRF': csrf } : {}), ...(body ? { 'content-type': raw ? 'application/octet-stream' : 'application/json' } : {}), ...headers },
      ...(body ? { body: raw ? body : JSON.stringify(body) } : {}) });
    const text = await r.text();
    return { status: r.status, headers: r.headers, body: text ? JSON.parse(text) : null };
  };
  return { ...f, app, api, base, call };
}

module.exports = { serve, people, sha, page, meta, book };
