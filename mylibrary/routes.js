'use strict';
// «Моя библиотека» in the account: everything under /api/me/library belongs to the person of the session.
// Titles, texts and queries never reach a log or an error message: only codes do.
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { promisify } = require('node:util');
const { pipeline } = require('node:stream/promises');
const { createHash } = require('node:crypto');
const { createUploads } = require('./uploads');
const { createDevices } = require('./devices');
const { createSearch } = require('./search');
const { createReading } = require('./reading');
const { createMarks, STAR } = require('./marks');
const { createOwnShelves } = require('./ownShelves');
const { createFinds } = require('./finds');
const { createPortions } = require('./portions');
const { createBookPlan } = require('./bookPlan');
const { createStudyBooks } = require('./studyBooks');
const { createOriginals, PART_BYTES } = require('./originals');
const { createPageImages } = require('./pageImages');
const { createPageCut } = require('./pageCut');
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
  SHELF_NOT_FOUND: 404, TAG_INVALID: 400, TAGS_FULL: 409, SHELF_INVALID: 400, SHELVES_FULL: 409, FIND_INVALID: 400, FINDS_FULL: 409, FIND_NOT_FOUND: 404, PLACE_INVALID: 400, MARKS_INVALID: 400, LESSON_CHANGED: 409, QUERY_INVALID: 400, SEARCH_BUSY: 503, SEARCH_FAILED: 503, SEARCH_SUPERSEDED: 409,
  ORIGINAL_OFFSET: 409, ORIGINAL_DAMAGED: 422, BOX_OFFLINE: 503, RANGE_INVALID: 416, PAGE_UNREADABLE: 422, PAGES_UNREADABLE: 422, PAGE_LEFT: 499 };
const TYPES = { pdf: 'application/pdf', epub: 'application/epub+zip', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };
const fail = code => Object.assign(new Error(code), { code });

function install(app, { store, db, artifacts, requireUser, requireCsrf, limiter = (req, res, next) => next(), connectLimiter = limiter, now = () => new Date().toISOString(), nextLook, connected, box = null, render, cutRun, pagesDir = path.join(os.tmpdir(), 'lp-library-pages') }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  const run = (sql, p = []) => new Promise((ok, no) => d().run(sql, p, function (e) { e ? no(e) : ok(this); }));
  const bytesFor = async userId => (await all('SELECT role FROM users WHERE id=?', [userId]))[0]?.role === 'owner' ? LIMITS.owner : LIMITS.others;
  const marks = createMarks({ db, now }), shelves = createOwnShelves({ db, now }), finds = createFinds({ db, store, now });
  const uploads = createUploads({ store, now, limits: { bytesFor, minFree: LIMITS.minFree }, 
    replaced: async (...about) => { await marks.replace(...about); await finds.replace(...about); } });

  const devices = createDevices({ db, now });
  const search = createSearch({ store });
  // Orders of dot live beside the orders of the person's own assistant and never mix with them.
  const repos = { dot: createOrdersRepo({ db, executor: 'dot', now }), assistant: createOrdersRepo({ db, now }) };
  const portions = createPortions({ db, store, artifacts, repos, now, nextLook, connected });
  // The owner's dot goes through whole books; everyone else's assistant goes portion by portion after the reader.
  const plan = createBookPlan({ db, store, artifacts, repo: repos.dot, now, nextLook });
  const study = createStudyBooks({ db, plan, now });
  const reading = createReading({ db, store, now, portions, study: plan.books, marks, shelves, finds });
  // The files themselves: only where there is a place for them.
  const originals = box && createOriginals({ db, store, box, now }), images = originals && createPageImages({ originals, dir: pagesDir, render });
  const cutPages = createPageCut({ run: cutRun });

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
    if (!res.headersSent) res.status(known || 500).json({ ok: false, error: known ? e.code : 'LIBRARY_ERROR', ...(known && e.detail) });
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
  const computer = consented(async (req, res) => {
    const device = await devices.resolve(req);
    if (!device) throw fail('DEVICE_DISCONNECTED');
    return { user: { id: device.userId }, deviceId: device.deviceId };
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

  // ---- the files themselves: they come from the computer and are read by the person ----
  const files = () => { if (!originals) throw fail('BOOK_NOT_FOUND'); return originals; };
  route('post', '/originals/wanted', computer, async (user, req) => {
    const answer = await files().wanted(user, req.body?.files), n = req.body?.unlisted;
    if (Number.isSafeInteger(n) && n >= 0) await run('UPDATE library_devices SET unlisted=? WHERE device_id=?', [n, req.library.deviceId]);
    return answer;
  });
  route('put', '/originals/:sha', computer, (user, req) => files().append(user, req.params.sha, { offset: Number(req.query.offset), total: Number(req.query.total) }, req.body),
    [express.raw({ type: 'application/octet-stream', limit: PART_BYTES }), packed[1]]);
  route('get', '/books/:sha/original', consented(session), async (user, req, res) => {
    const { sha } = req.params, file = await files().state(user, sha);
    if (!file) throw fail('BOOK_NOT_FOUND');
    const asked = /^bytes=(\d*)-(\d*)$/.exec(req.get('range') || ''), end = file.bytes - 1;
    const range = !asked || !(asked[1] || asked[2]) ? null : asked[1] ? { start: Number(asked[1]), end: asked[2] ? Math.min(Number(asked[2]), end) : end }
      : { start: Math.max(0, file.bytes - Number(asked[2])), end };
    if (range && (range.start > range.end || range.start > end)) { res.set('Content-Range', `bytes */${file.bytes}`); throw fail('RANGE_INVALID'); }
    const stream = await originals.open(user, sha, range || undefined), { title, titleRu } = await (await store.open(user)).book(sha);
    const name = encodeURIComponent(`${(titleRu || title).replace(/[\\/:*?"<>|\p{Cc}]/gu, ' ').trim().slice(0, 100).toWellFormed()}.${file.format}`).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
    res.status(range ? 206 : 200).set({ 'Content-Type': TYPES[file.format] || 'application/octet-stream', 'Content-Security-Policy': 'sandbox', 'Accept-Ranges': 'bytes',
      'Content-Length': String(range ? range.end - range.start + 1 : file.bytes), 'Content-Disposition': `attachment; filename="book.${file.format}"; filename*=UTF-8''${name}`,
      ...(range ? { 'Content-Range': `bytes ${range.start}-${range.end}/${file.bytes}` } : {}) });
    await pipeline(stream, res).catch(() => res.destroy());   // the reader has left or the box went silent halfway
  });
  route('get', '/books/:sha/image/:n', consented(session), async (user, req, res) => {
    const n = /^\d{1,5}$/.test(req.params.n) ? Number(req.params.n) : -1;
    if (!await files().state(user, req.params.sha)) throw fail('BOOK_NOT_FOUND');
    if (n < 0 || n >= (await (await store.open(user)).book(req.params.sha)).pages) throw fail('PLACE_INVALID');
    const left = new AbortController();
    res.once('close', () => left.abort());
    const file = await images.page(user, req.params.sha, n, { ahead: req.query.ahead === '1', signal: left.signal });
    const picture = await fs.promises.readFile(file).catch(() => { throw fail('BOX_OFFLINE'); });   // tidied away at this very moment
    res.set({ 'Content-Type': 'image/jpeg', 'Cache-Control': 'private, max-age=86400' }).end(picture);
  });
  // «3 120 из 6 503»: how many files have arrived, and when the computer was last heard.
  async function filesState(user) {
    const counts = originals && await originals.counts(user);
    if (!counts) return null;
    const [seen] = await all('SELECT last_seen_at,unlisted FROM library_devices WHERE user_id=? AND revoked_at IS NULL ORDER BY last_seen_at DESC LIMIT 1', [user]);
    return { ...counts, seenAt: seen?.last_seen_at || null, unlisted: seen?.unlisted ?? null };
  }

  // The home screen explains itself when the person keeps no texts in the account; everything else needs that consent.
  route('get', '/home', session, async (user, req, res) => {
    const dot = req.library.user.role === 'owner';
    if (!(await artifacts.hasConsentVersioned(user))?.ok) return { consent: false, consentVersion: REQUIRED_CONSENT_VERSION, dot, reading: null, lessons: [], own: [], finds: { total: 0, last: [] }, shelves: [], total: 0, upload: null, originals: null };
    const body = { ok: true, consent: true, dot, lessons: await portions.lessons(user), ...(dot ? { study: await plan.books(user) } : {}), ...await reading.home(user), originals: await filesState(user) };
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
    ...await reading.book(user, req.params.sha, { n: number(req.query.n), anchor: req.query.anchor }), order: await orderState(req),
    original: originals ? await originals.state(user, req.params.sha) : null }));
  route('get', '/books/:sha/pages', reader, (user, req) => reading.pages(user, req.params.sha, { from: number(req.query.from), count: number(req.query.count) }));
  const isOwner = req => req.library.user.role === 'owner';
  // The first lessons of the owner were ordered part by part and stay materials of their own.
  async function orderState(req) {
    const user = req.library.user.id, { sha } = req.params, own = await portions.state(user, sha);
    if (!isOwner(req)) return own;
    return { ...await plan.state(user, sha), ...(own.status === 'ready' ? { older: own.textKey } : {}) };
  }
  const forOwner = who => async (req, res) => { const auth = await who(req, res); if (auth && auth.user.role !== 'owner') throw fail('BOOK_NOT_FOUND'); return auth; };
  route('put', '/books/:sha/place', writer, (user, req) => reading.setPlace(user, req.params.sha, req.body || {}));

  route('delete', '/books/:sha', writer, async (user, req) => { await uploads.remove(user, req.params.sha); await portions.forget(user, req.params.sha); await plan.forget(user, req.params.sha); });

  // «Сделать учебной»: one press, and the book goes on by itself while it is being read.
  route('get', '/books/:sha/order', reader, async (user, req) => ({ order: await orderState(req) }));
  route('post', '/books/:sha/order', writer, async (user, req) => {
    const { sha } = req.params, { scope, from, to } = req.body || {};
    if (!isOwner(req)) await portions.order(req.library.user, sha);
    else if (scope === 'pages') await plan.orderPages(user, sha, from, to);
    else await plan.orderBook(user, sha);
    return { order: await orderState(req) };
  });
  // The study book of the owner: its size before the order, what is ready, what waits and what was left out.
  route('get', '/books/:sha/volume', forOwner(reader), async (user, req) => ({ volume: await plan.volume(user, req.params.sha, number(req.query.from), number(req.query.to)) }));
  route('get', '/books/:sha/lessons', forOwner(reader), async (user, req) => ({ course: await plan.contents(user, req.params.sha) }));
  route('post', '/books/:sha/order/stop', forOwner(writer), async (user, req) => ({ course: await plan.stop(user, req.params.sha) }));
  route('post', '/books/:sha/order/resume', forOwner(writer), async (user, req) => ({ course: await plan.resume(user, req.params.sha) }));
  route('post', '/books/:sha/order/parts/:orderId/retry', forOwner(writer), async (user, req) => ({ course: await plan.retry(user, req.params.sha, req.params.orderId) }));
  route('post', '/books/:sha/order/parts/:orderId/force', forOwner(writer), async (user, req) => ({ course: await plan.force(user, req.params.sha, req.params.orderId, req.body?.index) }));
  route('post', '/books/:sha/order/cancel', writer, async (user, req) => ({ order: await portions.cancel(user, req.params.sha) }));
  route('post', '/books/:sha/order/retry', writer, async (user, req) => ({ order: await portions.retry(user, req.params.sha) }));
  route('post', '/lessons/:orderId/progress', writer, async (user, req) => { await portions.progress(user, req.params.orderId, req.body || {}); });

  // Study books: what dot has finished, on every device the same.
  route('get', '/study', reader, async user => ({ owner: study.ownerTag(user), books: await reading.withMarks(user, await plan.books(user)) }));
  route('get', '/study/:sha', reader, async (user, req) => ({ course: (await reading.withMarks(user, [{ ...await plan.contents(user, req.params.sha), sha: req.params.sha }]))[0] }));
  route('get', '/study/parts/:orderId', reader, async (user, req, res) => {
    const { tag, bundle } = await study.part(user, req.params.orderId, /^[0-9a-f]{64}$/.test(req.query.from || '') ? req.query.from : null), etag = '"' + tag + '"';
    res.set({ ETag: etag, 'Cache-Control': 'private, no-cache' });
    if (req.get('if-none-match') === etag) return res.status(304).end();
    return bundle;
  });
  route('put', '/study/parts/:orderId/place', writer, async (user, req) => ({ place: await plan.place(user, req.params.orderId, req.body || {}) }));
  route('get', '/study/parts/:orderId/marks', reader, async (user, req) => study.state(user, req.params.orderId));
  route('put', '/study/parts/:orderId/marks', writer, async (user, req) => ({ marks: await study.setMarks(user, req.params.orderId, req.body?.marks, req.body?.tag) }));
  // «Исправить урок»: the same part in a new edition, and the earlier one back.
  route('post', '/study/parts/:orderId/fix', forOwner(writer), (user, req) => plan.askFix(user, req.params.orderId, req.body || {}));
  route('delete', '/study/parts/:orderId/fix', forOwner(writer), (user, req) => plan.dropFix(user, req.params.orderId));
  route('post', '/study/parts/:orderId/fix/swap', forOwner(writer), (user, req) => plan.swapFix(user, req.params.orderId));

  // Words, tags and names travel in the body: addresses end up in access logs.
  route('post', '/books/list', reader, (user, req) => reading.list(user, req.body || {}));
  route('post', '/authors', reader, (user, req) => reading.authors(user, req.body || {}));
  route('post', '/search', reader, async (user, req) => {
    const r = await search.query(user, { ...req.body, only: await reading.only(user, req.body?.filter) });
    return { ...r, hits: r.hits.length ? await reading.withMarks(user, r.hits) : r.hits };
  });
  route('post', '/search/book', reader, (user, req) => search.inBook(user, req.body || {}));

  // ★ and tags, for one book or for everything found; the last press can be taken back.
  route('get', '/tags', reader, async user => {
    const [of, labels, { bySha }] = await Promise.all([marks.of(user), marks.labels(user), reading.catalog(user)]), n = new Map();
    for (const [sha, tags] of of) if (bySha.has(sha)) for (const t of tags) if (t !== STAR) n.set(t, (n.get(t) || 0) + 1);
    return { tags: [...n].map(([tag, count]) => ({ tag, label: labels.get(tag) || tag, n: count })).sort((a, b) => b.n - a.n || (a.tag < b.tag ? -1 : 1)) };
  });
  route('put', '/books/:sha/tags', writer, async (user, req) => {
    const { sha } = req.params;
    // A study book keeps its marks when the file has left the library.
    if (!(await reading.catalog(user)).bySha.has(sha) && !(await plan.books(user, sha)).length) throw fail('BOOK_NOT_FOUND');
    await marks.set(user, sha, req.body?.label, req.body?.on === true);
    const [{ star, tags }] = await reading.withMarks(user, [{ sha }]);
    return { star, tags };
  });
  route('post', '/marks/all', writer, async (user, req) => {
    const { q, lang, filter, label, on } = req.body || {}, words = typeof q === 'string' && q.trim();
    const found = words ? await search.found(user, { q, lang, only: await reading.only(user, filter) }) : await reading.chosen(user, filter);
    return marks.setAll(user, found, label, on === true);
  });
  route('post', '/marks/undo', writer, (user, req) => marks.undo(user, req.body?.act));
  route('post', '/tags/rename', writer, async (user, req) => {
    const tag = await marks.rename(user, req.body?.tag, req.body?.label);
    await shelves.renameTag(user, req.body.tag, tag);
    return { tag };
  });
  route('post', '/tags/remove', writer, (user, req) => marks.drop(user, req.body?.tag));

  // Own shelves: a name and a question; every answer is the whole row as the home screen shows it.
  const standing = async (user, more) => ({ ...more, own: await reading.own(user) });
  route('post', '/own-shelves', writer, async (user, req) => { await shelves.save(user, req.body || {}); return standing(user); });
  route('put', '/own-shelves/:id', writer, async (user, req) => { await shelves.change(user, req.params.id, req.body || {}); return standing(user); });
  route('delete', '/own-shelves/:id', writer, async (user, req) => { const shelf = await shelves.remove(user, req.params.id); return standing(user, { shelf }); });
  route('post', '/own-shelves/:id/seen', writer, (user, req) => shelves.seen(user, req.params.id));

  // Finds: places saved in books. Their words travel in bodies too.
  route('post', '/finds', writer, (user, req) => finds.add(user, req.body || {}));
  route('post', '/finds/list', reader, (user, req) => finds.list(user, req.body || {}));
  route('post', '/finds/back', writer, (user, req) => finds.back(user, req.body?.find?.id));
  route('put', '/finds/:id', writer, async (user, req) => ({ find: await finds.change(user, req.params.id, req.body || {}) }));
  route('delete', '/finds/:id', writer, async (user, req) => ({ find: await finds.remove(user, req.params.id) }));
  route('get', '/finds/:id/place', reader, (user, req) => finds.place(user, req.params.id));

  route('get', '/devices', session, async user => ({ devices: await devices.list(user) }));
  route('post', '/devices', change, (user, req) => devices.approve(user, req.body || {}));
  route('delete', '/devices/:id', change, (user, req) => devices.revoke(user, req.params.id));
  app.post('/api/library-connect', connectLimiter, async (req, res) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff' });
    try { res.json({ ok: true, ...await devices.claim(req.body?.verifier) }); } catch (e) { answer(res, e); }
  });

  // The texts, the quotations from them and what names them; reading places, ★, tags and shelves stay for the day the books come back.
  async function forget(userId) {
    await devices.revokeAll(userId);
    await search.drop(userId);
    await originals?.forget(userId);
    await images?.forget(userId);
    await finds.forget(userId);
    await store.remove(userId);
    await portions.forget(userId);
    await plan.forget(userId);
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

  let sweeping = false;
  async function sweepOriginals() {
    if (!originals || sweeping) return;
    sweeping = true;
    try { await originals.sweep(); }
    catch (e) { console.error('[library] originals sweep', String(e?.code || e?.name || 'ERROR').replace(/[^\w.-]/g, '').slice(0, 40)); }
    finally { sweeping = false; }
  }

  return { finds, originals, images, cutPages, sweepOriginals, store, uploads, search, portions, plan, repos, forget, sweepRevoked, session, change, consented, route };
}

module.exports = { install, HTTP, TYPES };
