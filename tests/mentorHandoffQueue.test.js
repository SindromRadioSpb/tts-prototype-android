'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const os=require('node:os');
const {openDb}=require('./helpers/newsDb.cjs');
const {dbGet,dbRun}=require('../db/newsRepo');
const {createMediaQueue}=require('../mediaqueue/mediaQueueRepo');

const J='mj_0000000000000001', SHA='a'.repeat(64), NEXT_SHA='b'.repeat(64), ARCHIVE='c'.repeat(64);
const stale={code:'MEDIA_MENTOR_EDITOR_STALE'};
const denied={code:'MEDIA_JOB_NOT_TAKEN'};
const h4=4*3600*1000;
const config=assignee=>JSON.stringify({task_id:'task-a',assignee,rights_at:'2026-12-22T00:00:00.000Z'});
const rows=[{he_plain:'שלום',ru:'Привет'}], quality={rows:1};

async function fixture(t,{mentor=true,legacy=false,repaired=false}={}) {
  const db=await openDb(); t.after(()=>new Promise(r=>db.close(r)));
  let now=Date.parse('2026-12-22T00:00:00Z');
  const tick=ms=>{now+=ms};
  const iso=(delta=0)=>new Date(now+delta).toISOString();
  const queue=createMediaQueue({db,dataDir:os.tmpdir(),now:()=>now});
  await dbRun(db,`INSERT INTO media_jobs(job_id,video_id,url,source,priority,status,created_at,updated_at,
     asr_zip_sha256,mentor_json,dot_editor_id,dot_lease_until,asr_repair_count)
     VALUES(?,?,?,'owner',100,?,?,?,?,?,?,?,?)`,
  [J,'testVideo01','https://www.youtube.com/watch?v=testVideo01',legacy?'dot_taken':'asr_ready',iso(),iso(),
    SHA,mentor?config('editor:a'):null,legacy?'a':null,legacy?iso(h4):null,repaired?1:0]);
  if(mentor) {
    await dbRun(db,"INSERT INTO mentor_batches(batch_id,user_id,kind,json,created_at,updated_at) VALUES('batch-a','owner','active','{}',?,?)",[iso(),iso()]);
    await dbRun(db,`INSERT INTO mentor_assets(asset_id,user_id,video_id,audio_sha,zip_sha,bytes,profile,seconds,
       metrics_json,features_json,archive,created_at) VALUES('asset-a','owner','testVideo01',?,?,1,'local',3,'{}','{}',X'00',?)`,[SHA,SHA,iso()]);
    await dbRun(db,`INSERT INTO mentor_tasks(task_id,user_id,batch_id,asset_id,ordinal,audience,assignee,job_id,status,updated_at)
      VALUES('task-a','owner','batch-a','asset-a',1,'public','editor:a',?,'waiting',?)`,[J,iso()]);
  }
  const raw=()=>dbGet(db,'SELECT * FROM media_jobs WHERE job_id=?',[J]);
  const take=async(editor='a',source=null)=>(await queue.takeForDot(J,editor,source)).editor_asr_binding;
  // Simulate the adjacent owner's atomic handoff; its policy/API has separate tests.
  const transfer=async(editor,sha=SHA)=>{
    await dbRun(db,'BEGIN IMMEDIATE');
    await dbRun(db,`UPDATE media_jobs SET status='asr_ready',dot_editor_id=NULL,dot_lease_until=NULL,
      dot_lease_generation=NULL,mentor_json=?,asr_zip_sha256=? WHERE job_id=?`,[config('editor:'+editor),sha,J]);
    await dbRun(db,"UPDATE mentor_tasks SET assignee=? WHERE task_id='task-a'",['editor:'+editor]);
    await dbRun(db,'COMMIT');
  };
  return {db,queue,tick,iso,raw,take,transfer};
}

test('normal public mentor take is bound and repeat retains only its active generation',async t=>{
  const h=await fixture(t), binding=await h.take();
  assert.equal(binding.asrSha,SHA);
  assert.match(binding.generation,/^[a-f0-9]{48}$/);
  h.tick(1000);
  assert.deepEqual(await h.take(),binding);
  assert.deepEqual(await h.take('a',binding),binding);
  assert.ok(!(await h.queue.get(J)).editor_asr_binding,'public view must not leak binding');
  await assert.rejects(h.queue.beginPublish(J,'a',ARCHIVE),stale);
  await assert.rejects(h.queue.beginPublish(J,'a',ARCHIVE,{...binding,asrSha:NEXT_SHA}),stale);
  await assert.rejects(h.queue.requireDotSource(J,'b',binding),denied);
  assert.equal((await h.queue.renewForDot(J,'a',binding)).status,'dot_taken');
  assert.equal((await h.raw()).dot_lease_generation,binding.generation);
});

test('old work cannot renew/refuse/publish/checkpoint before or after assignment returns to the same editor',async t=>{
  const h=await fixture(t), old=await h.take();
  const saved=await h.queue.saveMentorCheckpoint(J,'a',old,{rows,quality,expectedRevision:null});
  await h.transfer('b');
  await assert.rejects(h.queue.renewForDot(J,'a',old),stale);
  await assert.rejects(h.queue.renewForDot(J,'a'),stale);
  await assert.rejects(h.take('a',old),stale);
  assert.equal((await h.raw()).status,'asr_ready');
  const b=await h.take('b');
  assert.notEqual(b.generation,old.generation);
  assert.deepEqual(await h.queue.readMentorCheckpoint(J,'b',b),saved);
  await h.transfer('a');
  const current=await h.take();
  assert.notEqual(current.generation,old.generation);
  await assert.rejects(h.take('a',old),stale);
  await assert.rejects(h.queue.renewForDot(J,'a',old),stale);
  await assert.rejects(h.queue.dotFail(J,'a',{source:old}),stale);
  await assert.rejects(h.queue.beginPublish(J,'a',ARCHIVE,old),stale);
  await assert.rejects(h.queue.saveMentorCheckpoint(J,'a',old,{rows:[],quality}),stale);
  assert.deepEqual(await h.queue.readMentorCheckpoint(J,'a',current),saved);
});

test('expired acquisition cannot publish or renew, a fresh take mints a new binding',async t=>{
  const h=await fixture(t), old=await h.take();
  h.tick(h4);
  assert.equal((await h.queue.nextForDot('a')).retry,true);
  await assert.rejects(h.queue.requireDotSource(J,'a',old),stale);
  await assert.rejects(h.queue.beginPublish(J,'a',ARCHIVE,old),stale);
  await assert.rejects(h.queue.renewForDot(J,'a',old),stale);
  await assert.rejects(h.queue.dotFail(J,'a',{source:old}),stale);
  await assert.rejects(h.queue.readMentorCheckpoint(J,'a',old),stale);
  const fresh=await h.take();
  assert.notEqual(fresh.generation,old.generation);
});

test('interrupted bound publication permits only same-byte, same-editor replay, even after lease',async t=>{
  const h=await fixture(t), binding=await h.take();
  await h.queue.beginPublish(J,'a',ARCHIVE,binding);
  await h.queue.publishFailed(J,'MEDIA_PUBLISH_RETRY',null,binding,true);
  assert.equal((await h.raw()).status,'publishing');
  h.tick(h4+1000);
  assert.equal(await h.queue.nextForDot('a'),null);
  await assert.rejects(h.take(),denied);
  await assert.rejects(h.queue.requireDotSource(J,'b',binding),denied);
  await assert.rejects(h.queue.beginPublish(J,'a',NEXT_SHA,binding),{code:'MEDIA_JOB_STATE'});
  await assert.rejects(h.queue.beginPublish(J,'a',ARCHIVE),stale);
  assert.equal((await h.queue.beginPublish(J,'a',ARCHIVE,binding)).repeat,true);
  assert.equal((await h.queue.markPublished(J,{slug:'media-test',workId:'work-test'},h.db,binding)).status,'published');
  assert.equal((await h.queue.beginPublish(J,'a',ARCHIVE,binding)).repeat,true);
});

test('checkpoint revision prevents parallel stale writes and excludes old source revisions',async t=>{
  const h=await fixture(t), b=await h.take();
  assert.equal(await h.queue.readMentorCheckpoint(J,'a',b),null);
  const initial=await h.queue.saveMentorCheckpoint(J,'a',b,{rows,quality,expectedRevision:null});
  assert.match(initial.revision,/^[a-f0-9]{64}$/);
  await assert.rejects(h.queue.saveMentorCheckpoint(J,'a',b,{rows,quality,expectedRevision:null}),{code:'MEDIA_MENTOR_CHECKPOINT_CONFLICT'});
  await assert.rejects(h.queue.saveMentorCheckpoint(J,'a',b,{rows:['x'.repeat(8*1024*1024)],quality}),{code:'MEDIA_MENTOR_CHECKPOINT_TOO_LARGE'});
  const changes=await Promise.allSettled([1,2].map(n=>h.queue.saveMentorCheckpoint(J,'a',b,{rows,quality:{n},expectedRevision:initial.revision})));
  assert.equal(changes.filter(x=>x.status==='fulfilled').length,1);
  const edited=await h.queue.readMentorCheckpoint(J,'a',b);
  assert.notEqual(edited.revision,initial.revision);
  await h.transfer('a',NEXT_SHA);
  const newer=await h.take();
  assert.equal(await h.queue.readMentorCheckpoint(J,'a',newer),null);
  const replaced=await h.queue.saveMentorCheckpoint(J,'a',newer,{rows,quality,expectedRevision:null});
  assert.equal(replaced.source_sha,NEXT_SHA);
});

test('legacy active mentors and ordinary queue clients remain compatible',async t=>{
  await t.test('legacy mentor may renew active null, then publishes without upgrade',async t=>{
    const h=await fixture(t,{legacy:true});
    assert.equal((await h.queue.renewForDot(J,'a')).status,'dot_taken');
    assert.equal((await h.raw()).dot_lease_generation,null);
    await h.queue.beginPublish(J,'a',ARCHIVE);
    assert.equal((await h.queue.markPublished(J,{slug:'media-test',workId:'legacy'},h.db)).status,'published');
  });
  await t.test('ordinary nonmentor can still acquire through renewal and ignores checkpoints',async t=>{
    const h=await fixture(t,{mentor:false});
    assert.equal((await h.queue.renewForDot(J,'a')).status,'dot_taken');
    assert.equal((await h.raw()).dot_lease_generation,null);
    assert.equal(await h.queue.readMentorCheckpoint(J,'a',null),null);
    assert.equal(await h.queue.saveMentorCheckpoint(J,'a',null,{rows,quality}),null);
    assert.equal((await h.queue.beginPublish(J,'a',ARCHIVE)).repeat,false);
  });
  await t.test('repaired same-editor take rotates and retains established error code',async t=>{
    const h=await fixture(t,{repaired:true});
    const first=await h.take(), second=await h.take();
    assert.notEqual(first.generation,second.generation);
    await assert.rejects(h.queue.renewForDot(J,'a',first),{code:'MEDIA_ASR_REPAIR_EDITOR_STALE'});
    assert.equal((await h.queue.renewForDot(J,'a',second)).status,'dot_taken');
  });
});


test('same-millisecond handoff, re-take, renew and checkpoint never reuse owner revisions',async t=>{
  const h=await fixture(t), original=await h.take();
  const rev=async()=>(await dbGet(h.db,`SELECT MAX(j.updated_at,t.updated_at) revision
    FROM media_jobs j JOIN mentor_tasks t ON t.job_id=j.job_id WHERE j.job_id=?`,[J])).revision;
  const first=await rev();
  await h.transfer('b');
  // Owner handoff advances both rows even while the lease wall clock is fixed.
  const handed=new Date(Date.parse(first)+1).toISOString();
  await dbRun(h.db,'UPDATE media_jobs SET updated_at=? WHERE job_id=?',[handed,J]);
  await dbRun(h.db,'UPDATE mentor_tasks SET updated_at=? WHERE job_id=?',[handed,J]);
  const b=await h.take('b');
  assert.notEqual(b.generation,original.generation);
  const taken=await rev();
  assert.ok(taken>handed);
  await h.queue.renewForDot(J,'b',b);
  const renewed=await rev();
  assert.ok(renewed>taken);
  await h.queue.saveMentorCheckpoint(J,'b',b,{rows,quality,expectedRevision:null});
  const saved=await rev();
  assert.ok(saved>renewed);
  await h.queue.beginPublish(J,'b',ARCHIVE,b);
  assert.ok((await rev())>saved);
  assert.equal((await h.raw()).dot_lease_until,h.iso(h4),'logical revisions do not move the lease clock');
});
