'use strict';
// Assistant connector stage A, Task 2: parts are checked at once, the server assembles the text and puts
// it in the owner's cloud copy of texts (owner-approved delivery, plan "Решения строителя" 1).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const sqlite3 = require('sqlite3');
const { createOrdersRepo, LEASE_MS } = require('../assistant/ordersRepo');
const { createOrderWork, INSTRUCTION_VERSION } = require('../assistant/orderWork');
const { rowGlossKey } = require('../publication/glossRowKey');

const mig = f => fs.readFileSync(path.join(__dirname, '..', 'migrations', f), 'utf8');
const exec = (db, s) => new Promise((res, rej) => db.exec(s, e => e ? rej(e) : res()));

const LINES = ['שלום עולם', 'מה שלומך', 'תודה רבה'];
const row = (he, extra = {}) => ({ he_plain: he, he_niqqud: he, translit: 'x', translit_ru: 'х', ru: 'п', en: 'e', ...extra });

async function fresh({ consent = true } = {}) {
  const db = new sqlite3.Database(':memory:');
  await exec(db, 'PRAGMA foreign_keys=ON;' + mig('020_identity.sql') + mig('122_assistant_orders.sql') + mig('153_my_library.sql'));
  await exec(db, "INSERT INTO users(id, role) VALUES ('ua','learner'),('ub','learner')");
  let t = Date.UTC(2026, 11, 10, 12, 0, 0);
  const clock = { now: () => new Date(t).toISOString(), add: ms => { t += ms; } };
  const repo = createOrdersRepo({ db, now: clock.now });
  const puts = [];
  const artifacts = {
    hasConsentVersioned: async () => ({ ok: consent, reconsent: false }),
    put: async (userId, deviceId, art, opts) => { puts.push({ userId, deviceId, art, opts }); return { ok: true, stored: true }; },
  };
  const work = createOrderWork({ repo, artifacts, quotaFor: () => 1000, now: clock.now, assistantName: async () => 'dot' });
  const o = await repo.create('ua', { inputs: [{ type: 'text', text: LINES.join('\n') }], title: 'Урок' });
  return { db, clock, repo, work, puts, o };
}

test('nextOrder returns lines, options and the versioned instruction', async () => {
  const { work, o } = await fresh();
  const got = await work.nextOrder('ua');
  assert.equal(got.order.order_id, o.order_id);
  assert.deepEqual(got.order.lines, LINES);
  assert.equal(got.instruction.version, INSTRUCTION_VERSION);
  assert.match(got.instruction.text, /submit_part/);
  assert.deepEqual(await work.nextOrder('ub'), { order: null });
});

test('submitPart rejects a row whose he_plain differs', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  const r = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row('שלום')] });
  assert.equal(r.ok, false); assert.equal(r.error, 'ORDER_TEXT_MISMATCH'); assert.equal(r.detail.row, 0);
});

test('he_plain matches after trim and niqqud removal', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  const r = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row('  שָׁלוֹם עוֹלָם ')] });
  assert.equal(r.ok, true, JSON.stringify(r));
});

test('submitPart rejects a missing required field, en is required unless the order turns it off', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  const r = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0], { ru: '' })] });
  assert.equal(r.error, 'ROW_FIELD_MISSING'); assert.deepEqual(r.detail, { row: 0, field: 'ru' });
  assert.equal((await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0])] })).ok, true);
});

test('submitPart outside the order range or with a wrong row count', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  assert.equal((await work.submitPart('ua', o.order_id, { row_from: 2, row_to: 3, rows: [row(LINES[2]), row('x')] })).error, 'PART_RANGE_INVALID');
  assert.equal((await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 1, rows: [row(LINES[0])] })).error, 'PART_RANGE_INVALID');
});

test('finishOrder with uncovered rows names them', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0])] });
  const r = await work.finishOrder('ua', o.order_id);
  assert.equal(r.ok, false); assert.equal(r.error, 'ORDER_ROWS_MISSING'); assert.deepEqual(r.missing_ranges, [[1, 2]]);
});

test('third failed finish moves the order to FAILED with the last code', async () => {
  const { work, repo, o } = await fresh(); await work.nextOrder('ua');
  for (let i = 0; i < 3; i++) await work.finishOrder('ua', o.order_id);
  const got = await repo.get('ua', o.order_id);
  assert.equal(got.status, 'FAILED'); assert.equal(got.last_error, 'ORDER_ROWS_MISSING');
});

test('finishOrder writes one text_bundle for the owner only; a second finish writes nothing', async () => {
  const { work, repo, puts, o } = await fresh(); await work.nextOrder('ua');
  const gl = rowGlossKey(row(LINES[0]));
  const r1 = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 1, rows: [row(LINES[0], { glosses: [{ gloss: 'мир' }, { gloss: 'мир' }] }), row(LINES[1])] });
  assert.equal(r1.ok, true);
  await work.submitPart('ua', o.order_id, { row_from: 2, row_to: 2, rows: [row(LINES[2], { en: 'thanks' })] });
  const done = await work.finishOrder('ua', o.order_id);
  assert.equal(done.ok, true); assert.equal(done.status, 'READY'); assert.equal(done.text_key, 'assistant:' + o.order_id);
  assert.equal(puts.length, 1);
  const p = puts[0];
  assert.equal(p.userId, 'ua'); assert.equal(p.art.artifact_key, done.text_key); assert.deepEqual(p.opts, { quotaBytes: 1000 });
  const text = p.art.payload.texts[0];
  assert.equal(p.art.payload.library, undefined);
  assert.equal(text.title, 'Урок'); assert.equal(text.provider, 'assistant');
  assert.equal(text.source_meta.assistant.name, 'dot'); assert.equal(text.source_meta.assistant.order_id, o.order_id);
  assert.deepEqual(text.rows.map(r => r.hebrew_plain), LINES);
  assert.equal(text.rows[2].english, 'thanks');
  assert.equal(text.word_gloss_ai_layer.rows[0].key, gl);
  const again = await work.finishOrder('ua', o.order_id);
  assert.equal(again.ok, true); assert.equal(again.text_key, done.text_key);
  assert.equal(puts.length, 1);
  const stored = await repo.get('ua', o.order_id);
  assert.equal(stored.inputs, null);
  assert.deepEqual(await repo.parts('ua', o.order_id), []);
});

test('a gloss row with the wrong word count is reported with the expected words, the order still delivers', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  const r = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 2, rows: [row(LINES[0], { glosses: [{ gloss: 'один' }] }), row(LINES[1]), row(LINES[2])] });
  assert.equal(r.ok, true);
  assert.equal(r.gloss_rows_rejected.length, 1);
  assert.deepEqual(r.gloss_rows_rejected[0], { row: 0, reason: 'GLOSS_COUNT_MISMATCH', words: ['שלום', 'עולם'] });
  assert.equal((await work.finishOrder('ua', o.order_id)).ok, true);
});

test('a part after lease expiry or after cancel is refused', async () => {
  const { work, repo, clock, o } = await fresh(); await work.nextOrder('ua');
  clock.add(LEASE_MS + 1);
  assert.equal((await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0])] })).error, 'ORDER_NOT_TAKEN');
  await work.nextOrder('ua');
  await repo.cancel('ua', o.order_id);
  assert.equal((await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0])] })).error, 'ORDER_STATE');
  assert.equal((await work.finishOrder('ua', o.order_id)).error, 'ORDER_STATE');
});

test('another user\'s order is not found', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  assert.equal((await work.submitPart('ub', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0])] })).error, 'ORDER_NOT_FOUND');
  assert.equal((await work.orderStatus('ub', o.order_id)).error, 'ORDER_NOT_FOUND');
});

test('declineOrder needs a reason and closes the order', async () => {
  const { work, repo, o } = await fresh(); await work.nextOrder('ua');
  assert.equal((await work.declineOrder('ua', o.order_id, '')).error, 'REASON_REQUIRED');
  assert.equal((await work.declineOrder('ua', o.order_id, 'не иврит')).ok, true);
  const got = await repo.get('ua', o.order_id);
  assert.equal(got.status, 'DECLINED'); assert.equal(got.last_error, 'не иврит');
});

test('finish without cloud consent fails honestly and keeps the parts', async () => {
  const { work, repo, o } = await fresh({ consent: false }); await work.nextOrder('ua');
  await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 2, rows: LINES.map(l => row(l)) });
  const r = await work.finishOrder('ua', o.order_id);
  assert.equal(r.error, 'CLOUD_CONSENT_REQUIRED');
  assert.equal((await repo.parts('ua', o.order_id)).length, 1);
});

// ── final review fixes ──
test('review: maqaf vs hyphen, bidi marks and geresh do not make a false mismatch; the error shows the expected line', async () => {
  const { createOrdersRepo: mk } = require('../assistant/ordersRepo');
  const { db } = await fresh();
  const repo = mk({ db });
  const puts = [];
  const work = createOrderWork({ repo, artifacts: { hasConsentVersioned: async () => ({ ok: true }), put: async (...a) => { puts.push(a); return { ok: true }; } } });
  const o = await repo.create('ub', { inputs: [{ type: 'text', text: 'בית־ספר גדול\n‏‏צה״ל בא׳\n‏' }] });
  const got = await work.nextOrder('ub');
  assert.deepEqual(got.order.lines, ['בית־ספר גדול', 'צה״ל בא׳']);
  const ok = await work.submitPart('ub', o.order_id, { row_from: 0, row_to: 1, rows: [row('בית-ספר גדול'), row('צה"ל בא\'')] });
  assert.equal(ok.ok, true, JSON.stringify(ok));
  const bad = await work.submitPart('ub', o.order_id, { row_from: 0, row_to: 0, rows: [row('בית')] });
  assert.equal(bad.detail.expected, 'בית־ספר גדול');
});

test('review: a pointed order line gives an unpointed hebrew_plain', async () => {
  const { createOrdersRepo: mk } = require('../assistant/ordersRepo');
  const { db } = await fresh();
  const repo = mk({ db }); const puts = [];
  const work = createOrderWork({ repo, artifacts: { hasConsentVersioned: async () => ({ ok: true }), put: async (u, d, art) => { puts.push(art); return { ok: true }; } } });
  const o = await repo.create('ub', { inputs: [{ type: 'text', text: 'שָׁלוֹם' }] });
  await work.nextOrder('ub');
  await work.submitPart('ub', o.order_id, { row_from: 0, row_to: 0, rows: [row('שלום')] });
  assert.equal((await work.finishOrder('ub', o.order_id)).ok, true);
  assert.equal(puts[0].payload.texts[0].rows[0].hebrew_plain, 'שלום');
});

test('review: an old-version cloud grant is refused honestly, not delivered into a paused sync', async () => {
  const { createOrdersRepo: mk } = require('../assistant/ordersRepo');
  const { db } = await fresh();
  const repo = mk({ db }); const puts = [];
  const work = createOrderWork({ repo, artifacts: { hasConsentVersioned: async () => ({ ok: false, reconsent: true }), put: async (...a) => { puts.push(a); return { ok: true }; } } });
  const o = await repo.create('ub', { inputs: [{ type: 'text', text: 'שלום' }] });
  await work.nextOrder('ub');
  await work.submitPart('ub', o.order_id, { row_from: 0, row_to: 0, rows: [row('שלום')] });
  const r = await work.finishOrder('ub', o.order_id);
  assert.equal(r.error, 'CLOUD_RECONSENT_REQUIRED');
  assert.equal(puts.length, 0);
  assert.equal((await repo.get('ub', o.order_id)).attempts, 0);
});

// Live 2026-12-11 («Тест Claude Duet»): row 1's layer was refused (a hyphenated word counts as two), the assistant sent
// that row again alone with the right layer and got ok, yet the material came without it — the parts were assembled in
// row order, so the first, wider part laid over the later fix. The part sent last wins.
test('a row sent again in a smaller part wins over the earlier wider part: its text and its layer', async () => {
  const { work, puts, o } = await fresh(); await work.nextOrder('ua');
  const r1 = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 2, rows: [row(LINES[0], { ru: 'старый', glosses: [{ gloss: 'один' }] }), row(LINES[1]), row(LINES[2])] });
  assert.equal(r1.gloss_rows_rejected.length, 1);
  const r2 = await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0], { ru: 'новый', glosses: [{ gloss: 'мир' }, { gloss: 'мир' }] })] });
  assert.equal(r2.ok, true); assert.equal(r2.gloss_rows_rejected, undefined);
  const done = await work.finishOrder('ua', o.order_id);
  assert.equal(done.ok, true);
  const text = puts[0].art.payload.texts[0];
  assert.equal(text.rows[0].russian, 'новый');
  assert.deepEqual(text.word_gloss_ai_layer.rows.map(g => g.order_index), [0]);
});

test('the same part sent again after a narrower one is the latest again', async () => {
  const { work, puts, o } = await fresh(); await work.nextOrder('ua');
  const wide = [row(LINES[0], { ru: 'A' }), row(LINES[1]), row(LINES[2])];
  await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 2, rows: wide });
  await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 0, rows: [row(LINES[0], { ru: 'B' })] });
  await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 2, rows: wide });
  await work.finishOrder('ua', o.order_id);
  assert.equal(puts[0].art.payload.texts[0].rows[0].russian, 'A');
});

// The assistant learns at the finish which rows went without the layer, so it can add them by a correction.
test('finish names the rows delivered without the layer when the order asked for it', async () => {
  const { work, o } = await fresh(); await work.nextOrder('ua');
  await work.submitPart('ua', o.order_id, { row_from: 0, row_to: 2, rows: [row(LINES[0], { glosses: [{ gloss: 'мир' }, { gloss: 'мир' }] }), row(LINES[1]), row(LINES[2], { glosses: [{ gloss: 'x' }] })] });
  const done = await work.finishOrder('ua', o.order_id);
  assert.equal(done.ok, true);
  assert.deepEqual(done.rows_without_context, [1, 2]);
});
