'use strict';
const { randomUUID, randomBytes, createHash } = require('node:crypto');
const { atlasPreflight } = require('./personalAtlas');
const { validJPEG } = require('./studyChapter');
const FINISHED_TTL = 10 * 60 * 1000;
const DRAFT_TTL = 60 * 60 * 1000;
const MAX_FILE = 750000;
const MAX_DRAFT = 14000000; // ~19 MB encoded; bounded separately from source text
const MAX_GLOBAL = 72000000;
const MAX_DRAFTS = 64;
const MAX_ASSETS = 100;
const uid = x => typeof x==='number'||typeof x==='string' ? String(x) : '';
const fail=error=>({ok:false,error});
const digest=b=>createHash('sha256').update(b).digest('hex');

// Storage is injected: only persistence is responsible for the atomic final
// commit, permanent quota and compare-and-swap. Staged JPEGs live in memory.
function createAtlasDrafts({ consent, commit, connectionActive=async()=>true, now=Date.now }) {
  if(typeof consent!=='function'||typeof commit!=='function')throw Error('ATLAS_STORE_CONFIGURATION');
  const all=new Map(), tickets=new Map();
  function sweep(){
    for(const [id,t] of tickets)if(t.until<=now())tickets.delete(id);
    for(const [id,d] of all)if(d.until<=now()&&!d.writing)all.delete(id);
  }
  function locate(owner,draft){
    sweep();
    const d=all.get(draft);
    return d&&d.owner===uid(owner)?d:null;
  }
  async function gate(owner){
    if(!uid(owner))return null;
    const v=await consent(owner);
    return typeof v==='string'&&v?v:null;
  }
  const timer=setInterval(sweep,60000);
  timer.unref?.();
  const api={
    dispose(){clearInterval(timer);tickets.clear();all.clear();},
    retireConnections(ids){for(const [token,t] of tickets)if(ids.includes(t.connection))tickets.delete(token);},
    async prepareImage(owner,draft,connection){
      const grant=await gate(owner);
      if(!grant)return fail('CLOUD_CONSENT_REQUIRED');
      const d=locate(owner,draft);
      if(!d||d.grant!==grant)return fail('ATLAS_DRAFT_NOT_FOUND');
      if(d.writing||d.result)return fail('ATLAS_DRAFT_CLOSED');
      if(tickets.size>=200||[...tickets.values()].filter(t=>t.draft===draft).length>=4)return fail('ATLAS_TICKET_LIMIT');
      const token=randomBytes(32).toString('base64url');
      tickets.set(token,{owner,draft,connection,until:now()+5*60000});
      return {ok:true,authorization:'AtlasImage '+token,expires_in_seconds:300};
    },
    async uploadImage(token,bytes){
      sweep();
      if(typeof token!=='string'||!/^[-_a-zA-Z0-9]{43}$/.test(token))return fail('ATLAS_UPLOAD_EXPIRED');
      const t=tickets.get(token);
      if(!t)return fail('ATLAS_UPLOAD_EXPIRED');
      tickets.delete(token);
      if(t.connection&&!await connectionActive(t.owner,t.connection))return fail('ATLAS_UPLOAD_EXPIRED');
      return api.putImage(t.owner,t.draft,bytes);
    },
    async start(owner){
      const grant=await gate(owner);
      if(!grant)return fail('CLOUD_CONSENT_REQUIRED');
      sweep();
      const key=uid(owner);
      if(all.size>=MAX_DRAFTS||[...all.values()].filter(d=>d.owner===key&&!d.result).length>=2)return fail('ATLAS_DRAFT_LIMIT');
      const draft=randomUUID();
      all.set(draft,{owner:key,grant,until:now()+DRAFT_TTL,assets:new Map(),bytes:0,validated:null,writing:false,result:null});
      return {ok:true,draft,expires_in_seconds:DRAFT_TTL/1000};
    },
    async putImage(owner,draft,bytes){
      const grant=await gate(owner);
      if(!grant)return fail('CLOUD_CONSENT_REQUIRED');
      const d=locate(owner,draft);
      if(!d||d.grant!==grant)return fail('ATLAS_DRAFT_NOT_FOUND');
      if(d.writing||d.result)return fail('ATLAS_DRAFT_CLOSED');
      if(!Buffer.isBuffer(bytes)||bytes.length>MAX_FILE||!validJPEG(bytes))return fail('ATLAS_JPEG_REQUIRED');
      const sha256=digest(bytes);
      const duplicate=[...d.assets.entries()].find(([_ref,v])=>v.sha256===sha256);
      if(duplicate)return {ok:true,image_ref:duplicate[0],sha256};
      if(d.assets.size>=MAX_ASSETS||d.bytes+bytes.length>MAX_DRAFT||
        [...all.values()].reduce((sum,x)=>sum+x.bytes,0)+bytes.length>MAX_GLOBAL)return fail('ATLAS_IMAGE_QUOTA');
      const image_ref=randomUUID();
      d.assets.set(image_ref,{sha256,bytes:Buffer.from(bytes)});
      d.bytes+=bytes.length;
      return {ok:true,image_ref,sha256};
    },
    async validate(owner,draft,payload){
      const grant=await gate(owner);
      if(!grant)return fail('CLOUD_CONSENT_REQUIRED');
      const d=locate(owner,draft);
      if(!d||d.grant!==grant)return fail('ATLAS_DRAFT_NOT_FOUND');
      if(d.writing||d.result)return fail('ATLAS_DRAFT_CLOSED');
      d.validated=null;
      const result=atlasPreflight(payload);
      if(!result.ok)return result;
      const missing=result.asset_refs.filter(ref=>!d.assets.has(ref));
      if(missing.length)return {ok:false,error:'ATLAS_IMAGES_MISSING',missing};
      const safe=JSON.parse(JSON.stringify(payload));  // never retain a mutable input borrowed from the HTTP caller
      const bound=result.asset_refs.map(ref=>[ref,d.assets.get(ref).sha256]).sort((a,b)=>a[0].localeCompare(b[0]));
      const fingerprint=digest(JSON.stringify([result.sha256,bound]));
      d.validated={fingerprint,payload:safe,refs:result.asset_refs};
      return {ok:true,fingerprint,counts:result.counts};
    },
    async finish(owner,draft,fingerprint){
      const grant=await gate(owner);
      if(!grant)return fail('CLOUD_CONSENT_REQUIRED');
      const d=locate(owner,draft);
      if(!d||d.grant!==grant)return fail('ATLAS_DRAFT_NOT_FOUND');
      if(typeof fingerprint!=='string'||!fingerprint||d.validated?.fingerprint!==fingerprint)return fail('ATLAS_VALIDATION_CHANGED');
      if(d.result)return {...d.result,idempotent:true};
      if(d.writing)return fail('ATLAS_COMMIT_IN_PROGRESS');
      d.writing=true;
      try {
        const result=await commit(owner,{draft,fingerprint,grant:d.grant,payload:d.validated.payload,
          assets:new Map(d.validated.refs.map(ref=>[ref,d.assets.get(ref)]))});
        if(!result?.ok)return result||fail('ATLAS_DELIVERY_FAILED');
        d.result=result;d.assets.clear();d.bytes=0;d.validated.payload=null;
        d.until=now()+FINISHED_TTL;
        return result;
      } finally {d.writing=false;}
    }
  };
  return api;
}
module.exports={createAtlasDrafts,MAX_FILE,MAX_DRAFT};
