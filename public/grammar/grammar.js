import {$,t,dictionary,lang,keys,language,localeNames,storage,el,div,p,hint,heading,eyebrow,row,card,badge,button,link,text,input,
  select,fold,info,icon,date} from '/plan/ui.js?v=1110';
import {exercise,table,mistakes,ru,hebrew,plain,topicHref} from '/plan/today.js?v=1110';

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
  basedOn:'Сверено с пособием: {0}|Checked against: {0}|נבדק מול הספר: {0}',
  wayToSave:'Итог попадёт в дневник после вашего подтверждения.|The summary goes to your journal after you confirm it.|הסיכום יישמר ביומן אחרי אישור שלכם.',
  loadFailed:'Не удалось загрузить страницу. Проверьте подключение и повторите.|Could not load the page. Check your connection and retry.|טעינת העמוד נכשלה. בדקו את החיבור ונסו שוב.',
  toContent:'К содержанию|Skip to content|לתוכן',
  themeButton:'Сменить тему|Switch theme|החלפת ערכת צבעים',
  languageButton:'Язык|Language|שפה',
  privacyLink:'Конфиденциальность|Privacy|פרטיות'
});
const main=$('content'),here=new URL(location.href);
const wanted=here.searchParams.get('topic');
let marks=new Map(),dirty=false,redraw=()=>{};
document.documentElement.dataset.theme=storage.get('lp.plan.theme')||(matchMedia('(prefers-color-scheme: dark)').matches?'dark':'light');

const title=x=>text(lang==='he'&&x.title_he||x.title),name=x=>lang==='he'&&x.title_he||x.title;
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
  $('header').replaceChildren(div('top',link('LinguistPro','/','brand','mark-product'),link(t('room'),'/library.html','backAssistant','mark-room'),div('options',dark,picker)));
  $('footer').replaceChildren(row(link(t('room'),'/library.html','quiet','mark-room'),link(t('title'),'/plan/','quiet','calendar')),
    row(link(t('mentor'),'/assistant.html','quiet'),link(t('privacyLink'),'/privacy.html','quiet')));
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
function sound(url,he,cls=''){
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
  }},icon('audio'));
  return b;
}

function listPage(topics){
  const box=div('stack'),count=el('p',{class:'hint',role:'status'});
  const field=input('q',here.searchParams.get('q')||'',{type:'search','aria-label':t('findTopic'),placeholder:t('findExample'),maxlength:60});
  const cardOf=(x,i)=>el('a',{class:'topicCard',href:topicHref(x.id)},el('span',{class:'number','aria-hidden':'true'},String(i+1)),
    el('span',{class:'name'},title(x)),lang!=='he'&&el('span',{class:'hebrewName',lang:'he',dir:'rtl'},x.title_he),
    (marks.has(x.id)||x.lesson)&&el('span',{class:'chips'},status(marks.get(x.id)),x.lesson&&badge(t('hasLesson'))));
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
function topicPage(x){
  const answers=new Map(),started=Date.now(),mark=div('stack');
  redraw=()=>{
    const m=marks.get(x.id);
    mark.replaceChildren(...(m?[div('note',row(status(m),hint(t('lastTime',date(m.at,undefined,true)))),m.mistake&&text(m.mistake,'p'))]:[]));
  };
  const spoken=e=>div('sentence',sound(e.audio,e.he)||el('span'),div('pair',hebrew(e.he),text(e.ru,'p','hint')));
  const cells=f=>Object.fromEntries(f.table.map(c=>[c.label,[c.he,sound(c.audio,c.he,'quietPlay')]]));
  const save=()=>{
    const all=[...answers.values()],good=all.filter(m=>m.ok).length,bad=all.find(m=>!m.ok);
    const ok=all.length===x.tasks.length&&!bad,spent=Math.round((Date.now()-started)/60000);
    const mistake=bad&&(bad.ask.length>160?bad.ask.slice(0,159)+'…':bad.ask);
    const result={summary:all.length?t('topicDone',name(x),good,all.length):t('topicRead',name(x)),next_step:all.length&&!ok?t('repeatTopic',name(x)):'',
      topics:all.length?[{id:x.id,title:x.title,title_he:x.title_he,status:ok?'ok':'again',...(bad?{mistake}:{})}]:[],
      ...(spent>0&&spent<=180?{minutes:spent}:{})};
    // The confirmation lives with the journal, on the plan page. This tab only carries the draft there.
    try{sessionStorage.setItem('lp.study.result',JSON.stringify({at:Date.now(),result}));}catch{/* the page opens without a draft */}
    dirty=false;location.assign(lang===storage.get('app.locale')?'/plan/?finish=1':'/plan/?finish=1&lang='+lang);
  };
  const near=(o,cls,label)=>o&&el('a',{class:cls,href:topicHref(o.id)},el('span',{class:'hint'},t(label)),title(o));
  const page=div('stack',
    div('intro',row(link(t('toTopics'),topicHref(),'btn quiet')),eyebrow(t(x.level)+' · '+t('topicNumber',x.number,x.of)),el('h1',{},title(x)),
      lang!=='he'&&el('p',{class:'titleHe',lang:'he',dir:'rtl'},x.title_he),lang!=='ru'&&info(t('russianContent'))),
    mark,
    card(heading(t('rule')),ru(x.rule),x.requires.length>0&&div('note',eyebrow(t('firstKnow')),row(...x.requires.map(r=>link(title(r),topicHref(r.id)))))),
    card(heading(t('examples')),x.examples.map(spoken),el('p',{class:'hint',id:'soundNote',role:'status'},t('voiceNote')),
      x.mistakes.length>0&&[heading(t('usualMistakes')),mistakes(x.mistakes)],
      x.forms.length>0&&fold(t('formTables'),div('tables',x.forms.map(f=>table(el('span',{},el('bdi',{lang:'he',dir:'rtl'},f.word),' · ',text(f.meaning)),cells(f)))))),
    card(heading(t('exercises')),hint(t('niqqudFree')),x.tasks.map((k,i)=>exercise({mark(){dirty=true;}},
      {ask:k.ask_ru,answers:[k.answer,...(k.also||[])],extra:()=>sound(k.audio,k.answer)},m=>answers.set(i,m)))),
    x.lessons.length>0&&card(heading(t('readyLessons')),x.lessons.map(l=>div('listRow',div('grow',title(l),text(l.goal,'p','hint')),
      link(t('begin'),'/plan/?ready='+encodeURIComponent(l.id),'btn secondary')))),
    el('nav',{class:'pager','aria-label':t('grammar')},near(x.previous,'before','beforeTopic'),near(x.next,'after','afterTopic')),
    x.sources.length>0&&hint(t('basedOn',x.sources.join('; '))),
    div('formActions',row(button(t('finishSession'),save,'primary','success'),hint(t('wayToSave')))));
  redraw();
  return page;
}
async function open(){
  main.setAttribute('aria-busy','true');
  try{
    let data;
    try{data=await get('/api/grammar'+(wanted?'?topic='+encodeURIComponent(wanted):''));}
    catch(e){if(e.status!==404)throw e;data=await get('/api/grammar');}
    main.replaceChildren(data.topic?topicPage(data.topic):listPage(data.topics));
    document.title=(data.topic?name(data.topic)+' · ':'')+t('grammar')+' · LinguistPro';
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
