#!/usr/bin/env node
'use strict';
// Fills the verb forms of the grammar chapters from the inflection dictionary.
//   node scripts/premium/grammar-chapter.cjs            rewrites content/grammar/chapters/*.json when a form is missing or changed
//   node scripts/premium/grammar-chapter.cjs draft.cjs  writes the chapter exported by a draft file first
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const root=path.join(__dirname,'../..'),dir=path.join(root,'content/grammar/chapters');
const paradigms=new Map(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(root,'public/data/inflection/pealim-infl-v12.json.gz')))).paradigms.map(p=>[String(p.pealim_id),p]));
// The archaic feminine plural is not taught, and the passive has its own chapter.
const taught=c=>!/^passive-|-2fp$|^IMPF-3fp$/.test(c);
function ids(c){
  const out=new Set();
  for(const s of c.parts){
    for(const b of s.body){b.forms?.verbs.forEach(v=>out.add(v));b.verbs?.items.forEach(([v])=>out.add(v));}
    for(const k of s.tasks){if(k.form)out.add(k.form[0]);if(k.conjugate)out.add(k.conjugate.verb);}
  }
  return [...out].sort((a,b)=>a-b||(a<b?-1:a>b?1:0));
}
function fill(c){
  c.verbs=Object.fromEntries(ids(c).map(id=>{
    // Words that the dictionary does not inflect (prepositions) carry their forms in the chapter itself.
    if(c.own?.[id])return [id,structuredClone(c.own[id])];
    const p=paradigms.get(id);
    if(!p)throw Error('NO_SUCH_VERB '+id);
    const meaning=c.meanings?.[id]||c.parts.flatMap(s=>s.body.flatMap(b=>b.verbs?.items||[])).find(([v])=>v===id)?.[1]||p.meaning;
    return [id,{word:(c.words?.[id]||p.cells['INF-L'].he).normalize('NFC'),meaning_ru:meaning,binyan:p.binyan,cells:Object.fromEntries(Object.entries(p.cells).filter(([k])=>taught(k)).map(([k,v])=>[k,(c.corrections?.[id]?.[k]||v.he).normalize('NFC')]))}];
  }));
  return c;
}
module.exports={ids,fill};
if(require.main===module){
  fs.mkdirSync(dir,{recursive:true});
  const file=c=>path.join(dir,c.id.replace('grammar:hebrew.','')+'.json');
  if(process.argv[2]){const c=require(path.resolve(process.argv[2]));fs.writeFileSync(file(c),JSON.stringify(c));}
  for(const f of fs.readdirSync(dir)){const p=path.join(dir,f);fs.writeFileSync(p,JSON.stringify(fill(JSON.parse(fs.readFileSync(p,'utf8'))),null,1)+'\n');}
}
