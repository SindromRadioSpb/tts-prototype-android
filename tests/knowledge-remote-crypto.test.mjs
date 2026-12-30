import test from 'node:test';
import assert from 'node:assert/strict';
import { createECDH, createHash, hkdfSync, createCipheriv, createPublicKey, verify, sign, createPrivateKey } from 'node:crypto';
import * as k from '../public/js/knowledge/remote-crypto.mjs';

const accountBinding='a'.repeat(64), pcId='1'.repeat(32), profileId='2'.repeat(32), phoneId='3'.repeat(32);
const ctx={accountBinding,pcId,profileId,phoneId,pairId:'4'.repeat(32),generation:1};
const sessionCtx={accountBinding,pcId,profileId,phoneId,sessionId:'5'.repeat(32),generation:1};
const requestId='6'.repeat(32),otherId='7'.repeat(32);
const digest = raw=>createHash('sha256').update(raw).digest();
const json = t=>Buffer.from(JSON.stringify(t),'utf8');
const b64 = b=>Buffer.from(b).toString('base64url');
const rawSalt=n=>b64(Buffer.alloc(32,n));
async function scalar(n) {
  const e=createECDH('prime256v1'),d=Buffer.alloc(32);d.writeUInt32BE(n,28);e.setPrivateKey(d);
  const q=e.getPublicKey(null,'uncompressed');
  const pub={kty:'EC',crv:'P-256',x:b64(q.subarray(1,33)),y:b64(q.subarray(33,65))};
  const privateKey=await crypto.subtle.importKey('jwk',{...pub,d:b64(d)},
    {name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
  return {e,publicKey:pub,privateKey,raw:q};
}
async function pairing() {
  const phoneSign=await scalar(3),pcSign=await scalar(4),phoneEphem=await scalar(1),pcEphem=await scalar(2);
  const p={signingKey:phoneSign.publicKey,ephemeralPub:phoneEphem.publicKey,salt:rawSalt(9)};
  const r={signingKey:pcSign.publicKey,ephemeralPub:pcEphem.publicKey,salt:rawSalt(10)};
  p.commit=await k.commitPair('phone',ctx,p.signingKey,p.ephemeralPub,p.salt);
  r.commit=await k.commitPair('pc',ctx,r.signingKey,r.ephemeralPub,r.salt);
  return {p,r,phoneEphem,pcEphem,tuple:k.pairTranscript(ctx,p,r)};
}
async function sessions() {
  const p=await scalar(1),r=await scalar(2),expiresAt=Math.floor(Date.now()/1000)+300;
  const tuple=k.sessionTranscript(sessionCtx,p.publicKey,rawSalt(11),r.publicKey,rawSalt(12),expiresAt);
  const phone=await k.deriveSession(p.privateKey,r.publicKey,tuple,'phone');
  const pc=await k.deriveSession(r.privateKey,p.publicKey,tuple,'pc');
  return {phone,pc,p,r,tuple};
}
test('non-exportable signing and ephemeral keys, JWK exact; node IEEE-P1363 POP interop',async()=>{
  const a=await k.generateSigningKey(),b=await k.generateEphemeralKey();
  assert.equal(a.privateKey.extractable,false);assert.equal(b.privateKey.extractable,false);
  assert.deepEqual(Object.keys(a.publicKey),['kty','crv','x','y']);
  assert.equal(k.randomId().length,32);assert.equal(Buffer.from(k.randomSecret(16),'base64url').length,16);
  const body='{"pcId":"'+pcId+'"}';
  const hash=await k.sha256Hex(body),nonce=b64(Buffer.alloc(16,12));
  const pop=k.popText('/api/knowledge-remote/v1/pc/poll',pcId,1790000000,nonce,hash);
  assert.equal(pop,'LP-KR-POP1\nPOST\n/api/knowledge-remote/v1/pc/poll\n'+pcId+'\n1790000000\n'+nonce+'\n'+digest(body).toString('hex'));
  const sig=await k.signTuple(a.privateKey,pop);
  assert.equal(Buffer.from(sig,'base64url').length,64);
  assert(verify('sha256',Buffer.from(pop),{key:createPublicKey({key:a.publicKey,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(sig,'base64url')));
  assert(await k.verifyTuple(a.publicKey,pop,sig));
  assert.equal(await k.verifyTuple(a.publicKey,pop.replace('/poll','/event'),sig),false);
  assert.equal(await k.verifyTuple({...a.publicKey,d:'leak'},pop,sig),false);
  assert.equal(await k.verifyTuple(a.publicKey,pop,sig+'='),false);
  assert.throws(()=>k.popText('/api/knowledge-remote/v1/pc/poll?x=1',pcId,1790000000,nonce,hash));
});
test('pair commitments and 64-bit SAS match independent node crypto with fixed ECDH scalars',async()=>{
  const {p,r,phoneEphem,pcEphem,tuple}=await pairing();
  const expectedCommit=digest(json(['LP-KR-COMMIT1','phone',pcId,profileId,phoneId,p.signingKey.x,p.signingKey.y,p.ephemeralPub.x,p.ephemeralPub.y,p.salt])).toString('hex');
  assert.equal(p.commit,expectedCommit);
  assert.notEqual(p.commit,await k.commitPair('phone',ctx,p.signingKey,r.ephemeralPub,p.salt));
  assert.notEqual(p.commit,await k.commitPair('pc',ctx,p.signingKey,p.ephemeralPub,p.salt));
  const secret=phoneEphem.e.computeSecret(pcEphem.raw);
  const expected=Buffer.from(hkdfSync('sha256',secret,digest(json(tuple)),Buffer.from('LP-KR-SAS1/compare'),8)).toString('hex').toUpperCase();
  assert.match(expected,/^[0-9A-F]{16}$/);
  assert.equal(await k.deriveSas(phoneEphem.privateKey,r.ephemeralPub,tuple),expected);
  assert.equal(await k.deriveSas(pcEphem.privateKey,p.ephemeralPub,tuple),expected);
  const altered=k.pairTranscript({...ctx,generation:2},p,r);
  assert.notEqual(await k.deriveSas(phoneEphem.privateKey,r.ephemeralPub,altered),expected);
});
test('session start and accept signatures are bound to exact tuple, approved key',async()=>{
  const {tuple,p,r}=await sessions();
  const signKey=await k.generateSigningKey();
  const start=k.sessionStartTuple(sessionCtx,p.publicKey,rawSalt(11),tuple[7]);
  const sig=await k.signTuple(signKey.privateKey,start);
  assert(await k.verifyTuple(signKey.publicKey,start,sig));
  assert.equal(await k.verifyTuple(signKey.publicKey,tuple,sig),false);
  assert.equal(await k.verifyTuple(r.publicKey,start,sig),false);
  assert.equal(await k.verifyTuple(signKey.publicKey,k.sessionStartTuple({...sessionCtx,phoneId:'8'.repeat(32)},p.publicKey,rawSalt(11),tuple[7]),sig),false);
  const accept=await k.signTuple(signKey.privateKey,tuple);
  assert(await k.verifyTuple(signKey.publicKey,tuple,accept));
});
test('AES-GCM independent node vector, directional sequences, wrong request id/replay denied',async()=>{
  const {phone,pc,p,r,tuple}=await sessions();
  const payload={op:'search',query:'בדיקה',field:'text',mode:'lexical',offset:0,limit:5};
  const envelope=await k.encryptEnvelope(phone,requestId,payload);
  assert.equal(envelope.seq,0);
  const secret=p.e.computeSecret(r.raw),salt=digest(json(tuple));
  const key=Buffer.from(hkdfSync('sha256',secret,salt,Buffer.from('LP-KR-SESSION1/phone-to-pc/key'),32));
  const prefix=Buffer.from(hkdfSync('sha256',secret,salt,Buffer.from('LP-KR-SESSION1/phone-to-pc/iv'),8));
  const iv=Buffer.concat([prefix,Buffer.alloc(4)]);
  const aad=json(['LP-KR-AAD1',...tuple.slice(1,7),requestId,'phone-to-pc',0]);
  const enc=createCipheriv('aes-256-gcm',key,iv);enc.setAAD(aad);
  const expected=Buffer.concat([enc.update(json(payload)),enc.final(),enc.getAuthTag()]).toString('base64url');
  assert.equal(envelope.ciphertext,expected);
  assert.deepEqual(await k.decryptEnvelope(pc,requestId,envelope.seq,envelope.ciphertext),payload);
  await assert.rejects(k.decryptEnvelope(pc,requestId,envelope.seq,envelope.ciphertext));
  const response=await k.encryptEnvelope(pc,requestId,{ok:true,hits:[]});
  assert.equal(response.seq,0);
  assert.deepEqual(await k.decryptEnvelope(phone,requestId,response.seq,response.ciphertext),{ok:true,hits:[]});
  const e2=await k.encryptEnvelope(phone,otherId,{op:'status'});
  assert.equal(e2.seq,1);
  await assert.rejects(k.decryptEnvelope(pc,requestId,e2.seq,e2.ciphertext));
  // Failed AEAD closes the receiving session; never retry as plaintext or reuse a nonce.
  await assert.rejects(k.decryptEnvelope(pc,otherId,e2.seq,e2.ciphertext));
});
test('tampered ciphertext, closed/expired session, size caps and wrong direction',async()=>{
  let x=await sessions();
  let e=await k.encryptEnvelope(x.phone,requestId,{op:'status'});
  const raw=Buffer.from(e.ciphertext,'base64url');raw[0]^=1;
  await assert.rejects(k.decryptEnvelope(x.pc,requestId,0,raw.toString('base64url')));
  await assert.rejects(k.decryptEnvelope(x.pc,requestId,0,e.ciphertext));
  x=await sessions();
  e=await k.encryptEnvelope(x.phone,requestId,{op:'status'});
  await assert.rejects(k.decryptEnvelope(x.phone,requestId,0,e.ciphertext));
  x=await sessions();
  await assert.rejects(k.encryptEnvelope(x.phone,requestId,{op:'search',query:'x'.repeat(8192)}));
  await assert.rejects(k.encryptEnvelope(x.pc,requestId,{ok:true,text:'x'.repeat(131072)}));
  k.closeSession(x.phone);
  await assert.rejects(k.encryptEnvelope(x.phone,requestId,{op:'status'}));
  const p=await scalar(1),r=await scalar(2);
  const expired=k.sessionTranscript(sessionCtx,p.publicKey,rawSalt(11),r.publicKey,rawSalt(12),Math.floor(Date.now()/1000)-1);
  await assert.rejects(k.deriveSession(p.privateKey,r.publicKey,expired,'phone'));
});

test('deny authenticated duplicate JSON and reuse of an ephemeral session key',async()=>{
  const {phone,pc,p,r,tuple}=await sessions();
  await assert.rejects(k.deriveSession(p.privateKey,r.publicKey,tuple,'phone'));
  const secret=p.e.computeSecret(r.raw),salt=digest(json(tuple));
  const key=Buffer.from(hkdfSync('sha256',secret,salt,Buffer.from('LP-KR-SESSION1/phone-to-pc/key'),32));
  const prefix=Buffer.from(hkdfSync('sha256',secret,salt,Buffer.from('LP-KR-SESSION1/phone-to-pc/iv'),8));
  const enc=createCipheriv('aes-256-gcm',key,Buffer.concat([prefix,Buffer.alloc(4)]));
  enc.setAAD(json(['LP-KR-AAD1',...tuple.slice(1,7),requestId,'phone-to-pc',0]));
  // Valid authentication tag, but ambiguous encrypted JSON must fail.
  const bad=Buffer.concat([enc.update(Buffer.from('{"op":"status","op":"page"}')),enc.final(),enc.getAuthTag()]).toString('base64url');
  await assert.rejects(k.decryptEnvelope(pc,requestId,0,bad));
  const legit=await k.encryptEnvelope(phone,requestId,{op:'status'});
  await assert.rejects(k.decryptEnvelope(pc,requestId,0,legit.ciphertext));
});

test('trusted Node helper remembered identity restores nonexportable signing and intersects public pins only',async()=>{
  const {spawn}=await import('node:child_process');
  const {createInterface}=await import('node:readline');
  const {fileURLToPath}=await import('node:url');
  const helper=fileURLToPath(new URL('../tools/knowledge-local/remote_crypto.cjs',import.meta.url));
  function start(){
    const child=spawn(process.execPath,[helper],{stdio:['pipe','pipe','ignore'],windowsHide:true});
    const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
    return {
      async call(o){child.stdin.write(JSON.stringify(o)+'\n');const next=await lines.next();assert.equal(next.done,false);return JSON.parse(next.value);},
      stop(){child.stdin.end();child.kill();}
    };
  }
  const volatile=start(),persist=start(),restored=start(),wrong=start();
  try{
    const local=await volatile.call({action:'init',profileId,accountBinding});
    assert.equal(local.ok,true);assert.equal(Object.hasOwn(local.result,'privateKeyDer'),false);
    const saved=await persist.call({action:'init',profileId,accountBinding,remember:true});
    assert.equal(saved.ok,true);assert.equal(typeof saved.result.privateKeyDer,'string');
    const {pcId:registeredId,publicKey,privateKeyDer}=saved.result;
    const a=await k.generateSigningKey(), b=await k.generateSigningKey(), c=await k.generateSigningKey();
    const pins=[{phoneId:'a'.repeat(32),phoneSigningKey:a.publicKey},{phoneId:'b'.repeat(32),phoneSigningKey:b.publicKey}];
    // Wrong public key, even a valid other EC point, must never restore the private key.
    assert.equal((await wrong.call({action:'restore',pcId:registeredId,profileId,accountBinding,
      publicKey:b.publicKey,privateKeyDer,pins})).ok,false);
    // A malformed or duplicate pin record must fail before identity is activated.
    assert.equal((await wrong.call({action:'restore',pcId:registeredId,profileId,accountBinding,
      publicKey,privateKeyDer,pins:[pins[0],pins[0]]})).ok,false);
    const ok=await restored.call({action:'restore',pcId:registeredId,profileId,accountBinding,publicKey,privateKeyDer,pins});
    assert.equal(ok.ok,true);assert.equal(Object.hasOwn(ok.result,'privateKeyDer'),false);
    const exp=await restored.call({action:'export-pins'});
    assert.equal(exp.ok,true);assert.deepEqual(exp.result.phones,pins);
    const route='/api/knowledge-remote/v1/pc/restore-challenge';
    const body=JSON.stringify({pcId:registeredId,profileId,accountBinding,generation:1});
    const pop=await restored.call({action:'pop',path:route,raw:body});
    assert.equal(pop.ok,true);
    const {ts,nonce,sig}=pop.result;
    assert(await k.verifyTuple(publicKey,k.popText(route,registeredId,ts,nonce,await k.sha256Hex(body)),sig));
    const restoreRoute='/api/knowledge-remote/v1/pc/restore',restoreBody=JSON.stringify({...JSON.parse(body),challenge:k.randomSecret()});
    const pop2=await restored.call({action:'pop',path:restoreRoute,raw:restoreBody});
    assert.equal(pop2.ok,true);
    assert.notEqual(pop2.result.nonce,nonce);
    assert(await k.verifyTuple(publicKey,k.popText(restoreRoute,registeredId,pop2.result.ts,pop2.result.nonce,await k.sha256Hex(restoreBody)),pop2.result.sig));
    assert.equal((await restored.call({action:'pop',path:'/api/knowledge-remote/v1/pc/arbitrary',raw:'{}'})).ok,false);
    const server=[pins[0],{phoneId:pins[1].phoneId,phoneSigningKey:c.publicKey},{phoneId:'c'.repeat(32),phoneSigningKey:c.publicKey}];
    const prune=await restored.call({action:'prune-pins',phones:server});
    assert.equal(prune.ok,true);assert.deepEqual(prune.result.phones,[pins[0]]);
    assert.deepEqual(prune.result.revoke,[pins[1].phoneId,'c'.repeat(32)]);
    assert.deepEqual((await restored.call({action:'export-pins'})).result.phones,[pins[0]]);
    // No IPC action can export an existing private key.
    assert.equal((await restored.call({action:'export-private'})).ok,false);
  }finally{for(const proc of [volatile,persist,restored,wrong])proc.stop();}
});
