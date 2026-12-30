import {createDocumentPlan,approveDocumentPlan,documentProgress,nextDocumentBatch,
  prepareDocumentOrder,recordDocumentReceipt} from './document-plan.mjs';

const translations={
 ru:{
  title:'Личный учебный материал · весь документ',intro:'Локальный план включает все проиндексированные страницы или абзацы исходного файла, в их порядке. Подготовка плана ничего не отправляет помощнику.',privacy:'После подтверждения можно отправлять части по одной. В облако попадут только показанный текст, название и точная привязка к источнику; оригинал и путь остаются на устройстве. Публикации не будет.',
  close:'Закрыть',plan:'Проверяем исходный файл и составляем план…',scanning:'Планируем локально',source:'SHA-256 оригинала',anchors:'Страниц/абзацев',chunks:'Частей для поручений',chars:'Знаков в плане',held:'Знаков вне поручений',gaps:'Непередаваемые места (проверьте перед продолжением)',none:'Нет подходящего текста на иврите.',unreadable:'Текст не прочитан',ocr:'Нужна проверка OCR',blank:'Подтверждённая пустая страница',nonhebrew:'Нет иврита',approve:'Подтверждаю объём и личную обработку',acceptGaps:'Понимаю, что перечисленные пропуски не будут переданы. Это не полный учебный перевод книги.',continue:'Перейти к частям',preview:'Показать следующую часть',retry:'Показать неопределённую часть повторно',send:'Отправить только эту часть',back:'Назад к плану',refresh:'Обновить статусы',orders:'Мои поручения',capacity:'Открытые поручения в недавнем списке (сервер проверит точный лимит 20)',pending:'Не отправлено',open:'В работе/очереди',ready:'Готово',failed:'Не завершено',uncertain:'Отправка не подтверждена; повторить можно только ту же часть',done:'Все переданные части учтены. Это отдельные личные уроки, не объединённая книга.',noPending:'Нет новых частей. Проверьте ожидающие и незавершённые в «Моих поручениях».',stored:'Прогресс сохранён локально. При повторном открытии одинакового плана он восстановится.',checking:'Проверяем аккаунт и подлинность исходника…',cloud:'Включите личную облачную копию текстов.',full:'Достигнут лимит открытых поручений. Завершите одно из них и обновите статусы.',account:'Аккаунт или подключение сменилось. Откройте библиотеку заново.',changed:'Исходник, состав страниц или редакция текста изменились. Закройте окно и составьте новый план; старый прогресс не переносится автоматически.',storage:'Не удалось сохранить локальное состояние. Отправка отключена, чтобы не создавать необнаружимые дубликаты.',offline:'Не удалось выполнить проверку или получить ответ. Обновите статусы; повторяйте только ту же часть.',part:'Часть',sent:'Поручение принято. Готовность зависит от помощника.',scope:'Открыт план всей книги; подтверждение отправки требуется для каждой части.',partial:'Отсутствие текста отражено в плане, а не скрыто.',unverified:'Оригинальное содержимое не удалось подтвердить по SHA-256. Отправка заблокирована.'
 },
 en:{
  title:'Private learning material · whole document',intro:'The local plan covers every indexed page or paragraph of the original file, in order. Planning does not send anything to your assistant.',privacy:'After approval you can send parts individually. Only the shown text, title and exact source reference enter the private cloud; the original file and its path stay on your device. Nothing will be published.',
  close:'Close',plan:'Verifying the original and making a plan…',scanning:'Planning locally',source:'Original SHA-256',anchors:'Pages/paragraphs',chunks:'Order parts',chars:'Planned characters',held:'Characters outside orders',gaps:'Excluded locations (review before continuing)',none:'No eligible Hebrew text.',unreadable:'No reliable text',ocr:'OCR needs review',blank:'Verified blank page',nonhebrew:'No Hebrew',approve:'I approve the scope and private processing',acceptGaps:'I understand the listed gaps will not be sent. This will not be a complete learning translation of the book.',continue:'Continue to parts',preview:'Preview next part',retry:'Preview uncertain part again',send:'Send only this part',back:'Back to plan',refresh:'Refresh statuses',orders:'My orders',capacity:'Open orders in recent list (server enforces exact limit of 20)',pending:'Not sent',open:'Queued/in progress',ready:'Ready',failed:'Not completed',uncertain:'Delivery unconfirmed; only the same part can be retried',done:'All submitted parts are tracked. These are separate private lessons, not a merged book.',noPending:'No new parts. Check pending and unfinished items in My orders.',stored:'Progress saved locally. Reopening an identical plan restores it.',checking:'Verifying account and original file…',cloud:'Enable private cloud text copies.',full:'Open order limit reached. Complete an order and refresh statuses.',account:'Account or connection changed. Reopen the library.',changed:'Original, page list or text revision changed. Close and make a new plan; old progress is not transferred automatically.',storage:'Unable to save local state. Sending is disabled to avoid untracked duplicates.',offline:'Could not verify or receive a response. Refresh statuses; retry only the same part.',part:'Part',sent:'Order accepted. Completion depends on your assistant.',scope:'Whole-book plan opened; every part requires its own sending confirmation.',partial:'Missing text is recorded in the plan, not hidden.',unverified:'Original bytes could not be verified against SHA-256. Sending is blocked.'
 },
 he:{
  title:'חומר לימוד אישי · המסמך כולו',intro:'התוכנית המקומית כוללת את כל העמודים או הפסקאות שבאינדקס, לפי סדרם בקובץ המקורי. הכנת התוכנית אינה שולחת דבר לעוזר.',privacy:'לאחר האישור אפשר לשלוח חלקים אחד־אחד. רק הטקסט המוצג, הכותרת וההפניה המדויקת למקור יגיעו לענן האישי; הקובץ המקורי והנתיב נשארים במכשיר. דבר לא יפורסם.',
  close:'סגירה',plan:'בודקים את המקור ומכינים תוכנית…',scanning:'תכנון מקומי',source:'SHA-256 של המקור',anchors:'עמודים/פסקאות',chunks:'חלקים להזמנה',chars:'תווים מתוכננים',held:'תווים מחוץ להזמנות',gaps:'מיקומים שלא יישלחו (יש לבדוק לפני ההמשך)',none:'אין טקסט מתאים בעברית.',unreadable:'אין טקסט מהימן',ocr:'נדרשת בדיקת OCR',blank:'עמוד ריק שאומת',nonhebrew:'אין עברית',approve:'אני מאשר את ההיקף והעיבוד האישי',acceptGaps:'ברור לי שהחלקים המפורטים לא יישלחו. לא יתקבל תרגום לימודי מלא של הספר.',continue:'המשך לחלקים',preview:'תצוגה מקדימה של החלק הבא',retry:'תצוגה חוזרת של חלק שלא התקבל אישור לגביו',send:'שליחת החלק הזה בלבד',back:'חזרה לתוכנית',refresh:'עדכון מצבים',orders:'ההזמנות שלי',capacity:'הזמנות פתוחות ברשימה האחרונה (השרת אוכף מגבלה מדויקת של 20)',pending:'טרם נשלח',open:'בתור/בעבודה',ready:'מוכן',failed:'לא הושלם',uncertain:'אין אישור לשליחה; אפשר לנסות שוב רק את אותו חלק',done:'כל החלקים שנשלחו מתועדים. אלה שיעורים אישיים נפרדים, לא ספר מאוחד.',noPending:'אין חלקים חדשים. יש לבדוק הזמנות פתוחות ולא גמורות ב״ההזמנות שלי״.',stored:'ההתקדמות נשמרה מקומית. פתיחה מחדש של תוכנית זהה תשחזר אותה.',checking:'בודקים את החשבון ואת הקובץ המקורי…',cloud:'יש להפעיל גיבוי טקסטים בענן האישי.',full:'הגעתם למגבלת ההזמנות הפתוחות. השלימו הזמנה ועדכנו מצבים.',account:'החשבון או החיבור השתנו. יש לפתוח מחדש את הספרייה.',changed:'המקור, רשימת העמודים או גרסת הטקסט השתנו. יש לסגור ולהכין תוכנית חדשה; ההתקדמות הקודמת אינה מועברת אוטומטית.',storage:'לא ניתן לשמור את המצב המקומי. השליחה נחסמה כדי למנוע כפילויות לא מתועדות.',offline:'לא ניתן היה לאמת או לקבל תשובה. יש לעדכן מצבים ולנסות שוב רק את אותו חלק.',part:'חלק',sent:'ההזמנה התקבלה. ההשלמה תלויה בעוזר.',scope:'נפתחה תוכנית לספר כולו; נדרש אישור שליחה לכל חלק.',partial:'הטקסט החסר מתועד בתוכנית, ולא מוסתר.',unverified:'לא ניתן לאמת את הקובץ המקורי מול SHA-256. השליחה נחסמה.'
 }
};
const SHA=/^[a-f0-9]{64}$/;
const READY=new Set(['READY','RECEIVED']);
const OPEN=new Set(['QUEUED','TAKEN']);
const KNOWN=new Set([...READY,...OPEN,'FAILED','DECLINED','CANCELLED']);
const node=(tag,text='',attrs={})=>{
 const e=document.createElement(tag);
 e.textContent=text;
 for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);
 return e;
};
const number=(n,lang)=>new Intl.NumberFormat(lang).format(n);
const cleanTitle=s=>String(s||'').replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069/\\]/gu,' ').trim().slice(0,100);
// This is local-only state. Neither the original nor the extracted text is stored.
export function documentProgressKey(ownerId, planId){
 if(typeof ownerId!=='string'||!ownerId||!SHA.test(planId))throw Error('storage');
 return 'lp:knowledge:whole-document:v1:'+encodeURIComponent(ownerId)+':'+planId;
}
export function documentProgressCounts(plan,progress){
 const counts={pending:0,open:0,ready:0,failed:0,uncertain:0};
 for(const c of plan.chunks){
  const s=progress.receipts[c.id]?.status;
  counts[!s?'pending':OPEN.has(s)?'open':READY.has(s)?'ready':s==='UNCERTAIN'?'uncertain':'failed']++;
 }
 return counts;
}
async function api(path,options={}){
 const response=await fetch(path,{credentials:'same-origin',cache:'no-store',redirect:'error',...options});
 const data=await response.json().catch(()=>({}));
 if(response.status===401||response.status===403)throw Error('account');
 if(data.error==='OPEN_ORDERS_LIMIT')throw Error('full');
 if(/^CLOUD_(RE)?CONSENT_REQUIRED$/.test(data.error||''))throw Error('cloud');
 if(!response.ok||data.ok!==true)throw Error('offline');
 return data;
}

export async function openDocumentOrder({ownerId,lang='ru',current,local,verifyOwner}){
 if(document.getElementById('documentOrderDialog')||!ownerId||!current||current.historical||!SHA.test(current.sha256)||typeof local!=='function'||typeof verifyOwner!=='function')return null;
 const t=translations[lang]||translations.ru;
 const dialog=node('dialog','',{id:'documentOrderDialog','aria-labelledby':'documentOrderHeading',dir:lang==='he'?'rtl':'ltr'});
 const heading=node('h2',t.title,{id:'documentOrderHeading',tabindex:'-1',autofocus:''});
 const status=node('p',t.plan,{role:'status','aria-live':'polite'});
 const planBox=node('section','',{id:'documentOrderPlan'});
 const quoteBox=node('section','',{id:'documentOrderQuote'});
 quoteBox.hidden=true;
 const counters=node('p','',{role:'status'});
 const scope=node('p',t.intro),privacy=node('p',t.privacy);
 const gapDetails=node('details');
 const sourceDetails=node('details');
 const approvalLabel=node('label'),approvalCheck=node('input','',{type:'checkbox'});
 approvalLabel.append(approvalCheck,document.createTextNode(' '+t.approve));
 const gapLabel=node('label'),gapCheck=node('input','',{type:'checkbox'});
 gapLabel.append(gapCheck,document.createTextNode(' '+t.acceptGaps));
 const confirm=node('button',t.continue,{type:'button',id:'documentOrderConfirm'});
 const refresh=node('button',t.refresh,{type:'button',id:'documentOrderRefresh'});
 const preview=node('button',t.preview,{type:'button',id:'documentOrderPreview'});
 const retry=node('button',t.retry,{type:'button',id:'documentOrderRetry'});
 const send=node('button',t.send,{type:'button',id:'documentOrderSend'});
 const back=node('button',t.back,{type:'button'});
 const close=node('button',t.close,{type:'button'});
 const orders=node('a',t.orders,{href:'/assistant.html'});
 const planActions=node('footer');planActions.append(confirm,refresh,preview,retry,orders,close);
 const quoteActions=node('footer');quoteActions.append(back,send);
 planBox.append(scope,privacy,sourceDetails,counters,gapDetails,approvalLabel,gapLabel,planActions);
 quoteBox.append(quoteActions);
 dialog.append(heading,status,planBox,quoteBox);
 for(const x of [confirm,refresh,preview,retry,send])x.disabled=true;
 approvalLabel.hidden=gapLabel.hidden=sourceDetails.hidden=gapDetails.hidden=true;
 refresh.hidden=preview.hidden=retry.hidden=orders.hidden=true;
 document.body.append(dialog);dialog.showModal();
 const controller=new AbortController();
 let alive=true,busy=false,plan=null,approval=null,progress=null,key='',selected=null,body=null,openOrders=null,storageOK=false;
 let resolveClosed;const closed=new Promise(r=>resolveClosed=r);
 function finish(){
  alive=false;controller.abort();body=null;selected=null;dialog.remove();
  resolveClosed(progress);
 }
 dialog.addEventListener('close',finish,{once:true});
 dialog.oncancel=e=>{if(busy&&body)e.preventDefault();};
 close.onclick=()=>{if(!busy||!body)dialog.close();};
 function checkAlive(){if(!alive||controller.signal.aborted||!dialog.open)throw Error('closed');}
 async function owner(){checkAlive();if(!await verifyOwner())throw Error('account');checkAlive();}
 function error(e){
  if(!alive)return;
  const code=e?.message||'offline';
  status.textContent=code==='source-changed'||code==='stale-plan'||code==='incomplete-source'||code==='anchor-order'?' '+t.changed:
    Object.hasOwn(t,code)?t[code]:t.offline;
 }
 function store(state){
  try{localStorage.setItem(key,JSON.stringify(state));progress=state;storageOK=true;}
  catch{storageOK=false;throw Error('storage');}
 }
 function readState(){
  try{
   const raw=localStorage.getItem(key);
   if(!raw)return documentProgress(plan);
   const next=JSON.parse(raw);
   if(next?.ownerId!==ownerId||next?.planId!==plan.planId||next?.version!==1||!next.receipts||Array.isArray(next.receipts))throw Error('storage');
   return next;
  }catch{storageOK=false;throw Error('storage');}
 }
 async function source(){
  await owner();
  const info=await local('document-info',{sha256:current.sha256},controller.signal);
  checkAlive();
  if(info?.sha256!==current.sha256||info.documentId!==current.documentId||info.editionId!==current.editionId||!Number.isSafeInteger(info.count)||info.count<1||typeof info.firstAnchor!=='string')throw Error('source-changed');
  if(!info.sourceVerified)throw Error('unverified');
  return info;
 }
 async function pageAt(anchor){
  const page=await local('page',{sha256:current.sha256,anchor},controller.signal);
  checkAlive();
  if(page?.anchor!==anchor||page.sha256!==current.sha256||page.documentId!==current.documentId||page.editionId!==current.editionId||page.historical)throw Error('source-changed');
  return page;
 }
 async function* pages(info){
  let at=info.firstAnchor,prev=null,lastOwnerCheck=Date.now();
  for(let n=0;n<info.count;n++){
   checkAlive();
   // The local bridge checks its owner-bound session on every call. Avoid
   // a cloud account GET for every page; recheck at most every 30 seconds.
   if(Date.now()-lastOwnerCheck>=30000){await owner();lastOwnerCheck=Date.now();}
   if(!at)throw Error('incomplete-source');
   const page=await pageAt(at);
   if((page.prev||null)!==prev)throw Error('incomplete-source');
   prev=at;at=page.next||null;
   status.textContent=t.scanning+' '+number(n+1,lang)+' / '+number(info.count,lang);
   yield page;
  }
  if(at)throw Error('incomplete-source');
 }
 function showPlan(){
  const c=plan.coverage;
  sourceDetails.hidden=false;
  sourceDetails.replaceChildren(node('summary',t.source),node('code',plan.sha256,{dir:'ltr'}));
  const countLine=node('p',[
   t.anchors+': '+number(plan.count,lang),t.chunks+': '+number(plan.chunks.length,lang),
   t.chars+': '+number(c.plannedChars,lang),t.held+': '+number(c.heldChars,lang)].join(' · '));
  planBox.insertBefore(countLine,counters);
  gapDetails.hidden=!plan.gaps.length;
  if(plan.gaps.length){
   const reasons={'needs-ocr':t.ocr,'unreadable':t.unreadable,'no-reliable-text':t.unreadable,'verified-blank':t.blank,'non-hebrew':t.nonhebrew};
   gapDetails.replaceChildren(node('summary',t.gaps+' ('+number(plan.gaps.length,lang)+')'),
    node('pre',plan.gaps.map(g=>g.anchor+' · '+g.start+'–'+g.end+' · '+reasons[g.reason]).join('\n'),{dir:'auto',tabindex:'0'}));
  }
  approvalLabel.hidden=!plan.chunks.length;
  gapLabel.hidden=!plan.gaps.some(g=>g.reason!=='verified-blank');
  confirm.disabled=true;
  status.textContent=plan.chunks.length?(gapLabel.hidden?t.scope:t.partial):t.none;
  const enable=()=>{confirm.disabled=!approvalCheck.checked||(!gapLabel.hidden&&!gapCheck.checked)||!storageOK||busy;};
  approvalCheck.onchange=gapCheck.onchange=enable;
 }
 function progressMessage(){
  return plan&&progress&&documentProgressCounts(plan,progress).ready===plan.chunks.length?t.done:t.stored;
 }
 function showCounts(){
  if(!plan||!progress)return;
  const c=documentProgressCounts(plan,progress);
  counters.textContent=Object.entries(c).map(([k,n])=>t[k]+': '+number(n,lang)).join(' · ')+
   (openOrders===null?'':' · '+t.capacity+': '+number(openOrders,lang));
  preview.disabled=busy||!storageOK||openOrders===null||openOrders>=20||!c.pending;
  retry.disabled=busy||!storageOK||openOrders===null||!c.uncertain;
  refresh.disabled=busy;
 }
 async function refreshState(){
  await owner();
  const auth=await api('/api/auth/me',{signal:controller.signal});
  if(auth.user?.id!==ownerId||!auth.csrf)throw Error('account');
  const response=await api('/api/me/assistant',{signal:controller.signal});
  checkAlive();await owner();
  if(response.cloud!==true)throw Error('cloud');
  openOrders=Number.isSafeInteger(response.open_orders)&&response.open_orders>=0?response.open_orders:null;
  // The endpoint lists only the latest twenty orders. The server still checks
  // exact capacity atomically; absent historic receipts remain untouched.
  let next=readState();
  for(const [id,r] of Object.entries(next.receipts)){
   const match=(response.orders||[]).find(x=>x.order_id===r.order_id);
   if(match&&KNOWN.has(match.status))next=await recordDocumentReceipt(plan,next,id,match);
  }
  store(next);showCounts();
 }
 confirm.onclick=async()=>{
  if(busy)return;
  busy=true;confirm.disabled=true;status.textContent=t.checking;
  try{
   await owner();
   approval=await approveDocumentPlan(plan,{ownerId,planId:plan.planId,confirmed:approvalCheck.checked,acceptGaps:gapCheck.checked});
   await refreshState();
   confirm.hidden=approvalLabel.hidden=gapLabel.hidden=true;
   refresh.hidden=preview.hidden=retry.hidden=orders.hidden=false;
   status.textContent=progressMessage();
  }catch(e){error(e);confirm.disabled=false;}
  finally{busy=false;showCounts();}
 };
 refresh.onclick=async()=>{
  if(!approval||busy)return;
  busy=true;showCounts();status.textContent=t.checking;
  try{await refreshState();status.textContent=progressMessage();}catch(e){error(e);}
  finally{busy=false;showCounts();}
 };
 async function prepare(replay){
  if(!approval||busy)return;
  busy=true;showCounts();status.textContent=t.checking;
  try{
   await refreshState();
   const chunk=replay?plan.chunks.find(c=>progress.receipts[c.id]?.status==='UNCERTAIN'):
    (await nextDocumentBatch(plan,approval,progress,{ownerId,openOrders,max:1}))[0];
   if(!chunk){status.textContent=openOrders>=20?t.full:t.noPending;return;}
   const info=await source();
   if(info.count!==plan.count||info.firstAnchor!==plan.pages[0].anchor)throw Error('source-changed');
   const page=await pageAt(chunk.anchor);
   body=await prepareDocumentOrder(plan,approval,{ownerId,chunkId:chunk.id,page,verifiedSha256:info.sha256});
   selected=chunk;
   quoteBox.replaceChildren(node('h3',t.part+' '+number(plan.chunks.indexOf(chunk)+1,lang)+' / '+number(plan.chunks.length,lang)),
    node('p',chunk.anchor+' · '+chunk.start+'–'+chunk.end,{dir:'ltr'}),
    node('blockquote',body.text,{dir:'auto',tabindex:'0'}),node('p',t.privacy),quoteActions);
   planBox.hidden=true;quoteBox.hidden=false;send.disabled=false;
   status.textContent=replay?t.uncertain:t.scope;
   send.focus();
  }catch(e){body=null;selected=null;error(e);}
  finally{busy=false;showCounts();}
 }
 preview.onclick=()=>prepare(false);
 retry.onclick=()=>prepare(true);
 function returnToPlan(){
  body=null;selected=null;quoteBox.replaceChildren(quoteActions);quoteBox.hidden=true;planBox.hidden=false;showCounts();
 }
 back.onclick=()=>{if(!busy)returnToPlan();};
 send.onclick=async()=>{
  if(busy||!body||!selected||!storageOK)return;
  busy=true;send.disabled=back.disabled=true;status.textContent=t.checking;
  try{
   // Re-read entire file identity and exact page after preview; never silently
   // send a changed OCR revision, even when the original file stayed identical.
   const info=await source();
   if(info.count!==plan.count||info.firstAnchor!==plan.pages[0].anchor)throw Error('source-changed');
   const page=await pageAt(selected.anchor);
   const again=await prepareDocumentOrder(plan,approval,{ownerId,chunkId:selected.id,page,verifiedSha256:info.sha256,title:body.title});
   if(again.text!==body.text)throw Error('source-changed');
   await refreshState();
   const prior=progress.receipts[selected.id];
   if(prior&&prior.status!=='UNCERTAIN')throw Error('source-changed');
   const auth=await api('/api/auth/me',{signal:controller.signal});await owner();
   if(auth.user?.id!==ownerId||!auth.csrf)throw Error('account');
   // Lost response is ambiguous. Mark before POST and only permit replay of the
   // same excerpt, whose server-side stable key makes replay idempotent.
   store(await recordDocumentReceipt(plan,readState(),selected.id,{status:'UNCERTAIN'}));
   const reply=await api('/api/me/assistant/orders',{method:'POST',
    signal:AbortSignal.timeout(15000),headers:{'Content-Type':'application/json','X-LP-CSRF':auth.csrf},
    body:JSON.stringify(again)});
   await owner();
   store(await recordDocumentReceipt(plan,readState(),selected.id,reply.order));
   returnToPlan();status.textContent=t.sent;
  }catch(e){error(e);returnToPlan();}
  finally{busy=false;send.disabled=back.disabled=false;showCounts();}
 };
 (async()=>{
  try{
   const info=await source();
   plan=await createDocumentPlan({ownerId,documentId:info.documentId,editionId:info.editionId,sha256:info.sha256,
    title:cleanTitle(current.title)||t.title,count:info.count,pages:pages(info)});
   checkAlive();await owner();
   key=documentProgressKey(ownerId,plan.planId);
   store(readState());showPlan();showCounts();
  }catch(e){error(e);}
 })();
 return closed;
}
