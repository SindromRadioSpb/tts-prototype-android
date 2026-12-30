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
  internals.set(s,{ctx:tuple.slice(1,7),expiresAt,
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
  } catch { internals.delete(session);throw ERR(); }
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
  } catch { internals.delete(session);throw ERR(); }
  finally {plain?.fill(0);part.busy=false;}
}
export function closeSession(session) { internals.delete(session); }
