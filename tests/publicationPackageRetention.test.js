"use strict";
// Publication package retention (owner 2026-12-15): every publish wrote a full corpus ZIP and kept it forever (Mediatheque:
// 248 packages, 3.97 GB). Only the current edition's package is served, and a package holds nothing the database and the
// edition's audio files do not: only the current package stays on disk, any other is rebuilt on demand.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const AdmZip = require("adm-zip");
const { sha256, run, get, all, close, buildFixture, prepareDraft } = require("./helpers/publicationDomainFixture.cjs");

const fileSha = file => sha256(fs.readFileSync(file));

async function twoEditions() {
  const fixture = await buildFixture();
  const prepared = await prepareDraft(fixture);
  const corpusId = prepared.created.corpus_id;
  const first = await fixture.repo.publish(fixture.owner, corpusId, { expectedVersion: prepared.rights.draft_version }, { idempotencyKey: "publish-1" });
  const revision = await fixture.repo.createRevisionDraft(fixture.owner, corpusId, { idempotencyKey: "revision-2" });
  const second = await fixture.repo.publish(fixture.owner, corpusId, { expectedVersion: revision.draft_version }, { idempotencyKey: "publish-2" });
  const edition = async id => get(fixture.db, "SELECT * FROM published_corpus_editions WHERE edition_id=?", [id]);
  const abs = rel => path.join(fixture.dataDir, rel);
  return { fixture, corpusId, first, second, edition, abs };
}

test("a new edition removes the previous edition's package and keeps its audio", async () => {
  const { fixture, first, second, edition, abs } = await twoEditions();
  try {
    const old = await edition(first.edition_id), current = await edition(second.edition_id);
    assert.equal(fs.existsSync(abs(old.package_path)), false, "previous package removed");
    assert.equal(fs.existsSync(abs(current.package_path)), true, "current package kept");
    const audio = await all(fixture.db, "SELECT storage_path FROM published_corpus_assets WHERE edition_id=?", [first.edition_id]);
    assert.ok(audio.length > 0 && audio.every(a => fs.existsSync(abs(a.storage_path))), "previous edition's audio stays for streaming and rebuilds");
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("rolling back to an edition without a package rebuilds it byte-identical to its recorded hash", async () => {
  const { fixture, corpusId, first, edition, abs } = await twoEditions();
  try {
    await fixture.repo.rollback(fixture.owner, corpusId, { editionId: first.edition_id }, { idempotencyKey: "rollback-1" });
    const found = await fixture.repo.getPublicPackage("study-songs");
    const old = await edition(first.edition_id);
    assert.equal(found.edition.edition_id, first.edition_id);
    assert.equal(fileSha(found.absolute_path), old.package_sha256);
    assert.equal(found.edition.package_sha256, old.package_sha256);
    assert.equal(found.absolute_path, abs(old.package_path));
    const zip = new AdmZip(found.absolute_path);
    assert.ok(zip.getEntry("manifest.json") && zip.getEntry("metadata/missing_audio.json"));
    assert.equal(zip.getEntries().filter(e => e.entryName.startsWith("works/")).length, 2);
    assert.equal(zip.getEntries().filter(e => e.entryName.startsWith("audio/")).length, 2);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("a package that cannot be reproduced exactly is rebuilt into the cache and served with its own hash", async () => {
  const { fixture, second, edition, abs } = await twoEditions();
  try {
    // A package written before deterministic builds: its recorded hash names bytes no rebuild gives back.
    const current = await edition(second.edition_id);
    await run(fixture.db, "DROP TRIGGER IF EXISTS trg_published_editions_no_update");
    await run(fixture.db, "UPDATE published_corpus_editions SET package_sha256=? WHERE edition_id=?", ["f".repeat(64), second.edition_id]);
    fs.rmSync(abs(current.package_path));
    const found = await fixture.repo.getPublicPackage("study-songs");
    assert.notEqual(found.absolute_path, abs(current.package_path));
    assert.match(found.absolute_path.split(path.sep).join("/"), /package-cache\//);
    assert.equal(found.edition.package_sha256, fileSha(found.absolute_path));
    assert.equal(found.edition.package_bytes, fs.statSync(found.absolute_path).size);
    const again = await fixture.repo.getPublicPackage("study-songs");
    assert.equal(again.absolute_path, found.absolute_path, "the cached rebuild is reused");
    assert.equal(again.edition.package_sha256, found.edition.package_sha256);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("prunePackages: a dry run changes nothing, apply leaves only every corpus's current package", async () => {
  const { fixture, first, second, edition, abs } = await twoEditions();
  try {
    // An old package left behind by a release before retention.
    const old = await edition(first.edition_id);
    const zip = new AdmZip(); zip.addFile("manifest.json", Buffer.from("{}")); fs.mkdirSync(path.dirname(abs(old.package_path)), { recursive: true }); zip.writeZip(abs(old.package_path));
    const dry = await fixture.repo.prunePackages({ apply: false });
    assert.deepEqual(dry.removed.map(r => r.edition_id), [first.edition_id]);
    assert.ok(dry.removed[0].bytes > 0);
    assert.equal(fs.existsSync(abs(old.package_path)), true, "dry run removed nothing");
    const applied = await fixture.repo.prunePackages({ apply: true });
    assert.deepEqual(applied.removed.map(r => r.edition_id), [first.edition_id]);
    assert.equal(fs.existsSync(abs(old.package_path)), false);
    assert.equal(fs.existsSync(abs((await edition(second.edition_id)).package_path)), true);
    assert.deepEqual((await fixture.repo.prunePackages({ apply: true })).removed, []);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});

test("the prune CLI plans by default and removes only with --apply", async () => {
  const { execFileSync } = require("child_process");
  const { fixture, first, edition, abs } = await twoEditions();
  try {
    const old = await edition(first.edition_id);
    const zip = new AdmZip(); zip.addFile("manifest.json", Buffer.from("{}")); fs.mkdirSync(path.dirname(abs(old.package_path)), { recursive: true }); zip.writeZip(abs(old.package_path));
    const cli = path.join(__dirname, "..", "scripts", "premium", "prune-publication-packages.cjs");
    const argv = [cli, "--db-path", path.join(fixture.dataDir, "app.db"), "--data-dir", fixture.dataDir];
    const dry = execFileSync(process.execPath, argv, { encoding: "utf8" });
    assert.match(dry, /MODE dry/); assert.match(dry, /study-songs {2}1 packages/); assert.match(dry, /TOTAL 1 packages/);
    assert.equal(fs.existsSync(abs(old.package_path)), true);
    assert.match(execFileSync(process.execPath, [...argv, "--apply"], { encoding: "utf8" }), /TOTAL 1 packages/);
    assert.equal(fs.existsSync(abs(old.package_path)), false);
  } finally { await close(fixture.db); fs.rmSync(fixture.root, { recursive: true, force: true }); }
});
