import { remoteStrings } from './remote-strings.mjs';
import {orphanStrings} from './remote-orphan-strings.mjs';
import { requestLesson } from './lesson.mjs';
import {openRemoteDocumentOrder,closeWholeDocumentOrder} from './whole-document-order.mjs';
import { inspectVerifiedOriginal,openVerifiedOriginalTab,disposeOriginalPlan } from './remote-file-viewer.mjs';
import { fileManifest } from './remote-file-crypto.mjs';
import { fetchRemoteOriginal } from './remote-original.mjs';
import { createRemoteTransport } from './remote-transport.mjs';

const el=(tag,text='',attrs={})=>{
  const n=document.createElement(tag);n.textContent=text;
  for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));
  return n;
};
const button=(name,click,attrs={})=>{const b=el('button',name,{type:'button',...attrs});b.onclick=click;return b;};
const idPattern=/^[a-f0-9]{32}$/;
// PC router issues 24 random bytes encoded as canonical unpadded base64url.
export const validRemoteHandle=h=>typeof h==='string'&&/^[A-Za-z0-9_-]{32}$/.test(h);
const handleOk=validRemoteHandle;
const textOf=v=>typeof v==='string'?v:'';
const okayDevice=d=>d&&idPattern.test(d.pcId)&&idPattern.test(d.profileId)&&typeof d.online==='boolean'&&typeof d.enabled==='boolean';

// All private rendering belongs to this controller. No browser history, caching,
// storage, network resource URLs, or HTML from remote plaintext is used here.
export function mountRemoteLibrary({root,owner,lang='ru',verifyOwner=async()=>false,transport,onAvailability=()=>{},mobile,claimWaitMs=115000,claimPollMs=4000}){
  if(!root||!owner)throw Error('account');
  const t={...remoteStrings(lang),...orphanStrings(lang)};
  const nav=globalThis.navigator||{};const isMobile=mobile??(nav.userAgentData?.mobile||/Android|iPhone|iPad|iPod/i.test(nav.userAgent||'')||(nav.platform==='MacIntel'&&nav.maxTouchPoints>1));
  const client=transport||createRemoteTransport({owner,verifyOwner,onRateLimit:ms=>{if(!panel.hidden){status.textContent=ms?t.rateWaiting+' '+Math.ceil(ms/1000)+' s':(resultsBox.hidden?t.wait:t.connected);}}});
  const panel=el('section','',{class:'engine-panel remote-panel',dir:lang==='he'?'rtl':'ltr',id:'remotePanel'});panel.hidden=true;root.append(panel);
  const head=el('section','',{class:'engine-card remote-intro'});
  head.append(el('h2',t.heading),el('p',t.intro),el('small',t.scope));
  const status=el('p','',{role:'status','aria-live':'polite',id:'remoteStatus'});
  const settingsButton=button(t.settings,()=>openSettings(),{id:'remoteSettings',class:'remote-settings-button'});settingsButton.hidden=true;
  const reconnectButton=button(t.retry,()=>discover('',true),{id:'remoteReconnect'});reconnectButton.hidden=true;
  const connectionBar=el('div','',{class:'remote-connection-bar engine-line'});connectionBar.append(status,settingsButton,reconnectButton);
  const setupBox=el('section','',{id:'remoteSetup',class:'remote-setup'});setupBox.append(head);
  const registration=el('section','',{class:'engine-card remote-registration'});
  registration.append(el('h2',t.registerStep));if(isMobile)registration.append(el('p',t.mobileSetup,{id:'remoteMobileSetup'}));
  const advanced=button(t.claimAdvanced,()=>{claim.hidden=false;claim.open=true;advanced.hidden=true;claimPack.focus();},{id:'remoteClaimAdvanced'});advanced.hidden=!isMobile;
  registration.append(advanced);
  const claim=el('details','',{class:'remote-claim'});
  const claimForm=el('form','',{autocomplete:'off',id:'remoteClaimForm'});
  claim.append(el('summary',t.claim),el('p',t.claimInfo),claimForm);
  const claimPack=el('textarea','',{id:'remoteClaimJson',rows:3,dir:'ltr',autocomplete:'off',spellcheck:'false',maxlength:500,'aria-label':t.claimPaste,placeholder:t.claimPaste});
  claimForm.append(el('label',t.claimPaste,{for:claimPack.id}),claimPack,el('small',t.claimPasteHint));
  const manual=el('details','',{class:'remote-claim-manual'});manual.append(el('summary',t.claimManual));
  const claimInput=(id,label,secret=false)=>{const x=el('input','',{id,type:secret?'password':'text',autocomplete:'off',autocapitalize:'none',spellcheck:'false',dir:'ltr',maxlength:128});manual.append(el('label',label,{for:id}),x);return x;};
  const pcId=claimInput('remoteClaimPc',t.pcId),claimId=claimInput('remoteClaimId',t.claimId),claimSecret=claimInput('remoteClaimSecret',t.secret,true);
  const claimStatus=el('p','',{id:'remoteClaimStatus',role:'status','aria-live':'polite'});
  const claimSubmit=el('button',t.claimJoin,{type:'submit',class:'primary',id:'remoteClaimSubmit'});claimSubmit.disabled=true;
  const replaceButton=button(t.replaceOrphan,()=>confirmOrphan(),{id:'remoteReplaceOrphan'});replaceButton.hidden=true;
  claimForm.append(manual,claimStatus,claimSubmit,replaceButton);
  const claimPendingBox=el('section','',{id:'remoteClaimPending',role:'status','aria-live':'polite'});claimPendingBox.hidden=true;
  claimPendingBox.append(el('p',t.claimPendingDetail),button(t.claimWaitStop,()=>stopClaim(),{id:'remoteClaimStop'}));
  const claimRetry=button(t.claimRetry,()=>resetClaimForm(true),{id:'remoteClaimRetry'});claimRetry.hidden=true;
  claim.append(claimPendingBox,claimRetry);registration.append(claim);
  const devicesBox=el('section','',{class:'engine-card remote-device-list'});
  const list=el('div','',{id:'remoteDevices'});
  const refresh=button(t.refresh,()=>pendingClaim?pollClaim(pendingClaim):discover(),{id:'remoteRefresh'});
  devicesBox.append(el('h2',t.pairStep),el('p',t.pairInfo),el('small',t.pairLifecycle),list,refresh);
  const pairBox=el('section','',{class:'engine-card remote-pair',id:'remotePairState'});pairBox.hidden=true;
  // On mobile the next action is to choose an already registered PC, not paste
  // enrollment credentials. Manual registration remains an explicit alternative.
  if(isMobile)setupBox.append(devicesBox,registration,pairBox);else setupBox.append(registration,devicesBox,pairBox);
  const settingsDialog=el('dialog','',{id:'remoteSettingsDialog','aria-labelledby':'remoteSettingsHeading',dir:lang==='he'?'rtl':'ltr'});
  const settingsHeading=el('h2',t.settingsTitle,{id:'remoteSettingsHeading'}),settingsDetail=el('p','',{id:'remoteSettingsDetail'});
  const sessionActions=el('div','',{class:'actions'});sessionActions.append(button(t.managePc,()=>{if(selected)clearView(selected);suppressAuto(true);closeSettings();scrub();discover();},{id:'remoteDisconnect'}),button(t.revoke,()=>{closeSettings();revokeCurrent();},{id:'remoteRevoke'}));
  settingsDialog.append(settingsHeading,el('p',t.settingsInfo),settingsDetail,sessionActions,button(t.close,()=>closeSettings(),{id:'remoteSettingsClose'}));
  const resultsBox=el('section','',{class:'engine-library remote-library'});resultsBox.hidden=true;
  const form=el('form','',{role:'search',id:'remoteSearch',autocomplete:'off',class:'engine-card remote-search'});
  const bar=el('div','',{class:'searchbar'});
  const query=el('input','',{id:'remoteQuery',type:'search',dir:'auto',maxlength:180,autocomplete:'off',spellcheck:'false',placeholder:t.query,'aria-label':t.query});
  bar.append(query,el('button',t.search,{type:'submit',class:'primary',id:'remoteFind'}));
  const filters=el('div','',{class:'filters'});
  const select=(id,label,choices)=>{const x=el('select','',{id,'aria-label':label});for(const [v,l] of choices)x.append(el('option',l,{value:v}));return x;};
  const field=select('remoteField',t.field,[['all',t.all],['text',t.text],['title',t.title],['author',t.author]]);
  const mode=select('remoteMode',t.mode,[['lexical',t.lexical],['semantic',t.semantic],['hybrid',t.hybrid]]);
  const pageSize=select('remotePageSize',t.pageSize,[[25,'25 · '+t.pageSize],[50,'50 · '+t.pageSize]]);filters.append(field,mode,pageSize);const clearButton=button(t.clearSearch,()=>resetView(),{id:'remoteClearSearch'});form.append(bar,filters,clearButton);
  const indexSummary=el('small','',{id:'remoteIndexSummary'});indexSummary.hidden=true;
  const count=el('h2',t.searchReady,{role:'status',id:'remoteResultsTitle'}),explanation=el('small',t.searchHint,{id:'remoteResultsExplain'});
  const hits=el('div','',{id:'remoteHits'});
  const pagination=el('nav','',{class:'engine-pagination remote-pagination',id:'remotePagination','aria-label':t.page});pagination.hidden=true;
  const prev=button(t.prev,()=>runSearch(Math.max(0,offset-limit)),{id:'remotePrev'}),pageIndex=el('span'),next=button(t.more,()=>runSearch(followOffset),{id:'remoteNext'});
  const jumpInput=el('input','',{id:'remotePageJump',type:'number',min:1,step:1,inputmode:'numeric','aria-label':t.page}),jumpButton=button(t.jump,()=>{const p=Number(jumpInput.value);if(Number.isSafeInteger(p)&&p>=1&&p<=Number(jumpInput.max))runSearch((p-1)*limit);},{id:'remoteJump'});jumpInput.hidden=jumpButton.hidden=true;jumpInput.onkeydown=event=>{if(event.key==='Enter'){event.preventDefault();jumpButton.onclick();}};
  const paginationBottom=el('nav','',{class:'engine-pagination remote-pagination',id:'remoteBottomPagination','aria-label':t.page});paginationBottom.hidden=true;
  const prevBottom=button(t.prev,()=>runSearch(Math.max(0,offset-limit)),{id:'remotePrevBottom'}),indexBottom=el('span'),nextBottom=button(t.more,()=>runSearch(followOffset),{id:'remoteNextBottom'});paginationBottom.append(prevBottom,indexBottom,nextBottom);pagination.append(prev,pageIndex,jumpInput,jumpButton,next);resultsBox.append(form,indexSummary,count,explanation,pagination,hits,paginationBottom);
  const read=el('dialog','',{class:'remote-reader',id:'remoteReader','aria-labelledby':'remoteReadTitle',dir:lang==='he'?'rtl':'ltr'});read.hidden=true;
  const readTitle=el('h2','',{dir:'auto',id:'remoteReadTitle'}),readerMeta=el('div','',{id:'remoteReaderMetadata',class:'engine-reader-metadata',dir:'auto',hidden:true}),locator=el('p','',{dir:'auto'}),paper=el('div','',{dir:'auto',class:'engine-paper remote-paper',tabindex:0});
  const printCopy=({ru:{page:'Печать страницы',pending:'Проверяем разрешение и готовим оригинал страницы…',failed:'Печать недоступна: откройте оригинал и повторите при активной сессии.',pdf:'В PDF-просмотрщике используйте «Печать» или системное меню «Поделиться» → «Печать». Если просмотрщик не открылся, сохраните проверенный PDF и распечатайте его через приложение устройства.'},en:{page:'Print page',pending:'Checking permission and preparing the original page…',failed:'Printing unavailable: open the original and retry during an active session.',pdf:'Use Print in the PDF viewer, or the system Share menu → Print. If the viewer is unavailable, save the verified PDF and print it in a device app.'},he:{page:'הדפסת עמוד',pending:'בודקים הרשאה ומכינים את העמוד המקורי…',failed:'ההדפסה אינה זמינה: פתחו את המקור ונסו שוב בזמן חיבור פעיל.',pdf:'במציג PDF בחרו הדפסה או בתפריט השיתוף של המכשיר בחרו הדפסה. אם המציג אינו זמין, שמרו את הקובץ המאומת והדפיסו באפליקציה במכשיר.'}})[lang]||{page:'Print page',pending:'Checking permission…',failed:'Printing unavailable',pdf:'Print from the PDF viewer.'};
  const previewCopy=({
    ru:{button:'Быстрый перевод на русский',heading:'Предварительный перевод · не учебный материал',loading:'Подготовка перевода…',privacy:'Перевод выполнен на устройстве; текст не отправляется наставнику или Google Translate.',unsupported:'Встроенный перевод недоступен в этом браузере или для этой языковой пары. Выделите небольшой отрывок в тексте, чтобы скопировать его или отдельно открыть Google Translate.',failed:'Предварительный перевод не выполнен. Оригинал не изменён.',limit:'Выделите читаемый отрывок до 24 000 символов.',google:'Открыть отрывок в Google Translate',copy:'Копировать отрывок',copied:'Отрывок скопирован в буфер обмена.',copyFail:'Не удалось скопировать. Выделите отрывок и воспользуйтесь меню браузера.',consent:'Отправить выделенный ниже отрывок в Google Translate? Текст покинет устройство. Это внешний сервис, не ИИ-наставник LinguistPro.',select:'Для внешнего перевода или копирования выделите часть текста до 4 000 символов, затем снова нажмите «Быстрый перевод».'},
    en:{button:'Quick translation into Russian',heading:'Preview translation · not a lesson',loading:'Preparing translation…',privacy:'Translation is on-device; text is not sent to the assistant or Google Translate.',unsupported:'On-device translation is unavailable in this browser or for this language pair. Select a short passage to copy it or open Google Translate separately.',failed:'Preview translation failed. The original is unchanged.',limit:'Select a readable passage of up to 24,000 characters.',google:'Open passage in Google Translate',copy:'Copy passage',copied:'Passage copied to clipboard.',copyFail:'Copy unavailable. Select the passage and use the browser menu.',consent:'Send the selected passage displayed below to Google Translate? Text will leave this device. This is an external service, not the LinguistPro assistant.',select:'For external translation or copying, select part of the text (up to 4,000 characters), then click Quick translation again.'},
    he:{button:'תרגום מהיר לרוסית',heading:'תרגום ראשוני · לא שיעור',loading:'מכין תרגום…',privacy:'התרגום מתבצע במכשיר; הטקסט אינו נשלח לעוזר או ל-Google Translate.',unsupported:'תרגום במכשיר אינו זמין בדפדפן או בצמד השפות הזה. בחרו קטע קצר להעתקה או לפתיחה נפרדת ב-Google Translate.',failed:'התרגום הראשוני נכשל. המקור לא השתנה.',limit:'בחרו קטע קריא של עד 24,000 תווים.',google:'פתיחת הקטע ב-Google Translate',copy:'העתקת הקטע',copied:'הקטע הועתק ללוח.',copyFail:'לא ניתן להעתיק. בחרו את הקטע והשתמשו בתפריט הדפדפן.',consent:'לשלוח את הקטע הנבחר המוצג כאן ל-Google Translate? הטקסט ייצא מהמכשיר. זהו שירות חיצוני ולא העוזר של LinguistPro.',select:'לתרגום חיצוני או להעתקה בחרו חלק מהטקסט (עד 4,000 תווים), ואז לחצו שוב על תרגום מהיר.'}
  })[lang]||{};
  const quick=button(previewCopy.button,()=>translatePreview(),{id:'remoteTranslate'});quick.hidden=true;
  const previewPanel=el('section','',{id:'remoteTranslation',class:'engine-translation'});previewPanel.hidden=true;
  const previewStatus=el('p','',{id:'remoteTranslationStatus',role:'status',class:'engine-translation-status'}),previewOutput=el('div','',{id:'remoteTranslationText',class:'engine-translation-text',lang:'ru',dir:'ltr'}),previewSnippet=el('p','',{id:'remoteTranslationSnippet',dir:'auto'}),previewHint=el('small','',{id:'remoteTranslationHint'});
  const copyPassage=button(previewCopy.copy,()=>disclosePreview(false),{id:'remoteCopyPassage'}),googlePreview=button(previewCopy.google,()=>disclosePreview(true),{id:'remoteGoogleTranslate'});copyPassage.hidden=googlePreview.hidden=true;
  previewPanel.append(el('h3',previewCopy.heading),previewStatus,previewOutput,previewSnippet,previewHint,copyPassage,googlePreview);
  const readButtons=el('div','',{class:'actions'});
  const previousPage=button(t.prev,()=>openPage(current?.prev)),nextPage=button(t.more,()=>openPage(current?.next)),continuePage=button(t.continued,()=>openPage(current?.continuation));
  const study=button(t.study,()=>studyPage(),{class:'primary',id:'remoteStudy'});study.hidden=true;
  const studyStatus=el('small','',{role:'status'});
  const wholeOrder=button(t.wholeDocumentOrder,()=>studyWholeDocument(),{id:'remoteWholeDocumentOrder'});wholeOrder.hidden=true;
  const original=button(t.original,()=>openOriginal(),{id:'remoteOriginal'});original.disabled=true;
  const printPage=button(printCopy.page,()=>printOriginalPage(),{id:'remotePrintPage'});printPage.disabled=true;printPage.hidden=true;
  const originalText=button(t.originalText,()=>clearRaster(),{id:'remoteOriginalText'});originalText.hidden=true;
  const originalCancel=button(t.originalCancel,()=>clearRaster('originalCancelled'),{id:'remoteOriginalCancel'});originalCancel.hidden=true;
  const originalProgress=el('progress','',{id:'remoteOriginalProgress','aria-label':t.originalStatus,max:1,value:0});originalProgress.hidden=true;
  const originalStatus=el('p','',{id:'remoteOriginalStatus',role:'status','aria-live':'polite'});
  const originalImage=el('img','',{id:'remoteOriginalImage',alt:t.original,decoding:'async',class:'remote-original-image'});originalImage.hidden=true;
  const filePrepare=button(t.filePrepare,()=>prepareFile(),{id:'remoteFilePrepare'});filePrepare.disabled=true;
  const fileBox=el('section','',{class:'remote-file-box',id:'remoteFileBox'});fileBox.hidden=true;
  const fileInfo=el('p','',{id:'remoteFileManifest',dir:'auto'}),fileConsent=el('p',t.fileConsent);
  const fileStatus=el('p','',{id:'remoteFileStatus',role:'status','aria-live':'polite'});
  const fileProgress=el('progress','',{id:'remoteFileProgress','aria-label':t.fileProgress,max:1,value:0});fileProgress.hidden=true;
  const fileConfirm=button(t.fileConfirm,()=>confirmFile(),{id:'remoteFileConfirm',class:'primary'});fileConfirm.hidden=true;
  const fileCancel=button(t.fileCancel,()=>clearFile('fileCancelled'),{id:'remoteFileCancel'});
  const fileSave=button(t.fileSave,event=>saveFile(event),{id:'remoteFileSave'});fileSave.hidden=true;
  const fileOpen=button(t.fileOpen,event=>openFile(event),{id:'remoteFileOpen',class:'primary'});fileOpen.hidden=true;
  const fileViewerHint=el('small','',{id:'remoteFileViewerHint'});fileViewerHint.hidden=true;
  const fileActions=el('div','',{class:'actions'});fileActions.append(fileConfirm,fileOpen,fileSave,fileCancel);fileBox.append(fileInfo,fileConsent,fileStatus,fileProgress,fileViewerHint,fileActions);
  const fileHint=el('small','',{id:'remoteFileHint'});
  const closePage=button(t.close,()=>clearPage());readButtons.append(previousPage,nextPage,continuePage,study,wholeOrder,quick,original,printPage,originalText,originalCancel,filePrepare,closePage);
  read.append(readTitle,readerMeta,locator,readButtons,originalProgress,originalStatus,originalImage,fileHint,fileBox,paper,previewPanel,studyStatus,el('small',t.scope));
  panel.append(connectionBar,setupBox,resultsBox,read,settingsDialog);
  let lessonOpened=false,selection=null,renderCapable=false,rasterEpoch=0,rasterFlight=null,imageURL='';
  let printFlight=null,printSheet=null;
  let previewEpoch=0,previewSource='',previewAbort=null,previewItem=null;
  let serverFileEnabled=null,pcFilePermission=false,fileCapable=false,fileEpoch=0,fileFlight=null,filePrepared=null,fileResult=null,fileViewerPlan=null,fileUrl='',fileTimer=null,fileCancelFlight=null,fileHandoff=null,fileHandoffTimer=null;
  let pendingClaim=null,claimSubmitting=false,preferredMode='hybrid',semanticSupported=false,followOffset=null,resumeAfterHide=false;
  const stopKey='lp:knowledge:remote-stop:v1:'+owner;let autoSuppressed=false;try{autoSuppressed=sessionStorage.getItem(stopKey)==='1';}catch{}
  function suppressAuto(value){autoSuppressed=value;try{if(value){sessionStorage.setItem(stopKey,'1');sessionStorage.removeItem('lp:knowledge:remote-selected:v1:'+owner);}else{sessionStorage.removeItem(stopKey);sessionStorage.setItem('lp:knowledge:remote-selected:v1:'+owner,'1');}}catch{}}
  let active=false,destroyed=false,epoch=0,searchEpoch=0,pageEpoch=0,selected=null,current=null,offset=0,lastQuery=null,limit=25,timer=null,operation=null;
  let pendingPair=null;
  let filterTimer=null,queuedFilterSpec=null,pendingSearch=null,searchDisplayed=false,displayBackup=null;
  const searchSpec=()=>({query:query.value.trim(),field:field.value||'all',mode:query.value.trim()?mode.value:'lexical',limit});
  const sameSearch=(a,b)=>!!a&&!!b&&a.query===b.query&&a.limit===b.limit&&(!a.query||((a.field||'all')===(b.field||'all')&&a.mode===b.mode));
  function rememberDisplayedSearch(){
    if(!searchDisplayed||!lastQuery||displayBackup)return;
    displayBackup={nodes:Array.from(hits.children),count:count.textContent,explanation:explanation.textContent,paginationHidden:pagination.hidden,bottomHidden:paginationBottom.hidden};
  }
  function showBackupNavigation(){
    if(!displayBackup||!sameSearch(searchSpec(),lastQuery))return;
    pagination.hidden=displayBackup.paginationHidden;paginationBottom.hidden=displayBackup.bottomHidden;
  }
  function restoreRateLimitedSearch(){
    if(displayBackup&&lastQuery){
      hits.replaceChildren(...displayBackup.nodes);count.textContent=displayBackup.count;explanation.textContent=displayBackup.explanation;
      searchDisplayed=true;showBackupNavigation();
    }else{count.textContent=t.searchRateLimited;explanation.textContent='';}
    status.textContent=t.searchRateLimited;
  }
  function cancelFilterSearch(){clearTimeout(filterTimer);filterTimer=null;queuedFilterSpec=null;}
  function scheduleFilterSearch(){
    if(!selected||resultsBox.hidden||!lastQuery&&!pendingSearch&&!queuedFilterSpec)return;
    const spec=searchSpec();
    if(queuedFilterSpec&&sameSearch(queuedFilterSpec,spec))return;
    if(!queuedFilterSpec&&(pendingSearch?sameSearch(pendingSearch.spec,spec):searchDisplayed&&sameSearch(lastQuery,spec))){if(!pendingSearch)showBackupNavigation();return;}
    if(queuedFilterSpec&&!pendingSearch&&searchDisplayed&&sameSearch(lastQuery,spec)){cancelFilterSearch();showBackupNavigation();return;}
    cancelFilterSearch();
    // A genuine change invalidates an older async result immediately; it may
    // already be on the wire, but must never replace or persist the new view.
    if(pendingSearch)searchEpoch++;
    queuedFilterSpec=spec;const e=epoch;filterTimer=setTimeout(()=>{const wanted=queuedFilterSpec;cancelFilterSearch();if(e===epoch&&wanted)runSearch(0,{specOverride:wanted});},220);
  }
  // Session-local view preference only: no result content, handles, credentials,
  // page bytes, blobs or history. It is read only after a fresh authorized E2E session.
  const viewBase='lp:knowledge:remote-view:v1:',viewPrefix=viewBase+encodeURIComponent(owner)+':',viewOwner='lp:knowledge:remote-view-owner:v1',memoryViews=new Map();
  function removeStoredPrefix(prefix,except=''){try{for(let i=sessionStorage.length-1;i>=0;i--){const k=sessionStorage.key(i);if(typeof k==='string'&&k.startsWith(prefix)&&k!==except)sessionStorage.removeItem(k);}}catch{}}
  try{const previous=sessionStorage.getItem(viewOwner);if(previous&&previous!==owner){removeStoredPrefix(viewBase+encodeURIComponent(previous)+':');sessionStorage.removeItem(viewOwner);}}catch{}
  const validDeviceView=d=>!!d&&idPattern.test(d.pcId||'')&&idPattern.test(d.profileId||'');
  const viewKey=d=>viewPrefix+d.pcId+':'+d.profileId;
  const validMode=v=>['lexical','semantic','hybrid'].includes(v);
  function validView(v){return !!v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===6&&Object.keys(v).every(k=>['query','field','mode','preferredMode','limit','offset'].includes(k))&&typeof v.query==='string'&&v.query.length<=180&&v.query===v.query.trim()&&!/[\u0000-\u001f\u007f]/u.test(v.query)&&['','all','text','title','author'].includes(v.field)&&validMode(v.mode)&&validMode(v.preferredMode)&&[25,50].includes(v.limit)&&Number.isSafeInteger(v.offset)&&v.offset>=0&&v.offset<=1000000&&v.offset%v.limit===0;}
  function clearView(device){if(!validDeviceView(device))return;const k=viewKey(device);memoryViews.delete(k);try{sessionStorage.removeItem(k);let remains=false;for(let i=0;i<sessionStorage.length;i++)if(sessionStorage.key(i)?.startsWith(viewPrefix))remains=true;if(!remains&&!memoryViews.size&&sessionStorage.getItem(viewOwner)===owner)sessionStorage.removeItem(viewOwner);}catch{}}
  function clearAllViews(exceptDevice=null){const except=validDeviceView(exceptDevice)?viewKey(exceptDevice):'';for(const k of memoryViews.keys())if(k!==except)memoryViews.delete(k);removeStoredPrefix(viewPrefix,except);if(!except)try{if(sessionStorage.getItem(viewOwner)===owner)sessionStorage.removeItem(viewOwner);}catch{}}
  function savedView(device){if(!validDeviceView(device))return null;const k=viewKey(device);let v=memoryViews.get(k),raw=null;try{raw=sessionStorage.getItem(k);}catch{}if(raw!==null){try{if(raw.length>1200)throw Error('invalid');v=JSON.parse(raw);}catch{clearView(device);return null;}}if(!validView(v)){clearView(device);return null;}return {...v};}
  function saveView(device,spec,at){const v={query:spec.query,field:spec.field,mode:spec.mode,preferredMode,limit:spec.limit,offset:at};if(!validDeviceView(device)||!validView(v))return;if(!v.query&&['','all'].includes(v.field)&&v.preferredMode==='hybrid'&&v.limit===25&&v.offset===0){clearView(device);return;}const k=viewKey(device);memoryViews.set(k,v);try{sessionStorage.setItem(viewOwner,owner);sessionStorage.setItem(k,JSON.stringify(v));}catch{}}
  function defaultView(){query.value='';field.value='all';mode.value='lexical';pageSize.value='25';limit=25;preferredMode='hybrid';syncSearchMode();}
  function resetView(){if(!selected||resultsBox.hidden)return;clearView(selected);defaultView();runSearch(0,{skipPersist:true});}
  function restoreView(device,info){const v=savedView(device);if(!v){defaultView();if(info?.browseAvailable!==false)runSearch(0);return;}
    query.value=v.query;field.value=v.field||'all';preferredMode=v.preferredMode;limit=v.limit;pageSize.value=String(limit);syncSearchMode();
    // A temporarily unavailable semantic model must not force a reconnect or
    // pretend the requested mode is currently active.
    if(v.query&&(v.mode==='lexical'||semanticSupported&&!['title','author'].includes(field.value)))mode.value=v.mode;const requested=v.query?mode.value:'lexical';lastQuery={query:v.query,field:field.value,mode:requested,limit};runSearch(v.offset,{restoring:true,specOverride:lastQuery});
  }

  function openSettings(){if(!selected||resultsBox.hidden)return;settingsDetail.textContent=t.connectedScope+' · PC '+selected.pcId.slice(-8);if(settingsDialog.showModal)settingsDialog.showModal();else settingsDialog.setAttribute('open','');}
  function closeSettings(){if(settingsDialog.open)settingsDialog.close();else settingsDialog.removeAttribute?.('open');settingsDetail.textContent='';}
  const own=async e=>{if(!active||destroyed||e!==epoch)return false;let ok=false;try{ok=!document.hidden&&await verifyOwner()&&!document.hidden;}catch{}if(!ok&&e===epoch&&active&&!destroyed)scrub('hidden');return ok&&e===epoch&&!destroyed&&active;};
  function renderAllowed(){return !!current&&current.canRender===true&&renderCapable===true&&handleOk(current.handle);}
  function updateOriginal(){const allowed=renderAllowed(),busy=!!rasterFlight||!!fileFlight||!!fileCancelFlight||!!filePrepared||!!fileResult;original.disabled=!allowed||busy||!!imageURL||!!printFlight;printPage.hidden=!allowed;printPage.disabled=!allowed||busy||!!printFlight;if(current&&!allowed&&!imageURL)originalStatus.textContent=t.originalDisabled;}
  function clearRaster(reason=''){
    rasterEpoch++;printSheet?.remove();printSheet=null;document.body.classList.remove('engine-printing');originalImage.hidden=true;originalImage.removeAttribute?.('src');if(imageURL)URL.revokeObjectURL(imageURL);imageURL='';
    originalCancel.hidden=originalProgress.hidden=originalText.hidden=true;originalProgress.value=0;paper.hidden=false;quick.hidden=!/[\u05d0-\u05ea]/u.test(current?.text||'');
    study.hidden=!verifiedSource(current);studyStatus.hidden=false;originalStatus.textContent=reason?t[reason]||t.originalUnavailable:'';updateOriginal();
  }
  function clearPage(){clearTranslation();quick.hidden=true;closeWholeDocumentOrder();wholeOrder.hidden=true;clearFile('',true);clearRaster();if(lessonOpened){const d=document.getElementById('lessonDialog');if(d?.open)d.close();d?.replaceChildren();d?.remove();lessonOpened=false;}study.hidden=true;studyStatus.textContent='';selection=null;pageEpoch++;current=null;if(read.open)read.close();original.disabled=filePrepare.disabled=true;originalStatus.textContent=fileHint.textContent='';read.hidden=true;readTitle.textContent=locator.textContent=paper.textContent='';readerMeta.replaceChildren();readerMeta.hidden=true;printPage.hidden=true;}
  function clearSearch(){searchEpoch++;cancelFilterSearch();pendingSearch=null;searchDisplayed=false;displayBackup=null;clearPage();query.value='';field.value='all';pageSize.value='25';mode.value='lexical';preferredMode='hybrid';limit=25;semanticSupported=false;hits.replaceChildren();count.textContent=t.searchReady;explanation.textContent=t.searchHint;indexSummary.hidden=true;indexSummary.textContent='';pagination.hidden=paginationBottom.hidden=true;lastQuery=null;offset=0;followOffset=null;jumpInput.hidden=jumpButton.hidden=true;resultsBox.hidden=true;}
  function scrub(reason='',end=true){
    if(reason==='revoked'&&selected)clearView(selected);
    epoch++;clearTimeout(timer);timer=null;pendingPair=null;operation?.abort();operation=null;
    selected=null;serverFileEnabled=null;pcFilePermission=renderCapable=fileCapable=false;clearSearch();pairBox.replaceChildren();pairBox.hidden=true;closeSettings();setupBox.hidden=false;settingsButton.hidden=true;
    pendingClaim=null;claimSubmitting=false;resetClaimForm(false);claim.open=false;list.replaceChildren();
    refresh.disabled=false;reconnectButton.hidden=!['offline','unavailable','expired','hidden','searchIncompatible','rateLimited','disabled','pairCancelled'].includes(reason);status.textContent=reason?t[reason]||t.unavailable:'';
    if(end)client.close?.();
  }
  // A pending pairing contains only the unapproved in-memory handshake, never
  // reading/session plaintext. Hide its SAS while away; preserve the exact
  // transcript until the original deadline, or abort on navigation/account loss.
  function hidePendingPair(){pairBox.replaceChildren();pairBox.hidden=true;status.textContent=t.pairPaused;}
  async function pairingForeground(p,deadline=p.deadline){
    const signal=p.signal;
    while(active&&!destroyed&&pendingPair===p&&!signal.aborted&&Date.now()<deadline){
      if(document.hidden){
        await new Promise(resolve=>{
          let timeout;const wake=()=>{clearTimeout(timeout);document.removeEventListener('visibilitychange',wake);signal.removeEventListener('abort',wake);resolve();};
          document.addEventListener('visibilitychange',wake);signal.addEventListener('abort',wake,{once:true});
          timeout=setTimeout(wake,Math.max(0,deadline-Date.now()));if(!document.hidden||signal.aborted)wake();
        });
        continue;
      }
      let valid=false;try{valid=await verifyOwner();}catch{}
      if(document.hidden)continue;
      if(!valid||pendingPair!==p||signal.aborted||!active||destroyed||Date.now()>=deadline)break;
      return true;
    }
    return false;
  }
  async function resumePendingPair(p){
    if(!await pairingForeground(p)){if(pendingPair===p){scrub('pairCancelled');}return;}
    if(pendingPair===p&&!document.hidden){status.textContent=t.pending;p.render?.();}
  }
  function visibility(){
    if(!active)return;
    if(pendingPair){if(document.hidden)hidePendingPair();else resumePendingPair(pendingPair);return;}
    if(document.hidden){resumeAfterHide=!autoSuppressed&&!!selected&&!resultsBox.hidden;scrub('hidden');}
    else if(resumeAfterHide&&!autoSuppressed){resumeAfterHide=false;discover('',true);}
  }
  function pagehide(){if(active)scrub(pendingPair?'pairCancelled':'hidden');}
  function pageshow(e){if(e.persisted&&active)scrub('hidden');}
  function rememberSelection(){const sel=document.getSelection?.();if(!current||read.hidden||!sel||sel.rangeCount!==1)return;const range=sel.getRangeAt(0);if(!paper.contains(range.startContainer)||!paper.contains(range.endContainer))return;if(range.collapsed){selection=null;return;}const prefix=range.cloneRange();prefix.selectNodeContents(paper);prefix.setEnd(range.startContainer,range.startOffset);const start=prefix.toString().length,end=start+range.toString().length;if(start>=0&&end<=current.text.length&&end>start)selection={start,end};}
  document.addEventListener('selectionchange',rememberSelection);
  document.addEventListener('visibilitychange',visibility);window.addEventListener('pagehide',pagehide);window.addEventListener('pageshow',pageshow);
  async function available(){try{const response=await client.devices();if(!destroyed&&Array.isArray(response))onAvailability(true);return Array.isArray(response);}catch{return false;}}
  function validClaim(v){return v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===3&&Object.keys(v).every(k=>['pcId','claimId','claimSecret'].includes(k))&&typeof v.pcId==='string'&&idPattern.test(v.pcId)&&typeof v.claimId==='string'&&idPattern.test(v.claimId)&&typeof v.claimSecret==='string'&&/^[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/.test(v.claimSecret);}
  function claimValues(){return {pcId:pcId.value.trim(),claimId:claimId.value.trim(),claimSecret:claimSecret.value.trim()};}
  // The one-use code stays in this closure only while explicit replacement is available.
  // Hiding, navigation, new paste, or owner change forget it immediately.
  let orphanOffer=null,orphanTimer=null;
  function clearOrphan(){clearTimeout(orphanTimer);orphanTimer=null;orphanOffer=null;replaceButton.hidden=true;replaceButton.disabled=false;}
  function resetClaimForm(focus=false){clearOrphan();pcId.value=claimId.value=claimSecret.value=claimPack.value='';claimForm.hidden=false;claimPendingBox.hidden=claimRetry.hidden=true;claimSubmit.disabled=true;claimStatus.textContent='';if(focus){claim.hidden=false;claim.open=true;claimPack.focus();}}
  function processClaimText(raw){clearOrphan();claimPack.value='';pcId.value=claimId.value=claimSecret.value='';let v;try{if(typeof raw==='string'&&raw.length<=500)v=JSON.parse(raw);}catch{}if(validClaim(v)){pcId.value=v.pcId;claimId.value=v.claimId;claimSecret.value=v.claimSecret;claimStatus.textContent=t.claimUnsubmitted;claimSubmit.disabled=false;}else{claimStatus.textContent=t.claimInvalid;claimSubmit.disabled=true;}}
  claimPack.addEventListener('paste',event=>{if(event.clipboardData){event.preventDefault();processClaimText(event.clipboardData.getData('text'));}});
  claimPack.addEventListener('input',()=>{if(claimPack.value)processClaimText(claimPack.value);});
  for(const input of [pcId,claimId,claimSecret])input.addEventListener('input',()=>{clearOrphan();const valid=validClaim(claimValues());claimSubmit.disabled=!valid||claimSubmitting||!!pendingClaim;claimStatus.textContent=valid?t.claimUnsubmitted:t.claimInvalid;});
  async function discover(notice='',auto=false){
    if(!active||destroyed)return;
    scrub('',true);const e=epoch;status.textContent=t.busy;refresh.disabled=true;claim.hidden=true;registration.hidden=true;if(auto&&!autoSuppressed)setupBox.hidden=true;
    try{
      if(!await own(e))return;
      const records=await client.devices();if(!await own(e))return;
      if(!Array.isArray(records))throw Error('invalid');
      registration.hidden=!!isMobile&&records.some(okayDevice);claim.hidden=!!isMobile;claim.open=!isMobile&&!records.length;advanced.hidden=!isMobile;
      const nodes=[],candidates=[];
      for(const d of records.filter(okayDevice).slice(0,50)){
        const paired=await client.isPaired(d);if(!await own(e))return;if(paired&&d.online&&d.enabled)candidates.push(d);
        const row=el('article','',{class:'remote-device'});
        row.append(el('strong','PC · '+d.pcId.slice(-8),{dir:'ltr'}),el('p',!d.enabled?t.disabled:d.online?t.online:t.offline));
        const actions=el('div','',{class:'actions'});
        const activate=button(paired?t.connect:t.pair,()=>{suppressAuto(false);return paired?connect(d):pair(d);},{class:'primary'});activate.disabled=!d.online||!d.enabled;actions.append(activate);
        if(paired)actions.append(button(t.revoke,async()=>{if(!window.confirm(t.revokeConfirm))return;clearView(d);suppressAuto(true);try{await client.revoke(d);if(active){scrub('revoked');await discover();}}catch{scrub('unavailable');}}));
        row.append(actions);nodes.push(row);
      }
      list.replaceChildren(...(nodes.length?nodes:[el('p',t.empty)]));status.textContent=notice?t[notice]||'':'';if(auto&&!autoSuppressed&&candidates.length===1&&await own(e)){await connect(candidates[0]);return;}setupBox.hidden=false;
    }catch(err){if(e===epoch){setupBox.hidden=false;claim.hidden=registration.hidden=true;status.textContent=err.message==='disabled'?t.off:err.message==='offline'?t.claimOffline:t.claimNetwork;}}
    finally{if(e===epoch)refresh.disabled=false;}
  }
  claimForm.onsubmit=async event=>{
    event.preventDefault();const values=claimValues();if(claimSubmitting||pendingClaim||!validClaim(values)){claimStatus.textContent=t.claimInvalid;return;}
    clearOrphan();pcId.value=claimId.value=claimSecret.value=claimPack.value='';
    await submitClaim(values);
  };
  async function confirmOrphan(){
    const offer=orphanOffer;if(!offer||claimSubmitting||pendingClaim||!offer.conflict.canReplace||!await own(offer.e)||orphanOffer!==offer)return;
    // Consent is explicit and identifies the exact old registration. The new
    // PC still must approve before either grant changes on the server.
    if(!window.confirm(t.replaceConfirm+' (PC …'+offer.conflict.pcId.slice(-8)+')'))return;
    if(!await own(offer.e)||orphanOffer!==offer)return;
    clearOrphan();await submitClaim(offer.values,offer.conflict);
  }
  async function submitClaim(values,replacement){
    const e=epoch;claimSubmitting=true;claimSubmit.disabled=true;replaceButton.disabled=true;claimStatus.textContent=t.claimSending;status.textContent=t.claimSending;
    try{
      if(!await own(e))return;const reply=replacement?await client.replaceOrphan(values,replacement):await client.claim(values);if(!await own(e))return;
      const max=Date.now()+Math.min(120000,Math.max(1,claimWaitMs));const serverDeadline=Number.isSafeInteger(reply?.expiresAt)?reply.expiresAt*1000:max;
      pendingClaim={e,wanted:values.pcId,deadline:Math.min(max,serverDeadline),checking:false,replacement:replacement?{pcId:replacement.pcId,generation:replacement.generation}:null};claim.open=true;claimForm.hidden=true;claimPendingBox.hidden=false;claimRetry.hidden=true;status.textContent=replacement?t.replacePending:t.claimPending;
      waitForClaim(pendingClaim);
    }catch(err){
      if(e===epoch&&await own(e)){
        if(err.message==='profile-conflict'&&err.conflict?.pcId!==values.pcId&&idPattern.test(err.conflict?.pcId||'')&&err.conflict.canReplace===true&&typeof client.replaceOrphan==='function'){
          orphanOffer={e,values,conflict:err.conflict};replaceButton.hidden=false;
          orphanTimer=setTimeout(()=>{if(orphanOffer?.e===e){clearOrphan();claimStatus.textContent=status.textContent=t.claimExpired;}},120000);
          claimStatus.textContent=status.textContent=t.replaceAvailable+' (PC …'+err.conflict.pcId.slice(-8)+')';
        }else{
          clearOrphan();
          claimStatus.textContent=status.textContent=err.message==='profile-conflict'?t.replaceUnavailable+(idPattern.test(err.conflict?.pcId||'')?' (PC …'+err.conflict.pcId.slice(-8)+')':''):err.message==='replace-stale'?t.replaceStale:err.message==='revoked'||err.message==='expired'?t.claimRejected:err.message==='offline'?t.claimOffline:err.message==='account'?t.hidden:t.claimNetwork;
        }
        claimRetry.hidden=false;
      }
    }finally{if(e===epoch){claimSubmitting=false;replaceButton.disabled=false;}}
  }
  function stopClaim(reason='claimStopped'){
    clearTimeout(timer);timer=null;pendingClaim=null;claimPendingBox.hidden=true;claimForm.hidden=false;claimRetry.hidden=false;claimSubmit.disabled=true;claimStatus.textContent=status.textContent=t[reason];
  }
  function waitForClaim(p){clearTimeout(timer);if(pendingClaim!==p)return;const remaining=p.deadline-Date.now();timer=setTimeout(()=>pollClaim(p),Math.max(0,Math.min(Math.max(1,claimPollMs),remaining)));}
  async function pollClaim(p){
    if(pendingClaim!==p||p.checking)return;if(Date.now()>=p.deadline){stopClaim('claimExpired');return;}p.checking=true;
    try{if(!await own(p.e)||pendingClaim!==p)return;const records=await client.devices();if(!await own(p.e)||pendingClaim!==p)return;
      if(records.some(d=>okayDevice(d)&&d.pcId===p.wanted&&d.enabled)){pendingClaim=null;await discover('claimRegistered');return;}
      if(p.replacement){
        const old=records.find(d=>okayDevice(d)&&d.pcId===p.replacement.pcId);
        if(!old||old.online||old.generation!==p.replacement.generation){stopClaim('replaceStale');return;}
      }
      if(Date.now()>=p.deadline){stopClaim('claimExpired');return;}status.textContent=p.replacement?t.replacePending:t.claimPending;
    }catch(err){if(pendingClaim===p&&p.e===epoch){if(Date.now()>=p.deadline){stopClaim('claimExpired');return;}status.textContent=err.message==='offline'?t.claimOffline:t.claimNetwork;}}
    finally{p.checking=false;if(pendingClaim===p)waitForClaim(p);}
  }
  async function pair(d){
    scrub();const e=epoch;operation=new AbortController();selected=d;
    const p={signal:operation.signal,deadline:Date.now()+115000,render:null};pendingPair=p;
    const proceed=deadline=>pairingForeground(p,Math.min(p.deadline,deadline??p.deadline));
    const waiting=()=>{if(document.hidden||pendingPair!==p)return;pairBox.hidden=false;pairBox.replaceChildren(el('h3',t.pairStep),el('p',t.pending),button(t.cancel,()=>{scrub();discover('pairCancelled');}));};
    // No second request can silently supersede an awaiting confirmation.
    refresh.disabled=true;p.render=waiting;waiting();
    try{
      if(!await proceed())throw Error('expired');
      await client.pair(d,{signal:p.signal,foreground:proceed,compare:async (code,deadline=p.deadline)=>{
        p.deadline=Math.min(p.deadline,deadline);
        if(!await proceed(p.deadline)||!/^[0-9A-F]{16}$/.test(String(code)))return false;
        return new Promise(resolve=>{
          const signal=p.signal;let done=false;let timeout;
          const finish=value=>{if(done)return;done=true;clearTimeout(timeout);signal.removeEventListener('abort',abort);p.render=waiting;waiting();resolve(value);};
          const abort=()=>finish(false);signal.addEventListener('abort',abort,{once:true});timeout=setTimeout(()=>finish(false),Math.max(0,p.deadline-Date.now()));
          p.render=()=>{if(done||document.hidden||pendingPair!==p)return;pairBox.hidden=false;pairBox.replaceChildren(el('h3',t.compare),el('strong',String(code).match(/.{4}/g).join(' '),{dir:'ltr',class:'remote-sas'}),el('p',t.compareInfo),el('small',t.pairLifecycle),button(t.match,async()=>{if(!document.hidden&&await proceed(p.deadline)&&!document.hidden)finish(true);},{class:'primary'}),button(t.mismatch,()=>finish(false)));};
          p.render();if(signal.aborted)abort();
        });
      }});
      if(!await proceed(p.deadline))throw Error('expired');
      pendingPair=null;
      if(await own(e))await connect(d);
    }catch(err){if(e===epoch){if(err.message==='revoked'||err.message==='expired'){scrub('pairCancelled');if(!document.hidden)await discover('pairCancelled');}else scrub(err.message==='offline'?'offline':err.message==='disabled'?'disabled':'unavailable');}}
  }
  async function revokeCurrent(){const d=selected,e=epoch;if(!d||!window.confirm(t.revokeConfirm)||!await own(e))return;clearView(d);suppressAuto(true);try{await client.revoke(d);if(e===epoch){scrub('revoked');await discover();}}catch{if(e===epoch)scrub('unavailable');}}
  async function connect(d){
    clearAllViews(d);scrub();const e=epoch;operation=new AbortController();selected=d;setupBox.hidden=true;status.textContent=t.wait;
    try{if(!await own(e))return;await client.connect(d,{signal:operation.signal});if(!await own(e))return;
      const info=await client.request('status',{}, {signal:operation.signal});if(!await own(e))return;
      semanticAvailability(info);renderCapable=info?.canRender===true;fileAuthorization(info);suppressAuto(false);status.textContent=t.connected;setupBox.hidden=true;settingsButton.hidden=false;resultsBox.hidden=false;if(!isMobile)query.focus();schedule(e);restoreView(d,info);
    }catch(err){if(e===epoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':err.message==='disabled'?'disabled':err.message==='rate-limited'?'rateLimited':'unavailable');}
  }
  function syncSearchMode(preserve=false){const supported=semanticSupported&&!['title','author'].includes(field.value);mode.options[1].disabled=mode.options[2].disabled=!supported;mode.value=supported?(preserve&&validMode(mode.value)?mode.value:preferredMode):'lexical';}
  function semanticAvailability(info){semanticSupported=info?.semanticAvailable===true;syncSearchMode(true);const n=v=>Number.isSafeInteger(v)&&v>=0?new Intl.NumberFormat(lang).format(v):null;const stats=[];if(info?.indexStatsSnapshot===true){for(const [key,label] of [['documents',t.documents],['pages',t.pages],['indexedFiles',t.indexIndexed],['ocrPending',t.indexOcr]]){const value=n(info[key]);if(value!==null)stats.push(label+': '+value);}}indexSummary.textContent=stats.length?t.indexSnapshot+' · '+stats.join(' · '):'';indexSummary.hidden=!stats.length;}
  function schedule(e){clearTimeout(timer);timer=setTimeout(async()=>{try{if(!await own(e))return;if(rasterFlight||fileFlight||client.isBusy?.()){schedule(e);return;}if(fileHandoff){clearFileHandoff();fileStatus.textContent=t.fileHandoffExpired;}const info=await client.request('status',{}, {signal:operation.signal});if(await own(e)){renderCapable=info?.canRender===true;fileAuthorization(info);semanticAvailability(info);if(!fileCapable&&current)clearFile('',true);else updateFile();if(!renderCapable&&current)clearRaster('originalDisabled');else updateOriginal();schedule(e);}}catch(err){if(e===epoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':err.message==='disabled'?'disabled':err.message==='rate-limited'?'rateLimited':'unavailable');}},15000);}
  function showHit(hit,ordinal){
    if(!handleOk(hit?.handle))return null;
    const item=el('article','',{class:'engine-result remote-result'}),body=el('div','',{class:'engine-result-body'});item.append(el('span',new Intl.NumberFormat(lang).format(ordinal),{class:'engine-result-index'}),body);
    const meta=hit.metadata||{};const title=(lang==='ru'&&textOf(hit.titleRu||meta.titleRu||meta.title_ru))||textOf(hit.title)||t.page;body.append(button(title,()=>openPage(hit.handle),{class:'open',dir:'auto'}));if(title!==hit.title&&hit.title)body.append(el('div',textOf(hit.title),{dir:'auto',class:'engine-original-title'}));body.append(el('small',[(lang==='ru'&&textOf(meta.author_ru))||textOf(hit.author),hit.year||meta.year,textOf(hit.genre||meta.genre||meta.section),hit.physical||textOf(hit.printed)].filter(Boolean).join(' · '),{dir:'auto',class:'engine-result-meta'}));if(lang==='ru'&&(hit.descriptionRu||meta.descriptionRu||meta.description_ru)){const desc=el('div','',{class:'engine-about'});desc.append(el('p',textOf(hit.descriptionRu||meta.descriptionRu||meta.description_ru),{dir:'auto'}));body.append(desc);}
    if(hit.snippet)body.append(el('p',textOf(hit.snippet),{dir:'auto',class:'engine-snippet'}));return item;
  }
  async function runSearch(at=0,{restoring=false,adjusted=false,skipPersist=false,specOverride=null}={}){
    if(!selected||resultsBox.hidden)return;
    // Explicit submission/pagination is immediate; a pending semantic filter
    // adjustment takes precedence over navigating an older result set.
    if(queuedFilterSpec){if(at>0&&!specOverride){at=0;specOverride=queuedFilterSpec;}cancelFilterSearch();}
    const e=epoch,id=++searchEpoch;rememberDisplayedSearch();searchDisplayed=false;
    clearPage();hits.replaceChildren();pagination.hidden=paginationBottom.hidden=true;count.textContent=restoring?t.searchRestore:t.wait;explanation.textContent='';
    const spec=specOverride||(at===0?searchSpec():lastQuery);if(!spec)return;
    if(!Number.isSafeInteger(at)||at<0||at>1000000)return;
    const flight={spec,at,id};pendingSearch=flight;
    try{if(!await own(e)||id!==searchEpoch)return;const r=await client.request('search',{...spec,offset:at},{signal:operation.signal});
      if(!await own(e)||id!==searchEpoch)return;if(!Array.isArray(r?.hits)||r.hits.length>spec.limit||r.hits.some(h=>!handleOk(h?.handle))||typeof r.more!=='boolean'||r.offset!==undefined&&r.offset!==at||r.limit!==undefined&&r.limit!==spec.limit||r.more===true&&r.nextOffset!==at+spec.limit)throw Error('searchIncompatible');
      if(at>0&&!adjusted){const known=r.indexCounts===true&&r.totalExact===true&&Number.isSafeInteger(r.total)&&r.total>=0;const target=known&&at>=r.total?Math.max(0,Math.floor((r.total-1)/spec.limit)*spec.limit):!known&&!r.hits.length&&r.more!==true?0:null;if(target!==null&&target<at)return runSearch(target,{restoring,adjusted:true,skipPersist,specOverride:spec});}
      lastQuery=spec;offset=at;searchDisplayed=true;displayBackup=null;if(status.textContent===t.searchRateLimited)status.textContent=t.connected;hits.replaceChildren(...r.hits.map((hit,i)=>showHit(hit,Number(r.skippedUnavailable)>0?i+1:at+i+1)).filter(Boolean));
      const actual=['lexical','hybrid','semantic'].includes(r.mode)?r.mode:null;
      const number=n=>new Intl.NumberFormat(lang).format(n),valid=n=>Number.isSafeInteger(n)&&n>=0;
      const exact=r.indexCounts===true&&r.totalExact===true&&valid(r.total);const unit=r.countUnit==='documents'?t.documents:r.countUnit==='pages'?t.pages:t.results;
      const skipped=valid(r.skippedUnavailable)?r.skippedUnavailable:0,scanned=valid(r.scanned)?r.scanned:r.hits.length;
      const range=r.hits.length&&!skipped&&scanned===r.hits.length?number(at+1)+'–'+number(at+r.hits.length):number(r.hits.length);
      count.textContent=(r.hits.length||r.more||skipped||scanned?unit+' · '+t.resultRange+' '+range:t.none)+(exact?' / '+number(r.total)+' '+t.indexLabel:'');
      const details=[];if(!exact){if(r.indexCounts===true&&valid(r.matchedPages))details.push((r.countScope==='semantic-shortlist'?t.rankedCount:t.partialCount)+' '+number(r.matchedPages)+' '+t.indexLabel);else details.push(t.unknownTotal);}
      if(r.indexCounts===true&&r.lexicalTotalExact===true&&valid(r.lexicalTotal)&&!(actual==='lexical'&&exact&&r.total===r.lexicalTotal))details.push(t.lexicalCount+': '+number(r.lexicalTotal)+' '+t.indexLabel);
      if(r.indexCounts===true&&valid(r.matchedDocuments)&&r.countUnit!=='documents')details.push(t.documents+': '+number(r.matchedDocuments)+' '+t.indexLabel);
      if(skipped)details.push(t.skipped+': '+number(skipped)+' · '+t.indexRange+' '+number(at+1)+'–'+number(at+scanned));
      if(actual)details.push(t.actualMode+': '+t[actual]+(actual!==spec.mode?' ('+t.requestedMode+': '+t[spec.mode]+')':''));
      if(r.capReached)details.push(t.limitReached);if(adjusted)details.push(t.searchAdjusted);explanation.textContent=details.join(' · ');
      followOffset=r.more===true?r.nextOffset:null;if(followOffset>1000000)followOffset=null;
      const page=Math.floor(at/spec.limit)+1,knownPages=exact?Math.min(Math.max(1,Math.ceil(r.total/spec.limit)),Math.floor(1000000/spec.limit)+1):null;
      pageIndex.textContent=t.page+' '+number(page)+(knownPages!==null?' / '+number(knownPages):'');jumpInput.value=String(page);jumpInput.max=knownPages===null?'':String(knownPages);jumpInput.hidden=jumpButton.hidden=knownPages===null||knownPages<2;
      prev.disabled=at===0;next.disabled=followOffset===null;prevBottom.disabled=prev.disabled;nextBottom.disabled=next.disabled;indexBottom.textContent=pageIndex.textContent;pagination.hidden=paginationBottom.hidden=prev.disabled&&next.disabled&&jumpInput.hidden;if(!skipPersist&&!(adjusted&&at>0&&exact&&at>=r.total))saveView(selected,spec,at);
    }catch(err){if(e===epoch&&id===searchEpoch){if(err.message==='operation-rate-limited'){if(await own(e)&&id===searchEpoch)restoreRateLimitedSearch();}else scrub(err.message==='searchIncompatible'?'searchIncompatible':err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':err.message==='disabled'?'disabled':err.message==='rate-limited'?'rateLimited':'unavailable');}}
    finally{if(pendingSearch===flight)pendingSearch=null;}
  }
  form.onsubmit=e=>{e.preventDefault();runSearch();};query.addEventListener('search',()=>{if(!query.value.trim())resetView();});
  field.onchange=()=>{syncSearchMode();scheduleFilterSearch();};mode.onchange=()=>{preferredMode=mode.value;scheduleFilterSearch();};pageSize.onchange=()=>{const n=Number(pageSize.value);if([25,50].includes(n)){limit=n;scheduleFilterSearch();}};
  async function openPage(handle){
    if(!handleOk(handle)||!selected)return;const e=epoch;clearPage();const id=pageEpoch;
    try{if(!await own(e))return;const r=await client.request('page',{handle},{signal:operation.signal});
      if(!await own(e)||id!==pageEpoch)return;if(typeof r?.text!=='string'||r.text.length>120000)throw Error('invalid');
      current=r;wholeOrder.hidden=r.canOrderDocument!==true;updateOriginal();updateFile();const source=verifiedSource(r);study.hidden=!source;studyStatus.textContent=source?t.studyNote:t.unsupported;const meta=r.metadata||{},originalTitle=textOf(r.title)||t.page;readTitle.textContent=(lang==='ru'&&textOf(meta.title_ru))||originalTitle;readerMeta.replaceChildren();if(readTitle.textContent!==originalTitle)readerMeta.append(el('div',originalTitle,{class:'engine-original-title',dir:'auto'}));const bib=[(lang==='ru'&&textOf(meta.author_ru))||textOf(r.author),textOf(meta.year),textOf(meta.section)].filter(Boolean).join(' · ');if(bib)readerMeta.append(el('small',bib,{class:'engine-result-meta',dir:'auto'}));if(lang==='ru'&&textOf(meta.description_ru))readerMeta.append(el('p',meta.description_ru,{class:'engine-about',dir:'auto'}));readerMeta.hidden=!readerMeta.children.length;locator.textContent=[r.physical?t.page+' '+r.physical:'',textOf(r.printed),r.needsOcr?t.ocr:''].filter(Boolean).join(' · ');paper.textContent=r.text;quick.hidden=!/[\u05d0-\u05ea]/u.test(r.text);
      previousPage.disabled=!handleOk(r.prev);nextPage.disabled=!handleOk(r.next);continuePage.hidden=!handleOk(r.continuation);read.hidden=false;if(read.showModal&&!read.open)read.showModal();paper.focus();
    }catch(err){if(e===epoch&&id===pageEpoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':err.message==='disabled'?'disabled':err.message==='rate-limited'?'rateLimited':'unavailable');}
  }
  async function openOriginal(){
    if(!renderAllowed()||rasterFlight||imageURL||fileFlight||fileCancelFlight||filePrepared||fileResult||!operation)return;
    const item=current,e=epoch,id=++rasterEpoch,signal=operation.signal;
    const flight={};rasterFlight=flight;original.disabled=true;originalCancel.hidden=originalProgress.hidden=false;originalText.hidden=true;originalProgress.max=1;originalProgress.value=0;originalStatus.textContent=t.originalStatus;
    const stillCurrent=async()=>id===rasterEpoch&&item===current&&renderAllowed()&&await own(e)&&id===rasterEpoch&&item===current;
    const mayCancel=async()=>!document.hidden&&e===epoch&&await own(e);
    try{
      const raster=await fetchRemoteOriginal({request:client.request.bind(client),handle:item.handle,signal,stillCurrent,mayCancel,onProgress(done,total){if(id!==rasterEpoch||item!==current)return;originalProgress.max=total;originalProgress.value=done;originalStatus.textContent=t.originalStatus+' '+Math.floor(done*100/total)+'%';}});
      if(!await stillCurrent())return;
      imageURL=URL.createObjectURL(raster.blob);originalImage.src=imageURL;
      if(typeof originalImage.decode==='function')await originalImage.decode();
      if(!await stillCurrent())return;
      if(originalImage.naturalWidth&&originalImage.naturalHeight&&(originalImage.naturalWidth!==raster.width||originalImage.naturalHeight!==raster.height))throw Error('original-invalid');
      clearTranslation();quick.hidden=true;paper.hidden=true;study.hidden=studyStatus.hidden=true;originalImage.hidden=false;originalText.hidden=false;originalProgress.hidden=originalCancel.hidden=true;originalStatus.textContent=t.originalVerified;
    }catch(err){
      if(e!==epoch||id!==rasterEpoch||item!==current)return;
      if(['account','revoked','offline','expired','unavailable'].includes(err.message)){scrub(err.message==='account'?'hidden':err.message);return;}
      clearRaster(err.message==='original-cancelled'?'originalCancelled':'originalUnavailable');
    }finally{if(rasterFlight===flight){rasterFlight=null;updateOriginal();if(e===epoch&&active&&!destroyed&&!document.hidden)schedule(e);}}
  }
  async function printOriginalPage(){
    if(printFlight||!renderAllowed()||!operation||!read.open||document.hidden)return;
    const currentItem=current,e=epoch,signal=operation.signal,flight={};printFlight=flight;updateOriginal();
    try{
      if(!imageURL)await openOriginal();
      const id=rasterEpoch,url=imageURL;const valid=()=>!!url&&url===imageURL&&id===rasterEpoch&&currentItem===current&&e===epoch&&renderAllowed()&&read.open&&!document.hidden&&!signal.aborted;
      if(!valid()||!await own(e)||!valid())return;
      originalStatus.textContent=printCopy.pending;
      const live=await client.request('status',{}, {signal});if(!valid()||!await own(e)||!valid())return;
      if(live?.canRender!==true){renderCapable=false;clearRaster('originalDisabled');return;}
      const sheet=el('section','',{id:'enginePrintSheet'}),img=el('img','',{src:url,alt:t.original});printSheet=sheet;sheet.append(img);document.body.append(sheet);
      if(typeof img.decode==='function')await img.decode();if(!valid()||!await own(e)||!valid())return;
      document.body.classList.add('engine-printing');originalStatus.textContent=t.originalVerified;window.print();
    }catch(err){if(e===epoch&&current===currentItem){if(['revoked','offline','expired','unavailable','account'].includes(err.message))scrub(err.message==='account'?'hidden':err.message);else originalStatus.textContent=printCopy.failed;}}
    finally{printSheet?.remove();printSheet=null;document.body.classList.remove('engine-printing');if(printFlight===flight){printFlight=null;updateOriginal();}}
  }
  function fileAuthorization(info){serverFileEnabled=typeof info?.serverFileEnabled==='boolean'?info.serverFileEnabled:null;pcFilePermission=info?.canDownload===true;fileCapable=serverFileEnabled===true&&pcFilePermission;return fileCapable;}
  function fileBlockReason(){if(serverFileEnabled===false)return 'fileServerDisabled';if(serverFileEnabled!==true)return 'fileServerUnknown';if(!pcFilePermission||current?.downloadReason==='permission')return 'filePermission';if(current?.downloadReason==='size')return 'fileSizeCap';if(current?.downloadReason==='unsupported')return 'fileUnsupported';return 'fileSourceUnavailable';}
  function fileBlocked(err){if(err.message==='file-server-disabled'||err.message==='file-server-unavailable'){serverFileEnabled=err.message==='file-server-disabled'?false:null;fileCapable=false;clearFile(fileBlockReason(),false);return true;}return false;}
  function fileAllowed(){return !!current&&current.canDownload===true&&fileCapable===true&&handleOk(current.handle);}
  function updateFile(){filePrepare.disabled=!fileAllowed()||!!fileFlight||!!fileCancelFlight||!!rasterFlight||!!filePrepared||!!fileResult;fileHint.textContent=current&&!fileAllowed()?t[fileBlockReason()]:'';}
  function clearFile(reason='',cancel=true){
    clearFileHandoff();const old=filePrepared,running=fileFlight,e=epoch,signal=operation?.signal;fileEpoch++;filePrepared=fileResult=null;disposeOriginalPlan(fileViewerPlan);fileViewerPlan=null;
    clearTimeout(fileTimer);fileTimer=null;if(fileUrl){URL.revokeObjectURL(fileUrl);fileUrl='';}
    fileInfo.textContent='';fileConsent.hidden=true;fileProgress.hidden=fileConfirm.hidden=fileSave.hidden=fileOpen.hidden=fileViewerHint.hidden=true;fileViewerHint.textContent='';fileProgress.value=0;fileSave.disabled=fileOpen.disabled=false;
    fileBox.hidden=!reason;fileStatus.textContent=reason?t[reason]||t.fileFailed:'';
    fileCancel.hidden=!!reason;updateFile();updateOriginal();
    if(cancel&&old&&!running&&signal&&!signal.aborted&&!document.hidden&&active&&!destroyed&&e===epoch&&typeof client.cancelFile==='function'){const pending={};fileCancelFlight=pending;updateFile();updateOriginal();client.cancelFile(old.transferId,{signal}).catch(()=>{}).finally(()=>{if(fileCancelFlight===pending){fileCancelFlight=null;updateFile();updateOriginal();}});}
  }
  function showFileManifest(m){fileBox.hidden=false;fileInfo.textContent=m.filename+' · '+new Intl.NumberFormat(lang).format(m.totalBytes)+' B';fileInfo.dir='auto';fileConsent.hidden=false;fileStatus.textContent='';fileConfirm.hidden=false;fileCancel.hidden=false;fileProgress.hidden=fileSave.hidden=fileOpen.hidden=fileViewerHint.hidden=true;}
  async function prepareFile(){
    if(!fileAllowed()||fileFlight||fileCancelFlight||rasterFlight||filePrepared||fileResult||!operation)return;
    clearFile('',false);const item=current,e=epoch,id=fileEpoch,signal=operation.signal,flight={};fileFlight=flight;updateFile();updateOriginal();
    fileBox.hidden=false;fileCancel.hidden=false;fileStatus.textContent=t.filePreparing;
    try{if(!await own(e)||id!==fileEpoch||item!==current)return;const live=await client.request('status',{}, {signal});if(!await own(e)||id!==fileEpoch||item!==current)return;if(!fileAuthorization(live)){clearFile(fileBlockReason(),false);return;}const raw=await client.request('file_prepare',{handle:item.handle},{signal});let m;try{m=fileManifest(raw);}catch(error){if(typeof raw?.transferId==='string'&&idPattern.test(raw.transferId)&&e===epoch&&!signal.aborted&&!document.hidden)await client.cancelFile(raw.transferId,{signal});throw error;}
      if(!await own(e)||id!==fileEpoch||item!==current||!fileAllowed()){if(e===epoch&&!signal.aborted&&!document.hidden)await client.cancelFile(m.transferId,{signal});return;}
      if(Date.now()>=m.expiresAt*1000)throw Error('file-expired');filePrepared=m;showFileManifest(m);
    }catch(err){if(e===epoch&&id===fileEpoch&&item===current){if(fileBlocked(err))return;if(['account','revoked','offline','expired','unavailable'].includes(err.message))scrub(err.message==='account'?'hidden':err.message);else clearFile(err.message==='file-expired'?'fileExpired':'fileFailed');}}
    finally{if(fileFlight===flight){fileFlight=null;updateFile();updateOriginal();}}
  }
  async function confirmFile(){
    const m=filePrepared,item=current,e=epoch,id=fileEpoch;if(!m||!item||fileFlight||fileCancelFlight||rasterFlight||!fileAllowed()||!operation)return;
    const flight={},signal=operation.signal;fileFlight=flight;fileConfirm.hidden=true;fileConsent.hidden=true;fileProgress.hidden=false;fileProgress.max=m.totalBytes;fileProgress.value=0;fileStatus.textContent=t.fileProgress;
    updateFile();updateOriginal();const isCurrent=()=>id===fileEpoch&&item===current&&fileAllowed()&&e===epoch&&!document.hidden&&active&&!destroyed;const stillCurrent=async()=>isCurrent()&&await own(e)&&isCurrent();
    try{if(!await stillCurrent())return;const result=await client.downloadFile(m,{signal,stillCurrent,isCurrent,batchLocalChecks:true,onProgress(done,total){if(id!==fileEpoch||item!==current)return;fileProgress.max=total;fileProgress.value=done;fileStatus.textContent=t.fileProgress+' '+new Intl.NumberFormat(lang).format(done)+' / '+new Intl.NumberFormat(lang).format(total)+' B';}});
      if(!await stillCurrent())return;if(!(result?.blob instanceof Blob)||result.blob.type!=='application/octet-stream'||result.blob.size!==m.totalBytes||result.filename!==m.filename||result.totalBytes!==m.totalBytes||result.sha256!==m.sha256)throw Error('file-invalid');
      // No result controls are exposed on a stale PC permission snapshot.
      const live=await client.request('status',{}, {signal});if(!await stillCurrent())return;
      if(!fileAuthorization(live)){clearFile(fileBlockReason(),false);return;}
      const verified={...result,mime:m.mime},viewer=await inspectVerifiedOriginal(verified);if(!await stillCurrent()){disposeOriginalPlan(viewer);return;}
      filePrepared=null;fileResult=verified;fileViewerPlan=viewer.kind?viewer:null;fileProgress.hidden=true;fileSave.hidden=false;fileOpen.hidden=!fileViewerPlan;fileViewerHint.hidden=false;fileViewerHint.textContent=fileViewerPlan?t.fileViewerHint+(fileViewerPlan.kind==='pdf'?' '+printCopy.pdf:''):viewer.reason==='invalid'?t.fileViewerInvalid:t.fileViewerUnsupported;fileStatus.textContent=t.fileVerified;
    }catch(err){if(e===epoch&&id===fileEpoch&&item===current){if(fileBlocked(err))return;if(['account','revoked','offline','expired','unavailable','file-transport','file-hash','file-invalid','file-expired'].includes(err.message)){scrub(err.message==='account'?'hidden':err.message==='file-expired'?'fileExpired':err.message==='file-hash'||err.message==='file-invalid'||err.message==='file-transport'?'fileFailed':err.message);return;}clearFile(err.message==='file-cancelled'?'fileCancelled':err.message==='file-expired'?'fileExpired':'fileFailed',false);}}
    finally{if(fileFlight===flight){fileFlight=null;updateFile();updateOriginal();if(e===epoch&&active&&!destroyed&&!document.hidden)schedule(e);}}
  }
  // Safari can expire a user gesture while fresh owner and PC checks are in
  // flight. Only a verified, current immutable file can get a one-use 2s
  // continuation for a SECOND explicit gesture. Never extend the parent lease,
  // open a foreground blank tab before consent, or replay a denied operation.
  const HANDOFF_MS=2000;
  const currentFileGate=(g)=>!!g&&g.owner===owner&&g.device===selected&&g.epoch===epoch&&g.id===fileEpoch&&g.result===fileResult&&g.plan===fileViewerPlan&&g.signal===operation?.signal&&!!g.signal&&!g.signal.aborted&&fileAllowed()&&active&&!destroyed&&!document.hidden;
  function guardCurrent(g){try{return typeof g.guard==='function'&&g.guard()===true;}catch{return false;}}
  function clearFileHandoff(){fileHandoff=null;clearTimeout(fileHandoffTimer);fileHandoffTimer=null;fileOpen.textContent=t.fileOpen;fileSave.textContent=t.fileSave;}
  function armFileHandoff(g,kind){
    clearFileHandoff();if(!currentFileGate(g)||!guardCurrent(g)||!Number.isFinite(g.checkedAt)||performance.now()-g.checkedAt>=HANDOFF_MS)return false;
    const ticket={...g,kind,deadline:g.checkedAt+HANDOFF_MS};fileHandoff=ticket;
    (kind==='open'?fileOpen:fileSave).textContent=kind==='open'?t.fileOpenNow:t.fileSaveNow;
    fileStatus.textContent=kind==='open'?t.fileOpenReady:t.fileSaveReady;
    fileHandoffTimer=setTimeout(()=>{if(fileHandoff!==ticket)return;clearFileHandoff();if(currentFileGate(ticket))fileStatus.textContent=t.fileHandoffExpired;},Math.max(0,ticket.deadline-performance.now()));return true;
  }
  function consumeFileHandoff(kind,event){
    const ticket=fileHandoff;clearFileHandoff();if(!ticket||ticket.kind!==kind||event?.isTrusted!==true||navigator.userActivation?.isActive===false||performance.now()>=ticket.deadline||!currentFileGate(ticket)||!guardCurrent(ticket))return false;
    releaseVerifiedFile(ticket,kind,false);return true;
  }
  function releaseVerifiedFile(g,kind,allowRetry=true){
    if(!currentFileGate(g)||g.guard&&!guardCurrent(g))return;
    if(kind==='open'){
      const opened=openVerifiedOriginalTab(g.plan);
      if(!opened.ok){
        if((opened.reason==='gesture'||opened.reason==='popup')&&allowRetry&&armFileHandoff(g,kind))return;
        if(opened.reason==='unsupported'){disposeOriginalPlan(fileViewerPlan);fileViewerPlan=null;fileOpen.hidden=true;fileViewerHint.textContent=t.fileViewerUnavailable;fileStatus.textContent=t.fileVerified;return;}
        fileStatus.textContent=opened.reason==='gesture'?t.fileViewerGesture:opened.reason==='popup'?t.fileViewerPopup:t.fileViewerInvalid;return;
      }
      fileResult=null;fileViewerPlan=null;clearPage();return;
    }
    const a=document.createElement('a');if(!('download' in a)){fileStatus.textContent=t.fileViewerUnavailable;return;}
    if(navigator.userActivation?.isActive===false){if(!allowRetry||!armFileHandoff(g,kind))fileStatus.textContent=t.fileGesture;return;}
    try{if(fileUrl)URL.revokeObjectURL(fileUrl);fileUrl=URL.createObjectURL(g.result.blob);a.href=fileUrl;a.download=g.result.filename;a.rel='noopener';a.hidden=true;document.body.append(a);a.click();a.remove();fileResult=null;disposeOriginalPlan(fileViewerPlan);fileViewerPlan=null;fileSave.hidden=fileOpen.hidden=fileViewerHint.hidden=true;fileCancel.hidden=true;fileStatus.textContent=t.fileSaved;clearTimeout(fileTimer);fileTimer=setTimeout(()=>{if(fileUrl){URL.revokeObjectURL(fileUrl);fileUrl='';}},30000);updateFile();}
    catch{a.remove();clearFile('fileFailed',false);}
  }
  async function fileGesture(kind,event){
    const g={owner,device:selected,epoch,id:fileEpoch,result:fileResult,plan:fileViewerPlan,signal:operation?.signal};
    if(event?.isTrusted!==true||!g.result||kind==='open'&&!g.plan||!g.signal||!currentFileGate(g)||(kind==='open'?fileOpen:fileSave).disabled)return;
    if(consumeFileHandoff(kind,event))return;
    fileOpen.disabled=fileSave.disabled=true;fileStatus.textContent=t.fileRecheck;
    try{
      if(!await own(g.epoch)||!currentFileGate(g))return;
      const live=await client.request('status',{}, {signal:g.signal});g.checkedAt=performance.now();g.guard=client.handoffGuard?.();
      if(!await own(g.epoch)||!currentFileGate(g))return;
      if(!fileAuthorization(live)){clearFile(fileBlockReason(),false);return;}
      releaseVerifiedFile(g,kind,event?.isTrusted===true);
    }catch(err){if(g.epoch===epoch&&g.id===fileEpoch)scrub(err.message==='account'?'hidden':err.message==='offline'?'offline':err.message==='revoked'?'revoked':err.message==='expired'?'expired':'fileFailed');}
    finally{if(g.id===fileEpoch)fileOpen.disabled=fileSave.disabled=false;}
  }
  const saveFile=event=>fileGesture('save',event),openFile=event=>fileGesture('open',event);

  read.oncancel=event=>{event.preventDefault();clearPage();};read.onclose=()=>{if(current&&!read.open)clearPage();};
  async function studyWholeDocument(){const item=current,e=epoch;if(!item||item.canOrderDocument!==true||!handleOk(item.handle)||!await own(e)||item!==current)return;await openRemoteDocumentOrder({ownerId:owner,lang,current:item,verifyOwner:async()=>item===current&&await own(e),request:(op,args,signal)=>{if(e!==epoch||op!=='document_cancel'&&item!==current)throw Error('expired');return client.request(op,args,{signal});}});}
  function verifiedSource(page){const v=page?.lessonSource;return v&&!page.needsOcr&&/^[0-9a-f]{64}$/.test(v.sha256)&&typeof v.documentId==='string'&&v.documentId.length<=160&&v.documentId.length>0&&typeof v.editionId==='string'&&v.editionId.length<=160&&v.editionId.length>0&&typeof v.anchor==='string'&&v.anchor.length>0&&v.anchor.length<=160&&!page.continuation&&!page.truncated&&typeof page.text==='string'&&page.text.length>0&&page.text.length<=24000&&page.text.split(/\r?\n/).length<=1000&&/[\u05d0-\u05ea]/u.test(page.text)?v:null;}

  function clearTranslation(){
    previewEpoch++;previewAbort?.abort();previewAbort=null;previewSource='';previewItem=null;previewPanel.hidden=true;
    previewStatus.textContent=previewOutput.textContent=previewSnippet.textContent=previewHint.textContent='';
    copyPassage.hidden=googlePreview.hidden=true;copyPassage.disabled=googlePreview.disabled=quick.disabled=false;
  }
  function previewCurrent(item,e,id){return active&&!destroyed&&!document.hidden&&!read.hidden&&!paper.hidden&&!!operation&&!operation.signal.aborted&&item===current&&e===epoch&&id===previewEpoch;}
  async function translatePreview(){
    const item=current,e=epoch,range=selection;
    if(!item||quick.hidden||paper.hidden||document.hidden)return;
    const chosen=range?item.text.slice(range.start,range.end):item.text;
    clearTranslation();const id=previewEpoch;previewPanel.hidden=false;
    if(!/[\u05d0-\u05ea]/u.test(chosen)||chosen.length>24000){previewStatus.textContent=previewCopy.limit;return;}
    if(!await own(e)||!previewCurrent(item,e,id))return;
    // Local preview can use a displayed page; external disclosure and clipboard
    // are restricted to an explicitly selected proper subrange, never a file.
    if(range&&chosen.length<item.text.length&&chosen.length<=4000){previewSource=chosen;previewItem=item;previewSnippet.textContent=chosen;copyPassage.hidden=googlePreview.hidden=false;}
    else previewHint.textContent=previewCopy.select;
    quick.disabled=true;previewStatus.textContent=previewCopy.loading;
    const controller=new AbortController();previewAbort=controller;let instance;
    const valid=()=>previewCurrent(item,e,id)&&!controller.signal.aborted;
    try{
      const api=globalThis.Translator,config={sourceLanguage:'he',targetLanguage:'ru'};
      if(!api?.availability||!api?.create)throw Error('unsupported');
      const ready=await api.availability(config);if(!valid())return;
      if(!['available','downloadable','downloading'].includes(ready))throw Error('unsupported');
      instance=await api.create({...config,signal:controller.signal,monitor(m){m.addEventListener('downloadprogress',event=>{if(valid())previewStatus.textContent=previewCopy.loading+' '+Math.round(event.loaded*100)+'%';});}});
      const output=[];let remaining=chosen;
      while(remaining.length){
        if(!valid())return;
        let end=Math.min(3000,remaining.length);
        if(end<remaining.length){const boundary=Math.max(remaining.lastIndexOf('\n',end),remaining.lastIndexOf(' ',end));if(boundary>=500)end=boundary+1;if(/[\ud800-\udbff]/.test(remaining.charAt(end-1)))end--;}
        output.push(await instance.translate(remaining.slice(0,end),{signal:controller.signal}));remaining=remaining.slice(end);
      }
      if(!valid()||!await own(e)||!valid())return;
      previewOutput.textContent=output.join('\n');previewStatus.textContent=previewCopy.privacy;
    }catch(error){if(valid())previewStatus.textContent=error.message==='unsupported'?previewCopy.unsupported:previewCopy.failed;}
    finally{instance?.destroy?.();if(valid()){quick.disabled=false;previewAbort=null;}}
  }
  async function disclosePreview(external){
    const item=previewItem,e=epoch,id=previewEpoch,chosen=previewSource;
    if(!chosen||chosen.length>4000||!previewCurrent(item,e,id)||previewPanel.hidden)return;
    if(!await own(e)||!previewCurrent(item,e,id))return;
    if(external){
      // Authenticate the still-active PC session before any external disclosure.
      try{await client.request('status',{},{signal:operation.signal});}catch(error){if(previewCurrent(item,e,id))scrub(error.message==='revoked'?'revoked':'unavailable');return;}
      if(!await own(e)||!previewCurrent(item,e,id))return;
      const confirmedAt=performance.now();
      if(!window.confirm(previewCopy.consent)||!previewCurrent(item,e,id))return;
      // A native confirmation may remain open while authorization expires.
      if(performance.now()-confirmedAt>2000){try{await client.request('status',{},{signal:operation.signal});}catch(error){if(previewCurrent(item,e,id))scrub(error.message==='revoked'?'revoked':'unavailable');return;}}
      if(!await own(e)||!previewCurrent(item,e,id))return;
      const url=new URL('https://translate.google.com/');url.searchParams.set('sl','he');url.searchParams.set('tl','ru');url.searchParams.set('op','translate');url.searchParams.set('text',chosen);
      const a=el('a','',{href:url.href,target:'_blank',rel:'noopener noreferrer',referrerpolicy:'no-referrer'});document.body.append(a);a.click();a.remove();
    }else{
      try{await navigator.clipboard.writeText(chosen);if(previewCurrent(item,e,id))previewStatus.textContent=previewCopy.copied;}
      catch{if(previewCurrent(item,e,id))previewStatus.textContent=previewCopy.copyFail;}
    }
  }
  async function studyPage(){const item=current,source=verifiedSource(item),e=epoch;if(!source||lessonOpened||!await own(e)||item!==current)return;lessonOpened=true;try{await requestLesson({ownerId:owner,lang,documentId:source.documentId,editionId:source.editionId,sha256:source.sha256,start:selection?.start||0,end:selection?.end??item.text.length,page:{text:item.text,anchor:source.anchor,endAnchor:source.endAnchor!==source.anchor?source.endAnchor:undefined,physical:source.physical,printed:source.printed}});}finally{lessonOpened=false;}}
  return {available,activate(){if(destroyed)return;active=true;panel.hidden=false;discover('',true);},deactivate(){active=false;resumeAfterHide=false;panel.hidden=true;scrub();},destroy({forget=false}={}){if(forget)clearAllViews();destroyed=true;active=false;scrub();document.removeEventListener('visibilitychange',visibility);document.removeEventListener('selectionchange',rememberSelection);window.removeEventListener('pagehide',pagehide);window.removeEventListener('pageshow',pageshow);panel.remove();}};
}
