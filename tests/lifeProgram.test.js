'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Life=require('../assistant/lifeProgram');
const Course=require('../assistant/grammarCourse');
const {chapters}=require('../assistant/grammarChapters');
const Audio=require('../assistant/grammarAudio');
const Core=require('../public/plan/program.js');
const M=require('../assistant/planModel');
const {createPlanTools}=require('../assistant/planTools');
const {createToday}=require('../assistant/todaySession');
const {createLearningPlans}=require('../assistant/learningPlans');
const {setup}=require('./helpers/learningPlanFixture.cjs');
const base='https://linguistpro.kolosei.com',DAY=86400000,ALL=[0,1,2,3,4,5,6];
const made=(o={})=>Life.program({minutes:25,weekdays:ALL,long_days:[5,6],long_minutes:50,now:Date.parse('2026-12-23T05:00:00Z'),...o});
const strings=x=>typeof x==='string'?[x]:x&&typeof x==='object'?Object.values(x).flatMap(strings):[];

test('twelve themes of six days and five checks, in the approved order',()=>{
  assert.equal(Life.themes.length,12);assert.equal(Life.total,77);
  assert.deepEqual(Life.order.map(x=>x.kind==='check'?'C'+x.after:x.number),['C0',1,2,'C2',3,4,'C4',5,6,7,8,'C8',9,10,11,12,'C12']);
  for(const x of Life.order.filter(x=>x.kind==='theme')){
    assert.deepEqual(x.stages.map(s=>s.skill),['listening','speaking','writing','speaking','reading','speaking'],x.id);
    assert.deepEqual(x.stages.map(s=>s.id),['listen','speak','rule','study','read','free']);
    for(const s of x.stages){
      assert.ok(s.minutes>=20&&s.minutes<=30,x.id+' '+s.id+' '+s.minutes);
      const more=s.parts.filter(p=>p.extra).reduce((n,p)=>n+p.minutes,0);
      assert.ok(s.minutes+more>=33&&s.minutes+more<=60,x.id+' '+s.id+' long '+(s.minutes+more));
    }
  }
  for(const x of Life.order.filter(x=>x.kind==='check'))assert.equal(x.stages[0].parts.reduce((n,p)=>n+p.minutes,0)<=20,true);
});
test('every theme is complete and points at chapters that exist',()=>{
  for(const t of Life.themes){
    assert.deepEqual([t.phrases.length,t.drill.length,t.study.phrases.length,t.grammar.length],[10,4,4,2],t.id);
    for(const g of t.grammar)assert.ok(chapters.get(g.id)?.parts.some(p=>p.id===g.part),t.id+' '+g.id+'#'+g.part);
    if(t.lesson)assert.ok(Life.find(t.lesson),t.lesson);
    assert.equal(t.dialogue.q.length,3);assert.ok(t.dialogue.lines.length>=6);
    assert.equal(t.message.lines.length,t.message.ru.length);
  }
  for(const x of [...Life.themes,...Life.checks]){
    assert.equal(x.problem.lines.length,x.problem.ru.length,x.id);
    for(const s of [x.talk,x.study,x.twist].filter(s=>s?.task)){
      // Someone who is addressed as a man in the first line has a line for a woman too.
      assert.ok(s.sample.length>=s.follow_up.length&&s.sample.length<=s.follow_up.length+1,x.id+' answers');
      if(/אַתָּה|אוֹתְךָ|לְךָ/.test(s.opening.normalize('NFC')))assert.ok(s.opening_f,x.id+' '+s.opening);
      for(const q of s.follow_up)if(/ לְךָ|אַתָּה |אוֹתְךָ/.test(' '+q.m.normalize('NFC')))assert.notEqual(q.m,q.f,q.m);
    }
  }
});
test('Hebrew has vowel marks and one form of writing, and everything to hear is recorded',()=>{
  for(const s of strings([Life.themes.map(({video,...t})=>t),Life.checks]).filter(s=>/[א-ת]/.test(s))){
    assert.equal(s,s.normalize('NFC'),s);
    for(const w of s.match(/[\u0590-\u05ff]+/g))if((w.match(/[א-ת]/g)||[]).length>2)assert.match(w,/[\u05b0-\u05bc]/,w+' in '+s);
  }
  // Words for the search are written as in captions, without marks.
  for(const t of Life.themes){const w=Life.clipWords('life-'+t.id);assert.ok(w.length>=5&&w.length<=12&&new Set(w).size===w.length&&w.every(x=>/^[א-ת]{2,}$/.test(x)),t.id);}
  assert.equal(Life.clipWords('встреча'),null);
  assert.deepEqual(Life.texts().filter(t=>!Audio.url(t)),[]);
  const day=Life.page('life-get-there');
  const lines=day.stages[0].parts.find(p=>p.id==='dialogue').learner.listen;
  assert.ok(lines.every(x=>x.audio));
  assert.equal(day.stages[5].parts.find(p=>p.id==='twist').coach_only.audio.length,2);
  // A phrase is read in Russian letters as it is said.
  assert.match(Life.stage('life-meet-time',1).parts.find(p=>p.id==='phrases').learner.phrases[1].translit,/[а-я]/);
});
test('the site address of a day survives and nothing else gets in',()=>{
  for(const l of made().lessons)assert.equal(M.materialLink(l.link),l.link);
  assert.equal(M.materialLink(base+'/plan/?day=2&ready=life-choose&lang=he'),'/plan/?ready=life-choose&day=2');
  for(const bad of ['/plan/?ready=life-choose&day=0','/plan/?ready=life-choose&day=77','/plan/?day=2'])
    assert.throws(()=>M.materialLink(bad),{code:'BAD_MATERIAL_LINK'},bad);
});
test('long days have their own time, and passed days are not planned again',()=>{
  const p=Core.schedule?made():made(),x=M.program?M.program(p,Date.parse('2026-12-23T05:00:00Z')):p;
  assert.deepEqual([x.long_days,x.long_minutes,x.minutes],[[5,6],50,25]);
  assert.equal(Core.dayMinutes(x,'2026-12-25'),50);assert.equal(Core.dayMinutes(x,'2026-12-27'),25);
  assert.equal(Core.dayMinutes({minutes:30},'2026-12-25'),30);
  const done=new Set(['lesson:life-check-start#1','lesson:life-meet-time#1']);
  const left=made({done}).lessons;
  assert.equal(left.length,75);assert.equal(left[0].link,'/plan/?ready=life-meet-time&day=2');
  assert.deepEqual(Life.progress(done),{total:77,done:2});
  assert.equal(made({done:new Set(Life.order.flatMap(o=>o.stages.map((_,i)=>Life.unit(o.id,i+1))))}),null);
  assert.deepEqual(Course.units('/plan/?ready=life-choose&day=3'),['lesson:life-choose#3']);
});
test('a day in a chat names its tools, hides nothing it should tell and grows on a long day',()=>{
  const short=Life.stage('life-meet-time',1,{minutes:25,level:'alef_plus'}),long=Life.stage('life-meet-time',1,{minutes:50,level:'alef_plus'});
  assert.ok(!short.parts.some(p=>p.extra)&&short.if_time.length===1);assert.ok(long.parts.some(p=>p.extra)&&!long.if_time);
  const [first,second]=long.parts.filter(p=>p.start?.tool==='search_public_materials').map(p=>p.start.arguments);
  assert.deepEqual([first.level,first.cursor,second.cursor],['alef_plus',undefined,'clip.1']);
  for(const o of Life.order)o.stages.forEach((_,i)=>{
    const s=JSON.stringify(Life.stage(o.id,i+1,{minutes:60}));
    assert.ok(Buffer.byteLength(s)<14000,o.id+' '+(i+1)+' '+Buffer.byteLength(s));
  });
  assert.equal(Life.stage('life-choose',5,{topics:['YAEL']}).yael.path,'/yael');
  assert.equal(Life.stage('life-get-there',5,{topics:['YAEL']}).yael,undefined);
  assert.equal(Life.stage('life-choose',7),null);
});
test('checks change the next sessions carefully',()=>{
  assert.deepEqual(Life.adjust([]),{});
  assert.deepEqual(Life.adjust([{probes:{listening:1,phrases:6}}]),{listening:'easier',phrases:'fewer'});
  assert.deepEqual(Life.adjust([{probes:{task:3}}]),{});
  const strong={probes:{listening:2,speaking:5,phrases:9}};
  assert.deepEqual(Life.adjust([strong]),{});assert.deepEqual(Life.adjust([strong,strong]),{speaking:'harder'});
  assert.deepEqual([Life.hears('alef_plus',{listening:'easier'}),Life.hears('alef',{listening:'easier'}),Life.hears('gimel',{listening:'harder'})],['alef','start','gimel']);
});
test('the first check in a chat is saved with its points and the next day follows it',async t=>{
  const h=await setup(t);
  const {createSessionFacts}=require('../assistant/studyJournal');
  const plans=createLearningPlans({db:h.db,now:h.now,sessionFacts:createSessionFacts({db:h.db,studyProfile:h.profile,now:h.now})});
  const tools=createPlanTools({plans,recommendations:{},today:createToday({studyProfile:h.profile}),now:h.now});
  const who={user_id:'ua',connection_id:'a',scope:'orders'},call=(name,args={})=>tools.call(who,name,args,base);
  // The program is public. Without access to a plan it still opens.
  assert.equal((await call('read_learning_plan',{lesson:'life-meet-time'})).status,'THEME_DAY');
  await h.access('a',true);
  assert.equal((await call('read_learning_plan')).ready_program.url,base+'/plan/?view=life');
  await plans.command('ua',{action:'create',program:made({level:'alef_plus'}),current:null});
  const out=await call('read_learning_plan');
  assert.equal(out.budget.minutes,20);assert.deepEqual(out.profile.long_days,[5,6]);
  const {offer}=out.session;
  assert.equal(offer.kind,'plan_step');assert.deepEqual(offer.start,{tool:'read_learning_plan',arguments:{lesson:'life-check-start',offset:1}});
  const check=await call('read_learning_plan',offer.start.arguments);
  assert.deepEqual(check.plan_step,{expected:out.expected,lesson_id:out.next.id});
  assert.equal((await call('read_learning_plan',{lesson:'life-choose',offset:2})).plan_step,undefined);
  assert.equal(check.status,'CHECK');assert.match(check.instruction,/probes/);
  const probes={listening:1,task:2};
  for(const bad of [{listening:4},{listening:-1},{other:1},{}])
    assert.equal((await call('propose_learning_result',{expected:out.expected,lesson_id:out.next.id,result:{summary:'x',probes:bad}})).ok,false,JSON.stringify(bad));
  const sent=await call('propose_learning_result',{expected:out.expected,lesson_id:out.next.id,
    result:{summary:'Входная проверка',next_step:'Слушать короткие отрывки',minutes:20,ready_lesson:{id:'life-check-start',stage:1},probes}});
  assert.equal(sent.ok,true,JSON.stringify(sent));
  const id=sent.review_url.split('offer=')[1],{payload}=(await plans.dashboard('ua',{offer:id})).offer;
  assert.deepEqual(payload.result.probes,probes);
  const result={...payload.result,ready_lesson:{id:'life-check-start',stage:1}};
  await plans.command('ua',{action:'finish',plan:out.expected,lesson_id:out.next.id,result,offer:id});
  assert.deepEqual((await plans.dashboard('ua')).plan.log[0].probes,probes);
  h.advance(DAY);
  const next=await call('read_learning_plan');
  assert.deepEqual(next.session.offer.start.arguments,{lesson:'life-meet-time',offset:1});
  const day=await call('read_learning_plan',next.session.offer.start.arguments);
  assert.match(day.lesson.coach_rules.join(' '),/уровнем ниже/);
  assert.equal(day.lesson.parts.find(p=>p.id==='video').start.arguments.level,'alef');
  // An edit that does not name the longer days keeps them, new minutes apply to them, an empty list removes both.
  const edit=async change=>{
    const v=(await plans.dashboard('ua')).plan,{long_days,long_minutes,...program}=require('../assistant/planModel').spec(v.program);
    assert.deepEqual([].concat(change.was),long_days?[...long_days,long_minutes]:[]);
    await plans.command('ua',{action:'edit',plan:{id:v.id,revision:v.revision},program:{...program,...change.set}});
  };
  await edit({was:[5,6,50],set:{}});
  await edit({was:[5,6,50],set:{long_minutes:60}});
  await edit({was:[5,6,60],set:{long_days:[]}});
  await edit({was:[],set:{}});
});
