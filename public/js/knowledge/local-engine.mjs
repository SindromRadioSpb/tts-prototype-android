// Permission boundary: the local connector is opt-in. No discovery probe, path,
// file or token is sent to the website. Cloud lessons use a separate confirmation.
import { devices } from './trust.mjs';
import { translator } from './strings.mjs';
import { requestLesson } from './lesson.mjs';
import { digest } from './catalog.mjs';
import { openLocalDocumentOrder, closeWholeDocumentOrder, openWholeDocumentOrdersOverview, documentOrdersLabel } from './whole-document-order.mjs';

const LOCAL = 'http://127.0.0.1:47839/v1/';
const HASH = /^[0-9a-f]{64}$/;
const LOCATOR = /^(pdf|txt|html|docx|epub)(:\d{1,10}){1,3}$/;
const copy = `scope|Где искать|Search in|מיקום החיפוש
browser|В браузере|Browser|בדפדפן
pc|На этом ПК|This PC|במחשב הזה
remote|Мой компьютер (удалённо)|My computer (remote)|המחשב שלי (מרחוק)
remoteLoading|Подключение удалённого режима…|Opening remote reading…|פתיחת קריאה מרחוק…
remoteRetry|Повторить|Try again|ניסיון נוסף
remoteUnavailable|Удалённое чтение сейчас недоступно. Повторите позже.|Remote reading is unavailable right now. Try again later.|קריאה מרחוק אינה זמינה כרגע. נסו שוב מאוחר יותר.
mobile|Библиотека компьютера доступна на самом ПК. Здесь можно искать в файлах устройства и открывать готовые уроки в Зале.|The PC library is available on the computer itself. Here you can search files on this device and open synced lessons in the Reading Room.|הספרייה במחשב זמינה רק במחשב עצמו. כאן אפשר לחפש בקבצים שבמכשיר ולפתוח שיעורים מסונכרנים בחדר הקריאה.
pairTitle|Подключите библиотеку компьютера|Connect this computer’s library|חיבור הספרייה במחשב
pairInfo|Запустите на этом ПК локальный поиск LinguistPro и введите показанный код. Он действует 10 минут. Если браузер запросит доступ к локальной сети, разрешите его для связи с этой программой.|Start LinguistPro local search on this PC and enter the code shown within 10 minutes. If your browser requests local network permission, allow it to connect to the app.|הפעילו את החיפוש המקומי של LinguistPro במחשב הזה והזינו את הקוד המוצג בתוך 10 דקות. אם הדפדפן מבקש גישה לרשת המקומית, אשרו כדי להתחבר לתוכנה.
pairPrivacy|Код нужен один раз для этого браузера и аккаунта. Подключайте только свой профиль. Отозвать доступ можно в программе или в состоянии индекса.|Pair once for this browser and account. Only trust your own profile. Revoke in the app or under Index status.|הקוד נדרש פעם אחת לדפדפן ולחשבון הזה. חברו רק פרופיל אישי. אפשר לבטל בתוכנה או במצב האינדקס.
connecting|Восстанавливаю связь с библиотекой на ПК…|Reconnecting to the library on this PC…|חיבור מחדש לספרייה במחשב…
trustedOffline|Этот браузер уже привязан. Запустите программу на ПК и разрешите доступ к локальной сети. Связь восстановится автоматически.|This browser is already paired. Open the PC app and allow local network access. It will reconnect automatically.|הדפדפן הזה כבר מחובר. הפעילו את התוכנה ואשרו גישה לרשת המקומית. החיבור יתחדש אוטומטית.
profile|В программе выбрана другая библиотека. Откройте прежнюю или подключите новую по коду.|A different library is open. Switch back in the app or pair the new one using a code.|ספרייה אחרת פתוחה. חזרו לספרייה הקודמת או חברו את החדשה בקוד.
revoked|Доступ отозван. Для повторной привязки получите код в программе.|Access was revoked. Get a new code in the PC app to pair again.|הגישה בוטלה. לחיבור מחדש קבלו קוד בתוכנה.
upgrade|Связь временная. Для автоматического подключения обновите и перезапустите программу на ПК и разрешите браузеру сохранять данные.|Temporary connection. For automatic reconnection, update and restart the PC app and allow browser storage.|החיבור זמני. לחיבור אוטומטי עדכנו והפעילו מחדש את התוכנה ואפשרו שמירת נתונים בדפדפן.
setup|Как запустить локальный поиск|Set up local search|הגדרת החיפוש המקומי
code|Код из программы · 12 знаков|App code · 12 characters|קוד מהתוכנה · 12 תווים
pair|Подключить|Connect|חיבור
retryPair|Новый код|Use another code|קוד חדש
wrong|Проверьте, что вошли в тот же аккаунт. Получите новый код в программе на ПК.|Make sure you are using the same account. Get a new code from the PC app.|ודאו שנכנסתם לאותו חשבון. קבלו קוד חדש בתוכנה במחשב.
expired|Соединение больше не действует. Подключитесь заново с новым кодом.|This connection has expired. Reconnect with a new code.|החיבור פג. התחברו מחדש בעזרת קוד חדש.
account|Этот каталог связан с другим аккаунтом. Проверьте профиль в программе на ПК.|This catalogue is paired to another account. Check the profile in the PC app.|הקטלוג מחובר לחשבון אחר. בדקו את הפרופיל בתוכנה במחשב.
notRunning|Нет связи с программой на ПК. Проверьте, что она запущена и у браузера есть разрешение на локальную сеть.|Cannot reach the PC app. Make sure it is running and your browser has permission to access the local network.|אין חיבור לתוכנה במחשב. ודאו שהיא פועלת ושהדפדפן מורשה לגשת לרשת המקומית.
badRequest|Не удалось выполнить запрос. Проверьте программу на ПК и попробуйте ещё раз.|Request failed. Check the PC app and try again.|הבקשה נכשלה. בדקו את התוכנה במחשב ונסו שוב.
offlineForget|Привязка удалена в браузере. Отзовите доверие также в программе ПК.|Pairing was removed in this browser. Revoke trust in the PC app too.|החיבור הוסר בדפדפן. בטלו את האמון גם בתוכנת המחשב.
running|Идёт индексация|Indexing|מתבצע מפתוח
paused|Индексация приостановлена|Indexing paused|המפתוח הושהה
idle|Индекс на компьютере|Index on this PC|אינדקס במחשב
failed|Индексация прервалась. Проверьте программу на ПК.|Indexing stopped. Check the PC app.|המפתוח נעצר. בדקו את התוכנה במחשב.
start|Обновить индекс|Update index|עדכון האינדקס
check|Проверить связь|Check connection|בדיקת חיבור
pages|Страницы и абзацы|Pages and paragraphs|עמודים ופסקאות
files|Файлы|Files|קבצים
model|Поиск по смыслу|Semantic search|חיפוש לפי משמעות
noModel|Работает поиск по словам. Нейросетевая модель недоступна.|Word search is available. The neural model is unavailable.|אפשר לחפש לפי מילים. המודל העצבי אינו זמין.
noVectors|Модель подключена. Поиск по смыслу станет доступен после обработки первых фрагментов.|The model is connected. Semantic search will be available after the first passages are processed.|המודל מחובר. חיפוש לפי משמעות יהיה זמין לאחר עיבוד הקטעים הראשונים.
ocrOff|Распознавание сканов недоступно|Scan recognition unavailable|זיהוי טקסט בסריקות אינו זמין
ocrReview|Без надёжного текста, включая пустые страницы|No reliable text, including blank pages|ללא טקסט מהימן, כולל עמודים ריקים
ocrQueue|Ожидают OCR|Awaiting OCR|ממתינים לזיהוי
ocrProcessed|Проверено текущей моделью|Pages evaluated by current model|עמודים שנבדקו במודל הנוכחי
ocrRivokPages|Страницы Rivok Hebrew 2.2|Rivok Hebrew 2.2 pages|עמודים של Rivok Hebrew 2.2
ocrFastPages|Страницы Tesseract Fast|Tesseract Fast pages|עמודים של Tesseract Fast
retained|Сохранено из прежнего распознавания|Kept from earlier recognition|נשמר מזיהוי קודם
confidence|Уверенность OCR|OCR confidence|רמת הביטחון של הזיהוי
noConfidence|Нет оценки уверенности|Confidence unavailable|אין הערכת ביטחון
layout|Текст PDF восстановлен по расположению символов. Проверьте порядок строк.|PDF text reconstructed from character positions. Check the reading order.|טקסט ה־PDF שוחזר לפי מיקום התווים. בדקו את סדר השורות.
ocrDone|Распознано страниц|Pages recognized|עמודים שזוהו
embedded|Обработано моделью|Processed by the model|עובדו במודל
neuralPending|Ожидают обработки моделью|Waiting for the model|ממתינים לעיבוד במודל
progress|Обработка файлов|File processing|עיבוד קבצים
detail|Состояние индекса|Index status|מצב האינדקס
where|Область поиска|Search field|שדה חיפוש
how|Способ поиска|Search method|שיטת חיפוש
prompt|Тема, вопрос или слово|Topic, question or word|נושא, שאלה או מילה
semantic|Только смысл · E5|Meaning only · E5|משמעות בלבד · E5
ruScan|Русский скан · прочитать отдельно|Read Russian scan separately|קריאת סריקה ברוסית בנפרד
ruOnly|Только просмотр. Сверьте с оригиналом. Индекс иврита не изменён.|Preview only. Check the original. The Hebrew index is unchanged.|תצוגה מקדימה בלבד. בדקו את המקור. האינדקס העברי לא השתנה.
pointed|Огласовки совпадают|Matching vowel points|ניקוד תואם
unpointed|Без огласовок · чтение не подтверждено|Unpointed · reading uncertain|ללא ניקוד · הקריאה אינה ודאית
vectorOnly|Сходство с запросом по модели E5. Проверьте отрывок в контексте.|E5 similarity to the query. Check each passage in context.|דמיון לשאילתה לפי E5. בדקו כל קטע בהקשרו.
hybrid|Смысл и слова|Meaning and words|משמעות ומילים
lexical|По словам|Words only|לפי מילים
vector|Близко по смыслу|Similar meaning|משמעות דומה
lexicalOnly|Эти результаты найдены по словам. Нейросетевая модель не участвовала.|These results use word matching only. The neural model did not run.|התוצאות מבוססות על התאמת מילים בלבד. המודל העצבי לא הופעל.
neuralResults|Поиск по словам и смыслу. Проверьте смысловые совпадения по оригиналу.|Word and semantic search. Check suggested matches against the source.|חיפוש לפי מילים ומשמעות. בדקו את ההתאמות מול המקור.
empty|Пока нет доступных документов. Проверьте папки в программе на ПК и обновите индекс.|No documents available yet. Check folders in the PC app and update the index.|עדיין אין מסמכים זמינים. בדקו את התיקיות בתוכנה במחשב ועדכנו את האינדקס.
ocrNotice|Оценка модели не гарантирует точность. Сверьте слова, огласовки и цифры со сканом.|The score is an estimate. Check words, vowel points and digits against the scan.|הציון הוא הערכה בלבד. בדקו מילים, ניקוד וספרות מול הסריקה.
backToText|Вернуться к тексту|Back to text|חזרה לטקסט
preview|Изображение из документа|Image from the document|תמונה מהמסמך
earlier|Ранее сохранённая версия текста. Для нового урока откройте текущую версию.|Earlier saved text. Open the current version to start a new lesson.|זו גרסה קודמת של הטקסט. לשיעור חדש פתחו את הגרסה הנוכחית.
latest|Текущая версия|Current version|גרסה נוכחית
compare|Сравнить результаты распознавания|Compare OCR results|השוואת תוצאות הזיהוי
selected|Выбрано для индекса|Selected for the index|נבחר לאינדקס
alternative|Для сравнения|For comparison|להשוואה
uncertain|Нужна проверка|Review needed|נדרשת בדיקה
blank|Текст не распознан|No text recognized|לא זוהה טקסט
compareNote|Оба варианта получены автоматически. Баллы разных моделей не показывают, какой текст точнее. Сверьте его с оригиналом. Для урока закройте сравнение.|Both versions are unverified machine readings. Confidence scores across models cannot tell you which is more accurate. Check the original. Close the comparison to start a lesson.|שני הנוסחים הופקו אוטומטית ולא אומתו. ציוני הביטחון של מודלים שונים אינם קובעים איזה נוסח מדויק יותר. בדקו מול המקור. כדי להתחיל שיעור סגרו את ההשוואה.
pageSize|Результатов на странице|Results per page|תוצאות בעמוד
page|Страница выдачи|Results page|עמוד תוצאות
pageOf|из|of|מתוך
range|Показано|Showing|מוצגות
unknownTotal|Общее количество не установлено|Total count unavailable|הכמות הכוללת אינה ידועה
rankedTotal|Отобранные результаты|Ranked results|תוצאות מדורגות
rankedNote|Показан ограниченный набор релевантных результатов, не все возможные совпадения.|This is a bounded set of ranked results, not every possible match.|מוצג אוסף מוגבל של תוצאות מדורגות, לא כל ההתאמות האפשריות.
pageAdjusted|Число результатов изменилось: показана доступная страница.|The result count changed: showing an available page.|מספר התוצאות השתנה: מוצג עמוד זמין.
partialNote|Поиск не охватил все совпадения. Уточните запрос.|Not all matches could be evaluated. Refine the query.|לא כל ההתאמות נבדקו. כדאי למקד את השאילתה.
matchedDocs|Документов|Documents|מסמכים
exactLexical|Страниц по словам|Pages matching words|עמודים בהתאמת מילים
catalogNote|Примечание каталога|Catalogue note|הערת קטלוג
description|О материале|About this material|על החומר
sourceLink|Источник|Source|מקור
openFile|Оригинал файла|Original file|הקובץ המקורי
openPageOriginal|Оригинал страницы|Original page|העמוד המקורי
revealFile|Открыть в папке|Show in folder|הצג בתיקייה
printPage|Печать страницы|Print page|הדפס עמוד
printFile|Печать файла|Print file|הדפס קובץ
printViewer|Оригинал открыт в PDF-просмотрщике. Воспользуйтесь кнопкой печати или Ctrl+P.|The original is open in the PDF viewer. Use Print or Ctrl+P.|המקור נפתח במציג PDF. בחרו הדפסה או Ctrl+P.
printDownload|PDF передан браузеру для сохранения. Откройте сохранённый файл и воспользуйтесь системной печатью.|PDF handed to the browser for saving. Open the saved file and use your system’s Print action.|קובץ PDF הועבר לדפדפן לשמירה. פתחו את הקובץ שנשמר ובחרו בהדפסה במכשיר.
fileTooLarge|Файл слишком велик для безопасной передачи в браузер. Откройте его в папке.|This file is too large for safe browser transfer. Open it in its folder.|הקובץ גדול מדי להעברה בטוחה לדפדפן. פתחו בתיקייה.
fileOpened|Файл открыт в папке компьютера.|The file was shown in the computer folder.|הקובץ הוצג בתיקייה במחשב.
fileSize|Размер оригинала|Original file size|גודל המקור
previewTranslate|Быстрый перевод на русский|Quick translation into Russian|תרגום מהיר לרוסית
previewHeading|Предварительный перевод · не учебный материал|Preview translation · not a lesson|תרגום ראשוני · לא שיעור
previewPrivacy|Перевод на устройстве. Текст не отправляется наставнику и не сохраняется в облаке.|On-device translation. Text is not sent to an assistant or stored in the cloud.|תרגום במכשיר; הטקסט אינו נשלח לעוזר או נשמר בענן.
previewLoading|Подготовка перевода…|Preparing translation…|מכין תרגום…
previewUnavailable|Встроенный перевод не поддерживается этим браузером или языковой парой. Можно открыть Google Translate отдельно.|On-device translation is unavailable in this browser or for this language pair. You can open Google Translate separately.|תרגום מקומי אינו זמין בדפדפן או בצמד השפות. אפשר לפתוח את Google Translate בנפרד.
googlePreview|Открыть в Google Translate|Open Google Translate|פתח ב־Google Translate
googleConsent|Отправить показанный отрывок в Google Translate? Текст покинет устройство, но не будет отправлен ИИ-наставнику. Это внешний сервис.|Send the displayed passage to Google Translate? Text will leave this device, but won't go to your assistant. This is an external service.|לשלוח את הקטע המוצג ל־Google Translate? הטקסט ייצא מהמכשיר אך לא יישלח לעוזר. זהו שירות חיצוני.
googleLimit|Для Google Translate выделите отрывок не длиннее 4 000 символов.|For Google Translate, select a passage of up to 4,000 characters.|ל־Google Translate בחרו קטע של עד 4,000 תווים.
previewTooLong|Выделите отрывок до 24 000 символов для предварительного перевода.|Select up to 24,000 characters for preview translation.|בחרו קטע של עד 24,000 תווים לתרגום ראשוני.
previewNoText|Для перевода нужен читаемый текст на иврите.|Preview requires readable Hebrew text.|נדרש טקסט קריא בעברית לתרגום.
previewFailed|Предварительный перевод не выполнен. Оригинал остался без изменений.|Preview translation could not be completed. The original is unchanged.|התרגום הראשוני לא הושלם. המקור לא השתנה.
studyDocument|Изучать весь документ|Study the entire document|ללמוד את המסמך כולו`;
const translations = new Map(copy.split('\n').map(row => {
  const [key, ru, en, he] = row.split('|');
  return [key, { ru, en, he }];
}));

function element(tag, text, props = {}) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  Object.assign(node, props);
  return node;
}
function label(node, text) {
  node.setAttribute('aria-label', text);
  return node;
}
function section(parent, className, id) {
  const node = element('div', '', { className });
  if (id) node.id = id;
  parent.append(node);
  return node;
}
function button(text, id, action, className = '') {
  const node = element('button', text, { type: 'button', className });
  if (id) node.id = id;
  if (action) node.addEventListener('click', action);
  return node;
}
function selected(passage) {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed || passage.hidden) return {};
  const range = selection.getRangeAt(0);
  if (!passage.contains(range.commonAncestorContainer)) return {};
  const before = document.createRange();
  before.selectNodeContents(passage);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length;
  return { start, end: start + range.toString().length };
}

export async function connectLibrary({ lang = 'ru', owner, root, onChange = () => {}, pendingLink = null, verifyOwner = async () => true }) {
  if (!root || !owner) throw Error('account');
  const localize = translator(lang);
  const t = key => translations.get(key)?.[lang] ?? localize(key);
  const count = value => Number.isFinite(value) && value >= 0 ? value.toLocaleString(lang) : '—';
  const ratio = (done, total) => '\u2066' + count(done) + ' / ' + count(total) + '\u2069';
  const line = (...values) => values.filter(Boolean).join(' · ');
  const errorText = {
    pair: 'wrong', profile:'profile', revoked:'revoked', account: 'account', access: 'access', unavailable: 'unavailable', version: 'version',
    invalid: 'invalid', busy: 'busy', offline: 'notRunning', expired: 'expired', 'file-too-large': 'fileTooLarge'
  };
  const describe = e => t(Object.hasOwn(errorText, e.message) ? errorText[e.message] : 'badRequest');
  const documentOrdersButton=button(documentOrdersLabel(lang),'engineDocumentOrders',()=>openWholeDocumentOrdersOverview({ownerId:owner,lang,verifyOwner}));
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  // A local-only user never loads or contacts the remote subsystem. Selecting
  // this tab is the first explicit request to check remote availability.
  let remoteController=null, remoteLoadEpoch=0, remoteLoading=null, remoteWanted=false;
  const selectionKey='lp:knowledge:remote-selected:v1:'+owner,stopKey='lp:knowledge:remote-stop:v1:'+owner,selectionOwner='lp:knowledge:remote-selection-owner:v1';
  try{const prior=sessionStorage.getItem(selectionOwner);if(prior&&prior!==owner){sessionStorage.removeItem('lp:knowledge:remote-selected:v1:'+prior);sessionStorage.removeItem(selectionOwner);}const viewOwner=sessionStorage.getItem('lp:knowledge:remote-view-owner:v1');if(viewOwner&&viewOwner!==owner){const prefix='lp:knowledge:remote-view:v1:'+encodeURIComponent(viewOwner)+':';for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(k?.startsWith(prefix))sessionStorage.removeItem(k);}sessionStorage.removeItem('lp:knowledge:remote-view-owner:v1');}}catch{}
  const rememberRemoteSelection=value=>{try{if(value){sessionStorage.setItem(selectionOwner,owner);sessionStorage.setItem(selectionKey,'1');}else{sessionStorage.removeItem(selectionKey);if(sessionStorage.getItem(selectionOwner)===owner)sessionStorage.removeItem(selectionOwner);}}catch{}};
  let restoreRemote=false;try{restoreRemote=!pendingLink&&new URLSearchParams(location.search).get('pc')!=='1'&&sessionStorage.getItem(selectionKey)==='1'&&sessionStorage.getItem(stopKey)!=='1';}catch{}
  function stopRemote({forget=false,clearView=false}={}){
    remoteWanted=false;remoteLoadEpoch++;remoteLoading?.remove();remoteLoading=null;
    if(forget){remoteController?.destroy({forget:clearView});remoteController=null;if(clearView)try{const prefix='lp:knowledge:remote-view:v1:'+encodeURIComponent(owner)+':';for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(k?.startsWith(prefix))sessionStorage.removeItem(k);}if(sessionStorage.getItem('lp:knowledge:remote-view-owner:v1')===owner)sessionStorage.removeItem('lp:knowledge:remote-view-owner:v1');}catch{}}
    else remoteController?.deactivate();
  }
  async function openRemote(){
    remoteWanted=true;rememberRemoteSelection(true);const e=++remoteLoadEpoch;remoteLoading?.remove();remoteLoading=null;
    if(remoteController){remoteController.activate();return;}
    remoteLoading=element('p',t('remoteLoading'),{role:'status',className:'engine-mobile'});root.append(remoteLoading);
    try{
      const {mountRemoteLibrary}=await import('./remote-ui.mjs');
      if(e!==remoteLoadEpoch||!remoteWanted||!root.isConnected)return;
      if(document.hidden)throw Error('hidden');
      remoteLoading?.remove();remoteLoading=null;
      remoteController=mountRemoteLibrary({root,owner,lang,verifyOwner});remoteController.activate();
    }catch{if(e===remoteLoadEpoch&&remoteWanted&&remoteLoading){remoteLoading.textContent=t('remoteUnavailable')+' ';remoteLoading.append(button(t('remoteRetry'),'engineRemoteRetry',()=>openRemote()));}}
  }
  if (mobile) {
    const note=element('p',t('mobile'),{className:'engine-mobile'});
    const tabs=element('div','',{className:'engine-tabs',role:'group','aria-label':t('scope')});
    const browser=button(t('browser'),'engineBrowser',()=>select('browser'));
    const pc=button(t('pc'),'engineMobilePC',()=>select('pc'));
    pc.disabled=true;pc.setAttribute('aria-label',t('pc')+' · '+t('mobile'));
    const online=button(t('remote'),'engineRemote',()=>select('remote'));
    let selected='';
    function select(mode){
      if(mode===selected)return;
      selected=mode;browser.setAttribute('aria-pressed',String(mode==='browser'));pc.setAttribute('aria-pressed','false');online.setAttribute('aria-pressed',String(mode==='remote'));
      note.hidden=mode==='remote';onChange(mode==='remote');
      if(mode==='remote')openRemote();else{rememberRemoteSelection(false);stopRemote();}
    }
    tabs.append(browser,pc,online);root.append(tabs,documentOrdersButton,note);select(restoreRemote?'remote':'browser');
    return {paired:false,get active(){return selected==='remote';},open:async()=>false,search:async()=>false,
      destroy({forget=false}={}){closeWholeDocumentOrder({all:true});if(forget)rememberRemoteSelection(false);stopRemote({forget:true,clearView:forget});root.replaceChildren();}};
  }

  // Erase the tab-only credential left by 3.11.1141 without reading it.
  try { sessionStorage.removeItem('lp:knowledge:engine:v1:'+owner); } catch {}
  let active=false,destroyed=false,token='',polling,session=0,revision=0;
  let state=null,current=null,imageURL='',last=null,offset=0,readId=0,requestedLimit=25;
  let previewId=0,previewSource='',fileUrls=new Set();
  let preferredMode='hybrid',requestedSearch,scanBusy=false,checking,originalId=0;
  let trust=null,device=null,expiring=0,renewing=null,delay=2500;
  const requests=new Set();
  const valid=value=>typeof value==='string'&&/^[A-Za-z0-9._~+/=-]{16,2048}$/.test(value);
  try{
    trust=await devices(owner);
    device=await trust.read();
  }catch{ /* Storage can be unavailable in a private browsing window. */ }
  // Tab-only, owner + authenticated local profile/device scoped UI preferences.
  // No tokens, paths, source locator, snippets, hits, document text or reader state.
  const viewPrefix='lp:knowledge:local-view:v1:';
  const viewKey=()=>device&&/^[0-9a-f]{32}$/.test(device.profileId)&&/^[0-9a-f]{32}$/.test(device.deviceId)
    ?viewPrefix+encodeURIComponent(owner)+':'+device.profileId+':'+device.deviceId:null;
  function pruneViews(keep=viewKey()){
    try{for(let i=sessionStorage.length-1;i>=0;i--){const key=sessionStorage.key(i);if(key?.startsWith(viewPrefix)&&key!==keep)sessionStorage.removeItem(key);}}catch{}
  }
  function clearView(){try{const key=viewKey();if(key)sessionStorage.removeItem(key);}catch{}}
  function viewState(value){
    if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).length!==5||
       typeof value.query!=='string'||value.query.length>180||!['','text','title','author'].includes(value.field)||
       !['lexical','hybrid','semantic'].includes(value.mode)||![25,50].includes(value.limit)||
       !Number.isSafeInteger(value.offset)||value.offset<0||value.offset>10000000||value.offset%value.limit!==0)return null;
    return {query:value.query,field:value.field,mode:value.mode,limit:value.limit,offset:value.offset};
  }
  function getView(){const key=viewKey();if(!key)return null;try{return viewState(JSON.parse(sessionStorage.getItem(key)||'null'));}catch{return null;}}
  function saveView(value){const key=viewKey(),checked=viewState(value);if(key&&checked)try{sessionStorage.setItem(key,JSON.stringify(checked));}catch{}}
  pruneViews();
  const remember=data=>{
    token=valid(data?.token)?data.token:'';
    expiring=token?Date.now()+Math.min(600,Math.max(1,Number(data.expiresIn)||600))*1000:0;
  };

  // No redirects, cookies, referrer or generic user-controlled URL.
  async function post(action,values={},signal,bearer=''){
    if(destroyed||!root.isConnected)throw Error('expired');
    const epoch=session,controller=new AbortController();
    const stop=()=>controller.abort();
    if(signal?.aborted)throw Error('offline');
    signal?.addEventListener('abort',stop,{once:true});
    const timeout=action==='russian'?120000:['search','original','page','file','document-info'].includes(action)?60000:9000;
    const timer=setTimeout(stop,timeout);
    requests.add(controller);
    try{
      const headers={'Content-Type':'application/json'};
      if(bearer)headers.Authorization='Bearer '+bearer;
      let response;
      try{
        response=await fetch(LOCAL+action,{
          method:'POST',mode:'cors',credentials:'omit',cache:'no-store',redirect:'error',
          referrerPolicy:'no-referrer',signal:controller.signal,headers,
          body:JSON.stringify({owner,...values})
        });
      }catch{throw Error('offline');}
      if(epoch!==session||destroyed)throw Error('expired');
      if(action==='original'&&response.ok&&response.headers.get('Content-Type')?.split(';')[0]==='image/png'){
        const image=await response.blob();
        if(image.size>32*1024*1024||!image.size)throw Error('invalid');
        return image;
      }
      if(action==='file'&&response.ok){
        const mime=response.headers.get('Content-Type')?.split(';')[0];
        if(!['application/pdf','application/octet-stream'].includes(mime))throw Error('invalid');
        const blob=await response.blob();
        if(epoch!==session||destroyed||blob.size>64*1024*1024||!blob.size)throw Error('invalid');
        return blob;
      }
      const data=await response.json().catch(()=>({}));
      if(epoch!==session||destroyed)throw Error('expired');
      if(response.status===401){
        if(action==='pair')throw Error('pair');
        if(['challenge','reconnect'].includes(action))throw Error(data.error||'challenge');
        throw Error(data.error==='revoked'?'revoked':'expired');
      }
      if(!response.ok||data?.ok!==true)throw Error(data?.error||(response.status===403?'access':'offline'));
      if(action==='original'||action==='file')throw Error('invalid');
      return data;
    }finally{
      signal?.removeEventListener('abort',stop);clearTimeout(timer);requests.delete(controller);
    }
  }
  async function renew(){
    if(!device||!trust)throw Error('expired');
    if(renewing)return renewing;
    const epoch=session,binding=device;
    const flight=(async()=>{
      if(!await verifyOwner()||epoch!==session||destroyed)throw Error('account');
      const response=await trust.prove(binding,post);
      if(binding!==device||epoch!==session||destroyed||!valid(response.token))throw Error('challenge');
      remember(response);
    })();
    renewing=flight;
    try{await flight;}finally{if(renewing===flight)renewing=null;}
  }
  async function local(action,values={},signal){
    const epoch=session;
    if(!token||(device&&Date.now()+15000>=expiring))await renew();
    if(epoch!==session||destroyed)throw Error('expired');
    const used=token;
    try{return await post(action,values,signal,used);}
    catch(e){
      if(e.message!=='expired'||!device||epoch!==session||destroyed)throw e;
      if(used===token){remember(null);await renew();}
      if(!token||epoch!==session)throw Error('expired');
      return post(action,values,signal,token);
    }
  }
  let remoteButton=null,remoteSelected=false;
  const switcher = label(section(root, 'engine-tabs'), t('scope'));
  root.append(documentOrdersButton);
  switcher.setAttribute('role', 'group');
  const browser = button(t('browser'), 'engineBrowser', () => activate(false));
  const pc = button(t('pc'), 'enginePC', () => activate(true));
  switcher.append(browser, pc);
  const panel = section(root, 'engine-panel', 'enginePanel');
  const pairing = section(panel, 'engine-card');
  const setup = element('a', t('setup'), { href: '/knowledge-setup.html', target: '_blank', rel: 'noopener noreferrer' });
  const pairForm = element('form', '', { className: 'engine-pair', autocomplete: 'off' });
  const code = element('input', '', { id: 'engineCode', type: 'password', dir: 'ltr', required: true, maxLength: 12,
    minLength: 12, pattern: '[0-9a-fA-F]{12}', autocomplete: 'one-time-code', spellcheck: false });
  const pair = button(t('pair'), 'enginePair', null, 'primary');
  pair.type = 'submit';
  pairForm.append(element('label', t('code'), { htmlFor: code.id }), code, pair);
  pairing.append(element('h2', t('pairTitle')), element('p', t('pairInfo')), setup, pairForm,
    element('small', t('pairPrivacy')));
  const notice = element('p', '', { id: 'engineNotice', role: 'status', hidden: true });
  const reconnect = section(panel, 'actions');
  const retry = button(t('check'), 'engineRetry', () => update(true), 'primary');
  const another = button(t('retryPair'), 'engineNewCode', () => unpair(true));
  reconnect.append(retry, another);
  panel.insertBefore(notice, reconnect);
  const library = section(panel, 'engine-library');
  const status = section(library, 'engine-card engine-status');
  const head = section(status, 'engine-line');
  const statusText = element('h2', '', { id: 'engineState' });
  const scan = button(t('start'), 'engineScan', () => control('scan'));
  const pause = button(t('pause'), 'enginePause', () => control(state?.state === 'paused' ? 'resume' : 'pause'));
  head.append(statusText, scan, pause);
  const summary = element('p', '', { id: 'engineCounts' });
  const progress = label(element('progress', '', { id: 'engineProgress' }), t('progress'));
  const model = element('p', '', { id: 'engineModel' });
  const ocrInfo = element('p', '', { id: 'engineOCR', hidden: true });
  const detail = element('details');
  const counters = element('dl');
  const disconnect = button(t('disconnect'), 'engineDisconnect', () => unpair(false));
  detail.append(element('summary', t('detail')), counters, disconnect);
  status.append(progress, summary, model, ocrInfo, detail);

  const form = element('form', '', { id: 'engineSearch', className: 'engine-card', role: 'search' });
  const bar = section(form, 'searchbar');
  const query = label(element('input', '', { id: 'engineQuery', type: 'search', dir: 'auto', placeholder: t('prompt'),
    maxLength: 180, autocomplete: 'off', spellcheck: false }), t('search'));
  const run = button(t('search'), 'engineFind', null, 'primary');
  run.type = 'submit';
  bar.append(query, run);
  const filters = section(form, 'filters');
  const field = label(element('select', '', { id: 'engineField' }), t('where'));
  const method = label(element('select', '', { id: 'engineMode' }), t('how'));
  field.add(new Option(t('field'), ''));
  for (const key of ['text', 'title', 'author']) field.add(new Option(t(key), key));
  const hybrid = new Option(t('hybrid'), 'hybrid');
  const semantic = new Option(t('semantic'), 'semantic');
  method.add(hybrid);method.add(semantic);
  method.add(new Option(t('lexical'), 'lexical'));
  const size=label(element('select','',{id:'enginePageSize'}),t('pageSize'));
  for(const n of [25,50])size.add(new Option(n+' · '+t('pageSize'),String(n)));
  filters.append(field, method, size);
  const resultTitle = element('h2', '', { id: 'engineResultTitle', role: 'status' });
  const explanation = element('small', '', { id: 'engineExplain' });
  const hits = element('div', '', { id: 'engineHits' });
  const pagination=label(element('nav','',{id:'enginePagination',className:'engine-pagination',hidden:true}),t('page'));
  const previous=button(t('prev'),'enginePrevious',()=>search(last,Math.max(0,offset-requestedLimit)));
  const pageIndex=element('span','',{id:'enginePageIndex',role:'status'});
  const pageJump=label(element('input','',{id:'enginePageJump',type:'number',min:1,step:1,inputMode:'numeric'}),t('page'));
  const jump=button(t('page'),'engineJump',()=>{
    const n=Number(pageJump.value);if(Number.isSafeInteger(n)&&n>=1&&n<=Number(pageJump.max))search(last,(n-1)*requestedLimit);
  });
  pageJump.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();jump.click();}};
  const more = button(t('next'), 'engineMore', () => search(last,offset+requestedLimit));
  pagination.append(previous,pageIndex,pageJump,jump,more);
  const bottomPagination=label(element('nav','',{id:'engineBottomPagination',className:'engine-pagination',hidden:true}),t('page'));
  const previousBottom=button(t('prev'),'enginePreviousBottom',()=>previous.click());
  const bottomPageIndex=element('span','',{id:'engineBottomPageIndex'});
  const nextBottom=button(t('next'),'engineNextBottom',()=>more.click());
  bottomPagination.append(previousBottom,bottomPageIndex,nextBottom);
  library.append(form, resultTitle, explanation, pagination, hits, bottomPagination);

  const reader = element('dialog', '', { id: 'engineReader' });
  reader.setAttribute('aria-labelledby', 'engineBook');
  const book = element('h2', '', { id: 'engineBook', dir: 'auto' });
  const heading = section(reader, 'row');
  heading.append(book, button(t('close'), 'engineClose', () => reader.close()));
  const readerMeta=element('div','',{id:'engineReaderMetadata',className:'engine-reader-metadata',dir:'auto',hidden:true});reader.append(readerMeta);
  const change = section(reader, 'engine-line');
  const previousPage = button(t('prev'), 'enginePrev', () => open({ sha256: current.sha256, anchor: current.prev }));
  const locator = element('bdi', '', { id: 'engineLocator' });
  const nextPage = button(t('next'), 'engineNext', () => open({ sha256: current.sha256, anchor: current.next }));
  change.append(previousPage, locator, nextPage);
  const pageSource = element('small', '', { id: 'enginePageSource', hidden: true });
  const fileInfo=element('small','',{id:'engineFileInfo',hidden:true});
  const earlier = element('p', t('earlier'), { id: 'engineEarlier', hidden: true, className: 'warn' });
  earlier.append(' ', button(t('latest'), 'engineLatest',
    () => open({ sha256: current.sha256, anchor: current.anchor })));
  reader.append(earlier, pageSource, fileInfo);
  const paper = section(reader, 'engine-paper');
  paper.tabIndex = 0;
  const passage = element('div', '', { id: 'enginePassage', dir: 'auto' });
  const picture = element('img', '', { id: 'engineImage', alt: t('preview'), hidden: true });
  paper.append(passage, picture);
  const hint = element('small');
  reader.append(hint);
  const operations = section(reader, 'actions');
  const study = button(t('study'), 'engineStudy', null, 'primary');
  const studyDocument=button(t('studyDocument'),'engineStudyDocument',()=>{
    const item=current;if(!item||item.historical||!active||destroyed||!token)return;
    const stillCurrent=async()=>active&&!destroyed&&!!token&&current===item&&await verifyOwner();
    openLocalDocumentOrder({ownerId:owner,lang,current:item,local:async(action,values,signal)=>{
      if(!active||destroyed||!token||current!==item)throw Error('account');return local(action,values,signal);
    },verifyOwner:stillCurrent});
  });
  const original = button(t('openPageOriginal'), 'engineOriginal', toggleOriginal);
  const openFile=button(t('openFile'),'engineFile',()=>wholeFile(false));
  const revealFile=button(t('revealFile'),'engineReveal',reveal);
  const printPage=button(t('printPage'),'enginePrintPage',printCurrentPage);
  const printFile=button(t('printFile'),'enginePrintFile',()=>wholeFile(true));
  const quick=button(t('previewTranslate'),'engineTranslate',()=>translatePreview());
  const previewPanel=element('section','',{id:'engineTranslation',hidden:true,className:'engine-translation'});
  const translationStatus=element('p','',{role:'status',className:'engine-translation-status'});
  const translatedText=element('div','',{className:'engine-translation-text',dir:'ltr',lang:'ru'});
  const externalTranslate=button(t('googlePreview'),'engineGoogleTranslate',openGooglePreview);
  externalTranslate.hidden=true;
  previewPanel.append(element('h3',t('previewHeading')),translationStatus,translatedText,externalTranslate);
  const ru = button(t('ruScan'), 'engineRussian', async () => {
    const item=current;
    if (!item?.canReadRussian) return;
    ru.disabled=true;
    readerMessage.textContent=t('waiting');readerMessage.hidden=false;
    try {
      const result=await local('russian',{sha256:item.sha256,anchor:item.anchor,language:'rus',revision:item.revision});
      if(current!==item)return;
      clearImage();
      passage.textContent=result.text;
      hint.textContent=t('ruOnly');
      readerMessage.textContent='Tesseract · rus · '+t('confidence')+' '+Math.round(result.quality)+' / 100';
      syncStudy();
    } catch(e) { if(current===item)readerMessage.textContent=describe(e); }
    finally { ru.disabled=false; }
  });
  ru.hidden=true;
  operations.append(study, studyDocument, quick, original, openFile, revealFile, printPage, printFile, ru);
  reader.append(previewPanel);
  const compare = element('details', '', { id: 'engineCompare', hidden: true });
  const versions = element('div', '', { className: 'engine-versions' });
  compare.append(element('summary', t('compare')), element('p', t('compareNote')), versions);
  reader.append(compare);
  function syncStudy() {
    study.disabled = compare.open || !picture.hidden || current?.historical || !current?.text.trim();
    studyDocument.disabled=compare.open||!picture.hidden||!!current?.historical;
    quick.disabled=compare.open||!picture.hidden||!current?.text?.trim();
  }
  let previewOffsets=null;
  quick.onpointerdown=()=>{previewOffsets=selected(passage);};
  quick.onpointercancel=()=>{previewOffsets=null;};
  quick.onmousedown=e=>e.preventDefault();
  compare.ontoggle = () => {
    selection = null;
    syncStudy();
    if (compare.open) compare.scrollIntoView({ block: 'nearest' });
  };
  function showVersions(items) {
    compare.open = false;
    compare.hidden = !Array.isArray(items) || items.length < 2;
    versions.replaceChildren();
    if (compare.hidden) return;
    for (const [index, item] of items.entries()) {
      const card = element('section', '', { className: item.selected ? 'engine-chosen' : '' });
      const name = element('h3', item.model || 'OCR', { dir: 'auto', id: 'engineVersion' + index });
      const choice = element('span', item.selected ? t('selected') : t('alternative'), { className: 'badge' });
      const score = element('small', t('noConfidence'));
      if (Number.isFinite(item.quality) && item.quality >= 0 && item.quality <= 100) {
        score.replaceChildren(t('confidence') + ' ', element('bdi', ratio(Math.round(item.quality * 10) / 10, 100), { dir: 'ltr' }));
      }
      const raw = element('div', item.text || t('blank'), { className: 'engine-raw', dir: 'auto', tabIndex: 0, role: 'region' });
      raw.setAttribute('aria-labelledby', name.id);
      card.append(name, choice, score);
      if (item.status !== 'ok') card.append(element('small', t('uncertain'), { className: 'warn' }));
      card.append(raw);
      versions.append(card);
    }
  }
  const readerMessage = element('p', '', { role: 'status', hidden: true, className: 'warn' });
  reader.append(readerMessage);
  root.append(reader);
  let selection = null;
  study.onpointerdown = () => { selection = selected(passage); };
  study.onpointercancel = () => { selection = null; };
  study.onmousedown = e => e.preventDefault();
  study.onclick = event => {
    const offsets = event.detail && selection ? selection : selected(passage);
    selection = null;
    if (!current || current.historical || compare.open || !active || !token || destroyed) return;
    // Whitelist only the opened text. Comparison evidence never enters a lesson.
    const { documentId, editionId, sha256, text, anchor, endAnchor, physical, printed } = current;
    requestLesson({ lang, ownerId: owner, page: { text, anchor, endAnchor, physical, printed },
      documentId, editionId, sha256, ...offsets });
  };

  function message(text, warning = true) {
    notice.hidden = !text;
    notice.classList.toggle('warn', warning);
    notice.textContent = text || '';
  }
  function clearImage() {
    originalId++;
    if (imageURL) URL.revokeObjectURL(imageURL);
    imageURL = '';
    picture.removeAttribute('src');
    picture.hidden = true;
    passage.hidden = false;
    original.textContent = t('openPageOriginal');
    original.disabled = false;
  }
  function clearReader() {
    readId++;
    if(document.getElementById('documentOrderDialog'))closeWholeDocumentOrder();
    clearImage();
    current = selection = null;
    clearTranslation();
    for(const u of fileUrls)URL.revokeObjectURL(u);fileUrls.clear();
    showVersions(null);
    earlier.hidden = true;
    book.textContent = locator.textContent = passage.textContent = pageSource.textContent = fileInfo.textContent = '';readerMeta.replaceChildren();readerMeta.hidden=true;
    readerMessage.hidden = true;
    if (!document.querySelector('dialog[open]')) document.body.classList.remove('modal-open');
  }
  reader.onclose = clearReader;
  function reset() {
    session++;
    renewing=null;
    revision++;
    clearTimeout(polling);
    for (const request of requests) request.abort();
    if (reader.open) reader.close();
    clearReader();
    checking = requestedSearch = null;
    state = last = null;
    offset = 0;requestedLimit=25;preferredMode='hybrid';field.value='';method.value='hybrid';size.value='25';
    scanBusy = pair.disabled = false;
    query.value = code.value = '';
    hits.replaceChildren();
    resultTitle.textContent = explanation.textContent = model.textContent = summary.textContent = ocrInfo.textContent = '';
    counters.replaceChildren();
    hits.removeAttribute('aria-busy');
    library.hidden = reconnect.hidden = more.hidden = pagination.hidden = bottomPagination.hidden = true;
    message('');
  }
  function activate(value) {
    if(destroyed)return;
    const wasRemote=remoteSelected;remoteSelected=false;remoteButton?.setAttribute('aria-pressed','false');
    if(wasRemote){rememberRemoteSelection(false);stopRemote();}
    if (!wasRemote && panel.dataset.initialized && active === value) return;
    panel.dataset.initialized = '1';
    active = value;
    panel.hidden = !value;
    pc.setAttribute('aria-pressed', String(value));
    browser.setAttribute('aria-pressed', String(!value));
    reset();
    pairing.hidden=!!(token||device);
    onChange(value);
    if(value&&(token||device)){
      message(t('connecting'),false);
      update(true);
    }else if(value)code.focus();
  }
  function later(){
    clearTimeout(polling);
    if(destroyed||!active||!(device||token)||document.hidden)return;
    polling=setTimeout(()=>update(true),delay);
    delay=Math.min(15000,delay*1.55);
  }
  function forgetHere(){
    const stale=device;clearView();
    remember(null);device=null;
    return trust?.remove(stale).catch(()=>{});
  }
  function failure(error,statusFailure=false){
    if(destroyed||!active)return;
    const reason=error.message;
    if(['revoked','account','profile','challenge','pair'].includes(reason))clearView();
    if(reason==='revoked'||(!device&&['account','pair','expired'].includes(reason))){
      reset();forgetHere();pairing.hidden=false;
    }else if((device||token)&&(statusFailure||['offline','profile','expired','account','challenge'].includes(reason))){
      if(reason!=='offline')remember(null);
      if(device)reset();
      reconnect.hidden=false;
      pairing.hidden=true;
      scan.disabled=pause.disabled=true;
      if(reader.open)reader.close();
      if(device||token)later();
    }
    message(device&&['offline','challenge','expired','access','unavailable'].includes(reason)?t('trustedOffline'):describe(error));
  }
  async function unpair(focus){
    clearView();
    const epoch=session;
    disconnect.disabled=another.disabled=true;
    let failed=false;
    try{await local('unpair');}catch{failed=true;}
    if(epoch!==session||destroyed)return;
    reset();
    await forgetHere();
    disconnect.disabled=another.disabled=false;
    pairing.hidden=false;
    if(focus||failed)code.focus();else activate(false);
    if(failed)message(t('offlineForget'));
  }
  pairForm.onsubmit=async event=>{
    event.preventDefault();
    if(pair.disabled||!code.value.trim())return;
    const epoch=session;
    pair.disabled=true;
    message(t('waiting'),false);
    try{
      if(!await verifyOwner()||destroyed||epoch!==session)throw Error('account');
      const registration=await trust?.prepare().catch(()=>null);
      const paired=await post('pair',{code:code.value.trim().toLowerCase(),
        ...(registration?{publicKey:registration.publicKey}:{})});
      if(!valid(paired.token))throw Error('pair');
      if(epoch!==session||destroyed)return;
      clearView();device=await registration?.save(paired).catch(()=>null)||null;pruneViews();
      if(epoch!==session||destroyed)return;
      remember(paired);
      pairing.hidden=true;
      await update(true);
      if(!library.hidden&&epoch===session){
        if(!device){message(t('upgrade'));notice.append(' ',setup.cloneNode(true));}
        if(!reader.open)query.focus();
      }
    }catch(e){if(epoch===session)failure(e);}
    finally{code.value='';pair.disabled=false;}
  };
  function syncMode() {
    semantic.disabled = hybrid.disabled = !state?.model || !(state.embedded > 0) || ['author', 'title'].includes(field.value);
    method.value = hybrid.disabled ? 'lexical' : preferredMode;
  }
  function progressView(data) {
    state = data;
    const running = ['running', 'indexing'].includes(data.state);
    const paused = data.state === 'paused';
    statusText.textContent = t(running ? 'running' : paused ? 'paused' : data.state === 'error' ? 'failed' : 'idle');
    scan.hidden = (data.filesBusy ?? running) || paused;
    pause.hidden = !running && !paused;
    pause.textContent = t(paused ? 'resume' : 'pause');
    pause.disabled = scan.disabled = scanBusy;
    summary.textContent = line(t('documents') + ' ' + count(data.documents), t('pages') + ' ' + count(data.pages),
      data.total > 0 && t('files') + ' ' + ratio(data.done, data.total),
      data.errors > 0 && t('errors') + ' ' + count(data.errors));
    progress.hidden = !(data.filesBusy ?? running) && !paused || data.done===data.total;
    if (data.total > 0) { progress.max = data.total; progress.value = data.done || 0; }
    else progress.removeAttribute('value');
    const semantic = !!data.model && data.embedded > 0;
    syncMode();
    model.textContent = !data.model ? t('noModel') : !semantic ? t('noVectors')
      : line(t('model'), data.model, data.device ? String(data.device).toUpperCase() : '',
        t('embedded') + ' ' + (data.pages ? ratio(data.embedded, data.pages) : count(data.embedded)));
    const ocrName = data.ocrModel || (data.ocrLanguages?.includes('heb_rivok') ? 'Rivok Hebrew 2.2'
      : data.ocrLanguages?.length ? data.ocrLanguages.join(' + ') : '');
    ocrInfo.hidden = !(ocrName || data.ocrPages || data.ocrPending || data.ocrReview);
    ocrInfo.textContent = line(ocrName ? 'OCR · ' + ocrName : t('ocrOff'),
      data.ocrProcessed > 0 && t('ocrProcessed') + ' ' + ratio(data.ocrProcessed,data.ocrProcessed + data.ocrPending),
      data.ocrPending > 0 && t('ocrQueue') + ' ' + count(data.ocrPending),
      data.ocrReview > 0 && t('ocrReview') + ' ' + count(data.ocrReview));
    const info = ['errors', 'duplicates', 'ocrPages', 'ocrRivokPages', 'ocrFastPages', 'ocrProcessed',
      'ocrPending', 'ocrReview', 'embedded', 'neuralPending']
      .filter(k => Number.isFinite(data[k]))
      .map(k => [line(t(k === 'ocrPages' ? 'ocrDone' : k === 'ocrPending' ? 'ocrQueue' : k),
        k === 'ocrFastPages' && data[k] && ocrName.includes('Rivok') && t('retained')), count(data[k])]);
    info.push([t('ocr'), ocrName || t('ocrOff')]);
    counters.replaceChildren(...info.flatMap(([name, value]) => [element('dt', name), element('dd', value)]));
    reconnect.hidden = true;
    library.hidden = false;
  }

  async function update(reload = false) {
    if (destroyed || !active || !(device||token)) return;
    if (checking) return checking;
    const epoch = session;
    clearTimeout(polling);
    if (reload) message(t('waiting'), false);
    checking = (async () => {
      try {
        const data = await local('status');
        if (epoch !== session) return;
        const firstDocs = data.documents > 0 && !state?.documents;
        progressView(data);
        delay=2500;
        if(reload)message('');
        if(pendingLink){
          const link=pendingLink;pendingLink=null;
          await open(link);
        }
        if(reload){
          const saved=getView();
          if(saved){requestedLimit=saved.limit;size.value=String(saved.limit);search(saved,saved.offset);}
          else search();
        }else if(firstDocs&&!query.value&&!hits.children.length)search();
        if (!document.hidden) polling = setTimeout(() => update(), ['running', 'indexing'].includes(data.state) ? 3000 : 15000);
      } catch (e) {
        if (epoch === session) failure(e, true);
      } finally { if (epoch === session) checking = null; }
    })();
    return checking;
  }
  async function control(action) {
    if (scanBusy || !active || !token) return;
    const epoch = session;
    scanBusy = scan.disabled = pause.disabled = true;
    message(t('waiting'), false);
    try {
      await local(action);
      if (epoch !== session) return;
      if (checking) await checking;
      if (epoch !== session) return;
      message('');
      await update();
    } catch (e) { if (epoch === session) failure(e); }
    finally {
      if (epoch === session) {
        scanBusy = false;
        scan.disabled = pause.disabled = !reconnect.hidden;
      }
    }
  }

  function locate(row, showOCR = true) {
    return line(row.physical ? t('physical') + ' ' + row.physical : row.anchor,
      row.endAnchor && '– ' + row.endAnchor, row.printed && t('printed') + ' ' + row.printed, showOCR && row.ocr && 'OCR');
  }
  function card(hit, mode, ordinal) {
    const item = element('article','',{className:'engine-result'});
    const meta=hit.metadata&&typeof hit.metadata==='object'?hit.metadata:{};
    const translated=meta.title_ru||hit.title_ru;
    const description=meta.description_ru||hit.description_ru;
    const mainTitle=(lang==='ru'&&translated)||hit.title||locate(hit);
    const index=element('span',count(ordinal),{className:'engine-result-index'});
    const body=element('div','',{className:'engine-result-body'});
    const title = button(mainTitle, '', () => open(hit), 'open');
    title.dir = 'auto';
    body.append(title);
    if(translated&&hit.title&&translated!==hit.title&&lang==='ru')body.append(element('div',hit.title,{className:'engine-original-title',dir:'auto'}));
    const detail=line((lang==='ru'&&meta.author_ru)||hit.author,meta.year,meta.section,meta.format&&String(meta.format).toUpperCase());
    if(detail)body.append(element('small',detail,{className:'engine-result-meta',dir:'auto'}));
    if(description){
      const preview=description.length>500?description.slice(0,500).replace(/\s+\S*$/u,'')+'…':description;
      const info=element('div','',{className:'engine-about'});info.append(element('p',preview,{dir:'auto'}));
      if(description.length>500){const full=element('details');full.append(element('summary',t('description')),element('p',description,{dir:'auto'}));full.ontoggle=()=>{info.firstElementChild.hidden=full.open;};info.append(full);}
      body.append(info);
    }else if(meta.note_ru){
      body.append(element('p',t('catalogNote')+': '+meta.note_ru,{className:'engine-about',dir:'auto'}));
    }
    if (hit.snippet) body.append(element('p', hit.snippet, { dir: 'auto',className:'engine-snippet' }));
    const reason = ['hybrid','semantic'].includes(mode) && ['hybrid', 'vector'].includes(hit.reason) ? t(hit.reason)
      : hit.reason === 'lexical' ? t('lexical') : '';
    const foot=element('div','',{className:'engine-result-footer'});
    foot.append(element('bdi', line(locate(hit), reason, ['pointed','unpointed'].includes(hit.reading) && t(hit.reading))));
    try{const url=new URL(meta.source_url);if(['https:','http:'].includes(url.protocol)&&!url.username&&!url.password)foot.append(element('a',t('sourceLink'),{href:url.href,target:'_blank',rel:'noopener noreferrer',referrerPolicy:'no-referrer'}));}catch{}
    body.append(foot);item.append(index,body);
    return item;
  }

  async function search(args = {}, pageOffset = 0, adjusted = 0) {
    if (!active || !token || destroyed) return false;
    if (args?.query != null) query.value = String(args.query).slice(0, 180);
    if (['','text','title','author'].includes(args?.field)) field.value = args.field;
    if (['lexical', 'hybrid','semantic'].includes(args?.mode)) preferredMode = args.mode;
    if([25,50].includes(args?.limit)){requestedLimit=args.limit;size.value=String(args.limit);}
    syncMode();
    const request = { query: query.value.trim(), field: field.value, mode: method.value,
      offset: Math.min(10000000,Math.max(0,Number.isSafeInteger(pageOffset)?Math.floor(pageOffset/requestedLimit)*requestedLimit:0)), limit: requestedLimit };
    // Remember only a completed view. A failed/offline search must not be
    // replayed indefinitely when the trusted local connection returns.
    const id = ++revision;
    requestedSearch?.abort();
    requestedSearch = new AbortController();
    hits.setAttribute('aria-busy', 'true');
    more.disabled=previous.disabled=jump.disabled=true;
    pagination.hidden = bottomPagination.hidden = true;
    hits.replaceChildren();
    resultTitle.textContent = t('waiting');
    explanation.textContent = '';
    try {
      const result = await local('search', request, requestedSearch.signal);
      if (id !== revision) return false;
      if (!Array.isArray(result.hits)) throw Error('invalid');
      const rows = result.hits.slice(0, request.limit);
      const total=Number.isSafeInteger(result.total)&&result.total>=0?result.total:null;
      const exact=result.totalExact===true&&total!==null;
      const rankedCount=Number.isSafeInteger(result.matchedPages)&&result.matchedPages>=0?result.matchedPages:null;
      const navigable=exact?total:rankedCount;
      const finalOffset=navigable===null?0:Math.max(0,Math.floor(Math.max(0,navigable-1)/request.limit)*request.limit);
      if(request.offset>0&&((navigable!==null&&request.offset>finalOffset)||(!rows.length&&!result.more))){
        // A changed index may invalidate the saved page. Retry on the last
        // available page, then page 1 if counts change again. Never show an
        // impossible page number or label ranked results as exact totals.
        const next=adjusted>0?0:Math.min(request.offset-request.limit,finalOffset);
        return search({...request,mode:preferredMode},next,adjusted+1);
      }
      offset=request.offset;
      hits.replaceChildren(...rows.map((hit,i)=>card(hit,result.mode,offset+i+1)));
      last = {...request,mode:preferredMode};
      saveView(last);
      const page=Math.floor(offset/request.limit)+1, pageCount=navigable===null?null:Math.max(1,Math.ceil(navigable/request.limit));
      const displayed=rows.length?count(offset+1)+'–'+count(offset+rows.length):'0';
      const ranked=rankedCount!==null&&!exact;
      resultTitle.textContent=exact?line(t(request.query?'results':'documents'),count(total)):
        ranked?line(t('rankedTotal'),count(rankedCount)):line(t(request.query?'results':'documents'),t('unknownTotal'));
      if(!rows.length&&!result.more&&offset===0&&exact&&total===0)resultTitle.textContent=t(request.query||field.value?'none':'empty');
      const modeText=request.query?t(result.mode==='semantic'?'vectorOnly':result.mode==='hybrid'?'neuralResults':'lexicalOnly'):'';
      const matched=Number.isSafeInteger(result.matchedDocuments)?line(t('matchedDocs'),count(result.matchedDocuments)):'';
      const wordCount=result.lexicalTotalExact===true&&Number.isSafeInteger(result.lexicalTotal)?line(t('exactLexical'),count(result.lexicalTotal)):'';
      explanation.textContent=line(t('range')+' '+displayed,matched,wordCount,modeText,ranked&&t('rankedNote'),result.countScope==='partial'&&t('partialNote'),adjusted>0&&t('pageAdjusted'));
      pageIndex.textContent= t('page')+' '+count(page)+(pageCount!==null?' '+t('pageOf')+' '+count(pageCount):'');
      pageJump.value=String(page);pageJump.max=pageCount===null?'':String(pageCount);pageJump.hidden=jump.hidden=pageCount===null||pageCount<2;
      previous.disabled=offset===0;more.disabled=!result.more||!rows.length;more.hidden=false;jump.disabled=false;
      pagination.hidden=bottomPagination.hidden=!(offset||result.more||pageCount>1);
      previousBottom.disabled=previous.disabled;nextBottom.disabled=more.disabled;bottomPageIndex.textContent=pageIndex.textContent;
      if (reconnect.hidden && notice.classList.contains('warn')) message('');
      if (pageOffset) resultTitle.scrollIntoView({block:'start',behavior:'auto'});
      return true;
    } catch (e) {
      if (id === revision) {
        resultTitle.textContent = '';
        pagination.hidden=bottomPagination.hidden=true;
        failure(e);
      }
      return false;
    } finally {
      if (id === revision) hits.removeAttribute('aria-busy');
    }
  }
  form.onsubmit = e => { e.preventDefault(); search(); };
  field.onchange = () => search();
  method.onchange = () => search({ mode: method.value });
  size.onchange=()=>{requestedLimit=Number(size.value)===50?50:25;search();};
  query.onsearch = () => { if (!query.value) search(); };

  async function open(hit) {
    if (destroyed || !token) return false;
    if (!active) activate(true);
    const id = ++readId;
    const { sha256, anchor, start, end, excerptSha256, endAnchor } = hit;
    const page = async at => {
      if (!HASH.test(sha256) || !LOCATOR.test(at)) throw Error('unavailable');
      const params = { sha256, anchor: at };
      if (at === anchor && !excerptSha256 && Number.isSafeInteger(hit.revision) && hit.revision >= 0) {
        params.revision = hit.revision;
      }
      if (at === anchor && excerptSha256 && (!endAnchor || endAnchor === anchor)) {
        if (!HASH.test(excerptSha256) || !Number.isSafeInteger(start) || !Number.isSafeInteger(end)
            || start < 0 || end <= start) throw Error('version');
        Object.assign(params, { start, end, excerptSha256 });
      }
      const data = await local('page', params);
      if (id !== readId || data.anchor !== at || data.sha256 !== sha256 || typeof data.text !== 'string')
        throw Error('version');
      return data;
    };
    message(t('waiting'), false);
    readerMessage.hidden = true;
    try {
      const row = await page(anchor);
      if (endAnchor && endAnchor !== anchor) {
        if (!LOCATOR.test(endAnchor) || row.physical) throw Error('version');
        const seen = new Set([anchor]);
        while (row.next && !seen.has(row.next) && seen.size < 100) {
          const next = await page(row.next);
          seen.add(next.anchor);
          row.text += '\n' + next.text;
          if (row.text.length > 24000) throw Error('version');
          row.endAnchor = next.anchor;
          row.next = next.next;
          if (row.endAnchor === endAnchor) break;
        }
        if (row.endAnchor !== endAnchor) throw Error('version');
      }
      const marked = Number.isInteger(start) && Number.isInteger(end) && start >= 0 && start < end && end <= row.text.length;
      if (excerptSha256 && (!marked || !HASH.test(excerptSha256)
          || await digest(new TextEncoder().encode(row.text.slice(start, end))) !== excerptSha256)) throw Error('version');
      if (id !== readId) return false;
      clearImage();clearTranslation();
      const { revisions, ...opened } = row;
      current = opened;
      selection = null;
      earlier.hidden = !row.historical;
      showVersions(revisions);
      const meta={...(hit.metadata||{}),...(row.metadata||{})},originalTitle=row.title||hit.title||locate(row);
      book.textContent=lang==='ru'&&meta.title_ru?meta.title_ru:originalTitle;
      readerMeta.replaceChildren();
      if(book.textContent!==originalTitle)readerMeta.append(element('div',originalTitle,{className:'engine-original-title',dir:'auto'}));
      const bibliographic=[lang==='ru'&&meta.author_ru||row.author||hit.author,meta.year,meta.section].filter(v=>typeof v==='string'&&v).join(' · ');
      if(bibliographic)readerMeta.append(element('small',bibliographic,{className:'engine-result-meta',dir:'auto'}));
      if(lang==='ru'&&typeof meta.description_ru==='string'&&meta.description_ru)readerMeta.append(element('p',meta.description_ru,{className:'engine-about',dir:'auto'}));
      readerMeta.hidden=!readerMeta.children.length;
      locator.textContent = locate(row, false);
      previousPage.disabled = !row.prev;
      nextPage.disabled = !row.next;
      original.hidden = !(row.canRender || row.physical);
      openFile.hidden=!row.canDownload;revealFile.hidden=!row.canReveal;printFile.hidden=!row.canPrintFile;printPage.hidden=original.hidden;
      studyDocument.hidden=!row.fileName||row.historical;
      fileInfo.hidden=!Number.isFinite(row.fileBytes);
      fileInfo.textContent=fileInfo.hidden?'':line(t('fileSize')+' '+(row.fileBytes/1048576).toLocaleString(lang,{maximumFractionDigits:2})+' MiB',!row.canDownload&&t('fileTooLarge'));
      ru.hidden=!row.canReadRussian;
      syncStudy();
      pageSource.hidden = !row.ocr && row.layer !== 'layout';
      if (row.ocr) {
        const known = Number.isFinite(row.quality) && row.quality >= 0 && row.quality <= 100;
        const retained = row.ocrModel === 'Tesseract Fast' && state?.ocrModel?.includes('Rivok');
        pageSource.replaceChildren(line(row.ocrModel || 'OCR', retained && t('retained'),
          t(known ? 'confidence' : 'noConfidence')));
        if (known) pageSource.append(' ', element('bdi', ratio(Math.round(row.quality * 10) / 10, 100), { dir: 'ltr' }));
      } else pageSource.textContent = row.layer === 'layout' ? t('layout') : '';
      hint.textContent = [row.ocr && t('ocrNotice'), row.text ? t('selection') : t('ocrPending')].filter(Boolean).join(' ');
      if (marked) passage.replaceChildren(row.text.slice(0, start), element('mark', row.text.slice(start, end)), row.text.slice(end));
      else passage.textContent = row.text || t('ocrPending');
      message('');
      if (!reader.open) reader.showModal();
      document.body.classList.add('modal-open');
      paper.scrollTop = 0;
      passage.querySelector('mark')?.scrollIntoView({ block: 'center' });
      return true;
    } catch (e) {
      if (id === readId) {
        message('');
        if (reader.open && !['expired', 'pair', 'account'].includes(e.message)) { readerMessage.textContent = describe(e); readerMessage.hidden = false; }
        else failure(e);
      }
      return false;
    }
  }

  async function toggleOriginal() {
    if (!picture.hidden) { clearImage(); syncStudy(); return; }
    const id = ++originalId;
    readerMessage.hidden = false;
    readerMessage.textContent = t('waiting');
    original.disabled = true;
    try {
      const blob = await local('original', { sha256: current.sha256, anchor: current.anchor });
      if (id !== originalId) return;
      imageURL = URL.createObjectURL(blob);
      picture.src = imageURL;
      await picture.decode();
      if (id !== originalId) return;
      readerMessage.hidden = true;
      passage.hidden = true;
      study.disabled = true;
      picture.hidden = false;
      syncStudy();
      original.textContent = t('backToText');
      paper.scrollTop = 0;
    } catch (e) {
      if (id === originalId) {
        clearImage();
        if (['expired', 'pair', 'account'].includes(e.message)) return failure(e);
        readerMessage.textContent = describe(e);
        readerMessage.hidden = false;
      }
    } finally { if (id === originalId) original.disabled = false; }
  }

  function readerError(error,item) {
    if(current!==item)return;
    if(['expired','pair','account'].includes(error.message)){failure(error);return;}
    readerMessage.hidden=false;readerMessage.textContent=describe(error);
  }
  function safeFileName(name){
    return String(name||'document').replace(/[\\/\p{Cc}\u202a-\u202e\u2066-\u2069]/gu,'_').slice(0,200)||'document';
  }
  async function wholeFile(forPrint) {
    const item=current;
    if(!item?.canDownload||forPrint&&!item.canPrintFile)return;
    // Open a blank, local viewer synchronously under the user's gesture. Do not use a remote PDF viewer.
    const txtCandidate=!forPrint&&typeof item.fileName==='string'&&/\.txt$/i.test(item.fileName)&&(!Number.isFinite(item.fileBytes)||item.fileBytes<=8*1024*1024);
    const popup=(forPrint||item.canPrintFile||txtCandidate)?window.open('','_blank'):null;
    if(popup)popup.opener=null;
    const control=forPrint?printFile:openFile;control.disabled=true;
    readerMessage.hidden=false;readerMessage.textContent=t('waiting');
    try{
      const blob=await local('file',{sha256:item.sha256,anchor:item.anchor,userGesture:true});
      if(current!==item||!reader.open){popup?.close();return;}
      let viewBlob=blob.type==='application/pdf'?blob:null;
      if(popup&&txtCandidate&&blob.type==='application/octet-stream'&&blob.size<=8*1024*1024){
        try{const text=new TextDecoder('utf-8',{fatal:true}).decode(await blob.arrayBuffer());if(!/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u.test(text))viewBlob=blob.slice(0,blob.size,'text/plain;charset=utf-8');}catch{}
      }
      if(current!==item||!reader.open||!active||destroyed||(!popup&&document.hidden)||!await verifyOwner()||current!==item||!reader.open){popup?.close();return;}
      if(popup&&viewBlob&&!popup.closed){
        // A dedicated browser-local tab owns the temporary Blob. Never load HTML.
        const noReferrer=popup.document.createElement('meta');noReferrer.name='referrer';noReferrer.content='no-referrer';popup.document.head.append(noReferrer);
        const url=popup.URL.createObjectURL(viewBlob);popup.location.replace(url);
        if(viewBlob.type==='application/pdf')readerMessage.textContent=t('printViewer');else readerMessage.hidden=true;
        setTimeout(()=>{try{popup.URL.revokeObjectURL(url);}catch{}},60000);
      }else{
        popup?.close();const url=URL.createObjectURL(blob);fileUrls.add(url);const a=element('a','',{href:url,download:safeFileName(item.fileName),hidden:true});
        document.body.append(a);a.click();a.remove();if(forPrint){readerMessage.hidden=false;readerMessage.textContent=t('printDownload');}else readerMessage.hidden=true;
      }
      // Retain the Blob while the reader remains open; revoke after close/sign-out.
    }catch(e){popup?.close();readerError(e,item);}
    finally{control.disabled=false;}
  }
  async function reveal(){
    const item=current;if(!item?.canReveal)return;
    revealFile.disabled=true;readerMessage.hidden=false;readerMessage.textContent=t('waiting');
    try{await local('reveal',{sha256:item.sha256,anchor:item.anchor,userGesture:true});if(current===item)readerMessage.textContent=t('fileOpened');}
    catch(e){readerError(e,item);}finally{revealFile.disabled=false;}
  }
  async function printCurrentPage(){
    const item=current;if(!item||printPage.hidden)return;
    printPage.disabled=true;readerMessage.hidden=false;readerMessage.textContent=t('waiting');
    let url='',sheet;
    try{
      const blob=await local('original',{sha256:item.sha256,anchor:item.anchor});
      if(current!==item||!reader.open)return;
      url=URL.createObjectURL(blob);sheet=element('section','',{id:'enginePrintSheet'});
      const img=element('img','',{src:url,alt:t('openPageOriginal')});sheet.append(img);document.body.append(sheet);
      await img.decode();if(current!==item||!reader.open)return;
      document.body.classList.add('engine-printing');readerMessage.hidden=true;window.print();
    }catch(e){readerError(e,item);}
    finally{sheet?.remove();if(url)URL.revokeObjectURL(url);document.body.classList.remove('engine-printing');printPage.disabled=false;}
  }
  function clearTranslation(){
    previewId++;previewSource='';previewOffsets=null;previewPanel.hidden=true;
    translationStatus.textContent=translatedText.textContent='';externalTranslate.hidden=true;quick.disabled=false;
  }
  async function translatePreview(){
    const item=current;if(!item?.text||compare.open||!picture.hidden)return;
    const selection=previewOffsets||selected(passage);previewOffsets=null;
    const chosen=Number.isInteger(selection.start)&&Number.isInteger(selection.end)?item.text.slice(selection.start,selection.end):item.text;
    clearTranslation();previewPanel.hidden=false;
    if(!/[א-ת]/u.test(chosen)){translationStatus.textContent=t('previewNoText');return;}
    if(chosen.length>24000){translationStatus.textContent=t('previewTooLong');return;}
    previewSource=chosen;const id=previewId;quick.disabled=true;translationStatus.textContent=t('previewLoading');
    let translator;
    try{
      const api=globalThis.Translator;
      if(!api?.availability||!api?.create)throw Error('unsupported');
      const config={sourceLanguage:'he',targetLanguage:'ru'};
      const ready=await api.availability(config);
      if(id!==previewId||current!==item)return;
      if(!['available','downloadable','downloading'].includes(ready))throw Error('unsupported');
      translator=await api.create({...config,monitor(m){m.addEventListener('downloadprogress',e=>{
        if(id===previewId&&current===item)translationStatus.textContent=t('previewLoading')+' '+Math.round(e.loaded*100)+'%';
      });}});
      const output=[];
      let remaining=chosen;
      while(remaining.length){
        if(id!==previewId||current!==item)return;
        let end=Math.min(3000,remaining.length);
        if(end<remaining.length){const boundary=Math.max(remaining.lastIndexOf('\n',end),remaining.lastIndexOf(' ',end));if(boundary>=500)end=boundary+1;if(/[\ud800-\udbff]/.test(remaining.charAt(end-1)))end--;}
        output.push(await translator.translate(remaining.slice(0,end)));remaining=remaining.slice(end);
      }
      if(id!==previewId||current!==item)return;
      translatedText.textContent=output.join('\n');translationStatus.textContent=t('previewPrivacy');
    }catch(e){if(id===previewId&&current===item){translationStatus.textContent=t(e.message==='unsupported'?'previewUnavailable':'previewFailed');externalTranslate.hidden=false;}}
    finally{translator?.destroy?.();if(id===previewId&&current===item)quick.disabled=false;}
  }
  function openGooglePreview(){
    if(!active||!current||!previewSource||previewPanel.hidden||destroyed||!token)return;
    if(previewSource.length>4000){translationStatus.textContent=t('googleLimit');return;}
    // External disclosure is separate and explicit; no automatic network fallback.
    if(!window.confirm(t('googleConsent')))return;
    const url=new URL('https://translate.google.com/');url.searchParams.set('sl','he');url.searchParams.set('tl','ru');url.searchParams.set('op','translate');url.searchParams.set('text',previewSource);
    const a=element('a','',{href:url.href,target:'_blank',rel:'noopener noreferrer',referrerPolicy:'no-referrer',hidden:true});
    document.body.append(a);a.click();a.remove();
  }

  function visibility(){
    clearTimeout(polling);
    if(document.hidden||!active||!(token||device)||destroyed)return;
    if(document.documentElement.classList.contains('locked'))polling=setTimeout(visibility,300);
    else update(!reconnect.hidden);
  }
  trust?.subscribe(async data=>{
    if(destroyed)return;
    if(data?.revoked&&device?.deviceId===data.revoked){
      clearView();reset();device=null;remember(null);pairing.hidden=false;
      if(active)message(t('revoked'));
    }else if(data?.changed){
      const next=await trust.read().catch(()=>null);
      if(!next||destroyed||(next.deviceId===device?.deviceId&&next.profileId===device?.profileId))return;
      clearView();reset();remember(null);device=next;pruneViews();pairing.hidden=true;
      if(active)update(true);
    }
  });
  document.addEventListener('visibilitychange',visibility);
  activate(!restoreRemote&&(!!device||new URLSearchParams(location.search).get('pc')==='1'));
  remoteButton=button(t('remote'),'engineRemote',()=>{
    if(destroyed||remoteSelected)return;activate(false);remoteSelected=true;
    browser.setAttribute('aria-pressed','false');pc.setAttribute('aria-pressed','false');remoteButton.setAttribute('aria-pressed','true');onChange(true);openRemote();
  });remoteButton.setAttribute('aria-pressed','false');switcher.append(remoteButton);if(restoreRemote)remoteButton.onclick();
  return {
    get active() { return active; },
    get paired() { return !!(token||device); },
    open, search,
    destroy({ forget = false } = {}) {
      closeWholeDocumentOrder({all:true});
      if(forget){clearView();pruneViews(null);}
      destroyed = true;
      if(forget)rememberRemoteSelection(false);stopRemote({forget:true,clearView:forget});
      active = false;
      reset();
      document.removeEventListener('visibilitychange', visibility);
      if(forget&&token){
        fetch(LOCAL+'end-session',{method:'POST',mode:'cors',credentials:'omit',cache:'no-store',
          redirect:'error',referrerPolicy:'no-referrer',headers:{'Content-Type':'application/json',Authorization:'Bearer '+token},
          body:JSON.stringify({owner})}).catch(()=>{});
      }
      remember(null);device=null;trust?.close();
      root.replaceChildren();
    }
  };
}
