'use strict';
// dot-editor corrections of the owner's personal materials (live corpora phase 4, plan
// docs/superpowers/plans/2026-12-02-live-corpora-p4-personal.md; spec 2026-12-01-dot-corrections D2, §6.4 item 4).
//
// The owner's devices own their texts: cloud sync is last-writer-wins by text updated_at and a newer server copy is
// pulled as a whole text (mode:'replace'). A correction written into the server copy would be overwritten by the next
// push of a device. So dot never writes a text: it reads the owner's cloud copy (consented replica), sends a batch, and
// the server journals each change as `pending`. The owner's device applies pending changes right after its regular
// sync (its copy is current then), with the same rule as the Room: a row still holding the expected text takes the
// replacement, a row the owner changed keeps the owner's text. The device posts a receipt per change; the next sync
// carries the corrected text to the cloud and to the owner's other devices.
//
// Fields: 'russian' (the row's translation) and 'gloss' (its «В контексте (ИИ)» row: { glosses, mwe }). The layer of a
// personal text lives on the devices (it never travels with the cloud copy); what dot sees is the device's own source:
// the paid server answer for the row (ingest/wordGlossCache.js, the same file the device gets) with the corrections
// already applied on top. A device applies a gloss change as the owner's own correction of those words (locked, the AI
// answer kept for undo). The owner's other devices take applied changes from GET /api/personal-corrections/applied
// (a cursor feed): gloss changes, and the move of a row's layer to its corrected translation (the layer is keyed by
// the row's content, so a new translation would otherwise orphan the paid glosses).
//
// Journal rows (migration 105): corpus_id/slug 'personal', public_work_id = text_key, order_index = row,
// field 'russian' | 'gloss' (before/after = canonical JSON), snapshot_before = the row id in the cloud copy (the device finds the row by it, order_index is
// the fallback), snapshot_after = the device that applied it. Status: pending (waiting for a device) → applied | noop |
// rejected (PERSONAL_ROW_CHANGED, PERSONAL_ROW_NOT_FOUND) | rolled_back.
// The owner's library is corpus 'personal'; another person's is 'personal:<user_id>' (forUser) — never a shared one.
const crypto = require('node:crypto');
const { withTxnLock } = require('../db/txnLock');
const { rowGlossInput } = require('../publication/glossRowKey');

// Gloss values exactly as the other corpora compare them (lib/atlasLiveEdition.js glossValue/canonical).
function stable(v) {
  if (Array.isArray(v)) return v.map(stable);
  if (v && typeof v === 'object') return Object.fromEntries(Object.keys(v).sort().map(k => [k, stable(v[k])]));
  return v;
}
const glossValue = row => row ? { glosses: (row.glosses || []).map(g => ({ gloss: String(g && g.gloss || ''), ...(g && g.wrong_hint ? { wrong_hint: true } : {}) })),
  mwe: (row.mwe || []).map(m => ({ from: m && m.from, to: m && m.to, gloss: String(m && m.gloss || '') })) } : null;
const glossText = v => v == null || v === '' ? null : JSON.stringify(stable(glossValue(v)));
const badGloss = g => !g.trim() || g.length > 120 || /[\u05d0-\u05ea]/.test(g);
// A layer value for this row, normalized, or null when it is not one: one gloss per word of the row, no empty or
// Hebrew gloss, multi-word spans inside the row.
function layerValue(row, value) {
  const words = (rowGlossInput(row) || { words: [] }).words.length;
  const v = value && typeof value === 'object' && Array.isArray(value.glosses) && (value.mwe == null || Array.isArray(value.mwe)) ? glossValue(value) : null;
  if (!v || !words || v.glosses.length !== words || v.glosses.some(g => badGloss(g.gloss))) return null;
  if ((value.mwe || []).some(m => !m || typeof m !== 'object')) return null;
  if (v.mwe.some(m => !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 0 || m.to <= m.from || m.to >= words || badGloss(m.gloss))) return null;
  return v;
}
const parsed = (field, v) => (field === 'gloss' || field === 'tags') && v != null && v !== '' ? JSON.parse(v) : v;

const dbGet = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
const dbAll = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const dbRun = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const dbExec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const rid = p => p + crypto.randomBytes(12).toString('hex');
const coded = (code, status = 400) => Object.assign(new Error(code), { code, status });
const text = (v, max) => String(v == null ? '' : v).slice(0, max);
const CORPUS = 'personal';
const KEY = /^[A-Za-z0-9._:-]{1,200}$/;
const MAX_RU = 4000;
const FIELDS = new Set(['russian', 'gloss']);
// The person's AI assistant may also correct the niqqud and both transliterations (assistant corrections, release A).
const ASSISTANT_FIELDS = new Set(['russian', 'hebrew_niqqud', 'hebrew_plain', 'translit', 'translit_ru', 'title', 'tags']);
// A typo fix in the row's Hebrew: plain letters (no niqqud marks; maqaf and sof pasuq are punctuation).
const NIQQUD_MARK = /[\u0591-\u05bd\u05bf-\u05c2\u05c4-\u05c7]/;
const badHebrew = v => typeof v !== 'string' || !v.trim() || v.length > 4000 || /[\r\n\u0000]/.test(v) || !/[\u05d0-\u05ea]/.test(v) || NIQQUD_MARK.test(v);
function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[b.length];
}
// The same row with a typo fixed: a few letters or spaces changed (at most 2, or 15% of a long row's letters) — a word
// split or joined by a space is the commonest typo of a built material ("ה רגיז" for "הרגיז") — and at most one word more or less.
function closeHebrew(was, now) {
  const words = s => String(s).trim().split(/\s+/).filter(Boolean).length;
  const shape = s => String(s).replace(/[^\u05d0-\u05ea\s]/g, '').replace(/\s+/g, ' ').trim();
  if (Math.abs(words(was) - words(now)) > 1) return false;
  const a = shape(was), b = shape(now);
  return editDistance(a, b) <= Math.max(2, Math.ceil(a.replace(/ /g, '').length * 0.15));
}
// The material's own fields (not a row's): journaled at order_index 0, the device changes the text record.
const META_FIELDS = new Set(['title', 'tags']);
const TAGS_MAX = 12, TAG_MAX = 40, TITLE_MAX = 200;
const badTitle = v => typeof v !== 'string' || !v.trim() || v.trim().length > TITLE_MAX || /[\r\n\u0000]/.test(v);
// Tags as stored: trimmed, distinct, at most TAGS_MAX of at most TAG_MAX characters; null when not a tag list.
function tagList(v) {
  if (!Array.isArray(v)) return null;
  const out = [];
  for (const x of v) {
    if (typeof x !== 'string' || /[\r\n\u0000]/.test(x)) return null;
    const t = x.trim();
    if (!t || t.length > TAG_MAX) return null;
    if (!out.includes(t)) out.push(t);
  }
  return out.length <= TAGS_MAX ? out : null;
}
const TEXT_FIELDS = new Set(['russian', 'hebrew_niqqud', 'hebrew_plain', 'translit', 'translit_ru']);
// The owner keeps the corpus dot has written since 3.11.943; every other person has a corpus of their own.
// A change is in the text when it was applied — or when a device found it already in place («noop» receipt on a
// pending change, journaled before 3.11.978 when two tabs raced; a pending change always differs from its before).
const IN_TEXT = "(status='applied' OR (status='noop' AND before_text IS NOT after_text))";
const inText = r => r.status === 'applied' || (r.status === 'noop' && r.before_text !== r.after_text);
const corpusOf = (userId, ownerUserId) => String(userId) === String(ownerUserId) ? CORPUS : CORPUS + ':' + String(userId);
// Pointed spelling may drop the vav/yod of plain spelling (גָּדֹל / גדול): compare the skeleton without them.
// The niqqud points the row's own letters. Both sides lose marks, bidi controls and presentation forms (NFD splits
// U+FB1D–FB4F into letter + mark); maqaf and hyphen are spaces. The pointed text may drop a vowel letter (ו, י — ktiv
// haser), never add or change one: «ספר» → «סִפּוּר» is another word.
const letters = v => String(v || '').normalize('NFD').replace(/[\u200E\u200F\u202A-\u202E\u2066-\u2069]/g, '')
  .replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7]/g, '').replace(/[\u05BE-]/g, ' ').replace(/\s+/g, ' ').trim();
function sameLetters(plain, pointed) {
  const p = letters(plain), n = letters(pointed);
  let i = 0, j = 0;
  while (i < p.length || j < n.length) {
    if (i < p.length && j < n.length && p[i] === n[j]) { i++; j++; continue; }
    if (i < p.length && (p[i] === '\u05D5' || p[i] === '\u05D9')) { i++; continue; }
    return false;
  }
  return true;
}
const badTranslit = v => typeof v !== 'string' || !v.trim() || v.length > MAX_RU || /[\r\n\u0000]/.test(v) || /[\u05d0-\u05ea]/.test(v);
const RECEIPTS = { applied: 'applied', noop: 'noop', changed: 'PERSONAL_ROW_CHANGED', missing: 'PERSONAL_ROW_NOT_FOUND' };

function normalize(input) {
  const b = input && input.batch || {};
  const label = text(b.label, 300).trim();
  if (!label) throw coded('PUBLICATION_INPUT_INVALID');
  const targets = Array.isArray(input && input.targets) ? input.targets : null;
  if (!targets || !targets.length || targets.length > 20) throw coded('PUBLICATION_INPUT_INVALID');
  const changes = [], keys = new Set();
  for (const t of targets) {
    const key = String(t && t.text_key || '');
    if (!KEY.test(key) || keys.has(key) || !Array.isArray(t.changes)) throw coded('PUBLICATION_INPUT_INVALID');
    keys.add(key);
    for (const c of t.changes) changes.push({ text_key: key, order_index: Number.isInteger(c && c.order_index) && c.order_index >= 0 ? c.order_index : null,
      field: String(c && c.field || 'russian').slice(0, 40), expected: c && c.expected, replacement: c && c.replacement,
      defect: c && c.defect != null ? text(c.defect, 1000) : null });
  }
  if (!changes.length || changes.length > 200) throw coded('PUBLICATION_INPUT_INVALID');
  return { batch: { label, reason: text(b.reason, 2000) }, changes };
}
const badRu = v => typeof v !== 'string' || !v.trim() || v.length > MAX_RU || /[\r\n\u0000]/.test(v);

// The text of the owner's cloud copy: { text_key, title, updated_at, rows: [{ row_id, order_index, hebrew_niqqud,
// hebrew_plain, russian }] } or null.
function textOf(key, payloadJson, updatedAt) {
  let parsed = null;
  try { parsed = JSON.parse(payloadJson); } catch (_) { return null; }
  const t = parsed && (Array.isArray(parsed.texts) ? parsed.texts[0] : parsed.library && Array.isArray(parsed.library.texts) ? parsed.library.texts[0] : null);
  if (!t || !Array.isArray(t.rows)) return null;
  return { text_key: key, title: String(t.title || ''), tags: (Array.isArray(t.tags) ? t.tags : []).filter(x => typeof x === 'string'), updated_at: updatedAt || null,
    rows: t.rows.map(r => ({ row_id: r.row_id == null ? null : String(r.row_id), order_index: Number(r.order_index),
      hebrew_niqqud: String(r.hebrew_niqqud || ''), hebrew_plain: String(r.hebrew_plain || ''), russian: String(r.russian || ''),
      translit: String(r.translit || ''), translit_ru: String(r.translit_ru || ''),
      ...(r.meta ? { meta: r.meta } : {}) })) };  // meta (derived pointing) only for the layer key; dot's read drops it
}

// artifacts: db/learnerArtifactsRepo ({ listWithMeta, get, payloadJsonFor }); ownerId() → the owner's user id;
// aiRow({ he, ru, words }) → the paid server answer { glosses, mwe } for that row content, or null.
function createPersonalCorrections({ db, artifacts, ownerId, aiRow = () => null, now = () => new Date().toISOString(), corpus = CORPUS }) {
  // Another person's journal: the same code in their corpus, reading their cloud copy (cached per person).
  const people = new Map();
  let self = null;
  async function forUser(userId) {
    const uid = String(userId || '');
    if (!uid) throw coded('UNAUTHENTICATED', 401);
    if (corpus !== CORPUS) throw coded('PUBLICATION_INPUT_INVALID');
    if (uid === String(await ownerId())) return self;
    if (!people.has(uid)) people.set(uid, createPersonalCorrections({ db, artifacts, ownerId: async () => uid, aiRow, now, corpus: corpusOf(uid, null) }));
    return people.get(uid);
  }
  const transaction = task => withTxnLock(async () => {
    await dbExec(db, 'BEGIN IMMEDIATE');
    try { const r = await task(); await dbExec(db, 'COMMIT'); return r; }
    catch (e) { try { await dbExec(db, 'ROLLBACK'); } catch (_) {} throw e; }
  });
  let queue = Promise.resolve();
  const serialize = task => { const r = queue.then(task, task); queue = r.catch(() => {}); return r; };

  async function texts({ q = '', limit = 200 } = {}) {
    const owner = await ownerId();
    const needle = String(q || '').trim().toLowerCase();
    const rows = (await artifacts.listWithMeta(owner)).filter(r => r.artifact_key !== '__state__' && KEY.test(String(r.artifact_key)));
    return rows.filter(r => !needle || String(r.title || '').toLowerCase().includes(needle))
      .sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)))
      .slice(0, Math.max(1, Math.min(500, Number(limit) || 200)))
      .map(r => ({ text_key: r.artifact_key, title: r.title || '', rows: r.rows_count == null ? null : Number(r.rows_count), updated_at: r.updated_at }));
  }
  async function readCopy(key) {
    if (!KEY.test(String(key || ''))) return null;
    const row = await artifacts.get(await ownerId(), String(key));
    if (!row) return null;
    return textOf(String(key), await artifacts.payloadJsonFor(row, false), row.updated_at);
  }
  // The layer row as the owner's device has it: the paid answer for this row content (or for one of its earlier
  // translations, carried to the corrected one by the device) with the latest applied gloss change on top.
  async function contextOf(key, row) {
    const history = await dbAll(db, `SELECT field, before_text, after_text FROM publication_corrections
      WHERE corpus_id=? AND ${IN_TEXT} AND public_work_id=? AND order_index=? ORDER BY rowid DESC`, [corpus, key, row.order_index]);
    const latest = history.find(h => h.field === 'gloss');
    if (latest && latest.after_text) return JSON.parse(latest.after_text);
    const input = rowGlossInput(row);
    if (!input) return null;
    const ru = [input.ru, ...history.filter(h => h.field === 'russian' && h.before_text != null).map(h => String(h.before_text).replace(/\s+/g, ' ').trim())];
    for (const r of new Set(ru)) {
      const hit = await aiRow({ ...input, ru: r });
      if (hit) return glossValue(hit);
    }
    return null;
  }
  // dot's read: the cloud copy, each row with its layer row (context_ai, null when the row has none).
  async function readText(key, indices) {
    const copy = await readCopy(key);
    if (!copy) return null;
    const rows = [];
    const selected = Array.isArray(indices) ? new Set(indices) : null;
    for (const r of copy.rows) {
      if (selected && !selected.has(r.order_index)) continue;
      const { meta, ...pub } = r;
      rows.push({ ...pub, context_ai: await contextOf(copy.text_key, r) });
    }
    return { ...copy, rows };
  }

  async function resultOf(batchId) {
    const batch = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [batchId]);
    if (!batch) return null;
    const rows = await dbAll(db, 'SELECT * FROM publication_corrections WHERE batch_id=? ORDER BY rowid', [batchId]);
    return { batch_id: batchId, label: batch.label, source: batch.source, rolled_back_of: batch.rolled_back_of, state: batch.state,
      applied: batch.applied, rejected: batch.rejected, pending: rows.filter(r => r.status === 'pending').length,
      results: rows.map(r => ({ correction_id: r.correction_id, text_key: r.public_work_id, order_index: r.order_index, field: r.field, status: r.status,
        ...(r.reject_code ? { code: r.reject_code } : {}), before: parsed(r.field, r.before_text), after: parsed(r.field, r.after_text) })) };
  }
  const candidateId = (actor, base, attempt) => 'pcb_' + sha(corpus + '\u0000' + String(actor && actor.id) + '\u0000' + base + (attempt ? '\u0000' + attempt : '')).slice(0, 24);
  async function slotFor(actor, base) {
    for (let attempt = 0; attempt < 50; attempt++) {
      const candidate = candidateId(actor, base, attempt);
      if (!(await dbGet(db, 'SELECT 1 x FROM publication_correction_batches WHERE batch_id=?', [candidate]))) return { batchId: candidate };
      const retry = await dbAll(db, "SELECT reject_code FROM publication_corrections WHERE batch_id=? AND status='rejected'", [candidate]);
      if (!retry.some(r => r.reject_code === 'CORRECTION_INTERNAL')) return { prior: candidate };
    }
    throw coded('IDEMPOTENCY_CONFLICT', 409);
  }

  // Each change is checked against the cloud copy now; a valid one waits for the owner's device.
  // context: { [text_key]: { [order_index]: layer } } — the layer the person's device reported for rows the server has
  // no answer for (a layer the assistant built lives on the device only); the device checks it again when applying.
  async function applyLocked(actor, req, { base: keyBase, actorLabel = null, source = null, rolledBackOf = null, reverseOf = null, fields = FIELDS, context = null }) {
    // The journal knows two sources (migration 105): a person's AI assistant writes as 'dot', named by its actor id.
    const src = source === 'assistant' ? 'dot' : source === 'dot' || source === 'owner' ? source : actor && actor.kind === 'editor' ? 'dot' : 'owner';
    const slot = await slotFor(actor, keyBase);
    if (slot.prior) return resultOf(slot.prior);
    const batchId = slot.batchId, at = now();
    const copies = new Map();
    for (const key of new Set(req.changes.map(c => c.text_key))) {
      try { copies.set(key, await readCopy(key)); } catch (e) { console.error('[personal-corrections] read failed:', e && e.message); copies.set(key, undefined); }
    }
    const pendingRows = await dbAll(db, "SELECT public_work_id, order_index, field FROM publication_corrections WHERE corpus_id=? AND status='pending'", [corpus]);
    const busy = new Set(pendingRows.map(r => r.public_work_id + '\u0000' + r.order_index + '\u0000' + r.field));
    const seen = new Set(), planned = [];
    // A typo fix changes the row's letters: its niqqud comes in the same batch and points the new letters.
    const rowKey = c => c.text_key + '\u0000' + c.order_index;
    const newPlain = new Map(), newNiqqud = new Map();
    if (!reverseOf) for (const c of req.changes) {
      // only a fix that is itself a typo fix re-letters the row (a refused one leaves the niqqud checked against the old letters)
      if (c.field === 'hebrew_plain' && !badHebrew(c.replacement)) {
        const cp = copies.get(c.text_key), r0 = cp && cp.rows.find(x => x.order_index === c.order_index);
        if (r0 && closeHebrew(r0.hebrew_plain, c.replacement.trim())) newPlain.set(rowKey(c), c.replacement.trim());
      }
      if (c.field === 'hebrew_niqqud' && typeof c.replacement === 'string') newNiqqud.set(rowKey(c), c.replacement);
    }
    for (let i = 0; i < req.changes.length; i++) {
      const c = req.changes[i], meta = META_FIELDS.has(c.field);
      if (meta) c.order_index = 0;
      const copy = copies.get(c.text_key), slotKey = c.text_key + '\u0000' + c.order_index + '\u0000' + c.field;
      const row = copy && (meta ? { order_index: 0, row_id: null } : copy.rows.find(r => r.order_index === c.order_index));
      let before = null;
      if (row && meta) before = c.field === 'title' ? copy.title : JSON.stringify(copy.tags || []);
      else if (row && TEXT_FIELDS.has(c.field)) before = row[c.field];
      else if (row && c.field === 'gloss') {
        try { before = glossText(await contextOf(c.text_key, row)); } catch (e) { console.error('[personal-corrections] layer read failed:', e && e.message); before = undefined; }
        if (before === null && context && context[c.text_key] && context[c.text_key][c.order_index]) before = glossText(layerValue(row, context[c.text_key][c.order_index]));
      }
      const reject = code => planned.push({ c, status: 'rejected', code, before: before === undefined ? null : before, row });
      if (copy === undefined || before === undefined) { reject('CORRECTION_INTERNAL'); continue; }
      if (!fields.has(c.field)) { reject('CORRECTION_FIELD_UNSUPPORTED'); continue; }
      if (!copy) { reject('PERSONAL_TEXT_NOT_FOUND'); continue; }
      if (c.order_index == null || !row) { reject('PERSONAL_ROW_NOT_FOUND'); continue; }
      if (seen.has(slotKey)) { reject('CORRECTION_ROW_DUPLICATE'); continue; }
      seen.add(slotKey);
      if (busy.has(slotKey)) { reject('PERSONAL_ROW_PENDING'); continue; }
      let after;
      if (c.field === 'title') {
        if (typeof c.expected !== 'string' || c.expected !== copy.title) { reject('CORRECTION_EXPECTED_MISMATCH'); continue; }
        if (badTitle(c.replacement)) { reject('CORRECTION_REPLACEMENT_INVALID'); continue; }
        after = c.replacement.trim();
      } else if (c.field === 'tags') {
        const was = tagList(c.expected), next = tagList(c.replacement);
        if (!was || JSON.stringify(was) !== before) { reject('CORRECTION_EXPECTED_MISMATCH'); continue; }
        if (!next) { reject('CORRECTION_REPLACEMENT_INVALID'); continue; }
        after = JSON.stringify(next);
      } else if (TEXT_FIELDS.has(c.field)) {
        if (typeof c.expected !== 'string' || c.expected !== row[c.field]) { reject('CORRECTION_EXPECTED_MISMATCH'); continue; }
        // A reverse change puts back what the row had before: it is not checked again (an empty transliteration may return).
        if (reverseOf ? typeof c.replacement !== 'string'
          : c.field === 'hebrew_plain' ? badHebrew(c.replacement)
          : c.field === 'russian' || c.field === 'hebrew_niqqud' ? badRu(c.replacement) : badTranslit(c.replacement)) { reject('CORRECTION_REPLACEMENT_INVALID'); continue; }
        // The niqqud only points the row's own Hebrew (its fixed letters when the batch fixes them): without its marks it is the same text.
        if (!reverseOf && c.field === 'hebrew_niqqud' && !sameLetters(newPlain.get(rowKey(c)) || row.hebrew_plain, c.replacement)) { reject('CORRECTION_NIQQUD_TEXT_MISMATCH'); continue; }
        if (!reverseOf && c.field === 'hebrew_plain') {
          const fixed = c.replacement.trim();
          if (!closeHebrew(row.hebrew_plain, fixed)) { reject('CORRECTION_HEBREW_TOO_DIFFERENT'); continue; }
          const niq = newNiqqud.get(rowKey(c));
          if (row.hebrew_niqqud && !(niq && sameLetters(fixed, niq))) { reject('CORRECTION_HEBREW_NEEDS_NIQQUD'); continue; }
          after = fixed;
        } else after = c.replacement;
      } else {
        // expected null = "this row has no layer": the change adds one (owner 2026-12-11). A layer expected where
        // there is none is still refused. A reverse change with no replacement takes an added layer away.
        if (before == null && c.expected != null) { reject('PERSONAL_CONTEXT_NOT_FOUND'); continue; }
        if (reverseOf && (c.replacement == null || c.replacement === '')) {
          if (glossText(c.expected) !== before) { reject('CORRECTION_EXPECTED_MISMATCH'); continue; }
          planned.push({ c, status: before == null ? 'noop' : 'pending', before, after: null, row, reverse: reverseOf[i] });
          continue;
        }
        const words = (rowGlossInput(row) || { words: [] }).words.length, v = c.replacement && typeof c.replacement === 'object' ? glossValue(c.replacement) : null;
        const rawMwe = v ? c.replacement.mwe || [] : [];
        if (!v || !Array.isArray(c.replacement.glosses) || !Array.isArray(rawMwe) || v.glosses.length !== words || v.glosses.some(g => badGloss(g.gloss))
          || rawMwe.some(m => !m || typeof m !== 'object') || v.mwe.some(m => !Number.isInteger(m.from) || !Number.isInteger(m.to) || m.from < 0 || m.to <= m.from || m.to >= words || badGloss(m.gloss))) { reject('CORRECTION_GLOSS_INVALID'); continue; }
        if (glossText(c.expected) !== before) { reject('CORRECTION_EXPECTED_MISMATCH'); continue; }
        after = glossText(v);
      }
      if (after === before) { planned.push({ c, status: 'noop', before, after, row }); continue; }
      planned.push({ c, status: 'pending', before, after, row, reverse: reverseOf ? reverseOf[i] : null });
    }
    return transaction(async () => {
      await dbRun(db, `INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,rolled_back_of,applied,rejected,state,created_at) VALUES(?,?,?,?,?,?,0,0,'done',?)`,
        [batchId, req.batch.label, req.batch.reason, actorLabel ? String(actorLabel).slice(0, 160) : String(actor && actor.id), src, rolledBackOf, at]);
      for (const p of planned) {
        const defect = p.reverse ? 'rollback ' + p.reverse : p.c.defect;
        await dbRun(db, `INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,start_ms,status,reject_code,snapshot_before,snapshot_after,created_at)
          VALUES(?,?,?,?,?,?,?,?,?,?,NULL,?,?,?,NULL,?)`, [rid('pcr_'), batchId, corpus, corpus, p.c.text_key, p.c.order_index == null ? 0 : p.c.order_index, p.c.field,
          p.before, p.status === 'rejected' ? null : p.after, defect, p.status, p.code || null, p.row && p.row.row_id ? p.row.row_id : null, at]);
      }
      await recount(batchId);
      return resultOf(batchId);
    });
  }
  async function recount(batchId) {
    const n = await dbGet(db, "SELECT SUM(status IN ('applied','rolled_back')) a, SUM(status='rejected') r FROM publication_corrections WHERE batch_id=?", [batchId]);
    await dbRun(db, 'UPDATE publication_correction_batches SET applied=?, rejected=? WHERE batch_id=?', [Number(n && n.a || 0), Number(n && n.r || 0), batchId]);
  }

  async function apply(actor, input, { idempotencyKey = '', actorLabel = null, source = null, fields = null, context = null } = {}) {
    const req = normalize(input);
    const base = String(idempotencyKey || '').slice(0, 160) || 'personal-corr-' + sha(JSON.stringify(input)).slice(0, 40);
    const allowed = fields ? new Set([...fields].filter(f => ASSISTANT_FIELDS.has(f) || FIELDS.has(f))) : FIELDS;
    return serialize(() => applyLocked(actor, req, { base, actorLabel, source, fields: allowed, context }));
  }

  // Rollback: a change still waiting for a device is withdrawn; an applied one gets a reverse change that the device
  // applies the same way (a row changed again since keeps its later text).
  async function rollback(actor, ref, { idempotencyKey = '', actorLabel = null, source = null } = {}) {
    const batchId = ref && ref.batchId ? String(ref.batchId) : null, correctionId = ref && ref.correctionId ? String(ref.correctionId) : null;
    if (!batchId === !correctionId) throw coded('PUBLICATION_INPUT_INVALID');
    const base = String(idempotencyKey || '').slice(0, 160) || 'rollback:' + (batchId || correctionId);
    return serialize(async () => {
      const where = batchId ? 'batch_id=?' : 'correction_id=?';
      const rows = await dbAll(db, `SELECT * FROM publication_corrections WHERE ${where} AND corpus_id=? AND (status='pending' OR ${IN_TEXT}) ORDER BY rowid`, [batchId || correctionId, corpus]);
      if (!rows.length) {
        const slot = await slotFor(actor, base);
        if (slot.prior) return resultOf(slot.prior);
        throw coded('CORRECTION_NOT_FOUND', 404);
      }
      const origin = await dbGet(db, 'SELECT * FROM publication_correction_batches WHERE batch_id=?', [rows[0].batch_id]);
      const waiting = rows.filter(r => r.status === 'pending'), applied = rows.filter(inText);
      const req = { batch: { label: ('Откат: ' + origin.label).slice(0, 300), reason: correctionId ? 'correction ' + correctionId : 'batch ' + origin.batch_id },
        changes: applied.map(r => ({ text_key: r.public_work_id, order_index: r.order_index, field: r.field, defect: null,
          expected: parsed(r.field, r.after_text), replacement: r.before_text == null ? '' : parsed(r.field, r.before_text) })) };
      if (!applied.length) {
        // Only waiting changes: withdraw them, journal a reverse batch without rows of its own.
        const slot = await slotFor(actor, base);
        if (slot.prior) return resultOf(slot.prior);
        return transaction(async () => {
          await dbRun(db, `INSERT INTO publication_correction_batches(batch_id,label,reason,actor_id,source,rolled_back_of,applied,rejected,state,created_at) VALUES(?,?,?,?,?,?,0,0,'done',?)`,
            [slot.batchId, req.batch.label, req.batch.reason, actorLabel ? String(actorLabel).slice(0, 160) : String(actor && actor.id), source === 'owner' ? 'owner' : 'dot', origin.batch_id, now()]);
          for (const r of waiting) await dbRun(db, "UPDATE publication_corrections SET status='rolled_back', rolled_back_by=? WHERE correction_id=? AND status='pending'", [slot.batchId, r.correction_id]);
          await recount(origin.batch_id);
          return { ...(await resultOf(slot.batchId)), withdrawn: waiting.length };
        });
      }
      const out = await applyLocked(actor, req, { base, actorLabel, source, rolledBackOf: origin.batch_id, reverseOf: applied.map(r => r.correction_id),
        fields: new Set([...FIELDS, ...ASSISTANT_FIELDS]) });
      if (waiting.length) await transaction(async () => {
        for (const r of waiting) await dbRun(db, "UPDATE publication_corrections SET status='rolled_back', rolled_back_by=? WHERE correction_id=? AND status='pending'", [out.batch_id, r.correction_id]);
        await recount(origin.batch_id);
      });
      return { ...out, withdrawn: waiting.length };
    });
  }

  // The owner's device: changes waiting for it, oldest first.
  async function pending({ limit = 200 } = {}) {
    const rows = await dbAll(db, `SELECT correction_id, public_work_id, order_index, field, before_text, after_text, snapshot_before, defect FROM publication_corrections
      WHERE corpus_id=? AND status='pending' ORDER BY created_at, rowid LIMIT ?`, [corpus, Math.max(1, Math.min(500, Number(limit) || 200))]);
    return rows.map(r => ({ correction_id: r.correction_id, text_key: r.public_work_id, order_index: r.order_index, row_id: r.snapshot_before || null,
      field: r.field, expected: parsed(r.field, r.before_text), replacement: parsed(r.field, r.after_text),
      // a reverse change gives the field back its own state (the device restores the edited mark it had)
      reverse: /^rollback pcr_[a-f0-9]{24}$/.test(String(r.defect || '')) }));
  }
  // The owner's other devices: applied changes after a cursor (seq), oldest first. A device replays them idempotently:
  // a gloss change by the same rule as the pending one, a translation change as the move of the row's layer.
  async function appliedAfter({ after = 0, limit = 200 } = {}) {
    const rows = await dbAll(db, `SELECT rowid seq, correction_id, public_work_id, order_index, field, before_text, after_text, snapshot_before, defect FROM publication_corrections
      WHERE corpus_id=? AND ${IN_TEXT} AND rowid > ? ORDER BY rowid LIMIT ?`, [corpus, Math.max(0, Number(after) || 0), Math.max(1, Math.min(500, Number(limit) || 200))]);
    // reverse: an undo (the other devices take an added layer away by it, as the first device did)
    return rows.map(r => ({ seq: r.seq, correction_id: r.correction_id, text_key: r.public_work_id, order_index: r.order_index, row_id: r.snapshot_before || null,
      field: r.field, expected: parsed(r.field, r.before_text), replacement: parsed(r.field, r.after_text), reverse: /^rollback pcr_[a-f0-9]{24}$/.test(String(r.defect || '')) }));
  }
  // The device's verdict on one change: applied | noop (already that text) | changed (owner's own text kept) | missing.
  // A change withdrawn meanwhile answers { withdrawn: true }: the device puts the row back if it still holds the
  // replacement.
  async function receipt(correctionId, { result, device = '' } = {}) {
    if (!Object.prototype.hasOwnProperty.call(RECEIPTS, result)) throw coded('PUBLICATION_INPUT_INVALID');
    return serialize(() => transaction(async () => {
      const row = await dbGet(db, "SELECT * FROM publication_corrections WHERE correction_id=? AND corpus_id=?", [String(correctionId || ''), corpus]);
      if (!row) throw coded('CORRECTION_NOT_FOUND', 404);
      if (row.status !== 'pending') return { ok: true, status: row.status, withdrawn: row.status === 'rolled_back' };
      // «noop» on a pending change: the replacement is already in the row (another tab or device put it there) — applied.
      const status = result === 'applied' || result === 'noop' ? 'applied' : 'rejected';
      await dbRun(db, 'UPDATE publication_corrections SET status=?, reject_code=?, snapshot_after=? WHERE correction_id=?',
        [status, status === 'rejected' ? RECEIPTS[result] : null, text(device, 120) || null, row.correction_id]);
      // A reverse change that reached the row closes the original.
      const of = /^rollback (pcr_[a-f0-9]{24})$/.exec(String(row.defect || ''));
      if (of && (status === 'applied' || status === 'noop')) {
        const original = await dbGet(db, `SELECT batch_id FROM publication_corrections WHERE correction_id=? AND ${IN_TEXT}`, [of[1]]);
        if (original) {
          await dbRun(db, "UPDATE publication_corrections SET status='rolled_back', rolled_back_by=? WHERE correction_id=?", [row.batch_id, of[1]]);
          await recount(original.batch_id);
        }
      }
      await recount(row.batch_id);
      return { ok: true, status };
    }));
  }

  // Many receipts in one call (a long assistant order is thousands of changes): each settled on its own, a failure
  // of one is its own answer.
  async function receipts(items, { device = '' } = {}) {
    const out = [];
    for (const x of (Array.isArray(items) ? items : []).slice(0, 200)) {
      const id = String(x && x.correction_id || '');
      try { out.push({ correction_id: id, ...(await receipt(id, { result: x && x.result, device })) }); }
      catch (e) { out.push({ correction_id: id, ok: false, error: e && e.code || 'CORRECTION_INTERNAL' }); }
    }
    return out;
  }

  async function owns(ref) {
    const row = ref && ref.batchId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE batch_id=? LIMIT 1', [String(ref.batchId)])
      : ref && ref.correctionId ? await dbGet(db, 'SELECT corpus_id FROM publication_corrections WHERE correction_id=?', [String(ref.correctionId)]) : null;
    return !!(row && row.corpus_id === corpus);
  }
  async function list({ limit = 30 } = {}) {
    const n = Math.max(1, Math.min(200, Number(limit) || 30));
    const batches = await dbAll(db, `SELECT * FROM publication_correction_batches b WHERE EXISTS (SELECT 1 FROM publication_corrections c WHERE c.batch_id=b.batch_id AND c.corpus_id=?)
      OR (b.rolled_back_of IS NOT NULL AND EXISTS (SELECT 1 FROM publication_corrections c WHERE c.batch_id=b.rolled_back_of AND c.corpus_id=?))
      ORDER BY created_at DESC, rowid DESC LIMIT ?`, [corpus, corpus, n]);
    const out = [];
    for (const b of batches) {
      const rows = await dbAll(db, `SELECT correction_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,defect,status,reject_code,rolled_back_by,snapshot_after
        FROM publication_corrections WHERE batch_id=? ORDER BY rowid`, [b.batch_id]);
      out.push({ batch_id: b.batch_id, label: b.label, reason: b.reason, source: b.source, actor: b.actor_id, rolled_back_of: b.rolled_back_of, state: b.state,
        applied: b.applied, rejected: b.rejected, pending: rows.filter(r => r.status === 'pending').length,
        rolled_back: rows.filter(r => r.status === 'rolled_back').length, created_at: b.created_at, corrections: rows });
    }
    return out;
  }
  // One batch of this journal with its rows (null for a batch of another corpus).
  async function batch(batchId) { return (await owns({ batchId })) ? resultOf(String(batchId)) : null; }
  self = { apply, rollback, owns, list, texts, text: readText, copy: readCopy, pending, applied: appliedAfter, receipt, receipts, forUser, corpus, batch };
  return self;
}

// The device routes (session + CSRF): each signed-in person's own journal.
function installDeviceRoutes(app, { api, requireUser, requireCsrf, limiter, json }) {
  const guards = [limiter, json].filter(Boolean);
  // Every signed-in person: the owner's dot corrections as before, anyone else's assistant corrections (each in their own
  // corpus; another person's change is not found).
  const person = async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const auth = await requireUser(req, res, 'account'); if (!auth) return null;
    return { auth, pc: await api().forUser(auth.user.id) };
  };
  const fail = (res, e) => res.status(e && e.status >= 400 && e.status < 500 ? e.status : 500).json({ ok: false, error: e && e.status && e.status < 500 ? e.code : 'CORRECTION_INTERNAL' });
  app.get('/api/personal-corrections/pending', ...guards, async (req, res) => {
    try { const p = await person(req, res); if (!p) return; res.json({ ok: true, pending: await p.pc.pending({ limit: req.query.limit }) }); } catch (e) { fail(res, e); }
  });
  app.get('/api/personal-corrections/applied', ...guards, async (req, res) => {
    try { const p = await person(req, res); if (!p) return; res.json({ ok: true, applied: await p.pc.applied({ after: req.query.after, limit: req.query.limit }) }); } catch (e) { fail(res, e); }
  });
  // Batched receipts: up to 200 in one request (the per-person limit counts requests, not changes).
  const bigJson = require('express').json({ limit: '64kb' });
  app.post('/api/personal-corrections/receipts', ...[limiter, bigJson].filter(Boolean), async (req, res) => {
    try {
      const p = await person(req, res); if (!p) return;
      if (!requireCsrf(req, res, p.auth)) return;
      const items = req.body && Array.isArray(req.body.items) ? req.body.items : null;
      if (!items || !items.length || items.length > 200) return res.status(400).json({ ok: false, error: 'PUBLICATION_INPUT_INVALID' });
      res.json({ ok: true, results: await p.pc.receipts(items, { device: req.body.device }) });
    } catch (e) { fail(res, e); }
  });
  app.post('/api/personal-corrections/:id/receipt', ...guards, async (req, res) => {
    try {
      const p = await person(req, res); if (!p) return;
      if (!requireCsrf(req, res, p.auth)) return;
      res.json(await p.pc.receipt(req.params.id, { result: req.body && req.body.result, device: req.body && req.body.device }));
    } catch (e) { fail(res, e); }
  });
}

module.exports = { tagList, META_FIELDS, layerValue, sameLetters, createPersonalCorrections, installDeviceRoutes, normalize, textOf, glossText, corpusOf, ASSISTANT_FIELDS };
