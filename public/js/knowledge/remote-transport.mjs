import { generateSigningKey,generateEphemeralKey,randomId,randomSecret,sha256Hex,signTuple,verifyTuple,commitPair,pairTranscript,deriveSas,sessionStartTuple,sessionTranscript,deriveSession,encryptEnvelope,decryptEnvelope,closeSession } from './remote-crypto.mjs';
const BASE='/api/knowledge-remote/v1';
const ID=/^[0-9a-f]{32}$/, HASH=/^[0-9a-f]{64}$/;
const sameKey=(a,b)=>a&&b&&a.kty==='EC'&&b.kty==='EC'&&a.crv==='P-256'&&b.crv==='P-256'&&a.x===b.x&&a.y===b.y;
const sleep=(ms,signal)=>new Promise((resolve,reject)=>{if(signal?.aborted)return reject(Error('expired'));const stop=()=>{clearTimeout(id);reject(Error('expired'));};const id=setTimeout(()=>{signal?.removeEventListener('abort',stop);resolve();},ms);signal?.addEventListener('abort',stop,{once:true});});
const sameRoute=(p,r)=>p?.pcId===r.pcId&&p?.phoneId===r.phoneId;
function bindingStore(owner){
  // Contains only non-exportable signing key, approved public key pin and IDs.
  // No search text, session keys, device credentials, pairing secrets or pages.
  let db;
  async function open(){if(db)return db;db=await new Promise((resolve,reject)=>{const r=indexedDB.open('lp-knowledge-remote-v1',1);r.onupgradeneeded=()=>r.result.createObjectStore('approved');r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(Error('storage'));r.onblocked=()=>reject(Error('storage'));});return db;}
  async function access(device,method,value){const d=await open(),key=owner+':'+device.pcId+':'+device.profileId;return new Promise((resolve,reject)=>{const tx=d.transaction('approved',method==='get'?'readonly':'readwrite'),s=tx.objectStore('approved'),r=method==='get'?s.get(key):method==='put'?s.put(value,key):s.delete(key);tx.oncomplete=()=>resolve(r.result);tx.onerror=tx.onabort=()=>reject(Error('storage'));});}
  return {get:d=>access(d,'get'),put:(d,v)=>access(d,'put',v),remove:d=>access(d,'delete')};
}
export function createRemoteTransport({owner,verifyOwner=async()=>false,fetcher=fetch,store=bindingStore(owner),clock=()=>Date.now(),wait=sleep}){
  if(!owner)throw Error('account');
  let active=null,pending=null,serial=0,chain=Promise.resolve(),ephemeralPins=new Map();
  const key=d=>d.pcId+':'+d.profileId;
  const binding=()=>sha256Hex('LinguistPro library/'+owner);
  const ensure=async(signal,expected=serial)=>{if(signal?.aborted||expected!==serial||!await verifyOwner()||signal?.aborted||expected!==serial)throw Error('account');};
  async function api(path,data,signal,expected=serial,cleanup=false){
    if(!cleanup)await ensure(signal,expected);
    const timeout=AbortSignal.timeout(10000),s=signal?AbortSignal.any([timeout,signal]):timeout;
    // Every relay operation, including poll, verifies current browser account and CSRF.
    const a=await fetcher('/api/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:s});
    if(!a.ok)throw Error('account');const auth=await a.json();if(auth.user?.id!==owner||typeof auth.csrf!=='string'||!auth.csrf)throw Error('account');
    if(!cleanup&&expected!==serial)throw Error('expired');
    const r=await fetcher(BASE+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:s,headers:{'Content-Type':'application/json','X-LP-CSRF':auth.csrf},body:JSON.stringify(data)});
    let body;try{body=await r.json();}catch{throw Error('invalid');}
    if(!r.ok||body?.ok!==true)throw Error(body?.error==='KR_OFFLINE'?'offline':body?.error==='KR_SESSION_EXPIRED'||(r.status===404&&['/send','/poll'].includes(path))?'expired':path==='/devices'&&r.status===404?'disabled':r.status===404?'revoked':r.status===401||r.status===403?'account':'unavailable');
    if(!cleanup)await ensure(signal,expected);return body;
  }
  async function pin(d){let p=ephemeralPins.get(key(d));if(!p)try{p=await store.get(d);}catch{}return p&&sameKey(p.pcKey,d.publicKey)&&ID.test(p.phoneId)&&p.signing?.privateKey&&p.signing?.publicKey?p:null;}
  async function persist(d,p){try{await store.put(d,p);}catch{ephemeralPins.set(key(d),p);}}
  async function forget(d){ephemeralPins.delete(key(d));try{await store.remove(d);}catch{}}
  function route(d,p){return {pcId:d.pcId,phoneId:p.phoneId};}
  function context(d,p,accountBinding,ids){return {accountBinding,pcId:d.pcId,profileId:d.profileId,phoneId:p.phoneId,generation:d.generation,...ids};}
  async function takeEvent(r,match,deadline,signal,expected,queue){
    while(clock()<deadline){
      await ensure(signal,expected);
      const index=queue.findIndex(match);if(index>=0)return queue.splice(index,1)[0];
      const data=await api('/poll',r,signal,expected);
      if(!Array.isArray(data.events)||data.events.length>8)throw Error('invalid');
      for(const event of data.events){if(!ID.test(event?.eventId)||!sameRoute(event.payload,r))throw Error('invalid');if(event.kind==='pair-reject')throw Error('revoked');queue.push(event);}
      if(queue.length>16)throw Error('invalid');if(!queue.some(match))await wait(1200,signal);
    }
    throw Error('expired');
  }
  async function pair(d,{signal,compare}){
    const expected=serial;if(!d.enabled||!d.online||!ID.test(d.pcId)||!ID.test(d.profileId)||!Number.isSafeInteger(d.generation))throw Error('invalid');
    const signing=await generateSigningKey(),ephemeral=await generateEphemeralKey(),salt=randomSecret(),p={phoneId:randomId(),signing,pcKey:d.publicKey};
    const acct=await binding();const ctx=context(d,p,acct,{}),r=route(d,p),queue=[];
    const phone={signingKey:signing.publicKey,ephemeralPub:ephemeral.publicKey,salt};
    phone.commit=await commitPair('phone',ctx,phone.signingKey,phone.ephemeralPub,salt);
    const start=await api('/pair/start',{...r,phoneSigningKey:phone.signingKey,phoneCommit:phone.commit},signal,expected);
    if(!ID.test(start.pairId))throw Error('invalid');ctx.pairId=start.pairId;pending={...r,pairId:ctx.pairId};
    const deadline=clock()+115000,matching=kind=>e=>e.kind===kind&&e.payload.pairId===ctx.pairId;
    try{
      const c=(await takeEvent(r,matching('pc-commit'),deadline,signal,expected,queue)).payload;
      if(!HASH.test(c.pcCommit))throw Error('invalid');
      await api('/pair/message',{...r,pairId:ctx.pairId,kind:'phone-reveal',payload:{ephemeralPub:phone.ephemeralPub,salt}},signal,expected);
      const reveal=(await takeEvent(r,matching('pc-reveal'),deadline,signal,expected,queue)).payload;
      const pc={signingKey:d.publicKey,commit:c.pcCommit,ephemeralPub:reveal.ephemeralPub,salt:reveal.salt};
      if(await commitPair('pc',ctx,pc.signingKey,pc.ephemeralPub,pc.salt)!==pc.commit)throw Error('invalid');
      const tuple=pairTranscript(ctx,phone,pc),sas=await deriveSas(ephemeral.privateKey,pc.ephemeralPub,tuple);
      if(!await compare(sas))throw Error('revoked');await ensure(signal,expected);
      const signature=await signTuple(signing.privateKey,tuple);
      await api('/pair/message',{...r,pairId:ctx.pairId,kind:'phone-confirm',payload:{signature}},signal,expected);
      const conf=(await takeEvent(r,matching('pc-confirm'),deadline,signal,expected,queue)).payload;
      if(!await verifyTuple(d.publicKey,tuple,conf.signature))throw Error('invalid');await ensure(signal,expected);
      await persist(d,p);pending=null;
    }finally{if(pending?.pairId===ctx.pairId){const cancelled=pending;pending=null;api('/pair/cancel',cancelled,undefined,serial,true).catch(()=>{});}}
  }
  async function connect(d,{signal}={}){
    const expected=serial,p=await pin(d);if(!p)throw Error('revoked');const r=route(d,p),queue=[];
    const ctx=context(d,p,await binding(),{sessionId:randomId()}),ephemeral=await generateEphemeralKey(),phoneNonce=randomSecret(),expiresAt=Math.floor(clock()/1000)+570;
    const phoneSig=await signTuple(p.signing.privateKey,sessionStartTuple(ctx,ephemeral.publicKey,phoneNonce,expiresAt));
    await ensure(signal,expected);const sess={...r,sessionId:ctx.sessionId};active={...sess,expected,expiresAt,queue,device:d};
    try{
      await api('/session/start',{...r,sessionId:ctx.sessionId,ephemeralPub:ephemeral.publicKey,phoneNonce,phoneSig,expiresAt},signal,expected);
      const answer=(await takeEvent(r,e=>e.kind==='session-accept'&&e.payload.sessionId===ctx.sessionId,clock()+25000,signal,expected,queue)).payload;
      const tuple=sessionTranscript(ctx,ephemeral.publicKey,phoneNonce,answer.ephemeralPub,answer.pcNonce,expiresAt);
      if(!await verifyTuple(p.pcKey,tuple,answer.pcSig))throw Error('invalid');
      const cipher=await deriveSession(ephemeral.privateKey,answer.ephemeralPub,tuple,'phone');await ensure(signal,expected);
      if(active?.sessionId!==ctx.sessionId)throw Error('expired');active.cipher=cipher;
    }catch(e){if(e.message==='revoked')await forget(d);close();throw e;}
  }
  async function job(op,args,signal,expected){
    const session=active;if(!session?.cipher||session.expected!==expected||clock()>=session.expiresAt*1000)throw Error('expired');
    if(!['status','search','page','original_start','original_chunk','original_cancel'].includes(op))throw Error('invalid');await ensure(signal,expected);
    const requestId=randomId(),packet=await encryptEnvelope(session.cipher,requestId,{...args,op});
    await api('/send',{pcId:session.pcId,phoneId:session.phoneId,sessionId:session.sessionId,requestId,...packet},signal,expected);
    const response=(await takeEvent({pcId:session.pcId,phoneId:session.phoneId},e=>e.kind==='response'&&e.payload.sessionId===session.sessionId&&e.payload.requestId===requestId,clock()+27000,signal,expected,session.queue)).payload;
    const result=await decryptEnvelope(session.cipher,requestId,response.seq,response.ciphertext);
    await ensure(signal,expected);if(!result||result.ok===false){if(result?.ok===false&&op.startsWith('original_'))throw Error('original-unavailable');throw Error('unavailable');}return result.result??result;
  }
  function close(){const old=active,waiting=pending;if(old?.cipher)closeSession(old.cipher);serial++;active=pending=null;chain=Promise.resolve();if(old)api('/session/end',{pcId:old.pcId,phoneId:old.phoneId,sessionId:old.sessionId},undefined,serial,true).catch(()=>{});if(waiting)api('/pair/cancel',waiting,undefined,serial,true).catch(()=>{});}
  return {async devices(){const d=await api('/devices',{});if(!Array.isArray(d.devices))throw Error('invalid');return d.devices;},
    isPaired:async d=>!!await pin(d),claim:data=>api('/claim',data),pair,connect,
    request(op,args={},options={}){const expected=serial;const p=chain.then(()=>job(op,args,options.signal,expected)).catch(async error=>{if(expected===serial&&error.message!=='original-unavailable'){if(error.message==='revoked'&&active?.device)await forget(active.device);close();}throw error;});chain=p.catch(()=>{});return p;},
    async revoke(d){const p=await pin(d);if(!p)return;try{await api('/revoke',route(d,p));await forget(d);}catch(error){if(error.message==='revoked')await forget(d);else throw error;}finally{close();}},close};
}
