'use strict';
// «Иврит для жизни и учёбы»: twelve situations of six days each and five checks. A theme is authored once, as phrases,
// a dialogue, two scenes, a message and a study problem. The days are put together here, so every theme works the same way.
// The content is public and the same for everyone: no learner data enters this module.
const fs=require('node:fs'),path=require('node:path');
const Lessons=require('./mentorLessons');
const {chapters}=require('./grammarChapters');
const Audio=require('./grammarAudio');
const {full}=require('./hebrewSpelling');
const {transliterateWithProfile}=require('../db/premium/translit');
const Core=require('../public/plan/program.js');
const dir=path.join(__dirname,'..','content','life-program');
const read=f=>JSON.parse(fs.readFileSync(path.join(dir,f),'utf8'));
const themes=fs.readdirSync(dir).filter(f=>/^themes-\d+\.json$/.test(f)).sort().flatMap(read);
const checks=read('checks.json');
const PREFIX='life-',LONG=40,CHECK_MINUTES=20,YAEL_FROM=5,YAEL='YAEL';
const TITLE='Иврит для жизни и учёбы';
const said=new Map();
const translit=he=>{if(!said.has(he))said.set(he,transliterateWithProfile(he,'ru-phonetic'));return said.get(he);};
const both=x=>x.f?[x.he,x.f]:[x.he];
const phrase=x=>({he:x.he,...(x.f?{f:x.f}:{}),ru:x.ru,translit:both(x).map(translit).join(' / ')});
const link=(id,day)=>'/plan/?'+new URLSearchParams({ready:id,day:String(day)});

// Parts of a day. learner is shown at once, coach_only after an attempt. extra is for a long day.
const show=(list,minutes,task)=>({id:'phrases',title:'Фразы',minutes,learner:{task,phrases:list.map(phrase)},
  coach_only:{how:'Давай по одной: прочитай, объясни одной фразой, когда так говорят, и сразу попроси сказать её о себе или о завтрашнем дне. После всех пяти проверь две вразбивку по русскому переводу.'}});
const recall=(list,minutes,task='Скажите на иврите, не подглядывая.')=>({id:'recall',title:'Вспоминаем',minutes,
  learner:{task,items:list.map((x,i)=>({id:'r'+(i+1),ask:x.ru}))},
  coach_only:{how:'По одной фразе, вразбивку. Годится любой верный вариант, не только образец. Не вспоминается: дай первое слово, потом фразу целиком, и вернись к ней в конце.',
    answers:Object.fromEntries(list.map((x,i)=>['r'+(i+1),{accept:both(x)}]))}});
const scene=(id,title,minutes,s,how)=>({id,title,minutes,learner:{task:s.task},
  coach_only:{how,opening:s.opening,...(s.opening_f?{opening_f:s.opening_f}:{}),opening_ru:s.opening_ru,follow_up:s.follow_up,sample:s.sample,...(s.success?{success:s.success}:{})}});
const firstLine=s=>s.opening_f?[s.opening,s.opening_f]:[s.opening];
const PLAY='Сыграй собеседника: одна реплика за раз, жди ответа. opening и follow_up — опора, отвечай на то, что ученик сказал на самом деле. Не исправляй посреди разговора. ';
const video=(query,minutes,task,extra,length=10)=>({id:extra?'video-more':'video',title:extra?'Ещё один отрывок':'Отрывок видео',minutes,...(extra?{extra}:{}),
  learner:{task,video:{...(query?{query}:{}),minutes:length}},
  coach_only:{how:'Найди отрывок через start и веди его по инструкции из ответа. Сначала только слух: субтитры после первого просмотра.'}});
const problem=(x,minutes)=>({id:'problem',title:'Учебная задача',minutes,
  learner:{task:'Прочитайте условие и ответьте на иврите коротко. Считать не нужно.',text:x.lines,
    questions:[{id:'given',he:'מָה נָתוּן?',ru:'Что дано?'},{id:'find',he:'מָה צָרִיךְ לִמְצֹא?',ru:'Что нужно найти?'},{id:'first',he:'מָה עוֹשִׂים קֹדֶם?',ru:'Что делают сначала?'}]},
  coach_only:{how:'Спрашивай по одному вопросу. Засчитывай ответ своими словами. Перевод условия покажи после ответов. Если у ученика другая специальность, замени задачу похожей из неё.',
    translation:x.ru,answers:{given:{accept:x.given},find:{accept:x.find},first:{accept:x.first}}}});
const partOf=g=>chapters.get(g.id).parts.find(p=>p.id===g.part);
const grammar=(g,minutes,extra)=>({id:extra?'rule-more':'rule',title:extra?'Ещё о правиле':'Правило',minutes,...(extra?{extra}:{}),
  learner:{task:'Часть главы «'+Lessons.topics.get(g.id).title_ru+'»: '+partOf(g).title_ru+'. Прочитайте и сделайте задания.',topic:{id:g.id,part:g.part}},
  coach_only:{how:'Открой часть главы через start. Объясни правило на двух фразах из этой темы, затем два-три её задания.'}});

// The first half of a lesson about this very rule: fifteen minutes that end with a talk.
const half=id=>{
  const l=Lessons.lessons.find(x=>x.id===id),[now,left]=Lessons.halves(l);
  return {id:'lesson-half',title:'Половина урока',minutes:now,extra:true,learner:{task:'Урок «'+l.title+'», первая половина. '+l.goal,lesson:id},
    coach_only:{how:'Веди этапы 1–'+l.half+' через start и остановись. Вторую половину, '+left+' минут, предложи на другой день.'}};
};

function days(t,before){
  const [first,second]=[t.phrases.slice(0,5),t.phrases.slice(5)],lesson=t.lesson&&Lessons.lessons.find(l=>l.id===t.lesson);
  const back=before?before.phrases.filter((_,i)=>i%4===1):[];
  return [
    {id:'listen',title:'Слышу и пробую',skill:'listening',task:'Первая попытка без подготовки, короткий отрывок видео, диалог на слух и пять первых фраз.',parts:[
      ...(back.length?[recall(back,3,'Из прошлой темы. Скажите на иврите, не подглядывая.')]:[]),
      scene('try','Первая попытка',4,t.talk,'Это проба до обучения. Начни с opening и дай договорить как получится, можно вставлять русские слова. Не учи и не исправляй: скажи, что уже понятно, и назови две-три фразы, которых не хватило.'),
      video('life-'+t.id,8,'Посмотрите один раз без субтитров и скажите, о чём речь. Потом второй раз, с субтитрами.'),
      {id:'dialogue',title:'Диалог на слух',minutes:5,learner:{task:t.dialogue.about+' Послушайте или прочитайте один раз и ответьте по-русски.',listen:t.dialogue.lines.map(x=>x[0]),
        questions:t.dialogue.q.map((q,i)=>({id:'d'+(i+1),ru:q.ask}))},
        coach_only:{how:'В голосовом чате прочитай диалог вслух, в текстовом покажи реплики. Вопросы по одному. Перевод после ответов.',translation:t.dialogue.lines.map(x=>x[1]),
          answers:Object.fromEntries(t.dialogue.q.map((q,i)=>['d'+(i+1),{accept_ru:q.accept_ru}]))}},
      show(first,5,'Пять фраз для этой ситуации. Скажите каждую вслух дважды.'),
      video('life-'+t.id,15,'Другой отрывок. После второго просмотра перескажите его тремя предложениями на иврите.',true)]},
    {id:'speak',title:'Фразы в деле',skill:'speaking',task:'Вспоминаем пять фраз, берём ещё пять и проводим весь разговор: '+t.goal,parts:[
      recall(first,4),show(second,5,'Ещё пять фраз. Скажите каждую вслух дважды.'),
      scene('talk','Разговор',12,t.talk,PLAY+'После разговора дай одну-две поправки, которые мешали понять, и пройди сцену ещё раз с начала. Сравни со вчерашней первой попыткой.'),
      lesson?{id:'lesson',title:'Готовый урок',minutes:Lessons.total(lesson),extra:true,learner:{task:'Урок «'+lesson.title+'». '+lesson.goal,lesson:lesson.id},coach_only:{how:'Веди урок по этапам через start.'}}:
        {id:'swap',title:'Меняемся ролями',minutes:15,extra:true,learner:{task:'Та же ситуация, но теперь вы — вторая сторона. Начинает собеседник, вы отвечаете и задаёте вопросы.'},
          coach_only:{how:'Возьми на себя роль ученика из этой сцены, ученик играет вторую сторону. Можно подсказать ему реплики из follow_up.',follow_up:t.talk.follow_up,sample:[t.talk.opening]}}]},
    {id:'rule',title:'Правило из ситуации',skill:'writing',task:'Одно правило, которое нужно именно здесь: '+t.grammar.map(g=>partOf(g).title_ru)[0]+'. Затем короткая тренировка.',parts:[
      recall(second,4),grammar(t.grammar[0],10),
      {id:'drill',title:'Тренировка',minutes:7,learner:{task:'Сначала вслух, потом проверьте.',items:t.drill.map((x,i)=>({id:'x'+(i+1),ask:x.ask}))},
        coach_only:{how:'По одному заданию. Сначала подсказка, форма после второй попытки.',answers:Object.fromEntries(t.drill.map((x,i)=>['x'+(i+1),{accept:x.accept,hints:[x.hint]}]))}},
      t.lesson_half?half(t.lesson_half):grammar(t.grammar[1],15,true)]},
    {id:'study',title:'На учёбе',skill:'speaking',task:'Та же ситуация в колледже или на курсе: четыре фразы, разговор и свой пример.',parts:[
      {...show(t.study.phrases,5,'Фразы для учёбы. Скажите каждую вслух дважды.'),id:'study-phrases'},
      scene('study-talk','Разговор на учёбе',10,t.study,PLAY+'Подставь предмет и термины ученика, если он их назвал. В конце одна-две поправки и повтор трудной реплики.'),
      {id:'own',title:'Свой пример',minutes:6,learner:{task:'Возьмите свой предмет или работу. Скажите три предложения с фразами этого занятия.'},
        coach_only:{how:'Спроси, что ученик сейчас изучает или делает. Помоги с двумя-тремя нужными терминами, но не говори за него.'}},
      {id:'own-text',title:'Свой учебный текст',minutes:20,extra:true,learner:{task:'Возьмите абзац или задание из своего курса. Выпишите пять слов, без которых его не понять, и объясните суть двумя предложениями на иврите.'},
        coach_only:{how:'Попроси прислать абзац или фото. Объясняй только то, что мешает понять. Не решай задание за ученика.'}}]},
    {id:'read',title:'Читаю и пишу',skill:'reading',task:'Короткое сообщение, свой ответ на него и условие учебной задачи.',parts:[
      {id:'message',title:t.message.about.replace(/\.$/,''),minutes:7,learner:{task:'Прочитайте один раз целиком. Потом ответьте на вопросы на иврите, можно одним-двумя словами.',text:t.message.lines,
        questions:t.message.q.map((q,i)=>({id:'m'+(i+1),he:q.he,ru:q.ru}))},
        coach_only:{how:'Не переводи до ответов. Проверяй смысл, потом написание.',translation:t.message.ru,answers:Object.fromEntries(t.message.q.map((q,i)=>['m'+(i+1),{accept:q.accept}]))}},
      {id:'reply',title:'Ваш ответ',minutes:6,learner:{task:t.message.write,write:true},
        coach_only:{how:'Проверь каждое слово по буквам. Назови ошибки по одной и попроси переписать исправленный вариант.',sample:t.message.sample}},
      problem(t.problem,8),
      {id:'real',title:'Настоящее сообщение',minutes:15,extra:true,learner:{task:'Напишите сообщение, которое вам правда нужно отправить на этой неделе: соседу, преподавателю, в сервис.',write:true},
        coach_only:{how:'Спроси, кому и зачем. Помоги сделать текст коротким и вежливым. Отправляет ученик сам.'}}]},
    {id:'free',title:'Без образца',skill:'speaking',task:'Проверяем, что осталось в памяти, и проводим новый разговор с неожиданным поворотом.',parts:[
      recall([...t.phrases.filter((_,i)=>i%3===0),...t.study.phrases.slice(0,2)],5),
      scene('twist','Новый разговор',12,t.twist,PLAY+'Образец не показывай даже после разговора, пока ученик не попробует второй раз. Сделай поворот из follow_up неожиданным.'),
      {id:'explain',title:'Объясните своё задание',minutes:5,learner:{task:'Возьмите задание с учёбы или работы. Скажите на иврите: что дано, что нужно сделать и с чего вы начнёте.'},
        coach_only:{how:'Три коротких ответа. Помоги с терминами, порядок мысли оставь ученику.'}},
      {id:'record',title:'Запись голоса',minutes:15,extra:true,learner:{task:'Запишите на телефон минуту рассказа по этой теме. Послушайте, отметьте одно место, которое хочется сказать лучше, и запишите ещё раз.'},
        coach_only:{how:'Спроси, что ученик заметил сам, и помоги перестроить одну фразу.'}}]}
  ];
}
// Ten phrases of the themes since the previous check, the same number from each.
function phrasesFor(c,from){
  const mine=themes.slice(c.after===12?0:from,c.after),out=[];
  for(let i=0;out.length<10&&i<10;i++)for(const t of mine)if(out.length<10)out.push(t.phrases[(i*3+1)%10]);
  return out;
}
const PROBES={listening:3,speaking:5,phrases:10,task:3};
function probe(c,from){
  const parts=[
    {...video('',5,'Отрывок около минуты. Посмотрите один раз без субтитров и ответьте: кто говорит, о чём, чем закончилось.',false,5),id:'listening',title:'Слух',probe:'listening'},
    {...scene('speaking','Разговор',6,c.talk,PLAY+'Не подсказывай и не поправляй до конца разговора.'),probe:'speaking'},
    ...(c.after?[{...recall(phrasesFor(c,from),5,'Десять фраз из пройденных тем. Одна попытка на каждую.'),id:'phrases',title:'Фразы',probe:'phrases'}]:[]),
    {...problem(c.problem,4),probe:'task'}];
  parts[0].coach_only={how:'Найди отрывок через start. Ученик смотрит его один раз без субтитров и без твоих пояснений, потом отвечает на три вопроса: кто говорит, о чём, чем закончилось. По баллу за верный ответ, сверяй со строками отрывка.'};
  parts[1].coach_only.score='По баллу: понятна цель, задан вопрос, есть ответ по делу, предложен другой вариант, итог подтверждён. Ставь балл только за устную речь. Если ученик писал, не указывай speaking.';
  if(c.after)parts[2].coach_only={...parts[2].coach_only,how:'По одной, без подсказок. Балл за фразу, понятную с первой попытки, даже если она отличается от образца.'};
  parts.at(-1).coach_only.how='По баллу за каждый из трёх ответов. Без подсказок. Перевод после ответов.';
  return [{id:'check',title:'Проверка',skill:'checkpoint',minutes:CHECK_MINUTES,
    task:'Двадцать минут без подсказок: отрывок на слух, короткий разговор'+(c.after?', десять фраз':'')+' и учебная задача. Это точка для сравнения, а не оценка уровня.',parts}];
}
const core=s=>s.parts.filter(x=>!x.extra).reduce((n,x)=>n+x.minutes,0);
const make=(x,rest)=>({...rest,id:PREFIX+x.id,version:1,level:'alef_plus',title:x.title,title_he:x.title_he,
  stages:rest.stages.map(s=>({...s,minutes:s.minutes||core(s)}))});
const all=[...checks.map((c,i)=>make(c,{kind:'check',after:c.after,goal:'Увидеть, что изменилось с прошлого раза.',grammar:[],stages:probe(c,i?checks[i-1].after:0)})),
  ...themes.map((t,i)=>make(t,{kind:'theme',number:i+1,goal:t.goal,grammar:[...new Set(t.grammar.map(g=>g.id))],stages:days(t,themes[i-1])}))];
const items=new Map(all.map(x=>[x.id,x]));
const get=id=>items.get(id);
// Ready lessons that belong to a theme. Their titles are close to its own, so a tutor can take one for the other.
const related=id=>{const t=themes.find(x=>PREFIX+x.id===id);
  return [t?.lesson,t?.lesson_half].filter(Boolean).map(l=>({lesson:l,title:Lessons.lessons.find(x=>x.id===l).title}));};
// A ready lesson or a theme of this program: both are saved in a result the same way.
const find=id=>Lessons.lessons.find(l=>l.id===id)||get(id);
// The order of the program: the first check, then themes with the other checks between them.
const order=[...all.filter(x=>x.kind==='check'&&!x.after),...all.filter(x=>x.kind==='theme').flatMap(t=>[t,...all.filter(c=>c.kind==='check'&&c.after===t.number)])];

// What the last checks say about the next sessions. A missing probe changes nothing.
function adjust(list=[]){
  const [last,before]=list.map(r=>r.probes).filter(Boolean),out={};
  if(!last)return out;
  if(last.listening<=1)out.listening='easier';
  if(last.listening===3)out.listening='harder';
  if(last.phrases<7)out.phrases='fewer';
  const strong=p=>p?.speaking>=4&&p.phrases>=8;
  if(strong(last)&&strong(before))out.speaking='harder';
  return out;
}
const TELL={easier:'По последней проверке слух пока отстаёт: бери отрывки уровнем ниже.',harder:'По последней проверке слух опережает: бери отрывки уровнем выше.',
  fewer:'По последней проверке фразы держатся слабо: новых давай вдвое меньше, остальные перенеси на повтор.'};
const near=(level,step)=>Core.levels[Math.max(0,Math.min(Core.levels.indexOf('gimel'),Core.levels.indexOf(level)+step))];
const hears=(level='alef_plus',a={})=>a.listening?near(level,a.listening==='easier'?-1:1):level;
const long=minutes=>minutes>=LONG;
const wantsYael=(x,n,topics)=>x.kind==='theme'&&x.number>=YAEL_FROM&&n===5&&!!topics?.includes(YAEL);

const RULES=['Веди части по порядку. Одна реплика или один вопрос за раз.','Проси говорить вслух. В текстовом чате ученик пишет, а потом читает вслух; произношение по тексту не оценивай.',
  'Смысл важнее ошибок: после каждой части не больше двух поправок.','Если у ученика другая учёба или работа, замени примеры и термины на его.','Образцы написаны от лица мужчины. Если ученица женщина, меняй род; opening_f и f — реплики, обращённые к ней.'];
// One day for a tutor in a chat. Every part that needs another tool says how to open it.
function stage(id,n,{minutes=25,level,topics,results}={}){
  const x=get(id),s=x?.stages[n-1];
  if(!s)return null;
  const a=adjust(results),more=s.parts.filter(p=>p.extra);
  const parts=s.parts.filter(p=>!p.extra||long(minutes)).map(({learner,...p})=>{
    const {video:v,topic,lesson,...l}=learner;
    const start=v?{tool:'search_public_materials',arguments:{kind:'video',minutes:v.minutes,level:hears(level,a),...(v.query?{query:v.query}:{}),...(p.id==='video-more'?{cursor:'clip.1'}:{})}}:
      topic?{tool:'read_grammar_topic',arguments:{id:topic.id+'#'+topic.part}}:lesson?{tool:'read_learning_plan',arguments:{lesson,offset:1}}:null;
    return {...p,learner:l,...(start?{start}:{})};
  });
  return {lesson_id:x.id,version:x.version,title:x.title,kind:x.kind,offset:n,of:x.stages.length,stage:{id:s.id,title:s.title,skill:s.skill,minutes:s.minutes},
    ...(n===1&&x.kind==='theme'?{goal:x.goal}:{}),coach_rules:[...RULES,...[TELL[a.listening],TELL[a.phrases],a.speaking&&'Две проверки подряд сильные: усложняй сцены, добавляй второй неожиданный поворот.'].filter(Boolean)],
    grammar:s.id==='rule'?x.grammar.map(Lessons.topic):[],parts,
    ...(wantsYael(x,n,topics)?{yael:{minutes:10,path:'/yael',how:'В конце предложи 5–10 минут тренажёра YAEL по этой ссылке.'}}:{}),
    ...(more.length&&!long(minutes)?{if_time:more.map(p=>({title:p.title,minutes:p.minutes}))}:{}),next_offset:null};
}
// The same day for the site, with recordings.
function page(id){
  const x=get(id);
  if(!x)return null;
  const heard=list=>list.map(he=>({he,audio:Audio.url(he)}));
  return {...x,grammar:x.grammar.map(Lessons.topic),stages:x.stages.map(s=>({...s,parts:s.parts.map(p=>({...p,learner:{...p.learner,
    ...(p.learner.phrases?{phrases:p.learner.phrases.map(h=>({...h,audio:both(h).map(Audio.url).filter(Boolean)}))}:{}),
    ...(p.learner.listen?{listen:heard(p.learner.listen)}:{})},
    // Typed without vowel marks, the full spelling is right too.
    coach_only:{...p.coach_only,...(p.coach_only.answers?{answers:Object.fromEntries(Object.entries(p.coach_only.answers).map(([k,v])=>[k,v.accept?{...v,plain:v.accept.map(full)}:v]))}:{}),...(p.coach_only.opening?{audio:firstLine(p.coach_only).map(Audio.url).filter(Boolean)}:{})}}))}))};
}
// Everything worth hearing: phrases, dialogues and the first line of each scene.
const texts=()=>[...themes.flatMap(t=>[...[...t.phrases,...t.study.phrases].flatMap(both),...t.dialogue.lines.map(x=>x[0]),...[t.talk,t.study,t.twist].flatMap(firstLine)]),...checks.flatMap(c=>firstLine(c.talk))];

const unit=(id,n)=>'lesson:'+id+'#'+n;
function steps(done=new Set(),{yael=false}={}){
  return order.flatMap(x=>x.stages.map((s,i)=>({x,s,n:i+1})).filter(({n})=>!done.has(unit(x.id,n))).map(({s,n})=>({
    title:x.kind==='check'?x.title:x.title+': '+s.title.toLowerCase(),skill:s.skill,module:x.kind==='check'?'Проверка':'Тема '+x.number+' · '+x.title,
    task:s.task+(yael&&wantsYael(x,n,[YAEL])?' В конце 5–10 минут тренажёра YAEL.':''),link:link(x.id,n),source:x.title,...(x.kind==='check'?{minutes:CHECK_MINUTES}:{})})));
}
const total=order.reduce((n,x)=>n+x.stages.length,0);
function progress(done){return {total,done:order.reduce((n,x)=>n+x.stages.filter((_,i)=>done.has(unit(x.id,i+1))).length,0)};}
function program({done,minutes=25,level='alef_plus',yael=false,weekdays,long_days,long_minutes,zone,locale,start,now}){
  const lessons=steps(done,{yael});
  if(!lessons.length)return null;
  const next=Core.levels[Math.min(Core.levels.length-1,Core.levels.indexOf(level)+1)];
  return {goal:TITLE,level,target:next,topics:['быт','учёба',...(yael?[YAEL]:[])],priority_skills:['speaking','listening'],minutes,mode:'balanced',weekdays,
    ...(long_days?.length?{long_days,long_minutes}:{}),zone,locale,start:start||Core.today(zone,now),lessons};
}
const outline=()=>order.map(x=>({id:x.id,kind:x.kind,title:x.title,title_he:x.title_he,goal:x.goal,...(x.number?{number:x.number}:{})}));
// Words of a situation. A clip is chosen by how many of them are heard in it.
const clipWords=query=>themes.find(t=>'life-'+t.id===query)?.video.split(' ')||null;
module.exports={clipWords,related,TITLE,PROBES,YAEL,LONG,themes,checks,get,find,order,outline,stage,page,adjust,hears,texts,steps,program,progress,total,link,unit,translit};
