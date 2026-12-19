(() => {
  'use strict';
  const strings = {
    back:['Медиатека','Media library','מדיה'],
    title:['Аудиословарь','Audio dictionary','מילון קולי'],
    word:['Слово на иврите или по-русски','One Hebrew or Russian word','מילה בעברית או ברוסית'],
    prefixes:['С приставками иврита','Include Hebrew prefixes','כולל אותיות שימוש'],
    find:['Найти','Search','חיפוש'],
    saved:['Мои примеры','Saved','שמורים'],
    save:['Сохранить','Save','שמירה'], savedOne:['Сохранено','Saved ✓','נשמר'],
    shelfNote:['На этом устройстве видны сохранённые слова и ваши отметки. Здесь нет записей голоса.','Saved words and self-ratings are visible on this device. No voice recordings are kept.','מילים והערכות עצמיות גלויות במכשיר הזה. אין שמירת הקלטות.'],
    empty:['Здесь появятся сохранённые примеры.','Your saved examples will appear here.','כאן יופיעו דוגמאות שמורות.'],
    storage:['Не удалось сохранить на устройстве.','Could not save on this device.','השמירה במכשיר נכשלה.'],
    remove:['Убрать','Remove','הסרה'], due:['Пора повторить','Ready for review','זמן לחזרה'],
    search:['Ищу в репликах публичной Медиатеки…','Searching public media transcripts…','חיפוש בשורות המדיה הציבורית…'],
    warming:['Обновляю поиск по Медиатеке. Первые примеры появятся автоматически.','Updating media search. Examples will appear automatically.','החיפוש מתעדכן. הדוגמאות הראשונות יופיעו אוטומטית.'],
    partial:['Проверено материалов','Materials searched','מספר מקורות שנבדקו'],
    none:['Совпадений нет. Попробуйте другое слово или включите приставки.','No results. Try another word or include prefixes.','אין תוצאות. נסו מילה אחרת או הוסיפו אותיות שימוש.'],
    invalid:['Введите одно слово на иврите или по-русски.','Enter one word in Hebrew or Russian.','הקלידו מילה אחת בעברית או ברוסית.'],
    stale:['Сохранённая реплика недоступна. Повторите поиск, чтобы выбрать другую.','This saved line is unavailable. Search again to pick another.','הדוגמה אינה זמינה. חפשו שוב כדי לבחור אחרת.'],
    error:['Не удалось загрузить примеры. Проверьте соединение и повторите поиск.','Could not load examples. Check your connection and try again.','טעינת הדוגמאות נכשלה. בדקו את החיבור ונסו שוב.'],
    results:['Другие контексты','More contexts','הקשרים נוספים'],
    more:['Ещё примеры','More examples','דוגמאות נוספות'],
    sources:['Видео','Videos','סרטונים'],lines:['Реплик','Lines','שורות'],
    play:['Реплика','Full line','שורה'],single:['Слово','Word','מילה'],near:['В контексте','Nearby words','בהקשר'],
    slow:['Замедлить','Slow down','האטה'], normal:['Обычная скорость','Normal speed','מהירות רגילה'],
    speedError:['Замедление недоступно в этом видео.','Slower playback unavailable for this video.','האטה לא זמינה בסרטון הזה.'],
    textOnly:['Только текст','Text only','טקסט בלבד'],
    noClock:['Нет надёжных границ реплики. Можно потренироваться по тексту.','No reliable line timing. You can still practise from the text.','אין תזמון אמין. אפשר לתרגל מהטקסט.'],
    onlyLine:['Для этого примера есть разметка целой реплики.','This example has timing for the whole line only.','בדוגמה זו יש תזמון לשורה שלמה בלבד.'],
    approximate:['Границы слова могут быть приблизительными.','Word boundaries may be approximate.','גבולות המילה עשויים להיות משוערים.'],
    start:['Загружаю видео…','Loading video…','טעינת סרטון…'],
    blocked:['Нажмите на видео, затем повторите реплику.','Tap the video, then replay the line.','לחצו על הסרטון ואז השמיעו שוב את השורה.'],
    videoError:['Видео недоступно. Откройте материал по названию или выберите другую реплику.','Video unavailable. Open the title or choose another example.','הסרטון אינו זמין. פתחו את הכותרת או בחרו שורה אחרת.'],
    stage:['Разговорный зал','Speaking room','חדר שיחה'],
    repeat:['Повторить','Repeat','חזרה'],recall:['Вспомнить','Recall','שליפה'],talk:['Диалог','Dialogue','שיחה'],
    repeatHelp:['Повторите за носителем и сравните свою запись с оригиналом.','Repeat after the speaker and compare your recording with the original.','חזרו אחרי הדובר והשוו את ההקלטה למקור.'],
    textHelp:['Прочитайте фразу вслух.','Read the line aloud.','קראו את המשפט בקול.'],
    recallHelp:['Скажите по-ивритски, затем сверьтесь с оригиналом. Возможны разные ответы.','Say it in Hebrew, then check the original. Other answers can work.','אמרו בעברית ובדקו את המקור. יש תשובות אפשריות נוספות.'],
    reveal:['Показать оригинал','Show original','הצגת המקור'],
    turn:['Следующий вопрос','Next question','שאלה הבאה'],hint:['Подсказка','Hint','רמז'],
    talkHelp:['Ответьте своими словами по-ивритски','Answer in your own words in Hebrew','ענו במילים שלכם בעברית'],
    scene:['Ситуация','Situation','מצב'],
    source:['Обсудить реплику','Discuss the line','דיון במשפט'],
    work:['Первый день на работе','First day at work','יום ראשון בעבודה'],
    service:['Уточнить заказ','Clarify an order','בירור הזמנה'],
    custom:['Сценарий из ссылки','Shared dialogue','שיחה מקישור'],
    badScene:['Сценарий повреждён. Открыта исходная реплика.','Invalid dialogue. Showing the original line.','השיחה לא תקינה. מוצגת השורה המקורית.'],
    hear:['Озвучить вопрос','Read question aloud','הקראת השאלה'],
    hearingError:['Не удалось озвучить вопрос.','Could not read the question aloud.','הקראת השאלה נכשלה.'],
    workQuestions:[
      ['שלום, באיזו מחלקה התחלת לעבוד?', 'Назовите отдел.', 'Name your department.', 'באיזו מחלקה?', 'התחלתי לעבוד ב…'],
      ['על מה נעבוד ביחד היום?', 'Предложите общую задачу.', 'Suggest a shared task.', 'הציעו משימה.', 'היום אנחנו צריכים…'],
      ['מה עוד חסר לך כדי להתחיל?', 'Попросите то, что вам нужно.', 'Ask for something you need.', 'מה צריך לבקש?', 'אפשר לקבל…']
    ],
    serviceQuestions:[
      ['שלום, איך אפשר לעזור?', 'Объясните, что хотите уточнить.', 'Say what you want to check.', 'מה רצית לברר?', 'רציתי לבדוק…'],
      ['מתי ביצעת את ההזמנה?', 'Скажите, когда сделали заказ.', 'Say when you placed the order.', 'מתי הזמנת?', 'הזמנתי את זה…'],
      ['מה עדיף לך, משלוח או איסוף עצמי?', 'Выберите доставку или самовывоз.', 'Choose delivery or pickup.', 'בחרו משלוח או איסוף.', 'עדיף לי…']
    ],
    questions:[
      ['מה הבנת מהמשפט הזה?', 'Что вы поняли из фразы?', 'What did you understand from the line?', 'מה הרעיון המרכזי?', 'לדעתי…'],
      ['באיזה מצב אפשר להגיד את זה?', 'В какой ситуации так можно сказать?', 'When could you say that?', 'מתי זה מתאים?', 'למשל, כש…'],
      ['ומה היית עונה?', 'Что бы вы ответили?', 'What would you reply?', 'איך אפשר להגיב?', 'הייתי אומר…']
    ],
    record:['Записать себя','Record myself','הקלטה'],stop:['Стоп','Stop','עצירה'],cancel:['Отмена','Cancel','ביטול'],
    wait:['Подключение…','Connecting…','מתחבר…'],recording:['Идёт запись','Recording','מקליט'],
    private:['До 30 секунд. Запись остаётся на устройстве до смены примера.','Up to 30 seconds. Audio stays on your device until you switch examples.','עד 30 שניות. ההקלטה נשארת במכשיר עד להחלפת הדוגמה.'],
    discard:['Удалить','Delete','מחיקה'],
    listenBack:['Прослушайте себя, затем оригинал.','Listen to yourself, then to the original.','האזינו להקלטה שלכם ואז למקור.'],
    micError:['Микрофон недоступен. Проверьте разрешение или введите ответ.','Microphone unavailable. Check permissions or type your answer.','המיקרופון אינו זמין. בדקו הרשאות או הקלידו תשובה.'],
    cloud:['Распознать с Gemini Live','Transcribe with Gemini Live','תמלול באמצעות Gemini Live'],
    cost:['Кнопка ниже отправит эту попытку в Google с ключом из Студии. Возможна плата по вашему тарифу.','The button below sends this attempt to Google with your Studio key. Your plan may incur charges.','הכפתור למטה שולח את הניסיון הזה לגוגל עם המפתח מהסטודיו. ייתכן חיוב לפי התוכנית שלכם.'],
    live:['Записать через Google','Record via Google','הקלטה דרך Google'],
    key:['Настройте ключ Gemini в Студии ↗','Set up your Gemini key in Studio ↗','הגדרת מפתח Gemini בסטודיו ↗'],
    liveError:['Не удалось получить полный текст. Проверьте черновик или повторите локально.','Transcript incomplete. Check the draft or try a local recording.','התמלול חלקי או לא זמין. בדקו את הטיוטה או הקליטו מקומית.'],
    verify:['Распознавание может ошибаться. Проверьте текст.','Recognition can be wrong. Check the text.','ייתכנו טעויות בזיהוי. בדקו את הטקסט.'],
    text:['Мой ответ текстом','My answer in writing','התשובה שלי בכתב'],
    compare:['Сравнить слова','Compare words','השוואת מילים'],
    enter:['Нужна короткая фраза на иврите.','Enter a short Hebrew phrase.','הקלידו משפט קצר בעברית.'],
    matched:['Совпало слов','Matching words','מילים תואמות'],
    missing:['Нет в ответе','Missing from answer','חסר בתשובה'], extra:['Другие слова','Other words','מילים נוספות'],
    lexical:['Сравнивается написание. Произношение и смысл не оцениваются.','Spelling only. Pronunciation and meaning are not scored.','השוואת הכתיב בלבד. אין הערכה של ההגייה או המשמעות.'],
    self:['Как получилось?','How did it go?','איך היה?'],
    hard:['Нужна помощь','Need help','צריך עזרה'],easy:['Справился сам','On my own','הצלחתי לבד'],
    support:['Вернёмся на шаг назад и добавим опору.','Try again with more support.','ננסה שוב עם יותר עזרה.'],
    vary:['Попробуйте ещё один контекст.','Try another context.','נסו הקשר נוסף.'],
    transfer:['Теперь попробуйте без образца или в новой ситуации.','Now try without the model or in another situation.','עכשיו נסו ללא דוגמה או במצב חדש.'],
    mentor:['С наставником','With a tutor','עם חונך'],
    coachNote:['Скопируйте задание в чат Dot, Muse или Claude Duet. В голосовом режиме отвечайте там же.','Copy the task into Dot, Muse or Claude Duet. In voice mode, answer there.','העתיקו את המשימה לצ׳אט Dot, Muse או Claude Duet. במצב קולי ענו שם.'],
    ask:['Проведи со мной короткий диалог на иврите по этой реплике. Возьми роль собеседника. Задавай по одному вопросу и жди моего ответа. Если трудно, дай начало фразы. После трёх ответов предложи одну полезную поправку по-русски и новую ситуацию с этим словом. По тексту не оценивай произношение.',
    'Practise a short Hebrew dialogue with me based on this line. Play the other person. Ask one question at a time and wait. Give me a sentence starter if needed. After three answers, offer one correction in English and a fresh situation with the same word. Do not judge pronunciation from text.',
    'בוא נתרגל שיחה קצרה בעברית לפי המשפט הזה. שחק את בן השיח. שאל שאלה אחת בכל פעם וחכה לתשובה. אם קשה לי, הצע התחלה של משפט. אחרי שלוש תשובות הצע תיקון אחד ומצב חדש עם אותה מילה. אל תשפוט הגייה לפי טקסט.'],
    include:['Добавить мой текстовый ответ','Include my written answer','צירוף התשובה שלי בכתב'],
    copy:['Скопировать задание','Copy task','העתקת משימה'],copied:['Скопировано','Copied','הועתק'],
    manual:['Выделите и скопируйте текст вручную.','Select and copy the text manually.','בחרו והעתיקו את הטקסט ידנית.'],
    connect:['Подключить ассистента','Connect assistant','חיבור עוזר'],close:['Закрыть','Close','סגירה']
  };
  let lang = 'ru', theme;
  try {
    const saved = localStorage.getItem('app.locale');
    if (['ru','en','he'].includes(saved)) lang = saved;
    theme = localStorage.getItem('appTheme_v1');
  } catch (_) {}
  const idx = ['ru','en','he'].indexOf(lang);
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  document.body.classList.toggle('ml-dark',theme==='dark' || (theme!=='light' && matchMedia('(prefers-color-scheme:dark)').matches));
  const t = key => strings[key][idx];
  document.title = t('title') + ' · LinguistPro';
  document.querySelectorAll('[data-t]').forEach(el => el.textContent = t(el.dataset.t));
  const prompts = rows => rows.map(row => ({he:row[0],help:row[1+idx] + '  ' + row[4]}));
  window.SpeakingCopy = {t,lang,scenes:{source:prompts(strings.questions),work:prompts(strings.workQuestions),service:prompts(strings.serviceQuestions)}};
})();
