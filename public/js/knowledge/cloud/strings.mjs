// The words of «Моя библиотека». Every line: key | ru | en | he.
const table = `library|Моя библиотека|My library|הספרייה שלי
reading|Вы читаете|You are reading|אתם קוראים
continue|Читать дальше|Continue reading|להמשיך לקרוא
page|страница {n} из {all}|page {n} of {all}|עמוד {n} מתוך {all}
part|часть {n} из {all}|part {n} of {all}|חלק {n} מתוך {all}
percent|прочитано {n} %|{n}% read|נקראו {n}%
search|Слово, тема, автор или название|Word, topic, author or title|מילה, נושא, מחבר או שם ספר
find|Найти|Search|חיפוש
favourites|Избранное|Favourites|מועדפים
filter|Фильтр|Filter|סינון
filterOn|Фильтр · {n}|Filter · {n}|סינון · {n}
resetFilter|Сбросить|Clear all|ניקוי
unchoose|Убрать: {name}|Remove: {name}|הסרה: {name}
show|Показать|Show|להציג
showBooks|Показать книги: {n}|Show books: {n}|להציג ספרים: {n}
booksN|Книг: {n}|Books: {n}|ספרים: {n}
placesN|мест: {n}|places: {n}|מקומות: {n}
nothingFilter|С этим фильтром ничего нет. Уберите что-нибудь из выбранного.|Nothing fits this filter. Remove one of the choices.|אין תוצאות עם הסינון הזה. הסירו משהו מהבחירה.
morePlaces|Ещё мест в этой книге: {n}|More places in this book: {n}|עוד מקומות בספר הזה: {n}
placesHere|Мест в этой книге: {n}|Places in this book: {n}|מקומות בספר הזה: {n}
fromAbout|из описания|from the description|מתוך התיאור
listAnew|Список обновился|The list has been updated|הרשימה התעדכנה
byMatch|Сначала точные|Best match first|ההתאמה הטובה תחילה
byNew|Сначала новые|Newest first|החדשים תחילה
byOld|Сначала старые|Oldest first|הישנים תחילה
byOpened|Недавно открытые|Recently opened|נפתחו לאחרונה
byShort|Короткие сначала|Shortest first|הקצרים תחילה
groupTags|Метки|Marks|סימונים
groupSection|Тема|Subject|נושא
groupShelf|Вид|Kind|סוג
groupYears|Год|Year|שנה
groupSize|Объём|Length|היקף
groupRead|Чтение|Reading|קריאה
groupText|Страницы|Pages|עמודים
sizeS|до 20 страниц|up to 20 pages|עד 20 עמודים
sizeM|21–60 страниц|21–60 pages|21–60 עמודים
sizeL|61–200 страниц|61–200 pages|61–200 עמודים
sizeX|больше 200 страниц|over 200 pages|יותר מ-200 עמודים
readNew|Не открывал|Not opened yet|טרם נפתחו
readOpened|Открывал|Opened|נפתחו
studyOrdered|Заказана|Ordered|הוזמנו
studyParts|Есть готовые части|Some parts ready|יש חלקים מוכנים
studyWhole|Готова вся|Ready in full|מוכנים במלואם
onlyText|Только с распознанным текстом|Only with recognised text|רק עם טקסט מזוהה
yearFrom|С года|From year|משנת
yearTo|По год|To year|עד שנת
yearsFrom|с {n} года|from {n}|משנת {n}
yearsTo|по {n} год|up to {n}|עד {n}
years3|Последние 3 года|Last 3 years|3 השנים האחרונות
years10|Последние 10 лет|Last 10 years|10 השנים האחרונות
author|Автор|Author|מחבר
authorType|Часть имени|Part of the name|חלק מהשם
noAuthor|Такого автора нет|No such author|אין מחבר כזה
starOn|Добавить в избранное|Add to favourites|הוספה למועדפים
starOff|Убрать из избранного|Remove from favourites|הסרה מהמועדפים
tags|Теги|Tags|תגיות
addTags|Добавить теги|Add tags|הוספת תגיות
tagNew|Новый тег|New tag|תגית חדשה
tagName|Название тега|Tag name|שם התגית
addTag|Добавить|Add|הוספה
tagsFull|На этой книге уже 30 тегов|This book already has 30 tags|לספר הזה כבר יש 30 תגיות
tagBad|Тег: от 1 до 40 знаков|A tag has 1 to 40 characters|תגית: בין תו אחד ל-40 תווים
manageTags|Все теги|All tags|כל התגיות
noTags|Тегов пока нет|No tags yet|אין עדיין תגיות
removeTag|Удалить тег|Remove the tag|מחיקת התגית
removeTagAsk|Он снимется со всех книг: {n}. Сами книги останутся.|It will be taken off all its books: {n}. The books stay.|היא תוסר מכל הספרים שלה: {n}. הספרים עצמם יישארו.
markAll|Отметить все|Mark all|לסמן הכול
markAllTitle|Отметить все найденные ({n})|Mark everything found ({n})|לסמן את כל מה שנמצא ({n})
mark|Отметить|Mark|לסמן
unmark|Снять|Take off|להסיר
marked|Отмечено книг: {n}|Books marked: {n}|ספרים שסומנו: {n}
unmarked|Снято с книг: {n}|Taken off books: {n}|הוסר מספרים: {n}
undo|Отменить|Undo|ביטול הפעולה
undone|Отменено|Undone|הפעולה בוטלה
save|Сохранить|Save|שמירה
saveShelf|Сохранить как полку|Save as a shelf|לשמור כמדף
shelfName|Название полки|Shelf name|שם המדף
shelfSaved|Полка сохранена, она на главном экране|The shelf is saved and stands on the first screen|המדף נשמר ומופיע במסך הראשי
updateShelf|Обновить полку|Update the shelf|לעדכן את המדף
shelfUpdated|Полка обновлена|The shelf is updated|המדף עודכן
changeShelf|Изменить полку «{name}»|Change the shelf “{name}”|שינוי המדף "{name}"
rename|Переименовать|Rename|שינוי שם
up|Выше|Move up|למעלה
down|Ниже|Move down|למטה
removeShelf|Удалить полку|Remove the shelf|מחיקת המדף
shelfRemoved|Полка удалена, книги остались|The shelf is removed, the books stay|המדף נמחק, הספרים נשארו
shelfEmpty|Пока подходящих книг нет|No books fit yet|אין עדיין ספרים מתאימים
moreShelves|Ещё полки: {n}|More shelves: {n}|עוד מדפים: {n}
freshN|новых книг: {n}|new books: {n}|ספרים חדשים: {n}
shelvesFull|Своих полок уже 200, удалите лишние|You already have 200 shelves, remove some|כבר יש 200 מדפים, מחקו מיותרים
shelfBad|Название полки: от 1 до 80 знаков|A shelf name has 1 to 80 characters|שם מדף: בין תו אחד ל-80 תווים
finds|Находки|Saved places|מקומות שמורים
find1|Находка|Saved place|מקום שמור
findsN|Находок: {n}|Saved places: {n}|מקומות שמורים: {n}
findsSearch|Слова цитаты или пометки|Words of a quotation or a note|מילים מהציטוט או מההערה
findsBook|Книга|Book|ספר
allBooks|Все книги|All books|כל הספרים
byNew|Сначала новые|Newest first|החדשים תחילה
byBooks|По книгам|By book|לפי ספרים
nothingFinds|Таких находок нет|No such saved places|אין מקומות כאלה
noFinds|Пока пусто. Выделите текст в книге и нажмите «Сохранить место».|Nothing yet. Select text in a book and press “Save this place”.|עדיין ריק. סמנו טקסט בספר ולחצו על "שמירת המקום".
savePlace|Сохранить место|Save this place|שמירת המקום
saveFind|Сохранить это место|Save this place|לשמור את המקום הזה
savePage|Сохранить эту страницу|Save this page|לשמור את העמוד הזה
wholePage|Страница целиком|The whole page|העמוד כולו
findSaved|Сохранено в «Находках»|Saved in “Saved places”|נשמר ב"מקומות שמורים"
findCut|Сохранено. Цитата длинная, осталось начало.|Saved. The quotation is long, its beginning is kept.|נשמר. הציטוט ארוך, נשמרה תחילתו.
findAlready|Это место уже сохранено|This place is already saved|המקום הזה כבר שמור
findsFull|Находок уже 5000, удалите лишние|You already have 5000 saved places, remove some|כבר יש 5000 מקומות שמורים, מחקו מיותרים
findGone|Этой находки больше нет|This saved place is gone|המקום השמור הזה כבר לא קיים
findRemoved|Находка удалена|The saved place is removed|המקום השמור נמחק
findMenu|Что сделать с находкой|Actions for the saved place|פעולות למקום השמור
removeFind|Удалить находку|Remove the saved place|מחיקת המקום השמור
note|Пометка|Note|הערה
copySource|Скопировать с источником|Copy with its source|העתקה עם המקור
copied|Скопировано|Copied|הועתק
bookAway|книги сейчас нет в библиотеке|the book is not in the library now|הספר לא נמצא כעת בספרייה
placeMoved|Текст книги обновился, место найдено по цитате|The text of the book has changed; the place was found by its quotation|טקסט הספר התעדכן, המקום נמצא לפי הציטוט
placeLost|Текст книги обновился, цитата не нашлась. Открыта прежняя страница.|The text of the book has changed and the quotation was not found. The same page is open.|טקסט הספר התעדכן והציטוט לא נמצא. נפתח אותו עמוד.
lessons|Учебные|Lessons|ללימוד
all|Все|All|הכול
allOf|{shelf}: все книги|{shelf}: all books|{shelf}: כל הספרים
lessonReady|Урок готов|Lesson ready|השיעור מוכן
waitsDot|Ждёт dot|Waiting for dot|ממתין ל-dot
waitsHelper|Ждёт помощника|Waiting for the assistant|ממתין לעוזר
preparing|Готовится|In preparation|בהכנה
lessonFailed|Не получилось|Did not work out|לא הצליח
foundGoing|Досматриваю… книг уже: {n}|Still looking… books so far: {n}|ממשיכים לחפש… ספרים עד כה: {n}
betterFound|Нашлись страницы лучше. Показать|Better pages were found. Show|נמצאו עמודים מתאימים יותר. הצגה
nothing|Ничего не нашлось. Попробуйте другое слово или его начальную форму.|Nothing found. Try another word or its base form.|לא נמצא דבר. נסו מילה אחרת או את צורת היסוד שלה.
more|Показать ещё|Show more|להציג עוד
byTitle|По названию|By title|לפי שם
byAuthor|По автору|By author|לפי מחבר
byRecent|Недавно добавленные|Recently added|נוספו לאחרונה
sort|Порядок|Order|סדר
back|Назад|Back|חזרה
menu|Меню|Menu|תפריט
close|Закрыть|Close|סגירה
addBooks|Добавить книги|Add books|הוספת ספרים
folder|Выбрать папку|Choose a folder|בחירת תיקייה
files|Выбрать файлы|Choose files|בחירת קבצים
emptyTitle|Соберите свои книги в одном месте|Bring your books together|כל הספרים שלכם במקום אחד
emptyPc|Их тексты появятся и на телефоне, в этом же аккаунте. Видите их только вы.|Their texts will also appear on your phone, in the same account. Only you can see them.|הטקסטים יופיעו גם בטלפון, באותו חשבון. רק אתם רואים אותם.
emptyPhone|Добавьте книги на компьютере, здесь они появятся сами.|Add books on your computer and they will appear here by themselves.|הוסיפו ספרים במחשב והם יופיעו כאן מעצמם.
formats|PDF, EPUB, DOCX, HTML, TXT|PDF, EPUB, DOCX, HTML, TXT|PDF, EPUB, DOCX, HTML, TXT
signIn|Войдите, чтобы открыть свои книги|Sign in to open your books|התחברו כדי לפתוח את הספרים שלכם
signInButton|Войти через Google|Sign in with Google|כניסה עם Google
consentTitle|Книги хранятся в вашем аккаунте|Your books are kept in your account|הספרים נשמרים בחשבון שלכם
consentText|Хранение текстов в аккаунте сейчас выключено. Включите его, и книги будут открываться на всех ваших устройствах. Видите их только вы.|Keeping texts in your account is turned off. Turn it on and your books will open on all your devices. Only you can see them.|שמירת טקסטים בחשבון כבויה כעת. הפעילו אותה והספרים ייפתחו בכל המכשירים שלכם. רק אתם רואים אותם.
consentButton|Включить хранение текстов в аккаунте|Keep texts in my account|הפעלת שמירת טקסטים בחשבון
offline|Нет сети. Доступны последние открытые книги.|You are offline. Recently opened books are available.|אין חיבור. הספרים האחרונים שנפתחו זמינים.
newVersion|Вышла новая версия приложения.|A new version of the app is ready.|יש גרסה חדשה של האפליקציה.
update|Обновить|Update|עדכון
needNet|Нужен интернет|Internet connection needed|נדרש חיבור לאינטרנט
failed|Не получилось загрузить. Проверьте связь и попробуйте ещё раз.|Could not load. Check your connection and try again.|הטעינה נכשלה. בדקו את החיבור ונסו שוב.
retry|Повторить|Try again|לנסות שוב
loading|Открываем…|Opening…|פותחים…
gone|Этой книги нет в библиотеке|This book is not in your library|הספר הזה אינו בספרייה
classic|Прежний режим|Previous version|הגרסה הקודמת
computers|Книги с компьютера|Books from the computer|ספרים מהמחשב
filesReady|Оригиналы: {n} из {all}|Originals: {n} of {all}|קובצי מקור: {n} מתוך {all}
filesSeen|Был на связи: {at}|Last heard from: {at}|קשר אחרון: {at}
filesSilent|Компьютер давно не выходил на связь. Новые книги пока не приходят.|The computer has not been in touch for a while. New books are not arriving.|המחשב לא יצר קשר זמן רב. ספרים חדשים אינם מגיעים.
filesOutside|Файлов вне каталога: {n}|Files outside the catalogue: {n}|קבצים מחוץ לקטלוג: {n}
noComputers|Компьютеры ещё не подключены.|No computers are connected yet.|עדיין לא חוברו מחשבים.
disconnect|Отключить|Disconnect|ניתוק
connectTitle|Подключить этот компьютер?|Connect this computer?|לחבר את המחשב הזה?
connectText|Программа LinguistPro на компьютере «{name}» сможет добавлять книги в вашу библиотеку. Больше ей ничего не доступно.|The LinguistPro program on “{name}” will be able to add books to your library. It gets access to nothing else.|תוכנת LinguistPro במחשב „{name}” תוכל להוסיף ספרים לספרייה שלכם. אין לה גישה לשום דבר אחר.
connectButton|Подключить этот компьютер|Connect this computer|חיבור המחשב הזה
connected|Готово. Можно вернуться в программу.|Done. You can go back to the program.|מוכן. אפשר לחזור לתוכנה.
connectFailed|Не получилось подключить. Начните ещё раз в программе.|Could not connect. Start again in the program.|החיבור נכשל. התחילו שוב בתוכנה.
removeAll|Удалить все книги из аккаунта|Remove all books from the account|הסרת כל הספרים מהחשבון
removeAsk|Книги исчезнут с полок на всех устройствах. Файлы на компьютере и готовые уроки останутся. Подключённые компьютеры отключатся. Находки с цитатами удалятся, ★, теги и полки останутся.|The books will leave the shelves on all devices. Files on your computer and finished lessons will stay. Connected computers will be disconnected. Saved places with quotations are removed; ★, tags and shelves stay.|הספרים ייעלמו מהמדפים בכל המכשירים. הקבצים במחשב והשיעורים המוכנים יישארו. מחשבים מחוברים ינותקו. מקומות שמורים עם ציטוטים יימחקו; ★, תגיות ומדפים יישארו.
removeOne|Удалить эту книгу|Remove this book|הסרת הספר הזה
removeOneAsk|Книга исчезнет с полок на всех устройствах. Готовые уроки останутся.|The book will leave the shelves on all devices. Finished lessons will stay.|הספר ייעלם מהמדפים בכל המכשירים. שיעורים מוכנים יישארו.
remove|Удалить|Remove|הסרה
cancel|Отменить|Cancel|ביטול
contents|О книге|About the book|על הספר
textSize|Размер текста|Text size|גודל הטקסט
larger|Крупнее|Larger|הגדלה
smaller|Мельче|Smaller|הקטנה
next|Дальше|Next|הבא
prev|Назад|Back|הקודם
unread|На этой странице текст не распознан|The text on this page has not been recognised|הטקסט בעמוד הזה לא זוהה
viewText|Текст|Text|טקסט
viewPage|Страница|Page|עמוד
view|Вид страницы|Page view|תצוגת העמוד
pageAlt|Страница {n} оригинала|Page {n} of the original|עמוד {n} במקור
unreadShown|Текст не распознан, это сама страница|The text has not been recognised, this is the page itself|הטקסט לא זוהה, זה העמוד עצמו
pageBad|Эту страницу показать нельзя|This page cannot be shown|אי אפשר להציג את העמוד הזה
fileAway|Оригинал сейчас недоступен|The original is not available right now|המקור אינו זמין כרגע
openFile|Открыть файл|Open the file|פתיחת הקובץ
emptyPage|Пустая страница|Empty page|עמוד ריק
goTo|Перейти к странице|Go to page|מעבר לעמוד
orderDot|Сделать учебной (заказ dot)|Make it a lesson (order from dot)|להפוך לשיעור (הזמנה מ-dot)
orderHelper|Сделать учебной|Make it a lesson|להפוך לשיעור
queuedHelper|Заказано, ждёт помощника|Ordered, waiting for the assistant|הוזמן, ממתין לעוזר
takenHelper|Помощник готовит урок|The assistant is preparing the lesson|העוזר מכין את השיעור
openLesson|Открыть урок|Open the lesson|פתיחת השיעור
failedHelper|Помощник не смог: {reason}|The assistant could not do it: {reason}|העוזר לא הצליח: {reason}
look|dot заглянет около {time}|dot will look in at about {time}|dot יבדוק בסביבות {time}
nextQueuedHelper|Следующая часть: ждёт помощника|Next part: waiting for the assistant|החלק הבא: ממתין לעוזר
nextTaken|Следующая часть готовится|The next part is being prepared|החלק הבא בהכנה
nextFailed|Следующая часть не получилась: {reason}|The next part did not work out: {reason}|החלק הבא לא הצליח: {reason}
orderNext|Заказать следующую часть|Order the next part|להזמין את החלק הבא
studyBooks|Учебные книги|Study books|ספרי לימוד
wholeBook|Вся книга: {size}|The whole book: {size}|כל הספר: {size}
rowsCount|строк: {n}|lines: {n}|שורות: {n}
scansCount|страниц-картинок: {n}|picture pages: {n}|עמודי תמונה: {n}
fixedCount|исправлено по странице: {n}|corrected from the page: {n}|תוקן לפי העמוד: {n}
linesCount|строк в файле: {n}|lines in the file: {n}|שורות בקובץ: {n}
makeWhole|Сделать всю книгу|Make the whole book|להכין את כל הספר
onlyPages|Только страницы…|Only some pages…|רק עמודים…
orderPages|Заказать страницы|Order these pages|להזמין את העמודים
pageFrom|С какой страницы|From page|מעמוד
pageTo|По какую|To page|עד עמוד
pagesWrong|Проверьте номера страниц|Check the page numbers|בדקו את מספרי העמודים
changed|Здесь уже что-то изменилось. Откройте книгу ещё раз.|Something has changed here. Open the book again.|משהו השתנה כאן. פתחו את הספר שוב.
bookOrdered|Заказана вся книга|The whole book is ordered|כל הספר הוזמן
pagesOrdered|Страницы заказаны|The pages are ordered|העמודים הוזמנו
dotWorking|dot готовит следующую часть|dot is preparing the next part|dot מכין את החלק הבא
dotDoes|Сейчас dot делает: {pages}|dot is now doing: {pages}|dot מכין עכשיו: {pages}
courseStopped|Остановлено|Stopped|נעצר
fileGone|Этого файла больше нет в библиотеке. Готовые части остались|This file is no longer in the library. The finished parts are kept|הקובץ הזה כבר לא בספרייה. החלקים המוכנים נשמרו
courseDone|Всё заказанное готово|Everything ordered is ready|כל מה שהוזמן מוכן
notOrdered|Книга ещё не заказана|The book has not been ordered yet|הספר עדיין לא הוזמן
goOn|Продолжить|Go on|להמשיך
allParts|Все части|All parts|כל החלקים
cardParts|частей: {n}|parts: {n}|חלקים: {n}
partsReady|Готово частей: {n}|Parts ready: {n}|חלקים מוכנים: {n}
partsRange|Части {from}–{to}|Parts {from}–{to}|חלקים {from}–{to}
partN|часть {n}|part {n}|חלק {n}
readPart|Читать часть {n}|Read part {n}|לקרוא את חלק {n}
readyPart|готово|ready|מוכן
readDone|прочитано|read|נקרא
emptyPart|пропущено|left out|הושמט
fix|Исправить урок|Correct the lesson|לתקן את השיעור
fixAbout|dot сверит урок со страницей книги и исправит найденное. Урок можно читать и сейчас.|dot will check the lesson against the page of the book and correct what it finds. You can go on reading.|dot ישווה את השיעור לעמוד בספר ויתקן את מה שימצא. אפשר להמשיך לקרוא.
fixWish|Что не так (можно не писать)|What is wrong (optional)|מה לא בסדר (לא חובה)
fixSend|Отправить dot|Send to dot|לשלוח ל-dot
fixWaits|Исправление ждёт dot|The correction is waiting for dot|התיקון ממתין ל-dot
fixGoes|dot исправляет урок|dot is correcting the lesson|dot מתקן את השיעור
fixFailed|Исправить не получилось|The correction did not work out|התיקון לא הצליח
fixDone|Исправлено строк: {n}|Lines corrected: {n}|שורות שתוקנו: {n}
fixUndone|Открыт прежний вариант|This is the earlier version|מוצגת הגרסה הקודמת
fixNothing|Проверено, ошибок нет|Checked, no mistakes|נבדק, אין טעויות
fixRead|Урок можно читать, пока он исправляется.|You can read the lesson while it is being corrected.|אפשר לקרוא את השיעור בזמן התיקון.
fixCancel|Отменить исправление|Cancel the correction|לבטל את התיקון
fixBack|Вернуть прежний вариант|Bring back the earlier version|להחזיר את הגרסה הקודמת
fixAgain|Вернуть исправленный вариант|Bring back the corrected version|להחזיר את הגרסה המתוקנת
fixMore|Исправить ещё|Correct more|לתקן עוד
fixTaken|dot уже работает над этим уроком|dot is already working on this lesson|dot כבר עובד על השיעור הזה
fixNoBook|Этой книги больше нет в «Моей библиотеке»|This book is no longer in “My library”|הספר הזה כבר לא ב„הספרייה שלי”
onePage|с. {n}|p. {n}|עמ׳ {n}
pagesRange|с. {from}–{to}|pp. {from}–{to}|עמ׳ {from}–{to}
leftOut|Пропущено строк: {n}|Lines left out: {n}|שורות שהושמטו: {n}
leftOutTitle|Что пропустил dot|What dot left out|מה dot השמיט
doAnyway|Всё равно сделать|Do it anyway|להכין בכל זאת
failedParts|Не получилось: {n}|Did not work out: {n}|לא הצליחו: {n}
daysLeft|Осталось примерно дней: {n}|About {n} more days|נותרו בערך {n} ימים
openBook|Открыть книгу|Open the book|לפתוח את הספר
queueFullHelper|У помощника уже 20 заказов в очереди|The assistant already has 20 orders waiting|לעוזר כבר יש 20 הזמנות בתור
noHebrew|Здесь нет текста на иврите|There is no Hebrew text here|אין כאן טקסט בעברית
bookEnd|Книга закончилась, все части уже заказаны|The book is finished, every part has been ordered|הספר הסתיים, כל החלקים הוזמנו
noHelper|Сначала подключите ИИ-ассистента|Connect an AI assistant first|קודם חברו עוזר AI
connectHelper|Подключить|Connect|חיבור
taken|Урок уже готовится, отменить нельзя|The lesson is already being prepared and cannot be cancelled|השיעור כבר בהכנה ואי אפשר לבטל
reading2|Читаем книги: {done} из {all}|Reading books: {done} of {all}|קוראים ספרים: {done} מתוך {all}
looking|Просматриваем папку…|Looking through the folder…|עוברים על התיקייה…
uploadDone|Готово, книги в библиотеке|Done, the books are in the library|מוכן, הספרים בספרייה
stop|Остановить|Stop|עצירה
stopped|Остановлено. Прочитанные книги уже на полках.|Stopped. The books already read are on the shelves.|נעצר. הספרים שכבר נקראו נמצאים על המדפים.
waitNet|Продолжим, когда появится связь|We will go on when the connection is back|נמשיך כשהחיבור יחזור
unreadable|Не удалось прочитать: {n}|Could not be read: {n}|לא ניתן היה לקרוא: {n}
full|Место для книг закончилось|There is no more room for books|נגמר המקום לספרים
badPassword|Файл защищён паролем|The file is password-protected|הקובץ מוגן בסיסמה
badFile|Файл повреждён|The file is damaged|הקובץ פגום
badSize|Файл слишком большой|The file is too large|הקובץ גדול מדי
badEmpty|В файле нет текста|There is no text in the file|אין טקסט בקובץ
badAccess|Нет доступа к файлу|The file cannot be opened|אין גישה לקובץ
folderAsk|Проверить папку «{name}» на новые книги?|Check the folder “{name}” for new books?|לבדוק אם יש ספרים חדשים בתיקייה „{name}”?
check|Проверить|Check|בדיקה
folderLost|Папка «{name}» сейчас недоступна. Книги остаются на полках.|The folder “{name}” is not available right now. The books stay on the shelves.|התיקייה „{name}” אינה זמינה כעת. הספרים נשארים על המדפים.
moveOld|В этом браузере уже прочитано книг: {n}|Books already read in this browser: {n}|ספרים שכבר נקראו בדפדפן זה: {n}
move|Перенести в аккаунт|Move to the account|העברה לחשבון`;
export const languages = ['ru', 'en', 'he'];
export const strings = Object.fromEntries(table.split('\n').map(line => { const [key, ...v] = line.split('|'); return [key, Object.fromEntries(languages.map((l, i) => [l, v[i]]))]; }));
export let lang = 'ru';
export function setLang(l) { lang = languages.includes(l) ? l : 'ru'; }
export const t = (key, values = {}) => strings[key][lang].replace(/\{(\w+)\}/g, (m, k) => values[k] ?? m);
export const number = n => new Intl.NumberFormat(lang === 'he' ? 'he-IL' : lang === 'en' ? 'en-US' : 'ru-RU').format(n);
