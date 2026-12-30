import {createDocumentPlan,approveDocumentPlan,prepareDocumentOrder} from './document-plan.mjs';
import {digest} from './catalog.mjs';

const ROOT='/api/me/assistant/document-orders';
const SHA=/^[a-f0-9]{64}$/, UUID=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const ID=/^do_[a-f0-9]{24}$/, HANDLE=/^[A-Za-z0-9_-]{32}$/;
const CAP=256*1024, MAX_PAGES=10000, MAX_PARTS=12000, REMOTE_SEGMENTS=180;
const ACTIVE=new Set(['STAGING','RUNNING','PAUSED']);
const STATES=new Set([...ACTIVE,'COMPLETE','PARTIAL','FAILED','CANCELLED','REVOKED','EXPIRED']);
const REASONS={
 ru:{'needs-ocr':'Требуется OCR','unreadable':'Ненадёжный текст','no-reliable-text':'Нет надёжного текста','verified-blank':'Проверенная пустая страница','non-hebrew':'Нет текста на иврите'},
 en:{'needs-ocr':'OCR required','unreadable':'Unreliable text','no-reliable-text':'No reliable text','verified-blank':'Verified blank page','non-hebrew':'No Hebrew text'},
 he:{'needs-ocr':'נדרש OCR','unreadable':'טקסט לא אמין','no-reliable-text':'אין טקסט אמין','verified-blank':'עמוד ריק מאומת','non-hebrew':'אין טקסט בעברית'}
};
const COPY={
 ru:{title:'Учебное пособие по всему документу',intro:'Сначала проверим весь индексированный документ. До подтверждения его текст не отправляется в облако.',privacy:'Одно подтверждение отправит все подходящие части текста в личные задания LinguistPro. Передаются текст, название и точные ссылки на страницы, но не файл и не локальный путь. Материал не публикуется. Подготовка выполняется в пределах очереди; не закрывайте вкладку до окончания передачи.',gap:'Понимаю: перечисленные пропуски не будут отправлены. Это не полный перевод документа.',confirm:'Заказать весь проверенный текст',pause:'Приостановить',resume:'Продолжить передачу',cancel:'Отменить задание',close:'Закрыть',refresh:'Обновить статус',orders:'Мои задания',scan:'Проверяем страницы:',source:'Источник',pages:'Страниц/фрагментов',parts:'Частей',chars:'Символов к передаче',held:'Удержано символов',gaps:'Исключённые места',none:'Нет подходящего текста на иврите.',ready:'План проверен. Подтвердите отправку.',checking:'Проверяем права и статус задания…',staging:'Передаём проверенные части:',queued:'Все части переданы; агент готовит учебные материалы.',paused:'Передача или допуск новых частей приостановлены. Продолжение только по вашей команде.',complete:'Учебные материалы готовы.',partial:'Материалы готовы частично. Не все исходные места были обработаны.',terminal:'Задание завершено или остановлено. Автоматически заново не создаётся.',failed:'Не удалось подтвердить операцию. Обновите статус; повтор возможен только для того же задания.',account:'Аккаунт или источник изменился. Закройте и откройте документ снова.',sourceChanged:'Исходник или редакция изменилась. Продолжение заблокировано.',cloud:'Разрешите личное облачное хранение в LinguistPro.',empty:'Нет подходящего материала.',id:'Номер задания',received:'Передано',state:'Статус',done:'Готово',total:'Всего',incomplete:'Есть пропуски: не считать полным переводом.',cancelAsk:'Отменить всё задание? Уже готовые материалы не удаляются.',existing:'Найдено существующее задание. Продолжение требует вашего явного действия.',resumeRun:'Возобновить задание',scoped:'Проверки и передача продолжаются только в открытой вкладке.'},
 en:{title:'Whole-document learning order',intro:'First verify every indexed page. No document text is sent to the cloud before confirmation.',privacy:'One confirmation sends all eligible text parts to your private LinguistPro orders. Only text, title and exact page references are sent, not the file or local path. Nothing is published. Keep this tab open while staging; preparation follows the queue limits.',gap:'I understand the listed gaps are excluded. This is not a complete translation of the document.',confirm:'Order all verified text',pause:'Pause',resume:'Continue staging',cancel:'Cancel order',close:'Close',refresh:'Refresh status',orders:'My orders',scan:'Checking pages:',source:'Source',pages:'Pages/fragments',parts:'Parts',chars:'Characters to send',held:'Held characters',gaps:'Excluded locations',none:'No eligible Hebrew text.',ready:'Plan verified. Confirm to send.',checking:'Checking access and order status…',staging:'Staging verified parts:',queued:'All parts staged; your assistant is preparing learning materials.',paused:'Staging or admission paused. Continue only on your instruction.',complete:'Learning materials are ready.',partial:'Materials are partly ready. Not all source locations were processed.',terminal:'Order finished or stopped. It will not be recreated automatically.',failed:'Could not confirm this operation. Refresh status; retry only the same order.',account:'Account or source changed. Close and reopen the document.',sourceChanged:'Source or revision changed. Continuation blocked.',cloud:'Enable private cloud storage in LinguistPro.',empty:'No eligible material.',id:'Order ID',received:'Staged',state:'Status',done:'Ready',total:'Total',incomplete:'Gaps remain: not a complete translation.',cancelAsk:'Cancel the entire order? Completed materials are not deleted.',existing:'Existing order found. Continuing requires an explicit action.',resumeRun:'Resume order',scoped:'Verification and staging continue only while this tab is open.'},
 he:{title:'הזמנת חומר לימוד לכל המסמך',intro:'תחילה נבדוק כל עמוד באינדקס. הטקסט לא יישלח לענן לפני אישור.',privacy:'אישור אחד שולח את כל חלקי הטקסט המתאימים להזמנות האישיות ב-LinguistPro. הטקסט, הכותרת והפניות לעמודים נשלחים, לא הקובץ או הנתיב המקומי. דבר לא יפורסם. השאירו את הלשונית פתוחה במהלך ההעברה.',gap:'הבנתי שהחלקים החסרים לא יישלחו. זה אינו תרגום מלא של המסמך.',confirm:'הזמן את כל הטקסט המאומת',pause:'השהה',resume:'המשך העברה',cancel:'בטל הזמנה',close:'סגור',refresh:'עדכן מצב',orders:'ההזמנות שלי',scan:'בדיקת עמודים:',source:'מקור',pages:'עמודים/קטעים',parts:'חלקים',chars:'תווים לשליחה',held:'תווים שלא יישלחו',gaps:'מקומות שלא ייכללו',none:'אין טקסט מתאים בעברית.',ready:'התוכנית נבדקה. אשרו את השליחה.',checking:'בדיקת הרשאות ומצב…',staging:'העברת חלקים מאומתים:',queued:'כל החלקים הועברו; העוזר מכין חומרי לימוד.',paused:'ההעברה או קליטת החלקים הושהתה. המשך רק לפי בקשתכם.',complete:'חומרי הלימוד מוכנים.',partial:'חומרי הלימוד מוכנים חלקית.',terminal:'ההזמנה הסתיימה או הופסקה. היא לא תיווצר שוב אוטומטית.',failed:'לא ניתן לאמת את הפעולה. עדכנו את המצב ונסו שוב רק את אותה הזמנה.',account:'החשבון או המקור השתנו. פתחו מחדש את המסמך.',sourceChanged:'המקור או גרסת הטקסט השתנו.',cloud:'יש לאפשר אחסון פרטי בענן LinguistPro.',empty:'אין חומר מתאים.',id:'מספר הזמנה',received:'הועברו',state:'מצב',done:'מוכנים',total:'סה״כ',incomplete:'יש חלקים חסרים: אין לראות בכך תרגום מלא.',cancelAsk:'לבטל את כל ההזמנה? חומרים שהושלמו לא יימחקו.',existing:'נמצאה הזמנה קיימת. המשך דורש פעולה מפורשת.',resumeRun:'חדש הזמנה',scoped:'הבדיקה וההעברה ימשיכו רק כל עוד הלשונית פתוחה.'}
};
const node=(tag,text='',attrs={})=>{const n=document.createElement(tag);n.textContent=text;for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));return n;};
const fail=()=>{throw Error('source-changed');};
const number=(n,lang)=>new Intl.NumberFormat(lang).format(n);
function remoteDocumentLimit(info){
 const e=Error('remote-document-limit');e.count=info.count;e.segmentsTotal=info.segmentsTotal;return e;
}
// The ordinary E2E session has an independent operation/time budget. Do not
// imply that a downloaded file has already entered the private study queue.
export function remoteDocumentLimitMessage(lang,e={}){
 const n=Number.isSafeInteger(e.segmentsTotal)?number(e.segmentsTotal,lang):null;
 const pages=Number.isSafeInteger(e.count)?number(e.count,lang):null;
 if(lang==='he')return 'הזמנת לימוד של המסמך המלא מרחוק אינה אפשרית בהיקף זה (עד 180 מקטעי טקסט בסשן).'+(pages?' מספר עמודים/קטעים: '+pages+'.':'')+(n?' מספר מקטעי טקסט: '+n+'.':'')+' שום הזמנה חלקית לא תיחשב כמלאה; אם קיימת הזמנה, היא נשמרה. פתחו את אותו מסמך במחשב כדי להזמין את כל הטקסט המאומת. לחלופין, סגרו חלון זה: אם הכפתור לקבלת המקור המלא זמין, אשרו הורדה מאומתת, שמרו את הקובץ וצרפו אותו בעצמכם ל-Dot או למורה מאושר. הורדה אינה הזמנת לימוד. אם הכפתור אינו זמין, יש לאפשר בנפרד הורדה במחשב (קבצים נתמכים עד 64 MiB בלבד).';
 if(lang==='en')return 'This document is too large for a whole-document remote study order (up to 180 text segments per session).'+(pages?' Pages/fragments: '+pages+'.':'')+(n?' Text segments: '+n+'.':'')+' No partial order will be treated as complete; any existing order is preserved. Open this same document on the PC to order all verified text. Alternatively, close this dialog: if Get complete original is available, confirm the verified download, save the file, then attach it yourself in Dot or an approved tutor. Downloading is not a study order. If unavailable, separately enable whole-file downloads on the PC (supported files up to 64 MiB only).';
 return 'Документ слишком большой для удалённого заказа целиком (до 180 текстовых сегментов за сеанс).'+(pages?' Страниц/фрагментов: '+pages+'.':'')+(n?' Текстовых сегментов: '+n+'.':'')+' Частичный заказ не считается полным; если задание уже существует, оно сохранено. Откройте тот же документ на ПК, чтобы заказать весь проверенный текст. Или закройте это окно: если доступна кнопка «Получить оригинал целиком», подтвердите проверенную загрузку, сохраните файл и самостоятельно прикрепите его в чат с Dot или одобренным ИИ-наставником. Скачивание не создаёт учебное задание. Если кнопка недоступна, отдельно разрешите на ПК скачивание целых файлов (поддерживаемые файлы до 64 МиБ).';
}
const cleanTitle=s=>String(s||'').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/gu,' ').trim().slice(0,100);
const utf8=x=>new TextEncoder().encode(x);
const checkInfo=(info,expected)=>{
 if(!info||info.sourceVerified!==true||!SHA.test(info.sha256||'')||!UUID.test(info.documentId||'')||!UUID.test(info.editionId||'')||
  !Number.isSafeInteger(info.count)||info.count<1||info.count>MAX_PAGES||typeof info.firstAnchor!=='string'||(info.snapshotSha256!==undefined&&!SHA.test(info.snapshotSha256)))fail();
 if(expected&&['sha256','documentId','editionId'].some(k=>expected[k]&&expected[k]!==info[k]))fail();
 return info;
};
const same=(a,b)=>['sha256','documentId','editionId','count','firstAnchor'].every(k=>a[k]===b[k]);

export function localDocumentSource(current,local){
 return {
  async info(signal){return checkInfo(await local('document-info',{sha256:current.sha256},signal),current);},
  async page(info,index,anchor,signal){
   const page=await local('page',{sha256:info.sha256,anchor},signal);
   if(!page||page.anchor!==anchor||page.historical||['sha256','documentId','editionId'].some(k=>page[k]!==info[k]))fail();
   return page;
  },
  async *pages(info,signal,progress){
   let anchor=info.firstAnchor,prev=null;
   for(let i=0;i<info.count;i++){
    if(signal.aborted||!anchor)fail();
    const page=await this.page(info,i,anchor,signal);
    if((page.prev||null)!==prev)fail();prev=anchor;anchor=page.next||null;
    progress(i+1,info.count);yield page;
   }
   if(anchor)fail();
  },close:()=>{}
 };
}
export function remoteDocumentSource(current,request){
 let lease=null,readRequests=0;
 const close=async()=>{const id=lease;lease=null;if(id)try{await request('document_cancel',{documentHandle:id},AbortSignal.timeout(5000));}catch{}};
 return {
  async info(signal){
   await close();
   const info=checkInfo(await request('document_info',{handle:current.handle},signal),current.lessonSource||current);
   if(typeof info.documentHandle!=='string'||!HANDLE.test(info.documentHandle))fail();
   lease=info.documentHandle;readRequests=0;
   if(info.segmentsTotal!==undefined&&(!Number.isSafeInteger(info.segmentsTotal)||info.segmentsTotal<info.count)){await close();fail();}
   if((info.segmentsTotal??info.count)>REMOTE_SEGMENTS){await close();throw remoteDocumentLimit(info);}
   return info;
  },
  async validate(info,signal){
   if(!lease||info.documentHandle!==lease||signal.aborted)fail();
   const valid=checkInfo(await request('document_validate',{documentHandle:lease},signal),info);
   if(valid.documentHandle!==lease||valid.snapshotSha256!==info.snapshotSha256)fail();return valid;
  },
  async page(info,index,anchor,signal){
   if(!lease||info.documentHandle!==lease||signal.aborted)fail();
   if(++readRequests>2*REMOTE_SEGMENTS)throw remoteDocumentLimit(info);
   const first=await request('document_page',{documentHandle:lease,index,segment:0},signal);
   const fixed=['index','n','anchor','revision','sha256','documentId','editionId','physical','printed','needsOcr','unreadable','verifiedBlank','historical','prev','next','totalLength','textSha256','segments'];
   if(!first||first.historical===true||first.index!==index||first.n!==index||first.segment!==0||!Number.isSafeInteger(first.segments)||first.segments<1||first.segments>4096||!Number.isSafeInteger(first.totalLength)||first.totalLength<0||first.totalLength>2*1024*1024||
    !SHA.test(first.textSha256||'')||typeof first.text!=='string'||(anchor&&first.anchor!==anchor)||['sha256','documentId','editionId'].some(k=>first[k]!==info[k]))fail();
   let text=first.text;
   for(let segment=1;segment<first.segments;segment++){
    if(++readRequests>2*REMOTE_SEGMENTS)throw remoteDocumentLimit(info);
    const part=await request('document_page',{documentHandle:lease,index,segment},signal);
    if(!part||part.segment!==segment||fixed.some(k=>part[k]!==first[k])||typeof part.text!=='string')fail();
    text+=part.text;if(text.length>first.totalLength)fail();
   }
   if(text.length!==first.totalLength||!text.isWellFormed()||await digest(utf8(text))!==first.textSha256)fail();
   return {...first,text};
  },
  async *pages(info,signal,progress){for(let i=0;i<info.count;i++){if(signal.aborted)fail();const p=await this.page(info,i,i===0?info.firstAnchor:null,signal);progress(i+1,info.count);yield p;}},
  close
 };
}
let activeClose=null,activeKind=null;
export function closeWholeDocumentOrder({all=false}={}){if(all||activeKind==='document')activeClose?.();}
export function openLocalDocumentOrder({ownerId,lang,current,local,verifyOwner,fetcher}){return openWholeDocumentOrder({ownerId,lang,current,source:localDocumentSource(current,local),verifyOwner,fetcher});}
export function openRemoteDocumentOrder({ownerId,lang,current,request,verifyOwner,fetcher}){return openWholeDocumentOrder({ownerId,lang,current,source:remoteDocumentSource(current,request),verifyOwner,fetcher});}

export function openWholeDocumentOrder({ownerId,lang='ru',current,source,verifyOwner,fetcher=fetch}){
 if(activeClose||!ownerId||!current||typeof verifyOwner!=='function'||!source)return null;
 const t=COPY[lang]||COPY.ru,R=REASONS[lang]||REASONS.ru;
 const dialog=node('dialog','',{id:'documentOrderDialog','aria-labelledby':'documentOrderHeading',dir:lang==='he'?'rtl':'ltr'});
 const title=node('h2',t.title,{id:'documentOrderHeading'}),book=node('h3',String(current.title||''),{dir:'auto'});
 const summary=node('section','',{id:'wholeDocumentSummary'}),gaps=node('details','',{id:'wholeDocumentGaps'});gaps.hidden=true;
 const approval=node('input','',{type:'checkbox',id:'wholeDocumentApproval'}),approvalLabel=node('label',t.privacy,{for:approval.id});
 const gap=node('input','',{type:'checkbox',id:'wholeDocumentAcceptGaps'}),gapLabel=node('label',t.gap,{for:gap.id});gap.hidden=gapLabel.hidden=true;
 const status=node('p',t.scan,{id:'wholeDocumentStatus',role:'status','aria-live':'polite'}),meter=node('progress','',{id:'wholeDocumentProgress',max:1,value:0,'aria-label':t.received});
 const counts=node('p','',{id:'wholeDocumentCounts',dir:'auto'});
 const button=(id,label,fn)=>{const b=node('button',label,{id,type:'button'});b.onclick=fn;return b;};
 const confirm=button('wholeDocumentConfirm',t.confirm,()=>begin());confirm.className='primary';confirm.disabled=true;
 const pause=button('wholeDocumentPause',t.pause,()=>change('pause')),resume=button('wholeDocumentResume',t.resume,()=>resumeOrder()),cancel=button('wholeDocumentCancel',t.cancel,()=>{if(window.confirm(t.cancelAsk))change('cancel');});
 const refresh=button('wholeDocumentRefresh',t.refresh,()=>refreshStatus()),close=button('wholeDocumentClose',t.close,()=>dismiss());
 const orders=node('a',t.orders,{href:'/assistant.html'});pause.hidden=resume.hidden=cancel.hidden=refresh.hidden=true;
 const actions=node('div','',{class:'actions'});actions.append(confirm,pause,resume,cancel,refresh,close,orders);
 const checkRow=node('div','',{class:'row'});checkRow.append(approval,approvalLabel);
 const gapRow=node('div','',{class:'row'});gapRow.append(gap,gapLabel);
 dialog.append(title,book,node('p',t.intro),summary,gaps,checkRow,gapRow,status,meter,counts,actions,node('small',t.scoped));
 document.body.append(dialog);dialog.showModal?.();
 const life=new AbortController();let run=null,work=null,plan=null,info=null,parent=null,approved=null,alive=true,planning=true,changing=false,localPaused=false;
 let closedResolve;const closed=new Promise(resolve=>{closedResolve=resolve;});
 function cleanup(){
  if(!alive)return;alive=false;life.abort();run?.abort();activeClose=null;activeKind=null;
  document.removeEventListener?.('visibilitychange',hide);window.removeEventListener?.('pagehide',hide);
  Promise.resolve(source.close?.()).catch(()=>{});dialog.remove();closedResolve(parent);plan=info=approved=null;
 }
 function dismiss(){if(dialog.open)dialog.close();else cleanup();}
 function hide(event){if(document.hidden||event?.type==='pagehide')dismiss();}
 activeClose=dismiss;activeKind='document';dialog.addEventListener('close',cleanup,{once:true});
 dialog.addEventListener('cancel',()=>cleanup(),{once:true});
 document.addEventListener?.('visibilitychange',hide);window.addEventListener?.('pagehide',hide);
 const check=signal=>{if(!alive||life.signal.aborted||signal?.aborted)throw Error('account');};
 async function owner(signal){check(signal);if(!await verifyOwner())throw Error('account');check(signal);}
 const signalFor=(signal,ms)=>AbortSignal.any([life.signal,...(signal?[signal]:[]),AbortSignal.timeout(ms)]);
 async function api(path,{method='GET',body,signal,beforeRetry}={}){
  const retryable=method==='GET'||method==='POST'&&(/\/(parts|commit)$/.test(path));
  let waited=0,attempts=0;
  for(;;){
   await owner(signal);let csrf;
   if(method!=='GET'){
    const auth=await fetcher('/api/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:signalFor(signal,12000)});
    if(!auth.ok)throw Error('account');const a=await auth.json();if(a.user?.id!==ownerId||typeof a.csrf!=='string'||!a.csrf)throw Error('account');csrf=a.csrf;await owner(signal);
   }
   const r=await fetcher(path,{method,credentials:'same-origin',cache:'no-store',redirect:'error',signal:signalFor(signal,30000),...(body?{headers:{'Content-Type':'application/json','X-LP-CSRF':csrf},body:JSON.stringify(body)}:{})});
   if(r.status===429&&retryable){
    const raw=r.headers.get('Retry-After')||'',seconds=/^\d+$/.test(raw)?Number(raw):raw?Math.max(0,Math.ceil((Date.parse(raw)-Date.now())/1000)):5;
    const delay=Math.max(1,Number.isFinite(seconds)?seconds:5)*1000;
    if(++attempts>6||waited+delay>60000)throw Error('route-rate');
    waited+=delay;
    status.textContent=lang==='ru'?'Пауза по лимиту сервера. Продолжим то же задание через '+number(delay/1000,lang)+' сек.':lang==='he'?'השהיה עקב מגבלת השרת. אותה הזמנה תימשך בעוד '+number(delay/1000,lang)+' שניות.':'Server rate limit. Continuing this same order in '+number(delay/1000,lang)+' s.';
    const waitSignal=AbortSignal.any([life.signal,...(signal?[signal]:[])]);
    await new Promise((resolve,reject)=>{
     if(waitSignal.aborted){reject(Error('account'));return;}
     const done=()=>{clearTimeout(timer);waitSignal.removeEventListener('abort',aborted);resolve();};
     const aborted=()=>{clearTimeout(timer);waitSignal.removeEventListener('abort',aborted);reject(Error('account'));};
     const timer=setTimeout(done,delay);waitSignal.addEventListener('abort',aborted,{once:true});
    });
    await owner(signal);if(beforeRetry)await beforeRetry(signal);continue;
   }
   if(r.status===401||r.status===403)throw Error('account');const v=await r.json();
   if(!r.ok||v?.ok!==true){if(/^CLOUD_/.test(v?.error||''))throw Error('cloud');throw Error('offline');}
   await owner(signal);return v;
  }
 }
 function error(e){if(!alive)return;status.textContent=['source-changed','invalid-source','stale-plan','incomplete-source','invalid-anchor','anchor-order','invalid-physical','invalid-printed'].includes(e?.message)?t.sourceChanged:e?.message==='account'?t.account:e?.message==='cloud'?t.cloud:e?.message==='route-rate'?(lang==='ru'?'Лимит сервера сохраняется. Обновите статус и продолжите то же задание.':lang==='he'?'מגבלת השרת עדיין בתוקף. עדכנו מצב והמשיכו את אותה הזמנה.':'Server rate limit persists. Refresh status and resume this same order.'):e?.message==='remote-document-limit'?remoteDocumentLimitMessage(lang,e):t.failed;}
 function updateControls(){
  if(!alive)return;
  const running=!!work||changing||planning;
  confirm.hidden=!!parent;confirm.disabled=running||!plan?.chunks.length||!approval.checked||(!gap.hidden&&!gap.checked);
  checkRow.hidden=!!parent;gapRow.hidden=!!parent||gap.hidden;
  pause.hidden=!parent||!(parent.status==='RUNNING'||parent.status==='STAGING'&&!!work);
  resume.hidden=!parent||!['STAGING','PAUSED'].includes(parent.status);
  cancel.hidden=!parent||!ACTIVE.has(parent.status);refresh.hidden=!parent;
  pause.disabled=changing||planning;resume.disabled=running;cancel.disabled=changing||planning;refresh.disabled=running;
  resume.textContent=parent?.received===parent?.partsTotal?t.resumeRun:t.resume;
 }
 approval.onchange=gap.onchange=updateControls;
 function apply(v){
  if(!v||!ID.test(v.id||'')||v.planId!==plan?.planId||!STATES.has(v.status)||!Number.isSafeInteger(v.received)||v.received<0||!Number.isSafeInteger(v.partsTotal)||v.partsTotal!==plan.chunks.length||v.received>v.partsTotal||(parent&&parent.id!==v.id))throw Error('offline');
  parent=v;const ready=(v.counts?.READY||0)+(v.counts?.RECEIVED||0);
  counts.textContent=[t.id+': '+v.id,t.state+': '+v.status,t.received+': '+number(v.received,lang)+' / '+number(v.partsTotal,lang),t.done+': '+number(ready,lang)].join(' · ');
  meter.max=Math.max(1,v.partsTotal);meter.value=v.received;
  status.textContent=v.status==='STAGING'&&localPaused?t.paused:v.status==='STAGING'?t.staging+' '+number(v.received,lang)+' / '+number(v.partsTotal,lang):v.status==='PAUSED'?t.paused:v.status==='RUNNING'?t.queued:v.status==='COMPLETE'? (plan.gaps.some(g=>g.reason!=='verified-blank')?t.partial:t.complete):v.status==='PARTIAL'?t.partial:t.terminal;
  updateControls();return v;
 }
 async function receipts(signal){
  const set=new Set();let cursor=0,visited=0;
  while(cursor!==null){
   if(++visited>Math.ceil(MAX_PARTS/100)+2)throw Error('offline');
   const v=apply(await api(ROOT+'/'+encodeURIComponent(parent.id)+'?cursor='+cursor+'&limit=500',{signal}));
   if(!Array.isArray(v.receipts))throw Error('offline');
   for(const part of v.receipts){
    if(!plan.chunks.some(x=>x.id===part.chunkId))throw Error('offline');
    if(part.status==='STAGED')set.add(part.chunkId);
   }
   if(v.nextCursor!==null&&(!Number.isSafeInteger(v.nextCursor)||v.nextCursor<=cursor))throw Error('offline');
   cursor=v.nextCursor;
  }
  return set;
 }
 async function refreshStatus(){
  if(!parent||work||changing)return;changing=true;updateControls();
  try{apply(await api(ROOT+'/'+encodeURIComponent(parent.id)+'?cursor=0&limit=100'));}catch(e){error(e);}finally{changing=false;updateControls();}
 }
 async function revalidate(signal){
  await owner(signal);
  const now=info.snapshotSha256!==undefined&&typeof source.validate==='function'?await source.validate(info,signal):await source.info(signal);
  if(!same(now,info))fail();
  if(info.snapshotSha256!==undefined){
   if(now.snapshotSha256!==info.snapshotSha256)fail();
  }else{
   // Compatibility for an older local client without an indexed-revision
   // fingerprint: check *all* pages, including staged and excluded OCR gaps.
   // Never assume unchanged original SHA means unchanged OCR revision.
   const checkPlan=await createDocumentPlan({ownerId,documentId:now.documentId,editionId:now.editionId,sha256:now.sha256,title:plan.title,count:now.count,pages:source.pages(now,signal,(n,total)=>{check(signal);status.textContent=t.scan+' '+number(n,lang)+' / '+number(total,lang);})});
   if(checkPlan.planId!==plan.planId)fail();
  }
  return now;
 }
 async function stage(signal){
  await owner(signal);
  const staged=await receipts(signal);
  if(parent.status!=='STAGING')return;
  // The exact verified original and current revision are checked again before
  // releasing any text. Resume uses the same signed plan, never re-creates it.
  const now=await revalidate(signal);
  let batch=[],last=null,lastPage=null;
  async function flush(){
   if(!batch.length)return;
   check(signal);await owner(signal);
   const v=await api(ROOT+'/'+encodeURIComponent(parent.id)+'/parts',{method:'POST',body:{parts:batch},signal,beforeRetry:revalidate});
   batch=[];apply(v);if(parent.status!=='STAGING')throw Error('offline');
  }
  for(const chunk of plan.chunks){
   check(signal);if(staged.has(chunk.id))continue;
   if(last!==chunk.index){lastPage=await source.page(now,chunk.index,chunk.anchor,signal);last=chunk.index;}
   const body=await prepareDocumentOrder(plan,approved,{ownerId,chunkId:chunk.id,page:lastPage,verifiedSha256:now.sha256});
   const part={chunkId:chunk.id,text:body.text};
   if(utf8(JSON.stringify({parts:[...batch,part]})).length>CAP||batch.length>=4)await flush();
   if(utf8(JSON.stringify({parts:[part]})).length>CAP)throw Error('offline');
   batch.push(part);
  }
  lastPage=null;await flush();
  if(parent.received!==parent.partsTotal){await receipts(signal);if(parent.received!==parent.partsTotal)throw Error('offline');}
  await revalidate(signal);await owner(signal);
  apply(await api(ROOT+'/'+encodeURIComponent(parent.id)+'/commit',{method:'POST',body:{planId:plan.planId},signal,beforeRetry:revalidate}));
  await source.close?.();
 }
 async function launch(action){
  if(work||changing||planning||!plan||!alive)return;
  localPaused=false;run=new AbortController();const signal=run.signal;
  work=(async()=>{try{await action(signal);if(parent?.status==='STAGING')await stage(signal);}catch(e){if(!signal.aborted)error(e);}finally{if(run?.signal===signal){run=null;work=null;updateControls();}}})();
  updateControls();await work;
 }
 function begin(){
  if(!approval.checked||(!gap.hidden&&!gap.checked))return;
  return launch(async signal=>{
   approved=await approveDocumentPlan(plan,{ownerId,planId:plan.planId,confirmed:true,acceptGaps:gap.checked});
   apply(await api(ROOT,{method:'POST',body:{plan,confirmed:true,acceptGaps:gap.checked,privateLesson:true},signal}));
  });
 }
 function resumeOrder(){
  if(!parent||!['PAUSED','STAGING'].includes(parent.status))return;
  return launch(async signal=>{
   // A server parent is prior explicit consent for this exact manifest. A
   // separate user click is still mandatory to resume or retry interrupted staging.
   approved=await approveDocumentPlan(plan,{ownerId,planId:parent.planId,confirmed:true,acceptGaps:true});
   if(parent.status==='PAUSED')apply(await api(ROOT+'/'+encodeURIComponent(parent.id)+'/resume',{method:'POST',body:{planId:plan.planId},signal}));
  });
 }
 async function change(action){
  if(!parent||changing||!ACTIVE.has(parent.status))return;
  changing=true;run?.abort();updateControls();
  try{if(work)await work;if(action==='pause'&&parent.status==='STAGING'){localPaused=true;status.textContent=t.paused;}else apply(await api(ROOT+'/'+encodeURIComponent(parent.id)+'/'+action,{method:'POST',body:{planId:plan.planId}}));}catch(e){error(e);}finally{changing=false;updateControls();}
 }
 (async()=>{
  try{
   await owner(life.signal);info=await source.info(life.signal);
   const progress=(n,total)=>{check(life.signal);status.textContent=t.scan+' '+number(n,lang)+' / '+number(total,lang);meter.max=total;meter.value=n;};
   plan=await createDocumentPlan({ownerId,documentId:info.documentId,editionId:info.editionId,sha256:info.sha256,title:cleanTitle(current.title)||t.title,count:info.count,pages:source.pages(info,life.signal,progress)});
   if(plan.chunks.length>MAX_PARTS)throw Error('source-changed');
   await owner(life.signal);
   summary.replaceChildren(node('p',[t.pages+': '+number(plan.count,lang),t.parts+': '+number(plan.chunks.length,lang),t.chars+': '+number(plan.coverage.plannedChars,lang),t.held+': '+number(plan.coverage.heldChars,lang)].join(' · ')),node('small',t.source+': '+plan.sha256,{dir:'ltr'}));
   gaps.hidden=!plan.gaps.length;if(plan.gaps.length)gaps.replaceChildren(node('summary',t.gaps+' ('+number(plan.gaps.length,lang)+')'),node('pre',plan.gaps.map(g=>g.anchor+' · '+g.start+'–'+g.end+' · '+(R[g.reason]||g.reason)).join('\n'),{dir:'auto',tabindex:0}));
   gap.hidden=gapLabel.hidden=!plan.gaps.some(g=>g.reason!=='verified-blank');
   status.textContent=plan.chunks.length?(gap.hidden?t.ready:t.incomplete):t.none;meter.max=1;meter.value=0;
   // Read existing private parent list only; never send any source text until
   // the whole-document confirmation or a prior confirmed parent is resumed.
   const list=await api(ROOT);
   const existing=(list.orders||list.documentOrders||list.items||[]).find(v=>v.planId===plan.planId);
   if(existing){apply(existing);if(parent.status==='STAGING'||parent.status==='PAUSED')status.textContent=t.existing;}
  }catch(e){error(e);}finally{planning=false;updateControls();}
 })();
 return closed;
}

export function documentOrdersLabel(lang='ru'){return lang==='he'?'הזמנות המסמכים שלי':lang==='en'?'My document orders':'Мои заказы документов';}

// This overview only reads owner-scoped parent metadata and controls already
// confirmed orders. It works without the PC and never reads/sends any source.
export function openWholeDocumentOrdersOverview({ownerId,lang='ru',verifyOwner,fetcher=fetch}){
 if(activeClose||!ownerId||typeof verifyOwner!=='function')return null;
 const t=COPY[lang]||COPY.ru,dialog=node('dialog','',{id:'documentOrdersOverview',dir:lang==='he'?'rtl':'ltr','aria-labelledby':'documentOrdersOverviewHeading'});
 const status=node('p',t.checking,{role:'status','aria-live':'polite',id:'documentOrdersOverviewStatus'}),list=node('section','',{id:'documentOrdersOverviewList'});
 const refresh=node('button',t.refresh,{type:'button',id:'documentOrdersOverviewRefresh'}),close=node('button',t.close,{type:'button',id:'documentOrdersOverviewClose'});
 const controls=node('div','',{class:'actions'});controls.append(refresh,close);dialog.append(node('h2',documentOrdersLabel(lang),{id:'documentOrdersOverviewHeading'}),status,list,controls);
 document.body.append(dialog);dialog.showModal?.();
 const ctrl=new AbortController();let alive=true,busy=false,resolveClosed;
 const closed=new Promise(resolve=>{resolveClosed=resolve;});
 const cleanup=()=>{if(!alive)return;alive=false;ctrl.abort();activeClose=null;activeKind=null;document.removeEventListener?.('visibilitychange',hide);window.removeEventListener?.('pagehide',hide);dialog.remove();resolveClosed();};
 const dismiss=()=>{if(dialog.open)dialog.close();else cleanup();};
 function hide(event){if(document.hidden||event?.type==='pagehide')dismiss();}
 activeClose=dismiss;activeKind='overview';dialog.addEventListener('close',cleanup,{once:true});document.addEventListener?.('visibilitychange',hide);window.addEventListener?.('pagehide',hide);close.onclick=dismiss;
 async function own(){if(!alive||!await verifyOwner()||ctrl.signal.aborted)throw Error('account');}
 async function call(path,body){
  await own();const signal=AbortSignal.any([ctrl.signal,AbortSignal.timeout(15000)]);
  let headers;
  if(body){const a=await fetcher('/api/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error',signal});const v=await a.json();if(!a.ok||v?.user?.id!==ownerId||!v.csrf)throw Error('account');headers={'Content-Type':'application/json','X-LP-CSRF':v.csrf};await own();}
  const r=await fetcher(path,{method:body?'POST':'GET',credentials:'same-origin',cache:'no-store',redirect:'error',signal,...(body?{headers,body:JSON.stringify(body)}:{})});
  const v=await r.json();if(!r.ok||v?.ok!==true)throw Error(r.status===401||r.status===403?'account':'offline');await own();return v;
 }
 async function act(parent,action){
  if(busy)return;if(action==='cancel'&&!window.confirm(t.cancelAsk))return;
  busy=true;refresh.disabled=true;status.textContent=t.checking;
  try{await call(ROOT+'/'+encodeURIComponent(parent.id)+'/'+action,{planId:parent.planId});await load(true);}
  catch(e){if(alive)status.textContent=e.message==='account'?t.account:t.failed;}
  finally{busy=false;if(alive)refresh.disabled=false;}
 }
 function draw(parents){
  list.replaceChildren();
  for(const v of parents){
   if(!v||!ID.test(v.id||'')||!SHA.test(v.planId||'')||!STATES.has(v.status)||!Number.isSafeInteger(v.received)||!Number.isSafeInteger(v.partsTotal)||v.received<0||v.received>v.partsTotal)continue;
   const row=node('article','',{class:'engine-result'}),body=node('div','',{class:'engine-result-body'});row.append(body);
   body.append(node('h3',String(v.title||''),{dir:'auto'}),node('small',[t.id+': '+v.id,t.state+': '+v.status,t.received+': '+number(v.received,lang)+' / '+number(v.partsTotal,lang),t.done+': '+number((v.counts?.READY||0)+(v.counts?.RECEIVED||0),lang)].join(' · '),{dir:'auto'}));
   const note=v.status==='STAGING'?(lang==='ru'?'Чтобы продолжить передачу, откройте этот же документ.':lang==='he'?'כדי להמשיך בהעברה, פתחו את אותו מסמך.':'Open this same document to continue staging.'):v.status==='RUNNING'?t.queued:v.status==='PAUSED'?t.paused:v.status==='COMPLETE'?t.complete:v.status==='PARTIAL'?t.partial:t.terminal;
   body.append(node('p',note));const actions=node('div','',{class:'actions'});
   for(const [action,label,show] of [['pause',t.pause,v.status==='RUNNING'],['resume',t.resumeRun,v.status==='PAUSED'],['cancel',t.cancel,ACTIVE.has(v.status)]])if(show){const b=node('button',label,{type:'button'});b.onclick=()=>act(v,action);actions.append(b);}
   body.append(actions);list.append(row);
  }
  status.textContent=list.children.length?'':t.empty;
 }
 async function load(internal=false){if(busy&&!internal)return;busy=true;refresh.disabled=true;status.textContent=t.checking;try{const v=await call(ROOT);if(!Array.isArray(v.orders))throw Error('offline');draw(v.orders);}catch(e){if(alive){list.replaceChildren();status.textContent=e.message==='account'?t.account:t.failed;}}finally{if(!internal){busy=false;if(alive)refresh.disabled=false;}}}
 refresh.onclick=()=>load();load();return closed;
}
