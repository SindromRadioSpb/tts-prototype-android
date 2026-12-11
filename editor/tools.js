'use strict';
// The tools of /mcp/editor (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 3): the owner's assistant
// does dot's editorial work through them. Each tool is a thin wrapper over the same service call the editor's REST
// route makes (the route is named beside it), acting as the connection's own news editor (editor/identity.js).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const INSTRUCTION_FILE = path.join(__dirname, 'instruction.md');
function workflowInstruction() {
  const text = fs.readFileSync(INSTRUCTION_FILE, 'utf8');
  return { version: crypto.createHash('sha256').update(text).digest('hex').slice(0, 12), text };
}

const str = (max, description) => ({ type: 'string', maxLength: max, ...(description ? { description } : {}) });
const obj = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const correctionBatch = obj({
  batch: { type: 'object', description: '{ label, reason } — shown in the journal.' },
  targets: { type: 'array', maxItems: 200, items: { type: 'object' }, description: 'As in the instruction: each target with its changes ({ order_index?, field, expected, replacement, defect? }).' },
  idempotency_key: str(120, 'The same key (or the same JSON) never applies twice.') }, ['targets']);
const rollbackRef = obj({ batchId: str(120), correctionId: str(120) });

const TOOLS = [
  { name: 'editor_status', description: 'Call this first. What waits for you as a LinguistPro editor: the next News edition, the owner\'s open orders, card titles waiting for a translation, the next Mediatheque video and untranslated video candidates, and the version of your instruction (re-read it with editor_instructions when the version changes).',
    inputSchema: obj({}) },
  { name: 'editor_instructions', description: 'Your instruction. topic "workflow": how you work through these tools (read it before your first job and whenever editor_status shows a new version). "news" and "media": the content rules for News and the Mediatheque (what to translate and how, what never to change); their parts about ZIP files and build-pack.js do not concern you — the server does that.',
    inputSchema: obj({ topic: { type: 'string', enum: ['workflow', 'news', 'media'] } }, ['topic']) },
  { name: 'news_orders_list', description: 'The owner\'s News orders (an article to turn into a study material). status: open (default), taken, done, failed, expired.',
    inputSchema: obj({ status: { type: 'string', enum: ['open', 'taken', 'done', 'failed', 'expired'] } }) },
  { name: 'news_fail_order', description: 'Refuse an owner\'s News order you cannot do, with the reason in Russian; the owner sees it at the article. Never skip an order silently.',
    inputSchema: obj({ order_id: str(80), reason: str(500) }, ['order_id', 'reason']) },
  { name: 'news_card_translations_next', description: 'News cards (title, subtitle, lead in Hebrew) still without a Russian translation, up to limit (at most 50). Only fields without a translation of their current text are given.',
    inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 50 } }) },
  { name: 'news_card_translations_submit', description: 'Publish Russian translations of card fields: items [{ item_key, fields: { title|subtitle|lead: { source: "<the exact Hebrew>", translation: "<Russian>", expected?: "<current Russian, to replace a published one>" } } }]. Per field the answer says published, already_translated, source_changed or not_found.',
    inputSchema: obj({ items: { type: 'array', maxItems: 50, items: { type: 'object' } } }, ['items']) },
  { name: 'news_corrections_submit', description: 'Correct published News articles and the Day overview at once (live on the site, journaled, the owner can roll back): the batch format of the "news" instruction, section «Правки». Answer: applied, rejected and a code per change.',
    inputSchema: correctionBatch },
  { name: 'news_corrections_journal', description: 'The journal of News correction batches (newest first).',
    inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 100 } }) },
  { name: 'news_corrections_rollback', description: 'Roll back a News correction batch (batchId) or one correction (correctionId) — only when the owner asks.',
    inputSchema: rollbackRef },
  { name: 'media_corrections_submit', description: 'Correct published Mediatheque lessons (and other public corpora rows the "media" instruction names) at once: the batch format of the "media" instruction, section «Правки опубликованных уроков».',
    inputSchema: correctionBatch },
  { name: 'media_corrections_journal', description: 'The journal of Mediatheque correction batches; batch narrows to one.',
    inputSchema: obj({ limit: { type: 'integer', minimum: 1, maximum: 100 }, batch: str(120) }) },
  { name: 'media_corrections_rollback', description: 'Roll back a Mediatheque correction batch (batchId) or one correction (correctionId) — only when the owner asks.',
    inputSchema: rollbackRef },
  { name: 'media_candidates', description: 'Video candidates from the owner\'s YouTube channels and today\'s quota of your own picks.',
    inputSchema: obj({}) },
  { name: 'media_candidates_submit', description: 'Translate candidate titles (translations [{ video_id, title_ru }]), write the Russian «О чём видео» (previews, as in the "media" instruction) and pick videos for the queue (picks: video ids, at most quota.left and 5). Send picks: [] to only translate.',
    inputSchema: obj({ translations: { type: 'array', maxItems: 100, items: { type: 'object' } }, previews: { type: 'array', maxItems: 100, items: { type: 'object' } },
      picks: { type: 'array', maxItems: 5, items: str(20) } }) },
];
const READ_ONLY = new Set(['editor_status', 'editor_instructions', 'news_orders_list', 'news_card_translations_next', 'news_corrections_journal', 'media_corrections_journal', 'media_candidates']);
const DESTRUCTIVE = new Set(['news_fail_order', 'news_corrections_submit', 'news_corrections_rollback', 'media_corrections_submit', 'media_corrections_rollback']);
for (const t of TOOLS) t.annotations = { readOnlyHint: READ_ONLY.has(t.name), destructiveHint: DESTRUCTIVE.has(t.name), openWorldHint: false };
const PHASE_A_TOOLS = TOOLS.map(t => t.name);

const err = (error, extra = {}) => ({ ok: false, error, ...extra });
const refOf = a => (a.batchId ? { batchId: String(a.batchId) } : a.correctionId ? { correctionId: String(a.correctionId) } : null);

// deps: harvester, orders, cardTranslations, newsRepo, queue, channels, candidateRound(actor, body),
// mediaCorrections, newsTask { meta(), text() }, mediaTask { meta(), text() }, audit(type, actorId, detail)?.
function createEditorTools(deps) {
  const d = deps;
  // The REST routes' audit events for writes to public content (review I2), with the batch they made.
  const audit = (type, actor, detail) => { try { (d.audit || (() => {}))(type, actor.id, { ...detail, editor: actor.id }); } catch (_) {} };
  const batchAudit = (type, actor, r) => { audit(type, actor, { batch_id: r && r.batch_id, applied: r && r.applied, rejected: r && r.rejected }); return r; };
  const handlers = {
    async editor_status() {
      const [edition, open, cards, job, cands] = await Promise.all([d.harvester.nextEdition(), d.orders.list({ status: 'open' }),
        d.cardTranslations.next(50), d.queue.nextForDot(), d.channels.candidates()]);
      return { ok: true,
        news: { edition: edition ? { edition_id: edition.edition_id, slot: edition.slot, retry: !!edition.retry } : null,
          orders_open: (open || []).length, card_translations_waiting: (cards || []).length },
        media: { job: job ? { job_id: job.job_id, title: job.title, duration_sec: job.duration_sec, retry: !!job.retry } : null,
          candidates_untranslated: (cands || []).filter(c => !c.title_ru).length },
        instruction: { version: workflowInstruction().version, news: d.newsTask.meta().version, media: d.mediaTask.meta().version } };
    },
    async editor_instructions(actor, a) {
      if (a.topic === 'workflow') return { ok: true, ...workflowInstruction() };
      const task = a.topic === 'news' ? d.newsTask : a.topic === 'media' ? d.mediaTask : null;
      if (!task) return err('TOPIC_UNKNOWN');
      return { ok: true, version: task.meta().version, updated: task.meta().updated, text: task.text() };
    },
    // news/newsRoutes.js GET /api/news/editor/orders, POST …/orders/:id/fail
    async news_orders_list(actor, a) { return { ok: true, orders: await d.orders.list({ status: a.status || 'open' }) }; },
    async news_fail_order(actor, a) { return { ok: true, order: await d.orders.fail(actor, String(a.order_id || ''), a.reason) }; },
    // news/newsRoutes.js /api/news/editor/card-translations
    async news_card_translations_next(actor, a) {
      const items = await d.cardTranslations.next(a.limit == null ? 25 : a.limit);
      return items ? { ok: true, items } : err('CARD_TRANSLATIONS_LIMIT_INVALID');
    },
    async news_card_translations_submit(actor, a) {
      const items = await d.cardTranslations.submit({ items: a.items });
      if (!items) return err('CARD_TRANSLATIONS_INVALID');
      const published = items.reduce((n, i) => n + Object.values(i.fields || {}).filter(x => x === 'published').length, 0);
      if (published) audit('news_card_translations_published', actor, { published });
      return { ok: true, published, items };
    },
    // news/newsRoutes.js /api/news/editor/corrections — the journal names the connection's editor; source stays "dot",
    // the class of editorial corrections the journal already shows.
    async news_corrections_submit(actor, a) {
      const { idempotency_key, ...body } = a;
      return { ok: true, ...batchAudit('news_corrections_applied', actor, await d.newsRepo.applyCorrections(actor, body, { idempotencyKey: String(idempotency_key || '').slice(0, 120), actorLabel: 'editor:' + actor.editor_id, source: 'dot' })) };
    },
    async news_corrections_journal(actor, a) { return { ok: true, batches: await d.newsRepo.listCorrections({ limit: a.limit }) }; },
    async news_corrections_rollback(actor, a) {
      const ref = refOf(a); if (!ref) return err('PUBLICATION_INPUT_INVALID');
      return { ok: true, ...batchAudit('news_corrections_rolled_back', actor, await d.newsRepo.rollbackCorrections(actor, ref, { idempotencyKey: '', actorLabel: 'editor:' + actor.editor_id, source: 'dot' })) };
    },
    // mediaqueue/mediaQueueRoutes.js /api/media-queue/editor/corrections
    async media_corrections_submit(actor, a) {
      const { idempotency_key, ...body } = a;
      // Media corrections run as the owner, so a bare key would be shared with dot's: the connector's key is its editor's.
      const key = idempotency_key ? actor.editor_id + ':' + String(idempotency_key).slice(0, 120) : null;
      return { ok: true, ...batchAudit('media_corrections_applied', actor, await d.mediaCorrections.apply(body, { editorId: actor.editor_id, idempotencyKey: key })) };
    },
    async media_corrections_journal(actor, a) { return { ok: true, batches: await d.mediaCorrections.list({ limit: a.limit, batchId: a.batch || null }) }; },
    async media_corrections_rollback(actor, a) {
      const ref = refOf(a); if (!ref) return err('PUBLICATION_INPUT_INVALID');
      return { ok: true, ...batchAudit('media_corrections_rolled_back', actor, await d.mediaCorrections.rollback(ref, { editorId: actor.editor_id, idempotencyKey: null })) };
    },
    // mediaqueue/mediaQueueRoutes.js /api/media-queue/editor/candidates
    async media_candidates() { return { ok: true, candidates: await d.channels.candidates(), quota: await d.queue.dotQuota() }; },
    async media_candidates_submit(actor, a) { return { ok: true, ...(await d.candidateRound(actor, a)) }; },
  };

  async function call(actor, name, args) {
    const h = Object.prototype.hasOwnProperty.call(handlers, name) ? handlers[name] : null;
    if (!h) return err('UNKNOWN_TOOL');
    try { return await h(actor, args && typeof args === 'object' ? args : {}); }
    catch (e) {
      // A service's own refusal (a coded 4xx) reaches the assistant with its code; anything else is the server's fault.
      const status = Number(e && e.status);
      if (e && typeof e.code === 'string' && status >= 400 && status < 500) return err(e.code, e.detail ? { detail: e.detail } : {});
      try { console.warn('[editor-mcp]', name, e && e.message); } catch (_) {}
      return err('SERVER_ERROR');
    }
  }
  return { TOOLS, call };
}

module.exports = { createEditorTools, TOOLS, PHASE_A_TOOLS, workflowInstruction };
