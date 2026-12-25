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
  const save=async (stage,id=lesson.id)=>{h.advance(60000);await h.confirm(await h.call('propose_learning_result',{result:{summary:'Урок',
    ready_lesson:{id,stage},topics:lesson.grammar.map(id=>({id,status:'ok'}))}}));};
  await save(3);
  let r=await h.call('read_learning_plan',{minutes:10});
  assert.deepEqual(r.session.offer.start.arguments,{offset:4});
  assert.equal(r.session.offer.level_unknown,undefined);
  assert.ok(r.session.offer.today.until_offset>=4);
  assert.equal((await h.call('read_learning_plan',{offset:4})).lesson.lesson_id,lesson.id);
  assert.equal(r.session.warm_up,undefined);
  await save(lesson.stages.length);
  r=await h.call('read_learning_plan');
  assert.equal(r.session.offer.kind,'lesson');assert.notEqual(r.session.offer.id,lesson.id);
  for(const l of Lessons.lessons)if(l!==lesson)await save(l.stages.length,l.id);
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

test('the site offers the same next step without any connection permission',async t=>{
  const h=await world(t);
  const today=createToday({studyProfile:h.profile});
  const site=async(user='ua',extra={})=>{const {plan,journal}=await h.plans.ownerState(user);return today.site({user,plan,memory:memory(plan,journal,h.now()),...extra});};
  let r=await site();
  assert.equal(r.warm_up,null);assert.equal(r.last,null);
  assert.deepEqual([r.items[0].kind,r.items[0].level_unknown],['lesson',true]);
  await h.read('ua','k1','Письмо',12);await h.read('ub','k3','Чужое',9);await h.read('ua','k2','Книга',3,{corpus:true});await h.read('ua','k4','Готово',9,{finished:true});
  r=await site();
  assert.deepEqual([r.items[0].kind,r.items[0].title,r.items[0].line,r.items[0].rows],['text','Письмо',12,40]);
  assert.match(r.items[0].link,/^\/library\.html\?open=/);
  // The start screens of the Room and the Studio do not read the library.
  assert.equal((await site('ua',{brief:true})).items[0].kind,'lesson');
  await h.create();
  assert.deepEqual((await site()).items.map(x=>x.kind),['step','text','lesson']);
  h.cloud(null);
  assert.deepEqual((await site()).items.map(x=>x.kind),['step','lesson','topic']);
});

test('a session without a chat is recorded with server facts and card answers of the site',async t=>{
  const h=await world(t);
  const log=(id,key,grade,extra={})=>h.run('INSERT INTO review_log(user_id,id,item_key,kind,reviewed_at,grade,source,channel,meta_json) VALUES(?,?,?,?,?,?,?,?,?)',
    [extra.user||'ua',id,key,extra.kind||'review',new Date(h.now()+(extra.after||0)).toISOString(),grade,extra.source||'room-due-queue','read:mc',JSON.stringify(extra.meta||{})]);
  const facts=createSessionFacts({db:h.db,studyProfile:h.profile,now:h.now,display:async k=>({w1:'סֵפֶר',w2:'בַּיִת',w3:'עִיר',w4:'זָר'})[k]||'at'});
  await log('r1','w1',1);await log('r2','w1',3,{after:5});
  await log('r3','w2',2);await log('r4','w3',3);await log('r5','',null,{kind:'annul',meta:{annul_of:'r4'},after:9});
  await log('r6','w4',3,{user:'ub'});await log('r7','at1:x',3);await log('r8','w4',3,{source:'agent:chat'});
  assert.deepEqual((await facts('ua')).words,{recalled:['סֵפֶר'],again:['בַּיִת']});
  const plans=createLearningPlans({db:h.db,now:h.now,sessionFacts:facts});
  const entry={summary:'Тренировка темы',topics:[{id:FUTURE,status:'ok'}]};
  assert.equal((await plans.command('ua',{action:'record',entry,facts:true})).ok,true);
  const [own]=(await plans.dashboard('ua')).journal;
  assert.equal(own.from,'');assert.deepEqual(own.facts.words.again,['בַּיִת']);
  // The browser cannot send facts of its own, and an unknown draft is refused.
  await assert.rejects(plans.command('ua',{action:'record',entry:{...entry,facts:{}}}),{code:'BAD_PLAN_INPUT'});
  await plans.command('ua',{action:'record',entry,facts:{words:{}}});
  assert.equal((await plans.dashboard('ua')).journal.filter(x=>x.facts).length,1);
  await assert.rejects(plans.command('ua',{action:'record',entry,offer:'lo_'+'0'.repeat(32)}),{code:'OFFER_UNAVAILABLE'});
});

test('a word that failed last time brings the words written like it, and a slow dictionary does not hold the session',async()=>{
  const last={summary:'x',facts:{words:{recalled:[],again:['סֵפֶר','בַּיִת']}},topics:[{id:'t',title:'t',status:'again',mistake:'спутал סַפָּר и סֵפֶר'}]};
  const asked=[];
  const forms={ספר:[{lemma:'סֵפֶר',meaning:'книга',reading:'סֵפֶר'},{lemma:'סַפָּר',meaning:'парикмахер',reading:'סַפָּר'}],בית:[{lemma:'בַּיִת',meaning:'дом',reading:'בַּיִת'}]};
  const compose=(spokenForms,l=last)=>createToday({spokenForms}).compose({principal:{},base:'https://x.test',view:null,minutes:20,memory:{last:l,lessons:{done:[],open:null}}});
  const s=await compose(async w=>{asked.push(w);return {ok:true,families:forms[w]};});
  assert.deepEqual(asked,['ספר','בית']);
  assert.deepEqual(s.look_alikes.map(x=>[x.written,x.words.map(w=>w.meaning)]),[['ספר',['книга','парикмахер']]]);
  assert.match(s.instruction,/look_alikes/);
  assert.equal((await compose(async()=>{throw Error('x');})).look_alikes,undefined);
  assert.equal((await compose(()=>new Promise(()=>{}))).look_alikes,undefined);
  assert.equal((await compose(async()=>assert.fail('nothing to ask'),null)).look_alikes,undefined);
});

test('a summary waits for the learner through a reconnect, a revoked access and the next session',async t=>{
  const h=await world(t);await h.access('a',true);
  const first=await h.call('propose_learning_result',{result:h.result});
  h.advance(24*3600000);
  // Tomorrow's summary is another session. A quick correction of it is not.
  await h.call('propose_learning_result',{result:{summary:'Второй день'}});
  h.advance(60000);
  await h.call('propose_learning_result',{result:{summary:'Второй день, точнее'}});
  assert.deepEqual((await h.plans.dashboard('ua')).offers.map(x=>x.title),['Второй день, точнее','Разобрали итпаэль']);
  await h.access('a',true,{words:true});
  await h.run("UPDATE assistant_connections SET revoked_at='now' WHERE connection_id='a'");
  h.advance(8*24*3600000);
  assert.equal((await h.plans.dashboard('ua')).offers.length,2);
  // Another assistant learns that a summary waits, not what it says.
  await h.access('b',true);
  const seen=await h.call('read_learning_plan',{},'b');
  assert.match(seen.session.unconfirmed.review_url,/\/plan\/\?offer=lo_/);
  assert.doesNotMatch(JSON.stringify(seen.session.unconfirmed),/Второй|итпаэль/);
  assert.equal((await h.plans.ownerState('ua')).waiting.id,seen.session.unconfirmed.review_url.split('offer=')[1]);
  assert.equal((await h.plans.ownerState('ub')).waiting,null);
  await h.confirm(first);
  assert.equal((await h.call('read_learning_plan',{},'b')).session.warm_up.start.arguments.id,FUTURE);
  await h.plans.command('ua',{action:'reject',offer:(await h.plans.dashboard('ua')).offers[0].id});
  assert.equal((await h.call('read_learning_plan',{},'b')).session.unconfirmed,undefined);
  // Kept for a month, then removed.
  const last=await h.call('propose_learning_result',{result:{summary:'Старый'}},'b');
  h.advance(31*24*3600000);
  await assert.rejects(h.confirm(last),{code:'OFFER_UNAVAILABLE'});
});

test('a bookmark does not spoil the summary of a plan step, and a passed step still leaves a journal entry',async t=>{
  const h=await world(t);await h.access('a',true);
  const expected=await h.create(spec());
  const step=await h.call('propose_learning_result',{expected,lesson_id:'s1',result:{...h.result,minutes:18}});
  const id=step.review_url.split('offer=')[1];
  await h.plans.command('ua',{action:'checkpoint',plan:expected,lesson_id:'s1',checkpoint:{stage:'practice',minutes:10,mode:'balanced',resume:'Стр. 2'}});
  const board=await h.plans.dashboard('ua',{offer:id});
  assert.equal(board.offer.stale,false);assert.equal(board.offers[0].stale,false);assert.equal(board.offer.payload.step_uid,undefined);
  const now={id:board.plan.id,revision:board.plan.revision};
  // A second summary of the same step replaces the first one.
  const again=await h.call('propose_learning_result',{expected:now,lesson_id:'s1',result:{...h.result,summary:'Точнее',minutes:20}});
  assert.equal((await h.plans.dashboard('ua')).offers.length,1);
  await h.plans.command('ua',{action:'finish',plan:now,lesson_id:'s1',result:outcome()});
  const late=again.review_url.split('offer=')[1],after=await h.plans.dashboard('ua',{offer:late});
  assert.equal(after.offer.stale,true);
  await assert.rejects(h.plans.command('ua',{action:'finish',offer:late,plan:{id:after.plan.id,revision:after.plan.revision},lesson_id:'s2',result:outcome()}),{code:'PLAN_STALE'});
  await h.confirm(again);
  const end=await h.plans.dashboard('ua');
  assert.equal(end.journal[0].summary,'Точнее');assert.equal(end.plan.log.length,1);assert.equal(end.offers.length,0);
});

test('the draft rules are reversible',async t=>{
  const h=await setup(t);
  const list=async()=>(await h.all("SELECT name,sql FROM sqlite_master WHERE type='trigger' AND name LIKE 'learning_plan_offer%' ORDER BY name")).map(x=>x.sql);
  const now=await list();
  await h.exec(mig('down/150_result_drafts_outlive_access'));
  assert.ok((await list()).every(x=>!/program/.test(x)));
  await h.exec(mig('150_result_drafts_outlive_access'));
  assert.deepEqual(await list(),now);
});

test('every reply that starts a session says what to do when the learner leaves',async()=>{
  const {CLOSING,FIRST_ERROR}=require('../assistant/mentorGuide');
  const Grammar=require('../assistant/grammarTopics'),{createToday,lessonStage}=require('../assistant/todaySession');
  const {createVideoExcerpts}=require('../assistant/videoExcerpts');
  const clip={slug:'media-a',work:'w1',snapshot:'a'.repeat(64),title:'x',creator:'y',from:1,to:2,start:1000,end:9000,words:20,speed:90,common:80};
  const said=[Grammar.read({id:FUTURE}),Grammar.read({id:'grammar:hebrew.binyan.piel#regular'}),lessonStage(1,'bet'),
    await createToday({}).compose({principal:{},base:'https://site.test',view:null}),
    await createVideoExcerpts(async()=>({ok:true,total:1,items:[clip]})).tool({minutes:10},'https://site.test')].map(x=>x.instruction);
  assert.ok(said.every(x=>x.includes(CLOSING)));
  assert.ok(said.slice(0,3).every(x=>x.includes(FIRST_ERROR)));
});
