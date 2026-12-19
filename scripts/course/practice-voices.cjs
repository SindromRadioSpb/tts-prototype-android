'use strict';
// Offline by default. Only "synthesize --approved" talks to Google. The one
// release ledger must be preserved across pilot, final and repair runs.
// MP3s are operator-generated assets for the authored public course only.
const fs=require('node:fs');
const path=require('node:path');
const crypto=require('node:crypto');
const {computeAssetKey}=require('../../db/premium/ttsAssetKey');
const {profileFor}=require('../../public/js/course-speech');
const root=path.resolve(__dirname,'../../public/practice');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const MAX_CHARS=50000;
const PRICE_MICRO_USD=4; // he-IL-Wavenet only, checked on 2026-12-19
function inventory(course) {
  if(course.schema!=='practice.he-ru.1')throw Error('SCHEMA');
  const jobs=new Map(),refs={};
  function add(ref,text,voice) {
    if(!/^[CD]$/.test(voice) || !/^[\u0591-\u05f4 .,!?\-–…״׳]+$/u.test(text) ||
       !/[א-ת]/u.test(text) || text.length>180 || refs[ref]) throw Error('BAD_LINE '+ref);
    const voiceName='he-IL-Wavenet-'+voice;
    const key=computeAssetKey({assetType:'row',ttsProfile:profileFor(voiceName),text});
    const prev=jobs.get(key);
    if (prev && (prev.text!==text || prev.voiceName!==voiceName)) throw Error('KEY_COLLISION');
    refs[ref]=key;
    if (!prev) jobs.set(key,{key,voiceName,text,chars:Array.from(text).length,ref});
  }
  for (const l of course.lessons) {
    add(l.id+'.word',l.word,'C');
    l.scenes.forEach((s,i)=>{
      const ref=l.id+'.'+i;
      add(ref+'.line',s.line.he,s.voice);
      add(ref+'.prompt',s.prompt.he,'C');
      add(ref+'.example',s.example.he,'D');
    });
  }
  for (const [id,turn] of Object.entries(course.follow)) {
    add(id+'.question',turn.he,'C');
    turn.choices.forEach((x,i)=>{
      add(id+'.'+i+'.say',x.he,'D');
      add(id+'.'+i+'.end',x.end.he,'C');
    });
  }
  return {jobs:Array.from(jobs.values()),refs};
}

const read=file=>JSON.parse(fs.readFileSync(file,'utf8'));
const digest=(dir,key)=>hash(fs.readFileSync(path.join(dir,key+'.mp3')));
function totals(log) {
  if(!Array.isArray(log) || log.some(x=>!Number.isInteger(x.chars)||x.chars<1||x.chars>180 ||
      !/^[0-9a-f]{64}$/.test(x.key) || !/^he-IL-Wavenet-[CD]$/.test(x.voiceName))) throw Error('BAD_LEDGER');
  const chars=log.reduce((a,j)=>a+j.chars,0);
  return {attempts:log.length,chars,ceilingUSD:chars*PRICE_MICRO_USD/1e6};
}
function reserve(prev,next) {
  const usage=totals([...prev,...next]);
  if (usage.chars>MAX_CHARS) throw Error('STOP_BUDGET');
  return usage;
}

async function synthesize(dir,jobs,source,provider) {
  const ledger=path.join(dir,'attempts.jsonl');
  const log=fs.existsSync(ledger)?fs.readFileSync(ledger,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
  const pending=jobs.filter(job=>!fs.existsSync(path.join(dir,job.key+'.mp3')));
  reserve(log,pending);
  let completed=0,failed=0;
  fs.writeFileSync(path.join(dir,'course-'+hash(source).slice(0,16)+'.json'),source,{mode:0o600});
  async function next() {
    while (pending.length && !failed) {
      const job=pending.shift();
      const {key,voiceName,chars,ref}=job;
      const attempt={key,voiceName,chars,ref,at:new Date().toISOString()};
      reserve(log,[attempt]);
      fs.appendFileSync(ledger,JSON.stringify(attempt)+'\n',{encoding:'utf8',mode:0o600,flush:true});
      log.push(attempt);
      let bytes;
      try {
        const [answer]=await provider.synthesizeSpeech({
          input:{text:job.text},voice:{languageCode:'he-IL',name:voiceName},
          audioConfig:{audioEncoding:'MP3',sampleRateHertz:24000,speakingRate:1,pitch:0}
        },{retry:null,timeout:25000});
        bytes=Buffer.from(answer.audioContent || [],'base64');
        if(bytes.length<1024)throw Error('BAD_AUDIO');
      } catch(e) {
        failed++;
        console.error('SYNTHESIS_FAILED',ref,Number.isInteger(e.code)?e.code:'no code');
        continue;
      }
      fs.writeFileSync(path.join(dir,key+'.mp3'),bytes,{flag:'wx',mode:0o600});
      const receipt={...attempt,size:bytes.length,sha256:hash(bytes)};
      fs.appendFileSync(path.join(dir,'receipts.jsonl'),JSON.stringify(receipt)+'\n',{mode:0o600,flush:true});
      if (++completed%25===0) console.log('completed',completed,'pending',pending.length);
    }
  }
  await Promise.all([next(),next()]);
  return {completed,failed,remaining:pending.length,...totals(log)};
}
function makePack(course, lesson, refs, readBuffer) {
  const files=[], used=new Map(), entries={};
  const prefixes=[lesson.id, ...lesson.scenes.map(s=>s.follow)];
  let offset=0;
  for(const [ref,key] of Object.entries(refs)) {
    if (!prefixes.includes(ref.split('.')[0])) continue;
    if (!used.has(key)) {
      const audio=readBuffer(key);
      used.set(key,[offset,audio.length]);
      files.push(audio);offset+=audio.length;
    }
    entries[ref]=used.get(key);
  }
  const bytes=Buffer.concat(files);
  return {bytes,descriptor:{sha256:hash(bytes),length:bytes.length,entries}};
}
function copyClips(course,{jobs,refs},dir) {
  const receipts=fs.readFileSync(path.join(dir,'receipts.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
  const checked=new Map(receipts.map(entry=>[entry.key,entry.sha256]));
  const out=path.join(root,'packs'),packs={};
  const clips={};
  for(const {key} of jobs) {
    if(!checked.has(key)||digest(dir,key)!==checked.get(key)) throw Error('UNVERIFIED_AUDIO '+key);
  }
  fs.mkdirSync(out,{recursive:true});
  for (const lesson of course.lessons) {
    const {bytes,descriptor}=makePack(course,lesson,refs,key=>fs.readFileSync(path.join(dir,key+'.mp3')));
    const file=path.join(out,descriptor.sha256+'.bin');
    if (!fs.existsSync(file)) fs.writeFileSync(file,bytes,{flag:'wx'});
    if(hash(fs.readFileSync(file))!==descriptor.sha256)throw Error('MISMATCH');
    packs[lesson.id]=descriptor;
  }
  for(const [ref,key] of Object.entries(refs)) clips[ref]=checked.get(key);
  fs.writeFileSync(path.join(root,'clips.json'),JSON.stringify({schema:'practice.he-ru.audio.2',clips,packs})+'\n');
  return Object.keys(clips).length;
}
async function run() {
  const [action='inventory',folder,...flags]=process.argv.slice(2);
  const source=fs.readFileSync(path.join(root,'course.json'));
  const all=inventory(JSON.parse(source)), jobs=all.jobs;
  if(action==='inventory'){console.log({clips:Object.keys(all.refs).length,...totals(jobs)});return;}
  if(action==='sheet') {
    const {clips}=read(path.join(root,'clips.json'));
    process.stdout.write(JSON.stringify(jobs.map(({ref,text,voiceName})=>({ref,text,voiceName,sha256:clips[ref]}))));
    return;
  }
  if(!folder || !path.isAbsolute(folder) || !fs.lstatSync(folder).isDirectory() ||
     fs.lstatSync(folder).isSymbolicLink()) throw Error('ARCHIVE_REQUIRED');
  if(action==='publish') {console.log({published:copyClips(JSON.parse(source),all,folder)});return;}
  if(action!=='synthesize'||!flags.includes('--approved')|| !process.env.GOOGLE_APPLICATION_CREDENTIALS)
    throw Error('APPROVAL_AND_CREDENTIALS_REQUIRED');
  const selection=flags.includes('--pilot')?jobs.filter(x=>/^without\.0\./.test(x.ref) || x.ref==='without.word'):jobs;
  const lock=path.join(folder,'active.lock');
  fs.writeFileSync(lock,String(process.pid),{flag:'wx',mode:0o600});
  let client;
  try{
    client=new (require('@google-cloud/text-to-speech').TextToSpeechClient)();
    const result=await synthesize(folder,selection,source,client);
    console.log(result);
    if(result.failed)process.exitCode=1;
  } finally {
    fs.unlinkSync(lock);
    await client?.close();
  }
}
module.exports={inventory,totals,reserve,synthesize,makePack};
if (require.main===module)run().catch(e=>{
  console.error('Practice audio stopped',/^[A-Z_]+$/.test(e.message)?e.message:'CHECK_INPUT');
  process.exitCode=1;
});
