'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup,spec,outcome,mig}=require('./helpers/learningPlanFixture.cjs');
const {Core,snapshot,program,PlanError}=require('../assistant/planModel');
const {createEvidence}=require('../assistant/planEvidence');
const {createGuideWork}=require('../assistant/guideWork');
const {createLearningPlans}=require('../assistant/learningPlans');
const {viewForChat}=require('../assistant/planTools');
const {createRecommendations,subject,score}=require('../assistant/planRecommendations');
const base='https://linguistpro.kolosei.com';
const key='assistant:ao_'+'3'.repeat(24),link='/api/study-guide/room?open='+encodeURIComponent(key);
const atlas='pa-'+'7'.repeat(24);
const targets={comfort:96,balanced:86,challenge:76};
const profile={profession:'Engineering',priority_skills:['listening','vocabulary'],targets};
async function withGuides(t){
  const h=await setup(t);
  await h.exec(mig('127_assistant_study_guides'));
  const chapter={title:'Fixture guide',source_name:'test',page:1,source_he:'אב',translation:'X',goal:'X',
    explanation:'X',example:'X',question:'Fixture Q1',choices:['private-choice-1','private-choice-2'],correct:2,feedback:'X'};
  const doc={texts:[{text_key:key,title:'Fixture guide',source_meta:{study_chapter:chapter},rows:[]}]};
  await h.run("INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES('ua',?,'now',?)",[key,JSON.stringify(doc)]);
  await h.run("INSERT INTO learner_artifact_meta(user_id,artifact_key,title) VALUES('ua',?,?)",[key,'Fixture guide']);
  await h.run("INSERT INTO assistant_personal_atlases(user_id,id,content_digest,title_ru,title_he,counts_json,document_json,asset_json,stored_bytes,created_at) VALUES('ua',?,'digest','Fixture atlas','אטלס','{}','{}','{}',4,'2026-01-01')",[atlas]);
  let cloud=true;
  const guides=createGuideWork({db:h.db,cloudState:async()=>cloud?'on':'off',
    artifacts:{get:(user,k)=>h.get('SELECT * FROM learner_artifacts WHERE user_id=? AND artifact_key=?',[user,k]),payloadJsonFor:r=>r.payload_json}});
  const evidence=createEvidence({db:h.db,guides,now:h.now});
  const plans=createLearningPlans({db:h.db,now:h.now,exercise:evidence.exercise});
  const g=await guides.load('ua',key);assert.ok(g.ok);
  const respond=choice=>guides.attempt('ua',key,{choice,exercise:g.exercise});
  return {...h,plans,evidence,respond,doc,accessOff:()=>{cloud=false;}};
}
test('profile and targets are editable, old profiles receive compatible defaults and drafts keep omitted preferences',async t=>{
  const h=await setup(t);await h.access();
  const ref=await h.create(spec(profile));
  const v=await h.load();
  assert.equal(v.budget.fit.target,86);
  assert.equal(subject(v)('הנדסה').points>0,true);
  const draft=await h.plans.offer('ua','a','program',{expected:ref,program:spec(),replace_remaining:true});
  const d=(await h.plans.dashboard('ua',{offer:draft.id})).offer.payload.program;
  for(const k of Object.keys(profile))assert.deepEqual(d[k],profile[k]);
  await h.plans.command('ua',{action:'edit',plan:ref,program:spec()});
  assert.deepEqual((await h.load()).program.targets,targets);
  await h.run("UPDATE learning_plans SET program_json=json_remove(program_json,'$.profession','$.priority_skills','$.targets')");
  const old=await h.load();assert.deepEqual(old.program.targets,Core.defaults);assert.deepEqual(old.program.priority_skills,[]);
  assert.equal(old.budget.fit.target,85);
  for(const fields of [{profession:'A'.repeat(151)},{priority_skills:['invalid']},{targets:{...targets,comfort:84}},
    {targets:{...targets,challenge:49}},{targets:{...targets,auto_grade:1}}]){
    assert.throws(()=>program(spec(fields),h.now()),PlanError);
  }
});
test('adjacent targets never invert and time budgets remain exact for all feedback combinations',()=>{
  const cases=[Core.defaults,targets,{comfort:99,balanced:98,challenge:97},{comfort:52,balanced:51,challenge:50}];
  for(const limits of cases)for(let high=-3;high<=3;high++)for(let mid=-3;mid<=3;mid++)for(let low=-3;low<=3;low++){
    const log=[high,mid,low].flatMap((n,i)=>Array.from({length:Math.abs(n)},()=>({mode:Core.modes[i],effort:n<0?'easy':'hard'})));
    const values=Core.modes.map(mode=>Core.calibration(mode,log,limits));
    assert.ok(values[0].target>values[1].target&&values[1].target>values[2].target);
    assert.ok(values.every(x=>x.target>=50&&x.target<=99&&Math.abs(x.delta)<=6));
  }
  for(let m=5;m<=180;m++)for(const why of [{outcome:'repeat'},{exercise:{solved:false}},{effort:'hard',difficulties:['A']}]){
    const b=Core.budget(m,'comfort',[why]);assert.equal(b.review+b.practice+b.check,m);
    assert.ok(b.review_reason&&b.practice>0&&b.review>0&&b.check>0);
  }
});
test('self-report and AI hypotheses stay distinct from confirmed exercise records across chats',async t=>{
  const h=await withGuides(t);await h.access();
  const ref=await h.create(spec(profile));
  assert.equal(await h.evidence.exercise('ua',link),null);
  assert.equal((await h.respond(1)).ok,true);
  assert.equal(await h.evidence.exercise('ub',link),null);
  const measured=await h.evidence.exercise('ua',link);
  assert.equal(measured.solved,false);
  const result=outcome({link,effort:'fit',outcome:'independent',difficulties:['A','a'],next_step:'B',hypothesis:'C'});
  await assert.rejects(h.plans.offer('ua','a','result',{expected:ref,lesson_id:'s1',result:{...result,exercise:{solved:true}}}),{code:'BAD_PLAN_INPUT'});
  const proposal=await h.plans.offer('ua','a','result',{expected:ref,lesson_id:'s1',result});
  const data={action:'finish',plan:ref,lesson_id:'s1',result,offer:proposal.id,exercise_stamp:measured.stamp};
  await assert.rejects(h.plans.command('ua',{...data,exercise_stamp:'a'.repeat(32)}),{code:'EXERCISE_CHANGED'});
  await h.plans.command('ua',data);
  const v=await h.load(),forChat=viewForChat(v,{},base);
  assert.equal(forChat.last.hypothesis,'C');assert.equal(forChat.last.next_step,'B');
  assert.equal(forChat.last.exercise.solved,false);assert.equal(forChat.last.outcome,'independent');
  assert.equal(forChat.last.exercise.stamp,undefined);
  assert.equal(forChat.budget.review_reason,'exercise');assert.equal(forChat.budget.review,9);
  assert.doesNotMatch(JSON.stringify(forChat),/Fixture Q1|private-choice-1|private-choice-2|exercise_hash/);
  const next={action:'finish',lesson_id:'s2',plan:snapshot(v),result,exercise_stamp:measured.stamp};
  await assert.rejects(h.plans.command('ua',next),{code:'EXERCISE_CHANGED'});
  await h.respond(2);const success=await h.evidence.exercise('ua',link);
  assert.equal(success.solved,true);assert.notEqual(success.stamp,measured.stamp);
  await h.plans.command('ua',{...next,exercise_stamp:success.stamp});
  const verified=viewForChat(await h.load(),{view:'results'},base);
  assert.equal(verified.recurring[0].count,2);assert.equal(verified.weeks[0].minutes,42);
  assert.equal(verified.results[0].exercise.solved,false);assert.equal(verified.results[1].exercise.solved,true);
  h.accessOff();assert.equal(await h.evidence.exercise('ua',link),null);
});
test('a new question invalidates previously viewed attempt evidence and leaves the plan unchanged',async t=>{
  const h=await withGuides(t);const ref=await h.create();
  await h.respond(2);const old=await h.evidence.exercise('ua',link);
  h.doc.texts[0].source_meta.study_chapter.question='Fixture Q2';
  await h.run('UPDATE learner_artifacts SET payload_json=? WHERE user_id=? AND artifact_key=?',[JSON.stringify(h.doc),'ua',key]);
  assert.equal(await h.evidence.exercise('ua',link),null);
  await assert.rejects(h.plans.command('ua',{action:'finish',lesson_id:'s1',plan:ref,result:outcome({link}),exercise_stamp:old.stamp}),{code:'EXERCISE_CHANGED'});
  assert.equal((await h.load()).log.length,0);
  await h.plans.command('ua',{action:'finish',lesson_id:'s1',plan:ref,result:outcome({link})});
  assert.equal((await h.load()).log[0].exercise,undefined);
});
test('guide and atlas selection is personal, scoped, title-only and never evaluates image text',async t=>{
  const h=await withGuides(t);await h.create(spec(profile));await h.access();
  const graph={getCoverageProjection:async()=>({manual:{},scheduled:[]})};
  const api=createRecommendations({studyProfile:h.profile,graph});
  const v=await h.load();
  const select=kind=>api.select('ua',v,{sources:'personal',kind},base,{connection:'a'});
  assert.deepEqual((await select('guide')).items,[]);assert.deepEqual((await select('atlas')).items,[]);
  await h.access('a',true,{catalog:true});
  for(const kind of ['guide','atlas']){
    const data=await select(kind);assert.equal(data.items.length,1);
    assert.equal(data.items[0].kind,kind);assert.equal(data.items[0].source,'personal');
    assert.doesNotMatch(JSON.stringify(data.items),/exercise_hash|Fixture Q1|private-choice-1|private-choice-2|digest|internalKey|asset_json/);
    assert.equal(data.items[0].link,base+(kind==='guide'?link:'/library.html?personal_atlas='+atlas));
    assert.equal(data.items[0].familiar_min_pct,undefined);
  }
  assert.equal((await select('atlas')).items[0].reasons.includes('priority'),true);
  assert.equal((await api.select('ub',v,{sources:'personal',kind:'atlas'},base)).items.length,0);
  h.cloud(null);assert.deepEqual((await select('atlas')).items,[]);
});
test('vocabulary overview distinguishes actual marks from scheduling, ignored items and named difficulties',async()=>{
  const graph={
    getCoverageProjection:async()=>({manual:{a:'known',b:'new',c:'ignore','at1:x':'known','ft1:z':'new'},
      scheduled:[{item_key:'a',due_ms:20},{item_key:'c',due_ms:5},{item_key:'d',due_ms:900}]}),
    getRecentStruggles:async()=>[{item_key:'b'},{item_key:'at1:x'},{item_key:'private'}]
  };
  const model=createEvidence({graph,now:()=>100,display:async k=>({a:'ספר',b:'דג'}[k]||k)});
  const r=await model.review('ua');
  assert.deepEqual(r.profile.known,{count:1,examples:['ספר']});
  assert.deepEqual(r.profile.marked_new,{count:1,examples:['דג']});
  assert.equal(r.profile.due.count,1);assert.deepEqual(r.struggles,['דג']);
  graph.getCoverageProjection=async()=>{throw Error('offline');};
  assert.equal((await model.review('ua')).profile,null);
});
test('review overlap and priority skills rank suitable material without altering marks',()=>{
  const data={kind:'audio',topic:{points:8},duration_seconds:120,familiar_min_pct:85};
  const plan={program:{priority_skills:['listening']},next:{skill:'speaking'}};
  const b=Core.budget(20,'balanced',[]);
  const a=score(data,plan,b),r=score({...data,due_words:3,review_words:1},plan,b);
  assert.ok(r.weight>a.weight);
  assert.ok(['due_words','review_words','priority'].every(x=>r.reasons.includes(x)));
});


test('rescheduling after the original deadline does not lock the learner out of editing',async t=>{
  const h=await setup(t);await h.access();
  const current=await h.create(spec({deadline:'2026-12-30'}));
  await h.plans.command('ua',{action:'schedule',plan:current,start:'2027-01-02'});
  const moved=await h.load();
  assert.ok(moved.next.date>moved.program.deadline);
  const remaining=require('../assistant/planModel').spec(moved.program);
  remaining.goal='Revised';
  const ref=snapshot(moved);
  const offer=await h.plans.offer('ua','a','program',{replace_remaining:true,expected:ref,program:remaining});
  const data={action:'edit',plan:ref,program:remaining,offer:offer.id};
  await assert.rejects(h.plans.command('ua',{...data,program:{...remaining,deadline:'2020-01-01'}}),{code:'BAD_SCHEDULE'});
  await h.plans.command('ua',data);
  assert.equal((await h.load()).program.deadline,'2026-12-30');
  assert.equal((await h.load()).next.date,moved.next.date);
  await assert.rejects(h.create(remaining,snapshot(await h.load())),{code:'BAD_SCHEDULE'});
});

test('server-owned step identities survive schedule changes and reordering, new content gets a version',async t=>{
  const h=await setup(t);
  const first=await h.create(),v=await h.load();
  assert.equal(v.identities[0].section_uid,v.identities[1].section_uid);
  assert.equal(new Set(v.identities.map(x=>x.step_uid)).size,3);
  assert.equal(v.program._identity,undefined);
  const changed=require('../assistant/planModel').spec(v.program);changed.lessons.reverse();changed.lessons[0].task='Updated task';
  await h.plans.command('ua',{action:'edit',plan:first,program:changed});
  const edit=await h.load();
  assert.equal(edit.identities[0].step_uid,v.identities[2].step_uid);
  assert.equal(edit.identities[0].step_revision,2);
  assert.deepEqual(edit.identities[2],v.identities[0]);
  await h.plans.command('ua',{action:'schedule',plan:snapshot(edit),start:'2027-01-08'});
  const shifted=await h.load();
  assert.deepEqual(shifted.identities,edit.identities);
  await h.finish(shifted);
  const complete=await h.load();
  assert.equal(complete.log[0].step_uid,v.identities[2].step_uid);
  assert.equal(complete.log[0].step_revision,2);
  await assert.rejects(h.plans.command('ua',{action:'edit',plan:snapshot(complete),program:{...changed,_identity:v.identities}}),{code:'BAD_PLAN_INPUT'});
});
