'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const course=require('../public/practice/course.json');
const Program=require('../public/js/practice-program');
const A=Program.create(course), DAY=Program.DAY, T=Date.UTC(2026,11,18,11,0);
function start(p,id,skill,scene,t=T) {
  return A.begin(p,{lesson:id,skill,scene,single:true},t);
}
function complete(p,startTime,voice=false) {
  let now=startTime;
  while(A.current(p)) {
    const {item,lesson,scene}=A.current(p),skill=item.skill;
    now+=1000;
    const choice=skill==='listen'||skill==='read';
    if (skill==='listen')p=A.phrase(p,true);
    const answer=choice ? lesson.sense:skill==='recall'?lesson.word:scene.example.he;
    const verdict=A.evaluate(p,{answer,heard:true,recorded:voice,source:voice?'live':'typed',confirmed:true},now);
    assert.equal(verdict.state,'ready');
    p=A.observe(p,verdict.kind,choice?'choice':voice?'voice':'typed',now);
    if (skill==='use')p=A.respond(p,1,'choice');
    p=A.restore(A.advance(p));
  }
  return p;
}

test('opening, replay and a contextual choice alone never prove the isolated word',()=>{
  const p=A.today(A.empty(),T);
  assert.deepEqual(p.current.items.map(x=>x.skill),['listen','read','recall','use']);
  assert.notEqual(p.current.items[0].scene,p.current.items[1].scene);
  assert.equal(p.log.length,0);
  assert.deepEqual(A.restore(p),p);
  const answer=A.current(p).lesson.sense;
  assert.equal(A.evaluate(p,{answer,heard:true},T).state,'unheard');
  const q=A.phrase(p,false);
  assert.equal(q.log.length,0);
  assert.equal(A.evaluate(q,{answer},T).state,'unheard');
  const typed=A.evaluate(q,{answer,heard:true},T);
  assert.equal(typed.kind,'match');
  const done=A.observe(q,typed.kind,'choice',T);
  assert.equal(done.log.at(-1).phrase,'miss');
  assert.equal(A.describe(done,'without',T).read.kind,'new');
  assert.equal(A.observe(done,'different','choice',T).log.length,1);
  assert.equal(A.undo(done).log.length,0);
  assert.equal(A.current(A.undo(done)).step.attempt,1);
});

test('a novice can finish without a key; the first lesson and first independent attempt are separate',()=>{
  const p=complete(A.today(A.empty(),T),T);
  assert.equal(A.current(p),null);
  assert.deepEqual(p.log.map(e=>e.kind),['match','guided','guided','guided']);
  const r=A.report(p,T);
  assert.equal(r.totals.use.independent,0);
  assert.equal(r.situations,1);assert.equal(r.totals.recall.independent,0);
  assert.equal(r.totals.listen.independent,1);
  assert.equal(A.today(p,T+30000),p);
  assert.equal(r.day1,null);
  const later=A.today(p,T+DAY+5000);
  assert.equal(later.current.items[0].skill,'use');
  assert.notEqual(later.current.items[0].scene,p.current.items[3].scene);
  assert.ok(!later.current.items.some(x=>x.lesson==='without'&&x.skill==='recall'));
  const second=complete(later,T+DAY+5000,true);
  assert.equal(A.report(second,T+DAY+10000).day1,true);
  assert.equal(A.report(second,T+DAY+10000).day7,null);
  const day3=A.today(second,T+2*DAY+15000);
  assert.ok(day3.current.items.some(x=>x.lesson==='without' && x.skill==='recall'));
});

test('when only listening is weak the next review addresses that gap, skipping creates no event',()=>{
  let p=complete(start(A.empty(),'can','read',0,T),T);
  p=A.advance(A.observe(A.phrase(start(p,'can','listen',1,T+2000),true),'different','choice',T+3000));
  const next=A.begin(p,{},T+Program.RETRY+4000);
  const x=A.current(next);
  assert.equal(x.item.lesson,'can');assert.equal(x.item.skill,'listen');assert.notEqual(x.item.scene,1);
  assert.equal(A.advance(next,{skip:true}).log.length,p.log.length);
  assert.equal(A.current(A.begin(p,{},T+4000)).item.lesson,'without');
  const gap=A.describe(p,'can',T+4000);
  assert.equal(gap.read.proof,'match');assert.equal(gap.listen.proof,'');
});

test('transfer requires an unprompted production in another situation on a later day',()=>{
  const once=complete(start(A.empty(),'send','use',0),T,true);
  const quick=complete(start(once,'send','use',1,T+30000),T+30000,true);
  assert.equal(quick.log[1].kind,'guided');
  assert.equal(A.describe(quick,'send',T+30000).use.transfer,false);
  const replay=complete(start(quick,'send','use',0,T+DAY+60000),T+DAY+60000,true);
  assert.equal(A.describe(replay,'send',T+DAY+61000).use.transfer,false);
  const delayed=complete(start(replay,'send','use',2,T+2*DAY+90000),T+2*DAY+90000,true);
  const use=A.describe(delayed,'send',T+2*DAY+94000).use;
  assert.equal(use.transfer,true);assert.equal(use.due,use.at+3*DAY);
  const lost=A.observe(start(delayed,'send','use',1,T+6*DAY),'forgot','',T+6*DAY);
  assert.equal(A.describe(lost,'send',T+6*DAY).use.transfer,false);
  const returned=A.undo(lost);
  assert.equal(A.describe(returned,'send',T+6*DAY).use.transfer,true);
  assert.equal(A.current(returned).step.attempt,1);
  const helped=A.assist(returned,2,T+6*DAY);
  assert.throws(()=>A.observe(helped,'voice','voice',T+6*DAY),/BAD_PRACTICE_DATA/);
});

test('the heard word alone cannot certify comprehension in two different phrases',()=>{
  const e={skill:'listen',scene:0,kind:'match',at:T,fresh:true,phrase:'hit'};
  assert.equal(Program.status([e,{...e,scene:2,at:T+DAY,phrase:'miss'}]).transfer,false);
  assert.equal(Program.status([e,{...e,scene:2,at:T+DAY}]).transfer,true);
  assert.equal(Program.status([e,{...e,scene:2,at:T+DAY-1}]).transfer,false);
});

test('a chat link may pause a task, and no confirmation, grade or personal text is imported with it',()=>{
  const p=A.assist(A.phrase(A.today(A.empty(),T),true),1,T);
  let q=A.begin(p,{lesson:'hello',origin:'chat',skill:'use',scene:2,single:true,pause:true},T);
  assert.deepEqual(q.paused,p.current);assert.deepEqual(q.log,[]);
  assert.equal(q.current.items.length,1);
  const answer='שלום מה נשמע היום עם כולם';
  const verdict=A.evaluate(q,{source:'typed',answer},T);assert.equal(verdict.kind,'written');
  q=A.respond(A.observe(q,verdict.kind,'typed',T),0,'choice');
  q=A.restore(q);
  assert.equal(A.current(q).step.follow,0);
  assert.equal(q.log[0].from,'chat');assert.equal(q.log[0].turn,'choice');
  assert.equal(A.report(q,T).totals.use.independent,0);
  assert.equal(A.report(q,T).totals.use.tried,1);
  assert.equal(A.restore({...q,current:q.paused,paused:null}).current.step.help,1);
  assert.ok(!JSON.stringify(q).includes(answer));
  const exported=A.backup(q);
  const r=A.fromBackup(exported,T);
  assert.equal(r.current,null);assert.equal(r.paused,null);assert.deepEqual(r.log,q.log);
  const untrusted=JSON.parse(exported);
  untrusted.log[0].answer='PRIVATE';untrusted.key='SECRET';
  assert.doesNotMatch(A.backup(A.fromBackup(JSON.stringify(untrusted),T)),/PRIVATE|SECRET/);
  untrusted.log[0].kind='voice';
  assert.throws(()=>A.fromBackup(JSON.stringify(untrusted),T),/BAD_PRACTICE_DATA/);
});

test('the profile is bounded, prior copies survive serialization, and settings limit a plan to the chosen track',()=>{
  let p=A.empty();
  p.settings={track:'city',length:6,pointed:false,slow:true};
  for(let day=0;day<60;day++){
    const time=T+day*DAY;
    const session=A.begin(p,{},time);
    assert.equal(session.current.items.length,6);
    assert.ok(session.current.items.every(x=>course.lessons.find(l=>l.id===x.lesson).track==='city'));
    p=complete(session,time,day%2===0);
  }
  for(let day=0;day<50;day++) {
    const time=T+(day+61)*DAY;
    p=complete(start(p,'send','read',day%3,time),time);
  }
  assert.equal(A.history(p,'send','read').length,24);
  assert.equal(A.report(p,T+112*DAY).day7,true);
  assert.throws(()=>A.settings({...p.settings,track:'owner'}));
  assert.throws(()=>A.fromBackup(A.backup(p),T));
});

test('120 simulated days do not trap a writer, a speaker or a learner struggling with listening in one skill',()=>{
  for (const variant of ['written','spoken','listenGap']) {
    let p=A.empty();
    for(let day=0;day<120;day++) {
      let now=T+day*(DAY+60000);
      p=A.begin(p,{},now);
      while (A.current(p)) {
        const {item,lesson,scene}=A.current(p),k=item.skill;
        const choice=k==='listen'||k==='read', voice=variant==='spoken';
        if(k==='listen')p=A.phrase(p,true);
        const answer=variant==='listenGap' && k==='listen' ? lesson.otherSenses[0] :
          choice ? lesson.sense : k==='recall' ? lesson.word : scene.example.he;
        const r=A.evaluate(p,{answer,heard:true,source:voice?'live':'typed',recorded:voice,confirmed:true},now);
        p=A.advance(A.observe(p,r.kind,choice?'choice':voice?'voice':'typed',now));
        now+=10000;
      }
    }
    const report=A.report(p,T+121*DAY);
    for (const k of Program.skills) {
      const total=report.totals[k];
      assert.equal(total.tried,24,variant+' '+k);
      const possible=(variant==='spoken'||k!=='use') && (variant!=='listenGap'||k!=='listen');
      assert.equal(total.independent,possible?24:0,variant+' '+k);
      assert.equal(total.transfer,possible?24:0,variant+' '+k);
    }
    assert.equal(report.days,120);
  }
});

test('event trimming cannot rewrite day one and seven, undo drops a new day, no text or word in retained day counts',()=>{
  let p=A.empty();
  for(const n of [0,1,7,...Array.from({length:35},(_,i)=>i+12)]){
    const now=T+n*DAY;
    p=complete(start(p,'hello','read',n%3,now),now);
  }
  assert.equal(p.log.length,24);
  const copy=A.fromBackup(A.backup(p),T+60*DAY);
  const report=A.report(copy,T+60*DAY);
  assert.equal(report.days,38);assert.equal(report.day1,true);assert.equal(report.day7,true);
  assert.ok(p.pastDays.every(Number.isInteger));
  assert.equal(A.report(A.undo(p),T+60*DAY).days,37);
});
