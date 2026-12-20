'use strict';
// Live corrections, phase 3: Ben-Yehuda works (docs/superpowers/plans/2026-12-02-live-corpora-p3-benyehuda.md).
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto');
const { openDb } = require('./helpers/newsDb.cjs');
const { createLiveEditions } = require('../publication/liveEditions');
const { createBenYehudaCorrections, normalize } = require('../lib/benyehudaCorrections');
const { buildCorrectedWork, previewRows } = require('../lib/benyehudaLive');
const { rowGlossKey } = require('../publication/glossRowKey');
const ReaderMorph = require('../public/js/reader-morph.js');
const CM = require('../public/js/corpus-materialize.js');
const Release = require('../db/benyehudaLearningRelease');

const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const ROWS = [['ספר טוב', 'סֵפֶר טוֹב', 'Хорошая книга'], ['שלום עולם', 'שָׁלוֹם עוֹלָם', 'Здравствуй, мир'], ['מבוא', 'מָבוֹא', 'Введение'], ['בית', 'בַּיִת', 'Дом'], ['ים', 'יָם', 'Море']];
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'by-live-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const works = path.join(root, 'works'); fs.mkdirSync(works);
  const rows = ROWS.map((r, i) => ({ row_id: 'by777-l00' + i, order_index: i, hebrew_plain: r[0], hebrew_niqqud: r[1], russian: r[2], translit: 't' + i, translit_ru: 'т' + i }));
  const layer = { schema: 'word-gloss-ai-layer-v1', rows: rows.map(r => ({ order_index: r.order_index, key: rowGlossKey(r), model: 'fx', glosses: ReaderMorph.words(r.hebrew_niqqud).map(() => ({ gloss: 'слово' })), mwe: [] })) };
  const text = { text_id: 't', title: 'Произведение', text_key: 'k'.repeat(64), corpus: { byehuda_id: '777' }, rows, word_gloss_ai_layer: layer,
    source_meta: { public_learning: { edition_id: 'e'.repeat(64), work_id: '777' } } };
  const put = (obj, suffix) => { const b = Buffer.from(JSON.stringify(obj)), h = sha(b); const name = '777-' + h.slice(0, suffix === 'preview' ? 16 : 32) + (suffix === 'preview' ? '-preview' : '') + '.json'; fs.writeFileSync(path.join(works, name), b); return { file: 'works/' + name, sha256: h }; };
  const body = put({ library: { schema_version: 1, texts: [text] } });
  const preview = put({ library: { texts: [{ rows: previewRows(rows.slice(0, 2)) }] } }, 'preview');
  const side = put({ library: { texts: [{ text_key: text.text_key, corpus: text.corpus, word_gloss_ai_layer: layer }] } });
  const card = { work_id: '777', file: body.file, bundle_sha256: body.sha256, segments: 5, preview_file: preview.file, preview_sha256: preview.sha256, word_gloss_ai: { rows: 5, file: side.file, sha256: side.sha256 } };
  return { root, works, card, text };
}
const read = (f, file) => JSON.parse(fs.readFileSync(path.join(f.works, path.basename(file))));

async function setup(t) {
  CM.forgetLivePointers();
  const f = fixture(t);
  const db = await openDb(['105_publication_corrections.sql', '107_live_edition_pointers.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const live = createLiveEditions({ db });
  const pointers = new Map();
  const corr = createBenYehudaCorrections({ db, liveEditions: live, genesis: async id => id === '777' ? { ...f.card } : null,
    build: async opts => buildCorrectedWork({ worksDir: f.works, ...opts }), onPointer: (id, p) => pointers.set(id, p) });
  return { f, db, live, corr, pointers };
}
const DOT = { id: 'ed', kind: 'editor' };
const batch = changes => ({ batch: { label: 'аудит' }, targets: [{ work_id: '777', changes }] });

test('a translation correction writes a new body, preview and layer; text_key and rows stay', async t => {
  const { f, live, corr, pointers } = await setup(t);
  const r = await corr.apply(DOT, batch([{ order_index: 1, field: 'russian', expected: 'Здравствуй, мир', replacement: 'Привет, мир', defect: 'стиль' }]), { idempotencyKey: 'k1' });
  assert.equal(r.applied, 1);
  const p = (await live.get('benyehuda', '777')).payload;
  assert.deepEqual(pointers.get('777'), p);
  assert.notEqual(p.file, f.card.file); assert.equal(p.basis, f.card.bundle_sha256); assert.equal(p.revision, 1);
  const body = read(f, p.file), text = body.library.texts[0];
  assert.equal(sha(fs.readFileSync(path.join(f.works, path.basename(p.file)))), p.bundle_sha256);
  assert.equal(text.text_key, f.text.text_key); assert.equal(text.rows.length, 5);
  assert.equal(text.rows[1].russian, 'Привет, мир');
  assert.equal(text.source_meta.public_learning.correction_revision, 1);
  assert.equal(text.source_meta.public_learning.edition_id, f.text.source_meta.public_learning.edition_id);
  // the layer row of the corrected row has the new key, in the body and in the sidecar
  assert.equal(text.word_gloss_ai_layer.rows[1].key, rowGlossKey(text.rows[1]));
  assert.notEqual(p.word_gloss_ai.file, f.card.word_gloss_ai.file);
  assert.deepEqual(read(f, p.word_gloss_ai.file).library.texts[0].word_gloss_ai_layer, text.word_gloss_ai_layer);
  // the preview shows its first rows with the correction
  assert.notEqual(p.preview_file, f.card.preview_file);
  assert.equal(read(f, p.preview_file).library.texts[0].rows[1].russian, 'Привет, мир');
  assert.equal(sha(fs.readFileSync(path.join(f.works, path.basename(p.preview_file)))), p.preview_sha256);
  // the old body is still there (a device mid-download)
  assert.ok(fs.existsSync(path.join(f.works, path.basename(f.card.file))));
  assert.deepEqual(p.changes, [{ order_index: 1, field: 'russian', from: ['Здравствуй, мир'], to: 'Привет, мир' }]);
  // a row outside the preview leaves the preview as it was
  const r2 = await corr.apply(DOT, batch([{ order_index: 4, field: 'russian', expected: 'Море', replacement: 'Морской берег' }]), { idempotencyKey: 'k2' });
  const p2 = (await live.get('benyehuda', '777')).payload;
  assert.equal(r2.applied, 1); assert.equal(p2.revision, 2); assert.equal(p2.preview_file, p.preview_file);
  assert.equal(p2.changes.length, 2);
});

test('the server resolver reads the corrected body for agent and SEO', async t => {
  const { corr, pointers } = await setup(t);
  await corr.apply(DOT, batch([{ order_index: 0, field: 'russian', expected: 'Хорошая книга', replacement: 'Добрая книга' }]), { idempotencyKey: 'r1' });
  const p = pointers.get('777');
  Release.setLive('777', p);
  try { assert.equal(Release.publishedFile('777').name, path.basename(p.file)); assert.equal(Release.publishedFile('777').sha256, p.bundle_sha256); }
  finally { Release.setLive('777', null); }
  assert.equal(Release.publishedFile('777'), null);
});

test('rollback restores the row; history keeps every published text; a later correction blocks rolling back an earlier one', async t => {
  const { f, live, corr } = await setup(t);
  const a = await corr.apply(DOT, batch([{ order_index: 2, field: 'russian', expected: 'Введение', replacement: 'Вступление' }]), { idempotencyKey: 'a' });
  await corr.apply(DOT, batch([{ order_index: 2, field: 'russian', expected: 'Вступление', replacement: 'Предисловие' }]), { idempotencyKey: 'b' });
  const blocked = await corr.rollback(DOT, { batchId: a.batch_id });
  assert.equal(blocked.results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
  let p = (await live.get('benyehuda', '777')).payload;
  assert.deepEqual(p.changes[0], { order_index: 2, field: 'russian', from: ['Введение', 'Вступление'], to: 'Предисловие' });
  const c = await corr.apply(DOT, batch([{ order_index: 2, field: 'russian', expected: 'Предисловие', replacement: 'Введение' }]), { idempotencyKey: 'c' });
  assert.equal(c.applied, 1);
  p = (await live.get('benyehuda', '777')).payload;
  assert.equal(read(f, p.file).library.texts[0].rows[2].russian, 'Введение');
  assert.deepEqual(p.changes[0].from, ['Вступление', 'Предисловие']);
});

test('gloss corrections and input validation', async t => {
  const { live, corr, f } = await setup(t);
  const g = await corr.apply(DOT, batch([{ order_index: 0, field: 'gloss', expected: { glosses: [{ gloss: 'слово' }, { gloss: 'слово' }], mwe: [] }, replacement: { glosses: [{ gloss: 'книга' }, { gloss: 'хорошая' }], mwe: [] } }]), { idempotencyKey: 'g' });
  assert.equal(g.applied, 1);
  const p = (await live.get('benyehuda', '777')).payload;
  assert.deepEqual(read(f, p.word_gloss_ai.file).library.texts[0].word_gloss_ai_layer.rows[0].glosses, [{ gloss: 'книга' }, { gloss: 'хорошая' }]);
  assert.equal(p.preview_file, f.card.preview_file, 'a gloss leaves the preview');
  const bad = await corr.apply(DOT, batch([{ order_index: 9, field: 'russian', expected: 'x', replacement: 'y' }, { order_index: 1, field: 'russian', expected: 'x', replacement: 'a\nb' }]), { idempotencyKey: 'bad' });
  assert.deepEqual(bad.results.map(r => r.code), ['BY_ROW_NOT_FOUND', 'CORRECTION_REPLACEMENT_INVALID']);
  const none = await corr.apply(DOT, { batch: { label: 'x' }, targets: [{ work_id: '5', changes: [{ order_index: 0, expected: 'a', replacement: 'b' }] }] }, { idempotencyKey: 'n' });
  assert.equal(none.results[0].code, 'BY_WORK_NOT_CORRECTABLE');
  assert.throws(() => normalize({ batch: { label: 'x' }, targets: [{ work_id: 'abc', changes: [] }] }), /PUBLICATION_INPUT_INVALID/);
});

test('the Room: a copy of an older revision is updated in place; a row the learner edited keeps the learner text', async t => {
  const { f, corr, live } = await setup(t);
  await corr.apply(DOT, batch([{ order_index: 1, field: 'russian', expected: 'Здравствуй, мир', replacement: 'Привет, мир' }, { order_index: 2, field: 'russian', expected: 'Введение', replacement: 'Вступление' }]), { idempotencyKey: 'room' });
  const pointer = await live.get('benyehuda', '777');
  // a device copy imported from the catalog body; the learner rewrote row 2 by hand
  const sentences = [{ order_index: 0, ru: 'Хорошая книга' }, { order_index: 1, ru: 'Здравствуй, мир' }, { order_index: 2, ru: 'Моё введение' }, { order_index: 3, ru: 'Дом' }, { order_index: 4, ru: 'Море' }];
  let meta = { corpus: { byehuda_id: '777' }, public_learning: { edition_id: 'e'.repeat(64) } }, rebaseCall = null;
  const db = {
    dbQuery: async (sql, params) => params[0] === f.text.text_key ? [{ id: 42 }] : [],
    getTextById: async () => ({ id: 42, text_key: f.text.text_key, source_meta_json: JSON.stringify(meta) }),
    rebasePublicText: async (id, o) => {
      rebaseCall = o; let updated = 0, kept = 0;
      for (const c of o.rowChanges) { const s = sentences.find(x => x.order_index === c.order_index); if (s.ru === c.to) continue; if (c.from.includes(s.ru)) { s.ru = c.to; updated++; } else kept++; }
      meta = JSON.parse(o.sourceMetaJson); return { updated, kept };
    },
    getSentences: async () => sentences,
  };
  const fetch = async url => {
    if (url.startsWith('/api/live-editions/benyehuda/')) return { status: 200, ok: true, json: async () => ({ ok: true, live: true, payload: pointer.payload }) };
    const b = fs.readFileSync(path.join(f.works, path.basename(url.split('?')[0])));
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  };
  const remembered = [];
  const deps = { db, fetch, Edition: require('../public/js/benyehuda-learning-edition.js'), catalogVersion: 13, WordGlossAI: { remember: async (layer) => { remembered.push(layer); return { stored: layer.rows.length, rejected: 0 }; } } };
  const card = { id: '777', text_key: f.text.text_key, file: f.card.file, bundle_sha256: f.card.bundle_sha256, segments: 5, learning_edition_id: 'e'.repeat(64) };
  // a saved copy opens at once: the first open asks the server in the background, the next one applies the correction
  const first = await CM.ensureBenYehudaWork(card, deps, {});
  assert.equal(first.localId, 42); assert.equal(first.rebased, undefined); assert.equal(rebaseCall, null);
  await new Promise(r => setTimeout(r, 20));
  const got = await CM.ensureBenYehudaWork(card, deps, {});
  assert.equal(got.localId, 42); assert.deepEqual(got.rebased, { updated: 1, kept: 1 });
  assert.equal(sentences[1].ru, 'Привет, мир'); assert.equal(sentences[2].ru, 'Моё введение');
  assert.equal(meta.public_learning.correction_revision, 1); assert.equal(meta.corpus.byehuda_id, '777', 'the rest of the copy meta stays');
  assert.equal(rebaseCall.fromTextKey, rebaseCall.textKey);
  assert.ok(remembered.length >= 1);
  // a second open: the copy is current, nothing is rewritten
  rebaseCall = null;
  const again = await CM.ensureBenYehudaWork(card, deps, {});
  assert.equal(again.rebased, undefined); assert.equal(rebaseCall, null);
  // a pointer of another basis (a newer catalog in code) is not used
  const other = { ...card, bundle_sha256: 'f'.repeat(64) };
  const fresh = require('../public/js/corpus-materialize.js');
  const r3 = await fresh.ensureBenYehudaWork(other, deps, {});
  assert.equal(r3.rebased, undefined);
  // A direct assistant link must not require a second open to apply corrections.
  meta.public_learning.correction_revision = 0;
  sentences[1].ru = 'Здравствуй, мир';
  CM.forgetLivePointers();
  const direct = await CM.ensureBenYehudaWork(card,deps,{linked:true,expectedSnapshot:pointer.payload.bundle_sha256});
  assert.deepEqual(direct.rebased,{updated:1,kept:1});
  assert.equal(sentences[1].ru,'Привет, мир');
  assert.equal(sentences[2].ru,'Моё введение');
  await assert.rejects(CM.ensureBenYehudaWork(card,deps,{expectedSnapshot:'a'.repeat(64)}),/PUBLIC_WORK_SNAPSHOT_MISMATCH/);
});

test('the Room: a first download takes the corrected body named by the pointer', async t => {
  const { f, corr, live } = await setup(t);
  await corr.apply(DOT, batch([{ order_index: 3, field: 'russian', expected: 'Дом', replacement: 'Жилой дом' }]), { idempotencyKey: 'dl' });
  const pointer = await live.get('benyehuda', '777'), urls = [], imported = [];
  const db = { dbQuery: async () => imported.length ? [{ id: 9 }] : [], getTextById: async () => null, importBundle: async b => { imported.push(b); return {}; } };
  const fetch = async url => {
    urls.push(url);
    if (url.startsWith('/api/live-editions/')) return { status: 200, ok: true, json: async () => ({ ok: true, live: true, payload: pointer.payload }) };
    const b = fs.readFileSync(path.join(f.works, path.basename(url.split('?')[0])));
    return { ok: true, status: 200, arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.length) };
  };
  const card = { id: '777', text_key: f.text.text_key, file: f.card.file, bundle_sha256: f.card.bundle_sha256, segments: 5, learning_edition_id: 'e'.repeat(64) };
  const r = await require('../public/js/corpus-materialize.js').ensureBenYehudaWork(card, { db, fetch, Edition: require('../public/js/benyehuda-learning-edition.js'), catalogVersion: 13 }, {});
  assert.equal(r.imported, true);
  assert.ok(urls.some(u => u.startsWith('/data/benyehuda/' + pointer.payload.file)));
  assert.equal(imported[0].library.texts[0].rows[3].russian, 'Жилой дом');
});
