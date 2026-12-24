'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup,spec,outcome,mig}=require('./helpers/learningPlanFixture.cjs');
const M=require('../assistant/planModel');
const {Core,snapshot}=M;
const day=86400000;

test('the migration never opts an existing connection into a plan, and is reversible',async t=>{
  const h=await setup(t,{before:true});
  await h.run("INSERT INTO assistant_study_access VALUES('a','ua','old',NULL,0,1,0,?)",[h.now()+day]);
  await h.exec(mig('144_learning_plans')+mig('147_word_review'));
  await assert.rejects(h.plans.readForAssistant('ua','a'),{code:'PLAN_ACCESS_REQUIRED'});
  assert.equal((await h.profile.settings('ua')).connections.find(c=>c.id==='a').allowed.words,true);
  assert.equal((await h.get('SELECT * FROM assistant_study_access')).review,0);
  await h.exec(mig('down/147_word_review')+mig('down/144_learning_plans'));
  assert.equal((await h.get('SELECT * FROM assistant_study_access')).words,1);
  assert.deepEqual(await h.all('PRAGMA foreign_key_check'),[]);
  await h.exec(mig('144_learning_plans'));
  assert.equal((await h.get('SELECT * FROM assistant_study_access')).plan,0);
});
test('date arithmetic uses the chosen local date and calendar days, including leap day',()=>{
  assert.equal(Core.today('Asia/Jerusalem',Date.parse('2026-12-23T22:30Z')),'2026-12-24');
  assert.deepEqual(Core.dates('2028-02-28',[1,2,3],3),['2028-02-28','2028-02-29','2028-03-01']);
  assert.deepEqual(Core.dates('2026-12-26',[0],2),['2026-12-27','2027-01-03']);
  for(const bad of ['2026-02-29','2026-13-01','20','2026-12-01Z',null])assert.throws(()=>M.day(bad),{code:'BAD_SCHEDULE'});
  assert.throws(()=>Core.dates('2026-01-01',[],1));
});
test('input contracts reject undeclared fields, malformed calendars and unsupported destinations',()=>{
  for(const x of [{weekdays:[8]},{weekdays:[]},{zone:'mars'},{deadline:'2026-02-01'},{minutes:0},{minutes:1.9},
    {target:'guessed'},{topics:['']},{user_id:'other'},{lessons:null},{lessons:[{...spec().lessons[0],notes:'hidden'}]},
    {lessons:Array(91).fill(spec().lessons[0])},{goal:' '},{goal:'a'.repeat(241)}])
      assert.throws(()=>M.program(spec(x),Date.now()),M.PlanError);
  for(const link of ['https://other.invalid/library.html?corpus_work=1','//evil.invalid/', 'javascript:alert(1)',
    '/api/auth/google/start','/assistant.html#mentor','/library.html?open=x','/library.html?corpus_work=1&corpus_work=2',
    '/library.html?corpus_work=1&my_text=5','/library.html?public_corpus=book&public_work=a&public_snapshot=bad'])
      assert.throws(()=>M.materialLink(link),{code:'BAD_MATERIAL_LINK'});
  assert.equal(M.materialLink('https://linguistpro.kolosei.com/library.html?utm_source=x&corpus_work=194#room=search'),'/library.html?corpus_work=194');
  assert.equal(M.materialLink('/library.html?my_text=abc&token=hidden'),'/library.html?my_text=abc');
});
test('goal without materials, later additions, checkpoint and shortened day keep the original budget',async t=>{
  const h=await setup(t);
  assert.equal(await h.load(),null);
  const ref=await h.create(spec({lessons:[]}));
  assert.equal((await h.load()).state,'planning');
  await h.plans.command('ua',{action:'edit',plan:ref,program:spec()});
  const a=await h.load();
  assert.equal(a.state,'active'); assert.equal(a.budget.minutes,30);
  assert.deepEqual(a.program.lessons.map(x=>x.date),['2026-12-23','2026-12-25','2026-12-28']);
  const checkpoint={mode:'comfort',minutes:10,stage:'practice',resume:'bookmark 7'};
  await h.plans.command('ua',{action:'checkpoint',plan:snapshot(a),lesson_id:a.next.id,checkpoint});
  const b=await h.load();
  assert.equal(b.budget.minutes,10);assert.equal(b.checkpoint.resume,'bookmark 7');
  assert.equal(b.program.minutes,30);
  assert.equal(b.log.length,0);
  await h.finish(b,outcome({minutes:10,mode:'comfort'}));
  const c=await h.load();
  assert.equal(c.next.id,'s2');assert.equal(c.checkpoint,null);assert.equal(c.budget.minutes,30);
  assert.equal(c.log[0].target_pct,95);
});
test('an assistant proposes only, a learner edits, another permitted assistant continues',async t=>{
  const h=await setup(t), p=h.plans;
  await assert.rejects(p.offer('ua','a','program',{program:spec()}),{code:'PLAN_ACCESS_REQUIRED'});
  await h.access('a');
  const first=await p.offer('ua','a','program',{program:spec()});
  const retry=await p.offer('ua','a','program',{program:spec()});
  assert.equal(retry.id,first.id);assert.equal(retry.reused,true);
  assert.equal(await h.load(),null);
  assert.equal((await p.dashboard('ub')).offers.length,0);
  await assert.rejects(p.dashboard('ub',{offer:first.id}),{code:'OFFER_UNAVAILABLE'});
  const preview=(await p.dashboard('ua',{offer:first.id})).offer;
  const revised=M.spec(preview.payload.program);revised.goal='Edited by learner';
  const ref=(await p.command('ua',{action:'create',program:revised,offer:first.id,current:null})).plan;
  assert.equal((await p.readForAssistant('ua','a')).plan.program.goal,'Edited by learner');
  const input={expected:ref,lesson_id:'s1',result:outcome()};
  const saved=await p.offer('ua','a','result',input);
  assert.equal((await h.load()).log.length,0);
  await p.command('ua',{action:'finish',plan:ref,lesson_id:'s1',result:outcome({advice:'Confirmed advice'}),offer:saved.id});
  await assert.rejects(p.offer('ua','a','result',input),{code:'PLAN_STALE'});
  for(const conn of ['a2','b','c','e'])await assert.rejects(p.readForAssistant('ua',conn),{code:'PLAN_ACCESS_REQUIRED'});
  await h.access('b');
  const v=(await p.readForAssistant('ua','b')).plan;
  assert.equal(v.next.id,'s2');assert.equal(v.log[0].advice,'Confirmed advice');
  assert.equal(v.log[0].from,'ChatGPT');
  await h.access('a',false);
  await assert.rejects(p.readForAssistant('ua','a'),{code:'PLAN_ACCESS_REQUIRED'});
  assert.equal((await p.readForAssistant('ua','b')).plan.next.id,'s2');
  assert.equal((await h.profile.read({user_id:'ua',connection_id:'b'},{section:'catalog'},'https://example.org')).ok,false);
});
test('reject, revoke, grant rotation and expiration invalidate drafts', async t=>{
  const h=await setup(t),p=h.plans;
  await h.access('a');
  const propose=()=>p.offer('ua','a','program',{program:spec()});
  const f=await propose();
  await p.command('ua',{action:'reject',offer:f.id});
  assert.equal((await p.dashboard('ua')).offers.length,0);
  await propose();
  await h.access('a',true,{words:true});
  assert.equal((await h.all('SELECT * FROM learning_plan_offers')).length,0);
  await propose();await h.access('a',false);
  assert.equal((await h.all('SELECT * FROM learning_plan_offers')).length,0);
  await h.access('a');
  const expired=await propose();
  h.advance(7*day);
  await assert.rejects(p.command('ua',{action:'create',current:null,program:spec(),offer:expired.id}),{code:'OFFER_UNAVAILABLE'});
  const revoked=await propose();
  await h.run("UPDATE assistant_connections SET revoked_at='now' WHERE connection_id='a'");
  await assert.rejects(p.dashboard('ua',{offer:revoked.id}),{code:'OFFER_UNAVAILABLE'});
  assert.equal((await h.all('SELECT * FROM learning_plan_offers')).length,0);
  await h.access('b');h.advance(400*day);
  assert.ok(await p.readForAssistant('ua','b'),'access has no end date');
  await h.run("UPDATE assistant_study_access SET expires_ms=1 WHERE connection_id='b'");
  await assert.rejects(p.readForAssistant('ua','b'),{code:'PLAN_ACCESS_REQUIRED'});
});
test('stale draft, concurrent submissions, completed rows, undo and bounded schedule movement',async t=>{
  const h=await setup(t),p=h.plans;
  await h.access();
  const ref=await h.create();
  const draft=await p.offer('ua','a','result',{expected:ref,lesson_id:'s1',result:outcome()});
  const a=await h.load();
  const race=await Promise.allSettled([h.finish(a),h.finish(a)]);
  assert.equal(race.filter(x=>x.status==='fulfilled').length,1);
  assert.equal(race.find(x=>x.status==='rejected').reason.code,'PLAN_STALE');
  const v=await h.load();
  assert.equal(v.log.length,1);
  assert.equal((await p.dashboard('ua',{offer:draft.id})).offer.stale,true);
  await assert.rejects(p.command('ua',{action:'finish',plan:snapshot(v),lesson_id:'s2',result:outcome(),offer:draft.id}),{code:'PLAN_STALE'});
  await assert.rejects(p.command('ua',{action:'edit',plan:snapshot(v),program:spec({lessons:[]})}),{code:'HISTORY_PROTECTED'});
  const invalid=spec(); invalid.lessons[0].title='different';
  await assert.rejects(p.command('ua',{action:'edit',plan:snapshot(v),program:invalid}),{code:'HISTORY_PROTECTED'});
  await p.command('ua',{action:'schedule',plan:snapshot(v),start:'2027-01-01',weekdays:[1]});
  const shifted=await h.load();
  assert.deepEqual(shifted.program.lessons.map(x=>x.date),['2026-12-23','2027-01-04','2027-01-11']);
  await assert.rejects(p.command('ua',{action:'undo',plan:snapshot(shifted),lesson_id:'s2'}),{code:'WRONG_LESSON'});
  await p.command('ua',{action:'undo',plan:snapshot(shifted),lesson_id:'s1'});
  assert.equal((await h.load()).next.id,'s1');
});
test('revising remaining lessons keeps the completed program and never makes an unapproved edit',async t=>{
  const h=await setup(t),p=h.plans;
  await h.create();await h.access();
  await h.finish(await h.load());
  const after=await h.load();
  const v=spec({start:'2027-01-02'});v.lessons=v.lessons.slice(0,1);v.lessons[0].title='New remaining step';
  const staged=await p.offer('ua','a','program',{expected:snapshot(after),replace_remaining:true,program:v});
  const proposal=(await p.dashboard('ua',{offer:staged.id})).offer;
  assert.equal((await h.load()).next.title,'Step 2');
  const updated=proposal.payload.program;
  assert.equal(updated.lessons[0].date,'2026-12-23');
  await p.command('ua',{action:'edit',plan:snapshot(after),program:M.spec(updated),next_start:updated.lessons[1].date,offer:staged.id});
  const finished=await h.load();
  assert.equal(finished.log.length,1);
  assert.equal(finished.next.title,'New remaining step');
  assert.equal(finished.next.date,'2027-01-04');
});
test('pause and switch hide inactive goals, history survives, delete and account cascade are scoped',async t=>{
  const h=await setup(t),p=h.plans;
  const a=await h.create();await h.access();await h.access('c');
  const other=await h.create(spec({goal:'Other'}),null,'ub');
  const b=await h.create(spec({goal:'Second'}),a);
  await assert.rejects(p.command('ub',{action:'remove',plan:b,confirm:b.id}),{code:'PLAN_NOT_FOUND'});
  assert.equal((await p.readForAssistant('ua','a')).plan.id,b.id);
  const v=(await p.dashboard('ua',{inspect:a.id})).plan;
  assert.equal(v.state,'paused');
  await p.command('ua',{action:'resume',current:b,plan:snapshot(v)});
  const old=await h.load();
  assert.equal(old.id,a.id);
  await h.finish(old);
  const f=await h.load();await p.command('ua',{action:'pause',plan:snapshot(f)});
  assert.equal((await p.readForAssistant('ua','a')).plan,null);
  const archived=(await p.dashboard('ua',{inspect:a.id})).plan;
  assert.equal(archived.log.length,1);
  await assert.rejects(p.command('ua',{action:'remove',plan:snapshot(archived),confirm:b.id}),{code:'CONFIRM_REMOVE'});
  await p.command('ua',{action:'remove',plan:snapshot(archived),confirm:a.id});
  assert.equal((await h.all("SELECT * FROM learning_plan_results WHERE user_id='ua'")).length,0);
  await h.run("DELETE FROM users WHERE id='ua'");
  assert.equal((await h.all("SELECT * FROM learning_plans WHERE user_id='ua'")).length,0);
  assert.equal((await h.load('ub')).id,other.id);
  assert.deepEqual(await h.all('PRAGMA foreign_key_check'),[]);
});

test('opaque Studio references cannot cross users or reopen archived materials',async t=>{
  const h=await setup(t);
  const {reference,resolve}=require('../assistant/planMaterial');
  const key='fixture-with-details',alias=reference('ua',key);
  for(const id of ['ua','ub']){
    await h.run("INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES(?,?,'2026-12-23',?)",
      [id,key,JSON.stringify({texts:[{text_key:key,title:'Fixture'}]})]);
  }
  assert.match(alias,/^plan:pm_[a-f0-9]{32}$/);
  assert.equal(await resolve(h.db,'ub',alias),null);
  assert.equal((await resolve(h.db,'ua',alias)).key,key);
  assert.notEqual(reference('ub',key),alias);
  await h.run("UPDATE learner_artifacts SET payload_json=json_set(payload_json,'$.texts[0].is_archived',1) WHERE user_id='ua'");
  assert.equal(await resolve(h.db,'ua',alias),null);
  assert.equal((await resolve(h.db,'ub',reference('ub',key))).key,key);
});
test('scheduled expiry removes only proposed changes, even without another plan write',async t=>{
  const h=await setup(t);await h.access();await h.create();
  await h.plans.offer('ua','a','program',{program:spec()});
  h.advance(7*day);
  assert.equal((await h.plans.purgeExpired()).changes,1);
  assert.equal((await h.load()).revision,1);
});

test('a rollback in a concurrent transaction must not roll back the learner revoking plan access',async t=>{
  const h=await setup(t);
  await h.access();
  const ref=await h.create();
  await h.plans.offer('ua','a','result',{expected:ref,lesson_id:'s1',result:outcome()});
  const {withTxnLock}=require('../db/txnLock');
  let revoke;
  await withTxnLock(async()=>{
    await h.run('BEGIN IMMEDIATE');
    revoke=h.access('a',false);
    await new Promise(r=>setImmediate(r));
    await h.run('ROLLBACK');
  });
  await revoke;
  await assert.rejects(h.plans.readForAssistant('ua','a'),{code:'PLAN_ACCESS_REQUIRED'});
  assert.equal((await h.all('SELECT * FROM learning_plan_offers')).length,0);
  assert.equal((await h.load()).revision,1);
});

test('a recovered SQLite snapshot retains approved history, checkpoints and isolated pending proposals',async t=>{
  const h=await setup(t);
  const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),sqlite=require('sqlite3');
  const {dbAll}=require('../db/newsRepo');
  const {createLearningPlans}=require('../assistant/learningPlans');
  await h.create();await h.access('a');await h.access('b');
  await h.finish(await h.load());
  const v=await h.load();
  const saved=await h.plans.command('ua',{action:'checkpoint',plan:snapshot(v),lesson_id:v.next.id,
    checkpoint:{stage:'check',resume:'Saved point',minutes:10,mode:'comfort'}});
  const offered=await h.plans.offer('ua','a','result',{expected:saved.plan,lesson_id:v.next.id,result:outcome({summary:'Draft only'})});
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-plan-restore-'));
  const file=path.join(dir,'snapshot.db');
  await h.run('VACUUM INTO ?',[file]);
  const copy=new sqlite.Database(file,sqlite.OPEN_READONLY);
  t.after(async()=>{
    await new Promise(r=>copy.close(r));
    fs.unlinkSync(file);fs.rmdirSync(dir);
  });
  assert.deepEqual(await dbAll(copy,'PRAGMA integrity_check',[]),[{integrity_check:'ok'}]);
  assert.deepEqual(await dbAll(copy,'PRAGMA foreign_key_check',[]),[]);
  const restored=createLearningPlans({db:copy,now:h.now});
  const {plan}=await restored.readForAssistant('ua','b');
  assert.equal(plan.next.id,'s2');
  assert.equal(plan.log.length,1);
  assert.equal(plan.checkpoint.resume,'Saved point');
  assert.equal(plan.budget.minutes,10);
  assert.equal(plan.log[0].summary,'Observation');
  assert.equal((await restored.dashboard('ua',{offer:offered.id})).offer.payload.result.summary,'Draft only');
  assert.equal((await restored.dashboard('ub')).plan,null);
  await assert.rejects(restored.readForAssistant('ua','a2'),{code:'PLAN_ACCESS_REQUIRED'});
});
