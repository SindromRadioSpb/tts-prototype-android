import { languages, translator } from './strings.mjs';

const table = `title|Поиск на компьютере|Search on your PC|חיפוש במחשב
intro|Подключите большую коллекцию к «Моей библиотеке». Программа для Windows ищет в книгах и распознаёт сканы на самом компьютере.|Connect a large collection to My library. The Windows app searches books and recognizes scans on your computer.|חברו אוסף גדול לספרייה שלכם. תוכנת Windows מחפשת בספרים ומזהה טקסט בסריקות במחשב עצמו.
download|Скачать для Windows · ZIP|Download for Windows · ZIP|הורדה ל־Windows · ZIP
package|Архив без установщика и языковых моделей. Программа ничего не устанавливает автоматически.|No installer or language models in the archive. The app installs nothing automatically.|הארכיון אינו כולל תוכנת התקנה או מודלים לשוניים. שום דבר אינו מותקן אוטומטית.
mobile|Откройте эту страницу на компьютере с Windows. Телефон не получает доступ к его диску. Готовые личные уроки можно открыть в Зале.|Open this page on your Windows PC. Your phone cannot access its drive. You can open synced private lessons in the Reading Room.|פתחו את הדף במחשב Windows. לטלפון אין גישה לכונן המחשב. אפשר לפתוח שיעורים אישיים מסונכרנים בחדר הקריאה.
before|Что понадобится|What you need|מה נדרש
python|Python 3.11 или новее с PyMuPDF и tkinter. Команда python должна быть доступна в Windows.|Python 3.11 or later with PyMuPDF and tkinter. Windows must recognize the python command.|Python בגרסה 3.11 ומעלה עם PyMuPDF ו־tkinter. הפקודה python צריכה להיות זמינה ב־Windows.
node|Node.js 22 или новее. Дополнительные пакеты npm для запуска не нужны.|Node.js 22 or later. No separate npm installation step.|Node.js בגרסה 22 ומעלה. אין צורך בהתקנה נפרדת של חבילות npm.
optional|По желанию — модель E5 для поиска по смыслу и языковые файлы для распознавания сканов.|Optional E5 model for semantic search and language files for scan recognition.|לבחירתכם, מודל E5 לחיפוש לפי משמעות וקובצי שפה לזיהוי טקסט בסריקות.
stepOne|Выберите книги|Choose your books|בחירת ספרים
unzip|Распакуйте архив целиком в отдельную папку. Дважды щёлкните Library.cmd.|Extract the entire archive into its own folder. Double-click Library.cmd.|חלצו את כל הארכיון לתיקייה נפרדת ולחצו פעמיים על Library.cmd.
pick|В окне программы выберите папку с книгами или готовый каталог CSV. Для папки программа составит каталог сама. Поддерживаются PDF, EPUB, DOCX, HTML и TXT.|Select a folder of books or an existing CSV catalogue. If you choose a folder, the app builds the catalogue for you. Supported formats include PDF, EPUB, DOCX, HTML and TXT.|בחרו תיקיית ספרים או קטלוג CSV קיים. אם בחרתם תיקייה, התוכנה תיצור עבורה קטלוג. הפורמטים הנתמכים הם PDF, EPUB, DOCX, HTML ו־TXT.
csv|Если у вас уже есть CSV|If you already have a CSV|שימוש בקטלוג CSV קיים
csvFields|Нужен файл UTF-8 с разделителем «точка с запятой». В первой строке укажите как минимум эти столбцы.|Use a UTF-8 file with semicolon separators. Include at least these column names on the first line.|השתמשו בקובץ UTF-8 עם נקודה ופסיק כמפריד. בשורה הראשונה יש לכלול לפחות את העמודות האלה.
rows|Для каждой сохранённой книги укажите saved в поле status, идентификатор в id, название в title и контрольную сумму файла SHA-256 в sha256. Строки с другим статусом пропускаются.|For each saved book, enter saved under status, its identifier under id, the title under title and its file’s SHA-256 checksum under sha256. Other statuses are skipped.|לכל ספר שנשמר רשמו saved בעמודת status, מזהה בעמודת id, כותרת בעמודת title וערך SHA-256 של הקובץ בעמודת sha256. רשומות עם מצב אחר יידלגו.
relative|В local укажите путь от папки CSV до файла, например books/atlas.pdf. Буква диска не нужна. При переносе коллекции сохраните расположение файлов относительно каталога.|In local, enter the path relative to the CSV folder, such as books/atlas.pdf. Leave out the drive letter. When moving the collection, keep the books in the same relative locations.|בעמודת local רשמו נתיב ביחס לתיקיית הקטלוג, למשל books/atlas.pdf, בלי אות כונן. בעת העתקה שמרו על מבנה התיקיות ביחס לקטלוג.
stepTwo|Выберите возможности поиска|Choose search features|בחירת אפשרויות חיפוש
plain|Начать можно с поиска по словам. Две дополнительные возможности включаются отдельно. Если нужные файлы уже есть на компьютере, выберите их в программе.|You can start with word search. Turn on either extra feature independently. If the files are already on your PC, select them in the app.|אפשר להתחיל בחיפוש לפי מילים. ניתן להפעיל כל אחת משתי האפשרויות בנפרד. אם הקבצים כבר נמצאים במחשב, בחרו אותם בתוכנה.
neural|Поиск по смыслу на русском и иврите|Semantic search in Russian and Hebrew|חיפוש לפי משמעות בעברית וברוסית
neuralHelp|Включите E5. Выберите папку модели и файл python.exe из окружения с torch, transformers и numpy. Используйте следующую версию модели.|Enable E5. Select the model folder and a python.exe from an environment with torch, transformers and numpy. Use this revision of the model.|הפעילו את E5. בחרו את תיקיית המודל ואת קובץ python.exe מהסביבה עם torch, transformers ו־numpy. השתמשו בגרסה הבאה של המודל.
fileHelp|В выбранной папке должны находиться все шесть файлов этой версии. Программа проверит их перед загрузкой.|The selected folder must contain all six files from this revision. The app checks them before loading the model.|כל ששת הקבצים מגרסה זו צריכים להיות בתיקייה שנבחרה. התוכנה בודקת אותם לפני טעינת המודל.
compute|Первая обработка большой коллекции может занять много времени, особенно без видеокарты с поддержкой CUDA. В библиотеке видно, сколько страниц уже обработано моделью.|Processing a large collection for the first time can take a long time, especially without a CUDA-capable GPU. The library shows how many pages the model has processed.|עיבוד ראשוני של אוסף גדול עשוי להימשך זמן רב, במיוחד ללא כרטיס מסך עם תמיכה ב־CUDA. בספרייה מוצג מספר העמודים שכבר עובדו במודל.
ocr|Распознавание сканов на иврите и других языках|Recognize scans in Hebrew and other languages|זיהוי טקסט בסריקות בעברית ובשפות נוספות
ocrHelp|Для печатного иврита рекомендуем Rivok Hebrew 2.2, полную версию int8. Она распознаёт иврит с огласовками, английский и цифры. Программа OCR входит в архив, файл модели загружается отдельно по вашему выбору.|For printed Hebrew we recommend the full Rivok Hebrew 2.2 int8 model. It reads Hebrew with vowel points, English and digits. The ZIP includes the OCR engine. You choose whether to download the model separately.|לעברית מודפסת מומלץ המודל המלא Rivok Hebrew 2.2 בגרסת int8. הוא מזהה עברית מנוקדת, אנגלית וספרות. מנוע הזיהוי כלול בארכיון. תוכלו להוריד את המודל בנפרד לפי בחירתכם.
rivokDownload|Скачать heb_rivok.traineddata · 5,7 МБ ↗|Download heb_rivok.traineddata · 5.7 MB ↗|הורדת heb_rivok.traineddata בגודל 5.7 MB ↗
languages|Сохраните файл под именем heb_rivok.traineddata. В окне программы включите OCR и укажите папку, где лежит этот файл. Если в папке несколько моделей, используется только Rivok. Файлы eng и rus добавлять не нужно.|Keep the filename heb_rivok.traineddata. Enable OCR in the app and choose the folder containing this file. Rivok runs alone even if other language files are present. Extra eng and rus files are unnecessary.|שמרו את הקובץ בשם heb_rivok.traineddata. הפעילו OCR בתוכנה ובחרו בתיקייה שבה שמרתם אותו. רק Rivok יופעל גם אם יש בתיקייה מודלים נוספים. אין צורך להוסיף קובצי eng או rus.
ocrCaution|Уверенность OCR — оценка программы. Даже при высоком балле возможны ошибки в словах, огласовках и порядке строк. Откройте оригинал страницы и сверьте важные фрагменты перед занятием.|OCR confidence is an estimate. Even a high score can miss errors in words, vowel points or reading order. Open the original page and check important passages before studying.|רמת הביטחון של הזיהוי היא הערכה בלבד. גם בציון גבוה ייתכנו שגיאות במילים, בניקוד ובסדר השורות. לפני הלימוד פתחו את עמוד המקור ובדקו קטעים חשובים.
checksum|Как проверить версию файла|Check the file version|בדיקת גרסת הקובץ
hashHelp|Программа сверяет контрольную сумму перед запуском. Если она отличается, проверьте, что скачали версию 2.2 из папки tessdata. Варианты Lite и tessdata_best не поддерживаются.|The app checks the file before starting. A mismatch means you should check that you downloaded version 2.2 from the tessdata folder. Lite and tessdata_best are unsupported.|התוכנה בודקת את הקובץ לפני ההפעלה. במקרה של אי־התאמה ודאו שהורדתם את גרסה 2.2 מהתיקייה tessdata. גרסאות Lite ו־tessdata_best אינן נתמכות.
legacy|Если раньше вы использовали Tesseract Fast|If you previously used Tesseract Fast|המשך שימוש ב־Tesseract Fast
legacyHelp|Для прежнего режима выберите папку с heb.traineddata без файла Rivok. В неё можно добавить eng.traineddata и rus.traineddata. В карточке страницы видно, какая модель распознала текст.|For the earlier mode choose a folder containing heb.traineddata without the Rivok file. You can add eng.traineddata and rus.traineddata there. Each recognized page shows which model read it.|למצב הקודם בחרו תיקייה עם heb.traineddata בלי קובץ Rivok. אפשר להוסיף לתיקייה eng.traineddata ו־rus.traineddata. בכל עמוד שזוהה מוצג המודל שקרא אותו.
stepThree|Подключите этот браузер|Connect this browser|חיבור הדפדפן הזה
connect|Запустите программу и откройте «Моя библиотека» в своём аккаунте. В разделе «На этом ПК» один раз введите код из программы. Он действует 10 минут. Для версии 3.11.1141 сначала закройте окно, оставив обработку в фоне, и запустите обновлённую программу.|Start the app, sign in and open My library. In This PC enter the code from the app once. It lasts 10 minutes. If you have version 3.11.1141, close its window, keep indexing in the background and run the updated app first.|הפעילו את התוכנה והיכנסו לספרייה שלי בחשבון שלכם. בחרו במחשב הזה והזינו פעם אחת את הקוד מהתוכנה. תוקפו עשר דקות. בגרסה 3.11.1141 סגרו את החלון, השאירו את העיבוד ברקע והפעילו את התוכנה המעודכנת.
permission|Если браузер спросит разрешение на доступ к локальной сети, оно нужно для связи с программой на этом ПК. Не передавайте код другим людям.|If the browser asks for local network permission, it needs this to reach the app on this PC. Keep your code private.|אם הדפדפן מבקש גישה לרשת המקומית, היא נדרשת לחיבור לתוכנה במחשב הזה. אל תשתפו את הקוד.
open|Открыть мою библиотеку|Open my library|פתיחת הספרייה שלי
after|Как продолжить позже|Returning later|חזרה בהמשך
usage|Поиск и чтение выполняются на компьютере. Чтобы заниматься на телефоне, подтвердите отправку выбранного отрывка в личный урок. Книга останется на компьютере.|Search and reading happen on your PC. To study on your phone, confirm a private lesson from a selected passage. The book stays on your computer.|החיפוש והקריאה מתבצעים במחשב. ללימוד בטלפון אשרו שליחת קטע נבחר לשיעור אישי. הספר נשאר במחשב.
pause|В этом же профиле браузера и аккаунте связь восстанавливается автоматически, когда программа открыта. Закрыв окно, можно оставить индексацию в фоне. Для отзыва доступа откройте «Состояние индекса» или выберите «Отозвать доступ» в программе. Новый код отменит прежнюю привязку.|The same browser profile and account reconnect automatically when the app is open. Indexing may continue after you close the window. Revoke access in Index status or in the PC app. Issuing a new code cancels the previous pairing.|באותו פרופיל דפדפן ובאותו חשבון החיבור יתחדש אוטומטית כשהתוכנה פתוחה. אפשר להשאיר את העיבוד ברקע לאחר הסגירה. לביטול הגישה בחרו במצב האינדקס או בביטול גישה בתוכנה. קוד חדש יבטל את החיבור הקודם.
storage|Где хранятся данные|Where data is stored|מיקום הנתונים
folder|Для каждого каталога программа выбирает отдельную папку профиля Windows. В ней хранятся индекс, копия каталога и извлечённый текст.|Each catalogue has a separate folder in your Windows profile. It contains the index, a copy of the catalogue and extracted text.|לכל קטלוג יש תיקייה נפרדת בפרופיל Windows. בתיקייה נשמרים האינדקס, עותק הקטלוג והטקסט שחולץ.
safe|Храните эту папку как личные документы. На общем компьютере используйте отдельные профили Windows и браузера.|Protect this folder like your personal documents. On a shared computer, use separate Windows and browser profiles.|הגנו על התיקייה כמו על מסמכים אישיים. במחשב משותף השתמשו בפרופילים נפרדים של Windows ושל הדפדפן.`;

const labels = new Map(table.split('\n').map(row => {
  const [key, ru, en, he] = row.split('|');
  return [key, { ru, en, he }];
}));
const picker = document.getElementById('language');
const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
  || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
if (mobile) {
  document.getElementById('download').hidden = true;
  document.getElementById('platform').dataset.key = 'mobile';
}
function apply(lang) {
  picker.value = lang;
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  const t = translator(lang);
  for (const node of document.querySelectorAll('[data-key]')) {
    node.textContent = labels.get(node.dataset.key)?.[lang] ?? t(node.dataset.key);
  }
  document.title = labels.get('title')[lang] + ' · LinguistPro';
}
let language;
try { language = localStorage.getItem('app.locale'); } catch { /* ephemeral session */ }
apply(languages.includes(language) ? language : 'ru');
picker.onchange = () => {
  apply(picker.value);
  try { localStorage.setItem('app.locale', picker.value); } catch { /* ephemeral session */ }
};
