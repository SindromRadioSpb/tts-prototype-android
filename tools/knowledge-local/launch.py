"""LinguistPro Knowledge Library. Local launcher only; explicit start and pairing."""
from __future__ import annotations

import argparse
import hashlib
import json
import locale
import os
from pathlib import Path
from queue import Empty, Queue
import shutil
import subprocess
import sys
import threading
import webbrowser

SITE = 'https://linguistpro.kolosei.com/knowledge-classic.html'
RIVOK_FILE = 'heb_rivok.traineddata'
RIVOK_SHA256 = '48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e'
LANG = ('ru', 'en', 'he')
FIELDS = ('data', 'catalog', 'root', 'model', 'interpreter', 'models')
LABELS = r"""name|Моя библиотека|My library|הספרייה שלי
source|Какие книги подключить|Choose books to index|בחירת ספרים למפתוח
folder|Папка|Folder|תיקייה
catalog|Каталог CSV|CSV catalogue|קטלוג CSV
browse|Выбрать|Browse|בחירה
private|Оригиналы остаются на этом компьютере. Открытые книги и поисковые запросы не отправляются на сайт.|Originals stay on this PC. Opened books and searches are not sent to the website.|המקור נשאר במחשב. הספרים שפתחתם והחיפושים אינם נשלחים לאתר.
optional|Дополнительные возможности|Optional features|אפשרויות נוספות
lexical|Поиск по словам работает без моделей. Здесь используются только файлы, которые уже есть на ПК.|Word search works without models. Only files already on this computer are used.|חיפוש מילים זמין ללא מודל. התוכנה משתמשת רק בקבצים הנמצאים במחשב.
semantic|Поиск по смыслу · E5|Semantic search · E5|חיפוש לפי משמעות · E5
model|Папка модели E5|E5 model folder|תיקיית מודל E5
interpreter|Python для E5|Python for E5|Python עבור E5
device|Индексация|Index with|מפתוח באמצעות
runtime|Выбирайте только доверенный python.exe с torch, transformers и numpy. На CPU первая обработка может занять много времени.|Choose a trusted python.exe with torch, transformers and numpy. Initial indexing can be slow on CPU.|בחרו קובץ python.exe מהימן עם torch, transformers ו־numpy. מפתוח ראשוני במעבד עשוי להימשך זמן רב.
ocr|Распознавать сканы · OCR|Recognize scans · OCR|זיהוי טקסט בסריקות · OCR
models|Языковые файлы|Language folder|תיקיית שפות
workers|Потоки обработки|Workers|תהליכי עיבוד
ocrHelp|Для иврита выберите папку с heb_rivok.traineddata (Rivok Hebrew 2.2, int8). Эта модель читает также огласовки, английский и цифры. Другие языковые файлы рядом с ней не используются. Папка с heb.traineddata без Rivok включает Tesseract Fast.|Choose the folder containing heb_rivok.traineddata (Rivok Hebrew 2.2, int8). It also reads vowel points, English and digits. Other language files in that folder are ignored. A folder with heb.traineddata but no Rivok selects Tesseract Fast.|בחרו את התיקייה שמכילה את heb_rivok.traineddata מדגם Rivok Hebrew 2.2 בגרסת int8. המודל מזהה גם ניקוד, אנגלית וספרות. קובצי שפה נוספים בתיקייה לא ישמשו לזיהוי. תיקייה עם heb.traineddata בלי Rivok מפעילה את Tesseract Fast.
start|Запустить библиотеку|Start library|הפעלת הספרייה
exit|Выйти|Exit|יציאה
cloud|Книги в аккаунте LinguistPro|Books in your LinguistPro account|הספרים בחשבון LinguistPro
cloudHint|Тексты книг появятся в «Моей библиотеке» на телефоне и на любом компьютере. Видите их только вы. Файлы остаются здесь.|The texts will appear in “My library” on your phone and any computer. Only you see them. The files stay here.|הטקסטים יופיעו ב«הספרייה שלי» בטלפון ובכל מחשב. רק אתם רואים אותם. הקבצים נשארים כאן.
cloudSend|Отправить книги в аккаунт|Send books to the account|שליחת הספרים לחשבון
cloudStop|Остановить|Stop|עצירה
cloudWait|Нажмите «Подключить этот компьютер» в открывшемся окне браузера.|Press “Connect this computer” in the browser window that has opened.|לחצו «חיבור המחשב הזה» בחלון הדפדפן שנפתח.
cloudProgress|Отправлено книг|Books sent|ספרים שנשלחו
cloudLine|Продолжим, когда появится связь.|We will go on when the connection is back.|נמשיך כשהחיבור יחזור.
cloudDone|Готово. Новые книги будут отправляться сами.|Done. New books will be sent by themselves.|הסתיים. ספרים חדשים יישלחו מעצמם.
cloudSome|Не удалось отправить книг|Books that could not be sent|ספרים שלא נשלחו
cloudStopped|Остановлено. Отправленные книги уже в аккаунте.|Stopped. The books already sent are in the account.|נעצר. הספרים שנשלחו כבר בחשבון.
cloudDisconnected|Компьютер отключён от аккаунта. Нажмите кнопку, чтобы подключить снова.|This computer has been disconnected. Press the button to connect again.|המחשב נותק מהחשבון. לחצו על הכפתור כדי לחבר שוב.
cloudFull|Место для книг закончилось.|There is no more room for books.|נגמר המקום לספרים.
cloudConsent|Откройте «Мою библиотеку» на сайте и включите хранение текстов в аккаунте.|Open “My library” on the site and turn on keeping texts in the account.|פתחו את «הספרייה שלי» באתר והפעילו שמירת טקסטים בחשבון.
cloudExpired|Время подключения вышло. Нажмите кнопку ещё раз.|The time to connect has run out. Press the button again.|זמן החיבור תם. לחצו שוב.
cloudBusy|Эти книги уже отправляет другое окно.|Another window is already sending these books.|חלון אחר כבר שולח את הספרים.
cloudEmpty|Пока нет готовых книг.|No books are ready yet.|עדיין אין ספרים מוכנים.
cloudOffline|Сайт не отвечает. Попробуйте позже.|The site does not answer. Try again later.|האתר אינו עונה. נסו מאוחר יותר.
cloudFailed|Не получилось отправить. Попробуйте ещё раз.|Sending failed. Try again.|השליחה נכשלה. נסו שוב.
change|Другой каталог|Switch catalogue|החלפת קטלוג
setup|Как настроить|Setup guide|מדריך הגדרה
waiting|Подготовка…|Preparing…|בהכנה…
stopping|Закрываем подключение…|Closing connection…|החיבור נסגר…
choose|Выберите папку книг или существующий файл CSV.|Select a folder of books or an existing CSV file.|בחרו תיקיית ספרים או קובץ CSV קיים.
dependencies|Проверьте Python 3.11 или новее с PyMuPDF и Node.js 22 или новее. Ничего не установлено автоматически.|Check Python 3.11 or later with PyMuPDF and Node.js 22 or later. Nothing was installed automatically.|בדקו שנמצאים Python בגרסה 3.11 ומעלה עם PyMuPDF ו־Node.js בגרסה 22 ומעלה. לא הותקן דבר באופן אוטומטי.
badProfile|Не удалось прочитать профиль. Проверьте файл настроек или выберите источник вручную.|Cannot read the profile. Check the settings file or select the source manually.|לא ניתן לקרוא את הפרופיל. בדקו את קובץ ההגדרות או בחרו מקור ידנית.
badData|Папка индекса должна быть за пределами коллекции. Выберите более конкретную папку с книгами.|The index must be outside the collection. Choose a more specific folder of books.|האינדקס חייב להיות מחוץ לאוסף. בחרו תיקייה ממוקדת יותר.
badModel|Нужна папка модели E5 с шестью файлами и путь к python.exe для этой модели.|Select an E5 folder with all six files and the model’s python.exe.|בחרו תיקיית E5 עם ששת הקבצים ואת python.exe של המודל.
badOcr|Выберите папку, где лежит heb_rivok.traineddata или прежний файл heb.traineddata.|Choose the folder containing heb_rivok.traineddata or the older heb.traineddata file.|בחרו תיקייה שבה נמצא heb_rivok.traineddata או הקובץ הקודם heb.traineddata.
badRivok|Файл heb_rivok.traineddata отличается от Rivok 2.2 int8. Проверьте версию по ссылке в инструкции.|The file does not match Rivok 2.2 int8. Check the version linked in the setup guide.|הקובץ אינו תואם לגרסת Rivok 2.2 int8. בדקו את הגרסה בקישור שבמדריך.
busy|Подключение уже используется. Проверьте другое окно библиотеки и повторите попытку.|The connection is already in use. Check other library windows and try again.|החיבור כבר בשימוש. בדקו אם חלון אחר של הספרייה פתוח ונסו שוב.
failure|Не удалось выполнить действие. Проверьте доступ к папкам, свободное место и настройки.|Action failed. Check folder access, free space and settings.|הפעולה נכשלה. בדקו הרשאות גישה, שטח פנוי והגדרות.
pair|Подключение браузера|Browser access|חיבור הדפדפן
hint|Откройте «Мою библиотеку» в своём аккаунте, выберите «На этом ПК» и введите код только на сайте linguistpro.kolosei.com. Не передавайте код другим людям.|In your account open My library, choose This PC and enter this code only on linguistpro.kolosei.com. Keep it private.|בחשבון שלכם פתחו את הספרייה שלי, בחרו ״במחשב הזה״ והזינו את הקוד רק באתר linguistpro.kolosei.com. שמרו אותו בסוד.
code|Код действует ещё|Code valid for|זמן שנותר לקוד
expired|Нужен новый код|New code needed|נדרש קוד חדש
paired|Браузер на связи|Browser recently active|הדפדפן היה פעיל לאחרונה
trusted|Браузер сохранён|Browser trusted|הדפדפן מוכר
temporary|Временное подключение|Temporary connection|חיבור זמני
revoked|Браузер отключён|Browser disconnected|הדפדפן מנותק
activeHint|Браузер обращался к этой библиотеке за последнюю минуту. В том же профиле браузера и аккаунте повторный код не понадобится.|This browser accessed the library within the last minute. You can reconnect with the same browser profile and account without a new code.|הדפדפן ניגש לספרייה בדקה האחרונה. באותו פרופיל דפדפן ובאותו חשבון לא יידרש קוד חדש.
trustedHint|Сейчас нет активной связи. Откройте библиотеку в том же профиле браузера и аккаунте, чтобы продолжить без кода. Кнопка открывает браузер по умолчанию.|No recent activity. Open the library in the same browser profile and site account to reconnect without a code. The button opens your default browser.|אין פעילות אחרונה. פתחו את הספרייה באותו פרופיל דפדפן ובאותו חשבון כדי להתחבר ללא קוד. הכפתור פותח את דפדפן ברירת המחדל.
temporaryHint|Это временный доступ для прежней версии. Обновите страницу сайта и используйте новый код один раз, чтобы запомнить этот браузер.|This session is for an older client. Reload the site and use a new code once to remember the browser.|זהו חיבור זמני לגרסה קודמת. רעננו את האתר והשתמשו בקוד חדש פעם אחת כדי לזכור את הדפדפן.
revokedHint|Для подключения к той же учётной записи нажмите «Новый код». Книги и индекс сохранены.|To connect again with the same site account, choose New code. Your books and index are intact.|לחיבור מחדש באותו חשבון בחרו בקוד חדש. הספרים והאינדקס נשמרו.
renew|Новый код|New code|קוד חדש
revoke|Отозвать доступ|Revoke access|ביטול גישה
confirmRenew|Выпустить новый код? Текущий код и доступ во всех вкладках перестанут действовать. Подключить библиотеку снова можно будет только в том же аккаунте.|Issue a new code? This will invalidate the old code and disconnect all tabs. You can pair again only with the same account.|להפיק קוד חדש? הקוד הקודם והגישה מכל הלשוניות יבוטלו. ניתן יהיה להתחבר מחדש רק באותו חשבון.
confirmRevoke|Отозвать доступ браузера и закрыть все подключения к этой библиотеке? Привязка к аккаунту, индекс и файлы сохранятся.|Revoke browser access and disconnect all tabs from this library? The account binding, index and files will remain.|לבטל את גישת הדפדפן ולנתק את כל הלשוניות מהספרייה? השיוך לחשבון, האינדקס והקבצים יישמרו.
open|Открыть библиотеку|Open library|פתיחת הספרייה
processing|Идёт индексация|Indexing|מתבצע מפתוח
paused|На паузе|Paused|מושהה
idle|Индекс на компьютере|Index on this PC|אינדקס במחשב
error|Обработка прервана. Проверьте настройки.|Processing stopped. Check settings.|העיבוד נעצר. בדקו את ההגדרות.
pause|Пауза|Pause|השהיה
resume|Продолжить|Resume|המשך
scan|Обновить индекс|Update index|עדכון האינדקס
files|Файлы|Files|קבצים
pages|Страницы и абзацы|Pages and paragraphs|עמודים ופסקאות
documents|Документы|Documents|מסמכים
errors|Ошибки|Errors|שגיאות
duplicates|Дубликаты|Duplicates|כפילויות
recognized|Распознано|Recognized|זוהו
pending|Ожидают OCR|Awaiting OCR|ממתינים לזיהוי
review|Без надёжного текста, включая пустые|No reliable text, including blanks|ללא טקסט מהימן, כולל עמודים ריקים
processed|Проверено текущей моделью|Evaluated by current model|נבדקו במודל הנוכחי
retained|Сохранено из Tesseract Fast|Kept from Tesseract Fast|נשמרו מ־Tesseract Fast
embedded|Страниц E5|E5 pages|עמודים במודל E5
neuralPending|Ожидают E5|Awaiting E5|ממתינים למודל E5
words|Сейчас доступен поиск по словам. Модель E5 пока не используется.|Word search is available. E5 is not currently active.|חיפוש מילים זמין. מודל E5 אינו פעיל כרגע.
ready|Доступен поиск по смыслу. Поиск использует CPU.|Semantic search is available. Queries run on CPU.|חיפוש לפי משמעות זמין. השאילתות רצות במעבד.
keep|Оставить обработку книг в фоне после закрытия окна?\n\nДа — продолжить на ПК без подключения к сайту.\nНет — остановить обработку, сохранив индекс.\nОтмена — вернуться к библиотеке.|Keep processing books in the background?\n\nYes — continue locally without the website connection.\nNo — stop processing and keep the index.\nCancel — return to the library.|להמשיך לעבד ספרים ברקע אחרי סגירת החלון?\n\nכן — המשך עיבוד מקומי ללא חיבור לאתר.\nלא — עצירת העיבוד ושמירת האינדקס.\nביטול — חזרה לספרייה.
remoteHead|Удалённое чтение · экспериментальный режим|Remote reading · experimental|קריאה מרחוק · ניסיוני
remoteHint|Подтверждённые телефоны могут искать и читать тексты. Оригиналы страниц PDF и скачивание файлов разрешаются отдельно. Закрытие программы завершает сеансы; при блокировке Windows они по умолчанию отключаются.|Approved phones can search and read text. PDF page images and whole-file downloads require separate permission. Closing the app ends sessions; Windows lock disables them by default.|טלפונים מאושרים יכולים לחפש ולקרוא טקסט. תמונות עמודי PDF והורדת קבצים דורשות הרשאות נפרדות. סגירת התוכנה מסיימת מפגשים; נעילת Windows משביתה אותם כברירת מחדל.
remoteOn|Разрешить удалённый доступ|Enable remote access|הפעלת גישה מרחוק
remoteStopUnconfirmed|Локальный удалённый доступ выключен, но сервер ещё не подтвердил завершение сеансов. Не считайте удалённое отключение подтверждённым до восстановления связи.|Local remote access is off, but the server has not confirmed session termination. Do not treat remote disconnection as confirmed until connectivity is restored.|הגישה מרחוק כבויה במחשב, אך השרת טרם אישר את סיום המפגשים. אין לראות בניתוק המרוחק מאושר עד שחזור החיבור.
remoteControlUnconfirmed|Не удалось подтвердить команду на сервере. Проверьте состояние удалённого доступа и повторите команду при необходимости.|The server did not confirm the command. Check remote access status and retry if necessary.|השרת לא אישר את הפעולה. בדקו את מצב הגישה מרחוק ונסו שוב במידת הצורך.
remoteOff|Остановить удалённое чтение|Stop remote reading|הפסקת קריאה מרחוק
remoteFile|Разрешить скачивание оригиналов целиком|Allow downloading whole originals|אפשר הורדת מסמכי מקור מלאים
remoteFileConfirm|Разрешить одобренным телефонам скачивать выбранные полные документы до 64 МБ? Частные файлы передаются с ПК в зашифрованном виде. Сервер не сохраняет файлы.|Allow approved phones to download selected entire documents up to 64 MiB? Private files leave the PC encrypted; the relay does not retain files.|לאפשר לטלפונים שאושרו להוריד מסמכים נבחרים מלאים עד 64 MiB? הקבצים מועברים בהצפנה מהמחשב ואינם נשמרים בשרת.
remoteRender|Разрешить просмотр оригиналов страниц|Allow original page images|אפשר צפייה בתמונות עמודי מקור
remoteRenderConfirm|Разрешить одобренным телефонам получать зашифрованные изображения отдельных PDF-страниц? Скачивание целых файлов разрешается отдельно.|Allow approved phones to receive encrypted images of individual PDF pages? Whole-file downloads require separate permission.|לאפשר לטלפונים שאושרו לקבל תמונות מוצפנות של עמודי PDF בודדים? הורדת קבצים מלאים דורשת הרשאה נפרדת.
remoteRemember|Запомнить подтверждённые телефоны на этом ПК|Remember approved phones on this PC|שמירת טלפונים מאושרים במחשב הזה
remoteLocked|Разрешить чтение при заблокированном экране (только подтверждённые телефоны)|Allow reading while screen is locked (approved phones only)|אפשרו קריאה במסך נעול (רק טלפונים מאושרים)
remoteForget|Отозвать все телефоны и забыть привязку|Revoke all phones and forget enrollment|ביטול כל הטלפונים ומחיקת החיבור
remoteForgetConfirm|Отозвать все сохранённые разрешения? Для следующего подключения потребуется заново подтвердить ПК и телефон.|Revoke all remembered grants? The PC and phone will need to be approved again.|לבטל את כל ההרשאות השמורות? יהיה צורך לאשר שוב את המחשב והטלפון.
remoteForgetFailed|Не удалось надёжно удалить сохранённую привязку. Не включайте удалённое чтение; повторите удаление.|Could not reliably erase remembered enrollment. Leave remote reading off and retry forgetting.|לא ניתן למחוק את החיבור השמור בבטחה. השאירו קריאה מרחוק כבויה ונסו למחוק שוב.
remoteVaultFailed|Сохранённую привязку не удалось открыть или записать. Забудьте привязку и подключите заново, либо выберите временное чтение.|Could not open or save remembered enrollment. Forget and re-enroll, or choose temporary reading.|לא ניתן לפתוח או לשמור את החיבור השמור. מחקו וחברו מחדש או בחרו קריאה זמנית.
remoteLockedConfirm|При блокировке экрана уже подтверждённые телефоны смогут читать текст, пока приложение работает. Новые телефоны и регистрация запрещены. Разрешить?|Approved phones may read while Windows is locked and the app remains running. New phones and enrollment are not allowed. Confirm?|טלפונים שכבר אושרו יוכלו לקרוא כאשר Windows נעול והתוכנה פועלת. אין חיבור טלפונים חדשים או הרשמה. לאשר?
remoteIntro|Шаг 1. Выберите папку с книгами или каталог и нажмите «Запустить библиотеку». Затем подключите браузер на ПК. Удалённый доступ включается отдельно после этого.|Step 1. Select your books folder or catalogue and start the library. Then connect the PC browser. Remote access is enabled separately afterward.|שלב 1. בחרו תיקיית ספרים או קטלוג והפעילו את הספרייה. לאחר מכן חברו את דפדפן המחשב. גישה מרחוק מופעלת בנפרד.
remoteLocalStep|Шаг 2. Откройте библиотеку на этом ПК, войдите в свой аккаунт и подключите браузер по локальному коду. Код регистрации удалённого ПК будет другим.|Step 2. Open the library on this PC, sign into your account and pair this browser using the local code. The remote PC enrollment code is different.|שלב 2. פתחו את הספרייה במחשב זה, היכנסו לחשבונכם וחברו את הדפדפן באמצעות הקוד המקומי. קוד רישום המחשב מרחוק שונה.
remote_state_expired|Время регистрации ПК истекло. Получите новые данные подключения и повторите шаг 3. Библиотека и локальный браузер не отключаются.|PC enrollment expired. Get new enrollment data and repeat step 3. The library and local browser stay connected.|זמן רישום המחשב פג. קבלו נתוני חיבור חדשים וחזרו על שלב 3. הספרייה והדפדפן המקומי נשארים מחוברים.
remoteRestart|Получить новые данные регистрации|Get new enrollment data|קבלת נתוני רישום חדשים
remoteWaitBrowser|Сначала выполните шаг 2: подключите браузер на этом ПК, откройте библиотеку в своём аккаунте и разблокируйте Windows.|Complete step 2 first: pair this PC browser, open the library in your account, and unlock Windows.|השלימו תחילה את שלב 2: חברו את דפדפן המחשב, פתחו את הספרייה בחשבונכם ושחררו את נעילת Windows.
remoteClaimTime|Осталось на регистрацию ПК|PC enrollment time remaining|זמן שנותר לרישום המחשב
remoteClaimCopyHint|Данные готовы. Скопируйте их кнопкой ниже и вставьте только на linguistpro.kolosei.com. Не передавайте их другим людям.|Enrollment data ready. Copy it below and paste only at linguistpro.kolosei.com. Do not share it with others.|נתוני הרישום מוכנים. העתיקו אותם למטה והדביקו רק באתר linguistpro.kolosei.com. אל תשתפו אותם עם אחרים.
remoteClaimApproving|Подтверждаем регистрацию ПК…|Approving PC enrollment…|מאשרים את רישום המחשב…
remoteClaimPendingHint|Запрос от сайта получен. Подтвердите регистрацию ПК до окончания времени.|Request received from the website. Approve PC enrollment before time runs out.|הבקשה התקבלה מהאתר. אשרו את רישום המחשב לפני תום הזמן.
remotePhoneStep|На телефоне откройте «Мою библиотеку» под тем же аккаунтом и выберите удалённый ПК. Запрос телефона появится здесь; сравните одинаковый 16-значный код на двух экранах и подтвердите оба устройства. Регистрация ПК сама по себе не разрешает доступ телефону.|On your phone, open My library in the same account and choose the remote PC. The phone request appears here; compare the same 16-character code on both screens and approve both devices. PC enrollment alone does not grant phone access.|בטלפון פתחו את הספרייה שלי באותו חשבון ובחרו מחשב מרוחק. בקשת הטלפון תופיע כאן; השוו את קוד 16 התווים בשני המסכים ואשרו את שני המכשירים. רישום המחשב לבדו אינו נותן גישה לטלפון.
remote_state_off|Удалённый доступ выключен|Remote access off|גישה מרחוק כבויה
remote_state_restoring|Восстанавливаем сохранённую привязку без нового кода…|Restoring saved enrollment without a new code…|משחזרים חיבור שמור ללא קוד חדש…
remoteRestoreFailed|Не удалось восстановить сохранённую привязку. Удалённый доступ выключен. Локальная библиотека и данные не удалены.|Could not restore saved enrollment. Remote access is off. Local library and data were not removed.|לא ניתן לשחזר את החיבור השמור. הגישה מרחוק כבויה. הספרייה המקומית והנתונים לא נמחקו.
remoteRestored|ПК подключён. Сохранённые телефоны уже подтверждены; новый код не нужен.|PC connected. Saved phones are already approved; no new code is needed.|המחשב מחובר. הטלפונים השמורים כבר מאושרים; אין צורך בקוד חדש.
remoteExistingPhoneHint|На ранее подтверждённом телефоне откройте библиотеку под тем же аккаунтом. Повторно регистрировать ПК и телефон не нужно. Для новых телефонов остановите удалённый доступ и включите его после подключения локального браузера.|Open the library on the previously approved phone using the same account. No new PC or phone enrollment is needed. To add new phones, stop remote access and enable it after connecting the local browser.|פתחו את הספרייה בטלפון שכבר אושר באותו חשבון. אין צורך ברישום חדש של המחשב או הטלפון. לחיבור טלפונים חדשים הפסיקו גישה מרחוק והפעילו אותה לאחר חיבור הדפדפן המקומי.
remoteRestoreReady|Сохранённую привязку можно восстановить без открытия браузера на ПК. Для этого оставьте «Запомнить подтверждённые телефоны» и включите удалённый доступ.|Saved enrollment can be restored without opening the PC browser. Keep Remember approved phones selected and enable remote access.|ניתן לשחזר חיבור שמור ללא פתיחת דפדפן במחשב. השאירו את שמירת הטלפונים המאושרים מסומנת והפעילו גישה מרחוק.
remote_state_starting|Подготавливаем временную привязку…|Preparing temporary enrollment…|מכינים חיבור זמני…
remote_state_claim|Шаг 3. Регистрация ПК: скопируйте данные и вставьте их в разделе удалённого доступа на сайте. Затем подтвердите запрос здесь.|Step 3. Register this PC: copy the enrollment data and paste it in the remote-access section of the site. Then approve the request here.|שלב 3. רישום המחשב: העתיקו את נתוני החיבור והדביקו אותם באזור הגישה מרחוק באתר. לאחר מכן אשרו את הבקשה כאן.
remote_state_ready|ПК зарегистрирован. Шаг 4: подключите телефон отдельно.|PC enrolled. Step 4: pair the phone separately.|המחשב רשום. שלב 4: חברו את הטלפון בנפרד.
remote_state_offline|Связь потеряна. Сеансы закрыты, ожидаем сеть.|Connection lost. Sessions closed; waiting for network.|החיבור נותק. המפגשים נסגרו; ממתינים לרשת.
remoteConfirm|Включить временный удалённый доступ? Сайт получит только зашифрованные данные для подтверждённого телефона. После перезапуска доступ выключен до вашего явного включения. Сохранение привязки является отдельной опцией.|Enable remote access? The site will carry only encrypted data for an approved phone. After restart access remains off until explicitly enabled. Remembering enrollment is optional.|להפעיל גישה מרחוק? האתר יעביר רק מידע מוצפן לטלפון מאושר. לאחר הפעלה מחדש הגישה כבויה עד להפעלה מפורשת. ניתן לבחור לשמור את החיבור.
remoteUnavailable|Сначала подключите браузер в этом профиле, откройте библиотеку в своём аккаунте и разблокируйте Windows. Если сервер недоступен, повторите позже.|First connect this browser profile, open your library in your account and unlock Windows. If the server is unavailable, retry later.|ראשית חברו את פרופיל הדפדפן, פתחו את הספרייה בחשבונכם ושחררו את נעילת Windows. אם השרת לא זמין נסו מאוחר יותר.
remoteCopy|Скопировать данные регистрации ПК|Copy PC enrollment data|העתקת נתוני רישום המחשב
remoteClaim|Подтвердить запрос регистрации ПК|Approve PC enrollment request|אישור בקשת רישום המחשב
remoteClaimConfirm|Вы только что отправили запрос регистрации ПК из своего аккаунта LinguistPro? Подтвердите только собственный запрос.|Did you just request PC enrollment from your LinguistPro account? Approve only your own request.|האם שלחתם כעת בקשת רישום מחשב מחשבונכם ב־LinguistPro? אשרו רק בקשה שלכם.
remotePair|Подтвердить телефон|Approve phone|אישור טלפון
remoteReject|Отклонить телефон|Reject phone|דחיית טלפון
remoteCode|Введите 16 символов кода, который сейчас показан на телефоне. Сравните оба кода; не подтверждайте различающиеся.|Enter the 16-character code shown on the phone now. Compare both screens; do not approve different codes.|הזינו את קוד 16 התווים המוצג בטלפון. השוו את שני המסכים ואל תאשרו קודים שונים.
remoteBadCode|Код не совпадает или запрос устарел. Не подтверждайте.|Code mismatch or expired request. Do not approve.|הקוד אינו תואם או שהבקשה פגה. אין לאשר.
remoteRevoke|Отозвать выбранный телефон|Revoke selected phone|ביטול הטלפון הנבחר
remoteRevokeConfirm|Отключить этот телефон и завершить его сеансы чтения?|Disconnect this phone and end its reading sessions?|לנתק את הטלפון ולסיים את מפגשי הקריאה שלו?
remotePhones|Подтверждённые телефоны (ID)|Approved phones (ID)|טלפונים מאושרים (מזהה)
remotePairs|Ожидающие подтверждения телефоны (ID и код)|Phones awaiting approval (ID and code)|טלפונים הממתינים לאישור (מזהה וקוד)
switch|Отключить сайт и остановить обработку этого каталога? Индекс сохранится.|Disconnect the site and stop processing this catalogue? The index will be kept.|לנתק את האתר ולעצור את עיבוד הקטלוג? האינדקס יישמר.""".splitlines()
TEXT = {parts[0]: dict(zip(LANG, parts[1:], strict=True)) for parts in (s.replace(r'\n', '\n').split('|') for s in LABELS)}


class SetupError(Exception):
    """Display only localized categories, never a raw path, token or traceback."""


def base_folder():
    local = os.environ.get('LOCALAPPDATA')
    if not local:
        raise SetupError('badProfile')
    return Path(local).resolve() / 'LinguistPro' / 'Knowledge'


def manifest_id(kind, path):
    value = kind + ':' + os.path.normcase(str(path.resolve()))
    return hashlib.sha256(value.encode('utf-8')).hexdigest()[:24]


def load_profile(path):
    """Read the supplied profile, never modify it. No code or token in this format."""
    if path.stat().st_size > 65536:
        raise SetupError('badProfile')
    raw = json.loads(path.read_text(encoding='utf-8-sig'))
    if not isinstance(raw, dict):
        raise SetupError('badProfile')
    result = {}
    for key in FIELDS:
        value = raw.get(key)
        if not value:
            continue
        if not isinstance(value, str) or not Path(value).is_absolute():
            raise SetupError('badProfile')
        result[key] = value
    result['device'] = 'cuda' if raw.get('device') == 'cuda' else 'cpu'
    workers = raw.get('workers')
    result['workers'] = workers if type(workers) is int and workers in range(1, 5) else 2
    result['lang'] = raw.get('lang') if raw.get('lang') in LANG else ''
    return result


def checked(values, base, initial):
    """Prepare paths without creating any file. A different source gets a fresh index."""
    kind = 'root' if values.get('root') else 'catalog'
    source = Path(values.get(kind) or '')
    if not source.is_absolute():
        raise SetupError('choose')
    source = source.resolve()
    if kind == 'root':
        if not source.is_dir():
            raise SetupError('choose')
        root = source
    else:
        if source.suffix.lower() != '.csv' or not source.is_file():
            raise SetupError('choose')
        root = source.parent
    data = base / manifest_id(kind, source)
    if initial.get('data') and initial.get(kind) and source == Path(initial[kind]).resolve():
        data = Path(initial['data'])
    data = data.resolve()
    if (data.is_relative_to(root) or base.resolve().is_relative_to(root) or root.is_relative_to(data)
            or (kind == 'root' and root == Path(root.anchor))):
        raise SetupError('badData')
    catalog = data / 'folder.csv' if kind == 'root' else source
    model = interpreter = models = None
    if values.get('semantic'):
        model, interpreter = Path(values['model']), Path(values['interpreter'])
        files = ('config.json', 'model.safetensors', 'tokenizer.json', 'tokenizer_config.json',
                 'special_tokens_map.json', 'sentencepiece.bpe.model')
        if (not model.is_absolute() or not all((model / f).is_file() for f in files)
                or not interpreter.is_absolute() or not interpreter.is_file()
                or interpreter.name.lower() != 'python.exe'):
            raise SetupError('badModel')
    if values.get('ocr'):
        models = Path(values['models'])
        if not models.is_absolute():
            raise SetupError('badOcr')
        rivok = models / RIVOK_FILE
        if rivok.is_file():
            # Match the worker's single permitted Rivok snapshot. Never silently
            # switch to another installed model after a failed integrity check.
            try:
                with rivok.open('rb') as stream:
                    if hashlib.file_digest(stream, 'sha256').hexdigest() != RIVOK_SHA256:
                        raise SetupError('badRivok')
            except OSError as exc:
                raise SetupError('badRivok') from exc
        elif not (models / 'heb.traineddata').is_file():
            raise SetupError('badOcr')
    return argparse.Namespace(data=data, root=source if kind == 'root' else None, catalog=catalog,
                              model=model, interpreter=interpreter, models=models,
                              device=values['device'], workers=int(values['workers']))


def preferences(settings, lang):
    return {**{k: str(getattr(settings, k)) if getattr(settings, k) else None for k in FIELDS},
            'device': settings.device, 'workers': settings.workers, 'lang': lang}

def status_lines(status, semantic, ocr, t):
    def count(key):
        value = status.get(key)
        return f'{value:,}'.replace(',', ' ') if isinstance(value, int) else '—'
    def group(items):
        return '   ·   '.join(t(label) + ' ' + count(key) for label, key in items)

    result = [
        t('files') + '  ' + count('done') + ' / ' + count('total') + '   ·   '
        + group([('documents', 'documents'), ('pages', 'pages')]),
        group([('errors', 'errors'), ('duplicates', 'duplicates')])
    ]
    if ocr or status.get('ocrPages'):
        model = status.get('ocrModel')
        if model:
            result.append('OCR · ' + model)
        result.append(group([('recognized', 'ocrPages'), ('processed', 'ocrProcessed')]))
        result.append(group([('pending', 'ocrPending'), ('review', 'ocrReview')]))
        if status.get('ocrRivokPages') or status.get('ocrFastPages'):
            fast = t('retained') if model and 'Rivok' in model else 'Tesseract Fast'
            result.append('Rivok Hebrew 2.2 ' + count('ocrRivokPages') + '   ·   '
                          + fast + ' ' + count('ocrFastPages'))
    if semantic:
        result.append(group([('embedded', 'embedded'), ('neuralPending', 'neuralPending')]))
        result.append(t('ready') if status.get('model') and status.get('embedded') else t('words'))
    return '\n'.join(result)


def code_status(access):
    # A single short read under the same lock as the HTTP authorization check.
    with access.lock:
        now = access.clock()
        if access.code and now < access.expires and access.attempts < 7:
            left = int(access.expires - now)
            return access.code, 'code', f'{left // 60:02d}:{left % 60:02d}'
        live = [seen for expiry, seen in access.sessions.values() if expiry > now]
        if access.public_key:
            return '', 'paired' if live and now - max(live) < 60 else 'trusted', ''
        if live:
            return '', 'temporary', ''
        return '', 'expired' if access.code else 'revoked', ''


class Running:
    """Own only the interactive bridge. Detached index jobs can outlive this window."""
    def __init__(self, config, jobs, library, server):
        self.config = config
        self.jobs = jobs
        self.library = library
        self.server = server
        from remote_worker import RemoteWorker
        self.remote = RemoteWorker(library)

    def close(self, keep):
        self.remote.disable()
        self.remote.join(3)
        try:
            if not keep:
                self.jobs.stop()
        finally:
            try:
                self.server.shutdown()
            finally:
                self.server.server_close()


def launch(config, base, lang, resume_existing=False):
    import importlib.util
    if sys.version_info < (3, 11) or not shutil.which('node') or importlib.util.find_spec('fitz') is None:
        raise SetupError('dependencies')
    from jobs import Jobs
    from bridge import Bridge, Library
    from catalog_db import atom

    try:
        node = subprocess.run(['node', '--version'], check=True, capture_output=True, text=True,
                              timeout=6, creationflags=getattr(subprocess, 'CREATE_NO_WINDOW', 0))
        if int(node.stdout.strip().lstrip('v').split('.')[0]) < 22:
            raise SetupError('dependencies')
    except (OSError, subprocess.SubprocessError, ValueError) as exc:
        raise SetupError('dependencies') from exc

    if resume_existing and (not config.data.is_dir() or not all((config.data/name).is_file() for name in ('index.sqlite','paired-account.json','remote-trust.dpapi')) or (config.data/'remote-trust.revoked').exists()):
        raise SetupError('remoteRestoreFailed')

    # Reserve the loopback port before starting any jobs. A second launcher
    # must never stop, replace or duplicate another window's tasks.
    try:
        server = Bridge(None)
    except OSError as exc:
        raise SetupError('busy') from exc
    try:
        if not resume_existing:
            base.mkdir(parents=True, exist_ok=True)
            # Fresh explicit start persists settings; upgrade restoration must
            # not rewrite preferences or restart/duplicate indexing jobs.
            atom(base / 'last-choice.json', preferences(config, lang))
        jobs = Jobs(config)
        if not resume_existing:jobs.start()
        # Keep search on the CPU even if background indexing uses a dedicated GPU.
        server.library = Library(config.data, config.catalog, config.model, config.interpreter, device='cpu',
                                 ensure_jobs=jobs, source_root=config.root)
        threading.Thread(target=server.serve_forever, daemon=True).start()
    except Exception:
        server.server_close()
        raise
    running=Running(config,jobs,server.library,server)
    if resume_existing:
        try:running.remote.resume_existing()
        except (ValueError,OSError):running.remote.last_error='restore'
    return running


# Native widgets are imported only on interactive launch. Tests do not open a GUI.
class Window:
    def __init__(self, root, base, initial, warning='', resume_existing=False):
        import tkinter as tk
        from tkinter import ttk, filedialog, messagebox
        self.tk, self.ttk = tk, ttk
        self.dialog, self.questions = filedialog, messagebox
        self.root, self.base, self.initial = root, base, initial
        self.active = None
        self.terminated = False
        self.waiting = False
        self.frozen = []
        self.queue = Queue()
        self.snapshots = Queue()
        self.pending_status = None
        self.warning = warning
        self.status = {}
        self.counter = 0
        self.cloud, self.cloud_due = None, True
        self.remote_clipboard = None
        self.resume_on_start=bool(resume_existing)
        try:
            lang = locale.getlocale()[0] or ''
        except ValueError:
            lang = ''
        self.lang = tk.StringVar(value=initial.get('lang') or ('he' if lang.lower().startswith(('he', 'iw')) else
                                                              'ru' if lang.lower().startswith('ru') else 'en'))
        self.kind = tk.StringVar(value='root' if initial.get('root') or not initial.get('catalog') else 'catalog')
        self.fields = {k: tk.StringVar(value=initial.get(k, '')) for k in FIELDS}
        if initial.get('root'):
            self.fields['catalog'].set('')
        self.options = {
            'semantic': tk.BooleanVar(value=bool(initial.get('model'))),
            'ocr': tk.BooleanVar(value=bool(initial.get('models'))),
            'device': tk.StringVar(value=initial.get('device', 'cpu')),
            'workers': tk.StringVar(value=str(initial.get('workers', 2)))
        }
        self.primary = '#10665c'
        self.ink = '#173533'
        self.muted = '#526766'
        self.bg = '#f5f7f3'
        root.title('LinguistPro · Knowledge Library')
        root.geometry(f'{min(850, root.winfo_screenwidth()-32)}x{min(780, root.winfo_screenheight()-95)}')
        root.minsize(510, 400)
        root.configure(background=self.bg)
        root.protocol('WM_DELETE_WINDOW', self.close)
        style = ttk.Style(root)
        if 'clam' in style.theme_names():
            style.theme_use('clam')
        style.configure('.', font=('Segoe UI', 11), foreground=self.ink, background='white')
        style.configure('TButton', background='#eaf2ec', foreground=self.primary, borderwidth=0, padding=(14, 8))
        style.map('TButton', background=[('active', '#d8e9e0')])
        style.configure('Accent.TButton', font=('Segoe UI', 11, 'bold'), background=self.primary, foreground='white')
        style.map('Accent.TButton', background=[('active', '#084b45')])
        style.configure('TEntry', padding=6, fieldbackground='#fafcfb')
        style.configure('TCombobox', padding=6)
        style.configure('TProgressbar', background=self.primary, troughcolor='#d7e3d9')
        self.top = tk.Frame(root, bg=self.bg, padx=22, pady=12)
        self.top.pack(fill='x')
        self.footer = tk.Frame(root, bg='white', padx=22, pady=12)
        self.footer.pack(fill='x', side='bottom')
        self.canvas = tk.Canvas(root, bg=self.bg, highlightthickness=0)
        scroll = ttk.Scrollbar(root, orient='vertical', command=self.canvas.yview)
        self.canvas.configure(yscrollcommand=scroll.set)
        scroll.pack(side='right', fill='y')
        self.canvas.pack(fill='both', expand=True)
        self.body = tk.Frame(self.canvas, bg=self.bg, padx=18)
        inner = self.canvas.create_window(0, 0, window=self.body, anchor='nw')
        self.canvas.bind('<Configure>', lambda e: self.canvas.itemconfigure(inner, width=e.width))
        self.body.bind('<Configure>', lambda _: self.canvas.configure(scrollregion=self.canvas.bbox('all')))
        root.bind_all('<MouseWheel>', self.scroll)
        root.bind_all('<FocusIn>', self.ensure_visible)
        self.render()
        root.after(150, self.poll)

    def t(self, name):
        return TEXT[name][self.lang.get()]

    def scroll(self, event):
        if self.body.winfo_height() > self.canvas.winfo_height() and event.delta:
            self.canvas.yview_scroll(-1 if event.delta > 0 else 1, 'units')

    def ensure_visible(self, event):
        if not str(event.widget).startswith(str(self.body) + '.'):
            return
        height = self.body.winfo_height()
        if height <= self.canvas.winfo_height():
            return
        y = event.widget.winfo_rooty() - self.body.winfo_rooty()
        if y < self.canvas.canvasy(0) or y + event.widget.winfo_height() > self.canvas.canvasy(self.canvas.winfo_height()):
            self.canvas.yview_moveto(max(0, y - 24) / height)

    def label(self, parent, text='', style='body', **kwargs):
        size = {'title': 17, 'head': 14, 'code': 22, 'small': 10}.get(style, 11)
        font = ('Consolas' if style == 'code' else 'Segoe UI', size, 'bold' if style in ('head', 'title', 'code') else 'normal')
        color = self.primary if style == 'code' else self.muted if style == 'small' else self.ink
        label = self.tk.Label(parent, text=text, font=font, fg=color, bg=parent.cget('bg'),
                              anchor=self.anchor, justify=self.side, **kwargs)
        return label

    def line(self, parent, text, style='body'):
        label = self.label(parent, text, style)
        label.pack(fill='x', pady=4)
        label.bind('<Configure>', lambda event: label.configure(wraplength=max(100, event.width-8)))
        return label

    def row(self, parent):
        row = self.tk.Frame(parent, bg=parent.cget('bg'))
        row.pack(fill='x', pady=5)
        return row

    def card(self):
        box = self.tk.Frame(self.body, bg='white', padx=18, pady=12,
                            highlightbackground='#d7dfdb', highlightthickness=1)
        box.pack(fill='x', pady=(0, 12))
        return box

    def button(self, parent, key, fn, primary=False, opposite=False):
        widget = self.ttk.Button(parent, text=self.t(key), command=fn,
                                 style='Accent.TButton' if primary else 'TButton')
        widget.pack(side=self.opposite if opposite else self.side, padx=4, pady=2)
        return widget

    def choose(self, key):
        if key in ('catalog', 'interpreter'):
            ext = '*.csv' if key == 'catalog' else 'python.exe'
            path = self.dialog.askopenfilename(parent=self.root, filetypes=[(self.t(key), ext)])
        else:
            path = self.dialog.askdirectory(parent=self.root, mustexist=True)
        if path:
            self.fields[key].set(path)

    def path_row(self, parent, key):
        row = self.row(parent)
        if key not in ('root', 'catalog'):
            self.label(row, self.t(key), width=16).pack(side=self.side)
        self.button(row, 'browse', lambda: self.choose(key), opposite=True)
        entry = self.ttk.Entry(row, textvariable=self.fields[key], width=12)
        entry.pack(fill='x', expand=True, side=self.side)
        entry.xview_moveto(1)

    def refresh(self):
        if not self.waiting:
            self.render()

    def options_view(self):
        c = self.card()
        self.line(c, self.t('source'), 'head')
        source = self.row(c)
        for k, name in [('root', 'folder'), ('catalog', 'catalog')]:
            self.ttk.Radiobutton(source, text=self.t(name), variable=self.kind, value=k,
                                 command=self.refresh).pack(side=self.side, padx=(0, 14))
        self.path_row(c, self.kind.get())
        self.line(c, self.t('private'), 'small')
        self.line(c, self.t('remoteIntro'), 'small')

        c = self.card()
        self.line(c, self.t('optional'), 'head')
        self.line(c, self.t('lexical'), 'small')
        self.ttk.Checkbutton(c, text=self.t('semantic'), variable=self.options['semantic'],
                             command=self.refresh).pack(anchor=self.anchor, pady=6)
        if self.options['semantic'].get():
            self.path_row(c, 'model')
            self.path_row(c, 'interpreter')
            row = self.row(c)
            self.label(row, self.t('device'), width=16).pack(side=self.side)
            for value in ('cpu', 'cuda'):
                self.ttk.Radiobutton(row, text=value.upper(), variable=self.options['device'],
                                     value=value).pack(side=self.side, padx=6)
            self.line(c, self.t('runtime'), 'small')
        self.ttk.Separator(c).pack(fill='x', pady=6)
        self.ttk.Checkbutton(c, text=self.t('ocr'), variable=self.options['ocr'],
                             command=self.refresh).pack(anchor=self.anchor, pady=6)
        if self.options['ocr'].get():
            self.path_row(c, 'models')
            row = self.row(c)
            self.label(row, self.t('workers'), width=16).pack(side=self.side)
            self.ttk.Combobox(row, values=('1', '2', '3', '4'), textvariable=self.options['workers'],
                              state='readonly', width=5).pack(side=self.side)
            self.line(c, self.t('ocrHelp'), 'small')
        self.button(self.footer, 'start', self.start, True)
        self.button(self.row(c), 'setup', lambda: webbrowser.open_new_tab(SITE.replace('-classic.html', '-setup.html')))

    def running_view(self):
        c = self.card()
        self.line(c, self.t('pair'), 'head')
        self.line(c, self.t('remoteLocalStep'), 'small')
        self.connection_hint = self.line(c, self.t('hint'))
        self.code = self.line(c, '', 'code')
        self.expiry = self.line(c, '', 'small')
        row = self.row(c)
        self.button(row, 'open', self.open_library, True)
        controls = self.row(c)
        self.button(controls, 'renew', self.renew)
        self.revoke_button = self.button(controls, 'revoke', self.revoke)
        self.cloud_view()
        self.remote_view()
        c = self.card()
        self.phase = self.line(c, '', 'head')
        self.bar = self.ttk.Progressbar(c, maximum=1, mode='determinate')
        self.bar.pack(fill='x', pady=10)
        self.summary = self.line(c, '')
        row = self.row(c)
        self.pause = self.button(row, 'pause', self.toggle)
        self.scan = self.button(row, 'scan', lambda: self.control('scan'))
        self.button(self.footer, 'change', self.change)
        self.display()

    # «Книги в аккаунте»: one press; afterwards new books go by themselves each time the library is open.
    def cloud_view(self):
        c = self.card()
        self.line(c, self.t('cloud'), 'head')
        self.line(c, self.t('cloudHint'), 'small')
        self.cloud_text = self.line(c, '')
        self.cloud_button = self.button(self.row(c), 'cloudSend', self.cloud_press, True)
        self.cloud_display()

    def cloud_display(self):
        job = self.cloud
        text = ''
        if job:
            state = job['state']
            if job['result']:
                text = self.t('cloudDone') + ('\n%s: %d' % (self.t('cloudSome'), job['result'].failed) if job['result'].failed else '')
            elif job['error']:
                text = self.t(job['error'])
            elif state.get('waiting'):
                text = self.t('cloudLine')
            elif state:
                text = '%s: %d / %d' % (self.t('cloudProgress'), state['done'], state['total'])
            else:
                text = self.t('cloudWait' if job['connecting'] else 'waiting')
        self.cloud_text.configure(text=text)
        self.cloud_button.configure(text=self.t('cloudStop' if job and job['running'] else 'cloudSend'))

    def cloud_press(self):
        if self.cloud and self.cloud['running']:
            self.cloud['stop'].set()
        else:
            self.cloud_start()

    def cloud_start(self):
        import cloud_upload
        folder = self.active.config.data
        self.cloud_due = False
        job = self.cloud = {'running': True, 'stop': threading.Event(), 'state': {}, 'error': '', 'result': None, 'connecting': False}

        def work():
            try:
                key = cloud_upload.saved_key(folder)
                if not key:
                    job['connecting'] = True
                    key = cloud_upload.connect_account(cloud_upload.SITE, folder, stop=job['stop'])
                    job['connecting'] = False
                job['result'] = cloud_upload.upload(folder, cloud_upload.SITE, key, lambda state: job.update(state=state), job['stop'])
            except cloud_upload.CloudError as e:
                job['error'] = str(e).split(':')[0]
            except Exception:
                job['error'] = 'cloudFailed'
            finally:
                job['running'] = False

        threading.Thread(target=work, daemon=True).start()
        self.cloud_display()

    def cloud_poll(self):
        # Without a key nothing is ever sent before the person presses the button.
        busy = self.status.get('filesBusy')
        if busy:
            self.cloud_due = True
        elif busy is False and self.cloud_due and not (self.cloud and self.cloud['running']) and (Path(self.active.config.data) / 'cloud-key.bin').is_file():
            self.cloud_start()
        self.cloud_display()

    def remote_view(self):
        c=self.card()
        self.line(c,self.t('remoteHead'),'head')
        self.line(c,self.t('remoteHint'),'small')
        self.remote_remember_value=self.tk.BooleanVar(value=self.active.remote.has_remembered_grant())
        self.remote_locked_value=self.tk.BooleanVar(value=self.active.remote.remembered_locked_allowed())
        self.remote_render_value=self.tk.BooleanVar(value=self.active.remote.remembered_render_allowed())
        self.remote_file_value=self.tk.BooleanVar(value=self.active.remote.remembered_file_allowed())
        self.remote_remember=self.ttk.Checkbutton(c,text=self.t('remoteRemember'),variable=self.remote_remember_value,command=self.remote_refresh)
        self.remote_remember.pack(anchor=self.anchor,pady=2)
        self.remote_locked=self.ttk.Checkbutton(c,text=self.t('remoteLocked'),variable=self.remote_locked_value)
        self.remote_locked.pack(anchor=self.anchor,pady=2)
        self.remote_render=self.ttk.Checkbutton(c,text=self.t('remoteRender'),variable=self.remote_render_value,command=self.remote_render_toggle)
        self.remote_render.pack(anchor=self.anchor,pady=2)
        self.remote_file=self.ttk.Checkbutton(c,text=self.t('remoteFile'),variable=self.remote_file_value,command=self.remote_file_toggle)
        self.remote_file.pack(anchor=self.anchor,pady=2)
        self.remote_status=self.line(c,'','body')
        row=self.row(c)
        self.remote_on=self.button(row,'remoteOn',self.remote_enable)
        self.remote_off=self.button(row,'remoteOff',self.remote_disable)
        self.remote_forget_button=self.button(self.row(c),'remoteForget',self.remote_forget)
        self.remote_info=self.line(c,'','small')
        self.remote_countdown=self.line(c,'','small')
        row=self.row(c)
        self.remote_copy=self.button(row,'remoteCopy',self.remote_copy_data)
        self.remote_claim=self.button(row,'remoteClaim',self.remote_approve_claim)
        self.remote_phone_hint=self.line(c,'','small')
        self.line(c,self.t('remotePairs'),'small')
        self.remote_pair_ids=self.ttk.Combobox(c,state='readonly',values=[])
        self.remote_pair_ids.pack(fill='x',pady=3)
        self.remote_pair_codes=self.line(c,'','small')
        row=self.row(c)
        self.remote_pair=self.button(row,'remotePair',self.remote_approve_pair)
        self.remote_reject=self.button(row,'remoteReject',self.remote_reject_pair)
        self.line(c,self.t('remotePhones'),'small')
        self.remote_phone_ids=self.ttk.Combobox(c,state='readonly',values=[])
        self.remote_phone_ids.pack(fill='x',pady=3)
        self.remote_revoke=self.button(self.row(c),'remoteRevoke',self.remote_revoke_phone)

    def remote_refresh(self):
        if not self.active:return
        data=self.active.remote.snapshot();state=data['state']
        running=state not in ('off','expired')
        can_resume=bool(data.get('canResume',False))
        ready=bool(data.get('canEnable',False) or (can_resume and self.remote_remember_value.get()))
        status=self.t('remoteRestoreFailed') if data.get('error')=='restore' else self.t('remoteVaultFailed') if data.get('error')=='vault' else self.t('remote_state_'+state)
        if state=='ready' and data.get('phones'):status=self.t('remoteRestored')
        if state=='off' and can_resume and not data.get('canEnable') and not data.get('error'):status=self.t('remoteRestoreReady')
        if state=='off' and not ready and not can_resume and not data.get('error') and not data.get('closing'):status=self.t('remoteWaitBrowser')
        self.remote_status.configure(text=status)
        for widget in (self.remote_remember,self.remote_locked):widget.configure(state='disabled' if running or self.waiting else 'normal')
        if running:
            self.remote_remember_value.set(data.get('remember',False));self.remote_locked_value.set(data.get('allowLocked',False));self.remote_render_value.set(data.get('allowRender',False));self.remote_file_value.set(data.get('allowFile',False))
        self.remote_render.configure(state='disabled' if self.waiting or data.get('closing') else 'normal')
        self.remote_file.configure(state='disabled' if self.waiting or data.get('closing') else 'normal')
        self.remote_on.configure(text=self.t('remoteRestart' if state=='expired' else 'remoteOn'),state='disabled' if running or self.waiting or data.get('closing') or not ready else 'normal')
        self.remote_off.configure(state='normal' if running and not self.waiting else 'disabled')
        self.remote_forget_button.configure(state='normal' if (running or self.active.remote.has_remembered_grant()) and not self.waiting else 'disabled')
        available=bool(data.get('claimAvailable')) and state=='claim'
        left=max(0,int(data.get('claimSeconds',0))) if available else 0
        copy_allowed=available and bool(data.get('claimCopyAllowed'))
        self.remote_info.configure(text=self.t('remoteClaimApproving' if data.get('claimApproving') else 'remoteClaimPendingHint' if data.get('claimPending') else 'remoteClaimCopyHint') if available else '')
        self.remote_countdown.configure(text=f"{self.t('remoteClaimTime')}: {left//60:02d}:{left%60:02d}" if available else '')
        if not copy_allowed and self.remote_clipboard:self.remote_clean_clipboard()
        self.remote_copy.configure(state='normal' if copy_allowed and not self.waiting else 'disabled')
        self.remote_claim.configure(state='normal' if available and data.get('claimPending') and not self.waiting else 'disabled')
        self.remote_phone_hint.configure(text=self.t('remoteExistingPhoneHint' if data.get('restoredOnly') else 'remotePhoneStep') if state=='ready' else '')
        pairs=[p for p in data['pairs'] if not p.get('approved')]
        ids=[p['pairId'] for p in pairs];old=self.remote_pair_ids.get()
        self.remote_pair_ids.configure(values=ids,state='readonly' if ids and not self.waiting else 'disabled')
        self.remote_pair_ids.set(old if old in ids else (ids[0] if ids else ''))
        self.remote_pair_codes.configure(text='\n'.join(p['pairId'][:8]+'  '+(' '.join(p['sas'][i:i+4] for i in range(0,16,4)) if p['sas'] else '…') for p in pairs))
        selected=next((p for p in pairs if p['pairId']==self.remote_pair_ids.get()),None)
        self.remote_pair.configure(state='normal' if selected and selected['sas'] and not self.waiting else 'disabled')
        self.remote_reject.configure(state='normal' if selected and not self.waiting else 'disabled')
        ids=data['phones'];old=self.remote_phone_ids.get()
        self.remote_phone_ids.configure(values=ids,state='readonly' if ids and not self.waiting else 'disabled')
        self.remote_phone_ids.set(old if old in ids else (ids[0] if ids else ''))
        self.remote_revoke.configure(state='normal' if ids and not self.waiting else 'disabled')

    def remote_enable(self):
        if self.waiting:return
        if not self.active.remote.can_enable(remember=bool(self.remote_remember_value.get())):
            self.questions.showwarning(self.t('remoteHead'),self.t('remoteUnavailable'),parent=self.root);return
        if not self.questions.askyesno(self.t('remoteHead'),self.t('remoteConfirm'),parent=self.root):return
        if self.remote_locked_value.get() and not self.questions.askyesno(self.t('remoteHead'),self.t('remoteLockedConfirm'),parent=self.root):return
        if self.remote_render_value.get() and not self.questions.askyesno(self.t('remoteHead'),self.t('remoteRenderConfirm'),parent=self.root):return
        if self.remote_file_value.get() and not self.questions.askyesno(self.t('remoteHead'),self.t('remoteFileConfirm'),parent=self.root):return
        try:self.active.remote.enable(remember=bool(self.remote_remember_value.get()),allow_locked=bool(self.remote_locked_value.get()),allow_render=bool(self.remote_render_value.get()),allow_file=bool(self.remote_file_value.get()))
        except (ValueError,OSError):self.questions.showwarning(self.t('remoteHead'),self.t('remoteUnavailable'),parent=self.root)
        self.remote_refresh()

    def remote_render_toggle(self):
        if not self.active or self.active.remote.snapshot()['state'] in ('off','expired'):return
        allowed=bool(self.remote_render_value.get())
        if allowed and not self.questions.askyesno(self.t('remoteHead'),self.t('remoteRenderConfirm'),parent=self.root):
            self.remote_render_value.set(False);return
        try:self.active.remote.set_render_allowed(allowed)
        except (ValueError,OSError):self.questions.showwarning(self.t('remoteHead'),self.t('remoteUnavailable'),parent=self.root)
        self.remote_refresh()

    def remote_file_toggle(self):
        if not self.active or self.active.remote.snapshot()['state'] in ('off','expired'):return
        allowed=bool(self.remote_file_value.get())
        if allowed and not self.questions.askyesno(self.t('remoteHead'),self.t('remoteFileConfirm'),parent=self.root):
            self.remote_file_value.set(False);return
        try:self.active.remote.set_file_allowed(allowed)
        except (ValueError,OSError):self.questions.showwarning(self.t('remoteHead'),self.t('remoteUnavailable' if allowed else 'remoteControlUnconfirmed'),parent=self.root)
        self.remote_refresh()

    def remote_clean_clipboard(self):
        token=self.remote_clipboard;self.remote_clipboard=None
        if token:
            try:
                if self.root.clipboard_get()==token:self.root.clipboard_clear()
            except self.tk.TclError:pass

    def remote_disable(self):
        if self.active and self.active.remote.disable() is False:
            self.questions.showwarning(self.t('remoteHead'),self.t('remoteStopUnconfirmed'),parent=self.root)
        self.remote_clean_clipboard()
        self.remote_refresh()

    def remote_forget(self,confirm=True):
        if confirm and not self.questions.askyesno(self.t('remoteHead'),self.t('remoteForgetConfirm'),parent=self.root):return
        try:self.active.remote.forget_saved()
        except (ValueError,OSError):
            self.questions.showwarning(self.t('remoteHead'),self.t('remoteForgetFailed'),parent=self.root)
            return
        self.remote_clean_clipboard();self.remote_remember_value.set(False);self.remote_locked_value.set(False);self.remote_render_value.set(False);self.remote_file_value.set(False)
        self.remote_refresh()

    def remote_copy_data(self):
        data=self.active.remote.claim_data()
        if not data or data['claimMillis']<=0:
            self.remote_clean_clipboard();self.remote_refresh();return
        token=json.dumps({k:data[k] for k in ('pcId','claimId','claimSecret')},separators=(',',':'))
        self.root.clipboard_clear();self.root.clipboard_append(token);self.remote_clipboard=token
        self.root.after(data['claimMillis'],lambda:self.remote_clean_clipboard() if self.remote_clipboard==token else None)

    def remote_approve_claim(self):
        if not self.questions.askyesno(self.t('remoteHead'),self.t('remoteClaimConfirm'),parent=self.root):return
        try:self.active.remote.approve_claim();self.remote_clean_clipboard()
        except ValueError:self.questions.showwarning(self.t('remoteHead'),self.t('remoteBadCode'),parent=self.root)
        self.remote_refresh()

    def remote_approve_pair(self):
        from tkinter import simpledialog
        pairId=self.remote_pair_ids.get()
        code=simpledialog.askstring(self.t('remoteHead'),self.t('remoteCode'),parent=self.root)
        if code is None:return
        try:self.active.remote.approve_pair(pairId,code)
        except ValueError:self.questions.showwarning(self.t('remoteHead'),self.t('remoteBadCode'),parent=self.root)
        self.remote_refresh()

    def remote_reject_pair(self):
        try:self.active.remote.reject_pair(self.remote_pair_ids.get())
        except ValueError:pass
        self.remote_refresh()

    def remote_revoke_phone(self):
        if not self.questions.askyesno(self.t('remoteHead'),self.t('remoteRevokeConfirm'),parent=self.root):return
        try:self.active.remote.revoke_phone(self.remote_phone_ids.get())
        except ValueError:self.questions.showwarning(self.t('remoteHead'),self.t('remoteControlUnconfirmed'),parent=self.root)
        self.remote_refresh()

    def render(self):
        self.side, self.opposite, self.anchor = ('right', 'left', 'e') if self.lang.get() == 'he' else ('left', 'right', 'w')
        for parent in (self.body, self.top, self.footer):
            for item in parent.winfo_children():
                item.destroy()
        self.root.title('LinguistPro · ' + self.t('name'))
        self.label(self.top, 'LinguistPro', 'title').pack(side=self.side)
        language = self.ttk.Combobox(self.top, textvariable=self.lang, width=5, state='readonly', values=LANG)
        language.pack(side=self.opposite)
        language.bind('<<ComboboxSelected>>', lambda _: self.refresh())
        self.label(self.top, self.t('name'), 'small').pack(side=self.side, padx=14)
        self.alert = self.line(self.footer, self.t(self.warning) if self.warning else '', 'small')
        self.alert.configure(fg='#8c3321')
        self.button(self.footer, 'exit', self.close, opposite=True)
        if self.active:
            self.running_view()
        else:
            self.options_view()

    def display(self):
        if not self.active:
            return
        code, key, remaining = code_status(self.active.library.access)
        hint = {'paired': 'activeHint', 'trusted': 'trustedHint', 'temporary': 'temporaryHint',
                'revoked': 'revokedHint'}.get(key, 'hint')
        self.connection_hint.configure(text=self.t(hint))
        self.code.configure(text=code or self.t(key), font=('Consolas' if code else 'Segoe UI', 20, 'bold'))
        if not self.waiting:
            self.revoke_button.configure(state='disabled' if key in ('revoked', 'expired') else 'normal')
        self.expiry.configure(text=(self.t(key) + ' ' + remaining) if code else '')
        status = self.status
        stage = status.get('state', '')
        name = {'running': 'processing', 'indexing': 'processing', 'paused': 'paused',
                'error': 'error', 'idle': 'idle'}.get(stage, 'waiting')
        self.phase.configure(text=self.t(name))
        if not status.get('filesBusy',True) and status.get('ocrPending',0)>0 and self.active.config.models:
            self.bar.configure(maximum=max(1,status.get('ocrProcessed',0)+status['ocrPending']),value=status.get('ocrProcessed',0))
        elif not status.get('filesBusy',True) and status.get('neuralPending',0)>0 and self.active.config.model:
            self.bar.configure(maximum=max(1,status.get('embedded',0)+status['neuralPending']),value=status.get('embedded',0))
        else:
            self.bar.configure(maximum=max(1, status.get('total', 0)), value=status.get('done', 0))
        config = self.active.config
        self.summary.configure(text=status_lines(status, config.model, config.models, self.t))
        self.pause.configure(text=self.t('resume' if stage == 'paused' else 'pause'))
        if not self.waiting:
            self.scan.configure(state='disabled' if status.get('filesBusy',name=='processing') or name=='paused' else 'normal')
        self.cloud_poll()
        self.remote_refresh()

    @staticmethod
    def open_library():
        # A fixed route only. Pairing codes and device identifiers never go into URLs.
        webbrowser.open_new_tab(SITE + '?pc=1')

    def renew(self):
        if not self.waiting and self.questions.askyesno(self.t('name'), self.t('confirmRenew'), parent=self.root):
            self.remote_forget(False)
            access = self.active.library.access
            # The code remains private to Access and the on-screen label.
            self.submit(lambda: bool(access.issue()), lambda _: self.display())

    def revoke(self):
        if not self.waiting and self.questions.askyesno(self.t('name'), self.t('confirmRevoke'), parent=self.root):
            self.remote_forget(False)
            self.submit(self.active.library.access.revoke_all, lambda _: self.display())

    def submit(self, fn, complete, progress='waiting'):
        if self.waiting:
            return
        self.waiting = True
        self.warning = ''
        self.alert.configure(text=self.t(progress))
        # Freeze the actual entries and selectors too, keeping their original
        # readonly/disabled flags. The controls must describe the job being started.
        def freeze(parent):
            for widget in parent.winfo_children():
                if hasattr(widget, 'state'):
                    previous = widget.state(['disabled'])
                    if previous:
                        self.frozen.append((widget, previous))
                freeze(widget)

        for parent in (self.top, self.body, self.footer):
            freeze(parent)

        def work():
            try:
                self.queue.put((complete, fn(), ''))
            except SetupError as e:
                self.queue.put((None, None, str(e)))
            except (ModuleNotFoundError, ImportError):
                self.queue.put((None, None, 'dependencies'))
            except Exception:
                self.queue.put((None, None, 'failure'))

        threading.Thread(target=work, daemon=True).start()

    def start(self):
        if self.waiting:
            return
        kind = self.kind.get()
        values = {key: var.get().strip() for key, var in self.fields.items()}
        values.update({key: var.get() for key, var in self.options.items()})
        values['root' if kind == 'catalog' else 'catalog'] = ''
        lang = self.lang.get()
        base, initial = self.base, self.initial

        resume=self.resume_on_start;self.resume_on_start=False
        def execute():
            config=checked(values,base,initial)
            if resume:
                if not initial.get('data') or config.data!=Path(initial['data']).resolve():raise SetupError('remoteRestoreFailed')
                return launch(config,base,lang,resume_existing=True)
            return launch(config,base,lang)

        def connected(session):
            self.active = session
            self.initial = preferences(session.config, lang)
            self.status = {}
            self.render()
            self.canvas.yview_moveto(0)

        self.submit(execute, connected)

    def control(self, action):
        if not self.active:
            return
        library = self.active.library
        self.submit(lambda: library.operate(action, {}), lambda _: self.update())

    def toggle(self):
        self.control('resume' if self.status.get('state') == 'paused' else 'pause')

    def update(self):
        # OCR counts can require a SQLite read while the writer is busy. Never
        # wait for it on the GUI thread or let two polls pile up per catalogue.
        if not self.active or self.pending_status is self.active:
            return
        session = self.pending_status = self.active

        def read():
            try:
                data = session.library.status()
            except Exception:
                data = {'state': 'error'}
            self.snapshots.put((session, data))

        threading.Thread(target=read, daemon=True).start()

    def poll(self):
        try:
            session, data = self.snapshots.get_nowait()
        except Empty:
            pass
        else:
            if session is self.pending_status:
                self.pending_status = None
            if session is self.active:
                self.status = data
                if not self.waiting:
                    self.display()
        try:
            done, value, warning = self.queue.get_nowait()
        except Empty:
            pass
        else:
            self.waiting = False
            self.warning = warning
            for widget, flags in self.frozen:
                widget.state(flags)
            self.frozen.clear()
            self.alert.configure(text=self.t(warning) if warning else '')
            if done:
                done(value)
            if self.terminated:
                return
        self.counter += 1
        if self.active and not self.waiting:
            if self.counter % 7 == 0:
                self.display()
            if self.counter % 21 == 1:
                self.update()
        self.root.after(150, self.poll)

    def shutdown(self, keep, exit_app):
        self.remote_clean_clipboard()
        session = self.active
        if self.cloud:
            self.cloud['stop'].set()

        def stopped(_):
            self.active, self.cloud, self.cloud_due = None, None, True
            if exit_app:
                self.terminated = True
                self.root.destroy()
            else:
                self.render()
                self.canvas.yview_moveto(0)
        self.submit(lambda: session.close(keep), stopped, 'stopping')

    def close(self):
        if self.waiting:
            return
        if not self.active:
            self.root.destroy()
            return
        answer = self.questions.askyesnocancel(self.t('name'), self.t('keep'), parent=self.root)
        if answer is not None:
            self.shutdown(answer, True)

    def change(self):
        if not self.waiting and self.questions.askyesno(self.t('name'), self.t('switch'), parent=self.root):
            self.shutdown(False, False)


def main():
    import tkinter as tk
    from tkinter import messagebox
    parser = argparse.ArgumentParser()
    parser.add_argument('--profile', type=Path)
    parser.add_argument('--resume-remote-existing',action='store_true',help='Explicit one-shot upgrade handoff for an already approved PC and phones; never re-enroll.')
    args = parser.parse_args()
    root = tk.Tk()
    root.report_callback_exception = lambda *_: messagebox.showerror(
        'LinguistPro', TEXT['failure']['en'], parent=root)
    try:
        base = base_folder()
    except SetupError:
        messagebox.showerror('LinguistPro', TEXT['badProfile']['en'], parent=root)
        root.destroy()
        return
    initial, warning = {}, ''
    try:
        path = args.profile or base / 'last-choice.json'
        if args.profile or path.is_file():
            initial = load_profile(path)
    except (OSError, ValueError, SetupError):
        warning = 'badProfile'
    resume=bool(args.resume_remote_existing and not warning and initial.get('data'))
    if args.resume_remote_existing and not resume:warning='remoteRestoreFailed'
    window=Window(root,base,initial,warning,resume_existing=resume)
    if resume:root.after_idle(window.start)
    root.mainloop()


if __name__ == '__main__':
    main()
