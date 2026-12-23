'use strict';
// Reproduce from the linked README. No external service, no real learner.
// Labels enter after preparing both prediction paths. Compare only exact offsets.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const R=require('../../../../public/js/reader-morph');
const L=require('../../../../assistant/adaptiveLexicon');
const E=require('../../../../assistant/adaptiveEvidence');
const {predictor,synthetic}=require('../2026-12-23-adaptive/benchmark.cjs');
const {category,udGold}=require('../2026-12-23-adaptive/reference.cjs');
const {interval}=require('../../../../scripts/premium/adaptive-mentor-eval.cjs');
const here=path.resolve(__dirname,'../../../../.tmp/mentor/adaptive');
const digest=b=>createHash('sha256').update(b).digest('hex');
const modelSha=digest(fs.readFileSync(path.join(__dirname,'model-pins.json'),'utf8').replace(/\r/g,''));
const clean=s=>s.replace(/[\u05b0-\u05bd\u05c1\u05c2\u05c7]/gu,'');
const POS={VERB:'verb',NOUN:'noun',ADJ:'adjective',NUM:'numeral',PROPN:'propernoun',ADP:'preposition',
  ADV:'adverb',PRON:'pronoun',CCONJ:'conjunction',SCONJ:'conjunction',PART:'particle'};
const profile=E.prepare(synthetic());
const was=predictor(),cache=new Map();
const known=key=>key&&E.state(profile,key)==='markedKnown';
const zeros=()=>({match:0,mismatch:0,withheld:0,knownMismatch:0,nominalExact:0,nominalSpellingDiffers:0});
const empty=()=>({newNameMismatches:0,n:0,before:zeros(),after:zeros(),newMatches:0,newMismatches:0,lostMatches:0,
  removedMismatches:0,changed:0,context:0,split:0,addedKnownMismatch:0,removedKnownMismatch:0});
function classify(x,ref,counts){
  const outcome=!x.assigned?'withheld':x.group===ref.expected?'match':'mismatch';
  counts[outcome]++;
  if(outcome==='match'&&ref.expected==='nominal'){
    const equal=R.stripNiqqud(x.lemma)===R.stripNiqqud(ref.lemma);
    counts[equal?'nominalExact':'nominalSpellingDiffers']++;
  }
  const flagged=!!(outcome==='mismatch'&&known(x.itemKey));
  if(flagged)counts.knownMismatch++;
  return {outcome,flagged};
}
function score(stats,before,after,label,hit){
  stats.n++;
  const p=classify(before,label,stats.before),q=classify(after,label,stats.after);
  if((before.assigned&&before.itemKey||null)!==(after.assigned&&after.itemKey||null))stats.changed++;
  if(p.outcome!=='match'&&q.outcome==='match')stats.newMatches++;
  if(p.outcome!=='mismatch'&&q.outcome==='mismatch'){
    stats.newMismatches++;
    if(label.expected==='name')stats.newNameMismatches++;
  }
  if(q.outcome!=='match'&&p.outcome==='match')stats.lostMatches++;
  if(q.outcome!=='mismatch'&&p.outcome==='mismatch')stats.removedMismatches++;
  if(!p.flagged&&q.flagged)stats.addedKnownMismatch++;
  if(p.flagged&&!q.flagged)stats.removedKnownMismatch++;
  if(hit.context)stats.context++;
  if(hit.split)stats.split++;
}
function labelMap(row,text){
  // Walk whole UD spelling units. Never substitute a component or a later duplicate.
  const lines=row.split(/\r?\n/).filter(line=>/^\d+(?:-\d+)?\t/.test(line));
  let j=0;
  const result=new Map();
  for(let i=0;i<lines.length;i++){
    const [id,form]=lines[i].split('\t'), [a,b]=id.split('-').map(Number);
    const n=b?b-a+2:1;
    const label=udGold(lines.slice(i,i+n).join('\n')).observations[0];
    while(/\s/.test(text[j]||''))j++;
    const surface=clean(form);
    if(!surface||text.slice(j,j+surface.length)!==surface)return null;
    if(label)result.set(j,{...label,end:j+surface.length});
    j+=surface.length;i+=n-1;
  }
  return text.slice(j).trim()?null:result;
}
function align(text,prediction){
  if(prediction.reason)return {reason:prediction.reason};
  const {facts,marked}=prediction;
  assert.equal(clean(marked),text);
  // Python offsets count code points. Reject non-BMP rows instead of shifting positions.
  if([...text].length!==text.length)return {reason:'offset'};
  const spans=R.tokenize(text).filter(t=>t.isWord);
  const pairs=R.alignSurfaceNiqqud(text,marked);
  if(!pairs.length||facts.length!==pairs.length||pairs.length!==spans.length)return {reason:'size'};
  const tokens=[];
  for(const [i,[start,end,tag,lemma,prefix,niqqud]] of facts.entries()){
    const span=spans[i],word=text.slice(start,end);
    if(span.start!==start||span.end!==end||word!==clean(niqqud)||niqqud!==pairs[i].niqqud)
      return {reason:'span'};
    tokens.push({word,lemma,prefix,niqqud,posDicta:POS[tag]||'other'});
  }
  const context=L.contextByOffset(pairs,tokens);
  return context.length===pairs.length?{pairs,context,spans}:{reason:'context'};
}
async function predictions(terms,ctx,pointed){
  const results=[];
  for(const [i,t] of terms.entries()){
    const reading=pointed?t.niqqud:'';
    const old=await was(t.surface,reading);
    const hit=await L.identify({surface:t.surface,niqqud:reading},ctx[i],cache,profile);
    const current={assigned:!!hit.item,itemKey:hit.item?.item_key,group:category(hit.item?.pos),lemma:hit.item?.lemma};
    results.push({old,hit,current});
  }
  return results;
}
function finish(stat,docs){
  const delta=(b,k)=>b.after[k]-b.before[k];
  for(const g of [stat.before,stat.after])assert.equal(g.match+g.mismatch+g.withheld,stat.n);
  assert.equal(delta(stat,'mismatch'),stat.newMismatches-stat.removedMismatches);
  assert.equal(delta(stat,'match'),stat.newMatches-stat.lostMatches);
  assert.equal(delta(stat,'knownMismatch'),stat.addedKnownMismatch-stat.removedKnownMismatch);
  const ranges={};
  for(const k of ['match','mismatch','knownMismatch'])
    ranges[k]=interval(docs,b=>delta(b,k),b=>b.n);
  return {...stat,deltaPp95ByDocument:ranges};
}

function rowText(sentence){return clean(sentence.match(/^# text = (.+)$/m)[1]);}
function docId(sentence){return sentence.match(/^# sent_id = (.+)$/m)[1].replace(/-\d+$/,'');}
function previousDocs(domain){
  const s=fs.readFileSync(path.join(here,'he_'+domain.toLowerCase()+'-ud-test.conllu'));
  assert.equal(digest(s),require('./ud-pins.json').test[domain]);
  const input=s.toString('utf8').trim().split(/\r?\n\r?\n/);
  return {docs:new Set(input.map(docId)),texts:new Set(input.map(rowText))};
}
async function dataset(domain,split,sha){
  const raw=fs.readFileSync(path.join(here,'he_'+domain.toLowerCase()+'-ud-'+split+'.conllu'));
  assert.equal(digest(raw),sha);
  const data=fs.readFileSync(path.join(here,'lp-parse-'+domain+'-'+split+'.json'));
  const parsed=JSON.parse(data);
  assert.equal(parsed.models,modelSha);
  assert.equal(parsed.source,sha);
  const file=raw.toString('utf8'), sentences=file.trim().split(/\r?\n\r?\n/);
  assert.equal(sentences.length,parsed.rows.length);
  const stat={source:sha,parseHash:digest(data),sentences:sentences.length,eligible:udGold(file).observations.length,
    excluded:{},alignedSentences:0,comparable:0,documents:0};
  const blocked=split==='dev'?previousDocs(domain):null;
  const documents=new Map(),overall=[empty(),empty()];
  function reject(k){stat.excluded[k]=(stat.excluded[k]||0)+1;}
  for(const [i,sentence] of sentences.entries()){
    const text=rowText(sentence),doc=docId(sentence);
    if(blocked?.texts.has(text)||blocked?.docs.has(doc)){reject('overlap');continue;}
    const row=align(text,parsed.rows[i]);
    if(row.reason){reject(row.reason);continue;}
    const answers=[await predictions(row.pairs,row.context,false),await predictions(row.pairs,row.context,true)];
    const labels=labelMap(sentence,text);
    if(!labels){reject('orthography');continue;}
    const positions=row.spans.map((span,j)=>({span,j,label:labels.get(span.start)}))
      .filter(({label,span})=>label&&label.end===span.end&&label.surface===span.text);
    if(!positions.length){reject('noLabels');continue;}
    stat.alignedSentences++;
    if(!documents.has(doc))documents.set(doc,[empty(),empty()]);
    for(const {label,j} of positions){
      stat.comparable++;
      for(let k=0;k<answers.length;k++){
        const {old,hit,current}=answers[k][j];
        for(const group of [overall,documents.get(doc)])score(group[k],old,current,label,hit);
      }
    }
  }
  stat.documents=documents.size;
  assert.equal(stat.alignedSentences+Object.values(stat.excluded).reduce((a,b)=>a+b,0),stat.sentences);
  assert.ok(stat.comparable>0&&stat.comparable<=stat.eligible&&stat.documents>1,'Alignment lost');
  for(const [k,mode] of ['originalText','samePredictedVowels'].entries()){
    assert.equal(overall[k].n,stat.comparable);
    stat[mode]=finish(overall[k],[...documents.values()].map(d=>d[k]));
  }
  return stat;
}
async function download(){
  fs.mkdirSync(here,{recursive:true});
  for(const [split,domains] of Object.entries(require('./ud-pins.json'))){
    for(const [domain,sha] of Object.entries(domains)){
      assert.match(domain,/^IAHLT(wiki|knesset)$/);assert.match(split,/^(test|dev)$/);
      const name='he_'+domain.toLowerCase()+'-ud-'+split+'.conllu',target=path.join(here,name);
      if(fs.existsSync(target)){assert.equal(digest(fs.readFileSync(target)),sha);continue;}
      const base='https://raw.githubusercontent.com/UniversalDependencies/UD_Hebrew-'+domain+'/r2.17/';
      const response=await fetch(base+name,{redirect:'error',signal:AbortSignal.timeout(20000)});
      assert.equal(response.status,200);
      const data=Buffer.from(await response.arrayBuffer());
      assert.equal(digest(data),sha);
      fs.writeFileSync(target,data,{flag:'wx'});
    }
  }
}
async function main(){
  if(process.argv.includes('--fetch-ud'))return download();
  const split=process.argv.includes('--dev')?'dev':'test';
  const inputs=require('./ud-pins.json')[split];
  const result={split,models:modelSha};
  for(const [key,sha] of Object.entries(inputs))result[key]=await dataset(key,split,sha);
  if(process.argv.includes('--verify')){
    const expected=require('./comparison-1101.json')[split==='dev'?'heldOut':'inspection'];
    assert.deepEqual(result,expected,'Inputs or outputs differ from the 3.11.1101 comparison');
    for(const key of Object.keys(inputs)){
      for(const mode of ['originalText','samePredictedVowels']){
        const x=result[key][mode];
        assert.ok(x.after.match>x.before.match&&x.after.knownMismatch<=x.before.knownMismatch);
      }
    }
    console.log('PASS contexts, matched counts, misses, synthetic risk and bootstrap ranges',split);
    return;
  }
  console.log(JSON.stringify(result,null,2));
}
if(require.main===module) main().catch(e=>{console.error(e);process.exitCode=1;});
module.exports={classify,score,align,labelMap,dataset};
