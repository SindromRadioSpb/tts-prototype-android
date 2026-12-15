"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const sqlite3 = require("sqlite3");
const AdmZip = require("adm-zip");

const { ROOT, UP, DOWN, REPO, sha256, exec, run, get, all, close, openDatabase, writeExact, buildFixture, sourceFingerprint, prepareDraft } = require("./helpers/publicationDomainFixture.cjs");

test("I1 red contract files exist", () => {
  assert.ok(fs.existsSync(UP), "063 publication migration is missing");
  assert.ok(fs.existsSync(DOWN), "063 down migration is missing");
  assert.ok(fs.existsSync(REPO), "single publication repository is missing");
});

test('YouTube-only publication keeps hash-covered source and needs no original video asset',async()=>{
  const fixture=await buildFixture();
  try{
    const P=require('../public/js/playback-source'),record=P.append(null,{url:'https://www.youtube.com/watch?v=iG9CE55wbtY'},{now:'2026-09-09T00:00:00Z'});
    const created=await fixture.repo.createCorpus(fixture.owner,{slug:'youtube-study',title:'YouTube study fixture'},{idempotencyKey:'youtube-create'});
    const copied=await fixture.repo.copyMyTextItems(fixture.owner,created.corpus_id,{expectedVersion:created.draft_version,items:[{
      sourceWorkId:'youtube-study',title:'Video and text',expectedAudioCount:0,
      snapshot:{library:{texts:[{text_key:'youtube-study',source_meta:{playback_source:record,learning_material_task:{id:'private'},apiKey:'secret'},rows:[{order_index:0,hebrew_plain:'שלום',russian:'Привет'}]}],audio_assets:[]}}
    }]},{idempotencyKey:'youtube-copy'});
    const rights=await fixture.repo.applyRightsPreset(fixture.owner,created.corpus_id,{itemIds:copied.items.map(item=>item.item_id),expectedVersion:copied.draft_version,preset:{public_read_allowed:true,public_stream_allowed:true,package_download_allowed:true,basis:'OWNER_ATTESTATION_FIXTURE_YOUTUBE_2026_09_09',asserted_at:'2026-09-09'}},{idempotencyKey:'youtube-rights'});
    const validation=await fixture.repo.validateDraft(fixture.owner,created.corpus_id,rights.draft_version);
    assert.equal(validation.ready,true);assert.equal(validation.included_assets,0);assert.equal(validation.asset_missing,0);
    await fixture.repo.publish(fixture.owner,created.corpus_id,{expectedVersion:rights.draft_version},{idempotencyKey:'youtube-publish'});
    const corpus=await fixture.repo.getPublicCorpus('youtube-study');
    const work=await fixture.repo.getPublicWork('youtube-study',corpus.items[0].public_work_id);
    const source=work.item.snapshot.library.texts[0].source_meta;
    assert.deepEqual(source.playback_source,record);assert.equal(source.apiKey,undefined);assert.equal(source.learning_material_task,undefined);
    assert.equal(sha256(require('../db/publicationRepo').canonicalJson(work.item.snapshot)),work.item.snapshot_sha256);
    const bundle=require('../public/js/public-corpus-adapter').prepareImportBundle(work);
    assert.deepEqual(bundle.library.texts[0].source_meta.playback_source,record);
    assert.equal(bundle.library.texts[0].source_meta.public_corpus.slug,'youtube-study');
    const archive=new AdmZip((await fixture.repo.getPublicPackage('youtube-study')).absolute_path);
    assert.equal(archive.getEntries().filter(entry=>/\.(mp4|webm|mp3)$/i.test(entry.entryName)).length,0);
  }finally{await close(fixture.db);fs.rmSync(fixture.root,{recursive:true,force:true});}
});

test("063 migration supports up, down and reapply", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "lp-publication-migration-"));
  const db = await openDatabase(path.join(root, "app.db"));
  try {
    await exec(db, "PRAGMA foreign_keys=ON");
    await exec(db, fs.readFileSync(path.join(ROOT, "migrations", "020_identity.sql"), "utf8"));
    await exec(db, fs.readFileSync(UP, "utf8"));
    assert.ok(await get(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='published_corpora'"));
    await exec(db, fs.readFileSync(DOWN, "utf8"));
    assert.equal(await get(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='published_corpora'"), null);
    await exec(db, fs.readFileSync(UP, "utf8"));
    assert.ok(await get(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='publication_events'"));
  } finally { await close(db); fs.rmSync(root, { recursive: true, force: true }); }
});

test("copy is source-preserving and owner attestation becomes three append-only facts per item", async () => {
  const fixture = await buildFixture();
  try {
    const before = await sourceFingerprint(fixture.db);
    const prepared = await prepareDraft(fixture);
    assert.deepEqual(await sourceFingerprint(fixture.db), before, "publication changed the restricted source corpus");
    assert.equal(prepared.copied.items.length, 2);
    const facts = await all(fixture.db, `SELECT item_id,permission,allowed,basis,asserted_at FROM publication_rights_facts ORDER BY item_id,permission`);
    assert.equal(facts.length, 6);
    for (const item of prepared.copied.items) {
      const itemFacts = facts.filter(fact => fact.item_id === item.item_id);
      assert.deepEqual(itemFacts.map(fact => fact.permission), ["PACKAGE_DOWNLOAD", "PUBLIC_READ", "PUBLIC_STREAM"]);
      assert.ok(itemFacts.every(fact => fact.allowed === 1 && fact.basis === "OWNER_ATTESTATION_2026_08_20" && fact.asserted_at === "2026-08-20"));
    }
    const copiedJson = (await all(fixture.db, "SELECT snapshot_json FROM publication_draft_items")).map(row => row.snapshot_json).join("\n");
    assert.doesNotMatch(copiedJson, /review_log|srs_cards|bookmarks|progress|forbidden/i);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("MY_TEXTS publication resolves only referenced shared-cache audio and accepts a corpus-specific owner attestation", async () => {
  const fixture = await buildFixture();
  try {
    const audioKey = sha256("physics-audio");
    const audio = Buffer.from("ID3" + "physics-audio".repeat(20));
    writeExact(path.join(fixture.dataDir, "audio-cache", audioKey + ".mp3"), audio);
    writeExact(path.join(fixture.dataDir, "audio-cache", sha256("unreferenced") + ".mp3"), Buffer.from("ID3unreferenced"));
    const created = await fixture.repo.createCorpus(fixture.owner, { slug: "physics-year-1", title: "Физика — задачник, 1 год" }, { idempotencyKey: "create-physics" });
    const copied = await fixture.repo.copyMyTextItems(fixture.owner, created.corpus_id, {
      expectedVersion: created.draft_version,
      items: [{
        sourceWorkId: "physics-year1-task-1-1", title: "Физика — задача 1.1", expectedAudioCount: 1,
        snapshot: { library: { texts: [{ text_key: "physics-year1-task-1-1", level: "B1", topic: "Mechanics", tags_json: JSON.stringify(["physics", "physics", "year-1"]), rows: [{ order_index: 0, translation_provider: "gemini-3.7", hebrew_niqqud: "שָׁלוֹם", russian: "Привет", audio_asset_key: audioKey }] }], audio_assets: [{ asset_key: audioKey }] } },
      }],
    }, { idempotencyKey: "copy-physics" });
    const basis = "OWNER_ATTESTATION_PHYSICS_YEAR1_2026_08_25";
    const rights = await fixture.repo.applyRightsPreset(fixture.owner, created.corpus_id, {
      itemIds: copied.items.map(item => item.item_id), expectedVersion: copied.draft_version,
      preset: { public_read_allowed: true, public_stream_allowed: true, package_download_allowed: true, basis, asserted_at: "2026-08-25" },
    }, { idempotencyKey: "rights-physics" });
    const validation = await fixture.repo.validateDraft(fixture.owner, created.corpus_id, rights.draft_version);
    assert.deepEqual({ ready: validation.ready, included_assets: validation.included_assets, asset_missing: validation.asset_missing, package_complete: validation.package_complete }, { ready: true, included_assets: 1, asset_missing: 0, package_complete: true });
    const receipt = await fixture.repo.publish(fixture.owner, created.corpus_id, { expectedVersion: rights.draft_version }, { idempotencyKey: "publish-physics" });
    assert.equal(receipt.asset_count, 1);
    assert.equal(receipt.package_complete, true);
    const publicCorpus = await fixture.repo.getPublicCorpus("physics-year-1");
    assert.equal(publicCorpus.items[0].rights_basis, basis);
    assert.deepEqual(publicCorpus.items[0].tags, ['physics','year-1']);
    assert.equal(publicCorpus.items[0].level,'B1');
    assert.equal(publicCorpus.items[0].topic,'Mechanics');
    assert.equal(publicCorpus.items[0].rows_count,1);
    assert.deepEqual(publicCorpus.items[0].translation_providers,['gemini']);
    assert.equal('snapshot_json' in publicCorpus.items[0],false);
    assert.equal('source_text' in publicCorpus.items[0],false);
    const archive = new AdmZip((await fixture.repo.getPublicPackage("physics-year-1")).absolute_path);
    assert.ok(archive.getEntry("audio/" + audioKey + ".mp3"));
    assert.equal(archive.getEntries().filter(entry => entry.entryName.startsWith("audio/")).length, 1);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("publish is idempotent, immutable, hash-read-back verified and pointer/event driven", async () => {
  const fixture = await buildFixture();
  try {
    const prepared = await prepareDraft(fixture);
    const validation = await fixture.repo.validateDraft(fixture.owner, prepared.created.corpus_id);
    assert.equal(validation.ready, true);
    const receipt = await fixture.repo.publish(fixture.owner, prepared.created.corpus_id, {
      expectedVersion: prepared.rights.draft_version,
    }, { idempotencyKey: "publish-study-songs-edition-1" });
    const retry = await fixture.repo.publish(fixture.owner, prepared.created.corpus_id, {
      expectedVersion: prepared.rights.draft_version,
    }, { idempotencyKey: "publish-study-songs-edition-1" });
    assert.deepEqual(retry, receipt);
    assert.match(receipt.manifest_sha256, /^[0-9a-f]{64}$/);
    const corpus = await get(fixture.db, "SELECT current_edition_id,status FROM published_corpora WHERE corpus_id=?", [prepared.created.corpus_id]);
    assert.deepEqual(corpus, { current_edition_id: receipt.edition_id, status: "PUBLISHED" });
    let facetQueries = 0;
    const dbAll = fixture.db.all;
    fixture.db.all = function(sql, ...args) {
      if (sql.includes('json_each(snapshot_json')) facetQueries++;
      return dbAll.call(this,sql,...args);
    };
    const [publicRead, secondRead] = await Promise.all([
      fixture.repo.getPublicCorpus("study-songs"), fixture.repo.getPublicCorpus("study-songs")
    ]);
    publicRead.items[0].tags.push('local mutation');
    const workRead = await fixture.repo.getPublicWork('study-songs',secondRead.items[0].public_work_id);
    assert.deepEqual(workRead.items[0].tags, secondRead.items[0].tags);
    assert.ok(!workRead.items[0].tags.includes('local mutation'));
    assert.equal(facetQueries, 1, 'concurrent catalogue and subsequent work share the snapshot projection');
    assert.equal(publicRead.edition.edition_id, receipt.edition_id);
    assert.equal(publicRead.edition.manifest_sha256, receipt.manifest_sha256);
    const learning = await fixture.repo.getPublicLearningIndex("study-songs");
    assert.equal(learning.index.schema_version, "public_learning_index.1.0.0");
    assert.equal(learning.index.edition_id, receipt.edition_id);
    assert.equal(learning.index.manifest_sha256, receipt.manifest_sha256);
    assert.equal(learning.index.matched_total, 2);
    assert.equal(learning.index.prepared_total, 2);
    assert.ok(learning.index.items.every(item => item.status === "PREPARED" && item.ingredients && item.ingredients.total_token_count > 0));
    assert.doesNotMatch(JSON.stringify(learning.index), /שיר|שלום|Привет|Artist|"(?:title|creator|russian|hebrew(?:_plain|_niqqud))"\s*:/i);
    const packageRead = await fixture.repo.getPublicPackage("study-songs");
    assert.equal(packageRead.edition.package_sha256, receipt.package_sha256);
    const archive = new AdmZip(packageRead.absolute_path);
    assert.ok(archive.getEntry("manifest.json"));
    assert.equal(archive.getEntries().filter(entry => entry.entryName.startsWith("audio/")).length, 2);
    await assert.rejects(run(fixture.db, "UPDATE published_corpus_edition_items SET title='mutated' WHERE edition_id=?", [receipt.edition_id]), /IMMUTABLE/);
    await assert.rejects(run(fixture.db, "DELETE FROM publication_events WHERE corpus_id=?", [prepared.created.corpus_id]), /APPEND_ONLY/);
    const events = await all(fixture.db, "SELECT event_type FROM publication_events WHERE corpus_id=? ORDER BY event_seq", [prepared.created.corpus_id]);
    assert.ok(events.some(event => event.event_type === "PUBLISHED"));
    const withdrawn = await fixture.repo.withdraw(fixture.owner, prepared.created.corpus_id, { reasonCode: "OWNER_REQUEST" }, { idempotencyKey: "withdraw-study-songs" });
    assert.equal(withdrawn.withdrawn, true);
    await assert.rejects(fixture.repo.getPublicCorpus("study-songs"), error => error && error.code === "CORPUS_NOT_FOUND");
    const restored = await fixture.repo.restore(fixture.owner, prepared.created.corpus_id, { editionId: receipt.edition_id }, { idempotencyKey: "restore-study-songs" });
    assert.equal(restored.edition_id, receipt.edition_id);
    assert.equal((await fixture.repo.getPublicCorpus("study-songs")).edition.edition_id, receipt.edition_id);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("content-addressed audio shared by multiple works is stored once and remains visible in every work", async () => {
  const fixture = await buildFixture({ sharedAudio: true });
  try {
    const prepared = await prepareDraft(fixture);
    const receipt = await fixture.repo.publish(fixture.owner, prepared.created.corpus_id, {
      expectedVersion: prepared.rights.draft_version,
    }, { idempotencyKey: "publish-shared-audio" });
    assert.equal(receipt.asset_count, 1);
    const publicCorpus = await fixture.repo.getPublicCorpus("study-songs");
    for (const item of publicCorpus.items) {
      const work = await fixture.repo.getPublicWork("study-songs", item.public_work_id);
      assert.deepEqual(work.assets.map(asset => asset.asset_key), [fixture.works[0].audioKey]);
    }
    const archive = new AdmZip((await fixture.repo.getPublicPackage("study-songs")).absolute_path);
    assert.equal(archive.getEntries().filter(entry => entry.entryName.startsWith("audio/")).length, 1);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("missing audio stays a technical exception and cannot be represented as a complete package", async () => {
  const fixture = await buildFixture({ missingSecondAudio: true });
  try {
    const prepared = await prepareDraft(fixture);
    const validation = await fixture.repo.validateDraft(fixture.owner, prepared.created.corpus_id);
    assert.equal(validation.ready, true, "owner-attested text should remain publishable when an asset is missing");
    assert.equal(validation.asset_missing, 1);
    const receipt = await fixture.repo.publish(fixture.owner, prepared.created.corpus_id, { expectedVersion: prepared.rights.draft_version }, { idempotencyKey: "publish-with-missing-asset" });
    assert.equal(receipt.asset_missing, 1);
    assert.equal(receipt.package_complete, false);
    const items = await all(fixture.db, "SELECT asset_missing,package_complete FROM published_corpus_edition_items WHERE edition_id=? ORDER BY position_no", [receipt.edition_id]);
    assert.deepEqual(items, [{ asset_missing: 0, package_complete: 1 }, { asset_missing: 1, package_complete: 0 }]);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("faults before and after pointer switch roll back both canonical rows and public visibility", async () => {
  const fixture = await buildFixture();
  try {
    const prepared = await prepareDraft(fixture);
    for (const faultAt of ["BEFORE_POINTER", "AFTER_POINTER"]) {
      await assert.rejects(fixture.repo.publish(fixture.owner, prepared.created.corpus_id, {
        expectedVersion: prepared.rights.draft_version,
      }, { idempotencyKey: `fault-${faultAt.toLowerCase()}`, faultAt }), new RegExp(`FAULT_${faultAt}`));
      assert.equal(Number((await get(fixture.db, "SELECT COUNT(*) n FROM published_corpus_editions WHERE corpus_id=?", [prepared.created.corpus_id])).n), 0);
      assert.deepEqual(await get(fixture.db, "SELECT current_edition_id,status FROM published_corpora WHERE corpus_id=?", [prepared.created.corpus_id]), { current_edition_id: null, status: "DRAFT_ACTIVE" });
      await assert.rejects(fixture.repo.getPublicCorpus("study-songs"), error => error && error.code === "CORPUS_NOT_FOUND");
    }
    const receipt = await fixture.repo.publish(fixture.owner, prepared.created.corpus_id, {
      expectedVersion: prepared.rights.draft_version,
    }, { idempotencyKey: "publish-after-faults" });
    assert.equal((await fixture.repo.getPublicCorpus("study-songs")).edition.edition_id, receipt.edition_id);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("publisher authorization is explicit and corpus scope does not enumerate another publisher", async () => {
  const fixture = await buildFixture();
  try {
    await assert.rejects(fixture.repo.createCorpus(fixture.publisherA, { slug: "forbidden", title: "Forbidden" }, { idempotencyKey: "forbidden-create" }), error => error && error.code === "PUBLISHER_FORBIDDEN");
    await fixture.repo.grantPublisher(fixture.owner, fixture.publisherA.id, { idempotencyKey: "grant-publisher-a" });
    await fixture.repo.grantPublisher(fixture.owner, fixture.publisherB.id, { idempotencyKey: "grant-publisher-b" });
    const corpusA = await fixture.repo.createCorpus(fixture.publisherA, { slug: "publisher-a", title: "Publisher A" }, { idempotencyKey: "publisher-a-create" });
    await assert.rejects(fixture.repo.getPublisherCorpus(fixture.publisherB, corpusA.corpus_id), error => error && error.code === "CORPUS_NOT_FOUND");
    assert.equal((await fixture.repo.getPublisherCorpus(fixture.owner, corpusA.corpus_id)).corpus_id, corpusA.corpus_id);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});
