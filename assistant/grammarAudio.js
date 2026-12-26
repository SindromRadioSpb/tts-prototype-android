'use strict';
// Recordings of the grammar pages. A file name is made from the voice and the exact text,
// so a changed sentence never plays an old recording: it has none until it is recorded again.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const VOICE='he-IL-Wavenet-C';
// Two people in a dialogue are heard as two people.
const VOICES={f:VOICE,m:'he-IL-Wavenet-D'};
const dir=path.join(__dirname,'..','public','data','grammar');
const clean=s=>String(s).normalize('NFC').trim();
const speakable=s=>/^[\u0591-\u05f4 .,!?\-–—…״׳]+$/u.test(clean(s))&&/[א-ת]/u.test(s);
// The voice reads כָּל as «kal». With a holam it says «kol». The page keeps the usual spelling.
const spoken=s=>clean(s).replace(/כ(\u05bc?)\u05b8(\u05bc?)ל(?![\u05b0-\u05bc\u05c7א-ת])/gu,'כ\u05b9$1$2ל').normalize('NFC');
const named=s=>'he-v1-'+createHash('sha256').update(s).digest('hex').slice(0,24)+'.mp3';
const file=(s,voice='f')=>named((VOICES[voice]||VOICE)+'\n'+spoken(s));
// A whole dialogue in one recording, made of the recordings of its lines.
const dialogueFile=lines=>named(['dialogue',...lines.map(x=>file(x.he,x.voice))].join('\n'));
// Everything a grammar page can say aloud.
function texts(topics,chapters=[]){
  const all=new Set(chapters.filter(speakable).map(clean));
  for(const t of topics)for(const s of [...t.examples.map(x=>x.he),...t.tasks.map(x=>x.answer),...t.forms.flatMap(f=>Object.values(f.cells))])if(speakable(s))all.add(clean(s));
  return [...all];
}
const recorded=new Set(fs.existsSync(dir)?fs.readdirSync(dir):[]);
const at=f=>recorded.has(f)?'/data/grammar/'+f:null;
const url=(s,voice)=>speakable(s)?at(file(s,voice)):null;
const dialogueUrl=lines=>at(dialogueFile(lines));
module.exports={VOICE,VOICES,dir,file,dialogueFile,spoken,texts,url,dialogueUrl};
