import {createFreshMediaHallSession} from '../db/fresh-media-hall-session.mjs?v=1';
import './fresh-media-cold-link.js?v=1';

const language=locale=>String(locale||'ru').split('-')[0];
const words={
  ru:{title:'Личный медиаматериал',pending:'Открываю личный материал…',retry:'Повторить загрузку',
    denied:'Материал недоступен для этого аккаунта.',signin:'Войдите в аккаунт, чтобы открыть материал.',
    failed:'Не удалось загрузить материал.',context:'В контексте (ИИ)',missing:'На этом устройстве нет подтверждённой записи. Текст и подсказки доступны.',
    repeat:'Повторить строку',timing:'Для этой строки границы повтора не подтверждены.',back:'Читальный зал'},
  he:{title:'חומר לימוד אישי',pending:'טוען את החומר האישי…',retry:'לנסות שוב',denied:'החומר אינו זמין בחשבון זה.',
    signin:'יש להתחבר כדי לפתוח את החומר.',failed:'לא ניתן לטעון את החומר.',context:'פירוש בהקשר (AI)',
    missing:'אין הקלטה מאומתת במכשיר זה. הטקסט והעזרה זמינים.',repeat:'חזרה על השורה',timing:'גבולות השורה לא אומתו.',back:'חדר הקריאה'},
  en:{title:'Private media lesson',pending:'Opening your private lesson…',retry:'Retry loading',denied:'This lesson is not available to this account.',
    signin:'Sign in to open this lesson.',failed:'Could not load this lesson.',context:'In context (AI)',
    missing:'The verified recording is not on this device. The text and hints are available.',repeat:'Replay row',timing:'Replay bounds are unverified for this row.',back:'Reading Room'},
};

export async function findFreshLocalOriginal(media,store,isCurrent){
  if(!store||!isCurrent()||!media||!/^[a-f0-9]{64}$/.test(media.sha256))return null;
  const possible=[['audio/wav','wav'],['audio/mp4','m4a'],['audio/mpeg','mp3'],['audio/ogg','ogg'],
    ['audio/webm','webm'],['video/mp4','mp4'],['video/webm','webm'],['audio/flac','flac']];
  for(const [mime,extension] of possible){
    if(!isCurrent())return null;
    const file=await store.readMedia(store.mediaFileName(media.sha256,mime,'original.'+extension));
    if(!file||file.size!==media.byte_length)continue;
    const sha=await store.sha256File(file);
    if(isCurrent()&&sha===media.sha256)return file;
  }
  return null;
}

const SYNTHETIC_SHA='7c2593378fa0f279307d0b5da555c998ef3405e7a2401203a3b1f96b5e1a6c20';
export async function fetchFreshSyntheticOriginal({media,releaseId,session,signal,isCurrent,fetchPrivate,store}){
  if(!store||media.sha256!==SYNTHETIC_SHA||media.byte_length!==544044||
     !/^fm-[a-f0-9]{32}$/.test(releaseId)||!isCurrent()||signal.aborted)return null;
  const response=await fetchPrivate('/api/me/fresh-media/v1/releases/'+releaseId+'/synthetic-original',{
    cache:'no-store',redirect:'error',credentials:'same-origin',mode:'same-origin',signal,
    headers:{'x-lp-fresh-account':session.accountId,'x-lp-fresh-grant':session.grantId},
  });
  if(!response.ok||!isCurrent()||signal.aborted||
     !/^audio\/wav(?:\s*;|$)/i.test(response.headers.get('content-type')||'')||
     Number(response.headers.get('content-length'))!==media.byte_length)return null;
  // The server route is fixed-size; also cap the received stream rather than
  // trusting Content-Length alone. No persistence of this synthetic blob.
  if(!response.body?.getReader)return null;
  const reader=response.body.getReader(),chunks=[];let length=0;
  try{
    while(isCurrent()&&!signal.aborted){
      const part=await reader.read();
      if(part.done)break;
      length+=part.value.byteLength;
      if(length>media.byte_length)return null;
      chunks.push(part.value);
    }
    if(length!==media.byte_length||!isCurrent()||signal.aborted)return null;
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  const blob=new Blob(chunks,{type:'audio/wav'});
  const digest=await store.sha256File(blob);
  return isCurrent()&&!signal.aborted&&digest===media.sha256?blob:null;
}

export function mountFreshMediaHall({root,db,locale,authButton,logoutButton,consentToggle,
  fetchPrivate=(...a)=>fetch(...a),findOriginal=findFreshLocalOriginal}={}){
  const ColdLink=globalThis.FreshMediaColdLink;
  const url=location.href;
  if(!root||!ColdLink?.parseFreshMediaLink(url,location.origin))return false;
  const d=root.ownerDocument,L=words[language(locale)]||words.en;
  const make=(tag,text,attributes={})=>{
    const node=d.createElement(tag);if(text!=null)node.textContent=text;
    for(const [attr,value] of Object.entries(attributes))node.setAttribute(attr,String(value));
    return node;
  };
  const live=make('p','',{role:'status','aria-live':'polite'});
  const content=make('div',null,{class:'custom-section'});
  const home=make('a',L.back,{href:'/library.html'});
  const heading=make('h1',L.title);
  const navigation=make('nav');navigation.append(home);
  root.replaceChildren(navigation,heading,live,content);
  let cleanup=()=>{},invalidation=null;
  function clearView(){cleanup();cleanup=()=>{};content.replaceChildren();}
  function renderVerified(snapshot,{session,isCurrent,signal}){
    if(!isCurrent())return false;
    const {manifest,lesson_rows,context_layer}=snapshot.payload;
    const notice=make('p',L.missing,{role:'status'});
    const table=make('table',null,{class:'pro-table'});
    const tbody=d.createElement('tbody');table.append(tbody);
    const rangeCells=[];
    for(const [i,row] of lesson_rows.entries()){
      const tr=make('tr',null,{'data-row-idx':i,'data-fresh-row':row.stable_row_id});
      const heb=make('td',row.he_niqqud||row.he_plain,{dir:'rtl',lang:'he'});
      const ru=make('td',row.ru,{dir:'ltr',lang:'ru'});
      const details=make('details');
      details.append(make('summary',L.context));
      const translit=[row.translit,row.translit_ru].filter(Boolean).join(' · ');
      if(translit)details.append(make('p',translit));
      const hint=context_layer.rows[i];
      const list=make('ol');
      for(const v of hint.glosses)list.append(make('li',v.gloss));
      details.append(list);
      for(const entry of hint.mwe)details.append(make('p',entry.gloss));
      ru.append(details);
      const media=make('td',manifest.rows[i].range_ms?'':L.timing);
      rangeCells.push(media);
      tr.append(heb,ru,media);tbody.append(tr);
    }
    const audio=make('audio',null,{preload:'metadata',controls:''});
    audio.hidden=true;
    clearView();if(!isCurrent())return false;
    content.replaceChildren(notice,audio,table);
    let sourceURL=null,bound=false;
    cleanup=()=>{
      if(bound&&globalThis.StudioMediaKaraoke?.getAudioEl?.()===audio)globalThis.StudioMediaKaraoke.stop();
      audio.pause();audio.removeAttribute('src');audio.load();
      if(sourceURL)URL.revokeObjectURL(sourceURL);
    };
    // User files stay local. Only the single generated pilot fixture has
    // an independently pre-verified private delivery path on the server.
    if(manifest.timing.covered_rows>0)Promise.resolve(findOriginal(manifest.media,globalThis.MediaStore,isCurrent))
      .then(blob=>blob||fetchFreshSyntheticOriginal({media:manifest.media,releaseId:snapshot.id,
        session,signal,isCurrent,fetchPrivate,store:globalThis.MediaStore}))
      .then(blob=>{
        if(!blob||!isCurrent()||signal.aborted||!globalThis.StudioMediaKaraoke?.bind)return;
        const ready=()=>{
          if(!isCurrent()||signal.aborted||!Number.isFinite(audio.duration)||
             Math.abs(audio.duration*1000-manifest.media.duration_ms)>50)return;
          const entries=manifest.rows.flatMap((r,i)=>r.range_ms?[
            {o:i,end_o:i+1,t:r.range_ms[0]/1000,end:r.range_ms[1]/1000}]:[]);
          if(!entries.length)return;
          globalThis.StudioMediaKaraoke.bind({media:audio,entries,rowCount:lesson_rows.length});
          bound=true;notice.hidden=true;audio.hidden=false;
          for(const entry of entries){
            const button=make('button',L.repeat,{type:'button'});
            button.addEventListener('click',()=>{if(isCurrent()&&!signal.aborted)globalThis.StudioMediaKaraoke.playSegment(entry.o);});
            rangeCells[entry.o].replaceChildren(button);
          }
        };
        sourceURL=URL.createObjectURL(blob);
        audio.addEventListener('loadedmetadata',ready,{once:true});
        audio.addEventListener('error',()=>{
          if(!isCurrent())return;
          if(globalThis.StudioMediaKaraoke?.getAudioEl?.()===audio)globalThis.StudioMediaKaraoke.stop();
          bound=false;
          audio.hidden=true;notice.hidden=false;
          for(const cell of rangeCells)cell.querySelector('button')?.remove();
        });
        audio.src=sourceURL;
      }).catch(()=>{});
    return true;
  }

  const hall=createFreshMediaHallSession({origin:location.origin,fetchPrivate,ColdLink,
    installSnapshot:db.installFreshMediaSnapshot,readSnapshot:db.readInstalledFreshMediaSnapshot,
    renderVerified,clearView,
    subscribeInvalidation(f){invalidation=f;return ()=>{invalidation=null;};},
    onState(s){
      live.replaceChildren();live.hidden=s.state==='opened'||s.state==='idle';
      if(s.state==='pending'){live.textContent=L.pending;return;}
      if(s.state==='authentication-required'){
        live.textContent=L.signin;
        if(authButton){const b=make('button',L.signin,{type:'button'});b.onclick=()=>authButton.click();live.append(b);}
      }else if(['access-denied','unavailable','conflict'].includes(s.state))live.textContent=L.denied;
      else if(!live.hidden)live.textContent=L.failed;
      if(!live.hidden&&s.state!=='pending'){
        const b=make('button',L.retry,{type:'button'});b.onclick=()=>start();live.append(b);
      }
    },
  });
  async function start(){
    const launch=++startup;
    live.hidden=false;live.textContent=L.pending;
    try{await db.initLocalDB();}
    catch(_){if(launch===startup){live.textContent=L.failed;const b=make('button',L.retry,{type:'button'});b.onclick=()=>start();live.append(b);}return;}
    if(launch===startup&&location.href===url)await hall.navigate(url,true);
  }
  let startup=0;
  const reset=()=>{startup++;invalidation?.();};
  window.addEventListener('pagehide',reset);
  window.addEventListener('popstate',reset);
  window.addEventListener('pageshow',e=>{if(e.persisted&&location.href===url)start();});
  d.addEventListener('visibilitychange',()=>{
    if(d.visibilityState==='hidden')reset();
    else if(location.href===url)start();
  });
  logoutButton?.addEventListener('click',reset);
  consentToggle?.addEventListener('change',()=>{if(!consentToggle.checked)reset();});
  start();
  return true;
}
