'use strict';
// The memory of confirmed sessions: what the server saw during a session, and what the
// next session should start with. The model names topics and mistakes, the server adds facts,
// and nothing here is stored until the learner confirms it on the site.
const {dbAll}=require('../db/newsRepo');
const Lessons=require('./mentorLessons');
const HOUR=3600000,DAY=24*HOUR;
const WINDOW=12*HOUR;
const statuses=['ok','again'];
const time=at=>Date.parse(at)||0;

// Facts of one session. Everything belongs to the learner and is shown to them first.
function createSessionFacts({db,studyProfile,now=Date.now,display=require('../db/keyingService').displayForItemKey}){
  const d=()=>typeof db==='function'?db():db;
  // Answers on the cards of the site. The chat review is read from its own table, with the words as they were shown.
  async function cards(user,since){
    const rows=await dbAll(d(),`SELECT item_key,grade FROM review_log r WHERE user_id=? AND kind='review' AND grade IS NOT NULL
        AND reviewed_at>=? AND source<>'agent:chat' AND item_key NOT GLOB 'at1:*' AND item_key NOT GLOB 'ft1:*' AND item_key NOT GLOB 'sent:*'
        AND NOT EXISTS(SELECT 1 FROM review_log a WHERE a.user_id=r.user_id AND a.kind='annul' AND a.reviewed_at>=?
          AND json_extract(a.meta_json,'$.annul_of')=r.id)
      ORDER BY reviewed_at DESC,id DESC LIMIT 200`,[user,new Date(since).toISOString(),new Date(since).toISOString()]);
    const last=new Map();
    for(const r of rows)if(!last.has(r.item_key))last.set(r.item_key,r.grade>2);
    const out=[];
    for(const [key,ok] of [...last].slice(0,40)){
      const word=await Promise.resolve(display(key)).catch(()=>null);
      if(typeof word==='string'&&word.length<=80&&/^[\u0591-\u05f4 '"-]+$/u.test(word)&&/[א-ת]/u.test(word))out.push([word,ok]);
    }
    return out;
  }
  async function words(user,since){
    const rows=await dbAll(d(),'SELECT tasks_json,results_json FROM assistant_word_reviews WHERE user_id=? AND created_ms>=? ORDER BY created_ms',[user,since]);
    const last=new Map(await cards(user,since).catch(()=>[]));
    for(const row of rows){
      const tasks=JSON.parse(row.tasks_json);
      for(const [n,r] of Object.entries(JSON.parse(row.results_json))){
        if(r.recorded&&!r.undone&&tasks[n-1])last.set(tasks[n-1].shown||tasks[n-1].he,r.correct&&!r.hint);
      }
    }
    if(!last.size)return null;
    const pick=ok=>[...last].filter(x=>x[1]===ok).map(x=>x[0]).slice(0,20);
    return {recalled:pick(true),again:pick(false)};
  }
  return async function collect(user,{after}={}){
    const since=Math.max(now()-WINDOW,time(after));
    const [materials,reviewed]=await Promise.allSettled([studyProfile.recent(user,since),words(user,since)]);
    const out={};
    if(materials.value?.length)out.materials=materials.value;
    if(reviewed.value)out.words=reviewed.value;
    return Object.keys(out).length?out:null;
  };
}
// Where the learner stopped before in the same material. Without an earlier mark nothing is claimed.
function withStart(facts,history){
  if(!facts?.materials)return facts;
  return {...facts,materials:facts.materials.map(x=>{
    const before=x.link&&history.flatMap(r=>r.facts?.materials||[]).find(m=>m.link===x.link);
    return before?.line&&before.line<x.line?{...x,from_line:before.line}:x;
  })};
}
// One history from both places, newest first.
function history(plan,journal=[]){
  const steps=(plan?.log||[]).map((r,i)=>({...r,title:plan.program.lessons[i]?.title}));
  return [...steps,...journal].sort((a,b)=>time(b.at)-time(a.at));
}
// A topic returns at once after a mistake, then after a week, then after a month.
function topics(list){
  const seen=new Map();
  for(const r of [...list].reverse())for(const x of r.topics||[]){
    const old=seen.get(x.id);
    seen.set(x.id,{id:x.id,title:x.title,status:x.status,at:r.at,ok:x.status==='ok'?(old?.ok||0)+1:0,
      ...(x.status==='again'?(x.mistake?{mistake:x.mistake}:{}):old?.mistake?{mistake:old.mistake}:{})});
  }
  return [...seen.values()].reverse();
}
const dueAt=t=>t.status==='again'?0:time(t.at)+(t.ok>1?30:7)*DAY;
function warmUp(all,now){
  const due=all.filter(t=>dueAt(t)<=now);
  const t=due.find(x=>x.status==='again')||due.sort((a,b)=>dueAt(a)-dueAt(b))[0];
  if(!t)return null;
  return {topic:t.title,again:t.status==='again',...(t.mistake?{mistake:t.mistake}:{}),last:t.at.slice(0,10),
    reason:t.status==='again'?'В прошлый раз здесь были ошибки.':'Тему проходили давно, стоит проверить, помнится ли она.',
    start:{tool:'read_grammar_topic',arguments:{id:t.id}}};
}
// Ready lessons: finished ones are not offered again, an unfinished one continues from its next stage.
function lessonProgress(list){
  const reached=new Map();
  for(const r of list)if(r.ready_lesson&&!reached.has(r.ready_lesson.id))reached.set(r.ready_lesson.id,r.ready_lesson.stage);
  const size=id=>Lessons.lessons.find(l=>l.id===id)?.stages.length;
  const done=Lessons.lessons.filter(l=>reached.get(l.id)>=l.stages.length||list.some(r=>r.material===l.title&&!r.ready_lesson)).map(l=>l.id);
  const open=[...reached].find(([id,stage])=>size(id)>stage);
  return {done,open:open?{id:open[0],next:open[1]+1}:null};
}
// A new topic whose preparation the learner has already met.
function nextTopic(all,level){
  const met=new Set(all.map(t=>t.id));
  const fresh=Lessons.map.topics.filter(t=>!met.has(t.id));
  return fresh.find(t=>t.requires.some(id=>met.has(id))&&(!level||t.level===level))||fresh.find(t=>t.requires.some(id=>met.has(id)))||
    fresh.find(t=>t.level===level)||null;
}
function memory(plan,journal,now){
  const list=history(plan,journal);
  const all=topics(list),last=list[0];
  return {list,topics:all,warm_up:warmUp(all,now),lessons:lessonProgress(list),next_topic:nextTopic(all,plan?.program.level),
    last:last?{at:last.at,...(last.title?{title:last.title}:{}),summary:last.summary,next_step:last.next_step,
      ...(last.topics?.length?{topics:last.topics}:{}),...(last.facts?{facts:last.facts}:{})}:null};
}
module.exports={createSessionFacts,withStart,history,memory,statuses};
