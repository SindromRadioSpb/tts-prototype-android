'use strict';

const {createHash,randomBytes}=require('node:crypto');
const ID=/^fm-[a-f0-9]{32}$/;
const SHA=/^[a-f0-9]{64}$/;
const NATIVE_ID=/^[A-Za-z0-9._~:-]{1,200}$/;
const {buildEnvelope}=require('../lib/freshPersonalMediaEnvelope');
const FIELDS=['manifest','lesson_rows','context_layer'];
const size=value=>Buffer.byteLength(value,'utf8');
const hash=value=>createHash('sha256').update(value,'utf8').digest('hex');

// Canonical form over a parsed JSON tree; use null-prototype objects so keys
// cannot fall out of a digest. Disallow prototype keys and excessive nesting.
function canonical(input,depth=0) {
  if(depth>36) throw new Error('JSON nesting limit');
  if(Array.isArray(input)) return input.map(v=>canonical(v,depth+1));
  if(input===null||typeof input!=='object') return input;
  const out=Object.create(null);
  for(const key of Object.keys(input).sort()){
    if(['__proto__','constructor','prototype'].includes(key)) throw new Error('Reserved key');
    out[key]=canonical(input[key],depth+1);
  }
  return out;
}
const encode=input=>JSON.stringify(canonical(input));
function shape(value) {
  return value && typeof value==='object' && !Array.isArray(value) &&
    Object.keys(value).length===FIELDS.length && FIELDS.every(k=>Object.hasOwn(value,k)) &&
    value.manifest?.schema==='personal-media-release-v1' && SHA.test(value.manifest.sha256||'') &&
    Array.isArray(value.lesson_rows) && value.lesson_rows.length>=1 && value.lesson_rows.length<=1000 &&
    value.context_layer?.schema==='word-gloss-ai-layer-v1';
}
const live=`EXISTS (
  SELECT 1 FROM consent_records c WHERE c.user_id=?1 AND c.consent_key=?3
    AND CAST(c.id AS TEXT)=?2 AND c.granted=1 AND c.consent_version=?4
    AND c.id=(SELECT n.id FROM consent_records n WHERE n.user_id=?1 AND n.consent_key=?3 ORDER BY n.created_at DESC,n.rowid DESC LIMIT 1)
) AND NOT EXISTS (
  SELECT 1 FROM consent_records n WHERE n.user_id=?1 AND n.consent_key=?3 AND n.granted=0 AND n.purged_at IS NULL
)`;

function createFreshMediaStore({db,validateRelease,consentVersion,consentKey='cloud_texts',
  maxBytes=8*1024*1024,ownerBytes=64*1024*1024,ownerCount=16,
  now=()=>new Date().toISOString(),mint=()=>('fm-'+randomBytes(16).toString('hex'))}={}) {
  if(typeof db!=='function'||(validateRelease!==undefined&&typeof validateRelease!=='function')||typeof consentVersion!=='string'||
     !consentVersion||consentKey!=='cloud_texts'||![maxBytes,ownerBytes,ownerCount].every(x=>Number.isSafeInteger(x)&&x>0)) {
    throw new TypeError('Trusted store configuration required');
  }
  const params=p=>typeof p?.ownerId==='string'&&p.ownerId&&typeof p.grantId==='string'&&p.grantId?
    [p.ownerId,p.grantId,consentKey,consentVersion]:null;
  const get=(sql,p)=>new Promise((ok,no)=>db().get(sql,p,(e,r)=>e?no(e):ok(r)));
  const run=(sql,p)=>new Promise((ok,no)=>db().run(sql,p,function(e){e?no(e):ok(this.changes);}));
  const receipt=(r,replay=false)=>({ok:true,id:r.id,revision:'rev:'+r.digest,replay});

  // Existing consent IDs are random strings. Break an equal timestamp with
  // SQLite append order, so an immediate revoke cannot lose to an older grant.
  async function currentGrant(ownerId) {
    if(typeof ownerId!=='string'||!ownerId) return null;
    const row=await get(`SELECT id,granted,consent_version FROM consent_records c
      WHERE c.user_id=?1 AND c.consent_key=?2
      ORDER BY c.created_at DESC,c.rowid DESC LIMIT 1`,[ownerId,consentKey]);
    if(row?.granted!==1||row.consent_version!==consentVersion||row.id==null) return null;
    const grantId=String(row.id);
    return await get('SELECT 1 AS live WHERE '+live,[ownerId,grantId,consentKey,consentVersion])?grantId:null;
  }

  function selectors(packet) {
    const material=packet?.manifest?.material_id,revision=packet?.manifest?.table?.revision_id;
    return typeof material==='string'&&typeof revision==='string'&&
      NATIVE_ID.test(material)&&NATIVE_ID.test(revision)?[material,revision]:null;
  }

  // Internal composition point only: bind a native save accepted by the
  // producer authority. Never call this from the release POST, never enroll
  // a proposal, and never treat an arbitrary client JSON as native evidence.
  // Only the derived portable packet is stored, not raw sources or metadata.
  async function pinEvidence(principal,evidence) {
    const p=params(principal);
    if(!p)return {ok:false,error:'UNAUTHORIZED'};
    if(!await get('SELECT 1 AS live WHERE '+live,p))return {ok:false,error:'CONSENT_REQUIRED'};
    let payload,serialized;
    try {
      payload=await buildEnvelope(evidence);
      serialized=encode(payload);
    } catch (_) {return {ok:false,error:'INVALID_EVIDENCE'};}
    const key=selectors(payload),bytes=size(serialized),digest=hash(serialized);
    if(!key)return {ok:false,error:'INVALID_EVIDENCE'};
    if(bytes>maxBytes)return {ok:false,error:'SIZE_LIMIT'};
    const changed=await run(`INSERT INTO assistant_fresh_media_pins
      (user_id,grant_id,material_id,table_revision_id,digest,payload_json,bytes,created_at)
      SELECT ?1,?2,?5,?6,?7,?8,?9,?10 WHERE ${live}
      AND (SELECT COUNT(*) FROM assistant_fresh_media_pins WHERE user_id=?1)<?11
      AND (SELECT COALESCE(SUM(bytes),0) FROM assistant_fresh_media_pins WHERE user_id=?1)+?9<=?12
      ON CONFLICT(user_id,grant_id,material_id,table_revision_id) DO NOTHING`,
      [...p,...key,digest,serialized,bytes,now(),ownerCount,ownerBytes]);
    if(changed===1)return {ok:true,state:'pinned',revision:'rev:'+digest};
    const existing=await readPin(p,key);
    if(!existing)return {ok:false,error:'NO_GRANT_OR_QUOTA'};
    if(existing.digest!==digest||existing.payload_json!==serialized)return {ok:false,error:'PIN_CONFLICT'};
    return {ok:true,state:'pinned',revision:'rev:'+digest};
  }

  async function readPin(p,key) {
    const row=await get(`SELECT digest,payload_json,bytes FROM assistant_fresh_media_pins
      WHERE user_id=?1 AND grant_id=?2 AND material_id=?5 AND table_revision_id=?6 AND ${live}`,[...p,...key]);
    if(!row||row.bytes>maxBytes||size(row.payload_json)!==row.bytes||hash(row.payload_json)!==row.digest)return null;
    return row;
  }

  // principal comes from the account boundary, never from request JSON.
  // The validator must bind ALL payload components to independently trusted evidence.
  async function publish(principal,input) {
    const p=params(principal);
    if(!p) return {ok:false,error:'UNAUTHORIZED'};
    if(!await get('SELECT 1 AS live WHERE '+live,p)) return {ok:false,error:'CONSENT_REQUIRED'};
    let serialized;
    try {
      const supplied=JSON.stringify(input);
      if(!supplied) return {ok:false,error:'INVALID_RELEASE'};
      if(size(supplied)>maxBytes) return {ok:false,error:'SIZE_LIMIT'};
      const clean=JSON.parse(supplied);
      if(!shape(clean)) return {ok:false,error:'INVALID_RELEASE'};
      serialized=encode(clean);
      if(validateRelease) {
        // Adapter seam for the independent verification fixture.
        if(await validateRelease(clean,Object.freeze({ownerId:p[0],grantId:p[1]}))!==true ||
           encode(clean)!==serialized) return {ok:false,error:'INVALID_RELEASE'};
      }else{
        const key=selectors(clean);
        if(!key||(await readPin(p,key))?.payload_json!==serialized)
          return {ok:false,error:'INVALID_RELEASE'};
      }
    } catch(_) {return {ok:false,error:'INVALID_RELEASE'};}
    const bytes=size(serialized),digest=hash(serialized);
    if(bytes>maxBytes) return {ok:false,error:'SIZE_LIMIT'};

    // One write owns the quota, consent recheck, and all component bytes.
    const id=mint();
    if(typeof id!=='string'||!ID.test(id)) throw new Error('INVALID_MINT');
    const changed=await run(`INSERT INTO assistant_fresh_media(user_id,grant_id,id,digest,payload_json,bytes,created_at)
      SELECT ?1,?2,?5,?6,?7,?8,?9 WHERE ${live}
      AND (SELECT COUNT(*) FROM assistant_fresh_media WHERE user_id=?1)<?10
      AND (SELECT COALESCE(SUM(bytes),0) FROM assistant_fresh_media WHERE user_id=?1)+?8<=?11
      ON CONFLICT(user_id,grant_id,digest) DO NOTHING`,
    [...p,id,digest,serialized,bytes,now(),ownerCount,ownerBytes]);
    if(changed===1) return receipt({id,digest});
    const existing=await get('SELECT id,digest FROM assistant_fresh_media WHERE user_id=?1 AND grant_id=?2 AND digest=?5 AND '+live,[...p,digest]);
    return existing?receipt(existing,true):{ok:false,error:'NO_GRANT_OR_QUOTA'};
  }

  async function read(principal,id) {
    const p=params(principal);
    if(!p||typeof id!=='string'||!ID.test(id)) return null;
    const row=await get('SELECT id,digest,bytes,payload_json FROM assistant_fresh_media WHERE user_id=?1 AND grant_id=?2 AND id=?5 AND '+live,[...p,id]);
    if(!row||row.bytes>maxBytes||size(row.payload_json)!==row.bytes||hash(row.payload_json)!==row.digest) return null;
    const payload=JSON.parse(row.payload_json);
    if(!shape(payload)) return null;
    return {...receipt(row),payload};
  }
  // Called by the internal revoke hook or sweep before acknowledging deletion.
  // Scope to the specified revoke even if the owner has since granted again.
  // Do not stamp purged_at here: the identity layer owns the combined deletion,
  // including other cloud_texts stores and the authoritative evidence store.
  async function purgeBeforeRevocation(ownerId,revokeId) {
    if(typeof ownerId!=='string'||!ownerId||typeof revokeId!=='string'||!revokeId) {
      throw new TypeError('Scoped revocation required');
    }
    const removed=await run(`DELETE FROM assistant_fresh_media
      WHERE user_id=?1 AND EXISTS (
        SELECT 1 FROM consent_records r JOIN consent_records g
          ON g.user_id=r.user_id AND g.consent_key=r.consent_key
        WHERE r.user_id=?1 AND CAST(r.id AS TEXT)=?2 AND r.consent_key=?3
          AND r.granted=0 AND g.granted=1 AND CAST(g.id AS TEXT)=assistant_fresh_media.grant_id
          AND (g.created_at<r.created_at OR (g.created_at=r.created_at AND g.rowid<r.rowid))
      )`,[ownerId,revokeId,consentKey]);
    return {removed};
  }

  return Object.freeze({pinEvidence,publish,read,currentGrant,purgeBeforeRevocation});
}
module.exports={createFreshMediaStore};
