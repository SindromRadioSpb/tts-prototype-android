import {stageFreshMediaSnapshot,readFreshMediaSnapshot} from './fresh-media-snapshot.mjs?v=1';

export const FRESH_MEDIA_SCOPE_PATH='/api/me/fresh-media/v1/scope';
const ids=/^[A-Za-z0-9._~:-]{1,200}$/;
const privateGet={mode:'same-origin',credentials:'same-origin',redirect:'error',cache:'no-store'};
const shortState=(state,retryable=false)=>Object.freeze({state,phase:null,retryable});

async function getOwner(fetchPrivate,signal){
  const r=await fetchPrivate(FRESH_MEDIA_SCOPE_PATH,{...privateGet,signal});
  if(r.status===401)return {state:'authentication-required'};
  if(r.status===403||r.status===404)return {state:'access-denied'};
  if(r.status!==200)return {state:'retryable-error'};
  if(!/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type')||''))
    return {state:'invalid-delivery'};
  const v=await r.json();
  if(v?.ok!==true||Object.keys(v).length!==3||typeof v.account_id!=='string'||
     typeof v.grant_id!=='string'||!ids.test(v.account_id)||!ids.test(v.grant_id))
    return {state:'invalid-delivery'};
  return {state:'authorized',session:Object.freeze({accountId:v.account_id,grantId:v.grant_id})};
}

// Browser Hall orchestration. The caller owns the visible surface, session
// invalidation events, and exclusive, commit-fenced SQLite worker transaction.
// The UI never gets an envelope until it is committed and the authenticated
// scope still matches. Do not route through legacy/my_text or write its tables.
export function createFreshMediaHallSession({
  origin,fetchPrivate,ColdLink,withWriteTransaction,query,renderVerified,clearView,onState,subscribeInvalidation,
  installSnapshot=args=>stageFreshMediaSnapshot({...args,withWriteTransaction}),
  readSnapshot=args=>readFreshMediaSnapshot({...args,query}),
}={}){
  const functions=[fetchPrivate,installSnapshot,readSnapshot,renderVerified,clearView,onState,subscribeInvalidation,
    ColdLink?.createFreshMediaColdLink,ColdLink?.parseFreshMediaLink];
  if(functions.some(f=>typeof f!=='function'))throw new TypeError('Fresh media Hall dependencies required');
  let generation=0,active=null,url=null,state=shortState('idle'),closed=false;
  const current=()=>active?.session ? String(active.generation) : null;
  function show(next){state=next;onState(next);return next;}
  const controller=ColdLink.createFreshMediaColdLink({
    origin,currentScope:current,onState:show,subscribeInvalidation:()=>()=>{},
    fetchDelivery(path,options){
      const scope=active?.session;
      if(!scope)throw new Error('FRESH_SCOPE_REQUIRED');
      return fetchPrivate(path,{...options,headers:{'x-lp-fresh-account':scope.accountId,'x-lp-fresh-grant':scope.grantId}});
    },
    async installVerified({delivery,releaseId,isCurrent,signal}){
      const session=active?.session;
      if(!session||!isCurrent())return {state:'denied'};
      const result=await installSnapshot({receipt:delivery,id:releaseId,session,isCurrent,signal});
      return {state:'committed',localTextId:result.id,releaseId:result.id,revision:result.revision};
    },
    async openInstalled({releaseId,revision,signal,isCurrent}){
      const session=active?.session;
      if(!session||!isCurrent())return false;
      const snapshot=await readSnapshot({id:releaseId,session,isCurrent,signal});
      if(!snapshot||snapshot.revision!==revision||!isCurrent())return false;
      const live=await getOwner(fetchPrivate,signal);
      if(!isCurrent())return false;
      if(live.state!=='authorized'||session.accountId!==live.session.accountId||session.grantId!==live.session.grantId){
        invalidate(false);
        show(shortState(live.state==='authorized'?'access-denied':live.state,live.state==='retryable-error'));
        return false;
      }
      // Render synchronously after the last scope fence. An asynchronous host
      // building media controls must be given and respect the same fence.
      return renderVerified(snapshot,{session,signal,isCurrent})===true;
    },
  });
  function invalidate(forget=true){
    ++generation;
    const old=active;active=null;
    old?.abort.abort();
    controller.cancel();
    clearView();
    if(state.state!=='idle')show(shortState('idle'));
    if(forget)url=null;
  }
  const unsubscribe=subscribeInvalidation(()=>invalidate());
  if(typeof unsubscribe!=='function')throw new TypeError('Fresh media invalidation cleanup required');

  function navigate(next,force=false){
    if(closed)return Promise.resolve(shortState('cancelled'));
    if(!force&&active?.result&&url===next)return active.result;
    invalidate();
    if(!ColdLink.parseFreshMediaLink(next,origin))return Promise.resolve(show(shortState('unavailable')));
    url=next;
    const op={generation,abort:new AbortController(),session:null,result:null};
    active=op;
    show(Object.freeze({state:'pending',phase:'scope',retryable:false}));
    op.result=(async()=>{
      try{
        const result=await getOwner(fetchPrivate,op.abort.signal);
        if(active!==op)return shortState('cancelled');
        if(result.state!=='authorized')return show(shortState(result.state,result.state==='retryable-error'));
        op.session=result.session;
        const outcome=await controller.navigate(next);
        return active===op?outcome:outcome.state==='cancelled'?state:outcome;
      }catch(_){
        if(active!==op)return shortState('cancelled');
        return show(shortState('retryable-error',true));
      }
    })();
    return op.result;
  }
  return Object.freeze({navigate,getState:()=>state,
    retry:()=>url&&state.retryable?navigate(url,true):Promise.resolve(state),
    dispose(){if(closed)return;closed=true;invalidate();controller.dispose();unsubscribe();}});
}
