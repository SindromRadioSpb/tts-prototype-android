'use strict';
// dot-editor corrections of Ben-Yehuda works (plan docs/superpowers/plans/2026-12-02-live-corpora-p3-benyehuda.md).
// Each work of a batch gets a new immutable body (lib/benyehudaLive.js); one transaction journals every change in the
// shared journal (migration 105) and moves each work's live pointer (migration 107, corpus 'benyehuda', scope = id).
// A rollback is the reverse corrections as a new batch.
//
// Journal rows: corpus_id 'benyehuda', slug 'benyehuda', public_work_id = work id, order_index = row,
// snapshot_before/after = body sha256.
const crypto = require('node:crypto');
const { withTxnLock } = require('../db/txnLock');

const dbGet = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
const dbAll = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const dbRun = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const dbExec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = p => p + crypto.randomBytes(12).toString('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });
const text = (v, max) => String(v == null ? '' : v).slice(0, max);
const glossOut = v => v == null || v === '' ? null : JSON.parse(v);
const ID = /^\d{1,8}$/;
const CORPUS = 'benyehuda';

function normalize(input) {
  const b = input && input.batch || {};
  const label = text(b.label, 300).trim();
  if (!label) throw coded('PUBLICATION_INPUT_INVALID');
  const targets = Array.isArray(input && input.targets) ? input.targets : null;
  if (!targets || !targets.length || targets.length > 20) throw coded('PUBLICATION_INPUT_INVALID');
  const changes = [], works = new Set();
  for (const t of targets) {
    const id = String(t && t.work_id || '');
    if (!ID.test(id) || works.has(id) || !Array.isArray(t.changes)) throw coded('PUBLICATION_INPUT_INVALID');
    works.add(id);
    for (const c of t.changes) changes.push({ work_id: id, order_index: Number.isInteger(c && c.order_index) ? c.order_index : null, field: String(c && c.field || 'russian').slice(0, 40),
      expected: c && c.expected, replacement: c && c.replacement, defect: c && c.defect != null ? text(c.defect, 1000) : null });
  }
  if (!changes.length || changes.length > 200) throw coded('PUBLICATION_INPUT_INVALID');
  return { batch: { label, reason: text(b.reason, 2000) }, changes };
}

// genesis(workId) → the work's card in the catalog shipped with the code ({ work_id, file, bundle_sha256, preview_file,
//   preview_sha256, word_gloss_ai, segments }) or null (no published body: not correctable).
// build({ base, changes, allowRemove }) → lib/benyehudaLive.buildCorrectedWork result.
// onPointer(workId, payload|null): the server's resolver learns a moved pointer after commit.
function createBenYehudaCorrections({ db, liveEditions, build, genesis, onPointer = () => {}, now = () => new Date().toISOString() }) {
  const transaction = task => withTxnLock(async () => {
    await dbExec(db, 'BEGIN IMMEDIATE');
    try { const r = await task(); await dbExec(db, 'COMMIT'); return r; }
    catch (e) { try { await dbExec(db, 'ROLLBACK'); } catch (_) {} throw e; }
  });
  let queue = Promise.resolve();
  const serialize = task => { const r = queue.then(task, task); queue = r.catch(() => {}); return r; };

  // A pointer counts only while the catalog body in code is the one its corrections descend from (basis).
  async function current(workId) {
    const g = await genesis(workId);
    if (!g) return null;
    const p = await liveEditions.get(CORPUS, workId);
    if (p && p.payload && p.payload.basis === g.bundle_sha256) return { ...p.payload };
    return { ...g, revision: 0, changes: [], basis: g.bundle_sha256 };
  }
  async function resultOf(batchId) {
    const batch = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [batchId]);
    if (!batch) return null;
    const rows = await dbAll(db, 'SELECT * FROM publication_corrections WHERE batch_id=? ORDER BY rowid', [batchId]);
    return { batch_id: batchId, label: batch.label, source: batch.source, rolled_back_of: batch.rolled_back_of, state: batch.state,
      applied: batch.applied, rejected: batch.rejected,
      results: rows.map(r => ({ correction_id: r.correction_id, work_id: r.public_work_id, order_index: r.order_index, field: r.field, status: r.status,
        ...(r.reject_code ? { code: r.reject_code } : {}), edition: r.snapshot_after || null,
        before: r.field === 'gloss' ? glossOut(r.before_text) : r.before_text, after: r.field === 'gloss' ? glossOut(r.after_text) : r.after_text })) };
  }
  const candidateId = (actor, base, attempt) => 'pcb_' + sha('benyehuda\u0000' + String(actor && actor.id) + '\u0000' + base + (attempt ? '\u0000' + attempt : '')).slice(0, 24);
  async function slotFor(actor, base) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = candidateId(actor, base, attempt);
      if (!(await dbGet(db, 'SELECT 1 x FROM publication_correction_batches WHERE batch_id=?', [candidate]))) return { batchId: candidate };
      const retry = await dbAll(db, "SELECT reject_code FROM publication_corrections WHERE batch_id=? AND status='rejected'", [candidate]);
      if (!retry.some(r => r.reject_code === 'CORRECTION_INTERNAL')) return { prior: candidate };
    }
    throw coded('IDEMPOTENCY_CONFLICT', 409);
  }

  async function applyLocked(actor, req, { base: keyBase, actorLabel = null, source = null, rolledBackOf = null }, onCommit) {
    const src = source === 'dot' || source === 'owner' ? source : actor && actor.kind === 'editor' ? 'dot' : 'owner';
    const slot = await slotFor(actor, keyBase);
    if (slot.prior) return resultOf(slot.prior);
    const batchId = slot.batchId, at = now();
    const works = [...new Set(req.changes.map(c => c.work_id))];
    const plan = [];
    for (const workId of works) {
      const idx = req.changes.map((c, i) => c.work_id === workId ? i : -1).filter(i => i >= 0);
      const before = await current(workId);
      let built = null, internal = null;
      if (!before) internal = 'BY_WORK_NOT_CORRECTABLE';
      else {
        try { built = await build({ base: before, allowRemove: !!rolledBackOf, changes: idx.map(i => ({ order_index: req.changes[i].order_index, field: req.changes[i].field, expected: req.changes[i].expected, replacement: req.changes[i].replacement })) }); }
        catch (e) {
          console.error('[benyehuda-corrections] build failed:', workId, e && e.message);
          internal = e && e.status >= 400 && e.status < 500 && e.code ? e.code : 'CORRECTION_INTERNAL';
        }
      }
      plan.push({ workId, idx, before, built, internal });
    }
    const moved = [];
    const result = await transaction(async () => {
      await dbRun(db, `INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,rolled_back_of,applied,rejected,state,created_at) VALUES(?,?,?,?,?,?,0,0,'done',?)`,
        [batchId, req.batch.label, req.batch.reason, actorLabel ? String(actorLabel).slice(0, 160) : String(actor && actor.id), src, rolledBackOf, at]);
      for (const w of plan) {
        const after = w.built && !w.built.unchanged ? w.built.payload : null;
        for (let k = 0; k < w.idx.length; k++) {
          const c = req.changes[w.idx[k]], r = w.internal ? { status: 'rejected', code: w.internal, before: null, after: null } : w.built.results[k];
          const enc = v => v == null ? null : String(v);
          await dbRun(db, `INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,start_ms,status,reject_code,snapshot_before,snapshot_after,created_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?)`, [rid('pcr_'), batchId, CORPUS, CORPUS, w.workId, Number.isInteger(c.order_index) ? c.order_index : -1, c.field,
            enc(r.before), r.status === 'rejected' ? null : enc(r.after), c.defect, r.status, r.code || null, w.before ? w.before.bundle_sha256 : null, r.status === 'applied' && after ? after.bundle_sha256 : null, at]);
        }
        if (after) {
          await liveEditions.set(CORPUS, w.workId, { edition_ref: after.file, edition_sha256: after.bundle_sha256, payload: after, batch_id: batchId });
          moved.push([w.workId, after]);
        }
      }
      const n = await dbGet(db, "SELECT SUM(status='applied') a, SUM(status='rejected') r FROM publication_corrections WHERE batch_id=?", [batchId]);
      await dbRun(db, 'UPDATE publication_correction_batches SET applied=?, rejected=? WHERE batch_id=?', [Number(n && n.a || 0), Number(n && n.r || 0), batchId]);
      if (onCommit) await onCommit(batchId);
      return resultOf(batchId);
    });
    for (const [id, p] of moved) { try { onPointer(id, p); } catch (_) {} }
    return result;
  }

  async function apply(actor, input, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const req = normalize(input);
    const base = String(idempotencyKey || '').slice(0, 160) || 'by-corr-' + sha(JSON.stringify(input)).slice(0, 40);
    return serialize(() => applyLocked(actor, req, { base, actorLabel, source }));
  }

  // Rollback = the reverse corrections; a row changed again since keeps its later text (expected mismatch).
  async function rollback(actor, ref, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const batchId = ref && ref.batchId ? String(ref.batchId) : null, correctionId = ref && ref.correctionId ? String(ref.correctionId) : null;
    if (!batchId === !correctionId) throw coded('PUBLICATION_INPUT_INVALID');
    const base = String(idempotencyKey || '').slice(0, 160) || 'rollback:' + (batchId || correctionId);
    return serialize(async () => {
      const rows = batchId
        ? await dbAll(db, "SELECT * FROM publication_corrections WHERE batch_id=? AND status='applied' AND corpus_id='benyehuda' ORDER BY rowid", [batchId])
        : await dbAll(db, "SELECT * FROM publication_corrections WHERE correction_id=? AND status='applied' AND corpus_id='benyehuda'", [correctionId]);
      if (!rows.length) {
        const slot = await slotFor(actor, base);
        if (slot.prior) return resultOf(slot.prior);
        throw coded('CORRECTION_NOT_FOUND', 404);
      }
      const origin = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [rows[0].batch_id]);
      const req = { batch: { label: ('Откат: ' + origin.label).slice(0, 300), reason: correctionId ? 'correction ' + correctionId : 'batch ' + origin.batch_id },
        changes: rows.map(r => ({ work_id: r.public_work_id, order_index: r.order_index, field: r.field, defect: 'rollback ' + r.correction_id,
          expected: r.field === 'gloss' ? glossOut(r.after_text) : r.after_text, replacement: r.field === 'gloss' ? glossOut(r.before_text) : (r.before_text == null ? '' : r.before_text) })) };
      return applyLocked(actor, req, { base, actorLabel, source, rolledBackOf: origin.batch_id }, async reverseId => {
        const done = await dbAll(db, "SELECT public_work_id, order_index, field FROM publication_corrections WHERE batch_id=? AND status IN ('applied','noop')", [reverseId]);
        for (const d of done) {
          const original = rows.find(x => x.public_work_id === d.public_work_id && x.order_index === d.order_index && x.field === d.field);
          if (original) await dbRun(db, "UPDATE publication_corrections SET status='rolled_back', rolled_back_by=? WHERE correction_id=? AND status='applied'", [reverseId, original.correction_id]);
        }
      });
    });
  }

  async function owns(ref) {
    const row = ref && ref.batchId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE batch_id=? LIMIT 1', [String(ref.batchId)])
      : ref && ref.correctionId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE correction_id=?', [String(ref.correctionId)]) : null;
    return !!(row && row.corpus_id === CORPUS);
  }
  async function list({ limit = 30 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 30));
    const batches = await dbAll(db, `SELECT * FROM publication_correction_batches b WHERE EXISTS (SELECT 1 FROM publication_corrections c WHERE c.batch_id=b.batch_id AND c.corpus_id='benyehuda')
      ORDER BY created_at DESC, rowid DESC LIMIT ?`, [n]);
    const out = [];
    for (const b of batches) {
      const rows = await dbAll(db, `SELECT correction_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,status,reject_code,rolled_back_by,snapshot_after
        FROM publication_corrections WHERE batch_id=? ORDER BY rowid`, [b.batch_id]);
      out.push({ batch_id: b.batch_id, label: b.label, reason: b.reason, source: b.source, actor: b.actor_id, rolled_back_of: b.rolled_back_of, state: b.state,
        applied: b.applied, rejected: b.rejected, rolled_back: rows.filter(r => r.status === 'rolled_back').length, created_at: b.created_at, corrections: rows });
    }
    return out;
  }
  // All live pointers of works whose basis is still the catalog body (for the server's resolver at start).
  async function livePointers() {
    const out = new Map();
    for (const p of await liveEditions.list(CORPUS)) {
      const g = await genesis(p.scope_id);
      if (g && p.payload && p.payload.basis === g.bundle_sha256) out.set(p.scope_id, p.payload);
    }
    return out;
  }
  return { apply, rollback, owns, list, current, livePointers };
}

module.exports = { createBenYehudaCorrections, normalize };
