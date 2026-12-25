import {Core,dictionary,t,el,field,select,input,div,p,text,badge,button,link,row,heading,hint,info,material,minutes,fold,library,focus,ref} from './ui.js?v=1131';
import {portionBox,workloadDetails,wordLedger} from './adaptive.js?v=1131';
import {clipLine} from './excerpt.js?v=1131';
dictionary({
  draftPick:'Выбранный материал появится в черновике. Чтобы включить его в программу, проверьте и утвердите план.|Your choice goes into the draft. Review and approve the plan to keep it.|החומר הנבחר יופיע בטיוטה. בדקו ואשרו את התוכנית כדי לשמור אותו.',
  searchWithGoal:'Для поиска LinguistPro учтёт введённые цель, уровень и тему занятия. Черновик останется в этой вкладке.|LinguistPro uses the goal, level and session topic you entered for this search. Your draft stays in this tab.|החיפוש ב־LinguistPro יתחשב ביעד, ברמה ובנושא המפגש שהזנתם. הטיוטה נשארת בכרטיסייה זו.',
  matchedGoal:'Введите цель или название занятия.|Enter a goal or session title.|הזינו יעד או שם מפגש.',
  lookup:'Название, тема или автор|Title, topic or author|שם, נושא או מחבר',
  query:'Совпадает с поиском|Matches your search|התאמה לחיפוש',
  optionalQuery:'Необязательно. Без запроса подбор опирается на вашу цель.|Optional. Leave blank to use your goal.|לא חובה. השאירו ריק כדי להתמקד ביעד שלכם.',
  guide:'Учебные пособия|Study guides|מדריכי לימוד',
  atlas:'Атласы|Atlases|אטלסים',
  priority:'Ваш приоритетный навык|Priority skill|מיומנות מועדפת',
  due_words:'Есть слова, которые пора повторить|Includes words due for review|יש מילים שמועד החזרה שלהן הגיע',
  review_words:'Есть слова, с которыми были трудности на этой неделе|Includes words you struggled with recently|יש מילים שהקשו עליכם לאחרונה',
  review_fit:'Подходит для повторения|Fits your review needs|מתאים לחזרה',
  review_unavailable:'Не удалось проверить недавние повторения.|Recent review history is unavailable.|היסטוריית החזרות האחרונה אינה זמינה.',
  dueCount:'Слов на повторение в отрывке — {0}|Words due in this sample · {0}|מילים לחזרה בקטע · {0}',
  reviewCount:'Слов с повторными затруднениями за 7 дней — {0}|Words with recurring difficulty in 7 days · {0}|מילים שהקשו עליכם שוב בשבעת הימים האחרונים · {0}',
  continueSearch:'Проверить следующую часть каталога|Check more of the catalog|בדיקת החלק הבא בקטלוג',
  incompletePage:'В этой части совпадений нет. Остались непроверенные материалы.|No match on this page. More materials are available to check.|בחלק זה אין התאמה. יש עוד חומרים לבדיקה.',
  uncounted:'Сопоставлено {0} из {1} словоупотреблений. Ещё {2} не удалось разобрать. Процент знакомости для этого отрывка не используем.|Matched {0} of {1} word occurrences. {2} were unresolved. No familiarity percentage is used for this passage.|הותאמו {0} מתוך {1} הופעות מילים. {2} לא זוהו. לא נעשה שימוש באחוז היכרות עבור הקטע הזה.',
  matchedDetail:'Из сопоставленных в профиле знакомы {0}, отмечены новыми {1}, без отметки {2}.|Of the matched occurrences, {0} are familiar in your profile, {1} marked new and {2} unmarked.|מבין ההתאמות, {0} מוכרות לפי הפרופיל, {1} סומנו כחדשות ו־{2} ללא סימון.',
  returnTo:'Включить пройденные материалы|Include previously studied materials|כולל חומרים שכבר נלמדו',
  strictTime:'Весь материал за время основного задания|Fit the whole material into the main task|כל החומר בזמן המשימה העיקרית',
  time_filter:'Снимите ограничение времени, чтобы посмотреть отрывки и варианты с неизвестной длительностью.|Clear the time limit to include excerpts and items of unknown duration.|בטלו את הגבלת הזמן כדי לראות קטעים וחומרים שמשך הלימוד בהם לא ידוע.',
  counted:'По данным профиля знакомы {0} из {1} словоупотреблений в оценке.|Your profile covers {0} of {1} counted word occurrences.|לפי הפרופיל מוכרות {0} מתוך {1} הופעות מילים שנכללו בחישוב.',
  shortSample:'Отрывок короткий. Оценка может заметно измениться на другом фрагменте.|Short sample. Another passage could give a different estimate.|הקטע קצר. קטע אחר עשוי לתת אומדן שונה.',
  tooShort:'Для расчёта мало слов. Процент не показан.|Not enough words to estimate familiarity.|אין מספיק מילים לחישוב.',
  limitedWords:'Слишком мало надёжных соответствий для оценки.|Too few reliable matches for a vocabulary estimate.|אין מספיק התאמות אמינות לאומדן.',
  whyTitle:'Почему этот вариант|Why this option|למה החומר הזה',
  matchWords:'Совпадения с целью и темами|Matches with your goal and topics|התאמות ליעד ולנושאים',
  sources:'Где искать|Where to look|איפה לחפש',
  public:'Общедоступные|Public|ציבורי',
  personal:'Мои материалы|My materials|החומרים שלי',
  all:'Открытые и мои|Public and mine|ציבורי ושלי',
  format:'Формат|Format|סוג',
  any:'Любой формат|Any format|כל סוג',
  text:'Тексты без видео|Texts without video|טקסטים ללא וידאו',
  audio:'Аудио|Audio|שמע',
  video:'Видео|Video|וידאו',
  song:'Песни|Songs|שירים',
  science:'Наука|Science|מדע',
  literature:'Литература|Literature|ספרות',
  news:'Новости|News|חדשות',
  lessonKind:'Учебные материалы|Lessons|שיעורים',
  syncHint:'Для личного подбора доступны синхронизированные материалы. Личные тексты остаются в LinguistPro.|Personal selection uses synced materials. Your private texts stay in LinguistPro.|הבחירה האישית מבוססת על חומרים שסונכרנו. הטקסטים האישיים נשארים ב־LinguistPro.',
  find:'Найти варианты|Find options|חיפוש אפשרויות',
  other:'Другие варианты|Show other options|אפשרויות נוספות',
  selectOne:'Выбрать для занятия|Choose for session|בחירה למפגש',
  suggest:'Первый вариант|First choice|אפשרות ראשונה',
  alternative:'Ещё один вариант|Alternative|חלופה',
  suggestedFor:'Для режима «{0}» ориентир знакомой лексики — {1}%. На основное задание есть {2}.|For {0}, your familiarity target is {1}%. Main task time is {2}.|במצב {0} היעד הוא {1}% מילים מוכרות. הזמן למשימה העיקרית הוא {2}.',
  checked:'Проверено вариантов — {0}|Candidates checked · {0}|נבדקו {0} אפשרויות',
  choosing:'Сравниваю тему, длительность и знакомость слов…|Comparing topic, time and vocabulary…|בדיקת נושא, זמן ומילים מוכרות…',
  noPicks:'Подходящих вариантов пока нет. Смените формат или выберите материал в библиотеке.|No matches yet. Try another format or choose a resource in the library.|אין כרגע התאמות. אפשר לשנות סוג או לבחור חומר בספרייה.',
  coverage:'В профиле отмечено знакомство как минимум с {0}% слов отрывка|Recorded familiarity covers at least {0}% of this sample|בפרופיל מתועדת היכרות עם לפחות {0}% ממילות הקטע',
  sample:'В отрывке {0} слов, строк — {1}.|Sample of {0} words across {1} lines.|בקטע {0} מילים ב־{1} שורות.',
  duration:'Длительность · {0}|Duration · {0}|משך · {0}',
  estimate:'Чтение отрывка · около {0}|Reading the sample · about {0}|קריאת הקטע · כ־{0}',
  marked_new:'Отмечено новыми|Marked new|סומנו כחדשות',
  unmarked:'Без отметки|Unmarked|ללא סימון',
  unresolved:'Не распознано|Unresolved|לא זוהו',
  expressions:'Выражения с разметкой|Annotated phrases|ביטויים עם הסבר',
  topical:'По теме|Relevant|בנושא',
  topic:'Есть совпадение с целью или заданием|Matches goal or task|התאמה ליעד או למשימה',
  unmatched:'Совпадений с темой не найдено|No topic match found|לא נמצאה התאמה לנושא',
  near_target:'Близко к выбранной нагрузке|Near your target|קרוב ליעד',
  lighter:'Легче выбранного режима|Easier than requested|קל ממה שנבחר',
  harder:'Сложнее выбранного режима|Harder than requested|קשה ממה שנבחר',
  no_estimate:'Знакомость пока не оценена|Familiarity not available|אין עדיין אומדן היכרות',
  excerpt_ready:'Отрывок подобран под ваше время|Excerpt fitted to your time|הקטע מותאם לזמן שלכם',
  excerpt_only:'За это время лучше взять отрывок|Use an excerpt for this session|בזמן הנתון עדיף ללמוד קטע',
  fits:'Укладывается во время задания|Fits the main task time|מתאים לזמן המשימה',
  time_tight:'Понадобится часть времени на повторение|May cut into review time|עשוי לקחת חלק מזמן החזרה',
  time_unknown:'Длительность неизвестна|Unknown duration|משך לא ידוע',
  appropriate:'Подходит для навыка|Matches your skill focus|מתאים למיומנות',
  resumeItem:'Вы уже начинали|Already started|כבר התחלתם',
  lexicon:'Есть слова или выражения по теме|Includes relevant words or phrases|יש מילים או ביטויים בנושא',
  partial_catalog:'Сравнили часть каталога.|A subset of the catalog was compared.|הושווה חלק מהקטלוג.',
  partial_analysis:'Для части материалов оценка недоступна.|Some materials could not be assessed.|לא ניתן היה להעריך חלק מהחומרים.',
  no_profile:'Для оценки знакомости отметьте знакомые слова в Зале и синхронизируйте их.|Mark familiar words in the Reading room and sync them to see estimates.|להצגת אומדן סמנו מילים מוכרות באולם הקריאה וסנכרנו אותן.',
  profile_disabled:'Нет разрешения на слова и прогресс.|Words and progress are not shared.|אין הרשאה למילים ולהתקדמות.',
  profile_unavailable:'Профиль слов временно недоступен.|Your vocabulary profile is temporarily unavailable.|פרופיל המילים אינו זמין כרגע.',
  selection_disabled:'Подбор по личной лексике отключён.|Personal vocabulary matching is off.|התאמת המילים האישית כבויה.',
  public_unavailable:'Открытый каталог временно недоступен.|Public catalog temporarily unavailable.|הקטלוג הציבורי אינו זמין כרגע.',
  private_unavailable:'Ваш каталог временно недоступен.|Your catalog is temporarily unavailable.|הקטלוג שלכם אינו זמין זמנית.',
  catalog_disabled:'Для подбора из ваших материалов нужна синхронизация. Можно открыть их вручную.|Sync your library for personal selection, or open materials manually.|לבחירה אישית יש לסנכרן את הספרייה. אפשר גם לפתוח ידנית.',
  private_only:'Для этого формата выберите «Мои материалы».|Choose My materials for this format.|לסוג הזה בחרו בחומרים שלי.',
  cloud:'Настройки синхронизации|Sync settings|הגדרות סנכרון',
  privateTitle:'Найдите по названию в «Моих материалах».|Find this title in My materials.|חפשו את השם בחומרים שלי.',
  applyHint:'Выбор появится в этом занятии. Чтобы вернуться к нему из чата, сохраните место остановки.|Your choice will appear in this session. Save a checkpoint to continue in chat.|הבחירה תופיע במפגש זה. שמרו את נקודת העצירה להמשך בשיחה.'
});
const kindKey=k=>k==='lesson'?'lessonKind':k;
const warning=new Set(['harder','excerpt_only','time_tight','unmatched']);
function pickCard(item,i,onChoose){
  const topic=item.reasons.includes('topic');
  const reasons=[...(!topic?['unmatched']:[]),...item.reasons.map(k=>k==='skill'?'appropriate':k==='resume'?'resumeItem':k)];
  const list=[];
  function terms(key,items,n){
    if(!items.length&&!(n>0))return;
    list.push(el('h4',{},t(key)+(Number.isFinite(n)?' · '+n:'')));
    if(items.length)list.push(el('ul',{class:'words'},items.map(x=>el('li',{},el('bdi',{lang:'he',dir:'rtl'},x.he),
      x.gloss&&text(x.gloss),x.occurrences>1&&el('bdi',{dir:'ltr'},'×'+x.occurrences),x.related&&badge(t('topical'),'positive')))));
  }
  for(const k of ['marked_new','unmarked','unresolved']){
    const count=item.word_evidence?.distinct?.[k==='marked_new'?'markedNew':k];
    terms(k,(item.vocabulary||[]).filter(x=>x.status===k),Number.isFinite(item[k])?count??item[k]:undefined);
  }
  terms('expressions',item.expressions||[]);
  const load=item.workload,words=item.word_evidence;
  const open=item.link&&load?.portion.from>1?Core.lineLink(new URL(item.link,location.origin).pathname+new URL(item.link,location.origin).search,load.portion.from):null;
  return el('article',{class:'pick'},
    row(badge(t(i?'alternative':'suggest'),i?'':'positive'),hint(t(item.source)+' · '+t(kindKey(item.kind)))),
    text(item.title,'h3'),item.by&&text(item.by,'p','hint'),
    item.excerpt&&clipLine(item.excerpt),
    portionBox(load?.portion,load?.direction,load?.portion_focus),
    Number.isFinite(item.familiar_min_pct)&&el('strong',{},t('coverage',item.familiar_min_pct)),
    !load&&item.sample_tokens>0&&hint(t('sample',item.sample_tokens,item.sample_lines)),
    !words&&item.assessed_tokens>0&&hint(t('counted',item.familiar_tokens,item.assessed_tokens)),
    item.short_sample&&hint(t('shortSample')),item.limited&&!item.partial&&hint(t(item.too_short?'tooShort':'limitedWords')),
    item.partial&&div('note',
      item.partial.unresolved>0&&p(t('uncounted',item.partial.matched,item.partial.total,item.partial.unresolved)),
      item.uncertain_words&&item.partial.unresolved===0&&p(t('wordInexact')),
      item.sparse_profile&&hint(t(words?'wordFew':'wordSparse')),
      !words&&hint(t('matchedDetail',item.partial.familiar,item.partial.new_occurrences,item.partial.unmarked))),
    item.minutes&&!item.excerpt&&(!load||item.duration_seconds)&&p(t(item.duration_seconds?'duration':'estimate',minutes(item.minutes))),
    el('h4',{},t('whyTitle')),
    item.topic?.hits?.length>0&&div('detailsRow',hint(t('matchWords')),text(item.topic.hits.join(' · '))),
    div('chips',reasons.map(k=>badge(t(k),warning.has(k)?'amber':''))),
    item.due_words>0&&hint(t('dueCount',item.due_words)),item.review_words>0&&hint(t('reviewCount',item.review_words)),
    workloadDetails(load),wordLedger(words,item.resolution,item.sparse_profile),
    list.length>0&&fold(t('vocabulary'),...list),
    !item.link&&hint(t('privateTitle')),row(material(item.link?t('open'):'',open||item.link),
      button(t('selectOne'),()=>onChoose(item),'secondary','bookmark')));
}
export function picker(a,v,current,onChoose){
  const result=div('stack');
  const note=el('p',{role:'status',class:'hint'});
  const sources=select('sources','public',['public','personal','all']);
  const kind=select('kind','any',['any','text','video','audio','guide','atlas','literature','news','song','science','lesson'],k=>t(kindKey(k)));
  const query=input('query','',{maxlength:100,type:'search'});
  const returnTo=input('include_previous','yes',{type:'checkbox'});
  const strict=input('within_time','yes',{type:'checkbox'});
  let ticket=0;
  const submit=button(t('find'),()=>lookup(),'secondary','search');
  const root=fold(t('pick'),!v&&hint(t('searchWithGoal')),hint(t('syncHint')),div('fields',field(t('sources'),sources),field(t('format'),kind)),
    field(t('lookup'),query,t('optionalQuery')),
    div('filteropts',el('label',{class:'consent'},returnTo,el('span',{},t('returnTo'))),
      el('label',{class:'consent'},strict,el('span',{},t('strictTime')))),
    row(submit,note),result,library());
  root.className='picker';
  const reset=()=>{
    ++ticket;result.replaceChildren();note.textContent='';submit.disabled=false;
  };
  function updateKinds(){
    for(const opt of kind.options){
      opt.disabled=sources.value==='personal'?['news','literature','song','science'].includes(opt.value):sources.value==='public'&&['audio','guide','atlas'].includes(opt.value);
    }
    if(kind.selectedOptions[0]?.disabled)kind.value='any';
    reset();
  }
  sources.onchange=updateKinds;kind.onchange=query.oninput=returnTo.onchange=strict.onchange=reset;
  query.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing){e.preventDefault();submit.click();}};
  updateKinds();
  async function lookup(cursor=null){
    const values=current();
    if(!values)return;
    const n=++ticket;
    result.replaceChildren();note.textContent=t('choosing');submit.disabled=true;
    try{
      const {draft,...options}=values;
      const filters={...options,sources:sources.value,kind:kind.value,query:query.value.trim(),include_previous:returnTo.checked,within_time:strict.checked,...(cursor?{cursor}:{})};
      const data=await a.request('/suggestions',draft?{draft,filters}:{plan:ref(v),filters});
      if(n!==ticket||!root.isConnected)return;
      const {items,budget,warnings}=data;
      note.textContent=t('checked',data.evaluated);
      const nodes=[hint(t('suggestedFor',t(budget.fit.mode),budget.fit.target,minutes(budget.practice)))];
      if(warnings.length)nodes.push(hint(warnings.map(k=>t(k)).join(' ')));
      if(warnings.includes('catalog_disabled')||warnings.includes('no_profile'))nodes.push(link(t('cloud'),'/library.html#cloud','quiet',null,true));
      if(items.length)nodes.push(hint(t(v?'applyHint':'draftPick')),...items.map((x,i)=>pickCard(x,i,item=>{root.open=false;onChoose(item);})));
      else nodes.push(info(t(data.next_cursor?'incompletePage':'noPicks')));
      if(data.next_cursor)nodes.push(button(t(items.length?'other':'continueSearch'),()=>lookup(data.next_cursor),'secondary','chevron-right'));
      result.replaceChildren(...nodes);focus(result.firstElementChild);
    }catch(e){if(root.isConnected&&n===ticket){note.textContent='';a.fail(e);}}
    finally{if(n===ticket)submit.disabled=false;}
  }
  return {root,reset};
}
