import { remoteStrings } from './remote-strings.mjs';
import { requestLesson } from './lesson.mjs';
import { fetchRemoteOriginal } from './remote-original.mjs';
import { createRemoteTransport } from './remote-transport.mjs';

const el=(tag,text='',attrs={})=>{
  const n=document.createElement(tag);n.textContent=text;
  for(const [k,v] of Object.entries(attrs))n.setAttribute(k,String(v));
  return n;
};
const button=(name,click,attrs={})=>{const b=el('button',name,{type:'button',...attrs});b.onclick=click;return b;};
const idPattern=/^[a-f0-9]{32}$/;
const handleOk=h=>typeof h==='string'&&h.length>0&&h.length<=2048;
const textOf=v=>typeof v==='string'?v:'';
const okayDevice=d=>d&&idPattern.test(d.pcId)&&idPattern.test(d.profileId)&&typeof d.online==='boolean'&&typeof d.enabled==='boolean';

// All private rendering belongs to this controller. No browser history, caching,
// storage, network resource URLs, or HTML from remote plaintext is used here.
export function mountRemoteLibrary({root,owner,lang='ru',verifyOwner=async()=>false,transport,onAvailability=()=>{}}){
  if(!root||!owner)throw Error('account');
  const t=remoteStrings(lang);
  const client=transport||createRemoteTransport({owner,verifyOwner});
  const panel=el('section','',{class:'engine-panel remote-panel',dir:lang==='he'?'rtl':'ltr',id:'remotePanel'});panel.hidden=true;root.append(panel);
  const head=el('section','',{class:'engine-card remote-intro'});
  head.append(el('h2',t.heading),el('p',t.intro),el('small',t.scope));
  const status=el('p','',{role:'status','aria-live':'polite',id:'remoteStatus'});
  const devicesBox=el('section','',{class:'engine-card remote-device-list'});
  const list=el('div','',{id:'remoteDevices'});
  const refresh=button(t.refresh,()=>discover(),{id:'remoteRefresh'});
  devicesBox.append(el('h3',t.devices),list,refresh);
  const claim=el('details','',{class:'engine-card remote-claim'});
  const claimForm=el('form','',{autocomplete:'off'});
  claim.append(el('summary',t.claim),el('p',t.claimInfo),claimForm);
  const claimInput=(id,label,secret=false)=>{const x=el('input','',{id,type:secret?'password':'text',autocomplete:'off',autocapitalize:'none',spellcheck:'false',dir:'ltr',maxlength:128,required:''});claimForm.append(el('label',label,{for:id}),x);return x;};
  const pcId=claimInput('remoteClaimPc',t.pcId),claimId=claimInput('remoteClaimId',t.claimId),claimSecret=claimInput('remoteClaimSecret',t.secret,true);
  const claimPack=el('textarea','',{id:'remoteClaimJson',rows:3,dir:'ltr',autocomplete:'off',spellcheck:'false',maxlength:500,'aria-label':t.claim});
  claimForm.insertBefore(claimPack,claimForm.firstChild);claimForm.insertBefore(el('label',t.claim,{for:claimPack.id}),claimPack);
  claimPack.addEventListener('input',()=>{try{const v=JSON.parse(claimPack.value);if(typeof v.pcId==='string'&&typeof v.claimId==='string'&&typeof v.claimSecret==='string'){pcId.value=v.pcId;claimId.value=v.claimId;claimSecret.value=v.claimSecret;claimPack.value='';}}catch{}});
  const claimSubmit=el('button',t.join,{type:'submit',class:'primary'});claimForm.append(claimSubmit);
  const pairBox=el('section','',{class:'engine-card remote-pair',id:'remotePairState'});pairBox.hidden=true;
  const resultsBox=el('section','',{class:'engine-card remote-search'});resultsBox.hidden=true;
  const sessionActions=el('div','',{class:'actions'});sessionActions.append(button(t.close,()=>{scrub();discover();},{id:'remoteDisconnect'}),button(t.revoke,()=>revokeCurrent(),{id:'remoteRevoke'}));
  resultsBox.append(sessionActions);
  const form=el('form','',{role:'search',id:'remoteSearch',autocomplete:'off'});
  const bar=el('div','',{class:'searchbar'});
  const query=el('input','',{id:'remoteQuery',type:'search',dir:'auto',maxlength:180,required:'',autocomplete:'off',spellcheck:'false',placeholder:t.query,'aria-label':t.query});
  bar.append(query,el('button',t.search,{type:'submit',class:'primary',id:'remoteFind'}));
  const filters=el('div','',{class:'filters'});
  const select=(id,label,choices)=>{const x=el('select','',{id,'aria-label':label});for(const [v,l] of choices)x.append(el('option',l,{value:v}));return x;};
  const field=select('remoteField',t.field,[['all',t.all],['text',t.text],['title',t.title],['author',t.author]]);
  const mode=select('remoteMode',t.mode,[['lexical',t.lexical],['semantic',t.semantic],['hybrid',t.hybrid]]);
  filters.append(field,mode);form.append(bar,filters);
  const count=el('h3','',{role:'status',id:'remoteResultsTitle'});
  const hits=el('div','',{id:'remoteHits'});
  const pagination=el('div','',{class:'actions remote-pagination'});pagination.hidden=true;
  const prev=button(t.prev,()=>runSearch(offset-limit),{id:'remotePrev'}),pageIndex=el('span'),next=button(t.more,()=>runSearch(offset+limit),{id:'remoteNext'});
  pagination.append(prev,pageIndex,next);resultsBox.append(form,count,hits,pagination);
  const read=el('section','',{class:'engine-card remote-reader',id:'remoteReader'});read.hidden=true;
  const readTitle=el('h3','',{dir:'auto'}),locator=el('p','',{dir:'auto'}),paper=el('div','',{dir:'auto',class:'engine-raw remote-paper',tabindex:0});
  const readButtons=el('div','',{class:'actions'});
  const previousPage=button(t.prev,()=>openPage(current?.prev)),nextPage=button(t.more,()=>openPage(current?.next)),continuePage=button(t.continued,()=>openPage(current?.continuation));
  const study=button(t.study,()=>studyPage(),{class:'primary',id:'remoteStudy'});study.hidden=true;
  const studyStatus=el('small','',{role:'status'});
  const original=button(t.original,()=>openOriginal(),{id:'remoteOriginal'});original.disabled=true;
  const originalText=button(t.originalText,()=>clearRaster(),{id:'remoteOriginalText'});originalText.hidden=true;
  const originalCancel=button(t.originalCancel,()=>clearRaster('originalCancelled'),{id:'remoteOriginalCancel'});originalCancel.hidden=true;
  const originalProgress=el('progress','',{id:'remoteOriginalProgress','aria-label':t.originalStatus,max:1,value:0});originalProgress.hidden=true;
  const originalStatus=el('p','',{id:'remoteOriginalStatus',role:'status','aria-live':'polite'});
  const originalImage=el('img','',{id:'remoteOriginalImage',alt:t.original,decoding:'async',class:'remote-original-image'});originalImage.hidden=true;
  const closePage=button(t.close,()=>clearPage());readButtons.append(previousPage,nextPage,continuePage,study,original,originalText,originalCancel,closePage);
  read.append(readTitle,locator,readButtons,originalProgress,originalStatus,originalImage,paper,studyStatus,el('small',t.scope));
  panel.append(head,status,devicesBox,claim,pairBox,resultsBox,read);
  let lessonOpened=false,selection=null,renderCapable=false,rasterEpoch=0,rasterFlight=null,imageURL='';
  let active=false,destroyed=false,epoch=0,searchEpoch=0,pageEpoch=0,selected=null,current=null,offset=0,lastQuery=null,limit=25,timer=null,operation=null;
  const own=async e=>{if(!active||destroyed||e!==epoch)return false;let ok=false;try{ok=!document.hidden&&await verifyOwner()&&!document.hidden;}catch{}if(!ok&&e===epoch&&active&&!destroyed)scrub('hidden');return ok&&e===epoch&&!destroyed&&active;};
  function renderAllowed(){return !!current&&current.canRender===true&&renderCapable===true&&handleOk(current.handle);}
  function updateOriginal(){const allowed=renderAllowed();original.disabled=!allowed||!!rasterFlight||!!imageURL;if(current&&!allowed&&!imageURL)originalStatus.textContent=t.originalDisabled;}
  function clearRaster(reason=''){
    rasterEpoch++;originalImage.hidden=true;originalImage.removeAttribute?.('src');if(imageURL)URL.revokeObjectURL(imageURL);imageURL='';
    originalCancel.hidden=originalProgress.hidden=originalText.hidden=true;originalProgress.value=0;paper.hidden=false;
    study.hidden=!verifiedSource(current);studyStatus.hidden=false;originalStatus.textContent=reason?t[reason]||t.originalUnavailable:'';updateOriginal();
  }
  function clearPage(){clearRaster();if(lessonOpened){const d=document.getElementById('lessonDialog');if(d?.open)d.close();d?.replaceChildren();d?.remove();lessonOpened=false;}study.hidden=true;studyStatus.textContent='';selection=null;pageEpoch++;current=null;original.disabled=true;originalStatus.textContent='';read.hidden=true;readTitle.textContent=locator.textContent=paper.textContent='';}
  function clearSearch(){searchEpoch++;clearPage();query.value='';hits.replaceChildren();count.textContent='';pagination.hidden=true;lastQuery=null;offset=0;resultsBox.hidden=true;}
  function scrub(reason='',end=true){
    epoch++;clearTimeout(timer);timer=null;operation?.abort();operation=null;
    selected=null;renderCapable=false;clearSearch();pairBox.replaceChildren();pairBox.hidden=true;
    pcId.value=claimId.value=claimSecret.value=claimPack.value='';claim.open=false;list.replaceChildren();
    refresh.disabled=claimSubmit.disabled=false;status.textContent=reason?t[reason]||t.unavailable:'';
    if(end)client.close?.();
  }
  function visibility(){if(document.hidden&&active)scrub('hidden');}
  function pagehide(){if(active)scrub('hidden');}
  function pageshow(e){if(e.persisted&&active)scrub('hidden');}
  function rememberSelection(){const sel=document.getSelection?.();if(!current||read.hidden||!sel||sel.rangeCount!==1)return;const range=sel.getRangeAt(0);if(!paper.contains(range.startContainer)||!paper.contains(range.endContainer))return;if(range.collapsed){selection=null;return;}const prefix=range.cloneRange();prefix.selectNodeContents(paper);prefix.setEnd(range.startContainer,range.startOffset);const start=prefix.toString().length,end=start+range.toString().length;if(start>=0&&end<=current.text.length&&end>start)selection={start,end};}
  document.addEventListener('selectionchange',rememberSelection);
  document.addEventListener('visibilitychange',visibility);window.addEventListener('pagehide',pagehide);window.addEventListener('pageshow',pageshow);
  async function available(){try{const response=await client.devices();if(!destroyed&&Array.isArray(response))onAvailability(true);return Array.isArray(response);}catch{return false;}}
  async function discover(){
    if(!active||destroyed)return;
    scrub('',true);const e=epoch;status.textContent=t.busy;refresh.disabled=true;claim.hidden=true;
    try{
      if(!await own(e))return;
      const records=await client.devices();if(!await own(e))return;
      if(!Array.isArray(records))throw Error('invalid');
      claim.hidden=false;const nodes=[];
      for(const d of records.filter(okayDevice).slice(0,50)){
        const paired=await client.isPaired(d);if(!await own(e))return;
        const row=el('article','',{class:'remote-device'});
        row.append(el('strong','PC · '+d.pcId.slice(-8),{dir:'ltr'}),el('p',!d.enabled?t.disabled:d.online?t.online:t.offline));
        const actions=el('div','',{class:'actions'});
        const activate=button(paired?t.connect:t.pair,()=>paired?connect(d):pair(d),{class:'primary'});activate.disabled=!d.online||!d.enabled;actions.append(activate);
        if(paired)actions.append(button(t.revoke,async()=>{if(!window.confirm(t.revokeConfirm))return;try{await client.revoke(d);if(active){scrub('revoked');await discover();}}catch{scrub('unavailable');}}));
        row.append(actions);nodes.push(row);
      }
      list.replaceChildren(...(nodes.length?nodes:[el('p',t.empty)]));status.textContent='';
    }catch(err){if(e===epoch){claim.hidden=true;status.textContent=err.message==='disabled'?t.off:t.unavailable;}}
    finally{if(e===epoch)refresh.disabled=false;}
  }
  claimForm.onsubmit=async event=>{
    event.preventDefault();const values={pcId:pcId.value.trim(),claimId:claimId.value.trim(),claimSecret:claimSecret.value.trim()};
    pcId.value=claimId.value=claimSecret.value='';
    const e=epoch;claimSubmit.disabled=true;
    try{if(!await own(e))return;await client.claim(values);if(await own(e)){claim.open=false;status.textContent=t.claimPending;waitForClaim(e,values.pcId,Date.now()+115000);}}
    catch{if(e===epoch)status.textContent=t.unavailable;}finally{claimSubmit.disabled=false;}
  };
  function waitForClaim(e,wanted,deadline){clearTimeout(timer);if(Date.now()>=deadline){if(e===epoch)status.textContent=t.unavailable;return;}timer=setTimeout(async()=>{try{if(!await own(e))return;const records=await client.devices();if(!await own(e))return;if(records.some(d=>okayDevice(d)&&d.pcId===wanted&&d.enabled)){await discover();return;}waitForClaim(e,wanted,deadline);}catch{if(e===epoch)status.textContent=t.unavailable;}},4000);}
  async function pair(d){
    scrub();const e=epoch;operation=new AbortController();selected=d;
    pairBox.hidden=false;pairBox.append(el('p',t.pending),button(t.cancel,()=>{scrub('revoked');discover();}));
    try{
      if(!await own(e))return;
      await client.pair(d,{signal:operation.signal,compare:async code=>{
        if(!await own(e)||!/^[0-9A-F]{16}$/.test(String(code)))return false;
        return new Promise(resolve=>{
          const signal=operation.signal;let done=false;let timeout;
          const finish=value=>{if(done)return;done=true;clearTimeout(timeout);signal.removeEventListener('abort',abort);pairBox.replaceChildren(el('p',t.pending));resolve(value);};
          const abort=()=>finish(false);signal.addEventListener('abort',abort,{once:true});timeout=setTimeout(()=>finish(false),110000);
          pairBox.replaceChildren(el('h3',t.compare),el('strong',String(code).match(/.{4}/g).join(' '),{dir:'ltr',class:'remote-sas'}),el('p',t.compareInfo),button(t.match,()=>finish(true),{class:'primary'}),button(t.mismatch,()=>finish(false)));
        });
      }});
      if(await own(e))await connect(d);
    }catch(err){if(e===epoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':'unavailable');}
  }
  async function revokeCurrent(){const d=selected,e=epoch;if(!d||!window.confirm(t.revokeConfirm)||!await own(e))return;try{await client.revoke(d);if(e===epoch){scrub('revoked');await discover();}}catch{if(e===epoch)scrub('unavailable');}}
  async function connect(d){
    scrub();const e=epoch;operation=new AbortController();selected=d;status.textContent=t.wait;
    try{if(!await own(e))return;await client.connect(d,{signal:operation.signal});if(!await own(e))return;
      const info=await client.request('status',{}, {signal:operation.signal});if(!await own(e))return;
      semanticAvailability(info);renderCapable=info?.canRender===true;status.textContent=t.connected;resultsBox.hidden=false;query.focus();schedule(e);
    }catch(err){if(e===epoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':'unavailable');}
  }
  function semanticAvailability(info){const supported=info?.semanticAvailable===true;mode.options[1].disabled=mode.options[2].disabled=!supported;if(!supported)mode.value='lexical';}
  function schedule(e){clearTimeout(timer);timer=setTimeout(async()=>{try{if(!await own(e))return;if(rasterFlight){schedule(e);return;}const info=await client.request('status',{}, {signal:operation.signal});if(await own(e)){renderCapable=info?.canRender===true;semanticAvailability(info);if(!renderCapable&&current)clearRaster('originalDisabled');else updateOriginal();schedule(e);}}catch(err){if(e===epoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':'unavailable');}},15000);}
  function showHit(hit){
    if(!handleOk(hit?.handle))return null;
    const item=el('article','',{class:'engine-result remote-result'});
    const meta=hit.metadata||{};const title=(lang==='ru'&&textOf(hit.titleRu||meta.titleRu||meta.title_ru))||textOf(hit.title)||t.page;item.append(button(title,()=>openPage(hit.handle),{class:'open',dir:'auto'}));if(title!==hit.title&&hit.title)item.append(el('p',textOf(hit.title),{dir:'auto'}));item.append(el('small',[(lang==='ru'&&textOf(meta.author_ru))||textOf(hit.author),hit.year||meta.year,textOf(hit.genre||meta.genre||meta.section),hit.physical||textOf(hit.printed)].filter(Boolean).join(' · '),{dir:'auto'}));if(lang==='ru'&&(hit.descriptionRu||meta.descriptionRu||meta.description_ru))item.append(el('p',textOf(hit.descriptionRu||meta.descriptionRu||meta.description_ru),{dir:'auto'}));
    if(hit.snippet)item.append(el('p',textOf(hit.snippet),{dir:'auto',class:'engine-snippet'}));return item;
  }
  async function runSearch(at=0){
    if(!selected||resultsBox.hidden)return;const e=epoch,id=++searchEpoch;
    clearPage();hits.replaceChildren();pagination.hidden=true;count.textContent=t.wait;
    const spec=at===0?{query:query.value.trim(),field:field.value,mode:mode.value,limit}:lastQuery;if(!spec?.query){count.textContent=t.query;return;}
    if(!Number.isSafeInteger(at)||at<0||at>500)return;
    try{if(!await own(e))return;const r=await client.request('search',{...spec,offset:at},{signal:operation.signal});
      if(!await own(e)||id!==searchEpoch)return;if(!Array.isArray(r?.hits)||r.hits.length>limit)throw Error('invalid');
      lastQuery=spec;offset=at;hits.replaceChildren(...r.hits.map(showHit).filter(Boolean));
      count.textContent=r.hits.length?t.results+' '+String(at+1)+'–'+String(at+r.hits.length)+(r.totalExact===true?' / '+r.total:' · '+t.partial):t.none;
      pageIndex.textContent=t.page+' '+(Math.floor(at/limit)+1);prev.disabled=at===0;next.disabled=r.more!==true||at+limit>500;pagination.hidden=prev.disabled&&next.disabled;
    }catch(err){if(e===epoch&&id===searchEpoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':'unavailable');}
  }
  form.onsubmit=e=>{e.preventDefault();runSearch();};
  async function openPage(handle){
    if(!handleOk(handle)||!selected)return;const e=epoch;clearPage();const id=pageEpoch;
    try{if(!await own(e))return;const r=await client.request('page',{handle},{signal:operation.signal});
      if(!await own(e)||id!==pageEpoch)return;if(typeof r?.text!=='string'||r.text.length>120000)throw Error('invalid');
      current=r;updateOriginal();const source=verifiedSource(r);study.hidden=!source;studyStatus.textContent=source?t.studyNote:t.unsupported;readTitle.textContent=textOf(r.title)||t.page;locator.textContent=[r.physical?t.page+' '+r.physical:'',textOf(r.printed),r.needsOcr?t.ocr:''].filter(Boolean).join(' · ');paper.textContent=r.text;
      previousPage.disabled=!handleOk(r.prev);nextPage.disabled=!handleOk(r.next);continuePage.hidden=!handleOk(r.continuation);read.hidden=false;paper.focus();
    }catch(err){if(e===epoch&&id===pageEpoch)scrub(err.message==='revoked'?'revoked':err.message==='offline'?'offline':err.message==='expired'?'expired':'unavailable');}
  }
  async function openOriginal(){
    if(!renderAllowed()||rasterFlight||imageURL||!operation)return;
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
      paper.hidden=true;study.hidden=studyStatus.hidden=true;originalImage.hidden=false;originalText.hidden=false;originalProgress.hidden=originalCancel.hidden=true;originalStatus.textContent=t.originalVerified;
    }catch(err){
      if(e!==epoch||id!==rasterEpoch||item!==current)return;
      if(['account','revoked','offline','expired','unavailable'].includes(err.message)){scrub(err.message==='account'?'hidden':err.message);return;}
      clearRaster(err.message==='original-cancelled'?'originalCancelled':'originalUnavailable');
    }finally{if(rasterFlight===flight){rasterFlight=null;updateOriginal();if(e===epoch&&active&&!destroyed&&!document.hidden)schedule(e);}}
  }
  function verifiedSource(page){const v=page?.lessonSource;return v&&!page.needsOcr&&/^[0-9a-f]{64}$/.test(v.sha256)&&typeof v.documentId==='string'&&v.documentId.length<=160&&v.documentId.length>0&&typeof v.editionId==='string'&&v.editionId.length<=160&&v.editionId.length>0&&typeof v.anchor==='string'&&v.anchor.length>0&&v.anchor.length<=160&&!page.continuation&&!page.truncated&&typeof page.text==='string'&&page.text.length>0&&page.text.length<=24000&&page.text.split(/\r?\n/).length<=1000&&/[\u05d0-\u05ea]/u.test(page.text)?v:null;}
  async function studyPage(){const item=current,source=verifiedSource(item),e=epoch;if(!source||lessonOpened||!await own(e)||item!==current)return;lessonOpened=true;try{await requestLesson({ownerId:owner,lang,documentId:source.documentId,editionId:source.editionId,sha256:source.sha256,start:selection?.start||0,end:selection?.end??item.text.length,page:{text:item.text,anchor:source.anchor,endAnchor:source.endAnchor!==source.anchor?source.endAnchor:undefined,physical:source.physical,printed:source.printed}});}finally{lessonOpened=false;}}
  return {available,activate(){if(destroyed)return;active=true;panel.hidden=false;discover();},deactivate(){active=false;panel.hidden=true;scrub();},destroy(){destroyed=true;active=false;scrub();document.removeEventListener('visibilitychange',visibility);document.removeEventListener('selectionchange',rememberSelection);window.removeEventListener('pagehide',pagehide);window.removeEventListener('pageshow',pageshow);panel.remove();}};
}
