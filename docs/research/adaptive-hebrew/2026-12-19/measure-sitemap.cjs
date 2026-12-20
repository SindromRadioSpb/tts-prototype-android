'use strict';
// Isolated CPU responsiveness comparison for 3.11.1073. No network or
// access to the running service, no operator DB and no learner records.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const {createHash}=require('node:crypto'),assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../../../..');
const seo=require(root+'/public-work-seo'),live=require(root+'/db/benyehudaLearningRelease');
const {currentBooks}=require(root+'/lib/publicSitemap');
const corpus=require(root+'/public/data/benyehuda/corpus-index-v13.json');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-index-benchmark-'));
const queue=new Set();
const folder=path.join(dir,'benyehuda','works');
const turn=()=>new Promise(resolve=>setImmediate(resolve));
let bytes=0;

function populate(){
  fs.mkdirSync(folder,{recursive:true});
  for(const item of corpus.ready){
    const id=String(item.id),entry=live.codePublishedFile(id);
    if(!entry?.textKey||!entry.rows||entry.rows>150)continue;
    const row={hebrew_plain:'זאת דוגמה',russian:'Учебный пример',padding:'x'.repeat(400)};
    const body=Buffer.from(JSON.stringify({library:{texts:[{
      text_key:entry.textKey,corpus:{byehuda_id:id},
      rows:Array(entry.rows).fill(row),source_meta:{public_learning:{edition_id:entry.editionId}}
    }]}}));
    bytes+=body.length;
    const digest=createHash('sha256').update(body).digest('hex'),name=id+'-'+digest.slice(0,32)+'.json';
    fs.writeFileSync(path.join(folder,name),body,{flag:'wx'});
    live.setLive(id,{file:'works/'+name,bundle_sha256:digest});
    queue.add(id);
  }
}
async function timed(run) {
  await turn();
  let gap=0,last=performance.now(),start=last,count=0;
  const sample=()=>{const now=performance.now();gap=Math.max(gap,now-last);last=now;};
  const timer=setInterval(()=>{count++;sample();},5);
  try{
    const ids=await run();sample();
    const ms=Math.round(performance.now()-start);
    return {ids,ms,largestGapMs:Math.round(gap),timerFirings:count};
  }finally{clearInterval(timer);}
}
async function run(){
  try{
    populate();
    const sync=await timed(()=>seo.verifiedBooks(dir));
    const asyncResult=await timed(async()=>{
      const readers=await Promise.all(Array.from({length:5},()=>currentBooks(dir)));
      assert.equal(new Set(readers).size,1);return readers[0].ids;
    });
    assert.deepEqual(asyncResult.ids,sync.ids);
    for(const id of queue)assert.ok(sync.ids.includes(id));
    const pick=({ms,largestGapMs,timerFirings})=>({ms,largestGapMs,timerFirings});
    console.log(JSON.stringify({candidates:corpus.ready.length,syntheticBooks:queue.size,bytes,same:true,
      synchronous:pick(sync),fiveConcurrent:pick(asyncResult)}));
  } finally{
    for(const id of queue)live.setLive(id,null);
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}
run().catch(e=>{console.error(e.message.slice(0,110));process.exitCode=1;});
