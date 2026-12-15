#!/usr/bin/env node
'use strict';
// Mediatheque word sync (spec 2026-12-15 §3.5, owner-approved): add whisper word timing to Mediatheque videos
// published before word sync. Default is a read-only plan; --apply writes (one card edit per video, TEXT_ONLY).
// Production write: run --dry first, show the owner the numbers, then --apply.
//   node scripts/premium/backfill-mediatheque-word-timing.cjs --db-path <app.db> --data-dir <data> [--owner-user-id id] [--apply]
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createPublicationRepo } = require('../../db/publicationRepo');
const { backfillWordTiming } = require('../../publication/wordTimingBackfill');

function args(argv) {
  const out = { apply: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--db-path') out.dbPath = argv[++i];
    else if (a === '--data-dir') out.dataDir = argv[++i];
    else if (a === '--owner-user-id') out.ownerUserId = argv[++i];
    else if (a === '--apply') out.apply = true;
    else if (a === '--dry') out.apply = false;
    else throw new Error('UNKNOWN_OPTION:' + a);
  }
  for (const k of ['dbPath', 'dataDir']) if (!out[k]) throw new Error('MISSING_OPTION:' + k);
  return out;
}
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));

async function main() {
  const o = args(process.argv.slice(2));
  const db = await new Promise((res, rej) => { const d = new sqlite3.Database(path.resolve(o.dbPath), e => e ? rej(e) : res(d)); });
  // The live server writes the same database: wait for its locks instead of failing with SQLITE_BUSY (2026-12-15 prod run:
  // a publish that failed this way left an active draft that blocked every other card edit until a retry finished it).
  db.configure('busyTimeout', 30000);
  try {
    const owners = o.ownerUserId ? await all(db, "SELECT id,role FROM users WHERE id=? AND lower(role)='owner'", [o.ownerUserId])
      : await all(db, "SELECT id,role FROM users WHERE lower(role)='owner' ORDER BY id");
    if (owners.length !== 1) throw new Error(owners.length ? 'OWNER_USER_AMBIGUOUS' : 'OWNER_USER_NOT_FOUND');
    const repo = createPublicationRepo({ db, dataDir: path.resolve(o.dataDir) });
    console.log(o.apply ? 'MODE apply' : 'MODE dry (nothing is written)');
    const { items } = await backfillWordTiming({ db, repo, dataDir: path.resolve(o.dataDir), actor: owners[0], apply: o.apply,
      log: x => console.log([x.status, x.slug + '/' + x.workId, x.rows != null ? x.rowsWithWords + '/' + x.rows + ' rows with words' : '', x.error || ''].filter(Boolean).join('  ')) });
    const count = {}; for (const x of items) count[x.status] = (count[x.status] || 0) + 1;
    console.log('TOTAL ' + items.length + ' ' + JSON.stringify(count));
    if (count.failed) process.exitCode = 1;
  } finally { await new Promise(r => db.close(r)); }
}
main().catch(e => { console.error('FAIL ' + (e && e.message || e)); process.exitCode = 1; });
