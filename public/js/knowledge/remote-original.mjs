// R1c: a single, bounded raster, never a remote file or URL. Verify every
// encrypted chunk before creating a Blob, and wipe the assembly buffer.
import { sha256Hex } from './remote-crypto.mjs';
export const ORIGINAL_MAX=2*1024*1024,ORIGINAL_CHUNK=72*1024;
const TRANSFER=/^[A-Za-z0-9_-]{32}$/, SHA=/^[a-f0-9]{64}$/;
const fail=()=>{throw Error('original-invalid');};
const exact=(v,keys)=>v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&keys.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>keys.includes(k)||k==='ok'&&v.ok===true);
const transferOk=v=>typeof v==='string'&&TRANSFER.test(v);
const dimensionsOk=(w,h)=>Number.isSafeInteger(w)&&Number.isSafeInteger(h)&&w>0&&h>0&&w<=1601&&h<=1601&&w*h<=1601*1601;
export function originalMetadata(v){
  if(!exact(v,['transferId','mime','totalBytes','sha256','chunkBytes','count'])||!transferOk(v.transferId)||!['image/png','image/jpeg'].includes(v.mime)||typeof v.sha256!=='string'||!SHA.test(v.sha256)||!Number.isSafeInteger(v.totalBytes)||v.totalBytes<8||v.totalBytes>ORIGINAL_MAX||v.chunkBytes!==ORIGINAL_CHUNK||!Number.isSafeInteger(v.count)||v.count!==Math.ceil(v.totalBytes/v.chunkBytes))fail();
  return {transferId:v.transferId,mime:v.mime,totalBytes:v.totalBytes,sha256:v.sha256,chunkBytes:v.chunkBytes,count:v.count};
}
export function decodeOriginalChunk(v,meta,index){
  const bytes=Math.min(meta.chunkBytes,meta.totalBytes-index*meta.chunkBytes);
  if(!Number.isSafeInteger(index)||index<0||index>=meta.count||!exact(v,['transferId','index','base64','final'])||v.transferId!==meta.transferId||v.index!==index||v.final!==(index===meta.count-1)||typeof v.base64!=='string'||v.base64.length!==4*Math.ceil(bytes/3)||!/^[A-Za-z0-9+/]+={0,2}$/.test(v.base64))fail();
  let decoded;try{const raw=atob(v.base64);if(raw.length!==bytes||btoa(raw)!==v.base64)fail();decoded=Uint8Array.from(raw,c=>c.charCodeAt(0));}catch{fail();}
  return decoded;
}
export function rasterDimensions(bytes,mime){
  const n=bytes.length;let w,h;
  if(mime==='image/png'){
    if(n<33||![137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v)||bytes[8]!==0||bytes[9]!==0||bytes[10]!==0||bytes[11]!==13||String.fromCharCode(...bytes.subarray(12,16))!=='IHDR')fail();
    const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);w=view.getUint32(16);h=view.getUint32(20);
    let at=8,idat=false,ended=false;
    while(at+12<=n){const length=view.getUint32(at),type=String.fromCharCode(...bytes.subarray(at+4,at+8));if(length>n-at-12||!(/^[A-Za-z]{4}$/.test(type)))fail();
      if(type==='IHDR'&&at!==8||['acTL','fcTL','fdAT'].includes(type))fail();if(type==='IDAT')idat=true;
      at+=12+length;if(type==='IEND'){if(length!==0||at!==n||!idat)fail();ended=true;break;}}
    if(!ended)fail();
  }else if(mime==='image/jpeg'){
    if(n<12||bytes[0]!==0xff||bytes[1]!==0xd8||bytes[n-2]!==0xff||bytes[n-1]!==0xd9)fail();
    let i=2;
    while(i+4<n){
      if(bytes[i++]!==0xff)fail();while(i<n&&bytes[i]===0xff)i++;
      const marker=bytes[i++];if(marker===0xda||marker===0xd9)break;
      if(marker===0x01||marker>=0xd0&&marker<=0xd7)continue;
      if(i+2>n)fail();const length=(bytes[i]<<8)|bytes[i+1];if(length<2||i+length>n)fail();
      if([0xc0,0xc1,0xc2,0xc3,0xc5,0xc6,0xc7,0xc9,0xca,0xcb,0xcd,0xce,0xcf].includes(marker)){
        if(length<8)fail();h=(bytes[i+3]<<8)|bytes[i+4];w=(bytes[i+5]<<8)|bytes[i+6];break;
      }
      i+=length;
    }
  }else fail();
  if(!dimensionsOk(w,h))fail();return {width:w,height:h};
}
export async function fetchRemoteOriginal({request,handle,signal,stillCurrent,mayCancel,onProgress=()=>{}}){
  let transferId='',assembled,done=false,deadline=Infinity;
  const check=async()=>{if(signal?.aborted||!await stillCurrent())throw Error('original-cancelled');};
  try{
    await check();const start=await request('original_start',{handle},{signal});
    if(transferOk(start?.transferId))transferId=start.transferId;
    await check();const meta=originalMetadata(start);deadline=Date.now()+120000;assembled=new Uint8Array(meta.totalBytes);
    for(let i=0;i<meta.count;i++){
      await check();if(Date.now()>=deadline)throw Error('original-unavailable');const chunk=await request('original_chunk',{transferId:meta.transferId,index:i},{signal});await check();if(Date.now()>=deadline)throw Error('original-unavailable');
      const decoded=decodeOriginalChunk(chunk,meta,i);assembled.set(decoded,i*meta.chunkBytes);decoded.fill(0);onProgress(Math.min(meta.totalBytes,(i+1)*meta.chunkBytes),meta.totalBytes);
    }
    if(await sha256Hex(assembled)!==meta.sha256)fail();const dimensions=rasterDimensions(assembled,meta.mime);await check();
    done=true;return {blob:new Blob([assembled],{type:meta.mime}),...dimensions};
  }finally{
    assembled?.fill(0);
    // On page change or explicit cancel, finish the in-flight encrypted reply
    // then cancel the transfer; on hide/account change the session is closed.
    if(!done&&transferId&&!signal?.aborted&&await mayCancel())try{await request('original_cancel',{transferId},{signal});}catch{}
  }
}
