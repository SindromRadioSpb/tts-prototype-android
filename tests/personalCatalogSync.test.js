'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {readFileSync}=require('node:fs');
const source=readFileSync(require('node:path').join(__dirname,'../public/js/cloud-sync.js'),'utf8');
const block=source.slice(source.indexOf('  async function syncPersonalCatalog'),source.indexOf('  async function syncArtifacts'));
function harness(plans,handle){
  const state=new Map();
  const calls=[];
  const fake=async(method,url)=>{
    const tail=url.split('/commits').at(-1);
    if (tail.startsWith('/')) {
      const plan=plans.find(p=>p.plan_id===tail.slice(1));
      return plan ? {status:200,json:plan} : {status:404};
    }
    const after=Number(new URLSearchParams(tail).get('after'));
    return {status:200,json:{commits:plans.filter(c=>c.seq>after),more:false}};
  };
  const fn=new Function('jfetch',block+'\nreturn syncPersonalCatalog;')(fake);
  const ldb={getSyncState:async k=>state.get(k),setSyncState:async(k,v)=>{state.set(k,v);return true},
    applyPersonalCatalogPlan:async entries=>{const k=entries.map(x=>x.text_key).join('+');calls.push(k);return handle(k)}};
  const sync=async(uid='ua')=>{const out={failed:[]};await fn(ldb,{user:{id:uid}},out);return out};
  return {calls,sync,state};
}
const p=(seq,...keys)=>({seq,plan_id:'p'+seq,entries:keys.map(text_key=>({text_key}))});
test('a missing batch does not block unrelated work; its next dependent waits, then replays exactly once',async()=>{
  let available=false;
  const h=harness([p(1,'a','x'),p(2,'b'),p(3,'a')],k=>k==='a+x'&&!available?{status:'missing'}:{status:'applied',count:1});
  const a=await h.sync();
  assert.deepEqual(h.calls,['a+x','b']);
  assert.equal(a.catalog.applied,1);
  assert.equal(a.catalog.pending,true);
  available=true;
  const b=await h.sync();
  assert.deepEqual(h.calls,['a+x','b','a+x','a']);
  assert.equal(b.catalog.applied,2);
  assert.equal(b.catalog.pending,false);
  assert.equal((await h.sync()).catalog.applied,0);
  assert.deepEqual(JSON.parse([...h.state.values()][0]).pending,[]);
});
test('a transient database compare-and-swap race is retried but an intentional local edit is reported and not overwritten',async()=>{
  let tried=0;
  const h=harness([p(1,'a'),p(2,'b'),p(3,'c')],k=>{
    if (k==='a') return {status:++tried<2?'retry':'applied',count:1};
    if (k==='b') return {status:'conflict'};
    return {status:'applied',count:1};
  });
  const a=await h.sync();
  assert.deepEqual(h.calls,['a','b','c']);
  assert.equal(a.catalog.conflicts,1);
  assert.equal(a.catalog.pending,true);
  assert.equal(a.failed[0].error,'CATALOG_SYNC_CONFLICT');
  const b=await h.sync();
  assert.deepEqual(h.calls,['a','b','c','a']);
  assert.equal(b.catalog.applied,1);
  assert.equal(b.catalog.pending,false);
  assert.deepEqual(b.catalog.conflict_batches,['p2']);
  assert.equal((await h.sync()).catalog.applied,0);
});
