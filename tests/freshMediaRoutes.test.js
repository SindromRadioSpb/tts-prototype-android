'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const express=require('express');
const {BASE,SCOPE,WRITE_PATH,installFreshMediaRoutes}=require('../assistant/freshMediaRoutes');
const ID='fm-'+'1'.repeat(32);
const ORIGIN='https://example.test';

async function setup(t,{preparsed=false,fixture=false,studioOnly=false}={}) {
  const app=express();
  let parsed=0,writes=0,reads=0;
  const grant=new Map([['a','ga'],['b','gb']]);
  const cache=new Map();
  const parser=express.json({limit:512,inflate:false});
  if(preparsed) app.use(express.json());
  installFreshMediaRoutes(app,{
    store:{
      publish:async({ownerId,grantId},body)=>{writes++;cache.set(ownerId,{grantId,body});return {ok:true,id:ID,revision:'rev:fixture'};},
      read:async({ownerId,grantId},id)=>{reads++;const hit=cache.get(ownerId);
        return id===ID&&hit?.grantId===grantId?{ok:true,id,payload:hit.body}:null;},
    },
    requireUser:async(req,res,scope)=>{
      assert.equal(scope,'account');
      const owner=req.get('cookie')?.match(/^fixture=(a|b)$/)?.[1];
      if(!owner){res.status(401).json({ok:false,error:'LOGIN_REQUIRED'});return null;}
      return {user:{id:owner},session:{csrf:'synthetic'}};
    },
    requireCsrf:(req,res,auth)=>{if(req.get('x-lp-csrf')===auth.session.csrf)return true;
      res.status(403).json({ok:false,error:'BAD_CSRF'});return false;},
    currentGrant:async owner=>grant.get(owner)||null,
    syntheticFixture:fixture?{forMedia:m=>m?.sha256==='approved'?Buffer.from('test bytes'):null}:undefined,
    canonicalOrigin:()=>ORIGIN,
    jsonParser:studioOnly?undefined:(req,res,next)=>{parsed++;return parser(req,res,next);},
    readLimit:(_req,_res,next)=>next(),
    writeLimit:(_req,_res,next)=>next(),
  });
  const server=app.listen(0,'127.0.0.1');
  await new Promise(ok=>server.once('listening',ok));
  t.after(()=>new Promise(ok=>server.close(ok)));
  const base='http://127.0.0.1:'+server.address().port;
  const get=(session,id=ID,expected=session,expectedGrant='g'+expected)=>fetch(base+BASE+'/'+id,
    {headers:session?{cookie:'fixture='+session,'x-lp-fresh-account':expected,'x-lp-fresh-grant':expectedGrant}:{}});
  const scope=session=>fetch(base+SCOPE,{headers:session?{cookie:'fixture='+session}:{}});
  const original=(session,expected=session)=>get(session,ID+'/synthetic-original',expected);
  const post=(headers={},body='{"lesson_rows":[]}')=>fetch(base+BASE,{method:'POST',headers:{
    'content-type':'application/json',origin:ORIGIN,...headers},body});
  const auth={cookie:'fixture=a','x-lp-csrf':'synthetic'};
  return {get,post,auth,grant,scope,original,counts:()=>({parsed,writes,reads})};
}

test('read is private, only owner can fetch and body cannot impersonate another account',async t=>{
  const {get,post,auth,grant,counts}=await setup(t);
  assert.equal((await post(auth,'{"ownerId":"b","marker":true}')).status,201);
  const owner=await get('a');
  assert.equal(owner.status,200);
  assert.match(owner.headers.get('cache-control'),/private, no-store/);
  assert.equal(owner.headers.get('cross-origin-resource-policy'),'same-origin');
  assert.equal((await owner.json()).payload.marker,true);
  assert.equal((await get('b')).status,404);
  const anonymous=await get();
  assert.equal(anonymous.status,401);
  assert.match(anonymous.headers.get('cache-control'),/no-store/);
  assert.equal((await get('a','assistant:ao_other')).status,404);
  grant.set('a','ga-replaced');
  assert.equal((await get('a')).status,403);
  assert.equal((await get('a',ID,'a','ga-replaced')).status,404);
  assert.deepEqual(counts(),{parsed:1,writes:1,reads:3});
});

test('strict origin, session, consent and CSRF before any body parsing',async t=>{
  const {post,auth,grant,counts}=await setup(t);
  assert.equal((await post({...auth,origin:'https://other.test'})).status,403);
  assert.equal((await post({'authorization':'Bearer test-only'})).status,401);
  assert.equal((await post({cookie:'fixture=a'})).status,403);
  assert.equal((await post({...auth,'content-type':'text/plain'})).status,415);
  grant.delete('a');
  assert.equal((await post(auth)).status,403);
  assert.deepEqual(counts(),{parsed:0,writes:0,reads:0});
});

test('post-auth bounded parser and accidental global-parser wiring fail closed',async t=>{
  const x=await setup(t);
  assert.equal((await x.post(x.auth,JSON.stringify({padding:'x'.repeat(700)}))).status,413);
  assert.equal((await x.post(x.auth,'{')).status,400);
  assert.deepEqual(x.counts(),{parsed:2,writes:0,reads:0});
  const y=await setup(t,{preparsed:true});
  const wrongOrder=await y.post(y.auth);
  assert.equal(wrongOrder.status,500);
  assert.equal((await wrongOrder.json()).error,'FRESH_MEDIA_PARSER_ORDER');
  assert.deepEqual(y.counts(),{parsed:0,writes:0,reads:0});
  assert.equal(WRITE_PATH.test(BASE+'/'),true);
  assert.equal(WRITE_PATH.test('/api/learner/artifacts/put'),false);
});

test('scope is session-bound, private and required for cross-device reads',async t=>{
  const {get,post,auth,scope,grant,counts}=await setup(t);
  assert.equal((await scope()).status,401);
  const current=await scope('a');
  assert.deepEqual(await current.json(),{ok:true,account_id:'a',grant_id:'ga'});
  assert.match(current.headers.get('cache-control'),/no-store/);
  assert.equal((await post(auth)).status,201);
  // Cookie changed since this tab captured its receiving scope.
  assert.equal((await get('b',ID,'a','ga')).status,403);
  assert.equal(counts().reads,0);
  grant.delete('a');
  assert.equal((await scope('a')).status,403);
});

test('synthetic original is protected by receiving account, release, and revocation',async t=>{
  const {post,auth,original,grant}=await setup(t,{fixture:true});
  const body=sha256=>JSON.stringify({manifest:{media:{sha256},timing:{covered_rows:2}}});
  assert.equal((await post(auth,body('private-arbitrary-file'))).status,201);
  assert.equal((await original('a')).status,404);
  assert.equal((await post(auth,body('approved'))).status,201);
  const r=await original('a');
  assert.equal(r.status,200);
  assert.match(r.headers.get('content-type'),/^audio\/wav/);
  assert.match(r.headers.get('cache-control'),/no-store/);
  assert.equal(await r.text(),'test bytes');
  assert.equal((await original()).status,401);
  assert.equal((await original('b','a')).status,403);
  assert.equal((await original('b')).status,404);
  grant.delete('a');
  assert.equal((await original('a')).status,403);
});

test('closed Studio pilot has no generic envelope upload even for an authenticated owner',async t=>{
  const {post,auth,counts}=await setup(t,{studioOnly:true,fixture:true});
  assert.equal((await post(auth)).status,404);
  assert.deepEqual(counts(),{parsed:0,writes:0,reads:0});
});

test('pilot requires the configured account even with an otherwise valid session',async()=>{
  const {onlyPilotAccount}=require('../assistant/freshMediaRoutes');
  const user=async(req,res,policy)=>{assert.equal(policy,'account');return {user:{id:req.id}};};
  const res={status(code){this.code=code;return this;},json(){}};
  assert.equal(await onlyPilotAccount(user,'')({id:'a'},res),null);
  assert.equal(await onlyPilotAccount(user,'a')({id:'b'},res),null);
  assert.equal(res.code,404);
  assert.equal((await onlyPilotAccount(user,'a')({id:'a'},res)).user.id,'a');
});
