// Opt-in, bounded, content-free local breadcrumbs. No SQLite/OPFS access.
export const JOURNAL_KEY = 'localdb-diagnostic-journal-v1';
export const ENABLE_KEY = 'localdb-diagnostic-until-v1';
const phases = /^[a-z][a-z0-9-]{0,63}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Page lifecycle is kept apart from phase/RPC events: a burst of SQL phases
// must not evict the pagehide/pageshow facts that explain a lock holder.
const LIFECYCLE = new Set(['page-db-start', 'worker-created', 'worker-error', 'worker-terminated', 'pagehide', 'pageshow', 'hidden', 'visible']);
export function safeSnapshot(value = {}) {
  if (!value || typeof value !== 'object') return {};
  const out = {};
  for (const key of ['phase', 'operation', 'coordination', 'event']) {
    if (typeof value[key] === 'string' && phases.test(value[key])) out[key] = value[key];
  }
  for (const key of ['runtime', 'elapsedMs', 'requestId', 'pendingCount', 'oldestPendingMs', 'at']) {
    if (Number.isFinite(value[key]) && value[key] >= 0) out[key] = value[key];
  }
  for (const key of ['holdsLease', 'transactionIdle', 'persisted']) if (typeof value[key] === 'boolean') out[key] = value[key];
  if (['AccessHandlePool', 'tts-opfs-idb'].includes(value.vfs)) out.vfs = value.vfs;
  if (/^[0-9a-f-]{36}$/.test(value.workerId || '')) out.workerId = value.workerId;
  if (/^DB_[A-Z0-9_]{1,64}$/.test(value.code || '')) out.code = value.code;
  if (out.code === 'DB_STORAGE_CLOSE_FAILED') {
    if (Number.isInteger(value.sqliteCloseResult) && value.sqliteCloseResult > 0 && value.sqliteCloseResult <= 65535) out.sqliteCloseResult = value.sqliteCloseResult;
    if (['InvalidStateError', 'NoModificationAllowedError', 'QuotaExceededError', 'UnknownError', 'AbortError'].includes(value.browserCloseError)) out.browserCloseError = value.browserCloseError;
  }
  return out;
}
export function readJournal(storage) {
  try {
    const rows = JSON.parse(storage.getItem(JOURNAL_KEY) || '[]');
    if (!Array.isArray(rows)) return [];
    return rows.slice(-8).map(row => ({
      workerId: safeSnapshot(row).workerId,
      documentId: uuid.test(row.documentId || '') ? row.documentId : undefined,
      generation: Number.isInteger(row.generation) && row.generation >= 1 && row.generation <= 99 ? row.generation : undefined,
      version: /^\d+\.\d+\.\d+$/.test(row.version || '') ? row.version : 'unknown',
      surface: ['studio', 'room', 'other'].includes(row.surface) ? row.surface : 'other',
      ...(row.firstFailure ? { firstFailure: safeSnapshot(row.firstFailure) } : {}),
      lifecycle: Array.isArray(row.lifecycle) ? row.lifecycle.slice(-12).map(safeSnapshot) : [],
      events: Array.isArray(row.events) ? row.events.slice(-24).map(safeSnapshot) : [],
    }));
  } catch (_) { return []; }
}
export function createDiagnosticJournal({ storage, workerId, documentId, generation, version, surface, now = Date.now }) {
  let until = 0;
  try { until = Math.min(Number(storage.getItem(ENABLE_KEY)) || 0, now() + 15 * 60 * 1000); } catch (_) {}
  const entry = { workerId, documentId, generation, version, surface, lifecycle: [], events: [] };
  const enabled = () => {
    try { return now() < until && now() < Number(storage.getItem(ENABLE_KEY)); } catch (_) { return false; }
  };
  return {
    enabled,
    record(value) {
      if (!enabled()) return;
      const row = { ...safeSnapshot(value), at: now() };
      // A late burst of rejected queued statements must not erase the first
      // typed storage failure that made them fail. This stays content-free.
      if (!entry.firstFailure && row.code && (row.event === 'rpc-error' || row.event === 'worker-error'))
        entry.firstFailure = row;
      if (LIFECYCLE.has(row.event)) entry.lifecycle = [...entry.lifecycle, row].slice(-12);
      else entry.events = [...entry.events, row].slice(-24);
      try {
        const rows = readJournal(storage).filter(item => item.workerId !== workerId).slice(-7);
        storage.setItem(JOURNAL_KEY, JSON.stringify([...rows, entry]));
      } catch (_) { /* Diagnostic quota/access failure must never affect DB work. */ }
    },
  };
}
