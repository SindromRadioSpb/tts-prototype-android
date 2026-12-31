/* Standalone v1 cold-link controller; the Hall does not mount it yet. */
(function(root,factory){
  const api=factory();
  if(typeof module==='object'&&module.exports)module.exports=api;
  else root.FreshMediaColdLink=api;
})(globalThis,function(){
  'use strict';
  const QUERY='fresh_media_v1',BASE='/api/me/fresh-media/v1/releases/';
  const ID=/^fm-[a-f0-9]{32}$/,REV=/^rev:[a-f0-9]{64}$/,MEDIA='personal-media-release-v1';
  const PARENT_KEYS=['study_book','my_text','open','public_corpus','group_corpus','corpus_work','handoff','personal_atlas','news'];
  const RETRY=new Set([408,425,429,500,502,503,504]),MAX_BYTES=8*1024*1024+4096;
  const exact=(v,keys)=>v&&typeof v==='object'&&!Array.isArray(v)&&
    Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
  const snapshot=(state,phase=null,retryable=false)=>Object.freeze({state,phase,retryable});
  const opaque=v=>typeof v==='string'&&v.length>0&&v.length<=256;

  function parseFreshMediaLink(input,origin) {
    try {
      const base=new URL(origin);if(!['https:','http:'].includes(base.protocol))return null;
      const url=new URL(input,base.origin);
      if(url.origin!==base.origin||url.username||url.password||
        !['/library.html','/study-library.html'].includes(url.pathname)||
        PARENT_KEYS.some(k=>url.searchParams.has(k)))return null;
      const ids=url.searchParams.getAll(QUERY);
      return ids.length===1&&ID.test(ids[0])?ids[0]:null;
    }catch(_){return null;}
  }

  function malformed(){return Object.assign(new Error('Invalid v1 receipt'),{code:'INVALID_V1'});}
  async function readDelivery(response,id,signal) {
    const ct=response.headers?.get('content-type')||'';
    const max=Number(response.headers?.get('content-length'));
    if(!/^application\/json(?:\s*;|$)/i.test(ct)||!response.body?.getReader||
      (Number.isFinite(max)&&max>MAX_BYTES))throw malformed();
    const stream=response.body.getReader(),utf8=new TextDecoder('utf-8',{fatal:true});
    const abort=()=>{stream.cancel().catch(()=>{});};
    signal.addEventListener('abort',abort,{once:true});
    let text='',total=0;
    try {
      if(signal.aborted){abort();throw malformed();}
      for(;;) {
        const unit=await stream.read();if(unit.done)break;
        total+=unit.value.byteLength;
        if(total>MAX_BYTES){await stream.cancel();throw malformed();}
        try{text+=utf8.decode(unit.value,{stream:true});}catch(_){abort();throw malformed();}
      }
      try{text+=utf8.decode();}catch(_){throw malformed();}
    } finally {signal.removeEventListener('abort',abort);stream.releaseLock();}
    let v;
    try{v=JSON.parse(text);}catch(_){throw malformed();}
    if(!exact(v,['ok','id','revision','replay','payload'])||v.ok!==true||v.id!==id||
      typeof v.revision!=='string'||!REV.test(v.revision)||v.replay!==false||
      !exact(v.payload,['manifest','lesson_rows','context_layer'])||v.payload.manifest?.schema!==MEDIA)
      throw malformed();
    return v; // exact hash/row/source validation belongs solely to the trusted atomic installer
  }

  /** currentScope returns the authenticated account+grant+navigation epoch,
   * NOT a session token; null means no verified session. The host must call
   * the subscription on any scope invalidation, including popstate, page
   * teardown, consent/account change and an in-app reader navigation. Before
   * atomic commit or making a reader visible, a host installer/opener MUST
   * check the supplied signal/isCurrent and its own durable owner/epoch guard.
   * This controller cannot undo a late side effect by an unguarded adapter. */
  function createFreshMediaColdLink({origin,fetchDelivery,currentScope,subscribeInvalidation,
    installVerified,openInstalled,onState}={}) {
    if([fetchDelivery,currentScope,subscribeInvalidation,installVerified,openInstalled,onState].some(f=>typeof f!=='function'))
      throw new TypeError('Trusted fresh link hooks required');
    const base=new URL(origin).origin;
    let active=null,closed=false,state=snapshot('idle');
    function present(next) {
      state=next;
      try{onState(next);}catch(_){ /* never allow a UI callback to extend a request */ }
      return next;
    }
    function cancel() {
      const old=active;active=null;old?.controller.abort();
      return state.state==='idle'?state:present(snapshot('idle'));
    }
    const unsubscribe=subscribeInvalidation(cancel);
    if(typeof unsubscribe!=='function')throw new TypeError('Invalidation must return cleanup');
    const context=()=>{try{return currentScope();}catch(_){return null;}};
    const live=intent=>!closed&&active===intent&&!intent.controller.signal.aborted&&context()===intent.scope;
    const stale=snapshot('cancelled');
    function say(intent,next){return live(intent)?present(next):stale;}
    async function load(intent) {
      const {id,scope,controller}=intent,signal=controller.signal;
      const isCurrent=()=>live(intent);
      let phase='fetch';
      try {
        if(!isCurrent())return stale;
        const response=await fetchDelivery(BASE+encodeURIComponent(id),{
          credentials:'same-origin',mode:'same-origin',redirect:'error',cache:'no-store',signal,
        });
        if(!isCurrent())return stale;
        if(response.status===401)return say(intent,snapshot('authentication-required'));
        if(response.status===403)return say(intent,snapshot('access-denied'));
        if(response.status===404||response.status===410)return say(intent,snapshot('unavailable'));
        if(RETRY.has(response.status))return say(intent,snapshot('retryable-error','fetch',true));
        if(response.status!==200)return say(intent,snapshot('invalid-delivery'));
        const delivery=await readDelivery(response,id,signal);
        if(!isCurrent())return stale;
        phase='install';
        say(intent,snapshot('pending',phase));
        if(!isCurrent())return stale;
        const revision=delivery.revision;
        const installed=await installVerified({delivery,releaseId:id,revision,scope,signal,isCurrent});
        if(!isCurrent())return stale;
        if(installed?.state==='conflict')return say(intent,snapshot('conflict'));
        if(installed?.state==='denied')return say(intent,snapshot('access-denied'));
        if(installed?.state==='retry')return say(intent,snapshot('retryable-error','install',true));
        if(installed?.state!=='committed'||!opaque(installed.localTextId)||installed.releaseId!==id||
          installed.revision!==revision)return say(intent,snapshot('invalid-delivery'));
        phase='open';
        say(intent,snapshot('pending',phase));
        if(!isCurrent())return stale;
        const opened=await openInstalled({localTextId:installed.localTextId,releaseId:id,revision,scope,signal,isCurrent});
        return say(intent,snapshot(opened===true?'opened':'retryable-error',opened===true?null:'open',opened!==true));
      }catch(error) {
        if(!isCurrent())return stale;
        if(error?.code==='INVALID_V1'||error?.code==='INVALID_RELEASE_RECEIPT')
          return say(intent,snapshot('invalid-delivery'));
        if(error?.code==='FRESH_MEDIA_LOCAL_CONFLICT')return say(intent,snapshot('conflict'));
        if(error?.code==='FRESH_MEDIA_CANCELLED')return say(intent,snapshot('cancelled'));
        return say(intent,snapshot('retryable-error',phase,true));
      }
    }
    function start(id,scope) {
      const old=active;
      const intent={id,scope,controller:new AbortController(),result:null};
      active=intent;old?.controller.abort();
      present(snapshot('pending','fetch',true));
      intent.result=load(intent);
      return intent.result;
    }
    function navigate(url) {
      if(closed)return Promise.resolve(stale);
      const id=parseFreshMediaLink(url,base);
      if(!id)return Promise.resolve(cancel());
      const scope=context();
      if(!opaque(scope)){
        cancel();
        return Promise.resolve(present(snapshot('authentication-required')));
      }
      if(active?.id===id&&active.scope===scope&&active.result)return active.result;
      return start(id,scope);
    }
    function retry(){
      if(!active||!state.retryable||!live(active))return Promise.resolve(state);
      return start(active.id,active.scope);
    }
    function dispose(){if(closed)return;closed=true;cancel();unsubscribe();}
    return Object.freeze({navigate,retry,cancel,dispose,getState:()=>state});
  }
  return Object.freeze({parseFreshMediaLink,createFreshMediaColdLink});
});
