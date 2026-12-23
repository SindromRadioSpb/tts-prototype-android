'use strict';
// An opaque pointer is a public reference, not an authorization. Only the
// authenticated account's current, sync-enabled library can resolve it.
const {createHash}=require('node:crypto');
const {dbAll,dbGet}=require('../db/newsRepo');
const pattern=/^plan:pm_[0-9a-f]{32}$/;
function reference(user,key){
  return 'plan:pm_'+createHash('sha256').update(JSON.stringify(['plan-material-v1',user,key])).digest('hex').slice(0,32);
}
async function resolve(db,user,alias){
  if(!user||typeof alias!=='string'||!pattern.test(alias))return null;
  const keys=await dbAll(db,"SELECT artifact_key FROM learner_artifacts WHERE user_id=? AND kind='text_bundle' ORDER BY updated_at DESC,artifact_key LIMIT 2000",[user]);
  const key=keys.find(x=>reference(user,x.artifact_key)===alias)?.artifact_key;
  if(!key)return null;
  const linked=await dbGet(db,`SELECT ingested_at AS stamp FROM learner_artifacts WHERE user_id=? AND kind='text_bundle'
    AND artifact_key=? AND json_valid(payload_json) AND json_extract(payload_json,'$.texts[0].text_key')=artifact_key
    AND coalesce(json_extract(payload_json,'$.texts[0].is_archived'),0)=0
    AND json_extract(payload_json,'$.texts[0].source_meta.public_corpus') IS NULL
    AND json_extract(payload_json,'$.texts[0].source_meta.group_corpus') IS NULL
    AND json_extract(payload_json,'$.texts[0].source_meta.corpus') IS NULL`,[user,key]);
  return linked?{key,stamp:linked.stamp}:null;
}
module.exports={pattern,reference,resolve};
