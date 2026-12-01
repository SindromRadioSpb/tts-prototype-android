'use strict';
// Older snapshots of a published work that differ from the current one only in texts (dot corrections, card edits),
// newest first, each with the composed row changes from that snapshot to the current one. The Reading Room updates a
// learner's copy of an older snapshot in place by them (spec 2026-12-01-dot-corrections §6.3). Shared by the
// publication corpora (Mediatheque) and News: both record hops in publication_snapshot_lineage.
const get = (db, sql, p) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
const parse = s => { try { const v = JSON.parse(s); return Array.isArray(v) ? v : []; } catch (_) { return []; } };

async function continuityFor(db, slug, workId, sha, { maxHops = 20 } = {}) {
  const predecessors = [], rows = new Map(), seen = new Set([sha]);
  let cursor = sha;
  while (predecessors.length < maxHops) {
    const hop = await get(db, "SELECT from_sha256,changes_json FROM publication_snapshot_lineage WHERE slug=? AND public_work_id=? AND to_sha256=?", [slug, workId, cursor]);
    if (!hop || seen.has(hop.from_sha256)) break;
    // One entry per (field, row): the translation and the «В контексте (ИИ)» row of one row compose separately.
    for (const c of parse(hop.changes_json)) {
      const k = String(c.field || 'russian') + ':' + c.order_index, prev = rows.get(k);
      rows.set(k, { order_index: c.order_index, field: c.field, from: c.from, to: prev ? prev.to : c.to });
    }
    predecessors.push({ snapshot_sha256: hop.from_sha256, changes: [...rows.values()].filter(c => c.from !== c.to)
      .sort((a, b) => a.order_index - b.order_index || String(a.field).localeCompare(String(b.field))).map(c => ({ ...c })) });
    seen.add(hop.from_sha256); cursor = hop.from_sha256;
  }
  return predecessors.length ? { predecessors } : null;
}
module.exports = { continuityFor };
