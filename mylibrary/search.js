'use strict';
// The queue in front of the search: one question at a time, a newer question of the same person replaces the older
// one, a stuck search is replaced, an idle one gives its memory back. It is a process, not a thread: stopping a thread
// inside a read of SQLite takes the whole server down with it.
const path = require('node:path');
const { fork } = require('node:child_process');
const fail = code => Object.assign(new Error(code), { code });
const EMPTY = { hits: [], total: 0, exact: true };

function createSearch({ store, budgetMs = 450, sliceMs = 25, wholeMs = 90000, turnMs = 5000, hangMs = 5000, idleMs = 12 * 60 * 60 * 1000, testing = false, script = path.join(__dirname, 'searchWorker.mjs') }) {
  let thread = null, running = null, seq = 0, idle;
  const queue = [], pause = ms => new Promise(ok => setTimeout(ok, ms));

  function start() {
    if (thread) return thread;
    // It needs no setting of the server, so it is given none of its keys.
    const env = Object.fromEntries(['PATH', 'SystemRoot', 'TEMP', 'TMP', 'NODE_ENV'].filter(k => process.env[k]).map(k => [k, process.env[k]]));
    const worker = fork(script, testing ? ['testing'] : [], { execArgv: ['--max-old-space-size=384'], env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true });
    hold(worker, false);
    thread = { worker, ready: false, known: new Set() };
    const mine = thread, lost = () => {
      if (thread !== mine) return;
      thread = null;
      // A thread that never came up will not come up for the next question either: everybody is answered now.
      if (!mine.ready) for (const job of queue.splice(0)) job.no(fail('SEARCH_BUSY'));
      settle(fail('SEARCH_BUSY'));
    };
    worker.on('message', m => {
      if (thread !== mine) return;
      if (m.ready) { mine.ready = true; pump(); return; }
      if (running?.id === m.id) settle(m.error ? fail('SEARCH_FAILED') : null, m.result);
    });
    worker.on('error', lost); worker.on('exit', lost);
    return thread;
  }
  // It keeps the program alive only while somebody waits for an answer.
  const hold = (worker, on) => { if (!worker) return; worker[on ? 'ref' : 'unref'](); worker.channel?.[on ? 'ref' : 'unref'](); };
  const tell = (worker, message) => { if (worker?.connected) worker.send(message, () => {}); };   // a lost one is noticed by its exit
  function settle(error, value) {
    const job = running;
    running = null;
    if (job) {
      clearTimeout(job.timer);
      if (error) job.no(error); else if (value) job.ok(value); else job.no(fail('SEARCH_SUPERSEDED'));
    }
    pump();
  }
  function pump() {
    if (running) return;
    if (!queue.length) { hold(thread?.worker, false); return; }
    const t = start();
    hold(t.worker, true);
    if (!t.ready) return;
    running = queue.shift();
    running.timer = setTimeout(() => { const w = t.worker; thread = null; w.kill('SIGKILL'); settle(fail('SEARCH_BUSY')); }, budgetMs + hangMs);
    tell(t.worker, { ...running.message, id: running.id });
  }
  function rest() {
    clearTimeout(idle);
    idle = setTimeout(() => { if (!running && !queue.length) api.close(); }, idleMs);
    idle.unref();
  }
  function push(userId, message) {
    rest();
    return new Promise((ok, no) => { queue.push({ id: ++seq, userId, message, ok, no }); pump(); });
  }

  const api = {
    async query(userId, { q, lang = 'ru', offset = 0, limit = 25, more = false } = {}) {
      if (typeof q !== 'string' || q.length > 180) throw fail('QUERY_INVALID');
      if (!q.trim()) return { ...EMPTY };
      const from = Number.isInteger(offset) && offset >= 0 ? offset : 0;
      if (!await store.has(userId)) return { ...EMPTY };
      await store.open(userId);   // the journal of the last writes stays readable for the thread
      if (more === true) {
        // In parts, each behind the questions that came meanwhile, with a rest between them for the rest of the server.
        const until = Date.now() + turnMs;
        for (;;) {
          const r = await push(userId, { type: 'more', file: store.fileOf(userId), q: q.trim(), lang, sliceMs, wholeMs, budgetMs });
          if (r.done || Date.now() > until) return r;
          await pause(sliceMs / 2);
        }
      }
      for (let i = queue.length - 1; i >= 0; i--) if (queue[i].userId === userId && queue[i].message.type === 'search') queue.splice(i, 1)[0].no(fail('SEARCH_SUPERSEDED'));
      if (running?.userId === userId && running.message.type === 'search') tell(thread?.worker, { type: 'cancel', id: running.id });
      return push(userId, { type: 'search', file: store.fileOf(userId), q: q.trim(), lang, offset: from, limit: Math.min(50, Math.max(1, limit | 0 || 25)), budgetMs });
    },
    // The dictionary takes the live server five seconds to load, the names of a big library one more: both are ready
    // before the first question, and the search does not go to sleep between two visits of a day.
    async warm(userId) {
      const { known } = start(); rest();
      if (!userId || known.has(userId) || !await store.has(userId)) return false;
      known.add(userId);
      return push(userId, { type: 'warm', file: store.fileOf(userId) }).then(() => true, () => false);
    },
    awake: () => !!thread,
    // Lets go of a file that is about to be removed.
    async drop(userId) { if (thread) await push(userId, { type: 'drop', file: store.fileOf(userId) }).catch(() => {}); },
    worker: () => start().worker,
    async close() { clearTimeout(idle); const t = thread; thread = null; for (const job of queue.splice(0)) job.no(fail('SEARCH_BUSY')); settle(fail('SEARCH_BUSY')); if (t?.worker.pid && t.worker.exitCode === null && t.worker.signalCode === null) await new Promise(ok => { hold(t.worker, true); t.worker.once('exit', ok); t.worker.kill('SIGKILL'); }); }
  };
  return api;
}

module.exports = { createSearch };
