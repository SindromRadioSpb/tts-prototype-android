import {$,visibilityInfo,lang,keys,language,localeNames,storage,dictionary,t,el,div,p,hint,button,select,link,library,
  focus,confirmAction,sections} from './ui.js?v=1134';
import {mainPage,offerPage,welcome} from './views.js?v=1134';
import {openPractice,finishTopic} from './today.js?v=1134';

dictionary({
  permissionMoved:'Список получателей изменился. Сверьте его перед повторным подтверждением. Введённые данные остались на экране.|The list of recipients changed. Check it before confirming again. Your edits are still on screen.|רשימת העוזרים המורשים השתנתה. בדקו אותה לפני אישור נוסף. העריכות נשמרו על המסך.',
  skip:'К плану|Skip to plan|לתוכנית',
  switchTheme:'Сменить тему|Switch theme|החלפת ערכת צבעים',
  language:'Язык|Language|שפה',
  privacy:'Конфиденциальность|Privacy|פרטיות',
  refresh:'Обновить|Refresh|רענון',
  retry:'Повторить|Try again|ניסיון נוסף',
  discard:'Выйти без сохранения?|Leave without saving?|לצאת ללא שמירה?',
  lost:'Изменения на этом экране ещё не сохранены.|Your changes on this screen have not been saved.|השינויים במסך זה עדיין לא נשמרו.',
  leave:'Выйти|Leave|יציאה',
  saving:'Сохраняю…|Saving…|מתבצעת שמירה…',
  saved:'Сохранено|Saved|נשמר',
  loading:'Открываю план…|Opening your plan…|טעינת התוכנית…',
  verify:'Подтверждаю вход…|Checking your account…|בדיקת חשבון…',
  checkSaved:'Не удалось подтвердить сохранение. Откройте актуальную версию перед повтором.|Could not confirm the save. Check the current plan before trying again.|לא ניתן לאמת את השמירה. בדקו את התוכנית העדכנית לפני ניסיון נוסף.',
  savedRefresh:'Изменение принято. Обновите страницу, чтобы увидеть результат.|Saved. Refresh to see your changes.|השינוי נשמר. רעננו את העמוד להצגת התוצאה.',
  problem:'Не удалось загрузить данные. Проверьте подключение и повторите.|Could not load the data. Check your connection and retry.|טעינת הנתונים נכשלה. בדקו את החיבור ונסו שוב.',
  changed:'План изменился в другом окне. Сверьте обе версии. Текст на этом экране пока сохранён только во вкладке.|The plan changed in another window. Compare both versions. Your edits are only in this tab.|התוכנית השתנתה בחלון אחר. השוו בין הגרסאות. העריכות שמורות כרגע רק בכרטיסייה זו.',
  unavailable:'Предложение недоступно. Возможно, оно уже принято, отклонено или срок доступа истёк.|Proposal unavailable. It may have been accepted, declined or expired.|ההצעה אינה זמינה. ייתכן שכבר אושרה, נדחתה או שפג תוקפה.',
  signAgain:'Учётная запись изменилась или вход истёк. Откройте план заново.|Account changed or sign-in expired. Open the plan again.|החשבון השתנה או שהחיבור פג. פתחו שוב את התוכנית.',
  notFound:'План больше недоступен.|The plan is no longer available.|התוכנית אינה זמינה עוד.',
  address:'Проверьте ссылку. Вставьте адрес открытого урока LinguistPro или оставьте только название материала.|Check the link. Paste the address of an open LinguistPro lesson or keep only the title.|בדקו את הקישור. הדביקו כתובת שיעור פתוח ב־LinguistPro או השאירו רק שם.',
  tooLarge:'Программа слишком большая. Разделите её на несколько планов.|Program too large. Split it into smaller plans.|התוכנית גדולה מדי. פצלו אותה לתוכניות קטנות יותר.',
  limit:'У вас уже 12 планов. Можно дополнить один из них.|You already have 12 plans. You can extend an existing one.|יש לכם כבר 12 תוכניות. אפשר להרחיב תוכנית קיימת.',
  incorrect:'Проверьте заполненные поля. Уберите лишние символы и повторите.|Check your input, remove extra characters and try again.|בדקו את השדות, הסירו תווים מיותרים ונסו שוב.',
  wait:'Слишком много запросов. Повторите через минуту.|Too many requests. Try again in a minute.|יותר מדי בקשות. נסו שוב בעוד דקה.',
  busy:'Подбор ещё выполняется. Повторите чуть позже.|Selection is still running. Try again shortly.|הבחירה עדיין מתבצעת. נסו שוב בעוד רגע.',
  accessChanged:'Доступ к материалам изменился. Проверьте настройки.|Material access changed. Check your settings.|הגישה לחומרים השתנתה. בדקו את ההגדרות.',
  recorded:'Итог записан. Следующий шаг обновлён.|Result saved. Your next step has been updated.|התוצאה נשמרה. הצעד הבא עודכן.',
  sessionSaved:'Занятие записано. Наставник продолжит с этого места.|Session saved. Your tutor will continue from here.|המפגש נשמר. המורה ימשיך מכאן.',
  sessionForgotten:'Запись удалена.|Entry deleted.|הרשומה נמחקה.',
  stopped:'Место остановки сохранено. Можно продолжить здесь или в подключённом чате.|Checkpoint saved. Continue here or in your connected chat.|נקודת העצירה נשמרה. אפשר להמשיך כאן או בשיחה מחוברת.',
  rejected:'Черновик отклонён|Draft declined|הטיוטה נדחתה',
  removed:'План удалён|Plan deleted|התוכנית נמחקה',
  fresh:'Сверить с актуальным планом|Compare with latest plan|השוואה לתוכנית העדכנית'
});
const errors={ENTRY_NOT_FOUND:'changed',BAD_STEP_ID:'changed',PLAN_AUDIENCE_CHANGED:'permissionMoved',BAD_POSITION:'invalidPosition',DRAFT_STALE:'draftConflict',DRAFT_MISSING:'draftMissing',BAD_DRAFT:'draftInvalid',PRACTICE_NOT_FOUND:'practiceGone',
  DRAFT_LIMIT:'draftLimit',VERSION_MISSING:'versionMissing',OPERATION_CONFLICT:'changed',BAD_TARGETS:'targetOrder',EXERCISE_CHANGED:'exerciseChanged',PLAN_STALE:'changed',PLAN_PAUSED:'changed',HISTORY_PROTECTED:'changed',WRONG_LESSON:'changed',
  PLAN_NOT_FOUND:'notFound',BAD_PLAN_INPUT:'incorrect',BAD_MATERIAL_LINK:'address',BAD_SCHEDULE:'datesWrong',
  OFFER_UNAVAILABLE:'unavailable',PLAN_LIMIT:'limit',PLAN_TOO_LARGE:'tooLarge',PLAN_ACCESS_CHANGED:'accessChanged',
  PLAN_BUSY:'busy',SESSION:'signAgain',UNSURE:'checkSaved',SAVED:'savedRefresh',RATE:'wait'};
// The plan keeps its results and settings inside: the row of sections stays short.
const tabs={today:'play',lessons:'mark-room',program:'calendar',life:'play',course:'note',results:'chart',settings:'settings'};
const inPlan=['program','life','course','results','settings'];
const base='/api/me/learning-plan';
const url=new URL(location.href);
const main=$('content'),note=$('status'),feedback=$('feedback');
const preferDark=matchMedia('(prefers-color-scheme: dark)').matches;
document.documentElement.dataset.theme=storage.get('lp.plan.theme')==='dark'||
  (!storage.get('lp.plan.theme')&&preferDark)?'dark':'light';
let session=null,version=0,authTicket=0,channel,lastLoaded=0;
try{channel=new BroadcastChannel('lp-mentor-refresh');}catch{/* refresh manually */}
const hasTab=x=>Object.hasOwn(tabs,x);
const firstTab=url.searchParams.get('view');
const offerId=url.searchParams.get('offer');
const draftId=url.searchParams.get('draft');
const previousVersion=url.searchParams.get('version');
const inspectId=url.searchParams.get('inspect');
// A link from a start screen or a refreshed practice page.
const topicId=url.searchParams.get('topic'),readyId=url.searchParams.get('ready');
if(/^[a-z0-9:.-]{1,80}$/.test(topicId||'')){
  // Earlier links to a topic lead to its page.
  const page=new URL('/grammar/',location.origin);
  if(topicId!=='all')page.searchParams.set('topic',topicId);
  if(url.searchParams.has('lang'))page.searchParams.set('lang',lang);
  location.replace(page.href);
}
const finished=url.searchParams.get('finish')==='1';
const wanted=/^[a-z0-9-]{1,80}$/.test(readyId||'')?{lesson:readyId,from:Number(url.searchParams.get('day')||url.searchParams.get('stage'))||1}:null;
function setLocation(){
  const here=new URL('/plan/',location.origin);
  if(url.searchParams.has('lang'))here.searchParams.set('lang',lang);
  if(a.tab!=='today')here.searchParams.set('view',a.tab);
  if(a.board?.offer)here.searchParams.set('offer',a.board.offer.id);
  else if(a.board?.draft)here.searchParams.set('draft',a.board.draft.id);
  else if(a.board?.version){
    here.searchParams.set('inspect',a.board.plan.id);here.searchParams.set('version',a.board.version.revision);
  }else if(a.board?.plan?.state==='paused')here.searchParams.set('inspect',a.board.plan.id);
  history.replaceState(null,'',here.href);
}
function clearMessage(){
  feedback.hidden=true;feedback.replaceChildren();note.textContent='';
}
function fail(err){
  const key=errors[err.code]||'problem';
  if(key==='signAgain')return lock();
  feedback.replaceChildren(p(t(key)));
  if(key==='draftConflict'&&a.board?.draft){
    feedback.append(link(t('compareDraft'),'/plan/?draft='+a.board.draft.id,'btn secondary',null,true));
    if(a.copyDraft)feedback.append(button(t('draftSeparate'),a.copyDraft,'secondary'));
  }
  if(['unavailable','notFound','draftMissing','versionMissing'].includes(key))feedback.append(link(t('expired'),'/plan/','btn secondary'));
  if(['changed','checkSaved'].includes(key))feedback.append(link(t('fresh'),'/plan/','btn secondary',null,true));
  if(['changed','checkSaved','savedRefresh'].includes(key))feedback.append(button(t('refresh'),()=>a.reload(),'quiet'));
  if(!session||!a.board)feedback.append(button(t('retry'),()=>location.reload(),'quiet'));
  feedback.hidden=false;note.textContent='';focus(feedback);
}
function lock(){
  ++version;++authTicket;session=null;
  a.board=null;a.dirty=false;a.busy=false;a.copyDraft=null;pending=null;
  $('confirm').close();$('confirm').replaceChildren();
  document.querySelectorAll('.printOnly').forEach(x=>x.remove());
  main.replaceChildren();main.inert=false;main.setAttribute('aria-busy','false');
  clearMessage();headers();
  delete document.body.dataset.mask;
  feedback.replaceChildren(p(t('signAgain')),link(t('expired'),'/plan/','btn primary'));feedback.hidden=false;
}
async function get(url,payload,csrf,write=false,operation){
  const headers={Accept:'application/json'};
  if(csrf)headers['X-LP-CSRF']=csrf;
  if(operation)headers['X-LP-Operation']=operation;
  if(write&&a.board?.audience)headers['X-LP-Plan-Audience']=a.board.audience;
  const init={headers,cache:'no-store',credentials:'same-origin',mode:'same-origin',redirect:'error'};
  if(payload){init.method='POST';headers['Content-Type']='application/json';init.body=JSON.stringify(payload);}
  const abort=new AbortController();
  const timer=setTimeout(()=>abort.abort(),35000);
  let res,data;
  try{
    res=await fetch(url,{...init,signal:abort.signal});
    data=await res.json().catch(()=>null);
  }catch{throw {code:write?'UNSURE':'OFFLINE'};}
  finally{clearTimeout(timer);}
  if(res.status===401||res.status===403&&!data?.error?.startsWith?.('PLAN_'))throw {code:'SESSION'};
  if(!res.ok||!data?.ok){
    if(res.status===429&&data?.error!=='PLAN_BUSY')throw {code:'RATE'};
    if(res.status===413)throw {code:'PLAN_TOO_LARGE'};
    throw {code:errors[data?.error]?data.error:write?'UNSURE':'OFFLINE'};
  }
  return data;
}
async function request(suffix='',payload,operation){
  const who=session;
  if(!who)throw {code:'SESSION'};
  const response=await get(base+suffix,payload,who.csrf,!!payload&&!suffix,operation);
  if(session!==who)throw {code:'SESSION'};
  return response;
}
function headers(){
  $('skip').textContent=t('skip');
  const languagePicker=select('lang',lang,keys,k=>localeNames[k],async e=>{
    if(a.busy||!await a.discard()){e.target.value=lang;return;}
    const next=e.target.value;
    a.dirty=false;storage.put('app.locale',next);
    const here=new URL(location.href);here.searchParams.set('lang',next);location.replace(here.href);
  });
  languagePicker.setAttribute('aria-label',t('language'));
  const dark=button('',()=>{
    const page=document.documentElement;
    page.dataset.theme=page.dataset.theme==='dark'?'light':'dark';
    storage.put('lp.plan.theme',page.dataset.theme);
    dark.setAttribute('aria-pressed',String(page.dataset.theme==='dark'));
  },'quiet','theme',{'aria-label':t('switchTheme'),title:t('switchTheme'),'aria-pressed':String(document.documentElement.dataset.theme==='dark')});
  $('header').replaceChildren(div('top',link('LinguistPro','/','brand','mark-product'),
    link(t('room'),'/library.html','backAssistant','mark-room'),link(t('assistantTab'),'/assistant.html?plan_access=2','backAssistant next','mark-mentor'),div('options',dark,languagePicker)));
  $('nav').setAttribute('aria-label',t('sections'));
  $('nav').hidden=!session||!a.board;
  $('nav').replaceChildren(...sections(inPlan.includes(a.tab)?'program':a.tab,id=>a.go(id)));
  $('subnav').setAttribute('aria-label',t('title'));
  $('subnav').hidden=$('nav').hidden||!inPlan.includes(a.tab);
  $('subnav').replaceChildren(...inPlan.map(id=>button(t(id),()=>a.go(id),'timeChoice',tabs[id],{'aria-current':a.tab===id?'page':null,'data-view':id})));
  $('footer').replaceChildren(library(),div('actions',link(t('helpPlan'),'/support.html#'+lang+'-plan','quiet',null,true),link(t('assistantTab'),'/assistant.html?plan_access=2','quiet'),link(t('privacy'),'/privacy.html','quiet')));
}
function screen(content,initial=false){
  clearMessage();main.replaceChildren(content);
  main.setAttribute('aria-busy','false');
  if(!initial){focus(main,false);window.scrollTo(0,0);}
}
function render(initial=false){
  a.dirty=false;
  a.copyDraft=null;
  a.panel=a.board.offer?'offer':a.board.draft?'draft':a.board.version?'version':'main';
  headers();setLocation();
  screen(a.board.offer?offerPage(a):mainPage(a),initial);
}
function busy(value){
  a.busy=value;main.inert=value;$('nav').inert=value;$('subnav').inert=value;
  main.setAttribute('aria-busy',String(value));
  if(value)clearMessage();
}
async function load(tab,{inspect,offer,draft,comparison,initial=false,after,replayed=false,unchanged=false}={}){
  const id=++version;
  const params=new URLSearchParams();
  if(offer)params.set('offer',offer);
  else if(draft)params.set('draft',draft);
  else{
    if(inspect)params.set('inspect',inspect);
    if(comparison)params.set('version',comparison);
  }
  busy(true);note.textContent=t('loading');
  try{
    const data=await request(params.size?'?'+params:'');
    if(id!==version)return;
    a.board=data;a.tab=tab;lastLoaded=Date.now();
    render(initial);
    if(after)note.textContent=t(replayed?'recoveredSave':unchanged?'noDiff':({save_draft:'savedDraft',discard_draft:'draftRemoved',clear_versions:'versionsRemoved',finish:'recorded',record:'sessionSaved',forget:'sessionForgotten',checkpoint:'stopped',reject:'rejected',remove:'removed'})[after]||'saved');
  }catch(e){
    if(id!==version)return;
    if(after){a.dirty=false;main.replaceChildren();a.board=null;}
    fail(after&&e.code!=='SESSION'?{code:'SAVED'}:e);
    if(!e.code)console.error('Plan view failed',e.name);
  }finally{if(id===version)busy(false);}
}
// Retain the retry ID only in this tab and only until the change is acknowledged.
let pending=null;
function operationId(){
  const bytes=crypto.getRandomValues(new Uint8Array(16));
  return 'op_'+Array.from(bytes,x=>x.toString(16).padStart(2,'0')).join('');
}
async function command(data,tab){
  if(a.busy)return;
  busy(true);note.textContent=t('saving');
  const id=version;
  try{
    const value=JSON.stringify(data);
    if(!pending||pending.value!==value)pending={value,op:operationId()};
    const reply=await request('',data,pending.op);
    if(id!==version)return;
    pending=null;a.dirty=false;
    channel?.postMessage('refresh');
    await load(tab,{after:data.action,replayed:reply.replayed,unchanged:reply.unchanged});
  }catch(e){
    if(!['UNSURE','RATE','PLAN_BUSY','OFFLINE'].includes(e.code))pending=null;
    if(id!==version)return;
    if(e.code==='PLAN_AUDIENCE_CHANGED'){
      try{
        const data=await request('/recipients');
        if(id!==version)return;
        a.board.access=data.access;a.board.audience=data.audience;
        for(const node of main.querySelectorAll('.visibilityInfo'))node.replaceWith(visibilityInfo(a));
        fail(e);feedback.append(visibilityInfo(a));
      }catch(readError){if(id===version)fail(readError);}
    }else fail(e);
  }
  finally{if(id===version)busy(false);}
}
const a={
  board:null,tab:hasTab(firstTab)?firstTab:'today',busy:false,dirty:false,panel:'main',
  screen,request,command,fail,
  async portable(v,deliver){
    if(a.busy||!session||document.hidden||document.body.dataset.mask)return;
    const current=version;
    busy(true);
    try{
      // Fetch the selected plan again with a session-bound header. A cached
      // view is insufficient when another window signs out or changes accounts.
      const state=await request('?inspect='+encodeURIComponent(v.id));
      if(current!==version||!session||document.hidden||document.body.dataset.mask)return;
      if(state.plan?.id!==v.id||state.plan.revision!==v.revision)throw {code:'PLAN_STALE'};
      deliver(state.plan);
    }catch(e){if(current===version)fail(e);}
    finally{if(current===version)busy(false);}
  },
  mark(){a.dirty=true;note.textContent='';},
  async discard(){return !a.dirty||await confirmAction(t('discard'),t('lost'),t('leave'),true);},
  async go(tab){
    if(a.busy||!await a.discard())return;
    if(!a.board||a.board.offer||a.board.draft||a.board.version||tab==='today'&&a.board.plan?.state==='paused'||Date.now()-lastLoaded>60000){
      return load(tab,{inspect:tab!=='today'&&a.board?.plan?.state==='paused'?a.board.plan.id:null});
    }
    a.tab=tab;render();
  },
  async reload(){
    if(a.busy||!await a.discard())return;
    return load(a.tab,{inspect:a.board?.version||a.board?.plan?.state==='paused'?a.board.plan.id:null,
      offer:a.board?.offer?.id,draft:a.board?.draft?.id,comparison:a.board?.version?.revision});
  },
  async open(panel,make){
    if(a.busy||!await a.discard())return false;
    a.dirty=false;a.copyDraft=null;a.panel=panel;screen(make());
  },
  async openDraft(id){
    if(!a.busy&&await a.discard())return load('today',{draft:id});
  },
  async compareVersion(revision){
    if(!a.busy&&await a.discard())return load('program',{inspect:a.board.plan.id,comparison:revision});
  },
  async offer(id){
    if(!a.busy&&await a.discard())return load('today',{offer:id});
  },
  async inspect(item){
    if(!a.busy&&await a.discard())return load('program',{inspect:item.id});
  }
};
function showGuest(){
  main.setAttribute('aria-busy','false');
  const back=new URL('/plan/',location.origin);
  back.searchParams.set('lang',lang);
  if(/^lo_[a-f0-9]{32}$/.test(offerId))back.searchParams.set('offer',offerId);
  else for(const k of ['ready','stage','finish','view'])if(url.searchParams.has(k))back.searchParams.set(k,url.searchParams.get(k));
  const signIn='/api/auth/google/start?return='+encodeURIComponent(back.pathname+back.search)+'&mode=login';
  screen(welcome(a,true,signIn),true);
}
async function init(){
  language(lang);headers();note.textContent=t('loading');
  try{
    const me=await get('/api/auth/me');
    if(!me.user||!me.csrf)return showGuest();
    session={id:me.user.id,csrf:me.csrf};
    await load(a.tab,{offer:offerId,inspect:inspectId,draft:draftId,comparison:previousVersion,initial:true});
    if(a.board&&!offerId&&!draftId){
      if(finished)await finishTopic(a);
      else if(wanted)await openPractice(a,wanted);
    }
  }catch(e){
    if(e.code==='SESSION')return showGuest();
    main.replaceChildren();main.setAttribute('aria-busy','false');fail(e);
    if(!e.code)console.error('Could not display plan',e.name);
  }
}
// A tab restored from the background must re-check the account before revealing private content.
function mask(){
  if(!session)return;
  ++authTicket;document.body.dataset.mask='true';$('confirm').close();
}
async function verify(){
  if(!session||document.hidden)return;
  const n=++authTicket;
  if(document.body.dataset.mask)note.textContent=t('verify');
  try{
    const me=await get('/api/auth/me');
    if(n!==authTicket||document.hidden)return;
    if(me.user?.id!==session?.id||!me.csrf)return lock();
    session.csrf=me.csrf;
    if(document.body.dataset.mask){
      delete document.body.dataset.mask;
      if(note.textContent===t('verify'))note.textContent='';
      if(feedback.dataset.verify){delete feedback.dataset.verify;clearMessage();}
    }
    if(!a.dirty&&!a.busy&&a.panel==='main'&&Date.now()-lastLoaded>25000)await a.reload();
  }catch(e){
    if(n!==authTicket)return;
    if(e.code==='SESSION')return lock();
    note.textContent='';
    if(document.body.dataset.mask){
      feedback.dataset.verify='true';
      feedback.replaceChildren(p(t('problem')),button(t('retry'),verify,'secondary'));feedback.hidden=false;
    }
  }
}
// The action row can be taller in translated layouts. Native Tab scrolling
// checks the viewport but has no knowledge of a sticky sibling covering it.
function keepInputVisible(){
  const target=document.activeElement;
  if(!target||!main.contains(target)||target.closest('.formActions')||!target.matches('input,select,button,a,textarea,summary'))return;
  const bar=[...main.querySelectorAll('.formActions')].find(x=>x.getClientRects().length);
  if(!bar||getComputedStyle(bar).position!=='sticky')return;
  const bounds=bar.getBoundingClientRect(),screen=window.visualViewport;
  const top=(screen?.offsetTop||0)+12;
  const bottom=Math.min(bounds.top,(screen?.offsetTop||0)+(screen?.height||window.innerHeight))-12;
  if(bottom<=top)return;
  const r=target.getBoundingClientRect();
  if(r.bottom>bottom||r.top<top){
    const usable=bottom-top;
    const y=r.height<=usable?top+(usable-r.height)/2:top;
    window.scrollBy({top:r.top-y,behavior:'instant'});
  }
}
function focused(){
  keepInputVisible();
  requestAnimationFrame(()=>{keepInputVisible();requestAnimationFrame(keepInputVisible);});
}
main.addEventListener('focusin',focused);
window.visualViewport?.addEventListener('resize',focused);
window.addEventListener('beforeunload',event=>{
  if(a.dirty||a.busy&&a.board){event.preventDefault();event.returnValue=true;}
});
function revalidate(){
  if(!session)return;
  mask();if(!document.hidden)verify();
}
window.addEventListener('focus',revalidate);
window.addEventListener('pagehide',mask);
window.addEventListener('pageshow',event=>{if(event.persisted)verify();});
document.addEventListener('visibilitychange',()=>document.hidden?mask():verify());
if(channel)channel.onmessage=async event=>{
  if(event.data==='session-changed')return revalidate();
  if(!session||document.hidden||a.busy)return;
  if(a.dirty||a.panel!=='main')return fail({code:'PLAN_STALE'});
  await a.reload();
};
init();
