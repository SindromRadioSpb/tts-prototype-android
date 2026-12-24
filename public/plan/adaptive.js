import {Core,dictionary,t,el,div,p,eyebrow,hint,fold,select,field,link,lang} from './ui.js?v=1107';

// Only aggregate evidence returned for this plan is rendered. A match is not
// a test result, and the training evidence below is a separate, overlapping axis.
dictionary({
  loadSection:'С чего начать|Where to start|מאיפה להתחיל',
  loadLines:'Строки {0}–{1}|Lines {0}–{1}|משורה {0} עד שורה {1}',
  loadOne:'Строка {0}|Line {0}|שורה {0}',
  loadAll:'Весь материал|Full material|כל החומר',
  loadLimit:'Начните с части строки {0}, примерно до {1} слов.|Start with part of line {0}, up to about {1} words.|התחילו בחלק משורה {0}, עד כ־{1} מילים.',
  loadWords:'Слов в отрывке — {0}|Words in this passage · {0}|מספר המילים בקטע · {0}',
  loadReadingTime:'Около {0} мин на чтение|About {0} min of reading|כ־{0} דקות קריאה',
  loadNew:'В этих строках разных слов с отметкой «Новое» — {0}. Всего встреч — {1}.|Distinct words marked new in these lines · {0}. Occurrences · {1}.|מילים שונות שסומנו כחדשות בשורות האלה · {0}. מופעים · {1}.',
  loadReview:'Слов для повторения в этих строках — {0}.|Words to revisit in these lines · {0}.|מילים לחזרה בשורות האלה · {0}.',
  loadAllTime:'Оценка чтения всей выборки — около {0} мин.|Estimated reading time for the whole sample · {0} min.|הערכת זמן קריאה של כל המדגם · {0} דקות.',
  loadGuided:'Сначала посмотрите перевод, затем пройдите отрывок с опорой на подсказки.|Check the translation first, then work through the passage with hints.|קראו קודם את התרגום ואז עברו על הקטע עם רמזים.',
  loadStaged:'Попробуйте сами. Затем сверьтесь с переводом и повторите трудное место.|Try first, then check the translation and revisit a difficult part.|נסו בעצמכם, בדקו מול התרגום וחזרו על החלק הקשה.',
  loadIndependent:'Начните без подсказок. В конце передайте смысл своими словами и проверьте себя.|Start without hints. Summarize in your own words, then check your answer.|התחילו בלי רמזים. סכמו במילים שלכם ואז בדקו את עצמכם.',
  loadCaptionClock:'По разметке субтитров|From subtitle timing|לפי זמני הכתוביות',
  loadUnknownClock:'Для этого фрагмента нет точных границ по времени. Ориентируйтесь на строки.|Exact timing is unavailable for this passage. Follow the line numbers.|אין תזמון מדויק לקטע הזה. היעזרו במספרי השורות.',
  loadPartial:'Оценка относится к отрывку. На весь материал может потребоваться больше времени.|This estimate covers the passage. The full material may take longer.|האומדן מתייחס לקטע בלבד. החומר כולו עשוי לדרוש יותר זמן.',
  loadDetail:'Как оценена нагрузка|How the workload was estimated|כיצד הוערך העומס',
  loadScope:'{0}. Слов с учётом повторов — {1}. Повторов той же формы — {2}.|{0}. Total words · {1}. Repeated occurrences of the same written form · {2}.|{0}. מספר המילים כולל חזרות · {1}. חזרות על אותה צורה כתובה · {2}.',
  loadPhrase:'Слов в самой длинной фразе между знаками препинания — {0}. Слов-связок — {1}.|The longest stretch between punctuation marks has {0} words. Connectives · {1}.|ביחידה הארוכה ביותר בין סימני הפיסוק יש {0} מילים. מילות קישור · {1}.',
  loadDensity:'Плотность субтитров — около {0} слов в минуту с учётом пауз. Скорость произношения по ним не определяем.|About {0} caption words per minute, including pauses. This does not measure speech rate.|צפיפות הכתוביות היא כ־{0} מילים בדקה, כולל הפסקות. זה אינו מדד לקצב הדיבור.',
  loadCluster:'Подряд встречается {0} слов с отметкой «Новое» или «Повторить». Разберите их отдельно.|There are {0} consecutive words marked new or needing review. Take them together.|יש רצף של {0} מילים חדשות או מילים לחזרה. תרגלו אותן יחד.',
  loadHelp:'Размер отрывка зависит от времени, режима и длины фраз. Можно выбрать другой вариант.|Passage size reflects your time, mode and phrase length. You can choose a different option.|אורך הקטע מותאם לזמן, למצב ולאורך המשפטים. אפשר לבחור אפשרות אחרת.',
  wordLedger:'Что известно о словах|Vocabulary evidence|מה ידוע על המילים',
  wordLegend:'Разные слова и их употребления в проверенном фрагменте|Distinct words and occurrences in the sample|מילים שונות ומספר המופעים בקטע שנבדק',
  wordGroup:'По данным профиля|Profile evidence|לפי הפרופיל',
  wordTypes:'Слов|Words|מילים',
  wordUses:'Встреч|Uses|מופעים',
  wordStored:'Знаю|Marked known|סומנו כמוכרות',
  wordPractice:'Учу|Learning|בלמידה',
  wordDue:'Нужно повторить|Needs review|לחזרה',
  wordSchedule:'Только в очереди|Scheduled only|רק בתור לחזרה',
  wordNew:'Отмечено новым|Marked new|סומנו כחדשות',
  wordNone:'Без отметки|Unmarked|ללא סימון',
  wordTotal:'Сопоставлено|Matched|הותאמו',
  wordLeft:'Употреблений без надёжного разбора|Unresolved occurrences|מופעים ללא ניתוח ודאי',
  wordGapAmbiguous:'Возможны разные разборы|Several possible readings|יש כמה ניתוחים אפשריים',
  wordGapMissing:'Нет совпадения в словаре|No dictionary match|לא נמצאה התאמה במילון',
  wordGapConflict:'Нужно уточнить разбор или отметки|The reading or marks need clarification|יש לברר את הניתוח או את הסימונים',
  wordGapAlignment:'Не удалось сопоставить написание и чтение|Spelling and reading could not be aligned|לא ניתן להתאים בין הכתיב לקריאה',
  wordGapNote:'Возможно, вы знаете эти слова. Мы оставили их без оценки.|You may know these words. We left them out of the estimate.|ייתכן שהמילים מוכרות לכם. הן לא נכללו בהערכה.',
  wordGapHelp:'Как учитываются разные значения слов|How different meanings affect the estimate|כיצד משמעויות שונות משפיעות על ההערכה',
  wordContext:'Уточнено по контексту — {0}. По сохранённому выбору для этой строки — {1}.|Refined with context · {0}. From a saved choice for this location · {1}.|הובהרו לפי ההקשר · {0}. לפי בחירה שנשמרה למיקום הזה · {1}.',
  wordCare:'Предварительных совпадений в таблице — {0}.|Tentative matches in the table · {0}.|מופעים בטבלה עם ניתוח משוער · {0}.',
  wordFew:'Пока мало отметок «Знаю» и «Новое». Для подбора учитываем тему, время и длину фраз.|There are too few Known and New marks. Topic, time and phrase length still guide the choice.|עדיין אין מספיק מילים שסומנו כמוכרות או כחדשות. הבחירה מתחשבת בנושא, בזמן ובאורך המשפטים.',
  wordSparse:'Для процента нужны отметки «Знаю» или «Новое» минимум для двух разных слов и больше чем для половины слов и их употреблений. Учитываем время, тему и длину фраз.|An estimate needs known or new marks on two or more distinct words and a majority of both words and occurrences. Time, topic and phrase length still count.|לאומדן נדרשות לפחות שתי מילים שונות שסומנו כמוכרות או חדשות וכן רוב של המילים ושל המופעים. הזמן, הנושא ואורך המשפטים עדיין נלקחים בחשבון.',
  wordReviewTitle:'Практика за последние 90 дней|Practice in the last 90 days|תרגול ב־90 הימים האחרונים',
  wordDelayed:'После перерыва от суток самостоятельно воспроизведено слов — {0}.|Distinct words recalled independently after a gap of at least a day · {0}.|מספר המילים שהקלדתם עצמאית אחרי יום לפחות · {0}.',
  wordInexact:'Для части слов разбор предварительный. Пока показываем только количество.|Some matches are tentative. Only counts are shown for now.|חלק מההתאמות משוערות. בשלב זה מוצגים מספרים בלבד.',
  wordCued:'С опорой на контекст или подсказку — {0}. В заданиях на узнавание — {1}.|With context or hints · {0}. In recognition tasks · {1}.|בעזרת הקשר או רמזים · {0}. במשימות זיהוי · {1}.',
  wordPracticeLimit:'Учитываем последнюю попытку в каждом виде практики. Одно слово может встречаться в нескольких видах. Очередь повторения сама по себе не подтверждает ответ.|We count the latest attempt per practice type. A word can appear in several types. Scheduling alone is not a successful answer.|נספר הניסיון האחרון בכל סוג תרגול. מילה יכולה להופיע בכמה סוגים. עצם השיבוץ לחזרה אינו מעיד על תשובה נכונה.',
  partial_history:'В расчёте только последние попытки за выбранный период.|Only the most recent practice attempts in this period are available.|נכללו רק הניסיונות האחרונים בתקופה הזאת.',
  adaptAxis:'Вид практики|Practice type|סוג התרגול',
  axisReading:'Чтение|Reading|קריאה',
  axisListening:'Понимание на слух|Listening|הבנת הנשמע',
  axisResponse:'Самостоятельный ответ|Producing an answer|תשובה עצמאית',
  changeSupport:'Сократили отрывок, чтобы оставить время на подсказки и повторение.|A shorter passage leaves time for hints and review.|קיצרנו את הקטע כדי להשאיר זמן לרמזים ולחזרה.',
  changeShort:'В прошлый раз времени не всегда хватало. Предлагаем более короткий отрывок.|Some sessions ran over time. Try a shorter passage.|כמה מפגשים התארכו. כדאי לנסות קטע קצר יותר.',
  changeExtend:'Вы несколько раз справились самостоятельно и отметили «Легко». Можно взять чуть больше.|You completed several sessions independently and rated them easy. Try a little more.|הצלחתם כמה פעמים בעצמכם וסימנתם שהיה קל. אפשר לנסות קצת יותר.',
  changeFacts:'Занятий в расчёте — {0}. С подсказкой — {1}, с повторением — {2}, дольше запланированного — {3}.|Sessions considered · {0}. With a hint · {1}. Repeat requested or needed · {2}. Over time · {3}.|מפגשים בחישוב · {0}. עם רמז · {1}. דרושה חזרה · {2}. מעל הזמן המתוכנן · {3}.',
  channelRule:'Поправки рассчитываются отдельно для каждого вида практики. Учитываются только подтверждённые итоги.|Each practice type adapts separately using confirmed results only.|כל סוג תרגול מותאם בנפרד לפי תוצאות שאושרו בלבד.',
  afterSelection:'После выбора материала|After choosing a material|אחרי בחירת חומר',
  afterMinutes:'Уложились в запланированное время в {0} из {1} занятий.|Finished within your time budget in {0} of {1} sessions.|עמדתם בזמן שתוכנן ב־{0} מתוך {1} מפגשים.',
  afterRating:'Оценка «В самый раз» — {0} из {1} ваших оценок.|Rated just right in {0} of {1} rated sessions.|העומס דורג כמתאים ב־{0} מתוך {1} הדירוגים שלכם.',
  afterContext:'Учтены до шести последних занятий с сохранённой рекомендацией. Из них с поправкой на прошлые результаты — {0}.|Up to six recent sessions with saved recommendations. Adjusted using earlier results · {0}.|נכללו עד שישה מפגשים עם המלצה שנשמרה. מהם הותאמו על פי תוצאות קודמות · {0}.',
  measurementReset:'Условия занятия изменились. Чтобы уточнить объём, подберите материал ещё раз.|Session settings changed. Pick the material again to update the suggested portion.|תנאי המפגש השתנו. בחרו שוב את החומר לעדכון היקף הקטע.'
});
const states={markedKnown:'wordStored',learning:'wordPractice',needsReview:'wordDue',scheduleOnly:'wordSchedule',
  markedNew:'wordNew',unmarked:'wordNone'};
export const axis=x=>t(({reading:'axisReading',listening:'axisListening',response:'axisResponse'})[x]||'axisReading');
const instruction={guided:'loadGuided',staged:'loadStaged',independent:'loadIndependent'};
export function changeHint(direction){
  const key=({support:'changeSupport',shorten:'changeShort',extend:'changeExtend'})[direction];
  return key?hint(t(key)):null;
}
function clock(s){
  const secs=Math.floor(s);
  return Math.floor(secs/60)+':'+String(secs%60).padStart(2,'0');
}
export function portionBox(portion,direction,focus){
  if(!portion||!instruction[portion.strategy]||!Number.isInteger(portion.from))return null;
  const timed=Number.isFinite(portion.start_seconds)&&Number.isFinite(portion.end_seconds);
  const range=portion.span==='full'?t('loadAll'):portion.from===portion.to?t('loadOne',portion.from):t('loadLines',portion.from,portion.to);
  return div('loadAdvice',eyebrow(t('loadSection')),
    el('strong',{},portion.split?t('loadLimit',portion.from,portion.word_limit):range),
    !portion.split&&hint([t('loadWords',portion.words),portion.read_minutes&&t('loadReadingTime',portion.read_minutes)].filter(Boolean).join(' · ')),
    timed&&el('p',{},t('loadCaptionClock'),' · ',el('bdi',{dir:'ltr'},clock(portion.start_seconds)+'–'+clock(portion.end_seconds))),
    portion.timing==='unknown'&&hint(t('loadUnknownClock')),
    focus?.marked_new>0&&p(t('loadNew',focus.marked_new,focus.new_occurrences)),
    focus?.review>0&&hint(t('loadReview',focus.review)),
    p(t(instruction[portion.strategy])),changeHint(direction));
}
export function workloadDetails(load){
  const f=load?.facts;
  if(!f)return null;
  const range=f.from===f.to?t('loadOne',f.from):t('loadLines',f.from,f.to);
  return fold(t('loadDetail'),p(t('loadScope',range,f.words,f.repeated_forms)),
    p(t('loadPhrase',f.longest_phrase,f.connectors)),
    f.caption_words_per_minute>0&&p(t('loadDensity',f.caption_words_per_minute)),
    f.focus?.longest_cluster>=3&&p(t('loadCluster',f.focus.longest_cluster)),
    load.estimatedMinutes>0&&load.portion.read_minutes!==load.estimatedMinutes&&hint(t('loadAllTime',load.estimatedMinutes)),
    load.portion.span!=='full'&&hint(t('loadPartial')),hint(t('loadHelp')));
}
const gapReasons={ambiguous:'wordGapAmbiguous',missing:'wordGapMissing',
  conflict:'wordGapConflict',alignment:'wordGapAlignment'};
function unresolvedWords(total,origin){
  if(!Number.isSafeInteger(total)||total<=0)return null;
  const groups=Object.entries(gapReasons).map(([key,label])=>[label,origin?.[key]]);
  // Older responses may provide the total only. Don't infer a reason from the remainder.
  const complete=groups.every(([,n])=>Number.isSafeInteger(n)&&n>=0&&n<=total)&&
    groups.reduce((sum,[,n])=>sum+n,0)===total;
  return div('wordGaps',
    div('gapTotal',el('strong',{},t('wordLeft')),el('bdi',{},total)),
    complete&&el('dl',{},groups.filter(([,n])=>n>0).map(([label,n])=>[
      el('dt',{},t(label)),el('dd',{},n)])),
    hint(t('wordGapNote')),
    link(t('wordGapHelp'),'/support.html#'+lang+'-adaptive','gapHelp',null,true));
}
export function wordLedger(data,origin,sparse){
  if(!data)return null;
  const {distinct,occurrences,practice}=data;
  const row=(label,d,n)=>el('tr',{},el('th',{scope:'row'},label),el('td',{},d),el('td',{},n));
  const tbl=el('table',{class:'wordBreakdown'},el('caption',{},t('wordLegend')),
    el('thead',{},el('tr',{},['wordGroup','wordTypes','wordUses'].map(k=>el('th',{scope:'col'},t(k))))),
    el('tbody',{},Object.entries(states).map(([key,label])=>row(t(label),distinct[key],occurrences[key]))),
    el('tfoot',{},row(t('wordTotal'),data.distinct_count,data.matched)));
  const learning=practice&&(practice.delayed+practice.assisted+practice.recognition)>0;
  return fold(t('wordLedger'),tbl,unresolvedWords(data.unresolved,origin),
    (origin?.context||origin?.confirmed)?hint(t('wordContext',origin.context,origin.confirmed)):null,
    origin?.uncertain>0&&hint(t('wordCare',origin.uncertain)),
    sparse&&hint(t('wordSparse')),
    learning&&div('note',el('strong',{},t('wordReviewTitle')),
      practice.delayed>0&&p(t('wordDelayed',practice.delayed)),
      (practice.assisted>0||practice.recognition>0)&&p(t('wordCued',practice.assisted,practice.recognition))),
    hint(t('wordPracticeLimit')));
}
export function channelSelector(v,render){
  const choice=select('practice_channel',v.budget?.adjustment?.focus||v.log.at(-1)?.channel||'reading',Core.channels,axis);
  const content=div('stack');
  const change=()=>content.replaceChildren(...render(choice.value));
  choice.onchange=change;change();
  return div('stack',field(t('adaptAxis'),choice,t('channelRule')),content);
}
