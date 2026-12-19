'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const locate = () => { const p=require.resolve('../public/js/cloud-sync.js'); delete require.cache[p]; return require(p); };
const CS = locate();
const stamp = '2026-12-19T01:00:00Z';
const session = { user: { id: 'synthetic' }, consents: { cloud_texts: { granted: true, version: CS.CLOUD_TEXTS_CONSENT_VERSION } } };
const reply = (status, data, retryAfter) => ({ status, json: async () => data, headers: { get: () => retryAfter } });

function fixture(n, cap, { remainsLimited = false, failIndex = -1, retryAfter = '0', conflictOnRenewal = false, editedOnRenewal = false, importFails = false } = {}) {
  const keys=Array.from({length:n},(_,i)=>'fixture-'+i.toString().padStart(4,'0'));
  const installed=new Map(), state=new Map(), attempts=[];
  let renewals=0, consumed=0;
  const net=async raw=>{
    const u=new URL(raw, 'https://localhost.invalid');
    const key=u.searchParams.get('key');
    if (u.pathname==='/api/auth/me') {
      renewals++;
      if (editedOnRenewal) installed.set(attempts.at(-1), '2026-12-20T00:00:00Z');
      if (!remainsLimited) consumed=0;
      return reply(200,{ok:true,user:{id:conflictOnRenewal?'other-account':session.user.id}});
    }
    if (u.pathname==='/api/learner/artifacts'){
      consumed++;
      return reply(200,{ok:true,rows:keys.map(artifact_key=>({artifact_key,updated_at:stamp}))});
    }
    assert.equal(u.pathname,'/api/learner/artifacts/get');
    attempts.push(key);
    if (++consumed>cap) return reply(429,{ok:false},retryAfter);
    if (key===keys[failIndex]) return reply(500,{ok:false});
    return reply(200,{ok:true,artifact_key:key,payload:{texts:[{text_key:key}]}});
  };
  const db={
    listOwnTextsForSync:async()=>Array.from(installed,([text_key,updated_at])=>({id:text_key,text_key,updated_at})),
    exportBundle:async()=>{throw Error('Unexpected export')},
    getSyncState:async k=>state.get(k), setSyncState:async(k,v)=>state.set(k,v),
    importBundle:async p=>{if(importFails)throw Error('Local store');installed.set(p.texts[0].text_key,stamp);return {imported:1}},
  };
  return { keys, installed, attempts, db, net, renewals:()=>renewals, nextWindow(){consumed=0} };
}
async function run(f) {
  const saved=global.fetch;global.fetch=f.net;
  f.engine ||= locate();
  try {return await f.engine.syncArtifacts(f.db,session,{auto:true})} finally {global.fetch=saved}
}

test('transient bulk limit resumes the same pending artifact only once', async()=>{
  const f=fixture(4,3);const result=await run(f);
  assert.equal(result.ok,true);assert.equal(result.downloaded,4);assert.equal(f.renewals(),1);
  assert.deepEqual(f.attempts,[f.keys[0],f.keys[1],f.keys[2],f.keys[2],f.keys[3]]);
});
test('a 391-artifact restore respects the 240 budget and does not silently omit files',async()=>{
  const f=fixture(391,240);const result=await run(f);
  assert.equal(result.ok,true);assert.equal(result.downloaded,391);
  assert.equal(f.renewals(),1);assert.equal(f.attempts.length,392);assert.equal(f.installed.size,391);
});
test('sustained limit stops this pass; next pass preserves and skips imported rows',async()=>{
  const f=fixture(4,3,{remainsLimited:true});const result=await run(f);
  assert.equal(result.ok,false);assert.equal(result.error,'ARTIFACT_DOWNLOAD_RATE_LIMITED');
  assert.deepEqual(f.attempts,[f.keys[0],f.keys[1],f.keys[2],f.keys[2]]);
  f.attempts.length=0;f.nextWindow();const later=await run(f);
  assert.equal(later.ok,true);assert.equal(later.downloaded,2);
  assert.deepEqual(f.attempts,f.keys.slice(2));
});
test('an unrelated 500 or local import fault is reported, without inventing completion',async()=>{
  const f=fixture(3,240,{failIndex:1});const result=await run(f);
  assert.equal(result.ok,false);assert.equal(result.downloaded,2);
  assert.deepEqual(result.failed,[{key:f.keys[1],error:'ARTIFACT_GET_HTTP_500'}]);
  const g=fixture(1,240,{importFails:true});const local=await run(g);
  assert.equal(local.ok,false);assert.equal(local.failed[0].error,'ARTIFACT_LOCAL_IMPORT_FAILED');
});
test('account changes during rate wait stop without importing under the new account',async()=>{
  const f=fixture(3,2,{conflictOnRenewal:true});const result=await run(f);
  assert.equal(result.error,'ARTIFACT_ACCOUNT_CHANGED');assert.equal(f.installed.size,1);
  assert.deepEqual(f.attempts,f.keys.slice(0,2));
});
test('a newer edit made locally while waiting is not overwritten',async()=>{
  const f=fixture(3,2,{editedOnRenewal:true});const result=await run(f);
  assert.equal(result.ok,true);assert.equal(f.installed.get(f.keys[1]),'2026-12-20T00:00:00Z');
  assert.deepEqual(f.attempts,f.keys);
});
test('645 queued texts converge over multiple rate windows without refetching committed items', async()=>{
  const f=fixture(645,240,{remainsLimited:true});
  const first=await run(f);
  assert.equal(first.ok,false);assert.equal(first.coverage.pending,406);
  f.attempts.length=0;f.nextWindow();
  const second=await run(f);
  assert.equal(second.ok,false);assert.equal(second.coverage.pending,167);
  assert.equal(f.attempts[0],f.keys[239]);
  f.attempts.length=0;f.nextWindow();
  const last=await run(f);
  assert.equal(last.ok,true);assert.deepEqual(last.coverage,{total:645,pending:0});
  assert.equal(last.downloaded,167);assert.deepEqual(f.attempts,f.keys.slice(478));
  f.attempts.length=0;f.nextWindow();
  const synced=await run(f);
  assert.equal(synced.ok,true);assert.deepEqual(synced.coverage,{total:645,pending:0});assert.deepEqual(f.attempts,[]);
});

test('a long Retry-After is not overridden',async()=>{
  const f=fixture(3,2,{retryAfter:'120'});const result=await run(f);
  assert.equal(f.renewals(),0);assert.equal(result.retryAfterMs,120000);assert.equal(result.ok,false);
  f.attempts.length=0; const early=await run(f);
  assert.equal(early.error,'ARTIFACT_DOWNLOAD_RATE_LIMITED');
  assert.deepEqual(f.attempts,[]);
});

test('a concurrent import that is already current counts as reconciled',async()=>{
  const f=fixture(1,240);
  f.db.importBundle=async p=>{ f.installed.set(p.texts[0].text_key,stamp); return {skipped:1}; };
  const result=await run(f);
  assert.equal(result.ok,true); assert.equal(result.downloaded,0);
  assert.deepEqual(result.coverage,{total:1,pending:0});
});
