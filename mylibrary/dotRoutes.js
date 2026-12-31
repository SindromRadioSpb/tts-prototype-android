'use strict';
// The door of dot to the orders from its owner's library: a fragment of a book, never the book or its address.
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { createOrderWork } = require('../assistant/orderWork');
const { orderLines } = require('../assistant/ordersRepo');

const INSTRUCTION = fs.readFileSync(path.join(__dirname, 'dotInstruction.md'), 'utf8');
const HTTP = { ORDER_NOT_FOUND: 404, ORDER_STATE: 409, ORDER_NOT_TAKEN: 409, REASON_REQUIRED: 400, CLOUD_CONSENT_REQUIRED: 409, CLOUD_RECONSENT_REQUIRED: 409 };
const pass = (req, res, next) => next();

// Waiting orders, and those whose lease ran out.
function createLibraryOrders({ db, now = () => new Date().toISOString() }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (sql, p = []) => new Promise((ok, no) => d().all(sql, p, (e, r) => e ? no(e) : ok(r)));
  return async ownerId => (await all(`SELECT o.order_id,o.title,o.inputs_json,o.created_at,c.author FROM assistant_orders o
      JOIN library_portions p ON p.order_id=o.order_id LEFT JOIN library_courses c ON c.user_id=p.user_id AND c.sha=p.sha
      WHERE o.user_id=? AND o.executor='dot' AND (o.status='QUEUED' OR (o.status='TAKEN' AND o.lease_until<?)) ORDER BY o.created_at,o.rowid`, [String(ownerId || ''), now()]))
    .map(o => ({ order_id: o.order_id, title: o.title, author: o.author || '', lines: orderLines(JSON.parse(o.inputs_json || '[]')).length, created_at: o.created_at }));
}

function mountDotRoutes(app, { db, repos, artifacts, editorAuth, task, quotaFor = () => null, limiter = pass, now = () => new Date().toISOString() }) {
  const work = createOrderWork({ repo: repos.dot, artifacts, quotaFor, now, assistantName: async () => 'dot' });
  const open = createLibraryOrders({ db, now });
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
      const r = await handler(req.dotOwner, req);
      res.status(r.ok === false ? HTTP[r.error] || 422 : 200).json({ ok: true, ...r });
    } catch (e) {
      console.error('[library-dot]', String(e?.code || e?.name || 'ERROR').replace(/[^\w.-]/g, '').slice(0, 40));
      res.status(500).json({ ok: false, error: 'LIBRARY_ERROR' });
    }
  });

  route('get', '', async owner => ({ orders: await open(owner), task: task.meta() }));
  route('post', '/:id/take', async (owner, req) => {
    const r = await work.takeOrder(owner, req.params.id);
    if (!r.order) return r;
    const { order_id, title, lines, options, lease_until, missing_ranges } = r.order;
    return { order: { order_id, title, lines, options, lease_until, ...(missing_ranges ? { missing_ranges } : {}) }, instruction: INSTRUCTION };
  });
  route('post', '/:id/parts', (owner, req) => work.submitPart(owner, req.params.id, req.body || {}), express.json({ limit: '4mb' }));
  route('post', '/:id/finish', (owner, req) => work.finishOrder(owner, req.params.id));
  route('post', '/:id/fail', async (owner, req) => {
    const reason = typeof req.body?.reason === 'string' ? req.body.reason.replace(/\s+/g, ' ').trim().slice(0, 200) : '';
    return /[а-яё]/i.test(reason) ? work.declineOrder(owner, req.params.id, reason) : { ok: false, error: 'REASON_REQUIRED' };
  }, express.json({ limit: '16kb' }));
  return { open };
}

module.exports = { mountDotRoutes, createLibraryOrders };
