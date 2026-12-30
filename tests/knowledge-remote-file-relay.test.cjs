'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {FILE_CHUNK,FILE_MAX,FILE_WIRE_MAX,createFileRelay,parseBatch}=require('../auth/knowledge-remote-file.cjs');
const rid=()=>crypto.randomBytes(16).toString('hex');
function packet(b,first,count,totalBytes){
  const frames=[];
  for(let i=0;i<count;i++){const length=Math.min(FILE_CHUNK,totalBytes-(first+i)*FILE_CHUNK)+16;
    const f=Buffer.alloc(4+length,0xa5);f.writeUInt32BE(length,0);frames.push(f);}
  const h=Buffer.alloc(66);h.write('KRF2');Buffer.from(b.transferId,'hex').copy(h,4);Buffer.from(b.phoneId,'hex').copy(h,20);
  Buffer.from(b.sessionId,'hex').copy(h,36);h.writeBigUInt64BE(1n,52);h.writeUInt32BE(first,60);h.writeUInt16BE(count,64);
  return Buffer.concat([h,...frames]);
}
function fixture(){
  let t=1_000_000,enabled=true;const invalid=new Set(),events=[];
  const relay=createFileRelay({enabled:()=>enabled,clock:()=>t,live:s=>!invalid.has(s.pcId),notify:(s,kind,extra)=>{events.push({kind,transferId:s.transferId,...extra});return true;}});
  function ctx(accountId=rid()){
    return {accountId,sid:rid(),pcId:rid(),phoneId:rid(),sessionId:rid(),generation:1,expires:t+600_000,accepted:true,fileIds:new Set()};
  }
  function body(c,size=FILE_CHUNK+1){
    return {pcId:c.pcId,phoneId:c.phoneId,sessionId:c.sessionId,transferId:rid(),requestId:rid(),totalBytes:size,chunkBytes:FILE_CHUNK,
      count:Math.ceil(size/FILE_CHUNK),expiresAt:Math.floor((t+300_000)/1000)};
  }
  const route=b=>({pcId:b.pcId,phoneId:b.phoneId,sessionId:b.sessionId,transferId:b.transferId});
  const req=()=>({delivered:true,expires:t+30_000});
  function start(c,b=body(c)){
    assert.equal(relay.open(b,c,req()).status,200);relay.markResponse(c,b.requestId);assert.equal(relay.ready(route(b),c).status,200);return b;
  }
  return {relay,ctx,body,route,req,start,events,invalid,advance:n=>t+=n,off:()=>enabled=false};
}
test('strict opaque binary layout, exact final frame, bounds and no trailing bytes',()=>{
  const f=fixture(),c=f.ctx(),b=f.body(c),raw=packet(b,0,2,b.totalBytes);
  assert.equal(parseBatch(raw).nextIndex,2);
  const slot={...b,generation:1,nextAck:0};
  assert.equal(parseBatch(raw,slot).frameCount,2);
  assert.throws(()=>parseBatch(raw.subarray(0,raw.length-1),slot));
  const highBit=Buffer.from(raw);highBit[0]|=128;assert.throws(()=>parseBatch(highBit,slot));
  assert.throws(()=>parseBatch(Buffer.concat([raw,Buffer.alloc(1)]),slot));
  const wrong=Buffer.from(raw);wrong.writeUInt16BE(9,64);assert.throws(()=>parseBatch(wrong,slot));
  const wrongKey=Buffer.from(raw);wrongKey[20]^=1;assert.throws(()=>parseBatch(wrongKey,slot));
  const length=Buffer.from(raw);length.writeUInt32BE(FILE_CHUNK+15,66);assert.throws(()=>parseBatch(length,slot));
  assert.equal(packet(f.body(c,FILE_MAX),0,8,FILE_MAX).length,FILE_WIRE_MAX);
});
test('ready after accepted control response; single delivered batch and exact ack; revoke lease',()=>{
  const f=fixture(),c=f.ctx(),b=f.body(c),r=f.route(b),q=f.req();
  assert.equal(f.relay.open({...b,filename:'forbidden.pdf'},c,q).status,400);
  assert.equal(f.relay.open(b,c,{...q,delivered:false}).status,404);
  assert.equal(f.relay.open(b,c,q).status,200);assert.equal(q.fileOpened,true);
  assert.equal(f.relay.ready(r,c).status,409);
  f.relay.markResponse(c,b.requestId);assert.equal(f.relay.ready(r,c).status,200);
  assert.equal(f.relay.pull({...r,expectedIndex:0},c).status,204);
  assert.equal(f.relay.put(packet(b,0,1,b.totalBytes),c).status,200);
  assert.equal(f.relay.put(packet(b,0,1,b.totalBytes),c).status,409);
  assert.equal(f.relay.ack({...r,nextIndex:1},c).status,409);
  assert.equal(f.relay.pull({...r,expectedIndex:0},{...c,sid:rid()}).status,404);
  const pulled=f.relay.pull({...r,expectedIndex:0},c);
  assert.equal(pulled.status,200);assert.ok(Buffer.isBuffer(pulled.binary));assert.ok(f.relay.canDeliver(pulled));
  assert.equal(f.relay.pull({...r,expectedIndex:0},c).status,409);
  assert.equal(f.relay.ack({...r,nextIndex:2},c).status,409);
  assert.deepEqual(f.relay.ack({...r,nextIndex:1},c).body,{ok:true,nextAck:1,done:false});
  assert.equal(f.relay.canDeliver(pulled),false);
  assert.equal(f.relay.put(packet(b,0,1,b.totalBytes),c).status,400);
  assert.equal(f.relay.put(packet(b,1,1,b.totalBytes),c).status,200);
  const last=f.relay.pull({...r,expectedIndex:1},c);assert.ok(f.relay.canDeliver(last));
  const outgoing=f.relay.reserveOutbound(last);assert.ok(outgoing);
  assert.deepEqual(f.relay.ack({...r,nextIndex:2},c).body,{ok:true,nextAck:2,done:true});
  assert.equal(f.relay.canDeliver(last),false);assert.equal(f.relay.stats().filePendingBytes,0);
  assert.equal(f.relay.stats().fileOutboundBytes,last.binary.length);f.relay.releaseOutbound(outgoing);assert.equal(f.relay.stats().fileOutboundBytes,0);
  assert.equal(f.relay.open(b,c,f.req()).status,409);
  const other=f.start(c);
  assert.equal(f.relay.cancel(f.route(other),c,true).status,200);
  assert.equal(f.relay.open(f.body(c),c,f.req()).status,429);
});
test('ingress and pending ciphertext global budget; transfer count, concurrent parser, cancellation',()=>{
  const f=fixture(),accounts=Array.from({length:5},()=>f.ctx());
  for(let i=0;i<4;i++)f.start(accounts[i],f.body(accounts[i],FILE_MAX));
  const fifth=f.body(accounts[4],FILE_MAX);
  assert.equal(f.relay.open(fifth,accounts[4],f.req()).status,409);
  assert.equal(f.relay.reserveIngress(rid(),FILE_WIRE_MAX),null);
  const tokens=[];
  for(let i=0;i<3;i++){const token=f.relay.reserveIngress(accounts[i].pcId,FILE_WIRE_MAX);assert.ok(token);tokens.push(token);}
  assert.equal(f.relay.reserveIngress(accounts[0].pcId,FILE_WIRE_MAX),null);
  assert.equal(f.relay.reserveIngress(accounts[3].pcId,FILE_WIRE_MAX),null);
  assert.ok(f.relay.stats().fileIngressBytes<=16*1024*1024);
  f.relay.releaseIngress(tokens.shift());
  const fourth=f.relay.reserveIngress(accounts[3].pcId,FILE_WIRE_MAX);assert.ok(fourth);tokens.push(fourth);
  for(const token of tokens)f.relay.releaseIngress(token);
  assert.equal(f.relay.stats().fileIngressBytes,0);
  f.invalid.add(accounts[0].pcId);f.relay.prune();assert.equal(f.relay.stats().fileTransfers,3);
  f.off();f.relay.prune();assert.equal(f.relay.stats().fileTransfers,0);
});
test('hour admission and 96 MiB wire-minute quota independent of ordinary relay',()=>{
  const f=fixture(),c=f.ctx();
  for(let file=0;file<2;file++){
    const b=f.start(c,f.body(c,FILE_MAX)),r=f.route(b);
    for(let i=0;i<256;i+=8){
      const result=f.relay.put(packet(b,i,8,FILE_MAX),c);
      if(file===1&&i>=120){assert.equal(result.status,429);return;}
      assert.equal(result.status,200);
      assert.equal(f.relay.pull({...r,expectedIndex:i},c).status,200);
      assert.equal(f.relay.ack({...r,nextIndex:i+8},c).status,200);
    }
  }
  assert.fail('wire quota was not enforced');
});
