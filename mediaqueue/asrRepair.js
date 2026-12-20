'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {dbAll,dbGet,dbRun} = require('../db/newsRepo');
const {inspect} = require('./mentorCourse');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const hash = s => /^[0-9a-f]{64}$/.test(typeof s === 'string' ? s : '');
const id = s => typeof s === 'string' && /^[\w-]{16,96}$/.test(s);
const token = () => crypto.randomBytes(24).toString('hex');

function createAsrRepair({db,asrDir,now,ErrorClass,verifyPreflightArchive}) {
  const err = (code,status=409) => { throw new ErrorClass('MEDIA_ASR_REPAIR_'+code,status); };
  const get = (q,p=[]) => dbGet(db,q,p);
  const run = (q,p=[]) => dbRun(db,q,p);
  const iso = (t=now()) => new Date(t).toISOString();
  const filename = digest => path.join(asrDir,digest+'.zip');
  const select = `SELECT j.*,t.task_id,t.user_id,t.audience,t.review_zip IS NOT NULL has_review,t.review_sha,
    a.audio_sha,a.video_id asset_video,a.user_id asset_owner
    FROM media_jobs j JOIN mentor_tasks t ON t.task_id=json_extract(j.mentor_json,'$.task_id') AND t.job_id=j.job_id
    JOIN mentor_assets a ON a.asset_id=t.asset_id WHERE j.job_id=?`;
  async function eligible(jobId,owner,expected) {
    const r = await get(select,[jobId]);
    if (!r || r.source!=='owner' || r.created_by!==owner || r.user_id!==owner || r.asset_owner!==owner ||
      r.audience!=='public' || !r.mentor_json || !JSON.parse(r.mentor_json).rights_at) err('NOT_FOUND',404);
    if (!['asr_ready','failed_publish'].includes(r.status) || r.upload_count!==0 || r.archive_sha256!==null ||
      r.published_slug!==null || r.published_work_id!==null || r.published_at!==null || r.withdrawn_at!==null ||
      r.lease_key_id!==null || r.lease_until!==null || r.dot_lease_until!==null || r.has_review || r.review_sha ||
      !hash(r.asr_zip_sha256) || !hash(r.audio_sha) || r.asset_video!==r.video_id ||
      r.url!=='https://www.youtube.com/watch?v='+r.video_id ||
      (expected && (r.asr_zip_sha256!==expected.expected_sha || r.asr_repair_count!==expected.expected_count ||
        r.status!==expected.expected_status || r.task_id!==expected.task_id || r.video_id!==expected.video_id ||
        r.audio_sha!==expected.audio_sha))) err('STALE');
    return r;
  }
  async function oldArchive(r) {
    let b;
    try {b=await fs.readFile(filename(r.asr_zip_sha256));} catch(e) { if(e.code==='ENOENT') err('ORIGINAL_MISSING'); throw e; }
    if(sha(b)!==r.asr_zip_sha256) err('ORIGINAL_MISSING');
    const m = inspect(b,{sha256:r.asr_zip_sha256,video_id:r.video_id,duration_sec:r.duration_sec});
    if(m.audio!==r.audio_sha) err('SOURCE');
    return m;
  }
  async function row(requestId,owner) {
    if(!id(requestId)) err('INPUT',400);
    const r=await get('SELECT * FROM media_asr_repairs WHERE request_id=?',[requestId]);
    if(!r || (owner!==undefined && r.owner_id!==owner)) err('NOT_FOUND',404);
    return r;
  }
  const summary = (r,owner = true) => ({
    request_id:r.request_id,job_id:r.job_id,status:r.status,video_id:r.video_id,audio_sha256:r.audio_sha,reason:r.reason,
    ...(owner?{owner_token:r.owner_token}:{}),
    previous_asr_sha256:r.expected_sha, new_asr_sha256:r.candidate_sha, previous_revision:r.expected_count+1,
    candidate_bytes:r.candidate_bytes, evidence:r.evidence_json?JSON.parse(r.evidence_json):null
  });
  async function create(jobId,owner,{request_id:key,expected_asr_sha256:old,reason:inputReason}={}) {
    const reason=typeof inputReason==='string'?inputReason.trim():'';
    if(!id(key)||!hash(old)||!reason||reason.length>240||/[\u0000-\u001f\u007f]/.test(reason)) err('INPUT',400);
    let prior=await get('SELECT * FROM media_asr_repairs WHERE request_id=?',[key]);
    if(prior) {
      if(prior.owner_id!==owner || prior.job_id!==jobId || prior.expected_sha!==old || prior.reason!==reason) err('STALE');
      return summary(prior);
    }
    const r=await eligible(jobId,owner);
    if(r.asr_zip_sha256!==old) err('STALE');
    await oldArchive(r);
    const t=iso();
    const u=await run(`INSERT OR IGNORE INTO media_asr_repairs(request_id,job_id,owner_id,task_id,expected_status,expected_sha,expected_count,video_id,audio_sha,reason,owner_token,status,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,'requested',?,? WHERE EXISTS(SELECT 1 FROM media_jobs WHERE job_id=? AND status=? AND asr_zip_sha256=? AND asr_repair_count=? AND dot_lease_until IS NULL)`,
      [key,jobId,owner,r.task_id,r.status,old,r.asr_repair_count,r.video_id,r.audio_sha,reason,token(),t,t,jobId,r.status,old,r.asr_repair_count]);
    prior=await get('SELECT * FROM media_asr_repairs WHERE request_id=?',[key]);
    if(!prior || prior.owner_id!==owner || prior.job_id!==jobId || prior.expected_sha!==old || prior.reason!==reason) err(u.changes ? 'INTERNAL' : 'BUSY');
    return summary(prior);
  }
  async function claim(jobId,requestId,worker) {
    const p=await row(requestId);
    if(p.job_id!==jobId || p.status!=='requested') err('STALE');
    await eligible(jobId,p.owner_id,p);
    const generation=token(), until=iso(now()+60*60*1000), t=iso();
    const u=await run(`UPDATE media_asr_repairs SET worker_key=?,worker_generation=?,worker_until=?,updated_at=?
        WHERE request_id=? AND status='requested' AND (worker_until IS NULL OR worker_until<=?)`,
      [worker,generation,until,t,requestId,t]);
    const active=await row(requestId);
    if(!u.changes && (active.status!=='requested' || active.worker_key!==worker || !active.worker_generation || active.worker_until<=t)) err('BUSY');
    return {...summary(active,false), worker_generation:active.worker_generation, worker_until:active.worker_until};
  }
  async function storeVerified(dir,dst,digest,bytes) {
    // A complete, flushed write replaces only a vacant content address. Concurrent
    // workers can stage the same digest, and their verified byte content is identical.
    await fs.mkdir(dir,{recursive:true});
    const tmp=path.join(dir,'.repair-'+token());
    const readExisting=()=>fs.readFile(dst).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    const before=await readExisting();
    if(before && sha(before)!==digest) err('STORAGE');
    if(!before){
      try {
        const f=await fs.open(tmp,'wx');
        try {await f.writeFile(bytes);await f.sync();} finally {await f.close();}
        const raced=await readExisting();
        if(raced && sha(raced)!==digest) err('STORAGE');
        if(!raced) {
          try{await fs.rename(tmp,dst);}
          catch(e){const current=await readExisting();if(!current || sha(current)!==digest)throw e;}
        }
      } finally { await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;}); }
    }
    if(sha(await fs.readFile(dst))!==digest) err('STORAGE');
  }
  async function stage(jobId,requestId,worker,generation,bytes,attestation) {
    const r=await row(requestId);
    if(r.job_id!==jobId || r.worker_key!==worker || r.worker_generation!==generation ||
      !['requested','staged'].includes(r.status) || !r.worker_until || r.worker_until<=iso()) err('LEASE');
    if(!Buffer.isBuffer(bytes) || !bytes.length || bytes.length>50*1024*1024) err('INPUT',400);
    const digest=sha(bytes);
    if(digest===r.expected_sha) err('NO_CHANGE');
    if(await get("SELECT 1 ok FROM media_asr_repairs WHERE job_id=? AND status='applied' AND (candidate_sha=? OR expected_sha=?)",[jobId,digest,digest])) err('REUSED');
    const j=await eligible(jobId,r.owner_id,r);
    const old=await oldArchive(j);
    const reviewed=inspect(bytes,{sha256:digest,video_id:r.video_id,duration_sec:j.duration_sec});
    if(reviewed.audio!==r.audio_sha) err('SOURCE');
    let proof;
    try{proof=verifyPreflightArchive(bytes,j,attestation);}
    catch(e){if(e instanceof ErrorClass)err('PROOF',422);throw e;}
    if(proof.audio_sha256!==r.audio_sha) err('SOURCE');
    if(r.status==='staged'){if(r.candidate_sha===digest)return summary(r,false);err('STALE');}
    await storeVerified(asrDir,filename(digest),digest,bytes);
    const evidence = proof.mode==='audio_only'
      ? {mode:'audio_only',caption_state:'confirmed_absent',inventory_sha256:proof.inventory_sha256}
      : {mode:'iw-orig',captions:proof.captions,captions_sha256:proof.captions_sha256};
    const data={before:old.metrics,after:reviewed.metrics,accuracy_validated:false,
      preflight:{version:proof.version,...evidence,unresolved:0}};
    const t=iso(), u=await run(`UPDATE media_asr_repairs SET status='staged',candidate_sha=?,candidate_bytes=?,evidence_json=?,owner_token=?,updated_at=?
      WHERE request_id=? AND status='requested' AND worker_key=? AND worker_generation=? AND worker_until>?
        AND EXISTS(SELECT 1 FROM media_jobs j WHERE j.job_id=media_asr_repairs.job_id
          AND j.status=media_asr_repairs.expected_status AND j.asr_zip_sha256=media_asr_repairs.expected_sha
          AND j.asr_repair_count=media_asr_repairs.expected_count AND j.dot_lease_until IS NULL AND j.upload_count=0)`,
      [digest,bytes.length,JSON.stringify(data),token(),t,requestId,worker,generation,t]);
    const final=await row(requestId);
    if(!u.changes && !(final.status==='staged' && final.candidate_sha===digest && final.worker_generation===generation)) err('STALE');
    return summary(final,false);
  }
  async function preview(jobId,requestId,owner) {
    const p=await row(requestId,owner);
    if(p.job_id!==jobId) err('NOT_FOUND',404);
    return summary(p);
  }
  async function confirm(jobId,requestId,owner,{expected_asr_sha256:old,candidate_asr_sha256:digest,owner_token:ownerToken}={}) {
    const p=await row(requestId,owner);
    if(p.job_id!==jobId || p.expected_sha!==old || !hash(digest) || p.candidate_sha!==digest || p.owner_token!==ownerToken) err('STALE');
    if(p.status==='applied') return {...summary(p),repeat:true};
    if(p.status!=='staged') err('STALE');
    const j=await eligible(jobId,owner,p); await oldArchive(j);
    let b;
    try { b=await fs.readFile(filename(digest)); } catch(e) { if(e.code==='ENOENT') err('STORAGE'); throw e; }
    if(b.length!==p.candidate_bytes || sha(b)!==digest) err('STORAGE');
    let u;
    try { u=await run("UPDATE media_asr_repairs SET status='applied',updated_at=? WHERE request_id=? AND status='staged' AND candidate_sha=? AND expected_sha=? AND owner_token=?",[iso(),requestId,digest,old,ownerToken]); }
    catch(e) {if(String(e.message).includes('ASR_REPAIR_STALE')) err('STALE');throw e;}
    const final=await row(requestId,owner);
    if(final.status!=='applied') err('STALE');
    return {...summary(final),repeat:!u.changes};
  }
  async function cancel(jobId,requestId,owner,{owner_token:ownerToken}={}) {
    const p=await row(requestId,owner);
    if(p.job_id!==jobId) err('NOT_FOUND',404);
    if(!ownerToken || p.owner_token!==ownerToken) err('STALE');
    await run("UPDATE media_asr_repairs SET status='cancelled',updated_at=? WHERE request_id=? AND owner_token=? AND status IN ('requested','staged')",[iso(),requestId,ownerToken]);
    const r=await row(requestId,owner);
    if(r.status!=='cancelled') err('STALE');
    return summary(r);
  }
  async function describe(jobId,owner) {
    const j=await get(select,[jobId]);
    if(!j || j.created_by!==owner || j.user_id!==owner || j.asset_owner!==owner || j.audience!=='public' ||
      j.source!=='owner' || j.published_at || j.published_slug || j.published_work_id) err('NOT_FOUND',404);
    const r=await get('SELECT * FROM media_asr_repairs WHERE owner_id=? AND job_id=? ORDER BY rowid DESC LIMIT 1',[owner,jobId]);
    let canRequest=false,canConfirm=false;
    try{await eligible(jobId,owner);canRequest=!(r && ['requested','staged'].includes(r.status));
      if(r?.status==='staged'){await eligible(jobId,owner,r);canConfirm=true;}}
    catch(e){if(!(e instanceof ErrorClass))throw e;}
    return {job_id:j.job_id,video_id:j.video_id,title:j.title,status:j.status,current_asr_sha256:j.asr_zip_sha256,can_request:canRequest,can_confirm:canConfirm,
      can_resume:j.asr_repair_count>0 && j.status==='publishing' && hash(j.archive_sha256),archive_sha256:j.status==='publishing'?j.archive_sha256:null,
      repair:r?summary(r):null};
  }
  async function forQueue(owner,jobs) {
    const tracked=await dbAll(db,`SELECT job_id,status FROM media_asr_repairs WHERE owner_id=? AND rowid IN
      (SELECT MAX(rowid) FROM media_asr_repairs WHERE owner_id=? GROUP BY job_id)`,[owner,owner]);
    const byId=new Map(tracked.map(r=>[r.job_id,r.status]));
    return jobs.map(j=>{
      if(j.created_by!==owner || j.source!=='owner' || !j.mentor?.rights_at || j.published_at || j.published_slug ||
        j.published_work_id || ['published','withdrawn','cancelled'].includes(j.status)) return j;
      const status=byId.get(j.job_id)||null;
      const canStart=['asr_ready','failed_publish'].includes(j.status) && !j.dot_lease_until && !j.upload_count && !j.archive_sha256 && hash(j.asr_zip_sha256);
      if(!canStart && !['requested','staged'].includes(status) && !(j.asr_repair_count>0 && j.status==='publishing')) return j;
      return {...j,owner_asr_repair:{status}};
    });
  }
  const learningDir=path.join(path.dirname(asrDir),'repair-learning');
  async function savePublication(jobId,editor,bytes,source) {
    const j=await get('SELECT * FROM media_jobs WHERE job_id=?',[jobId]);
    if(!j || !j.asr_repair_count) return;
    if(j.dot_editor_id!==editor || !source?.generation || source.generation!==j.dot_lease_generation ||
       source.asrSha!==j.asr_zip_sha256 || !['dot_taken','publishing'].includes(j.status)) err('EDITOR_STALE');
    const digest=sha(bytes);
    if(j.status==='publishing' && digest!==j.archive_sha256) err('STALE');
    await storeVerified(learningDir,path.join(learningDir,digest+'.zip'),digest,bytes);
  }
  async function recovery(jobId,owner,{expected_asr_sha256:old,expected_archive_sha256:digest}={}) {
    const j=await get(select,[jobId]);
    if(!j || j.source!=='owner' || j.created_by!==owner || j.user_id!==owner || j.asset_owner!==owner ||
      j.audience!=='public' || !j.mentor_json || !JSON.parse(j.mentor_json).rights_at) err('NOT_FOUND',404);
    if(!j.asr_repair_count || !['publishing','published'].includes(j.status) || !hash(old) || !hash(digest) ||
      j.asr_zip_sha256!==old || j.archive_sha256!==digest || !j.dot_editor_id || !j.dot_lease_generation) err('STALE');
    let bytes;
    try{bytes=await fs.readFile(path.join(learningDir,digest+'.zip'));}catch(e){if(e.code==='ENOENT')err('STORAGE');throw e;}
    if(!bytes.length || sha(bytes)!==digest)err('STORAGE');
    return {editorId:j.dot_editor_id, bytes, source:{asrSha:old,generation:j.dot_lease_generation}};
  }
  return {create,claim,stage,preview,describe,forQueue,confirm,cancel,savePublication,recovery};
}
module.exports={createAsrRepair};
