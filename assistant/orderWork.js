'use strict';
// The assistant's side of an order (spec 2026-12-10 §7.2): take, submit parts checked at once, finish.
// The server assembles the text exactly like dot's text materials (mediaqueue/dotCorpora#textMaterial) and
// puts it in the owner's cloud copy of texts (learner_artifacts text_bundle) — the device's ☁ sync brings it
// into "My materials". Owner-approved delivery (plan 2026-12-10-assistant-connector-probe, decision 1).
const fs = require('node:fs');
const path = require('node:path');
const { orderLines } = require('./ordersRepo');
const { FIELDS } = require('../mediaqueue/dotCorpora');
const MaterialArchive = require('../publication/materialArchive');
const { rowGlossKey, rowGlossInput } = require('../publication/glossRowKey');

const INSTRUCTION_TEXT = fs.readFileSync(path.join(__dirname, 'instruction.md'), 'utf8');
const INSTRUCTION_VERSION = Number((/^version:\s*(\d+)/.exec(INSTRUCTION_TEXT) || [])[1]);
const FIELD_MAX = 8000;
const FAILS_MAX = 3;
const OPEN = ['QUEUED', 'TAKEN'];

// Order line vs the assistant's he_plain: compared after the same normalisation on both sides — no bidi
// controls, no niqqud/cantillation (the maqaf stays, as a hyphen), geresh/gershayim as ASCII quotes.
const { hebrewMatchKey: plainHebrew, unpointed } = require('./ordersRepo');
const err = (error, extra = {}) => ({ ok: false, error, ...extra });
// The person's choices in the order dialog; an absent key means "on".
const on = (options, k) => !(options && options[k] === false);
const required = options => ['he_plain', 'ru']
  .concat(on(options, 'niqqud') ? ['he_niqqud'] : [], on(options, 'translit') ? ['translit', 'translit_ru'] : [], on(options, 'en') ? ['en'] : []);

function createOrderWork({ repo, artifacts, quotaFor = () => null, now = () => new Date().toISOString(), assistantName = async () => '' }) {
  // The order must be this person's and held by the assistant right now.
  async function held(userId, orderId, { allowReady = false } = {}) {
    const o = await repo.get(userId, orderId);
    if (!o) return { fail: err('ORDER_NOT_FOUND') };
    if (allowReady && o.status === 'READY') return { o };
    if (o.status !== 'TAKEN') return { fail: err('ORDER_STATE', { status: o.status }) };
    if (!o.lease_until || o.lease_until < now()) return { fail: err('ORDER_NOT_TAKEN') };
    return { o };
  }

  async function nextOrder(userId) {
    const o = await repo.take(userId);
    if (!o) return { order: null };
    const lines = orderLines(o.inputs);
    const resume = o.retry ? { retry: true, missing_ranges: coverage(await repo.parts(userId, o.order_id), lines.length).missing } : {};
    return { order: { order_id: o.order_id, title: o.title, lines, options: o.options, lease_until: o.lease_until, ...resume },
      instruction: { version: INSTRUCTION_VERSION, text: INSTRUCTION_TEXT } };
  }

  function checkRow(r, i, line, options) {
    if (!r || typeof r !== 'object') return err('ROW_FIELD_MISSING', { detail: { row: i, field: 'row' } });
    if (plainHebrew(r.he_plain) !== plainHebrew(line)) return err('ORDER_TEXT_MISMATCH', { detail: { row: i, expected: line } });
    for (const f of required(options)) {
      const v = r[f];
      if (typeof v !== 'string' || !v.trim()) return err('ROW_FIELD_MISSING', { detail: { row: i, field: f } });
      if (v.length > FIELD_MAX) return err('ROW_FIELD_TOO_LONG', { detail: { row: i, field: f } });
    }
    return null;
  }

  // The row as the device stores it (same field map as dot's text materials).
  function tableRow(r, i, line) {
    const row = { order_index: i };
    for (const [from, to] of Object.entries(FIELDS)) row[to] = typeof r[from] === 'string' ? r[from].trim() : '';
    row.hebrew_plain = unpointed(line);
    row.edit_meta = { _studio_material: { schema: 'material-projection-v1', imported: true, field_meta: MaterialArchive.boundedFieldMeta(r.field_meta) } };
    return row;
  }
  function glossRow(r, i, row, model) {
    if (!Array.isArray(r.glosses) || !r.glosses.length) return null;
    return { order_index: i, key: rowGlossKey(row), model: String(model || 'assistant').slice(0, 80),
      glosses: r.glosses.map(g => ({ gloss: String(g && g.gloss || '') })), mwe: Array.isArray(r.mwe) ? r.mwe : [] };
  }

  async function submitPart(userId, orderId, { row_from, row_to, rows, } = {}) {
    const { o, fail } = await held(userId, orderId);
    if (fail) return fail;
    const lines = orderLines(o.inputs);
    if (!Number.isInteger(row_from) || !Number.isInteger(row_to) || row_from < 0 || row_to < row_from || row_to >= lines.length
      || !Array.isArray(rows) || rows.length !== row_to - row_from + 1) {
      await repo.event(orderId, userId, 'part_rejected', { code: 'PART_RANGE_INVALID', row_from, row_to });
      return err('PART_RANGE_INVALID', { detail: { lines: lines.length } });
    }
    for (let k = 0; k < rows.length; k++) {
      const bad = checkRow(rows[k], row_from + k, lines[row_from + k], o.options);
      if (bad) { await repo.event(orderId, userId, 'part_rejected', { code: bad.error, row_from, row_to, ...bad.detail }); return bad; }
    }
    const model = await assistantName(userId);
    const table = rows.map((r, k) => tableRow(r, row_from + k, lines[row_from + k]));
    const gloss = [], gloss_rows_rejected = [];
    rows.forEach((r, k) => {
      const g = on(o.options, 'context') ? glossRow(r, row_from + k, table[k], model) : null;
      if (!g) return;
      const rep = MaterialArchive.wordGlossLayerReport({ schema: 'word-gloss-ai-layer-v1', rows: [g] }, lines.length);
      if (rep.layer) gloss.push(rep.layer.rows[0]);
      else {
        const input = rowGlossInput(table[k]);
        gloss_rows_rejected.push({ row: row_from + k, reason: rep.rejected[0] ? rep.rejected[0].reason : 'SCHEMA_INVALID', words: input ? input.words.map(w => w.w) : [] });
      }
    });
    const stored = await repo.putPart(userId, orderId, { from: row_from, to: row_to, body: { table, gloss } });
    await repo.event(orderId, userId, 'part_accepted', { row_from, row_to, stored: stored.stored, gloss_rows: gloss.length, gloss_rejected: gloss_rows_rejected.length });
    const covered = coverage(await repo.parts(userId, orderId), lines.length);
    return { ok: true, accepted_rows: rows.length, missing_ranges: covered.missing, ...(gloss_rows_rejected.length ? { gloss_rows_rejected } : {}) };
  }

  // The latest part wins for each row; missing ranges are listed inclusive.
  function coverage(parts, n) {
    const rows = new Array(n).fill(null), gloss = new Array(n).fill(null);
    for (const p of parts) {
      for (const r of (p.body && p.body.table) || []) if (r.order_index >= p.from && r.order_index <= p.to) rows[r.order_index] = r;
      for (let i = p.from; i <= p.to; i++) gloss[i] = null;
      for (const g of (p.body && p.body.gloss) || []) gloss[g.order_index] = g;
    }
    const missing = [];
    for (let i = 0; i < n; i++) if (!rows[i]) { if (missing.length && missing[missing.length - 1][1] === i - 1) missing[missing.length - 1][1] = i; else missing.push([i, i]); }
    return { rows, gloss: gloss.filter(Boolean), missing };
  }

  async function finishOrder(userId, orderId) {
    const { o, fail } = await held(userId, orderId, { allowReady: true });
    if (fail) return fail;
    if (o.status === 'READY') return { ok: true, status: 'READY', text_key: o.result_key };
    const lines = orderLines(o.inputs);
    const c = coverage(await repo.parts(userId, orderId), lines.length);
    if (c.missing.length) return defect(userId, o, 'ORDER_ROWS_MISSING', { missing_ranges: c.missing });
    // The device syncs only under the current consent map: an old grant would leave the material unseen.
    const consent = await artifacts.hasConsentVersioned(userId);
    if (!consent || !consent.ok) {
      const code = consent && consent.reconsent ? 'CLOUD_RECONSENT_REQUIRED' : 'CLOUD_CONSENT_REQUIRED';
      await repo.event(orderId, userId, 'finish_refused', { code });
      return err(code);
    }
    const at = now(), name = await assistantName(userId), textKey = 'assistant:' + o.order_id;
    // Provenance the device keeps: the text's source_meta and each row's translation provider (the Room's
    // provider filter reads both).
    const rows = c.rows.map(r => ({ ...r, translation_provider: 'assistant', translation_meta: { assistant_name: name, order_id: o.order_id } }));
    const text = {
      title: o.title || lines[0].slice(0, 80), topic: '', level: '', tags: Array.isArray(o.tags) ? o.tags : [], language: 'he',
      text_key: textKey, provider: 'assistant', updated_at: at, created_at: at,
      source_meta: { provider: 'assistant', assistant: { name, order_id: o.order_id, ordered_at: o.created_at, delivered_at: at, gloss_rows: c.gloss.length } },
      rows,
      ...(c.gloss.length ? { word_gloss_ai_layer: { schema: 'word-gloss-ai-layer-v1', rows: c.gloss } } : {}),
    };
    const put = await artifacts.put(userId, 'assistant', { artifact_key: textKey, updated_at: at, payload: { texts: [text] } },
      { quotaBytes: await quotaFor(userId) });
    if (!put || put.ok === false) {
      await repo.event(orderId, userId, 'finish_refused', { code: put && put.error || 'DELIVERY_FAILED' });
      return err(put && put.error || 'DELIVERY_FAILED');
    }
    const moved = await repo.setStatus(userId, orderId, ['TAKEN'], 'READY', { result_key: textKey, delivered_at: at, inputs_json: null });
    if (!moved) return err('ORDER_STATE');
    await repo.dropParts(userId, orderId);
    await repo.event(orderId, userId, 'ready', { rows: lines.length, gloss_rows: c.gloss.length });
    return { ok: true, status: 'READY', text_key: textKey };
  }

  async function defect(userId, o, code, extra) {
    const attempts = await repo.recordFailure(userId, o.order_id, code);
    await repo.event(o.order_id, userId, 'finish_rejected', { code, attempts });
    if (attempts >= FAILS_MAX) {
      await repo.setStatus(userId, o.order_id, OPEN, 'FAILED', {});
      await repo.dropParts(userId, o.order_id);
      await repo.event(o.order_id, userId, 'failed', { code });
    }
    return err(code, { ...extra, attempts });
  }

  async function declineOrder(userId, orderId, reason) {
    const why = String(reason || '').trim().slice(0, 500);
    const o = await repo.get(userId, orderId);
    if (!o) return err('ORDER_NOT_FOUND');
    if (!why) return err('REASON_REQUIRED');
    if (!(await repo.setStatus(userId, orderId, OPEN, 'DECLINED', { last_error: why }))) return err('ORDER_STATE', { status: o.status });
    await repo.dropParts(userId, orderId);
    await repo.event(orderId, userId, 'declined', { reason: why });
    return { ok: true, status: 'DECLINED' };
  }

  async function orderStatus(userId, orderId) {
    const o = await repo.get(userId, orderId);
    if (!o) return err('ORDER_NOT_FOUND');
    const lines = o.inputs ? orderLines(o.inputs).length : null;
    const missing = o.status === 'TAKEN' && lines ? coverage(await repo.parts(userId, orderId), lines).missing : [];
    return { ok: true, order_id: o.order_id, status: o.status, lease_until: o.lease_until, attempts: o.attempts, last_error: o.last_error, missing_ranges: missing };
  }

  return { nextOrder, submitPart, finishOrder, declineOrder, orderStatus };
}

module.exports = { createOrderWork, INSTRUCTION_VERSION, plainHebrew };
