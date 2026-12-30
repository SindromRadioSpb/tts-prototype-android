import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign, verify, randomBytes} from 'node:crypto';
import * as kr from '../public/js/knowledge/remote-crypto.mjs';

const context=()=>({accountBinding:'1'.repeat(64),pcId:kr.randomId(),profileId:kr.randomId(),
    phoneId:kr.randomId(),sessionId:kr.randomId(),generation:1});
async function sessionFixture(ctx=context(),modifyReceiverContext=x=>x){
    const phone=await kr.generateEphemeralKey(),pc=await kr.generateEphemeralKey();
    const phoneNonce=kr.randomSecret(),pcNonce=kr.randomSecret();
    const expiresAt=Math.floor(Date.now()/1000)+240;
    const tuple=kr.sessionTranscript(ctx,phone.publicKey,phoneNonce,pc.publicKey,pcNonce,expiresAt);
    return {ctx,phone,pc,tuple,phoneNonce,pcNonce,expiresAt,
      tx:await kr.deriveSession(phone.privateKey,pc.publicKey,tuple,'phone'),
      rx:await kr.deriveSession(pc.privateKey,phone.publicKey,kr.sessionTranscript(modifyReceiverContext(ctx),phone.publicKey,phoneNonce,pc.publicKey,pcNonce,expiresAt),'pc')};
}

test('E18 independent Node signing interop and noncanonical/tampered tuple',async()=>{
    const key=generateKeyPairSync('ec',{namedCurve:'prime256v1'});
    const jwk=key.publicKey.export({format:'jwk'});
    const text=kr.popText('/api/knowledge-remote/v1/pc/poll',kr.randomId(),Math.floor(Date.now()/1000),kr.randomSecret(16),'a'.repeat(64));
    const sig=sign('sha256',Buffer.from(text),{key:key.privateKey,dsaEncoding:'ieee-p1363'}).toString('base64url');
    assert.equal(await kr.verifyTuple(jwk,text,sig),true);
    assert.notEqual(await kr.verifyTuple(jwk,text+'x',sig),true);
    assert.notEqual(await kr.verifyTuple(jwk,text,sig.slice(0,-1)+'!'),true);
    const wc=await kr.generateSigningKey();
    const wcSig=await kr.signTuple(wc.privateKey,text);
    assert.equal(verify('sha256',Buffer.from(text),{key: wc.publicKey,format:'jwk',dsaEncoding:'ieee-p1363'},Buffer.from(wcSig,'base64url')),true);
});
test('E07 alternate ephemeral substitution does not derive peer session key',async()=>{
    const f=await sessionFixture();
    const impostor=await kr.generateEphemeralKey();
    const wrong=await kr.deriveSession(impostor.privateKey,f.phone.publicKey,f.tuple,'pc');
    const id=kr.randomId(),frame=await kr.encryptEnvelope(f.tx,id,{op:'status',args:{}});
    await assert.rejects(()=>kr.decryptEnvelope(wrong,id,frame.seq,frame.ciphertext));
});
test('E08 ciphertext/tag modification rejected',async()=>{
    const f=await sessionFixture();const id=kr.randomId();
    const frame=await kr.encryptEnvelope(f.tx,id,{op:'search',args:{query:'SYNTHETIC-SECRET-SEARCH'}});
    const corrupt=Buffer.from(frame.ciphertext,'base64url');corrupt[corrupt.length-1]^=1;
    assert.ok(!frame.ciphertext.includes('SYNTHETIC-SECRET-SEARCH'));
    await assert.rejects(()=>kr.decryptEnvelope(f.rx,id,frame.seq,corrupt.toString('base64url')));
});
test('E08 AAD request id, direction and counter authenticated',async()=>{
    for(const attack of ['requestId','direction','counter']){
        const f=await sessionFixture(),requestId=kr.randomId(),frame=await kr.encryptEnvelope(f.tx,requestId,{op:'status',args:{}});
        await assert.rejects(()=>kr.decryptEnvelope(attack==='direction'?f.tx:f.rx,
          attack==='requestId'?kr.randomId():requestId,attack==='counter'?frame.seq+1:frame.seq,frame.ciphertext));
    }
});
test('E09 replay and out-of-order frames rejected by receiving endpoint',async()=>{
    const f=await sessionFixture(),id=kr.randomId(),body={op:'status',args:{}};
    const one=await kr.encryptEnvelope(f.tx,id,body);
    const two=await kr.encryptEnvelope(f.tx,id,body);
    await assert.rejects(()=>kr.decryptEnvelope(f.rx,id,two.seq,two.ciphertext));
    // Fail-closed session termination after authentication error is permitted;
    // separately test a successfully accepted frame and immediate replay.
    const g=await sessionFixture(),ok=await kr.encryptEnvelope(g.tx,id,body);
    assert.deepEqual(await kr.decryptEnvelope(g.rx,id,ok.seq,ok.ciphertext),body);
    await assert.rejects(()=>kr.decryptEnvelope(g.rx,id,ok.seq,ok.ciphertext));
    assert.notEqual(one.ciphertext,two.ciphertext);
});
test('E08 context binding account, pc, profile, phone, session, generation',async()=>{
    for(const k of ['accountBinding','pcId','profileId','phoneId','sessionId','generation']){
        const f=await sessionFixture(context(),ctx=>({...ctx,[k]:k==='generation'?2:k==='accountBinding'?'2'.repeat(64):kr.randomId()}));
        const id=kr.randomId(),frame=await kr.encryptEnvelope(f.tx,id,{op:'status',args:{}});
        await assert.rejects(()=>kr.decryptEnvelope(f.rx,id,frame.seq,frame.ciphertext));
    }
});
test('E07 signed session transcript fails on route substitution',async()=>{
    const f=await sessionFixture(),key=await kr.generateSigningKey();
    const sig=await kr.signTuple(key.privateKey,f.tuple);
    assert.equal(await kr.verifyTuple(key.publicKey,f.tuple,sig),true);
    const t=kr.sessionTranscript({...f.ctx,phoneId:kr.randomId()},f.phone.publicKey,f.phoneNonce,f.pc.publicKey,f.pcNonce,f.expiresAt);
    assert.notEqual(await kr.verifyTuple(key.publicKey,t,sig),true);
});


test('E09 prevent session key re-derivation/nonce reset even after close',async()=>{
    const f=await sessionFixture();
    await assert.rejects(()=>kr.deriveSession(f.phone.privateKey,f.pc.publicKey,f.tuple,'phone'));
    kr.closeSession(f.tx);
    await assert.rejects(()=>kr.deriveSession(f.phone.privateKey,f.pc.publicKey,f.tuple,'phone'));
});
