'use strict';
const fs = require('node:fs/promises');
const { randomUUID } = require('node:crypto');
const { dbGet, dbAll, dbRun } = require('../db/newsRepo');
const { MediaQueueError } = require('./mediaQueueRepo');
const { readSource, matchesRawSegments } = require('./asrEvidence');
const { segmentsFromAsrZip, asrWordsFromZip, checkRow } = require('../editor/mediaJob');
const Portable = require('../public/js/studio-portable-learning-package');
const { buildMediaArchive } = require('../editor/mediaArchive');
const { sha } = require('../publication/materialArchive');
const { rowGlossInput, rowGlossKey } = require('../publication/glossRowKey');

const MAX_ROWS = 1000, MAX_PAGE = 100, MAX_DRAFT_BYTES = 24 * 1024 * 1024;
const shaOk = s => typeof s === 'string' && /^[0-9a-f]{64}$/.test(s);
const clean = s => String(s ?? '').normalize('NFC').trim();
const json = JSON.stringify;
const fail = (code, status = 400, detail = null) => { throw new MediaQueueError(code,status,detail); };
const hashes = (r) => ({ expectedSnapshotHash:r.base_hash,slug:r.slug,workId:r.work_id });
const editorTarget = e => {
  const name=typeof e==='string'?e:e?.target || e?.editor_id;
  return typeof name==='string' && name && !name.startsWith('assistant:') ? (name.startsWith('editor:')?name:'editor:'+name) : null;
};
function paging(input={}) {
  const n=Number(input.offset ?? 0), m=Number(input.limit ?? 40);
  if(!Number.isSafeInteger(n)||n<0||!Number.isSafeInteger(m)||m<1||m>MAX_PAGE)fail('REVISION_INVALID_PAGE');
  return {offset:n,limit:m};
}
function page(rows,{offset,limit}) {
  return {rows:rows.slice(offset,offset+limit),total:rows.length,offset,next_offset:offset+limit<rows.length?offset+limit:null};
}
const lexical = (s) => clean(s).normalize('NFD').replace(/\p{M}/gu,'').replace(/[\p{P}\p{S}]+/gu,' ').replace(/\s+/gu,' ').trim();
const sourceBounds = (segments, a, b) => ({ start_ms:segments[a].start_ms,end_ms:segments[b].end_ms });
// Conservative hold for explicitly violent/safety-sensitive material. This is
// not a moderation model; positive editorial and owner review are both mandatory.
const sensitive = /(?:\b(?:terror(?:ist|ism)?|massacre|hostage|kidnapp(?:ing|ed)|shoot(?:ing|er|out)|gunfire|ambush|strikes?|attack(?:er|s|ed|ing)?|raid(?:s|ed)?|explosives?|missiles?|warfare|military|battle|armed|weapons?)\b|террор|бойн[яию]|[з]аложник|нападени|обстрел|стрельб|перестрел|штурм|взрывчат|ракет[аыу]|боев[ыо]х|военн|оружи|פיגוע|טבח|חטופ|חטיפ|טרור|פשי[טת]|תקיפ[הת]|התקפ[הת]|מבצע.{0,16}חילוץ|(?<![\p{L}])ירי(?![\p{L}])|הפגז|מארב|לחימ[הת]|קרב(?:ות)?(?:[ .?!]|$)|מלחמ[הת]|(?<![\p{L}])נשק(?![\p{L}])|טיל(?:ים)?(?:[ .?!]|$))/iu;
function ensureOrdinary(value) {
  if(value.some(s=>typeof s==='string'&&sensitive.test(s.normalize('NFKC').replace(/[\p{M}\p{Cf}]/gu,''))))
    fail('REVISION_CONTENT_HOLD',422);
}
function stringValues(x) {
  const out=[];const walk=(v)=>{if(typeof v==='string')out.push(v);else if(Array.isArray(v))v.forEach(walk);else if(v&&typeof v==='object')Object.values(v).forEach(walk);};walk(x);return out;
}
function ordinarySnapshot(snapshot) {
  const t=snapshot?.library?.texts?.[0];
  ensureOrdinary([t?.title,t?.source_text,...stringValues(viewRows(snapshot))]);
}
function wordSpans(source,i) {
  const seg=source.segments[i], original=source.raw.segments[i], rows=original?.words;
  if(!Array.isArray(rows)||rows.length<2||rows.length>300||(source.raw.editorial||[]).some(q=>q.start_ms===seg.start_ms&&q.end_ms===seg.end_ms))return null;
  const words=rows.map(w=>({text:clean(w.word??w.text),start_ms:Math.round(w.start*1000),end_ms:Math.round(w.end*1000)}));
  if(words.some((w,j)=>!lexical(w.text)||!Number.isSafeInteger(w.start_ms)||!Number.isSafeInteger(w.end_ms)||
    w.end_ms<=w.start_ms||w.start_ms<seg.start_ms||w.end_ms>seg.end_ms||j>0&&w.start_ms<words[j-1].end_ms)||
    lexical(words.map(w=>w.text).join(' '))!==lexical(seg.text))return null;
  return words;
}
function validateCoverage(rows,src,complete) {
  let seg=0,word=0,end=-1;
  for(const [i,r] of rows.entries()) {
    if(r.source_from!==seg||r.start_ms<end)fail('REVISION_SOURCE_COVERAGE',422,{row:i,expected_segment:seg,expected_word:word});
    end=r.end_ms;
    if(r.source_word_from!=null) {
      if(r.source_word_from!==word)fail('REVISION_SOURCE_COVERAGE',422,{row:i,expected_segment:seg,expected_word:word});
      word=r.source_word_to+1;
      if(word===wordSpans(src,seg)?.length){seg++;word=0;}
    } else {
      if(word!==0)fail('REVISION_SOURCE_COVERAGE',422,{row:i,expected_segment:seg,expected_word:word});
      seg=r.source_to+1;
    }
  }
  if(complete&&(seg!==src.segments.length||word!==0))fail('REVISION_SOURCE_COVERAGE',422,{expected_segment:seg,expected_word:word});
}
function readRow(input, i, source) {
  if(!input || typeof input!=='object' || Array.isArray(input))fail('REVISION_ROW_INVALID',422,{row:i});
  const {source_from:a,source_to:b,source_word_from:f,source_word_to:l,...body}=input;
  if(!Number.isSafeInteger(a)||!Number.isSafeInteger(b)||a<0||b<a||b>=source.segments.length||b-a>20)
    fail('REVISION_SOURCE_SPAN',422,{row:i});
  const keys=new Set(['he_plain','he_niqqud','translit','translit_ru','ru','en','glosses','mwe']);
  if(Object.keys(body).some(k=>!keys.has(k))||Object.keys(body).some(k=>!['glosses','mwe'].includes(k)&&(typeof body[k]!=='string'||body[k].length>4096)) ||
    !['he_plain','he_niqqud','translit','translit_ru','ru'].every(k=>clean(body[k])) ||
    !/[\u05B0-\u05BC\u05C1\u05C2]/u.test(body.he_niqqud) || lexical(body.he_plain)!==lexical(body.he_niqqud) ||
    !/[A-Za-z]/.test(body.translit)||!/[\p{Script=Cyrillic}]/u.test(body.translit_ru)||!/[\p{Script=Cyrillic}]/u.test(body.ru))
    fail('REVISION_ROW_LAYERS',422,{row:i});
  const {row,problems}=checkRow(body,i);
  const wc=rowGlossInput(row||{})?.words?.length;
  if(!row||problems.length||!row.glosses?.length||row.glosses.some(g=>g.wrong_hint)||
    body.mwe!=null&&(!Array.isArray(body.mwe)||body.mwe.length>200||body.mwe.some(m=>!m||typeof m.gloss!=='string'||!clean(m.gloss)||m.gloss.length>120||
      !Number.isSafeInteger(m.from)||!Number.isSafeInteger(m.to)||m.from<0||m.to<=m.from||m.to>=wc)))
    fail('REVISION_ROW_CONTEXT',422,{row:i});
  const span=sourceBounds(source.segments,a,b);
  if(span.end_ms<=span.start_ms)fail('REVISION_SOURCE_SPAN',422,{row:i});
  const matched=source.segments.slice(a,b+1);
  // Text corrections need the existing authoritative reviewed display variant for that exact interval.
  // Timing is never supplied by the agent and the lexical timing gate remains no weaker than normal publishing.
  const reviews=(source.raw.editorial||[]).filter(r=>matched.some(s=>s.start_ms===r.start_ms&&s.end_ms===r.end_ms));
  // Only byte-identical normalized source observations of the same time
  // interval can collapse. A repeated word later in the audio is not a duplicate.
  const rawKeys=new Set(),raws=[];
  for(const s of matched) {
    const txt=reviews.find(r=>s.start_ms===r.start_ms&&s.end_ms===r.end_ms)?.display_text??s.text;
    const key=json([s.start_ms,s.end_ms,clean(txt)]);
    if(!rawKeys.has(key)){rawKeys.add(key);raws.push(txt);}
  }
  if(f!=null||l!=null){
    const words=a===b?wordSpans(source,a):null;
    if(!words||!Number.isSafeInteger(f)||!Number.isSafeInteger(l)||f<0||l<f||l>=words.length)fail('REVISION_SOURCE_SPAN',422,{row:i});
    if(lexical(words.slice(f,l+1).map(w=>w.text).join(' '))!==lexical(row.he_plain))fail('REVISION_UNVERIFIED_LEXICAL_CHANGE',422,{row:i});
    return {...row,source_from:a,source_to:b,source_word_from:f,source_word_to:l,start_ms:words[f].start_ms,end_ms:words[l].end_ms,row_only:false,evidence:'verified_asr_word_boundaries'};
  }
  let evidence=reviews.length?'reviewed_variant':raws.length<matched.length?'verified_exact_duplicate':'immutable_asr';
  if(lexical(raws.join(' '))!==lexical(row.he_plain)) {
    // A lexical fix can use a genuinely separate exact interval recorded in the
    // original archive, not a new audio assertion or a neighbouring time slot.
    const hit=a===b&&!reviews.length&&source.raw.windowFor(span.start_ms,span.end_ms,row.he_plain);
    if(!hit||hit.raw.start!==span.start_ms||hit.raw.end!==span.end_ms)fail('REVISION_UNVERIFIED_LEXICAL_CHANGE',422,{row:i});
    evidence='archived_window_variant';
  }
  return {...row,source_from:a,source_to:b,...span,row_only:evidence!=='immutable_asr',evidence};
}
function verifyCandidate(parsed,source,toMatch) {
  const p=parsed.snapshot?.library?.texts?.[0],rows=p?.rows;
  if(!rows||rows.length!==toMatch.length||parsed.wordGlossRows!==rows.length||parsed.wordGlossRejected)
    fail('REVISION_CANDIDATE_INVALID',422);
  const actual=viewRows(parsed.snapshot);
  if(actual.some((r,i)=>r.start_ms!==toMatch[i].start_ms||r.end_ms!==toMatch[i].end_ms||
    ['he_plain','he_niqqud','translit','translit_ru','ru'].some(k=>r[k]!==toMatch[i][k]) ||
    r.glosses.length!==toMatch[i].glosses.length||r.glosses.some((g,j)=>g.gloss!==toMatch[i].glosses[j].gloss)||
    json(r.mwe)!==json(toMatch[i].mwe||[])))
    fail('REVISION_CANDIDATE_INVALID',422);
  validateCoverage(toMatch,source,true);
  ordinarySnapshot(parsed.snapshot);
  const gl=new Map((p.word_gloss_ai_layer?.rows||[]).map(g=>[g.order_index,g]));
  if(rows.some((r,i)=>gl.get(i)?.key!==rowGlossKey(r)))
    fail('REVISION_CANDIDATE_CONTEXT',422);
  return {rows:rows.length,context:parsed.wordGlossRows,word_timing:parsed.wordTimingRows||0,accuracy_validated:false};
}
function viewRows(snapshot) {
  const text=snapshot?.library?.texts?.[0],rows=text?.rows;
  if(!Array.isArray(rows)||!rows.length||rows.length>MAX_ROWS)fail('REVISION_SNAPSHOT_UNAVAILABLE',409);
  const audio=text?.source_meta?.source?.audio, items=audio?.segments || [];
  const byCaption=new Map(items.map(s=>[s.caption_segment_id,s]));
  const byIndex=new Map(items.map(s=>[Number(s.i),s]));
  const layer=new Map((text.word_gloss_ai_layer?.rows||[]).map(g=>[g.order_index,g]));
  const timing=new Map((text.source_meta?.word_timing?.rows||[]).map(t=>[t.order_index,t]));
  return rows.map((r,i)=>{
    const id=audio?.timingMap?.row_caption_segment_ids?.[i];
    const span=id==null?byIndex.get(i):byCaption.get(id);
    const g=layer.get(i);
    return {order_index:i,he_plain:r.hebrew_plain||'',he_niqqud:r.hebrew_niqqud||'',translit:r.translit||'',translit_ru:r.translit_ru||'',ru:r.russian||'',
      start_ms:Number.isFinite(span?.start)?Math.round(span.start*1000):null,
      end_ms:Number.isFinite(span?.end)?Math.round(span.end*1000):null,
      glosses:(g?.glosses||[]).map(h=>({gloss:h.gloss})),mwe:(g?.mwe||[]).map(m=>({from:m.from,to:m.to,gloss:m.gloss})),
      word_timing:timing.get(i)?.w||[]};
  });
}
function differences(before,after) {
  const key=r=>r.start_ms==null||r.end_ms==null?'row:'+r.order_index:r.start_ms+':'+r.end_ms;
  const newer=new Map();
  for(const r of after){const k=key(r);if(!newer.has(k))newer.set(k,[]);newer.get(k).push(r);}
  const orderless=r=>{const {order_index,...content}=r;return json(content);};
  const full=before.map(old=>{
    const next=newer.get(key(old))?.shift()||null;
    return {old,new:next,kind:!next?'removed':orderless(next)===orderless(old)?'retained':'changed'};
  }).concat([...newer.values()].flat().map(next=>({old:null,new:next,kind:'added'})));
  return full.sort((a,b)=>((a.old||a.new).start_ms??Infinity)-((b.old||b.new).start_ms??Infinity));
}
function createLessonRevisionService({db,repo,queue,ownerActor,editorTargets,buildContinuity=require('../publication/structuralContinuity').buildContinuity,now=()=>new Date().toISOString()}) {
  const load = id=>dbGet(db,"SELECT revision_id,owner_id,job_id,slug,work_id,target,base_hash,base_edition_id,source_sha,state,total_rows,draft_hash,preview_hash,published_hash,receipt_json,rollback_receipt_json,created_at,updated_at FROM media_lesson_revisions WHERE revision_id=?",[id]);
  const actor = async o=>{
    const a=await ownerActor();
    if(!a||a.role!=='owner'||String(a.id)!==String(typeof o==='object'?o?.id:o))fail('REVISION_OWNER_REQUIRED',403);
    return a;
  };
  const targets = async id => {
    const t=await editorTargets(id);
    return (Array.isArray(t)?t:t?.targets||[]).filter(e=>e.role==='editor'&&e.id!=='editor:*'&&editorTarget(e.id)===e.id);
  };
  const validTarget = async (id,target) => (await targets(id)).some(e=>e.id===target);
  const jobFor = id => dbGet(db,'SELECT * FROM media_jobs WHERE job_id=?',[id]);
  const validJob = j => j?.status==='published' && !j.withdrawn_at && !j.owner_deleted_at && !j.deleted_at && !j.purged_at && !!j.published_slug && !!j.published_work_id && shaOk(j.asr_zip_sha256);
  async function bound(r) {
    const j=await jobFor(r.job_id);
    if(!validJob(j)||j.published_slug!==r.slug||j.published_work_id!==r.work_id||j.asr_zip_sha256!==r.source_sha)fail('REVISION_SOURCE_STALE',409);
    return j;
  }
  async function own(o,id) {
    const a=await actor(o),r=await load(id);
    if(!r||String(a.id)!==r.owner_id)fail('REVISION_NOT_FOUND',404);
    return {a,r};
  }
  async function assigned(e,id) {
    const target=editorTarget(e),r=await load(id);
    if(!r||r.target!==target||(typeof e==='object'&&(e.role!=='editor'||String(e.user_id)!==r.owner_id))||!['editing','preview'].includes(r.state)||!await validTarget(r.owner_id,target))fail('REVISION_NOT_FOUND',404);
    const a=await actor(r.owner_id),j=await bound(r);
    return {a,r,j};
  }
  async function source(j) {
    const buf=await fs.readFile(await queue.asrZipPath(j.job_id,j.asr_zip_sha256)).catch(()=>null);
    if(!buf||sha(buf)!==j.asr_zip_sha256)fail('REVISION_SOURCE_UNAVAILABLE',409);
    try {
      const raw=readSource(buf,{maxSegments:30000}),parsed=segmentsFromAsrZip(buf);
      if(!parsed.audio?.sha256||parsed.segments.length!==raw.segments.length||
        parsed.segments.some((s,i)=>s.start_ms!==Math.round(raw.segments[i].start*1000)||s.end_ms!==Math.round(raw.segments[i].end*1000)||
          s.text!==clean(raw.segments[i].text).replace(/\s+/gu,' ')))fail('REVISION_SOURCE_UNAVAILABLE',409);
      return {...parsed,raw,buf};
    } catch(e){if(e?.code==='REVISION_SOURCE_UNAVAILABLE')throw e;return fail('REVISION_SOURCE_UNAVAILABLE',409);}
  }
  const shape = r=>({id:r.revision_id,state:r.state,job_id:r.job_id,target:r.target,base_hash:r.base_hash,source_sha:r.source_sha,
    draft_hash:r.draft_hash,preview_hash:r.preview_hash,total_rows:r.total_rows,published_hash:r.published_hash,created_at:r.created_at,updated_at:r.updated_at,
    can_review:r.state==='preview',can_reject:['editing','preview'].includes(r.state),can_rollback:r.state==='published',
    ...(['editing','preview','published'].includes(r.state)?{public_url:'/library.html?public_corpus='+encodeURIComponent(r.slug)+'&public_work='+encodeURIComponent(r.work_id)}:{})});
  async function verifiedBase(p,src){
    const v=await Portable.verifyZip(p.archiveBytes);
    const raw=v.payload.caption_revisions.find(r=>r.portable_revision_id===v.payload.raw_track.current_revision_id)?.revision;
    if(p.audioSha!==src.audio.sha256||!raw||v.manifest.media.sha256!==src.audio.sha256||
      !matchesRawSegments(src.raw,raw.segments)||raw.segments.length!==src.segments.length||
      raw.segments.some((x,i)=>x.start_ms!==src.segments[i].start_ms||x.end_ms!==src.segments[i].end_ms||clean(x.text)!==src.segments[i].text))
      fail('REVISION_SOURCE_UNAVAILABLE',409);
    return v;
  }
  const previewArgs = (r,base=r.base_hash)=>({ ...hashes(r),expectedSnapshotHash:base });
  const internal=(j,s,rows=null)=>({asrSha:j.asr_zip_sha256,audioSha:s.audio.sha256,
    verifyAsrSegments:rs=>matchesRawSegments(s.raw,rs), asrWords:asrWordsFromZip(s.buf),
    buildContinuity,...(rows?{validateCandidate: (x)=>verifyCandidate(x?.parsed||x,s,rows)}:{})});
  async function list(o,opts={}) {
    const a=await actor(o),pg=paging(opts),id=String(a.id);
    const items=await dbAll(db,'SELECT revision_id,job_id,slug,work_id,target,base_hash,source_sha,state,total_rows,draft_hash,preview_hash,published_hash,created_at,updated_at FROM media_lesson_revisions WHERE owner_id=? ORDER BY created_at DESC,revision_id LIMIT ? OFFSET ?',[id,pg.limit+1,pg.offset]);
    const jobs=await dbAll(db,`SELECT job_id,title,published_slug,published_work_id FROM media_jobs
      WHERE status='published' AND withdrawn_at IS NULL AND published_slug IS NOT NULL AND published_work_id IS NOT NULL AND length(asr_zip_sha256)=64
      AND (? IS NULL OR job_id=?) ORDER BY published_at DESC LIMIT ? OFFSET ?`,[opts.job_id||null,opts.job_id||null,pg.limit,pg.offset]);
    const candidates=[];
    for(const j of jobs) {
      try{
        const p=await repo.getPublicWork(j.published_slug,j.published_work_id);
        if(!shaOk(p.item?.snapshot_sha256))continue;
        const base=await repo.readMediathequeRevision(a,{slug:j.published_slug,workId:j.published_work_id,expectedSnapshotHash:p.item.snapshot_sha256});
        ordinarySnapshot(base.snapshot);
        candidates.push({job_id:j.job_id,title:j.title,slug:j.published_slug,work_id:j.published_work_id,base_hash:p.item.snapshot_sha256,
          public_url:'/library.html?public_corpus='+encodeURIComponent(j.published_slug)+'&public_work='+encodeURIComponent(j.published_work_id)});
      }catch(e){if(![404,409,410,422].includes(e.status))throw e;}
    }
    return {items:items.slice(0,pg.limit).map(shape),candidates,targets:await targets(id),next_offset:items.length>pg.limit||jobs.length===pg.limit?pg.offset+pg.limit:null};
  }
  async function start(o,b={}) {
    const a=await actor(o), owner=String(a.id);
    if(b.eligible_content!==true||!shaOk(b.expected_base_hash)||!b.job_id||!await validTarget(owner,b.target))fail('REVISION_START_INVALID',422);
    const j=await jobFor(b.job_id);
    if(!validJob(j))fail('REVISION_JOB_INELIGIBLE',409);
    const r={job_id:j.job_id,slug:j.published_slug,work_id:j.published_work_id,base_hash:b.expected_base_hash,source_sha:j.asr_zip_sha256};
    const existing=()=>dbGet(db,"SELECT revision_id,owner_id,target,base_hash,source_sha FROM media_lesson_revisions WHERE job_id=? AND state IN ('editing','preview')",[j.job_id]);
    const replay=async ()=>{
      const x=await existing();
      if(!x)return null;
      if(x.owner_id===owner&&x.target===b.target&&x.base_hash===r.base_hash&&x.source_sha===r.source_sha)return {revision:shape(await load(x.revision_id)),already_started:true};
      fail('REVISION_ALREADY_OPEN',409);
    };
    const p=await repo.readMediathequeRevision(a,hashes(r));
    if(p.snapshotHash!==r.base_hash||!Buffer.isBuffer(p.archiveBytes)||p.archiveBytes.length>MAX_DRAFT_BYTES||p.videoId!==j.video_id)
      fail('REVISION_SNAPSHOT_UNAVAILABLE',409);
    const src=await source(j);
    ordinarySnapshot(p.snapshot);ensureOrdinary([j.title,...src.segments.map(s=>s.text),...(src.raw.editorial||[]).map(s=>s.display_text)]);
    await verifiedBase(p,src);
    const prior=await replay();if(prior)return prior;
    const id='lr_'+randomUUID(), t=now(),draft=sha(json([id,r.base_hash,r.source_sha,b.target,[]]));
    const put=await dbRun(db,`INSERT OR IGNORE INTO media_lesson_revisions
      (revision_id,owner_id,job_id,slug,work_id,target,base_hash,base_edition_id,source_sha,state,draft_hash,base_archive,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,'editing',?,?,?,?
      WHERE EXISTS(SELECT 1 FROM media_jobs WHERE job_id=? AND status='published' AND withdrawn_at IS NULL AND published_slug=? AND published_work_id=? AND asr_zip_sha256=?)`,
      [id,owner,r.job_id,r.slug,r.work_id,b.target,r.base_hash,p.editionId,r.source_sha,draft,p.archiveBytes,t,t,r.job_id,r.slug,r.work_id,r.source_sha]);
    if(!put.changes){const race=await replay();if(race)return race;fail('REVISION_SOURCE_STALE',409);}
    return {revision:shape(await load(id))};
  }
  async function listAssigned(e,opts={}) {
    const target=editorTarget(e),pg=paging(opts);
    if(!target||target==='editor:*'||(typeof e==='object'&&e.role!=='editor'))fail('REVISION_EDITOR_REQUIRED',403);
    const rs=await dbAll(db,"SELECT revision_id,owner_id,job_id,slug,work_id,target,base_hash,source_sha,state,total_rows,draft_hash,preview_hash,published_hash,created_at,updated_at FROM media_lesson_revisions WHERE target=? AND state IN ('editing','preview') ORDER BY created_at DESC,revision_id LIMIT ? OFFSET ?",[target,pg.limit+1,pg.offset]);
    const items=[];
    for(const r of rs.slice(0,pg.limit)) {
      if(typeof e==='object'&&String(e.user_id)!==r.owner_id)continue;
      try{
        await bound(r);
        if(await validTarget(r.owner_id,target)) {
          const base=await repo.readMediathequeRevision(await actor(r.owner_id),hashes(r));
          ordinarySnapshot(base.snapshot);
          await assigned(e,r.revision_id);
          items.push(shape(r));
        }
      }catch(err){if(![404,409,410,422].includes(err.status))throw err;}
    }
    return {items,next_offset:rs.length>pg.limit?pg.offset+pg.limit:null};
  }
  async function readAssigned(e,id,opts={}) {
    const {r,a}=await assigned(e,id),pg=paging(opts);
    const base=await repo.readMediathequeRevision(a,hashes(r));ordinarySnapshot(base.snapshot);
    const x=await dbGet(db,'SELECT rows_json,draft_hash,state FROM media_lesson_revisions WHERE revision_id=?',[id]);
    if(!x||x.draft_hash!==r.draft_hash||x.state!==r.state)fail('REVISION_STALE',409);
    const checkpoint=JSON.parse(x.rows_json);ensureOrdinary(stringValues(checkpoint));
    await repo.readMediathequeRevision(a,hashes(r));
    const current=await assigned(e,id);
    if(current.r.draft_hash!==r.draft_hash||current.r.state!==r.state)fail('REVISION_STALE',409);
    return {revision:{...shape(r),title:base.snapshot?.library?.texts?.[0]?.title},original:page(viewRows(base.snapshot),pg),checkpoint:page(checkpoint,pg)};
  }
  async function readSourcePage(e,id,opts={}) {
    const {r,j,a}=await assigned(e,id),pg=paging(opts);
    const base=await repo.readMediathequeRevision(a,hashes(r));ordinarySnapshot(base.snapshot);
    const s=await source(j);await verifiedBase(base,s);
    ensureOrdinary([j.title,...s.segments.map(v=>v.text),...(s.raw.editorial||[]).map(v=>v.display_text)]);
    const slice=page(s.segments,pg), rows=slice.rows.map(v=>({...v,verified_split_words:wordSpans(s,v.i)}));
    ensureOrdinary(stringValues(rows));
    await repo.readMediathequeRevision(a,hashes(r));
    const current=await assigned(e,id);
    if(current.r.state!==r.state||current.r.draft_hash!==r.draft_hash)fail('REVISION_STALE',409);
    return {revision:shape(r),source:{...slice,rows,sha256:r.source_sha,omitted_count:s.raw.omitted?.length||0,
      editorial:(s.raw.editorial||[]).filter(q=>slice.rows.some(c=>c.start_ms===q.start_ms&&c.end_ms===q.end_ms))
        .map(q=>({start_ms:q.start_ms,end_ms:q.end_ms,display_text:q.display_text,row_only:true}))}};
  }

  async function stage(e,id,b={}) {
    const {a,r,j}=await assigned(e,id);
    if(b.content_eligible!==true||r.base_hash!==b.expected_base_hash||r.source_sha!==b.expected_source_sha||
      !shaOk(b.expected_draft_hash)||!Number.isSafeInteger(b.from)||b.from<0||!Number.isSafeInteger(b.total)||b.total<1||b.total>MAX_ROWS||
      !Array.isArray(b.rows)||!b.rows.length||b.rows.length>MAX_PAGE||b.from+b.rows.length>b.total||
      typeof b.complete!=='boolean'||b.complete!==(b.from+b.rows.length===b.total))
      fail('REVISION_STAGE_INVALID',422);
    const bytes=Buffer.byteLength(json(b.rows));
    if(bytes>2*1024*1024)fail('REVISION_STAGE_SIZE',413);
    const key=sha(json([b.from,b.total,b.rows,b.complete,b.expected_draft_hash]));
    const record=await dbGet(db,'SELECT rows_json,page_receipts_json,draft_hash,state,total_rows FROM media_lesson_revisions WHERE revision_id=?',[id]);
    const keys=JSON.parse(record.page_receipts_json);
    if(keys.includes(key)){await repo.readMediathequeRevision(a,hashes(r));return {revision:shape(await load(id)),already_staged:true};}
    if(record.state!=='editing'||record.draft_hash!==b.expected_draft_hash||
      b.expected_draft_hash!==r.draft_hash||(record.total_rows!=null&&record.total_rows!==b.total))fail('REVISION_STALE',409);
    const prior=JSON.parse(record.rows_json);
    if(prior.length!==b.from)fail('REVISION_STAGE_OFFSET',409,{expected_from:prior.length});
    const base=await repo.readMediathequeRevision(a,hashes(r)),src=await source(j);
    ordinarySnapshot(base.snapshot);ensureOrdinary([j.title,...src.segments.map(z=>z.text),...stringValues(b.rows)]);
    const rows=prior.concat(b.rows.map((x,i)=>readRow(x,b.from+i,src)));
    validateCoverage(rows,src,b.complete);
    const rowsJson=json(rows);
    if(Buffer.byteLength(rowsJson)>MAX_DRAFT_BYTES)fail('REVISION_STAGE_SIZE',413);
    const digest=sha(json([id,r.base_hash,r.source_sha,r.target,rows]));
    let archive=null,preview=null;
    if(b.complete) {
      // Recheck the exact current source of the baseline rather than trusting mutable job display metadata.
      if(base.audioSha!==src.audio.sha256||base.videoId!==j.video_id)fail('REVISION_SOURCE_STALE',409);
      const trial=await buildMediaArchive({job:{...j,editor_asr_binding:{asrSha:r.source_sha}},segments:src.segments,
        audio:src.audio,rows:{},revisionRows:rows.map((z,i)=>({...z,i})),label:'revision:'+r.target,
        title:base.snapshot?.library?.texts?.[0]?.title,exportedAt:r.created_at,revisionBase:await verifiedBase(base,src)});
      archive=trial.bytes;
      if(archive.length>MAX_DRAFT_BYTES)fail('REVISION_STAGE_SIZE',413);
      preview=await repo.previewMediathequeRevision(a,hashes(r),archive,internal(j,src,rows));
    }
    const current=await assigned(e,id);
    if(current.r.draft_hash!==r.draft_hash||current.r.state!=='editing')fail('REVISION_STALE',409);
    const update=await dbRun(db,`UPDATE media_lesson_revisions SET rows_json=?,total_rows=?,draft_hash=?,page_receipts_json=?,state=?,candidate_archive=?,preview_hash=?,preview_json=?,updated_at=?
      WHERE revision_id=? AND state='editing' AND draft_hash=? AND EXISTS(SELECT 1 FROM media_jobs j WHERE j.job_id=media_lesson_revisions.job_id
      AND j.status='published' AND j.withdrawn_at IS NULL AND j.asr_zip_sha256=media_lesson_revisions.source_sha
      AND j.published_slug=media_lesson_revisions.slug AND j.published_work_id=media_lesson_revisions.work_id)`,
      [rowsJson,b.total,digest,json([...keys,key]),preview?'preview':'editing',archive,preview?.previewHash||null,preview?json(preview):null,now(),id,r.draft_hash]);
    if(!update.changes)fail('REVISION_STALE',409);
    return {revision:shape(await load(id)),staged_rows:rows.length};
  }
  async function rollbackPreview(a,r,j,src,baseArchive) {
    const ev=internal(j,src);
    ev.historicalOrigin={editionId:r.base_edition_id,snapshotHash:r.base_hash};
    ev.validateCandidate=(x)=> {
      const parsed=x?.parsed||x;
      const rows=viewRows(parsed.snapshot);
      ordinarySnapshot(parsed.snapshot);
      return {rows:rows.length,historical:true};
    };
    let exact;
    ev.capturePreview=x=>{exact=x;};
    const p=await repo.previewMediathequeRevision(a,previewArgs(r,r.published_hash),baseArchive,ev);
    return {p,ev,exact};
  }
  async function detail(o,id,opts={}) {
    const {a,r}=await own(o,id),pg=paging(opts);
    const result=shape(r);
    if(!['editing','preview','published'].includes(r.state))return {revision:result};
    const j=await bound(r);
    const current=await repo.readMediathequeRevision(a,previewArgs(r,r.state==='published'?r.published_hash:r.base_hash));
    ordinarySnapshot(current.snapshot);
    result.title=current.snapshot?.library?.texts?.[0]?.title||j.title;
    result.current_hash=current.snapshotHash;
    const x=await dbGet(db,'SELECT candidate_archive,base_archive,rows_json,preview_json,draft_hash,state FROM media_lesson_revisions WHERE revision_id=?',[id]);
    if(x.draft_hash!==r.draft_hash||x.state!==r.state)fail('REVISION_STALE',409);
    const src=await source(j);
    if(r.state==='editing') {
      result.summary={source_segments:src.segments.length,staged_rows:JSON.parse(x.rows_json).length,total_rows:r.total_rows};
    } else if(r.state==='preview') {
      const staged=JSON.parse(x.rows_json);
      let exact;
      const p=await repo.previewMediathequeRevision(a,hashes(r),x.candidate_archive,{...internal(j,src,staged),capturePreview:v=>{exact=v;}});
      if(!exact||p.previewHash!==r.preview_hash)fail('REVISION_STALE',409);
      const diff=differences(viewRows(exact.before),viewRows(exact.after));
      for(const item of diff)if(item.new){const z=staged[item.new.order_index];if(z)item.evidence={kind:z.evidence,source_from:z.source_from,source_to:z.source_to,row_only:z.row_only};}
      result.summary={...p.quality,...Object.fromEntries(['retained','changed','added','removed'].map(k=>[k,diff.filter(d=>d.kind===k).length]))};
      result.diff=page(diff,pg);
    } else {
      const rollback=await rollbackPreview(a,r,j,src,x.base_archive);
      if(!rollback.exact)fail('REVISION_SNAPSHOT_UNAVAILABLE',409);
      result.rollback_preview_hash=rollback.p.previewHash;
      result.rollback_diff=page(differences(viewRows(rollback.exact.before),viewRows(rollback.exact.after)),pg);
    }
    return {revision:result};
  }
  async function publish(o,id,b={}) {
    const {a,r}=await own(o,id),j=await bound(r);
    if(b.approved_content!==true||b.expected_base_hash!==r.base_hash||b.expected_draft_hash!==r.draft_hash||
      !shaOk(b.expected_preview_hash)||b.expected_preview_hash!==r.preview_hash)fail('REVISION_STALE',409);
    if(r.state==='published'&&r.receipt_json) {
      await repo.readMediathequeRevision(a,previewArgs(r,r.published_hash));
      return {revision:shape(r),receipt:JSON.parse(r.receipt_json),already_published:true};
    }
    if(r.state!=='preview'||!await validTarget(r.owner_id,r.target))fail('REVISION_STATE',409);
    const src=await source(j),x=await dbGet(db,'SELECT candidate_archive,rows_json FROM media_lesson_revisions WHERE revision_id=? AND state=\'preview\' AND draft_hash=?',[id,r.draft_hash]);
    if(!Buffer.isBuffer(x?.candidate_archive))fail('REVISION_STALE',409);
    const staged=JSON.parse(x.rows_json);
    ensureOrdinary([j.title,...src.segments.map(z=>z.text),...stringValues(staged)]);
    const receipt=await repo.applyMediathequeRevision(a,{...hashes(r),expectedPreviewHash:r.preview_hash},x.candidate_archive,internal(j,src,staged),
      {idempotencyKey:'lesson-revision:publish:'+id,beforeCommit:async (tx,out)=>{
        // Fenced to an active target, owner, queue status and source even if state changes during prepare.
        await actor(r.owner_id);
        if(!await validTarget(r.owner_id,r.target))fail('REVISION_STATE',409);
        const hit=await dbRun(tx,`UPDATE media_lesson_revisions SET state='published',published_hash=?,receipt_json=?,candidate_archive=NULL,rows_json='[]',updated_at=?
          WHERE revision_id=? AND state='preview' AND base_hash=? AND draft_hash=? AND preview_hash=?
          AND EXISTS(SELECT 1 FROM media_jobs j WHERE j.job_id=media_lesson_revisions.job_id AND j.withdrawn_at IS NULL
          AND j.status='published' AND j.asr_zip_sha256=media_lesson_revisions.source_sha
          AND j.published_slug=media_lesson_revisions.slug AND j.published_work_id=media_lesson_revisions.work_id)`,
          [out.snapshotHash,json(out),now(),id,r.base_hash,r.draft_hash,r.preview_hash]);
        if(!hit.changes)fail('REVISION_STALE',409);
      }});
    return {revision:shape(await load(id)),receipt};
  }
  async function reject(o,id,b={}) {
    const {r}=await own(o,id);
    if(!shaOk(b.expected_draft_hash)||b.expected_draft_hash!==r.draft_hash)fail('REVISION_STALE',409);
    if(r.state==='rejected')return {revision:shape(r),already_rejected:true};
    const hit=await dbRun(db,`UPDATE media_lesson_revisions SET state='rejected',base_archive=NULL,candidate_archive=NULL,rows_json='[]',preview_json=NULL,updated_at=?
      WHERE revision_id=? AND state IN ('editing','preview') AND draft_hash=?`,[now(),id,r.draft_hash]);
    if(!hit.changes)fail('REVISION_STATE',409);
    return {revision:shape(await load(id))};
  }
  async function rollback(o,id,b={}) {
    const {a,r}=await own(o,id),j=await bound(r);
    const verify=()=>b.approved_content===true&&b.expected_current_hash===r.published_hash&&shaOk(b.expected_rollback_preview_hash);
    if(!verify())fail('REVISION_STALE',409);
    if(r.state==='rolled_back'&&r.rollback_receipt_json) {
      const saved=JSON.parse(r.rollback_receipt_json);
      if(saved.approved_preview_hash!==b.expected_rollback_preview_hash)fail('REVISION_STALE',409);
      await repo.readMediathequeRevision(a,previewArgs(r,saved.snapshotHash));
      return {revision:shape(r),receipt:saved,already_rolled_back:true};
    }
    if(r.state!=='published')fail('REVISION_STATE',409);
    const x=await dbGet(db,"SELECT base_archive FROM media_lesson_revisions WHERE revision_id=? AND state='published'",[id]);
    if(!Buffer.isBuffer(x?.base_archive))fail('REVISION_SNAPSHOT_UNAVAILABLE',409);
    const {p,ev}=await rollbackPreview(a,r,j,await source(j),x.base_archive);
    if(p.previewHash!==b.expected_rollback_preview_hash)fail('REVISION_STALE',409);
    const receipt=await repo.applyMediathequeRevision(a,{...previewArgs(r,r.published_hash),expectedPreviewHash:p.previewHash},x.base_archive,ev,
      {idempotencyKey:'lesson-revision:rollback:'+id,beforeCommit:async (tx,out)=>{
        await actor(r.owner_id);
        const hit=await dbRun(tx,`UPDATE media_lesson_revisions SET state='rolled_back',rollback_receipt_json=?,base_archive=NULL,updated_at=?
          WHERE revision_id=? AND state='published' AND published_hash=?
          AND EXISTS(SELECT 1 FROM media_jobs j WHERE j.job_id=media_lesson_revisions.job_id AND j.withdrawn_at IS NULL
          AND j.status='published' AND j.asr_zip_sha256=media_lesson_revisions.source_sha
          AND j.published_slug=media_lesson_revisions.slug AND j.published_work_id=media_lesson_revisions.work_id)`,
          [json({...out,approved_preview_hash:p.previewHash}),now(),id,r.published_hash]);
        if(!hit.changes)fail('REVISION_STALE',409);
      }});
    return {revision:shape(await load(id)),receipt};
  }
  return {list,start,detail,publish,reject,rollback,listAssigned,readAssigned,readSource:readSourcePage,stage};
}
module.exports={createLessonRevisionService};
