'use strict';
// Live edition pointers (spec 2026-12-01-live-corpora §3): which immutable edition of a corpus/work is current.
const dbGet = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r || null)));
const dbAll = (db, sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r || [])));
const dbRun = (db, sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const HASH = /^[a-f0-9]{64}$/;
const ID = /^[a-z0-9][a-z0-9._:-]{0,119}$/i;

function rowOut(r) {
  return r ? { corpus_id: r.corpus_id, scope_id: r.scope_id, edition_ref: r.edition_ref, edition_sha256: r.edition_sha256,
    payload: JSON.parse(r.payload_json), batch_id: r.batch_id || null, updated_at: r.updated_at } : null;
}
function createLiveEditions({ db, now = () => new Date().toISOString() }) {
  const check = (corpus, scope) => { if (!ID.test(String(corpus)) || !ID.test(String(scope))) throw Object.assign(new Error('LIVE_EDITION_INPUT_INVALID'), { code: 'LIVE_EDITION_INPUT_INVALID', status: 400 }); };
  async function get(corpus, scope) {
    check(corpus, scope);
    return rowOut(await dbGet(db, 'SELECT * FROM live_edition_pointers WHERE corpus_id=? AND scope_id=?', [String(corpus), String(scope)]));
  }
  // Inside the caller's transaction when it journals the same change.
  async function set(corpus, scope, { edition_ref, edition_sha256, payload, batch_id = null }) {
    check(corpus, scope);
    if (!edition_ref || !HASH.test(String(edition_sha256)) || !payload || typeof payload !== 'object') throw Object.assign(new Error('LIVE_EDITION_INPUT_INVALID'), { code: 'LIVE_EDITION_INPUT_INVALID', status: 400 });
    await dbRun(db, `INSERT INTO live_edition_pointers(corpus_id,scope_id,edition_ref,edition_sha256,payload_json,batch_id,updated_at) VALUES(?,?,?,?,?,?,?)
      ON CONFLICT(corpus_id,scope_id) DO UPDATE SET edition_ref=excluded.edition_ref, edition_sha256=excluded.edition_sha256, payload_json=excluded.payload_json,
      batch_id=excluded.batch_id, updated_at=excluded.updated_at`, [String(corpus), String(scope), String(edition_ref), String(edition_sha256), JSON.stringify(payload), batch_id, now()]);
    return get(corpus, scope);
  }
  async function list(corpus) {
    check(corpus, 'x');
    return (await dbAll(db, 'SELECT * FROM live_edition_pointers WHERE corpus_id=? ORDER BY scope_id', [String(corpus)])).map(rowOut);
  }
  return { get, set, list };
}
// Public read: GET /api/live-editions/:corpus/:scope → the pointer without the internal batch id.
// genesis: { [corpus]: async scope → payload | null } — the edition named in code while no correction moved the pointer,
// so a reader (dot) always learns the current edition from one address.
function installLiveEditionRoutes(app, { liveEditions, limiter = (q, s, n) => n(), genesis = {} }) {
  app.get('/api/live-editions/:corpus/:scope', limiter, async (req, res) => {
    try {
      let p = await liveEditions().get(req.params.corpus, req.params.scope);
      res.set('Cache-Control', 'no-cache');
      const g = typeof genesis[req.params.corpus] === 'function' ? await genesis[req.params.corpus](req.params.scope) : null;
      // A pointer whose corrections descend from another edition than the one in code is stale (a newer release).
      if (p && g && p.payload && p.payload.basis && p.payload.basis !== g.revision) p = null;
      if (!p) {
        if (!g) return res.status(404).json({ ok: false, error: 'LIVE_EDITION_NONE' });
        return res.json({ ok: true, live: false, edition_ref: g.revision, edition_sha256: g.manifest_sha256, payload: { ...g, basis: g.revision }, updated_at: null });
      }
      const tag = '"' + p.edition_sha256 + '"';
      res.set('ETag', tag);
      if (req.get('if-none-match') === tag) return res.status(304).end();
      return res.json({ ok: true, live: true, edition_ref: p.edition_ref, edition_sha256: p.edition_sha256, payload: p.payload, updated_at: p.updated_at });
    } catch (e) {
      if (e && e.code === 'LIVE_EDITION_INPUT_INVALID') return res.status(404).json({ ok: false, error: 'LIVE_EDITION_NONE' });
      if (e && /no such table/.test(String(e.message))) return res.status(404).json({ ok: false, error: 'LIVE_EDITION_NONE' });
      console.error('[live-editions] read failed:', e && e.message);
      return res.status(500).json({ ok: false, error: 'LIVE_EDITION_UNAVAILABLE' });
    }
  });
}
module.exports = { createLiveEditions, installLiveEditionRoutes };
