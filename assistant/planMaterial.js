'use strict';
// An opaque pointer is a public reference, not an authorization. Only the
// authenticated account's current, sync-enabled library can resolve it.
const {createHash}=require('node:crypto');
const {dbAll,dbGet}=require('../db/newsRepo');
const media=require('../public/js/mediatheque-metadata');
const mediaProjection=media.projectionSql("json_extract(payload_json,'$.texts[0].source_meta')","json_extract(payload_json,'$.texts[0].table_model_meta')");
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
// Recheck the actual material version and bounds at the moment the learner
// confirms. Only the digest of the material is stored. Progress is excluded.
function edition(value){
  return createHash('sha256').update(String(value)).digest('hex').slice(0,24);
}
function textEdition(data,metadata,context=false){
  const payload=typeof data==='string'?JSON.parse(data):data;
  const t=payload.texts[0];
  const lines=Array.isArray(t.rows)?t.rows:Array.isArray(t.sentences)?t.sentences:[];
  const hash=createHash('sha256');
  const source=t.source_meta||{};
  // Only fields affecting a recommendation and the linked edition belong in
  // the identity. A reading position, rating, note or sync timestamp is not content.
  const current=media.normalize(metadata);
  hash.update(JSON.stringify([t.title,current.kind,current.videoId,current.durationSeconds,
    t.text_audio_asset_key,current.source,current.hasCaptions,
    source.study_chapter?.question,source.study_chapter?.choices,lines.length]));
  for(const line of lines)hash.update(JSON.stringify([line?.order_index,
    line?.hebrew_plain??line?.he_plain??line?.he,line?.hebrew_niqqud??line?.he_niqqud]));
  if(context){
    // A word decision or retimed source invalidates a *new* measurement.
    // Old receipts continue to use the exact earlier digest. Never hash
    // progress, free-form notes, responses or the time of the last sync.
    const advanced=payload.notes_advanced||{};
    hash.update(JSON.stringify([source.playback_source?.revision,source.source?.audio?.timing?.entries,
      source.source?.captions?.timing?.entries,source.audio?.timing?.entries,source.personal_replay?.basis,
      source.personal_replay?.revision]));
    for(const r of Array.isArray(advanced.sentence_morph)?advanced.sentence_morph:[])
      hash.update(JSON.stringify([r?.sentence_id,r?.model_version,r?.tokens]));
    for(const e of Array.isArray(advanced.lexical_resolution_events)?advanced.lexical_resolution_events:[])
      hash.update(JSON.stringify([e?.id,e?.occurrence_id,e?.source_anchor,e?.candidate_fingerprint,
        e?.action,e?.chosen_analysis?.pealim_id,e?.chosen_analysis?.lp_pos,e?.chosen_analysis?.lemma,e?.created_at]));
  }
  return hash.digest('hex').slice(0,24);
}
async function details(db,user,link,includeEdition=true){
  if(!link)return null;
  const url=new URL(link,'https://linguistpro.kolosei.com'),params=url.searchParams;
  const atlas=params.get('personal_atlas');
  if(atlas){
    const r=await dbGet(db,'SELECT created_at FROM assistant_personal_atlases WHERE user_id=? AND id=?',[user,atlas]);
    return r?{edition:edition(r.created_at)}:null;
  }
  const ref=params.get('open');
  const alias=pattern.test(ref)?await resolve(db,user,ref):null;
  const key=alias?.key||(/^assistant:ao_[0-9a-f]{24}$/.test(ref)?ref:null);
  if(!key)return null;
  const row=await dbGet(db,`SELECT ingested_at,${includeEdition?'payload_json,'+mediaProjection+' AS media_info,':''}json_array_length(payload_json,'$.texts[0].rows') total,
    json_extract(payload_json,'$.texts[0].progress.last_row_idx') position
    FROM learner_artifacts WHERE user_id=? AND kind='text_bundle' AND artifact_key=? AND json_valid(payload_json)
    AND json_extract(payload_json,'$.texts[0].text_key')=artifact_key
    AND coalesce(json_extract(payload_json,'$.texts[0].is_archived'),0)=0
    AND json_extract(payload_json,'$.texts[0].source_meta.public_corpus') IS NULL
    AND json_extract(payload_json,'$.texts[0].source_meta.group_corpus') IS NULL
    AND json_extract(payload_json,'$.texts[0].source_meta.corpus') IS NULL`,[user,key]);
  if(!row||alias&&alias.stamp!==row.ingested_at)return null;
  const payload=includeEdition?JSON.parse(row.payload_json):null;
  return {edition:includeEdition?textEdition(payload,row.media_info):null,
    adaptiveEdition:includeEdition?textEdition(payload,row.media_info,true):null,ingested:edition(row.ingested_at),
    total:row.total,position:row.position};
}
module.exports={pattern,reference,resolve,details,edition,textEdition};
