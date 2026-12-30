'use strict';
// The assistant connector, installed in one call (plan 2026-12-10-assistant-connector-probe, Task 5):
// OAuth for assistants, /mcp/assistant, and the person's own routes under /api/me/assistant.
const express = require('express');
const { createOrdersRepo, orderLines } = require('./ordersRepo');
const { createOrderWork } = require('./orderWork');
const { createCatalogWork } = require('./catalogWork');
const { createAssistantOAuth, MCP_PATH } = require('./oauth');
const { installAssistantMcp } = require('./mcp');
const { cloudQuotaFor } = require('../auth/accountGuards');

const STATUS_HTTP = { CLOUD_CONSENT_REQUIRED: 409, CORRECTIONS_RATE_LIMIT: 429, OPEN_ORDERS_LIMIT: 409, ORDER_TOO_LONG: 400, ORDER_EMPTY: 400, ORDER_INPUT_UNSUPPORTED: 400,
  NOTE_REQUIRED: 400, FIELDS_REQUIRED: 400, ROWS_INVALID: 400, PERSONAL_TEXT_NOT_FOUND: 404, ORDER_NOT_FOUND: 404, CORRECTION_NOT_FOUND: 404 };
const get = (db, sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));

// corrections(userId) → that person's journal of personal corrections (lib/personalCorrections forUser).
function install(rawApp, { db, mentor, spokenSearch, spokenForms, videoPassages, publicDirectory, origin, requireUser, requireCsrf, artifacts, corrections, limiter = (req, res, next) => next(), atlasReadLimiter = limiter, atlasWriteLimiter = limiter, planLimiter = limiter, selectionLimiter = limiter, documentCreateLimiter = limiter, documentReadLimiter = limiter, documentWriteLimiter = limiter }) {
  const app = require('./safeRoutes').safeRoutes(rawApp);
  const d = () => (typeof db === 'function' ? db() : db);
  // 'on' | 'reconsent' (an old consent map: the device's sync is paused) | 'off'
  const cloudState = async userId => { const c = await artifacts.hasConsentVersioned(userId); return c && c.ok ? 'on' : c && c.reconsent ? 'reconsent' : 'off'; };
  let documentOrders;
  const repo = createOrdersRepo({ db, beforeTake: u => documentOrders?.pump(u), afterTerminal: u => documentOrders?.pump(u) });
  const oauth = createAssistantOAuth({ db });
  const roleOf = async userId => { const r = await get(d(), 'SELECT role FROM users WHERE id=?', [userId]); return r ? r.role : null; };
  const work = createOrderWork({ repo, artifacts,
    quotaFor: async userId => cloudQuotaFor({ user: { role: await roleOf(userId) } }),
    assistantName: async userId => { const c = await oauth.connection(userId); return c ? c.assistant_name : ''; },
    ...(corrections ? { corrections } : {}) });

  oauth.install(rawApp, { origin, requireUser, requireCsrf, limiter, grantStudy: (...a) => studyProfile.grantNew(...a) });
  const catalog = createCatalogWork({ db, artifacts });
  const guides = require('./guideWork').createGuideWork({ db, artifacts, cloudState });
  const videoEdits = require('./videoEditWork').createVideoEditWork({artifacts,
    quotaFor:async userId=>cloudQuotaFor({user:{role:await roleOf(userId)}})});
  const chapterSources = require('./studyChapter').sourcePages();
  const atlas = require('./personalAtlasStore').atlasStore({db,
    consentKey:artifacts.CONSENT_KEY || 'cloud_texts',
    consentVersion:artifacts.REQUIRED_CONSENT_VERSION || require('../public/js/cloud-sync').CLOUD_TEXTS_CONSENT_VERSION});
  documentOrders = require('./documentOrders').createDocumentOrders({ db, currentGrant: atlas.currentGrant });
  const {createAtlasDrafts, MAX_FILE} = require('./personalAtlasDrafts');
  const atlasDrafts = createAtlasDrafts({consent:atlas.currentGrant,commit:atlas.commit,
    connectionActive:async (u,id)=>!!(await get(d(), "SELECT 1 AS active FROM assistant_connections WHERE user_id=? AND connection_id=? AND scope='orders' AND revoked_at IS NULL",[u,id]))});
  oauth.onRetire(ids=>atlasDrafts.retireConnections(ids));
  const studyProfile = require('./studyProfile').createStudyProfile({ db, currentGrant: atlas.currentGrant });


  const json = express.json({ limit: '256kb' });
  // a correction order carries the device's layer of the rows (≈ 0.5 MB for a 1000-row text)
  const jsonOrder = express.json({ limit: '2mb' });
  const gate = async (req, res, { write = false } = {}) => {
    const auth = await requireUser(req, res, 'account'); if (!auth) return null;
    if (write && !requireCsrf(req, res, auth)) return null;
    res.set('Cache-Control', 'private, no-store');
    return auth;
  };
  const videoExcerpts = videoPassages ? require('./videoExcerpts').createVideoExcerpts(videoPassages,publicDirectory?.videoRefs) : null;
  const {planTools,plans}=require('./planRoutes').mount({videoExcerpts,spokenForms,app,gate,limiter:planLimiter,selectionLimiter,json,db,origin,studyProfile,publicDirectory,guides});
  const wordReview=require('./wordReview').createWordReview({db,studyProfile});
  installAssistantMcp(rawApp, { videoExcerpts, wordReview, planTools, studyProfile, mentor, spokenSearch, spokenForms, publicDirectory, origin, oauth, work, catalog, guides, videoEdits, chapterSources, atlasDrafts, cloudState, usage: require('./toolUsage').createToolUsage({ db }), event: (orderId, userId, type, detail) => repo.event(orderId, userId, type, detail) });

  const atlasHeaders = (_req,res,next)=>{
    res.set({'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Cross-Origin-Resource-Policy':'same-origin','X-Robots-Tag':'noindex, nofollow'});
    next();
  };
  const atlasUser = async (req,res)=>{
    const a=await gate(req,res);if(!a)return null;
    if(await cloudState(a.user.id)!=='on'){res.status(403).json({ok:false,error:'CLOUD_CONSENT_REQUIRED'});return null;}
    return a.user.id;
  };
  const atlasBase='/api/me/assistant/atlases';
  const intakeJSON = express.json({limit:'20mb'});
  // First-party portability path. Owner's authenticated session and CSRF
  // are checked before reading the upload; an MCP bearer cannot call it.
  app.post(atlasBase+'/import', atlasWriteLimiter, atlasHeaders, async(req,res)=>{
    const auth=await gate(req,res,{write:true});if(!auth)return;
    const u=auth.user.id, grant=await atlas.currentGrant(u);
    if(!grant)return res.status(403).json({ok:false,error:'CLOUD_CONSENT_REQUIRED'});
    if(!req.is('application/json'))return res.status(415).json({ok:false,error:'ATLAS_JSON_REQUIRED'});
    const parsed=await new Promise(resolve=>intakeJSON(req,res,error=>resolve(error||null)));
    if(parsed)return res.status(parsed.status===413?413:400).json({ok:false,error:'ATLAS_UPLOAD_INVALID'});
    const r=await require('./personalAtlasImport').importOwnerPackage(req.body,{u,grant,commit:atlas.commit});
    res.status(r.ok?201:400).json(r);
  });
  app.get(atlasBase, atlasReadLimiter, atlasHeaders, async(req,res)=>{
    const u=await atlasUser(req,res);if(u==null)return;
    res.json(await atlas.list(u));
  });
  function atlasRead(kind){
    return async(req,res)=>{
      const u=await atlasUser(req,res);if(u==null)return;
      const file=await atlas.file(u,req.params.id,kind,req.params.part);
      if(file==null)return res.status(404).json({ok:false,error:'ATLAS_NOT_FOUND'});
      if(kind==='image')return res.type('image/jpeg').send(file);
      res.json(file);
    };
  }
  app.get(atlasBase+'/:id/index.json', atlasReadLimiter, atlasHeaders, atlasRead('index'));
  app.get(atlasBase+'/:id/search.json', atlasReadLimiter, atlasHeaders, atlasRead('search'));
  app.get(atlasBase+'/:id/sections/:part.json', atlasReadLimiter, atlasHeaders, atlasRead('section'));
  app.get(atlasBase+'/:id/images/:part', atlasReadLimiter, atlasHeaders, atlasRead('image'));
  app.post('/api/assistant/personal-atlas-image',atlasWriteLimiter,atlasHeaders,express.raw({type:'image/jpeg',limit:MAX_FILE}),async(req,res)=>{
    const token=/^AtlasImage ([A-Za-z0-9_-]{43})$/.exec(req.get('authorization')||'')?.[1];
    const r=await atlasDrafts.uploadImage(token,req.body);
    res.status(r.ok?201:r.error==='ATLAS_UPLOAD_EXPIRED'?403:400).json(r);
  });
  app.post('/api/me/assistant/chapter-source', limiter, jsonOrder, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    if (await cloudState(auth.user.id) !== 'on') return res.status(403).json({ ok: false, error: 'CLOUD_CONSENT_REQUIRED' });
    const ref = chapterSources.put(auth.user.id, req.body?.image);
    return res.status(ref ? 201 : 400).json(ref ? { ok: true, ref } : { ok: false, error: 'SOURCE_LIMIT' });
  });
  app.get('/api/me/assistant/guides/:key', limiter, async (req,res) => {
    const auth = await gate(req,res); if (!auth) return;
    const data = await guides.read(auth.user.id,req.params.key);
    res.status(data.ok ? 200 : 404).json(data);
  });
  app.post('/api/me/assistant/guides/:key/attempt', limiter, json, async (req,res) => {
    const auth = await gate(req,res,{write:true}); if (!auth) return;
    const data = await guides.attempt(auth.user.id,req.params.key,req.body || {});
    res.status(data.ok ? 200 : 409).json(data);
  });
  app.post('/api/assistant/study-page-upload',limiter,express.raw({type:'image/jpeg',limit:510000}),async (req,res)=>{
    res.set('Cache-Control','private, no-store');
    const token=/^StudyPage ([a-zA-Z0-9_-]{43})$/.exec(req.get('authorization') || '')?.[1];
    const owner=chapterSources.ticketOwner(token);
    if (!owner || await cloudState(owner)!=='on') return res.status(403).json({ok:false,error:'UPLOAD_EXPIRED'});
    const ref=chapterSources.upload(token,req.body);
    return res.status(ref ? 201 : 400).json(ref ? {ok:true,source_ref:ref} : {ok:false,error:'JPEG_REQUIRED_OR_LIMIT'});
  });
  const connView = c => ({ client_name: c.client_name, assistant_name: c.assistant_name, created_at: c.created_at, last_seen_at: c.last_seen_at });
  const correctionView = o => { const c = o.kind === 'correction' && Array.isArray(o.inputs) ? o.inputs[0] : null;
    return c ? { text_key: c.text_key, note: c.note, fields: c.fields, rows: c.rows || null } : null; };
  const publicOrder = async (userId, o) => ({ ...(o.options?._chat?.study_guide ? {study_guide:true} : {}), order_id: o.order_id, status: o.status, title: o.title, kind: o.kind,
    lines: o.inputs && o.kind !== 'correction' ? orderLines(o.inputs).length : null, attempts: o.attempts, last_error: o.last_error,
    ...(o.kind === 'correction' ? { correction: correctionView(o) } : o.result_key ? { text_key: o.result_key } : {}),
    created_at: o.created_at, taken_at: o.taken_at, lease_until: o.lease_until, delivered_at: o.delivered_at,
    events: await repo.events(userId, o.order_id, { limit: 12 }) });

  // User-session only. A connector can propose, but bearer OAuth cannot press "Apply" for the owner.
  const catalogReply = (res, out) => res.status(out.ok ? 200 :
    out.error === 'CATALOG_PLAN_NOT_FOUND' ? 404 : out.error === 'CATALOG_CURSOR_INVALID' ? 400 : 409).json(out);
  app.get('/api/me/assistant/catalog/commits', limiter, async (req,res) => {
    const auth = await gate(req,res); if (!auth) return;
    const after = req.query.after ?? '0';
    catalogReply(res, await catalog.changes(auth.user.id, typeof after === 'string' && /^\d{1,16}$/.test(after) ? Number(after) : NaN));
  });
  app.get('/api/me/assistant/catalog/commits/:id', limiter, async (req,res) => {
    const auth = await gate(req,res); if (!auth) return;
    catalogReply(res, await catalog.oneCommit(auth.user.id,req.params.id));
  });
  app.get('/api/me/assistant/catalog/:id', limiter, async (req,res) => {
    const auth = await gate(req,res); if (!auth) return;
    catalogReply(res, await catalog.readPlan(auth.user.id,req.params.id));
  });
  app.post('/api/me/assistant/catalog/:id/commit', limiter, async (req,res) => {
    const auth = await gate(req,res,{ write:true }); if (!auth) return;
    catalogReply(res, await catalog.commit(auth.user.id,req.params.id));
  });

  app.get('/api/me/assistant/study-access', limiter, async (req,res) => {
    const auth=await gate(req,res);
    if (auth) res.json(await studyProfile.settings(auth.user.id));
  });
  app.post('/api/me/assistant/study-access', limiter, json, async (req,res) => {
    const auth=await gate(req,res,{write:true});
    if (!auth) return;
    const result=await studyProfile.update(auth.user.id,req.body);
    res.status(result.ok?200:result.error==='STALE_ACCESS'?409:400).json(result);
  });

  app.get('/api/me/assistant', async (req, res) => {
    const auth = await gate(req, res); if (!auth) return;
    const u = auth.user.id;
    const c = await oauth.connection(u);
    // A local quotation preview needs no history or lesson text.
    if (req.query.knowledge === '1') return res.json({ ok: true, ownerId: u,
      connection: c ? connView(c) : null, cloud: await cloudState(u) });
    const orders = await repo.list(u, { limit: 20 });
    res.json({ ok: true, mcp_url: origin(req) + MCP_PATH,
      connection: c ? connView(c) : null,
      connections: await oauth.connections(u),
      cloud: await cloudState(u).then(s => (s === 'on' ? true : s === 'reconsent' ? 'reconsent' : false)),
      open_orders: orders.filter(o => o.status === 'QUEUED' || o.status === 'TAKEN').length,
      orders: await Promise.all(orders.map(o => publicOrder(u, o))) });
  });

  // Owner-session only. The single explicit consent covers one immutable
  // manifest; text is staged in bounded batches, never exposed by status.
  const docBase='/api/me/assistant/document-orders';
  const docReply=(res,out,created=false)=>res.status(out.ok?(created&&!out.reused?201:200):
    out.error==='DOCUMENT_NOT_FOUND'?404:out.error==='DOCUMENT_UNAVAILABLE'?503:
    /INVALID|MISMATCH/.test(out.error)?400:409).json(out);
  app.get(docBase,documentReadLimiter,async(req,res)=>{
    const a=await gate(req,res);if(!a)return;
    docReply(res,await documentOrders.list(a.user.id,{documentId:req.query.documentId,editionId:req.query.editionId,planId:req.query.planId}));
  });
  app.get(docBase+'/:id',documentReadLimiter,async(req,res)=>{
    const a=await gate(req,res);if(!a)return;
    const numeric=(v,f)=>v===undefined?f:typeof v==='string'&&/^\d{1,5}$/.test(v)?Number(v):NaN;
    docReply(res,await documentOrders.status(a.user.id,req.params.id,{cursor:numeric(req.query.cursor,0),limit:numeric(req.query.limit,100)}));
  });
  const docWrite=(action,parser)=>async(req,res)=>{
    const a=await gate(req,res,{write:true});if(!a)return;
    if(!req.is('application/json'))return res.status(415).json({ok:false,error:'DOCUMENT_JSON_REQUIRED'});
    const parseError=await new Promise(resolve=>parser(req,res,e=>resolve(e||null)));
    if(parseError)return res.status(parseError.status===413?413:400).json({ok:false,error:'DOCUMENT_INVALID'});
    const out=action==='create'?await documentOrders.create(a.user.id,req.body):
      await documentOrders[action](a.user.id,req.params.id,req.body);
    docReply(res,out,action==='create');
  };
  app.post(docBase,documentCreateLimiter,docWrite('create',express.json({limit:'8mb',inflate:false})));
  for(const [path,action] of Object.entries({parts:'append',commit:'commit',pause:'pause',resume:'resume',cancel:'cancel'}))
    app.post(docBase+'/:id/'+path,documentWriteLimiter,docWrite(action,express.json({limit:'256kb',inflate:false})));

  app.post('/api/me/assistant/orders', json, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    const cloud = await cloudState(auth.user.id);
    if (cloud !== 'on') return res.status(409).json({ ok: false, error: cloud === 'reconsent' ? 'CLOUD_RECONSENT_REQUIRED' : 'CLOUD_CONSENT_REQUIRED' });
    const b = req.body || {};
    try {
      if (Object.hasOwn(b, 'knowledge') || Object.hasOwn(b, 'privateLesson')) {
        const input = require('./knowledgeLesson').knowledgeLesson(b, auth.user.id);
        if (!input) return res.status(400).json({ ok: false, error: 'INVALID_QUOTATION' });
        const knowledgeGrant = await atlas.currentGrant(auth.user.id);
        if (!knowledgeGrant) return res.status(409).json({ ok: false, error: 'CLOUD_CONSENT_REQUIRED' });
        const o = await repo.create(auth.user.id, { ...input, knowledgeGrant });
        return res.status(o.reused ? 200 : 201).json({ ok: true, reused: !!o.reused, order: await publicOrder(auth.user.id, o) });
      }
      if (b.options?._knowledge !== undefined) return res.status(400).json({ ok: false, error: 'INVALID_QUOTATION' });
      const o = await repo.create(auth.user.id, { inputs: [{ type: 'text', text: String(b.text || '') }],
        options: b.options && typeof b.options === 'object' ? b.options : {}, title: b.title, tags: b.tags });
      res.status(201).json({ ok: true, order: await publicOrder(auth.user.id, o) });
    } catch (e) {
      if (!STATUS_HTTP[e.code]) throw e;
      res.status(STATUS_HTTP[e.code]).json({ ok: false, error: e.code, detail: e.detail });
    }
  });

  app.post('/api/me/assistant/orders/:id/cancel', async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    const o = await repo.get(auth.user.id, req.params.id);
    if (!o) return res.status(404).json({ ok: false, error: 'ORDER_NOT_FOUND' });
    if (!(await repo.cancel(auth.user.id, o.order_id))) return res.status(409).json({ ok: false, error: 'ORDER_STATE', status: o.status });
    res.json({ ok: true });
  });

  app.post('/api/me/assistant/orders/:id/retry', async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    const o = await repo.get(auth.user.id, req.params.id);
    if (!o) return res.status(404).json({ ok: false, error: 'ORDER_NOT_FOUND' });
    const back = await repo.retry(auth.user.id, o.order_id);
    if (!back) return res.status(409).json({ ok: false, error: 'ORDER_STATE', status: o.status });
    res.json({ ok: true, order: await publicOrder(auth.user.id, back) });
  });

  // ── corrections (plan 2026-12-11-assistant-corrections) ── one order per material: the person's request in words,
  // the fields the assistant may change, optionally the marked rows.
  const sendWork = (res, r, okStatus = 200) => (r && r.ok ? res.status(okStatus).json(r) : res.status(STATUS_HTTP[r && r.error] || 409).json(r));
  app.post('/api/me/assistant/corrections', limiter, jsonOrder, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    if (!(await oauth.connection(auth.user.id))) return res.status(409).json({ ok: false, error: 'NO_CONNECTION' });
    const b = req.body || {};
    const r = await work.orderCorrection(auth.user.id, { text_key: b.text_key, note: b.note, fields: b.fields, rows: b.rows, layer: b.layer });
    if (!r.ok) return sendWork(res, r);
    res.status(201).json({ ok: true, order: await publicOrder(auth.user.id, r.order) });
  });
  app.get('/api/me/assistant/orders/:id/changes', async (req, res) => {
    const auth = await gate(req, res); if (!auth) return;
    sendWork(res, await work.correctionChanges(auth.user.id, req.params.id));
  });
  app.post('/api/me/assistant/orders/:id/rollback', json, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    sendWork(res, await work.rollbackCorrection(auth.user.id, req.params.id, { correction_id: (req.body || {}).correction_id ? String(req.body.correction_id) : null }));
  });

  // The person's name for their assistant: one line, control characters as spaces, at most 40 characters.
  app.patch('/api/me/assistant/connection', json, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    const name = String((req.body || {}).assistant_name || '').replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 40);
    const c = await oauth.connection(auth.user.id);
    if (!c) return res.status(404).json({ ok: false, error: 'NO_CONNECTION' });
    if (!name) return res.status(400).json({ ok: false, error: 'NAME_REQUIRED' });
    res.json({ ok: true, connection: connView(await oauth.rename(auth.user.id, name)) });
  });

  // Ф1.2a (spec 2026-12-16 Д1): the assistant that receives the person's orders; the name must be connected.
  app.post('/api/me/assistant/receiver', json, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    const r = await oauth.setReceiver(auth.user.id, String((req.body || {}).client_name || ''));
    if (!r.ok) return res.status(409).json(r);
    const c = await oauth.connection(auth.user.id);
    res.json({ ok: true, connection: c ? connView(c) : null });
  });

  // With {client_name}: that assistant only; without — every connection, as before.
  app.delete('/api/me/assistant/connection', json, async (req, res) => {
    const auth = await gate(req, res, { write: true }); if (!auth) return;
    const name = req.body && typeof req.body.client_name === 'string' ? req.body.client_name : null;
    await oauth.revokeForUser(auth.user.id, name);
    res.json({ ok: true });
  });

  return { repo, oauth, work, plans, documentOrders };
}

module.exports = { install };
