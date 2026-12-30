import { generateSigningKey,generateEphemeralKey,randomId,randomSecret,sha256Hex,signTuple,verifyTuple,commitPair,pairTranscript,deriveSas,sessionStartTuple,sessionTranscript,deriveSession,encryptEnvelope,decryptEnvelope,closeSession } from './remote-crypto.mjs';
import {fileManifest,fileManifestHash,deriveFileTransfer,closeFileTransfer,FILE_WIRE_MAX} from './remote-file-crypto.mjs';
import {receiveRemoteFile} from './remote-file.mjs';
const BASE='/api/knowledge-remote/v1';
// These are bounded opportunistic reads after an authenticated read request,
// never a competing waiter/cursor or a changed relay quota. Slow responses fall
// back to the standard interval, and each browser has a small rolling budget.
const RESPONSE_BURST=[60,180,450], RESPONSE_BUDGET=24, RESPONSE_WINDOW_MS=60000;
const FAST_READ=new Set(['search','page','original_start','original_chunk']);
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
export function createRemoteTransport({owner,verifyOwner=async()=>false,fetcher=fetch,store=bindingStore(owner),clock=()=>Date.now(),wait=sleep,onRateLimit=()=>{}}){
  if(!owner)throw Error('account');
  let active=null,pending=null,serial=0,chain=Promise.resolve(),ephemeralPins=new Map(),fileBusy=null,busyRequests=0,pairGate=null,serverFileEnabled=null;
  const earlyPolls=[];
  const key=d=>d.pcId+':'+d.profileId;
  const binding=()=>sha256Hex('LinguistPro library/'+owner);
  const ensure=async(signal,expected=serial)=>{
    if(signal?.aborted||expected!==serial)throw Error('account');
    if(pairGate?.expected===expected){if(clock()>=pairGate.deadline||!await pairGate.foreground(pairGate.deadline))throw Error('expired');}
    else if(!await verifyOwner())throw Error('account');
    if(signal?.aborted||expected!==serial)throw Error('account');
  };
  async function api(path,data,signal,expected=serial,cleanup=false,deadline=clock()+65000,batchGate=null){
    // Immutable serialized packet. Only a definite pre-mutation rate rejection
    // from the authenticated relay can retry this exact ciphertext/sequence.
    const bodyText=JSON.stringify(data),eligible=!cleanup&&['/poll','/send'].includes(path);
    if(batchGate!==null&&(path!=='/file-ack'||cleanup||typeof batchGate!=='function'))throw Error('invalid');
    let announced=false;
    try{
      for(let attempt=0;;attempt++){
        if(batchGate)batchGate();else if(!cleanup)await ensure(signal,expected);
        const timeout=AbortSignal.timeout(10000),s=signal?AbortSignal.any([timeout,signal]):timeout;
        const a=await fetcher('/api/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:s});
        if(!a.ok)throw Error('account');const auth=await a.json();if(auth.user?.id!==owner||typeof auth.csrf!=='string'||!auth.csrf)throw Error('account');
        if(!cleanup&&expected!==serial)throw Error('expired');
        if(!cleanup&&pairGate?.expected===expected)await ensure(signal,expected);
        if(batchGate)batchGate();
        const r=await fetcher(BASE+path,{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:s,headers:{'Content-Type':'application/json','X-LP-CSRF':auth.csrf},body:bodyText});
        let body;try{body=await r.json();}catch{throw Error('invalid');}
        if(r.status===429&&body?.ok===false&&body.error==='KR_RATE'&&body.retrySafe===true){
          const ms=body.retryAfterMs;
          if(!eligible||!Number.isSafeInteger(ms)||ms<1000||ms>60000||attempt>=2||clock()+ms+1000>=deadline)throw Error('rate-limited');
          await ensure(signal,expected);announced=true;try{onRateLimit(ms);}catch{}
          await wait(ms,signal);await ensure(signal,expected);
          if(clock()>=deadline)throw Error('rate-limited');
          continue;
        }
        if(path==='/claim'&&r.status===409&&body?.error==='KR_PROFILE_CONFLICT'){
          await ensure(signal,expected);const c=body.conflict;
          if(!c||typeof c.pcId!=='string'||!ID.test(c.pcId)||typeof c.profileId!=='string'||!ID.test(c.profileId)||
             !Number.isSafeInteger(c.generation)||c.generation<1||typeof c.canReplace!=='boolean'||c.pcId===data.pcId)throw Error('invalid');
          const err=Error('profile-conflict');err.conflict={pcId:c.pcId,profileId:c.profileId,generation:c.generation,canReplace:c.canReplace};throw err;
        }
        if(r.status===409&&body?.error==='KR_REPLACE_STALE')throw Error('replace-stale');
        if(!r.ok||body?.ok!==true)throw Error(body?.error==='KR_OFFLINE'?'offline':body?.error==='KR_SESSION_EXPIRED'||(r.status===404&&['/send','/poll'].includes(path))?'expired':(body?.error==='KR_DISABLED'||path==='/devices'&&r.status===404)?'disabled':r.status===404?'revoked':r.status===401||r.status===403?'account':'unavailable');
        if(!cleanup)await ensure(signal,expected);if(batchGate)batchGate();
        if(path==='/poll'||path==='/capabilities')serverFileEnabled=typeof body.capabilities?.wholeFile==='boolean'?body.capabilities.wholeFile:null;
        return body;
      }
    }finally{if(announced&&expected===serial&&!signal?.aborted)try{onRateLimit(0);}catch{}}
  }
  async function pin(d){let p=ephemeralPins.get(key(d));if(!p)try{p=await store.get(d);}catch{}return p&&sameKey(p.pcKey,d.publicKey)&&ID.test(p.phoneId)&&p.signing?.privateKey&&p.signing?.publicKey?p:null;}
  async function persist(d,p){try{await store.put(d,p);}catch{ephemeralPins.set(key(d),p);}}
  async function forget(d){ephemeralPins.delete(key(d));try{await store.remove(d);}catch{}}
  function route(d,p){return {pcId:d.pcId,phoneId:p.phoneId};}
  function context(d,p,accountBinding,ids){return {accountBinding,pcId:d.pcId,profileId:d.profileId,phoneId:p.phoneId,generation:d.generation,...ids};}
  async function takeEvent(r,match,deadline,signal,expected,queue,fast=false){
    let burstIndex=0;
    while(clock()<deadline){
      await ensure(signal,expected);
      const index=queue.findIndex(match);if(index>=0)return queue.splice(index,1)[0];
      const data=await api('/poll',r,signal,expected,false,deadline);
      if(!Array.isArray(data.events)||data.events.length>8)throw Error('invalid');
      for(const event of data.events){if(!ID.test(event?.eventId)||!sameRoute(event.payload,r))throw Error('invalid');if(event.kind==='pair-reject')throw Error('revoked');queue.push(event);}
      if(queue.length>16)throw Error('invalid');
      if(!queue.some(match)){
        let delay=1200;
        const now=clock();while(earlyPolls.length&&earlyPolls[0]<=now-RESPONSE_WINDOW_MS)earlyPolls.shift();
        if(fast&&burstIndex<RESPONSE_BURST.length&&earlyPolls.length<RESPONSE_BUDGET){delay=RESPONSE_BURST[burstIndex++];earlyPolls.push(now);}
        else burstIndex=RESPONSE_BURST.length;
        const remaining=deadline-clock();if(remaining>0)await wait(Math.min(delay,remaining),signal);
      }
    }
    throw Error('expired');
  }
  async function pair(d,{signal,compare,foreground=verifyOwner}){
    const expected=serial;if(!d.enabled||!d.online||!ID.test(d.pcId)||!ID.test(d.profileId)||!Number.isSafeInteger(d.generation))throw Error('invalid');
    const deadline=clock()+115000;const gate={expected,deadline,foreground};pairGate=gate;
    let pairId=null;
    try{
    const signing=await generateSigningKey(),ephemeral=await generateEphemeralKey(),salt=randomSecret(),p={phoneId:randomId(),signing,pcKey:d.publicKey};
    const acct=await binding();const ctx=context(d,p,acct,{}),r=route(d,p),queue=[];
    const phone={signingKey:signing.publicKey,ephemeralPub:ephemeral.publicKey,salt};
    phone.commit=await commitPair('phone',ctx,phone.signingKey,phone.ephemeralPub,salt);
    const start=await api('/pair/start',{...r,phoneSigningKey:phone.signingKey,phoneCommit:phone.commit},signal,expected);
    if(!ID.test(start.pairId))throw Error('invalid');ctx.pairId=pairId=start.pairId;pending={...r,pairId:ctx.pairId};
    const matching=kind=>e=>e.kind===kind&&e.payload.pairId===ctx.pairId;
      const c=(await takeEvent(r,matching('pc-commit'),deadline,signal,expected,queue)).payload;
      if(!HASH.test(c.pcCommit))throw Error('invalid');
      await api('/pair/message',{...r,pairId:ctx.pairId,kind:'phone-reveal',payload:{ephemeralPub:phone.ephemeralPub,salt}},signal,expected);
      const reveal=(await takeEvent(r,matching('pc-reveal'),deadline,signal,expected,queue)).payload;
      const pc={signingKey:d.publicKey,commit:c.pcCommit,ephemeralPub:reveal.ephemeralPub,salt:reveal.salt};
      if(await commitPair('pc',ctx,pc.signingKey,pc.ephemeralPub,pc.salt)!==pc.commit)throw Error('invalid');
      const tuple=pairTranscript(ctx,phone,pc),sas=await deriveSas(ephemeral.privateKey,pc.ephemeralPub,tuple);
      if(!await compare(sas,deadline))throw Error('revoked');await ensure(signal,expected);
      const signature=await signTuple(signing.privateKey,tuple);
      await api('/pair/message',{...r,pairId:ctx.pairId,kind:'phone-confirm',payload:{signature}},signal,expected);
      const conf=(await takeEvent(r,matching('pc-confirm'),deadline,signal,expected,queue)).payload;
      if(!await verifyTuple(d.publicKey,tuple,conf.signature))throw Error('invalid');await ensure(signal,expected);
      await persist(d,p);pending=null;
    }finally{if(pairGate===gate)pairGate=null;if(pairId&&pending?.pairId===pairId){const cancelled=pending;pending=null;api('/pair/cancel',cancelled,undefined,serial,true).catch(()=>{});}}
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
    if(!['status','search','page','original_start','original_chunk','original_cancel','file_prepare','file_accept','file_cancel','document_info','document_page','document_validate','document_cancel'].includes(op))throw Error('invalid');await ensure(signal,expected);
    // A fresh server check precedes PC manifest preparation and acceptance.
    // The relay cannot inspect encrypted op names; it still gates every file route.
    if(op==='file_prepare'||op==='file_accept'){
      try{await api('/capabilities',{},signal,expected);}catch(e){if(e.message==='account'||e.message==='expired')throw e;serverFileEnabled=null;}
      if(serverFileEnabled!==true)throw Error(serverFileEnabled===false?'file-server-disabled':'file-server-unavailable');
    }
    const requestId=randomId(),packet=await encryptEnvelope(session.cipher,requestId,{...args,op});
    await api('/send',{pcId:session.pcId,phoneId:session.phoneId,sessionId:session.sessionId,requestId,...packet},signal,expected,false,Math.min(session.expiresAt*1000,clock()+65000));
    const response=(await takeEvent({pcId:session.pcId,phoneId:session.phoneId},e=>e.kind==='response'&&e.payload.sessionId===session.sessionId&&e.payload.requestId===requestId,Math.min(session.expiresAt*1000,clock()+27000),signal,expected,session.queue,FAST_READ.has(op))).payload;
    const result=await decryptEnvelope(session.cipher,requestId,response.seq,response.ciphertext);
    await ensure(signal,expected);if(!result||result.ok===false){if(result?.ok===false&&result.error==='rate'&&op==='search')throw Error('operation-rate-limited');if(result?.ok===false&&op.startsWith('original_'))throw Error('original-unavailable');if(result?.ok===false&&op.startsWith('file_'))throw Error('file-unavailable');if(result?.ok===false&&op.startsWith('document_'))throw Error('document-unavailable');throw Error('unavailable');}const payload=result.result??result;
    return op==='status'?{...payload,serverFileEnabled}:payload;
  }
  function request(op,args={},options={}){const expected=serial;busyRequests++;const p=chain.then(()=>job(op,args,options.signal,expected)).catch(async error=>{if(expected===serial&&!['original-unavailable','file-unavailable','file-server-disabled','file-server-unavailable','document-unavailable','operation-rate-limited'].includes(error.message)){if(error.message==='revoked'&&active?.device)await forget(active.device);close();}throw error;}).finally(()=>{busyRequests--;});chain=p.catch(()=>{});return p;}
  function fileRoute(session,transferId){return {pcId:session.pcId,phoneId:session.phoneId,sessionId:session.sessionId,transferId};}
  async function binaryPull(r,expectedIndex,signal,expected,batchGate=null){
    if(batchGate)batchGate();else await ensure(signal,expected);const timeout=AbortSignal.timeout(35000),s=signal?AbortSignal.any([timeout,signal]):timeout;
    const a=await fetcher('/api/auth/me',{credentials:'same-origin',cache:'no-store',redirect:'error',signal:s});if(!a.ok)throw Error('account');const auth=await a.json();if(auth.user?.id!==owner||typeof auth.csrf!=='string'||!auth.csrf||expected!==serial)throw Error('account');if(batchGate)batchGate();
    const response=await fetcher(BASE+'/file-pull',{method:'POST',credentials:'same-origin',cache:'no-store',redirect:'error',referrerPolicy:'no-referrer',signal:s,headers:{'Content-Type':'application/json','X-LP-CSRF':auth.csrf},body:JSON.stringify({...r,expectedIndex})});
    if(response.status===204){await ensure(signal,expected);if(batchGate)batchGate();return null;}
    if(response.status!==200){let code;try{code=(await response.json()).error;}catch{}throw Error(code==='KR_OFFLINE'?'offline':response.status===401||response.status===403?'account':response.status===404?'expired':'file-transport');}
    const contentType=response.headers.get('content-type'),encoding=response.headers.get('content-encoding'),length=response.headers.get('content-length');
    if(contentType!=='application/octet-stream'||encoding&&encoding.toLowerCase()!=='identity'||length!==null&&(!/^[0-9]+$/.test(length)||Number(length)>FILE_WIRE_MAX||Number(length)<66)){await response.body?.cancel?.();throw Error('file-invalid');}
    if(!response.body?.getReader)throw Error('file-invalid');
    const reader=response.body.getReader(),parts=[];let total=0;
    try{for(;;){const part=await reader.read();if(batchGate)batchGate();if(part.done)break;if(!(part.value instanceof Uint8Array)||total+part.value.length>FILE_WIRE_MAX)throw Error('file-invalid');parts.push(part.value);total+=part.value.length;}
      if(total<66||length!==null&&total!==Number(length))throw Error('file-invalid');const bytes=new Uint8Array(total);let at=0;for(const part of parts){bytes.set(part,at);at+=part.length;}await ensure(signal,expected);if(batchGate)batchGate();return bytes;
    }catch(err){try{await reader.cancel();}catch{}throw err;}finally{reader.releaseLock?.();}
  }
  async function cancelFile(transferId,{signal}={}){
    const session=active,expected=serial;if(!session?.cipher||!ID.test(transferId)||signal?.aborted)return;
    try{await api('/file-cancel',fileRoute(session,transferId),signal,expected);}catch(error){if(!['revoked','expired'].includes(error.message)&&expected===serial){if(error.message==='offline'||error.message==='account')close();}}
    if(expected!==serial||signal?.aborted)return;
    try{await request('file_cancel',{transferId},{signal});}catch{}
  }
  async function downloadFile(rawManifest,{signal,stillCurrent=async()=>false,isCurrent=null,onProgress=()=>{},batchLocalChecks=false}={}){
    const session=active,expected=serial,m=fileManifest(rawManifest);
    if(!session?.cipher||fileBusy||m.expiresAt>session.expiresAt||clock()>=m.expiresAt*1000)throw Error('file-expired');
    const flight={};fileBusy=flight;let transfer=null;
    const locallyCurrent=()=>serverFileEnabled===true&&!signal?.aborted&&expected===serial&&active===session&&clock()<session.expiresAt*1000&&(isCurrent===null||typeof isCurrent==='function'&&isCurrent()===true);
    const current=async()=>{if(!locallyCurrent()||!await stillCurrent())return false;await ensure(signal,expected);return locallyCurrent();};
    // The production UI supplies a synchronous, fail-closed owner/view fence.
    // Inside the file receiver each protected round-trip freshly fetches auth/me
    // (owner+CSRF), the relay revalidates the same cookie/session, then we freshly
    // invoke verifyOwner again before handing bytes/ACK to the local receiver.
    // No owner/CSRF cache or reuse across round-trips. Keep all initial/final
    // checks, and the original more conservative path for other callers.
    const batchGate=batchLocalChecks===true&&typeof isCurrent==='function'&&signal?()=>{if(!locallyCurrent())throw Error('file-cancelled');}:null;
    const receiverCurrent=batchGate?async()=>locallyCurrent():current;
    try{
      if(!await current())throw Error('file-cancelled');const manifestSha256=await fileManifestHash(m);transfer=await deriveFileTransfer(session.cipher,m,manifestSha256);if(!await current())throw Error('file-cancelled');
      const accepted=await request('file_accept',{transferId:m.transferId,manifestSha256},{signal});if(accepted.transferId!==m.transferId)throw Error('file-invalid');if(!await current())throw Error('file-cancelled');
      const r=fileRoute(session,m.transferId);await api('/file-ready',r,signal,expected);if(!await current())throw Error('file-cancelled');
      return await receiveRemoteFile({manifest:m,manifestSha256,transfer,route:{...r,generation:session.device.generation},stillCurrent:receiverCurrent,verifyFinal:async()=>{if(!await current())return false;const live=await request('status',{}, {signal});return live?.canDownload===true&&live?.serverFileEnabled===true&&await current();},stillLocal:locallyCurrent,clock,onProgress,onWait:ms=>wait(ms,signal),pull:index=>binaryPull(r,index,signal,expected,batchGate),ack:async nextIndex=>{const reply=await api('/file-ack',{...r,nextIndex},signal,expected,false,clock()+65000,batchGate);if(reply.nextAck!==nextIndex||reply.done!==(nextIndex===m.count))throw Error('file-invalid');}});
    }catch(error){if(expected===serial&&!signal?.aborted){await cancelFile(m.transferId,{signal});if(expected===serial&&!['file-cancelled','file-unavailable','file-server-disabled','file-server-unavailable'].includes(error.message))close();}if(['file-cancelled','file-unavailable','file-server-disabled','file-server-unavailable','file-expired','file-hash','file-invalid','file-transport','account','revoked','offline','expired','unavailable'].includes(error.message))throw error;throw Error('file-transport');}
    finally{if(transfer)closeFileTransfer(transfer);if(fileBusy===flight)fileBusy=null;}
  }
  function close(){const old=active,waiting=pending;fileBusy=null;serverFileEnabled=null;if(old?.cipher)closeSession(old.cipher);serial++;active=pending=pairGate=null;chain=Promise.resolve();if(old)api('/session/end',{pcId:old.pcId,phoneId:old.phoneId,sessionId:old.sessionId},undefined,serial,true).catch(()=>{});if(waiting)api('/pair/cancel',waiting,undefined,serial,true).catch(()=>{});}
  return {async devices(){const d=await api('/devices',{});if(!Array.isArray(d.devices))throw Error('invalid');return d.devices;},
    isPaired:async d=>!!await pin(d),claim:data=>api('/claim',data),replaceOrphan:(data,c)=>api('/claim/replace-orphan',{...data,oldPcId:c.pcId,oldGeneration:c.generation}),pair,connect,
    request,downloadFile,cancelFile,isBusy:()=>busyRequests>0,
    // A synchronous, non-secret identity fence for the short-lived explicit
    // browser handoff after a fresh encrypted grant check. No new authority.
    handoffGuard(){const session=active,expected=serial;return ()=>serverFileEnabled===true&&!!session?.cipher&&active===session&&expected===serial&&clock()<session.expiresAt*1000;},
    async revoke(d){const p=await pin(d);if(!p)return;try{await api('/revoke',route(d,p));await forget(d);}catch(error){if(error.message==='revoked')await forget(d);else throw error;}finally{close();}},close};
}
