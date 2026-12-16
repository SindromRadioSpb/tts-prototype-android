'use strict';

const {FIXTURE}=require('./freshMediaSyntheticFixture');
const {rowGlossKey}=require('../publication/glossRowKey');
const {buildEnvelope}=require('../lib/freshPersonalMediaEnvelope');

const ROWS=[
  ['הספר על המדף.','Книга на полке.',700,2750,['книга','на','полке']],
  ['כן.','Да.',3550,4600,['да']],
  ['זה הספר שלי.','Это моя книга.',5500,7650,['это','книга','моя']],
  ['השולחן ליד הדלת.','Стол рядом с дверью.',8450,11150,['стол','рядом с','дверью']],
  ['כן.','Да.',12050,13100,['да']],
  ['הדלת פתוחה.','Дверь открыта.',13950,16200,['дверь','открыта']],
];
const GAP=3;
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&
  Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
const invalid=()=>Object.assign(new Error('Source does not match the approved synthetic pilot'),{code:'FRESH_MEDIA_FIXTURE_MISMATCH'});

// Only independently reviewed plaintext and measurements from the one
// generated WAV are accepted. Returned effective glosses are server-owned,
// not lifted from the client request. This does NOT authorize arbitrary
// content or certify user ASR, uploaded photos, media, or videos.
function evidenceForSyntheticStudioSave(native){
  if(!exact(native,['material_id','source','raw','corrected','table'])||
     !exact(native.source,['sha256','byte_length','duration_ms'])||
     Object.keys(native.source).some(k=>native.source[k]!==FIXTURE[k])||
     ![native.raw?.segments,native.corrected?.segments,native.table?.rows]
       .every(list=>Array.isArray(list)&&list.length===ROWS.length))throw invalid();

  const context=[],observations=[];
  const gap=[];
  for(const [i,[he,ru,start,end,glosses]] of ROWS.entries()){
    const raw=native.raw.segments[i],corrected=native.corrected.segments[i],row=native.table.rows[i];
    if(raw?.text!==he||raw.start_ms!==start||raw.end_ms!==end||
       corrected?.text!==he||corrected.start_ms!==start||corrected.end_ms!==end||
       row?.he_plain!==he||row.ru!==ru||
       corrected.source_segment_ids?.length!==1||corrected.source_segment_ids[0]!==raw.source_segment_id)
      throw invalid();
    context.push({order_index:i,key:rowGlossKey(row),glosses:glosses.map(gloss=>({gloss})),mwe:[],model:'reviewed-synthetic-v1'});
    if(i===GAP)gap.push({stable_row_id:row.stable_row_id,reason:'unverified-range'});
    else observations.push({source_segment_id:raw.source_segment_id,start_ms:start,end_ms:end});
  }
  return {material_id:native.material_id,media:FIXTURE,raw:native.raw,corrected:native.corrected,table:native.table,
    context_layer:{schema:'word-gloss-ai-layer-v1',rows:context},timing_gaps:gap,
    observed_endpoints:{schema:'observed-source-endpoints-v1',media_sha256:FIXTURE.sha256,clock:FIXTURE.clock,
      audio_stream_index:FIXTURE.audio_stream_index,sample_rate_hz:FIXTURE.sample_rate_hz,
      raw_revision_id:native.raw.revision_id,corrected_revision_id:native.corrected.revision_id,rows:observations}};
}

function createStudioPilotProducer({store,syntheticFixture}={}){
  if(!store?.pinEvidence||!store?.publish||!syntheticFixture?.forMedia)
    throw new TypeError('Trusted synthetic source and scoped store required');
  return async(principal,native)=>{
    let evidence,packet;
    try{
      if(!syntheticFixture.forMedia(FIXTURE))throw invalid();
      evidence=evidenceForSyntheticStudioSave(native);
      packet=await buildEnvelope(evidence);
    }catch(_){return {ok:false,error:'INVALID_RELEASE'};}
    const pinned=await store.pinEvidence(principal,evidence);
    if(!pinned.ok)return {...pinned,error:pinned.error==='INVALID_EVIDENCE'?'INVALID_RELEASE':pinned.error};
    return store.publish(principal,packet);
  };
}
module.exports={evidenceForSyntheticStudioSave,createStudioPilotProducer};
