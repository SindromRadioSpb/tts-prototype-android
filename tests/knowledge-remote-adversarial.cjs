'use strict';
// Independent security fixture: synthetic keys, account IDs and data only.
const {test}=require('node:test');
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const {BASE,createRelay,binding}=require('../auth/knowledge-remote.cjs');
const hash=b=>crypto.createHash('sha256').update(b).digest('hex');
const id=()=>crypto.randomBytes(16).toString('hex');
const key=()=>crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'});
const pub=k=>k.publicKey.export({format:'jwk'});
const bad=r=>assert.ok(r.status>=400, JSON.stringify(r));

function fixture(registry){
  let now=1_800_000_000_000,enabled=true;
  const active=new Set(['A-SESSION','B-SESSION']);
  const newRelay=reg=>createRelay({registry:reg,enabled:()=>enabled,allowedAccounts:()=>['fixture-A','fixture-B'],
    sessionActive:async(account,sid)=>active.has(sid)&&sid.startsWith(account.endsWith('A')?'A':'B'),
    clock:()=>now});
  let relay=newRelay(registry);
  const pcId=id(),profileId=id(),keys=key(),phone=key(),phoneId=id();
  const secret=crypto.randomBytes(32);
  const auth=(owner='A')=>({user:{id:'fixture-'+owner,role:'owner'},session:{id:owner+'-SESSION'}});
  const browser=(path,body,owner='A')=>relay.handle({path,body,auth:auth(owner)});
  function signed(path,body,{signer=keys,ts=String(Math.floor(now/1000)),nonce=crypto.randomBytes(16).toString('base64url'),signPath=path,signBody=body}={}){
    const signRaw=Buffer.from(JSON.stringify(signBody));
    const message=Buffer.from(['LP-KR-POP1','POST',BASE+signPath,pcId,ts,nonce,hash(signRaw)].join('\n'));
    const sig=crypto.sign('sha256',message,{key:signer.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
    return {path,body,rawBody:Buffer.from(JSON.stringify(body)),headers:{ts,nonce,sig,pcId}};
  }
  const pc=(path,body,opts)=>relay.handle(signed(path,body,opts));
  const claimBody={pcId,profileId,accountBinding:binding('fixture-A'),publicKey:pub(keys),claimHash:hash(secret)};
  async function register(){
    const start=await pc('/pc/claim-start',claimBody);
    assert.equal(start.status,200);
    const claimId=start.body.claimId,claim={pcId,claimId,claimSecret:secret.toString('base64url')};
    assert.equal((await browser('/claim',claim)).status,200);
    assert.equal((await pc('/pc/claim-approve',{claimId})).status,200);
    return claim;
  }
  function tick(ms){now+=ms;}
  return {get relay(){return relay;},restart(reg=registry){relay=newRelay(reg);return relay;},auth,browser,pc,signed,register,claimBody,secret,keys,phone,pcId,profileId,phoneId,active,tick,disable:()=>enabled=false};
}
test('E01 default disabled and explicit disable clears volatile registry',async()=>{
  bad(await createRelay().handle({path:'/devices',body:{}}));
  const f=fixture();await f.register();f.disable();bad(await f.browser('/devices',{}));assert.equal(f.relay.stats().pcs,0);
});
test('E03 account B cannot enumerate, claim, pair, poll or revoke account A',async()=>{
  const f=fixture();
  const r=await f.pc('/pc/claim-start',f.claimBody);assert.equal(r.status,200);
  const claim={pcId:f.pcId,claimId:r.body.claimId,claimSecret:f.secret.toString('base64url')};
  bad(await f.browser('/claim',claim,'B'));
  assert.equal((await f.browser('/claim',claim)).status,200);
  assert.equal((await f.pc('/pc/claim-approve',{claimId:r.body.claimId})).status,200);
  assert.equal((await f.browser('/devices',{},'B')).body.devices.length,0);
  assert.equal((await f.browser('/devices',{})).body.devices.length,1);
  for(const [path,body] of [['/revoke',{pcId:f.pcId}],['/poll',{pcId:f.pcId,phoneId:f.phoneId}],
    ['/pair/start',{pcId:f.pcId,phoneId:f.phoneId,phoneSigningKey:pub(f.phone),phoneCommit:'a'.repeat(64)}]])
      bad(await f.browser(path,body,'B'));
  bad(await f.browser('/devices',{owner:'fixture-A'},'B'));
});
test('E04 forged PC proof wrong key/body/path/expired/future and exact replay',async()=>{
  const f=fixture();await f.register();
  bad(await f.pc('/pc/poll',{}, {signer:key()}));
  bad(await f.pc('/pc/poll',{}, {signPath:'/pc/revoke'}));
  bad(await f.pc('/pc/poll',{}, {signBody:{tampered:true}}));
  bad(await f.pc('/pc/poll',{}, {ts:'1'}));
  bad(await f.pc('/pc/poll',{}, {ts:'9999999999'}));
  const req=f.signed('/pc/poll',{});assert.equal((await f.relay.handle(req)).status,200);
  bad(await f.relay.handle(req));
});
test('E05 expired, wrong, consumed enrollment code rejected',async()=>{
  const f=fixture();const r=await f.pc('/pc/claim-start',f.claimBody);assert.equal(r.status,200);
  const claim={pcId:f.pcId,claimId:r.body.claimId,claimSecret:f.secret.toString('base64url')};
  bad(await f.browser('/claim',{...claim,claimSecret:crypto.randomBytes(32).toString('base64url')}));
  assert.equal((await f.browser('/claim',claim)).status,200);bad(await f.browser('/claim',claim));
  f.tick(121000);bad(await f.pc('/pc/claim-approve',{claimId:r.body.claimId}));
  assert.equal((await f.browser('/devices',{})).body.devices.length,0);
});
test('E19 account logout after claim, before approval, fails closed',async()=>{
  const f=fixture();const r=await f.pc('/pc/claim-start',f.claimBody);assert.equal(r.status,200);
  assert.equal((await f.browser('/claim',{pcId:f.pcId,claimId:r.body.claimId,claimSecret:f.secret.toString('base64url')})).status,200);
  f.active.delete('A-SESSION');bad(await f.pc('/pc/claim-approve',{claimId:r.body.claimId}));
});
test('E10/E11 revoke or offline prevents new pairing; queued events purged',async()=>{
  const f=fixture();await f.register();
  f.tick(61000);
  const pair={pcId:f.pcId,phoneId:f.phoneId,phoneSigningKey:pub(f.phone),phoneCommit:'a'.repeat(64)};
  bad(await f.browser('/pair/start',pair));
  assert.equal((await f.pc('/pc/poll',{})).status,200);
  const r=await f.browser('/pair/start',pair);assert.equal(r.status,200);
  assert.ok(f.relay.stats().queued>=1);
  assert.equal((await f.browser('/revoke',{pcId:f.pcId,phoneId:f.phoneId})).status,200);
  const afterRevoke=await f.pc('/pc/poll',{});assert.equal(afterRevoke.status,200);assert.ok(afterRevoke.body.events.every(e=>e.kind==='revoked'));assert.equal(f.relay.stats().queued,0);
  bad(await f.browser('/poll',{pcId:f.pcId,phoneId:f.phoneId}));
  assert.equal((await f.browser('/revoke',{pcId:f.pcId})).status,200);assert.equal(f.relay.stats().pcs,0);
  bad(await f.pc('/pc/poll',{}));
});
test('E06 pending enrollment cannot initiate a session; expiry removes pending state',async()=>{
  const f=fixture();await f.register();
  const r=await f.browser('/pair/start',{pcId:f.pcId,phoneId:f.phoneId,phoneSigningKey:pub(f.phone),phoneCommit:'a'.repeat(64)});
  assert.equal(r.status,200);
  bad(await f.browser('/session/start',{pcId:f.pcId,phoneId:f.phoneId,sessionId:id(),ephemeralPub:pub(key()),phoneNonce:crypto.randomBytes(16).toString('base64url'),phoneSig:crypto.randomBytes(64).toString('base64url'),expiresAt:1_800_000_010}));
  f.tick(121000);f.relay.purge();assert.equal(f.relay.stats().phones,0);
});

async function paired(registry){
  const f=fixture(registry),kr=await import('../public/js/knowledge/remote-crypto.mjs');
  await f.register();
  const phoneEphemeral=key(),pcEphemeral=key(),phoneSalt=kr.randomSecret(),pcSalt=kr.randomSecret();
  const ctx={pcId:f.pcId,profileId:f.profileId,phoneId:f.phoneId,accountBinding:binding('fixture-A'),generation:1};
  const phonePub=pub(f.phone),pcPub=pub(f.keys);
  const phoneCommit=await kr.commitPair('phone',ctx,phonePub,pub(phoneEphemeral),phoneSalt);
  const pcCommit=await kr.commitPair('pc',ctx,pcPub,pub(pcEphemeral),pcSalt);
  const start=await f.browser('/pair/start',{pcId:f.pcId,phoneId:f.phoneId,phoneSigningKey:phonePub,phoneCommit});
  assert.equal(start.status,200);
  ctx.pairId=start.body.pairId;
  const route={pcId:f.pcId,phoneId:f.phoneId,pairId:ctx.pairId};
  const pe=(kind,payload)=>f.pc('/pc/event',{...route,kind,payload});
  const me=(kind,payload)=>f.browser('/pair/message',{...route,kind,payload});
  await f.pc('/pc/poll',{});
  assert.equal((await pe('pc-commit',{pcCommit})).status,200);
  bad(await me('phone-reveal',{ephemeralPub:pub(key()),salt:phoneSalt}));
  assert.equal((await me('phone-reveal',{ephemeralPub:pub(phoneEphemeral),salt:phoneSalt})).status,200);
  assert.equal((await pe('pc-reveal',{ephemeralPub:pub(pcEphemeral),salt:pcSalt})).status,200);
  const tuple=kr.pairTranscript(ctx,{signingKey:phonePub,commit:phoneCommit,ephemeralPub:pub(phoneEphemeral),salt:phoneSalt},
    {signingKey:pcPub,commit:pcCommit,ephemeralPub:pub(pcEphemeral),salt:pcSalt});
  function sig(k,t){return crypto.sign('sha256',Buffer.from(JSON.stringify(t)),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');}
  bad(await me('phone-confirm',{signature:sig(key(),tuple)}));
  assert.equal((await me('phone-confirm',{signature:sig(f.phone,tuple)})).body.approved,false);
  assert.equal((await pe('pc-confirm',{signature:sig(f.keys,tuple)})).body.approved,true);
  await f.pc('/pc/poll',{});await f.browser('/poll',{pcId:f.pcId,phoneId:f.phoneId});
  const sessionId=id(),ephemeralPub=pub(key()),phoneNonce=kr.randomSecret(),pcNonce=kr.randomSecret(),expiresAt=1_800_000_300;
  const sessionCtx={...ctx,sessionId};
  const pcSessionEphemeral=pub(key());
  const sessionRoute={pcId:f.pcId,phoneId:f.phoneId,sessionId};
  const startTuple=kr.sessionStartTuple(sessionCtx,ephemeralPub,phoneNonce,expiresAt);
  const sbody={...sessionRoute,ephemeralPub,phoneNonce,expiresAt,phoneSig:sig(f.phone,startTuple)};
  assert.equal((await f.browser('/session/start',sbody)).status,200);
  bad(await f.browser('/session/start',sbody)); // used session ID
  const finish=kr.sessionTranscript(sessionCtx,ephemeralPub,phoneNonce,pcSessionEphemeral,pcNonce,expiresAt);
  const approve={...sessionRoute,kind:'session-accept',payload:{ephemeralPub:pcSessionEphemeral,pcNonce,pcSig:sig(f.keys,finish)}};
  bad(await f.pc('/pc/event',{...approve,payload:{...approve.payload,pcSig:sig(key(),finish)}}));
  assert.equal((await f.pc('/pc/event',approve)).status,200);
  await f.pc('/pc/poll',{});await f.browser('/poll',{pcId:f.pcId,phoneId:f.phoneId});
  const packet={...sessionRoute,requestId:id(),seq:0,ciphertext:crypto.randomBytes(64).toString('base64url')};
  const response={...sessionRoute,requestId:packet.requestId,kind:'response',payload:{seq:0,ciphertext:crypto.randomBytes(64).toString('base64url')}};
  return {...f,sessionRoute,packet,response};
}
test('E06/E10 signed complete pairing, commit substitution, copied session, forged acceptance, revoke in flight',async()=>{
  const f=await paired();
  assert.equal((await f.browser('/send',f.packet)).status,200);
  bad(await f.browser('/send',f.packet)); // replay
  bad(await f.browser('/send',{...f.packet,seq:1})); // same request ID
  bad(await f.browser('/send',{...f.packet,seq:2,requestId:id()})); // sequence gap
  assert.ok((await f.pc('/pc/poll',{})).body.events.some(e=>e.kind==='request'));
  assert.equal((await f.browser('/revoke',{pcId:f.pcId,phoneId:f.phoneId})).status,200);
  bad(await f.pc('/pc/event',f.response));
  bad(await f.browser('/poll',{pcId:f.pcId,phoneId:f.phoneId}));
});
test('E10 logout during in-flight request denies PC response',async()=>{
  const f=await paired();
  assert.equal((await f.browser('/send',f.packet)).status,200);
  await f.pc('/pc/poll',{});
  f.active.delete('A-SESSION');
  bad(await f.pc('/pc/event',f.response));
});
test('E14/E15 plaintext payload key rejected; oversize wire message, invalid chunk and stale request denied',async()=>{
  const f=await paired();
  bad(await f.browser('/send',{...f.packet,query:'SYNTHETIC-SECRET-MARKER'}));
  bad(await f.browser('/send',{...f.packet,ciphertext:crypto.randomBytes(20000).toString('base64url')}));
  bad(await f.browser('/send',{...f.packet,ciphertext:'not opaque JSON'}));
  assert.equal((await f.browser('/send',f.packet)).status,200);
  f.tick(31000);
  bad(await f.pc('/pc/event',f.response));
  assert.equal((await f.pc('/pc/poll',{})).body.events.filter(e=>e.kind==='request').length,0);
});
test('E02 HTTP mount rejects missing auth/CSRF, wrong Origin/Host, duplicate JSON and headers, wrong method, non-TLS',async t=>{
  const express=require('express'),http=require('node:http');
  const {mount}=require('../auth/knowledge-remote.cjs');
  const app=express();
  const owner='fixture-A',origin='https://fixture.invalid';
  let secure=true,authenticate=true,csrf=true;
  const route=mount(app,{
    enabled:()=>true,allowedAccounts:()=>[owner],origin:()=>origin,
    sessionActive:async()=>true,rawParser:express.raw,isSecure:()=>secure,
    requireUser:async(req,res)=>{if(!authenticate||req.get('cookie')!=='fixture=1'){res.status(401).end();return null;}return {user:{id:owner,role:'owner'},session:{id:'fixture-sid'}};},
    requireCsrf:(req,res)=>{if(!csrf||req.get('X-LP-CSRF')!=='fixture-csrf'){res.status(403).end();return false;}return true;}
  });
  const server=app.listen(0,'127.0.0.1');
  t.after(()=>{route.close();server.close();});
  await new Promise(resolve=>server.once('listening',resolve));
  const request=(body='{}',headers={},method='POST',path=BASE+'/devices')=>new Promise((resolve,reject)=>{
    const r=http.request({host:'127.0.0.1',port:server.address().port,path,method,headers:{
      'Host':'fixture.invalid','Origin':origin,'Cookie':'fixture=1','X-LP-CSRF':'fixture-csrf','Content-Type':'application/json',
      'Content-Length':Buffer.byteLength(body),...headers}},
      response=>{let b='';response.setEncoding('utf8');response.on('data',v=>b+=v);response.on('end',()=>resolve({status:response.statusCode,headers:response.headers,body:b}));});
    r.on('error',reject);r.end(body);
  });
  const good=await request();assert.equal(good.status,200);assert.match(good.headers['cache-control'],/no-store/);
  assert.equal((await request('{}',{Origin:'https://wrong.invalid'})).status,403);
  assert.equal((await request('{}',{Host:'wrong.invalid'})).status,403);
  assert.equal((await request('{}',{Cookie:''})).status,401);
  assert.equal((await request('{}',{'X-LP-CSRF':''})).status,403);
  assert.equal((await request('{}',{'X-LP-CSRF':['fixture-csrf','fixture-csrf']})).status,400);
  assert.equal((await request('{"a":{"duplicate":1,"dupli\\u0063ate":2}}')).status,400);
  assert.equal((await request('{}',{},'GET')).status,404);
  assert.equal((await request('{}',{},'POST',BASE+'/devices?secret=fixture')).status,404);
  assert.equal((await request('{}',{'Content-Type':'text/plain'})).status,415);
  authenticate=false;assert.equal((await request()).status,401);authenticate=true;
  csrf=false;assert.equal((await request()).status,403);csrf=true;
  secure=false;assert.equal((await request()).status,403);
});
test('E21 explicitly consented excerpt survives lost response; account receipt is idempotent, other account isolated',async t=>{
  const {fixture,quotation,locator}=require('./knowledge-lesson-fixture.cjs');
  const h=await fixture();t.after(h.close);
  const payload={...quotation,knowledge:{...locator}};
  assert.equal((await h.repo.list('alice')).length,0);
  // The first explicit submission commits, but pretend its response was lost.
  await h.post('alice',payload);
  const before=await h.repo.list('alice');assert.equal(before.length,1);
  // Retry same approved source/range/text. The existing server receipt must
  // resolve same order rather than create a second one; no public material.
  const retried=await h.post('alice',payload);
  assert.equal(retried.order.order_id,before[0].order_id);
  assert.equal(retried.reused,true);
  assert.equal((await h.repo.list('alice')).length,1);
  assert.equal(await h.repo.get('bob',before[0].order_id),null);
  await h.grant('alice',false);
  assert.equal((await h.post('alice',payload)).error,'CLOUD_CONSENT_REQUIRED');
});

async function durableFixture(t) {
  const sqlite3=require('sqlite3'),fs=require('node:fs'),os=require('node:os'),path=require('node:path');
  const {createRegistry}=require('../db/knowledgeRemoteRepo.js');
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'kr-security-fixture-'));
  const file=path.join(temp,'fixture.sqlite');
  let db;
  async function open(){db=await new Promise((resolve,reject)=>{const d=new sqlite3.Database(file,e=>e?reject(e):resolve(d));});
    await exec('PRAGMA foreign_keys=ON');return createRegistry({getDb:()=>db});}
  const exec=sql=>new Promise((resolve,reject)=>db.exec(sql,e=>e?reject(e):resolve()));
  const close=()=>new Promise((resolve,reject)=>db.close(e=>e?reject(e):resolve()));
  let registry=await open();
  await exec("CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT); INSERT INTO users VALUES('fixture-A','owner'),('fixture-B','owner');");
  await exec(fs.readFileSync(path.join(__dirname,'../migrations/151_knowledge_remote.sql'),'utf8'));
  t.after(async()=>{await close();fs.rmSync(temp,{recursive:true,force:true});});
  return {registry,async reopen(){await close();registry=await open();return registry;},
    disk:()=>{for(const item of fs.readdirSync(temp)){assert.ok(item.startsWith('fixture.sqlite'));}return fs.readFileSync(file).toString('latin1');}};
}
test('E22 durable restart restores only approved PC/phone metadata; rejects stale sessions, replay and wrong identities',async t=>{
  const d=await durableFixture(t),f=await paired(d.registry);
  assert.equal((await f.browser('/send',f.packet)).status,200);
  const registry=await d.reopen();
  f.restart(registry);
  const devices=await f.browser('/devices',{});
  assert.equal(devices.status,200);
  const pc=devices.body.devices.find(x=>x.pcId===f.pcId);
  assert.ok(pc);assert.equal(pc.online,false);
  assert.equal((await f.browser('/devices',{},'B')).body.devices.length,0);
  bad(await f.browser('/send',f.packet)); // ciphertext queue/session never durable
  const restore={pcId:f.pcId,profileId:f.profileId,accountBinding:binding('fixture-A'),generation:1};
  bad(await f.pc('/pc/restore-challenge',restore,{signer:key()}));
  bad(await f.pc('/pc/restore-challenge',{...restore,profileId:id()}));
  bad(await f.pc('/pc/restore-challenge',{...restore,accountBinding:binding('fixture-B')}));
  bad(await f.pc('/pc/restore-challenge',{...restore,generation:999}));
  const ch=await f.pc('/pc/restore-challenge',restore);assert.equal(ch.status,200);
  bad(await f.pc('/pc/restore',{...restore,challenge:crypto.randomBytes(32).toString('base64url')}));
  const body={...restore,challenge:ch.body.challenge};
  const restored=await f.pc('/pc/restore',body);assert.equal(restored.status,200);
  assert.deepEqual(restored.body.phones.map(p=>p.phoneId),[f.phoneId]);
  bad(await f.pc('/pc/restore',body)); // single-use challenge
  bad(await f.browser('/send',f.packet)); // previous negotiated session absent
  const disk=d.disk();
  for(const privateMarker of [f.secret.toString('base64url'),f.packet.ciphertext,f.response.payload.ciphertext,
    f.packet.requestId,f.packet.sessionId,ch.body.challenge])assert.ok(!disk.includes(privateMarker),'durable metadata leaked transient value');
});
test('E23 durable revoke while PC offline reconciles generation and never restores revoked phone or entire PC',async t=>{
  const d=await durableFixture(t),f=await paired(d.registry);
  f.restart(await d.reopen());
  const r=await f.browser('/revoke',{pcId:f.pcId,phoneId:f.phoneId});
  assert.equal(r.status,200);
  const restore={pcId:f.pcId,profileId:f.profileId,accountBinding:binding('fixture-A'),generation:1};
  const ch=await f.pc('/pc/restore-challenge',restore);assert.equal(ch.status,200);
  const reply=await f.pc('/pc/restore',{...restore,challenge:ch.body.challenge});
  assert.equal(reply.status,200);assert.equal(reply.body.generation,r.body.generation);
  assert.ok(!reply.body.phones.some(p=>p.phoneId===f.phoneId));
  bad(await f.browser('/poll',{pcId:f.pcId,phoneId:f.phoneId}));
  assert.equal((await f.browser('/revoke',{pcId:f.pcId})).status,200);
  f.restart(await d.reopen());
  assert.equal((await f.browser('/devices',{})).body.devices.length,0);
  bad(await f.pc('/pc/restore-challenge',{...restore,generation:r.body.generation}));
});
test('E24 registry generation CAS prevents stale/concurrent mutations; foreign account cannot grant or revoke',async t=>{
  const d=await durableFixture(t),r=d.registry;
  const pc={id:id(),accountId:'fixture-A',profileId:id(),publicKey:pub(key()),generation:1};
  const phone={id:id(),key:pub(key())};
  assert.equal(await r.grantPc(pc),true);
  assert.equal(await r.grantPc({...pc,id:id()}),false); // unique active account/profile
  assert.equal(await r.grantPhone({...pc,accountId:'fixture-B'},phone),false);
  assert.equal(await r.grantPhone({...pc,generation:9},phone),false);
  assert.equal(await r.grantPhone(pc,phone),true);
  assert.equal((await r.list('fixture-B')).length,0);
  assert.equal(await r.revoke(pc.id,'fixture-B',1,phone.id),false);
  assert.equal(await r.revoke(pc.id,'fixture-A',9,phone.id),false);
  const changes=await Promise.all([r.revoke(pc.id,'fixture-A',1,phone.id),r.revoke(pc.id,'fixture-A',1,phone.id)]);
  assert.equal(changes.filter(Boolean).length,1);
  assert.equal((await r.get(pc.id)).generation,2);
  assert.equal((await r.get(pc.id)).phones.length,0);
  assert.equal(await r.grantPhone(pc,phone),false);
});
