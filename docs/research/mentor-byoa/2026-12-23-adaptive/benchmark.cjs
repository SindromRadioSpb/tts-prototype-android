'use strict';
// Run: node docs/research/mentor-byoa/2026-12-23-adaptive/benchmark.cjs [--public]
// Aggregate-only diagnostic. The guarded variant is an offline ablation, not a production rule.
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {sources} = require('./sources.cjs');
const {evidence} = require('./evidence.cjs');
const {ownGold,udGold,category,compare,prefixCheck,add} = require('./reference.cjs');
const morphology = require('../../../../agent/access/wordMorphologyResolver');
const coverage = require('../../../../agent/access/textCoverageResolver');
const reader = require('../../../../public/js/reader-morph');
const notes = require('../../../../public/js/notes-autogen');
const canon = require('../../../../public/js/lemma-canon');
const functions = require('../../../../public/data/inflection/pealim-function-links.v1.json');
const room = require('../../../../public/js/learning-compass-ingredients');
const {analyze,score} = require('../../../../assistant/planRecommendations');
const {Core} = require('../../../../assistant/planModel');
const {evaluateRecordedFamiliarityV2,RESOLVER_VERSION,INGREDIENTS_SCHEMA} = require('../../../../public/js/learning-compass-core');

function predictor() {
  const cache=new Map();
  return async function classify(surface,vocalized){
    const key=JSON.stringify([surface,vocalized]);
    if(cache.has(key))return cache.get(key);
    const gate=reader.functionGate(surface);
    let p;
    if(gate.isFunc){
      const group=category(gate.pos);
      const link=functions.links[surface];
      const itemKey=link?.id?canon.noteKey({pealim_id:String(link.id)}):canon.noteKey({word:surface,pos:gate.pos||'other'});
      p={assigned:group!=='name',group,route:group==='name'?'name':'function',lemma:surface,itemKey};
    }else{
      const word=vocalized||surface;
      const match=await morphology.resolveCoverageToken({word});
      if(match.resolution!=='EXACT'||!match.item_key){
        p={assigned:false,route:match.resolution==='AMBIGUOUS'?'ambiguous':'missing'};
      }else{
        const details=await morphology.resolveWordMorphology({word});
        assert.equal(details.entries.length,1);
        const entry=details.entries[0];
        const pointed=/[\u05b0-\u05bb\u05c7]/u.test(word);
        const attested=pointed&&entry.niqqud_form&&notes.normVowels(entry.niqqud_form)===notes.normVowels(word);
        const route=entry.confidence==='PROBABLE'?'prefix':!pointed?'unpointed':attested?'pointed':'unconfirmedVowels';
        p={assigned:true,group:category(match.pos),lemma:match.lemma,route,itemKey:match.item_key,
          fragile:route==='prefix'||route==='unconfirmedVowels'};
      }
    }
    cache.set(key,p);
    return p;
  };
}
function synthetic(){
  const manual=Object.fromEntries(Array.from({length:13000},(_,i)=>['pid:'+i,i%9!==1?'known':'new']));
  return {version:'synthetic-1',manual,scheduled:[]};
}
async function sourceCheck(data,project,predict,roomResolver){
  let rows,report;
  const pick=await analyze(data,{projection:project,privateItem:false,match:()=>({points:0}),budget:{terms:5},
    calculate:async(input,...args)=>{rows=input;report=await coverage.calculate(input,...args);return report;}});
  assert.ok(rows&&report?.counts,'An expected corpus sample did not produce a measurement');
  // Strip marks only after tokenizing. Removing U+05BE from a line
  // before splitting silently glues two Hebrew words together.
  const plainRows=rows.map(r=>({he:reader.words(r.he||r.he_niqqud).map(reader.stripNiqqud).filter(Boolean).join(' ')}));
  const c=report.counts,plain=await coverage.calculate(plainRows,project);
  assert.ok(plain.counts);
  assert.equal(plain.counts.lexical_total,c.lexical_total);
  assert.equal(plain.counts.eligible_denominator,c.eligible_denominator);
  const routes={},comparison={},divergence={},keys=[];
  for(const {surface,vocalized,freq} of coverage.collectTokenTypes(rows).types.values()){
    const p=await predict(surface,vocalized);
    add(routes,p.route,freq);
    if(p.assigned)keys.push({key:p.itemKey,token_count:freq});
    if(roomResolver && p.route!=='name'){
      // Isolate only the mapping on identical orthographic input. Do not
      // compare a book-wide Room percentage with a plan excerpt.
      const pid=room.resolveToken(vocalized||surface,roomResolver);
      const outcome=pid
        ? !p.assigned?'roomOnly':p.itemKey==='pid:'+pid?'same':'different'
        : p.assigned?'planOnly':'neither';
      add(comparison,outcome,freq);
      if(outcome==='different'){
        const rule=p.route==='function'&&!p.itemKey.startsWith('pid:')?'functionFallback':'differentPid';
        add(divergence,rule,freq);
      }
    }
  }
  assert.equal(Object.values(routes).reduce((a,n)=>a+n,0),c.lexical_total);
  assert.equal((routes.missing||0)+(routes.ambiguous||0),c.unresolved);
  assert.equal(routes.name||0,c.proper_names_excluded);
  if(report.status==='AVAILABLE_LIMITED'||c.eligible_denominator<5)assert.equal(pick.familiar_min_pct,undefined);
  const recounted=keys.reduce((n,t)=>n+(project.manual[t.key]==='known'?t.token_count:0),0);
  assert.equal(recounted,c.familiar,'The diagnostic diverged from the production path');
  if(roomResolver)assert.equal(Object.values(comparison).reduce((n,x)=>n+x,0),c.eligible_denominator);
  const plan={program:{level:Core.levels[1]}};
  assert.deepEqual(Core.modes,['comfort','balanced','challenge']);
  const scores=Core.modes.map(mode=>score({...pick,kind:data.kind||'literature',topic:{points:0}},plan,Core.budget(30,mode,[])).weight);
  return {routes,comparison,divergence,modeChanged:new Set(scores).size>1,eligible:c.eligible_denominator,unresolved:c.unresolved,withoutVowels:plain.counts.unresolved,
    plainDenominator:plain.counts.eligible_denominator,
    exposed:Number.isFinite(pick.familiar_min_pct),percentage:report.unresolved_uncertainty_pp};
}
async function groupReport(data,predict,roomResolver){
  const projection=synthetic();
  const totals={units:data.length,eligible:0,unresolved:0,withoutVowels:0,plainDenominator:0,shown:0,tooShort:0,modeChanged:0,routes:{},comparison:{},divergence:{}};
  const rates=[];
  for(const item of data){
    const r=await sourceCheck(item,projection,predict,roomResolver);
    for(const k of ['eligible','unresolved','withoutVowels','plainDenominator'])add(totals,k,r[k]);
    if(r.exposed)totals.shown++;
    if(r.modeChanged)totals.modeChanged++;
    if(r.eligible<5)totals.tooShort++;
    for(const [k,v] of Object.entries(r.routes))add(totals.routes,k,v);
    for(const [k,v] of Object.entries(r.comparison))add(totals.comparison,k,v);
    for(const [k,v] of Object.entries(r.divergence))add(totals.divergence,k,v);
    rates.push(r.percentage);
  }
  totals.unresolvedRange=[Math.min(...rates),Math.max(...rates)];
  return totals;
}
function contrast(){
  // No language input and no global dictionary changes. Isolate the profile axis.
  const keys=Array.from({length:20},(_,i)=>'pid:'+(i+1));
  const ingredients={schema_version:INGREDIENTS_SCHEMA,resolver_version:RESOLVER_VERSION,
    key_frequencies:keys.map(key=>({key,token_count:1})),total_token_count:20,
    unresolved_token_count:0,proper_name_token_count:0};
  const result={};
  for(const state of ['known','learning','weak','stale','scheduledOnly','new','ignore','untracked']){
    const manual=state==='scheduledOnly'||state==='untracked'?{}:Object.fromEntries(keys.map(k=>[k,state]));
    const scheduled=state==='untracked'?['pid:outside']:keys;
    const f=evaluateRecordedFamiliarityV2({ingredients,learner_projection:{state_by_key:manual,
      scheduled_keys:scheduled,version:'synthetic'}});
    const separated=evidence(ingredients,{manual,scheduled:scheduled.map(item_key=>({item_key})),version:'synthetic'});
    result[state]={eligible:f.counts?.eligible_denominator??null,familiar:f.counts?.familiar??null,
      recorded:f.recorded_familiar_pct_lower_bound,observed:separated?.occurrences??null};
  }
  return result;
}
async function run(online=false){
  const {examples,external,hashes}=await sources(online);
  const predict=predictor();
  const samples={};
  const bytes=require('node:fs').readFileSync(morphology.DATASET_PATH);
  const roomResolver=room.buildResolver(JSON.parse(require('node:zlib').gunzipSync(bytes)),functions);
  for(const [key,items] of Object.entries(examples))samples[key]=await groupReport(items,predict,roomResolver);
  const annotated=ownGold();
  hashes.reader=createHash('sha256').update(JSON.stringify(annotated)).digest('hex');
  const checks={owner:await compare(annotated,predict),proclitics:await prefixCheck(predict)};
  for(const [domain,text] of Object.entries(external)){
    const {observations,dropped}=udGold(text);
    checks[domain]={...await compare(observations,predict),dropped};
  }
  return {schema:1,resolver:coverage.RESOLVER_VERSION,hashes,samples,checks,contrast:contrast()};
}
if(require.main===module)run(process.argv.includes('--public')).then(r=>console.log(JSON.stringify(r,null,2)))
  .catch(e=>{console.error(e.message);process.exitCode=1;});
module.exports={predictor,synthetic,sourceCheck,contrast,groupReport,run};
