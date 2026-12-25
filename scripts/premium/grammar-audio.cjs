#!/usr/bin/env node
'use strict';
// Records the sentences and forms of the grammar pages (Google Cloud TTS, WaveNet, input with vowel marks).
//   node scripts/premium/grammar-audio.cjs            what is missing or no longer used
//   GOOGLE_APPLICATION_CREDENTIALS=… node scripts/premium/grammar-audio.cjs --bake
// Only the authored public text of content/grammar and content/life-program is sent. Existing files are never recorded twice.
const fs=require('node:fs');
const path=require('node:path');
const A=require('../../assistant/grammarAudio');
const {map}=require('../../assistant/mentorLessons');
const Chapters=require('../../assistant/grammarChapters');
const Life=require('../../assistant/lifeProgram');
const MAX_CHARS=20000;
async function main(){
  const texts=A.texts(map.topics,[...[...Chapters.chapters.values()].flatMap(Chapters.texts),...Life.texts()]),wanted=new Map(texts.map(s=>[A.file(s),A.spoken(s)]));
  fs.mkdirSync(A.dir,{recursive:true});
  const have=new Set(fs.readdirSync(A.dir));
  const missing=[...wanted].filter(([f])=>!have.has(f)),unused=[...have].filter(f=>!wanted.has(f));
  const chars=missing.reduce((n,[,s])=>n+[...s].length,0);
  console.log({texts:texts.length,missing:missing.length,chars,unused});
  if(!process.argv.includes('--bake')||!missing.length)return;
  if(chars>MAX_CHARS)throw Error('TOO_MANY_CHARACTERS '+chars);
  const {TextToSpeechClient}=require('@google-cloud/text-to-speech');
  const client=new TextToSpeechClient();
  let done=0;
  const worker=async()=>{
    for(let job;(job=missing.shift());){
      const [file,text]=job;
      const [r]=await client.synthesizeSpeech({input:{text},voice:{languageCode:'he-IL',name:A.VOICE},
        audioConfig:{audioEncoding:'MP3',sampleRateHertz:24000,speakingRate:0.9}});
      if(!r.audioContent||r.audioContent.length<1000)throw Error('EMPTY_AUDIO '+text);
      fs.writeFileSync(path.join(A.dir,file),r.audioContent);done++;
    }
  };
  await Promise.all([1,2,3,4,5,6].map(worker));
  console.log('recorded',done);
}
main().catch(e=>{console.error(e.code||'',String(e.message).slice(0,300));process.exit(1);});
