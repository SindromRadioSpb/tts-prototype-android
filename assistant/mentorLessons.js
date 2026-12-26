'use strict';
// Reviewed lessons for a tutor in a chat. The content is public and the same for
// everyone: no learner data enters this module and nothing is written by it.
const fs=require('node:fs');
const path=require('node:path');
const Audio=require('./grammarAudio');
const {transliterateWithProfile}=require('../db/premium/translit');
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
// The first level: the learner may not read or type Hebrew yet.
const BEGINNER='Ученик начинает. Каждую фразу на иврите давай с огласовками, чтением русскими буквами и, после попытки, переводом. Ответ русскими буквами принимай как полноценный и покажи, как он пишется на иврите; ошибки в буквах тогда не разбирай. Говори короткими фразами и не вводи новых правил.';
const reads=he=>transliterateWithProfile(he.replace(/מַה(?= )/g,'מָה'),'ru-phonetic'); // the final letter of this word is silent
// A text for reading that can also be heard. In a chat between two people the names are not read out.
const aloud=l=>l.voices&&l.text.map((he,i)=>({voice:l.voices[i],he:he.replace(/^[^:]{1,20}: /,'')}));
const spent=stages=>stages.reduce((n,s)=>n+s.minutes,0);
const total=l=>spent(l.stages);
// A lesson about a situation has two halves, each a complete short session: attempt, listening, rule, talk — then the rest.
const halves=l=>l.half?[spent(l.stages.slice(0,l.half)),spent(l.stages.slice(l.half))]:null;
function summary(l){
  return {id:l.id,title:l.title,title_he:l.title_he,level:l.level,goal:l.goal,minutes:total(l),...(l.half?{halves:halves(l)}:{}),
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
const LISTEN='Сначала слух. В текстовом чате дай ссылку recording и попроси послушать разговор до конца, в голосовом прочитай lines по ролям. Текст lines покажи только после ответов.';
// One more easy recording at the end of a beginner's lesson: most public videos are too fast for this level.
function extra(m,base=''){
  return {title:m.title,task:m.task,recording:base+Audio.dialogueUrl(m.listen),questions:m.questions,
    coach_only:{how:LISTEN,lines:m.listen.map(x=>x.who+': '+x.he),translation:m.translation,answers:m.answers}};
}
function stage(l,offset,base=''){
  const s=l.stages[offset-1];
  if(!s)return null;
  const {listen,voices,...learner}=s.learner,read=aloud(s.learner),recording=listen?Audio.dialogueUrl(listen):read&&Audio.dialogueUrl(read);
  return {lesson_id:l.id,version:l.version,title:l.title,offset,of:l.stages.length,
    stage:{id:s.id,title:s.title,minutes:s.minutes},learner:{...learner,...(recording?{recording:base+recording}:{})},
    coach_only:read?{how:'Сначала ученик читает сам. Потом дай ссылку recording: послушать тот же текст и прочитать его вслух.',...s.coach_only}:listen?{how:LISTEN,lines:listen.map(x=>x.who+': '+x.he),...s.coach_only}:s.coach_only,
    ...(offset===l.half?{half:{minutes:halves(l)[0],left:halves(l)[1]}}:{}),
    ...(l.clip&&offset===l.stages.length?{clip:{tool:'search_public_materials',arguments:{kind:'video',query:l.clip,minutes:5,level:l.level}}}:{}),
    ...(l.more&&offset===l.stages.length?{more:extra(l.more,base)}:{}),
    ...(offset===1?{coach_rules:[...l.coach_rules,...COMMON,...(l.level==='alef'?[BEGINNER]:[])],grammar:l.grammar.map(topic)}:{}),
    next_offset:offset<l.stages.length?offset+1:null};
}
// The same lesson for the site, with recordings where they exist.
function page(l){
  const heard=(he,voice)=>{const audio=Audio.url(he,voice);return audio?{audio}:{};};
  const {id,level,title,title_he,goal,half,clip,more}=l,easy=level==='alef';
  const line=(he,voice)=>({...(easy?{translit:reads(he)}:{}),...heard(he,voice)});
  // Someone who cannot type Hebrew yet writes the answer as it sounds.
  const sounds=answers=>answers&&easy?Object.fromEntries(Object.entries(answers).map(([k,a])=>[k,a.accept?{...a,sounds:a.accept.map(reads)}:a])):answers;
  return {id,level,title,title_he,goal,...(half?{half,halves:halves(l)}:{}),...(clip?{clip}:{}),...(more?{more:{...more,recording:Audio.dialogueUrl(more.listen),listen:more.listen.map(x=>({...x,...line(x.he,x.voice)}))}}:{}),grammar:l.grammar.map(topic),stages:l.stages.map(s=>({...s,
    learner:{...s.learner,...(s.learner.he?{he:s.learner.he.map(x=>({...x,...heard(x.he)}))}:{}),
      ...(s.learner.listen?{recording:Audio.dialogueUrl(s.learner.listen),listen:s.learner.listen.map(x=>({...x,...line(x.he,x.voice)}))}:{}),
      ...(s.learner.voices?{recording:Audio.dialogueUrl(aloud(s.learner)),read:aloud(s.learner).map(x=>line(x.he,x.voice))}:{})},
    coach_only:{...s.coach_only,...(s.coach_only.answers?{answers:sounds(s.coach_only.answers)}:{}),...(easy&&s.coach_only.accept?{sounds:s.coach_only.accept.map(reads)}:{}),
      ...(easy&&s.coach_only.opening?{opening_translit:reads(s.coach_only.opening),sample_translit:s.coach_only.sample.map(reads)}:{}),...(s.coach_only.opening?{audio:spoken(s.coach_only).slice(0,s.coach_only.opening_f?2:1).map(he=>Audio.url(he,s.coach_only.voice)),
      follow_up:s.coach_only.follow_up.map(q=>({...q,...(easy?{translit:reads(q.m)}:{}),audio:[...new Set([q.m,q.f])].map(he=>Audio.url(he,s.coach_only.voice))}))}:{})}}))};
}
const spoken=c=>[c.opening,...(c.opening_f?[c.opening_f]:[]),...c.follow_up.flatMap(q=>[...new Set([q.m,q.f])])];
// What is recorded: lessons about situations are meant to be heard.
const recordings=()=>lessons.filter(l=>l.half).flatMap(l=>l.stages.flatMap(({learner,coach_only:c})=>[...(learner.he||[]).map(x=>({he:x.he,voice:'f'})),
  ...(learner.listen||[]),...(aloud(learner)||[]),...(c.opening?spoken(c).map(he=>({he,voice:c.voice||'f'})):[])]).concat(l.more?.listen||[]));
const dialogues=()=>lessons.flatMap(l=>[...l.stages.flatMap(s=>s.learner.listen?[s.learner.listen]:s.learner.voices?[aloud(s.learner)]:[]),...(l.more?[l.more.listen]:[])]);
// A lesson of the next level is offered to a learner who is near it, after the lessons of the learner's own level.
// An unknown level is not a level: the common order applies.
const near={alef_plus:['alef','alef_plus'],bet:['alef_plus','bet','bet_plus']};
function choose({level,done=[],open}={}){
  if(open)return lessons.find(l=>l.id===open);
  const left=lessons.filter(l=>(!level||(near[l.level]||[l.level]).includes(level))&&!done.includes(l.id));
  return left.find(l=>l.level===level)||left[0]||null;
}
module.exports={lessons,topics,map,summary,reach,stage,page,recordings,dialogues,choose,topic,total,halves};
