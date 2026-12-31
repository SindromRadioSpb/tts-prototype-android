'use strict';
// A person's orders to their own AI assistant (migration 122; spec 2026-12-10 §7.2).
// Every query is scoped by user_id: the store never hands one person's order to another. A store also works for one
// executor: the personal assistant and dot (books of the library, migration 153) never see each other's orders.
const crypto = require('node:crypto');

const LEASE_MS = 4 * 3600 * 1000;
const OPEN_MAX = 20;
const LINES_MAX = 1000;
const OPEN = ['QUEUED', 'TAKEN'];

const run = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const get = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));
const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const fail = (code, detail) => Object.assign(new Error(code), { code, detail });
const parse = (s, d) => { try { return s == null ? d : JSON.parse(s); } catch (_) { return d; } };
const sha = s => crypto.createHash('sha256').update(s).digest('hex');

// The order's text as lines: one table row per non-empty line, trimmed.
const BIDI = /[‎‏‪-‮⁦-⁩﻿]/g;
function orderLines(inputs) {
  const t = (inputs || []).find(x => x && x.type === 'text');
  if (t?.source?.kind === 'book') return t.source.lines.map(l => l.text ?? '');   // a part of a study book: an unread page is an empty line
  if (t?.source?.kind === 'knowledge') return require('./knowledgeLesson').lessonRows(t.text.replace(BIDI, ''), t.source.library === true);
  return t ? String(t.text || '').split(/\r?\n/).map(s => s.replace(BIDI, '').trim()).filter(Boolean) : [];
}
// Hebrew without niqqud and cantillation (U+0591–U+05C7 except the maqaf U+05BE, which joins words).
const unpointed = s => String(s == null ? '' : s).normalize('NFC').replace(BIDI, '').replace(/[֑-ֽֿ-ׇ]/g, '').trim();
// What an order line and an assistant's he_plain are compared by.
function hebrewMatchKey(s) {
  return unpointed(String(s == null ? '' : s).normalize('NFKC')).replace(/[־‐-―−-]/g, '-')
    .replace(/[׳‘’ʼ]/g, "'").replace(/[״“”]/g, '"').replace(/\s+/g, ' ').trim();
}

function view(r) {
  if (!r) return null;
  return { order_id: r.order_id, kind: r.kind, status: r.status, title: r.title, inputs: parse(r.inputs_json, null),
    options: parse(r.options_json, {}), tags: parse(r.tags_json, []), attempts: r.attempts, last_error: r.last_error,
    result_key: r.result_key, created_at: r.created_at, taken_at: r.taken_at, lease_until: r.lease_until,
    delivered_at: r.delivered_at, received_at: r.received_at };
}

const EXECUTORS = ['assistant', 'dot'];
function createOrdersRepo({ db, executor = 'assistant', now = () => new Date().toISOString(), beforeTake = async () => {}, afterTerminal = async () => {}, rid = () => 'ao_' + crypto.randomBytes(12).toString('hex') }) {
  const d = () => (typeof db === 'function' ? db() : db);
  if (!EXECUTORS.includes(executor)) throw new Error('ORDER_EXECUTOR_UNKNOWN');
  const MINE = `user_id=? AND executor='${executor}'`;

  async function create(userId, { kind = 'material', inputs, options = {}, title = '', tags = [], knowledgeGrant } = {}) {
    if (kind === 'correction') return createCorrection(userId, { inputs, title });
    if (!Array.isArray(inputs) || !inputs.length || inputs.some(x => !x || x.type !== 'text')) throw fail('ORDER_INPUT_UNSUPPORTED');
    const lines = orderLines(inputs);
    if (!lines.length) throw fail('ORDER_EMPTY');
    if (lines.length > LINES_MAX) throw fail('ORDER_TOO_LONG', { limit: LINES_MAX, lines: lines.length });
    const id = rid(), at = now();
    // Check consent, capacity and duplicate key in the INSERT itself. Two tabs can
    // confirm the same excerpt before either receives a response.
    const same = `SELECT * FROM assistant_orders WHERE ${MINE} AND kind='material' AND status!='CANCELLED'
      AND CASE WHEN json_valid(options_json) THEN json_extract(options_json,'$._knowledge')=? END`;
    const match = knowledgeGrant ? [userId, options._knowledge] : [];
    const guard = knowledgeGrant ? `AND NOT EXISTS (${same})
      AND (SELECT id FROM consent_records WHERE user_id=? AND consent_key='cloud_texts'
        ORDER BY created_at DESC,id DESC LIMIT 1)=?` : '';
    const inserted = await run(d(), `INSERT INTO assistant_orders(order_id,user_id,kind,status,inputs_json,options_json,title,tags_json,created_at,executor)
      SELECT ?,?,?,'QUEUED',?,?,?,?,?,'${executor}'
      WHERE (SELECT COUNT(*) FROM assistant_orders WHERE ${MINE} AND status IN ('QUEUED','TAKEN')) < ? ${guard}`,
      [id, userId, kind, JSON.stringify(inputs.map(x => ({ type: 'text', text: String(x.text), ...(x.source ? { source: x.source } : {}) }))),
        JSON.stringify(options || {}), String(title || '').slice(0, 300), JSON.stringify(Array.isArray(tags) ? tags.slice(0, 32) : []), at,
        userId, OPEN_MAX, ...(knowledgeGrant ? [...match, userId, knowledgeGrant] : [])]);
    if (!inserted.changes) {
      if (knowledgeGrant) {
        const prior = await get(d(), same, match);
        if (prior) return { ...view(prior), reused: true };
        const grant = await get(d(), "SELECT id FROM consent_records WHERE user_id=? AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1", [userId]);
        if (grant?.id !== knowledgeGrant) throw fail('CLOUD_CONSENT_REQUIRED');
      }
      throw fail('OPEN_ORDERS_LIMIT', { limit: OPEN_MAX });
    }
    await event(id, userId, 'created', { lines: lines.length });
    return get1(userId, id);
  }

  // A correction of one of the person's materials: one input { type:'correction', text_key, note, fields, rows }, checked by
  // orderWork.orderCorrection. Counts toward the open-orders limit like any order.
  async function createCorrection(userId, { inputs, title }) {
    const x = Array.isArray(inputs) && inputs.length === 1 ? inputs[0] : null;
    if (!x || x.type !== 'correction' || !x.text_key || !x.note || !Array.isArray(x.fields) || !x.fields.length) throw fail('ORDER_INPUT_UNSUPPORTED');
    const open = await get(d(), `SELECT COUNT(*) n FROM assistant_orders WHERE ${MINE} AND status IN ('QUEUED','TAKEN')`, [userId]);
    if (open.n >= OPEN_MAX) throw fail('OPEN_ORDERS_LIMIT', { limit: OPEN_MAX });
    const id = rid(), at = now();
    const input = { type: 'correction', text_key: String(x.text_key), note: String(x.note), fields: x.fields.map(String), rows: Array.isArray(x.rows) ? x.rows : null,
      ...(x.linkedRow ? { linkedRow: x.linkedRow } : {}),
      ...(x.layer && typeof x.layer === 'object' && Object.keys(x.layer).length ? { layer: x.layer } : {}) };
    await run(d(), `INSERT INTO assistant_orders(order_id,user_id,kind,status,inputs_json,options_json,title,tags_json,created_at,taken_at,lease_until,executor)
      VALUES(?,?,'correction',?,?,'{}',?,'[]',?,?,?,'${executor}')`, [id, userId, x.linkedRow ? 'TAKEN' : 'QUEUED', JSON.stringify([input]), String(title || '').slice(0, 300), at, x.linkedRow ? at : null, x.linkedRow ? new Date(Date.parse(at) + LEASE_MS).toISOString() : null]);
    await event(id, userId, 'created', { correction: true, rows: input.rows ? input.rows.length : null });
    return get1(userId, id);
  }

  async function get1(userId, orderId) {
    return view(await get(d(), `SELECT * FROM assistant_orders WHERE ${MINE} AND order_id=?`, [userId, String(orderId || '')]));
  }

  // Any order of this person, whoever does it: the correction of a delivered lesson needs its origin.
  async function original(userId, orderId) {
    return view(await get(d(), 'SELECT * FROM assistant_orders WHERE user_id=? AND order_id=?', [userId, String(orderId || '')]));
  }

  // The assistant's own unfinished order first (a person has one assistant; a chat or a scheduled run that
  // lost the thread must be able to resume it — probe 3.11.971), then the oldest waiting order. Taking or
  // resuming starts a fresh 4-hour lease.
  async function take(userId) {
    await beforeTake(userId);
    const at = now();
    const r = await get(d(), `SELECT * FROM assistant_orders WHERE ${MINE} AND status IN ('QUEUED','TAKEN')
      ORDER BY CASE status WHEN 'TAKEN' THEN 0 ELSE 1 END, created_at, order_id LIMIT 1`, [userId]);
    if (!r) return null;
    const lease = new Date(Date.parse(at) + LEASE_MS).toISOString();
    const ok = await run(d(), `UPDATE assistant_orders SET status='TAKEN', taken_at=COALESCE(taken_at, ?), lease_until=? WHERE order_id=? AND ${MINE} AND status=?`,
      [at, lease, r.order_id, userId, r.status]);
    if (!ok.changes) return null;
    await event(r.order_id, userId, 'taken', { retry: !!r.taken_at });
    return { ...(await get1(userId, r.order_id)), retry: !!r.taken_at };
  }

  // How many orders of a kind the person created since an ISO time (closed ones count).
  // One order by id, taken (or its lease renewed) — an order made from the chat goes to that conversation, not to take().
  async function takeById(userId, orderId) {
    const at = now(), lease = new Date(Date.parse(at) + LEASE_MS).toISOString();
    const ok = await run(d(), `UPDATE assistant_orders SET status='TAKEN', taken_at=COALESCE(taken_at, ?), lease_until=? WHERE order_id=? AND ${MINE} AND status IN ('QUEUED','TAKEN')`,
      [at, lease, orderId, userId]);
    if (!ok.changes) return null;
    await event(orderId, userId, 'taken', { chat: true });
    return get1(userId, orderId);
  }
  // Orders made from the chat (options._chat): the newest one of this text since the given time, open or ready.
  async function findChat(userId, key, since) {
    const rows = await all(d(), `SELECT * FROM assistant_orders WHERE ${MINE} AND kind='material' AND created_at>=? AND status IN ('QUEUED','TAKEN','READY')
      AND options_json LIKE '%"_chat"%' ORDER BY created_at DESC, order_id DESC`, [userId, since]);
    const hit = rows.map(view).find(o => o.options && o.options._chat && o.options._chat.key === key);
    return hit || null;
  }
  async function countChatSince(userId, since) {
    const r = await get(d(), `SELECT COUNT(*) n FROM assistant_orders WHERE ${MINE} AND kind='material' AND created_at>=? AND options_json LIKE '%"_chat"%'`, [userId, since]);
    return r ? r.n : 0;
  }
  async function countSince(userId, kind, since) {
    const r = await get(d(), `SELECT COUNT(*) n FROM assistant_orders WHERE ${MINE} AND kind=? AND created_at>=?`, [userId, kind, since]);
    return r ? r.n : 0;
  }
  async function listOpen(userId) {
    return (await all(d(), `SELECT * FROM assistant_orders WHERE ${MINE} AND status IN ('QUEUED','TAKEN') ORDER BY created_at`, [userId])).map(view);
  }
  async function list(userId, { limit = 20 } = {}) {
    return (await all(d(), `SELECT * FROM assistant_orders WHERE ${MINE} ORDER BY created_at DESC, order_id DESC LIMIT ?`, [userId, Math.min(100, limit)])).map(view);
  }

  // A part sent again (the same or new rows) becomes the latest: it is stored anew, so the parts read back in the
  // order they were sent and the last one wins for each row (live 2026-12-11: a row fixed in a smaller part was
  // laid over by the earlier wider part when the parts were read in row order).
  async function putPart(userId, orderId, { from, to, body }) {
    const json = JSON.stringify(body), h = sha(json);
    const prev = await get(d(), 'SELECT body_sha256 FROM assistant_order_parts WHERE order_id=? AND user_id=? AND row_from=? AND row_to=?', [orderId, userId, from, to]);
    // The repository historically supports both open states; the public
    // agent's orderWork.held() separately requires a live TAKEN lease.
    // Check openness atomically at each write so late parts cannot revive a
    // cancelled (or any terminal) order, even if cancellation races the write.
    await run(d(), `DELETE FROM assistant_order_parts WHERE order_id=? AND user_id=? AND row_from=? AND row_to=?
      AND EXISTS(SELECT 1 FROM assistant_orders WHERE order_id=? AND ${MINE} AND status IN ('QUEUED','TAKEN'))`,
      [orderId,userId,from,to,orderId,userId]);
    const inserted = await run(d(), `INSERT INTO assistant_order_parts(order_id,user_id,row_from,row_to,body_json,body_sha256,stored_at)
      SELECT ?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM assistant_orders WHERE order_id=? AND ${MINE} AND status IN ('QUEUED','TAKEN'))`,
      [orderId, userId, from, to, json, h, now(),orderId,userId]);
    if(!inserted.changes)return {ok:false,error:'ORDER_STATE'};
    return { ok: true, stored: prev && prev.body_sha256 === h ? 'same' : 'new' };
  }
  async function parts(userId, orderId) {
    return (await all(d(), 'SELECT row_from,row_to,body_json FROM assistant_order_parts WHERE order_id=? AND user_id=? ORDER BY rowid', [orderId, userId]))
      .map(r => ({ from: r.row_from, to: r.row_to, body: parse(r.body_json, null) }));
  }
  async function dropParts(userId, orderId) {
    await run(d(), 'DELETE FROM assistant_order_parts WHERE order_id=? AND user_id=?', [orderId, userId]);
  }

  // Compare-and-set on status; patch may set the other columns this module knows.
  const PATCHABLE = ['inputs_json', 'options_json', 'attempts', 'last_error', 'result_key', 'delivered_at', 'received_at', 'lease_until'];
  async function setStatus(userId, orderId, from, to, patch = {}) {
    const keys = Object.keys(patch).filter(k => PATCHABLE.includes(k));
    const sets = ['status=?'].concat(keys.map(k => k + '=?'));
    const r = await run(d(), `UPDATE assistant_orders SET ${sets.join(',')} WHERE ${MINE} AND order_id=? AND status IN (${from.map(() => '?').join(',')})`,
      [to, ...keys.map(k => patch[k]), userId, orderId, ...from]);
    if (r.changes && ['READY','RECEIVED','FAILED','DECLINED','CANCELLED'].includes(to)) await afterTerminal(userId);
    return r.changes > 0;
  }
  async function recordFailure(userId, orderId, code) {
    await run(d(), `UPDATE assistant_orders SET attempts=attempts+1, last_error=? WHERE ${MINE} AND order_id=?`, [String(code), userId, orderId]);
    const r = await get(d(), `SELECT attempts FROM assistant_orders WHERE ${MINE} AND order_id=?`, [userId, orderId]);
    return r ? r.attempts : 0;
  }
  // A FAILED or DECLINED order goes back to the queue with a clean slate (its text is kept for this).
  async function retry(userId, orderId) {
    const hasDocs=await get(d(), "SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='assistant_document_parts'");
    if(hasDocs&&await get(d(),"SELECT 1 ok FROM assistant_document_parts WHERE user_id=? AND child_id=?",[userId,orderId]))return null;
    const r = await run(d(), `UPDATE assistant_orders SET status='QUEUED', attempts=0, last_error=NULL, taken_at=NULL, lease_until=NULL
      WHERE ${MINE} AND order_id=? AND status IN ('FAILED','DECLINED') AND inputs_json IS NOT NULL`, [userId, orderId]);
    if (!r.changes) return null;
    await event(orderId, userId, 'retried', {});
    return get1(userId, orderId);
  }
  async function cancel(userId, orderId) {
    const existing = await get1(userId, orderId);
    const ok = await setStatus(userId, orderId, OPEN, 'CANCELLED', existing?.inputs?.[0]?.source?.kind === 'knowledge'
      ? { inputs_json: null } : {});
    if (ok) { await dropParts(userId, orderId); await event(orderId, userId, 'cancelled', {}); }
    return ok;
  }

  async function event(orderId, userId, type, detail = {}) {
    await run(d(), 'INSERT INTO assistant_order_events(order_id,user_id,type,detail_json,at) VALUES(?,?,?,?,?)',
      [orderId || null, userId, String(type), JSON.stringify(detail || {}), now()]);
  }
  async function events(userId, orderId, { limit = 50 } = {}) {
    return (await all(d(), 'SELECT type,detail_json,at FROM assistant_order_events WHERE user_id=? AND order_id=? ORDER BY id DESC LIMIT ?', [userId, orderId, limit]))
      .map(r => ({ type: r.type, detail: parse(r.detail_json, {}), at: r.at }));
  }

  // Search only the current titles of delivered assistant orders. No lesson bodies are read.
  async function searchMaterials(userId, query) {
    const fold = value => hebrewMatchKey(value).toLowerCase().replace(/ё/g, 'е');
    const words = fold(query).match(/[\p{L}\p{N}]+/gu) || [];
    if (!words.length) return { ok: false, error: 'TITLE_QUERY_REQUIRED' };
    const matches = [];
    let before = null;
    for (;;) {
      const page = await all(d(), `SELECT o.order_id, o.created_at, a.updated_at, a.artifact_key AS text_key,
          COALESCE(NULLIF(m.title,''),o.title) AS title, m.rows_count
        FROM assistant_orders o JOIN learner_artifacts a
          ON a.user_id=o.user_id AND a.kind='text_bundle' AND a.artifact_key=o.result_key
        LEFT JOIN learner_artifact_meta m ON m.user_id=a.user_id AND m.kind=a.kind AND m.artifact_key=a.artifact_key
        WHERE o.user_id=? AND o.kind='material' AND o.status IN ('READY','RECEIVED')
          AND o.result_key='assistant:' || o.order_id
          ${before ? 'AND (o.created_at,o.order_id)<(?,?)' : ''}
        ORDER BY o.created_at DESC,o.order_id DESC LIMIT 128`,
        before ? [userId, before.created_at, before.order_id] : [userId]);
      for (const row of page) {
        const title = fold(row.title);
        if (words.every(word => title.includes(word))) {
          if (matches.length === 5) return { ok: true, matches, more: true };
          const { title: name, text_key, updated_at, rows_count } = row;
          matches.push({ title: name, text_key, updated_at, rows_count });
        }
      }
      if (page.length < 128) return { ok: true, matches, more: false };
      before = page[page.length - 1];
    }
  }

  async function correctionEvents(userId, orderId) {
    const rows = await all(d(), "SELECT type,detail_json FROM assistant_order_events WHERE user_id=? AND order_id=? AND type IN ('correction_batch','correction_reverse') ORDER BY id DESC", [userId, orderId]);
    return rows.map(r => ({ type: r.type, detail: parse(r.detail_json, {}) }));
  }

  return { searchMaterials, correctionEvents, countSince, countChatSince, takeById, findChat, create, get: get1, take, listOpen, list, putPart, parts, dropParts, setStatus, recordFailure, retry, cancel, event, events, original };
}

module.exports = { createOrdersRepo, orderLines, unpointed, hebrewMatchKey, LEASE_MS, OPEN_MAX, LINES_MAX };
