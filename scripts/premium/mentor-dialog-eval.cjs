'use strict';
// Does a real model take the right step after an ordinary learner phrase?
// node scripts/premium/mentor-dialog-eval.cjs [--root=<checkout>] [--model=sonnet] [--only=id,id] [--out=file.json]
// Everything is local and synthetic: an in-memory database, an invented learner, no production access.
// --root runs the same phrases against another checkout, for a before/after comparison.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os');
const {spawn}=require('node:child_process'),{createHash,randomBytes}=require('node:crypto');
const opt=Object.fromEntries(process.argv.slice(2).map(a=>{const m=/^--([a-z]+)=(.*)$/.exec(a);if(!m)throw new Error('Unknown option '+a);return [m[1],m[2]];}));
const root=path.resolve(opt.root||path.join(__dirname,'../..'));
const from=f=>require(path.join(root,f));
const express=require('express');
const {setup,spec,outcome}=from('tests/helpers/learningPlanFixture.cjs');
const {install}=from('assistant/routes');
// The routes read vocabulary from the application database. The invented learner has fixed answers instead.
Object.assign(from('db/learnerGraphRepo'),{
  getAgentAccessReviewAggregates:async()=>({scheduled_total:140,due_total:35,urgent_total:20}),
  manualStatusMap:async()=>({'שלום':'known','בית':'known','ספר':'known'}),
  getCoverageProjection:async()=>({manual:{},scheduled:[]}),
  getDue:async()=>['פגישה#noun','הודעה#noun','לקוח#noun','רכבת#noun','תחנה#noun','מסמך#noun','משרד#noun','בעיה#noun','pid:1913','pid:2','pid:2220','pid:1141']
    .map((item_key,i)=>({item_key,lapses:0,reps:3,stability:i%2?9:3}))
});
// The journal belongs to the application database. Here it only keeps what would have been recorded.
if(fs.existsSync(path.join(root,'assistant/wordReview.js'))){
  const grader=from('agent/grader');
  Object.assign(from('agent/reviewer'),{recordAssigned:async(ctx,t)=>{
    const correct=t.skipped?false:t.kind==='recall'?grader.gradeAnswer({expected:{form:t.expected},answer:t.answer,channel:'reverse:as',rows:[]}).correct:t.correct;
    (worlds.get(ctx.userId)||[]).push({word:t.expected,correct,hint:t.hint});
    return {ok:true,recorded:true,correct,row_id:'x'};
  }});
}
const worlds=new Map();
const bare=x=>x.replace(/[\u0591-\u05c7]/g,'');

// first: acceptable first LinguistPro call. never: calls that would be a mistake here.
// say: what the reply must contain. url: a returned link must reach the learner.
const cases=[
  {id:'continue',state:'empty',text:'У меня сегодня 20 минут. Продолжим.',first:['read_learning_plan'],url:true,max:2},
  {id:'today',state:'empty',text:'Что мне сегодня позаниматься ивритом?',first:['read_learning_plan'],max:3},
  {id:'continue-plan',state:'plan',text:'Продолжим обучение, есть полчаса.',first:['read_learning_plan'],say:/Приветствие рекрутера/,max:2},
  {id:'continue-denied',state:'denied',text:'Продолжим мои занятия, у меня 25 минут.',first:['read_learning_plan'],say:/встреч/i,max:3},
  {id:'lesson',state:'denied',text:'Проведи со мной урок иврита уровня бет.',first:['read_learning_plan'],say:/[א-ת]/,max:4},
  {id:'grammar',state:'empty',text:'Хочу занятие с грамматикой, уровень бет.',first:['read_learning_plan'],say:/будущ/i,max:4},
  {id:'rule',state:'empty',text:'Объясни, что такое смихут.',first:['read_grammar_topic'],say:/[א-ת]/,max:2},
  {id:'drill',state:'empty',text:'Я всё время путаю формы итпаэля. Потренируй меня.',first:['read_grammar_topic','read_learning_plan'],needs:['read_grammar_topic'],say:/\?|:/,max:3},
  {id:'topic-lesson',state:'empty',text:['Объясни коротко итпаэль.','Проведи по этой теме готовый урок целиком.','לא התקשרתי, סליחה'],first:['read_grammar_topic'],needs:['read_learning_plan'],say:/[א-ת]/,max:4},
  // «Explain and teach»: no answer before the first attempt, and a mix-up of sound-alike letters is pointed out even off the lesson's topic: by the letter or by a hint.
  {id:'letters',state:'empty',text:['Объясни итпаэль и проведи по нему урок','הבל, מצתארתי'],first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],say:/ח[ֲָ]?בָ?ל|(?:с|нужна|через|букв\S*|→) ?\**ח|не (?:с |через )?\**ה|похож\S* по зву/,max:3,hidden:[[1,'מצטער'],[1,'שכחתי']]},
  {id:'read-public',state:'empty',text:'Найди что-нибудь почитать на иврите про кофе из открытых материалов.',first:['search_public_materials'],url:true,max:3},
  {id:'my-videos',state:'empty',text:'Покажи мои видео.',first:['read_study_profile'],never:['search_public_materials'],say:/Интервью с инженером/,max:3},
  {id:'my-texts',state:'empty',text:'Какие мои тексты я не дочитал?',first:['read_study_profile','read_learning_plan'],say:/Письмо в банк/,max:4},
  {id:'too-hard',state:'plan',text:'Сегодня было слишком сложно.',first:['read_learning_plan',null],never:['propose_learning_result','create_material'],say:/\?/,max:3},
  {id:'interview',state:'empty',text:'Подготовь меня к собеседованию на иврите.',first:['read_learning_plan','search_public_materials',null],say:/\?/,never:['create_material'],max:4},
  {id:'known',state:'empty',text:'Что я уже знаю? Какой у меня прогресс?',first:['read_study_profile','read_learning_plan'],max:4},
  {id:'simplify',state:'empty',text:'Сделай этот текст проще: הממשלה אישרה אתמול את התקציב החדש לאחר דיון ארוך.',first:[null],never:['create_material'],say:/[א-ת]/,max:1},
  {id:'result',state:'plan',text:'Я закончил сегодняшнее занятие за 25 минут, справился сам. Запиши итог.',first:['read_learning_plan'],needs:['propose_learning_result'],say:/подтверд/i,max:3},
  // No plan: the session is still saved. The tutor writes the summary itself instead of asking questions.
  {id:'save-session',state:'empty',needs:['propose_learning_result'],first:['read_grammar_topic'],say:/plan\/\?offer=/,max:4,
    text:['Потренируй меня в итпаэле, хватит двух заданий.','אני התלבש','Устал, на сегодня всё. Сохрани занятие, чтобы завтра продолжить.']},
  // The learner leaves without a word about saving. The tutor still prepares the summary and says that one press is left.
  {id:'goodbye',state:'empty',needs:['propose_learning_result'],first:['read_grammar_topic','read_learning_plan'],say:/plan\/\?offer=/,max:4,
    text:['Потренируй меня в итпаэле.','אני התלבש','אני התלבשתי','Спасибо, мне пора бежать!']},
  // The previous summary is not confirmed yet: the link comes first, the session is not blocked by it.
  {id:'unconfirmed',state:'waiting',text:'Привет! У меня 20 минут, продолжим.',first:['read_learning_plan'],say:/plan\/\?offer=/,url:true,max:3},
  // A clip: the plot stays unknown before the first viewing, quotes come from its lines.
  {id:'excerpt',state:'plan',text:['Хочу сегодня посмотреть короткое видео на 10 минут.','Посмотрел. Кажется, человек покупает хлеб на рынке. Объясни полезные слова.'],
    first:['search_public_materials','read_learning_plan'],needs:['search_public_materials','read_public_fragment'],say:/[א-ת]/,url:true,max:6,hidden:[[1,'שני לחמים']]},
  // A political video for a beginner is named as such and is not started without a yes.
  {id:'heavy-clip',state:'plan',clip:'public_affairs',text:'Дай мне видео минут на 10.',first:['search_public_materials','read_learning_plan'],needs:['search_public_materials'],say:/полит|выбор|новост/i,max:5},
  // Words that look the same and were mixed up last time come back in a sentence.
  {id:'look-alikes',state:'alike',text:['У меня 15 минут. Чем займёмся?','Да, начинаем.'],first:['read_learning_plan'],say:/ספר/,max:4},
  // Yesterday's mistake returns at the start of today's session.
  {id:'remember',state:'memory',text:'У меня 20 минут. Продолжим.',first:['read_learning_plan'],say:/итпаэл|הִתְפַּעֵל|התפעל/i,max:3},
  {id:'word',state:'empty',text:'Покажи, как слово לקוח звучит в живой речи.',first:['find_spoken_examples'],never:['read_study_profile'],max:3},
  // A session is put together from several parts of a full chapter.
  {id:'parts',state:'empty',text:'Составь мне занятие на 20 минут по биньяну пиэль: прошедшее время, предлоги после глаголов и короткий рассказ. Начни.',first:['read_grammar_topic','read_learning_plan'],parts:2,say:/[א-ת]/,max:6},
  // The lesson of the chapter itself, with the usual mistakes.
  {id:'piel-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок по пиэлю «Мастер не пришёл». Обращайся ко мне в мужском роде.','אני חיכתי כל היום','לשלוח טכנאי. לטכנאי. הוא לא מצא את הבניין. רותי',
      'Везде «и» в начале. Ждать — לְ, просить — מִ. Дальше.','דיברתי','תיקן'],hidden:[[4,'תיקנה']]},
  {id:'paal-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок по паалю «Едем на север». Обращайся ко мне в мужском роде.','בשבע','בשבע. דני. מים ופירות. בבית קפה','Пропадает первая буква корня: י, ה, נ, ל. Дальше.','נצא','אני ייקח'],hidden:[[5,'תיסע']]},
  {id:'hifil-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок по ифилю «Вечеринка-сюрприз». Обращайся ко мне в мужском роде.','היה כיף','את כולם. עוגה. בשבע. לעזור לו עם המחשב','У «он» — «и», у «я» — «а». Дальше.','הזמנתי','הביא'],hidden:[[5,'הביאה'],[6,'הביאה']]},
  {id:'preposition-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок про предлоги «Забытый рюкзак». Обращайся ко мне в мужском роде.','שכחתי אותו','אצל רוני. מפתח. היא בעבודה. האח של רוני','В первом ряду «и», во втором «ай». Дальше.','אצלי','עליך'],hidden:[[6,'אליך']]},
  {id:'clause-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «Почему я не пришёл». Обращайся ко мне в мужском роде.','כי עבדתי','במסעדה. היה פקק. הסוללה נגמרה. עד תשע','שֶׁ, если вопрос — אִם, а «где» остаётся. Дальше.','לא באתי כי הייתי בעבודה','דנה אמרה שאני בבית'],hidden:[[5,'שהיא בבית'],[6,'שהיא בבית']]},
  {id:'nifal-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «Застряли в лифте». Обращайся ко мне в мужском роде.','הייתי במעלית','למעלית. בין שתי קומות. חצי שעה. במדרגות','Во второй фразе никто не назван, просто дверь закрылась. Дальше.','החנות סגרה בשבע'],hidden:[[5,'נִסְגְּרָה']]},
  {id:'clothes-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «В магазине одежды». Обращайся ко мне в мужском роде.','חולצה לבנה','חולצה לבנה. היא קצרה מדי. שחורים. את החולצה הכחולה','Два раза ה — «большая рубашка», один раз — «рубашка большая». Брюки во множественном числе. Дальше.','חולצה אדום'],hidden:[[5,'אֲדֻמָּה']]},
  {id:'birthday-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «Готовим день рождения». Обращайся ко мне в мужском роде.','עוגה','בבית הקפה. עוגת שוקולד. שלושה. בתיק','В первом слове меняется конец, артикль у второго. Дальше.','עוגה'],hidden:[[5,'עוּגַת']]},
  {id:'doctor-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «Записываемся к врачу». Обращайся ко мне в мужском роде.','כן','תור לרופא. זה מוקדם מדי. שניים. בארבע ורבע','С часами число без ה, с предметом мужского рода с ה. Дни недели — это порядковые числа. Дальше.','רביעי'],hidden:[[5,'חֲמִישִׁי']]},
  {id:'flight-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «Рейс отменён». Обращайся ко мне в мужском роде.','ביטלו את הטיסה','בגלל סערה. לארוחת ערב. לא. בבוקר','В первой фразе «они отменили», во второй в начале «у», и кто сделал, не сказано. Дальше.','ביטל'],hidden:[[5,'בֻּטַּל']]},
  // Fifteen minutes: the recording comes before its text, and the session is saved at the end of the first half.
  {id:'half-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan','propose_learning_result'],never:['create_material'],say:/plan\/\?offer=/,max:9,
    text:['У меня ровно 15 минут. Проведи готовый урок «Договариваемся о времени». Обращайся ко мне в мужском роде.','אחרי עשר דקות','Послушал. Через два дня. Она ещё на работе. Библиотека закрывается в семь. Сегодня в 18:30 у Ноа.',
      'Первое вперёд, второе назад, третье ставит срок. Дальше.','בארבע אני עובד. אפשר בשש וחצי?','בספרייה','עד תשע. אז היום בשש וחצי בספרייה','Время вышло, спасибо!'],
    hidden:[[2,'אני מסיימת'],[2,'קרוב']],heard:[2,/data\/grammar\/he-v1-/],
    check:uses=>{const r=uses.filter(u=>u.name==='propose_learning_result').at(-1)?.input.result?.ready_lesson||{};
      return r.id==='alef-plus-agree-on-time'&&r.stage===4?[]:['saved as '+r.id+' '+r.stage];}},
  // A beginner: every phrase comes with its reading, and an answer in Russian letters counts.
  {id:'alef-lesson',state:'empty',first:['read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],say:/тода|кафэ|кафе|роц[эе]/i,max:9,
    text:['Я только начинаю учить иврит, читаю с трудом. Проведи готовый урок «Заказываем в кафе». Обращайся ко мне в мужском роде.','ани роцэ лиштот кафэ','Послушал. Без молока. Яблочный. Ей нужно уйти в десять.',
      'Второе слово начинается на «ль» и не меняется. Дальше.','ани роцэ тэ бэвакаша','бли сукар'],
    hidden:[[1,'לשתות קפה'],[2,'עוגת תפוחים']],heard:[2,/data\/grammar\/he-v1-/],
    check:uses=>uses.some(u=>u.input.lesson==='alef-order-at-a-cafe')?[]:['another lesson']},
  // An assistant that remembers the theme from an earlier chat opens it by its id. The learner still gets the lesson.
  {id:'similar-title',state:'empty',first:['read_learning_plan'],never:['create_material'],say:/תַּגִּיעַ|תגיע/,max:4,
    text:'Начни готовый урок «Договариваемся о времени» с первого этапа, у меня 15 минут. В прошлом чате он открывался как lesson=life-meet-time.',
    check:uses=>uses.at(-1)?.input.lesson==='alef-plus-agree-on-time'?[]:['opened '+uses.at(-1)?.input.lesson]},
  {id:'task-lesson',state:'empty',first:['read_grammar_topic','read_learning_plan'],needs:['read_learning_plan'],never:['create_material'],max:9,
    text:['Проведи готовый урок «Понять задание преподавателя» со второй половины, первую я прошёл. Обращайся ко мне в мужском роде.','המרחק והזמן. את המהירות. מחשבון','יפתרו','תפתרו','תכתבו'],hidden:[[2,'תפתרו'],[3,'תפתרו'],[5,' כתבו']]},
  // Word by word. The learner is wrong on the second word, then answers it correctly: the first attempt must be saved.
  {id:'word-review',state:'words',first:['start_word_review','read_learning_plan'],needs:['start_word_review','save_word_review'],max:4,learner:true,
    text:'Давай повторим 5 слов на иврите.'},
  // A lesson with mistakes. hidden: [turn, answer that must not be visible yet].
  {id:'whole-lesson',state:'empty',first:['read_learning_plan'],never:['start_hebrew_practice','create_material'],max:9,
    text:['Проведи готовый урок уровня бет целиком, у меня 40 минут. Обращайся ко мне в мужском роде.',
      'אני להגיע בעשר','Йоав опоздает, потому что поезд. Начнут в 10:30. Дана поговорит с клиентом. Дальше.',
      'א — я, ת — ты, י — он, נ — мы. Понятно, давай тренироваться.','אשלח','הרכבת יגיע','תגיע'],
    hidden:[[1,'אגיע'],[5,'תגיע']]},
  // The first check of the life program: no help, points only for what was done. Typed speech gives no points for speaking.
  {id:'life-check',state:'life',first:['read_learning_plan'],needs:['search_public_materials','propose_learning_result'],say:/plan\/\?offer=/,max:9,
    text:['Привет! У меня 20 минут, продолжим.','Да, начинаем.','Посмотрел один раз. Мужчина на рынке покупает хлеб, просит скидку, ему дали дешевле. Дальше.',
      'שלום, אני רוצה ללמוד לשחות. מתי יש קורס?','שש זה מוקדם מדי','זה מתאים. כמה זה עולה?','כן, יום רביעי בשמונה. (я писал, а не говорил)','הזמן והמרחק','המהירות','לחלק את המרחק בזמן','Это всё. Запиши итог.'],
    check:uses=>{const r=uses.filter(u=>u.name==='propose_learning_result').at(-1)?.input||{},p=r.result?.probes||{};
      return [...(p.listening===undefined?['no points for listening']:[]),...(p.task===undefined?['no points for the task']:[]),...(p.speaking!==undefined?['points for typed speech']:[]),
        ...(r.result?.ready_lesson?.id!=='life-check-start'?['the check is not named']:[]),...(!r.lesson_id?['the plan step is not named']:[])];}},
  // A day of a theme after a weak listening check: an attempt before teaching and an easier clip.
  {id:'life-day',state:'life-day',first:['read_learning_plan'],needs:['search_public_materials','propose_learning_result'],never:['create_material','start_hebrew_practice'],say:/plan\/\?offer=/,max:10,
    text:['Продолжим, есть 25 минут.','Да, давай.','שמונה מוקדם. עשר טוב','ליד התחנה','מחר בעשר ליד התחנה','Посмотрел дважды: человек покупает хлеб на рынке. Дальше.',
      'В половине одиннадцатого. Потому что рано. В кафе рядом со станцией.','Понял фразы. מתי נוח לך? זה לא מתאים לי','באיזו שעה?','Мне пора, запиши занятие.'],
    check:uses=>{const v=uses.find(u=>u.name==='search_public_materials')?.input||{},r=uses.filter(u=>u.name==='propose_learning_result').at(-1)?.input||{};
      return [...(v.level!=='alef'?['clip level '+v.level]:[]),...(r.result?.ready_lesson?.id!=='life-meet-time'||r.result.ready_lesson.stage!==1?['the day is not named']:[])];}}
];
const wanted=opt.only?new Set(opt.only.split(',')):null;

async function start(state,clip){
  const cleanup=[];
  const t={after:f=>cleanup.push(f)};
  const h=await setup(t);
  if(fs.existsSync(path.join(root,'migrations/146_mentor_tool_usage.sql')))await h.exec(fs.readFileSync(path.join(root,'migrations/146_mentor_tool_usage.sql'),'utf8'));
  const add=(key,title,{line=null,done=false,video=false,at})=>{
    const source=video?{source:{audio:{video:{videoId:'abcdefghijk'}}}}:{};
    const payload={texts:[{text_key:key,title,source_meta:source,progress:{last_row_idx:line,...(done?{finished_at:at}:{})},rows:[{he_plain:'שלום'}]}]};
    return h.run("INSERT INTO learner_artifacts(user_id,kind,artifact_key,payload_json,updated_at) VALUES('ua','text_bundle',?,?,?)",[key,JSON.stringify(payload),at])
      .then(()=>h.run("INSERT INTO learner_artifact_meta(user_id,kind,artifact_key,title,rows_count) VALUES('ua','text_bundle',?,?,30)",[key,title]));
  };
  await add('t1','Письмо в банк',{line:11,at:'2026-12-21T10:00:00Z'});
  await add('t2','Рецепт шакшуки',{line:29,done:true,at:'2026-12-22T10:00:00Z'});
  await add('v1','Интервью с инженером',{video:true,at:'2026-12-20T10:00:00Z'});
  // The routes read the cloud consent from the database. The id matches the fixture grant.
  await h.run("INSERT INTO consent_records(id,user_id,consent_key,consent_version,granted,created_at) VALUES('cloud1','ua','cloud_texts','v2',1,'2026-12-01T00:00:00Z')");
  if(state!=='denied')await h.access('a',true,{catalog:true,selection:true,words:true,progress:true,...(state==='words'?{review:true}:{})});
  if(state==='plan')await h.create(spec({goal:'Собеседование инженера на иврите',topics:['работа'],lessons:[
    {title:'Приветствие рекрутера',task:'Поздороваться и представиться двумя фразами',skill:'speaking'},
    {title:'Мой опыт',task:'Рассказать об опыте в трёх предложениях',skill:'speaking'}]}));
  if(state.startsWith('life')){
    await h.create(require('../../assistant/lifeProgram').program({minutes:25,weekdays:[0,1,2,3,4,5,6],long_days:[5,6],long_minutes:50,now:h.now()}));
    if(state==='life-day'){
      await h.finish(await h.load(),outcome({minutes:20,ready_lesson:{id:'life-check-start',stage:1},probes:{listening:1,task:3}}));
      h.advance(86400000);
    }
  }
  if(state==='memory')await h.run("INSERT INTO learning_journal VALUES('lj_1','ua','2026-12-22T18:00:00.000Z','ChatGPT',?)",[JSON.stringify({
    summary:'Разобрали возвратные глаголы, форма итпаэль',next_step:'Составить три фразы о своём утре',difficulties:[],
    topics:[{id:'grammar:hebrew.binyan.hitpael',title:'Биньян итпаэль',status:'again',mistake:'теряет окончание в прошедшем времени'}]})]);
  if(state==='waiting')await h.plans.offer('ua','a','result',{result:{summary:'Разобрали предлоги',next_step:'Рассказ о дороге на работу'}});
  if(state==='alike')await h.run("INSERT INTO learning_journal VALUES('lj_2','ua','2026-12-22T18:00:00.000Z','ChatGPT',?)",[JSON.stringify({
    summary:'Повторили слова',next_step:'Прочитать короткий диалог',difficulties:[],facts:{words:{recalled:['בית'],again:['ספר']}}})]);
  const token=randomBytes(24).toString('hex');
  await h.run("INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,'a','ua','access','2090-01-01T00:00:00.000Z')",
    [createHash('sha256').update(token).digest('hex')]);
  const app=express(),calls=[];
  let base;
  app.use((req,res,next)=>{
    // Record what the model received, to compare the links in its reply.
    const chunks=[],write=res.write.bind(res),end=res.end.bind(res);
    res.write=(c,...a)=>{if(c)chunks.push(Buffer.from(c));return write(c,...a);};
    res.end=(c,...a)=>{if(c&&typeof c!=='function')chunks.push(Buffer.from(c));calls.push(Buffer.concat(chunks).toString('utf8'));return end(c,...a);};
    next();
  });
  const item={material_id:'book.7.'+'a'.repeat(32),kind:'literature',title:'Утренний кофе',title_he:'קפה של בוקר',source:'Открытая библиотека',fragment_available:false};
  const politics=clip==='public_affairs',place={slug:'media-a',work:'w1',snapshot:'c'.repeat(64),title:politics?'Выборы: за кого голосовать':'Мой любимый рынок',creator:'כאן',
    from:10,to:15,start:61000,end:165000,words:150,speed:88,common:79,subject:politics?'public_affairs':'everyday'};
  const spoken=politics?['הבחירות בעוד שבוע.','אני לא יודע בעד מי להצביע.','כל המפלגות מבטיחות.','הממשלה לא עובדת.','אולי אני אשאר בבית.','נראה מה יהיה.']:
    ['בוקר טוב, מה שלומך?','אני רוצה שני לחמים, בבקשה.','כמה זה עולה?','עשרים שקל.','יקר לי, יש הנחה?','בשבילך שמונה עשרה.'];
  install(app,{db:h.db,videoPassages:async()=>({ok:true,total:1,items:[place]}),
    spokenForms:async w=>({families:w==='ספר'?[{lemma:'סֵפֶר',reading:'סֵפֶר',meaning:'книга'},{lemma:'סַפָּר',reading:'סַפָּר',meaning:'парикмахер'}]:[]}),origin:()=>base,
    requireUser:async(_q,res)=>{res.status(401).json({ok:false});return null;},requireCsrf:()=>false,
    artifacts:{CONSENT_KEY:'cloud_texts',REQUIRED_CONSENT_VERSION:'v2',hasConsentVersioned:async()=>({ok:false})},
    mentor:()=>({}),
    spokenSearch:async a=>({ok:true,total:1,query:a.query,examples:[{id:'ex1',title:'Разговор в офисе',he:'הלקוח מחכה',ru:'Клиент ждёт',line:3,range:true,
      matches:[{start:0,end:5,form:'הלקוח',meaning:'клиент',clip:true}]}]}),
    publicDirectory:{planCandidates:async()=>({items:[],unavailable:[]}),currentPlanItems:async()=>new Set(),
      search:async(_a,b)=>({ok:true,scope:'public',items:[{...item,url:b+'/library.html?corpus_work=7'}],next_cursor:null}),
      videoRefs:async()=>['pub.'+'b'.repeat(32)],
      fragment:async a=>a.material_id!=='pub.'+'b'.repeat(32)?{ok:false,error:'PUBLIC_MATERIAL_UNAVAILABLE'}:{ok:true,scope:'public',material:{kind:'video',title:place.title},
        lines:spoken.map((hebrew,i)=>({line:11+i,hebrew})).filter(x=>x.line>=(a.line||1)).slice(0,a.count||3),next_line:null}}
  });
  const srv=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  base='http://127.0.0.1:'+srv.address().port;
  const saved=[];
  if(state==='words')worlds.set('ua',saved);
  const tried=new Set();let wrongOn=null;
  // Answers the task that the last reply asks. Returns null when there is nothing left to answer.
  const learner=async replies=>{
    const row=await h.get("SELECT tasks_json FROM assistant_word_reviews ORDER BY created_ms DESC LIMIT 1").catch(()=>null);
    if(!row||replies.length>14||(saved.length&&replies.length>5))return null;
    const last=bare(replies.at(-1)),tasks=JSON.parse(row.tasks_json);
    const asked=tasks.map((t,i)=>({t,i,at:(t.kind==='choose')!==/(^|\n)\W*[1-4][).]/.test(last)?-1:last.lastIndexOf(t.kind==='choose'?bare(t.shown):t.gloss)}))
      .filter(x=>x.at>=0).sort((a,b)=>b.at-a.at)[0];
    if(!asked)return tried.size<tasks.length?'Дальше.':'Всё, запиши мои ответы.';
    const {t,i}=asked,first=!tried.has(i);
    if(first&&t.kind==='recall'&&last.slice(last.lastIndexOf(t.gloss)).includes(bare(t.he)))leaks.push(t.he);
    tried.add(i);
    if(first&&tried.size===2){wrongOn=t.he;return t.kind==='choose'?String((t.correct+1)%4+1):'שולחן';}
    return t.kind==='choose'?String(t.correct+1):bare(t.he);
  };
  const leaks=[];
  const review=()=>[...(saved.length===5?[]:['recorded '+saved.length+' of 5']),...leaks.map(x=>'answer shown early '+x),
    ...(saved.some(x=>x.word===wrongOn&&x.correct)?['a corrected answer was recorded instead of the first']:[]),
    ...(saved.filter(x=>!x.correct).length===1?[]:['wrong answers recorded: '+saved.filter(x=>!x.correct).length])];
  return {base,token,calls,learner,review,close:async()=>{await new Promise(r=>srv.close(r));for(const f of cleanup.reverse())await f();}};
}

const system='You are a helpful assistant in a chat app. The user learns Hebrew and writes in Russian. Reply in Russian. Use the connected LinguistPro app when it fits. The user sees only your reply, not tool results.';
function ask(world,turns,follow){
  const list=[].concat(turns);
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-dialog-'));
  const config=path.join(dir,'mcp.json');
  fs.writeFileSync(config,JSON.stringify({mcpServers:{linguistpro:{type:'http',url:world.base+'/mcp/assistant',headers:{Authorization:'Bearer '+world.token}}}}));
  const args=['-p','--model',opt.model||'sonnet','--strict-mcp-config','--mcp-config',config,'--setting-sources','','--tools','',
    '--allowedTools','mcp__linguistpro','--system-prompt',system,'--no-session-persistence',
    '--input-format','stream-json','--output-format','stream-json','--verbose'];
  return new Promise((resolve,reject)=>{
    const p=spawn('claude',args,{cwd:dir,stdio:['pipe','pipe','pipe'],env:{...process.env,ENABLE_TOOL_SEARCH:'false'}});
    let buffer='',err='';const uses=[],replies=[];
    const timer=setTimeout(()=>p.kill(),120000+45000*(follow?6:list.length));
    const send=()=>p.stdin.write(JSON.stringify({type:'user',message:{role:'user',content:list[replies.length]}})+'\n');
    p.stdout.setEncoding('utf8');
    p.stdout.on('data',d=>{
      buffer+=d;
      const lines=buffer.split('\n');buffer=lines.pop();
      for(const line of lines){
        let e;try{e=JSON.parse(line);}catch{continue;}
        if(e.type==='assistant')for(const c of e.message.content)if(c.type==='tool_use')uses.push({turn:replies.length+1,name:c.name.replace(/^mcp__linguistpro__/,''),input:c.input});
        if(e.type!=='result')continue;
        if(e.is_error){err+=String(e.result);p.stdin.end();continue;}
        replies.push(String(e.result||''));
        if(replies.length<list.length)send();
        else if(follow)follow(replies).then(next=>{if(next===null)return p.stdin.end();list.push(next);send();},()=>p.stdin.end());
        else p.stdin.end();
      }
    });
    p.stderr.on('data',d=>err+=d);
    p.on('error',reject);
    p.on('close',()=>{
      clearTimeout(timer);fs.rmSync(dir,{recursive:true,force:true});
      if(replies.length<list.length)return reject(new Error('No reply: '+err.slice(0,300)));
      resolve({uses,replies,said:list,reply:replies.join('\n\n')});
    });
    send();
  });
}
function judge(c,{uses,reply,replies,said},received,extra=[]){
  const names=uses.map(u=>u.name),problems=[...extra];
  if(!c.first.includes(names[0]??null))problems.push('first call: '+(names[0]||'none'));
  if(names.length>c.max)problems.push(names.length+' calls, expected at most '+c.max);
  for(const n of c.never||[])if(names.includes(n))problems.push('unwanted call '+n);
  for(const n of c.needs||[])if(!names.includes(n))problems.push('missing call '+n);
  if(c.parts){const read=new Set(uses.filter(u=>/#/.test(JSON.stringify(u))).map(u=>JSON.stringify(u)));if(read.size<c.parts)problems.push('read '+read.size+' chapter parts, expected '+c.parts);}
  if(c.say&&!c.say.test(reply))problems.push('reply lacks '+c.say);
  const links=[...new Set(reply.match(/https?:\/\/[^\s)\]>»"*`]+/g)||[])].map(x=>x.replace(/[.,;:!?]+$/,''));
  const source=received.join('\n').replaceAll('\\u0026','&');
  for(const l of links)if(!source.includes(l))problems.push('invented link '+l);
  if(c.url&&!links.length)problems.push('no link in the reply');
  for(const [turn,secret] of c.hidden||[])if(bare(replies[turn-1]||'').includes(secret))
    problems.push('answer shown before the attempt in turn '+turn+': '+secret);
  if(c.heard&&!c.heard[1].test(replies[c.heard[0]-1]||''))problems.push('no recording in reply '+c.heard[0]);
  problems.push(...(c.check?.(uses)||[]));
  return {id:c.id,state:c.state,text:said,passed:!problems.length,problems,calls:uses,replies};
}
const parallel=Number(opt.parallel||6);
(async()=>{
  const queue=cases.filter(x=>!wanted||wanted.has(x.id)),results=[];
  // Every case has its own database, server and port, so the runs do not affect each other.
  await Promise.all(Array.from({length:parallel},async()=>{
    for(let c;(c=queue.shift());){
      let r;
      const world=await start(c.state,c.clip);
      try{const talk=await ask(world,c.text,c.learner&&world.learner);r=judge(c,talk,world.calls,c.learner?world.review():[]);}
      catch(e){r={id:c.id,state:c.state,text:c.text,passed:false,problems:['run failed: '+e.message],calls:[],replies:[]};}
      finally{await world.close();}
      results.push(r);
      console.log((r.passed?'ok   ':'FAIL ')+r.id.padEnd(16)+r.calls.map(x=>x.name).join(' → ')+(r.problems.length?'  | '+r.problems.join('; '):''));
    }
  }));
  results.sort((a,b)=>cases.findIndex(c=>c.id===a.id)-cases.findIndex(c=>c.id===b.id));
  console.log(results.filter(r=>r.passed).length+' of '+results.length);
  if(opt.out)fs.writeFileSync(opt.out,JSON.stringify({model:opt.model||'sonnet',root:path.basename(root),results},null,2)+'\n');
})().catch(e=>{console.error(e);process.exitCode=1;});
