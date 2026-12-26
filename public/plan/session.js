import {Core,visibilityInfo,sourceField,dictionary,t,el,div,p,hint,heading,eyebrow,row,card,field,area,select,input,button,ref,minutes,material,text,
  link,fold,focus,copyPrompt,info,fullDate,confirmAction} from './ui.js?v=1137';
import {attemptChooser,exerciseFact,reviewLink} from './insights.js?v=1137';
import {readingPosition} from './position.js?v=1137';
import {adapt} from './adapt.js?v=1137';
import {splitList,ready,canonicalAddress,editor} from './editor.js?v=1137';
import {picker} from './picker.js?v=1137';
import {factsBlock,topicsBlock,reviewBlock,probesLine} from './journal.js?v=1137';
import {changeHint,portionBox} from './adaptive.js?v=1137';

dictionary({
  timeOptions:'Выберите длительность занятия|Choose a session length|בחירת משך מפגש',
  originalTime:'По программе|Program time|לפי התוכנית',
  quick:'У меня меньше времени|I have less time|יש לי פחות זמן',
  chooseOther:'Выбрать другое|Choose another|בחירת חומר אחר',
  difficult:'Что вызвало трудности|What was difficult|מה היה קשה',
  difficultyHint:'Укажите до 8 затруднений через запятую.|Up to 8, separated by commas.|עד 8 קשיים, מופרדים בפסיק.',
  nextStep:'С чего начать в следующий раз|Where to start next time|מאיפה להתחיל בפעם הבאה',
  hypothesis:'Предположение помощника|Assistant hypothesis|השערת העוזר',
  assumption:'Это возможное объяснение. Удалите его, если не согласны.|This is a possible explanation. Remove it if you disagree.|זה הסבר אפשרי. אם אינכם מסכימים, מחקו אותו.',
  moreExercise:'Больше времени на повторение. В прошлом упражнении пока нет верного решения.|Extra review time because the previous exercise has no correct solution on record.|ניתנה תוספת זמן לחזרה כי לתרגיל הקודם טרם נרשם פתרון נכון.',
  moreRepeat:'Больше времени на повторение по вашей просьбе.|More review time as you requested.|יותר זמן לחזרה לפי בקשתכם.',
  moreHard:'Больше времени на повторение с учётом последней трудности.|More review time for the difficulty you reported.|יותר זמן לחזרה בגלל הקושי שציינתם.',
  study:'Начать занятие|Start session|התחלת מפגש',
  continue:'Продолжить|Continue|המשך',
  useChat:'Заниматься в чате|Study in chat|לימוד בשיחה',
  shareTip:'Включите «Мой учебный план» для выбранного помощника. Затем скопируйте запрос в свой чат. Текст никуда не отправляется автоматически.|Allow My learning plan for the assistant you choose. Then copy the prompt to your chat. Nothing is sent automatically.|אפשרו גישה לתוכנית הלימודים לעוזר הנבחר והעתיקו את הבקשה לשיחה. דבר לא נשלח אוטומטית.',
  accessGranted:'План доступен этим подключениям|Connections with plan access|חיבורים עם גישה לתוכנית',
  shareOff:'Ваш план пока видите только вы.|Only you can see your plan for now.|רק אתם רואים כעת את התוכנית.',
  inChat:'Вставьте запрос в новый или текущий чат с подключённым LinguistPro.|Paste this into any new or existing chat connected to LinguistPro.|הדביקו בשיחה חדשה או קיימת עם חיבור ל־LinguistPro.',
  invite:'Помоги составить индивидуальную программу изучения иврита в LinguistPro. По одному уточни мою цель, уровень, время и предпочтения. Согласуй со мной источники. Пришли ссылку на черновик для проверки и утверждения.|Help me plan my Hebrew studies in LinguistPro. Ask one question at a time about my goal, level, availability and preferences. Check my sources with me. Give me a link to review and approve the draft.|עזור לי לבנות תוכנית אישית לעברית ב־LinguistPro. שאל שאלה אחת בכל פעם על היעד, הרמה, הזמן וההעדפות שלי. סכם איתי את המקורות ושלח לי קישור לבדיקת הטיוטה ואישורה.',
  design:'Посмотри мою сохранённую цель и предпочтения в LinguistPro. Помоги составить программу по моим материалам и согласованным источникам. Предложи изменения в текущем плане и дай ссылку для утверждения.|Use my saved goal and preferences in LinguistPro to plan my learning with my materials and agreed sources. Propose an update to my current plan and give me the approval link.|בדוק את היעד וההעדפות שלי ב־LinguistPro. בנה תוכנית לפי החומרים שלי והמקורות שסיכמנו. הצע עדכון לתוכנית הפעילה ושלח קישור לאישור.',
  chatSession:'Продолжим обучение. Проверь мой план в LinguistPro, последний итог и место остановки. Сегодня у меня {0}. Нагрузка — {1}. Предложи следующий шаг и дождись моего ответа.|Let’s continue studying. Check my LinguistPro plan, latest result and checkpoint. I have {0} today. Difficulty is {1}. Suggest the next step and wait for my reply.|נמשיך ללמוד. בדוק את התוכנית שלי ב־LinguistPro, את התוצאה האחרונה ואת נקודת העצירה. היום יש לי {0}. רמת הקושי היא {1}. הצע צעד הבא וחכה לתשובה.',
  chatFinish:'Подведи итог нашего занятия по текущему плану LinguistPro. Уточни фактическое время и мою оценку сложности. Предложи, что повторить, и дай ссылку для подтверждения итога.|Summarize our session for the active LinguistPro plan. Ask for actual time and my difficulty rating. Suggest what to review and give me the confirmation link.|סכם את המפגש לפי התוכנית הפעילה ב־LinguistPro. שאל על הזמן בפועל ורמת הקושי שחוויתי. הצע מה לחזור עליו ושלח קישור לאישור הסיכום.',
  chatAdjust:'Помоги адаптировать выбранный материал из моего плана LinguistPro к моему уровню. Сначала предложи варианты и дождись решения. Если я попрошу создать новый материал, сохрани его отдельно от оригинала.|Help adapt the selected material in my LinguistPro plan to my level. Suggest options first and wait for me. If I request new material, save it separately from the original.|עזור לי להתאים את החומר הנבחר בתוכנית שלי ב־LinguistPro לרמתי. הצע אפשרויות וחכה להחלטה שלי. אם אבקש ליצור חומר חדש, שמור אותו בנפרד מהמקור.',
  adapt:'Адаптировать материал с помощником|Adapt with your assistant|התאמה בעזרת העוזר',
  stopHere:'Сохранить место|Save checkpoint|שמירת נקודת עצירה',
  where:'Где остановились|Where you left off|איפה עצרתם',
  whereHint:'Что открыть или с чего начать в следующий раз?|What should you open or do first next time?|מה לפתוח או לעשות בפעם הבאה?',
  stage:'Текущий шаг|Current step|השלב הנוכחי',
  review:'Повторение|Review|חזרה',
  practice:'Основное задание|Main task|משימה עיקרית',
  check:'Самопроверка|Self-check|בדיקה עצמית',
  reviewHelp:'Вернитесь к тому, что вы хотели повторить.|Revisit what you wanted to review.|חזרו על מה שרציתם לתרגל.',
  reviewFirst:'Вспомните, что уже знаете по теме.|Recall what you already know on this topic.|היזכרו במה שכבר ידוע לכם בנושא.',
  checkHelp:'Сверьтесь с заданием. Что уже получается без подсказки?|Check the task. What can you do without help?|בדקו את המשימה. מה הצלחתם לעשות ללא עזרה?',
  todayMins:'Сегодня есть, мин|Available minutes today|דקות זמינות היום',
  singleSession:'Изменения времени и нагрузки действуют только для этого занятия.|Time and difficulty changes apply to this session only.|שינוי הזמן והעומס חל רק על המפגש הזה.',
  targetNow:'Ориентир для подбора — {0}% знакомой лексики. На разбор предлагается до {1} слов.|Aim for {0}% familiar vocabulary and examine up to {1} words.|יעד הבחירה הוא {0}% מילים מוכרות. מומלץ לבדוק עד {1} מילים.',
  wrapUp:'Подвести итог|Wrap up|סיכום המפגש',
  result:'Итог занятия|Session result|תוצאת המפגש',
  actual:'Сколько минут занимались?|How many minutes did you spend?|כמה דקות למדתם?',
  summary:'Что получилось?|What did you accomplish?|מה הצלחתם לעשות?',
  achievement:'Как справились?|How did it go?|איך התמודדתם?',
  independent:'Самостоятельно|On my own|באופן עצמאי',
  hint:'С подсказкой|With help|בעזרת רמז',
  repeat:'Хочу повторить|I want to repeat|ארצה לחזור שוב',
  practised:'Просто практиковался|Practiced without a score|תרגול ללא ציון',
  effort:'Какова была нагрузка?|How difficult was it?|מה הייתה רמת הקושי?',
  easy:'Легко|Easy|קל',
  fit:'В самый раз|Just right|מתאים בדיוק',
  hard:'Сложно|Hard|קשה',
  unrated:'Без оценки|Skip rating|ללא דירוג',
  revisit:'Что повторить|Review next time|מה לחזור עליו',
  advice:'Совет на следующий раз|Advice for next time|המלצה לפעם הבאה',
  moreAboutResult:'Подробности и оценка|Details and rating|פרטים והערכה',
  complete:'Подтвердить итог|Confirm result|אישור התוצאה',
  ratingHelp:'Оценка сложности влияет только на будущий подбор в этом режиме.|Your difficulty rating only adjusts future recommendations in this mode.|דירוג הקושי משפיע רק על ההמלצות הבאות במצב זה.',
  resultWarning:'После подтверждения занятие будет отмечено пройденным. {0}|Confirmation marks this session complete. {0}|האישור יסמן את המפגש כהושלם. {0}',
  resultInChat:'Попросить итог в чате|Ask in chat for a summary|בקשת סיכום בשיחה',
  anotherMaterial:'Выбран другой материал|Different material selected|נבחר חומר אחר',
  restore:'Вернуть материал из программы|Use original assignment|חזרה לחומר שבתוכנית',
  clearPlace:'Убрать отметку места|Clear checkpoint|הסרת נקודת עצירה',
  clearPlaceDetail:'Место остановки и временный выбор материала будут сброшены. Занятие останется в плане.|This clears the checkpoint and temporary material choice. The session stays in your plan.|נקודת העצירה והבחירה הזמנית יימחקו. המפגש יישאר בתוכנית.',
  sharedAfter:'Сначала сохраните место остановки и выбор материала, чтобы помощник их увидел.|Save your checkpoint and material choice first so your assistant can see them.|שמרו תחילה את נקודת העצירה ובחירת החומר כדי שהעוזר יראה אותן.',
  atStep:'Шаг {0} из 3|Step {0} of 3|שלב {0} מתוך 3',
  nextStage:'Дальше|Next step|לשלב הבא',
  changedSource:'Материал обновлён или недоступен. Прежний расчёт не учитывается.|Material changed or became unavailable. The earlier sample is excluded.|החומר השתנה או אינו זמין. החישוב הקודם אינו נכלל.',
  noReceipt:'Срок расчёта истёк или изменился источник. Итог сохранён без оценки знакомости.|The sample expired or the source changed. Saved without a familiarity estimate.|תוקף המדידה פג או שהמקור השתנה. נשמר ללא אומדן היכרות.',
  estimateAt:'При подборе {0} · отрывок из {1} слов|When chosen on {0} · {1} words sampled|בעת הבחירה ב־{0} · נבדקו {1} מילים',
  previous:'В прошлый раз|Last time|בפעם הקודמת',
  none:'Пока нет|None yet|עוד אין',
  agreed:'Подтверждено вами|Confirmed by you|אושר על ידכם',
  proposedBy:'Предложил {0}|Proposed by {0}|הצעה מאת {0}',
  myself:'Записано вами|Recorded by you|נרשם על ידכם'
});
export function chat(a,prompt){
  return div('chat',a.board.access.length?hint(t('inChat')):info(p(t('shareOff')),hint(t('shareTip'))),
    copyPrompt(prompt),row(link(t('manage'),'/assistant.html?plan_access=2#mentor','quiet','mark-mentor',true),
      link(t('mentor'),'/assistant.html?plan_access=2','quiet',null,true)));
}
const steps=['review','practice','check'];
function promptFor(minutesCount,mode){return t('chatSession',minutes(minutesCount),t(mode));}
export function chatPanel(a,v){
  return fold(t('useChat'),chat(a,v?.next?promptFor(v.budget.minutes,v.budget.fit.mode):t(v?'design':'invite')));
}
export function sampleNote(sample,state){
  if(state)return hint(t(state==='changed_source'?'changedSource':state==='settings_changed'?'measurementReset':'noReceipt'));
  if(sample?.portion)return div('note',portionBox(sample.portion,sample.adjustment),
    Number.isFinite(sample.familiar_min_pct)&&hint(t('coverage',sample.familiar_min_pct)));
  if(!Number.isFinite(sample?.familiar_min_pct))return null;
  return div('note',p(t('coverage',sample.familiar_min_pct)),hint(t('estimateAt',fullDate(sample.at),sample.sample_tokens)));
}
export function resultSummary(r){
  return div('summary',text(r.summary,'p'),topicsBlock(r.topics,r.ready_lesson),probesLine(r.probes),factsBlock(r.facts),exerciseFact(r.exercise),
    r.difficulties?.length>0&&div('note',eyebrow(t('difficult')),text(r.difficulties.join(' · '),'p')),
    r.hypothesis&&div('note',eyebrow(t('hypothesis')),text(r.hypothesis,'p')),
    r.next_step&&div('note',eyebrow(t('nextStep')),text(r.next_step,'p')),r.advice&&div('note',eyebrow(t('advice')),text(r.advice,'p')),
    r.revisit?.length>0&&div('note',eyebrow(t('revisit')),text(r.revisit.join(' · '),'p')),
    material(r.material,r.link),sampleNote(r.sample,r.measurement),hint([r.from?t('proposedBy',r.from):t('myself'),r.from&&t('agreed')].filter(Boolean).join(' · ')));
}
export function session(a,v,{quick=false,search=false}={}){
  const lesson=v.next,ck=v.checkpoint,last=v.log.at(-1);
  const shorter=Math.max(5,Math.min(15,Math.floor(v.budget.minutes/2)));
  const time=input('minutes',quick?shorter:v.budget.minutes,{type:'number',min:5,max:180,inputmode:'numeric',required:true});
  const mode=select('mode',v.budget.fit.mode,Core.modes);
  const where=area('resume',ck?.resume,400,2);
  const stages=div('stages');
  const planned=lesson.minutes||v.program.minutes;
  const times=div('timeChoices');
  times.setAttribute('role','group');times.setAttribute('aria-label',t('timeOptions'));
  for(const value of [...new Set([5,10,15,20,30,planned])].sort((a,b)=>a-b)){
    const label=minutes(value)+(value===planned?' · '+t('originalTime'):'');
    times.append(button(label,()=>{
      time.value=value;optionsChange();
    },'timeChoice',null,{'data-time':value}));
  }
  const detail=div('assignment');
  const sources=div('selected');
  const prompt=div('stack');
  const target=div('hint');
  let stage=ck?.stage||'review';
  let sampleRef=null;
  let recommendation=ck?.sample?{portion:ck.sample.portion,direction:ck.sample.adjustment,channel:ck.sample.channel}:null;
  let selected={material:ck?.material||lesson.source,link:ck?ck.link:lesson.link};
  const position=readingPosition(a,v);
  position.reset(selected.link,ck?.line);
  function values(){
    if(!time.reportValidity()){focus(time);return null;}
    return {minutes:+time.value,mode:mode.value};
  }
  const chosen=picker(a,v,values,item=>{
    sampleRef=item.sample_ref||null;recommendation=item.workload||null;
    selected={material:item.title,link:item.link?new URL(item.link,location.origin).pathname+new URL(item.link,location.origin).search:''};
    position.reset(selected.link);updateSource();draw();a.mark();focus(sources);
  });
  function updateSource(){
    const changed=selected.material!==lesson.source||selected.link!==lesson.link;
    sources.replaceChildren();
    if(changed)sources.append(eyebrow(t('anotherMaterial')));
    const entry=material(selected.material,selected.link);
    if(entry)sources.append(entry);
    const advice=portionBox(recommendation?.portion,recommendation?.direction,recommendation?.portion_focus);
    if(advice)sources.append(advice);
    if(changed)sources.append(button(t('restore'),()=>{sampleRef=null;recommendation=null;selected={material:lesson.source,link:lesson.link};position.reset(selected.link);updateSource();draw();a.mark();},'quiet'));
    sources.hidden=!entry&&!changed;
  }
  function changeStep(k){
    stage=k;a.mark();draw();focus(detail);
  }
  function draw(){
    const b=Core.budget(time.validity.valid?+time.value:v.budget.minutes,mode.value,v.log.slice(v.calibration_from),v.program.targets,
      recommendation?.channel||Core.channel(lesson.skill));
    for(const btn of times.children)btn.setAttribute('aria-pressed',String(+btn.dataset.time===+time.value));
    target.textContent=t('targetNow',b.fit.target,b.terms);
    const change=changeHint(b.adjustment?.direction);
    if(change&&!recommendation?.portion)target.append(change);
    if(b.review_reason)target.append(p(t(({exercise:'moreExercise',repeat:'moreRepeat',difficulty:'moreHard'})[b.review_reason])));
    stages.replaceChildren(...steps.map((k,i)=>button(div('step',el('span',{},String(i+1)),el('strong',{},t(k)),el('small',{},minutes(b[k]))),
      ()=>changeStep(k),'stage',null,{'aria-pressed':String(k===stage)})));
    detail.replaceChildren(eyebrow(t('atStep',steps.indexOf(stage)+1)),heading(t(stage),3));
    if(stage==='review'){
      detail.append(p(t(last?'reviewHelp':'reviewFirst')));
      if(last?.revisit.length)detail.append(text(last.revisit.join(' · '),'p'));
      if(last?.next_step)detail.append(text(last.next_step,'p'));
      if(last?.advice)detail.append(text(last.advice,'p'));
      detail.append(reviewLink());
    }else{
      detail.append(text(lesson.task,'p'));
      if(stage==='check')detail.append(p(t('checkHelp')));
    }
    if(stage!=='check')detail.append(button(t('nextStage'),()=>changeStep(steps[steps.indexOf(stage)+1]),'quiet','chevron-right'));
    prompt.replaceChildren(chat(a,promptFor(b.minutes,b.fit.mode)));
  }
  function optionsChange(){
    a.mark();chosen.reset();
    if(recommendation){recommendation=null;sampleRef=null;updateSource();sources.append(hint(t('measurementReset')));}
    draw();
  }
  time.oninput=mode.onchange=optionsChange;
  where.oninput=()=>a.mark();
  updateSource();draw();
  const save=()=>{
    const params=values();if(!params)return;
    const place=position.value();if(!place)return;
    a.command({action:'checkpoint',plan:ref(v),lesson_id:lesson.id,checkpoint:{...params,...selected,...place,stage,resume:where.value},...(sampleRef?{sample_ref:sampleRef}:{})},'today');
  };
  const finish=()=>{
    const params=values();if(!params)return;
    const payload={...params,...selected,sampleRef};
    const previous=a.dirty;
    const page=wrap(a,v,{draft:payload,back:async()=>{
      if(!a.resultDirty||await a.discard()){a.dirty=previous;a.screen(root);}
    }});
    a.resultDirty=false;a.screen(page);
  };
  const root=div('stack',div('intro',eyebrow(t('lesson',v.log.length+1)+' · '+t(lesson.skill)),text(lesson.title,'h1'),lesson.task!==lesson.title&&text(lesson.task,'p')),
    card(div('fields',field(t('todayMins'),time),field(t('mode'),mode)),times,hint(t('singleSession')),target,stages,detail,
      sources,chosen.root,adapt(v,()=>a.open('editor',()=>editor(a,{edit:true,withMaterial:true}))),
      fold(t('useChat'),hint(t('sharedAfter')),prompt)),
    card(position.root,field(t('where'),where,t('whereHint')),visibilityInfo(a),
      row(button(t('stopHere'),save,'secondary','bookmark'),button(t('wrapUp'),finish,'primary','success'))));
  if(search){chosen.root.open=true;requestAnimationFrame(()=>focus(chosen.root.querySelector('[name=query]')));}
  if(quick)requestAnimationFrame(()=>{if(time.isConnected){a.mark();focus(time);}});
  return root;
}
export function wrap(a,v,{draft,offer,back}){
  const x=offer?.payload.result||draft;
  const form=el('form',{class:'stack',novalidate:true});
  const summary=area('summary',x.summary,800,4,{required:true});
  const time=input('minutes',offer?x.minutes:'',{type:'number',min:1,max:360,required:true,inputmode:'numeric'});
  const mode=select('mode',x.mode,Core.modes);
  const effort=select('effort',x.effort||'unrated',['unrated','easy','fit','hard']);
  const outcome=select('outcome',x.outcome||'practised',['practised','independent','hint','repeat']);
  const advice=area('advice',x.advice,560,2);
  const nextStep=area('next_step',x.next_step,400,2);
  const hypothesis=offer&&x.hypothesis?area('hypothesis',x.hypothesis,360,2):null;
  const difficult=input('difficulties',x.difficulties?.join(', '),{maxlength:830});
  const revisit=input('revisit',x.revisit?.join(', '),{maxlength:850});
  const source=input('material',x.material,{maxlength:180});
  const address=input('link',x.link,{maxlength:1200});
  const proof=attemptChooser(a,v,address);
  const review=offer?reviewBlock(offer):null;
  const changed=offer&&(v.checkpoint?.link||v.next.link)&&!(x.link||x.material);
  const useCurrent=button(t('restore'),()=>{
    source.value=v.checkpoint?.material||v.next.source||'';
    address.value=v.checkpoint?.link||v.next.link||'';
    address.dispatchEvent(new Event('change'));proof.reset();a.mark();a.resultDirty=true;
  },'quiet');
  // An assistant's draft is already filled in. One look and one press are enough; the rest is folded.
  const ratings=[field(t('mode'),mode),field(t('achievement'),outcome),field(t('effort'),effort)];
  const rest=[hint(t('ratingHelp')),field(t('difficult'),difficult,t('difficultyHint')),field(t('revisit'),revisit,t('topicsHint')),
    !offer&&field(t('nextStep'),nextStep),field(t('advice'),advice),hypothesis&&field(t('hypothesis'),hypothesis,t('assumption')),
    field(t('sourceTitle'),source),sourceField(address),changed&&useCurrent,proof.root];
  const more=offer&&fold(t('moreAboutResult'),div('stack',div('fields',ratings),rest));
  form.append(div('intro',eyebrow(offer?t('proposals'):t('title')),heading(t('result'),1),
    text(v.next.title,'h2'),offer&&p(t('journalHint'))),
    card(field(t('summary'),summary),offer?[field(t('nextStep'),nextStep),field(t('actual'),time),review.root,more]:
      [div('fields',field(t('actual'),time),...ratings),...rest],
      !offer&&fold(t('resultInChat'),chat(a,t('chatFinish'))),
      hint(t('resultWarning',t('noChange'))),visibilityInfo(a),
      div(offer?'formActions':'',row(button(t('complete'),null,'primary','success',{type:'submit'}),button(t('back'),back||(()=>a.go('today')),'secondary'))),
      offer&&hint(t('waitsUntil',offer.client,fullDate(offer.expires)))));
  // A field that needs a correction must not stay folded.
  if(more)form.addEventListener('invalid',e=>{if(more.contains(e.target))more.open=true;},true);
  form.oninput=()=>{a.mark();a.resultDirty=true;};
  form.onsubmit=e=>{
    e.preventDefault();if(!ready(form))return;
    const terms=x.revisit&&revisit.value===x.revisit.join(', ')?x.revisit:splitList(revisit,10,80);
    if(!terms)return;
    const chosen=canonicalAddress(address);
    if(chosen===null)return;
    const difficulties=x.difficulties&&difficult.value===x.difficulties.join(', ')?x.difficulties:splitList(difficult,8,100);
    if(!difficulties)return;
    const result={summary:summary.value.trim(),advice:advice.value.trim(),revisit:terms,minutes:+time.value,
      difficulties,next_step:nextStep.value.trim(),hypothesis:hypothesis?.value.trim()||'',
      mode:mode.value,outcome:outcome.value,effort:effort.value,material:source.value.trim(),link:chosen};
    const picked=review?.value();
    Object.assign(result,picked?.result);
    a.command({action:'finish',plan:ref(v),lesson_id:v.next.id,result,...proof.value(),...(x.sampleRef&&chosen===x.link?{sample_ref:x.sampleRef}:{}),...(offer?{offer:offer.id}:{}),
      ...(picked?.facts===undefined?{}:{facts:picked.facts})},'today');
  };
  return form;
}
export async function clearCheckpoint(a,v){
  if(await confirmAction(t('clearPlace'),t('clearPlaceDetail'),t('clearPlace'),true))
    a.command({action:'clear_checkpoint',plan:ref(v)},'today');
}
