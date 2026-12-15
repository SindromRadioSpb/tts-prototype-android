"use strict";
// Shared fixture of the publication domain tests (moved from publicationDomain.test.js).
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const sqlite3 = require("sqlite3");

const ROOT = path.resolve(__dirname, "..", "..");
const UP = path.join(ROOT, "migrations", "063_publication_domain.sql");
const DOWN = path.join(ROOT, "migrations", "down", "063_publication_domain.sql");
const REPO = path.join(ROOT, "db", "publicationRepo.js");

const sha256 = value => crypto.createHash("sha256").update(value).digest("hex");
const exec = (db, sql) => new Promise((resolve, reject) => db.exec(sql, error => error ? reject(error) : resolve()));
const run = (db, sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function (error) { error ? reject(error) : resolve(this); }));
const get = (db, sql, params = []) => new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row || null)));
const all = (db, sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || [])));
const close = db => new Promise(resolve => db.close(() => resolve()));

function openDatabase(file) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, error => error ? reject(error) : resolve(db));
  });
}

function writeExact(file, bytes) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
  return { bytes: bytes.length, sha256: sha256(bytes) };
}

async function buildFixture({ missingSecondAudio = false, sharedAudio = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lp-publication-domain-"));
  const dataDir = path.join(root, "data");
  fs.mkdirSync(dataDir, { recursive: true });
  const db = await openDatabase(path.join(dataDir, "app.db"));
  await exec(db, "PRAGMA foreign_keys=ON");
  for (const migration of ["020_identity.sql", "056_group_song_corpus_p0.sql", "057_group_corpus_audio_revisions.sql", "058_group_corpus_catalog_metadata.sql"])
    await exec(db, fs.readFileSync(path.join(ROOT, "migrations", migration), "utf8"));
  await exec(db, fs.readFileSync(UP, "utf8"));
  await exec(db, fs.readFileSync(path.join(ROOT, "migrations", "068_mediatheque_material_purge.sql"), "utf8"));
  await exec(db, fs.readFileSync(path.join(ROOT, "migrations", "064_physics_task_resources.sql"), "utf8"));
  await exec(db, fs.readFileSync(path.join(ROOT, "migrations", "104_publication_snapshot_store.sql"), "utf8"));
  await exec(db, fs.readFileSync(path.join(ROOT, "migrations", "105_publication_corrections.sql"), "utf8"));

  const owner = { id: "owner-a", role: "owner" };
  const publisherA = { id: "publisher-a", role: "member" };
  const publisherB = { id: "publisher-b", role: "member" };
  for (const actor of [owner, publisherA, publisherB])
    await run(db, "INSERT INTO users(id,role,display_name) VALUES(?,?,?)", [actor.id, actor.role, actor.id]);
  await run(db, "INSERT INTO reading_groups(group_id,owner_user_id,name,status,created_at,updated_at) VALUES('songs-group',?,'Songs','ACTIVE',?,?)", [owner.id, "2026-08-20T00:00:00.000Z", "2026-08-20T00:00:00.000Z"]);
  await run(db, "INSERT INTO reading_group_members(group_id,user_id,role,status,created_at,updated_at) VALUES('songs-group',?,'OWNER','ACTIVE',?,?)", [owner.id, "2026-08-20T00:00:00.000Z", "2026-08-20T00:00:00.000Z"]);
  await run(db, `INSERT INTO group_corpora(corpus_id,group_id,slug,title,visibility,version,status,rights_basis,created_at,updated_at)
                 VALUES('study-songs-pilot','songs-group','study-songs','Учебные песни','GROUP_RESTRICTED',1,'PILOT','EDUCATIONAL_GROUP_RESTRICTED_REVIEW_REQUIRED',?,?)`, ["2026-08-20T00:00:00.000Z", "2026-08-20T00:00:00.000Z"]);

  const works = [];
  for (let index = 1; index <= 2; index += 1) {
    const workId = `song-${index}`;
    const audioKey = sha256(sharedAudio ? "audio-shared" : `audio-${index}`);
    const bundle = {
      group_corpus_schema_version: 1,
      corpus_id: "study-songs-pilot",
      work_id: workId,
      library: {
        schema_version: 3,
        texts: [{ text_key: `text-${index}`, title: `שיר ${index}`, rows: [{ row_id: `r-${index}`, he: `שלום ${index}`, ru: `Привет ${index}`, audio_asset_key: audioKey }], progress: { forbidden: true }, bookmarks: [{ forbidden: true }], source_meta: { group_corpus: { corpus_id: "study-songs-pilot", work_id: workId } } }],
        audio_assets: [{ asset_key: audioKey, mime: "audio/mpeg" }],
      },
      notes_advanced: { notes: [], sentence_morph: [], occurrences: [], review_log: [{ forbidden: true }], srs_cards: [{ forbidden: true }], events: [{ forbidden: true }] },
    };
    const bundleBytes = Buffer.from(JSON.stringify(bundle), "utf8");
    const bundleRel = `group-corpora/study-songs-pilot/v1/works/${workId}.json`;
    const bundleFact = writeExact(path.join(dataDir, bundleRel), bundleBytes);
    const audioBytes = Buffer.from(sharedAudio ? "fixture-mp3-shared" : `fixture-mp3-${index}`);
    const audioRel = `group-corpora/study-songs-pilot/v1/audio/${audioKey}.mp3`;
    const audioFact = missingSecondAudio && index === 2 ? { bytes: audioBytes.length, sha256: sha256(audioBytes) } : writeExact(path.join(dataDir, audioRel), audioBytes);
    await run(db, `INSERT INTO group_corpus_works(corpus_id,work_id,text_key,position_no,title,artist,source_url,rights_status,bundle_path,bundle_sha256,rows_count,audio_count,notes_count,morph_count,source_updated_at,created_at,updated_at,audio_revision,tags_json)
                   VALUES('study-songs-pilot',?,?,?,?,?,NULL,'REVIEW_REQUIRED',?,?,?,?,0,0,?,?,?,1,'[]')`,
      [workId, `text-${index}`, index, `שיר ${index}`, `Artist ${index}`, bundleRel, bundleFact.sha256, 1, 1, "2026-08-20T00:00:00.000Z", "2026-08-20T00:00:00.000Z", "2026-08-20T00:00:00.000Z"]);
    await run(db, `INSERT INTO group_corpus_audio(corpus_id,work_id,asset_key,relative_path,bytes,sha256,mime,created_at,revision)
                   VALUES('study-songs-pilot',?,?,?,?,?,'audio/mpeg',?,1)`, [workId, audioKey, audioRel, audioFact.bytes, audioFact.sha256, "2026-08-20T00:00:00.000Z"]);
    works.push({ workId, audioKey, bundleRel, audioRel });
  }

  delete require.cache[require.resolve(REPO)];
  const { createPublicationRepo } = require(REPO);
  const repo = createPublicationRepo({ db, dataDir, now: () => "2026-08-20T12:00:00.000Z" });
  return { root, dataDir, db, repo, owner, publisherA, publisherB, works };
}

async function sourceFingerprint(db) {
  return {
    corpora: await all(db, "SELECT * FROM group_corpora ORDER BY corpus_id"),
    works: await all(db, "SELECT * FROM group_corpus_works ORDER BY corpus_id,work_id"),
    audio: await all(db, "SELECT * FROM group_corpus_audio ORDER BY corpus_id,work_id,asset_key"),
  };
}

async function prepareDraft(fixture) {
  const { repo, owner } = fixture;
  const created = await repo.createCorpus(owner, { slug: "study-songs", title: "Учебные песни", description: "Песни для изучения иврита" }, { idempotencyKey: "create-study-songs" });
  const copied = await repo.copyGroupCorpusItems(owner, created.corpus_id, {
    sourceCorpusId: "study-songs-pilot",
    workIds: fixture.works.map(work => work.workId),
    expectedVersion: created.draft_version,
  }, { idempotencyKey: "copy-study-songs-snapshot" });
  const rights = await repo.applyRightsPreset(owner, created.corpus_id, {
    itemIds: copied.items.map(item => item.item_id),
    expectedVersion: copied.draft_version,
    preset: {
      public_read_allowed: true,
      public_stream_allowed: true,
      package_download_allowed: true,
      basis: "OWNER_ATTESTATION_2026_08_20",
      asserted_at: "2026-08-20",
    },
  }, { idempotencyKey: "rights-study-songs-snapshot" });
  return { created, copied, rights };
}

module.exports = { ROOT, UP, DOWN, REPO, sha256, exec, run, get, all, close, openDatabase, writeExact, buildFixture, sourceFingerprint, prepareDraft };
