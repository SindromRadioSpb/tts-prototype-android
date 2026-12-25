'use strict';
// The whole grammar as an ordinary study plan. The order of topics and their parts comes from the grammar map,
// so a new card or chapter joins the course by itself. Nothing is stored here: the learner approves a stage on the site.
const Lessons=require('./mentorLessons');
const {chapters}=require('./grammarChapters');
const Life=require('./lifeProgram');
const Core=require('../public/plan/program.js');
const STAGES=['alef','alef_plus','bet'];
const NAMES={alef:'Алеф',alef_plus:'Алеф+',bet:'Бет'};
const PART_MINUTES=10,CHECK_EVERY=6,LIMIT=90;
const rank=level=>Math.min(STAGES.length-1,Math.max(0,['alef','alef_plus','bet','bet_plus'].indexOf(level)));
const short=(s,max)=>s.length>max?s.slice(0,max-1)+'…':s;
const grammarLink=(topic,from,to)=>'/grammar/?'+new URLSearchParams({topic,...(from?{part:from}:{}),...(to&&to!==from?{to}:{})});
const readyLink=id=>'/plan/?'+new URLSearchParams({ready:id});

// What a link of the course covers: one card, the parts of a chapter between two names, a ready lesson, or a day of a theme.
function units(link){
  if(typeof link!=='string'||!/^\/(?:grammar|plan)\/\?/.test(link))return [];
  const q=new URLSearchParams(link.slice(link.indexOf('?')+1)),ready=q.get('ready'),topic=q.get('topic');
  if(q.has('day'))return Life.get(ready)?.stages[q.get('day')-1]?[Life.unit(ready,q.get('day'))]:[];
  if(ready)return Lessons.lessons.some(l=>l.id===ready)?['lesson:'+ready]:[];
  if(!Lessons.topics.has(topic))return [];
  const parts=chapters.get(topic)?.parts;
  if(!q.has('part'))return parts?[]:[topic];
  const from=parts?.findIndex(p=>p.id===q.get('part'))??-1,to=q.has('to')?parts?.findIndex(p=>p.id===q.get('to')):from;
  return from<0||to<from?[]:parts.slice(from,to+1).map(p=>topic+'#'+p.id);
}
// The next exact place of a step for a tutor in a chat.
function start(link){
  const [first]=units(link);
  if(!first)return null;
  const [lesson,day=1]=first.slice(7).split('#');
  return first.startsWith('lesson:')?{tool:'read_learning_plan',arguments:{lesson,offset:Number(day)}}:{tool:'read_grammar_topic',arguments:{id:first}};
}
// Only confirmed sessions count: approved plan steps, and records of the journal.
function covered(rows){
  const done=new Set();
  for(const r of rows){
    for(const link of [r.step,r.link])for(const u of units(link))done.add(u);
    for(const x of r.topics||[])if(x.status==='ok'&&!chapters.has(x.id))done.add(x.id);
    const l=r.ready_lesson&&Lessons.lessons.find(x=>x.id===r.ready_lesson.id);
    if(l&&r.ready_lesson.stage>=l.stages.length)done.add('lesson:'+l.id);
    if(Life.get(r.ready_lesson?.id))done.add(Life.unit(r.ready_lesson.id,r.ready_lesson.stage));
  }
  return done;
}
const topicStage=t=>rank(t.level);
const partsAt=(t,stage)=>(chapters.get(t.id)?.parts||[]).filter(p=>Math.max(topicStage(t),rank(p.level))===stage);
function stageUnits(stage){
  return [...Lessons.map.topics.flatMap(t=>chapters.has(t.id)?partsAt(t,stage).map(p=>t.id+'#'+p.id):topicStage(t)===stage?[t.id]:[]),
    ...Lessons.lessons.filter(l=>rank(l.level)===stage).map(l=>'lesson:'+l.id)];
}
function steps(stage,minutes,done){
  const size=Math.max(1,Math.floor(minutes/PART_MINUTES)),out=[],given=new Set();
  let since=[];
  const check=()=>{
    if(since.length<2)return;
    const names=[...new Set(since)];
    out.push({title:'Проверка: повторяем пройденное',skill:'checkpoint',module:NAMES[STAGES[stage]],
      task:short('Без подсказок: по одному примеру и одному предложению о себе на каждую тему. Темы: '+names.join('; ')+'. Где ошиблись, откройте тему ещё раз.',700)});
    since=[];
  };
  const add=(t,x)=>{
    out.push({module:short(NAMES[STAGES[stage]]+' · '+t.title_ru,90),...x});
    since.push(t.title_ru);
  };
  for(const t of Lessons.map.topics){
    const chapter=chapters.get(t.id);
    if(chapter){
      const parts=partsAt(t,stage).filter(p=>!done.has(t.id+'#'+p.id));
      for(let i=0;i<parts.length;i+=size){
        const some=parts.slice(i,i+size),names=some.map(p=>p.title_ru).join('; ');
        add(t,{title:short(t.title_ru+': '+some[0].title_ru,130),skill:/reading|story/.test(some.map(p=>p.id).join())?'reading':'writing',link:grammarLink(t.id,some[0].id,some.at(-1).id),
          source:short(t.title_ru,160),task:short('Части главы: '+names+'. Прочитайте правило, выполните задания и составьте два своих предложения.',700)});
      }
    }else if(topicStage(t)===stage&&!done.has(t.id))
      add(t,{title:short(t.title_ru,130),skill:'writing',link:grammarLink(t.id),source:short(t.title_ru,160),
        task:'Правило, примеры и задания темы. В конце составьте два своих предложения.'});
    // A lesson uses the rule in a real situation, so it follows the last of its topics.
    for(const l of Lessons.lessons)if(rank(l.level)===stage&&!given.has(l.id)&&l.grammar.at(-1)===t.id){
      given.add(l.id);
      if(!done.has('lesson:'+l.id))add(t,{title:short('Урок «'+l.title+'»',130),skill:'speaking',link:readyLink(l.id),source:short(l.title,160),task:short(l.goal,700),
        minutes:Math.max(minutes,Lessons.total(l))});
    }
    if(since.length>=CHECK_EVERY)check();
  }
  check();
  return out;
}
// Someone who already reads with vowel marks need not start from the letters. It is not a result, so nothing is counted as done.
const READING=new Set(['grammar:hebrew.reading.vowels','grammar:hebrew.reading.stress']);
// Every stage with its size and progress, and the program of the chosen one.
function course({rows=[],from='alef',minutes=30,reads=false}={}){
  const done=covered(rows),first=rank(from);
  const known=reads?new Set([...done,...STAGES.flatMap((_,i)=>stageUnits(i)).filter(u=>READING.has(u.split('#')[0]))]):done;
  const stages=STAGES.map((id,i)=>{
    const all=stageUnits(i),passed=all.filter(u=>done.has(u)).length,list=steps(i,minutes,known);
    return {id,title:NAMES[id],total:all.length,done:passed,steps:passed===all.length?[]:list};
  });
  return {stages,next:stages.find((s,i)=>i>=first&&s.steps.length)?.id||null};
}
function program({rows,stage,minutes,reads,weekdays,zone,locale,start:day,now}){
  const s=course({rows,minutes,reads}).stages.find(x=>x.id===stage);
  if(!s?.steps.length)return null;
  const input={goal:'Вся грамматика иврита. Этап '+s.title,level:s.id,target:STAGES[rank(s.id)+1]||'bet_plus',topics:['грамматика'],minutes,mode:'balanced',weekdays,zone,locale,
    start:day||Core.today(zone,now),lessons:s.steps.slice(0,LIMIT)};
  return {program:input,left:Math.max(0,s.steps.length-LIMIT)};
}
module.exports={STAGES,NAMES,LIMIT,units,start,covered,course,program,stageUnits,grammarLink,readyLink};
