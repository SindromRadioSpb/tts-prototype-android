'use strict';
// Mediatheque word sync (spec 2026-12-15 §3.5, owner-approved): word timing for videos published before word sync.
// For every published queue job with an ASR-ZIP: the live card's rows and media timing + whisper's words → the layer;
// a different layer is written by a card edit (updateMediathequeMaterial, TEXT_ONLY lineage, learners' copies follow).
// Per item best-effort: one card that fails is reported and the rest go on. apply:false only plans.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { asrWordsFromZip } = require('../editor/mediaJob');
const { wordTimingLayer } = require('./materialArchive');

const all = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
// The published snapshot is stored as canonical JSON (sorted keys): compare in that form.
const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']'
  : v && typeof v === 'object' ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v === undefined ? null : v);
const same = (a, b) => canonical(a || null) === canonical(b || null);

// → { items: [{ jobId, slug, workId, status, rows?, rowsWithWords?, error? }] }
// status: planned | applied | same | no_words | asr_missing | not_public | failed
async function backfillWordTiming({ db, repo, dataDir, actor, apply = false, log = () => {} }) {
  const jobs = await all(db, `SELECT job_id, asr_zip_sha256, published_slug, published_work_id FROM media_jobs
    WHERE status='published' AND asr_zip_sha256 IS NOT NULL AND published_slug IS NOT NULL AND published_work_id IS NOT NULL ORDER BY published_at, job_id`);
  const items = [];
  for (const job of jobs) {
    const out = { jobId: job.job_id, slug: job.published_slug, workId: job.published_work_id };
    try {
      const [live] = await all(db, `SELECT i.snapshot_json, i.snapshot_sha256 FROM published_corpus_edition_items i
        JOIN published_corpora c ON c.current_edition_id=i.edition_id WHERE c.slug=? AND i.public_work_id=?`, [out.slug, out.workId]);
      if (!live) { items.push({ ...out, status: 'not_public' }); log(out); continue; }
      let bytes;
      try { bytes = fs.readFileSync(path.join(dataDir, 'media-queue', 'asr', job.asr_zip_sha256 + '.zip')); }
      catch (_) { items.push({ ...out, status: 'asr_missing' }); log(items[items.length - 1]); continue; }
      const snap = JSON.parse(live.snapshot_json), text = snap && snap.library && Array.isArray(snap.library.texts) ? snap.library.texts[0] : null;
      if (!text) { items.push({ ...out, status: 'not_public' }); log(items[items.length - 1]); continue; }   // purged
      const passport = text.source_meta && text.source_meta.source && text.source_meta.source.audio;
      const layer = wordTimingLayer(text.rows || [], passport, asrWordsFromZip(bytes), undefined, text.source_meta?.word_timing_excluded_rows);
      out.rows = (text.rows || []).length; out.rowsWithWords = layer ? layer.rows.length : 0;
      if (!layer) out.status = 'no_words';
      else if (same(layer, text.source_meta.word_timing)) out.status = 'same';
      else if (!apply) out.status = 'planned';
      else {
        const key = 'word-timing-' + out.workId + '-' + crypto.createHash('sha256').update(JSON.stringify(layer)).digest('hex').slice(0, 16);
        await repo.updateMediathequeMaterial(actor, { slug: out.slug, workId: out.workId, expectedSnapshotHash: live.snapshot_sha256,
          fields: { word_timing: layer } }, { idempotencyKey: key });
        out.status = 'applied';
      }
    } catch (e) { out.status = 'failed'; out.error = String(e && (e.code || e.message) || e); }
    items.push(out); log(out);
  }
  return { items };
}

module.exports = { backfillWordTiming };
