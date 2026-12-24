'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {setup,spec,outcome,mig}=require('./helpers/learningPlanFixture.cjs');
const {createPlanTools}=require('../assistant/planTools');
const {createToday}=require('../assistant/todaySession');
const {createLearningPlans}=require('../assistant/learningPlans');
const {createSessionFacts,memory}=require('../assistant/studyJournal');
const Lessons=require('../assistant/mentorLessons');
const M=require('../assistant/planModel');
const base='https://example.org',DAY=86400000;
const FUTURE='grammar:hebrew.binyan.hitpael';
const lesson=Lessons.lessons[0];

async function world(t){
  const h=await setup(t);
  const plans=createLearningPlans({db:h.db,now:h.now,sessionFacts:createSessionFacts({db:h.db,studyProfile:h.profile,now:h.now})});
  const tools=createPlanTools({plans,recommendations:{},today:createToday({studyProfile:h.profile}),now:h.now});
  const call=(name,args={},id='a',user='ua')=>tools.call({user_id:user,connection_id:id,scope:'orders'},name,args,base);
  const iso=()=>new Date(h.now()).toISOString();
  const read=async(user,key,title,line,{finished=false,corpus=false}={})=>{
    const payload={texts:[{text_key:key,title,source_meta:corpus?{corpus:{id:1}}:{},progress:{last_row_idx:line-1,updated_at:iso(),finished_at:finished?iso():null},rows:[]}]};
    await h.run(`INSERT INTO learner_artifacts(user_id,kind,artifact_key,payload_json,updated_at,ingested_at) VALUES(?,'text_bundle',?,?,?,?)
      ON CONFLICT DO UPDATE SET payload_json=excluded.payload_json,ingested_at=excluded.ingested_at`,[user,key,JSON.stringify(payload),iso(),iso()]);
    await h.run(`INSERT INTO learner_artifact_meta(user_id,kind,artifact_key,title,rows_count) VALUES(?,'text_bundle',?,?,40) ON CONFLICT DO NOTHING`,[user,key,title]);
  };
  const words=(id,user,list)=>h.run('INSERT INTO assistant_word_reviews(id,user_id,connection_id,created_ms,tasks_json,results_json) VALUES(?,?,?,?,?,?)',
    [id,user,user==='ua'?'a':'c',h.now(),JSON.stringify(list.map(x=>({he:x[0],shown:x[0]}))),JSON.stringify(Object.fromEntries(list.map((x,i)=>[i+1,{recorded:true,...x[1]}])))]);
  const result={summary:'Разобрали итпаэль',next_step:'Диалог на почте',topics:[{id:FUTURE,status:'again',mistake:'забывает удвоение'}]};
  const confirm=async(offer,extra={})=>{
    const {payload}=(await plans.dashboard('ua',{offer:offer.review_url.split('offer=')[1]})).offer;
    const x=payload.result;
    return plans.command('ua',{action:'record',offer:offer.review_url.split('offer=')[1],facts:true,
      entry:{...x,...(x.topics?{topics:x.topics.map(({id,status,mistake})=>({id,status,...(mistake?{mistake}:{})}))}:{}),
        ...(x.ready_lesson?{ready_lesson:{id:x.ready_lesson.id,stage:x.ready_lesson.stage}}:{}),...extra}});
  };
  return {...h,plans,call,read,words,result,confirm};
}

test('the migration is reversible',async t=>{
  const h=await setup(t);
  await h.exec(mig('down/148_learning_journal'));
  assert.equal((await h.all("SELECT name FROM sqlite_master WHERE name='learning_journal'")).length,0);
  await h.exec(mig('148_learning_journal'));
});

test('without a plan a session is drafted with server facts, confirmed once and continued by another assistant',async t=>{
  const h=await world(t);
  await h.access('a',true);
  await h.read('ua','k1','Письмо',12);await h.read('ua','k2','Книга',3,{corpus:true});await h.read('ub','k3','Чужое',9);
  await h.words('wr_1','ua',[['סֵפֶר',{correct:true}],['לָקוֹחַ',{correct:false}],['תַּחֲנָה',{correct:true,hint:true}],['בַּיִת',{correct:true,undone:true}]]);
  await h.words('wr_2','ub',[['זָר',{correct:true}]]);
  const draft=await h.call('propose_learning_result',{result:h.result});
  assert.equal(draft.status,'pending');
  // The chat gets a link. Personal facts are shown to the learner first.
  assert.doesNotMatch(JSON.stringify(draft),/Письмо|סֵפֶר/);
  assert.equal((await h.call('read_learning_plan')).session.last_session,undefined);
  const offer=(await h.plans.dashboard('ua')).offers[0];
  assert.equal(offer.stale,false);
  const {facts}=(await h.plans.dashboard('ua',{offer:offer.id})).offer.payload;
  assert.deepEqual(facts.words,{recalled:['סֵפֶר'],again:['לָקוֹחַ','תַּחֲנָה']});
  assert.deepEqual(facts.materials.map(x=>[x.title,x.line,x.rows,!!x.link]).sort(),[['Книга',3,40,false],['Письмо',12,40,true]]);
  h.advance(60000);
  assert.equal((await h.confirm(draft)).ok,true);
  await assert.rejects(h.confirm(draft),{code:'OFFER_UNAVAILABLE'});
  // Another assistant sees nothing before its own permission.
  assert.equal((await h.call('read_learning_plan',{},'b')).session.last_session,undefined);
  await h.access('b',true);
  const r=await h.call('read_learning_plan',{minutes:20},'b');
  assert.equal(r.session.last_session.next_step,'Диалог на почте');
  assert.deepEqual(r.session.last_session.facts.words.again,['לָקוֹחַ','תַּחֲנָה']);
  assert.match(JSON.stringify(r.session.last_session.facts.materials),/https:\/\/example\.org\/library\.html\?open=/);
  assert.equal(r.session.warm_up.start.arguments.id,FUTURE);
  assert.equal(r.session.warm_up.mistake,'забывает удвоение');
  const log=await h.call('read_learning_plan',{view:'results'},'b');
  assert.equal(log.other_sessions.length,1);assert.equal(log.next_offset,null);
  // Another account has neither the entry nor the right to remove it.
  const id=(await h.plans.dashboard('ua')).journal[0].id;
  assert.equal((await h.plans.dashboard('ub')).journal.length,0);
  await assert.rejects(h.plans.command('ub',{action:'forget',entry:id}),{code:'ENTRY_NOT_FOUND'});
  // The next summary starts after this one and knows the previous line.
  h.advance(3600000);
  await h.read('ua','k1','Письмо',20);
  await h.call('propose_learning_result',{result:h.result});
  const second=(await h.plans.dashboard('ua',{offer:(await h.plans.dashboard('ua')).offers[0].id})).offer.payload.facts;
  assert.deepEqual(second.materials.map(x=>[x.title,x.from_line,x.line]),[['Письмо',12,20]]);
  assert.equal(second.words,undefined);
  await h.plans.command('ua',{action:'forget',entry:id});
  assert.equal((await h.call('read_learning_plan',{},'b')).session.last_session,undefined);
});

test('the learner decides about facts and topics, and a browser cannot supply facts',async t=>{
  const h=await world(t);await h.access('a',true);
  await h.read('ua','k1','Письмо',12);
  const draft=await h.call('propose_learning_result',{result:h.result});
  const offer=draft.review_url.split('offer=')[1];
  await assert.rejects(h.plans.command('ua',{action:'record',offer,entry:{summary:'x',facts:{words:{}}}}),{code:'BAD_PLAN_INPUT'});
  await assert.rejects(h.plans.command('ua',{action:'record',entry:{summary:'x'}}),{code:'OFFER_UNAVAILABLE'});
  await assert.rejects(h.plans.command('ua',{action:'finish',offer,plan:null,lesson_id:'s1',result:outcome()}),{code:'OFFER_MISMATCH'});
  await h.plans.command('ua',{action:'record',offer,facts:false,entry:{summary:'Коротко'}});
  const [entry]=(await h.plans.dashboard('ua')).journal;
  assert.equal(entry.facts,undefined);assert.equal(entry.topics,undefined);assert.equal(entry.minutes,undefined);assert.equal(entry.mode,undefined);
  // Facts need the current cloud consent.
  h.cloud(null);await h.read('ua','k9','Скрытое',5);
  const next=await h.call('propose_learning_result',{result:h.result});
  assert.equal((await h.plans.dashboard('ua',{offer:next.review_url.split('offer=')[1]})).offer.payload.facts,undefined);
});

test('a corrected summary replaces the draft, a repeated call reuses it',async t=>{
  const h=await world(t);await h.access('a',true);
  const one=await h.call('propose_learning_result',{result:h.result});
  const same=await h.call('propose_learning_result',{result:h.result});
  assert.equal(same.review_url,one.review_url);assert.equal(same.reused,true);
  await h.call('propose_learning_result',{result:{...h.result,summary:'Иначе'}});
  assert.deepEqual((await h.plans.dashboard('ua')).offers.map(x=>x.title),['Иначе']);
});

test('a plan lesson keeps its topics and facts, a session beside the plan does not complete it',async t=>{
  const h=await world(t);await h.access('a',true);
  const expected=await h.create(spec());
  await h.words('wr_1','ua',[['סֵפֶר',{correct:true}]]);
  // Without minutes the plan would lie about time.
  assert.equal((await h.call('propose_learning_result',{expected,lesson_id:'s1',result:h.result})).field,'minutes');
  const step=await h.call('propose_learning_result',{expected,lesson_id:'s1',result:{...h.result,minutes:18}});
  const id=step.review_url.split('offer=')[1];
  await assert.rejects(h.plans.command('ua',{action:'record',offer:id,entry:{summary:'x'}}),{code:'OFFER_MISMATCH'});
  await h.plans.command('ua',{action:'finish',offer:id,plan:expected,lesson_id:'s1',facts:true,result:outcome({topics:h.result.topics})});
  let r=await h.call('read_learning_plan');
  assert.equal(r.completed,1);
  assert.deepEqual(r.last.facts.words.recalled,['סֵפֶר']);
  assert.equal(r.session.warm_up.start.arguments.id,FUTURE);
  assert.equal(r.session.offer.kind,'plan_step');
  h.advance(1000);
  await h.confirm(await h.call('propose_learning_result',{result:{summary:'Свободный разговор'}}));
  r=await h.call('read_learning_plan');
  assert.equal(r.completed,1);
  assert.equal(r.session.last_session.summary,'Свободный разговор');
});

test('an unfinished ready lesson continues from the next stage, a finished one gives way to a new topic',async t=>{
  const h=await world(t);await h.access('a',true);
  const save=async stage=>{h.advance(60000);await h.confirm(await h.call('propose_learning_result',{result:{summary:'Урок',
    ready_lesson:{id:lesson.id,stage},topics:lesson.grammar.map(id=>({id,status:'ok'}))}}));};
  await save(3);
  let r=await h.call('read_learning_plan',{minutes:10});
  assert.deepEqual(r.session.offer.start.arguments,{offset:4});
  assert.equal(r.session.offer.level_unknown,undefined);
  assert.ok(r.session.offer.today.until_offset>=4);
  assert.equal((await h.call('read_learning_plan',{offset:4})).lesson.lesson_id,lesson.id);
  assert.equal(r.session.warm_up,undefined);
  await save(lesson.stages.length);
  r=await h.call('read_learning_plan');
  assert.equal(r.session.offer.kind,'grammar_topic');
  assert.ok(Lessons.topics.has(r.session.offer.id)&&!lesson.grammar.includes(r.session.offer.id));
});

test('a topic returns after a mistake, then after a week, then after a month',()=>{
  const at=Date.parse('2026-12-01T10:00:00Z');
  const row=(days,status,mistake)=>({at:new Date(at+days*DAY).toISOString(),summary:'x',topics:[{id:FUTURE,title:'Т',status,...(mistake?{mistake}:{})}]});
  const warm=(rows,days)=>memory(null,rows,at+days*DAY).warm_up;
  assert.ok(warm([row(0,'again','корень')],0));
  assert.equal(warm([row(0,'again','корень'),row(1,'ok')],3),null);
  assert.equal(warm([row(0,'again','корень'),row(1,'ok')],9).mistake,'корень');
  assert.equal(warm([row(1,'ok'),row(9,'ok')],20),null);
  assert.ok(warm([row(1,'ok'),row(9,'ok')],40));
});

test('only known topics, statuses and lesson stages are accepted',()=>{
  for(const bad of [{topics:[{id:'grammar:hebrew.unknown',status:'ok'}]},{topics:[{id:FUTURE,status:'100%'}]},{topics:[{id:FUTURE,status:'ok'},{id:FUTURE,status:'again'}]},
    {ready_lesson:{id:'none',stage:1}},{ready_lesson:{id:lesson.id,stage:99}},{score:5}])
    assert.throws(()=>M.entry({summary:'x',...bad}),{code:'BAD_PLAN_INPUT'});
});
