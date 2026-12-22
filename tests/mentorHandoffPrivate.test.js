'use strict';
const test=require('node:test'), assert=require('node:assert/strict'),fs=require('node:fs');
const {randomUUID}=require('node:crypto'), sqlite3=require('sqlite3'), Zip=require('adm-zip');
const {createMentorWork}=require('../mediaqueue/mentorWork'),{sha}=require('../mediaqueue/mentorCourse');
const {dbRun,dbGet}=require('../db/newsRepo');
const {tools}=require('../mediaqueue/mentorTools');
const A={user_id:'owner',role:'assistant',target:'assistant:a'};
const B={user_id:'owner',role:'assistant',target:'assistant:b'};
const E={user_id:'owner',role:'editor',target:'editor:ed'};
const lesson={he_plain:'שלום עולם',he_niqqud:'שָׁלוֹם עוֹלָם',translit:'shalom olam',translit_ru:'шалом олам',ru:'Привет, мир',glosses:[{gloss:'привет'},{gloss:'мир'}]};
const vd='sYd4zgR7f6w',fourHours=14400000;
function fixtureZip(){
  const zip=new Zip(),files={},segments=[{text:lesson.he_plain,start:0,end:3,words:[{word:'שלום',start:0,end:1},{word:'עולם',start:1,end:3}]}];
  for(const [n,v] of Object.entries({'raw/segments.json':{schema_version:1,segments},'raw/windows.jsonl':{},'review.json':{},'qc.json':{}})){
    const bytes=Buffer.from(JSON.stringify(v));zip.addFile(n,bytes);files[n]={bytes:bytes.length,sha256:sha(bytes)};
  }
  const hash=sha(vd);
  zip.addFile('manifest.json',Buffer.from(JSON.stringify({files,completed:true,segments:1,processing_profile:'windowed-review',status:'completed',archive_name:vd+'_ASR.zip',effective_transcribe_options:{language:'he'},audio:{sha256:hash,container_duration_seconds:4,bytes:2000},pcm:{sample_rate:16000,duration_seconds:4,belongs_to_audio_sha256:hash}})));
  return zip.toBuffer();
}
async function setup(t){
 const db=new sqlite3.Database(':memory:');t.after(()=>new Promise((resolve,reject)=>db.close(e=>e?reject(e):resolve())));
 const exec=s=>new Promise((resolve,reject)=>db.exec(s,e=>e?reject(e):resolve()));
 const run=(s,p=[])=>dbRun(db,s,p),get=(s,p=[])=>dbGet(db,s,p);
 await exec(`
  CREATE TABLE mentor_assets(user_id TEXT, asset_id TEXT,video_id TEXT,archive BLOB,zip_sha TEXT);
  CREATE TABLE mentor_tasks(user_id TEXT, task_id TEXT PRIMARY KEY,batch_id TEXT,asset_id TEXT,ordinal INTEGER,audience TEXT,assignee TEXT,job_id TEXT,status TEXT,editor TEXT,lease_until TEXT,artifact TEXT,rows_json TEXT,review_zip BLOB,review_sha TEXT,quality_json TEXT,error TEXT,updated_at TEXT,asr_review_token TEXT,asr_approved_generation TEXT);
  CREATE TABLE media_jobs(job_id TEXT,asr_zip_sha256 TEXT,asr_repair_count INTEGER,dot_lease_generation TEXT,status TEXT,dot_editor_id TEXT,dot_lease_until TEXT,archive_sha256 TEXT);
`);
 await exec(fs.readFileSync(require.resolve('../migrations/138_mentor_private_delivery.sql'),'utf8'));
 const archive=fixtureZip(), hash=sha(archive);
 let ms=Date.parse('2026-12-22T06:00:00Z'), creates=0,saves=0,finishes=0,ready=false;
 const iso=(v=ms)=>new Date(v).toISOString();
 await run("INSERT INTO mentor_assets VALUES('owner','asset',?,?,?)",[vd,archive,hash]);
 await run("INSERT INTO mentor_tasks(user_id,task_id,batch_id,asset_id,ordinal,audience,assignee,status) VALUES('owner','priv','batch','asset',1,'private','assistant:*','waiting')");
 await run("INSERT INTO mentor_tasks(user_id,task_id,batch_id,asset_id,ordinal,audience,assignee,job_id,status) VALUES('owner','pub','batch','asset',2,'public','editor:*','job','waiting')");
 await run("INSERT INTO media_jobs(job_id,asr_zip_sha256,asr_repair_count,status) VALUES('job',?,0,'asr_ready')",[hash]);
 const work={
   createMaterial:async()=>{creates++;return {order:{order_id:'order1'}};},
   orderStatus:async()=>ready?{ok:true,status:'READY',text_key:'assistant:order1',video_timing_coverage:{rows_with_word_timing:1}}:{ok:true,status:'TAKEN',lease_until:iso(ms+fourHours)},
   submitPart:async()=>{saves++;return {ok:true};},
   finishOrder:async()=>{finishes++;ready=true;throw Error('synthetic response loss after delivery');}
 };
 const deps={get,run,tx:async fn=>{await exec('BEGIN IMMEDIATE');try{const x=await fn();await exec('COMMIT');return x;}catch(e){await exec('ROLLBACK');throw e;}},
   iso,now:()=>ms,allowed:(scope,a)=>scope===a.target||scope===a.role+':*',event:async()=>{},fail:(code,status=400,detail)=>{throw Object.assign(new Error(code),{code,status,detail});},
   owner:async(uid)=>uid==='owner',access:async()=>{},consent:async()=>true,id:()=>randomUUID(),work,
   batch:async()=>({title:'Fixture',rows:[{asset_id:'asset',title:'Synthetic',url:'https://www.youtube.com/watch?v='+vd,metrics:{segments:1}}]})};
 return {make:()=>createMentorWork(deps),get,run,archive,hash,elapsed:(offset)=>{ms+=offset;},iso,calls:()=>[creates,saves,finishes]};
}
const claim=async(s,a=A)=>(await s.agent(a,'mentor_take_private',{task_id:'priv'})).task;
test('private rotation preserves row checkpoints and fences all stale tools and source tickets',async t=>{
 const f=await setup(t),s=f.make(),c=await claim(s),g=c.lease_generation;
 const req={task_id:'priv',lease_generation:g};
 assert.equal((await claim(s)).lease_generation,g);
 await s.agent(A,'mentor_private_rows',{...req,from:0,rows:[lesson]});
 f.elapsed(fourHours-1000);
 const ticket=(await s.agent(A,'mentor_source',req)).url.split('/').at(-1);
 f.elapsed(1001);
 const r=await claim(s);
 assert.notEqual(r.lease_generation,g);assert.equal(r.completed,1);
 for(const method of ['mentor_private_segments','mentor_private_rows','mentor_deliver_private','mentor_decline_private','mentor_source']){
   await assert.rejects(s.agent(A,method,req),{code:'STALE'});
   await assert.rejects(s.agent(A,method,{task_id:'priv'}),{code:'STALE'});
 }
 await assert.rejects(s.redeem(A,ticket),{code:'STALE'});
 const current={...req,lease_generation:r.lease_generation};
 assert.equal((await s.agent(A,'mentor_private_segments',current)).segments[0].row.ru,lesson.ru);
 assert.equal((await claim(s,B)),null);
});
test('resume an interrupted private delivery by exact persisted assistant order across service restart',async t=>{
 const f=await setup(t),s=f.make(),g=(await claim(s)).lease_generation,req={task_id:'priv',lease_generation:g};
 await assert.rejects(s.agent(A,'mentor_deliver_private',req),{code:'INCOMPLETE'});
 assert.equal((await f.get("SELECT status FROM mentor_tasks WHERE task_id='priv'")).status,'working');
 await s.agent(A,'mentor_private_rows',{...req,from:0,rows:[lesson]});
 await assert.rejects(s.agent(A,'mentor_deliver_private',req),/synthetic response loss after delivery/);
 const t1=await f.get("SELECT * FROM mentor_tasks WHERE task_id='priv'");
 assert.equal(t1.status,'delivering');assert.equal(JSON.parse(t1.quality_json).current_order_id,'order1');
 assert.notEqual(t1.rows_json,null);assert.deepEqual(f.calls(),[1,1,1]);
 f.elapsed(fourHours+1);
 const s2=f.make();
 assert.equal(await claim(s2,B),null);
 assert.equal((await claim(s2)).lease_generation,g);
 await assert.rejects(s2.agent(A,'mentor_private_rows',{...req,from:0,rows:[lesson]}),{code:'LEASE'});
 await assert.rejects(s2.agent(A,'mentor_decline_private',req),{code:'LEASE'});
 const result=await s2.agent(A,'mentor_deliver_private',req);
 assert.deepEqual(f.calls(),[1,1,1]);assert.equal(result.quality.rows,1);assert.equal(result.quality.word_timing,1);
 assert.equal(result.url,'/library.html?open=assistant%3Aorder1');
 assert.deepEqual((await s2.agent(A,'mentor_deliver_private',req)).lessons,[result.url]);
 assert.equal((await f.get("SELECT rows_json FROM mentor_tasks WHERE task_id='priv'")).rows_json,null);
});
test('unbound legacy private task accepts old calls only until next take',async t=>{
 const f=await setup(t),s=f.make();
 await f.run("UPDATE mentor_tasks SET status='working',editor=?,lease_until=? WHERE task_id='priv'",[A.target,f.iso(Date.parse('2026-12-22T10:00:00Z'))]);
 assert.equal((await s.agent(A,'mentor_private_segments',{task_id:'priv'})).total,1);
 const c=await claim(s); assert.ok(c.lease_generation);
 await assert.rejects(s.agent(A,'mentor_private_segments',{task_id:'priv'}),{code:'STALE'});
});
test('public source tickets and pending publication are fenced for unrepaired mentor jobs',async t=>{
 const f=await setup(t),s=f.make(),req={task_id:'pub'};
 await assert.rejects(s.agent(E,'mentor_source',req),{code:'LEASE'});
 await f.run("UPDATE media_jobs SET status='dot_taken',dot_editor_id='ed',dot_lease_generation='g1',dot_lease_until=? WHERE job_id='job'",[f.iso(Date.parse('2026-12-22T10:00:00Z'))]);
 await assert.rejects(s.agent(E,'mentor_source',req),{code:'STALE'});
 const ticket=await s.agent(E,'mentor_source',{...req,lease_generation:'g1'});
 assert.deepEqual(ticket.editor_asr_binding,{asrSha:f.hash,generation:'g1'});
 await f.run("UPDATE media_jobs SET dot_lease_generation='g2' WHERE job_id='job'");
 await assert.rejects(s.redeem(E,ticket.url.split('/').at(-1)),{code:'STALE'});
 const current=await s.agent(E,'mentor_source',{...req,lease_generation:'g2'});
 assert.deepEqual((await s.redeem(E,current.url.split('/').at(-1))).archive,f.archive);
 const job={job_id:'job',mentor:{task_id:'pub',rights_at:'approved'},status:'needs_review'},bytes=Buffer.from('synthetic');
 await f.run("UPDATE mentor_tasks SET review_sha=? WHERE task_id='pub'",[sha(bytes)]);
 await f.run("UPDATE media_jobs SET status='needs_review' WHERE job_id='job'");
 await assert.rejects(s.checkPublication(job,'ed',bytes,null,ticket.editor_asr_binding),{code:'STALE'});
 await assert.rejects(s.checkPublication(job,'ed',bytes,null),{code:'STALE'});
 assert.equal((await s.checkPublication(job,'ed',bytes,null,current.editor_asr_binding)).pending_review,true);
});
test('private tools expose generation without globally requiring it for legacy callers',()=>{
 const defs=tools(true);
 for(const n of ['mentor_source','mentor_private_segments','mentor_private_rows','mentor_deliver_private','mentor_decline_private']){
   const {inputSchema:s}=defs.find(x=>x.name===n);
   assert.equal(s.properties.lease_generation.type,'string');assert.ok(!s.required.includes('lease_generation'));
 }
});



test('private claim, checkpoint and completion advance the owner revision within one clock tick',async t=>{
 const f=await setup(t),s=f.make(),read=()=>f.get("SELECT updated_at,lease_until FROM mentor_tasks WHERE task_id='priv'");
 const wall=Date.parse(f.iso()),ownerRevision=f.iso(wall+1);
 await f.run("UPDATE mentor_tasks SET updated_at=? WHERE task_id='priv'",[ownerRevision]);
 const g=(await claim(s)).lease_generation,afterClaim=await read(),req={task_id:'priv',lease_generation:g};
 assert.ok(afterClaim.updated_at>ownerRevision);
 assert.equal(afterClaim.lease_until,f.iso(wall+fourHours));
 assert.equal((await f.run("UPDATE mentor_tasks SET status='waiting' WHERE task_id='priv' AND updated_at=?",[ownerRevision])).changes,0);
 await s.agent(A,'mentor_private_rows',{...req,from:0,rows:[lesson]});
 const afterRows=await read();assert.ok(afterRows.updated_at>afterClaim.updated_at);
 assert.equal(afterRows.lease_until,afterClaim.lease_until);
 await assert.rejects(s.agent(A,'mentor_deliver_private',req),/synthetic response loss/);
 const afterInterrupted=await read();assert.ok(afterInterrupted.updated_at>afterRows.updated_at);
 await f.make().agent(A,'mentor_deliver_private',req);
 const afterDelivery=await read();assert.ok(afterDelivery.updated_at>afterInterrupted.updated_at);
 await f.run("UPDATE mentor_tasks SET status='waiting',editor=NULL,private_lease_generation=NULL,quality_json=NULL,artifact=NULL WHERE task_id='priv'");
 const g2=(await claim(s)).lease_generation,afterSecondClaim=await read();
 await s.agent(A,'mentor_decline_private',{task_id:'priv',lease_generation:g2,reason:'test'});
 assert.ok((await read()).updated_at>afterSecondClaim.updated_at);
});
