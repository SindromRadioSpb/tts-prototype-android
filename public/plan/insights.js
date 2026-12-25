import {Core,dictionary,t,el,div,p,hint,heading,eyebrow,row,card,button,link,ref,date,fullDate,minutes,text,
  fold,badge,progress,input,info} from './ui.js?v=1125';

dictionary({
  weekly:'Занятия по неделям|Sessions by week|מפגשים לפי שבוע',
  weeklyHint:'Недели с занятиями, по датам подтверждения. Время указано вами.|Weeks with confirmed sessions, by confirmation date. Time is self-reported.|שבועות עם מפגשים שאושרו, לפי תאריך האישור. הזמן לפי הדיווח שלכם.',
  weekOf:'С {0}|From {0}|מתאריך {0}',
  sessionCount:'Занятий · {0}|Sessions · {0}|מפגשים · {0}',
  pattern:'Повторяющиеся трудности|Recurring difficulties|קשיים חוזרים',
  openWords:'Весь словарь|Full dictionary|מילון מלא',
  activity:'Ваш словарь и повторения|Your vocabulary and reviews|אוצר המילים והחזרות שלכם',
  profileScope:'Сводка по всей учётной записи. Здесь видны синхронизированные отметки. Просмотр ничего не меняет и не отправляет в чат.|A summary of synced marks across your account. Viewing does not change anything or send data to chat.|סיכום סימונים מסונכרנים בכל החשבון. הצפייה אינה משנה דבר או שולחת מידע לשיחה.',
  showVocabulary:'Показать слова|Show words|הצגת מילים',
  refreshVocabulary:'Обновить сводку|Refresh summary|רענון הסיכום',
  reviewing:'Повторение|Review queue|תור החזרות',
  reviewingNow:'Открыть повторение|Open review|פתיחת החזרות',
  knownLabel:'Отметили «Знаю»|Marked known|סומנו כידועות',
  newLabel:'Отметили новыми|Marked new|סומנו כחדשות',
  profileStages:'Изучение и самостоятельные ответы|Study and independent recall|למידה ושליפה עצמאית',
  profileFacts:'В расписании могут быть и уже знакомые слова. «Только в очереди» показывает слова без ручной отметки.|Scheduled words can also be marked known. Scheduled only counts words with no manual mark.|בתור החזרות עשויות להיות גם מילים מוכרות. רק בתור לחזרה פירושו שאין למילה סימון ידני.',
  delayedLabel:'Самостоятельно после перерыва от суток|Independent recall after at least a day|שליפה עצמאית לאחר יום לפחות',
  assistedLabel:'С опорой на подсказку или контекст|With hints or context|בעזרת רמז או הקשר',
  recognitionLabel:'Узнавание в задании|Recognition in a task|זיהוי במשימה',
  dueLabel:'Пора повторить|Due for review|הגיע הזמן לחזרה',
  difficultLabel:'Повторные трудности за 7 дней|Recurring difficulties in 7 days|קשיים חוזרים בשבעת הימים האחרונים',
  struggledHint:'Примеры слов с двумя или более низкими оценками в повторении. Отменённые попытки не учитываются.|Examples with two or more low review ratings. Undone attempts are excluded.|דוגמאות עם שני דירוגים נמוכים ומעלה בחזרה. ניסיונות שבוטלו אינם נספרים.',
  profileError:'Сводка временно недоступна. Попробуйте ещё раз.|The summary is temporarily unavailable. Try again.|הסיכום אינו זמין כרגע. נסו שוב.',
  takeaway:'Из подтверждённых итогов|From confirmed results|מהתוצאות שאושרו',
  repeatCount:'Встречалось в занятиях · {0}|Sessions mentioning this · {0}|מספר המפגשים שבהם הוזכר · {0}',
  separate:'В этой сводке отдельно учитываются ваши оценки и результаты упражнений в пособиях.|Your own ratings and verified guide records are shown separately.|הדירוג שלכם ותוצאות התרגילים במדריכים מוצגים בנפרד.',
  exerciseVerified:'Результат упражнения в пособии|Study guide exercise result|תוצאת תרגיל במדריך',
  exerciseSolved:'Есть верное решение|A correct solution is on record|נרשם פתרון נכון',
  exerciseOpen:'Верного решения пока нет|No correct solution yet|טרם נרשם פתרון נכון',
  exerciseRead:'Проверить упражнение в пособии|Check exercise record|בדיקת התרגיל במדריך',
  exerciseNone:'К этой версии задания пока нет сохранённого результата. Можно закончить занятие и без него.|No result is recorded for this exercise version. You can still finish the session.|אין תוצאה שמורה לגרסה זו. אפשר לסיים גם בלעדיה.',
  exerciseOld:'Эта попытка уже учтена в плане.|This record is already attached to the plan.|הניסיון כבר צורף לתוכנית.',
  exerciseAttach:'Приложить к итогу статус упражнения и дату. Их увидят помощники с доступом к плану. Сами ответы останутся в пособии.|Attach the status and date to your result. Assistants with plan access can see these. Answers stay in the guide.|צירוף המצב והתאריך לסיכום. עוזרים מורשים יראו אותם. התשובות יישארו במדריך.',
  exerciseChanged:'Результат упражнения изменился или уже использован. Проверьте его заново или снимите флажок.|The exercise result changed or was already used. Check again or clear the checkbox.|התוצאה השתנתה או כבר צורפה. בדקו שוב או בטלו את הסימון.',
  exerciseHint:'Это статус текущей версии упражнения на указанную дату, без сведений о количестве попыток.|Status of this exercise version on the given date. The number of attempts is unknown.|מצב הגרסה הנוכחית בתאריך המצוין. מספר הניסיונות אינו ידוע.',
  recordedExercises:'Подтверждённые упражнения|Verified exercises|תרגילים מאומתים',
  exercisesByGuide:'Прикреплено результатов · {0}. С верным решением · {1}.|Records attached · {0}. With a correct solution · {1}.|תוצאות מצורפות · {0}. עם פתרון נכון · {1}.'
});
function examples(words){
  return div('chips',words.map(w=>el('bdi',{class:'badge positive',lang:'he',dir:'rtl'},w)));
}
export function reviewLink(){
  return link(t('reviewingNow'),'/library.html#review','quiet','train',true);
}
export function reviewPanel(a){
  const notes=div('stack');
  const status=el('span',{role:'status',class:'hint'});
  const show=button(t('showVocabulary'),load,'secondary','dictionary');
  const root=card(heading(t('activity')),hint(t('profileScope')),row(show,reviewLink(),link(t('openWords'),'/dictionary.html','quiet','dictionary',true)),status,notes);
  async function load(){
    show.disabled=true;status.textContent=t('loading');notes.replaceChildren();
    try{
      const facts=await a.request('/review');
      if(!root.isConnected)return;
      const x=facts.profile;
      const group=(title,r)=>div('note',div('spread',el('strong',{},t(title)),badge(String(r.count))),
        r.examples.length>0&&examples(r.examples));
      if(x)notes.append(group('knownLabel',x.known),group('newLabel',x.marked_new),group('dueLabel',x.due));
      else notes.append(hint(t('profileError')));
      if(x?.activity){
        const {distinct:d,practice:r,partial}=x.activity;
        const fact=(key,n)=>div('spread',p(t(key)),badge(String(n)));
        notes.append(fold(t('profileStages'),div('stack',
          fact('wordPractice',d.learning),fact('wordDue',d.needsReview),fact('wordSchedule',d.scheduleOnly),
          hint(t('profileFacts')),r?div('note',el('strong',{},t('wordReviewTitle')),
            fact('delayedLabel',r.delayed),fact('assistedLabel',r.assisted),fact('recognitionLabel',r.recognition),
            hint(t('wordPracticeLimit')),partial&&hint(t('partial_history'))):hint(t('review_unavailable')))));
      }
      if(facts.struggles?.length)notes.append(div('note',el('strong',{},t('difficultLabel')),examples(facts.struggles),hint(t('struggledHint'))));
      if(!facts.struggles)notes.append(hint(t('review_unavailable')));
      status.textContent=fullDate(facts.as_of);
      show.replaceChildren(t('refreshVocabulary'));
    }catch(e){
      if(e.code==='SESSION')a.fail(e);
      else status.textContent=t('profileError');
    }finally{show.disabled=false;}
  }
  return root;
}
export function patterns(v){
  const difficult=Core.repeated(v.log,'difficulties').filter(x=>x.count>1);
  const words=Core.repeated(v.log,'revisit');
  const rows=items=>el('ul',{class:'patterns'},items.map(x=>el('li',{},text(x.term),hint(t('repeatCount',x.count)))));
  const attempts=v.log.filter(x=>x.exercise);
  const solved=attempts.filter(x=>x.exercise.solved);
  return div('stack',difficult.length>0&&card(heading(t('pattern')),hint(t('takeaway')),rows(difficult.slice(0,12))),
    words.length>0&&card(heading(t('revisit')),hint(t('takeaway')),rows(words.slice(0,12)),
      words.length>12&&fold(t('other'),rows(words.slice(12))),reviewLink()),
    attempts.length>0&&card(heading(t('recordedExercises')),p(t('exercisesByGuide',attempts.length,solved.length)),hint(t('separate'))));
}
export function timelineStats(v){
  const weeks=Core.trends(v.log,v.program.zone).reverse();
  if(!weeks.length)return null;
  const max=Math.max(...weeks.map(w=>w.minutes));
  const draw=week=>{
    const bar=progress(week.minutes,max);
    bar.setAttribute('aria-label',minutes(week.minutes));
    return div('weekly',div('spread',el('strong',{},t('weekOf',date(week.start,null,true))),el('span',{},minutes(week.minutes))),
      bar,hint([t('sessionCount',week.count),week.hard&&t('hard')+' · '+week.hard].filter(Boolean).join(' · ')));
  };
  return card(heading(t('weekly')),hint(t('weeklyHint')),weeks.slice(0,6).map(draw),
    weeks.length>6&&fold(t('history'),weeks.slice(6).map(draw)));
}
export function exerciseFact(x){
  return x?div('note',eyebrow(t('exerciseVerified')),p(t(x.solved?'exerciseSolved':'exerciseOpen')),
    hint(fullDate(x.recorded_at)),hint(t('exerciseHint'))):null;
}
export function attemptChooser(a,v,address){
  const root=div('stack'),result=div('stack');
  const read=button(t('exerciseRead'),probe,'secondary','success');
  const check=input('attachVerified','yes',{type:'checkbox'});
  let stamp='',current='',request=0;
  function reset(){
    ++request;
    current='';stamp='';check.checked=false;
    read.disabled=false;result.replaceChildren();
    let possible=false;
    try{
      const link=Core.materialLink(address.value.trim());
      possible=!!link&&new URL(link,location.origin).searchParams.get('open')?.startsWith('assistant:ao_');
    }catch{}
    root.hidden=!possible;
  }
  async function probe(){
    const ticket=++request;
    const path=address.value.trim();
    read.disabled=true;result.replaceChildren(hint(t('loading')));stamp='';check.checked=false;
    try{
      const data=await a.request('/exercise',{link:path,plan:ref(v)});
      if(ticket!==request||!root.isConnected||address.value.trim()!==path)return;
      const x=data.attempt;
      if(!x||v.log.some(r=>r.exercise?.stamp===x.stamp)){
        result.replaceChildren(hint(t(x?'exerciseOld':'exerciseNone')));return;
      }
      stamp=x.stamp;current=path;
      result.replaceChildren(exerciseFact(x),el('label',{class:'consent'},check,el('span',{},t('exerciseAttach'))));
    }catch(e){if(ticket===request){result.replaceChildren();a.fail(e);}}
    finally{if(ticket===request)read.disabled=false;}
  }
  address.addEventListener('input',reset);
  root.append(read,result);reset();
  return {root,reset,value:()=>check.checked&&stamp&&address.value.trim()===current?{exercise_stamp:stamp}:{}};
}
