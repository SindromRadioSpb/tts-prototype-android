'use strict';
const fs=require('node:fs/promises'),path=require('node:path'),crypto=require('node:crypto');
const T=require('./asrTargetedRevision');
const {inspect}=require('./mentorCourse');
const {verifyPreflightArchive}=require('./mediaQueueRepo');
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const rid=x=>typeof x==='string'&&/^[\w-]{16,96}$/.test(x);
const token=()=>crypto.randomBytes(24).toString('hex');
const ACTIVE="('queued','acquiring','asr','asr_ready','dot_taken','publishing','needs_review','published','failed_publish')";
function createTargetedIngress({get,run,all,tx,iso,owner,fail,id,dataDir,queue,enabled=process.env.MEDIA_TARGETED_ASR_REPAIR_ENABLED==='1'}){
 const dir=path.join(dataDir,'media-queue','targeted-ingress'),file=h=>path.join(dir,h+'.zip');
 const invalid=e=>{if(e.code==='MEDIA_ASR_TARGETED_INVALID')fail('TARGETED_INVALID',422,e.detail);throw e;};
 const check=fn=>{try{return fn();}catch(e){return invalid(e);}};
 const on=()=>{if(!enabled)fail('TARGETED_DISABLED',409);};
 const own=async u=>{on();if(!await owner(u))fail('DENIED',403);};
 async function deviceOk(actor){await own(actor.user_id);if(!await get('SELECT 1 ok FROM mentor_devices WHERE user_id=? AND device_id=? AND revoked_at IS NULL AND expires_at>?',[actor.user_id,actor.device_id,iso()]))fail('PAIR',401);}
 async function read(key,u,d){if(!rid(key))fail('TARGETED_INPUT');const r=await get('SELECT * FROM media_targeted_ingress WHERE request_id=?',[key]);if(!r||r.owner_id!==u||(d!==undefined&&r.device_id!==d))fail('NOT_FOUND',404);return r;}
 async function conflict(u,video){if(await get('SELECT 1 ok FROM mentor_assets WHERE user_id=? AND video_id=? LIMIT 1',[u,video])||await get('SELECT 1 ok FROM media_jobs WHERE video_id=? AND (status IN '+ACTIVE+' OR published_at IS NOT NULL OR published_work_id IS NOT NULL) LIMIT 1',[video]))fail('TARGETED_CONFLICT',409);}
 function info(r,ownerView=false){return {request_id:r.request_id,status:r.status,meta:JSON.parse(r.meta_json),scope:JSON.parse(r.scope_json),reason:r.reason,parent:r.parent_json?JSON.parse(r.parent_json):null,standard_ready:!!r.standard_ready,evidence_sha256:r.evidence_sha,candidate_sha256:r.candidate_sha,review_status:r.review_status,review_sha256:r.review_sha,review:r.review_json?JSON.parse(r.review_json):null,evidence:r.evidence_json?JSON.parse(r.evidence_json):null,...(ownerView?{owner_token:r.owner_token,device_id:r.device_id}:{}),asset_id:r.asset_id,batch_id:r.batch_id,url:r.batch_id?'/mediatheque.html?mentor_request='+r.batch_id:null};}
 const normalizeMeta=m=>{if(!m||!/^[\w-]{11}$/.test(m.video_id||'')||m.url!=='https://www.youtube.com/watch?v='+m.video_id||!hash(m.sha256)||!/^[\w-]{8,96}$/.test(m.playlist_id||'')||!Number.isSafeInteger(m.position)||m.position<1||!Number.isFinite(m.duration_sec)||m.duration_sec<=0||m.duration_sec>43200||typeof m.title!=='string'||!m.title.trim()||m.title.length>500||!['playlist','channel'].every(k=>typeof m[k]==='string'&&m[k].length<=240))fail('TARGETED_INPUT');return {video_id:m.video_id,url:m.url,sha256:m.sha256,playlist_id:m.playlist_id,position:m.position,playlist:m.playlist,channel:m.channel,title:m.title,duration_sec:m.duration_sec};};
 async function request(uid,input={}){await own(uid);const key=input.request_id,device=input.device_id,meta=normalizeMeta(input.meta),scope=input.source_rows,reason=typeof input.reason==='string'?input.reason.trim():'';
  if(!rid(key)||!rid(device)||!reason||reason.length>240||!Array.isArray(scope)||!scope.length||scope.length>12||scope.some((s,i)=>!s||!Number.isSafeInteger(s.parent_row_index)||s.parent_row_index<0||(i&&s.parent_row_index<=scope[i-1].parent_row_index)||!hash(s.before_row_sha256)||!['omission','lexical','timing','duplicate','segmentation','non_speech','other'].includes(s.issue_code)))fail('TARGETED_INPUT');
  const normalized=scope.map(s=>({parent_row_index:s.parent_row_index,before_row_sha256:s.before_row_sha256,issue_code:s.issue_code})),requestHash=T.digest({device,meta,scope:normalized,reason});
  return tx(async()=>{await deviceOk({user_id:uid,device_id:device});const prev=await get('SELECT * FROM media_targeted_ingress WHERE request_id=?',[key]);if(prev){if(prev.owner_id!==uid||prev.request_sha!==requestHash)fail('TARGETED_CONFLICT',409);return info(prev,true);}await conflict(uid,meta.video_id);
   if(await get("SELECT 1 ok FROM media_targeted_ingress WHERE owner_id=? AND video_id=? AND status<>'cancelled'",[uid,meta.video_id]))fail('TARGETED_CONFLICT',409);
   const open=await get("SELECT COUNT(*) n FROM media_targeted_ingress WHERE owner_id=? AND status IN ('requested','source_stored','staged')",[uid]);if(open.n>=200)fail('TARGETED_QUOTA',413);
   await run(`INSERT INTO media_targeted_ingress(request_id,owner_id,device_id,video_id,meta_json,scope_json,reason,request_sha,parent_sha,owner_token,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,'requested',?,?)`,[key,uid,device,meta.video_id,JSON.stringify(meta),JSON.stringify(normalized),reason,requestHash,meta.sha256,token(),iso(),iso()]);return info(await read(key,uid),true);
  });}
 async function readBytes(digest){if(!hash(digest))fail('TARGETED_STORAGE',409);let b;try{b=await fs.readFile(file(digest));}catch{fail('TARGETED_STORAGE',409);}if(T.sha(b)!==digest)fail('TARGETED_STORAGE',409);return b;}
 async function store(bytes,digest){await fs.mkdir(dir,{recursive:true});if(T.sha(bytes)!==digest)fail('TARGETED_STORAGE',409);const dst=file(digest),tmp=path.join(dir,'.tmp-'+token());
  try{const existing=await fs.readFile(dst).catch(e=>{if(e.code==='ENOENT')return null;throw e;});if(existing){if(T.sha(existing)!==digest)fail('TARGETED_STORAGE',409);return;}
    const space=await fs.statfs(dir);if(space.bavail*space.bsize<1024**3+bytes.length*3)fail('STORAGE',507);
    const f=await fs.open(tmp,'wx');try{await f.writeFile(bytes);await f.sync();}finally{await f.close();}
    // Atomic rename publishes bytes only after a complete flushed write. A
    // concurrent writer at the same digest necessarily has identical bytes.
    const raced=await fs.readFile(dst).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(raced){if(T.sha(raced)!==digest)fail('TARGETED_STORAGE',409);}else await fs.rename(tmp,dst).catch(async e=>{const current=await fs.readFile(dst).catch(()=>null);if(!current||T.sha(current)!==digest)throw e;});
    if(T.sha(await fs.readFile(dst))!==digest)fail('TARGETED_STORAGE',409);
  }finally{await fs.unlink(tmp).catch(e=>{if(e.code!=='ENOENT')throw e;});}
 }
 async function quota(uid,additional){const q=await get('SELECT COALESCE(SUM(COALESCE(source_bytes,0)+COALESCE(candidate_bytes,0)),0) n FROM media_targeted_ingress WHERE owner_id=?',[uid]);if(q.n+additional>1024**3)fail('TARGETED_QUOTA',413);}
 async function uploadSource(actor,key,bytes,attestation){await deviceOk(actor);const r=await read(key,actor.user_id,actor.device_id),meta=JSON.parse(r.meta_json);
  if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>50*1024*1024||T.sha(bytes)!==r.parent_sha)fail('TARGETED_SOURCE',422);
  const proofSha=attestation?T.sha(Buffer.from(attestation)):null;
  if(r.status!=='requested'){if(['source_stored','staged','admitted'].includes(r.status)&&r.source_bytes===bytes.length&&r.standard_proof_sha===proofSha){await readBytes(r.parent_sha);return info(r);}fail('TARGETED_STALE',409);}
  const i=inspect(bytes,meta),parent=check(()=>T.readParent(bytes,r.video_id,i.audio));check(()=>T.validateScope(parent,JSON.parse(r.scope_json)));
  let standard=0;if(attestation){verifyPreflightArchive(bytes,{video_id:r.video_id,url:meta.url},attestation);standard=1;}
  await quota(r.owner_id,bytes.length);await store(bytes,r.parent_sha);
  return tx(async()=>{await deviceOk(actor);await conflict(r.owner_id,r.video_id);const fresh=await read(key,r.owner_id,r.device_id);if(fresh.status==='source_stored'&&fresh.source_bytes===bytes.length&&fresh.standard_ready===standard&&fresh.standard_proof_sha===proofSha)return info(fresh);if(fresh.status!=='requested')fail('TARGETED_STALE',409);await quota(r.owner_id,bytes.length);
    await run("UPDATE media_targeted_ingress SET status='source_stored',source_bytes=?,parent_json=?,standard_ready=?,standard_proof_sha=?,updated_at=? WHERE request_id=? AND status='requested'",[bytes.length,JSON.stringify(parent.pins),standard,proofSha,iso(),key]);return info(await read(key,r.owner_id,r.device_id));});
 }
 async function uploadEvidence(actor,key,e){await deviceOk(actor);const r=await read(key,actor.user_id,actor.device_id);if(!['source_stored','staged','admitted'].includes(r.status))fail('TARGETED_STALE',409);
  const source=await readBytes(r.parent_sha),meta=JSON.parse(r.meta_json),pins=JSON.parse(r.parent_json),parent=check(()=>T.readParent(source,r.video_id,pins.source_audio_sha256));
  const projected=check(()=>T.project(parent,r.video_id,JSON.parse(r.scope_json),e));if(['staged','admitted'].includes(r.status)){if(r.evidence_sha===projected.evidence_sha256)return info(r);fail('TARGETED_STALE',409);}
  const bytes=check(()=>T.createCandidate(parent,e,projected)),digest=T.sha(bytes);const i=inspect(bytes,{...meta,sha256:digest},{allowTargeted:true});
  const whole=projected.full_source_coverage,wholeVerified=whole?.verified===true;
  const evidence={changes:projected.changes,observations:projected.observations,review_gate:projected.review_gate,full_source_coverage:whole,whole_source_audio_review_required:(!r.standard_ready||e.full_source_coverage!==undefined)&&!wholeVerified,rows:i.metrics.segments,accuracy_validated:false};
  const receipt=(r.standard_ready||wholeVerified)&&projected.review_gate!=='human_audio'?{reviewer:wholeVerified||projected.review_gate==='independent_ctc'?'server-independent-ctc-policy-v1':'server-structural-policy-v1',evidence_type:wholeVerified?whole.gate:projected.review_gate,verdict:'pass',candidate_sha256:digest,evidence_sha256:projected.evidence_sha256,checked_change_ids:projected.changes.map(c=>c.operation_id),human_audio_verified:false,full_source_audio_reviewed:false,full_source_independent_verified:wholeVerified,source_review_gate:wholeVerified?whole.gate:null}:null;
  await quota(r.owner_id,bytes.length);await store(bytes,digest);
  return tx(async()=>{await deviceOk(actor);await conflict(r.owner_id,r.video_id);const fresh=await read(key,r.owner_id,r.device_id);if(fresh.status==='staged'&&fresh.evidence_sha===projected.evidence_sha256)return info(fresh);if(fresh.status!=='source_stored')fail('TARGETED_STALE',409);await quota(r.owner_id,bytes.length);
   await run("UPDATE media_targeted_ingress SET status='staged',evidence_sha=?,evidence_json=?,candidate_sha=?,candidate_bytes=?,review_status=?,review_sha=?,review_json=?,owner_token=?,updated_at=? WHERE request_id=? AND status='source_stored'",[projected.evidence_sha256,JSON.stringify(evidence),digest,bytes.length,receipt?'pass':'pending',receipt?T.digest(receipt):null,receipt?JSON.stringify(receipt):null,token(),iso(),key]);return info(await read(key,r.owner_id,r.device_id));});
 }
 async function review(uid,key,input={}){await own(uid);const r=await read(key,uid),{request_id:reviewId,candidate_sha256:candidate,evidence_sha256:evidence,checked_change_ids:ids,verdict,evidence_type,findings,full_source_audio_reviewed:full}=input;
  if(r.status!=='staged'||r.candidate_sha!==candidate||r.evidence_sha!==evidence)fail('TARGETED_STALE',409);
  if(!rid(reviewId)||typeof findings!=='string'||!findings.trim()||findings.length>500||!Array.isArray(ids)||!['pass','hold'].includes(verdict)||evidence_type!=='human_audio'||typeof full!=='boolean'||(JSON.parse(r.evidence_json).whole_source_audio_review_required&&verdict==='pass'&&!full))fail('TARGETED_REVIEW',422);
  const expected=JSON.parse(r.evidence_json).changes.map(c=>c.operation_id).sort();if(T.canonical([...ids].sort())!==T.canonical(expected))fail('TARGETED_REVIEW',422);
  const receipt={request_id:reviewId,reviewer:uid,evidence_type,verdict,candidate_sha256:candidate,evidence_sha256:evidence,checked_change_ids:expected,human_audio_verified:true,full_source_audio_reviewed:full,full_source_independent_verified:JSON.parse(r.evidence_json).full_source_coverage?.verified===true,findings:findings.trim()},digest=T.digest(receipt);
  if(r.review_status!=='pending'){if(r.review_sha===digest)return info(r,true);fail('TARGETED_STALE',409);}
  await readBytes(candidate);await readBytes(r.parent_sha);return tx(async()=>{await deviceOk({user_id:uid,device_id:r.device_id});await conflict(uid,r.video_id);const u=await run("UPDATE media_targeted_ingress SET review_status=?,review_sha=?,review_json=?,updated_at=? WHERE request_id=? AND status='staged' AND review_status='pending' AND candidate_sha=? AND evidence_sha=?",[verdict,digest,JSON.stringify(receipt),iso(),key,candidate,evidence]);const f=await read(key,uid);if(!u.changes&&f.review_sha!==digest)fail('TARGETED_STALE',409);return info(f,true);});
 }
 async function confirm(uid,key,input={}){await own(uid);const r=await read(key,uid),{candidate_sha256:candidate,evidence_sha256:evidence,review_sha256:reviewSha,owner_token:ownerToken}=input;
  if(r.candidate_sha!==candidate||r.evidence_sha!==evidence||r.review_sha!==reviewSha||r.review_status!=='pass'||r.owner_token!==ownerToken||!['staged','admitted'].includes(r.status))fail('TARGETED_STALE',409);
  if(r.status==='admitted')return {...info(r,true),repeat:true};
  const bytes=await readBytes(candidate);await readBytes(r.parent_sha);const meta=JSON.parse(r.meta_json),i=inspect(bytes,{...meta,sha256:candidate},{allowTargeted:true});
  return queue.mentorExclusive(()=>tx(async()=>{await deviceOk({user_id:uid,device_id:r.device_id});const f=await read(key,uid);if(f.status==='admitted'&&f.candidate_sha===candidate&&f.review_sha===reviewSha)return {...info(f,true),repeat:true};if(f.status!=='staged'||f.review_sha!==reviewSha||f.owner_token!==ownerToken)fail('TARGETED_STALE',409);await conflict(uid,r.video_id);
   const totals=await get('SELECT COALESCE(SUM(bytes),0) n FROM mentor_assets WHERE user_id=?',[uid]);if(totals.n+bytes.length>1024**3)fail('QUOTA',413);
   const asset=id('asr'),batch=id('mb'),stamp=iso();
   await run('INSERT INTO mentor_assets(asset_id,user_id,video_id,audio_sha,zip_sha,bytes,profile,seconds,metrics_json,features_json,archive,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',[asset,uid,meta.video_id,i.audio,candidate,bytes.length,i.profile,i.seconds,JSON.stringify(i.metrics),JSON.stringify(i.features),bytes,stamp]);
   await run('INSERT INTO mentor_origins(user_id,asset_id,playlist_id,position,playlist,channel,title,device_id) VALUES(?,?,?,?,?,?,?,?)',[uid,asset,meta.playlist_id,meta.position,meta.playlist,meta.channel,meta.title,r.device_id]);
   // The existing owner destination/rights approval starts jobs atomically. No
   // learner job or publication is created merely by admitting the source.
   await run("INSERT INTO mentor_batches(batch_id,user_id,kind,json,created_at,updated_at) VALUES(?,?,'handoff',?,?,?)",[batch,uid,JSON.stringify({ids:[asset],playlist_id:meta.playlist_id,course:false}),stamp,stamp]);
   const u=await run("UPDATE media_targeted_ingress SET status='admitted',asset_id=?,batch_id=?,updated_at=? WHERE request_id=? AND status='staged' AND review_sha=?",[asset,batch,stamp,key,reviewSha]);if(u.changes!==1)fail('TARGETED_STALE',409);return info(await read(key,uid),true);
  }));}
 async function cancel(uid,key,input={}){await own(uid);const r=await read(key,uid);if(r.owner_token!==input.owner_token)fail('TARGETED_STALE',409);await run("UPDATE media_targeted_ingress SET status='cancelled',updated_at=? WHERE request_id=? AND status IN ('requested','source_stored','staged') AND owner_token=?",[iso(),key,input.owner_token]);const f=await read(key,uid);if(f.status!=='cancelled')fail('TARGETED_STALE',409);return info(f,true);}
 async function status(uid,key){await own(uid);return info(await read(key,uid),true);}
 async function deviceStatus(actor,key){await deviceOk(actor);return info(await read(key,actor.user_id,actor.device_id));}
 async function list(uid){await own(uid);return (await all('SELECT * FROM media_targeted_ingress WHERE owner_id=? ORDER BY rowid DESC LIMIT 200',[uid])).map(r=>info(r,true));}
 async function deviceList(actor,playlist){if(!enabled||!await owner(actor.user_id))return [];await deviceOk(actor);if(typeof playlist!=='string'||!/^[\w-]{8,96}$/.test(playlist))fail('TARGETED_INPUT');return (await all("SELECT * FROM media_targeted_ingress WHERE owner_id=? AND device_id=? AND json_extract(meta_json,'$.playlist_id')=? ORDER BY rowid DESC LIMIT 200",[actor.user_id,actor.device_id,playlist])).map(r=>info(r));}
 return {enabled,request,uploadSource,uploadEvidence,review,confirm,cancel,status,deviceStatus,list,deviceList};
}
module.exports={createTargetedIngress};
