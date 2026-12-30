'use strict';
const {test}=require('node:test'), assert=require('node:assert/strict'),crypto=require('node:crypto'),fs=require('node:fs'),path=require('node:path');
const sqlite3=require('sqlite3'),{createRegistry}=require('../db/knowledgeRemoteRepo'),{BASE,binding,createRelay}=require('../auth/knowledge-remote.cjs');
const A={user:{id:'fixture-a',role:'owner'},session:{id:'sid-a'}},B={user:{id:'fixture-b',role:'owner'},session:{id:'sid-b'}},A2={user:A.user,session:{id:'sid-a2'}};
const rid=()=>crypto.randomBytes(16).toString('hex'),secret=()=>crypto.randomBytes(32).toString('base64url'),sha=b=>crypto.createHash('sha256').update(b).digest('hex');
async function fixture(fn,single=true){
 const db=await new Promise((res,rej)=>{const d=new sqlite3.Database(':memory:',e=>e?rej(e):res(d));});
 let t=Date.now(),sessions=new Set([A.session.id,A2.session.id,B.session.id]);
 const exec=sql=>new Promise((res,rej)=>db.exec(sql,e=>e?rej(e):res()));
 try{
 await exec("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY,role TEXT NOT NULL); INSERT INTO users VALUES ('fixture-a','owner'),('fixture-b','owner');");
 await exec(fs.readFileSync(path.join(__dirname,'../migrations/151_knowledge_remote.sql'),'utf8'));
 const registry=createRegistry({getDb:()=>db,clock:()=>t});
 const make=()=>createRelay({registry,enabled:()=>true,allowedAccounts:()=>[A.user.id,B.user.id],sessionActive:async(_,sid)=>sessions.has(sid),clock:()=>t,singleRelay:()=>single});
 let relay=make();
 const req=(route,b,auth=A)=>relay.handle({path:route,body:b,auth,rawBody:Buffer.from(JSON.stringify(b))});
 function pc(profileId=rid(),auth=A){
   const pcId=rid(),k=crypto.generateKeyPairSync('ec',{namedCurve:'prime256v1'}),publicKey=k.publicKey.export({format:'jwk'}),claimSecret=secret();
   const send=(route,b)=>{const rawBody=Buffer.from(JSON.stringify(b)),ts=String(Math.floor(t/1000)),nonce=crypto.randomBytes(16).toString('base64url');
    const sig=crypto.sign('sha256',Buffer.from(['LP-KR-POP1','POST',BASE+route,pcId,ts,nonce,sha(rawBody)].join('\n')),{key:k.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
    return relay.handle({path:route,body:b,rawBody,headers:{pcId,ts,nonce,sig}});
   };
   return {pcId,profileId,send,async start(){const x=await send('/pc/claim-start',{pcId,profileId,accountBinding:binding(auth.user.id),publicKey,claimHash:sha(Buffer.from(claimSecret,'base64url'))});assert.equal(x.status,200);return {pcId,claimId:x.body.claimId,claimSecret}},async restore(){const b={pcId,profileId,accountBinding:binding(auth.user.id),generation:1};const ch=await send('/pc/restore-challenge',b);assert.equal(ch.status,200);assert.equal((await send('/pc/restore',{...b,challenge:ch.body.challenge})).status,200);}};
 }
 async function register(p,auth=A){const b=await p.start();assert.equal((await req('/claim',b,auth)).status,200);assert.equal((await p.send('/pc/poll',{})).body.events[0].kind,'claim');assert.equal((await p.send('/pc/claim-approve',{claimId:b.claimId})).status,200);}
 await fn({pc,req,register,registry,advance:n=>t+=n,restart:()=>{relay=make()},parallel:()=>{const previous=relay,next=make();return which=>{relay=which===0?previous:next}},sessions});
 }finally{await new Promise(res=>db.close(res));}
}
const replace=(b,old)=>({...b,oldPcId:old.pcId,oldGeneration:1});
test('owner-only conflict, explicit replacement consent then native approval atomically replaces exact old grant',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);f.advance(61_000);
 const next=f.pc(old.profileId),b=await next.start();
 assert.equal((await f.req('/claim',b,B)).status,404);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old),B)).status,404);
 const conflict=await f.req('/claim',b);assert.deepEqual(conflict.body,{ok:false,error:'KR_PROFILE_CONFLICT',conflict:{pcId:old.pcId,profileId:old.profileId,generation:1,canReplace:true}});
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(next.pcId),null);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).status,200);
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(next.pcId),null);
 assert.equal((await next.send('/pc/poll',{})).body.events[0].kind,'claim');
 assert.equal((await next.send('/pc/claim-approve',{claimId:b.claimId})).status,200);
 assert.equal(await f.registry.get(old.pcId),null);assert.equal((await f.registry.getRevoked(old.pcId)).generation,2);assert.ok(await f.registry.get(next.pcId));
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).status,404);
}));
test('healthy PC and fresh relay observation window cannot be replaced',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);f.advance(61_000);assert.equal((await old.send('/pc/poll',{})).status,200);
 const next=f.pc(old.profileId),b=await next.start();const conflict=await f.req('/claim',b);assert.equal(conflict.body.conflict.canReplace,false);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).body.error,'KR_REPLACE_STALE');
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(next.pcId),null);
 f.restart();const other=f.pc(old.profileId),c=await other.start();assert.equal((await f.req('/claim',c)).body.conflict.canReplace,false);
}));
test('PC reconnects between consent and native approval: no old grant loss',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);f.advance(61_000);
 const next=f.pc(old.profileId),b=await next.start();assert.equal((await f.req('/claim',b)).body.conflict.canReplace,true);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).status,200);
 await old.restore();
 assert.equal((await next.send('/pc/claim-approve',{claimId:b.claimId})).body.error,'KR_REPLACE_STALE');
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(next.pcId),null);
}));
test('signed restore in progress, even before online, prevents replacement',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);f.advance(61_000);
 const ch=await old.send('/pc/restore-challenge',{pcId:old.pcId,profileId:old.profileId,accountBinding:binding(A.user.id),generation:1});assert.equal(ch.status,200);
 const next=f.pc(old.profileId),b=await next.start();assert.equal((await f.req('/claim',b)).body.conflict.canReplace,false);
 assert.ok(await f.registry.get(old.pcId));
}));
test('stale generation, wrong target, same-account other session and expired claim do not replace',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);f.advance(61_000);
 const next=f.pc(old.profileId),b=await next.start();assert.equal((await f.req('/claim',b)).body.conflict.canReplace,true);
 assert.equal((await f.req('/claim/replace-orphan',{...replace(b,old),oldPcId:rid()},A2)).body.error,'KR_REPLACE_STALE');
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(next.pcId),null);
 f.advance(121_000);assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).status,404);
}));
test('repo atomic rollback when old owner/profile/generation or new identity conflict mismatch',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);const grant=await f.registry.get(old.pcId);const q={id:rid(),accountId:A.user.id,profileId:old.profileId,publicKey:grant.publicKey};
 assert.equal(await f.registry.replacePc(q,{pcId:old.pcId,generation:2}),false);
 assert.equal(await f.registry.replacePc({...q,accountId:B.user.id},{pcId:old.pcId,generation:1}),false);
 assert.equal(await f.registry.replacePc({...q,id:old.pcId},{pcId:old.pcId,generation:1}),false);
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(q.id),null);
}));
test('other registered profiles and other accounts remain intact during replacement',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);const oldGrant=await f.registry.get(old.pcId);
 const unrelated={id:rid(),accountId:A.user.id,profileId:rid(),publicKey:oldGrant.publicKey};
 const otherAccount={id:rid(),accountId:B.user.id,profileId:old.profileId,publicKey:oldGrant.publicKey};
 assert.equal(await f.registry.grantPc(unrelated),true);assert.equal(await f.registry.grantPc(otherAccount),true);
 f.advance(61_000);const next=f.pc(old.profileId),b=await next.start();assert.equal((await f.req('/claim',b)).body.conflict.canReplace,true);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).status,200);
 assert.equal((await next.send('/pc/claim-approve',{claimId:b.claimId})).status,200);
 assert.ok(await f.registry.get(unrelated.id));assert.ok(await f.registry.get(otherAccount.id));assert.equal(await f.registry.get(old.pcId),null);
}));

test('multi-relay deployment must never offer orphan replacement',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);f.advance(61_000);
 const next=f.pc(old.profileId),b=await next.start();
 assert.equal((await f.req('/claim',b)).body.conflict.canReplace,false);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).body.error,'KR_REPLACE_STALE');
 assert.ok(await f.registry.get(old.pcId));
},false));

test('production-default OFF prevents cross-relay replacement during overlapping deployment',()=>fixture(async f=>{
 const old=f.pc();await f.register(old);
 const choose=f.parallel();
 choose(1);f.advance(61_000);
 const next=f.pc(old.profileId),b=await next.start();
 choose(0);assert.equal((await old.send('/pc/poll',{})).status,200);
 choose(1);const res=await f.req('/claim',b);assert.equal(res.body.conflict.canReplace,false);
 assert.equal((await f.req('/claim/replace-orphan',replace(b,old))).body.error,'KR_REPLACE_STALE');
 assert.ok(await f.registry.get(old.pcId));assert.equal(await f.registry.get(next.pcId),null);
 choose(0);assert.equal((await old.send('/pc/poll',{})).status,200);
},false));
