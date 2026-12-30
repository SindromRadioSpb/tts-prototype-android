import test from 'node:test';
import assert from 'node:assert/strict';
import {createECDH,createHash,hkdfSync,createCipheriv,createPublicKey,verify} from 'node:crypto';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import * as c from '../public/js/knowledge/remote-crypto.mjs';
import * as f from '../public/js/knowledge/remote-file-crypto.mjs';

const ctx={accountBinding:'a'.repeat(64),pcId:'1'.repeat(32),profileId:'2'.repeat(32),phoneId:'3'.repeat(32),sessionId:'4'.repeat(32),generation:1};
const tid='5'.repeat(32), rid='6'.repeat(32);
const json=v=>Buffer.from(JSON.stringify(v),'utf8'), hash=v=>createHash('sha256').update(v).digest(), b64=v=>Buffer.from(v).toString('base64url');
const rawSalt=x=>b64(Buffer.alloc(32,x));
async function scalar(n){
 const e=createECDH('prime256v1'),d=Buffer.alloc(32);d.writeUInt32BE(n,28);e.setPrivateKey(d);
 const q=e.getPublicKey(null,'uncompressed'),pub={kty:'EC',crv:'P-256',x:b64(q.subarray(1,33)),y:b64(q.subarray(33,65))};
 const privateKey=await crypto.subtle.importKey('jwk',{...pub,d:b64(d)},{name:'ECDH',namedCurve:'P-256'},false,['deriveBits']);
 return {e,raw:q,publicKey:pub,privateKey};
}
async function pair(){
 const p=await scalar(1),r=await scalar(2),expiresAt=Math.floor(Date.now()/1000)+300;
 const tuple=c.sessionTranscript(ctx,p.publicKey,rawSalt(9),r.publicKey,rawSalt(10),expiresAt);
 return {p,r,expiresAt,tuple,phone:await c.deriveSession(p.privateKey,r.publicKey,tuple,'phone'),pc:await c.deriveSession(r.privateKey,p.publicKey,tuple,'pc')};
}
function manifest(x,total=f.FILE_CHUNK+1,transferId=tid){
 return {transferId,totalBytes:total,sha256:'b'.repeat(64),filename:'ספר היסטוריה.pdf',mime:'application/pdf',chunkBytes:f.FILE_CHUNK,count:Math.ceil(total/f.FILE_CHUNK),expiresAt:x.expiresAt-1};
}
function expected(m,first=0){return {transferId:m.transferId,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:ctx.generation,expectedIndex:first,totalBytes:m.totalBytes,chunkBytes:m.chunkBytes,count:m.count};}
async function transfers(total){
 const x=await pair(),m=manifest(x,total),mh=await f.fileManifestHash(m);
 return {...x,m,mh,pcFile:await f.deriveFileTransfer(x.pc,m,mh),phoneFile:await f.deriveFileTransfer(x.phone,m,mh)};
}
test('manifest strict fields, Unicode safe filename/hash and exact caps',async()=>{
 const x=await pair(),m=manifest(x);
 assert.equal(await f.fileManifestHash(m),hash(json(['LP-KR-FILE-MANIFEST2',m.transferId,m.totalBytes,m.sha256,m.filename,m.mime,m.chunkBytes,m.count,m.expiresAt])).toString('hex'));
 assert.deepEqual(f.fileManifest({...m,ok:true}),m);
 for(const changes of [{transferId:'bad'}, {totalBytes:0},{totalBytes:f.FILE_MAX+1},{count:3},{chunkBytes:1},{sha256:'B'.repeat(64)},
  {filename:'../evil.pdf'},{filename:'CON.pdf'},{filename:'bad\u202e.pdf'},{filename:'bad\ud800.pdf'},{filename:'evil.exe'},{mime:'text/html'},
  {filename:'x'.repeat(181)+'.pdf'},{mime:'application/pdf; charset=UTF8'},{path:'evil'}]){
  assert.throws(()=>f.fileManifest({...m,...changes}));
 }
 assert.equal(f.fileManifest(manifest(x,f.FILE_MAX)).count,256);
 assert.equal(f.FILE_WIRE_MAX,2097378);
 await assert.rejects(f.deriveFileTransfer(x.pc,m,'c'.repeat(64)));
 await assert.rejects(f.deriveFileTransfer(x.pc,{...m,expiresAt:x.expiresAt+1},await f.fileManifestHash({...m,expiresAt:x.expiresAt+1})));
});
test('independent Node HKDF/AES-GCM binary frame vector and control channel isolation',async()=>{
 const x=await transfers(),raw=Buffer.alloc(f.FILE_CHUNK,0x7a);
 const first=await f.encryptFileFrame(x.pcFile,0,raw);
 const secret=x.p.e.computeSecret(x.r.raw), salt=hash(json(x.tuple));
 const label='LP-KR-FILE2/'+x.m.transferId+'/'+x.mh+'/pc-to-phone';
 const key=Buffer.from(hkdfSync('sha256',secret,salt,Buffer.from(label+'/key'),32));
 const prefix=Buffer.from(hkdfSync('sha256',secret,salt,Buffer.from(label+'/iv'),8));
 const iv=Buffer.concat([prefix,Buffer.alloc(4)]);
 const aad=json(['LP-KR-FILE-CHUNK2',...x.tuple.slice(1,7),x.m.transferId,x.mh,0,x.m.count,x.m.totalBytes,x.m.chunkBytes]);
 const enc=createCipheriv('aes-256-gcm',key,iv);enc.setAAD(aad);
 const gold=Buffer.concat([enc.update(raw),enc.final(),enc.getAuthTag()]);
 assert.deepEqual(Buffer.from(first),gold);
 const second=await f.encryptFileFrame(x.pcFile,1,Uint8Array.of(42));
 const wire=f.encodeFileBatch({transferId:tid,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:1,firstIndex:0,frames:[first,second]});
 assert.equal(wire.length,66+4+raw.length+16+4+1+16);
 assert.equal(Buffer.from(wire.subarray(0,4)).toString(),'KRF2');
 const decoded=f.decodeFileBatch(wire,expected(x.m));
 assert.equal(decoded.firstIndex,0);assert.equal(decoded.nextIndex,2);
 assert.deepEqual(Buffer.from(await f.decryptFileFrame(x.phoneFile,0,decoded.frames[0])),raw);
 assert.deepEqual(await f.decryptFileFrame(x.phoneFile,1,decoded.frames[1]),Uint8Array.of(42));
 // Control channel remains independently at sequence zero.
 const control=await c.encryptEnvelope(x.pc,rid,{ok:true});
 assert.equal(control.seq,0);assert.deepEqual(await c.decryptEnvelope(x.phone,rid,control.seq,control.ciphertext),{ok:true});
 f.closeFileTransfer(x.pcFile);f.closeFileTransfer(x.phoneFile);
 await assert.rejects(f.deriveFileTransfer(x.pc,x.m,x.mh)); // no key/IV reuse
 const other={...x.m,transferId:'7'.repeat(32)},newHash=await f.fileManifestHash(other);
 const again=await f.deriveFileTransfer(x.pc,other,newHash);
 const otherCipher=await f.encryptFileFrame(again,0,raw);
 assert.notEqual(hash(otherCipher).toString('hex'),hash(first).toString('hex'));
});
test('sequential AEAD rejects wrong direction, tampering, wrong manifest, replay and closed parent',async()=>{
 let x=await transfers(1);
 const raw=await f.encryptFileFrame(x.pcFile,0,Uint8Array.of(5));raw[0]^=1;
 await assert.rejects(f.decryptFileFrame(x.phoneFile,0,raw));
 await assert.rejects(f.decryptFileFrame(x.phoneFile,0,raw));
 x=await transfers(1);
 await assert.rejects(f.encryptFileFrame(x.phoneFile,0,Uint8Array.of(5)));
 x=await transfers(1);
 const ct=await f.encryptFileFrame(x.pcFile,0,Uint8Array.of(5));
 assert.deepEqual(await f.decryptFileFrame(x.phoneFile,0,ct),Uint8Array.of(5));
 await assert.rejects(f.decryptFileFrame(x.phoneFile,0,ct));
 x=await transfers(1);c.closeSession(x.pc);
 await assert.rejects(f.encryptFileFrame(x.pcFile,0,Uint8Array.of(5)));
 const y=await pair(),a=manifest(y,1),b={...a,filename:'different.pdf'};
 const pc=await f.deriveFileTransfer(y.pc,a,await f.fileManifestHash(a));
 const ph=await f.deriveFileTransfer(y.phone,b,await f.fileManifestHash(b));
 await assert.rejects(f.decryptFileFrame(ph,0,await f.encryptFileFrame(pc,0,Uint8Array.of(8))));
});
test('strict binary batches reject incorrect header IDs/generation/count/index/length/trailing bytes',async()=>{
 const x=await transfers(f.FILE_CHUNK+1),a=await f.encryptFileFrame(x.pcFile,0,new Uint8Array(f.FILE_CHUNK)),b=await f.encryptFileFrame(x.pcFile,1,Uint8Array.of(8));
 const w=f.encodeFileBatch({transferId:tid,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:1,firstIndex:0,frames:[a,b]});
 for(const changes of [{transferId:'7'.repeat(32)},{phoneId:'7'.repeat(32)},{sessionId:'7'.repeat(32)},{generation:2},{expectedIndex:1},{totalBytes:x.m.totalBytes+1}]){
  assert.throws(()=>f.decodeFileBatch(w,{...expected(x.m),...changes}));
 }
 for(const idx of [0,4,20,36,52,60,64,66]){
  const bad=w.slice();bad[idx]^=1;assert.throws(()=>f.decodeFileBatch(bad,expected(x.m)));
 }
 assert.throws(()=>f.decodeFileBatch(w.subarray(0,-1),expected(x.m)));
 const extra=new Uint8Array(w.length+1);extra.set(w);assert.throws(()=>f.decodeFileBatch(extra,expected(x.m)));
 const maxFrame=new Uint8Array(f.FILE_CHUNK+16);const m=manifest(x,f.FILE_MAX);
 const full=f.encodeFileBatch({transferId:tid,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:1,firstIndex:248,frames:Array(8).fill(maxFrame)});
 assert.equal(full.length,f.FILE_WIRE_MAX);
 assert.equal(f.decodeFileBatch(full,expected(m,248)).nextIndex,256);
 assert.throws(()=>f.encodeFileBatch({transferId:tid,phoneId:ctx.phoneId,sessionId:ctx.sessionId,generation:1,firstIndex:249,frames:Array(8).fill(maxFrame)}));
});
test('trusted Node helper batches and signs exact raw body once, independent browser decrypt',async()=>{
 const helper=fileURLToPath(new URL('../tools/knowledge-local/remote_crypto.cjs',import.meta.url));
 function start(){
  const child=spawn(process.execPath,[helper],{stdio:['pipe','pipe','ignore'],windowsHide:true});
  const lines=createInterface({input:child.stdout,crlfDelay:Infinity})[Symbol.asyncIterator]();
  return {async call(o){child.stdin.write(JSON.stringify(o)+'\n');const n=await lines.next();assert.equal(n.done,false);return JSON.parse(n.value);},stop(){child.stdin.end();child.kill();}};
 }
 const a=start(),b=start();
 try{
  const identity=(await a.call({action:'init',profileId:ctx.profileId,accountBinding:ctx.accountBinding,remember:true})).result;
  const phoneSign=await c.generateSigningKey(),phoneEphem=await c.generateEphemeralKey();
  const restored=await b.call({action:'restore',pcId:identity.pcId,profileId:identity.profileId,accountBinding:identity.accountBinding,
    publicKey:identity.publicKey,privateKeyDer:identity.privateKeyDer,pins:[{phoneId:ctx.phoneId,phoneSigningKey:phoneSign.publicKey}]});
  assert.equal(restored.ok,true);
  const localCtx={...ctx,pcId:identity.pcId},expiresAt=Math.floor(Date.now()/1000)+300,phoneNonce=c.randomSecret();
  const phoneSig=await c.signTuple(phoneSign.privateKey,c.sessionStartTuple(localCtx,phoneEphem.publicKey,phoneNonce,expiresAt));
  const accepted=await b.call({action:'session-start',ctx:localCtx,ephemeralPub:phoneEphem.publicKey,phoneNonce,phoneSig,expiresAt});
  assert.equal(accepted.ok,true);
  const t=c.sessionTranscript(localCtx,phoneEphem.publicKey,phoneNonce,accepted.result.ephemeralPub,accepted.result.pcNonce,expiresAt);
  const phone=await c.deriveSession(phoneEphem.privateKey,accepted.result.ephemeralPub,t,'phone');
  const m=manifest({expiresAt},1),mh=await f.fileManifestHash(m);
  const p=await f.deriveFileTransfer(phone,m,mh);
  assert.equal((await b.call({action:'file-start',sessionId:ctx.sessionId,manifest:m,manifestSha256:mh})).ok,true);
  const batch=await b.call({action:'file-batch',sessionId:ctx.sessionId,transferId:tid,firstIndex:0,frames:[b64(Uint8Array.of(19))]});
  assert.equal(batch.ok,true);
  const raw=Buffer.from(batch.result.body,'base64url'),route='/api/knowledge-remote/v1/pc/file-put';
  assert.equal((await b.call({action:'file-pop',path:route,body:b64(Buffer.concat([raw,Buffer.of(0)]))})).ok,false);
  const proof=await b.call({action:'file-pop',path:route,body:batch.result.body});
  assert.equal(proof.ok,true);
  assert(verify('sha256',Buffer.from(c.popText(route,identity.pcId,proof.result.ts,proof.result.nonce,hash(raw).toString('hex'))),
    {key:createPublicKey({key:identity.publicKey,format:'jwk'}),dsaEncoding:'ieee-p1363'},Buffer.from(proof.result.sig,'base64url')));
  assert.equal((await b.call({action:'file-pop',path:route,body:batch.result.body})).ok,false);
  const parsed=f.decodeFileBatch(raw,expected(m));
  assert.deepEqual(await f.decryptFileFrame(p,0,parsed.frames[0]),Uint8Array.of(19));
  assert.equal((await b.call({action:'file-drop',sessionId:ctx.sessionId,transferId:tid})).ok,true);
  assert.equal((await b.call({action:'file-start',sessionId:ctx.sessionId,manifest:m,manifestSha256:mh})).ok,false);
 }finally{a.stop();b.stop();}
});
