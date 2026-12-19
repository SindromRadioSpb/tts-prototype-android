'use strict';
// No network, account, key or operator DB. Durable index is created inside a disposable fixture.
const {performance,monitorEventLoopDelay}=require('node:perf_hooks');
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {fixture,publication}=require('../../tests/helpers/publicSearchFixture.cjs');
const {rowGlossKey}=require('../../publication/glossRowKey');
const count=Number(process.argv[2]||278),lines=Number(process.argv[3]||250);
if (!Number.isSafeInteger(count)||count<1||count>3500||!Number.isSafeInteger(lines)||lines<1||lines>5000) throw Error('Fixture dimensions');
const he=n=>n.toString(21).split('').map(s=>String.fromCharCode(0x5d0+parseInt(s,21))).join('');
const ru=n=>n.toString(30).split('').map(s=>String.fromCharCode(0x430+parseInt(s,30))).join('');
const make=n=>{
  const text=publication(n,lines);
  text.rows.forEach((r,i)=>{
    // 12k Hebrew tokens and 24k Russian tokens. Preserve short measured rows
    // alongside longer generated text. These are indexing fixtures only.
    if (i%5===0) return;
    const x=i+n*lines;
    const a=Array.from({length:9},(_,j)=>(x*19+j*103)%12000);
    r.hebrew_plain=r.hebrew_niqqud=a.map(v=>'אב'+he(v)).join(' ');
    r.russian=a.map(v=>'абв'+ru(v+(x%2)*12000)).join(' ');
    text.word_gloss_ai_layer.rows[i]={order_index:i,key:rowGlossKey(r),glosses:a.map(v=>({gloss:'абв'+ru(v)}))};
  });
  return text;
};
const ms=async fn=>{const start=performance.now();const value=await fn();return {value,ms:Math.round(performance.now()-start)};};
async function measure(f,repo,idx) {
  const lag=monitorEventLoopDelay({resolution:10});lag.enable();
  const prepare=await ms(()=>repo.searchSpokenExamples.prepare());
  const cache=idx?await idx.stats():null;
  const first=await ms(()=>repo.searchSpokenExamples({query:'שלום'}));
  const series=[];
  for(let i=0;i<25;i++){
    const r=await ms(()=>repo.searchSpokenExamples({query:['שלום','работа','שָׁלוֹם','עבודה','помощь'][i%5]}));
    assert.equal(r.value.available,count);assert.equal(r.value.coverage,count);series.push(r.ms);
  }
  assert.ok(first.value.total>0);
  series.sort((a,b)=>a-b);
  lag.disable();
  return {prepare:prepare.ms,first:first.ms,median:series[12],p95:series[23],maxEventLoopLagMs:Math.round(lag.max/1e6),
    total:first.value.total,coverage:first.value.coverage,cache};
}
(async()=>{
  const f=await fixture();
  try {
    let bytes=0;
    await f.sql('BEGIN');
    for(let i=0;i<count;i++) bytes+=(await f.insert(i,make(i))).bytes;
    await f.sql('COMMIT');
    const run={node:process.version,platform:process.platform,count,lines,snapshotBytes:bytes};
    if (process.argv.includes('--compare')) run.previous=await measure(f,f.original);
    const first=f.open();
    run.cold=await measure(f,first.repo,first.index);
    await f.stop(first.index);
    const second=f.open();
    run.restart=await measure(f,second.repo,second.index);
    assert.equal(run.cold.total,run.restart.total);
    if(run.previous)assert.equal(run.cold.total,run.previous.total);
    assert.equal(run.restart.cache.reads,0);
    assert.equal(run.restart.cache.builds,0);
    await f.stop(second.index);
    run.derivedBytes=fs.statSync(path.join(f.dir,'derived','public-search','public-search-v1.sqlite')).size;
    console.log(JSON.stringify(run));
  } finally {await f.dispose();}
})().catch(e=>{console.error(e);process.exitCode=1;});
