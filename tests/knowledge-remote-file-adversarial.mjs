import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes,createHash} from 'node:crypto';
import * as kr from '../public/js/knowledge/remote-crypto.mjs';
import * as f from '../public/js/knowledge/remote-file-crypto.mjs';
const digest=b=>createHash('sha256').update(b).digest('hex');
const context=()=>({accountBinding:'1'.repeat(64),pcId:kr.randomId(),profileId:kr.randomId(),phoneId:kr.randomId(),sessionId:kr.randomId(),generation:1});
function manifest(data,patch={}){
 return {transferId:kr.randomId(),totalBytes:data.length,sha256:digest(data),filename:'synthetic.txt',mime:'text/plain',
   chunkBytes:f.FILE_CHUNK,count:Math.ceil(data.length/f.FILE_CHUNK),expiresAt:Math.floor(Date.now()/1000)+200,...patch};
}
async function parents(change=x=>x){
 const ctx=context(),phone=await kr.generateEphemeralKey(),pc=await kr.generateEphemeralKey(),
  pn=kr.randomSecret(),cn=kr.randomSecret(),expires=Math.floor(Date.now()/1000)+240;
 const tx=await kr.deriveSession(pc.privateKey,phone.publicKey,kr.sessionTranscript(ctx,phone.publicKey,pn,pc.publicKey,cn,expires),'pc');
 const rx=await kr.deriveSession(phone.privateKey,pc.publicKey,kr.sessionTranscript(change(ctx),phone.publicKey,pn,pc.publicKey,cn,expires),'phone');
 return {ctx,tx,rx,expires};
}
async function transfers(data,changeContext=x=>x,changeManifest=x=>x){
 const p=await parents(changeContext),m=manifest(data),mr=changeManifest(m),h=await f.fileManifestHash(m);
 return {...p,m,h,send:await f.deriveFileTransfer(p.tx,m,h),recv:await f.deriveFileTransfer(p.rx,mr,await f.fileManifestHash(mr))};
}
test('R2 E01 strict manifest exact size/count/name/MIME and independent UTF-8 hash',async()=>{
 const data=Buffer.from('synthetic'),m=manifest(data,{filename:'מסמך синтетический.txt'});
 assert.deepEqual(f.fileManifest(m),m);
 const tuple=['LP-KR-FILE-MANIFEST2',m.transferId,m.totalBytes,m.sha256,m.filename,m.mime,m.chunkBytes,m.count,m.expiresAt];
 assert.equal(await f.fileManifestHash(m),digest(Buffer.from(JSON.stringify(tuple),'utf8')));
 for(const bad of [
   {totalBytes:0},{totalBytes:f.FILE_MAX+1},{totalBytes:true},{chunkBytes:131072},{count:2},{sha256:'G'.repeat(64)},
   {transferId:[m.transferId]},{filename:'../secret.txt'},{filename:'C:\\secret.txt'},{filename:'\\\\server\\file.txt'},
   {filename:'foo.txt '},{filename:'.foo.txt'},{filename:'CON.txt'},{filename:'LPT1.txt'},{filename:'COM\u00b9.txt'},
   {filename:'x\u202e.txt'},{filename:'x\u0000.txt'},{filename:'x'.repeat(181)+'.txt'},{mime:'application/pdf'},
   {filename:'payload.exe',mime:'application/octet-stream'},{mime:'image/svg+xml'},{path:'secret'}
 ])assert.throws(()=>f.fileManifest({...m,...bad}),Error);
});
test('R2 E02 exact 1B, 256KiB, 256KiB+1 and 64MiB manifest; over-cap rejected',()=>{
 for(const n of [1,f.FILE_CHUNK,f.FILE_CHUNK+1,f.FILE_MAX]){
   const m=manifest(Buffer.from('x'),{totalBytes:n,count:Math.ceil(n/f.FILE_CHUNK)});
   assert.equal(f.fileManifest(m).count,Math.ceil(n/f.FILE_CHUNK));
 }
 const m=manifest(Buffer.from('x'),{totalBytes:f.FILE_MAX+1,count:257});
 assert.throws(()=>f.fileManifest(m));
});
test('R2 E03 exact binary AES-GCM frame order, replay, one-time transfer derivation',async()=>{
 const data=randomBytes(f.FILE_CHUNK+1),t=await transfers(data);
 const a=await f.encryptFileFrame(t.send,0,data.subarray(0,f.FILE_CHUNK));
 const b=await f.encryptFileFrame(t.send,1,data.subarray(f.FILE_CHUNK));
 assert.equal(a.length,f.FILE_CHUNK+16);assert.equal(b.length,17);
 assert.deepEqual(Buffer.from(await f.decryptFileFrame(t.recv,0,a)),data.subarray(0,f.FILE_CHUNK));
 assert.deepEqual(Buffer.from(await f.decryptFileFrame(t.recv,1,b)),data.subarray(f.FILE_CHUNK));
 await assert.rejects(()=>f.decryptFileFrame(t.recv,1,b));
 f.closeFileTransfer(t.send);
 await assert.rejects(()=>f.deriveFileTransfer(t.tx,t.m,t.h));
});
test('R2 E04 reject wrong context/account/profile/pc/phone/session/generation and manifest',async()=>{
 for(const k of ['accountBinding','pcId','profileId','phoneId','sessionId','generation']){
   const data=Buffer.from([123]),t=await transfers(data,c=>({...c,[k]:k==='generation'?2:k==='accountBinding'?'2'.repeat(64):kr.randomId()}));
   const a=await f.encryptFileFrame(t.send,0,data);
   await assert.rejects(()=>f.decryptFileFrame(t.recv,0,a));
 }
 const data=Buffer.from([123]),m=await transfers(data,x=>x,meta=>({...meta,filename:'other.txt'}));
 await assert.rejects(async()=>f.decryptFileFrame(m.recv,0,await f.encryptFileFrame(m.send,0,data)));
});
test('R2 E05 wrong tag/index/length/role and control envelope domain rejected',async()=>{
 for(const attack of ['tag','index','length','role','control']){
   const data=Buffer.from([12]),t=await transfers(data),a=await f.encryptFileFrame(t.send,0,data);
   if(attack==='tag'){a[a.length-1]^=1;await assert.rejects(()=>f.decryptFileFrame(t.recv,0,a));}
   if(attack==='index')await assert.rejects(()=>f.decryptFileFrame(t.recv,1,a));
   if(attack==='length')await assert.rejects(()=>f.decryptFileFrame(t.recv,0,a.subarray(0,-1)));
   if(attack==='role')await assert.rejects(()=>f.decryptFileFrame(t.send,0,a));
   if(attack==='control')await assert.rejects(()=>kr.decryptEnvelope(t.rx,kr.randomId(),0,Buffer.from(a).toString('base64url')));
 }
});
test('R2 E06 wrong manifest digest, parent TTL and close invalidation',async()=>{
 const p=await parents(),data=Buffer.from([7]),m=manifest(data);
 await assert.rejects(()=>f.deriveFileTransfer(p.tx,m,'0'.repeat(64)));
 for(const expiresAt of [Math.floor(Date.now()/1000)-1,p.expires+1]){
   const bad={...m,expiresAt},h=await f.fileManifestHash(bad);await assert.rejects(()=>f.deriveFileTransfer(p.tx,bad,h));
 }
 const h=await f.fileManifestHash(m),send=await f.deriveFileTransfer(p.tx,m,h);
 kr.closeSession(p.tx);await assert.rejects(()=>f.encryptFileFrame(send,0,data));
});
test('R2 E07 binary KRF2 strict max/length/header/route/index/final count and trailing bytes',()=>{
 const ctx=context(),m=manifest(Buffer.from('x'),{totalBytes:8*f.FILE_CHUNK,count:8});
 const expected={transferId:m.transferId,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:ctx.generation,
  expectedIndex:0,totalBytes:m.totalBytes,chunkBytes:m.chunkBytes,count:m.count};
 const frames=Array.from({length:8},()=>new Uint8Array(f.FILE_CHUNK+16));
 const batch=f.encodeFileBatch({transferId:m.transferId,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:ctx.generation,firstIndex:0,frames});
 assert.equal(batch.length,f.FILE_WIRE_MAX);
 assert.equal(f.decodeFileBatch(batch,expected).frames.length,8);
 const mutated=(offset,n)=>{const b=Buffer.from(batch);b[offset]=n;return b;};
 for(const bad of [
   mutated(0,0),mutated(4,batch[4]^1),mutated(20,batch[20]^1),mutated(36,batch[36]^1),
   mutated(52,255),mutated(63,1),mutated(65,0),mutated(65,9),mutated(69,0),batch.subarray(0,65),
   batch.subarray(0,-1),Buffer.concat([batch,Buffer.from([0])])
 ])assert.throws(()=>f.decodeFileBatch(bad,expected));
 for(const patch of [{generation:2},{phoneId:kr.randomId()},{sessionId:kr.randomId()},{expectedIndex:1},{totalBytes:m.totalBytes-1}])
   assert.throws(()=>f.decodeFileBatch(batch,{...expected,...patch}));
});

import {receiveRemoteFile} from '../public/js/knowledge/remote-file.mjs';
async function fileReceiver(data,patch={}){
 const p=await parents(),m=manifest(data,patch),h=await f.fileManifestHash(m);
 const sender=await f.deriveFileTransfer(p.tx,m,h),transfer=await f.deriveFileTransfer(p.rx,m,h),frames=[];
 for(let i=0;i<m.count;i++)frames.push(await f.encryptFileFrame(sender,i,data.subarray(i*f.FILE_CHUNK,(i+1)*f.FILE_CHUNK)));
 const route={phoneId:p.ctx.phoneId,sessionId:p.ctx.sessionId,generation:p.ctx.generation};
 const batches=[];
 for(let i=0;i<m.count;i+=8)batches.push(f.encodeFileBatch({transferId:m.transferId,...route,firstIndex:i,frames:frames.slice(i,i+8)}));
 return {m,h,transfer,batches,route};
}
test('R2 E08 receiver final SHA/size before final ACK and one octet-stream Blob',async()=>{
 const data=randomBytes(9*f.FILE_CHUNK+1),r=await fileReceiver(data),acks=[],pulls=[];
 const real=globalThis.Blob;let created=0;globalThis.Blob=class extends real{constructor(...a){super(...a);created++;}};
 try{
  const result=await receiveRemoteFile({manifest:r.m,manifestSha256:r.h,transfer:r.transfer,route:r.route,stillCurrent:async()=>true,verifyFinal:async()=>true,
    pull:async i=>{pulls.push(i);assert.equal(created,0);return r.batches[pulls.length-1];},
    ack:async i=>{acks.push(i);assert.equal(created,0);}});
  assert.deepEqual(pulls,[0,8]);assert.deepEqual(acks,[8,10]);assert.equal(created,1);
  assert.equal(result.blob.type,'application/octet-stream');assert.equal(result.filename,r.m.filename);
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),data);
 }finally{globalThis.Blob=real;}
});
test('R2 E09 wrong final digest, tag, duplicate batch, failed ACK and stale owner make no Blob',async()=>{
 const real=globalThis.Blob;let created=0;globalThis.Blob=class extends real{constructor(...a){super(...a);created++;}};
 try{
  const data=randomBytes(9*f.FILE_CHUNK+1);
  for(const attack of ['digest','tag','duplicate','ack','stale']){
    const r=await fileReceiver(data,attack==='digest'?{sha256:'0'.repeat(64)}:{}),acks=[],pulls=[];let current=true;
    await assert.rejects(()=>receiveRemoteFile({manifest:r.m,manifestSha256:r.h,transfer:r.transfer,route:r.route,stillCurrent:async()=>current,verifyFinal:async()=>true,
      pull:async i=>{
       pulls.push(i);let b=r.batches[pulls.length-1];
       if(attack==='tag'&&i===8){b=Uint8Array.from(b);b[b.length-1]^=1;}
       if(attack==='duplicate'&&i===8)b=r.batches[0];
       if(attack==='stale'&&i===8)current=false;
       return b;
      },ack:async i=>{acks.push(i);if(attack==='ack'&&i===10)throw Error('failed ACK');}}));
    assert.equal(created,0);
    if(attack!=='ack')assert.deepEqual(acks,[8]);
  }
 }finally{globalThis.Blob=real;}
});
test('R2 E10 receiver rejects manifest swap before pulling bytes',async()=>{
 const data=Buffer.from('synthetic'),r=await fileReceiver(data);let pulled=0;
 await assert.rejects(()=>receiveRemoteFile({manifest:{...r.m,filename:'swapped.txt'},manifestSha256:r.h,transfer:r.transfer,route:r.route,
    stillCurrent:async()=>true,verifyFinal:async()=>true,pull:async()=>{pulled++;return r.batches[0];},ack:async()=>{}}));
 assert.equal(pulled,0);
});
