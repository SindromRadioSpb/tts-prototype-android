import {Core,visibilityInfo,sourceField,lang,localeNames,dictionary,t,el,div,p,hint,heading,eyebrow,row,card,field,area,select,input,
  button,ref,daysField,weekday,date,minutes,material,text,library,fold,focus,confirmAction,info,fullDate} from './ui.js?v=1134';

import {diffPanel} from './continuity.js?v=1134';
import {agenda} from './agenda.js?v=1134';
import {picker} from './picker.js?v=1134';

dictionary({
  longLine:'Больше времени: {0} · {1}|More time: {0} · {1}|יותר זמן: {0} · {1}',
  longDays:'Дни, когда времени больше|Days with more time|ימים שבהם יש יותר זמן',
  longTime:'Минут в такие дни|Minutes on those days|דקות בימים האלה',
  profession:'Профессия или сфера занятий|Occupation or field|מקצוע או תחום עיסוק',
  professionHelp:'Необязательно. Учитывается при поиске материалов.|Optional. Used to find relevant materials.|לא חובה. משמש לבחירת חומרים מתאימים.',
  priorities:'Какие навыки важнее всего?|Which skills matter most?|מהן המיומנויות החשובות ביותר?',
  customTargets:'Настроить знакомость слов|Set familiarity targets|הגדרת יעדי היכרות עם מילים',
  adjustHelp:'Можно изменить начальную долю знакомых слов в процентах. Чем она выше, тем легче читать. Оставьте исходные значения, если только начинаете.|Adjust the starting percentage of familiar vocabulary. Higher means easier reading. If unsure, keep the defaults.|אפשר לשנות את אחוז המילים המוכרות ההתחלתי. אחוז גבוה מאפשר קריאה קלה יותר. אפשר להשאיר את ערכי הבסיס.',
  targetOrder:'Укажите от 50 до 99%. Для комфортного чтения процент должен быть самым высоким, для вызова — самым низким.|Use 50–99%. Comfortable reading must have the highest target, challenge the lowest.|הזינו 50–99 אחוזים. בקריאה נינוחה האחוז הוא הגבוה ביותר ובאתגר הנמוך ביותר.',
  resetTargets:'Вернуть 95, 85 и 72%|Restore 95, 85 and 72%|שחזור 95, 85 ו־72 אחוזים',
  targetsDisplay:'Ориентиры знакомости|Vocabulary targets|יעדי היכרות',
  profileMore:'Профессия, темы и навыки|Field, interests and skills|מקצוע, נושאים ומיומנויות',
  datesMore:'Дни, срок и язык подсказок|Study days, deadline and language|ימים, תאריך יעד ושפת ההנחיות',
  fullTask:'Задание полностью|Full task|המשימה המלאה',
  changeNotice:'Убрать предстоящие занятия?|Remove upcoming sessions?|להסיר מפגשים עתידיים?',
  removalCount:'Из программы уйдут занятия · {0}. Предыдущая версия останется в истории. Пройденные занятия сохранятся.|Sessions to remove · {0}. The previous version will remain in history. Completed sessions will be kept.|מפגשים שיוסרו · {0}. הגרסה הקודמת תישמר בהיסטוריה. מפגשים שהושלמו יישמרו.',
  goal:'Чего хотите достичь?|What do you want to achieve?|מה היעד שלכם?',
  goalHint:'Опишите своими словами, где и как хотите применять иврит.|In your own words, where and how would you like to use Hebrew?|כתבו במילים שלכם איפה ואיך תרצו להשתמש בעברית.',
  level:'Мой уровень|Current level|הרמה שלי',
  target:'Желаемый уровень|Target level|הרמה הרצויה',
  topics:'Интересующие темы|Topics of interest|נושאים מעניינים',
  topicsHint:'До 10 тем через запятую|Up to 10, separated by commas|עד 10 נושאים, מופרדים בפסיק',
  preferences:'Что учесть наставнику?|What should your mentor keep in mind?|מה חשוב שהעוזר ידע?',
  preferencesHint:'Например, какие навыки развивать и как вам удобнее заниматься.|Describe the skills to focus on and how you like to study.|אילו מיומנויות לפתח ואיך נוח לכם ללמוד.',
  basics:'Цель и предпочтения|Goal and preferences|יעד והעדפות',
  rhythm:'Ритм занятий|Study schedule|קצב הלימוד',
  fromDay:'Начать с|Start on or after|התחלה מתאריך',
  nextFrom:'Ближайшее занятие с|Next session on or after|המפגש הבא החל מיום',
  deadline:'К какому сроку, если он есть|Deadline, if any|תאריך יעד, אם יש',
  zone:'Часовой пояс|Time zone|אזור זמן',
  locale:'Язык подсказок наставника|Language for your mentor|שפת ההנחיות',
  scheduleHint:'Первое занятие попадёт на ближайший выбранный день, остальные распределятся по порядку.|The first session falls on the next selected day. The rest follow in order.|המפגש הראשון ייקבע ביום הנבחר הקרוב, והיתר לפי הסדר.',
  pastDue:'Последнее занятие приходится на {0}, позже вашего срока. Можно изменить дни или оставить так.|The last session is on {0}, after your deadline. Change the days or keep this schedule.|המפגש האחרון ב־{0}, אחרי תאריך היעד. אפשר לשנות את הימים או להשאיר כך.',
  chooseDays:'Выберите хотя бы один день недели.|Choose at least one day of the week.|בחרו לפחות יום אחד בשבוע.',
  datesWrong:'Проверьте даты и часовой пояс. Занятия можно планировать до конца 2099 года.|Check the dates and time zone. Dates through 2099 are supported.|בדקו את התאריכים ואזור הזמן. ניתן לתכנן עד סוף שנת 2099.',
  future:'Предстоящие занятия|Upcoming sessions|המפגשים הבאים',
  protected:'Пройдено занятий — {0}. Их содержание и результаты сохранятся.|Completed sessions preserved with their results · {0}|מפגשים שהושלמו ויישמרו עם התוצאות · {0}',
  goalExplain:'Можно сохранить одну цель и вернуться к программе позже. Если есть свой план, добавьте его ниже.|Save just your goal now, or add your own sessions below.|אפשר לשמור כרגע רק יעד או להוסיף למטה מפגשים משלכם.',
  add:'Добавить занятие|Add session|הוספת מפגש',
  paste:'Вставить свою программу|Paste your program|הדבקת תוכנית',
  pasteHint:'Одна строка — одно занятие. Можно разделить название и задание знаком «—».|One session per line. Separate the title and task with «—» if you like.|כל שורה היא מפגש. אפשר להפריד שם ומשימה בסימן «—».',
  insert:'Добавить строки|Add lines|הוספת שורות',
  tooMany:'В плане до 90 занятий. Разделите длинную программу на несколько планов.|Up to 90 sessions per plan. Split a long program into separate plans.|אפשר להוסיף עד 90 מפגשים לתוכנית. פצלו תוכנית ארוכה לכמה תוכניות.',
  invalidLines:'Проверьте строки. Название до 130 знаков, задание до 700. Текст не обрезан.|Check the lines. Titles allow 130 characters, tasks 700. Nothing was truncated.|בדקו את השורות. עד 130 תווים לשם מפגש ועד 700 למשימה. הטקסט לא קוצר.',
  unusedLines:'Добавьте вставленные строки или очистите поле.|Add the pasted lines or clear the field.|הוסיפו את השורות שהודבקו או נקו את השדה.',
  titleLesson:'Название занятия|Session title|שם המפגש',
  task:'Задание и ожидаемый результат|Task and expected outcome|המשימה והתוצאה הרצויה',
  module:'Раздел программы|Program section|פרק בתוכנית',
  skill:'Основной навык|Main skill|מיומנות עיקרית',
  keywords:'Ключевые слова|Keywords|מילות מפתח',
  keyHint:'До 8 через запятую|Up to 8, separated by commas|עד 8, מופרדות בפסיק',
  optionsLesson:'Раздел, материал и время|Section, material and time|פרק, חומר וזמן',
  optionalTime:'Оставьте пустым для обычной длительности|Leave blank for the usual duration|השאירו ריק למשך הרגיל',
  sourceHint:'Для перехода между устройствами выберите материал из каталога. Можно также вставить ссылку или оставить только название.|Paste the address of an open lesson, or use just a title.|הדביקו את הכתובת של שיעור פתוח או ציינו שם בלבד.',
  before:'Выше|Move up|למעלה',
  after:'Ниже|Move down|למטה',
  dropLesson:'Убрать занятие|Remove session|הסרת מפגש',
  dropHint:'Убрать это занятие из будущей программы?|Remove this session from the upcoming program?|להסיר את המפגש מהתוכנית העתידית?',
  preview:'Проверить план|Review plan|בדיקת התוכנית',
  previewTitle:'Всё подходит?|Does this look right?|הכול מתאים?',
  verifySchedule:'Проверить даты|Review dates|בדיקת תאריכים',
  saveSchedule:'Сохранить даты|Save dates|שמירת תאריכים',
  scheduleKeep:'Перенесутся только незавершённые занятия. Место остановки сохранится.|Only unfinished sessions will move. Your checkpoint will be preserved.|רק מפגשים שטרם הושלמו יועברו. נקודת העצירה תישמר.',
  previousPause:'Прежний план перейдёт на паузу. Вернуться к нему можно в настройках.|Your previous plan will pause. Resume it in Settings.|התוכנית הקודמת תושהה. אפשר לחזור אליה בהגדרות.',
  checkpointLost:'Вы меняете начатое занятие. После утверждения его отметка «Где остановился» будет удалена.|You changed the session in progress. Approving will clear its checkpoint.|שיניתם את המפגש הנוכחי. האישור ימחק את נקודת העצירה שלו.',
  emptyFuture:'Будущих занятий пока нет. Вы сможете добавить их позже.|No upcoming sessions. You can add them later.|אין מפגשים קרובים. תוכלו להוסיף אותם בהמשך.',
  pendingUntil:'Предложение от {0} доступно до {1}. Проверьте все поля перед утверждением.|Proposal by {0}, available until {1}. Review all fields before approval.|הצעה מאת {0} זמינה עד {1}. בדקו את כל השדות לפני האישור.',
  confirmEdit:'Сохранить изменения|Save changes|שמירת שינויים',
  listError:'Слишком много пунктов или длинный текст. Допустимо до {0} пунктов по {1} знаков.|Use up to {0} entries of {1} characters each.|אפשר להזין עד {0} פריטים, כל אחד עד {1} תווים.',
  emptyField:'Заполните поле.|Fill in this field.|מלאו את השדה.',
  changeRemaining:'Помощник предлагает изменить оставшиеся занятия активной программы.|Your assistant proposes changes to the remaining sessions of your active plan.|העוזר מציע לשנות את המפגשים שנותרו בתוכנית הפעילה.',
  alreadyDone:'Пройдено|Completed|הושלם',
  coming:'Впереди|Upcoming|מתוכנן',
  next:'Следующее занятие|Next session|המפגש הבא'
});

const dayInput=(name,value,min='2000-01-01',required=true)=>input(name,value,{type:'date',min,max:'2099-12-31',required});
const pickDays=form=>new FormData(form).getAll('weekdays').map(Number);
const strip=({id,date,...lesson})=>lesson;
export function invalid(node,message){
  if(!node.isConnected)node.dispatchEvent(new Event('plan-reveal',{bubbles:true}));
  for(let parent=node.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
  node.setCustomValidity(message);node.reportValidity();focus(node);
  const fixes=node.name==='weekdays'?node.closest('fieldset'):node;
  fixes.addEventListener('input',()=>node.setCustomValidity(''),{once:true});
}
export function canonicalAddress(node){
  try{return Core.materialLink(node.value.trim());}
  catch{invalid(node,t('address'));return null;}
}
export function splitList(node,count,length){
  const list=[...new Set(node.value.split(/[,;，،\n]+/u).map(x=>x.trim()).filter(Boolean))];
  if(list.length>count||list.some(x=>x.length>length)){invalid(node,t('listError',count,length));return null;}
  return list;
}
export function ready(form){
  for(const node of form.elements){
    if(node.willValidate&&(!node.validity.valid||node.required&&typeof node.value==='string'&&!node.value.trim())){
      invalid(node,node.validationMessage||t('emptyField'));return false;
    }
  }
  return true;
}
export function deadlineWarning(program){
  const last=program.lessons.at(-1)?.date;
  return program.deadline&&last&&last>program.deadline?info(t('pastDue',date(last,null,true))):null;
}
export function profile(program){
  const x=program;
  return div('profile',text(x.goal,'h2'),
    p([t(x.level)+(lang==='he'?' ← ':' → ')+t(x.target),minutes(x.minutes),t(x.mode)].join(' · ')),
    x.long_days?.length>0&&hint(t('longLine',x.long_days.map(weekday).join(', '),minutes(x.long_minutes))),
    hint([x.weekdays.map(weekday).join(', '),x.zone,localeNames[x.locale]].join(' · ')),
    x.deadline&&p(t('deadline')+' · '+date(x.deadline,null,true),'hint'),
    x.profession&&text(x.profession,'p'),x.priority_skills?.length>0&&p(x.priority_skills.map(k=>t(k)).join(' · ')),
    x.targets&&hint([t('targetsDisplay'),...Core.modes.map(k=>t(k)+' '+x.targets[k]+'%')].join(' · ')),
    x.topics.length>0&&text(x.topics.join(' · '),'p'),x.preferences&&text(x.preferences,'p','hint'));
}
export function timeline(program,n=0,full=false,printMode=false){
  return el('ol',{class:'timeline'},program.lessons.map((x,i)=>
    el('li',{class:i===n?'upcoming':i<n?'studied':''},
      div('date',el('time',{datetime:x.date},date(x.date,null,true)),el('span',{},t(i<n?'alreadyDone':i===n?'next':'coming'))),
      div('grow',x.module&&text(x.module,'span','eyebrow'),text(x.title,'h3'),hint([t('lesson',i+1),t(x.skill),minutes(x.minutes||Core.dayMinutes(program,x.date))].join(' · ')),
        x.task!==x.title&&(!printMode&&x.task.length>145?fold(t('fullTask'),text(x.task,'p')):text(x.task,'p')),full&&x.keywords?.length>0&&text(x.keywords.join(' · '),'p','hint'),
        material(x.source,x.link)))));
}
export function schedule(a,v){
  const form=el('form',{class:'stack',novalidate:true});
  const n=v.log.length;
  const min=n?v.program.lessons[n-1].date:'2000-01-01';
  const start=dayInput('start',v.overdue?v.today:v.next.date,min);
  const preview=div('stack');
  form.append(eyebrow(t('title')),heading(t('schedule'),1),card(text(v.program.goal,'h2'),hint(t('scheduleKeep')),
    field(t('nextFrom'),start),daysField(v.program.weekdays),hint(t('scheduleHint')),
    row(button(t('verifySchedule'),null,'secondary','calendar',{type:'submit'}),button(t('cancel'),()=>a.go(a.tab),'quiet'))),preview);
  form.oninput=()=>{a.mark();preview.replaceChildren();};
  form.onsubmit=e=>{
    e.preventDefault();
    if(!ready(form))return;
    const weekdays=pickDays(form);
    if(!weekdays.length)return invalid(form.querySelector('[name=weekdays]'),t('chooseDays'));
    const updated=Core.shift(v.program,n,start.value,weekdays);
    if(updated.lessons.at(-1).date>'2099-12-31')return invalid(start,t('datesWrong'));
    preview.replaceChildren(card(deadlineWarning(updated),timeline(updated,n),
      button(t('saveSchedule'),()=>a.command({action:'schedule',plan:ref(v),start:start.value,weekdays},a.tab),'primary')));
    focus(preview);
  };
  return form;
}
function lessonFields(original,onAction,setup){
  const number=el('legend');
  const up=button(t('before'),()=>onAction('up'),'quiet','chevron-up');
  const down=button(t('after'),()=>onAction('down'),'quiet','chevron-down');
  const drop=button(t('dropLesson'),()=>onAction('drop'),'quiet red','close');
  const title=input('title',original.title,{maxlength:130,required:true});
  const task=area('task',original.task,700,2,{required:true});
  const skill=select('skill',original.skill||'reading',Core.skills);
  const module=input('module',original.module,{maxlength:90});
  const keywords=input('keywords',Array.isArray(original.keywords)?original.keywords.join(', '):original.keywords,{maxlength:500});
  const time=input('lessonMinutes',original.minutes,{type:'number',min:5,max:180,inputmode:'numeric'});
  const name=input('source',original.source,{maxlength:160});
  const address=input('link',original.link,{maxlength:1200});
  const find=picker(setup.a,null,()=>{
    const tags=splitList(keywords,8,50);
    if(!tags||!time.reportValidity())return null;
    const base=setup.draft(title.value.trim());
    if(!base)return null;
    return {mode:base.mode,minutes:time.value?+time.value:base.minutes,draft:{...base.info,skill:skill.value,keywords:tags}};
  },item=>{
    name.value=item.title;
    if(!title.value.trim()&&item.title.length<=130){title.value=item.title;title.setCustomValidity('');}
    const u=item.link&&new URL(item.link,location.origin);
    address.value=u?Core.materialLink(u.pathname+u.search):'';
    name.setCustomValidity('');address.setCustomValidity('');address.dispatchEvent(new Event('change'));
    find.root.open=false;options.open=true;setup.a.mark();focus(name);
  });
  const options=fold(t('optionsLesson'),
    div('fields',field(t('module'),module),field(t('lessonTime'),time,t('optionalTime')),
      field(t('keywords'),keywords,t('keyHint')),field(t('sourceTitle'),name)),sourceField(address));
  if(original.link||original.source||original.module||original.minutes||original.keywords?.length)options.open=true;
  const root=el('fieldset',{class:'lesson-fields'},number,
    div('fields',field(t('titleLesson'),title),field(t('skill'),skill)),
    field(t('task'),task),find.root,options,row(up,down,drop));
  function raw(){
    const link=canonicalAddress(address);
    if(link===null)return null;
    return {step_uid:original.step_uid??null,title:title.value,task:task.value,skill:skill.value,module:module.value,minutes:time.value,
      source:name.value,link,keywords:Array.isArray(original.keywords)&&keywords.value===original.keywords.join(', ')?original.keywords:keywords.value};
  }
  function data(){
    const tags=Array.isArray(original.keywords)&&keywords.value===original.keywords.join(', ')?original.keywords:splitList(keywords,8,50);
    if(!tags)return null;
    const link=canonicalAddress(address);
    if(link===null)return null;
    return {step_uid:original.step_uid??null,title:title.value.trim(),task:task.value.trim(),skill:skill.value,keywords:tags,
      module:module.value.trim(),source:name.value.trim(),link,...(time.value?{minutes:+time.value}:{})};
  }
  return {root,title,data,raw,snapshot:()=>({title:title.value,task:task.value,skill:skill.value,minutes:time.value,source:name.value,module:module.value,keywords:keywords.value}),chooseExisting(){
    const choices=find.root.querySelector('[name=sources]');
    choices.value='personal';choices.dispatchEvent(new Event('change'));
    find.root.open=true;focus(find.root.querySelector('[name=query]'));
  },renumber(i,locked,total){
    number.textContent=t('lesson',i+1);
    up.disabled=i===locked;down.disabled=i===total-1;
    for(const b of [up,down,drop])b.setAttribute('aria-label',b.textContent+' · '+number.textContent);
  }};
}
function emptyGoal(){
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Jerusalem';
  return {goal:'',level:'start',target:'alef',topics:[],preferences:'',minutes:30,mode:'balanced',zone,
    locale:lang,start:Core.today(zone),deadline:'',weekdays:[0,1,2,3,4,5,6],lessons:[]};
}
export function editor(a,{edit=false,offer=null,withMaterial=false,privateDraft=null,restored=null}={}){
  const v=edit?a.board.plan:null;
  const original=privateDraft?.fields||restored?.program||offer?.payload.program||v?.program||emptyGoal();
  const restoreFrom=edit&&(restored?.revision||privateDraft?.fields.restore_from);
  const n=v?.log.length||0;
  const locked=v?v.program.lessons.slice(0,n):[];
  const body=div('stack');
  const form=el('form',{class:'stack',novalidate:true,autocomplete:'off'});
  const preview=div('stack');
  preview.hidden=true;
  const goal=area('goal',original.goal,240,2,{required:true});
  const occupation=input('profession',original.profession,{maxlength:150});
  const priorities=el('fieldset',{class:'priorities'},el('legend',{},t('priorities')),
    Core.skills.map(k=>el('label',{},input('priority_skills',k,{type:'checkbox',checked:original.priority_skills?.includes(k)}),el('span',{},t(k)))));
  const selectedSkills=()=>new FormData(form).getAll('priority_skills');
  const targetFields=Core.modes.map(k=>input('target_'+k,original.targets?.[k]??Core.defaults[k],
    {min:50,max:99,required:true,type:'number',inputmode:'numeric'}));
  const custom=fold(t('customTargets'),hint(t('adjustHelp')),
    div('fields targets',targetFields.map((x,i)=>field(t(Core.modes[i])+' (%)',x))),
    button(t('resetTargets'),()=>{
      targetFields.forEach((x,i)=>{x.value=Core.defaults[Core.modes[i]];x.setCustomValidity('');});a.mark();
    },'quiet','sync'));
  function configured(){
    const x=Object.fromEntries(Core.modes.map((k,i)=>[k,+targetFields[i].value]));
    if(targetFields.some(n=>!n.validity.valid)||!(x.comfort>x.balanced&&x.balanced>x.challenge)){
      invalid(targetFields[1],t('targetOrder'));return null;
    }
    return x;
  }
  for(const x of targetFields)x.addEventListener('input',()=>targetFields.forEach(y=>y.setCustomValidity('')));
  const level=select('level',original.level,Core.levels);
  const target=select('target',original.target,Core.levels);
  const topics=input('topics',Array.isArray(original.topics)?original.topics.join(', '):original.topics,{maxlength:640});
  const pref=area('preferences',original.preferences,360,2);
  const mode=select('mode',original.mode,Core.modes);
  const time=input('minutes',original.minutes,{type:'number',required:true,min:5,max:180,inputmode:'numeric'});
  const longTime=input('long_minutes',original.long_minutes,{type:'number',min:5,max:180,inputmode:'numeric'});
  const longer=()=>{const long_days=new FormData(form).getAll('long_days').map(Number);return {long_days,...(long_days.length?{long_minutes:longTime.value===''?'':+longTime.value}:{})};};
  const first=privateDraft?original.start:n?original.lessons[n]?.date||[locked.at(-1).date,v.today].sort().at(-1):original.start;
  const start=dayInput('start',first,locked.at(-1)?.date);
  const deadline=dayInput('deadline',original.deadline,'2000-01-01',false);
  const zoneList=[...new Set([original.zone,'Asia/Jerusalem','UTC',...(Intl.supportedValuesOf?.('timeZone')||[])])];
  const zone=select('zone',original.zone,zoneList,k=>k);
  const locale=select('locale',original.locale,Core.langs,k=>localeNames[k]);
  const bulk=area('paste',privateDraft?.fields.paste||'',120000,5);
  const showError=el('p',{class:'notice',role:'alert',hidden:true});
  const message=key=>{showError.textContent=t(key);showError.hidden=false;focus(showError);};
  function draft(title){
    const chosen=goal.value.trim();
    if(!chosen&&!title){invalid(goal,t('matchedGoal'));return null;}
    if(!time.reportValidity())return null;
    const tags=splitList(topics,10,60);
    if(!tags)return null;
    const targets=configured();if(!targets)return null;
    return {mode:mode.value,minutes:+time.value,info:{goal:chosen,title,level:level.value,topics:tags,profession:occupation.value.trim(),
      priority_skills:selectedSkills(),targets}};
  }
  const {root:container,entries,append,update,scheduleUpdate}=agenda({a,draft,completed:n,makeFields:lessonFields,ready,
    schedule:()=>({start:start.value,weekdays:[...form.querySelectorAll('input[name=weekdays]:checked')].map(x=>+x.value),
      deadline:deadline.value,minutes:+time.value||original.minutes||30}),
    onChange:()=>{showError.hidden=true;}});
  const add=button(t('add'),()=>{
    if(n+entries.length>=90)return message('tooMany');
    const entry=append({});update();a.mark();entry.show();
  },'secondary','list-add');
  const bulkBox=fold(t('paste'),field(t('pasteHint'),bulk),button(t('insert'),()=>{
    const lines=bulk.value.split(/\r?\n/g).map(x=>x.trim()).filter(Boolean);
    if(!lines.length)return invalid(bulk,t('emptyField'));
    if(n+entries.length+lines.length>90)return invalid(bulk,t('tooMany'));
    const items=lines.map(line=>{
      const [title,...rest]=line.split(/\s+[—–]\s+|\s*\|\s*/u);
      return {title:title.trim(),task:(rest.join(' — ')||title).trim()};
    });
    if(items.some(x=>!x.title||x.title.length>130||!x.task||x.task.length>700))return invalid(bulk,t('invalidLines'));
    const first=items.map(append)[0];bulk.value='';bulkBox.open=false;update();a.mark();first.show();
  },'secondary','import'));
  if(bulk.value)bulkBox.open=true;
  original.lessons.slice(privateDraft?0:n).forEach(x=>append(edit?x:{...x,step_uid:null}));update();
  if(withMaterial)requestAnimationFrame(()=>{
    if(!form.isConnected)return;
    if(n+entries.length>=90)return message('tooMany');
    const entry=append({skill:original.priority_skills?.[0]||'reading'});
    update();a.mark();entry.chooseExisting();
  });
  function saveDraft(copy=false){
    if(offer)return;
    const lessons=[];
    for(const entry of entries){
      const item=entry.raw();if(!item)return;lessons.push(item);
    }
    const targets=Object.fromEntries(Core.modes.map((k,i)=>[k,targetFields[i].value]));
    const fields={goal:goal.value,profession:occupation.value,priority_skills:selectedSkills(),targets,
      level:level.value,target:target.value,preferences:pref.value,minutes:time.value,mode:mode.value,
      topics:Array.isArray(original.topics)&&topics.value===original.topics.join(', ')?original.topics:topics.value,
      weekdays:pickDays(form),...longer(),start:start.value,zone:zone.value,locale:locale.value,deadline:deadline.value,
      paste:bulk.value,lessons,...(restoreFrom||privateDraft?.fields.restore_from?{restore_from:restoreFrom||privateDraft.fields.restore_from}:{})};
    a.command({action:'save_draft',plan:privateDraft?.base||ref(v),fields,
      ...(privateDraft&&!copy?{draft:ref(privateDraft)}:{})},'today');
  }
  const saveButton=()=>button(t('saveDraft'),()=>saveDraft(),'secondary','bookmark');
  if(privateDraft)a.copyDraft=()=>saveDraft(true);
  const close=()=>a.go(edit?'program':'today');
  const more=fold(t('profileMore'),
    div('fields',field(t('profession'),occupation,t('professionHelp')),field(t('topics'),topics,t('topicsHint'))),
    priorities,field(t('preferences'),pref,t('preferencesHint')));
  more.open=!!(original.profession||original.preferences||original.topics.length||original.priority_skills?.length);
  const datesBox=fold(t('datesMore'),div('fields',field(t(n?'nextFrom':'fromDay'),start),field(t('deadline'),deadline)),
    daysField(original.weekdays),daysField(original.long_days||[],'long_days',t('longDays')),div('fields',field(t('longTime'),longTime)),hint(t('scheduleHint')),div('fields',field(t('zone'),zone),field(t('locale'),locale)));
  datesBox.open=!!(edit||offer||privateDraft||original.deadline);
  form.append(div('intro',div('spread',eyebrow(offer?t('proposals'):t('title')),button(t('cancel'),close,'quiet','close')),heading(t(offer?'adjust':edit?'edit':'setGoal'),1),
    offer&&info(t('pendingUntil',offer.client,fullDate(offer.expires)),edit&&p(t('changeRemaining'))),
    privateDraft&&info(t('draftStored',fullDate(privateDraft.updated)),privateDraft.stale&&p(t('draftDetached'))),
    restored&&info(t('restoredFrom',restored.revision))),
    ...(offer&&edit?[card(diffPanel(v.program,original,n,'diffOffer'))]:[]),
    card(field(t('goal'),goal,t('goalHint')),
      div('fields goalBasics',field(t('level'),level),field(t('target'),target)),
      div('fields',field(t('lessonTime'),time),field(t('mode'),mode)),
      more,datesBox,custom),
    card(heading(t('future')),hint(n?t('protected',n):t('goalExplain')),withMaterial&&hint(t('useNew')),bulkBox,container,showError,add,
      library(),!offer&&hint(t('draftHelp'))),div('formActions',row(button(t('preview'),null,'primary','calendar',{type:'submit'}),!offer&&saveButton())));
  body.append(form,preview);
  scheduleUpdate();
  form.oninput=e=>{
    if(['start','weekdays','deadline','minutes'].includes(e.target.name))scheduleUpdate();
    if(!['search_steps','query','sources','kind','include_previous','within_time'].includes(e.target.name))a.mark();
  };
  form.onsubmit=e=>{
    e.preventDefault();
    if(!ready(form))return;
    if(bulk.value.trim())return invalid(bulk,t('unusedLines'));
    const tags=Array.isArray(original.topics)&&topics.value===original.topics.join(', ')?original.topics:splitList(topics,10,60);
    if(!tags)return;
    const weekdays=pickDays(form);
    if(!weekdays.length)return invalid(form.querySelector('[name=weekdays]'),t('chooseDays'));
    const more=longer();
    if(more.long_days.length&&!more.long_minutes)return invalid(longTime,t('emptyField'));
    const future=[];
    for(const entry of entries){
      const x=entry.data();if(!x)return;future.push(x);
    }
    let dates;
    try{dates=Core.dates(start.value,weekdays,Math.max(1,future.length));}catch{return invalid(start,t('datesWrong'));}
    const first=n?v.program.start:start.value;
    if(dates.at(-1)>'2099-12-31')return invalid(start,t('datesWrong'));
    if(deadline.value&&deadline.value<first&&deadline.value!==v?.program.deadline)return invalid(deadline,t('datesWrong'));
    const targets=configured();if(!targets)return;
    const program={goal:goal.value.trim(),profession:occupation.value.trim(),priority_skills:selectedSkills(),targets,level:level.value,target:target.value,topics:tags,preferences:pref.value.trim(),
      minutes:+time.value,mode:mode.value,start:first,deadline:deadline.value,weekdays,...more,zone:zone.value,locale:locale.value,
      lessons:[...locked.map(strip),...future]};
    const view={...program,lessons:[...locked,...future.map((x,i)=>({...x,date:dates[i]}))]};
    const command={action:edit?'edit':'create',program,...(edit?{plan:ref(v),next_start:start.value}:{current:a.board.active}),
      ...(offer?{offer:offer.id}:{}),...(privateDraft?{draft:ref(privateDraft)}:{}),...(restoreFrom?{restore_from:restoreFrom}:{})};
    const ckLost=v?.checkpoint&&(!Core.sameActivity(v.next,future[0])||future[0]?.step_uid!==v.next.step_uid);
    const back=()=>{form.hidden=false;preview.hidden=true;focus(form);window.scrollTo(0,0);};
    const removed=edit?Core.changeSet(v.program,view,n).edits.filter(x=>x.kind==='removedStep').length:0;
    const confirm=async()=>{
      if(removed&&!await confirmAction(t('changeNotice'),t('removalCount',removed),t('confirmEdit')))return;
      await a.command(command,'today');
    };
    preview.replaceChildren(div('intro',div('spread',eyebrow(t('preview')),button(t('cancel'),close,'quiet','close')),heading(t('previewTitle'),1)),
      ...(edit?[card(diffPanel(v.program,view,n))]:[]),
      card(profile(view),deadlineWarning(view),!edit&&a.board.active&&info(t('previousPause')),
        ckLost&&info(t('checkpointLost')),n>0&&hint(t('protected',n)),!future.length&&p(t('emptyFuture')),
        visibilityInfo(a),program.lessons.length>0&&timeline(view,n,true)),
      div('formActions approveActions',row(button(t(edit?'confirmEdit':future.length?'approve':'goalOnly'),confirm,'primary','success'),
        button(t('back'),back,'secondary'))));
    form.hidden=true;preview.hidden=false;focus(preview);window.scrollTo(0,0);
  };
  return body;
}
