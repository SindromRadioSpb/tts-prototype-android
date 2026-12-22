'use strict';
// The tools of /mcp/editor (plan docs/superpowers/plans/2026-12-11-editor-connector.md, Task 3): the owner's assistant
// does dot's editorial work through them. Each tool is a thin wrapper over the same service call the editor's REST
// route makes (the route is named beside it), acting as the connection's own news editor (editor/identity.js).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const AdmZip = require('adm-zip');
const NewsDraft = require('./newsDraft');
const MediaJob = require('./mediaJob');
const { buildMediaArchive } = require('./mediaArchive');
// Codes of the archive itself (mediaqueue/dailyPublisher.js ARCHIVE_CODE): the archive is rebuilt after a fix; any
// other refusal (MEDIA_PUBLISH_RETRY, MEDIA_DAILY_DRAFT_BUSY) wants the very same archive again.
const MEDIA_ARCHIVE_CODE = /^(MATERIAL_|PACKAGE_|ZIP_|MANIFEST_|CANONICAL_|GRAPH_|PLAYBACK_SOURCE_INVALID|SOURCE_SNAPSHOT_INVALID)/;
const { buildPack } = require('../scripts/news/build-pack');
const CLOSE_AFTER_MS = 3600 * 1000;
// news_candidates answers stay near 200 KB in all: a page of candidates plus capped interests and reading.
const SIDE_BYTES = { candidates: 120 * 1024, interests: 40 * 1024, reading: 40 * 1024 };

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
// Phase B (Tasks 5–7): News editions and owner orders, worked in a server-side folder (editor/workspace.js).
const workId = { type: 'string', maxLength: 90, description: 'work_id from news_take_edition or news_take_order' };
TOOLS.push(
  { name: 'news_take_edition', description: 'Take the next News edition into your work. Until your first publish it is yours for about one hour: after that dot may be offered it again, so publish within the hour (and tell the owner if you cannot). Returns work_id and the table of contents — each article (draft) with its row count, a rework reason when it failed last time, and what is still to fill; plus how many «Обзор дня» items need a translation. Rows are read with news_read_article. Returns {edition:null} when no edition waits. Take it only when you will do it now.',
    inputSchema: obj({}) },
  { name: 'news_take_order', description: 'Take an owner\'s News order (from news_orders_list) into your work: the server prepares the article draft verbatim with its photos. Returns work_id and the table of contents. If it cannot be done, refuse it with news_fail_order.',
    inputSchema: obj({ order_id: str(80) }, ['order_id']) },
  { name: 'news_order_extras', description: 'Order drafts of up to 10 more articles of the taken edition (from news_candidates) that the owner will clearly want; each with note_ru — one line why. The drafts join the same work_id; translate them like the others. At most 50 per edition in all.',
    inputSchema: obj({ work_id: workId, items: { type: 'array', minItems: 1, maxItems: 10, items: obj({ item_key: str(40), note_ru: str(300) }, ['item_key', 'note_ru']) } }, ['work_id', 'items']) },
  { name: 'news_candidates', description: 'Articles of the taken edition that the automatic choice left out (candidates.json), the owner\'s interests (interests.md) and reading (reading.json) — for news_order_extras. Candidates come in pages: pass next_offset as offset for more.',
    inputSchema: obj({ work_id: workId, offset: { type: 'integer', minimum: 0 } }, ['work_id']) },
);
const draftName = { type: 'string', maxLength: 120, description: 'The draft as news_take_* listed it, e.g. ynet-0001.draft.json or rework/kan-0002.draft.json' };
TOOLS.push(
  { name: 'news_read_article', description: 'Read an article of your work: its fields to fill (title_ru, subtitle_ru when there is a Hebrew subtitle, summary_ru, sensitive, glossary…), its photos (caption_ru, alt_ru) and rows from..to (at most 100 at a time; i, p, he_plain and what is filled).',
    inputSchema: obj({ work_id: workId, draft: draftName, from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 } }, ['work_id', 'draft']) },
  { name: 'news_submit_article', description: 'Fill an article. rows: { from, to, items } — one item per row in order (at most 100): he_niqqud (the same words as he_plain), ru (the exact translation of the line), translit, translit_ru, optional en, and the «в контексте (ИИ)» layer of the row as glosses [{ gloss }] — exactly one per Hebrew word of he_niqqud — with optional mwe [{ from, to, gloss }]. fields: title_ru, subtitle_ru, summary_ru, sensitive { heavy, kinds }, glossary, abbreviations, entities, questions, story_title_ru, tags. photos: [{ index, caption_ru, alt_ru }]. Never send he_plain, p or Hebrew titles. Each refused row or field comes back in problems with a code (and the row\'s words for a gloss count mismatch); the rest is saved. Answer: what is still left.',
    inputSchema: obj({ work_id: workId, draft: draftName, fields: { type: 'object' }, photos: { type: 'array', maxItems: 40, items: { type: 'object' } },
      rows: obj({ from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 }, items: { type: 'array', maxItems: 100, items: { type: 'object' } } }, ['from', 'to', 'items']) }, ['work_id', 'draft']) },
  { name: 'news_drop_article', description: 'Drop an article of the edition that does not fit (an advert, empty, a duplicate) — with a short reason. Never for a topic you dislike.',
    inputSchema: obj({ work_id: workId, draft: draftName, reason: str(300) }, ['work_id', 'draft', 'reason']) },
  { name: 'news_read_overview', description: 'The «Обзор дня» items of the edition still to translate (title_ru, and subtitle_ru, lead_ru where the Hebrew exists); context_title_ru is the published title of the story — keep its terms. Up to 100 at a time: pass next_offset as offset for more.',
    inputSchema: obj({ work_id: workId }, ['work_id']) },
  { name: 'news_submit_overview', description: 'Translate «Обзор дня» items: items [{ item_key, title_ru, subtitle_ru?, lead_ru? }] — the exact translation, nothing else changes. excluded_items [{ item_key, reason: SOURCE_MISMATCH|SOURCE_DAMAGED, note }] only for a card whose source is proven broken (see the news instruction).',
    inputSchema: obj({ work_id: workId, items: { type: 'array', maxItems: 400, items: { type: 'object' } }, excluded_items: { type: 'array', maxItems: 50, items: { type: 'object' } } }, ['work_id', 'items']) },
);
TOOLS.push(
  { name: 'news_check', description: 'Check your work without publishing: each article (draft) with ok and its problems (from the same check the server runs at upload), what is still empty, and whether «Обзор дня» passes. Run it before news_publish.',
    inputSchema: obj({ work_id: workId }, ['work_id']) },
  { name: 'news_publish', description: 'Publish your work: the server builds the pack from the folder exactly like dot\'s build-pack and takes it in. Articles that fail the check are left out (reported in the receipt) and the rest are published. Answer: the receipt and links to the published articles. Publishing the same work again returns the same receipt. Tell the owner the result.',
    inputSchema: obj({ work_id: workId }, ['work_id']) },
);
// Phase C (Tasks 8–9): a Mediatheque video — the ASR segments of the home PC, one table row per segment.
TOOLS.push(
  { name: 'media_take_job', description: 'Take a Mediatheque video into your work (without job_id: the next one, owner\'s orders first). It is held for you for 4 hours (dot will not get it). Returns work_id, the job (YouTube url, title, channel, length), how many ASR segments there are, the VAD gaps (stretches the ASR skipped — never fill them with invented text) and the technical QC flags. Read segments with media_read_segments. For a mentor handoff, only a saved draft for this exact ASR is restored; use the returned work_id for this assignment.',
    inputSchema: obj({ job_id: { type: 'string', maxLength: 80 } }) },
  { name: 'media_read_segments', description: 'Read ASR segments from..to (at most 100 at a time): i, start_ms, end_ms, the ASR text, and your row if you already wrote one.',
    inputSchema: obj({ work_id: workId, from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 } }, ['work_id']) },
  { name: 'media_submit_rows', description: 'Write table rows for segments from..to — exactly one item per segment, in order (at most 100): he_plain (the segment\'s Hebrew, recognition errors corrected by sense, not retold), he_niqqud (the same words), translit, translit_ru, ru (the exact translation of the line), optional en, and the «в контексте (ИИ)» words of the row as glosses [{ gloss }] — exactly one per Hebrew word of he_niqqud — with optional mwe [{ from, to, gloss }]. { drop: true } for a segment without speech (music, noise). Timing is never yours: it stays the ASR\'s. Each refused row comes back in problems with a code; the rest is saved. If you receive a checkpoint conflict, reread the current segments before retrying.',
    inputSchema: obj({ work_id: workId, from: { type: 'integer', minimum: 0 }, to: { type: 'integer', minimum: 0 }, rows: { type: 'array', maxItems: 100, items: { type: 'object' } } }, ['work_id', 'from', 'to', 'rows']) },
  { name: 'media_set_quality', description: 'The honest limitations of the lesson for its quality report: quiet speech, mixed Hebrew/Arabic, places where the ASR is doubtful (up to 30 lines, each up to 300 characters). Replaces the previous list.',
    inputSchema: obj({ work_id: workId, limitations: { type: 'array', maxItems: 30, items: { type: 'string', maxLength: 300 } } }, ['work_id', 'limitations']) },
  { name: 'media_fail_job', description: 'Refuse a video you took when no lesson can be made of it (speech not in Hebrew, the ASR is unusable, music without speech) — with a short reason the owner will see. For mentor jobs, include your current work_id.',
    inputSchema: obj({ job_id: { type: 'string', maxLength: 80 }, reason: str(300), work_id: workId }, ['job_id', 'reason']) },
);
TOOLS.push(
  { name: 'media_publish', description: 'Publish the lesson: the server builds the learning archive from your rows (timing from the ASR, the YouTube link of the job, your «в контексте (ИИ)» words, the quality report) and releases it to the assigned collection or «Видео дня». If pending_review is true, report that it awaits owner approval and do not claim publication. Every segment needs a row or drop first. title_ru — the lesson\'s Russian title (else the video\'s). Answer: the material and its link. Publishing again returns the same material. Tell the owner the result.',
    inputSchema: obj({ work_id: workId, title_ru: { type: 'string', maxLength: 300 } }, ['work_id']) },
);
const READ_ONLY = new Set(['media_read_segments', 'news_check', 'news_read_article', 'news_read_overview', 'news_candidates', 'editor_status', 'editor_instructions', 'news_orders_list', 'news_card_translations_next', 'news_corrections_journal', 'media_corrections_journal', 'media_candidates']);
const DESTRUCTIVE = new Set(['media_fail_job', 'news_drop_article', 'news_fail_order', 'news_corrections_submit', 'news_corrections_rollback', 'media_corrections_submit', 'media_corrections_rollback']);
for (const t of TOOLS) t.annotations = { readOnlyHint: READ_ONLY.has(t.name), destructiveHint: DESTRUCTIVE.has(t.name), openWorldHint: false };
const PHASE_A_TOOLS = TOOLS.map(t => t.name);

const err = (error, extra = {}) => ({ ok: false, error, ...extra });
// Journals answer the last 10 batches unless asked for more: a phone chat reads them whole.
const JOURNAL_LIMIT = 10;
const refOf = a => (a.batchId ? { batchId: String(a.batchId) } : a.correctionId ? { correctionId: String(a.correctionId) } : null);

// deps: harvester, orders, cardTranslations, newsRepo, queue, channels, candidateRound(actor, body),
// mediaCorrections, newsTask { meta(), text() }, mediaTask { meta(), text() }, audit(type, actorId, detail)?,
// ws (editor/workspace.js).
function createEditorTools(deps) {
  const d = deps;
  // The REST routes' audit events for writes to public content (review I2), with the batch they made.
  const audit = (type, actor, detail) => { try { (d.audit || (() => {}))(type, actor.id, { ...detail, editor: actor.id }); } catch (_) {} };
  const batchAudit = (type, actor, r) => { audit(type, actor, { batch_id: r && r.batch_id, applied: r && r.applied, rejected: r && r.rejected }); return r; };
  const readJsonIn = (dir, name, max = 200 * 1024) => {
    const f = path.join(dir, name);
    if (!fs.existsSync(f)) return null;
    const text = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
    if (/\.json$/.test(name)) { try { const v = JSON.parse(text); return Buffer.byteLength(text) > max ? { truncated: true } : v; } catch (_) { return null; } }
    return text.slice(0, max);
  };
  // The table of contents of a work folder: drafts with what is left, and the «Обзор дня» items still to translate.
  function toc(editorId, work_id) {
    const dir = d.ws.dir(editorId, work_id);
    const ov = readJsonIn(dir, 'overview.json');
    const items = ov && Array.isArray(ov.stories) ? ov.stories.flatMap(st => (st && st.items) || []) : [];
    return { work_id, articles: d.ws.drafts(dir), overview_to_translate: items.filter(it => it && (!it.title_ru || it.changed === true)).length,
      candidates: (readJsonIn(dir, 'candidates.json') || []).length || 0 };
  }
  const workDir = (actor, a) => d.ws.dir(actor.editor_id, String(a.work_id || ''));
  // A draft of the folder exactly as listed (no other path ever reaches the disk); its own folder holds its files.
  function draftAt(dir, name) {
    const listed = d.ws.drafts(dir).find(x => x.draft === String(name || ''));
    if (!listed) return null;
    const file = path.join(dir, ...listed.draft.split('/'));
    return { name: listed.draft, file, own: file.slice(0, -'.draft.json'.length) };
  }
  const writeJson = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(value)); fs.renameSync(tmp, file); };
  const loadJson = file => { try { return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')); } catch (_) { return null; } };
  const receiptFile = dir => path.join(dir, '.receipt.json');
  // A published folder keeps its receipt for an hour and takes no more changes.
  const openDir = (actor, a) => {
    const dir = workDir(actor, a);
    if (!dir) return { fail: err('WORK_NOT_FOUND') };
    return fs.existsSync(receiptFile(dir)) ? { fail: err('WORK_PUBLISHED') } : { dir };
  };
  const clock = () => (d.now ? d.now() : Date.now());
  // A media work folder: job.json, segments.json (ASR), rows.json (the assistant's rows by segment index), quality.json.
  function mediaAt(actor, a, { write = false } = {}) {
    const o = write ? openDir(actor, a) : { dir: workDir(actor, a) };
    if (o.fail) return o;
    const dir = o.dir;
    const meta = dir && d.ws.meta(dir);
    if (!meta || meta.kind !== 'media') return { fail: err('WORK_NOT_FOUND') };
    const seg = loadJson(path.join(dir, 'segments.json')) || {};
    return { dir, job: loadJson(path.join(dir, 'job.json')) || {}, segments: seg.segments || [], gaps: seg.gaps || [], audio: seg.audio || null,
      rows: loadJson(path.join(dir, 'rows.json')) || {}, quality: loadJson(path.join(dir, 'quality.json')) || { limitations: [] } };
  }
  // Serialize read/modify/write and archive creation for the same media job.
  const mediaLocks = new Map();
  function mediaLock(id, fn) {
    const previous = mediaLocks.get(id) || Promise.resolve();
    const current = previous.catch(() => {}).then(fn);
    mediaLocks.set(id, current);
    return current.finally(() => { if (mediaLocks.get(id) === current) mediaLocks.delete(id); });
  }
  function withMediaLock(actor, a, fn) {
    const m = mediaAt(actor, a);
    return m.fail || mediaLock(m.job.job_id, fn);
  }
  const isQuality = list => Array.isArray(list) && list.length <= 30
    && list.every(x => typeof x === 'string' && x.trim() && x.length <= 300);
  function checkpointRows(raw, total) {
    const rows = {};
    for (const [key, item] of Object.entries(raw || {})) {
      const idx = Number(key);
      if (!Number.isSafeInteger(idx) || idx < 0 || idx >= total || key !== String(idx)) continue;
      const { row, problems } = MediaJob.checkRow(item, idx);
      if (row && !problems.length) rows[idx] = row;
    }
    return rows;
  }
  async function refreshMediaState(actor, m) {
    const source = m.job.editor_asr_binding;
    if (!m.job.mentor_checkpoint) return;
    if (!source) throw Object.assign(new Error('MEDIA_MENTOR_EDITOR_STALE'), { code: 'MEDIA_MENTOR_EDITOR_STALE', status: 409 });
    const saved = await d.queue.readMentorCheckpoint(m.job.job_id, actor.editor_id, source);
    const valid = saved && saved.source_sha === source.asrSha;
    m.rows = valid ? checkpointRows(saved.rows, m.segments.length) : {};
    m.quality = valid && isQuality(saved.quality?.limitations) ? saved.quality : { limitations: [] };
    m.checkpointRevision = valid ? saved.revision ?? null : null;
  }
  function cacheMediaState(m) {
    writeJson(path.join(m.dir, 'rows.json'), m.rows);
    writeJson(path.join(m.dir, 'quality.json'), m.quality);
  }
  async function persistMediaState(actor, m) {
    if (m.job.editor_asr_binding && m.job.mentor_checkpoint) {
      await d.queue.saveMentorCheckpoint(m.job.job_id, actor.editor_id, m.job.editor_asr_binding,
        { rows: m.rows, quality: m.quality, expectedRevision: m.checkpointRevision });
    }
  }
  function mediaLeft(dir) {
    const seg = loadJson(path.join(dir, 'segments.json')) || {}, rows = loadJson(path.join(dir, 'rows.json')) || {};
    const done = Object.keys(rows).length;
    return { rows_done: done, rows_total: (seg.segments || []).length, dropped: Object.values(rows).filter(r => r && r.drop).length };
  }
  const later = d.later || (fn => { const t = setTimeout(fn, CLOSE_AFTER_MS); if (t.unref) t.unref(); });
  function articleAt(actor, a, { write = false } = {}) {
    const o = write ? openDir(actor, a) : { dir: workDir(actor, a) };
    if (o.fail) return o;
    const dir = o.dir; if (!dir) return { fail: err('WORK_NOT_FOUND') };
    const at = draftAt(dir, a.draft); if (!at) return { fail: err('DRAFT_NOT_FOUND') };
    const draft = loadJson(at.file); if (!draft) return { fail: err('DRAFT_UNREADABLE') };
    return { dir, at, draft, gloss: loadJson(path.join(at.own, NewsDraft.GLOSS_FILE)) };
  }
  const handlers = {
    async editor_status(actor) {
      const [edition, open, cards, job, cands] = await Promise.all([d.harvester.nextEdition(), d.orders.list({ status: 'open' }),
        d.cardTranslations.next(50), d.queue.nextForDot(actor.editor_id), d.channels.candidates()]);
      return { ok: true,
        news: { edition: edition ? { edition_id: edition.edition_id, slot: edition.slot, retry: !!edition.retry } : null,
          orders_open: (open || []).length, card_translations_waiting: (cards || []).length, your_work: d.ws ? d.ws.list(actor.editor_id) : [] },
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
    async news_fail_order(actor, a) {
      const id = String(a.order_id || '');
      try { return { ok: true, order: await d.orders.fail(actor, id, a.reason) }; }
      catch (e) {
        // The same refusal sent again (the phone lost the first answer) finds the order already refused.
        if (e && e.code === 'ORDER_CLOSED') { const o = await d.orders.get(id); if (o && o.status === 'failed') return { ok: true, already: true, order: o }; }
        throw e;
      }
    },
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
    async news_corrections_journal(actor, a) { return { ok: true, batches: await d.newsRepo.listCorrections({ limit: a.limit || JOURNAL_LIMIT }) }; },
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
    async media_corrections_journal(actor, a) { return { ok: true, batches: await d.mediaCorrections.list({ limit: a.limit || JOURNAL_LIMIT, batchId: a.batch || null }) }; },
    async media_corrections_rollback(actor, a) {
      const ref = refOf(a); if (!ref) return err('PUBLICATION_INPUT_INVALID');
      return { ok: true, ...batchAudit('media_corrections_rolled_back', actor, await d.mediaCorrections.rollback(ref, { editorId: actor.editor_id, idempotencyKey: null })) };
    },
    // mediaqueue/mediaQueueRoutes.js /api/media-queue/editor/candidates
    async media_candidates() { return { ok: true, candidates: await d.channels.candidates(), quota: await d.queue.dotQuota() }; },
    async media_candidates_submit(actor, a) { return { ok: true, ...(await d.candidateRound(actor, a)) }; },

    // news/newsRoutes.js GET …/editions/next + …/editions/:id/download (an editor's download leases the edition).
    async news_take_edition(actor) {
      const e = await d.harvester.nextEdition();
      if (!e) return { ok: true, edition: null, your_work: d.ws.list(actor.editor_id) };
      const file = await d.harvester.downloadEdition(e.edition_id, { lease: true });
      if (!file) return err('NEWS_NOT_FOUND');
      const { work_id, reopened } = d.ws.open(actor.editor_id, 'edition', e.edition_id, fs.readFileSync(file.path));
      audit('news_edition_taken', actor, { edition_id: e.edition_id });
      const orders = d.orders ? await d.orders.list({ status: 'open' }) : [];
      return { ok: true, edition: { edition_id: e.edition_id, slot: e.slot, retry: !!e.retry }, reopened, ...toc(actor.editor_id, work_id), orders_open: (orders || []).length };
    },
    // news/newsRoutes.js POST …/orders/:id/take
    async news_take_order(actor, a) {
      let o = null;
      try {
        o = await d.orders.take(actor, String(a.order_id || ''));
        const r = await d.harvester.orderForOwner(o, actor);
        await d.orders.setArchiveOrder(o.order_id, r.order_id);
        const { work_id, reopened } = d.ws.open(actor.editor_id, 'order', o.order_id, r.buffer);
        audit('news_owner_order_take', actor, { order_id: o.order_id, archive_order_id: r.order_id });
        return { ok: true, order_id: o.order_id, reopened, ...toc(actor.editor_id, work_id) };
      } catch (e) {
        if (o && e && e.code) await d.orders.noteError(o.order_id, e.code).catch(() => {});
        throw e;
      }
    },
    // news/newsRoutes.js POST …/editions/:id/extras
    async news_order_extras(actor, a) {
      if (!Array.isArray(a.items) || !a.items.length) return err('NOTE_REQUIRED');
      if (a.items.length > 10) return err('ORDER_TOO_LARGE');
      const o = openDir(actor, a);
      const m = o.dir && d.ws.meta(o.dir);
      if (!m || m.kind !== 'edition') return o.fail || err('WORK_NOT_FOUND');
      const r = await d.harvester.orderExtras(m.ref_id, a.items);
      d.ws.merge(actor.editor_id, a.work_id, r.buffer);
      audit('news_extras', actor, { edition_id: m.ref_id, items: (r.items || []).map(i => i.item_key) });
      return { ok: true, ...toc(actor.editor_id, a.work_id) };
    },
    async news_read_article(actor, a) {
      const x = articleAt(actor, a); if (x.fail) return x.fail;
      return { ok: true, draft: x.at.name, ...NewsDraft.readArticle(x.draft, x.gloss, { from: a.from, to: a.to }) };
    },
    async news_submit_article(actor, a) {
      const x = articleAt(actor, a, { write: true }); if (x.fail) return x.fail;
      const r = NewsDraft.applyArticle(x.draft, x.gloss, { fields: a.fields, photos: a.photos, rows: a.rows }, { label: actor.label });
      if (r.glossLayer) writeJson(path.join(x.at.own, NewsDraft.GLOSS_FILE), r.glossLayer);
      writeJson(x.at.file, r.draft);
      d.ws.keep(actor.editor_id, a.work_id);
      const left = d.ws.drafts(x.dir).find(y => y.draft === x.at.name);
      return { ok: true, problems: r.problems, left: left ? left.filled : null, row_count: left ? left.rows : null };
    },
    async news_drop_article(actor, a) {
      const x = articleAt(actor, a, { write: true }); if (x.fail) return x.fail;
      fs.rmSync(x.at.file, { force: true }); fs.rmSync(x.at.own, { recursive: true, force: true });
      audit('news_article_dropped', actor, { draft: x.at.name, reason: String(a.reason || '').slice(0, 300) });
      return { ok: true, articles: d.ws.drafts(x.dir) };
    },
    async news_read_overview(actor, a) {
      const dir = workDir(actor, a); if (!dir) return err('WORK_NOT_FOUND');
      const ov = loadJson(path.join(dir, 'overview.json'));
      return ov ? { ok: true, ...NewsDraft.readOverviewPage(ov, { offset: a.offset }) } : err('OVERVIEW_NOT_FOUND');
    },
    async news_submit_overview(actor, a) {
      const o = openDir(actor, a); if (o.fail) return o.fail;
      const dir = o.dir;
      d.ws.keep(actor.editor_id, a.work_id);
      const file = path.join(dir, 'overview.json'), ov = loadJson(file);
      if (!ov) return err('OVERVIEW_NOT_FOUND');
      const r = NewsDraft.applyOverview(ov, { items: a.items, excluded_items: a.excluded_items });
      writeJson(file, r.ov);
      return { ok: true, problems: r.problems, left: NewsDraft.readOverview(r.ov).length };
    },
    // mediaqueue/mediaQueueRoutes.js GET …/jobs/next + …/jobs/:id/asr-zip (taking = downloading the ASR ZIP).
    async media_take_job(actor, a) {
      let id = a.job_id ? String(a.job_id) : null;
      if (!id) { const next = await d.queue.nextForDot(actor.editor_id); if (!next) return { ok: true, job: null, your_work: d.ws.list(actor.editor_id) }; id = next.job_id; }
      return mediaLock(id, async () => {
        const requested=typeof d.queue.get==='function'?await d.queue.get(id):null;
        if(requested?.mentor && !['editor:*','editor:'+actor.editor_id].includes(requested.mentor.assignee))return err('MEDIA_JOB_NOT_TAKEN');
        let bytes;
        try { bytes = fs.readFileSync(await d.queue.asrZipPath(id,requested?.asr_zip_sha256)); }
        catch (e) { if (e && e.code === 'ENOENT') return { ok: false, error: 'MEDIA_ASR_UNAVAILABLE', job_id: id }; throw e; }
        if (requested?.mentor && crypto.createHash('sha256').update(bytes).digest('hex') !== requested.asr_zip_sha256)
          return err('MEDIA_MENTOR_EDITOR_STALE');
        let asr;
        try { asr = MediaJob.segmentsFromAsrZip(bytes); }
        catch (e) {
          if (!(e && /^MEDIA_ASR_/.test(e.code))) throw e;
          // The video is taken so the assistant can refuse it with media_fail_job and a reason the owner will see.
          if (requested?.mentor) return { ok: false, error: e.code, job_id: id };
          await d.queue.takeForDot(id, actor.editor_id);
          return { ok: false, error: e.code, job_id: id, next: 'media_fail_job' };
        }
        const job = await d.queue.takeForDot(id, actor.editor_id);
        if(job.editor_asr_binding && requested?.asr_zip_sha256!==job.editor_asr_binding.asrSha)
          return err(job.mentor || requested?.mentor ? 'MEDIA_MENTOR_EDITOR_STALE' : 'MEDIA_ASR_REPAIR_EDITOR_STALE');
        const info = { job_id: job.job_id, url: job.url, title: job.title || null, channel_title: job.channel_title || null, duration_sec: job.duration_sec || null };
        const z = new AdmZip();
        z.addFile('job.json', Buffer.from(JSON.stringify({ ...info, video_id: job.video_id || null, ...(job.editor_asr_binding?{editor_asr_binding:job.editor_asr_binding}:{}), ...(job.mentor || requested?.mentor ? {mentor_checkpoint:true} : {}) })));
        z.addFile('segments.json', Buffer.from(JSON.stringify({ segments: asr.segments, gaps: asr.gaps, audio: asr.audio })));
        z.addFile('qc.json', Buffer.from(JSON.stringify(asr.qc || null)));
        const { work_id, reopened } = d.ws.open(actor.editor_id, 'media', job.editor_asr_binding ? job.job_id+'-'+job.editor_asr_binding.generation : job.job_id, z.toBuffer());
        const workspace = mediaAt(actor, { work_id });
        if (workspace.job.mentor_checkpoint) {
          await refreshMediaState(actor, workspace);
          cacheMediaState(workspace); // Only DB -> cache, never an old local snapshot -> DB.
        }
        audit('media_job_dot_taken', actor, { job_id: job.job_id });
        const qc = asr.qc && Buffer.byteLength(JSON.stringify(asr.qc)) <= 20 * 1024 ? asr.qc : null;
        return { ok: true, work_id, reopened, job: info, segment_count: asr.segments.length, gaps: asr.gaps.slice(0, 200), qc, left: mediaLeft(d.ws.dir(actor.editor_id, work_id)),
          ...(job.editor_asr_binding ? { editor_asr_binding: job.editor_asr_binding } : {}) };
      });
    },
    async media_read_segments(actor, a) {
      return withMediaLock(actor, a, async () => {
        const m = mediaAt(actor, a); if (m.fail) return m.fail;
        await refreshMediaState(actor, m);
        const from = Math.max(0, Number.isInteger(a.from) ? a.from : 0);
        const to = Math.min(m.segments.length - 1, Number.isInteger(a.to) ? a.to : from + 99, from + 99);
        return { ok: true, segment_count: m.segments.length,
          segments: m.segments.slice(from, to + 1).map(s => ({ ...s, ...(m.rows[s.i] ? { row: m.rows[s.i] } : {}) })) };
      });
    },
    async media_submit_rows(actor, a) {
      return withMediaLock(actor, a, async () => {
        const m = mediaAt(actor, a, { write: true }); if (m.fail) return m.fail;
        if (fs.existsSync(path.join(m.dir, '.sent'))) return err('MEDIA_PUBLISH_PENDING');
        // Saving rows keeps the video held (4 hours from now), so a long video is not handed back to dot mid-work.
        if(d.queue.renewForDot) await d.queue.renewForDot(m.job.job_id,actor.editor_id,m.job.editor_asr_binding);
        else await d.queue.takeForDot(m.job.job_id,actor.editor_id);
        const { from, to, rows } = a;
        if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to < from || to >= m.segments.length || !Array.isArray(rows) || rows.length !== to - from + 1 || rows.length > 100)
          return err('ROWS_RANGE_MISMATCH', { segment_count: m.segments.length, left: mediaLeft(m.dir) });
        await refreshMediaState(actor, m);
        const problems = [];
        let accepted = 0;
        rows.forEach((item, k) => {
          const c = MediaJob.checkRow(item, from + k);
          problems.push(...c.problems);
          if (c.row) { m.rows[from + k] = c.row; accepted++; }
        });
        if (accepted) await persistMediaState(actor, m);
        cacheMediaState(m);
        fs.rmSync(path.join(m.dir, '.archive.zip'), { force: true });
        d.ws.keep(actor.editor_id, a.work_id);
        return { ok: true, problems, left: mediaLeft(m.dir) };
      });
    },
    async media_set_quality(actor, a) {
      return withMediaLock(actor, a, async () => {
        const m = mediaAt(actor, a, { write: true }); if (m.fail) return m.fail;
        if (fs.existsSync(path.join(m.dir, '.sent'))) return err('MEDIA_PUBLISH_PENDING');
        if(d.queue.renewForDot) await d.queue.renewForDot(m.job.job_id,actor.editor_id,m.job.editor_asr_binding);
        else await d.queue.takeForDot(m.job.job_id,actor.editor_id);
        const list = a.limitations;
        if (!isQuality(list)) return err('QUALITY_INVALID');
        await refreshMediaState(actor, m);
        m.quality = { limitations: list.map(x => x.trim()) };
        await persistMediaState(actor, m);
        cacheMediaState(m);
        fs.rmSync(path.join(m.dir, '.archive.zip'), { force: true });
        d.ws.keep(actor.editor_id, a.work_id);
        return { ok: true };
      });
    },
    // mediaqueue/mediaQueueRoutes.js POST …/jobs/:id/fail
    // mediaqueue/mediaQueueRoutes.js POST …/jobs/:id/archive — one publish per folder at a time, like news_publish.
    async media_publish(actor, a) {
      const key = actor.editor_id + '/' + String(a.work_id || '');
      if (publishing.has(key)) return publishing.get(key);
      const p = Promise.resolve(withMediaLock(actor, a, () => mediaPublishNow(actor, a))).finally(() => publishing.delete(key));
      publishing.set(key, p);
      return p;
    },
    async media_fail_job(actor, a) {
      const id = String(a.job_id || '');
      return mediaLock(id, async () => {
        const m=a.work_id?mediaAt(actor,a):null;
        if(m?.fail)return m.fail;
        if(m && m.job.job_id!==id)return err('MEDIA_JOB_NOT_TAKEN');
        const job=await d.queue.dotFail(id,actor.editor_id,{reason:a.reason,...(m?.job.editor_asr_binding ? {source:m.job.editor_asr_binding} : {})});
        audit('media_job_dot_refused', actor, { job_id: job.job_id });
        d.ws.close(actor.editor_id, m ? a.work_id : 'm_' + job.job_id);
        return { ok: true, job: { job_id: job.job_id, status: job.status } };
      });
    },
    async news_check(actor, a) {
      const dir = workDir(actor, a); if (!dir) return err('WORK_NOT_FOUND');
      const b = await buildCoded(dir, { checkOnly: true, producer: actor.label, now: clock() });
      if (b.fail) return b.fail;
      const r = b.built;
      return { ok: true, articles: r.articles.map(x => ({ draft: x.file, ok: !!x.ok, problems: x.ok ? (x.warnings || []) : [x.code + (x.message ? ': ' + x.message : '')], ...(x.flagged ? { flagged: true } : {}) })),
        overview: r.overview || null,
        missing: d.ws.drafts(dir).filter(x => x.filled.fields_missing.length).map(x => ({ draft: x.draft, fields_missing: x.filled.fields_missing })) };
    },
    // One publish per folder at a time: a phone retry while the first is still running waits for it and gets its answer.
    async news_publish(actor, a) {
      const key = actor.editor_id + '/' + String(a.work_id || '');
      if (publishing.has(key)) return publishing.get(key);
      const p = publishNow(actor, a).finally(() => publishing.delete(key));
      publishing.set(key, p);
      return p;
    },
    async news_candidates(actor, a) {
      const dir = workDir(actor, a); if (!dir) return err('WORK_NOT_FOUND');
      const all = readJsonIn(dir, 'candidates.json', Infinity);
      const list = Array.isArray(all) ? all : [];
      const from = Math.max(0, Number.isInteger(a.offset) ? a.offset : 0), page = [];
      let bytes = 0;
      for (let i = from; i < list.length && page.length < 200; i++) {
        const n = Buffer.byteLength(JSON.stringify(list[i]));
        if (page.length && bytes + n > SIDE_BYTES.candidates) break;
        page.push(list[i]); bytes += n;
      }
      const capped = (name, max) => {
        const f = path.join(dir, name);
        if (!fs.existsSync(f)) return null;
        const text = fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '');
        if (Buffer.byteLength(text) > max) return { too_large: true, bytes: Buffer.byteLength(text), start: text.slice(0, Math.floor(max / 4)) };
        if (!name.endsWith('.json')) return text;
        try { return JSON.parse(text); } catch (_) { return null; }
      };
      return { ok: true, candidates: page, candidates_total: list.length, ...(from + page.length < list.length ? { next_offset: from + page.length } : {}),
        interests: capped('interests.md', SIDE_BYTES.interests), reading: capped('reading.json', SIDE_BYTES.reading) };
    },
  };
  const publishing = new Map();
  const build = d.buildMediaArchive || buildMediaArchive;
  // build-pack refuses an archive order by throwing a plain Error named by its code.
  const buildCoded = async (dir, opt) => {
    try { return { built: await buildPack(dir, opt) }; }
    catch (e) { const m = String(e && e.message || ''); if (/^ARCHIVE_ORDER_[A-Z_]+$/.test(m)) return { fail: err(m) }; throw e; }
  };
  async function mediaPublishNow(actor, a) {
    const m = mediaAt(actor, a); if (m.fail) return m.fail;
    if (m.job.mentor_checkpoint && d.queue.requireDotSource)
      await d.queue.requireDotSource(m.job.job_id, actor.editor_id, m.job.editor_asr_binding);
    const saved = fs.existsSync(receiptFile(m.dir)) ? loadJson(receiptFile(m.dir)) : null;
    if (saved) return { ok: true, already: true, ...saved };
    // The same archive for every retry (the queue knows a repeat by its bytes): built once, kept until the rows change.
    const zipFile = path.join(m.dir, '.archive.zip');
    let bytes = fs.existsSync(zipFile) ? fs.readFileSync(zipFile) : null;
    // A sent archive cannot change: a new title now would be lost, so it is refused with the title that went.
    const titleFile = path.join(m.dir, '.title');
    const sentTitle = fs.existsSync(titleFile) ? fs.readFileSync(titleFile, 'utf8') : '';
    if (bytes && a.title_ru && a.title_ru !== sentTitle) return err('MEDIA_PUBLISH_PENDING', { title_ru: sentTitle || null });
    if (!bytes) {
      await refreshMediaState(actor, m);
      const stamp = path.join(m.dir, '.exported_at');
      if (!fs.existsSync(stamp)) fs.writeFileSync(stamp, new Date(clock()).toISOString());
      try {
        ({ bytes } = await build({ job: m.job, segments: m.segments, audio: m.audio, rows: m.rows, limitations: m.quality.limitations || [], label: actor.label,
          title: a.title_ru || null, exportedAt: fs.readFileSync(stamp, 'utf8') }));
      } catch (e) {
        if (e && e.code === 'MEDIA_ROWS_INCOMPLETE') return { ok: false, error: e.code, missing: e.missing };
        if (e && /^MEDIA_ROWS_/.test(e.code)) return err(e.code);
        // A core refusing the archive (a segment, a hash, the package) is named, not retried as a server failure.
        if (e && typeof e.code === 'string' && /^[A-Z][A-Z0-9_]+$/.test(e.code) && !/^SQLITE_/.test(e.code)) return err('MEDIA_ARCHIVE_BUILD_FAILED', { cause: e.code });
        throw e;
      }
      if (m.job.mentor_checkpoint) {
        const revision = m.checkpointRevision;
        await refreshMediaState(actor, m);
        if (revision !== m.checkpointRevision) return err('MEDIA_MENTOR_CHECKPOINT_CONFLICT');
      }
      fs.writeFileSync(zipFile, bytes);
      fs.writeFileSync(titleFile, a.title_ru || '');
    }
    // Sent: from now on the rows stay as sent until the server refuses the archive itself; a changed archive after
    // MEDIA_PUBLISH_RETRY could become a second public material when the first one already reached the corpus.
    fs.writeFileSync(path.join(m.dir, '.sent'), new Date(clock()).toISOString());
    let r;
    try { r = await d.dailyPublisher.publish(m.job.job_id,actor.editor_id,bytes,null,m.job.editor_asr_binding); }
    catch (e) {
      if (e && MEDIA_ARCHIVE_CODE.test(String(e.code || ''))) { fs.rmSync(zipFile, { force: true }); fs.rmSync(path.join(m.dir, '.sent'), { force: true }); }
      throw e;
    }
    if(r.pending_review){
      d.ws.close(actor.editor_id,a.work_id);
      return {ok:true,pending_review:true,job_id:r.job.job_id,quality:r.quality};
    }
    const result = { material: r.material, url: '/library.html?public_corpus=' + encodeURIComponent(r.material.slug) + '&public_work=' + encodeURIComponent(r.material.workId) };
    fs.writeFileSync(receiptFile(m.dir), JSON.stringify(result));
    audit('media_job_published', actor, { job_id: m.job.job_id, slug: r.material.slug, work_id: r.material.workId, repeat: !!r.repeat });
    if (d.translationReview && d.translationReview.observe && !r.repeat) Promise.resolve().then(() => d.translationReview.observe(m.job.job_id)).catch(() => {});
    later(() => d.ws.close(actor.editor_id, a.work_id));
    return { ok: true, ...result };
  }
  async function publishNow(actor, a) {
      const dir = workDir(actor, a); if (!dir) return err('WORK_NOT_FOUND');
      const saved = fs.existsSync(receiptFile(dir)) ? loadJson(receiptFile(dir)) : null;
      if (saved) return { ok: true, already: true, ...saved };
      if (d.packRate && d.packRate.over(actor.id)) return err('NEWS_PACK_RATE_LIMIT');
      const out = path.join(dir, '.pack-' + crypto.randomUUID() + '.zip');
      const b = await buildCoded(dir, { out, producer: actor.label, now: clock() });
      if (b.fail) return b.fail;
      const built = b.built;
      if (!built.ok || !built.written) return { ok: false, error: 'NOTHING_TO_PUBLISH', articles: built.articles.map(x => ({ draft: x.file, code: x.code || null })) };
      const receipt = await d.newsRepo.ingestPack(actor, fs.readFileSync(built.written));
      fs.rmSync(built.written, { force: true });
      const ids = (receipt.items || []).filter(i => i.status === 'published' || i.status === 'updated').map(i => i.article_id).filter(Boolean);
      const links = [];
      for (const id of ids) {
        const w = await new Promise(res => d.newsRepo._db.get('SELECT work_id FROM news_works WHERE article_id=? ORDER BY position_no LIMIT 1', [id], (e, r) => res(e ? null : r)));
        if (w) links.push('/library.html?news=' + encodeURIComponent(w.work_id) + '&from=news');
      }
      const result = { receipt, links };
      fs.writeFileSync(receiptFile(dir), JSON.stringify(result));
      audit('news_pack_ingested', actor, { pack_id: receipt.pack_id, totals: receipt.totals, work_id: a.work_id });
      later(() => d.ws.close(actor.editor_id, a.work_id));
      return { ok: true, ...result };
  }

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
