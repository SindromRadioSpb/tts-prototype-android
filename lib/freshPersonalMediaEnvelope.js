'use strict';

const Release=require('./freshPersonalMediaRelease');
const ID=/^[A-Za-z0-9._~:-]{1,200}$/;
const MAX_BYTES=8*1024*1024;
const PROPOSAL=['manifest','lesson_rows','context_layer'];
const RESERVED=new Set(['__proto__','constructor','prototype']);
const stringId=v=>typeof v==='string'&&ID.test(v);
const object=v=>v!==null&&typeof v==='object'&&
 (Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null);
const shape=(o,fields)=>object(o)&&Object.keys(o).length===fields.length&&
 fields.every(k=>Object.hasOwn(o,k));

// This is a canonical JSON transport, not an object coercion. Preserve every
// value/code unit; allow object member reordering but not reordered arrays,
// Unicode normalization, omitted fields, extra fields or JSON aliases.
function canonical(v,depth=0) {
 if(depth>36)throw new TypeError('JSON depth');
 if(v===null||typeof v==='string'||typeof v==='boolean'||Number.isFinite(v)&&!Object.is(v,-0))return v;
 if(Array.isArray(v)){
  if(Object.getPrototypeOf(v)!==Array.prototype||Reflect.ownKeys(v).length!==v.length+1)
   throw new TypeError('Invalid JSON array');
  return Array.from({length:v.length},(_,i)=>{
   const d=Object.getOwnPropertyDescriptor(v,String(i));
   if(!d?.enumerable||!Object.hasOwn(d,'value'))throw new TypeError('Invalid JSON entry');
   return canonical(d.value,depth+1);
  });
 }
 if(!object(v))throw new TypeError('Invalid JSON object');
 const ks=Reflect.ownKeys(v);
 if(ks.some(k=>typeof k!=='string'||RESERVED.has(k)))throw new TypeError('Reserved JSON key');
 const out=Object.create(null);
 for(const k of ks.sort()){
  const d=Object.getOwnPropertyDescriptor(v,k);
  if(!d.enumerable||!Object.hasOwn(d,'value'))throw new TypeError('Invalid JSON property');
  out[k]=canonical(d.value,depth+1);
 }
 return out;
}
const encode=v=>JSON.stringify(canonical(v));

async function buildEnvelope(trustedEvidence){
 // Isolate caller-owned data across async manifest hashing. Never publish the
 // trusted native snapshots; they can contain local-only provider settings.
 const e=JSON.parse(encode(trustedEvidence));
 const manifest=await Release.build(e);
 return {
  manifest,
  lesson_rows:e.table.rows.map(({stable_row_id,he_plain,he_niqqud,translit,translit_ru,ru},order_index)=>
   ({stable_row_id,order_index,he_plain,he_niqqud,translit,translit_ru,ru})),
  context_layer:e.context_layer,
 };
}

// Server composition only. The selector is untrusted input. loadTrustedEvidence
// must resolve it inside the authenticated creator/account + grant, using
// authoritative independent native snapshots and review/clock evidence; never
// the proposal or an owner-controlled staging copy of it. The returned record
// must attest {ownerId,grantId,evidence}. This validator does not grant consent;
// the private store must separately recheck current consent at transaction time.
function makeEnvelopeVerification({loadTrustedEvidence,maxBytes=MAX_BYTES}={}){
 if(typeof loadTrustedEvidence!=='function'||!Number.isSafeInteger(maxBytes)||
    maxBytes<1||maxBytes>MAX_BYTES)throw new TypeError('Trusted evidence loader required');
 return async function verifyEnvelope(proposed,principal){
  try{
   const {ownerId,grantId}=principal||{};
   if(!stringId(ownerId)||!stringId(grantId))return false;
   const bytes=encode(proposed);
   if(Buffer.byteLength(bytes,'utf8')>maxBytes)return false;
   const p=JSON.parse(bytes);
   if(!shape(p,PROPOSAL)||p.manifest?.schema!==Release.SCHEMA||
      !Array.isArray(p.lesson_rows)||p.lesson_rows.length<1||p.lesson_rows.length>1000||
      p.context_layer?.schema!=='word-gloss-ai-layer-v1')return false;
   const materialId=p.manifest.material_id,tableRevisionId=p.manifest.table?.revision_id;
   if(!stringId(materialId)||!stringId(tableRevisionId))return false;
   const record=await loadTrustedEvidence(Object.freeze({ownerId,grantId,materialId,tableRevisionId}));
   if(!record||record.ownerId!==ownerId||record.grantId!==grantId||
      record.evidence?.material_id!==materialId||
      record.evidence?.table?.table_revision_id!==tableRevisionId)return false;
   return encode(await buildEnvelope(record.evidence))===bytes;
  }catch(_){return false;}
 };
}

module.exports={makeEnvelopeVerification,buildEnvelope};
