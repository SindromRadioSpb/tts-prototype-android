'use strict';
const fs = require('node:fs/promises');
const { readSource, validatedSegments } = require('./asrEvidence');
const { inspectArchive, sha } = require('../publication/materialArchive');
const { dbGet, dbRun } = require('../db/newsRepo');
const { MediaQueueError } = require('./mediaQueueRepo');
const CODES = new Set(['ADDITION','OMISSION','SPEAKER','ACTOR','NEGATION','CERTAINTY','ENTITY','NUMBER','GLOSS','ASR','TIMING']);
const fail = (code, status = 400, detail = null) => { throw new MediaQueueError(code, status, detail); };
const compact = s => String(s ?? '').trim();
const normalizeHe = s => compact(s).normalize('NFKD').replace(/\p{M}/gu, '');
const attribution = /(?:репорт[её]р|ведущ(?:ий|ая)|журналист(?:ка)?)\s+(?:его\s+)?(?:называет|утверждает|говорит|обвиняет)|по словам (?:репорт[её]ра|ведущего|журналиста)|так он(?:а)? объясняет/iu;
const attributionHe = /(?:לדברי|לפי|לטענת|לטענתו|לטענתה|אומר|אמר|טוענ|טען|מסביר|הסביר|מכנה|כינה|כינתה|קרא|מאשים|האשים)/u;
const marked = /\[(?:לא ברור|неразборчиво)[^\]]*\]/iu;
function project(snapshot, sourceEvidence, recoveredWords = null) {
  const text = snapshot?.library?.texts?.[0], rows = text?.rows;
  const source = text?.source_meta?.source?.audio;
  if (!Array.isArray(rows) || !rows.length || rows.length > 4000) fail('MEDIA_REVIEW_INPUT_INVALID');
  const layer = new Map((text.word_gloss_ai_layer?.rows || []).map(r => [r.order_index,r]));
  const captions = new Map((source?.segments || []).map(s => [s.caption_segment_id,s]));
  const byIndex = new Map((source?.segments || []).map(s => [Number(s.i),s]));
  const windows = validatedSegments(sourceEvidence,30000).map((s,i)=>({
    i:sourceEvidence.sourceIndices?.[i]??i, start:Math.round(s.start*1000), end:Math.round(s.end*1000), text:compact(s.text)
  }));
  const signals = [];
  const result = rows.map((r, i) => {
    const binding = source?.timingMap?.row_caption_segment_ids;
    const t = binding ? captions.get(binding[i]) : byIndex.get(i);
    const start_ms = t && Number.isFinite(t.start) ? Math.round(t.start*1000) : null;
    const end_ms = t && Number.isFinite(t.end) ? Math.round(t.end*1000) : null;
    const original = start_ms === null || end_ms === null ? [] : windows.filter(w => (w.end > start_ms && w.start < end_ms) || (w.start === start_ms && w.end === end_ms));
    const he = compact(r.hebrew_plain), ru = compact(r.russian), g = layer.get(i);
    if (!original.length && start_ms!==null && end_ms>start_ms && sourceEvidence.windowFor) {
      const hit=sourceEvidence.windowFor(start_ms,end_ms,he);
      if(hit){
        original.push(hit.raw);
        if(recoveredWords && hit.words.length)recoveredWords.set(i,hit.words);
      }
    }
    const glosses = (g?.glosses || []).map(g => compact(g.gloss));
    const mwe = (g?.mwe || []).map(m => ({ from:m.from,to:m.to,gloss:compact(m.gloss) }));
    const add = (field, code) => signals.push({order_index:i,field,code});
    if (!ru) add('russian','OMISSION');
    if (!original.length || end_ms < start_ms) add('source','TIMING');
    if (marked.test(he) || marked.test(ru)) add('source','ASR');
    if (!attributionHe.test(normalizeHe(he))) {
      if (attribution.test(ru)) add('russian','ADDITION');
      if ([...glosses, ...mwe.map(m => m.gloss)].some(g => attribution.test(g))) add('gloss','GLOSS');
    }
    if (/[א-ת]/u.test(he.replace(/\[לא ברור[^\]]*\]/gu,'')) && !glosses.length) add('gloss','GLOSS');
    return { order_index:i,start_ms,end_ms,raw:original,he,ru,glosses,mwe };
  });
  return {rows:result,signals};
}
const json = x => JSON.stringify(x);
function createTranslationReview({db, queue, repo, now = () => new Date().toISOString()}) {
  const jobRow = id => dbGet(db, 'SELECT * FROM media_jobs WHERE job_id=?',[id]);
  const reviewRow = id => dbGet(db, 'SELECT * FROM media_translation_reviews WHERE job_id=?',[id]);
  const shape = (r, job, archive = null) => !r ? null : ({
    mode:'shadow', revision_sha256:r.revision_sha256, asr_sha256:r.asr_sha256, origin:r.origin,
    updated_at:r.updated_at, rows:JSON.parse(r.rows_json), signals:JSON.parse(r.signals_json),
    verdict:r.verdict_json ? JSON.parse(r.verdict_json) : null,
    stale: r.asr_sha256 !== job.asr_zip_sha256 || !!(r.origin === 'draft' && ((archive && archive !== r.archive_sha256) || (r.lease_generation || '') !== (job.dot_lease_generation || '')))
  });
  async function readRaw(job) {
    const bytes = await fs.readFile(await queue.asrZipPath(job.job_id,job.asr_zip_sha256)).catch(() => fail('MEDIA_REVIEW_ASR_UNAVAILABLE',409));
    if (sha(bytes) !== job.asr_zip_sha256) fail('MEDIA_REVIEW_ASR_UNAVAILABLE',409);
    return readSource(bytes);
  }
  const leased = (job, editor) => job.status === 'dot_taken' && job.dot_editor_id === editor && job.dot_lease_until >= now();
  async function draft(id, editor, bytes, source=null) {
    const job = await jobRow(id);
    if (!job) fail('MEDIA_JOB_NOT_FOUND',404);
    if (!leased(job,editor)) fail('MEDIA_JOB_NOT_TAKEN',409);
    if((job.asr_repair_count>0 || job.dot_lease_generation) && (job.asr_zip_sha256!==source?.asrSha || job.dot_lease_generation!==source?.generation)) fail('MEDIA_REVIEW_STALE',409);
    const hash = sha(bytes);
    let checked;
    try { checked = await inspectArchive(bytes,{mode:'youtube',youtubeUrl:job.url}); }
    catch (e) { fail(/^(?:MATERIAL_|PACKAGE_|ZIP_|MANIFEST_|CANONICAL_|GRAPH_|PLAYBACK_)/.test(e.code || '') ? e.code : 'MATERIAL_ARCHIVE_INVALID'); }
    const raw = await readRaw(job);
    return save(job, editor, 'draft', checked.snapshot, raw, hash);
  }
  async function published(id) {
    const job = await jobRow(id);
    if (!job) fail('MEDIA_JOB_NOT_FOUND',404);
    if (job.status !== 'published') fail('MEDIA_JOB_STATE',409);
    const { item } = await repo.getPublicWork(job.published_slug,job.published_work_id);
    const raw = await readRaw(job);
    return {job,item,raw};
  }
  async function inspectPublished(id) {
    const {job,item,raw} = await published(id);
    return save(job, job.dot_editor_id || '', 'published', item.snapshot, raw, null, item.snapshot_sha256);
  }
  async function save(job, editor, origin, snapshot, raw, archiveHash, snapshotHash=null) {
    const {rows,signals} = project(snapshot, raw);
    const lease = origin==='draft' ? job.dot_lease_generation || null : null;
    const data=json(rows), revision=sha(json([job.asr_zip_sha256,archiveHash,snapshotHash,data,...(lease?[lease]:[])]));
    if (Buffer.byteLength(data)>8*1024*1024) fail('MEDIA_REVIEW_INPUT_INVALID',413,'rows');
    const r = await dbRun(db,`INSERT INTO media_translation_reviews(job_id,revision_sha256,asr_sha256,archive_sha256,author_id,origin,rows_json,signals_json,updated_at,lease_generation)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM media_jobs WHERE job_id=? AND asr_zip_sha256=? AND status=? AND COALESCE(dot_editor_id,'')=? AND (?='published' OR dot_lease_until>=?) AND (?='published' OR COALESCE(dot_lease_generation,'')=?))
      ON CONFLICT(job_id) DO UPDATE SET revision_sha256=excluded.revision_sha256,asr_sha256=excluded.asr_sha256,archive_sha256=excluded.archive_sha256,
      author_id=excluded.author_id,origin=excluded.origin,rows_json=excluded.rows_json,signals_json=excluded.signals_json,updated_at=excluded.updated_at,lease_generation=excluded.lease_generation,
      verdict_json=NULL,reviewer_id=NULL WHERE media_translation_reviews.revision_sha256<>excluded.revision_sha256`,
      [job.job_id,revision,job.asr_zip_sha256,archiveHash,editor,origin,data,json(signals),now(),lease,job.job_id,job.asr_zip_sha256,origin==='draft'?'dot_taken':'published',editor,origin,now(),origin,job.dot_lease_generation||'']);
    const active = await reviewRow(job.job_id);
    if (!r.changes && active?.revision_sha256 !== revision) fail('MEDIA_REVIEW_STALE',409);
    return shape(active,job);
  }
  async function get(id) {
    const job = await jobRow(id);
    if (!job) fail('MEDIA_JOB_NOT_FOUND',404);
    const r = await reviewRow(id);
    const v = shape(r,job,job.archive_sha256);
    if (v && r.origin==='published') {
      if(job.status!=='published') v.stale=true;
      else {
        const {item}=await repo.getPublicWork(job.published_slug,job.published_work_id);
        v.stale ||= r.revision_sha256 !== sha(json([job.asr_zip_sha256,null,item.snapshot_sha256,r.rows_json]));
      }
    }
    if (v && r.origin==='draft') {
      if (job.status==='published' && !v.stale) {
        const {item}=await repo.getPublicWork(job.published_slug,job.published_work_id);
        const current=project(item.snapshot,await readRaw(job));
        v.stale ||= json(current.rows)!==r.rows_json;
      } else if (job.status==='dot_taken') v.stale ||= r.author_id!==job.dot_editor_id || job.dot_lease_until<now();
      else if (job.status!=='publishing') v.stale=true;
    }
    return v;
  }
  async function submit(id, editor, body) {
    const r = await reviewRow(id), current = await get(id);
    if (!r || current?.stale || body?.revision_sha256 !== r.revision_sha256) fail('MEDIA_REVIEW_STALE',409);
    if (!editor || r.author_id === editor) fail('MEDIA_REVIEW_SELF',403);
    const issues = body.issues;
    if (!Array.isArray(issues) || issues.length>300 || !['asr','audio_partial','audio_full'].includes(body.evidence)) fail('MEDIA_REVIEW_INPUT_INVALID');
    const rows=current.rows, checked=body.checked_rows;
    if(!Array.isArray(checked)||checked.length!==rows.length||new Set(checked).size!==rows.length||checked.some(i=>!Number.isInteger(i)||!rows[i])) fail('MEDIA_REVIEW_COVERAGE',400);
    const findings = issues.map(x=>{
      const row=rows[x?.order_index], evidence=compact(x?.source_quote), reason=compact(x?.reason), replacement=compact(x?.replacement);
      if(!row || !Number.isInteger(x.order_index)||!CODES.has(x.code)||!['russian','gloss','source'].includes(x.field)||
        !normalizeHe(evidence)||evidence.length>500||!reason||reason.length>600||replacement.length>2000||
        ![row.he,...row.raw.map(s=>s.text)].some(s=>normalizeHe(s).includes(normalizeHe(evidence)))) fail('MEDIA_REVIEW_INPUT_INVALID',400,'issues');
      return {order_index:x.order_index,field:x.field,code:x.code,source_quote:evidence,reason,replacement};
    });
    const verdict={status:findings.length?'changes_requested':'reviewed',evidence:body.evidence,checked_rows:rows.length,issues:findings};
    if (r.verdict_json && r.reviewer_id===editor && r.verdict_json===json(verdict)) return current;
    const result=await dbRun(db,`UPDATE media_translation_reviews SET verdict_json=?,reviewer_id=?,updated_at=? WHERE job_id=? AND revision_sha256=? AND verdict_json IS NULL AND EXISTS(SELECT 1 FROM media_jobs j WHERE j.job_id=media_translation_reviews.job_id AND j.asr_zip_sha256=media_translation_reviews.asr_sha256 AND (media_translation_reviews.origin='published' AND j.status='published' OR media_translation_reviews.origin='draft' AND COALESCE(j.dot_lease_generation,'')=COALESCE(media_translation_reviews.lease_generation,'') AND j.dot_editor_id=media_translation_reviews.author_id AND (j.status IN ('publishing','published') OR j.status='dot_taken' AND j.dot_lease_until>=?)))`,
      [json(verdict),editor,now(),id,r.revision_sha256,now()]);
    if (!result.changes) fail('MEDIA_REVIEW_VERDICT_CONFLICT',409);
    return get(id);
  }
  // Existing clients do not have to call the draft route to get automatic shadow signals.
  // Publication already succeeded; errors in this secondary path do not affect its receipt.
  const observations=new Set();
  let observationChain=Promise.resolve();
  function observe(id) {
    if(observations.has(id)||observations.size>=24) return;
    observations.add(id);
    observationChain=observationChain.then(async()=>{
      if(!await reviewRow(id)) await inspectPublished(id);
    }).catch(()=>{}).finally(()=>observations.delete(id));
  }
  return {draft,inspectPublished,get,submit,observe};
}
module.exports={createTranslationReview,project};
