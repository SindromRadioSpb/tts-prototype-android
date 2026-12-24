'use strict';
// Full chapters of the grammar section. A topic card stays the short version, a chapter explains the whole rule in parts.
// Verb forms come from the inflection dictionary (scripts/premium/grammar-chapter.cjs), the text is authored.
const fs=require('node:fs'),path=require('node:path');
const {full}=require('./hebrewSpelling');
const dir=path.join(__dirname,'..','content','grammar','chapters');
const chapters=new Map((fs.existsSync(dir)?fs.readdirSync(dir):[]).filter(f=>f.endsWith('.json')).map(f=>JSON.parse(fs.readFileSync(path.join(dir,f),'utf8'))).map(c=>[c.id,c]));
const PRONOUN={'1s':['אֲנִי'],'2ms':['אַתָּה'],'2fs':['אַתְּ'],'3ms':['הוּא'],'3fs':['הִיא'],'1p':['אֲנַחְנוּ'],'2mp':['אַתֶּם','אַתֶּן'],'3p':['הֵם','הֵן'],'3mp':['הֵם','הֵן'],
  ms:['אֲנִי','אַתָּה','הוּא'],fs:['אֲנִי','אַתְּ','הִיא'],mp:['אֲנַחְנוּ','אַתֶּם','הֵם'],fp:['אֲנַחְנוּ','אַתֶּן','הֵן']};
// A form may be given with its pronoun. A command has none.
const said=(cell,he)=>/^(IMP|INF|P)-/.test(cell)?[]:(PRONOUN[cell.split('-')[1]]||[]).map(w=>w+' '+he);
function task(c,k){
  if(k.conjugate){const v=c.verbs[k.conjugate.verb];return {...k,verb:k.conjugate.verb,answers:k.conjugate.cells.map(x=>v.cells[x])};}
  if(!k.form)return {...k};
  const [id,cell]=k.form,v=c.verbs[id],{form,...rest}=k;
  const he=v.cells[cell],women=/^(PERF-2mp|P-[23]mp)$/.test(cell)?[he.replace(/ם$/,'ן')]:
    // «Мы», «они» do not tell men from women unless the question says so.
    cell==='AP-mp'&&!/мужчин/.test(k.ask_ru)&&v.cells['AP-fp']?[v.cells['AP-fp'],...said('AP-fp',v.cells['AP-fp'])]:[];
  return {...rest,answer:he,also:[...said(cell,he),...women],verb:id,cell};
}
// Everything of a chapter that has a recording: sentences, table forms, answers in Hebrew with vowel marks.
function texts(c){
  const out=[];
  for(const s of c.parts){
    for(const b of s.body){
      if(b.examples)out.push(...b.examples.map(x=>x.he));
      if(b.forms)out.push(...b.forms.verbs.flatMap(v=>b.forms.rows.map(r=>c.verbs[v].cells[r])));
      if(b.verbs)out.push(...b.verbs.items.map(([v])=>c.verbs[v].word));
    }
    for(const k of s.tasks)out.push(...[k.hear,task(c,k).answer,...(k.sort?k.sort.items.map(x=>x[0]):[]),...(task(c,k).answers||[])].filter(x=>x&&voiced(x)));
  }
  return out;
}
// Single letters and roots are not words to listen to.
const voiced=he=>/[\u05b0-\u05bb]/.test(he)&&!/־/.test(he)&&(he.match(/[א-ת]/g)||[]).length>1;
const spell=he=>{const x=full(he);return x===he?undefined:x;};
module.exports={chapters,texts,task,voiced,spell,full};
