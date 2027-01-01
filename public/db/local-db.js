import { normalizeChanges, createChangeBatcher } from './change-scope.js?v=727';
import { MATERIAL_SENTENCES_SQL, EXPORT_SENTENCES_SQL } from './material-read.js?v=1009';
export { changesAffect, mergeChanges, normalizeChanges } from './change-scope.js?v=727';
// local-db.js — API shim поверх db-worker.js.
// Интерфейс максимально близок к серверным REST endpoints,
// чтобы минимизировать правки в index.html.
//
// Экспорт:
//   initLocalDB()   — вызвать один раз при старте приложения
//   listTexts()     — GET /api/library/texts
//   getTextById()   — GET /api/library/texts/:id
//   createText()    — POST /api/library/texts
//   updateText()    — PUT /api/library/texts/:id
//   deleteText()    — DELETE /api/library/texts/:id
//   archiveText()   — POST /api/library/texts/:id/archive
//   updateTextMeta() — PATCH /api/library/texts/:id/meta
//   touchOpened()   — POST /api/library/texts/:id/opened
//   getSentences()  — GET /api/library/texts/:id/sentences
//   addSentence()   — POST /api/library/texts/:id/sentences
//   addSentences()  — guarded batch writer for an already-open transaction
//   updateSentence() — PATCH /api/library/texts/:id/sentences/:sid
//   deleteSentence() — DELETE /api/library/texts/:id/sentences/:sid
//   resetSentence()  — POST /api/library/texts/:id/sentences/:sid/reset
//   reorderSentences() — PATCH /api/library/texts/:id/sentences/reorder
//   listNotes()     — GET /api/library/texts/:id/notes
//   upsertNote()    — PUT /api/library/texts/:id/notes/:sid
//   deleteNote()    — DELETE /api/library/texts/:id/notes/:sid
//   searchSentences() — GET /api/sentences/search
//   searchNotes()   — GET /api/notes/search
//   searchTexts()   — GET /api/library/texts?q=
//   resolveSentence() — GET /api/nav/resolve?type=sentence
//   resolveNote()   — GET /api/nav/resolve?type=note
//   getProgress()   — GET /api/progress/:textId
//   setProgress()   — POST /api/progress/:textId
//   recordEvent()   — POST /api/history/event
//   recentActivity() — GET /api/history/recent-activity
//   upsertAudioAsset() — saves audio metadata after TTS
//   linkSentenceAudio() — links audio to sentence
//   getDefaultAudioMap() — gets default audio keys for sentences
//   exportBundle()  — GET /api/library/export/bundle
//   importBundle()  — POST /api/library/import/bundle

import '../js/nakdan-derived-core.js';
import { createDiagnosticJournal } from './diagnostic-journal.js?v=1063';
import '../js/lexical-resolution-core.js';
import '../js/lexical-resolution-repository.js';
import '../js/learning-targets.js?v=804';
import '../js/learning-target-repository.js?v=804';
import '../js/catalog-discovery-core.js?v=975';
import '../js/mediatheque-core.js';
import '../js/mediatheque-local-repository.js';
import '../js/mediatheque-metadata.js';
import { LEXICAL_RESOLUTION_SCHEMA_SQL } from './migrations.js?v=1086';
import { encodeBrowseCursor, decodeBrowseCursor, fingerprintBrowseFilters, normalizeBrowseFilters, ROOM_B6_LIMITS } from '../js/room-b6-core.js?v=1156';

const _nakdanDerived = globalThis.NakdanDerivedCore;

// ── worker bridge ──────────────────────────────────────────────────────────

let _worker = null;
let _initialized = false;
let _initInFlight = null;
let _seq    = 0;
const _pending = new Map();
// Back/forward cache state (see _suspendForPageCache).
let _pageCached = false, _resumeWaiters = [], _reopenAfterCache = null;
let _txOpen = false, _cacheAbortedTransaction = false;
let _diagnosticWorkerId = null;
// One document id per module instance; a replacement worker in the same
// document gets the next generation, so two workers in one page are visible.
let _diagnosticDocumentId = null, _diagnosticGeneration = 0, _diagnosticSurface = 'other';
let _dbJournal = { enabled: () => false, record() {} };
let _diagnosticLifecycle = false;
function _startDbDiagnostics() {
  try {
    _diagnosticWorkerId = crypto.randomUUID();
    _diagnosticDocumentId = _diagnosticDocumentId || crypto.randomUUID();
    _diagnosticGeneration += 1;
    const surface = /library\.html$/.test(location.pathname) ? 'room' : /(?:index\.html|study-studio\.html|\/)$/.test(location.pathname) ? 'studio' : 'other';
    _diagnosticSurface = surface;
    _dbJournal = createDiagnosticJournal({ storage: localStorage, workerId: _diagnosticWorkerId, documentId: _diagnosticDocumentId,
      generation: _diagnosticGeneration, version: '3.11.1063', surface });
    _dbJournal.record({ phase: 'browser-preflight', event: 'page-db-start' });
    if (!_diagnosticLifecycle) {
      _diagnosticLifecycle = true;
      for (const event of ['pagehide', 'pageshow']) window.addEventListener(event, e => _dbJournal.record({ event, persisted: !!e.persisted }), { passive: true });
      window.addEventListener('visibilitychange', () => _dbJournal.record({ event: document.visibilityState === 'hidden' ? 'hidden' : 'visible' }), { passive: true });
    }
  } catch (_) { /* Optional diagnostics cannot prevent initialization. */ }
}

// Each tab owns a worker, not the database. The worker takes the shared Web
// Lock only for an operation/transaction and closes physical handles before
// releasing it. An idle or suspended Studio cannot pin another tab's library.
export class DbUnavailableError extends Error {
  constructor(code, message) {
    super(message || code); this.name = 'DbUnavailableError'; this.code = code;
  }
}
let _workerCrashed = false;
let _lastDbError = null;
let _lifecycleInstalled = false;
let _changesChannel = null;
function _crashRegex(msg) {
  return /memory access out of bounds|RuntimeError|abort\(|table index is out of bounds|null function or function signature mismatch/i.test(String(msg || ''));
}
export function classifyWorkerError(msg) { return _crashRegex(msg) ? 'DB_WORKER_CRASHED' : null; }
export function getOwnershipState() { return _initialized ? 'shared' : 'unknown'; }
export function isFollower() { return false; }
export function isProxy() { return false; }
export function getDbError() { return _lastDbError; }
let _lastDbDiagnostics = null;
export function getLastDbDiagnostics() { return _lastDbDiagnostics; }
export async function acquireDbOwnership() { /* Physical ownership lives in db-worker. */ }
function _wrapWorkerError(rawMsg, code) {
  const msg = String(rawMsg || 'Worker error');
  if (_crashRegex(msg)) { _workerCrashed = true; code = 'DB_WORKER_CRASHED'; }
  // O-038: only a typed DB_* failure means the database is unavailable and is
  // remembered for ensureLocalDB(). A statement's own SQLite error (numeric
  // code, e.g. "no such table") belongs to its caller and must not block the
  // next save or open.
  if (typeof code !== 'string' || !code.startsWith('DB_')) {
    const error = new Error(msg);
    if (code != null) error.code = code;
    return error;
  }
  const error = new DbUnavailableError(code, msg);
  _lastDbError = error;
  return error;
}
function _installDbLifecycle() {
  if (_lifecycleInstalled || typeof window === 'undefined') return;
  _lifecycleInstalled = true;
  // Do not terminate/reload on visibilitychange: a Studio may be processing
  // media. Idle workers hold no database handles. BFCache resumes in place.
  window.addEventListener('pageshow', () => {
    window.dispatchEvent(new CustomEvent('localdb:refresh'));
  });
  // Normal unload: release physical resources cooperatively. A document that
  // enters the back/forward cache is handled by _suspendForPageCache instead.
  window.addEventListener('pagehide', event => {
    if (event.persisted || !_worker || !_initialized) return;
    _call('close').catch(() => {});
  }, { passive: true });
  if (typeof BroadcastChannel === 'function') {
    _changesChannel = new BroadcastChannel('localdb-commits-v2');
    const changes = createChangeBatcher(detail => window.dispatchEvent(new CustomEvent('localdb:changed', { detail })));
    _changesChannel.onmessage = event => changes.add(event.data?.scope);
    window.addEventListener('pageshow', () => changes.flush());
  }
}
// Owner iPhone report 3.11.544: WebKit kept a cached document's dedicated
// worker suspended while it held the library lock (OPFS owner lock, or
// /app.db-outer plus an IndexedDB connection), so every later document in the
// tab waited indefinitely. A queued close cannot run before that freeze.
// Terminate the worker instead: the browser releases its locks and handles,
// and SQLite/IndexedDB roll back an unfinished transaction.
function _suspendForPageCache() {
  _pageCached = true;
  if (!_worker) return;
  _cacheAbortedTransaction = _txOpen || [..._pending.values()].some(h => /^\s*(BEGIN|SAVEPOINT)\b/i.test(h.sql || ''));
  _txOpen = false;
  const stopped = new DbUnavailableError('DB_PAGE_SUSPENDED', 'Local database work stopped because the page entered the back/forward cache.');
  const inits = [];
  for (const h of _pending.values()) {
    clearTimeout(h.diagnosticTimer);
    // Open and migrations are idempotent, so an interrupted init is replayed.
    // SQL is never replayed: it may belong to the rolled-back transaction.
    if (h.type === 'init') inits.push(h); else h.reject(stopped);
  }
  _pending.clear();
  _reopenAfterCache = { initialized: _initialized, inits };
  _dbJournal.record({ event: 'worker-terminated', pendingCount: inits.length });
  try { _worker.terminate(); } catch (_) {}
  _worker = null;
  _initialized = false;
}
function _resumeFromPageCache() {
  if (!_pageCached) return;
  _pageCached = false;
  const reopen = _reopenAfterCache;
  _reopenAfterCache = null;
  if (reopen?.inits.length) {
    _startDbDiagnostics();
    _spawnWorker();
    for (const h of reopen.inits) {
      const id = ++_seq;
      _pending.set(id, h);
      _worker.postMessage({ ...h.message, ..._initDiagnosticOptions(), id });
    }
  } else if (reopen?.initialized) {
    initLocalDB().catch(() => {});
  }
  const waiters = _resumeWaiters;
  _resumeWaiters = [];
  for (const resume of waiters) resume();
}
// ── end page cache lifecycle
if (typeof window !== 'undefined') {
  // Capture listeners run before application pagehide/pageshow handlers, so
  // their DB calls are deferred instead of reaching a worker being frozen.
  window.addEventListener('pagehide', event => { if (event.persisted) _suspendForPageCache(); }, { capture: true });
  window.addEventListener('pageshow', event => { if (event.persisted) _resumeFromPageCache(); }, { capture: true });
}
export async function releaseDbOwnership() { await closeLocalDB(); }
export async function closeLocalDB() {
  if (!_worker) return;
  await _call('close');
  // Keep the worker and initialized API usable on BFCache / same-page retry.
  // 'close' is acknowledged only after physical resources have been released.
}
export async function recoverLocalDB() {
  // A historical timeout says nothing about subsequently queued operations.
  // Never terminate a live worker on that evidence: close it cooperatively.
  if (_workerCrashed) {
    const resetError = new DbUnavailableError('DB_RECOVERED_WORKER_REPLACED');
    for (const h of _pending.values()) { clearTimeout(h.diagnosticTimer); h.reject(resetError); }
    _pending.clear();
    try { _worker?.terminate(); } catch (_) {}
    _worker = null; _initialized = false; _workerCrashed = false; _vfs = null; _vfsKind = null;
  }
  _lastDbError = null;
  _cacheAbortedTransaction = false;
  if (_initInFlight) await _initInFlight.catch(() => {});
  if (_worker) await closeLocalDB();
  _initialized = false;
  await initLocalDB();
  await _call('query', 'SELECT 1 AS ready');
}
function _call(type, sql, params, opts) {
  // A cached document must not reach a worker that is about to be frozen:
  // calls from pagehide/visibility handlers resume on pageshow.
  if (_pageCached) return new Promise(resolve => _resumeWaiters.push(resolve)).then(() => _call(type, sql, params, opts));
  // The reopen after pageshow is an init: it must not clear the abort mark.
  if (type === 'close') _cacheAbortedTransaction = false;
  else if (type !== 'init' && _cacheAbortedTransaction) return _rejectAbortedTransaction(type, sql);
  if (['query', 'run', 'exec', 'readMaterial'].includes(type) && !_initialized) {
    // Startup callers share init, not a growing worker queue behind it. A
    // failed initialization remains failed until an explicit init/recovery.
    if (_initInFlight) return _initInFlight.then(() => _call(type, sql, params, opts));
    return Promise.reject(_lastDbError || new DbUnavailableError('DB_INIT_FAILED', 'Local database is not initialized.'));
  }
  return new Promise((resolve, reject) => {
    if (_workerCrashed) { reject(_lastDbError); return; }
    if (!_worker) { reject(new DbUnavailableError('DB_INIT_FAILED', 'Local database is not initialized.')); return; }
    const id = ++_seq;
    const message = { id, type, sql, params, ...(opts || {}) };
    const h = { resolve, reject, startedAt: Date.now(), type, sql, message };
    _pending.set(id, h);
    if (_dbJournal.enabled()) {
      _dbJournal.record({ event: 'rpc-queued', operation: type, requestId: id, pendingCount: _pending.size });
      h.diagnosticTimer = setTimeout(() => {
        if (_pending.get(id) === h) _dbJournal.record({ event: 'rpc-still-pending', operation: type, requestId: id, oldestPendingMs: Date.now() - h.startedAt, pendingCount: _pending.size });
      }, 8000);
    }
    try { _worker.postMessage(message); }
    catch (e) { clearTimeout(h.diagnosticTimer); _pending.delete(id); reject(e); }
  });
}
// After the page cache rolled back a transaction, its remaining statements
// must not run as autocommit writes. Its own ROLLBACK completes the abort.
function _rejectAbortedTransaction(type, sql) {
  const statement = String(sql || '');
  if (/^\s*ROLLBACK(\s+TRANSACTION)?\s*;?\s*$/i.test(statement)) {
    _cacheAbortedTransaction = false;
    return Promise.resolve(type === 'query' ? [] : type === 'run' ? 0 : {});
  }
  if (/^\s*(COMMIT|END)\b/i.test(statement)) _cacheAbortedTransaction = false;
  return Promise.reject(new DbUnavailableError('DB_TRANSACTION_ABORTED', 'The transaction was rolled back when the page entered the back/forward cache.'));
}

// Sticky VFS preference: once a VFS has successfully opened the DB, remember
// it. On reload, that VFS is tried FIRST so existing data isn't orphaned
// when the browser later gains capability for a faster VFS (e.g. iOS user
// upgrades from 16 → 17 — their IDB data stays where it is unless they
// explicitly migrate).
const _VFS_PREF_KEY = 'opfsVfsPreference_v1';
// R11 honesty guard: true once a boot lands on a DIFFERENT VFS than the sticky preference
// (see initLocalDB) — never auto-clears, so a late-checking caller can't miss it.
let _vfsBackendChanged = false;
export function vfsBackendChanged() { return _vfsBackendChanged; }

// Shorthand helpers used throughout this module
const q = (sql, p) => _call('query', sql, p);
const r = (sql, p) => _call('run',   sql, p);
const x = (sql)    => _call('exec',  sql);

let _mediathequeRepository = null;
function _mediaLibraryRepo() {
  if (!_mediathequeRepository) _mediathequeRepository = globalThis.MediathequeLocalRepository.createRepository({ query: q });
  return _mediathequeRepository;
}
export function getMediathequeStructure() { return _mediaLibraryRepo().load(); }
export function saveMediathequeStructure(structure, revision) { return _mediaLibraryRepo().save(structure, revision); }
export function undoMediathequeStructure(revision) { return _mediaLibraryRepo().undo(revision); }

// Bounded metadata pages, without source text, notes, ASR segments or morphology.
// Includes locally read public editions for exact personal progress lookup; protected/canon
// materials are excluded rather than silently exposed as personal materials.
export async function listMediathequeMaterials({ after = '', limit = 500 } = {}) {
  const safeSource = `CASE WHEN json_valid(t.source_meta_json) THEN t.source_meta_json ELSE '{}' END`;
  const rows = await q(`SELECT t.id,t.text_key,SUBSTR(t.title,1,512) title,
    SUBSTR(COALESCE(t.topic,''),1,256) topic,SUBSTR(COALESCE(t.source,''),1,256) source,
    CASE WHEN LENGTH(t.tags_json)<=4096 THEN t.tags_json ELSE '[]' END tags_json,
    t.created_at,t.updated_at,t.last_opened_at,tp.last_row_idx,tp.finished_at,
    SUBSTR(json_extract(${safeSource},'$.public_corpus.slug'),1,80) public_slug,
    SUBSTR(json_extract(${safeSource},'$.public_corpus.public_work_id'),1,160) public_work_id,
    SUBSTR(json_extract(${safeSource},'$.public_corpus.snapshot_sha256'),1,64) public_snapshot,
    ${globalThis.MediathequeMetadata.projectionSql('t.source_meta_json', 't.table_model_meta_json')} media_projection,
    EXISTS(SELECT 1 FROM sentences s WHERE s.text_id=t.id AND LENGTH(TRIM(COALESCE(s.ru,'')))>0) has_translation
    FROM texts t LEFT JOIN text_progress tp ON tp.text_id=t.id
    WHERE t.is_archived=0 AND t.id>? AND json_type(${safeSource},'$.corpus') IS NULL
      AND json_type(${safeSource},'$.group_corpus') IS NULL
      AND json_type(${safeSource},'$.study_book') IS NULL
    ORDER BY t.id LIMIT ?`, [String(after), Math.max(1, Math.min(1000, Math.trunc(Number(limit) || 500)))]);
  return rows.map(({ media_projection, ...row }) => ({ ...row, media: globalThis.MediathequeMetadata.normalize(media_projection) }));
}

let _lexicalResolutionRepo = null;
function _lexResRepo() {
  if (!_lexicalResolutionRepo) {
    _lexicalResolutionRepo = globalThis.LexicalResolutionRepository.createRepository(
      { dbQuery: q, dbRun: r, execRaw: x, ensureSchema: () => x(LEXICAL_RESOLUTION_SCHEMA_SQL) }, globalThis.LexicalResolutionCore);
  }
  return _lexicalResolutionRepo;
}
// Д10: a decision for a place re-keys that word — the ReaderMorph places of its sentence are re-read
function _placesChanged(events) {
  try { const RM = typeof window !== "undefined" ? window.ReaderMorph : null; if (RM && RM.invalidatePlaces) RM.invalidatePlaces((events || []).map((e) => e && e.sentence_id).filter(Boolean)); } catch (_) {}
}
export async function appendLexicalResolutionEvent(event) { const r = await _lexResRepo().append(event); _placesChanged([event]); return r; }
export async function appendLexicalResolutionBatch(events) { const r = await _lexResRepo().appendBatch(events); _placesChanged(events); return r; }
export async function listLexicalResolutionEventsForText(textId) { return _lexResRepo().listForText(textId); }
export async function listLexicalResolutionEventsForTexts(textIds) { return _lexResRepo().listForTexts(textIds); }
export async function listLexicalResolutionEventsForOccurrence(occurrenceId) { return _lexResRepo().listForOccurrence(occurrenceId); }

// Raw exec for app-level operations that don't fit a CRUD shape (e.g.
// wipe-all that DELETEs from multiple non-FK-cascading tables).
// Only intended for internal/admin use — regular app code should stay on
// the typed helpers above.
export async function execRaw(sql) {
  return _call('exec', sql);
}

// Direction 9 Phase 9.1.A: parameterized query/run escape hatches —
// exported for browser-side test pages and admin diagnostics. Mirror of
// the internal q()/r() helpers. Regular application code should stay on
// the typed helpers (createText, listTexts, etc.); these are for
// schema introspection (PRAGMA, sqlite_master) and ad-hoc diagnostic
// queries.
export async function dbQuery(sql, params) {
  return q(sql, params);
}
// No initialization, replacement worker, transaction command or migration on export.
export async function dbAtlasProgressSnapshot() {
  if (!_initialized || !_worker || _workerCrashed) throw Object.assign(new Error('ATLAS_PROGRESS_DB_NOT_OPEN'), {code:'ATLAS_PROGRESS_DB_NOT_OPEN'});
  return _call('atlasProgressSnapshot');
}
export async function dbRun(sql, params) {
  return r(sql, params);
}
// The verified media path gets one fenced worker operation, never loose
// BEGIN/INSERT/COMMIT calls that might interleave with ordinary study writes.
async function freshMediaWorkerCall(type, {id,session,receipt,isCurrent,signal}) {
  const cancelled = () => Object.assign(new Error('Fresh media request cancelled'),{code:'FRESH_MEDIA_CANCELLED'});
  if (!_initialized || !_worker || _workerCrashed)
    throw Object.assign(new Error('Fresh media database not initialized'),{code:'FRESH_MEDIA_DB_NOT_OPEN'});
  if (!isCurrent?.() || signal?.aborted) throw cancelled();
  const worker = _worker, token = crypto.randomUUID();
  const cancel = () => { try { worker.postMessage({type:'cancelFreshMedia',token}); } catch (_) {} };
  signal?.addEventListener('abort', cancel, {once:true});
  try {
    const result = await _call(type,undefined,undefined,{releaseId:id,session,receipt,token});
    if (!isCurrent() || signal?.aborted) throw cancelled();
    return result.freshSnapshot;
  } finally { signal?.removeEventListener('abort', cancel); }
}
export async function findPublicStructuralBase(slug, workId) {
  const scope='public:'+slug+':'+workId+':';
  const found=await q(`SELECT json_extract(source_meta_json,'$.public_corpus.snapshot_sha256') sha FROM texts
    WHERE is_archived=0 AND substr(text_key,1,length(?))=? AND length(text_key)=length(?)+12
      AND json_valid(source_meta_json) AND json_extract(source_meta_json,'$.public_corpus.slug')=?
      AND json_extract(source_meta_json,'$.public_corpus.public_work_id')=? LIMIT 2`,[scope,scope,scope,slug,workId]);
  return found.length===1?found[0].sha:null;
}
export async function listPublicStructuralArchive(slug, workId) {
  const scope='public:'+slug+':'+workId+':';
  return q(`SELECT t.id,t.title,t.created_at,COUNT(s.sentence_id) AS row_count
    FROM lp_public_structural_rows s JOIN texts t ON t.id=s.archive_id
    WHERE s.scope=? AND t.is_archived=1 AND substr(t.text_key,1,19)='public-row-archive:'
    GROUP BY t.id,t.title,t.created_at ORDER BY t.created_at DESC,t.id`,[scope]);
}
export async function readPublicStructuralArchive(id, slug, workId) {
  const scope='public:'+slug+':'+workId+':';
  const valid=await q(`SELECT t.id FROM texts t JOIN lp_public_structural_rows a ON a.archive_id=t.id
    WHERE t.id=? AND t.is_archived=1 AND a.scope=? LIMIT 1`,[id,scope]);
  if(!valid.length)return null;
  const [rows,bookmarks,notes]=await Promise.all([
    q('SELECT id,he_plain,ru FROM sentences WHERE text_id=? ORDER BY order_index',[id]),
    q('SELECT sentence_id,note FROM bookmarks WHERE text_id=? ORDER BY order_index',[id]),
    q(`SELECT DISTINCT n.id,n.title,n.body_json,COALESCE(o.sentence_id,n.target_id) sentence_id
      FROM notes_v2 n LEFT JOIN note_occurrences o ON o.note_id=n.id AND o.text_id=?
      WHERE (n.text_id=? AND n.target_kind='sentence') OR o.sentence_id IS NOT NULL`,[id,id])
  ]);
  return {rows,bookmarks,notes};
}
export async function publicStructuralGlossPredecessors(textId) {
  const rows=await q(`SELECT a.prior_json FROM lp_public_structural_rows a JOIN sentences s ON s.id=a.sentence_id
    WHERE a.archive_id IS NULL AND a.prior_json IS NOT NULL AND s.text_id=?`,[textId]);
  return rows.map(r=>JSON.parse(r.prior_json));
}
export async function applyPublicStructuralRevision(request) {
  if (!_initialized || !_worker || _workerCrashed) throw new DbUnavailableError('DB_INIT_FAILED');
  return (await _call('applyPublicStructuralRevision',undefined,undefined,{request})).structural;
}
export async function applyAssistantVideoEdit(request) {
  if (!_initialized || !_worker || _workerCrashed) throw new DbUnavailableError('DB_INIT_FAILED');
  return (await _call('applyAssistantVideoEdit',undefined,undefined,{request})).videoEdit;
}
export const installFreshMediaSnapshot = params => freshMediaWorkerCall('installFreshMedia',params);
export const readInstalledFreshMediaSnapshot = params => freshMediaWorkerCall('readFreshMedia',params);

// D3: PRAGMA integrity_check — runs SQLite's built-in self-check across
// the whole DB file. Returns "ok" string list when healthy, or a list of
// human-readable issue descriptions when corrupt. Cheap on small DBs (a
// few hundred MB OPFS), but we avoid running it on every page load — the
// init wrapper in index.html schedules it once per session via
// requestIdleCallback so first-paint isn't delayed.
//
// Returns: { ok: boolean, issues: string[], rawRows: any[] }.
// With `table` (O-024) the check covers one table and its indexes: the Studio's weekly pass
// rotates through tables so the single DB worker is held ~2 s at most instead of 7–35 s. The
// name must match sqlite_master before it reaches the PRAGMA.
export async function listIntegrityTables() {
  const rows = await q(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`, []);
  return (rows || []).map((row) => String(row.name));
}

export async function integrityCheck(table) {
  try {
    let sql = 'PRAGMA integrity_check';
    if (table != null) {
      const known = await q(`SELECT name FROM sqlite_master WHERE type='table' AND name = ?`, [String(table)]);
      if (!known || !known.length) return { ok: true, skipped: true, issues: [], rawRows: [] };
      sql = 'PRAGMA integrity_check("' + String(known[0].name).replace(/"/g, '""') + '")';
    }
    const rows = await q(sql);
    // wa-sqlite returns rows as objects keyed by column name. The
    // PRAGMA's first column is named 'integrity_check'.
    const list = (rows || []).map((row) => {
      if (!row || typeof row !== 'object') return String(row);
      const k = Object.keys(row)[0];
      return k ? String(row[k]) : JSON.stringify(row);
    });
    const ok = list.length === 1 && list[0].toLowerCase() === 'ok';
    return { ok, issues: ok ? [] : list, rawRows: rows };
  } catch (e) {
    // R11 честность: THROW самого запроса (типичный iOS-кейс — wa-sqlite WASM «Out of bounds
    // memory access», транзиентная смерть рантайма, лечится перезагрузкой) — НЕ доказательство
    // коррупции. Коррупцию подтверждает только УСПЕШНЫЙ PRAGMA со списком issues.
    return { ok: false, transient: true, issues: ['integrity_check failed: ' + (e && e.message ? e.message : String(e))], rawRows: [] };
  }
}

// Tracks which VFS the worker actually picked. Reported back in the init
// response so callers can show provenance ('storage: OPFS sync' vs
// 'storage: IndexedDB'). NOT used for control-flow.
let _vfs = null;
let _vfsKind = null;
export function getVfsInfo() {
  return { name: _vfs, kind: _vfsKind };
}

// Pre-init feature gate. Cheap shape-check only — actual VFS capability
// detection happens inside the worker's fallback chain
// (AccessHandlePoolVFS → IDBBatchAtomicVFS). The probe used to be on the
// main thread which produced false negatives because
// FileSystemSyncAccessHandle is only exposed in workers per spec.
async function _preflightSupport() {
  if (typeof Worker !== 'function') {
    throw new Error('Local DB requires Web Workers (this browser does not support them).');
  }
  // IndexedDB is the universal fallback floor — if absent, no VFS works.
  if (typeof indexedDB === 'undefined') {
    throw new Error('Local DB requires IndexedDB (this browser does not support it).');
  }
}

export async function initLocalDB() {
  if (_initialized) return;
  // Boot surfaces and explicit callers may arrive together. A second worker
  // init closes/reopens its live connection, invalidating the first caller's
  // WASM handles. Share the entire ownership/open/migration operation.
  if (!_initInFlight) {
    _initInFlight = _initializeLocalDB().finally(() => { _initInFlight = null; });
  }
  return _initInFlight;
}

async function _initializeLocalDB() {
  if (_initialized) return; // idempotent on success
  if (!_worker && typeof _startDbDiagnostics === 'function') _startDbDiagnostics();
  await _preflightSupport();
  if (!_worker) _spawnWorker();
  let preferVfs = null;
  try {
    if (typeof localStorage !== 'undefined') preferVfs = localStorage.getItem(_VFS_PREF_KEY);
  } catch (_) {}
  try {
    await _call('init', null, null, { preferVfs, ..._initDiagnosticOptions() });
  } catch (e) {
    _lastDbError = e instanceof DbUnavailableError ? e : new DbUnavailableError('DB_INIT_FAILED', e && e.message ? e.message : String(e));
    throw _lastDbError;
  }
  _initialized = true;
  _installDbLifecycle();
  _rememberVfs();
}

function _spawnWorker() {
  if (typeof _dbJournal !== 'undefined') _dbJournal.record({ phase: 'worker-module-loading', event: 'worker-created' });
  _worker = new Worker('/db/db-worker-runtime.js?v=1086', { type: 'module' });
  _worker.onmessage = ({ data }) => {
    if (data.kind === 'diagnostic-phase') { _dbJournal.record(data.snapshot); return; }
    if (data.kind === 'committed') {
      try { _changesChannel?.postMessage({ changed: true, scope: normalizeChanges(data.scope) }); } catch (_) {}
      return;
    }
    const h = _pending.get(data.id);
    if (!h) return;
    _pending.delete(data.id);
    _txOpen = data.inTransaction === true;
    clearTimeout(h.diagnosticTimer);
    _dbJournal.record({ event: data.ok ? 'rpc-completed' : 'rpc-error', requestId: data.id, code: data.code,
      phase: data.phase, operation: h.type, pendingCount: _pending.size,
      sqliteCloseResult: data.sqliteCloseResult, browserCloseError: data.browserCloseError });
    if (data.ok) {
      if (data.vfs) _vfs = data.vfs;
      if (data.vfsKind) _vfsKind = data.vfsKind;
      _lastDbError = null;
      h.resolve(data.rows ?? data.changes ?? data);
    } else {
      const error = _wrapWorkerError(data.error, data.code);
      if (data.diagnostics) {
        error.diagnostics = data.diagnostics;
        _lastDbDiagnostics = { at: new Date().toISOString(), code: data.code, ...data.diagnostics };
      }
      h.reject(error);
    }
  };
  _worker.onerror = (e) => {
    _dbJournal.record({ event: 'worker-error', code: 'DB_WORKER_CRASHED', pendingCount: _pending.size });
    _workerCrashed = true;
    const err = _wrapWorkerError(e?.message || 'Worker crashed', 'DB_WORKER_CRASHED');
    for (const h of _pending.values()) h.reject(err);
    _pending.clear();
  };
}

function _initDiagnosticOptions() {
  return { diagnosticWorkerId: typeof _diagnosticWorkerId === 'string' ? _diagnosticWorkerId : null,
    diagnosticDocumentId: typeof _diagnosticDocumentId === 'string' ? _diagnosticDocumentId : null,
    diagnosticGeneration: typeof _diagnosticGeneration === 'number' ? _diagnosticGeneration : 0,
    diagnosticSurface: typeof _diagnosticSurface === 'string' ? _diagnosticSurface : 'other',
    diagnosticEnabled: typeof _dbJournal !== 'undefined' && _dbJournal.enabled() };
}

function _rememberVfs() {
  // Remember the VFS that actually worked, so a later browser upgrade
  // doesn't silently switch storage backends and orphan the user's data.
  try {
    if (typeof localStorage !== 'undefined' && _vfs) {
      const prevVfs = localStorage.getItem(_VFS_PREF_KEY);
      // R11 honesty guard (owner iPhone repro 2026-07-05): a device that lands on a DIFFERENT VFS
      // than last time is opening a PHYSICALLY SEPARATE store (OPFS AccessHandlePool vs IndexedDB
      // are unrelated backends) — the user's real data lives in the OTHER one and this session
      // will look emptied even though nothing was deleted. Callers surface this so the UI never
      // silently renders "0 texts" as if it were a genuinely empty profile.
      if (prevVfs && prevVfs !== _vfs) {
        _vfsBackendChanged = true;
        // Deliberately do NOT overwrite the stored preference here — keep steering future boots
        // back toward the ORIGINAL (data-holding) VFS instead of reinforcing the wrong one.
        try { if (typeof window !== 'undefined' && typeof window.v3OpfsTelemetryPush === 'function') window.v3OpfsTelemetryPush({ kind: 'vfs.backend_changed', from: prevVfs, to: _vfs }); } catch (_) {}
      } else {
        localStorage.setItem(_VFS_PREF_KEY, _vfs);
      }
    }
  } catch (_) {}
}

export function isReady() {
  return _initialized;
}
// Resolves once a pending (re)initialization has settled, including the
// reopen after a back/forward-cache pageshow. Callers still check errors.
export function whenAvailable() {
  if (_pageCached) return new Promise(resolve => _resumeWaiters.push(resolve)).then(whenAvailable);
  return _initInFlight ? _initInFlight.then(() => {}, () => {}) : Promise.resolve();
}

// ── texts ──────────────────────────────────────────────────────────────────

export async function listTexts({ query = '', limit = 500, archived = false } = {}) {
  const arch = archived ? 1 : 0;
  // LEFT JOIN text_progress so each text carries its last_row_idx (used by the
  // Library card "Прогресс: строка №"). text_progress.text_id is unique
  // (ON CONFLICT(text_id) upsert), so the join can't duplicate rows.
  if (query && query.trim()) {
    const like = `%${query.trim()}%`;
    return q(
      `SELECT texts.*, tp.last_row_idx AS last_row_idx
       FROM texts LEFT JOIN text_progress tp ON tp.text_id = texts.id
       WHERE texts.is_archived = ? AND (texts.title LIKE ? OR texts.source_text LIKE ? OR texts.source LIKE ? OR texts.topic LIKE ?)
       ORDER BY texts.is_pinned DESC, texts.pin_order ASC, texts.last_opened_at DESC NULLS LAST, texts.updated_at DESC LIMIT ?`,
      [arch, like, like, like, like, limit]
    );
  }
  return q(
    `SELECT texts.*, tp.last_row_idx AS last_row_idx
     FROM texts LEFT JOIN text_progress tp ON tp.text_id = texts.id
     WHERE texts.is_archived = ?
     ORDER BY texts.is_pinned DESC, texts.pin_order ASC, texts.last_opened_at DESC NULLS LAST, texts.updated_at DESC LIMIT ?`,
    [arch, limit]
  );
}

export async function getTextById(id) {
  const rows = await q('SELECT * FROM texts WHERE id = ?', [id]);
  return rows[0] ?? null;
}

// BRR-P0-002b — reader open path: `source_text` is the full raw work (tens of KB
// per text) and is NOT needed to render the table (rows come from `sentences`).
// Measured: SELECT * (with the blob) ~270-300ms vs the same row without it ~2-6ms.
// This lite fetch drops only `source_text`; callers that need it (Studio composer,
// offline cache, export) hydrate it lazily via getTextSourceText(). Column list is
// read from PRAGMA so it stays correct as later migrations add columns (source,
// topic, is_pinned, …) — a hardcoded list would silently drop new fields.
let _textColsLiteCache = null;
async function _textColsLite() {
  if (_textColsLiteCache) return _textColsLiteCache;
  const info = await q('PRAGMA table_info(texts)');
  const cols = (info || []).map((c) => c && c.name).filter((n) => n && n !== 'source_text');
  // Defensive: if PRAGMA returned nothing (shouldn't happen), fall back to SELECT *.
  _textColsLiteCache = cols.length ? cols.map((c) => '"' + c + '"').join(', ') : '*';
  return _textColsLiteCache;
}
export async function getTextByIdLite(id) {
  const cols = await _textColsLite();
  const rows = await q('SELECT ' + cols + ' FROM texts WHERE id = ?', [id]);
  return rows[0] ?? null;
}
// LIST-уровень (ещё легче): минус source_text И table_model_meta_json. Найдено на iPhone
// владельца (2026-07-05): listTexts({limit:2000}) с texts.* материализует полные исходники +
// таблицы-модели ВСЕХ текстов (включая корпусные романы Зала) → десятки МБ через async-VFS
// (tts-opfs-idb, CriOS/WKWebView) → детерминированный WASM OOM «Out of bounds memory access».
// Списку эти blob-ы не нужны: карточки рендерятся из лёгких полей, ОТКРЫТИЕ текста идёт
// отдельным getTextByIdLite+getSentences. Потребители полного listTexts (exportBundle,
// wordcount) НЕ тронуты.
let _textColsListCache = null;
async function _textColsList() {
  if (_textColsListCache) return _textColsListCache;
  const info = await q('PRAGMA table_info(texts)');
  const heavy = { source_text: 1, table_model_meta_json: 1 };
  const cols = (info || []).map((c) => c && c.name).filter((n) => n && !heavy[n]);
  _textColsListCache = cols.length ? cols.map((c) => 'texts."' + c + '"').join(', ') : 'texts.*';
  return _textColsListCache;
}
// The list never needs a media text's ASR segments/timing (~570 KB each, 25 MB of the owner's
// 519-row list, perf 2026-09-27); opening a text reads the full row via getTextById.
const _LIST_SOURCE_META_SQL = `CASE WHEN json_valid(texts."source_meta_json")
  THEN json_remove(texts."source_meta_json", '$.source.audio.segments', '$.source.audio.timing', '$.source.audio.timingMap', '$.word_timing')
  ELSE texts."source_meta_json" END AS source_meta_json`;
export async function listTextsLight({ limit = 500, archived = false } = {}) {
  const arch = archived ? 1 : 0;
  const cols = (await _textColsList()).replace('texts."source_meta_json"', _LIST_SOURCE_META_SQL);
  return q(
    `SELECT ${cols}, tp.last_row_idx AS last_row_idx,
            (SELECT GROUP_CONCAT(DISTINCT NULLIF(LOWER(TRIM(s.translation_provider)), ''))
               FROM sentences s
              WHERE s.text_id = texts.id) AS translation_providers
     FROM texts LEFT JOIN text_progress tp ON tp.text_id = texts.id
     WHERE texts.is_archived = ?
     ORDER BY texts.is_pinned DESC, texts.pin_order ASC, texts.last_opened_at DESC NULLS LAST, texts.updated_at DESC LIMIT ?`,
    [arch, limit]
  );
}

// Studio keeps a searchable index of short catalog records. Page by the immutable
// primary key so an old material is reachable regardless of its last visit.
export async function listStudioCatalogPage({ after = '', archived = false } = {}) {
  const meta = "CASE WHEN json_valid(t.source_meta_json) THEN t.source_meta_json ELSE '{}' END";
  const fields = ['corpus', 'group_corpus', 'public_corpus', 'study_book', 'provider', 'actual_provider',
    'translator_provider', 'assistant.name', 'bibliography', 'intake.batch', 'collections', 'catalog_path'];
  const jsonField = key => `json_extract(${meta}, '$.${key}')`;
  return q(`SELECT t.id,t.text_key,t.title,t.topic,t.source,t.level,t.tags_json,t.manual_smart_tag,
    (SELECT COUNT(*) FROM sentences s WHERE s.text_id=t.id) AS catalog_rows,
    t.is_archived,t.created_at,t.updated_at,t.last_opened_at,tp.last_row_idx,tp.finished_at,
    json_object(${fields.filter(k => !k.includes('.')).map(k => `'${k}',${jsonField(k)}`).join(',')},
      'assistant',json_object('name',${jsonField('assistant.name')}),
      'batch',${jsonField('intake.batch')}) AS source_meta_json,
    (SELECT GROUP_CONCAT(DISTINCT NULLIF(LOWER(TRIM(s.translation_provider)), ''))
      FROM sentences s WHERE s.text_id=t.id) AS translation_providers
    FROM texts t LEFT JOIN text_progress tp ON tp.text_id=t.id
    WHERE t.id>? AND (t.is_archived=0 OR ?=1) ORDER BY t.id LIMIT 400`,
    [after, archived ? 1 : 0]);
}

// B6.1 — dedicated personal-card browse contract. This is intentionally separate
// from listTexts/listTextsLight: those legacy helpers have broad export/Studio
// consumers, while the Room needs a bounded allowlist, an exact matched total and
// deterministic keyset pagination at 5k+ rows.
const _PERSONAL_TEXT_PREDICATE = `t.is_archived = 0
  AND (NOT json_valid(t.source_meta_json)
       OR (json_type(t.source_meta_json, '$.corpus') IS NULL
           AND json_type(t.source_meta_json, '$.group_corpus') IS NULL
           AND json_type(t.source_meta_json, '$.study_book') IS NULL
           AND json_type(t.source_meta_json, '$.public_corpus') IS NULL))`;

// Personal collection membership is independent of the bibliographic issue.
// A single SQLite statement is atomic and rechecks current metadata. Conflicting
// source assertions stay intact, including malformed legacy passports.
export async function collectStudioMaterials(ids, { collection, publication, issue }) {
  const name = String(collection || '').trim();
  publication = String(publication || '').trim();
  issue = String(issue || '').trim();
  if (!name || name.length > 120 || publication.length > 160 || issue.length > 48 ||
      !!publication !== !!issue || !Array.isArray(ids)) throw new Error('Invalid collection');
  const meta = "COALESCE(NULLIF(t.source_meta_json,''),'{}')";
  const list = `COALESCE(json_extract(${meta},'$.collections'),'[]')`;
  const member = `EXISTS(SELECT 1 FROM json_each(${list}) WHERE value=?1)`;
  const next = `json_set(${meta},'$.collections',json(CASE WHEN ${member} THEN ${list}
    ELSE json_insert(${list},'$[#]',?1) END))`;
  return r(`UPDATE texts AS t SET updated_at=?4,source_meta_json=CASE WHEN ?2=''
    THEN ${next} ELSE json_set(${next},'$.bibliography.publication',?2,'$.bibliography.issue',?3) END
    WHERE id IN (SELECT value FROM json_each(?5)) AND ${_PERSONAL_TEXT_PREDICATE}
    AND CASE WHEN json_valid(${meta}) THEN json_type(${meta})='object'
      AND COALESCE(json_type(${meta},'$.collections'),'array')='array'
      AND (?2='' OR (COALESCE(json_type(${meta},'$.bibliography'),'object')='object'
        AND COALESCE(json_extract(${meta},'$.bibliography.publication'),?2)=?2
        AND CAST(COALESCE(json_extract(${meta},'$.bibliography.issue'),?3) AS TEXT)=?3))
      ELSE 0 END`, [name, publication, issue, new Date().toISOString(), JSON.stringify(ids)]);
}

// Apply an owner-approved cloud plan in place; touch neither row IDs nor the content clock.
const _CATALOG_META_FIELDS = new Set(['publication','issue','year','pages','position','catalog_path','collections']);
const _sameCatalogField = (a,b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export async function applyPersonalCatalogPlan(entries, seq) {
  if (!Array.isArray(entries) || entries.length > 50 || !Number.isSafeInteger(seq) || seq<1) return { status:'invalid' };
  if (!entries.length) return { status:'noop',count:0 };
  const keys = entries.map(e=>e?.text_key);
  if (new Set(keys).size!==keys.length || keys.some(k=>typeof k!=='string' || !k || k.length>200)) return { status:'invalid' };
  const texts = await q(`SELECT t.id,t.text_key,t.topic,t.is_archived,t.source_meta_json FROM texts t
    WHERE text_key IN (SELECT value FROM json_each(?))`,[JSON.stringify(keys)]);
  if (texts.length!==entries.length || new Set(texts.map(t=>t.text_key)).size!==texts.length) return { status:'missing' };
  const byKey = new Map(texts.map(t=>[t.text_key,t]));
  const updates = [];
  for (const entry of entries) {
    const row=byKey.get(entry.text_key);
    let meta;
    try { meta=JSON.parse(row.source_meta_json||'{}') ?? {}; } catch (_) { return { status:'conflict' }; }
    if (!meta || typeof meta!=='object' || Array.isArray(meta) || row.is_archived ||
        ['corpus','group_corpus','public_corpus','study_book'].some(k=>Object.hasOwn(meta,k)) ||
        (Object.hasOwn(meta,'bibliography') && (!meta.bibliography || typeof meta.bibliography!=='object' || Array.isArray(meta.bibliography)))) return {status:'conflict'};
    const changes=entry.changes;
    if (!Array.isArray(changes) || !changes.length || new Set(changes.map(c=>c?.field)).size!==changes.length) return {status:'invalid'};
    const done=Number.isSafeInteger(meta._assistant_catalog_seq) && meta._assistant_catalog_seq>=seq;
    if (done) {
      updates.push({id:row.id,key:row.text_key,topic:row.topic,before:row.source_meta_json,after:row.source_meta_json,dirty:false,changed:false});
      continue;
    }
    let changed=false;
    for (const c of changes) {
      if (!c || !_CATALOG_META_FIELDS.has(c.field) ||
          (['pages','position'].includes(c.field) ? c.after!==null : c.after==null) ||
          (c.field==='year' && (!Number.isInteger(c.after) || c.after<1 || c.after>9999)) ||
          (['publication','issue'].includes(c.field) && (typeof c.after!=='string' || !c.after.trim())) ||
          (['catalog_path','collections'].includes(c.field) && (!Array.isArray(c.after) || c.after.some(v=>typeof v!=='string' || !v.trim())))) return {status:'invalid'};
      const host = ['catalog_path','collections'].includes(c.field) ? meta : (meta.bibliography ||= {});
      const current = host[c.field];
      if (_sameCatalogField(current,c.after)) continue;
      const fallback = typeof row.topic==='string' && row.topic.trim() ? [row.topic.trim()] : [];
      if (!_sameCatalogField(current,c.before) || c.legacy_topic && !_sameCatalogField(fallback,c.legacy_topic)) return {status:'conflict'};
      if (c.after===null) delete host[c.field]; else host[c.field]=c.after;
      changed=true;
    }
    meta._assistant_catalog_seq=seq;
    updates.push({ id:row.id,key:row.text_key,topic:row.topic,before:row.source_meta_json,after:JSON.stringify(meta),dirty:true,changed });
  }
  const total = updates.filter(x=>x.dirty).length;
  if (!total) return { status:'noop',count:0 };
  // Materialize the validation guard before SQLite changes the first row. This also covers new external
  // edits between SELECT above and UPDATE, without overwriting unrelated local source fields.
  const applied = await q(`WITH batch AS MATERIALIZED (SELECT value j FROM json_each(?)),
    ready AS MATERIALIZED (SELECT COUNT(*)=COUNT(t.id) all_match FROM batch LEFT JOIN texts t
      ON t.id=json_extract(j,'$.id') AND t.text_key=json_extract(j,'$.key')
      AND t.source_meta_json IS json_extract(j,'$.before') AND t.topic IS json_extract(j,'$.topic') AND t.is_archived=0)
    UPDATE texts SET source_meta_json=(SELECT json_extract(j,'$.after') FROM batch WHERE json_extract(j,'$.id')=texts.id)
    WHERE id IN (SELECT json_extract(j,'$.id') FROM batch WHERE json_extract(j,'$.dirty')=1)
      AND (SELECT all_match FROM ready) RETURNING id`,[JSON.stringify(updates)]);
  const contentChanged=updates.filter(x=>x.changed).length;
  return applied.length!==total ? {status:'retry'} : {status:contentChanged?'applied':'noop',count:contentChanged};
}

// Segment arrays preserve punctuation, mixed scripts and literal slashes in names.
function checkedStudioPath(path) {
  if (!Array.isArray(path) || path.some(s=>typeof s!=='string' || !s.trim() || s!==s.trim())) {
    throw new Error('Invalid topic path');
  }
  return JSON.stringify(path);
}

export async function listStudioSections() {
  return (await q('SELECT path FROM studio_topic_sections')).map(row=>JSON.parse(row.path));
}

export async function createStudioSection(path) {
  if (!path.length) throw new Error('Invalid section');
  const key = checkedStudioPath(path);
  const added = await r(`INSERT OR IGNORE INTO studio_topic_sections(path)
    SELECT ?1 WHERE NOT EXISTS(SELECT 1 FROM studio_topic_paths WHERE path=?1
      OR instr(path,substr(?1,1,length(?1)-1)||',')=1)`,[key]);
  if (!added) throw new Error('TOPIC_EXISTS');
}

export async function removeEmptyStudioSection(path) {
  if (!path.length) throw new Error('Invalid section');
  const removed=await r(`DELETE FROM studio_topic_sections WHERE path=?1
    AND NOT EXISTS(SELECT 1 FROM studio_catalog_locations WHERE path=?1)
    AND NOT EXISTS(SELECT 1 FROM studio_topic_paths WHERE instr(path,substr(?1,1,length(?1)-1)||',')=1)`,
    [checkedStudioPath(path)]);
  if (!removed) throw new Error('TOPIC_NOT_EMPTY');
}

export async function moveStudioSection(from,to) {
  const source=checkedStudioPath(from), target=checkedStudioPath(to);
  if (!from.length || !to.length || (to.length>=from.length && from.every((s,i)=>s===to[i]))) {
    throw new Error('TOPIC_CYCLE');
  }
  await r('INSERT INTO studio_topic_edit(old_path,new_path) VALUES(?,?)',[source,target]);
}

// Each change carries the location the user saw. Stale or archived records are skipped.
// A null destination removes the explicit override, restoring the legacy topic on undo.
export async function relocateStudioMaterials(changes) {
  if (!changes.length) return [];
  const data = changes.map(({id,expected,to,old})=>({
    id:String(id), expected:checkedStudioPath(expected), to:to===null ? null : checkedStudioPath(to),
    old:old===null ? null : checkedStudioPath(old)
  }));
  const rows = await q(`UPDATE texts AS t SET source_meta_json=CASE WHEN json_extract(j.value,'$.to') IS NULL
      THEN json_remove(coalesce(nullif(t.source_meta_json,''),'{}'),'$.catalog_path')
      ELSE json_set(coalesce(nullif(t.source_meta_json,''),'{}'),'$.catalog_path',json(json_extract(j.value,'$.to'))) END,
      updated_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
    FROM json_each(?1) AS j JOIN studio_catalog_locations AS loc ON loc.id=json_extract(j.value,'$.id')
    WHERE t.id=loc.id AND loc.is_archived=0 AND loc.path=json_extract(j.value,'$.expected')
      AND json_extract(nullif(t.source_meta_json,''),'$.catalog_path') IS json_extract(j.value,'$.old')
    RETURNING id`,[JSON.stringify(data)]);
  return rows.map(row=>String(row.id));
}

export async function readStudioDesk() {
  const [queue, searches] = await Promise.all([
    q(`SELECT rq.text_id FROM studio_reading_queue rq JOIN texts t ON t.id=rq.text_id
      WHERE ${_PERSONAL_TEXT_PREDICATE} ORDER BY rq.position,rq.text_id`),
    q('SELECT query FROM studio_saved_queries ORDER BY saved_at DESC,query'),
  ]);
  return { queue:queue.map(row => row.text_id), searches:searches.map(row => row.query) };
}

export async function setStudioQueue(textId, action) {
  if (action === 'remove') return r('DELETE FROM studio_reading_queue WHERE text_id=?',[textId]);
  if (!['append','first'].includes(action)) throw new Error('Invalid queue action');
  const rank = action === 'first' ? 'MIN(position)-1' : 'MAX(position)+1';
  const conflict = action === 'first' ? 'DO UPDATE SET position=excluded.position' : 'DO NOTHING';
  return r(`INSERT INTO studio_reading_queue(text_id,position)
    SELECT t.id,(SELECT COALESCE(${rank},0) FROM studio_reading_queue) FROM texts t
    WHERE t.id=? AND ${_PERSONAL_TEXT_PREDICATE} ON CONFLICT(text_id) ${conflict}`,[textId]);
}

export async function appendStudioQueue(ids) {
  if (!Array.isArray(ids) || !ids.length) return 0;
  return r(`INSERT OR IGNORE INTO studio_reading_queue(text_id,position)
    SELECT t.id,(SELECT COALESCE(MAX(position),0) FROM studio_reading_queue)+items.key+1
    FROM json_each(?) items JOIN texts t ON t.id=items.value WHERE ${_PERSONAL_TEXT_PREDICATE}`,
    [JSON.stringify([...new Set(ids)])]);
}

export async function setStudioSavedQuery(query, keep) {
  query = String(query || '').trim();
  if (!query || query.length > 512) throw new Error('Invalid search');
  if (!keep) return r('DELETE FROM studio_saved_queries WHERE query=?',[query]);
  return r('INSERT OR IGNORE INTO studio_saved_queries(query,saved_at) VALUES(?,?)',[query,new Date().toISOString()]);
}

export async function previewStudioRows(textId, start = 0) {
  return q(`SELECT order_index, SUBSTR(COALESCE(NULLIF(he_niqqud,''),he_plain),1,700) AS he,
    SUBSTR(ru,1,700) AS ru FROM sentences WHERE text_id=? ORDER BY order_index LIMIT 3 OFFSET ?`,
    [textId, Math.max(0,Math.trunc(Number(start) || 0))]);
}

function _b6Like(value) {
  return '%' + String(value || '').replace(/([\\%_])/g, '\\$1') + '%';
}

function _b6TextVariants(value) {
  const raw = String(value || '').trim();
  if (!raw) return [];
  const lower = raw.toLowerCase();
  return Array.from(new Set([
    raw,
    lower,
    raw.toUpperCase(),
    lower.slice(0, 1).toUpperCase() + lower.slice(1),
  ]));
}

function _b6SplitQuery(raw) {
  const parsed = globalThis.CatalogDiscovery.parseQuery(raw);
  return { textTokens: parsed.textTokens.slice(0, 24), tagTokens: parsed.tags.slice(0, 12) };
}

function _b6TokenClause(tokens, expression, params) {
  if (!tokens.length) return '';
  const clauses = [];
  for (const token of tokens) {
    const variants = _b6TextVariants(token);
    clauses.push(`(${variants.map(() => `${expression} LIKE ? ESCAPE '\\'`).join(' OR ')})`);
    params.push(...variants.map(_b6Like));
  }
  return clauses.join(' AND ');
}

function _b6SortSpec(sort) {
  switch (sort) {
    case 'level_asc': return { primary: `COALESCE(t.level, '')`, secondary: `COALESCE(t.title, '')`, dir: 'asc', topic: true, collate: true };
    case 'updated_desc': return { primary: `COALESCE(t.updated_at, t.created_at, '')`, secondary: `''`, dir: 'desc', topic: false };
    case 'title_asc': return { primary: `COALESCE(t.title, '')`, secondary: `''`, dir: 'asc', topic: false, collate: true };
    case 'title_desc': return { primary: `COALESCE(t.title, '')`, secondary: `''`, dir: 'desc', topic: false, collate: true };
    case 'topic_asc': return { primary: `COALESCE(t.topic, '')`, secondary: `COALESCE(t.title, '')`, dir: 'asc', topic: true, collate: true };
    // Materials without the date sort last: '' is the smallest key in a descending order.
    case 'assistant_ordered_desc': return { primary: `COALESCE(${_assistantMetaSql('ordered_at')}, '')`, secondary: `''`, dir: 'desc', topic: false };
    case 'assistant_delivered_desc': return { primary: `COALESCE(${_assistantMetaSql('delivered_at')}, '')`, secondary: `''`, dir: 'desc', topic: false };
    default: return { primary: `COALESCE(t.last_opened_at, t.updated_at, t.created_at, '')`, secondary: `''`, dir: 'desc', topic: false };
  }
}

function _b6CursorPredicate(spec, values, inclusive) {
  const op = spec.dir === 'desc' ? '<' : '>';
  const equality = inclusive ? '>=' : '>';
  const col = spec.collate ? ' COLLATE NOCASE' : '';
  if (spec.topic) {
    return {
      sql: `(sort_primary${col} ${op} ?${col}
        OR (sort_primary${col} = ?${col} AND
          (sort_secondary${col} ${op} ?${col}
           OR (sort_secondary${col} = ?${col} AND id ${equality} ?))))`,
      params: [values[0], values[0], values[1], values[1], values[2]],
    };
  }
  return {
    sql: `(sort_primary${col} ${op} ?${col}
      OR (sort_primary${col} = ?${col} AND id ${equality} ?))`,
    params: [values[0], values[0], values[1]],
  };
}

function _b6OrderBy(spec) {
  const direction = spec.dir === 'desc' ? 'DESC' : 'ASC';
  const col = spec.collate ? ' COLLATE NOCASE' : '';
  return spec.topic
    ? `sort_primary${col} ${direction}, sort_secondary${col} ${direction}, id ASC`
    : `sort_primary${col} ${direction}, id ASC`;
}

function _b6BeforeAnchorPredicate(spec) {
  const op = spec.dir === 'desc' ? '>' : '<';
  const col = spec.collate ? ' COLLATE NOCASE' : '';
  if (spec.topic) return `(sort_primary${col} ${op} (SELECT sort_primary FROM anchor)${col}
    OR (sort_primary${col} = (SELECT sort_primary FROM anchor)${col} AND
      (sort_secondary${col} ${op} (SELECT sort_secondary FROM anchor)${col}
       OR (sort_secondary${col} = (SELECT sort_secondary FROM anchor)${col} AND id < (SELECT id FROM anchor)))))`;
  return `(sort_primary${col} ${op} (SELECT sort_primary FROM anchor)${col}
    OR (sort_primary${col} = (SELECT sort_primary FROM anchor)${col} AND id < (SELECT id FROM anchor)))`;
}

function _b6ReverseOrderBy(spec) {
  return _b6OrderBy({ ...spec, dir: spec.dir === 'desc' ? 'asc' : 'desc' });
}

function _b6MediaKindSql() {
  const safeTable = `CASE WHEN json_valid(t.table_model_meta_json) THEN t.table_model_meta_json ELSE '{}' END`;
  const safeSource = `CASE WHEN json_valid(t.source_meta_json) THEN t.source_meta_json ELSE '{}' END`;
  const paths = (holder, path) => `COALESCE(json_extract(${safeTable}, '$.source.${holder}.${path}'), json_extract(${safeSource}, '$.source.${holder}.${path}'))`;
  const videoId = `COALESCE(${paths('audio', 'video.videoId')}, ${paths('captions', 'video.videoId')})`;
  const mime = `COALESCE(${paths('audio', 'media.mime')}, ${paths('captions', 'media.mime')})`;
  const mediaPath = `COALESCE(${paths('audio', 'media.path')}, ${paths('captions', 'media.path')}, ${paths('audio', 'media.url')}, ${paths('captions', 'media.url')})`;
  return `CASE WHEN ${videoId} IS NOT NULL OR LOWER(COALESCE(${mime}, '')) LIKE 'video/%' THEN 'video'
               WHEN ${mime} IS NOT NULL OR ${mediaPath} IS NOT NULL THEN 'audio'
               ELSE NULL END`;
}

function _b6AudioSegmentCountSql() {
  const safeTable = `CASE WHEN json_valid(t.table_model_meta_json) THEN t.table_model_meta_json ELSE '{}' END`;
  const safeSource = `CASE WHEN json_valid(t.source_meta_json) THEN t.source_meta_json ELSE '{}' END`;
  const count = (holder) => `COALESCE(
    json_array_length(json_extract(${safeTable}, '$.source.${holder}.segments')),
    json_array_length(json_extract(${safeSource}, '$.source.${holder}.segments'))
  )`;
  return `COALESCE(${count('audio')}, ${count('captions')}, 0)`;
}

// Assistant stage B: a material the person's AI assistant delivered (assistant/orderWork.js). Its text_key
// is 'assistant:<order>'; from 3.11.971 source_meta also says provider 'assistant' and carries
// assistant.{name, ordered_at, delivered_at, gloss_rows}. Deliveries of 3.11.970 have the key and the name only.
function _assistantMetaSql(field) {
  return `json_extract(CASE WHEN json_valid(t.source_meta_json) THEN t.source_meta_json ELSE '{}' END, '$.assistant.${field}')`;
}
function _assistantTextSql() {
  // Every delivery has the key (orderWork.js), so the cheap key test is enough — no JSON per text on Room open.
  return `(t.text_key LIKE 'assistant:%')`;
}

// Same provider precedence as Studio: sentence facts, then the saved table/source
// passport. SQL returns only the small provider set, never table bodies.
function _catalogProvidersSql() {
  const normalize = expression => {
    const raw = `LOWER(TRIM(COALESCE(${expression}, '')))`;
    return `CASE WHEN ${raw}='madlad' OR ${raw} LIKE 'madlad-%' THEN 'madlad'
      WHEN ${raw}='gemini' OR ${raw} LIKE 'gemini-%' THEN 'gemini'
      WHEN ${raw} IN ('gcp','google-cloud','google-cloud-translate','google-translate-v3') THEN 'gcp'
      WHEN ${raw} IN ('google','google-free','google-translate','googletrans') THEN 'google-free' ELSE ${raw} END`;
  };
  const meta = column => {
    const safe = `CASE WHEN json_valid(t.${column}) THEN t.${column} ELSE '{}' END`;
    return normalize(`COALESCE(json_extract(${safe},'$.provider'),json_extract(${safe},'$.actual_provider'),json_extract(${safe},'$.translator_provider'))`);
  };
  return `CASE WHEN t.text_key LIKE 'assistant:%' THEN 'assistant' ELSE COALESCE(NULLIF((SELECT GROUP_CONCAT(DISTINCT ${normalize('s.translation_provider')}) FROM sentences s
    WHERE s.text_id=t.id AND TRIM(COALESCE(s.translation_provider,''))<>''),''),NULLIF(${meta('table_model_meta_json')},''),${meta('source_meta_json')}) END`;
}

// Keep note-backed discovery on the two indexed text_id paths. A correlated
// `n.text_id = t.id OR EXISTS (...)` makes SQLite scan notes_v2 again for every
// text (and every smart facet), which can monopolize the single OPFS worker for
// minutes on a real library. The UNION ALL preserves the same direct-or-
// occurrence semantics while letting ix_notes_v2_text / ix_note_occ_text work.
function _noteForTextExistsSql(predicate = '1=1') {
  return `EXISTS (
    SELECT 1 FROM notes_v2 n WHERE n.text_id=t.id AND ${predicate}
    UNION ALL
    SELECT 1 FROM note_occurrences no JOIN notes_v2 n ON n.id=no.note_id
      WHERE no.text_id=t.id AND ${predicate}
  )`;
}

export async function getCatalogPersonalMetadata() {
  // byehuda_id marks a Ben-Yehuda publication: its own tags are the archive's era/genre classification, not the learner's.
  return q(`SELECT t.id,t.text_key,t.tags_json,t.level,t.topic,t.created_at,t.updated_at,t.last_opened_at,
    json_extract(t.source_meta_json,'$.corpus.byehuda_id') AS byehuda_id,
    ${_catalogProvidersSql()} AS translation_providers FROM texts t WHERE t.is_archived=0`);
}

// Authorized catalog adapters supply exact local keys. Query results cannot
// broaden a protected/public corpus to other materialized sources or editions.
export async function findCatalogTextMatches({ textKeys = [], query = '', scope = 'both' } = {}) {
  const split = globalThis.CatalogDiscovery.parseQuery(query);
  if (!split.textTokens.length || !textKeys.length) return [];
  const tokens = split.textTokens.slice(0, 24), params = [JSON.stringify(textKeys)];
  const rows = _b6TokenClause(tokens, `COALESCE(s.he_plain,'') || ' ' || COALESCE(s.he_niqqud,'') || ' ' || COALESCE(s.ru,'') || ' ' || COALESCE(s.translit,'')`, []);
  const notes = _b6TokenClause(tokens, `COALESCE(n.title,'') || ' ' || COALESCE(n.body_json,'')`, []);
  const predicates = [];
  if (scope === 'rows' || scope === 'both') {
    const values = []; _b6TokenClause(tokens, '', values);
    predicates.push(`EXISTS (SELECT 1 FROM sentences s WHERE s.text_id=t.id AND ${rows})`); params.push(...values);
  }
  if (scope === 'notes' || scope === 'both') {
    const values = []; _b6TokenClause(tokens, '', values);
    predicates.push(_noteForTextExistsSql(notes)); params.push(...values, ...values);
  }
  if (!predicates.length) return [];
  return q(`SELECT t.text_key FROM texts t WHERE t.is_archived=0 AND t.text_key IN
    (SELECT CAST(value AS TEXT) FROM json_each(?)) AND (${predicates.join(' OR ')})`, params);
}

export async function listPersonalTextsPage(options = {}) {
  const filters = normalizeBrowseFilters(options);
  const pageLimit = Math.max(1, Math.min(Number(options.limit) || ROOM_B6_LIMITS.pageSize, 96));
  const split = _b6SplitQuery(filters.q);
  const allTags = [];
  const seenTags = new Set();
  for (const value of filters.tags.concat(split.tagTokens)) {
    const tag = String(value || '').trim(), key = tag.toLowerCase();
    if (tag && !seenTags.has(key)) { seenTags.add(key); allTags.push(tag); }
    if (allTags.length >= 12) break;
  }
  const where = [_PERSONAL_TEXT_PREDICATE];
  const params = [];

  if (filters.level) { where.push(`COALESCE(t.level, '') = ?`); params.push(filters.level); }
  if (filters.provider) {
    const providers = _catalogProvidersSql();
    if (filters.provider === 'mixed') where.push(`instr(${providers}, ',') > 0`);
    else if (filters.provider === 'unknown') where.push(`${providers} = ''`);
    else { where.push(`instr(',' || ${providers} || ',', ',' || ? || ',') > 0`); params.push(filters.provider); }
  }
  if (filters.assistantName) { where.push(`${_assistantMetaSql('name')} = ?`); params.push(filters.assistantName); }
  if (allTags.length) {
    if (filters.tagMode === 'any') {
      const variants = Array.from(new Set(allTags.flatMap(_b6TextVariants)));
      where.push(`EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(t.tags_json) THEN t.tags_json ELSE '[]' END) jt
        WHERE TRIM(CAST(jt.value AS TEXT)) IN (${variants.map(() => '?').join(',')}))`);
      params.push(...variants);
    } else {
      for (const tag of allTags) {
        const variants = _b6TextVariants(tag);
        where.push(`EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(t.tags_json) THEN t.tags_json ELSE '[]' END) jt
          WHERE TRIM(CAST(jt.value AS TEXT)) IN (${variants.map(() => '?').join(',')}))`);
        params.push(...variants);
      }
    }
  }

  if (split.textTokens.length) {
    const metadataParams = [];
    const metadata = _b6TokenClause(split.textTokens,
      `COALESCE(t.title, '') || ' ' || COALESCE(t.topic, '') || ' ' || COALESCE(t.source, '') || ' ' || COALESCE(t.level, '') || ' ' || COALESCE(t.tags_json, '')`, metadataParams);
    const rowParams = [];
    const rows = _b6TokenClause(split.textTokens,
      `COALESCE(s.he_plain, '') || ' ' || COALESCE(s.he_niqqud, '') || ' ' || COALESCE(s.ru, '') || ' ' || COALESCE(s.translit, '')`, rowParams);
    const noteParams = [];
    const notes = _b6TokenClause(split.textTokens, `COALESCE(n.title, '') || ' ' || COALESCE(n.body_json, '')`, noteParams);
    const rowExists = `EXISTS (SELECT 1 FROM sentences s WHERE s.text_id = t.id AND ${rows})`;
    const noteExists = _noteForTextExistsSql(notes);
    if (filters.scope === 'rows') { where.push(rowExists); params.push(...rowParams); }
    else if (filters.scope === 'notes') { where.push(noteExists); params.push(...noteParams, ...noteParams); }
    else if (filters.scope === 'both') {
      where.push(`((${metadata}) OR ${rowExists} OR ${noteExists})`);
      params.push(...metadataParams, ...rowParams, ...noteParams, ...noteParams);
    } else { where.push(`(${metadata})`); params.push(...metadataParams); }
  }

  const smartIds = Array.isArray(options.smartIds) ? options.smartIds.map(String).slice(0, 10000) : [];
  if (filters.smart === 'recent') where.push(`t.last_opened_at >= datetime('now', '-7 days')`);
  else if (filters.smart === 'fresh') {
    if (options.freshSince) { where.push(`t.created_at >= ?`); params.push(String(options.freshSince)); }
    else where.push('0 = 1');
  } else if (filters.smart === 'with-note') where.push(_noteForTextExistsSql());
  else if (filters.smart === 'audio-noted') where.push(_noteForTextExistsSql('n.audio_anchor_ms IS NOT NULL'));
  else if (filters.smart === 'srs-noted') where.push(_noteForTextExistsSql('n.srs_card_id IS NOT NULL'));
  else if (filters.smart === 'templated') where.push(_noteForTextExistsSql("n.note_type IN ('word_study','grammar_rule','translation_discrepancy','pronunciation_note')"));
  else if (filters.smart === 'assistant-new') where.push(`${_assistantTextSql()} AND t.last_opened_at IS NULL`);
  else if (filters.smart === 'assistant-ai') where.push(`${_assistantTextSql()} AND COALESCE(${_assistantMetaSql('gloss_rows')}, 0) > 0`);
  else if (filters.smart === 'struggling' || filters.smart === 'mastered') {
    if (smartIds.length) {
      where.push(`EXISTS (SELECT 1 FROM json_each(?) ids WHERE CAST(ids.value AS TEXT) = t.id)`);
      params.push(JSON.stringify(smartIds));
    } else where.push('0 = 1');
  }

  const fingerprint = await fingerprintBrowseFilters({ ...filters, tags: allTags });
  const spec = _b6SortSpec(filters.sort);
  const reverseMode = !options.cursor && !!options.beforeAnchorId;
  const anchorId = options.beforeAnchorId || options.anchorId || '';
  let pagePredicate = '', pageParams = [];
  if (options.cursor) {
    const decoded = decodeBrowseCursor(options.cursor, { fingerprint, sort: filters.sort });
    const predicate = _b6CursorPredicate(spec, decoded.values, false);
    pagePredicate = `WHERE ${predicate.sql}`; pageParams = predicate.params;
  } else if (options.beforeAnchorId) {
    pagePredicate = `WHERE EXISTS (SELECT 1 FROM anchor) AND ${_b6BeforeAnchorPredicate(spec)}`;
  } else if (options.anchorId) {
    pagePredicate = `WHERE NOT EXISTS (SELECT 1 FROM anchor)
      OR ${_b6CursorPredicate(spec, spec.topic
        ? ['(SELECT sort_primary FROM anchor)', '(SELECT sort_secondary FROM anchor)', '(SELECT id FROM anchor)']
        : ['(SELECT sort_primary FROM anchor)', '(SELECT id FROM anchor)'], true).sql}`;
    // The anchor values above are SQL subqueries, not bind parameters. Replace each '?'
    // in the generated predicate in-order so the same comparator stays canonical.
    const anchorRefs = spec.topic
      ? ['(SELECT sort_primary FROM anchor)', '(SELECT sort_primary FROM anchor)', '(SELECT sort_secondary FROM anchor)', '(SELECT sort_secondary FROM anchor)', '(SELECT id FROM anchor)']
      : ['(SELECT sort_primary FROM anchor)', '(SELECT sort_primary FROM anchor)', '(SELECT id FROM anchor)'];
    for (const ref of anchorRefs) pagePredicate = pagePredicate.replace('?', ref);
  }

  const sql = `WITH matched AS (
      SELECT t.id, t.text_key,
             SUBSTR(COALESCE(t.title, ''), 1, 512) AS title,
             SUBSTR(COALESCE(t.level, ''), 1, 64) AS level,
             CASE WHEN LENGTH(COALESCE(t.tags_json, '')) <= 2048 THEN t.tags_json ELSE '[]' END AS tags_json,
             SUBSTR(COALESCE(t.source, ''), 1, 256) AS source,
             SUBSTR(COALESCE(t.topic, ''), 1, 256) AS topic,
             t.is_pinned, t.pin_order, SUBSTR(COALESCE(t.manual_smart_tag, ''), 1, 128) AS manual_smart_tag,
             t.created_at, t.updated_at, t.last_opened_at,
             ${_catalogProvidersSql()} AS translation_providers,
             tp.last_row_idx, tp.finished_at, tp.updated_at AS progress_updated_at,
             ${_b6MediaKindSql()} AS media_kind,
             (SELECT COUNT(*) FROM sentences media_rows WHERE media_rows.text_id = t.id) AS rows_count,
             ${_b6AudioSegmentCountSql()} AS audio_count,
             ${spec.primary} AS sort_primary,
             ${spec.secondary} AS sort_secondary
        FROM texts t
        LEFT JOIN text_progress tp ON tp.text_id = t.id
       WHERE ${where.join('\n AND ')}
    ), anchor AS (
      SELECT sort_primary, sort_secondary, id FROM matched WHERE id = ? LIMIT 1
    ), counted AS (
      SELECT matched.*, COUNT(*) OVER() AS matched_total,
             MAX(COALESCE(updated_at, '')) OVER() AS snapshot_updated,
             MAX(COALESCE(last_opened_at, '')) OVER() AS snapshot_opened,
             MAX(COALESCE(progress_updated_at, '')) OVER() AS snapshot_progress
        FROM matched
    )
    SELECT * FROM counted
    ${pagePredicate}
    ORDER BY ${reverseMode ? _b6ReverseOrderBy(spec) : _b6OrderBy(spec)}
    LIMIT ?`;
  const rows = await q(sql, [...params, String(anchorId), ...pageParams, pageLimit + 1]);
  const hasMore = rows.length > pageLimit;
  const items = rows.slice(0, pageLimit);
  if (reverseMode) items.reverse();
  let matchedTotal = items.length ? Number(items[0].matched_total || 0) : 0;
  let snapshotUpdated = items.length ? String(items[0].snapshot_updated || '') : '';
  let snapshotOpened = items.length ? String(items[0].snapshot_opened || '') : '';
  let snapshotProgress = items.length ? String(items[0].snapshot_progress || '') : '';
  if (!items.length) {
    const countRows = await q(
      `SELECT COUNT(*) AS matched_total,
              MAX(COALESCE(t.updated_at, '')) AS snapshot_updated,
              MAX(COALESCE(t.last_opened_at, '')) AS snapshot_opened,
              MAX(COALESCE(tp.updated_at, '')) AS snapshot_progress
         FROM texts t LEFT JOIN text_progress tp ON tp.text_id = t.id
        WHERE ${where.join('\n AND ')}`,
      params,
    );
    matchedTotal = Number(countRows[0] && countRows[0].matched_total || 0);
    snapshotUpdated = String(countRows[0] && countRows[0].snapshot_updated || '');
    snapshotOpened = String(countRows[0] && countRows[0].snapshot_opened || '');
    snapshotProgress = String(countRows[0] && countRows[0].snapshot_progress || '');
  }
  let nextCursor = null;
  // A reverse (Previous) query may land on the very first window, where there
  // are no more rows in the reverse direction. It still needs a forward cursor
  // back to the window the user came from.
  if (items.length && (hasMore || reverseMode)) {
    const last = items[items.length - 1];
    nextCursor = encodeBrowseCursor({
      fingerprint, sort: filters.sort,
      values: spec.topic ? [last.sort_primary, last.sort_secondary, last.id] : [last.sort_primary, last.id],
    });
  }
  for (const item of items) {
    delete item.sort_primary; delete item.sort_secondary;
    delete item.matched_total; delete item.snapshot_updated; delete item.snapshot_opened; delete item.snapshot_progress; delete item.progress_updated_at;
  }
  return { items, nextCursor, matchedTotal, snapshot: [matchedTotal, snapshotUpdated, snapshotOpened, snapshotProgress].join(':'), fingerprint, hasEarlier: reverseMode && hasMore };
}

export async function countPersonalTextsExact() {
  const rows = await q(`SELECT COUNT(*) AS total FROM texts t WHERE ${_PERSONAL_TEXT_PREDICATE}`);
  return Number(rows[0] && rows[0].total || 0);
}

export async function getPersonalTextFacets() {
  const total = await countPersonalTextsExact();
  const levels = await q(`SELECT COALESCE(t.level, '') AS value, COUNT(*) AS count
    FROM texts t WHERE ${_PERSONAL_TEXT_PREDICATE} AND COALESCE(t.level, '') <> ''
    GROUP BY COALESCE(t.level, '') ORDER BY count DESC, value COLLATE NOCASE ASC`);
  const tags = await q(`SELECT TRIM(CAST(j.value AS TEXT)) AS value, COUNT(*) AS count
    FROM texts t, json_each(CASE WHEN json_valid(t.tags_json) THEN t.tags_json ELSE '[]' END) j
    WHERE ${_PERSONAL_TEXT_PREDICATE} AND TRIM(CAST(j.value AS TEXT)) <> ''
    GROUP BY LOWER(TRIM(CAST(j.value AS TEXT))) ORDER BY count DESC, value COLLATE NOCASE ASC`);
  const smartRows = await q(`WITH note_links AS (
      SELECT id AS note_id, text_id FROM notes_v2 WHERE text_id IS NOT NULL
      UNION
      SELECT note_id, text_id FROM note_occurrences WHERE text_id IS NOT NULL
    ), note_flags AS (
      SELECT links.text_id,
        1 AS with_note,
        MAX(CASE WHEN n.audio_anchor_ms IS NOT NULL THEN 1 ELSE 0 END) AS audio_noted,
        MAX(CASE WHEN n.srs_card_id IS NOT NULL THEN 1 ELSE 0 END) AS srs_noted,
        MAX(CASE WHEN n.note_type IN ('word_study','grammar_rule','translation_discrepancy','pronunciation_note') THEN 1 ELSE 0 END) AS templated
      FROM note_links links JOIN notes_v2 n ON n.id=links.note_id
      GROUP BY links.text_id
    ) SELECT
      SUM(CASE WHEN t.last_opened_at >= datetime('now', '-7 days') THEN 1 ELSE 0 END) AS recent,
      SUM(COALESCE(flags.with_note, 0)) AS with_note,
      SUM(COALESCE(flags.audio_noted, 0)) AS audio_noted,
      SUM(COALESCE(flags.srs_noted, 0)) AS srs_noted,
      SUM(COALESCE(flags.templated, 0)) AS templated,
      SUM(CASE WHEN ${_assistantTextSql()} AND t.last_opened_at IS NULL THEN 1 ELSE 0 END) AS assistant_new,
      SUM(CASE WHEN ${_assistantTextSql()} AND COALESCE(${_assistantMetaSql('gloss_rows')}, 0) > 0 THEN 1 ELSE 0 END) AS assistant_ai
    FROM texts t LEFT JOIN note_flags flags ON flags.text_id=t.id
    WHERE ${_PERSONAL_TEXT_PREDICATE}`);
  const smart = smartRows[0] || {};
  const providerRows = await q(`SELECT ${_catalogProvidersSql()} AS translation_providers, COUNT(*) AS count
    FROM texts t WHERE ${_PERSONAL_TEXT_PREDICATE} GROUP BY translation_providers`);
  const assistantNames = await q(`SELECT ${_assistantMetaSql('name')} AS value, COUNT(*) AS count
    FROM texts t WHERE ${_PERSONAL_TEXT_PREDICATE} AND ${_assistantTextSql()} AND TRIM(COALESCE(${_assistantMetaSql('name')}, '')) <> ''
    GROUP BY value ORDER BY count DESC, value COLLATE NOCASE ASC`);
  const providerCounts = new Map();
  for (const row of providerRows) {
    const provenance = globalThis.CatalogDiscovery.translationProvenance(row);
    for (const provider of provenance.providers.concat(provenance.kind === 'single' ? [] : [provenance.kind]))
      providerCounts.set(provider, (providerCounts.get(provider) || 0) + Number(row.count));
  }
  return {
    total, levels, tags, providers: Array.from(providerCounts, ([value, count]) => ({ value, count })), assistantNames,
    smartCounts: {
      recent: Number(smart.recent || 0), 'with-note': Number(smart.with_note || 0),
      'audio-noted': Number(smart.audio_noted || 0), 'srs-noted': Number(smart.srs_noted || 0),
      templated: Number(smart.templated || 0),
      'assistant-new': Number(smart.assistant_new || 0), 'assistant-ai': Number(smart.assistant_ai || 0),
    },
  };
}
export async function getTextSourceText(id) {
  const rows = await q('SELECT source_text FROM texts WHERE id = ?', [id]);
  return rows[0] ? (rows[0].source_text ?? '') : '';
}

export async function createText(data) {
  const { id, text_key, title, source_text, level, tags_json, source, topic, tts_profile_json,
          source_meta_json, table_model_meta_json } = data;
  if (!id) throw new Error('createText: id is required');
  if (!text_key) throw new Error('createText: text_key is required');
  // texts.title and texts.source_text are NOT NULL in the schema; coerce nulls to ''.
  const safeTitle = title == null ? '' : String(title);
  const safeSource = source_text == null ? '' : String(source_text);
  const now = new Date().toISOString();
  await r(
    // E1: table_model_meta_json ДОБАВЛЕН в INSERT. Он молча терялся на КАЖДОМ импорте:
    // importBundle (Shape A) исправно клал item.table_model_meta в textData, а createText
    // просто не знал такой колонки — паспорт карточки, сохранённой через «Обновить
    // карточку», не переживал ни один export/import. Аддитивно: старые вызовы без поля
    // пишут NULL ровно как раньше.
    `INSERT INTO texts (id, text_key, title, source_text, level, tags_json, source, topic,
       tts_profile_json, source_meta_json, table_model_meta_json, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, text_key, safeTitle, safeSource,
     level ?? null, tags_json ?? '[]', source ?? null, topic ?? null,
     tts_profile_json ?? null, source_meta_json ?? null, table_model_meta_json ?? null, now, now]
  );
  return getTextById(id);
}

export async function updateText(id, fields) {
  const allowed = ['title', 'level', 'tags_json', 'source', 'topic', 'tts_profile_json',
                   'is_archived', 'is_pinned', 'pin_order', 'table_model_meta_json', 'source_meta_json'];
  const entries = Object.entries(fields).filter(([k]) => allowed.includes(k));
  if (!entries.length) return;
  const sets = entries.map(([k]) => `${k} = ?`).join(', ');
  const vals = entries.map(([, v]) => v);
  await r(`UPDATE texts SET ${sets}, updated_at = ? WHERE id = ?`,
    [...vals, new Date().toISOString(), id]);
}

// Legacy Studio table replacement is a single compare-and-swap transaction.
// A second editor cannot silently replace rows saved since this editor opened.
// Versioned media continues through MaterialRevisionRepository instead.
export async function replaceStudioText(id, { expectedUpdatedAt, fields, rows }) {
  if (!expectedUpdatedAt) throw new DbUnavailableError('DB_TEXT_CHANGED');
  await _assertRowsMayChange(id);
  await x('BEGIN IMMEDIATE;');
  try {
    const current = await getTextById(id);
    if (!current || current.updated_at !== expectedUpdatedAt) throw new DbUnavailableError('DB_TEXT_CHANGED');
    if ((await q('SELECT 1 FROM studio_text_media_bindings WHERE text_id=?', [id])).length) throw new DbUnavailableError('DB_TEXT_CHANGED');
    await updateText(id, fields);
    await r('DELETE FROM sentences WHERE text_id=?', [id]);
    await addSentences(id, rows);
    const stamp = new Date(Math.max(Date.now(), Date.parse(expectedUpdatedAt) + 1)).toISOString();
    await r('UPDATE texts SET updated_at=? WHERE id=?', [stamp, id]);
    const saved = await getTextById(id);
    await x('COMMIT;');
    return saved;
  } catch (error) { await x('ROLLBACK;').catch(() => {}); throw error; }
}

// dot-editor corrections (spec 2026-12-01-dot-corrections §6.3): a public lesson republished with corrected row
// texts updates the learner's copy of the older snapshot in place — the same texts.id, so progress, notes, bookmarks,
// word statuses and history stay attached. A row the learner changed (its text is not the older published one) keeps
// the learner's text. One transaction; the copy must still carry the older key.
export async function rebasePublicText(id, { fromTextKey, textKey, title, topic, tagsJson, sourceMetaJson, rowChanges }) {
  if (!id || !fromTextKey || !textKey) throw new DbUnavailableError('DB_TEXT_CHANGED');
  await x('BEGIN IMMEDIATE;');
  try {
    const current = await q('SELECT id FROM texts WHERE id=? AND text_key=?', [id, fromTextKey]);
    if (!current.length) throw new DbUnavailableError('DB_TEXT_CHANGED');
    let updated = 0, kept = 0;
    for (const c of rowChanges || []) {
      if (!Number.isInteger(c && c.order_index) || c.field !== 'russian') continue;
      const row = await q('SELECT id, ru FROM sentences WHERE text_id=? AND order_index=?', [id, c.order_index]);
      if (!row.length) continue;
      // `from`: the older published text, or (Ben-Yehuda, live corpora phase 3) every earlier published text of the row.
      const mine = String(row[0].ru == null ? '' : row[0].ru);
      if (mine === String(c.to)) continue;
      if (!(Array.isArray(c.from) ? c.from : [c.from]).some(f => mine === String(f == null ? '' : f))) { kept++; continue; }
      await r('UPDATE sentences SET ru=? WHERE id=?', [String(c.to), row[0].id]);
      updated++;
    }
    const fields = ['text_key = ?', 'updated_at = ?'], vals = [textKey, new Date().toISOString()];
    if (title) { fields.push('title = ?'); vals.push(String(title)); }
    if (sourceMetaJson) { fields.push('source_meta_json = ?'); vals.push(String(sourceMetaJson)); }
    if (topic !== undefined) { fields.push('topic = ?'); vals.push(topic == null ? null : String(topic)); }
    if (tagsJson !== undefined) { fields.push('tags_json = ?'); vals.push(tagsJson == null ? null : String(tagsJson)); }
    await r(`UPDATE texts SET ${fields.join(', ')} WHERE id = ?`, [...vals, id]);
    await x('COMMIT;');
    return { updated, kept };
  } catch (error) { await x('ROLLBACK;').catch(() => {}); throw error; }
}

// A part of a study book in a new edition (spec 2027-01-01-library-lesson-correction-design): the same text and the same
// row ids, so cards, notes, word statuses and history stay where they are. `map`: old row → its row in the new edition.
// A row that is gone gives what the person attached to it to the row it has become part of, or to the next one.
// What the person has typed into a row in the Studio stays theirs.
const NEXT_EDITION = 'studybook-next:';
export async function reviseStudyText(id, bundle, map) {
  const { word_gloss_ai_layer: layer, ...next } = bundle.library.texts[0], key = NEXT_EDITION + crypto.randomUUID();
  await r("DELETE FROM texts WHERE text_key LIKE ?", [NEXT_EDITION + '%']);
  const got = await importBundle({ library: { texts: [{ ...next, text_key: key }] } }, { mode: 'skip' }), fresh = got.importedIds[0];
  if (!fresh) throw new DbUnavailableError('DB_TEXT_CHANGED');
  return withArtifactDbLock(async () => {
    const old = await q('SELECT * FROM sentences WHERE text_id=? ORDER BY order_index', [id]), rows = await q('SELECT * FROM sentences WHERE text_id=? ORDER BY order_index', [fresh]);
    const cols = (await q('PRAGMA table_info(sentences)')).map(c => c.name).filter(c => !['id', 'text_id', 'order_index', 'created_at'].includes(c)), list = cols.map(c => `"${c}"`).join(',');
    const owner = new Array(rows.length).fill(null), lost = [];
    old.forEach((s, i) => { const to = map[i] ?? rows.length - 1; if (owner[to] === null) owner[to] = s; else lost.push([s, to]); });
    // Translations of words are kept by the id of the row: they come first, so an edition is never here without them.
    if (layer && globalThis.WordGlossAI) await globalThis.WordGlossAI.rememberStructural(layer, rows.map((n, i) => owner[i] ? { ...n, id: owner[i].id } : n), next.rows, old);
    await x('BEGIN IMMEDIATE;');
    try {
      const place = (await q('SELECT last_row_idx FROM text_progress WHERE text_id=?', [id]))[0]?.last_row_idx;
      await r('UPDATE sentences SET order_index=-1-order_index WHERE text_id=?', [id]);
      for (let n = 0; n < rows.length; n++) {
        const s = owner[n];
        if (!s) { await r('UPDATE sentences SET text_id=?,order_index=? WHERE id=?', [id, n, rows[n].id]); owner[n] = rows[n]; continue; }
        await r(`UPDATE sentences SET order_index=?,(${list})=(SELECT ${list} FROM sentences WHERE id=?) WHERE id=?`, [n, rows[n].id, s.id]);
        let edited = null;
        try { edited = JSON.parse(s.edit_meta_json)?.edited; } catch (_) {}
        const typed = Object.keys(edited || {}).filter(c => ['he_plain', 'he_niqqud', 'translit', 'translit_ru', 'ru'].includes(c));
        if (typed.length) await r(`UPDATE sentences SET ${typed.map(c => c + '=?').join(',')},edit_meta_json=? WHERE id=?`, [...typed.map(c => s[c]), s.edit_meta_json, s.id]);
        if (s.he_plain !== rows[n].he_plain || s.he_niqqud !== rows[n].he_niqqud) for (const t of ['sentence_audio', 'sentence_morph']) await r(`DELETE FROM ${t} WHERE sentence_id=?`, [s.id]);
      }
      for (const [s, to] of lost) {
        const now = owner[to].id;
        await r("UPDATE notes_v2 SET target_id=? WHERE target_kind='sentence' AND target_id=?", [now, s.id]);
        for (const t of ['bookmarks', 'note_occurrences']) await r(`UPDATE OR IGNORE ${t} SET sentence_id=? WHERE sentence_id=?`, [now, s.id]);
        await r('DELETE FROM note_occurrences WHERE sentence_id=?', [s.id]);
        await r('DELETE FROM bookmarks WHERE sentence_id=?', [s.id]);
        await r('UPDATE srs_cards SET source_sentence_id=? WHERE source_sentence_id=?', [now, s.id]);
        await r('UPDATE word_status SET srs_sentence_id=? WHERE srs_sentence_id=?', [now, s.id]);
        await r('DELETE FROM sentences WHERE id=?', [s.id]);
      }
      await r('UPDATE bookmarks SET order_index=(SELECT order_index FROM sentences s WHERE s.id=bookmarks.sentence_id) WHERE text_id=?', [id]);
      if (place != null && place >= 0) await r('UPDATE text_progress SET last_row_idx=? WHERE text_id=?', [map[Math.min(place, map.length - 1)], id]);
      await r('UPDATE texts SET title=?,source_meta_json=?,updated_at=? WHERE id=?', [String(next.title || ''), JSON.stringify(next.source_meta), new Date().toISOString(), id]);
      await r('DELETE FROM texts WHERE id=?', [fresh]);
      await x('COMMIT;');
    } catch (error) { await x('ROLLBACK;').catch(() => {}); await r('DELETE FROM texts WHERE id=?', [fresh]).catch(() => {}); throw error; }
  });
}

// B+C: a repeated local media import must not silently create another random text_key.
// The media SHA lives in the versioned provenance passport (either save path may own it),
// so this stays additive and requires no schema migration.
export async function findTextsByMediaSha(sha256) {
  const sha = String(sha256 || '').trim().toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sha)) return [];
  return q(
    `SELECT id, text_key, title, source_text
       FROM texts
      WHERE (json_valid(source_meta_json)
             AND lower(json_extract(source_meta_json, '$.source.audio.media.sha256')) = ?)
         OR (json_valid(table_model_meta_json)
             AND lower(json_extract(table_model_meta_json, '$.source.audio.media.sha256')) = ?)
      ORDER BY updated_at DESC`,
    [sha, sha]
  );
}

export async function deleteText(id) {
  await r('DELETE FROM texts WHERE id = ?', [id]);
}

export async function archiveText(id) {
  await r("UPDATE texts SET is_archived = 1, updated_at = ? WHERE id = ?",
    [new Date().toISOString(), id]);
}

export async function updateTextMeta(id, fields) {
  return updateText(id, fields);
}

export async function touchOpened(id) {
  await r("UPDATE texts SET last_opened_at = ? WHERE id = ?", [new Date().toISOString(), id]);
}

// ── shelves (BRR-P0-003 Reading Room collections) ────────────────────────────
// A shelf is a curated, ordered list of texts in one track (accessible|literary)
// with an editorial intro. Members reference texts by text_key (survives import).
// Contract/validation: db/premium/shelfMeta.js. Rides the bundle additively
// (library.json.shelves[]); slug is the stable, portable identity (upsert key).

// Browser-side import guard. shelfMeta.js is Node-only (CommonJS), so the
// browser import path (where untrusted/hand-merged bundles land) must enforce
// the contract's HARD errors itself. Keep in sync with db/premium/shelfMeta.js#
// validateShelf. SHELF_TRACKS mirrors db/premium/corpusMeta.js#TRACK.
const SHELF_TRACKS = ['accessible', 'literary'];
function _validateShelfForImport(sh) {
  if (!sh || typeof sh !== 'object') return { ok: false, error: 'shelf is not an object' };
  if (!String(sh.slug || '').trim()) return { ok: false, error: 'slug required (stable shelf id)' };
  if (!String(sh.title || '').trim()) return { ok: false, error: 'title required' };
  if (!SHELF_TRACKS.includes(sh.track)) return { ok: false, error: "track '" + sh.track + "' not in [" + SHELF_TRACKS.join(', ') + ']' };
  if (sh.items != null && !Array.isArray(sh.items)) return { ok: false, error: 'items must be an array' };
  return { ok: true };
}

function _shelfRowToObj(row) {
  let items = [];
  try { items = JSON.parse(row.items_json || '[]') || []; } catch (_) { items = []; }
  return {
    id: row.id,
    schema: row.schema_version || 1,
    slug: row.slug,
    title: row.title,
    track: row.track,
    era: row.era || null,
    genre: row.genre || null,
    editorial_intro: row.editorial_intro || null,
    items,
    order: (row.order_index != null ? row.order_index : null),
    // BRR-P0-008 — surface canon provenance so the Room's version gate
    // (library-ui autoImportCanon reads s.canon_version off getShelves()) and the
    // reconcile work. Nullable; absent on legacy/user shelves (migration 055).
    origin: (row.origin != null ? row.origin : null),
    canon_version: (row.canon_version != null ? row.canon_version : null),
  };
}

// Reader for the Reading Room surface (BRR-P0-002). Ordered by track then
// curatorial order. Defensive: returns [] if the table is somehow absent.
export async function getShelves() {
  let rows = [];
  // The table is created unconditionally by migration 054, so a rejection here
  // is a real DB error (worker down / follower mode / SQL fault), NOT an absent
  // table — log it so it is debuggable rather than silently swallowed.
  try { rows = await q('SELECT * FROM shelves ORDER BY track, COALESCE(order_index, 999999), title'); }
  catch (e) { try { console.warn('[shelves] getShelves read failed:', e); } catch (_) {} rows = []; }
  return rows.map(_shelfRowToObj);
}

export async function getShelfBySlug(slug) {
  const rows = await q('SELECT * FROM shelves WHERE slug = ? LIMIT 1', [String(slug || '')]);
  return rows.length ? _shelfRowToObj(rows[0]) : null;
}

// Programmatic create (curation / Studio / tests). `items` = [{text_key, order}].
export async function createShelf(data) {
  const d = data || {};
  if (!d.slug) throw new Error('createShelf: slug is required');
  if (!d.track) throw new Error('createShelf: track is required');
  const id = d.id || crypto.randomUUID();
  const now = new Date().toISOString();
  const items_json = JSON.stringify(Array.isArray(d.items) ? d.items : []);
  await r(
    `INSERT INTO shelves (id, slug, title, track, era, genre, editorial_intro, items_json, order_index, schema_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, String(d.slug), String(d.title == null ? '' : d.title), String(d.track),
     d.era ?? null, d.genre ?? null, d.editorial_intro ?? null,
     items_json, (d.order != null ? d.order : null), (d.schema || 1), now, now]
  );
  return id;
}

// BRR-P0-008 — marks a producer-published canon shelf (vs a user-curated one).
const CANON_ORIGIN = 'benyehuda-ingest';

// Upsert a shelf from a bundle object, keyed by slug. mode 'skip' leaves an
// existing shelf untouched; any other mode overwrites it (curated shelves are
// slug-stable, so re-import refreshes the curation). Returns 'inserted' |
// 'updated' | 'skipped'.
// BRR-P0-008 — a CANON shelf (origin='benyehuda-ingest') ALWAYS overwrites, even
// in mode='skip': a version bump must refresh canon membership (new chapters, work
// shelves) on an upgrading user. User-curated shelves (no origin) keep skip
// semantics so their hand-curation is never clobbered.
async function _upsertShelfFromBundle(sh, mode) {
  const slug = String((sh && sh.slug) || '').trim();
  if (!slug) return 'skipped';
  const isCanon = String((sh && sh.origin) || '') === CANON_ORIGIN;
  const effMode = (isCanon && mode === 'skip') ? 'overwrite' : mode;
  const existing = await q('SELECT id FROM shelves WHERE slug = ?', [slug]);
  const now = new Date().toISOString();
  const items_json = JSON.stringify(Array.isArray(sh.items) ? sh.items : []);
  const origin = (sh && sh.origin != null) ? String(sh.origin) : null;
  const canonVer = (sh && sh.canon_version != null && Number.isInteger(Number(sh.canon_version))) ? Number(sh.canon_version) : null;
  if (existing.length) {
    if (effMode === 'skip') return 'skipped';
    await r(
      `UPDATE shelves SET title=?, track=?, era=?, genre=?, editorial_intro=?, items_json=?, order_index=?, schema_version=?, origin=?, canon_version=?, updated_at=? WHERE slug=?`,
      [String(sh.title == null ? '' : sh.title), (sh.track ?? null), (sh.era ?? null), (sh.genre ?? null),
       (sh.editorial_intro ?? null), items_json, (sh.order != null ? sh.order : null), (sh.schema || 1), origin, canonVer, now, slug]
    );
    return 'updated';
  }
  await r(
    `INSERT INTO shelves (id, slug, title, track, era, genre, editorial_intro, items_json, order_index, schema_version, origin, canon_version, created_at, updated_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [crypto.randomUUID(), slug, String(sh.title == null ? '' : sh.title), (sh.track ?? null),
     (sh.era ?? null), (sh.genre ?? null), (sh.editorial_intro ?? null),
     items_json, (sh.order != null ? sh.order : null), (sh.schema || 1), origin, canonVer, now, now]
  );
  return 'inserted';
}

// Map OPFS shelf rows → bundle shelf objects (strip id/timestamps; keep the
// portable contract shape). Used by buildExport.
async function _exportShelves() {
  let rows = [];
  // Backup path: a swallowed error here would write shelves:[] into a bundle the
  // user is told is complete. The table always exists (migration 054), so log a
  // real failure so dropped curation is never silent/undebuggable.
  try { rows = await q('SELECT * FROM shelves ORDER BY track, COALESCE(order_index, 999999), title'); }
  catch (e) { try { console.warn('[shelves] _exportShelves read failed — shelves omitted from bundle:', e); } catch (_) {} rows = []; }
  return rows.map((row) => {
    let items = [];
    try { items = JSON.parse(row.items_json || '[]') || []; } catch (_) { items = []; }
    return {
      schema: row.schema_version || 1,
      slug: row.slug,
      title: row.title,
      track: row.track,
      era: row.era || null,
      genre: row.genre || null,
      editorial_intro: row.editorial_intro || null,
      items,
      order: (row.order_index != null ? row.order_index : null),
      // BRR-P0-008 — canon provenance round-trips so a re-exported bundle keeps the
      // version markers. Nullable; columns added in migration 055 (older rows → null).
      origin: (row.origin != null ? row.origin : null),
      canon_version: (row.canon_version != null ? row.canon_version : null),
    };
  });
}

// ── sentences ──────────────────────────────────────────────────────────────

async function _rawSentences(textId) {
  // Join the default audio asset (if any) so callers see audio_asset_key /
  // audio_tts_profile_json side-by-side with sentence text — matches the
  // shape that the server-side /api/library/texts/:id/sentences returns.
  return q(MATERIAL_SENTENCES_SQL, [textId]);
}

async function _sha256Hex(value) {
  const bytes = new TextEncoder().encode(String(value == null ? '' : value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest)).map((x) => x.toString(16).padStart(2, '0')).join('');
}

async function _niqqudBodyState(rows) {
  const body = _nakdanDerived.plainBody(rows);
  const source_hash = await _sha256Hex(body);
  const asserted = rows.some((row) => _nakdanDerived.hasAssertedNiqqud(row));
  const derived = !asserted && rows.length > 0 && rows.every((row) => {
    const d = _nakdanDerived.derivedOf(row);
    return !!(d && d.source_hash === source_hash && String(d.value || '').trim());
  });
  return { body, source_hash, state: asserted ? 'ASSERTED' : (derived ? 'DERIVED_CACHE' : 'NONE') };
}

export async function getSentences(textId) {
  return projectSentenceRows(await _rawSentences(textId));
}

async function projectSentenceRows(rows) {
  const state = await _niqqudBodyState(rows);
  return _nakdanDerived.applyProjection(rows, state.source_hash);
}

// Same projection as getSentences, with metadata/rows read under one worker
// lease and SQLite snapshot. No source, learner-state or progress mutation.
export async function getMaterialForOpen(textId) {
  const { material } = await _call('readMaterial', undefined, undefined, { textId });
  const state = await _niqqudBodyState(material.sentences);
  return { text: material.text, sentences: _nakdanDerived.applyProjection(material.sentences, state.source_hash) };
}

// Presentation/export only. Storage, backup rows and editing compare against getSentences().
export async function getStudySentences(textId) {
  const [text, sentences] = await Promise.all([getTextByIdLite(textId), getSentences(textId)]);
  const api = globalThis.BenYehudaLearningNiqqud;
  if (!text || !api) return sentences;
  try { return (await api.prepare({ text, sentences },undefined,{ waitForLayer:true })).sentences; } catch (_) { return sentences; }
}
const _studySentenceCache = new Map();
async function _studySentence(row) {
  if (!row?.text_id || !globalThis.BenYehudaLearningNiqqud) return row;
  try {
    const text = await getTextByIdLite(row.text_id), api = globalThis.BenYehudaLearningNiqqud;
    const workId = api.workId(text);
    if (!workId || !api.pinFor(text)) return row;
    const key = String(row.text_id) + ':' + String(text.updated_at || '');
    if (!_studySentenceCache.has(key)) {
      if (_studySentenceCache.size >= 4) _studySentenceCache.delete(_studySentenceCache.keys().next().value);
      const task = getStudySentences(row.text_id).then(rows => {
        if (!rows.some(value => value.translit_precomputed || value._learning_niqqud_source)) _studySentenceCache.delete(key);
        return new Map(rows.map(value => [String(value.id), value]));
      }).catch(error => { _studySentenceCache.delete(key); throw error; });
      _studySentenceCache.set(key, task);
    }
    const value = (await _studySentenceCache.get(key)).get(String(row.id));
    if (!value || value.he_plain !== row.he_plain || value.edit_meta_json !== row.edit_meta_json) return row;
    if ((value._learning_niqqud_source?.value ?? value.he_niqqud) !== row.he_niqqud) return row;
    return { ...row, ...value };
  } catch (_) { return row; }
}

// H2.4 owner-only request material. No fan-out at card-render time: the Room calls
// this only after the owner presses “Add niqqud”. ASSERTED covers both imported/
// verified he_niqqud and an explicit user edit; neither may reach the machine path.
export async function getNiqqudRequestForText(textId) {
  const rows = await _rawSentences(textId);
  const state = await _niqqudBodyState(rows);
  return { ...state, row_count: rows.length };
}

export async function saveDerivedNiqqud(textId, result) {
  const rows = await _rawSentences(textId);
  const current = await _niqqudBodyState(rows);
  if (current.state === 'ASSERTED') throw Object.assign(new Error('NIQQUD_ASSERTED_PROTECTED'), { code: 'NIQQUD_ASSERTED_PROTECTED' });
  if (!result || String(result.source_hash || '') !== current.source_hash) throw Object.assign(new Error('NAKDAN_SOURCE_CHANGED'), { code: 'NAKDAN_SOURCE_CHANGED' });
  const values = _nakdanDerived.splitLines(result.niqqud);
  if (values.length !== rows.length) throw Object.assign(new Error('NAKDAN_ROW_ALIGNMENT_FAILED'), { code: 'NAKDAN_ROW_ALIGNMENT_FAILED' });
  await x('BEGIN;');
  try {
    for (let i = 0; i < rows.length; i++) {
      const meta = _nakdanDerived.mergeDerivedMeta(rows[i], values[i], {
        provenance: result.niqqud_provenance,
        source_hash: current.source_hash,
        generated_at: result.generated_at,
        model_version: result.model_version,
      });
      await r('UPDATE sentences SET meta_json = ? WHERE id = ? AND text_id = ?', [meta, rows[i].id, textId]);
    }
    await r('UPDATE texts SET updated_at = ? WHERE id = ?', [new Date().toISOString(), textId]);
    await x('COMMIT;');
  } catch (error) {
    await x('ROLLBACK;').catch(() => {});
    throw error;
  }
  return { state: 'DERIVED_CACHE', source_hash: current.source_hash, rows_written: rows.length };
}

export async function clearDerivedNiqqud(textId) {
  await r(`UPDATE sentences
              SET meta_json = json_remove(meta_json, '$.niqqud_derived')
            WHERE text_id = ? AND meta_json IS NOT NULL AND json_valid(meta_json)
              AND json_type(meta_json, '$.niqqud_derived') IS NOT NULL`, [textId]);
}

// ── Phase D — pre-computed context morphology (Dicta) per sentence ────────
// Upsert one sentence's tokens. tokens is an array of per-word records; it is
// JSON-serialized here. model_version lets a Dicta upgrade invalidate/re-run.
export async function saveSentenceMorph(textId, sentenceId, modelVersion, tokens, provider) {
  if (!textId || !sentenceId) throw new Error('saveSentenceMorph: textId + sentenceId required');
  const tokensJson = JSON.stringify(Array.isArray(tokens) ? tokens : []);
  const now = new Date().toISOString();
  await r(
    `INSERT INTO sentence_morph (sentence_id, text_id, model_version, tokens_json, provider, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(sentence_id) DO UPDATE SET
       model_version = excluded.model_version,
       tokens_json   = excluded.tokens_json,
       provider      = excluded.provider,
       updated_at    = excluded.updated_at`,
    [String(sentenceId), String(textId), String(modelVersion || ''), tokensJson, provider || null, now, now]
  );
}

// Ф4 · Д8-К4 v2: a corpus work's Dicta facts from the server file (provider 'corpus-dicta') — only where the sentence has
// no parse yet: the learner's own parse and a parse that came inside a published snapshot are never overwritten.
export async function saveSentenceMorphIfAbsent(textId, sentenceId, modelVersion, tokens, provider) {
  if (!textId || !sentenceId) throw new Error('saveSentenceMorphIfAbsent: textId + sentenceId required');
  const now = new Date().toISOString();
  await r(
    `INSERT INTO sentence_morph (sentence_id, text_id, model_version, tokens_json, provider, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(sentence_id) DO NOTHING`,
    [String(sentenceId), String(textId), String(modelVersion || ''), JSON.stringify(Array.isArray(tokens) ? tokens : []), provider || null, now, now]
  );
}

// All stored morphology for a text, keyed by sentence_id (tokens parsed).
export async function getSentenceMorphForText(textId) {
  if (!textId) return {};
  const rows = await q(`SELECT sentence_id, model_version, tokens_json, provider FROM sentence_morph WHERE text_id = ?`, [String(textId)]);
  const out = {};
  for (const row of (rows || [])) {
    let tokens = [];
    try { tokens = JSON.parse(row.tokens_json || '[]'); } catch (_) { tokens = []; }
    out[String(row.sentence_id)] = { model_version: row.model_version, tokens, provider: row.provider || 'dicta-morph' };
  }
  return out;
}

// ── Ф4 · Д8-К — the device's Dicta lexicon (migration 055; DictaLexicon.refresh folds sentence_morph into it) ──
// Rows of sentence_morph not folded yet (by rowid; an upsert keeps a row's rowid). Д8-К4 v2 (Р1-А): a corpus work's
// facts ('corpus-dicta') key words only at their place (Д10) — never the device lexicon, which keys a spelling for good in
// the learner's own texts too.
export async function listSentenceMorphSince(lastRowid, limit) {
  return q(`SELECT rowid AS rid, tokens_json FROM sentence_morph WHERE rowid > ? AND (provider IS NULL OR provider != 'corpus-dicta') ORDER BY rowid LIMIT ?`,
    [Number(lastRowid) || 0, Math.max(1, Math.min(5000, Number(limit) || 1500))]);
}
export async function getDictaLexiconRows() {
  return q(`SELECT skeleton, lemma, pos, cls, prefix, niqqud, n, alt_n, no_lemma FROM dicta_lexicon`, []);
}
export async function getDictaLexiconState() {
  const rows = await q(`SELECT last_morph_rowid FROM dicta_lexicon_state WHERE id = 1`, []);
  return { lastRowid: rows && rows[0] ? Number(rows[0].last_morph_rowid) || 0 : 0 };
}
// rows: DictaLexicon.toRow(entry)[]. Append-only: on conflict only the counters move (lemma/pos/cls/prefix stay first).
// NO explicit transaction: this runs in the background on every page, and a BEGIN here would swallow (or fail) a
// learner's concurrent write (setWordStatus) — each 200-row statement is atomic by itself, and folding a page twice only
// raises the counters (the reading of a spelling never changes), so a partial page is harmless.
export async function saveDictaLexicon(rows, lastRowid) {
  const now = new Date().toISOString();
  const list = Array.isArray(rows) ? rows : [];
  for (let i = 0; i < list.length; i += 200) {
    const chunk = list.slice(i, i + 200);
    const params = [];
    chunk.forEach((e) => params.push(String(e.skeleton), String(e.lemma || ''), String(e.pos || ''), String(e.cls || 'content'), String(e.prefix || ''),
      String(e.niqqud || ''), Number(e.n) || 0, Number(e.alt_n) || 0, e.no_lemma ? 1 : 0, now, now));
    await r(`INSERT INTO dicta_lexicon (skeleton, lemma, pos, cls, prefix, niqqud, n, alt_n, no_lemma, first_at, updated_at)
             VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?)').join(',')}
             ON CONFLICT(skeleton) DO UPDATE SET n = excluded.n, alt_n = excluded.alt_n, updated_at = excluded.updated_at`, params);
  }
  await r(`INSERT INTO dicta_lexicon_state (id, last_morph_rowid, updated_at) VALUES (1, ?, ?)
           ON CONFLICT(id) DO UPDATE SET last_morph_rowid = excluded.last_morph_rowid, updated_at = excluded.updated_at`, [Number(lastRowid) || 0, now]);
}

// One sentence's stored morphology (parsed tokens) or null.
export async function getSentenceMorph(sentenceId) {
  if (!sentenceId) return null;
  const rows = await q(`SELECT model_version, tokens_json FROM sentence_morph WHERE sentence_id = ?`, [String(sentenceId)]);
  if (!rows || !rows[0]) return null;
  let tokens = [];
  try { tokens = JSON.parse(rows[0].tokens_json || '[]'); } catch (_) { tokens = []; }
  return { model_version: rows[0].model_version, tokens };
}

// Coverage: how many of a text's sentences already have morphology for a model.
export async function getSentenceMorphCoverage(textId, modelVersion) {
  if (!textId) return { total: 0, enriched: 0 };
  const totalRows = await q(`SELECT COUNT(*) AS n FROM sentences WHERE text_id = ?`, [String(textId)]);
  const total = (totalRows && totalRows[0]) ? Number(totalRows[0].n) || 0 : 0;
  const encRows = modelVersion
    ? await q(`SELECT COUNT(*) AS n FROM sentence_morph WHERE text_id = ? AND model_version = ?`, [String(textId), String(modelVersion)])
    : await q(`SELECT COUNT(*) AS n FROM sentence_morph WHERE text_id = ?`, [String(textId)]);
  const enriched = (encRows && encRows[0]) ? Number(encRows[0].n) || 0 : 0;
  return { total, enriched };
}

export async function deleteSentenceMorphForText(textId) {
  if (!textId) return;
  await r(`DELETE FROM sentence_morph WHERE text_id = ?`, [String(textId)]);
}

// Coverage for ALL texts in ONE round-trip (library badge). Returns
// { textId: { total, enriched } }. enriched counts rows for the given model.
export async function getSentenceMorphCoverageBatch(modelVersion, textIds) {
  const limited = Array.isArray(textIds);
  const args = limited ? [JSON.stringify(textIds)] : [];
  const predicate = 'text_id IN (SELECT value FROM json_each(?))';
  const out = {};
  const totals = await q(`SELECT text_id, COUNT(*) AS n FROM sentences ${limited ? 'WHERE ' + predicate : ''} GROUP BY text_id`, args);
  for (const row of (totals || [])) out[String(row.text_id)] = { total: Number(row.n) || 0, enriched: 0 };
  const enc = modelVersion
    ? await q(`SELECT text_id, COUNT(*) AS n FROM sentence_morph WHERE model_version = ? GROUP BY text_id`, [String(modelVersion)])
    : await q(`SELECT text_id, COUNT(*) AS n FROM sentence_morph ${limited ? 'WHERE ' + predicate : ''} GROUP BY text_id`, args);
  for (const row of (enc || [])) { const k = String(row.text_id); if (!out[k]) out[k] = { total: 0, enriched: 0 }; out[k].enriched = Number(row.n) || 0; }
  return out;
}

// ── ② — Pealim conjugation/declension paradigms, cached per lemma ─────────
// binyan is '' for nominals (PK needs NOT NULL). paradigm is the provider's
// raw slot→form envelope; JSON-serialized here. model_version invalidates on a
// provider/parser upgrade.
export async function saveLemmaInflection(lemma, binyan, pos, kind, modelVersion, paradigm, source, pealimId) {
  if (!lemma) throw new Error('saveLemmaInflection: lemma required');
  const json = JSON.stringify(paradigm || {});
  const now = new Date().toISOString();
  await r(
    `INSERT INTO lemma_inflection (lemma, binyan, model_version, pos, kind, paradigm_json, source, pealim_id, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(lemma, binyan, model_version) DO UPDATE SET
       pos           = excluded.pos,
       kind          = excluded.kind,
       paradigm_json = excluded.paradigm_json,
       source        = excluded.source,
       pealim_id     = excluded.pealim_id,
       updated_at    = excluded.updated_at`,
    [String(lemma), String(binyan || ''), String(modelVersion || ''), pos || null, kind || null, json, source || null, pealimId || null, now, now]
  );
}

// One lemma's paradigm (parsed) for a model, or null. binyan '' for nominals.
export async function getLemmaInflection(lemma, binyan, modelVersion) {
  if (!lemma) return null;
  const rows = await q(
    `SELECT paradigm_json, pos, kind, source FROM lemma_inflection WHERE lemma = ? AND binyan = ? AND model_version = ?`,
    [String(lemma), String(binyan || ''), String(modelVersion || '')]
  );
  if (!rows || !rows[0]) return null;
  let paradigm = null;
  try { paradigm = JSON.parse(rows[0].paradigm_json || 'null'); } catch (_) { paradigm = null; }
  return paradigm;
}

// Which of the given (lemma, binyan) keys already have a paradigm for a model.
// Returns a Set of "lemma binyan" keys — used to skip already-cached lemmas
// in the batch enrichment pass.
export async function getLemmaInflectionKeys(modelVersion) {
  const rows = await q(`SELECT lemma, binyan FROM lemma_inflection WHERE model_version = ?`, [String(modelVersion || '')]);
  const set = new Set();
  for (const row of (rows || [])) set.add(String(row.lemma) + ' ' + String(row.binyan || ''));
  return set;
}

export async function deleteLemmaInflectionForModel(modelVersion) {
  await r(`DELETE FROM lemma_inflection WHERE model_version = ?`, [String(modelVersion || '')]);
}

// Bulk-insert many paradigms in chunked transactions — for the offline Pealim
// dictionary import (Phase 2). rows: [{ lemma, binyan, modelVersion, pos, kind,
// paradigm, source, pealimId }]. ON CONFLICT upsert (idempotent re-import).
export async function bulkSaveLemmaInflections(rows, opts) {
  const list = Array.isArray(rows) ? rows : [];
  const chunk = (opts && opts.chunk) || 500;
  const now = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < list.length; i += chunk) {
    const slice = list.slice(i, i + chunk);
    await x('BEGIN;');
    try {
      for (const row of slice) {
        if (!row || !row.lemma) continue;
        await r(
          `INSERT INTO lemma_inflection (lemma, binyan, model_version, pos, kind, paradigm_json, source, pealim_id, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(lemma, binyan, model_version) DO UPDATE SET
             pos=excluded.pos, kind=excluded.kind, paradigm_json=excluded.paradigm_json,
             source=excluded.source, pealim_id=excluded.pealim_id, updated_at=excluded.updated_at`,
          [String(row.lemma), String(row.binyan || ''), String(row.modelVersion || ''), row.pos || null, row.kind || null,
           JSON.stringify(row.paradigm || {}), row.source || null, row.pealimId || null, now, now]
        );
        written++;
      }
      await x('COMMIT;');
    } catch (e) { await x('ROLLBACK;').catch(() => {}); throw e; }
    if (opts && typeof opts.onProgress === 'function') { try { opts.onProgress(Math.min(i + chunk, list.length), list.length); } catch (_) {} }
  }
  return written;
}

// A part of a study book keeps the rows of the server's edition: notes, bookmarks and the place go by the number of the
// row (O-219). The text of a row may be changed; a superfluous or a lost row is for «Исправить урок».
async function _assertRowsMayChange(textId) {
  if (!(await q("SELECT 1 FROM texts WHERE id=? AND text_key LIKE 'studybook:%'", [textId])).length) return;
  const e = new Error('STUDY_ROWS_FIXED');
  e.code = 'STUDY_ROWS_FIXED';
  throw e;
}

async function _assertLegacySentenceWriter(textId) {
  // L3a.3 do-no-harm guard. A promoted material owns its immutable table canon;
  // typed sentence CRUD is no longer allowed to mutate the compatibility projection.
  // The revision repository projects with parameterized raw SQL inside its own transaction.
  const schema = await q("SELECT name FROM sqlite_master WHERE type='table' AND name='studio_learning_materials'");
  if (!schema.length) return;
  const promoted = await q('SELECT material_id FROM studio_learning_materials WHERE text_id=? LIMIT 1', [textId]);
  if (promoted.length) {
    const e = new Error('MATERIAL_REVISION_REQUIRED');
    e.code = 'MATERIAL_REVISION_REQUIRED';
    throw e;
  }
}

export async function addSentence(textId, data) {
  if (!textId) throw new Error('addSentence: textId is required');
  if (!data || !data.id) throw new Error('addSentence: data.id is required');
  await _assertRowsMayChange(textId);
  await _assertLegacySentenceWriter(textId);
  const { id, he_plain, he_niqqud, translit, translit_ru, ru, meta_json, edit_meta_json,
          translation_provider, translation_meta_json } = data;
  const toStr = (v) => (v == null ? '' : String(v));
  const toJson = (v) => {
    if (v == null) return null;
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch (_) { return null; }
  };
  const maxRow = await q(
    'SELECT COALESCE(MAX(order_index), -1) AS m FROM sentences WHERE text_id = ?', [textId]);
  const order = (maxRow[0]?.m ?? -1) + 1;
  const now = new Date().toISOString();
  await r(
    // E1: провенанс перевода (translation_provider/translation_meta_json) — колонки
    // мигр. 017; до сих пор их писал ТОЛЬКО updateSentence, поэтому импорт всегда
    // рождал строки без провенанса. Аддитивно: отсутствующие поля → NULL.
    // he_norm / row_hash сознательно НЕ пишутся — производные от he_plain.
    `INSERT INTO sentences (id, text_id, order_index, he_plain, he_niqqud, translit, translit_ru,
       ru, meta_json, edit_meta_json, translation_provider, translation_meta_json, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, textId, order,
     toStr(he_plain), toStr(he_niqqud), toStr(translit),
     translit_ru == null ? null : String(translit_ru),
     toStr(ru), toJson(meta_json), toJson(edit_meta_json),
     translation_provider == null ? null : String(translation_provider),
     toJson(translation_meta_json), now]
  );
  await clearDerivedNiqqud(textId);
  await _touchTextUpdatedAt(textId);
}

// Studio large-card save: the caller owns BEGIN/COMMIT so text + rows + media binding remain
// one atomic local operation. Unlike calling addSentence N times, this performs the promoted-
// material guard, MAX(order_index), derived-niqqud clear and text touch once per logical batch.
export async function addSentences(textId, rows, opts) {
  if (!textId) throw new Error('addSentences: textId is required');
  const list = Array.isArray(rows) ? rows : [];
  await _assertLegacySentenceWriter(textId);
  const maxRow = await q(
    'SELECT COALESCE(MAX(order_index), -1) AS m FROM sentences WHERE text_id = ?', [textId]);
  const startOrder = (maxRow[0]?.m ?? -1) + 1;
  const now = new Date().toISOString();
  const onProgress = opts && typeof opts.onProgress === 'function' ? opts.onProgress : null;
  const toStr = (v) => (v == null ? '' : String(v));
  const toJson = (v) => {
    if (v == null) return null;
    if (typeof v === 'string') return v;
    try { return JSON.stringify(v); } catch (_) { return null; }
  };
  let written = 0;
  // 50 × 13 = 650 parameters, below even SQLite's conservative 999 limit.
  // Values stay bound; only placeholder groups are composed into SQL.
  for (let offset = 0; offset < list.length; offset += 50) {
    const chunk = list.slice(offset, offset + 50), values = [];
    for (let i = 0; i < chunk.length; i++) {
      const data = chunk[i];
      if (!data || !data.id) throw new Error(`addSentences: rows[${offset + i}].id is required`);
      const { id, he_plain, he_niqqud, translit, translit_ru, ru, meta_json, edit_meta_json,
              translation_provider, translation_meta_json } = data;
      values.push(id, textId, startOrder + offset + i,
        toStr(he_plain), toStr(he_niqqud), toStr(translit),
        translit_ru == null ? null : String(translit_ru),
        toStr(ru), toJson(meta_json), toJson(edit_meta_json),
        translation_provider == null ? null : String(translation_provider),
        toJson(translation_meta_json), now);
    }
    await r(
      `INSERT INTO sentences (id, text_id, order_index, he_plain, he_niqqud, translit, translit_ru,
         ru, meta_json, edit_meta_json, translation_provider, translation_meta_json, created_at)
       VALUES ` + chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?)').join(','), values
    );
    written += chunk.length;
    if (onProgress) { try { onProgress(written, list.length); } catch (_) {} }
  }
  if (written) {
    await clearDerivedNiqqud(textId);
    await _touchTextUpdatedAt(textId);
  }
  return written;
}

// PAS-B0.5 (критика wf_7f300c39): мутация рядов ОБЯЗАНА бампать texts.updated_at —
// UP-ветка cloud-sync сравнивает именно его (srvAt >= t.updated_at → upSkipped), без
// бампа облачная копия текста устаревала НАВСЕГДА после первого аплоада.
async function _touchTextUpdatedAt(textId) {
  try {
    await r('UPDATE texts SET updated_at = ? WHERE id = ?', [new Date().toISOString(), textId]);
  } catch (_) {}
}

export async function updateSentence(textId, sentenceId, fields) {
  await _assertLegacySentenceWriter(textId);
  const allowed = ['he_plain', 'he_niqqud', 'translit', 'translit_ru', 'ru',
                   'meta_json', 'edit_meta_json', 'translation_provider', 'translation_meta_json'];
  const entries = Object.entries(fields).filter(([k]) => allowed.includes(k));
  if (!entries.length) return;
  const sets = entries.map(([k]) => `${k} = ?`).join(', ');
  const vals = entries.map(([, v]) => v);
  await r(`UPDATE sentences SET ${sets} WHERE id = ? AND text_id = ?`,
    [...vals, sentenceId, textId]);
  // Body edits invalidate the whole-text hash; asserted niqqud edits additionally
  // establish a higher-authority user layer. In either case stale machine data is
  // physically removed, not merely hidden by the read projection.
  if (entries.some(([key]) => key === 'he_plain' || key === 'he_niqqud')) {
    await clearDerivedNiqqud(textId);
  }
  await _touchTextUpdatedAt(textId);
}

export async function deleteSentence(textId, sentenceId) {
  await _assertRowsMayChange(textId);
  await _assertLegacySentenceWriter(textId);
  await r('DELETE FROM sentences WHERE id = ? AND text_id = ?', [sentenceId, textId]);
  await clearDerivedNiqqud(textId);
  await _touchTextUpdatedAt(textId);
}

export async function resetSentence(textId, sentenceId) {
  await _assertLegacySentenceWriter(textId);
  // Reset: clear edit_meta_json so original values from meta_json are used
  await r(`UPDATE sentences SET edit_meta_json = NULL WHERE id = ? AND text_id = ?`,
    [sentenceId, textId]);
  await _touchTextUpdatedAt(textId);
}

export async function reorderSentences(textId, orderedIds) {
  await _assertRowsMayChange(textId);
  await _assertLegacySentenceWriter(textId);
  // sentences has UNIQUE(text_id, order_index) — naive sequential updates
  // cause UNIQUE conflicts mid-loop (e.g. row A→2 collides with row B already at 2).
  // Two-pass solution: first push every row of this text into a non-conflicting
  // negative range, then assign final positions. Both passes run in one transaction.
  await x('BEGIN;');
  try {
    // Pass 1: park all current rows at -(order_index + 1) → guaranteed negative & unique
    // (assuming current order_indexes are >= 0, which our schema enforces in practice).
    await r(
      'UPDATE sentences SET order_index = -(order_index + 1) WHERE text_id = ?',
      [textId]
    );
    // Pass 2: assign final positions 0..N-1.
    for (let i = 0; i < orderedIds.length; i++) {
      await r(
        'UPDATE sentences SET order_index = ? WHERE id = ? AND text_id = ?',
        [i, orderedIds[i], textId]
      );
    }
    await x('COMMIT;');
  } catch (e) {
    await x('ROLLBACK;').catch(() => {});
    throw e;
  }
  await clearDerivedNiqqud(textId);
  await _touchTextUpdatedAt(textId);   // PAS-B0.5 — реордер = правка текста для LWW-синка
}

// Niqqud/diacritic-insensitive search normalization: strip Hebrew niqqud +
// cantillation + bidi/format marks so a VOCALIZED query (שֶׁלְּהַחֲלִים) matches the
// niqqud-free stored forms (sentences.he_plain, notes_v2 body_json.word). Latin/
// Cyrillic pass through unchanged (no niqqud to strip).
function _searchNrm(s) {
  return String(s == null ? "" : s).normalize("NFC")
    .replace(/[֑-ׇ]/g, "").replace(/[‌-‏‪-‮⁦-⁩﻿]/g, "").trim();
}

export async function searchSentences(queryStr, limit = 20) {
  const norm = _searchNrm(queryStr);
  if (!norm) return [];
  const like = `%${norm}%`;
  // Match against the niqqud-free he_plain (+ ru/translit); the stripped query
  // makes a vocalized Hebrew search hit too (he_niqqud match is now redundant).
  return q(
    `SELECT s.*, t.title AS text_title FROM sentences s
     JOIN texts t ON s.text_id = t.id
     WHERE t.is_archived = 0 AND (s.he_plain LIKE ? OR s.ru LIKE ? OR s.translit LIKE ?)
     ORDER BY t.last_opened_at DESC NULLS LAST LIMIT ?`,
    [like, like, like, limit]
  );
}

// ── notes ──────────────────────────────────────────────────────────────────
//
// Direction 9 Phase 9.1.B: notes API rewritten to operate against the
// new polymorphic notes_v2 table (migrations 021–025). Backwards-compat
// signatures preserved — `upsertNote(textId, sentenceId, note)`,
// `listNotes(textId)`, `deleteNote(textId, sentenceId)`, `searchNotes(q)`
// continue to work as before for callers that haven't been updated to
// the polymorphic API. Sentence-bound free notes are the most common
// case (and the only kind that survives ZIP-bundle export to Android v2),
// so the legacy contract is the default flow.
//
// New callers (Phase 9.1.C UI revamp, Phase 9.2 audio anchoring, etc.)
// should prefer the polymorphic helpers below: createNote / updateNote /
// listNotesByTarget / etc.

const _NOTE_TYPES = new Set([
  'free', 'word_study', 'grammar_rule', 'translation_discrepancy', 'pronunciation_note'
]);
const _TARGET_KINDS = new Set([
  'sentence', 'word', 'root', 'binyan', 'text', 'note', 'free'
]);

function _validateNoteType(t) {
  if (!_NOTE_TYPES.has(t)) throw new Error('invalid note_type: ' + t);
}
function _validateTargetKind(k) {
  if (!_TARGET_KINDS.has(k)) throw new Error('invalid target_kind: ' + k);
}

// Body builder — given a note_type + raw content (string for free notes,
// object for templated notes), return the JSON-encoded body_json that
// satisfies the migration 021 CHECK constraint.
function _buildBodyJson(noteType, content) {
  if (noteType === 'free') {
    // Legacy + default. Content is plaintext markdown.
    return JSON.stringify({ markdown: typeof content === 'string' ? content : String(content ?? '') });
  }
  // Templated notes (word_study, grammar_rule, etc.) — content must be
  // a typed object matching the template schema. Validation lives in
  // the UI / template layer; here we just JSON-encode.
  if (typeof content === 'string') {
    // Caller passed pre-encoded JSON — accept verbatim if it parses.
    try {
      JSON.parse(content);
      return content;
    } catch (_) {
      throw new Error('templated note content must be a JSON-encoded object');
    }
  }
  if (typeof content !== 'object' || content === null) {
    throw new Error('templated note content must be an object');
  }
  return JSON.stringify(content);
}

// ── Backwards-compat API (sentence-bound free notes) ─────────────────────

// Returns the legacy shape via the sentence_notes VIEW so any caller that
// expects {id, text_id, sentence_id, note, created_at, updated_at}
// continues to work. Polymorphic-aware callers should use
// listNotesByTarget / listAllNotesForText below.
export async function listNotes(textId) {
  // Direct query against notes_v2 (not the legacy sentence_notes VIEW) so
  // Phase 9.2 audio_anchor_ms reaches the caller. Same legacy column shape
  // otherwise (id / text_id / sentence_id / note / created_at / updated_at).
  return q(
    `SELECT id,
            text_id,
            target_id AS sentence_id,
            COALESCE(json_extract(body_json, '$.markdown'), '') AS note,
            audio_anchor_ms,
            created_at,
            updated_at
       FROM notes_v2
      WHERE text_id = ? AND target_kind = 'sentence' AND note_type = 'free'
      ORDER BY updated_at DESC`,
    [textId]
  );
}

// Upsert a sentence-bound free note. Same legacy semantics: one note per
// (text_id, sentence_id) pair; passing a new body replaces the old.
// Returns the row in the legacy {id, text_id, sentence_id, note, ...} shape.
// A part of a study book is read on several devices: its notes, bookmarks and place go to the server too.
function _studyTouched(textId, row) { if (textId != null) globalThis.StudyBooks?.touched(textId, row); }

export async function upsertNote(textId, sentenceId, note) {
  const now = new Date().toISOString();
  const proposed = _buildBodyJson('free', note);
  // Find existing sentence-bound free note for this (text_id, sentence_id).
  const existing = await q(
    `SELECT id, body_json FROM notes_v2
      WHERE text_id = ? AND target_kind = 'sentence'
        AND target_id = ? AND note_type = 'free'`,
    [textId, sentenceId]
  );

  if (existing.length > 0) {
    // UPDATE — preserves note id + created_at; refreshes body + updated_at.
    const existingId = existing[0].id;
    const prevBody = existing[0].body_json;
    const changed = proposed !== prevBody;
    await r(
      `UPDATE notes_v2
          SET body_json = ?, updated_at = ?
        WHERE id = ?`,
      [proposed, now, existingId]
    );
    if (changed) {
      // Snapshot new body as v_{MAX+1} — same semantics as updateNote().
      try {
        const nextVer = await _appendNoteVersion(existingId, proposed);
        await _trimNoteVersions(existingId, 50);
        await _stampVersionDiffSummary(existingId, nextVer, prevBody, proposed);
      } catch (_) { /* non-fatal */ }
    }
  } else {
    // INSERT — new sentence-bound free note.
    const id = crypto.randomUUID();
    await r(
      `INSERT INTO notes_v2 (id, target_kind, target_id, text_id, note_type,
                              title, body_json, created_at, updated_at)
       VALUES (?, 'sentence', ?, ?, 'free', '', ?, ?, ?)`,
      [id, sentenceId, textId, proposed, now, now]
    );
    // Seed v1 = body at first save.
    try {
      await _appendNoteVersion(id, proposed);
      await _stampVersionDiffSummary(id, 1, '', proposed);
    } catch (_) { /* non-fatal */ }
  }

  _studyTouched(textId);
  // Read back via the VIEW so the caller gets the legacy shape.
  const rows = await q(
    `SELECT * FROM sentence_notes WHERE text_id = ? AND sentence_id = ?`,
    [textId, sentenceId]
  );
  return rows[0] ?? null;
}

export async function deleteNote(textId, sentenceId) {
  // Delete the sentence-bound free note specifically — leave any other
  // polymorphic notes about this sentence (e.g. pronunciation_note) intact.
  await r(
    `DELETE FROM notes_v2
      WHERE text_id = ? AND target_kind = 'sentence'
        AND target_id = ? AND note_type = 'free'`,
    [textId, sentenceId]
  );
  _studyTouched(textId);
}

// Backwards-compat: searches sentence-bound free notes (the legacy domain).
// New polymorphic search lives in searchAllNotes() below.
export async function searchNotes(queryStr, limit = 20) {
  if (!queryStr || !queryStr.trim()) return [];
  const like = `%${queryStr.trim()}%`;
  return q(
    `SELECT n.*, t.title AS text_title, s.he_plain, s.ru
       FROM sentence_notes n
       JOIN texts t      ON n.text_id = t.id
       JOIN sentences s  ON n.sentence_id = s.id
      WHERE n.note LIKE ?
      ORDER BY n.updated_at DESC
      LIMIT ?`,
    [like, limit]
  );
}

// ── Polymorphic notes API (Phase 9.1.B) ──────────────────────────────────

// Insert a new note with arbitrary target_kind + note_type + body.
// Returns the inserted row from notes_v2.
//
// Caller passes:
//   { target_kind, target_id?, text_id?, note_type, title?, body,
//     audio_anchor_ms?, audio_asset_key? }
// where `body` is a string (free) or object (templated) — see _buildBodyJson.
//
// `target_id` semantics by kind:
//   sentence → sentence row id
//   word     → "<sentence_id>:<word_offset>" (or just sentence_id with
//              word offset in body_json — application convention)
//   root     → 3-letter Hebrew root string ('שלם')
//   binyan   → one of the 7 patterns
//   text     → text id (mirrors text_id)
//   note     → another note's id
//   free     → null
export async function createNote(opts) {
  const o = opts || {};
  _validateTargetKind(o.target_kind);
  _validateNoteType(o.note_type || 'free');

  const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'n-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const now = new Date().toISOString();
  const targetKind = o.target_kind;
  const noteType   = o.note_type || 'free';
  const targetId   = (targetKind === 'free') ? null : (o.target_id ?? null);
  // text_id: explicit when given, else derive from sentence target if FK
  // makes sense, else null (root/binyan/free are not bound to a text).
  let textId = o.text_id ?? null;
  if (!textId && targetKind === 'sentence' && targetId) {
    const ref = await q('SELECT text_id FROM sentences WHERE id = ?', [targetId]);
    textId = (ref[0] && ref[0].text_id) || null;
  }
  if (!textId && targetKind === 'text' && targetId) {
    textId = targetId;
  }

  const bodyJson = _buildBodyJson(noteType, o.body ?? '');
  const title    = String(o.title || '');

  await r(
    `INSERT INTO notes_v2
       (id, target_kind, target_id, text_id, note_type, title, body_json,
        audio_anchor_ms, audio_asset_key, srs_card_id,
        created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, targetKind, targetId, textId, noteType, title, bodyJson,
      Number.isFinite(o.audio_anchor_ms) ? Math.max(0, Math.round(o.audio_anchor_ms)) : null,
      o.audio_asset_key ?? null,
      o.srs_card_id ?? null,
      now, now,
    ]
  );

  // Seed v1 = body at creation so the history sidebar shows a meaningful
  // entry on the very first save (matches user mental model: vN = body
  // after N-th save).
  try {
    await _appendNoteVersion(id, bodyJson);
    await _stampVersionDiffSummary(id, 1, '', bodyJson);
  } catch (_) { /* non-fatal — history will pick up on next save */ }

  _studyTouched(textId);
  const rows = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  return rows[0] ?? null;
}

// Update an existing polymorphic note. Only mutates the fields explicitly
// provided in `patch`; others are preserved. Body changes also create a
// note_versions row (versioning M5) before the update so history is kept.
//
// Retention: keep the most recent 50 versions per note (D6, FIFO).
export async function updateNote(id, patch) {
  if (!id) throw new Error('updateNote: id is required');
  const p = patch || {};
  const existing = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  const cur = existing[0];
  if (!cur) throw new Error('updateNote: note not found ' + id);

  // If body is being changed, snapshot the previous body_json into
  // note_versions before the update fires. Skip if body is unchanged or
  // not provided.
  let nextBodyJson = cur.body_json;
  if (Object.prototype.hasOwnProperty.call(p, 'body')) {
    const proposed = _buildBodyJson(p.note_type || cur.note_type, p.body);
    if (proposed !== cur.body_json) {
      // Snapshot the NEW body — v_N = body after N-th save.
      const nextVer = await _appendNoteVersion(id, proposed);
      nextBodyJson = proposed;
      await _trimNoteVersions(id, 50);
      await _stampVersionDiffSummary(id, nextVer, cur.body_json, proposed);
    }
  }

  // Build dynamic UPDATE — only the fields the caller provided.
  const fields = [];
  const values = [];
  function set(col, val) { fields.push(col + ' = ?'); values.push(val); }
  if (Object.prototype.hasOwnProperty.call(p, 'title'))           set('title', String(p.title || ''));
  if (Object.prototype.hasOwnProperty.call(p, 'note_type')) {
    _validateNoteType(p.note_type);
    set('note_type', p.note_type);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'target_kind')) {
    _validateTargetKind(p.target_kind);
    set('target_kind', p.target_kind);
  }
  if (Object.prototype.hasOwnProperty.call(p, 'target_id'))       set('target_id', p.target_id ?? null);
  if (Object.prototype.hasOwnProperty.call(p, 'text_id'))         set('text_id', p.text_id ?? null);
  if (Object.prototype.hasOwnProperty.call(p, 'audio_anchor_ms')) set('audio_anchor_ms',
    Number.isFinite(p.audio_anchor_ms) ? Math.max(0, Math.round(p.audio_anchor_ms)) : null);
  if (Object.prototype.hasOwnProperty.call(p, 'audio_asset_key')) set('audio_asset_key', p.audio_asset_key ?? null);
  if (Object.prototype.hasOwnProperty.call(p, 'srs_card_id'))     set('srs_card_id', p.srs_card_id ?? null);
  // Provenance (Stage 3 / Concept A): a user-initiated BODY edit marks the note
  // as touched so regeneration (refreshCanonicalNoteBody) never clobbers it — the
  // R1 invariant «правки не затираются» — and the provenance badge flips from
  // «✨ авто» to the user's own. Metadata-only updates (audio anchor, srs link)
  // do NOT flip it (body unchanged). An explicit patch.user_touched wins.
  // refreshCanonicalNoteBody uses raw SQL (not updateNote) so autogen never trips this.
  if (Object.prototype.hasOwnProperty.call(p, 'user_touched')) {
    set('user_touched', p.user_touched ? 1 : 0);
  } else if (nextBodyJson !== cur.body_json) {
    set('user_touched', 1);
  }
  // body_json change always lands last so the trigger sees a real update.
  if (nextBodyJson !== cur.body_json) set('body_json', nextBodyJson);
  // Always bump updated_at — the trigger handles it but explicit avoids
  // depending on trigger semantics for callers that want a known value.
  set('updated_at', new Date().toISOString());
  values.push(id);

  if (fields.length === 1) {
    // Only updated_at would change — caller asked for nothing meaningful.
    return cur;
  }
  await r(
    `UPDATE notes_v2 SET ${fields.join(', ')} WHERE id = ?`,
    values
  );
  _studyTouched(cur.text_id);
  const rows = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  return rows[0] ?? null;
}

// Phase 9.3.5 R3 — explicit note-type conversion. The UI never silently
// flips note_type; it always routes through this entry point. We snapshot
// the current body_json as a new note_versions row so the pre-convert
// shape is preserved in history, then write a blank body for the new
// type (free → empty markdown; templated → empty body object). target_*
// stays the same — convert changes content shape, not anchoring.
//
// SRS card linkage (srs_card_id) is intentionally preserved: the card
// stays back-pointable but the UI surfaces a warn banner so the user
// can re-create it manually if the new type warrants a different card
// shape (R3 spec — never destructive auto-action).
export async function convertNoteType(id, newType) {
  if (!id) throw new Error('convertNoteType: id is required');
  _validateNoteType(newType);
  const existing = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  const cur = existing[0];
  if (!cur) throw new Error('convertNoteType: note not found ' + id);
  if (cur.note_type === newType) return cur; // no-op

  const nextVer = await _appendNoteVersion(id, cur.body_json);
  await _trimNoteVersions(id, 50);
  try { await _stampVersionDiffSummary(id, nextVer, null, cur.body_json); } catch (_) {}

  const blank = newType === 'free'
    ? JSON.stringify({ kind: 'free', markdown: '' })
    : JSON.stringify({ kind: newType });

  // R2.2 — drop the linked SRS card if present. Earlier R3 behavior kept
  // the card linked and showed a warn banner, but in practice the card
  // rendered as "Prompt: No prompt available" because its template_id
  // (e.g. tpl_note_word_study) no longer matched the note's body shape.
  // Cleaner UX: the warn banner now promises removal, and the user can
  // re-create a fresh card matching the new type via "🎴 Сделать карточкой".
  let droppedCardId = null;
  if (cur.srs_card_id) {
    droppedCardId = String(cur.srs_card_id);
    // P0 fix: the review-log table is srs_review_events ('srs_reviews' never existed — the old
    // DELETE silently no-oped; the FK CASCADE made it survivable, the name is now correct).
    try { await r('DELETE FROM srs_review_events WHERE card_id = ?', [droppedCardId]); } catch (_) {}
    try { await r('DELETE FROM srs_cards WHERE id = ?', [droppedCardId]); } catch (_) {}
  }

  await r(
    `UPDATE notes_v2 SET note_type = ?, body_json = ?, srs_card_id = NULL, updated_at = ? WHERE id = ?`,
    [newType, blank, new Date().toISOString(), id]
  );
  const rows = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  const updated = rows[0] ?? null;
  if (updated) updated._droppedCardId = droppedCardId;
  return updated;
}

// Delete a polymorphic note by id. Cascades to note_versions + note_links
// via FK. Returns { ok: true, deleted: 1 } or { ok: true, deleted: 0 }.
export async function deleteNoteById(id) {
  if (!id) return { ok: true, deleted: 0 };
  const before = await q('SELECT text_id FROM notes_v2 WHERE id = ?', [id]);
  if (!before.length) return { ok: true, deleted: 0 };
  await r('DELETE FROM notes_v2 WHERE id = ?', [id]);
  _studyTouched(before[0].text_id);
  return { ok: true, deleted: 1 };
}

// List notes by target (e.g. all notes whose target is a specific root).
export async function listNotesByTarget(targetKind, targetId) {
  _validateTargetKind(targetKind);
  if (targetKind === 'free') {
    return q(
      `SELECT * FROM notes_v2 WHERE target_kind = 'free' ORDER BY updated_at DESC`,
      []
    );
  }
  return q(
    `SELECT * FROM notes_v2 WHERE target_kind = ? AND target_id = ? ORDER BY updated_at DESC`,
    [targetKind, targetId]
  );
}

// All notes attached to (or related via text_id to) a specific text — for
// the Notes panel inside an open text. Includes polymorphic notes whose
// target is another part of the text (word, sentence, text-level, etc.).
export async function listAllNotesForText(textId) {
  return q(
    `SELECT * FROM notes_v2 WHERE text_id = ? ORDER BY updated_at DESC`,
    [textId]
  );
}

// ── ②-note autogen: canonical-lemma notes + occurrences (migration 052) ─────
// A canonical note is ONE word_study note per sense-lemma across the whole base,
// keyed by gen_dedup_key (pid:<id> | norm(lemma)#pos). It is NOT bound to a single
// text: text_id stays NULL (so deleting one text can't cascade-delete a note shared
// by others) and every surface position lives in note_occurrences. target_kind
// reuses 'word' (the CHECK enum has no 'lemma'); target_id = gen_dedup_key.

// The existing canonical note for a dedup key, or null.
export async function findNoteByDedupKey(dedupKey) {
  if (!dedupKey) return null;
  const rows = await q('SELECT * FROM notes_v2 WHERE gen_dedup_key = ?', [String(dedupKey)]);
  return rows[0] || null;
}

// R-3.6 — is there a «✍ Ваши» word-note already covering this exact position?
// Inline word notes use target_id '<sentenceId>:<offset>'; «Ваши» = source='user'
// OR user_touched=1 (matches the reading-view section split). Used by the autogen
// guard so an «✨ Авто» occurrence is never stacked on top of a user note (the
// reported duplicate). text_id is accepted for signature symmetry but the
// composite target_id is already globally unique (sentence ids are UUIDs).
export async function findUserWordNoteAt(textId, sentenceId, wordOffset) {
  if (!sentenceId) return null;
  const tid = String(sentenceId) + ':' + String(wordOffset);
  const rows = await q(
    `SELECT id FROM notes_v2
      WHERE target_kind='word' AND target_id=? AND (source='user' OR user_touched=1)
      LIMIT 1`, [tid]);
  return rows[0] || null;
}

// R-3.6 — one-time cleanup sweep for the «✍ Ваши» + «✨ Авто» duplicate: a word
// that has BOTH a user inline note AND a canonical auto note at the SAME position.
// Per the owner's rule, KEEP the auto note, REMOVE the duplicate user note.
// dryRun → { ok, dryRun:true, pairs, removed:0, byText } (counts only, no delete).
// Real run deletes the user notes and returns removed count. No-op (pairs:0) when
// no such pairs exist. Idempotent. Destructive on a real run — gate behind an
// explicit user action + dry-run review.
export async function dedupeUserAutoNotes(opts) {
  const dryRun = !!(opts && opts.dryRun);
  let rows = [];
  try {
    rows = await q(
      `SELECT DISTINCT n.id AS user_note_id, n.text_id AS text_id
         FROM note_occurrences o
         JOIN notes_v2 c ON c.id = o.note_id AND c.text_id IS NULL AND c.gen_dedup_key IS NOT NULL
         JOIN notes_v2 n ON n.target_kind = 'word'
                        AND n.target_id = (o.sentence_id || ':' || o.word_offset)
                        AND (n.source = 'user' OR n.user_touched = 1)`, []);
  } catch (_) { return { ok: false, pairs: 0, removed: 0, byText: {} }; }
  const byText = {};
  for (const r0 of rows) { const t = String(r0.text_id || '(canonical)'); byText[t] = (byText[t] || 0) + 1; }
  if (dryRun) return { ok: true, dryRun: true, pairs: rows.length, removed: 0, byText };
  let removed = 0;
  for (const r0 of rows) {
    try { await deleteNoteById(r0.user_note_id); removed++; } catch (_) {}
  }
  return { ok: true, dryRun: false, pairs: rows.length, removed, byText };
}

// Create a canonical word_study note with provenance. source ∈ {auto, curated};
// user_touched starts 0 (regeneration may refresh it until the user edits → then 1,
// set by updateNote callers, never by autogen). Returns the inserted row.
export async function createCanonicalNote(opts) {
  const o = opts || {};
  const dedupKey = String(o.gen_dedup_key || '');
  if (!dedupKey) throw new Error('createCanonicalNote: gen_dedup_key is required');
  const id = (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : 'n-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8);
  const now = new Date().toISOString();
  const bodyJson = _buildBodyJson('word_study', o.body ?? {});
  const source = String(o.source || 'auto');
  await r(
    `INSERT INTO notes_v2
       (id, target_kind, target_id, text_id, note_type, title, body_json,
        audio_anchor_ms, audio_asset_key, srs_card_id,
        source, confidence, model_version, user_touched, gen_dedup_key,
        created_at, updated_at)
     VALUES (?, 'word', ?, NULL, 'word_study', ?, ?, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, ?)`,
    [
      id, dedupKey, String(o.title || ''), bodyJson,
      source,
      Number.isFinite(o.confidence) ? o.confidence : null,
      o.model_version != null ? String(o.model_version) : null,
      o.user_touched ? 1 : 0,
      dedupKey,
      now, now,
    ]
  );
  // Seed v1 = body at creation (mirrors createNote — meaningful first history entry).
  try { await _appendNoteVersion(id, bodyJson); await _stampVersionDiffSummary(id, 1, '', bodyJson); } catch (_) {}
  const rows = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  return rows[0] || null;
}

// Refresh an auto/curated canonical note's body — but NEVER when the user has
// touched it (user_touched=1 → their edits are sacrosanct under regeneration).
// Returns true if updated, false if skipped (user-touched / not found).
export async function refreshCanonicalNoteBody(noteId, opts) {
  if (!noteId) return false;
  const o = opts || {};
  const cur = (await q('SELECT user_touched, body_json FROM notes_v2 WHERE id = ?', [String(noteId)]))[0];
  if (!cur || Number(cur.user_touched) === 1) return false;
  const bodyJson = _buildBodyJson('word_study', o.body ?? {});
  if (bodyJson === cur.body_json && o.confidence == null && o.source == null) return false;
  const now = new Date().toISOString();
  await r(
    `UPDATE notes_v2 SET body_json = ?,
       source = COALESCE(?, source),
       confidence = COALESCE(?, confidence),
       model_version = COALESCE(?, model_version),
       updated_at = ?
     WHERE id = ? AND user_touched = 0`,
    [bodyJson, o.source != null ? String(o.source) : null,
     Number.isFinite(o.confidence) ? o.confidence : null,
     o.model_version != null ? String(o.model_version) : null,
     now, String(noteId)]
  );
  return true;
}

// Record one surface occurrence of a canonical note (idempotent via ux_note_occ).
export async function addNoteOccurrence(noteId, occ) {
  if (!noteId || !occ) return;
  await r(
    `INSERT OR IGNORE INTO note_occurrences (note_id, text_id, sentence_id, word_offset, surface)
     VALUES (?, ?, ?, ?, ?)`,
    [
      String(noteId),
      occ.text_id != null ? String(occ.text_id) : null,
      occ.sentence_id != null ? String(occ.sentence_id) : null,
      Number.isInteger(occ.word_offset) ? occ.word_offset : null,
      occ.surface != null ? String(occ.surface) : null,
    ]
  );
}

// Remove ONE surface occurrence of a canonical note (Stage-5 collect undo).
// Matches the exact (note_id, text_id, sentence_id, word_offset) tuple the
// occurrence was inserted with — uses IS so a NULL text_id (cross-text canonical)
// also matches. Idempotent: deleting a non-existent row is a no-op.
export async function removeNoteOccurrence(noteId, occ) {
  if (!noteId || !occ) return { ok: true };
  await r(
    `DELETE FROM note_occurrences
       WHERE note_id = ? AND text_id IS ? AND sentence_id IS ? AND word_offset IS ?`,
    [
      String(noteId),
      occ.text_id != null ? String(occ.text_id) : null,
      occ.sentence_id != null ? String(occ.sentence_id) : null,
      Number.isInteger(occ.word_offset) ? occ.word_offset : null,
    ]
  );
  return { ok: true };
}

// All occurrences of a canonical note (reading-view index / growth analytics).
export async function listNoteOccurrences(noteId) {
  if (!noteId) return [];
  return q('SELECT * FROM note_occurrences WHERE note_id = ? ORDER BY id', [String(noteId)]);
}

// Phase 9.3.5.B — all notes belonging to a single row's learning context.
// Returns sentence-target notes (target_kind='sentence' AND target_id=sid)
// PLUS word-target notes whose target_id is scoped to this sentence
// (Phase 9.3.5.F format `'<sentence_id>:<word_offset>'` or legacy bare-lemma).
// Phase 9.3.5 R2.1 bug-fix — sort by **created_at ASC** instead of
// updated_at DESC. Why: user expectation is "notes appear in the order I
// made them"; updated_at DESC pushed the first-created free note to the
// bottom of the list (Bug 2026-05-12 dogfood report) and made users think
// it was missing.
export async function listNotesForRow(textId, sentenceId) {
  if (!textId || !sentenceId) return [];
  return q(
    `SELECT * FROM notes_v2
       WHERE text_id = ?
         AND (
           (target_kind = 'sentence' AND target_id = ?)
           OR (target_kind = 'word' AND target_id LIKE ? || ':%')
         )
       ORDER BY created_at ASC`,
    [String(textId), String(sentenceId), String(sentenceId)]
  );
}

// Phase 9.3.5 R2.1 — fast per-text per-row note count, primed on text load
// so the row-button "📝 N" count badge survives a page refresh. Returns
// `Array<{ sentence_id, count }>` covering all sentences in the text with
// at least one row-bound note (sentence-target OR word-target whose target_id
// starts with that sentence's id).
export async function getRowNoteCounts(textId) {
  if (!textId) return [];
  return q(
    `SELECT sentence_id, COUNT(*) AS count FROM (
       SELECT target_id AS sentence_id
         FROM notes_v2
        WHERE text_id = ? AND target_kind = 'sentence'
       UNION ALL
       SELECT substr(target_id, 1, instr(target_id, ':') - 1) AS sentence_id
         FROM notes_v2
        WHERE text_id = ? AND target_kind = 'word'
          AND instr(target_id, ':') > 0
     )
     WHERE sentence_id IS NOT NULL AND sentence_id != ''
     GROUP BY sentence_id`,
    [String(textId), String(textId)]
  );
}

// Get a single polymorphic note by id (returns null if not found).
export async function getNoteById(id) {
  const rows = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  return rows[0] ?? null;
}

// Polymorphic search — searches body_json text via LIKE on the JSON-
// encoded form (good enough for v3.2; FTS5 upgrade is C-series backlog).
// Returns rows enriched with text title where applicable.
export async function searchAllNotes(queryStr, limit = 50) {
  if (!queryStr || !queryStr.trim()) return [];
  const like = `%${queryStr.trim()}%`;
  return q(
    `SELECT n.*, t.title AS text_title
       FROM notes_v2 n
       LEFT JOIN texts t ON n.text_id = t.id
      WHERE (n.body_json LIKE ? OR n.title LIKE ?)
        AND (t.is_archived IS NULL OR t.is_archived = 0)
      ORDER BY n.updated_at DESC
      LIMIT ?`,
    [like, like, limit]
  );
}

// notes_v2 search for the library/dashboard «заметки» scope — the polymorphic
// table the UI actually writes word_study notes to (the legacy searchNotes only
// sees the old sentence_notes free-text table, so word notes were unfindable).
// Niqqud-insensitive (body_json.word is stored niqqud-free); JOINs the sentence
// via the composite target_id "<sentenceId>:<offset>" so hits render with the
// row + snippet and can jump back. Returns the shape v3NotesRender expects.
export async function searchWordNotes(queryStr, limit = 50) {
  const norm = _searchNrm(queryStr);
  if (!norm) return [];
  const like = `%${norm}%`;
  return q(
    `SELECT n.id, n.text_id, n.target_kind, n.target_id, n.note_type, n.title,
            n.updated_at, t.title AS text_title,
            json_extract(n.body_json, '$.word')           AS j_word,
            json_extract(n.body_json, '$.niqqud_variant') AS j_niqqud,
            json_extract(n.body_json, '$.meaning')         AS j_meaning,
            json_extract(n.body_json, '$.markdown')        AS j_markdown,
            (CASE WHEN instr(n.target_id, ':') > 0
                  THEN substr(n.target_id, 1, instr(n.target_id, ':') - 1)
                  ELSE n.target_id END) AS sentence_id,
            s.he_plain, s.order_index
       FROM notes_v2 n
       LEFT JOIN texts t ON n.text_id = t.id
       LEFT JOIN sentences s ON s.id = (CASE WHEN instr(n.target_id, ':') > 0
                  THEN substr(n.target_id, 1, instr(n.target_id, ':') - 1)
                  ELSE n.target_id END)
      WHERE (n.body_json LIKE ? OR n.title LIKE ?)
        AND (t.is_archived IS NULL OR t.is_archived = 0)
      ORDER BY n.updated_at DESC
      LIMIT ?`,
    [like, like, limit]
  );
}

// ── Canonical-note surfacing (Stage 2 / FORK 1) ──────────────────────────
// Canonical autogen notes live with text_id=NULL and their reading positions
// in note_occurrences (one note → many texts). The legacy reading-view queries
// filter notes_v2 by text_id, so they can't see canonical notes. These additive
// variants UNION the legacy result with an occurrence-JOIN so a built note is
// visible exactly where the user reads (R4 «без тупиков»). Legacy `sid:offset`
// word notes keep working unchanged.

// Per-row count badge, canonical-aware. Counts each note once per sentence even
// if it occurs at several offsets in that sentence (GROUP BY note_id,sentence_id).
export async function getRowNoteCountsWithCanonical(textId) {
  if (!textId) return [];
  return q(
    `SELECT sentence_id, COUNT(*) AS count FROM (
       SELECT target_id AS sentence_id
         FROM notes_v2
        WHERE text_id = ? AND target_kind = 'sentence'
       UNION ALL
       SELECT substr(target_id, 1, instr(target_id, ':') - 1) AS sentence_id
         FROM notes_v2
        WHERE text_id = ? AND target_kind = 'word'
          AND instr(target_id, ':') > 0
       UNION ALL
       SELECT o.sentence_id AS sentence_id
         FROM note_occurrences o
         JOIN notes_v2 n ON n.id = o.note_id
        WHERE n.text_id IS NULL AND o.text_id = ?
        GROUP BY o.note_id, o.sentence_id
     )
     WHERE sentence_id IS NOT NULL AND sentence_id != ''
     GROUP BY sentence_id`,
    [String(textId), String(textId), String(textId)]
  );
}

// Per-row note list, canonical-aware. UNION (not UNION ALL) dedups a canonical
// note that occurs more than once in the same sentence to a single row.
export async function listNotesForRowWithCanonical(textId, sentenceId) {
  if (!textId || !sentenceId) return [];
  return q(
    `SELECT * FROM (
       SELECT * FROM notes_v2
         WHERE text_id = ?
           AND (
             (target_kind = 'sentence' AND target_id = ?)
             OR (target_kind = 'word' AND target_id LIKE ? || ':%')
           )
       UNION
       SELECT n.* FROM notes_v2 n
         JOIN note_occurrences o ON o.note_id = n.id
        WHERE n.text_id IS NULL AND o.sentence_id = ?
     )
     ORDER BY created_at ASC`,
    [String(textId), String(sentenceId), String(sentenceId), String(sentenceId)]
  );
}

// Editor open-by-position fallback: resolve a tapped (sentence,offset) to the
// canonical note recorded at that occurrence. Returns the note row or null.
// (Legacy positional notes are found by `sid:offset` target_id elsewhere; this
// covers the canonical model where positions live in note_occurrences.)
export async function getNoteByOccurrence(sentenceId, wordOffset) {
  if (!sentenceId || !Number.isInteger(wordOffset)) return null;
  const rows = await q(
    `SELECT note_id FROM note_occurrences
       WHERE sentence_id = ? AND word_offset = ?
       ORDER BY id LIMIT 1`,
    [String(sentenceId), wordOffset]
  );
  if (!rows[0]) return null;
  return getNoteById(rows[0].note_id);
}

// searchWordNotes, canonical-aware: same shape as searchWordNotes, plus canonical
// notes surfaced via a representative occurrence (MIN(id)) so the hit can render
// the row + snippet and jump back. Niqqud-insensitive (body stored niqqud-free).
export async function searchWordNotesWithCanonical(queryStr, limit = 50) {
  const norm = _searchNrm(queryStr);
  if (!norm) return [];
  const like = `%${norm}%`;
  return q(
    `SELECT * FROM (
       SELECT n.id, n.text_id, n.target_kind, n.target_id, n.note_type, n.title,
              n.updated_at, t.title AS text_title,
              json_extract(n.body_json, '$.word')           AS j_word,
              json_extract(n.body_json, '$.niqqud_variant') AS j_niqqud,
              json_extract(n.body_json, '$.meaning')         AS j_meaning,
              json_extract(n.body_json, '$.markdown')        AS j_markdown,
              (CASE WHEN instr(n.target_id, ':') > 0
                    THEN substr(n.target_id, 1, instr(n.target_id, ':') - 1)
                    ELSE n.target_id END) AS sentence_id,
              s.he_plain, s.order_index
         FROM notes_v2 n
         LEFT JOIN texts t ON n.text_id = t.id
         LEFT JOIN sentences s ON s.id = (CASE WHEN instr(n.target_id, ':') > 0
                    THEN substr(n.target_id, 1, instr(n.target_id, ':') - 1)
                    ELSE n.target_id END)
        WHERE n.text_id IS NOT NULL
          AND (n.body_json LIKE ? OR n.title LIKE ?)
          AND (t.is_archived IS NULL OR t.is_archived = 0)
       UNION ALL
       SELECT n.id, o.text_id AS text_id, n.target_kind, n.target_id, n.note_type, n.title,
              n.updated_at, t.title AS text_title,
              json_extract(n.body_json, '$.word')           AS j_word,
              json_extract(n.body_json, '$.niqqud_variant') AS j_niqqud,
              json_extract(n.body_json, '$.meaning')         AS j_meaning,
              json_extract(n.body_json, '$.markdown')        AS j_markdown,
              o.sentence_id AS sentence_id,
              s.he_plain, s.order_index
         FROM notes_v2 n
         JOIN note_occurrences o ON o.note_id = n.id
              AND o.id = (SELECT MIN(o2.id) FROM note_occurrences o2 WHERE o2.note_id = n.id)
         LEFT JOIN texts t ON t.id = o.text_id
         LEFT JOIN sentences s ON s.id = o.sentence_id
        WHERE n.text_id IS NULL
          AND (n.body_json LIKE ? OR n.title LIKE ?)
          AND (t.is_archived IS NULL OR t.is_archived = 0)
     )
     ORDER BY updated_at DESC
     LIMIT ?`,
    [like, like, like, like, limit]
  );
}

// ── Versioning (M5) ──────────────────────────────────────────────────────

// Snapshot semantics (post-9.1.E hardening): v_N stores the body AFTER the
// N-th save. createNote produces v1; each updateNote/upsertNote body change
// produces v_{MAX+1}; restoreNoteVersion produces a new version with the
// restored body. v_MAX always equals the current notes_v2.body_json.
async function _appendNoteVersion(noteId, snapshotBody) {
  // H1 hardening: SELECT MAX → INSERT is race-prone under concurrent saves.
  // (note_id, version) PRIMARY KEY rejects the loser; we retry-on-conflict.
  const MAX_RETRIES = 5;
  for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
    const maxRow = await q(
      'SELECT COALESCE(MAX(version), 0) AS m FROM note_versions WHERE note_id = ?',
      [noteId]
    );
    const nextVer = Number((maxRow[0] && maxRow[0].m) || 0) + 1;
    try {
      await r(
        `INSERT INTO note_versions (note_id, version, body_json, edited_at)
         VALUES (?, ?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))`,
        [noteId, nextVer, snapshotBody]
      );
      return nextVer;
    } catch (e) {
      const msg = (e && e.message ? String(e.message) : String(e)).toLowerCase();
      const isConstraint = msg.indexOf('constraint') !== -1 || msg.indexOf('unique') !== -1;
      if (!isConstraint || attempt === MAX_RETRIES - 1) throw e;
    }
  }
  throw new Error('_appendNoteVersion: exhausted retries for note ' + noteId);
}

// Compute and stamp a human-friendly diff summary on the version row that
// was just inserted (for history sidebar). +N -M chars.
async function _stampVersionDiffSummary(noteId, version, oldBody, newBody) {
  try {
    const oldText = _extractMarkdown(oldBody);
    const newText = _extractMarkdown(newBody);
    const added   = Math.max(0, newText.length - oldText.length);
    const removed = Math.max(0, oldText.length - newText.length);
    const summary = `+${added} / -${removed}`;
    await r(
      `UPDATE note_versions SET diff_summary = ? WHERE note_id = ? AND version = ?`,
      [summary, noteId, version]
    );
  } catch (_) { /* best-effort */ }
}

function _extractMarkdown(bodyJson) {
  try {
    const parsed = JSON.parse(bodyJson || '{}');
    if (typeof parsed.markdown === 'string') return parsed.markdown;
    // Templated notes — just stringify everything; rough but works for delta.
    return JSON.stringify(parsed);
  } catch (_) { return ''; }
}

// FIFO retention — keep most recent `keep` versions per note. Older
// versions are deleted. D6 default keep=50.
async function _trimNoteVersions(noteId, keep) {
  const total = await q(
    'SELECT COUNT(*) AS c FROM note_versions WHERE note_id = ?',
    [noteId]
  );
  const count = Number((total[0] && total[0].c) || 0);
  if (count <= keep) return;
  // Delete oldest excess. SQLite doesn't support LIMIT in DELETE without
  // compile-time flag, so use a sub-select.
  await r(
    `DELETE FROM note_versions
       WHERE note_id = ?
         AND version IN (
           SELECT version FROM note_versions
            WHERE note_id = ?
            ORDER BY version ASC
            LIMIT ?
         )`,
    [noteId, noteId, count - keep]
  );
}

export async function listNoteVersions(noteId) {
  return q(
    `SELECT note_id, version, body_json, diff_summary, edited_at
       FROM note_versions
      WHERE note_id = ?
      ORDER BY version DESC`,
    [noteId]
  );
}

// Restore a note to a previous version. Creates a new version (the current
// state) before reverting, so restore is itself an undoable operation.
export async function restoreNoteVersion(noteId, version) {
  const verRows = await q(
    'SELECT body_json FROM note_versions WHERE note_id = ? AND version = ?',
    [noteId, version]
  );
  if (!verRows.length) throw new Error('restoreNoteVersion: version not found');
  const targetBody = verRows[0].body_json;
  const cur = await q('SELECT body_json FROM notes_v2 WHERE id = ?', [noteId]);
  if (!cur.length) throw new Error('restoreNoteVersion: note not found');
  const prevBody = cur[0].body_json;
  // Apply restore.
  await r(
    `UPDATE notes_v2 SET body_json = ?, updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE id = ?`,
    [targetBody, noteId]
  );
  // Snapshot restored body as new version (v_N = body after N-th save).
  // Skip if body actually didn't change (restoring to current state is a
  // no-op for history).
  if (targetBody !== prevBody) {
    const nextVer = await _appendNoteVersion(noteId, targetBody);
    await _stampVersionDiffSummary(noteId, nextVer, prevBody, targetBody);
    await _trimNoteVersions(noteId, 50);
  }
  const rows = await q('SELECT * FROM notes_v2 WHERE id = ?', [noteId]);
  return rows[0] ?? null;
}

// ── Links (M4) ───────────────────────────────────────────────────────────

// Replace all outgoing links from a note with the given list. Idempotent.
// links: Array<{to_kind, to_id, link_alias?}>
export async function setNoteLinks(noteId, links) {
  if (!noteId) throw new Error('setNoteLinks: noteId is required');
  await r('DELETE FROM note_links WHERE from_note_id = ?', [noteId]);
  for (const l of (Array.isArray(links) ? links : [])) {
    if (!l || !l.to_kind || !l.to_id) continue;
    try {
      await r(
        `INSERT OR IGNORE INTO note_links (from_note_id, to_kind, to_id, link_alias)
         VALUES (?, ?, ?, ?)`,
        [noteId, l.to_kind, String(l.to_id), l.link_alias ?? null]
      );
    } catch (_) { /* CHECK fail or other issue — skip this link */ }
  }
}

// Phase 9.3.B — atomic single-edge helpers for the modal Links panel.
// Avoids the wasteful "fetch all + filter + setNoteLinks" pattern. INSERT
// OR IGNORE keeps the operation idempotent (re-adding the same edge is
// a no-op, not an error).
export async function addNoteLink(noteId, { to_kind, to_id, link_alias } = {}) {
  if (!noteId) throw new Error('addNoteLink: noteId is required');
  if (!to_kind || to_id == null || to_id === '') {
    throw new Error('addNoteLink: to_kind + to_id required');
  }
  await r(
    `INSERT OR IGNORE INTO note_links (from_note_id, to_kind, to_id, link_alias)
     VALUES (?, ?, ?, ?)`,
    [noteId, String(to_kind), String(to_id), (link_alias != null ? String(link_alias) : null)]
  );
}

export async function removeNoteLink(noteId, toKind, toId) {
  if (!noteId) throw new Error('removeNoteLink: noteId is required');
  await r(
    `DELETE FROM note_links WHERE from_note_id = ? AND to_kind = ? AND to_id = ?`,
    [noteId, String(toKind), String(toId)]
  );
}

export async function listOutgoingLinks(noteId) {
  return q(
    `SELECT from_note_id, to_kind, to_id, link_alias, created_at
       FROM note_links WHERE from_note_id = ?`,
    [noteId]
  );
}

// "What links to this thing?" — used for the backlinks panel in the
// Notes editor + for "where is this root referenced?" cross-text discovery.
export async function listBacklinks(toKind, toId) {
  _validateTargetKind(toKind);
  return q(
    `SELECT l.from_note_id, l.to_kind, l.to_id, l.link_alias,
            n.title AS note_title, n.text_id AS note_text_id,
            n.note_type AS note_type, n.updated_at AS note_updated_at
       FROM note_links l
       JOIN notes_v2 n ON n.id = l.from_note_id
      WHERE l.to_kind = ? AND l.to_id = ?
      ORDER BY n.updated_at DESC`,
    [toKind, String(toId)]
  );
}

// ── v3.6 Smart Learning Graph — note_link_suggestions CRUD (Phase 4) ──────
// Durable learner decisions on auto-suggested A2 connections. Separate
// from note_links: confirming ALSO writes a real note_links row (via
// addNoteLink, idempotent) — this table only records the lifecycle so
// the generator's suppression contract can hide decided candidates.
// No telemetry, no network, local only. PK (from,to_kind,to_id,reason).

// Upsert a decision (idempotent on the PK). `state` ∈
// pending|confirmed|rejected|later. decided_at defaults to now for a
// terminal state; pending leaves it NULL.
export async function upsertSuggestion(s = {}) {
  const from = String(s.from || s.from_note_id || '');
  const toKind = String(s.to_kind || 'note');
  const toId = String(s.to != null ? s.to : (s.to_id != null ? s.to_id : ''));
  const reason = String(s.reason_code || '');
  if (!from || !toId || !reason) {
    throw new Error('upsertSuggestion: from + to + reason_code required');
  }
  const state = String(s.state || 'pending');
  const decidedAt = (state === 'pending')
    ? null
    : (s.decided_at ? String(s.decided_at) : new Date().toISOString());
  await r(
    `INSERT INTO note_link_suggestions
       (from_note_id, to_kind, to_id, reason_code, evidence, score, state, decided_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(from_note_id, to_kind, to_id, reason_code)
     DO UPDATE SET evidence = excluded.evidence,
                   score    = excluded.score,
                   state    = excluded.state,
                   decided_at = excluded.decided_at`,
    [from, toKind, toId, reason,
     (s.evidence != null ? String(s.evidence) : null),
     Number.isFinite(s.score) ? s.score : 0,
     state, decidedAt]
  );
}

// Convenience: set just the state of one (already-known) candidate.
export async function setSuggestionState(from, toKind, toId, reasonCode, state, opts = {}) {
  return upsertSuggestion({
    from, to_kind: toKind, to: toId, reason_code: reasonCode,
    state, evidence: opts.evidence, score: opts.score,
    decided_at: opts.decided_at,
  });
}

// Raw rows for a note (debug / future export).
export async function listSuggestions(noteId) {
  if (!noteId) return [];
  return q(
    `SELECT from_note_id, to_kind, to_id, reason_code, evidence,
            score, state, created_at, decided_at
       FROM note_link_suggestions
      WHERE from_note_id = ?`,
    [String(noteId)]
  );
}

// Decisions in the exact shape the generator's suppression contract
// expects ({from,to,to_kind,reason_code,state,decided_at}). Only
// terminal decisions matter for suppression; pending rows are noise.
export async function listSuggestionDecisions(noteId) {
  if (!noteId) return [];
  const rows = await q(
    `SELECT from_note_id, to_kind, to_id, reason_code, state, decided_at
       FROM note_link_suggestions
      WHERE from_note_id = ? AND state IN ('confirmed','rejected','later')`,
    [String(noteId)]
  );
  return (rows || []).map((d) => ({
    from: d.from_note_id, to: d.to_id, to_kind: d.to_kind,
    reason_code: d.reason_code, state: d.state, decided_at: d.decided_at,
  }));
}

// ── v3.6 Phase 7 (A5) — learning-state overlay (read-only) ───────────────
// Per-note learning state derived from srs_cards (linked via
// source_note_id) + srs_attempts accuracy. Read-only aggregate; one
// query; tolerant of missing tables → {} (overlay simply absent).
// State salience: weak > stale > learning > new > known (the most
// attention-worthy state wins when a note has several cards).
export async function getLearningStateOverlay() {
  let rows;
  try {
    rows = await q(
      `SELECT c.source_note_id AS note_id,
              c.state          AS card_state,
              c.lapses         AS lapses,
              c.reps           AS reps,
              c.due_date       AS due_date,
              COUNT(a.id)      AS attempts,
              SUM(CASE WHEN a.is_correct = 1 THEN 1 ELSE 0 END) AS correct
         FROM srs_cards c
         LEFT JOIN srs_attempts a ON a.card_id = c.id
        WHERE c.source_note_id IS NOT NULL
        GROUP BY c.id`, []);
  } catch (_) { return {}; }              // srs_* absent → no overlay

  const RANK = { weak: 0, stale: 1, learning: 2, new: 3, known: 4 };
  const now = Date.now();
  const OVERDUE_MS = 7 * 24 * 60 * 60 * 1000;
  const out = {};
  for (const r0 of (rows || [])) {
    const id = String(r0.note_id || "");
    if (!id) continue;
    const attempts = Number(r0.attempts) || 0;
    const correct = Number(r0.correct) || 0;
    const lapses = Number(r0.lapses) || 0;
    const reps = Number(r0.reps) || 0;
    const cs = String(r0.card_state || "new").toLowerCase();
    let state;
    // A card studied in Anki (R-3.2 sync) has NO in-app srs_attempts, so the
    // card's own `state`/`reps` — not attempt count — is the authority on whether
    // it's been studied. `reps` advances on every review (in-app OR Anki-synced);
    // a truly-unstudied card has reps 0 AND attempts 0.
    if (cs === "suspended") {
      // Deliberately set aside in Anki — engaged but NOT mastered (never "known").
      state = "learning";
    } else if ((attempts >= 3 && (correct / attempts) < 0.5) || lapses >= 2) {
      // "weak" = needs work: poor accuracy over enough attempts, OR ≥2 lapses.
      state = "weak";
    } else if (r0.due_date && Date.parse(r0.due_date) < (now - OVERDUE_MS)) {
      state = "stale";
    } else if (cs === "new" || (attempts === 0 && reps === 0)) {
      state = "new";
    } else if (cs === "learning" || cs === "relearning") {
      state = "learning";
    } else {
      state = "known";
    }
    // keep the most attention-worthy state per note
    if (out[id] == null || RANK[state] < RANK[out[id]]) out[id] = state;
  }
  return out;
}

// R-3.8 — the per-LEMMA key of a note body (pid:<pealim_id> else lemma#pos;
// body.lemma is already niqqud-stripped at autogen time). Lets downstream
// consumers collapse per-form notes back to one lemma so per-form mode never
// bloats Anki export / i+1 frontier. Mirrors NotesAutoGen.lemmaKey.
function _noteLemmaKey(body) {
  if (!body || typeof body !== 'object') return '';
  if (body.pealim_id) return 'pid:' + String(body.pealim_id);
  // Retention P0 (recon B1): DEFENSIVE niqqud strip — autogen bodies are pre-stripped (no-op),
  // but hand-edited/T-b bodies may carry a vocalized lemma, which used to key a SECOND dialect
  // (this fn skipped the strip that getKnownWordStates and NotesAutoGen.lemmaKey both apply).
  // Keyer conformance across all write paths is asserted by smoke:memory-canon.
  const lem = String(body.lemma || body.word || '').replace(/[֑-ׇ]/g, '').trim();
  if (!lem) return '';
  return lem + '#' + String(body.pos || body.part_of_speech || '');
}
// Retention P0 — public alias so the keyer-conformance gate (smoke:memory-canon) can assert
// this path stays byte-identical to LemmaCanon.noteKey / NotesAutoGen.lemmaKey (recon B1).
export function noteLemmaKey(body) { return _noteLemmaKey(body); }

// R-3.9 — position-ownership reconcile after an autogen BUILD. The current build
// OWNS each (sentence, word_offset) it covers; any OTHER autogen note occupying
// the same position in this text (e.g. the prior keying scheme when switching
// per-lemma ↔ per-form) has its occurrence here removed. Autogen notes left with
// ZERO occurrences anywhere are deleted fully — cleaning the refs deleteNoteById
// does NOT cascade (anki_word_exports.note_id; srs_cards.source_note_id → cascades
// srs_review_events/attempts/card_exports). NEVER touches user/hand-edited notes
// (source='user' OR user_touched=1). A note shared with another text keeps its
// other occurrences. `keep`: [{ note_id, sentence_id, word_offset }] — the build's
// own occurrence ownership. Returns { occRemoved, notesDeleted }. Idempotent: in
// same-mode rebuild there are no OTHER-scheme notes → no-op.
export async function reconcileTextAutogenOccurrences(textId, keep) {
  const res = { occRemoved: 0, notesDeleted: 0 };
  if (!textId || !Array.isArray(keep) || !keep.length) return res;
  const touched = new Set();
  for (const k of keep) {
    if (!k || k.sentence_id == null || k.word_offset == null) continue;
    let rows = [];
    try {
      rows = await q(
        `SELECT DISTINCT o.note_id AS nid
           FROM note_occurrences o JOIN notes_v2 n ON n.id = o.note_id
          WHERE o.text_id = ? AND o.sentence_id = ? AND o.word_offset = ?
            AND o.note_id != ?
            AND n.source IN ('auto','curated') AND COALESCE(n.user_touched, 0) != 1`,
        [String(textId), String(k.sentence_id), Number(k.word_offset), String(k.note_id)]);
    } catch (_) {}
    for (const r0 of (rows || [])) {
      try {
        await r(`DELETE FROM note_occurrences WHERE note_id = ? AND text_id = ? AND sentence_id = ? AND word_offset = ?`,
          [String(r0.nid), String(textId), String(k.sentence_id), Number(k.word_offset)]);
        res.occRemoved++; touched.add(String(r0.nid));
      } catch (_) {}
    }
  }
  for (const nid of touched) {
    try {
      const left = await q(`SELECT 1 FROM note_occurrences WHERE note_id = ? LIMIT 1`, [nid]);
      if (left && left.length) continue;                 // still used elsewhere → keep
      try { await r(`DELETE FROM anki_word_exports WHERE note_id = ?`, [nid]); } catch (_) {}
      try { await r(`DELETE FROM srs_cards WHERE source_note_id = ?`, [nid]); } catch (_) {}
      await deleteNoteById(nid);                          // cascades occurrences/versions/links
      res.notesDeleted++;
    } catch (_) {}
  }
  return res;
}

// ── ②-autogen Stage 4 (Concept D) — per-text learning coverage + i+1 frontier ──
// Read-only. For a text's canonical word_study notes (positions in note_occurrences,
// canonical notes have text_id IS NULL), bucket each by its SRS learning state
// (getLearningStateOverlay; uncarded ⇒ 'new') and compute the i+1 FRONTIER: an
// uncarded note whose root family is already ENGAGED (has a non-'new' sibling
// somewhere in the base — you've started this root, here's the next sense). Cold-
// start roots (every member still 'new') are excluded — that avoids an SRS flood
// and honours «употребление > формы» (R2). The frontier list feeds the explicit
// SRS seed (v3NotesSeedFrontierToSrs → createCardFromNote). NO writes, NO migration.
export async function getTextLearningCoverage(textId) {
  if (!textId) return { ok: false };
  let occ, allWordNotes, overlay;
  try {
    occ = await q(`SELECT DISTINCT note_id FROM note_occurrences WHERE text_id = ?`, [String(textId)]);
    allWordNotes = await q(
      `SELECT id, json_extract(body_json,'$.root') AS root,
              json_extract(body_json,'$.lemma') AS lemma,
              json_extract(body_json,'$.pos') AS pos,
              json_extract(body_json,'$.pealim_id') AS pealim_id,
              srs_card_id
         FROM notes_v2 WHERE note_type = 'word_study'`, []);
    overlay = await getLearningStateOverlay();
  } catch (_) { return { ok: false }; }
  const textIds = new Set((occ || []).map((r0) => String(r0.note_id)));
  // root → engaged? (any member note in a non-'new' state = the learner has touched it)
  const rootEngaged = new Map();
  for (const n of (allWordNotes || [])) {
    const root = String(n.root || "").trim();
    if (!root) continue;
    const st = overlay[String(n.id)] || "new";
    if (st !== "new") rootEngaged.set(root, true);
    else if (!rootEngaged.has(root)) rootEngaged.set(root, false);
  }
  let total = 0, known = 0, learning = 0, weak = 0, neu = 0, i1 = 0;
  const frontier = [];
  const frontierSeen = new Set();   // R-3.8 — seed the frontier ONCE per lemma
  for (const n of (allWordNotes || [])) {
    if (!textIds.has(String(n.id))) continue;
    total++;
    const root = String(n.root || "").trim();
    const st = overlay[String(n.id)] || "new";
    if (st === "known") known++;
    else if (st === "learning") learning++;
    else if (st === "weak" || st === "stale") weak++;
    else neu++;
    const engaged = !!root && rootEngaged.get(root) === true;
    if (engaged) i1++;
    if (engaged && !n.srs_card_id && st === "new") {
      // per-lemma frontier: with per-form notes, multiple forms share a lemma —
      // seed only one card per lemma (Anki = review layer; no per-form flood).
      const lk = n.pealim_id ? ("pid:" + n.pealim_id) : (String(n.lemma || "").trim() + "#" + String(n.pos || ""));
      if (!lk || !frontierSeen.has(lk)) { if (lk) frontierSeen.add(lk); frontier.push(String(n.id)); }
    }
  }
  const i1_ratio = total ? Math.round((100 * i1) / total) : 0;
  return { ok: true, total, known, learning, weak, new: neu, i1_ratio, frontier };
}

// BRR-P1-009 — lemmaKey → learning-state map for Reading-Room word-status colouring.
// Enumerates ALL word_study notes, joins each to its SRS state (getLearningStateOverlay;
// uncarded ⇒ 'new'), and folds them onto the CANONICAL lemma key (pid:<id> else
// norm(lemma|word)#pos — byte-identical to NotesAutoGen.lemmaKey so the reader card joins).
// When several inflected forms share a lemma, the MOST-ADVANCED state wins (knowing any
// form ⇒ the lemma is known). Words the user has no note for are simply ABSENT — the
// reader treats absent as 'new'/unseen. Read-only; graceful {} when notes/SRS absent.
const _KWS_RANK = { known: 4, learning: 3, weak: 2, stale: 2, new: 1 };
export async function getKnownWordStates() {
  let notes, overlay;
  try {
    // One multi-path json_extract parses each body once (was four parses; ~310 → 215 ms on 30k notes).
    notes = await q(
      `SELECT id, json_extract(body_json,'$.lemma','$.word','$.pos','$.pealim_id') AS fields
         FROM notes_v2 WHERE note_type = 'word_study'`, []);
    overlay = await getLearningStateOverlay();
  } catch (_) { return {}; }
  const out = {};
  for (const row of (notes || [])) {
    let f; try { f = JSON.parse(row.fields); } catch (_) { continue; }
    const n = { id: row.id, lemma: f[0], word: f[1], pos: f[2], pealim_id: f[3] };
    const pid = (n.pealim_id != null && String(n.pealim_id) !== "") ? String(n.pealim_id) : "";
    const lk = pid
      ? ("pid:" + pid)
      : (String(n.lemma || n.word || "").replace(/[֑-ׇ]/g, "").trim() + "#" + String(n.pos || ""));
    if (!lk || lk === "#") continue;
    const st = overlay[String(n.id)] || "new";
    const prev = out[lk];
    if (!prev || (_KWS_RANK[st] || 0) > (_KWS_RANK[prev] || 0)) out[lk] = st;
  }
  // Epic 4 keystone — overlay the MANUAL reader-knowledge status (manual-wins): the user's explicit
  // one-tap choice is the authority for the reading colour, and applies even to lemmas with NO note
  // (mark «known»/«ignore» without ever creating a flashcard). The SRS-derived state stays only where
  // no manual status exists. Returned values may now be l1|l2|l3|l4|known|ignore in addition to the
  // SRS states; the reader/colouring + i+1 map these (a distinct axis from the review schedule).
  try {
    const manual = await getAllWordStatuses();
    for (const lk in manual) { if (manual[lk] && !String(lk).startsWith('ft1:')) out[lk] = manual[lk]; }
  } catch (_) {}
  return out;
}

// B7 Learning Compass 2.0 — one logical, content-free learner projection shared by a whole
// card page. It composes the existing canonical manual/SRS truths; it does not introduce a
// second learner model. Callers cache this object only in memory for the current render pass.
export async function getLearningCompassProjection() {
  const [states, schedule, versionRows] = await Promise.all([
    getKnownWordStates(),
    getSrsSchedule(),
    q(`SELECT COUNT(*) AS row_count, MAX(COALESCE(updated_at, '')) AS max_updated
         FROM word_status`, []),
  ]);
  const stateByKey = states && typeof states === 'object' ? states : {};
  const scheduledKeys = Object.keys(schedule && typeof schedule === 'object' ? schedule : {}).sort();
  const tracked = new Set([...Object.keys(stateByKey), ...scheduledKeys]);
  const versionRow = versionRows && versionRows[0] || {};
  return {
    schema_version: 'room.learner_projection.2.0.0',
    version: ['room-profile-v2', Number(versionRow.row_count || 0), String(versionRow.max_updated || '')].join(':'),
    generated_at: new Date().toISOString(),
    state_by_key: stateByKey,
    scheduled_keys: scheduledKeys,
    tracked_lexeme_count: tracked.size,
  };
}

const _COMPASS_BATCH_MAX_ITEMS = 48;
const _COMPASS_BATCH_MAX_BYTES = 256 * 1024;
// Full B6-scale personal catalog (5k) plus protected/public corpus headroom.
// The byte ceiling remains the primary storage guard and is unchanged.
const _COMPASS_CACHE_MAX_ITEMS = 6000;
const _COMPASS_CACHE_MAX_BYTES = 64 * 1024 * 1024;
const _COMPASS_INGREDIENTS_SCHEMA = 'room.learning_ingredients.2.0.1';

function _compassByteLength(value) {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return typeof TextEncoder !== 'undefined' ? new TextEncoder().encode(text).byteLength : text.length;
}

function _compassRequestMatches(row, request) {
  return row && request
    && String(row.content_revision || '') === String(request.content_revision || '')
    && (!request.content_sha256 || String(row.content_sha256 || '') === String(request.content_sha256))
    && String(row.entitlement_revision || '') === String(request.entitlement_revision || '')
    && String(row.resolver_version || '') === String(request.resolver_version || '');
}

// One SQL read for a page of at most 48 cards. The 256 KiB response cap is enforced before
// returning data to the renderer; oversize/mismatched rows remain honestly NOT_PREPARED/STALE.
export async function getLearningCompassIngredientsBatch(requests) {
  const wanted = (Array.isArray(requests) ? requests : []).slice(0, _COMPASS_BATCH_MAX_ITEMS)
    .filter((request) => request && request.cache_key)
    .map((request) => ({ ...request, cache_key: String(request.cache_key) }));
  if (!wanted.length) return { entries: {}, stale_keys: [], invalid_keys: [], deferred_keys: [], size_bytes: 0 };
  const rows = await q(
    `SELECT cache_key, content_revision, content_sha256, entitlement_revision,
            resolver_version, ingredients_json, size_bytes
       FROM room_learning_compass_cache
      WHERE cache_key IN (SELECT CAST(value AS TEXT) FROM json_each(?))
        AND json_extract(ingredients_json,'$.schema_version') = ?`,
    [JSON.stringify(wanted.map((request) => request.cache_key)), _COMPASS_INGREDIENTS_SCHEMA],
  );
  const byKey = new Map(wanted.map((request) => [request.cache_key, request]));
  const out = {};
  // deferred = valid rows past this page's byte budget: the caller asks again, it does not rebuild.
  const stale = [], invalid = [], deferred = [];
  let bytes = 0;
  for (const row of (rows || [])) {
    const request = byKey.get(String(row.cache_key));
    if (!_compassRequestMatches(row, request)) { stale.push(String(row.cache_key)); continue; }
    const size = Number(row.size_bytes) || _compassByteLength(row.ingredients_json || '');
    if (size < 0 || size > _COMPASS_BATCH_MAX_BYTES) { invalid.push(String(row.cache_key)); continue; }
    if (bytes + size > _COMPASS_BATCH_MAX_BYTES) { deferred.push(String(row.cache_key)); continue; }
    try {
      const value = JSON.parse(row.ingredients_json);
      out[String(row.cache_key)] = value;
      bytes += size;
    } catch (_) { invalid.push(String(row.cache_key)); }
  }
  const touched = Object.keys(out);
  if (touched.length) {
    await r(`UPDATE room_learning_compass_cache SET last_used_at=strftime('%Y-%m-%dT%H:%M:%fZ','now')
              WHERE cache_key IN (SELECT CAST(value AS TEXT) FROM json_each(?))`, [JSON.stringify(touched)]);
  }
  return { entries: out, stale_keys: stale, invalid_keys: invalid, deferred_keys: deferred, size_bytes: bytes };
}

// Catalog-level readiness for the personal-text derived index. This is one aggregate
// content-free query used only for a restrained progress indicator; it does not rank or
// inspect learner state and counts stale revisions as not prepared.
export async function getPersonalTextCompassProgress(resolverVersion = 'recorded-familiarity-v2') {
  const rows = await q(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN c.cache_key IS NOT NULL
                       AND c.content_revision = COALESCE(t.updated_at, 'unknown')
                       AND c.resolver_version = ?
                       AND json_extract(c.ingredients_json,'$.schema_version') = ?
                     THEN 1 ELSE 0 END) AS prepared
       FROM texts t
       LEFT JOIN room_learning_compass_cache c
         ON c.cache_key = 'mytext:' || CAST(t.id AS TEXT)
      WHERE ${_PERSONAL_TEXT_PREDICATE}`,
    [String(resolverVersion || ''), _COMPASS_INGREDIENTS_SCHEMA],
  );
  const row = rows && rows[0] || {};
  return { total: Number(row.total || 0), prepared: Number(row.prepared || 0) };
}

function _normalizeLearningCompassEntry(entry) {
  if (!entry || !entry.cache_key || !entry.ingredients) throw new Error('Learning Compass cache entry is required');
  const allowedIngredientKeys = new Set(['schema_version','source_class','source_key','content_revision','content_sha256',
    'entitlement_revision','resolver_version','lexical_resolver_version','dataset_version','key_frequencies',
    'unresolved_token_count','proper_name_token_count','total_token_count','built_at',
    // O-083: own texts scanned on the dictionary's list keys carry every word of the text for the reading-time estimate
    'text_token_count']);
  if (Object.keys(entry.ingredients).some((key) => !allowedIngredientKeys.has(key))) throw new Error('Learning Compass ingredients contain a forbidden field');
  if (!Array.isArray(entry.ingredients.key_frequencies) || entry.ingredients.key_frequencies.length > 50000) throw new Error('Learning Compass ingredients have invalid frequencies');
  // Persist frequencies as compact tuples. The pure core accepts both the
  // object form used by callers and this cache form, so semantics stay shared
  // while the actual owner 48-card page fits the frozen 256 KiB packet.
  const compactFrequencies = entry.ingredients.key_frequencies.map((row) => {
    const tuple = Array.isArray(row);
    const key = String(tuple ? row[0] : row && row.key || '').trim();
    const count = Number(tuple ? row[1] : row && row.token_count);
    if (!key || !Number.isSafeInteger(count) || count <= 0) throw new Error('Learning Compass ingredients have invalid frequencies');
    return [key, count];
  });
  const storedIngredients = { ...entry.ingredients, schema_version: _COMPASS_INGREDIENTS_SCHEMA, key_frequencies: compactFrequencies };
  const payload = JSON.stringify(storedIngredients);
  const size = _compassByteLength(payload);
  if (size > _COMPASS_BATCH_MAX_BYTES) throw new Error('Learning Compass cache item exceeds packet budget');
  const sourceClass = String(entry.source_class || '');
  if (sourceClass !== 'mytext' && sourceClass !== 'group') throw new Error('Invalid Learning Compass source class');
  const now = new Date().toISOString();
  return {
    params: [String(entry.cache_key), sourceClass, String(entry.source_key || ''), String(entry.content_revision || ''),
      String(entry.content_sha256 || ''), entry.entitlement_revision == null ? null : String(entry.entitlement_revision),
      String(entry.resolver_version || ''), payload, size, now, now],
    size,
  };
}

async function _writeLearningCompassEntry(normalized) {
  await r(
    `INSERT INTO room_learning_compass_cache
       (cache_key, source_class, source_key, content_revision, content_sha256,
        entitlement_revision, resolver_version, ingredients_json, size_bytes, built_at, last_used_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(cache_key) DO UPDATE SET
       source_class=excluded.source_class, source_key=excluded.source_key,
       content_revision=excluded.content_revision, content_sha256=excluded.content_sha256,
       entitlement_revision=excluded.entitlement_revision, resolver_version=excluded.resolver_version,
       ingredients_json=excluded.ingredients_json, size_bytes=excluded.size_bytes,
       built_at=excluded.built_at, last_used_at=excluded.last_used_at`,
    normalized.params,
  );
}

async function _pruneLearningCompassCache() {
  // Windowed LRU pruning is one bounded write and needs no body/profile/session reads.
  await r(
    `DELETE FROM room_learning_compass_cache WHERE cache_key IN (
       SELECT cache_key FROM (
         SELECT cache_key,
                ROW_NUMBER() OVER (ORDER BY last_used_at DESC, built_at DESC, cache_key) AS ordinal,
                SUM(size_bytes) OVER (ORDER BY last_used_at DESC, built_at DESC, cache_key) AS cumulative_bytes
           FROM room_learning_compass_cache
       ) WHERE ordinal > ? OR cumulative_bytes > ?
     )`,
    [_COMPASS_CACHE_MAX_ITEMS, _COMPASS_CACHE_MAX_BYTES],
  );
}

export async function putLearningCompassIngredients(entry) {
  const normalized = _normalizeLearningCompassEntry(entry);
  await _writeLearningCompassEntry(normalized);
  await _pruneLearningCompassCache();
  return { ok: true, size_bytes: normalized.size };
}

// Protected corpus pages arrive as small, packet-bounded groups. Persist each
// page atomically and prune once, avoiding a 77-transaction OPFS write fan-out.
export async function putLearningCompassIngredientsBatch(entries) {
  const normalized = (Array.isArray(entries) ? entries : []).slice(0, 48).map(_normalizeLearningCompassEntry);
  if (!normalized.length) return { ok: true, written: 0, size_bytes: 0 };
  let txOpen = false;
  try {
    await x('BEGIN IMMEDIATE;'); txOpen = true;
    for (const entry of normalized) await _writeLearningCompassEntry(entry);
    await _pruneLearningCompassCache();
    await x('COMMIT;'); txOpen = false;
    return { ok: true, written: normalized.length, size_bytes: normalized.reduce((sum, entry) => sum + entry.size, 0) };
  } catch (error) {
    if (txOpen) { try { await x('ROLLBACK;'); } catch (_) {} }
    throw error;
  }
}

export async function deleteLearningCompassIngredients(cacheKey) {
  await r(`DELETE FROM room_learning_compass_cache WHERE cache_key = ?`, [String(cacheKey || '')]);
}

export async function deleteLearningCompassGroupCorpus(corpusId) {
  const prefix = 'group:' + String(corpusId || '') + ':';
  await r(`DELETE FROM room_learning_compass_cache
            WHERE source_class='group' AND substr(cache_key,1,length(?))=?`, [prefix, prefix]);
}

// Epic 4 keystone — MANUAL reader-knowledge status store (word_status table, migration 057),
// SEPARATE from notes/srs/anki so marking «known» never spawns a flashcard. lemma_key = canonical
// NotesAutoGen.lemmaKey. status ∈ new|l1|l2|l3|l4|known|ignore; '' / null clears the row.
// «new» IS storable (so an UNCONFIDENT word — function/unknown, which has no auto-default colour —
// can be explicitly marked «новое»/purple); only an empty status clears.
const _WS_VALUES = { "new": 1, l1: 1, l2: 1, l3: 1, l4: 1, known: 1, ignore: 1 };
// CLG-P3.2 — the manual axis is ASSERTED user state (§4.7): every ACTUAL change of the axis emits
// an append-only `kind='mark'` row into review_log (status in meta; grade NULL; replay-NEUTRAL).
// The cross-device truth of the axis = the LAST mark per item_key in the merged log (LWW by
// (reviewed_at, id)); cloud-sync applies it via applyWordStatusFromSync (emission suppressed —
// a sync apply must not mint a fresh mark and steal LWW from the truly-newest device).
let _markEmitSuppressed = false;
async function _emitMarkRow(lk, prevStatus, nextStatus) {
  if (_markEmitSuppressed || prevStatus === nextStatus) return;
  try {
    const LC = (typeof window !== "undefined") ? window.LemmaCanon : null;
    if (!LC || !LC.sha1Hex) return;   // no canon loaded (bare test contexts) → axis stays local
    const at = new Date().toISOString();
    await appendReviewLog({
      id: "mark:" + LC.sha1Hex(lk + "|" + at + "|" + nextStatus).slice(0, 16),
      item_key: lk, kind: "mark", reviewed_at: at, grade: null, source: "word-mark",
      meta: { status: nextStatus, keyer_version: LC.KEYER_VERSION },
    });
  } catch (_) { /* the axis write must never fail on the mark emission */ }
}
export async function setWordStatus(lemmaKey, status, sched, source) {
  const lk = String(lemmaKey || "").trim();
  if (!lk) return false;
  const st = String(status || "").trim();
  const nextStatus = (!st || !_WS_VALUES[st]) ? "" : st;
  let prevStatus = null;
  if (!_markEmitSuppressed) { try { prevStatus = await getWordStatus(lk); } catch (_) { prevStatus = null; } }
  try {
    if (!st || !_WS_VALUES[st]) {
      // Manual status and SRS schedule are independent axes. Clearing a mark must keep
      // a scheduled carrier; otherwise a cross-device blank-mark silently removes the
      // canonical queue projection. Rows without a schedule remain safe to delete.
      await r(`UPDATE word_status SET status = '', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now')
               WHERE lemma_key = ? AND srs_due IS NOT NULL`, [lk]);
      await r(`DELETE FROM word_status WHERE lemma_key = ? AND srs_due IS NULL`, [lk]);
    } else if (sched && typeof sched === "object") {
      // C2 — recall answer: set status AND the SM2-lite schedule (next-due/interval/reps/lapses). D2 —
      // also record the SOURCE sentence (text_key + sentence_id + order_index + surface) so the cross-text
      // «due today» queue can re-cloze this word without opening its text. COALESCE keeps a prior source if
      // this recall didn't carry one (defensive — checkTrainAnswer always passes it).
      const due = sched.due != null ? new Date(sched.due).toISOString() : null;
      const src = source && typeof source === "object" ? source : {};
      const tk = src.textKey != null ? String(src.textKey) : null;
      const sid = src.sentenceId != null ? String(src.sentenceId) : null;
      const oix = src.orderIndex != null ? Number(src.orderIndex) : null;
      const surf = src.surface != null ? String(src.surface) : null;
      // Retention P2 — the FSRS derived-state cache rides on the same recall write (migration 042).
      // COALESCE-guarded: a legacy-shaped sched (no stability) must never wipe FSRS columns.
      const stab = sched.stability != null ? Number(sched.stability) : null;
      const diff = sched.difficulty != null ? Number(sched.difficulty) : null;
      const rvAt = sched.reviewedAt != null ? new Date(sched.reviewedAt).toISOString() : null;
      const scheme = sched.scheme != null ? String(sched.scheme) : null;
      await r(`INSERT INTO word_status (lemma_key, status, updated_at, srs_due, srs_interval, srs_reps, srs_lapses, srs_text_key, srs_sentence_id, srs_order_index, srs_surface, srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme)
               VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
               ON CONFLICT(lemma_key) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at,
                 srs_due=excluded.srs_due, srs_interval=excluded.srs_interval, srs_reps=excluded.srs_reps, srs_lapses=excluded.srs_lapses,
                 srs_text_key=COALESCE(excluded.srs_text_key, srs_text_key), srs_sentence_id=COALESCE(excluded.srs_sentence_id, srs_sentence_id),
                 srs_order_index=COALESCE(excluded.srs_order_index, srs_order_index), srs_surface=COALESCE(excluded.srs_surface, srs_surface),
                 srs_stability=COALESCE(excluded.srs_stability, srs_stability), srs_difficulty=COALESCE(excluded.srs_difficulty, srs_difficulty),
                 srs_reviewed_at=COALESCE(excluded.srs_reviewed_at, srs_reviewed_at), srs_scheme=COALESCE(excluded.srs_scheme, srs_scheme)`,
        [lk, st, due, Number(sched.interval) || 0, Number(sched.reps) || 0, Number(sched.lapses) || 0, tk, sid, oix, surf, stab, diff, rvAt, scheme]);
    } else {
      // plain status set (list / long-press / card): UPSERT so any existing SRS schedule is PRESERVED
      // (INSERT OR REPLACE would wipe the srs_* columns — see C2).
      await r(`INSERT INTO word_status (lemma_key, status, updated_at)
               VALUES (?, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
               ON CONFLICT(lemma_key) DO UPDATE SET status=excluded.status, updated_at=excluded.updated_at`, [lk, st]);
    }
    if (prevStatus != null) await _emitMarkRow(lk, prevStatus, nextStatus);
    return true;
  } catch (_) { return false; }
}
// CLG-P3.2 — apply a sync-derived LWW status WITHOUT minting a mark row (see _emitMarkRow).
export async function applyWordStatusFromSync(lemmaKey, status) {
  _markEmitSuppressed = true;
  try { return await setWordStatus(lemmaKey, status); }
  finally { _markEmitSuppressed = false; }
}
// CLG-P3.2 — one-time backfill at sync cutover: word_status rows asserted BEFORE mark-emission
// existed get a synthetic mark row (reviewed_at = the row's updated_at — учебное время оси, §6),
// so the owner's historic manual разметка rides to other devices. Idempotent: a key with ANY
// existing mark row is skipped (its truth is already in the log).
export async function backfillMarkRows() {
  const LC = (typeof window !== "undefined") ? window.LemmaCanon : null;
  if (!LC || !LC.sha1Hex) return { backfilled: 0 };
  let rows;
  try { rows = await q(`SELECT lemma_key, status, updated_at FROM word_status WHERE status != ''`, []); }
  catch (_) { return { backfilled: 0 }; }
  let backfilled = 0;
  for (const w of (rows || [])) {
    const lk = String(w.lemma_key || ""); if (!lk) continue;
    try {
      const has = await q(`SELECT 1 x FROM review_log WHERE item_key = ? AND kind = 'mark' LIMIT 1`, [lk]);
      if (has && has.length) continue;
      const at = String(w.updated_at || new Date().toISOString());
      const res = await appendReviewLog({
        id: "mark:" + LC.sha1Hex(lk + "|" + at + "|" + String(w.status)).slice(0, 16),
        item_key: lk, kind: "mark", reviewed_at: at, grade: null, source: "mark-backfill",
        meta: { status: String(w.status), keyer_version: LC.KEYER_VERSION, backfill: 1 },
      });
      if (res && res.accepted >= 1) backfilled++;
    } catch (_) {}
  }
  return { backfilled };
}
// CLG-P3.2 — the LWW fold: last mark row per item_key (reviewed_at ASC, id ASC order) = the axis.
export async function lastMarkStatus(itemKey, opts) {
  try {
    const KA = _KA(), map = await getAliasMap(opts), key = String(itemKey || "");
    const members = KA && map.size ? KA.membersOf(map, key) : [key];
    if (members.length > 1) {   // Д8-К3: the word's status from all its keys — an absorbed spelling's clear is not the word's
      const all = await q(`SELECT id, item_key, reviewed_at, meta_json FROM review_log WHERE item_key IN (${members.map(() => "?").join(",")}) AND kind = 'mark'`, members);
      return KA.foldMarks(all || [], key);
    }
    const rows = await q(`SELECT meta_json FROM review_log WHERE item_key IN (${members.map(() => "?").join(",")}) AND kind = 'mark'
                          ORDER BY reviewed_at DESC, id DESC LIMIT 1`, members);
    if (!rows || !rows.length) return null;
    const m = JSON.parse(rows[0].meta_json || "{}");
    return m.status != null ? String(m.status) : null;
  } catch (e) { if (opts?.strict) throw e; return null; }
}
// C2 — per-lemma recall SCHEDULE (only rows that have been recall-tested carry srs_due). Returns
// { lemmaKey: { due(ms), interval, reps, lapses } }. Read-only; graceful {} if the column/table absent.
// Atlas P5 G3 — at1:<atlas>:<term>#<sense> is the atlas's own target kind (plan ENGINEERING_ATLAS_P5_TRAINER_PLAN).
// It lives in review_log/word_status like a word but is not a word: the word-facing reads below skip it (Room due
// queue, schedule, word counts, colours) and the atlas reads it with getAtlasTermStates.
const _AT1_RE = /^at1:[a-z0-9]+:[a-z0-9-]+#[A-Za-z0-9_-]+$/;
function _badTargetKey(k) {
  k = String(k || "");
  if (k.startsWith('ft1:')) return !(globalThis.LearningTargets && globalThis.LearningTargets.parse(k));
  if (k.startsWith('at1:')) return !_AT1_RE.test(k);
  return false;
}
export async function getAtlasTermStates(atlasId) {
  const out = {};
  try {
    const rows = await q(`SELECT lemma_key, status, srs_due, srs_interval, srs_reps, srs_lapses, srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme,
                                  srs_text_key, srs_sentence_id
                            FROM word_status WHERE lemma_key LIKE ?`, ['at1:' + String(atlasId || '') + ':%']);
    for (const w of (rows || [])) if (w.lemma_key) out[String(w.lemma_key)] = {
      status: String(w.status || ''), due: w.srs_due ? Date.parse(w.srs_due) : 0, interval: Number(w.srs_interval) || 0,
      reps: Number(w.srs_reps) || 0, lapses: Number(w.srs_lapses) || 0,
      stability: w.srs_stability != null ? Number(w.srs_stability) : null, difficulty: w.srs_difficulty != null ? Number(w.srs_difficulty) : null,
      reviewedAt: w.srs_reviewed_at ? Date.parse(w.srs_reviewed_at) : null, scheme: w.srs_scheme || null,
      textKey: w.srs_text_key || null, sentenceId: w.srs_sentence_id || null,
    };
  } catch (_) {}
  return out;
}
// the state of ONE atlas term, read at grading time (a panel's copy may be stale or not loaded yet)
export async function getAtlasTermState(key) {
  const k = String(key || "");
  if (!_AT1_RE.test(k)) return null;
  try {
    const rows = await q(`SELECT status, srs_due, srs_interval, srs_reps, srs_lapses, srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme
                            FROM word_status WHERE lemma_key = ? LIMIT 1`, [k]);
    const w = rows && rows[0];
    if (!w || !w.srs_due) return null;
    return { status: String(w.status || ''), due: Date.parse(w.srs_due), interval: Number(w.srs_interval) || 0, reps: Number(w.srs_reps) || 0,
      lapses: Number(w.srs_lapses) || 0, stability: w.srs_stability != null ? Number(w.srs_stability) : null,
      difficulty: w.srs_difficulty != null ? Number(w.srs_difficulty) : null, reviewedAt: w.srs_reviewed_at ? Date.parse(w.srs_reviewed_at) : null,
      scheme: w.srs_scheme || null };
  } catch (_) { return null; }
}
export async function getSrsSchedule() {
  try {
    // P2 — also carry the FSRS derived state (stability/difficulty/reviewedAt/scheme, migration 042)
    // so fsrsStep can resume an FSRS-owned word without re-seeding. Legacy rows have them NULL.
    const rows = await q(`SELECT lemma_key, status, srs_due, srs_interval, srs_reps, srs_lapses, srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme FROM word_status WHERE srs_due IS NOT NULL AND lemma_key NOT LIKE 'at1:%'`, []);
    const out = {};
    for (const w of (rows || [])) if (w.lemma_key) out[String(w.lemma_key)] = {
      due: w.srs_due ? Date.parse(w.srs_due) : 0, interval: Number(w.srs_interval) || 0,
      reps: Number(w.srs_reps) || 0, lapses: Number(w.srs_lapses) || 0,
      stability: w.srs_stability != null ? Number(w.srs_stability) : null,
      difficulty: w.srs_difficulty != null ? Number(w.srs_difficulty) : null,
      reviewedAt: w.srs_reviewed_at ? Date.parse(w.srs_reviewed_at) : null,
      scheme: w.srs_scheme || null,
      ...(String(w.lemma_key).startsWith('ft1:') ? { status: w.status } : {}),
    };
    return out;
  } catch (_) { return {}; }
}
// D2 — cross-text «due today»: scheduled words whose review time has ARRIVED (srs_due<=now), «ignore»
// excluded, WITH their stored source occurrence so the queue can re-cloze each one without opening its
// text. Read-only; graceful [] if the columns/table are absent.
// T1: the ORDER BY is deliberately NEUTRAL (due ASC, key ASC). Ranking is a PRODUCT decision and lives
// in TrainQueue.composeSession — the previous `srs_lapses DESC` made this query a total order on
// weakness, which pinned a large backlog to its worst dozen words for ever.
// Ф4 · Д2 «Учить эти» — the same rows getDueWithSource serves, for an explicit list of lemma keys
// (any schedule state, «ignore» excluded). A key with no word_status row comes back as an unscheduled,
// unsourced entry so the training builder's honest serve-unsourced ladder can still place it.
export async function getWordsWithSource(keys) {
  const list = Array.from(new Set((keys || []).map((k) => String(k || "").trim()).filter(Boolean))).slice(0, 200);
  if (!list.length) return [];
  let rows = [];
  try {
    rows = (await q(`SELECT w.lemma_key, w.status, w.srs_due, w.srs_interval, w.srs_reps, w.srs_lapses,
                            w.srs_text_key, w.srs_sentence_id, w.srs_order_index, w.srs_surface,
                            w.srs_stability, w.srs_difficulty, w.srs_reviewed_at, w.srs_scheme,
                            t.title AS srs_text_title
                       FROM word_status w LEFT JOIN texts t ON t.text_key = w.srs_text_key
                      WHERE w.lemma_key IN (${list.map(() => "?").join(",")})`, list)) || [];
  } catch (_) { rows = []; }
  const byKey = new Map(rows.map((w) => [String(w.lemma_key), w]));
  const out = [];
  for (const k of list) {
    const w = byKey.get(k) || null;
    if (w && w.status === "ignore") continue;
    out.push({
      lemmaKey: k, status: w ? String(w.status || "") : "",
      srs: { due: w && w.srs_due ? Date.parse(w.srs_due) : 0, interval: w ? Number(w.srs_interval) || 0 : 0,
        reps: w ? Number(w.srs_reps) || 0 : 0, lapses: w ? Number(w.srs_lapses) || 0 : 0,
        stability: w && w.srs_stability != null ? Number(w.srs_stability) : null,
        difficulty: w && w.srs_difficulty != null ? Number(w.srs_difficulty) : null,
        reviewedAt: w && w.srs_reviewed_at ? Date.parse(w.srs_reviewed_at) : null, scheme: (w && w.srs_scheme) || null },
      source: { textKey: (w && w.srs_text_key) || null, sentenceId: (w && w.srs_sentence_id) || null,
        orderIndex: w && w.srs_order_index != null ? Number(w.srs_order_index) : null, surface: (w && w.srs_surface) || null,
        title: (w && w.srs_text_title) || null },
    });
  }
  return out;
}
export async function getDueWithSource(nowMs) {
  const now = Number(nowMs) || 0;
  try {
    const rows = await q(`SELECT w.lemma_key, w.status, w.srs_due, w.srs_interval, w.srs_reps, w.srs_lapses,
                                 w.srs_text_key, w.srs_sentence_id, w.srs_order_index, w.srs_surface,
                                 w.srs_stability, w.srs_difficulty, w.srs_reviewed_at, w.srs_scheme,
                                 t.title AS srs_text_title
                            FROM word_status w
                       LEFT JOIN texts t ON t.text_key = w.srs_text_key
                           WHERE w.srs_due IS NOT NULL AND w.srs_due <= ? AND w.status != 'ignore' AND w.lemma_key NOT LIKE 'at1:%'
                           ORDER BY w.srs_due ASC, w.lemma_key ASC`, [new Date(now).toISOString()]);
    const out = [];
    for (const w of (rows || [])) {
      if (!w.lemma_key) continue;
      const due = w.srs_due ? Date.parse(w.srs_due) : 0;
      if (!(due <= now)) continue;   // only DUE-now (honest «к повторению»; matches dueCounts.dueNow)
      out.push({
        lemmaKey: String(w.lemma_key), status: String(w.status || ""),
        srs: { due, interval: Number(w.srs_interval) || 0, reps: Number(w.srs_reps) || 0, lapses: Number(w.srs_lapses) || 0,
          stability: w.srs_stability != null ? Number(w.srs_stability) : null,
          difficulty: w.srs_difficulty != null ? Number(w.srs_difficulty) : null,
          reviewedAt: w.srs_reviewed_at ? Date.parse(w.srs_reviewed_at) : null,
          scheme: w.srs_scheme || null },
        source: { textKey: w.srs_text_key || null, sentenceId: w.srs_sentence_id || null,
          orderIndex: (w.srs_order_index == null ? null : Number(w.srs_order_index)), surface: w.srs_surface || null,
          title: w.srs_text_title || null },
      });
    }
    return out;
  } catch (_) { return []; }
}
// T1 — the day's answered items and grade counts, folded from the append-only log so daily
// limits need NO column and stay correct after a cross-device sync. The annul rule mirrors
// FsrsCore.withoutAnnulled exactly: a review/skip row is excluded when an 'annul' row names
// its id in meta.annul_of. `sinceIso` is local midnight computed by the UI.
const _NOT_ANNULLED = `NOT EXISTS (
      SELECT 1 FROM review_log a
       WHERE a.kind = 'annul'
         AND json_valid(a.meta_json)
         AND json_extract(a.meta_json, '$.annul_of') = r.id)`;

export async function getAnsweredSince(sinceIso) {
  const since = String(sinceIso || "").trim();
  if (!since) return [];
  try {
    const rows = await q(
      `SELECT DISTINCT r.item_key FROM review_log r
        WHERE r.kind IN ('review','skip') AND r.reviewed_at >= ? AND ${_NOT_ANNULLED}`, [since]);
    return (rows || []).map((x) => String(x.item_key || "")).filter(Boolean);
  } catch (_) { return []; }
}

// reviews  = every non-annulled graded attempt today (the reviews/day budget);
// newWords = of those, the items whose FIRST-EVER non-annulled review row is also today
//            (the new/day budget). An item can count in both, exactly as Anki counts it.
export async function getDayGradeCounts(sinceIso) {
  const since = String(sinceIso || "").trim();
  if (!since) return { reviews: 0, newWords: 0 };
  try {
    const today = await q(
      `SELECT r.item_key FROM review_log r
        WHERE r.kind IN ('review','skip') AND r.reviewed_at >= ? AND r.item_key NOT LIKE 'at1:%' AND ${_NOT_ANNULLED}`, [since]);   // atlas terms: their own budget (P5)
    const reviews = (today || []).length;
    if (!reviews) return { reviews: 0, newWords: 0 };
    const firsts = await q(
      `SELECT r.item_key, MIN(r.reviewed_at) AS first_at FROM review_log r
        WHERE r.kind = 'review' AND ${_NOT_ANNULLED}
        GROUP BY r.item_key`, []);
    const firstAt = Object.create(null);
    for (const row of (firsts || [])) if (row && row.item_key) firstAt[String(row.item_key)] = String(row.first_at || "");
    let newWords = 0;
    for (const row of (today || [])) {
      const key = String(row.item_key || "");
      const at = firstAt[key];
      if (!at || at >= since) newWords++;
    }
    return { reviews, newWords };
  } catch (_) { return { reviews: 0, newWords: 0 }; }
}

// T2 — the ONE source classifier. Extends the convention already used by
// _PERSONAL_TEXT_PREDICATE and _b6MediaKindSql: read source_meta_json defensively, then
// discriminate. Consumed by BOTH the context harvester and the scope counter — forking it would
// mean the "Ben-Yehuda" a counter reports and the "Ben-Yehuda" a session serves are different sets.
function _sourceClassSql(alias) {
  const safe = `CASE WHEN json_valid(${alias}.source_meta_json) THEN ${alias}.source_meta_json ELSE '{}' END`;
  return {
    cls: `CASE
            WHEN json_type(${safe}, '$.group_corpus')  IS NOT NULL THEN 'group'
            WHEN json_type(${safe}, '$.public_corpus') IS NOT NULL THEN 'public'
            WHEN json_type(${safe}, '$.corpus')        IS NOT NULL THEN 'byehuda'
            ELSE 'mytext'
          END`,
    corpus: `COALESCE(
               json_extract(${safe}, '$.group_corpus.corpus_id'),
               json_extract(${safe}, '$.public_corpus.slug'),
               json_extract(${safe}, '$.corpus.byehuda_id')
             )`,
  };
}

const WORD_CONTEXT_CAP = 8;   // per lemma — enough to break sentence-memory, small enough to stay cheap

// T2 — record verified occurrences of one lemma. source_class/corpus_id are derived IN SQL from
// the joined text, so a row can only exist for a text this device actually holds (an unknown
// text_key inserts nothing — no orphan contexts). Idempotent on (lemma_key, text_key, order_index).
export async function insertWordContexts(lemmaKey, rows, keyerVersion) {
  const lk = String(lemmaKey || "").trim();
  const kv = String(keyerVersion || "").trim();
  const list = Array.isArray(rows) ? rows : [];
  if (!lk || !kv || !list.length) return 0;
  const { cls, corpus } = _sourceClassSql("t");
  let written = 0;
  try {
    const seed = await q(`SELECT COUNT(*) AS n FROM word_context WHERE lemma_key = ?`, [lk]);
    let have = Number(seed && seed[0] && seed[0].n) || 0;
    // Spread the cap ACROSS texts, round-robin. Filling in list order lets one work monopolise
    // the bank: a word met eight times in a single Ben-Yehuda piece would rotate through eight
    // sentences of that one piece, which is better than one frozen sentence but still misses the
    // point — variety of context means variety of SOURCE. Degrades to plain order when the word
    // lives in only one text.
    const byText = new Map();
    for (const row of list) {
      const key = String((row && row.textKey) || "").trim();
      if (!key) continue;
      if (!byText.has(key)) byText.set(key, []);
      byText.get(key).push(row);
    }
    const lanes = Array.from(byText.values());
    const spread = [];
    for (let i = 0; lanes.some((l) => i < l.length); i++) {
      for (const lane of lanes) if (i < lane.length) spread.push(lane[i]);
    }
    // One COUNT before, one after. Counting per row cost three worker round-trips per candidate
    // for a number the final count already gives. The cap is enforced by taking at most
    // (cap - have) candidates: INSERT OR IGNORE makes over-offering harmless, and a candidate
    // that names an unknown text or duplicates an existing row simply writes nothing.
    for (const row of spread.slice(0, Math.max(0, WORD_CONTEXT_CAP - have))) {
      const tk = String((row && row.textKey) || "").trim();
      const surface = String((row && row.surface) || "").trim();
      const oix = row && row.orderIndex != null ? Number(row.orderIndex) : null;
      if (!tk || !surface || oix == null || !Number.isFinite(oix)) continue;
      await r(
        `INSERT OR IGNORE INTO word_context
           (lemma_key, text_key, order_index, sentence_id, surface, source_class, corpus_id, keyer_version, verified_at)
         SELECT ?, t.text_key, ?, ?, ?, ${cls}, ${corpus}, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now')
           FROM texts t WHERE t.text_key = ? AND t.is_archived = 0`,
        [lk, oix, row.sentenceId != null ? String(row.sentenceId) : null, surface, kv, tk]);
    }
    const done = await q(`SELECT COUNT(*) AS n FROM word_context WHERE lemma_key = ?`, [lk]);
    written = Math.max(0, (Number(done && done[0] && done[0].n) || 0) - have);
    return written;
  } catch (_) { return written; }
}

// Contexts for one lemma, in the deterministic order the rotation walks.
export async function getWordContexts(lemmaKey) {
  const lk = String(lemmaKey || "").trim();
  if (!lk) return [];
  try {
    return (await q(
      `SELECT wc.*, t.title AS text_title
         FROM word_context wc
         LEFT JOIN texts t ON t.text_key = wc.text_key AND t.is_archived = 0
        WHERE wc.lemma_key = ?
        ORDER BY wc.source_class ASC, wc.text_key ASC, wc.order_index ASC`, [lk])) || [];
  } catch (_) { return []; }
}

// A canonical-keyer bump invalidates the whole bank: the rows were keyed by a resolver contract
// that no longer holds. Derived data, so invalidation is a delete and reading refills it.
export async function dropStaleWordContexts(currentKeyerVersion) {
  const kv = String(currentKeyerVersion || "").trim();
  if (!kv) return 0;
  try {
    const before = await q(`SELECT COUNT(*) AS n FROM word_context`, []);
    await r(`DELETE FROM word_context WHERE keyer_version <> ?`, [kv]);
    const after = await q(`SELECT COUNT(*) AS n FROM word_context`, []);
    return Math.max(0, (Number(before[0].n) || 0) - (Number(after[0].n) || 0));
  } catch (_) { return 0; }
}

// T2 — the lemma keys that have at least one VERIFIED context inside a scope. This is the whole
// scope mechanism: membership is a property of the CONTEXT BANK, so getDueWithSource stays
// source-neutral (smoke:studio-room-srs guards that) and no second schedule for a word can exist.
//   { kind: 'all' }                          — every banked lemma
//   { kind: 'text',   value: <text_key> }    — one work
//   { kind: 'class',  value: 'byehuda' | 'mytext' | 'group' | 'public' }
//   { kind: 'corpus', value: <corpus_id> }   — one corpus inside a class
export async function getScopedLemmaKeys(scope) {
  const kind = String((scope && scope.kind) || "all");
  const value = scope && scope.value != null ? String(scope.value) : "";
  let where = "", params = [];
  if (kind === "text") { where = "WHERE text_key = ?"; params = [value]; }
  else if (kind === "class") { where = "WHERE source_class = ?"; params = [value]; }
  else if (kind === "corpus") { where = "WHERE corpus_id = ?"; params = [value]; }
  else if (kind !== "all") return [];
  try {
    const rows = await q(`SELECT DISTINCT lemma_key FROM word_context ${where}`, params);
    return (rows || []).map((x) => String(x.lemma_key || "")).filter(Boolean);
  } catch (_) { return []; }
}

// T2 — one row per scope that actually has due words, so the launch screen offers only scopes
// worth choosing. Counts come from the SAME bank the session is served from, so a stated count
// and what the session delivers cannot disagree.
export async function getScopeCounts(nowMs) {
  const now = new Date(Number(nowMs) || 0).toISOString();
  try {
    const rows = await q(
      `SELECT wc.source_class, wc.corpus_id, COUNT(DISTINCT wc.lemma_key) AS due
         FROM word_context wc
         JOIN word_status w ON w.lemma_key = wc.lemma_key
        WHERE w.srs_due IS NOT NULL AND w.srs_due <= ? AND w.status != 'ignore'
        GROUP BY wc.source_class, wc.corpus_id`, [now]);
    const titles = await q(
      `SELECT DISTINCT wc.corpus_id, t.title
         FROM word_context wc LEFT JOIN texts t ON t.text_key = wc.text_key
        WHERE wc.corpus_id IS NOT NULL`, []);
    const titleFor = Object.create(null);
    for (const t of (titles || [])) if (t && t.corpus_id && !titleFor[String(t.corpus_id)]) titleFor[String(t.corpus_id)] = String(t.title || "");
    return (rows || []).map((x) => ({
      id: x.corpus_id ? "corpus:" + x.corpus_id : "class:" + x.source_class,
      source_class: String(x.source_class || ""),
      corpus_id: x.corpus_id != null ? String(x.corpus_id) : null,
      title: x.corpus_id ? (titleFor[String(x.corpus_id)] || "") : "",
      due: Number(x.due) || 0,
    })).filter((x) => x.due > 0);
  } catch (_) { return []; }
}

// (R3, ROOM_DUE_CONTINUITY §3: the sourced-only getDueReviewCount is RETIRED — after the R2
// serve-unsourced ladder the cross-text queue serves schedule-due words with or without a stored
// source, so the CTA reads the same dueCounts.dueNow as the badge; residue honesty moved to the
// click-time «нельзя собрать» empty-state.)
// D2 — fetch a sentence for the cross-text queue: by sentence_id (fast path), else re-anchor by
// text_key + order_index (survives a delete/re-import that regenerated the sentence id — bookmarks pattern).
// Returns the sentence row (he_plain/he_niqqud/ru + default audio_asset_key) or null.
const _SENT_SELECT = `SELECT s.*, aa.asset_key AS audio_asset_key
                        FROM sentences s
                   LEFT JOIN sentence_audio sa ON sa.sentence_id = s.id AND sa.is_default = 1
                   LEFT JOIN audio_assets   aa ON aa.id = sa.audio_id`;
// R2 serve-unsourced (ROOM_DUE_CONTINUITY §3) — candidate sentences containing ANY of the word
// skeletons, for the re-source scan that heals scheduled-but-unsourced words. ONE batched pass:
// the un-indexable infix LIKE pages the sentences table once per session, not once per word
// (critique r4-2). LIKE is only a PREFILTER (substring hits inside longer words); the caller MUST
// token-verify against he_niqqud||he_plain AND identity-gate via the canonical keyer before
// serving or healing. Archived texts excluded; text_key/order_index included so a verified hit
// can be written back as a canonical source. Short-first: cheaper to verify, likelier clean.
export async function findSentencesForWords(skeletons, totalLimit) {
  // R4a: cap raised 16→96 — paradigm-aware needles (≤12 inflected-cell skeletons per word) still
  // page the table ONCE per call; the OR-chain is a per-row predicate, not extra passes.
  const list = Array.from(new Set((skeletons || []).map((s) => String(s || "").trim()).filter(Boolean))).slice(0, 96);
  if (!list.length) return [];
  const n = Math.max(1, Math.min(Number(totalLimit) || 240, 400));
  try {
    return (await q(
      `SELECT s.id, s.text_id, s.order_index, s.he_plain, s.he_niqqud, s.ru,
              t.text_key, t.title AS text_title, aa.asset_key AS audio_asset_key
         FROM sentences s
         JOIN texts t ON t.id = s.text_id AND t.is_archived = 0
    LEFT JOIN sentence_audio sa ON sa.sentence_id = s.id AND sa.is_default = 1
    LEFT JOIN audio_assets   aa ON aa.id = sa.audio_id
        WHERE (${list.map(() => `s.he_plain LIKE ?`).join(" OR ")})
        ORDER BY LENGTH(s.he_plain) ASC
        LIMIT ?`,
      [...list.map((x) => "%" + x + "%"), n])) || [];
  } catch (_) { return []; }
}
export async function getSentenceForReview(sentenceId, textKey, orderIndex) {
  try {
    if (sentenceId) {
      const rows = await q(`${_SENT_SELECT} WHERE s.id = ?`, [String(sentenceId)]);
      if (rows && rows[0]) return _studySentence(rows[0]);
    }
  } catch (_) {}
  try {
    if (textKey && orderIndex != null) {
      const t = await q(`SELECT id FROM texts WHERE text_key = ?`, [String(textKey)]);
      const tid = t && t[0] && t[0].id;
      if (tid) {
        const rows = await q(`${_SENT_SELECT} WHERE s.text_id = ? AND s.order_index = ?`, [String(tid), Number(orderIndex)]);
        if (rows && rows[0]) return _studySentence(rows[0]);
      }
    }
  } catch (_) {}
  return null;
}
export async function getWordStatus(lemmaKey, opts) {
  const lk = String(lemmaKey || "").trim();
  if (!lk) return "";
  try { const rows = await q(`SELECT status FROM word_status WHERE lemma_key = ?`, [lk]); return (rows && rows[0] && String(rows[0].status)) || ""; }
  catch (e) { if (opts?.strict) throw e; return ""; }
}
// Explicit enrollment/marks of a selected form: event + projection + initial source are atomic.
function _learningTargetsRepository() {
  return globalThis.LearningTargetRepository.createRepository({query:q,run:r,exec:x}, globalThis.LearningTargets, globalThis.LemmaCanon);
}
export async function commitLearningTargetMark(input) {
  return _learningTargetsRepository().mark(input);
}
export async function listLearningTargets(parentKey) {
  return _learningTargetsRepository().list(parentKey);
}
export async function getAllWordStatuses(opts) {
  try {
    const rows = await q(`SELECT lemma_key, status FROM word_status WHERE lemma_key NOT LIKE 'at1:%'`, []);
    const out = {};
    for (const w of (rows || [])) if (w.lemma_key) out[String(w.lemma_key)] = String(w.status || "");
    return out;
  } catch (e) { if (opts?.strict) throw e; return {}; }
}

// D7 (migration 059) — daily learning-activity LEDGER (study_day). The single source of truth for the
// soft streak + adaptive daily goal; the streak itself is FOLDED from this ledger by the pure engine
// (ReaderMorph.streakView), never stored here (derived≠asserted). day = 'YYYY-MM-DD' (LOCAL, computed by
// the UI). recordRecall bumps the GENUINE-recall count once per scored answer (NOT skips / teach-views —
// recall≠show); noteAvailable records the largest trainable-pool size seen that day (drives the adaptive
// goal + the 0-available rest-credit). Both UPSERT one row/day; available keeps the per-day MAX.
const _DAYRE = /^\d{4}-\d{2}-\d{2}$/;
export async function recordRecall(dayStr, availableSeen) {
  const d = String(dayStr || "").trim(); if (!_DAYRE.test(d)) return false;
  const av = Math.max(0, Number(availableSeen) || 0);
  try {
    await r(`INSERT INTO study_day (day, recalls, available, updated_at)
             VALUES (?, 1, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT(day) DO UPDATE SET recalls = recalls + 1,
               available = MAX(study_day.available, excluded.available),
               updated_at = excluded.updated_at`, [d, av]);
    return true;
  } catch (_) { return false; }
}
export async function noteAvailable(dayStr, availableSeen) {
  const d = String(dayStr || "").trim(); if (!_DAYRE.test(d)) return false;
  const av = Math.max(0, Number(availableSeen) || 0);
  try {
    await r(`INSERT INTO study_day (day, recalls, available, updated_at)
             VALUES (?, 0, ?, strftime('%Y-%m-%dT%H:%M:%fZ','now'))
             ON CONFLICT(day) DO UPDATE SET available = MAX(study_day.available, excluded.available),
               updated_at = excluded.updated_at`, [d, av]);
    return true;
  } catch (_) { return false; }
}
export async function getStudyDays(sinceDayStr) {
  const since = String(sinceDayStr || "").trim();
  try {
    const rows = _DAYRE.test(since)
      ? await q(`SELECT day, recalls, available FROM study_day WHERE day >= ? ORDER BY day ASC`, [since])
      : await q(`SELECT day, recalls, available FROM study_day ORDER BY day ASC`, []);
    return (rows || []).map((w) => ({ day: String(w.day), recalls: Number(w.recalls) || 0, available: Number(w.available) || 0 }));
  } catch (_) { return []; }
}

// ── Retention P0 — review_log, the append-only EVENT-TRUTH of word memory (migration 041,
// RETENTION_PROGRAM_RECON_2026_07_02.md §3.2). Rows arrive with a CONTENT-DETERMINISTIC id
// (LemmaCanon.reviewId / 'anki:<reviewId>' / 'seed:<item_key>') so INSERT OR IGNORE is a true
// cross-device merge: re-append, re-import and two-device union are all idempotent by PK.
// This layer VALIDATES and stores; it never fabricates ids (an id-less row is refused — the
// caller owns identity, recon B5). Scheduler state stays a derived cache on word_status.srs_*.
// 'annul' (CLG-P2 схема, §1.3 carve-out б): компенсирующее событие с grade NULL — редьюсер
// нейтрален к нему до CLG-P4; хранится, чтобы down-sync (CLG-P3) не терял серверные строки.
// 'mark' (CLG-P3.2, §4.7): ручная ось как append-only событие (status в meta, grade NULL,
// replay-нейтрален) — LWW-редьюсер кросс-девайс оси. Метрики/оптимизатор фильтруют по kind.
const _RL_KINDS = { review: 1, skip: 1, seed: 1, annul: 1, mark: 1, alias: 1 };
// Ф4 · Д8-К3 (docs/planning/word-layer/F4_D8K3_KEY_ALIAS_DESIGN_2026_10_14.md): «old key → new key» is a log event
// (kind 'alias'); the fold rule is KeyAliasCore — the same file the mentor's server requires.
const _KA = () => (typeof globalThis !== "undefined" ? globalThis.KeyAliasCore : null);
let _aliasMapCache = null;
export async function getAliasMap(opts) {
  if (_aliasMapCache) return _aliasMapCache;
  const KA = _KA();
  if (!KA) return new Map();
  let rows = [];
  try { rows = (await q(`SELECT id, item_key, kind, reviewed_at, meta_json FROM review_log WHERE kind = 'alias'`, [])) || []; } catch (e) { if (opts?.strict) throw e; return new Map(); }
  _aliasMapCache = KA.mapFromRows(rows);
  return _aliasMapCache;
}
export async function canonicalKey(itemKey, opts) {
  const KA = _KA(), map = await getAliasMap(opts);
  return KA && map.size ? KA.canonical(map, String(itemKey || "")) : String(itemKey || "");
}
// the history of a word: its own rows and the rows of every key aliased to it (by time); an aliased-away key has none
export async function getReviewLogFolded(itemKey, opts) {
  const KA = _KA(), map = await getAliasMap(opts), key = String(itemKey || "");
  const read = k => opts?.strict ? q("SELECT * FROM review_log WHERE item_key = ? ORDER BY reviewed_at ASC, id ASC", [k]) : getReviewLog(k);
  if (!KA || !map.size) return (await read(key)).filter((r) => r.kind !== "alias");
  if (KA.canonical(map, key) !== key) return [];
  const members = KA.membersOf(map, key);
  if (members.length === 1) return (await read(key)).filter((r) => r.kind !== KA.KIND);
  const rows = await q(`SELECT * FROM review_log WHERE item_key IN (${members.map(() => "?").join(",")}) ORDER BY reviewed_at ASC, id ASC`, members);
  return (rows || []).filter((r) => r.kind !== KA.KIND);
}
// the keys an alias event touches: both ends and the word the old key belonged to before it (read BEFORE appending it)
export async function aliasTouchedKeys(rows, opts) {
  const KA = _KA(); if (!KA) return [];
  const map = await getAliasMap(opts), out = new Set(KA.touchedKeys(rows || []));
  (rows || []).forEach((r) => { if (r && r.kind === KA.KIND) out.add(KA.canonical(map, String(r.item_key || ""))); });
  return Array.from(out).filter(Boolean);
}
// re-project the touched words: schedules from the folded histories; the manual status of a word = the latest mark
// among its keys; an aliased-away key keeps neither (projection-only writes — no new events)
export async function applyAliasProjection(keys, opts) {
  const KA = _KA(); const list = Array.from(new Set((keys || []).map(String).filter(Boolean)));
  // a word that only had the status through the merge loses it on undo (its own keys carry no mark)
  const clearWithoutMark = new Set(((opts && opts.clearWithoutMark) || []).map(String));
  if (!KA || !list.length) return { keys: 0 };
  _aliasMapCache = null;
  const map = await getAliasMap(opts);
  await recomputeSrsFromLog(list, opts);
  let statuses = 0;
  for (const k of list) {
    const target = KA.canonical(map, k);
    if (target !== k) { if (await getWordStatus(k, opts)) { if (await applyWordStatusFromSync(k, "")) statuses++; else if (opts?.strict) throw getDbError() || new Error("MARK_PROJECTION_FAILED"); } continue; }
    let st = await lastMarkStatus(k, opts);
    if (st == null && clearWithoutMark.has(k)) st = "";
    if (st != null && String((await getWordStatus(k, opts)) || "") !== st) { if (await applyWordStatusFromSync(k, st)) statuses++; else if (opts?.strict) throw getDbError() || new Error("MARK_PROJECTION_FAILED"); }
  }
  return { keys: list.length, statuses };
}
function reviewLogInsertArgs(row) {
  const id = row && row.id != null ? String(row.id).trim() : "";
  const itemKey = row && row.item_key != null ? String(row.item_key).trim() : "";
  const at = row && row.reviewed_at != null ? String(row.reviewed_at).trim() : "";
  const source = row && row.source != null ? String(row.source).trim() : "";
  const kind = row && row.kind != null ? String(row.kind) : "review";
  if (!id || !itemKey || !at || !source || !_RL_KINDS[kind] ||
      _badTargetKey(itemKey)) return null;
  const grade = row.grade == null ? null : (Number(row.grade) || 0);
  if (kind !== "seed" && kind !== "annul" && kind !== "mark" && kind !== "alias" && (grade == null || grade < 1 || grade > 4)) return null;
  if (kind === "alias") { const KA = _KA(); if (!KA || !KA.validate(row).ok) return null; }
  const meta = typeof row.meta_json === "string" ? row.meta_json : JSON.stringify(row.meta || {});
  // P7.0a — зеркало серверного annul_without_target (learnerLogRepo): annul без цели —
  // мусор, который сервер вечно реджектит → постоянный count-mismatch и heal-цикл синка.
  if (kind === "annul") {
    let target = null;
    try { const m = JSON.parse(meta); target = m && m.annul_of != null ? String(m.annul_of).trim() : null; } catch (_) {}
    if (!target) return null;
  }
  return [id, itemKey, kind, at, (kind === "seed" || kind === "annul" || kind === "mark" || kind === "alias") ? null : grade, source,
    row.channel != null ? String(row.channel) : null,
    row.latency_ms != null ? (Number(row.latency_ms) || 0) : null, meta];
}
const REVIEW_LOG_INSERT_COLUMNS = "review_log (id, item_key, kind, reviewed_at, grade, source, channel, latency_ms, meta_json)";
const REVIEW_LOG_PLACEHOLDERS = "(?,?,?,?,?,?,?,?,?)";
export async function appendReviewLog(rows) {
  const list = Array.isArray(rows) ? rows : [rows];
  let accepted = 0, refused = 0;
  for (const row of list) {
    const values = reviewLogInsertArgs(row);
    if (!values) { refused++; continue; }
    try {
      await r(`INSERT OR IGNORE INTO ${REVIEW_LOG_INSERT_COLUMNS} VALUES ${REVIEW_LOG_PLACEHOLDERS}`, values);
      if (values[2] === "alias") _aliasMapCache = null;
      accepted++;
    } catch (_) { refused++; }
  }
  return { accepted, refused };
}

// One atomic statement per fetched cloud page; no transaction spanning browser
// or network turns. RETURNING reports only actually inserted IDs. An alias page
// stays sequential in the caller to preserve its before-append canonical mapping.
export async function appendCloudReviewPage(rows) {
  if (!Array.isArray(rows) || !rows.length || rows.length > 500 || rows.some(row => row?.kind === "alias"))
    throw new Error("SYNC_EVENT_PAGE_INVALID");
  const values = rows.map(reviewLogInsertArgs);
  if (values.some(row => !row)) throw new Error("SYNC_EVENT_INVALID");
  const inserted = await q(`INSERT INTO ${REVIEW_LOG_INSERT_COLUMNS}
    VALUES ${values.map(() => REVIEW_LOG_PLACEHOLDERS).join(",")} ON CONFLICT(id) DO NOTHING RETURNING id`, values.flat());
  return { accepted: values.length, insertedIds: inserted.map(row => String(row.id)) };
}

// Room Training premium release — one atomic grade commit. `review_log` is the event truth and
// `word_status.srs_*` is only its projection; an answer must never leave one without the other.
// The asserted manual `status` column is preserved byte-for-byte (a review is not a manual mark).
// No schema change: the transaction uses the existing review_log + word_status contracts.
export async function commitReviewAttempt(input) {
  const row = input && input.row;
  const seedRow = input && input.seedRow;
  const sched = input && input.sched;
  const source = input && input.source && typeof input.source === "object" ? input.source : {};
  const id = row && row.id != null ? String(row.id).trim() : "";
  const itemKey = row && row.item_key != null ? String(row.item_key).trim() : "";
  const kind = row && row.kind != null ? String(row.kind) : "review";
  const reviewedAt = row && row.reviewed_at != null ? String(row.reviewed_at).trim() : "";
  const eventSource = row && row.source != null ? String(row.source).trim() : "";
  const grade = row && row.grade != null ? Number(row.grade) : 0;
  if (!id || !itemKey || !reviewedAt || !eventSource || (kind !== "review" && kind !== "skip") || !(grade >= 1 && grade <= 4) || !sched || typeof sched !== "object" ||
      _badTargetKey(itemKey)) {
    return { committed: false, duplicate: false, error: "REVIEW_COMMIT_INVALID" };
  }
  const due = sched.due != null ? new Date(sched.due).toISOString() : null;
  const reviewedProjectionAt = sched.reviewedAt != null ? new Date(sched.reviewedAt).toISOString() : null;
  const reviewMeta = typeof row.meta_json === "string" ? row.meta_json : JSON.stringify(row.meta || {});
  const textKey = source.textKey != null ? String(source.textKey) : null;
  const sentenceId = source.sentenceId != null ? String(source.sentenceId) : null;
  const orderIndex = source.orderIndex != null ? Number(source.orderIndex) : null;
  const surface = source.surface != null ? String(source.surface) : null;
  let txOpen = false;
  try {
    await x('BEGIN IMMEDIATE;'); txOpen = true;
    const duplicate = await q(`SELECT item_key, kind, grade FROM review_log WHERE id = ? LIMIT 1`, [id]);
    if (duplicate && duplicate.length) {
      const prev = duplicate[0];
      if (String(prev.item_key) !== itemKey || String(prev.kind) !== kind || Number(prev.grade) !== grade) throw new Error("REVIEW_ID_COLLISION");
      await x('ROLLBACK;'); txOpen = false;
      return { committed: false, duplicate: true, eventId: id };
    }
    if (seedRow) {
      const seedId = seedRow.id != null ? String(seedRow.id).trim() : "";
      const seedKey = seedRow.item_key != null ? String(seedRow.item_key).trim() : "";
      const seedAt = seedRow.reviewed_at != null ? String(seedRow.reviewed_at).trim() : "";
      const seedSource = seedRow.source != null ? String(seedRow.source).trim() : "";
      if (!seedId || seedKey !== itemKey || !seedAt || !seedSource || String(seedRow.kind) !== "seed") throw new Error("REVIEW_SEED_INVALID");
      const alreadySeeded = await q(`SELECT 1 x FROM review_log WHERE item_key = ? AND kind = 'seed' LIMIT 1`, [itemKey]);
      if (!alreadySeeded || !alreadySeeded.length) {
        const seedMeta = typeof seedRow.meta_json === "string" ? seedRow.meta_json : JSON.stringify(seedRow.meta || {});
        await r(`INSERT INTO review_log (id, item_key, kind, reviewed_at, grade, source, channel, latency_ms, meta_json)
                 VALUES (?,?,?,?,NULL,?,?,?,?)`,
          [seedId, itemKey, 'seed', seedAt, seedSource, seedRow.channel != null ? String(seedRow.channel) : null,
           seedRow.latency_ms != null ? (Number(seedRow.latency_ms) || 0) : null, seedMeta]);
      }
    }
    await r(`INSERT INTO review_log (id, item_key, kind, reviewed_at, grade, source, channel, latency_ms, meta_json)
             VALUES (?,?,?,?,?,?,?,?,?)`,
      [id, itemKey, kind, reviewedAt, grade, eventSource, row.channel != null ? String(row.channel) : null,
       row.latency_ms != null ? (Number(row.latency_ms) || 0) : null, reviewMeta]);
    await r(
      `INSERT INTO word_status (lemma_key, status, updated_at, srs_due, srs_interval, srs_reps, srs_lapses,
                                srs_text_key, srs_sentence_id, srs_order_index, srs_surface,
                                srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme)
       VALUES (?, '', strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(lemma_key) DO UPDATE SET updated_at=excluded.updated_at,
         srs_due=excluded.srs_due, srs_interval=excluded.srs_interval, srs_reps=excluded.srs_reps, srs_lapses=excluded.srs_lapses,
         srs_text_key=COALESCE(excluded.srs_text_key, srs_text_key), srs_sentence_id=COALESCE(excluded.srs_sentence_id, srs_sentence_id),
         srs_order_index=COALESCE(excluded.srs_order_index, srs_order_index), srs_surface=COALESCE(excluded.srs_surface, srs_surface),
         srs_stability=excluded.srs_stability, srs_difficulty=excluded.srs_difficulty,
         srs_reviewed_at=excluded.srs_reviewed_at, srs_scheme=excluded.srs_scheme`,
      [itemKey, due, Number(sched.interval) || 0, Number(sched.reps) || 0, Number(sched.lapses) || 0,
       textKey, sentenceId, orderIndex, surface,
       sched.stability != null ? Number(sched.stability) : null,
       sched.difficulty != null ? Number(sched.difficulty) : null,
       reviewedProjectionAt, sched.scheme != null ? String(sched.scheme) : "fsrs"]);
    const verify = await q(`SELECT r.id, w.srs_due, w.srs_reps, w.srs_lapses, w.srs_stability, w.srs_difficulty, w.srs_scheme
                              FROM review_log r JOIN word_status w ON w.lemma_key = r.item_key
                             WHERE r.id = ? AND r.item_key = ? LIMIT 1`, [id, itemKey]);
    if (!verify || !verify.length) throw new Error("REVIEW_COMMIT_READBACK_FAILED");
    const stored = verify[0];
    const sameNumber = (a, b) => (a == null && b == null) || Math.abs(Number(a) - Number(b)) < 1e-9;
    if (String(stored.srs_due || "") !== String(due || "") || Number(stored.srs_reps) !== (Number(sched.reps) || 0) ||
        Number(stored.srs_lapses) !== (Number(sched.lapses) || 0) || !sameNumber(stored.srs_stability, sched.stability) ||
        !sameNumber(stored.srs_difficulty, sched.difficulty) || String(stored.srs_scheme || "") !== String(sched.scheme || "fsrs")) {
      throw new Error("REVIEW_COMMIT_PROJECTION_MISMATCH");
    }
    await x('COMMIT;'); txOpen = false;
    return { committed: true, duplicate: false, eventId: id };
  } catch (error) {
    if (txOpen) { try { await x('ROLLBACK;'); } catch (_) {} }
    return { committed: false, duplicate: false, error: "REVIEW_COMMIT_FAILED" };
  }
}
// Read-back for gates, replay (P2) and the retention report (P6). Ordered by reviewed_at then id
// (the deterministic replay tie-break, recon §4.1). Graceful [] pre-migration.
export async function getReviewLog(itemKey, limit) {
  try {
    const lim = Math.max(1, Math.min(100000, Number(limit) || 100000));
    const rows = itemKey
      ? await q(`SELECT * FROM review_log WHERE item_key = ? ORDER BY reviewed_at ASC, id ASC LIMIT ?`, [String(itemKey), lim])
      : await q(`SELECT * FROM review_log ORDER BY reviewed_at ASC, id ASC LIMIT ?`, [lim]);
    return rows || [];
  } catch (_) { return []; }
}
// T4 — bounded reader for the analytics fold. getReviewLog() with no key reads the WHOLE history
// (up to 100k rows); the report only ever looks at a window, so the window is cut in the query
// using ix_review_log_time rather than folded and discarded. `annul` rows are fetched regardless
// of age: an annulment written today can target a review inside the window, and dropping it
// would leave an annulled grade counted.
export async function getReviewLogSince(sinceIso, limit) {
  const since = String(sinceIso || "").trim();
  if (!since) return [];
  const lim = Math.max(1, Math.min(100000, Number(limit) || 50000));
  try {
    return (await q(
      `SELECT * FROM review_log
        WHERE reviewed_at >= ? OR kind = 'annul'
        ORDER BY reviewed_at ASC, id ASC LIMIT ?`, [since, lim])) || [];
  } catch (_) { return []; }
}
// Bounded reader for the Room exercise-stage fold. Fetch only the words in the active session
// (normally <=12), rather than scanning a user's entire append-only history on every launch.
export async function getTrainingStageRows(itemKeys) {
  const keys = Array.from(new Set((itemKeys || []).map((x) => String(x || "").trim()).filter(Boolean))).slice(0, 32);
  if (!keys.length) return [];
  try {
    return (await q(`SELECT item_key, kind, reviewed_at, id, meta_json FROM review_log
                      WHERE item_key IN (${keys.map(() => "?").join(",")})
                        AND kind IN ('mark','review','skip')
                      ORDER BY reviewed_at ASC, id ASC`, keys)) || [];
  } catch (_) { return []; }
}
export async function countReviewLog() {
  try { const rows = await q(`SELECT COUNT(*) c FROM review_log`, []); return Number(rows && rows[0] && rows[0].c) || 0; }
  catch (_) { return 0; }
}

// ── CLG-P3 Browser Sync Bridge primitives (AI_MENTOR_RECON §4.3) ──────────────────────────────
// The outbox IS the log: upload reads review_log by rowid-watermark, so every existing writer
// (checkTrainAnswer, gradeReadingTap, markWordStatus, Studio reviewCard, Anki ingest) is in-scope
// by construction — no separate queue a writer could miss.
export async function getSyncState(k) {
  try { const rows = await q(`SELECT v FROM sync_state WHERE k = ?`, [String(k)]); return rows && rows[0] ? rows[0].v : null; }
  catch (_) { return null; }
}
export async function setSyncState(k, v) {
  try {
    await r(`INSERT INTO sync_state (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v`, [String(k), v == null ? null : String(v)]);
    return true;
  } catch (_) { return false; }
}
// Upload page: rows strictly after the rowid watermark, in rowid (= insertion) order.
export async function listReviewLogAfterRowid(rowid, limit) {
  try {
    const lim = Math.max(1, Math.min(2000, Number(limit) || 400));
    const rows = await q(`SELECT rowid AS rid, * FROM review_log WHERE rowid > ? ORDER BY rowid ASC LIMIT ?`, [Number(rowid) || 0, lim]);
    return rows || [];
  } catch (_) { return []; }
}
// CLG-P5.5 — own texts eligible for artifact sync: «Мои тексты» only. Corpus-materialized
// works (source_meta_json.corpus — the multi-corpus discriminator) are SHIPPED data and are never
// uploaded (privacy + size). P2 (§3.2): архивные СИНКАЮТСЯ (is_archived едет в бандле и
// восстанавливается) — прежний фильтр замораживал серверную копию стейлом И заставлял DOWN-цикл
// скачивать полный артефакт каждого архивного текста КАЖДЫЙ fullSync (localByKey его не видел).
// Local artifact imports restore the authoritative version only at the end of
// the savepoint. Never export, or take a sync inventory, midway through one.
// This lock guards database work only. The direct lesson fetch and bulk network
// requests never hold it.
let artifactDbTail = Promise.resolve();
function withArtifactDbLock(work) {
  const locks = globalThis.navigator?.locks;
  if (locks?.request) return locks.request('linguistpro-artifact-db', work);
  const done = artifactDbTail.then(work);
  artifactDbTail = done.catch(() => {});
  return done;
}
export async function listOwnTextsForSync() {
  return withArtifactDbLock(listOwnTextsForSyncUnlocked);
}
export function exportTextArtifactSnapshot(id, updatedAt, slim) {
  return withArtifactDbLock(async () => {
    const [current] = await q('SELECT updated_at FROM texts WHERE id = ?', [id]);
    if (!current || String(current.updated_at || '') !== String(updatedAt || '')) return null;
    return exportBundle({ textIds: [id], slim });
  });
}
async function listOwnTextsForSyncUnlocked() {
  try {
    const rows = await q(`SELECT id, text_key, title, updated_at, source_meta_json FROM texts`, []);
    const out = [];
    for (const t of (rows || [])) {
      let corpus = false;
      try { const sm = t.source_meta_json ? JSON.parse(t.source_meta_json) : null; corpus = !!(sm && (sm.corpus || sm.group_corpus || sm.public_corpus || sm.study_book)); } catch (_) {}
      if (corpus) continue;
      if (!t.text_key) continue;
      out.push({ id: String(t.id), text_key: String(t.text_key), title: t.title || "", updated_at: String(t.updated_at || "") });
    }
    return out;
  } catch (_) { return []; }
}

// ── Sync-hardening P2 — интент-очередь delete/undelete облачных артефактов (§6.5) ────────────
// Last-intent-wins per key: enqueue снимает ВСЕ pending-интенты этого ключа (Undo после
// удаления гасит delete ДО дренажа — критика F2-3). Таблица, не JSON-блоб (RMW-гонка
// мультивкладки F1-10); дренаж по id в syncArtifacts, обработанные удаляются точечно.
export async function queueArtifactIntent(op, artifactKey, deletedAt) {
  const key = String(artifactKey || '').trim();
  if (!key || (op !== 'delete' && op !== 'undelete')) return false;
  try {
    await r(`DELETE FROM artifact_sync_intents WHERE artifact_key = ?`, [key]);
    await r(`INSERT INTO artifact_sync_intents (op, artifact_key, deleted_at) VALUES (?,?,?)`,
      [op, key, op === 'delete' ? (deletedAt || new Date().toISOString()) : null]);
    return true;
  } catch (_) { return false; }
}
// Вызывается ДО deleteText (после строки ключ не достать). Corpus-тексты не синкаются —
// интент для них не ставится. НЕ вызывается из wipe/rollbackImportedTexts (§6.11).
export async function queueArtifactDeleteForText(textId) {
  try {
    const rows = await q(`SELECT text_key, source_meta_json FROM texts WHERE id = ?`, [String(textId)]);
    const t = rows && rows[0];
    if (!t || !t.text_key) return false;
    try { const sm = t.source_meta_json ? JSON.parse(t.source_meta_json) : null; if (sm && (sm.corpus || sm.group_corpus || sm.public_corpus || sm.study_book)) return false; } catch (_) {}
    return await queueArtifactIntent('delete', t.text_key, new Date().toISOString());
  } catch (_) { return false; }
}
export async function listArtifactIntents() {
  try { return await q(`SELECT id, op, artifact_key, deleted_at FROM artifact_sync_intents ORDER BY id ASC`, []); }
  catch (_) { return []; }
}
export async function removeArtifactIntent(id) {
  try { await r(`DELETE FROM artifact_sync_intents WHERE id = ?`, [Number(id)]); return true; } catch (_) { return false; }
}

// Разовый heal накопленных dangling note_occurrences (§6.6, критика F1-6): у occurrences НЕТ FK
// на text/sentence — сегодняшний delete+reimport-путь годами копил строки с мёртвыми sentence-id
// (заметка «теряла» позицию, growth-метрики инфлировались). Идемпотентен; гейтится sync_state-флагом.
export async function healDanglingOccurrences() {
  try {
    await r(`DELETE FROM note_occurrences WHERE sentence_id IS NOT NULL
               AND sentence_id NOT IN (SELECT id FROM sentences)`, []);
    await r(`DELETE FROM note_occurrences WHERE text_id IS NOT NULL
               AND text_id NOT IN (SELECT id FROM texts)`, []);
    return { ok: true };
  } catch (_) { return { ok: false }; }
}

// Down-sync pre-check: appendReviewLog's OR IGNORE reports "accepted" for dups too, so the sync
// engine needs a real new-vs-dup signal to know WHICH item_keys to recompute (§4.3).
export async function hasReviewLogRow(id) {
  try {
    const rows = await q(`SELECT 1 x FROM review_log WHERE id = ? LIMIT 1`, [String(id || "")]);
    return !!(rows && rows.length);
  } catch (_) { return false; }
}
// D3 helper — seed-once is now an EXISTENCE check by item_key (content-hashed seed ids no longer
// collide by PK, so the old 'seed:<key>' PK backstop can't enforce once-per-item).
export async function hasSeedRow(itemKey) {
  try {
    const rows = await q(`SELECT 1 x FROM review_log WHERE item_key = ? AND kind = 'seed' LIMIT 1`, [String(itemKey || "")]);
    return !!(rows && rows.length);
  } catch (_) { return false; }
}
// Deterministic log fingerprint for the lossless/union gates and reconciliation: sha1 over
// (id, reviewed_at) in (reviewed_at, id) order. Injected hasher keeps this module hash-free.
export async function reviewLogChecksum(sha1Hex) {
  try {
    const rows = await q(`SELECT id, reviewed_at FROM review_log ORDER BY reviewed_at ASC, id ASC`, []);
    const flat = (rows || []).map((w) => w.id + "@" + w.reviewed_at).join("\n");
    return { count: (rows || []).length, sha1: typeof sha1Hex === "function" ? sha1Hex(flat) : null };
  } catch (_) { return { count: 0, sha1: null }; }
}

// ── Retention P4 — merge Anki reviews into the canon log + recompute state (recon §5, D3) ─────
// The SECOND writer of word_status.srs_* (after the recall path). srs-ONLY UPSERT: it recomputes
// the SCHEDULE from the merged review_log but NEVER touches the manual `status` axis (D8-style —
// a review reschedules, it does not assert a manual level) nor the source anchors (COALESCE-safe).
// A brand-new word (reviewed only in Anki, never tracked in the Room) is INSERTed with status ''
// — a pure srs-carrier row whose manual axis stays UNSET (P4.1): the manual-wins overlay in
// getKnownWordStates skips falsy statuses, so an SRS-derived 'known' is not demoted, and the
// bundle merge (Pass 15) drops ''-rows so a carrier never clobbers another device's manual mark.
// (The old 'new' INSERT read as an ASSERTED manual mark and demoted Anki-known words in coverage.)
// `sched` = the projected FSRS state (due ms / interval / reps / lapses / stability / difficulty /
// reviewedAt ms / scheme). Consumers-sweep: getSrsSchedule, getDueWithSource, dueCounts,
// rankByWeakness, the P5 ring/recall ALL read these columns → this writer fills every one so none
// reads a stale projection; ''-status passes every `status != 'ignore'` filter like 'new' did.
export async function updateSrsState(itemKey, sched, opts) {
  const lk = String(itemKey || "").trim();
  if (!lk || !sched || typeof sched !== "object") return false;
  const due = sched.due != null ? new Date(sched.due).toISOString() : null;
  const rvAt = sched.reviewedAt != null ? new Date(sched.reviewedAt).toISOString() : null;
  try {
    await r(
      `INSERT INTO word_status (lemma_key, status, updated_at, srs_due, srs_interval, srs_reps, srs_lapses, srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme)
       VALUES (?, '', strftime('%Y-%m-%dT%H:%M:%fZ','now'), ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(lemma_key) DO UPDATE SET
         srs_due=excluded.srs_due, srs_interval=excluded.srs_interval, srs_reps=excluded.srs_reps, srs_lapses=excluded.srs_lapses,
         srs_stability=excluded.srs_stability, srs_difficulty=excluded.srs_difficulty, srs_reviewed_at=excluded.srs_reviewed_at, srs_scheme=excluded.srs_scheme`,
      [lk, due, Number(sched.interval) || 0, Number(sched.reps) || 0, Number(sched.lapses) || 0,
       sched.stability != null ? Number(sched.stability) : null,
       sched.difficulty != null ? Number(sched.difficulty) : null, rvAt,
       sched.scheme != null ? String(sched.scheme) : "fsrs"]);
    return true;
  } catch (e) { if (opts?.strict) throw e; return false; }
}
// R3.2 (ROOM_DUE_CONTINUITY) — «Сделано сегодня» by the SAME canon the server's getTodayActivity
// uses (learnerGraphRepo): kind='review' ONLY (a skip is not «сделано»), annul-excluded, since the
// local midnight the caller passes. Down-synced agent rows (Telegram/Mini App) live in the same
// local log, so this number CONVERGES with the Mini App home tile once synced — one definition,
// two surfaces. Annul filtering is done in JS (no JSON1 dependency in wa-sqlite builds).
export async function countTodayAllReviews(sinceIso) {
  const since = String(sinceIso || "");
  if (!since) return 0;
  try {
    const ann = new Set();
    for (const a of (await q(`SELECT meta_json FROM review_log WHERE kind = 'annul'`, [])) || []) {
      try { const m = a.meta_json ? JSON.parse(a.meta_json) : null; if (m && m.annul_of) ann.add(String(m.annul_of)); } catch (_) {}
    }
    const rows = await q(`SELECT id FROM review_log WHERE kind = 'review' AND reviewed_at >= ?`, [since]);
    let n = 0;
    for (const r of rows || []) { if (!ann.has(String(r.id))) n++; }
    return n;
  } catch (_) { return 0; }
}
// R3.3 (owner decision 2026-07-11: all-surface стрик) — review-kind rows per DEVICE-LOCAL day,
// annul-excluded. The local log already carries down-synced Telegram/Mini App rows, so this map
// makes the daily goal / streak qualify from EVERY surface — same truth as «Сделано сегодня»,
// bucketed by day. study_day stays the device diary (available/rest-credit source).
export async function countReviewsByLocalDay() {
  try {
    const ann = new Set();
    for (const a of (await q(`SELECT meta_json FROM review_log WHERE kind = 'annul'`, [])) || []) {
      try { const m = a.meta_json ? JSON.parse(a.meta_json) : null; if (m && m.annul_of) ann.add(String(m.annul_of)); } catch (_) {}
    }
    const rows = await q(`SELECT id, reviewed_at FROM review_log WHERE kind = 'review'`, []);
    const out = {};
    for (const r of rows || []) {
      if (ann.has(String(r.id))) continue;
      const d = new Date(r.reviewed_at);
      if (isNaN(d.getTime())) continue;
      const day = d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0");
      out[day] = (out[day] || 0) + 1;
    }
    return out;
  } catch (_) { return {}; }
}
// R1 source-at-mark (ROOM_DUE_CONTINUITY §3) — persist/backfill the SOURCE occurrence on an
// ALREADY-SCHEDULED word without touching status or schedule. `fillOnly` (mark path): write only
// when the word has NO source yet — a mark is incidental, never churns a proven source (R11
// do-no-harm). Non-fillOnly (reading-tap grade): latest-occurrence-wins via COALESCE, matching
// the recall canon in setWordStatus. Scheduled-only guard: a source without a schedule is dead
// weight — the sourced-due queue keys off srs_due anyway.
export async function updateSrsSource(itemKey, source) {
  const lk = String(itemKey || "").trim();
  const src = source && typeof source === "object" ? source : null;
  if (!lk || !src || src.surface == null) return false;   // surface IS the sourced-due marker — required
  const tk = src.textKey != null ? String(src.textKey) : null;
  const sid = src.sentenceId != null ? String(src.sentenceId) : null;
  const oix = src.orderIndex != null ? Number(src.orderIndex) : null;
  const fillOnly = !!src.fillOnly;
  try {
    await r(
      `UPDATE word_status SET
         srs_text_key = COALESCE(?, srs_text_key), srs_sentence_id = COALESCE(?, srs_sentence_id),
         srs_order_index = COALESCE(?, srs_order_index), srs_surface = COALESCE(?, srs_surface)
       WHERE lemma_key = ? AND srs_due IS NOT NULL${fillOnly ? " AND srs_surface IS NULL" : ""}`,
      [tk, sid, oix, String(src.surface), lk]);
    return true;
  } catch (_) { return false; }
}
// P7.0a — «память стёрта» на клиенте (зеркало серверного DELETE в learnerProjectionRepo:79-82;
// блокер adversarial-критики wf_1bf34023: annul-до-пустого-фолда раньше оставлял stale srs_*
// НАВСЕГДА — due-кольцо планировало слово по отменённому грейду). Ручная ось НЕ трогается:
// строка с реальным manual-статусом теряет только srs_*-колонки; чистый ''-carrier (P4.1)
// удаляется целиком — Pass 15 бандл-мерджа такие строки и так дропает.
export async function clearSrsState(itemKey, opts) {
  const lk = String(itemKey || "").trim();
  if (!lk) return false;
  try {
    const rows = await q(`SELECT status FROM word_status WHERE lemma_key = ?`, [lk]);
    if (!rows || !rows.length) return false;
    if (!String(rows[0].status || "")) {
      await r(`DELETE FROM word_status WHERE lemma_key = ? AND (status IS NULL OR status = '')`, [lk]);
    } else {
      // srs_interval/reps/lapses — NOT NULL DEFAULT 0 (мигр. 042) → нейтральные нули;
      // отсутствие расписания консьюмеры читают по srs_due/srs_scheme = NULL.
      await r(
        `UPDATE word_status SET srs_due=NULL, srs_interval=0, srs_reps=0, srs_lapses=0,
           srs_stability=NULL, srs_difficulty=NULL, srs_reviewed_at=NULL, srs_scheme=NULL
         WHERE lemma_key = ?`, [lk]);
    }
    return true;
  } catch (e) { if (opts?.strict) throw e; return false; }
}
// Recompute each item's derived SRS state by REPLAYING its merged review_log (recon B4 oracle:
// state is a fold of the raw log, so a cross-surface merge = replay). PURE fold via the injected
// FsrsCore (browser global); no-op degradation when FC is unavailable (rows are already written —
// the state simply stays until a recompute runs with FC loaded). item_keys that are sentence cards
// ('sent:…') carry no word_status row and are skipped by updateSrsState's lemma-only contract.
// P7.0a: пустой фолд (annul-to-null) ⇒ ОЧИСТКА клиентской проекции (clearSrsState), не continue —
// иначе клиент и сервер расходятся (сервер проекцию удаляет).
export async function recomputeSrsFromLog(itemKeys, opts) {
  const FC = (typeof window !== "undefined") ? window.FsrsCore : null;
  const keys = Array.from(new Set((Array.isArray(itemKeys) ? itemKeys : []).map((k) => String(k || "").trim()).filter(Boolean)));
  if (!FC || typeof FC.replay !== "function") {
    if (opts?.strict && keys.some(key => !key.startsWith("sent:"))) throw new Error("SRS_ENGINE_UNAVAILABLE");
    return { recomputed: 0 };
  }
  let recomputed = 0, cleared = 0;
  for (const key of keys) {
    if (key.indexOf("sent:") === 0) continue;   // sentence-card state lives in srs_cards.meta_json.fsrs, not word_status
    try {
      const rows = await getReviewLogFolded(key, opts);   // Д8-К3: one history per word
      const state = FC.replay(rows);
      if (!state || !(state.stability > 0)) {
        if (await clearSrsState(key, opts)) cleared++;
        continue;
      }
      const sched = {
        due: FC.dueAt(state), interval: FC.intervalFor(state),
        reps: state.reps, lapses: state.lapses, stability: state.stability, difficulty: state.difficulty,
        reviewedAt: state.lastReviewedAt, scheme: "fsrs",
      };
      if (await updateSrsState(key, sched, opts)) recomputed++;
    } catch (e) { if (opts?.strict) throw e; /* legacy best-effort */ }
  }
  return { recomputed, cleared };
}
// Ingest AnkiConnect read-back reviews into the CANON review_log under the shared lemma key, then
// recompute the affected words' state from the merged log (recon §5). Filters (the P0 fixes):
// only real study reviews — type∈{0,1,2} (learn/review/relearn; manual-reschedule type 4 / cram
// dropped + counted), ease∈1..4; the Anki review's OWN timestamp (future-ts clamped, never
// fabricated); id 'anki:<reviewId>' from the payload (survives bundle import). `rows`:
// [{ ankiReviewId, localNoteId, ankiCardId, ts, ease, type, ... }] — the same rows recordAnkiReviews
// gets. Histories MERGE (both an Anki and a Room review of the same word count); state is never
// overwritten, only re-folded. Remote users (no AnkiConnect) never reach here — export stays one-way.
export async function ingestAnkiReviewsToLog(rows) {
  const list = Array.isArray(rows) ? rows : [];
  const out = { ingested: 0, dropped: 0, affected: 0 };
  if (!list.length) return out;
  const LC = (typeof window !== "undefined") ? window.LemmaCanon : null;
  // batch-resolve localNoteId → canonical lemma key via the note body
  const noteIds = Array.from(new Set(list.map((rv) => rv && rv.localNoteId != null ? String(rv.localNoteId) : "").filter(Boolean)));
  const keyByNote = new Map();
  for (const nid of noteIds) {
    try {
      const nr = await q("SELECT body_json FROM notes_v2 WHERE id = ?", [nid]);
      if (nr && nr[0] && nr[0].body_json) { const k = _noteLemmaKey(JSON.parse(nr[0].body_json)); if (k) keyByNote.set(nid, k); }
    } catch (_) {}
  }
  const nowMs = Date.now();
  const affected = new Set();
  for (const rv of list) {
    if (!rv || rv.ankiReviewId == null) { out.dropped++; continue; }
    const itemKey = rv.localNoteId != null ? keyByNote.get(String(rv.localNoteId)) : null;
    const type = Number(rv.type);
    const ease = Number(rv.ease);
    if (!itemKey || !(type === 0 || type === 1 || type === 2) || !(ease >= 1 && ease <= 4)) { out.dropped++; continue; }
    let tsMs = rv.ts ? Date.parse(rv.ts) : (Number(rv.ankiReviewId) || 0);   // review id IS an epoch-ms ts
    if (!tsMs) { out.dropped++; continue; }
    const id = "anki:" + String(rv.ankiReviewId);
    // idempotency: an already-merged review is neither re-ingested nor recomputed (appendReviewLog's
    // OR-IGNORE still reports "accepted", so a content pre-check is the only accurate new-vs-dup signal).
    let exists = false;
    try { const e = await q("SELECT 1 FROM review_log WHERE id = ? LIMIT 1", [id]); exists = !!(e && e.length); } catch (_) {}
    if (exists) continue;
    const clamped = tsMs > nowMs;
    if (clamped) tsMs = nowMs;
    const meta = {
      anki_card_id: rv.ankiCardId != null ? rv.ankiCardId : undefined,
      anki_type: type, scheduler: { scheme: "anki" },
      keyer_version: LC ? LC.KEYER_VERSION : undefined,
    };
    if (clamped) meta.ts_clamped = 1;
    const res = await appendReviewLog({
      id, item_key: itemKey, kind: "review",
      reviewed_at: new Date(tsMs).toISOString(), grade: ease, source: "anki", channel: null, meta,
    });
    if (res && res.accepted >= 1) { out.ingested++; affected.add(itemKey); }
  }
  // recompute the merged state for every touched word (replay → updateSrsState)
  if (affected.size) { try { await recomputeSrsFromLog(Array.from(affected)); } catch (_) {} }
  out.affected = affected.size;
  return out;
}

// ⑤ Anki-sync A2b — full word_study note bodies for the client-side .apkg export (AnkiSrsExport parses
// body_json + dedups by lemma). Returns [{ id, body_json }]. Read-only; graceful [] when notes absent.
export async function listWordStudyNotesForExport() {
  try {
    return await q("SELECT id, body_json FROM notes_v2 WHERE note_type = 'word_study'", []);
  } catch (_) { return []; }
}

// ── R-3.2 Anki Connect sync — apply Anki review state to local srs_cards ──────
// Anki is the authoritative review layer (docs/SRS_STRATEGY_v3_2.md), so we
// mirror its scheduler fields into srs_cards → getLearningStateOverlay /
// getTextLearningCoverage now reflect REAL mastery (was: in-app SM2 stub only),
// and the i+1 frontier is seeded from real data. `states` come from the read
// path v3AnkiFetchWordReviewStates (each already mapped + tied to a CANONICAL
// note via the lp_note_<id> tag). Behaviour:
//   • Note already has a card → overwrite its SM2 fields with Anki's.
//   • Note has NO card but was GENUINELY reviewed in Anki (reps>0 AND
//     (type!==0 OR interval>0)) → materialize one (createCardFromNote) then
//     overwrite. Words merely exported but never studied are SKIPPED — no SRS
//     flood (R2: употребление > формы); the forgotten/reset case (type 0 &
//     ivl 0) is excluded so a reset card never resurrects as "known".
//   • Every touched card is stamped meta_json.anki_managed=true (+ a raw Anki
//     snapshot for provenance/diffing) and is EXCLUDED from the in-app due queue
//     (listTodayCards) — review lives in Anki, no double-review.
//   • Conflict guard: Anki wins UNLESS the local card was reviewed in-app strictly
//     more recently than Anki's last-modified (rare) — then keep the fresh local
//     SM2 numbers but still mark it managed; the next Anki review reasserts Anki.
// Idempotent: re-running converges (last-writer-wins keyed on note id). No writes
// to notes_v2 beyond the createCardFromNote backlink. No migration (meta_json +
// free-text state already exist).
export async function applyAnkiReviewStates(states) {
  const res = { materialized: 0, updated: 0, conflictKeptLocal: 0, skippedNotReviewed: 0, missingNote: 0, suspended: 0 };
  const nowIso = () => new Date().toISOString();
  for (const s of (Array.isArray(states) ? states : [])) {
    const localNoteId = s && s.localNoteId;
    const st = s && s.stat;
    if (!localNoteId || !st) continue;

    const noteRows = await q('SELECT id, srs_card_id FROM notes_v2 WHERE id = ?', [String(localNoteId)]);
    const note = noteRows[0];
    if (!note) { res.missingNote++; continue; }     // exported from another device/profile

    let cardId = note.srs_card_id;
    let materializing = false;
    if (!cardId) {
      const reviewed = (Number(st.reps) || 0) > 0 && (Number(st.anki_type) !== 0 || (Number(st.interval_days) || 0) > 0);
      if (!reviewed) { res.skippedNotReviewed++; continue; }
      try {
        const card = await srs.createCardFromNote(String(localNoteId));
        cardId = card && card.id;
      } catch (_) { cardId = null; }               // free note / no template → skip
      if (!cardId) { res.skippedNotReviewed++; continue; }
      materializing = true;
    }

    const cardRows = await q('SELECT * FROM srs_cards WHERE id = ?', [cardId]);
    const card = cardRows[0];
    if (!card) continue;

    if (st.state === 'suspended') res.suspended++;

    // Conflict guard — strictly-newer in-app review keeps its local SM2 numbers.
    const ankiModMs = (Number(st.anki_mod) || 0) * 1000;
    const localMs = card.last_review_at ? Date.parse(card.last_review_at) : 0;
    const keepLocal = !materializing && localMs && ankiModMs && localMs > ankiModMs;

    // Merge meta_json: preserve existing keys, stamp Anki provenance.
    let meta = {};
    try { meta = card.meta_json ? JSON.parse(card.meta_json) : {}; } catch (_) { meta = {}; }
    meta.anki_managed = true;
    meta.anki = {
      cardId: (Array.isArray(s.cardIds) && s.cardIds.length) ? s.cardIds[0] : null,
      noteId: s.ankiNoteId != null ? s.ankiNoteId : null,
      mod: Number(st.anki_mod) || 0, queue: Number(st.anki_queue), type: Number(st.anki_type),
      syncedFrom: 'ankiconnect',
    };

    if (keepLocal) {
      await r('UPDATE srs_cards SET meta_json = ?, updated_at = ? WHERE id = ?',
        [JSON.stringify(meta), nowIso(), cardId]);
      res.conflictKeptLocal++;
      continue;
    }

    const lastReview = ankiModMs ? new Date(ankiModMs).toISOString() : nowIso();
    await r(
      `UPDATE srs_cards SET state = ?, interval_days = ?, ease_factor = ?, reps = ?, lapses = ?,
         due_date = ?, meta_json = ?, updated_at = ?, last_review_at = ?
       WHERE id = ?`,
      [String(st.state), Number(st.interval_days) || 0, Number(st.ease_factor) || 2.5,
       Number(st.reps) || 0, Number(st.lapses) || 0, st.due_date || null,
       JSON.stringify(meta), nowIso(), lastReview, cardId]
    );
    if (materializing) res.materialized++; else res.updated++;
  }
  return res;
}

// ── R-3.3 Anki Connect sync — persist imported Anki reviews for research ─────
// The retention metric is computed client-side (in-memory) from getReviewsOfCards
// each sync, but we ALSO durably record each review as an `events` row with
// source='anki' so the research-mode layer (which aggregates events.source) can
// chart % Good+ per cohort week over time. Idempotent BY CONSTRUCTION: the event
// id is deterministic (`anki:<ankiReviewId>` — Anki review ids are unique epoch-ms
// timestamps) + INSERT OR IGNORE, so re-syncing the same history never
// double-counts (no fragile high-water mark needed). Best-effort per row.
// `rows`: [{ ankiReviewId, localNoteId, ankiCardId, ts, ease, ivl, lastIvl, type }].
export async function recordAnkiReviews(rows) {
  let attempted = 0;
  for (const rv of (Array.isArray(rows) ? rows : [])) {
    if (!rv || rv.ankiReviewId == null) continue;
    attempted++;
    const id = 'anki:' + String(rv.ankiReviewId);
    const ts = rv.ts || new Date().toISOString();
    try {
      await r(
        `INSERT OR IGNORE INTO events
           (id, ts, event_type, entity_type, entity_id, session_id,
            text_id, sentence_id, note_id, card_id, source, payload_json)
         VALUES (?, ?, 'srs_review', 'note', ?, NULL, NULL, NULL, ?, NULL, 'anki', ?)`,
        [id, ts, rv.localNoteId || null, rv.localNoteId || null,
         JSON.stringify({ grade: Number(rv.ease) || 0, ivl: rv.ivl, last_ivl: rv.lastIvl,
                          type: Number(rv.type), anki_review_id: rv.ankiReviewId,
                          anki_card_id: rv.ankiCardId != null ? rv.ankiCardId : null })]
      );
    } catch (_) { /* best-effort — one bad row can't abort the import */ }
  }
  return { attempted };
}

// ── R-3.5 Anki word-export markers + per-word lifecycle status ───────────────
// Stable, dependency-free 36-radix hash of a string (djb2). Used to detect when
// a note's body changed AFTER it was exported to Anki (the Anki card is stale).
function _djb2(str) {
  let h = 5381;
  const s = String(str || '');
  for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

// Record that word_study notes were exported to an Anki deck (R-3.5). Called by
// the export path on success so the UI can show «📤 В Anki» immediately, before
// any sync. `rows`: [{ note_id, deck_name, model_name, body_json }] — we hash
// body_json HERE so the stale-export check in getWordNoteLifecycle uses the same
// algorithm on the same input. INSERT OR REPLACE → re-export refreshes the
// marker (new hash/timestamp clears the stale flag). Best-effort per row.
export async function recordAnkiWordExports(rows) {
  let recorded = 0;
  const now = new Date().toISOString();
  for (const rv of (Array.isArray(rows) ? rows : [])) {
    if (!rv || !rv.note_id) continue;
    recorded++;
    try {
      await r(
        `INSERT OR REPLACE INTO anki_word_exports
           (note_id, deck_name, model_name, body_hash, exported_at, updated_at)
         VALUES (?,?,?,?,?,?)`,
        [String(rv.note_id), rv.deck_name || null, rv.model_name || null,
         _djb2(rv.body_json || ''), now, now]
      );
    } catch (_) { /* best-effort — never block the export */ }
  }
  return { recorded };
}

// Per-word Anki SRS lifecycle status for a batch of note ids (R-3.5). Composes:
//   • notes_v2 ⋈ srs_cards (state/reps/meta) — was the word reviewed anywhere?
//   • getLearningStateOverlay() (reuse; one query) — known vs learning/needs-work
//   • anki_word_exports — exported to Anki? (the only pre-sync signal)
//   • most-recent events{source:'anki'} grade — last Анки оценка (1–4)
// Status priority: suspended → known/learning (reps>0) → in_anki (exported) →
// created. Read-only; tolerant of missing tables. Returns:
//   { [noteId]: { status, needsWork, grade, gradeAt, exported, exportedAt, deck,
//                 staleExport, reps, lastReviewAt } }
export async function getWordNoteLifecycle(noteIds) {
  const ids = (Array.isArray(noteIds) ? noteIds : []).map(String).filter(Boolean);
  const out = {};
  if (!ids.length) return out;
  const ph = ids.map(() => '?').join(',');

  let noteRows = [];
  try {
    noteRows = await q(
      `SELECT n.id AS note_id, n.body_json AS body_json,
              c.state AS card_state, c.reps AS reps, c.meta_json AS meta_json,
              c.last_review_at AS last_review_at
         FROM notes_v2 n
         LEFT JOIN srs_cards c ON c.id = n.srs_card_id
        WHERE n.id IN (${ph})`, ids);
  } catch (_) { return out; }

  const exp = {};
  try {
    for (const r0 of (await q(`SELECT note_id, deck_name, body_hash, exported_at FROM anki_word_exports WHERE note_id IN (${ph})`, ids) || [])) {
      exp[String(r0.note_id)] = r0;
    }
  } catch (_) {}

  const grade = {};
  try {
    // One bare-column + a single MAX(ts) → SQLite returns the grade from the row
    // with the latest ts (ISO strings sort chronologically). Latest Anki grade.
    for (const r0 of (await q(
      `SELECT note_id, json_extract(payload_json,'$.grade') AS grade, MAX(ts) AS ts
         FROM events
        WHERE source='anki' AND event_type='srs_review' AND note_id IN (${ph})
        GROUP BY note_id`, ids) || [])) {
      grade[String(r0.note_id)] = { grade: Number(r0.grade) || null, ts: r0.ts || null };
    }
  } catch (_) {}

  let overlay = {};
  try { overlay = await getLearningStateOverlay(); } catch (_) {}

  for (const nr of (noteRows || [])) {
    const id = String(nr.note_id);
    const reps = Number(nr.reps) || 0;
    const cs = String(nr.card_state || '').toLowerCase();
    const ex = exp[id];
    const g = grade[id];
    const ov = overlay[id];                      // weak|stale|learning|new|known (carded)
    let staleExport = false;
    if (ex && ex.body_hash) { try { staleExport = _djb2(String(nr.body_json || '')) !== String(ex.body_hash); } catch (_) {} }

    let status;
    if (cs === 'suspended') status = 'suspended';
    else if (reps > 0) status = (ov === 'known' || (!ov && cs === 'review')) ? 'known' : 'learning';
    else if (ex) status = 'in_anki';
    else status = 'created';

    out[id] = {
      status,
      needsWork: ov === 'weak' || ov === 'stale',
      grade: g ? g.grade : null,
      gradeAt: g ? g.ts : null,
      exported: !!ex,
      exportedAt: ex ? ex.exported_at : null,
      deck: ex ? ex.deck_name : null,
      staleExport,
      reps,
      lastReviewAt: nr.last_review_at || null,
    };
  }
  return out;
}

// ── R-1 Anki word-cards — a text's canonical word_study knowledge base ────
// Read-only. Returns every word_study note that OCCURS in this text (positions
// live in note_occurrences; canonical autogen notes have text_id IS NULL), with
// its full body_json plus a representative EXAMPLE = the note's first occurrence
// IN THIS TEXT joined to its sentence (he_niqqud — ru). Real usage from the
// learner's own text is the best pedagogy (R2). The first-occurrence join mirrors
// searchWordNotesWithCanonical (MIN(id) per note, scoped to text_id). NO writes.
export async function getCanonicalWordNotesForText(textId) {
  if (!textId) return [];
  // example_audio_key: the example sentence's existing default audio (same join
  // getSentences uses) — so R-1.5 Anki word-card audio reuses the learner's own
  // sentence audio for free, no re-synthesis (R3/R5).
  const rows = await q(
    `SELECT n.id, n.body_json,
            s.he_niqqud AS example_he, s.he_plain AS example_he_plain, s.ru AS example_ru,
            aa.asset_key AS example_audio_key
       FROM notes_v2 n
       JOIN note_occurrences o
         ON o.note_id = n.id
        AND o.id = (SELECT MIN(o2.id) FROM note_occurrences o2
                     WHERE o2.note_id = n.id AND o2.text_id = ?)
       LEFT JOIN sentences s ON s.id = o.sentence_id
       LEFT JOIN sentence_audio sa ON sa.sentence_id = s.id AND sa.is_default = 1
       LEFT JOIN audio_assets aa ON aa.id = sa.audio_id
      WHERE n.note_type = 'word_study'
      ORDER BY o.id ASC`,
    [String(textId)]
  );
  const mapped = (rows || []).map((r0) => {
    const he = String(r0.example_he || r0.example_he_plain || '').trim();
    const ru = String(r0.example_ru || '').trim();
    const example = he ? (ru ? he + ' — ' + ru : he) : '';
    return {
      id: r0.id, body_json: r0.body_json,
      example_he: he, example_ru: ru, example,
      example_audio_key: r0.example_audio_key ? String(r0.example_audio_key) : '',
    };
  });
  // R-3.8 — per-form mode can produce several notes per lemma; Anki keeps ONE
  // card per lemma (its declension table already shows every form). Collapse by
  // lemma key, keeping the first occurrence (ORDER BY o.id ASC above).
  const seen = new Set();
  const out = [];
  for (const m of mapped) {
    let body = {}; try { body = m.body_json ? JSON.parse(m.body_json) : {}; } catch (_) { body = {}; }
    const k = _noteLemmaKey(body);
    if (k) { if (seen.has(k)) continue; seen.add(k); }
    out.push(m);
  }
  return out;
}

// ── G2 — GLOBAL canonical word-cards (the whole word_study vocabulary) ─────
// Same row shape as getCanonicalWordNotesForText but NOT scoped to a text:
// every word_study note + the EXAMPLE from its FIRST occurrence ANYWHERE
// (MIN(id) across all texts) + that sentence's default audio key. LEFT JOIN
// note_occurrences (matched to the global MIN id) so autogen canonical notes
// that never landed in a saved text — i.e. have NO occurrence — STILL export
// (example empty). This powers the Trainer-wide `.apkg` so the global export
// emits the SAME rich «Word v2» cards as the per-text modal: identical guid
// per lemma ⇒ re-import UPDATES and a lean global deck can never clobber the
// rich Conjugation/Example/Audio fields (audit G2). Lemma-dedup (one card per
// lemma; first occurrence wins). Read-only.
export async function getCanonicalWordNotesAll() {
  const rows = await q(
    `SELECT n.id, n.body_json,
            s.he_niqqud AS example_he, s.he_plain AS example_he_plain, s.ru AS example_ru,
            aa.asset_key AS example_audio_key
       FROM notes_v2 n
       LEFT JOIN note_occurrences o
         ON o.id = (SELECT MIN(o2.id) FROM note_occurrences o2 WHERE o2.note_id = n.id)
       LEFT JOIN sentences s ON s.id = o.sentence_id
       LEFT JOIN sentence_audio sa ON sa.sentence_id = s.id AND sa.is_default = 1
       LEFT JOIN audio_assets aa ON aa.id = sa.audio_id
      WHERE n.note_type = 'word_study'
      ORDER BY n.id ASC`
  );
  const mapped = (rows || []).map((r0) => {
    const he = String(r0.example_he || r0.example_he_plain || '').trim();
    const ru = String(r0.example_ru || '').trim();
    const example = he ? (ru ? he + ' — ' + ru : he) : '';
    return {
      id: r0.id, body_json: r0.body_json,
      example_he: he, example_ru: ru, example,
      example_audio_key: r0.example_audio_key ? String(r0.example_audio_key) : '',
    };
  });
  const seen = new Set();
  const out = [];
  for (const m of mapped) {
    let body = {}; try { body = m.body_json ? JSON.parse(m.body_json) : {}; } catch (_) { body = {}; }
    const k = _noteLemmaKey(body);
    if (k) { if (seen.has(k)) continue; seen.add(k); }
    out.push(m);
  }
  return out;
}

// ── Roots reference table ────────────────────────────────────────────────

// Idempotent seed — inserts roots from the provided array if they're not
// already present. Phase 9.4 will load HEBREW_COMMON_ROOTS_SEED.json and
// call this. For now, exists so app can pre-populate at any time.
export async function seedRoots(entries) {
  for (const e of (Array.isArray(entries) ? entries : [])) {
    if (!e || !e.root_3letter) continue;
    try {
      await r(
        `INSERT OR IGNORE INTO roots (root_3letter, gloss) VALUES (?, ?)`,
        [String(e.root_3letter), e.gloss ?? null]
      );
    } catch (_) { /* skip malformed */ }
  }
}

// Autocomplete for word_study template root field. UNIONs:
//   • seeded roots (no my_note_id needed)
//   • user-noted roots (those with my_note_id set OR appearing as
//     target_kind='root' / target_id in notes_v2)
// Returns up to `limit` matches sorted alphabetically.
export async function searchRootsAutocomplete(prefix, limit = 12) {
  const trimmed = String(prefix || '').trim();
  if (!trimmed) {
    // Empty prefix → return top N user-noted roots first, then most-common
    // seeded roots.
    return q(
      `SELECT root_3letter, gloss, my_note_id IS NOT NULL AS is_user
         FROM roots
        ORDER BY (my_note_id IS NOT NULL) DESC, root_3letter ASC
        LIMIT ?`,
      [limit]
    );
  }
  const like = trimmed + '%';
  return q(
    `SELECT root_3letter, gloss, my_note_id IS NOT NULL AS is_user
       FROM roots
      WHERE root_3letter LIKE ?
      ORDER BY (my_note_id IS NOT NULL) DESC, root_3letter ASC
      LIMIT ?`,
    [like, limit]
  );
}

// ── Cross-text smart-collections (M7) ────────────────────────────────────

// Aggregate counts of notes per smart-collection for a given filter set.
// Returns counts so smart-chips can show numbers/badges:
//   { withNote, audioNoted, srsNoted, byBinyan, byRoot, templated }
export async function getNotesSmartCollectionsSummary() {
  const rows = await q(
    `SELECT
       SUM(CASE WHEN target_kind='sentence' AND note_type='free'                            THEN 1 ELSE 0 END) AS sentenceFree,
       SUM(CASE WHEN audio_anchor_ms IS NOT NULL                                            THEN 1 ELSE 0 END) AS audioNoted,
       SUM(CASE WHEN srs_card_id IS NOT NULL                                                 THEN 1 ELSE 0 END) AS srsNoted,
       SUM(CASE WHEN note_type IN ('word_study','grammar_rule','translation_discrepancy','pronunciation_note') THEN 1 ELSE 0 END) AS templated,
       SUM(CASE WHEN target_kind='root'                                                      THEN 1 ELSE 0 END) AS rootTargeted,
       SUM(CASE WHEN target_kind='binyan'                                                    THEN 1 ELSE 0 END) AS binyanTargeted,
       COUNT(*) AS total
       FROM notes_v2`
  );
  const r0 = rows[0] || {};
  return {
    sentenceFree: Number(r0.sentenceFree || 0),
    audioNoted:   Number(r0.audioNoted   || 0),
    srsNoted:     Number(r0.srsNoted     || 0),
    templated:    Number(r0.templated    || 0),
    rootTargeted: Number(r0.rootTargeted || 0),
    binyanTargeted: Number(r0.binyanTargeted || 0),
    total:        Number(r0.total        || 0),
  };
}

// For each smart-chip, return the matching list of texts for Library
// filter dropdown (ids only, sorted by last_opened_at). Application
// code zips with the list of texts to render filtered Library.
export async function getTextIdsForNotesSmartChip(kind) {
  const predicates = { 'with-note': '1=1', 'audio-noted': 'n.audio_anchor_ms IS NOT NULL',
    'srs-noted': 'n.srs_card_id IS NOT NULL',
    templated: "n.note_type IN ('word_study','grammar_rule','translation_discrepancy','pronunciation_note')" };
  const predicate = predicates[kind];
  if (!predicate) return [];
  return (await q(`SELECT n.text_id FROM notes_v2 n WHERE n.text_id IS NOT NULL AND ${predicate}
    UNION SELECT no.text_id FROM note_occurrences no JOIN notes_v2 n ON n.id=no.note_id
    WHERE no.text_id IS NOT NULL AND ${predicate}`)).map(row=>row.text_id);
}

// ── B8 Reading Journey projections ────────────────────────────────────────
// Read-only, source-neutral views over existing canonical stores. These helpers
// deliberately return only bounded display metadata: no text/note bodies, no new
// persistence, and no learner-event reads. A protected group work is visible only
// when the caller supplies its currently-authorized corpus id.
function _readingJourneyMeta(alias) {
  return `CASE WHEN json_valid(${alias}.source_meta_json) THEN ${alias}.source_meta_json ELSE '{}' END`;
}

function _readingJourneyVisibleSql(alias) {
  const meta = _readingJourneyMeta(alias);
  return `(json_type(${meta}, '$.group_corpus') IS NULL
    OR EXISTS (SELECT 1 FROM json_each(?) journey_auth
                WHERE CAST(journey_auth.value AS TEXT) = CAST(json_extract(${meta}, '$.group_corpus.corpus_id') AS TEXT)))`;
}

function _readingJourneySourceSql(alias) {
  const meta = _readingJourneyMeta(alias);
  return `CASE WHEN json_type(${meta}, '$.group_corpus') IS NOT NULL THEN 'group'
               WHEN json_type(${meta}, '$.corpus') IS NOT NULL THEN 'benyehuda'
               ELSE 'mytext' END`;
}

function _readingJourneyScopeSql(alias) {
  const meta = _readingJourneyMeta(alias);
  return `COALESCE(CAST(json_extract(${meta}, '$.group_corpus.corpus_id') AS TEXT), '')`;
}

function _readingJourneyWorkIdSql(alias) {
  const meta = _readingJourneyMeta(alias);
  return `COALESCE(CAST(json_extract(${meta}, '$.group_corpus.work_id') AS TEXT),
                   CAST(json_extract(${meta}, '$.corpus.byehuda_id') AS TEXT), '')`;
}

function _readingJourneyAuthJson(authorizedGroupIds) {
  const values = Array.isArray(authorizedGroupIds)
    ? authorizedGroupIds.map((value) => String(value || '').trim()).filter(Boolean).slice(0, 96)
    : [];
  return JSON.stringify(Array.from(new Set(values)));
}

export async function getReadingJourneySummary(authorizedGroupIds = []) {
  const auth = _readingJourneyAuthJson(authorizedGroupIds);
  const visible = _readingJourneyVisibleSql('t');
  const rows = await q(
    `SELECT
       (SELECT COUNT(*) FROM bookmarks b JOIN texts t ON t.id = b.text_id
         WHERE COALESCE(t.is_archived, 0) = 0 AND ${visible}) AS bookmarks,
       (SELECT COUNT(*) FROM text_progress tp JOIN texts t ON t.id = tp.text_id
         WHERE COALESCE(t.is_archived, 0) = 0 AND tp.finished_at IS NOT NULL AND ${visible}) AS finished,
       (SELECT COUNT(*) FROM texts t
         WHERE COALESCE(t.is_archived, 0) = 0 AND ${visible}
           AND (EXISTS (SELECT 1 FROM notes_v2 n WHERE n.text_id = t.id)
             OR EXISTS (SELECT 1 FROM note_occurrences no WHERE no.text_id = t.id))) AS notes`,
    [auth, auth, auth],
  );
  const row = rows[0] || {};
  return {
    bookmarks: Math.max(0, Number(row.bookmarks) || 0),
    finished: Math.max(0, Number(row.finished) || 0),
    notes: Math.max(0, Number(row.notes) || 0),
  };
}

export async function listReadingJourneyItems(kind, options = {}) {
  const safeKind = ['bookmark', 'finished', 'note'].includes(String(kind)) ? String(kind) : '';
  if (!safeKind) return { items: [], hasMore: false, hasPrevious: false, offset: 0 };
  const pageLimit = Math.max(1, Math.min(Number(options.limit) || 48, 48));
  const pageOffset = Math.max(0, Math.min(Math.trunc(Number(options.offset) || 0), 100000));
  const requestedSource = ['mytext', 'benyehuda', 'group'].includes(String(options.sourceKind))
    ? String(options.sourceKind)
    : '';
  const auth = _readingJourneyAuthJson(options.authorizedGroupIds);
  const visible = _readingJourneyVisibleSql('t');
  const sourceKind = _readingJourneySourceSql('t');
  const sourceScope = _readingJourneyScopeSql('t');
  const sourceWorkId = _readingJourneyWorkIdSql('t');
  const sourcePredicate = requestedSource ? ` AND ${sourceKind} = ?` : '';
  const params = [auth];
  if (requestedSource) params.push(requestedSource);
  params.push(pageLimit + 1, pageOffset);
  let rows;
  if (safeKind === 'bookmark') {
    rows = await q(
      `SELECT 'bookmark' AS journey_kind, b.id AS item_id, t.id, t.text_key,
              SUBSTR(COALESCE(t.title, b.title, ''), 1, 512) AS title,
              SUBSTR(COALESCE(b.snippet, ''), 1, 320) AS snippet,
              b.sentence_id, b.order_index, b.created_at AS journey_updated_at,
              tp.last_row_idx, tp.finished_at,
              (SELECT COUNT(*) FROM sentences s WHERE s.text_id = t.id) AS n_rows,
              ${sourceKind} AS source_kind, ${sourceScope} AS source_scope,
              ${sourceWorkId} AS source_work_id, 0 AS note_count
         FROM bookmarks b JOIN texts t ON t.id = b.text_id
         LEFT JOIN text_progress tp ON tp.text_id = t.id
        WHERE COALESCE(t.is_archived, 0) = 0 AND ${visible}${sourcePredicate}
        ORDER BY b.created_at DESC, b.id DESC LIMIT ? OFFSET ?`,
      params,
    );
  } else {
    const predicate = safeKind === 'finished'
      ? `tp.finished_at IS NOT NULL`
      : `(EXISTS (SELECT 1 FROM notes_v2 n WHERE n.text_id = t.id)
          OR EXISTS (SELECT 1 FROM note_occurrences no WHERE no.text_id = t.id))`;
    const order = safeKind === 'finished'
      ? `tp.finished_at DESC, t.id DESC`
      : `COALESCE(t.last_opened_at, t.updated_at) DESC, t.id DESC`;
    rows = await q(
      `SELECT '${safeKind}' AS journey_kind, t.id AS item_id, t.id, t.text_key,
              SUBSTR(COALESCE(t.title, ''), 1, 512) AS title,
              '' AS snippet, NULL AS sentence_id, NULL AS order_index,
              COALESCE(tp.finished_at, t.last_opened_at, t.updated_at) AS journey_updated_at,
              tp.last_row_idx, tp.finished_at,
              (SELECT COUNT(*) FROM sentences s WHERE s.text_id = t.id) AS n_rows,
              ${sourceKind} AS source_kind, ${sourceScope} AS source_scope,
              ${sourceWorkId} AS source_work_id,
              ((SELECT COUNT(*) FROM notes_v2 n WHERE n.text_id = t.id)
                + (SELECT COUNT(*) FROM note_occurrences no WHERE no.text_id = t.id)) AS note_count
         FROM texts t LEFT JOIN text_progress tp ON tp.text_id = t.id
        WHERE COALESCE(t.is_archived, 0) = 0 AND ${visible}${sourcePredicate} AND ${predicate}
        ORDER BY ${order} LIMIT ? OFFSET ?`,
      params,
    );
  }
  const hasMore = rows.length > pageLimit;
  return {
    items: rows.slice(0, pageLimit),
    hasMore,
    hasPrevious: pageOffset > 0,
    offset: pageOffset,
  };
}

// ── progress ───────────────────────────────────────────────────────────────

export async function getProgress(textId) {
  const rows = await q('SELECT * FROM text_progress WHERE text_id = ?', [textId]);
  return rows[0] ?? null;
}

export async function setProgress(textId, { last_row_idx, last_step_id }) {
  const now = new Date().toISOString();
  await r(
    `INSERT INTO text_progress (text_id, last_row_idx, last_step_id, updated_at)
     VALUES (?,?,?,?)
     ON CONFLICT(text_id) DO UPDATE SET
       last_row_idx = excluded.last_row_idx,
       last_step_id = excluded.last_step_id,
       updated_at = excluded.updated_at`,
    [textId, last_row_idx ?? null, last_step_id ?? null, now]
  );
  _studyTouched(textId, last_row_idx);
}

// BRR Epic 5 W1 «continue-mark-read» — mark a text as READ (durable, per-text). NARROW UPSERT that
// touches ONLY finished_at + updated_at: the 800ms scroll-writer (setProgress) sets only last_row_idx/
// last_step_id, so the two writers never clobber each other (UPSERT-preserve, inv #2), and a mark never
// lowers last_row_idx. finishedAt defaults to now (ISO). getContinueReading then excludes finished texts.
export async function setTextFinished(textId, finishedAt) {
  const now = new Date().toISOString();
  const ts = finishedAt || now;
  await r(
    `INSERT INTO text_progress (text_id, finished_at, updated_at)
     VALUES (?,?,?)
     ON CONFLICT(text_id) DO UPDATE SET
       finished_at = excluded.finished_at,
       updated_at  = excluded.updated_at`,
    [textId, ts, now]
  );
}

// Un-mark a finished text (the «снять отметку» affordance) — it re-enters the «Продолжить» shelf if it
// still has last_row_idx>0. UPDATE only (no row to create when un-marking); preserves last_row_idx.
export async function clearTextFinished(textId) {
  await r(
    `UPDATE text_progress SET finished_at = NULL, updated_at = ? WHERE text_id = ?`,
    [new Date().toISOString(), textId]
  );
}

// BRR-P2-002 «Продолжить чтение» — texts the reader has progressed into, newest first.
// Joins text_progress (last_row_idx > 0 = past the start) to texts; carries n_rows so the
// Room can show a "% прочитано" chip. The «Продолжить чтение» rail lives on the CORPUS tab home,
// so it must surface only Ben-Yehuda CANON works (source_meta.origin = CANON_ORIGIN) — NOT local
// Studio/user texts (source_meta_json NULL), which leaked in via this source-agnostic query
// (owner 2026-06-27: a Studio «150 Глаголов» appeared among the public canon). json_extract on a
// NULL source_meta_json returns NULL (no error) → those rows fall out of the equality filter.
export async function getContinueReading(limit = 12) {
  return q(
    `SELECT t.id, t.title, t.text_key, tp.last_row_idx AS last_row_idx, tp.updated_at AS updated_at,
            (SELECT COUNT(*) FROM sentences s WHERE s.text_id = t.id) AS n_rows,
            json_extract(t.source_meta_json, '$.public_learning.part.work_id') AS part_work_id
     FROM text_progress tp JOIN texts t ON t.id = tp.text_id
     WHERE COALESCE(t.is_archived, 0) = 0 AND tp.last_row_idx > 0
       AND tp.finished_at IS NULL
       AND json_extract(t.source_meta_json, '$.origin') = ?
     ORDER BY tp.updated_at DESC LIMIT ?`,
    [CANON_ORIGIN, limit]
  );
}

// BRR Epic 5 W1 follow-up (FB-1) — «✓ Прочитанные»: the inverse of getContinueReading. A text the
// reader MARKED finished (end-card «✓ Прочитано» or the Continue dismiss-✓) leaves the Continue shelf
// (finished_at IS NOT NULL) and had NO home — unreachable except by retyping its title (R4 dead-end).
// This surfaces them, newest-finished first. MUST mirror getContinueReading's anti-leak predicate
// VERBATIM (FB-2): the same CANON_ORIGIN + is_archived guards keep a locally-finished Studio/user text
// off the public canon shelf (the 2026-06-27 «150 Глаголов» leak). last_row_idx>0 carries the honest
// %-read so the shelf can label «прочитано» (≥95%) vs «отмечено · N%» (a 12%-dismissed text — FB-3).
export async function getFinishedTexts(limit = 12) {
  return q(
    `SELECT t.id, t.title, t.text_key, tp.last_row_idx AS last_row_idx, tp.finished_at AS finished_at,
            (SELECT COUNT(*) FROM sentences s WHERE s.text_id = t.id) AS n_rows
     FROM text_progress tp JOIN texts t ON t.id = tp.text_id
     WHERE COALESCE(t.is_archived, 0) = 0 AND tp.last_row_idx > 0
       AND tp.finished_at IS NOT NULL
       AND json_extract(t.source_meta_json, '$.origin') = ?
     ORDER BY tp.finished_at DESC LIMIT ?`,
    [CANON_ORIGIN, limit]
  );
}

// ── bookmarks (BRR-P2-003 Reading-Room passage bookmarks) ────────────────────
// A bookmark is a position pointer (text + sentence/row). Denormalised title +
// snippet keep the global shelf and LIKE search body-free. One per (text, sentence).

function _bmId() {
  return (typeof crypto !== 'undefined' && crypto.randomUUID)
    ? crypto.randomUUID()
    : ('bm-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
}

// Returns the bookmark id at this position, or null. `IS` is null-safe so a row with
// no sentence_id still matches.
export async function isBookmarked(textId, sentenceId) {
  const rows = await q(
    'SELECT id FROM bookmarks WHERE text_id = ? AND sentence_id IS ? LIMIT 1',
    [textId, sentenceId ?? null]
  );
  return rows && rows[0] ? rows[0].id : null;
}

// Idempotent add (UNIQUE(text_id, sentence_id) → INSERT OR IGNORE), then refresh the
// denormalised display fields. Returns the canonical id at this position.
export async function addBookmark(bm) {
  const id = _bmId();
  const now = new Date().toISOString();
  await r(
    `INSERT OR IGNORE INTO bookmarks (id, text_id, text_key, sentence_id, order_index, title, snippet, note, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [id, bm.text_id, bm.text_key ?? null, bm.sentence_id ?? null, bm.order_index ?? null,
     bm.title ?? null, bm.snippet ?? null, bm.note ?? null, now]
  );
  await r(
    `UPDATE bookmarks SET snippet = COALESCE(?, snippet), title = COALESCE(?, title),
            order_index = COALESCE(?, order_index), text_key = COALESCE(?, text_key)
       WHERE text_id = ? AND sentence_id IS ?`,
    [bm.snippet ?? null, bm.title ?? null, bm.order_index ?? null, bm.text_key ?? null, bm.text_id, bm.sentence_id ?? null]
  );
  _studyTouched(bm.text_id);
  return (await isBookmarked(bm.text_id, bm.sentence_id)) || id;
}

export async function removeBookmark(textId, sentenceId) {
  await r('DELETE FROM bookmarks WHERE text_id = ? AND sentence_id IS ?', [textId, sentenceId ?? null]);
  _studyTouched(textId);
}

export async function removeBookmarkById(id) {
  const [bm] = await q('SELECT text_id FROM bookmarks WHERE id = ?', [id]);
  await r('DELETE FROM bookmarks WHERE id = ?', [id]);
  _studyTouched(bm?.text_id);
}

// List bookmarks for one text (reading order) or, with no textId, the newest across
// all texts (the global «🔖 Закладки» shelf), carrying the live text title.
export async function listBookmarks(textId, limit = 200) {
  if (textId != null) {
    return q('SELECT * FROM bookmarks WHERE text_id = ? ORDER BY order_index ASC, created_at ASC', [textId]);
  }
  return q(
    `SELECT b.*, t.title AS text_title
       FROM bookmarks b LEFT JOIN texts t ON t.id = b.text_id
      WHERE (t.is_archived IS NULL OR t.is_archived = 0)
      ORDER BY b.created_at DESC LIMIT ?`,
    [limit]
  );
}

// Niqqud is already stripped out of snippets at save time; a plain LIKE over the
// denormalised snippet/note/title is enough (no body fetch).
export async function searchBookmarks(queryStr, limit = 50) {
  if (!queryStr || !queryStr.trim()) return [];
  const like = `%${queryStr.trim()}%`;
  return q(
    `SELECT b.*, t.title AS text_title
       FROM bookmarks b LEFT JOIN texts t ON t.id = b.text_id
      WHERE (b.snippet LIKE ? OR b.note LIKE ? OR b.title LIKE ?)
        AND (t.is_archived IS NULL OR t.is_archived = 0)
      ORDER BY b.created_at DESC LIMIT ?`,
    [like, like, like, limit]
  );
}

// ── nav / resolve ──────────────────────────────────────────────────────────

export async function resolveSentence(id) {
  const rows = await q(
    `SELECT s.*, t.title AS text_title FROM sentences s
     JOIN texts t ON s.text_id = t.id WHERE s.id = ?`, [id]);
  return rows[0] ?? null;
}

export async function resolveNote(id) {
  // Direction 9 Phase 9.1.B: resolve polymorphic notes_v2 row.
  // Returns the legacy sentence-shaped row for sentence-bound free notes
  // (callers like deep-link handlers expect that shape); for polymorphic
  // notes that don't have a single sentence, returns the raw notes_v2 row
  // with text_title and a synthesized he_plain when the target is a sentence.
  const noteRows = await q('SELECT * FROM notes_v2 WHERE id = ?', [id]);
  const note = noteRows[0];
  if (!note) return null;

  // Default — start with the polymorphic row enriched with the text title.
  let textTitle = '';
  if (note.text_id) {
    const t = await q('SELECT title FROM texts WHERE id = ?', [note.text_id]);
    textTitle = (t[0] && t[0].title) || '';
  }

  // Sentence-bound free notes (legacy default) — also return he_plain +
  // sentence_id + the legacy `note` plaintext alias so existing callers
  // (e.g. nav-stack deep-link handler in index.html line 12754) get the
  // shape they expect.
  if (note.target_kind === 'sentence' && note.target_id) {
    const sRows = await q('SELECT he_plain FROM sentences WHERE id = ?', [note.target_id]);
    const hePlain = (sRows[0] && sRows[0].he_plain) || '';
    let plainText = '';
    try {
      const parsed = JSON.parse(note.body_json || '{}');
      plainText = (typeof parsed.markdown === 'string') ? parsed.markdown : '';
    } catch (_) {}
    return {
      ...note,
      text_title: textTitle,
      sentence_id: note.target_id,
      he_plain: hePlain,
      note: plainText,
    };
  }

  return { ...note, text_title: textTitle, sentence_id: null, he_plain: '' };
}

// ── events / history ───────────────────────────────────────────────────────

export async function recordEvent(payload) {
  const id  = crypto.randomUUID();
  const now = new Date().toISOString();
  await r(
    `INSERT INTO events (id, ts, event_type, entity_type, entity_id, session_id,
       text_id, sentence_id, note_id, card_id, source, payload_json)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    [id, now,
     payload.event_type     ?? 'unknown',
     payload.entity_type    ?? null,
     payload.entity_id      ?? null,
     payload.session_id     ?? null,
     payload.text_id        ?? null,
     payload.sentence_id    ?? null,
     payload.note_id        ?? null,
     payload.card_id        ?? null,
     payload.source         ?? null,
     JSON.stringify(payload.payload_json ?? {})]
  );
}

export async function recentActivity(limit = 30) {
  // Dashboard activity feed expects per-row enrichment:
  //   title, level, he_plain, he_niqqud, translit, ru, last_asset_key,
  //   last_seen_at, seen_count.
  // Without these, items render as "(без названия) (пусто) прослушано: 0".
  // We aggregate per (text_id, sentence_id) so a sentence played 5 times
  // shows up once with seen_count = 5 and the latest last_seen_at + asset.
  return q(
    `SELECT
       MAX(e.ts)                                                             AS last_seen_at,
       MAX(e.ts)                                                             AS ts,
       e.text_id                                                             AS text_id,
       e.sentence_id                                                         AS sentence_id,
       COALESCE(t.title, '')                                                 AS title,
       COALESCE(t.title, '')                                                 AS text_title,
       COALESCE(t.level, '')                                                 AS level,
       COALESCE(s.he_plain, '')                                              AS he_plain,
       COALESCE(s.he_niqqud, '')                                             AS he_niqqud,
       COALESCE(s.translit, '')                                              AS translit,
       COALESCE(s.translit_ru, '')                                           AS translit_ru,
       COALESCE(s.ru, '')                                                    AS ru,
       (
         SELECT e2.source FROM events e2
         WHERE e2.text_id = e.text_id AND e2.sentence_id = e.sentence_id
           AND e2.source IS NOT NULL AND e2.source != ''
         ORDER BY e2.ts DESC LIMIT 1
       )                                                                     AS last_asset_key,
       COUNT(*)                                                              AS seen_count,
       MAX(e.event_type)                                                     AS event_type
     FROM events e
     LEFT JOIN texts t      ON e.text_id = t.id
     LEFT JOIN sentences s  ON e.sentence_id = s.id
     WHERE e.text_id IS NOT NULL
     GROUP BY e.text_id, e.sentence_id
     ORDER BY last_seen_at DESC
     LIMIT ?`,
    [limit]
  );
}

// Aggregate analytics over the events table — same shape as the server's
// /api/history/analytics endpoint, so v3DashboardRenderMetrics can render
// without conditional code.
//   { ok, period: { plays, unique_rows, unique_texts, time_ms, active_ms_real },
//          all:    { plays, unique_rows, unique_texts, time_ms, active_ms_real } }
//
// Phase 11.1: `active_ms_real` is heartbeat-derived (real time spent
// active + visible, idle-pruned). `time_ms` legacy field stays as a
// plays × 4000 estimate for backwards-compat with v3.1 dashboards;
// callers should prefer active_ms_real когда оно > 0.
export async function getAnalytics({ days = 7, includeArchived = false } = {}) {
  const sinceMs = Date.now() - Math.max(1, days) * 86400000;
  const sinceIso = new Date(sinceMs).toISOString();
  const archCondition = includeArchived
    ? ''
    : ' AND (t.is_archived IS NULL OR t.is_archived = 0)';
  const baseFrom =
    `FROM events e
     LEFT JOIN texts t ON e.text_id = t.id
     WHERE LOWER(e.event_type) IN ('row_tts','tts_play','play')` + archCondition;

  // Aggregate one window at a time. Single passes are fine for typical
  // event counts (< 100k rows per user).
  async function agg(extraWhere, params) {
    const rows = await q(
      `SELECT
         COUNT(*)                                AS plays,
         COUNT(DISTINCT e.sentence_id)           AS unique_rows,
         COUNT(DISTINCT e.text_id)               AS unique_texts
       ${baseFrom}${extraWhere}`,
      params
    );
    const r = rows[0] || {};
    const plays = Number(r.plays || 0);
    return {
      plays,
      unique_rows: Number(r.unique_rows || 0),
      unique_texts: Number(r.unique_texts || 0),
      time_ms: plays * 4000, // legacy estimate; preserved for backwards-compat
    };
  }
  const period = await agg(' AND e.ts >= ?', [sinceIso]);
  const all    = await agg('', []);

  // Phase 11.1: enrich both windows with heartbeat-derived active time.
  try {
    period.active_ms_real = await getActiveMsReal({ sinceIso });
    all.active_ms_real    = await getActiveMsReal({});
  } catch (_) {
    period.active_ms_real = 0;
    all.active_ms_real    = 0;
  }

  return { ok: true, period, all };
}

// Phase 11.1: heartbeat-derived "real" active milliseconds.
//
// Aggregation rule (v1):
//   For each session:
//     • If session_end exists with payload_json.duration_ms → use it
//       (this captures the precise duration; min(duration_ms, MAX_SESSION_MS)).
//     • Else (orphan session — closed via crash/forced-quit/no end):
//       count session_heartbeat × 30s + 30s baseline for session_start.
//
// Implementation: we approximate by counting all heartbeats × 30000 plus
// session_start × 30000 (initial bit before first heartbeat fires) — this
// is a slight underestimate (misses last 0-30s of unfinished sessions)
// but never overestimates, which is the correct bias for time-spent
// metrics. For sessions that did emit session_end, we replace with their
// payload_json.duration_ms via a second pass.
//
// To keep SQL readable in vanilla SQLite (no JSON window functions), we
// run two queries and combine in JS.
export async function getActiveMsReal({ sinceIso = null } = {}) {
  const HEARTBEAT_MS = 30 * 1000;
  const sinceClause = sinceIso ? ' AND ts >= ?' : '';
  const params = sinceIso ? [sinceIso] : [];

  // Count heartbeats + starts → baseline approximation
  const baselineRows = await q(
    `SELECT
       SUM(CASE WHEN event_type = 'session_heartbeat' THEN 1 ELSE 0 END) AS hb,
       SUM(CASE WHEN event_type = 'session_start'     THEN 1 ELSE 0 END) AS st
     FROM events
     WHERE event_type IN ('session_heartbeat', 'session_start')${sinceClause}`,
    params
  );
  const hbCount = Number((baselineRows[0] || {}).hb || 0);
  const stCount = Number((baselineRows[0] || {}).st || 0);
  let approxMs = (hbCount + stCount) * HEARTBEAT_MS;

  // Replace approximation with precise duration_ms for sessions that
  // emitted session_end. Strategy: for each session_end event, the precise
  // duration_ms supersedes (heartbeats × 30s + start × 30s) for that session.
  // So delta = duration_ms - (hb_in_session + 1) × 30000.
  // We compute via JOIN of session_end with heartbeat counts per session_id.
  const endsRows = await q(
    `SELECT
       e_end.session_id                              AS session_id,
       e_end.payload_json                            AS payload_json,
       (SELECT COUNT(*) FROM events e_hb
         WHERE e_hb.event_type = 'session_heartbeat'
           AND e_hb.session_id = e_end.session_id)   AS hb_in_session
     FROM events e_end
     WHERE e_end.event_type = 'session_end'${sinceClause.replace(/ts/g, 'e_end.ts')}`,
    params
  );

  let delta = 0;
  for (const row of endsRows) {
    let dur = 0;
    try {
      const obj = JSON.parse(row.payload_json || '{}');
      dur = Math.max(0, Math.min(60 * 60 * 1000, Number(obj.duration_ms) || 0));
    } catch (_) {}
    const approxForThisSession = (Number(row.hb_in_session) + 1) * HEARTBEAT_MS;
    delta += (dur - approxForThisSession);
  }

  return Math.max(0, approxMs + delta);
}

// Phase 11.1: per-day active minutes (for future heatmap variant + research
// mode time-of-day distribution). Returns array sorted oldest→newest with
// zero-fill for days без активности.
export async function getActiveMinutesByDay({ days = 30 } = {}) {
  const safeDays = Math.max(1, Math.min(365, Number(days) || 30));
  const sinceMs = Date.now() - safeDays * 86400000;
  const sinceIso = new Date(sinceMs).toISOString();
  const HEARTBEAT_MS = 30 * 1000;

  // Group heartbeats + starts by date; we'll layer session_end precision
  // similar to getActiveMsReal but per-day.
  const baseline = await q(
    `SELECT substr(ts, 1, 10) AS day,
            SUM(CASE WHEN event_type = 'session_heartbeat' THEN 1 ELSE 0 END) AS hb,
            SUM(CASE WHEN event_type = 'session_start'     THEN 1 ELSE 0 END) AS st
     FROM events
     WHERE event_type IN ('session_heartbeat', 'session_start')
       AND ts >= ?
     GROUP BY substr(ts, 1, 10)`,
    [sinceIso]
  );
  const dayMap = new Map();
  for (const row of baseline) {
    const ms = (Number(row.hb || 0) + Number(row.st || 0)) * HEARTBEAT_MS;
    dayMap.set(String(row.day), { ms, day: String(row.day) });
  }

  // Apply session_end precision deltas, attributed to the day session_end
  // fired (since heartbeats spread before that day if session crossed midnight,
  // we accept this small inaccuracy — sessions rarely cross midnight in practice).
  const ends = await q(
    `SELECT substr(e_end.ts, 1, 10) AS day,
            e_end.payload_json AS payload_json,
            (SELECT COUNT(*) FROM events e_hb
              WHERE e_hb.event_type = 'session_heartbeat'
                AND e_hb.session_id = e_end.session_id) AS hb_in_session
     FROM events e_end
     WHERE e_end.event_type = 'session_end'
       AND e_end.ts >= ?`,
    [sinceIso]
  );
  for (const row of ends) {
    let dur = 0;
    try {
      const obj = JSON.parse(row.payload_json || '{}');
      dur = Math.max(0, Math.min(60 * 60 * 1000, Number(obj.duration_ms) || 0));
    } catch (_) {}
    const approxForThisSession = (Number(row.hb_in_session) + 1) * HEARTBEAT_MS;
    const deltaMs = dur - approxForThisSession;
    const day = String(row.day);
    const existing = dayMap.get(day) || { ms: 0, day };
    existing.ms = Math.max(0, existing.ms + deltaMs);
    dayMap.set(day, existing);
  }

  // Zero-fill all days in the window for continuous calendar grids.
  const out = [];
  const today = new Date();
  for (let i = safeDays - 1; i >= 0; i--) {
    const d = new Date(today);
    d.setDate(today.getDate() - i);
    const key = d.toISOString().slice(0, 10);
    const entry = dayMap.get(key);
    out.push({
      date: key,
      active_minutes: Math.round(((entry && entry.ms) || 0) / 60000),
      active_ms: (entry && entry.ms) || 0,
    });
  }
  return out;
}

// Phase 11.1: session-level metrics (for research-mode aggregation in 11B
// and as future Dashboard surface). Returns counts + totals, no per-session
// list.
export async function getSessionMetrics({ days = 7 } = {}) {
  const sinceMs = Date.now() - Math.max(1, days) * 86400000;
  const sinceIso = new Date(sinceMs).toISOString();

  const rows = await q(
    `SELECT
       SUM(CASE WHEN event_type = 'session_start'     THEN 1 ELSE 0 END) AS sessions,
       SUM(CASE WHEN event_type = 'session_heartbeat' THEN 1 ELSE 0 END) AS heartbeats,
       SUM(CASE WHEN event_type = 'session_end'       THEN 1 ELSE 0 END) AS ends,
       COUNT(DISTINCT substr(ts, 1, 10))                                  AS active_days
     FROM events
     WHERE event_type IN ('session_start', 'session_heartbeat', 'session_end')
       AND ts >= ?`,
    [sinceIso]
  );
  const r = rows[0] || {};
  return {
    sessions_count: Number(r.sessions || 0),
    heartbeats_count: Number(r.heartbeats || 0),
    sessions_completed: Number(r.ends || 0),
    sessions_orphaned: Math.max(0, Number(r.sessions || 0) - Number(r.ends || 0)),
    active_days_count: Number(r.active_days || 0),
    active_ms_real: await getActiveMsReal({ sinceIso }),
  };
}

// ── V3 (CVP): Construct-Validity Pluralism — supplementary engagement metrics
//
// Pre-registered as supplementary exploratory analyses on OSF deviation
// log §9.4 (to be added). These two functions provide alternate operational
// definitions of "engagement" alongside `getActiveMsReal()`, enabling a
// multitrait-multimethod (Campbell & Fiske 1959) report in thesis §6.7:
//
//   - `getActiveMsReal()`        — interactive engagement (existing primary)
//   - `getAudioExposureMs()`     — passive listening exposure (this fn)
//   - `getTextExposureMs()`      — passive reading exposure   (this fn)
//
// `active_minutes_real` definition is INTENTIONALLY UNCHANGED. The V3 design
// adds two new derived metrics emitted by the daily aggregator, NOT a
// retrofit of the primary engagement construct. This preserves the OSF-
// locked H1 primary test definition and avoids mid-study construct drift.
//
// Privacy: both functions read pre-existing event types already collected
// under the current consent envelope. No new event types; derivation is
// cosmetic per RESEARCH_CONSENT_RULE §3 — no CONSENT_VERSION bump.

// Sum of audio playback durations from `play_audio` events (milliseconds).
// Captures passive listening that `getActiveMsReal()` deliberately excludes.
export async function getAudioExposureMs({ sinceIso = null } = {}) {
  const cutoff = sinceIso ?? new Date(Date.now() - 7 * 86400000).toISOString();
  const rows = await q(
    `SELECT payload_json FROM events
       WHERE event_type = 'play_audio' AND ts >= ?`,
    [cutoff]
  );
  let totalMs = 0;
  for (const r of rows) {
    try {
      const obj = JSON.parse(r.payload_json || '{}');
      totalMs += Math.max(0, Number(obj.duration_ms) || 0);
    } catch (_) {}
  }
  return totalMs;
}

// Sum of text-open dwell time from `text_open`/`text_close` event pairs
// (milliseconds). Captures passive reading exposure. Orphan opens (without
// a matching close) get a 5-minute imputation matching the idle-gate
// constant. Documented caveat in thesis §6.7.
const TEXT_EXPOSURE_DEFAULT_DWELL_MS = 5 * 60 * 1000;
export async function getTextExposureMs({ sinceIso = null } = {}) {
  const cutoff = sinceIso ?? new Date(Date.now() - 7 * 86400000).toISOString();
  const closeRows = await q(
    `SELECT payload_json FROM events
       WHERE event_type = 'text_close' AND ts >= ?`,
    [cutoff]
  );
  let closedDwellMs = 0;
  for (const r of closeRows) {
    try {
      const obj = JSON.parse(r.payload_json || '{}');
      closedDwellMs += Math.max(0, Number(obj.duration_ms) || 0);
    } catch (_) {}
  }
  const openCountRow = await q(
    `SELECT COUNT(*) AS n FROM events
       WHERE event_type = 'text_open' AND ts >= ?`,
    [cutoff]
  );
  const closeCountRow = await q(
    `SELECT COUNT(*) AS n FROM events
       WHERE event_type = 'text_close' AND ts >= ?`,
    [cutoff]
  );
  const openCount  = Number((openCountRow[0]  || {}).n || 0);
  const closeCount = Number((closeCountRow[0] || {}).n || 0);
  const orphanOpens = Math.max(0, openCount - closeCount);
  const imputedDwellMs = orphanOpens * TEXT_EXPOSURE_DEFAULT_DWELL_MS;
  return closedDwellMs + imputedDwellMs;
}

// ── Direction 5: Activity heatmap (Premium Release v3.1.0) ────────────
// GitHub-contributions-style heatmap of daily play activity over the
// last N days. Returns an array of { date: 'YYYY-MM-DD', count } in
// chronological order (oldest first). Days with zero events are still
// included so the calendar grid stays continuous.
export async function getActivityHeatmap({ days = 30 } = {}) {
  const safeDays = Math.max(1, Math.min(365, Number(days) || 30));
  const sinceMs = Date.now() - safeDays * 86400000;
  const sinceIso = new Date(sinceMs).toISOString();

  // Group events by date string (YYYY-MM-DD). SQLite supports
  // substr(ts, 1, 10) since `ts` is stored as ISO8601.
  const rows = await q(
    `SELECT substr(ts, 1, 10) AS day, COUNT(*) AS count
       FROM events
      WHERE LOWER(event_type) IN ('row_tts','tts_play','play')
        AND ts >= ?
      GROUP BY day
      ORDER BY day ASC`,
    [sinceIso]
  );
  const map = new Map();
  for (const r of rows) map.set(String(r.day), Number(r.count) || 0);

  // Materialize a continuous date grid so empty days show in the heatmap.
  const out = [];
  const now = new Date();
  for (let i = safeDays - 1; i >= 0; i--) {
    const d = new Date(now.getTime() - i * 86400000);
    const yyyy = d.getFullYear();
    const mm = String(d.getMonth() + 1).padStart(2, '0');
    const dd = String(d.getDate()).padStart(2, '0');
    const key = `${yyyy}-${mm}-${dd}`;
    out.push({ date: key, count: map.get(key) || 0 });
  }
  return out;
}

// ── Direction 5: Smart-sort helpers (Library filter chips) ────────────
// Foundation queries for the new Library filters. Each returns a list
// of text_id strings that match the criterion. Library UI wires these
// into chips ("Recently opened" already exists; these are new).

// "Struggling" — texts where ≥ 30% of SRS reviews resulted in 'again'
// (the worst grade). Threshold stays generous so we surface texts that
// genuinely need more practice without flooding the filter.
//
// PREMIUM ENHANCEMENT (migration 020): result merged with manually-
// tagged texts so users can override the SRS-derived classification.
// Manual-tagged-as-mastered EXCLUDES from struggling even if SRS data
// would have included it — explicit user intent wins.
export async function getStrugglingTexts({ minReviews = 5, errorThreshold = 0.3 } = {}) {
  const auto = await q(
    `SELECT s.text_id AS text_id,
            COUNT(*) AS reviews,
            SUM(CASE WHEN re.rating = 'again' THEN 1 ELSE 0 END) AS errors
       FROM srs_review_events re
       JOIN srs_cards c ON re.card_id = c.id
       JOIN sentences s ON c.source_sentence_id = s.id
      GROUP BY s.text_id
     HAVING reviews >= ?
        AND CAST(errors AS REAL) / reviews >= ?`,
    [minReviews, errorThreshold]
  );
  // manual overrides: own texts carry manual_smart_tag in-row; CORPUS texts carry it in the
  // text_user_meta overlay (mig 061, keyed by text_key) — union both homes (Studio↔Room compat Ф1)
  const manualStruggling = await q(`SELECT id FROM texts WHERE manual_smart_tag = 'struggling'
    UNION SELECT t.id FROM texts t JOIN text_user_meta m ON m.text_key = t.text_key WHERE m.manual_smart_tag = 'struggling'`);
  const manualMastered = await q(`SELECT id FROM texts WHERE manual_smart_tag = 'mastered'
    UNION SELECT t.id FROM texts t JOIN text_user_meta m ON m.text_key = t.text_key WHERE m.manual_smart_tag = 'mastered'`);
  const out = new Set();
  for (const r of auto) out.add(String(r.text_id));
  for (const r of manualStruggling) out.add(String(r.id));
  // Explicit "mastered" override removes from struggling.
  for (const r of manualMastered) out.delete(String(r.id));
  return Array.from(out);
}

// "Mastered" — texts where every linked SRS card has reached the
// "review" stage (no longer in 'new' or 'learning'). Inversion of
// the Anki "learning" set.
//
// PREMIUM ENHANCEMENT (migration 020): merged with manual override.
export async function getMasteredTexts() {
  const auto = await q(
    `SELECT s.text_id AS text_id,
            COUNT(c.id) AS total,
            SUM(CASE WHEN c.state = 'review' THEN 1 ELSE 0 END) AS mastered
       FROM srs_cards c
       JOIN sentences s ON c.source_sentence_id = s.id
      GROUP BY s.text_id
     HAVING total > 0 AND total = mastered`
  );
  // union in-row + overlay homes (see getStrugglingTexts note; Studio↔Room compat Ф1)
  const manualMastered = await q(`SELECT id FROM texts WHERE manual_smart_tag = 'mastered'
    UNION SELECT t.id FROM texts t JOIN text_user_meta m ON m.text_key = t.text_key WHERE m.manual_smart_tag = 'mastered'`);
  const manualStruggling = await q(`SELECT id FROM texts WHERE manual_smart_tag = 'struggling'
    UNION SELECT t.id FROM texts t JOIN text_user_meta m ON m.text_key = t.text_key WHERE m.manual_smart_tag = 'struggling'`);
  const out = new Set();
  for (const r of auto) out.add(String(r.text_id));
  for (const r of manualMastered) out.add(String(r.id));
  // Explicit "struggling" override removes from mastered.
  for (const r of manualStruggling) out.delete(String(r.id));
  return Array.from(out);
}

// ── Studio↔Room compat Ф1 (D-B, mig 061): the personal metadata OVERLAY for corpus texts ──
// Canon rows are never edited (R9 derived≠asserted); the learner's tags/level/тема/smart-override
// live here keyed by the STABLE text_key (survives delete/re-import/re-shard — bookmarks pattern).
// The Studio metadata modal writes ALL owned fields in one upsert (it always submits the full
// personal set); nothing else writes this table — no partial-clobber window (UPSERT lesson).
export async function getTextUserMeta(textKey) {
  if (!textKey) return null;
  const rows = await q('SELECT * FROM text_user_meta WHERE text_key = ?', [String(textKey)]);
  return rows[0] ?? null;
}
export async function listTextUserMeta() {
  return q('SELECT * FROM text_user_meta');
}
export async function upsertTextUserMeta(textKey, { level = null, tags_json = null, topic = null, manual_smart_tag = null } = {}) {
  if (!textKey) throw new Error('upsertTextUserMeta: textKey is required');
  const safeTag = (manual_smart_tag === 'struggling' || manual_smart_tag === 'mastered') ? manual_smart_tag : null;
  const now = new Date().toISOString();
  await r(
    `INSERT INTO text_user_meta (text_key, level, tags_json, topic, manual_smart_tag, updated_at)
     VALUES (?,?,?,?,?,?)
     ON CONFLICT(text_key) DO UPDATE SET
       level = excluded.level, tags_json = excluded.tags_json, topic = excluded.topic,
       manual_smart_tag = excluded.manual_smart_tag, updated_at = excluded.updated_at`,
    [String(textKey), level, tags_json, topic, safeTag, now]
  );
  return getTextUserMeta(textKey);
}

// PREMIUM Direction 5 enhancement: manual smart-tag setter/getter.
// Tag values: null (auto), 'struggling', 'mastered'. Anything else
// is normalised to null.
export async function setManualSmartTag(textId, tag) {
  const safe = (tag === 'struggling' || tag === 'mastered') ? tag : null;
  const now = new Date().toISOString();
  await r(
    `UPDATE texts SET manual_smart_tag = ?, updated_at = ? WHERE id = ?`,
    [safe, now, String(textId)]
  );
  return { ok: true, tag: safe };
}
export async function getManualSmartTag(textId) {
  const rows = await q(`SELECT manual_smart_tag FROM texts WHERE id = ? LIMIT 1`, [String(textId)]);
  return rows.length ? (rows[0].manual_smart_tag || null) : null;
}

// "New since last visit" — texts created since localStorage marker.
// Caller passes the marker; helper just filters texts.
export async function getTextsCreatedAfter(sinceIso) {
  if (!sinceIso) return [];
  const rows = await q(
    `SELECT id FROM texts
      WHERE created_at >= ?
      ORDER BY created_at DESC`,
    [String(sinceIso)]
  );
  return rows.map((r) => String(r.id));
}

// ── audio assets ───────────────────────────────────────────────────────────

// Shared single/batch upsert semantics; the caller still owns any transaction.
async function upsertAudioAssets(assets) {
  const result = new Map();
  for (let offset = 0; offset < assets.length; offset += 50) {
    const chunk = assets.slice(offset, offset + 50), now = new Date().toISOString();
    await r(
      `INSERT INTO audio_assets (id, asset_key, asset_type, relative_path, mime, duration_ms, size_bytes, tts_profile_json, created_at, last_used_at)
       VALUES ` + chunk.map(() => '(?,?,?,?,?,?,?,?,?,?)').join(',') + `
       ON CONFLICT(asset_key) DO UPDATE SET
         relative_path = excluded.relative_path,
         mime = excluded.mime,
         duration_ms = COALESCE(excluded.duration_ms, audio_assets.duration_ms),
         size_bytes = COALESCE(excluded.size_bytes, audio_assets.size_bytes),
         tts_profile_json = COALESCE(excluded.tts_profile_json, audio_assets.tts_profile_json),
         last_used_at = excluded.last_used_at`,
      chunk.flatMap(asset => [asset.id, asset.asset_key, asset.asset_type ?? 'row',
        asset.relative_path ?? `audio-cache/${asset.asset_key}.mp3`, asset.mime ?? 'audio/mpeg',
        asset.duration_ms ?? null, asset.size_bytes ?? null, asset.tts_profile_json ?? null, now, now])
    );
    const rows = await q('SELECT * FROM audio_assets WHERE asset_key IN (' + chunk.map(() => '?').join(',') + ')', chunk.map(asset => asset.asset_key));
    rows.forEach(row => result.set(String(row.asset_key), row));
  }
  return result;
}

export async function upsertAudioAsset(asset) {
  return (await upsertAudioAssets([asset])).get(String(asset.asset_key)) ?? null;
}

export async function linkSentenceAudio(sentenceId, audioId, isDefault = 1) {
  await r(
    `INSERT INTO sentence_audio (sentence_id, audio_id, is_default) VALUES (?,?,?)
     ON CONFLICT(sentence_id, audio_id) DO UPDATE SET is_default = excluded.is_default`,
    [sentenceId, audioId, isDefault]
  );
  if (isDefault) {
    await r('UPDATE sentence_audio SET is_default = 0 WHERE sentence_id = ? AND audio_id != ?',
      [sentenceId, audioId]);
  }
}

export async function getDefaultAudioMap(textId) {
  const rows = await q(
    `SELECT sa.sentence_id, aa.asset_key FROM sentence_audio sa
     JOIN audio_assets aa ON sa.audio_id = aa.id
     JOIN sentences s ON sa.sentence_id = s.id
     WHERE s.text_id = ? AND sa.is_default = 1`,
    [textId]
  );
  const map = {};
  for (const row of rows) map[row.sentence_id] = row.asset_key;
  return map;
}

// ── SRS (карточки, сессии) ─────────────────────────────────────────────────

export const srs = {

  async listTemplates() {
    return q('SELECT * FROM srs_card_templates WHERE is_active = 1 ORDER BY sort_order');
  },

  async listCards({ state, limit = 200 } = {}) {
    if (state) {
      return q('SELECT * FROM srs_cards WHERE state = ? ORDER BY due_date LIMIT ?', [state, limit]);
    }
    return q('SELECT * FROM srs_cards ORDER BY due_date LIMIT ?', [limit]);
  },

  async createCard({ id, entity_type, entity_id, template_id, source_sentence_id, source_note_id }) {
    const now = new Date().toISOString();
    await r(
      `INSERT OR IGNORE INTO srs_cards (id, entity_type, entity_id, template_id, source_sentence_id, source_note_id, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [id ?? crypto.randomUUID(), entity_type, entity_id, template_id,
       source_sentence_id ?? null, source_note_id ?? null, now, now]
    );
  },

  async generateCardsForSentence(sentenceId) {
    const templates = await q("SELECT id FROM srs_card_templates WHERE is_active = 1 AND card_kind = 'sentence'");
    for (const tpl of templates) {
      await srs.createCard({
        id: crypto.randomUUID(),
        entity_type: 'sentence',
        entity_id: sentenceId,
        template_id: tpl.id,
        source_sentence_id: sentenceId,
      });
    }
  },

  // Phase 9.3.C — create an SRS card from a templated note. Picks the
  // matching note-card template by code (`note_<note_type>` per migration
  // 026), inserts srs_cards with entity_type='note', sets the back-pointer
  // on notes_v2.srs_card_id, and returns the new card row. If the note
  // already has srs_card_id pointing at an existing card, return that card
  // unchanged (re-conversion is a no-op in v3.2 — multi-card-per-note is a
  // v3.3 epic). For 'free' notes, throws — free notes don't have a natural
  // front/back mapping.
  async createCardFromNote(noteId) {
    if (!noteId) throw new Error('createCardFromNote: noteId required');
    const noteRows = await q('SELECT * FROM notes_v2 WHERE id = ?', [noteId]);
    const note = noteRows[0];
    if (!note) throw new Error('createCardFromNote: note not found');
    const nt = String(note.note_type || 'free');
    if (nt === 'free') {
      throw new Error('createCardFromNote: free notes cannot be converted (no template)');
    }
    // Already converted — return existing card.
    if (note.srs_card_id) {
      const existing = await q('SELECT * FROM srs_cards WHERE id = ?', [note.srs_card_id]);
      if (existing.length) return existing[0];
    }
    const tplCode = 'note_' + nt;
    const tplRows = await q('SELECT id FROM srs_card_templates WHERE code = ? LIMIT 1', [tplCode]);
    if (!tplRows.length) throw new Error('createCardFromNote: template not found for code=' + tplCode);
    const cardId = crypto.randomUUID();
    const now = new Date().toISOString();
    await r(
      `INSERT INTO srs_cards (id, entity_type, entity_id, template_id, source_note_id, created_at, updated_at)
       VALUES (?, 'note', ?, ?, ?, ?, ?)`,
      [cardId, noteId, tplRows[0].id, noteId, now, now]
    );
    // Link back from note.
    await r(
      `UPDATE notes_v2 SET srs_card_id = ?, updated_at = ? WHERE id = ?`,
      [cardId, now, noteId]
    );
    const cardRows = await q('SELECT * FROM srs_cards WHERE id = ?', [cardId]);
    return cardRows[0] ?? null;
  },

  // R2.2 — sweep srs_cards whose template_id no longer matches the linked
  // note's current note_type. Such cards exist in databases where a note
  // was type-converted before the R2.2 convertNoteType behavior drop-on-
  // convert landed; they render as "Prompt: No prompt available" in the
  // trainer because the new body shape doesn't fill the template schema.
  // Idempotent; safe to call on every trainer open.
  async cleanupOrphanedNoteCards() {
    try {
      const orphaned = await q(
        `SELECT c.id AS card_id, n.id AS note_id, c.template_id, n.note_type
           FROM srs_cards c
           JOIN notes_v2 n ON n.id = c.source_note_id
           JOIN srs_card_templates t ON t.id = c.template_id
          WHERE c.entity_type = 'note'
            AND t.code != ('note_' || n.note_type)`,
        []
      );
      let dropped = 0;
      for (const row of orphaned) {
        try { await r('DELETE FROM srs_review_events WHERE card_id = ?', [row.card_id]); } catch (_) {}
        try { await r('DELETE FROM srs_cards WHERE id = ?', [row.card_id]); } catch (_) {}
        try { await r('UPDATE notes_v2 SET srs_card_id = NULL WHERE id = ? AND srs_card_id = ?', [row.note_id, row.card_id]); } catch (_) {}
        dropped++;
      }
      return { dropped };
    } catch (e) {
      console.warn('cleanupOrphanedNoteCards failed:', e && e.message ? e.message : e);
      return { dropped: 0, error: String(e && e.message ? e.message : e) };
    }
  },

  async listTodayCards() {
    const today = new Date().toISOString().slice(0, 10);
    return q(
      `SELECT c.*, s.he_plain, s.ru, s.translit, s.he_niqqud, s.translit_ru,
         t.title AS text_title, tpl.code AS template_code, tpl.label AS template_label,
         tpl.front_schema_json, tpl.back_schema_json, tpl.answer_mode
       FROM srs_cards c
       LEFT JOIN sentences s ON c.source_sentence_id = s.id
       LEFT JOIN texts t ON s.text_id = t.id
       JOIN srs_card_templates tpl ON c.template_id = tpl.id
       WHERE c.state IN ('new','learning','review','relearning')
         AND (c.due_date IS NULL OR c.due_date <= ?)
         -- R-3.2: Anki-managed cards are reviewed in Anki (the authoritative
         -- review layer) → keep them out of the in-app queue (no double-review).
         AND COALESCE(json_extract(c.meta_json,'$.anki_managed'), 0) <> 1
       ORDER BY CASE c.state WHEN 'learning' THEN 0 WHEN 'relearning' THEN 1 WHEN 'review' THEN 2 ELSE 3 END,
                c.due_date ASC
       LIMIT 100`,
      [today]
    );
  },

  async todaySummary() {
    const today = new Date().toISOString().slice(0, 10);
    const rows = await q(
      `SELECT
         COUNT(*) AS total,
         SUM(CASE WHEN state = 'new' THEN 1 ELSE 0 END) AS new_count,
         SUM(CASE WHEN state IN ('learning','relearning') THEN 1 ELSE 0 END) AS learning_count,
         SUM(CASE WHEN state = 'review' THEN 1 ELSE 0 END) AS review_count
       FROM srs_cards
       WHERE state != 'suspended' AND (due_date IS NULL OR due_date <= ?)`,
      [today]
    );
    return rows[0] ?? { total: 0, new_count: 0, learning_count: 0, review_count: 0 };
  },

  async reviewCard(cardId, rating) {
    // Include text_id via sentence FK so we can attribute the srs_review
    // event to a specific text without a follow-up query (Phase 11.0).
    // Retention P0: also fetch order_index + text_key (sentence cards) and the note body
    // (note cards) so this review can land in review_log under the CANONICAL item key.
    const rows = await q(
      `SELECT c.*, s.text_id AS sentence_text_id, s.order_index AS sentence_order_index,
              t.text_key AS sentence_text_key, n.body_json AS note_body_json
       FROM srs_cards c
       LEFT JOIN sentences s ON c.source_sentence_id = s.id
       LEFT JOIN texts t ON s.text_id = t.id
       LEFT JOIN notes_v2 n ON c.source_note_id = n.id
       WHERE c.id = ?`,
      [cardId]
    );
    const card = rows[0];
    if (!card) throw new Error('Card not found: ' + cardId);

    const now  = new Date().toISOString();
    const nowMs = Date.now();

    // Retention P3 (recon §3.5/§4.3, owner D7) — the Studio scheduler is now FSRS-6, the SAME pure
    // engine the Reading Room uses. The DERIVED FSRS state lives in meta_json.fsrs (no ALTER, §3.4);
    // the legacy columns (state/interval_days/due_date/reps/lapses) are PROJECTED from it so the
    // Trainer queue (listTodayCards) + card display keep working unchanged. A card carrying legacy
    // SM2 progress but no FSRS state yet is LAZY-SEEDED via seedFromSm2 (+ a seed row below, so the
    // independent oracle stays closed). ease_factor is vestigial under FSRS (kept, unchanged).
    // Honest degradation (recon §4.1): if FsrsCore didn't load, fall back to legacy computeSM2 —
    // the card stays SM2, nothing half-converts.
    const FC = (typeof window !== 'undefined') ? window.FsrsCore : null;
    let prevMeta = {}; try { prevMeta = card.meta_json ? JSON.parse(card.meta_json) : {}; } catch (_) { prevMeta = {}; }
    let newState, newInterval, newEase, fsrsMeta = null, seededMeta = null;
    const usingFsrs = !!(FC && typeof FC.nextState === 'function');
    if (usingFsrs) {
      let fsrsState = (prevMeta && prevMeta.fsrs && typeof prevMeta.fsrs.stability === 'number' && prevMeta.fsrs.stability > 0)
        ? { stability: prevMeta.fsrs.stability, difficulty: prevMeta.fsrs.difficulty, reps: prevMeta.fsrs.reps || 0, lapses: prevMeta.fsrs.lapses || 0, lastReviewedAt: prevMeta.fsrs.lastReviewedAt != null ? prevMeta.fsrs.lastReviewedAt : null }
        : null;
      if (!fsrsState && (Number(card.reps) > 0 || Number(card.interval_days) > 0)) {   // legacy SM2 card → seed
        seededMeta = { interval: Number(card.interval_days) || 0, reps: Number(card.reps) || 0, lapses: Number(card.lapses) || 0, scheme: 'sm2', seedAlgoVersion: 1 };
        fsrsState = FC.seedFromSm2(seededMeta, nowMs);
      }
      const next = FC.nextState(fsrsState, Number(rating) || 1, nowMs);
      fsrsMeta = { stability: next.stability, difficulty: next.difficulty, reps: next.reps, lapses: next.lapses, lastReviewedAt: next.lastReviewedAt };
      newInterval = next.intervalDays;
      newEase = card.ease_factor;   // vestigial under FSRS — kept so the legacy column isn't wiped
      newState = (Number(rating) === 1) ? (card.state === 'new' ? 'learning' : 'relearning') : 'review';
    } else {
      const sm = computeSM2(card, rating);
      newState = sm.newState; newInterval = sm.newInterval; newEase = sm.newEase;
    }
    const due  = new Date(nowMs + newInterval * 86400000).toISOString().slice(0, 10);
    const metaOut = { ...prevMeta };
    if (fsrsMeta) metaOut.fsrs = fsrsMeta;

    await r(
      `UPDATE srs_cards SET state = ?, interval_days = ?, ease_factor = ?,
         lapses = lapses + ?, reps = reps + 1, due_date = ?, meta_json = ?,
         updated_at = ?, last_review_at = ?
       WHERE id = ?`,
      [newState, newInterval, newEase,
       rating === 1 ? 1 : 0,
       newState === 'learning' ? null : due,
       JSON.stringify(metaOut),
       now, now, cardId]
    );

    const eventId = crypto.randomUUID();
    await r(
      `INSERT INTO srs_review_events (id, card_id, rating, interval_before, interval_after,
         ease_before, ease_after, reviewed_at)
       VALUES (?,?,?,?,?,?,?,?)`,
      [eventId, cardId, rating, card.interval_days, newInterval,
       card.ease_factor, newEase, now]
    );

    // Retention P0 — append to review_log, the canonical event-truth (recon §3.2). id reuses the
    // srs_review_events uuid ('sre:<uuid>' — minted exactly once per review, preserved by bundle
    // Pass 8/14, so merges dedupe by PK without a hash). item_key: note cards → canonical lemma
    // key from the note body; sentence cards → the content-stable 'sent:<text_key>#<oix>#<tpl>'
    // (recon B3 — card uuids do NOT survive bundle import, text_key+order_index do). An
    // unmappable card is SKIPPED, never logged under a fabricated key. Best-effort like the
    // events emit below — a log failure never blocks the review.
    try {
      let itemKey = '';
      if (card.source_note_id && card.note_body_json) {
        try { itemKey = _noteLemmaKey(JSON.parse(card.note_body_json)); } catch (_) {}
      } else if (card.source_sentence_id && card.sentence_text_key != null && card.sentence_order_index != null) {
        itemKey = 'sent:' + card.sentence_text_key + '#' + card.sentence_order_index + '#' + String(card.template_id || '');
      }
      if (itemKey) {
        const LC = (typeof window !== 'undefined') ? window.LemmaCanon : null;
        // Retention P3 — a lazy-seed materializes the SM2→FSRS handover in the log itself (recon B4):
        // seed row at now−1ms so replay's watermark orders it strictly before this review.
        // D3 (CLG-P3): seed id is CONTENT-HASHED (LC.seedId) so a cross-device union keeps both
        // devices' first-seeds; seed-once per item is now an EXPLICIT existence check (the old
        // 'seed:<item_key>' PK backstop can't dedupe hashed ids) — if the Room already seeded
        // this lemma, we skip exactly like OR IGNORE used to.
        if (seededMeta && !(await hasSeedRow(itemKey))) {
          const _seedMeta = { ...seededMeta, keyer_version: LC ? LC.KEYER_VERSION : undefined };
          await appendReviewLog({
            id: (LC && LC.seedId) ? LC.seedId(itemKey, _seedMeta) : ('seed:' + itemKey),
            item_key: itemKey, kind: 'seed', reviewed_at: new Date(nowMs - 1).toISOString(),
            grade: null, source: 'seed-sm2', meta: _seedMeta,
          });
        }
        await appendReviewLog({
          id: 'sre:' + eventId, item_key: itemKey, kind: 'review', reviewed_at: now,
          grade: Number(rating) || 0, source: 'studio-trainer', channel: null,
          meta: {
            scheduler: (usingFsrs && FC) ? { scheme: 'fsrs', engine_version: FC.ENGINE_VERSION, request_retention: FC.REQUEST_RETENTION } : { scheme: 'sm2' },
            card_id: cardId, note_id: card.source_note_id || undefined,
            keyer_version: LC ? LC.KEYER_VERSION : undefined,
          },
        });
      }
    } catch (_) { /* best-effort */ }

    // Phase 11.0: emit srs_review into the unified events table for
    // analytics + research-mode aggregation. Best-effort — never blocks
    // the review flow. UI side increments v3CurrentSrsSessionReviewCount
    // when an SRS Trainer session is active so srs_session_finished can
    // compute cards_reviewed delta accurately.
    try {
      await recordEvent({
        event_type: 'srs_review',
        card_id: cardId,
        text_id: card.sentence_text_id || null,
        sentence_id: card.source_sentence_id || null,
        session_id: (typeof window !== 'undefined' && window.v3CurrentSrsSessionId) || null,
        payload_json: {
          grade: rating,                        // 1=again, 2=hard, 3=good, 4=easy
          interval_before_days: card.interval_days,
          interval_after_days: newInterval,
          state_before: card.state,
          state_after: newState,
          ease_before: card.ease_factor,
          ease_after: newEase,
        },
      });
      // If a trainer session is active, bump the in-memory counter so
      // srs_session_finished reports the correct cards_reviewed delta.
      if (typeof window !== 'undefined' && window.v3CurrentSrsSessionId) {
        if (typeof window.v3CurrentSrsSessionReviewCount === 'number') {
          window.v3CurrentSrsSessionReviewCount = (window.v3CurrentSrsSessionReviewCount || 0) + 1;
        }
      }
    } catch (_) { /* best-effort */ }

    return { state: newState, interval_days: newInterval, ease_factor: newEase, due_date: due };
  },

  async createSession({ mode = 'today', source } = {}) {
    const cards = await srs.listTodayCards();
    const id    = crypto.randomUUID();
    const now   = new Date().toISOString();
    await r(
      `INSERT INTO srs_session_runs (id, status, mode, source, queue_json, cards_total, started_at)
       VALUES (?,?,?,?,?,?,?)`,
      [id, 'active', mode, source ?? null,
       JSON.stringify(cards.map(c => c.id)), cards.length, now]
    );
    return { id, cards_total: cards.length, cards };
  },

  async getSession(sessionId) {
    const rows = await q('SELECT * FROM srs_session_runs WHERE id = ?', [sessionId]);
    return rows[0] ?? null;
  },

  async getSessionNext(sessionId) {
    const session = await srs.getSession(sessionId);
    if (!session || session.status !== 'active') return null;
    const queue = JSON.parse(session.queue_json || '[]');
    const idx   = session.current_index;
    if (idx >= queue.length) return null;
    const cardId = queue[idx];
    const cardRows = await q(
      `SELECT c.*, s.he_plain, s.ru, s.translit, s.he_niqqud, s.translit_ru,
         t.title AS text_title, tpl.code AS template_code,
         tpl.front_schema_json, tpl.back_schema_json, tpl.answer_mode
       FROM srs_cards c
       LEFT JOIN sentences s ON c.source_sentence_id = s.id
       LEFT JOIN texts t ON s.text_id = t.id
       JOIN srs_card_templates tpl ON c.template_id = tpl.id
       WHERE c.id = ?`, [cardId]
    );
    return { card: cardRows[0] ?? null, index: idx, total: queue.length };
  },

  async reviewSessionNext(sessionId, cardId, rating) {
    const result = await srs.reviewCard(cardId, rating);
    await r(
      `UPDATE srs_session_runs SET current_index = current_index + 1,
         cards_seen = cards_seen + 1, reviews_done = reviews_done + 1
       WHERE id = ?`,
      [sessionId]
    );
    return result;
  },

  async finishSession(sessionId) {
    const now = new Date().toISOString();
    await r(
      "UPDATE srs_session_runs SET status = 'finished', finished_at = ? WHERE id = ?",
      [now, sessionId]
    );
    return srs.getSession(sessionId);
  },
};

// ── SM-2 алгоритм ──────────────────────────────────────────────────────────

function computeSM2(card, rating) {
  const { state, interval_days, ease_factor, lapses } = card;

  let newEase  = ease_factor;
  let newIntvl = interval_days;
  let newState = state;

  if (rating === 1) { // Again
    newState = state === 'new' ? 'learning' : 'relearning';
    newIntvl = 0;
    newEase  = Math.max(1.3, ease_factor - 0.2);
  } else if (rating === 2) { // Hard
    newState = 'review';
    newIntvl = Math.max(1, interval_days * 1.2);
    newEase  = Math.max(1.3, ease_factor - 0.15);
  } else if (rating === 3) { // Good
    newState = 'review';
    newIntvl = state === 'new' || interval_days <= 1 ? 1
      : Math.round(interval_days * ease_factor);
    // ease unchanged
  } else { // Easy (4)
    newState = 'review';
    newIntvl = state === 'new' || interval_days <= 1 ? 4
      : Math.round(interval_days * ease_factor * 1.3);
    newEase  = Math.min(4.0, ease_factor + 0.15);
  }

  return { newState, newInterval: Math.max(0, newIntvl), newEase };
}

// ── export / import (ZIP bundle) ───────────────────────────────────────────

// Emits the unified format documented in
// docs/ANDROID_V2_LIBRARY_EXPORT_SPEC.md so a single ZIP works for both web
// and android-v2 imports.
//
// Returns { manifest, library, audioAssetsMap }:
//   manifest    — the manifest.json content (pre-MP3-fetch counts; caller
//                 may overwrite audio_count / missing_audio_count).
//   library     — { schema_version: 1, texts, audio_assets } content for
//                 library/library.json
//   audioAssetsMap — Map<assetKey, audioAssetMeta> the caller can iterate to
//                 fetch MP3 blobs.
// Sync-hardening P0 (LINGUISTPRO_SYNC_HARDENING_P0P2_DESIGN §1/§6): `slim: true` — состав для
// sync-пути: per-text артефакт несёт ТОЛЬКО данные этого текста (text-bound заметки, его
// occurrences/sentence_morph/bookmarks); text-независимое состояние (канонические word-заметки,
// полки, overrides, Anki-связки, study_day) едет ОДНИМ артефактом exportStateBundle().
// ZIP/бэкап-путь (без slim) не меняется — полный бандл остаётся полным.
// L3a privacy fail-closed: per-text Cloud Artifact Sync must not acquire personal raw/corrected
// caption snapshots through the legacy passport. Kept in local-db (not UI) so a stale/missing
// optional script cannot disable the boundary. Explicit full backup/text-card/package export is
// unchanged because this helper is called only for slim=true.
export function filterMediaPackageMetaForSlim(meta) {
  if (!meta || typeof meta !== 'object') return meta;
  const out = JSON.parse(JSON.stringify(meta));
  const source = out.source && typeof out.source === 'object' ? out.source : out;
  const ref = source.media_package_ref;
  if (!ref || !ref.package_id) return out;
  for (const key of ['audio', 'captions']) {
    const value = source[key];
    if (!value || typeof value !== 'object') continue;
    delete value.segments; delete value.raw; delete value.corrected; delete value.draft;
    delete value.revisions; delete value.timing; delete value.rawSource;
  }
  source.media_package_ref = {
    package_id: ref.package_id,
    local_only: true,
    media_included: false,
    revision_sha256: ref.revision_sha256 || ref.projection_sha256 || null,
  };
  return out;
}
export async function exportBundle({ includeArchived = false, textIds = null, slim = false, libraryOnly = false } = {}) {
  // Snapshot only the ordered IDs. Fetch bodies a few at a time, including
  // every material beyond the former 10,000-row active/archive limits.
  const exportIds = Array.isArray(textIds) && textIds.length ? textIds :
    (await q(`SELECT id FROM texts WHERE is_archived=0 OR ?=1 ORDER BY is_archived,
      is_pinned DESC,pin_order,last_opened_at DESC NULLS LAST,updated_at DESC,id`,
    [includeArchived ? 1 : 0])).map(row => row.id);
  async function* records() {
    for (let start = 0; start < exportIds.length; start += 32) {
      const params = [JSON.stringify(exportIds.slice(start,start+32))];
      const rows = await q(`SELECT t.* FROM json_each(?) ids JOIN texts t ON t.id=ids.value
        ORDER BY ids.key`, params);
      const byText = new Map(rows.map(text => [text.id, {text, raw:[], notes:[], bookmarks:[], progress:null}]));
      for (const row of await q(EXPORT_SENTENCES_SQL, params)) byText.get(row.text_id)?.raw.push(row);
      const notes = await q(`SELECT text_id,target_id AS sentence_id,COALESCE(json_extract(body_json,'$.markdown'),'') AS note
        FROM notes_v2 WHERE text_id IN (SELECT value FROM json_each(?)) AND target_kind='sentence'
        AND note_type='free' ORDER BY updated_at DESC`, params);
      for (const note of notes) byText.get(note.text_id)?.notes.push(note);
      for (const pr of await q('SELECT * FROM text_progress WHERE text_id IN (SELECT value FROM json_each(?))',params)) {
        const record = byText.get(pr.text_id);
        if (record) record.progress = pr;
      }
      const bookmarks = await q(`SELECT b.text_id,COALESCE(b.order_index,s.order_index) AS oi,b.title,b.snippet,b.note,b.created_at
        FROM bookmarks b LEFT JOIN sentences s ON s.id=b.sentence_id
        WHERE b.text_id IN (SELECT value FROM json_each(?))`,params);
      for (const mark of bookmarks) byText.get(mark.text_id)?.bookmarks.push(mark);
      for (const text of rows) yield byText.get(text.id);
    }
  }
  const texts = [];
  const audioAssetsMap = new Map();
  let rowCount = 0;

  const safeJsonParse = (s) => {
    if (s == null || s === '') return null;
    if (typeof s !== 'string') return s;
    try { return JSON.parse(s); } catch (_) { return null; }
  };

  // Default fallback timestamp for fields the schema requires as NOT NULL
  // strings on the import side (Android v2's kotlinx.serialization treats
  // String as non-nullable by default — null breaks parsing of the whole
  // library.json with errorCount=1).
  const _exportTs = new Date().toISOString();

  for await (const {text, raw, notes, bookmarks, progress: pr} of records()) {
    const sentences = await projectSentenceRows(raw);
    const noteMap   = {};
    for (const n of notes) noteMap[n.sentence_id] = n.note;

    const rows = sentences.map((s) => {
      const ak = s.audio_asset_key || null;
      const editMeta = safeJsonParse(s.edit_meta_json);
      const rowMeta = safeJsonParse(s.meta_json);
      const sourceIdentity = editMeta && editMeta._studio_source &&
        (editMeta._studio_source.schema === 'studio-row-source-v1' || editMeta._studio_source.schema === 'studio-row-source-v2')
        ? editMeta._studio_source : null;
      // Track audio asset metadata (one entry per unique asset_key).
      if (ak && !audioAssetsMap.has(ak)) {
        const ttsProfile = safeJsonParse(s.audio_tts_profile_json);
        audioAssetsMap.set(ak, {
          asset_key: ak,
          relative_export_path: 'audio/' + ak + '.mp3',
          mime_type: 'audio/mpeg',
          provider_id: 'unknown',
          // voice_name is nullable in the spec — null is fine.
          voice_name: ttsProfile && ttsProfile.voiceName ? ttsProfile.voiceName : null,
          // language is REQUIRED non-nullable in Android v2 ExportAudioAsset
          // (kotlinx.serialization rejects null). Default to 'he-IL' since
          // this app is Hebrew-focused; real value used when ttsProfile present.
          language: (ttsProfile && ttsProfile.language) ? ttsProfile.language : 'he-IL',
          duration_ms: null,
          size_bytes: null,
          // content_hash is nullable; emit explicitly so the JSON has the
          // key (cleaner than relying on JSON.stringify dropping undefined,
          // which some strict parsers count as "missing required").
          content_hash: null,
          provenance: ttsProfile ? { ttsProfile } : null,
        });
      }
      rowCount++;
      return {
        row_id: s.id,
        order_index: s.order_index ?? 0,
        hebrew_plain: s.he_plain || '',
        hebrew_niqqud: s.he_niqqud || '',
        translit: s.translit || '',
        translit_ru: s.translit_ru || '',
        russian: s.ru || '',
        edit_meta: editMeta,
        audio_asset_key: ak,
        // B+C parity with text-card-v2: ordinary backup must preserve the same row-level
        // provenance and derived-niqqud evidence, not only the five display columns.
        translation_provider: s.translation_provider ?? null,
        translation_meta: safeJsonParse(s.translation_meta_json),
        niqqud_authority: s.niqqud_authority ?? null,
        niqqud_provenance: s.niqqud_provenance ?? null,
        meta: rowMeta,
        source_segment_id: sourceIdentity && sourceIdentity.source_segment_id || null,
        source_segment_ids: sourceIdentity && Array.isArray(sourceIdentity.source_segment_ids)
          ? sourceIdentity.source_segment_ids.slice() : null,
        caption_segment_id: sourceIdentity && sourceIdentity.caption_segment_id || null,
        source_line_index: sourceIdentity && sourceIdentity.source_line_index != null
          ? Number(sourceIdentity.source_line_index) : null,
        sentence_index: sourceIdentity && sourceIdentity.sentence_index != null
          ? Number(sourceIdentity.sentence_index) : null,
        // Notes attached to row (Android v2 spec doesn't have a top-level
        // notes array — they live inline on the row).
        note: (noteMap[s.id] && String(noteMap[s.id]).trim()) ? String(noteMap[s.id]) : null,
      };
    });

    // Defensive serialisation for fields that Android v2's strict-typed
    // kotlinx.serialization data class rejects when they're the wrong shape
    // or null:
    //   • tags must be List<String> — coerce to array, drop non-strings.
    //   • created_at / updated_at must be non-null Strings — fall back to
    //     export timestamp when OPFS row somehow lacks them.
    const tagsParsed = safeJsonParse(text.tags_json);
    const tagsList = Array.isArray(tagsParsed)
      ? tagsParsed.map((x) => (typeof x === 'string' ? x : String(x))).filter(Boolean)
      : [];

    // R-3.7 — reading position (text_progress) so restore keeps the user's place.
    const progress = pr ? { last_row_idx: pr.last_row_idx ?? null, last_step_id: pr.last_step_id ?? null,
      finished_at: pr.finished_at ?? null, updated_at: pr.updated_at || null } : null;

    // BRR-P0-001 — surface the corpus-metadata object (if any) as a first-class
    // top-level bundle field for Reading-Room discovery / the Android validator.
    // Canonical home stays source_meta.corpus; this is a robust mirror (the
    // object also remains inside source_meta on export, so even an old importer
    // keeps it inside the blob). Spec: db/premium/corpusMeta.js#liftCorpusToBundle.
    const _srcMetaRaw = safeJsonParse(text.source_meta_json);
    const _srcMeta = slim ? filterMediaPackageMetaForSlim(_srcMetaRaw) : _srcMetaRaw;
    const _corpus = (_srcMeta && typeof _srcMeta === 'object' && _srcMeta.corpus) ? _srcMeta.corpus : null;

    // Sync-hardening P0 §6.6 — закладки едут с текстом (additive-поле; раньше гибли молча при
    // LWW-replace: FK ON DELETE CASCADE, а бандл их не нёс). Якорь = order_index предложения
    // (id регенерируются на импорте); закладка без резолвимого якоря честно дропается счётно.
    const bookmarksOut = bookmarks.filter(b => b.oi != null)
      .map(b => ({ order_index:Number(b.oi), title:b.title ?? null, snippet:b.snippet ?? null,
        note:b.note ?? null, created_at:b.created_at || null }));

    texts.push({
      text_id: text.id,
      text_key: text.text_key,
      title: text.title || '',
      level: text.level || null,
      tags: tagsList,
      source_label: text.source || null,
      topic: text.topic || null,
      source_text: text.source_text || '',
      source_meta: _srcMeta,
      corpus: _corpus,
      table_model_meta: slim
        ? filterMediaPackageMetaForSlim(safeJsonParse(text.table_model_meta_json))
        : safeJsonParse(text.table_model_meta_json),
      rows,
      learning_niqqud_layer: !slim && globalThis.BenYehudaLearningNiqqud
        ? await globalThis.BenYehudaLearningNiqqud.portable(text) : null,
      // Ф3б: paid AI word glosses of these rows (content-keyed; import re-proves each row's key).
      word_gloss_ai_layer: !slim && globalThis.WordGlossAI
        ? await globalThis.WordGlossAI.portable(rows).catch(() => null) : null,
      text_audio_asset_key: (_srcMeta && _srcMeta._portable && _srcMeta._portable.text_audio_asset_key)
        ? String(_srcMeta._portable.text_audio_asset_key) : null,
      created_at: text.created_at || _exportTs,
      updated_at: text.updated_at || _exportTs,
      is_archived: !!text.is_archived,
      // R-3.7 — user-settings that were lost on restore before.
      is_pinned: text.is_pinned ? 1 : 0,
      pin_order: (text.pin_order != null ? text.pin_order : null),
      manual_smart_tag: text.manual_smart_tag || null,
      tts_profile_json: text.tts_profile_json || null,
      progress,
      bookmarks: bookmarksOut,
    });
  }

  const audioAssets = Array.from(audioAssetsMap.values());

  // BRR-P0-001 — bundle v2.1 marker: a purely ADDITIVE SIBLING field on
  // library.json (whose `schema_version` stays 1). Existing importers ignore
  // unknown fields, so this needs no version bump or compat shim. Canonical
  // value: db/premium/corpusMeta.js#CORPUS_META_VERSION (mirrored here as a
  // single integer for the browser).
  // BRR-P0-003 — shelves ride the bundle as an additive sibling array (like
  // texts/corpus). Exported in full (the bundle is the user's complete backup);
  // members reference texts by text_key, so they survive id-remap on import.
  // P0 slim: полки — text-независимое состояние, едут в state_bundle, не в каждом артефакте.
  const shelves = slim || (libraryOnly && Array.isArray(textIds)) ? [] : await _exportShelves();
  const library = { schema_version: 1, corpus_meta_version: 1, shelves, texts, audio_assets: audioAssets };
  // Scoped exports carry only the paths already attached to their materials.
  if (!slim && !Array.isArray(textIds)) library.topic_sections = await listStudioSections();
  // JSON downloads contain library.json only. ZIP and sync callers also need
  // the separate advanced-note payload and manifest.
  if (libraryOnly) return { library };

  // ── Phase 9.1.D: advanced notes payload (web-only) ─────────────────────
  // notes_v2 + note_versions + note_links + roots — everything that can't
  // live inline on `row.note` (which is the Android-v2-compatible
  // surface). This bundle.json layer is web-only — Android v2 ignores
  // unknown ZIP entries, so adding library/notes_advanced.json is safe
  // and preserves library.json schema_version=1 (no Android update
  // needed). Web → web roundtrip preserves everything; web → Android
  // → web degrades to only sentence-bound free notes (those that ride
  // inline on row.note). Documented in PREMIUM_NOTES_PLAN_v3_2.md § 5.
  const notesAdvanced = await _buildAdvancedNotesPayload(texts.map((t) => t.text_id), { slim });

  const manifest = {
    export_schema_version: 1,
    app_id: 'linguist-pro-web',
    created_at: new Date().toISOString(),
    slim_bundle: !!slim,          // P0 — sync-состав (без full-state carry); ZIP всегда false
    partial_backup: false,        // overwritten by caller after MP3 fetch
    text_count: texts.length,
    row_count: rowCount,
    audio_count: audioAssets.length,
    missing_audio_count: 0,       // overwritten by caller
    contains_secrets: false,
    library_json_path: 'library/library.json',
    missing_audio_path: 'metadata/missing_audio.json',
    // Phase 9.1.D: presence advertised so importers can plan ahead.
    notes_advanced_path: 'library/notes_advanced.json',
    notes_advanced_present: !!(notesAdvanced &&
      ((notesAdvanced.notes || []).length ||
       (notesAdvanced.versions || []).length ||
       (notesAdvanced.links || []).length ||
       (notesAdvanced.roots || []).length ||
       (notesAdvanced.sentence_morph || []).length ||
       (notesAdvanced.lexical_resolution_events || []).length)),
    // R-3.7 — full-backup state (SRS / Anki / events / translation overrides).
    notes_advanced_schema_version: (notesAdvanced && notesAdvanced.schema_version) || 1,
    state_present: !!(notesAdvanced &&
      ((notesAdvanced.srs_cards || []).length ||
       (notesAdvanced.events || []).length ||
       (notesAdvanced.anki_word_exports || []).length ||
       (notesAdvanced.translation_overrides || []).length)),
  };
  // Backwards-compat: also expose `texts` at the top of the returned object so
  // callers that iterate `bundle.texts` directly (importBundle round-trip,
  // older tests) keep working without changes. Phase 9.1.D adds
  // `notes_advanced` at the top level too — the ZIP packager will write it
  // to library/notes_advanced.json.
  return { manifest, library, texts, audio_assets: audioAssets, notes_advanced: notesAdvanced };
}

// Phase 9.1.D: gather notes_v2 + note_versions + note_links + roots into a
// portable payload. Scoped to a set of text_ids when given; otherwise
// includes all rows. Output shape is intentionally similar to the existing
// library.json patterns — JSON-serializable, no FK rewiring needed at this
// stage (caller decides whether to remap during import).
//
// `textIds` is the list of OPFS text ids in this export. We use it for the
// final filter on text-bound notes — but we INTENTIONALLY include
// text-independent notes (root / binyan / free) regardless, since they're
// per-user, not per-text.
async function _buildAdvancedNotesPayload(textIds, { slim = false } = {}) {
  const TEXT_BOUND_KINDS = new Set(['sentence', 'word', 'text']);
  const _filterByText = (rows, key) => {
    if (!Array.isArray(textIds) || !textIds.length) return rows;
    const allowed = new Set(textIds.map(String));
    return rows.filter((r) => {
      const tk = String(r.target_kind || r[key === 'note' ? 'target_kind' : '_irrelevant'] || '');
      // For notes_v2 rows: include text-bound notes only when their text_id
      // is in the export set; include text-independent notes always.
      if (key === 'note') {
        // Canonical notes are text-INDEPENDENT (target_kind='word' but text_id
        // IS NULL — positioned via note_occurrences); they must be included in a
        // scoped export too, else a targeted backup loses them (R-3.6).
        if (TEXT_BOUND_KINDS.has(tk) && r.text_id) {
          return allowed.has(String(r.text_id));
        }
        return true; // text-independent: root/binyan/note/free OR canonical (text_id NULL)
      }
      return true;
    });
  };

  // 1) notes_v2 — all polymorphic note rows. The library.json inline
  //    `row.note` field carries sentence-bound free notes for Android-v2
  //    compat; on web-to-web roundtrip the inline path runs first
  //    (importBundle main loop calls upsertNote per row.note), then this
  //    advanced-notes path runs and would re-create the same sentence-
  //    bound free note. To avoid duplicates, importer detects existing
  //    sentence-bound free notes by (text_id, sentence_id) and merges
  //    versions/links onto them instead of inserting a new row.
  //
  // P0 slim (§6 дизайна): per-text артефакт несёт ТОЛЬКО text-bound заметки ЭТОГО текста
  // (комплемент — text-независимые — едет в state_bundle; вместе покрытие полное by
  // construction, предикат тот же TEXT_BOUND_KINDS+text_id).
  const allNotes = await q('SELECT * FROM notes_v2 ORDER BY created_at ASC');
  const notes = slim
    ? allNotes.filter((r) => {
        const tk = String(r.target_kind || '');
        if (!(TEXT_BOUND_KINDS.has(tk) && r.text_id)) return false;
        if (!Array.isArray(textIds) || !textIds.length) return false;
        return textIds.map(String).includes(String(r.text_id));
      })
    : _filterByText(allNotes, 'note');

  // 2) note_versions — every snapshot we have. FIFO retention already
  //    capped at 50 per note at write time.
  const noteIds = notes.map((n) => n.id);
  const versions = noteIds.length
    ? (await q(
        `SELECT note_id, version, body_json, diff_summary, edited_at
           FROM note_versions
          WHERE note_id IN (${noteIds.map(() => '?').join(',')})
          ORDER BY note_id, version ASC`,
        noteIds
      ))
    : [];

  // 3) note_links — only outgoing edges from the included notes. Broken
  //    inbound links from notes NOT in the export are silently dropped
  //    (they wouldn't resolve on the receiver side either).
  const links = noteIds.length
    ? (await q(
        `SELECT from_note_id, to_kind, to_id, link_alias, created_at
           FROM note_links
          WHERE from_note_id IN (${noteIds.map(() => '?').join(',')})`,
        noteIds
      ))
    : [];

  // 4) roots — include ONLY user-customized rows (those with my_note_id
  //    pointing to a note in the export). Seed roots are not portable
  //    user data and are re-seeded from public/data/HEBREW_COMMON_
  //    ROOTS_SEED.json on import via seedRoots() at runtime.
  const noteIdSet = new Set(noteIds);
  const allRoots = await q('SELECT root_3letter, gloss, my_note_id FROM roots');
  const roots = allRoots.filter((r) => r.my_note_id && noteIdSet.has(r.my_note_id));

  // 5) sentence_morph — stored Dicta per-sentence morphology (offline auto-fill
  //    of POS / root-hint in the word_study editor). Portable reference data;
  //    re-imported under remapped sentence ids. Keyed by old sentence id (row_id).
  const sentenceMorph = [];
  for (const tid of (Array.isArray(textIds) ? textIds : [])) {
    try {
      const m = await getSentenceMorphForText(tid);
      for (const sid in m) {
        if (!Object.prototype.hasOwnProperty.call(m, sid)) continue;
        // Д8-К4 v2: a corpus work's facts come back from the server file — not carried by sync (slim); a full export keeps
        // their origin
        if (slim && m[sid].provider === 'corpus-dicta') continue;
        sentenceMorph.push({ sentence_id: String(sid), text_id: String(tid), model_version: m[sid].model_version || '', provider: m[sid].provider || 'dicta-morph', tokens: m[sid].tokens || [] });
      }
    } catch (_) {}
  }

  // P0.5 — text-bound owner/teacher morphology decisions. These ride both
  // ordinary backup and slim per-text artifacts; they are not global state.
  let lexicalResolutionEvents = [];
  try {
    const tids = (Array.isArray(textIds) ? textIds : []).map(String);
    lexicalResolutionEvents = await _lexResRepo().listForTexts(tids);
  } catch (_) {}

  // 6) note_occurrences — WHERE each note appears (text/sentence/word_offset).
  //    Canonical autogen notes (text_id IS NULL) are positioned ONLY via this
  //    table; without exporting it, an imported canonical note loses every
  //    position and vanishes from the reading view. Keyed by old ids; remapped
  //    on import. Additive field — older importers ignore it.
  //
  //    P0 slim: occurrences НА этих текстах для ЛЮБОЙ заметки — для заметок бандла по
  //    note_id, для внешних канонических по note_dedup_key + якорь (text_key, order_index)
  //    вместо девайс-локальных sentence-id. Нужны для LWW-replace-устойчивости (§6.6):
  //    заменённый текст восстанавливает позиции канонических заметок из СВОЕГО бандла.
  let occurrences;
  if (slim) {
    const tids = (Array.isArray(textIds) ? textIds : []).map(String);
    occurrences = [];
    if (tids.length) {
      const occRaw = await q(
        `SELECT o.note_id, o.word_offset, o.surface, s.order_index AS oi, t.text_key AS tk,
                n.gen_dedup_key AS dk
           FROM note_occurrences o
           JOIN sentences s ON s.id = o.sentence_id
           JOIN texts t ON t.id = s.text_id
           LEFT JOIN notes_v2 n ON n.id = o.note_id
          WHERE s.text_id IN (${tids.map(() => '?').join(',')})
          ORDER BY o.note_id, o.id`,
        tids
      );
      const inBundle = new Set(noteIds.map(String));
      for (const o of (occRaw || [])) {
        if (o.oi == null || !o.tk) continue;                      // без якоря не переносимо
        const own = inBundle.has(String(o.note_id));
        if (!own && !o.dk) continue;                              // внешняя заметка без dedup-key — неадресуема (едет в state)
        occurrences.push({
          note_id: own ? String(o.note_id) : null,
          note_dedup_key: o.dk != null ? String(o.dk) : null,
          text_key: String(o.tk), order_index: Number(o.oi),
          word_offset: Number.isFinite(o.word_offset) ? o.word_offset : null,
          surface: o.surface != null ? String(o.surface) : null,
        });
      }
    }
  } else {
    occurrences = noteIds.length
      ? (await q(
          `SELECT note_id, text_id, sentence_id, word_offset, surface
             FROM note_occurrences
            WHERE note_id IN (${noteIds.map(() => '?').join(',')})`,
          noteIds
        ))
      : [];
  }

  // 7) R-3.7 — full-backup state: SRS scheduling, Anki sync links, analytics
  //    events, translation overrides. Exported in FULL (the bundle is the user's
  //    complete backup, so restore/device-migration is faithful WITHOUT Anki
  //    re-sync). All FK ids (note/sentence/text/card) are remapped on import;
  //    rows whose refs don't remap are dropped there. Bumps schema_version → 2;
  //    v1 importers ignore these arrays (additive), v1 bundles import unchanged.
  // P0 slim: full-state секции НЕ едут в per-text sync-артефакте (это и был over-carry §3.4
  // канона: 99,8% веса каждого из 83 артефактов). ZIP/бэкап-путь (slim=false) несёт всё как раньше.
  const _all = async (sql) => { if (slim) return []; try { return await q(sql, []); } catch (_) { return []; } };
  const srsCards            = await _all('SELECT * FROM srs_cards');
  const srsReviewEvents     = await _all('SELECT * FROM srs_review_events');
  const srsAttempts         = await _all('SELECT * FROM srs_attempts');
  const srsCardExports      = await _all('SELECT * FROM srs_card_exports');
  const ankiWordExports     = await _all('SELECT * FROM anki_word_exports');
  const eventsRows          = await _all('SELECT * FROM events');
  const translationOverrides = await _all('SELECT * FROM translation_overrides');
  // Retention P0 (recon B6): the word-memory tables were MISSING from the backup — a device
  // migration silently lost the manual reading axis (l1..l4/known/ignore), the whole Room recall
  // schedule and the streak ledger. All three ride in full; import merges them idempotently
  // (review_log by content-PK, word_status newer-wins by column group, study_day per-day MAX).
  const reviewLog           = await _all('SELECT * FROM review_log');
  const wordStatusRows      = await _all('SELECT * FROM word_status');
  const studyDayRows        = await _all('SELECT * FROM study_day');

  return {
    schema_version: 3,
    exported_at: new Date().toISOString(),
    app_id: 'linguist-pro-web',
    format: 'linguistpro-notes-advanced-v3',
    notes,
    versions,
    links,
    roots,
    sentence_morph: sentenceMorph,
    lexical_resolution_events: lexicalResolutionEvents,
    occurrences,
    // R-3.7 full-backup state sections:
    srs_cards: srsCards,
    srs_review_events: srsReviewEvents,
    srs_attempts: srsAttempts,
    srs_card_exports: srsCardExports,
    anki_word_exports: ankiWordExports,
    events: eventsRows,
    translation_overrides: translationOverrides,
    review_log: reviewLog,
    word_status: wordStatusRows,
    study_day: studyDayRows,
  };
}

// P2 (§6.5/§6.6): `mode: 'replace'` — LWW-replace ВНУТРИ per-text SAVEPOINT (существующий текст
// удаляется атомарно с вставкой новой версии; сбой импорта откатывает всё — старый текст цел;
// раньше cloud-sync делал deleteText ДО импорта и глотал сбой = локальная потеря) + снапшот
// старой версии в lww_replace_backups + чистка occurrences заменяемого текста (FK нет).
// `userRestore: true` — ПОЛЬЗОВАТЕЛЬСКИЙ импорт/Undo: ставит undelete-интенты для non-corpus
// text_key бандла (пере-импорт снимает облачный tombstone). Cloud-sync/canon-автоимпорт НЕ передают.
export async function importBundle(bundleObj, opts) {
  return withArtifactDbLock(() => importBundleUnlocked(bundleObj, opts));
}
async function importBundleUnlocked(bundleObj, { mode = 'skip', canonVersion = null, userRestore = false, reconcileCanon = !userRestore, expectedVersion = null } = {}) {
  // Accept three bundle shapes:
  //   A) UNIFIED (Android v2 spec, current web export):
  //      { manifest, library: { texts: [{text_id, rows: [{hebrew_plain, ...}], ...}], audio_assets: [...] } }
  //      OR { schema_version: 1, texts: [...], audio_assets: [...] }
  //   B) LEGACY SERVER (/api/library/export wraps each text):
  //      { exportType, exportVersion, texts: [{text: {...}, sentences: [{he_plain, ...}], progress}] }
  //   C) LEGACY WEB FLAT (older OPFS exports):
  //      { manifest, texts: [{id, text_key, title, sentences: [{he_plain, ...}]}] }
  //
  // Detection priority: A wins if `library.texts` or top-level `texts[0].rows`
  // exists; B wins if `texts[0].text` is an object; otherwise C.
  const lib = (bundleObj && bundleObj.library && typeof bundleObj.library === 'object') ? bundleObj.library : bundleObj;
  const texts = (lib && Array.isArray(lib.texts)) ? lib.texts : (Array.isArray(bundleObj) ? bundleObj : []);

  // Pre-index audio_assets by asset_key for provenance recovery.
  const audioAssetsByKey = new Map();
  const aaList = (lib && Array.isArray(lib.audio_assets)) ? lib.audio_assets : [];
  for (const aa of aaList) {
    if (aa && aa.asset_key) audioAssetsByKey.set(String(aa.asset_key), aa);
  }

  const result = { imported: 0, skipped: 0, errors: [], importedIds: [], reconciled: null,
    // Optional AI word layer («в контексте (ИИ)»): what this device accepted, reported per text —
    // a layer row the device rejects is never a silent loss. Never fails the source import.
    wordGlossAi: { texts: 0, stored: 0, rejected: 0, failed: [] } };
  const glossLayers = [];
  const rememberGloss = async ({ layer, textId, title }) => {
    try {
      const rows = await getSentences(textId);
      const got = await globalThis.WordGlossAI.remember(layer, rows) || { stored: 0, rejected: 0 };
      result.wordGlossAi.texts++; result.wordGlossAi.stored += got.stored || 0; result.wordGlossAi.rejected += got.rejected || 0;
      if (got.rejected) result.wordGlossAi.failed.push({ title: String(title || ''), rejected: got.rejected, stored: got.stored || 0 });
    } catch (e) {
      const count = Array.isArray(layer && layer.rows) ? layer.rows.length : 0;
      result.wordGlossAi.texts++; result.wordGlossAi.rejected += count;
      result.wordGlossAi.failed.push({ title: String(title || ''), rejected: count, stored: 0, error: e && e.message ? e.message : String(e) });
    }
  };

  // BRR-P0-004 — batch the whole import in ONE transaction with per-text SAVEPOINTs:
  // collapses thousands of per-statement OPFS fsyncs (~100s for 54 texts / 4417 rows)
  // into a single commit, WITHOUT losing per-text resilience. No nested BEGIN (SAVEPOINT
  // gives per-text granularity); outer ROLLBACK fires only on an unexpected throw.
  // x() = the exec helper (l.217), same channel reorderSentences uses; every call awaited
  // so it reaches the single-threaded FIFO worker in order. Design verified adversarially.
  let _txOpen = false;
  try {
  await x('BEGIN;'); _txOpen = true;

  if (Array.isArray(lib?.topic_sections)) {
    const paths = lib.topic_sections.filter(path => Array.isArray(path) && path.length &&
      path.every(name => typeof name === 'string' && name && name.trim() === name));
    await r('INSERT OR IGNORE INTO studio_topic_sections(path) SELECT value FROM json_each(?)',[JSON.stringify(paths)]);
  }
  // BRR-P0-008 — versioned canon reconcile. When the bundle declares a
  // `canon_version` (or the caller passes one), the new manifest is AUTHORITATIVE
  // for producer-published canon: any canon row absent from it is an orphan from a
  // prior version (e.g. the monolithic #95 that v2 replaced with 17 chapters) and
  // is removed BEFORE import, so an upgrading user doesn't accumulate duplicates.
  //   • Texts: a row is canon iff source_meta.corpus.byehuda_id is set (only the
  //     ingest producer sets it — airtight vs Studio texts, and it catches LEGACY
  //     v1 rows that predate origin-tagging). We delete ONLY orphans; unchanged
  //     works (same text_key) are KEPT so the skip-import preserves their text_id →
  //     user notes/progress survive. Deleting an orphan drops its sentences/progress
  //     (ON DELETE CASCADE) and inert-dangles its notes_v2 rows — identical to a
  //     manual deleteText; acceptable for a superseded monolith with no clean
  //     chapter-note migration. User texts (no byehuda_id) are NEVER touched.
  //   • Shelves: canon iff origin='benyehuda-ingest'. Orphans deleted; re-shipped
  //     canon slugs are refreshed by the upsert below (canon shelves overwrite).
  //     User/legacy shelves (origin NULL) are never touched.
  // Manual book/backup imports are additive even if their producer included
  // canon_version. Automatic sync or an explicit full-canon caller may reconcile.
  const _canonVer = reconcileCanon ? ((canonVersion != null && Number.isInteger(Number(canonVersion))) ? Number(canonVersion)
    : (lib && Number.isInteger(Number(lib.canon_version)) ? Number(lib.canon_version) : null)) : null;
  if (_canonVer != null) {
    result.reconciled = { textsDeleted: 0, shelvesDeleted: 0, canonVersion: _canonVer };
    const _itemCorpus = (it) => {
      if (!it) return null;
      if (it.corpus && typeof it.corpus === 'object') return it.corpus;
      if (it.source_meta && it.source_meta.corpus) return it.source_meta.corpus;
      const smj = it.source_meta_json || (it.text && it.text.source_meta_json);
      if (smj) { try { const sm = JSON.parse(smj); if (sm && sm.corpus) return sm.corpus; } catch (_) {} }
      return null;
    };
    const _incomingCanonTextKeys = new Set();
    for (const it of texts) {
      const tk = String((it && (it.text_key || (it.text && it.text.text_key))) || '').trim();
      if (!tk) continue;
      const c = _itemCorpus(it);
      if (c && c.byehuda_id != null) _incomingCanonTextKeys.add(tk);
    }
    const _incomingShelves = (lib && Array.isArray(lib.shelves)) ? lib.shelves : [];
    const _incomingCanonSlugs = new Set(
      _incomingShelves.filter((s) => String((s && s.origin) || '') === CANON_ORIGIN)
        .map((s) => String((s && s.slug) || '').trim()).filter(Boolean)
    );
    try {
      const _existingTexts = await q('SELECT id, text_key, source_meta_json FROM texts');
      for (const row of (_existingTexts || [])) {
        let corpus = null;
        try { const sm = row.source_meta_json ? JSON.parse(row.source_meta_json) : null; corpus = sm && sm.corpus; } catch (_) {}
        if (!(corpus && corpus.byehuda_id != null)) continue;      // user text → untouched
        if (_incomingCanonTextKeys.has(String(row.text_key || ''))) continue; // still present → keep
        try { await r('DELETE FROM texts WHERE id = ?', [row.id]); result.reconciled.textsDeleted++; }
        catch (e) { result.errors.push({ stage: 'reconcile-text', text_key: String(row.text_key || ''), error: (e && e.message) ? e.message : String(e) }); }
      }
    } catch (e) { result.errors.push({ stage: 'reconcile-text', error: (e && e.message) ? e.message : String(e) }); }
    try {
      const _existingShelves = await q('SELECT id, slug, origin FROM shelves');
      for (const row of (_existingShelves || [])) {
        if (String(row.origin || '') !== CANON_ORIGIN) continue;   // user/legacy shelf → untouched
        if (_incomingCanonSlugs.has(String(row.slug || ''))) continue;
        try { await r('DELETE FROM shelves WHERE id = ?', [row.id]); result.reconciled.shelvesDeleted++; }
        catch (e) { result.errors.push({ stage: 'reconcile-shelf', slug: String(row.slug || ''), error: (e && e.message) ? e.message : String(e) }); }
      }
    } catch (e) { result.errors.push({ stage: 'reconcile-shelf', error: (e && e.message) ? e.message : String(e) }); }
    try { console.log('[canon] reconcile v' + _canonVer + ' → removed', result.reconciled.textsDeleted, 'orphan text(s),', result.reconciled.shelvesDeleted, 'orphan shelf/shelves'); } catch (_) {}
  }

  // BRR-P0-003 — import Reading Room shelves (additive top-level array). Keyed
  // by slug; members reference texts by text_key (no FK), so this is independent
  // of the text-id remap below. Older bundles have no `shelves` → no-op.
  // Validate on THIS path (the browser import is where untrusted/hand-merged
  // bundles land; shelfMeta.js is Node-only) so an invalid shelf yields an
  // honest, surfaceable error instead of an opaque SQLite constraint failure or
  // a silently-mislabelled row. Error shape matches the other importers
  // (`{ stage, error }`) so the existing UI surfaces a real detail string.
  const shelvesIn = (lib && Array.isArray(lib.shelves)) ? lib.shelves : [];
  if (shelvesIn.length) {
    const _bundleTextKeys = new Set(
      texts.map((t) => String((t && (t.text_key || (t.text && t.text.text_key))) || '')).filter(Boolean)
    );
    const _seenShelfSlugs = new Set();
    for (const sh of shelvesIn) {
      const slug = String((sh && sh.slug) || '').trim();
      const v = _validateShelfForImport(sh);
      if (!v.ok) { result.errors.push({ stage: 'shelf', slug: slug || '?', error: v.error }); continue; }
      if (_seenShelfSlugs.has(slug)) {
        try { console.warn('[shelves] duplicate slug in bundle — later overrides earlier:', slug); } catch (_) {}
      }
      _seenShelfSlugs.add(slug);
      // Honest dead-end guard (R8): warn on members not present in this bundle.
      const _missing = (Array.isArray(sh.items) ? sh.items : [])
        .map((it) => String((it && (typeof it === 'string' ? it : it.text_key)) || '').trim())
        .filter((tk) => tk && !_bundleTextKeys.has(tk));
      if (_missing.length) {
        try { console.warn('[shelves] ' + slug + ': ' + _missing.length + ' member(s) reference a text_key not in this bundle'); } catch (_) {}
      }
      try { await x('SAVEPOINT sp_shelf;'); await _upsertShelfFromBundle(sh, mode); await x('RELEASE sp_shelf;'); }
      catch (e) { try { await x('ROLLBACK TO sp_shelf;'); await x('RELEASE sp_shelf;'); } catch (_) {} result.errors.push({ stage: 'shelf', slug: slug || '?', error: (e && e.message) ? e.message : String(e) }); }
    }
  }

  // Phase 9.1.D: build oldId → newId remaps as we go so the advanced
  // notes payload (notes_advanced.json) can rewire its FKs after the
  // main loop completes. Maps populate even when a text is skipped via
  // mode='skip' — in that case we look up the EXISTING text/sentence
  // id by text_key + order_index and register that as the "new" id so
  // advanced notes referencing skipped texts still resolve.
  const oldToNewTextId = new Map();
  const oldToNewSentenceId = new Map();
  // Also track which sentence-bound free notes were inserted via the
  // inline upsertNote path — so advanced-notes import can MERGE rather
  // than duplicate.
  const inlineFreeNoteIdByTargetKey = new Map(); // key: newTextId + ':' + newSentenceId

  for (const item of texts) {
    let learningNiqqudPin = null;
    if (item?.learning_niqqud_layer && globalThis.BenYehudaLearningNiqqud) {
      try { learningNiqqudPin = await globalThis.BenYehudaLearningNiqqud.remember(item.learning_niqqud_layer, item); } catch (_) { /* optional derived layer cannot corrupt a source restore */ }
    }
    let textData;
    if (item && item.text && typeof item.text === 'object') {
      // Shape B: server-nested.
      textData = { ...item.text, sentences: Array.isArray(item.sentences) ? item.sentences : (item.text.sentences || []) };
    } else if (item && (item.text_id || Array.isArray(item.rows))) {
      // Shape A: unified Android v2 / web v3.
      const tags = item.tags;
      textData = {
        id: item.text_id,
        text_key: item.text_key,
        title: item.title,
        level: item.level,
        tags_json: Array.isArray(tags) ? JSON.stringify(tags) : (typeof tags === 'string' ? tags : '[]'),
        source: item.source_label || item.source || null,
        topic: item.topic || null,
        source_text: item.source_text || '',
        // BRR-P0-001 — fold the first-class top-level `corpus` field back into
        // source_meta.corpus (the OPFS home), preserving every other source_meta
        // key. Mirrors db/premium/corpusMeta.js#mergeCorpusIntoSourceMeta.
        source_meta_json: (() => {
          const _sm = (item.source_meta && typeof item.source_meta === 'object') ? { ...item.source_meta } : {};
          if (learningNiqqudPin) _sm._learning_niqqud_pin = learningNiqqudPin;
          if (item.corpus && typeof item.corpus === 'object') _sm.corpus = item.corpus;
          // B+C: no text-level audio column exists in the current schema. Preserve the
          // portable link inside source_meta so export/import/text-card round-trips are
          // lossless without inventing a migration in this bounded slice.
          const _textAudioKey = String(item.text_audio_asset_key || item.audio_asset_key || '').trim();
          if (_textAudioKey) {
            _sm._portable = (_sm._portable && typeof _sm._portable === 'object')
              ? { ..._sm._portable } : {};
            _sm._portable.text_audio_asset_key = _textAudioKey;
          }
          return Object.keys(_sm).length ? JSON.stringify(_sm) : null;
        })(),
        table_model_meta_json: item.table_model_meta ? JSON.stringify(item.table_model_meta) : null,
        tts_profile_json: item.tts_profile_json || null,            // R-3.7
        is_archived: item.is_archived ? 1 : 0,
        // R-3.7 — user-settings carried for the post-insert restore below.
        is_pinned: item.is_pinned ? 1 : 0,
        pin_order: (item.pin_order != null ? item.pin_order : null),
        manual_smart_tag: (item.manual_smart_tag != null ? String(item.manual_smart_tag) : null),
        progress: item.progress || null,
        bookmarks: Array.isArray(item.bookmarks) ? item.bookmarks : [],
        created_at: item.created_at || null,
        updated_at: item.updated_at || null,
        sentences: (Array.isArray(item.rows) ? item.rows : []).map((r) => {
          let _editMeta = null;
          try {
            _editMeta = r.edit_meta && typeof r.edit_meta === 'object'
              ? { ...r.edit_meta }
              : (r.edit_meta_json ? JSON.parse(r.edit_meta_json) : null);
          } catch (_) { _editMeta = null; }
          const _sourceSegmentId = String(r.source_segment_id || '').trim() || null;
          const _existingSource = _editMeta && _editMeta._studio_source && typeof _editMeta._studio_source === 'object'
            ? _editMeta._studio_source : null;
          const _sourceSegmentIds = (Array.isArray(r.source_segment_ids) ? r.source_segment_ids
            : (_existingSource && Array.isArray(_existingSource.source_segment_ids) ? _existingSource.source_segment_ids : []))
            .map((v) => String(v || '').trim()).filter(Boolean).filter((v, i, a) => a.indexOf(v) === i);
          const _captionSegmentId = String(r.caption_segment_id || (_existingSource && _existingSource.caption_segment_id) || '').trim() || null;
          const _sourceLineIndex = Number.isInteger(Number(r.source_line_index)) && Number(r.source_line_index) >= 0
            ? Number(r.source_line_index) : null;
          const _sentenceIndex = Number.isInteger(Number(r.sentence_index)) && Number(r.sentence_index) >= 0
            ? Number(r.sentence_index) : null;
          if (_sourceSegmentId || _sourceSegmentIds.length || _captionSegmentId || _sourceLineIndex != null || _sentenceIndex != null) {
            _editMeta = (_editMeta && typeof _editMeta === 'object') ? _editMeta : {};
            _editMeta._studio_source = _captionSegmentId || _sourceSegmentIds.length ? {
              schema: 'studio-row-source-v2',
              source_segment_id: _sourceSegmentId || _sourceSegmentIds[0] || null,
              source_segment_ids: _sourceSegmentIds.length ? _sourceSegmentIds : (_sourceSegmentId ? [_sourceSegmentId] : []),
              caption_segment_id: _captionSegmentId,
              source_line_index: _sourceLineIndex, sentence_index: _sentenceIndex,
            } : {
              schema: 'studio-row-source-v1', source_segment_id: _sourceSegmentId,
              source_line_index: _sourceLineIndex, sentence_index: _sentenceIndex,
            };
          }
          let _rowMeta = null;
          try {
            _rowMeta = r.meta && typeof r.meta === 'object'
              ? r.meta : (r.meta_json ? JSON.parse(r.meta_json) : null);
          } catch (_) { _rowMeta = null; }
          const _derived = String(r.niqqud_authority || '') === 'DERIVED' &&
            !!(_rowMeta && _rowMeta.niqqud_derived && String(_rowMeta.niqqud_derived.value || '').trim());
          return {
          // Phase 9.2 — preserve the export-side sentence id (`row_id` per
          // Android v2 spec) so the main importBundle loop can register
          // oldSid → newSid in oldToNewSentenceId. Without this, sentence-
          // targeted polymorphic notes from notes_advanced.json fail to
          // remap and get silently dropped during import.
          row_id: r.row_id || r.id || null,
          he_plain: r.hebrew_plain || r.he_plain || '',
          // R9: a projected derived value from exportBundle must not become asserted on import.
          he_niqqud: _derived ? '' : (r.hebrew_niqqud || r.he_niqqud || ''),
          translit: r.translit || '',
          translit_ru: r.translit_ru || '',
          ru: r.russian || r.ru || '',
          edit_meta_json: _editMeta ? JSON.stringify(_editMeta) : null,
          audio_asset_key: r.audio_asset_key || r.audioAssetKey || null,
          note: r.note || null,
          order_index: r.order_index ?? null,
          // E1 — построчный провенанс качества. И text-card v2, и обычный
          // exportBundle несут эти поля; старые бандлы по-прежнему дают NULL.
          // meta_json несёт niqqud_derived, без него
          // машинный никуд получателя не отличить от утверждённого (R9).
          translation_provider: r.translation_provider ?? null,
          translation_meta_json: r.translation_meta ? JSON.stringify(r.translation_meta) : (r.translation_meta_json || null),
          meta_json: _rowMeta ? JSON.stringify(_rowMeta) : null,
        };
        }),
      };
    } else {
      // Shape C: legacy flat — pass through.
      textData = item;
    }

    // Track whether this text's row was successfully INSERTed so we can
    // roll back partial state if any subsequent sentence/note/audio insert
    // throws. ON DELETE CASCADE in the schema cleans up child rows.
    let newTextId = null;
    try {
      // Generate a fresh text_key when the source didn't provide one (defensive).
      const text_key = String(textData.text_key || textData.textKey || '').trim()
        || ('imported-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
      const existing = await q('SELECT id, updated_at FROM texts WHERE text_key = ?', [text_key]);
      // A remote request ran outside the lock. Never replace a local text that
      // changed or disappeared since the sync decided the cloud copy was newer.
      if (mode === 'replace' && expectedVersion &&
          (String(existing[0]?.id || '') !== String(expectedVersion.id || '') ||
           String(existing[0]?.updated_at || '') !== String(expectedVersion.updated_at || ''))) {
        result.conflicts = (result.conflicts || 0) + 1;
        continue;
      }
      if (existing.length > 0 && mode === 'skip') {
        // Phase 9.1.D: even on skip, remember the existing text id so
        // notes_advanced can attach to it. Note: sentence-level remap is
        // only available for newly-inserted texts (we'd need an order_index
        // scan of the existing sentences here to map skipped texts too,
        // which is more expensive than the v3.2 baseline warrants — for
        // skip mode, sentence-targeted advanced notes for that text are
        // dropped). Documented in 9_1_D_BUNDLE_COMPAT_REPORT.md.
        const _oldTid = String(textData.id || '');
        if (_oldTid) oldToNewTextId.set(_oldTid, String(existing[0].id));
        result.skipped++;
        // Restore only missing, value-matched field attribution from the immutable source.
        // CAS preserves a concurrent editor; no source text, learner state or review is rewritten.
        if (globalThis.LearningFieldProvenance) {
          try {
            const sources = textData.sentences || [], localRows = await getSentences(existing[0].id);
            const signature = row => JSON.stringify([row.he_plain ?? row.hebrew_plain ?? '', row.he_niqqud ?? row.hebrew_niqqud ?? '', row.ru ?? row.russian ?? '', row.translit || '', row.translit_ru || '']);
            if (sources.length === localRows.length && sources.every((row,i)=>signature(row)===signature(localRows[i]))) {
              const evidenceByValue = new Map(), ambiguous = new Set();
              for (const source of sources) {
                const key = signature(source), evidence = JSON.stringify(['he_plain','he_niqqud','ru','translit','translit_ru'].map(field=>globalThis.LearningFieldProvenance.field(source,field)));
                if (evidenceByValue.has(key) && evidenceByValue.get(key) !== evidence) ambiguous.add(key);
                evidenceByValue.set(key,evidence);
              }
              for (let i=0;i<localRows.length;i++) {
                if (ambiguous.has(signature(sources[i]))) continue;
                const merged = globalThis.LearningFieldProvenance.mergeImported(localRows[i], sources[i]);
                if (merged) await r("UPDATE sentences SET edit_meta_json=? WHERE id=? AND COALESCE(edit_meta_json,'')=?", [JSON.stringify(merged),localRows[i].id,localRows[i].edit_meta_json||'']);
              }
            }
          } catch (_) { /* absence of evidence is not an import error */ }
        }
        if (item?.word_gloss_ai_layer && globalThis.WordGlossAI) {
          glossLayers.push({ layer: item.word_gloss_ai_layer, textId: existing[0].id, title: textData.title });
        }
        continue;
      }

      // SAVEPOINT opened AFTER the mode='skip' continue above, so skipped texts never
      // leave an unreleased savepoint. A throw before this point (e.g. the dedup SELECT)
      // hits the catch where ROLLBACK TO is try-guarded for the no-savepoint case.
      await x('SAVEPOINT sp_text;');
      if (existing.length > 0 && mode === 'replace') {
        const _exId = String(existing[0].id);
        // §6.9 — снапшот старой версии ДО удаления (кап 20). Внутри sp_text: откат импорта
        // откатит и снапшот (старый текст цел — снапшот не нужен); закоммиченный replace
        // оставляет страховку от slow-clock edit-loss (восстановление через консоль).
        try {
          const _snap = await exportBundle({ textIds: [_exId], slim: true });
          await r(`INSERT INTO lww_replace_backups (text_key, payload_json) VALUES (?,?)`, [text_key, JSON.stringify(_snap)]);
          await r(`DELETE FROM lww_replace_backups WHERE id NOT IN (SELECT id FROM lww_replace_backups ORDER BY id DESC LIMIT 20)`);
        } catch (_) {}
        // §6.6 — occurrences заменяемого текста (FK на text/sentence НЕТ — без явной чистки
        // каждый replace копит dangling-строки); восстановятся из occurrences самого бандла.
        await r(`DELETE FROM note_occurrences WHERE text_id = ? OR sentence_id IN (SELECT id FROM sentences WHERE text_id = ?)`, [_exId, _exId]);
        await r('DELETE FROM texts WHERE id = ?', [_exId]);
      }
      newTextId = crypto.randomUUID();
      const _oldTid = String(textData.id || '');
      if (_oldTid) oldToNewTextId.set(_oldTid, newTextId);
      await createText({ ...textData, text_key, id: newTextId });

      const sentences = textData.sentences ?? textData.rows ?? [];
      // A whole text already lives inside sp_text. Reuse the guarded batch writer:
      // Bounded inserts, one material check/MAX/order/derived-clear/touch, not N full-text
      // invalidations and round trips. IDs stay stable for notes/audio/bookmarks below.
      const preparedSentences = sentences.map(row => ({ ...row, id: crypto.randomUUID() }));
      await addSentences(newTextId, preparedSentences);
      // P0 §6.6 — карта order_index → новый sentence-id для re-anchor закладок и
      // anchor-shaped occurrences (sentence-id регенерируются на каждом импорте).
      const _oiToNewSid = new Map();
      let _sIdx = 0;
      // Restore imported derived evidence after the batch invalidates the assembled body.
      const pendingAudioLinks = [];
      const _derivedMetaRestore = [];   // [newSentenceId, meta_json]
      for (const [sentenceIndex, s] of sentences.entries()) {
        const newSentenceId = preparedSentences[sentenceIndex].id;
        const _oldSid = String(s.row_id || s.id || '');
        if (_oldSid) oldToNewSentenceId.set(_oldSid, newSentenceId);
        const _oi = (s.order_index != null ? Number(s.order_index) : _sIdx);
        if (Number.isFinite(_oi) && !_oiToNewSid.has(_oi)) _oiToNewSid.set(_oi, newSentenceId);
        _sIdx++;
        // Imported machine niqqud remains derived evidence. addSentences clears
        // that cache once; restore the original bytes after assembling the text.
        if (s.meta_json != null) {
          try {
            const _m = (typeof s.meta_json === 'string') ? JSON.parse(s.meta_json) : s.meta_json;
            if (_m && typeof _m === 'object' && _m.niqqud_derived) {
              _derivedMetaRestore.push([newSentenceId, JSON.stringify(_m)]);
            }
          } catch (_) {}
        }
        if (s.note && s.note.trim()) {
          const _inlineRow = await upsertNote(newTextId, newSentenceId, s.note);
          if (_inlineRow && _inlineRow.id) {
            inlineFreeNoteIdByTargetKey.set(newTextId + ':' + newSentenceId, String(_inlineRow.id));
          }
        }
        // Re-establish audio asset link. If the unified bundle ships an
        // audio_assets[] entry with provenance.ttsProfile, we capture it so
        // the marker can show the imported voice rather than empty profile.
        const ak = String(s.audio_asset_key || s.audioAssetKey || '').trim();
        if (ak) {
          const aaMeta = audioAssetsByKey.get(ak) || null;
          let ttsProfileJson = null;
          if (aaMeta) {
            const prov = aaMeta.provenance && aaMeta.provenance.ttsProfile;
            if (prov && typeof prov === 'object') {
              ttsProfileJson = JSON.stringify(prov);
            } else if (aaMeta.voice_name || aaMeta.language) {
              ttsProfileJson = JSON.stringify({
                language: aaMeta.language || 'he-IL',
                voiceName: aaMeta.voice_name || '',
              });
            }
          }
          pendingAudioLinks.push({ sentenceId: newSentenceId, asset: {
            id: crypto.randomUUID(),
            asset_key: ak,
            asset_type: 'row',
            relative_path: (aaMeta && aaMeta.relative_export_path) || ('audio-cache/' + ak + '.mp3'),
            mime: (aaMeta && aaMeta.mime_type) || 'audio/mpeg',
            duration_ms: (aaMeta && aaMeta.duration_ms) || null,
            size_bytes: (aaMeta && aaMeta.size_bytes) || null,
            tts_profile_json: ttsProfileJson,
          } });
        }
      }
      // New sentence IDs have no earlier defaults. Attach their imported audio
      // in bounded batches, preserving the shared asset-key upsert contract.
      const importedAudio = await upsertAudioAssets(pendingAudioLinks.map(link => link.asset));
      const links = pendingAudioLinks.map(link => [link.sentenceId, importedAudio.get(String(link.asset.asset_key))?.id]).filter(link => link[1]);
      for (let offset = 0; offset < links.length; offset += 50) {
        const chunk = links.slice(offset, offset + 50);
        await r('INSERT INTO sentence_audio (sentence_id, audio_id, is_default) VALUES ' + chunk.map(() => '(?,?,1)').join(','), chunk.flat());
      }
      // E1-ревью — возврат машинного никуда, снесённого clearDerivedNiqqud внутри addSentences
      // (см. развёрнутый комментарий у места накопления). Делается ПОСЛЕ последней строки:
      // тело текста уже финально, поэтому source_hash в meta совпадёт с тем, что посчитает
      // проекция getSentences(), и строка честно прочитается как DERIVED. Если тело у
      // получателя всё-таки другое (хэш не сойдётся) — никуд не показывается, но и НЕ теряется:
      // значение остаётся в meta.niqqud_derived. he_niqqud намеренно не трогаем: машинный никуд
      // не имеет права стать ASSERTED (R9 derived ≠ asserted).
      for (const [_sid, _mj] of _derivedMetaRestore) {
        await r('UPDATE sentences SET meta_json = ? WHERE id = ? AND text_id = ?', [_mj, _sid, newTextId]);
      }
      // P0 §6.6 — восстановление закладок (re-anchor по order_index; OR IGNORE по
      // ux_bookmarks_pos). Раньше закладки гибли молча при LWW-replace (CASCADE есть,
      // в бандле их не было). Нерезолвимый якорь — тихий счётный пропуск.
      const _bmsIn = Array.isArray(textData.bookmarks) ? textData.bookmarks : [];
      for (const bm of _bmsIn) {
        try {
          const _boi = (bm && bm.order_index != null) ? Number(bm.order_index) : null;
          const _bsid = (_boi != null && Number.isFinite(_boi)) ? _oiToNewSid.get(_boi) : null;
          if (!_bsid) continue;
          await r(
            `INSERT OR IGNORE INTO bookmarks (id, text_id, text_key, sentence_id, order_index, title, snippet, note, created_at)
             VALUES (?,?,?,?,?,?,?,?,?)`,
            [crypto.randomUUID(), newTextId, text_key, _bsid, _boi,
             bm.title ?? null, bm.snippet ?? null, bm.note ?? null,
             bm.created_at || new Date().toISOString()]
          );
        } catch (_) {}
      }
      // R-3.7 — restore text settings createText() doesn't cover (was lost on
      // import): archive flag, pin state/order, manual smart-tag, reading position.
      // Sync-hardening P0 §6.1 (критика F1-1) — created_at/updated_at бандла ВОССТАНАВЛИВАЮТСЯ:
      // createText штампует «сейчас», что отравляло LWW-время артефактов (пинг-понг полных
      // бандлов между устройствами: каждый DOWN-импорт выглядел «новее» сервера) и лишало
      // опоры tombstone-математику P2. Гейт: roundtrip-инвариантность updated_at в smoke:sync-slim.
      try {
        await r(
          `UPDATE texts SET is_archived = ?, is_pinned = ?, pin_order = ?, manual_smart_tag = ?,
                            created_at = COALESCE(?, created_at), updated_at = COALESCE(?, updated_at)
            WHERE id = ?`,
          [textData.is_archived ? 1 : 0,
           textData.is_pinned ? 1 : 0,
           (textData.pin_order != null ? textData.pin_order : null),
           (textData.manual_smart_tag != null ? String(textData.manual_smart_tag) : null),
           (textData.created_at ? String(textData.created_at) : null),
           (textData.updated_at ? String(textData.updated_at) : null),
           newTextId]
        );
      } catch (_) {}
      const _prog = textData.progress;
      if (_prog && (_prog.last_row_idx != null || _prog.last_step_id != null)) {
        try { await setProgress(newTextId, { last_row_idx: _prog.last_row_idx ?? null, last_step_id: _prog.last_step_id ?? null }); } catch (_) {}
      }
      // Epic 5 W1 — carry the «прочитано» mark across export/import (R9 portability). Separate narrow
      // write so it never clobbers the position above.
      if (_prog && _prog.finished_at != null) {
        try { await setTextFinished(newTextId, String(_prog.finished_at)); } catch (_) {}
      }
      result.imported++;
      result.importedIds.push(newTextId);
      await x('RELEASE sp_text;');
      if (item?.word_gloss_ai_layer && globalThis.WordGlossAI) {
        glossLayers.push({ layer: item.word_gloss_ai_layer, textId: newTextId, title: textData.title });
      }
    } catch (e) {
      result.errors.push({ title: textData.title, error: e && e.message ? e.message : String(e) });
      // BRR-P0-004 — per-text atomicity via SAVEPOINT (replaces the deleteText+CASCADE
      // hack): discard this text's parent + ALL children (sentences/notes/note_versions/
      // audio links/progress) atomically, no reliance on ON DELETE CASCADE, no swallowed-
      // delete orphans. Loop CONTINUES (resilience preserved exactly). ROLLBACK TO is
      // try-guarded so a throw before SAVEPOINT (no savepoint open) is harmless.
      try { await x('ROLLBACK TO sp_text;'); await x('RELEASE sp_text;'); } catch (_) {}
      // The in-memory remaps are NOT transactional — drop this failed text's entries so a
      // later notes_advanced FK-rewire can't target a now-discarded id (dangling-FK guard).
      const _ot = String(textData.id || '');
      if (_ot) oldToNewTextId.delete(_ot);
      for (const s of (textData.sentences || [])) { const _os = String((s && (s.row_id || s.id)) || ''); if (_os) oldToNewSentenceId.delete(_os); }
      if (newTextId) { for (const k of [...inlineFreeNoteIdByTargetKey.keys()]) if (k.startsWith(newTextId + ':')) inlineFreeNoteIdByTargetKey.delete(k); }
    }
  }

  // ── Phase 9.1.D: advanced notes payload (web-only) ─────────────────────
  // After the main library.json import loop has populated text + sentence
  // id remaps, apply the notes_advanced.json payload (when present) with
  // FK rewiring. See _applyAdvancedNotesPayload for collision handling.
  const advanced = (bundleObj && bundleObj.notes_advanced) || null;
  if (advanced && typeof advanced === 'object') {
    try {
      await x('SAVEPOINT sp_na;');
      const advResult = await _applyAdvancedNotesPayload(advanced, {
        oldToNewTextId,
        oldToNewSentenceId,
        inlineFreeNoteIdByTargetKey,
      });
      await x('RELEASE sp_na;');
      result.notes_advanced = advResult;
    } catch (e) {
      try { await x('ROLLBACK TO sp_na;'); await x('RELEASE sp_na;'); } catch (_) {}
      result.errors.push({ stage: 'notes_advanced', error: e && e.message ? e.message : String(e) });
    }
  }

  // P2 §6.5 — userRestore: пользовательский импорт = утверждение существования → undelete-интенты
  // для всех non-corpus text_key бандла (снимут облачный tombstone на следующем синке Зала).
  if (userRestore) {
    for (const item of texts) {
      try {
        const tk = String((item && (item.text_key || (item.text && item.text.text_key))) || '').trim();
        if (!tk) continue;
        let corpus = !!(item && item.corpus);
        if (!corpus && item && item.source_meta && item.source_meta.corpus) corpus = true;
        if (!corpus) {
          const smj = (item && (item.source_meta_json || (item.text && item.text.source_meta_json))) || null;
          if (smj) { try { const sm = JSON.parse(smj); corpus = !!(sm && sm.corpus); } catch (_) {} }
        }
        if (corpus) continue;
        await r(`DELETE FROM artifact_sync_intents WHERE artifact_key = ?`, [tk]);
        await r(`INSERT INTO artifact_sync_intents (op, artifact_key) VALUES ('undelete', ?)`, [tk]);
      } catch (_) {}
    }
  }

  await x('COMMIT;'); _txOpen = false;
  } catch (eOuter) {
    // Unexpected throw escaped all inner per-text/shelf/na catches → discard the whole
    // open transaction (true crash-rollback; no half-written orphans) and rethrow so the
    // caller (e.g. autoImportCanon) handles it.
    if (_txOpen) { try { await x('ROLLBACK;'); } catch (_) {} }
    throw eOuter;
  }

  // IndexedDB can take longer than the SQLite idle lease on a phone.
  // Bind glosses against committed rows and still await their persistence before returning.
  for (const entry of glossLayers) await rememberGloss(entry);
  return result;
}

// Phase 9.1.D: Apply notes_advanced.json payload to OPFS with FK rewiring.
// Handles three classes of remap:
//   1. Note ids — every imported note gets a fresh UUID; old → new map is
//      built as we iterate so versions + links can resolve.
//   2. target_id for kind ∈ {sentence, text, note} — looked up via the
//      respective remap. For kind ∈ {root, binyan, free, word}, target_id
//      is opaque user data (root_3letter / binyan name / free=null) and
//      is preserved verbatim.
//   3. text_id (the denormalized FK for partition) — looked up via
//      oldToNewTextId. If the text wasn't imported (mode='skip' on a
//      collision), text-bound notes for it are silently dropped.
//
// Special case: sentence-bound free notes are also created inline via
// upsertNote() in the main loop (riding on `row.note`). To avoid duplicate
// rows, we MERGE the advanced-notes entry into the inline row (same id),
// rather than create a fresh one. Versions + links are then attached to
// that pre-existing inline note id.
//
// Returns { notes: { inserted, merged, dropped }, versions: { inserted, dropped },
//           links: { inserted, dropped }, roots: { inserted } }.
async function _applyAdvancedNotesPayload(payload, ctx) {
  const out = {
    notes:    { inserted: 0, merged: 0, dropped: 0 },
    versions: { inserted: 0, dropped: 0 },
    links:    { inserted: 0, dropped: 0 },
    roots:    { inserted: 0 },
  };
  const oldToNewTextId = (ctx && ctx.oldToNewTextId) || new Map();
  const oldToNewSentenceId = (ctx && ctx.oldToNewSentenceId) || new Map();
  const inlineFreeNoteIdByTargetKey = (ctx && ctx.inlineFreeNoteIdByTargetKey) || new Map();

  const _remap = (map, oldId) => {
    const k = oldId == null ? '' : String(oldId);
    if (!k) return null;
    return map.has(k) ? map.get(k) : null;
  };

  const oldToNewNoteId = new Map();

  // R-3.7 — forward-compat guard. KNOWN_MAX is the newest payload schema this
  // build understands; a newer bundle may carry sections/fields we don't import
  // (silent drop). Warn but proceed with the sections we DO know.
  const KNOWN_MAX = 3;
  const payloadVer = Number(payload && payload.schema_version) || 1;
  if (payloadVer > KNOWN_MAX) {
    try { console.warn('[import] notes_advanced schema_version ' + payloadVer + ' > ' + KNOWN_MAX + ' — bundle from a newer app version; some data may not import.'); } catch (_) {}
  }
  out.schema_version = payloadVer;

  // Pass 1 — notes_v2. Build the note id remap.
  const notes = Array.isArray(payload.notes) ? payload.notes : [];
  for (const n of notes) {
    if (!n || typeof n !== 'object') { out.notes.dropped++; continue; }
    const oldId = String(n.id || '');
    if (!oldId) { out.notes.dropped++; continue; }
    const tk = String(n.target_kind || 'sentence');
    if (!_TARGET_KINDS.has(tk)) { out.notes.dropped++; continue; }
    const nt = String(n.note_type || 'free');
    if (!_NOTE_TYPES.has(nt)) { out.notes.dropped++; continue; }

    // Remap text_id
    const oldTextId = n.text_id ? String(n.text_id) : null;
    let newTextId = null;
    if (oldTextId) {
      newTextId = _remap(oldToNewTextId, oldTextId);
      if (!newTextId) { out.notes.dropped++; continue; } // text wasn't imported
    }

    // Remap target_id by target_kind
    let newTargetId = null;
    if (tk === 'sentence') {
      newTargetId = _remap(oldToNewSentenceId, n.target_id);
      if (!newTargetId) { out.notes.dropped++; continue; }
    } else if (tk === 'text') {
      newTargetId = _remap(oldToNewTextId, n.target_id);
      if (!newTargetId) { out.notes.dropped++; continue; }
    } else if (tk === 'note') {
      // Forward reference to another note in this same payload — resolved
      // in pass 1b below (after all note ids are known).
      newTargetId = '__pending_note_remap__:' + String(n.target_id || '');
    } else if (tk === 'word') {
      // Word notes carry a COMPOSITE target_id "<sentenceId>:<wordOffset>" — the
      // sentence part is an FK that must be rewired like a sentence note's, else
      // the note imports but listNotesForRow / getRowNoteCounts (which match on the
      // CURRENT sentence id prefix) never find it → orphaned per-row (no panel
      // entry, no 📝 count). Remap the sentence component; keep the offset. A
      // legacy bare-lemma target_id (no ":") is kept verbatim. If the sentence
      // wasn't imported, drop (can't anchor) — same as the sentence-note branch.
      const raw = n.target_id != null ? String(n.target_id) : '';
      const ci = raw.indexOf(':');
      if (ci > 0) {
        const newSid = _remap(oldToNewSentenceId, raw.slice(0, ci));
        if (!newSid) { out.notes.dropped++; continue; }
        newTargetId = newSid + raw.slice(ci);          // "<newSid>:<offset>"
      } else {
        newTargetId = raw || null;
      }
    } else {
      // root / binyan / free: target_id is opaque user data.
      newTargetId = n.target_id != null ? String(n.target_id) : null;
    }

    // Sentence-bound free note duplicate-merge: re-use the inline-path id.
    let newNoteId = null;
    let didMerge = false;
    if (tk === 'sentence' && nt === 'free' && newTextId && newTargetId) {
      const inlineKey = newTextId + ':' + newTargetId;
      if (inlineFreeNoteIdByTargetKey.has(inlineKey)) {
        newNoteId = inlineFreeNoteIdByTargetKey.get(inlineKey);
        didMerge = true;
      }
    }
    // Canonical-note dedup-key merge: a note carrying a gen_dedup_key that
    // already exists (merge into a non-empty library, or a re-import) must NOT
    // be inserted again — the ux_notes_v2_dedup UNIQUE index would reject it and
    // the note would be dropped. Reuse the existing canonical note so versions/
    // occurrences attach to it (mirrors the inline-free merge above).
    if (!newNoteId && n.gen_dedup_key) {
      try {
        const existingCanon = await findNoteByDedupKey(String(n.gen_dedup_key));
        if (existingCanon && existingCanon.id) { newNoteId = String(existingCanon.id); didMerge = true; }
      } catch (_) {}
    }
    if (!newNoteId) {
      newNoteId = (typeof crypto !== 'undefined' && crypto.randomUUID)
        ? crypto.randomUUID()
        : ('n-imp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
    }
    oldToNewNoteId.set(oldId, newNoteId);

    if (didMerge) {
      // Body already inserted via inline upsertNote — leave it alone, but
      // update the row's note_type / audio_anchor_ms etc. if the bundle
      // carries richer metadata. body_json stays inline-set value.
      try {
        const fields = [];
        const values = [];
        if (n.title != null) { fields.push('title = ?');                    values.push(String(n.title || '')); }
        if (n.audio_anchor_ms != null) { fields.push('audio_anchor_ms = ?'); values.push(Number(n.audio_anchor_ms) || null); }
        if (n.audio_asset_key != null) { fields.push('audio_asset_key = ?'); values.push(String(n.audio_asset_key)); }
        if (n.srs_card_id != null)     { fields.push('srs_card_id = ?');     values.push(String(n.srs_card_id)); }
        if (fields.length > 0) {
          values.push(newNoteId);
          await r(`UPDATE notes_v2 SET ${fields.join(', ')} WHERE id = ?`, values);
        }
      } catch (_) {}
      out.notes.merged++;
    } else {
      // Fresh insert.
      const bodyJson = (typeof n.body_json === 'string') ? n.body_json : JSON.stringify({});
      // body_json validation guard — schema CHECK will reject invalid; we
      // pre-validate here to drop gracefully rather than throw.
      try { JSON.parse(bodyJson); } catch (_) { out.notes.dropped++; continue; }
      // The 'note' target_kind needs deferred resolution; insert with NULL
      // and patch in pass 1b.
      const insertTargetId = (tk === 'note') ? null : newTargetId;
      try {
        await r(
          `INSERT INTO notes_v2
             (id, target_kind, target_id, text_id, note_type, title, body_json,
              audio_anchor_ms, audio_asset_key, srs_card_id,
              source, confidence, model_version, user_touched, gen_dedup_key,
              created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            newNoteId, tk, insertTargetId, newTextId, nt,
            String(n.title || ''), bodyJson,
            Number.isFinite(n.audio_anchor_ms) ? Math.max(0, Math.round(n.audio_anchor_ms)) : null,
            n.audio_asset_key != null ? String(n.audio_asset_key) : null,
            n.srs_card_id     != null ? String(n.srs_card_id)     : null,
            // R-3.6 — preserve note provenance so canonical/auto notes survive the
            // round-trip (was dropped → everything became source='user'). Old
            // bundles lack these fields → same defaults as before (user/1/null).
            (n.source != null ? String(n.source) : 'user'),
            (Number.isFinite(n.confidence) ? n.confidence : null),
            (n.model_version != null ? String(n.model_version) : null),
            (n.user_touched != null ? (n.user_touched ? 1 : 0) : 1),
            (n.gen_dedup_key != null ? String(n.gen_dedup_key) : null),
            n.created_at || new Date().toISOString(),
            n.updated_at || new Date().toISOString(),
          ]
        );
        // For target_kind='note', mark for deferred resolution.
        if (tk === 'note') {
          n.__pending_target_id = String(n.target_id || '');
        }
        out.notes.inserted++;
      } catch (e) {
        out.notes.dropped++;
      }
    }
  }

  // Pass 1b — deferred target_id resolution for target_kind='note'.
  for (const n of notes) {
    if (String(n.target_kind || '') !== 'note') continue;
    if (!n.__pending_target_id) continue;
    const oldId = String(n.id || '');
    const newFromId = oldToNewNoteId.get(oldId);
    const newTargetNoteId = oldToNewNoteId.get(n.__pending_target_id);
    if (!newFromId) continue;
    if (newTargetNoteId) {
      try {
        await r('UPDATE notes_v2 SET target_id = ? WHERE id = ?', [newTargetNoteId, newFromId]);
      } catch (_) {}
    } else {
      // Target wasn't in the payload (or failed to insert) — leave target_id
      // NULL; backlinks panel will tolerate this as a broken-link.
    }
  }

  // Pass 2 — note_versions. note_id remap; (note_id, version) unique so
  // accept whatever versions came in (could be < 50 per note).
  const versions = Array.isArray(payload.versions) ? payload.versions : [];
  for (const v of versions) {
    if (!v || typeof v !== 'object') { out.versions.dropped++; continue; }
    const newNoteId = oldToNewNoteId.get(String(v.note_id || ''));
    if (!newNoteId) { out.versions.dropped++; continue; }
    const bodyJson = (typeof v.body_json === 'string') ? v.body_json : JSON.stringify({});
    try { JSON.parse(bodyJson); } catch (_) { out.versions.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO note_versions
           (note_id, version, body_json, diff_summary, edited_at)
         VALUES (?, ?, ?, ?, ?)`,
        [
          newNoteId,
          Math.max(1, Number(v.version) || 1),
          bodyJson,
          v.diff_summary ?? null,
          v.edited_at || new Date().toISOString(),
        ]
      );
      out.versions.inserted++;
    } catch (_) {
      out.versions.dropped++;
    }
  }

  // Pass 3 — note_links. from_note_id remap + to_id remap when to_kind
  // points to a note/text/sentence we control.
  const links = Array.isArray(payload.links) ? payload.links : [];
  for (const l of links) {
    if (!l || typeof l !== 'object') { out.links.dropped++; continue; }
    const newFromId = oldToNewNoteId.get(String(l.from_note_id || ''));
    if (!newFromId) { out.links.dropped++; continue; }
    const toKind = String(l.to_kind || '');
    let newToId = null;
    if (toKind === 'note') {
      newToId = oldToNewNoteId.get(String(l.to_id || '')) || null;
    } else if (toKind === 'sentence') {
      newToId = _remap(oldToNewSentenceId, l.to_id);
    } else if (toKind === 'text') {
      newToId = _remap(oldToNewTextId, l.to_id);
    } else {
      // root / binyan / word — opaque user data
      newToId = l.to_id != null ? String(l.to_id) : null;
    }
    if (!newToId) { out.links.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO note_links
           (from_note_id, to_kind, to_id, link_alias, created_at)
         VALUES (?, ?, ?, ?, ?)`,
        [newFromId, toKind, newToId, l.link_alias ?? null, l.created_at || new Date().toISOString()]
      );
      out.links.inserted++;
    } catch (_) {
      out.links.dropped++;
    }
  }

  // Pass 4 — roots. Always INSERT OR IGNORE; user-customized rows merge
  // with the seed dictionary. my_note_id remaps via oldToNewNoteId.
  const roots = Array.isArray(payload.roots) ? payload.roots : [];
  for (const root of roots) {
    if (!root || !root.root_3letter) continue;
    const newMyNoteId = root.my_note_id ? oldToNewNoteId.get(String(root.my_note_id)) : null;
    try {
      await r(
        `INSERT OR IGNORE INTO roots (root_3letter, gloss, my_note_id) VALUES (?, ?, ?)`,
        [String(root.root_3letter), root.gloss ?? null, newMyNoteId ?? null]
      );
      out.roots.inserted++;
    } catch (_) { /* skip */ }
  }

  // Pass 5 — sentence_morph (stored Dicta morphology). Remap text_id +
  // sentence_id like word-note FKs, then saveSentenceMorph so the word_study
  // editor auto-fills POS / root-hint OFFLINE (no live Dicta call needed).
  out.sentence_morph = { inserted: 0, dropped: 0 };
  const sentMorph = Array.isArray(payload.sentence_morph) ? payload.sentence_morph : [];
  for (const e of sentMorph) {
    if (!e || typeof e !== 'object') { out.sentence_morph.dropped++; continue; }
    const newTid = _remap(oldToNewTextId, e.text_id);
    const newSid = _remap(oldToNewSentenceId, e.sentence_id);
    if (!newTid || !newSid || !Array.isArray(e.tokens) || !e.tokens.length) { out.sentence_morph.dropped++; continue; }
    try { await saveSentenceMorph(newTid, newSid, e.model_version || '', e.tokens, e.provider || 'dicta-morph'); out.sentence_morph.inserted++; }
    catch (_) { out.sentence_morph.dropped++; }
  }

  // Pass 6 — note_occurrences (R-3.6). Restore WHERE each note appears so
  // canonical autogen notes (text_id NULL) regain their reading-view positions
  // after import (was dropped entirely before). Remap note/text/sentence ids;
  // INSERT OR IGNORE is idempotent via ux_note_occ (note_id,sentence_id,offset).
  out.occurrences = { inserted: 0, dropped: 0 };
  const occ = Array.isArray(payload.occurrences) ? payload.occurrences : [];
  // P0 slim — anchor-shaped строки {note_dedup_key?, text_key, order_index}: sentence-id
  // экспортёра бесполезны на другом устройстве; резолв по (text_key, order_index) + заметка
  // по dedup-key (внешняя каноническая) или по бандловому remap. Кэши — на время импорта.
  const _tidByKey = new Map();
  const _sidByAnchor = new Map();
  const _resolveTextIdByKey = async (tk) => {
    if (_tidByKey.has(tk)) return _tidByKey.get(tk);
    let tid = null;
    try { const rows = await q('SELECT id FROM texts WHERE text_key = ?', [tk]); tid = rows[0] ? String(rows[0].id) : null; } catch (_) {}
    _tidByKey.set(tk, tid);
    return tid;
  };
  const _resolveSidByAnchor = async (tid, oi) => {
    const ck = tid + ':' + oi;
    if (_sidByAnchor.has(ck)) return _sidByAnchor.get(ck);
    let sid = null;
    try { const rows = await q('SELECT id FROM sentences WHERE text_id = ? AND order_index = ?', [tid, oi]); sid = rows[0] ? String(rows[0].id) : null; } catch (_) {}
    _sidByAnchor.set(ck, sid);
    return sid;
  };
  for (const o of occ) {
    if (!o || typeof o !== 'object') { out.occurrences.dropped++; continue; }
    let newNoteId = oldToNewNoteId.get(String(o.note_id || '')) || null;
    if (!newNoteId && o.note_dedup_key) {
      try { const exn = await findNoteByDedupKey(String(o.note_dedup_key)); newNoteId = exn && exn.id ? String(exn.id) : null; } catch (_) {}
    }
    if (!newNoteId) { out.occurrences.dropped++; continue; }     // note neither imported nor resolvable
    let newSid = o.sentence_id ? _remap(oldToNewSentenceId, o.sentence_id) : null;
    let newTid = o.text_id ? _remap(oldToNewTextId, o.text_id) : null;
    if (!newSid && o.text_key && o.order_index != null) {
      newTid = await _resolveTextIdByKey(String(o.text_key));
      newSid = newTid ? await _resolveSidByAnchor(newTid, Number(o.order_index)) : null;
    }
    if (!newSid) { out.occurrences.dropped++; continue; }         // can't anchor without a sentence
    try {
      // NULL-safe дедуп (критика F1-9): ux_note_occ с NULL word_offset НЕ дедупит (NULLs
      // distinct) — существование проверяем IS-сравнением, не полагаясь на OR IGNORE.
      const _wo = Number.isFinite(o.word_offset) ? o.word_offset : null;
      const dup = await q(
        'SELECT 1 x FROM note_occurrences WHERE note_id = ? AND sentence_id = ? AND word_offset IS ? LIMIT 1',
        [newNoteId, newSid, _wo]);
      if (dup && dup.length) { out.occurrences.inserted++; continue; }   // уже есть — идемпотентно
      await r(
        `INSERT OR IGNORE INTO note_occurrences (note_id, text_id, sentence_id, word_offset, surface)
         VALUES (?, ?, ?, ?, ?)`,
        [newNoteId, newTid, newSid, _wo,
         o.surface != null ? String(o.surface) : null]
      );
      out.occurrences.inserted++;
    } catch (_) { out.occurrences.dropped++; }
  }

  // Pass 6b — append-only lexical resolution events. Occurrence ids are
  // device-local because sentence ids remap; portable source/candidate anchors
  // remain unchanged and decide whether the event is effective or stale.
  out.lexical_resolution_events = { inserted: 0, dropped: 0 };
  for (const ev of (Array.isArray(payload.lexical_resolution_events) ? payload.lexical_resolution_events : [])) {
    if (!ev || typeof ev !== 'object') { out.lexical_resolution_events.dropped++; continue; }
    const newTid = _remap(oldToNewTextId, ev.text_id);
    const newSid = _remap(oldToNewSentenceId, ev.sentence_id);
    const wo = Number(ev.word_offset);
    if (!newTid || !newSid || !Number.isInteger(wo) || wo < 0) { out.lexical_resolution_events.dropped++; continue; }
    try {
      const rebound = globalThis.LexicalResolutionCore.rebindPortableEvent(ev, { text_id: newTid, sentence_id: newSid });
      const res = await appendLexicalResolutionEvent(rebound);
      if (res.inserted) out.lexical_resolution_events.inserted++;
    } catch (_) { out.lexical_resolution_events.dropped++; }
  }

  // ── R-3.7 full-backup state (schema_version ≥ 2). All FK ids remap via the
  //    maps above; a row whose required ref doesn't remap is dropped. Idempotent
  //    on re-import (existing-card reuse + INSERT OR IGNORE/REPLACE). v1 bundles
  //    have none of these arrays → these passes are no-ops. ──
  const uuid = () => (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('imp-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  const oldToNewCardId = new Map();

  // Pass 7 — srs_cards (build oldToNewCardId). entity_id + source_* remap by
  // entity_type; template_id is a stable seeded id (verbatim). Reuse an existing
  // card for the same (entity,template) so re-import / pre-carded notes don't
  // violate UNIQUE(entity_type,entity_id,template_id).
  out.srs_cards = { inserted: 0, merged: 0, dropped: 0 };
  for (const c of (Array.isArray(payload.srs_cards) ? payload.srs_cards : [])) {
    if (!c || !c.id) { out.srs_cards.dropped++; continue; }
    const et = String(c.entity_type || 'note');
    let newSourceNoteId = null, newSourceSentenceId = null, newEntityId = null;
    if (et === 'note') {
      newSourceNoteId = oldToNewNoteId.get(String(c.source_note_id || c.entity_id || '')) || null;
      newEntityId = newSourceNoteId;
    } else if (et === 'sentence') {
      newSourceSentenceId = _remap(oldToNewSentenceId, c.source_sentence_id || c.entity_id);
      newEntityId = newSourceSentenceId;
    } else {
      newEntityId = oldToNewNoteId.get(String(c.entity_id || '')) || _remap(oldToNewSentenceId, c.entity_id) || null;
    }
    if (!newEntityId) { out.srs_cards.dropped++; continue; }     // can't anchor → drop
    const tpl = String(c.template_id || 'tpl_note_word_study');
    try {
      const exist = await q('SELECT id FROM srs_cards WHERE entity_type=? AND entity_id=? AND template_id=?', [et, newEntityId, tpl]);
      if (exist && exist.length) { oldToNewCardId.set(String(c.id), String(exist[0].id)); out.srs_cards.merged++; continue; }
      const newId = uuid();
      await r(
        `INSERT INTO srs_cards (id, entity_type, entity_id, template_id, source_sentence_id, source_note_id,
           meta_json, state, due_date, interval_days, ease_factor, lapses, reps, created_at, updated_at, last_review_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [newId, et, newEntityId, tpl, newSourceSentenceId, newSourceNoteId,
         (typeof c.meta_json === 'string' ? c.meta_json : '{}'),
         String(c.state || 'new'), c.due_date || null,
         Number(c.interval_days) || 0, Number.isFinite(c.ease_factor) ? c.ease_factor : 2.5,
         Number(c.lapses) || 0, Number(c.reps) || 0,
         c.created_at || new Date().toISOString(), c.updated_at || new Date().toISOString(),
         c.last_review_at || null]
      );
      oldToNewCardId.set(String(c.id), newId);
      out.srs_cards.inserted++;
    } catch (_) { out.srs_cards.dropped++; }
  }

  // Patch notes_v2.srs_card_id backlink to the new card id (or NULL if the card
  // couldn't be imported — avoid a dangling reference).
  for (const n of notes) {
    if (!n || !n.srs_card_id) continue;
    const newNoteId = oldToNewNoteId.get(String(n.id || ''));
    if (!newNoteId) continue;
    const newCardId = oldToNewCardId.get(String(n.srs_card_id)) || null;
    try { await r('UPDATE notes_v2 SET srs_card_id = ? WHERE id = ?', [newCardId, newNoteId]); } catch (_) {}
  }

  // Pass 8 — srs_review_events (remap card_id; KEEP the original event id). Retention P0 fix
  // (recon B5): a fresh uuid() here never conflicted, so "idempotent via id PK" was FALSE —
  // re-importing the same bundle duplicated the whole review history onto the Pass-7-merged
  // card, silently inflating reps for any replay consumer. Original ids are uuids minted at
  // review time (unique across devices), so preserving them + INSERT OR IGNORE is both a real
  // idempotency key and a real two-device merge.
  out.srs_review_events = { inserted: 0, dropped: 0 };
  for (const e of (Array.isArray(payload.srs_review_events) ? payload.srs_review_events : [])) {
    const cid = e && oldToNewCardId.get(String(e.card_id || ''));
    if (!cid) { out.srs_review_events.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO srs_review_events (id, card_id, rating, interval_before, interval_after, ease_before, ease_after, review_time_ms, reviewed_at)
         VALUES (?,?,?,?,?,?,?,?,?)`,
        [String(e.id || uuid()), cid, Number(e.rating) || 0, e.interval_before ?? null, e.interval_after ?? null,
         e.ease_before ?? null, e.ease_after ?? null, e.review_time_ms ?? null, e.reviewed_at || new Date().toISOString()]
      );
      out.srs_review_events.inserted++;
    } catch (_) { out.srs_review_events.dropped++; }
  }

  // Pass 9 — srs_attempts (remap card_id; session_id dropped — sessions aren't exported).
  out.srs_attempts = { inserted: 0, dropped: 0 };
  for (const a of (Array.isArray(payload.srs_attempts) ? payload.srs_attempts : [])) {
    const cid = a && oldToNewCardId.get(String(a.card_id || ''));
    if (!cid) { out.srs_attempts.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO srs_attempts (id, session_id, card_id, attempt_type, user_answer, normalized_answer, normalized_expected, is_correct, latency_ms, meta_json, created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [uuid(), null, cid, String(a.attempt_type || 'review'), a.user_answer ?? null, a.normalized_answer ?? null,
         a.normalized_expected ?? null, a.is_correct ? 1 : 0, a.latency_ms ?? null,
         (typeof a.meta_json === 'string' ? a.meta_json : '{}'), a.created_at || new Date().toISOString()]
      );
      out.srs_attempts.inserted++;
    } catch (_) { out.srs_attempts.dropped++; }
  }

  // Pass 10 — srs_card_exports (remap card_id; idempotent via UNIQUE(provider,card_id)).
  out.srs_card_exports = { inserted: 0, dropped: 0 };
  for (const x of (Array.isArray(payload.srs_card_exports) ? payload.srs_card_exports : [])) {
    const cid = x && oldToNewCardId.get(String(x.card_id || ''));
    if (!cid) { out.srs_card_exports.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO srs_card_exports (id, provider, card_id, deck_name, model_name, template_code, external_note_id, external_card_ids_json, export_hash, last_sync_status, last_error, exported_at, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        [uuid(), String(x.provider || 'anki'), cid, x.deck_name ?? null, x.model_name ?? null, x.template_code ?? null,
         x.external_note_id ?? null, (typeof x.external_card_ids_json === 'string' ? x.external_card_ids_json : '[]'),
         String(x.export_hash || ''), String(x.last_sync_status || 'ok'), x.last_error ?? null, x.exported_at ?? null,
         x.created_at || new Date().toISOString(), x.updated_at || new Date().toISOString()]
      );
      out.srs_card_exports.inserted++;
    } catch (_) { out.srs_card_exports.dropped++; }
  }

  // Pass 11 — anki_word_exports (remap note_id; idempotent via note_id PK / REPLACE).
  out.anki_word_exports = { inserted: 0, dropped: 0 };
  for (const w of (Array.isArray(payload.anki_word_exports) ? payload.anki_word_exports : [])) {
    const nid = w && oldToNewNoteId.get(String(w.note_id || ''));
    if (!nid) { out.anki_word_exports.dropped++; continue; }
    try {
      await r(
        `INSERT OR REPLACE INTO anki_word_exports (note_id, deck_name, model_name, body_hash, exported_at, updated_at)
         VALUES (?,?,?,?,?,?)`,
        [nid, w.deck_name ?? null, w.model_name ?? null, w.body_hash ?? null,
         w.exported_at || new Date().toISOString(), w.updated_at || new Date().toISOString()]
      );
      out.anki_word_exports.inserted++;
    } catch (_) { out.anki_word_exports.dropped++; }
  }

  // Pass 12 — events (remap typed FK ids; drop only when a PRESENT ref fails to
  // remap; keep global events. Retention P0 fix (recon B5): KEEP the original event id —
  // uuid() here destroyed the deterministic 'anki:<reviewId>' identity on a migrated device
  // (recordAnkiReviews' INSERT OR IGNORE dedupe stopped working) and made re-imports duplicate
  // history. Original ids are unique (uuid at creation / 'anki:<reviewId>'), so preserving
  // them + OR IGNORE is the real idempotency key.
  out.events = { inserted: 0, dropped: 0 };
  for (const ev of (Array.isArray(payload.events) ? payload.events : [])) {
    if (!ev || typeof ev !== 'object') { out.events.dropped++; continue; }
    let drop = false;
    const remapRef = (val, map) => { if (val == null || val === '') return null; const v = _remap(map, val); if (!v) drop = true; return v; };
    const nNote = remapRef(ev.note_id, oldToNewNoteId);
    const nText = remapRef(ev.text_id, oldToNewTextId);
    const nSent = remapRef(ev.sentence_id, oldToNewSentenceId);
    const nCard = (ev.card_id != null && ev.card_id !== '') ? (oldToNewCardId.get(String(ev.card_id)) || (drop = true, null)) : null;
    if (drop) { out.events.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO events (id, ts, event_type, entity_type, entity_id, session_id, text_id, sentence_id, note_id, card_id, source, payload_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [String(ev.id || uuid()), ev.ts || new Date().toISOString(), String(ev.event_type || 'unknown'),
         ev.entity_type ?? null, ev.entity_id ?? null, ev.session_id ?? null,
         nText, nSent, nNote, nCard, ev.source ?? null,
         (typeof ev.payload_json === 'string' ? ev.payload_json : '{}')]
      );
      out.events.inserted++;
    } catch (_) { out.events.dropped++; }
  }

  // Pass 13 — translation_overrides (natural key — no remap; idempotent via UNIQUE).
  out.translation_overrides = { inserted: 0, dropped: 0 };
  for (const t of (Array.isArray(payload.translation_overrides) ? payload.translation_overrides : [])) {
    if (!t || !t.he_hash || !t.target_lang) { out.translation_overrides.dropped++; continue; }
    try {
      await r(
        `INSERT OR IGNORE INTO translation_overrides (id, he_hash, he, he_niqqud, translit, ru, target_lang, provider_scope, note, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [uuid(), String(t.he_hash), String(t.he || ''), t.he_niqqud ?? null, t.translit ?? null, t.ru ?? null,
         String(t.target_lang), String(t.provider_scope || '*'), t.note ?? null,
         t.created_at || new Date().toISOString(), t.updated_at || new Date().toISOString()]
      );
      out.translation_overrides.inserted++;
    } catch (_) { out.translation_overrides.dropped++; }
  }

  // Pass 14 — review_log (Retention P0, recon §3.2). NO remap: item_key is the canonical lemma
  // key (device-independent) and ids are content-deterministic/global — INSERT OR IGNORE by PK
  // IS the merge. Malformed rows are refused by the same validation as appendReviewLog.
  out.review_log = { inserted: 0, dropped: 0 };
  {
    const rlRows = Array.isArray(payload.review_log) ? payload.review_log : [];
    if (rlRows.length) {
      const before = await countReviewLog();
      const res = await appendReviewLog(rlRows);
      out.review_log.inserted = (await countReviewLog()) - before;
      out.review_log.dropped = res.refused;
    }
  }

  // Pass 15 — word_status (Retention P0, recon B6). Natural key lemma_key (no remap). Merge is
  // newer-updated_at-wins BY COLUMN GROUP: the status axis follows the newer row; the srs_*
  // schedule group is taken from the incoming row ONLY when it actually carries a schedule
  // (srs_due present) — an incoming never-trained row must not wipe a local schedule (the
  // UPSERT-preserve lesson); source anchors keep the COALESCE discipline of migration 060.
  out.word_status = { inserted: 0, dropped: 0 };
  for (const w of (Array.isArray(payload.word_status) ? payload.word_status : [])) {
    const lk = w && w.lemma_key != null ? String(w.lemma_key).trim() : '';
    const st = w && w.status != null ? String(w.status).trim() : '';
    if (!lk || !st || !_WS_VALUES[st] || _badTargetKey(lk)) { out.word_status.dropped++; continue; }
    try {
      await r(
        `INSERT INTO word_status (lemma_key, status, updated_at, srs_due, srs_interval, srs_reps, srs_lapses, srs_text_key, srs_sentence_id, srs_order_index, srs_surface, srs_stability, srs_difficulty, srs_reviewed_at, srs_scheme)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(lemma_key) DO UPDATE SET
           status = excluded.status, updated_at = excluded.updated_at,
           srs_due      = CASE WHEN excluded.srs_due IS NOT NULL THEN excluded.srs_due      ELSE srs_due      END,
           srs_interval = CASE WHEN excluded.srs_due IS NOT NULL THEN excluded.srs_interval ELSE srs_interval END,
           srs_reps     = CASE WHEN excluded.srs_due IS NOT NULL THEN excluded.srs_reps     ELSE srs_reps     END,
           srs_lapses   = CASE WHEN excluded.srs_due IS NOT NULL THEN excluded.srs_lapses   ELSE srs_lapses   END,
           srs_stability   = CASE WHEN excluded.srs_due IS NOT NULL THEN COALESCE(excluded.srs_stability, srs_stability)     ELSE srs_stability   END,
           srs_difficulty  = CASE WHEN excluded.srs_due IS NOT NULL THEN COALESCE(excluded.srs_difficulty, srs_difficulty)   ELSE srs_difficulty  END,
           srs_reviewed_at = CASE WHEN excluded.srs_due IS NOT NULL THEN COALESCE(excluded.srs_reviewed_at, srs_reviewed_at) ELSE srs_reviewed_at END,
           srs_scheme      = CASE WHEN excluded.srs_due IS NOT NULL THEN COALESCE(excluded.srs_scheme, srs_scheme)           ELSE srs_scheme      END,
           srs_text_key    = COALESCE(excluded.srs_text_key, srs_text_key),
           srs_sentence_id = COALESCE(excluded.srs_sentence_id, srs_sentence_id),
           srs_order_index = COALESCE(excluded.srs_order_index, srs_order_index),
           srs_surface     = COALESCE(excluded.srs_surface, srs_surface)
         WHERE excluded.updated_at > word_status.updated_at`,
        [lk, st, w.updated_at || new Date().toISOString(), w.srs_due ?? null,
         Number(w.srs_interval) || 0, Number(w.srs_reps) || 0, Number(w.srs_lapses) || 0,
         w.srs_text_key ?? null, w.srs_sentence_id ?? null,
         w.srs_order_index != null ? Number(w.srs_order_index) : null, w.srs_surface ?? null,
         w.srs_stability != null ? Number(w.srs_stability) : null,
         w.srs_difficulty != null ? Number(w.srs_difficulty) : null,
         w.srs_reviewed_at ?? null, w.srs_scheme ?? null]
      );
      out.word_status.inserted++;
    } catch (_) { out.word_status.dropped++; }
  }

  // Pass 16 — study_day (Retention P0, recon B6). Natural key day; merge keeps the per-day MAX
  // of both counters (the ledger semantic — recordRecall counts up, available is already a MAX),
  // so a two-device union can only gain credit, never lose a streak day.
  out.study_day = { inserted: 0, dropped: 0 };
  for (const d of (Array.isArray(payload.study_day) ? payload.study_day : [])) {
    const day = d && d.day != null ? String(d.day).trim() : '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { out.study_day.dropped++; continue; }
    try {
      await r(
        `INSERT INTO study_day (day, recalls, available, updated_at)
         VALUES (?,?,?,?)
         ON CONFLICT(day) DO UPDATE SET
           recalls = MAX(study_day.recalls, excluded.recalls),
           available = MAX(study_day.available, excluded.available),
           updated_at = excluded.updated_at`,
        [day, Math.max(0, Number(d.recalls) || 0), Math.max(0, Number(d.available) || 0),
         d.updated_at || new Date().toISOString()]
      );
      out.study_day.inserted++;
    } catch (_) { out.study_day.dropped++; }
  }

  return out;
}

// ── Sync-hardening P0 — state_bundle (SYNC_HARDENING_P0P2_DESIGN §1/§6.2) ────────────────────
// ОДИН артефакт kind='state_bundle' с text-независимым состоянием, выпавшим из slim per-text
// бандлов: канонические word-заметки (text_id NULL) + versions/links, их occurrences с
// портируемыми якорями (text_key, order_index; corpus-тексты исключены — паритет: сегодня их
// occurrences всё равно дропались на импорте, плюс honesty «корпус — никогда»), полки,
// translation_overrides, anki_word_exports, study_day (канала ingest у него НЕТ — F2-4),
// user-customized roots. Комплемент TEXT_BOUND-предиката → покрытие полное by construction.
// Строки едут со СВОИМИ id (UUID глобально уникальны; state не проходит text-remap) — merge
// по gen_dedup_key, затем по id. srs_card_id вырезается (device-local FK на несинкуемый overlay).
// review_log/word_status НЕ едут: у лога свой канонический двусторонний синк (R12 no-dual-write).
const _STATE_BOUND_SQL = `(n.target_kind IN ('sentence','word','text') AND n.text_id IS NOT NULL)`;
const _NOTES_COLS = `n.id, n.target_kind, n.target_id, n.text_id, n.note_type, n.title, n.body_json,
  n.audio_anchor_ms, n.audio_asset_key, n.source, n.confidence, n.model_version, n.user_touched,
  n.gen_dedup_key, n.created_at, n.updated_at`;

// Дешёвый вектор изменений (§6.2, критика F1-3/F2-12): max-ts + counts КАЖДОГО компонента,
// чтобы occurrence-only действия (у occurrences есть только created_at) и УДАЛЕНИЯ (count
// падает, ts не растёт) были видимы. Future-ts клампится к now (F2-13): одна кривая строка
// не должна навсегда травить LWW-штамп.
export async function stateChangeSignal() {
  const one = async (sql) => { try { const rows = await q(sql, []); return rows && rows[0] ? rows[0] : {}; } catch (_) { return {}; } };
  const n   = await one(`SELECT COUNT(*) c, MAX(updated_at) m FROM notes_v2 n WHERE NOT ${_STATE_BOUND_SQL}`);
  const v   = await one(`SELECT COUNT(*) c FROM note_versions vv JOIN notes_v2 n ON n.id = vv.note_id WHERE NOT ${_STATE_BOUND_SQL}`);
  const l   = await one(`SELECT COUNT(*) c FROM note_links ll JOIN notes_v2 n ON n.id = ll.from_note_id WHERE NOT ${_STATE_BOUND_SQL}`);
  const o   = await one(`SELECT COUNT(*) c, MAX(oo.created_at) m FROM note_occurrences oo JOIN notes_v2 n ON n.id = oo.note_id WHERE NOT ${_STATE_BOUND_SQL}`);
  const sh  = await one(`SELECT COUNT(*) c, MAX(updated_at) m FROM shelves`);
  const tov = await one(`SELECT COUNT(*) c, MAX(updated_at) m FROM translation_overrides`);
  const aw  = await one(`SELECT COUNT(*) c, MAX(updated_at) m FROM anki_word_exports`);
  const sd  = await one(`SELECT COUNT(*) c, MAX(updated_at) m FROM study_day`);
  const rt  = await one(`SELECT COUNT(*) c FROM roots WHERE my_note_id IS NOT NULL`);
  const maxTs = [n.m, o.m, sh.m, tov.m, aw.m, sd.m].filter(Boolean).sort().slice(-1)[0] || null;
  const now = new Date().toISOString();
  // ts (публикуемый LWW-штамп) клампится; signal строится на СЫРОМ max — клампленный «дрожит»
  // (double-now при future-строке) и давал бы ложный localChanged каждый цикл.
  const ts = (maxTs && maxTs > now) ? now : maxTs;
  const counts = [n.c, v.c, l.c, o.c, sh.c, tov.c, aw.c, sd.c, rt.c].map((x2) => Number(x2) || 0);
  return { ts, signal: JSON.stringify([maxTs].concat(counts)) };
}

export async function exportStateBundle() {
  const sig = await stateChangeSignal();
  const notes = await q(`SELECT ${_NOTES_COLS} FROM notes_v2 n WHERE NOT ${_STATE_BOUND_SQL} ORDER BY n.created_at ASC, n.id ASC`);
  const versions = await q(
    `SELECT vv.note_id, vv.version, vv.body_json, vv.diff_summary, vv.edited_at
       FROM note_versions vv JOIN notes_v2 n ON n.id = vv.note_id
      WHERE NOT ${_STATE_BOUND_SQL} ORDER BY vv.note_id, vv.version ASC`);
  // Ссылки: to_dedup_key — фолбэк для канонических целей (id заметок другого множества
  // per-device и не резолвятся напрямую; счётный drop для нерезолвимого — §1.4).
  const links = await q(
    `SELECT ll.from_note_id, ll.to_kind, ll.to_id, ll.link_alias, ll.created_at,
            tn.gen_dedup_key AS to_dedup_key
       FROM note_links ll JOIN notes_v2 n ON n.id = ll.from_note_id
       LEFT JOIN notes_v2 tn ON (ll.to_kind = 'note' AND tn.id = ll.to_id)
      WHERE NOT ${_STATE_BOUND_SQL} ORDER BY ll.from_note_id, ll.to_kind, ll.to_id`);
  // Якоря occurrences — JOIN через sentences (o.text_id бывает NULL by design, критика F1-9).
  const occRaw = await q(
    `SELECT oo.note_id, oo.word_offset, oo.surface, s.order_index AS oi, s.text_id AS tid
       FROM note_occurrences oo
       JOIN notes_v2 n ON n.id = oo.note_id
       JOIN sentences s ON s.id = oo.sentence_id
      WHERE NOT ${_STATE_BOUND_SQL} ORDER BY oo.note_id, oo.id`);
  const textRows = await q('SELECT id, text_key, source_meta_json FROM texts', []);
  const tMeta = new Map();
  for (const t of (textRows || [])) {
    let corpus = false;
    try { const sm = t.source_meta_json ? JSON.parse(t.source_meta_json) : null; corpus = !!(sm && sm.corpus); } catch (_) {}
    tMeta.set(String(t.id), { key: t.text_key ? String(t.text_key) : null, corpus });
  }
  const occurrences = [];
  let occSkipped = 0;
  for (const o2 of (occRaw || [])) {
    const tm = tMeta.get(String(o2.tid));
    if (!tm || !tm.key || tm.corpus || o2.oi == null) { occSkipped++; continue; }
    occurrences.push({
      note_id: String(o2.note_id), text_key: tm.key, order_index: Number(o2.oi),
      word_offset: Number.isFinite(o2.word_offset) ? o2.word_offset : null,
      surface: o2.surface != null ? String(o2.surface) : null,
    });
  }
  const noteIdSet = new Set(notes.map((n2) => String(n2.id)));
  const rootsAll = await q('SELECT root_3letter, gloss, my_note_id FROM roots WHERE my_note_id IS NOT NULL ORDER BY root_3letter', []);
  const roots = (rootsAll || []).filter((r2) => noteIdSet.has(String(r2.my_note_id)));
  // Полки — С таймстампами (per-slug LWW на импорте; _exportShelves их вырезает — критика F1-2).
  const shelfRows = await q('SELECT * FROM shelves ORDER BY slug', []);
  const shelves = (shelfRows || []).map((row) => {
    let items = [];
    try { items = JSON.parse(row.items_json || '[]') || []; } catch (_) { items = []; }
    return {
      slug: row.slug, title: row.title, track: row.track, era: row.era || null, genre: row.genre || null,
      editorial_intro: row.editorial_intro || null, items,
      order: (row.order_index != null ? row.order_index : null),
      schema: row.schema_version || 1, origin: row.origin || null,
      canon_version: (row.canon_version != null ? row.canon_version : null),
      created_at: row.created_at || null, updated_at: row.updated_at || null,
    };
  });
  const overrides = await q('SELECT id, he_hash, he, he_niqqud, translit, ru, target_lang, provider_scope, note, created_at, updated_at FROM translation_overrides ORDER BY he_hash, target_lang, provider_scope', []);
  const anki = await q('SELECT note_id, deck_name, model_name, body_hash, exported_at, updated_at FROM anki_word_exports ORDER BY note_id', []);
  const studyDays = await q('SELECT day, recalls, available, updated_at FROM study_day ORDER BY day', []);
  const state = {
    notes, versions, links, occurrences, roots, shelves,
    translation_overrides: overrides || [], anki_word_exports: anki || [], study_day: studyDays || [],
  };
  return {
    format: 'linguistpro-state-v1', schema_version: 1,
    updated_at: sig.ts,                       // null ⇒ состояния нет, публиковать нечего
    occ_skipped: occSkipped,                  // corpus/безъякорные — счётно (не молча)
    state, signal: sig.signal,
  };
}

// Per-row LWW merge (§6.2, критика F1-2: union-by-ignore НЕ проносит правки и реверсит их
// в облаке). Идемпотентен; безопасен к повторному применению того же payload.
export async function importStateBundle(payload) {
  const st = payload && payload.state;
  if (!st || typeof st !== 'object') return { ok: false, error: 'BAD_STATE' };
  const out = {
    ok: true,
    notes: { inserted: 0, updated: 0, kept: 0, dropped: 0 },
    versions: { inserted: 0, dropped: 0 }, links: { inserted: 0, dropped: 0 },
    occurrences: { inserted: 0, dropped: 0 }, roots: { inserted: 0 },
    shelves: { inserted: 0, updated: 0, kept: 0, dropped: 0 },
    translation_overrides: { upserted: 0, dropped: 0 }, anki_word_exports: { upserted: 0, dropped: 0 },
    study_day: { merged: 0, dropped: 0 },
  };
  const uuid = () => (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('st-' + Date.now() + '-' + Math.random().toString(36).slice(2, 8));
  let _txOpen = false;
  try {
    await x('BEGIN;'); _txOpen = true;
    // Pass 1 — notes: dedup-key → id → insert-с-оригинальным-id. LWW: body проезжает ТОЛЬКО
    // если входящая строка СТРОГО новее (ISO-строки сравниваются лексически).
    const idMap = new Map();
    for (const nn of (Array.isArray(st.notes) ? st.notes : [])) {
      if (!nn || !nn.id) { out.notes.dropped++; continue; }
      const tk = String(nn.target_kind || 'sentence');
      const nt = String(nn.note_type || 'free');
      if (!_TARGET_KINDS.has(tk) || !_NOTE_TYPES.has(nt)) { out.notes.dropped++; continue; }
      // Зеркало экспорт-предиката: text-bound строкам в state не место (защита от кривого payload).
      if ((tk === 'sentence' || tk === 'word' || tk === 'text') && nn.text_id) { out.notes.dropped++; continue; }
      const bodyJson = (typeof nn.body_json === 'string') ? nn.body_json : JSON.stringify({});
      try { JSON.parse(bodyJson); } catch (_) { out.notes.dropped++; continue; }
      let local = null;
      if (nn.gen_dedup_key) {
        try { local = await findNoteByDedupKey(String(nn.gen_dedup_key)); } catch (_) {}
      }
      if (!local) {
        const ex = await q('SELECT id, updated_at FROM notes_v2 WHERE id = ?', [String(nn.id)]);
        local = ex && ex[0] ? ex[0] : null;
      }
      if (local) {
        idMap.set(String(nn.id), String(local.id));
        if (String(nn.updated_at || '') > String(local.updated_at || '')) {
          try {
            await r(
              `UPDATE notes_v2 SET title = ?, body_json = ?, note_type = ?, audio_anchor_ms = ?,
                 audio_asset_key = ?, source = ?, confidence = ?, model_version = ?, user_touched = ?, updated_at = ?
               WHERE id = ?`,
              [String(nn.title || ''), bodyJson, nt,
               Number.isFinite(nn.audio_anchor_ms) ? Math.max(0, Math.round(nn.audio_anchor_ms)) : null,
               nn.audio_asset_key != null ? String(nn.audio_asset_key) : null,
               (nn.source != null ? String(nn.source) : 'user'),
               (Number.isFinite(nn.confidence) ? nn.confidence : null),
               (nn.model_version != null ? String(nn.model_version) : null),
               (nn.user_touched != null ? (nn.user_touched ? 1 : 0) : 1),
               String(nn.updated_at), String(local.id)]
            );
            out.notes.updated++;
          } catch (_) { out.notes.dropped++; }
        } else out.notes.kept++;
      } else {
        try {
          await r(
            `INSERT INTO notes_v2
               (id, target_kind, target_id, text_id, note_type, title, body_json,
                audio_anchor_ms, audio_asset_key, srs_card_id,
                source, confidence, model_version, user_touched, gen_dedup_key, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [String(nn.id), tk, (nn.target_id != null ? String(nn.target_id) : null), null, nt,
             String(nn.title || ''), bodyJson,
             Number.isFinite(nn.audio_anchor_ms) ? Math.max(0, Math.round(nn.audio_anchor_ms)) : null,
             nn.audio_asset_key != null ? String(nn.audio_asset_key) : null,
             null,   // srs_card_id — device-local overlay FK, не переносится
             (nn.source != null ? String(nn.source) : 'user'),
             (Number.isFinite(nn.confidence) ? nn.confidence : null),
             (nn.model_version != null ? String(nn.model_version) : null),
             (nn.user_touched != null ? (nn.user_touched ? 1 : 0) : 1),
             (nn.gen_dedup_key != null ? String(nn.gen_dedup_key) : null),
             nn.created_at || new Date().toISOString(), nn.updated_at || new Date().toISOString()]
          );
          idMap.set(String(nn.id), String(nn.id));
          out.notes.inserted++;
        } catch (_) { out.notes.dropped++; }
      }
    }
    // Pass 2 — versions (OR IGNORE по (note_id, version)).
    for (const vv of (Array.isArray(st.versions) ? st.versions : [])) {
      const nid = vv && idMap.get(String(vv.note_id || ''));
      if (!nid) { out.versions.dropped++; continue; }
      const bodyJson = (typeof vv.body_json === 'string') ? vv.body_json : JSON.stringify({});
      try { JSON.parse(bodyJson); } catch (_) { out.versions.dropped++; continue; }
      try {
        await r(`INSERT OR IGNORE INTO note_versions (note_id, version, body_json, diff_summary, edited_at) VALUES (?,?,?,?,?)`,
          [nid, Math.max(1, Number(vv.version) || 1), bodyJson, vv.diff_summary ?? null, vv.edited_at || new Date().toISOString()]);
        out.versions.inserted++;
      } catch (_) { out.versions.dropped++; }
    }
    // Pass 3 — links (to_kind='note' через idMap → to_dedup_key; иначе verbatim).
    for (const ll of (Array.isArray(st.links) ? st.links : [])) {
      const fromId = ll && idMap.get(String(ll.from_note_id || ''));
      if (!fromId) { out.links.dropped++; continue; }
      const toKind = String(ll.to_kind || '');
      let toId = null;
      if (toKind === 'note') {
        toId = idMap.get(String(ll.to_id || '')) || null;
        if (!toId && ll.to_dedup_key) {
          try { const exn = await findNoteByDedupKey(String(ll.to_dedup_key)); toId = exn && exn.id ? String(exn.id) : null; } catch (_) {}
        }
      } else {
        toId = ll.to_id != null ? String(ll.to_id) : null;
      }
      if (!toId) { out.links.dropped++; continue; }
      try {
        await r(`INSERT OR IGNORE INTO note_links (from_note_id, to_kind, to_id, link_alias, created_at) VALUES (?,?,?,?,?)`,
          [fromId, toKind, toId, ll.link_alias ?? null, ll.created_at || new Date().toISOString()]);
        out.links.inserted++;
      } catch (_) { out.links.dropped++; }
    }
    // Pass 4 — roots (OR IGNORE; у roots нет таймстампов — паритет с сегодняшним merge).
    for (const rt of (Array.isArray(st.roots) ? st.roots : [])) {
      if (!rt || !rt.root_3letter) continue;
      const myNote = rt.my_note_id ? (idMap.get(String(rt.my_note_id)) || null) : null;
      try {
        await r(`INSERT OR IGNORE INTO roots (root_3letter, gloss, my_note_id) VALUES (?,?,?)`,
          [String(rt.root_3letter), rt.gloss ?? null, myNote]);
        out.roots.inserted++;
      } catch (_) {}
    }
    // Pass 5 — occurrences (anchor-shaped; NULL-safe дедуп — F1-9).
    const tidByKey = new Map();
    const sidByAnchor = new Map();
    for (const oo of (Array.isArray(st.occurrences) ? st.occurrences : [])) {
      const nid = oo && idMap.get(String(oo.note_id || ''));
      const tk2 = oo && oo.text_key ? String(oo.text_key) : null;
      if (!nid || !tk2 || oo.order_index == null) { out.occurrences.dropped++; continue; }
      let tid = tidByKey.get(tk2);
      if (tid === undefined) {
        const rows = await q('SELECT id FROM texts WHERE text_key = ?', [tk2]);
        tid = rows && rows[0] ? String(rows[0].id) : null;
        tidByKey.set(tk2, tid);
      }
      if (!tid) { out.occurrences.dropped++; continue; }          // текст не синкан/не материализован
      const ak = tid + ':' + Number(oo.order_index);
      let sid = sidByAnchor.get(ak);
      if (sid === undefined) {
        const rows = await q('SELECT id FROM sentences WHERE text_id = ? AND order_index = ?', [tid, Number(oo.order_index)]);
        sid = rows && rows[0] ? String(rows[0].id) : null;
        sidByAnchor.set(ak, sid);
      }
      if (!sid) { out.occurrences.dropped++; continue; }
      const wo = Number.isFinite(oo.word_offset) ? oo.word_offset : null;
      try {
        const dup = await q('SELECT 1 x FROM note_occurrences WHERE note_id = ? AND sentence_id = ? AND word_offset IS ? LIMIT 1', [nid, sid, wo]);
        if (dup && dup.length) { out.occurrences.inserted++; continue; }
        await r(`INSERT OR IGNORE INTO note_occurrences (note_id, text_id, sentence_id, word_offset, surface) VALUES (?,?,?,?,?)`,
          [nid, tid, sid, wo, oo.surface != null ? String(oo.surface) : null]);
        out.occurrences.inserted++;
      } catch (_) { out.occurrences.dropped++; }
    }
    // Pass 6 — shelves: per-slug newer-wins по updated_at (валидация — как у бандл-импорта).
    for (const sh of (Array.isArray(st.shelves) ? st.shelves : [])) {
      const v2 = _validateShelfForImport(sh);
      if (!v2.ok) { out.shelves.dropped++; continue; }
      const slug = String(sh.slug).trim();
      try {
        const ex = await q('SELECT id, updated_at FROM shelves WHERE slug = ?', [slug]);
        const itemsJson = JSON.stringify(Array.isArray(sh.items) ? sh.items : []);
        if (!ex || !ex.length) {
          await r(
            `INSERT INTO shelves (id, slug, title, track, era, genre, editorial_intro, items_json, order_index, schema_version, origin, canon_version, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
            [uuid(), slug, String(sh.title), String(sh.track), sh.era ?? null, sh.genre ?? null,
             sh.editorial_intro ?? null, itemsJson, (sh.order != null ? Number(sh.order) : null),
             Number(sh.schema) || 1, sh.origin ?? null, (sh.canon_version != null ? Number(sh.canon_version) : null),
             sh.created_at || new Date().toISOString(), sh.updated_at || new Date().toISOString()]);
          out.shelves.inserted++;
        } else if (String(sh.updated_at || '') > String(ex[0].updated_at || '')) {
          await r(
            `UPDATE shelves SET title = ?, track = ?, era = ?, genre = ?, editorial_intro = ?, items_json = ?,
                    order_index = ?, schema_version = ?, origin = ?, canon_version = ?, updated_at = ?
              WHERE id = ?`,
            [String(sh.title), String(sh.track), sh.era ?? null, sh.genre ?? null, sh.editorial_intro ?? null,
             itemsJson, (sh.order != null ? Number(sh.order) : null), Number(sh.schema) || 1,
             sh.origin ?? null, (sh.canon_version != null ? Number(sh.canon_version) : null),
             String(sh.updated_at), String(ex[0].id)]);
          out.shelves.updated++;
        } else out.shelves.kept++;
      } catch (_) { out.shelves.dropped++; }
    }
    // Pass 7 — translation_overrides: newer-wins по natural key.
    for (const tv of (Array.isArray(st.translation_overrides) ? st.translation_overrides : [])) {
      if (!tv || !tv.he_hash || !tv.target_lang) { out.translation_overrides.dropped++; continue; }
      try {
        await r(
          `INSERT INTO translation_overrides (id, he_hash, he, he_niqqud, translit, ru, target_lang, provider_scope, note, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT(he_hash, target_lang, provider_scope) DO UPDATE SET
             he = excluded.he, he_niqqud = excluded.he_niqqud, translit = excluded.translit,
             ru = excluded.ru, note = excluded.note, updated_at = excluded.updated_at
           WHERE excluded.updated_at > translation_overrides.updated_at`,
          [uuid(), String(tv.he_hash), String(tv.he || ''), tv.he_niqqud ?? null, tv.translit ?? null,
           tv.ru ?? null, String(tv.target_lang), String(tv.provider_scope || '*'), tv.note ?? null,
           tv.created_at || new Date().toISOString(), tv.updated_at || new Date().toISOString()]);
        out.translation_overrides.upserted++;
      } catch (_) { out.translation_overrides.dropped++; }
    }
    // Pass 8 — anki_word_exports: newer-wins (НЕ безусловный REPLACE — F1-2).
    for (const aw of (Array.isArray(st.anki_word_exports) ? st.anki_word_exports : [])) {
      const nid = aw && (idMap.get(String(aw.note_id || '')) || (aw.note_id != null ? String(aw.note_id) : null));
      if (!nid) { out.anki_word_exports.dropped++; continue; }
      try {
        await r(
          `INSERT INTO anki_word_exports (note_id, deck_name, model_name, body_hash, exported_at, updated_at)
           VALUES (?,?,?,?,?,?)
           ON CONFLICT(note_id) DO UPDATE SET
             deck_name = excluded.deck_name, model_name = excluded.model_name, body_hash = excluded.body_hash,
             exported_at = excluded.exported_at, updated_at = excluded.updated_at
           WHERE excluded.updated_at > anki_word_exports.updated_at`,
          [nid, aw.deck_name ?? null, aw.model_name ?? null, aw.body_hash ?? null,
           aw.exported_at || new Date().toISOString(), aw.updated_at || new Date().toISOString()]);
        out.anki_word_exports.upserted++;
      } catch (_) { out.anki_word_exports.dropped++; }
    }
    // Pass 9 — study_day: per-day MAX (ledger-семантика — union может только прибавить).
    for (const d of (Array.isArray(st.study_day) ? st.study_day : [])) {
      const day = d && d.day != null ? String(d.day).trim() : '';
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) { out.study_day.dropped++; continue; }
      try {
        await r(
          `INSERT INTO study_day (day, recalls, available, updated_at) VALUES (?,?,?,?)
           ON CONFLICT(day) DO UPDATE SET
             recalls = MAX(study_day.recalls, excluded.recalls),
             available = MAX(study_day.available, excluded.available),
             updated_at = MAX(study_day.updated_at, excluded.updated_at)`,
          [day, Math.max(0, Number(d.recalls) || 0), Math.max(0, Number(d.available) || 0),
           d.updated_at || new Date().toISOString()]);
        out.study_day.merged++;
      } catch (_) { out.study_day.dropped++; }
    }
    await x('COMMIT;'); _txOpen = false;
  } catch (eOuter) {
    if (_txOpen) { try { await x('ROLLBACK;'); } catch (_) {} }
    return { ok: false, error: (eOuter && eOuter.message) ? eOuter.message : String(eOuter) };
  }
  return out;
}

// B2: Roll back a list of text IDs imported in a previous migration. Used
// by the Phase 6 first-open prompt's "Undo last migration" UI when the
// user wants to revert to last-known-good state.
export async function rollbackImportedTexts(textIds) {
  const ids = Array.isArray(textIds) ? textIds.filter(Boolean) : [];
  let deleted = 0;
  for (const id of ids) {
    try { await deleteText(id); deleted++; } catch (_) {}
  }
  return { requested: ids.length, deleted };
}

// Reconcile audio links for texts that already exist in OPFS. Useful when
// a user re-imports a bundle that was first imported under an older code
// path (which left the texts intact but failed to populate sentence_audio).
//
// Input: same `bundleObj` shape as importBundle (unified or legacy).
// Strategy:
//   For each text in the bundle:
//     • Find OPFS text by text_key (skip if not found — it'll be a fresh import target).
//     • Match incoming rows to OPFS sentences by ORDER_INDEX (stable ordering
//       in both bundles); fall back to (he_plain, ru) if order_index missing.
//     • For each matched sentence: if the bundle row carries audio_asset_key,
//       upsertAudioAsset + linkSentenceAudio (idempotent — won't duplicate).
//
// Returns: { textsScanned, textsMatched, textsNotFound, linksCreated, linksAlready }.
export async function reconcileAudioLinks(bundleObj) {
  const lib = (bundleObj && bundleObj.library && typeof bundleObj.library === 'object') ? bundleObj.library : bundleObj;
  const texts = (lib && Array.isArray(lib.texts)) ? lib.texts : (Array.isArray(bundleObj) ? bundleObj : []);
  const audioAssetsByKey = new Map();
  const aaList = (lib && Array.isArray(lib.audio_assets)) ? lib.audio_assets : [];
  for (const aa of aaList) {
    if (aa && aa.asset_key) audioAssetsByKey.set(String(aa.asset_key), aa);
  }

  const summary = { textsScanned: 0, textsMatched: 0, textsNotFound: 0, linksCreated: 0, linksAlready: 0, errors: [] };

  // BRR-P0-007 — wrap the whole backfill in ONE transaction. Without it every
  // upsertAudioAsset + linkSentenceAudio auto-commits, so an upgrading user's
  // 6.6K canon links take ~70s; batched it matches importBundle's inline path
  // (~15s). Guarded BEGIN: if a tx is already open (nested call), fall back to
  // auto-commit rather than erroring.
  let _txOpen = false;
  try { await x('BEGIN;'); _txOpen = true; } catch (_) { _txOpen = false; }
  try {
  for (const item of texts) {
    summary.textsScanned++;
    let textKey, rowsIn;
    if (item && item.text && typeof item.text === 'object') {
      textKey = item.text.text_key;
      rowsIn = Array.isArray(item.sentences) ? item.sentences : [];
    } else if (item && (item.text_id || Array.isArray(item.rows))) {
      textKey = item.text_key;
      rowsIn = (Array.isArray(item.rows) ? item.rows : []).map((r) => ({
        order_index: r.order_index ?? null,
        he_plain: r.hebrew_plain || r.he_plain || '',
        ru: r.russian || r.ru || '',
        audio_asset_key: r.audio_asset_key || r.audioAssetKey || null,
      }));
    } else {
      textKey = item.text_key;
      rowsIn = Array.isArray(item.sentences) ? item.sentences : (Array.isArray(item.rows) ? item.rows : []);
    }
    if (!textKey) continue;

    const tRows = await q('SELECT id FROM texts WHERE text_key = ?', [textKey]);
    if (!tRows.length) { summary.textsNotFound++; continue; }
    summary.textsMatched++;
    const opfsTextId = tRows[0].id;

    const opfsSents = await q(
      'SELECT id, order_index, he_plain, ru FROM sentences WHERE text_id = ? ORDER BY order_index', [opfsTextId]);

    // Build matchers: by (text_id, order_index) primarily; (text_id, he_plain) fallback.
    const byOrder = new Map();
    const byHePlain = new Map();
    for (const s of opfsSents) {
      byOrder.set(Number(s.order_index), s.id);
      if (s.he_plain) byHePlain.set(s.he_plain, s.id);
    }

    for (const ri of rowsIn) {
      const ak = ri.audio_asset_key ? String(ri.audio_asset_key).trim() : '';
      if (!ak) continue;
      let opfsSentenceId = null;
      if (ri.order_index != null) opfsSentenceId = byOrder.get(Number(ri.order_index));
      if (!opfsSentenceId && ri.he_plain) opfsSentenceId = byHePlain.get(String(ri.he_plain));
      if (!opfsSentenceId) continue;

      try {
        const aaMeta = audioAssetsByKey.get(ak) || null;
        let ttsProfileJson = null;
        if (aaMeta && aaMeta.provenance && aaMeta.provenance.ttsProfile) {
          ttsProfileJson = JSON.stringify(aaMeta.provenance.ttsProfile);
        } else if (aaMeta && (aaMeta.voice_name || aaMeta.language)) {
          ttsProfileJson = JSON.stringify({ language: aaMeta.language || 'he-IL', voiceName: aaMeta.voice_name || '' });
        }
        const asset = await upsertAudioAsset({
          id: crypto.randomUUID(),
          asset_key: ak,
          asset_type: 'row',
          relative_path: (aaMeta && aaMeta.relative_export_path) || ('audio-cache/' + ak + '.mp3'),
          mime: (aaMeta && aaMeta.mime_type) || 'audio/mpeg',
          duration_ms: (aaMeta && aaMeta.duration_ms) || null,
          size_bytes: (aaMeta && aaMeta.size_bytes) || null,
          tts_profile_json: ttsProfileJson,
        });
        if (asset && asset.id) {
          // Check if link already exists.
          const existingLink = await q(
            'SELECT 1 AS x FROM sentence_audio WHERE sentence_id = ? AND audio_id = ?',
            [opfsSentenceId, asset.id]);
          // The incoming edition is authoritative for the default link. Call
          // linkSentenceAudio even when this device has seen the asset before:
          // a rollback from r3 to r2 must promote the existing r2 link again.
          await linkSentenceAudio(opfsSentenceId, asset.id, 1);
          if (existingLink.length) summary.linksAlready++;
          else summary.linksCreated++;
        }
      } catch (e) {
        summary.errors.push({ asset_key: ak, error: e && e.message ? e.message : String(e) });
      }
    }
  }
    if (_txOpen) { await x('COMMIT;'); _txOpen = false; }
  } catch (e) {
    if (_txOpen) { try { await x('ROLLBACK;'); } catch (_) {} _txOpen = false; }
    summary.errors.push({ stage: 'reconcile-audio', error: (e && e.message) ? e.message : String(e) });
  }
  return summary;
}

// ── diagnostics ────────────────────────────────────────────────────────────

// Detailed audio-link diagnostic. Returns the same shape we'd want in a
// support ticket: per-text counts of rows with audio link + sample of the
// JOIN'ed getSentences output for the first matching text. Use from browser
// DevTools: `await __localDB.audioLinkDiag('Position 6')`.
export async function audioLinkDiag(titleSubstring = '') {
  const titleLike = titleSubstring ? `%${titleSubstring}%` : '%';
  const texts = await q(
    `SELECT id, title FROM texts WHERE title LIKE ? ORDER BY title LIMIT 5`,
    [titleLike]
  );
  const out = {
    matched_texts: texts.length,
    titles: texts.map((t) => t.title),
    counts: { texts_total: 0, sentences_total: 0, sentence_audio_total: 0, audio_assets_total: 0 },
    per_text: [],
    sample_rows_after_join: [],
  };
  // Global counts for context.
  const all = await q(`SELECT
    (SELECT COUNT(*) FROM texts) AS texts_total,
    (SELECT COUNT(*) FROM sentences) AS sentences_total,
    (SELECT COUNT(*) FROM sentence_audio) AS sentence_audio_total,
    (SELECT COUNT(*) FROM audio_assets) AS audio_assets_total`);
  Object.assign(out.counts, all[0] || {});

  for (const t of texts) {
    const sCount = await q('SELECT COUNT(*) AS n FROM sentences WHERE text_id = ?', [t.id]);
    const linkedCount = await q(
      `SELECT COUNT(*) AS n FROM sentences s
       JOIN sentence_audio sa ON sa.sentence_id = s.id AND sa.is_default = 1
       JOIN audio_assets aa ON aa.id = sa.audio_id
       WHERE s.text_id = ?`,
      [t.id]
    );
    out.per_text.push({
      id: t.id,
      title: t.title,
      sentences: Number(sCount[0]?.n || 0),
      sentences_with_audio_link: Number(linkedCount[0]?.n || 0),
    });
  }

  // Sample what getSentences would return for the first matched text.
  if (texts.length) {
    out.sample_rows_after_join = await getSentences(texts[0].id);
    out.sample_rows_after_join = out.sample_rows_after_join.slice(0, 3).map((r) => ({
      id: r.id,
      he_plain: r.he_plain,
      ru: r.ru,
      audio_asset_key: r.audio_asset_key || null,
      audio_tts_profile_json_present: !!r.audio_tts_profile_json,
    }));
  }
  return out;
}

export async function dbDiag() {
  // sentence_notes is now a VIEW over notes_v2 (Phase 9.1.A migration 025)
  // — counting via the VIEW gives the legacy "sentence-bound free notes"
  // total. notes_v2 is the underlying table for all polymorphic notes
  // including audio-anchored, templated, and link targets.
  const tables = ['texts', 'sentences', 'sentence_notes', 'notes_v2',
                  'note_versions', 'note_links', 'roots',
                  'audio_assets', 'srs_cards', 'text_progress',
                  'events', 'schema_migrations'];
  const counts = {};
  for (const t of tables) {
    try {
      const rows = await q(`SELECT COUNT(*) AS n FROM ${t}`);
      counts[t]  = rows[0]?.n ?? 0;
    } catch (e) {
      // Table may not exist on older snapshots that haven't run all
      // migrations yet (defense-in-depth for diagnostic mode).
      counts[t] = `error: ${e && e.message ? e.message : e}`;
    }
  }
  return counts;
}
