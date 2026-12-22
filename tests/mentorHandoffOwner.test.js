'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const sqlite3=require('sqlite3'), express=require('express');
const {createMentorLibrary}=require('../mediaqueue/mentorLibrary');
const {createMediaQueue}=require('../mediaqueue/mediaQueueRepo');
const {mountMentorRoutes}=require('../mediaqueue/mentorRoutes');
const {dbGet,dbRun}=require('../db/newsRepo');
const stamp='2026-12-22T06:00:00.000Z', lease='2026-12-22T10:00:00.000Z', sha='b'.repeat(64);
const publicRows=JSON.stringify({source_sha:sha,rows:{0:{he_plain:'one'},2:{he_plain:'two'}},quality:{reviewed:2}});
const privateRows=JSON.stringify({0:{he_plain:'one'}});
async function setup(t){
  const db=new sqlite3.Database(':memory:'), root=path.join(__dirname,'..','migrations');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-handoff-owner-'));
  t.after(async()=>{await new Promise(r=>db.close(r));fs.rmSync(dir,{recursive:true,force:true});});
  const ex=x=>new Promise((res,rej)=>db.exec(x,e=>e?rej(e):res()));
  const run=(s,p=[])=>dbRun(db,s,p),get=(s,p=[])=>dbGet(db,s,p);
  const migrations=[20,56,57,58,63,67,68,69,78,95,99,100,101,102,103,105,112,114,122,123,124,125,130,132,133,134,135,136,137];
  const files=fs.readdirSync(root);
  await ex('PRAGMA foreign_keys=ON');
  for(const m of migrations)await ex(fs.readFileSync(path.join(root,files.find(f=>f.startsWith(String(m).padStart(3,'0')+'_'))),'utf8'));
  const privateSchema=files.find(f=>/mentor_private_delivery\.sql$/.test(f));
  assert.ok(privateSchema,'private handoff schema migration installed');
  await ex(fs.readFileSync(path.join(root,privateSchema),'utf8'));
  await ex(`INSERT INTO users(id,role,display_name) VALUES('owner','owner','Owner'),('other','learner','Other');
    INSERT INTO news_editors(editor_id,label,key_sha256,status,created_by,created_at) VALUES
         ('ed1','One',lower(hex(zeroblob(32))),'ACTIVE','owner','2026'),
         ('ed2','Two','${'1'.repeat(64)}','ACTIVE','owner','2026');
    INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,scope,created_at) VALUES
         ('ac1','owner','a1','One','orders','2026'),('ac2','owner','a2','Two','orders','2026'),('ac3','other','a3','Other','orders','2026');
    INSERT INTO mentor_assets(asset_id,user_id,video_id,audio_sha,zip_sha,bytes,profile,seconds,metrics_json,features_json,archive,created_at)
      VALUES ('as','owner','sYd4zgR7f6w','${'c'.repeat(64)}','${sha}',1,'p',20,'{}','{}',X'77','${stamp}');
    INSERT INTO mentor_batches(batch_id,user_id,kind,json,created_at,updated_at)
      VALUES ('mb-public','owner','active','{}','${stamp}','${stamp}'),('mb-private','owner','active','{}','${stamp}','${stamp}'),
             ('mb-nonowner','other','active','{}','${stamp}','${stamp}');`);
  await run(`INSERT INTO media_jobs(job_id,video_id,url,source,priority,status,attempts,created_by,created_at,updated_at,title,duration_sec,
     asr_zip_sha256,asr_zip_bytes,mentor_json,dot_editor_id,dot_lease_until,dot_lease_generation)
     VALUES('mj_0123456789abcdef','sYd4zgR7f6w','https://www.youtube.com/watch?v=sYd4zgR7f6w','owner',100,'dot_taken',0,'owner',?,?,'Demo',20,?,1,?,'ed1',?,'old-gen')`,
     [stamp,stamp,sha,JSON.stringify({assignee:'editor:ed1',task_id:'mt-pub',batch_id:'mb-public',rights_at:stamp,course:true}),lease]);
  await run(`INSERT INTO mentor_tasks(task_id,user_id,batch_id,asset_id,ordinal,audience,assignee,job_id,status,rows_json,updated_at)
     VALUES('mt-pub','owner','mb-public','as',0,'public','editor:ed1','mj_0123456789abcdef','waiting',?,?)`,[publicRows,stamp]);
  await run(`INSERT INTO mentor_tasks(task_id,user_id,batch_id,asset_id,ordinal,audience,assignee,status,editor,lease_until,private_lease_generation,rows_json,updated_at)
     VALUES('mt-private','owner','mb-private','as',0,'private','assistant:ac1','working','assistant:ac1',?,'private-old',?,?)`,[lease,privateRows,stamp]);
  const ownerActor=async()=>({id:'owner',role:'owner'}), now=()=>Date.parse(stamp), queue=createMediaQueue({db,dataDir:dir,now});
  const lib=createMentorLibrary({db,dataDir:dir,queue,ownerActor,consent:async()=>true,now});
  return {db,run,get,lib,queue};
}
const handoff=(h,id,target,expected=stamp)=>h.lib.handoffTask('owner',{task_id:id,target,expected_updated_at:expected});
test('public handoff retains exact checkpoint/ASR and identity; old lease and stale update cannot be reused',async t=>{
  const h=await setup(t), {lib,get,queue}=h;
  const old=(await lib.overview('owner')).tasks.find(x=>x.task_id==='mt-pub');
  assert.equal(old.active_editor,'editor:ed1');assert.equal(old.lease_until,lease);assert.equal(old.checkpoint_rows,2);
  assert.equal(old.can_handoff,true);assert.equal(old.updated_at,stamp);
  const {task}=await handoff(h,'mt-pub','editor:ed2');
  assert.equal(task.task_id,'mt-pub');assert.equal(task.job_id,'mj_0123456789abcdef');assert.equal(task.batch_id,'mb-public');
  assert.equal(task.assignee,'editor:ed2');assert.equal(task.status,'asr_ready');assert.equal(task.active_editor,null);assert.equal(task.lease_until,null);
  assert.equal(task.checkpoint_rows,2);assert.ok(task.updated_at>old.updated_at);
  const j=await get("SELECT * FROM media_jobs WHERE job_id='mj_0123456789abcdef'");
  assert.equal(j.dot_lease_generation,null);assert.equal(j.asr_zip_sha256,sha);
  assert.deepEqual(JSON.parse(j.mentor_json),{assignee:'editor:ed2',task_id:'mt-pub',batch_id:'mb-public',rights_at:stamp,course:true});
  assert.equal((await get("SELECT rows_json FROM mentor_tasks WHERE task_id='mt-pub'")).rows_json,publicRows);
  assert.equal((await get('SELECT count(*) n FROM media_jobs')).n,1);
  assert.equal((await get('SELECT count(*) n FROM mentor_tasks')).n,2);
  assert.equal(await queue.nextForDot('ed1'),null);
  assert.equal((await queue.nextForDot('ed2')).job_id,'mj_0123456789abcdef');
  await assert.rejects(queue.takeForDot('mj_0123456789abcdef','ed1'),{code:'MEDIA_JOB_NOT_TAKEN'});
  await assert.rejects(handoff(h,'mt-pub','editor:ed1'),{code:'MENTOR_HANDOFF_STALE'});
  const same=await handoff(h,'mt-pub','editor:ed2',task.updated_at);
  assert.equal(same.task.assignee,'editor:ed2');
  const open=await handoff(h,'mt-pub',null,same.task.updated_at);
  assert.equal(open.task.assignee,'editor:*');assert.equal(open.task.checkpoint_rows,2);
});
test('public safeguards block wrong owner, invalid audience target, publication and targeted repair',async t=>{
  const h=await setup(t), {lib,run}=h;
  await assert.rejects(lib.handoffTask('other',{task_id:'mt-pub',target:null,expected_updated_at:stamp}),{code:'MENTOR_NOT_FOUND'});
  await assert.rejects(handoff(h,'mt-pub','assistant:ac2'),{code:'MENTOR_DENIED'});
  await assert.rejects(handoff(h,'mt-pub','editor:missing'),{code:'MENTOR_DENIED'});
  for(const status of ['publishing','published','needs_review']){
    await run("UPDATE media_jobs SET status=? WHERE job_id='mj_0123456789abcdef'",[status]);
    assert.equal((await lib.overview('owner')).tasks.find(x=>x.task_id==='mt-pub').can_handoff,false);
    await assert.rejects(handoff(h,'mt-pub',null),{code:'MENTOR_HANDOFF_BLOCKED'});
  }
  const next='2026-12-22T06:00:02.000Z';
  await run("UPDATE media_jobs SET status='asr_ready',updated_at=? WHERE job_id='mj_0123456789abcdef'",[next]);
  await assert.rejects(handoff(h,'mt-pub',null),{code:'MENTOR_HANDOFF_STALE'});
  await run(`INSERT INTO media_asr_repairs(request_id,job_id,owner_id,task_id,expected_status,expected_sha,expected_count,video_id,audio_sha,
     reason,owner_token,status,created_at,updated_at,mode) VALUES('rep','mj_0123456789abcdef','owner','mt-pub','asr_ready',?,0,'sYd4zgR7f6w',?,
     'test','tok','requested',?,?,'targeted_v1')`,[sha,sha,stamp,stamp]);
  await assert.rejects(handoff(h,'mt-pub',null,next),{code:'MENTOR_HANDOFF_BLOCKED'});
});
test('private handoff fences incumbent and keeps rows; delivery or partial lessons cannot transfer',async t=>{
  const h=await setup(t), {lib,run,get}=h;
  await assert.rejects(handoff(h,'mt-private','editor:missing'),{code:'MENTOR_DENIED'});
  await assert.rejects(handoff(h,'mt-private','assistant:ac3'),{code:'MENTOR_DENIED'});
  await run("UPDATE mentor_tasks SET status='delivering' WHERE task_id='mt-private'");
  await assert.rejects(handoff(h,'mt-private','assistant:ac2'),{code:'MENTOR_HANDOFF_BLOCKED'});
  await run("UPDATE mentor_tasks SET status='working',quality_json=? WHERE task_id='mt-private'",[JSON.stringify({lessons:['already-online']})]);
  await assert.rejects(handoff(h,'mt-private',null),{code:'MENTOR_HANDOFF_BLOCKED'});
  await run("UPDATE mentor_tasks SET quality_json=NULL WHERE task_id='mt-private'");
  const {task}=await handoff(h,'mt-private','assistant:ac2');
  assert.equal(task.task_id,'mt-private');assert.equal(task.status,'waiting');assert.equal(task.assignee,'assistant:ac2');
  assert.equal(task.active_editor,null);assert.equal(task.lease_until,null);assert.equal(task.checkpoint_rows,1);
  const check=await get("SELECT * FROM mentor_tasks WHERE task_id='mt-private'");
  assert.equal(check.private_lease_generation,null);assert.equal(check.rows_json,privateRows);assert.equal(check.job_id,null);
  assert.equal(await lib.overview('other').then(x=>x.tasks.length),0);
  const open=await handoff(h,'mt-private',null,task.updated_at);
  assert.equal(open.task.assignee,'assistant:*');
  const editor=await handoff(h,'mt-private','editor:ed2',open.task.updated_at);
  assert.equal(editor.task.assignee,'editor:ed2');
  const editorOpen=await handoff(h,'mt-private',null,editor.task.updated_at);
  assert.equal(editorOpen.task.assignee,'editor:*');
  assert.equal(editorOpen.task.checkpoint_rows,1);
});
test('browser task handoff route requires session, same-origin and CSRF, and lists targets',async t=>{
  const {lib}=await setup(t), app=express();
  const limit=(q,s,n)=>n();
  mountMentorRoutes(app,{service:()=>lib, limit,uploadLimit:limit,
    requireUser:async(req,res)=>req.get('x-test-user')==='owner'?{user:{id:'owner'}}:(res.status(401).end(),null),
    requireCsrf:(req,res)=>req.get('x-csrf-token')==='valid'?true:(res.status(403).end(),false)});
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port, endpoint='/api/mentor-archive/tasks';
  const hdr={'content-type':'application/json','x-test-user':'owner','x-csrf-token':'valid',origin:base};
  const post=(headers)=>fetch(base+endpoint+'/handoff',{method:'POST',headers,body:JSON.stringify({task_id:'mt-pub',expected_updated_at:stamp,target:'editor:ed2'})});
  assert.equal((await post({...hdr,'x-test-user':'other'})).status,401);
  assert.equal((await post({...hdr,origin:'https://different.example'})).status,403);
  assert.equal((await post({...hdr,'x-csrf-token':'invalid'})).status,403);
  assert.equal((await post({...hdr,authorization:'Bearer dummy'})).status,403);
  const list=await fetch(base+endpoint,{headers:hdr}).then(r=>r.json());
  assert.ok(list.targets.some(x=>x.id==='editor:ed2'&&x.role==='editor'));
  assert.ok(list.tasks.some(x=>x.task_id==='mt-pub'&&x.can_handoff&&x.updated_at===stamp));
  const r=await post(hdr);assert.equal(r.status,200);assert.equal((await r.json()).task.assignee,'editor:ed2');
});
