'use strict';
// Reviewed lessons for a tutor in a chat. The content is public and the same for
// everyone: no learner data enters this module and nothing is written by it.
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'..','content');
const read=f=>JSON.parse(fs.readFileSync(f,'utf8'));
const map=read(path.join(root,'grammar','topics-v1.json'));
const topics=new Map(map.topics.map(t=>[t.id,t]));
const dir=path.join(root,'mentor-lessons');
const lessons=fs.readdirSync(dir).filter(f=>f.endsWith('.json')).sort().map(f=>read(path.join(dir,f))).sort((a,b)=>a.order-b.order);

// A topic reaches the chat with its permanent id, so that a confirmed result and
// a later lesson refer to the same rule. Sources state what was and was not checked.
function topic(id){
  const t=topics.get(id);
  if(!t)throw new Error('UNKNOWN_GRAMMAR_TOPIC '+id);
  return {id:t.id,level:t.level,title:t.title_ru,rule:t.rule_ru,
    requires:t.requires.map(k=>({id:k,title:topics.get(k).title_ru}))};
}
// The same for every lesson, so it is not repeated in the lesson files.
const COMMON=['До первой попытки скажи о теме не больше двух фраз, даже если ученик просил объяснить: правило разбирается на своём этапе. Не перечисляй заранее слова и формы, которые нужны в ответах.',
  'Проверяй каждое слово ответа по буквам. Похожие по звучанию буквы (ח–כ–ה, ט–ת, א–ע, ק–כ, ב–ו, ס–ש) ученики путают чаще всего. Назови каждую такую ошибку одной фразой, даже если она не по теме урока. Если они повторяются, добавь в итог тему grammar:hebrew.spelling.same-sound.'];
const total=l=>l.stages.reduce((n,s)=>n+s.minutes,0);
function summary(l){
  return {id:l.id,title:l.title,title_he:l.title_he,level:l.level,goal:l.goal,minutes:total(l),
    grammar:l.grammar.map(id=>({id,title:topics.get(id).title_ru})),
    stages:l.stages.map((s,i)=>({offset:i+1,title:s.title,minutes:s.minutes}))};
}
// How far a session of this length gets. At least the warm-up always fits.
function reach(l,minutes,from=1){
  let used=0,last=from-1;
  for(const s of l.stages.slice(from-1)){
    if(used&&used+s.minutes>minutes)break;
    used+=s.minutes;last++;
  }
  return {until_offset:last,minutes:used,complete:last===l.stages.length};
}
function stage(l,offset){
  const s=l.stages[offset-1];
  if(!s)return null;
  return {lesson_id:l.id,version:l.version,title:l.title,offset,of:l.stages.length,
    stage:{id:s.id,title:s.title,minutes:s.minutes},learner:s.learner,coach_only:s.coach_only,
    ...(offset===1?{coach_rules:[...l.coach_rules,...COMMON],grammar:l.grammar.map(topic)}:{}),
    next_offset:offset<l.stages.length?offset+1:null};
}
// A bet lesson is offered to a learner who is near this level, after the lessons of the learner's own level.
// An unknown level is not a level: the common order applies.
const near={bet:['alef_plus','bet','bet_plus']};
function choose({level,done=[],open}={}){
  if(open)return lessons.find(l=>l.id===open);
  const left=lessons.filter(l=>(!level||(near[l.level]||[l.level]).includes(level))&&!done.includes(l.id));
  return left.find(l=>l.level===level)||left[0]||null;
}
module.exports={lessons,topics,map,summary,reach,stage,choose,topic,total};
