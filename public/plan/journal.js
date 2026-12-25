import {dictionary,t,el,div,p,hint,heading,eyebrow,row,card,badge,field,area,input,button,ref,text,minutes,material,info,date,
  fullDate,visibilityInfo,confirmAction} from './ui.js?v=1135';

// Confirmed sessions and what the server saw during them. Also used for a plan step.
dictionary({
  journal:'Дневник занятий|Study journal|יומן הלימודים',
  journalTitle:'Итог занятия готов|Your session summary is ready|סיכום המפגש מוכן',
  journalHint:'Проверьте и подтвердите. В следующий раз наставник начнёт с этого места.|Check and confirm. Your tutor will pick up from here next time.|בדקו ואשרו. בפעם הבאה המורה ימשיך מכאן.',
  journalNote:'Занятия, которые вы подтвердили. По ним наставник выбирает, что повторить и с чего начать.|Sessions you confirmed. Your tutor uses them to choose what to review and where to start.|מפגשים שאישרתם. לפיהם המורה בוחר על מה לחזור ומאיפה להתחיל.',
  topicList:'Темы грамматики|Grammar topics|נושאי דקדוק',
  topicOk:'Получается|Going well|מצליח',
  topicAgain:'Повторить|Review|לחזור',
  topicHint:'Снимите отметку, если тема указана неверно.|Clear a topic that does not belong here.|בטלו סימון של נושא שאינו נכון.',
  sessionFacts:'Что было на занятии|What you did|מה היה במפגש',
  readLine:'строка {0} из {1}|line {0} of {1}|שורה {0} מתוך {1}',
  readFrom:'строки {0}–{1} из {2}|lines {0}–{1} of {2}|שורות {0}–{1} מתוך {2}',
  readDone:'дочитано|finished|הושלם',
  wordsRecalled:'Вспомнились|Recalled|נזכרתם',
  wordsAgain:'Ещё повторить|Review again|לחזור שוב',
  lessonStage:'этап {0} из {1}|stage {0} of {1}|שלב {0} מתוך {1}',
  forget:'Удалить запись|Delete entry|מחיקת הרשומה',
  forgetHint:'Запись исчезнет из дневника, и наставник перестанет её учитывать. Оценки слов сохранятся.|The entry leaves your journal and your tutor stops using it. Word ratings stay.|הרשומה תימחק והמורה לא יתחשב בה. דירוגי המילים יישמרו.',
  timeOptional:'Минут занимались, если помните|Minutes, if you remember|דקות, אם זכור לכם',
  dontSave:'Не сохранять|Don’t save|לא לשמור',
  stepDone:'Отметить занятие плана пройденным|Mark the plan session as completed|לסמן שהמפגש בתוכנית הושלם',
  stepMoved:'Этот шаг программы уже изменился. Итог сохранится в дневнике, программа останется прежней.|This step of the program has changed. The summary goes to your journal and the program stays as it is.|שלב זה בתוכנית השתנה. הסיכום יישמר ביומן והתוכנית תישאר כפי שהיא.',
  waitsUntil:'Предложил {0}. Черновик хранится до {1}.|Proposed by {0}. The draft is kept until {1}.|הוצע על ידי {0}. הטיוטה נשמרת עד {1}.',
  timeSpentHere:'Сколько минут занимались|Minutes you studied|כמה דקות למדתם',
  probe_listening:'Слух|Listening|האזנה',
  probe_speaking:'Разговор|Conversation|שיחה',
  probe_phrases:'Фразы|Phrases|ביטויים',
  probe_task:'Учебная задача|Study problem|בעיה לימודית',
  moreSessions:'Ранние занятия|Earlier sessions|מפגשים קודמים'
});
const hebrew=w=>el('bdi',{class:'badge',lang:'he',dir:'rtl'},w);
const topicName=x=>text(document.documentElement.lang==='he'&&x.title_he||x.title);
function place(m){
  if(m.finished)return t('readDone');
  if(!m.line||!m.rows)return '';
  return m.from_line?t('readFrom',m.from_line,m.line,m.rows):t('readLine',m.line,m.rows);
}
export function factsBlock(facts){
  if(!facts)return null;
  const {materials=[],words}=facts;
  return div('stack',materials.map(m=>div('note',material(m.title,m.link),place(m)&&hint(place(m)))),
    words?.recalled.length>0&&div('note',eyebrow(t('wordsRecalled')),div('chips',words.recalled.map(hebrew))),
    words?.again.length>0&&div('note',eyebrow(t('wordsAgain')),div('chips',words.again.map(hebrew))));
}
export function topicsBlock(list,lesson){
  if(!list?.length&&!lesson)return null;
  return div('stack',lesson&&div('note',text(lesson.title,'p'),lesson.of>1&&hint(t('lessonStage',lesson.stage,lesson.of))),
    list?.map(x=>div('note',row(topicName(x),badge(t(x.status==='ok'?'topicOk':'topicAgain'),x.status==='ok'?'positive':'amber')),
      x.mistake&&text(x.mistake,'p'))));
}
// Checkboxes for what the assistant named and the server found. value() goes into the command.
export function reviewBlock(offer){
  const {result,facts}=offer.payload;
  const topics=result.topics||[],lesson=result.ready_lesson;
  const boxes=topics.map(x=>input('topic',x.id,{type:'checkbox',checked:true}));
  const keep=input('facts','yes',{type:'checkbox',checked:true});
  const root=div('stack',
    lesson&&topicsBlock(null,lesson),
    topics.length>0&&[heading(t('topicList'),2),topics.map((x,i)=>el('label',{class:'consent'},boxes[i],
      el('span',{},topicName(x),' · ',t(x.status==='ok'?'topicOk':'topicAgain'),x.mistake&&text(x.mistake,'p','hint')))),hint(t('topicHint'))],
    facts&&[heading(t('sessionFacts'),2),factsBlock(facts),el('label',{class:'consent'},keep,el('span',{},t('keepFacts')))]);
  root.hidden=!root.childElementCount;
  return {root,value(){
    const kept=topics.filter((x,i)=>boxes[i].checked).map(({id,status,mistake})=>({id,status,...(mistake?{mistake}:{})}));
    return {result:{...(kept.length?{topics:kept}:{}),...(lesson?{ready_lesson:{id:lesson.id,stage:lesson.stage}}:{})},
      ...(facts?{facts:keep.checked}:{})};
  }};
}
// The open step of the plan, when this session was about it. The learner decides whether the step is finished.
function planStep(a,x){
  const v=a.board.plan,next=v?.state==='active'&&v.next;
  if(!next?.link)return null;
  const step=new URL(next.link,location.origin),q=step.searchParams;
  if(q.has('day'))return x.ready_lesson?.id===q.get('ready')&&String(x.ready_lesson.stage)===q.get('day')?{...next,done:true}:null;
  if(q.has('ready'))return x.ready_lesson?.id===q.get('ready')?{...next,done:x.ready_lesson.stage>=x.ready_lesson.of}:null;
  const here=x.link&&new URL(x.link,location.origin);
  if(!here||step.pathname!=='/grammar/'||here.pathname!==step.pathname||here.searchParams.get('topic')!==q.get('topic'))return null;
  return {...next,done:here.searchParams.get('part')===(q.get('to')||q.get('part'))};
}
export const PROBES={listening:3,speaking:5,phrases:10,task:3};
// The points of a check, as they will be saved.
export const probesLine=x=>x?div('chips',Object.entries(x).map(([k,n])=>badge(t('probe_'+k)+' · '+n+' / '+PROBES[k]))):null;
export const journalOffer=a=>journalForm(a,a.board.offer);
// offer is an assistant's draft, or only a payload when the learner studied on the site.
export function journalForm(a,offer){
  const x=offer.payload.result;
  const form=el('form',{class:'stack',novalidate:true});
  const summary=area('summary',x.summary,800,3,{required:true});
  const next=area('next_step',x.next_step,400,2);
  const time=input('minutes',x.minutes,{type:'number',min:1,max:360,inputmode:'numeric'});
  const review=reviewBlock(offer);
  const step=offer.id?null:planStep(a,x);
  const mark=step&&input('step','yes',{type:'checkbox',checked:step.done});
  const need=()=>{time.required=!!mark?.checked;};
  if(mark){mark.onchange=need;need();}
  form.append(div('intro',offer.id&&eyebrow(t('proposals')),heading(t('journalTitle'),1),p(t('journalHint')),offer.id&&!offer.payload.journal&&info(t('stepMoved'))),
    card(probesLine(x.probes),mark&&div('note',el('label',{class:'consent'},mark,el('span',{},t('stepDone'),text(step.title,'p','hint')))),
      field(t('summary'),summary),field(t('nextStep'),next),review.root,field(t(mark?'timeSpentHere':'timeOptional'),time),visibilityInfo(a),
      div('formActions',row(button(t('complete'),null,'primary','success',{type:'submit'}),
        offer.id?button(t('reject'),async()=>{
          if(await confirmAction(t('reject'),t('dropOffer'),t('reject'),true))a.command({action:'reject',offer:offer.id},'today');
        },'quiet red'):button(t('dontSave'),()=>a.go('today'),'quiet'))),offer.id&&hint(t('waitsUntil',offer.client,fullDate(offer.expires)))));
  form.oninput=()=>a.mark();
  form.onsubmit=e=>{
    e.preventDefault();
    if(!form.reportValidity())return;
    const picked=review.value(),{topics:_topics,ready_lesson:_lesson,minutes:_minutes,...rest}=x;
    const points=x.probes?{probes:x.probes}:{};
    if(mark?.checked){
      const v=a.board.plan;
      return a.command({action:'finish',plan:ref(v),lesson_id:step.id,...(picked.facts===undefined?{}:{facts:picked.facts}),
        result:{summary:summary.value.trim(),next_step:next.value.trim(),...picked.result,...points,minutes:+time.value,mode:v.budget.fit.mode,material:step.source||step.title.slice(0,180),link:step.link}},'today');
    }
    a.command({action:'record',...(offer.id?{offer:offer.id}:{}),...(picked.facts===undefined?{}:{facts:picked.facts}),
      entry:{...rest,summary:summary.value.trim(),next_step:next.value.trim(),...picked.result,...(time.value?{minutes:+time.value}:{})}},'results');
  };
  return form;
}
function entry(a,x,open){
  return el('details',{class:'event',open},el('summary',{},el('span',{class:'hint'},date(x.at,undefined,true)),' · ',text(x.summary.length>90?x.summary.slice(0,90)+'…':x.summary,'bdi')),
    x.minutes&&div('chips',badge(minutes(x.minutes))),x.summary.length>90&&text(x.summary,'p'),topicsBlock(x.topics,x.ready_lesson),probesLine(x.probes),factsBlock(x.facts),
    x.difficulties?.length>0&&div('note',eyebrow(t('difficult')),text(x.difficulties.join(' · '),'p')),
    x.next_step&&div('note',eyebrow(t('nextStep')),text(x.next_step,'p')),x.advice&&div('note',eyebrow(t('advice')),text(x.advice,'p')),
    x.hypothesis&&div('note',eyebrow(t('hypothesis')),text(x.hypothesis,'p')),
    material(x.material,x.link),x.from&&hint(t('proposedBy',x.from)+' · '+t('agreed')),
    row(button(t('forget'),async()=>{
      if(await confirmAction(t('forget'),t('forgetHint'),t('forget'),true))a.command({action:'forget',entry:x.id},a.tab);
    },'quiet red')));
}
export function journalCard(a,limit=60){
  const list=a.board.journal||[];
  if(!list.length)return null;
  return card(heading(t('journal')),hint(t('journalNote')),list.slice(0,limit).map((x,i)=>entry(a,x,i===0)),
    list.length>limit&&button(t('moreSessions'),()=>a.go('results'),'quiet'));
}
