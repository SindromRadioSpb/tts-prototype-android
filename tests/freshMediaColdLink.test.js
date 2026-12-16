'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {parseFreshMediaLink,createFreshMediaColdLink}=require('../public/js/fresh-media-cold-link');
const origin='https://example.test',a='fm-'+'a'.repeat(32),b='fm-'+'b'.repeat(32),revision='rev:'+'f'.repeat(64);
const url=id=>'/library.html?fresh_media_v1='+id;
const deferred=()=>{let resolve;const promise=new Promise(r=>{resolve=r;});return {promise,resolve};};
const packet=(id=a)=>({ok:true,id,revision,replay:false,payload:{manifest:{schema:'personal-media-release-v1'},
  lesson_rows:[{private:'not exposed through state'}],context_layer:{}}});
const json=(body,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json; charset=utf-8'}});
const nativeReceipt=({releaseId,revision})=>({state:'committed',releaseId,revision,localTextId:'local-card'});
function harness({fetch,install,open}={}){
  const listener=new Set(),states=[],requests=[],installed=[],opened=[];
  let scope='signed-account-a@route-0';
  const c=createFreshMediaColdLink({origin,currentScope:()=>scope,onState:s=>states.push(s),
    subscribeInvalidation:f=>{listener.add(f);return ()=>listener.delete(f);},
    fetchDelivery:async(path,opts)=>{requests.push({path,opts});return fetch?fetch(path,opts):json(packet());},
    installVerified:async arg=>{installed.push(arg);return install?install(arg):nativeReceipt(arg);},
    openInstalled:async arg=>{if(open)return open(arg,opened);opened.push(arg);return true;}});
  return {c,states,requests,installed,opened,
    change(next,notify=true){scope=next;if(notify)for(const f of listener)f();},listener};
}

test('canonical exact isolated v1 link, no guesses, variants or legacy competing selectors',()=>{
  assert.equal(parseFreshMediaLink(url(a),origin),a);
  assert.equal(parseFreshMediaLink(origin+url(a).replace('/library.html','/study-library.html'),origin),a);
  for(const x of ['/library.html?my_text='+a,url(a)+'&my_text=earlier',
    url(a)+'&fresh_media_v1='+a, url(a).replace('fresh_media_v1','fresh_media_v2'),url(a.toUpperCase()),
    'https://foreign.test'+url(a),'/study-studio.html?fresh_media_v1='+a,url(a)+'&open=assistant%3Aold'])
    assert.equal(parseFreshMediaLink(x,origin),null,x);
});

test('cold navigation shows pending, installs then opens once without second click',async()=>{
  const network=deferred(),commit=deferred(),entered=deferred();
  const h=harness({fetch:()=>network.promise,install:async args=>{
    entered.resolve(args);await commit.promise;
    assert.equal(args.isCurrent(),true);assert.equal(args.signal.aborted,false);
    return nativeReceipt(args);
  }});
  const first=h.c.navigate(url(a));
  assert.equal(h.c.navigate(url(a)),first,'same pending route shares one operation');
  assert.deepEqual(h.c.getState(),{state:'pending',phase:'fetch',retryable:true});
  assert.equal(h.opened.length,0);
  const req=h.requests[0];
  assert.equal(req.path,'/api/me/fresh-media/v1/releases/'+a);
  assert.deepEqual({...req.opts,signal:undefined},{cache:'no-store',mode:'same-origin',
    credentials:'same-origin',redirect:'error',signal:undefined});
  network.resolve(json(packet()));
  await entered.promise;
  assert.deepEqual(h.c.getState(),{state:'pending',phase:'install',retryable:false});
  await h.c.retry();assert.equal(h.requests.length,1);
  assert.equal(h.opened.length,0);
  commit.resolve();
  assert.equal((await first).state,'opened');
  assert.equal(h.opened.length,1);
  assert.equal(h.opened[0].localTextId,'local-card');
  assert.equal(h.opened[0].releaseId,a);
  assert.equal(JSON.stringify(h.states).includes('private'),false);
  await h.c.retry();
  assert.equal((await h.c.navigate(url(a))).state,'opened','identical completed route does not reopen');
  assert.equal(h.opened.length,1);
});

test('slow first request overridden by safe retry; no late installation or double reader open',async()=>{
  const first=deferred(),replacement=deferred();
  let n=0;
  const h=harness({fetch:()=>++n===1?first.promise:replacement.promise});
  const old=h.c.navigate(url(a)),newer=h.c.retry();
  assert.equal(h.requests[0].opts.signal.aborted,true);
  replacement.resolve(json(packet()));
  assert.equal((await newer).state,'opened');
  first.resolve(json(packet()));
  assert.equal((await old).state,'cancelled');
  assert.equal(h.installed.length,1);assert.equal(h.opened.length,1);
});

test('navigate away, delayed install/account-switch and async open never produce late UI or partial install',async()=>{
  const pending=deferred(),f=harness({fetch:()=>pending.promise});
  const called=f.c.navigate(url(a));
  await f.c.navigate('/library.html?my_text=ordinary');
  pending.resolve(json(packet()));
  assert.equal((await called).state,'cancelled');
  assert.equal(f.requests[0].opts.signal.aborted,true);
  assert.equal(f.installed.length,0);assert.equal(f.opened.length,0);
  assert.equal(f.c.getState().state,'idle');

  const reached=deferred(),complete=deferred();let committed=0;
  const g=harness({install:async args=>{
    reached.resolve(args);await complete.promise;
    // Atomic adapter refuses a queued install when its durable epoch changed.
    if(!args.isCurrent()||args.signal.aborted)return {state:'denied'};
    committed++;return nativeReceipt(args);
  }});
  const loading=g.c.navigate(url(a)),arg=await reached.promise;
  g.change('signed-account-b@route-1');
  assert.equal(arg.signal.aborted,true);assert.equal(arg.isCurrent(),false);
  complete.resolve();
  assert.equal((await loading).state,'cancelled');assert.equal(committed,0);assert.equal(g.opened.length,0);
  assert.equal(g.c.getState().state,'idle');

  const openerCalled=deferred(),decide=deferred();
  const o=harness({open:async(args,opened)=>{
    openerCalled.resolve(args);await decide.promise;
    if(args.signal.aborted||!args.isCurrent())return false;
    opened.push(args);return true;
  }});
  const opening=o.c.navigate(url(a)),p=await openerCalled.promise;
  o.change('signed-account-a@route-2');
  decide.resolve();
  assert.equal((await opening).state,'cancelled');assert.equal(p.signal.aborted,true);assert.equal(o.opened.length,0);
});

test('terminal private/invalid packets and explicit retryables never fall through to legacy',async()=>{
  for(const [status,expected,retryable] of [
    [401,'authentication-required',false],[403,'access-denied',false],[404,'unavailable',false],
    [410,'unavailable',false],[422,'invalid-delivery',false],[429,'retryable-error',true],[503,'retryable-error',true]
  ]){
    const h=harness({fetch:()=>json({error:'server-internal-do-not-expose'},status)});
    await h.c.navigate(url(a));
    assert.equal(h.c.getState().state,expected);assert.equal(h.c.getState().retryable,retryable);
    assert.equal(h.installed.length,0);assert.equal(h.opened.length,0);
    assert.equal(JSON.stringify(h.states).includes('server-internal-do-not-expose'),false);
    if(!retryable){await h.c.retry();assert.equal(h.requests.length,1);}
  }
  const different=harness({fetch:()=>json(packet(b))});
  assert.equal((await different.c.navigate(url(a))).state,'invalid-delivery');
  const alien=harness({install:async arg=>({...nativeReceipt(arg),releaseId:b})});
  assert.equal((await alien.c.navigate(url(a))).state,'invalid-delivery');
  assert.equal(alien.opened.length,0);
  const missing=harness();
  missing.change(null);
  assert.equal((await missing.c.navigate(url(a))).state,'authentication-required');
  assert.equal(missing.requests.length,0);
  missing.c.dispose();assert.equal(missing.listener.size,0);
});

test('malformed/oversize envelope or same-link delayed body cannot open',async()=>{
  const wrong=harness({fetch:()=>new Response('<!doctype html><p>Sign in</p>',{headers:{'content-type':'text/html'}})});
  assert.equal((await wrong.c.navigate(url(a))).state,'invalid-delivery');
  const huge=harness({fetch:()=>new Response('{}',{headers:{'content-type':'application/json','content-length':'10000000'}})});
  assert.equal((await huge.c.navigate(url(a))).state,'invalid-delivery');
  const body=deferred(),opened=deferred(),encoded=new TextEncoder().encode(JSON.stringify(packet()));
  const h=harness({fetch:()=>new Response(new ReadableStream({async pull(controller){
    opened.resolve();await body.promise;controller.enqueue(encoded);controller.close();
  }}),{headers:{'content-type':'application/json'}})});
  const request=h.c.navigate(url(a));await opened.promise;
  h.c.dispose();
  assert.equal((await request).state,'cancelled','body reader cancels instead of waiting for slow bytes');
  body.resolve();assert.equal(h.installed.length,0);assert.equal(h.opened.length,0);
});

