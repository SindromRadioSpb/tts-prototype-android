(function(){
  'use strict';
  let operations=null,store=null,runner=null,currentDialog=null;
  const words={
    ru:{filesNote:"Строки и перевод — из файлов субтитров (перевод «{name}» совпадает по времени с {coverage}% строк). Огласовку делает Local AI Companion на этом компьютере.",filesCost:"Платного перевода нет. Карточка сохранится сама; готовые шаги переживут перезагрузку.",filesDicta:"Проверить сомнительные слова огласовки в Dicta",filesDictaHelp:"В Dicta уходят только строки с такими словами, без огласовки и перевода. Без проверки слова останутся помечены в таблице.",detailVocalize:"огласовка: {ready} из {total} строк",detailDicta:"проверка в Dicta: {ready} из {total} слов",title:'Подготовка материала',tasks:'Задачи подготовки',name:'Название материала',start:'Собрать учебный материал',resume:'Продолжить',cancel:'Остановить после текущего шага',close:'Закрыть',download:'Скачать ZIP',open:'Открыть материал',empty:'Нет незавершённых задач.',note:'Будет создана новая карточка и подготовлен ZIP. Используется выбранный в Студии переводчик: ',cost:'Перевод может расходовать вашу квоту. Готовые шаги сохраняются на этом устройстве.',imported:'Источник сохранён',transcribing:'Распознаём речь по ссылке',transcribed:'Транскрипт получен',binding:'Привязываем видео к карточке',bound:'Видео привязано',causeTAB_BACKGROUNDED:'вкладка была в фоне',causePROVIDER_OVERLOADED:'провайдер перегружен',causeNETWORK:'сеть подвела',causeSERVER_ERROR:'сбой сервера',causeJSON_DAMAGED:'ответ повреждён',detailForeground:'вкладка была в фоне · вернитесь в неё, продолжу сам',foregroundNote:'Держите эту вкладку на переднем плане: Chrome замораживает фоновые вкладки и обрывает запрос. Готовые куски сохраняются — переплаты не будет.',resumeFrom:'Продолжено с куска {from} из {of} — сделанное раньше не оплачивается заново.',resumeRefused:'Журнал прошлого прогона не подошёл ({what}) — таблица считается заново.',resumeRefusedUnknown:'Журнал прошлого прогона не подошёл — таблица считается заново.',fieldtext:'изменился текст',fieldsegments:'изменились реплики',fieldmodel:'сменилась модель',fieldprovider:'сменился переводчик',fieldchunkSize:'изменился размер куска',titleReady:'✅ Материал готов',titleStopped:'⚠️ Прогон остановлен',paidTranscript:'Распознавание уже оплачено и сохранено — при продолжении оно не повторяется.',causeYT_OVERLOADED:'провайдер перегружен',causeYT_QUOTA:'ограничение частоты',causeYT_FAILED:'сбой провайдера',markDone:'готово',markCurrent:'идёт',markPending:'ждёт',markStalled:'остановлено',stageImported:'Источник',stageTranscribing:'Распознавание речи',stageTranslating:'Учебная таблица',stageSaved:'Сохранение карточки',stageBound:'Привязка видео',stageReady:'Готовый пакет',detailRetry:'{why} · повтор через {sec} с (попытка {i} из {n})',detailSlow:'идёт {time} · дольше обычного',detailElapsed:'идёт {time}',detailWindow:'окно {i} из {n} · {time}',detailRows:'готово строк {ready} из {total} · кусок {chunk} из {chunks}',priceFull:'Ролик {d} · распознавание ≈${asr} · таблица ≈${tlo}–{thi} · всего ≈${lo}–{hi}',minutesNote:'обычно {n} мин',priceNote:'Цена таблицы — вилка: сколько получится реплик, известно только после распознавания.',price:'Ролик {d} · распознавание речи ≈${p}',parts:'{n} частей',estimating:'Считаем стоимость…',estimateFailed:'Стоимость посчитать не удалось.',retryEstimate:'Повторить оценку',linkNote:'Материал будет создан прямо из ссылки: скачивать видео не нужно.',captionsFree:'Если у ролика есть свои субтитры, их можно импортировать бесплатно кнопкой «Показать видео».',blindNote:'Часть строк осталась без надёжной привязки ко времени — там караоке молчит.',unvocalizedNote:'{n} строк без огласовки: модель не смогла огласовать их, не изменив текст. Сам текст, перевод и транслитерация на месте.',translating:'Создаём учебную таблицу',table_ready:'Таблица сохранена',saving:'Сохраняем карточку',saved:'Карточка сохранена',exporting:'Проверяем пакет',ready:'Материал готов. Скачайте ZIP и сохраните его в Файлы.',paused:'Задача приостановлена. Источник и готовые шаги сохранены.',cancelled:'Задача остановлена. Можно продолжить с сохранённого шага.',stopping:'Остановимся после текущего шага; его результат сохраним.',error:'Не удалось завершить шаг. Проверьте выбранного переводчика, сеть и доступное место; затем продолжите.',TASK_TABLE_INCOMPLETE:'Таблица не вернулась с провайдера. Транскрипт сохранён — нажмите «Продолжить», оплачен он не будет повторно.',TASK_TRANSCRIPT_INCOMPLETE:'Распознавание не вернуло текста. Нажмите «Продолжить», чтобы попробовать снова.',YT_QUOTA:'Провайдер ограничил частоту запросов (429). Готовые шаги сохранены — продолжите через минуту-другую.',YT_OVERLOADED:'Провайдер сейчас перегружен. Это временно: нажмите «Продолжить».',YT_URL_REJECTED:'Ссылка не принята. Приватные и unlisted ролики недоступны; проверьте адрес.',ASR_TRUNCATED:'Ответ распознавания не поместился целиком. Продолжите — запись будет разобрана по частям.',ASR_BLOCKED:'Провайдер отказался расшифровывать эту запись.',GEMINI_KEY_REQUIRED:'Нужен ваш ключ Gemini — добавьте его в настройках Студии.',busy:'Другая вкладка уже выполняет подготовку.',remove:'Удалить задачу из списка',missing:'Сначала добавьте текст или субтитры.',downloaded:'Загрузка ZIP запущена. Проверьте, что файл сохранён на устройстве.'},
    en:{filesNote:"Rows and translation come from the subtitle files (the translation “{name}” matches {coverage}% of the rows by time). The Local AI Companion on this computer adds niqqud.",filesCost:"No paid translation. The card is saved on its own; finished steps survive a reload.",filesDicta:"Check doubtful niqqud words with Dicta",filesDictaHelp:"Only the lines with such words go to Dicta, without niqqud or translation. Unchecked words stay marked in the table.",detailVocalize:"niqqud: {ready} of {total} rows",detailDicta:"Dicta check: {ready} of {total} words",title:'Prepare material',tasks:'Preparation tasks',name:'Material title',start:'Build the study material',resume:'Continue',cancel:'Stop after current step',close:'Close',download:'Download ZIP',open:'Open material',empty:'No unfinished tasks.',note:'A new card and a ZIP package will be prepared. Selected Studio translator: ',cost:'Translation may use your quota. Completed steps are saved on this device.',imported:'Source saved',transcribing:'Recognising speech from the link',transcribed:'Transcript received',binding:'Attaching the video to the card',bound:'Video attached',causeTAB_BACKGROUNDED:'the tab was in the background',causePROVIDER_OVERLOADED:'provider is busy',causeNETWORK:'network failed',causeSERVER_ERROR:'server error',causeJSON_DAMAGED:'damaged answer',detailForeground:'the tab was in the background · come back to it and I carry on',foregroundNote:'Keep this tab in front: Chrome freezes background tabs and cuts the request off. Finished chunks are kept — nothing is paid for twice.',resumeFrom:'Continued from chunk {from} of {of} — earlier work is not paid for again.',resumeRefused:'The previous journal did not fit ({what}) — the table is built from scratch.',resumeRefusedUnknown:'The previous journal did not fit — the table is built from scratch.',fieldtext:'the text changed',fieldsegments:'the utterances changed',fieldmodel:'the model changed',fieldprovider:'the translator changed',fieldchunkSize:'the chunk size changed',titleReady:'✅ Material ready',titleStopped:'⚠️ Run stopped',paidTranscript:'Recognition is already paid for and saved — continuing does not repeat it.',causeYT_OVERLOADED:'provider is busy',causeYT_QUOTA:'rate limited',causeYT_FAILED:'provider error',markDone:'done',markCurrent:'running',markPending:'waiting',markStalled:'stopped',stageImported:'Source',stageTranscribing:'Speech recognition',stageTranslating:'Study table',stageSaved:'Saving the card',stageBound:'Video attached',stageReady:'Package',detailRetry:'{why} · retry in {sec} s (attempt {i} of {n})',detailSlow:'running {time} · longer than usual',detailElapsed:'running {time}',detailWindow:'window {i} of {n} · {time}',detailRows:'{ready} of {total} rows ready · chunk {chunk} of {chunks}',priceFull:'Video {d} · recognition ≈${asr} · table ≈${tlo}–{thi} · total ≈${lo}–{hi}',minutesNote:'usually {n} min',priceNote:'The table price is a range: how many utterances there are is known only after recognition.',price:'Video {d} · speech recognition ≈${p}',parts:'{n} parts',estimating:'Working out the cost…',estimateFailed:'The cost could not be worked out.',retryEstimate:'Try the estimate again',linkNote:'The material is built straight from the link: nothing has to be downloaded.',captionsFree:'If the video has captions of its own, importing them with “Show video” costs nothing.',blindNote:'Some rows have no trustworthy timing — karaoke stays silent there.',unvocalizedNote:'{n} rows without niqqud: the model could not vocalize them without changing the text. The text, translation and transliteration are there.',translating:'Building study table',table_ready:'Table saved',saving:'Saving card',saved:'Card saved',exporting:'Checking package',ready:'Material ready. Download the ZIP and save it in Files.',paused:'Task paused. Source and completed steps are saved.',cancelled:'Task stopped. Continue from the saved step.',stopping:'Stopping after the current step; its result will be saved.',error:'Could not finish this step. Check the selected translator, network and free storage, then continue.',TASK_TABLE_INCOMPLETE:'The table did not come back from the provider. The transcript is kept — press “Continue”; it is not paid for twice.',TASK_TRANSCRIPT_INCOMPLETE:'Recognition returned no text. Press “Continue” to try again.',YT_QUOTA:'The provider rate-limited the key (429). Completed steps are saved — continue in a minute or two.',YT_OVERLOADED:'The provider is busy right now. This passes: press “Continue”.',YT_URL_REJECTED:'The link was not accepted. Private and unlisted videos cannot be used; check the address.',ASR_TRUNCATED:'The recognition answer did not fit in one piece. Continue and the recording is taken in parts.',ASR_BLOCKED:'The provider refused to transcribe this recording.',GEMINI_KEY_REQUIRED:'Your Gemini key is needed — add it in Studio settings.',busy:'Another tab is already preparing a material.',remove:'Remove task from list',missing:'Add text or captions first.',downloaded:'ZIP download started. Check that the file was saved on your device.'},
    he:{filesNote:"השורות והתרגום מקובצי הכתוביות (התרגום „{name}” תואם בזמן ל-{coverage}% מהשורות). את הניקוד מוסיף Local AI Companion במחשב הזה.",filesCost:"אין תרגום בתשלום. הכרטיס נשמר מעצמו; שלבים שהושלמו שורדים טעינה מחדש.",filesDicta:"לבדוק ב-Dicta מילים מפוקפקות בניקוד",filesDictaHelp:"ל-Dicta נשלחות רק השורות עם מילים כאלה, בלי ניקוד ותרגום. מילים שלא נבדקו יישארו מסומנות בטבלה.",detailVocalize:"ניקוד: {ready} מתוך {total} שורות",detailDicta:"בדיקה ב-Dicta: {ready} מתוך {total} מילים",title:'הכנת חומר',tasks:'משימות הכנה',name:'שם החומר',start:'בניית חומר הלימוד',resume:'המשך',cancel:'עצירה אחרי השלב הנוכחי',close:'סגירה',download:'הורדת ZIP',open:'פתיחת החומר',empty:'אין משימות שלא הושלמו.',note:'ייווצר כרטיס חדש ותוכן חבילת ZIP. המתרגם שנבחר בסטודיו: ',cost:'התרגום עשוי לנצל את המכסה שלכם. שלבים שהושלמו נשמרים במכשיר הזה.',imported:'המקור נשמר',transcribing:'מזהים דיבור מתוך הקישור',transcribed:'התמלול התקבל',binding:'מקשרים את הווידאו לכרטיס',bound:'הווידאו קושר',causeTAB_BACKGROUNDED:'הלשונית הייתה ברקע',causePROVIDER_OVERLOADED:'הספק עמוס',causeNETWORK:'הרשת נפלה',causeSERVER_ERROR:'תקלת שרת',causeJSON_DAMAGED:'תשובה פגומה',detailForeground:'הלשונית הייתה ברקע · חזרו אליה ואמשיך',foregroundNote:'השאירו את הלשונית הזאת בחזית: כרום מקפיא לשוניות רקע ומנתק את הבקשה. המקטעים שהושלמו נשמרים — לא משלמים פעמיים.',resumeFrom:'ממשיכים ממקטע {from} מתוך {of} — מה שכבר נעשה לא ישולם שוב.',resumeRefused:'יומן הריצה הקודמת לא התאים ({what}) — הטבלה נבנית מחדש.',resumeRefusedUnknown:'יומן הריצה הקודמת לא התאים — הטבלה נבנית מחדש.',fieldtext:'הטקסט השתנה',fieldsegments:'המשפטים השתנו',fieldmodel:'הדגם השתנה',fieldprovider:'המתרגם השתנה',fieldchunkSize:'גודל המקטע השתנה',titleReady:'✅ החומר מוכן',titleStopped:'⚠️ הריצה נעצרה',paidTranscript:'הזיהוי כבר שולם ונשמר — המשך לא יחזור עליו.',causeYT_OVERLOADED:'הספק עמוס',causeYT_QUOTA:'הגבלת קצב',causeYT_FAILED:'תקלת ספק',markDone:'הושלם',markCurrent:'בעבודה',markPending:'ממתין',markStalled:'נעצר',stageImported:'מקור',stageTranscribing:'זיהוי דיבור',stageTranslating:'טבלת לימוד',stageSaved:'שמירת הכרטיס',stageBound:'קישור הווידאו',stageReady:'חבילה',detailRetry:'{why} · ניסיון חוזר בעוד {sec} שנ׳ (ניסיון {i} מתוך {n})',detailSlow:'בעבודה {time} · יותר מהרגיל',detailElapsed:'בעבודה {time}',detailWindow:'חלון {i} מתוך {n} · {time}',detailRows:'{ready} מתוך {total} שורות מוכנות · מקטע {chunk} מתוך {chunks}',priceFull:'סרטון {d} · זיהוי ≈${asr} · טבלה ≈${tlo}–{thi} · סה\"כ ≈${lo}–{hi}',minutesNote:'בדרך כלל {n} דק׳',priceNote:'מחיר הטבלה הוא טווח: מספר המשפטים ידוע רק אחרי הזיהוי.',price:'סרטון {d} · זיהוי דיבור ≈${p}',parts:'{n} חלקים',estimating:'מחשבים עלות…',estimateFailed:'לא הצלחנו לחשב את העלות.',retryEstimate:'לחשב שוב',linkNote:'החומר נוצר ישירות מהקישור: אין צורך להוריד דבר.',captionsFree:'אם לסרטון יש כתוביות משלו, אפשר לייבא אותן בחינם דרך «הצגת וידאו».',blindNote:'לחלק מהשורות אין תזמון אמין — שם הקריוקי שותק.',unvocalizedNote:'{n} שורות ללא ניקוד: המודל לא הצליח לנקד אותן בלי לשנות את הטקסט. הטקסט, התרגום והתעתיק במקום.',translating:'יוצרים טבלת לימוד',table_ready:'הטבלה נשמרה',saving:'שומרים כרטיס',saved:'הכרטיס נשמר',exporting:'בודקים את החבילה',ready:'החומר מוכן. הורידו ZIP ושמרו אותו בקבצים.',paused:'המשימה הושהתה. המקור והשלבים שהושלמו נשמרו.',cancelled:'המשימה נעצרה. אפשר להמשיך מהשלב שנשמר.',stopping:'המשימה תיעצר אחרי השלב הנוכחי; התוצאה שלו תישמר.',error:'השלב לא הושלם. בדקו את המתרגם שנבחר, הרשת והמקום הפנוי ואז המשיכו.',TASK_TABLE_INCOMPLETE:'הטבלה לא חזרה מהספק. התמלול נשמר — לחצו «המשך», לא ישולם עליו שוב.',TASK_TRANSCRIPT_INCOMPLETE:'הזיהוי לא החזיר טקסט. לחצו «המשך» כדי לנסות שוב.',YT_QUOTA:'הספק הגביל את קצב הבקשות (429). השלבים שהושלמו נשמרו — המשיכו בעוד דקה או שתיים.',YT_OVERLOADED:'הספק עמוס כרגע. זה זמני: לחצו «המשך».',YT_URL_REJECTED:'הקישור לא התקבל. סרטונים פרטיים ולא רשומים אינם נתמכים; בדקו את הכתובת.',ASR_TRUNCATED:'תשובת הזיהוי לא נכנסה בבת אחת. המשיכו וההקלטה תפוענח בחלקים.',ASR_BLOCKED:'הספק סירב לתמלל את ההקלטה הזאת.',GEMINI_KEY_REQUIRED:'נדרש מפתח Gemini שלכם — הוסיפו אותו בהגדרות הסטודיו.',busy:'חומר כבר נמצא בהכנה בלשונית אחרת.',remove:'הסרת המשימה מהרשימה',missing:'הוסיפו קודם טקסט או כתוביות.',downloaded:'הורדת ZIP החלה. ודאו שהקובץ נשמר במכשיר.'}
  };
  Object.assign(words.ru,{assistantNotForTask:'ИИ-ассистент выполняет заказы из кнопки «Заказать у ассистента», а материал из видео собирает переводчик Студии. Выберите Gemini или другой переводчик в «Настройках перевода и таблицы».'});
  Object.assign(words.en,{assistantNotForTask:'The AI assistant takes orders from the Order from the assistant button; a material from a video is built by a Studio translator. Choose Gemini or another translator in Translation and table settings.'});
  Object.assign(words.he,{assistantNotForTask:'עוזר ה־AI מקבל הזמנות מהכפתור „להזמין מהעוזר”, וחומר מסרטון בונה מתרגם הסטודיו. בחרו Gemini או מתרגם אחר בהגדרות התרגום והטבלה.'});
  // Ф1.2c (spec 2026-12-16 Д4–Д5): the assistant translates a recognized recording by an order.
  Object.assign(words.ru,{assistantDraftNote:'Переводит {name} по заказу. Огласовку сразу поставит Dicta (бесплатно), транслит строится по ней. Черновик сохранится, как только строки будут готовы; заказ «Перевод» появится после сохранения в облако — затем напишите помощнику в чате: «Возьми мои заказы в LinguistPro».',assistantDraftCost:'Повторного распознавания не будет.',assistantFallbackName:'ваш помощник'});
  Object.assign(words.en,{assistantDraftNote:'{name} translates by an order. Dicta adds niqqud right away (free), and the transliteration follows it. The draft is saved as soon as the rows are ready; the «Translation» order appears after the cloud save — then write to your assistant in chat: “Take my LinguistPro orders”.',assistantDraftCost:'Recognition will not run again.',assistantFallbackName:'your assistant'});
  Object.assign(words.he,{assistantDraftNote:'{name} מתרגם לפי הזמנה. Dicta מנקדת מיד (בחינם), והתעתיק נבנה לפי הניקוד. הטיוטה נשמרת ברגע שהשורות מוכנות; הזמנת „תרגום” מופיעה אחרי השמירה בענן — ואז כתבו לעוזר בצ׳אט: „קח את ההזמנות שלי ב-LinguistPro”.',assistantDraftCost:'הזיהוי לא יופעל שוב.',assistantFallbackName:'העוזר שלכם'});
  Object.assign(words.ru,{geminiRecommended:'Для более качественной учебной таблицы рекомендуем Gemini. Ключ и провайдер настраиваются в «Настройки перевода и таблицы».',geminiRequiredForLink:'Для распознавания видео по ссылке нужен ключ Gemini. Google Translate может переводить готовый текст, но не распознаёт речь из видео.',useGemini:'Использовать Gemini',openTranslationSettings:'Вернуться и настроить Gemini',continueGoogle:'Продолжить с Google Translate',keyLabel:'Ключ Gemini API',keySave:'Сохранить ключ и продолжить с Gemini',keyBad:'Ключ не принят: нужен ключ вида AIza… или AQ.… (aistudio.google.com).',keyHere:'Ключ можно вставить прямо здесь — он сохранится в этом браузере, как в настройках.',detailChunkWait:'Таблица приходит порциями по ≈{size} строк, и счётчик стоит, пока порция не готова. Первая порция самая долгая — обычно 3–6 минут. Сборка идёт, это не зависание.',totalRunning:'Общее время: {time}',totalDone:'Общее время сборки: {time}'});
  Object.assign(words.en,{geminiRecommended:'For a higher-quality study table, we recommend Gemini. Configure the key and provider in Translation and table settings.',geminiRequiredForLink:'A Gemini key is required to transcribe a linked video. Google Translate can translate prepared text, but cannot recognise speech from the video.',useGemini:'Use Gemini',openTranslationSettings:'Go back and configure Gemini',continueGoogle:'Continue with Google Translate',keyLabel:'Gemini API key',keySave:'Save key and continue with Gemini',keyBad:'Key not accepted: it should look like AIza… or AQ.… (aistudio.google.com).',keyHere:'You can paste the key right here — it is saved in this browser, same as in settings.',detailChunkWait:'The table arrives in portions of ≈{size} rows, and the counter stands still until a portion is ready. The first portion is the longest — usually 3–6 minutes. The build is running; it has not frozen.',totalRunning:'Total time: {time}',totalDone:'Total build time: {time}'});
  Object.assign(words.he,{geminiRecommended:'לטבלת לימוד איכותית יותר מומלץ להשתמש ב-Gemini. אפשר להגדיר את המפתח והספק בהגדרות התרגום והטבלה.',geminiRequiredForLink:'נדרש מפתח Gemini כדי לתמלל סרטון מקישור. Google Translate יכול לתרגם טקסט מוכן, אך אינו מזהה דיבור מתוך הסרטון.',useGemini:'שימוש ב-Gemini',openTranslationSettings:'חזרה להגדרת Gemini',continueGoogle:'המשך עם Google Translate',keyLabel:'מפתח Gemini API',keySave:'שמירת המפתח והמשך עם Gemini',keyBad:'המפתח לא התקבל: הוא צריך להיראות כמו AIza… או AQ.… (aistudio.google.com).',keyHere:'אפשר להדביק את המפתח כאן — הוא יישמר בדפדפן הזה, כמו בהגדרות.',detailChunkWait:'הטבלה מגיעה במנות של כ־{size} שורות, והמונה עומד עד שמנה מוכנה. המנה הראשונה היא הארוכה ביותר — בדרך כלל 3–6 דקות. הבנייה ממשיכה, היא לא תקועה.',totalRunning:'זמן כולל: {time}',totalDone:'זמן הבנייה הכולל: {time}'});
  Object.assign(words.ru,{history:'Завершённые материалы',historyNote:'Готовые задачи автоматически переходят в историю и не занимают очередь. Материалы и результаты обработки сохранены.',TASK_SOURCE_MISMATCH:'Источник задачи не совпадает с расшифровкой или карточкой. Сохранение остановлено; полученные результаты сохранены. Проверьте ссылку в задаче.',TASK_STORAGE_UPGRADE_BLOCKED:'Закройте другие вкладки Студии и повторите: обновляется журнал задач.',removeConfirm:'Убрать задачу и её журнал обработки? Сохранённый библиотечный материал останется. Незавершённые результаты этой задачи будут удалены.'});
  Object.assign(words.en,{history:'Completed materials',historyNote:'Completed tasks move to history automatically and free the queue. Materials and processing results are retained.',TASK_SOURCE_MISMATCH:'The task source does not match the transcript or card. Saving stopped; received results are retained. Check the task link.',TASK_STORAGE_UPGRADE_BLOCKED:'Close other Studio tabs and retry: the task journal needs an upgrade.',removeConfirm:'Remove this task and its processing journal? The saved library material will remain. Unfinished results for this task will be deleted.'});
  Object.assign(words.he,{history:'חומרים שהושלמו',historyNote:'משימות שהושלמו עוברות אוטומטית להיסטוריה ומפנות את התור. החומרים ותוצאות העיבוד נשמרים.',TASK_SOURCE_MISMATCH:'מקור המשימה אינו תואם לתמלול או לכרטיס. השמירה נעצרה; התוצאות שהתקבלו נשמרו. בדקו את הקישור במשימה.',TASK_STORAGE_UPGRADE_BLOCKED:'סגרו לשוניות אחרות של הסטודיו ונסו שוב: נדרש עדכון של יומן המשימות.',removeConfirm:'להסיר את המשימה ואת יומן העיבוד שלה? החומר השמור בספרייה יישאר. תוצאות של משימה שלא הושלמה יימחקו.'});
  function sourceLink(parent,input){if(!input.youtube_source)return;const p=element('p'),a=element('a',input.youtube_source.url);a.href=input.youtube_source.url;a.target='_blank';a.rel='noopener noreferrer';a.style.overflowWrap='anywhere';p.append(a);parent.append(p);}
  const t=key=>(words[document.documentElement.lang]||words.ru)[key];
  const recoveryWords={
    ru:{more:'Ещё: скачать, убрать из списка',unvocalizedDraftNote:'{n} строк без огласовки: Dicta не ответила. Огласовку этих строк поставит помощник по заказу «Перевод».',reviewSource:'Проверить расхождения',exportResults:'Скачать исходник и результаты',reviewIntro:'Проверьте перевод по исходной расшифровке. Изменённые строки сохранятся с исходным текстом и проверенным переводом, без неподтверждённых огласовки и транслитерации. Ответ модели останется в журнале. Платных запросов не будет.',sourceOriginal:'Расшифровка',sourceModel:'Ответ модели',reviewTranslation:'Перевод — проверьте и исправьте',reviewConfirmed:'Перевод проверен по расшифровке',applyReview:'Сохранить проверенные строки и продолжить',reviewIncomplete:'Проверьте перевод и подтвердите каждую строку.',recoveredNote:'Исходный текст восстановлен в {n} строках. Ответ модели сохранён в журнале.',recoveryMissing:'Огласовка и транслитерация требуют подготовки в {n} восстановленных строках.',mismatch_input:'Изменились исходные параметры задачи.',mismatch_video:'Видео в расшифровке не совпадает со ссылкой задачи.',mismatch_receipt:'Нарушена целостность сохранённых результатов.',mismatch_table:'Модель изменила текст. Проверьте расхождения, чтобы сохранить результаты без повторного распознавания.',mismatch_mapping:'Не удалось однозначно сопоставить строки с расшифровкой. Скачайте данные для ручного восстановления.',mismatch_saved:'Сохранённая карточка отличается от результатов задачи. Автоматическая перезапись остановлена.',TASK_TRANSLITERATION_RETRY:'Не удалось пересчитать транслитерацию. Продолжите без повторной оплаты распознавания и перевода.'},
    en:{more:'More: downloads, remove from the list',unvocalizedDraftNote:'{n} rows without niqqud: Dicta did not answer. The assistant points these rows in the «Translation» order.',reviewSource:'Review differences',exportResults:'Download source and results',reviewIntro:'Check the translation against the transcript. Changed rows will retain the source text and reviewed translation, without unverified vocalization or transliteration. Model output stays in the journal. No paid requests will run.',sourceOriginal:'Transcript',sourceModel:'Model output',reviewTranslation:'Translation — check and edit',reviewConfirmed:'Translation checked against the transcript',applyReview:'Save reviewed rows and continue',reviewIncomplete:'Check the translation and confirm every row.',recoveredNote:'Source text restored in {n} rows. Model output is retained in the journal.',recoveryMissing:'Vocalization and transliteration need preparation in {n} restored rows.',mismatch_input:'The task input changed.',mismatch_video:'The transcript video differs from the task link.',mismatch_receipt:'Saved result integrity checks failed.',mismatch_table:'The model changed the text. Review differences to save results without repeating recognition.',mismatch_mapping:'Rows could not be matched unambiguously to the transcript. Download the data for manual recovery.',mismatch_saved:'The saved card differs from task results. Automatic overwriting stopped.',TASK_TRANSLITERATION_RETRY:'Transliteration could not be recalculated. Continue without paying again for recognition or translation.'},
    he:{more:'עוד: הורדות, הסרה מהרשימה',unvocalizedDraftNote:'{n} שורות ללא ניקוד: Dicta לא ענתה. העוזר ינקד את השורות האלה בהזמנת „תרגום”.',reviewSource:'בדיקת הבדלים',exportResults:'הורדת המקור והתוצאות',reviewIntro:'בדקו את התרגום מול התמלול. שורות שהשתנו יישמרו עם טקסט המקור והתרגום שנבדק, ללא ניקוד או תעתיק שלא אומתו. תשובת המודל נשמרת ביומן. לא יבוצעו בקשות בתשלום.',sourceOriginal:'תמלול',sourceModel:'תשובת המודל',reviewTranslation:'תרגום — בדקו ותקנו',reviewConfirmed:'התרגום נבדק מול התמלול',applyReview:'שמירת השורות שנבדקו והמשך',reviewIncomplete:'בדקו את התרגום ואשרו כל שורה.',recoveredNote:'טקסט המקור שוחזר ב־{n} שורות. תשובת המודל נשמרת ביומן.',recoveryMissing:'נדרשים ניקוד ותעתיק ב־{n} שורות ששוחזרו.',mismatch_input:'נתוני המקור של המשימה השתנו.',mismatch_video:'הסרטון בתמלול אינו תואם לקישור המשימה.',mismatch_receipt:'בדיקות תקינות התוצאות נכשלו.',mismatch_table:'המודל שינה את הטקסט. בדקו את ההבדלים לשמירת התוצאות ללא זיהוי דיבור חוזר.',mismatch_mapping:'לא ניתן לשייך את השורות לתמלול באופן חד־משמעי. הורידו את הנתונים לשחזור ידני.',mismatch_saved:'הכרטיס השמור שונה מתוצאות המשימה. הכתיבה האוטומטית נעצרה.',TASK_TRANSLITERATION_RETRY:'לא ניתן לחשב מחדש את התעתיק. המשיכו ללא תשלום חוזר על זיהוי דיבור ותרגום.'}
  };
  for(const lang of Object.keys(recoveryWords))Object.assign(words[lang],recoveryWords[lang]);
  const journeyWords={
    ru:{stageMedia:'Медиа',stageTranscript:'Транскрипт',stageReview:'Проверка',stageOf:'Этап {i} из {n}',
      finalLine:'«{title}» · {n} строк · ▶ у {m} · видео привязано ({kind})',finalKindLocal:'локальный файл',finalStreamed:'Звук играет с YouTube — копию записи приложение не хранит; материал откроется на любом устройстве.',finalKindYoutube:'YouTube',
      finalMissing:'Без ▶ осталось строк: {k}: их текст не совпал с репликами транскрипта.',finalLocal:'Видео хранится в этом браузере: на другом устройстве плеер его не найдёт.',
      openRoom:'Открыть в Зале',openStudio:'Открыть в Студии',
      TASK_MEDIA_CONTEXT_LOST:'Текст разошёлся с транскриптом видео, и таблица без привязки не собирается. Проверьте транскрипт и продолжите.',
      TASK_TABLE_UNSEGMENTED:'Таблица вернулась без номеров реплик, поэтому кнопки ▶ не привязать. Продолжите — части, собранные без номеров, соберутся заново.',
      TASK_PLAYBACK_UNBOUND:'Карточка сохранена, но кнопки ▶ не привязались. Нажмите «Продолжить», чтобы привязать заново, или проверьте транскрипт.',
      mismatchLine:'Первое расхождение — строка {n}.',resumeBanner:'Материал «{title}» не закончен — {stage}',stageFinish:'Готовый материал',continueWithGemini:'Продолжить с Gemini',geminiKeyForTable:'Учебную таблицу лучше всего строит Gemini. Добавьте ключ Gemini в «Настройки перевода и таблицы» или продолжите с выбранным переводчиком.',continueWith:'Продолжить с {p}',originLabel:'Исходный ролик YouTube (необязательно) — тогда материал откроется и на других устройствах',finalOriginBound:'Исходный ролик YouTube тоже привязан: на других устройствах материал откроется с ним.',finalOriginFailed:'Исходный ролик YouTube привязать не удалось ({code}); материал работает с локальным файлом.',TASK_INPUT_INVALID:'Проверьте ссылку на ролик YouTube: она не распознана.',priceTableOnly:'Учебная таблица: ≈{rows} строк · ≈${usd} · обычно {min} мин. Распознавание уже сделано.',finalNoSync:'«{title}» · {n} строк сохранены, но синхронизации с видео нет: кнопки ▶ недоступны.',readyFinal:'Материал готов: откройте его, чтобы учиться или править.',resumeHide:'Скрыть',reviewTranscript:'Проверить и исправить транскрипт',reviewSkip:'Собрать без проверки',
      reviewNote:'Транскрипт можно поправить сейчас: таблица соберётся из исправленной версии, а кнопки ▶ привяжутся к её репликам.'},
    en:{stageMedia:'Media',stageTranscript:'Transcript',stageReview:'Review',stageOf:'Step {i} of {n}',
      finalLine:'“{title}” · {n} rows · ▶ on {m} · video linked ({kind})',finalKindLocal:'local file',finalStreamed:'Sound plays from YouTube — the app keeps no copy of the recording; the material opens on any device.',finalKindYoutube:'YouTube',
      finalMissing:'Rows without ▶: {k}: their text did not match the transcript cues.',finalLocal:'The video is stored in this browser: the player will not find it on another device.',
      openRoom:'Open in the Room',openStudio:'Open in the Studio',
      TASK_MEDIA_CONTEXT_LOST:'The text no longer matches the video transcript, so the table is not built without its link. Check the transcript and continue.',
      TASK_TABLE_UNSEGMENTED:'The table came back without cue numbers, so ▶ buttons cannot be linked. Continue — parts without numbers are built again.',
      TASK_PLAYBACK_UNBOUND:'The card is saved, but its ▶ buttons did not link. Press “Continue” to link again, or check the transcript.',
      mismatchLine:'First difference: line {n}.',resumeBanner:'Material “{title}” is unfinished — {stage}',stageFinish:'Ready material',continueWithGemini:'Continue with Gemini',geminiKeyForTable:'Gemini builds the best study table. Add a Gemini key in Translation and table settings, or continue with the selected translator.',continueWith:'Continue with {p}',originLabel:'Source YouTube video (optional) — the material then opens on other devices too',finalOriginBound:'The source YouTube video is linked too: on other devices the material opens with it.',finalOriginFailed:'The source YouTube video could not be linked ({code}); the material works with the local file.',TASK_INPUT_INVALID:'Check the YouTube link: it was not recognised.',priceTableOnly:'Study table: ≈{rows} rows · ≈${usd} · usually {min} min. Recognition is already done.',finalNoSync:'“{title}” · {n} rows saved, but there is no sync with the video: ▶ buttons are unavailable.',readyFinal:'The material is ready: open it to study or edit.',resumeHide:'Hide',reviewTranscript:'Review and fix the transcript',reviewSkip:'Build without review',
      reviewNote:'You can fix the transcript now: the table is built from the corrected version, and ▶ buttons link to its cues.'},
    he:{stageMedia:'מדיה',stageTranscript:'תמלול',stageReview:'בדיקה',stageOf:'שלב {i} מתוך {n}',
      finalLine:'„{title}” · {n} שורות · ▶ ב־{m} · הסרטון מקושר ({kind})',finalKindLocal:'קובץ מקומי',finalStreamed:'הקול מתנגן מ-YouTube — האפליקציה לא שומרת עותק של ההקלטה; החומר ייפתח בכל מכשיר.',finalKindYoutube:'YouTube',
      finalMissing:'שורות בלי ▶: {k}: הטקסט שלהן לא תאם למשפטי התמלול.',finalLocal:'הסרטון שמור בדפדפן הזה: במכשיר אחר הנגן לא ימצא אותו.',
      openRoom:'פתיחה באולם הקריאה',openStudio:'פתיחה בסטודיו',
      TASK_MEDIA_CONTEXT_LOST:'הטקסט כבר לא תואם לתמלול הסרטון, ולכן הטבלה לא נבנית בלי הקישור. בדקו את התמלול והמשיכו.',
      TASK_TABLE_UNSEGMENTED:'הטבלה חזרה בלי מספרי משפטים, ולכן אי אפשר לקשר כפתורי ▶. המשיכו — חלקים בלי מספרים ייבנו שוב.',
      TASK_PLAYBACK_UNBOUND:'הכרטיס נשמר, אבל כפתורי ▶ לא קושרו. לחצו «המשך» כדי לקשר שוב, או בדקו את התמלול.',
      mismatchLine:'ההבדל הראשון: שורה {n}.',resumeBanner:'החומר „{title}” לא הושלם — {stage}',stageFinish:'חומר מוכן',continueWithGemini:'המשך עם Gemini',geminiKeyForTable:'Gemini בונה את טבלת הלימוד הטובה ביותר. הוסיפו מפתח Gemini בהגדרות התרגום והטבלה, או המשיכו עם המתרגם שנבחר.',continueWith:'המשך עם {p}',originLabel:'סרטון המקור ב־YouTube (לא חובה) — כך החומר ייפתח גם במכשירים אחרים',finalOriginBound:'גם סרטון המקור ב־YouTube מקושר: במכשירים אחרים החומר ייפתח איתו.',finalOriginFailed:'לא ניתן לקשר את סרטון המקור ב־YouTube ({code}); החומר עובד עם הקובץ המקומי.',TASK_INPUT_INVALID:'בדקו את הקישור ל־YouTube: הוא לא זוהה.',priceTableOnly:'טבלת לימוד: ≈{rows} שורות · ≈${usd} · בדרך כלל {min} דק׳. הזיהוי כבר בוצע.',finalNoSync:'„{title}” · {n} שורות נשמרו, אבל אין סנכרון עם הסרטון: כפתורי ▶ אינם זמינים.',readyFinal:'החומר מוכן: פתחו אותו כדי ללמוד או לערוך.',resumeHide:'הסתרה',reviewTranscript:'בדיקה ותיקון של התמלול',reviewSkip:'בנייה בלי בדיקה',
      reviewNote:'אפשר לתקן את התמלול עכשיו: הטבלה תיבנה מהגרסה המתוקנת, וכפתורי ▶ יקושרו למשפטים שלה.'}
  };
  for(const lang of Object.keys(journeyWords))Object.assign(words[lang],journeyWords[lang]);
  // Ф3б: перевод слов ИИ при сборке материала (владелец, 2026-10-12): по умолчанию выключен, выбор помнится.
  const wordGlossWords={
    ru:{stageWordgloss:'Перевод слов (ИИ)',detailWordGlossStart:'Перевод слов (ИИ): готовим {n} строк',wordGlossOption:'Перевод слов ИИ (Gemini) для подстрочника и ленты',wordGlossPrice:'≈${usd} · {n} слов',wordGlossPriceLink:'≈${usd} · около {n} слов по длительности',
      wordGlossNoKey:'Нужен ключ Gemini — без него подстрочник и лента покажут словарный перевод.',wordGlossHelp:'Gemini переводит каждое слово в контексте строки: ошибок около 2% против 7% у словаря. Перевод сохраняется с материалом и едет в экспорт.',
      detailWordGloss:'Перевод слов (ИИ): {d} из {n} строк',finalWordGloss:'Перевод слов ИИ: {c} из {n} строк.',
      finalWordGlossPartial:'Без перевода ИИ строк: {k} — для них показан словарный перевод. «Догрузить» не оплачивает готовые строки повторно.',
      finalWordGlossError:'Перевод слов ИИ не получен ({code}) — подстрочник и лента показывают словарный перевод.',wordGlossRetry:'Догрузить перевод слов (ИИ)'},
    en:{stageWordgloss:'Word translation (AI)',detailWordGlossStart:'Word translation (AI): preparing {n} rows',wordGlossOption:'AI word translation (Gemini) for the interlinear line and ribbon',wordGlossPrice:'≈${usd} · {n} words',wordGlossPriceLink:'≈${usd} · about {n} words by duration',
      wordGlossNoKey:'A Gemini key is required — without it the interlinear line and ribbon show the dictionary translation.',wordGlossHelp:'Gemini translates every word in the context of its row: about 2% errors against 7% for the dictionary. The translation is saved with the material and goes into the export.',
      detailWordGloss:'Word translation (AI): {d} of {n} rows',finalWordGloss:'AI word translation: {c} of {n} rows.',
      finalWordGlossPartial:'Rows without AI translation: {k} — they show the dictionary translation. “Fetch the rest” does not pay again for ready rows.',
      finalWordGlossError:'AI word translation was not received ({code}) — the interlinear line and ribbon show the dictionary translation.',wordGlossRetry:'Fetch the rest of the AI word translation'},
    he:{stageWordgloss:'תרגום מילים (בינה מלאכותית)',detailWordGlossStart:'תרגום מילים בבינה מלאכותית: מכינים {n} שורות',wordGlossOption:'תרגום מילים בבינה מלאכותית (Gemini) לשורת התרגום ולסרט המילים',wordGlossPrice:'≈${usd} · {n} מילים',wordGlossPriceLink:'≈${usd} · כ־{n} מילים לפי האורך',
      wordGlossNoKey:'נדרש מפתח Gemini — בלעדיו שורת התרגום וסרט המילים יציגו את תרגום המילון.',wordGlossHelp:'Gemini מתרגם כל מילה בהקשר של השורה: כ־2% שגיאות לעומת 7% במילון. התרגום נשמר עם החומר ונכלל בייצוא.',
      detailWordGloss:'תרגום מילים בבינה מלאכותית: {d} מתוך {n} שורות',finalWordGloss:'תרגום מילים בבינה מלאכותית: {c} מתוך {n} שורות.',
      finalWordGlossPartial:'שורות בלי תרגום בינה מלאכותית: {k} — בהן מוצג תרגום המילון. «השלמה» לא משלמת שוב על שורות מוכנות.',
      finalWordGlossError:'תרגום המילים בבינה מלאכותית לא התקבל ({code}) — שורת התרגום וסרט המילים מציגים את תרגום המילון.',wordGlossRetry:'השלמת תרגום המילים בבינה מלאכותית'}
  };
  for(const lang of Object.keys(wordGlossWords))Object.assign(words[lang],wordGlossWords[lang]);
  // Итог этапа на финальном экране — для любого готового материала, с медиа и без.
  function wordGlossLines(job){
    const w=job&&job.word_gloss;
    if(!w||!(job.state==='ready'||job.state==='cancelled'))return [];
    if(w.error&&!(Number(w.covered)>0))return [fill(t('finalWordGlossError'),{code:w.error})];
    const lines=[fill(t('finalWordGloss'),{c:Number(w.covered)||0,n:Number(w.rows)||0})];
    const missing=(Number(w.rows)||0)-(Number(w.covered)||0);
    if(missing>0)lines.push(fill(t('finalWordGlossPartial'),{k:missing}));
    return lines;
  }
  function wordGlossMissing(job){const w=job&&job.word_gloss;return !!(w&&(Number(w.rows)||0)>(Number(w.covered)||0));}
  // ── Модель этапов и живой детали ──
  // Правило одно: показываем ТОЛЬКО то, чему есть знаменатель. У одного ASR-вызова провайдер не
  // отдаёт доли выполненного — там честны лишь номер окна и время, но не проценты. У таблицы
  // знаменатель есть и он уже посчитан чанк-циклом (доказанное покрытие строк) — его и берём.
  const LINK_STAGES=['transcribing','translating','saved','bound'];
  const TEXT_STAGES=['imported','translating','saved','ready'];
  // Ведущий путь (владелец, 2026-09-24): медиа-материал — ссылка или локальный файл — проходит одну
  // шкалу от медиа до готового материала. Локальный файл входит в задачу уже с транскриптом.
  const MEDIA_STAGES=['media','transcript','review','translating','saved','bound','ready'];
  const PHASE_AT_MEDIA={imported:3,transcribing:1,transcribed:3,translating:3,table_ready:4,saving:4,saved:5,binding:5,bound:6,glossing:6,exporting:6,ready:6};
  // Часы этапа живут под именем фазы журнала, а не под именем пункта шкалы.
  // Пункт шкалы покрывает НЕСКОЛЬКО фаз журнала: «Сохранение карточки» — это saving+saved, «Привязка
  // видео» — binding+bound. Раньше часы брали одну соседнюю фазу и показывали 0:40 сохранения, которое
  // шло 6:44 (сборка владельца 2026-10-12). Часы этапа = сумма его фаз.
  const CLOCK_PHASE={transcript:['transcribing'],translating:['translating','table_ready'],saved:['saving','saved'],bound:['binding','bound'],wordgloss:['glossing'],ready:['exporting','ready']};
  function isMediaJob(job){const input=job&&job.input;if(!input)return false;if(input.youtube_source)return true;
    const meta=(job.transcript&&job.transcript.import_meta)||input.import_meta;return !!(meta&&meta.media_package_ref);}
  // Куда попадает каждая фаза журнала на шкале этапов.
  const PHASE_AT={imported:0,transcribing:0,transcribed:1,translating:1,table_ready:2,saving:2,saved:3,binding:3,bound:4,glossing:4,exporting:4,ready:4};
  // Время каждого этапа берётся из журнала задачи: он переживает перезагрузку и возобновление,
  // поэтому итог показывает, сколько ЭТАП реально занял, а не сколько открыт диалог.
  function stageElapsedSec(job,key,now){
    if(Array.isArray(key)){
      const parts=key.map(k=>stageElapsedSec(job,k,now)).filter(v=>v!=null);
      return parts.length?parts.reduce((a,b)=>a+b,0):null;
    }
    const rec=job&&job.stage_times&&job.stage_times[key];
    // Числовая проверка, а не истинность: startedAt=0 — законная метка, и на falsy-проверке
    // часы этапа молча исчезали.
    if(!rec||!Number.isFinite(Number(rec.startedAt)))return null;
    const end=rec.endedAt||now||Date.now();
    return Math.max(0,Math.round((end-rec.startedAt)/1000));
  }
  function stageModel(job,opts){
    const now=(opts&&opts.now)||Date.now();
    const media=isMediaJob(job);
    const base=media?MEDIA_STAGES:TEXT_STAGES;
    // Ф3б: перевод слов ИИ — свой пункт шкалы перед готовым материалом, только когда на него дано согласие.
    const gloss=!!(job&&job.input&&job.input.word_gloss_ai&&job.input.word_gloss_ai.enabled);
    const gi=base.length-1;
    const stages=gloss?[...base.slice(0,gi),'wordgloss',base[gi]]:base;
    // У ссылки до распознавания текущий этап — транскрипт; у файла транскрипт уже есть.
    const table=media?(job.input.youtube_source&&(job.phase==='imported'||!job.phase)?{...PHASE_AT_MEDIA,imported:1}:PHASE_AT_MEDIA):PHASE_AT;
    const at=table[job&&job.phase];
    let reached=Number.isInteger(at)?at:0;
    if(gloss)reached=['exporting','ready'].includes(job.phase)?gi+1:(job.phase==='glossing'||reached>=gi?gi:reached);
    const finished=job&&(job.state==='ready'||job.phase==='ready'||(!media&&job.phase==='bound'));
    const stalled=job&&(job.state==='paused'||job.state==='cancelled');
    return stages.map((key,i)=>({
      key,
      label:t(media&&key==='ready'?'stageFinish':'stage'+key.charAt(0).toUpperCase()+key.slice(1)),
      mark:mark(i),
      markLabel:t('mark'+mark(i).charAt(0).toUpperCase()+mark(i).slice(1)),
      elapsedSec:stageElapsedSec(job,CLOCK_PHASE[key]||key,now),
      elapsedText:stageElapsedSec(job,CLOCK_PHASE[key]||key,now)==null?null:clockShort(stageElapsedSec(job,CLOCK_PHASE[key]||key,now)),
    }));
    function mark(i){return finished?'done':i<reached?'done':i===reached?(stalled?'stalled':'current'):'pending';}
  }
  // Узкий экран: одна строка «Этап 4 из 7 · Таблица» вместо семи пунктов.
  function stageSummary(model){
    const list=Array.isArray(model)?model:[];
    let i=list.findIndex(s=>s.mark==='current'||s.mark==='stalled');
    if(i<0)i=list.every(s=>s.mark==='done')?list.length-1:0;
    return fill(t('stageOf'),{i:i+1,n:list.length})+' · '+(list[i]?list[i].label:'');
  }
  // ⑦ Итог: сколько строк, у скольких ▶, чего нет и где живёт локальное видео.
  function finishLines(job){
    const proof=job&&job.playback_proof;
    if(!job||job.state!=='ready'||!proof)return [];
    // Название изолировано (FSI…PDI): русское имя в ивритской строке не переставляет соседние числа.
    // Ф1.2b: a recording that plays from its YouTube link keeps no copy — it is not «a local file».
    const streamed=!!(job.input&&job.input.import_meta&&job.input.import_meta.audio&&job.input.import_meta.audio.media&&job.input.import_meta.audio.media.playback==='youtube');
    const lines=[fill(t('finalLine'),{title:'\u2068'+job.input.title+'\u2069',n:proof.total_rows,m:proof.bound_rows,
      kind:t(proof.kind==='youtube'||streamed?'finalKindYoutube':'finalKindLocal')})];
    // Ноль ▶ (часы распознавания не подтверждены) — не «видео привязано»: говорим, чего нет.
    if(!(Number(proof.bound_rows)>0))return [fill(t('finalNoSync'),{title:'\u2068'+job.input.title+'\u2069',n:proof.total_rows})];
    if(Number(proof.missing_rows)>0)lines.push(fill(t('finalMissing'),{k:proof.missing_rows}));
    if(streamed)lines.push(t('finalStreamed'));
    else if(job.youtube_origin_bound===true)lines.push(t('finalOriginBound'));
    else if(job.youtube_origin_bound===false)lines.push(fill(t('finalOriginFailed'),{code:job.youtube_origin_error||'—'}));
    else if(proof.kind==='local')lines.push(t('finalLocal'));
    return lines;
  }
  // Цена качества объявляется там же, где успех: пробел допустим, молчание о нём — нет.
  function qualityNotes(job){
    const rows=(job&&job.table&&job.table.rows)||[];
    const restored=rows.filter(r=>r&&r.source_recovery),notes=[];
    const timingCoverage=job?.transcript?.timing?.diagnosis?.coverage;
    if(timingCoverage&&timingCoverage.playable<timingCoverage.total){
      const messages={ru:'Воспроизведение доступно для {n} из {total} реплик. Для остальных нужна проверенная разметка времени.',en:'Replay is available for {n} of {total} utterances. The rest need verified timing.',he:'הפעלה זמינה ל־{n} מתוך {total} קטעים. לשאר נדרש תזמון בדוק.'};
      notes.push(fill(messages[document.documentElement.lang]||messages.ru,{n:timingCoverage.playable,total:timingCoverage.total}));
    }
    if(job&&job.transcript&&job.transcript.blind){
      const timing=job.transcript.timing||{};
      const text={
        ru:'Видео и таблица сохранены, но повторение строк недоступно: таймкоды распознавания не прошли проверку. Для синхронизации нужна проверенная разметка времени. Повторное распознавание автоматически не запускается.',
        en:'Video and table are saved, but row replay is unavailable: recognition timestamps failed validation. Synchronization needs verified timestamps. Recognition will not restart automatically.',
        he:'הסרטון והטבלה נשמרו, אך הפעלת שורות אינה זמינה: חותמות הזמן לא עברו בדיקה. לסנכרון נדרשים זמנים בדוקים. זיהוי הדיבור לא יופעל שוב אוטומטית.'
      };
      notes.push(text[document.documentElement.lang]||text.ru);
      if(Number.isFinite(timing.medianErrorSec)){
        const detail={ru:'Проверка: {n} совпавших фрагментов; медианное расхождение {sec} с. Это не рекомендуемое смещение.',en:'Check: {n} matching excerpts; median discrepancy {sec} s. This is not a recommended offset.',he:'בדיקה: {n} קטעים תואמים; הפרש חציוני {sec} שניות. זה אינו היסט מומלץ.'};
        notes.push(fill(detail[document.documentElement.lang]||detail.ru,{n:timing.matched||0,sec:Math.abs(timing.medianErrorSec)}));
      }
    }
    const n=rows.filter(r=>r&&r.niqqud_status==='not_vocalized'&&!r.source_recovery).length;
    // An ASR draft for the assistant: Dicta did not point these rows; the assistant's «Перевод» order points them.
    if(n)notes.push(fill(t(job&&job.input&&job.input.provider==='assistant'?'unvocalizedDraftNote':'unvocalizedNote'),{n}));
    if(job?.input?.provider==='assistant'){
      const pending=rows.filter(r=>r&&!r.translit&&!r.translit_ru).length;
      const lang=document.documentElement.lang;
      if(pending>n)notes.push(fill(({ru:'Транслитерация ждёт проверки огласовок наставником в {n} строках.',en:'Transliteration awaits a vowel review by your assistant in {n} rows.',he:'התעתיק ממתין לבדיקת הניקוד בידי העוזר ב־{n} שורות.'})[lang]||'Transliteration pending ({n})',{n:pending}));
    }
    if(restored.length)notes.push(fill(t('recoveredNote'),{n:restored.length}));
    const missing=restored.filter(r=>!r.he_niqqud||!r.translit).length;
    if(missing)notes.push(fill(t('recoveryMissing'),{n:missing}));
    return notes;
  }
  function clockShort(sec){const s=Math.max(0,Math.round(Number(sec)||0));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
  // Владелец, 2026-10-18: общее время сборки — и во время прогона, и в итоге. Это сумма часов
  // всех фаз журнала (паузы между возобновлениями не считаются), а не время открытого окна.
  function totalElapsedSec(job,now){
    const times=job&&job.stage_times;if(!times||typeof times!=='object')return null;
    const keys=Object.keys(times);if(!keys.length)return null;
    const sum=stageElapsedSec(job,keys,now);
    return sum==null?null:sum;
  }
  function clockLong(sec){const s=Math.max(0,Math.round(Number(sec)||0)),h=Math.floor(s/3600);
    return h?h+':'+String(Math.floor(s%3600/60)).padStart(2,'0')+':'+String(s%60).padStart(2,'0'):clockShort(s);}
  function totalLine(job,now){
    const sec=totalElapsedSec(job,now);if(sec==null)return '';
    const done=job.state==='ready'||job.phase==='ready';
    return fill(t(done?'totalDone':'totalRunning'),{time:clockLong(sec)});
  }
  function liveDetail(job,live){
    const l=live||{},phase=job&&job.phase;
    // Молчаливый повтор перестаёт быть молчаливым: у ожидания есть причина, номер попытки и срок.
    if(l.retry&&(phase==='transcribing'||phase==='translating')){
      // Замороженную вкладку не лечит ожидание: пока её не вернут на передний план, ждать нечего.
      if(l.retry.needsForeground)return {percent:null,text:t('detailForeground')};
      const dict=words[document.documentElement.lang]||words.ru;
      const why=dict['cause'+l.retry.code]||dict.causeYT_FAILED;
      return {percent:null,text:fill(t('detailRetry'),{i:l.retry.attempt,n:l.retry.attempts,sec:l.retry.waitSec,why})};
    }
    if(phase==='transcribing'&&l.asr){
      const total=Number(l.asr.total)||1,index=(Number(l.asr.index)||0)+1;
      const elapsed=clockShort(l.asr.elapsedSec);
      // Внутри окна долей нам никто не сообщает, но ЗАКОНЧЕННЫЕ окна — настоящий знаменатель.
      // У единственного окна шкалы нет, и рисовать её было бы выдумкой.
      const percent=total>1?Math.round((Number(l.asr.index)||0)*100/total):null;
      return {percent,text:total>1?fill(t('detailWindow'),{i:index,n:total,time:elapsed}):fill(t('detailElapsed'),{time:elapsed})};
    }
    if(phase==='translating'&&l.table&&l.table.kind==='vocalize'){
      const ready=Number(l.table.readyRows)||0,total=Number(l.table.totalRows)||0;
      return {percent:total>0?Math.round(ready*100/total):null,text:fill(t(l.table.step==='dicta'?'detailDicta':'detailVocalize'),{ready,total})};
    }
    if(phase==='translating'&&l.table){
      const ready=Number(l.table.readyRows)||0,total=Number(l.table.totalRows)||0;
      const percent=total>0?Math.round(ready*100/total):null;
      // Номер куска телеметрия отдаёт уже 1-based — прибавлять нечего. Зажимаем в диапазон,
      // потому что стартовый снимок из кеша приходит 0-based и «кусок 0» читался бы бессмыслицей.
      const chunks=Number(l.table.chunks)||1;
      const chunk=Math.min(Math.max(1,Number(l.table.chunk)||1),chunks);
      const rows=fill(t('detailRows'),{ready,total,chunk,chunks});
      // Счётчик стоит минутами, пока первая порция не пришла целиком: без объяснения новичок
      // принимает это за зависание (владелец, 2026-10-18: 0 из 914 почти 6 минут).
      if(ready===0&&total>0)return {percent,text:rows+'. '+fill(t('detailChunkWait'),{size:Math.max(1,Math.round(total/chunks))})};
      return {percent,text:rows};
    }
    if(phase==='glossing'&&l.gloss&&!(Number(l.gloss.done)>0)&&Number(l.gloss.total)>0){
      return {percent:0,text:fill(t('detailWordGlossStart'),{n:Number(l.gloss.total)})};
    }
    if(phase==='glossing'&&l.gloss){
      const done=Number(l.gloss.done)||0,total=Number(l.gloss.total)||0;
      return {percent:total>0?Math.round(done*100/total):null,text:fill(t('detailWordGloss'),{d:done,n:total})};
    }
    // Пока провайдер не прислал ни одного сигнала, единственная честная динамика — время работы.
    if(job&&job.state==='running'&&l.elapsedSec!=null){
      // Оценка времени — обещание. Когда прогон его перерос, экран обязан сказать это сам. Пока
      // прогон укладывается — молчим: голое время уже показано часами самого этапа.
      const slow=l.expectedSec&&l.elapsedSec>Number(l.expectedSec);
      return slow?{percent:null,text:fill(t('detailSlow'),{time:clockShort(l.elapsedSec)})}:{percent:null,text:''};
    }
    return {percent:null,text:''};
  }
  // Возобновляемая задача обязана сказать, что уже оплачено: иначе «Продолжить» выглядит как
  // «заплатить снова», и человек тянет с решением или начинает заново то, что уже куплено.
  function paidNotes(job){
    if(!job||job.state==='ready'||job.phase==='ready')return [];
    const t2=job.transcript;
    if(!t2||!String(t2.text||'').trim())return [];
    return [t('paidTranscript')];
  }
  // ── A: готовность видна, даже когда на вкладку не смотрят ──
  // Заголовок вкладки — чужая собственность: трогаем его ТОЛЬКО пока вкладка скрыта, и
  // возвращаем прежний, как только человек вернулся. Иначе наш след остаётся жить в его окне.
  function titleNotice(job){
    if(!job)return null;
    if(job.state==='ready'||job.phase==='ready')return t('titleReady');
    if(job.state==='paused'||job.state==='cancelled'||job.error)return t('titleStopped');
    return null;
  }
  let titleRestore=null;
  function applyTitleNotice(doc,job){
    const d=doc||(typeof document!=='undefined'?document:null);
    if(!d)return;
    const notice=titleNotice(job);
    const hidden=d.hidden===true||d.visibilityState==='hidden';
    if(!notice||!hidden)return;
    if(titleRestore)return;                       // уже объявлено — второй раз не наслаиваем
    const original=String(d.title||'');
    titleRestore=()=>{
      d.title=original;titleRestore=null;
      if(typeof d.removeEventListener==='function')d.removeEventListener('visibilitychange',onVisible);
    };
    function onVisible(){ if(d.hidden!==true&&d.visibilityState!=='hidden'&&titleRestore)titleRestore(); }
    d.title=notice+' · '+original;
    if(typeof d.addEventListener==='function')d.addEventListener('visibilitychange',onVisible);
  }
  // Возобновление обязано отчитаться. Молчаливый отказ журнала = уже оплаченные куски считаются
  // заново, и на экране это неотличимо от обычного старта (разбор прогона владельца 2026-09-11).
  function resumeNote(live){
    const r=(live||{}).resume;
    if(!r)return '';
    if(Number(r.from)>0)return fill(t('resumeFrom'),{from:Number(r.from),of:Number(r.of)||0});
    if(!r.reason||r.reason==='NO_JOURNAL')return '';   // журнала не было — сообщать не о чем
    // Первый запуск задачи: журнал с другим текстом — журнал другого материала, а не отказ этого.
    if((live||{}).firstRun&&Array.isArray(r.changed)&&r.changed.includes('text'))return '';
    const changed=Array.isArray(r.changed)?r.changed.map(key=>t('field'+key)).filter(Boolean):null;
    return changed&&changed.length?fill(t('resumeRefused'),{what:changed.join(', ')}):t('resumeRefusedUnknown');
  }
  // Требование среды, а не пожелание: Chrome замораживает фоновую вкладку и обрывает висящий
  // запрос. Говорим об этом ДО трат и только там, где сборка действительно длинная.
  function foregroundNote(estimate){
    const chunks=Number(estimate&&estimate.table&&estimate.table.chunks)||0;
    return chunks>1?t('foregroundNote'):'';
  }
  function fill(template,values){return String(template||'').replace(/\{(\w+)\}/g,(m,k)=>values[k]==null?m:String(values[k]));}
  // Живой прогресс приходит СОБЫТИЯМИ от тех, кто его действительно считает: ASR-модуль знает
  // номер окна, чанк-цикл таблицы — доказанное покрытие строк. Второго счётчика не заводим.
  let liveState={},liveTimer=null,liveDialog=null;
  // Вердикт журнала переживает конец прогона: это итог, а не мгновенный сигнал прогресса —
  // человек должен видеть «продолжено с куска N» и на готовом экране. Гасится он только
  // стартом СЛЕДУЮЩЕГО прогона, у которого будет свой вердикт.
  function liveReset(){const keep=liveState.expectedSec,resume=liveState.resume,first=liveState.firstRun;liveState={};if(keep)liveState.expectedSec=keep;if(resume)liveState.resume=resume;if(first)liveState.firstRun=first;if(liveTimer){clearInterval(liveTimer);liveTimer=null;}}
  // Ретрай гасим и при получении любого следующего сигнала прогресса.
  // ВСЕГДА перерисовываем из САМОГО СВЕЖЕГО состояния задачи (d.__job обновляет showTask на каждом
  // переходе фазы). Наблюдение 2026-09-11: таймер держал объект, захваченный ДО старта прогона, и
  // четыре минуты работы выглядели на экране как «остановлено» с пустой строкой под этапами.
  function liveRepaint(){
    if(!liveDialog||!liveDialog.isConnected||!liveDialog.__paintStages||!liveDialog.__job)return;
    liveDialog.__paintStages(liveDialog.__job,liveState);
  }
  function liveAttach(d){
    liveDialog=d;liveState.startedAt=Date.now();
    if(liveTimer)clearInterval(liveTimer);
    // Секундомер — единственная честная «динамика» там, где провайдер долей не сообщает.
    liveTimer=setInterval(()=>{
      const sec=Math.round((Date.now()-liveState.startedAt)/1000);
      liveState.elapsedSec=sec;
      if(liveState.asr)liveState.asr.elapsedSec=sec;
      if(liveState.table)liveState.table.elapsedSec=sec;
      if(liveState.retry){
        liveState.retry.waitSec=Math.max(0,Math.round((liveState.retry.until-Date.now())/1000));
        if(liveState.retry.waitSec<=0)liveState.retry=null;
      }
      liveRepaint();
    },1000);
  }
  function onAsrProgress(event){
    const at=event.detail&&event.detail.at;
    if(!at)return;
    liveState.retry=null;
    liveState.asr={index:Number(at.index)||0,total:Number(at.total)||1,elapsedSec:liveState.asr?liveState.asr.elapsedSec:0};
    liveState.startedAt=liveState.startedAt||Date.now();
    liveRepaint();
  }
  function onTableProgress(event){
    const s2=event.detail||{};
    liveState.retry=null;
    liveState.table={kind:s2.kind||null,step:s2.step||null,chunk:Number(s2.chunk)||0,chunks:Number(s2.chunks)||1,
      readyRows:Number(s2.readyRows)||0,totalRows:Number(s2.totalRows)||0,elapsedSec:liveState.table?liveState.table.elapsedSec:0};
    liveRepaint();
  }
  function onWordGlossProgress(event){
    const x=event.detail||{};liveState.retry=null;
    liveState.gloss={done:Number(x.done)||0,total:Number(x.total)||0};
    liveRepaint();
  }
  function onRetry(event){
    const r=event.detail&&event.detail.at;
    if(!r)return;
    liveState.retry={code:String(r.code||''),attempt:Number(r.attempt)||1,attempts:Number(r.attempts)||1,
      needsForeground:!!r.needsForeground,
      until:Date.now()+(Number(r.waitMs)||0),waitSec:Math.round((Number(r.waitMs)||0)/1000)};
    liveRepaint();
  }
  // Вердикт журнала таблицы: продолжили с куска N либо журнал не подошёл и почему.
  function onResume(event){
    const r=event.detail&&event.detail.at;
    if(!r)return;
    liveState.resume={from:Number(r.from)||0,of:Number(r.of)||0,reason:r.reason||null,
      changed:Array.isArray(r.changed)?r.changed.slice():null};
    liveRepaint();
  }
  if(typeof window!=='undefined'&&window.addEventListener){
    window.addEventListener('youtube-asr-retry',onRetry);
    window.addEventListener('youtube-asr-progress',onAsrProgress);
    window.addEventListener('table-job-progress',onTableProgress);
    window.addEventListener('table-job-retry',onRetry);
    window.addEventListener('table-job-resume',onResume);
    window.addEventListener('word-gloss-progress',onWordGlossProgress);
  }
  function ready(){if(!operations)throw new Error('TASK_UI_NOT_READY');if(!store){store=LearningMaterialTask.createStore();runner=LearningMaterialTask.createRunner(store,operations);}return store;}
  function element(tag,content){const el=document.createElement(tag);if(content)el.textContent=content;return el;}
  function dialog(title){if(currentDialog)currentDialog.close();const d=element('dialog');d.className='study-source-dialog';d.setAttribute('aria-label',title);d.append(element('h2',title));const focus=document.activeElement;d.addEventListener('close',()=>{d.remove();if(currentDialog===d)currentDialog=null;if(focus&&focus.isConnected)focus.focus();});document.body.append(d);d.showModal();currentDialog=d;return d;}
  function button(parent,label,fn){const b=element('button',label);b.type='button';b.onclick=fn;parent.append(b);return b;}
  // Владелец, 2026-10-18: «Вернуться и настроить Gemini» закрывало это окно до создания задачи,
  // и вернуться к уже распознанному транскрипту было некуда. Ключ вводится здесь же; кнопка
  // настроек остаётся лишь там, где Студия не умеет сохранить ключ сама.
  function geminiKeyRow(d,before,onSaved){
    if(typeof operations.saveGeminiKey!=='function')return null;
    const row=element('div');row.className='lmt-key-row';
    const hint=element('p',t('keyHere'));hint.className='lmt-price-note';
    const input=element('input');input.type='password';input.autocomplete='off';input.spellcheck=false;input.dir='ltr';
    input.placeholder='AIza… / AQ.…';input.setAttribute('aria-label',t('keyLabel'));
    const error=element('p','');error.setAttribute('role','alert');error.hidden=true;
    const save=button(row,t('keySave'),async()=>{save.disabled=true;error.hidden=true;
      try{
        if(!await operations.saveGeminiKey(String(input.value||'').trim())){error.textContent=t('keyBad');error.hidden=false;save.disabled=false;return;}
        input.value='';await onSaved();
      }catch(_){error.textContent=t('keyBad');error.hidden=false;save.disabled=false;}});
    save.className='btn-primary';row.insertBefore(input,save);
    d.insertBefore(hint,before);d.insertBefore(row,before);d.insertBefore(error,before);
    return row;
  }
  async function showTask(job,d){
    d=d||dialog(t('title'));d.replaceChildren(element('h2',job.input.title));sourceLink(d,job.input);
    // Финал медиа-материала говорит об учёбе, а не о ZIP: пакет остаётся второстепенной кнопкой.
    const finalReady=job.state==='ready'&&!!job.playback_proof;
    const status=element('p',job.state==='running'?'':t(finalReady?'readyFinal':job.state));status.setAttribute('role','status');d.append(status);
    // Этапы с состояниями и живая деталь ТЕКУЩЕГО этапа. Полоса рисуется только когда у
    // прогресса есть настоящий знаменатель (доказанные строки таблицы); у одного ASR-вызова его
    // нет, и придумывать проценты там нельзя — это то же враньё, что и подделанные метки.
    const steps=element('ol');steps.className='lmt-stages';
    // Узкий экран показывает одну строку вместо семи пунктов (CSS прячет список, не эту строку).
    const summary=element('p');summary.className='lmt-stage-summary';
    const detail=element('p');detail.className='lmt-detail';detail.setAttribute('role','status');
    const bar=document.createElement('progress');bar.className='lmt-bar';bar.max=100;bar.hidden=true;
    // Отдельная строка под деталью: вердикт журнала живёт весь прогон, а деталь перерисовывается
    // каждым сигналом прогресса и стёрла бы его через секунду.
    const resumed=element('p');resumed.className='lmt-resume-note';resumed.hidden=true;
    const total=element('p');total.className='lmt-total';total.hidden=true;
    function paintStages(current,live){
      steps.replaceChildren();
      for(const stage of stageModel(current)){
        const li=element('li',stage.label);li.dataset.mark=stage.mark;
        // Часы этапа стоят рядом с самим этапом: и пока он идёт, и когда закончился.
        if(stage.elapsedText){const clk=element('span',stage.elapsedText);clk.className='lmt-stage-clock';li.append(clk);}
        const word=element('span',stage.markLabel);word.className='lmt-mark-word';li.append(word);
        li.setAttribute('aria-current',stage.mark==='current'?'step':'false');
        steps.append(li);
      }
      summary.textContent=stageSummary(stageModel(current));
      total.textContent=totalLine(current);total.hidden=!total.textContent;
      const info=liveDetail(current,live||{});
      detail.textContent=info.text||'';
      const note=resumeNote(live||{});
      resumed.textContent=note;resumed.hidden=!note;
      if(info.percent==null){bar.hidden=true;bar.removeAttribute('value');}
      else{bar.hidden=false;bar.value=info.percent;bar.textContent=info.percent+'%';}
    }
    paintStages(job,liveState);
    const scale=element('div');scale.className='lmt-scale';scale.append(summary,steps,total);
    d.append(scale,detail,bar,resumed);
    const finish=finishLines(job);
    if(finish.length){const box=element('div');box.className='lmt-final';box.setAttribute('role','status');
      finish.forEach((line,i)=>{const p=element(i?'p':'strong',line);box.append(p);});d.append(box);}
    const glossLines=wordGlossLines(job);
    if(glossLines.length){const box=element('div');box.className='lmt-final lmt-word-gloss';box.setAttribute('role','status');
      glossLines.forEach(line=>box.append(element('p',line)));d.append(box);}
    d.__paintStages=paintStages;d.__job=job;
    // Отозванные часы — факт материала, а не деталь прогона: он виден там же, где итог.
    for(const note of paidNotes(job)){const q=element('p',note);q.className='lmt-paid-note';d.append(q);}
    for(const note of qualityNotes(job)){const q=element('p',note);q.className='lmt-quality-note';d.append(q);}
    const asrFailure=job.asr_checkpoint&&job.asr_checkpoint.failure;
    const recoverableOther=job.error==='ASR_BLOCKED'&&asrFailure&&asrFailure.provider_detail
      &&(asrFailure.provider_detail.finish_reason==='OTHER'||asrFailure.provider_detail.block_reason==='OTHER')
      &&!['SAFETY','PROHIBITED_CONTENT','BLOCKLIST','SPII','RECITATION'].includes(asrFailure.provider_detail.finish_reason)
      &&!['SAFETY','PROHIBITED_CONTENT','BLOCKLIST','SPII','RECITATION'].includes(asrFailure.provider_detail.block_reason);
    const alternateAvailable=job.error==='ASR_OTHER_EXHAUSTED'&&asrFailure&&asrFailure.failed_window
      &&!(job.asr_checkpoint.alternate_attempts||[]).some(item=>JSON.stringify(item.window)===JSON.stringify(asrFailure.failed_window)&&item.index===asrFailure.index);
    if(job.error){const named=alternateAvailable?({ru:'Gemini не распознал даже короткий фрагмент. Готовые части сохранены; можно один раз попробовать другую модель только для этого фрагмента.',en:'Gemini could not recognize even a short clip. Completed parts are saved; another model can be tried once for this clip only.',he:'Gemini לא הצליח לתמלל גם מקטע קצר. החלקים שהושלמו נשמרו; אפשר לנסות מודל אחר פעם אחת רק למקטע זה.'}[document.documentElement.lang]||''):recoverableOther?({ru:'Gemini остановил распознавание без указания причины. Готовые окна сохранены; продолжим с разделением проблемного фрагмента.',en:'Gemini stopped recognition without a specific reason. Completed windows are saved; continue by splitting only the failed section.',he:'Gemini עצר את התמלול בלי לציין סיבה. המקטעים שהושלמו נשמרו; נמשיך בחלוקת המקטע שנכשל.'}[document.documentElement.lang]||''):t('mismatch_'+job.error_reason)||(words[document.documentElement.lang]||words.ru)[job.error];const error=element('p',named||t('error'));error.setAttribute('role','alert');d.append(error);if(job.error==='ASR_BLOCKED'&&!recoverableOther){const hint=element('p',({ru:'Повтор этого же запроса отключён: он снова потратит квоту и получит тот же отказ. Используйте подготовленную MP4-копию через «С устройства».',en:'Repeating the same request is disabled: it would spend quota again and receive the same refusal. Use the prepared MP4 copy via “From device”.',he:'הפעלה חוזרת של אותה בקשה הושבתה: היא תצרוך שוב מכסה ותקבל אותה סירוב. השתמשו בעותק MP4 המוכן דרך „מהמכשיר”.'}[document.documentElement.lang]||''));hint.className='lmt-quality-note';d.append(hint);}const details=element('details');const failure=asrFailure;const provider=failure&&failure.provider_detail;const diagnostic=job.error+(job.error_reason?': '+job.error_reason:'')+(provider&&(provider.block_reason||provider.finish_reason)?' · '+(provider.block_reason||provider.finish_reason):'');details.append(element('summary',({ru:'Подробности',en:'Details',he:'פרטים'})[document.documentElement.lang]||'Details'),element('code',diagnostic));d.append(details);}
    if(job.error==='TASK_MEDIA_CONTEXT_LOST'&&/:\d+$/.test(String(job.error_reason||''))){
      const q=element('p',fill(t('mismatchLine'),{n:String(job.error_reason).split(':').pop()}));q.className='lmt-quality-note';d.append(q);}
    // Ф1.2c: the assistant's «Перевод» order is the next step of this material — its state stands here too.
    if(job.state==='ready'&&job.saved_text_id&&job.input&&job.input.provider==='assistant'&&window.AssistantStudio&&typeof window.AssistantStudio.mountTranslationPlaque==='function'){
      try{window.AssistantStudio.mountTranslationPlaque(d,()=>job.saved_text_id);}catch(_){}}
    const actions=element('div');actions.className='study-source-actions';d.append(actions);
    // ⑦ Готово: пользователь сам выбирает, учиться или править; задача закрывается его выбором.
    const finale=job.state==='ready'&&job.saved_text_id&&job.playback_proof&&operations.openInRoom&&operations.openInStudio;
    if(finale){
      const room=button(actions,t('openRoom'),async()=>{try{await operations.openInRoom(job);d.close();}catch(_){status.textContent=t('error');}});
      room.className='btn-primary';
      button(actions,t('openStudio'),async()=>{try{await operations.openInStudio(job);d.close();}catch(_){status.textContent=t('error');}});
    }
    if(job.state==='ready'&&wordGlossMissing(job)&&!runner.isRunning(job.id)&&operations.glossWords){
      const more=button(actions,t('wordGlossRetry'),async()=>{more.disabled=true;
        try{await showTask(await LearningMaterialTask.retryWordGloss(store,operations,job.id),d);}
        catch(_){more.disabled=false;status.textContent=t('error');}});
    }
    if(runner.isRunning(job.id))button(actions,t('cancel'),async()=>{await runner.cancel(job.id);status.textContent=t('stopping');});
    // A provider policy/safety block is terminal for this exact URL. Re-running the same paid
    // request cannot heal it; completed ASR windows remain exportable in the task checkpoint.
    else if(job.state!=='ready'&&(job.error!=='ASR_BLOCKED'||recoverableOther)&&(job.error!=='ASR_OTHER_EXHAUSTED'||alternateAvailable)&&!(job.error==='TASK_SOURCE_MISMATCH'&&job.error_reason))button(actions,t('resume'),()=>execute(job.id,d));
    // Владелец, 2026-09-25: остановленная задача без таблицы переходит на Gemini из своего же окна
    // и продолжает с того же места — транскрипт не оплачивается заново, окно закрывать не нужно.
    if(canSwitchToGemini(job)&&!runner.isRunning(job.id)){
      if(operations.hasGeminiKey&&operations.hasGeminiKey()){
        const go=button(actions,t('continueWithGemini'),async()=>{
          go.disabled=true;
          try{
            await operations.selectGemini();
            const selected=operations.capture();
            await LearningMaterialTask.switchTranslationProvider(store,job.id,'gemini',selected.model,go.__quote?{table_quote:go.__quote}:undefined);
            await execute(job.id,d);
          }catch(error){go.disabled=false;const note=element('p',t(error.code||error.message)||String(error.code||error.message||error));note.setAttribute('role','alert');d.append(note);}
        });
        go.className='btn-primary';actions.insertBefore(go,actions.children[0]);
        // Цена — на самой кнопке: согласие на неё и есть нажатие, второго окна посреди сборки нет.
        if(operations.estimateTable&&isMediaJob(job))(async()=>{try{const e=await operations.estimateTable({...job.input,provider:'gemini'});
          if(e&&e.table){go.__quote=e.table;go.textContent=t('continueWithGemini')+' · ≈$'+money(e.table.highUsd);}}catch(_){}})();
      }else if(!geminiKeyRow(d,actions,async()=>{await showTask(await store.get(job.id),d);}))button(actions,t('openTranslationSettings'),()=>{d.close();operations.openTranslationSettings();});
    }
    if(job.error==='TASK_SOURCE_MISMATCH'&&!runner.isRunning(job.id)){
      if(!job.error_reason||job.error_reason==='table')button(actions,t('reviewSource'),()=>showSourceReview(job.id,d));
    }
    // Owner, 2026-12-16: a ready material had six buttons. Open in the Room / in the Studio and Close stay;
    // the downloads and «remove from the list» go under «Ещё».
    const rare=finale?(()=>{const det=element('details');det.className='lmt-more';const sum=element('summary',t('more'));det.append(sum);
      const box=element('div');box.className='study-source-actions';det.append(box);d.append(det);return box;})():null;
    if(job.transcript||job.table)button(rare||actions,t('exportResults'),()=>{
      const blob=new Blob([JSON.stringify(LearningMaterialTask.safe(job),null,2)],{type:'application/json'});
      const url=URL.createObjectURL(blob),a=element('a');a.href=url;a.download='material-task-'+job.id+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
    });
    if(job.package){button(rare||actions,t('download'),async()=>{try{await operations.download(job);status.textContent=t('downloaded');}catch(_){status.textContent=t('error');}});}
    if(job.saved_text_id&&job.input?.fresh_synthetic_pilot===true){
      const pilotId=job.fresh_media_pilot_receipt?.id;
      if(typeof pilotId==='string'&&/^fm-[a-f0-9]{32}$/.test(pilotId)){
        const pilotLink=element('a',({ru:'Открыть тестовый урок в Зале',en:'Open the test lesson in the Hall',he:'פתיחת שיעור הבדיקה בחדר הקריאה'})[document.documentElement.lang]||'Open the test lesson in the Hall');
        pilotLink.href='/library.html?fresh_media_v1='+pilotId;pilotLink.id='lmtFreshSyntheticHallLink';
        actions.append(pilotLink);
      }else{
        actions.append(element('p',({ru:'Урок сохранён локально. Тестовая доставка не подтверждена.',en:'Lesson saved locally. Test delivery was not confirmed.',he:'השיעור נשמר מקומית. המסירה לבדיקה לא אושרה.'})[document.documentElement.lang]||'Lesson saved locally. Test delivery was not confirmed.'));
      }
    }
    if(job.saved_text_id&&!finale)button(actions,t('open'),async()=>{try{await operations.openMaterial(job);d.close();}catch(_){status.textContent=t('error');}});
    if(job.saved_text_id&&!finale&&job.transcript?.timing?.verdict!=='verified'&&window.StudyTimingRepair)button(actions,
      ({ru:'Восстановить синхронизацию',en:'Restore synchronization',he:'שחזור סנכרון'}[document.documentElement.lang]||'Restore synchronization'),()=>StudyTimingRepair.open(job.saved_text_id));
    if(!runner.isRunning(job.id)){button(actions,t('close'),()=>d.close());button(rare||actions,t('remove'),async()=>{if(!window.confirm(t('removeConfirm')))return;await store.remove(job.id);await list(d);});}
    // Итог объявляется ОДИН раз и только скрытой вкладке (см. applyTitleNotice).
    try{applyTitleNotice(document,job);}catch(_){}
    d.oncancel=event=>{if(runner.isRunning(job.id))event.preventDefault();};
    return d;
  }
  async function execute(id,d){
    ready();
    const work=async lock=>{
      if(!lock){d.append(element('p',t('busy')));return;}
      liveReset();liveState.resume=null;
      // Задача ещё не строила таблицу — значит, чужой журнал ей не отказ (см. resumeNote).
      try{const before=await store.get(id);liveState.firstRun=!!before&&!before.table&&!(before.stage_times&&before.stage_times.translating);}catch(_){liveState.firstRun=false;}
      liveAttach(d);
      try{const job=await runner.run(id,next=>{if(d.isConnected)showTask(next,d);});await showTask(job,d);}
      catch(_){await showTask(await store.get(id),d);}
      finally{liveReset();if(d.isConnected&&d.__job)showTask(d.__job,d);}
    };
    // Studio globals cannot run two independent table jobs concurrently.
    if(navigator.locks)await navigator.locks.request('linguistpro-material-preparation',{ifAvailable:true},work);
    else await work(true);
  }
  async function showSourceReview(id,d){
    const job=await store.get(id);
    let review;
    try{review=await LearningMaterialTask.sourceReview(job);}catch(_){d.append(element('p',t('mismatch_mapping')));return;}
    if(!review.groups.length)return;
    d.replaceChildren(element('h2',t('reviewSource')),element('p',t('reviewIntro')));
    const fields=[];
    for(const group of review.groups){
      const section=element('fieldset'),legend=element('legend',String(group.segment_index+1));section.append(legend);
      section.style.minWidth='0';
      for(const [label,text]of [[t('sourceOriginal'),group.source],[t('sourceModel'),group.rows.map(r=>r.he).join('\n')]]){
        const p=element('p',text);p.dir='rtl';p.style.overflowWrap='anywhere';section.append(element('strong',label),p);
      }
      const label=element('label',t('reviewTranslation')),translation=element('textarea');
      translation.value=group.rows.map(r=>r.ru||'').join('\n');translation.rows=4;translation.style.width='100%';translation.style.boxSizing='border-box';translation.dir='auto';label.append(translation);
      const confirmed=element('input');confirmed.type='checkbox';const check=element('label');check.append(confirmed,document.createTextNode(t('reviewConfirmed')));
      section.append(label,check);d.append(section);fields.push({group,translation,confirmed});
    }
    const status=element('p');status.setAttribute('role','alert');d.append(status);
    const actions=element('div');actions.className='study-source-actions';d.append(actions);
    button(actions,t('applyReview'),async()=>{
      if(fields.some(f=>!f.confirmed.checked||!f.translation.value.trim())){status.textContent=t('reviewIncomplete');return;}
      const work=async lock=>{
        if(!lock){status.textContent=t('busy');return;}
        const current=await store.get(id),before=JSON.stringify(current);
        const table=await LearningMaterialTask.applySourceReview(current,review,fields.map(f=>({segment_index:f.group.segment_index,ru:f.translation.value,confirmed:f.confirmed.checked})));
        await store.update(id,old=>{if(JSON.stringify(old)!==before)throw new Error('TASK_SOURCE_MISMATCH');return {...old,table,error:null,error_reason:null};});
      };
      try{
        let applied=false;
        const apply=async lock=>{await work(lock);applied=!!lock;};
        if(navigator.locks)await navigator.locks.request('linguistpro-material-preparation',{ifAvailable:true},apply);else await apply(true);
        if(applied)await execute(id,d);
      }catch(_){status.textContent=t('mismatch_receipt');}
    });
    button(actions,t('close'),()=>showTask(job,d));
    fields[0]?.translation.focus();
  }
  // Одна строка сметы на всех потребителей: цена, объём и ОЖИДАЕМОЕ ВРЕМЯ. Человек, которому
  // предстоит ждать минуты, имеет право знать сколько — это такая же часть согласия, как цена.
  function quoteLine(e){
    const base=e.table
      ? fill(t('priceFull'),{d:clock(e.durationSec),asr:money(e.estimatedUsd),
          tlo:money(e.table.lowUsd),thi:money(e.table.highUsd),
          lo:money(e.estimatedUsd+e.table.lowUsd),hi:money(e.estimatedUsd+e.table.highUsd)})
      : fill(t('price'),{d:clock(e.durationSec),p:money(e.estimatedUsd)});
    const timing=e.timingQuote?({ru:' · включая проверку времени в начале, середине и конце',en:' · includes timing checks at the start, middle and end',he:' · כולל בדיקת תזמון בהתחלה, באמצע ובסוף'}[document.documentElement.lang]||''):'';
    return (e.minutes ? base+' · '+fill(t('minutesNote'),{n:e.minutes}) : base)+timing;
  }
  function money(usd){return (usd<0.01?usd.toFixed(4):usd.toFixed(2));}
  function clock(sec){const s=Math.max(0,Math.round(sec||0));return Math.floor(s/60)+':'+String(s%60).padStart(2,'0');}
  function geminiRecommendation(provider,hasKey,link){
    if(provider==='gemini'||provider==='subtitle-files')return null;
    // The AI assistant takes orders from the build button; a material task needs a Studio translator.
    // Ф1.2c: a recording already recognized is translated by the assistant's order; a bare link still needs Gemini.
    if(provider==='assistant')return link?{canContinue:false,message:t('assistantNotForTask')}:null;
    if(link){
      if(hasKey&&provider!=='google-free')return null;
      return {canContinue:!!hasKey,message:hasKey?t('geminiRecommended'):t('geminiRequiredForLink')};
    }
    // Готовый текст (локальный файл, вставка): учебную таблицу строит Gemini, но и другой
    // переводчик справится. Предлагаем, не запрещаем; без ключа — путь к настройке ключа.
    return {canContinue:true,needsKey:!hasKey,message:hasKey?t('geminiRecommended'):t('geminiKeyForTable')};
  }
  const PROVIDER_NAMES={'google-free':'Google Translate',gcp:'Google Cloud Translation',madlad:'MADLAD',gemini:'Gemini','subtitle-files':'subtitles'};
  const DICTA_PREF='lmt.subtitleFiles.dictaConsent';
  function assistantName(){const s=window.AssistantStudio&&window.AssistantStudio.state,c=s&&s.connection;return (c&&(c.assistant_name||c.client_name))||t('assistantFallbackName');}
  function providerName(p){return p==='assistant'?assistantName():PROVIDER_NAMES[p]||String(p||'');}
  // Остановленная задача без таблицы может продолжиться с Gemini, не закрывая окна.
  function canSwitchToGemini(job){
    return !!(job&&job.input&&job.input.provider!=='gemini'&&job.input.provider!=='subtitle-files'&&!job.table&&!job.saved_text_id
      &&['paused','cancelled','stopping'].includes(job.state)&&job.state!=='running'
      &&(job.transcript||String(job.input.source_text||'').trim()));
  }
  function confirmGeminiRecommendation(){
    return new Promise(resolve=>{
      const d=dialog(t('title'));
      const notice=element('p',t('geminiRecommended'));notice.className='lmt-provider-recommendation';notice.setAttribute('role','alert');d.append(notice);
      const actions=element('div');actions.className='study-source-actions';d.append(actions);
      let settled=false;
      const finish=value=>{if(settled)return;settled=true;d.close();resolve(value);};
      button(actions,t('useGemini'),()=>finish('gemini'));
      button(actions,t('continueGoogle'),()=>finish('google-free'));
      button(actions,t('openTranslationSettings'),()=>finish('settings'));
      d.addEventListener('cancel',event=>{event.preventDefault();finish(null);});
    });
  }
  // Флажок «Перевод слов ИИ» в окне сборки: цена рядом, без ключа недоступен, выбор помнится.
  const GLOSS_PREF='lmt.wordGlossAi';
  function wordGlossChoice(d,input,link){if(input&&input.provider==='assistant')return {setDuration(){},value(){return {};}};
    // the assistant path: the translation is the assistant's order; a paid Gemini word layer here only confused (owner, 2026-12-16)
    let quote=null;
    const box=element('label');box.className='lmt-word-gloss-option';
    const cb=document.createElement('input');cb.type='checkbox';
    const text=element('span',t('wordGlossOption'));const price=element('span','');price.className='lmt-word-gloss-price';
    box.append(cb,text,price);
    const help=element('p',t('wordGlossHelp'));help.className='lmt-price-note';
    const hasKey=!!(operations.hasGeminiKey&&operations.hasGeminiKey());
    let pref=false;try{pref=localStorage.getItem(GLOSS_PREF)==='1';}catch(_){}
    cb.checked=hasKey&&pref;cb.disabled=!hasKey;
    if(!hasKey)help.textContent=t('wordGlossNoKey');
    cb.addEventListener('change',()=>{try{localStorage.setItem(GLOSS_PREF,cb.checked?'1':'0');}catch(_){}});
    const paint=e=>{quote=e;price.textContent=e?' · '+fill(t(e.basis==='duration'?'wordGlossPriceLink':'wordGlossPrice'),{usd:money(e.usd),n:e.words}):'';};
    if(operations.estimateWordGloss&&!link)paint(operations.estimateWordGloss(input));
    const anchor=d.querySelector('.study-source-actions');
    d.insertBefore(box,anchor);d.insertBefore(help,anchor);
    return {
      setDuration(sec){if(operations.estimateWordGloss&&link)paint(operations.estimateWordGloss({source_text:''},sec));},
      value(){return cb.checked&&!cb.disabled?{word_gloss_ai:{enabled:true,quote:quote?{words:quote.words,usd:quote.usd,basis:quote.basis}:{words:0,usd:0}}}:{};},
    };
  }
  function recordingGaps(segments){
    const gaps=[];
    let previous=0;
    for(const s of Array.isArray(segments)?segments:[]){
      if(!Number.isFinite(s.start)||!Number.isFinite(s.end)||s.end<s.start)continue;
      if(s.start-previous>=8)gaps.push(clockShort(previous)+'–'+clockShort(s.start));
      previous=Math.max(previous,s.end);
    }
    return gaps;
  }
  async function start(capturedInput,hooks){
    hooks=hooks||{};
    ready();const input=JSON.parse(JSON.stringify({...(capturedInput||operations.capture()),...(hooks.inputPatch||{})})),d=dialog(t('title'));
    const fromFiles=input.provider==='subtitle-files';
    const link=input.youtube_source || null;
    if(!input.source_text && !link){d.append(element('p',t('missing')));button(d,t('close'),()=>d.close());return;}
    const title=element('input');title.type='text';title.maxLength=160;title.value=input.title || '';
    const recording=input.import_meta?.audio;
    if(recording?.asr){
      const lang=document.documentElement.lang;
      const method=recording.asr.method;
      const provider=method==='local-faster-whisper'?'Companion · Whisper':method==='gemini-transcribe'?'Gemini Transcribe':method==='gemini-asr'?'Gemini':'';
      if(provider)d.append(element('p',provider));
      const gaps=recordingGaps(recording.segments);
      if(gaps.length){
        const msg={ru:'Проверьте паузы без текста. В них может быть речь.',en:'Check the gaps without text. They may contain speech.',he:'בדקו הפסקות ללא טקסט. ייתכן שיש בהן דיבור.'};
        const details=element('details');
        details.append(element('summary',(msg[lang]||msg.en)+' ('+gaps.length+')'),element('p',gaps.join(' · ')));
        d.append(details);
      }
    }
    const label=element('label',t('name'));label.append(title);d.append(label);sourceLink(d,input);
    // Локальный файл, скачанный с YouTube: ссылка на исходный ролик делает материал доступным и на
    // других устройствах. Поле необязательное; сбой привязки ссылки не отменяет локальный материал.
    let origin=null;
    if(!link&&isMediaJob({input})){
      const originLabel=element('label',t('originLabel'));originLabel.className='lmt-origin';
      origin=element('input');origin.type='url';origin.placeholder='https://youtu.be/…';origin.dir='ltr';
      // Ф1.2b: the link given next to the recording comes along.
      const given=input.import_meta&&input.import_meta.audio&&input.import_meta.audio.video;
      if(given&&given.url)origin.value=String(given.url);
      originLabel.append(origin);d.append(originLabel);
    }
    // Порядок экрана: имя → ЦЕНА → действие → пояснения. Раньше решающая кнопка пряталась под
    // четырьмя абзацами прозы, и на 380 px до неё надо было доскроллить (наблюдение 2026-09-11).
    const actions=element('div');actions.className='study-source-actions';d.append(actions);
    const notes=element('div');notes.className='lmt-notes';
    if(fromFiles){
      const tf=input.subtitle_table&&input.subtitle_table.translation_file||{};
      notes.append(element('p',fill(t('filesNote'),{name:tf.name||'—',coverage:tf.coverage==null?'—':String(Math.floor(tf.coverage*1000)/10)})),element('p',t('filesCost')));
    }else if(input.provider==='assistant'&&!link)notes.append(element('p',fill(t('assistantDraftNote'),{name:assistantName()})),element('p',t('assistantDraftCost')));
    else notes.append(element('p',t('note')+input.provider),element('p',t('cost')));
    if(link)notes.append(element('p',t('linkNote')),element('p',t('captionsFree')));
    d.append(notes);
    const glossChoice=wordGlossChoice(d,input,link);
    let dictaBox=null;
    if(fromFiles){
      const box=element('label');box.className='lmt-word-gloss-option';
      dictaBox=document.createElement('input');dictaBox.type='checkbox';
      let pref=true;try{pref=localStorage.getItem(DICTA_PREF)!=='0';}catch(_){}
      dictaBox.checked=pref;
      dictaBox.addEventListener('change',()=>{try{localStorage.setItem(DICTA_PREF,dictaBox.checked?'1':'0');}catch(_){}});
      box.append(dictaBox,element('span',t('filesDicta')));
      const help=element('p',t('filesDictaHelp'));help.className='lmt-price-note';
      d.insertBefore(box,actions);d.insertBefore(help,actions);
    }
    let syntheticPilotBox=null;
    const sourceWav=input.import_meta?.captions?.media;
    if(fromFiles&&sourceWav?.sha256==='7c2593378fa0f279307d0b5da555c998ef3405e7a2401203a3b1f96b5e1a6c20'&&sourceWav.sizeBytes===544044){
      const box=element('label');box.className='lmt-word-gloss-option';box.hidden=true;box.style.display='none';
      syntheticPilotBox=document.createElement('input');syntheticPilotBox.type='checkbox';
      syntheticPilotBox.id='lmtFreshSyntheticPilot';
      box.append(syntheticPilotBox,element('span',({ru:'Подготовить закрытую ссылку на тестовую запись для другого устройства. Локальный файл не загружается.',en:'Prepare a private link for this test recording. The local file is not uploaded.',he:'הכנת קישור פרטי להקלטת הבדיקה. הקובץ המקומי אינו מועלה.'})[document.documentElement.lang]||'Prepare a private test link.'));
      d.insertBefore(box,actions);
      fetch('/api/me/fresh-media/v1/studio-synthetic',{credentials:'same-origin',cache:'no-store',redirect:'error'})
        .then(r=>{if(r.ok&&d.open){box.hidden=false;box.style.removeProperty('display');}}).catch(()=>{});
    }
    const startButton=button(actions,t('start'),async()=>{startButton.disabled=true;try{const originUrl=origin?String(origin.value||'').trim():'';const job=await LearningMaterialTask.create({...input,fresh_synthetic_pilot:syntheticPilotBox?.checked===true,title:title.value,table_quote:quoted,timing_quote:timingQuoted,...glossChoice.value(),...(fromFiles?{subtitle_table:{...input.subtitle_table,dicta_consent:!!(dictaBox&&dictaBox.checked)}}:{}),...(originUrl?{youtube_origin:{url:originUrl}}:{})});await store.add(job);try{if(typeof hooks.onCreated==='function')hooks.onCreated(job);}catch(_){}liveState.expectedSec=expectedSec;await execute(job.id,d);}catch(error){const message=element('p',t(error.code||error.message)||t('error'));message.setAttribute('role','alert');d.append(message);startButton.disabled=false;}});
    // ③ Проверка транскрипта — внутри процесса: редактор возвращает сюда с исправленной ревизией.
    // Rows from subtitle files are already final: editing the transcript would orphan them.
    if(!link&&!fromFiles&&isMediaJob({input})&&operations.reviewTranscript){
      const reviewNote=element('p',t('reviewNote'));reviewNote.className='lmt-price-note';d.insertBefore(reviewNote,actions);
      button(actions,t('reviewTranscript'),async()=>{
        const edited=title.value;d.close();
        // Отказ редактора (нет исправляемой дорожки) не рвёт процесс: задача открывается снова.
        try{await operations.reviewTranscript(input);}catch(_){}
        const fresh=operations.capture();
        await start({...fresh,title:edited||fresh.title},hooks);
      });
    }
    button(actions,t('close'),()=>d.close());title.focus();
    const recommendation=geminiRecommendation(input.provider,!!(operations.hasGeminiKey&&operations.hasGeminiKey()),link);
    if(recommendation){
      const notice=element('p',recommendation.message);notice.className='lmt-provider-recommendation';notice.setAttribute('role','alert');d.insertBefore(notice,actions);
      if(recommendation.canContinue&&recommendation.needsKey){
        // Нет ключа Gemini: готовый текст соберёт и выбранный переводчик, а путь к ключу — рядом.
        startButton.textContent=fill(t('continueWith'),{p:providerName(input.provider)});
        const switchHere=async()=>{await operations.selectGemini();const selected=operations.capture();
          d.close();await start({...input,title:title.value,provider:selected.provider,model:selected.model},hooks);};
        if(!geminiKeyRow(d,actions,switchHere)){
          const settings=button(actions,t('openTranslationSettings'),()=>{d.close();operations.openTranslationSettings();});
          actions.insertBefore(settings,startButton);
        }
      }else if(recommendation.canContinue){
        startButton.textContent=link?t('continueGoogle'):fill(t('continueWith'),{p:providerName(input.provider)});
        const use=button(actions,t('useGemini'),async()=>{use.disabled=true;try{
          await operations.selectGemini();
          const selected=operations.capture();
          // The import modal has already cleared its temporary YouTube link. Keep
          // this dialog's source and edited title; only refresh provider settings.
          d.close();await start({...input,title:title.value,provider:selected.provider,model:selected.model},hooks);
        }catch(_){use.disabled=false;}});
        actions.insertBefore(use,startButton);
      }else{
        startButton.disabled=true;
        const switchLink=async()=>{await operations.selectGemini();const selected=operations.capture();
          d.close();await start({...input,title:title.value,provider:selected.provider,model:selected.model},hooks);};
        // The assistant was selected and the Gemini key is already here: switch in one press.
        if(input.provider==='assistant'&&operations.hasGeminiKey&&operations.hasGeminiKey()){
          const use=button(actions,t('useGemini'),async()=>{use.disabled=true;try{await switchLink();}catch(_){use.disabled=false;}});
          actions.insertBefore(use,startButton);
        }else if(!geminiKeyRow(d,actions,switchLink)){
          const settings=button(actions,t('openTranslationSettings'),()=>{d.close();operations.openTranslationSettings();});
          actions.insertBefore(settings,startButton);
        }
      }
    }
    // Платный шаг не начинается вслепую: пока цена не показана, «Подготовить» недоступно. Смета
    // берётся бесплатным countTokens, поэтому сам показ цены ничего не стоит.
    let quoted=null,timingQuoted=null,expectedSec=null;
    // Локальный медиа-материал: транскрипт уже есть, платна только таблица. Её цена — здесь, до
    // старта, и согласованный потолок едет в журнал задачи: второго окна посреди прогона нет.
    if(!link&&isMediaJob({input})&&operations.estimateTable&&input.provider==='gemini'){
      const price=element('p',t('estimating'));price.setAttribute('role','status');d.insertBefore(price,actions);
      startButton.disabled=true;
      (async()=>{
        try{
          const e=await operations.estimateTable(input);
          quoted=e&&e.table||null;expectedSec=e&&e.minutes?e.minutes*60:null;
          price.textContent=quoted?fill(t('priceTableOnly'),{rows:quoted.highRows,usd:money(quoted.highUsd),min:e.minutes||'—'}):t('estimateFailed');
        }catch(_){price.textContent=t('estimateFailed');}
        finally{startButton.disabled=false;}
      })();
    }
    if(link){
      const price=element('p','');price.setAttribute('role','status');d.insertBefore(price,actions);
      const retry=button(actions,t('retryEstimate'),()=>quote());retry.hidden=true;
      async function quote(){
        startButton.disabled=true;retry.hidden=true;price.textContent=t('estimating');delete price.dataset.code;
        try{
          const e=await operations.estimate(input);
          quoted=e.table||null;timingQuoted=e.timingQuote||null;expectedSec=e.minutes?e.minutes*60:null;
          // Обе цены сразу — именно этот показ снимает второй window.confirm посреди прогона.
          price.textContent=quoteLine(e);
          glossChoice.setDuration(e.durationSec);
          if(e.table&&!d.querySelector('.lmt-price-note')){const n=element('p',t('priceNote'));n.className='lmt-price-note';d.insertBefore(n,actions);}
          // Требование среды говорится ДО трат и рядом с ценой, а не в сноске после сбоя.
          const front=foregroundNote(e);
          if(front&&!d.querySelector('.lmt-foreground-note')){const f=element('p',front);f.className='lmt-foreground-note';d.insertBefore(f,actions);}
          if(e.windows>1)price.textContent+=' · '+fill(t('parts'),{n:e.windows});
          startButton.disabled=!!(recommendation&&!recommendation.canContinue);
        }catch(error){
          price.textContent=t('estimateFailed');price.dataset.code=error.code || error.message;retry.hidden=false;
        }
      }
      quote();
    }
  }
  // 2.2: какую незаконченную задачу напомнить после перезагрузки. Отменённая — решение человека,
  // готовая — уже не задача, старше двух недель — забытая; ни одна из них не напоминает о себе.
  const RESUME_WINDOW_MS=14*864e5;
  function pickResumable(jobs,now){
    const t0=Number(now)||Date.now();
    const open=(Array.isArray(jobs)?jobs:[]).filter(j=>j&&['running','paused','stopping'].includes(j.state)
      &&t0-Date.parse(j.updated_at||j.created_at||0)<=RESUME_WINDOW_MS);
    open.sort((a,b)=>Date.parse(b.updated_at||0)-Date.parse(a.updated_at||0));
    return open[0]||null;
  }
  async function resumeBanner(){
    const host=typeof document.getElementById==='function'?document.getElementById('lmtResumeBanner'):null;
    if(!host)return;
    let job=null;
    try{ready();job=pickResumable(await store.list());}catch(_){job=null;}
    if(!job||runner.isRunning(job.id)){host.hidden=true;host.replaceChildren();return;}
    // После перезагрузки раннер не активен: «идёт» здесь было бы неправдой.
    const shown={...job,state:job.state==='running'?'paused':job.state};
    const text=element('span',fill(t('resumeBanner'),{title:job.input.title,stage:stageSummary(stageModel(shown))}));
    const why=job.error?element('span',(words[document.documentElement.lang]||words.ru)[job.error]||''):null;
    const go=element('button',t('resume'));go.type='button';go.className='btn-primary';
    go.onclick=async()=>{host.hidden=true;await showTask(await store.get(job.id));};
    const hide=element('button',t('resumeHide'));hide.type='button';hide.className='btn-secondary';hide.onclick=()=>{host.hidden=true;};
    host.replaceChildren(...[text,why,go,hide].filter(Boolean));host.hidden=false;
  }
  async function list(d){
    ready();d=d||dialog(t('tasks'));d.replaceChildren(element('h2',t('tasks')));
    const jobs=await store.list();if(!jobs.length)d.append(element('p',t('empty')));
    const add=(parent,job)=>{const item=element('p');button(item,job.input.title+' · '+t(job.state),()=>showTask(job,d));parent.append(item);};
    jobs.forEach(job=>add(d,job));
    d.append(element('p',t('historyNote')));
    const history=element('details');history.append(element('summary',t('history')));d.append(history);
    history.addEventListener('toggle',async()=>{if(!history.open||history.dataset.loaded)return;
      try{const completed=await store.listCompleted();completed.forEach(job=>add(history,job));history.dataset.loaded='true';}
      catch(_){history.append(element('p',t('error')));}
    });
    button(d,t('close'),()=>d.close());
  }
  function labels(){const start=document.getElementById('v3ImportPrepareTask');if(start)start.textContent=t('start');const tasks=document.getElementById('v3LearningTasks');if(tasks)tasks.textContent=t('tasks');}
  window.LearningMaterialTaskUI={recordingGaps,totalLine,totalElapsedSec,wordGlossLines,canSwitchToGemini,configure:value=>{operations=value;if(typeof setTimeout==='function')setTimeout(()=>{resumeBanner().catch(()=>{});},0);},pickResumable,resumeBanner,start,list,labels,stageModel,stageSummary,finishLines,liveDetail,quoteLine,geminiRecommendation,confirmGeminiRecommendation,qualityNotes,resumeNote,foregroundNote,paidNotes,titleNotice,applyTitleNotice};
  document.addEventListener('DOMContentLoaded',labels);document.addEventListener('i18n:changed',labels);
})();
