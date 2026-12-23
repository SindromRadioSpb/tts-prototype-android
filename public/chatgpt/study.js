(() => {
  'use strict';
  const languages = ['ru','en','he'];
  const params = new URLSearchParams(location.search);
  let saved;
  try { saved = localStorage.getItem('app.locale'); } catch {}
  const lang = [params.get('lang'),saved,navigator.language.split('-')[0],'ru'].find(l => languages.includes(l));
  const pick = list => list[languages.indexOf(lang)];
  const byId = id => document.getElementById(id);
  const labels = {
    title:['Иврит с ChatGPT','Hebrew with ChatGPT','עברית עם ChatGPT'],
    lead:['Начните с заказа в кафе. Разберите фразу по словам, а затем попросите ChatGPT сыграть роль бариста.','Start with a café order. Explore the words, then ask ChatGPT to play the barista.','מתחילים בהזמנה בבית קפה. בוחרים מילה כדי להבין אותה ואז מבקשים מ־ChatGPT לשחק את תפקיד הבריסטה.'],
    connect:['Подключить в ChatGPT','Connect in ChatGPT','חיבור ב־ChatGPT'],
    more:['Выбрать пример ↓','Try an example ↓','בחירת דוגמה ↓'],
    resume:['Продолжить по плану','Resume my plan','המשך לפי התוכנית'],
    guideLink:['Возможности плагина','What the plugin can do','מה אפשר לעשות עם התוסף'],
    technical:['Показать названия инструментов','Show tool identifiers','הצגת שמות הכלים'],
    purpose:['Что вы хотите сделать?','What would you like to do?','מה תרצו לעשות?'],
    duration:['Время на занятие','Study time','זמן ללימוד'],
    load:['Нагрузка','Difficulty','רמת קושי'],
    scope:['Где искать','Where to look','היכן לחפש'],
    hint:['Нажмите на слово, чтобы увидеть перевод','Select a word to see what it means','לחצו על מילה כדי לראות את פירושה'],
    line:['Можно кофе без сахара?','Could I have coffee without sugar?','אפשר קפה בלי סוכר?'],
    sources:['Выберите пример, скопируйте запрос и вставьте его в ChatGPT.','Choose an example, copy the prompt and paste it into ChatGPT.','בחרו דוגמה, העתיקו את הבקשה והדביקו אותה בשיחה עם ChatGPT.'],
    access:['Настроить доступ наставника','Manage mentor access','בחירת הרשאות לעוזר'],
    reset:['Вернуть пример','Restore example','שחזור הדוגמה'],
    message:['Сообщение','Message','הודעה'],
    subtitle:['Реплика из видео','Line from the video','משפט מהסרטון'],
    choose:['Что хотите попробовать?','What would you like to try?','מה תרצו לנסות?'],
    copy:['Скопировать запрос','Copy prompt','העתקת הבקשה'],
    copied:['Скопировано. Вставьте в чат с Learn Hebrew with Kolosei.com.','Copied. Paste into a chat with Learn Hebrew with Kolosei.com.','הבקשה הועתקה. הדביקו אותה בשיחה עם Learn Hebrew with Kolosei.com.'],
    select:['Скопируйте выделенный текст вручную.','Copy the selected text manually.','העתיקו את הטקסט המסומן.'],
    how:['Как начать','Getting started','איך מתחילים'],
    one:['Скопируйте запрос. Откройте Learn Hebrew with Kolosei.com в ChatGPT и нажмите «Подключить».','Copy a prompt. Open Learn Hebrew with Kolosei.com in ChatGPT and select Connect.','העתיקו בקשה. פתחו את Learn Hebrew with Kolosei.com ב־ChatGPT ובחרו בחיבור.'],
    two:['Войдите в LinguistPro через Google. Проверьте аккаунт и разрешите доступ, если согласны с условиями.','Sign in to LinguistPro with Google. Check your account and review what you are sharing before allowing access.','היכנסו ל־LinguistPro דרך Google. בדקו את החשבון ואת ההרשאות לפני מתן גישה.'],
    three:['Выберите подключённый плагин в чате и вставьте запрос. Для урока по фото приложите снимок. План и итоги утверждайте по ссылке на сайте.','Choose the connected plugin in chat and paste the prompt. Attach the picture for a photo lesson. Follow the link to review plans and lesson summaries on the site.','בחרו בתוסף המחובר בשיחה והדביקו את הבקשה. לשיעור מתמונה צרפו צילום. פתחו את הקישור כדי לאשר תוכניות וסיכומים באתר.'],
    open:['Открыть плагин в ChatGPT','Open plugin in ChatGPT','פתיחת התוסף ב־ChatGPT'],
    privacy:['Для примеров на этой странице вход не нужен. Личные уроки требуют облачного хранения. Перед отправкой фото скройте имена и личные данные.','You can try these examples without signing in. Private lessons require cloud storage. Hide personal details before sharing a photo.','הדוגמאות כאן זמינות ללא כניסה. שיעורים אישיים דורשים אחסון בענן. הסתירו פרטים אישיים לפני שיתוף צילום.'],
    account:['Мой ИИ-ассистент','My AI assistant','העוזר שלי'],
    policy:['Конфиденциальность','Privacy','פרטיות'],help:['Помощь','Support','עזרה']
  };
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  byId('topics').setAttribute('aria-label',pick(labels.choose));
  document.title = pick(labels.title) + ' · LinguistPro';
  document.querySelector('meta[name=description]').content = pick([
    'Изучение иврита с ChatGPT и LinguistPro. Плагин Learn Hebrew with Kolosei.com поможет составить учебный план, подобрать тексты и видео и продолжить с места остановки.',
    'Learn Hebrew with Kolosei.com in ChatGPT. Make a study plan, choose texts and videos, and resume where you left off with LinguistPro.',
    'לימוד עברית עם Learn Hebrew with Kolosei.com ב־ChatGPT. תכננו שיעורים, בחרו טקסטים וסרטונים והמשיכו מאותה נקודה עם LinguistPro.'
  ]);
  document.querySelector('nav a[lang="'+lang+'"]').setAttribute('aria-current','page');
  byId('resume').href='?lang='+lang+'&plan=resume#examples';
  document.querySelectorAll('[data-t]').forEach(el => el.textContent = pick(labels[el.dataset.t]));
  const words = [
    [['эфша́р','efshár','efshár'], ['можно','may I have','האם ניתן']],
    [['кафэ́','kafé','kafé'], ['кофе','coffee','משקה קפה']],
    [['бли','bli','bli'], ['без','without','ללא']],
    [['сука́р','sukár','sukár'], ['сахар','sugar','חומר להמתקה']]
  ];
  const buttons = document.querySelectorAll('.sentence button');
  function showWord(index) {
    buttons.forEach((el,i) => el.setAttribute('aria-pressed', String(i === index)));
    byId('word').textContent = pick(words[index][0]);
    byId('meaning').textContent = pick(words[index][1]);
  }
  buttons.forEach((el,i) => el.onclick = () => showWord(i));
  showWord(2);

  // Each example has a title, a sample outcome, a ready prompt and a next step.
  const topics = [
    ['/together/without/2#reply',
      ['Диалог','Теперь закажите чай. Бариста спросит, сколько сахара добавить. Попробуйте ответить בלי סוכר, בבקשה — «Без сахара, пожалуйста».','Давай закажем чай в кафе на иврите. Ты бариста. Задавай по одному вопросу и объясняй ошибки по-русски.','Открыть роль гостя'],
      ['Conversation','Now order tea. The barista asks how much sugar to add. Try בלי סוכר, בבקשה — “No sugar, please.”','Practise ordering tea in Hebrew. Play the barista, ask one question at a time and explain mistakes in English.','Open the guest role'],
      ['שיחה','הבריסטה שואל כמה סוכר לשים. נסו לענות ״בלי סוכר, בבקשה״.','נתרגל הזמנת תה בעברית. שחק את הבריסטה, שאל שאלה אחת בכל פעם והסבר טעויות ברוסית.','פתיחת תפקיד האורח']],
    ['/review/sample-photo.png',
      ['Фото','הַסִּפְרִיָּה נִפְתַּחַת — «Библиотека открывается». В уроке можно посмотреть перевод каждого слова.','Сделай из текста на фото личный урок с огласовками, произношением русскими буквами и переводом каждого слова. Дай ссылку.','Открыть фото для пробы'],
      ['Photo','הַסִּפְרִיָּה נִפְתַּחַת means “The library opens.” Look up each word in your lesson.','Turn the attached Hebrew photo into a private lesson with niqqud, pronunciation and English word meanings. Give me the link.','Open sample photo'],
      ['תמונה','הַסִּפְרִיָּה נִפְתַּחַת — אפשר לראות ניקוד, תעתיק ותרגום של כל מילה.','צור מהתמונה שיעור אישי עם ניקוד, תעתיק ותרגום של כל מילה לרוסית. שלח קישור.','פתיחת תמונה לדוגמה']],
    ['/review/sample-photo.png',
      ['Пособие','Глава «В библиотеке» может содержать исходную страницу, разбор текста и словарь выражений.','Собери из приложенной страницы личную главу «В библиотеке». Сохрани иллюстрацию, добавь перевод и словарь. Дай ссылку.','Открыть образец страницы'],
      ['Study guide','A chapter about the library can include the source page, a translation and a glossary.','Make a private chapter called At the library from the attached page. Keep the page image and add a translation and glossary.','Open the sample page'],
      ['מדריך','פרק על הספרייה יכול לכלול את העמוד המקורי, תרגום ומילון ביטויים.','צור מהעמוד המצורף פרק אישי בשם ״בספרייה״. שמור את התמונה והוסף תרגום ומילון.','פתיחת עמוד לדוגמה']],
    ['/plan/?lang='+lang,
      ["План занятий","Сохраните цель в «Моём учебном плане». После утверждения программы можно продолжать обучение в новом чате.","Посмотри мой учебный план в LinguistPro. Если цели ещё нет, спроси о ней, моём уровне и времени. Предложи одну тему для трёх занятий от простого к сложному. Подбери открытые тексты и видео, а с моего разрешения также личные материалы. Если подходящих личных материалов нет, используй открытые. Учти знакомые слова и прогресс, если я их открыл. Дай ссылку на черновик плана. Дождись моего подтверждения.","Открыть мой учебный план"],
      ["Study plan","Save your goal in My learning plan. Once approved, you can resume your program in a new chat.","Check my learning plan in LinguistPro. If I have no goal yet, ask about my goal, level and available time. Suggest one theme for three lessons, from easy to more challenging. Choose public texts and videos and, with my permission, my personal materials. If no personal lessons fit, use public resources. Consider familiar words and progress when shared. Give me a draft plan link. Wait for my confirmation.","Open my learning plan"],
      ["תוכנית לימוד","שמרו יעד בתוכנית הלימודים שלי. אחרי אישור התוכנית אפשר להמשיך בשיחה חדשה.","בדוק את תוכנית הלימודים שלי ב־LinguistPro. אם אין עדיין יעד, שאל על היעד, הרמה והזמן שלי. הצע נושא אחד לשלושה שיעורים מהקל לקשה. בחר טקסטים וסרטונים ציבוריים ובאישורי גם חומרים אישיים. כשאין חומרים אישיים מתאימים, השתמש בחומרים ציבוריים. התחשב במילים המוכרות ובהתקדמות אם שיתפתי אותן. שלח קישור לטיוטת התוכנית. חכה לאישור שלי.","פתיחת תוכנית הלימודים שלי"]],
    ['/library.html?corpus_work=194&public_snapshot=054740067952d1457039428d822f32047e7b032f83e25b839250f4b1850b3cf8',
      ['Открытые тексты','«Цветочный горшок» Бялика. Начните с названия עציץ פרחים и разберите две строки вместе.','Найди в LinguistPro стихотворение Бялика «עציץ פרחים». Дай ссылку и помоги понять первые две строки по-русски.','Открыть стихотворение'],
      ['Public texts','Start with the title of Bialik’s poem עציץ פרחים (A Flowerpot) and read two lines together.','Find Bialik’s poem עציץ פרחים in LinguistPro. Link to it and explain the first two lines in English.','Open the poem'],
      ['טקסטים ציבוריים','קראו את שתי השורות הראשונות של ״עציץ פרחים״ מאת חיים נחמן ביאליק.','מצא את ״עציץ פרחים״ של ביאליק ב־LinguistPro, שלח קישור והסבר את שתי השורות הראשונות ברוסית.','פתיחת השיר']],
    ['/?studio=materials&study=text',
      ['Мои тексты','Это ваши материалы без видео в Студии. Выберите текст из каталога или попросите ChatGPT найти его для вас.','', 'Выбрать текст в Студии'],
      ['My texts','Your Studio materials without video. Choose one yourself or ask ChatGPT to find it.','','Choose a text in Studio'],
      ['הטקסטים שלי','החומרים שלכם בסטודיו ללא וידאו. בחרו טקסט או בקשו מ־ChatGPT למצוא אחד.','','בחירת טקסט בסטודיו']],
    ['/speaking.html#q=עכשיו',
      ['Открытые видео','עכשיו значит «сейчас». Послушайте слово в отрывке и ответьте на вопрос מה אתה עושה עכשיו?','Найди примеры слова עכשיו в видео LinguistPro. Подготовь диалог с тремя вопросами и пришли ссылку на упражнение.','Послушать примеры'],
      ['Public videos','עכשיו means “now”. Listen for it in a clip and answer מה אתה עושה עכשיו?','Find examples of עכשיו in Hebrew videos in LinguistPro. Give me a speaking exercise link with three questions.','Hear examples'],
      ['סרטונים ציבוריים','הקשיבו למילה ״עכשיו״ בסרטון וענו לשאלה ״מה אתה עושה עכשיו?״','מצא דוגמאות למילה עכשיו בסרטונים ב־LinguistPro ושלח קישור לתרגיל שיחה עם שלוש שאלות.','האזנה לדוגמאות']],
    ['/?studio=materials&study=video',
      ['Мои видео','Это ваши материалы с видео в Студии, в том числе уроки с YouTube. Выберите видео или попросите ChatGPT подобрать его.','','Выбрать видео в Студии'],
      ['My videos','Your Studio materials with video, including YouTube lessons. Choose one or ask ChatGPT for a suggestion.','','Choose a video in Studio'],
      ['הסרטונים שלי','חומרי הסטודיו שלכם עם וידאו, כולל שיעורי YouTube. בחרו סרטון או בקשו המלצה מ־ChatGPT.','','בחירת סרטון בסטודיו']]
  ];
  const R=window.StudyRequests, t=R.t;
  const planIndex=topics.findIndex(([url])=>url.startsWith('/plan/'));
  const planActions={
    create:['Составить план','Make a plan','יצירת תוכנית'],
    resume:labels.resume,
    find:['Подобрать материал','Find study material','התאמת חומר לימוד'],
    finish:['Подвести итог занятия','Review a session','סיכום שיעור']
  };
  const modes={
    comfort:['Комфортное чтение','Comfortable reading','קריאה נינוחה'],
    balanced:['Оптимальная нагрузка','Balanced practice','עומס מאוזן'],
    challenge:['Вызов','Challenge','אתגר']
  };
  const sources={
    public:['Открытые материалы','Public materials','חומרים ציבוריים'],
    personal:['Только мои материалы','My materials only','רק החומרים שלי'],
    all:['Открытые и мои материалы','Public and personal materials','חומרים ציבוריים ואישיים']
  };
  function options(id, entries) {
    for(const [key,names] of Object.entries(entries))byId(id).add(new Option(pick(names),key));
  }
  options('planAction',planActions);
  options('planMode',modes);
  options('planScope',sources);
  byId('planMode').value='balanced';
  for(const n of [5,10,15,20,30,45,60,90])byId('planMinutes').add(new Option(n+t(' мин',' min',' דקות'),String(n)));
  byId('planMinutes').value='20';
  const planAccess=t('Если для этого нужен доступ, дай ссылку на настройки.','If you need access, link me to the settings.','אם נדרשת הרשאה, שלח קישור להגדרות.');
  function updatePlan(){
    const task=byId('planAction').value;
    const minutes=byId('planMinutes').value;
    const scope=pick(sources[byId('planScope').value]),mode=pick(modes[byId('planMode').value]);
    const [,result,first]=pick(topics[planIndex].slice(1));
    let intro=result, prompt=first;
    byId('planPace').hidden=!['resume','find'].includes(task);
    byId('loadChoice').hidden=byId('scopeChoice').hidden=task!=='find';
    if(task==='resume'){
      intro=t('В новом чате наставник увидит ваш активный план, сохранённое место и подтверждённые итоги, если вы разрешили доступ.','With your permission, a new chat can pick up your active plan, saved place and confirmed results.','באישורכם אפשר להמשיך בשיחה חדשה לפי התוכנית הפעילה, נקודת העצירה והתוצאות שאישרתם.');
      prompt=t('Продолжим обучение. Посмотри мой активный план в LinguistPro, последнее подтверждённое занятие и место остановки. Сегодня у меня '+minutes+' мин. Предложи следующий шаг. Если плана нет, спроси о моей цели.',
        'Let’s continue. Check my active LinguistPro plan, last confirmed session and saved place. I have '+minutes+' minutes today. Suggest the next step. If there is no plan, ask about my goal.',
        'נמשיך ללמוד. בדוק את התוכנית הפעילה שלי ב־LinguistPro, את השיעור האחרון שאישרתי ואת נקודת העצירה. יש לי היום '+minutes+' דקות. הצע את הצעד הבא. אם אין תוכנית, שאל על המטרה שלי.');
    }else if(task==='find'){
      intro=t('Выберите время и нагрузку. Для подбора по своим материалам разрешите доступ к каталогу. Знакомые слова и прогресс открываются отдельно.',
        'Choose a duration and difficulty. Share your catalog to include personal items. Word knowledge and progress have separate permissions.',
        'בחרו זמן ורמת קושי. לשימוש בחומרים אישיים שתפו את הקטלוג. למילים מוכרות ולהתקדמות יש הרשאות נפרדות.');
      prompt=t('У меня '+minutes+' минут. Подбери материал по цели моего плана в LinguistPro в режиме «'+mode+'». Используй '+scope.toLowerCase()+'. Объясни выбор. Если данные о знакомых словах неполные, не выводи процент. Подожди, пока я выберу материал.',
        'I have '+minutes+' minutes. Suggest material for my LinguistPro goal using “'+mode+'”. Limit the search to “'+scope+'”. Explain your suggestion. With incomplete vocabulary data, omit percentages. Wait for my choice.',
        'התאם חומר למטרה שלי ב־LinguistPro לתרגול של '+minutes+' דקות. רמת הקושי היא ״'+mode+'״. המקורות שבחרתי הם ״'+scope+'״. הסבר את ההמלצה. אם חסרים נתוני מילים, אל תציג אחוזים. חכה לבחירתי.');
    }else if(task==='finish'){
      intro=t('Попросите об этом в конце занятия. Проверьте итог на сайте. Занятие завершится после вашего подтверждения.','Ask at the end of the session. Review the result on the site. Only your confirmation completes the session.','בקשו זאת בסוף השיעור. בדקו את הסיכום באתר. השיעור יסתיים רק לאחר אישורכם.');
      prompt=t('Помоги подвести итог занятия по моему активному плану в LinguistPro. Спроси, сколько времени я занимался, что получилось и насколько было сложно. Предложи, что повторить. Дай ссылку для подтверждения итога на сайте.',
        'Help me review my session in the active LinguistPro plan. Ask how long I studied, what went well and how difficult it was. Suggest what to review. Link me to the site to confirm the result.',
        'עזור לי לסכם את השיעור בתוכנית הפעילה שלי ב־LinguistPro. שאל כמה זמן למדתי, מה הצלחתי לעשות ומה הייתה רמת הקושי. הצע על מה לחזור ושלח קישור לאישור הסיכום באתר.');
    }
    byId('result').textContent=intro;
    byId('request').textContent=prompt+' '+planAccess;
  }
  function renderTools(){
    const catalog=window.LinguistProDirectory;
    if(!catalog){byId('guideLink').hidden=true;return;}
    const count=catalog.groups.reduce((n,g)=>n+g.tools.length,0);
    byId('release').textContent=catalog.version;
    byId('guideIntro').textContent=t('В плагине '+count+' инструментов. Попросите о помощи своими словами. ChatGPT сам выберет нужное действие.','The plugin has '+count+' tools. Ask in your own words and ChatGPT will choose the right one.','בתוסף '+count+' כלים. כתבו מה אתם רוצים לעשות ו־ChatGPT יבחר את הכלי המתאים.');
    for(const group of catalog.groups){
      const section=document.createElement('details'),summary=document.createElement('summary');
      const note=document.createElement('p'), list=document.createElement('ul');
      summary.textContent=pick(group.title);
      note.textContent=pick(group.note);
      for(const [id,...names] of group.tools){
        const row=document.createElement('li'),code=document.createElement('code');
        code.dir='ltr';code.textContent=id;
        row.append(pick(names),code);list.append(row);
      }
      section.append(summary,note,list);byId('groups').append(section);
    }
    const toggle=()=>byId('groups').classList.toggle('with-names',byId('technical').checked);
    byId('technical').onchange=toggle;toggle();
    byId('tools').hidden=false;
  }
  renderTools();
  const controls=['action','query','level','phrase'];
  const drafts=new Map();
  let current;
  const value=id=>byId(id).value;
  const action=byId('action');
  R.options(action,Object.keys(R.actions));
  byId('actionTitle').textContent=t('Что сделать?','What would you like to do?','מה לעשות?');
  byId('searchTitle').textContent=R.lookup();
  byId('levelTitle').textContent=t('Уровень иврита','Hebrew level','רמת עברית');
  byId('level').replaceChildren(...t(['Алеф','Алеф плюс','Бет','Гимел','Далет'],['Alef','Alef Plus','Bet','Gimel','Dalet'],['א','א פלוס','ב','ג','ד']).map(x=>new Option(x,x)));
  byId('attach').textContent=t('Вставьте отрывок здесь или приложите материал в чате. Проверьте текст перед отправкой.','Paste an excerpt here or attach your material in chat. Check it before sending.','הדביקו קטע כאן או צרפו את החומר בצ׳אט. בדקו לפני השליחה.');
  byId('try').addEventListener('click',()=>{
    if(!current)return;
    try{
      sessionStorage.removeItem('lp.study.search');
      if(action.value==='find'&&value('query').trim())sessionStorage.setItem('lp.study.search',JSON.stringify({q:value('query').trim(),time:Date.now()}));
    }catch{}
  });
  function changed(){
    byId('manualCopy').hidden=true;
    byId('manualCopy').value='';
    byId('notice').textContent='';
    if(!byId('planOptions').hidden){updatePlan();return;}
    if(!current)return;
    const task=action.value, video=current.endsWith('video'), create=R.creates(task);
    byId('request').hidden=task==='find'&&!value('query').trim();
    byId('criteria').hidden=task!=='find';
    byId('adapt').hidden=!create;
    byId('phraseLabel').textContent=video?t('Субтитры из видео','Video subtitles','כתוביות הסרטון'):t('Ваш текст','Your text','הטקסט שלכם');
    byId('request').textContent=R.prompt({video,task,level:value('level'),query:task==='find'?value('query'):'',source:create?value('phrase'):''});
    byId('try').href=current+'&task='+task+'&lang='+lang+'&level='+byId('level').selectedIndex;
    byId('copy').disabled=task==='find'&&!value('query').trim();
    byId('personalPlan').hidden=create;
    drafts.set(current,controls.map(value));
  }
  for(const id of [...controls,'planAction','planMinutes','planMode','planScope'])byId(id).oninput=changed;
  function choose(index) {
    const [url,...versions] = topics[index];
    const [title,result,prompt,link] = pick(versions);
    current=url.startsWith('/?studio=')?url:null;
    byId('planOptions').hidden=byId('personalPlan').hidden = index!==planIndex;
    byId('ownSource').hidden = !current;
    byId('alternate').hidden=!current;
    byId('copy').disabled=false;
    byId('request').hidden=false;
    byId('try').classList.toggle('studio',!!current);
    if(current){
      const video=current.endsWith('video');
      byId('alternate').href=video?'/mediatheque.html?space=personal':'/library.html#room=mytexts';
      byId('alternate').textContent=video?t('Открыть Медиатеку','Open media library','פתיחת ספריית המדיה'):t('Открыть Читальный зал','Open Reading Room','פתיחת חדר הקריאה');
      const values=drafts.get(current)||['list','',byId('level').options[1].value,''];
      controls.forEach((id,i)=>byId(id).value=values[i]);
    }
    byId('task').textContent = title;
    byId('request').textContent = prompt;
    byId('result').textContent = result;
    byId('try').href = url;
    byId('try').textContent = link;
    changed();
    byId('notice').textContent = '';
    Array.from(byId('topics').children).forEach((button,i) => button.setAttribute('aria-pressed',String(i===index)));
  }
  topics.forEach(([, ...versions],index) => {
    const button = document.createElement('button');
    button.textContent = pick(versions)[0];
    button.onclick = () => choose(index);
    byId('topics').append(button);
  });
  function startPlan(task){
    byId('planAction').value=task;
    choose(planIndex);
  }
  const initial=params.get('plan');
  if(Object.hasOwn(planActions,initial)) startPlan(initial);
  else choose(0);
  byId('resume').onclick=event=>{
    if(event.ctrlKey||event.metaKey||event.shiftKey||event.altKey)return;
    event.preventDefault();
    startPlan('resume');
    byId('planAction').focus({preventScroll:true});
    byId('examples').scrollIntoView({block:'start'});
  };
  const copyText = () => byId('request').textContent;
  byId('copy').onclick = async () => {
    const prompt = copyText();
    try {
      await navigator.clipboard.writeText(prompt);
      if (prompt === copyText()) byId('notice').textContent = pick(labels.copied);
    } catch {
      if (prompt !== copyText()) return;
      const field = byId('manualCopy');
      field.value = prompt;
      field.hidden = false;
      field.focus();
      field.select();
      byId('notice').textContent = pick(labels.select);
    }
  };
})();
