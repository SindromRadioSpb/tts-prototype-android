"use strict";
// Private line-based IPC to parent Python worker. No network or file writes.
// Explicit remembered opt-in exports a new static identity once to the parent DPAPI vault; session keys never export.
const readline = require('node:readline');
const {pathToFileURL}=require('node:url');
const {resolve}=require('node:path');
const {webcrypto,generateKeyPairSync,createPrivateKey,createPublicKey}=require('node:crypto');
if (!globalThis.crypto) globalThis.crypto=webcrypto;
const peerKey=(a,b)=>a?.kty===b?.kty&&a?.crv===b?.crv&&a?.x===b?.x&&a?.y===b?.y;
const validId=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const now=()=>Math.floor(Date.now()/1000);
const FILE_IPC_LIMIT=4*1024*1024;
function canonicalB64(value,max){
 if(typeof value!=='string'||!value.length||value.length>Math.ceil(max*4/3)||! /^[A-Za-z0-9_-]+$/.test(value))throw Error();
 const b=Buffer.from(value,'base64url');
 if(!b.length||b.length>max||b.toString('base64url')!==value)throw Error();
 return b;
}
function publicOnly(key) {
 const j=key.export({format:'jwk'});
 return {kty:j.kty,crv:j.crv,x:j.x,y:j.y};
}
function validPublic(j) {
 if(!exact(j,['kty','crv','x','y'])||j.kty!=='EC'||j.crv!=='P-256')throw Error();
 for(const s of [j.x,j.y]){
  if(typeof s!=='string'||! /^[A-Za-z0-9_-]{43}$/.test(s)||Buffer.from(s,'base64url').length!==32||
     Buffer.from(s,'base64url').toString('base64url')!==s)throw Error();
 }
 const key=createPublicKey({key:j,format:'jwk'});
 if(key.asymmetricKeyType!=='ec'||key.asymmetricKeyDetails?.namedCurve!=='prime256v1')throw Error();
 return j;
}
function validBinding(v){return typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);}
async function nonextractable(der){
 return webcrypto.subtle.importKey('pkcs8',der,{name:'ECDSA',namedCurve:'P-256'},false,['sign']);
}
function pinnedList(list){
 if(!Array.isArray(list)||list.length>3)throw Error();
 const found=new Map();
 for(const item of list){
  if(!exact(item,['phoneId','phoneSigningKey'])||!validId(item.phoneId)||found.has(item.phoneId))throw Error();
  found.set(item.phoneId,validPublic(item.phoneSigningKey));
 }
 return found;
}
(async()=>{
 const c=await import(pathToFileURL(resolve(__dirname,'../../public/js/knowledge/remote-crypto.mjs')).href);
 let signing=null,identity=null; const pairs=new Map(),pins=new Map(),sessions=new Map();
 function route(ctx){if(!identity||ctx.pcId!==identity.pcId||ctx.profileId!==identity.profileId||ctx.accountBinding!==identity.accountBinding||!validId(ctx.phoneId)||!Number.isSafeInteger(ctx.generation)||ctx.generation<0)throw Error();}
 function pair(id){const p=pairs.get(id);if(!p||p.until<=now()) {pairs.delete(id);throw Error();}return p;}
 function dropFile(s){if(s?.file){c.closeFileTransfer(s.file.key);s.file=null;}}
 function dropSession(id){const s=sessions.get(id);if(s){dropFile(s);c.closeSession(s.key);}sessions.delete(id);}
 function dropAll(){for(const id of [...sessions.keys()])dropSession(id);}
 function session(id){const s=sessions.get(id);if(!s||s.until<=now()||s.last+120<=now()){dropSession(id);throw Error();}s.last=now();return s;}
 function finalize(p){if(!p.local||!p.phoneConfirmed)return false;const old=pins.get(p.ctx.phoneId);if(old&&!peerKey(old,p.phone.signingKey))throw Error();pins.set(p.ctx.phoneId,p.phone.signingKey);pairs.delete(p.ctx.pairId);return true;}
 async function op(d){
  if(!d||typeof d!=='object')throw Error();
  if(d.action==='init'){
   if(signing||!validId(d.profileId)||!validBinding(d.accountBinding)||
      (d.remember!==undefined&&typeof d.remember!=='boolean'))throw Error();
   let privateKeyDer;
   if(d.remember===true){
    // Only the trusted Python parent can request this operation. PKCS8 never
    // enters browser JS, relay payloads, stdout other than private IPC, or disk.
    const kp=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const der=kp.privateKey.export({format:'der',type:'pkcs8'});
    try{
     signing={privateKey:await nonextractable(der),publicKey:publicOnly(kp.publicKey)};
     privateKeyDer=der.toString('base64url');
    }finally{der.fill(0);}
   }else signing=await c.generateSigningKey();
   identity={pcId:c.randomId(),profileId:d.profileId,accountBinding:d.accountBinding};
   const claimSecret=c.randomSecret();
   const claimHash=await c.sha256Hex(Buffer.from(claimSecret,'base64url'));
   return {...identity,publicKey:signing.publicKey,claimSecret,claimHash,
     ...(privateKeyDer?{privateKeyDer}:{})};
  }
  if(d.action==='restore'){
   if(signing||!exact(d,['action','pcId','profileId','accountBinding','publicKey','privateKeyDer','pins'])||
      !validId(d.pcId)||!validId(d.profileId)||!validBinding(d.accountBinding)||
      typeof d.privateKeyDer!=='string'||d.privateKeyDer.length>1024||! /^[A-Za-z0-9_-]+$/.test(d.privateKeyDer))throw Error();
   const expected=validPublic(d.publicKey),restored=pinnedList(d.pins),der=Buffer.from(d.privateKeyDer,'base64url');
   try{
    if(!der.length||der.toString('base64url')!==d.privateKeyDer)throw Error();
    const priv=createPrivateKey({key:der,format:'der',type:'pkcs8'});
    if(priv.asymmetricKeyType!=='ec'||priv.asymmetricKeyDetails?.namedCurve!=='prime256v1'||
       !peerKey(publicOnly(createPublicKey(priv)),expected))throw Error();
    signing={privateKey:await nonextractable(der),publicKey:expected};
    identity={pcId:d.pcId,profileId:d.profileId,accountBinding:d.accountBinding};
    for(const [id,key] of restored)pins.set(id,key);
    return {...identity,publicKey:signing.publicKey};
   }finally{der.fill(0);}
  }
  if(!identity||!signing)throw Error();
  if(d.action==='export-pins'){
   if(!exact(d,['action']))throw Error();
   return {phones:[...pins].map(([phoneId,phoneSigningKey])=>({phoneId,phoneSigningKey}))};
  }
  if(d.action==='prune-pins'){
   if(!exact(d,['action','phones']))throw Error();
   const remote=pinnedList(d.phones),revoke=[];
   for(const [id,key] of remote)if(!pins.has(id)||!peerKey(pins.get(id),key))revoke.push(id);
   for(const [id,key] of pins)if(!remote.has(id)||!peerKey(remote.get(id),key))pins.delete(id);
   dropAll();pairs.clear();
   return {phones:[...pins].map(([phoneId,phoneSigningKey])=>({phoneId,phoneSigningKey})),revoke};
  }
  if(d.action==='pop'){
   if(typeof d.path!=='string'||!/^\/api\/knowledge-remote\/v1\/pc\/(claim-start|claim-approve|restore-challenge|restore|poll|event|revoke|suspend|file-open|file-cancel)$/.test(d.path)||typeof d.raw!=='string'||Buffer.byteLength(d.raw,'utf8')>256*1024)throw Error();
   const ts=String(now()),nonce=c.randomSecret(16),hash=await c.sha256Hex(d.raw);
   return {ts,nonce,sig:await c.signTuple(signing.privateKey,c.popText(d.path,identity.pcId,ts,nonce,hash))};
  }
  if(d.action==='pair-start'){
   const ctx=d.ctx;route(ctx);if(!validId(ctx.pairId)||pairs.has(ctx.pairId)||pairs.size>=4||pins.has(ctx.phoneId)||pins.size>=8)throw Error();
   const ephemeral=await c.generateEphemeralKey();const salt=c.randomSecret();
   const pc={signingKey:signing.publicKey,ephemeralPub:ephemeral.publicKey,salt};
   pc.commit=await c.commitPair('pc',ctx,pc.signingKey,pc.ephemeralPub,salt);
   const phone={signingKey:d.phoneSigningKey,commit:d.phoneCommit};
   pairs.set(ctx.pairId,{ctx,ephemeral,phone,pc,until:now()+120,local:false,phoneConfirmed:false});
   return {pcCommit:pc.commit};
  }
  if(d.action==='pair-reveal'){
   const p=pair(d.pairId);if(p.transcript)throw Error();
   p.phone.ephemeralPub=d.ephemeralPub;p.phone.salt=d.salt;
   if(await c.commitPair('phone',p.ctx,p.phone.signingKey,p.phone.ephemeralPub,p.phone.salt)!==p.phone.commit)throw Error();
   p.transcript=c.pairTranscript(p.ctx,p.phone,p.pc);
   p.sas=await c.deriveSas(p.ephemeral.privateKey,p.phone.ephemeralPub,p.transcript);
   return {ephemeralPub:p.pc.ephemeralPub,salt:p.pc.salt,sas:p.sas};
  }
  if(d.action==='phone-confirm'){
   const p=pair(d.pairId);if(!p.transcript||p.phoneConfirmed||!await c.verifyTuple(p.phone.signingKey,p.transcript,d.signature))throw Error();
   p.phoneConfirmed=true;return {pinned:finalize(p),phoneId:p.ctx.phoneId};
  }
  if(d.action==='local-confirm'){
   const p=pair(d.pairId);if(!p.transcript||p.local||d.sas!==p.sas)throw Error();
   const signature=await c.signTuple(signing.privateKey,p.transcript);p.local=true;
   return {signature,pinned:finalize(p),phoneId:p.ctx.phoneId};
  }
  if(d.action==='pair-reject'){pairs.delete(d.pairId);return {};}
  if(d.action==='drop-sessions'){dropAll();pairs.clear();return {};}
  if(d.action==='drop-phone'){
   pins.delete(d.phoneId);
   for(const [k,v] of sessions)if(v.ctx.phoneId===d.phoneId)dropSession(k);
   for(const [k,v] of pairs)if(v.ctx.phoneId===d.phoneId)pairs.delete(k);
   return {};
  }
  if(d.action==='session-drop'){dropSession(d.sessionId);return {};}
  if(d.action==='session-start'){
   const ctx=d.ctx;route(ctx);if(!validId(ctx.sessionId)||sessions.has(ctx.sessionId)||sessions.size>=8)throw Error();
   const pinned=pins.get(ctx.phoneId);if(!pinned||!Number.isSafeInteger(d.expiresAt)||d.expiresAt<=now()||d.expiresAt>now()+600)throw Error();
   if(!await c.verifyTuple(pinned,c.sessionStartTuple(ctx,d.ephemeralPub,d.phoneNonce,d.expiresAt),d.phoneSig))throw Error();
   const ephemeral=await c.generateEphemeralKey(),pcNonce=c.randomSecret();
   const tuple=c.sessionTranscript(ctx,d.ephemeralPub,d.phoneNonce,ephemeral.publicKey,pcNonce,d.expiresAt);
   const pcSig=await c.signTuple(signing.privateKey,tuple);
   const key=await c.deriveSession(ephemeral.privateKey,d.ephemeralPub,tuple,'pc');
   sessions.set(ctx.sessionId,{key,ctx,until:d.expiresAt,last:now()});
   return {ephemeralPub:ephemeral.publicKey,pcNonce,pcSig};
  }
  if(d.action==='file-start'){
   if(!exact(d,['action','sessionId','manifest','manifestSha256'])||!validId(d.sessionId))throw Error();
   const s=session(d.sessionId);
   if(s.file||[...sessions.values()].some(x=>x.file))throw Error();
   const manifest=c.fileManifest(d.manifest);
   const key=await c.deriveFileTransfer(s.key,manifest,d.manifestSha256);
   s.file={manifest,key,next:0,pending:null};
   return {transferId:manifest.transferId};
  }
  if(d.action==='file-batch'){
   if(!exact(d,['action','sessionId','transferId','firstIndex','frames'])||!validId(d.sessionId)||!validId(d.transferId))throw Error();
   const s=session(d.sessionId),f=s.file;
   if(!f||f.manifest.transferId!==d.transferId||f.pending||f.next!==d.firstIndex||
      !Array.isArray(d.frames)||d.frames.length<1||d.frames.length>c.FILE_BATCH_MAX||
      f.next+d.frames.length>f.manifest.count)throw Error();
   try{
    const frames=[];
    for(const raw64 of d.frames){
     const raw=canonicalB64(raw64,c.FILE_CHUNK);
     try{frames.push(await c.encryptFileFrame(f.key,f.next,raw));f.next++;}
     finally{raw.fill(0);}
    }
    const batch=c.encodeFileBatch({transferId:d.transferId,phoneId:s.ctx.phoneId,sessionId:s.ctx.sessionId,
      generation:s.ctx.generation,firstIndex:d.firstIndex,frames});
    f.pending=await c.sha256Hex(batch);
    return {body:Buffer.from(batch).toString('base64url'),firstIndex:d.firstIndex,nextIndex:f.next};
   }catch{dropFile(s);throw Error();}
  }
  if(d.action==='file-pop'){
   if(!exact(d,['action','path','body'])||d.path!=='/api/knowledge-remote/v1/pc/file-put')throw Error();
   const raw=canonicalB64(d.body,c.FILE_WIRE_MAX);
   const hash=await c.sha256Hex(raw);
   const live=[...sessions.values()].find(x=>x.file?.pending===hash);
   if(!live||live.until<=now()||live.last+120<=now()||live.file.manifest.expiresAt<=now())throw Error();
   // Only sign a batch produced by this helper, once. No caller-chosen
   // arbitrary binary proof, and no re-sign/re-encrypt after uncertain send.
   live.file.pending=null;live.last=now();
   const ts=String(now()),nonce=c.randomSecret(16);
   return {ts,nonce,sig:await c.signTuple(signing.privateKey,c.popText(d.path,identity.pcId,ts,nonce,hash))};
  }
  if(d.action==='file-drop'){
   if(!exact(d,['action','sessionId','transferId'])||!validId(d.sessionId)||!validId(d.transferId))throw Error();
   const s=sessions.get(d.sessionId);
   if(s?.file?.manifest.transferId===d.transferId)dropFile(s);
   return {};
  }
  if(d.action==='decrypt'){
   const s=session(d.sessionId);if(s.ctx.phoneId!==d.phoneId||s.ctx.generation!==d.generation||!validId(d.requestId))throw Error();
   return {data:await c.decryptEnvelope(s.key,d.requestId,d.seq,d.ciphertext)};
  }
  if(d.action==='encrypt'){
   const s=session(d.sessionId);if(s.ctx.phoneId!==d.phoneId||s.ctx.generation!==d.generation||!validId(d.requestId))throw Error();
   return c.encryptEnvelope(s.key,d.requestId,d.data);
  }
  throw Error();
 }
 for await(const line of readline.createInterface({input:process.stdin,crlfDelay:Infinity})){
  try{
   const length=Buffer.byteLength(line,'utf8');if(length>FILE_IPC_LIMIT)throw Error();
   const data=JSON.parse(line);
   if(length>2*1024*1024&&!['file-batch','file-pop'].includes(data?.action))throw Error();
   // The only source of instructions is the trusted parent process, not a
   // local HTTP endpoint. Always return an opaque category, never raw errors.
   const result=await op(data);console.log(JSON.stringify({ok:true,result}));
  }catch{console.log('{"ok":false}');}
 }
})().catch(()=>{process.exitCode=2;});
