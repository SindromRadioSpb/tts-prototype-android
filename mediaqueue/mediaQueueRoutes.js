'use strict';
// Video queue HTTP routes (docs/superpowers/specs/2026-11-27-mediatheque-video-pipeline-design.md §5.1, §6; stage M1).
// The owner orders, watches and downloads the ASR ZIP; the home PC's relay key (lpr_) only leases jobs, reports
// steps and hands in the ASR ZIP. An editor key or a reader session reaches none of these.
const crypto = require('node:crypto');
const express = require('express');
const { MediaQueueError } = require('./mediaQueueRepo');
const { createPlaylistPreview } = require('./youtubePlaylist');
const { createMediaDotTask, TASK_URL } = require('./mediaDotTask');

// SQLite's «no room» and «someone else holds the lock» → a code the page can explain; anything else → null.
function storageErrorCode(error) {
  const code = String(error && error.code || '');
  if (/^SQLITE_(FULL|IOERR)/.test(code) || (error && error.code === 'ENOSPC')) return 'MEDIA_STORAGE_FULL';
  if (/^SQLITE_(BUSY|LOCKED)/.test(code)) return 'MEDIA_STORAGE_BUSY';
  return null;
}
const safeEqual =(a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };

function mountMediaQueueRoutes(app, { queue, relayAuth, resolveUser, readPlaylist, audit = () => {}, readLimiter = null, writeLimiter = null, workerLimiter = null,
  editorAuth = null, dailyPublisher = null, dotTask = null, editorLimiter = null, channels = null, corrections = null, atlasCorrections = null, benyehudaCorrections = null, personalCorrections = null, dotCorpora = null, dotCoversDir = null, yaelCatalog = null, yaelLessons = null, translationReview = null }) {
  const pass = (req, res, next) => next();
  const read = readLimiter || pass, write = writeLimiter || pass, worker = workerLimiter || pass;
  const json = express.json({ limit: '16kb' });
  const noStore = (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); };
  const send = (res, error) => {
    if (error instanceof MediaQueueError) return res.status(error.status).json({ ok: false, error: error.code, detail: error.detail || null });
    try { console.warn('[media-queue]', error); } catch (_) {}
    // The server's own storage state is not the owner's input (2026-11-29: a full prod disk read as «Проверьте поля»).
    const storage = storageErrorCode(error);
    if (storage) { res.set('Retry-After', '60'); return res.status(503).json({ ok: false, error: storage }); }
    return res.status(500).json({ ok: false, error: 'MEDIA_QUEUE_INTERNAL' });
  };

  // → owner actor { id } or null after writing 401/403. Mutations also need the session CSRF and the same origin.
  async function ownerFor(req, res, { mutating = false } = {}) {
    if (req.get('authorization')) { res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' }); return null; }
    const auth = await Promise.resolve(resolveUser(req)).catch(() => null);
    if (!auth || !auth.user) { res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' }); return null; }
    if (String(auth.user.role || '').toLowerCase() !== 'owner') { res.status(403).json({ ok: false, error: 'OWNER_ONLY' }); return null; }
    if (mutating) {
      if (req.get('sec-fetch-site') === 'cross-site') { res.status(403).json({ ok: false, error: 'BAD_ORIGIN' }); return null; }
      if (req.get('origin') !== req.protocol + '://' + req.get('host')) { res.status(403).json({ ok: false, error: 'BAD_ORIGIN' }); return null; }
      if (!safeEqual(req.get('x-lp-csrf') || '', auth.session && auth.session.csrf || '')) { res.status(403).json({ ok: false, error: 'BAD_CSRF' }); return null; }
    }
    return { id: String(auth.user.id) };
  }
  async function workerFor(req, res) {
    const k = await Promise.resolve(relayAuth.resolve(req)).catch(() => null);
    if (!k) res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' });
    return k;
  }

  const sourceBinding = req => { const asrSha=req.get('x-lp-asr-sha256'), generation=req.get('x-lp-asr-lease'); return asrSha||generation ? {asrSha,generation} : null; };
  // Owner consent is separate from the relay's ability to stage and never changes the job on request.
  { // Do not read the lazy queue proxy until a request; the database starts after route mounting.
    const route='/api/media-queue/jobs/:id/asr-repairs';
    const ownerAction=fn=>async (req,res)=>{
      const actor=await ownerFor(req,res,{mutating:true}); if(!actor)return;
      try { const repair=await fn(req,actor.id); res.json({ok:true,repair}); }
      catch(e){send(res,e);}
    };
    app.post(route,write,json,noStore,ownerAction((q,uid)=>queue.repair.create(q.params.id,uid,q.body)));
    app.get(route,read,noStore,async (q,res)=>{
      const actor=await ownerFor(q,res);if(!actor)return;
      try{res.json({ok:true,status:await queue.repair.describe(q.params.id,actor.id)});}catch(e){send(res,e);}
    });
    app.get(route+'/:rid',read,noStore,async (q,res)=>{
      const actor=await ownerFor(q,res); if(!actor)return;
      try{res.json({ok:true,repair:await queue.repair.preview(q.params.id,q.params.rid,actor.id)});}catch(e){send(res,e);}
    });
    app.post(route+'/:rid/confirm',write,json,noStore,ownerAction((q,uid)=>queue.repair.confirm(q.params.id,q.params.rid,uid,q.body)));
    app.post(route+'/:rid/review',write,json,noStore,ownerAction((q,uid)=>queue.repair.reviewTargeted(q.params.id,q.params.rid,uid,q.body)));
    app.post(route+'/:rid/rollback',write,json,noStore,ownerAction((q,uid)=>queue.repair.rollbackTargeted(q.params.id,q.params.rid,uid,q.body)));
    app.post(route+'/:rid/cancel',write,json,noStore,ownerAction((q,uid)=>queue.repair.cancel(q.params.id,q.params.rid,uid,q.body)));
    if(dailyPublisher) app.post('/api/media-queue/jobs/:id/asr-repair-resume',write,json,noStore,async(q,res)=>{
      const actor=await ownerFor(q,res,{mutating:true}); if(!actor)return;
      try{
        const {editorId,bytes,source}=await queue.repair.recovery(q.params.id,actor.id,q.body);
        const result=await dailyPublisher.publish(q.params.id,editorId,bytes,null,source);
        audit('media_job_repair_publication_resumed',actor.id,{job_id:q.params.id,archive_sha256:q.body.expected_archive_sha256,repeat:!!result.repeat},q.ip);
        res.json({ok:true,job:result.job,material:result.material,repeat:!!result.repeat});
      }catch(e){send(res,e);}
    });
    const workerRoute='/api/media-queue/worker/jobs/:id/asr-repairs/:rid';
    const repairWorker=async (q,res,next)=>{const actor=await workerFor(q,res);if(actor){q.mqRepairKey=actor.key_id;next();}};
    app.post(workerRoute+'/claim',worker,noStore,repairWorker,async (q,res)=>{
      try{res.json({ok:true,repair:await queue.repair.claim(q.params.id,q.params.rid,q.mqRepairKey)});}catch(e){send(res,e);}
    });
    app.put(workerRoute+'/targeted-evidence',worker,noStore,repairWorker,express.json({limit:'2mb'}),async(q,res)=>{
      try{res.json({ok:true,repair:await queue.repair.stageTargeted(q.params.id,q.params.rid,q.mqRepairKey,q.get('x-lp-asr-repair-lease'),q.body)});}catch(e){send(res,e);}
    });
    app.put(workerRoute+'/candidate',worker,noStore,repairWorker,express.raw({type:'application/zip',limit:'50mb'}),async (q,res)=>{
      try{res.json({ok:true,repair:await queue.repair.stage(q.params.id,q.params.rid,q.mqRepairKey,q.get('x-lp-asr-repair-lease'),q.body,q.get('x-media-queue-preflight'))});}catch(e){send(res,e);}
    });
  }
  // ---- owner ----
  const playlists = createPlaylistPreview(queue, readPlaylist);
  app.post('/api/media-queue/playlists/preview', write, json, noStore, async (req, res) => {
    const actor = await ownerFor(req, res, { mutating: true }); if (!actor) return;
    try { res.json({ ok: true, ...await playlists.preview(actor.id, req.body?.url) }); }
    catch (e) { send(res, e); }
  });
  app.post('/api/media-queue/playlists/enqueue', write, json, noStore, async (req, res) => {
    const actor = await ownerFor(req, res, { mutating: true }); if (!actor) return;
    try {
      const r = await playlists.enqueue(actor.id, req.body?.token, req.body?.video_ids);
      for (const job of r.jobs) audit('media_job_enqueued', actor.id, { job_id: job.job_id, video_id: job.video_id }, req.ip);
      res.json({ ok: true, added: r.jobs.length, skipped: r.skipped });
    } catch (e) { send(res, e); }
  });
  app.post('/api/media-queue/jobs', write, json, noStore, async (req, res) => {
    const actor = await ownerFor(req, res, { mutating: true }); if (!actor) return;
    try {
      const r = await queue.enqueue({ url: req.body && req.body.url, source: 'owner', actorId: actor.id });
      if (!r.existing) audit('media_job_enqueued', actor.id, { job_id: r.job.job_id, video_id: r.job.video_id }, req.ip);
      res.json({ ok: true, ...r });
    } catch (e) { send(res, e); }
  });
  app.get('/api/media-queue/jobs', read, noStore, async (req, res) => {
    const actor = await ownerFor(req, res); if (!actor) return;
    try {
      const jobs=await queue.list({includeActive:true});
      res.json({ok:true,jobs:queue.repair?await queue.repair.forQueue(actor.id,jobs):jobs,worker:await queue.workerStatus()});
    }catch(e){send(res,e);}
  });
  for (const action of ['retry', 'cancel']) {
    app.post('/api/media-queue/jobs/:id/' + action, write, json, noStore, async (req, res) => {
      const actor = await ownerFor(req, res, { mutating: true }); if (!actor) return;
      try {
        const job = await queue[action](req.params.id);
        audit('media_job_' + action, actor.id, { job_id: job.job_id }, req.ip);
        res.json({ ok: true, job });
      } catch (e) { send(res, e); }
    });
  }
  app.get('/api/media-queue/jobs/:id/asr-zip', read, noStore, async (req, res) => {
    const actor = await ownerFor(req, res); if (!actor) return;
    try {
      const file = await queue.asrZipPath(req.params.id), job = await queue.get(req.params.id);
      res.download(file, job.video_id + '_ASR.zip', { headers: { 'Content-Type': 'application/zip', 'X-Content-Type-Options': 'nosniff' } }, err => {
        if (err && !res.headersSent) send(res, new MediaQueueError('MEDIA_JOB_STATE', 409, 'file_missing'));
      });
    } catch (e) { send(res, e); }
  });

  if (translationReview) {
    app.get('/api/media-queue/jobs/:id/translation-review', read, noStore, async (req, res) => {
      if (!await ownerFor(req, res)) return;
      try { res.json({ ok: true, review: await translationReview.get(req.params.id) }); } catch (e) { send(res, e); }
    });
  }

  // ---- channels and candidates (stage M3, spec §5.2): the owner manages channels, everyone with the owner session sees candidates ----
  if (channels) {
    app.get('/api/media-queue/channels', read, noStore, async (req, res) => {
      const actor = await ownerFor(req, res); if (!actor) return;
      try { res.json({ ok: true, channels: await channels.list() }); } catch (e) { send(res, e); }
    });
    app.post('/api/media-queue/channels', write, json, noStore, async (req, res) => {
      const actor = await ownerFor(req, res, { mutating: true }); if (!actor) return;
      try {
        const r = await channels.add({ input: req.body && req.body.url, actorId: actor.id });
        if (!r.existing) audit('media_channel_added', actor.id, { channel_id: r.channel.channel_id }, req.ip);
        res.json({ ok: true, ...r });
      } catch (e) { send(res, e); }
    });
    app.post('/api/media-queue/channels/:id/remove', write, json, noStore, async (req, res) => {
      const actor = await ownerFor(req, res, { mutating: true }); if (!actor) return;
      try {
        const r = await channels.remove(req.params.id);
        audit('media_channel_removed', actor.id, r, req.ip);
        res.json({ ok: true, ...r });
      } catch (e) { send(res, e); }
    });
    app.get('/api/media-queue/candidates', read, noStore, async (req, res) => {
      const actor = await ownerFor(req, res); if (!actor) return;
      try { res.json({ ok: true, candidates: await channels.candidates(), quota: await queue.dotQuota() }); } catch (e) { send(res, e); }
    });
  }

  // ---- dot (the news editor key, spec §5.4): the instruction, take a job, upload the archive, refuse ----
  const task = dotTask || createMediaDotTask();
  app.get(TASK_URL, read, (req, res) => {
    try {
      const t = task.get(), etag = '"' + t.version + '"';
      res.set({ 'Content-Type': 'text/markdown; charset=utf-8', 'Cache-Control': 'no-cache', ETag: etag, 'X-Content-Type-Options': 'nosniff' });
      if (req.get('if-none-match') === etag) return res.status(304).end();
      res.send(t.text);
    } catch (e) { send(res, e); }
  });
  if (editorAuth && dailyPublisher) {
    const ed = editorLimiter || write;
    // → { editor_id } | { owner: true } (owner only where allowed) | null after 401/403.
    async function editorFor(req, res, { mutating = false, ownerMay = false } = {}) {
      const editor = await Promise.resolve(editorAuth.resolve(req)).catch(() => null);
      if (editor) {
        if (mutating && editor.via === 'cookie' && !safeEqual(req.get('x-lp-csrf') || '', editor.csrf || '')) { res.status(403).json({ ok: false, error: 'BAD_CSRF' }); return null; }
        return { editor_id: editor.editor_id, id: editor.id };
      }
      if (!req.get('authorization')) {
        const auth = await Promise.resolve(resolveUser(req)).catch(() => null);
        if (auth && auth.user && String(auth.user.role || '').toLowerCase() === 'owner') {
          if (ownerMay) return { owner: true, id: String(auth.user.id) };
          res.status(403).json({ ok: false, error: 'EDITOR_ONLY' }); return null;
        }
      }
      res.status(401).json({ ok: false, error: 'UNAUTHENTICATED' }); return null;
    }
    // Who may upload is known before the body is read: an anonymous 512 MB upload is refused at once (review M2-I4).
    const editorFirst = async (req, res, next) => { const a = await editorFor(req, res, { mutating: true }); if (a) { req.mqEditor = a; next(); } };
    if (translationReview) {
      const reviewPath = '/api/media-queue/editor/jobs/:id/translation-review';
      app.get(reviewPath, read, noStore, async (req, res) => {
        if (!await editorFor(req, res)) return;
        try { res.json({ ok: true, review: await translationReview.get(req.params.id) }); } catch (e) { send(res, e); }
      });
      app.put(reviewPath + '/draft', ed, noStore, editorFirst, express.raw({ type: 'application/zip', limit: '48mb' }), async (req, res) => {
        if (!Buffer.isBuffer(req.body) || !req.body.length) return send(res,new MediaQueueError('MATERIAL_ARCHIVE_INVALID',400));
        try { res.json({ ok: true, review: await translationReview.draft(req.params.id, req.mqEditor.editor_id, req.body, sourceBinding(req)) }); } catch (e) { send(res, e); }
      });
      app.post(reviewPath + '/published', ed, noStore, editorFirst, async (req, res) => {
        try { res.json({ ok: true, review: await translationReview.inspectPublished(req.params.id) }); } catch (e) { send(res, e); }
      });
      app.post(reviewPath + '/verdict', ed, noStore, editorFirst, express.json({ limit: '512kb' }), async (req, res) => {
        try { res.json({ ok: true, review: await translationReview.submit(req.params.id, req.mqEditor.editor_id, req.body) }); } catch (e) { send(res, e); }
      });
    }
    const links = job => job && { ...job, ...(translationReview ? { translation_review: '/api/media-queue/editor/jobs/' + job.job_id + '/translation-review' } : {}), asr_zip: '/api/media-queue/editor/jobs/' + job.job_id + '/asr-zip', archive: '/api/media-queue/editor/jobs/' + job.job_id + '/archive' };
    app.get('/api/media-queue/editor/jobs/next', read, noStore, async (req, res) => {
      const actor = await editorFor(req, res, { ownerMay: true }); if (!actor) return;
      try { res.json({ ok: true, job: links(await queue.nextForDot(actor.editor_id)), task: task.meta() }); } catch (e) { send(res, e); }
    });
    // Downloading the ASR ZIP takes the job for 4 hours.
    app.get('/api/media-queue/editor/jobs/:id/asr-zip', read, noStore, async (req, res) => {
      const actor = await editorFor(req, res); if (!actor) return;
      try {
        const job = await queue.takeForDot(req.params.id, actor.editor_id);
        audit('media_job_dot_taken', actor.id, { job_id: job.job_id, editor: actor.id }, req.ip);
        if(job.editor_asr_binding) {
          res.set('X-LP-ASR-SHA256',job.editor_asr_binding.asrSha);
          res.set('X-LP-ASR-Lease',job.editor_asr_binding.generation);
        }
        res.download(await queue.asrZipPath(job.job_id,job.asr_zip_sha256), job.video_id + '_ASR.zip', { headers: { 'Content-Type': 'application/zip', 'X-Content-Type-Options': 'nosniff' } }, err => {
          if (err && !res.headersSent) send(res, new MediaQueueError('MEDIA_JOB_STATE', 409, 'file_missing'));
        });
      } catch (e) { send(res, e); }
    });
    app.post('/api/media-queue/editor/jobs/:id/archive', ed, noStore, editorFirst, express.raw({ type: 'application/zip', limit: '512mb' }), async (req, res) => {
      const actor = req.mqEditor;
      try {
        const r = await dailyPublisher.publish(req.params.id, actor.editor_id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0),null,sourceBinding(req));
        if(r.pending_review){
          audit('media_job_awaiting_review',actor.id,{job_id:r.job.job_id},req.ip);
          return res.status(202).json({ok:true,job:r.job,pending_review:true,quality:r.quality});
        }
        audit('media_job_published', actor.id, { job_id: r.job.job_id, editor: actor.id, slug: r.material.slug, work_id: r.material.workId, repeat: !!r.repeat }, req.ip);
        res.json({ ok: true, job: r.job, material: r.material });
        if (translationReview?.observe && !r.repeat) Promise.resolve().then(() => translationReview.observe(r.job.job_id)).catch(() => {});
      } catch (e) { send(res, e); }
    });
    app.post('/api/media-queue/editor/jobs/:id/fail', ed, json, noStore, async (req, res) => {
      const actor = await editorFor(req, res, { mutating: true }); if (!actor) return;
      try {
        const job = await queue.dotFail(req.params.id, actor.editor_id, { reason: req.body && req.body.reason, source: sourceBinding(req) });
        audit('media_job_dot_refused', actor.id, { job_id: job.job_id, editor: actor.id }, req.ip);
        res.json({ ok: true, job });
      } catch (e) { send(res, e); }
    });
    if (channels) {
      const candidateRound = require('./candidateRound').createCandidateRound({ channels, queue, audit });
      // dot's candidate round: read, translate the new titles, pick up to the day's quota (spec §5.2).
      app.get('/api/media-queue/editor/candidates', read, noStore, async (req, res) => {
        const actor = await editorFor(req, res, { ownerMay: true }); if (!actor) return;
        try { res.json({ ok: true, candidates: await channels.candidates(), quota: await queue.dotQuota(), task: task.meta() }); } catch (e) { send(res, e); }
      });
      app.post('/api/media-queue/editor/candidates', ed, json, noStore, async (req, res) => {
        const actor = await editorFor(req, res, { mutating: true }); if (!actor) return;
        try { res.json({ ok: true, ...(await candidateRound(actor, req.body || {}, req.ip)) }); } catch (e) { send(res, e); }
      });
    }
    if (dotCorpora) {
      // Public corpora made by dot (spec 2026-12-02-dot-corpora-design.md, K1): dot creates, uploads and hides.
      const { DotCorpusError } = require('./dotCorpora');
      const big = express.json({ limit: '16mb' });
      const sendDot = (res, e) => {
        if (e instanceof DotCorpusError || (e && typeof e.code === 'string' && Number.isInteger(e.status) && e.status >= 400 && e.status < 500))
          return res.status(e.status).json({ ok: false, error: e.code, detail: e.detail || null });
        return send(res, e);
      };
      const base = '/api/corpora/dot/editor/corpora';
      const actorOf = a => a.owner ? 'owner:' + a.id : a.editor_id;
      app.get(base, read, noStore, async (req, res) => {
        const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
        try { res.json({ ok: true, corpora: await dotCorpora.list(), task: task.meta() }); } catch (e) { sendDot(res, e); }
      });
      app.post(base, ed, json, noStore, async (req, res) => {
        const a = await editorFor(req, res, { mutating: true }); if (!a) return;
        try {
          const corpus = await dotCorpora.create(a.editor_id, req.body || {});
          audit('dot_corpus_created', a.id, { corpus_id: corpus.corpus_id, editor: a.id }, req.ip);
          res.json({ ok: true, corpus });
        } catch (e) { sendDot(res, e); }
      });
      app.patch(base + '/:id', ed, json, noStore, async (req, res) => {
        const a = await editorFor(req, res, { mutating: true }); if (!a) return;
        try { res.json({ ok: true, corpus: await dotCorpora.update(a.editor_id, req.params.id, req.body || {}) }); } catch (e) { sendDot(res, e); }
      });
      app.get(base + '/:id/materials', read, noStore, async (req, res) => {
        const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
        try { res.json({ ok: true, ...await dotCorpora.materials(req.params.id, { status: req.query.status || null, limit: req.query.limit, offset: req.query.offset }) }); } catch (e) { sendDot(res, e); }
      });
      app.post(base + '/:id/materials', ed, big, noStore, async (req, res) => {
        const a = await editorFor(req, res, { mutating: true }); if (!a) return;
        try {
          const r = await dotCorpora.addTexts(a.editor_id, req.params.id, req.body && req.body.materials);
          audit('dot_corpus_materials', a.id, { corpus_id: req.params.id, editor: a.id, ok: r.results.filter(x => x.ok && !x.existing).length }, req.ip);
          res.json({ ok: true, ...r });
        } catch (e) { sendDot(res, e); }
      });
      // The learning ZIP (as for the Mediatheque); its description travels in ?meta=<URL-encoded JSON>.
      app.post(base + '/:id/archive', ed, noStore, editorFirst, express.raw({ type: 'application/zip', limit: '512mb' }), async (req, res) => {
        const a = req.mqEditor;
        try {
          let meta = {};
          try { meta = req.query.meta ? JSON.parse(String(req.query.meta)) : {}; } catch (_) { throw new DotCorpusError('DOT_CORPUS_INPUT_INVALID', 400, { field: 'meta' }); }
          const r = await dotCorpora.addArchive(a.editor_id, req.params.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), meta || {});
          audit('dot_corpus_archive', a.id, { corpus_id: req.params.id, editor: a.id, material_id: r.result.material_id }, req.ip);
          res.json({ ok: true, ...r });
        } catch (e) { sendDot(res, e); }
      });
      for (const action of ['hide', 'unhide']) {
        app.post(base + '/:id/materials/' + action, ed, json, noStore, async (req, res) => {
          const a = await editorFor(req, res, { mutating: true }); if (!a) return;
          try { res.json({ ok: true, ...await dotCorpora.setMaterials(actorOf(a), req.params.id, action, req.body && req.body.material_ids) }); } catch (e) { sendDot(res, e); }
        });
      }
      // Cover image (png/jpeg/webp up to 512 KB); colour and emoji go with PATCH { cover: { color, emoji } }.
      const imageBody = express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '600kb' });
      app.post(base + '/:id/cover', ed, noStore, editorFirst, imageBody, async (req, res) => {
        try { res.json({ ok: true, corpus: await dotCorpora.setCoverImage(req.mqEditor.editor_id, req.params.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.get('content-type')) }); }
        catch (e) { sendDot(res, e); }
      });
      app.get(base + '/:id/journal', read, noStore, async (req, res) => {
        const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
        try { res.json({ ok: true, events: await dotCorpora.journal(req.params.id, req.query.limit) }); } catch (e) { sendDot(res, e); }
      });

      // ---- owner (session + CSRF): everything dot may do, plus delete and restore (owner decision V5) ----
      const own = '/api/corpora/dot/owner/corpora';
      app.get(own, read, noStore, async (req, res) => {
        const o = await ownerFor(req, res); if (!o) return;
        try { res.json({ ok: true, corpora: await dotCorpora.list({ includeDeleted: true }) }); } catch (e) { sendDot(res, e); }
      });
      app.get(own + '/:id/materials', read, noStore, async (req, res) => {
        const o = await ownerFor(req, res); if (!o) return;
        try { res.json({ ok: true, ...await dotCorpora.materials(req.params.id, { status: req.query.status || null, limit: req.query.limit, offset: req.query.offset, owner: true }) }); } catch (e) { sendDot(res, e); }
      });
      app.patch(own + '/:id', write, json, noStore, async (req, res) => {
        const o = await ownerFor(req, res, { mutating: true }); if (!o) return;
        try { res.json({ ok: true, corpus: await dotCorpora.update('owner:' + o.id, req.params.id, req.body || {}, { owner: true }) }); } catch (e) { sendDot(res, e); }
      });
      for (const action of ['hide', 'unhide', 'delete', 'restore']) {
        app.post(own + '/:id/materials/' + action, write, json, noStore, async (req, res) => {
          const o = await ownerFor(req, res, { mutating: true }); if (!o) return;
          try {
            const r = await dotCorpora.setMaterials('owner:' + o.id, req.params.id, action, req.body && req.body.material_ids, { owner: true });
            audit('dot_corpus_material_' + action, o.id, { corpus_id: req.params.id, count: r.changed.length }, req.ip);
            res.json({ ok: true, ...r });
          } catch (e) { sendDot(res, e); }
        });
      }
      app.post(own + '/:id/delete', write, json, noStore, async (req, res) => {
        const o = await ownerFor(req, res, { mutating: true }); if (!o) return;
        try { const corpus = await dotCorpora.deleteCorpus('owner:' + o.id, req.params.id); audit('dot_corpus_deleted', o.id, { corpus_id: req.params.id }, req.ip); res.json({ ok: true, corpus }); } catch (e) { sendDot(res, e); }
      });
      app.post(own + '/:id/restore', write, json, noStore, async (req, res) => {
        const o = await ownerFor(req, res, { mutating: true }); if (!o) return;
        try { const corpus = await dotCorpora.restoreCorpus('owner:' + o.id, req.params.id); audit('dot_corpus_restored', o.id, { corpus_id: req.params.id }, req.ip); res.json({ ok: true, corpus }); } catch (e) { sendDot(res, e); }
      });
      app.post(own + '/:id/cover', write, noStore, async (req, res, next) => { const o = await ownerFor(req, res, { mutating: true }); if (o) { req.dotOwner = o; next(); } },
        express.raw({ type: ['image/png', 'image/jpeg', 'image/webp'], limit: '600kb' }), async (req, res) => {
          try { res.json({ ok: true, corpus: await dotCorpora.setCoverImage('owner:' + req.dotOwner.id, req.params.id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.get('content-type')) }); }
          catch (e) { sendDot(res, e); }
        });
      // ---- public: search across every live dot corpus, and cover files (same origin, immutable by hash) ----
      app.get('/api/dot-corpora/search', read, async (req, res) => {
        try {
          const q = String(req.query.q || '').slice(0, 200);
          res.set('Cache-Control', 'public, max-age=30');
          res.json({ ok: true, ...await dotCorpora.search(q, { limit: req.query.limit }) });
        } catch (e) { sendDot(res, e); }
      });
      if (dotCoversDir) {
        const path = require('node:path');
        const types = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' };
        app.get('/api/dot-corpora/covers/:file', read, (req, res) => {
          const m = /^([a-f0-9]{40})\.(png|jpg|webp)$/.exec(String(req.params.file || ''));
          if (!m) return res.status(404).json({ ok: false, error: 'NOT_FOUND' });
          res.sendFile(path.join(dotCoversDir, req.params.file), { headers: { 'Content-Type': types[m[2]], 'Cache-Control': 'public, max-age=31536000, immutable',
            'X-Content-Type-Options': 'nosniff', 'Cross-Origin-Resource-Policy': 'same-origin' } }, err => { if (err && !res.headersSent) res.status(404).json({ ok: false, error: 'NOT_FOUND' }); });
        });
      }
      app.get(own + '/:id/journal', read, noStore, async (req, res) => {
        const o = await ownerFor(req, res); if (!o) return;
        try { res.json({ ok: true, events: await dotCorpora.journal(req.params.id, req.query.limit) }); } catch (e) { sendDot(res, e); }
      });
    }
    if (yaelCatalog) {
      // YAEL trainer v2 (docs/planning/YAEL_TRAINER_V2.md): dot authors exams of the «Подготовка к YAEL» corpus.
      // PUT replaces an exam by slug (old attempts stay on their frozen version); dot may hide, never delete.
      const yb = '/api/corpora/dot/editor/yael/exams';
      const yjson = express.json({ limit: '1mb' });
      const ysend = (res, e) => (e && /^YAEL_/.test(e.code || '') && Number.isInteger(e.status))
        ? res.status(e.status).json({ ok: false, error: e.code, detail: e.detail || null }) : send(res, e);
      const cat = () => { const c = yaelCatalog(); if (!c) throw Object.assign(new Error('YAEL_UNAVAILABLE'), { status: 503, code: 'YAEL_UNAVAILABLE' }); return c; };
      app.get(yb, read, noStore, async (req, res) => {
        const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
        try { res.json({ ok: true, exams: await cat().list({ includeHidden: true }), format: '/api/corpora/dot/editor/yael/format' }); } catch (e) { ysend(res, e); }
      });
      app.get(yb + '/:slug', read, noStore, async (req, res) => {
        const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
        try { const { meta, bank } = await cat().get(req.params.slug, { includeHidden: true }); res.json({ ok: true, exam: meta, bank }); } catch (e) { ysend(res, e); }
      });
      app.put(yb, ed, yjson, noStore, async (req, res) => {
        const a = await editorFor(req, res, { mutating: true }); if (!a) return;
        try {
          const exam = await cat().upsert(a.editor_id, req.body || {});
          audit('yael_exam_upserted', a.id, { slug: exam.slug, editor: a.id, items: exam.item_count }, req.ip);
          // Skills outside the registry still work, but a mistake on them cannot lead to a lesson.
          const { skillCode } = require('../yael-staging/skills.cjs');
          const warnings = [];
          (req.body.sections || []).forEach((sec, si) => (sec.items || []).forEach((q, qi) => {
            const field = 'sections[' + si + '].items[' + qi + '].skill';
            if (q.skill == null) warnings.push({ field, text: 'Задание без навыка: ошибка в нём не поведёт в урок по теме. Укажите код из справочника.' });
            else if (!skillCode(q.skill)) warnings.push({ field, text: 'Навык не из справочника — укажите код (yael-staging/skills.cjs) или предложите владельцу новый.' });
          }));
          const { glossGaps, normalizeExam, stripNiqqud } = require('../yael-staging/exams.cjs');
          const gapWords = [...new Set(glossGaps(normalizeExam(req.body).bank).map(g => stripNiqqud(g.word)))];
          if (gapWords.length) warnings.push({ field: 'glossary', text: 'Нет перевода в контексте для ' + gapWords.length + ' слов: ' + gapWords.slice(0, 40).join(', ') + (gapWords.length > 40 ? ' …' : '') + '. Добавьте их в glossary экзамена.' });
          res.json({ ok: true, exam, url: '/yael#exam=' + exam.slug, warnings });
        } catch (e) { ysend(res, e); }
      });
      app.post(yb + '/:slug/:action(hide|unhide)', ed, noStore, async (req, res) => {
        const a = await editorFor(req, res, { mutating: true }); if (!a) return;
        try { res.json({ ok: true, exam: await cat().setStatus(req.params.slug, req.params.action === 'hide' ? 'hidden' : 'live') }); } catch (e) { ysend(res, e); }
      });
      // Lessons v2.1 (docs/planning/YAEL_LESSONS_V2.md §5–§6): dot writes «уроки-шпаргалки» as drafts. A draft is
      // live only after an independent review (another editor, or the owner in the trainer) approves that exact
      // version and the quality lint has no errors; the live lesson stays as it is meanwhile. dot never deletes.
      if (yaelLessons) {
        const lb = '/api/corpora/dot/editor/yael/lessons';
        const les = () => { const c = yaelLessons(); if (!c) throw Object.assign(new Error('YAEL_UNAVAILABLE'), { status: 503, code: 'YAEL_UNAVAILABLE' }); return c; };
        app.get(lb, read, noStore, async (req, res) => {
          const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
          try { res.json({ ok: true, lessons: await les().list({ editor: true }), format: 'docs/planning/YAEL_LESSONS_V2.md#5' }); } catch (e) { ysend(res, e); }
        });
        app.get(lb + '/:slug', read, noStore, async (req, res) => {
          const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
          try {
            const L = les(), live = await L.get(req.params.slug, { includeHidden: true, raw: true }).catch(() => null);
            const draft = await L.get(req.params.slug, { draft: true, raw: true }).catch(() => null);
            if (!live && !draft) return res.status(404).json({ ok: false, error: 'YAEL_LESSON_NOT_FOUND' });
            const lint = draft ? (await L.validate(draft.data)).lint : null;
            res.json({ ok: true, live, draft: draft ? { ...draft, lint, preview: '/yael#draft=' + req.params.slug } : null });
          } catch (e) { ysend(res, e); }
        });
        app.post(lb + '/validate', ed, yjson, noStore, async (req, res) => {
          const a = await editorFor(req, res, { ownerMay: true }); if (!a) return;
          try { res.json({ ok: true, ...(await les().validate(req.body || {})) }); } catch (e) { ysend(res, e); }
        });
        app.put(lb, ed, yjson, noStore, async (req, res) => {
          const a = await editorFor(req, res, { mutating: true }); if (!a) return;
          try {
            const r = await les().saveDraft(a.editor_id, req.body || {});
            audit('yael_lesson_draft_saved', a.id, { slug: r.lesson.slug, editor: a.id, version: r.lesson.version, errors: r.lint.errors.length }, req.ip);
            res.json({ ok: true, ...r, preview: '/yael#draft=' + r.lesson.slug, next: r.lint.ok ? 'review' : 'fix_lint' });
          } catch (e) { ysend(res, e); }
        });
        app.post(lb + '/:slug/review', ed, yjson, noStore, async (req, res) => {
          const a = await editorFor(req, res, { mutating: true }); if (!a) return;
          try {
            const review = await les().review(a.editor_id, req.params.slug, req.body || {});
            audit('yael_lesson_reviewed', a.id, { slug: req.params.slug, editor: a.id, verdict: review.verdict, version: review.version }, req.ip);
            res.json({ ok: true, review });
          } catch (e) { ysend(res, e); }
        });
        app.post(lb + '/:slug/publish', ed, noStore, async (req, res) => {
          const a = await editorFor(req, res, { mutating: true }); if (!a) return;
          try {
            const lesson = await les().publish(a.editor_id, req.params.slug);
            audit('yael_lesson_published', a.id, { slug: lesson.slug, editor: a.id, version: lesson.version }, req.ip);
            res.json({ ok: true, lesson, url: '/yael#lesson=' + lesson.slug });
          } catch (e) { ysend(res, e); }
        });
        app.post(lb + '/:slug/discard', ed, noStore, async (req, res) => {
          const a = await editorFor(req, res, { mutating: true }); if (!a) return;
          try { res.json({ ok: true, ...(await les().discardDraft(req.params.slug)) }); } catch (e) { ysend(res, e); }
        });
        app.post(lb + '/:slug/:action(hide|unhide)', ed, noStore, async (req, res) => {
          const a = await editorFor(req, res, { mutating: true }); if (!a) return;
          try { res.json({ ok: true, lesson: await les().setStatus(req.params.slug, req.params.action === 'hide' ? 'hidden' : 'live') }); } catch (e) { ysend(res, e); }
        });
      }
    }
    if (corrections) {
      // dot-editor corrections (spec 2026-12-01-dot-corrections §6.1–§6.2): a batch goes live at once and is journaled.
      // The audit file of a day can hold a few hundred rows, hence the larger body limit.
      const bigJson = express.json({ limit: '2mb' });
      const sendCoded = (res, e) => {
        if (!(e instanceof MediaQueueError) && e && typeof e.code === 'string' && Number.isInteger(e.status) && e.status >= 400 && e.status < 500)
          return res.status(e.status).json({ ok: false, error: e.code });
        return send(res, e);
      };
      const idem = req => req.get('idempotency-key') || (req.body && req.body.idempotency_key) || null;
      app.post('/api/media-queue/editor/corrections', ed, bigJson, noStore, async (req, res) => {
        const actor = await editorFor(req, res, { mutating: true }); if (!actor) return;
        try {
          const r = await corrections.apply(req.body, { editorId: actor.editor_id, idempotencyKey: idem(req) });
          audit('media_corrections_applied', actor.id, { batch_id: r.batch_id, applied: r.applied, rejected: r.rejected, editor: actor.id }, req.ip);
          res.json({ ok: true, ...r });
        } catch (e) { sendCoded(res, e); }
      });
      app.get('/api/media-queue/editor/corrections', read, noStore, async (req, res) => {
        const actor = await editorFor(req, res, { ownerMay: true }); if (!actor) return;
        try { res.json({ ok: true, batches: await corrections.list({ limit: req.query.limit, batchId: req.query.batch || null, before: req.query.before || null }) }); } catch (e) { sendCoded(res, e); }
      });
      app.post('/api/media-queue/editor/corrections/rollback', ed, json, noStore, async (req, res) => {
        const actor = await editorFor(req, res, { mutating: true }); if (!actor) return;
        try {
          const r = await corrections.rollback(req.body, { editorId: actor.editor_id, idempotencyKey: idem(req) });
          audit('media_corrections_rolled_back', actor.id, { batch_id: r.batch_id, of: r.rolled_back_of, applied: r.applied, editor: actor.id }, req.ip);
          res.json({ ok: true, ...r });
        } catch (e) { sendCoded(res, e); }
      });
      // Live corpora (spec 2026-12-01-live-corpora §3–§5): dot corrects the engineering atlases and Ben-Yehuda works
      // with its key; one route set per corpus, the same request shape.
      const meta = (req, actor) => ({ idempotencyKey: idem(req) || '', actorLabel: 'editor:' + actor.editor_id, source: 'dot' });
      for (const [corpus, api] of [['atlas', atlasCorrections], ['benyehuda', benyehudaCorrections], ['personal', personalCorrections]]) {
        if (!api) continue;
        // Personal materials (phase 4): dot reads the owner's cloud copies to find the rows it corrects.
        if (typeof api.texts === 'function') {
          app.get('/api/corpora/' + corpus + '/editor/texts', read, noStore, async (req, res) => {
            const actor = await editorFor(req, res, { ownerMay: true }); if (!actor) return;
            try { res.json({ ok: true, texts: await api.texts({ q: req.query.q, limit: req.query.limit }) }); } catch (e) { sendCoded(res, e); }
          });
          app.get('/api/corpora/' + corpus + '/editor/texts/:key', read, noStore, async (req, res) => {
            const actor = await editorFor(req, res, { ownerMay: true }); if (!actor) return;
            try { const t = await api.text(req.params.key); if (!t) return res.status(404).json({ ok: false, error: 'PERSONAL_TEXT_NOT_FOUND' }); res.json({ ok: true, text: t }); }
            catch (e) { sendCoded(res, e); }
          });
        }
        app.post('/api/corpora/' + corpus + '/editor/corrections', ed, bigJson, noStore, async (req, res) => {
          const actor = await editorFor(req, res, { mutating: true }); if (!actor) return;
          try {
            const r = await api.apply({ id: String(actor.editor_id), kind: 'editor' }, req.body, meta(req, actor));
            audit(corpus + '_corrections_applied', actor.id, { batch_id: r.batch_id, applied: r.applied, rejected: r.rejected, editor: actor.id }, req.ip);
            res.json({ ok: true, ...r });
          } catch (e) { sendCoded(res, e); }
        });
        app.get('/api/corpora/' + corpus + '/editor/corrections', read, noStore, async (req, res) => {
          const actor = await editorFor(req, res, { ownerMay: true }); if (!actor) return;
          try { res.json({ ok: true, batches: await api.list({ limit: req.query.limit }) }); } catch (e) { sendCoded(res, e); }
        });
        app.post('/api/corpora/' + corpus + '/editor/corrections/rollback', ed, json, noStore, async (req, res) => {
          const actor = await editorFor(req, res, { mutating: true }); if (!actor) return;
          try {
            const b = req.body || {};
            const ref = b.batchId ? { batchId: String(b.batchId) } : b.correctionId ? { correctionId: String(b.correctionId) } : null;
            if (!ref) return res.status(400).json({ ok: false, error: 'PUBLICATION_INPUT_INVALID' });
            const r = await api.rollback({ id: String(actor.editor_id), kind: 'editor' }, ref, meta(req, actor));
            audit(corpus + '_corrections_rolled_back', actor.id, { batch_id: r.batch_id, of: r.rolled_back_of, applied: r.applied, editor: actor.id }, req.ip);
            res.json({ ok: true, ...r });
          } catch (e) { sendCoded(res, e); }
        });
      }
      // The owner's «Откатить» on the journal: an owner session with CSRF and same origin.
      app.post('/api/media-queue/corrections/rollback', write, json, noStore, async (req, res) => {
        const owner = await ownerFor(req, res, { mutating: true }); if (!owner) return;
        try {
          const r = await corrections.rollback(req.body, { idempotencyKey: idem(req) });
          audit('media_corrections_rolled_back', owner.id, { batch_id: r.batch_id, of: r.rolled_back_of, applied: r.applied }, req.ip);
          res.json({ ok: true, ...r });
        } catch (e) { sendCoded(res, e); }
      });
    }
    app.post('/api/media-queue/jobs/:id/withdraw', write, json, noStore, async (req, res) => {
      const owner = await ownerFor(req, res, { mutating: true }); if (!owner) return;
      try {
        const job = await dailyPublisher.withdraw(req.params.id);
        audit('media_job_withdrawn', owner.id, { job_id: job.job_id }, req.ip);
        res.json({ ok: true, job });
      } catch (e) { send(res, e); }
    });
  }

  // ---- home PC (relay key only) ----
  app.post('/api/media-queue/worker/lease', worker, json, noStore, async (req, res) => {
    const k = await workerFor(req, res); if (!k) return;
    try { res.json({ ok: true, job: await queue.lease(k.key_id, { ytdlpVersion: req.body && req.body.ytdlp_version, preflightVersion: req.body && req.body.asr_preflight_version }) }); } catch (e) { send(res, e); }
  });
  app.post('/api/media-queue/worker/jobs/:id/step', worker, json, noStore, async (req, res) => {
    const k = await workerFor(req, res); if (!k) return;
    try { res.json({ ok: true, job: await queue.step(req.params.id, k.key_id, req.body || {}) }); } catch (e) { send(res, e); }
  });
  app.post('/api/media-queue/worker/jobs/:id/fail', worker, json, noStore, async (req, res) => {
    const k = await workerFor(req, res); if (!k) return;
    try { res.json({ ok: true, job: await queue.fail(req.params.id, k.key_id, req.body || {}) }); } catch (e) { send(res, e); }
  });
  app.put('/api/media-queue/worker/jobs/:id/asr-zip', worker, express.raw({ type: 'application/zip', limit: '50mb' }), noStore, async (req, res) => {
    const k = await workerFor(req, res); if (!k) return;
    try {
      const job = await queue.acceptAsrZip(req.params.id, k.key_id, Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), req.get('x-media-queue-lease-until'), req.get('x-media-queue-preflight'));
      audit('media_job_asr_ready', null, { job_id: job.job_id, relay_key: k.key_id, bytes: job.asr_zip_bytes }, req.ip);
      res.json({ ok: true, job });
    } catch (e) { send(res, e); }
  });
}

module.exports = { mountMediaQueueRoutes };
