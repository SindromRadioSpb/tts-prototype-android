#!/usr/bin/env node
'use strict';
// Rehearsal of migration 104 on a COPY of the production database (plan 2026-11-29-publication-snapshot-dedup, Task 3).
// Usage: node scripts/ops/rehearse-publication-snapshot-dedup.js <path to app.db copy> [--vacuum-into <path>]
// Never point it at the live database: it migrates the file in place.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const sqlite3 = require('sqlite3');

const args = process.argv.slice(2);
const dbPath = args[0];
const vacuumInto = args.includes('--vacuum-into') ? args[args.indexOf('--vacuum-into') + 1] : null;
if (!dbPath || !fs.existsSync(dbPath)) { console.error('usage: rehearse-publication-snapshot-dedup.js <app.db copy> [--vacuum-into <path>]'); process.exit(2); }
if (/^\/app\/data\//.test(path.resolve(dbPath))) { console.error('refusing the live database path'); process.exit(2); }

const MIGRATION = path.join(__dirname, '..', '..', 'migrations', '104_publication_snapshot_store.sql');
const db = new sqlite3.Database(dbPath);
const exec = sql => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const all = (sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));
const run = (sql, p = []) => new Promise((res, rej) => db.run(sql, p, e => e ? rej(e) : res()));
const mb = n => (n / 1048576).toFixed(1) + ' MB';
const size = f => { try { return fs.statSync(f).size; } catch (_) { return 0; } };

// One digest per table: rows streamed in key order, each row hashed as JSON with sorted keys (column order may differ
// only after a down migration; here it must not, but the digest should be about values).
function digest(table, key) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256'); let n = 0;
    db.each(`SELECT * FROM ${table} ORDER BY ${key}`, (e, row) => {
      if (e) return reject(e);
      n++; h.update(JSON.stringify(Object.fromEntries(Object.entries(row).sort())) + '\n');
    }, e => e ? reject(e) : resolve({ rows: n, sha256: h.digest('hex') }));
  });
}

(async () => {
  const t0 = Date.now();
  await exec('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA busy_timeout=30000;');
  const applied = (await all("SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1"))[0];
  console.log('file', mb(size(dbPath)), 'last migration', applied && applied.version);
  if (applied && applied.version >= '104_publication_snapshot_store') { console.error('104 already applied'); process.exit(2); }

  const before = { drafts: await digest('publication_draft_items', 'item_id'), editions: await digest('published_corpus_edition_items', 'edition_item_id') };
  console.log('before', JSON.stringify(before), ((Date.now() - t0) / 1000).toFixed(1) + 's');

  let walPeak = 0; const wal = dbPath + '-wal';
  const poll = setInterval(() => { walPeak = Math.max(walPeak, size(wal)); }, 200);
  const t1 = Date.now();
  await exec('BEGIN IMMEDIATE;');
  try {
    await exec(fs.readFileSync(MIGRATION, 'utf8'));
    await run('INSERT INTO schema_migrations(version, applied_at) VALUES(?, ?)', ['104_publication_snapshot_store', new Date().toISOString()]);
    await exec('COMMIT;');
  } catch (e) { await exec('ROLLBACK;').catch(() => {}); clearInterval(poll); console.error('MIGRATION FAILED', e.message); process.exit(1); }
  const migrateSec = (Date.now() - t1) / 1000;
  walPeak = Math.max(walPeak, size(wal)); clearInterval(poll);
  console.log('migration', migrateSec.toFixed(1) + 's', 'wal peak', mb(walPeak));

  const after = { drafts: await digest('publication_draft_items', 'item_id'), editions: await digest('published_corpus_edition_items', 'edition_item_id') };
  const same = JSON.stringify(after) === JSON.stringify(before);
  console.log('after ', JSON.stringify(after), same ? 'IDENTICAL' : 'DIFFERENT');

  const store = (await all('SELECT COUNT(*) n, COALESCE(SUM(bytes),0) b FROM publication_snapshots'))[0];
  console.log('publication_snapshots', store.n, 'bodies', mb(store.b));
  const fk = await all('PRAGMA foreign_key_check');
  console.log('foreign_key_check', fk.length ? JSON.stringify(fk.slice(0, 5)) : 'empty');
  const integrity = (await all('PRAGMA integrity_check'))[0].integrity_check;
  console.log('integrity_check', integrity);
  await exec('PRAGMA wal_checkpoint(TRUNCATE);');
  console.log('file after migration (before VACUUM)', mb(size(dbPath)));
  if (vacuumInto) {
    if (fs.existsSync(vacuumInto)) fs.unlinkSync(vacuumInto);
    const t2 = Date.now(); await run('VACUUM INTO ?', [vacuumInto]);
    console.log('VACUUM INTO', mb(size(vacuumInto)), ((Date.now() - t2) / 1000).toFixed(1) + 's');
  }
  const ok = same && !fk.length && integrity === 'ok';
  console.log(ok ? 'REHEARSAL OK' : 'REHEARSAL FAILED', 'total', ((Date.now() - t0) / 1000).toFixed(1) + 's');
  db.close(); process.exit(ok ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
