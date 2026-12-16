'use strict';

const {readFileSync,openSync,fstatSync,closeSync}=require('node:fs');
const {createHash}=require('node:crypto');

// The single approved generated fixture, not a configurable personal audio
// store. No HTTP input, path lookup, or arbitrary media IDs reach this loader.
const FIXTURE=Object.freeze({
  sha256:'7c2593378fa0f279307d0b5da555c998ef3405e7a2401203a3b1f96b5e1a6c20',
  byte_length:544044,duration_ms:17000,audio_stream_index:0,sample_rate_hz:16000,
  clock:'studio-media-elapsed-ms-v1',
});
function openSyntheticFixture(path){
  if(!path)return null;
  let fd;
  try{
    fd=openSync(path,'r');
    const info=fstatSync(fd);
    if(!info.isFile()||info.size!==FIXTURE.byte_length)throw new Error('FRESH_SYNTHETIC_BYTES');
    const bytes=readFileSync(fd);
    if(bytes.length!==FIXTURE.byte_length||createHash('sha256').update(bytes).digest('hex')!==FIXTURE.sha256)
      throw new Error('FRESH_SYNTHETIC_BYTES');
    // Keep the independently verified bytes in memory. A later replacement
    // at the configured path cannot change what this process serves.
    return Object.freeze({forMedia(media){
      if(!media||Object.keys(FIXTURE).some(k=>media[k]!==FIXTURE[k]))return null;
      return Buffer.from(bytes);
    }});
  }finally{if(fd!==undefined)closeSync(fd);}
}
module.exports={FIXTURE,openSyntheticFixture};
