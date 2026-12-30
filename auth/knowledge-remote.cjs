'use strict';
// R1b: tightly scoped authenticated relay. Contents never leave memory.
// Only public grants persist; restart drops all online state and sessions; PC must prove fresh restore.
const crypto = require('node:crypto');
const {FILE_BODY_CAP,parseBatch,createFileRelay}=require('./knowledge-remote-file.cjs');
const BASE='/api/knowledge-remote/v1';
const roles=new Set(['owner','member','learner']);
const TTL={claim:120_000,pair:120_000,session:600_000,idle:120_000,request:30_000,online:60_000};
const MAX_PC=16, MAX_PHONE=3, MAX_QUEUE=8, MAX_NONCES=512, MAX_POLL_WAIT=5000;
const PC_ROUTES=new Set(['/pc/claim-start','/pc/restore-challenge','/pc/restore','/pc/claim-approve','/pc/poll','/pc/event','/pc/revoke','/pc/suspend','/pc/file-open','/pc/file-put','/pc/file-cancel']);
const BROWSER_ROUTES=new Set(['/claim','/claim/replace-orphan','/devices','/capabilities','/pair/start','/pair/message','/pair/cancel','/poll','/session/start','/send','/revoke','/session/end','/file-ready','/file-pull','/file-ack','/file-cancel']);
const SAFE_RATE_RETRY=new Set(['/pc/poll','/poll','/send','/pc/event']);
const FILE_ROUTES=new Set(['/pc/file-open','/pc/file-put','/pc/file-cancel','/file-ready','/file-pull','/file-ack','/file-cancel']);
const id=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const binding=x=>sha('LinguistPro library/'+x);
const randomId=()=>crypto.randomBytes(16).toString('hex');
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&crypto.timingSafeEqual(Buffer.from(a),Buffer.from(b));
const bytes=(s,min,max=min)=>{if(typeof s!=='string'||s.length>Math.ceil(max*4/3)||!/^[A-Za-z0-9_-]+$/.test(s))return false;const v=Buffer.from(s,'base64url');return v.length>=min&&v.length<=max&&v.toString('base64url')===s;};
function shape(o,required,optional=[]){
  if(!o||typeof o!=='object'||Array.isArray(o)||Object.getPrototypeOf(o)!==Object.prototype)return false;
  const keys=Object.keys(o);return required.every(k=>Object.hasOwn(o,k))&&keys.every(k=>required.includes(k)||optional.includes(k));
}
function pub(o){
  if(!shape(o,['kty','crv','x','y'])||o.kty!=='EC'||o.crv!=='P-256'||!bytes(o.x,32)||!bytes(o.y,32))return null;
  try{return crypto.createPublicKey({key:o,format:'jwk'});}catch{return null;}
}
function error(status,error='KR_INVALID'){return {status,body:{ok:false,error}};}
function ok(body={}){return {status:200,body:{ok:true,...body}};}
function verify(key,raw,sig){return bytes(sig,64)&&crypto.verify('sha256',raw,{key,dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url'));}
function createRelay({enabled=()=>false,allowedAccounts=()=>[],sessionActive=async()=>false,clock=()=>Date.now(),registry=null,fileEnabled=()=>false,singleRelay=()=>false}={}){
  const pcs=new Map(), rate=new Map(),claimReplay=new Map(),traffic=new Map(),restoreChallenges=new Map(),restoreReplay=new Map();
  const now=()=>clock();
  let recoverySince=now();
  // Waiters copy no payload or key material and never hold the serialized dispatch chain.
  const pcWaiters=new Map();
  const WAIT=Symbol('pc-poll-wait');
  function finishWait(w){clearTimeout(w.timer);w.signal?.removeEventListener('abort',w.abort);if(pcWaiters.get(w.pc.id)===w)pcWaiters.delete(w.pc.id);}
  function cancelWait(pcId){const w=pcWaiters.get(pcId);if(w){w.cancelled=true;w.wake();finishWait(w);}}
  function dropPc(pcId){cancelWait(pcId);pcs.delete(pcId);}
  function registerWait(pc,ms,signal){
    if(signal?.aborted)return error(499,'KR_ABORTED');
    if(pcWaiters.has(pc.id)||pcWaiters.size>=MAX_PC)return error(429,'KR_BUSY');
    let wake;const promise=new Promise(resolve=>{wake=resolve;});
    const w={pc,generation:pc.generation,signal,promise,wake:()=>{clearTimeout(w.timer);wake();},cancelled:false};
    w.abort=()=>{w.cancelled=true;w.wake();};
    pcWaiters.set(pc.id,w);w.timer=setTimeout(w.wake,Math.min(ms,MAX_POLL_WAIT));
    signal?.addEventListener('abort',w.abort,{once:true});if(signal?.aborted)w.abort();
    return {[WAIT]:w};
  }
  const files=createFileRelay({enabled:()=>enabled()===true&&fileEnabled()===true,clock,
    live:slot=>{const pc=pcs.get(slot.pcId),p=pc?.phones.get(slot.phoneId),s=p?.session;
      return !!pc&&pc.enabled&&enabledAccount(pc.accountId)&&online(pc)&&pc.accountId===slot.accountId&&pc.generation===slot.generation&&p?.approved&&
        !!s&&s.accepted&&s.id===slot.sessionId&&s.sid===slot.sid&&s.expires>now()&&s.last+TTL.idle>now();},
    notify:(slot,kind,extra)=>{const pc=pcs.get(slot.pcId);return !!pc&&enqueue(pc.queue,kind,{pcId:slot.pcId,phoneId:slot.phoneId,sessionId:slot.sessionId,transferId:slot.transferId,...extra},
      {phoneId:slot.phoneId,sessionId:slot.sessionId,sid:slot.sid,expires:Math.min(slot.expires,now()+TTL.request)});}});
  function enabledAccount(user){return enabled()===true&&typeof user==='string'&&allowedAccounts().includes(user);}
  function clear(){recoverySince=now();for(const pcId of pcWaiters.keys())cancelWait(pcId);files.clear();pcs.clear();rate.clear();claimReplay.clear();traffic.clear();restoreChallenges.clear();restoreReplay.clear();}
  function purge(){
    const t=now();
    for(const [k,v] of claimReplay)if(v<=t)claimReplay.delete(k);
    for(const [k,v] of restoreReplay)if(v<=t)restoreReplay.delete(k);
    for(const [k,v] of restoreChallenges)if(v.expires<=t)restoreChallenges.delete(k);
    for(const [k,v] of rate)if(v.until<=t)rate.delete(k);
    for(const [k,v] of traffic)if(v.until<=t)traffic.delete(k);
    for(const [pcId,pc] of pcs){
      if(!enabledAccount(pc.accountId)||(!pc.enabled&&pc.claimExpiry<=t)||pc.deadline<=t){dropPc(pcId);continue;}
      for(const [n,expires] of pc.nonces)if(expires<=t)pc.nonces.delete(n);
      for(const [phoneId,phone] of pc.phones){
        if(!phone.approved&&phone.expiry<=t){pc.phones.delete(phoneId);continue;}
        if(phone.session&&(phone.session.expires<=t||phone.session.last+TTL.idle<=t))phone.session=null;
        if(phone.session)for(const [rid,r] of phone.session.requests)if(r.expires<=t)phone.session.requests.delete(rid);
        phone.queue=phone.queue.filter(e=>e.expires>t&&(!e.sessionId||phone.session?.id===e.sessionId));
      }
      pc.queue=pc.queue.filter(e=>e.expires>t&&(!e.phoneId||pc.phones.has(e.phoneId))&&(!e.sessionId||pc.phones.get(e.phoneId)?.session?.id===e.sessionId));
    }
    files.prune();
  }
  function allowedRate(key,max=120,window=60_000){
    if(typeof key!=='string'||key.length>200)return false;
    const t=now();let b=rate.get(key);
    if(!b||b.until<=t){if(rate.size>=4096)return false;b={n:0,until:t+window};rate.set(key,b);}
    if(b.n>=max)return false;b.n++;return true;
  }
  function allowedTraffic(key,n){
    const t=now();let b=traffic.get(key);if(!b||b.until<=t){if(traffic.size>=64)return false;b={n:0,until:t+60_000};traffic.set(key,b);}
    if(b.n+n>10*1024*1024)return false;b.n+=n;return true;
  }
  function rateRejected(path,key,byteBudget=false){
    if(!SAFE_RATE_RETRY.has(path))return error(429,'KR_RATE');
    const bucket=(byteBudget?traffic:rate).get(key);
    // Only definite pre-mutation rejections get this marker. Missing bucket
    // means limiter-map capacity, not permission to retry indefinitely.
    const retryAfterMs=Math.max(1000,Math.min(60000,Math.ceil((bucket?.until??now()+1000)-now())));
    return {status:429,body:{ok:false,error:'KR_RATE',retryAfterMs,retrySafe:true}};
  }
  function accountFor(s){return allowedAccounts().find(a=>binding(a)===s);}
  function getPc(pcId,account){const p=pcs.get(pcId);return p&&p.accountId===account?p:null;}
  const alive=(pc,phone)=>pcs.get(pc.id)===pc&&(!phone||pc.phones.get(phone.id)===phone);
  function enqueue(queue,kind,payload,{phoneId,sessionId,sid,expires=now()+TTL.pair}={}){
    if(queue.length>=MAX_QUEUE)return false;
    const size=Buffer.byteLength(JSON.stringify(payload),'utf8');
    const queueBytes=q=>q.reduce((n,e)=>n+e.size,0);
    let total=0;for(const pc of pcs.values()){total+=queueBytes(pc.queue);for(const p of pc.phones.values())total+=queueBytes(p.queue);}
    if(size+queueBytes(queue)>2*1024*1024||size+total>16*1024*1024)return false;
    queue.push({eventId:randomId(),kind,payload,phoneId,sessionId,sid,expires,size});
    for(const w of pcWaiters.values())if(w.pc.queue===queue)w.wake();
    return true;
  }
  function exposed(e){return {eventId:e.eventId,kind:e.kind,payload:e.payload};}
  async function validSession(pc,sid){try{return !!sid&&await sessionActive(pc.accountId,sid)===true;}catch{return false;}}
  function invalidateSid(pc,sid){
    if(!sid)return;pc.queue=pc.queue.filter(e=>e.sid!==sid);
    for(const [id,p] of pc.phones){
      if(!p.approved&&p.sid===sid){pc.phones.delete(id);enqueue(pc.queue,'pair-cancel',{pcId:pc.id,phoneId:p.id,pairId:p.pairId},{expires:now()+TTL.request});continue;}
      if(p.session?.sid===sid){
        const old=p.session;files.cancelFor(pc.id,p.id,old.id);p.session=null;enqueue(pc.queue,'session-end',{pcId:pc.id,phoneId:p.id,sessionId:old.id},{phoneId:p.id,expires:now()+TTL.request});
      }
      p.queue=p.queue.filter(e=>e.sid!==sid);
    }
  }
  const online=pc=>pc.lastSeen+TTL.online>now();
  function revoke(pc,phoneId){
    // A phone-only revoke may notify the same authenticated PC of the new
    // generation, but a previously waiting proof must never deliver new-session data.
    const waiting=pcWaiters.get(pc.id);if(phoneId&&waiting){waiting.revokeNotice=true;waiting.wake();}else cancelWait(pc.id);
    files.cancelFor(pc.id);pc.generation++;
    if(phoneId)pc.phones.delete(phoneId);else pc.enabled=false;
    pc.queue=[];for(const [id,p] of pc.phones){if(!p.approved){pc.phones.delete(id);continue;}p.session=null;p.queue=[];}
    if(phoneId)enqueue(pc.queue,'revoked',{generation:pc.generation,phoneId},{expires:now()+TTL.online});
    if(!phoneId){pc.phones.clear();dropPc(pc.id);}
  }
  function challenge(path,pcId,headers,raw,key,pc){
    const ts=headers.ts,nonce=headers.nonce,sig=headers.sig;
    if(!/^(?:0|[1-9][0-9]{0,11})$/.test(ts||'')||Math.abs(Number(ts)*1000-now())>60_000||!bytes(nonce,16)||!key||!raw||!Buffer.isBuffer(raw))return false;
    if(pc&&(pc.nonces.has(nonce)||pc.nonces.size>=MAX_NONCES))return false;
    const message=Buffer.from(['LP-KR-POP1','POST',BASE+path,pcId,ts,nonce,sha(raw)].join('\n'),'utf8');
    if(!verify(key,message,sig))return false;
    if(pc)pc.nonces.set(nonce,now()+120_000);
    return true;
  }
  let chain=Promise.resolve(),pending=0,filePending=0,fileStatsSeen=false;
  function serialize(fn){
    const result=chain.then(async()=>{try{return await fn();}catch{clear();return error(503,'KR_UNAVAILABLE');}});
    chain=result.catch(()=>{});return result;
  }
  async function handle(input){
    const scoped=FILE_ROUTES.has(input.path);
    if(pending>=64||(scoped&&filePending>=8))return error(429,'KR_BUSY');pending++;if(scoped)filePending++;
    let first;
    try{first=await serialize(()=>dispatch(input));}finally{pending--;if(scoped)filePending--;}
    const w=first?.[WAIT];if(!w)return first;
    // The first dispatch has returned and released the chain. Other requests
    // can now enqueue or revoke this wait without deadlocking all accounts.
    try{await w.promise;return await serialize(()=>resumeWait(w));}
    finally{finishWait(w);}
  }
  async function resumeWait(w){
    const pc=w.pc;
    if(w.cancelled||w.signal?.aborted||pcWaiters.get(pc.id)!==w)return error(404);
    purge();
    if(!alive(pc)||!pc.enabled||(!w.revokeNotice&&pc.generation!==w.generation)||!enabledAccount(pc.accountId)||!online(pc)||pc.deadline<=now())return error(404);
    if(registry&&(!await registry.ready()||!durableMatches(pc,await registry.get(pc.id)))){files.cancelFor(pc.id);dropPc(pc.id);return error(401,'KR_PROOF');}
    if(w.cancelled||w.signal?.aborted||pcWaiters.get(pc.id)!==w||!alive(pc)||!enabledAccount(pc.accountId)||!online(pc)||pc.deadline<=now())return error(404);
    if(pc.generation!==w.generation){
      if(!w.revokeNotice)return error(404);
      // A single revocation notice is non-private control metadata; on multiple
      // generation changes send no event, causing the PC to drop all local pins.
      // Never release any later request/session event using the waiting proof.
      const events=pc.generation===w.generation+1?pc.queue.filter(e=>e.kind==='revoked'&&e.payload.generation===pc.generation&&e.expires>now()).slice(0,1):[];
      pc.queue=pc.queue.filter(e=>!events.includes(e));
      return {...ok({generation:pc.generation,events:events.map(exposed)}),lease:{pcId:pc.id,generation:pc.generation,events}};
    }
    return drainPc(pc,w);
  }
  const sameKey=(a,b)=>a&&b&&a.x===b.x&&a.y===b.y&&a.kty===b.kty&&a.crv===b.crv;
  function durableMatches(pc,grant){return !!grant&&pc.accountId===grant.accountId&&pc.profileId===grant.profileId&&pc.generation===grant.generation&&sameKey(pc.publicKey,grant.publicKey)
    && [...pc.phones.values()].filter(p=>p.approved).every(p=>grant.phones.some(q=>p.id===q.phoneId&&sameKey(p.key,q.phoneSigningKey)))
    && grant.phones.every(q=>pc.phones.get(q.phoneId)?.approved);}
  async function profileConflict(pc){
    if(!registry)return null;
    return (await registry.list(pc.accountId)).find(g=>g.profileId===pc.profileId&&g.pcId!==pc.id)||null;
  }
  // A fresh relay has not yet had a chance to observe reconnecting PCs.
  // Never offer a replacement during that observation window or during a
  // signed restore challenge, even when the old grant is not currently listed online.
  function orphanAvailable(g){
    const old=pcs.get(g.pcId);
    return singleRelay()===true&&now()-recoverySince>=TTL.online&&!restoreChallenges.has(g.pcId)&&
      (!old||(!online(old)&&!pcWaiters.has(g.pcId)));
  }
  function conflictReply(g,canReplace){
    return {status:409,body:{ok:false,error:'KR_PROFILE_CONFLICT',conflict:{pcId:g.pcId,profileId:g.profileId,generation:g.generation,canReplace}}};
  }
  async function dispatch({path,body:b,rawBody,headers={},auth,ip='local',signal}){
    if(enabled()!==true){clear();return error(404,'KR_DISABLED');}
    purge();
    if(FILE_ROUTES.has(path)&&fileEnabled()!==true)return error(404,'KR_FILE_DISABLED');
    if(registry&&!await registry.ready()){clear();return error(503,'KR_UNAVAILABLE');}
    const fileRoute=FILE_ROUTES.has(path);
    const ipKey=(fileRoute?'file-ip:':'ip:')+String(ip);if(!allowedRate(ipKey,240))return rateRejected(path,ipKey);
    const isPc=PC_ROUTES.has(path);
    if(!isPc&&!BROWSER_ROUTES.has(path))return error(404);
    if(path!=='/pc/file-put'&&(!b||typeof b!=='object'||Array.isArray(b)))return error(400);
    if(rawBody&&rawBody.length>(path==='/pc/file-put'?FILE_BODY_CAP:path==='/pc/event'?360*1024:16*1024))return error(413,'KR_SIZE');
    const account=auth?.user?.id,sid=auth?.session?.id;
    if(!isPc){
      if(!account||!sid||!roles.has(auth?.user?.role))return error(401,'KR_AUTH');
      if(!enabledAccount(account))return error(404);
      const accountKey=(fileRoute?'file-account:':'account:')+account;if(!allowedRate(accountKey,180))return rateRejected(path,accountKey);
    }
    let pc,grant;
    if(isPc){
      const pcId=headers.pcId;
      if(!id(pcId))return error(401,'KR_PROOF');
      if(path==='/pc/restore-challenge'||path==='/pc/restore'||(path==='/pc/revoke'&&Object.hasOwn(b,'challenge'))){
        if(!registry)return error(404);
        const required=['pcId','profileId','accountBinding','generation'];
        if(path!=='/pc/restore-challenge')required.push('challenge');
        if(!shape(b,required,path==='/pc/revoke'?['phoneId']:[])||b.pcId!==pcId||!id(b.profileId)||!hash(b.accountBinding)||
           !Number.isSafeInteger(b.generation)||b.generation<1||(path!=='/pc/restore-challenge'&&!bytes(b.challenge,32))||(b.phoneId!==undefined&&!id(b.phoneId)))return error(400);
        grant=await registry.get(pcId);
        const revoked=!grant&&typeof registry.getRevoked==='function'?await registry.getRevoked(pcId):null;
        const proofRecord=grant||revoked;
        if(!proofRecord||!enabledAccount(proofRecord.accountId)||proofRecord.accountBinding!==b.accountBinding||proofRecord.profileId!==b.profileId||
          b.generation>proofRecord.generation||restoreReplay.has(pcId+headers.nonce)||pcs.get(pcId)?.nonces.has(headers.nonce)||restoreReplay.size>=512||
          !challenge(path,pcId,headers,rawBody,pub(proofRecord.publicKey),null))return error(401,'KR_PROOF');
        restoreReplay.set(pcId+headers.nonce,now()+120_000);
        // A TLS-authenticated reply ties explicit durable revocation to this
        // exact freshly signed request. Never expose a tombstone to an unknown
        // key, arbitrary account, invalid generation, failed proof or replay.
        // Generic 401/404/409 are not permission to erase a sealed local grant.
        if(revoked){
          if(b.generation>=revoked.generation)return error(401,'KR_PROOF');
          files.cancelFor(pcId);dropPc(pcId);restoreChallenges.delete(pcId);
          return {status:410,body:{ok:false,error:'KR_REVOKED',pcId,profileId:b.profileId,
            accountBinding:b.accountBinding,generation:revoked.generation,nonce:headers.nonce}};
        }
        if(path==='/pc/restore-challenge'){
          if(!allowedRate('restore:'+pcId,10)||restoreChallenges.size>=MAX_PC&&!restoreChallenges.has(pcId))return error(429,'KR_RATE');
          const value=crypto.randomBytes(32).toString('base64url');
          restoreChallenges.set(pcId,{value,generation:grant.generation,offered:b.generation,expires:now()+60_000});
          return ok({challenge:value});
        }
        const saved=restoreChallenges.get(pcId);
        // The volatile challenge can disappear across a rolling deployment.
        // The durable key proof above succeeded, but this handshake is not
        // authorized: ask for a fresh challenge without granting any session.
        if(!saved||saved.expires<=now()||saved.generation!==grant.generation||saved.offered!==b.generation||!same(saved.value,b.challenge))return {status:503,body:{ok:false,error:'KR_RESTORE_RETRY',restartChallenge:true,retryAfterMs:1000}};
        restoreChallenges.delete(pcId);
        if(path==='/pc/revoke'){
          if(b.phoneId&&!grant.phones.some(q=>q.phoneId===b.phoneId))return error(404);
          if(!await registry.revoke(pcId,grant.accountId,grant.generation,b.phoneId))return error(409,'KR_GRANT');
          const live=pcs.get(pcId);if(live&&durableMatches(live,grant))revoke(live,b.phoneId);else dropPc(pcId);
          return ok({generation:grant.generation+1});
        }
        if(!pcs.has(pcId)&&pcs.size>=MAX_PC)return error(409,'KR_LIMIT');
        const t=now();
        pc={id:pcId,profileId:grant.profileId,accountId:grant.accountId,accountBinding:grant.accountBinding,
            publicKey:grant.publicKey,key:pub(grant.publicKey),enabled:true,generation:grant.generation,
            deadline:t+24*60*60_000,lastSeen:t,nonces:new Map([[headers.nonce,t+120_000]]),phones:new Map(),queue:[]};
        for(const q of grant.phones){
          if(!id(q.phoneId)||!pub(q.phoneSigningKey))return error(503,'KR_UNAVAILABLE');
          pc.phones.set(q.phoneId,{id:q.phoneId,key:q.phoneSigningKey,approved:true,sid:null,queue:[],session:null,usedSessions:new Set()});
        }
        cancelWait(pcId);files.cancelFor(pcId);pcs.set(pcId,pc);
        return ok({generation:pc.generation,phones:grant.phones,pollWaitVersion:1});
      }
      if(path==='/pc/claim-start'){
        if(!shape(b,['pcId','profileId','accountBinding','publicKey','claimHash'])||b.pcId!==pcId||!id(b.profileId)||!hash(b.accountBinding)||!hash(b.claimHash))return error(400);
        const owner=accountFor(b.accountBinding),key=pub(b.publicKey);
        if(!allowedRate('start:'+String(ip),10,600_000))return error(429,'KR_RATE');
        if(!owner||!challenge(path,pcId,headers,rawBody,key,null))return error(401,'KR_PROOF');
        if(claimReplay.has(pcId+headers.nonce)||claimReplay.size>=512)return error(401,'KR_PROOF');
        const accountPcs=[...pcs.values()].filter(p=>p.accountId===owner);
        // A single pending recovery claim must be possible when the three
        // existing slots are occupied, but never authorize a fourth grant.
        const existingProfile=registry&&(await registry.list(owner)).find(g=>g.profileId===b.profileId);
        const recoverySlot=!!existingProfile&&accountPcs.length===3&&accountPcs.every(p=>p.enabled)&&orphanAvailable(existingProfile);
        if((registry&&await registry.get(pcId))||pcs.has(pcId)||pcs.size>=MAX_PC||
          (accountPcs.length>=3&&!recoverySlot))return error(409,'KR_LIMIT');
        const claimId=randomId(),t=now();
        pc={id:pcId,profileId:b.profileId,accountId:owner,accountBinding:b.accountBinding,publicKey:b.publicKey,key,
          claimHash:b.claimHash,claimId,claimExpiry:t+TTL.claim,deadline:t+24*60*60_000,enabled:false,generation:1,
          claimSid:null,lastSeen:t,nonces:new Map([[headers.nonce,t+120_000]]),phones:new Map(),queue:[]};
        claimReplay.set(pcId+headers.nonce,t+120_000);pcs.set(pcId,pc);return ok({claimId});
      }
      pc=pcs.get(pcId);
      if(registry&&pc?.enabled&&!durableMatches(pc,await registry.get(pcId))){files.cancelFor(pcId);dropPc(pcId);return error(401,'KR_PROOF');}
      if(!pc||restoreReplay.has(pcId+headers.nonce)||!enabledAccount(pc.accountId)||!challenge(path,pcId,headers,rawBody,pc.key,pc))return error(401,'KR_PROOF');
      const pcKey=(fileRoute?'file-pc:':'pc:')+pc.id;if(!allowedRate(pcKey,180))return rateRejected(path,pcKey);
      pc.lastSeen=now();
    }else if(path!=='/devices'&&path!=='/capabilities'){
      if(!id(b.pcId))return error(400);
      pc=getPc(b.pcId,account);
      if(registry){grant=await registry.get(b.pcId);if(grant?.accountId!==account)grant=null;
        if(pc?.enabled&&!durableMatches(pc,grant)){files.cancelFor(pc.id);dropPc(pc.id);pc=null;}
      }
      if(!pc&&!(path==='/revoke'&&grant))return grant?error(409,'KR_OFFLINE'):error(404);
    }
    switch(path){
      case '/capabilities':
        if(!shape(b,[]))return error(400);
        if(await sessionActive(account,sid)!==true)return error(401,'KR_AUTH');
        return ok({capabilities:{wholeFile:fileEnabled()===true}});
      case '/devices':
        if(!shape(b,[]))return error(400);
        if(registry){
          const list=await registry.list(account);
          return ok({devices:list.map(g=>{const p=pcs.get(g.pcId);return {pcId:g.pcId,profileId:g.profileId,
            online:!!p&&durableMatches(p,g)&&online(p),enabled:true,publicKey:g.publicKey,generation:g.generation};})});
        }
        return ok({devices:[...pcs.values()].filter(p=>p.accountId===account&&p.enabled).map(p=>({
          pcId:p.id,profileId:p.profileId,online:online(p),enabled:p.enabled,publicKey:p.publicKey,generation:p.generation}))});
      case '/claim':
      case '/claim/replace-orphan': {
        const replacing=path==='/claim/replace-orphan';
        const fields=['pcId','claimId','claimSecret'];
        if(replacing)fields.push('oldPcId','oldGeneration');
        if(!shape(b,fields)||!id(b.claimId)||!bytes(b.claimSecret,32)||
          (replacing&&(!id(b.oldPcId)||!Number.isSafeInteger(b.oldGeneration)||b.oldGeneration<1)))return error(400);
        if(pc.enabled||pc.claimSid||pc.claimExpiry<=now()||b.claimId!==pc.claimId||!same(sha(Buffer.from(b.claimSecret,'base64url')),pc.claimHash))return error(404);
        if(!await validSession(pc,sid)||!alive(pc)||pc.claimExpiry<=now())return error(404);
        if(!allowedRate('claim:'+account,3,600_000))return error(429,'KR_RATE');
        const conflict=await profileConflict(pc);
        if(!alive(pc)||pc.claimExpiry<=now())return error(404);
        if(!replacing&&conflict){
          const canReplace=typeof registry.replacePc==='function'&&orphanAvailable(conflict);
          pc.orphanOffer=canReplace?{sid,pcId:conflict.pcId,generation:conflict.generation}:null;
          return conflictReply(conflict,canReplace);
        }
        if(replacing){
          const offer=pc.orphanOffer;pc.orphanOffer=null;
          if(!offer||offer.sid!==sid||offer.pcId!==b.oldPcId||offer.generation!==b.oldGeneration||
             !conflict||conflict.pcId!==b.oldPcId||conflict.generation!==b.oldGeneration||
             typeof registry?.replacePc!=='function'||!orphanAvailable(conflict))return error(409,'KR_REPLACE_STALE');
          pc.orphanReplacement={pcId:conflict.pcId,generation:conflict.generation};
        }
        if(!replacing)pc.orphanReplacement=null;
        if(!enqueue(pc.queue,'claim',{claimId:pc.claimId,accountBinding:pc.accountBinding},{sid,expires:pc.claimExpiry}))return error(429,'KR_QUEUE');
        pc.claimSid=sid;pc.claimHash=null;pc.orphanOffer=null;return ok();
      }
      case '/pc/claim-approve':{
        if(!shape(b,['claimId'])||!id(b.claimId))return error(400);
        if(pc.enabled||!pc.claimSid||pc.claimId!==b.claimId||pc.claimExpiry<=now())return error(404);
        const valid=await validSession(pc,pc.claimSid);
        if(!valid||!alive(pc)||pc.enabled||pc.claimExpiry<=now()){if(!valid&&alive(pc))invalidateSid(pc,pc.claimSid);return error(404);}
        if(pc.orphanReplacement){
          const wanted=pc.orphanReplacement,old=await profileConflict(pc);
          // Consent is not authorization to revoke a different or reconnected
          // device. Recheck the exact generation and owner at the last mutation.
          if(!old||old.pcId!==wanted.pcId||old.generation!==wanted.generation||
            !orphanAvailable(old)||!alive(pc)||pc.claimExpiry<=now()||!await validSession(pc,pc.claimSid)||
            !orphanAvailable(old)||!alive(pc)||pc.claimExpiry<=now())return error(409,'KR_REPLACE_STALE');
          if(!await registry.replacePc(pc,wanted))return error(409,'KR_REPLACE_STALE');
          const live=pcs.get(old.pcId);if(live)revoke(live);else {files.cancelFor(old.pcId);dropPc(old.pcId);}
          restoreChallenges.delete(old.pcId);pc.orphanReplacement=null;
        }else if(registry){
          const conflict=await profileConflict(pc);
          if(conflict)return conflictReply(conflict,false);
          if(!await registry.grantPc(pc))return error(409,'KR_GRANT');
        }
        pc.enabled=true;pc.claimId=null;pc.claimSid=null;pc.claimHash=null;pc.queue=[];
        return ok({generation:pc.generation,accountBinding:pc.accountBinding,pollWaitVersion:1});
      }
      case '/pc/suspend':{
        if(!shape(b,[])||!pc.enabled)return error(400);
        files.cancelFor(pc.id);dropPc(pc.id);restoreChallenges.delete(pc.id);return ok({generation:pc.generation});
      }
      case '/pc/poll':{
        const legacy=shape(b,[]),long=shape(b,['waitVersion','waitMs'])&&b.waitVersion===1&&Number.isSafeInteger(b.waitMs)&&b.waitMs>=1&&b.waitMs<=MAX_POLL_WAIT;
        if(!legacy&&!long)return error(400);
        if(pcWaiters.has(pc.id))return error(429,'KR_BUSY');
        if(signal?.aborted)return error(499,'KR_ABORTED');
        if(long&&!pc.enabled)return error(400);
        if(long&&!pc.queue.length)return registerWait(pc,b.waitMs,signal);
        return drainPc(pc,long?{signal}:null);
      }
      case '/pair/start':{
        if(!shape(b,['pcId','phoneId','phoneSigningKey','phoneCommit'])||!id(b.phoneId)||!pub(b.phoneSigningKey)||!hash(b.phoneCommit))return error(400);
        if(!pc.enabled||!online(pc)||pc.phones.has(b.phoneId)||pc.phones.size>=MAX_PHONE)return error(409,'KR_NOT_READY');
        if(!allowedRate('pair:'+pc.id,3,600_000))return error(429,'KR_RATE');
        const pairId=randomId(),expiry=now()+TTL.pair;
        const phone={id:b.phoneId,key:b.phoneSigningKey,pairId,expiry,sid,approved:false,phase:'start',phoneCommit:b.phoneCommit,queue:[],session:null};
        const payload={pcId:pc.id,profileId:pc.profileId,accountBinding:pc.accountBinding,phoneId:phone.id,pairId,
          phoneSigningKey:b.phoneSigningKey,phoneCommit:b.phoneCommit,generation:pc.generation};
        if(!enqueue(pc.queue,'pair-start',payload,{phoneId:phone.id,sid,expires:expiry}))return error(429,'KR_QUEUE');
        pc.phones.set(phone.id,phone);return ok({pairId});
      }
      case '/pair/cancel':{
        if(!shape(b,['pcId','phoneId','pairId'])||!id(b.phoneId)||!id(b.pairId))return error(400);
        const p=pc.phones.get(b.phoneId);if(!p||p.approved||p.sid!==sid||p.pairId!==b.pairId)return error(404);
        pc.phones.delete(p.id);pc.queue=pc.queue.filter(e=>e.phoneId!==p.id);
        enqueue(pc.queue,'pair-cancel',{pcId:pc.id,phoneId:p.id,pairId:p.pairId},{expires:now()+TTL.request});
        return ok();
      }
      case '/poll': {
        if(!shape(b,['pcId','phoneId'])||!id(b.phoneId))return error(400);
        const p=pc.phones.get(b.phoneId);
        if(!pc.enabled||!p||((p.session?.sid||p.sid)!==sid))return error(404);
        if(!online(pc))return error(409,'KR_OFFLINE');
        const events=p.queue.splice(0).filter(e=>e.expires>now()&&(!e.sessionId||p.session?.id===e.sessionId));
        return {...ok({events:events.map(exposed),capabilities:{wholeFile:fileEnabled()===true}}),lease:{pcId:pc.id,phoneId:p.id,generation:pc.generation,sid,events}};
      }
      case '/revoke':
      case '/pc/revoke':{
        const req=path==='/revoke'?['pcId']:[];
        if(!shape(b,req,['phoneId'])||(b.phoneId!==undefined&&!id(b.phoneId)))return error(400);
        if(registry){
          const durable=grant||await registry.get(pc.id);
          if(!durable||durable.accountId!==(pc?.accountId||account)||(b.phoneId&&!durable.phones.some(p=>p.phoneId===b.phoneId)))return error(404);
          if(!await registry.revoke(durable.pcId,durable.accountId,durable.generation,b.phoneId))return error(409,'KR_GRANT');
          if(pc)revoke(pc,b.phoneId);restoreChallenges.delete(durable.pcId);return ok({generation:durable.generation+1});
        }
        if(b.phoneId&&!pc.phones.has(b.phoneId))return error(404);
        revoke(pc,b.phoneId);return ok({generation:pc.generation});
      }
      default: return FILE_ROUTES.has(path)?await forwardFile(path,pc,b,sid,rawBody):await forward(path,pc,b,sid);
    }
  }
  const sign=(key,arr,sig)=>{try{return verify(pub(key),Buffer.from(JSON.stringify(arr),'utf8'),sig);}catch{return false;}};
  function commit(pc,p,role,ephemeralPub,salt){
    const key=role==='phone'?p.key:pc.publicKey;
    return sha(JSON.stringify(['LP-KR-COMMIT1',role,pc.id,pc.profileId,p.id,key.x,key.y,ephemeralPub.x,ephemeralPub.y,salt]));
  }
  function pairingTranscript(pc,p){
    return ['LP-KR-PAIR1',pc.accountBinding,pc.id,pc.profileId,p.id,p.pairId,pc.generation,p.key.x,p.key.y,pc.publicKey.x,pc.publicKey.y,
      p.phoneCommit,p.pcCommit,p.phoneEphemeral.x,p.phoneEphemeral.y,p.phoneSalt,p.pcEphemeral.x,p.pcEphemeral.y,p.pcSalt];
  }
  function sessionStartTranscript(pc,p,s){
    return ['LP-KR-SESSION-START1',pc.accountBinding,pc.id,pc.profileId,p.id,s.id,pc.generation,s.expiresAt,s.phoneEphemeral.x,s.phoneEphemeral.y,s.phoneNonce];
  }
  function sessionTranscript(pc,p,s,ep,nonce){
    return ['LP-KR-SESSION1',pc.accountBinding,pc.id,pc.profileId,p.id,s.id,pc.generation,s.expiresAt,
      s.phoneEphemeral.x,s.phoneEphemeral.y,s.phoneNonce,ep.x,ep.y,nonce];
  }
  async function forward(path,pc,b,sid){
    if(!pc.enabled||!id(b.phoneId))return error(404);
    if(path!=='/session/end'&&!online(pc))return error(409,'KR_OFFLINE');
    const p=pc.phones.get(b.phoneId);if(!p)return error(404);
    const generation=pc.generation;
    const isPc=path==='/pc/event', kind=b.kind;
    if(isPc&&(!shape(b,['kind','pcId','phoneId','payload'],['pairId','sessionId','requestId'])||b.pcId!==pc.id))return error(400);
    const sessionKind=['session-accept','response'].includes(kind);
    if(isPc){
      const liveSid=sessionKind?p.session?.sid:p.sid;
      if(!await validSession(pc,liveSid)){if(alive(pc))invalidateSid(pc,liveSid);return error(404);}
      if(!alive(pc,p)||pc.generation!==generation||(sessionKind?p.session?.sid:p.sid)!==liveSid)return error(404);
    }
    if(path==='/pair/message'||(isPc&&!sessionKind)){
      if(path==='/pair/message'&&(!shape(b,['pcId','phoneId','pairId','kind','payload'])||sid!==p.sid))return error(404);
      if(!id(b.pairId)||b.pairId!==p.pairId||p.approved||p.rejected||p.expiry<=now())return error(404);
      if(isPc&&(b.sessionId!==undefined||b.requestId!==undefined))return error(400);
      const payload=b.payload;
      if(kind==='pc-commit'&&isPc&&p.phase==='start'&&shape(payload,['pcCommit'])&&hash(payload.pcCommit)){
        if(!enqueue(p.queue,kind,{pcId:pc.id,phoneId:p.id,pairId:p.pairId,pcCommit:payload.pcCommit},{sid:p.sid,expires:p.expiry}))return error(429,'KR_QUEUE');
        p.pcCommit=payload.pcCommit;p.phase='pc-commit';return ok();
      }
      if((kind==='phone-reveal'&&!isPc&&p.phase==='pc-commit')||(kind==='pc-reveal'&&isPc&&p.phase==='phone-reveal')){
        const role=isPc?'pc':'phone';
        if(!shape(payload,['ephemeralPub','salt'])||!pub(payload.ephemeralPub)||!bytes(payload.salt,32)||
           !same(commit(pc,p,role,payload.ephemeralPub,payload.salt),p[role+'Commit']))return error(400);
        const event={pcId:pc.id,phoneId:p.id,pairId:p.pairId,ephemeralPub:payload.ephemeralPub,salt:payload.salt};
        if(!enqueue(isPc?p.queue:pc.queue,kind,event,{phoneId:p.id,sid:p.sid,expires:p.expiry}))return error(429,'KR_QUEUE');
        p[role+'Ephemeral']=payload.ephemeralPub;p[role+'Salt']=payload.salt;p.phase=kind;return ok();
      }
      if(((kind==='phone-confirm'&&!isPc)||(kind==='pc-confirm'&&isPc))&&p.phase==='pc-reveal'){
        if(!shape(payload,['signature'])||!sign(isPc?pc.publicKey:p.key,pairingTranscript(pc,p),payload.signature)||
          (isPc?p.pcConfirmed:p.phoneConfirmed))return error(400);
        const queue=isPc?p.queue:pc.queue;
        if(!enqueue(queue,kind,{pcId:pc.id,phoneId:p.id,pairId:p.pairId,signature:payload.signature},
            {phoneId:p.id,sid:p.sid,expires:p.expiry}))return error(429,'KR_QUEUE');
        if(registry&&(isPc?p.phoneConfirmed:p.pcConfirmed)&&!await registry.grantPhone(pc,p)){queue.pop();return error(409,'KR_GRANT');}
        if(isPc)p.pcConfirmed=true;else p.phoneConfirmed=true;
        p.approved=!!(p.pcConfirmed&&p.phoneConfirmed);
        if(p.approved)p.usedSessions=new Set();
        return ok({approved:p.approved});
      }
      if(kind==='pair-reject'&&isPc&&shape(payload,[])){
        p.rejected=true;p.expiry=now()+TTL.pair;p.queue=[];pc.queue=pc.queue.filter(e=>e.phoneId!==p.id);
        enqueue(p.queue,kind,{pcId:pc.id,phoneId:p.id,pairId:p.pairId},{sid:p.sid,expires:p.expiry});return ok();
      }
      return error(409,'KR_PAIR_STATE');
    }
    if(!p.approved)return error(404);
    if(path==='/session/start'){
      if(!shape(b,['pcId','phoneId','sessionId','ephemeralPub','phoneNonce','phoneSig','expiresAt'])||
          !id(b.sessionId)||!pub(b.ephemeralPub)||!bytes(b.phoneNonce,32)||!Number.isSafeInteger(b.expiresAt)||
          b.expiresAt*1000<=now()||b.expiresAt*1000>now()+TTL.session||p.usedSessions.has(b.sessionId)||p.usedSessions.size>=2048)return error(400);
      const s={id:b.sessionId,sid,expiresAt:b.expiresAt,expires:b.expiresAt*1000,last:now(),accepted:false,
        phoneEphemeral:b.ephemeralPub,phoneNonce:b.phoneNonce,inSeq:0,outSeq:0,requests:new Map(),seenRequests:new Set(),fileIds:new Set()};
      if(!sign(p.key,sessionStartTranscript(pc,p,s),b.phoneSig))return error(401,'KR_PROOF');
      // Never carry encrypted messages from a replaced session.
      const old=p.session;if(old)files.cancelFor(pc.id,p.id,old.id);pc.queue=pc.queue.filter(e=>e.phoneId!==p.id||!e.sessionId);p.queue=[];
      if(old){p.session=null;enqueue(pc.queue,'session-end',{pcId:pc.id,phoneId:p.id,sessionId:old.id},{phoneId:p.id,expires:now()+TTL.request});}
      if(!enqueue(pc.queue,'session-start',{pcId:pc.id,profileId:pc.profileId,accountBinding:pc.accountBinding,phoneId:p.id,sessionId:s.id,
        generation:pc.generation,ephemeralPub:b.ephemeralPub,phoneNonce:b.phoneNonce,phoneSig:b.phoneSig,expiresAt:b.expiresAt},
        {phoneId:p.id,sessionId:s.id,sid,expires:Math.min(s.expires,now()+TTL.request)}))return error(429,'KR_QUEUE');
      p.session=s;p.usedSessions.add(s.id);return ok();
    }
    const s=p.session;
    if(!s||s.id!==b.sessionId||s.expires<=now()||s.last+TTL.idle<=now()||(!isPc&&sid!==s.sid)||!id(b.sessionId))return error(404);
    if(path==='/session/end'){
      if(!shape(b,['pcId','phoneId','sessionId']))return error(400);
      files.cancelFor(pc.id,p.id,s.id);p.session=null;p.queue=[];pc.queue=pc.queue.filter(e=>e.phoneId!==p.id||!e.sessionId);
      enqueue(pc.queue,'session-end',{pcId:pc.id,phoneId:p.id,sessionId:s.id},{phoneId:p.id,expires:now()+TTL.request});return ok();
    }
    if(isPc&&kind==='session-accept'){
      if(s.accepted||b.pairId!==undefined||b.requestId!==undefined||!shape(b.payload,['ephemeralPub','pcNonce','pcSig'])||
        !pub(b.payload.ephemeralPub)||!bytes(b.payload.pcNonce,32)||!sign(pc.publicKey,sessionTranscript(pc,p,s,b.payload.ephemeralPub,b.payload.pcNonce),b.payload.pcSig))return error(400);
      const payload={pcId:pc.id,phoneId:p.id,sessionId:s.id,...b.payload,generation:pc.generation,expiresAt:s.expiresAt};
      if(!enqueue(p.queue,kind,payload,{phoneId:p.id,sessionId:s.id,sid:s.sid,expires:Math.min(s.expires,now()+TTL.request)}))return error(429,'KR_QUEUE');
      s.accepted=true;s.last=now();return ok();
    }
    if(!s.accepted)return error(409,'KR_SESSION_PENDING');
    if(path==='/send'){
      if(!shape(b,['pcId','phoneId','sessionId','requestId','seq','ciphertext'])||!id(b.requestId)||b.seq!==s.inSeq||
        !bytes(b.ciphertext,16,12*1024)||s.requests.size>=MAX_QUEUE||s.seenRequests.has(b.requestId)||s.seenRequests.size>=4096||
        !Number.isSafeInteger(b.seq))return error(400);
      if(!allowedTraffic(pc.id,Buffer.byteLength(b.ciphertext)))return rateRejected(path,pc.id,true);
      const expires=Math.min(s.expires,now()+TTL.request);
      if(!enqueue(pc.queue,'request',b,{phoneId:p.id,sessionId:s.id,sid:s.sid,expires}))return error(429,'KR_QUEUE');
      s.requests.set(b.requestId,{expires});s.seenRequests.add(b.requestId);s.inSeq++;s.last=now();return ok();
    }
    if(isPc&&kind==='response'){
      if(b.pairId!==undefined||!id(b.requestId)||!shape(b.payload,['seq','ciphertext'])||b.payload.seq!==s.outSeq||
        !Number.isSafeInteger(b.payload.seq)||!bytes(b.payload.ciphertext,16,256*1024))return error(400);
      const request=s.requests.get(b.requestId);if(!request||request.expires<=now())return error(404);
      if(!allowedTraffic(pc.id,Buffer.byteLength(b.payload.ciphertext)))return rateRejected(path,pc.id,true);
      const payload={pcId:pc.id,phoneId:p.id,sessionId:s.id,requestId:b.requestId,...b.payload};
      if(!enqueue(p.queue,kind,payload,{phoneId:p.id,sessionId:s.id,sid:s.sid,expires:request.expires}))return error(429,'KR_QUEUE');
      files.markResponse(fileContext(pc,p,s),b.requestId);s.requests.delete(b.requestId);s.outSeq++;s.last=now();return ok();
    }
    return error(400);
  }

  function fileContext(pc,p,s){return {pcId:pc.id,phoneId:p.id,sessionId:s.id,accountId:pc.accountId,sid:s.sid,
    generation:pc.generation,expires:s.expires,accepted:s.accepted,fileIds:s.fileIds};}
  async function forwardFile(path,pc,b,sid,raw){
    if(fileEnabled()!==true||!pc?.enabled)return error(404,'KR_FILE_DISABLED');
    if(!online(pc))return error(409,'KR_OFFLINE');
    const fromPc=PC_ROUTES.has(path);
    let body=b;
    if(path==='/pc/file-put'){try{body={...parseBatch(raw),pcId:pc.id};}catch{return error(400,'KR_FILE_INVALID');}}
    if(body.pcId!==pc.id||!id(body.phoneId)||!id(body.sessionId)||!id(body.transferId))return error(400,'KR_FILE_INVALID');
    const p=pc.phones.get(body.phoneId),s=p?.session;
    if(!p?.approved||!s?.accepted||s.id!==body.sessionId||s.expires<=now()||s.last+TTL.idle<=now()||(!fromPc&&s.sid!==sid))return error(404);
    if(!await validSession(pc,s.sid)){invalidateSid(pc,s.sid);return error(404);}
    if(!alive(pc,p)||p.session!==s||!online(pc))return error(404);
    const ctx=fileContext(pc,p,s);let result;
    switch(path){
      case '/pc/file-open': result=files.open(body,ctx,s.requests.get(body.requestId));break;
      case '/pc/file-put': result=files.put(raw,ctx);break;
      case '/file-ready': result=files.ready(body,ctx);break;
      case '/file-pull': result=files.pull(body,ctx);break;
      case '/file-ack': result=files.ack(body,ctx);break;
      case '/file-cancel': result=files.cancel(body,ctx,true);break;
      case '/pc/file-cancel': result=files.cancel(body,ctx,false);break;
      default:return error(404);
    }
    if(result.status===200)s.last=now();
    return result;
  }

  async function drainPc(pc,w=null){
        if(w?.cancelled||w?.signal?.aborted)return error(404);
        for(const f of files.forPc(pc.id))if(!await validSession(pc,f.sid))invalidateSid(pc,f.sid);
        files.prune();
        // Only release requests for browser sessions still live, and re-check the
        // registry after any await, so concurrent revoke cannot release payload.
        const snapshot=pc.queue.slice(),generation=pc.generation,events=[];
        for(const e of snapshot){
          if(!['revoked','session-end','pair-cancel'].includes(e.kind)&&!await validSession(pc,e.sid)){if(alive(pc))invalidateSid(pc,e.sid);continue;}
          if(w?.cancelled||w?.signal?.aborted||!alive(pc)||pc.generation!==generation||!enabledAccount(pc.accountId)||(w&&(!online(pc)||pc.deadline<=now())))return error(404);
          if(!pc.queue.includes(e)||e.expires<=now())continue;
          if(e.sessionId&&pc.phones.get(e.phoneId)?.session?.id!==e.sessionId)continue;
          events.push(e);
        }
        if(w?.cancelled||w?.signal?.aborted||!alive(pc)||pc.generation!==generation||!enabledAccount(pc.accountId)||(w&&(!online(pc)||pc.deadline<=now())))return error(404);
        if(w&&registry&&(!await registry.ready()||!durableMatches(pc,await registry.get(pc.id)))){files.cancelFor(pc.id);dropPc(pc.id);return error(401,'KR_PROOF');}
        if(w?.cancelled||w?.signal?.aborted||!alive(pc)||pc.generation!==generation||!enabledAccount(pc.accountId)||(w&&(!online(pc)||pc.deadline<=now())))return error(404);
        // Remove only this snapshot (new concurrent enqueue remains). No retry
        // of ciphertext under the same nonce/counter; client must renegotiate.
        const fresh=events.filter(e=>pc.queue.includes(e)&&e.expires>now()&&(!e.sessionId||pc.phones.get(e.phoneId)?.session?.id===e.sessionId));
        pc.queue=pc.queue.filter(e=>!snapshot.includes(e));
        for(const e of fresh)if(e.kind==='request'){const s=pc.phones.get(e.phoneId)?.session;if(s?.id===e.sessionId){const r=s.requests.get(e.payload.requestId);if(r)r.delivered=true;}}
        return {...ok({generation:pc.generation,events:fresh.map(exposed)}),lease:{pcId:pc.id,generation:pc.generation,events:fresh}};
  }

  function canDeliver(result){
    if(!files.canDeliver(result))return false;
    if(!result.lease)return true;const l=result.lease,pc=pcs.get(l.pcId);
    if(!pc||pc.generation!==l.generation||!enabledAccount(pc.accountId))return false;
    if(l.phoneId){const p=pc.phones.get(l.phoneId);if(!p||(p.session?.sid||p.sid)!==l.sid)return false;}
    return l.events.every(e=>e.expires>now()&&(!e.phoneId||pc.phones.has(e.phoneId))&&(!e.sessionId||pc.phones.get(e.phoneId)?.session?.id===e.sessionId));
  }
  return {handle,clear,purge,allowedRate,rateRejected,canDeliver,reserveFileIngress:files.reserveIngress,releaseFileIngress:files.releaseIngress,reserveFileOutbound:files.reserveOutbound,releaseFileOutbound:files.releaseOutbound,pollWaiters:()=>pcWaiters.size,stats:()=>({pcs:pcs.size,...((fileStatsSeen=fileStatsSeen||fileEnabled()===true)?files.stats():{}),phones:[...pcs.values()].reduce((n,p)=>n+p.phones.size,0),
    queued:[...pcs.values()].reduce((n,p)=>n+p.queue.length+[...p.phones.values()].reduce((m,x)=>m+x.queue.length,0),0)})};
}
// Parse only a canonical UTF-8 JSON object. JSON.parse alone accepts duplicate
// keys; reject those at every nesting depth before dispatch.
function parseJson(raw){
  if(!Buffer.isBuffer(raw)||!raw.length)throw Error('invalid');
  const input=raw.toString('utf8');if(!Buffer.from(input,'utf8').equals(raw))throw Error('invalid-utf8');
  const value=JSON.parse(input);
  const stack=[];let i=0;
  while(i<input.length){
    const c=input[i++];
    if(c==='{'){stack.push({object:true,keys:new Set(),key:true});if(stack.length>20)throw Error('nesting');}
    else if(c==='['){stack.push({object:false});if(stack.length>20)throw Error('nesting');}
    else if(c==='}'||c===']'){stack.pop();}
    else if(c===','){const o=stack.at(-1);if(o?.object)o.key=true;}
    else if(c==='"'){
      const start=i-1;let escape=false;
      while(i<input.length){const d=input[i++];if(escape){escape=false;continue;}if(d==='\\'){escape=true;continue;}if(d==='"')break;}
      const o=stack.at(-1);
      if(o?.object&&o.key){const k=JSON.parse(input.slice(start,i));if(o.keys.has(k))throw Error('duplicate');o.keys.add(k);o.key=false;}
    }
  }
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error('invalid');
  return value;
}
function mount(app,{requireUser,requireCsrf,sessionActive,enabled,allowedAccounts,origin,rawParser,registry=null,fileEnabled=()=>false,singleRelay=()=>false,isSecure=req=>req.secure===true}){
  const relay=createRelay({enabled,allowedAccounts,sessionActive,registry,fileEnabled,singleRelay});
  const noStore=res=>{res.set('Cache-Control','no-store, private');res.set('Pragma','no-cache');res.set('Vary','Origin');res.set('X-Content-Type-Options','nosniff');};
  const send=(res,r)=>{
    if(res.destroyed||res.headersSent)return;
    if(r.status===204)return res.status(204).end();
    if(r.status===200&&Buffer.isBuffer(r.binary)){res.status(200).set('Content-Type','application/octet-stream').set('Content-Length',String(r.binary.length));return res.end(r.binary);}
    if(r.status===429&&r.body?.retrySafe===true||r.status===503&&r.body?.error==='KR_RESTORE_RETRY'&&r.body?.restartChallenge===true)res.set('Retry-After',String(Math.ceil(r.body.retryAfterMs/1000)));
    return res.status(r.status).json(r.body);
  };
  const headersOf=(req,strict=false)=>{
    const seen=new Set();
    for(let i=0;i<req.rawHeaders.length;i+=2){
      const name=req.rawHeaders[i].toLowerCase();
      if(strict&&name.startsWith('x-lp-pc-')&&!['x-lp-pc-id','x-lp-pc-ts','x-lp-pc-nonce','x-lp-pc-sig'].includes(name))throw Error('extra-header');
      if((strict||name.startsWith('x-lp-pc-')||['host','origin','x-lp-csrf','content-type','content-encoding','content-length','transfer-encoding','cookie','authorization'].includes(name))&&seen.has(name))throw Error('duplicate-header');
      seen.add(name);
    }
    return {pcId:req.get('X-LP-PC-ID'),ts:req.get('X-LP-PC-TS'),nonce:req.get('X-LP-PC-Nonce'),sig:req.get('X-LP-PC-Sig')};
  };
  const sweep=setInterval(()=>{if(enabled()!==true)relay.clear();else relay.purge();},15_000);sweep.unref();
  app.use(BASE,async(req,res)=>{
    noStore(res);
    if(enabled()!==true){relay.clear();return send(res,error(404,'KR_DISABLED'));}
    const path=req.path;
    if(req.method!=='POST'||req.originalUrl!==BASE+path||(!PC_ROUTES.has(path)&&!BROWSER_ROUTES.has(path)))return send(res,error(404));
    if(FILE_ROUTES.has(path)&&fileEnabled()!==true)return send(res,error(404,'KR_FILE_DISABLED'));
    if(!isSecure(req))return send(res,error(403,'KR_TLS'));
    let admission=null;
    try{
      const expected=origin(),url=new URL(expected);
      if(url.protocol!=='https:'||expected!==url.origin||req.get('host')!==url.host)return send(res,error(403,'KR_ORIGIN'));
      const headers=headersOf(req,path==='/pc/file-put'),isPc=PC_ROUTES.has(path);
      // No unrestricted, unauthenticated parser upstream. Rate limit prior to
      // buffering an assertion with a deliberately invalid proof.
      const edgeKey=(FILE_ROUTES.has(path)?'file-edge-control:':'edge:')+String(req.ip);if(!relay.allowedRate(edgeKey,240))return send(res,relay.rateRejected(path,edgeKey));
      const binary=path==='/pc/file-put';
      if((binary?req.get('content-type')!=='application/octet-stream':!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(String(req.get('content-type')||'')))||
         req.get('content-encoding')&&req.get('content-encoding')!=='identity')return send(res,error(415,'KR_TYPE'));
      let auth;
      if(!isPc){
        if(req.get('origin')!==expected||Object.values(headers).some(Boolean))return send(res,error(403,'KR_ORIGIN'));
        auth=await requireUser(req,res,'account');if(!auth)return;
        if(!allowedAccounts().includes(auth.user.id))return send(res,error(404));
        if(!requireCsrf(req,res,auth))return;
      }else if(req.get('origin')||req.get('cookie')||req.get('authorization')||req.get('X-LP-CSRF')||
            !id(headers.pcId)||!headers.ts||!bytes(headers.nonce,16)||!bytes(headers.sig,64))return send(res,error(401,'KR_PROOF'));
      const limit=binary?FILE_BODY_CAP:path==='/pc/event'?360*1024:16*1024;
      let declared;
      if(binary){
        // Cheap, exact framing/proof shape and known live upload slot before
        // allocating a >2MiB parser. Full raw-body signature after parse.
        const length=req.get('content-length');
        if(req.get('transfer-encoding')||!length||!/^(?:0|[1-9][0-9]{0,9})$/.test(length))return send(res,error(400,'KR_FILE_LENGTH'));
        declared=Number(length);
        if(!Number.isSafeInteger(declared)||declared<87||declared>limit)return send(res,error(413,'KR_SIZE'));
        if(!/^(?:0|[1-9][0-9]{0,11})$/.test(headers.ts)||Math.abs(Number(headers.ts)*1000-Date.now())>60_000)return send(res,error(401,'KR_PROOF'));
        if(!relay.allowedRate('file-edge:'+String(req.ip),96)||!relay.allowedRate('file-upload:'+headers.pcId,64))return send(res,error(429,'KR_RATE'));
        admission=relay.reserveFileIngress(headers.pcId,declared);
        if(!admission)return send(res,error(429,'KR_FILE_ADMISSION'));
      }
      await new Promise(resolve=>{
        let settled=false,timer;
        const finish=(ok)=>{if(settled)return;settled=true;clearTimeout(timer);req.removeListener('aborted',abort);res.removeListener('close',closed);resolve(ok);};
        const abort=()=>finish(false);
        const closed=()=>{if(!req.complete){req.destroy();finish(false);}};
        req.once('aborted',abort);res.once('close',closed);
        if(binary){timer=setTimeout(()=>{req.destroy();finish(false);},30_000);timer.unref();}
        rawParser({type:binary?'application/octet-stream':'application/json',limit,inflate:false})(req,res,err=>{
          if(settled)return;
          if(err){send(res,error(err.type==='entity.too.large'?413:400,'KR_INVALID'));finish(false);}
          else finish(true);
        });
      }).then(async parsed=>{
        if(!parsed||res.destroyed)return;
        const raw=req.body;
        if(!Buffer.isBuffer(raw)||raw.length>limit||(binary&&raw.length!==declared))return send(res,error(413,'KR_SIZE'));
        const body=binary?null:parseJson(raw);
        if(!isPc){
          // Revalidate cookie after potentially slow body upload; CSRF remains
          // bound to the same session ID. No cookie or secret retained here.
          const live=await requireUser(req,res,'account');if(!live)return;
          if(live.user.id!==auth.user.id||live.session.id!==auth.session.id)return send(res,error(401,'KR_AUTH'));
          if(!requireCsrf(req,res,live))return;
          auth=live;
        }
        const pollAbort=path==='/pc/poll'?new AbortController():null;
        const abortPoll=()=>pollAbort?.abort();
        if(pollAbort){req.once('aborted',abortPoll);res.once('close',abortPoll);if(res.destroyed)abortPoll();}
        let result;try{result=await relay.handle({path,body,rawBody:raw,headers,auth,ip:req.ip,signal:pollAbort?.signal});}
        finally{if(pollAbort){req.removeListener('aborted',abortPoll);res.removeListener('close',abortPoll);}}
        if(res.destroyed)return;
        if(!isPc&&['/poll','/file-pull'].includes(path)&&result.status===200){
          const current=await requireUser(req,res,'account');if(!current)return;
          if(current.user.id!==auth.user.id||current.session.id!==auth.session.id)return send(res,error(401,'KR_AUTH'));
        }
        if(!relay.canDeliver(result))return send(res,error(404));
        if(result.binary){
          if(res.destroyed||res.headersSent)return;
          const out=relay.reserveFileOutbound(result);if(!out)return send(res,error(429,'KR_FILE_MEMORY'));
          let timer;const release=()=>{clearTimeout(timer);relay.releaseFileOutbound(out);};
          res.once('finish',release);res.once('close',release);
          // Absolute limit on stalled raw response; do not alter keep-alive socket timeout.
          timer=setTimeout(()=>{res.destroy();release();},30_000);timer.unref();
          try{return send(res,result);}catch(e){release();throw e;}
        }
        return send(res,result);
      });
    }catch{if(!res.headersSent)return send(res,error(400));}finally{if(admission)relay.releaseFileIngress(admission);}
  });
  return {relay,close(){clearInterval(sweep);relay.clear();}};
}
module.exports={BASE,createRelay,binding,mount,parseJson};
