'use strict';
// Dedicated bounded R2 ciphertext relay. No original metadata, private keys,
// filenames, checksums or plaintext ever enter this component.
const FILE_MAX=64*1024*1024, FILE_CHUNK=256*1024, FILE_BATCH_MAX=8;
const FILE_WIRE_MAX=66+FILE_BATCH_MAX*(4+FILE_CHUNK+16);
const FILE_BODY_CAP=2_100_000, MEMORY_MAX=16*1024*1024;
const SLOT_MAX=4, IDLE=60_000, HOUR=3_600_000, MINUTE=60_000;
const id=x=>typeof x==='string'&&/^[a-f0-9]{32}$/.test(x);
const shape=(o,keys)=>!!o&&typeof o==='object'&&!Array.isArray(o)&&Object.getPrototypeOf(o)===Object.prototype&&
  Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const err=(status,error='KR_FILE_INVALID')=>({status,body:{ok:false,error}});
const ok=(o={})=>({status:200,body:{ok:true,...o}});
const ROUTE_KEYS=['pcId','phoneId','sessionId','transferId'];
function route(b,extra=[]){return shape(b,[...ROUTE_KEYS,...extra])&&ROUTE_KEYS.every(k=>id(b[k]));}
function parseBatch(raw,slot){
  if(!Buffer.isBuffer(raw)||raw.length<87||raw.length>FILE_WIRE_MAX||!raw.subarray(0,4).equals(Buffer.from('KRF2')))throw Error('invalid');
  const transferId=raw.toString('hex',4,20),phoneId=raw.toString('hex',20,36),sessionId=raw.toString('hex',36,52);
  const g=raw.readBigUInt64BE(52);if(g<1n||g>BigInt(Number.MAX_SAFE_INTEGER))throw Error('invalid');
  const generation=Number(g),firstIndex=raw.readUInt32BE(60),frameCount=raw.readUInt16BE(64);
  if(frameCount<1||frameCount>FILE_BATCH_MAX||firstIndex>=256||firstIndex+frameCount>256)throw Error('invalid');
  if(slot&&(slot.transferId!==transferId||slot.phoneId!==phoneId||slot.sessionId!==sessionId||slot.generation!==generation||
      slot.nextAck!==firstIndex||firstIndex+frameCount>slot.count))throw Error('invalid');
  let off=66;
  for(let i=0;i<frameCount;i++){
    if(off+4>raw.length)throw Error('invalid');const length=raw.readUInt32BE(off);off+=4;
    if(length<17||length>FILE_CHUNK+16||off+length>raw.length)throw Error('invalid');
    if(slot){const need=Math.min(slot.chunkBytes,slot.totalBytes-(firstIndex+i)*slot.chunkBytes)+16;
      if(length!==need)throw Error('invalid');}
    off+=length;
  }
  if(off!==raw.length)throw Error('invalid');
  return {transferId,phoneId,sessionId,generation,firstIndex,frameCount,nextIndex:firstIndex+frameCount};
}
function createFileRelay({enabled=()=>false,clock=()=>Date.now(),live=()=>false,notify=()=>false}={}){
  const slots=new Map(),opens=new Map(),traffic=new Map(),ingress=new Map(),outbound=new Set();
  const now=()=>clock();
  const pendingBytes=()=>[...slots.values()].reduce((n,s)=>n+(s.batch?.raw.length||0),0);
  const ingressBytes=()=>[...ingress.values()].reduce((n,r)=>n+r.reserve,0);
  const outboundBytes=()=>[...outbound].reduce((n,r)=>n+r.reserve,0);
  const stats=()=>({fileOutboundBytes:outboundBytes(),fileTransfers:slots.size,filePendingBytes:pendingBytes(),fileIngressBytes:ingressBytes(),fileIngressCount:ingress.size});
  function clear(){for(const s of slots.values())drop(s);/* quotas survive transient relay disable; in-flight parser reservations released by mount */}
  function drop(s,signal=false){
    if(slots.get(s.transferId)!==s)return;slots.delete(s.transferId);s.batch=null;
    if(signal)notify(s,'file-cancel',{});
  }
  function prune(){
    const t=now();
    for(const [key,q] of opens){const keep=q.filter(x=>x.at>t-HOUR);if(keep.length)opens.set(key,keep);else opens.delete(key);}
    for(const [key,q] of traffic){const keep=q.filter(x=>x.at>t-MINUTE);if(keep.length)traffic.set(key,keep);else traffic.delete(key);}
    for(const s of slots.values()){
      const alive=live(s);
      if(enabled()!==true||!alive||s.expires<=t||s.last+IDLE<=t)drop(s,alive);
    }
  }
  function cancelFor(pcId,phoneId,sessionId){
    for(const s of slots.values())if(s.pcId===pcId&&(!phoneId||s.phoneId===phoneId)&&(!sessionId||s.sessionId===sessionId))drop(s);
  }
  function find(b,ctx){
    const s=slots.get(b.transferId);
    return s&&s.accountId===ctx.accountId&&s.sid===ctx.sid&&s.pcId===b.pcId&&s.phoneId===b.phoneId&&s.sessionId===b.sessionId&&
      s.generation===ctx.generation&&live(s)&&s.expires>now()&&s.last+IDLE>now()?s:null;
  }
  function open(b,ctx,request){
    prune();
    if(!route(b,['requestId','totalBytes','chunkBytes','count','expiresAt'])||!id(b.requestId)||!Number.isSafeInteger(b.totalBytes)||
       b.totalBytes<1||b.totalBytes>FILE_MAX||b.chunkBytes!==FILE_CHUNK||b.count!==Math.ceil(b.totalBytes/FILE_CHUNK)||
       !Number.isSafeInteger(b.expiresAt)||b.expiresAt*1000<=now()||b.expiresAt*1000>Math.min(ctx.expires,now()+600_000))return err(400);
    if(enabled()!==true||!request?.delivered||request.fileOpened||request.expires<=now()||!ctx.accepted||!ctx.sid)return err(404);
    if(ctx.fileIds?.has(b.transferId)||slots.size>=SLOT_MAX||slots.has(b.transferId)||[...slots.values()].some(s=>s.accountId===ctx.accountId||s.pcId===b.pcId||s.phoneId===b.phoneId))return err(409,'KR_FILE_BUSY');
    const q=opens.get(ctx.accountId)||[];
    if((!opens.has(ctx.accountId)&&opens.size>=64)||q.length>=2||q.reduce((n,v)=>n+v.bytes,0)+b.totalBytes>128*1024*1024)return err(429,'KR_FILE_QUOTA');
    const s={...Object.fromEntries(ROUTE_KEYS.map(k=>[k,b[k]])),accountId:ctx.accountId,sid:ctx.sid,generation:ctx.generation,
      requestId:b.requestId,totalBytes:b.totalBytes,chunkBytes:b.chunkBytes,count:b.count,expires:b.expiresAt*1000,last:now(),
      nextAck:0,issued:false,ready:false,batch:null};
    if(!live(s))return err(404);
    slots.set(s.transferId,s);request.fileOpened=true;ctx.fileIds?.add(s.transferId);q.push({at:now(),bytes:b.totalBytes});opens.set(ctx.accountId,q);return ok();
  }
  function markResponse(ctx,requestId){
    for(const s of slots.values())if(s.pcId===ctx.pcId&&s.phoneId===ctx.phoneId&&s.sessionId===ctx.sessionId&&
      s.sid===ctx.sid&&s.generation===ctx.generation&&s.requestId===requestId&&live(s)){s.issued=true;s.last=now();}
  }
  function ready(b,ctx){
    prune();if(!route(b))return err(400);
    const s=find(b,ctx);if(!s)return err(404);
    if(!s.issued||s.ready)return err(409,'KR_FILE_STATE');
    if(!notify(s,'file-ready',{}))return err(429,'KR_FILE_QUEUE');
    s.ready=true;s.last=now();return ok();
  }
  function canIngress(pcId){
    prune();
    return enabled()===true&&[...slots.values()].some(s=>s.pcId===pcId&&s.ready&&s.issued&&!s.batch&&s.nextAck<s.count&&live(s));
  }
  function reserveIngress(pcId,length){
    if(!id(pcId)||!Number.isSafeInteger(length)||length<87||length>FILE_BODY_CAP||ingress.has(pcId)||ingress.size>=SLOT_MAX||
        !canIngress(pcId))return null;
    // raw-body can concatenate chunks into a second buffer. Reserve twice the
    // declared length up front, conservatively including pending ciphertext.
    const reserve=2*length;
    if(reserve+pendingBytes()+ingressBytes()+outboundBytes()>MEMORY_MAX)return null;
    const token={pcId,reserve};ingress.set(pcId,token);return token;
  }
  function releaseIngress(token){if(token&&ingress.get(token.pcId)===token)ingress.delete(token.pcId);}
  function put(raw,ctx){
    prune();
    let meta;try{meta=parseBatch(raw);}catch{return err(400);}
    const b={...meta,pcId:ctx.pcId},s=find(b,ctx);
    if(!s)return err(404);
    if(!s.ready||!s.issued||s.batch)return err(409,'KR_FILE_STATE');
    try{meta=parseBatch(raw,s);}catch{return err(400);}
    const q=traffic.get(s.accountId)||[];
    if((!traffic.has(s.accountId)&&traffic.size>=64)||q.reduce((n,v)=>n+v.bytes,0)+raw.length>96*1024*1024)return err(429,'KR_FILE_RATE');
    if(pendingBytes()+ingressBytes()+outboundBytes()+raw.length>MEMORY_MAX)return err(429,'KR_FILE_MEMORY');
    q.push({at:now(),bytes:raw.length});traffic.set(s.accountId,q);
    s.batch={raw,firstIndex:meta.firstIndex,nextIndex:meta.nextIndex,delivered:false};s.last=now();
    return ok({nextAck:s.nextAck});
  }
  function pull(b,ctx){
    prune();if(!route(b,['expectedIndex'])||!Number.isSafeInteger(b.expectedIndex)||b.expectedIndex<0)return err(400);
    const s=find(b,ctx);if(!s)return err(404);
    if(!s.ready||b.expectedIndex!==s.nextAck||s.batch?.delivered)return err(409,'KR_FILE_STATE');
    if(!s.batch)return {status:204,body:null}; // Empty polls do not extend idle deadline.
    s.batch.delivered=true;s.last=now();
    return {status:200,binary:s.batch.raw,body:null,fileLease:{slot:s,batch:s.batch}};
  }
  function ack(b,ctx){
    prune();if(!route(b,['nextIndex'])||!Number.isSafeInteger(b.nextIndex)||b.nextIndex<1)return err(400);
    const s=find(b,ctx);if(!s)return err(404);
    if(!s.batch?.delivered||b.nextIndex!==s.batch.nextIndex||b.nextIndex>s.count)return err(409,'KR_FILE_STATE');
    if(!notify(s,'file-ack',{nextIndex:b.nextIndex}))return err(429,'KR_FILE_QUEUE');
    s.nextAck=b.nextIndex;s.batch=null;s.last=now();
    const done=s.nextAck===s.count;if(done)drop(s);
    return ok({nextAck:b.nextIndex,done});
  }
  function cancel(b,ctx,signal){
    prune();if(!route(b))return err(400);
    const s=find(b,ctx);if(!s)return err(404);
    drop(s,signal);return ok();
  }
  function canDeliver(result){
    const l=result.fileLease;
    return !l||(enabled()===true&&slots.get(l.slot.transferId)===l.slot&&live(l.slot)&&l.slot.expires>now()&&
      l.slot.last+IDLE>now()&&l.slot.batch===l.batch&&l.batch.delivered===true);
  }
  function reserveOutbound(result){
    if(!result.fileLease||!canDeliver(result))return null;
    if(outbound.size>=SLOT_MAX){drop(result.fileLease.slot,true);return null;}
    // Account for a blocked socket even if a concurrent cancel/ack releases
    // its slot; conservative double accounting while the pending buffer lives.
    const reserve=result.binary.length;
    if(reserve+pendingBytes()+ingressBytes()+outboundBytes()>MEMORY_MAX){drop(result.fileLease.slot,true);return null;}
    const token={reserve};outbound.add(token);return token;
  }
  function releaseOutbound(token){outbound.delete(token);}
  function forPc(pcId){return [...slots.values()].filter(s=>s.pcId===pcId);}
  return {open,ready,put,pull,ack,cancel,markResponse,canDeliver,canIngress,reserveIngress,releaseIngress,reserveOutbound,releaseOutbound,stats,forPc,cancelFor,clear,prune};
}
module.exports={FILE_MAX,FILE_CHUNK,FILE_BATCH_MAX,FILE_WIRE_MAX,FILE_BODY_CAP,parseBatch,createFileRelay};
