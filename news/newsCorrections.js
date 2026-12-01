'use strict';
// dot-editor corrections of News (docs/superpowers/plans/2026-12-01-dot-corrections-w2-news.md; spec
// 2026-12-01-dot-corrections §6.1–6.4 п.2, §6.6). dot corrects the translation of a published article (a row of one
// level, or the article's Russian title/subtitle) and of «Обзор дня» items; it is live at once, journaled in the shared
// correction journal (migration 105) and rolled back by the reverse correction. Everything of a batch — article body,
// the stored snapshots, the snapshot lineage the Reading Room follows to update a learner's copy in place, the journal —
// is written in one transaction: a News batch is never left half applied.
//
// The stored snapshot is patched, not rebuilt: an article prepared by an older builder keeps every other byte, so the
// learner's copy changes only where the correction is.
const crypto = require('node:crypto');
const RowCorrections = require('../publication/rowCorrections');
const { canonicalJson } = require('./newsSnapshot');
const C = require('./newsPackCore');

const dbGet = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
const dbAll = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const dbRun = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = p => p + crypto.randomBytes(12).toString('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });

const WORK_ID = /^(na_[0-9a-f]{24})\.([a-z0-9]{2})$/;
const ITEM_KEY = /^na_[0-9a-f]{24}$/;
const ARTICLE_FIELDS = new Set(['title_ru', 'subtitle_ru']);
const OVERVIEW_FIELDS = new Set(['title_ru', 'subtitle_ru', 'lead_ru']);
const OVERVIEW_HE = { title_ru: 'title_he', subtitle_ru: 'subtitle_he', lead_ru: 'lead_he' };
// A batch with one of these is worth another try under the same key (the owner returns the day; a passing failure).
const RETRYABLE = new Set(['NEWS_OFFLOADED', 'CORRECTION_INTERNAL']);
const MAX_TEXT = 2000;
const NEWS_CORPORA = ['news', 'news-overview'];

const text = (v, max) => String(v == null ? '' : v).slice(0, max);
// allowEmpty: a rollback may restore a field that was empty before the correction.
function replacementProblem(c, allowEmpty = false) {
  if (typeof c.expected !== 'string' || typeof c.replacement !== 'string') return 'CORRECTION_INPUT_INVALID';
  const r = c.replacement.trim();
  if ((!r && !allowEmpty) || r.length > MAX_TEXT || /[\r\n]/.test(c.replacement)) return 'CORRECTION_REPLACEMENT_INVALID';
  return null;
}

// The body dot sends → targets. A target names an article level (`work_id`) or an «Обзор дня» item (`item_key`).
function normalize(input) {
  const b = input && input.batch || {};
  const label = text(b.label, 300).trim();
  if (!label) throw coded('PUBLICATION_INPUT_INVALID');
  const targets = Array.isArray(input && input.targets) ? input.targets : null;
  if (!targets || !targets.length || targets.length > 200) throw coded('PUBLICATION_INPUT_INVALID');
  let total = 0;
  const out = targets.map(t => {
    const changes = Array.isArray(t && t.changes) ? t.changes : null;
    if (!changes) throw coded('PUBLICATION_INPUT_INVALID');
    total += changes.length;
    const workId = t.work_id != null ? String(t.work_id) : null, itemKey = t.item_key != null ? String(t.item_key) : null;
    if (!workId === !itemKey) throw coded('PUBLICATION_INPUT_INVALID');
    return { kind: workId ? 'article' : 'overview', workId, itemKey,
      changes: changes.map(c => ({ order_index: c && Number.isInteger(c.order_index) ? c.order_index : null, field: String(c && c.field || 'russian').slice(0, 40),
        expected: c && c.expected, replacement: c && c.replacement, defect: c && c.defect != null ? text(c.defect, 1000) : null })) };
  });
  if (total > 5000) throw coded('PUBLICATION_INPUT_INVALID');
  return { batch: { label, reason: text(b.reason, 2000) }, targets: out };
}

function createNewsCorrections({ db, transaction, refresh = async () => {}, event = async () => {}, now = () => new Date().toISOString() }) {
  async function resultOf(batchId) {
    const batch = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [batchId]);
    if (!batch) return null;
    const rows = await dbAll(db, 'SELECT * FROM publication_corrections WHERE batch_id=? ORDER BY rowid', [batchId]);
    const targets = new Map();
    for (const r of rows) {
      const k = r.corpus_id + '\u0000' + r.public_work_id;
      if (!targets.has(k)) targets.set(k, r.corpus_id === 'news-overview' ? { item_key: r.public_work_id, results: [] }
        : { work_id: r.public_work_id, snapshotBefore: r.snapshot_before, snapshotAfter: null, results: [] });
      const t = targets.get(k);
      if (r.snapshot_after && 'snapshotAfter' in t) t.snapshotAfter = r.snapshot_after;
      t.results.push({ correction_id: r.correction_id, order_index: r.order_index, field: r.field, status: r.status, ...(r.reject_code ? { code: r.reject_code } : {}), before: r.before_text, after: r.after_text });
    }
    return { batch_id: batchId, label: batch.label, source: batch.source, rolled_back_of: batch.rolled_back_of, state: batch.state,
      applied: batch.applied, rejected: batch.rejected, targets: [...targets.values()] };
  }
  async function retryable(batchId) {
    const rows = await dbAll(db, "SELECT reject_code FROM publication_corrections WHERE batch_id=? AND status='rejected'", [batchId]);
    return rows.some(r => RETRYABLE.has(r.reject_code));
  }

  // One article: every target of it in this batch. → keys for the search index.
  async function correctArticle(articleId, targets, journal, at, batchId, reverse) {
    const article = await dbGet(db, 'SELECT article_id, outlet_id, tier, offloaded_day, body_json, title_he FROM news_articles WHERE article_id=?', [articleId]);
    const slug = article ? 'news-' + article.outlet_id : 'news';
    const rejectAll = async code => { for (const t of targets) for (const c of t.changes) await journal('news', slug, t.workId, c, 'rejected', code, null, null, null); return []; };
    if (!article) return rejectAll('NEWS_NOT_FOUND');
    if (article.offloaded_day) return rejectAll('NEWS_OFFLOADED');
    if (!['fresh', 'archive'].includes(article.tier) || !article.body_json) return rejectAll('NEWS_NOT_EDITABLE');
    const body = JSON.parse(article.body_json), learning = body.learning || {};
    const works = new Map((await dbAll(db, 'SELECT work_id, level, snapshot_json, snapshot_sha256 FROM news_works WHERE article_id=?', [articleId]))
      .map(w => [w.work_id, { ...w, snapshot: JSON.parse(w.snapshot_json), rowChanges: [] }]));
    const pending = []; // [{ t, c, status, code, before, after, workId }]
    const titleChanges = new Map(); // field → after
    for (const t of targets) {
      const work = works.get(t.workId);
      if (!work) { for (const c of t.changes) pending.push({ t, c, status: 'rejected', code: 'NEWS_NOT_FOUND', before: null, after: null }); continue; }
      const version = (learning.versions || []).find(v => String(v.level).toLowerCase() === String(work.level).toLowerCase());
      // Row fields: the translation (also in the article body) and the «В контексте (ИИ)» row (only in the snapshot).
      const rowList = t.changes.filter(c => c.field === 'russian' || c.field === 'gloss');
      // The body and the snapshot change together or not at all: without the level in the body, no row of it changes.
      if (rowList.length && !(version && Array.isArray(version.rows))) { for (const c of rowList) pending.push({ t, c, status: 'rejected', code: 'NEWS_NOT_FOUND', before: null, after: null }); }
      else if (rowList.length) {
        const r = RowCorrections.applyRowChanges(work.snapshot, rowList, { allowRemove: reverse });
        work.snapshot = r.snapshot;
        rowList.forEach((c, i) => {
          const x = r.results[i];
          // The lineage carries the gloss row too: the Room drops a row the publication no longer has.
          if (x.status === 'applied' && c.field === 'gloss') { work.glossChanged = true; work.rowChanges.push({ order_index: x.order_index, field: 'gloss', from: x.before, to: x.after }); }
          else if (x.status === 'applied') {
            const row = version && version.rows && version.rows[x.order_index];
            if (!row) { pending.push({ t, c, status: 'rejected', code: 'CORRECTION_ROW_NOT_FOUND', before: x.before, after: null }); return; }
            row.ru = x.after; row.field_meta = { ...(row.field_meta || {}), ru: { ...RowCorrections.DOT_FIELD_META } };
            work.rowChanges.push({ order_index: x.order_index, field: 'russian', from: x.before, to: x.after });
          }
          pending.push({ t, c, status: x.status, code: x.code, before: x.before, after: x.status === 'rejected' ? null : x.after });
        });
      }
      for (const c of t.changes.filter(c => c.field !== 'russian' && c.field !== 'gloss')) {
        if (!ARTICLE_FIELDS.has(c.field)) { pending.push({ t, c, status: 'rejected', code: 'CORRECTION_FIELD_FORBIDDEN', before: null, after: null }); continue; }
        const before = String(learning[c.field] == null ? '' : learning[c.field]);
        const problem = replacementProblem(c, reverse) || (titleChanges.has(c.field) ? 'CORRECTION_ROW_DUPLICATE' : null)
          || (c.field === 'subtitle_ru' && !learning.subtitle_he ? 'CORRECTION_FIELD_FORBIDDEN' : null);
        if (problem) { pending.push({ t, c, status: 'rejected', code: problem, before, after: null }); continue; }
        const after = c.replacement.trim();
        if (before === after) { pending.push({ t, c, status: 'noop', before, after }); continue; }
        if (before !== c.expected) { pending.push({ t, c, status: 'rejected', code: 'CORRECTION_EXPECTED_MISMATCH', before, after: null }); continue; }
        titleChanges.set(c.field, after); learning[c.field] = after;
        pending.push({ t, c, status: 'applied', before, after });
      }
    }
    // The snapshots that change: a corrected level, and every level when the title or subtitle changed.
    const changed = [];
    for (const w of works.values()) {
      if (!w.rowChanges.length && !w.glossChanged && !titleChanges.size) continue;
      const text = w.snapshot.library.texts[0];
      text.source_meta = text.source_meta && typeof text.source_meta === 'object' ? text.source_meta : {};
      const meta = text.source_meta.news && typeof text.source_meta.news === 'object' ? text.source_meta.news : null;
      if (meta) for (const [f, v] of titleChanges) meta[f] = v;
      // The batch that made this snapshot: a rollback never returns to the exact earlier bytes, so a snapshot address
      // (served immutable) never changes meaning and the lineage never loops back to an earlier snapshot.
      text.source_meta.correction_batch = batchId;
      const json = JSON.stringify(w.snapshot), newSha = sha(canonicalJson(w.snapshot));
      changed.push({ w, json, newSha });
    }
    for (const p of changed) {
      await dbRun(db, 'UPDATE news_works SET snapshot_json=?, snapshot_sha256=? WHERE work_id=?', [p.json, p.newSha, p.w.work_id]);
      await dbRun(db, `INSERT OR IGNORE INTO publication_snapshot_lineage(slug,public_work_id,from_sha256,to_sha256,kind,changes_json,created_at) VALUES(?,?,?,?,'TEXT_ONLY',?,?)`,
        [slug, p.w.work_id, p.w.snapshot_sha256, p.newSha, canonicalJson(p.w.rowChanges), at]);
    }
    if (changed.length) {
      const sets = ['body_json=?', 'updated_at=?'], vals = [JSON.stringify(body), at];
      if (titleChanges.has('title_ru')) { sets.push('title_ru=?', 'title_norm=?'); vals.push(learning.title_ru, C.normalizeHebrewText(article.title_he + ' ' + learning.title_ru).toLowerCase()); }
      await dbRun(db, `UPDATE news_articles SET ${sets.join(',')} WHERE article_id=?`, [...vals, articleId]);
    }
    const shaOf = new Map(changed.map(p => [p.w.work_id, p.newSha]));
    for (const p of pending) {
      const w = works.get(p.t.workId);
      await journal('news', slug, p.t.workId, p.c, p.status, p.code, p.before, p.after, w ? w.snapshot_sha256 : null, p.status === 'applied' ? (shaOf.get(p.t.workId) || (w && w.snapshot_sha256)) : null);
    }
    return changed.length ? [articleId] : [];
  }

  async function correctOverview(t, journal, at, reverse) {
    const row = ITEM_KEY.test(t.itemKey) ? await dbGet(db, 'SELECT * FROM news_overview_items WHERE item_key=?', [t.itemKey]) : null;
    const slug = row ? 'news-overview-' + row.day : 'news-overview';
    if (!row) { for (const c of t.changes) await journal('news-overview', slug, t.itemKey, c, 'rejected', 'OVERVIEW_ITEM_NOT_FOUND', null, null, null); return []; }
    let marks = {}; try { marks = JSON.parse(row.corrected_json || '{}') || {}; } catch (_) { marks = {}; }
    const sets = [], vals = [], seen = new Set();
    for (const c of t.changes) {
      if (!OVERVIEW_FIELDS.has(c.field) || !row[OVERVIEW_HE[c.field]]) { await journal('news-overview', slug, t.itemKey, c, 'rejected', 'CORRECTION_FIELD_FORBIDDEN', null, null, null); continue; }
      const before = String(row[c.field] == null ? '' : row[c.field]);
      const problem = replacementProblem(c, reverse) || (seen.has(c.field) ? 'CORRECTION_ROW_DUPLICATE' : null);
      if (problem) { await journal('news-overview', slug, t.itemKey, c, 'rejected', problem, before, null, null); continue; }
      seen.add(c.field);
      const after = c.replacement.trim();
      if (before === after) { await journal('news-overview', slug, t.itemKey, c, 'noop', null, before, after, null); continue; }
      if (before !== c.expected) { await journal('news-overview', slug, t.itemKey, c, 'rejected', 'CORRECTION_EXPECTED_MISMATCH', before, null, null); continue; }
      // A correction keeps the field against later edition packs; its rollback lets them improve it again.
      sets.push(c.field + '=?'); vals.push(after || null);
      if (reverse) delete marks[c.field]; else marks[c.field] = true;
      await journal('news-overview', slug, t.itemKey, c, 'applied', null, before, after, null);
    }
    if (!sets.length) return [];
    await dbRun(db, `UPDATE news_overview_items SET ${sets.join(',')}, corrected_json=?, updated_at=? WHERE item_key=?`, [...vals, Object.keys(marks).length ? JSON.stringify(marks) : null, at, t.itemKey]);
    return [t.itemKey];
  }

  const keyBase = (idempotencyKey, input) => String(idempotencyKey || '').slice(0, 160) || 'news-corr-' + sha(JSON.stringify(input)).slice(0, 40);
  const candidateId = (actor, base, attempt) => 'pcb_' + sha('news\u0000' + String(actor && actor.id) + '\u0000' + base + (attempt ? '\u0000' + attempt : '')).slice(0, 24);
  // The stored batch a repeat of this key returns, or the id of a new attempt. → { prior } | { batchId }
  async function slotFor(actor, base) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = candidateId(actor, base, attempt);
      if (!(await dbGet(db, 'SELECT 1 x FROM publication_correction_batches WHERE batch_id=?', [candidate]))) return { batchId: candidate };
      if (!(await retryable(candidate))) return { prior: candidate };
    }
    throw coded('IDEMPOTENCY_CONFLICT', 409);
  }
  // Inside the caller's transaction. keys collects the search-index keys to refresh after the commit.
  async function applyLocked(actor, req, { base, actorLabel = null, source = null, rolledBackOf = null }, keys) {
    const src = source === 'dot' || source === 'owner' ? source : actor && actor.kind === 'editor' ? 'dot' : 'owner';
    const slot = await slotFor(actor, base);
    if (slot.prior) return resultOf(slot.prior);
    const batchId = slot.batchId, at = now(), reverse = !!rolledBackOf;
    // Written as done at once: the batch commits with its rows, and the Mediatheque reconcile never sees it pending.
    await dbRun(db, `INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,rolled_back_of,applied,rejected,state,created_at) VALUES(?,?,?,?,?,?,0,0,'done',?)`,
      [batchId, req.batch.label, req.batch.reason, actorLabel ? String(actorLabel).slice(0, 160) : String(actor && actor.id), src, rolledBackOf, at]);
    const journal = (corpusId, slug, workId, c, status, code, before, after, snapBefore, snapAfter = null) => dbRun(db,
      `INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,start_ms,status,reject_code,snapshot_before,snapshot_after,created_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?,?,?,?,?)`, [rid('pcr_'), batchId, corpusId, slug, String(workId || '').slice(0, 80) || '?', Number.isInteger(c.order_index) && c.order_index >= 0 ? c.order_index : 0,
        c.field, before, after, c.defect, status, code || null, snapBefore, snapAfter, at]);
    const byArticle = new Map(), corrected = [];
    for (const t of req.targets) {
      if (t.kind === 'overview') { keys.push(...await correctOverview(t, journal, at, reverse)); continue; }
      const m = WORK_ID.exec(t.workId);
      const articleId = m ? m[1] : '?';
      if (!byArticle.has(articleId)) byArticle.set(articleId, []);
      byArticle.get(articleId).push(t);
    }
    for (const [articleId, targets] of byArticle) corrected.push(...await correctArticle(articleId, targets, journal, at, batchId, reverse));
    keys.push(...corrected);
    const c = await dbGet(db, "SELECT SUM(status='applied') a, SUM(status='rejected') r FROM publication_corrections WHERE batch_id=?", [batchId]);
    await dbRun(db, 'UPDATE publication_correction_batches SET applied=?, rejected=? WHERE batch_id=?', [Number(c && c.a || 0), Number(c && c.r || 0), batchId]);
    for (const articleId of corrected) await event(actor, 'corrected', { articleId, detail: { batch_id: batchId } });
    return resultOf(batchId);
  }

  // actor: { id, kind:'owner'|'editor' }. → the batch result (also for a replayed key).
  async function apply(actor, input, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const req = normalize(input), keys = [];
    const result = await transaction(() => applyLocked(actor, req, { base: keyBase(idempotencyKey, input), actorLabel, source }, keys));
    if (keys.length) await refresh([...new Set(keys)]);
    return result;
  }

  // Rollback = the reverse corrections as a new batch; a row changed again after the correction keeps its later text.
  // One transaction: the reverse batch and the originals marked rolled_back commit together; a repeat returns the batch.
  async function rollback(actor, ref, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const batchId = ref && ref.batchId ? String(ref.batchId) : null, correctionId = ref && ref.correctionId ? String(ref.correctionId) : null;
    if (!batchId === !correctionId) throw coded('PUBLICATION_INPUT_INVALID');
    const base = String(idempotencyKey || '').slice(0, 160) || 'rollback:' + (batchId || correctionId);
    const keys = [];
    const result = await transaction(async () => {
      const slot = await slotFor(actor, base);
      if (slot.prior) return resultOf(slot.prior);
      const q = NEWS_CORPORA.map(() => '?').join(',');
      const rows = batchId
        ? await dbAll(db, `SELECT * FROM publication_corrections WHERE batch_id=? AND status='applied' AND corpus_id IN (${q}) ORDER BY rowid`, [batchId, ...NEWS_CORPORA])
        : await dbAll(db, `SELECT * FROM publication_corrections WHERE correction_id=? AND status='applied' AND corpus_id IN (${q})`, [correctionId, ...NEWS_CORPORA]);
      if (!rows.length) throw coded('CORRECTION_NOT_FOUND', 404);
      const origin = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [rows[0].batch_id]);
      const targets = new Map();
      for (const r of rows) {
        const k = r.corpus_id + '\u0000' + r.public_work_id;
        if (!targets.has(k)) targets.set(k, { ...(r.corpus_id === 'news-overview' ? { item_key: r.public_work_id } : { work_id: r.public_work_id }), changes: [] });
        targets.get(k).changes.push({ order_index: r.order_index, field: r.field, expected: r.after_text, replacement: r.before_text == null ? '' : r.before_text, defect: 'rollback ' + r.correction_id });
      }
      const req = normalize({ batch: { label: ('Откат: ' + origin.label).slice(0, 300), reason: correctionId ? 'correction ' + correctionId : 'batch ' + origin.batch_id }, targets: [...targets.values()] });
      const out = await applyLocked(actor, req, { base, actorLabel, source, rolledBackOf: origin.batch_id }, keys);
      for (const t of out.targets) for (const r of t.results) {
        if (r.status !== 'applied' && r.status !== 'noop') continue;
        const id = t.item_key || t.work_id;
        const original = rows.find(x => x.public_work_id === id && x.field === r.field && ((r.field !== 'russian' && r.field !== 'gloss') || x.order_index === r.order_index));
        if (original) await dbRun(db, "UPDATE publication_corrections SET status='rolled_back', rolled_back_by=? WHERE correction_id=? AND status='applied'", [out.batch_id, original.correction_id]);
      }
      return out;
    });
    if (keys.length) await refresh([...new Set(keys)]);
    return result;
  }

  // Is this journal reference a News correction? (The owner's journal tab rolls back through one route.)
  async function owns(ref) {
    const row = ref && ref.batchId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE batch_id=? LIMIT 1', [String(ref.batchId)])
      : ref && ref.correctionId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE correction_id=?', [String(ref.correctionId)]) : null;
    return !!(row && NEWS_CORPORA.includes(row.corpus_id));
  }
  async function list({ limit = 30 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 30));
    const batches = await dbAll(db, `SELECT * FROM publication_correction_batches b WHERE EXISTS (SELECT 1 FROM publication_corrections c WHERE c.batch_id=b.batch_id AND c.corpus_id IN ('news','news-overview'))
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
  return { apply, rollback, owns, list };
}

module.exports = { createNewsCorrections, normalize, RETRYABLE };
