'use strict';
const { randomUUID, randomBytes } = require('node:crypto');
const fs = require('node:fs'), path = require('node:path');
const { dbGet, dbAll, dbRun } = require('../db/newsRepo');
const { withTxnLock } = require('../db/txnLock');
const { MediaQueueError } = require('./mediaQueueRepo');
const { inspect, rank, sha, knownSet } = require('./mentorCourse');
const destinations = require('./mentorDestination');
const { connectionEditorId } = require('../news/newsEditorAuth');
const fail = (code, status=400, detail=null) => { throw new MediaQueueError('MENTOR_'+code,status,detail); };
const text = (value,max=240) => String(value ?? '').replace(/[\u0000-\u001f]/g,' ').trim().slice(0,max);
const id = prefix => prefix+'_'+randomUUID().replaceAll('-','');
const videoUrl = v => 'https://www.youtube.com/watch?v='+v;
const href = (slug,work) => '/library.html?public_corpus='+encodeURIComponent(slug)+'&public_work='+encodeURIComponent(work);
const allowed = (scope,actor) => scope === actor.target || scope === actor.role+':*';
const userView = r => ({asset_id:r.asset_id,video_id:r.video_id,url:videoUrl(r.video_id),title:r.title,channel:r.channel,
  playlist_id:r.playlist_id,playlist:r.playlist,position:r.position,seconds:r.seconds,profile:r.profile,
  metrics:JSON.parse(r.metrics_json),created_at:r.created_at});
const sqlSelect = 'SELECT a.asset_id,a.video_id,a.profile,a.seconds,a.metrics_json,a.created_at,a.grant_to,o.*';
const sqlFrom = ' FROM mentor_assets a JOIN mentor_origins o ON o.asset_id=a.asset_id AND o.user_id=a.user_id WHERE a.user_id=?';
const ACTIVE = "('queued','acquiring','asr','asr_ready','dot_taken','publishing','needs_review','published','owner_deleted')";
const urlFor = t => t.status==='owner_deleted' ? null : t.published_slug && t.published_work_id ? href(t.published_slug,t.published_work_id)
  : t.artifact ? '/library.html?open='+encodeURIComponent(t.artifact) : null;

function createMentorLibrary(deps) {
  const {db, dataDir, ownerActor, publication, queue, work, now=Date.now} = deps;
  const get=(s,p=[])=>dbGet(db,s,p), all=(s,p=[])=>dbAll(db,s,p), run=(s,p=[])=>dbRun(db,s,p);
  const iso=(ms=now())=>new Date(ms).toISOString();
  const tx=fn=>withTxnLock(async()=>{
    await run('BEGIN IMMEDIATE');
    try {const result=await fn();await run('COMMIT');return result;}
    catch(e){await run('ROLLBACK').catch(()=>{});throw e;}
  });
  const event=(uid,bid,tid,name)=>run('INSERT INTO mentor_events(user_id,batch_id,task_id,event,at) VALUES(?,?,?,?,?)',[uid,bid,tid,name,iso()]);
  const asrFile=hash=>path.join(dataDir,'media-queue','asr',hash+'.zip');
  const owner=async uid=>String((await ownerActor()).id)===String(uid);
  async function access(uid){
    if(!uid)fail('DENIED',403);
    if(!await owner(uid) && !await deps.consent(uid))fail('CLOUD_REQUIRED',403);
  }
  async function link(uid, fingerprint) {
    await access(uid);
    if(!/^[0-9a-f]{64}$/.test(fingerprint))fail('PAIR');
    const prev=await get('SELECT * FROM mentor_devices WHERE secret_hash=?',[fingerprint]);
    if(prev){
      if(prev.user_id!==uid || prev.revoked_at || prev.expires_at<=iso())fail('PAIR',409);
      return {device_id:prev.device_id};
    }
    const device=id('mpc');
    await run('INSERT INTO mentor_devices(device_id,user_id,secret_hash,created_at,expires_at) VALUES(?,?,?,?,?)',
      [device,uid,fingerprint,iso(),iso(now()+180*86400000)]);
    return {device_id:device};
  }
  async function device(token){
    if(!/^lppl_[a-f0-9]{64}$/.test(token||''))fail('PAIR',401);
    const row=await get('SELECT device_id,user_id FROM mentor_devices WHERE secret_hash=? AND revoked_at IS NULL AND expires_at>?',[sha(token),iso()]);
    if(!row)fail('PAIR',401);
    await access(row.user_id); return row;
  }
  async function revoke(uid,deviceId){
    await run('UPDATE mentor_devices SET revoked_at=? WHERE user_id=? AND device_id=?',[iso(),uid,deviceId]);
    return {revoked:true};
  }
  async function ingest(actor, meta, bytes){
    const uid=actor.user_id;
    if(!/^[\w-]{11}$/.test(meta.video_id||'') || meta.url!==videoUrl(meta.video_id) ||
        !/^[\w-]{8,96}$/.test(meta.playlist_id||'') || !Number.isInteger(meta.position) || meta.position<1 ||
        !text(meta.title) || (meta.duration_sec!=null && (!Number.isFinite(meta.duration_sec)||meta.duration_sec<=0))) fail('SOURCE');
    if(!Buffer.isBuffer(bytes) || !bytes.length)fail('BAD_ARCHIVE');
    let info;
    try{info=inspect(bytes,meta,{allowVerifiedWhitespace:meta.admission?.mode==='best_available_v1'});}catch(e){if(e instanceof MediaQueueError)throw e;fail('BAD_ARCHIVE',422);}
    const isOwner=await owner(uid);
    let admission=null;
    if(meta.admission!==undefined){
      const a=meta.admission;
      if(!isOwner||!actor.device_id)fail('BEST_AVAILABLE_OWNER',403);
      if(!a||a.mode!=='best_available_v1'||a.source_review_status!=='review_required'||
        a.source_zip_sha256!==meta.sha256||!/^[a-f0-9]{64}$/.test(a.hold_sha256||'')||
        typeof a.reason!=='string'||!a.reason.trim()||a.reason.length>240)fail('BEST_AVAILABLE_INVALID',422);
      let parent;try{parent=require('./asrTargetedRevision').readParent(bytes,meta.video_id,info.audio,{allowVerifiedWhitespace:true});}catch{fail('BAD_ARCHIVE',422,'best_available_structure');}
      if(parent.m.targeted_v1||parent.m.legacy_preflight)fail('BEST_AVAILABLE_INVALID',422);
      admission={mode:'best_available_v1',source_review_status:'review_required',source_zip_sha256:meta.sha256,
        hold_sha256:a.hold_sha256,reason:text(a.reason),classification:'paired_device_hold_declaration',
        human_audio_verified:false,accuracy_validated:false};
      info.metrics.admission=admission;
    }
    const max=isOwner?1024:128;
    return tx(async()=>{
      if(actor.device_id && !await get('SELECT 1 ok FROM mentor_devices WHERE device_id=? AND user_id=? AND revoked_at IS NULL AND expires_at>?',[actor.device_id,uid,iso()]))fail('PAIR',401);
      const prev=await get('SELECT asset_id,zip_sha,metrics_json FROM mentor_assets WHERE user_id=? AND video_id=? AND audio_sha=?',[uid,meta.video_id,info.audio]);
      const asset=prev?.asset_id||id('asr');
      if(prev && prev.zip_sha!==meta.sha256)fail('REVISION_CONFLICT',409);
      if(prev && JSON.stringify(JSON.parse(prev.metrics_json).admission||null)!==JSON.stringify(admission))fail('BEST_AVAILABLE_CONFLICT',409);
      if(!prev){
        const size=await get('SELECT SUM(bytes) n FROM mentor_assets WHERE user_id=?',[uid]);
        if((size.n||0)+bytes.length>max*1024*1024)fail('QUOTA',413);
        const disk=await fs.promises.statfs(dataDir);
        if(disk.bavail*disk.bsize<1024**3+bytes.length*3)fail('STORAGE',507);
        await run('INSERT INTO mentor_assets(asset_id,user_id,video_id,audio_sha,zip_sha,bytes,profile,seconds,metrics_json,features_json,archive,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
          [asset,uid,meta.video_id,info.audio,meta.sha256,bytes.length,info.profile,info.seconds,JSON.stringify(info.metrics),JSON.stringify(info.features),bytes,iso()]);
      }
      await run('INSERT INTO mentor_origins(user_id,asset_id,playlist_id,position,playlist,channel,title,device_id) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(user_id,asset_id,playlist_id) DO UPDATE SET position=excluded.position,device_id=excluded.device_id',
        [uid,asset,meta.playlist_id,meta.position,text(meta.playlist),text(meta.channel),text(meta.title,500),actor.device_id||null]);
      return {asset_id:asset,existing:!!prev,...(admission?{admission}:{})};
    });
  }
  async function assignmentTargets(uid,admin) {
    const targets=[], connections=await all('SELECT connection_id,client_name,display_name,scope FROM assistant_connections WHERE user_id=? AND revoked_at IS NULL ORDER BY created_at DESC',[uid]);
    if(admin){
      targets.push({id:'editor:*',name:'Редакторы',role:'editor'});
      const editorIds=new Set();
      for(const e of await all("SELECT editor_id,label FROM news_editors WHERE status='ACTIVE'")){
        targets.push({id:'editor:'+e.editor_id,name:e.label,role:'editor'});editorIds.add(e.editor_id);
      }
      for(const c of connections.filter(c=>c.scope==='editor')){
        const editor=connectionEditorId(c.connection_id);
        if(!editorIds.has(editor))targets.push({id:'editor:'+editor,name:c.client_name,role:'editor'});
      }
    }
    for(const c of connections.filter(c=>c.scope==='orders'))targets.push({id:'assistant:'+c.connection_id,name:c.display_name||c.client_name,role:'assistant'});
    targets.push({id:'assistant:*',name:'Мои наставники',role:'assistant'});
    return targets;
  }
  async function taskOptions(uid){
    await access(uid);
    return assignmentTargets(uid,await owner(uid));
  }
  async function options(uid) {
    await access(uid);
    const admin=await owner(uid), targets=await assignmentTargets(uid,admin);
    const s=admin?(await publication.getPublicMediatheque()).structure:null;
    return {admin,targets,...(admin&&targetedIngress.enabled?{targeted_ingress_v1:true,model_review_enabled:targetedIngress.modelReviewEnabled,model_reviewers:await targetedIngress.modelReviewers(uid)}:{}),...destinations.choices(s),
      devices:await all('SELECT device_id,created_at,expires_at FROM mentor_devices WHERE user_id=? AND revoked_at IS NULL AND expires_at>?',[uid,iso()])};
  }
  async function catalog(actor, q={}, features=false) {
    const uid=actor.user_id; await access(uid);
    const params=[uid];
    let sql=sqlSelect+(features?',a.features_json':'')+sqlFrom;
    if(actor.role!=='user') {sql+=' AND a.grant_to IN (?,?)';params.push(actor.target,actor.role+':*');}
    if(q.playlist_id){sql+=' AND o.playlist_id=?';params.push(text(q.playlist_id));}
    if(Array.isArray(q.ids)){sql+=' AND a.asset_id IN (SELECT value FROM json_each(?))';params.push(JSON.stringify(q.ids.slice(0,2000)));}
    if(q.search){sql+=' AND instr(lower(o.title||char(32)||o.playlist||char(32)||o.channel||char(32)||a.video_id),lower(?))>0';params.push(text(q.search));}
    if(q.min_seconds>0){sql+=' AND a.seconds>=?';params.push(Number(q.min_seconds));}
    if(q.max_seconds>0){sql+=' AND a.seconds<=?';params.push(Number(q.max_seconds));}
    const rows=await all(sql+' ORDER BY o.playlist,o.position LIMIT 10000',params);
    const stats=await taskList(uid);
    const byAsset=new Map();
    for(const t of stats) if(!byAsset.has(t.asset_id)) byAsset.set(t.asset_id,t);
    return rows.map(r=>{
      const item=userView(r);
      if(features)item.features=JSON.parse(r.features_json);
      const task=byAsset.get(r.asset_id);
      if(actor.role==='user')item.grant_to=r.grant_to;
      if(task && (actor.role==='user'||allowed(task.assignee,actor))){
        item.status=task.status;item.url_result=task.url;item.batch_id=task.batch_id;
      }
      return item;
    }).filter(x=>(!q.status || (x.status||'stored')===q.status) &&
      (!q.language || x.metrics.language===q.language) &&
      (!q.quality || (q.quality==='flagged')===!!(x.metrics.gaps||x.metrics.unresolved)));
  }
  async function grant(uid, ids, target) {
    if(!Array.isArray(ids)||!ids.length||ids.length>2000)fail('SELECTION');
    if(target && !(await options(uid)).targets.some(t=>t.id===target))fail('DENIED',403);
    const r=await run("UPDATE mentor_assets SET grant_to=? WHERE user_id=? AND asset_id IN (SELECT value FROM json_each(?))",[target||'',uid,JSON.stringify(ids)]);
    return {changed:r.changes};
  }
  // These guards are shared by the owner UI and the write. A public linked
  // copy or a task with an incumbent publication/review must stay untouched.
  const publicCanHandoff = `t.audience='public' AND j.status IN ('asr_ready','dot_taken') AND j.created_by=t.user_id
    AND j.asr_zip_sha256 IS NOT NULL AND j.upload_count=0
    AND json_extract(j.mentor_json,'$.task_id')=t.task_id
    AND json_extract(j.mentor_json,'$.assignee')=t.assignee
    AND NOT EXISTS(SELECT 1 FROM media_asr_repairs r WHERE r.job_id=j.job_id AND r.mode='targeted_v1' AND r.status IN ('requested','staged'))`;
  const privateCanHandoff = `t.audience='private' AND t.job_id IS NULL AND t.status IN ('waiting','working')
    AND t.artifact IS NULL AND COALESCE(json_extract(t.quality_json,'$.rows'),0)=0
    AND COALESCE(json_array_length(t.quality_json,'$.lessons'),0)=0`;
  const taskRevision = 'MAX(t.updated_at,COALESCE(j.updated_at,t.updated_at))';
  async function taskList(uid,batch=null,task=null) {
    const rows=await all(`SELECT t.task_id,t.batch_id,t.asset_id,t.assignee,t.ordinal,t.audience,t.artifact,t.job_id,
      ${taskRevision} updated_at,t.quality_json,t.error,j.error_code,COALESCE(j.status,t.status) status,j.published_slug,j.published_work_id,
      CASE WHEN t.audience='public' THEN 'editor:'||j.dot_editor_id ELSE t.editor END active_editor,
      CASE WHEN t.audience='public' THEN j.dot_lease_until ELSE t.lease_until END lease_until,
      CASE WHEN t.audience='private' THEN (SELECT count(*) FROM json_each(t.rows_json))
        WHEN json_extract(t.rows_json,'$.source_sha')=j.asr_zip_sha256 THEN (SELECT count(*) FROM json_each(t.rows_json,'$.rows'))
        ELSE 0 END checkpoint_rows,
      CASE WHEN (${privateCanHandoff}) OR (${publicCanHandoff}) THEN 1 ELSE 0 END can_handoff
      FROM mentor_tasks t LEFT JOIN media_jobs j ON j.job_id=t.job_id WHERE t.user_id=?`
      +(task?' AND t.task_id=?':batch?' AND t.batch_id=? ORDER BY t.ordinal':' ORDER BY t.rowid DESC LIMIT 5000'),
      task?[uid,task]:batch?[uid,batch]:[uid]);
    const admin=rows.some(r=>r.audience==='public'&&r.can_handoff)?await owner(uid):false;
    return rows.map(({quality_json,...r})=>({...r,url:urlFor(r),quality:JSON.parse(quality_json||'null'),
      can_handoff:!!r.can_handoff&&(r.audience==='private'||admin)}));
  }
  async function handoffTask(uid,input) {
    await access(uid);
    const {task_id:tid,expected_updated_at:expected,target}=input||{};
    if(typeof tid!=='string'||!tid||tid.length>96||typeof expected!=='string'||!Number.isFinite(Date.parse(expected))||
        (target!==null&&(typeof target!=='string'||!target||target.length>120)))fail('HANDOFF_INPUT');
    const admin=await owner(uid);
    await queue.mentorExclusive(()=>tx(async()=>{
      const t=await get(`SELECT t.task_id,t.batch_id,t.job_id,t.audience,t.assignee,t.updated_at task_updated,
        j.updated_at job_updated,j.mentor_json,j.status job_status,j.dot_lease_generation,${taskRevision} revision,
        CASE WHEN (${privateCanHandoff}) OR (${publicCanHandoff}) THEN 1 ELSE 0 END can_handoff
        FROM mentor_tasks t LEFT JOIN media_jobs j ON j.job_id=t.job_id WHERE t.user_id=? AND t.task_id=?`,[uid,tid]);
      if(!t)fail('NOT_FOUND',404);
      if(t.audience==='public'&&!admin)fail('DENIED',403);
      if(t.job_status==='owner_deleted')fail('HANDOFF_BLOCKED',409);
      if(t.revision!==expected)fail('HANDOFF_STALE',409);
      if(!t.can_handoff)fail('HANDOFF_BLOCKED',409);
      const isPublic=t.audience==='public';
      const role=isPublic||t.assignee.startsWith('editor:')?'editor':'assistant', assignee=target??role+':*';
      if(!(await assignmentTargets(uid,admin)).some(x=>x.id===assignee&&(!isPublic||x.role==='editor')))fail('DENIED',403);
      const stamp=iso(Math.max(now(),Date.parse(t.revision)+1));
      if(t.audience==='public'){
        const job=await run(`UPDATE media_jobs SET mentor_json=json_set(mentor_json,'$.assignee',?),status='asr_ready',
          dot_editor_id=NULL,dot_lease_until=NULL,dot_lease_generation=NULL,updated_at=?
          WHERE job_id=? AND created_by=? AND mentor_json IS ? AND status=? AND updated_at=? AND dot_lease_generation IS ?
          AND upload_count=0 AND NOT EXISTS(SELECT 1 FROM media_asr_repairs r WHERE r.job_id=media_jobs.job_id AND r.mode='targeted_v1' AND r.status IN ('requested','staged'))`,
          [assignee,stamp,t.job_id,uid,t.mentor_json,t.job_status,t.job_updated,t.dot_lease_generation]);
        if(job.changes!==1)fail('HANDOFF_STALE',409);
        const changed=await run(`UPDATE mentor_tasks SET assignee=?,review_zip=NULL,review_sha=NULL,asr_review_token=NULL,
          asr_approved_generation=NULL,updated_at=? WHERE task_id=? AND user_id=? AND updated_at=?`,[assignee,stamp,tid,uid,t.task_updated]);
        if(changed.changes!==1)fail('HANDOFF_STALE',409);
      } else {
        const changed=await run(`UPDATE mentor_tasks AS t SET assignee=?,status='waiting',editor=NULL,lease_until=NULL,
          private_lease_generation=NULL,updated_at=? WHERE task_id=? AND user_id=? AND updated_at=? AND (${privateCanHandoff})`,
          [assignee,stamp,tid,uid,t.task_updated]);
        if(changed.changes!==1)fail('HANDOFF_STALE',409);
      }
      await event(uid,t.batch_id,tid,'handoff');
    }));
    return {task:(await taskList(uid,null,tid))[0]};
  }
  async function storePlan(uid,kind,data){
    const batch=id('mb');
    await run("DELETE FROM mentor_batches WHERE user_id=? AND kind IN ('handoff','proposal') AND created_at<?",[uid,iso(now()-86400000)]);
    await run('INSERT INTO mentor_batches(batch_id,user_id,kind,json,created_at,updated_at) VALUES(?,?,?,?,?,?)',[batch,uid,kind,JSON.stringify(data),iso(),iso()]);
    return {batch_id:batch,url:'/mediatheque.html?mentor_request='+batch};
  }
  const handoffHref=batch_id=>({batch_id,url:'/mediatheque.html?mentor_request='+batch_id});
  const HANDOFF_TTL_MS=86400000, HANDOFF_MAX_FUTURE_MS=5*60*1000;
  async function handoffSelection(actor, data) {
    const items=await all('SELECT asset_id FROM mentor_origins WHERE device_id=? AND user_id=? AND playlist_id=?',
      [actor.device_id,actor.user_id,data.playlist_id]);
    const available=new Set(items.map(x=>x.asset_id));
    if(data.ids.some(x=>!available.has(x)))fail('SELECTION');
  }
  async function handoff(actor, body, {requireOperation=false}={}) {
    if(!body || !Array.isArray(body.ids)||!body.ids.length||body.ids.length>2000)fail('SELECTION');
    const data={ids:[...body.ids],playlist_id:body.playlist_id,course:!!body.course};
    if(!Object.hasOwn(body,'operation_id')){
      if(requireOperation)fail('HANDOFF_OPERATION');
      await handoffSelection(actor,data);
      return storePlan(actor.user_id,'handoff',data);
    }
    const op=typeof body.operation_id==='string'&&/^h1_([0-9]{13})_[a-f0-9]{32}$/.exec(body.operation_id);
    if(!op || !Object.keys(body).every(k=>['operation_id','ids','playlist_id','course'].includes(k)) ||
       typeof data.playlist_id!=='string'||!/^[\w-]{8,96}$/.test(data.playlist_id)||
       data.ids.some(x=>typeof x!=='string'||!/^asr_[a-f0-9]{32}$/.test(x)) ||
       new Set(data.ids).size!==data.ids.length || (Object.hasOwn(body,'course')&&typeof body.course!=='boolean'))
      fail('HANDOFF_OPERATION');
    const key=[actor.user_id,actor.device_id,body.operation_id];
    const requestJson=JSON.stringify(data), requestHash=sha(requestJson), issuedAt=Number(op[1]);
    // Date-bearing IDs let us prune receipts safely: an expired key can never
    // be interpreted as a new operation after its tombstone is removed.
    // Coordinate with other explicit transaction writers, but never BEGIN or
    // ROLLBACK on the shared connection here. One SQLite statement provisions
    // the draft and receipt, and its DB guards apply even across connections.
    return withTxnLock(async()=>{
      const time=now(), stamp=iso(time), cutoff=iso(time-HANDOFF_TTL_MS);
      const validateDevice=async()=>{
        if(!await get('SELECT 1 ok FROM mentor_devices WHERE user_id=? AND device_id=? AND revoked_at IS NULL AND expires_at>?',
          [actor.user_id,actor.device_id,stamp]))fail('PAIR',401);
      };
      const operation=()=>get(`SELECT o.request_sha256,o.batch_id,o.expires_at,b.json,b.created_at
        FROM mentor_handoff_operations o LEFT JOIN mentor_batches b
          ON b.user_id=o.user_id AND b.batch_id=o.batch_id AND b.kind='handoff'
        WHERE o.user_id=? AND o.device_id=? AND o.operation_id=?`,key);
      const exact=async(row, freshId)=>{
        if(row.request_sha256!==requestHash)fail('HANDOFF_CONFLICT',409);
        await handoffSelection(actor,data);
        if(row.expires_at<=stamp || !row.batch_id || row.json!==requestJson || row.created_at<=cutoff)
          fail('HANDOFF_EXPIRED',409);
        return {...handoffHref(row.batch_id),replayed:row.batch_id!==freshId};
      };
      await validateDevice();
      if(issuedAt>time+HANDOFF_MAX_FUTURE_MS)fail('HANDOFF_OPERATION');
      if(issuedAt+HANDOFF_TTL_MS<=time)fail('HANDOFF_EXPIRED',409);
      const prior=await operation();
      if(prior)return exact(prior,null);
      await handoffSelection(actor,data);
      const candidate=id('mb');
      await run(`INSERT INTO mentor_handoff_create
        (user_id,device_id,operation_id,request_sha256,batch_id,expires_at,created_at,request_json,plan_cutoff)
        SELECT ?,?,?,?,?,?,?,?,?
        WHERE EXISTS (SELECT 1 FROM mentor_devices WHERE user_id=? AND device_id=? AND revoked_at IS NULL AND expires_at>?)
          AND NOT EXISTS (SELECT 1 FROM mentor_handoff_operations WHERE user_id=? AND device_id=? AND operation_id=?)
          AND NOT EXISTS (SELECT 1 FROM json_each(?, '$.ids') requested WHERE NOT EXISTS
            (SELECT 1 FROM mentor_origins WHERE user_id=? AND device_id=? AND playlist_id=? AND asset_id=requested.value))`,
        [...key,requestHash,candidate,iso(issuedAt+HANDOFF_TTL_MS),stamp,requestJson,cutoff,
         actor.user_id,actor.device_id,stamp,...key,requestJson,actor.user_id,actor.device_id,data.playlist_id]);
      await validateDevice();
      const created=await operation();
      if(!created)fail('SELECTION');
      return exact(created,candidate);
    });
  }
  async function receipts(actor, playlist) {
    const assets=await all('SELECT a.asset_id,a.video_id,a.zip_sha,a.metrics_json FROM mentor_origins o JOIN mentor_assets a ON a.asset_id=o.asset_id WHERE o.device_id=? AND o.user_id=? AND o.playlist_id=?',[actor.device_id,actor.user_id,playlist]);
    const tasks=await taskList(actor.user_id);
    return {items:assets.map(({metrics_json,...a})=>{const t=tasks.find(t=>t.asset_id===a.asset_id),admission=JSON.parse(metrics_json).admission;return {...a,...(admission?{admission}:{}),status:t?.status||'stored',url:t?.url||null};})};
  }
  async function batch(uid,bid){
    const r=await get('SELECT * FROM mentor_batches WHERE user_id=? AND batch_id=?',[uid,bid]);
    if(!r)fail('NOT_FOUND',404);
    return {batch_id:r.batch_id,kind:r.kind,...JSON.parse(r.json),created_at:r.created_at};
  }
  async function preview(actor,q={}) {
    const uid=actor.user_id,opts=await options(uid);
    const assignee=actor.role==='user'?(q.target || opts.targets[0]?.id):actor.target;
    const target=opts.targets.find(x=>x.id===assignee);
    if(!target)fail('RECIPIENT',403);
    const canPublic=opts.admin && target.role==='editor' && actor.role!=='assistant';
    if(q.audience==='public'&&!canPublic)fail('PRIVATE_ONLY',403);
    const audience=canPublic && q.audience!=='private'?'public':'private';
    if(audience==='private' && !(await deps.consent(uid)))fail('CLOUD_REQUIRED',403);
    const course=!!q.course, count=Math.min(2000,Math.max(1,Math.floor(Number(q.count)|| (course?30:2000))));
    if(q.ids!=null && (!Array.isArray(q.ids)||!q.ids.length||q.ids.length>2000))fail('SELECTION');
    const selected=await catalog(actor,q,true);
    const prior=await taskList(uid);
    const published=audience==='public'?new Map((await all("SELECT video_id,status FROM media_jobs WHERE status IN "+ACTIVE)).map(r=>[r.video_id,r.status])):new Map();
    const skipped=[];
    const fresh=selected.filter(x=>{
      const old=prior.find(t=>t.asset_id===x.asset_id&&t.audience===audience&&!/^(failed|cancelled|withdrawn|declined)/.test(t.status));
      const reason=audience==='public'?published.get(x.video_id):old?.status;
      if(reason && !(reason==='published' && q.reuse_public===true)) {
        skipped.push({asset_id:x.asset_id,reason});return false;
      }
      return true;
    });
    let known=new Set(),hasMarks=false;
    if(course && actor.role!=='editor'){
      const view=await deps.known(uid);
      ({known,hasMarks}=await knownSet(view.manual,new Set(fresh.flatMap(x=>x.features.words.map(([w])=>w))),deps.keying));
    }
    const result=rank(fresh,known,{course,count,order:q.order,avoid_repeats:q.avoid_repeats??course});
    const destination=destinations.destination(q,opts,audience==='public');
    if(audience==='public' && q.reuse_public && !destinations.permanent(destination))fail('COLLECTION_REQUIRED');
    const data={...result,excluded:skipped.concat(result.excluded),title:text(q.title||result.rows[0]?.playlist||'YouTube',150),
      personalized:hasMarks,course,count,assignee,recipient:target.name,audience,...destination,
      ...(course&&actor.role==='editor'?{candidates:fresh.slice(0,2000).map(r=>r.asset_id)}:{}),
      reuse_public:audience==='public' && q.reuse_public===true,review:audience==='public'&&q.review===true,requested_by:actor.role,playlist_id:text(q.playlist_id||'')};
    if(!result.rows.length)return {...data,batch_id:null};
    const receipt=await storePlan(uid,'proposal',data);
    return {...data,...receipt};
  }
  async function personalize(uid,bid) {
    const p=await batch(uid,bid);
    if(p.kind!=='proposal'||p.requested_by!=='editor'||!p.course||!p.candidates?.length)fail('EXPIRED',409);
    // Only the user's own browser sees their vocabulary profile. Editor tokens
    // never receive learner projections or the private revision of the plan.
    return preview({user_id:uid,role:'user'},{...p,ids:p.candidates,target:p.assignee,
      new_category:p.createCategory?.title,parent_category_id:p.createCategory?.parentId,
      new_collection:p.create?.title,category_id:p.createCategory?null:(p.create?.categoryId||p.categoryTarget)});
  }
  async function start(uid,bid,rights,bestAvailable=false){
    const plan=await batch(uid,bid);
    if(plan.kind==='active')return {batch_id:bid,already:true};
    if(plan.kind!=='proposal'||Date.parse(plan.created_at)<now()-86400000)fail('EXPIRED',409);
    const pub=plan.audience==='public', opts=await options(uid);
    const recipient=opts.targets.find(t=>t.id===plan.assignee);
    if(!recipient)fail('RECIPIENT',403);
    if(pub && (!opts.admin || recipient.role!=='editor' || rights!==true))fail('RIGHTS',403);
    if(!pub && !(await deps.consent(uid)))fail('CLOUD_REQUIRED',403);
    if(pub)destinations.validate(plan,opts);
    const result={batch_id:bid,created:0,skipped:0};
    if(!plan.rows.length || plan.rows.length>2000 || (plan.reuse_public&&!destinations.permanent(plan)))fail('SELECTION');
    const sources=new Map();
    const admitted=plan.rows.filter(x=>x.metrics?.admission?.mode==='best_available_v1');
    if(admitted.length&&(!pub||bestAvailable!==true||admitted.length>10))fail('BEST_AVAILABLE_CONFIRM',409);
    if(pub){
      await fs.promises.mkdir(path.dirname(asrFile('')), {recursive:true});
      for(const item of plan.rows) {
        const source=await get("SELECT archive,zip_sha,video_id,metrics_json,EXISTS(SELECT 1 FROM media_targeted_ingress i WHERE i.asset_id=mentor_assets.asset_id AND i.status='admitted') targeted FROM mentor_assets WHERE user_id=? AND asset_id=?",[uid,item.asset_id]);
        if(!source || sha(source.archive)!==source.zip_sha||source.video_id!==item.video_id)fail('SOURCE',409);
        await fs.promises.writeFile(asrFile(source.zip_sha),source.archive,{flag:'wx'}).catch(async e=>{
          if(e.code!=='EEXIST'||sha(await fs.promises.readFile(asrFile(source.zip_sha)))!==source.zip_sha)throw e;
        });
        const admission=JSON.parse(source.metrics_json).admission||null;
        if(JSON.stringify(admission)!==JSON.stringify(item.metrics?.admission||null)||
          (admission && (admission.mode!=='best_available_v1'||admission.source_zip_sha256!==source.zip_sha)))fail('SOURCE',409);
        sources.set(item.asset_id,{sha:source.zip_sha,size:source.archive.length,targeted:source.targeted,admission});
      }
    }
    const linked=[];
    await queue.mentorExclusive(()=>tx(async()=>{
      const changed=await run("UPDATE mentor_batches SET kind='active',updated_at=? WHERE batch_id=? AND user_id=? AND kind='proposal'",[iso(),bid,uid]);
      if(!changed.changes)fail('EXPIRED',409);
      for(const x of plan.rows) {
        const tid=id('mt');
        let jobId=null, status='waiting';
        if(pub) {
          const prior=await get("SELECT * FROM media_jobs WHERE video_id=? AND status IN "+ACTIVE+" ORDER BY created_at DESC LIMIT 1",[x.video_id]);
          if(prior){
            if(prior.status==='published' && plan.reuse_public && destinations.permanent(plan)){
              linked.push({prior,tid,x});jobId=prior.job_id;status='linked';
            } else {result.skipped++;continue;}
          } else {
            const src=sources.get(x.asset_id);
            const config={batch_id:bid,task_id:tid,assignee:plan.assignee,collections:plan.collections,create:plan.create,
              createCategory:plan.createCategory,categoryTarget:plan.categoryTarget,
              collection_title:opts.collections.find(c=>c.id===plan.collections[0])?.title||plan.createCategory?.title||
                opts.categories.find(c=>c.id===plan.categoryTarget)?.title||null,review:plan.review,rights_at:iso(),ordinal:x.ordinal,position:x.position,course:plan.course,
              ...(src.admission?{source_admission:{...src.admission,owner_confirmed_at:iso(),owner_confirmed_by:uid}}:{})};
            jobId='mj_'+randomBytes(8).toString('hex');
            await run("INSERT INTO media_jobs(job_id,video_id,url,source,priority,status,attempts,created_by,created_at,updated_at,title,channel_title,duration_sec,asr_zip_sha256,asr_zip_bytes,mentor_json,asr_repair_count) VALUES(?,?,?,'owner',100,'asr_ready',0,?,?,?,?,?,?,?,?,?,?)",
              [jobId,x.video_id,videoUrl(x.video_id),uid,iso(),iso(),x.title,x.channel,x.seconds,src.sha,src.size,JSON.stringify(config),src.targeted?1:0]);
          }
        } else {
          const prior=await get("SELECT task_id FROM mentor_tasks WHERE user_id=? AND asset_id=? AND audience='private' AND status NOT IN ('declined','cancelled')",[uid,x.asset_id]);
          if(prior){result.skipped++;continue;}
        }
        await run('INSERT INTO mentor_tasks(task_id,user_id,batch_id,asset_id,ordinal,audience,assignee,job_id,status,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)',
          [tid,uid,bid,x.asset_id,x.ordinal,plan.audience,plan.assignee,jobId,status,iso()]);
        result.created++;
      }
      await event(uid,bid,null,pub?'rights_confirmed':'private_order');
      await event(uid,bid,null,'started');
    }));
    for(const {prior,tid} of linked) {
      try { await publication.publishMentorAddition(await ownerActor(),{ref:{kind:'public',slug:prior.published_slug,workId:prior.published_work_id},config:plan},{idempotencyKey:'link-'+tid}); }
      catch(e){await run("UPDATE mentor_tasks SET error='PLACEMENT_FAILED' WHERE task_id=?",[tid]);}
    }
    return result;
  }
  async function overview(uid) {
    const batches=await all("SELECT batch_id,created_at,json_extract(json,'$.title') title,json_extract(json,'$.audience') audience,json_extract(json,'$.recipient') recipient,json_extract(json,'$.course') course FROM mentor_batches WHERE user_id=? AND kind='active' ORDER BY created_at DESC LIMIT 100",[uid]);
    return {batches,tasks:await taskList(uid)};
  }
  async function detail(uid,bid) {
    const plan=await batch(uid,bid);
    return {...plan,tasks:await taskList(uid,bid),events:await all('SELECT task_id,event,at FROM mentor_events WHERE user_id=? AND batch_id=? ORDER BY id DESC LIMIT 100',[uid,bid])};
  }
  const api={...deps,get,all,run,tx,iso,now,access,event,batch,detail,catalog,preview,options,taskList,allowed,fail,id,href,owner};
  async function fromQueue(uid,cursor=0){
    if(!await owner(uid))fail('DENIED',403);
    const rows=await all(`SELECT rowid AS seq,video_id,title,url,job_id,channel_title,duration_sec,asr_zip_sha256
      FROM media_jobs j WHERE rowid>? AND asr_zip_sha256 IS NOT NULL AND mentor_json IS NULL AND status<>'owner_deleted'
      AND NOT EXISTS(SELECT 1 FROM mentor_assets a WHERE a.zip_sha=j.asr_zip_sha256 AND a.user_id=?)
      ORDER BY rowid LIMIT 10`,[Number(cursor)||0,uid]);
    let count=0;
    const failed=[];
    for(const j of rows){
      try{
        const bytes=await fs.promises.readFile(await queue.asrZipPath(j.job_id));
        await ingest({user_id:uid},{playlist_id:'server_queue',playlist:'LinguistPro',video_id:j.video_id,
          position:j.seq,url:videoUrl(j.video_id),channel:j.channel_title,title:j.title||j.video_id,duration_sec:j.duration_sec,
          sha256:j.asr_zip_sha256},bytes);
        count++;
      }catch(e){failed.push({job_id:j.job_id,code:e.code||'READ_FAILED'});}
    }
    return {count,failed,next:rows.length===10?rows.at(-1).seq:null};
  }
  async function download(uid,id) {
    const row=await get('SELECT archive,video_id FROM mentor_assets WHERE user_id=? AND asset_id=?',[uid,id]);
    if(!row)fail('NOT_FOUND',404);
    return row;
  }
  const targetedIngress=require('./asrTargetedIngress').createTargetedIngress({...api,enabled:deps.targetedEnabled??(process.env.MEDIA_TARGETED_ASR_REPAIR_ENABLED==='1'),modelReviewEnabled:deps.modelReviewEnabled??(process.env.MEDIA_EDITORIAL_MODEL_REVIEW_ENABLED==='1')});
  const targetedModelReview={get:(kind,key,uid,reviewer)=>kind==='repair'?queue.repair.getModelReview(key,uid,reviewer):kind==='ingress'?targetedIngress.getModelReview(key,uid,reviewer):fail('NOT_FOUND',404),submit:(kind,key,uid,reviewer,input)=>kind==='repair'?queue.repair.submitModelReview(key,uid,reviewer,input):kind==='ingress'?targetedIngress.submitModelReview(key,uid,reviewer,input):fail('NOT_FOUND',404),
    assignments:async(uid,reviewer)=>{
      if(!targetedIngress.enabled||!targetedIngress.modelReviewEnabled)fail('MODEL_REVIEW_DISABLED',409);
      if(!await owner(uid)||typeof reviewer!=='string'||!/^editor:[\w-]{1,96}$/.test(reviewer)||!await get("SELECT editor_id FROM news_editors WHERE editor_id=? AND created_by=? AND status='ACTIVE'",[reviewer.slice(7),uid]))fail('DENIED',403);
      const common=" WHERE owner_id=? AND reviewer_id=? AND review_mode='editorial_model_review' AND status='staged' AND model_review_status='pending' AND model_ledger_json IS NOT NULL ORDER BY updated_at LIMIT 100";
      const a=await all("SELECT 'repair' kind,request_id,job_id,video_id,expected_sha parent_sha256,candidate_sha candidate_sha256,evidence_sha evidence_sha256,model_ledger_sha ledger_sha256,model_ledger_json FROM media_asr_repairs"+common,[uid,reviewer]);
      const b=await all("SELECT 'ingress' kind,request_id,NULL job_id,video_id,parent_sha parent_sha256,candidate_sha candidate_sha256,evidence_sha evidence_sha256,model_ledger_sha ledger_sha256,model_ledger_json FROM media_targeted_ingress"+common,[uid,reviewer]);
      return [...a,...b].map(({model_ledger_json,...q})=>{const l=JSON.parse(model_ledger_json);return {...q,counts:l.counts,blockers:l.blockers.length};});
    }};
  return {targetedModelReview,link,device,revoke,ingest,options,canBestAvailable:owner,catalog,grant,handoff,receipts,batch,preview,personalize,start,overview,detail,taskOptions,handoffTask,access,download,fromQueue,targetedIngress,
    ...require('./mentorWork').createMentorWork(api)};
}
module.exports={createMentorLibrary};
