// Permission boundary: the local connector is opt-in. No discovery probe, path,
// file or token is sent to the website. Cloud lessons use a separate confirmation.
import { devices } from './trust.mjs';
import { translator } from './strings.mjs';
import { requestLesson } from './lesson.mjs';
import { digest } from './catalog.mjs';

const LOCAL = 'http://127.0.0.1:47839/v1/';
const HASH = /^[0-9a-f]{64}$/;
const LOCATOR = /^(pdf|txt|html|docx|epub)(:\d{1,10}){1,3}$/;
const copy = `scope|Где искать|Search in|מיקום החיפוש
browser|В браузере|Browser|בדפדפן
pc|На этом ПК|This PC|במחשב הזה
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
compareNote|Оба варианта получены автоматически. Баллы разных моделей не показывают, какой текст точнее. Сверьте его с оригиналом. Для урока закройте сравнение.|Both versions are unverified machine readings. Confidence scores across models cannot tell you which is more accurate. Check the original. Close the comparison to start a lesson.|שני הנוסחים הופקו אוטומטית ולא אומתו. ציוני הביטחון של מודלים שונים אינם קובעים איזה נוסח מדויק יותר. בדקו מול המקור. כדי להתחיל שיעור סגרו את ההשוואה.`;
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
    invalid: 'invalid', busy: 'busy', offline: 'notRunning', expired: 'expired'
  };
  const describe = e => t(Object.hasOwn(errorText, e.message) ? errorText[e.message] : 'badRequest');
  const mobile = navigator.userAgentData?.mobile || /Android|iPhone|iPad|iPod/i.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (mobile) {
    root.append(element('p', t('mobile'), { className: 'engine-mobile' }));
    return { paired: false, active: false, open: async () => false, search: async () => false,
      destroy: () => root.replaceChildren() };
  }

  // Erase the tab-only credential left by 3.11.1141 without reading it.
  try { sessionStorage.removeItem('lp:knowledge:engine:v1:'+owner); } catch {}
  let active=false,destroyed=false,token='',polling,session=0,revision=0;
  let state=null,current=null,imageURL='',last=null,offset=0,readId=0;
  let preferredMode='hybrid',requestedSearch,scanBusy=false,checking,originalId=0;
  let trust=null,device=null,expiring=0,renewing=null,delay=2500;
  const requests=new Set();
  const valid=value=>typeof value==='string'&&/^[A-Za-z0-9._~+/=-]{16,2048}$/.test(value);
  try{
    trust=await devices(owner);
    device=await trust.read();
  }catch{ /* Storage can be unavailable in a private browsing window. */ }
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
    const timeout=action==='russian'?120000:['search','original','page'].includes(action)?35000:9000;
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
      const data=await response.json().catch(()=>({}));
      if(epoch!==session||destroyed)throw Error('expired');
      if(response.status===401){
        if(action==='pair')throw Error('pair');
        if(['challenge','reconnect'].includes(action))throw Error(data.error||'challenge');
        throw Error(data.error==='revoked'?'revoked':'expired');
      }
      if(!response.ok||data?.ok!==true)throw Error(data?.error||(response.status===403?'access':'offline'));
      if(action==='original')throw Error('invalid');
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
  const switcher = label(section(root, 'engine-tabs'), t('scope'));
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
  filters.append(field, method);
  const resultTitle = element('h2', '', { id: 'engineResultTitle', role: 'status' });
  const explanation = element('small', '', { id: 'engineExplain' });
  const hits = element('div', '', { id: 'engineHits' });
  const more = button(t('more'), 'engineMore', () => search(last, true));
  library.append(form, resultTitle, explanation, hits, more);

  const reader = element('dialog', '', { id: 'engineReader' });
  reader.setAttribute('aria-labelledby', 'engineBook');
  const book = element('h2', '', { id: 'engineBook', dir: 'auto' });
  const heading = section(reader, 'row');
  heading.append(book, button(t('close'), 'engineClose', () => reader.close()));
  const change = section(reader, 'engine-line');
  const previousPage = button(t('prev'), 'enginePrev', () => open({ sha256: current.sha256, anchor: current.prev }));
  const locator = element('bdi', '', { id: 'engineLocator' });
  const nextPage = button(t('next'), 'engineNext', () => open({ sha256: current.sha256, anchor: current.next }));
  change.append(previousPage, locator, nextPage);
  const pageSource = element('small', '', { id: 'enginePageSource', hidden: true });
  const earlier = element('p', t('earlier'), { id: 'engineEarlier', hidden: true, className: 'warn' });
  earlier.append(' ', button(t('latest'), 'engineLatest',
    () => open({ sha256: current.sha256, anchor: current.anchor })));
  reader.append(earlier, pageSource);
  const paper = section(reader, 'engine-paper');
  paper.tabIndex = 0;
  const passage = element('div', '', { id: 'enginePassage', dir: 'auto' });
  const picture = element('img', '', { id: 'engineImage', alt: t('preview'), hidden: true });
  paper.append(passage, picture);
  const hint = element('small');
  reader.append(hint);
  const operations = section(reader, 'actions');
  const study = button(t('study'), 'engineStudy', null, 'primary');
  const original = button(t('original'), 'engineOriginal', toggleOriginal);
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
  operations.append(study, original,ru);
  const compare = element('details', '', { id: 'engineCompare', hidden: true });
  const versions = element('div', '', { className: 'engine-versions' });
  compare.append(element('summary', t('compare')), element('p', t('compareNote')), versions);
  reader.append(compare);
  function syncStudy() {
    study.disabled = compare.open || !picture.hidden || current?.historical || !current?.text.trim();
  }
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
    original.textContent = t('original');
    original.disabled = false;
  }
  function clearReader() {
    readId++;
    clearImage();
    current = selection = null;
    showVersions(null);
    earlier.hidden = true;
    book.textContent = locator.textContent = passage.textContent = pageSource.textContent = '';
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
    offset = 0;
    scanBusy = pair.disabled = false;
    query.value = code.value = '';
    hits.replaceChildren();
    resultTitle.textContent = explanation.textContent = model.textContent = summary.textContent = ocrInfo.textContent = '';
    counters.replaceChildren();
    hits.removeAttribute('aria-busy');
    library.hidden = reconnect.hidden = more.hidden = true;
    message('');
  }
  function activate(value) {
    if (destroyed || (panel.dataset.initialized && active === value)) return;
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
    const stale=device;
    remember(null);device=null;
    return trust?.remove(stale).catch(()=>{});
  }
  function failure(error,statusFailure=false){
    if(destroyed||!active)return;
    const reason=error.message;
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
      device=await registration?.save(paired).catch(()=>null)||null;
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
        if (reload || firstDocs && !query.value && !hits.children.length) search();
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
  function card(hit, mode) {
    const item = element('article');
    const title = button(hit.title || locate(hit), '', () => open(hit), 'open');
    title.dir = 'auto';
    item.append(title);
    if (hit.author) item.append(element('small', hit.author, { dir: 'auto' }));
    if (hit.snippet) item.append(element('p', hit.snippet, { dir: 'auto' }));
    const reason = ['hybrid','semantic'].includes(mode) && ['hybrid', 'vector'].includes(hit.reason) ? t(hit.reason)
      : hit.reason === 'lexical' ? t('lexical') : '';
    item.append(element('bdi', line(locate(hit), reason, ['pointed','unpointed'].includes(hit.reading) && t(hit.reading))));
    return item;
  }

  async function search(args = {}, append = false) {
    if (!active || !token || destroyed) return false;
    if (args?.query != null) query.value = String(args.query).slice(0, 180);
    if (args?.field != null) field.value = args.field;
    if (['lexical', 'hybrid','semantic'].includes(args?.mode)) preferredMode = args.mode;
    syncMode();
    const request = { query: query.value.trim(), field: field.value, mode: method.value,
      offset: append ? offset : 0, limit: 30 };
    const id = ++revision;
    requestedSearch?.abort();
    requestedSearch = new AbortController();
    hits.setAttribute('aria-busy', 'true');
    more.hidden = true;
    if (!append) { hits.replaceChildren(); offset = 0; }
    resultTitle.textContent = t('waiting');
    explanation.textContent = '';
    try {
      const result = await local('search', request, requestedSearch.signal);
      if (id !== revision) return false;
      if (!Array.isArray(result.hits)) throw Error('invalid');
      const rows = result.hits.slice(0, request.limit);
      const first = hits.children.length;
      hits.append(...rows.map(hit => card(hit, result.mode)));
      offset += rows.length;
      last = request;
      more.hidden = !result.more || !rows.length;
      resultTitle.textContent = offset ? line(t(request.query ? 'results' : 'documents'), count(offset) + (result.more ? '+' : ''))
        : t(request.query || field.value ? 'none' : 'empty');
      explanation.textContent = request.query ? t(result.mode === 'semantic' ? 'vectorOnly' : result.mode === 'hybrid' ? 'neuralResults' : 'lexicalOnly') : '';
      if (reconnect.hidden && notice.classList.contains('warn')) message('');
      if (append) hits.children[first]?.querySelector('button')?.focus();
      return true;
    } catch (e) {
      if (id === revision) {
        resultTitle.textContent = '';
        if (append) more.hidden = false;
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
      clearImage();
      const { revisions, ...opened } = row;
      current = opened;
      selection = null;
      earlier.hidden = !row.historical;
      showVersions(revisions);
      book.textContent = row.title || hit.title || locate(row);
      locator.textContent = locate(row, false);
      previousPage.disabled = !row.prev;
      nextPage.disabled = !row.next;
      original.hidden = !(row.canRender || row.physical);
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

  function visibility(){
    clearTimeout(polling);
    if(document.hidden||!active||!(token||device)||destroyed)return;
    if(document.documentElement.classList.contains('locked'))polling=setTimeout(visibility,300);
    else update(!reconnect.hidden);
  }
  trust?.subscribe(async data=>{
    if(destroyed)return;
    if(data?.revoked&&device?.deviceId===data.revoked){
      reset();device=null;remember(null);pairing.hidden=false;
      if(active)message(t('revoked'));
    }else if(data?.changed){
      const next=await trust.read().catch(()=>null);
      if(!next||destroyed||next.deviceId===device?.deviceId)return;
      reset();remember(null);device=next;pairing.hidden=true;
      if(active)update(true);
    }
  });
  document.addEventListener('visibilitychange',visibility);
  activate(!!device||new URLSearchParams(location.search).get('pc')==='1');
  return {
    get active() { return active; },
    get paired() { return !!(token||device); },
    open, search,
    destroy({ forget = false } = {}) {
      destroyed = true;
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
