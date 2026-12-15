#!/usr/bin/env node
'use strict';
// Publication package retention (owner 2026-12-15): removes the corpus ZIP of every edition that is not its corpus's current
// one. Such a package is rebuilt from the database and the edition's audio if that edition is ever current again (rollback,
// restore). Edition audio and every database row stay. Default is a read-only plan; --apply removes.
//   node scripts/premium/prune-publication-packages.cjs --db-path <app.db> --data-dir <data> [--apply]
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createPublicationRepo } = require('../../db/publicationRepo');

function args(argv) {
  const out = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db-path') out.dbPath = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--apply') out.apply = true;
    else if (a === '--dry') out.apply = false;
    else throw new Error('UNKNOWN_OPTION:' + a);
  }
  for (const k of ['dbPath', 'dataDir']) if (!out[k]) throw new Error('MISSING_OPTION:' + k);
  return out;
}
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const mb = n => (n / 1e6).toFixed(1) + ' MB';

async function main() {
  const o = args(process.argv.slice(2));
  const db = await new Promise((res, rej) => { const d = new sqlite3.Database(path.resolve(o.dbPath), e => e ? rej(e) : res(d)); });
  db.configure('busyTimeout', 30000);   // the live server writes the same database
  try {
    const repo = createPublicationRepo({ db, dataDir: path.resolve(o.dataDir) });
    console.log(o.apply ? 'MODE apply' : 'MODE dry (nothing is removed)');
    const { removed, bytes } = await repo.prunePackages({ apply: o.apply });
    const slugs = new Map((await all(db, 'SELECT corpus_id,slug FROM published_corpora')).map(r => [r.corpus_id, r.slug]));
    const per = new Map();
    for (const r of removed) { const x = per.get(r.corpus_id) || { n: 0, bytes: 0 }; x.n++; x.bytes += r.bytes; per.set(r.corpus_id, x); }
    for (const [id, x] of [...per].sort((a, b) => b[1].bytes - a[1].bytes)) console.log(`${slugs.get(id) || id}  ${x.n} packages  ${mb(x.bytes)}`);
    console.log(`TOTAL ${removed.length} packages ${mb(bytes)}`);
  } finally { await new Promise(r => db.close(r)); }
}
main().catch(e => { console.error(e && e.stack || e); process.exit(1); });
