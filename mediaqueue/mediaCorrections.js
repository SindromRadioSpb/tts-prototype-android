'use strict';
// dot-editor corrections over HTTP (docs/superpowers/specs/2026-12-01-dot-corrections-design.md §6.1–§6.2, §6.5).
// dot sends a batch of row corrections of published Mediatheque lessons; it goes live at once through a revision,
// every change is journaled, and the owner (or dot, on the owner's word) rolls back a batch or one correction.
// The canonical publication writers need the owner role: they run as the owner, the journal names dot's editor.
const crypto = require('node:crypto');

const PROPOSAL_V1 = 'linguistpro-mediatheque-review-patch-proposal.v1';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])]));
  return v;
}
const coded = (code, status) => Object.assign(new Error(code), { code, status });

// The body dot sends → the repository's input. Two shapes: our own {batch, targets} and dot's audit file
// (linguistpro-mediatheque-review-patch-proposal.v1), so the audit of 28–30 November can be sent as it is.
function normalize(body) {
  if (!body || typeof body !== 'object') throw coded('PUBLICATION_INPUT_INVALID', 400);
  if (body.format === PROPOSAL_V1) {
    if (!Array.isArray(body.targets)) throw coded('PUBLICATION_INPUT_INVALID', 400);
    return {
      batch: { label: String(body.label || body.scope || 'dot').slice(0, 300), reason: String(body.reason || PROPOSAL_V1).slice(0, 2000), source: 'dot' },
      targets: body.targets.map(t => ({ slug: t && t.slug, workId: t && t.public_work_id, expectedSnapshotHash: t && t.expected_snapshot_sha256,
        changes: (Array.isArray(t && t.changes) ? t.changes : []).map(c => ({ order_index: c && c.order_index, field: 'russian', expected: c && c.expected_current_ru,
          replacement: c && c.replacement_ru, defect: c && c.defect, start_ms: c && c.start_ms })) })),
    };
  }
  const batch = body.batch || {};
  // `public_work_id` is accepted for `workId` (dot reads that name in every public answer).
  const targets = Array.isArray(body.targets) ? body.targets.map(t => t && t.workId == null && t.public_work_id != null ? { ...t, workId: t.public_work_id } : t) : body.targets;
  return { batch: { label: batch.label, reason: batch.reason || '', source: 'dot' }, targets };
}

// news / delegates (optional): { owns(ref), rollback(actor, ref, opts) } — the owner's journal tab lists every
// correction, so a rollback of a News (wave 2) or Atlas (live corpora) correction arriving here is handed to its owner.
function createMediaCorrections({ repo, ownerActor, news = null, delegates = [] }) {
  const others = [news, ...delegates].filter(Boolean);
  const keyFor = (explicit, body) => String(explicit || '').trim().slice(0, 120) || 'corr-' + sha(JSON.stringify(stable(body))).slice(0, 40);
  async function apply(body, { editorId, idempotencyKey } = {}) {
    const input = normalize(body);
    return repo.correctMediathequeRows(await ownerActor(), input, { idempotencyKey: keyFor(idempotencyKey, body), actorLabel: editorId ? 'editor:' + editorId : null });
  }
  async function rollback(body, { editorId = null, idempotencyKey } = {}) {
    const ref = body && body.batchId ? { batchId: String(body.batchId) } : body && body.correctionId ? { correctionId: String(body.correctionId) } : null;
    if (!ref) throw coded('PUBLICATION_INPUT_INVALID', 400);
    let other = null;
    for (const d of others) if (await d.owns(ref)) { other = d; break; }
    if (other) {
      const owner = await ownerActor();
      return other.rollback({ id: String(owner && owner.id), kind: editorId ? 'editor' : 'owner' }, ref, { idempotencyKey: keyFor(idempotencyKey, { rollback: ref }),
        source: editorId ? 'dot' : 'owner', actorLabel: editorId ? 'editor:' + editorId : null });
    }
    return repo.rollbackCorrections(await ownerActor(), ref, { idempotencyKey: keyFor(idempotencyKey, { rollback: ref }),
      source: editorId ? 'dot' : 'owner', actorLabel: editorId ? 'editor:' + editorId : null });
  }
  const list = opts => repo.listCorrectionBatches(opts || {});
  return { apply, rollback, list };
}

module.exports = { createMediaCorrections, normalize, PROPOSAL_V1 };
