'use strict';
// Original reading drills only. The approved ledger belongs to the whole
// release, including every earlier attempt to generate the course.
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const {profileFor}=require('../../public/js/course-speech');
const {computeAssetKey}=require('../../db/premium/ttsAssetKey');
const Voice=require('./practice-voices.cjs');
const root=path.join(__dirname,'../..'),destination=path.join(root,'public/practice');
const source=fs.readFileSync(path.join(root,'content/course/reading-examples-he-ru.json'));
const sha=b=>crypto.createHash('sha256').update(b).digest('hex');
function inventory(data) {
  if(data?.schema!=='practice.readings.1'||!Array.isArray(data.cards))throw Error('BAD_FORMAT');
  const refs={},jobs=new Map(),seen=new Set();
  for(const {id,word,meaning,sound,line,ru,wordVoice,lineVoice} of data.cards) {
    if(!/^[a-z-]{1,24}$/.test(id)||!word||!line||!meaning||!sound||!ru||
        !(' '+line.normalize('NFC')+' ').replace(/[.,!?]/g,' ').includes(' '+word.normalize('NFC')+' ')||
        seen.has(word.normalize('NFC')))throw Error('BAD_CARD');
    seen.add(word.normalize('NFC'));
    for(const [field,text,voice] of [['word',word,wordVoice||'C'],['line',line,lineVoice||'D']]){
      const ref='readings.'+id+'.'+field;
      if(!/^[CD]$/.test(voice)||!/^([א-ת\u0591-\u05c7 .,!?"׳״-]){1,150}$/u.test(text)||!/[א-ת]/u.test(text)||refs[ref])throw Error('BAD_LINE');
      const voiceName='he-IL-Wavenet-'+voice;
      const key=computeAssetKey({text,assetType:'row',ttsProfile:profileFor(voiceName)});
      refs[ref]=key;
      if(!jobs.has(key))jobs.set(key,{ref,key,voiceName,text,chars:Array.from(text).length});
    }
  }
  return {jobs:[...jobs.values()],refs};
}
function readLog(dir,file){
  return fs.readFileSync(path.join(dir,file+'.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
}
function publish(dir,data,{refs}) {
  const receipts=new Map(readLog(dir,'receipts').map(x=>[x.key,x]));
  const {bytes,descriptor}=Voice.makePack(null,{id:'readings',scenes:[]},refs,key=>{
    const item=receipts.get(key),b=fs.readFileSync(path.join(dir,key+'.mp3'));
    if(!item||item.size!==b.length||item.sha256!==sha(b))throw Error('UNVERIFIED_AUDIO');
    return b;
  });
  const file=path.join(destination,'packs',descriptor.sha256+'.bin');
  if(!fs.existsSync(file))fs.writeFileSync(file,bytes,{flag:'wx'});
  if(sha(fs.readFileSync(file))!==descriptor.sha256)throw Error('PACK_MISMATCH');
  const clips=Object.fromEntries(Object.entries(refs).map(([name,key])=>[name,receipts.get(key).sha256]));
  fs.writeFileSync(path.join(destination,'reading-examples.json'),JSON.stringify({
    schema:'practice.he-ru.audio.2',cards:data.cards,clips,packs:{readings:descriptor}
  })+'\n');
  return {published:data.cards.length,bytes:bytes.length,sha:descriptor.sha256};
}
async function main(){
  const [action='inventory',dir,approval]=process.argv.slice(2);
  const data=JSON.parse(source),batch=inventory(data);
  if(!dir){
    if(action!=='inventory')throw Error('RELEASE_ARCHIVE_REQUIRED');
    console.log(Voice.totals(batch.jobs));return;
  }
  if(!path.isAbsolute(dir)||fs.lstatSync(dir).isSymbolicLink())throw Error('BAD_ARCHIVE');
  const log=readLog(dir,'attempts');
  const jobs=batch.jobs.filter(j=>!fs.existsSync(path.join(dir,j.key+'.mp3')));
  if(!log.length)throw Error('MISSING_RELEASE_LEDGER');
  console.log({outstanding:jobs.length,...Voice.reserve(log,jobs)});
  if(action==='inventory')return;
  if(action==='publish'){console.log(publish(dir,data,batch));return;}
  if(action!=='synthesize'||approval!=='--approved'||!process.env.GOOGLE_APPLICATION_CREDENTIALS)throw Error('AUTHORIZATION_REQUIRED');
  const lock=path.join(dir,'active.lock');fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});
  let client;
  try{
    client=new (require('@google-cloud/text-to-speech').TextToSpeechClient)();
    const result=await Voice.synthesize(dir,batch.jobs,source,client);
    console.log(result);if(result.failed)process.exitCode=1;
  }finally{fs.unlinkSync(lock);await client?.close();}
}
if(require.main===module)main().catch(e=>{console.error('Reading audio stopped',/^[A-Z_]+$/.test(e.message)?e.message:'CHECK_INPUT');process.exitCode=1;});
module.exports={inventory};
