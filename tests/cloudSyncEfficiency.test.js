const test = require('node:test');
const assert = require('node:assert/strict');
const load = () => { const key = require.resolve('../public/js/cloud-sync.js'); delete require.cache[key]; return require(key); };
const stamp = '2026-12-19T00:00:00.000Z';
const row = i => ({id:'row-'+i,item_key:'word-'+i,kind:'seed',reviewed_at:stamp,source:'room'});
const response = (json, status=200, scope) => ({status,json:async()=>json,headers:{get:k=>k==='X-LP-Account-Scope'?scope:null}});
const api = (fn) => async raw => fn(new URL(raw,'https://fixture.invalid'));

test('12107 ordinary events use 25 insert operations and advance only after projections', async t => {
  const CS=load(), rows=Array.from({length:12107},(_,i)=>row(i+1));
  const saved=global.fetch;
  t.after(()=>{global.fetch=saved;});
  global.fetch=api(u=>{
    const rid=Number(u.searchParams.get('after_rid'));
    const page=rows.slice(rid,rid+500);
    return response({ok:true,rows:page,next_rid:rid+page.length});
  });
  let batches=0,cursor=0,projected=0;
  const db={
    getSyncState:async k=>k===CS.KEYS.DOWN_CURSOR?String(cursor):'yes',
    setSyncState:async (k,v)=>{assert.equal(k,CS.KEYS.DOWN_CURSOR); assert.equal(Number(v),projected); cursor=Number(v);},
    hasReviewLogRow:async()=>{assert.fail('legacy per-row precheck');},
    appendReviewLog:async()=>{assert.fail('legacy per-row insert');},
    appendCloudReviewPage:async page=>{batches++;return {accepted:page.length,insertedIds:page.map(x=>x.id)};},
    recomputeSrsFromLog:async (keys,opts)=>{assert.equal(opts.strict,true);projected += keys.length;},
  };
  const result=await CS.syncDown(db);
  assert.equal(result.pulled,12107);assert.equal(batches,25);assert.equal(cursor,12107);
});

test('invalid cursor stops before SQL and rejected rows never consume a page',async t=>{
  const CS=load(), saved=global.fetch;t.after(()=>{global.fetch=saved;});
  const db={getSyncState:async()=> '5',setSyncState:async()=>assert.fail('cursor advanced'),
    appendCloudReviewPage:async()=>{assert.fail('insert on stalled cursor');}};
  global.fetch=api(()=>response({ok:true,rows:[row(6)],next_rid:5}));
  assert.equal((await CS.syncDown(db)).error,'SYNC_CURSOR_STALLED');
  global.fetch=api(()=>response({ok:true,rows:[row(6)],next_rid:6}));
  db.appendCloudReviewPage=async()=>({accepted:0,insertedIds:[]});
  assert.equal((await CS.syncDown(db)).error,'SYNC_EVENT_REJECTED');
});

function fixture(CS, onLog) {
  const keys=new Map(), states=new Map([[CS.KEYS.CUTOVER_OK,'1']]), calls=[];
  let recovery=0;
  const net=api(u=>{
    calls.push(u.pathname);
    switch(u.pathname){
      case '/api/auth/me': return response({ok:true,user:{id:'account-fixture'},consents:{cloud_texts:{granted:true,version:'v2'}}});
      case '/api/learner/log': return onLog?.() || response({ok:true,rows:[],next_rid:0});
      case '/api/learner/counts': return response({ok:true,review_log:0});
      case '/api/learner/artifacts': return response({ok:true,rows:[{artifact_key:'remote',updated_at:stamp}]},200,'account-fixture');
      case '/api/learner/artifacts/get': return response({ok:true,artifact_key:'remote',payload:{texts:[{text_key:'remote'}],notes:[{private:'unrelated'}]}},200,'account-fixture');
      default: assert.fail('Unexpected endpoint '+u.pathname);
    }
  });
  const db={
    getSyncState:async k=>states.get(k),
    setSyncState:async(k,v)=>{states.set(k,v);return true;},
    listReviewLogAfterRowid:async()=>[],
    countReviewLog:async()=>0, listOwnTextsForSync:async()=>Array.from(keys.values()),
    exportBundle:async()=>assert.fail('Unexpected upload'),
    importBundle:async(b,opts)=>{assert.equal(opts.mode,'skip'); keys.set('remote',{id:'fixture',text_key:b.texts[0].text_key,updated_at:stamp});return {imported:1};},
    getAllWordStatuses:async()=>({}), applyWordStatusFromSync:async()=>true, recomputeSrsFromLog:async()=>{},
    dbQuery:async()=>[],
    recoverLocalDB:async()=>{recovery++;},
  };
  return {net,db,states,keys,calls,recoveries:()=>recovery};
}

test('library imports before projection fault and preserves typed cause without fake checkpoint', async t=>{
  const CS=load(), f=fixture(CS), saved=global.fetch;t.after(()=>{global.fetch=saved;});global.fetch=f.net;
  let workerError;
  f.db.getDbError=()=>workerError;
  f.db.dbQuery=async sql=>{if(sql.includes('SELECT DISTINCT item_key FROM review_log')){
    assert.equal(f.keys.size,1);workerError=Object.assign(new Error('private SQL message cannot escape'),{code:'DB_TRANSACTION_ABORTED'});throw workerError;
  }return [];};
  const out=await CS.fullSync(f.db);
  assert.equal(out.ok,false);assert.equal(out.partial,true);assert.equal(out.stage,'projection_keys');
  assert.equal(out.cause,'DB_TRANSACTION_ABORTED');assert.equal(out.artifacts.downloaded,1);
  assert.equal(out.artifacts.coverage.pending,0);assert.equal(f.recoveries(),1);
  assert.equal(f.states.has(CS.KEYS.PROJECTION_HEAL_KEY),false);assert.equal(f.states.has(CS.KEYS.LAST_SYNC),false);
  assert.doesNotMatch(JSON.stringify(out),/private SQL/);
});

test('failed event transport does not skip downloading missing texts or mutate existing ones', async t=>{
  const CS=load(), f=fixture(CS,()=>response({ok:false,error:'TEMPORARY_LOG_FAILURE'},500));
  const saved=global.fetch;t.after(()=>{global.fetch=saved;});global.fetch=f.net;
  f.db.listArtifactIntents=async()=>assert.fail('must not touch delete intents in download-only recovery');
  const install=f.db.importBundle;
  f.db.importBundle=async (bundle, opts)=>{assert.equal(opts.reconcileCanon,false);assert.equal(bundle.notes,undefined);return install(bundle,opts);};
  const result=await CS.fullSync(f.db);
  assert.equal(result.ok,false);assert.equal(result.stage,'review_download');
  assert.equal(result.artifacts.downloaded,1);assert.equal(result.artifacts.coverage.pending,0);
  assert.equal(f.states.has(CS.KEYS.LAST_SYNC),false);
});

test('unsafe worker close prevents all further artifact requests', async t=>{
  const CS=load(),f=fixture(CS),saved=global.fetch;t.after(()=>{global.fetch=saved;});global.fetch=f.net;
  f.db.getDbError=()=>({code:'DB_TRANSACTION_ABORTED'});
  f.db.recoverLocalDB=async()=>{throw Object.assign(new Error('no early unlock'),{code:'DB_STORAGE_CLOSE_FAILED'});};
  const out=await CS.fullSync(f.db);
  assert.equal(out.error,'SYNC_LOCAL_RECOVERY_FAILED');assert.equal(out.cause,'DB_STORAGE_CLOSE_FAILED');
  assert.deepEqual(f.calls,['/api/auth/me']);assert.equal(out.artifacts,null);
});


test('a page-cache transaction quarantine never initiates background recovery', async t=>{
  const CS=load(), f=fixture(CS), saved=global.fetch;t.after(()=>{global.fetch=saved;});global.fetch=f.net;
  f.db.getDbError=()=>null;
  f.db.dbQuery=async sql=>{if(sql.includes('SELECT DISTINCT item_key FROM review_log')){
    throw Object.assign(new Error('DB_TRANSACTION_ABORTED'),{code:'DB_TRANSACTION_ABORTED'});
  }return [];};
  const result=await CS.fullSync(f.db);
  assert.equal(result.cause,'DB_TRANSACTION_ABORTED');
  assert.equal(result.partial,true);assert.equal(f.recoveries(),0);
  assert.equal(f.states.has(CS.KEYS.PROJECTION_HEAL_KEY),false);
});

test('download-only fallback refuses an unbound artifact response', async t=>{
  const CS=load(), f=fixture(CS,()=>response({ok:false,error:'TEMPORARY_LOG_FAILURE'},500));
  const saved=global.fetch;t.after(()=>{global.fetch=saved;});
  global.fetch=async (raw,opts)=>{
    if(new URL(raw,'https://fixture.invalid').pathname==='/api/learner/artifacts/get'){
      assert.equal(opts.headers['X-LP-Account-Scope'],'account-fixture');
      return response({ok:true,artifact_key:'remote',payload:{texts:[{text_key:'remote'}]}},200,'other-account');
    }
    return f.net(raw);
  };
  const result=await CS.fullSync(f.db);
  assert.equal(result.artifacts.error,'ARTIFACT_ACCOUNT_CHANGED');
  assert.equal(f.keys.size,0);
});
