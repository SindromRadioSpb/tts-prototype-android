// Public learner operations only. Tests compare this inventory to the MCP server and reviewed package.
(() => {
  'use strict';
  const groups = [
    {
      title:['Учебный план и результаты','Study plan and results','תוכנית לימוד ותוצאות'],
      note:['Доступ к плану включается отдельно. Предложения наставника вступают в силу после вашего подтверждения на сайте.','Share your plan separately. Changes proposed by the tutor take effect after you confirm them on the site.','הגישה לתוכנית דורשת הרשאה נפרדת. הצעות המורה נכנסות לתוקף רק לאחר אישורכם באתר.'],
      tools:[
        ['read_learning_plan','Начать занятие на сегодня или продолжить с места остановки. План не обязателен','Start today’s session or resume where you left off. A plan is optional','להתחיל שיעור להיום או להמשיך מאותה נקודה. אין חובה בתוכנית'],
        ['propose_learning_plan','Предложить программу или изменить будущие занятия','Propose a program or revise upcoming sessions','להציע תוכנית או לעדכן שיעורים עתידיים'],
        ['suggest_plan_materials','Подобрать материал по цели, времени и нагрузке','Match materials to your goal, time and difficulty','להתאים חומר ליעד, לזמן ולרמת הקושי'],
        ['propose_learning_result','Подвести итог занятия и предложить следующий шаг','Draft a lesson summary and the next step','להציע סיכום שיעור וצעד הבא']
      ]
    },
    {
      title:['Слова и грамматика','Words and grammar','מילים ודקדוק'],
      note:['Повторение включается отдельно. Ответы оценивает сервер, и они меняют ваше расписание повторений.','Turn on word review separately. The server grades your answers, and they change your review schedule.','את החזרה על מילים מפעילים בנפרד. השרת בודק את התשובות, והן משנות את לוח החזרות שלכם.'],
      tools:[
        ['read_grammar_topic','Объяснить правило по проверенной карточке: формы, примеры, задания','Explain a rule from a checked card with forms, examples and tasks','להסביר כלל מתוך כרטיס בדוק: צורות, דוגמאות ותרגילים'],
        ['start_word_review','Повторить 5–15 слов, которым пора напомнить о себе','Review 5–15 words that are due','לחזור על 5–15 מילים שהגיע זמנן'],
        ['save_word_review','Записать первые ответы в журнал повторений','Record your first answers in the review log','לרשום את התשובות הראשונות ביומן החזרות'],
        ['undo_word_review','Отменить запись в течение суток','Undo recorded answers within 24 hours','לבטל את הרישום בתוך 24 שעות']
      ]
    },
    {
      title:['Мои материалы и прогресс','My materials and progress','החומרים וההתקדמות שלי'],
      note:['Вы выбираете, какие данные открыть. В списке Студии видны синхронизированные материалы. Для разбора текста можно прислать отрывок.','Choose what to share. The Studio list includes synced items. Share a passage for a close reading.','בחרו מה לשתף. רשימת הסטודיו כוללת חומרים שסונכרנו. אפשר לשלוח קטע כדי לנתח אותו.'],
      tools:[
        ['read_study_profile','Найти мои тексты и видео, учесть знакомые слова и повторения','Find my texts and videos and consider familiar words and reviews','למצוא טקסטים וסרטונים שלי ולהתחשב במילים מוכרות ובחזרות'],
        ['search_personal_lessons','Найти по названию урок, созданный с помощником','Find an assistant-created lesson by title','למצוא לפי כותרת שיעור שנוצר עם העוזר'],
        ['preview_personal_catalog','Посмотреть, как изменится порядок в моей коллекции','Preview changes to the way my collection is organized','לראות הצעה לארגון האוסף שלי'],
        ['personal_catalog_status','Проверить, применились ли изменения после подтверждения','Check whether confirmed changes have synced','לבדוק אם השינויים שאישרתי סונכרנו']
      ]
    },
    {
      title:['Открытые тексты, видео и разговор','Public reading, video and conversation','קריאה, וידאו ושיחה מחומרים ציבוריים'],
      note:['Для поиска в открытых источниках доступ к личной библиотеке не нужен.','Searching public sources does not require access to your library.','חיפוש במקורות ציבוריים אינו דורש גישה לספרייה האישית.'],
      tools:[
        ['search_public_materials','Найти материал по теме или автору','Find material by topic or author','למצוא חומר לפי נושא או מחבר'],
        ['read_public_fragment','Прочитать доступный отрывок вместе','Read an available excerpt together','לקרוא יחד קטע זמין'],
        ['start_hebrew_practice','Разыграть диалог по одной реплике','Practise a conversation one turn at a time','לתרגל שיחה בתורות'],
        ['find_spoken_examples','Услышать слово в отрывках из видео','Hear a word in video clips','לשמוע מילה בקטעי וידאו'],
        ['prepare_spoken_dialogue','Получить упражнение по выбранному отрывку','Get speaking practice based on a clip','לתרגל דיבור לפי הקטע שנבחר']
      ]
    },
    {
      title:['Урок из текста, фото или документа','Lessons from text, photos or documents','שיעור מטקסט, תמונה או מסמך'],
      note:['Для сохранения личного урока нужна облачная копия. Уберите с фото личные данные.','Saving a private lesson requires cloud storage. Remove personal information from photos.','שמירת שיעור אישי דורשת אחסון בענן. הסירו פרטים אישיים מתמונות.'],
      tools:[
        ['create_material','Создать личный урок с разбором по словам','Create a private lesson with word-by-word notes','ליצור שיעור אישי עם פירוש לכל מילה'],
        ['next_order','Взять следующий заказ из Студии','Pick up the next Studio request','לקבל את הבקשה הבאה מהסטודיו'],
        ['submit_part','Добавлять готовые строки по частям','Send completed lines in batches','להוסיף שורות מוכנות בחלקים'],
        ['finish_order','Собрать готовый урок в «Моих материалах»','Finish the lesson in My materials','לשמור את השיעור בחומרים שלי'],
        ['order_status','Узнать, готов ли материал','Check whether the material is ready','לבדוק אם החומר מוכן'],
        ['decline_order','Объяснить, почему заказ невозможно выполнить, и закрыть его','Decline an unusable request with a reason','לסגור בקשה שאי אפשר לבצע ולהסביר מדוע']
      ]
    },
    {
      title:['Исправления и личные видеоуроки','Corrections and personal video lessons','תיקונים ושיעורי וידאו אישיים'],
      note:['Для точной правки укажите урок и строку. Изменения видео можно посмотреть до применения.','Identify the lesson and line. Preview video changes before applying them.','ציינו את השיעור והשורה. אפשר לראות את השינויים בווידאו לפני החלתם.'],
      tools:[
        ['open_line_correction','Открыть конкретную строку для исправления','Open a specific line for correction','לפתוח שורה מסוימת לתיקון'],
        ['submit_correction','Передать исправления к заказу','Send corrections for a lesson request','לשלוח תיקונים לשיעור שהוזמן'],
        ['line_correction_status','Уточнить, получило ли устройство правку','Check whether the device applied the correction','לבדוק אם התיקון הוחל במכשיר'],
        ['undo_line_correction','Отменить правку строки из чата','Undo a line correction made in chat','לבטל תיקון שורה שנעשה בשיחה'],
        ['preview_video_order','Проверить новый видеоурок перед сохранением','Check a new video lesson before saving','לבדוק שיעור וידאו חדש לפני שמירה'],
        ['read_video_lesson','Проверить источник и версию личного видеоурока','Check the source and version of a personal video lesson','לבדוק את המקור והגרסה של שיעור וידאו אישי'],
        ['preview_video_edit','Посмотреть правку субтитров и времени реплик','Preview subtitle and timing changes','לראות שינויים מוצעים בכתוביות ובתזמון'],
        ['apply_video_edit','Применить проверенную правку по прежней ссылке','Apply the reviewed edit at the same link','להחיל תיקון שנבדק באותו קישור']
      ]
    },
    {
      title:['Страницы и пособия','Pages and study guides','עמודים ומדריכי לימוד'],
      note:['Выберите страницу, которую хотите разобрать или сохранить вместе с иллюстрацией.','Choose the page to study or save with its illustration.','בחרו את העמוד ללימוד או לשמירה עם האיור.'],
      tools:[
        ['prepare_study_page_upload','Подготовить загрузку изображения страницы','Prepare a page image upload','להכין העלאה של תמונת עמוד'],
        ['read_study_page','Рассмотреть выбранную страницу','Inspect the chosen page','לעיין בעמוד שנבחר'],
        ['create_study_chapter','Собрать личную главу с переводом и словарём','Create a private chapter with translation and glossary','ליצור פרק אישי עם תרגום ומילון'],
        ['read_study_guide','Открыть главу и оглавление пособия','Open a chapter and its table of contents','לפתוח פרק ואת תוכן העניינים'],
        ['change_study_guide','Изменить раздел или вернуть прежнюю редакцию','Edit a section or restore a previous version','לערוך חלק או לשחזר גרסה קודמת']
      ]
    },
    {
      title:['Иллюстрированный атлас','Illustrated atlas','אטלס מאויר'],
      note:['Атлас сохраняется в вашей личной библиотеке.','The atlas is saved in your private library.','האטלס נשמר בספרייה האישית שלכם.'],
      tools:[
        ['start_personal_atlas','Начать черновик атласа','Start an atlas draft','לפתוח טיוטת אטלס'],
        ['prepare_personal_atlas_image_upload','Добавить изображение страницы или рисунок','Prepare a page or figure upload','להכין להעלאה עמוד או איור'],
        ['submit_personal_atlas_part','Собрать большой документ по частям','Assemble a large document in parts','להרכיב מסמך גדול בחלקים'],
        ['personal_atlas_draft_status','Проверить, каких частей не хватает','Check for missing parts','לבדוק אילו חלקים חסרים'],
        ['validate_personal_atlas','Проверить атлас перед сохранением','Validate the atlas before saving','לבדוק את האטלס לפני השמירה'],
        ['finish_personal_atlas','Сохранить проверенный атлас','Save the checked atlas','לשמור את האטלס שנבדק']
      ]
    },
    {
      title:['Задания из плейлистов','Playlist assignments','משימות מרשימות הפעלה'],
      note:['Только для плейлистов, которыми вы поделились с помощником. Для обычного учебного плана они не нужны.','Only playlists you shared with the assistant appear here. A study plan works without playlists.','רק רשימות ששיתפתם עם העוזר זמינות כאן. לתוכנית לימודים אין צורך ברשימת הפעלה.'],
      tools:[
        ['mentor_catalog','Посмотреть доступные записи плейлистов','Browse available playlist items','לראות את הפריטים הזמינים'],
        ['mentor_plan','Предложить подборку для вашего утверждения','Preview a selection for your approval','להציע מבחר לאישורכם'],
        ['mentor_tasks','Проверить подтверждённые задания и ссылки на результаты','Check approved tasks and links to results','לבדוק משימות שאושרו וקישורים לתוצאות'],
        ['mentor_source','Получить исходную расшифровку взятого задания','Retrieve the transcript for a claimed task','לקבל תמלול מקורי של משימה שהתקבלה'],
        ['mentor_take_private','Взять личное задание в работу','Start an approved private task','להתחיל משימה אישית שאושרה'],
        ['mentor_private_segments','Прочитать реплики с исходным временем','Read transcript segments with their original timing','לקרוא קטעים עם התזמון המקורי'],
        ['mentor_private_rows','Подготовить перевод и разбор реплик','Prepare translations and notes for each line','להכין תרגום ופירוש לכל שורה'],
        ['mentor_deliver_private','Передать готовый видеоурок в личную библиотеку','Deliver a completed video lesson to the private library','להעביר שיעור וידאו מוכן לספרייה האישית'],
        ['mentor_decline_private','Вернуть неподходящую запись с пояснением','Return an unsuitable clip with a reason','להחזיר קטע שאינו מתאים ולנמק']
      ]
    }
  ];
  window.LinguistProDirectory = {version:'1.5.0',groups};
})();
