'use strict';
// Independent expert worksheets and fixed, public UD test splits. This module
// never provides annotations to the predictor. Agreement is NOT knowledge.
const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const reader = require('../../../../public/js/reader-morph');
const goldPath = path.resolve(__dirname,'../../../../docs/research/reader-morph-gold/2026-06-25/reader-morph-gold-worksheet.tsv');
const prefixGold = require('../../../../docs/research/epic-proclitic-phase2/2026-07-01/gold-frozen.json').gold;
const { stripNiqqud } = reader;

function category(pos) {
  // Same coarse groups as the project's R1 evaluation. Predicative adjectives,
  // auxiliaries and participles may have different POS conventions in UD.
  switch (String(pos).toLowerCase()) {
    case 'verb': return 'verb';
    case 'noun':case 'adjective':case 'adj':case 'participle':return 'nominal';
    case 'name':case 'propernoun':case 'proper':case 'propn':return 'name';
    case 'numeral':case 'number':case 'num':return 'numeral';
    case '':case 'x':case 'sym':case '_':case 'punct':return null;
    default:return 'function';
  }
}
function ownGold() {
  const rows=fs.readFileSync(goldPath,'utf8').replace(/^\uFEFF/,'').split(/\r?\n/)
    .filter(line=>line&&!line.startsWith('#')).map(line=>line.split('\t'));
  const [fields,...body]=rows;
  assert.equal(fields[14],'gold_pos');
  return body.filter(r=>r[14]&&r[16]!=='skip').map(r=>({
    surface:r[3], vocalized:r[4], expected:category(r[14]), lemma:r[15], stratum:r[13]
  }));
}

// One orthographic unit = one observation. Do not silently compare a whole
// written word against the first clitic. Keep only unambiguous head groups.
function udGold(text){
  const observations=[];
  const dropped={nonHebrewOrCompound:0,unclearHead:0};
  function push(surface,parts){
    if(!/^[א-ת]+$/u.test(surface)){ dropped.nonHebrewOrCompound++;return; }
    const tags=parts.map(p=>category(p[3]));
    const content=parts.filter((p,i)=>tags[i] && tags[i]!=='function');
    if(tags.includes(null)||content.length>1){dropped.unclearHead++;return;}
    const head=content[0]||parts[0];
    observations.push({surface,vocalized:'',expected:category(head[3]),lemma:head[2],
      stratum:parts.length>1?'segmented':'single'});
  }
  for(const sent of text.trim().split(/\r?\n\r?\n/)){
    const rows=sent.split(/\r?\n/).filter(x=>/^\d+(?:-\d+)?\t/.test(x)).map(x=>x.split('\t'));
    for(let i=0;i<rows.length;i++){
      const current=rows[i];assert.equal(current.length,10);
      const [lo,hi]=current[0].split('-').map(Number);
      if(hi===undefined){push(current[1],[current]);continue;}
      assert.ok(hi>lo&&hi-lo<20);
      const components=rows.slice(i+1,i+hi-lo+2);
      assert.equal(components.length,hi-lo+1);
      components.forEach((c,j)=>assert.equal(c[0],String(lo+j)));
      push(current[1],components);i+=components.length;
    }
  }
  return {observations,dropped};
}

function add(t,k,n=1){t[k]=(t[k]||0)+n;}
function tally(row, prediction, stats){
  add(stats,'n');
  if(prediction.route==='name'){
    add(stats,'excludedNames');
    if(row.expected!=='name')add(stats,'nonNamesExcluded');
    return;
  }
  if(!prediction.assigned){add(stats,'abstain');return;}
  add(stats,'assigned');
  if(prediction.group!==row.expected)add(stats,'disagree');
  if(row.expected==='nominal'&&prediction.group==='nominal'&&row.lemma&&row.lemma!=='_'){
    // Strict spelling check only. No equivalence of different citation forms claimed.
    add(stats,'nominalCompared');
    if(stripNiqqud(prediction.lemma)!==stripNiqqud(row.lemma))add(stats,'nominalSpellingDiffers');
  }
}

async function compare(observations,predict){
  const result={baseline:{},guarded:{},byStratum:{},byRoute:{}};
  for(const r of observations){
    const p=await predict(r.surface,r.vocalized);
    const guarded=p.fragile?{route:'uncertain',assigned:false}:p;
    tally(r,p,result.baseline);
    tally(r,guarded,result.guarded);
    const stratum=result.byStratum[r.stratum]??={baseline:{},guarded:{}};
    tally(r,p,stratum.baseline);tally(r,guarded,stratum.guarded);
    tally(r,p,result.byRoute[p.route]??={});
  }
  for(const x of [result.baseline,result.guarded])
    assert.equal(x.n,(x.excludedNames||0)+(x.abstain||0)+(x.assigned||0));
  return result;
}

async function prefixCheck(predict){
  // Only inferred splits are evidence of splitting. A direct whole-token
  // lookup is not a segmentation decision.
  const output={};
  for(const row of prefixGold){
    const pick=await predict(row.surface,row.niqqud);
    const group=output[pick.route]??={};
    add(group,row.has_proclitic?'prefix':'noPrefix');
  }
  return output;
}
module.exports={ownGold,udGold,compare,prefixCheck,category,add};
