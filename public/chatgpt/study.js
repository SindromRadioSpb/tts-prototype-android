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
    hint:['Нажмите на слово, чтобы увидеть перевод','Select a word to see what it means','לחצו על מילה כדי לראות את פירושה'],
    line:['Можно кофе без сахара?','Could I have coffee without sugar?','אפשר קפה בלי סוכר?'],
    sources:['Выберите пример, скопируйте запрос и вставьте его в ChatGPT.','Choose an example, copy the prompt and paste it into ChatGPT.','בחרו דוגמה, העתיקו את הבקשה והדביקו אותה בשיחה עם ChatGPT.'],
    access:['Настроить доступ наставника','Manage mentor access','בחירת הרשאות לעוזר'],
    reset:['Вернуть пример','Restore example','שחזור הדוגמה'],
    message:['Сообщение','Message','הודעה'],
    subtitle:['Реплика из видео','Line from the video','משפט מהסרטון'],
    choose:['Что хотите попробовать?','What would you like to try?','מה תרצו לנסות?'],
    copy:['Скопировать запрос','Copy prompt','העתקת הבקשה'],
    copied:['Скопировано. Вставьте в чат с LinguistPro.','Copied. Paste into your chat with LinguistPro.','הבקשה הועתקה. הדביקו אותה בשיחה עם LinguistPro.'],
    select:['Скопируйте выделенный текст вручную.','Copy the selected text manually.','העתיקו את הטקסט המסומן.'],
    how:['Как начать','Getting started','איך מתחילים'],
    one:['Скопируйте пример и откройте карточку LinguistPro в ChatGPT. Выберите «Подключить».','Copy a prompt, open LinguistPro in ChatGPT and select Connect.','העתיקו בקשה, פתחו את LinguistPro ב־ChatGPT ובחרו בחיבור.'],
    two:['Войдите в LinguistPro через Google. Проверьте аккаунт и разрешите доступ, если согласны с условиями.','Sign in to LinguistPro with Google. Check your account and review what you are sharing before allowing access.','היכנסו ל־LinguistPro דרך Google. בדקו את החשבון ואת ההרשאות לפני מתן גישה.'],
    three:['В чате выберите LinguistPro и вставьте запрос. Для урока по фото приложите изображение. Готовый урок откройте по ссылке из ответа.','Choose LinguistPro in chat and paste your prompt. Attach the image for a photo lesson. Follow the link in the reply to open a saved lesson.','בחרו ב־LinguistPro בשיחה והדביקו את הבקשה. לשיעור מתמונה צרפו צילום. פתחו את השיעור השמור בקישור שבתשובה.'],
    open:['Открыть плагин в ChatGPT','Open plugin in ChatGPT','פתיחת התוסף ב־ChatGPT'],
    privacy:['Для примеров на этой странице вход не нужен. Личные уроки требуют облачного хранения. Перед отправкой фото скройте имена и личные данные.','You can try these examples without signing in. Private lessons require cloud storage. Hide personal details before sharing a photo.','הדוגמאות כאן זמינות ללא כניסה. שיעורים אישיים דורשים אחסון בענן. הסתירו פרטים אישיים לפני שיתוף צילום.'],
    account:['Мой ИИ-ассистент','My AI assistant','העוזר שלי'],
    policy:['Конфиденциальность','Privacy','פרטיות'],help:['Помощь','Support','עזרה']
  };
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  byId('topics').setAttribute('aria-label',pick(labels.choose));
  document.title = pick(labels.title) + ' · LinguistPro';
  document.querySelector('meta[name=description]').content = pick(labels.lead);
  document.querySelector('nav a[lang="'+lang+'"]').setAttribute('aria-current','page');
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
    ['/practice.html#lesson=can&scene=0&from=chat',
      ['План занятий','Пример темы «В кафе»\n1. Попросить воду.\n2. Заказать чай без сахара.\n3. Уточнить, можно ли заплатить наличными.','Посмотри общедоступные корпуса LinguistPro и доступные тебе личные уроки, включая видеоуроки. Предложи одну тему для трёх занятий от простого к сложному. Для каждого укажи цель и ссылку на материал. Если личных уроков не найдёшь, составь план по открытым материалам. Учти знакомые мне слова и прогресс, если я открыл к ним доступ. Дождись моего подтверждения.','Посмотреть пример первого занятия'],
      ['Study plan','Sample theme — At the café\n1. Ask for water.\n2. Order tea without sugar.\n3. Ask whether you can pay in cash.','Look at public LinguistPro materials and my available personal lessons, including video lessons. Suggest one theme for three lessons, from easy to more challenging. Give a goal and a link to a resource for each lesson. If no personal lessons match, use public materials. Use my known words and progress if I shared them. Wait for my confirmation before starting lessons or creating materials.','Preview the first lesson'],
      ['תוכנית לימוד','דוגמה לנושא ״בבית הקפה״\n1. לבקש מים.\n2. להזמין תה בלי סוכר.\n3. לברר אם אפשר לשלם במזומן.','בדוק את חומרי הלימוד הציבוריים של LinguistPro ואת השיעורים האישיים שזמינים לך, כולל שיעורי וידאו. הצע נושא אחד לשלושה שיעורים מהקל לקשה. לכל שיעור ציין מטרה וקישור לחומר לימוד. אם אין שיעורים אישיים מתאימים, השתמש בחומרים ציבוריים. התחשב במילים שאני מכיר ובהתקדמות אם שיתפתי אותן. חכה לאישור שלי לפני תחילת הלימוד או יצירת חומרים.','תצוגה מקדימה של השיעור הראשון']],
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
  for(const id of controls)byId(id).oninput=changed;
  function choose(index) {
    const [url,...versions] = topics[index];
    const [title,result,prompt,link] = pick(versions);
    current=url.startsWith('/?studio=')?url:null;
    byId('personalPlan').hidden = !url.startsWith('/practice.html#');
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
  choose(0);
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
