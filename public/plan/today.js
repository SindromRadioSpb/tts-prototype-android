import {$,t,dictionary,icon,lang,el,div,p,hint,heading,copyPrompt,eyebrow,row,card,badge,button,link,text,minutes,info,input,fold} from './ui.js?v=1138';
import {journalForm} from './journal.js?v=1138';
import {clipCard} from './excerpt.js?v=1138';

// A session on the site itself: one next step, a drill or a ready lesson, and a confirmed summary.
dictionary({
  sessionToday:'Занятие на сегодня|Today’s session|המפגש להיום',
  sessionFailed:'Не удалось подобрать занятие.|Could not prepare a session.|לא ניתן להכין את המפגש.',
  tryAgain:'Попробовать ещё раз|Try again|ניסיון נוסף',
  readyLessons:'Готовые уроки|Ready lessons|שיעורים מוכנים',
  timeToday:'Сколько у вас времени сегодня|How much time do you have today|כמה זמן יש לכם היום',
  lessonsAbout:'Каждый урок — ситуация, правило, задания и разговор. Занимайтесь здесь или с ассистентом в чате.|Each lesson has a situation, a rule, exercises and a conversation. Study here or with your assistant in a chat.|בכל שיעור מצב, כלל, תרגילים ושיחה. אפשר ללמוד כאן או עם העוזר בצ׳אט.',
  startedLesson:'Начатый урок|In progress|שיעור שהתחלתם',
  goOn:'Продолжить|Continue|המשך',
  passed:'Пройден|Done|הושלם',
  once:'Пройти ещё раз|Repeat|לחזור על השיעור',
  lessonInChat:'Пройти в чате|Study in a chat|ללמוד בצ׳אט',
  chatLesson:'Проведи готовый урок «{0}» из LinguistPro.|Teach me the ready LinguistPro lesson “{0}”.|העבר לי את השיעור המוכן ״{0}״ מ־LinguistPro.',
  openIt:'Открыть|Open|פתיחה',
  begin:'Начать|Start|התחלה',
  whyAgain:'В прошлый раз здесь были ошибки.|You made mistakes here last time.|בפעם הקודמת היו כאן טעויות.',
  whyCheck:'Тему проходили давно. Проверим, помнится ли она.|You met this topic a while ago. Let’s check it.|למדתם את הנושא מזמן. נבדוק אם הוא זכור.',
  whyLesson:'Готовый урок: текст, правило, задания и разговор.|A ready lesson with a text, a rule, exercises and a conversation.|שיעור מוכן עם טקסט, כלל, תרגילים ושיחה.',
  whyFrom:'Вы остановились перед этапом {0} из {1}.|You stopped before stage {0} of {1}.|עצרתם לפני שלב {0} מתוך {1}.',
  whyText:'Вы остановились на строке {0}.|You stopped at line {0}.|עצרתם בשורה {0}.',
  whyTopic:'Новая тема, к которой вы готовы.|A new topic you are ready for.|נושא חדש שאתם מוכנים אליו.',
  whyStep:'Следующий шаг вашей программы.|The next step of your program.|הצעד הבא בתוכנית שלכם.',
  lessonLevel:'Уровень {0}|Level {0}|רמה {0}',
  alsoToday:'Другие варианты|Other options|אפשרויות נוספות',
  warmupTitle:'Разминка перед занятием|Warm-up before the session|חימום לפני המפגש',
  repeatWords:'Повторить слова|Review words|חזרה על מילים',
  repeatWordsHint:'В Читальном зале, в разделе «Сегодня».|In the Reading room, under Today.|באולם הקריאה, תחת ״היום״.',
  russianContent:'Объяснения и задания пока на русском языке.|Explanations and exercises are in Russian for now.|ההסברים והתרגילים בינתיים ברוסית.',
  examples:'Примеры|Examples|דוגמאות',
  usualMistakes:'Частые ошибки|Usual mistakes|טעויות נפוצות',
  formTables:'Таблицы форм|Form tables|טבלאות נטייה',
  exercises:'Задания|Exercises|תרגילים',
  yourAnswer:'Ваш ответ|Your answer|התשובה שלכם',
  niqqudFree:'Огласовки не нужны.|Vowel marks are not needed.|אין צורך בניקוד.',
  testAnswer:'Проверить|Check|בדיקה',
  getHint:'Подсказка|Hint|רמז',
  showAnswer:'Показать ответ|Show answer|הצגת התשובה',
  right:'Верно|Correct|נכון',
  compare:'Сравните с образцом. Другой верный ответ тоже считается.|Compare with the sample. Another correct answer counts too.|השוו לדוגמה. גם תשובה נכונה אחרת נחשבת.',
  mineRight:'У меня тоже верно|Mine is also correct|גם שלי נכונה',
  mineWrong:'Была ошибка|I made a mistake|הייתה טעות',
  marked:'Отмечено: повторить|Marked for review|סומן לחזרה',
  finishSession:'Закончить и сохранить|Finish and save|סיום ושמירה',
  goNextStage:'Следующий этап|Next stage|השלב הבא',
  previousStage:'Предыдущий этап|Previous stage|השלב הקודם',
  stageOf:'Этап {0} из {1}|Stage {0} of {1}|שלב {0} מתוך {1}',
  translation:'Перевод|Translation|תרגום',
  newWords:'Слова|Words|מילים',
  showRule:'Показать правило|Show the rule|הצגת הכלל',
  tutorSays:'Собеседник говорит|The other person says|בן השיח אומר',
  talkHint:'Ответьте вслух или письменно, потом откройте образец. Живой разговор на эту тему можно провести с наставником в чате.|Answer aloud or in writing, then open the sample. For a live conversation, use your tutor in a chat.|ענו בקול או בכתב ואז פתחו את הדוגמה. לשיחה חיה פנו למורה בצ׳אט.',
  sampleHis:'Примеры написаны от лица мужчины. Верных ответов много.|The samples are in a man’s voice. Many answers are right.|הדוגמאות בלשון זכר. יש הרבה תשובות נכונות.',
  sampleAnswer:'Образец|Sample|דוגמה',
  forMan:'мужчине|to a man|לגבר',
  forWoman:'женщине|to a woman|לאישה',
  topicDone:'Тренировка темы «{0}». Верно {1} из {2}.|Practised “{0}”. {1} of {2} correct.|תרגול הנושא ״{0}״. נכונות {1} מתוך {2}.',
  wrongForm:'Это другая форма: {0}. Попробуйте ещё раз.|This is another form: {0}. Try again.|זו צורה אחרת: {0}. נסו שוב.',
  chooseOne:'Выберите ответ|Choose an answer|בחרו תשובה',
  sortAll:'Сначала выберите ответ для каждого слова.|Choose an answer for every word first.|בחרו קודם תשובה לכל מילה.',
  notRight:'Неверно|Not correct|לא נכון',
  topicRead:'Разбор темы «{0}».|Studied “{0}”.|לימוד הנושא ״{0}״.',
  lessonDone:'Урок «{0}», этап {1} из {2}.|Lesson “{0}”, stage {1} of {2}.|השיעור ״{0}״, שלב {1} מתוך {2}.',
  repeatTopic:'Повторить тему «{0}».|Review “{0}”.|לחזור על הנושא ״{0}״.',
  goOnLesson:'Продолжить урок с этапа {0}.|Continue the lesson from stage {0}.|להמשיך את השיעור משלב {0}.',
  listen:'Послушать|Listen|האזנה',
  hearAll:'Послушать разговор|Listen to the conversation|האזנה לשיחה',
  hearHint:'Сначала послушайте целиком и ответьте на вопросы. Текст откройте после ответов.|Listen to it all first and answer the questions. Open the text after that.|הקשיבו קודם לכול וענו על השאלות. את הטקסט פתחו אחר כך.',
  heardLines:'Текст разговора и перевод|The conversation and its translation|נוסח השיחה והתרגום',
  halfDone:'Первая половина урока пройдена. Можно закончить и сохранить занятие, а вторую половину, {0}, пройти в другой день.|The first half of the lesson is done. You can finish and save now and take the second half, {0}, another day.|החצי הראשון של השיעור הושלם. אפשר לסיים ולשמור עכשיו, ואת החצי השני, {0}, ללמוד ביום אחר.',
  twoHalves:'или два занятия по {0}|or two sessions of {0}|או שני מפגשים של {0}',
  noSound:'Не удалось включить запись. Проверьте подключение.|Could not play the recording. Check your connection.|לא ניתן להשמיע את ההקלטה. בדקו את החיבור.',
  hearText:'Послушать текст|Listen to the text|האזנה לטקסט',
  hearRecording:'Послушать запись|Listen to the recording|האזנה להקלטה',
  readAloud:'Как это читается|How it is read|איך קוראים',
  soundsHint:'Нет ивритской клавиатуры? Запишите ответ русскими буквами, как он звучит.|No Hebrew keyboard? Write the answer in Russian letters, as it sounds.|אין מקלדת עברית? כתבו את התשובה באותיות רוסיות, כפי שהיא נשמעת.',
  nextLines:'Следующие реплики собеседника|The other person’s next lines|המשפטים הבאים של בן השיח',
  practiceGone:'Такой темы или урока нет.|This topic or lesson does not exist.|הנושא או השיעור אינו קיים.'
});
// Russian study text with Hebrew words inside. Each Hebrew run is isolated and a gap to fill belongs to it, also at its edge.
// A comma keeps a Hebrew sentence in one run; a list of single words stays separate words.
export const HEBREW_RUN=/((?:_{2,},? ?)?(?:\u05be[\u0591-\u05c7]*)?[\u05d0-\u05ea][\u0591-\u05f4]*(?:(?:,? ?_{2,} ?|, |[ -])?[\u05d0-\u05ea][\u0591-\u05f4]*)*(?:,? ?_{2,})?)/;
export const hebrewRuns=s=>String(s).split(HEBREW_RUN).flatMap((x,i)=>i%2===0?[{x}]:
  /, /.test(x)&&x.split(', ').every(w=>!/[ _]/.test(w))?x.split(/(, )/).map((w,k)=>({x:w,he:k%2===0})):[{x,he:true}]);
export const ru=(s,tag='p',cls='')=>el(tag,{lang:'ru',dir:'ltr',class:cls},hebrewRuns(s).map(r=>r.he?el('bdi',{lang:'he',dir:'rtl'},r.x):r.x));
// Grammar topics have their own pages, open without an account.
export const topicHref=(id,part)=>{
  const q=new URLSearchParams();
  if(id)q.set('topic',id);
  if(part)q.set('part',part);
  if(new URL(location.href).searchParams.has('lang'))q.set('lang',lang);
  return '/grammar/'+(q.size?'?'+q:'');
};
const title=x=>text(lang==='he'&&x.title_he||x.title);
const name=x=>lang==='he'&&x.title_he||x.title;
export const hebrew=(s,tag='p')=>el(tag,{lang:'he',dir:'rtl',class:'hebrew'},s);
// One recording at a time. A second press stops it.
const player=new Audio();
let pressed=null;
const release=()=>{pressed?.setAttribute('aria-pressed','false');pressed=null;};
player.onended=release;
export const quiet=()=>{player.pause();release();};
export function sound(url,he,cls='',face=icon('audio')){
  if(!url)return null;
  const b=el('button',{type:'button',class:'play '+cls,'aria-label':t('listen')+': '+he,title:t('listen'),'aria-pressed':'false',onclick:async()=>{
    const again=pressed===b;
    release();player.pause();
    if(again)return;
    pressed=b;b.setAttribute('aria-pressed','true');b.removeAttribute('data-failed');
    player.src=url;
    try{await player.play();}
    catch(e){
      if(e.name==='AbortError'||pressed!==b)return;
      release();b.title=t('noSound');b.dataset.failed='true';
      ($('soundNote')||$('status')).textContent=t('noSound');
    }
  }},face);
  return b;
}
const why=x=>({
  topic:()=>t('whyTopic'),step:()=>t('whyStep'),text:()=>t('whyText',x.line),
  lesson:()=>x.from>1?t('whyFrom',x.from,x.of):t('whyLesson')+(x.level_unknown?' '+t('lessonLevel',t(x.level))+'.':'')
})[x.kind]();
function starter(a,x,cls){
  if(x.kind==='text')return link(t('open'),x.link,'btn '+cls,null,true);
  if(x.kind==='topic')return link(t('begin'),topicHref(x.id),'btn '+cls);
  if(x.kind==='step')return button(t('begin'),()=>a.go('today'),cls);
  return button(t('begin'),()=>openPractice(a,{lesson:x.id,from:x.from}),cls);
}
const option=(a,x)=>div('listRow',div('grow',title(x),hint(why(x))),starter(a,x,'secondary'));

// With a plan the approved step already leads the page. The warm-up and a video excerpt are added.
export function sessionPanel(a,{plan=false}={}){
  const root=div('stack session');
  let length;
  async function load(focusTime){
    root.setAttribute('aria-busy','true');
    let data;
    try{data=await a.request('/today'+(length?'?minutes='+length:''));}
    catch(e){
      if(!root.isConnected)return;
      root.setAttribute('aria-busy','false');
      if(e.code==='SESSION')return a.fail(e);
      return root.replaceChildren(card(p(t('sessionFailed')),row(button(t('tryAgain'),()=>load(),'secondary'))));
    }
    if(!root.isConnected)return;
    root.setAttribute('aria-busy','false');
    const warm=data.warm_up;
    const warmWhy=warm&&t(warm.again?'whyAgain':'whyCheck');
    const clip=clipCard({minutes:data.minutes,level:a.board?.plan?.program.level});
    if(plan){
      root.replaceChildren(...(warm?[card(eyebrow(t('warmupTitle')),el('h2',{},title(warm)),hint(warmWhy),warm.mistake&&text(warm.mistake,'p'),
        row(link(t('begin'),topicHref(warm.id),'btn secondary','play')))]:[]),clip);
      return;
    }
    const lead=warm||data.items[0],others=data.items.filter(x=>x!==lead);
    const choices=div('timeChoices',[10,20,30,45].map(n=>button(minutes(n),()=>{length=n;load(true);},'timeChoice',null,{'aria-pressed':String(n===data.minutes)})));
    root.replaceChildren(
      lead?div('hero',div('visual'),div('heroBody',eyebrow(t('sessionToday')+' · '+minutes(data.minutes)),
        el('h1',{class:'lessonHeadline'},title(lead)),p(warm?warmWhy:why(lead),'briefTask'),
        row(warm?link(t('begin'),topicHref(warm.id),'btn accent','play'):starter(a,lead,'accent')))):null,
      card(hint(t('timeToday')),choices,others.length>0&&heading(t('alsoToday')),others.map(x=>option(a,x)),
        data.due>0&&div('listRow',div('grow',text(t('repeatWords')),hint(t('repeatWordsHint'))),link(t('openIt'),'/library.html#review','btn secondary',null,true))),
      clip);
    if(focusTime)root.querySelector('.timeChoice[aria-pressed=true]')?.focus();
  }
  queueMicrotask(()=>load());
  return root;
}

// A step that is a grammar topic or a ready lesson opens at once.
export const studyLink=x=>/^\/(?:grammar|plan)\/\?/.test(x.link||'')?x.link+(new URL(location.href).searchParams.has('lang')?'&lang='+lang:''):null;
// Every ready lesson, by level. The one in progress comes first.
export function lessonsPage(a){
  const root=div('stack');
  const act=x=>div('actions',button(t(x.state==='open'?'goOn':x.state==='done'?'once':'begin'),()=>openPractice(a,{lesson:x.id,from:x.from}),x.state==='open'?'primary':'secondary','play'));
  const one=x=>div('panel lessonCard',div('chips',hint([minutes(x.minutes)+(x.halves?' '+t('twoHalves',minutes(x.halves[0])):''),lang==='he'&&x.topic.title_he||x.topic.title].join(' · ')),x.state==='done'&&badge(t('passed'),'positive')),
    el('h3',{},title(x)),lang!=='he'&&el('p',{class:'lessonHe',lang:'he',dir:'rtl'},x.title_he),text(x.goal,'p'),
    x.state==='open'&&hint(t('whyFrom',x.from,x.of)),act(x),fold(t('lessonInChat'),copyPrompt(t('chatLesson',x.title))));
  async function load(){
    root.setAttribute('aria-busy','true');
    let list;
    try{list=(await a.request('/lessons')).lessons;}
    catch(e){
      if(!root.isConnected)return;
      root.setAttribute('aria-busy','false');
      if(e.code==='SESSION')return a.fail(e);
      return root.replaceChildren(card(p(t('sessionFailed')),row(button(t('tryAgain'),load,'secondary'))));
    }
    if(!root.isConnected)return;
    root.setAttribute('aria-busy','false');
    const open=list.filter(x=>x.state==='open'),rest=list.filter(x=>x.state!=='open');
    root.replaceChildren(div('intro',heading(t('lessons'),1),p(t('lessonsAbout')),lang!=='ru'&&info(t('russianContent'))),
      open.length?div('stack',heading(t('startedLesson')),div('lessonGrid',open.map(one))):'',
      ...[...new Set(rest.map(x=>x.level))].map(level=>div('stack',heading(t(level)),div('lessonGrid',rest.filter(x=>x.level===level).map(one)))));
  }
  queueMicrotask(load);
  return root;
}

export const plain=s=>String(s).normalize('NFKD').replace(/[\u0591-\u05bd\u05bf-\u05c7\u0300-\u036f]/g,'').replace(/[\u05be-]/g,' ')
  .replace(/[^\p{L}\p{N}\s]/gu,'').replace(/\s+/g,' ').trim().toLowerCase();
// The learner types without vowel marks. Both spellings of each word are right: דברתי and דיברתי.
export function same(mine,he,spelled){
  const a=mine.split(' '),b=plain(he).split(' '),c=spelled?plain(spelled).split(' '):b;
  return a.length===b.length&&a.every((w,i)=>w===b[i]||w===c[i]);
}
// An answer written as it sounds, in Russian letters: э and е, й and и, ей and е, я and йа are not told apart, doubled letters count once.
const flat=s=>plain(s).replace(/э/g,'е').replace(/ы/g,'и').replace(/я/g,'иа').replace(/ю/g,'иу').replace(/h/g,'х').replace(/[ьъ' ]/g,'').replace(/(.)\1/g,'$1').replace(/еи|ие/g,'е');
export const soundsLike=(mine,sounds=[])=>/[а-я]/.test(plain(mine))&&!/[א-ת]/.test(mine)&&sounds.some(x=>flat(x)===flat(mine));
// A choice settles at the first answer: the explanation follows either way.
export function choice(a,{ask,options,answer,note,extra,before},done){
  const feedback=div('stack feedback');feedback.setAttribute('role','status');
  // The right answer has no usual place.
  options=options.map(o=>[Math.random(),o]).sort((x,y)=>x[0]-y[0]).map(x=>x[1]);
  const list=options.map(o=>{
    const b=el('button',{type:'button',class:'btn secondary option',onclick:()=>{
      if(list[0].disabled)return;
      const ok=o===answer;
      list.forEach((x,i)=>{x.disabled=true;if(options[i]===answer)x.classList.add('good');});
      if(!ok)b.classList.add('bad');
      feedback.replaceChildren(badge(t(ok?'right':'notRight'),ok?'positive':'amber'),note?ru(note):'',extra?.()||'');
      a.mark();done({ok,ask});
    }},ru(o,'span'));
    return b;
  });
  return div('exercise',ru(ask,'p','ask'),before,el('div',{class:'choices',role:'group','aria-label':t('chooseOne')},list),feedback);
}
// The whole tense at once. Every wrong cell can be corrected, the mark counts the first check.
export function grid(a,{ask,cells,forms=[]},done){
  const feedback=div('stack feedback');feedback.setAttribute('role','status');
  let first=true,closed=false;
  const lines=cells.map(c=>({c,box:input('answer','',{'aria-label':c.label,maxlength:40,autocapitalize:'off',spellcheck:'false'}),out:el('span',{class:'gridNote'})}));
  const strip=s=>plain(s).replace(/^(אני|אתה|את|הוא|היא|אנחנו|אתם|אתן|הם|הן) /,'');
  const finish=ok=>{closed=true;tools.remove();a.mark();done({ok,ask});};
  function test(){
    let good=0;
    for(const x of lines){
      const mine=strip(x.box.value),ok=!!mine&&same(mine,x.c.he,x.c.plain,x.c.also);
      const near=!ok&&mine&&forms.find(f=>same(mine,f.he,f.plain));
      x.box.dataset.ok=String(ok);x.box.setAttribute('aria-invalid',String(!ok));
      x.out.replaceChildren(ok?hebrew(x.c.he,'span'):near?near.label:'');
      if(ok)good++;
    }
    feedback.replaceChildren(badge(good+' / '+lines.length,good===lines.length?'positive':'amber'));
    if(good===lines.length)finish(first);
    first=false;
  }
  function show(){for(const x of lines){x.box.readOnly=true;x.out.replaceChildren(hebrew(x.c.he,'span'));}finish(false);}
  const tools=div('actions',button(t('testAnswer'),test,'secondary'),button(t('showAnswer'),show,'quiet'));
  for(const x of lines)x.box.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&!closed){e.preventDefault();test();}};
  return div('exercise',ru(ask,'p','ask'),div('gridTask',lines.map(x=>el('label',{},el('span',{},x.c.label),x.box,x.out))),tools,feedback);
}
// Words to put in columns: each word gets its own answer, all are checked together.
export function sorting(a,{ask,groups,items,note},done){
  const feedback=div('stack feedback');feedback.setAttribute('role','status');
  const picks=items.map(()=>null);
  const rows=items.map((x,i)=>{
    const buttons=groups.map((g,n)=>el('button',{type:'button',class:'btn quiet option','aria-pressed':'false',onclick:()=>{
      if(tools.isConnected){picks[i]=n;buttons.forEach((b,k)=>b.setAttribute('aria-pressed',String(k===n)));}
    }},ru(g,'span')));
    return {node:el('div',{class:'sortRow',role:'group'},hebrew(x.he,'span'),div('choices',buttons)),buttons};
  });
  const tools=div('actions',button(t('testAnswer'),()=>{
    if(picks.includes(null))return feedback.replaceChildren(p(t('sortAll')));
    let good=0;
    rows.forEach((r,i)=>r.buttons.forEach((b,n)=>{b.disabled=true;if(n===items[i].group){b.classList.add('good');if(picks[i]===n)good++;}else if(picks[i]===n)b.classList.add('bad');}));
    feedback.replaceChildren(badge(good+' / '+items.length,good===items.length?'positive':'amber'),note?ru(note):'');
    tools.remove();a.mark();done({ok:good===items.length,ask});
  },'secondary'));
  return div('exercise',ru(ask,'p','ask'),div('sorting',rows.map(r=>r.node)),tools,feedback);
}
// One exercise. An exact match is marked by the page, anything else by the learner after seeing the sample.
export function exercise(a,{ask,he,answers,accepted=[],spelled=[],sounds=[],forms=[],hints=[],errors={},note,extra},done){
  const answer=input('answer','',{'aria-label':t('yourAnswer'),placeholder:t('yourAnswer'),maxlength:300,autocapitalize:'off',spellcheck:'false'});
  const feedback=div('stack feedback');feedback.setAttribute('role','status');
  const tools=div('actions');
  let hinted=0,peeked=false,closed=false,missed=false;
  const settle=ok=>{
    if(closed)return;
    closed=true;answer.readOnly=true;tools.remove();a.mark();
    done({ok,ask:ask||he});
  };
  const samples=()=>[...answers.map((x,i)=>!/[א-ת]/.test(x)?text(x,'p'):sounds[i]?div('pair',hebrew(x),text(sounds[i],'p','hint')):hebrew(x)),extra?.()||''];
  function reveal(){
    const verdict=row(button(t('mineRight'),()=>{verdict.replaceWith(badge(t('right'),'positive'));settle(!peeked);},'secondary'),
      button(t('mineWrong'),()=>{verdict.replaceWith(badge(t('marked'),'amber'));settle(false);},'quiet'));
    tools.hidden=true;
    feedback.replaceChildren(...samples(),note?ru(note,'p','hint'):'',...(peeked?[badge(t('marked'),'amber')]:[hint(t('compare')),verdict]));
    if(peeked)settle(false);
  }
  function test(){
    if(closed||tools.hidden)return;
    const mine=plain(answer.value);
    if(!mine)return answer.focus();
    if([...answers,...accepted].some((x,i)=>same(mine,x,spelled[i]))||soundsLike(answer.value,sounds)){
      feedback.replaceChildren(badge(t('right'),'positive'),...samples(),note?ru(note,'p','hint'):'');
      return settle(hinted===0&&!missed);
    }
    const known=Object.entries(errors).find(([x])=>plain(x)===mine);
    if(known)return feedback.replaceChildren(ru(known[1]));
    // A form of the same verb in another person or tense: the learner knows the verb, so the page says which form it is.
    const near=forms.filter(f=>same(mine.replace(/^(אני|אתה|את|הוא|היא|אנחנו|אתם|אתן|הם|הן) /,''),f.he,f.plain));
    if(near.length){missed=true;return feedback.replaceChildren(p(t('wrongForm',near.map(f=>f.label).join('; '))));}
    reveal();
  }
  const clue=hints.length>0&&button(t('getHint'),()=>{
    feedback.replaceChildren(ru(hints[hinted++]));
    if(hinted>=hints.length)clue.remove();
  },'quiet');
  tools.append(...[button(t('testAnswer'),test,'secondary'),clue,button(t('showAnswer'),()=>{peeked=true;reveal();},'quiet')].filter(Boolean));
  answer.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();test();}};
  return div('exercise',ask&&ru(ask,'p','ask'),he&&hebrew(he),answer,tools,feedback);
}
export function table(caption,cells,labels=x=>x){
  return el('table',{class:'forms'},el('caption',{},caption),el('tbody',{},Object.entries(cells).map(([k,v])=>
    el('tr',{},el('th',{scope:'row',dir:'auto'},labels(k)),el('td',{lang:'he',dir:'rtl'},v)))));
}
export const mistakes=list=>list.map(x=>div('note',el('p',{lang:'he',dir:'rtl',class:'hebrew'},el('s',{},x.wrong),' ',el('strong',{},x.right)),
  ru(x.why_ru||x.why,'p','hint')));

const address=params=>{
  const here=new URL('/plan/',location.origin);
  if(new URL(location.href).searchParams.has('lang'))here.searchParams.set('lang',lang);
  for(const [k,v] of Object.entries(params))here.searchParams.set(k,v);
  history.replaceState(null,'',here.href);
};
export async function openPractice(a,{lesson,from=1}){
  if(a.busy)return;
  let data;
  try{data=await a.request('/practice?lesson='+encodeURIComponent(lesson));}
  catch(e){return a.fail(e);}
  const started=Date.now();
  // A day of a theme has its own page. The grammar pages share this file and do not need it.
  const day=!!data.lesson.kind,{dayPage}=day?await import('./life.js?v=1138'):{};
  const opened=await a.open('practice',()=>day?dayPage(a,data,from,started):lessonPage(a,data.lesson,from,started));
  if(opened!==false)address({ready:lesson,[day?'day':'stage']:from});
}
const top=(a,...nodes)=>div('intro',row(button(t('back'),()=>a.go(a.tab==='lessons'?'lessons':'today'),'quiet')),...nodes,lang!=='ru'&&info(t('russianContent')));
// A topic finished on its own page arrives here as a draft of this tab. Only its known fields are shown.
export async function finishTopic(a){
  let draft=null;
  try{draft=JSON.parse(sessionStorage.getItem('lp.study.result'));sessionStorage.removeItem('lp.study.result');}catch{/* nothing to confirm */}
  const r=draft?.result;
  if(!r||typeof r.summary!=='string'||!Array.isArray(r.topics)||!(Date.now()-draft.at<6*3600000))return;
  await finish(a,r,Date.now());
}
export async function finish(a,result,started){
  let facts=null;
  try{facts=(await a.request('/facts')).facts;}catch(e){if(e.code==='SESSION')return a.fail(e);}
  const spent=Math.round((Date.now()-started)/60000);
  a.dirty=false;
  a.open('result',()=>journalForm(a,{payload:{result:{...result,...(spent>0&&spent<=180?{minutes:spent}:{})},facts}}));
}
const short=(s,max)=>s.length>max?s.slice(0,max-1)+'…':s;
function lessonPage(a,x,from,started){
  const root=div('stack'),marks=new Map();
  let at=Math.min(Math.max(1,Math.trunc(+from)||1),x.stages.length),reached=at;
  const exerciseOf=(id,spec,known)=>{
    const k=Array.isArray(known)?{accept:known}:known||{};
    // Up to three answers are shown as samples, the others are only accepted.
    const right=k.accept||k.accept_ru||[];
    return exercise(a,{...spec,answers:right.slice(0,3),accepted:right.slice(3),hints:k.hints,errors:k.errors,sounds:k.sounds,note:k.note},m=>marks.set(at+':'+id,m));
  };
  // Hebrew with its recording beside it. Older lessons have no recordings.
  const voiced=(audio,he,...rest)=>{
    const play=[audio].flat().map((url,i)=>sound(url,[he].flat()[i]||[he].flat()[0])).filter(Boolean),pair=div('pair',hebrew([he].flat().join(' / ')),...rest);
    return play.length?div('sentence',div('sounds',play),pair):pair;
  };
  function body(s){
    const l=s.learner,c=s.coach_only,more=at===x.stages.length&&x.more,easy=x.level==='alef';
    const heard=(lines,ruLines)=>div('stack',lines.map((y,i)=>voiced(y.audio,y.he,y.translit&&text(y.translit,'p','hint'),text(ruLines[i],'p','hint'))));
    return [ru(l.task),easy&&(c.accept||l.items)&&hint(t('soundsHint')),
      l.he?.map(e=>div('stack',e.for&&hint(t(e.for==='m'?'forMan':'forWoman')),voiced(e.audio,e.he,text(e.translit,'p','hint')))),
      c.accept&&exerciseOf('try',{},c),
      l.words&&fold(t('newWords'),div('stack',l.words.map(w=>div('pair',hebrew(w.he),text(w.translit+' · '+w.ru,'p','hint'))))),
      l.listen&&[l.recording&&div('hearAll',sound(l.recording,t('hearAll')),text(t('hearAll'))),l.recording&&hint(t('hearHint'))],
      l.text&&div('reading',l.text.map(line=>hebrew(line))),
      l.read&&[l.recording&&div('hearAll',sound(l.recording,t('hearText')),text(t('hearText'))),
        fold(t('readAloud'),div('stack',l.read.map((y,i)=>voiced(y.audio,l.text[i],text(y.translit,'p','hint')))))],
      c.translation&&!l.listen&&fold(t('translation'),c.translation.map(line=>text(line,'p'))),
      l.questions?.map(q=>exerciseOf(q.id,q.he?{he:q.he,...(easy?{ask:q.ru}:{})}:{ask:q.ru},c.answers[q.id])),
      l.listen&&fold(t('heardLines'),heard(l.listen,c.translation)),
      l.items?.map(q=>exerciseOf(q.id,{ask:q.ask,he:q.he},c.answers[q.id])),
      c.rule&&fold(t('showRule'),div('stack',ru(c.rule),c.forms&&div('tables',c.forms.map(f=>table(el('span',{},el('bdi',{lang:'he',dir:'rtl'},f.verb),' · ',text(f.ru)),f.cells,k=>c.cell_labels[k]||k))),
        c.pitfalls&&mistakes(c.pitfalls))),
      c.opening&&div('stack',info(t('talkHint')),eyebrow(t('tutorSays')),voiced(c.audio,c.opening_f?[c.opening,c.opening_f]:c.opening,c.opening_translit&&text(c.opening_translit,'p','hint'),text(c.opening_ru,'p','hint')),
        x.half?fold(t('nextLines'),div('stack',c.follow_up.map(q=>voiced(q.audio,q.m===q.f?q.m:[q.m,q.f],q.translit&&text(q.translit,'p','hint'),text(q.ru,'p','hint'))))):
          c.follow_up.map(q=>div('pair',hebrew(q.m===q.f?q.m:q.m+' / '+q.f),text(q.ru,'p','hint'))),
        fold(t('sampleAnswer'),x.half&&hint(t('sampleHis')),c.sample.map((line,i)=>c.sample_translit?div('pair',hebrew(line),text(c.sample_translit[i],'p','hint')):hebrew(line)),c.success&&x.half&&ru(c.success,'p','hint'))),
      at===x.half&&info(t('halfDone',minutes(x.halves[1]))),
      x.clip&&at===x.stages.length&&clipCard({minutes:5,level:a.board?.plan?.program.level||x.level,situation:x.clip}),
      more&&div('stack moreSound',text(more.title,'h3'),ru(more.task),more.recording&&div('hearAll',sound(more.recording,t('hearRecording')),text(t('hearRecording'))),
        more.questions.map(q=>exercise(a,{ask:q.ru,answers:more.answers[q.id].accept_ru},()=>{})),
        fold(t('heardLines'),heard(more.listen,more.translation)))];
  }
  const save=()=>{
    const all=[...marks.entries()].filter(([k])=>x.stages[k.split(':')[0]-1].learner.items).map(e=>e[1]),bad=all.find(m=>!m.ok),g=x.grammar[0];
    const passed=reached===x.stages.length&&!bad;
    finish(a,{summary:t('lessonDone',name(x),reached,x.stages.length),next_step:reached<x.stages.length?t('goOnLesson',reached+1):bad?t('repeatTopic',g.title):'',
      topics:all.length?[{id:g.id,title:g.title,status:passed?'ok':'again',...(bad?{mistake:short(bad.ask,160)}:{})}]:[],
      ready_lesson:{id:x.id,stage:reached,of:x.stages.length,title:x.title}},started);
  };
  function paint(move){
    const s=x.stages[at-1];
    quiet();
    root.replaceChildren(top(a,eyebrow(t('stageOf',at,x.stages.length)+' · '+minutes(s.minutes)),el('h1',{},title(x)),at===1&&text(x.goal,'p')),
      card(text(s.title,'h2'),...body(s).flat(2).filter(Boolean)),
      div('formActions',row(at<x.stages.length?button(t('goNextStage'),()=>{at++;reached=Math.max(reached,at);paint(true);},'primary'):button(t('finishSession'),save,'primary','success'),
        at<x.stages.length?button(t('finishSession'),save,'secondary'):button(t('previousStage'),()=>{at--;paint(true);},'secondary'))));
    if(move){address({ready:x.id,stage:at});window.scrollTo(0,0);const h=root.querySelector('h2');h.tabIndex=-1;h.focus({preventScroll:true});}
  }
  paint();
  return root;
}
