'use strict';
// A small read-only reference set from the project's released public books.
// It validates provenance and honest uncertainty, not real learners' progress.
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {publishedFile,checkBody}=require('../../db/benyehudaLearningRelease');
const {createPublicDirectory}=require('../../assistant/publicDirectory');
const {analyze}=require('../../assistant/planRecommendations');
const resolver=require('../../agent/access/textCoverageResolver');
const version=require('../../agent/nextText').catalogVersion();
const books=require('../../public/data/benyehuda/corpus-index-v'+version+'.json').ready;
const reference=[101,279,1246,1405,1207,55752,160,220,19313,226,1527,295];
const folder=path.resolve(__dirname,'../../.tmp/mentor/catalog');
const works=path.join(folder,'benyehuda','works');
const base='https://linguistpro.kolosei.com';

async function ready(id){
  const edition=publishedFile(String(id));
  assert.ok(edition&&/^[0-9]{1,8}(?:-[a-f0-9]{32})?\.json$/.test(edition.name));
  const file=path.join(works,edition.name);
  if(!fs.existsSync(file)){
    if(!process.argv.includes('--public'))throw Error('Use --public to read the missing published reference '+id);
    const url=base+'/data/benyehuda/works/'+edition.name+'?snapshot='+edition.sha256;
    const r=await fetch(url,{redirect:'error',signal:AbortSignal.timeout(15000)});
    assert.equal(r.status,200);
    const bytes=Buffer.from(await r.arrayBuffer());
    checkBody(bytes,edition.sha256);
    fs.writeFileSync(file,bytes,{flag:'wx'});
  }
  checkBody(fs.readFileSync(file),edition.sha256);
}
async function run(){
  fs.mkdirSync(works,{recursive:true});
  for(const id of reference)await ready(id);
  const local=books.filter(x=>reference.includes(Number(x.id)));
  const catalog=createPublicDirectory({dataDir:folder,localDir:folder,getIndex:()=>({version,ready:local}),rights:()=>({assistantCatalogItems:async()=>[]})});
  const pool=await catalog.planCandidates({kind:'literature',score:()=>1},base);
  assert.equal(pool.items.length,reference.length);
  // Fixed synthetic states for deterministic vocabulary matches. No real account.
  const manual=Object.fromEntries(Array.from({length:13000},(_,i)=>['pid:'+i,i%9!==1?'known':'new']));
  const projection={manual,scheduled:[],version:'synthetic-1'};
  const stats=[];
  for(const item of pool.items){
    const source=await pool.inspect(item.material_id);
    assert.ok(source);
    let details;
    const started=performance.now();
    const pick=await analyze(source,{projection,privateItem:false,match:()=>({points:0}),budget:{terms:5},
      calculate:async(...args)=>{details=await resolver.calculate(...args);return details;}});
    assert.ok(pick.sample_tokens>0&&pick.sample_tokens<=350);
    assert.ok(!JSON.stringify(pick).includes('hebrew_plain'));
    if(details.status==='AVAILABLE_LIMITED'){
      assert.ok(!('familiar_min_pct' in pick));
      assert.equal(pick.partial.matched+pick.partial.unresolved,pick.partial.total);
      assert.equal(pick.partial.familiar+pick.partial.unmarked+pick.partial.new_occurrences,pick.partial.matched);
    }else if(pick.familiar_min_pct!==undefined){
      assert.equal(details.rank_eligible,true);
      assert.equal(pick.familiar_min_pct,Math.floor(details.recorded_familiar_pct_lower_bound));
    }
    stats.push({work:Number(item.material_id.split('.')[1]),eligible:details.counts.eligible_denominator,
      unresolved:details.counts.unresolved,unresolved_pct:details.unresolved_uncertainty_pp,
      output:pick.partial?'counts':pick.familiar_min_pct!=null?'estimate':'unavailable',
      took_ms:Math.round(performance.now()-started)});
  }
  assert.equal((await catalog.currentPlanItems(pool.items,base)).size,reference.length);
  console.table(stats);
  console.log('PASS',stats.length,'checked works,',stats.filter(x=>x.output==='counts').length,'count-only reports');
}
run().catch(error=>{console.error(error);process.exitCode=1;});
