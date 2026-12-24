// All learner, library and assistant text is rendered through Text nodes.
export const Core=window.MentorProgram;
export const $=id=>document.getElementById(id);
export const keys=['ru','en','he'];
export const localeNames={ru:'Русский',en:'English',he:'עברית'};
export const storage={
  get(key){try{return localStorage.getItem(key);}catch{return null;}},
  put(key,v){try{localStorage.setItem(key,v);}catch{/* private browsing */}}
};
const query=new URLSearchParams(location.search);
const initial=query.get('lang')||storage.get('app.locale')||navigator.language?.split('-')[0];
export let lang=keys.includes(initial)?initial:'ru';
export function language(next){
  if(keys.includes(next))lang=next;
  document.documentElement.lang=lang;
  document.documentElement.dir=lang==='he'?'rtl':'ltr';
  document.title=t('title')+' · LinguistPro';
}
const strings=new Map();
export function dictionary(dict){
  for(const [k,msg] of Object.entries(dict)){
    const row=msg.split('|');
    if(row.length!==keys.length||row.some(x=>!x)||strings.has(k))throw Error('Invalid translation '+k);
    strings.set(k,row);
  }
}
export function t(k,...values){
  const msg=strings.get(k)?.[keys.indexOf(lang)];
  if(!msg)throw Error('Missing translation '+k);
  return msg.replace(/\{(\d+)\}/g,(_,i)=>String(values[Number(i)]??''));
}
export function el(tag,attrs={},...children){
  const node=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs||{})){
    if(v===null||v===false||v===undefined)continue;
    if(k.startsWith('on')&&typeof v==='function')node.addEventListener(k.slice(2),v);
    else if(k==='class')node.className=v;
    else node.setAttribute(k,v===true?'':String(v));
  }
  node.append(...children.flat(Infinity).filter(x=>x!==null&&x!==undefined&&x!==false));
  return node;
}
export function icon(id){
  const ns='http://www.w3.org/2000/svg';
  const svg=document.createElementNS(ns,'svg');
  const use=document.createElementNS(ns,'use');
  svg.setAttribute('aria-hidden','true');svg.setAttribute('class','icon');
  use.setAttribute('href','/icons/linguistpro-ui.svg#lp-'+(id.startsWith('mark-')?id:'icon-'+id));
  svg.append(use);return svg;
}
export const text=(s,tag='bdi',cls='')=>el(tag,{dir:'auto',class:cls},s);
export const div=(cls,...nodes)=>el('div',{class:cls},...nodes);
export const p=(s,cls='')=>el('p',{class:cls},s);
export const hint=s=>p(s,'hint');
export const eyebrow=s=>p(s,'eyebrow');
export const row=(...nodes)=>div('actions',...nodes);
export const card=(...nodes)=>el('section',{class:'panel'},...nodes);
export const heading=(s,lv=2)=>el('h'+lv,{},s);
export const badge=(s,cls='')=>el('span',{class:'badge '+cls},s);
export const info=(...nodes)=>div('notice',icon('info'),div('grow',...nodes));
export function button(label,fn,cls='',symbol,attrs={}){
  return el('button',{type:'button',class:'btn '+cls,onclick:fn,...attrs},symbol&&icon(symbol),label);
}
export function link(label,href,cls='',symbol,tab=false){
  return el('a',{href,class:cls,...(tab?{target:'_blank',rel:'noopener noreferrer'}:{})},symbol&&icon(symbol),label);
}
export const fold=(title,...content)=>el('details',{},el('summary',{},title),content);
export const field=(title,input,help)=>el('label',{class:'field'},el('span',{},title),input,help&&el('small',{},help));
export function select(name,value,list,labels=t,onchange){
  return el('select',{name,onchange},list.map(k=>el('option',{value:k,selected:k===value},labels(k))));
}
export const input=(name,value,attrs={})=>el('input',{name,value:value??'',dir:'auto',autocomplete:'off',...attrs});
export const area=(name,value,max,rows=3,attrs={})=>el('textarea',{name,rows,dir:'auto',maxlength:max,autocomplete:'off',...attrs},value||'');
export const minutes=n=>t('mins',n);
export const date=(s,zone,year=false)=>new Intl.DateTimeFormat(lang,{day:'numeric',month:'short',...(year?{year:'numeric'}:{}),
  timeZone:zone||'UTC'}).format(new Date(typeof s==='string'&&s.length===10?s+'T12:00:00Z':s));
export const weekday=i=>new Intl.DateTimeFormat(lang,{weekday:'short',timeZone:'UTC'}).format(new Date(Date.UTC(2024,0,7+i)));
export const fullDate=ms=>new Date(ms).toLocaleString(lang,{dateStyle:'medium',timeStyle:'short'});
export const ref=v=>v?{id:v.id,revision:v.revision}:null;
export function progress(n,max){
  return el('progress',{value:n,max,'aria-label':t('count',n,max)},n+'/'+max);
}
export function daysField(days){
  return el('fieldset',{class:'days'},el('legend',{},t('weekdays')),
    [0,1,2,3,4,5,6].map(i=>el('label',{},input('weekdays',i,{type:'checkbox',checked:days.includes(i)}),el('span',{},weekday(i)))));
}
export function sourceField(node){
  const note=el('small',{role:'status'});
  const refresh=()=>{
    let local=false;
    try{local=new URL(node.value,location.origin).searchParams.has('my_text');}catch{}
    note.textContent=local?t('deviceOnlyNote'):t('sourceHint');
    note.className=local?'deviceOnly':'';
  };
  node.addEventListener('input',refresh);node.addEventListener('change',refresh);refresh();
  return el('label',{class:'field'},el('span',{},t('sourceLink')),node,note);
}
export function material(title,path){
  if(!path)return title?text(title,'span','source'):null;
  // Only local destinations. The server independently canonicalizes approved links.
  let safe;
  try{safe=Core.materialLink(path);}catch{return text(title||t('address'));}
  const label=text(title||t('open'));
  if(new URL(safe,location.origin).searchParams.has('my_text'))label.append(' · '+t('deviceOnly'));
  return link(label,safe,'material','bookmark',true);
}
export function visibilityInfo(a){
  const counts=new Map();
  for(const entry of a.board.access||[])counts.set(entry.name,(counts.get(entry.name)||0)+1);
  return div('notice visibilityInfo',icon('mark-mentor'),div('grow',
    counts.size?el('strong',{},t('recipients'),' · ',[...counts].map(([name,n],i)=>[i?', ':'',text(name+(n===1?'':' × '+n))])):el('strong',{},t('onlyOwner')),
    hint(t('planSharing')),link(t('manage'),'/assistant.html?plan_access=2#mentor','quiet',null,true)));
}
export function library(){
  return row(link(t('myMaterials'),'/?studio=materials','quiet','mark-studio',true),
    link(t('room'),'/library.html','quiet','mark-room',true),link(t('media'),'/mediatheque.html','quiet','play',true));
}
export function focus(node,scroll=true){
  if(!node?.isConnected)return;
  if(!node.matches('input,textarea,button,select,summary,a'))node.tabIndex=-1;
  node.focus({preventScroll:true});
  if(scroll)node.scrollIntoView({block:'nearest'});
}
export function confirmAction(title,detail,accept,danger=false){
  return new Promise(resolve=>{
    const dialog=$('confirm');
    const cancel=button(t('cancel'),()=>dialog.close('cancel'),'secondary',null,{autofocus:true});
    dialog.replaceChildren(el('h2',{id:'confirmTitle'},title),p(detail),
      row(cancel,button(accept,()=>dialog.close('yes'),danger?'danger':'primary')));
    dialog.returnValue='';
    dialog.onclose=()=>resolve(dialog.returnValue==='yes');
    dialog.showModal();cancel.focus();
  });
}
export function copyPrompt(value){
  const body=el('textarea',{readonly:true,dir:'auto',rows:4,'aria-label':t('prompt')},value);
  const note=el('span',{role:'status',class:'hint'});
  const copy=button(t('copy'),async()=>{
    try{await navigator.clipboard.writeText(value);note.textContent=t('copied');}
    catch{body.focus();body.select();note.textContent=t('manualCopy');}
  },'secondary','note');
  return div('prompt',body,row(copy,note));
}
dictionary({
  helpPlan:'Как пользоваться планом|Using your plan|איך משתמשים בתוכנית',
  recipients:'План доступен сейчас|Currently shared with|גישה פעילה כעת',
  onlyOwner:'Сейчас ваш план видите только вы.|Only you can see your plan right now.|כרגע רק אתם יכולים לראות את התוכנית.',
  lessons:'Уроки|Lessons|שיעורים',
  grammarTab:'Грамматика|Grammar|דקדוק',
  planTab:'План|Plan|תוכנית',
  assistantTab:'Ассистент|Assistant|עוזר',
  sections:'Разделы обучения|Study sections|אזורי הלימוד',
  title:'Мой учебный план|My learning plan|תוכנית הלימודים שלי',
  today:'Сегодня|Today|היום',
  program:'Программа|Program|תוכנית',
  results:'Результаты|Results|תוצאות',
  settings:'Настройки|Settings|הגדרות',
  mentor:'Мой ИИ-ассистент|My AI assistant|העוזר האישי שלי',
  room:'Читальный зал|Reading room|אולם הקריאה',
  media:'Медиатека|Media library|ספריית מדיה',
  myMaterials:'Мои материалы|My materials|החומרים שלי',
  manage:'Настроить доступ|Manage access|ניהול גישה',
  open:'Открыть материал|Open material|פתיחת החומר',
  start:'С нуля|Beginner|מתחילים',
  alef:'Алеф|Alef|א׳',
  alef_plus:'Алеф плюс|Alef Plus|א׳ פלוס',
  bet:'Бет|Bet|ב׳',
  bet_plus:'Бет плюс|Bet Plus|ב׳ פלוס',
  gimel:'Гимел|Gimel|ג׳',
  dalet:'Далет|Dalet|ד׳',
  he:'Хей|He|ה׳',
  vav:'Вав|Vav|ו׳',
  comfort:'Комфортное чтение|Comfortable reading|קריאה נינוחה',
  balanced:'Оптимальная нагрузка|Balanced practice|עומס מאוזן',
  challenge:'Вызов|Challenge|אתגר',
  speaking:'Разговор|Speaking|דיבור',
  listening:'Аудирование|Listening|האזנה',
  reading:'Чтение|Reading|קריאה',
  writing:'Письмо|Writing|כתיבה',
  vocabulary:'Лексика|Vocabulary|אוצר מילים',
  checkpoint:'Проверка|Assessment|הערכה',
  mins:'{0} мин|{0} min|{0} דקות',
  count:'Пройдено {0} из {1}|{0} of {1} complete|הושלמו {0} מתוך {1}',
  weekdays:'Дни занятий|Study days|ימי לימוד',
  cancel:'Отмена|Cancel|ביטול',
  prompt:'Запрос для помощника|Prompt for your assistant|בקשה לעוזר',
  copy:'Скопировать запрос|Copy prompt|העתקת הבקשה',
  copied:'Скопировано. Вставьте в чат с подключённым помощником.|Copied. Paste into a chat with your connected assistant.|הבקשה הועתקה. הדביקו אותה בשיחה עם העוזר המחובר.',
  manualCopy:'Текст выделен. Скопируйте его вручную.|Text selected. Copy it manually.|הטקסט מסומן. העתיקו אותו ידנית.',
  active:'Активный план|Active plan|תוכנית פעילה',
  paused:'На паузе|Paused|בהשהיה',
  planning:'Цель сохранена|Goal saved|היעד נשמר',
  completed:'Программа завершена|Program complete|התוכנית הושלמה',
  setGoal:'Поставить цель|Set a goal|הגדרת יעד',
  newPlan:'Новый план|New plan|תוכנית חדשה',
  edit:'Изменить программу|Edit program|עריכת התוכנית',
  approve:'Утвердить программу|Approve program|אישור התוכנית',
  goalOnly:'Сохранить цель|Save goal|שמירת היעד',
  schedule:'Перенести занятия|Reschedule|שינוי מועדי הלימוד',
  mode:'Нагрузка|Difficulty|רמת הקושי',
  keepFacts:'Сохранить это в дневнике|Keep this in the journal|לשמור ביומן',
  adjust:'Проверить и изменить|Review and edit|בדיקה ועריכה',
  lesson:'Занятие {0}|Session {0}|מפגש {0}',
  back:'Назад|Back|חזרה',
  reject:'Отклонить|Decline|דחייה',
  proposals:'Предложения помощника|Assistant proposals|הצעות העוזר',
  source:'Материал|Material|חומר לימוד',
  sourceTitle:'Название материала|Material title|שם החומר',
  deviceOnly:'Только на этом устройстве|This device only|במכשיר הזה בלבד',
  deviceOnlyNote:'Эта ссылка открывается только в исходном браузере. Для другого устройства выберите урок через «Подобрать материал» → «Мои материалы».|This link works only in the original browser. For another device choose Find a material → My materials.|הקישור פועל רק בדפדפן המקורי. למעבר בין מכשירים בחרו ״בחירת חומר מתאים״ ואז ״החומרים שלי״.',
  sourceLink:'Ссылка на материал в LinguistPro|LinguistPro material link|קישור לחומר ב־LinguistPro',
  pick:'Подобрать материал|Find a material|בחירת חומר מתאים',
  lessonTime:'Время на занятие, мин|Minutes per session|דקות למפגש',
  history:'История занятий|Session history|היסטוריית המפגשים',
  noChange:'Исходные материалы и отметки слов сохранятся.|Original materials and word ratings stay unchanged.|החומרים המקוריים וסימוני המילים יישמרו ללא שינוי.',
  planSharing:'Помощники с доступом увидят активную цель, указанные профессию и навыки, программу, ссылки на материалы, место остановки и подтверждённые итоги. Вставляйте только то, чем готовы делиться.|Authorized assistants can see your active goal, occupation and skills if supplied, program, references, checkpoint and confirmed results. Only include what you want to share.|עוזרים מורשים יראו את היעד הפעיל, המקצוע והמיומנויות שתציינו, התוכנית, הפניות לחומרים, נקודת העצירה והסיכומים שאישרתם. כללו רק מידע שתרצו לשתף.'
});
// One row of sections on every study page: the plan, the grammar and (as static markup) the assistant page.
// go opens a section without a page load where the current page can do it.
export function sections(current,go){
  const here=new URL(location.href),q=here.searchParams.has('lang')?'lang='+lang:'';
  const to=(path,view)=>{const x=[view&&'view='+view,q].filter(Boolean).join('&');return path+(x?'?'+x:'');};
  return [['today','today','play',to('/plan/')],['lessons','lessons','mark-room',to('/plan/','lessons')],['grammar','grammarTab','note',to('/grammar/')],
    ['program','planTab','calendar',to('/plan/','program')],['assistant','assistantTab','mark-mentor','/assistant.html?plan_access=2']].map(([id,label,symbol,href])=>{
    const mine={'aria-current':current===id?'page':null,'data-tab':id};
    return go&&!['grammar','assistant'].includes(id)?button(t(label),()=>go(id),'tab',symbol,mine):el('a',{class:'btn tab',href,...mine},icon(symbol),el('span',{},t(label)));
  });
}
