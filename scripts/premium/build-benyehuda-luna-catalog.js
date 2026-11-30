'use strict';
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const {
  read, write, sha, data, work, cfg, idx, release,
  eligible, baseline, sourceRows, makeJobs, resultFile, stats,
} = require('./generate-benyehuda-luna-context.js');
const { loadClient } = require('./build-modern-release.js');
const { wordGlossLayerReport } = require('../../publication/materialArchive.js');

const fixture = process.argv.find((arg) => arg.startsWith('--fixture='))?.slice(10).split(',');
const target = fixture ? eligible.filter((c) => fixture.includes(String(c.id))) : eligible;
const runDir = fixture ? path.join(work, 'browser-fixture') : work;
const out = path.join(runDir, 'candidate');
const old = cfg.version, version = old + 1;
const coverage = new Map();
const assets = {};
const uploads = [];
const rollback = [];
const client = loadClient();

function putCatalog(file, value) { return assets[file] = write(path.join(out, file), value); }
function putVolume(id, value) {
  const file = 'works/' + id + '-' + sha(JSON.stringify(value)).slice(0, 32) + '.json';
  const result = write(path.join(out, file), value);
  const asset = { file, ...result };
  uploads.push(asset);
  return asset;
}
function replaceVersion(file) {
  const result = file.replace(/-v\d+\.json$/, '-v' + version + '.json');
  assert.notEqual(result, file);
  return result;
}
function update(card) {
  card.catalog_version = version;
  if (coverage.has(String(card.id))) Object.assign(card, coverage.get(String(card.id)));
}

(async () => {
  assert.ok(target.length > 0);
  const selected = new Set(target.map((c) => String(c.id)));
  const inventory = makeJobs();
  const jobs = inventory.jobs.filter((job) => selected.has(job.id.split('-')[0]));
  const skipped = fixture ? target.reduce((n, c) => n + sourceRows(c).rows.filter((r) => !r).length, 0) : inventory.skipped;
  const progress = stats(jobs);
  assert.equal(progress.completed, jobs.length, 'Incomplete word-layer results');
  const entries = Map.groupBy(jobs, (job) => job.id.split('-')[0]);
  for (const card of target) {
    const id = String(card.id);
    const { rows, text, bundle } = sourceRows(card);
    const layerRows = entries.get(id).flatMap((j) => read(resultFile(j)).rows).sort((a, b) => a.order_index - b.order_index);
    assert.equal(text.text_key, card.text_key, id + ' edition key');
    assert.deepEqual(layerRows.map((r) => r.order_index), rows.filter(Boolean).map((r) => r.order).sort((a, b) => a - b));
    const layer = { schema: 'word-gloss-ai-layer-v1', rows: layerRows };
    assert.equal(wordGlossLayerReport(layer, text.rows.length).rejected.length, 0, id);
    const accepted = await client.remember(layer, text.rows);
    assert.equal(accepted.stored, layerRows.length, id);
    assert.equal(accepted.rejected, 0, id);
    const previous = baseline(card);
    const original = sha(JSON.stringify(bundle));
    text.word_gloss_ai_layer = layer;
    const body = putVolume(id, bundle);
    delete text.word_gloss_ai_layer;
    assert.equal(sha(JSON.stringify(bundle)), original, 'Non-layer body content changed');
    const sidecar = putVolume(id, { library: { texts: [{ text_key: text.text_key, corpus: { byehuda_id: id }, word_gloss_ai_layer: layer }] } });
    const word_gloss_ai = { rows: layerRows.length, file: sidecar.file, sha256: sidecar.sha256 };
    coverage.set(id, { file: body.file, bundle_sha256: body.sha256, word_gloss_ai });
    rollback.push(previous);
    release.works.push({
      work_id: id, action: 'context-enriched', old_body: previous.file, old_body_sha256: previous.sha256,
      body: body.file, body_bytes: body.bytes, body_sha256: body.sha256, rows: text.rows.length,
      edition_text_key: card.text_key, learning_edition_id: card.learning_edition_id,
      preview: card.preview_file, preview_sha256: card.preview_sha256, word_gloss_ai,
      parts: [{ body: body.file, body_sha256: body.sha256, rows: text.rows.length, word_gloss_ai }],
    });
    if (fixture) {
      const copied = path.join(runDir, 'baseline', previous.file);
      fs.mkdirSync(path.dirname(copied), { recursive: true });
      fs.copyFileSync(path.join(work, 'baseline', previous.file), copied);
    }
  }

  idx.version = version;
  idx.ready.forEach(update);
  cfg.index_file = replaceVersion(cfg.index_file);
  putCatalog(cfg.index_file, idx);
  if (!fixture) assert.ok(idx.ready.every((card) => card.word_gloss_ai?.rows > 0));
  cfg.manifests = cfg.manifests.map((m) => {
    const shard = read(path.join(data, m.file));
    shard.version = version;
    shard.works.forEach(update);
    const file = replaceVersion(m.file);
    putCatalog(file, shard);
    return { ...m, file };
  });
  const search = read(path.join(data, cfg.search_file));
  cfg.search_file = replaceVersion(cfg.search_file);
  putCatalog(cfg.search_file, search);
  const authors = read(path.join(data, cfg.authors_file));
  cfg.authors_file = replaceVersion(cfg.authors_file);
  putCatalog(cfg.authors_file, { ...authors, version });
  for (const stem of ['corpus-fts', 'corpus-vocab', 'translit-ru']) {
    const value = read(path.join(data, stem + '-v' + old + '.json'));
    value.version = version;
    if (value.catalog_version) value.catalog_version = version;
    if (value.works_file) value.works_file = cfg.search_file;
    putCatalog(stem + '-v' + version + '.json', value);
  }
  release.baseline_catalog_version = old;
  release.catalog_version = version;
  release.retained_works = release.retained_works.filter((r) => !coverage.has(String(r.work_id)));
  release.context_enrichment_history = [release.context_enrichment];
  release.context_enrichment = {
    schema: 'benyehuda-context-enrichment-v1', model: 'gpt-6-luna', reasoning: { mode: 'standard', effort: 'medium' },
    works: target.length, source_layer_rows: progress.rows, mapped: progress.rows, rekeyed: 0,
    preserved_existing_rows: 0, unmatched: [], archives: [], rows_without_tokens: skipped,
  };
  release.assets = { ...Object.fromEntries(Object.entries(release.assets).filter(([f]) => !f.endsWith('-v' + old + '.json'))), ...assets };
  cfg.release_manifest = replaceVersion(cfg.release_manifest);
  cfg.release_manifest_sha256 = putCatalog(cfg.release_manifest, release).sha256;
  cfg.version = version;
  cfg.generated_from = 'v12 + contextual glosses for translated works without a layer; same source rows and edition identities';
  putCatalog('corpus-catalog-v' + version + '.json', cfg);

  write(path.join(out, 'upload-allowlist.json'), uploads);
  write(path.join(out, 'rollback-allowlist.json'), rollback);
  write(path.join(runDir, 'catalog-allowlist.json'), Object.keys(assets));
  const summary = {
    version, ready: idx.ready.length, catalog: cfg.counts.works, added: coverage.size, skipped,
    ...progress, catalogFiles: Object.keys(assets).length,
    volumeFiles: uploads.length, volumeBytes: uploads.reduce((sum, u) => sum + u.bytes, 0),
  };
  write(path.join(runDir, 'build-report.json'), summary);
  console.log(JSON.stringify(summary));
})().catch((error) => { console.error(error); process.exitCode = 1; });
