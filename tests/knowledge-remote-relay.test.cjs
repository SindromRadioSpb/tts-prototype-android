'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {BASE,binding,createRelay,parseJson}=require('../auth/knowledge-remote.cjs');
const rid=()=>crypto.randomBytes(16).toString('hex');
const b64=n=>crypto.randomBytes(n).toString('base64url');
const sha=x=>crypto.createHash('sha256').update(x).digest('hex');
const keys=()=>{const pair=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});return {key:pair.privateKey,pub:pair.publicKey.export({format:'jwk'})};};
const sign=(k,data)=>crypto.sign('sha256',data,{key:k,dsaEncoding:'ieee-p1363'}).toString('base64url');
const A={user:{id:'account-a',role:'member'},session:{id:'session-a'}}, B={user:{id:'account-b',role:'owner'},session:{id:'session-b'}};
function fixture(registry=null){
  let t=Date.now(),on=true;const sessions=new Set([A.session.id,B.session.id]),pc=keys(),phone=keys();
  const make=()=>createRelay({registry,enabled:()=>on,allowedAccounts:()=>[A.user.id,B.user.id],sessionActive:async(a,s)=>sessions.has(s)&&
    ((a===A.user.id&&s===A.session.id)||(a===B.user.id&&s===B.session.id)),clock:()=>t}); let relay=make();
  const pcId=rid(),profileId=rid(),phoneId=rid(),secret=b64(32),accountBinding=binding(A.user.id);
  function request(path,b,auth=A){
    const rawBody=Buffer.from(JSON.stringify(b));return relay.handle({path,body:b,rawBody,auth});
  }
  function pcReq(path,b,{nonce=b64(16),ts=String(Math.floor(t/1000)),tamper=false}={}){
    const rawBody=Buffer.from(JSON.stringify(b));
    const sig=sign(pc.key,Buffer.from(['LP-KR-POP1','POST',BASE+path,pcId,ts,nonce,sha(rawBody)].join('\n')));
    return relay.handle({path,body:b,rawBody:tamper?Buffer.from('{ }'):rawBody,headers:{pcId,ts,nonce,sig}});
  }
  async function claim(){
    const result=await pcReq('/pc/claim-start',{pcId,profileId,accountBinding,publicKey:pc.pub,claimHash:sha(Buffer.from(secret,'base64url'))});
    assert.equal(result.status,200);const claimId=result.body.claimId;
    assert.equal((await request('/claim',{pcId,claimId,claimSecret:secret},B)).status,404);
    assert.equal((await request('/claim',{pcId,claimId,claimSecret:secret})).status,200);
    assert.equal((await request('/claim',{pcId,claimId,claimSecret:secret})).status,404);
    assert.equal((await pcReq('/pc/poll',{})).body.events[0].kind,'claim');
    assert.equal((await pcReq('/pc/claim-approve',{claimId})).status,200);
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
  return {get relay(){return relay;},restart(){relay=make();},pc,request,pcReq,claim,pair,session,pcId,profileId,phoneId,sessions,advance:n=>t+=n,off:()=>on=false};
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
    f.restart();
    assert.equal((await f.pcReq('/pc/restore',{...body,challenge:first.body.challenge})).status,401);
    const fresh=await f.pcReq('/pc/restore-challenge',body);
    const restored=await f.pcReq('/pc/restore',{...body,challenge:fresh.body.challenge});
    assert.equal(restored.status,200);assert.equal(restored.body.phones[0].phoneId,f.phoneId);
    assert.equal((await f.pcReq('/pc/restore',{...body,challenge:fresh.body.challenge})).status,401);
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
    assert.equal((await f.pcReq('/pc/restore-challenge',body)).status,401);
    assert.deepEqual((await f.request('/devices',{})).body.devices,[]);
    assert.equal((await all("SELECT generation,revoked_at FROM knowledge_remote_pcs"))[0].generation,3);
    await exec("DELETE FROM users WHERE id='account-a'");
    assert.equal((await all("SELECT * FROM knowledge_remote_pcs")).length,0);
    assert.equal((await all("SELECT * FROM knowledge_remote_phones")).length,0);
    assert.equal((await f.request('/devices',{})).body.devices.length,0);
  }finally{await new Promise(resolve=>d.close(resolve));}
});
