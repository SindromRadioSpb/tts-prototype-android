'use strict';
const { MediaQueueError } = require('./mediaQueueRepo');
const { inspectArchive, wordTimingLayer } = require('../publication/materialArchive');
const { project } = require('./translationReview');
const media = require('../editor/mediaJob');
const { sha } = require('./mentorCourse');
const destinations = require('./mentorDestination');
const { readSource,matchesRawSegments,matchesLexicalIntervals } = require('./asrEvidence');
const {randomUUID}=require('node:crypto');
const fs = require('node:fs/promises');
const fields=['he_plain','he_niqqud','translit','translit_ru','ru'];
const required=r=>r && fields.every(k=>typeof r[k]==='string' && r[k].trim()) && Array.isArray(r.glosses) && r.glosses.length;
const readRaw=bytes=>readSource(bytes,{maxSegments:30000,maxBytes:160*1024*1024});
const privateLink=key=>'/library.html?open='+encodeURIComponent(key);

function createMentorWork(d) {
  const { get, all, run, tx, iso, now, allowed, event, fail, queue, work, publication }=d;
  const pending=new Set(),tickets=new Map();
  async function source(actor,taskId){
    const t=await get(`SELECT t.user_id,t.assignee,t.audience,t.editor,t.lease_until,t.status,t.asset_id,
      j.job_id,j.asr_zip_sha256,j.asr_repair_count,j.dot_lease_generation,j.status AS job_status,j.dot_editor_id,j.dot_lease_until FROM mentor_tasks t LEFT JOIN media_jobs j ON j.job_id=t.job_id
      WHERE t.user_id=? AND t.task_id=?`,[actor.user_id,taskId]);
    if(!t || !allowed(t.assignee,actor))fail('NOT_FOUND',404);
    if(t.audience==='private'){
      if(t.editor!==actor.target||t.status!=='working'||t.lease_until<=iso()||!await d.consent(t.user_id))fail('LEASE',403);
    } else if(actor.role!=='editor'||actor.target!=='editor:'+t.dot_editor_id||t.job_status!=='dot_taken'||t.dot_lease_until<=iso())fail('LEASE',403);
    return {asset_id:t.asset_id,job_id:t.job_id,sha:t.asr_zip_sha256||null,generation:t.dot_lease_generation||null,repaired:t.asr_repair_count>0};
  }
  async function ticket(actor,tid){
    const bound=await source(actor,tid);
    for(const [k,v] of tickets)if(v.expires<now())tickets.delete(k);
    if(tickets.size>=256)fail('BUSY',429);
    const token=d.id('zip'),expires=now()+300000;
    tickets.set(token,{target:actor.target,user:actor.user_id,tid,expires,bound});
    return {asset_id:bound.asset_id,url:'/api/mentor-archive/source/'+token,expires_at:iso(expires),requires_same_bearer:true, ...(bound.repaired?{editor_asr_binding:{asrSha:bound.sha,generation:bound.generation}}:{})};
  }
  async function redeem(actor,token) {
    const r=tickets.get(token);
    if(!r||r.target!==actor.target||r.user!==actor.user_id||r.expires<=now())fail('NOT_FOUND',404);
    tickets.delete(token);
    const active=await source(actor,r.tid);
    if(active.asset_id!==r.bound.asset_id || active.job_id!==r.bound.job_id ||
      active.sha!==r.bound.sha || active.generation!==r.bound.generation)fail('STALE',409);
    if(active.repaired){
      const archive=await fs.readFile(await queue.asrZipPath(active.job_id,active.sha));
      if(sha(archive)!==active.sha)fail('SOURCE',409);
      const current=await source(actor,r.tid);
      if(current.sha!==active.sha || current.generation!==active.generation)fail('STALE',409);
      const job=await queue.get(active.job_id);
      return {archive,video_id:job.video_id,editor_asr_binding:{asrSha:active.sha,generation:active.generation}};
    }
    const row=await get('SELECT archive,video_id FROM mentor_assets WHERE user_id=? AND asset_id=?',[actor.user_id,active.asset_id]);
    if(!row)fail('NOT_FOUND',404);
    return row;
  }
  async function inspect(job,bytes) {
    if(!Buffer.isBuffer(bytes)||!bytes.length||bytes.length>48*1024**2)fail('PACKAGE_SIZE',413);
    const asr=await fs.readFile(await queue.asrZipPath(job.job_id,job.asr_zip_sha256));
    if(sha(asr)!==job.asr_zip_sha256)fail('SOURCE',409);
    const evidence=readRaw(asr);
    let parsed;
    try { parsed=await inspectArchive(bytes,{mode:'youtube',youtubeUrl:job.url,
      ...(job.asr_repair_count>0||evidence.targeted||evidence.omitted?.length?{expectedAsrSha:job.asr_zip_sha256,expectedAudioSha:media.segmentsFromAsrZip(asr).audio?.sha256,verifyAsrSegments:raw=>matchesRawSegments(evidence,raw)}:{} )}); }
    catch(e) {
      const code=/^(MATERIAL_|PACKAGE_|ZIP_|MANIFEST_|CANONICAL_|PLAYBACK_)/.test(e.code||'')?e.code:'MATERIAL_ARCHIVE_INVALID';
      throw new MediaQueueError(code,400);
    }
    if(parsed.videoId!==job.video_id)fail('SOURCE',409);
    const recoveredWords=new Map();
    const view=project(parsed.snapshot,evidence,recoveredWords);
    if(evidence.omitted?.length && !matchesLexicalIntervals(evidence,view.rows))
      fail('MATERIAL_ASR_REVISION_MISMATCH',400);
    const text=parsed.snapshot.library.texts[0],rows=text.rows;
    // Targeted editorial decisions do not rewrite the immutable raw track. The
    // reviewed display text must appear verbatim at its original interval, and
    // its word timing is intentionally disabled rather than transferred by position.
    for(const q of evidence.editorial||[]){const hits=view.rows.filter(r=>r.start_ms===q.start_ms&&r.end_ms===q.end_ms&&r.he.normalize('NFC')===q.display_text.normalize('NFC'));if(hits.length!==1)fail('TARGETED_EDITORIAL_MISSING',422,{operation_id:q.operation_id});recoveredWords.set(hits[0].order_index,[]);}
    const issues=rows.map((r,i)=>({i,r})).filter(({r,i})=>!r.hebrew_plain?.trim() || !r.russian?.trim() ||
      !r.hebrew_niqqud?.trim() || !r.translit?.trim() || !r.translit_ru?.trim() ||
      !view.rows[i].raw.some(s=>s.start<=view.rows[i].start_ms && s.end>view.rows[i].start_ms) ||
      !view.rows[i].raw.some(s=>s.start<view.rows[i].end_ms && s.end>=view.rows[i].end_ms));
    if(issues.length||parsed.wordGlossRows!==parsed.rowCount||parsed.wordGlossRejected)
      throw new MediaQueueError('MATERIAL_MENTOR_INCOMPLETE',409,{missing:issues.slice(0,100).map(x=>x.i),context:parsed.wordGlossRows,rows:parsed.rowCount});
    const timing=wordTimingLayer(rows,text.source_meta.source.audio,media.asrWordsFromZip(asr),recoveredWords,text.source_meta.word_timing_excluded_rows);
    const quality={rows:parsed.rowCount,context:parsed.wordGlossRows,word_timing:timing?.rows.length||0,
      recovered_rows:view.rows.filter(r=>r.raw.some(s=>s.origin==='raw/windows.jsonl')).length,
      warnings:view.signals.length,accuracy_validated:false,
      ...(evidence.omitted?.length?{excluded_nonlexical_source_rows:evidence.omitted}: {})};
    return {quality,rows:view.rows,signals:view.signals,recoveredWords};
  }
  async function checkPublication(job, editorId, bytes, approval, sourceBinding=null) {
    const cfg=job.mentor;
    const t=await get('SELECT t.*,j.dot_editor_id,j.dot_lease_until,j.dot_lease_generation,j.asr_repair_count,j.asr_zip_sha256,j.status current_job_status,j.archive_sha256 FROM mentor_tasks t JOIN media_jobs j ON t.job_id=j.job_id WHERE t.task_id=? AND t.job_id=?',[cfg.task_id,job.job_id]);
    if(!t || t.audience!=='public' || !cfg.rights_at || t.dot_editor_id!==String(editorId) || !await d.owner(t.user_id))fail('DENIED',403);
    if(t.asr_repair_count>0 && (sourceBinding?.asrSha!==t.asr_zip_sha256 || sourceBinding?.generation!==t.dot_lease_generation))fail('STALE',409);
    if(!['dot_taken','publishing','needs_review'].includes(job.status))fail('STATE',409);
    const digest=sha(bytes);
    if(job.status==='needs_review' && !approval){
      if(t.review_sha!==digest)fail('STALE',409);
      return {job,pending_review:true};
    }
    if(job.status==='dot_taken' && t.dot_lease_until<iso())fail('LEASE',409);
    if(destinations.permanent(cfg)){
      destinations.validate(cfg,destinations.choices((await publication.getPublicMediatheque()).structure));
    }
    const checked=await inspect(job,bytes);
    if (cfg.review && job.status==='publishing' && t.asr_repair_count>0) {
      if(t.current_job_status!=='publishing' || t.archive_sha256!==digest || t.review_sha!==digest ||
         !t.asr_review_token || t.asr_approved_generation!==t.dot_lease_generation ||
         !t.review_zip || sha(t.review_zip)!==digest)fail('STALE',409);
      return {recoveredWords:checked.recoveredWords};
    }
    if(cfg.review && (!approval || approval.uid!==t.user_id || approval.sha!==digest || digest!==t.review_sha || (t.asr_repair_count>0 && approval.reviewToken!==t.asr_review_token))){
      await tx(async()=>{
        const r=await run("UPDATE media_jobs SET status='needs_review',updated_at=? WHERE job_id=? AND status='dot_taken' AND dot_editor_id=? AND asr_zip_sha256=? AND COALESCE(dot_lease_generation,'')=?",[iso(),job.job_id,editorId,t.asr_zip_sha256,t.dot_lease_generation||'']);
        if(!r.changes)fail('STATE',409);
        await run("UPDATE mentor_tasks SET review_zip=?,review_sha=?,asr_review_token=?,asr_approved_generation=NULL,quality_json=?,updated_at=? WHERE task_id=?",
          [bytes,digest,t.asr_repair_count>0?randomUUID():null,JSON.stringify(checked.quality),iso(),t.task_id]);
        await event(t.user_id,t.batch_id,t.task_id,'needs_review');
      });
      return {job:await queue.get(job.job_id),pending_review:true,quality:checked.quality};
    }
    if(cfg.review) await tx(async()=> {
      const r=await run("UPDATE media_jobs SET status='dot_taken',dot_lease_until=?,updated_at=? WHERE job_id=? AND status='needs_review' AND dot_editor_id=? AND asr_zip_sha256=? AND COALESCE(dot_lease_generation,'')=? AND EXISTS(SELECT 1 FROM mentor_tasks WHERE task_id=? AND review_sha=? AND COALESCE(asr_review_token,'')=?)",
        [iso(now()+14400000),iso(),job.job_id,editorId,t.asr_zip_sha256,t.dot_lease_generation||'',t.task_id,digest,t.asr_review_token||'']);
      if(!r.changes)fail('STALE',409);
      if(t.asr_repair_count>0) {
        const approved=await run('UPDATE mentor_tasks SET asr_approved_generation=? WHERE task_id=? AND review_sha=? AND asr_review_token=?',
          [t.dot_lease_generation,t.task_id,digest,t.asr_review_token]);
        if(!approved.changes)fail('STALE',409);
      }
      await event(t.user_id,t.batch_id,t.task_id,'approved');
    });
    const written=await run("UPDATE mentor_tasks SET quality_json=?,updated_at=? WHERE task_id=? AND EXISTS(SELECT 1 FROM media_jobs WHERE job_id=? AND asr_zip_sha256=? AND COALESCE(dot_lease_generation,'')=?)",[JSON.stringify(checked.quality),iso(),t.task_id,job.job_id,t.asr_zip_sha256,t.dot_lease_generation||'']);
    if(!written.changes)fail('STALE',409);
    return {recoveredWords:checked.recoveredWords};
  }
  async function review(uid,tid,action,expected,reviewToken=null) {
    if(!await d.owner(uid))fail('DENIED',403);
    const t=await get("SELECT t.*,j.dot_editor_id,j.asr_zip_sha256,j.dot_lease_generation,j.asr_repair_count FROM mentor_tasks t JOIN media_jobs j ON j.job_id=t.job_id WHERE t.task_id=? AND t.user_id=? AND j.status='needs_review'",[tid,uid]);
    if(!t || !t.review_zip || sha(t.review_zip)!==t.review_sha)fail('STALE',409);
    if(action==='read'){
      const {quality,rows,signals}=await inspect(await queue.get(t.job_id),t.review_zip);
      return {sha:t.review_sha,quality,rows,signals,...(t.asr_repair_count>0?{review_token:t.asr_review_token}:{})};
    }
    if(expected!==t.review_sha || (t.asr_repair_count>0 && (!t.asr_review_token || reviewToken!==t.asr_review_token)))fail('STALE',409);
    if(action==='return'){
      return tx(async()=>{
        const r=await run("UPDATE media_jobs SET status='asr_ready',dot_editor_id=NULL,dot_lease_until=NULL,dot_lease_generation=NULL,updated_at=? WHERE job_id=? AND status='needs_review' AND asr_zip_sha256=? AND COALESCE(dot_lease_generation,'')=? AND dot_editor_id=? AND EXISTS(SELECT 1 FROM mentor_tasks WHERE task_id=? AND review_sha=? AND COALESCE(asr_review_token,'')=?)",
          [iso(),t.job_id,t.asr_zip_sha256,t.dot_lease_generation||'',t.dot_editor_id,tid,expected,t.asr_review_token||'']);
        if(!r.changes)fail('STALE',409);
        await run('UPDATE mentor_tasks SET review_zip=NULL,review_sha=NULL,asr_review_token=NULL,asr_approved_generation=NULL WHERE task_id=?',[tid]);
        await event(uid,t.batch_id,tid,'returned');return {returned:true};
      });
    }
    if(action!=='approve')fail('INPUT');
    const r=await d.publish(t.job_id,t.dot_editor_id,t.review_zip,{uid,sha:expected,reviewToken},t.asr_repair_count>0?{asrSha:t.asr_zip_sha256,generation:t.dot_lease_generation}:null);
    await run("UPDATE mentor_tasks SET review_zip=NULL,asr_review_token=NULL,asr_approved_generation=NULL WHERE task_id=? AND review_sha=? AND COALESCE(asr_review_token,'')=? AND EXISTS(SELECT 1 FROM media_jobs WHERE job_id=? AND status='published' AND asr_zip_sha256=? AND COALESCE(dot_lease_generation,'')=?)",
      [tid,expected,t.asr_review_token||'',t.job_id,t.asr_zip_sha256,t.dot_lease_generation||'']);
    return {url:d.href(r.material.slug,r.material.workId)};
  }

  // A personal request never enters media_jobs or calls a publisher. Its rows
  // go through the same order validation, quota, consent and device sync as chat.
  async function privateTask(actor,tid,includeDone=false) {
    const t=await get("SELECT t.*,a.video_id,a.archive,a.zip_sha FROM mentor_tasks t JOIN mentor_assets a ON a.asset_id=t.asset_id AND a.user_id=t.user_id WHERE t.task_id=? AND t.user_id=? AND t.audience='private'",[tid,actor.user_id]);
    if(!t || !allowed(t.assignee,actor) || t.editor!==actor.target)fail('NOT_FOUND',404);
    if(t.status==='delivered' && includeDone)return t;
    if(t.status!=='working'||t.lease_until<=iso())fail('LEASE',409);
    if(sha(t.archive)!==t.zip_sha)fail('SOURCE',409);
    return t;
  }
  async function take(actor,a){
    const uid=actor.user_id, stamp=iso();
    const t=await tx(async()=>{
      const t=await get("SELECT * FROM mentor_tasks WHERE user_id=? AND audience='private' AND assignee IN (?,?) AND (status='waiting' OR (status='working' AND (lease_until<=? OR editor=?))) AND (?='' OR task_id=?) AND (?='' OR batch_id=?) ORDER BY CASE WHEN editor=? THEN 0 ELSE 1 END,rowid LIMIT 1",
        [uid,actor.target,actor.role+':*',stamp,actor.target,a.task_id||'',a.task_id||'',a.batch_id||'',a.batch_id||'',actor.target]);
      if(!t)return null;
      await run("UPDATE mentor_tasks SET status='working',editor=?,lease_until=?,updated_at=? WHERE task_id=?",[actor.target,iso(now()+14400000),stamp,t.task_id]);
      await event(uid,t.batch_id,t.task_id,'taken');return t;
    });
    if(!t)return {task:null};
    const p=await d.batch(uid,t.batch_id), x=p.rows.find(x=>x.asset_id===t.asset_id);
    return {task:{task_id:t.task_id,title:x.title,source:x.url,ordinal:t.ordinal,segments:x.metrics.segments,completed:Object.keys(JSON.parse(t.rows_json||'{}')).length}};
  }
  async function privateRows(actor,a,write){
    const t=await privateTask(actor,a.task_id), info=media.segmentsFromAsrZip(t.archive), from=Number(a.from||0);
    if(!Number.isInteger(from)||from<0||from>=info.segments.length)fail('RANGE');
    if(!write){
      const saved=JSON.parse(t.rows_json||'{}');
      return {total:info.segments.length,segments:info.segments.slice(from,from+100).map(s=>({...s,row:saved[s.i]})),gaps:info.gaps.slice(0,100)};
    }
    if(!Array.isArray(a.rows)||!a.rows.length||a.rows.length>100||from+a.rows.length>info.segments.length)fail('RANGE');
    const checked=a.rows.map((item,i)=>{
      const {row,problems}=media.checkRow(item,from+i);
      if(!row || problems.length || (!row.drop && !required(row)))fail('ROW',422,{index:from+i,problems});
      return row;
    });
    return tx(async()=>{
      const current=await privateTask(actor,a.task_id), rows=JSON.parse(current.rows_json||'{}');
      checked.forEach((r,i)=>{rows[from+i]=r;});
      const encoded=JSON.stringify(rows);
      if(Buffer.byteLength(encoded)>12*1024*1024)fail('SIZE',413);
      await run('UPDATE mentor_tasks SET rows_json=?,lease_until=?,updated_at=? WHERE task_id=?',[encoded,iso(now()+14400000),iso(),t.task_id]);
      return {saved:checked.length,remaining:info.segments.length-Object.keys(rows).length};
    });
  }
  async function finish(actor,a){
    if(pending.has(a.task_id))fail('BUSY',409);
    pending.add(a.task_id);
    try {
      const t=await privateTask(actor,a.task_id,true);
      if(t.status==='delivered')return {already:true,url:privateLink(t.artifact)};
      const uid=t.user_id, rows=JSON.parse(t.rows_json||'{}'), data=media.segmentsFromAsrZip(t.archive);
      if(data.segments.some(s=>!rows[s.i]))fail('INCOMPLETE',409);
      const raw=readRaw(t.archive).segments, segments=data.segments.filter(s=>!rows[s.i].drop);
      if(!segments.length)fail('EMPTY');
      const plan=await d.batch(uid,t.batch_id), item=plan.rows.find(x=>x.asset_id===t.asset_id);
      const quality=JSON.parse(t.quality_json||'{"lessons":[],"rows":0,"word_timing":0,"context":0}');
      // Private assistant orders have a 1000-line cap. Split long clips without
      // resetting the video clock and retain each confirmed chapter on retry.
      for(let off=quality.rows;off<segments.length;off+=1000){
        const corrected=segments.slice(off,off+1000).map(s=>{
          const source=raw.find(x=>Math.round(x.start*1000)===s.start_ms && Math.round(x.end*1000)===s.end_ms);
          const words=source?.words?.map(w=>({word:w.word,start:w.start,end:w.end}));
          const timing={start:s.start_ms/1000,end:s.end_ms/1000};
          return {...rows[s.i],timing,...(words?.length && words.length<=256 && words.every((w,i)=>w.word?.trim()&&w.start>=timing.start&&w.end>w.start&&w.end<=timing.end&&(!i||w.start>=words[i-1].start&&w.end>=words[i-1].end))?{words}:{})};
        });
        const result=await work.createMaterial(uid,{text:corrected.map(r=>r.he_plain).join('\n'),
          title:String(a.title||item.title).slice(0,180)+(segments.length>1000?' · '+(1+off/1000):''),
          tags:[plan.title.slice(0,60)],options:{en:false,context:true,niqqud:true,translit:true},source:{kind:'youtube',url:item.url}});
        if(result.ok===false)return result;
        let ready=result;
        if(result.order) {
          const oid=result.order.order_id;
          for(let i=0;i<corrected.length;i+=100){
            const part=corrected.slice(i,i+100);
            const saved=await work.submitPart(uid,oid,{row_from:i,row_to:i+part.length-1,rows:part});
            if(!saved.ok)return saved;
          }
          ready=await work.finishOrder(uid,oid);
        }
        if(!ready.text_key)return ready;
        quality.lessons.push(privateLink(ready.text_key));quality.rows+=corrected.length;quality.context+=corrected.length;
        quality.word_timing+=Number(ready.video_timing_coverage?.rows_with_word_timing||0);
        await run('UPDATE mentor_tasks SET quality_json=?,updated_at=? WHERE task_id=?',[JSON.stringify(quality),iso(),t.task_id]);
      }
      await run("UPDATE mentor_tasks SET status='delivered',artifact=?,rows_json=NULL,lease_until=NULL,updated_at=? WHERE task_id=? AND editor=?",
        [decodeURIComponent(quality.lessons[0].split('open=')[1]),iso(),t.task_id,actor.target]);
      await event(uid,t.batch_id,t.task_id,'delivered');
      return {url:quality.lessons[0],lessons:quality.lessons,quality};
    } finally {pending.delete(a.task_id);}
  }

  async function agent(actor,method,a={}) {
    const uid=actor.user_id;
    await d.access(uid);
    if(actor.role==='editor'&&!await d.owner(uid))fail('DENIED',403);
    if(method==='mentor_catalog') {
      const rows=await d.catalog(actor,a), start=Math.max(0,Number(a.offset)||0);
      const choices=actor.role==='editor'?await d.options(uid):null;
      return {total:rows.length,items:rows.slice(start,start+100),
        ...(choices?{collections:choices.collections,categories:choices.categories}:{})};
    }
    if(method==='mentor_plan') {
      const result=await d.preview(actor,a);
      const {candidates,...safe}=result;
      return {...safe,rows:result.rows.slice(0,50),total:result.rows.length,excluded:result.excluded.slice(0,50)};
    }
    if(method==='mentor_tasks'){
      const tasks=(await d.taskList(uid,a.batch_id||null)).filter(t=>allowed(t.assignee,actor));
      return {total:tasks.length,tasks:tasks.slice(Math.max(0,a.offset||0),Math.max(0,a.offset||0)+100)};
    }
    if(method==='mentor_source')return ticket(actor,a.task_id);
    if(!await d.consent(uid))fail('CLOUD_REQUIRED',403);
    if(method==='mentor_take_private')return take(actor,a);
    if(method==='mentor_private_segments')return privateRows(actor,a,false);
    if(method==='mentor_private_rows')return privateRows(actor,a,true);
    if(method==='mentor_deliver_private')return finish(actor,a);
    if(method==='mentor_decline_private'){
      const t=await privateTask(actor,a.task_id);
      await run("UPDATE mentor_tasks SET status='declined',error=?,rows_json=NULL,updated_at=? WHERE task_id=? AND editor=?",[String(a.reason||'').slice(0,300),iso(),t.task_id,actor.target]);
      await event(uid,t.batch_id,t.task_id,'declined');return {declined:true};
    }
    fail('NOT_FOUND',404);
  }
  return {checkPublication,review,agent,redeem};
}
module.exports={createMentorWork};
