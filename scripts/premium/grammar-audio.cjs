#!/usr/bin/env node
'use strict';
// Records the sentences and forms of the grammar pages (Google Cloud TTS, WaveNet, input with vowel marks).
//   node scripts/premium/grammar-audio.cjs            what is missing or no longer used
//   GOOGLE_APPLICATION_CREDENTIALS=… node scripts/premium/grammar-audio.cjs --bake
// Only the authored public text of content/grammar, content/life-program and content/mentor-lessons is sent. Existing files are never recorded twice.
// A dialogue of a lesson has two voices. Its lines are recorded one by one and then joined with ffmpeg.
const fs=require('node:fs');
const path=require('node:path');
const {execFileSync}=require('node:child_process');
const A=require('../../assistant/grammarAudio');
const {map,recordings,dialogues}=require('../../assistant/mentorLessons');
const Chapters=require('../../assistant/grammarChapters');
const Life=require('../../assistant/lifeProgram');
const MAX_CHARS=20000;
async function main(){
  const texts=A.texts(map.topics,[...[...Chapters.chapters.values()].flatMap(Chapters.texts),...Life.texts()]),wanted=new Map([...texts.map(s=>[A.file(s),{text:A.spoken(s),voice:A.VOICE}]),
    ...recordings().map(x=>[A.file(x.he,x.voice),{text:A.spoken(x.he),voice:A.VOICES[x.voice]}])]);
  const joined=new Map(dialogues().map(list=>[A.dialogueFile(list),list.map(x=>A.file(x.he,x.voice))]));
  fs.mkdirSync(A.dir,{recursive:true});
  const have=new Set(fs.readdirSync(A.dir));
  const missing=[...wanted].filter(([f])=>!have.has(f)),unused=[...have].filter(f=>!wanted.has(f)&&!joined.has(f)),join=()=>[...joined].filter(([f])=>!fs.existsSync(path.join(A.dir,f)));
  const chars=missing.reduce((n,[,s])=>n+[...s.text].length,0);
  console.log({texts:texts.length,missing:missing.length,dialogues:join().length,chars,unused});
  if(!process.argv.includes('--bake')||!(missing.length||join().length))return;
  if(chars>MAX_CHARS)throw Error('TOO_MANY_CHARACTERS '+chars);
  const {TextToSpeechClient}=require('@google-cloud/text-to-speech');
  const client=new TextToSpeechClient();
  let done=0;
  const worker=async()=>{
    for(let job;(job=missing.shift());){
      const [file,{text,voice}]=job;
      const [r]=await client.synthesizeSpeech({input:{text},voice:{languageCode:'he-IL',name:voice},
        audioConfig:{audioEncoding:'MP3',sampleRateHertz:24000,speakingRate:0.9}});
      if(!r.audioContent||r.audioContent.length<1000)throw Error('EMPTY_AUDIO '+text);
      fs.writeFileSync(path.join(A.dir,file),r.audioContent);done++;
    }
  };
  await Promise.all([1,2,3,4,5,6].map(worker));
  for(const [file,parts] of join()){
    // Half a second between the lines, as people talk.
    const n=parts.length,pads=parts.map((_,i)=>`[${i}:a]apad=pad_dur=0.5[a${i}]`).join(';');
    execFileSync('ffmpeg',['-v','error','-y',...parts.flatMap(f=>['-i',path.join(A.dir,f)]),'-filter_complex',pads+';'+parts.map((_,i)=>`[a${i}]`).join('')+`concat=n=${n}:v=0:a=1`,
      '-ar','24000','-ac','1','-b:a','48k','-map_metadata','-1','-f','mp3',path.join(A.dir,file)]);
    done++;
  }
  console.log('recorded',done);
}
main().catch(e=>{console.error(e.code||'',String(e.message).slice(0,300));process.exit(1);});
