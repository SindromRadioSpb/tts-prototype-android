import test from 'node:test';
import assert from 'node:assert/strict';
import {randomBytes} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {sha256Hex} from '../public/js/knowledge/remote-crypto.mjs';
import {ORIGINAL_MAX,ORIGINAL_CHUNK,originalMetadata,decodeOriginalChunk,rasterDimensions,fetchRemoteOriginal} from '../public/js/knowledge/remote-original.mjs';
const id='a'.repeat(32),handle='b'.repeat(32);
function crc32(buf){let c=0xffffffff;for(const v of buf){c^=v;for(let i=0;i<8;i++)c=(c>>>1)^(-(c&1)&0xedb88320);}return (c^0xffffffff)>>>0;}
function chunk(type,data){const name=Buffer.from(type),size=Buffer.alloc(4),crc=Buffer.alloc(4);size.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([name,data])));return Buffer.concat([size,name,data,crc]);}
function png(width=200,height=160){const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=2;const rows=Buffer.alloc((width*3+1)*height);for(let y=0;y<height;y++)randomBytes(width*3).copy(rows,y*(width*3+1)+1);return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);}
async function fixture(bytes=png()) {const meta={transferId:id,mime:'image/png',totalBytes:bytes.length,sha256:await sha256Hex(bytes),chunkBytes:ORIGINAL_CHUNK,count:Math.ceil(bytes.length/ORIGINAL_CHUNK)};const chunks=Array.from({length:meta.count},(_,index)=>({transferId:id,index,base64:bytes.subarray(index*ORIGINAL_CHUNK,(index+1)*ORIGINAL_CHUNK).toString('base64'),final:index===meta.count-1}));return {bytes,meta,chunks};}
function run(f,{mutate,stillCurrent=async()=>true,mayCancel=async()=>true,onProgress=()=>{}}={}){const calls=[];const promise=fetchRemoteOriginal({handle,stillCurrent,mayCancel,onProgress,request:async(op,args)=>{calls.push({op,args});let r;if(op==='original_start')r=f.meta;else if(op==='original_chunk')r=f.chunks[args.index];else return {ok:true,cancelled:true};return mutate?mutate(op,args,structuredClone(r)):structuredClone(r);}});return {calls,promise};}
test('bounded complete raster uses exact sequence, hash and MIME; no Blob before all chunks',async()=>{
 const f=await fixture();assert.ok(f.meta.count>=2);let progress=0;const {calls,promise}=run(f,{onProgress(n,total){assert.ok(n>progress&&n<=total);progress=n;}});const r=await promise;assert.equal(r.blob.type,'image/png');assert.equal(r.blob.size,f.bytes.length);assert.deepEqual(Buffer.from(await r.blob.arrayBuffer()),f.bytes);assert.deepEqual([r.width,r.height],[200,160]);assert.equal(progress,f.bytes.length);assert.deepEqual(calls.map(c=>c.op),['original_start',...f.chunks.map(()=> 'original_chunk')]);
});
test('strict manifest, chunk validation, digest, MIME/magic and pixel cap fail closed',async()=>{
 const f=await fixture(),m=f.meta;for(const bad of [{...m,totalBytes:ORIGINAL_MAX+1},{...m,chunkBytes:ORIGINAL_CHUNK-1},{...m,count:m.count+1},{...m,mime:'image/svg+xml'},{...m,transferId:[id]},{...m,sha256:[m.sha256]},{...m,extra:true}])assert.throws(()=>originalMetadata(bad),/original-invalid/);
 for(const bad of [{...f.chunks[0],index:1},{...f.chunks[0],transferId:'c'.repeat(32)},{...f.chunks[0],final:true},{...f.chunks[0],base64:'AAAA'},{...f.chunks[0],base64:f.chunks[0].base64.replace(/./,'*')},{...f.chunks[0],extra:1}])assert.throws(()=>decodeOriginalChunk(bad,m,0),/original-invalid/);
 const broken={...f,meta:{...f.meta,sha256:'0'.repeat(64)}};const z=run(broken);await assert.rejects(z.promise,/original-invalid/);assert.equal(z.calls.at(-1).op,'original_cancel');
 const wrong=await fixture(Buffer.alloc(100,0x41));await assert.rejects(run(wrong).promise,/original-invalid/);
 const oversized=Buffer.from(f.bytes);oversized.writeUInt32BE(1602,16);assert.throws(()=>rasterDimensions(oversized,'image/png'),/original-invalid/);
 const missingEnd=f.bytes.subarray(0,-12);assert.throws(()=>rasterDimensions(missingEnd,'image/png'),/original-invalid/);
});
test('cancel during an in-flight chunk requests only cancel, hidden/account loss stops further calls',async()=>{
 const f=await fixture();let current=true;const r=run(f,{mutate(op,args,v){if(op==='original_chunk'&&args.index===0)current=false;return v;},stillCurrent:async()=>current});await assert.rejects(r.promise,/original-cancelled/);assert.deepEqual(r.calls.map(x=>x.op),['original_start','original_chunk','original_cancel']);
 current=true;const h=run(f,{mutate(op,args,v){if(op==='original_chunk')current=false;return v;},stillCurrent:async()=>current,mayCancel:async()=>false});await assert.rejects(h.promise,/original-cancelled/);assert.deepEqual(h.calls.map(x=>x.op),['original_start','original_chunk']);
});
