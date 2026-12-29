const table = `library|Моя библиотека|My library|הספרייה שלי
room|Зал|Reading room|קריאה
plan|План|Plan|תוכנית
manage|Источники|Sources|מקורות
add|Добавить|Add|הוספה
first|Ищите по своим книгам на двух языках|Search your books in two languages|חיפוש בספרים שלכם בשתי שפות
privacy|Книги и индекс остаются в этом браузере. В личный урок можно отправить только выбранный текст после подтверждения.|Books and index stay in this browser. Only selected text can be sent to a private lesson after confirmation.|הספרים והאינדקס נשארים בדפדפן הזה. רק טקסט נבחר יישלח לשיעור אישי לאחר אישור.
device|На телефоне доступны выбранные здесь файлы и синхронизированные уроки. Доступа к диску компьютера нет. Для общего компьютера используйте отдельный профиль браузера.|On mobile you can use local files and synced lessons. There is no access to your computer’s disk. Use a separate browser profile on shared computers.|בטלפון זמינים קבצים מקומיים ושיעורים מסונכרנים. אין גישה לכונן המחשב. במחשב משותף השתמשו בפרופיל דפדפן נפרד.
folder|Выбрать папку|Choose folder|בחירת תיקייה
files|Выбрать файлы|Choose files|בחירת קבצים
close|Закрыть|Close|סגירה
pause|Пауза|Pause|השהיה
resume|Продолжить|Resume|המשך
cancel|Остановить|Stop|עצירה
scan|Обновить|Refresh|רענון
rebuild|Перестроить индекс|Rebuild index|בנייה מחדש
disconnect|Отключить|Disconnect|ניתוק
confirm|Удалить локальный индекс источника вместе с правками карточек? Файлы и уроки сохранятся.|Remove this source’s local index and record edits? Files and lessons will remain.|להסיר את האינדקס המקומי עם העריכות? הקבצים והשיעורים יישמרו.
confirmFolder|Выберите ту же папку. Записи об отсутствующих файлах будут удалены из индекса.|Choose the same folder. Missing files will be removed from the index.|בחרו באותה תיקייה. קבצים חסרים יוסרו מהאינדקס.
ocr|Распознавание сканов|Recognize scans|זיהוי טקסט בסריקות
ocrInfo|Для иврита выберите heb_rivok.traineddata отдельно. Для страниц без текста выберите до четырёх локальных моделей Tesseract LSTM, например heb.traineddata для иврита, rus или eng. Затем обновите папку или выберите файлы снова. Модели действуют до закрытия страницы. Автоматической загрузки нет.|For Hebrew select heb_rivok.traineddata on its own. For pages without text choose up to four local Tesseract LSTM models such as heb.traineddata for Hebrew, rus or eng. Then refresh or reselect files. Models last until you close this page. Nothing downloads automatically.|לעברית בחרו בקובץ heb_rivok.traineddata בלבד. לעמודים ללא טקסט בחרו עד ארבעה קובצי Tesseract LSTM מקומיים כגון heb.traineddata לעברית, rus או eng. רעננו או בחרו שוב בקבצים. המודלים זמינים עד סגירת הדף. אין הורדה אוטומטית.
catalogImport|Импорт каталога CSV|Import CSV catalog|ייבוא קטלוג CSV
csvInfo|Только карточки. Первая строка — названия столбцов. Обязателен title (название), можно добавить author, year, isbn, topic, source, license. Кодировка UTF-8.|Records only. The first row must include title. Optional columns include author, year, isbn, topic, source, license. Use UTF-8.|כרטיסים בלבד. שורת הכותרות חייבת לכלול title. אפשר להוסיף author, year, isbn, topic, source, license. קידוד UTF-8.
csvButton|Выбрать CSV|Choose CSV|בחירת CSV
backup|Резервная копия индекса|Index backup|גיבוי האינדקס
backupInfo|Копия содержит личные тексты и карточки. Храните её в безопасном месте. Восстановление добавляет отсутствующие записи. Доступ к оригиналам нужно дать заново.|The backup contains private text and records. Store it securely. Restore adds missing records. Grant access to originals again.|הגיבוי כולל טקסטים וכרטיסים אישיים. שמרו אותו במקום בטוח. השחזור מוסיף רשומות חסרות. יש לאפשר שוב גישה לקבצים.
export|Сохранить копию|Save backup|שמירת עותק
restore|Восстановить|Restore|שחזור
search|Найти|Search|חיפוש
placeholder|Слово или «фраза»|Word or “exact phrase”|מילה או "ביטוי מדויק"
field|Везде|All fields|כל השדות
text|В тексте|Text|בטקסט
types|Все типы|All types|כל הסוגים
sources|Все источники|All sources|כל המקורות
recent|Недавние|Recent|אחרונים
similar|Возможные дубли|Possible duplicates|כפילויות אפשריות
exact|Точные дубли|Exact copies|עותקים זהים
ocrPending|Нужен OCR|Needs OCR|נדרש OCR
research|Сверить источники|Compare sources|השוואת מקורות
quotes|Цитаты из найденных фрагментов|Quotes from matching passages|ציטוטים מהקטעים שנמצאו
conclusion|Вывод по поиску|Search finding|מסקנת החיפוש
caution|Совпадение слов не подтверждает достоверность источников. Для разбора выберите фрагмент и передайте его наставнику через личное поручение.|Matching words do not establish reliability. For analysis, select a passage and send it to your tutor as a private task.|התאמת מילים אינה מאמתת את המקורות. לניתוח בחרו קטע ושלחו אותו למנחה כמשימה אישית.
more|Показать ещё|Show more|הצגת עוד
prev|Назад|Back|הקודם
next|Далее|Next|הבא
study|Изучать в LinguistPro|Study in LinguistPro|לימוד ב־LinguistPro
original|Оригинал|Original|מקור
card|Карточка|Details|פרטים
rightsNote|Для личного использования. Карточка не даёт права на публикацию.|Personal use only. A record does not grant publication rights.|לשימוש אישי בלבד. כרטיס אינו מקנה זכויות פרסום.
save|Сохранить|Save|שמירה
history|История изменений|Change history|היסטוריית שינויים
accountIntro|Войдите в свой аккаунт, чтобы открыть библиотеку в этом браузере или подключить поиск на компьютере.|Sign in to open your library in this browser or connect to the search app on your computer.|היכנסו לחשבון כדי לפתוח את הספרייה בדפדפן או להתחבר לתוכנת החיפוש במחשב.
signin|Войти в LinguistPro|Sign in to LinguistPro|כניסה ל־LinguistPro
offline|Для проверки аккаунта нужно подключение. Индекс остаётся на устройстве.|Connect to verify your account. The index stays on this device.|דרוש חיבור לאימות החשבון. האינדקס נשאר במכשיר.
retry|Повторить|Retry|ניסיון חוזר
ready|Готово|Ready|מוכן
interrupted|Работа прервана. Обновите источник или выберите файлы снова.|Interrupted. Refresh or reselect files.|העבודה נקטעה. רעננו או בחרו קבצים מחדש.
stopped|Остановлено. Готовые файлы сохранены.|Stopped. Indexed files were kept.|נעצר. הקבצים שנוספו נשמרו.
busy|Идёт обновление. Дождитесь завершения в этой или другой вкладке.|Update in progress. Wait for this or another tab to finish.|מתבצע עדכון. המתינו לסיום כאן או בלשונית אחרת.
storage|Не удалось открыть индекс. Проверьте свободное место и доступ к хранилищу.|Cannot access index. Check available space and browser storage permissions.|לא ניתן לפתוח את האינדקס. בדקו מקום פנוי והרשאות אחסון.
quota|Недостаточно места. Освободите место и повторите.|Storage full. Free some space and retry.|האחסון מלא. פנו מקום ונסו שוב.
unavailable|Этой версии нет на устройстве. Подключите оригинал на этом компьютере.|This version is unavailable on this device. Select the original here.|גרסה זו אינה במכשיר. בחרו בקובץ המקורי כאן.
access|Нет доступа. Выберите исходный файл или папку заново.|No access. Select the original file or folder again.|אין גישה. בחרו מחדש בקובץ או בתיקייה.
version|Версия отличается. Выберите тот же файл или обновите индекс.|Different version. Select the same file or refresh the index.|הגרסה שונה. בחרו באותו קובץ או רעננו את האינדקס.
csv|Проверьте заголовки и кодировку CSV.|Check CSV headers and encoding.|בדקו כותרות וקידוד CSV.
invalidBackup|Копия повреждена, несовместима или принадлежит другому аккаунту.|Damaged, incompatible or different account backup.|הגיבוי פגום, אינו תואם או שייך לחשבון אחר.
size|Слишком большой файл|File too large|קובץ גדול מדי
stale|Последняя доступная версия. Обновление не удалось.|Last available version. Update failed.|הגרסה הזמינה האחרונה. העדכון נכשל.
invalid|Не удалось прочитать файл|Cannot read file|קריאת הקובץ נכשלה
added|Новые|New|חדשים
changed|Обновлены|Updated|עודכנו
unchanged|Без изменений|Unchanged|ללא שינוי
duplicates|Копии|Copies|עותקים
errors|Ошибки|Errors|שגיאות
removed|Убраны из индекса|Removed from index|הוסרו מהאינדקס
pending|Осталось|Pending|נותרו
documents|Документы|Documents|מסמכים
results|Совпадения|Matches|התאמות
none|Ничего не найдено. Проверьте фильтры или попробуйте другую форму слова.|No matches. Check filters or try another word form.|לא נמצאו התאמות. בדקו מסננים או נסו צורת מילה אחרת.
mode|Слова, формы и словарь RU ↔ HE. Без нейросетевой модели.|Words, inflections and RU ↔ HE dictionary. No neural model.|מילים, נטיות ומילון רוסי־עברי. ללא מודל עצבי.
basic|Используется сокращённый словарь.|Using the compact dictionary.|מילון מצומצם.
physical|Страница PDF|PDF page|עמוד PDF
printed|Метка издания|Page label|תווית עמוד
part|Фрагмент|Passage|קטע
selection|Выделите строки для урока или возьмите весь фрагмент.|Select lines for a lesson or use this passage.|סמנו שורות לשיעור או השתמשו בקטע כולו.
unknown|Тип не указан|Unclassified|ללא סיווג
book|Полная книга|Full book|ספר מלא
chapter|Глава|Chapter|פרק
story|Рассказ|Story|סיפור
article|Журнальная статья|Journal article|מאמר בכתב עת
monograph|Монография|Monograph|מונוגרפיה
collection|Сборник|Collection|אוסף
online|Онлайн-ресурс|Online resource|מקור מקוון
partial|Неполный текст|Partial text|טקסט חלקי
error|Ошибка|Error|שגיאה
type|Тип|Type|סוג
title|Название|Title|כותרת
titleRu|Название на русском|Russian title|כותרת ברוסית
titleEn|Название на английском|English title|כותרת באנגלית
author|Автор|Author|מחבר
translator|Переводчик|Translator|מתרגם
publisher|Издатель|Publisher|מוציא לאור
year|Год издания|Publication year|שנת פרסום
originalYear|Год оригинала|Original year|שנת המקור
translationYear|Год перевода|Translation year|שנת תרגום
isbn|ISBN|ISBN|ISBN
genre|Жанр|Genre|סוגה
topic|Тема|Topic|נושא
age|Возраст|Age group|גיל
summary|Аннотация|Summary|תקציר
source|Источник|Source|מקור
rights|Права|Rights|זכויות
license|Лицензия|License|רישיון
evidence|Подтверждение прав|Rights evidence|אסמכתה לזכויות
work|Произведение|Work|יצירה
edition|Издание|Edition|מהדורה
complexity|Примерная сложность иврита по длине слов|Estimated Hebrew difficulty by word length|רמת עברית משוערת לפי אורך מילים
easy|Ниже средней|Lower|נמוכה
medium|Средняя|Medium|בינונית
hard|Выше средней|Higher|גבוהה
ranking|Первые совпадения · поиск продолжается|First matches · still searching|התאמות ראשונות · החיפוש נמשך
sample|Сопоставлено источников из выдачи|Sources compared from these results|מקורות שנבדקו מתוך התוצאות
overlap|Повторяющиеся слова и годы в цитатах|Words and years shared by excerpts|מילים ושנים המשותפות לציטוטים
waiting|Подготовка…|Preparing…|בהכנה…
emptyFolder|Подходящих файлов нет.|No supported files.|אין קבצים מתאימים.
ocrError|Распознавание не удалось. Проверьте модель и язык.|OCR failed. Check the model and language.|זיהוי הטקסט נכשל. בדקו את המודל והשפה.
partialText|Некоторые страницы не удалось прочитать.|Some pages could not be read.|לא ניתן לקרוא חלק מהעמודים.
localFiles|Отдельные файлы|Individual files|קבצים בודדים
expand|Читать дальше|Extend passage|הרחבת הקטע
collapse|Один абзац|One paragraph|פסקה אחת
boundary|Конец раздела или достигнут предел объёма.|End of section or size limit reached.|סוף הפרק או מגבלת גודל.
local|Только на этом устройстве|On this device only|במכשיר זה בלבד`;
const labels=new Map(table.split('\n').map(row=>{const [k,...v]=row.split('|');return [k,v];}));
export const languages=['ru','en','he'];
export function translator(lang){const i=languages.indexOf(lang);return k=>labels.get(k)?.[i]||k;}
