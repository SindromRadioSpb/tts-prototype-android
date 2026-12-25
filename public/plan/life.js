import {Core,lang,dictionary,t,el,div,area,input,p,hint,heading,eyebrow,row,card,badge,button,link,select,field,daysField,weekday,minutes,date,text,progress,fold,info,confirmAction} from './ui.js?v=1135';
import {timeline} from './editor.js?v=1135';
import {exercise,hebrew,ru,sound,finish,topicHref,openPractice} from './today.js?v=1135';
import {PROBES} from './journal.js?v=1135';
import {clipCard} from './excerpt.js?v=1135';

// «Иврит для жизни и учёбы»: the choice of days and time, one day of a theme, and the points of the checks.
dictionary({
  life:'Жизнь и учёба|Life and study|חיים ולימודים',
  lifeTitle:'Иврит для жизни и учёбы|Hebrew for life and study|עברית לחיים וללימודים',
  lifeAbout:'Двенадцать ситуаций по шесть занятий: слух и разговор с первого дня, правило из ситуации, чтение и письмо. Быт и учёба поровну.|Twelve situations, six sessions each: listening and speaking from day one, a rule from the situation, reading and writing. Everyday life and studies in equal parts.|שנים־עשר מצבים, שישה מפגשים בכל אחד: האזנה ודיבור מהיום הראשון, כלל מתוך המצב, קריאה וכתיבה. חיי יום־יום ולימודים במידה שווה.',
  lifeChecks:'Начинается с проверки на 20 минут. Она повторяется после 2, 4, 8 и 12-й темы, и вы сравниваете себя с собой.|It starts with a 20-minute check. The check returns after themes 2, 4, 8 and 12, so you compare yourself with yourself.|מתחילים בבדיקה של 20 דקות. היא חוזרת אחרי נושאים 2, 4, 8 ו־12, ואתם משווים את עצמכם לעצמכם.',
  lifeOpen:'Выбрать дни и время|Choose days and time|בחירת ימים וזמן',
  lifeShort:'Время в обычный день|Time on a usual day|זמן ביום רגיל',
  lifeLong:'Дни, когда времени больше|Days with more time|ימים שבהם יש יותר זמן',
  lifeLongTime:'Время в такие дни|Time on those days|זמן בימים האלה',
  lifeLongHint:'В эти дни к занятию добавляются второй отрывок, готовый урок или работа со своим учебным текстом.|On these days the session also has a second excerpt, a ready lesson or work with your own study text.|בימים האלה נוספים למפגש קטע שני, שיעור מוכן או עבודה עם טקסט מהלימודים שלכם.',
  lifeLevel:'Уровень отрывков видео|Level of video excerpts|רמת קטעי הווידאו',
  lifeYael:'Готовлюсь к YAEL: добавить тренажёр с пятой темы|Preparing for YAEL: add the trainer from theme five|מתכוננים ליע״ל: להוסיף את המתרגל מהנושא החמישי',
  lifeStart:'Начать программу|Start the program|להתחיל את התוכנית',
  lifeAll:'Все занятия по датам|All sessions by date|כל המפגשים לפי תאריך',
  lifeThemes:'Темы программы|Themes|נושאי התוכנית',
  lifeRunning:'Эта программа уже идёт. Новый план заменит её, пройденные занятия останутся пройденными.|This program is already running. A new plan replaces it, and completed sessions stay completed.|התוכנית הזאת כבר פעילה. תוכנית חדשה תחליף אותה, ומפגשים שהושלמו יישארו מסומנים.',
  lifePassed:'Программа пройдена целиком|You have completed the program|השלמתם את התוכנית',
  dayOf:'Тема {0} · занятие {1} из {2}|Theme {0} · session {1} of {2}|נושא {0} · מפגש {1} מתוך {2}',
  otherDays:'Все занятия темы|All sessions of this theme|כל המפגשים בנושא',
  ifTime:'Если есть ещё время · {0}|If you have more time · {0}|אם יש עוד זמן · {0}',
  yaelPart:'5–10 минут YAEL|5–10 minutes of YAEL|5–10 דקות יע״ל',
  yaelOpen:'Открыть тренажёр|Open the trainer|פתיחת המתרגל',
  forHer:'После косой черты — форма для женщины.|The form after the slash is for a woman.|אחרי הלוכסן הצורה לנקבה.',
  readLines:'Показать текст диалога|Show the dialogue|הצגת הדיאלוג',
  lineNo:'Реплика {0}|Line {0}|משפט {0}',
  openRule:'Открыть правило|Open the rule|פתיחת הכלל',
  openLesson:'Открыть урок|Open the lesson|פתיחת השיעור',
  myText:'Ваш текст|Your text|הטקסט שלכם',
  dayDone:'«{0}», занятие «{1}».|“{0}”, session “{1}”.|״{0}״, מפגש ״{1}״.',
  checkDone:'{0}.|{0}.|{0}.',
  yesterday:'Вчера была первая попытка. Что сегодня получилось легче?|Yesterday was your first attempt. What is easier today?|אתמול היה הניסיון הראשון. מה קל יותר היום?',
  tellEasier:'По последней проверке слух отстаёт, поэтому отрывки уровнем ниже.|Your last check shows listening is behind, so excerpts are one level easier.|לפי הבדיקה האחרונה ההאזנה מפגרת, ולכן הקטעים קלים ברמה אחת.',
  tellHarder:'По последней проверке слух опережает, поэтому отрывки уровнем выше.|Your last check shows listening is ahead, so excerpts are one level harder.|לפי הבדיקה האחרונה ההאזנה מקדימה, ולכן הקטעים קשים ברמה אחת.',
  tellFewer:'По последней проверке фразы держатся слабо. Возьмите сегодня половину новых, зато повторите вчерашние.|Your last check shows phrases fade quickly. Take half of the new ones today and review yesterday’s.|לפי הבדיקה האחרונה הביטויים נשכחים. קחו היום מחצית מהחדשים וחזרו על של אתמול.',
  tellScene:'Две проверки подряд сильные. Попробуйте провести разговор без опоры на реплики.|Two strong checks in a row. Try the conversation without the lines.|שתי בדיקות חזקות ברצף. נסו לנהל את השיחה בלי המשפטים.',
  sampleHis:'Примеры написаны от лица мужчины. Верных ответов много.|The samples are in a man’s voice. Many answers are right.|הדוגמאות בלשון זכר. יש הרבה תשובות נכונות.',
  probesTitle:'Проверки|Checks|בדיקות',
  probesHint:'Сравнивайте столбец сам с собой. Это не уровень языка.|Compare each column with itself. This is not a language level.|השוו כל עמודה לעצמה. זו לא רמת שפה.',
  probeWhen:'Когда|When|מתי',
  watched:'Отрывок посмотрен один раз без субтитров|I watched the excerpt once without subtitles|צפיתי בקטע פעם אחת בלי כתוביות',
  heardWho:'Понятно, кто говорит|I understood who is speaking|הבנתי מי מדבר',
  heardWhat:'Понятно, о чём речь|I understood the topic|הבנתי על מה מדובר',
  heardEnd:'Понятно, чем закончилось|I understood how it ended|הבנתי איך זה נגמר',
  aloud:'Разговор был вслух|I spoke aloud|דיברתי בקול',
  saidGoal:'Цель понятна|My goal was clear|המטרה הייתה ברורה',
  saidQuestion:'Задан вопрос|I asked a question|שאלתי שאלה',
  saidAnswer:'Есть ответ по делу|I answered to the point|עניתי לעניין',
  saidOther:'Предложен другой вариант|I offered another option|הצעתי אפשרות אחרת',
  saidEnd:'Итог подтверждён|I confirmed the result|אישרתי את הסיכום',
  selfScore:'Отметьте, что получилось|Tick what worked|סמנו מה הצליח',
  selfFirst:'Без первой отметки эта часть в итог не войдёт.|Without the first tick this part is left out of the result.|בלי הסימון הראשון החלק הזה לא ייכנס לסיכום.'
});
const TELL={easier:'tellEasier',harder:'tellHarder',fewer:'tellFewer'};
const MINE={listening:['watched','heardWho','heardWhat','heardEnd'],speaking:['aloud','saidGoal','saidQuestion','saidAnswer','saidOther','saidEnd']};
const named=x=>lang==='he'&&x.title_he||x.title;

export const lifeCard=a=>card(heading(t('lifeTitle')),p(t('lifeAbout')),hint(t('lifeChecks')),row(button(t('lifeOpen'),()=>a.go('life'),'primary','calendar')));
export function lifePage(a){
  const root=div('stack course'),result=div('stack'),plan=a.board.plan?.program,mine=plan?.goal&&plan.long_days;
  const zone=Intl.DateTimeFormat().resolvedOptions().timeZone||'Asia/Jerusalem';
  const set={minutes:mine&&[20,25,30].includes(plan.minutes)?plan.minutes:25,long:mine?plan.long_minutes:50};
  const days=daysField(plan?.weekdays||[0,1,2,3,4,5,6]),longDays=daysField(mine?plan.long_days:[5,6],'long_days',t('lifeLong'));
  const times=(key,list)=>div('timeChoices',list.map(n=>button(minutes(n),()=>{set[key]=n;load();},'timeChoice',null,{'data-minutes':n})));
  const short=times('minutes',[20,25,30]),extra=times('long',[45,50,60]);
  const level=select('lifeLevel',['alef','alef_plus','bet','bet_plus','gimel'].includes(plan?.level)?plan.level:'alef_plus',['alef','alef_plus','bet','bet_plus','gimel'],t,()=>load());
  const yael=input('yael','yes',{type:'checkbox',checked:plan?.topics?.includes('YAEL')});
  result.setAttribute('role','status');
  let turn=0;
  const chosen=box=>[...box.querySelectorAll('input:checked')].map(x=>Number(x.value));
  async function load(){
    const n=++turn,weekdays=chosen(days),long=chosen(longDays);
    for(const [box,key] of [[short,'minutes'],[extra,'long']])for(const b of box.children)b.setAttribute('aria-pressed',String(Number(b.dataset.minutes)===set[key]));
    extra.hidden=!long.length;
    root.setAttribute('aria-busy','true');
    let data;
    try{data=await a.request('/life?'+new URLSearchParams({minutes:set.minutes,level:level.value,weekdays:weekdays.join(),long_days:long.join(),long_minutes:set.long,zone,locale:lang,...(yael.checked?{yael:'1'}:{})}));}
    catch(e){
      if(n!==turn||!root.isConnected)return;
      root.setAttribute('aria-busy','false');
      if(e.code==='SESSION')return a.fail(e);
      return result.replaceChildren(card(p(t('courseFailed')),row(button(t('retry'),load,'secondary'))));
    }
    if(n!==turn||!root.isConnected)return;
    root.setAttribute('aria-busy','false');
    const x=data.program,list=fold(t('lifeThemes'),el('ol',{class:'themes'},data.outline.filter(o=>o.number).map(o=>el('li',{},text(named(o)),o.passed&&badge(t('passed'),'positive'),text(o.goal,'p','hint')))));
    if(!weekdays.length)return result.replaceChildren(info(t('courseDays')),card(list));
    if(!x)return result.replaceChildren(info(t('lifePassed')),card(list));
    result.replaceChildren(card(heading(t('courseSessions',x.lessons.length)),
      p([weekdays.map(weekday).join(', '),t('courseEnd',date(x.lessons.at(-1).date,null,true))].join(' · ')),
      data.done>0&&[progress(data.done,data.total),hint(t('courseTotal',data.done,data.total))],data.running&&info(t('lifeRunning')),
      row(button(t('lifeStart'),()=>approve(x),'primary','play')),list,fold(t('lifeAll'),timeline(x))));
  }
  async function approve(x){
    if(a.board.active&&!await confirmAction(t('courseReplace'),t('previousPause'),t('lifeStart')))return;
    a.command({action:'create',current:a.board.active,program:{...x,lessons:x.lessons.map(({id,date:_date,...lesson})=>lesson)}},'today');
  }
  for(const box of [days,longDays,yael])box.addEventListener('change',load);
  root.append(div('intro',heading(t('lifeTitle'),1),p(t('lifeAbout')),hint(t('lifeChecks')),lang!=='ru'&&info(t('russianContent'))),
    card(heading(t('lifeShort')),short,days,longDays,heading(t('lifeLongTime'),3),extra,hint(t('lifeLongHint')),field(t('lifeLevel'),level),
      el('label',{class:'consent'},yael,el('span',{},t('lifeYael')))),result);
  queueMicrotask(load);
  return root;
}
// Points the learner gives after listening or speaking. The first box says that the part was really done.
function selfScore(a,kind,scores){
  const boxes=MINE[kind].map(k=>input(k,'yes',{type:'checkbox'}));
  const count=()=>{a.mark();if(boxes[0].checked)scores[kind]=boxes.slice(1).filter(b=>b.checked).length;else delete scores[kind];};
  const root=el('fieldset',{class:'priorities'},el('legend',{},t('selfScore')),boxes.map((b,i)=>el('label',{},b,el('span',{},t(MINE[kind][i])))),el('p',{class:'hint wideLine'},t('selfFirst')));
  root.addEventListener('change',count);
  return root;
}
// One day of a theme, or a check, on one page. It ends with the same summary as any session.
export function dayPage(a,{lesson:x,adjust={},hears},day,started){
  const at=Math.min(Math.max(1,Math.trunc(+day)||1),x.stages.length),s=x.stages[at-1],check=x.kind==='check';
  const marks=new Map(),scores={},plan=a.board.plan,topics=plan?.program.topics||[];
  const long=(plan?.budget?.minutes||0)>=40,extras=s.parts.filter(k=>k.extra);
  const own=e=>{
    const l=e.learner,c=e.coach_only,sum=l.items?.length||l.questions?.length;
    const one=(q,spec)=>{
      const k=c.answers[q.id];
      return exercise(a,{...spec,answers:k.accept||k.accept_ru,spelled:k.plain,hints:k.hints},m=>{
        marks.set(e.id+':'+q.id,m);
        if(!e.probe)return;
        const mine=[...marks].filter(([id])=>id.startsWith(e.id+':')).map(r=>r[1]);
        // A part counts only when every question of it was answered.
        if(mine.length===sum)scores[e.probe]=mine.filter(r=>r.ok).length;
      });
    };
    return [ru(l.task),
      l.video&&clipCard({minutes:l.video.minutes,level:hears,situation:l.video.query,first:e.extra?1:0}),
      l.phrases&&div('stack',l.phrases.some(h=>h.f)&&hint(t('forHer')),l.phrases.map(h=>div('sentence',div('sounds',h.audio.map((url,i)=>sound(url,i?h.f:h.he))),
        div('pair',hebrew(h.f?h.he+' / '+h.f:h.he),text(h.translit,'p','hint'),text(h.ru,'p'))))),
      l.listen&&(l.listen.every(h=>h.audio)?[div('actions',l.listen.map((h,i)=>div('line',sound(h.audio,t('lineNo',i+1)),el('span',{'aria-hidden':'true'},String(i+1))))),
        fold(t('readLines'),l.listen.map(h=>hebrew(h.he)))]:div('reading',l.listen.map(h=>hebrew(h.he)))),
      l.text&&div('reading',l.text.map(line=>hebrew(line))),
      c.opening&&div('stack',info(t('talkHint')),eyebrow(t('tutorSays')),div('sentence',div('sounds',c.audio.map((url,i)=>sound(url,i?c.opening_f:c.opening))),div('pair',hebrew(c.opening_f?c.opening+' / '+c.opening_f:c.opening),text(c.opening_ru,'p','hint'))),
        fold(t('nextLines'),c.follow_up.map(q=>div('pair',hebrew(q.m===q.f?q.m:q.m+' / '+q.f),text(q.ru,'p','hint')))),
        e.id==='talk'&&hint(t('yesterday')),
        fold(t('sampleAnswer'),hint(t('sampleHis')),c.sample.map(line=>hebrew(line)),c.success&&ru(c.success,'p','hint'))),
      l.questions?.map(q=>one(q,q.he?{he:q.he}:{ask:q.ru})),
      l.items?.map(q=>one(q,{ask:q.ask})),
      c.translation&&fold(t('translation'),c.translation.map(line=>text(line,'p'))),
      l.write&&div('stack',area('mine','',600,3,{'aria-label':t('myText'),placeholder:t('myText'),lang:'he',oninput:()=>a.mark()}),c.sample&&fold(t('sampleAnswer'),c.sample.map(line=>hebrew(line)))),
      l.topic&&row(link(t('openRule'),topicHref(l.topic.id,l.topic.part),'btn secondary','note',true)),
      l.lesson&&row(link(t('openLesson'),'/plan/?ready='+l.lesson,'btn secondary','play',true)),
      MINE[e.probe]&&selfScore(a,e.probe,scores)].flat().filter(Boolean);
  };
  const part=e=>card(div('spread',text(e.title,'h2'),hint(minutes(e.minutes))),own(e));
  // The second excerpt loads only when the learner wants it.
  const later=e=>{
    const box=fold(t('ifTime',e.title+', '+minutes(e.minutes)));
    const fill=()=>{if(box.open&&box.childElementCount===1)box.append(...own(e));};
    box.addEventListener('toggle',fill);
    if(long){box.open=true;fill();}
    return card(box);
  };
  const save=()=>{
    const drill=[...marks].filter(([id])=>id.startsWith('drill:')).map(r=>r[1]),bad=drill.find(m=>!m.ok),g=x.grammar[0];
    finish(a,{summary:check?t('checkDone',named(x)):t('dayDone',named(x),s.title),next_step:bad?t('repeatTopic',g.title):'',
      topics:drill.length?[{id:g.id,title:g.title,status:bad?'again':'ok',...(bad?{mistake:bad.ask.slice(0,160)}:{})}]:[],
      ready_lesson:{id:x.id,stage:at,of:x.stages.length,title:x.title},...(Object.keys(scores).length?{probes:{...scores}}:{})},started);
  };
  // Advice from the last check belongs to the days it changes.
  const has=key=>s.parts.some(e=>e.learner[key]||e.coach_only[key]);
  const tell=[has('video')&&TELL[adjust.listening],has('phrases')&&TELL[adjust.phrases],has('opening')&&adjust.speaking&&'tellScene'].filter(Boolean);
  return div('stack',div('intro',row(button(t('back'),()=>a.go('today'),'quiet')),eyebrow((check?t('probesTitle'):t('dayOf',x.number,at,x.stages.length))+' · '+minutes(s.minutes)),
      heading(named(x),1),text(check?s.task:s.title,'p'),lang!=='ru'&&info(t('russianContent')),!check&&tell.length>0&&info(tell.map(k=>p(t(k))))),
    s.parts.filter(e=>!e.extra).map(part),extras.map(later),
    !check&&x.number>=5&&at===5&&topics.includes('YAEL')&&card(heading(t('yaelPart')),row(link(t('yaelOpen'),'/yael','btn secondary','play',true))),
    !check&&card(fold(t('otherDays'),x.stages.map((d,i)=>row(button((i+1)+'. '+d.title,()=>openPractice(a,{lesson:x.id,from:i+1}),i+1===at?'secondary':'quiet',null,{'aria-current':i+1===at?'page':null}))))),
    div('formActions',row(button(t('finishSession'),save,'primary','success'))));
}
export function checksCard(list){
  const rows=list.filter(r=>r.probes);
  if(!rows.length)return null;
  const keys=Object.keys(PROBES);
  return card(heading(t('probesTitle')),hint(t('probesHint')),div('scroll',el('table',{class:'forms probes'},
    el('thead',{},el('tr',{},el('th',{scope:'col'},t('probeWhen')),keys.map(k=>el('th',{scope:'col'},t('probe_'+k)+' / '+PROBES[k])))),
    el('tbody',{},rows.map(r=>el('tr',{},el('th',{scope:'row'},date(r.at,undefined,true)),keys.map(k=>el('td',{},r.probes[k]??'—'))))))));
}
