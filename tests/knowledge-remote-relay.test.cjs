'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {BASE,binding,createRelay,parseJson}=require('../auth/knowledge-remote.cjs');
const rid=()=>crypto.randomBytes(16).toString('hex');
const b64=n=>crypto.randomBytes(n).toString('base64url');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const keys=()=>{const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});return {key:pair.privateKey,pub:pair.publicKey.export({format:'jwk'})};};
const sign=(k,data)=>crypto.sign('sha256',data,{key:k,dsaEncoding:'ieee-p1363'}).toString('base64url');
const A={user:{id:'account-a',role:'member'},session:{id:'session-a'}}, B={user:{id:'account-b',role:'owner'},session:{id:'session-b'}};
function fixture(registry=null,fileEnabled=()=>false){
  let t=Date.now(),on=true;const sessions=new Set([A.session.id,B.session.id]),pc=keys(),phone=keys();
  const make=()=>createRelay({registry,fileEnabled,enabled:()=>on,allowedAccounts:()=>[A.user.id,B.user.id],sessionActive:async(a,s)=>sessions.has(s)&&
    ((a===A.user.id&&s===A.session.id)||(a===B.user.id&&s===B.session.id)),clock:()=>t}); let relay=make();
  const pcId=rid(),profileId=rid(),phoneId=rid(),secret=b64(32),accountBinding=binding(A.user.id);
  function request(path,b,auth=A){
    const rawBody=Buffer.from(JSON.stringify(b));return relay.handle({path,body:b,rawBody,auth});
  }
  function pcReq(path,b,{nonce=b64(16),ts=String(Math.floor(t/1000)),tamper=false,signal,target=relay}={}){
    const rawBody=Buffer.from(JSON.stringify(b));
    const sig=sign(pc.key,Buffer.from(['LP-KR-POP1','POST',BASE+path,pcId,ts,nonce,sha(rawBody)].join('\n')));
    return target.handle({path,body:b,rawBody:tamper?Buffer.from('{ }'):rawBody,headers:{pcId,ts,nonce,sig},signal});
  }
  function pcRaw(path,rawBody,{nonce=b64(16),tamper=false}={}){
    const ts=String(Math.floor(t/1000)),sig=sign(pc.key,Buffer.from(['LP-KR-POP1','POST',BASE+path,pcId,ts,nonce,sha(rawBody)].join('\n')));
    const raw=Buffer.from(rawBody);if(tamper)raw[raw.length-1]^=1;
    return relay.handle({path,body:null,rawBody:raw,headers:{pcId,ts,nonce,sig}});
  }
  async function claim(){
    const result=await pcReq('/pc/claim-start',{pcId,profileId,accountBinding,publicKey:pc.pub,claimHash:sha(Buffer.from(secret,'base64url'))});
    assert.equal(result.status,200);const claimId=result.body.claimId;
    assert.equal((await request('/claim',{pcId,claimId,claimSecret:secret},B)).status,404);
    assert.equal((await request('/claim',{pcId,claimId,claimSecret:secret})).status,200);
    assert.equal((await request('/claim',{pcId,claimId,claimSecret:secret})).status,404);
    assert.equal((await pcReq('/pc/poll',{waitVersion:1,waitMs:50})).status,400);
    assert.equal(relay.pollWaiters(),0);
    assert.equal((await pcReq('/pc/poll',{})).body.events[0].kind,'claim');
    const approved=await pcReq('/pc/claim-approve',{claimId});assert.equal(approved.status,200);assert.equal(approved.body.pollWaitVersion,1);
    return claimId;
  }
  async function pair(){
    const pEp=keys(),pcEp=keys(),pSalt=b64(32),pcSalt=b64(32);
    const com=(role,k,e,s)=>sha(JSON.stringify(['LP-KR-COMMIT1',role,pcId,profileId,phoneId,k.x,k.y,e.x,e.y,s]));
    const phoneCommit=com('phone',phone.pub,pEp.pub,pSalt),pcCommit=com('pc',pc.pub,pcEp.pub,pcSalt);
    const st=await request('/pair/start',{pcId,phoneId,phoneSigningKey:phone.pub,phoneCommit});
    assert.equal(st.status,200);const pairId=st.body.pairId;
    const pe=(kind,payload)=>pcReq('/pc/event',{kind,pcId,phoneId,pairId,payload});
    const ph=(kind,payload)=>request('/pair/message',{kind,pcId,phoneId,pairId,payload});
    assert.equal((await pcReq('/pc/poll',{})).body.events[0].kind,'pair-start');
    assert.equal((await pe('pc-commit',{pcCommit})).status,200);
    assert.equal((await request('/poll',{pcId,phoneId},B)).status,404);
    assert.equal((await request('/poll',{pcId,phoneId})).body.events[0].kind,'pc-commit');
    assert.equal((await ph('phone-reveal',{ephemeralPub:pEp.pub,salt:b64(32)})).status,400);
    assert.equal((await ph('phone-reveal',{ephemeralPub:pEp.pub,salt:pSalt})).status,200);
    assert.equal((await pcReq('/pc/poll',{})).body.events[0].kind,'phone-reveal');
    assert.equal((await pe('pc-reveal',{ephemeralPub:pcEp.pub,salt:pcSalt})).status,200);
    assert.equal((await request('/poll',{pcId,phoneId})).body.events[0].kind,'pc-reveal');
    const transcript=Buffer.from(JSON.stringify(['LP-KR-PAIR1',accountBinding,pcId,profileId,phoneId,pairId,1,phone.pub.x,phone.pub.y,
      pc.pub.x,pc.pub.y,phoneCommit,pcCommit,pEp.pub.x,pEp.pub.y,pSalt,pcEp.pub.x,pcEp.pub.y,pcSalt]));
    assert.equal((await ph('phone-confirm',{signature:sign(pc.key,transcript)})).status,400);
    assert.equal((await ph('phone-confirm',{signature:sign(phone.key,transcript)})).status,200);
    assert.equal((await pcReq('/pc/poll',{})).body.events[0].kind,'phone-confirm');
    assert.equal((await pe('pc-confirm',{signature:sign(pc.key,transcript)})).body.approved,true);
    assert.equal((await request('/poll',{pcId,phoneId})).body.events[0].kind,'pc-confirm');
  }
  async function session(){
    const ep=keys(),pcEp=keys(),sessionId=rid(),phoneNonce=b64(32),pcNonce=b64(32),expiresAt=Math.floor(t/1000)+300;
    const base=[accountBinding,pcId,profileId,phoneId,sessionId,1,expiresAt,ep.pub.x,ep.pub.y,phoneNonce];
    const phoneSig=sign(phone.key,Buffer.from(JSON.stringify(['LP-KR-SESSION-START1',...base])));
    assert.equal((await request('/session/start',{pcId,phoneId,sessionId,ephemeralPub:ep.pub,phoneNonce,phoneSig,expiresAt})).status,200);
    assert.equal((await pcReq('/pc/poll',{})).body.events[0].kind,'session-start');
    const pcSig=sign(pc.key,Buffer.from(JSON.stringify(['LP-KR-SESSION1',...base,pcEp.pub.x,pcEp.pub.y,pcNonce])));
    assert.equal((await pcReq('/pc/event',{kind:'session-accept',pcId,phoneId,sessionId,payload:{ephemeralPub:pcEp.pub,pcNonce,pcSig}})).status,200);
    assert.equal((await request('/poll',{pcId,phoneId})).body.events[0].kind,'session-accept');
    return sessionId;
  }
  return {get relay(){return relay;},restart(){relay=make();},pc,request,pcReq,pcRaw,now:()=>t,claim,pair,session,pcId,profileId,phoneId,sessions,advance:n=>t+=n,off:()=>on=false};
}
test('default OFF and strict JSON duplicate key/UTF-8 rejection',async()=>{
  assert.equal((await createRelay().handle({path:'/devices',body:{},auth:A})).status,404);
  assert.throws(()=>parseJson(Buffer.from('{"x":1,"x":2}')));
  assert.throws(()=>parseJson(Buffer.from('{"x":{"a":1,"\\u0061":2}}')));
  assert.deepEqual(parseJson(Buffer.from('{"x":[{"a":1},{"a":2}]}')),{x:[{a:1},{a:2}]});
});
test('account-bound claim, proof replay, owner isolation, fail-closed disable',async()=>{
  const f=fixture();await f.claim();
  assert.equal((await f.request('/devices',{},B)).body.devices.length,0);
  assert.equal((await f.request('/devices',null)).status,400);
  assert.equal((await f.request('/devices',{})).body.devices.length,1);
  const nonce=b64(16);
  assert.equal((await f.pcReq('/pc/poll',{},{nonce})).status,200);
  assert.equal((await f.pcReq('/pc/poll',{},{nonce})).status,401);
  assert.equal((await f.pcReq('/pc/poll',{},{tamper:true})).status,401);
  f.off();assert.equal((await f.pcReq('/pc/poll',{})).status,404);
  assert.equal(f.relay.stats().pcs,0);
});
test('pair and session cryptographic transcript, opaque queue, replay, revoke',async()=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session();
  const body={pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)};
  assert.equal((await f.request('/send',{...body,query:'private text'})).status,400);
  assert.equal((await f.request('/send',body)).status,200);
  assert.equal((await f.request('/send',body)).status,400);
  const [x,y]=await Promise.all([f.pcReq('/pc/poll',{}),f.pcReq('/pc/poll',{})]);
  assert.equal(x.body.events.length+y.body.events.length,1);
  assert.equal([...x.body.events,...y.body.events][0].payload.ciphertext,body.ciphertext);
  const response={kind:'response',pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:body.requestId,payload:{seq:0,ciphertext:b64(64)}};
  assert.equal((await f.pcReq('/pc/event',response)).status,200);
  assert.equal((await f.request('/poll',{pcId:f.pcId,phoneId:f.phoneId},B)).status,404);
  assert.equal((await f.request('/poll',{pcId:f.pcId,phoneId:f.phoneId})).body.events[0].payload.ciphertext,response.payload.ciphertext);
  assert.equal((await f.request('/revoke',{pcId:f.pcId,phoneId:f.phoneId})).status,200);
  assert.equal((await f.request('/send',{...body,requestId:rid(),seq:1})).status,404);
  assert.equal((await f.pcReq('/pc/poll',{})).body.events[0].kind,'revoked');
});
test('expired pending claim and browser logout prevent PC delivery',async()=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session();
  assert.equal((await f.request('/send',{pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)})).status,200);
  f.sessions.delete(A.session.id);
  assert.equal((await f.pcReq('/pc/poll',{})).body.events.length,0);
  f.advance(31_000);f.relay.purge();assert.equal(f.relay.stats().queued,0);
});

// The deployed path uses the real SQLite grant registry. Restart creates a new
// relay object, while only this disposable fixture database survives.
test('durable public grants restore only after fresh challenge; offline revoke and account removal persist',async()=>{
  const sqlite3=require('sqlite3'),fs=require('node:fs'),path=require('node:path');
  const {createRegistry}=require('../db/knowledgeRemoteRepo');
  const d=await new Promise((resolve,reject)=>{const db=new sqlite3.Database(':memory:',e=>e?reject(e):resolve(db));});
  const exec=sql=>new Promise((resolve,reject)=>d.exec(sql,e=>e?reject(e):resolve()));
  const all=sql=>new Promise((resolve,reject)=>d.all(sql,(e,r)=>e?reject(e):resolve(r)));
  let open=d;
  try{
    await exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT NOT NULL); INSERT INTO users VALUES ('account-a','member'),('account-b','owner');");
    await exec(fs.readFileSync(path.join(__dirname,'../migrations/151_knowledge_remote.sql'),'utf8'));
    const registry=createRegistry({getDb:()=>open});
    const f=fixture(registry);
    await f.claim();await f.pair();const sessionId=await f.session();
    const queued={pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)};
    assert.equal((await f.request('/send',queued)).status,200);
    const rows=await all("SELECT * FROM knowledge_remote_pcs");assert.equal(rows.length,1);
    assert.deepEqual(Object.keys(rows[0]).sort(),['created_at','generation','key_x','key_y','pc_id','profile_id','revoked_at','user_id']);
    const phones=await all("SELECT * FROM knowledge_remote_phones");assert.equal(phones.length,1);
    assert.deepEqual(Object.keys(phones[0]).sort(),['created_at','key_x','key_y','pc_id','phone_id','user_id']);
    f.restart();
    assert.equal(f.relay.stats().queued,0);
    assert.equal((await f.request('/devices',{})).body.devices[0].online,false);
    assert.equal((await f.request('/devices',{},B)).body.devices.length,0);
    assert.equal((await f.pcReq('/pc/poll',{})).status,401);
    assert.equal((await f.request('/send',queued)).status,409);
    const body={pcId:f.pcId,profileId:f.profileId,accountBinding:binding(A.user.id),generation:1};
    const first=await f.pcReq('/pc/restore-challenge',body);assert.equal(first.status,200);
    const oldRelay=f.relay;f.restart();
    const staleNonce=b64(16);
    const stale=await f.pcReq('/pc/restore',{...body,challenge:first.body.challenge},{nonce:staleNonce});
    assert.equal(stale.status,503);assert.deepEqual(stale.body,{ok:false,error:'KR_RESTORE_RETRY',restartChallenge:true,retryAfterMs:1000});
    assert.equal((await f.pcReq('/pc/restore',{...body,challenge:first.body.challenge},{nonce:staleNonce})).status,401);
    assert.equal((await f.request('/devices',{})).body.devices[0].online,false);
    assert.equal((await f.pcReq('/pc/restore',{...body,challenge:first.body.challenge},{tamper:true})).status,401);
    const fresh=await f.pcReq('/pc/restore-challenge',body);
    const reverse=await f.pcReq('/pc/restore',{...body,challenge:fresh.body.challenge},{target:oldRelay});
    assert.equal(reverse.status,503);assert.equal(reverse.body.restartChallenge,true);
    assert.equal(oldRelay.stats().pcs,0); // reverse cross-instance handshake grants nothing
    const restored=await f.pcReq('/pc/restore',{...body,challenge:fresh.body.challenge});
    assert.equal(restored.status,200);assert.equal(restored.body.pollWaitVersion,1);assert.equal(restored.body.phones[0].phoneId,f.phoneId);
    assert.equal((await f.pcReq('/pc/restore',{...body,challenge:fresh.body.challenge})).body.error,'KR_RESTORE_RETRY');
    assert.equal((await f.request('/devices',{})).body.devices[0].online,true);
    assert.equal((await f.pcReq('/pc/poll',{})).body.events.length,0);
    assert.equal((await f.request('/send',queued)).status,404); // no old session restored
    assert.equal((await f.pcReq('/pc/suspend',{})).status,200);
    assert.equal((await f.request('/devices',{})).body.devices[0].online,false);
    assert.equal((await f.request('/revoke',{pcId:f.pcId,phoneId:f.phoneId},B)).status,404);
    assert.equal((await f.request('/revoke',{pcId:f.pcId,phoneId:f.phoneId})).body.generation,2);
    const ch2=await f.pcReq('/pc/restore-challenge',body);
    const r2=await f.pcReq('/pc/restore',{...body,challenge:ch2.body.challenge});
    assert.equal(r2.status,200);assert.equal(r2.body.generation,2);assert.deepEqual(r2.body.phones,[]);
    assert.equal((await f.request('/send',queued)).status,404);
    open=null;
    assert.equal((await f.pcReq('/pc/poll',{})).status,503);
    assert.equal(f.relay.stats().pcs,0);
    open=d;
    const forget=await f.pcReq('/pc/restore-challenge',body); assert.equal(forget.status,200);
    assert.equal((await f.pcReq('/pc/revoke',{...body,challenge:forget.body.challenge})).body.generation,3);
    f.restart();
    const revokeNonce=b64(16);
    const revoked=await f.pcReq('/pc/restore-challenge',body,{nonce:revokeNonce});
    assert.equal(revoked.status,410);
    assert.deepEqual(revoked.body,{ok:false,error:'KR_REVOKED',pcId:f.pcId,profileId:f.profileId,
      accountBinding:binding(A.user.id),generation:3,nonce:revokeNonce});
    assert.equal((await f.pcReq('/pc/restore-challenge',body,{nonce:revokeNonce})).status,401);
    assert.equal((await f.pcReq('/pc/restore-challenge',{...body,accountBinding:binding(B.user.id)})).status,401);
    assert.equal((await f.pcReq('/pc/restore',{...body,challenge:forget.body.challenge})).status,410);
    assert.equal((await f.pcReq('/pc/restore-challenge',body,{tamper:true})).status,401);
    assert.deepEqual((await f.request('/devices',{})).body.devices,[]);
    assert.equal((await all("SELECT generation,revoked_at FROM knowledge_remote_pcs"))[0].generation,3);
    await exec("DELETE FROM users WHERE id='account-a'");
    assert.equal((await all("SELECT * FROM knowledge_remote_pcs")).length,0);
    assert.equal((await all("SELECT * FROM knowledge_remote_phones")).length,0);
    assert.equal((await f.pcReq('/pc/restore-challenge',body)).status,401); // account deleted, no positive proof record
    assert.equal((await f.request('/devices',{})).body.devices.length,0);
  }finally{await new Promise(resolve=>d.close(resolve));}
});

// End-to-end server control and binary state, using signed synthetic PC
// packets/ciphertext only. Real AEAD and TLS are independently covered.
test('R2 file-open bound to delivered control request, binary proof/ack/logout and default gate',async()=>{
  let on=true;const f=fixture(null,()=>on);
  await f.claim();await f.pair();const sessionId=await f.session();
  const r={pcId:f.pcId,phoneId:f.phoneId,sessionId,transferId:rid()},requestId=rid();
  const b={...r,requestId,totalBytes:1,chunkBytes:262144,count:1,expiresAt:Math.floor(f.now()/1000)+200};
  assert.equal((await f.pcReq('/pc/file-open',b)).status,404);
  assert.equal((await f.request('/send',{pcId:r.pcId,phoneId:r.phoneId,sessionId,requestId,seq:0,ciphertext:b64(32)})).status,200);
  assert.equal((await f.pcReq('/pc/file-open',b)).status,404);
  const req=(await f.pcReq('/pc/poll',{})).body.events[0];assert.equal(req.payload.requestId,requestId);
  assert.equal((await f.pcReq('/pc/file-open',b)).status,200);
  assert.equal((await f.request('/file-ready',r)).status,409);
  assert.equal((await f.pcReq('/pc/event',{kind:'response',pcId:r.pcId,phoneId:r.phoneId,sessionId,requestId,payload:{seq:0,ciphertext:b64(32)}})).status,200);
  assert.equal((await f.request('/poll',{pcId:r.pcId,phoneId:r.phoneId})).body.events[0].kind,'response');
  assert.equal((await f.request('/file-ready',r,B)).status,404);
  assert.equal((await f.request('/file-ready',r)).status,200);
  const ready=(await f.pcReq('/pc/poll',{})).body.events[0];assert.equal(ready.kind,'file-ready');assert.deepEqual(ready.payload,r);
  assert.equal((await f.request('/file-pull',{...r,expectedIndex:0})).status,204);
  const raw=Buffer.alloc(87,0xa5);raw.write('KRF2');Buffer.from(r.transferId,'hex').copy(raw,4);
  Buffer.from(r.phoneId,'hex').copy(raw,20);Buffer.from(sessionId,'hex').copy(raw,36);raw.writeBigUInt64BE(1n,52);
  raw.writeUInt32BE(0,60);raw.writeUInt16BE(1,64);raw.writeUInt32BE(17,66);
  const nonce=b64(16);
  assert.equal((await f.pcRaw('/pc/file-put',raw,{tamper:true})).status,401);
  assert.equal((await f.pcRaw('/pc/file-put',raw,{nonce})).status,200);
  assert.equal((await f.pcRaw('/pc/file-put',raw,{nonce})).status,401);
  assert.equal((await f.request('/file-pull',{...r,expectedIndex:0},B)).status,404);
  const delivered=await f.request('/file-pull',{...r,expectedIndex:0});
  assert.equal(delivered.status,200);assert.ok(delivered.binary.equals(raw));assert.equal(f.relay.canDeliver(delivered),true);
  assert.equal((await f.request('/file-pull',{...r,expectedIndex:0})).status,409);
  const done=await f.request('/file-ack',{...r,nextIndex:1});assert.deepEqual(done.body,{ok:true,nextAck:1,done:true});
  const ack=(await f.pcReq('/pc/poll',{})).body.events[0];assert.deepEqual(ack.payload,{...r,nextIndex:1});
  assert.equal(f.relay.canDeliver(delivered),false);assert.equal(f.relay.stats().filePendingBytes,0);
  // Open a second distinct consent, then invalidate owner session before binary delivery.
  const r2={...r,transferId:rid()},req2=rid();
  assert.equal((await f.request('/send',{pcId:r.pcId,phoneId:r.phoneId,sessionId,requestId:req2,seq:1,ciphertext:b64(32)})).status,200);
  await f.pcReq('/pc/poll',{});
  assert.equal((await f.pcReq('/pc/file-open',{...b,...r2,requestId:req2})).status,200);
  assert.equal((await f.pcReq('/pc/event',{kind:'response',pcId:r.pcId,phoneId:r.phoneId,sessionId,requestId:req2,payload:{seq:1,ciphertext:b64(32)}})).status,200);
  assert.equal((await f.request('/file-ready',r2)).status,200);
  await f.pcReq('/pc/poll',{});
  const raw2=Buffer.from(raw);Buffer.from(r2.transferId,'hex').copy(raw2,4);
  assert.equal((await f.pcRaw('/pc/file-put',raw2)).status,200);
  f.sessions.delete(A.session.id);
  assert.equal((await f.request('/file-pull',{...r2,expectedIndex:0})).status,404);
  assert.equal(f.relay.stats().filePendingBytes,0);
  on=false;assert.equal((await f.request('/file-ready',r2)).status,404);
  assert.equal((await f.request('/devices',{})).status,200);
});


const delay=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function untilWait(f){
  const deadline=Date.now()+1000;
  while(f.relay.pollWaiters()!==1&&Date.now()<deadline)await delay(1);
  assert.equal(f.relay.pollWaiters(),1,'waiter must register');
}
const longPoll={waitVersion:1,waitMs:2500};
test('wakeable signed PC poll releases global chain, delivers once and preserves replay caps',async()=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session();
  const nonce=b64(16),pending=f.pcReq('/pc/poll',longPoll,{nonce});await untilWait(f);
  const unrelated=await Promise.race([f.request('/devices',{},B),delay(500).then(()=>null)]);
  assert.equal(unrelated?.status,200,'unrelated account must not wait for long poll');
  assert.equal((await f.pcReq('/pc/poll',longPoll,{nonce})).status,401);
  assert.equal((await f.pcReq('/pc/poll',{})).status,429);
  const body={pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)};
  const start=performance.now();assert.equal((await f.request('/send',body)).status,200);
  const x=await Promise.race([pending,delay(500).then(()=>null)]);
  assert.equal(x?.status,200);assert.equal(x.body.events.length,1);assert.equal(x.body.events[0].payload.ciphertext,body.ciphertext);
  assert.ok(performance.now()-start<500);assert.equal(f.relay.pollWaiters(),0);
  assert.equal((await f.pcReq('/pc/poll',{})).body.events.length,0);
});
test('wait shape, timeout, HTTP abort signal, revoke/suspend/disable cleanup',async()=>{
  const f=fixture();await f.claim();await f.pair();await f.session();
  for(const bad of [{waitVersion:1,waitMs:5001},{waitVersion:2,waitMs:1},{waitVersion:1,waitMs:0},{waitVersion:1,waitMs:1.1},{waitVersion:1,waitMs:20,extra:true}])
    assert.equal((await f.pcReq('/pc/poll',bad)).status,400);
  assert.equal((await f.pcReq('/pc/poll',longPoll,{tamper:true})).status,401);
  assert.equal(f.relay.pollWaiters(),0);
  const t=performance.now();const timeout=await f.pcReq('/pc/poll',{waitVersion:1,waitMs:60});
  assert.equal(timeout.status,200);assert.deepEqual(timeout.body.events,[]);assert.ok(performance.now()-t>=45);assert.equal(f.relay.pollWaiters(),0);
  const controller=new AbortController(),pending=f.pcReq('/pc/poll',longPoll,{signal:controller.signal});await untilWait(f);controller.abort();
  assert.equal((await pending).status,404);assert.equal(f.relay.pollWaiters(),0);
  const revoke=f.pcReq('/pc/poll',longPoll);await untilWait(f);assert.equal((await f.request('/revoke',{pcId:f.pcId,phoneId:f.phoneId})).status,200);
  const notice=await revoke;assert.equal(notice.status,200);assert.equal(notice.body.generation,2);assert.equal(notice.body.events.length,1);assert.equal(notice.body.events[0].kind,'revoked');assert.equal(f.relay.pollWaiters(),0);
  assert.equal((await f.pcReq('/pc/poll',{})).body.events.length,0);
  const suspend=f.pcReq('/pc/poll',longPoll);await untilWait(f);assert.equal((await f.pcReq('/pc/suspend',{})).status,200);
  assert.equal((await suspend).status,404);assert.equal(f.relay.pollWaiters(),0);
  const z=fixture();await z.claim();const p=z.pcReq('/pc/poll',longPoll);await untilWait(z);z.off();z.relay.purge();
  assert.equal((await p).status,404);assert.equal(z.relay.pollWaiters(),0);
  const q=fixture();await q.claim();const pendingClear=q.pcReq('/pc/poll',longPoll);await untilWait(q);q.relay.clear();
  assert.equal((await pendingClear).status,404);assert.equal(q.relay.pollWaiters(),0);
});
test('session expiry/logout while waiting cannot release request payload',async()=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session();
  const p=f.pcReq('/pc/poll',longPoll);await untilWait(f);
  f.sessions.delete(A.session.id);
  // send route may reject immediately or queue a still-authenticated
  // synthetic assertion; in either case the PC revalidates the SID.
  const r=await f.request('/send',{pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)});
  if(r.status!==200){f.relay.clear();assert.equal((await p).status,404);}
  else {const x=await p;assert.equal(x.status,200);assert.ok(x.body.events.every(e=>e.kind!=='request'));}
  assert.equal(f.relay.pollWaiters(),0);
});
test('synthetic signed relay enqueue-to-wake measurement, 20 sequential requests',async t=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session(),durations=[];
  for(let seq=0;seq<20;seq++){
    const p=f.pcReq('/pc/poll',longPoll);await untilWait(f);
    const body={pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq,ciphertext:b64(32)};
    const started=performance.now();assert.equal((await f.request('/send',body)).status,200);
    const got=await p;durations.push(performance.now()-started);assert.equal(got.body.events[0].payload.requestId,body.requestId);
    assert.equal((await f.pcReq('/pc/event',{kind:'response',pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:body.requestId,payload:{seq,ciphertext:b64(32)}})).status,200);
    assert.equal((await f.request('/poll',{pcId:f.pcId,phoneId:f.phoneId})).status,200);
  }
  durations.sort((a,b)=>a-b);
  t.diagnostic(JSON.stringify({n:durations.length,p50Ms:durations[9].toFixed(3),p95Ms:durations[18].toFixed(3),maxMs:durations[19].toFixed(3),scope:'synthetic signed in-process relay enqueue-to-wake; not WAN'}));
  assert.equal(f.relay.pollWaiters(),0);
});

test('aborted wake does not consume a later event; PC deadline expires waiter',async()=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session();
  const c=new AbortController(),p=f.pcReq('/pc/poll',longPoll,{signal:c.signal});await untilWait(f);c.abort();
  const body={pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)};
  assert.equal((await f.request('/send',body)).status,200);
  assert.equal((await p).status,404);
  const delivered=await f.pcReq('/pc/poll',{});assert.equal(delivered.body.events.length,1);assert.equal(delivered.body.events[0].payload.requestId,body.requestId);
  assert.equal((await f.pcReq('/pc/poll',{})).body.events.length,0);
  const waiting=f.pcReq('/pc/poll',longPoll);await untilWait(f);f.advance(24*60*60_000+1);f.relay.purge();
  assert.equal((await waiting).status,404);assert.equal(f.relay.pollWaiters(),0);
});

test('rate-safe markers only for pre-mutation operations; unchanged account ceiling and exact send replay',async()=>{
  const f=fixture();await f.claim();await f.pair();const sessionId=await f.session();
  let accountLimit;for(let i=0;i<200;i++){const r=await f.request('/devices',{});if(r.status===429){accountLimit=r;break;}}
  assert.ok(accountLimit);assert.equal(accountLimit.body.retrySafe,undefined,'discovery not auto retried');
  const packet={pcId:f.pcId,phoneId:f.phoneId,sessionId,requestId:rid(),seq:0,ciphertext:b64(32)};
  const denied=await f.request('/send',packet);assert.equal(denied.status,429);assert.equal(denied.body.error,'KR_RATE');assert.equal(denied.body.retrySafe,true);assert.ok(denied.body.retryAfterMs>=1000&&denied.body.retryAfterMs<=60000);assert.equal(f.relay.stats().queued,0);
  f.advance(60_001);assert.equal((await f.pcReq('/pc/poll',{})).status,200);
  assert.equal((await f.request('/send',packet)).status,200);
  assert.equal((await f.request('/send',packet)).status,400,'accepted send never replays');
  assert.equal((await f.pcReq('/pc/poll',{})).body.events[0].payload.requestId,packet.requestId);
});


test('authenticated whole-file capability is exact, default off, independent of PC permission',async()=>{
  let on=false;const relay=createRelay({enabled:()=>true,fileEnabled:()=>on,allowedAccounts:()=>[A.user.id],sessionActive:async(a,s)=>a===A.user.id&&s===A.session.id});
  const request=(body,auth=A)=>relay.handle({path:'/capabilities',body,rawBody:Buffer.from(JSON.stringify(body)),auth});
  assert.deepEqual((await request({})).body,{ok:true,capabilities:{wholeFile:false}});
  assert.equal((await request({},B)).status,404);
  assert.equal((await request({},null)).status,401);
  assert.equal((await request({},{...A,session:{id:'stale'}})).status,401);
  assert.equal((await request({pcId:'a'.repeat(32)})).status,400);
  on='1';assert.deepEqual((await request({})).body,{ok:true,capabilities:{wholeFile:false}});
  on=true;assert.deepEqual((await request({})).body,{ok:true,capabilities:{wholeFile:true}});
  on=false;assert.deepEqual((await request({})).body,{ok:true,capabilities:{wholeFile:false}});
});
