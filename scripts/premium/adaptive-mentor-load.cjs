'use strict';
// Offline paired load check. Each version gets its own process and a fresh
// dictionary. No live load, credentials or permission updates.
const path=require('node:path');
const assert=require('node:assert/strict');
const {execFileSync}=require('node:child_process');
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const {createPublicDirectory}=require('../../assistant/publicDirectory');
const {createRecommendations}=require('../../assistant/planRecommendations');
const {oldBooks,additional}=require('./adaptive-mentor-eval.cjs');
const {synthetic}=require('../../docs/research/mentor-byoa/2026-12-23-adaptive/benchmark.cjs');
const {spec}=require('../../tests/helpers/learningPlanFixture.cjs');
const dataDir=path.resolve(__dirname,'../../.tmp/mentor/catalog');
const docs=new Set([...oldBooks,...additional]);
const version=require('../../agent/nextText').catalogVersion();
const ready=require('../../public/data/benyehuda/corpus-index-v'+version+'.json').ready.filter(b=>docs.has(+b.id));
const now=Date.UTC(2026,11,24);
const quantile=(ns,p)=>Math.round([...ns].sort((a,b)=>a-b)[Math.ceil(ns.length*p)-1]);
const stats=ns=>({n:ns.length,median_ms:quantile(ns,.5),p95_ms:quantile(ns,.95),max_ms:Math.round(Math.max(...ns))});
async function run(adaptive){
  assert.equal(ready.length,54);
  const directory=createPublicDirectory({dataDir,localDir:dataDir,getIndex:()=>({ready,version}),
    rights:()=>({assistantCatalogItems:async()=>[]})});
  const profile=synthetic();
  profile.scheduled=Array.from({length:12000},(_,i)=>({item_key:'pid:'+i,due_ms:now+(i%17-1)*86400000}));
  const graph={getCoverageProjection:async()=>profile,getPlanPractice:async()=>({practice:new Map(),aliasMap:new Map()}),
    recentStruggleKeySet:async()=>new Set(['pid:6104','pid:4065'])};
  const api=createRecommendations({publicDirectory:directory,graph,adaptive,now:()=>now});
  const program=spec();program.lessons[0].skill='reading';
  const plan={id:'qa',revision:1,program,next:program.lessons[0],calibration_from:0,log:[]};
  const timer=monitorEventLoopDelay({resolution:10});timer.enable();
  const request=async(index,n)=>{
    const start=performance.now();
    const result=await api.select('fixture'+index,plan,{kind:'literature',mode:['comfort','balanced','challenge'][n%3]},
      'https://linguistpro.kolosei.com');
    assert.equal(result.policy_version,adaptive?4:3);
    assert.equal(result.items.length,3);
    assert.equal(result.evaluated,8);
    assert.ok(!result.warnings.includes('partial_analysis'));
    for(const x of result.items){
      assert.ok(x.sample_tokens>0);
      assert.equal(!!x.workload,adaptive);
      assert.ok(!x.partial||!('familiar_min_pct' in x));
    }
    return performance.now()-start;
  };
  const cold=await request(0,0);
  const serial=[],parallel=[];
  for(let round=0;round<12;round++)serial.push(await request(0,round));
  for(let round=0;round<8;round++){
    const running=[0,1,2].map(i=>request(i,round+i));
    await assert.rejects(api.select('extra',plan,{},'https://linguistpro.kolosei.com'),{code:'PLAN_BUSY'});
    parallel.push(...await Promise.all(running));
  }
  timer.disable();
  return {policy:adaptive?4:3,cold_ms:Math.round(cold),sequential:stats(serial),concurrent_3:stats(parallel),
    peak_rss_mb:Math.round(process.resourceUsage().maxRSS/1024),loop_p95_ms:Math.round(timer.percentile(95)/1e6)};
}
const flag=process.argv[2];
if(flag==='before'||flag==='after'){
  run(flag==='after').then(r=>console.log(JSON.stringify(r))).catch(e=>{console.error(e);process.exitCode=1;});
}else{
  const rows=['before','after'].map(k=>JSON.parse(execFileSync(process.execPath,[__filename,k],
    {encoding:'utf8',stdio:['ignore','pipe','inherit'],timeout:240000})));
  console.log(JSON.stringify({node:process.version,platform:process.platform,records:rows},null,2));
}
