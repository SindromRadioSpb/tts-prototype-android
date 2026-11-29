'use strict';
// Migration 104 (docs/superpowers/specs/2026-11-29-publication-snapshot-dedup-design.md): every publication snapshot body
// is stored once in publication_snapshots, while publication_draft_items / published_corpus_edition_items stay readable
// and writable under their old names with the same columns.
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const sqlite3 = require('sqlite3');

const ROOT = path.join(__dirname, '..');
const mig = name => fs.readFileSync(path.join(ROOT, 'migrations', name), 'utf8');
const UP = '104_publication_snapshot_store.sql', DOWN = path.join('down', '104_publication_snapshot_store.sql');
const PURGED = '{"purged":true}';
const T = '2026-11-29T00:00:00.000Z';
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const H = c => c.repeat(64);

const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const run = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));
const get = async (db, sql, p = []) => (await all(db, sql, p))[0];
// The runner wraps one migration in one transaction (db/migrate.js).
const apply = async (db, sql) => { await exec(db, 'BEGIN IMMEDIATE;'); try { await exec(db, sql); await exec(db, 'COMMIT;'); } catch (e) { await exec(db, 'ROLLBACK;'); throw e; } };

const BODY = { A: JSON.stringify({ library: { texts: [{ title: 'A', rows: [{ he: 'שלום' }] }] } }),
  B: JSON.stringify({ library: { texts: [{ title: 'B', topic: 'x', rows: [] }] } }),
  C: JSON.stringify({ library: { texts: [{ title: 'C', tags: ['t'] }] } }) };

async function draftItem(db, id, draft, pos, key, { body = BODY[key], hash = sha(BODY[key]) } = {}) {
  await run(db, `INSERT INTO publication_draft_items(item_id,draft_id,position_no,source_domain,source_corpus_id,source_work_id,source_revision,source_hash,snapshot_json,snapshot_sha256,title,creator,expected_audio_count,validation_json,copied_at,validated_at)
    VALUES(?,?,?,'MY_TEXTS',NULL,?,NULL,?,?,?,?,NULL,0,NULL,?,NULL)`, [id, draft, pos, 'w' + key, H('a'), body, hash, 'T' + key, T]);
}
async function editionItem(db, id, edition, pos, key, { body = BODY[key], hash = sha(BODY[key]) } = {}) {
  await run(db, `INSERT INTO published_corpus_edition_items(edition_item_id,edition_id,source_item_id,public_work_id,position_no,title,creator,snapshot_json,snapshot_sha256,public_read_allowed,public_stream_allowed,package_download_allowed,rights_basis,rights_asserted_at,expected_audio_count,included_audio_count,asset_missing,package_complete)
    VALUES(?,?,?,?,?,?,NULL,?,?,1,0,0,'own',?,0,0,0,1)`, [id, edition, 'src-' + id, 'w' + key, pos, 'T' + key, body, hash, T]);
}

// Corpus c1: drafts d1 (published) and d2 (active), editions e1/e2. Bodies A,B,C; B purged in e1 only.
async function seeded({ withConflict = false } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;');
  for (const m of ['020_identity.sql', '063_publication_domain.sql', '064_physics_task_resources.sql', '068_mediatheque_material_purge.sql']) await exec(db, mig(m));
  // Stands in for 065's trigger, which reads published_corpus_edition_items by name from another table's trigger.
  await exec(db, `CREATE TABLE probe(edition_item_id TEXT);
    CREATE TRIGGER trg_probe BEFORE INSERT ON probe BEGIN
      SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM published_corpus_edition_items i WHERE i.edition_item_id=NEW.edition_item_id)
        THEN RAISE(ABORT,'PROBE_TARGET_INVALID') END; END;`);
  await run(db, "INSERT INTO users(id,role) VALUES('u1','owner')");
  await run(db, `INSERT INTO published_corpora(corpus_id,slug,title,status,created_by,updated_by,created_at,updated_at) VALUES('c1','c-one','C1','PUBLISHED','u1','u1',?,?)`, [T, T]);
  for (const [id, n, state] of [['d1', 1, 'PUBLISHED'], ['d2', 2, 'ACTIVE']])
    await run(db, `INSERT INTO publication_drafts(draft_id,corpus_id,draft_number,version,state,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,1,?,'u1','u1',?,?)`, [id, 'c1', n, state, T, T]);
  for (const [id, n, d] of [['e1', 1, 'd1'], ['e2', 2, 'd2']])
    await run(db, `INSERT INTO published_corpus_editions(edition_id,corpus_id,edition_number,source_draft_id,manifest_json,manifest_sha256,item_count,asset_count,asset_missing,package_complete,package_path,package_bytes,package_sha256,published_by,published_at)
      VALUES(?,?,?,?,'{}',?,3,0,0,1,'p',0,?,'u1',?)`, [id, 'c1', n, d, H(String(n)), H('b'), T]);
  await draftItem(db, 'd1a', 'd1', 1, 'A'); await draftItem(db, 'd1b', 'd1', 2, 'B');
  await draftItem(db, 'd2a', 'd2', 1, 'A'); await draftItem(db, 'd2b', 'd2', 2, 'B'); await draftItem(db, 'd2c', 'd2', 3, 'C');
  await editionItem(db, 'e1a', 'e1', 1, 'A'); await editionItem(db, 'e1b', 'e1', 2, 'B');
  await editionItem(db, 'e2a', 'e2', 1, 'A'); await editionItem(db, 'e2b', 'e2', 2, 'B'); await editionItem(db, 'e2c', 'e2', 3, 'C');
  if (withConflict) await draftItem(db, 'd2x', 'd2', 4, 'C', { body: JSON.stringify({ other: true }), hash: sha(BODY.C) });
  await purgeEdition(db, 'e1', 'wB');
  await run(db, `INSERT INTO physics_task_resources(resource_id,corpus_id,public_work_id,logical_key,status,current_revision_id,created_by,updated_by,created_at,updated_at) VALUES('r1','c1','wA','scan','PUBLISHED',NULL,'u1','u1',?,?)`, [T, T]);
  return db;
}
async function purgeEdition(db, edition, work) {
  await run(db, `INSERT INTO published_corpus_edition_purges(edition_id,public_work_id,corpus_id,purged_by,purged_at) VALUES(?,?,'c1','u1',?)`, [edition, work, T]);
  await run(db, `UPDATE published_corpus_edition_items SET snapshot_json=?,title='[deleted]',creator=NULL,public_read_allowed=0,public_stream_allowed=0,package_download_allowed=0
    WHERE edition_id=? AND public_work_id=?`, [PURGED, edition, work]);
}
const revision = (db, id, item) => run(db, `INSERT INTO physics_task_resource_revisions(revision_id,resource_id,revision_no,edition_id,edition_item_id,public_work_id,work_snapshot_sha256,resource_kind,content_kind,title,language,storage_path,external_url,bytes,sha256,mime,quality_status,provenance_json,created_by,created_at)
  VALUES(?,'r1',?,'e2',?,'wA',?,'PDF','SUPPLEMENT','scan','HE','x.pdf',NULL,10,?,'application/pdf','ORIGINAL','{}','u1',?)`, [id, Number(id.slice(2)), item, sha(BODY.A), H(String(Number(id.slice(2)) + 5)), T]);
const dump = async db => ({
  drafts: await all(db, 'SELECT * FROM publication_draft_items ORDER BY item_id'),
  editions: await all(db, 'SELECT * FROM published_corpus_edition_items ORDER BY edition_item_id') });
const bodies = async db => (await get(db, 'SELECT COUNT(*) n FROM publication_snapshots')).n;

test('104 keeps every view row identical, columns and order included', async () => {
  const db = await seeded(); const before = await dump(db);
  await apply(db, mig(UP));
  const after = await dump(db);
  assert.deepStrictEqual(after, before);
  assert.deepStrictEqual(Object.keys(after.drafts[0]), Object.keys(before.drafts[0]));
  assert.deepStrictEqual(Object.keys(after.editions[0]), Object.keys(before.editions[0]));
});

test('104 stores each body once; a purged row reads the purged literal', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  assert.equal(await bodies(db), 3);
  assert.equal((await get(db, "SELECT snapshot_json j FROM published_corpus_edition_items WHERE edition_item_id='e1b'")).j, PURGED);
  assert.equal((await get(db, "SELECT type FROM sqlite_master WHERE name='published_corpus_edition_items'")).type, 'view');
  assert.equal((await get(db, "SELECT type FROM sqlite_master WHERE name='publication_draft_items'")).type, 'view');
});

test('an insert through the view reuses a stored body and adds a new one once', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  await run(db, `INSERT INTO publication_drafts(draft_id,corpus_id,draft_number,version,state,created_by,updated_by,created_at,updated_at) VALUES('d3','c1',3,1,'ARCHIVED','u1','u1',?,?)`, [T, T]);
  await draftItem(db, 'd3a', 'd3', 1, 'A');
  assert.equal(await bodies(db), 3);
  const D = JSON.stringify({ library: { texts: [{ title: 'D' }] } });
  await draftItem(db, 'd3d', 'd3', 2, 'C', { body: D, hash: sha(D) });
  assert.equal(await bodies(db), 4);
  assert.equal((await get(db, "SELECT snapshot_json j FROM publication_draft_items WHERE item_id='d3d'")).j, D);
  await editionItem(db, 'e2d', 'e2', 4, 'D', { body: D, hash: sha(D) });
  assert.equal(await bodies(db), 4);
});

test('the same hash with another body is refused, by the view and by the migration itself', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  await assert.rejects(draftItem(db, 'd2x', 'd2', 4, 'C', { body: JSON.stringify({ other: true }), hash: sha(BODY.C) }), /PUBLICATION_SNAPSHOT_HASH_CONFLICT/);
  const bad = await seeded({ withConflict: true });
  await assert.rejects(apply(bad, mig(UP)), /PUBLICATION_SNAPSHOT_HASH_CONFLICT/);
  assert.equal((await get(bad, "SELECT type FROM sqlite_master WHERE name='publication_draft_items'")).type, 'table', 'a refused migration leaves the schema as it was');
});

test('edition rows stay immutable through the view', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  await assert.rejects(run(db, "UPDATE published_corpus_edition_items SET title='x' WHERE edition_item_id='e2a'"), /PUBLICATION_EDITION_ITEM_IMMUTABLE/);
  await assert.rejects(run(db, "DELETE FROM published_corpus_edition_items WHERE edition_item_id='e2a'"), /PUBLICATION_EDITION_ITEM_IMMUTABLE/);
  await assert.rejects(run(db, "UPDATE published_corpus_edition_items SET snapshot_json=?,title='[deleted]',creator=NULL,public_read_allowed=0,public_stream_allowed=0,package_download_allowed=0 WHERE edition_item_id='e2a'", [PURGED]),
    /PUBLICATION_EDITION_ITEM_IMMUTABLE/, 'a purge without a purge record is refused');
});

test('purging the last live copy deletes the body; a live copy elsewhere keeps it', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  await purgeEdition(db, 'e2', 'wB');
  await run(db, "UPDATE publication_draft_items SET snapshot_json=?,title='[deleted]',creator=NULL WHERE item_id='d1b'", [PURGED]);
  assert.equal(await bodies(db), 3, 'd2b still holds B');
  await run(db, "UPDATE publication_draft_items SET snapshot_json=?,title='[deleted]',creator=NULL WHERE item_id='d2b'", [PURGED]);
  assert.equal(await bodies(db), 2);
  assert.equal(await get(db, 'SELECT 1 x FROM publication_snapshots WHERE snapshot_sha256=?', [sha(BODY.B)]), undefined);
  assert.equal((await get(db, "SELECT snapshot_sha256 h FROM published_corpus_edition_items WHERE edition_item_id='e2b'")).h, sha(BODY.B), 'the logical hash stays');
});

test('editing a draft item swaps its body and drops the old one when unused', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  const C2 = JSON.stringify({ library: { texts: [{ title: 'C2' }] } });
  await run(db, "UPDATE publication_draft_items SET snapshot_json=?,snapshot_sha256=?,title='TC2' WHERE item_id='d2c'", [C2, sha(C2)]);
  assert.equal((await get(db, "SELECT snapshot_json j FROM publication_draft_items WHERE item_id='d2c'")).j, C2);
  assert.equal(await bodies(db), 4, 'C is still in edition e2');
});

test('deleting a draft cascades to its rows and removes bodies nobody else uses', async () => {
  const db = await seeded(); await apply(db, mig(UP));
  const D = JSON.stringify({ only: 'draft' });
  await run(db, `INSERT INTO publication_drafts(draft_id,corpus_id,draft_number,version,state,created_by,updated_by,created_at,updated_at) VALUES('d3','c1',3,1,'ARCHIVED','u1','u1',?,?)`, [T, T]);
  await draftItem(db, 'd3d', 'd3', 1, 'C', { body: D, hash: sha(D) });
  assert.equal(await bodies(db), 4);
  await run(db, "DELETE FROM publication_drafts WHERE draft_id='d3'");
  assert.equal(await bodies(db), 3);
  await run(db, "DELETE FROM publication_draft_items WHERE item_id='d2c'");
  assert.equal(await bodies(db), 3, 'C is still in edition e2');
});

test('children keep their foreign keys and the by-name trigger keeps working', async () => {
  const db = await seeded(); await revision(db, 'rv1', 'e2a'); await apply(db, mig(UP));
  await revision(db, 'rv2', 'e2c');
  await assert.rejects(revision(db, 'rv3', 'nope'), /FOREIGN KEY/);
  await assert.rejects(run(db, `INSERT INTO published_corpus_assets(edition_asset_id,edition_id,edition_item_id,asset_key,storage_path,bytes,sha256,mime,public_stream_allowed,package_download_allowed,created_at)
    VALUES('a1','e2','nope',?,'s',1,?,'audio/mpeg',0,0,?)`, [H('e'), H('f'), T]), /FOREIGN KEY/);
  await run(db, "INSERT INTO probe VALUES('e2a')");
  await assert.rejects(run(db, "INSERT INTO probe VALUES('nope')"), /PROBE_TARGET_INVALID/);
  assert.deepStrictEqual(await all(db, 'PRAGMA foreign_key_check'), []);
});

test('the down migration restores the tables and every row', async () => {
  const db = await seeded(); const before = await dump(db);
  await apply(db, mig(UP)); await apply(db, mig(DOWN));
  // snapshot_json comes back as the last column (see the down file): compare by name.
  const byName = d => JSON.parse(JSON.stringify(d, (k, v) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort()) : v));
  assert.deepStrictEqual(byName(await dump(db)), byName(before));
  assert.equal((await get(db, "SELECT type FROM sqlite_master WHERE name='published_corpus_edition_items'")).type, 'table');
  assert.equal(await get(db, "SELECT 1 x FROM sqlite_master WHERE name='publication_snapshots'"), undefined);
  await assert.rejects(run(db, "UPDATE published_corpus_edition_items SET title='x' WHERE edition_item_id='e2a'"), /PUBLICATION_EDITION_ITEM_IMMUTABLE/);
  assert.deepStrictEqual(await all(db, 'PRAGMA foreign_key_check'), []);
});
