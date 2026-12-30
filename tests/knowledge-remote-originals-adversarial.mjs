import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {ORIGINAL_MAX,ORIGINAL_CHUNK,originalMetadata,decodeOriginalChunk,rasterDimensions,fetchRemoteOriginal} from '../public/js/knowledge/remote-original.mjs';

const id='a'.repeat(32),handle='b'.repeat(32);
const sha=b=>createHash('sha256').update(b).digest('hex');
function crc32(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function pngChunk(name,data){const type=Buffer.from(name),n=Buffer.alloc(4),crc=Buffer.alloc(4);n.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([n,type,data,crc]);}
function png(w=300,h=300){
  const header=Buffer.alloc(13);header.writeUInt32BE(w);header.writeUInt32BE(h,4);header[8]=8;header[9]=2;
  const raw=Buffer.alloc((1+3*w)*h),data=randomBytes(3*w*h);
  for(let y=0;y<h;y++)data.copy(raw,(1+3*w)*y+1,3*w*y,3*w*(y+1));
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(raw)),pngChunk('IEND',Buffer.alloc(0))]);
}
const image=png();
assert.ok(image.length>ORIGINAL_CHUNK);
function meta(bytes=image,patch={}){return {transferId:id,mime:'image/png',totalBytes:bytes.length,sha256:sha(bytes),chunkBytes:ORIGINAL_CHUNK,count:Math.ceil(bytes.length/ORIGINAL_CHUNK),...patch};}
function chunk(index,bytes=image,patch={}){const m=meta(bytes);return {transferId:id,index,base64:bytes.subarray(index*ORIGINAL_CHUNK,(index+1)*ORIGINAL_CHUNK).toString('base64'),final:index===m.count-1,...patch};}
test('R1c E01 strict bounds and metadata schemas, noncanonical types/extra paths',()=>{
  assert.deepEqual(originalMetadata(meta()),meta());
  for(const bad of [
    {totalBytes:ORIGINAL_MAX+1},{totalBytes:0},{totalBytes:true},{count:1},{chunkBytes:ORIGINAL_CHUNK+1},
    {mime:'text/html'},{mime:'application/pdf'},{mime:'image/svg+xml'},{sha256:'A'.repeat(64)},
    {sha256:[sha(image)]},{transferId:[id]},{transferId:'bad'},{path:'C:/secret.pdf'},{url:'https://fixture.invalid/'},
    {count:meta().count+1}
  ])assert.throws(()=>originalMetadata(meta(image,bad)),Error);
});
test('R1c E02 sequential exact canonical chunk, wrong id/order/size/final and extra fields rejected',()=>{
  const m=meta();assert.deepEqual(Buffer.from(decodeOriginalChunk(chunk(0),m,0)),image.subarray(0,ORIGINAL_CHUNK));
  for(const bad of [
    {index:1},{index:true},{transferId:'c'.repeat(32)},{final:true},{base64:'AA=='},{base64:chunk(0).base64+'='},
    {base64:chunk(0).base64.replace(/./,'-')},{path:'C:/secret.pdf'},{url:'https://fixture.invalid/'}
  ])assert.throws(()=>decodeOriginalChunk(chunk(0,image,bad),m,0),Error);
});
test('R1c E03 bad magic/type, invalid or oversized dimension rejected',()=>{
  assert.deepEqual(rasterDimensions(image,'image/png'),{width:300,height:300});
  assert.throws(()=>rasterDimensions(image,'image/jpeg'),Error);
  assert.throws(()=>rasterDimensions(Buffer.from('%PDF-1.7'), 'image/png'),Error);
  assert.throws(()=>rasterDimensions(Buffer.from('<svg/>'), 'image/png'),Error);
  for(const w of [0,1602,4096,0xffffffff]){
    const bad=Buffer.from(image);bad.writeUInt32BE(w,16);
    assert.throws(()=>rasterDimensions(bad,'image/png'),Error);
  }
});
function requestFactory({bytes=image,metadata=meta(bytes),chunkMap={},onRequest=()=>{}}={}){
  const calls=[];
  return {calls,request:async(op,args)=>{
    calls.push({op,args});onRequest(op,args);
    if(op==='original_start')return metadata;
    if(op==='original_chunk')return chunkMap[args.index]||chunk(args.index,bytes);
    if(op==='original_cancel')return {cancelled:true};
    throw Error('no operation');
  }};
}
test('R1c E04 create Blob only after all exact chunks and SHA verified',async()=>{
  const f=requestFactory();let progress=0;
  const result=await fetchRemoteOriginal({request:f.request,handle,stillCurrent:async()=>true,mayCancel:async()=>true,
    onProgress:n=>{assert.ok(n>progress);progress=n;}});
  assert.equal(result.blob.type,'image/png');assert.equal(result.width,300);assert.equal(result.height,300);
  assert.deepEqual(Buffer.from(await result.blob.arrayBuffer()),image);
  assert.equal(progress,image.length);assert.equal(f.calls.length,meta().count+1);
  assert.deepEqual(f.calls[0],{op:'original_start',args:{handle}});
  for(let i=0;i<meta().count;i++)assert.deepEqual(f.calls[i+1],{op:'original_chunk',args:{transferId:id,index:i}});
});
test('R1c E05 wrong SHA/magic/mixed transfer/order never makes Blob, cancellation cleans',async()=>{
  const real=globalThis.Blob;let created=0;
  globalThis.Blob=class extends real{constructor(...a){super(...a);created++;}};
  try{
    const corrupted=Buffer.from(image);corrupted[0]^=1;
    const cases=[
      requestFactory({metadata:meta(image,{sha256:'0'.repeat(64)})}),
      requestFactory({bytes:corrupted,metadata:meta(corrupted)}),
      requestFactory({chunkMap:{1:chunk(1,image,{transferId:'c'.repeat(32)})}}),
      requestFactory({chunkMap:{1:chunk(0)}})
    ];
    for(const f of cases){
      await assert.rejects(()=>fetchRemoteOriginal({request:f.request,handle,stillCurrent:async()=>true,mayCancel:async()=>true}));
      assert.equal(f.calls.at(-1).op,'original_cancel');
    }
    assert.equal(created,0);
  }finally{globalThis.Blob=real;}
});
test('R1c E06 revoke/hide or abort mid-transfer never returns Blob or additional chunk',async()=>{
  for(const mode of ['stale','abort']){
    const ac=new AbortController();let current=true;
    const f=requestFactory({onRequest:(op,args)=>{
      if(op==='original_chunk'&&args.index===0){current=false;if(mode==='abort')ac.abort();}
    }});
    await assert.rejects(()=>fetchRemoteOriginal({request:f.request,handle,signal:ac.signal,stillCurrent:async()=>current,mayCancel:async()=>current}));
    assert.equal(f.calls.filter(x=>x.op==='original_chunk').length,1);
    assert.equal(f.calls.filter(x=>x.op==='original_cancel').length,0); // stale account/closed session cannot send
  }
});
