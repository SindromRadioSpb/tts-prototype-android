'use strict';
// dot-editor corrections, wave 2: News articles and «Обзор дня» (docs/superpowers/plans/2026-12-01-dot-corrections-w2-news.md).
const test = require('node:test'), assert = require('node:assert/strict');
const crypto = require('node:crypto');
const C = require('../news/newsPackCore');
const { createNewsRepo } = require('../db/newsRepo');
const { canonicalJson } = require('../news/newsSnapshot');
const { rowGlossKey } = require('../publication/glossRowKey');
const { openDb } = require('./helpers/newsDb.cjs');
const { fixtureArticle, fixturePack } = require('./helpers/newsFixture.cjs');

const NOW = Date.parse('2026-11-12T08:00:00+02:00');
const OWNER = { id: 'owner', kind: 'owner' }, DOT = { id: 'ed_dot', kind: 'editor' };
const run = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, e => e ? rej(e) : res()));
const get = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

async function setup(t, { article = fixtureArticle() } = {}) {
  const db = await openDb(['086_news_offloads.sql', '105_publication_corrections.sql', '106_news_overview_corrected.sql']);
  t.after(() => new Promise(r => db.close(r)));
  const refreshed = [];
  const repo = createNewsRepo({ db, now: () => NOW, index: { refresh: async keys => { refreshed.push(...keys); return {}; } } });
  const r = await repo.ingestPack(OWNER, fixturePack([article]));
  const articleId = r.items[0].article_id, workId = articleId + '.b1';
  // A «В контексте (ИИ)» layer keyed like the browser keys it, so the re-keying is visible.
  const w = await get(db, 'SELECT snapshot_json FROM news_works WHERE work_id=?', [workId]);
  const snap = JSON.parse(w.snapshot_json), text = snap.library.texts[0];
  text.word_gloss_ai_layer = { schema: 'word-gloss-ai-layer-v1', rows: text.rows.map(row => ({ order_index: row.order_index, key: rowGlossKey(row), model: 'm', glosses: Array.from({ length: Number(rowGlossKey(row).split(':')[1]) }, (_, i) => ({ gloss: 'w' + i })), mwe: [] })) };
  await run(db, 'UPDATE news_works SET snapshot_json=?, snapshot_sha256=? WHERE work_id=?', [JSON.stringify(snap), sha(canonicalJson(snap)), workId]);
  refreshed.length = 0;
  return { db, repo, articleId, workId, refreshed };
}
const fix = (workId, changes, label = 'аудит') => ({ batch: { label }, targets: [{ work_id: workId, changes }] });
const work = async (s) => s.repo.getWork('ynet', s.workId);

test('a row correction goes live: snapshot, article body and gloss key follow; the Room gets the lineage', async t => {
  const s = await setup(t);
  const before = await work(s);
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 1, expected: 'Это был только первый этап.', replacement: 'Это был лишь первый этап.', defect: 'тест' }]), { idempotencyKey: 'k1' });
  assert.equal(r.applied, 1); assert.equal(r.rejected, 0); assert.equal(r.source, 'dot'); assert.equal(r.state, 'done');
  const after = await work(s);
  const row = after.item.snapshot.library.texts[0].rows[1];
  assert.equal(row.russian, 'Это был лишь первый этап.');
  assert.equal(row.edit_meta._studio_material.field_meta.ru.provider, 'dot');
  assert.notEqual(after.item.snapshot_sha256, before.item.snapshot_sha256);
  assert.equal(after.item.snapshot_sha256, sha(canonicalJson(after.item.snapshot)), 'stored sha is the snapshot hash');
  const layerRow = after.item.snapshot.library.texts[0].word_gloss_ai_layer.rows[1];
  assert.equal(layerRow.key, rowGlossKey(row), 'the gloss row follows the corrected translation');
  const body = JSON.parse((await get(s.db, 'SELECT body_json FROM news_articles WHERE article_id=?', [s.articleId])).body_json);
  assert.equal(body.learning.versions[0].rows[1].ru, 'Это был лишь первый этап.');
  assert.deepEqual(after.continuity.predecessors, [{ snapshot_sha256: before.item.snapshot_sha256, changes: [{ order_index: 1, field: 'russian', from: 'Это был только первый этап.', to: 'Это был лишь первый этап.' }] }]);
  // Untouched rows keep every byte.
  assert.deepEqual(after.item.snapshot.library.texts[0].rows[0], before.item.snapshot.library.texts[0].rows[0]);
  assert.deepEqual(s.refreshed, [s.articleId]);
});

test('"expected" mismatch is refused alone; forbidden field and bad replacement have codes', async t => {
  const s = await setup(t);
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [
    { order_index: 0, expected: 'не то', replacement: 'X' },
    { order_index: 2, expected: 'Теперь комиссия проверит детали.', replacement: 'Теперь комиссия рассмотрит детали.' },
    { order_index: 1, field: 'hebrew_plain', expected: 'a', replacement: 'b' },
    { order_index: 1, expected: 'Это был только первый этап.', replacement: 'две\nстроки' },
    { order_index: 9, expected: 'a', replacement: 'b' },
  ]), { idempotencyKey: 'k2' });
  const codes = r.targets[0].results.map(x => x.code || x.status);
  assert.deepEqual(codes, ['CORRECTION_EXPECTED_MISMATCH', 'applied', 'CORRECTION_REPLACEMENT_INVALID', 'CORRECTION_ROW_NOT_FOUND', 'CORRECTION_FIELD_FORBIDDEN']);
  assert.equal(r.applied, 1); assert.equal(r.rejected, 4);
});

test('title_ru changes every level, the article row and the snapshot meta; lineage with no row changes', async t => {
  const s = await setup(t);
  const before = await work(s);
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ field: 'title_ru', expected: 'Бюджет прошёл первое чтение', replacement: 'Бюджет принят в первом чтении' }]), { idempotencyKey: 'k3' });
  assert.equal(r.applied, 1);
  const a = await get(s.db, 'SELECT title_ru, title_norm FROM news_articles');
  assert.equal(a.title_ru, 'Бюджет принят в первом чтении'); assert.match(a.title_norm, /принят/);
  const after = await work(s);
  assert.equal(after.item.snapshot.library.texts[0].source_meta.news.title_ru, 'Бюджет принят в первом чтении');
  assert.deepEqual(after.continuity.predecessors, [{ snapshot_sha256: before.item.snapshot_sha256, changes: [] }]);
});

test('an offloaded day, a card and an unknown article are refused with their codes', async t => {
  const s = await setup(t);
  await run(s.db, "UPDATE news_articles SET offloaded_day='2026-11-12'");
  let r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 0, expected: 'x', replacement: 'y' }]), { idempotencyKey: 'k4' });
  assert.equal(r.targets[0].results[0].code, 'NEWS_OFFLOADED');
  await run(s.db, "UPDATE news_articles SET offloaded_day=NULL, tier='card', body_json=NULL");
  r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 0, expected: 'x', replacement: 'y' }]), { idempotencyKey: 'k5' });
  assert.equal(r.targets[0].results[0].code, 'NEWS_NOT_EDITABLE');
  r = await s.repo.applyCorrections(DOT, fix('na_' + 'f'.repeat(24) + '.b1', [{ order_index: 0, expected: 'x', replacement: 'y' }]), { idempotencyKey: 'k6' });
  assert.equal(r.targets[0].results[0].code, 'NEWS_NOT_FOUND');
});

test('the same batch twice is one batch; an offloaded refusal is tried again under the same key', async t => {
  const s = await setup(t);
  const body = fix(s.workId, [{ order_index: 0, expected: 'Вчера ночью Кнессет сказал «да» бюджету.', replacement: 'Вчера вечером Кнессет сказал «да» бюджету.' }]);
  await run(s.db, "UPDATE news_articles SET offloaded_day='2026-11-12'");
  const a = await s.repo.applyCorrections(DOT, body, { idempotencyKey: 'same' });
  assert.equal(a.targets[0].results[0].code, 'NEWS_OFFLOADED');
  await run(s.db, 'UPDATE news_articles SET offloaded_day=NULL');
  const b = await s.repo.applyCorrections(DOT, body, { idempotencyKey: 'same' });
  assert.notEqual(b.batch_id, a.batch_id); assert.equal(b.applied, 1);
  const c = await s.repo.applyCorrections(DOT, body, { idempotencyKey: 'same' });
  assert.equal(c.batch_id, b.batch_id);
  assert.equal((await get(s.db, 'SELECT COUNT(*) n FROM publication_correction_batches')).n, 2);
});

test('rollback of a batch and of one correction; a later revision of the article refuses the rollback', async t => {
  const s = await setup(t);
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [
    { order_index: 0, expected: 'Вчера ночью Кнессет сказал «да» бюджету.', replacement: 'A' },
    { order_index: 2, expected: 'Теперь комиссия проверит детали.', replacement: 'B' }]), { idempotencyKey: 'k7' });
  const one = r.targets[0].results[0].correction_id;
  const back1 = await s.repo.rollbackCorrections(OWNER, { correctionId: one }, { source: 'owner' });
  assert.equal(back1.applied, 1); assert.equal(back1.rolled_back_of, r.batch_id); assert.equal(back1.source, 'owner');
  assert.equal((await work(s)).item.snapshot.library.texts[0].rows[0].russian, 'Вчера ночью Кнессет сказал «да» бюджету.');
  assert.equal((await get(s.db, 'SELECT status FROM publication_corrections WHERE correction_id=?', [one])).status, 'rolled_back');
  const back2 = await s.repo.rollbackCorrections(OWNER, { batchId: r.batch_id }, {});
  assert.equal(back2.applied, 1, 'only the row still applied is rolled back');
  assert.equal((await work(s)).item.snapshot.library.texts[0].rows[2].russian, 'Теперь комиссия проверит детали.');
  // Corrected again, then dot re-uploads the article: the old correction can no longer be rolled back silently.
  const again = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 2, expected: 'Теперь комиссия проверит детали.', replacement: 'C' }]), { idempotencyKey: 'k8' });
  const rows = fixtureArticle().learning.versions[0].rows.map((x, i) => i === 2 ? { ...x, ru: 'Комиссия займётся деталями.' } : x);
  await s.repo.ingestPack(OWNER, fixturePack([fixtureArticle({ revision: 2, learning: { versions: [{ level: 'B1', rows }] } })]));
  const back3 = await s.repo.rollbackCorrections(OWNER, { batchId: again.batch_id }, {});
  assert.equal(back3.targets[0].results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
  await assert.rejects(s.repo.rollbackCorrections(OWNER, { batchId: 'pcb_nope' }, {}), e => e.code === 'CORRECTION_NOT_FOUND');
});

test('«Обзор дня»: correction, kept against a later edition pack, released when the outlet changes the title', async t => {
  const s = await setup(t);
  const url = 'https://www.ynet.co.il/news/article/ov1', key = C.articleKey('ynet', C.canonicalizeUrl(url));
  await run(s.db, `INSERT INTO news_overview_items(item_key, day, story_key, outlet_id, url, title_he, title_ru, lead_he, lead_ru, paywalled, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,?,0,'t','t')`, [key, '2026-11-12', 'S1', 'ynet', url, 'כותרת', 'По его оценке, заголовок', 'פתיח', 'Вводка']);
  const r = await s.repo.applyCorrections(DOT, { batch: { label: 'обзор' }, targets: [{ item_key: key, changes: [
    { field: 'title_ru', expected: 'По его оценке, заголовок', replacement: 'Заголовок' },
    { field: 'subtitle_ru', expected: '', replacement: 'Подзаголовок' }] }] }, { idempotencyKey: 'k9' });
  assert.deepEqual(r.targets[0].results.map(x => x.code || x.status), ['applied', 'CORRECTION_FIELD_FORBIDDEN']);
  assert.equal(r.targets[0].results[0].field, 'title_ru');
  let row = await get(s.db, 'SELECT * FROM news_overview_items WHERE item_key=?', [key]);
  assert.equal(row.title_ru, 'Заголовок'); assert.deepEqual(JSON.parse(row.corrected_json), { title_ru: true });
  const list = await s.repo.listCorrections({});
  assert.equal(list[0].corrections[0].slug, 'news-overview-2026-11-12');
  const ov = (title_ru, extra = {}) => ({ schema: 'linguistpro-news-overview', schema_version: 1, day: '2026-11-12', stories: [{ story_key: 'S1', items: [{ outlet_id: 'ynet', url, title_he: 'כותרת', title_ru, ...extra }] }] });
  const { createOverviewItems } = require('../db/newsOverviewItems');
  const items = createOverviewItems({ db: s.db, now: () => NOW });
  await items.upsert(ov('По его оценке, заголовок'));
  row = await get(s.db, 'SELECT * FROM news_overview_items WHERE item_key=?', [key]);
  assert.equal(row.title_ru, 'Заголовок', 'a later pack does not bring the old wording back');
  await items.upsert(ov('Новый заголовок', { changed: true, title_he: 'כותרת חדשה' }));
  row = await get(s.db, 'SELECT * FROM news_overview_items WHERE item_key=?', [key]);
  assert.equal(row.title_ru, 'Новый заголовок'); assert.equal(row.corrected_json, null);
  const back = await s.repo.rollbackCorrections(OWNER, { batchId: r.batch_id }, {});
  assert.equal(back.targets[0].results[0].code, 'CORRECTION_EXPECTED_MISMATCH');
  const missing = await s.repo.applyCorrections(DOT, { batch: { label: 'x' }, targets: [{ item_key: 'na_' + '0'.repeat(24), changes: [{ field: 'title_ru', expected: 'a', replacement: 'b' }] }] }, {});
  assert.equal(missing.targets[0].results[0].code, 'OVERVIEW_ITEM_NOT_FOUND');
});

test('ownership: the journal tab hands News references to News only', async t => {
  const s = await setup(t);
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 0, expected: 'Вчера ночью Кнессет сказал «да» бюджету.', replacement: 'A' }]), {});
  assert.equal(await s.repo.ownsCorrection({ batchId: r.batch_id }), true);
  assert.equal(await s.repo.ownsCorrection({ correctionId: r.targets[0].results[0].correction_id }), true);
  assert.equal(await s.repo.ownsCorrection({ batchId: 'pcb_other' }), false);
  await assert.rejects(s.repo.applyCorrections(DOT, { batch: { label: '' }, targets: [] }, {}), e => e.code === 'PUBLICATION_INPUT_INVALID');
});

// Review of wave 2: a rollback returns to the earlier text, never to the earlier bytes (immutable snapshot address,
// lineage keyed by the new snapshot), and a learner holding any snapshot of the chain is offered the way forward.
test('title fix → rollback → fix → rollback: every snapshot is new and each older one leads to the current', async t => {
  const s = await setup(t);
  const A = (await work(s)).item.snapshot_sha256;
  const T0 = 'Бюджет прошёл первое чтение';
  const fixTitle = (from, to, key) => s.repo.applyCorrections(DOT, fix(s.workId, [{ field: 'title_ru', expected: from, replacement: to }]), { idempotencyKey: key });
  const b1 = await fixTitle(T0, 'Т1', 't1');
  const B = (await work(s)).item.snapshot_sha256;
  await s.repo.rollbackCorrections(OWNER, { batchId: b1.batch_id }, {});
  const A2 = (await work(s)).item.snapshot_sha256;
  const b2 = await fixTitle(T0, 'Т2', 't2');
  const C = (await work(s)).item.snapshot_sha256;
  await s.repo.rollbackCorrections(OWNER, { batchId: b2.batch_id }, {});
  const now = await work(s);
  assert.equal(now.item.snapshot.library.texts[0].source_meta.news.title_ru, T0);
  const shas = [A, B, A2, C, now.item.snapshot_sha256];
  assert.equal(new Set(shas).size, 5, 'no snapshot repeats');
  const preds = now.continuity.predecessors.map(p => p.snapshot_sha256);
  for (const old of [A, B, A2, C]) assert.ok(preds.includes(old), 'a learner on ' + old.slice(0, 8) + ' is led forward');
});

test('a rollback repeated returns the same batch; it commits with the originals marked rolled back', async t => {
  const s = await setup(t);
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 0, expected: 'Вчера ночью Кнессет сказал «да» бюджету.', replacement: 'A' }]), {});
  const one = await s.repo.rollbackCorrections(OWNER, { batchId: r.batch_id }, {});
  const two = await s.repo.rollbackCorrections(OWNER, { batchId: r.batch_id }, {});
  assert.equal(two.batch_id, one.batch_id);
  assert.equal((await get(s.db, "SELECT COUNT(*) n FROM publication_corrections WHERE batch_id=? AND status='rolled_back'", [r.batch_id])).n, 1);
});

test('«Обзор дня»: a rollback restores an empty field and lets later packs improve the item again', async t => {
  const s = await setup(t);
  const url = 'https://www.ynet.co.il/news/article/ov2', key = C.articleKey('ynet', C.canonicalizeUrl(url));
  await run(s.db, `INSERT INTO news_overview_items(item_key, day, story_key, outlet_id, url, title_he, title_ru, lead_he, lead_ru, paywalled, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?,NULL,0,'t','t')`, [key, '2026-11-12', 'S1', 'ynet', url, 'כותרת', 'Заголовок', 'פתיח']);
  const r = await s.repo.applyCorrections(DOT, { batch: { label: 'обзор' }, targets: [{ item_key: key, changes: [{ field: 'lead_ru', expected: '', replacement: 'Вводка' }] }] }, {});
  assert.equal(r.applied, 1);
  const back = await s.repo.rollbackCorrections(OWNER, { batchId: r.batch_id }, {});
  assert.equal(back.applied, 1);
  const row = await get(s.db, 'SELECT lead_ru, corrected_json FROM news_overview_items WHERE item_key=?', [key]);
  assert.equal(row.lead_ru, null); assert.equal(row.corrected_json, null);
});

test('«В контексте (ИИ)» of an article: a row is corrected live, the body keeps its translation, a rollback restores it', async t => {
  const s = await setup(t);
  const before = await work(s);
  const text0 = before.item.snapshot.library.texts[0], entry = text0.word_gloss_ai_layer.rows[1];
  const n = entry.glosses.length;
  const replacement = { glosses: Array.from({ length: n }, (_, i) => ({ gloss: 'смысл' + i })), mwe: [{ from: 0, to: 1, gloss: 'это было' }] };
  const r = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 1, field: 'gloss', expected: { glosses: entry.glosses, mwe: entry.mwe }, replacement }]), { idempotencyKey: 'g1' });
  assert.equal(r.applied, 1, JSON.stringify(r.targets));
  const after = await work(s);
  const row = after.item.snapshot.library.texts[0].word_gloss_ai_layer.rows[1];
  assert.equal(row.glosses[0].gloss, 'смысл0'); assert.equal(row.mwe[0].gloss, 'это было'); assert.equal(row.key, entry.key);
  assert.equal(after.item.snapshot.library.texts[0].rows[1].russian, text0.rows[1].russian);
  assert.deepEqual(after.continuity.predecessors[0].changes.map(c => c.field + ':' + c.order_index), ['gloss:1']);
  const body = JSON.parse((await get(s.db, 'SELECT body_json FROM news_articles')).body_json);
  assert.equal(body.learning.versions[0].rows[1].ru, text0.rows[1].russian, 'the body has no layer; its translation stays');
  const back = await s.repo.rollbackCorrections(OWNER, { batchId: r.batch_id }, {});
  assert.equal(back.applied, 1);
  assert.equal((await work(s)).item.snapshot.library.texts[0].word_gloss_ai_layer.rows[1].glosses[0].gloss, entry.glosses[0].gloss);
  assert.equal((await work(s)).item.snapshot.library.texts[0].word_gloss_ai_layer.rows[1].model, 'm', 'the rollback restores the row exactly');
  const bad = await s.repo.applyCorrections(DOT, fix(s.workId, [{ order_index: 1, field: 'gloss', expected: { glosses: entry.glosses, mwe: entry.mwe }, replacement: { glosses: [{ gloss: 'одно' }] } }]), {});
  assert.equal(bad.targets[0].results[0].code, 'CORRECTION_GLOSS_INVALID');
});
