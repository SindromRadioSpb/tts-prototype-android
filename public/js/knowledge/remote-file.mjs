// Bounded R2 receiver. No file bytes leave memory except after an explicit
// verified save gesture in the UI. This module neither writes nor navigates.
import {sha256Hex} from './remote-crypto.mjs';
import {fileManifest,fileManifestHash,FILE_MAX,FILE_BATCH_MAX,decodeFileBatch,decryptFileFrame} from './remote-file-crypto.mjs';
// A non-persistent, opaque identity proof for another local consumer (native
// viewer) of this same verified Blob. No second 64MiB digest is necessary.
const verifiedBlobs=new WeakMap();
export function hasVerifiedRemoteFile(v){const p=v?.blob&&verifiedBlobs.get(v.blob);return !!p&&p.filename===v.filename&&p.mime===v.mime&&p.totalBytes===v.totalBytes&&p.sha256===v.sha256&&v.blob.size===p.totalBytes;}
export async function receiveRemoteFile({manifest,manifestSha256,transfer,route,pull,ack,stillCurrent,verifyFinal,stillLocal=()=>true,clock=()=>Date.now(),onProgress=()=>{},onWait=async()=>{}}){
  const m=fileManifest(manifest);
  if(typeof verifyFinal!=='function'||m.totalBytes>FILE_MAX||await fileManifestHash(m)!==manifestSha256)throw Error('file-invalid');
  let buffer=null,index=0,batches=0,misses=0,lastProgress=clock();
  const checkLocal=()=>{if(clock()>=m.expiresAt*1000)throw Error('file-expired');if(!stillLocal())throw Error('file-cancelled');};
  const check=async()=>{checkLocal();if(!await stillCurrent())throw Error('file-cancelled');checkLocal();};
  try{
    await check();buffer=new Uint8Array(m.totalBytes);
    while(index<m.count){
      await check();const batch=await pull(index);await check();
      if(batch===null){if(clock()-lastProgress>=45000)throw Error('file-expired');await onWait(Math.min(1000,350+Math.min(misses++,10)*100));continue;}
      misses=0;if(++batches>32||!(batch instanceof Uint8Array))throw Error('file-invalid');
      const parsed=decodeFileBatch(batch,{transferId:m.transferId,phoneId:route.phoneId,sessionId:route.sessionId,generation:route.generation,expectedIndex:index,totalBytes:m.totalBytes,chunkBytes:m.chunkBytes,count:m.count});
      if(parsed.firstIndex!==index||!Array.isArray(parsed.frames)||!parsed.frames.length||parsed.frames.length>FILE_BATCH_MAX||parsed.nextIndex!==index+parsed.frames.length||parsed.nextIndex>m.count)throw Error('file-invalid');
      for(const cipher of parsed.frames){
        checkLocal();const raw=await decryptFileFrame(transfer,index,cipher);const at=index*m.chunkBytes,expected=Math.min(m.chunkBytes,m.totalBytes-at);
        try{checkLocal();if(!(raw instanceof Uint8Array)||raw.length!==expected||at+raw.length>buffer.length)throw Error('file-invalid');buffer.set(raw,at);}finally{raw?.fill?.(0);}
        index++;
      }
      // No final ACK until the complete file has passed exact SHA and size.
      if(index===m.count&&await sha256Hex(buffer)!==m.sha256)throw Error('file-hash');
      await check();await ack(index);await check();lastProgress=clock();onProgress(Math.min(m.totalBytes,index*m.chunkBytes),m.totalBytes);
    }
    if(index!==m.count||buffer.byteLength!==m.totalBytes)throw Error('file-invalid');
    // A buffered final ciphertext batch and its SHA are not current PC consent.
    // Require a fresh encrypted PC authorization after final ACK, before any Blob exists.
    await check();if(await verifyFinal()!==true)throw Error('file-cancelled');await check();
    const blob=new Blob([buffer],{type:'application/octet-stream'});verifiedBlobs.set(blob,Object.freeze({filename:m.filename,mime:m.mime,totalBytes:m.totalBytes,sha256:m.sha256}));return {blob,filename:m.filename,totalBytes:m.totalBytes,sha256:m.sha256};
  }finally{buffer?.fill(0);}
}
