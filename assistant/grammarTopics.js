'use strict';
// Topic cards for a tutor in a chat: the rule, checked forms, examples, usual mistakes and short tasks.
// The content is public and the same for everyone. No learner data enters this module.
const {map,topics,lessons}=require('./mentorLessons');
const {chapters,task}=require('./grammarChapters');

const tool={name:'read_grammar_topic',description:'Read a checked Hebrew grammar card (alef to bet): rule in Russian, inflection tables, examples, usual mistakes and short tasks. Use it when the learner asks about grammar, repeats a mistake or wants to drill a rule. Call without arguments for the list of topics in study order.',
  inputSchema:{type:'object',additionalProperties:false,properties:{
    id:{type:'string',maxLength:80,description:'Topic id, for example from a lesson.'},
    query:{type:'string',maxLength:80,description:'Topic in Russian or Hebrew: «будущее время», «смихут», «итпаэль».'}}}};
const PERSON={'1s':'я','2ms':'ты (м)','2fs':'ты (ж)','3ms':'он','3fs':'она','1p':'мы','2mp':'вы','2fp':'вы (ж)','3p':'они','3mp':'они','3fp':'они (ж)'};
const GENDER={ms:'м. ед.',fs:'ж. ед.',mp:'м. мн.',fp:'ж. мн.'};
const NAMED={'INF-L':'неопределённая форма',s:'ед. число',p:'мн. число',sc:'ед. число в сочетании',pc:'мн. число в сочетании'};
function label(cell){
  if(NAMED[cell])return NAMED[cell];
  if(cell.endsWith('-a'))return GENDER[cell.slice(0,-2)];
  const [kind,who]=cell.split('-');
  if(kind==='P')return PERSON[who];
  if(kind==='AP')return 'настоящее, '+GENDER[who];
  return {PERF:'прошедшее',IMPF:'будущее',IMP:'повелительная'}[kind]+', '+PERSON[who];
}
const plain=s=>String(s||'').normalize('NFD').replace(/[\u0591-\u05c7]/g,'').toLowerCase().normalize('NFC').replace(/ё/g,'е');
// Everyday names of the topics that their titles do not contain.
const NAMES={'construct.smichut':'смихут сочетание существительных','object-marker.et':'эт прямое дополнение винительный','possession.shel':'притяжательные местоимения мой твой','existence.yesh-ein':'у меня есть еш эйн',
  'preposition.inflected-singular':'местоименные суффиксы предлоги со мной мне меня','preposition.inflected-plural':'местоименные суффиксы предлоги обо мне ко мне','preposition.system':'управление глаголов для меня из-за без у кого между','binyan.piel':'пиель','binyan.hifil':'хифиль hифиль','binyan.hitpael':'хитпаэль hитпаэль возвратные глаголы','binyan.nifal':'нифъаль',
  'binyan.paal':'паал пеаль каль kal типы корней гизрот','binyan.overview':'пуаль уфаль','imperative.requests':'повелительное наклонение императив','infinitive.after-modal':'инфинитив','clause.she':'придаточные союзы косвенная речь потому что чтобы хотя условие причина цель шэ','comparison.degrees':'сравнение степени','spelling.same-sound':'орфография правописание омофоны похожие буквы ошибки письме перепутал',
  'reflexive.atzmi':'возвратные местоимения',
  'reading.vowels':'алфавит буквы огласовки некудот никуд гласные шва дагеш учиться читать','reading.stress':'ударение ударный слог произношение','spelling.full':'полное написание ктив мале без никуда правописание йод вав','adverb.place-time-manner':'наречие здесь там сегодня завтра всегда иногда быстро',
  'numeral.fractions-time':'дроби доли проценты скидка расписание длительность','conjunction.contrast':'союзы тоже или но однако кроме вместо','root.types':'корень шореш гизра гизрот слабые корни родственные слова','noun.segolate':'сеголатные имена сеголаты',
  'spelling.abbreviations':'сокращения аббревиатуры гематрия гереш','interjection.colloquial':'междометия сленг разговорные слова пожелания','demonstrative.ze-zot-ele':'указательные местоимения'};
const texts=new Map(map.topics.map(t=>[t.id,plain(t.title_ru+' '+t.title_he+' '+(NAMES[t.id.replace('grammar:hebrew.','')]||''))]));
// Word beginnings are enough: Russian endings differ between a question and a title.
function find(query){
  const words=plain(query).split(/[^а-яa-z\u05d0-\u05ea]+/).filter(w=>w.length>1).map(w=>/[а-я]/.test(w)&&w.length>5?w.slice(0,w.length>8?-2:-1):w);
  if(!words.length)return [];
  const scored=map.topics.map(t=>({t,n:words.filter(w=>texts.get(t.id).split(/[^а-яa-z\u05d0-\u05ea]+/).some(x=>x.startsWith(w))).length})).filter(x=>x.n);
  const best=Math.max(0,...scored.map(x=>x.n));
  return scored.filter(x=>x.n===best).map(x=>x.t);
}
const {CLOSING,FIRST_ERROR}=require('./mentorGuide');
const SITE='https://linguistpro.kolosei.com';
const line=t=>({id:t.id,level:t.level,title:t.title_ru});
// In a list the ready lessons are visible at once: a tutor does not open the topics one by one to find a named lesson.
const listed=t=>{const own=lessons.filter(l=>l.grammar.includes(t.id));return {...line(t),...(own.length?{ready_lessons:own.map(l=>({lesson:l.id,title:l.title}))}:{})};};
const OPEN=' If the learner asked for a ready lesson listed here, open it at once: read_learning_plan with its lesson id and offset 1.';
// A part of a full chapter is read with the topic id and the part name: grammar:hebrew.binyan.piel#regular.
// A chat has no recordings and no columns: such tasks are given in words.
function told(c,k){
  if(k.hear)return null;
  const {verb,cell,...x}=task(c,k);
  if(k.conjugate)return {ask_ru:k.ask_ru,answers:Object.fromEntries(k.conjugate.cells.map((r,i)=>[label(r),x.answers[i]]))};
  if(k.sort)return {ask_ru:k.ask_ru,groups:k.sort.groups,items:k.sort.items.map(i=>i[0]),answers:Object.fromEntries(k.sort.items.map(([he,g])=>[he,k.sort.groups[g]])),note_ru:k.note_ru};
  return x;
}
const partLine=(c,s)=>({id:c.id+'#'+s.id,level:s.level,title:s.title_ru,goal:s.goal_ru});
function part(c,s){
  const at=c.parts.indexOf(s),next=c.parts[at+1];
  const body=s.body.flatMap(b=>b.forms?[{table:b.forms.caption_ru,verbs:b.forms.verbs.map(v=>({word:c.verbs[v].word,meaning:c.verbs[v].meaning_ru,forms:Object.fromEntries(b.forms.rows.map(r=>[label(r),c.verbs[v].cells[r]]))}))}]:
    b.verbs?[{list:b.verbs.title_ru,verbs:b.verbs.items.map(([v,ru])=>c.verbs[v].word+' — '+ru)}]:b.trainer?[]:[b]);
  return {ok:true,page_url:SITE+'/grammar/?topic='+c.id+'&part='+s.id,topic:line(topics.get(c.id)),
    part:{...partLine(c,s),number:at+1,of:c.parts.length,body},
    coach_only:{tasks:s.tasks.map(k=>told(c,k)).filter(Boolean)},
    ...(next?{next:partLine(c,next)}:{}),
    instruction:'Это одна часть большой главы. Не пересказывай её целиком. Сначала один пример и вопрос, что ученик замечает, затем правило одной-двумя фразами и задания по одному. '+
      'Ответы из coach_only не показывай до попытки; равноценный верный ответ засчитывай. '+FIRST_ERROR+' Тогда же назови причину: другое лицо, другое время, другой биньян или особый корень. '+
      'Формы бери из таблиц. Когда часть пройдена, предложи next. page_url — эта часть на сайте, с озвучкой. '+CLOSING};
}
function card(t){
  const ready=lessons.filter(l=>l.grammar.includes(t.id)).map(l=>({title:l.title,level:l.level,start:{tool:'read_learning_plan',arguments:{lesson:l.id,offset:1}}}));
  const book=s=>map.references[s.ref].title_ru+', с. '+s.pages;
  return {ok:true,page_url:SITE+'/grammar/?topic='+t.id,topic:{...line(t),title_he:t.title_he,rule:t.rule_ru,
    forms:t.forms.map(f=>({word:f.word,meaning:f.meaning_ru,table:Object.fromEntries(Object.entries(f.cells).map(([k,he])=>[label(k),he]))})),
    examples:t.examples,mistakes:t.mistakes,requires:t.requires.map(id=>line(topics.get(id))),
    next:map.topics.filter(x=>x.requires.includes(t.id)).map(line)},
    ...(chapters.has(t.id)?{chapter_parts:chapters.get(t.id).parts.map(s=>partLine(chapters.get(t.id),s))}:{}),
    ...(ready.length?{ready_lessons:ready}:{}),coach_only:{tasks:t.tasks},
    sources:t.sources.filter(s=>s.kind==='textbook').map(book),
    instruction:'Не пересказывай карточку целиком. Начни с одного примера и спроси, что ученик замечает, затем дай правило одной-двумя фразами и задания по одному. '+
      'Ответы из coach_only не показывай до попытки. answer и also — образцы: равноценный верный ответ тоже засчитывай. Формы бери из таблиц. Свои примеры давай на эту же тему и называй своими. '+FIRST_ERROR+' '+
      'Если ошибка связана с темой из requires, сначала вернись к ней.'+
      (ready.length?' Если ученик просит урок, сразу начни урок из ready_lessons: правило объясняется внутри него. В остальных случаях предложи его, когда нужно больше практики.':'')+
      (chapters.has(t.id)?' Тема разобрана по частям: chapter_parts. Каждую читай этим же инструментом по её id. Для урока возьми две-три части под цель, ошибки и время ученика (например, форму, предлог и рассказ), прочитай их и соедини в одно занятие. Не иди по главе подряд и не бери части выше уровня ученика без его просьбы.':'')+
      ' page_url — эта тема на сайте, с озвучкой примеров и заданиями: дай ссылку, если ученик хочет послушать или повторить сам. '+CLOSING};
}
function read(args={}){
  if(!args||typeof args!=='object'||Array.isArray(args)||Object.keys(args).some(k=>!['id','query'].includes(k)||typeof args[k]!=='string'||args[k].length>80))return {ok:false,error:'BAD_GRAMMAR_REQUEST'};
  if(args.id){
    const [id,name]=args.id.split('#'),t=topics.get(id);
    if(t&&name!==undefined){
      const c=chapters.get(id),s=c?.parts.find(x=>x.id===name);
      return s?part(c,s):{ok:false,error:'GRAMMAR_PART_NOT_FOUND',...(c?{parts:c.parts.map(x=>partLine(c,x))}:{})};
    }
    return t?card(t):{ok:false,error:'GRAMMAR_TOPIC_NOT_FOUND',topics:map.topics.map(line)};
  }
  if(args.query){
    const hits=find(args.query);
    if(hits.length===1)return card(hits[0]);
    if(hits.length)return {ok:true,topics:hits.map(listed),instruction:'Pick the topic that fits the question and call again with its id.'+OPEN};
    return {ok:true,topics:map.topics.map(listed),instruction:'No card has this name. Pick a listed topic if one fits. Otherwise explain it yourself and say that this explanation is yours and has no checked card.'+OPEN};
  }
  return {ok:true,topics:map.topics.map(listed),instruction:'Topics are in study order. Read one with its id.'+OPEN};
}
module.exports={tool,read,find,label,words:id=>texts.get(id)};
