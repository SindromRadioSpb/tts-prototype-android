"use strict";

// MASS-ACCESS I1 — the only writer for the public-corpus publication domain.
// Restricted/My Texts sources are read as snapshots and are never edited or
// deleted here. Published editions and audit events are append-only in schema.

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const AdmZip = require("adm-zip");
const { Worker } = require("worker_threads");
const { getDb } = require("./sqlite");
const { withTxnLock } = require("./txnLock");
const { DATA_DIR } = require("../storage");
const IngredientCore = require("../public/js/learning-compass-ingredients.js");
const CatalogDiscovery = require("../public/js/catalog-discovery-core.js");
const PlaybackSource = require('../public/js/playback-source.js');
const Mediatheque = require('../public/js/mediatheque-core.js');
const Placement = require('../public/js/mediatheque-placement.js');
const { createMediathequeCatalogReader } = require('./mediathequeCatalogReader');
const MaterialArchive = require('../publication/materialArchive');
const RowWordTiming = require('../public/js/row-word-timing.js');
const RowCorrections = require('../publication/rowCorrections');
const Continuity = require('../publication/continuity');
const Structural = require('../publication/structuralContinuity');

const PERMISSIONS = Object.freeze([
  ["PUBLIC_READ", "public_read_allowed"],
  ["PUBLIC_STREAM", "public_stream_allowed"],
  ["PACKAGE_DOWNLOAD", "package_download_allowed"],
]);
const FORBIDDEN_KEYS = new Set([
  "progress", "bookmarks", "reading_lists", "reading_list", "review_log", "word_status",
  "srs_cards", "srs_review_events", "srs_attempts", "srs_card_exports", "study_day",
  "anki_word_exports", "translation_overrides", "events", "provider_keys", "api_keys",
  "mentor_memory", "mentor_history", "telegram_identity", "telegram_preferences",
  "absolute_path", "browser_profile_id", "session", "sessions", "consent_records",
  "opfspath", "opfs_path", "sessiononly", "learning_material_task", "apikey", "geminiapikey", "access_token", "pairing_token",
  "publicstreamurl",
]);

function fail(code, status) {
  const error = new Error(code);
  error.code = code;
  if (status) error.status = status;
  throw error;
}
// dot publishes only into this category (spec 2026-11-27 §5.5).
const DAILY_VIDEO = Object.freeze({ id: 'm_daily_video', title: 'Видео дня' });
function sha256(value) { return crypto.createHash("sha256").update(value).digest("hex"); }
function assetFileName(asset) { return asset.asset_key + ({'video/mp4':'.mp4','video/webm':'.webm','video/quicktime':'.mov','audio/mp4':'.m4a'}[asset.mime] || '.mp3'); }
const MANAGED_SLUG = /^media-[a-f0-9]{20}$/;
// Volumes of dot corpora (spec 2026-12-02-dot-corpora-design.md): dot corrects them like lessons; other material
// commands (delete, edit) stay with the Mediatheque's own corpora — dot corpora are managed by mediaqueue/dotCorpora.js.
const DOT_VOLUME_SLUG = /^dot-[a-f0-9]{12}-v\d{1,4}$/;
const PURGED_SNAPSHOT = '{"purged":true}';
const publicWorkIdOf = item => "work-" + sha256(`${item.source_domain}:${item.source_corpus_id || "local"}:${item.source_work_id}`).slice(0, 24);
function id(prefix) { return prefix + crypto.randomBytes(12).toString("hex"); }
function canonicalize(value) {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const key of Object.keys(value).sort()) out[key] = canonicalize(value[key]);
  return out;
}
function canonicalJson(value) { return JSON.stringify(canonicalize(value)); }
// Publication packages (owner 2026-12-15): only the current edition's package stays on disk, any other is rebuilt from the
// database and the edition's audio when asked for. Its bytes therefore depend on its content only — fixed entry order and
// time — so a rebuild gives back exactly the bytes whose hash the immutable edition row recorded.
const PACKAGE_ENTRY_TIME = new Date(Date.UTC(2000, 0, 1));
function missingAudioJson(packageComplete, assetMissing, items) {
  return canonicalJson({
    schema_version: "published_corpus_missing_audio.1.0.0",
    package_complete: packageComplete,
    asset_missing: assetMissing,
    items: items.filter(item => item.asset_missing > 0).map(item => ({ public_work_id: item.public_work_id, missing: item.asset_missing })),
  });
}
// works: [{ public_work_id, snapshot_json }] in manifest order; audio: [{ file_name, bytes }] in first-use order.
function buildPackageZip({ manifestJson, works, audio, missingJson }) {
  const archive = new AdmZip();
  archive.addFile("manifest.json", Buffer.from(manifestJson, "utf8"));
  for (const work of works) archive.addFile(`works/${work.public_work_id}.json`, Buffer.from(work.snapshot_json, "utf8"));
  for (const file of audio) archive.addFile("audio/" + file.file_name, file.bytes);
  archive.addFile("metadata/missing_audio.json", Buffer.from(missingJson, "utf8"));
  for (const entry of archive.getEntries()) entry.header.time = PACKAGE_ENTRY_TIME;
  return archive.toBuffer();
}
function cleanId(value, code = "CORPUS_NOT_FOUND", max = 160) {
  const text = String(value || "").trim();
  if (!text || text.length > max || !/^[A-Za-z0-9_.:-]+$/.test(text)) fail(code);
  return text;
}
function cleanSlug(value) {
  const text = String(value || "").trim().toLowerCase();
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(text) || text.length > 80) fail("PUBLICATION_INPUT_INVALID", 400);
  return text;
}
function cleanText(value, maxBytes, required = false) {
  const text = String(value == null ? "" : value).trim();
  if ((required && !text) || Buffer.byteLength(text, "utf8") > maxBytes) fail("PUBLICATION_INPUT_INVALID", 400);
  return text;
}
function sanitizeSnapshot(value, depth = 0) {
  if (depth > 80) fail("SOURCE_SNAPSHOT_INVALID", 400);
  if (Array.isArray(value)) return value.map(item => sanitizeSnapshot(item, depth + 1));
  if (!value || typeof value !== "object") return value;
  const out = {};
  for (const [key, child] of Object.entries(value)) {
    const normalized = String(key).toLowerCase();
    if (FORBIDDEN_KEYS.has(normalized) || normalized === "group_corpus" || normalized === "group_corpus_schema_version" || normalized.startsWith("srs_") || normalized.includes("private_key")) continue;
    if (normalized === 'playback_source') {
      try { out[key] = PlaybackSource.validate(child); } catch (_) { fail('SOURCE_SNAPSHOT_INVALID',400); }
      continue;
    }
    if (["source_meta_json", "table_model_meta_json"].includes(normalized) && typeof child === "string") {
      let parsed; try { parsed = JSON.parse(child); } catch (_) { out[key] = '{}'; continue; }
      out[key] = canonicalJson(sanitizeSnapshot(parsed, depth + 1));
      continue;
    }
    out[key] = sanitizeSnapshot(child, depth + 1);
  }
  return out;
}
function sanitizeGroupSnapshot(value) {
  const snapshot = sanitizeSnapshot(value);
  if (snapshot && typeof snapshot === "object" && !Array.isArray(snapshot)) {
    delete snapshot.corpus_id;
    delete snapshot.work_id;
  }
  return snapshot;
}
function parseJson(text, code = "SOURCE_SNAPSHOT_INVALID") {
  try { return JSON.parse(String(text)); } catch (_) { fail(code, 400); }
}
function dbGet(db, sql, params = []) { return new Promise((resolve, reject) => db.get(sql, params, (error, row) => error ? reject(error) : resolve(row || null))); }
function dbAll(db, sql, params = []) { return new Promise((resolve, reject) => db.all(sql, params, (error, rows) => error ? reject(error) : resolve(rows || []))); }
function dbRun(db, sql, params = []) { return new Promise((resolve, reject) => db.run(sql, params, function (error) { error ? reject(error) : resolve(this); })); }
function dbExec(db, sql) { return new Promise((resolve, reject) => db.exec(sql, error => error ? reject(error) : resolve())); }

function createPublicationRepo(options = {}) {
  const database = options.db || getDb();
  const dataDir = path.resolve(options.dataDir || DATA_DIR);
  const learningIndexJobs = new Map();
  const searchIndex = options.searchIndex;
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();
  if (!database) fail("DB_NOT_AVAILABLE", 503);
  let writeQueue = Promise.resolve();

  const serialize = task => {
    const result = writeQueue.then(task, task);
    writeQueue = result.catch(() => {});
    return result;
  };
  // The process-wide line: news, corrections and the learner log write on the same connection (O-212).
  const transaction = task => withTxnLock(async () => {
    await dbExec(database, "BEGIN IMMEDIATE");
    try {
      const result = await task();
      await dbExec(database, "COMMIT");
      return result;
    } catch (error) {
      try { await dbExec(database, "ROLLBACK"); } catch (_) {}
      throw error;
    }
  });
  const actorId = actor => cleanId(actor && actor.id, "PUBLISHER_FORBIDDEN");
  const requestHash = value => sha256(Buffer.from(canonicalJson(value), "utf8"));
  const idemKey = value => {
    const text = String(value || "").trim();
    if (!text || text.length > 200) fail("IDEMPOTENCY_KEY_REQUIRED", 400);
    return text;
  };
  const existingIdempotency = async (actor, operation, key, hash) => {
    const row = await dbGet(database, `SELECT request_sha256,result_json FROM publication_idempotency
                                       WHERE actor_user_id=? AND operation=? AND idempotency_key=?`, [actorId(actor), operation, key]);
    if (!row) return null;
    if (row.request_sha256 !== hash) fail("IDEMPOTENCY_CONFLICT", 409);
    return parseJson(row.result_json, "IDEMPOTENCY_RECEIPT_INVALID");
  };
  const saveIdempotency = (actor, operation, key, hash, result) => dbRun(database,
    `INSERT INTO publication_idempotency(actor_user_id,operation,idempotency_key,request_sha256,result_json,created_at)
     VALUES(?,?,?,?,?,?)`, [actorId(actor), operation, key, hash, canonicalJson(result), now()]);
  const withIdempotency = (actor, operation, opts, request, action, beforeCommit) => serialize(async () => {
    const key = idemKey(opts && opts.idempotencyKey);
    const hash = requestHash(request);
    return transaction(async () => {
      const prior = await existingIdempotency(actor, operation, key, hash);
      const result = prior || await action(key);
      if (!prior) await saveIdempotency(actor, operation, key, hash, result);
      if (beforeCommit) await beforeCommit(database);
      return result;
    });
  });
  const appendEvent = (actor, corpusId, eventType, { editionId = null, idempotencyKey = null, reasonCode = null, detail = {} } = {}) => dbRun(database,
    `INSERT INTO publication_events(event_id,corpus_id,edition_id,actor_user_id,event_type,idempotency_key,reason_code,detail_json,occurred_at)
     VALUES(?,?,?,?,?,?,?,?,?)`, [id("pe_"), corpusId, editionId, actorId(actor), eventType, idempotencyKey, reasonCode, canonicalJson(detail), now()]);

  async function assertPublisher(actor) {
    const uid = actorId(actor);
    if (String(actor && actor.role).toLowerCase() === "owner") return uid;
    const row = await dbGet(database, "SELECT 1 ok FROM publication_publishers WHERE user_id=? AND role='PUBLISHER' AND status='ACTIVE'", [uid]);
    if (!row) fail("PUBLISHER_FORBIDDEN", 403);
    return uid;
  }
  async function corpusForActor(actor, corpusId) {
    const uid = await assertPublisher(actor);
    const cid = cleanId(corpusId);
    const isOwner = String(actor && actor.role).toLowerCase() === "owner";
    const row = isOwner
      ? await dbGet(database, "SELECT * FROM published_corpora WHERE corpus_id=?", [cid])
      : await dbGet(database, `SELECT c.* FROM published_corpora c
          JOIN publication_corpus_publishers p ON p.corpus_id=c.corpus_id
         WHERE c.corpus_id=? AND p.user_id=? AND p.status='ACTIVE'`, [cid, uid]);
    if (!row) fail("CORPUS_NOT_FOUND", 404);
    return row;
  }
  async function activeDraft(actor, corpusId, expectedVersion) {
    const corpus = await corpusForActor(actor, corpusId);
    const draft = await dbGet(database, "SELECT * FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [corpus.corpus_id]);
    if (!draft) fail("DRAFT_NOT_FOUND", 404);
    if (expectedVersion != null && Number(expectedVersion) !== Number(draft.version)) fail("DRAFT_VERSION_CONFLICT", 409);
    return { corpus, draft };
  }
  function sourcePath(relative) {
    const rel = String(relative || "").replace(/\\/g, "/");
    if (!rel || rel.startsWith("/") || rel.includes("../") || rel.includes("\0")) fail("SOURCE_SNAPSHOT_INVALID", 400);
    const roots = [path.resolve(dataDir, "group-corpora"), path.resolve(dataDir, "audio-cache"), path.resolve(dataDir, "publication-imports")];
    const absolute = path.resolve(dataDir, rel);
    if (!roots.some(root => absolute === root || absolute.startsWith(root + path.sep))) fail("SOURCE_SNAPSHOT_INVALID", 400);
    return absolute;
  }
  function publicationPath(relative) {
    const rel = String(relative || "").replace(/\\/g, "/");
    if (!rel || rel.startsWith("/") || rel.includes("../") || rel.includes("\0")) fail("PUBLICATION_ASSET_INVALID", 500);
    const root = path.resolve(dataDir, "published-corpora");
    const absolute = path.resolve(dataDir, rel);
    if (absolute !== root && !absolute.startsWith(root + path.sep)) fail("PUBLICATION_ASSET_INVALID", 500);
    return absolute;
  }
  async function fileHash(file) {
    const hash = crypto.createHash("sha256");
    await new Promise((resolve, reject) => {
      const stream = fs.createReadStream(file);
      stream.on("data", chunk => hash.update(chunk));
      stream.once("error", reject);
      stream.once("end", resolve);
    });
    return hash.digest("hex");
  }
  async function sourceAudio(item) {
    if (item.source_domain === "GROUP_CORPUS") return dbAll(database, `SELECT asset_key,relative_path,bytes,sha256,mime FROM group_corpus_audio
                             WHERE corpus_id=? AND work_id=? ORDER BY asset_key`, [item.source_corpus_id, item.source_work_id]);
    if (item.source_domain !== "MY_TEXTS") return [];
    const snapshot = parseJson(item.snapshot_json);
    const referenced = new Set();
    (function collect(value) {
      if (!value || typeof value !== "object") return;
      if (typeof value.audio_asset_key === "string" && /^[0-9a-f]{64}$/i.test(value.audio_asset_key)) referenced.add(value.audio_asset_key.toLowerCase());
      if (Array.isArray(value)) value.forEach(collect);
      else Object.values(value).forEach(collect);
    })(snapshot);
    const assets = [];
    const media = snapshot?.library?.texts?.[0]?.source_meta?.publication_media;
    if (media && /^[a-f0-9]{64}$/.test(media.sha256) && ['video/mp4','video/webm','video/quicktime','audio/mpeg','audio/mp4'].includes(media.mime)) {
      const relativePath = path.posix.join('publication-imports','media',media.sha256);
      assets.push({asset_key:media.sha256,relative_path:relativePath,bytes:media.bytes,sha256:media.sha256,mime:media.mime});
    }
    for (const key of [...referenced].sort()) {
      const relativePath = path.posix.join("audio-cache", key + ".mp3");
      const absolute = sourcePath(relativePath);
      try {
        const stat = await fs.promises.stat(absolute);
        if (!stat.isFile()) continue;
        assets.push({ asset_key: key, relative_path: relativePath, bytes: stat.size, sha256: await fileHash(absolute), mime: "audio/mpeg" });
      } catch (_) {}
    }
    return assets;
  }
  async function latestRights(itemId) {
    const rows = await dbAll(database, `SELECT permission,allowed,basis,asserted_at,created_at,fact_id
      FROM publication_rights_facts WHERE item_id=? ORDER BY rowid`, [itemId]);
    const out = {};
    for (const row of rows) out[row.permission] = row;
    return out;
  }
  async function inspectAsset(asset) {
    const absolute = sourcePath(asset.relative_path);
    try {
      const stat = await fs.promises.stat(absolute);
      if (!stat.isFile() || stat.size !== Number(asset.bytes)) return { present: false, absolute };
      if ((await fileHash(absolute)) !== String(asset.sha256).toLowerCase()) return { present: false, absolute };
      return { present: true, absolute, bytes: stat.size };
    } catch (_) { return { present: false, absolute }; }
  }
  async function computeDraft(actor, corpusId, expectedVersion) {
    const { corpus, draft } = await activeDraft(actor, corpusId, expectedVersion);
    const items = await dbAll(database, "SELECT * FROM publication_draft_items WHERE draft_id=? ORDER BY position_no,item_id", [draft.draft_id]);
    const blockers = [];
    const checked = [];
    let assetMissing = 0;
    let includedAssets = 0;
    for (const item of items) {
      const snapshotSha = sha256(Buffer.from(item.snapshot_json, "utf8"));
      if (snapshotSha !== item.snapshot_sha256) blockers.push({ item_id: item.item_id, code: "EDITION_HASH_MISMATCH" });
      const rights = await latestRights(item.item_id);
      const read = rights.PUBLIC_READ;
      const stream = rights.PUBLIC_STREAM;
      const download = rights.PACKAGE_DOWNLOAD;
      if (!read || read.allowed !== 1) blockers.push({ item_id: item.item_id, code: "PUBLIC_READ_NOT_ALLOWED" });
      if (!stream) blockers.push({ item_id: item.item_id, code: "RIGHTS_REVIEW_REQUIRED", permission: "PUBLIC_STREAM" });
      if (!download) blockers.push({ item_id: item.item_id, code: "RIGHTS_REVIEW_REQUIRED", permission: "PACKAGE_DOWNLOAD" });
      const assets = await sourceAudio(item);
      const available = [];
      let missing = Math.max(0, Number(item.expected_audio_count) - assets.length);
      for (const asset of assets) {
        const fact = await inspectAsset(asset);
        if (fact.present) available.push({ ...asset, absolute_path: fact.absolute });
        else missing += 1;
      }
      if (stream && stream.allowed === 1) includedAssets += available.length;
      assetMissing += missing;
      const packageComplete = !!(download && download.allowed === 1 && missing === 0 && available.length === Number(item.expected_audio_count));
      checked.push({ item, rights, available_assets: available, asset_missing: missing, package_complete: packageComplete });
    }
    return {
      corpus, draft, items: checked, blockers,
      ready: items.length > 0 && blockers.length === 0,
      item_count: items.length,
      included_assets: includedAssets,
      asset_missing: assetMissing,
      package_complete: items.length > 0 && checked.every(item => item.package_complete),
    };
  }

  async function grantPublisher(actor, userId, opts) {
    if (String(actor && actor.role).toLowerCase() !== "owner") fail("PUBLISHER_FORBIDDEN", 403);
    const target = cleanId(userId, "PUBLICATION_INPUT_INVALID");
    return withIdempotency(actor, "GRANT_PUBLISHER", opts, { target }, async () => {
      if (!await dbGet(database, "SELECT id FROM users WHERE id=?", [target])) fail("PUBLICATION_INPUT_INVALID", 400);
      const at = now();
      await dbRun(database, `INSERT INTO publication_publishers(user_id,role,status,granted_by,created_at,updated_at)
        VALUES(?,'PUBLISHER','ACTIVE',?,?,?)
        ON CONFLICT(user_id) DO UPDATE SET role='PUBLISHER',status='ACTIVE',granted_by=excluded.granted_by,updated_at=excluded.updated_at`, [target, actorId(actor), at, at]);
      return { user_id: target, role: "PUBLISHER", status: "ACTIVE" };
    });
  }

  async function createCorpus(actor, input, opts) {
    await assertPublisher(actor);
    const request = { slug: cleanSlug(input && input.slug), title: cleanText(input && input.title, 500, true), description: cleanText(input && input.description, 4000) };
    return withIdempotency(actor, "CREATE_CORPUS", opts, request, async key => {
      const corpusId = id("pc_");
      const draftId = id("pd_");
      const at = now();
      await dbRun(database, `INSERT INTO published_corpora(corpus_id,slug,title,description,status,current_edition_id,created_by,updated_by,created_at,updated_at)
        VALUES(?,?,?,?, 'DRAFT_ACTIVE',NULL,?,?,?,?)`, [corpusId, request.slug, request.title, request.description, actorId(actor), actorId(actor), at, at]);
      await dbRun(database, `INSERT INTO publication_corpus_publishers(corpus_id,user_id,role,status,created_at,updated_at)
        VALUES(?,?,'OWNER','ACTIVE',?,?)`, [corpusId, actorId(actor), at, at]);
      await dbRun(database, `INSERT INTO publication_drafts(draft_id,corpus_id,draft_number,version,state,created_by,updated_by,created_at,updated_at)
        VALUES(?,?,1,1,'ACTIVE',?,?,?,?)`, [draftId, corpusId, actorId(actor), actorId(actor), at, at]);
      await appendEvent(actor, corpusId, "DRAFT_CREATED", { idempotencyKey: key, detail: { draft_number: 1 } });
      return { corpus_id: corpusId, draft_id: draftId, draft_version: 1, slug: request.slug };
    });
  }

  async function copyGroupCorpusItems(actor, corpusId, input, opts) {
    await corpusForActor(actor, corpusId);
    const sourceCorpusId = cleanId(input && input.sourceCorpusId, "SOURCE_SNAPSHOT_INVALID");
    const workIds = Array.isArray(input && input.workIds) ? [...new Set(input.workIds.map(value => cleanId(value, "SOURCE_SNAPSHOT_INVALID")))] : [];
    if (!workIds.length || workIds.length > 1000) fail("SOURCE_SNAPSHOT_INVALID", 400);
    const expectedVersion = Number(input && input.expectedVersion);
    const sourceOwner = await dbGet(database, `SELECT 1 ok FROM group_corpora c
      JOIN reading_group_members m ON m.group_id=c.group_id
     WHERE c.corpus_id=? AND m.user_id=? AND m.role='OWNER' AND m.status='ACTIVE'`, [sourceCorpusId, actorId(actor)]);
    if (!sourceOwner) fail("SOURCE_SNAPSHOT_INVALID", 404);
    const prepared = [];
    for (const workId of workIds) {
      const row = await dbGet(database, `SELECT w.* FROM group_corpus_works w WHERE w.corpus_id=? AND w.work_id=? AND w.rights_status!='REMOVED'`, [sourceCorpusId, workId]);
      if (!row) fail("SOURCE_SNAPSHOT_INVALID", 404);
      const absolute = sourcePath(row.bundle_path);
      const raw = await fs.promises.readFile(absolute).catch(() => fail("SOURCE_SNAPSHOT_INVALID", 400));
      if (sha256(raw) !== row.bundle_sha256) fail("SOURCE_CHANGED", 409);
      const snapshot = sanitizeGroupSnapshot(parseJson(raw.toString("utf8")));
      const snapshotJson = canonicalJson(snapshot);
      if (Buffer.byteLength(snapshotJson, "utf8") > 12 * 1024 * 1024) fail("SOURCE_SNAPSHOT_INVALID", 413);
      prepared.push({ row, snapshotJson, snapshotSha256: sha256(Buffer.from(snapshotJson, "utf8")) });
    }
    const request = { corpusId, sourceCorpusId, workIds, expectedVersion, sourceHashes: prepared.map(item => item.row.bundle_sha256) };
    return withIdempotency(actor, "COPY_GROUP_ITEMS", opts, request, async key => {
      const { draft } = await activeDraft(actor, corpusId, expectedVersion);
      let position = Number((await dbGet(database, "SELECT COALESCE(MAX(position_no),0) n FROM publication_draft_items WHERE draft_id=?", [draft.draft_id])).n);
      const items = [];
      for (const item of prepared) {
        const current = await dbGet(database, "SELECT bundle_sha256 FROM group_corpus_works WHERE corpus_id=? AND work_id=?", [sourceCorpusId, item.row.work_id]);
        if (!current || current.bundle_sha256 !== item.row.bundle_sha256) fail("SOURCE_CHANGED", 409);
        const itemId = id("pi_");
        position += 1;
        try {
          await dbRun(database, `INSERT INTO publication_draft_items(item_id,draft_id,position_no,source_domain,source_corpus_id,source_work_id,source_revision,source_hash,snapshot_json,snapshot_sha256,title,creator,expected_audio_count,copied_at)
            VALUES(?,?,?,'GROUP_CORPUS',?,?,?,?,?,?,?,?,?,?)`, [itemId, draft.draft_id, position, sourceCorpusId, item.row.work_id, String(item.row.audio_revision || 1), item.row.bundle_sha256, item.snapshotJson, item.snapshotSha256, item.row.title, item.row.artist, Number(item.row.audio_count) || 0, now()]);
        } catch (error) {
          if (String(error && error.message).includes("UNIQUE")) fail("SOURCE_ALREADY_COPIED", 409);
          throw error;
        }
        items.push({ item_id: itemId, source_work_id: item.row.work_id, title: item.row.title, snapshot_sha256: item.snapshotSha256 });
      }
      const nextVersion = Number(draft.version) + 1;
      await dbRun(database, "UPDATE publication_drafts SET version=?,updated_by=?,updated_at=? WHERE draft_id=?", [nextVersion, actorId(actor), now(), draft.draft_id]);
      await appendEvent(actor, corpusId, "ITEMS_COPIED", { idempotencyKey: key, detail: { count: items.length, source_domain: "GROUP_CORPUS" } });
      return { corpus_id: corpusId, draft_id: draft.draft_id, draft_version: nextVersion, items };
    });
  }

  async function copyMyTextItems(actor, corpusId, input, opts) {
    const items = Array.isArray(input && input.items) ? input.items : [];
    if (!items.length || items.length > 100) fail("SOURCE_SNAPSHOT_INVALID", 400);
    const expectedVersion = Number(input && input.expectedVersion);
    const prepared = items.map(item => {
      const sourceWorkId = cleanId(item && item.sourceWorkId, "SOURCE_SNAPSHOT_INVALID");
      const title = cleanText(item && item.title, 500, true);
      const snapshotJson = canonicalJson(sanitizeSnapshot(item && item.snapshot));
      if (Buffer.byteLength(snapshotJson, "utf8") > 12 * 1024 * 1024) fail("SOURCE_SNAPSHOT_INVALID", 413);
      return { sourceWorkId, title, creator: cleanText(item && item.creator, 500), expectedAudioCount: Math.max(0, Math.trunc(Number(item && item.expectedAudioCount) || 0)), snapshotJson, snapshotSha256: sha256(Buffer.from(snapshotJson, "utf8")) };
    });
    const request = { corpusId, expectedVersion, items: prepared.map(item => ({ sourceWorkId: item.sourceWorkId, snapshotSha256: item.snapshotSha256 })) };
    return withIdempotency(actor, "COPY_MY_TEXT_ITEMS", opts, request, async key => {
      const { draft } = await activeDraft(actor, corpusId, expectedVersion);
      let position = Number((await dbGet(database, "SELECT COALESCE(MAX(position_no),0) n FROM publication_draft_items WHERE draft_id=?", [draft.draft_id])).n);
      const copied = [];
      for (const item of prepared) {
        const itemId = id("pi_"); position += 1;
        await dbRun(database, `INSERT INTO publication_draft_items(item_id,draft_id,position_no,source_domain,source_corpus_id,source_work_id,source_revision,source_hash,snapshot_json,snapshot_sha256,title,creator,expected_audio_count,copied_at)
          VALUES(?,?,?,'MY_TEXTS',NULL,?,'local',?,?,?,?,?,?,?)`, [itemId, draft.draft_id, position, item.sourceWorkId, item.snapshotSha256, item.snapshotJson, item.snapshotSha256, item.title, item.creator || null, item.expectedAudioCount, now()]);
        copied.push({ item_id: itemId, source_work_id: item.sourceWorkId, title: item.title, snapshot_sha256: item.snapshotSha256 });
      }
      const nextVersion = Number(draft.version) + 1;
      await dbRun(database, "UPDATE publication_drafts SET version=?,updated_by=?,updated_at=? WHERE draft_id=?", [nextVersion, actorId(actor), now(), draft.draft_id]);
      await appendEvent(actor, corpusId, "ITEMS_COPIED", { idempotencyKey: key, detail: { count: copied.length, source_domain: "MY_TEXTS" } });
      return { corpus_id: corpusId, draft_id: draft.draft_id, draft_version: nextVersion, items: copied };
    });
  }

  async function reorderDraftItems(actor, corpusId, input, opts) {
    const itemIds = Array.isArray(input && input.itemIds)
      ? input.itemIds.map(value => cleanId(value, "PUBLICATION_INPUT_INVALID")) : [];
    if (!itemIds.length || itemIds.length > 1000 || new Set(itemIds).size !== itemIds.length)
      fail("PUBLICATION_INPUT_INVALID", 400);
    const expectedVersion = Number(input && input.expectedVersion);
    const request = { corpusId, itemIds, expectedVersion };
    return withIdempotency(actor, "REORDER_DRAFT_ITEMS", opts, request, async key => {
      const { draft } = await activeDraft(actor, corpusId, expectedVersion);
      const existing = await dbAll(database, "SELECT item_id FROM publication_draft_items WHERE draft_id=? ORDER BY position_no,item_id", [draft.draft_id]);
      if (existing.length !== itemIds.length || existing.some(row => !itemIds.includes(row.item_id)))
        fail("DRAFT_VERSION_CONFLICT", 409);
      for (let index = 0; index < itemIds.length; index += 1) {
        await dbRun(database, "UPDATE publication_draft_items SET position_no=? WHERE draft_id=? AND item_id=?", [index + 1, draft.draft_id, itemIds[index]]);
      }
      const nextVersion = Number(draft.version) + 1;
      await dbRun(database, "UPDATE publication_drafts SET version=?,updated_by=?,updated_at=? WHERE draft_id=?", [nextVersion, actorId(actor), now(), draft.draft_id]);
      await appendEvent(actor, corpusId, "DRAFT_REORDERED", { idempotencyKey: key, detail: { count: itemIds.length } });
      return { corpus_id: corpusId, draft_id: draft.draft_id, draft_version: nextVersion, item_ids: itemIds };
    });
  }

  async function applyRightsPreset(actor, corpusId, input, opts, editorial = false) {
    if (String(actor && actor.role).toLowerCase() !== "owner") fail("PUBLISHER_FORBIDDEN", 403);
    const itemIds = Array.isArray(input && input.itemIds) ? [...new Set(input.itemIds.map(value => cleanId(value, "PUBLICATION_INPUT_INVALID")))] : [];
    const preset = input && input.preset || {};
    const basis = String(preset.basis || "");
    const dateMatch = basis.match(/(\d{4})_(\d{2})_(\d{2})$/);
    const basisDate = dateMatch ? `${dateMatch[1]}-${dateMatch[2]}-${dateMatch[3]}` : "";
    if (!itemIds.length || itemIds.length > 1000 || !/^OWNER_ATTESTATION_(?:[A-Z0-9]+_)*\d{4}_\d{2}_\d{2}$/.test(basis) || preset.asserted_at !== basisDate
        || preset.public_read_allowed !== true || (editorial ? typeof preset.public_stream_allowed !== 'boolean' || typeof preset.package_download_allowed !== 'boolean' : preset.public_stream_allowed !== true || preset.package_download_allowed !== true))
      fail("RIGHTS_PRESET_INVALID", 400);
    const expectedVersion = Number(input && input.expectedVersion);
    const request = { corpusId, itemIds, expectedVersion, preset };
    return withIdempotency(actor, "APPLY_RIGHTS_PRESET", opts, request, async key => {
      const { draft } = await activeDraft(actor, corpusId, expectedVersion);
      const known = await dbAll(database, `SELECT item_id FROM publication_draft_items WHERE draft_id=? AND item_id IN (${itemIds.map(() => "?").join(",")})`, [draft.draft_id, ...itemIds]);
      if (known.length !== itemIds.length) fail("CORPUS_NOT_FOUND", 404);
      for (const itemId of itemIds) {
        for (const [permission, field] of PERMISSIONS) await dbRun(database,
          `INSERT INTO publication_rights_facts(fact_id,item_id,permission,allowed,basis,asserted_at,asserted_by,created_at)
           VALUES(?,?,?,?,?,?,?,?)`, [id("prf_"), itemId, permission, preset[field] ? 1 : 0, preset.basis, preset.asserted_at, actorId(actor), now()]);
      }
      const nextVersion = Number(draft.version) + 1;
      await dbRun(database, "UPDATE publication_drafts SET version=?,updated_by=?,updated_at=? WHERE draft_id=?", [nextVersion, actorId(actor), now(), draft.draft_id]);
      await appendEvent(actor, corpusId, "RIGHTS_PRESET_APPLIED", { idempotencyKey: key, detail: { item_count: itemIds.length, basis: preset.basis } });
      return { corpus_id: corpusId, draft_id: draft.draft_id, draft_version: nextVersion, item_count: itemIds.length, facts_created: itemIds.length * 3 };
    });
  }

  async function validateDraft(actor, corpusId, expectedVersion) {
    const result = await computeDraft(actor, corpusId, expectedVersion);
    return { ready: result.ready, blockers: result.blockers, item_count: result.item_count, included_assets: result.included_assets, asset_missing: result.asset_missing, package_complete: result.package_complete, draft_version: Number(result.draft.version) };
  }

  async function enforceRevisionPublication(draft, opts) {
    const protectedBy = await dbGet(database,`SELECT idempotency_key FROM publication_idempotency
      WHERE operation='STAGE_VIDEO_WORK_REVISION' AND json_extract(result_json,'$.draftId')=?`,
      [draft.draft_id]);
    if (protectedBy && (opts.revisionStageKey !== protectedBy.idempotency_key || typeof opts.revisionCommit !== "function"))
      fail("MATERIAL_REVISION_DRAFT_PROTECTED",409);
    if (!protectedBy && opts.revisionCommit) fail("MATERIAL_REVISION_DRAFT_PROTECTED",409);
  }

  const beforeDeletionCommit = Symbol('beforeDeletionCommit');
  async function publish(actor, corpusId, input, opts = {}) {
    await corpusForActor(actor, corpusId);
    const expectedVersion = Number(input && input.expectedVersion);
    const key = idemKey(opts.idempotencyKey);
    const request = { corpusId, expectedVersion };
    const hash = requestHash(request);
    const early = await existingIdempotency(actor, "PUBLISH", key, hash);
    if (early) return early;
    return serialize(async () => {
      const prior = await existingIdempotency(actor, "PUBLISH", key, hash);
      if (prior) return prior;
      const checked = await computeDraft(actor, corpusId, expectedVersion);
      await enforceRevisionPublication(checked.draft,opts);
      if (!checked.ready) fail(checked.blockers[0] && checked.blockers[0].code || "RIGHTS_REVIEW_REQUIRED", 409);
      const editionNumber = Number((await dbGet(database, "SELECT COALESCE(MAX(edition_number),0)+1 n FROM published_corpus_editions WHERE corpus_id=?", [checked.corpus.corpus_id])).n);
      const editionId = id("ed_");
      const stageRel = path.posix.join("published-corpora", checked.corpus.corpus_id, ".staging", editionId);
      const finalRel = path.posix.join("published-corpora", checked.corpus.corpus_id, "editions", editionId);
      const stageAbs = publicationPath(stageRel);
      const finalAbs = publicationPath(finalRel);
      const manifestItems = [];
      const stagedAssets = [];
      const stagedAssetByKey = new Map();
      await fs.promises.mkdir(stageAbs, { recursive: true });
      try {
        for (const checkedItem of checked.items) {
          const item = checkedItem.item;
          const rights = checkedItem.rights;
          const publicWorkId = publicWorkIdOf(item);
          const editionItemId = id("ei_");
          const streamAllowed = rights.PUBLIC_STREAM.allowed === 1;
          const downloadAllowed = rights.PACKAGE_DOWNLOAD.allowed === 1;
          const assets = [];
          if (streamAllowed || downloadAllowed) {
            for (const asset of checkedItem.available_assets) {
              const fileName = assetFileName(asset);
              let record = stagedAssetByKey.get(asset.asset_key);
              if (!record) {
                const staged = path.join(stageAbs, "audio", fileName);
                await fs.promises.mkdir(path.dirname(staged), { recursive: true });
                await fs.promises.copyFile(asset.absolute_path, staged, fs.constants.COPYFILE_EXCL);
                if ((await fileHash(staged)) !== asset.sha256 || (await fs.promises.stat(staged)).size !== Number(asset.bytes)) fail("EDITION_HASH_MISMATCH", 500);
                const storagePath = path.posix.join(finalRel, "audio", fileName);
                record = { edition_asset_id: id("ea_"), edition_item_id: editionItemId, asset_key: asset.asset_key, storage_path: storagePath, bytes: Number(asset.bytes), sha256: asset.sha256, mime: asset.mime, public_stream_allowed: streamAllowed ? 1 : 0, package_download_allowed: downloadAllowed ? 1 : 0 };
                stagedAssetByKey.set(asset.asset_key, record);
                stagedAssets.push(record);
              } else {
                if (record.sha256 !== asset.sha256 || record.bytes !== Number(asset.bytes) || record.mime !== asset.mime) fail("ASSET_KEY_COLLISION", 500);
                record.public_stream_allowed = record.public_stream_allowed || (streamAllowed ? 1 : 0);
                record.package_download_allowed = record.package_download_allowed || (downloadAllowed ? 1 : 0);
              }
              assets.push({ asset_key: asset.asset_key, bytes: Number(asset.bytes), sha256: asset.sha256, stream: streamAllowed, download: downloadAllowed });
            }
          }
          manifestItems.push({
            edition_item_id: editionItemId, source_item_id: item.item_id, public_work_id: publicWorkId,
            position_no: Number(item.position_no), title: item.title, creator: item.creator || null,
            snapshot_sha256: item.snapshot_sha256, public_read_allowed: true,
            public_stream_allowed: streamAllowed, package_download_allowed: downloadAllowed,
            rights_basis: rights.PUBLIC_READ.basis, rights_asserted_at: rights.PUBLIC_READ.asserted_at,
            expected_audio_count: Number(item.expected_audio_count), included_audio_count: assets.length,
            asset_missing: checkedItem.asset_missing, package_complete: checkedItem.package_complete, assets,
            snapshot_json: item.snapshot_json,
          });
        }
        const publicManifest = {
          schema_version: "published_corpus_edition.1.0.0", edition_id: editionId,
          corpus_id: checked.corpus.corpus_id, slug: checked.corpus.slug,
          edition_number: editionNumber, published_at: now(),
          items: manifestItems.map(item => ({ ...item, snapshot_json: undefined })),
        };
        const manifestJson = canonicalJson(publicManifest);
        const manifestSha256 = sha256(Buffer.from(manifestJson, "utf8"));
        const packageRelativeWithinEdition = "packages/corpus.zip";
        const stagedPackage = path.join(stageAbs, packageRelativeWithinEdition);
        const audio = [];
        for (const asset of stagedAssets) if (asset.package_download_allowed)
          audio.push({ file_name: assetFileName(asset), bytes: await fs.promises.readFile(path.join(stageAbs, "audio", assetFileName(asset))) });
        const zipBytes = buildPackageZip({ manifestJson, works: manifestItems, audio,
          missingJson: missingAudioJson(checked.package_complete, checked.asset_missing, manifestItems) });
        await fs.promises.mkdir(path.dirname(stagedPackage), { recursive: true });
        await fs.promises.writeFile(stagedPackage, zipBytes);
        const packageBytes = (await fs.promises.stat(stagedPackage)).size;
        const packageSha256 = await fileHash(stagedPackage);
        const packagePath = path.posix.join(finalRel, packageRelativeWithinEdition);
        await fs.promises.mkdir(path.dirname(finalAbs), { recursive: true });
        await fs.promises.rename(stageAbs, finalAbs);
        const receipt = await transaction(async () => {
          const locked = await activeDraft(actor, corpusId, expectedVersion);
          if (locked.draft.draft_id !== checked.draft.draft_id) fail("DRAFT_VERSION_CONFLICT", 409);
          await enforceRevisionPublication(locked.draft,opts);
          const idem = await existingIdempotency(actor, "PUBLISH", key, hash);
          if (idem) return idem;
          await dbRun(database, `INSERT INTO published_corpus_editions(edition_id,corpus_id,edition_number,source_draft_id,manifest_json,manifest_sha256,item_count,asset_count,asset_missing,package_complete,package_path,package_bytes,package_sha256,published_by,published_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [editionId, checked.corpus.corpus_id, editionNumber, checked.draft.draft_id, manifestJson, manifestSha256, manifestItems.length, stagedAssets.length, checked.asset_missing, checked.package_complete ? 1 : 0, packagePath, packageBytes, packageSha256, actorId(actor), publicManifest.published_at]);
          for (const item of manifestItems) await dbRun(database, `INSERT INTO published_corpus_edition_items(edition_item_id,edition_id,source_item_id,public_work_id,position_no,title,creator,snapshot_json,snapshot_sha256,public_read_allowed,public_stream_allowed,package_download_allowed,rights_basis,rights_asserted_at,expected_audio_count,included_audio_count,asset_missing,package_complete)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [item.edition_item_id, editionId, item.source_item_id, item.public_work_id, item.position_no, item.title, item.creator, item.snapshot_json, item.snapshot_sha256, 1, item.public_stream_allowed ? 1 : 0, item.package_download_allowed ? 1 : 0, item.rights_basis, item.rights_asserted_at, item.expected_audio_count, item.included_audio_count, item.asset_missing, item.package_complete ? 1 : 0]);
          for (const asset of stagedAssets) await dbRun(database, `INSERT INTO published_corpus_assets(edition_asset_id,edition_id,edition_item_id,asset_key,storage_path,bytes,sha256,mime,public_stream_allowed,package_download_allowed,created_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?)`, [asset.edition_asset_id, editionId, asset.edition_item_id, asset.asset_key, asset.storage_path, asset.bytes, asset.sha256, asset.mime, asset.public_stream_allowed, asset.package_download_allowed, now()]);
          const readBackEdition = await dbGet(database, "SELECT manifest_json,manifest_sha256,item_count,asset_count,package_bytes,package_sha256 FROM published_corpus_editions WHERE edition_id=?", [editionId]);
          const readBackItems = Number((await dbGet(database, "SELECT COUNT(*) n FROM published_corpus_edition_items WHERE edition_id=?", [editionId])).n);
          const readBackAssets = Number((await dbGet(database, "SELECT COUNT(*) n FROM published_corpus_assets WHERE edition_id=?", [editionId])).n);
          if (!readBackEdition || sha256(Buffer.from(readBackEdition.manifest_json, "utf8")) !== manifestSha256 || readBackEdition.manifest_sha256 !== manifestSha256 || readBackItems !== manifestItems.length || readBackAssets !== stagedAssets.length || Number(readBackEdition.package_bytes) !== packageBytes || readBackEdition.package_sha256 !== packageSha256) fail("EDITION_HASH_MISMATCH", 500);
          if (opts.faultAt === "BEFORE_POINTER") fail("FAULT_BEFORE_POINTER", 500);
          await dbRun(database, "UPDATE published_corpora SET current_edition_id=?,status='PUBLISHED',updated_by=?,updated_at=? WHERE corpus_id=?", [editionId, actorId(actor), now(), checked.corpus.corpus_id]);
          if (opts.faultAt === "AFTER_POINTER") fail("FAULT_AFTER_POINTER", 500);
          await dbRun(database, "UPDATE publication_drafts SET state='PUBLISHED',updated_by=?,updated_at=? WHERE draft_id=?", [actorId(actor), now(), checked.draft.draft_id]);
          await appendEvent(actor, checked.corpus.corpus_id, "PUBLISHED", { editionId, idempotencyKey: key, detail: { edition_number: editionNumber, item_count: manifestItems.length, asset_count: stagedAssets.length, asset_missing: checked.asset_missing } });
          const out = { corpus_id: checked.corpus.corpus_id, slug: checked.corpus.slug, edition_id: editionId, edition_number: editionNumber, manifest_sha256: manifestSha256, item_count: manifestItems.length, asset_count: stagedAssets.length, asset_missing: checked.asset_missing, package_complete: checked.package_complete, package_bytes: packageBytes, package_sha256: packageSha256, canonical_committed: true, cache_warm: "NOT_ATTEMPTED" };
          if (opts.revisionCommit) await opts.revisionCommit(database, out, locked.corpus);
          if (opts[beforeDeletionCommit]) await opts[beforeDeletionCommit]();
          await saveIdempotency(actor, "PUBLISH", key, hash, out);
          return out;
        });
        await prunePackages({ apply: true, corpusId: checked.corpus.corpus_id }).catch(() => {});
        return receipt;
      } catch (error) {
        try {
          if (fs.existsSync(stageAbs)) await fs.promises.rm(stageAbs, { recursive: true, force: true });
          if (fs.existsSync(finalAbs) && !await dbGet(database, "SELECT 1 ok FROM published_corpus_editions WHERE edition_id=?", [editionId])) await fs.promises.rm(finalAbs, { recursive: true, force: true });
        } catch (_) {}
        throw error;
      }
    });
  }

  async function getPublisherCorpus(actor, corpusId) {
    const corpus = await corpusForActor(actor, corpusId);
    const draft = await dbGet(database, "SELECT * FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [corpus.corpus_id]);
    // Editor lists need identity, ordering and rights, not every material's full
    // learning snapshot. Keep bodies in canonical storage for validation/publish.
    const items = draft ? await dbAll(database, `SELECT item_id,draft_id,position_no,source_domain,source_corpus_id,source_work_id,
      source_revision,source_hash,snapshot_sha256,title,creator,expected_audio_count,copied_at
      FROM publication_draft_items WHERE draft_id=? ORDER BY position_no`, [draft.draft_id]) : [];
    const enriched = [];
    for (const item of items) enriched.push({ ...item, rights: await latestRights(item.item_id) });
    const editions = await dbAll(database, `SELECT edition_id,edition_number,manifest_sha256,item_count,asset_count,asset_missing,package_complete,package_bytes,package_sha256,published_by,published_at
      FROM published_corpus_editions WHERE corpus_id=? ORDER BY edition_number DESC`, [corpus.corpus_id]);
    const events = await dbAll(database, `SELECT event_id,edition_id,actor_user_id,event_type,reason_code,detail_json,occurred_at
      FROM publication_events WHERE corpus_id=? ORDER BY occurred_at DESC,event_id DESC LIMIT 200`, [corpus.corpus_id]);
    return { ...corpus, draft: draft || null, items: enriched, editions, events: events.map(event => ({ ...event, detail: parseJson(event.detail_json, "PUBLICATION_EVENT_INVALID"), detail_json: undefined })) };
  }
  async function listPublisherCorpora(actor) {
    await assertPublisher(actor);
    if (String(actor && actor.role).toLowerCase() === "owner") return dbAll(database, "SELECT * FROM published_corpora ORDER BY updated_at DESC,corpus_id");
    return dbAll(database, `SELECT c.* FROM published_corpora c JOIN publication_corpus_publishers p ON p.corpus_id=c.corpus_id
      WHERE p.user_id=? AND p.status='ACTIVE' ORDER BY c.updated_at DESC,c.corpus_id`, [actorId(actor)]);
  }
  async function listPublicCorpora() {
    return dbAll(database, `SELECT c.corpus_id,c.slug,c.title,c.description,c.current_edition_id,e.edition_number,e.manifest_sha256,e.item_count,e.asset_count,e.asset_missing,e.package_complete,e.published_at
      FROM published_corpora c JOIN published_corpus_editions e ON e.edition_id=c.current_edition_id
     WHERE c.status='PUBLISHED' ORDER BY c.title,c.corpus_id`);
  }
  // Only the small fields derived from immutable snapshot bytes are reusable.
  // Corpus publication status, membership and item permissions are read from SQLite on every call.
  const catalogFacets = new Map();
  async function readCatalogFacets(editionId) {
    if (searchIndex) {
      const ids=await dbAll(database,'SELECT edition_item_id,snapshot_sha256 FROM published_corpus_edition_items WHERE edition_id=? AND public_read_allowed=1',[editionId]);
      const results=new Map();
      for(let i=0;i<ids.length;i+=64) {
        const facets=await searchIndex.metadata(ids.slice(i,i+64));
        for(const row of facets) results.set(row.snapshot_sha256,row.facets);
      }
      return results;
    }
    const rows = await dbAll(database, `SELECT snapshot_sha256,
      SUBSTR(COALESCE(json_extract(snapshot_json,'$.library.texts[0].level'),''),1,64) AS level,
      SUBSTR(COALESCE(json_extract(snapshot_json,'$.library.texts[0].topic'),''),1,256) AS topic,
      COALESCE(json_extract(snapshot_json,'$.library.texts[0].tags'),json_extract(snapshot_json,'$.library.texts[0].tags_json'),'[]') AS catalog_tags_json,
      COALESCE(json_array_length(snapshot_json,'$.library.texts[0].rows'),0) AS rows_count,
      (SELECT GROUP_CONCAT(DISTINCT SUBSTR(json_extract(row.value,'$.translation_provider'),1,64))
        FROM json_each(snapshot_json,'$.library.texts[0].rows') row) AS translation_providers
      FROM published_corpus_edition_items WHERE edition_id=? AND public_read_allowed=1 ORDER BY position_no`, [editionId]);
    return new Map(rows.map(row => {
      let tags = [];
      try { tags = JSON.parse(row.catalog_tags_json); } catch (_) {}
      return [row.snapshot_sha256, {
        level: row.level, topic: row.topic, rows_count: row.rows_count,
        tags: Array.isArray(tags) ? [...new Set(tags.map(value => String(value).trim().slice(0,64)).filter(Boolean))].slice(0,64) : [],
        translation_providers: CatalogDiscovery.translationProvenance(row).providers.slice(0,16),
      }];
    }));
  }

  function catalogFacetsFor(editionId, items) {
    if (items.length > 256) return readCatalogFacets(editionId);
    const signature = items.map(item => item.snapshot_sha256).join(',');
    const cached = catalogFacets.get(editionId);
    if (cached && cached.signature === signature) return cached.loading;
    if (!cached && catalogFacets.size >= 12) catalogFacets.delete(catalogFacets.keys().next().value);
    const loading = readCatalogFacets(editionId);
    const entry = {signature, loading};
    catalogFacets.set(editionId, entry);
    loading.catch(() => {
      if (catalogFacets.get(editionId) === entry) catalogFacets.delete(editionId);
    });
    return loading;
  }
  async function getPublicCorpus(slug, { metadataOnly = false } = {}) {
    const clean = cleanSlug(slug);
    const corpus = await dbGet(database, `SELECT c.corpus_id,c.slug,c.title,c.description,c.status,c.current_edition_id,
      e.edition_id,e.edition_number,e.manifest_sha256,e.item_count,e.asset_count,e.asset_missing,e.package_complete,e.published_at
      FROM published_corpora c JOIN published_corpus_editions e ON e.edition_id=c.current_edition_id
     WHERE c.slug=? AND c.status='PUBLISHED'`, [clean]);
    if (!corpus) fail("CORPUS_NOT_FOUND", 404);
    const itemRows = await dbAll(database, `SELECT public_work_id,position_no,title,creator,snapshot_sha256,public_read_allowed,public_stream_allowed,package_download_allowed,rights_basis,rights_asserted_at,expected_audio_count,included_audio_count,asset_missing,package_complete
      FROM published_corpus_edition_items WHERE edition_id=? AND public_read_allowed=1 ORDER BY position_no`, [corpus.edition_id]);
    const facets = metadataOnly ? null : await catalogFacetsFor(corpus.edition_id, itemRows);
    if (!metadataOnly && searchIndex) {
      const live = await dbAll(database, `SELECT i.public_work_id,i.snapshot_sha256,
        i.public_stream_allowed,i.package_download_allowed FROM published_corpora c
        JOIN published_corpus_edition_items i ON c.current_edition_id=i.edition_id
        WHERE c.status='PUBLISHED' AND c.slug=? AND c.current_edition_id=? AND i.public_read_allowed=1
        ORDER BY i.position_no`, [clean,corpus.edition_id]);
      if (live.length!==itemRows.length ||
          live.some((row,index)=>Object.keys(row).some(key=>row[key]!==itemRows[index][key]))) {
        fail("CORPUS_NOT_FOUND", 404);
      }
    }
    const items = metadataOnly ? itemRows : itemRows.flatMap(item => {
      const fields = facets.get(item.snapshot_sha256);
      if (!fields) return []; // The item may have been purged between the two reads.
      return [{ ...item, ...fields, tags: fields.tags.slice(), translation_providers: fields.translation_providers.slice() }];
    });
    return { corpus: { corpus_id: corpus.corpus_id, slug: corpus.slug, title: corpus.title, description: corpus.description }, edition: { edition_id: corpus.edition_id, edition_number: Number(corpus.edition_number), manifest_sha256: corpus.manifest_sha256, item_count: Number(corpus.item_count), asset_count: Number(corpus.asset_count), asset_missing: Number(corpus.asset_missing), package_complete: !!corpus.package_complete, published_at: corpus.published_at }, items };
  }
  function publicLearningIndexSignature(published, items) {
    return sha256(Buffer.from(JSON.stringify({
      schema_version: "public_learning_index.1.0.0",
      corpus_id: String(published.corpus.corpus_id), slug: String(published.corpus.slug),
      edition_id: String(published.edition.edition_id), manifest_sha256: String(published.edition.manifest_sha256),
      resolver_version: IngredientCore.RESOLVER_VERSION,
      items: items.map(item => [String(item.public_work_id), String(item.snapshot_sha256)]),
    }), "utf8"));
  }
  function validatePublicLearningIndex(index, published, items, signature) {
    if (!index || index.schema_version !== "public_learning_index.1.0.0" || index.index_signature !== signature
        || String(index.corpus_id) !== String(published.corpus.corpus_id) || String(index.slug) !== String(published.corpus.slug)
        || String(index.edition_id) !== String(published.edition.edition_id)
        || String(index.manifest_sha256) !== String(published.edition.manifest_sha256)
        || index.resolver_version !== IngredientCore.RESOLVER_VERSION || !Array.isArray(index.items)
        || index.items.length !== items.length || Number(index.matched_total) !== items.length) return false;
    const expected = new Map(items.map(item => [String(item.public_work_id), item]));
    const seen = new Set();
    for (const item of index.items) {
      const source = item && expected.get(String(item.public_work_id));
      if (!source || seen.has(String(item.public_work_id)) || String(item.snapshot_sha256) !== String(source.snapshot_sha256)
          || (item.status !== "PREPARED" && item.status !== "UNSUPPORTED")) return false;
      if (item.status === "PREPARED" && (!item.ingredients || item.ingredients.schema_version !== IngredientCore.INGREDIENTS_SCHEMA
          || item.ingredients.resolver_version !== IngredientCore.RESOLVER_VERSION)) return false;
      if (item.status === "UNSUPPORTED" && item.ingredients != null) return false;
      seen.add(String(item.public_work_id));
    }
    return seen.size === items.length;
  }
  function runPublicLearningIndexWorker(payload) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(path.join(__dirname, "publicCorpusLearningIndexWorker.js"), { workerData: payload });
      let settled = false;
      worker.once("message", message => {
        settled = true;
        if (message && message.ok) resolve(message.index);
        else reject(new Error(message && message.error || "PUBLIC_CORPUS_LEARNING_INDEX_FAILED"));
      });
      worker.once("error", error => { if (!settled) reject(error); });
      worker.once("exit", code => { if (!settled && code !== 0) reject(new Error("PUBLIC_CORPUS_LEARNING_INDEX_WORKER_EXIT_" + code)); });
    });
  }
  async function buildPublicLearningIndex(published) {
    // An immutable edition's public pointer, manifest and current allowed hashes
    // are enough to validate a prepared index. A cache hit reads no work bodies.
    const items = published.items.map(({public_work_id,snapshot_sha256}) => ({public_work_id,snapshot_sha256}));
    if (items.length !== Number(published.edition.item_count)
        || items.some(item => !/^[a-f0-9]{64}$/i.test(String(item.snapshot_sha256)))) fail("EDITION_HASH_MISMATCH", 500);
    const signature = publicLearningIndexSignature(published, items);
    const relative = path.posix.join("published-corpora", String(published.corpus.corpus_id), String(published.edition.edition_id), "learning-index-v1-" + signature + ".json");
    const outputPath = publicationPath(relative);
    try {
      const cached = JSON.parse(await fs.promises.readFile(outputPath, "utf8"));
      if (validatePublicLearningIndex(cached, published, items, signature)) return { ...published, index: cached };
    } catch (_) {}
    let job = learningIndexJobs.get(signature);
    if (!job) {
      job = (async () => {
        const bodies = await dbAll(database, `SELECT public_work_id,snapshot_json,snapshot_sha256
          FROM published_corpus_edition_items WHERE edition_id=? AND public_read_allowed=1 ORDER BY position_no,public_work_id`, [published.edition.edition_id]);
        if (publicLearningIndexSignature(published, bodies) !== signature) fail("EDITION_HASH_MISMATCH", 500);
        return runPublicLearningIndexWorker({
          corpus_id: published.corpus.corpus_id, slug: published.corpus.slug,
          edition_id: published.edition.edition_id, manifest_sha256: published.edition.manifest_sha256,
          signature, output_path: outputPath, items:bodies,
        });
      })().finally(() => learningIndexJobs.delete(signature));
      learningIndexJobs.set(signature, job);
    }
    const index = await job;
    if (!validatePublicLearningIndex(index, published, items, signature)) fail("EDITION_HASH_MISMATCH", 500);
    return { ...published, index };
  }
  async function getPublicLearningIndex(slug) {
    return buildPublicLearningIndex(await getPublicCorpus(slug));
  }
  async function prewarmPublicLearningIndexes() {
    const corpora = await listPublicCorpora();
    const result = { corpora: corpora.length, prepared: 0, works: 0, failures: [] };
    for (const corpus of corpora) {
      try {
        const out = await buildPublicLearningIndex(await getPublicCorpus(corpus.slug, {metadataOnly:true}));
        result.prepared += 1; result.works += Number(out.index.matched_total) || 0;
      } catch (error) {
        result.failures.push({ slug: String(corpus.slug), code: String(error && (error.code || error.message) || "FAILED").slice(0, 80) });
      }
    }
    return result;
  }
  const fieldEvidenceCache = new Map();
  async function publicFieldEvidence(snapshot) {
    const archive = snapshot?.library?.texts?.[0]?.source_meta?.publication_archive;
    const hash = archive && archive.package_sha256;
    if (!/^[a-f0-9]{64}$/.test(String(hash || ''))) return null;
    try {
      const file = sourcePath('publication-imports/packages/' + hash + '.zip');
      const stat = await fs.promises.stat(file);
      if (!stat.isFile() || stat.size > 12 * 1024 * 1024) return null;
      const bytes = await fs.promises.readFile(file);
      if (MaterialArchive.sha(bytes) !== hash) return null;
      const evidence = await MaterialArchive.fieldEvidence(bytes, snapshot);
      // Values are matched to this immutable snapshot; do not share across another snapshot of the package.
      return evidence;
    } catch (_) { return null; }
  }
  async function getPublicWork(slug, workId, options = {}) {
    const published = await getPublicCorpus(slug);
    const item = await dbGet(database, `SELECT * FROM published_corpus_edition_items WHERE edition_id=? AND public_work_id=? AND public_read_allowed=1`, [published.edition.edition_id, cleanId(workId, "CORPUS_NOT_FOUND")]);
    if (!item) fail("CORPUS_NOT_FOUND", 404);
    const snapshot = parseJson(item.snapshot_json);
    if (options.requireClientCapability && snapshot?.library?.texts?.[0]?.source_meta?.structural_rows_v1 === true && !options.structuralRowsV1)
      fail("CLIENT_UPGRADE_REQUIRED",409);
    const referenced = new Set();
    (function collect(value) {
      if (!value || typeof value !== "object") return;
      if (typeof value.audio_asset_key === "string" && /^[0-9a-f]{64}$/.test(value.audio_asset_key)) referenced.add(value.audio_asset_key);
      if (Array.isArray(value)) value.forEach(collect);
      else Object.values(value).forEach(collect);
    })(snapshot);
    const media = snapshot?.library?.texts?.[0]?.source_meta?.publication_media;
    if (media && /^[a-f0-9]{64}$/.test(media.sha256)) referenced.add(media.sha256);
    let assets = [];
    if (item.public_stream_allowed === 1 && referenced.size) {
      const keys = [...referenced].sort();
      assets = await dbAll(database, `SELECT asset_key,bytes,sha256,mime,public_stream_allowed,package_download_allowed FROM published_corpus_assets
        WHERE edition_id=? AND public_stream_allowed=1 AND asset_key IN (${keys.map(() => "?").join(",")}) ORDER BY asset_key`, [published.edition.edition_id, ...keys]);
    }
    const evidenceKey = item.snapshot_sha256;
    let fieldEvidence = options.fieldEvidence ? fieldEvidenceCache.get(evidenceKey) : null;
    if (options.fieldEvidence && fieldEvidence === undefined) {
      fieldEvidence = await publicFieldEvidence(snapshot);
      if (fieldEvidenceCache.size >= 8) fieldEvidenceCache.delete(fieldEvidenceCache.keys().next().value);
      fieldEvidenceCache.set(evidenceKey, fieldEvidence);
    }
    let continuity = await continuityFor(slug, item.public_work_id, item.snapshot_sha256);
    if (snapshot?.library?.texts?.[0]?.source_meta?.structural_rows_v1 === true) {
      const structural = await Structural.structuralFor(database,{slug,workId:item.public_work_id,snapshot,snapshotHash:item.snapshot_sha256,from:options.structuralFrom});
      if (structural) continuity={...continuity,structural_v1:structural};
    }
    return { ...published, item: { ...item, snapshot, snapshot_json: undefined }, assets, field_evidence: fieldEvidence, ...(continuity ? { continuity } : {}) };
  }
  // Older snapshots of this lesson that differ from it only in row texts (dot corrections, card edits), newest first,
  // each with the composed row changes from that snapshot to the current one. The Reading Room updates a learner's
  // copy of an older snapshot in place by them (spec 2026-12-01-dot-corrections §6.3).
  const continuityFor = (slug, workId, sha) => Continuity.continuityFor(database, slug, workId, sha);
  async function getPublicAsset(slug, assetKey, purpose = "stream") {
    const published = await getPublicCorpus(slug);
    const key = String(assetKey || "").trim().toLowerCase();
    if (!/^[0-9a-f]{64}$/.test(key)) fail("CORPUS_NOT_FOUND", 404);
    const permission = purpose === "download" ? "package_download_allowed" : "public_stream_allowed";
    const asset = await dbGet(database, `SELECT * FROM published_corpus_assets WHERE edition_id=? AND asset_key=? AND ${permission}=1`, [published.edition.edition_id, key]);
    if (!asset) fail("CORPUS_NOT_FOUND", 404);
    const absolutePath = publicationPath(asset.storage_path);
    try {
      const stat = await fs.promises.stat(absolutePath);
      if (!stat.isFile() || stat.size !== Number(asset.bytes) || (await fileHash(absolutePath)) !== asset.sha256) fail("CORPUS_NOT_FOUND", 404);
    } catch (error) { if (error && error.code === "CORPUS_NOT_FOUND") throw error; fail("CORPUS_NOT_FOUND", 404); }
    return { asset, absolute_path: absolutePath };
  }
  // Edition packages on disk: the edition's own file (recorded hash) or, for a package written before builds were
  // deterministic, a rebuild kept beside it under package-cache/ with its hash in a sidecar.
  const packageCacheRel = (corpusId, editionId) => path.posix.join("published-corpora", corpusId, "package-cache", editionId + ".zip");
  async function fileMatches(file, bytes, sha) {
    try { const stat = await fs.promises.stat(file); return stat.isFile() && stat.size === Number(bytes) && await fileHash(file) === sha; }
    catch (_) { return false; }
  }
  async function rebuildPackageBytes(edition) {
    const manifest = parseJson(edition.manifest_json);
    const items = Array.isArray(manifest && manifest.items) ? manifest.items : [];
    const bodies = new Map((await dbAll(database, "SELECT public_work_id,snapshot_json FROM published_corpus_edition_items WHERE edition_id=?", [edition.edition_id]))
      .map(row => [row.public_work_id, row.snapshot_json]));
    const assets = new Map((await dbAll(database, "SELECT asset_key,storage_path,bytes,sha256,mime,package_download_allowed FROM published_corpus_assets WHERE edition_id=?", [edition.edition_id]))
      .map(row => [row.asset_key, row]));
    const works = items.map(item => {
      if (!bodies.has(item.public_work_id)) fail("CORPUS_NOT_FOUND", 404);
      return { public_work_id: item.public_work_id, snapshot_json: bodies.get(item.public_work_id) };
    });
    const audio = [], seen = new Set();
    for (const item of items) for (const ref of Array.isArray(item.assets) ? item.assets : []) {
      if (seen.has(ref.asset_key)) continue;
      seen.add(ref.asset_key);
      const asset = assets.get(ref.asset_key);
      if (!asset) fail("CORPUS_NOT_FOUND", 404);
      if (!Number(asset.package_download_allowed)) continue;
      const bytes = await fs.promises.readFile(publicationPath(asset.storage_path));
      if (bytes.length !== Number(asset.bytes) || sha256(bytes) !== asset.sha256) fail("CORPUS_NOT_FOUND", 404);
      audio.push({ file_name: assetFileName(asset), bytes });
    }
    return buildPackageZip({ manifestJson: edition.manifest_json, works, audio,
      missingJson: missingAudioJson(!!Number(edition.package_complete), Number(edition.asset_missing), items) });
  }
  async function writeAtomic(file, bytes) {
    await fs.promises.mkdir(path.dirname(file), { recursive: true });
    const tmp = file + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
    await fs.promises.writeFile(tmp, bytes);
    await fs.promises.rename(tmp, file);
  }
  const packageBuilds = new Map();
  async function ensurePackage(edition) {
    const own = publicationPath(edition.package_path);
    if (await fileMatches(own, edition.package_bytes, edition.package_sha256)) return { edition, absolute_path: own };
    const cacheRel = packageCacheRel(edition.corpus_id, edition.edition_id), cacheAbs = publicationPath(cacheRel);
    const readCache = async () => {
      let side = null;
      try { side = JSON.parse(await fs.promises.readFile(cacheAbs + ".json", "utf8")); } catch (_) {}
      return side && await fileMatches(cacheAbs, side.package_bytes, side.package_sha256)
        ? { edition: { ...edition, package_bytes: side.package_bytes, package_sha256: side.package_sha256 }, absolute_path: cacheAbs } : null;
    };
    const cached = await readCache();
    if (cached) return cached;
    if (!packageBuilds.has(edition.edition_id)) packageBuilds.set(edition.edition_id, (async () => {
      const bytes = await rebuildPackageBytes(edition), sha = sha256(bytes);
      if (sha === edition.package_sha256 && bytes.length === Number(edition.package_bytes)) { await writeAtomic(own, bytes); return { edition, absolute_path: own }; }
      await writeAtomic(cacheAbs, bytes);
      await writeAtomic(cacheAbs + ".json", Buffer.from(JSON.stringify({ package_bytes: bytes.length, package_sha256: sha }), "utf8"));
      return readCache();
    })().finally(() => packageBuilds.delete(edition.edition_id)));
    const built = await packageBuilds.get(edition.edition_id);
    if (!built) fail("CORPUS_NOT_FOUND", 404);
    return built;
  }
  async function getPublicPackage(slug, options = {}) {
    const clean = cleanSlug(slug);
    const edition = await dbGet(database, `SELECT e.edition_id,e.corpus_id,e.manifest_json,e.package_path,e.package_bytes,e.package_sha256,e.package_complete,e.asset_missing
      FROM published_corpora c JOIN published_corpus_editions e ON e.edition_id=c.current_edition_id
     WHERE c.slug=? AND c.status='PUBLISHED'`, [clean]);
    if (!edition) fail("CORPUS_NOT_FOUND", 404);
    if (options.requireClientCapability && !options.structuralRowsV1 &&
        await dbGet(database,`SELECT 1 ok FROM published_corpus_edition_items WHERE edition_id=?
          AND json_extract(snapshot_json,'$.library.texts[0].source_meta.structural_rows_v1')=1 LIMIT 1`,[edition.edition_id]))
      fail("CLIENT_UPGRADE_REQUIRED",409);
    let found;
    try { found = await ensurePackage(edition); }
    catch (error) { if (error && error.code === "PUBLICATION_ASSET_INVALID") throw error; fail("CORPUS_NOT_FOUND", 404); }
    const { manifest_json, corpus_id, ...out } = found.edition;
    return { edition: out, absolute_path: found.absolute_path };
  }
  // Removes the packages of every edition that is not its corpus's current one (rebuilt on demand if ever needed again).
  // Edition audio stays: it is streamed and a rebuild reads it. → { removed: [{ corpus_id, edition_id, bytes }], bytes }
  async function prunePackages({ apply = false, corpusId = null } = {}) {
    const rows = await dbAll(database, `SELECT e.corpus_id,e.edition_id,e.package_path FROM published_corpus_editions e JOIN published_corpora c ON c.corpus_id=e.corpus_id
      WHERE (c.current_edition_id IS NULL OR c.current_edition_id<>e.edition_id)${corpusId ? " AND e.corpus_id=?" : ""} ORDER BY e.corpus_id,e.edition_number`, corpusId ? [corpusId] : []);
    const removed = [];
    let total = 0;
    for (const row of rows) {
      const files = [publicationPath(row.package_path), publicationPath(packageCacheRel(row.corpus_id, row.edition_id))];
      files.push(files[1] + ".json");
      let bytes = 0, any = false;
      for (const file of files) {
        const stat = await fs.promises.stat(file).catch(() => null);
        if (!stat || !stat.isFile()) continue;
        any = true; bytes += stat.size;
        if (apply) await fs.promises.rm(file, { force: true });
      }
      if (any) { removed.push({ corpus_id: row.corpus_id, edition_id: row.edition_id, bytes }); total += bytes; }
    }
    return { removed, bytes: total };
  }

  async function pointerMutation(actor, corpusId, operation, eventType, input, opts) {
    const editionId = input && input.editionId ? cleanId(input.editionId, "CORPUS_NOT_FOUND") : null;
    const reasonCode = cleanText(input && input.reasonCode, 100);
    return withIdempotency(actor, operation, opts, { corpusId, editionId, reasonCode }, async key => {
      const corpus = await corpusForActor(actor, corpusId);
      let target = editionId;
      if (eventType === "WITHDRAWN") target = null;
      else {
        if (!target) fail("CORPUS_NOT_FOUND", 404);
        if (!await dbGet(database, "SELECT 1 ok FROM published_corpus_editions WHERE edition_id=? AND corpus_id=?", [target, corpus.corpus_id])) fail("CORPUS_NOT_FOUND", 404);
        if (await dbGet(database, "SELECT 1 ok FROM published_corpus_edition_purges WHERE edition_id=?", [target])) fail("EDITION_PURGED", 409);
      }
      await dbRun(database, `UPDATE published_corpora SET current_edition_id=?,status=?,updated_by=?,updated_at=? WHERE corpus_id=?`, [target, target ? "PUBLISHED" : "WITHDRAWN", actorId(actor), now(), corpus.corpus_id]);
      await appendEvent(actor, corpus.corpus_id, eventType, { editionId: target || corpus.current_edition_id, idempotencyKey: key, reasonCode });
      return target ? { corpus_id: corpus.corpus_id, edition_id: target, restored: eventType === "RESTORED", rolled_back: eventType === "POINTER_ROLLED_BACK" } : { corpus_id: corpus.corpus_id, withdrawn: true };
    }, opts?.beforePointerCommit).then(async out => { await prunePackages({ apply: true, corpusId }).catch(() => {}); return out; });
  }
  const withdraw = (actor, corpusId, input, opts) => pointerMutation(actor, corpusId, "WITHDRAW", "WITHDRAWN", input, opts);
  const restore = (actor, corpusId, input, opts) => pointerMutation(actor, corpusId, "RESTORE", "RESTORED", input, opts);
  const rollback = (actor, corpusId, input, opts) => pointerMutation(actor, corpusId, "ROLLBACK_POINTER", "POINTER_ROLLED_BACK", input, opts);

  async function createRevisionDraft(actor, corpusId, opts, excludeWorkId = null) {
    return withIdempotency(actor, "CREATE_REVISION_DRAFT", opts, excludeWorkId ? { corpusId, excludeWorkId } : { corpusId }, async key => {
      const corpus = await corpusForActor(actor, corpusId);
      // One work id or a list of them (dot corpora remove several materials in one edition).
      const excluded = new Set(excludeWorkId == null ? [] : [].concat(excludeWorkId));
      // Корпус без редакций (первый импорт отменён) или опустевший удалением последнего
      // материала (все элементы последней редакции вычищены) начинает пустую ревизию.
      // Обычный отзыв по-прежнему требует «Восстановить», а не пустой черновик поверх материалов.
      if (!corpus.current_edition_id) {
        const latest = await dbGet(database, "SELECT edition_id FROM published_corpus_editions WHERE corpus_id=? ORDER BY edition_number DESC LIMIT 1", [corpus.corpus_id]);
        const emptied = !latest || !await dbGet(database, `SELECT 1 ok FROM published_corpus_edition_items ei WHERE ei.edition_id=? AND NOT EXISTS
          (SELECT 1 FROM published_corpus_edition_purges p WHERE p.edition_id=ei.edition_id AND p.public_work_id=ei.public_work_id)`, [latest.edition_id]);
        if (!emptied) fail("CORPUS_NOT_FOUND", 404);
      }
      if (await dbGet(database, "SELECT 1 ok FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [corpus.corpus_id])) fail("DRAFT_VERSION_CONFLICT", 409);
      const draftNumber = Number((await dbGet(database, "SELECT COALESCE(MAX(draft_number),0)+1 n FROM publication_drafts WHERE corpus_id=?", [corpus.corpus_id])).n);
      const draftId = id("pd_"); const at = now();
      await dbRun(database, `INSERT INTO publication_drafts(draft_id,corpus_id,draft_number,version,state,based_on_edition_id,created_by,updated_by,created_at,updated_at)
        VALUES(?,?,?,1,'ACTIVE',?,?,?,?,?)`, [draftId, corpus.corpus_id, draftNumber, corpus.current_edition_id, actorId(actor), actorId(actor), at, at]);
      const prior = await dbAll(database, `SELECT ei.*,di.source_domain,di.source_corpus_id,di.source_work_id,di.source_revision,di.source_hash
        FROM published_corpus_edition_items ei JOIN publication_draft_items di ON di.item_id=ei.source_item_id
       WHERE ei.edition_id=? ORDER BY ei.position_no`, [corpus.current_edition_id]);
      let position = 0;
      for (const old of prior) {
        if (excluded.has(old.public_work_id)) continue;
        position += 1;
        const newItemId = id("pi_");
        await dbRun(database, `INSERT INTO publication_draft_items(item_id,draft_id,position_no,source_domain,source_corpus_id,source_work_id,source_revision,source_hash,snapshot_json,snapshot_sha256,title,creator,expected_audio_count,copied_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [newItemId, draftId, excluded.size ? position : old.position_no, old.source_domain, old.source_corpus_id, old.source_work_id, old.source_revision, old.source_hash, old.snapshot_json, old.snapshot_sha256, old.title, old.creator, old.expected_audio_count, at]);
        const rights = [["PUBLIC_READ", old.public_read_allowed], ["PUBLIC_STREAM", old.public_stream_allowed], ["PACKAGE_DOWNLOAD", old.package_download_allowed]];
        for (const [permission, allowed] of rights) await dbRun(database, `INSERT INTO publication_rights_facts(fact_id,item_id,permission,allowed,basis,asserted_at,asserted_by,created_at) VALUES(?,?,?,?,?,?,?,?)`, [id("prf_"), newItemId, permission, allowed, old.rights_basis, old.rights_asserted_at, actorId(actor), at]);
      }
      await appendEvent(actor, corpus.corpus_id, "DRAFT_CREATED", { editionId: corpus.current_edition_id, idempotencyKey: key, detail: { draft_number: draftNumber, based_on_edition_id: corpus.current_edition_id } });
      return { corpus_id: corpus.corpus_id, draft_id: draftId, draft_number: draftNumber, draft_version: 1, item_count: prior.length };
    });
  }

  // Site-wide editorial organization. Only the owner curates this namespace;
  // corpus publishers retain their existing corpus-specific capabilities.
  function mediathequeOwner(actor) {
    if (String(actor && actor.role).toLowerCase() !== 'owner') fail('PUBLISHER_FORBIDDEN', 403);
    return actorId(actor);
  }
  async function prepareMediathequeArchive(actor, bytes, input = {}) {
    mediathequeOwner(actor);
    const parsed = await MaterialArchive.inspectArchive(bytes,input);
    const token = id('import_');
    const dir = sourcePath('publication-imports');
    await fs.promises.mkdir(path.join(dir,'media'),{recursive:true});
    await fs.promises.mkdir(path.join(dir,'packages'),{recursive:true});
    const packageSha=MaterialArchive.sha(parsed.packageBytes);
    await fs.promises.writeFile(path.join(dir,'packages',packageSha+'.zip'),parsed.packageBytes,{flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    if(parsed.media) {
      await fs.promises.writeFile(path.join(dir,'media',parsed.media.sha256),parsed.media.bytes,{flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
      parsed.snapshot.library.texts[0].source_meta.publication_media={sha256:parsed.media.sha256,mime:parsed.media.mime,bytes:parsed.media.bytes.length};
    }
    const prepared={actorId:actorId(actor),createdAt:now(),snapshot:parsed.snapshot,contentRoot:parsed.contentRoot,packageSha,expectedMedia:parsed.expectedMedia};
    await fs.promises.writeFile(path.join(dir,token+'.json'),JSON.stringify(prepared),{flag:'wx'});
    return {token,title:parsed.title,rowCount:parsed.rowCount,wordGlossRows:parsed.wordGlossRows||0,wordGlossRejected:parsed.wordGlossRejected||0,wordGlossRejectedReasons:parsed.wordGlossRejectedReasons||{},wordTimingRows:parsed.wordTimingRows||0,videoId:parsed.videoId,hasMedia:!!parsed.media,expectedMedia:parsed.expectedMedia,contentRoot:parsed.contentRoot};
  }
  async function preparedMediathequeArchive(actor, token) {
    mediathequeOwner(actor); if(!/^import_[a-f0-9]{24}$/.test(token||''))fail('PUBLICATION_INPUT_INVALID',400);
    const prepared=parseJson(await fs.promises.readFile(sourcePath('publication-imports/'+token+'.json'),'utf8').catch(()=>fail('SOURCE_SNAPSHOT_INVALID',400)));
    if(prepared.actorId!==actorId(actor))fail('PUBLISHER_FORBIDDEN',403);
    return prepared;
  }
  async function attachMediathequeMedia(actor, token, bytes) {
    const prepared=await preparedMediathequeArchive(actor,token), expected=prepared.expectedMedia;
    if(!Buffer.isBuffer(bytes)||bytes.length>512*1024*1024||MaterialArchive.sha(bytes)!==expected.sha256)fail('MATERIAL_MEDIA_MISMATCH',400);
    if(!['video/mp4','video/webm','video/quicktime','audio/mpeg','audio/mp4'].includes(expected.mime))fail('PUBLICATION_INPUT_INVALID',400);
    await fs.promises.writeFile(sourcePath('publication-imports/media/'+expected.sha256),bytes,{flag:'wx'}).catch(error=>{if(error.code!=='EEXIST')throw error;});
    prepared.snapshot.library.texts[0].source_meta.publication_media={sha256:expected.sha256,mime:expected.mime,bytes:bytes.length};
    await fs.promises.writeFile(sourcePath('publication-imports/'+token+'.json'),JSON.stringify(prepared));
    return {hasMedia:true};
  }
  async function copyMediathequeArchive(actor, corpusId, input, opts) {
    const prepared=await preparedMediathequeArchive(actor,input.token);
    const snapshot=prepared.snapshot,text=snapshot.library.texts[0],meta=text.source_meta;
    const video=meta.playback_source&&PlaybackSource.selected(meta.playback_source).source;
    if(!video&&!meta.publication_media)fail('MATERIAL_MEDIA_REQUIRED',400);
    text.title=cleanText(input.title||text.title,500,true);
    text.topic=cleanText(input.description,4000);
    if(meta.source.audio.video)meta.source.audio.video.author=cleanText(input.creator,200);
    if(input.dotCorpus&&typeof input.dotCorpus==='object')meta.dot_corpus=input.dotCorpus;
    return copyMyTextItems(actor,corpusId,{expectedVersion:input.expectedVersion,items:[{sourceWorkId:'archive_'+prepared.contentRoot,title:text.title,creator:input.creator,
      expectedAudioCount:meta.publication_media?1:0,snapshot}]},opts);
  }
  async function getMediathequeDraft(actor) {
    mediathequeOwner(actor);
    const row = await dbGet(database, 'SELECT * FROM publication_mediatheque_draft WHERE singleton=1');
    const pointer = await dbGet(database, 'SELECT edition_id FROM publication_mediatheque_pointer WHERE singleton=1');
    const editions = await dbAll(database, 'SELECT edition_id,revision,published_at FROM publication_mediatheque_editions ORDER BY rowid DESC LIMIT 20');
    // Правка карточки меняет snapshotHash; ссылка следует за текущей версией того же материала.
    const items = await mediathequeCatalog();
    const structure = row ? Mediatheque.followCurrent(parseJson(row.structure_json), items.map(item => item.ref), { publicOnly: true }) : Mediatheque.empty();
    return { revision: row ? Number(row.revision) : 0, structure,
      unavailable: unavailableMediathequeLinks(structure, items),
      canUndo: !!(row && row.undo_json), edition_id: pointer && pointer.edition_id || null, editions };
  }
  const mediathequeCatalog = createMediathequeCatalogReader({ all: (sql, params) => dbAll(database, sql, params),
    projectBatch: searchIndex?.metadata, maxEntries: searchIndex ? 4096 : 1024 });
  function unavailableMediathequeLinks(structure, items) {
    const available = new Set(items.map(item => Mediatheque.refKey(item.ref)));
    const places = new Map();
    for (const group of [...structure.categories, ...structure.collections]) {
      for (const key of group.items) {
        if (!available.has(key)) places.set(key, [...(places.get(key) || []), group.title]);
      }
    }
    if (structure.home.featured && !available.has(structure.home.featured))
      places.set(structure.home.featured, [...(places.get(structure.home.featured) || []), 'home']);
    for (const annotation of structure.annotations) if (!available.has(annotation.key) && !places.has(annotation.key)) places.set(annotation.key, []);
    return [...places].map(([key, locations]) => ({ key, locations }));
  }
  async function repairMediathequeDraft(actor, input, opts) {
    mediathequeOwner(actor);
    return withIdempotency(actor, 'MEDIATHEQUE_REPAIR', opts, input, async () => {
      const draft = await getMediathequeDraft(actor);
      if (draft.revision !== input.expectedVersion || draft.edition_id !== (input.expectedEdition || null)) fail('MEDIATHEQUE_CONFLICT', 409);
      if (!draft.unavailable.length) return { revision: draft.revision, removed: [] };
      const keys = draft.unavailable.map(link => link.key);
      const structure = Mediatheque.command(draft.structure, { type: 'reference.forget', keys }, { publicOnly: true });
      await dbRun(database, `UPDATE publication_mediatheque_draft SET revision=revision+1,structure_json=?,undo_json=NULL,updated_by=?,updated_at=? WHERE singleton=1`,
        [canonicalJson(structure), actorId(actor), now()]);
      return { revision: draft.revision + 1, removed: draft.unavailable };
    });
  }
  const speechCatalog = () => mediathequeCatalog({includeStream:true});
  const searchSpokenExamples = searchIndex ? searchIndex.spoken() : require('./spokenExamples').createSpokenExamples({
    catalog: speechCatalog,
    async read(item) {
      const row = await dbGet(database, `SELECT ei.snapshot_json
        FROM published_corpora c JOIN published_corpus_edition_items ei ON ei.edition_id=c.current_edition_id
        WHERE c.status='PUBLISHED' AND c.slug=? AND ei.public_work_id=? AND ei.snapshot_sha256=? AND ei.public_read_allowed=1`,
        [item.slug, item.public_work_id, item.snapshot_sha256]);
      const text = row && parseJson(row.snapshot_json)?.library?.texts?.[0];
      return Array.isArray(text?.rows) ? {text} : null;
    }
  });
  async function getPublicMediatheque() {
    const row = await dbGet(database, `SELECT e.* FROM publication_mediatheque_pointer p
      JOIN publication_mediatheque_editions e ON e.edition_id=p.edition_id WHERE p.singleton=1`);
    const items = await mediathequeCatalog();
    const available = new Set(items.map(item => Mediatheque.refKey(item.ref)));
    let structure = row ? Mediatheque.followCurrent(parseJson(row.structure_json), items.map(item => item.ref), { publicOnly: true }) : Mediatheque.empty();
    // Withdrawal/current-edition replacement immediately removes inaccessible references.
    // A structure edition never grants permission to read an old or private material.
    structure = Mediatheque.command(structure, { type: 'reference.forget', keys: structure.references.map(Mediatheque.refKey).filter(k => !available.has(k)) }, { publicOnly: true });
    return { revision: row ? row.revision : 0, edition_id: row && row.edition_id || null, structure, items };
  }
  async function saveMediathequeDraft(actor, input, opts) {
    mediathequeOwner(actor);
    const structure = Mediatheque.validate(input.structure, { publicOnly: true });
    return withIdempotency(actor, 'MEDIATHEQUE_SAVE', opts, input, async () => {
      const current = await getMediathequeDraft(actor);
      if (current.revision !== input.expectedVersion) fail('MEDIATHEQUE_CONFLICT', 409);
      const revision = current.revision + 1;
      await dbRun(database, `INSERT INTO publication_mediatheque_draft(singleton,revision,structure_json,undo_json,updated_by,updated_at)
        VALUES(1,?,?,?,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,structure_json=excluded.structure_json,
        undo_json=excluded.undo_json,updated_by=excluded.updated_by,updated_at=excluded.updated_at`,
      [revision, canonicalJson(structure), canonicalJson(current.structure), actorId(actor), now()]);
      return { revision, structure, unavailable: unavailableMediathequeLinks(structure, await mediathequeCatalog()), canUndo: true };
    });
  }
  async function undoMediathequeDraft(actor, input, opts) {
    mediathequeOwner(actor);
    return withIdempotency(actor, 'MEDIATHEQUE_UNDO', opts, input, async () => {
      const row = await dbGet(database, 'SELECT * FROM publication_mediatheque_draft WHERE singleton=1');
      if (!row || Number(row.revision) !== input.expectedVersion || !row.undo_json) fail('MEDIATHEQUE_CONFLICT', 409);
      const structure = Mediatheque.validate(parseJson(row.undo_json), { publicOnly: true });
      await dbRun(database, 'UPDATE publication_mediatheque_draft SET revision=revision+1,structure_json=undo_json,undo_json=NULL,updated_by=?,updated_at=? WHERE singleton=1', [actorId(actor), now()]);
      return { revision: row.revision + 1, structure, unavailable: unavailableMediathequeLinks(structure, await mediathequeCatalog()), canUndo: false };
    });
  }
  async function publishMediatheque(actor, input, opts) {
    mediathequeOwner(actor);
    return withIdempotency(actor, 'MEDIATHEQUE_PUBLISH', opts, input, async () => {
      const draft = await getMediathequeDraft(actor);
      if (draft.revision !== input.expectedVersion || !draft.revision || draft.edition_id !== (input.expectedEdition || null)) fail('MEDIATHEQUE_CONFLICT', 409);
      // Only references actively used in organization need to be live; unused retained
      // references are discarded from the public edition, without altering the draft.
      if (draft.unavailable.length) fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE', 409);
      const used = new Set([...draft.structure.categories, ...draft.structure.collections].flatMap(c => c.items));
      if (draft.structure.home.featured) used.add(draft.structure.home.featured);
      draft.structure.annotations.forEach(a => used.add(a.key));
      const structure = Mediatheque.command(draft.structure, { type: 'reference.forget', keys: draft.structure.references.map(Mediatheque.refKey).filter(k => !used.has(k)) }, { publicOnly: true });
      const json = canonicalJson(structure), editionId = id('me_');
      await dbRun(database, `INSERT INTO publication_mediatheque_editions(edition_id,revision,structure_json,sha256,published_by,published_at)
        VALUES(?,?,?,?,?,?)`, [editionId, draft.revision, json, sha256(json), actorId(actor), now()]);
      await dbRun(database, 'INSERT INTO publication_mediatheque_pointer(singleton,edition_id) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET edition_id=excluded.edition_id', [editionId]);
      return { revision: draft.revision, edition_id: editionId };
    });
  }
  // dot's narrow publication into «Видео дня» (docs/superpowers/specs/2026-11-27-mediatheque-video-pipeline-design.md §5.5).
  // The same commands go to the published edition AND to the owner's draft, so the owner's next publish keeps the
  // material, and no other edit of the draft is published by dot.
  function dailyCommands(structure, ref, retireKeys) {
    const o = { publicOnly: true };
    let s = structure;
    if (!s.categories.some(c => c.id === DAILY_VIDEO.id)) s = Mediatheque.command(s, { type: 'category.create', id: DAILY_VIDEO.id, title: DAILY_VIDEO.title }, o);
    if (ref) s = Mediatheque.command(s, { type: 'items.add', target: 'category', id: DAILY_VIDEO.id, references: [ref] }, o);
    const keep = ref ? Mediatheque.refKey(ref) : null;
    const shown = new Set(s.categories.find(c => c.id === DAILY_VIDEO.id).items);
    const gone = retireKeys.filter(k => shown.has(k) && k !== keep);
    if (gone.length) s = Mediatheque.command(s, { type: 'items.remove', target: 'category', id: DAILY_VIDEO.id, keys: gone }, o);
    return s;
  }
  // Writes the new public edition (unused references forgotten, as publishMediatheque does) and the draft (+1 revision).
  async function writeNarrowEdition(actor, publicStructure, draftStructure, draftRevision) {
    const used = new Set([...publicStructure.categories, ...publicStructure.collections].flatMap(c => c.items));
    if (publicStructure.home.featured) used.add(publicStructure.home.featured);
    publicStructure.annotations.forEach(a => used.add(a.key));
    const pub = Mediatheque.command(publicStructure, { type: 'reference.forget', keys: publicStructure.references.map(Mediatheque.refKey).filter(k => !used.has(k)) }, { publicOnly: true });
    const revision = draftRevision + 1, json = canonicalJson(pub), editionId = id('me_'), at = now();
    await dbRun(database, `INSERT INTO publication_mediatheque_editions(edition_id,revision,structure_json,sha256,published_by,published_at)
      VALUES(?,?,?,?,?,?)`, [editionId, revision, json, sha256(json), actorId(actor), at]);
    await dbRun(database, 'INSERT INTO publication_mediatheque_pointer(singleton,edition_id) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET edition_id=excluded.edition_id', [editionId]);
    await dbRun(database, `INSERT INTO publication_mediatheque_draft(singleton,revision,structure_json,undo_json,updated_by,updated_at)
      VALUES(1,?,?,NULL,?,?) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision,structure_json=excluded.structure_json,
      undo_json=NULL,updated_by=excluded.updated_by,updated_at=excluded.updated_at`, [revision, canonicalJson(Mediatheque.validate(draftStructure, { publicOnly: true })), actorId(actor), at]);
    return { edition_id: editionId, revision };
  }
  // beforeCommit is an internal queue hook, never accepted from an HTTP body.
  // The shelf, draft and job receipt must become visible as one SQLite transaction.
  async function publishMediathequeDailyAddition(actor, input = {}, opts, beforeCommit) {
    mediathequeOwner(actor);
    const ref = input.ref, retireKeys = Array.isArray(input.retireKeys) ? input.retireKeys.map(String) : [];
    if (!ref || ref.kind !== 'public') fail('PUBLICATION_INPUT_INVALID', 400);
    return withIdempotency(actor, 'MEDIATHEQUE_DAILY_ADD', opts, { ref, retireKeys }, async () => {
      const published = await getPublicMediatheque();
      if (!published.items.some(item => Mediatheque.refKey(item.ref) === Mediatheque.refKey(ref))) fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE', 409);
      const draft = await getMediathequeDraft(actor);
      const draftBase = draft.revision ? draft.structure : published.structure;
      // «Разложить» (spec 2026-11-28): the 5-day stay in «Видео дня» counts from here.
      await dbRun(database, 'INSERT OR IGNORE INTO media_daily_seen(item_key,first_seen_at) VALUES(?,?)', [Mediatheque.refKey(ref), now()]);
      return writeNarrowEdition(actor, dailyCommands(published.structure, ref, retireKeys), dailyCommands(draftBase, ref, retireKeys), draft.revision);
    }, beforeCommit);
  }
  // A playlist lesson adds only its own references. Keep the positions of every
  // unrelated item, including changes that exist solely in the owner's draft.
  async function publishMentorAddition(actor, { ref, config, remove = false }, opts, beforeCommit) {
    mediathequeOwner(actor);
    const targets = [...config.collections, ...(config.create ? [config.create.id] : [])].map(id=>({target:'collection',id}));
    if(config.categoryTarget)targets.push({target:'category',id:config.categoryTarget});
    if (!targets.length || ref?.kind !== 'public') fail('PUBLICATION_INPUT_INVALID',400);
    return withIdempotency(actor,'MEDIATHEQUE_MENTOR_ADD',opts,{ref,config,remove},async () => {
      const published = await getPublicMediatheque();
      const findRef=(slug,workId)=>published.items.find(x=>x.ref.slug===slug && x.ref.workId===workId)?.ref;
      const current=findRef(ref.slug,ref.workId);
      if(!current || (ref.snapshotHash && current.snapshotHash!==ref.snapshotHash)) fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE',409);
      const key=Mediatheque.refKey(current);
      const draft=await getMediathequeDraft(actor);
      const ranks = new Map([[key,config.ordinal || 0]]);
      const siblings = await dbAll(database,`SELECT t.ordinal,j.published_slug,j.published_work_id FROM mentor_tasks t
        JOIN media_jobs j ON j.job_id=t.job_id WHERE t.batch_id=? AND j.status='published'`,[config.batch_id]);
      for (const x of siblings) {
        const sibling=findRef(x.published_slug,x.published_work_id);
        if(sibling) ranks.set(Mediatheque.refKey(sibling),x.ordinal);
      }
      function apply(structure,isDraft) {
        let s=structure;
        const command = cmd=>{s=Mediatheque.command(s,cmd,{publicOnly:true});};
        const category=config.createCategory;
        if(category && !remove && !s.categories.some(c=>c.id===category.id)){
          const removedInDraft=isDraft && published.structure.categories.some(c=>c.id===category.id);
          const parentMissing=category.parentId && !s.categories.some(c=>c.id===category.parentId);
          if(!removedInDraft && !(isDraft && parentMissing)) {
            if(parentMissing || s.categories.some(c=>c.parentId===category.parentId && Mediatheque.normalize(c.title)===Mediatheque.normalize(category.title)))
              fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE',409);
            command({type:'category.create',id:category.id,title:category.title,parentId:category.parentId});
          }
        }
        for(const {target,id:cid} of targets) {
          const group=target==='category'?'categories':'collections';
          if(!s[group].some(c=>c.id===cid)) {
            if(isDraft && (published.structure[group].some(c=>c.id===cid) || (target==='category' && category?.id===cid))) continue;
            if(remove) continue;
            if(target!=='collection' || config.create?.id!==cid)fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE',409);
            if(config.create.categoryId && !s.categories.some(c=>c.id===config.create.categoryId)) {
              if(isDraft)continue;
              fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE',409);
            }
            command({type:'collection.create',...config.create});
          }
          if(remove){command({type:'items.remove',target,id:cid,keys:[key]});continue;}
          command({type:'items.add',target,id:cid,references:[current]});
          const keys=s[group].find(c=>c.id===cid).items;
          const sorted=keys.filter(k=>ranks.has(k)).sort((a,b)=>ranks.get(a)-ranks.get(b));
          let i=0;
          command({type:'items.order',target,id:cid,keys:keys.map(k=>ranks.has(k)?sorted[i++]:k)});
        }
        return s;
      }
      return writeNarrowEdition(actor,apply(published.structure,false),apply(draft.revision?draft.structure:published.structure,true),draft.revision);
    },beforeCommit);
  }
  // «Разложить» (docs/superpowers/specs/2026-11-28-mediatheque-daily-sorting-design.md): the owner places one material
  // into public topics/collections at once — the same narrow edition as dot's, so no other draft edit gets published.
  // places = the whole wanted set; a place the owner already removed in the draft is skipped there.
  async function placeMediathequeItem(actor, input = {}, opts) {
    mediathequeOwner(actor);
    let ref;
    try { ref = Mediatheque.reference(input.ref); } catch (_) { fail('PUBLICATION_INPUT_INVALID', 400); }
    if (ref.kind !== 'public' || (input.places != null && !Array.isArray(input.places)) || (input.create != null && !Array.isArray(input.create))) fail('PUBLICATION_INPUT_INVALID', 400);
    const text = (v, max) => String(v == null ? '' : v).slice(0, max);
    const places = (input.places || []).slice(0, 200).map(p => ({ type: text(p && p.type, 20), id: text(p && p.id, 200) }));
    const create = (input.create || []).slice(0, 20).map(c => ({ tempId: text(c && c.tempId, 80), type: text(c && c.type, 20), title: text(c && c.title, 400),
      categoryId: c && c.categoryId ? text(c.categoryId, 200) : null }));
    return withIdempotency(actor, 'MEDIATHEQUE_PLACE', opts, { ref, places, create }, async () => {
      const published = await getPublicMediatheque(), key = Mediatheque.refKey(ref);
      if (!published.items.some(item => Mediatheque.refKey(item.ref) === key)) fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE', 409);
      const draft = await getMediathequeDraft(actor);
      const draftBase = draft.revision ? draft.structure : published.structure;
      const ids = new Map(), newId = t => { if (!ids.has(t)) ids.set(t, 'm_' + crypto.randomBytes(16).toString('hex')); return ids.get(t); };
      const pub = Placement.place(published.structure, ref, { places, create }, Mediatheque, { publicOnly: true, newId });
      const dr = Placement.place(draftBase, ref, { places, create }, Mediatheque, { publicOnly: true, newId, skipUnknown: true });
      const written = await writeNarrowEdition(actor, pub, dr, draft.revision);
      return { ...written, label: Placement.placeLabel(pub, key), places: Placement.placesOf(pub, key) };
    });
  }
  // Hourly: a material older than 5 days leaves «Видео дня»; the unplaced ones go to «Нераспределённые».
  // A material added by hand is dated from the first sweep that sees it. Nothing to move → no new edition.
  async function sweepMediathequeDaily(actor, { now: at = Date.now(), days = 5 } = {}) {
    mediathequeOwner(actor);
    return serialize(() => transaction(async () => {
      const published = await getPublicMediatheque();
      const daily = published.structure.categories.find(c => c.id === DAILY_VIDEO.id);
      const shown = daily ? daily.items : [];
      const stamp = new Date(at).toISOString();
      for (const k of shown) await dbRun(database, 'INSERT OR IGNORE INTO media_daily_seen(item_key,first_seen_at) VALUES(?,?)', [k, stamp]);
      const rows = await dbAll(database, 'SELECT item_key,first_seen_at FROM media_daily_seen');
      const seen = new Map(rows.map(r => [r.item_key, Date.parse(r.first_seen_at)]));
      const r = Placement.sweep(published.structure, seen, at, Mediatheque, days);
      const keep = new Set(shown.filter(k => !r.expired.includes(k)));
      for (const row of rows) if (!keep.has(row.item_key)) await dbRun(database, 'DELETE FROM media_daily_seen WHERE item_key=?', [row.item_key]);
      if (!r.expired.length) return { expired: [], unsorted: [] };
      const draft = await getMediathequeDraft(actor);
      const draftBase = draft.revision ? draft.structure : published.structure;
      // The draft follows the same moves; keys it does not hold in «Видео дня» are left alone there.
      const draftDaily = new Set((draftBase.categories.find(c => c.id === DAILY_VIDEO.id) || { items: [] }).items);
      const draftSeen = new Map([...seen].filter(([k]) => r.expired.includes(k) && draftDaily.has(k)));
      const dr = Placement.sweep(draftBase, draftSeen, at, Mediatheque, days).structure;
      const written = await writeNarrowEdition(actor, r.structure, dr, draft.revision);
      return { expired: r.expired, unsorted: r.unsorted, edition_id: written.edition_id };
    }));
  }
  async function withdrawMediathequeDailyItem(actor, input = {}, opts) {
    mediathequeOwner(actor);
    const key = String(input.key || '');
    return withIdempotency(actor, 'MEDIATHEQUE_DAILY_WITHDRAW', opts, { key }, async () => {
      const published = await getPublicMediatheque();
      const daily = published.structure.categories.find(c => c.id === DAILY_VIDEO.id);
      if (!daily || !daily.items.includes(key)) fail('MEDIATHEQUE_REFERENCE_UNAVAILABLE', 409);
      const draft = await getMediathequeDraft(actor);
      const draftBase = draft.revision ? draft.structure : published.structure;
      return writeNarrowEdition(actor, dailyCommands(published.structure, null, [key]), dailyCommands(draftBase, null, [key]), draft.revision);
    });
  }
  async function rollbackMediatheque(actor, input, opts) {
    mediathequeOwner(actor);
    return withIdempotency(actor, 'MEDIATHEQUE_ROLLBACK', opts, input, async () => {
      const draft = await getMediathequeDraft(actor);
      if (draft.revision !== input.expectedVersion || draft.edition_id !== (input.expectedEdition || null)) fail('MEDIATHEQUE_CONFLICT', 409);
      const row = await dbGet(database, 'SELECT * FROM publication_mediatheque_editions WHERE edition_id=?', [cleanId(input.editionId)]);
      if (!row || sha256(row.structure_json) !== row.sha256) fail('MEDIATHEQUE_INVALID', 400);
      await dbRun(database, 'INSERT INTO publication_mediatheque_pointer(singleton,edition_id) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET edition_id=excluded.edition_id', [row.edition_id]);
      return { edition_id: row.edition_id, revision: row.revision };
    });
  }

  // ── Mediatheque material commands (spec MEDIATHEQUE_MATERIAL_COMMANDS_2026_09_23) ──
  const HEX64 = /^[a-f0-9]{64}$/;
  async function managedWork(ref, { allowDot = false } = {}) {
    const slug = cleanSlug(ref && ref.slug), workId = cleanId(ref && ref.workId, "MATERIAL_NOT_FOUND");
    const corpus = await dbGet(database, "SELECT * FROM published_corpora WHERE slug=?", [slug]);
    if (!corpus) fail("MATERIAL_NOT_FOUND", 404);
    if (!MANAGED_SLUG.test(corpus.slug) && !(allowDot && DOT_VOLUME_SLUG.test(corpus.slug))) fail("MATERIAL_NOT_MANAGED", 409);
    const item = corpus.current_edition_id ? await dbGet(database,
      "SELECT * FROM published_corpus_edition_items WHERE edition_id=? AND public_work_id=?", [corpus.current_edition_id, workId]) : null;
    return { corpus, item, workId };
  }
  // Активный черновик корпуса относительно одной работы:
  //  none      — черновика нет;
  //  identical — копия текущей редакции (наш прежний незавершённый шаг или чистый черновик);
  //  without   — текущая редакция без этой работы (наше незавершённое удаление);
  //  edited    — текущая редакция, где изменена только эта работа (наша незавершённая правка);
  //  foreign   — чужие правки: другие работы, другая основа. Их не трогаем.
  async function draftState(corpus, workId) {
    const draft = await dbGet(database, "SELECT * FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [corpus.corpus_id]);
    if (!draft) return { draft: null, kind: "none" };
    if (draft.based_on_edition_id !== corpus.current_edition_id) return { draft, kind: "foreign" };
    const live = new Map((await dbAll(database, "SELECT public_work_id,snapshot_sha256 FROM published_corpus_edition_items WHERE edition_id=?", [corpus.current_edition_id]))
      .map(r => [r.public_work_id, r.snapshot_sha256]));
    const mine = new Map((await dbAll(database, "SELECT * FROM publication_draft_items WHERE draft_id=?", [draft.draft_id])).map(r => [publicWorkIdOf(r), r.snapshot_sha256]));
    for (const [work, sha] of live) if (work !== workId && mine.get(work) !== sha) return { draft, kind: "foreign" };
    for (const work of mine.keys()) if (!live.has(work)) return { draft, kind: "foreign" };
    if (!mine.has(workId)) return { draft, kind: "without" };
    return { draft, kind: mine.get(workId) === live.get(workId) ? "identical" : "edited" };
  }
  async function closeDraft(actor, draft, key) {
    return withIdempotency(actor, "ARCHIVE_DRAFT", { idempotencyKey: key }, { draftId: draft.draft_id }, async () => {
      await dbRun(database, "UPDATE publication_drafts SET state='ARCHIVED',updated_by=?,updated_at=? WHERE draft_id=? AND state='ACTIVE'", [actorId(actor), now(), draft.draft_id]);
      return { closed: true };
    });
  }
  const activeDraftRow = corpusId => dbGet(database, "SELECT * FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [corpusId]);
  // Снимок читается ДО вычистки, источники записываются в отдельную таблицу: повтор с новым
  // ключом (снимки уже вычищены) всё равно знает, какие файлы дочистить.
  async function purgeWork(actor, corpusId, workId, opts) {
    return withIdempotency(actor, "PURGE_WORK", opts, { corpusId, workId }, async () => {
      const editionRows = await dbAll(database, `SELECT ei.edition_id,ei.title,ei.snapshot_json FROM published_corpus_edition_items ei
        JOIN published_corpus_editions e ON e.edition_id=ei.edition_id WHERE e.corpus_id=? AND ei.public_work_id=?`, [corpusId, workId]);
      const draftRows = (await dbAll(database, `SELECT di.* FROM publication_draft_items di JOIN publication_drafts d ON d.draft_id=di.draft_id WHERE d.corpus_id=?`, [corpusId]))
        .filter(item => publicWorkIdOf(item) === workId);
      const live = [...editionRows, ...draftRows].find(row => row.snapshot_json !== PURGED_SNAPSHOT);
      if (live) {
        const text = ((parseJson(live.snapshot_json).library || {}).texts || [])[0] || {};
        const meta = text.source_meta || {}, archive = meta.publication_archive || {}, media = meta.publication_media || {};
        const hex = value => HEX64.test(String(value || "")) ? String(value) : null;
        await dbRun(database, `INSERT OR IGNORE INTO published_corpus_purge_sources(corpus_id,public_work_id,title,package_sha256,media_sha256,content_root,recorded_at) VALUES(?,?,?,?,?,?,?)`,
          [corpusId, workId, live.title, hex(archive.package_sha256), hex(media.sha256), hex(archive.content_root_sha256), now()]);
      }
      // Corrected lessons: every archive any revision pointed to, and the correction journal and lineage (they hold the text).
      const packages = new Set();
      for (const row of [...editionRows, ...draftRows]) {
        if (row.snapshot_json === PURGED_SNAPSHOT) continue;
        const a = ((((parseJson(row.snapshot_json).library || {}).texts || [])[0] || {}).source_meta || {}).publication_archive || {};
        for (const h of [a.package_sha256, ...(Array.isArray(a.previous_package_sha256s) ? a.previous_package_sha256s : [])]) if (HEX64.test(String(h || ""))) packages.add(String(h));
      }
      for (const h of packages) await dbRun(database, "INSERT OR IGNORE INTO published_corpus_purge_packages(corpus_id,public_work_id,package_sha256) VALUES(?,?,?)", [corpusId, workId, h]);
      const purgedSlug = (await dbGet(database, "SELECT slug FROM published_corpora WHERE corpus_id=?", [corpusId]) || {}).slug;
      if (purgedSlug) {
        await dbRun(database, "UPDATE publication_corrections SET before_text=NULL,after_text=NULL,defect=NULL WHERE slug=? AND public_work_id=?", [purgedSlug, workId]);
        await dbRun(database, "DELETE FROM publication_snapshot_lineage WHERE slug=? AND public_work_id=?", [purgedSlug, workId]);
      await Structural.purgeStructural(database,purgedSlug,workId);
      }
      const current = (await dbGet(database, "SELECT current_edition_id FROM published_corpora WHERE corpus_id=?", [corpusId])).current_edition_id;
      const editions = [...new Set(editionRows.map(r => r.edition_id))].filter(e => e !== current);
      for (const editionId of editions) {
        await dbRun(database, `INSERT OR IGNORE INTO published_corpus_edition_purges(edition_id,public_work_id,corpus_id,purged_by,purged_at) VALUES(?,?,?,?,?)`,
          [editionId, workId, corpusId, actorId(actor), now()]);
        await dbRun(database, `UPDATE published_corpus_edition_items SET snapshot_json=?,title='[deleted]',creator=NULL,public_read_allowed=0,public_stream_allowed=0,package_download_allowed=0
          WHERE edition_id=? AND public_work_id=? AND snapshot_json<>?`, [PURGED_SNAPSHOT, editionId, workId, PURGED_SNAPSHOT]);
      }
      for (const row of draftRows) await dbRun(database, "UPDATE publication_draft_items SET snapshot_json=?,title='[deleted]',creator=NULL WHERE item_id=?", [PURGED_SNAPSHOT, row.item_id]);
      return { corpus_id: corpusId, work_id: workId, editions };
    });
  }
  async function cleanupPurgedFiles(corpusId, workId) {
    const pending = [];
    const remove = async target => { try { await fs.promises.rm(target, { recursive: true, force: true }); } catch (_) { pending.push(target); } };
    // Каталоги всех вычищенных редакций, а не только из этого вызова: повтор дочищает прежние.
    for (const { edition_id } of await dbAll(database, "SELECT edition_id FROM published_corpus_edition_purges WHERE corpus_id=? AND public_work_id=?", [corpusId, workId])) {
      await remove(publicationPath(path.posix.join("published-corpora", corpusId, "editions", edition_id)));
      await remove(publicationPath(path.posix.join("published-corpora", corpusId, edition_id)));
    }
    const source = await dbGet(database, "SELECT * FROM published_corpus_purge_sources WHERE corpus_id=? AND public_work_id=?", [corpusId, workId]) || {};
    const stillUsed = async needle => !!(needle && await dbGet(database, `SELECT 1 ok FROM published_corpus_edition_items WHERE snapshot_json LIKE ? AND snapshot_json<>?
      UNION ALL SELECT 1 FROM publication_draft_items WHERE snapshot_json LIKE ? AND snapshot_json<>? LIMIT 1`, ['%' + needle + '%', PURGED_SNAPSHOT, '%' + needle + '%', PURGED_SNAPSHOT]));
    if (HEX64.test(String(source.package_sha256 || "")) && !await stillUsed(source.package_sha256)) await remove(sourcePath("publication-imports/packages/" + source.package_sha256 + ".zip"));
    for (const { package_sha256: h } of await dbAll(database, "SELECT package_sha256 FROM published_corpus_purge_packages WHERE corpus_id=? AND public_work_id=?", [corpusId, workId]))
      if (HEX64.test(String(h || "")) && h !== source.package_sha256 && !await stillUsed(h)) await remove(sourcePath("publication-imports/packages/" + h + ".zip"));
    if (HEX64.test(String(source.media_sha256 || "")) && !await stillUsed(source.media_sha256)) await remove(sourcePath("publication-imports/media/" + source.media_sha256));
    if (HEX64.test(String(source.content_root || ""))) {
      const dir = sourcePath("publication-imports");
      for (const name of await fs.promises.readdir(dir).catch(() => [])) {
        if (!/^import_[a-f0-9]{24}\.json$/.test(name)) continue;
        const file = path.join(dir, name);
        try { if (JSON.parse(await fs.promises.readFile(file, "utf8")).contentRoot === source.content_root) await remove(file); } catch (_) {}
      }
    }
    return { title: source.title || null, pending: pending.map(p => path.relative(dataDir, p).replace(/\\/g, "/")) };
  }
  // Ссылки на удалённую работу уходят и из черновика, и из опубликованной витрины: иначе
  // followCurrent вернул бы материал на старые места при повторном импорте с тем же workId.
  async function dropMediathequeWork(actor, ref, opts) {
    return withIdempotency(actor, "MEDIATHEQUE_DROP_WORK", opts, { slug: ref.slug, workId: ref.workId }, async () => {
      const without = structure => Mediatheque.command(structure, { type: "reference.forget",
        keys: structure.references.filter(r => r.kind === "public" && r.slug === ref.slug && r.workId === ref.workId).map(Mediatheque.refKey) }, { publicOnly: true });
      const row = await dbGet(database, "SELECT * FROM publication_mediatheque_draft WHERE singleton=1");
      if (row) {
        const structure = without(Mediatheque.validate(parseJson(row.structure_json), { publicOnly: true }));
        const undo = row.undo_json ? canonicalJson(without(Mediatheque.validate(parseJson(row.undo_json), { publicOnly: true }))) : null;
        await dbRun(database, "UPDATE publication_mediatheque_draft SET revision=revision+1,structure_json=?,undo_json=?,updated_by=?,updated_at=? WHERE singleton=1",
          [canonicalJson(structure), undo, actorId(actor), now()]);
      }
      const pointer = await dbGet(database, `SELECT e.* FROM publication_mediatheque_pointer p JOIN publication_mediatheque_editions e ON e.edition_id=p.edition_id WHERE p.singleton=1`);
      if (pointer) {
        const before = Mediatheque.validate(parseJson(pointer.structure_json), { publicOnly: true }), after = without(before);
        if (canonicalJson(after) !== canonicalJson(before)) {
          const json = canonicalJson(after), editionId = id("me_");
          await dbRun(database, `INSERT INTO publication_mediatheque_editions(edition_id,revision,structure_json,sha256,published_by,published_at) VALUES(?,?,?,?,?,?)`,
            [editionId, pointer.revision, json, sha256(json), actorId(actor), now()]);
          await dbRun(database, "UPDATE publication_mediatheque_pointer SET edition_id=? WHERE singleton=1", [editionId]);
        }
      }
      return { dropped: true };
    });
  }
  // Mark only the exact previously linked work after the owner command has made it absent.
  // Keep the reference as a tombstone; old jobs can never transition back to active.
  const markDeletedMediaWork = async (actor, corpus, workId) => {
    // Publication-only installations/fixtures do not have queue and mentor tables.
    if (!await dbGet(database,"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='mentor_tasks'")) return;
    const stamp = now();
    await dbRun(database, `UPDATE media_jobs SET status='owner_deleted',error_code=NULL,error_detail=NULL,
      dot_editor_id=NULL,dot_lease_until=NULL,dot_lease_generation=NULL,
      updated_at=MAX(?,COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ',MAX(media_jobs.updated_at,COALESCE(
        (SELECT MAX(t.updated_at) FROM mentor_tasks t WHERE t.job_id=media_jobs.job_id AND t.audience='public'),
        media_jobs.updated_at)),'+0.001 seconds'),''))
      WHERE published_slug=? AND published_work_id=? AND status IN ('published','withdrawn')
      AND NOT EXISTS(SELECT 1 FROM published_corpora c JOIN published_corpus_edition_items ei
        ON ei.edition_id=c.current_edition_id WHERE c.corpus_id=? AND c.status='PUBLISHED'
        AND ei.public_work_id=? AND ei.public_read_allowed=1)`,
      [stamp, corpus.slug, workId, corpus.corpus_id, workId]);
    await dbRun(database, `UPDATE mentor_tasks SET status='owner_deleted',updated_at=MAX(updated_at,
      (SELECT j.updated_at FROM media_jobs j WHERE j.job_id=mentor_tasks.job_id))
      WHERE audience='public' AND status<>'owner_deleted' AND job_id IN (SELECT job_id FROM media_jobs
        WHERE status='owner_deleted' AND published_slug=? AND published_work_id=?)`, [corpus.slug,workId]);
    // Fence pointer rollback immediately if physical/history cleanup has not finished.
    await dbRun(database, `INSERT OR IGNORE INTO published_corpus_edition_purges
      (edition_id,public_work_id,corpus_id,purged_by,purged_at)
      SELECT ei.edition_id,ei.public_work_id,e.corpus_id,?,? FROM published_corpus_edition_items ei
      JOIN published_corpus_editions e ON e.edition_id=ei.edition_id
      WHERE e.corpus_id=? AND ei.public_work_id=? AND EXISTS(SELECT 1 FROM media_jobs j
        WHERE j.status='owner_deleted' AND j.published_slug=? AND j.published_work_id=?)`,
      [actorId(actor),stamp,corpus.corpus_id,workId,corpus.slug,workId]);
  };
  async function deleteOneMaterial(actor, ref, baseKey, fault) {
    const { corpus, item, workId } = await managedWork(ref);
    const k = step => (baseKey + ":" + workId + ":" + step).slice(0, 200);
    let archived = false;
    const stampDeletion = () => markDeletedMediaWork(actor, corpus, workId);
    if (item) {
      const state = await draftState(corpus, workId);
      if (state.kind === "foreign") fail("DRAFT_VERSION_CONFLICT", 409);
      const count = Number((await dbGet(database, "SELECT COUNT(*) n FROM published_corpus_edition_items WHERE edition_id=?", [corpus.current_edition_id])).n);
      if (count === 1) {
        if (state.draft) await closeDraft(actor, state.draft, k("close-draft"));
        await withdraw(actor, corpus.corpus_id, { reasonCode: "MATERIAL_DELETED" },
          { idempotencyKey: k("withdraw"), beforePointerCommit: stampDeletion });
        archived = true;
      } else {
        // Элемент черновика не удаляется: каскад на append-only факты прав его запрещает.
        // Черновик строится сразу без этой работы; наш незавершённый черновик доводится до публикации.
        if (state.kind === "identical" || state.kind === "edited") await closeDraft(actor, state.draft, k("close-draft"));
        if (state.kind !== "without") await createRevisionDraft(actor, corpus.corpus_id, { idempotencyKey: k("draft") }, workId);
        if (fault === "draft") fail("FAULT_AFTER_DRAFT", 500);
        const draft = await activeDraftRow(corpus.corpus_id);
        await publish(actor, corpus.corpus_id, { expectedVersion: Number(draft.version) },
          { idempotencyKey: k("publish"), [beforeDeletionCommit]: stampDeletion });
      }
      if (fault === "publish") fail("FAULT_AFTER_PUBLISH", 500);
    } else {
      const known = await dbGet(database, `SELECT 1 ok FROM published_corpus_edition_items ei JOIN published_corpus_editions e ON e.edition_id=ei.edition_id
        WHERE e.corpus_id=? AND ei.public_work_id=?`, [corpus.corpus_id, workId]);
      if (!known) fail("MATERIAL_NOT_FOUND", 404);
      await serialize(() => transaction(stampDeletion));
    }
    await purgeWork(actor, corpus.corpus_id, workId, { idempotencyKey: k("purge") });
    const cleaned = await cleanupPurgedFiles(corpus.corpus_id, workId);
    await dropMediathequeWork(actor, { slug: corpus.slug, workId }, { idempotencyKey: k("structure") });
    return { slug: corpus.slug, workId, title: cleaned.title, corpus_archived: archived, cleanup_pending: cleaned.pending };
  }
  // «Добавить материал» копирует архив в черновик корпуса и пишет права ДО последнего окна.
  // Отменённый импорт закрывает этот черновик, если в нём нет ничего, кроме этого архива;
  // иначе архив остаётся в невидимом черновике и блокирует повторный импорт.
  async function discardMediathequePendingImport(actor, input, opts = {}) {
    mediathequeOwner(actor);
    const slug = cleanSlug(input && input.slug), source = String(input && input.sourceWorkId || "");
    if (!/^archive_[a-f0-9]{64}$/.test(source)) fail("PUBLICATION_INPUT_INVALID", 400);
    if (!MANAGED_SLUG.test(slug)) fail("MATERIAL_NOT_MANAGED", 409);
    return withIdempotency(actor, "DISCARD_PENDING_IMPORT", opts, { slug, source }, async () => {
      const corpus = await dbGet(database, "SELECT * FROM published_corpora WHERE slug=?", [slug]);
      if (!corpus) fail("MATERIAL_NOT_FOUND", 404);
      const target = publicWorkIdOf({ source_domain: "MY_TEXTS", source_corpus_id: null, source_work_id: source });
      const live = new Map(corpus.current_edition_id ? (await dbAll(database,
        "SELECT public_work_id,snapshot_sha256 FROM published_corpus_edition_items WHERE edition_id=?", [corpus.current_edition_id])).map(r => [r.public_work_id, r.snapshot_sha256]) : []);
      if (live.has(target)) fail("SOURCE_ALREADY_COPIED", 409);
      const draft = await dbGet(database, "SELECT * FROM publication_drafts WHERE corpus_id=? AND state='ACTIVE'", [corpus.corpus_id]);
      if (!draft) return { corpus_id: corpus.corpus_id, discarded: false };
      const items = await dbAll(database, "SELECT * FROM publication_draft_items WHERE draft_id=?", [draft.draft_id]);
      const extras = items.filter(item => !live.has(publicWorkIdOf(item)));
      const unchangedLive = [...live].every(([work, sha]) => items.some(item => publicWorkIdOf(item) === work && item.snapshot_sha256 === sha));
      if ((draft.based_on_edition_id || null) !== (corpus.current_edition_id || null) || !unchangedLive
          || extras.length !== 1 || extras[0].source_work_id !== source || items.length !== live.size + 1) fail("DRAFT_VERSION_CONFLICT", 409);
      await dbRun(database, "UPDATE publication_drafts SET state='ARCHIVED',updated_by=?,updated_at=? WHERE draft_id=? AND state='ACTIVE'", [actorId(actor), now(), draft.draft_id]);
      return { corpus_id: corpus.corpus_id, discarded: true };
    });
  }
  // dot corpora: a draft that a crashed upload left behind is archived before the next batch (its rows stay as facts).
  async function abandonActiveDraft(actor, corpusId) {
    await corpusForActor(actor, corpusId);
    const r = await dbRun(database, "UPDATE publication_drafts SET state='ARCHIVED',updated_by=?,updated_at=? WHERE corpus_id=? AND state='ACTIVE'", [actorId(actor), now(), corpusId]);
    return { abandoned: r.changes > 0 };
  }
  const deleteMediathequeMaterials = (actor, input, opts = {}) => mediathequeExclusive(async () => {
    mediathequeOwner(actor);
    const base = idemKey(opts.idempotencyKey), items = Array.isArray(input && input.items) ? input.items : [];
    if (!items.length || items.length > 200) fail("PUBLICATION_INPUT_INVALID", 400);
    const out = { deleted: [], failed: [], cleanup_pending: [] };
    for (const ref of items) {
      try {
        const done = await deleteOneMaterial(actor, ref, base, input.faultAfter);
        out.deleted.push({ slug: done.slug, workId: done.workId, title: done.title, corpus_archived: done.corpus_archived });
        for (const p of done.cleanup_pending) out.cleanup_pending.push({ slug: done.slug, workId: done.workId, path: p });
      } catch (error) {
        if (/^FAULT_/.test(error.code || "")) throw error;
        out.failed.push({ slug: String(ref && ref.slug || ""), workId: String(ref && ref.workId || ""), code: String(error.code || "PUBLICATION_FAILED") });
      }
    }
    return out;
  });

  // Меняются только присланные поля: каталог отдаёт описание усечённым, и полная перезапись
  // по предзаполненной форме молча обрезала бы его.
  async function updateDraftWork(actor, corpusId, input, opts) {
    return withIdempotency(actor, "UPDATE_DRAFT_WORK", opts, input, async () => {
      const { draft } = await activeDraft(actor, corpusId, input.expectedVersion);
      const target = (await dbAll(database, "SELECT * FROM publication_draft_items WHERE draft_id=?", [draft.draft_id])).find(item => publicWorkIdOf(item) === input.workId);
      if (!target) fail("MATERIAL_NOT_FOUND", 404);
      const snapshot = parseJson(target.snapshot_json), text = snapshot.library && snapshot.library.texts && snapshot.library.texts[0];
      if (!text) fail("SOURCE_SNAPSHOT_INVALID", 400);
      const f = input.fields, has = key => Object.prototype.hasOwnProperty.call(f, key);
      if (has("title")) text.title = f.title;
      if (has("description")) text.topic = f.description;
      if (has("tags")) { text.tags = f.tags; delete text.tags_json; }
      const video = text.source_meta && text.source_meta.source && text.source_meta.source.audio && text.source_meta.source.audio.video;
      if (has("creator") && video) video.author = f.creator;
      if (has("word_timing")) {
        text.source_meta = text.source_meta && typeof text.source_meta === "object" ? text.source_meta : {};
        if (f.word_timing) text.source_meta.word_timing = f.word_timing; else delete text.source_meta.word_timing;
      }
      const title = has("title") ? f.title : target.title, creator = has("creator") ? (f.creator || null) : target.creator;
      const snapshotJson = canonicalJson(snapshot), snapshotSha = sha256(Buffer.from(snapshotJson, "utf8"));
      await dbRun(database, "UPDATE publication_draft_items SET snapshot_json=?,snapshot_sha256=?,source_hash=?,title=?,creator=? WHERE item_id=?",
        [snapshotJson, snapshotSha, snapshotSha, title, creator, target.item_id]);
      if (has("download")) {
        const rights = await latestRights(target.item_id);
        if (!rights.PUBLIC_READ) fail("RIGHTS_REVIEW_REQUIRED", 409);
        if (!rights.PACKAGE_DOWNLOAD || (rights.PACKAGE_DOWNLOAD.allowed === 1) !== f.download)
          await dbRun(database, `INSERT INTO publication_rights_facts(fact_id,item_id,permission,allowed,basis,asserted_at,asserted_by,created_at) VALUES(?,?,?,?,?,?,?,?)`,
            [id("prf_"), target.item_id, "PACKAGE_DOWNLOAD", f.download ? 1 : 0, rights.PUBLIC_READ.basis, rights.PUBLIC_READ.asserted_at, actorId(actor), now()]);
      }
      const nextVersion = Number(draft.version) + 1;
      await dbRun(database, "UPDATE publication_drafts SET version=?,updated_by=?,updated_at=? WHERE draft_id=?", [nextVersion, actorId(actor), now(), draft.draft_id]);
      return { draft_version: nextVersion, snapshot_sha256: snapshotSha };
    });
  }
  async function updateMediathequeMaterial(actor, input, opts = {}) {
    mediathequeOwner(actor);
    const base = idemKey(opts.idempotencyKey), raw = input && input.fields || {}, has = key => Object.prototype.hasOwnProperty.call(raw, key);
    const fields = {};
    if (has("title")) fields.title = cleanText(raw.title, 500, true);
    if (has("description")) fields.description = cleanText(raw.description, 4000);
    if (has("creator")) fields.creator = cleanText(raw.creator, 200);
    if (has("tags")) {
      const tags = Array.isArray(raw.tags) ? [...new Set(raw.tags.map(tag => cleanText(tag, 240)).filter(Boolean))] : null;
      if (!tags || tags.length > 30 || tags.some(tag => tag.length > 80)) fail("PUBLICATION_INPUT_INVALID", 400);
      fields.tags = tags;
    }
    if (has("download")) { if (typeof raw.download !== "boolean") fail("PUBLICATION_INPUT_INVALID", 400); fields.download = raw.download; }
    if (!Object.keys(fields).length && !has("word_timing")) fail("PUBLICATION_INPUT_INVALID", 400);
    const { corpus, item, workId } = await managedWork(input);
    if (!item) fail("MATERIAL_NOT_FOUND", 404);
    // Mediatheque word sync (spec 2026-12-15): whisper word timing of the card's rows; null takes it away. Checked against
    // the live card's rows; a layer that loses any row in the check is refused, never stored partly.
    if (has("word_timing")) {
      if (raw.word_timing === null) fields.word_timing = null;
      else {
        const rowCount = ((((parseJson(item.snapshot_json) || {}).library || {}).texts || [])[0] || {}).rows?.length || 0;
        const checked = RowWordTiming.validateLayer(raw.word_timing, rowCount);
        if (!checked || checked.rows.length !== (raw.word_timing.rows || []).length) fail("PUBLICATION_INPUT_INVALID", 400);
        fields.word_timing = checked;
      }
    }
    if (item.snapshot_sha256 !== String(input.expectedSnapshotHash || "")) fail("MATERIAL_CHANGED", 409);
    const k = step => (base + ":" + workId + ":" + step).slice(0, 200);
    const state = await draftState(corpus, workId);
    if (state.kind === "foreign" || state.kind === "without") fail("DRAFT_VERSION_CONFLICT", 409);
    if (state.kind === "none") await createRevisionDraft(actor, corpus.corpus_id, { idempotencyKey: k("draft") });
    const draft = await activeDraftRow(corpus.corpus_id);
    const updated = await updateDraftWork(actor, corpus.corpus_id, { workId, expectedVersion: Number(draft.version), fields }, { idempotencyKey: k("update") });
    if (input.faultAfter === "draft") fail("FAULT_AFTER_DRAFT", 500);
    // A card edit leaves the rows as they were: learners' copies follow it in place (no row changes). The lineage
    // goes in before the publish — the new snapshot is cached for a year as soon as it is public.
    if (updated.snapshot_sha256 !== item.snapshot_sha256)
      await dbRun(database, `INSERT OR IGNORE INTO publication_snapshot_lineage(slug,public_work_id,from_sha256,to_sha256,kind,changes_json,created_at) VALUES(?,?,?,?,'TEXT_ONLY','[]',?)`,
        [corpus.slug, workId, item.snapshot_sha256, updated.snapshot_sha256, now()]);
    await publish(actor, corpus.corpus_id, { expectedVersion: updated.draft_version }, { idempotencyKey: k("publish") });
    const fresh = await managedWork(input);
    if (fresh.item && fresh.item.snapshot_sha256 !== item.snapshot_sha256)
      await dbRun(database, `INSERT OR IGNORE INTO publication_snapshot_lineage(slug,public_work_id,from_sha256,to_sha256,kind,changes_json,created_at) VALUES(?,?,?,?,'TEXT_ONLY','[]',?)`,
        [corpus.slug, workId, item.snapshot_sha256, fresh.item.snapshot_sha256, now()]);
    return { slug: corpus.slug, workId, snapshotHash: updated.snapshot_sha256 };
  }
  async function mediathequeMaterialArchive(actor, input) {
    mediathequeOwner(actor);
    const { item, workId } = await managedWork(input);
    if (!item) fail("MATERIAL_NOT_FOUND", 404);
    const meta = (((parseJson(item.snapshot_json).library || {}).texts || [])[0] || {}).source_meta || {};
    const part = input && input.part === "media" ? "media" : "package";
    const media = meta.publication_media || {}, archive = meta.publication_archive || {};
    const sha = part === "media" ? media.sha256 : archive.package_sha256;
    if (!/^[a-f0-9]{64}$/.test(String(sha || ""))) fail("MATERIAL_ARCHIVE_UNAVAILABLE", 404);
    const absolute = sourcePath(part === "media" ? "publication-imports/media/" + sha : "publication-imports/packages/" + sha + ".zip");
    const stat = await fs.promises.stat(absolute).catch(() => null);
    if (!stat || !stat.isFile()) fail("MATERIAL_ARCHIVE_UNAVAILABLE", 404);
    const ext = { "video/mp4": ".mp4", "video/webm": ".webm", "video/quicktime": ".mov", "audio/mpeg": ".mp3", "audio/mp4": ".m4a" }[media.mime] || "";
    return { absolute_path: absolute, filename: workId + (part === "media" ? ext : ".lplp.zip"), mime: part === "media" ? media.mime : "application/zip" };
  }

  // dot-editor corrections (docs/superpowers/specs/2026-12-01-dot-corrections-design.md §6.1–§6.3, §6.6).
  // A batch of row corrections: each corpus gets one revision (one new edition) carrying all of its corrected lessons;
  // every change is journaled; every republished lesson records old → new snapshot for the Reading Room.
  // Journal rows are written before the publish as `pending` and settled after it, so an interrupted batch is
  // reconciled from the live lessons instead of leaving a published change without a journal row.
  const RETRYABLE_CODES = new Set(["DRAFT_VERSION_CONFLICT", "CORRECTION_INTERRUPTED", "CORRECTION_INTERNAL", "MEDIA_PUBLISH_RETRY"]);
  // One queue for everything that edits a Mediatheque corpus draft on dot's behalf: corrections and dot's daily
  // publishing (mediaqueue/dailyPublisher.js uses it too), so their draft steps never interleave.
  let mediathequeChain = Promise.resolve();
  function mediathequeExclusive(fn) { const r = mediathequeChain.then(fn, fn); mediathequeChain = r.catch(() => {}); return r; }
  const CORRECTION_SOURCES = new Set(["dot", "owner"]);
  function correctionInput(input) {
    const b = input && input.batch || {};
    const label = cleanText(b.label, 300, true), reason = cleanText(b.reason || "", 2000);
    const source = CORRECTION_SOURCES.has(b.source) ? b.source : fail("PUBLICATION_INPUT_INVALID", 400);
    const targets = Array.isArray(input && input.targets) ? input.targets : fail("PUBLICATION_INPUT_INVALID", 400);
    if (!targets.length || targets.length > 200) fail("PUBLICATION_INPUT_INVALID", 400);
    let total = 0;
    const out = targets.map(t => {
      const changes = Array.isArray(t && t.changes) ? t.changes : fail("PUBLICATION_INPUT_INVALID", 400);
      total += changes.length;
      return { slug: cleanSlug(t.slug), workId: cleanId(t.workId, "MATERIAL_NOT_FOUND"),
        changes: changes.map(c => ({ order_index: c && c.order_index, field: String(c && c.field || "russian"), expected: c && c.expected, replacement: c && c.replacement,
          defect: c && c.defect != null ? cleanText(c.defect, 1000) : null, start_ms: Number.isInteger(c && c.start_ms) && c.start_ms >= 0 ? c.start_ms : null })) };
    });
    if (total > 5000) fail("PUBLICATION_INPUT_INVALID", 400);
    return { batch: { label, reason, source, rolledBackOf: b.rolledBackOf ? cleanId(b.rolledBackOf, "PUBLICATION_INPUT_INVALID") : null }, targets: out };
  }
  async function correctionResult(batchId) {
    const batch = await dbGet(database, "SELECT * FROM publication_correction_batches WHERE batch_id=?", [batchId]);
    if (!batch) return null;
    const rows = await dbAll(database, "SELECT * FROM publication_corrections WHERE batch_id=? ORDER BY slug,public_work_id,order_index,correction_id", [batchId]);
    const targets = new Map();
    for (const r of rows) {
      const k = r.slug + "\u0000" + r.public_work_id;
      if (!targets.has(k)) targets.set(k, { slug: r.slug, workId: r.public_work_id, snapshotBefore: r.snapshot_before, snapshotAfter: null, results: [] });
      const t = targets.get(k);
      if (r.snapshot_after) t.snapshotAfter = r.snapshot_after;
      t.results.push({ correction_id: r.correction_id, order_index: r.order_index, field: r.field, status: r.status, ...(r.reject_code ? { code: r.reject_code } : {}), before: r.before_text, after: r.after_text });
    }
    return { batch_id: batchId, label: batch.label, source: batch.source, rolled_back_of: batch.rolled_back_of, state: batch.state,
      applied: batch.applied, rejected: batch.rejected, targets: [...targets.values()] };
  }
  // A stored batch is replayed for the same idempotency key only when nothing in it is worth another try.
  async function correctionRetryable(batchId) {
    const b = await dbGet(database, "SELECT state FROM publication_correction_batches WHERE batch_id=?", [batchId]);
    if (!b || b.state !== "done") return true;
    const rows = await dbAll(database, "SELECT reject_code FROM publication_corrections WHERE batch_id=? AND status='rejected'", [batchId]);
    return rows.some(r => RETRYABLE_CODES.has(r.reject_code));
  }
  // Rows left `pending` by an interrupted batch: applied when the live lesson carries their text, otherwise rejected.
  async function reconcilePendingCorrections() {
    // News corrections (wave 2) commit in one transaction and are never pending; they are not reconciled here.
    const rows = await dbAll(database, "SELECT * FROM publication_corrections WHERE status='pending' AND corpus_id NOT IN ('news','news-overview','atlas','benyehuda','personal')");
    const touched = new Set(), lineage = new Map();
    for (const r of rows) {
      touched.add(r.batch_id);
      let live = null;
      try { live = (await managedWork({ slug: r.slug, workId: r.public_work_id })).item; } catch (_) {}
      const liveText = live && live.snapshot_json ? (((parseJson(live.snapshot_json).library || {}).texts || [])[0] || {}) : null;
      // A gloss row is compared by its glosses and expressions; a translation by the row text.
      let same = false;
      if (liveText && r.field === "gloss") {
        const entry = ((liveText.word_gloss_ai_layer || {}).rows || []).find(x => x && x.order_index === r.order_index) || null;
        try { same = RowCorrections.glossCompareText(RowCorrections.glossRecord(entry)) === RowCorrections.glossCompareText(r.after_text); } catch (_) { same = false; }
      } else if (liveText) {
        const row = (liveText.rows || [])[r.order_index];
        same = !!row && String(row.russian == null ? "" : row.russian) === r.after_text;
      }
      if (live && same && live.snapshot_sha256 !== r.snapshot_before) {
        await dbRun(database, "UPDATE publication_corrections SET status='applied',snapshot_after=? WHERE correction_id=?", [live.snapshot_sha256, r.correction_id]);
        // One lineage hop per lesson, carrying every row of it (a hop is keyed by its target snapshot).
        const k = [r.slug, r.public_work_id, r.snapshot_before, live.snapshot_sha256].join("\u0000");
        if (!lineage.has(k)) lineage.set(k, { r, to: live.snapshot_sha256, changes: [] });
        lineage.get(k).changes.push({ order_index: r.order_index, field: r.field || "russian", from: r.before_text, to: r.after_text });
      } else await dbRun(database, "UPDATE publication_corrections SET status='rejected',reject_code='CORRECTION_INTERRUPTED',after_text=NULL WHERE correction_id=?", [r.correction_id]);
    }
    for (const { r, to, changes } of lineage.values())
      await dbRun(database, `INSERT OR IGNORE INTO publication_snapshot_lineage(slug,public_work_id,from_sha256,to_sha256,kind,changes_json,created_at) VALUES(?,?,?,?,'TEXT_ONLY',?,?)`,
        [r.slug, r.public_work_id, r.snapshot_before, to, canonicalJson(changes), now()]);
    for (const b of await dbAll(database, "SELECT batch_id FROM publication_correction_batches WHERE state='pending'")) touched.add(b.batch_id);
    for (const batchId of touched) await settleCorrectionBatch(batchId);
  }
  async function settleCorrectionBatch(batchId) {
    const c = await dbGet(database, `SELECT SUM(status='applied' OR status='rolled_back') a, SUM(status='rejected') r, SUM(status='pending') p FROM publication_corrections WHERE batch_id=?`, [batchId]);
    await dbRun(database, "UPDATE publication_correction_batches SET applied=?,rejected=?,state=? WHERE batch_id=?",
      [Number(c && c.a || 0), Number(c && c.r || 0), Number(c && c.p || 0) ? "pending" : "done", batchId]);
  }
  // The corpus draft is ours to use when there is none, or when a correction batch created it and only lessons of
  // this batch differ from the current edition (an unfinished step of ours). The owner's open draft — any edit,
  // reorder or rights change — is never published by dot.
  async function correctionDraftUsable(corpus, planned) {
    const draft = await activeDraftRow(corpus.corpus_id);
    if (!draft) return { draft: null, usable: true };
    if (draft.based_on_edition_id !== corpus.current_edition_id) return { draft, usable: false };
    const created = await dbAll(database, `SELECT detail_json FROM publication_events WHERE corpus_id=? AND event_type='DRAFT_CREATED' AND idempotency_key LIKE 'corr:%'`, [corpus.corpus_id]);
    if (!created.some(e => Number((parseJson(e.detail_json) || {}).draft_number) === Number(draft.draft_number))) return { draft, usable: false };
    const live = new Map((await dbAll(database, "SELECT public_work_id,snapshot_sha256 FROM published_corpus_edition_items WHERE edition_id=?", [corpus.current_edition_id])).map(r => [r.public_work_id, r.snapshot_sha256]));
    const mine = new Map((await dbAll(database, "SELECT * FROM publication_draft_items WHERE draft_id=?", [draft.draft_id])).map(r => [publicWorkIdOf(r), r.snapshot_sha256]));
    if (live.size !== mine.size) return { draft, usable: false };
    for (const [work, sha] of live) {
      if (!mine.has(work)) return { draft, usable: false };
      if (mine.get(work) !== sha && planned.get(work) !== mine.get(work)) return { draft, usable: false };
    }
    return { draft, usable: true };
  }
  // Same-work video revisions do not use archive content root as a new work id.
  // Non-public, detached (hidden from the shelf), purged and local-media works
  // fail closed. Never read or adopt an unrelated draft.
  async function revisionLive(input) {
    const { corpus, item, workId } = await managedWork(input);
    if (!item || corpus.status !== "PUBLISHED" || Number(item.public_read_allowed) !== 1 ||
        await dbGet(database, "SELECT 1 ok FROM published_corpus_edition_purges WHERE corpus_id=? AND public_work_id=?", [corpus.corpus_id, workId]))
      fail("MATERIAL_NOT_FOUND", 404);
    const shelf = await getPublicMediatheque();
    const key = Mediatheque.refKey({kind:"public",slug:corpus.slug,workId,snapshotHash:item.snapshot_sha256});
    if (![...shelf.structure.categories, ...shelf.structure.collections].some(group => group.items.includes(key)))
      fail("MATERIAL_NOT_FOUND", 404);
    if (!HEX64.test(String(input.expectedSnapshotHash || "")) || item.snapshot_sha256 !== input.expectedSnapshotHash)
      fail("MATERIAL_CHANGED", 409);
    return { corpus, item, workId };
  }
  async function revisionArchive(packageSha) {
    if (!HEX64.test(String(packageSha || ""))) fail("MATERIAL_ARCHIVE_UNAVAILABLE", 409);
    const file = sourcePath("publication-imports/packages/" + packageSha + ".zip");
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size > 48 * 1024 * 1024) fail("MATERIAL_ARCHIVE_UNAVAILABLE", 409);
    const bytes = await fs.promises.readFile(file);
    if (sha256(bytes) !== packageSha) fail("MATERIAL_ARCHIVE_UNAVAILABLE", 409);
    return bytes;
  }
  async function revisionSource(input) {
    const live = await revisionLive(input);
    const snapshot = parseJson(live.item.snapshot_json), text = snapshot?.library?.texts?.[0];
    const meta = text?.source_meta, pkg = meta?.publication_archive;
    const playback = meta?.playback_source && PlaybackSource.selected(meta.playback_source);
    if (snapshot?.library?.texts?.length !== 1 || !playback?.source || playback.source.kind !== "youtube" || meta.publication_media)
      fail("MATERIAL_SOURCE_MISMATCH", 409);
    const archiveBytes = await revisionArchive(pkg?.package_sha256);
    const source = await MaterialArchive.inspectArchive(archiveBytes, { mode: "youtube", youtubeUrl: playback.source.url, fallbackTime: playback.created_at || "1970-01-01T00:00:00.000Z" });
    if (!HEX64.test(String(source.rawSource?.captionSha || "")) || source.videoId !== playback.source.video_id ||
        source.contentRoot !== pkg?.content_root_sha256 || source.expectedMedia?.sha256 == null)
      fail("MATERIAL_SOURCE_MISMATCH", 409);
    return { ...live, snapshot, text, meta, pkg, playback, source, archiveBytes };
  }
  async function readMediathequeRevision(actor, input) {
    mediathequeOwner(actor);
    const r = await revisionSource(input);
    return { slug:r.corpus.slug, workId:r.workId, editionId:r.corpus.current_edition_id, snapshotHash:r.item.snapshot_sha256,
      snapshot:r.snapshot, archiveBytes:r.archiveBytes, videoId:r.source.videoId, youtubeUrl:r.playback.source.url,
      audioSha:r.source.expectedMedia.sha256, asrSha:r.source.rawSource.asrSha || null };
  }
  async function prepareMediathequeRevision(actor, input, bytes, evidence) {
    mediathequeOwner(actor);
    if (!Buffer.isBuffer(bytes) || !bytes.length || bytes.length > 48 * 1024 * 1024) fail("MATERIAL_ARCHIVE_INVALID",400);
    const r = await revisionSource(input);
    if (!HEX64.test(String(evidence?.asrSha || "")) || evidence.audioSha !== r.source.expectedMedia.sha256 ||
        (r.source.rawSource.asrSha && r.source.rawSource.asrSha !== evidence.asrSha) ||
        typeof evidence.verifyAsrSegments !== "function" || typeof evidence.validateCandidate !== "function")
      fail("MATERIAL_ASR_REVISION_MISMATCH",409);
    let historical, historicText;
    if (evidence.historicalOrigin) {
      const h = evidence.historicalOrigin;
      if (!HEX64.test(String(h.snapshotHash || "")) || h.editionId === r.corpus.current_edition_id) fail("MATERIAL_REVISION_ORIGIN_INVALID",409);
      historical = await dbGet(database,`SELECT ei.snapshot_json FROM published_corpus_edition_items ei
        JOIN published_corpus_editions ed ON ed.edition_id=ei.edition_id
        WHERE ed.corpus_id=? AND ei.edition_id=? AND ei.public_work_id=? AND ei.snapshot_sha256=? AND ei.public_read_allowed=1
        AND NOT EXISTS(SELECT 1 FROM published_corpus_edition_purges p WHERE p.edition_id=ei.edition_id AND p.public_work_id=ei.public_work_id)`,
        [r.corpus.corpus_id,h.editionId,r.workId,h.snapshotHash]);
      historicText = historical && parseJson(historical.snapshot_json)?.library?.texts?.[0];
      if (!historicText || sha256(bytes)!==historicText.source_meta?.publication_archive?.package_sha256)
        fail("MATERIAL_REVISION_ORIGIN_INVALID",409);
    }
    const parsed = await MaterialArchive.inspectArchive(bytes, { mode:"youtube", youtubeUrl:r.playback.source.url,
      fallbackTime:r.playback.created_at || "1970-01-01T00:00:00.000Z", expectedAsrSha:evidence.asrSha, expectedAudioSha:evidence.audioSha,
      verifyAsrSegments:evidence.verifyAsrSegments, asrWords:evidence.asrWords, recoveredWords:evidence.recoveredWords, allowLegacyAsrProvenance:!!historical });
    const newText = historicText || parsed.snapshot.library.texts[0], newMeta = newText.source_meta, selected = PlaybackSource.selected(newMeta.playback_source);
    if (parsed.rawSource.captionSha !== r.source.rawSource.captionSha || parsed.videoId !== r.source.videoId ||
        selected.offset_ms !== r.playback.offset_ms)
      fail("MATERIAL_ASR_REVISION_MISMATCH",409);
    if (parsed.rowCount > 1000 || parsed.wordGlossRows !== parsed.rowCount || parsed.wordGlossRejected ||
        newText.rows.some(row => ["hebrew_plain","hebrew_niqqud","translit","translit_ru","russian"].some(k => !row[k]?.trim())))
      fail("MATERIAL_MENTOR_INCOMPLETE",409);
    if (historical) {
      const storedFields = text => text.rows.map(row=>["hebrew_plain","hebrew_niqqud","translit","translit_ru","russian"].map(k=>row[k]));
      if (canonicalJson(storedFields(newText))!==canonicalJson(storedFields(parsed.snapshot.library.texts[0])) ||
          canonicalJson(newText.word_gloss_ai_layer)!==canonicalJson(parsed.snapshot.library.texts[0].word_gloss_ai_layer))
        fail("MATERIAL_REVISION_ORIGIN_INVALID",409);
    }
    const candidateQuality = await evidence.validateCandidate(historical?{...parsed,snapshot:parseJson(historical.snapshot_json)}:parsed,r.snapshot);
    if (candidateQuality === false || (candidateQuality != null && typeof candidateQuality !== "object")) fail("MATERIAL_REVISION_VALIDATION_REQUIRED",409);
    const packageSha = sha256(parsed.packageBytes);
    const rollbackPackages = Array.isArray(r.pkg.previous_package_sha256s) ? r.pkg.previous_package_sha256s.filter(h=>HEX64.test(String(h))) : [];
    const meta = { ...r.meta, structural_rows_v1:true, structural_parent_sha256:r.item.snapshot_sha256, source:{...r.meta.source, audio:newMeta.source.audio}, playback_source:newMeta.playback_source,
      publication_archive:{...newMeta.publication_archive,previous_package_sha256s:[...new Set([...rollbackPackages,r.pkg.package_sha256])].slice(-50)} };
    if (r.meta.source?.audio?.video?.author) meta.source.audio.video.author = r.meta.source.audio.video.author;
    for (const k of ["word_timing","word_timing_excluded_rows"]) {
      if (Object.hasOwn(newMeta,k)) meta[k] = newMeta[k];
      else delete meta[k];
    }
    const snapshot = sanitizeSnapshot({...r.snapshot,library:{...r.snapshot.library,texts:[{...r.text,source_text:newText.rows.map(row=>row.hebrew_plain).join("\n"),rows:newText.rows,
      table_model_meta:newText.table_model_meta, word_gloss_ai_layer:newText.word_gloss_ai_layer,source_meta:meta}]}});
    if (evidence.capturePreview) await evidence.capturePreview({before:r.snapshot,after:snapshot});
    const snapshotJson = canonicalJson(snapshot), nextSnapshotHash = sha256(Buffer.from(snapshotJson,"utf8"));
    const summary = { slug:r.corpus.slug, workId:r.workId, editionId:r.corpus.current_edition_id,
      snapshotHash:r.item.snapshot_sha256, nextSnapshotHash, packageSha, beforeRows:r.text.rows.length,
      afterRows:parsed.rowCount, quality:{...candidateQuality,rows:parsed.rowCount,context:parsed.wordGlossRows,word_timing:parsed.wordTimingRows} };
    const previewHash = requestHash({ summary, archiveSha:sha256(bytes), asrSha:evidence.asrSha, historicalOrigin:evidence.historicalOrigin||null });
    return { r, summary:{...summary,previewHash}, snapshot, snapshotJson, packageBytes:parsed.packageBytes };
  }
  async function previewMediathequeRevision(actor, input, bytes, evidence) {
    return (await prepareMediathequeRevision(actor,input,bytes,evidence)).summary;
  }
  async function applyMediathequeRevision(actor, input, bytes, evidence, opts = {}) {
    mediathequeOwner(actor);
    const key = idemKey(opts.idempotencyKey);
    if (!HEX64.test(String(input?.expectedPreviewHash || "")) || !Buffer.isBuffer(bytes) || bytes.length > 48 * 1024 * 1024)
      fail("PUBLICATION_INPUT_INVALID",400);
    const req = { slug:input.slug, workId:input.workId, expectedSnapshotHash:input.expectedSnapshotHash,
      expectedPreviewHash:input.expectedPreviewHash, archiveSha:sha256(bytes) };
    const hash = requestHash({...req,historicalOrigin:evidence?.historicalOrigin||null}), nestedKey = step => "video-revision:" + requestHash({actor:actorId(actor),key,step});
    return mediathequeExclusive(async () => {
      const existing = await existingIdempotency(actor,"VIDEO_WORK_REVISION",key,hash);
      if (existing) {
        await revisionLive({...input,expectedSnapshotHash:existing.snapshotHash});
        return {...existing,repeat:true};
      }
      const p = await prepareMediathequeRevision(actor,input,bytes,evidence);
      const {r,summary} = p, corpusId = r.corpus.corpus_id;
      if (summary.previewHash !== input.expectedPreviewHash) fail("MATERIAL_CHANGED",409);
      const lineage = await (evidence.buildContinuity || Structural.buildContinuity)({before:r.snapshot,after:p.snapshot,
        fromSnapshotHash:summary.snapshotHash,toSnapshotHash:summary.nextSnapshotHash});
      if (!lineage || typeof lineage.persist !== "function") fail("MATERIAL_REVISION_CONTINUITY_REQUIRED",409);
      // Immutable archive storage; new snapshot may reference this file only after complete write.
      const dir = sourcePath("publication-imports/packages");
      await fs.promises.mkdir(dir,{recursive:true});
      await fs.promises.writeFile(path.join(dir,summary.packageSha+".zip"),p.packageBytes,{flag:"wx"}).catch(error=>{if(error.code!=="EEXIST")throw error;});
      await revisionArchive(summary.packageSha);
      const created = await createRevisionDraft(actor,corpusId,{idempotencyKey:nestedKey("draft")});
      try {
        const stage = await withIdempotency(actor,"STAGE_VIDEO_WORK_REVISION",{idempotencyKey:nestedKey("stage")},req,async () => {
        const current = await revisionLive(input);
        if (current.corpus.current_edition_id !== summary.editionId) fail("DRAFT_VERSION_CONFLICT",409);
        const {draft} = await activeDraft(actor,corpusId,1);
        if (draft.draft_id !== created.draft_id || draft.based_on_edition_id !== summary.editionId) fail("DRAFT_VERSION_CONFLICT",409);
        const target = (await dbAll(database,"SELECT * FROM publication_draft_items WHERE draft_id=?",[draft.draft_id])).find(row=>publicWorkIdOf(row)===r.workId);
        if (!target || target.snapshot_sha256!==summary.snapshotHash) fail("DRAFT_VERSION_CONFLICT",409);
        await dbRun(database,"UPDATE publication_draft_items SET snapshot_json=?,snapshot_sha256=? WHERE item_id=? AND snapshot_sha256=?",
          [p.snapshotJson,summary.nextSnapshotHash,target.item_id,summary.snapshotHash]);
        const bumped = await dbRun(database,"UPDATE publication_drafts SET version=2,updated_at=?,updated_by=? WHERE draft_id=? AND version=1",
          [now(),actorId(actor),draft.draft_id]);
        const staged = await dbGet(database,"SELECT snapshot_sha256 FROM publication_draft_items WHERE item_id=?",[target.item_id]);
        if (staged?.snapshot_sha256!==summary.nextSnapshotHash || bumped.changes!==1) fail("DRAFT_VERSION_CONFLICT",409);
        return { draftId:draft.draft_id, version:2 };
      });
      await publish(actor,corpusId,{expectedVersion:stage.version},{idempotencyKey:nestedKey("publish"),revisionStageKey:nestedKey("stage"),
        revisionCommit:async(transactionDb,receipt,priorCorpus) => {
          if (priorCorpus.status!=="PUBLISHED" || priorCorpus.current_edition_id!==summary.editionId) fail("MATERIAL_CHANGED",409);
          const live = await revisionLive({...input,expectedSnapshotHash:summary.nextSnapshotHash});
          if (live.corpus.current_edition_id!==receipt.edition_id) fail("MATERIAL_CHANGED",409);
          await lineage.persist(transactionDb,{slug:summary.slug,workId:r.workId,fromSnapshotHash:summary.snapshotHash,toSnapshotHash:summary.nextSnapshotHash});
          const out = {slug:summary.slug,workId:r.workId,editionId:receipt.edition_id,previousEditionId:summary.editionId,
            snapshotHash:summary.nextSnapshotHash,previousSnapshotHash:summary.snapshotHash,packageSha:summary.packageSha};
          if (opts.beforeCommit) await opts.beforeCommit(transactionDb,out);
          await saveIdempotency(actor,"VIDEO_WORK_REVISION",key,hash,out);
        }
      });
        return existingIdempotency(actor,"VIDEO_WORK_REVISION",key,hash);
      } catch (error) {
        // A rejected approval must not leave its draft queued for an unrelated
        // publisher. Do not touch a draft another operation has since edited.
        await serialize(() => transaction(async () => {
          const draft = await activeDraftRow(corpusId);
          if (draft?.draft_id !== created.draft_id || ![1,2].includes(Number(draft.version))) return;
          const mine = await existingIdempotency(actor,"STAGE_VIDEO_WORK_REVISION",nestedKey("stage"),requestHash(req));
          if (Number(draft.version)===2 && mine?.draftId!==draft.draft_id) return;
          await dbRun(database,"UPDATE publication_drafts SET state='ARCHIVED',updated_at=?,updated_by=? WHERE draft_id=? AND state='ACTIVE' AND version=?",
            [now(),actorId(actor),draft.draft_id,draft.version]);
          await dbRun(database,`DELETE FROM publication_idempotency WHERE actor_user_id=? AND
            ((operation='CREATE_REVISION_DRAFT' AND idempotency_key=?) OR (operation='STAGE_VIDEO_WORK_REVISION' AND idempotency_key=?))`,
            [actorId(actor),nestedKey("draft"),nestedKey("stage")]);
        })).catch(()=>{});
        throw error;
      }
    });
  }


  async function correctMediathequeRows(actor, input, opts = {}) {
    mediathequeOwner(actor);
    const base = idemKey(opts.idempotencyKey);
    const req = correctionInput(input);
    return mediathequeExclusive(async () => {
      await reconcilePendingCorrections();
      let batchId = null;
      for (let attempt = 0; attempt < 50 && !batchId; attempt++) {
        const candidate = "pcb_" + sha256(actorId(actor) + "\u0000" + base + (attempt ? "\u0000" + attempt : "")).slice(0, 24);
        const prior = await correctionResult(candidate);
        if (!prior) batchId = candidate;
        else if (!await correctionRetryable(candidate)) return prior;
      }
      if (!batchId) fail("IDEMPOTENCY_CONFLICT", 409);
      const at = now();
      await dbRun(database, `INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,rolled_back_of,applied,rejected,state,created_at) VALUES(?,?,?,?,?,?,0,0,'pending',?)`,
        [batchId, req.batch.label, req.batch.reason, opts.actorLabel ? String(opts.actorLabel).slice(0, 160) : actorId(actor), req.batch.source, req.batch.rolledBackOf, at]);
      const journal = async (t, corpusId, c, status, code, before, after, snapBefore, snapAfter = null) => {
        const cid = id("pcr_");
        await dbRun(database, `INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,start_ms,status,reject_code,snapshot_before,snapshot_after,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [cid, batchId, corpusId, t.slug, t.workId, Number.isInteger(c.order_index) && c.order_index >= 0 ? c.order_index : 0,
          String(c.field || "russian").slice(0, 40), before, after, c.defect, c.start_ms, status, code || null, snapBefore || null, snapAfter, at]);
        return cid;
      };
      const byCorpus = new Map();
      for (const t of req.targets) {
        let ref;
        try { ref = await managedWork({ slug: t.slug, workId: t.workId }, { allowDot: true }); } catch (e) { ref = { error: e.code || "MATERIAL_NOT_FOUND" }; }
        if (ref.error || !ref.item || Number(ref.item.snapshot_purged) === 1) {
          for (const c of t.changes) await journal(t, ref.corpus ? ref.corpus.corpus_id : "", c, "rejected", ref.error || "MATERIAL_NOT_FOUND", null, null, null);
          continue;
        }
        const k = ref.corpus.corpus_id;
        if (!byCorpus.has(k)) byCorpus.set(k, { corpus: ref.corpus, works: [] });
        byCorpus.get(k).works.push({ t, item: ref.item });
      }
      for (const { corpus, works } of byCorpus.values()) {
        const k = step => ("corr:" + batchId + ":" + corpus.corpus_id + ":" + step).slice(0, 200);
        const planned = new Map(), changing = [];
        // 1. Each lesson on its own: corrected snapshot and re-packed archive; a lesson that fails is rejected alone.
        for (const w of works) {
          let prepared = null, code = null, results = null;
          try {
            const r = RowCorrections.applyRowChanges(parseJson(w.item.snapshot_json), w.t.changes, { allowRemove: !!req.batch.rolledBackOf });
            results = r.results;
            const applied = results.filter(x => x.status === "applied");
            if (applied.length) {
              const meta = r.snapshot.library.texts[0].source_meta || {}, archive = meta.publication_archive || {};
              if (HEX64.test(String(archive.package_sha256 || ""))) {
                const oldBytes = await fs.promises.readFile(sourcePath("publication-imports/packages/" + archive.package_sha256 + ".zip")).catch(() => null);
                if (!oldBytes) code = "MATERIAL_ARCHIVE_UNAVAILABLE";
                else {
                  const glossChanged = applied.some(x => x.field === "gloss");
                  // A corrected «В контексте (ИИ)» row: the archive carries the lesson's corrected layer as it is in the snapshot.
                  const patched = await RowCorrections.patchPackage(oldBytes, applied.filter(x => x.field !== "gloss").map(x => ({ order_index: x.order_index, ru: x.after })),
                    glossChanged ? { glossLayer: r.snapshot.library.texts[0].word_gloss_ai_layer || null } : {});
                  await fs.promises.mkdir(sourcePath("publication-imports/packages"), { recursive: true });
                  await fs.promises.writeFile(sourcePath("publication-imports/packages/" + patched.sha256 + ".zip"), patched.bytes, { flag: "wx" }).catch(e => { if (e.code !== "EEXIST") throw e; });
                  const previous = Array.isArray(archive.previous_package_sha256s) ? archive.previous_package_sha256s.filter(h => HEX64.test(String(h))) : [];
                  meta.publication_archive = { ...archive, package_sha256: patched.sha256, previous_package_sha256s: [...previous, archive.package_sha256].slice(-50) };
                }
              }
              const snapshotJson = canonicalJson(r.snapshot);
              if (!code) prepared = { snapshotJson, snapshotSha: sha256(Buffer.from(snapshotJson, "utf8")), applied };
            }
          } catch (e) { code = e && e.code ? String(e.code).slice(0, 80) : "CORRECTION_INTERNAL"; }
          const rowIds = [];
          for (let i = 0; i < w.t.changes.length; i++) {
            const c = w.t.changes[i], r = results ? results[i] : { status: "rejected", before: null };
            const failed = code && (!results || r.status === "applied");
            const status = failed ? "rejected" : r.status === "applied" ? "pending" : r.status;
            rowIds.push(await journal(w.t, corpus.corpus_id, c, status, failed ? code : r.code, r.before, status === "pending" ? r.after : null, w.item.snapshot_sha256));
          }
          if (prepared) { planned.set(w.t.workId, prepared.snapshotSha); changing.push({ w, prepared, rowIds: rowIds.filter((_, i) => results[i].status === "applied") }); }
        }
        if (!changing.length) continue;
        // 2. One revision for the corpus. Any failure here rejects this corpus's pending rows with its code.
        const settle = async (status, code, after = new Map()) => {
          for (const p of changing) for (const cid of p.rowIds)
            await dbRun(database, status === "applied"
              ? "UPDATE publication_corrections SET status='applied',snapshot_after=? WHERE correction_id=? AND status='pending'"
              : "UPDATE publication_corrections SET status='rejected',reject_code=?,after_text=NULL WHERE correction_id=? AND status='pending'",
            [status === "applied" ? after.get(p.w.t.workId) : code, cid]);
        };
        let published = false;
        try {
          const state = await correctionDraftUsable(corpus, planned);
          if (!state.usable) { await settle("rejected", "DRAFT_VERSION_CONFLICT"); continue; }
          if (!state.draft) await createRevisionDraft(actor, corpus.corpus_id, { idempotencyKey: k("draft") });
          const draft = await activeDraftRow(corpus.corpus_id);
          const items = await dbAll(database, "SELECT * FROM publication_draft_items WHERE draft_id=?", [draft.draft_id]);
          for (const p of changing) {
            const target = items.find(i => publicWorkIdOf(i) === p.w.t.workId);
            if (!target) fail("MATERIAL_NOT_FOUND", 404);
            if (target.snapshot_sha256 !== p.prepared.snapshotSha)
              await dbRun(database, "UPDATE publication_draft_items SET snapshot_json=?,snapshot_sha256=?,source_hash=? WHERE item_id=?", [p.prepared.snapshotJson, p.prepared.snapshotSha, p.prepared.snapshotSha, target.item_id]);
          }
          const nextVersion = Number(draft.version) + 1;
          const bumped = await dbRun(database, "UPDATE publication_drafts SET version=?,updated_by=?,updated_at=? WHERE draft_id=? AND version=?", [nextVersion, actorId(actor), now(), draft.draft_id, draft.version]);
          if (!bumped || bumped.changes !== 1) fail("DRAFT_VERSION_CONFLICT", 409);
          // The lineage goes in before the publish: the new snapshot is cached for a year as soon as it is public.
          for (const p of changing) await dbRun(database, `INSERT OR IGNORE INTO publication_snapshot_lineage(slug,public_work_id,from_sha256,to_sha256,kind,changes_json,created_at) VALUES(?,?,?,?,'TEXT_ONLY',?,?)`,
            [corpus.slug, p.w.t.workId, p.w.item.snapshot_sha256, p.prepared.snapshotSha, canonicalJson(p.prepared.applied.map(r => ({ order_index: r.order_index, field: r.field || "russian", from: r.before, to: r.after }))), at]);
          await publish(actor, corpus.corpus_id, { expectedVersion: nextVersion }, { idempotencyKey: k("publish") });
          published = true;
          const fresh = await dbGet(database, "SELECT current_edition_id FROM published_corpora WHERE corpus_id=?", [corpus.corpus_id]);
          const after = new Map((await dbAll(database, "SELECT public_work_id,snapshot_sha256 FROM published_corpus_edition_items WHERE edition_id=?", [fresh.current_edition_id])).map(r => [r.public_work_id, r.snapshot_sha256]));
          for (const p of changing) {
            const live = after.get(p.w.t.workId);
            if (live && live !== p.prepared.snapshotSha)
              await dbRun(database, `INSERT OR IGNORE INTO publication_snapshot_lineage(slug,public_work_id,from_sha256,to_sha256,kind,changes_json,created_at) VALUES(?,?,?,?,'TEXT_ONLY',?,?)`,
                [corpus.slug, p.w.t.workId, p.w.item.snapshot_sha256, live, canonicalJson(p.prepared.applied.map(r => ({ order_index: r.order_index, field: r.field || "russian", from: r.before, to: r.after }))), at]);
          }
          await settle("applied", null, after);
        } catch (e) {
          // Published but not settled: the rows stay pending and are reconciled from the live lesson.
          if (published) { await reconcilePendingCorrections(); continue; }
          await settle("rejected", e && e.code ? String(e.code).slice(0, 80) : "CORRECTION_INTERNAL");
        }
      }
      await settleCorrectionBatch(batchId);
      return correctionResult(batchId);
    });
  }
  // Rollback = the reverse corrections applied as a new batch (history is only appended). The same "expected" rule
  // holds: a row changed again after the correction keeps its later text and its rollback is rejected.
  async function rollbackCorrections(actor, input, opts = {}) {
    mediathequeOwner(actor);
    const batchId = input && input.batchId ? cleanId(input.batchId, "CORRECTION_NOT_FOUND") : null;
    const correctionId = input && input.correctionId ? cleanId(input.correctionId, "CORRECTION_NOT_FOUND") : null;
    if (!batchId === !correctionId) fail("PUBLICATION_INPUT_INVALID", 400);
    const rows = batchId
      ? await dbAll(database, "SELECT * FROM publication_corrections WHERE batch_id=? AND status='applied' ORDER BY slug,public_work_id,order_index", [batchId])
      : await dbAll(database, "SELECT * FROM publication_corrections WHERE correction_id=? AND status='applied'", [correctionId]);
    if (!rows.length) fail("CORRECTION_NOT_FOUND", 404);
    const origin = await dbGet(database, "SELECT * FROM publication_correction_batches WHERE batch_id=?", [rows[0].batch_id]);
    const targets = new Map();
    for (const r of rows) {
      const k = r.slug + "\u0000" + r.public_work_id;
      if (!targets.has(k)) targets.set(k, { slug: r.slug, workId: r.public_work_id, changes: [] });
      targets.get(k).changes.push({ order_index: r.order_index, field: r.field, expected: r.after_text, replacement: r.before_text, defect: "rollback " + r.correction_id, start_ms: r.start_ms });
    }
    const source = opts.source === "dot" ? "dot" : "owner";
    const result = await correctMediathequeRows(actor, { batch: { label: ("Откат: " + origin.label).slice(0, 300), reason: correctionId ? "correction " + correctionId : "batch " + origin.batch_id,
      source, rolledBackOf: origin.batch_id }, targets: [...targets.values()] }, { idempotencyKey: opts.idempotencyKey, actorLabel: opts.actorLabel });
    for (const t of result.targets) for (const r of t.results) {
      if (r.status !== "applied" && r.status !== "noop") continue;
      const original = rows.find(x => x.slug === t.slug && x.public_work_id === t.workId && x.order_index === r.order_index && x.field === r.field);
      if (original) await dbRun(database, "UPDATE publication_corrections SET status='rolled_back',rolled_back_by=? WHERE correction_id=? AND status='applied'", [result.batch_id, original.correction_id]);
    }
    return result;
  }
  // The journal for the owner's screen and dot: newest batches first, each with its rows.
  async function listCorrectionBatches({ limit = 30, batchId = null, before = null } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 30));
    const batches = batchId
      ? await dbAll(database, "SELECT * FROM publication_correction_batches WHERE batch_id=?", [cleanId(batchId, "CORRECTION_NOT_FOUND")])
      : before
        ? await dbAll(database, `SELECT * FROM publication_correction_batches
          WHERE (created_at, rowid) < (SELECT created_at, rowid FROM publication_correction_batches WHERE batch_id=?)
          ORDER BY created_at DESC, rowid DESC LIMIT ?`, [cleanId(before, "CORRECTION_NOT_FOUND"), n])
        : await dbAll(database, "SELECT * FROM publication_correction_batches ORDER BY created_at DESC, rowid DESC LIMIT ?", [n]);
    const out = [];
    for (const b of batches) {
      const rows = await dbAll(database, `SELECT correction_id,slug,public_work_id,order_index,field,before_text,after_text,defect,start_ms,status,reject_code,rolled_back_by,snapshot_after
        FROM publication_corrections WHERE batch_id=? ORDER BY slug,public_work_id,order_index`, [b.batch_id]);
      const rolledBack = rows.filter(r => r.status === "rolled_back").length;
      out.push({ batch_id: b.batch_id, label: b.label, reason: b.reason, source: b.source, actor: b.actor_id, rolled_back_of: b.rolled_back_of, state: b.state,
        applied: b.applied, rejected: b.rejected, rolled_back: rolledBack, created_at: b.created_at, corrections: rows });
    }
    return out;
  }

  return {
    grantPublisher, createCorpus, copyGroupCorpusItems, copyMyTextItems, reorderDraftItems, applyRightsPreset,
    validateDraft, publish, createRevisionDraft, getPublisherCorpus, listPublisherCorpora,
    listPublicCorpora, getPublicCorpus, getPublicLearningIndex, prewarmPublicLearningIndexes, getPublicWork, getPublicAsset, getPublicPackage, prunePackages,
    withdraw, restore, rollback,
    getMediathequeDraft, getPublicMediatheque, searchSpokenExamples, saveMediathequeDraft, undoMediathequeDraft, repairMediathequeDraft, publishMediatheque, rollbackMediatheque,
    prepareMediathequeArchive, attachMediathequeMedia, copyMediathequeArchive, abandonActiveDraft,
    publishMediathequeDailyAddition, publishMentorAddition, withdrawMediathequeDailyItem, placeMediathequeItem, sweepMediathequeDaily,
    recordMaterialRights: (actor,corpusId,input,opts)=>applyRightsPreset(actor,corpusId,input,opts,true),
    deleteMediathequeMaterials, discardMediathequePendingImport, updateMediathequeMaterial, mediathequeMaterialArchive,
    correctMediathequeRows, rollbackCorrections, listCorrectionBatches, mediathequeExclusive,
    readMediathequeRevision, previewMediathequeRevision, applyMediathequeRevision,
    // dot corpora (K2): a material deleted by the owner 30 days ago is erased from every edition of its volume.
    purgeDotWork: async (actor, corpusId, workId, opts) => { mediathequeOwner(actor); await purgeWork(actor, corpusId, workId, opts); return cleanupPurgedFiles(corpusId, workId); },
  };
}

let singleton = null;
function singletonRepo() {
  if (!singleton) {
    const db=getDb();
    const filename=db.filename;
    const searchIndex=filename && filename!==':memory:' && require('node:module').isBuiltin('node:sqlite')
      ? require('./publicSearchIndex').createPublicSearchIndex({filename,dataDir:DATA_DIR}) : null;
    singleton=createPublicationRepo({db,searchIndex});
  }
  return singleton;
}

module.exports = {
  createPublicationRepo,
  getPublicationRepo: singletonRepo,
  sanitizeSnapshot,
  canonicalJson,
  DAILY_VIDEO,
};
