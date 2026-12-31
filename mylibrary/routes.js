'use strict';
// «Моя библиотека» in the account: everything under /api/me/library belongs to the person of the session.
// Titles, texts and queries never reach a log or an error message: only codes do.
const express = require('express');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { createHash } = require('node:crypto');
const { createUploads } = require('./uploads');
const { createDevices } = require('./devices');
const { createSearch } = require('./search');
const { createReading } = require('./reading');
const { createPortions } = require('./portions');
const { createOrdersRepo } = require('../assistant/ordersRepo');
const { REQUIRED_CONSENT_VERSION } = require('../db/learnerArtifactsRepo');

const gunzip = promisify(zlib.gunzip);
const GB = 1024 ** 3, MB = 1024 ** 2;
const PACKED_MAX = 12 * MB, OPEN_MAX = 40 * MB;
const LIMITS = { owner: 2 * GB, others: 100 * MB, minFree: 3 * GB };
const HTTP = { LIBRARY_FULL: 507, CLOUD_CONSENT_REQUIRED: 409, BOOK_NOT_LISTED: 409, BOOK_DAMAGED: 422, BOOK_INVALID: 400, BOOK_TOO_LARGE: 413,
  SCAN_EMPTY: 409, SCAN_STALE: 409, SCAN_NOT_FOUND: 404, SCAN_INVALID: 400, BOOK_FROM_FOLDER: 409, LIST_INVALID: 400, CONFIRM_REQUIRED: 400, BOOK_NOT_FOUND: 404,
  CONNECT_INVALID: 400, CONNECT_TAKEN: 409, CONNECT_EXPIRED: 410, DEVICE_DISCONNECTED: 401, DEVICE_NOT_FOUND: 404,
  NO_HEBREW: 422, BOOK_END: 409, QUEUE_FULL: 409, NO_CONNECTION: 409, ORDER_TAKEN: 409, ORDER_STATE: 409, LESSON_NOT_FOUND: 404,
  SHELF_NOT_FOUND: 404, PLACE_INVALID: 400, QUERY_INVALID: 400, SEARCH_BUSY: 503, SEARCH_FAILED: 503, SEARCH_SUPERSEDED: 409 };
const fail = code => Object.assign(new Error(code), { code });

function install(app, { store, db, artifacts, requireUser, requireCsrf, limiter = (req, res, next) => next(), connectLimiter = limiter, now = () => new Date().toISOString(), nextLook, connected }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this); }));
  const bytesFor = async userId => (await all('SELECT role FROM users WHERE id=?', [userId]))[0]?.role === 'owner' ? LIMITS.owner : LIMITS.others;
  const uploads = createUploads({ store, now, limits: { bytesFor, minFree: LIMITS.minFree } });

  const devices = createDevices({ db, now });
  const search = createSearch({ store });
  // Orders of dot live beside the orders of the person's own assistant and never mix with them.
  const repos = { dot: createOrdersRepo({ db, executor: 'dot', now }), assistant: createOrdersRepo({ db, now }) };
  const portions = createPortions({ db, store, artifacts, repos, now, nextLook, connected });
  const reading = createReading({ db, store, now, portions });

  // One place for access, headers and errors. `who` answers the request itself when it refuses.
  const route = (method, path, who, work, parsers = []) => app[method]('/api/me/library' + path, limiter, async (req, res, next) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    try { const auth = await who(req, res); if (!auth) return; req.library = auth; next(); } catch (e) { answer(res, e); }
  }, ...parsers, async (req, res) => {
    try { const body = await work(req.library.user.id, req, res); if (!res.headersSent) res.json({ ok: true, ...body }); } catch (e) { answer(res, e); }
  });
  function answer(res, e) {
    const known = HTTP[e?.code];
    if (!known) console.error('[library]', String(e?.code || e?.name || 'ERROR').replace(/[^\w.-]/g, '').slice(0, 40));
    if (!res.headersSent) res.status(known || 500).json({ ok: false, error: known ? e.code : 'LIBRARY_ERROR' });
  }
  const session = async (req, res) => requireUser(req, res, 'account');
  const change = async (req, res) => {
    const auth = await requireUser(req, res, 'account');
    return auth && requireCsrf(req, res, auth) ? auth : null;
  };
  const consented = who => async (req, res) => {
    const auth = await who(req, res);
    if (!auth) return null;
    if (!(await artifacts.hasConsentVersioned(auth.user.id))?.ok) throw fail('CLOUD_CONSENT_REQUIRED');
    return auth;
  };
  // Books come from the person's page or from their computer's program; the program's key opens only this door.
  const upload = consented(async (req, res) => {
    const device = await devices.resolve(req);
    return device ? { user: { id: device.userId }, program: true } : change(req, res);
  });

  // A few large books at once must not take the server's memory: they are unpacked and stored one or two at a time.
  let busy = 0;
  const waiting = [];
  const unpack = async (buffer, use) => {
    if (busy >= 2) await new Promise(ok => waiting.push(ok)); else busy++;
    try { return await use(await parsed(buffer)); }
    finally { const next = waiting.shift(); if (next) next(); else busy--; }
  };
  const parsed = async buffer => {
    try {
      const text = await gunzip(buffer, { maxOutputLength: OPEN_MAX });
      const value = JSON.parse(text);
      if (!value || typeof value !== 'object') throw fail('BOOK_INVALID');
      return value;
    } catch (e) { throw fail(e.code === 'ERR_BUFFER_TOO_LARGE' ? 'BOOK_TOO_LARGE' : 'BOOK_INVALID'); }
  };
  const packed = [express.raw({ type: 'application/octet-stream', limit: PACKED_MAX, inflate: false }),
    (err, req, res, next) => answer(res, fail(err.type === 'entity.too.large' ? 'BOOK_TOO_LARGE' : 'BOOK_INVALID'))];

  route('post', '/scans', upload, (user, req) => uploads.begin(user, req.body || {}, req.library));
  route('post', '/scans/:id/files', upload, (user, req) => uploads.list(user, req.params.id, req.body?.files, { ...req.library, total: req.body?.total }));
  route('put', '/scans/:id/books/:sha', upload, async (user, req) => {
    if (!Buffer.isBuffer(req.body)) throw fail('BOOK_INVALID');
    return unpack(req.body, book => uploads.book(user, req.params.id, req.params.sha, book, req.library));
  }, packed);
  route('post', '/scans/:id/finish', upload, (user, req) => uploads.finish(user, req.params.id, { emptied: req.body?.emptied === true }, req.library));

  // The home screen explains itself when the person keeps no texts in the account; everything else needs that consent.
  route('get', '/home', session, async (user, req, res) => {
    const dot = req.library.user.role === 'owner';
    if (!(await artifacts.hasConsentVersioned(user))?.ok) return { consent: false, consentVersion: REQUIRED_CONSENT_VERSION, dot, reading: null, lessons: [], shelves: [], total: 0, upload: null };
    const body = { ok: true, consent: true, dot, lessons: await portions.lessons(user), ...await reading.home(user) };
    search.warm(user).catch(() => {});   // the shelves have just been read, so the file is open
    // Browsers send "no-cache" beside their own If-None-Match, so the comparison is made here.
    const tag = '"' + createHash('sha256').update(JSON.stringify(body)).digest('base64url') + '"';
    res.set('ETag', tag);
    if (String(req.get('if-none-match') || '').replace(/^W\//, '') === tag) { res.status(304).end(); return null; }
    return body;
  });
  const reader = consented(session), writer = consented(change), number = v => v === undefined ? undefined : Number(v);
  route('get', '/shelves/:id', reader, (user, req) => reading.shelf(user, req.params.id, { sort: req.query.sort, offset: number(req.query.offset) }));
  route('get', '/books/:sha', reader, async (user, req) => ({
    ...await reading.book(user, req.params.sha, { n: number(req.query.n), anchor: req.query.anchor }), order: await portions.state(user, req.params.sha) }));
  route('get', '/books/:sha/pages', reader, (user, req) => reading.pages(user, req.params.sha, { from: number(req.query.from), count: number(req.query.count) }));
  route('put', '/books/:sha/place', writer, (user, req) => reading.setPlace(user, req.params.sha, req.body || {}));

  route('delete', '/books/:sha', writer, async (user, req) => { await uploads.remove(user, req.params.sha); await portions.forget(user, req.params.sha); });

  // «Сделать учебной»: one press, and the book goes on by itself while it is being read.
  route('get', '/books/:sha/order', reader, async (user, req) => ({ order: await portions.state(user, req.params.sha) }));
  route('post', '/books/:sha/order', writer, async (user, req) => ({ order: await portions.order(req.library.user, req.params.sha) }));
  route('post', '/books/:sha/order/cancel', writer, async (user, req) => ({ order: await portions.cancel(user, req.params.sha) }));
  route('post', '/books/:sha/order/retry', writer, async (user, req) => ({ order: await portions.retry(user, req.params.sha) }));
  route('post', '/lessons/:orderId/progress', writer, async (user, req) => { await portions.progress(user, req.params.orderId, req.body || {}); });

  // The question travels in the body: addresses end up in access logs.
  route('post', '/search', reader, (user, req) => search.query(user, req.body || {}));

  route('get', '/devices', session, async user => ({ devices: await devices.list(user) }));
  route('post', '/devices', change, (user, req) => devices.approve(user, req.body || {}));
  route('delete', '/devices/:id', change, (user, req) => devices.revoke(user, req.params.id));
  app.post('/api/library-connect', connectLimiter, async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    try { res.json({ ok: true, ...await devices.claim(req.body?.verifier) }); } catch (e) { answer(res, e); }
  });

  // The texts and what names them; the reading places stay for the day the books come back.
  async function forget(userId) {
    await devices.revokeAll(userId);
    await search.drop(userId);
    await store.remove(userId);
    await portions.forget(userId);
  }
  route('delete', '', change, async (user, req) => {
    if (req.body?.confirm !== 'DELETE') throw fail('CONFIRM_REQUIRED');
    await forget(user);
  });
  // A withdrawal whose file could not be removed at once is finished by the regular sweep.
  async function sweepRevoked() {
    const rows = await all(`SELECT user_id FROM consent_records c WHERE consent_key='cloud_texts' AND granted=0
      AND id=(SELECT id FROM consent_records WHERE user_id=c.user_id AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1)`);
    for (const { user_id } of rows) if (await store.has(user_id)) await forget(user_id);
  }

  return { store, uploads, search, portions, repos, forget, sweepRevoked, session, change, consented, route };
}

module.exports = { install, HTTP };
