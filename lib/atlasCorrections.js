'use strict';
// dot-editor corrections of the engineering atlas 97001 (spec docs/superpowers/specs/2026-12-01-live-corpora-design.md
// §3–§4). A batch builds a new immutable edition (lib/atlasLiveEdition.js) and, in one transaction, journals every
// change in the shared correction journal (migration 105) and moves the live pointer (migration 107). The Reading Room
// opens the edition the pointer names. A rollback is the reverse corrections as a new batch.
//
// Journal rows: corpus_id 'atlas', slug 'atlas-a97001', public_work_id = the page item id, order_index 0,
// snapshot_before/after = the edition revisions.
const crypto = require('node:crypto');
const { withTxnLock } = require('../db/txnLock');

const dbGet = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
const dbAll = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const dbRun = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const dbExec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = p => p + crypto.randomBytes(12).toString('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });

// 97001 and its native RC3.2 projection are immutable editions; 97002 is corrected in place (lib/atlas97002Live.js).
const ATLASES = new Set(['a97001', 'a97001rc32', 'a97002']);
const ITEM = /^(a97001|a97001rc32|a97002):[A-Za-z0-9:._-]{1,160}$/;
const itemOf = (atlas, v) => { const id = String(v || ''); return ITEM.test(id) && id.slice(0, id.indexOf(':')) === atlas ? id : ''; };
const RETRYABLE = new Set(['CORRECTION_INTERNAL']);
const text = (v, max) => String(v == null ? '' : v).slice(0, max);
// A gloss value travels as JSON in the journal; '' / null = no row.
const glossOut = v => v == null || v === '' ? null : JSON.parse(v);

function normalize(input) {
  const b = input && input.batch || {};
  const label = text(b.label, 300).trim();
  if (!label) throw coded('PUBLICATION_INPUT_INVALID');
  const targets = Array.isArray(input && input.targets) ? input.targets : null;
  if (!targets || !targets.length || targets.length > 20) throw coded('PUBLICATION_INPUT_INVALID');
  const changes = [];
  for (const t of targets) {
    const atlas = String(t && t.atlas_id || '');
    if (!ATLASES.has(atlas) || !Array.isArray(t.changes)) throw coded('PUBLICATION_INPUT_INVALID');
    for (const c of t.changes) changes.push({ atlas_id: atlas, item_id: itemOf(atlas, c && c.item_id), field: String(c && c.field || 'russian').slice(0, 40),
      expected: c && c.expected, replacement: c && c.replacement, defect: c && c.defect != null ? text(c.defect, 1000) : null });
  }
  if (!changes.length || changes.length > 200) throw coded('PUBLICATION_INPUT_INVALID');
  // One batch, one atlas: a batch builds one edition and moves one pointer.
  if (changes.some(c => c.atlas_id !== changes[0].atlas_id)) throw coded('PUBLICATION_INPUT_INVALID');
  return { batch: { label, reason: text(b.reason, 2000) }, changes };
}

// genesis(atlasId) → { revision, manifest_sha256, context_pin } — the edition named in code (no pointer yet);
//   for a corpus corrected in place (97002) → { revision, mutable: true }: the files on the volume are the truth.
// build(opts) → lib/atlasLiveEdition.buildCorrected result.
// discard(built) (optional): removes an edition built for a batch whose transaction failed (nothing points to it).
function createAtlasCorrections({ db, liveEditions, build, genesis, discard = null, now = () => new Date().toISOString() }) {
  const transaction = task => withTxnLock(async () => {
    await dbExec(db, 'BEGIN IMMEDIATE');
    try { const r = await task(); await dbExec(db, 'COMMIT'); return r; }
    catch (e) { try { await dbExec(db, 'ROLLBACK'); } catch (_) {} throw e; }
  });
  let queue = Promise.resolve();
  const serialize = task => { const r = queue.then(task, task); queue = r.catch(() => {}); return r; };

  // A pointer counts only while the edition in code is the one its corrections descend from (basis): a release that
  // ships a new edition starts from that edition, never from corrections of an older one.
  async function current(atlasId) {
    const g = await genesis(atlasId);
    if (g && g.mutable) return { revision: g.revision, basis: null, mutable: true };
    const p = await liveEditions.get('atlas', atlasId);
    if (p && p.payload && p.payload.revision && p.payload.basis === g.revision) return { revision: p.payload.revision, manifest_sha256: p.payload.manifest_sha256, context_pin: p.payload.context_pin, basis: g.revision };
    return { ...g, basis: g.revision };
  }
  async function resultOf(batchId) {
    const batch = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [batchId]);
    if (!batch) return null;
    const rows = await dbAll(db, 'SELECT * FROM publication_corrections WHERE batch_id=? ORDER BY rowid', [batchId]);
    return { batch_id: batchId, label: batch.label, source: batch.source, rolled_back_of: batch.rolled_back_of, state: batch.state,
      applied: batch.applied, rejected: batch.rejected,
      edition: rows.find(r => r.snapshot_after) ? rows.find(r => r.snapshot_after).snapshot_after : null,
      results: rows.map(r => ({ correction_id: r.correction_id, item_id: r.public_work_id, field: r.field, status: r.status, ...(r.reject_code ? { code: r.reject_code } : {}),
        before: r.field === 'gloss' ? glossOut(r.before_text) : r.before_text, after: r.field === 'gloss' ? glossOut(r.after_text) : r.after_text })) };
  }
  async function retryable(batchId) {
    const rows = await dbAll(db, "SELECT reject_code FROM publication_corrections WHERE batch_id=? AND status='rejected'", [batchId]);
    return rows.some(r => RETRYABLE.has(r.reject_code));
  }
  const candidateId = (actor, base, attempt) => 'pcb_' + sha('atlas\u0000' + String(actor && actor.id) + '\u0000' + base + (attempt ? '\u0000' + attempt : '')).slice(0, 24);
  async function slotFor(actor, base) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = candidateId(actor, base, attempt);
      if (!(await dbGet(db, 'SELECT 1 x FROM publication_correction_batches WHERE batch_id=?', [candidate]))) return { batchId: candidate };
      if (!(await retryable(candidate))) return { prior: candidate };
    }
    throw coded('IDEMPOTENCY_CONFLICT', 409);
  }

  async function applyLocked(actor, req, { base: keyBase, actorLabel = null, source = null, rolledBackOf = null }, onCommit) {
    const src = source === 'dot' || source === 'owner' ? source : actor && actor.kind === 'editor' ? 'dot' : 'owner';
    const slot = await slotFor(actor, keyBase);
    if (slot.prior) return resultOf(slot.prior);
    const batchId = slot.batchId, at = now(), atlasId = req.changes[0].atlas_id;
    const before = await current(atlasId);
    let built, internal = null;
    try {
      built = await build({ atlas: atlasId, base: before.mutable ? { revision: before.revision } : { revision: before.revision, manifest_sha256: before.manifest_sha256, context_pin: before.context_pin }, batchId, allowRemove: !!rolledBackOf,
        changes: req.changes.map(c => ({ item_id: c.item_id, field: c.field, expected: c.expected, replacement: c.replacement })) });
    } catch (e) {
      // Not the input's fault (a disk, a missing edition): the batch is recorded rejected and its key may be retried.
      console.error('[atlas-corrections] build failed:', e && e.message, e && e.detail ? JSON.stringify(e.detail) : '');
      internal = e && e.status >= 400 && e.status < 500 && e.code ? e.code : 'CORRECTION_INTERNAL';
    }
    const journaled = transaction(async () => {
      await dbRun(db, `INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,rolled_back_of,applied,rejected,state,created_at) VALUES(?,?,?,?,?,?,0,0,'done',?)`,
        [batchId, req.batch.label, req.batch.reason, actorLabel ? String(actorLabel).slice(0, 160) : String(actor && actor.id), src, rolledBackOf, at]);
      const after = built && !built.unchanged ? built.revision : null;
      for (let i = 0; i < req.changes.length; i++) {
        const c = req.changes[i], r = internal ? { status: 'rejected', code: internal, before: null, after: null } : built.results[i];
        const enc = v => v == null ? null : c.field === 'gloss' ? (typeof v === 'string' ? v : JSON.stringify(v)) : String(v);
        await dbRun(db, `INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,start_ms,status,reject_code,snapshot_before,snapshot_after,created_at)
          VALUES(?,?,?,?,?,0,?,?,?,?,NULL,?,?,?,?,?)`, [rid('pcr_'), batchId, 'atlas', 'atlas-' + atlasId, c.item_id || '?', c.field,
          enc(r.before), r.status === 'rejected' ? null : enc(r.after), c.defect, r.status, r.code || null, before.revision, r.status === 'applied' ? after : null, at]);
      }
      if (after && before.mutable) await liveEditions.set('atlas', atlasId, { edition_ref: built.revision, edition_sha256: built.revision,
        payload: { atlas_id: atlasId, revision: built.revision, in_place: true }, batch_id: batchId });
      else if (after) await liveEditions.set('atlas', atlasId, { edition_ref: built.revision, edition_sha256: built.manifest_sha256,
        payload: { atlas_id: atlasId, revision: built.revision, manifest_sha256: built.manifest_sha256, context_pin: built.context_pin, basis: before.basis }, batch_id: batchId });
      const n = await dbGet(db, "SELECT SUM(status='applied') a, SUM(status='rejected') r FROM publication_corrections WHERE batch_id=?", [batchId]);
      await dbRun(db, 'UPDATE publication_correction_batches SET applied=?, rejected=? WHERE batch_id=?', [Number(n && n.a || 0), Number(n && n.r || 0), batchId]);
      if (onCommit) await onCommit(batchId);
      return resultOf(batchId);
    });
    return journaled.catch(async e => {
      if (discard && built && !built.unchanged && !before.mutable) { try { await discard({ ...built, atlas: atlasId }); } catch (_) {} }
      throw e;
    });
  }

  async function apply(actor, input, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const req = normalize(input);
    const base = String(idempotencyKey || '').slice(0, 160) || 'atlas-corr-' + sha(JSON.stringify(input)).slice(0, 40);
    return serialize(() => applyLocked(actor, req, { base, actorLabel, source }));
  }

  // Rollback = the reverse corrections; a field changed again since keeps its later text (expected mismatch).
  async function rollback(actor, ref, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const batchId = ref && ref.batchId ? String(ref.batchId) : null, correctionId = ref && ref.correctionId ? String(ref.correctionId) : null;
    if (!batchId === !correctionId) throw coded('PUBLICATION_INPUT_INVALID');
    const base = String(idempotencyKey || '').slice(0, 160) || 'rollback:' + (batchId || correctionId);
    return serialize(async () => {
      const rows = batchId
        ? await dbAll(db, "SELECT * FROM publication_corrections WHERE batch_id=? AND status='applied' AND corpus_id='atlas' ORDER BY rowid", [batchId])
        : await dbAll(db, "SELECT * FROM publication_corrections WHERE correction_id=? AND status='applied' AND corpus_id='atlas'", [correctionId]);
      if (!rows.length) {
        const slot = await slotFor(actor, base);
        if (slot.prior) return resultOf(slot.prior);
        throw coded('CORRECTION_NOT_FOUND', 404);
      }
      const origin = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [rows[0].batch_id]);
      const req = { batch: { label: ('Откат: ' + origin.label).slice(0, 300), reason: correctionId ? 'correction ' + correctionId : 'batch ' + origin.batch_id },
        changes: rows.map(r => ({ atlas_id: r.slug.replace(/^atlas-/, ''), item_id: r.public_work_id, field: r.field, defect: 'rollback ' + r.correction_id,
          expected: r.field === 'gloss' ? glossOut(r.after_text) : r.after_text, replacement: r.field === 'gloss' ? glossOut(r.before_text) : (r.before_text == null ? '' : r.before_text) })) };
      return applyLocked(actor, req, { base, actorLabel, source, rolledBackOf: origin.batch_id }, async reverseId => {
        const done = await dbAll(db, "SELECT public_work_id, field FROM publication_corrections WHERE batch_id=? AND status IN ('applied','noop')", [reverseId]);
        for (const d of done) {
          const original = rows.find(x => x.public_work_id === d.public_work_id && x.field === d.field);
          if (original) await dbRun(db, "UPDATE publication_corrections SET status='rolled_back', rolled_back_by=? WHERE correction_id=? AND status='applied'", [reverseId, original.correction_id]);
        }
      });
    });
  }

  async function owns(ref) {
    const row = ref && ref.batchId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE batch_id=? LIMIT 1', [String(ref.batchId)])
      : ref && ref.correctionId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE correction_id=?', [String(ref.correctionId)]) : null;
    return !!(row && row.corpus_id === 'atlas');
  }
  async function list({ limit = 30 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 30));
    const batches = await dbAll(db, `SELECT * FROM publication_correction_batches b WHERE EXISTS (SELECT 1 FROM publication_corrections c WHERE c.batch_id=b.batch_id AND c.corpus_id='atlas')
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
  return { apply, rollback, owns, list, current };
}

module.exports = { createAtlasCorrections, normalize };
