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
    ['/library.html?corpus_work=194&public_snapshot=054740067952d1457039428d822f32047e7b032f83e25b839250f4b1850b3cf8',
      ['Чтение','«Цветочный горшок» Бялика. Начните с названия עציץ פרחים и разберите две строки вместе.','Найди в LinguistPro стихотворение Бялика «עציץ פרחים». Дай ссылку и помоги понять первые две строки по-русски.','Открыть стихотворение'],
      ['Reading','Start with the title of Bialik’s poem עציץ פרחים (A Flowerpot) and read two lines together.','Find Bialik’s poem עציץ פרחים in LinguistPro. Link to it and explain the first two lines in English.','Open the poem'],
      ['קריאה','קראו את שתי השורות הראשונות של ״עציץ פרחים״ מאת חיים נחמן ביאליק.','מצא את ״עציץ פרחים״ של ביאליק ב־LinguistPro, שלח קישור והסבר את שתי השורות הראשונות ברוסית.','פתיחת השיר']],
    ['/speaking.html#q=עכשיו',
      ['Видео','עכשיו значит «сейчас». Послушайте слово в отрывке и ответьте на вопрос מה אתה עושה עכשיו?','Найди примеры слова עכשיו в видео LinguistPro. Подготовь диалог с тремя вопросами и пришли ссылку на упражнение.','Послушать примеры'],
      ['Video','עכשיו means “now”. Listen for it in a clip and answer מה אתה עושה עכשיו?','Find examples of עכשיו in Hebrew videos in LinguistPro. Give me a speaking exercise link with three questions.','Hear examples'],
      ['וידאו','הקשיבו למילה ״עכשיו״ בסרטון וענו לשאלה ״מה אתה עושה עכשיו?״','מצא דוגמאות למילה עכשיו בסרטונים ב־LinguistPro ושלח קישור לתרגיל שיחה עם שלוש שאלות.','האזנה לדוגמאות']],
    ['/review/sample-photo.png',
      ['Пособие','Глава «В библиотеке» может содержать исходную страницу, разбор текста и словарь выражений.','Собери из приложенной страницы личную главу «В библиотеке». Сохрани иллюстрацию, добавь перевод и словарь. Дай ссылку.','Открыть образец страницы'],
      ['Study guide','A chapter about the library can include the source page, a translation and a glossary.','Make a private chapter called At the library from the attached page. Keep the page image and add a translation and glossary.','Open the sample page'],
      ['מדריך','פרק על הספרייה יכול לכלול את העמוד המקורי, תרגום ומילון ביטויים.','צור מהעמוד המצורף פרק אישי בשם ״בספרייה״. שמור את התמונה והוסף תרגום ומילון.','פתיחת עמוד לדוגמה']],
    ['/assistant.html',
      ['План занятий','Из доступного ассистенту плейлиста можно выбрать три ролика по возрастанию сложности. План вы подтверждаете на сайте.','Посмотри плейлисты, которыми я поделился в LinguistPro. Предложи три занятия от простого к сложному и дождись подтверждения.','Перейти к ассистенту'],
      ['Study plan','Choose three clips from a playlist shared with the assistant, from easy to harder. Confirm the plan on the site.','Use the playlists I shared in LinguistPro. Suggest three lessons in order of difficulty and wait for my approval.','Manage my assistant'],
      ['תוכנית לימוד','בחרו שלושה סרטונים לפי רמת קושי מתוך פלייליסט ששיתפתם עם העוזר. אשרו את התוכנית באתר.','הצע שלושה שיעורים מהקל לקשה מתוך הפלייליסטים ששיתפתי ב־LinguistPro. המתן לאישור שלי.','מעבר לעוזר']]
  ];
  function choose(index) {
    const [url,...versions] = topics[index];
    const [title,result,prompt,link] = pick(versions);
    byId('task').textContent = title;
    byId('request').textContent = prompt;
    byId('result').textContent = result;
    byId('try').href = url;
    byId('try').textContent = link;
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
  byId('copy').onclick = async () => {
    const request = byId('request');
    const prompt = request.textContent;
    try {
      await navigator.clipboard.writeText(prompt);
      if (request.textContent === prompt) byId('notice').textContent = pick(labels.copied);
    } catch {
      const range = document.createRange();
      range.selectNodeContents(request);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      byId('notice').textContent = pick(labels.select);
    }
  };
})();
