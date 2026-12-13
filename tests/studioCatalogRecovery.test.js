'use strict';
const { test }=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const html=fs.readFileSync(require('node:path').join(__dirname,'../public/index.html'),'utf8');
function extract(start,end){
  const a=html.indexOf(start), b=html.indexOf(end,a);
  assert.ok(a>=0 && b>a,start);
  return html.slice(a,b);
}
const defer=()=>{let resolve;const p=new Promise(r=>resolve=r);return {p,resolve};};
function flightFixture({fixed,block}={}){
  let active=0, peak=0, starts=0, reopens=0, refreshes=0, applyCalls=0;
  const synced=new Set();
  const db={dbQuery:async()=>[{text_key:'fixture:key'}]};
  const pane={classList:{contains:()=>false}};
  const c=vm.createContext({
    window:{CloudSync:{me:async()=>({user:{id:'fixture'}}),jfetch:async()=>{},
      fullSync:async()=>{
        const i=++starts;
        peak=Math.max(peak,++active);
        try{return block ? await block(i) : {ok:true};}
        finally{active--;}
      }},PersonalCorrections:{applyPending:async()=>{
        applyCalls++;
        return typeof fixed==='function' ? fixed(applyCalls) : (fixed||{ok:true,applied:0,texts:[]});
      }}},
    v3ActiveTextId:'fixture-id',tableIsStale:false,v3StudioCatalogDeferredText:null,
    v3StudioCatalogVisible:()=>true,v3LibraryOpenText:async()=>reopens++,
    v3LibraryRefresh:async()=>refreshes++,
    document:{getElementById:()=>pane},ensureLocalDB:async()=>db,console,
    localStorage:{getItem:k=>synced.has(k)?'fixture':null,setItem:k=>synced.add(k)},
    showToast(){},t(){return '';}
  });
  vm.runInContext(extract('    let assistantSyncFlight = null;', '    window.assistantDeliverySync ='),c);
  return {run:list=>c.assistantDeliverySync(list),state:()=>({starts,peak,reopens,refreshes,applyCalls,deferred:c.v3StudioCatalogDeferredText})};
}
test('Studio catalog route survives reload and does not erase a separate deep link or approval parameter',()=>{
  const c=vm.createContext({URL,location:{href:'https://example.invalid/study-studio.html?catalog_sync=1#smart=new'},
    history:{state:{a:1},replaceState(state,_,p){assert.equal(state,this.state);c.location.href=new URL(p,c.location.href).href;}}
  });
  vm.runInContext(extract('const v3StudioCatalogParam =','function v3StudioCatalogVisible()'),c);
  c.v3StudioSetCatalogRoute(true);
  assert.equal(c.v3StudioCatalogRoute(),true);
  const u=new URL(c.location.href);
  assert.equal(u.searchParams.get('catalog_sync'),'1');
  assert.equal(u.hash,'#smart=new');
  c.v3StudioSetCatalogRoute(false);
  assert.equal(c.location.href,'https://example.invalid/study-studio.html?catalog_sync=1#smart=new');
  c.location.href='https://example.invalid/library.html';
  c.v3StudioSetCatalogRoute(true);
  assert.equal(c.location.href,'https://example.invalid/library.html');
});
test('one delivery plus simultaneous pending check shares a full sync; the open catalog is not closed by the editor refresh',async()=>{
  const wait=defer(), started=defer();
  const f=flightFixture({fixed:{ok:true,applied:1,texts:['fixture:key']},block:async n=>{
    if(n===1){started.resolve();return wait.p;}return {ok:true};
  }});
  const a=f.run([{order_id:'delivery1'}]);
  await started.p;
  const b=f.run([]);
  assert.equal(a,b);
  wait.resolve({ok:true});
  assert.deepEqual(await Promise.all([a,b]),[true,true]);
  assert.deepEqual(f.state(),{starts:2,peak:1,reopens:0,refreshes:1,applyCalls:1,deferred:'fixture-id'});
});
test('a new delivery waits for its own pass, even after an earlier sync failed',async()=>{
  const wait=defer(), started=defer();let delivered=false;
  const f=flightFixture({block:async n=>{
    if(n===1){started.resolve();return wait.p;}return {ok:true};
  }});
  const a=f.run([{order_id:'old'}]);
  await started.p;
  const b=f.run([{order_id:'new'}]).then(v=>{delivered=v;return v;});
  await Promise.resolve();
  assert.equal(delivered,false);assert.equal(f.state().starts,1);
  wait.resolve({ok:false});
  assert.deepEqual(await Promise.all([a,b]),[false,true]);
  assert.equal(f.state().starts,2);assert.equal(f.state().peak,1);
});
test('a pending correction reported after applyPending began gets a new pass rather than being silently acknowledged',async()=>{
  const wait=defer(), applying=defer();
  const f=flightFixture({fixed:n=>{
    if(n===1){applying.resolve();return wait.p;}return {ok:true,applied:0,texts:[]};
  }});
  const a=f.run([{order_id:'old'}]);
  await applying.p;
  const b=f.run([]);
  assert.notEqual(a,b);
  assert.equal(f.state().starts,1);
  wait.resolve({ok:true,applied:0,texts:[]});
  assert.deepEqual(await Promise.all([a,b]),[true,true]);
  assert.equal(f.state().starts,2);assert.equal(f.state().peak,1);
});
