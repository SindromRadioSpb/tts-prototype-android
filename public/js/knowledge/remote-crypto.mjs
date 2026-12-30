// LinguistPro Knowledge remote v1. Web Crypto only, shared browser/Node22.
// All signed tuples consist solely of ASCII strings and safe positive integers.
// No secrets are exported by this module. Callers own manual approval/pinning.
const c = globalThis.crypto;
const subtle = c?.subtle;
const utf8 = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true });
const HEX = /^[a-f0-9]+$/;
const B64 = /^[A-Za-z0-9_-]+$/;
const PATH = /^\/api\/knowledge-remote\/v1\/pc\/[a-z-]+$/;
const ERR = () => new Error('invalid_crypto');
const MAX_REQUEST = 8192, MAX_RESPONSE = 131072;
const internals = new WeakMap();
const usedSessionKeys = new WeakSet();

function require(condition) { if (!condition) throw ERR(); }
function bytes(v) {
  if (typeof v === 'string') return utf8.encode(v);
  if (v instanceof Uint8Array) return v;
  if (v instanceof ArrayBuffer) return new Uint8Array(v);
  throw ERR();
}
function hex(b) { return Array.from(bytes(b), v => v.toString(16).padStart(2, '0')).join(''); }
function base64(b) {
  const a = bytes(b);
  let out = '';
  for (let i = 0; i < a.length; i += 8192) out += String.fromCharCode(...a.subarray(i, i+8192));
  return btoa(out).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
function unbase64(s, len) {
  require(typeof s === 'string' && s.length > 0 && B64.test(s) && s.length % 4 !== 1);
  if (len !== undefined) require(s.length === Math.ceil(len*4/3));
  let a;
  try {
    const raw = atob(s.replaceAll('-','+').replaceAll('_','/') + '='.repeat((4-s.length%4)%4));
    a = Uint8Array.from(raw, v => v.charCodeAt(0));
  } catch { throw ERR(); }
  require((len === undefined || a.length === len) && base64(a) === s);
  return a;
}
function id(s) { require(typeof s === 'string' && s.length === 32 && HEX.test(s)); return s; }
function digest(s) { require(typeof s === 'string' && s.length === 64 && HEX.test(s)); return s; }
function salt(s) { unbase64(s,32); return s; }
function generation(v) { require(Number.isSafeInteger(v) && v>=1); return v; }
function time(v) { require(Number.isSafeInteger(v) && v>0); return v; }
function role(v) { require(v === 'phone' || v === 'pc'); return v; }
function pub(j) {
  require(j && Object.getPrototypeOf(j) === Object.prototype &&
    Object.keys(j).length === 4 && j.kty === 'EC' && j.crv === 'P-256');
  unbase64(j.x,32); unbase64(j.y,32);
  return {kty:'EC',crv:'P-256',x:j.x,y:j.y};
}
function tupleBytes(tuple) {
  if (typeof tuple === 'string') {
    require(tuple.startsWith('LP-KR-POP1\nPOST\n') && tuple.length <= 1024 && /^[\x20-\x7e\n]+$/.test(tuple));
    return utf8.encode(tuple);
  }
  require(Array.isArray(tuple) && tuple.length <= 32 &&
    tuple.every(v => (typeof v === 'string' && v.length <= 256 && /^[\x20-\x7e]*$/.test(v)) ||
      Number.isSafeInteger(v) && v>=0));
  return utf8.encode(JSON.stringify(tuple));
}
function exactTuple(t, label, length) { require(Array.isArray(t) && t[0] === label && t.length === length); }
function context(ctx, pair=false) {
  require(ctx && typeof ctx === 'object');
  return [digest(ctx.accountBinding),id(ctx.pcId),id(ctx.profileId),id(ctx.phoneId),
    id(pair ? ctx.pairId : ctx.sessionId),generation(ctx.generation)];
}
function keyXY(jwk) { const j=pub(jwk); return [j.x,j.y]; }
async function importPublic(jwk, algorithm) {
  return subtle.importKey('jwk',pub(jwk), {name:algorithm,namedCurve:'P-256'}, false,
    algorithm==='ECDSA'?['verify']:[]);
}
async function keypair(algorithm, uses) {
  const kp=await subtle.generateKey({name:algorithm,namedCurve:'P-256'},false,uses);
  const j=await subtle.exportKey('jwk',kp.publicKey);
  return {privateKey:kp.privateKey,publicKey:pub({kty:j.kty,crv:j.crv,x:j.x,y:j.y})};
}
export const generateSigningKey = () => keypair('ECDSA',['sign','verify']);
export const generateEphemeralKey = () => keypair('ECDH',['deriveBits']);
export function randomId() { return hex(c.getRandomValues(new Uint8Array(16))); }
export function randomSecret(n=32) {
  require(Number.isSafeInteger(n) && n>=16 && n<=64);
  return base64(c.getRandomValues(new Uint8Array(n)));
}
export async function sha256Hex(input) { return hex(await subtle.digest('SHA-256',bytes(input))); }
export function popText(pathname,pcId,ts,nonce,bodyHash) {
  require(typeof pathname==='string' && PATH.test(pathname));
  ts=String(ts); require(/^[1-9][0-9]{0,10}$/.test(ts));
  unbase64(nonce,16);
  return ['LP-KR-POP1','POST',pathname,id(pcId),ts,nonce,digest(bodyHash)].join('\n');
}
export async function signTuple(privateKey, tuple) {
  const raw=await subtle.sign({name:'ECDSA',hash:'SHA-256'},privateKey,tupleBytes(tuple));
  require(raw.byteLength===64);
  return base64(raw);
}
export async function verifyTuple(publicJwk,tuple,signature) {
  try {
    const key=await importPublic(publicJwk,'ECDSA');
    return await subtle.verify({name:'ECDSA',hash:'SHA-256'},key,unbase64(signature,64),tupleBytes(tuple));
  } catch { return false; }
}
export async function commitPair(which,ctx,signPub,ephemeralPub,randomSalt) {
  require(ctx && typeof ctx==='object');
  const t=['LP-KR-COMMIT1',role(which),id(ctx.pcId),id(ctx.profileId),id(ctx.phoneId),
    ...keyXY(signPub),...keyXY(ephemeralPub),salt(randomSalt)];
  return sha256Hex(tupleBytes(t));
}
export function pairTranscript(ctx,phone,pc) {
  return ['LP-KR-PAIR1',...context(ctx,true),...keyXY(phone.signingKey),...keyXY(pc.signingKey),
    digest(phone.commit),digest(pc.commit),...keyXY(phone.ephemeralPub),salt(phone.salt),...keyXY(pc.ephemeralPub),salt(pc.salt)];
}
export function sessionStartTuple(ctx,phoneEphem,phoneNonce,expiresAt) {
  return ['LP-KR-SESSION-START1',...context(ctx),time(expiresAt),...keyXY(phoneEphem),salt(phoneNonce)];
}
export function sessionTranscript(ctx,phoneEphem,phoneNonce,pcEphem,pcNonce,expiresAt) {
  return ['LP-KR-SESSION1',...context(ctx),time(expiresAt),...keyXY(phoneEphem),salt(phoneNonce),...keyXY(pcEphem),salt(pcNonce)];
}
async function sharedKey(privateECDH,remotePub,tuple,label) {
  const other=await importPublic(remotePub,'ECDH');
  const raw=new Uint8Array(await subtle.deriveBits({name:'ECDH',public:other},privateECDH,256));
  try {
    const key=await subtle.importKey('raw',raw,'HKDF',false,['deriveBits','deriveKey']);
    const transcriptHash=await subtle.digest('SHA-256',tupleBytes(tuple));
    return {key,salt:transcriptHash,info:label};
  } finally { raw.fill(0); }
}
function hkdf(material,label) {
  return {name:'HKDF',hash:'SHA-256',salt:material.salt,info:utf8.encode(material.info+'/'+label)};
}
export async function deriveSas(privateECDH,remotePub,tuple) {
  exactTuple(tuple,'LP-KR-PAIR1',19);
  const m=await sharedKey(privateECDH,remotePub,tuple,'LP-KR-SAS1');
  return hex(await subtle.deriveBits(hkdf(m,'compare'),m.key,64)).toUpperCase();
}
async function directional(material,label) {
  const key=await subtle.deriveKey(hkdf(material,label+'/key'),material.key,
    {name:'AES-GCM',length:256},false,['encrypt','decrypt']);
  const prefix=new Uint8Array(await subtle.deriveBits(hkdf(material,label+'/iv'),material.key,64));
  return {key,prefix,seq:0,busy:false};
}
export async function deriveSession(privateECDH,remotePub,tuple,which) {
  role(which); exactTuple(tuple,'LP-KR-SESSION1',14);
  const remote=keyXY(remotePub), expected=which==='phone'?tuple.slice(11,13):tuple.slice(8,10);
  require(remote[0]===expected[0] && remote[1]===expected[1] && !usedSessionKeys.has(privateECDH));
  const expiresAt=time(tuple[7]), now=Math.floor(Date.now()/1000);
  require(expiresAt>now && expiresAt<=now+660);
  usedSessionKeys.add(privateECDH);
  const m=await sharedKey(privateECDH,remotePub,tuple,'LP-KR-SESSION1');
  const phone=await directional(m,'phone-to-pc'), pc=await directional(m,'pc-to-phone');
  const s=Object.freeze({});
  internals.set(s,{ctx:tuple.slice(1,7),expiresAt,fileRoot:m,fileIds:new Set(),fileTransfers:new Set(),
     send:which==='phone'?phone:pc,recv:which==='phone'?pc:phone,
     sendDirection:which==='phone'?'phone-to-pc':'pc-to-phone',
     recvDirection:which==='phone'?'pc-to-phone':'phone-to-pc',which});
  return s;
}
function state(session) {
  const s=internals.get(session);
  require(s && Math.floor(Date.now()/1000)<s.expiresAt);
  return s;
}
function nonce(part,seq) {
  require(Number.isSafeInteger(seq) && seq>=0 && seq<=0xffffffff);
  const iv=new Uint8Array(12); iv.set(part.prefix);new DataView(iv.buffer).setUint32(8,seq,false);return iv;
}
function aad(s,rid,direction,seq) {
  // Bind the response to the exact account/profile/device/session and request.
  return tupleBytes(['LP-KR-AAD1',...s.ctx,id(rid),direction,seq]);
}
function jsonBytes(obj) {
  require(obj && typeof obj==='object' && !Array.isArray(obj) && Object.getPrototypeOf(obj)===Object.prototype);
  return utf8.encode(JSON.stringify(obj));
}
export async function encryptEnvelope(session,requestId,plaintextObject) {
  const s=state(session),part=s.send;require(!part.busy);
  id(requestId);
  const data=jsonBytes(plaintextObject), cap=s.which==='phone'?MAX_REQUEST:MAX_RESPONSE;
  require(data.length>0 && data.length<=cap && part.seq<0x100000000);
  part.busy=true;
  const seq=part.seq++;
  try {
    const raw=await subtle.encrypt({name:'AES-GCM',iv:nonce(part,seq),
      additionalData:aad(s,requestId,s.sendDirection,seq),tagLength:128},part.key,data);
    state(session); return {seq,ciphertext:base64(raw)};
  } catch { closeSession(session);throw ERR(); }
  finally {data.fill(0);part.busy=false;}
}
export async function decryptEnvelope(session,requestId,seq,ciphertext) {
  const s=state(session),part=s.recv;require(!part.busy);
  id(requestId);
  require(seq===part.seq && Number.isSafeInteger(seq) && seq<=0xffffffff);
  const cap=s.which==='pc'?MAX_REQUEST:MAX_RESPONSE;
  require(typeof ciphertext==='string' && ciphertext.length<=Math.ceil((cap+16)*4/3));
  const raw=unbase64(ciphertext); require(raw.length>16 && raw.length<=cap+16);
  part.busy=true;
  let plain;
  try {
    plain=new Uint8Array(await subtle.decrypt({name:'AES-GCM',iv:nonce(part,seq),
      additionalData:aad(s,requestId,s.recvDirection,seq),tagLength:128},part.key,raw));
    state(session);
    const serialized=decoder.decode(plain);
    const obj=JSON.parse(serialized);
    require(obj && typeof obj==='object' && !Array.isArray(obj) && JSON.stringify(obj)===serialized);
    part.seq++; return obj;
  } catch { closeSession(session);throw ERR(); }
  finally {plain?.fill(0);part.busy=false;}
}
export function closeSession(session) {
  const s=internals.get(session);
  if(s)for(const t of [...s.fileTransfers])closeFileTransfer(t);
  internals.delete(session);
}

// R2 dedicated binary channel. The control AES-GCM caps above remain unchanged.
// A transfer is scoped to one live parent signed E2E session: nonextractable
// HKDF root is kept only in opaque WeakMap state; no key is exported.
export const FILE_MAX=64*1024*1024;
export const FILE_CHUNK=256*1024;
export const FILE_BATCH_MAX=8;
export const FILE_WIRE_MAX=66+FILE_BATCH_MAX*(4+FILE_CHUNK+16);
const FILE_TYPES=Object.freeze({
  'application/pdf':['pdf'],
  'application/epub+zip':['epub'],
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document':['docx'],
  'text/plain':['txt'],
  'text/html':['html','htm'],
  'application/octet-stream':['pdf','epub','docx','txt','html','htm']
});
const MANIFEST_KEYS=['transferId','totalBytes','sha256','filename','mime','chunkBytes','count','expiresAt'];
const fileInternals=new WeakMap();
function manifestFields(v) {
  require(v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
    MANIFEST_KEYS.every(k=>Object.hasOwn(v,k))&&Object.keys(v).every(k=>MANIFEST_KEYS.includes(k)||k==='ok'&&v.ok===true));
}
function filenameOk(name,mime) {
  if(typeof name!=='string'||!name||utf8.encode(name).length>180||
     /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/u.test(name)||
     /[\ud800-\udfff]/u.test(name)||/^[ .]|[ .]$/.test(name))return false;
  const ext=name.slice(name.lastIndexOf('.')+1).toLowerCase();
  if(!name.includes('.')||!FILE_TYPES[mime]?.includes(ext))return false;
  const stem=name.split('.')[0].trim().toUpperCase();
  return !/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/.test(stem);
}
function fileSize(total,chunk,count) {
  require(Number.isSafeInteger(total)&&total>=1&&total<=FILE_MAX&&chunk===FILE_CHUNK&&
    Number.isSafeInteger(count)&&count===Math.ceil(total/chunk)&&count<=256);
}
export function fileManifest(v) {
  manifestFields(v);
  id(v.transferId);digest(v.sha256);time(v.expiresAt);
  fileSize(v.totalBytes,v.chunkBytes,v.count);
  require(typeof v.mime==='string'&&Object.hasOwn(FILE_TYPES,v.mime)&&filenameOk(v.filename,v.mime));
  const out={};for(const k of MANIFEST_KEYS)out[k]=v[k];
  return out;
}
export async function fileManifestHash(v) {
  const m=fileManifest(v);
  const tuple=['LP-KR-FILE-MANIFEST2',m.transferId,m.totalBytes,m.sha256,m.filename,m.mime,m.chunkBytes,m.count,m.expiresAt];
  // Manifest names are Unicode. Byte representation exact UTF-8 JSON array,
  // unlike fixed ASCII identity transcripts; reject noncanonical surrogates above.
  return sha256Hex(utf8.encode(JSON.stringify(tuple)));
}
function frameSize(m,index) {
  require(Number.isSafeInteger(index)&&index>=0&&index<m.count);
  return Math.min(m.chunkBytes,m.totalBytes-index*m.chunkBytes);
}
export async function deriveFileTransfer(session,manifest,manifestSha256) {
  const s=state(session),m=fileManifest(manifest),hash=digest(manifestSha256);
  require(m.expiresAt<=s.expiresAt&&m.expiresAt>Math.floor(Date.now()/1000)&&
    s.fileTransfers.size===0&&s.fileIds.size<32&&!s.fileIds.has(m.transferId));
  require(await fileManifestHash(m)===hash);
  // A competing derive/close during hash must not reuse transfer key/nonce.
  require(state(session)===s&&s.fileTransfers.size===0&&!s.fileIds.has(m.transferId)&&s.fileIds.size<32);
  s.fileIds.add(m.transferId);
  const t=Object.freeze({});s.fileTransfers.add(t);
  try {
    const label='LP-KR-FILE2/'+m.transferId+'/'+hash+'/pc-to-phone';
    const params=suffix=>({name:'HKDF',hash:'SHA-256',salt:s.fileRoot.salt,info:utf8.encode(label+'/'+suffix)});
    const key=await subtle.deriveKey(params('key'),s.fileRoot.key,{name:'AES-GCM',length:256},false,
      s.which==='pc'?['encrypt']:['decrypt']);
    const prefix=new Uint8Array(await subtle.deriveBits(params('iv'),s.fileRoot.key,64));
    require(state(session)===s&&s.fileTransfers.has(t)&&m.expiresAt>Math.floor(Date.now()/1000));
    fileInternals.set(t,{session,parent:s,manifest:m,hash,key,prefix,next:0,busy:false});
    return t;
  }catch{closeFileTransfer(t);s.fileTransfers.delete(t);throw ERR();}
}
function liveFile(transfer) {
  const f=fileInternals.get(transfer);
  require(f&&state(f.session)===f.parent&&f.parent.fileTransfers.has(transfer)&&
    f.manifest.expiresAt>Math.floor(Date.now()/1000));
  return f;
}
function fileAAD(f,index) {
  const m=f.manifest;
  return tupleBytes(['LP-KR-FILE-CHUNK2',...f.parent.ctx,m.transferId,f.hash,index,m.count,m.totalBytes,m.chunkBytes]);
}
export async function encryptFileFrame(transfer,index,rawBytes) {
  let f;
  try{
    f=liveFile(transfer);require(f.parent.which==='pc'&&!f.busy&&index===f.next);
    const data=bytes(rawBytes);require(typeof rawBytes!=='string'&&data.length===frameSize(f.manifest,index));
    f.busy=true;
    const raw=await subtle.encrypt({name:'AES-GCM',iv:nonce(f,index),additionalData:fileAAD(f,index),tagLength:128},f.key,data);
    liveFile(transfer);f.next++;return new Uint8Array(raw);
  }catch{closeFileTransfer(transfer);throw ERR();}
  finally{if(f)f.busy=false;}
}
export async function decryptFileFrame(transfer,index,ciphertextBytes) {
  let f;
  try{
    f=liveFile(transfer);require(f.parent.which==='phone'&&!f.busy&&index===f.next);
    const data=bytes(ciphertextBytes);require(typeof ciphertextBytes!=='string'&&data.length===frameSize(f.manifest,index)+16);
    f.busy=true;
    const raw=new Uint8Array(await subtle.decrypt({name:'AES-GCM',iv:nonce(f,index),additionalData:fileAAD(f,index),tagLength:128},f.key,data));
    try{liveFile(transfer);require(raw.length===frameSize(f.manifest,index));}
    catch{raw.fill(0);throw ERR();}
    f.next++;return raw;
  }catch{closeFileTransfer(transfer);throw ERR();}
  finally{if(f)f.busy=false;}
}
export function closeFileTransfer(t) {
  const f=fileInternals.get(t);
  if(f){f.prefix.fill(0);f.parent.fileTransfers.delete(t);}
  fileInternals.delete(t);
}
function fromHex(s) {
  id(s);return Uint8Array.from(s.match(/../g),v=>parseInt(v,16));
}
function objectExact(v,keys) {
  require(v&&typeof v==='object'&&Object.getPrototypeOf(v)===Object.prototype&&
    Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k)));
}
export function encodeFileBatch(v) {
  objectExact(v,['transferId','phoneId','sessionId','generation','firstIndex','frames']);
  const transfer=fromHex(v.transferId),phone=fromHex(v.phoneId),sid=fromHex(v.sessionId);
  generation(v.generation);
  require(Number.isSafeInteger(v.firstIndex)&&v.firstIndex>=0&&v.firstIndex<256&&
    Array.isArray(v.frames)&&v.frames.length>=1&&v.frames.length<=FILE_BATCH_MAX&&v.firstIndex+v.frames.length<=256);
  const frames=v.frames.map(x=>{require(typeof x!=='string');const b=bytes(x);require(b.length>=17&&b.length<=FILE_CHUNK+16);return b;});
  const length=66+frames.reduce((sum,b)=>sum+4+b.length,0);require(length<=FILE_WIRE_MAX);
  const out=new Uint8Array(length);out.set([75,82,70,50],0);out.set(transfer,4);out.set(phone,20);out.set(sid,36);
  const view=new DataView(out.buffer);view.setBigUint64(52,BigInt(v.generation),false);
  view.setUint32(60,v.firstIndex,false);view.setUint16(64,frames.length,false);
  let at=66;for(const frame of frames){view.setUint32(at,frame.length,false);at+=4;out.set(frame,at);at+=frame.length;}
  return out;
}
export function decodeFileBatch(rawBytes,expected) {
  objectExact(expected,['transferId','phoneId','sessionId','generation','expectedIndex','totalBytes','chunkBytes','count']);
  const transferId=id(expected.transferId),phoneId=id(expected.phoneId),sessionId=id(expected.sessionId);
  generation(expected.generation);fileSize(expected.totalBytes,expected.chunkBytes,expected.count);
  frameSize(expected,expected.expectedIndex);
  require(typeof rawBytes!=='string');const raw=bytes(rawBytes);
  require(raw.length>=87&&raw.length<=FILE_WIRE_MAX&&raw[0]===75&&raw[1]===82&&raw[2]===70&&raw[3]===50);
  require(hex(raw.subarray(4,20))===transferId&&hex(raw.subarray(20,36))===phoneId&&hex(raw.subarray(36,52))===sessionId);
  const view=new DataView(raw.buffer,raw.byteOffset,raw.byteLength);
  require(view.getBigUint64(52,false)===BigInt(expected.generation));
  const firstIndex=view.getUint32(60,false),frameCount=view.getUint16(64,false);
  require(firstIndex===expected.expectedIndex&&frameCount>=1&&frameCount<=FILE_BATCH_MAX&&firstIndex+frameCount<=expected.count);
  const frames=[];let at=66;
  for(let i=0;i<frameCount;i++){
    require(at+4<=raw.length);const len=view.getUint32(at,false);at+=4;
    require(len===frameSize(expected,firstIndex+i)+16&&at+len<=raw.length);
    frames.push(raw.subarray(at,at+len));at+=len;
  }
  require(at===raw.length);
  return {firstIndex,frames,nextIndex:firstIndex+frameCount};
}
