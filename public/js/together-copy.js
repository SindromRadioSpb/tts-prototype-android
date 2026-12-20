(function(){
  'use strict';
  let lang='ru',theme;
  try{
    const requested=localStorage.getItem('app.locale');
    if(['ru','en','he'].includes(requested))lang=requested;
    theme=localStorage.getItem('appTheme_v1');
  }catch{}
  const labels={
    name:["Иврит вдвоём","Hebrew in pairs","עברית בזוג"],
    together:["Вдвоём","In pairs","בזוג"],
    solo:["Разговорный зал","Speaking room","חדר שיחה"],
    dictionary:["Аудиословарь","Audio dictionary","מילון קולי"],
    assist:["Подключить ассистента","Connect an assistant","חיבור עוזר"],
    skip:["К занятию","Skip to the activity","מעבר לתרגול"],
    count:["72 ситуации на иврите","72 conversations in Hebrew","72 שיחות בעברית"],
    intro:["Выберите ситуацию. Передайте вторую роль по ссылке или QR-коду. У каждого своя подсказка. Договориться нужно вслух.","Pick a situation and share the other role by link or QR. You each get a different cue. Talk to reach an agreement. Instructions are in Russian.","בחרו מצב ושלחו קישור או קוד QR לתפקיד השני. לכל משתתף יש רמז אחר. דברו עד שתגיעו להסכמה. ההנחיות ברוסית."],
    tryCafe:["Начать в кафе","Start at the café","מתחילים בבית קפה"],
    how:["Играйте рядом или созвонитесь. Регистрация не нужна.","Talk in person or use your own call. No sign-in needed.","תרגלו יחד או בשיחת טלפון. אין צורך בהרשמה."],
    myRole:["Моя роль","My role","התפקיד שלי"],
    close:["Закрыть","Close","סגירה"],
    quick:["Пригласить","Invite","הזמנה"],
    inviteTitle:["Вторая роль","Partner’s role","התפקיד השני"],
    explain:["Говорите лично или по телефону. Приложение не соединяет устройства и не записывает разговор.","Talk in person or on your own call. The app does not connect the devices or record your conversation.","שוחחו יחד או בשיחה רגילה. היישום לא מחבר בין המכשירים ולא מקליט את השיחה."],
    invite:["Пригласить собеседника","Invite a partner","הזמנת שותף"],
    coach:["С моим ассистентом","With my assistant","עם העוזר שלי"],
    alone:["Попробовать одному","Practise solo","תרגול עצמאי"],
    choose:["Другие ситуации","Other situations","מצבים נוספים"],
    use:["Как заниматься","How to practise","איך לתרגל"],
    rules:["Начните с первой реплики. Собеседник ответит своими словами. Уточните деталь и проверьте вслух, правильно ли вы поняли друг друга.","One starts with the opening line. The other replies freely. Clarify a detail and check your agreement aloud. The learning material is in Russian and Hebrew.","אחד מתחיל לפי הכרטיס שלו והשני עונה במילים שלו. בררו פרט ובדקו בקול שהבנתם זה את זה. חומר הלימוד ברוסית ובעברית."],
    noGrade:["Голоса в подсказках синтезированы. Занятие вдвоём не меняет оценки. Для проверки откройте другое задание в Зале.","Examples use synthesized voices. Pair practice does not change your scores. For a check, try a new task in the speaking room.","הקולות בדוגמאות ממוחשבים. תרגול בזוג לא משנה ציונים. לבדיקה עצמאית פתחו משימה חדשה בחדר השיחה."],
    start:["Вы начинаете","You start","מתחילים אצלכם"],
    askFirst:["Скажите это собеседнику и дождитесь ответа.","Say this to your partner and wait for a reply.","אמרו זאת לשותף וחכו לתשובה."],
    next:["Уточнить детали","They replied","קיבלתי תשובה"],
    heardBoth:["Уже всё уточнили","They gave the detail too","הפרט כבר נאמר"],
    askNext:["Уточните деталь","Ask for a detail","בררו פרט נוסף"],
    heard:["Какой ответ вы услышали?","Which reply did you hear?","איזו תשובה שמעתם?"],
    confirm:["Подтвердите, о чём договорились","Confirm the agreement","אשרו מה סיכמתם"],
    respond:["Вы отвечаете","You reply","התור שלכם לענות"],
    listenFirst:["Собеседник начинает. Дождитесь первой реплики и ответьте своими словами.","Wait for your partner to start. Reply in your own words.","חכו שהשותף יתחיל וענו במילים שלכם."],
    said:["Дальше","I replied","עניתי"],
    follow:["Ответьте на уточнение","Add a detail","הוסיפו פרט"],
    private:["Ваш выбор виден только на этом экране. Скажите его на иврите, когда собеседник уточнит.","Your choice is only on this screen. Say it in Hebrew when your partner asks.","הבחירה מופיעה רק במסך הזה. אמרו אותה בעברית כשהשותף ישאל."],
    detail:["Выберите свой вариант","Choose your reply","בחרו תשובה"],
    detailDone:["Ответ готов","I said it","עניתי"],
    listenEnd:["Дождитесь реакции собеседника","Listen to your partner","הקשיבו לתגובה"],
    match:["Сверьте итог вслух","Check the result aloud","בדקו בקול מה סיכמתם"],
    check:["Совпало с вашим выбором? Если нет, уточните ещё раз.","Does that match your choice? If it doesn’t, clarify again.","האם זה תואם לבחירה שלכם? אם לא, נסו להבהיר שוב."],
    retry:["Уточнить ещё раз","Clarify again","לברר שוב"],
    back:["Назад","Back","חזרה"],
    goal:["Задача","Your goal","המשימה"],
    model:["Как можно сказать","Show an example","דוגמה לתשובה"],
    meaning:["Перевод","Translation","תרגום"],
    play:["Послушать","Listen","האזנה"],
    stop:["Остановить","Stop","עצירה"],
    broken:["Не удалось включить звук. Повторите или прочтите вслух.","Playback failed. Try again or read aloud.","ההשמעה נכשלה. נסו שוב או קראו בקול."],
    done:["Договорились","We agreed","הגענו להסכמה"],
    again:["Сыграть ещё раз","Try again","לנסות שוב"],
    finish:["Разговор завершён","Conversation complete","השיחה הסתיימה"],
    swap:["Сменить роли в новой ситуации","Swap roles in a new situation","להחליף תפקידים במצב חדש"],
    checkSolo:["Проверить себя в Зале","Try a solo challenge","לבדוק את עצמי בחדר השיחה"],
    after:["Выберите новую ситуацию вместе или попробуйте ответить самостоятельно. Оценки за разговор не ставятся.","Try a new situation together or answer on your own. Pair practice is not scored.","בחרו יחד מצב חדש או ענו לבד. אין ציון על השיחה."],
    partnerLink:["Ссылка для собеседника","Partner’s link","קישור לשותף"],
    scan:["Наведите камеру второго телефона на код или передайте ссылку. Откроется другая роль.","Scan with the other device or share the link. It opens the other role.","סרקו במכשיר השני או שלחו את הקישור. התפקיד השני ייפתח."],
    privacy:["В ссылке только ситуация и роль. Ваш выбор, подсказки и результаты останутся у вас.","Only the situation and role are shared. Choices, hints and results stay with you.","הקישור מכיל רק את המצב והתפקיד. הבחירה, הרמזים והתוצאות נשארים אצלכם."],
    share:["Поделиться","Share","שיתוף"],
    copy:["Скопировать ссылку","Copy link","העתקת קישור"],
    copied:["Скопировано","Copied","הועתק"],
    manual:["Скопируйте выделенный текст вручную.","Copy the selected text manually.","העתיקו את הטקסט המסומן."],
    qr:["QR-код второй роли","QR code for the partner","קוד QR לתפקיד השני"],
    noQr:["Код не загрузился. Передайте ссылку.","Could not load the code. Use the link.","הקוד לא נטען. השתמשו בקישור."],
    shareFailed:["Меню недоступно. Можно скопировать ссылку.","Sharing is unavailable. Copy the link instead.","תפריט השיתוף לא זמין. אפשר להעתיק את הקישור."],
    coachGuide:["Скопируйте задание в свой чат. Ассистент начнёт диалог. Отвечайте ему в чате и следуйте своей карточке здесь.","Copy the activity to your chat. Let your assistant start. Follow your card here and respond in the chat.","העתיקו את המשימה לצ׳אט. העוזר יתחיל בשיחה. עקבו כאן אחרי הכרטיס וענו בצ׳אט."],
    coachPrivate:["В задании только публичный сценарий. Вставляйте его по желанию. Правила хранения переписки задаёт сервис чата.","Only the public script is copied. Your chat service has its own retention rules.","רק התסריט הפומבי מועתק. שירות הצ׳אט קובע את תנאי שמירת השיחה."],
    coachCopy:["Скопировать задание","Copy activity","העתקת המשימה"],
    coachView:["Посмотреть задание","Preview activity","תצוגה מקדימה"],
    coachLead:["Для разговора с ассистентом понадобится роль отвечающего.","Use the responding role with your assistant.","לשיחה עם עוזר צריך לעבור לתפקיד המשיב."],
    roleReply:["Перейти к ответу","Switch to replying","לעבור לתפקיד המשיב"],
    slow:["Медленнее","Slower","לאט יותר"]
  };
  const index=['ru','en','he'].indexOf(lang);
  const t=k=>labels[k][index];
  document.documentElement.lang=lang;
  document.documentElement.dir=lang==='he'?'rtl':'ltr';
  document.body.classList.toggle('ml-dark',theme==='dark'||theme!=='light'&&matchMedia('(prefers-color-scheme: dark)').matches);
  for(const e of document.querySelectorAll('[data-d]'))e.textContent=t(e.dataset.d);
  for(const e of document.querySelectorAll('[data-d-label]'))e.setAttribute('aria-label',t(e.dataset.dLabel));
  window.TogetherCopy=Object.freeze({t,lang});
})();
