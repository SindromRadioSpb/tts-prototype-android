'use strict';
// Aggregates only. No live accounts or lesson generation, no external calls
// except optionally fetching known published sources and their prepared parses.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const assert=require('node:assert/strict');
const {publishedFile,checkBody}=require('../../db/benyehudaLearningRelease');
const data=require('../../docs/research/mentor-byoa/2026-12-23-adaptive/sources.cjs');
const {synthetic,predictor}=require('../../docs/research/mentor-byoa/2026-12-23-adaptive/benchmark.cjs');
const {category,udGold}=require('../../docs/research/mentor-byoa/2026-12-23-adaptive/reference.cjs');
const Reader=require('../../public/js/reader-morph');
const {Core}=require('../../assistant/planModel');
const Lex=require('../../assistant/adaptiveLexicon');
const source=require('../../assistant/adaptiveSource');
const coverage=require('../../agent/access/textCoverageResolver');
const {analyze,score}=require('../../assistant/planRecommendations');
const root=path.resolve(__dirname,'../..');
const volume=path.join(root,'.tmp/mentor/catalog');
const oldBooks=[...data.reference,...data.comparison];
// Three further works per genre. Selected before modifying the rule for
// conflicting POS analyses by SHA-256("lp-mentor-v4-holdout|"+workId).
const additional=[30773,30764,30780,24348,34800,35094,197,54629,57781,55936,55918,55760,54928,55014,54938,60104,59965,31035];
const digest=x=>createHash('sha256').update(x).digest('hex');
const norm=x=>String(x||'').normalize('NFC').trim().replace(/\s+/gu,' ');
const online=process.argv.includes('--public');
const bookHashes=new Map();
const documents=new Map();
async function published(relative,sha){
  const file=path.join(volume,relative);
  assert.match(relative,/^(benyehuda\/works\/[0-9]{1,8}(-[a-f0-9]{32})?|corpus-parse\/by\/[0-9a-f]{64})\.json$/);
  if(!fs.existsSync(file)){
    if(!online){
      if(!sha)return null;
      throw Error('Run with --public to fetch the missing public reference '+relative);
    }
    const r=await fetch('https://linguistpro.kolosei.com/data/'+relative+(sha?'?snapshot='+sha:''),
      {redirect:'error',signal:AbortSignal.timeout(18000)});
    if(!sha&&r.status===404)return null;
    assert.equal(r.status,200);
    const bytes=Buffer.from(await r.arrayBuffer());
    assert.ok(bytes.length>0&&bytes.length<12*1024*1024);
    if(sha)checkBody(bytes,sha);
    fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes,{flag:'wx'});
  }
  const bytes=fs.readFileSync(file);
  if(sha)checkBody(bytes,sha);
  return bytes;
}
async function document(id){
  if(documents.has(id))return documents.get(id);
  const ed=publishedFile(String(id));
  const content=await published('benyehuda/works/'+ed.name,ed.sha256);
  const doc=JSON.parse(content).library.texts[0];
  const context=await published('corpus-parse/by/'+doc.text_key+'.json');
  const unzipped=context?.[0]===31?require('node:zlib').gunzipSync(context,{maxOutputLength:12*1024*1024}):context;
  bookHashes.set(id,[ed.sha256,unzipped?digest(unzipped):null]);
  documents.set(id,doc);
  return doc;
}
async function project(id,start=1){
  const doc=await document(id);
  return source.project(doc,{start,includeContext:true,root:volume,reference:{kind:'by',work:id,edition:doc.text_key}});
}
function interval(rows,numerator,denominator){
  // Paired resampling at the document level, not thousands of independent words.
  let s=49183;
  const deltas=[];
  for(let i=0;i<4000;i++){
    let d=0,n=0;
    for(let j=0;j<rows.length;j++){
      s=(Math.imul(s,1664525)+1013904223)>>>0;
      const r=rows[Math.floor(s/4294967296*rows.length)];
      d+=numerator(r);n+=denominator(r);
    }
    if(n)deltas.push(d/n);
  }
  deltas.sort((a,b)=>a-b);
  return [.025,.975].map(q=>Number((100*deltas[Math.floor(q*deltas.length)]).toFixed(2)));
}
async function group(inputs,kind){
  const v=synthetic(),plan={program:{level:'alef'}};
  const summary={n:inputs.length,withContext:0,eligible:0,oldUnresolved:0,newUnresolved:0,changedWeights:0,
    differentLengths:0,orderingReversals:0,percentages:0,context:0,prefix:0,conflict:0,uncertain:0};
  const records=[],lists=Core.modes.map(()=>[]);
  for(const [i,entry] of inputs.entries()){
    const src=typeof entry==='number'?await project(entry):entry;
    const params={projection:v,privateItem:false,match:()=>({points:0})};
    let legacy;
    const base=await analyze(src,{...params,budget:Core.budget(30,'balanced',[]),
      calculate:async(...args)=>legacy=await coverage.calculate(...args)});
    const counts=legacy.counts;
    const weights=[],sizes=[];
    let fit,hasEstimate=false;
    for(const [j,mode] of Core.modes.entries()){
      const budget=Core.budget(30,mode,[],Core.defaults,Core.channel(null,kind));
      const o=await analyze(src,{...params,budget,adaptive:{kind,level:'alef'},
        calculate:async(...args)=>fit=await Lex.calculate(...args)});
      const pick=score({...o,kind,topic:{points:0}},plan,budget);
      hasEstimate=Number.isFinite(o.familiar_min_pct);
      assert.ok(o.workload?.portion);
      assert.equal(o.sample_tokens,base.sample_tokens);
      assert.equal(fit.counts.eligible_denominator,counts.eligible_denominator);
      if(fit.unresolved_uncertainty_pp>5)assert.equal(o.familiar_min_pct,undefined);
      assert.ok(!JSON.stringify(pick).includes('item_key'));
      weights.push(pick.weight);sizes.push(o.workload.portion.word_limit||o.workload.portion.words);
      lists[j].push({i,weight:pick.weight});
    }
    const rec={n:counts.eligible_denominator,before:counts.unresolved,after:fit.counts.unresolved};
    records.push(rec);summary.eligible+=rec.n;summary.oldUnresolved+=rec.before;summary.newUnresolved+=rec.after;
    if(src.details?.some(d=>d.tokens?.length))summary.withContext++;
    for(const key of ['context','prefix','conflict','uncertain'])summary[key]+=fit.provenance[key];
    if(new Set(weights).size>1)summary.changedWeights++;
    if(new Set(sizes).size>1)summary.differentLengths++;
    if(sizes[0]>sizes[1]||sizes[1]>sizes[2])summary.orderingReversals++;
    if(hasEstimate)summary.percentages++;
  }
  summary.firstChoiceByMode=lists.map(l=>l.sort((a,b)=>b.weight-a.weight)[0].i);
  summary.reductionPpCI95=interval(records,x=>x.before-x.after,x=>x.n);
  assert.equal(summary.orderingReversals,0);
  return summary;
}

async function human(){
  const previous=predictor(),cache=new Map();
  const rows=fs.readFileSync(path.join(root,'docs/research/reader-morph-gold/2026-06-25/reader-morph-gold-worksheet.tsv'),'utf8')
    .replace(/^\uFEFF/,'').split(/\r?\n/).filter(l=>l&&!l.startsWith('#')).slice(1)
    .map(l=>l.split('\t')).filter(r=>r[14]&&r[16]!=='skip');
  const byWork=new Map(),result={total:rows.length,unboundRow:0,unboundToken:0,matched:0,withParse:0,
    beforeRight:0,afterRight:0,beforeWrong:0,afterWrong:0,newErrors:0,lostRight:0,
    newAssignments:0,changedIdentities:0,changedNominalSpellingDiffers:0};
  for(const [,work,sid,surface,nq,sentence,,,,,,,,,pos,lemma] of rows){
    const doc=await document(+work),part=norm(sentence).replace(/^…|…$/g,'');
    const found=doc.rows.filter(x=>x.row_id===sid&&norm(source.pointed(x)).includes(part));
    if(found.length!==1){result.unboundRow++;continue;}
    const r=found[0],terms=Reader.alignSurfaceNiqqud(source.plain(r),source.pointed(r));
    const positions=terms.map((p,i)=>norm(p.surface)===norm(surface)&&norm(p.niqqud)===norm(nq)?i:-1).filter(i=>i>=0);
    if(positions.length!==1){result.unboundToken++;continue;}
    const d=await project(+work,r.order_index+1),off=positions[0];
    const token=Lex.contextByOffset(terms,d.details[0]?.tokens)[off];
    const hit=await Lex.identify(terms[off],token,cache),was=await previous(surface,nq);
    result.matched++;if(token)result.withParse++;
    const expected=category(pos),before=was.assigned?(was.group===expected?1:-1):0;
    const after=hit.item?(category(hit.item.pos)===expected?1:-1):0;
    if(before===1)result.beforeRight++;if(before===-1)result.beforeWrong++;
    if(after===1)result.afterRight++;if(after===-1)result.afterWrong++;
    if(before!==-1&&after===-1)result.newErrors++;
    if(before===1&&after!==1)result.lostRight++;
    if(!before&&after)result.newAssignments++;
    if(hit.item&&hit.item.item_key!==was.itemKey){
      result.changedIdentities++;
      if(expected==='nominal'&&Reader.stripNiqqud(hit.item.lemma)!==Reader.stripNiqqud(lemma))
        result.changedNominalSpellingDiffers++;
    }
    const m=byWork.get(work)||{n:0,gain:0};
    m.n++;m.gain+=Number(after===1)-Number(before===1);byWork.set(work,m);
  }
  result.rightPer100GainCI95=interval([...byWork.values()],x=>x.gain,x=>x.n);
  return result;
}
async function modern(external){
  const previous=predictor(),cache=new Map(),result={};
  for(const [domain,data] of Object.entries(external)){
    const {observations}=udGold(data),r=result[domain]={n:observations.length,changed:0,addedError:0};
    for(const {surface,expected} of observations){
      const a=await previous(surface,''),b=await Lex.identify({surface,niqqud:''},null,cache);
      if((a.assigned?a.itemKey:null)!==(b.item?.item_key||null))r.changed++;
      if(b.item&&category(b.item.pos)!==expected&&(!a.assigned||a.group===expected))r.addedError++;
    }
  }
  return result;
}
async function run(){
  const corpus=await data.sources(online);
  const reference=await group(oldBooks,'literature');
  const additionalBooks=await group(additional,'literature');
  const spoken=await group(corpus.examples.spoken,'video');
  const annotated=await human();
  const transfer=await modern(corpus.external);
  const report={schema:1,policy:4,hashes:{...corpus.hashes,contextAndEditions:digest(JSON.stringify([...bookHashes.entries()]))},
    reference,additional:additionalBooks,spoken,annotated,transfer};
  console.log(JSON.stringify(report,null,2));
  assert.equal(annotated.newErrors,0);
  assert.equal(annotated.changedNominalSpellingDiffers,0);
  assert.ok(annotated.afterRight>=annotated.beforeRight&&annotated.afterWrong<=annotated.beforeWrong);
  assert.ok(reference.changedWeights>0&&reference.differentLengths>0);
  assert.ok(additionalBooks.newUnresolved<=additionalBooks.oldUnresolved);
  for(const r of Object.values(transfer))assert.equal(r.addedError,0);
}
if(require.main===module)run().catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={project,group,interval,additional,oldBooks};
