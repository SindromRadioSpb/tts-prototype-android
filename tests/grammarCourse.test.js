'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const Course=require('../assistant/grammarCourse');
const {map,lessons}=require('../assistant/mentorLessons');
const {chapters}=require('../assistant/grammarChapters');
const M=require('../assistant/planModel');
const {createPlanTools}=require('../assistant/planTools');
const {setup,outcome}=require('./helpers/learningPlanFixture.cjs');
const base='https://linguistpro.kolosei.com',NOW=Date.parse('2026-12-25T08:00Z');
const everything=[...map.topics.flatMap(t=>chapters.has(t.id)?chapters.get(t.id).parts.map(p=>t.id+'#'+p.id):[t.id]),...lessons.map(l=>'lesson:'+l.id)];

test('the three stages together cover every topic, every part of a chapter and every ready lesson exactly',()=>{
  assert.deepEqual(Course.STAGES.flatMap((s,i)=>Course.stageUnits(i)).sort(),[...everything].sort());
  for(const minutes of [5,15,30,45,60,180]){
    const seen=new Set();
    for(const s of Course.course({minutes}).stages)for(const x of s.steps)for(const u of Course.units(x.link))seen.add(u);
    assert.deepEqual([...seen].sort(),[...everything].sort(),String(minutes));
  }
});
test('every program is a valid plan whose links open a real page',()=>{
  for(const minutes of [15,30,45,60])for(const stage of Course.STAGES){
    const {program,left}=Course.program({rows:[],stage,minutes,weekdays:[0,2,4],now:NOW});
    const p=M.program(program,NOW);
    assert.ok(p.lessons.length<=90&&(left===0||p.lessons.length===90));
    for(const x of p.lessons){
      if(x.skill==='checkpoint'){assert.equal(x.link,'');continue;}
      assert.equal(M.materialLink(x.link),x.link);
      assert.ok(Course.units(x.link).length&&Course.start(x.link),x.link);
    }
  }
});
test('a topic is taught before the ready lesson that uses it, and checks follow the topics',()=>{
  const {steps}=Course.course({minutes:30}).stages[2],at=l=>steps.findIndex(x=>x.link===l);
  const lesson=at(Course.readyLink('bet-sorry-i-mixed-up'));
  assert.ok(lesson>0&&steps[lesson-1].link.includes('hitpael'));
  assert.ok(steps.filter(x=>x.skill==='checkpoint').length>5&&steps.at(-1).skill==='checkpoint');
});
test('confirmed sessions are not planned again',()=>{
  const chapter='grammar:hebrew.binyan.nifal';
  const done=Course.covered([{topics:[{id:'grammar:hebrew.reflexive.atzmi',status:'again'},{id:chapter,status:'ok'}]},
    {link:Course.grammarLink(chapter,'signs')},{step:Course.grammarLink(chapter,'present','future')},
    {ready_lesson:{id:'bet-sorry-i-mixed-up',stage:6}},{ready_lesson:{id:'bet-two-apartments',stage:3}},{link:'/library.html?my_text=x'},{link:'/grammar/?topic=none'}]);
  assert.deepEqual([...done].sort(),['lesson:bet-sorry-i-mixed-up',...['signs','present','past','future'].map(x=>chapter+'#'+x)].sort());
  const rows=Course.stageUnits(0).map(u=>u.startsWith('lesson:')?{step:Course.readyLink(u.slice(7))}:{step:Course.grammarLink(...u.split('#'))});
  const {stages,next}=Course.course({rows});
  assert.equal(stages[0].done,stages[0].total);assert.deepEqual(stages[0].steps,[]);assert.equal(next,'alef_plus');
});
test('someone who already reads starts with grammar, and reading is not counted as done',()=>{
  const all=Course.course({minutes:30}),short=Course.course({minutes:30,reads:true}),links=c=>c.stages.flatMap(s=>s.steps.map(x=>x.link||''));
  assert.ok(links(all).some(l=>l.includes('reading.vowels'))&&links(all).some(l=>l.includes('reading.stress')));
  assert.ok(!links(short).some(l=>/reading\.(vowels|stress)/.test(l))&&links(short).some(l=>l.includes('spelling.full')));
  assert.deepEqual(short.stages.map(s=>[s.total,s.done]),all.stages.map(s=>[s.total,s.done]));
});
test('links of the course are kept, look-alikes are refused',()=>{
  assert.equal(M.materialLink(base+'/grammar/?lang=ru&topic=grammar:hebrew.article.ha'),'/grammar/?topic=grammar%3Ahebrew.article.ha');
  assert.equal(M.materialLink('/plan/?ready=bet-two-apartments&stage=4'),'/plan/?ready=bet-two-apartments');
  for(const bad of ['/grammar/','/grammar/?topic=<x>','/grammar/?topic=grammar:a&to=b','/grammar/?topic=grammar:a&part=1/2','/plan/','/plan/?view=course','/plan/?ready=../x','https://example.org/grammar/?topic=grammar:a'])
    assert.throws(()=>M.materialLink(bad),{code:'BAD_MATERIAL_LINK'},bad);
});
test('a chat without a plan is given the course, and a step of the course opens by its own tool',async t=>{
  const h=await setup(t);
  await h.access('a',true);
  const tools=createPlanTools({plans:h.plans,recommendations:{},now:h.now});
  const read=()=>tools.call({user_id:'ua',connection_id:'a',scope:'orders'},'read_learning_plan',{},base);
  const none=await read();
  assert.equal(none.status,'NO_ACTIVE_PLAN');assert.equal(none.ready_program.url,base+'/plan/?view=life');
  assert.equal(none.grammar_program.url,base+'/plan/?view=course');
  assert.deepEqual(none.grammar_program.stages.map(x=>x.title),['Алеф','Алеф+','Бет']);
  const {program}=Course.program({rows:[],stage:'bet',minutes:30,weekdays:[0,1,2],now:h.now()});
  await h.create(program);
  const out=await read(),{offer}=out.session;
  assert.equal(offer.kind,'plan_step');assert.equal(offer.start.tool,'read_grammar_topic');
  assert.ok(offer.start.arguments.id===(offer.parts?.[0]||offer.start.arguments.id));
  assert.match(out.session.instruction,/lesson_id этого шага/);
  // A finished step is remembered by the course even after another plan replaces this one.
  const v=await h.load(),covers=Course.units(v.next.link);
  await h.finish(v,outcome({link:v.next.link}));
  await h.create(program,M.snapshot(await h.load()));
  const done=Course.covered(await h.plans.passed('ua'));
  assert.ok(covers.length&&covers.every(u=>done.has(u)));
  assert.deepEqual(await h.plans.passed('ub'),[]);
});
