import {Core,lang,dictionary,t,el,div,p,hint,heading,row,card,badge,button,daysField,weekday,minutes,date,text,progress,fold,info,confirmAction} from './ui.js?v=1125';
import {timeline} from './editor.js?v=1125';

dictionary({
  course:'Вся грамматика|All grammar|כל הדקדוק',
  courseAbout:'Готовая программа от первых тем до уровня бет. Каждое занятие — правило с заданиями или готовый урок, каждые несколько занятий — проверка. Состав тем сверен с пособием Лерера.|A ready program from the first topics to level Bet. Each session is a rule with exercises or a ready lesson, with a check every few sessions. The topics were checked against Lerer’s textbook.|תוכנית מוכנה מהנושאים הראשונים ועד רמה ב׳. בכל מפגש כלל עם תרגילים או שיעור מוכן, ובכל כמה מפגשים בדיקה. הנושאים נבדקו מול ספרו של לרר.',
  courseGoes:'Пройденное берём из подтверждённых итогов, повторно оно в план не попадёт.|What you have completed comes from your confirmed results and is not planned again.|מה שכבר למדתם נלקח מהסיכומים שאישרתם ולא ייכנס שוב לתוכנית.',
  courseSoon:'Этих тем в программе пока нет: чтение и огласовки, ударение, наречия, дроби, союзы, корень слова, сокращения.|Not in the program yet: reading and vowel marks, stress, adverbs, fractions, conjunctions, word roots, abbreviations.|הנושאים האלה עדיין לא בתוכנית: קריאה וניקוד, הטעמה, תארי פועל, שברים, מילות חיבור, שורש המילה, קיצורים.',
  courseStage:'С какого этапа начать|Where to start|מאיזה שלב להתחיל',
  courseMinutes:'Время одного занятия|Time per session|משך כל מפגש',
  courseTotal:'Пройдено {0} из {1}|{0} of {1} completed|הושלמו {0} מתוך {1}',
  courseSessions:'Занятий · {0}|Sessions · {0}|מפגשים · {0}',
  coursePassed:'Этап пройден|Stage completed|השלב הושלם',
  courseEnd:'Последнее занятие — {0}|Last session: {0}|המפגש האחרון: {0}',
  courseLeft:'В один план помещается до 90 занятий. Ещё {0} добавите следующим планом.|One plan holds up to 90 sessions. Add the other {0} in the next plan.|בתוכנית אחת עד 90 מפגשים. את {0} הנותרים תוסיפו בתוכנית הבאה.',
  courseStart:'Начать этап «{0}»|Start stage “{0}”|להתחיל את השלב ״{0}״',
  courseList:'Все занятия этапа|All sessions of this stage|כל המפגשים בשלב',
  courseRunning:'Эта программа уже идёт. Новый план заменит её, итоги сохранятся.|This program is already running. A new plan will replace it, and your results are kept.|התוכנית הזאת כבר פעילה. תוכנית חדשה תחליף אותה והתוצאות יישמרו.',
  courseReplace:'Заменить активный план?|Replace the active plan?|להחליף את התוכנית הפעילה?',
  courseOpen:'Выбрать этап и дни|Choose a stage and days|בחירת שלב וימים',
  courseFailed:'Не удалось загрузить программу. Проверьте подключение и повторите.|Could not load the program. Check your connection and retry.|טעינת התוכנית נכשלה. בדקו את החיבור ונסו שוב.',
  courseDays:'Выберите хотя бы один день недели.|Choose at least one day of the week.|בחרו לפחות יום אחד בשבוע.'
});
// An invitation on the first page of a learner without a program.
export const courseCard=a=>card(heading(t('course')),p(t('courseAbout')),row(button(t('courseOpen'),()=>a.go('course'),'primary','calendar')));

export function coursePage(a){
  const root=div('stack course'),stages=div('lessonGrid'),result=div('stack');
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Jerusalem';
  const set={stage:null,minutes:30},days=daysField([0,1,2,3,4]);
  const times=div('timeChoices',[15,30,45,60].map(n=>button(minutes(n),()=>{set.minutes=n;load();},'timeChoice',null,{'data-minutes':n})));
  result.setAttribute('role','status');
  let turn=0;
  const chosen=()=>[...days.querySelectorAll('input:checked')].map(x=>Number(x.value));
  async function load(){
    const mine=++turn,weekdays=chosen();
    root.setAttribute('aria-busy','true');
    let data;
    try{
      const ask=stage=>a.request('/course?'+new URLSearchParams({minutes:set.minutes,...(stage?{stage,weekdays:weekdays.join(),zone,locale:lang}:{})}));
      if(!weekdays.length)data=await ask();
      else{
        if(!set.stage){
          // The learner's own level comes first, then the first stage that is not finished.
          const all=await ask(),level=a.board.plan?.program.level;
          set.stage=all.stages.find(s=>s.id===(level==='bet_plus'?'bet':level)&&s.sessions)?.id||all.next;
          data=set.stage?null:all;
        }
        data=data||await ask(set.stage);
      }
    }catch(e){
      if(mine!==turn||!root.isConnected)return;
      root.setAttribute('aria-busy','false');
      if(e.code==='SESSION')return a.fail(e);
      return result.replaceChildren(card(p(t('courseFailed')),row(button(t('retry'),load,'secondary'))));
    }
    if(mine!==turn||!root.isConnected)return;
    root.setAttribute('aria-busy','false');
    draw(data,weekdays);
  }
  function draw(data,weekdays){
    for(const b of times.children)b.setAttribute('aria-pressed',String(Number(b.dataset.minutes)===set.minutes));
    const held=document.activeElement?.dataset?.stage;
    stages.replaceChildren(...data.stages.map(s=>{
      const open=s.sessions>0;
      return el('button',{type:'button',class:'panel lessonCard stageChoice','data-stage':s.id,'aria-pressed':String(s.id===set.stage),disabled:!open,onclick:()=>{set.stage=s.id;load();}},
        div('spread',el('strong',{},t(s.id)),open?hint(t('courseSessions',s.sessions)):badge(t('coursePassed'),'positive')),progress(s.done,s.total),hint(t('courseTotal',s.done,s.total)));
    }));
    if(held)stages.querySelector('[data-stage="'+held+'"]')?.focus();
    if(!weekdays.length)return result.replaceChildren(info(t('courseDays')));
    const x=data.program;
    if(!x)return result.replaceChildren(info(t('coursePassed')));
    result.replaceChildren(card(heading(t('courseSessions',x.lessons.length)),
      p([minutes(x.minutes),weekdays.map(weekday).join(', '),t('courseEnd',date(x.lessons.at(-1).date,null,true))].join(' · ')),
      data.left>0&&hint(t('courseLeft',data.left)),data.running&&info(t('courseRunning')),
      row(button(t('courseStart',t(set.stage)),()=>approve(x),'primary','play')),
      fold(t('courseList'),timeline(x))));
  }
  async function approve(x){
    if(a.board.active&&!await confirmAction(t('courseReplace'),t('previousPause'),t('courseStart',t(set.stage))))return;
    a.command({action:'create',current:a.board.active,program:{...x,lessons:x.lessons.map(({id,date:_date,...lesson})=>lesson)}},'today');
  }
  days.addEventListener('change',load);
  root.append(div('intro',heading(t('course'),1),p(t('courseAbout')),hint(t('courseGoes')),hint(t('courseSoon'))),
    div('stack',heading(t('courseStage')),stages),card(heading(t('courseMinutes')),times,days),result);
  queueMicrotask(load);
  return root;
}
