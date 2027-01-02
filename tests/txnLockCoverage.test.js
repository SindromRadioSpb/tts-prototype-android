'use strict';
// O-212: node-sqlite3 has one shared connection, so two explicit transactions at once answer «cannot start a transaction
// within a transaction». Every module that opens one must wait in the process-wide line (db/txnLock.js).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sqlite3 = require('sqlite3');
const ROOT = path.join(__dirname, '..');
// Own connection or no server process: the schema runner, the restore script, the search index, the library file.
const OWN = new Set(['db/migrate.js', 'db/restoreErasureReplay.js', 'db/publicSearchWorker.js', 'mylibrary/store.js']);

test('every module with an explicit transaction on the shared connection takes its turn', () => {
  const files = ['db', 'lib', 'mediaqueue', 'assistant', 'news', 'mylibrary', 'agent', 'publication'].flatMap(dir =>
    fs.readdirSync(path.join(ROOT, dir), { recursive: true }).filter(f => String(f).endsWith('.js')).map(f => dir + '/' + String(f).replace(/\\/g, '/')));
  const alone = files.filter(f => {
    const code = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const begins = (code.match(/["'`]BEGIN IMMEDIATE/g) || []).length;
    return begins && !OWN.has(f) && !/withTxnLock\(/.test(code);
  });
  assert.deepEqual(alone, []);
});

test('the publication repo waits for a transaction another module has open', async t => {
  const { withTxnLock } = require('../db/txnLock');
  const { createPublicationRepo } = require('../db/publicationRepo');
  const db = await new Promise((ok, no) => { const d = new sqlite3.Database(':memory:', e => e ? no(e) : ok(d)); });
  const exec = s => new Promise((ok, no) => db.exec(s, e => e ? no(e) : ok()));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-txn-'));
  t.after(async () => { await new Promise(r => db.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  for (const m of ['020_identity.sql', '056_group_song_corpus_p0.sql', '057_group_corpus_audio_revisions.sql', '058_group_corpus_catalog_metadata.sql',
    '063_publication_domain.sql', '067_mediatheque_structure.sql', '068_mediatheque_material_purge.sql', '069_mediatheque_purge_sources.sql', '103_media_daily_seen.sql'])
    await exec(fs.readFileSync(path.join(ROOT, 'migrations', m), 'utf8'));
  await exec("INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
  const repo = createPublicationRepo({ db, dataDir: dir });
  let open = false;
  const news = withTxnLock(async () => { await exec('BEGIN IMMEDIATE'); open = true; await new Promise(r => setTimeout(r, 60)); await exec('COMMIT'); open = false; });
  while (!open) await new Promise(r => setTimeout(r, 2));
  const [swept] = await Promise.all([repo.sweepMediathequeDaily({ id: 'owner', role: 'owner' }), news]);
  assert.deepEqual(swept.expired, []);
});
