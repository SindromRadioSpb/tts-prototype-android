'use strict';
// The door of dot to the orders from its owner's library: a fragment of a book, never the book or its address.
const fs = require('node:fs');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const express = require('express');
const { createOrderWork } = require('../assistant/orderWork');
const { orderLines } = require('../assistant/ordersRepo');
const { createBookWork } = require('./bookWork');
const { TYPES } = require('./routes');

const INSTRUCTION = fs.readFileSync(path.join(__dirname, 'dotInstruction.md'), 'utf8');
const BOOK_INSTRUCTION = fs.readFileSync(path.join(__dirname, 'dotBookInstruction.md'), 'utf8');
const HTTP = { ORDER_NOT_FOUND: 404, ORDER_STATE: 409, ORDER_NOT_TAKEN: 409, REASON_REQUIRED: 400, CLOUD_CONSENT_REQUIRED: 409, CLOUD_RECONSENT_REQUIRED: 409,
  BOOK_NOT_FOUND: 404, BOX_OFFLINE: 503, PAGE_UNREADABLE: 422, PAGES_UNREADABLE: 422, PAGE_LEFT: 499 };
const FILE_MAX = 60 * 1024 * 1024;
const fail = code => Object.assign(new Error(code), { code });
const pass = (req, res, next) => next();

// Waiting orders, and those whose lease ran out.
function createLibraryOrders({ db, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  return async ownerId => (await all(`SELECT o.order_id,o.title,o.inputs_json,o.created_at,c.author FROM assistant_orders o
      JOIN library_portions p ON p.order_id=o.order_id LEFT JOIN library_courses c ON c.user_id=p.user_id AND c.sha=p.sha
      WHERE p.scope='follow' AND o.user_id=? AND o.executor='dot' AND (o.status='QUEUED' OR (o.status='TAKEN' AND o.lease_until<?)) ORDER BY o.created_at,o.rowid`, [String(ownerId || ''), now()]))
    .map(o => ({ order_id: o.order_id, title: o.title, author: o.author || '', lines: orderLines(JSON.parse(o.inputs_json || '[]')).length, created_at: o.created_at }));
}

function mountDotRoutes(app, { db, repos, artifacts, store, plan, originals, images, cutPages, editorAuth, task, quotaFor = () => null, limiter = pass, now = () => new Date().toISOString() }) {
  const work = createOrderWork({ repo: repos.dot, artifacts, quotaFor, now, assistantName: async () => 'dot' });
  const open = createLibraryOrders({ db, now });
  const books = createBookWork({ plan, repo: repos.dot, store, originals, now });
  const base = '/api/news/editor/library-orders';
  const route = (method, url, handler, ...parsers) => app[method](base + url, limiter, async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const editor = await editorAuth.resolve(req).catch(() => null);
    if (!editor || !editor.owner_id) return res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
    // Changes come only with the key itself: an editor's browser session cannot be steered here from another site.
    if (method !== 'get' && editor.via !== 'bearer') return res.status(403).json({ ok: false, error: 'EDITOR_KEY_REQUIRED' });
    req.dotOwner = String(editor.owner_id);
    next();
  }, ...parsers, async (req, res) => {
    try {
      const r = await handler(req.dotOwner, req, res);
      if (!res.headersSent) res.status(r.ok === false ? HTTP[r.error] || 422 : 200).json({ ok: true, ...r });
    } catch (e) {
      if (res.headersSent) return res.destroy();
      if (HTTP[e?.code]) return res.status(HTTP[e.code]).json({ ok: false, error: e.code });
      console.error('[library-dot]', String(e?.code || e?.name || 'ERROR').replace(/[^\w.-]/g, '').slice(0, 40));
      res.status(500).json({ ok: false, error: 'LIBRARY_ERROR' });
    }
  });

  route('get', '', async owner => ({ orders: await open(owner), books_waiting: await plan.waiting(owner), task: task.meta() }));
  // Study books: one portion after another until there is none.
  route('post', '/next', async owner => { const r = await books.next(owner, base); return r.order ? { ...r, instruction: BOOK_INSTRUCTION } : r; });
  route('post', '/:id/take', async (owner, req) => {
    const r = await work.takeOrder(owner, req.params.id);
    if (!r.order) return r;
    const { order_id, title, lines, options, lease_until, missing_ranges } = r.order;
    return { order: { order_id, title, lines, options, lease_until, ...(missing_ranges ? { missing_ranges } : {}) }, instruction: INSTRUCTION };
  });
  route('post', '/:id/parts', async (owner, req) => (await books.isBook(owner, req.params.id) ? books.submit : work.submitPart)(owner, req.params.id, req.body || {}), express.json({ limit: '4mb' }));
  route('post', '/:id/finish', async (owner, req) => await books.isBook(owner, req.params.id) ? books.finish(owner, req.params.id, req.body || {}) : work.finishOrder(owner, req.params.id), express.json({ limit: '256kb' }));
  route('post', '/:id/fail', async (owner, req) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    return /[а-яё]/i.test(reason) ? work.declineOrder(owner, req.params.id, reason) : { ok: false, error: 'REASON_REQUIRED' };
  }, express.json({ limit: '16kb' }));

  // ---- the pages: only of the book whose portion is held right now ----
  const all = (sql, p = []) => new Promise((ok, no) => (typeof db === 'function' ? db() : db).all(sql, p, (e, r) => e ? no(e) : ok(r)));
  async function heldPages(ownerId, orderId, format) {
    const [p] = originals ? await all(`SELECT p.sha,p.from_n,p.to_n,p.to_off FROM library_portions p JOIN assistant_orders o ON o.order_id=p.order_id
      WHERE p.order_id=? AND p.user_id=? AND o.user_id=p.user_id AND o.executor='dot' AND o.status='TAKEN' AND o.lease_until>?`, [String(orderId), ownerId, now()]) : [];
    const file = p && await originals.state(ownerId, p.sha), book = file && await (await store.open(ownerId)).book(p.sha);
    if (!book || (file.format === 'pdf') !== (format === 'pdf')) throw fail('ORDER_NOT_FOUND');
    return { sha: p.sha, pages: book.pages, file, from: p.from_n, to: Math.min(book.pages - 1, p.to_off ? p.to_n : p.to_n - 1) };
  }
  route('get', '/:id/pages.pdf', async (owner, req, res) => {
    const p = await heldPages(owner, req.params.id, 'pdf');
    const pdf = await images.withFile(owner, p.sha, file => cutPages({ file, from: Math.max(0, p.from - 1), to: Math.min(p.pages - 1, p.to + 1) }));
    res.set('Content-Type', 'application/pdf').end(pdf);
  });
  route('get', '/:id/pages/:n.jpg', async (owner, req, res) => {
    const p = await heldPages(owner, req.params.id, 'pdf'), n = /^\d{1,5}$/.test(req.params.n) ? Number(req.params.n) - 1 : -1;
    if (n < 0 || n >= p.pages) throw fail('ORDER_NOT_FOUND');
    const file = await images.page(owner, p.sha, n);
    res.set('Content-Type', 'image/jpeg').end(await fs.promises.readFile(file).catch(() => { throw fail('BOX_OFFLINE'); }));
  });
  route('get', '/:id/file', async (owner, req, res) => {
    const p = await heldPages(owner, req.params.id);
    if (p.file.bytes > FILE_MAX) throw fail('PAGES_UNREADABLE');
    const stream = await originals.open(owner, p.sha);
    res.set({ 'Content-Type': TYPES[p.file.format] || 'application/octet-stream', 'Content-Length': String(p.file.bytes) });
    await pipeline(stream, res);
  });
  return { open, waiting: owner => plan.waiting(owner) };
}

module.exports = { mountDotRoutes, createLibraryOrders };
