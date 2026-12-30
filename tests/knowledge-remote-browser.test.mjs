import test from 'node:test';
import assert from 'node:assert/strict';
import {mountRemoteLibrary,validRemoteHandle} from '../public/js/knowledge/remote-ui.mjs';
import {createRemoteTransport} from '../public/js/knowledge/remote-transport.mjs';
import * as crypto from '../public/js/knowledge/remote-crypto.mjs';
class Node {constructor(tag){this.tag=tag;this.attrs={};this.children=[];this.hidden=false;this.value='';this.textContent='';this.listeners={};this.disabled=false;const classes=new Set();this.classList={add:x=>classes.add(x),remove:x=>classes.delete(x),contains:x=>classes.has(x)};}
 setAttribute(k,v){this.attrs[k]=v;if(k==='id')this.id=v;if(k==='value')this.value=v;}
 append(...v){this.children.push(...v);}replaceChildren(...v){this.children=v;}insertBefore(v,b){const n=this.children.indexOf(b);this.children.splice(n<0?0:n,0,v);}get firstChild(){return this.children[0];}get options(){return this.children;}addEventListener(k,f){this.listeners[k]=f;}remove(){this.removed=true;}focus(){} }
function walk(n,f){if(!n||n.removed)return null;if(f(n))return n;for(const c of n.children||[]){const r=walk(c,f);if(r)return r;}return null;}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));async function until(f){for(let i=0;i<300;i++){const v=f();if(v)return v;await sleep(5);}throw Error('timeout');}
const id='1'.repeat(32),profileId='2'.repeat(32),handle=Buffer.alloc(24,0xff).toString('base64url'),device={pcId:id,profileId,online:true,enabled:true,generation:1};
test('remote UI renders only in active session, no automatic transfer or lesson, purges on visibility and delayed reply',async()=>{
 const old={document:globalThis.document,window:globalThis.window};const body=new Node('body'),listeners={},windowListeners={};
 const get=id=>walk(body,n=>n.id===id),doc={hidden:false,body,createElement:t=>new Node(t),getElementById:get,addEventListener:(k,f)=>listeners[k]=f,removeEventListener:k=>delete listeners[k]};
 globalThis.document=doc;globalThis.window={addEventListener:(k,f)=>windowListeners[k]=f,removeEventListener:k=>delete windowListeners[k],confirm:()=>true};
 let valid=true,closed=0,requests=[],delayed;
 const transport={devices:async()=>[device],isPaired:async()=>true,connect:async()=>{},close:()=>closed++,request:async(op,args)=>{requests.push({op,args});if(op==='status')return {semanticAvailable:false};if(op==='search')return {hits:[{handle,title:'private title',snippet:'private snippet'}],more:true,nextOffset:args.offset+args.limit};if(op==='page')return new Promise(resolve=>{delayed=resolve;});throw Error(op);}};
 let remote;
 try{
  remote=mountRemoteLibrary({root:body,owner:'alice',lang:'he',verifyOwner:async()=>valid,transport});assert.equal(await remote.available(),true);assert.equal(get('remotePanel').attrs.dir,'rtl');assert.equal(requests.length,0);
  remote.activate();await until(()=>requests.some(r=>r.op==='status'));assert.equal(requests[0].op,'status');assert.equal(get('remoteMode').options[1].disabled,true);
  get('remoteQuery').value='synthetic private query';get('remoteSearch').onsubmit({preventDefault(){}});await until(()=>walk(get('remoteHits'),n=>n.textContent==='private snippet'));
  assert.equal(requests[1].args.query,'');await until(()=>requests.some(r=>r.args?.query==='synthetic private query'));assert.deepEqual(requests.find(r=>r.args?.query==='synthetic private query').args,{query:'synthetic private query',field:'all',mode:'lexical',limit:25,offset:0});
  const open=walk(get('remoteHits'),n=>n.tag==='button');open.onclick();await until(()=>delayed);doc.hidden=true;listeners.visibilitychange();delayed({text:'late secret',title:'private title',handle});await sleep(20);
  assert.equal(get('remoteReader').hidden,true);assert.equal(get('remoteHits').children.length,0);assert.equal(get('remoteQuery').value,'');assert.equal(walk(body,n=>n.textContent==='late secret'),null);assert.ok(closed>0);
  doc.hidden=false;remote.activate();await until(()=>requests.filter(r=>r.op==='status').length>1);valid=false;await get('remoteRefresh').onclick();assert.equal(get('remoteHits').children.length,0);
 }finally{remote?.destroy();Object.assign(globalThis,old);}
});

test('browser crypto transport compares committed SAS, pins approved identity, encrypts request/response, rejects changed account',async()=>{
 const pcSign=await crypto.generateSigningKey(),pcEph=await crypto.generateEphemeralKey(),salt=crypto.randomSecret();
 const d={...device,publicKey:pcSign.publicKey},acct=await crypto.sha256Hex('LinguistPro library/alice'),pairId='4'.repeat(32);let phone,pc,ctx,session,sessionCtx;const queue=[],records=[],routes=[],pins=new Map();let owner='alice',relayState='online',serverGate=null,rateSend=0,ratePoll=0,emptyPolls=0,malformedRate=false,changeOwnerOnWait=false;const rateNotices=[],waits=[];let rejectedPacket=null;
 const store={get:async()=>pins.get('pin'),put:async(_,p)=>pins.set('pin',p),remove:async()=>pins.delete('pin')};
 const response=body=>({ok:true,status:200,json:async()=>({ok:true,...body})});
 const event=(kind,payload)=>queue.push({eventId:crypto.randomId(),kind,payload:{pcId:id,phoneId:ctx.phoneId,...payload}});
 const fetcher=async(path,options)=>{
  if(path==='/api/auth/me')return response({user:{id:owner},csrf:'csrf'});
  assert.equal(options.credentials,'same-origin');assert.equal(options.cache,'no-store');assert.equal(options.headers['X-LP-CSRF'],'csrf');
  records.push(options.body);const b=JSON.parse(options.body),route=path.replace('/api/knowledge-remote/v1','');routes.push(route);
  if(route==='/devices')return response({devices:[d]});
  if(route==='/capabilities')return response(serverGate===null?{}:{capabilities:{wholeFile:serverGate}});
  if(route==='/pair/start'){ctx={accountBinding:acct,pcId:id,profileId,phoneId:b.phoneId,pairId,generation:1};phone={signingKey:b.phoneSigningKey,commit:b.phoneCommit};pc={signingKey:pcSign.publicKey,ephemeralPub:pcEph.publicKey,salt};pc.commit=await crypto.commitPair('pc',ctx,pc.signingKey,pc.ephemeralPub,salt);event('pc-commit',{pairId,pcCommit:pc.commit});return response({pairId});}
  if(route==='/pair/message'){
   if(b.kind==='phone-reveal'){Object.assign(phone,b.payload);assert.equal(await crypto.commitPair('phone',ctx,phone.signingKey,phone.ephemeralPub,phone.salt),phone.commit);event('pc-reveal',{pairId,ephemeralPub:pc.ephemeralPub,salt});}
   else if(b.kind==='phone-confirm'){const tuple=crypto.pairTranscript(ctx,phone,pc);assert.equal(await crypto.verifyTuple(phone.signingKey,tuple,b.payload.signature),true);event('pc-confirm',{pairId,signature:await crypto.signTuple(pcSign.privateKey,tuple)});}
   return response({approved:true});
  }
  if(route==='/poll'){if(ratePoll-->0)return {ok:false,status:429,json:async()=>({ok:false,error:'KR_RATE',retrySafe:true,retryAfterMs:1000})};if(emptyPolls>0&&queue.some(e=>e.kind==='response')){emptyPolls--;return response({events:[],...(serverGate===null?{}:{capabilities:{wholeFile:serverGate}})});}return response({events:queue.splice(0),...(serverGate===null?{}:{capabilities:{wholeFile:serverGate}})});}
  if(route==='/session/start'){if(relayState!=='online')return {ok:false,status:relayState==='offline'?409:404,json:async()=>({ok:false,error:relayState==='offline'?'KR_OFFLINE':relayState==='disabled'?'KR_DISABLED':'KR_INVALID'})};sessionCtx={...ctx,sessionId:b.sessionId};delete sessionCtx.pairId;const eph=await crypto.generateEphemeralKey(),nonce=crypto.randomSecret();assert.equal(await crypto.verifyTuple(phone.signingKey,crypto.sessionStartTuple(sessionCtx,b.ephemeralPub,b.phoneNonce,b.expiresAt),b.phoneSig),true);const tuple=crypto.sessionTranscript(sessionCtx,b.ephemeralPub,b.phoneNonce,eph.publicKey,nonce,b.expiresAt);session=await crypto.deriveSession(eph.privateKey,b.ephemeralPub,tuple,'pc');event('session-accept',{sessionId:b.sessionId,ephemeralPub:eph.publicKey,pcNonce:nonce,pcSig:await crypto.signTuple(pcSign.privateKey,tuple)});return response({});}
  if(route==='/send'){if(rateSend-->0){rejectedPacket=options.body;return {ok:false,status:429,json:async()=>({ok:false,error:'KR_RATE',retrySafe:true,retryAfterMs:malformedRate?999999:1000})};}if(rejectedPacket){assert.equal(options.body,rejectedPacket,'rate retry must be byte-identical');rejectedPacket=null;}const plain=await crypto.decryptEnvelope(session,b.requestId,b.seq,b.ciphertext);assert.ok(plain.op==='status'||plain.op==='file_prepare'||['synthetic-secret-query','synthetic-rate-query'].includes(plain.query));const sealed=await crypto.encryptEnvelope(session,b.requestId,plain.op==='status'?{ok:true,canDownload:true,serverFileEnabled:true}:plain.op==='file_prepare'?{ok:true,prepared:true}:plain.query==='synthetic-rate-query'?{ok:false,error:'rate'}:{ok:true,hits:[{title:'synthetic-secret-result'}]});event('response',{sessionId:b.sessionId,requestId:b.requestId,...sealed});return response({});}
  if(route==='/session/end'||route==='/pair/cancel')return response({});throw Error(route);
 };
 const client=createRemoteTransport({owner:'alice',verifyOwner:async()=>owner==='alice',fetcher,store,wait:async ms=>{waits.push(ms);if(changeOwnerOnWait)owner='bob';},onRateLimit:ms=>rateNotices.push(ms)});
 try{assert.equal((await client.devices()).length,1);assert.equal(await client.isPaired(d),false);
  let hidden=false,releaseForeground,gateWaiting=false,sasSeen;const pairing=client.pair(d,{foreground:async()=>{if(hidden){gateWaiting=true;await new Promise(resolve=>releaseForeground=resolve);}return owner==='alice';},compare:async sas=>{assert.match(sas,/^[0-9A-F]{16}$/);assert.equal(sas,await crypto.deriveSas(pcEph.privateKey,phone.ephemeralPub,crypto.pairTranscript(ctx,phone,pc)));sasSeen=sas;hidden=true;return true;}});
  await until(()=>gateWaiting);assert.match(sasSeen,/^[0-9A-F]{16}$/);assert.equal(records.filter(x=>JSON.parse(x).kind==='phone-confirm').length,0,'must not confirm in background');assert.equal(await client.isPaired(d),false);hidden=false;releaseForeground();await pairing;assert.equal(records.filter(x=>JSON.parse(x).phoneCommit).length,1,'same pairing transcript, no new start');
  assert.equal(await client.isPaired(d),true);assert.equal(pins.get('pin').signing.privateKey.extractable,false);
  await client.connect(d);rateSend=1;ratePoll=1;const result=await client.request('search',{query:'synthetic-secret-query'});assert.equal(result.hits[0].title,'synthetic-secret-result');assert.ok(!records.join('\n').includes('synthetic-secret-query'));assert.ok(!records.join('\n').includes('synthetic-secret-result'));assert.deepEqual(rateNotices,[1000,0,1000,0]);assert.ok(waits.filter(x=>x===1000).length===2);
  for(const gate of [null,false,'true',true]){serverGate=gate;const status=await client.request('status',{});assert.equal(status.canDownload,true);assert.equal(status.serverFileEnabled,typeof gate==='boolean'?gate:null,'PC status cannot forge the server capability');
    const before=records.length;if(gate===true)assert.equal((await client.request('file_prepare',{handle})).prepared,true);else{await assert.rejects(client.request('file_prepare',{handle}),gate===false?/file-server-disabled/:/file-server-unavailable/);assert.equal(records.slice(before).some(x=>Object.hasOwn(JSON.parse(x),'ciphertext')),false,'no encrypted manifest request while relay denies or cannot confirm');}}
  serverGate=null;
  // Account loss during a fast wait must stop before the next poll.
  emptyPolls=1;changeOwnerOnWait=true;const beforeRev=routes.length,beforeRevWait=waits.length;
  await assert.rejects(client.request('search',{query:'synthetic-secret-query'}),/account/);
  assert.deepEqual(waits.slice(beforeRevWait),[60]);assert.equal(routes.slice(beforeRev).filter(x=>x==='/poll').length,1);
  changeOwnerOnWait=false;owner='alice';queue.splice(0);await client.connect(d);
  // Delayed response: three bounded early polls, then ordinary cadence.
  const firstWait=waits.length;emptyPolls=4;await client.request('search',{query:'synthetic-secret-query'});
  assert.deepEqual(waits.slice(firstWait),[60,180,450,1200]);
  // The rolling budget cannot be renewed by repeated interactive requests.
  const burstStart=waits.length;
  for(let i=0;i<8;i++){emptyPolls=4;await client.request('search',{query:'synthetic-secret-query'});}
  const burst=waits.slice(burstStart);assert.equal(burst.filter(x=>[60,180,450].includes(x)).length,20);assert.deepEqual(burst.slice(-4),[1200,1200,1200,1200]);
  // No retransmission/mutation: this is only polling the already sent encrypted response.
  assert.ok(records.every(x=>!x.includes('synthetic-secret-query')));
  const beforeRate=records.length;await assert.rejects(client.request('search',{query:'synthetic-rate-query'}),/operation-rate-limited/);assert.equal((await client.request('search',{query:'synthetic-secret-query'})).hits[0].title,'synthetic-secret-result');assert.equal(records.slice(beforeRate).filter(x=>Object.hasOwn(JSON.parse(x),'ciphertext')).length,2,'one encrypted request per operation, no replay');assert.equal(records.slice(beforeRate).some(x=>JSON.parse(x).phoneSig),false,'same secure session retained');
  rateSend=1;malformedRate=true;await assert.rejects(client.request('search',{query:'synthetic-secret-query'}),/rate-limited/);assert.ok(rejectedPacket);rejectedPacket=null;malformedRate=false;assert.equal(await client.isPaired(d),true);
  await client.connect(d);rateSend=1;changeOwnerOnWait=true;await assert.rejects(client.request('search',{query:'synthetic-secret-query'}),/account/);assert.ok(rejectedPacket,'no resend after owner changed');rejectedPacket=null;changeOwnerOnWait=false;owner='alice';
  client.close();const restored=createRemoteTransport({owner:'alice',verifyOwner:async()=>owner==='alice',fetcher,store,wait:async()=>{}});
  try{d.generation=2;ctx.generation=2;assert.equal(await restored.isPaired(d),true);await restored.connect(d);assert.equal((await restored.request('search',{query:'synthetic-secret-query'})).hits[0].title,'synthetic-secret-result');assert.equal(records.filter(x=>JSON.parse(x).phoneCommit).length,1);restored.close();relayState='offline';await assert.rejects(restored.connect(d),/offline/);assert.equal(await restored.isPaired(d),true);relayState='disabled';await assert.rejects(restored.connect(d),/disabled/);assert.equal(await restored.isPaired(d),true,'global off must preserve approved pin');relayState='revoked';await assert.rejects(restored.connect(d),/revoked/);assert.equal(await restored.isPaired(d),false);}finally{restored.close();}
  owner='bob';await assert.rejects(client.devices());
 }finally{client.close();crypto.closeSession(session);}
});

test('remote handles match PC router token_urlsafe(24), never hashes/paths/URLs',()=>{const actual=Buffer.from(Array.from({length:24},(_,i)=>i%2?251:255)).toString('base64url');assert.equal(actual.length,32);assert.match(actual,/[-_]/);assert.equal(validRemoteHandle(actual),true);for(const invalid of ['a'.repeat(64),'https://example.test/path','C:/Users/file.pdf','../relative-file.pdf','x'.repeat(31),'x'.repeat(33),actual+'=',[actual],null])assert.equal(validRemoteHandle(invalid),false);});
