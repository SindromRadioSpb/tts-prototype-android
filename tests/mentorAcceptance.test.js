'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,spec,outcome}=require('./helpers/learningPlanFixture.cjs');
const M=require('../assistant/planModel');
const {createStudyProfile}=require('../assistant/studyProfile');
const {createRecommendations,analyze}=require('../assistant/planRecommendations');
const {createPublicDirectory}=require('../assistant/publicDirectory');
const {createLearningPlans}=require('../assistant/learningPlans');
const base='https://example.org';
const noProfile={getCoverageProjection:async()=>({manual:{},scheduled:[]})};
const day=86400000;

test('access grant, expiry, cloud version, revocation and a new grant all invalidate an older form',async t=>{
  const h=await setup(t);
  const current=async()=> (await h.profile.settings('ua')).connections.find(x=>x.id==='a').expected;
  const change=async (expected,plan,words=false)=>h.profile.update('ua',{connection:'a',expected,plan,words,progress:false,catalog:false});
  const first=await current();
  assert.equal((await change(undefined,true)).error,'STALE_ACCESS');
  assert.equal((await change(first,true)).ok,true);
  const allowed=await current();
  assert.equal((await change(allowed,false)).ok,true);
  await assert.rejects(h.plans.readForAssistant('ua','a'),{code:'PLAN_ACCESS_REQUIRED'});
  for(const version of [first,allowed])assert.equal((await change(version,true,true)).error,'STALE_ACCESS');
  await assert.rejects(h.plans.readForAssistant('ua','a'),{code:'PLAN_ACCESS_REQUIRED'});
  await change(await current(),true);
  const expiring=await current();
  // Only a grant given for 30 days before the open-ended ones can still run out.
  await h.run("UPDATE assistant_study_access SET expires_ms=1 WHERE connection_id='a'");
  assert.equal((await change(expiring,true)).error,'STALE_ACCESS');
  await assert.rejects(h.plans.readForAssistant('ua','a'),{code:'PLAN_ACCESS_REQUIRED'});
  const oldCloud=await current();
  h.cloud('replacement');
  assert.equal((await change(oldCloud,true)).error,'STALE_ACCESS');
});
test('an assistant proposal with no optional IDs carries forward unchanged tasks and checkpoints',async t=>{
  const h=await setup(t);await h.create();await h.access();
  const original=await h.load();
  await h.plans.command('ua',{action:'checkpoint',plan:M.snapshot(original),lesson_id:'s1',checkpoint:{
    stage:'practice',mode:'comfort',minutes:7,resume:'private checkpoint'
  }});
  const v=await h.load();
  const propose=async goal=>h.plans.offer('ua','a','program',{program:spec({goal}),expected:M.snapshot(v),replace_remaining:true});
  const first=await propose('Updated');
  const preview=(await h.plans.dashboard('ua',{offer:first.id})).offer;
  assert.equal(preview.payload.program.lessons[0].step_uid,v.next.step_uid);
  await h.plans.command('ua',{action:'edit',plan:M.snapshot(v),offer:first.id,program:M.spec(preview.payload.program)});
  const after=await h.load();assert.deepEqual(after.checkpoint,v.checkpoint);
  assert.equal(after.next.step_uid,v.next.step_uid);
  const formatted=M.spec(after.program);formatted.lessons[0].title='Renamed';
  await h.plans.command('ua',{action:'edit',plan:M.snapshot(after),program:formatted});
  assert.equal((await h.load()).next.step_uid,v.next.step_uid);
  assert.deepEqual((await h.load()).checkpoint,v.checkpoint);
  await h.finish(await h.load());
  const previous=(await h.plans.dashboard('ua',{version:String(v.revision)})).version;
  assert.equal(previous.remaining.length,2);
  assert.ok(!previous.remaining.some(x=>x.step_uid===v.next.step_uid));
});
test('a distinct step with the same title does not borrow an identity, including draft and restore flows',async t=>{
  const h=await setup(t);await h.create();
  const first=await h.load(),body=M.spec(first.program);
  body.lessons[0]={...body.lessons[0],task:'replacement',skill:'listening',link:'/library.html?corpus_work=2',step_uid:null};
  const draft=await h.plans.command('ua',{action:'save_draft',plan:M.snapshot(first),fields:body});
  const saved=(await h.plans.dashboard('ua',{draft:draft.draft.id})).draft.fields;
  assert.equal(saved.lessons[0].step_uid,null);
  assert.equal(saved.lessons[1].step_uid,first.program.lessons[1].step_uid);
  await h.plans.command('ua',{action:'edit',plan:M.snapshot(first),program:body,draft:draft.draft});
  const second=await h.load();
  assert.notEqual(second.next.step_uid,first.next.step_uid);
  await h.finish(second);
  const current=await h.load(),past=(await h.plans.dashboard('ua',{version:'1'})).version;
  assert.equal(past.remaining.length,3);
  const restored=M.spec({...past.program,lessons:[current.program.lessons[0],...past.remaining]});
  await assert.rejects(h.plans.command('ua',{action:'edit',plan:M.snapshot(current),program:restored}),{code:'BAD_STEP_ID'});
  await h.plans.command('ua',{action:'edit',plan:M.snapshot(current),program:restored,restore_from:1});
  const third=await h.load();
  assert.equal(third.next.step_uid,first.next.step_uid);assert.deepEqual(third.log,current.log);
  const duplicate=M.spec(third.program);duplicate.lessons[2].step_uid=third.next.step_uid;
  await assert.rejects(h.plans.command('ua',{action:'edit',plan:M.snapshot(third),program:duplicate}),{code:'BAD_STEP_ID'});
});
test('unchanged edits, including calendar views, do not invalidate offers or evict program versions',async t=>{
  const h=await setup(t);const ref=await h.create();await h.access();
  const pending=await h.plans.offer('ua','a','result',{expected:ref,lesson_id:'s1',result:outcome()});
  for(let i=0;i<14;i++){
    const result=await h.plans.command('ua',i%2?{action:'edit',plan:ref,program:spec()}:
      {action:'schedule',plan:ref,start:'2026-12-23'});
    assert.ok(result.unchanged);
  }
  const d=await h.plans.dashboard('ua',{offer:pending.id});
  assert.equal(d.versions.length,0);assert.equal(d.offer.stale,false);assert.deepEqual(d.active,ref);
});
test('changing default minutes preserves the approved planned duration and undo restores the prior private checkpoint safely',async t=>{
  const h=await setup(t);const ref=await h.create();
  const checkpoint={stage:'practice',minutes:7,mode:'balanced',resume:'Earlier point',material:'A',line:4,link:'/library.html?my_text=abc'};
  await h.plans.command('ua',{action:'checkpoint',plan:ref,lesson_id:'s1',checkpoint});
  const v=await h.load();
  await h.finish(v);
  const a=await h.load();
  assert.ok(!JSON.stringify(a.log).includes('Earlier point'));
  await h.plans.command('ua',{action:'edit',plan:M.snapshot(a),program:{...M.spec(a.program),minutes:60}});
  const b=await h.load();
  assert.equal(b.program.lessons[0].minutes,30);assert.equal(b.log[0].planned_minutes,30);assert.equal(b.log[0].minutes,21);
  const audience=await h.plans.recipients('ua');
  const undo={action:'undo',plan:M.snapshot(b),lesson_id:'s1'};
  await h.access('b');
  await assert.rejects(h.plans.command('ua',undo,undefined,audience.audience),{code:'PLAN_AUDIENCE_CHANGED'});
  assert.equal((await h.plans.readForAssistant('ua','b')).plan.checkpoint,null);
  await h.plans.command('ua',undo,undefined,(await h.plans.recipients('ua')).audience);
  assert.deepEqual((await h.load()).checkpoint,v.checkpoint);
  assert.throws(()=>M.checkpoint({...checkpoint,link:'file:///invalid'}),M.PlanError);
});
test('a private draft of an erased historical version becomes a separate draft, not a broken edit',async t=>{
  const h=await setup(t);const ref=await h.create();
  await h.plans.command('ua',{action:'edit',plan:ref,program:spec({goal:'Updated'})});
  const active=M.snapshot(await h.load());
  const fields={...M.spec((await h.load()).program),restore_from:1};
  const saved=await h.plans.command('ua',{action:'save_draft',plan:active,fields});
  await h.plans.command('ua',{action:'clear_versions',plan:active,confirm:active.id});
  const d=await h.plans.dashboard('ua',{draft:saved.draft.id});
  assert.equal(d.draft.stale,true);assert.equal(d.drafts[0].stale,true);
  await h.plans.command('ua',{action:'create',current:active,program:spec(),draft:saved.draft});
  assert.equal((await h.plans.dashboard('ua')).items.length,2);
});

function makeCatalog(h){
  return createStudyProfile({db:h.db,currentGrant:async()=> 'v1',now:h.now,
    coverageText:async(user,key)=>{
      const row=await h.get("SELECT payload_json FROM learner_artifacts WHERE user_id=? AND kind='text_bundle' AND artifact_key=?",[user,key]);
      const rows=JSON.parse(row.payload_json).texts[0].rows;
      return {ok:true,rows};
    }});
}
async function addSource(h,i,extra={}){
  const key='source-'+String(i).padStart(3,'0');
  const text={title:'Item '+String(i).padStart(3,'0'),text_key:key,rows:[{he_plain:'בית־ספר על־יד יום־יום'}],
    source_meta:{bibliography:{author:i===37?'SingleAuthor37':i===94?'SingleAuthor94':'Fixture'}},...extra};
  await h.run("INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES('ua',?,'2026-12-23',?)",[key,JSON.stringify({texts:[text]})]);
  await h.run("INSERT INTO learner_artifact_meta(user_id,artifact_key,title,rows_count) VALUES('ua',?,?,1)",[key,text.title]);
  return key;
}
test('private selection neither skips exact hits between windows nor requires word marks for reading time',async t=>{
  const h=await setup(t);await h.create();
  for(let i=1;i<=94;i++)await addSource(h,i,{topic:i%5===0?'matching':'fixture'});
  await addSource(h,95,{text_key:'broken'});
  const profile=makeCatalog(h),api=createRecommendations({studyProfile:profile,graph:noProfile});
  const v=await h.load();
  async function all(query){
    let cursor;const ids=[];
    do{
      const response=await api.select('ua',v,{kind:'text',sources:'personal',within_time:true,query,...(cursor?{cursor}:{})},base);
      for(const item of response.items){assert.equal(item.minutes,1);assert.ok(!ids.includes(item.id));ids.push(item.id);}
      cursor=response.next_cursor;assert.ok(ids.length<=94);
    }while(cursor);
    return ids;
  }
  assert.equal((await all('SingleAuthor37')).length,1);
  assert.equal((await all('SingleAuthor94')).length,1);
  assert.equal((await all('matching')).length,18);
  assert.equal((await all('')).length,94);
  for(const cursor of ['0.0.0','x.x','-1.0','x.2001','a','0.0~0'])await assert.rejects(api.select('ua',v,{cursor},base),{code:'BAD_PLAN_INPUT'});
});
test('the ninth short video survives time filtering even if the first eight are too long',async t=>{
  const h=await setup(t);await h.create();
  for(let i=1;i<=9;i++)await addSource(h,i,{source_meta:{source:{audio:{video:{videoId:'abcdefghijk'},durationSec:i===9?60:2000}}}});
  const api=createRecommendations({studyProfile:makeCatalog(h),graph:noProfile});
  const response=await api.select('ua',await h.load(),{kind:'video',sources:'personal',within_time:true,minutes:10},base);
  assert.deepEqual(response.items.map(x=>x.title),['Item 009']);
});
test('boundaries, explicit marks and uncertain morphology never yield an invented proficiency percentage',async()=>{
  const text='בית־ספר על־יד יום־יום';
  const input={rows:[{he:text}],total:1};
  const params={privateItem:true,projection:null};
  const a=await analyze(input,params);
  assert.equal(a.sample_tokens,6);
  const tooMany=await analyze({rows:[{he:'יום־טוב '.repeat(200)}],total:1},params);
  assert.equal(tooMany.sample_tokens,0);
  const limited=await analyze(input,{...params,projection:{},calculate:async()=>({status:'AVAILABLE_LIMITED',rank_eligible:false,
    counts:{eligible_denominator:6,familiar:2,explicit_new:1,untracked:1,unresolved:2}})});
  assert.equal(limited.familiar_min_pct,undefined);
  assert.deepEqual(limited.partial,{total:6,unresolved:2,matched:4,familiar:2,new_occurrences:1,unmarked:1});
});
test('unversioned public links in confirmed history match the published edition',async t=>{
  const h=await setup(t);await h.create();
  const url='/library.html?public_corpus=media-test&public_work=1';
  await h.finish(await h.load(),outcome({link:url}));
  const raw={material_id:'pub.'+'1'.repeat(32),title:'A',url:base+url+'&public_snapshot='+'c'.repeat(64),kind:'video',duration_seconds:60};
  const api=createRecommendations({graph:noProfile,publicDirectory:{planCandidates:async()=>({items:[raw],unavailable:[]}),
    currentPlanItems:async()=>new Set([raw.material_id])}});
  assert.equal((await api.select('ua',await h.load(),{},base)).items.length,0);
});
test('observed source survives progress-only sync, but a replacement through the active media history loses the old measurement',async t=>{
  const h=await setup(t);const start=await h.create();
  const text={source_meta:{source:{audio:{durationSec:60}},playback_source:{history:[{source:{video_id:'abcdefghijk'}}]}}};
  const key=await addSource(h,1,text);
  const profile=makeCatalog(h);
  const plans=createLearningPlans({db:h.db,now:h.now,sourceDetails:profile.details});
  const api=createRecommendations({studyProfile:profile,graph:noProfile});
  const samples=[];
  const picks=await api.select('ua',await h.load(),{kind:'video',sources:'personal'},base,{collect:x=>samples.push(x)});
  const pick=picks.items[0],path=pick.link.slice(base.length);
  await plans.recordSamples('ua',start,samples);
  await h.run("UPDATE learner_artifacts SET ingested_at='later',payload_json=json_set(payload_json,'$.texts[0].progress.last_row_idx',0) WHERE artifact_key=?",[key]);
  const c={stage:'practice',minutes:8,mode:'balanced',link:path};
  await assert.rejects(plans.command('ua',{action:'checkpoint',lesson_id:'s1',plan:start,checkpoint:{...c,line:2}}),{code:'BAD_POSITION'});
  const ck=await plans.command('ua',{action:'checkpoint',lesson_id:'s1',plan:start,checkpoint:c,sample_ref:pick.sample_ref});
  assert.equal((await h.load()).checkpoint.sample.duration_seconds,60);
  await h.run("UPDATE learner_artifacts SET payload_json=json_set(payload_json,'$.texts[0].source_meta.playback_source.history[0].source.video_id','zzzzzzzzzzz') WHERE artifact_key=?",[key]);
  await plans.command('ua',{action:'finish',lesson_id:'s1',plan:ck.plan,result:outcome({link:path})});
  const last=(await h.load()).log[0];
  assert.equal(last.measurement,'changed_source');assert.equal(last.sample,undefined);
});
