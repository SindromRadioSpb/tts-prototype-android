'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {dbAll,dbGet,dbRun} = require('../db/newsRepo');
const {inspect} = require('./mentorCourse');
const targeted=require('./asrTargetedRevision');
const modelReview=require('./asrModelReview');
const sha = b => crypto.createHash('sha256').update(b).digest('hex');
const hash = s => /^[0-9a-f]{64}$/.test(typeof s === 'string' ? s : '');
const id = s => typeof s === 'string' && /^[\w-]{16,96}$/.test(s);
const token = () => crypto.randomBytes(24).toString('hex');

function createAsrRepair({db,asrDir,now,ErrorClass,verifyPreflightArchive,targetedEnabled=false,modelReviewEnabled=false}) {
  const err = (code,status=409) => { throw new ErrorClass('MEDIA_ASR_REPAIR_'+code,status); };
  const get = (q,p=[]) => dbGet(db,q,p);
  const run = (q,p=[]) => dbRun(db,q,p);
  const iso = (t=now()) => new Date(t).toISOString();
  const filename = digest => path.join(asrDir,digest+'.zip');
  const ensureTargeted=()=>{if(!targetedEnabled)err('TARGETED_DISABLED',409);};
  const ensureModel=()=>{ensureTargeted();if(!modelReviewEnabled)err('MODEL_REVIEW_DISABLED',409);};
  const activeReviewer=async(owner,who)=>typeof who==='string'&&/^editor:[\w-]{1,96}$/.test(who)&&await get("SELECT editor_id FROM news_editors WHERE editor_id=? AND created_by=? AND status='ACTIVE'",[who.slice(7),owner]);
  const modelReviewers=async owner=>modelReviewEnabled?(await dbAll(db,"SELECT editor_id,label FROM news_editors WHERE created_by=? AND status='ACTIVE' ORDER BY editor_id",[owner])).map(x=>({id:'editor:'+x.editor_id,label:x.label})):[];
  const checked=fn=>{try{return fn();}catch(e){if(['MEDIA_ASR_TARGETED_INVALID','MEDIA_ASR_MODEL_REVIEW_INVALID'].includes(e.code))throw new ErrorClass(e.code,422,e.detail);throw e;}};
  async function exactBytes(digest){let b;try{b=await fs.readFile(filename(digest));}catch(e){if(e.code==='ENOENT')err('ORIGINAL_MISSING');throw e;}if(sha(b)!==digest)err('ORIGINAL_MISSING');return b;}
  async function targetParent(r){return checked(()=>targeted.readParent(r.bytes,r.video_id,r.audio_sha));}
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
    const m = inspect(b,{sha256:r.asr_zip_sha256,video_id:r.video_id,duration_sec:r.duration_sec},{allowTargeted:true});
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
    candidate_bytes:r.candidate_bytes, evidence:r.evidence_json?JSON.parse(r.evidence_json):null,
    mode:r.mode||'standard',scope:r.scope_json?JSON.parse(r.scope_json):null,evidence_sha256:r.evidence_sha||null,review_sha256:r.review_sha||null,review_status:r.review_status||null,review:r.review_json?JSON.parse(r.review_json):null,review_mode:r.review_mode||'standard',reviewer_id:r.reviewer_id||null,model_review_status:r.model_review_status||null
  });
  async function create(jobId,owner,{request_id:key,expected_asr_sha256:old,reason:inputReason,mode='standard',expected_revision,source_rows,review_mode='standard',reviewer_id=null}={}) {
    const reason=typeof inputReason==='string'?inputReason.trim():'';
    if(!id(key)||!hash(old)||!reason||reason.length>240||/[\u0000-\u001f\u007f]/.test(reason)) err('INPUT',400);
    if(!['standard','targeted_v1'].includes(mode))err('INPUT',400);
    if(mode==='targeted_v1')ensureTargeted();
    if(!['standard','editorial_model_review'].includes(review_mode))err('INPUT',400);
    if(review_mode==='editorial_model_review'){ensureModel();if(mode!=='targeted_v1'||!await activeReviewer(owner,reviewer_id))err('MODEL_REVIEWER',403);}else if(reviewer_id!==null)err('INPUT',400);
    if(mode==='standard'&&(expected_revision!==undefined||source_rows!==undefined))err('INPUT',400);
    let prior=await get('SELECT * FROM media_asr_repairs WHERE request_id=?',[key]);
    if(prior) {
      if(prior.owner_id!==owner || prior.job_id!==jobId || prior.expected_sha!==old || prior.reason!==reason || prior.mode!==mode || prior.review_mode!==review_mode || prior.reviewer_id!==reviewer_id || (mode==='targeted_v1'&&(expected_revision!==prior.expected_count+1||targeted.canonical(source_rows)!==targeted.canonical(JSON.parse(prior.scope_json))))) err('STALE');
      return summary(prior);
    }
    const r=await eligible(jobId,owner);
    if(r.asr_zip_sha256!==old) err('STALE');
    await oldArchive(r);
    let scope=null;
    if(mode==='targeted_v1'){if(expected_revision!==r.asr_repair_count+1)err('STALE');const parent=await targetParent({...r,bytes:await exactBytes(old)});scope=checked(()=>targeted.validateScope(parent,source_rows));}
    const t=iso();
    const u=await run(`INSERT OR IGNORE INTO media_asr_repairs(request_id,job_id,owner_id,task_id,expected_status,expected_sha,expected_count,video_id,audio_sha,reason,owner_token,status,created_at,updated_at,mode,scope_json,review_status,review_mode,reviewer_id,model_review_status)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,'requested',?,?,?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM media_jobs WHERE job_id=? AND status=? AND asr_zip_sha256=? AND asr_repair_count=? AND dot_lease_until IS NULL)`,
      [key,jobId,owner,r.task_id,r.status,old,r.asr_repair_count,r.video_id,r.audio_sha,reason,token(),t,t,mode,scope?JSON.stringify(scope):null,scope?'pending':null,review_mode,reviewer_id,review_mode==='editorial_model_review'?'pending':null,jobId,r.status,old,r.asr_repair_count]);
    prior=await get('SELECT * FROM media_asr_repairs WHERE request_id=?',[key]);
    if(!prior || prior.owner_id!==owner || prior.job_id!==jobId || prior.expected_sha!==old || prior.reason!==reason || prior.mode!==mode || prior.review_mode!==review_mode || prior.reviewer_id!==reviewer_id || (scope&&targeted.canonical(scope)!==targeted.canonical(JSON.parse(prior.scope_json)))) err(u.changes ? 'INTERNAL' : 'BUSY');
    return summary(prior);
  }
  async function claim(jobId,requestId,worker) {
    const p=await row(requestId);
    if(p.job_id!==jobId || p.status!=='requested') err('STALE');
    const j=await eligible(jobId,p.owner_id,p);
    let parent=null;if(p.mode==='targeted_v1'){ensureTargeted();if(!await get("SELECT 1 ok FROM news_relay_keys WHERE key_id=? AND created_by=? AND status='ACTIVE'",[worker,p.owner_id]))err('NOT_FOUND',404);parent=await targetParent({...j,bytes:await exactBytes(p.expected_sha)});}
    const generation=token(), until=iso(now()+60*60*1000), t=iso();
    const u=await run(`UPDATE media_asr_repairs SET worker_key=?,worker_generation=?,worker_until=?,updated_at=?
        WHERE request_id=? AND status='requested' AND (worker_until IS NULL OR worker_until<=?)`,
      [worker,generation,until,t,requestId,t]);
    const active=await row(requestId);
    if(!u.changes && (active.status!=='requested' || active.worker_key!==worker || !active.worker_generation || active.worker_until<=t)) err('BUSY');
    return {...summary(active,false), worker_generation:active.worker_generation, worker_until:active.worker_until,...(parent?{parent:parent.pins,source_rows:JSON.parse(p.scope_json)}:{})};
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
    if(r.mode!=='standard')err('TARGETED_ROUTE',409);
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
  async function stageTargeted(jobId,requestId,worker,generation,envelope) {
    ensureTargeted();const r=await row(requestId);
    if(!await get("SELECT 1 ok FROM news_relay_keys WHERE key_id=? AND created_by=? AND status='ACTIVE'",[worker,r.owner_id]))err('NOT_FOUND',404);
    if(r.mode!=='targeted_v1'||r.job_id!==jobId||r.worker_key!==worker||r.worker_generation!==generation||!['requested','staged'].includes(r.status)||!r.worker_until||r.worker_until<=iso())err('LEASE');
    const j=await eligible(jobId,r.owner_id,r),before=await oldArchive(j),parent=await targetParent({...j,bytes:await exactBytes(r.expected_sha)});
    const projected=checked(()=>targeted.project(parent,r.video_id,JSON.parse(r.scope_json),envelope,{modelReview:r.review_mode==='editorial_model_review'}));
    if(r.status==='staged'){if(r.evidence_sha===projected.evidence_sha256)return summary(r,false);err('STALE');}
    const bytes=checked(()=>targeted.createCandidate(parent,envelope,projected)),digest=sha(bytes);
    if(digest===r.expected_sha||await get("SELECT 1 ok FROM media_asr_repairs WHERE job_id=? AND status='applied' AND (candidate_sha=? OR expected_sha=?)",[jobId,digest,digest]))err('REUSED');
    const reviewed=inspect(bytes,{sha256:digest,video_id:r.video_id,duration_sec:j.duration_sec},{allowTargeted:true});if(reviewed.audio!==r.audio_sha)err('SOURCE');
    await storeVerified(asrDir,filename(digest),digest,bytes);
    const ledger=r.review_mode==='editorial_model_review'?checked(()=>modelReview.makeLedger(parent,projected,envelope,digest)):null;
    if(ledger){ensureModel();if(!await activeReviewer(r.owner_id,r.reviewer_id))err('MODEL_REVIEWER',403);}
    const data={before:before.metrics,after:reviewed.metrics,accuracy_validated:false,changes:projected.changes,observations:projected.observations,review_gate:projected.review_gate,full_source_coverage:projected.full_source_coverage,model_review_ledger:modelReview.summary(ledger)};
    const receipt=!ledger&&projected.review_gate!=='human_audio'?{request_id:requestId,reviewer:projected.review_gate==='independent_ctc'?'server-independent-ctc-policy-v1':'server-structural-policy-v1',evidence_type:projected.review_gate,verdict:'pass',candidate_asr_sha256:digest,evidence_sha256:projected.evidence_sha256,checked_change_ids:projected.changes.map(c=>c.operation_id),human_audio_verified:false}:null;
    const t=iso(),u=await run(`UPDATE media_asr_repairs SET status='staged',candidate_sha=?,candidate_bytes=?,evidence_json=?,evidence_sha=?,review_status=?,review_sha=?,review_json=?,model_ledger_sha=?,model_ledger_json=?,owner_token=?,updated_at=?
      WHERE request_id=? AND mode='targeted_v1' AND status='requested' AND worker_key=? AND worker_generation=? AND worker_until>?
      AND EXISTS(SELECT 1 FROM media_jobs j WHERE j.job_id=media_asr_repairs.job_id AND j.status=media_asr_repairs.expected_status AND j.asr_zip_sha256=media_asr_repairs.expected_sha AND j.asr_repair_count=media_asr_repairs.expected_count AND j.dot_lease_until IS NULL AND j.upload_count=0)`,
      [digest,bytes.length,JSON.stringify(data),projected.evidence_sha256,receipt?'pass':'pending',receipt?targeted.digest(receipt):null,receipt?JSON.stringify(receipt):null,ledger?targeted.digest(ledger):null,ledger?JSON.stringify(ledger):null,token(),t,requestId,worker,generation,t]);
    const final=await row(requestId);if(!u.changes&&!(final.status==='staged'&&final.evidence_sha===projected.evidence_sha256))err('STALE');return summary(final,false);
  }
  async function reviewTargeted(jobId,requestId,owner,input={}) {
    ensureTargeted();const p=await row(requestId,owner);const {request_id:key,expected_asr_sha256:old,candidate_asr_sha256:digest,evidence_sha256:ev,checked_change_ids:ids,verdict,evidence_type,findings,full_source_audio_reviewed:full=false}=input;
    if(p.mode!=='targeted_v1'||p.review_mode!=='standard'||p.job_id!==jobId||p.status!=='staged'||p.expected_sha!==old||p.candidate_sha!==digest||p.evidence_sha!==ev)err('STALE');
    if(!id(key)||!['pass','hold'].includes(verdict)||evidence_type!=='human_audio'||typeof findings!=='string'||!findings.trim()||findings.length>500||!Array.isArray(ids))err('INPUT',400);
    const evData=JSON.parse(p.evidence_json);if(typeof full!=='boolean'||verdict==='pass'&&evData.full_source_coverage?.reason&&evData.full_source_coverage.reason!=='not_provided'&&!evData.full_source_coverage.verified&&!full)err('REVIEW_COVERAGE',422);
    const expected=evData.changes.map(c=>c.operation_id).sort();if(targeted.canonical([...ids].sort())!==targeted.canonical(expected))err('REVIEW_COVERAGE',422);
    const receipt={request_id:key,reviewer:owner,evidence_type,verdict,candidate_asr_sha256:digest,evidence_sha256:ev,checked_change_ids:expected,findings:findings.trim(),human_audio_verified:true,full_source_audio_reviewed:full};const reviewSha=targeted.digest(receipt);
    if(p.review_status!=='pending'){if(p.review_sha===reviewSha)return summary(p);err('STALE');}
    await eligible(jobId,owner,p);await exactBytes(digest);
    const u=await run("UPDATE media_asr_repairs SET review_status=?,review_sha=?,review_json=?,updated_at=? WHERE request_id=? AND status='staged' AND evidence_sha=? AND candidate_sha=? AND review_status='pending'",[verdict,reviewSha,JSON.stringify(receipt),iso(),requestId,ev,digest]);
    const final=await row(requestId,owner);if(!u.changes&&final.review_sha!==reviewSha)err('STALE');return summary(final);
  }
  async function getModelReview(requestId,owner,reviewer){
    ensureModel();const p=await row(requestId,owner);if(p.review_mode!=='editorial_model_review'||p.reviewer_id!==reviewer||!await activeReviewer(owner,reviewer)||!p.model_ledger_json||!['staged','applied'].includes(p.status))err('NOT_FOUND',404);
    const ledger=JSON.parse(p.model_ledger_json);if(targeted.digest(ledger)!==p.model_ledger_sha)err('STORAGE');
    if(p.status==='staged')await eligible(p.job_id,owner,p);await exactBytes(p.expected_sha);await exactBytes(p.candidate_sha);
    return {request_id:requestId,reviewer_id:reviewer,parent_sha256:p.expected_sha,candidate_sha256:p.candidate_sha,evidence_sha256:p.evidence_sha,ledger_sha256:p.model_ledger_sha,ledger,status:p.model_review_status,receipt:p.review_json?JSON.parse(p.review_json):null};
  }
  async function submitModelReview(requestId,owner,reviewer,input){
    const data=await getModelReview(requestId,owner,reviewer),p=await row(requestId,owner),receipt=checked(()=>modelReview.validateReview(data.ledger,reviewer,input)),digest=targeted.digest(receipt);
    if(p.model_review_status!=='pending'){if(p.review_sha===digest)return {...summary(p,false),repeat:true};err('STALE');}
    if(p.status!=='staged')err('STALE');
    const u=await run("UPDATE media_asr_repairs SET model_review_status=?,review_status=?,review_sha=?,review_json=?,updated_at=? WHERE request_id=? AND status='staged' AND model_review_status='pending' AND model_ledger_sha=? AND evidence_sha=? AND candidate_sha=? AND reviewer_id=? AND EXISTS(SELECT 1 FROM news_editors WHERE editor_id=? AND created_by=? AND status='ACTIVE')",[receipt.verdict,receipt.verdict,digest,JSON.stringify(receipt),iso(),requestId,p.model_ledger_sha,p.evidence_sha,p.candidate_sha,reviewer,reviewer.slice(7),owner]);
    const final=await row(requestId,owner);if(!u.changes&&final.review_sha!==digest)err('STALE');return summary(final,false);
  }
  async function rollbackTargeted(jobId,requestId,owner,input={}) {
    ensureTargeted();const p=await row(requestId,owner);const {rollback_request_id:key,expected_current_sha256:current,expected_revision:revision,previous_asr_sha256:previous,owner_token:ownerToken}=input;
    if(!id(key)||p.mode!=='targeted_v1'||p.job_id!==jobId||p.status!=='applied'||p.owner_token!==ownerToken||current!==p.candidate_sha||previous!==p.expected_sha||revision!==p.expected_count+2)err('STALE');
    const prior=await get('SELECT * FROM media_asr_repair_rollbacks WHERE rollback_request_id=?',[key]);
    if(prior){if(prior.request_id!==requestId||prior.owner_id!==owner||prior.expected_sha!==current||prior.previous_sha!==previous)err('STALE');return {...summary(p),rolled_back:true,new_revision:revision+1,repeat:true};}
    const j=await eligible(jobId,owner);if(j.asr_zip_sha256!==current||j.asr_repair_count!==revision-1)err('STALE');
    const bytes=await exactBytes(previous);await exactBytes(current);
    try{await run('INSERT INTO media_asr_repair_rollbacks(rollback_request_id,request_id,job_id,owner_id,expected_sha,previous_sha,previous_bytes,expected_count,created_at) VALUES (?,?,?,?,?,?,?,?,?)',[key,requestId,jobId,owner,current,previous,bytes.length,revision-1,iso()]);}catch(e){const r=await get('SELECT * FROM media_asr_repair_rollbacks WHERE rollback_request_id=?',[key]);if(!r||r.request_id!==requestId||r.owner_id!==owner||r.expected_sha!==current||r.previous_sha!==previous)err('STALE');}
    return {...summary(p),rolled_back:true,new_revision:revision+1};
  }
  async function preview(jobId,requestId,owner) {
    const p=await row(requestId,owner);
    if(p.job_id!==jobId) err('NOT_FOUND',404);
    return summary(p);
  }
  async function confirm(jobId,requestId,owner,{expected_asr_sha256:old,candidate_asr_sha256:digest,owner_token:ownerToken,expected_revision,evidence_sha256,review_sha256}={}) {
    const p=await row(requestId,owner);
    if(p.job_id!==jobId || p.expected_sha!==old || !hash(digest) || p.candidate_sha!==digest || p.owner_token!==ownerToken) err('STALE');
    if(p.mode==='targeted_v1'){ensureTargeted();if(p.review_mode==='editorial_model_review'){ensureModel();if(p.model_review_status!=='pass'||!await activeReviewer(owner,p.reviewer_id))err('MODEL_REVIEW_REQUIRED');}if(expected_revision!==p.expected_count+1||evidence_sha256!==p.evidence_sha||review_sha256!==p.review_sha||p.review_status!=='pass')err('REVIEW_REQUIRED',409);}
    if(p.status==='applied') return {...summary(p),repeat:true};
    if(p.status!=='staged') err('STALE');
    const j=await eligible(jobId,owner,p); await oldArchive(j);
    let b;
    try { b=await fs.readFile(filename(digest)); } catch(e) { if(e.code==='ENOENT') err('STORAGE'); throw e; }
    if(b.length!==p.candidate_bytes || sha(b)!==digest) err('STORAGE');
    let u;
    try { u=await run("UPDATE media_asr_repairs SET status='applied',updated_at=? WHERE request_id=? AND status='staged' AND candidate_sha=? AND expected_sha=? AND owner_token=?",[iso(),requestId,digest,old,ownerToken]); }
    catch(e) {if(String(e.message).includes('ASR_REPAIR_STALE')) err('STALE');if(String(e.message).includes('ASR_TARGETED_REVIEW_REQUIRED'))err('REVIEW_REQUIRED');if(String(e.message).includes('ASR_MODEL_REVIEW_REQUIRED'))err('MODEL_REVIEW_REQUIRED');throw e;}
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
      if(r?.status==='staged'){await eligible(jobId,owner,r);canConfirm=r.mode!=='targeted_v1'||(targetedEnabled&&r.review_status==='pass'&&(r.review_mode!=='editorial_model_review'||(modelReviewEnabled&&r.model_review_status==='pass'&&await activeReviewer(owner,r.reviewer_id))));}}
    catch(e){if(!(e instanceof ErrorClass))throw e;}
    let sourceRows=[],canRollback=false;
    if(targetedEnabled&&canRequest){try{const p=await targetParent({...j,bytes:await exactBytes(j.asr_zip_sha256)});sourceRows=targeted.listRows(p).map(({words,...r})=>r);}catch(e){if(!(e instanceof ErrorClass))throw e;}}
    if(targetedEnabled&&r?.mode==='targeted_v1'&&r.status==='applied'&&j.asr_zip_sha256===r.candidate_sha&&j.asr_repair_count===r.expected_count+1){try{await eligible(jobId,owner);canRollback=!await get('SELECT 1 ok FROM media_asr_repair_rollbacks WHERE request_id=?',[r.request_id]);}catch(e){if(!(e instanceof ErrorClass))throw e;}}
    return {job_id:j.job_id,video_id:j.video_id,title:j.title,status:j.status,current_asr_sha256:j.asr_zip_sha256,current_revision:j.asr_repair_count+1,can_request:canRequest,can_confirm:canConfirm,targeted_enabled:targetedEnabled,model_review_enabled:targetedEnabled&&modelReviewEnabled,model_reviewers:await modelReviewers(owner),source_rows:sourceRows,can_rollback:canRollback,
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
  return {create,claim,stage,stageTargeted,reviewTargeted,getModelReview,submitModelReview,modelReviewers,rollbackTargeted,preview,describe,forQueue,confirm,cancel,savePublication,recovery};
}
module.exports={createAsrRepair};
