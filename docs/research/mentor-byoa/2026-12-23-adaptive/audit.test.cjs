'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {evidence}=require('./evidence.cjs');
const {contrast,predictor,synthetic,groupReport}=require('./benchmark.cjs');
const {ownGold,udGold,compare,prefixCheck}=require('./reference.cjs');
const {reference,comparison}=require('./sources.cjs');
const zero={proper_name_token_count:0,unresolved_token_count:0};
const schedule=keys=>keys.map(item_key=>({item_key}));
const profile={version:'s',manual:{alpha:'known',beta:'new',gamma:'ignore',delta:'weak'},scheduled:schedule(['alpha','beta','gamma','epsilon'])};
const ingredients={total_token_count:12,proper_name_token_count:1,unresolved_token_count:2,
  key_frequencies:['alpha','beta','gamma','delta','epsilon','zeta'].map((key,i)=>({key,token_count:i===0?4:1}))};

test('separate repeated occurrences, explicit marks, schedule and no evidence',()=>{
  const snapshot=JSON.stringify({profile,ingredients});
  const r=evidence(ingredients,profile);
  assert.deepEqual(r.occurrences,{markedKnown:4,markedNew:1,learning:0,needsReview:1,scheduleOnly:1,unmarked:1});
  assert.equal(r.distinct.markedKnown,1);
  assert.equal(r.eligible,10);assert.equal(r.unresolved,2);assert.equal(r.properNames,1);assert.equal(r.markedIgnore,1);
  assert.equal(JSON.stringify({profile,ingredients}),snapshot);
  assert.doesNotMatch(JSON.stringify(r),/alpha|beta|gamma|epsilon|pid:|item_key|percent|pct/);
});
test('no projection, malformed counts, duplicate keys or unsupported state cannot manufacture a score',()=>{
  for(const x of [null,{}, {...profile,manual:{},scheduled:[]},{...profile,manual:{alpha:'bad'}}])
    assert.equal(evidence(ingredients,x),null);
  for(const x of [{...ingredients,total_token_count:11},{...ingredients,unresolved_token_count:-1},
    {...ingredients,key_frequencies:[...ingredients.key_frequencies,ingredients.key_frequencies[0]]},
    {...zero,total_token_count:1,key_frequencies:[{key:'gamma',token_count:1}]}])
    assert.equal(evidence(x,profile),null);
});
test('same recorded familiarity can mean very different histories',()=>{
  const r=contrast();
  for(const k of ['known','learning','stale','weak','scheduledOnly'])assert.equal(r[k].recorded,100);
  assert.equal(r.known.observed.markedKnown,20);assert.equal(r.learning.observed.learning,20);
  assert.equal(r.stale.observed.needsReview,20);assert.equal(r.weak.observed.markedKnown,0);
  assert.equal(r.scheduledOnly.observed.scheduleOnly,20);
  assert.equal(r.new.observed.markedNew,20);assert.equal(r.new.recorded,0);
  assert.equal(r.untracked.observed.unmarked,20);assert.equal(r.ignore.observed,null);
});
test('count one annotated word per written token and skip unclear heads',()=>{
  const line=(id,s,pos)=>[id,s,s,pos,'_','_','0','_','_','_'].join('\t');
  const r=udGold([line('1-2','הספר','_'),line(1,'ה','DET'),line(2,'ספר','NOUN'),
    line(3,'.','PUNCT'),line('4-5','כאן','_'),line(4,'כ','NOUN'),line(5,'אן','PROPN')].join('\n'));
  assert.equal(r.observations.length,1);assert.equal(r.observations[0].expected,'nominal');
  assert.equal(r.observations[0].surface,'הספר');assert.equal(r.observations[0].lemma,'ספר');
  assert.deepEqual(r.dropped,{nonHebrewOrCompound:1,unclearHead:1});
  assert.throws(()=>udGold(line('1-2','הספר','_')));
});
test('owner review sets are independent, reference and comparison works do not overlap',async()=>{
  assert.equal(new Set([...reference,...comparison]).size,36);
  const rows=ownGold();
  assert.equal(rows.length,172);
  const judge=predictor(),r=await compare(rows,judge);
  assert.equal(r.baseline.n,172);assert.equal(r.byStratum.control.baseline.n,36);
  assert.equal(r.byStratum.tail.baseline.n,68);
  assert.ok(r.guarded.assigned<=r.baseline.assigned);
  const p=await prefixCheck(judge);
  assert.equal(Object.values(p).flatMap(Object.values).reduce((a,b)=>a+b,0),332);
  assert.doesNotMatch(JSON.stringify({r,p}),/[א-ת]|item_key|pid:/u);
});
test('the benchmark does not export source words and never mistakes a missed token for an explicit new mark',async()=>{
  const sample={rows:[{hebrew_plain:'שלום־שלום שלום שלום שלום שלום שלום'}],total:1};
  const result=await groupReport([sample],predictor());
  assert.equal(result.eligible,7);
  assert.equal(result.plainDenominator,result.eligible);
  assert.equal(result.unresolved,(result.routes.ambiguous||0)+(result.routes.missing||0));
  assert.doesNotMatch(JSON.stringify(result),/[א-ת]|item_key|pid:/u);
  assert.ok(synthetic().version);
});
