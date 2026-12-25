import {$,t,dictionary,lang,keys,language,localeNames,storage,el,div,p,hint,heading,eyebrow,row,card,badge,button,link,text,input,
  select,fold,info,icon,date,sections} from '/plan/ui.js?v=1124';
import {exercise,choice,grid,sorting,table,mistakes,ru,hebrew,plain,topicHref} from '/plan/today.js?v=1124';

// Grammar of the Reading room: the same cards a tutor uses, open to everyone.
// Marks of a signed-in learner come from confirmed sessions; answers leave this page only as a summary to confirm.
dictionary({
  grammar:'Грамматика|Grammar|דקדוק',
  grammarAbout:'Темы от алефа до бет, в порядке изучения. В каждой: правило, примеры с озвучкой, частые ошибки и задания.|Topics from alef to bet, in study order. Each has a rule, spoken examples, usual mistakes and exercises.|נושאים מאלף עד בית, לפי סדר הלימוד. בכל נושא: כלל, דוגמאות מוקלטות, טעויות נפוצות ותרגילים.',
  toTopics:'К темам|To the topics|אל הנושאים',
  findTopic:'Найти тему|Find a topic|חיפוש נושא',
  findExample:'Например: будущее время|For example: עתיד|למשל: עתיד',
  nothingFound:'Такой темы пока нет.|There is no such topic yet.|עדיין אין נושא כזה.',
  topicsFound:'Найдено тем: {0}|Topics found: {0}|נושאים שנמצאו: {0}',
  topicNumber:'Тема {0} из {1}|Topic {0} of {1}|נושא {0} מתוך {1}',
  hasLesson:'Есть урок|Has a lesson|יש שיעור',
  markOk:'Получается|Going well|הולך טוב',
  markAgain:'Повторить|Review|לחזרה',
  lastTime:'Последний раз: {0}|Last time: {0}|בפעם האחרונה: {0}',
  firstKnow:'Сначала повторите|Review first|כדאי לחזור קודם',
  rule:'Правило|Rule|הכלל',
  listen:'Послушать|Listen|האזנה',
  noSound:'Не удалось включить запись. Проверьте подключение.|Could not play the recording. Check your connection.|לא ניתן להשמיע את ההקלטה. בדקו את החיבור.',
  voiceNote:'Записи сделаны синтезатором речи.|The recordings are synthesised speech.|ההקלטות נוצרו בדיבור ממוחשב.',
  beforeTopic:'Предыдущая|Previous|הקודם',
  afterTopic:'Следующая|Next|הבא',
  chapter:'Глава по частям|The chapter in parts|הפרק לפי חלקים',
  inShort:'Коротко|In short|בקצרה',
  partCount:'Глава, частей: {0}|Chapter, parts: {0}|פרק, חלקים: {0}',
  partOf:'Часть {0} из {1}|Part {0} of {1}|חלק {0} מתוך {1}',
  partDone:'Верно {0} из {1}|{0} of {1} correct|{0} מתוך {1} נכונות',
  partSummary:'Глава «{0}», часть «{1}». Верно {2} из {3}.|Chapter “{0}”, part “{1}”. {2} of {3} correct.|הפרק ״{0}״, החלק ״{1}״. נכונות {2} מתוך {3}.',
  partRead:'Глава «{0}», часть «{1}».|Chapter “{0}”, part “{1}”.|הפרק ״{0}״, החלק ״{1}״.',
  goOnPart:'Продолжить с части «{0}».|Continue with “{0}”.|להמשיך בחלק ״{0}״.',
  againPart:'Повторить часть «{0}».|Review “{0}”.|לחזור על החלק ״{0}״.',
  toChapter:'К главе|To the chapter|אל הפרק',
  taskSound:'Запись к заданию|Recording for the exercise|הקלטה לתרגיל',
  tapForm:'Нажмите на форму, чтобы её послушать.|Tap a form to hear it.|לחצו על צורה כדי לשמוע אותה.',
  reportTitle:'Заметили ошибку?|Found a mistake?|מצאתם טעות?',
  reportWhat:'Что неверно или непонятно|What is wrong or unclear|מה שגוי או לא ברור',
  reportHint:'Напишите, что неверно или непонятно. Сообщение придёт без вашего имени.|Write what is wrong or unclear. The message comes without your name.|כתבו מה שגוי או לא ברור. ההודעה נשלחת בלי שמכם.',
  reportSend:'Отправить|Send|שליחה',
  reportSent:'Спасибо, сообщение получено.|Thank you, the message has arrived.|תודה, ההודעה התקבלה.',
  reportShort:'Напишите хотя бы пару слов.|Write at least a few words.|כתבו לפחות כמה מילים.',
  reportFailed:'Не удалось отправить. Попробуйте позже.|Could not send. Try again later.|השליחה נכשלה. נסו שוב מאוחר יותר.',
  noMarks:'Без огласовок|Without vowel marks|בלי ניקוד',
  inSpeech:'В речи|In speech|בדיבור',
  hearIt:'Примеры из видео|Examples from videos|דוגמאות מסרטונים',
  trainer:'Тренажёр форм|Form trainer|אימון צורות',
  trainerAbout:'Десять случайных форм из этой главы. Подходы можно повторять без ограничений.|Ten random forms from this chapter. Repeat as often as you like.|עשר צורות אקראיות מהפרק. אפשר לחזור ללא הגבלה.',
  startTrainer:'Начать подход|Start a round|להתחיל סבב',
  moreTrainer:'Ещё подход|Another round|עוד סבב',
  nextForm:'Дальше|Next|הבא',
  trainerDone:'Верно с первого раза: {0} из {1}.|Correct at the first try: {0} of {1}.|נכון בניסיון ראשון: {0} מתוך {1}.',
  explainedIn:'Объяснение: {0}|Explained in: {0}|הסבר: {0}',
  basedOn:'Сверено с пособием: {0}|Checked against: {0}|נבדק מול הספר: {0}',
  wayToSave:'Итог попадёт в дневник после вашего подтверждения.|The summary goes to your journal after you confirm it.|הסיכום יישמר ביומן אחרי אישור שלכם.',
  planGoes:'В занятии плана есть ещё часть: переходите к следующей.|Your plan session has another part: go on to the next one.|במפגש בתוכנית יש עוד חלק: המשיכו לחלק הבא.',
  planEnds:'Это последняя часть занятия по плану. Завершите его кнопкой ниже.|This is the last part of your plan session. Finish it with the button below.|זה החלק האחרון במפגש שבתוכנית. סיימו אותו בכפתור למטה.',
  loadFailed:'Не удалось загрузить страницу. Проверьте подключение и повторите.|Could not load the page. Check your connection and retry.|טעינת העמוד נכשלה. בדקו את החיבור ונסו שוב.',
  toContent:'К содержанию|Skip to content|לתוכן',
  themeButton:'Сменить тему|Switch theme|החלפת ערכת צבעים',
  languageButton:'Язык|Language|שפה',
  privacyLink:'Конфиденциальность|Privacy|פרטיות'
});
const main=$('content'),here=new URL(location.href);
const wanted=here.searchParams.get('topic'),wantedPart=here.searchParams.get('part'),lastPart=here.searchParams.get('to');
const partHref=(id,part)=>topicHref(id)+'&part='+encodeURIComponent(part);
// Which parts went well is remembered on this device only. The journal gets a summary the learner confirms.
const PARTS='lp.grammar.parts';
const readParts=()=>{try{return JSON.parse(storage.get(PARTS))||{};}catch{return {};}};
let marks=new Map(),dirty=false,redraw=()=>{};
document.documentElement.dataset.theme=storage.get('lp.plan.theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');

const title=x=>lang==='he'&&x.title_he?text(x.title_he):ru(x.title,'span'),name=x=>lang==='he'&&x.title_he||x.title;
function chrome(){
  language(lang);
  $('skip').textContent=t('toContent');
  const picker=select('lang',lang,keys,k=>localeNames[k],e=>{
    storage.put('app.locale',e.target.value);
    const next=new URL(location.href);next.searchParams.set('lang',e.target.value);location.replace(next.href);
  });
  picker.setAttribute('aria-label',t('languageButton'));
  const page=document.documentElement;
  const dark=button('',()=>{
    page.dataset.theme=page.dataset.theme==='dark'?'light':'dark';
    storage.put('lp.plan.theme',page.dataset.theme);
    dark.setAttribute('aria-pressed',String(page.dataset.theme==='dark'));
  },'quiet','theme',{'aria-label':t('themeButton'),title:t('themeButton'),'aria-pressed':String(page.dataset.theme==='dark')});
  $('header').replaceChildren(div('top',link('LinguistPro','/','brand','mark-product'),link(t('room'),'/library.html','backAssistant','mark-room'),link(t('assistantTab'),'/assistant.html?plan_access=2','backAssistant next','mark-mentor'),div('options',dark,picker)));
  $('nav').setAttribute('aria-label',t('sections'));$('nav').replaceChildren(...sections('grammar'));
  $('footer').replaceChildren(row(link(t('room'),'/library.html','quiet','mark-room'),link(t('assistantTab'),'/assistant.html?plan_access=2','quiet','mark-mentor')),
    row(link(t('privacyLink'),'/privacy.html','quiet')));
}
async function get(url,csrf){
  const r=await fetch(url,{credentials:'same-origin',headers:csrf?{'X-LP-CSRF':csrf}:{}});
  if(!r.ok)throw Object.assign(Error('HTTP '+r.status),{status:r.status});
  return r.json();
}
// The page works without an account, so a failure here changes nothing on the screen.
async function readMarks(){
  let next=new Map();
  try{
    const me=await get('/api/auth/me');
    if(me.user&&me.csrf)next=new Map((await get('/api/me/learning-plan/topics',me.csrf)).marks.map(x=>[x.id,x]));
  }catch{/* a guest, or offline */}
  marks=next;redraw();
}
const status=x=>x&&badge(t(x.status==='ok'?'markOk':'markAgain'),x.status==='ok'?'positive':'amber');

const player=new Audio();
let pressed=null;
const release=()=>{pressed?.setAttribute('aria-pressed','false');pressed=null;};
player.onended=release;
function sound(url,he,cls='',face=icon('audio')){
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
      $('soundNote').textContent=t('noSound');
    }
  }},face);
  return b;
}

function listPage(topics){
  const box=div('stack'),count=el('p',{class:'hint',role:'status'});
  const field=input('q',here.searchParams.get('q')||'',{type:'search','aria-label':t('findTopic'),placeholder:t('findExample'),maxlength:60});
  const cardOf=(x,i)=>el('a',{class:'topicCard',href:topicHref(x.id)},el('span',{class:'number','aria-hidden':'true'},String(i+1)),
    el('span',{class:'name'},title(x)),lang!=='he'&&el('span',{class:'hebrewName',lang:'he',dir:'rtl'},x.title_he),
    (marks.has(x.id)||x.lesson||x.parts>0)&&el('span',{class:'chips'},status(marks.get(x.id)),
      (x.parts>0||x.lesson)&&el('span',{class:'hint'},[x.parts>0&&t('partCount',x.parts),x.lesson&&t('hasLesson')].filter(Boolean).join(' · '))));
  function draw(){
    const words=plain(field.value).replace(/ё/g,'е').split(' ').filter(Boolean);
    // Beginnings of words: «будущ» finds «Будущее время», and a final letter typed differently is forgiven.
    const fits=x=>{const known=(x.find+' '+plain(x.title)).replace(/ё/g,'е').split(/[^\p{L}\p{N}]+/u);
      return words.every(w=>known.some(k=>k.startsWith(w.length>5?w.slice(0,-1):w)));};
    const shown=topics.map((x,i)=>[x,i]).filter(([x])=>fits(x));
    count.textContent=words.length?shown.length?t('topicsFound',shown.length):t('nothingFound'):'';
    box.replaceChildren(...[...new Set(shown.map(([x])=>x.level))].map(level=>el('section',{class:'stack'},heading(t(level)),
      div('topics',shown.filter(([x])=>x.level===level).map(([x,i])=>cardOf(x,i))))));
  }
  field.oninput=draw;redraw=draw;draw();
  return div('stack',div('intro',heading(t('grammar'),1),p(t('grammarAbout')),lang!=='ru'&&info(t('russianContent'))),div('stack finder',field,count),box);
}
const near=(o,cls,label,href)=>o&&el('a',{class:cls,href},el('span',{class:'hint'},t(label)),title(o));
const spoken=e=>div('sentence',sound(e.audio,e.he)||el('span'),div('pair',hebrew(e.he),text(e.ru,'p','hint')));
const taskOf=(k,done)=>{
  const extra=()=>[sound(k.audio,k.answer),k.from&&el('p',{class:'hint'},link(t('explainedIn',name(k.from)),partHref(wanted,k.from.id)))].filter(Boolean);
  const more=()=>{const list=extra();return list.length?div('actions',...list):null;};
  const page={mark(){dirty=true;}};
  if(k.grid)return grid(page,{ask:k.ask_ru,cells:k.grid,forms:k.forms},done);
  if(k.items)return sorting(page,{ask:k.ask_ru,groups:k.groups,items:k.items,note:k.note_ru},done);
  return k.options?choice(page,{ask:k.ask_ru,before:k.hear&&div('actions',sound(k.hear,t('taskSound'))),options:k.options,answer:k.answer,note:k.note_ru,extra:more},done):
    exercise(page,{ask:k.ask_ru,...(k.forms?{answers:[k.answer],accepted:k.also}:{answers:[k.answer,...(k.also||[])]}),spelled:k.plain,forms:k.forms,note:k.note_ru,extra:more},done);
};
// A table wider than the screen scrolls inside its own frame.
function wide(caption,head,rows){
  return el('div',{class:'wide',tabindex:'0',role:'region','aria-label':caption},el('table',{class:'forms matrix'},el('caption',{},caption),
    el('thead',{},el('tr',{},head.map(h=>el('th',{scope:'col'},h)))),el('tbody',{},rows.map(r=>el('tr',{},r)))));
}
const cell=s=>/[а-яё]/i.test(s)?ru(s,'span'):el('bdi',{lang:'he',dir:'rtl'},s);
const written=c=>[el('span',{class:'pointed'},c.he),el('span',{class:'unpointed'},c.plain||c.he)];
function trainer({cells,verbs}){
  const box=div('stack');
  const pool=verbs.flatMap(v=>v.forms.filter(f=>cells.includes(f.cell)).map(f=>({v,f})));
  function round(){
    let at=0,good=0;
    const set=[];
    while(set.length<10){const one=pool[Math.floor(Math.random()*pool.length)];if(!set.includes(one))set.push(one);}
    function step(move){
      if(at===set.length)return box.replaceChildren(info(t('trainerDone',good,set.length)),row(button(t('moreTrainer'),round,'secondary')));
      const {v,f}=set[at],next=button(t('nextForm'),()=>{at++;step(true);},'primary');next.hidden=true;
      const twins=v.forms.filter(x=>x.he===f.he);
      box.replaceChildren(p(String(at+1)+' / '+set.length,'hint'),exercise({mark(){}},{ask:v.word+' — '+v.meaning+'. '+f.label[0].toUpperCase()+f.label.slice(1)+'.',answers:[f.he],spelled:[f.plain||f.he],
        forms:v.forms.filter(x=>!twins.includes(x))},m=>{if(m.ok)good++;next.hidden=false;next.focus();}),row(next));
      if(move)box.querySelector('input').focus();
    }
    step(true);
  }
  box.append(hint(t('trainerAbout')),row(button(t('startTrainer'),round,'secondary','play')));
  return card(heading(t('trainer')),box);
}
function formOf(c){
  const face=el('span',{class:'formCell',lang:'he',dir:'rtl'},written(c));
  return sound(c.audio,c.he,'sayForm',face)||face;
}
function blockOf(b){
  if(b.p)return ru(b.p);
  if(b.note)return div('note',ru(b.note));
  if(b.mistakes)return div('stack',heading(t('usualMistakes'),3),mistakes(b.mistakes));
  if(b.examples)return div('stack',b.examples.map(spoken));
  if(b.table)return wide('',b.table.head,b.table.rows.map(r=>r.map((c,i)=>i?el('td',{},cell(c)):el('th',{scope:'row'},cell(c)))));
  if(b.forms)return wide(b.forms.caption,['',...b.forms.columns.map(v=>v.word?el('span',{},el('bdi',{class:'hebrew',lang:'he',dir:'rtl'},v.word),el('br'),v.meaning):v.label)],
    b.forms.rows.map(r=>[el('th',{scope:'row'},r.word?cell(r.word):r.label),...r.cells.map(c=>el('td',{},formOf(c)))]));
  if(b.verbs)return fold([ru(b.verbs.title,'span'),' · '+b.verbs.items.length],div('verbList',b.verbs.items.map(v=>div('sentence',sound(v.audio,v.he)||el('span'),
    div('pair',el('p',{class:'hebrew',lang:'he',dir:'rtl'},written(v)),text(v.meaning,'p','hint'),link(t('hearIt'),v.listen,'hearIt',null,true))))));
  return null;
}
function partPage({topic,part:x}){
  const answers=new Map(),started=Date.now(),score=el('p',{class:'hint',role:'status'});
  const remember=()=>{
    const all=[...answers.values()],good=all.filter(m=>m.ok).length;
    score.textContent=t('partDone',good,x.tasks.length);
    if(all.length<x.tasks.length)return;
    const known=readParts();known[topic.id+'#'+x.id]=good===all.length?'ok':'again';
    storage.put(PARTS,JSON.stringify(known));
  };
  const save=()=>{
    const all=[...answers.values()],good=all.filter(m=>m.ok).length,bad=all.find(m=>!m.ok),spent=Math.round((Date.now()-started)/60000);
    const last=!x.next,done=all.length===x.tasks.length;
    const mistake=bad&&(bad.ask.length>160?bad.ask.slice(0,159)+'…':bad.ask);
    // One good part does not mean that the whole topic is known: only the final check marks it.
    const result={material:name(topic)+' · '+name(x),link:'/grammar/?'+new URLSearchParams({topic:topic.id,part:x.id}),summary:x.tasks.length&&all.length?t('partSummary',name(topic),name(x),good,all.length):t('partRead',name(topic),name(x)),
      next_step:bad?t('againPart',name(x)):x.next?t('goOnPart',name(x.next)):'',
      topics:bad||last&&done&&all.length?[{id:topic.id,title:topic.title,title_he:topic.title_he,status:bad?'again':'ok',...(bad?{mistake}:{})}]:[],
      ...(spent>0&&spent<=180?{minutes:spent}:{})};
    toJournal(result);
  };
  // A plan session may cover several parts. The address keeps the last of them.
  const going=!!lastPart&&lastPart!==x.id&&!!x.next;
  const unpointed=storage.get('lp.grammar.plain')==='1';
  const body=div('stack chapterBody'+(unpointed?' plain':''));
  const toggle=button(t('noMarks'),()=>{
    const on=body.classList.toggle('plain');storage.put('lp.grammar.plain',on?'1':'0');toggle.setAttribute('aria-pressed',String(on));
  },'secondary',null,{'aria-pressed':String(unpointed)});
  const run=x.body.find(b=>b.trainer);
  body.append(...x.body.filter(b=>!b.trainer).map(blockOf).filter(Boolean));
  return div('stack',
    div('intro',row(link(t('toChapter'),topicHref(topic.id),'btn quiet')),el('p',{class:'eyebrow'},title(topic),' · '+t('partOf',x.number,x.of)),el('h1',{},title(x)),
      ru(x.goal),lang!=='ru'&&info(t('russianContent'))),
    card(x.body.some(b=>b.forms||b.verbs)&&row(toggle),body,el('p',{class:'hint',id:'soundNote',role:'status'},(x.body.some(b=>b.forms)?t('tapForm')+' ':'')+t('voiceNote'))),
    run&&trainer(run.trainer),
    x.tasks.length>0&&card(heading(t('exercises')),hint(t('niqqudFree')),x.tasks.map((k,i)=>taskOf(k,m=>{answers.set(i,m);remember();})),score),
    reportBox(topic.id,x.id),
    el('nav',{class:'pager','aria-label':t('chapter')},near(x.previous,'before','beforeTopic',x.previous&&partHref(topic.id,x.previous.id)),near(x.next,'after','afterTopic',x.next&&partHref(topic.id,x.next.id)+(going?'&to='+encodeURIComponent(lastPart):''))),
    lastPart&&info(t(going?'planGoes':'planEnds')),
    div('formActions',row(button(t('finishSession'),save,'primary','success'),hint(t('wayToSave')))));
}
function chapterList(x){
  const known=readParts();
  return card(heading(t('chapter')),ru(x.chapter.intro),el('ol',{class:'parts'},x.chapter.parts.map((s,i)=>{
    const state=known[x.id+'#'+s.id];
    return el('li',{},el('a',{class:'topicCard',href:partHref(x.id,s.id)},el('span',{class:'number','aria-hidden':'true'},String(i+1)),el('span',{class:'name'},title(s)),
      ru(s.goal,'span','hint'),el('span',{class:'chips'},badge(t(s.level)),state&&badge(t(state==='ok'?'markOk':'markAgain'),state==='ok'?'positive':'amber'))));
  })));
}
// Anyone may point at a mistake. Only the words and the page are sent.
function reportBox(topic,part){
  const box=el('textarea',{maxlength:600,rows:3,'aria-label':t('reportWhat')}),state=el('p',{class:'hint',role:'status'});
  const send=button(t('reportSend'),async()=>{
    if(box.value.trim().length<3){state.textContent=t('reportShort');box.focus();return;}
    send.disabled=true;state.textContent='';
    try{
      const r=await fetch('/api/grammar/reports',{method:'POST',credentials:'omit',headers:{'Content-Type':'application/json'},body:JSON.stringify({topic,...(part?{part}:{}),text:box.value.trim()})});
      if(!r.ok)throw new Error(String(r.status));
      box.value='';state.textContent=t('reportSent');
    }catch{state.textContent=t('reportFailed');}
    send.disabled=false;
  },'secondary');
  return fold(t('reportTitle'),div('stack report',hint(t('reportHint')),box,row(send),state));
}
function toJournal(result){
  // The confirmation lives with the journal, on the plan page. This tab only carries the draft there.
  try{sessionStorage.setItem('lp.study.result',JSON.stringify({at:Date.now(),result}));}catch{/* the page opens without a draft */}
  dirty=false;location.assign(lang===storage.get('app.locale')?'/plan/?finish=1':'/plan/?finish=1&lang='+lang);
}
function topicPage(x){
  const answers=new Map(),started=Date.now(),mark=div('stack');
  redraw=()=>{
    const m=marks.get(x.id);
    mark.replaceChildren(...(m?[div('note',row(status(m),hint(t('lastTime',date(m.at,undefined,true)))),m.mistake&&text(m.mistake,'p'))]:[]));
  };
  const cells=f=>Object.fromEntries(f.table.map(c=>[c.label,[c.he,sound(c.audio,c.he,'quietPlay')]]));
  const save=()=>{
    const all=[...answers.values()],good=all.filter(m=>m.ok).length,bad=all.find(m=>!m.ok);
    const ok=all.length===x.tasks.length&&!bad,spent=Math.round((Date.now()-started)/60000);
    const mistake=bad&&(bad.ask.length>160?bad.ask.slice(0,159)+'…':bad.ask);
    const result={material:name(x),link:'/grammar/?'+new URLSearchParams({topic:x.id}),summary:all.length?t('topicDone',name(x),good,all.length):t('topicRead',name(x)),next_step:all.length&&!ok?t('repeatTopic',name(x)):'',
      topics:all.length?[{id:x.id,title:x.title,title_he:x.title_he,status:ok?'ok':'again',...(bad?{mistake}:{})}]:[],
      ...(spent>0&&spent<=180?{minutes:spent}:{})};
    toJournal(result);
  };
  const page=div('stack',
    div('intro',row(link(t('toTopics'),topicHref(),'btn quiet')),eyebrow(t(x.level)+' · '+t('topicNumber',x.number,x.of)),el('h1',{},title(x)),
      lang!=='he'&&el('p',{class:'titleHe',lang:'he',dir:'rtl'},x.title_he),lang!=='ru'&&info(t('russianContent'))),
    mark,
    x.chapter&&chapterList(x),
    card(heading(t(x.chapter?'inShort':'rule')),ru(x.rule),x.requires.length>0&&div('note',eyebrow(t('firstKnow')),row(...x.requires.map(r=>link(title(r),topicHref(r.id)))))),
    card(heading(t('examples')),x.examples.map(spoken),el('p',{class:'hint',id:'soundNote',role:'status'},t('voiceNote')),
      x.mistakes.length>0&&[heading(t('usualMistakes')),mistakes(x.mistakes)],
      x.forms.length>0&&fold(t('formTables'),div('tables',x.forms.map(f=>table(el('span',{},el('bdi',{lang:'he',dir:'rtl'},f.word),' · ',text(f.meaning)),cells(f)))))),
    card(heading(t('exercises')),hint(t('niqqudFree')),x.tasks.map((k,i)=>taskOf(k,m=>answers.set(i,m)))),
    x.lessons.length>0&&card(heading(t('readyLessons')),x.lessons.map(l=>div('listRow',div('grow',title(l),text(l.goal,'p','hint')),
      link(t('begin'),'/plan/?ready='+encodeURIComponent(l.id),'btn secondary')))),
    el('nav',{class:'pager','aria-label':t('grammar')},near(x.previous,'before','beforeTopic',x.previous&&topicHref(x.previous.id)),near(x.next,'after','afterTopic',x.next&&topicHref(x.next.id))),
    reportBox(x.id),
    x.sources.length>0&&hint(t('basedOn',x.sources.join('; '))),
    div('formActions',row(button(t('finishSession'),save,'primary','success'),hint(t('wayToSave')))));
  redraw();
  return page;
}
async function open(){
  main.setAttribute('aria-busy','true');
  try{
    // An old link to a missing part opens its chapter, to a missing topic opens the list.
    const topic=wanted&&'?topic='+encodeURIComponent(wanted),tries=[...(topic&&wantedPart?[topic+'&part='+encodeURIComponent(wantedPart)]:[]),...(topic?[topic]:[]),''];
    let data;
    for(const q of tries){
      try{data=await get('/api/grammar'+q);break;}
      catch(e){if(e.status!==404||!q)throw e;}
    }
    main.replaceChildren(data.part?partPage(data):data.topic?topicPage(data.topic):listPage(data.topics));
    document.title=(data.part?name(data.part)+' · ':'')+(data.topic?name(data.topic)+' · ':'')+t('grammar')+' · LinguistPro';
  }catch{
    main.replaceChildren(card(p(t('loadFailed')),row(button(t('tryAgain'),open,'secondary'))));
  }
  main.setAttribute('aria-busy','false');
}
chrome();
open().then(readMarks);
// Another account may have signed in meanwhile.
document.addEventListener('visibilitychange',()=>{if(document.hidden){player.pause();release();}else readMarks();});
window.addEventListener('pageshow',e=>{if(e.persisted)readMarks();});
window.addEventListener('beforeunload',e=>{if(dirty){e.preventDefault();e.returnValue=true;}});
