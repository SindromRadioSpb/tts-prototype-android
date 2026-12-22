"use strict";
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const {spawn}=require('node:child_process');
const express=require('express'), sqlite3=require('sqlite3'), Zip=require('adm-zip');
const {dbRun,dbGet}=require('../db/newsRepo');
const {createPublicationRepo}=require('../db/publicationRepo');
const {createMediaQueue}=require('../mediaqueue/mediaQueueRepo');
const {createDailyPublisher}=require('../mediaqueue/dailyPublisher');
const {createLessonRevisionService}=require('../mediaqueue/lessonRevisions');
const {mountLessonRevisionRoutes}=require('../mediaqueue/lessonRevisionRoutes');
const {buildMediaArchive}=require('../editor/mediaArchive');
const {segmentsFromAsrZip}=require('../editor/mediaJob');
const {buildContinuity}=require('../publication/structuralContinuity');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../scripts/smoke-server-env');

const BASE='/api/media-queue/lesson-revisions', EDIT='/api/media-queue/editor/lesson-revisions/';
const owner={id:'fixture-owner',role:'owner'}, editor='fixture-ed', video='fixture0042', stamp='2026-12-20T10:00:00.000Z';
const audioSha='a'.repeat(64);
const original={he_plain:'שלום עולם',he_niqqud:'שָׁלוֹם עוֹלָם',translit:'shalom olam',translit_ru:'шалом олам',ru:'Привет, мир',
  glosses:[{gloss:'привет'},{gloss:'мир'}],mwe:[]};

async function setup(t){
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-lesson-revision-http-'));
  const env=smokeServerEnv(dir,0);
  if(process.env.NODE_PATH)env.NODE_PATH=process.env.NODE_PATH; // shared dependencies in a linked worktree
  // Full public routes run in a disposable server (no real application path or credentials).
  const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:path.join(__dirname,'..'),env,stdio:['ignore','ignore','inherit','ipc']});
  t.after(async()=>{if(child.exitCode===null){const end=new Promise(r=>child.once('exit',r)); child.kill();await end;}});
  const publicOrigin='http://127.0.0.1:'+await waitForSmokeServer(child,30000);
  await waitForSmokeHealth(publicOrigin,{timeoutMs:30000});
  const db=await new Promise((resolve,reject)=>{const d=new sqlite3.Database(env.DB_PATH,e=>e?reject(e):resolve(d));});
  t.after(async()=>{await new Promise(r=>db.close(r));fs.rmSync(dir,{recursive:true,force:true,maxRetries:4,retryDelay:100});});
  await dbRun(db,'PRAGMA busy_timeout=5000');
  await dbRun(db,'INSERT INTO users(id,role,display_name) VALUES(?,?,?)',[owner.id,owner.role,'Fixture owner']);
  const repo=createPublicationRepo({db,dataDir:dir}),queue=createMediaQueue({db,dataDir:dir,now:()=>Date.parse(stamp)});
  const publisher=createDailyPublisher({repo,queue,ownerActor:async()=>owner,now:()=>Date.parse(stamp)});
  const {job}=await queue.enqueue({url:'https://youtu.be/'+video,source:'owner',actorId:owner.id});
  await queue.lease('worker');
  const zip=new Zip();
  zip.addFile('manifest.json',Buffer.from(JSON.stringify({completed:true,audio:{sha256:audioSha,bytes:100,container_duration_seconds:2}})));
  const raw=[{start:0,end:2,text:'שלום עולם',words:[{start:0,end:0.8,word:'שלום'},{start:1,end:2,word:'עולם'}]}];
  zip.addFile('raw/segments.json',Buffer.from(JSON.stringify({segments:raw})));
  const asr=zip.toBuffer();await queue.acceptAsrZip(job.job_id,'worker',asr);
  const taken=await queue.takeForDot(job.job_id,editor), source_sha=taken.asr_zip_sha256;
  const parsed=segmentsFromAsrZip(asr);
  const prepared=await buildMediaArchive({job:{...taken,editor_asr_binding:{asrSha:source_sha}},segments:parsed.segments,audio:parsed.audio,
    rows:{0:original},title:'Fixture Hebrew greeting',exportedAt:stamp});
  const baseline=await publisher.publish(job.job_id,editor,prepared.bytes);
  // The real route/service/repository run together; only identity is injected.
  // Browser/OPFS transfer is separately verified by the worker-owned suite.
  const service=createLessonRevisionService({db,repo,queue,ownerActor:async()=>owner,editorTargets:async()=>[
    {role:'editor',id:'editor:'+editor},{role:'editor',id:'editor:fixture-other'}],
    buildContinuity});
  const app=express();
  mountLessonRevisionRoutes(app,{service:()=>service,enabled:()=>true,ownerActor:async()=>owner,
    requireUser:async(req,res)=>{const id=req.get('x-test-owner');if(!id){res.status(401).json({ok:false});return null;}return {user:{id,role:'owner'}};},
    requireCsrf:(req,res)=>{if(req.get('x-csrf-token')==='fixture')return true;res.status(403).json({ok:false});return false;},
    editorAuth:()=>({resolve:async req=>{const token=req.get('authorization');return /^Bearer fixture-(?:ed|other)$/.test(token||'')?{via:'bearer',editor_id:token.slice(7)}:null;}}),
    limit:(_req,_res,next)=>next()});
  const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
  t.after(()=>new Promise(r=>server.close(r)));
  const origin='http://127.0.0.1:'+server.address().port;
  const call=async(p,{body,headers={}}={})=>{
    const res=await fetch(origin+p,{method:body?'POST':'GET',headers:body?{'content-type':'application/json',...headers}:headers,body:body?JSON.stringify(body):undefined});
    return {status:res.status,body:await res.json()};
  };
  const own=(p,body,id=owner.id)=>call(BASE+p,{body,headers:{'x-test-owner':id,'x-csrf-token':'fixture',origin}});
  const edit=(method,body={},token=editor)=>call(EDIT+'lesson_revision_'+method,{body,headers:{authorization:'Bearer '+token}});
  return {repo,db,own,edit,queue,publisher,job,baseline,prepared,source_sha,raw,publicOrigin};
}
const ok=r=>{assert.equal(r.status,200,JSON.stringify(r));assert.equal(r.body.ok,true);return r.body;};
const denied=(r,status,code)=>{assert.equal(r.status,status,JSON.stringify(r));assert.equal(r.body.ok,false);if(code)assert.equal(r.body.error,code);};

test('published public lesson revision needs owner approval, obeys hashes, rejects legacy clients and never reopens a deleted source',{timeout:60000},async t=>{
  const {repo,db,own,edit,queue,publisher,job,baseline,prepared,source_sha,raw,publicOrigin}=await setup(t);
  const {slug,workId}=baseline.material;
  const open='/api/public-corpora/'+slug+'/works/'+workId, pack='/api/public-corpora/'+slug+'/package';
  const old=await repo.getPublicWork(slug,workId), base=old.item.snapshot_sha256;
  assert.equal((await fetch(publicOrigin+open)).status,200);
  const pending={job_id:job.job_id,target:'editor:'+editor,expected_base_hash:base,eligible_content:true};
  denied(await own('/start',pending,'wrong-owner'),403,'REVISION_OWNER_REQUIRED');
  denied(await own('/start',{...pending,expected_base_hash:'f'.repeat(64)}),409,'MATERIAL_CHANGED');
  const {revision:rev}=ok(await own('/start',pending));
  ok(await own('/start',pending));
  const id=rev.id;
  denied(await edit('read',{id},'fixture-other'),409,'REVISION_NOT_FOUND');
  const input=ok(await edit('read',{id}));assert.equal(input.original.rows[0].he_plain,original.he_plain);
  const source=ok(await edit('source',{id})).source;
  assert.equal(source.sha256,source_sha);
  assert.deepEqual(source.rows.map(({text,start_ms,end_ms})=>({text,start_ms,end_ms})),raw.map(x=>({text:x.text,start_ms:x.start*1000,end_ms:x.end*1000})));
  assert.equal((await edit('publish',{id})).status,404);
  const rows=[
    {...original,he_plain:'שלום',he_niqqud:'שָׁלוֹם',translit:'shalom',translit_ru:'шалом',ru:'Привет',glosses:[{gloss:'привет'}],source_from:0,source_to:0,source_word_from:0,source_word_to:0},
    {...original,he_plain:'עולם',he_niqqud:'עוֹלָם',translit:'olam',translit_ru:'олам',ru:'Мир',glosses:[{gloss:'мир'}],source_from:0,source_to:0,source_word_from:1,source_word_to:1}
  ];
  const inbound={id,expected_base_hash:base,expected_source_sha:source_sha,expected_draft_hash:rev.draft_hash,from:0,total:2,rows,complete:true,content_eligible:true};
  denied(await edit('stage',{...inbound,expected_source_sha:'e'.repeat(64)}),409,'REVISION_STAGE_INVALID');
  denied(await edit('stage',{...inbound,expected_draft_hash:'e'.repeat(64)}),409,'REVISION_STALE');
  denied(await edit('stage',{...inbound,rows:[{...rows[0],end_ms:700},rows[1]]}),409,'REVISION_ROW_LAYERS');
  const first=ok(await edit('stage',{...inbound,rows:rows.slice(0,1),complete:false}));
  const second={...inbound,from:1,rows:rows.slice(1),expected_draft_hash:first.revision.draft_hash};
  const preview=ok(await edit('stage',second)).revision;
  assert.equal(preview.state,'preview');assert.equal(preview.total_rows,2);
  assert.equal(ok(await edit('stage',second)).already_staged,true);
  assert.equal((await repo.getPublicWork(slug,workId)).item.snapshot_sha256,base);
  const apply={approved_content:true,expected_base_hash:base,expected_draft_hash:preview.draft_hash,expected_preview_hash:preview.preview_hash};
  denied(await own('/'+id+'/publish',apply,'wrong-owner'),403,'REVISION_OWNER_REQUIRED');
  denied(await own('/'+id+'/publish',{...apply,approved_content:false}),409,'REVISION_STALE');
  denied(await own('/'+id+'/publish',{...apply,expected_preview_hash:'e'.repeat(64)}),409,'REVISION_STALE');
  const published=ok(await own('/'+id+'/publish',apply));assert.equal(published.revision.state,'published');
  const repeated=ok(await own('/'+id+'/publish',apply));assert.equal(repeated.already_published,true);
  assert.equal(repeated.receipt.editionId,published.receipt.editionId);
  for(const p of [open,pack]){
    const legacy=await fetch(publicOrigin+p); assert.equal(legacy.status,409);
    const bad=await legacy.json();assert.equal(bad.error,'CLIENT_UPGRADE_REQUIRED');assert.equal(bad.item,undefined);
  }
  const current=await fetch(publicOrigin+open+'?structural_rows_v1=1');assert.equal(current.status,200);
  const live=await current.json();assert.equal(live.item.public_work_id,workId);
  assert.equal(live.continuity.structural_v1.from_snapshot_sha256,base);
  assert.equal(live.continuity.structural_v1.rows.filter(x=>x.from&&!x.to).length,1);
  assert.equal(live.continuity.structural_v1.rows.filter(x=>x.to&&!x.from).length,2);
  assert.deepEqual(live.item.snapshot.library.texts[0].rows.map(x=>[x.hebrew_plain,x.russian]),[['שלום','Привет'],['עולם','Мир']]);
  const archive=await fetch(publicOrigin+pack+'?structural_rows_v1=1');assert.equal(archive.status,200);assert.ok((await archive.arrayBuffer()).byteLength>0);
  const detail=ok(await own('/'+id)).revision;
  const rollback={approved_content:true,expected_current_hash:published.revision.published_hash,expected_rollback_preview_hash:detail.rollback_preview_hash};
  const rolled=ok(await own('/'+id+'/rollback',rollback));assert.equal(rolled.revision.state,'rolled_back');
  assert.equal(ok(await own('/'+id+'/rollback',rollback)).already_rolled_back,true);
  assert.equal((await repo.getPublicWork(slug,workId)).item.snapshot.library.texts[0].rows[0].russian,original.ru);
  const next={...pending,expected_base_hash:rolled.receipt.snapshotHash};
  const fresh=ok(await own('/start',next)).revision;
  assert.equal((await edit('read',{id:fresh.id})).status,200);
  const corpus=await dbGet(db,'SELECT * FROM published_corpora WHERE slug=?',[slug]);
  assert.equal((await repo.deleteMediathequeMaterials(owner,{items:[{slug,workId}]},{idempotencyKey:'delete-fixture'})).deleted.length,1);
  assert.equal((await queue.get(job.job_id)).status,'owner_deleted');
  denied(await own('/start',next),409,'REVISION_JOB_INELIGIBLE');
  denied(await edit('read',{id:fresh.id}),409,'REVISION_NOT_FOUND');
  assert.equal(ok(await edit('assignments')).items.some(x=>x.id===fresh.id),false);
  denied(await own('/'+id+'/publish',apply),409,'REVISION_SOURCE_STALE');
  denied(await own('/'+id+'/rollback',rollback),409,'REVISION_SOURCE_STALE');
  await assert.rejects(publisher.publish(job.job_id,editor,prepared.bytes),{code:'MEDIA_JOB_OWNER_DELETED'});
  await assert.rejects(repo.restore(owner,corpus.corpus_id,{editionId:corpus.current_edition_id},{idempotencyKey:'stale-restore-fixture'}),{code:'EDITION_PURGED'});
  assert.equal((await fetch(publicOrigin+open+'?structural_rows_v1=1')).status,404);
});