'use strict';
const { createHash, randomBytes } = require('node:crypto');
const { projectPersonalAtlas } = require('./personalAtlasProjection');
const { atlasPreflight } = require('./personalAtlas');
const searchEngine = require('../public/js/atlas-search');
const ATLAS_ID = /^pa-[0-9a-f]{24}$/;
const FILE_ID = /^[a-f0-9]{64}$/;
const SECTION = /^[a-z][a-z0-9-]{0,63}$/;
const dir = id=>'/api/me/assistant/atlases/'+id+'/';
const hall = id=>'/library.html?personal_atlas='+id;
const dbGet=(d,sql,args)=>new Promise((resolve,reject)=>d.get(sql,args,(e,v)=>e?reject(e):resolve(v)));
const dbAll=(d,sql,args)=>new Promise((resolve,reject)=>d.all(sql,args,(e,v)=>e?reject(e):resolve(v)));
const dbRun=(d,sql,args)=>new Promise((resolve,reject)=>d.run(sql,args,function(e){e?reject(e):resolve(this.changes);}));
const hash=b=>createHash('sha256').update(b).digest('hex');
const USER_BYTES=96*1024*1024;
const MAX_PER_OWNER=32;
function atlasStore({db, consentKey, consentVersion, now=()=>new Date().toISOString()}) {
  const d=()=>typeof db==='function'?db():db;
  const active="(SELECT coalesce(granted,0) FROM consent_records WHERE user_id=? AND consent_key=? ORDER BY created_at DESC,id DESC LIMIT 1)=1 AND (SELECT consent_version FROM consent_records WHERE user_id=? AND consent_key=? ORDER BY created_at DESC,id DESC LIMIT 1)=?";
  const cargs=u=>[u,consentKey,u,consentKey,consentVersion];
  const present=(u,digest)=>dbGet(d(), "SELECT id,counts_json FROM assistant_personal_atlases WHERE user_id=? AND content_digest=? AND "+active,[u,digest,...cargs(u)]);
  const outcome=(id,counts,idempotent=false)=>({ok:true,status:'READY',id,counts,url:hall(id),...(idempotent?{idempotent:true}:{})});
  async function currentGrant(u) {
    const row=await dbGet(d(),'SELECT id,granted,consent_version FROM consent_records WHERE user_id=? AND consent_key=? ORDER BY created_at DESC,id DESC LIMIT 1',[u,consentKey]);
    return row && Number(row.granted)===1 && row.consent_version===consentVersion ? String(row.id) : null;
  }
  const connected=async(u,connection)=>!connection||!!(await dbGet(d(),
    "SELECT 1 AS active FROM assistant_connections WHERE user_id=? AND connection_id=? AND scope='orders' AND revoked_at IS NULL",[u,connection]));
  async function commit(u,{payload,assets,grant,connection}) {
    const current=await currentGrant(u);
    if(!current || grant!==current)return {ok:false,error:'CLOUD_CONSENT_REQUIRED'};
    if(!await connected(u,connection))return {ok:false,error:'ATLAS_CONNECTION_RETIRED'};
    const result=atlasPreflight(payload);
    if(!result.ok)return result;
    if(!(assets instanceof Map)||result.asset_refs.some(a=>!assets.has(a)))return {ok:false,error:'ATLAS_IMAGES_MISSING'};
    const imgs={}, refs=new Map();
    for(const ref of result.asset_refs){
      const img=assets.get(ref);
      if(!Buffer.isBuffer(img?.bytes)||!FILE_ID.test(img.sha256)||hash(img.bytes)!==img.sha256)return {ok:false,error:'ATLAS_IMAGE_MISMATCH'};
      refs.set(ref,img.sha256);
      imgs[img.sha256]=img.bytes.toString('base64');
    }
    // Reference UUIDs are draft-local. Identical original and assets across
    // reconnects/retries still resolve to the same owner-private atlas.
    const canonical=JSON.parse(JSON.stringify(payload));
    for(const section of canonical.sections)for(const pg of section.pages){
      const replace=x=>refs.get(x);
      pg.image_ref=replace(pg.image_ref);
      for(const b of pg.blocks){
        if(b.type==='figure')b.image_ref=replace(b.image_ref);
        if(b.type==='table')for(const p of b.profiles||[])p.image_ref=replace(p.image_ref);
      }
    }
    const fingerprint=hash(JSON.stringify(stable(canonical)));
    const old=await present(u,fingerprint);
    if(old)return await connected(u,connection)?outcome(old.id,JSON.parse(old.counts_json),true):{ok:false,error:'ATLAS_CONNECTION_RETIRED'};
    const id='pa-'+randomBytes(12).toString('hex');
    const view=projectPersonalAtlas(payload,id,ref=>dir(id)+'images/'+refs.get(ref));
    const ss=Object.fromEntries(view.sections);
    // The search engine reads the same paired blocks; exclude worked answers
    // so a quick search for the task cannot disclose it before the exercise.
    const safeSearch=Object.values(ss).map(s=>({...s,pages:s.pages.map(p=>({...p,items:p.items.filter(i=>!(/:step\d+$/.test(i.id)))}))}));
    const ix=searchEngine.buildIndex(safeSearch,{});ix.atlas_id=id;
    const doc=JSON.stringify({index:view.index,sections:ss,search:ix,source:payload.source});
    const asset=JSON.stringify(imgs);
    const bytes=Buffer.byteLength(doc)+Buffer.byteLength(asset);
    if(bytes>24*1024*1024)return {ok:false,error:'ATLAS_STORAGE_LIMIT'};
    const connectionGuard=connection?" AND EXISTS (SELECT 1 FROM assistant_connections WHERE user_id=? AND connection_id=? AND scope='orders' AND revoked_at IS NULL)":"";
    const connectionArgs=connection?[u,connection]:[];
    const inserted=await dbRun(d(), "INSERT INTO assistant_personal_atlases (user_id,id,content_digest,title_ru,title_he,counts_json,document_json,asset_json,stored_bytes,created_at) SELECT ?,?,?,?,?,?,?,?,?,? WHERE "+active+
      " AND CAST((SELECT id FROM consent_records WHERE user_id=? AND consent_key=? ORDER BY created_at DESC,id DESC LIMIT 1) AS TEXT)=?" +
      " AND (SELECT coalesce(sum(stored_bytes),0) FROM assistant_personal_atlases WHERE user_id=?) + ? <= ?"+
      " AND (SELECT count(*) FROM assistant_personal_atlases WHERE user_id=?) < ?"+
      connectionGuard+" ON CONFLICT(user_id,content_digest) DO NOTHING",
      [u,id,fingerprint,payload.title.ru,payload.title.he,JSON.stringify(result.counts),doc,asset,bytes,now(),...cargs(u),u,consentKey,current,u,bytes,USER_BYTES,u,MAX_PER_OWNER,...connectionArgs]);
    if(inserted)return outcome(id,result.counts);
    const repeat=await present(u,fingerprint);
    if(repeat&&await connected(u,connection))return outcome(repeat.id,JSON.parse(repeat.counts_json),true);
    return {ok:false,error:'ATLAS_QUOTA_OR_CONSENT'};
  }
  async function list(u) {
    const rows=await dbAll(d(), 'SELECT id,title_ru,title_he,counts_json,created_at FROM assistant_personal_atlases WHERE user_id=? AND '+active+' ORDER BY created_at DESC,id LIMIT ?',[u,...cargs(u),MAX_PER_OWNER]);
    return {ok:true,atlases:rows.map(({counts_json,...r})=>({...r,counts:JSON.parse(counts_json),url:hall(r.id)}))};
  }
  async function file(u,id,kind,part) {
    if(!ATLAS_ID.test(id))return null;
    const image=kind==='image';
    if(image){
      if(!FILE_ID.test(part))return null;
      const row=await dbGet(d(),'SELECT jpeg_base64 FROM assistant_personal_atlas_images WHERE user_id=? AND atlas_id=? AND sha256=? AND '+active,[u,id,part,...cargs(u)]);
      return row?.jpeg_base64?Buffer.from(row.jpeg_base64,'base64'):null;
    }
    const safePath=kind==='index'?'$.index':kind==='search'?'$.search':
      kind==='section'&&SECTION.test(part)?'$.sections."'+part+'"':null;
    if(!safePath)return null;
    const column='document_json';
    const row=await dbGet(d(),'SELECT json_extract('+column+', ?) AS data FROM assistant_personal_atlases WHERE user_id=? AND id=? AND '+active,[safePath,u,id,...cargs(u)]);
    return row?.data ? JSON.parse(row.data):null;
  }
  return {commit,list,file,currentGrant};
}
function stable(v) {
  if(Array.isArray(v))return v.map(stable);
  if(v&&typeof v==='object')return Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])]));
  return v;
}
module.exports={atlasStore,ATLAS_ID};
