'use strict';
// Public corpora made by dot (spec 2026-12-02-dot-corpora-design.md, phase K1).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const sqlite3 = require('sqlite3');
const { createPublicationRepo } = require('../db/publicationRepo');
const { createDotCorpora, textMaterial } = require('../mediaqueue/dotCorpora');

const exec = (db, s) => new Promise((resolve, reject) => db.exec(s, e => e ? reject(e) : resolve()));
const all = (db, s, p = []) => new Promise((resolve, reject) => db.all(s, p, (e, r) => e ? reject(e) : resolve(r)));
const MIGRATIONS = fs.readdirSync(path.join(__dirname, '..', 'migrations')).filter(f => /^\d{3}_.*\.sql$/.test(f)).sort();

async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-dotc-'));
  const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(':memory:', e => e ? reject(e) : resolve(d)); });
  await exec(db, 'PRAGMA foreign_keys=ON');
  for (const m of MIGRATIONS) await exec(db, fs.readFileSync(path.join(__dirname, '..', 'migrations', m), 'utf8'));
  await exec(db, "INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner')");
  t.after(async () => { await new Promise(r => db.close(r)); fs.rmSync(dir, { recursive: true, force: true }); });
  const repo = createPublicationRepo({ db, dataDir: dir });
  const dc = createDotCorpora({ db, repo, ownerActor: async () => ({ id: 'owner', role: 'owner' }) });
  return { db, repo, dc };
}
const mat = (n, extra = {}) => ({
  title: 'Песня ' + n, taxonomy_path: ['Исполнитель', 'Альбом'],
  source: { kind: 'found', url: 'https://example.org/' + n, author: 'Автор', license: 'unknown' },
  rows: [{ he_plain: 'שלום ' + n, he_niqqud: 'שָׁלוֹם', translit: 'shalom', translit_ru: 'шалом', ru: 'привет ' + n }], ...extra,
});
const publicSlugs = async repo => (await repo.listPublicCorpora()).map(c => c.slug);

test('text material: required source and Hebrew, AI-generated flag', () => {
  assert.throws(() => textMaterial({ ...mat(1), source: null }), { code: 'DOT_CORPUS_SOURCE_REQUIRED' });
  assert.throws(() => textMaterial({ ...mat(1), rows: [{ ru: 'x' }] }), { code: 'DOT_CORPUS_INPUT_INVALID' });
  const g = textMaterial({ ...mat(1), source: { kind: 'generated' } });
  assert.equal(g.generated, true);
  assert.equal(g.source.license, 'ai-generated');
  assert.equal(g.snapshot.library.texts[0].source_meta.dot_corpus.generated, true);
});

test('dot creates a corpus and publishes a batch into one public volume', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Песни', category: 'Музыка', taxonomy: ['Исполнитель', 'Альбом'] });
  assert.match(c.slug, /^dot-[a-f0-9]{12}$/);
  const r = await h.dc.addTexts('ed1', c.corpus_id, [mat(1), mat(2), { title: 'bad' }, mat(1)]);
  assert.equal(r.results[0].ok, true); assert.equal(r.results[1].ok, true);
  assert.equal(r.results[2].ok, false);
  assert.equal(r.results[3].existing, true);
  assert.equal(r.corpus.material_count, 2);
  assert.deepEqual(await publicSlugs(h.repo), [c.slug + '-v1']);
  const pub = await h.repo.getPublicCorpus(c.slug + '-v1');
  assert.equal(pub.items.length, 2);
  // a repeat of the same Hebrew is reported as existing, nothing new is published
  const again = await h.dc.addTexts('ed1', c.corpus_id, [mat(2)]);
  assert.equal(again.results[0].existing, true);
  assert.equal((await h.repo.getPublicCorpus(c.slug + '-v1')).items.length, 2);
});

test('hide, owner delete and restore move materials out of and back into the edition', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Корпус' });
  const r = await h.dc.addTexts('ed1', c.corpus_id, [mat(1), mat(2), mat(3)]);
  const [a, b] = r.results.map(x => x.material_id);
  await assert.rejects(h.dc.setMaterials('ed1', c.corpus_id, 'delete', [a]), { code: 'OWNER_ONLY' });
  await h.dc.setMaterials('ed1', c.corpus_id, 'hide', [a]);
  assert.equal((await h.repo.getPublicCorpus(c.slug + '-v1')).items.length, 2);
  await h.dc.setMaterials('owner', c.corpus_id, 'delete', [a, b], { owner: true });
  assert.equal((await h.repo.getPublicCorpus(c.slug + '-v1')).items.length, 1);
  const del = await h.dc.materials(c.corpus_id, { status: 'deleted', owner: true });
  assert.equal(del.materials.length, 2);
  await h.dc.setMaterials('owner', c.corpus_id, 'restore', [a, b], { owner: true });
  assert.equal((await h.repo.getPublicCorpus(c.slug + '-v1')).items.length, 3);
  const ev = await h.dc.journal(c.corpus_id);
  assert.ok(ev.some(e => e.action === 'material_delete'));
});

test('hiding every material withdraws the volume; returning goes to a new volume', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Корпус' });
  const r = await h.dc.addTexts('ed1', c.corpus_id, [mat(1)]);
  await h.dc.setMaterials('ed1', c.corpus_id, 'hide', [r.results[0].material_id]);
  assert.deepEqual(await publicSlugs(h.repo), []);
  await h.dc.setMaterials('ed1', c.corpus_id, 'unhide', [r.results[0].material_id]);
  assert.deepEqual(await publicSlugs(h.repo), [c.slug + '-v2']);
});

test('owner deletes and restores a whole corpus; dot cannot add to a hidden one', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Корпус' });
  await h.dc.addTexts('ed1', c.corpus_id, [mat(1), mat(2)]);
  await h.dc.update('ed1', c.corpus_id, { status: 'hidden' });
  await assert.rejects(h.dc.addTexts('ed1', c.corpus_id, [mat(3)]), { code: 'DOT_CORPUS_HIDDEN' });
  await h.dc.deleteCorpus('owner', c.corpus_id);
  assert.deepEqual(await publicSlugs(h.repo), []);
  assert.equal((await h.dc.list()).length, 0);
  const back = await h.dc.restoreCorpus('owner', c.corpus_id);
  assert.equal(back.status, 'hidden');
  assert.deepEqual(await publicSlugs(h.repo), [c.slug + '-v1']);
  const idx = await h.dc.volumeIndex();
  assert.equal(idx.get(c.slug + '-v1').status, 'hidden');
});

test('volumes split at 500 materials', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Большой' });
  await h.db.run; // keep lint quiet
  // fill v1 to 499 by direct rows is not representative; publish 10 batches of 50 then one more
  for (let b = 0; b < 10; b++) await h.dc.addTexts('ed1', c.corpus_id, Array.from({ length: 50 }, (_, i) => mat(b * 50 + i)));
  await h.dc.addTexts('ed1', c.corpus_id, [mat(9999)]);
  const vols = await all(h.db, 'SELECT volume_no FROM dot_corpus_volumes WHERE corpus_id=? ORDER BY volume_no', [c.corpus_id]);
  assert.deepEqual(vols.map(v => v.volume_no), [1, 2]);
  assert.equal((await h.repo.getPublicCorpus(c.slug + '-v1')).items.length, 500);
});

test('a YouTube-bound learning archive becomes one material with its source', async t => {
  const fixture = require('./helpers/mediathequeArchiveFixture.cjs');
  const Core = require('../public/js/portable-learning-package-core');
  const Portable = require('../public/js/studio-portable-learning-package');
  const Playback = require('../public/js/playback-source');
  const input = fixture();
  input.playback_source = Playback.append(null, { url: 'https://www.youtube.com/watch?v=sYd4zgR7f6w' });
  const bytes = Buffer.from(await Portable.zipFiles(await Core.buildPackageFiles(input, { mode: 'snapshot' }), 'nodebuffer'));
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Видео' });
  const r = await h.dc.addArchive('ed1', c.corpus_id, bytes, { source: { kind: 'found', url: 'https://youtu.be/sYd4zgR7f6w', license: 'youtube-embed' } });
  assert.equal(r.result.ok, true); assert.equal(r.result.existing, false);
  const pub = await h.repo.getPublicCorpus(c.slug + '-v1');
  assert.equal(pub.items.length, 1);
  const again = await h.dc.addArchive('ed1', c.corpus_id, bytes, { source: { kind: 'found' } });
  assert.equal(again.result.existing, true);
});

test('sweep erases what the owner deleted 30 days ago; restore is refused after that', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Корпус' });
  const r = await h.dc.addTexts('ed1', c.corpus_id, [mat(1), mat(2)]);
  const a = r.results[0].material_id;
  await h.dc.setMaterials('owner', c.corpus_id, 'delete', [a], { owner: true });
  assert.equal((await h.dc.sweep()).purged, 0);
  assert.equal((await h.dc.sweep({ nowMs: Date.now() + 31 * 86400000 })).purged, 1);
  const st = await h.dc.materials(c.corpus_id, { owner: true });
  assert.equal(st.materials.find(m => m.material_id === a).status, 'purged');
  const back = await h.dc.setMaterials('owner', c.corpus_id, 'restore', [a], { owner: true });
  assert.equal(back.skipped[0].error, 'DOT_CORPUS_MATERIAL_NOT_FOUND');
  assert.equal((await h.repo.getPublicCorpus(c.slug + '-v1')).items.length, 1);
});

test('dot corrects a dot-corpus material like a lesson; a later hide/unhide keeps the corrected text', async t => {
  const h = await setup(t);
  const c = await h.dc.create('ed1', { title: 'Корпус' });
  const r = await h.dc.addTexts('ed1', c.corpus_id, [mat(1), mat(2)]);
  const slug = c.slug + '-v1', workId = r.results[0].work_id;
  const owner = { id: 'owner', role: 'owner' };
  const out = await h.repo.correctMediathequeRows(owner, { batch: { label: 'корпус dot', reason: 'тест', source: 'dot' },
    targets: [{ slug, workId, changes: [{ order_index: 0, field: 'russian', expected: 'привет 1', replacement: 'Здравствуй, 1' }] }] }, { idempotencyKey: 'dc-corr-1' });
  assert.equal(out.applied, 1, JSON.stringify(out).slice(0, 800));
  const text = async () => (await h.repo.getPublicWork(slug, workId)).item.snapshot.library.texts[0].rows[0].russian;
  assert.equal(await text(), 'Здравствуй, 1');
  await h.dc.setMaterials('ed1', c.corpus_id, 'hide', [r.results[0].material_id]);
  await h.dc.setMaterials('ed1', c.corpus_id, 'unhide', [r.results[0].material_id]);
  assert.equal(await text(), 'Здравствуй, 1');
  // the Mediatheque's own delete command does not reach dot volumes
  const del = await h.repo.deleteMediathequeMaterials(owner, { items: [{ slug, workId }] }, { idempotencyKey: 'dc-del-x' });
  assert.equal(del.failed[0].code, 'MATERIAL_NOT_MANAGED');
});

test('search finds materials of live corpora by Hebrew without niqqud, translation and title', async t => {
  const h = await setup(t);
  const a = await h.dc.create('ed1', { title: 'Песни', category: 'Музыка' });
  const b = await h.dc.create('ed1', { title: 'Новости', category: 'Новости' });
  const ra = await h.dc.addTexts('ed1', a.corpus_id, [{ ...mat(1), title: 'Море', rows: [{ he_plain: 'הַיָּם הַגָּדוֹל', ru: 'большое море' }] }]);
  await h.dc.addTexts('ed1', b.corpus_id, [{ ...mat(2), title: 'Выборы', rows: [{ he_plain: 'בחירות', ru: 'выборы в кнессет' }] }]);
  const hit = await h.dc.search('הים');
  assert.equal(hit.results.length, 1);
  assert.equal(hit.results[0].title, 'Море');
  assert.equal(hit.results[0].slug, a.slug + '-v1');
  assert.equal((await h.dc.search('кнесс')).results[0].corpus.title, 'Новости');
  assert.equal((await h.dc.search('выборы')).results.length, 1);
  await h.dc.update('ed1', a.corpus_id, { status: 'hidden' });
  assert.equal((await h.dc.search('הים')).results.length, 0, 'hidden corpus not searchable');
  await h.dc.update('ed1', a.corpus_id, { status: 'live' });
  // a correction is picked up by the hourly refresh
  await h.repo.correctMediathequeRows({ id: 'owner', role: 'owner' }, { batch: { label: 'x', reason: 'x', source: 'dot' },
    targets: [{ slug: a.slug + '-v1', workId: ra.results[0].work_id, changes: [{ order_index: 0, field: 'russian', expected: 'большое море', replacement: 'великое море' }] }] }, { idempotencyKey: 'dc-s-1' });
  assert.equal((await h.dc.search('великое')).results.length, 0);
  assert.equal(await h.dc.refreshCorrected(), 1);
  assert.equal((await h.dc.search('великое')).results.length, 1);
  assert.equal((await h.dc.search('"); DROP')).results.length, 0);
});

test('covers: colour and emoji validated; image stored by hash with magic-byte check', async t => {
  const h = await setup(t);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-dotc-cov-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const dc = createDotCorpora({ db: h.db, repo: h.repo, ownerActor: async () => ({ id: 'owner', role: 'owner' }), coversDir: dir });
  await assert.rejects(dc.create('ed1', { title: 'X', cover: { color: 'red' } }), { code: 'DOT_CORPUS_INPUT_INVALID' });
  const c = await dc.create('ed1', { title: 'X', cover: { color: '#1F6F5C', emoji: '🌊' } });
  assert.deepEqual(c.cover, { color: '#1f6f5c', emoji: '🌊' });
  await assert.rejects(dc.setCoverImage('ed1', c.corpus_id, Buffer.from('not a png'), 'image/png'), { code: 'DOT_CORPUS_COVER_INVALID' });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
  const withImg = await dc.setCoverImage('ed1', c.corpus_id, png, 'image/png');
  assert.match(withImg.cover.image, /^[a-f0-9]{40}\.png$/);
  assert.ok(fs.existsSync(path.join(dir, withImg.cover.image)));
  const cleared = await dc.update('ed1', c.corpus_id, { cover: { image: null, emoji: null } });
  assert.deepEqual(cleared.cover, { color: '#1f6f5c' });
});
