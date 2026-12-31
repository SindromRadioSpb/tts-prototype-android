'use strict';
const {createHash,randomBytes}=require('node:crypto');
const {knowledgeLesson}=require('./knowledgeLesson');
const {orderLines,OPEN_MAX}=require('./ordersRepo');
const hash=s=>createHash('sha256').update(s).digest('hex');
const SHA=/^[a-f0-9]{64}$/;
const UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const ID=/^do_[a-f0-9]{24}$/;
const ANCHOR=/^(?:(pdf|txt|docx|html):([1-9]\d{0,8})|epub:[1-9]\d{0,8}:[1-9]\d{0,8})(?::\d{1,10})?$/;
const validTitle=s=>typeof s==='string'&&s.trim()===s&&s.length>0&&s.length<=120&&!/[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/u.test(s);
const integer=(v,min=0,max=1e9)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const record=v=>v&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,required,optional=[])=>record(v)&&required.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>required.includes(k)||optional.includes(k));
const sha=v=>typeof v==='string'&&SHA.test(v);
const uuid=v=>typeof v==='string'&&UUID.test(v);
const run=(db,s,p=[])=>new Promise((r,j)=>db.run(s,p,function(e){e?j(e):r(this)}));
const get=(db,s,p=[])=>new Promise((r,j)=>db.get(s,p,(e,v)=>e?j(e):r(v)));
const all=(db,s,p=[])=>new Promise((r,j)=>db.all(s,p,(e,v)=>e?j(e):r(v||[])));
const error=(error,detail)=>({ok:false,error,...(detail?{detail}:{})});
const MIB=1024*1024, ACTIVE="('STAGING','RUNNING','PAUSED')";
const GRANT="(SELECT id FROM consent_records WHERE user_id=assistant_document_orders.user_id AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1)=grant_id";
const LOC=['anchor','physical','printed'];
function location(p,index){
 if(typeof p.anchor!=='string'||!ANCHOR.test(p.anchor)||p.index!==index)return false;
 const a=ANCHOR.exec(p.anchor);
 return a[1]==='pdf' ? p.physical===index+1&&Number(a[2])===p.physical&&p.physical<=10000&&
 (p.printed===undefined||typeof p.printed==='string'&&/^[\p{L}\p{M}\p{N} .-]{1,32}$/u.test(p.printed))
 : p.physical===undefined&&p.printed===undefined;
}
function after(a,b){
 const [k,...x]=a.split(':'),[l,...y]=b.split(':');
 if(k!==l)return false;
 for(let i=0;i<Math.max(x.length,y.length);i++){const diff=Number(y[i]||0)-Number(x[i]||0);if(diff)return diff>0}
 return false;
}
function validatePlan(p,u,acceptGaps){
 const fields=['version','scope','ownerId','documentId','editionId','sha256','title','count','pages','chunks','gaps','coverage'];
 if(!keys(p,[...fields,'planId'])||p.version!==1||p.scope!=='whole-document'||p.ownerId!==u||
 !uuid(p.documentId)||!uuid(p.editionId)||!sha(p.sha256)||!sha(p.planId)||!validTitle(p.title)||
 !integer(p.count,1,10000)||!Array.isArray(p.pages)||p.pages.length!==p.count||
 !Array.isArray(p.chunks)||p.chunks.length<1||p.chunks.length>12000||
 !Array.isArray(p.gaps)||p.gaps.length>24000)return null;
 const canonical=JSON.stringify(Object.fromEntries(fields.map(k=>[k,p[k]])));
 if(Buffer.byteLength(canonical)>8*MIB||hash(canonical)!==p.planId)return null;
 const coverage={anchors:0,readableAnchors:0,eligibleAnchors:0,chars:0,plannedChars:0,heldChars:0,verifiedBlank:0,unresolvedAnchors:0,nonHebrewRanges:0};
 const byPage=Array.from({length:p.count},()=>[]);
 for(let i=0;i<p.count;i++){
  const v=p.pages[i];
  if(!keys(v,['anchor','index','revision','textSha256','length','status'],['physical','printed'])||!location(v,i)||
  (i&&!after(p.pages[i-1].anchor,v.anchor))||!(v.revision===null||integer(v.revision))||
  !integer(v.length,0,64*MIB)||!(v.textSha256===null||sha(v.textSha256))||
  !['readable','needs-ocr','unreadable','verified-blank','no-reliable-text'].includes(v.status)||
  (v.status==='readable'&&(!sha(v.textSha256)||v.length===0)))return null;
  coverage.anchors++;coverage.chars+=v.length;
  if(v.status==='readable')coverage.readableAnchors++;
  else if(v.status==='verified-blank')coverage.verifiedBlank++;
  else coverage.unresolvedAnchors++;
 }
 const seen=new Set();let prevIndex=-1,prevStart=-1;
 for(const v of p.chunks){
  if(!keys(v,['id','anchor','index','start','end','excerptSha256','rows','rawLines'],['physical','printed'])||
  !integer(v.index,0,p.count-1)||!sha(v.id)||!sha(v.excerptSha256)||seen.has(v.id)||
  !integer(v.start)||!integer(v.end,v.start+1,v.start+24000)||!integer(v.rows,1,1000)||!integer(v.rawLines,1,1000))return null;
  const page=p.pages[v.index];
  if(page.status!=='readable'||v.end>page.length||LOC.some(k=>v[k]!==page[k])||
  v.id!==hash(JSON.stringify([p.sha256,v.anchor,v.start,v.end,v.excerptSha256]))||
  (v.index<prevIndex||v.index===prevIndex&&v.start<=prevStart))return null;
  seen.add(v.id);prevIndex=v.index;prevStart=v.start;
  byPage[v.index].push({...v,eligible:true});coverage.plannedChars+=v.end-v.start;
 }
 let hasGaps=false;prevIndex=-1;prevStart=-1;
 for(const v of p.gaps){
  if(!keys(v,['anchor','index','start','end','reason'],['physical','printed'])||!integer(v.index,0,p.count-1)||
  !integer(v.start)||!integer(v.end,v.start)||!['needs-ocr','unreadable','verified-blank','no-reliable-text','non-hebrew'].includes(v.reason))return null;
  const page=p.pages[v.index];
  if(LOC.some(k=>v[k]!==page[k])||v.end>page.length||
  (page.status==='readable'?v.reason!=='non-hebrew'||v.end===v.start:
      v.reason!==page.status||v.start!==0||v.end!==page.length)||
  (v.index<prevIndex||v.index===prevIndex&&v.start<=prevStart))return null;
  prevIndex=v.index;prevStart=v.start;byPage[v.index].push(v);coverage.heldChars+=v.end-v.start;
  if(v.reason==='non-hebrew')coverage.nonHebrewRanges++;
  if(v.reason!=='verified-blank')hasGaps=true;
 }
 for(let i=0;i<p.count;i++){
  const ranges=byPage[i].sort((a,b)=>a.start-b.start);
  if(!ranges.length||p.pages[i].status!=='readable'&&ranges.length!==1)return null;
  let end=0;
  for(const v of ranges){if(v.start!==end)return null;end=v.end}
  if(end!==p.pages[i].length)return null;
  if(ranges.length===1&&ranges[0].eligible&&ranges[0].excerptSha256!==p.pages[i].textSha256)return null;
  if(ranges.some(v=>v.eligible))coverage.eligibleAnchors++;
 }
 if(!keys(p.coverage,Object.keys(coverage))||Object.keys(coverage).some(k=>p.coverage[k]!==coverage[k])||
 (hasGaps&&!acceptGaps))return null;
 // Three UTF-8 bytes per JS code unit bounds every valid UTF-8 string.
 const reserved=coverage.plannedChars*3;
 if(reserved>64*MIB)return null;
 return {manifest:JSON.stringify(p),reserved,hasGaps};
}
function createDocumentOrders({db,currentGrant,now=()=>new Date().toISOString()}){
 const d=()=>typeof db==='function'?db():db;
 const exists=async()=>!!await get(d(),"SELECT 1 ok FROM sqlite_master WHERE type='table' AND name='assistant_document_orders'");
 const row=(u,id)=>get(d(),'SELECT * FROM assistant_document_orders WHERE user_id=? AND id=?',[u,id]);
 const expire=async()=>run(d(), "UPDATE assistant_document_orders SET status='EXPIRED',reserved_bytes=0,updated_at=? WHERE status='STAGING' AND expires_at<=?",[now(),now()]);
 async function reconcile(u){
  if(!await exists())return false;
  await expire();
  const grant=await currentGrant(u);
  await run(d(), "UPDATE assistant_document_orders SET status='REVOKED',reserved_bytes=0,updated_at=? WHERE user_id=? AND status IN "+ACTIVE+" AND (grant_id<>? OR ? IS NULL)",[now(),u,grant,grant]);
  return !!grant;
 }
 async function pump(u){
  if(!await reconcile(u))return;
  for(let i=0;i<OPEN_MAX;i++){
   const candidate=await get(d(),`SELECT p.parent_id,p.ordinal FROM assistant_document_parts p JOIN assistant_document_orders o ON o.id=p.parent_id AND o.user_id=p.user_id
      WHERE p.user_id=? AND o.status='RUNNING' AND p.child_id IS NULL AND p.input_json IS NOT NULL
      ORDER BY o.created_at,o.id,p.ordinal LIMIT 1`,[u]);
   if(!candidate)break;
   // Reuse existing private quotation for this exact source range, otherwise
   // atomically reserve an ordinary open-order slot and create a new child.
   const duplicate=`(SELECT a.order_id FROM assistant_orders a WHERE a.user_id=p.user_id AND a.kind='material' AND a.executor='assistant' AND a.status<>'CANCELLED'
        AND json_extract(a.options_json,'$._knowledge')=p.chunk_id ORDER BY CASE a.status WHEN 'READY' THEN 0 WHEN 'RECEIVED' THEN 0 WHEN 'TAKEN' THEN 1 WHEN 'QUEUED' THEN 1 ELSE 2 END,a.created_at,a.order_id LIMIT 1)`;
   const r=await run(d(),`UPDATE assistant_document_parts AS p SET child_id=COALESCE(${duplicate},'ao_'||lower(hex(randomblob(12)))),
      owned=CASE WHEN ${duplicate} IS NULL THEN 1 ELSE 0 END
      WHERE p.user_id=? AND p.parent_id=? AND p.ordinal=? AND p.child_id IS NULL AND p.input_json IS NOT NULL
      AND EXISTS(SELECT 1 FROM assistant_document_orders WHERE id=p.parent_id AND user_id=p.user_id AND status='RUNNING' AND ${GRANT})
      AND (${duplicate} IS NOT NULL OR (SELECT count(*) FROM assistant_orders WHERE user_id=p.user_id AND executor='assistant' AND status IN ('QUEUED','TAKEN'))<?)`,
      [u,candidate.parent_id,candidate.ordinal,OPEN_MAX]);
   if(!r.changes)break;
  }
  await run(d(),`UPDATE assistant_document_orders AS o SET status=CASE WHEN EXISTS(
      SELECT 1 FROM assistant_document_parts p JOIN assistant_orders a ON a.order_id=p.child_id AND a.user_id=p.user_id
      WHERE p.parent_id=o.id AND a.status IN ('READY','RECEIVED')) THEN
        CASE WHEN has_gaps=1 OR EXISTS(SELECT 1 FROM assistant_document_parts p LEFT JOIN assistant_orders a ON a.order_id=p.child_id AND a.user_id=p.user_id
         WHERE p.parent_id=o.id AND COALESCE(a.status,'CANCELLED') NOT IN ('READY','RECEIVED')) THEN 'PARTIAL' ELSE 'COMPLETE' END
      ELSE 'FAILED' END,reserved_bytes=0,updated_at=?
      WHERE user_id=? AND status='RUNNING' AND NOT EXISTS(SELECT 1 FROM assistant_document_parts p LEFT JOIN assistant_orders a ON a.order_id=p.child_id AND a.user_id=p.user_id
       WHERE p.parent_id=o.id AND (p.child_id IS NULL OR a.status IN ('QUEUED','TAKEN')))`,[now(),u]);
 }
 async function status(u,id,{cursor=0,limit=100,promote=true}={}){
  if(!ID.test(id)||!integer(cursor,0,12000)||!integer(limit,1,500))return error('DOCUMENT_INVALID');
  if(!await exists())return error('DOCUMENT_UNAVAILABLE');
  if(promote)await pump(u);
  const r=await row(u,id);if(!r)return error('DOCUMENT_NOT_FOUND');
  const p=JSON.parse(r.manifest);
  const state="CASE WHEN p.child_id IS NOT NULL THEN COALESCE(a.status,'CANCELLED') WHEN p.input_json IS NOT NULL THEN 'STAGED' WHEN o.status IN ('CANCELLED','REVOKED','EXPIRED') THEN 'CANCELLED' ELSE 'WAITING' END";
  const from=" FROM assistant_document_parts p JOIN assistant_document_orders o ON o.id=p.parent_id AND o.user_id=p.user_id LEFT JOIN assistant_orders a ON a.order_id=p.child_id AND a.user_id=p.user_id WHERE p.user_id=? AND p.parent_id=?";
  const counts=Object.fromEntries(['STAGED','WAITING','QUEUED','TAKEN','READY','RECEIVED','FAILED','DECLINED','CANCELLED'].map(k=>[k,0]));
  for(const v of await all(d(),'SELECT '+state+' status,count(*) n'+from+' GROUP BY 1',[u,id]))counts[v.status]=v.n;
  const received=(await get(d(),'SELECT count(*) n FROM assistant_document_parts WHERE user_id=? AND parent_id=? AND (input_json IS NOT NULL OR child_id IS NOT NULL)',[u,id])).n;
  const rr=await all(d(),'SELECT p.chunk_id,p.child_id,a.result_key,'+state+' status'+from+' ORDER BY p.ordinal LIMIT ? OFFSET ?',[u,id,limit,cursor]);
  return {ok:true,id,planId:r.plan_id,documentId:r.document_id,editionId:r.edition_id,sha256:p.sha256,title:p.title,status:r.status,coverage:p.coverage,received,partsTotal:r.parts_total,counts,
   receipts:rr.map(v=>({chunkId:v.chunk_id,status:v.status,...(v.child_id?{order_id:v.child_id}:{}),...(['READY','RECEIVED'].includes(v.status)&&v.result_key?{text_key:v.result_key}:{})})),
   nextCursor:cursor+rr.length<r.parts_total?cursor+rr.length:null,createdAt:r.created_at,updatedAt:r.updated_at};
 }
 async function list(u,{documentId,editionId,planId}={}){
  if(documentId!==undefined&&!uuid(documentId)||editionId!==undefined&&!uuid(editionId)||planId!==undefined&&!sha(planId))return error('DOCUMENT_INVALID');
  if(!await exists())return error('DOCUMENT_UNAVAILABLE');
  await pump(u);
  const filters=[],p=[u];for(const [k,v] of [['document_id',documentId],['edition_id',editionId],['plan_id',planId]])if(v!==undefined){filters.push(' AND '+k+'=?');p.push(v)}
  const rows=await all(d(),'SELECT id FROM assistant_document_orders WHERE user_id=?'+filters.join('')+' ORDER BY created_at DESC,id DESC LIMIT 32',p);
  return {ok:true,orders:await Promise.all(rows.map(x=>status(u,x.id,{limit:1,promote:false})))};
 }
 async function create(u,b){
  if(!keys(b,['plan','confirmed','acceptGaps','privateLesson'])||b.confirmed!==true||b.privateLesson!==true||typeof b.acceptGaps!=='boolean')return error('DOCUMENT_INVALID');
  const v=validatePlan(b.plan,u,b.acceptGaps);if(!v)return error('DOCUMENT_PLAN_INVALID');
  if(!await exists())return error('DOCUMENT_UNAVAILABLE');
  await reconcile(u);const grant=await currentGrant(u);if(!grant)return error('CLOUD_CONSENT_REQUIRED');
  const prior=await get(d(),'SELECT id FROM assistant_document_orders WHERE user_id=? AND plan_id=?',[u,b.plan.planId]);
  if(prior)return {...await status(u,prior.id),reused:true};
  const id='do_'+randomBytes(12).toString('hex'),at=now(),expires=new Date(Date.parse(at)+86400000).toISOString();
  const r=await run(d(),`INSERT INTO assistant_document_orders(id,user_id,plan_id,document_id,edition_id,grant_id,manifest,status,reserved_bytes,parts_total,has_gaps,created_at,updated_at,expires_at)
    SELECT ?,?,?,?,?,?,?,'STAGING',?,?,?,?,?,? WHERE (SELECT COUNT(*) FROM assistant_document_orders WHERE user_id=? AND status IN ${ACTIVE})<2
    AND (SELECT COUNT(*) FROM assistant_document_orders WHERE user_id=?)<512
    AND (SELECT COALESCE(SUM(length(CAST(manifest AS BLOB))),0) FROM assistant_document_orders WHERE user_id=?)+?<=?
    AND (SELECT COALESCE(SUM(length(CAST(manifest AS BLOB))),0) FROM assistant_document_orders)+?<=?
    AND (SELECT COALESCE(SUM(reserved_bytes),0) FROM assistant_document_orders WHERE user_id=? AND status IN ${ACTIVE})+?<=?
    AND (SELECT COALESCE(SUM(reserved_bytes),0) FROM assistant_document_orders WHERE status IN ${ACTIVE})+?<=?
    AND (SELECT id FROM consent_records WHERE user_id=? AND consent_key='cloud_texts' ORDER BY created_at DESC,id DESC LIMIT 1)=?
    ON CONFLICT(user_id,plan_id) DO NOTHING`,
    [id,u,b.plan.planId,b.plan.documentId,b.plan.editionId,grant,v.manifest,v.reserved,b.plan.chunks.length,+v.hasGaps,at,at,expires,
     u,u,u,Buffer.byteLength(v.manifest),96*MIB,Buffer.byteLength(v.manifest),1024*MIB,u,v.reserved,128*MIB,v.reserved,1024*MIB,u,grant]);
  if(!r.changes){const hit=await get(d(),'SELECT id FROM assistant_document_orders WHERE user_id=? AND plan_id=?',[u,b.plan.planId]);return hit?{...await status(u,hit.id),reused:true}:error('DOCUMENT_CAPACITY')}
  return status(u,id,{promote:false});
 }
 async function append(u,id,b){
  if(!ID.test(id)||!keys(b,['parts'])||!Array.isArray(b.parts)||b.parts.length<1||b.parts.length>4||Buffer.byteLength(JSON.stringify(b))>256*1024)return error('DOCUMENT_INVALID');
  if(!await reconcile(u))return error('CLOUD_CONSENT_REQUIRED');
  const r=await row(u,id);if(!r)return error('DOCUMENT_NOT_FOUND');
  const p=JSON.parse(r.manifest),seen=new Set(),updates=[];
  for(const part of b.parts){
   if(!keys(part,['chunkId','text'])||seen.has(part.chunkId)||typeof part.text!=='string')return error('DOCUMENT_PART_INVALID');
   const c=p.chunks.find(x=>x.id===part.chunkId);
   if(!c||hash(part.text)!==c.excerptSha256||part.text.length!==c.end-c.start||part.text.split(/\r?\n/).length!==c.rawLines)return error('DOCUMENT_PART_MISMATCH');
   const title=p.title.slice(0,80)+' — '+(p.chunks.indexOf(c)+1)+' of '+p.chunks.length;
   const knowledge={documentId:p.documentId,editionId:p.editionId,sha256:p.sha256,anchor:c.anchor,start:c.start,end:c.end,...(c.physical!==undefined?{physical:c.physical}:{}),...(c.printed!==undefined?{printed:c.printed}:{})};
   const input=knowledgeLesson({ownerId:u,privateLesson:true,title,text:part.text,knowledge},u);
   if(!input||input.options._knowledge!==c.id||orderLines(input.inputs).length!==c.rows)return error('DOCUMENT_PART_MISMATCH');
   updates.push({id:c.id,input:JSON.stringify(input)});seen.add(c.id);
  }
  if(r.status!=='STAGING'){
   // A lost response after commit is recoverable without restoring staged text.
   const received=await all(d(),"SELECT chunk_id FROM assistant_document_parts WHERE user_id=? AND parent_id=? AND (child_id IS NOT NULL OR input_json IS NOT NULL)",[u,id]);
   if(['RUNNING','PAUSED','COMPLETE','PARTIAL','FAILED'].includes(r.status)&&updates.every(x=>received.some(y=>y.chunk_id===x.id)))return status(u,id);
   return error('DOCUMENT_STATE');
  }
  await run(d(),`UPDATE assistant_document_parts AS p SET input_json=(SELECT json_extract(value,'$.input') FROM json_each(?) WHERE json_extract(value,'$.id')=p.chunk_id)
    WHERE p.user_id=? AND p.parent_id=? AND p.input_json IS NULL AND p.child_id IS NULL AND p.chunk_id IN (SELECT json_extract(value,'$.id') FROM json_each(?))
    AND EXISTS(SELECT 1 FROM assistant_document_orders WHERE id=p.parent_id AND user_id=p.user_id AND status='STAGING' AND ${GRANT})`,
    [JSON.stringify(updates),u,id,JSON.stringify(updates)]);
  return status(u,id,{promote:false});
 }
 // The manifest may be locally verified only when it includes no opaque gaps.
 // Independently re-hash every entirely transferred multi-chunk page using
 // bounded sequential reads. No whole-document text is materialized.
 async function checkCompletePages(u,id,manifest){
  const p=JSON.parse(manifest),gapPages=new Set(p.gaps.map(g=>g.index));
  let i=0;
  while(i<p.chunks.length){
   let end=i+1;const index=p.chunks[i].index;
   while(end<p.chunks.length&&p.chunks[end].index===index)end++;
   if(end-i>1&&!gapPages.has(index)){
    const digest=createHash('sha256');
    for(let start=i;start<end;start+=16){
     const rows=await all(d(),'SELECT ordinal,input_json FROM assistant_document_parts WHERE user_id=? AND parent_id=? AND ordinal>=? AND ordinal<? ORDER BY ordinal',[u,id,start,Math.min(end,start+16)]);
     if(rows.length!==Math.min(end,start+16)-start||rows.some(x=>x.input_json==null))return 'DOCUMENT_PARTS_MISSING';
     for(const item of rows)digest.update(JSON.parse(item.input_json).inputs[0].text);
    }
    if(digest.digest('hex')!==p.pages[index].textSha256)return 'DOCUMENT_PART_MISMATCH';
   }
   i=end;
  }
  return null;
 }
 async function transition(u,id,b,action){
  if(!ID.test(id)||!keys(b,['planId'])||!sha(b.planId))return error('DOCUMENT_INVALID');
  if(!await exists())return error('DOCUMENT_UNAVAILABLE');
  const granted=await reconcile(u),r=await row(u,id);if(!r)return error('DOCUMENT_NOT_FOUND');
  if(r.plan_id!==b.planId)return error('DOCUMENT_PLAN_MISMATCH');
  if(!granted&&action!=='cancel')return error('CLOUD_CONSENT_REQUIRED');
  const from={commit:'STAGING',pause:'RUNNING',resume:'PAUSED',cancel:null}[action],to={commit:'RUNNING',pause:'PAUSED',resume:'RUNNING',cancel:'CANCELLED'}[action];
  if(r.status===to||action==='commit'&&['PAUSED','COMPLETE','PARTIAL','FAILED'].includes(r.status))return status(u,id);
  if(from?r.status!==from:!['STAGING','RUNNING','PAUSED'].includes(r.status))return error('DOCUMENT_STATE');
  if(action==='commit'){
   const missing=await get(d(),'SELECT 1 ok FROM assistant_document_parts WHERE user_id=? AND parent_id=? AND input_json IS NULL LIMIT 1',[u,id]);
   const invalid=missing?'DOCUMENT_PARTS_MISSING':await checkCompletePages(u,id,r.manifest);
   if(invalid){const current=await row(u,id);if(['RUNNING','PAUSED','COMPLETE','PARTIAL','FAILED'].includes(current?.status))return status(u,id);return error(invalid);}
  }
  const ready=action==='commit'?"AND NOT EXISTS(SELECT 1 FROM assistant_document_parts WHERE parent_id=? AND input_json IS NULL)":'';
  const changed=await run(d(),`UPDATE assistant_document_orders SET status=?,updated_at=?,reserved_bytes=CASE WHEN ?='CANCELLED' THEN 0 ELSE reserved_bytes END WHERE user_id=? AND id=? AND status=? AND ${GRANT} ${ready}`,
    [to,now(),to,u,id,r.status,...(ready?[id]:[])]);
  if(!changed.changes){
   const current=await row(u,id);
   if(current?.status===to||action==='commit'&&['PAUSED','COMPLETE','PARTIAL','FAILED'].includes(current?.status))return status(u,id);
   return error(action==='commit'&&current?.status==='STAGING'?'DOCUMENT_PARTS_MISSING':'DOCUMENT_STATE');
  }
  return status(u,id);
 }
 return {create,list,status,append,pump,expire:async()=>{if(await exists())await expire()},commit:(u,id,b)=>transition(u,id,b,'commit'),pause:(u,id,b)=>transition(u,id,b,'pause'),resume:(u,id,b)=>transition(u,id,b,'resume'),cancel:(u,id,b)=>transition(u,id,b,'cancel')};
}
module.exports={createDocumentOrders,validatePlan};
