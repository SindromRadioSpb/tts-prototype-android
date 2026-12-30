'use strict';
// Synthetic real relay onboarding, no actual PC/account or server.
const {test}=require('node:test'),assert=require('node:assert/strict'),crypto=require('node:crypto');
const {BASE,createRelay,binding}=require('../auth/knowledge-remote.cjs');
const rand=()=>crypto.randomBytes(16).toString('hex'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
const bad=r=>assert.ok(r.status>=400,JSON.stringify(r));
function fixture(){
 let now=1_800_000_000_000;
 const active=new Set(['A-SID','B-SID']);
 const relay=createRelay({enabled:()=>true,allowedAccounts:()=>['A','B'],clock:()=>now,sessionActive:async(account,sid)=>active.has(sid)&&sid.startsWith(account)});
 const auth=(owner='A')=>({user:{id:owner,role:'owner'},session:{id:owner+'-SID'}});
 const browser=(path,body,owner='A')=>relay.handle({path,body,auth:auth(owner)});
 function pc(owner='A'){
  const pcId=rand(),profileId=rand(),keys=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),secret=crypto.randomBytes(32);
  const publicKey=keys.publicKey.export({format:'jwk'});
  function signed(path,body,nonce=crypto.randomBytes(16).toString('base64url')){
   const rawBody=Buffer.from(JSON.stringify(body)),ts=String(Math.floor(now/1000));
   const msg=Buffer.from(['LP-KR-POP1','POST',BASE+path,pcId,ts,nonce,sha(rawBody)].join('\n'));
   const sig=crypto.sign('sha256',msg,{key:keys.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
   return {path,body,rawBody,headers:{pcId,ts,nonce,sig}};
  }
  const post=(path,body)=>relay.handle(signed(path,body));
  async function start(){
   const r=await post('/pc/claim-start',{pcId,profileId,accountBinding:binding(owner),publicKey,claimHash:sha(secret)});
   assert.equal(r.status,200);return {pcId,claimId:r.body.claimId,claimSecret:secret.toString('base64url')};
  }
  return {pcId,profileId,keys,publicKey,secret,post,signed,start};
 }
 return {relay,browser,auth,active,pc,tick:ms=>now+=ms};
}
test('onboarding exact two-minute claim deadline, PC must approve before expiry even after browser submitted',async()=>{
 const f=fixture(),pc=f.pc(),code=await pc.start();
 f.tick(119999);assert.equal((await f.browser('/claim',code)).status,200);
 assert.equal((await f.browser('/devices',{})).body.devices.length,0,'pending PC must not be active');
 f.tick(1);bad(await pc.post('/pc/claim-approve',{claimId:code.claimId}));
 assert.equal((await f.browser('/devices',{})).body.devices.length,0);
 bad(await f.browser('/claim',code));
});
test('onboarding expired code cannot be replayed, fresh code requires fresh PC signed approval',async()=>{
 const f=fixture(),oldPC=f.pc(),old=await oldPC.start();
 f.tick(120000);bad(await f.browser('/claim',old));
 const nextPC=f.pc(),fresh=await nextPC.start();
 assert.notEqual(fresh.claimId,old.claimId);assert.notEqual(fresh.claimSecret,old.claimSecret);
 bad(await f.browser('/claim',{...fresh,claimId:old.claimId,claimSecret:old.claimSecret}));
 assert.equal((await f.browser('/claim',fresh)).status,200);
 assert.equal((await f.browser('/devices',{})).body.devices.length,0);
 bad(await oldPC.post('/pc/claim-approve',{claimId:fresh.claimId}));
 const poll=await nextPC.post('/pc/poll',{});assert.equal(poll.status,200);assert.ok(poll.body.events.some(e=>e.kind==='claim'));
 assert.equal((await nextPC.post('/pc/claim-approve',{claimId:fresh.claimId})).status,200);
 const list=await f.browser('/devices',{});assert.equal(list.body.devices.length,1);assert.equal(list.body.devices[0].pcId,nextPC.pcId);
 // No phone pairing has occurred merely by registering PC.
 assert.equal(f.relay.stats().phones,0);
});
test('onboarding cross-account claim, copied code, duplicate click and forged proof fail',async()=>{
 const f=fixture(),pc=f.pc(),code=await pc.start(),other=f.pc('B');
 bad(await f.browser('/claim',code,'B'));
 bad(await f.browser('/claim',{...code,claimSecret:crypto.randomBytes(32).toString('base64url')}));
 assert.equal((await f.browser('/claim',code)).status,200);
 bad(await f.browser('/claim',code));
 bad(await other.post('/pc/claim-approve',{claimId:code.claimId}));
 const req=pc.signed('/pc/claim-approve',{claimId:code.claimId});
 assert.equal((await f.relay.handle(req)).status,200);bad(await f.relay.handle(req));
 assert.equal((await f.browser('/devices',{},'B')).body.devices.length,0);
});
test('onboarding browser logout before PC approval prevents grant; nothing gets auto-approved',async()=>{
 const f=fixture(),pc=f.pc(),code=await pc.start();assert.equal((await f.browser('/claim',code)).status,200);
 f.active.delete('A-SID');
 bad(await pc.post('/pc/claim-approve',{claimId:code.claimId}));
 assert.equal((await f.browser('/devices',{})).body.devices.length,0);
});
