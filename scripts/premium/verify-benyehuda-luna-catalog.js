'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { work, data, read, sha } = require('./generate-benyehuda-luna-context.js');
const client = require('../../public/js/benyehuda-learning-edition.js');

const candidate = path.join(work, 'candidate');
const base = 'https://linguistpro.kolosei.com';
const version = 13;
const appVersion = '3.11.934';
const cataloguePrefix = '/data/benyehuda/';
const catalogFiles = read(path.join(work, 'catalog-allowlist.json'));
const rootName = 'corpus-catalog-v' + version + '.json';
const uploads = read(path.join(candidate, 'upload-allowlist.json'));
const old = read(path.join(candidate, 'rollback-allowlist.json'));
const live = process.argv.includes('--live');
const asset = (file) => fs.readFileSync(path.join(candidate, file));

async function fetchBytes(url) {
  const res = await fetch(base + url + (url.includes('?') ? '&' : '?') + 'verify=' + Date.now(), {
    headers: { 'Cache-Control': 'no-cache' }, signal: AbortSignal.timeout(45000),
  });
  if (!res.ok) throw Error(url + ' HTTP ' + res.status);
  return Buffer.from(await res.arrayBuffer());
}
async function verifyAssets(items) {
  let next = 0, verified = 0;
  await Promise.all(Array.from({ length: 12 }, async () => {
    while (next < items.length) {
      const item = items[next++];
      const supplied = await fetchBytes(item.url);
      assert.equal(sha(supplied), item.sha256, item.url);
      if (++verified % 250 === 0) console.log(JSON.stringify({ verified, total: items.length }));
    }
  }));
  return verified;
}
(async () => {
  for (const file of catalogFiles) assert.equal(sha(asset(file)), sha(fs.readFileSync(path.join(data, file))), file);
  const root = read(path.join(candidate, rootName)), index = read(path.join(candidate, root.index_file));
  const manifest = await client.verifyManifest(root, asset(root.release_manifest));
  assert.equal(root.counts.works, 26514);
  assert.equal(index.ready.length, root.counts.baked);
  assert.ok(index.ready.every((c) => c.word_gloss_ai?.rows));
  const expected = new Set(index.ready.map((c) => String(c.id)));
  const shards = root.manifests.flatMap((m) => read(path.join(candidate, m.file)).works);
  assert.equal(shards.length, root.counts.works);
  assert.equal(new Set(shards.map((c) => String(c.id))).size, shards.length);
  assert.deepEqual(new Set(shards.filter((r) => r.coverage.translation !== 'none').map((c) => String(c.id))), expected);
  const words = manifest.works.filter((w) => w.action === 'context-enriched').filter((w) => uploads.some((u) => u.file === w.body));
  for (const w of words) {
    const c = index.ready.find((r) => String(r.id) === w.work_id);
    const bundle = await client.verifyBundle(c, asset(w.body));
    const text = bundle.library.texts[0];
    assert.ok(asset(w.body).length < 8 * 1024 * 1024, w.body + ' server limit');
    const data = await client.verifyBytes(asset(c.word_gloss_ai.file), c.word_gloss_ai.sha256);
    assert.equal(data.library.texts[0].text_key, c.text_key);
    assert.deepEqual(data.library.texts[0].word_gloss_ai_layer, text.word_gloss_ai_layer);
    const baseline = read(path.join(work, 'baseline', w.old_body));
    delete text.word_gloss_ai_layer;
    assert.deepEqual(bundle, baseline, w.old_body + ' changed');
  }
  if (!live) {
    console.log(JSON.stringify({ local: 'PASS', catalogue: root.counts.works, withContext: index.ready.length, added: words.length, immutableFiles: uploads.length }));
    return;
  }
  for (let i = 0; i < 3; i++) {
    const config = JSON.parse(await fetchBytes('/api/client-config'));
    const health = JSON.parse(await fetchBytes('/healthz'));
    assert.equal(config.version, appVersion);
    assert.ok(health.ok && health.db?.ready && health.migrations?.ready);
  }
  const immutable = [...uploads, ...old].map((u) => ({ url: cataloguePrefix + u.file, sha256: u.sha256 }));
  const catalogue = catalogFiles.map((file) => ({ url: cataloguePrefix + file, sha256: sha(asset(file)) }));
  const shell = ['library.html', 'sw.js', 'js/library-ui.js'].map((file) => ({ url: '/' + file, sha256: sha(fs.readFileSync(path.join('public', file))) }));
  const count = await verifyAssets([...immutable, ...catalogue, ...shell]);
  console.log(JSON.stringify({ live: 'PASS', appVersion, catalogueVersion: version, withContext: index.ready.length, added: words.length, exactFiles: count }));
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
