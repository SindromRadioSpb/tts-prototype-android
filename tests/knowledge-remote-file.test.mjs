import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../public/js/knowledge/remote-crypto.mjs';
import * as f from '../public/js/knowledge/remote-file-crypto.mjs';
import {receiveRemoteFile,hasVerifiedRemoteFile} from '../public/js/knowledge/remote-file.mjs';
const ctx={accountBinding:'a'.repeat(64),pcId:'1'.repeat(32),profileId:'2'.repeat(32),phoneId:'3'.repeat(32),sessionId:'4'.repeat(32),generation:1};
async function fixture(size,wrongHash=false){const phoneEph=await c.generateEphemeralKey(),pcEph=await c.generateEphemeralKey(),expiresAt=Math.floor(Date.now()/1000)+250,tuple=c.sessionTranscript(ctx,phoneEph.publicKey,c.randomSecret(),pcEph.publicKey,c.randomSecret(),expiresAt);
 const phone=await c.deriveSession(phoneEph.privateKey,pcEph.publicKey,tuple,'phone'),pc=await c.deriveSession(pcEph.privateKey,phoneEph.publicKey,tuple,'pc');
 const raw=Buffer.alloc(size,0x42);if(size>1)raw[size-1]=0x43;const m={transferId:c.randomId(),totalBytes:size,sha256:wrongHash?'0'.repeat(64):await c.sha256Hex(raw),filename:'synthetic book.pdf',mime:'application/pdf',chunkBytes:f.FILE_CHUNK,count:Math.ceil(size/f.FILE_CHUNK),expiresAt:expiresAt-1},mh=await f.fileManifestHash(m),tx=await f.deriveFileTransfer(pc,m,mh),rx=await f.deriveFileTransfer(phone,m,mh);
 const calls=[],acks=[];let next=0,waiting=false;
 const options={manifest:m,manifestSha256:mh,transfer:rx,route:ctx,stillCurrent:async()=>true,verifyFinal:async()=>true,pull:async index=>{assert.equal(waiting,false);assert.equal(index,next);calls.push(index);const frames=[];for(let i=index;i<Math.min(index+8,m.count);i++){const chunk=raw.subarray(i*f.FILE_CHUNK,(i+1)*f.FILE_CHUNK);frames.push(await f.encryptFileFrame(tx,i,chunk));}waiting=true;return f.encodeFileBatch({transferId:m.transferId,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:1,firstIndex:index,frames});},ack:async index=>{assert.equal(waiting,true);assert.equal(index,Math.min(next+8,m.count));waiting=false;next=index;acks.push(index);}};
 return {m,mh,raw,options,calls,acks,close(){f.closeFileTransfer(tx);f.closeFileTransfer(rx);c.closeSession(phone);c.closeSession(pc);raw.fill(0);}};
}
test('R2 receiver exact 1B, 256KiB, +1, multi-batch and 64MiB full digest before final ACK and Blob',async()=>{
 const OldBlob=globalThis.Blob;let blobs=0;globalThis.Blob=class extends OldBlob{constructor(...args){super(...args);blobs++;}};
 try{for(const size of [1,f.FILE_CHUNK,f.FILE_CHUNK+1,9*f.FILE_CHUNK+1,f.FILE_MAX]){const x=await fixture(size);let progress=0,base=blobs;try{
  const originalAck=x.options.ack;const result=await receiveRemoteFile({...x.options,ack:async index=>{assert.equal(blobs,base);await originalAck(index);},onProgress(done,total){assert.ok(done>progress&&done<=total);progress=done;}});
  assert.equal(result.blob.type,'application/octet-stream');assert.equal(result.blob.size,size);assert.equal(result.sha256,x.m.sha256);assert.equal(result.filename,x.m.filename);assert.equal(hasVerifiedRemoteFile({...result,mime:x.m.mime}),true);assert.equal(hasVerifiedRemoteFile({...result,mime:'text/html'}),false);assert.equal(hasVerifiedRemoteFile({...result,mime:x.m.mime,sha256:'0'.repeat(64)}),false);assert.equal(x.calls.length,Math.ceil(x.m.count/8));assert.equal(x.acks.at(-1),x.m.count);assert.equal(progress,size);assert.equal(blobs,base+1);
  if(size!==f.FILE_MAX)assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),x.raw);
 }finally{x.close();}}}finally{globalThis.Blob=OldBlob;}
});
test('R2 receiver rejects modified manifest, bad tag, final SHA mismatch and uncertain final ACK without a Blob',async()=>{
 for(const scenario of ['manifest','tag','hash','ack']){const x=await fixture(f.FILE_CHUNK+1,scenario==='hash');try{let opts={...x.options};
  if(scenario==='manifest')opts.manifest={...x.m,filename:'changed.pdf'};
  if(scenario==='tag'){const pull=opts.pull;opts.pull=async i=>{const b=await pull(i);b[b.length-1]^=1;return b;};}
  if(scenario==='ack')opts.ack=async()=>{throw Error('lost-ack');};
  await assert.rejects(receiveRemoteFile(opts));assert.equal(x.acks.length,0);if(scenario==='manifest')assert.equal(x.calls.length,0);
 }finally{x.close();}}
});
test('R2 receiver no ACK/save after hidden, canceled or failed pull; bounded empty poll',async()=>{
 const x=await fixture(f.FILE_CHUNK+1);try{let current=true;const pull=x.options.pull;await assert.rejects(receiveRemoteFile({...x.options,stillCurrent:async()=>current,pull:async i=>{const b=await pull(i);current=false;return b;}}),/file-cancelled/);assert.equal(x.acks.length,0);}finally{x.close();}
 const y=await fixture(5);try{let now=Date.now(),waits=0;await assert.rejects(receiveRemoteFile({...y.options,clock:()=>now,pull:async()=>null,onWait:async ms=>{assert.ok(ms>=350&&ms<=1000);now+=10000;waits++;}}),/file-expired/);assert.equal(waits,5);assert.equal(y.acks.length,0);}finally{y.close();}
});

test('R2 receiver requires fresh PC permission after final ACK before any Blob',async()=>{
 const Original=globalThis.Blob;let created=0;globalThis.Blob=class extends Original{constructor(...args){super(...args);created++;}};
 try{
  for(const scenario of ['denied','missing','revoked-during-final-check']){
   const x=await fixture(9*f.FILE_CHUNK+1);let live=true,checks=0;
   try{
    const options={...x.options,stillCurrent:async()=>live,verifyFinal:async()=>{checks++;assert.equal(created,0);assert.equal(x.acks.at(-1),x.m.count);if(scenario==='revoked-during-final-check'){live=false;return true;}return false;}};
    if(scenario==='missing')delete options.verifyFinal;
    await assert.rejects(receiveRemoteFile(options),/file-(cancelled|invalid)/);assert.equal(created,0);assert.equal(checks,scenario==='missing'?0:1);
    if(scenario==='missing')assert.equal(x.calls.length,0);
   }finally{x.close();}
  }
 }finally{globalThis.Blob=Original;}
});
