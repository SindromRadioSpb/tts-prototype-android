import {Core,dictionary,t,select,field,div,el,input,button,link,hint,fold,row,copyPrompt,text} from './ui.js?v=1126';
dictionary({
  transform:'Что подготовить с помощником?|What would you like to prepare?|מה להכין עם העוזר?',
  simple:'Упрощённый текст|Simplified text|טקסט פשוט יותר',
  retell:'Пересказ|Retelling|סיפור מחדש',
  terms:'Профессиональную лексику|Professional vocabulary|אוצר מילים מקצועי',
  bilingual:'Двуязычную карточку|Bilingual card|כרטיס דו־לשוני',
  drills:'Упражнения|Exercises|תרגילים',
  separateLesson:'Отдельный урок|Separate lesson|שיעור נפרד',
  askSimple:'Упрости лексику и синтаксис выбранного материала, сохрани смысл и факты.|Simplify the selected text and sentence structure, keeping its meaning and facts.|פשט את המילים ואת מבנה המשפטים בחומר הנבחר ושמור על המשמעות והעובדות.',
  askRetell:'Подготовь краткий пересказ выбранного материала. Не добавляй отсутствующих в источнике фактов.|Prepare a short retelling of the selected material using only facts from the source.|הכן סיכום קצר של החומר הנבחר לפי העובדות במקור בלבד.',
  askTerms:'Выдели в выбранном материале лексику, связанную с моей профессией или сферой. Если сфера не указана, спроси меня. Укажи значение каждого термина в контексте.|Extract vocabulary in the selected material relevant to my field. Ask about that field if missing. Give each meaning in context.|מצא בחומר הנבחר מונחים בתחום העיסוק שלי. אם התחום חסר, שאל אותי. ציין את המשמעות בהקשר.',
  askBilingual:'Подготовь двуязычную карточку по выбранному отрывку. Дай иврит с огласовками, транскрипцию и перевод по строкам.|Make a bilingual card from the chosen passage, with Hebrew vowel marks, pronunciation and translation line by line.|הכן כרטיס דו־לשוני מהקטע הנבחר עם ניקוד, תעתיק ותרגום לכל שורה.',
  askDrills:'Предложи упражнения только по выбранному отрывку с учётом моих затруднений. Давай по одному заданию. Сперва дождись моего ответа.|Suggest exercises based only on the selected passage and my difficulties. Give one at a time and wait for my answer.|הצע תרגילים רק מהקטע הנבחר בהתחשב בקשיים שלי. הצג משימה אחת בכל פעם וחכה לתשובה.',
  askLesson:'Предложи отдельный урок по выбранному материалу с учётом моей цели, навыков и доступного времени.|Propose a separate lesson from the selected material, based on my goal, skills and time.|הצע שיעור נפרד מהחומר הנבחר לפי היעד שלי, המיומנויות והזמן הפנוי.',
  requestBase:'Проверь мой текущий план и выбранный материал в LinguistPro. Уровень иврита — {0}. Если исходный текст или субтитры недоступны, попроси меня прислать отрывок. Не додумывай содержание по названию.|Check my current plan and selected material in LinguistPro. Hebrew level is {0}. If the text or captions are unavailable, ask me for an excerpt. Never guess from a title.|בדוק את התוכנית הפעילה ואת החומר הנבחר שלי ב־LinguistPro. רמת העברית היא {0}. אם הטקסט או הכתוביות אינם זמינים, בקש ממני קטע. אל תנחש לפי הכותרת.',
  keep:'Сначала согласуй со мной результат. По моему подтверждению сохрани новый материал отдельно. Оригинал оставь без изменений.|Agree on the result with me first. Save a separate copy only when I confirm. Leave the original unchanged.|הצג את התוצאה לאישור. שמור עותק נפרד רק לאחר אישורי. השאר את המקור ללא שינוי.',
  appendLater:'После сохранения предложить включить в программу|Propose adding it to my program after saving|הצעה להוספה לתוכנית לאחר השמירה',
  addPrompt:'После сохранения дай ссылку и предложи добавить материал отдельным занятием в текущий план. Сохрани все оставшиеся занятия. Дай ссылку на проверку новой версии.|Once saved, link the material and propose adding it as a separate session in my active plan. Keep all remaining sessions. Give me a link to review the revision.|אחרי השמירה שלח קישור לחומר והצע להוסיפו כמפגש נפרד בתוכנית הפעילה. שמור את כל המפגשים שנותרו ושלח קישור לבדיקת העדכון.',
  adaptNote:'Запрос не содержит текста или ссылки. Сохраните выбор в плане, затем вставьте запрос в чат. Если хотите работать со своим отрывком, приложите его там.|The prompt contains no source text or link. Save your choice in the plan, then paste the prompt in chat. You can attach your own passage there.|הבקשה לא כוללת את המקור או קישור. שמרו את הבחירה בתוכנית והדביקו את הבקשה בשיחה. אפשר לצרף שם קטע משלכם.',
  addSaved:'Включить готовый материал в программу|Add an existing material to the program|הוספת חומר קיים לתוכנית',
  addNote:'После создания найдите материал в своих текстах или видео и укажите, что вы хотите с ним сделать. Проверьте даты перед утверждением.|Find your saved text or video and enter the task. Review the dates before approving.|מצאו את הטקסט או הסרטון ששמרתם והגדירו את המשימה. בדקו תאריכים לפני אישור.',
  useNew:'Используйте «Подобрать материал» в добавленном занятии или вставьте ссылку из Зала.|Use Find a material in the added session or paste its Reading room link.|בחרו חומר במפגש שנוסף או הדביקו קישור מאולם הקריאה.'
});
export function adapt(v,openEditor){
  const operations={simple:'askSimple',retell:'askRetell',terms:'askTerms',bilingual:'askBilingual',drills:'askDrills',separateLesson:'askLesson'};
  const mode=select('adapt_action','simple',Object.keys(operations));
  const level=select('adapt_level',v.program.level,Core.levels);
  const insert=input('appendAfter',1,{type:'checkbox'});
  const prompt=div('prompt');
  function update(){
    prompt.replaceChildren(copyPrompt([t('requestBase',t(level.value)),t(operations[mode.value]),t('keep'),
      insert.checked?t('addPrompt'):''].filter(Boolean).join(' ')));
  }
  mode.onchange=level.onchange=insert.onchange=update;
  update();
  return fold(t('adapt'),div('fields',field(t('transform'),mode),field(t('level'),level)),
    el('label',{class:'consent'},insert,el('span',{},t('appendLater'))),hint(t('adaptNote')),prompt,
    row(link(t('manage'),'/assistant.html?plan_access=2#mentor','quiet','mark-mentor',true)),
    hint(t('addNote')),button(t('addSaved'),openEditor,'secondary','list-add'));
}
