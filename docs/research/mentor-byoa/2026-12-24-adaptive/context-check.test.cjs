'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {align,labelMap,classify,score}=require('./context-check.cjs');
const text='ספר ספר';
const first='סֵפֶר', second='סָפַר';
const hit={marked:first+' '+second,facts:[[0,3,'NOUN','ספר','',first],[4,7,'VERB','ספר','',second]]};
test('different readings of the same spelling keep distinct offsets',()=>{
  assert.deepEqual(align(text,hit).context.map(x=>x.posDicta),['noun','verb']);
  assert.equal(align(text,{...hit,facts:hit.facts.slice(1)}).reason,'size');
  assert.equal(align(text,{...hit,facts:hit.facts.slice().reverse()}).reason,'span');
  assert.equal(align(text,{...hit,facts:hit.facts.map(row=>[...row.slice(0,5),first])}).reason,'span');
  assert.throws(()=>align('מלה מלה',hit));
  assert.equal(align(text,{reason:'token'}).reason,'token');
});
function ud(i,w,p,lemma=w){
  return [i,w,lemma,p,'_','_',0,'root','_','_'].join('\t');
}
test('a split orthographic word is one observation, aligned by position not a search',()=>{
  const source=[ud('1-2','הספר','_','_'),ud(1,'ה','DET'),ud(2,'ספר','NOUN'),ud(3,'ספר','VERB')].join('\n');
  const labels=labelMap(source,'הספר ספר');
  assert.equal(labels.size,2);
  assert.equal(labels.get(0).end,4);
  assert.equal(labels.get(0).expected,'nominal');
  assert.equal(labels.get(5).expected,'verb');
  assert.equal(labelMap(source,'ספר הספר'),null);
  assert.equal(labelMap(source,'הספר ספר ספר'),null);
});
test('changed assignment, group, exact lemma and synthetic marked-known risks remain separate',()=>{
  const ref={expected:'nominal',lemma:'ספר'};
  const count=()=>({match:0,mismatch:0,withheld:0,knownMismatch:0,nominalExact:0,nominalSpellingDiffers:0});
  const p={assigned:true,group:'nominal',lemma:'סֵפֶר',itemKey:'pid:2'};
  const q={assigned:true,group:'verb',lemma:'לספור',itemKey:'pid:3'};
  const counters=count();
  assert.equal(classify(p,ref,counters).outcome,'match');
  assert.equal(counters.nominalExact,1);
  assert.equal(classify({...q,itemKey:'pid:1'},ref,counters).flagged,false);
  const stats={n:0,before:count(),after:count(),changed:0,newMismatches:0,lostMatches:0,addedKnownMismatch:0};
  score(stats,p,q,ref,{});
  assert.equal(stats.addedKnownMismatch,1);
  assert.equal(stats.lostMatches,1);
  assert.equal(stats.newMismatches,1);
  assert.equal(stats.after.knownMismatch,1);
  assert.equal(stats.changed,1);
});
