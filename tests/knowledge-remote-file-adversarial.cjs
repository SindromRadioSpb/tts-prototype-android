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

function fixture(registry,{fileEnabled=true,relayOverride=null,clockOverride=null}={}){
  let now=clockOverride?clockOverride():1_800_000_000_000,enabled=true;
  const active=new Set(['A-SESSION','B-SESSION']);
  const newRelay=reg=>createRelay({registry:reg,fileEnabled:()=>fileEnabled,enabled:()=>enabled,allowedAccounts:()=>['fixture-A','fixture-B'],
    sessionActive:async(account,sid)=>active.has(sid)&&sid.startsWith(account.endsWith('A')?'A':'B'),
    clock:()=>now});
  let relay=relayOverride||newRelay(registry);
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
  function rawSigned(raw,{signRaw=raw,signer=keys,nonce=crypto.randomBytes(16).toString('base64url'),ts=String(Math.floor(now/1000)),signPath='/pc/file-put'}={}){
    const msg=Buffer.from(['LP-KR-POP1','POST',BASE+signPath,pcId,ts,nonce,hash(signRaw)].join('\n'),'utf8');
    const sig=crypto.sign('sha256',msg,{key:signer.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
    return {path:'/pc/file-put',body:null,rawBody:raw,headers:{pcId,ts,nonce,sig}};
  }
  const put=(raw,opts)=>relay.handle(rawSigned(raw,opts));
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
  return {now:()=>now,rawSigned,put,get relay(){return relay;},restart(reg=registry){relay=newRelay(reg);return relay;},auth,browser,pc,signed,register,claimBody,secret,keys,phone,pcId,profileId,phoneId,active,tick,disable:()=>enabled=false};
}
async function paired(options={}){
  const f=fixture(undefined,options),kr=await import('../public/js/knowledge/remote-crypto.mjs');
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
  const sessionId=id(),ephemeralPub=pub(key()),phoneNonce=kr.randomSecret(),pcNonce=kr.randomSecret(),expiresAt=Math.floor(f.now()/1000)+300;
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
const {FILE_CHUNK,FILE_MAX,FILE_WIRE_MAX,parseBatch,createFileRelay}=require('../auth/knowledge-remote-file.cjs');
async function fileReady(f,{totalBytes=9*FILE_CHUNK+1,transferId=id()}={}){
 const route={...f.sessionRoute,transferId},body={...route,requestId:f.packet.requestId,totalBytes,
   chunkBytes:FILE_CHUNK,count:Math.ceil(totalBytes/FILE_CHUNK),expiresAt:Math.floor(f.now()/1000)+200};
 bad(await f.pc('/pc/file-open',body));
 assert.equal((await f.browser('/send',f.packet)).status,200);
 bad(await f.pc('/pc/file-open',body)); // control request not delivered
 const poll=await f.pc('/pc/poll',{});assert.equal(poll.status,200);
 assert.ok(poll.body.events.some(e=>e.kind==='request'));
 bad(await f.pc('/pc/file-open',{...body,filename:'SYNTHETIC_PRIVATE_FILENAME.txt'}));
 bad(await f.pc('/pc/file-open',{...body,sha256:'a'.repeat(64)}));
 assert.equal((await f.pc('/pc/file-open',body)).status,200);
 bad(await f.browser('/file-ready',route)); // no authenticated control response
 assert.equal((await f.pc('/pc/event',f.response)).status,200);
 await f.browser('/poll',{pcId:f.pcId,phoneId:f.phoneId});
 assert.equal((await f.browser('/file-ready',route)).status,200);
 const codec=await import('../public/js/knowledge/remote-file-crypto.mjs');
 const batch=(first,n)=>Buffer.from(codec.encodeFileBatch({transferId,phoneId:f.phoneId,sessionId:route.sessionId,generation:1,firstIndex:first,
   frames:Array.from({length:n},(_,i)=>crypto.randomBytes(Math.min(FILE_CHUNK,totalBytes-(first+i)*FILE_CHUNK)+16))}));
 return {route,body,batch};
}
test('R2 relay default file OFF independent of valid approved R1 session',async()=>{
 const f=await paired({fileEnabled:false}),route={...f.sessionRoute,transferId:id()};
 bad(await f.browser('/file-ready',route));bad(await f.browser('/file-pull',{...route,expectedIndex:0}));
 bad(await f.pc('/pc/file-open',{...route,requestId:f.packet.requestId,totalBytes:1,chunkBytes:FILE_CHUNK,count:1,expiresAt:Math.floor(f.now()/1000)+60}));
});
test('R2 signed raw body PoP, exact binary KRF2 parsing and one unacked credit',async()=>{
 const f=await paired(),x=await fileReady(f),batch=x.batch(0,8),later=x.batch(8,2);
 assert.equal(batch.length,FILE_WIRE_MAX);assert.equal(parseBatch(batch).frameCount,8);
 assert.equal((await f.browser('/file-pull',{...x.route,expectedIndex:0})).status,204);
 bad(await f.browser('/file-ack',{...x.route,nextIndex:8}));
 const tamper=Buffer.from(batch);tamper[99]^=1;
 bad(await f.put(tamper,{signRaw:batch}));bad(await f.put(batch,{signer:key()}));bad(await f.put(batch,{ts:'1'}));
 bad(await f.put(batch,{signPath:'/pc/file-open'}));bad(await f.put(batch.subarray(0,-1)));
 const req=f.rawSigned(batch);assert.equal((await f.relay.handle(req)).status,200);
 assert.equal(f.relay.stats().filePendingBytes,batch.length);
 bad(await f.relay.handle(req));bad(await f.put(later));bad(await f.browser('/file-ack',{...x.route,nextIndex:8}));
 bad(await f.browser('/file-pull',{...x.route,expectedIndex:0},'B'));
 const wrongSid={...f.auth(),session:{id:'A-OTHER-SESSION'}};f.active.add('A-OTHER-SESSION');
 bad(await f.relay.handle({path:'/file-pull',body:{...x.route,expectedIndex:0},auth:wrongSid}));
 const pull=await f.browser('/file-pull',{...x.route,expectedIndex:0});assert.equal(pull.status,200);assert.deepEqual(pull.binary,batch);
 bad(await f.browser('/file-pull',{...x.route,expectedIndex:0}));bad(await f.browser('/file-ack',{...x.route,nextIndex:7}));
 const ack=await f.browser('/file-ack',{...x.route,nextIndex:8});assert.equal(ack.status,200);assert.equal(ack.body.done,false);
 assert.equal(f.relay.stats().filePendingBytes,0);bad(await f.browser('/file-ack',{...x.route,nextIndex:8}));
 bad(await f.put(batch));assert.equal((await f.put(later)).status,200);
 assert.deepEqual((await f.browser('/file-pull',{...x.route,expectedIndex:8})).binary,later);
 const done=await f.browser('/file-ack',{...x.route,nextIndex:10});assert.equal(done.body.done,true);
 assert.equal(f.relay.stats().fileTransfers,0);assert.equal(f.relay.stats().filePendingBytes,0);
});
test('R2 relay malformed KRF2 route, generation, count, lengths, cap and no trailing',async()=>{
 const f=await paired(),x=await fileReady(f),batch=x.batch(0,8);
 const mutations=[[0,0],[4,batch[4]^1],[20,batch[20]^1],[36,batch[36]^1],[52,255],[63,1],[65,0],[65,9],[69,0]];
 for(const [i,v] of mutations){const b=Buffer.from(batch);b[i]=v;bad(await f.put(b));}
 for(const b of [batch.subarray(0,66),batch.subarray(0,-1),Buffer.concat([batch,Buffer.from([0])]),Buffer.alloc(2_100_001)])bad(await f.put(b));
 assert.equal(f.relay.stats().filePendingBytes,0);
});
test('R2 revoke/logout/offline/cancel midbatch and post-delivery lease denial',async()=>{
 for(const mode of ['revoke','logout','offline','cancel','session-end']){
  const f=await paired(),x=await fileReady(f),batch=x.batch(0,8);
  assert.equal((await f.put(batch)).status,200);
  const result=await f.browser('/file-pull',{...x.route,expectedIndex:0});assert.equal(result.status,200);
  if(mode==='revoke')assert.equal((await f.browser('/revoke',{pcId:f.pcId,phoneId:f.phoneId})).status,200);
  if(mode==='logout'){f.active.delete('A-SESSION');bad(await f.browser('/file-ack',{...x.route,nextIndex:8}));}
  if(mode==='offline'){f.tick(61000);f.relay.purge();}
  if(mode==='cancel')assert.equal((await f.browser('/file-cancel',x.route)).status,200);
  if(mode==='session-end')assert.equal((await f.browser('/session/end',f.sessionRoute)).status,200);
  assert.equal(f.relay.canDeliver(result),false,mode);
  bad(await f.browser('/file-ack',{...x.route,nextIndex:8}));
  assert.equal(f.relay.stats().filePendingBytes,0,mode);
 }
});
test('R2 dedicated relay quota, raw reservation cap and no whole-file memory',async()=>{
 let now=1000;
 const notifications=[];
 const r=createFileRelay({enabled:()=>true,clock:()=>now,live:()=>true,notify:(s,k,p)=>{notifications.push(k);return true;}});
 const ctx={pcId:id(),phoneId:id(),sessionId:id(),accountId:'A',sid:'fixture',generation:1,expires:601000,accepted:true,fileIds:new Set()};
 function open(totalBytes){const route={pcId:ctx.pcId,phoneId:ctx.phoneId,sessionId:ctx.sessionId,transferId:id()},requestId=id();
  const body={...route,requestId,totalBytes,chunkBytes:FILE_CHUNK,count:Math.ceil(totalBytes/FILE_CHUNK),expiresAt:600};
  const request={delivered:true,fileOpened:false,expires:now+30000};return {route,requestId,result:r.open(body,ctx,request)};}
 bad(open(FILE_MAX+1).result);
 let a=open(FILE_MAX);assert.equal(a.result.status,200);
 bad(open(1).result);bad(r.ready(a.route,ctx));r.markResponse(ctx,a.requestId);assert.equal(r.ready(a.route,ctx).status,200);
 assert.equal(r.reserveIngress(ctx.pcId,2_100_001),null);
 const reserve=r.reserveIngress(ctx.pcId,FILE_WIRE_MAX);assert.ok(reserve);assert.equal(r.stats().fileIngressBytes,2*FILE_WIRE_MAX);
 assert.equal(r.reserveIngress(ctx.pcId,87),null);r.releaseIngress(reserve);assert.equal(r.stats().fileIngressBytes,0);
 assert.equal(r.cancel(a.route,ctx,true).status,200);a=open(FILE_MAX);assert.equal(a.result.status,200);
 r.cancel(a.route,ctx,true);bad(open(1).result);assert.equal(r.stats().filePendingBytes,0);
});
test('R2 actual mounted HTTP raw binary PoP and strict framing, auth and no-store',async t=>{
 const express=require('express'),http=require('node:http'),{mount}=require('../auth/knowledge-remote.cjs');
 const app=express(),origin='https://fixture.invalid';
 const m=mount(app,{enabled:()=>true,fileEnabled:()=>true,allowedAccounts:()=>['fixture-A','fixture-B'],origin:()=>origin,
   requireUser:async(req,res)=>{const cookie=req.get('cookie');if(!['A','B'].includes(cookie)){res.status(401).end();return null;}
      return {user:{id:'fixture-'+cookie,role:'owner'},session:{id:cookie+'-SESSION'}};},
   requireCsrf:(req,res)=>req.get('X-LP-CSRF')==='csrf' || (res.status(403).end(),false),
   sessionActive:async()=>true,rawParser:express.raw,isSecure:()=>true});
 const server=await new Promise(resolve=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));});
 t.after(()=>{m.close();server.close();});
 const f=await paired({relayOverride:m.relay,clockOverride:()=>Date.now()});
 const x=await fileReady(f,{totalBytes:1}),batch=x.batch(0,1);
 function request(path,body,headers){return new Promise((resolve,reject)=>{
   const r=http.request({host:'127.0.0.1',port:server.address().port,path:BASE+path,method:'POST',headers:{Host:'fixture.invalid','Content-Length':body.length,...headers}},
     res=>{const chunks=[];res.on('data',b=>chunks.push(b));res.on('end',()=>resolve({status:res.statusCode,headers:res.headers,body:Buffer.concat(chunks)}));});
   r.on('error',reject);r.end(body);
 });}
 function header(proof){return {'Content-Type':'application/octet-stream','X-LP-PC-ID':proof.headers.pcId,'X-LP-PC-TS':proof.headers.ts,
   'X-LP-PC-Nonce':proof.headers.nonce,'X-LP-PC-Sig':proof.headers.sig};}
 const p=f.rawSigned(batch);
 bad(await request('/pc/file-put',batch,{...header(p),'Content-Type':'application/json'}));
 bad(await request('/pc/file-put',batch,{...header(p),'Content-Encoding':'gzip'}));
 bad(await request('/pc/file-put',batch,{...header(p),'X-LP-PC-Nonce':[p.headers.nonce,p.headers.nonce]}));
 const oversize=Buffer.alloc(2_100_001);bad(await request('/pc/file-put',oversize,header(f.rawSigned(oversize))));
 const tamper=Buffer.from(batch);tamper[tamper.length-1]^=1;
 bad(await request('/pc/file-put',tamper,header(f.rawSigned(batch))));
 const good=await request('/pc/file-put',batch,header(f.rawSigned(batch)));
 assert.equal(good.status,200);assert.match(good.headers['cache-control'],/no-store/);
 assert.equal(m.relay.stats().fileIngressBytes,0);assert.equal(m.relay.stats().filePendingBytes,batch.length);
 const b=Buffer.from(JSON.stringify({...x.route,expectedIndex:0})),bh={'Content-Type':'application/json',Origin:origin,Cookie:'A','X-LP-CSRF':'csrf'};
 bad(await request('/file-pull',b,{...bh,Origin:'https://evil.invalid'}));bad(await request('/file-pull',b,{...bh,'X-LP-CSRF':'bad'}));
 bad(await request('/file-pull',b,{...bh,Cookie:'B'}));
 const delivered=await request('/file-pull',b,bh);assert.equal(delivered.status,200);assert.deepEqual(delivered.body,batch);
 assert.match(delivered.headers['content-type'],/application\/octet-stream/);assert.match(delivered.headers['cache-control'],/no-store/);
 const ack=await request('/file-ack',Buffer.from(JSON.stringify({...x.route,nextIndex:1})),bh);assert.equal(ack.status,200);
 assert.equal(m.relay.stats().filePendingBytes,0);
});
