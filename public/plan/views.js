import {Core,lang,dictionary,t,el,div,p,hint,heading,eyebrow,row,card,badge,button,link,ref,date,fullDate,minutes,material,text,
  library,fold,progress,info,confirmAction,icon} from './ui.js?v=1138';
import {editor,profile,schedule,timeline,deadlineWarning} from './editor.js?v=1138';
import {session,wrap,chat,chatPanel,resultSummary,sampleNote,clearCheckpoint} from './session.js?v=1138';

import {diffPanel,historyList,draftList,fromVersion} from './continuity.js?v=1138';
import {jumpLink} from './position.js?v=1138';
import {journalCard,journalOffer} from './journal.js?v=1138';
import {sessionPanel,lessonsPage,studyLink} from './today.js?v=1138';
import {coursePage,courseCard} from './course.js?v=1138';
import {calendar} from './calendar.js?v=1138';
import {lifePage,lifeCard,checksCard} from './life.js?v=1138';
import {reviewPanel,timelineStats,patterns} from './insights.js?v=1138';
import {channelSelector,changeHint} from './adaptive.js?v=1138';

dictionary({
  welcome:'Иврит в вашем ритме|Hebrew at your pace|עברית בקצב שלכם',
  intro:'Поставьте цель, выберите дни и время. Добавьте свою программу или составьте её с ИИ-наставником. Здесь всегда видно, с чего продолжить.|Set a goal and study times. Add your own program or design it with an AI mentor. See where to pick up each day.|בחרו יעד, ימים וזמן ללימוד. הוסיפו תוכנית משלכם או בנו אותה עם עוזר חכם. כאן תמיד תדעו מאיפה להמשיך.',
  signIn:'Войти через Google|Sign in with Google|כניסה עם Google',
  signHint:'Войдите в LinguistPro, чтобы открыть свой план на любом устройстве.|Sign in to LinguistPro to access your plan on any device.|היכנסו ל־LinguistPro כדי לפתוח את התוכנית בכל מכשיר.',
  together:'С помощником|With an assistant|עם עוזר',
  own:'Самостоятельно|On your own|באופן עצמאי',
  ownIntro:'Начните с одной цели или вставьте свой план по строкам. Календарь распределит занятия по выбранным дням.|Start with a goal or paste your sessions line by line. The calendar uses your chosen study days.|התחילו ביעד או הדביקו תוכנית, מפגש בכל שורה. הלוח ישבץ את המפגשים בימים שבחרתם.',
  chatIntro:'Вы решаете, кто видит план. Помощник предлагает программу и итоги. Их можно проверить и изменить до сохранения.|You decide who can see your plan. Review or edit a proposed program and results before saving.|אתם קובעים מי יראה את התוכנית. אפשר לבדוק ולערוך את הצעות העוזר לתוכנית ולסיכומים לפני שמירה.',
  openOffer:'Войдите в ту же учётную запись LinguistPro, к которой подключён помощник, чтобы проверить предложение.|Sign in to the LinguistPro account linked to your assistant to review the proposal.|כדי לבדוק את ההצעה, היכנסו לחשבון LinguistPro שאליו מחובר העוזר.',
  yourGoal:'Моя цель|My goal|היעד שלי',
  addSteps:'Добавить занятия|Add sessions|הוספת מפגשים',
  noLessons:'Когда будете готовы, добавьте программу самостоятельно или попросите помощника подготовить её для утверждения.|Add sessions yourself or ask your assistant to propose a program for approval.|אפשר להוסיף מפגשים בעצמכם או לבקש מהעוזר להציע תוכנית לאישור.',
  doneHint:'Все занятия пройдены. Посмотрите итоги, дополните программу или выберите следующую цель.|All sessions are complete. View your results, extend this program or choose a new goal.|השלמתם את כל המפגשים. תוכלו לצפות בתוצאות, להוסיף מפגשים או לבחור יעד חדש.',
  missed:'Занятие было запланировано на {0} и по-прежнему первое в очереди. Можно начать сейчас или перенести оставшиеся даты.|This session was scheduled for {0}. It is still next. Start now or move the remaining dates.|המפגש תוכנן ל־{0} ועדיין ראשון בתור. אפשר להתחיל עכשיו או להזיז את המועדים הבאים.',
  early:'Можно начать раньше запланированной даты — {0}|Scheduled for {0}. You can start early.|נקבע ל־{0}. אפשר להתחיל מוקדם יותר.',
  upcoming:'Дальше по плану|Coming up|בהמשך התוכנית',
  viewProgram:'Вся программа|View program|כל התוכנית',
  viewResults:'К результатам|View results|לתוצאות',
  planList:'Мои планы|My plans|התוכניות שלי',
  empty:'Сейчас нет активной программы.|No active program.|אין תוכנית פעילה כרגע.',
  pausedHint:'Помощники не видят этот план, пока он на паузе. При возобновлении его увидят подключения с доступом к плану.|Assistants cannot read this paused plan. Resuming makes it visible to connections with plan access.|העוזרים אינם רואים את התוכנית המושהית. בהפעלה מחדש היא תהיה זמינה לחיבורים שהורשו.',
  pause:'Поставить на паузу|Pause plan|השהיית התוכנית',
  resumePlan:'Сделать активным|Activate plan|הפעלת התוכנית',
  inspect:'Посмотреть|View plan|צפייה בתוכנית',
  needPause:'Помощники потеряют доступ к программе. Занятия и итоги сохранятся.|Assistants will lose access to this program. Sessions and results will be kept.|העוזרים יאבדו גישה לתוכנית. המפגשים והתוצאות יישמרו.',
  stale:'Это предложение основано на предыдущей версии. Сравните его с текущей программой и попросите помощника обновить предложение.|This proposal uses an older version. Compare it with the current plan and ask your assistant for an update.|הצעה זו מבוססת על גרסה קודמת. השוו לתוכנית הנוכחית ובקשו הצעה מעודכנת.',
  expired:'Открыть текущий план|Open current plan|פתיחת התוכנית הנוכחית',
  offerInfo:'Черновики ожидают вашего решения. Срок хранения — до семи дней и не дольше доступа помощника.|Drafts await your decision for up to seven days or until access ends, whichever comes first.|הטיוטות ממתינות לאישור עד שבעה ימים או עד סיום ההרשאה, המוקדם מביניהם.',
  waitingResult:'Итог занятия ждёт подтверждения|A session summary awaits your confirmation|סיכום מפגש ממתין לאישורכם',
  waitingHint:'Проверьте и подтвердите, и наставник продолжит с этого места.|Check and confirm it, and your tutor will pick up from here.|בדקו ואשרו, והמורה ימשיך מכאן.',
  openResult:'Открыть итог|Open summary|פתיחת הסיכום',
  dropOffer:'Удалить черновик? Утверждённые данные сохранятся.|Discard this draft? Approved data stays unchanged.|למחוק את הטיוטה? המידע שאושר יישמר.',
  update:'Сверить с планом|Compare with plan|השוואה לתוכנית',
  export:'Скачать план с итогами|Download plan and results|הורדת התוכנית והתוצאות',
  print:'Печать|Print|הדפסה',
  remove:'Удалить план|Delete plan|מחיקת התוכנית',
  removeHint:'План, его прежние версии, место остановки, итоги и связанные черновики будут удалены. Отменить это действие нельзя. {0}|This permanently deletes the plan, older versions, checkpoint, results and linked drafts. {0}|התוכנית, הגרסאות הקודמות, נקודת העצירה, התוצאות והטיוטות המקושרות יימחקו לצמיתות. {0}',
  exportHint:'В файл JSON войдут цель, расписание, материалы по ссылкам и результаты. Храните его в безопасном месте.|The JSON file includes your goal, schedule, references and results. Keep it somewhere safe.|קובץ JSON יכלול את היעד, לוח הזמנים, קישורים ותוצאות. שמרו אותו במקום בטוח.',
  who:'Кто видит активный план|Who can see your active plan|מי רואה את התוכנית הפעילה',
  controls:'Ваши данные|Your data|הנתונים שלכם',
  sharingPeriod:'Доступ выдаётся каждому подключению отдельно и действует, пока вы его не отзовёте. При отзыве новые запросы блокируются. Ранее отправленные сообщения могут остаться в чатах.|Access is given to each connection separately and lasts until you revoke it. Revocation blocks future access. Older messages may remain in chats.|הגישה ניתנת בנפרד לכל חיבור ובתוקף עד שתבטלו אותה. ביטול חוסם גישה עתידית. הודעות קודמות עשויות להישאר בשיחות.',
  noEnd:'пока вы не отзовёте|until you revoke it|עד שתבטלו',
  until:'до {0}|until {0}|עד {0}',
  undo:'Отменить последний итог|Undo latest result|ביטול התוצאה האחרונה',
  undoHint:'Последний итог будет удалён. Занятие вернётся в очередь. Сохранённое ранее место снова увидят помощники с доступом к плану. {0}|The latest result will be removed and the session reopened. Assistants with plan access can see the restored checkpoint. {0}|התוצאה האחרונה תימחק והמפגש יחזור לתור. עוזרים מורשים יראו את נקודת העצירה שתשוחזר. {0}',
  undoBlocked:'Чтобы отменить последний итог, сначала уберите отметку места в новом занятии.|Clear the current checkpoint before undoing the latest result.|כדי לבטל תוצאה אחרונה הסירו תחילה את נקודת העצירה הנוכחית.',
  noResults:'Здесь появятся подтверждённые итоги занятий, ваши оценки сложности и советы на следующий раз.|Your confirmed results, difficulty ratings and advice for next time will appear here.|כאן יוצגו תוצאות שאושרו, דירוגי קושי והמלצות לפעם הבאה.',
  timeSpent:'Время по вашим отметкам|Time you reported|זמן לפי הדיווח שלכם',
  self:'Самостоятельно по самооценке|Independent by self-report|עצמאית לפי דיווח עצמי',
  skills:'Практика по навыкам|Practice by skill|תרגול לפי מיומנות',
  adaptive:'Как меняется подбор|How selection adapts|איך הבחירה משתנה',
  heldResult:'Оценка «Легко» не повышает нагрузку после подсказки, просьбы повторить или упражнения без верного решения.|An easy rating will not increase the load if you used a hint, asked to repeat or have no correct solution yet.|דירוג ״קל״ לא יעלה את העומס אחרי רמז, בקשה לחזרה או תרגיל שטרם נפתר נכון.',
  heldSample:'Есть оценки материалов за пределами выбранной нагрузки. Если отрывок заведомо легче и вы отметили «Легко» или наоборот, ориентир не меняется.|Some samples fell outside the target. An easy rating on an already easier sample, or a hard rating on an already harder sample, does not move the target.|חלק מהקטעים חרגו מהיעד. דירוג ״קל״ לקטע שכבר היה קל מהיעד או ״קשה״ לקטע קשה מהיעד לא ישנה אותו.',
  recentFeedback:'Почему изменился ориентир|Why the target changed|למה היעד השתנה',
  usualDay:'Распределение времени|Time breakdown|חלוקת הזמן',
  rule:'Ориентир — доля знакомых слов в отрывке. Обычно «Сложно» повышает его на 2 пункта, «Легко» снижает. Учитываем до 6 последних оценок в каждом режиме. Сдвиг до 6 пунктов с сохранением порядка режимов. Это ориентиры для подбора, они не измеряют уровень языка.|The target is the share of familiar words in a sample. Normally Hard raises it by 2 points and Easy lowers it. The last 6 ratings in each mode adjust it by up to 6 points. These are selection heuristics, not proficiency measures.|היעד הוא שיעור המילים המוכרות בקטע. בדרך כלל דירוג קשה מעלה אותו בשתי נקודות וקל מוריד. שש ההערכות האחרונות בכל מצב משנות אותו בעד שש נקודות. זהו אומדן לבחירת חומר בלבד.',
  personalFit:'Оценок учтено — {0} · легко {1} · сложно {2}|Ratings used · {0} · easy {1} · hard {2}|דירוגים בחישוב · {0} · קל {1} · קשה {2}',
  defaultFit:'Начальный ориентир|Starting target|יעד ראשוני',
  reset:'Вернуть исходную нагрузку|Reset difficulty targets|איפוס יעדי הקושי',
  resetHint:'Подбор во всех трёх режимах начнёт учитывать только новые оценки. История сохранится.|All three modes will use future ratings only. Your history will be kept.|כל שלושת המצבים יתחשבו רק בדירוגים חדשים. ההיסטוריה תישמר.',
  version:'Версия {0}|Version {0}|גרסה {0}',
  savedAt:'Сохранено {0}|Saved {0}|נשמר ב־{0}'
});
function hero(...nodes){return div('hero',div('visual'),div('heroBody',...nodes));}
function newPlan(a){return a.open('editor',()=>editor(a));}
function editActive(a){return a.open('editor',()=>editor(a,{edit:true}));}
function openSchedule(a,v){return a.open('schedule',()=>schedule(a,v));}
export function welcome(a,isGuest=false,url){
  const offer=new URLSearchParams(location.search).has('offer');
  return div('stack',hero(eyebrow(t('title')),heading(t('welcome'),1),
    p(isGuest&&offer?t('openOffer'):t('intro'),'welcomeText'),
    row(isGuest?link(t('signIn'),url,'btn accent'):button(t('setGoal'),()=>newPlan(a),'accent','list-add'),
      !isGuest&&a.board.items.length>0&&button(t('planList'),()=>a.go('settings'),'ghost','settings')),
    isGuest&&hint(t('signHint'))),
    div('grid',card(icon('calendar'),heading(t('own')),p(t('ownIntro')),library()),
      card(icon('mark-mentor'),heading(t('together')),p(t('chatIntro')),
        isGuest?link(t('mentor'),'/assistant.html?plan_access=2','quiet','mark-mentor'):chatPanel(a,null))));
}
// Below the session of a learner without a program: a goal is useful but not required.
function goalInvite(a){
  return card(heading(t('welcome')),p(t('intro')),row(button(t('setGoal'),()=>newPlan(a),'secondary','list-add'),
    a.board.items.length>0&&button(t('planList'),()=>a.go('settings'),'quiet','settings')),chatPanel(a,null));
}
function dropOffer(a,o){
  return button(t('reject'),async()=>{
    if(await confirmAction(t('reject'),t('dropOffer'),t('reject'),true))a.command({action:'reject',offer:o.id},'today');
  },'quiet red');
}
// The summary of the last session comes first: without it the tutor does not know where to continue.
function waitingResults(a){
  const entries=a.board.offers.filter(o=>o.kind==='result');
  if(!entries.length)return null;
  return card(heading(t('waitingResult')),hint(t('waitingHint')),entries.map((o,i)=>div('listRow',
    div('grow',text(o.title,'p'),hint([o.client,date(o.created,undefined,true)].join(' · '))),
    row(button(t('openResult'),()=>a.offer(o.id),i?'secondary':'primary','success'),dropOffer(a,o)))));
}
function proposals(a){
  const entries=a.board.offers.filter(o=>o.kind!=='result');
  if(!entries.length)return null;
  return card(heading(t('proposals')+' · '+entries.length),hint(t('offerInfo')),entries.map(o=>
    div('listRow',div('grow',row(badge(t('program')),text(o.client)),
      text(o.title,'p'),hint(t('until',fullDate(o.expires)))),
      row(button(t(o.stale?'update':'adjust'),()=>a.offer(o.id),'secondary'),
        dropOffer(a,o)))));
}
export function offerPage(a){
  const o=a.board.offer;
  // The step of the plan has moved on. The session itself is still worth keeping.
  if(o.payload.journal||o.kind==='result'&&(o.stale||!a.board.plan?.next))return journalOffer(a);
  if(o.stale){
    const x=o.payload.program;
    return div('stack',heading(t('proposals'),1),info(t('stale')),card(profile(x),timeline(x,o.payload.completed_count||0,true)),
      row(link(t('update'),'/plan/?view=program','btn secondary',null,true),button(t('expired'),()=>a.go('today'),'primary')));
  }
  return o.kind==='program'?editor(a,{edit:o.payload.revision,offer:o}):wrap(a,a.board.plan,{offer:o});
}
function lastLine(v){
  const last=v.log.at(-1);
  if(!last)return null;
  return card(eyebrow(t('previous')+' · '+date(last.at,v.program.zone)),text(v.program.lessons[v.log.length-1].title,'h2'),resultSummary(last));
}
function nextPanel(a,v){
  const p1=v.program,n=v.log.length,next=v.next,ck=v.checkpoint;
  const rest=p1.lessons.slice(n+1,n+4);
  return div('stack',hero(eyebrow(t('lesson',n+1)+' · '+t(next.skill)+' · '+minutes(v.budget.minutes)),
    div('goalPreview',el('span',{},t('yourGoal')+' · '),text(p1.goal)),
    text(next.title,'h1','lessonHeadline'),next.task!==next.title&&next.task.length<=120&&text(next.task,'p','briefTask'),
    row(studyLink(next)?link(t(ck?'continue':'study'),studyLink(next),'btn accent','play'):button(t(ck?'continue':'study'),()=>a.open('study',()=>session(a,v)),'accent','play'),
      button(t('viewProgram'),()=>a.go('program'),'ghost','calendar'))),
    div('dashboard daily',div('stack',
      card(eyebrow(t('today')+' · '+date(v.today,null,true)),
        next.task.length>120&&fold(t('fullTask'),text(next.title,'h3'),text(next.task,'p')),
        ck&&div('note',heading(t('where'),2),p(t(ck.stage)),ck.resume&&text(ck.resume,'p'),
          hint(t('savedAt',fullDate(ck.at))),jumpLink(ck),sampleNote(ck.sample,ck.measurement),button(t('clearPlace'),()=>clearCheckpoint(a,v),'quiet red')),
        v.overdue&&info(t('missed',date(next.date,null,true))),next.date>v.today&&p(t('early',date(next.date,null,true))),
        material(ck?ck.material:next.source,ck?ck.link:next.link),
        // A day of the life program has its own parts with their own minutes.
        !/[?&]ready=life-/.test(next.link||'')&&div('dayBudget',...['review','practice','check'].map(k=>div('allocation',el('strong',{},minutes(v.budget[k])),hint(t(k))))),
        v.budget.review_reason&&hint(t(({exercise:'moreExercise',repeat:'moreRepeat',difficulty:'moreHard'})[v.budget.review_reason])),
        row(v.budget.minutes>5&&button(t('quick'),()=>a.open('study',()=>session(a,v,{quick:true})),'secondary','play'),
          button(t((ck?.link||ck?.material||next.link||next.source)?'chooseOther':'pick'),
            ()=>a.open('study',()=>session(a,v,{search:true})),'secondary','search')),
        row(button(t('schedule'),()=>openSchedule(a,v),'quiet','calendar'),
          button(t('wrapUp'),()=>a.open('result',()=>wrap(a,v,{draft:{minutes:v.budget.minutes,mode:v.budget.fit.mode,
            material:ck?ck.material:next.source,link:ck?ck.link:next.link}})),'quiet','success')),
        chatPanel(a,v)),sessionPanel(a,{plan:true}),lastLine(v),journalCard(a,1),reviewPanel(a)),
      div('stack',card(eyebrow(t('yourGoal')),text(p1.goal,'h2'),
        hint([t(p1.level)+(lang==='he'?' ← ':' → ')+t(p1.target),t(v.budget.fit.mode)].join(' · ')),
        progress(n,p1.lessons.length),hint(t('count',n,p1.lessons.length)),deadlineWarning(p1)),
        rest.length>0&&card(heading(t('upcoming')),rest.map(x=>div('brief',el('time',{datetime:x.date},date(x.date)),text(x.title)))))));
}
function today(a,v){
  if(!v)return div('stack',waitingResults(a),proposals(a),sessionPanel(a),lifeCard(a),courseCard(a),journalCard(a,3),goalInvite(a));
  if(v.state==='paused')return div('stack',waitingResults(a),heading(t('paused'),1),card(profile(v.program),hint(t('pausedHint')),activate(a,v)),lastLine(v));
  if(v.next)return div('stack',waitingResults(a),proposals(a),nextPanel(a,v));
  // A finished or empty program does not stop studying.
  const done=v.state==='completed';
  return div('stack',waitingResults(a),proposals(a),hero(eyebrow(t(v.state)),text(v.program.goal,'h1','goalHeadline'),p(t(done?'doneHint':'noLessons'),'welcomeText'),
    row(button(t('addSteps'),()=>editActive(a),'accent','list-add'),
      done?button(t('viewResults'),()=>a.go('results'),'ghost','chart'):button(t('viewProgram'),()=>a.go('program'),'ghost','calendar'))),
    done&&[lifeCard(a),courseCard(a)],sessionPanel(a),v.program.goal.length>52&&card(eyebrow(t('yourGoal')),text(v.program.goal,'p')),
    div('grid',lastLine(v)||card(heading(t('together')),hint(t('chatIntro')),chat(a,t('design'))),
      card(heading(t('myMaterials')),library(),done&&button(t('newPlan'),()=>newPlan(a),'secondary'))));
}
function activate(a,v){
  return button(t('resumePlan'),async()=>{
    const note=(a.board.active?t('previousPause')+' ':'')+t('planSharing');
    if(await confirmAction(t('resumePlan'),note,t('resumePlan')))a.command({action:'resume',plan:ref(v),current:a.board.active},'today');
  },'primary','play');
}
function program(a,v){
  const locked=v.state==='paused';
  return div('stack',heading(t('program'),1),card(badge(t(v.state),'positive'),profile(v.program),deadlineWarning(v.program),
    hint([t('version',v.revision),v.from?t('proposedBy',v.from):t('myself'),t('savedAt',fullDate(v.updated))].join(' · ')),
    locked?row(activate(a,v),hint(t('pausedHint'))):row(button(t('edit'),()=>editActive(a),'primary','note'),
      v.next&&button(t('schedule'),()=>openSchedule(a,v),'secondary','calendar'),button(t('newPlan'),()=>newPlan(a),'quiet','list-add'))),
    a.board.versions?.length>0&&card(historyList(a,v)),calendar(v),
    !locked&&card(heading(t('addSaved')),hint(t('addNote')),
      button(t('addSaved'),()=>a.open('editor',()=>editor(a,{edit:true,withMaterial:true})),'secondary','list-add')),
    v.program.lessons.length?card(heading(t('count',v.log.length,v.program.lessons.length)),timeline(v.program,v.log.length,true)):
      card(hint(t('emptyFuture')),!locked&&chatPanel(a,v)),card(heading(t('source')),library()));
}
function history(v,printMode=false){
  return v.log.map((r,i)=>{
    const lesson=v.program.lessons[i];
    const stamp=date(r.at,v.program.zone,true)+' · '+t(lesson.skill);
    const facts=div('chips',[minutes(r.minutes),t(r.effort),t(r.outcome),t(r.mode)].map(s=>badge(s)));
    if(printMode)return el('article',{class:'entry'},eyebrow(stamp),text(lesson.title,'h3'),facts,resultSummary(r));
    return el('details',{class:'event',open:i===v.log.length-1},el('summary',{},
      el('span',{class:'hint'},stamp),' · ',text(lesson.title,'bdi')),facts,resultSummary(r));
  }).reverse();
}
function metrics(v){
  const sum=v.log.reduce((n,r)=>n+r.minutes,0);
  const independent=v.log.filter(r=>r.outcome==='independent').length;
  return div('metrics',[[v.log.length+' / '+v.program.lessons.length,t('alreadyDone')],[minutes(sum),t('timeSpent')],
    [independent,t('self')]].map(([value,title])=>div('metric',el('strong',{dir:typeof value==='string'&&value.includes(' / ')?'ltr':'auto'},value),hint(title))));
}
function skills(v){
  const entries=Core.skills.map(skill=>[skill,v.program.lessons.slice(0,v.log.length).filter(x=>x.skill===skill).length]);
  return card(heading(t('skills')),entries.filter(([,n])=>n).map(([k,n])=>
    div('resultBar',el('span',{},t(k)),progress(n,v.log.length),el('strong',{},n))));
}
function calibration(a,v){
  const scores=v.log.slice(v.calibration_from);
  return card(heading(t('adaptive')),channelSelector(v,axis=>Core.modes.map(mode=>{
    const selected=Core.inChannel(scores,axis);
    const s=Core.calibration(mode,selected,v.program.targets),reason=Core.feedback(mode,selected);
    const change=Core.adjustment(mode,scores,axis);
    const follow=Core.followThrough(mode,scores,axis);
    return div('adjust',div('spread',el('strong',{},t(mode)),badge(el('bdi',{dir:'ltr'},s.delta?s.base+'% → '+s.target+'%':s.target+'%'),'positive')),
      hint(s.samples?t('personalFit',s.samples,s.easy,s.hard):t('defaultFit')),
      change.observations>0&&hint(t('changeFacts',change.observations,change.assisted,change.retry,change.over)),
      changeHint(change.direction),
      follow&&div('note',el('strong',{},t('afterSelection')),
        p(t('afterMinutes',follow.within,follow.count)),
        follow.rated>0&&p(t('afterRating',follow.fit,follow.rated)),
        hint(t('afterContext',follow.adjusted))),
      reason.heldResult>0&&hint(t('heldResult')),reason.outside>0&&hint(t('heldSample')));
  })),hint(t('rule')),v.state!=='paused'&&scores.length>0&&
    button(t('reset'),async()=>{
      if(await confirmAction(t('reset'),t('resetHint'),t('reset')))a.command({action:'reset_adaptation',plan:ref(v)},'results');
    },'quiet','sync'));
}
function results(a,v){
  const last=v.log.at(-1);
  const undo=last&&v.state!=='paused'&&(v.checkpoint?hint(t('undoBlocked')):button(t('undo'),async()=>{
    if(await confirmAction(t('undo'),t('undoHint',t('noChange')),t('undo'),true))
      a.command({action:'undo',plan:ref(v),lesson_id:last.lesson_id},'results');
  },'quiet red'));
  return div('stack',div('intro',heading(t('results'),1),text(v.program.goal,'p')),
    last&&metrics(v),checksCard([...v.log,...(a.board.journal||[])].sort((x,y)=>String(x.at).localeCompare(String(y.at)))),div('dashboard',div('stack',last&&timelineStats(v),last&&patterns(v),reviewPanel(a)),
      div('stack',last&&skills(v),calibration(a,v))),
    (last||!a.board.journal?.length)&&card(div('spread',heading(t('history')),undo),last?history(v):hint(t('noResults'))),journalCard(a));
}
function download(v){
  const data={format:'linguistpro.learning-plan.v1',exported_at:new Date().toISOString(),plan:v};
  const path=URL.createObjectURL(new Blob([JSON.stringify(data,null,2)],{type:'application/json'}));
  const save=el('a',{href:path,download:'LinguistPro-plan-'+v.today+'.json'});
  document.body.append(save);save.click();save.remove();
  setTimeout(()=>URL.revokeObjectURL(path),30000);
}
function print(v){
  const paper=el('article',{class:'printOnly'},heading(t('title'),1),profile(v.program),
    v.program.lessons.length>0&&timeline(v.program,v.log.length,true,true),
    v.checkpoint&&div('note',heading(t('where')),p(t(v.checkpoint.stage)),text(v.checkpoint.resume,'p'),
      material(v.checkpoint.material,v.checkpoint.link)),
    v.log.length>0&&[heading(t('results')),metrics(v),timelineStats(v),patterns(v),history(v,true)]);
  document.body.append(paper);
  window.addEventListener('afterprint',()=>paper.remove(),{once:true});
  window.print();
}
function settings(a,v){
  const list=a.board.items;
  return div('stack',heading(t('settings'),1),card(div('spread',heading(t('planList')),
    button(t('newPlan'),()=>newPlan(a),'primary','list-add')),
    !a.board.active&&p(t('empty')),list.map(item=>div('listRow',div('grow',text(item.goal,'h3'),
      hint([t(item.state),item.total?t('count',item.done,item.total):t('planning')].join(' · '))),
      row(item.id===v?.id?button(t('viewProgram'),()=>a.go('program'),'secondary'):
        button(t('inspect'),()=>a.inspect(item),'secondary'),
        item.state==='paused'?activate(a,item):button(t('pause'),async()=>{
          if(await confirmAction(t('pause'),t('needPause'),t('pause')))a.command({action:'pause',plan:ref(item)},'settings');
        },'quiet','pause'))))),
    draftList(a),div('grid',card(heading(t('who')),a.board.access.length>0?el('ul',{class:'grants'},a.board.access.map(x=>
      el('li',{},text(x.name),hint(x.expires?t('until',fullDate(x.expires)):t('noEnd'))))):p(t('shareOff')),
      hint(t('planSharing')),hint(t('sharingPeriod')),link(t('manage'),'/assistant.html?plan_access=2#mentor','btn secondary','mark-mentor')),
      v&&card(heading(t('controls')),text(v.program.goal,'p'),hint(t('exportHint')),
        row(button(t('export'),()=>a.portable(v,download),'secondary','import'),button(t('print'),()=>a.portable(v,print),'quiet')),
        button(t('remove'),async()=>{
          if(await confirmAction(t('remove'),v.program.goal+' · '+t('removeHint',t('noChange')),t('remove'),true))
            a.command({action:'remove',plan:ref(v),confirm:v.id},'settings');
        },'quiet red'))));
}
function comparePage(a,v,older){
  const candidate=fromVersion(v,older);
  return div('stack',heading(t('version',older.revision),1),hint(fullDate(older.saved)),
    card(candidate?diffPanel(v.program,candidate,v.log.length,'compareVersion'):info(t('restoreLimit')),
      row(candidate&&v.state!=='paused'&&button(t('restoreVersion'),()=>a.open('editor',()=>editor(a,{
        edit:true,restored:{program:candidate,revision:older.revision}})),'primary','sync'),
        button(t('sessionPreserved'),()=>a.go('program'),'secondary'))),
    card(profile(older.program),timeline(older.program,older.completed_count,true)));
}
export function mainPage(a){
  const v=a.board.plan;
  const draft=a.board.draft;
  if(draft)return editor(a,{edit:!!draft.base&&!draft.stale,privateDraft:draft});
  if(a.board.version&&v)return comparePage(a,v,a.board.version);
  if(a.tab==='settings')return settings(a,v);
  if(a.tab==='lessons')return lessonsPage(a);
  if(a.tab==='life')return lifePage(a);
  if(a.tab==='course')return coursePage(a);
  if(a.tab==='today'){
    if(!a.board.drafts?.length)return today(a,v);
    const work=draftList(a);
    if(!v)return div('stack',work,today(a,v));
    return div('stack',fold(t('myDrafts')+' · '+a.board.drafts.length,work),today(a,v));
  }
  if(!v)return a.tab==='results'&&a.board.journal?.length?div('stack',heading(t('results'),1),checksCard([...a.board.journal].reverse()),journalCard(a)):
    div('stack',heading(t(a.tab),1),info(t('empty')),welcome(a));
  return a.tab==='program'?program(a,v):results(a,v);
}
