
'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), os=require('node:os'), path=require('node:path');
const crypto=require('node:crypto');
const AdmZip=require('adm-zip');
const {createWorkspace}=require('../editor/workspace');
const {createEditorTools}=require('../editor/tools');
const actor=id=>({id:'editor:'+id,editor_id:id,label:id});
const A=actor('ned_a'), B=actor('ned_b');
const stale=()=>Object.assign(new Error('stale'),{status:409,code:'MEDIA_MENTOR_EDITOR_STALE'});
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const row={he_plain:'שלום',he_niqqud:'שָׁלוֹם',translit:'shalom',translit_ru:'шалом',ru:'Привет',glosses:[{gloss:'привет'}]};
function setup(t, { build } = {}){
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'lp-mws-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const zip=path.join(root,'asr.zip'), info={job_id:'mj_safe',url:'https://youtu.be/sYd4zgR7f6w',mentor:{assignee:'editor:*'}};
  let active=A.editor_id, binding, checkpoint, observed, delay, takeCount=0;
  function newSource(alter=false){
    const z=new AdmZip();
    z.addFile('manifest.json',Buffer.from(JSON.stringify({completed:true,audio:{sha256:'f'.repeat(64),bytes:200,duration_seconds:4}})));
    z.addFile('raw/segments.json',Buffer.from(JSON.stringify({segments:[{start:0,end:1,text:alter?'בוקר':'שלום'},{start:1,end:2,text:'תודה'}]})));
    const bytes=z.toBuffer();fs.writeFileSync(zip,bytes);info.asr_zip_sha256=sha(bytes);
  }
  newSource();
  function check(ed,source){ if(ed!==active||source?.generation!==binding?.generation||source?.asrSha!==info.asr_zip_sha256)throw stale(); }
  const queue={
    get:async()=>({...info}),asrZipPath:async()=>zip,
    takeForDot:async(id,ed)=>{
      takeCount++; if(ed!==active)throw stale();
      binding||={asrSha:info.asr_zip_sha256,generation:'generation-'+takeCount};
      return {...info,editor_asr_binding:binding};
    },
    renewForDot:async (id,ed,src)=>check(ed,src),
    readMentorCheckpoint:async(id,ed,src)=>{check(ed,src);return checkpoint?.source_sha===src.asrSha?structuredClone(checkpoint):null;},
    saveMentorCheckpoint:async(id,ed,src,{rows,quality,expectedRevision})=>{
      if(delay)await delay();
      check(ed,src);
      const current=checkpoint?.source_sha===src.asrSha?checkpoint.revision:null;
      if(expectedRevision!==current)throw stale();
      checkpoint={source_sha:src.asrSha,rows,quality,revision:sha(JSON.stringify({rows,quality}))};
      return structuredClone(checkpoint);
    },
    dotFail:async(id,ed,{source})=>{check(ed,source);return {...info,status:'failed_publish'};}
  };
  const ws=createWorkspace({root:path.join(root,'work')});
  const tools=createEditorTools({ws,queue,buildMediaArchive:build || (async({rows})=>({bytes:Buffer.from(JSON.stringify(rows))})),
    dailyPublisher:{publish:async(id,ed,bytes,approval,source)=>{check(ed,source);observed=JSON.parse(bytes);return {pending_review:true,job:info};}}});
  return {ws, queue, binding:()=>binding, call:(ed,name,args)=>tools.call(ed,name,args), take:ed=>tools.call(ed,'media_take_job',{job_id:info.job_id}),
    handoff:(ed,alter=false)=>{active=ed.editor_id;binding=undefined;if(alter)newSource(true);},
    setDelay:fn=>delay=fn, count:()=>takeCount, checkpoint:()=>checkpoint, observed:()=>observed};
}
const submit=(h,ed,work_id,from,item)=>h.call(ed,'media_submit_rows',{work_id,from,to:from,rows:[item]});

test('same-source handoff restores durable rows and quality, not cache; old workspace cannot read, write, refuse or publish',async t=>{
  const h=setup(t), first=await h.take(A);
  assert.equal(first.ok,true);
  assert.equal((await submit(h,A,first.work_id,0,row)).left.rows_done,1);
  assert.equal((await h.call(A,'media_set_quality',{work_id:first.work_id,limitations:['source note']})).ok,true);
  const before=h.count();
  fs.writeFileSync(path.join(h.ws.dir(A.editor_id,first.work_id),'rows.json'),'{}');
  assert.equal((await h.take(A)).left.rows_done,1);
  h.handoff(B);
  const second=await h.take(B);
  assert.notEqual(second.work_id,first.work_id);
  assert.equal(second.left.rows_done,1);
  assert.deepEqual(h.checkpoint().quality,{limitations:['source note']});
  assert.equal((await h.call(B,'media_read_segments',{work_id:second.work_id})).segments[0].row.ru,'Привет');
  for(const [name,args] of [
    ['media_read_segments',{}],['media_submit_rows',{from:0,to:0,rows:[{drop:true}]}],
    ['media_set_quality',{limitations:['stale']}],['media_publish',{}],['media_fail_job',{job_id:'mj_safe',reason:'stale'}]
  ]) assert.equal((await h.call(A,name,{work_id:first.work_id,...args})).error,'MEDIA_MENTOR_EDITOR_STALE',name);
  assert.equal(h.count(),before+2,'old work never re-takes the job');
  assert.equal(await submit(h,B,second.work_id,1,{drop:true}).then(x=>x.left.rows_done),2);
  assert.equal((await h.call(B,'media_publish',{work_id:second.work_id})).pending_review,true);
  assert.deepEqual(h.observed()[1],{drop:true});
});

test('changed ASR starts with no rows, even when previous source has a durable checkpoint',async t=>{
  const h=setup(t), first=await h.take(A);
  await submit(h,A,first.work_id,0,row);
  h.handoff(B,true);
  const second=await h.take(B);
  assert.equal(second.left.rows_done,0);
  assert.equal((await submit(h,B,second.work_id,1,{drop:true})).left.rows_done,1);
  assert.deepEqual(Object.keys(h.checkpoint().rows),['1']);
});

test('overlapping row/quality saves serialize; handoff during write rejects save before touching cache',async t=>{
  const h=setup(t), first=await h.take(A);
  await Promise.all([
    submit(h,A,first.work_id,0,row),submit(h,A,first.work_id,1,{drop:true}),
    h.call(A,'media_set_quality',{work_id:first.work_id,limitations:['note']})
  ]);
  assert.deepEqual(Object.keys(h.checkpoint().rows),['0','1']);
  assert.deepEqual(h.checkpoint().quality,{limitations:['note']});
  let started,finish;
  const waiting=new Promise(r=>started=r);
  h.setDelay(()=>new Promise(r=>{finish=r;started();}));
  const pending=submit(h,A,first.work_id,0,{drop:true});
  await waiting;
  h.handoff(B);
  finish();
  assert.equal((await pending).error,'MEDIA_MENTOR_EDITOR_STALE');
  const payload=JSON.parse(fs.readFileSync(path.join(h.ws.dir(A.editor_id,first.work_id),'rows.json'),'utf8'));
  assert.equal(payload[0].ru,'Привет');
});


test('a checkpoint revision changed by another process during build cannot send stale archive bytes',async t=>{
  let building,resume;
  const waiting=new Promise(r=>building=r);
  const h=setup(t,{build:async({rows})=>{
    await new Promise(r=>{resume=r;building();});
    return {bytes:Buffer.from(JSON.stringify(rows))};
  }});
  const {work_id}=await h.take(A);
  await submit(h,A,work_id,0,row);
  const publish=h.call(A,'media_publish',{work_id});
  await waiting;
  const previous=h.checkpoint();
  await h.queue.saveMentorCheckpoint('mj_safe',A.editor_id,h.binding(),
    {rows:{...previous.rows,1:{drop:true}},quality:previous.quality,expectedRevision:previous.revision});
  resume();
  assert.equal((await publish).error,'MEDIA_MENTOR_CHECKPOINT_CONFLICT');
  assert.equal(h.observed(),undefined);
});
