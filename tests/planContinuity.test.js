'use strict';

const test=require('node:test'),assert=require('node:assert/strict');
const {setup,spec,mig}=require('./helpers/learningPlanFixture.cjs');
const {createLearningPlans}=require('../assistant/learningPlans');
const M=require('../assistant/planModel');
const {viewForChat}=require('../assistant/planTools');
const op=i=>'op_'+String(i).padStart(32,'0');
const partial=(extra={})=>({...spec({lessons:[]}),targets:M.Core.defaults,locale:'ru',zone:'Asia/Jerusalem',
  goal:'Unfinished private changes',minutes:'',deadline:'',weekdays:[],topics:'one, two, ',paste:'one\ntwo\n',
  lessons:[{title:'',task:'partial',skill:'reading'}],...extra});
const save=(plan=null,draft,fields=partial())=>({action:'save_draft',plan,...(draft?{draft}:{}),fields});
const create=(current=null,draft)=>({action:'create',current,program:spec(),...(draft?{draft}:{})});
test('additive migration and downgrade preserve approved program, grant and session results',async t=>{
  const h=await setup(t);await h.access();await h.create();await h.finish(await h.load());
  const current=await h.load();
  await h.exec(mig('down/145_learning_plan_continuity'));
  assert.equal((await h.get("SELECT plan FROM assistant_study_access WHERE connection_id='a'")).plan,1);
  await h.exec(mig('145_learning_plan_continuity'));
  assert.deepEqual(await h.load(),current);
  assert.deepEqual(await h.all('PRAGMA foreign_key_check'),[]);
});
test('an unfinished private draft survives another client, is never an active program and is unshared',async t=>{
  const h=await setup(t);await h.access();await h.access('b');
  const first=await h.plans.command('ua',save(),op(1));
  const fresh=createLearningPlans({db:h.db,now:h.now});
  const open=await fresh.dashboard('ua',{draft:first.draft.id});
  assert.equal(open.plan,null);assert.equal(open.drafts.length,1);
  assert.equal(open.draft.fields.minutes,'');assert.deepEqual(open.draft.fields.weekdays,[]);
  assert.equal(open.draft.fields.paste,'one\ntwo\n');
  assert.equal(open.draft.fields.lessons[0].task,'partial');
  assert.equal((await fresh.dashboard('ub')).drafts.length,0);
  await assert.rejects(fresh.dashboard('ub',{draft:first.draft.id}),{code:'DRAFT_MISSING'});
  await assert.rejects(fresh.command('ub',save(null,first.draft)),{code:'DRAFT_MISSING'});
  for(const c of ['a','b'])assert.equal((await fresh.readForAssistant('ua',c)).plan,null);
  const updated=await fresh.command('ua',save(null,first.draft,partial({goal:'Version 2'})),op(2));
  assert.equal(updated.draft.revision,2);
  await assert.rejects(h.plans.command('ua',save(null,first.draft)),{code:'DRAFT_STALE'});
  await assert.rejects(h.plans.command('ua',create(null,first.draft)),{code:'DRAFT_STALE'});
  const approved=await fresh.command('ua',create(null,updated.draft),op(3));
  const p=await fresh.dashboard('ua');
  assert.equal(p.drafts.length,0);assert.equal(p.active.id,approved.plan.id);
  const assistant=viewForChat((await fresh.readForAssistant('ua','b')).plan,{view:'program'},'https://example.org');
  assert.doesNotMatch(JSON.stringify(assistant),/Unfinished private|Version 2|partial|ld_/);
  assert.equal((await h.all('SELECT * FROM learning_plan_receipts')).length,1);
});
test('concurrent edits keep a private recovery copy without overriding the latest plan',async t=>{
  const h=await setup(t),p=h.plans,start=await h.create();
  const draft=await p.command('ua',save(start));
  await h.finish(await h.load());
  const active=await h.load(),ref=M.snapshot(active),loaded=await p.dashboard('ua',{draft:draft.draft.id});
  assert.equal(loaded.draft.stale,true);
  await assert.rejects(p.command('ua',{action:'edit',plan:ref,draft:draft.draft,program:spec()}),{code:'DRAFT_STALE'});
  const copy=await p.command('ua',create(ref,draft.draft));
  assert.notEqual(copy.plan.id,start.id);
  const archived=await p.dashboard('ua',{inspect:start.id});
  assert.equal(archived.plan.log.length,1);
  assert.equal(archived.plan.state,'paused');
  assert.equal(archived.drafts.length,0);
});
test('reject arbitrary draft fields, unsafe links and oversized drafts, cap drafts and allow explicit erasure',async t=>{
  const h=await setup(t),p=h.plans;
  for(const changes of [{grade:3},{zone:'unknown_zone'},{weekdays:[8]},
    {lessons:[{title:'',task:'',skill:'reading',link:'https://other.invalid'}]},
    {targets:{...M.Core.defaults,extra:10}},{paste:'א'.repeat(100000)},{lessons:new Array(91).fill({})}]){
    await assert.rejects(p.command('ua',save(null,null,partial(changes))),M.PlanError);
  }
  for(let i=0;i<12;i++)await p.command('ua',save());
  await assert.rejects(p.command('ua',save()),{code:'DRAFT_LIMIT'});
  const d=(await p.dashboard('ua')).drafts[0];
  await p.command('ua',{action:'discard_draft',draft:M.snapshot(d)});
  assert.equal((await p.dashboard('ua')).drafts.length,11);
  await assert.rejects(p.command('ua',{action:'discard_draft',draft:M.snapshot(d)}),{code:'DRAFT_MISSING'});
});
test('a duplicated network delivery can commit a plan, checkpoint or result only once',async t=>{
  const h=await setup(t);
  const [a,b]=await Promise.all([h.plans.command('ua',create(),op(1)),h.plans.command('ua',create(),op(1))]);
  assert.deepEqual(a.plan,b.plan);assert.equal(b.replayed,true);
  assert.equal((await h.plans.dashboard('ua')).items.length,1);
  await assert.rejects(h.plans.command('ua',{...create(),program:spec({goal:'another'})},op(1)),{code:'OPERATION_CONFLICT'});
  const other=await h.plans.command('ub',create(),op(1));
  assert.notEqual(other.plan.id,a.plan.id);
  const event={action:'finish',plan:a.plan,lesson_id:'s1',result:{summary:'first',mode:'comfort',minutes:15}};
  const success=await h.plans.command('ua',event,op(2));
  const p=createLearningPlans({db:h.db,now:h.now});
  assert.equal((await p.command('ua',event,op(2))).replayed,true);
  assert.equal((await h.load()).log.length,1);
  await assert.rejects(p.command('ua',event,op(3)),{code:'PLAN_STALE'});
  await assert.rejects(p.command('ua',event,'bad'),{code:'BAD_PLAN_INPUT'});
  await p.command('ua',{action:'remove',plan:success.plan,confirm:success.plan.id});
  assert.equal((await h.all("SELECT * FROM learning_plan_receipts WHERE user_id='ua'")).length,0);
});
test('history snapshots stay private, retain at most 12 versions and restore only the unfinished sequence',async t=>{
  const h=await setup(t),p=h.plans;
  await h.access();const first=await h.create(spec({goal:'Original goal'}));
  await p.command('ua',{action:'edit',plan:first,program:spec({goal:'Revised goal'})});
  await h.finish(await h.load());
  const v=await h.load();
  const rev=(await p.dashboard('ua',{version:'1'})).version;
  assert.equal(rev.program.goal,'Original goal');assert.equal(rev.remaining.length,2);
  assert.equal(rev.remaining[0].id,'s2');
  const assistant=viewForChat((await p.readForAssistant('ua','a')).plan,{},'https://example.org');
  assert.doesNotMatch(JSON.stringify(assistant),/Original goal/);
  await assert.rejects(p.dashboard('ub',{inspect:first.id,version:'1'}),{code:'PLAN_NOT_FOUND'});
  const restored=M.spec({...rev.program,lessons:[v.program.lessons[0],...rev.remaining]});
  await p.command('ua',{action:'edit',plan:M.snapshot(v),program:restored});
  assert.equal((await h.load()).program.goal,'Original goal');
  assert.deepEqual((await h.load()).log,v.log);
  for(let i=0;i<12;i++){
    const before=await h.load();await p.command('ua',{action:'schedule',plan:M.snapshot(before),start:'2027-02-'+String(i*2+1).padStart(2,'0')});
  }
  const all=await p.dashboard('ua');assert.equal(all.versions.length,12);
  await assert.rejects(p.dashboard('ua',{version:'1'}),{code:'VERSION_MISSING'});
  await p.command('ua',{action:'clear_versions',plan:all.active,confirm:first.id});
  assert.equal((await p.dashboard('ua')).versions.length,0);assert.deepEqual((await h.load()).log,v.log);
});
test('snapshot scope, expiry and removal never revive a measurement or draft after erasure',async t=>{
  const h=await setup(t),p=h.plans,ref=await h.create();
  await p.command('ua',save(ref));
  const link='/library.html?corpus_work=1';
  await p.recordSamples('ua',ref,[{link,sample:{familiar_min_pct:90,at:h.now()}}]);
  assert.equal((await h.all('SELECT 1 FROM learning_plan_samples')).length,1);
  h.advance(86400000);await p.purgeExpired();
  assert.equal((await h.all('SELECT 1 FROM learning_plan_samples')).length,0);
  const next=await p.command('ua',{action:'checkpoint',plan:ref,lesson_id:'s1',
    checkpoint:{stage:'check',mode:'comfort',minutes:6,link}});
  assert.equal((await h.load()).checkpoint.sample,undefined);
  await assert.rejects(p.recordSamples('ua',ref,[]),{code:'PLAN_STALE'});
  await p.command('ua',{action:'remove',plan:next.plan,confirm:ref.id});
  for(const table of ['learning_plan_samples','learning_plan_versions','learning_plan_drafts','learning_plan_results','learning_plans'])
    assert.equal((await h.all('SELECT * FROM '+table)).length,0);
});


test('parallel suggestions bind the visible sample, not the most recent lookup of the same link',async t=>{
  const h=await setup(t);const plan=await h.create();
  const chosen='lm_'+'1'.repeat(32),other='lm_'+'2'.repeat(32);
  const link='/library.html?corpus_work=5';
  const item=(id,pct)=>({id,link,sample:{familiar_min_pct:pct,mode:'comfort',target:95,at:h.now()}});
  await h.plans.recordSamples('ua',plan,[item(chosen,91)]);
  h.advance(90*60*1000);
  await h.plans.recordSamples('ua',plan,[item(other,88)]);
  const p=createLearningPlans({db:h.db,now:h.now});
  await p.command('ua',{action:'checkpoint',plan,lesson_id:'s1',checkpoint:{stage:'check',minutes:10,mode:'comfort',link},sample_ref:chosen});
  const saved=await h.load();assert.equal(saved.checkpoint.sample.familiar_min_pct,91);
  assert.equal((await h.all('SELECT 1 FROM learning_plan_samples')).length,0);
  await h.finish(saved,{summary:'OK',minutes:10,mode:'comfort',link});
  assert.equal((await h.load()).log[0].sample.familiar_min_pct,91);
});
test('calibration holds when the user requested a repeat or reported a clearly off-target sample',()=>{
  const fit=(r)=>M.Core.calibration('balanced',[{mode:'balanced',effort:'easy',...r}]);
  assert.equal(fit({}).target,83);
  assert.equal(fit({outcome:'repeat'}).target,85);
  assert.equal(fit({exercise:{solved:false}}).target,85);
  const sample={mode:'balanced',assessed_tokens:40,target:85,familiar_min_pct:97};
  assert.equal(fit({sample}).target,85);
  assert.equal(fit({sample:{...sample,mode:'comfort'}}).target,83);
  assert.equal(fit({sample:{...sample,familiar_min_pct:72},effort:'hard'}).target,85);
  assert.equal(fit({sample:{...sample,familiar_min_pct:83},effort:'hard'}).target,87);
});
test('change review distinguishes removals, reordered dates, and edited assignments without overwriting history',()=>{
  const base=M.program(spec(),Date.now());
  const after=M.program(spec({goal:'Adjusted'}),Date.now());
  after.lessons[1].task='Edited';
  after.lessons.pop();
  const d=M.Core.changeSet(base,after,1);
  assert.deepEqual(d.fields,['goal']);assert.equal(d.edits.length,2);
  assert.equal(d.edits[0].kind,'rewritten');assert.equal(d.edits[1].kind,'removedStep');
  const moved=M.Core.shift(base,1,'2027-01-09');
  assert.equal(M.Core.changeSet(base,moved,1).edits.filter(x=>x.kind==='rescheduled').length,2);
});

test('a changed audience blocks a website confirmation before it exposes a goal, without changing the draft',async t=>{
  const h=await setup(t),p=h.plans;
  const visible=await p.recipients('ua');
  const draft=await p.command('ua',save(),op(1));
  assert.deepEqual(visible.access,[]);
  await h.access();
  const current=await p.dashboard('ua');
  assert.notEqual(visible.audience,current.audience);
  await assert.rejects(p.command('ua',create(null,draft.draft),op(2),visible.audience),{code:'PLAN_AUDIENCE_CHANGED'});
  assert.equal((await p.readForAssistant('ua','a')).plan,null);
  assert.equal((await p.dashboard('ua')).drafts.length,1);
  await p.command('ua',create(null,draft.draft),op(2),current.audience);
  assert.equal((await p.readForAssistant('ua','a')).plan.program.goal,'Fixture goal');
  await h.access('b');
  const before=await h.load();
  await assert.rejects(p.command('ua',{action:'checkpoint',plan:M.snapshot(before),lesson_id:'s1',
    checkpoint:{stage:'review',mode:'comfort',minutes:12}},op(3),current.audience),{code:'PLAN_AUDIENCE_CHANGED'});
  assert.equal((await h.load()).checkpoint,null);
});

test('a reading checkpoint shares only the position the learner actually saved',async t=>{
  const h=await setup(t),start=await h.create();await h.access();
  const key='opaque-personal-source';
  const link='/library.html?open='+encodeURIComponent(require('../assistant/planMaterial').reference('ua',key));
  const insert=async index=>h.run(`INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json)
    VALUES('ua',?,'now',?) ON CONFLICT(user_id,kind,artifact_key) DO UPDATE SET payload_json=excluded.payload_json`,
    [key,JSON.stringify({texts:[{text_key:key,rows:[{},{}],progress:{last_row_idx:index}}]})]);
  await insert(3);assert.equal(await h.profile.savedPosition('ua',link),null);
  await insert(0);assert.equal(await h.profile.savedPosition('ub',link),null);
  assert.deepEqual(await h.profile.savedPosition('ua',link),{line:1,total:2});
  assert.equal((await h.plans.readForAssistant('ua','a')).plan.checkpoint,null);
  const ck={stage:'practice',line:1,link,mode:'balanced',minutes:10};
  for(const change of [{line:-1},{line:2.5},{line:0},{link:'/library.html?corpus_work=1'}])
    assert.throws(()=>M.checkpoint({...ck,...change}),{code:'BAD_POSITION'});
  await h.plans.command('ua',{action:'checkpoint',plan:start,lesson_id:'s1',checkpoint:ck});
  await insert(1);
  const context=viewForChat(await h.load(),{},'https://example.org');
  assert.equal(context.checkpoint.line,1);assert.equal(context.checkpoint.resume_url,'https://example.org'+link+'&at=0');
  assert.ok(!JSON.stringify(context).includes(key));h.cloud(null);
  assert.equal(await h.profile.savedPosition('ua',link),null);
});
