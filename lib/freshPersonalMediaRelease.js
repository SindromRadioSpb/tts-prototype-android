'use strict';

// Fresh private releases only. No I/O, signing, parent repair, link-based clock
// inference, or runtime registration. A hash binds evidence; it does not bless it.
const Media=require('../public/js/media-package-core');
const Table=require('../public/js/material-revision-core');
const {rowGlossKey,rowGlossInput}=require('../publication/glossRowKey');
const SCHEMA='personal-media-release-v1';
const OBSERVED_SCHEMA='observed-source-endpoints-v1';
const LIMIT=1000, MAX_DURATION=24*60*60*1000;
const SHA=/^[a-f0-9]{64}$/, ID=/^[A-Za-z0-9._~:-]{1,200}$/;
const GAP=new Set(['source-untimed','unverified-range','excluded-range']);
const own=(o,k)=>Object.hasOwn(o,k);
const obj=o=>o!==null&&typeof o==='object'&&!Array.isArray(o)&&
 [Object.prototype,null].includes(Object.getPrototypeOf(o));
const keys=(o,required,optional=[])=>obj(o)&&required.every(k=>own(o,k))&&
 Object.keys(o).every(k=>required.includes(k)||optional.includes(k));
const id=v=>typeof v==='string'&&ID.test(v);
const sha=v=>typeof v==='string'&&SHA.test(v);
const int=(v,from,to)=>Number.isSafeInteger(v)&&v>=from&&v<=to;
const same=(a,b)=>Table.stableStringify(a)===Table.stableStringify(b);
const fail=code=>{throw Object.assign(new Error(code),{code});};
const digest=Table.sha256Hex;

function checkedMedia(media) {
 if(!keys(media,['sha256','byte_length','duration_ms','audio_stream_index','sample_rate_hz','clock'])||
    !sha(media.sha256)||!int(media.byte_length,1,Number.MAX_SAFE_INTEGER)||!int(media.duration_ms,1,MAX_DURATION)||
    !int(media.audio_stream_index,0,65535)||!int(media.sample_rate_hz,8000,384000)||
    media.clock!=='studio-media-elapsed-ms-v1')fail('MEDIA_IDENTITY');
 return Object.fromEntries(Object.entries(media));
}
async function checkRevision(revision,role,media) {
 if(!keys(revision,['revision_id','segments','operations','canonical_sha256'])||
    !sha(revision.canonical_sha256)||revision.revision_id!=='rev:'+revision.canonical_sha256||!Array.isArray(revision.operations)||
    role===Media.ROLE_RAW&&revision.operations.length!==0||!Array.isArray(revision.segments)||!revision.segments.length||revision.segments.length>4*LIMIT)fail('CAPTION_REVISION');
 if(await Media.revisionHash(role,revision.segments,revision.operations)!==revision.canonical_sha256)fail('CAPTION_DIGEST');
 Media.validateSegments(revision.segments);
 const byId=new Map();
 for(const s of revision.segments) {
  const k=role===Media.ROLE_RAW?s.source_segment_id:s.caption_segment_id;
  if(!id(k)||byId.has(k)||typeof s.text!=='string'||!s.text.trim())fail('CAPTION_OCCURRENCE');
  if(role===Media.ROLE_RAW&&Media.mediaShaFromSegmentId(k)!==media.sha256)fail('CAPTION_MEDIA');
  if(s.start_ms!==null&&!int(s.start_ms,0,media.duration_ms-1)||
     s.end_ms!==null&&(!int(s.end_ms,1,media.duration_ms)||s.end_ms<=s.start_ms))fail('CAPTION_CLOCK');
  byId.set(k,s);
 }
 return byId;
}
// Independent per-source observations must be captured before native passport
// normalization fills gaps. Native caption bounds are only a consistency check;
// they can never create an observation. Proof is private and never transported.
function observedSourceEndpoints(proof,media,raw,corrected,rawById) {
 const out=new Map();
 if(proof===undefined)return out;
 if(!keys(proof,['schema','media_sha256','clock','audio_stream_index','sample_rate_hz',
   'raw_revision_id','corrected_revision_id','rows'])||proof.schema!==OBSERVED_SCHEMA||
   proof.media_sha256!==media.sha256||proof.clock!==media.clock||
   proof.audio_stream_index!==media.audio_stream_index||proof.sample_rate_hz!==media.sample_rate_hz||
   proof.raw_revision_id!==raw.revision_id||proof.corrected_revision_id!==corrected.revision_id||
   !Array.isArray(proof.rows)||proof.rows.length>rawById.size)fail('OBSERVED_ENDPOINT_BASIS');
 for(const row of proof.rows) {
  if(!keys(row,['source_segment_id','start_ms','end_ms'])||!id(row.source_segment_id)||
     out.has(row.source_segment_id)||!int(row.start_ms,0,media.duration_ms-1)||
     !int(row.end_ms,row.start_ms+1,media.duration_ms))fail('OBSERVED_ENDPOINT');
  const source=rawById.get(row.source_segment_id);
  if(!source||source.quality_flags?.includes('blind')||
     source.start_ms!==row.start_ms||source.end_ms!==row.end_ms)fail('OBSERVED_ENDPOINT');
  out.set(row.source_segment_id,[row.start_ms,row.end_ms]);
 }
 return out;
}
async function tableProof(table) {
 if(!keys(table,['table_revision_id','material_id','bound_caption_revision_id','bound_caption_revision_sha256','rows','provider_context','content_sha256','mapping_sha256'])||
    !id(table.table_revision_id)||!sha(table.content_sha256)||!sha(table.mapping_sha256)||
    !Array.isArray(table.rows)||!table.rows.length||table.rows.length>LIMIT)fail('TABLE_REVISION');
 const t=await Table.createTableSnapshot(table);
 if(!same(t.rows,table.rows)||!same(t.provider_context,table.provider_context)||
    t.content_sha256!==table.content_sha256||t.mapping_sha256!==table.mapping_sha256)fail('TABLE_DIGEST');
 return t;
}
function validateLayer(layer,rows) {
 if(!keys(layer,['schema','rows'])||layer.schema!=='word-gloss-ai-layer-v1'||
    !Array.isArray(layer.rows)||layer.rows.length!==rows.length)fail('CONTEXT_INCOMPLETE');
 let count=0;
 for(let i=0;i<rows.length;i++){
  const row=rows[i], e=layer.rows[i], n=rowGlossInput(row)?.words.length;
  if(!row.he_plain.trim()||!row.ru.trim()||!n||!keys(e,['order_index','key','glosses','mwe'],['model','shared'])||
    e.order_index!==i||e.key!==rowGlossKey(row)||!Array.isArray(e.glosses)||e.glosses.length!==n||
    !Array.isArray(e.mwe)||e.mwe.length>n*2||
    own(e,'model')&&(typeof e.model!=='string'||e.model.length>120)||
    own(e,'shared')&&e.shared!==true)fail('CONTEXT_ROW_BASIS');
  // Do not count dictionary placeholders, marked bad entries, or manual local lock as a ready machine layer.
  if(e.glosses.some(g=>!keys(g,['gloss'],['wrong_hint'])||typeof g.gloss!=='string'||
      !g.gloss.trim()||g.gloss.length>120||own(g,'wrong_hint')&&g.wrong_hint!==false))fail('CONTEXT_UNREVIEWED');
  const seen=new Set();
  for(const m of e.mwe) {
   if(!keys(m,['from','to','gloss'])||!int(m.from,0,n-1)||!int(m.to,m.from+1,n-1)||
      typeof m.gloss!=='string'||!m.gloss.trim()||m.gloss.length>120||seen.has(m.from+':'+m.to))fail('CONTEXT_MWE');
   seen.add(m.from+':'+m.to);
  }
  count+=n;
 }
 if(Buffer.byteLength(JSON.stringify(layer),'utf8')>2*1024*1024)fail('CONTEXT_SIZE');
 return count;
}

// evidence contains the already account-authorized native snapshots from the
// real Studio repositories. Caller must independently prove original media
// bytes, selected raw→corrected ancestry and gap decisions. Nothing in an
// external proposal, supplied URL, or the manifest can authorize those reads.
// V1 supports only one learning occurrence per corrected cue (a cue may have
// several raw ancestors after reviewed merge); no timestamp interpolation.
async function build(evidence) {
 if(!keys(evidence,['material_id','media','raw','corrected','table','context_layer','timing_gaps'],['observed_endpoints'])||
    !id(evidence.material_id)||evidence.material_id==='__state__'||!Array.isArray(evidence.timing_gaps))fail('RELEASE_SHAPE');
 const {raw,corrected,table,context_layer,timing_gaps}=evidence;
 const media=checkedMedia(evidence.media), rawById=await checkRevision(raw,Media.ROLE_RAW,media),
       byCue=await checkRevision(corrected,Media.ROLE_CORRECTED,media);
 if(raw.revision_id===corrected.revision_id)fail('CAPTION_REVISION');
 for(const c of byCue.values()){
  if(!Array.isArray(c.source_segment_ids)||!c.source_segment_ids.length||
     new Set(c.source_segment_ids).size!==c.source_segment_ids.length||c.source_segment_ids.some(k=>!rawById.has(k)))fail('CAPTION_ANCESTRY');
 }
 if(table?.material_id!==evidence.material_id||table.bound_caption_revision_id!==corrected.revision_id||
    table.bound_caption_revision_sha256!==corrected.canonical_sha256)fail('TABLE_CAPTION_BINDING');
 const t=await tableProof(table), words=validateLayer(context_layer,t.rows);
 const observed=observedSourceEndpoints(evidence.observed_endpoints,media,raw,corrected,rawById);
 const rawUses=new Map();
 for(const r of t.rows)for(const k of byCue.get(r.caption_segment_id)?.source_segment_ids||[])
  rawUses.set(k,(rawUses.get(k)||0)+1);
 if(timing_gaps.length>t.rows.length)fail('TIMING_GAP');
 const gaps=new Map();
 for(const g of timing_gaps) {
  if(!keys(g,['stable_row_id','reason'])||!id(g.stable_row_id)||!GAP.has(g.reason)||gaps.has(g.stable_row_id))fail('TIMING_GAP');
  gaps.set(g.stable_row_id,g.reason);
 }
 const seenCue=new Set();
 let lastStart=-1, mapped=0;
 const rows=t.rows.map((r,i)=>{
  const c=byCue.get(r.caption_segment_id);
  if(!c||!id(r.stable_row_id)||seenCue.has(r.caption_segment_id)||
     !same(r.source_segment_ids,[...c.source_segment_ids].sort())||
     r.he_plain!==c.text)fail('ROW_OCCURRENCE');
  const map=r.mapping_meta;
  // Match native exact-alignment metadata whenever it has been emitted.
  if(map&&(own(map,'bound_caption_revision_id')&&map.bound_caption_revision_id!==corrected.revision_id||
           own(map,'bound_caption_revision_sha256')&&map.bound_caption_revision_sha256!==corrected.canonical_sha256))fail('ROW_CAPTION_REVISION');
  seenCue.add(r.caption_segment_id);
  let gap=gaps.get(r.stable_row_id)??null;
  if(gap)gaps.delete(r.stable_row_id);
  const cueTimed=Number.isInteger(c.start_ms)&&Number.isInteger(c.end_ms)&&!c.quality_flags?.includes('blind');
  if(gap==='source-untimed'&&cueTimed)fail('ROW_TIMING_EVIDENCE');
  const bounds=c.source_segment_ids.map(k=>rawUses.get(k)===1?observed.get(k):null);
  const measured=cueTimed&&bounds.every(Boolean)&&
   c.start_ms===Math.min(...bounds.map(b=>b[0]))&&c.end_ms===Math.max(...bounds.map(b=>b[1]));
  if(!gap&&!measured)gap='unverified-range';
  const range_ms=gap?null:[c.start_ms,c.end_ms];
  if(range_ms){
   if(range_ms[0]<lastStart)fail('ROW_TIMING_ORDER');
   lastStart=range_ms[0];mapped++;
  }
  return {stable_row_id:r.stable_row_id,order_index:i,caption_segment_id:r.caption_segment_id,
    source_segment_ids:[...r.source_segment_ids],range_ms,timing_gap:gap};
 });
 if(gaps.size)fail('TIMING_GAP');
 const body={schema:SCHEMA,material_id:evidence.material_id,media,
   captions:{raw_revision_id:raw.revision_id,raw_sha256:raw.canonical_sha256,
     corrected_revision_id:corrected.revision_id,corrected_sha256:corrected.canonical_sha256},
   table:{revision_id:table.table_revision_id,content_sha256:t.content_sha256,mapping_sha256:t.mapping_sha256},
   context:{schema:context_layer.schema,basis_sha256:t.content_sha256,layer_sha256:await digest(context_layer),
     covered_words:words,total_words:words,covered_rows:rows.length}, rows,
   timing:{basis:'original-media-only',covered_rows:mapped,total_rows:rows.length},
 };
 return {...body,sha256:await digest(body)};
}

function equalExact(a,b) {
 if(a===b)return true;
 if(Array.isArray(a)||Array.isArray(b)){
  return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&
    Object.keys(a).length===a.length&&Object.keys(b).length===b.length&&a.every((v,i)=>own(b,i)&&equalExact(v,b[i]));
 }
 return obj(a)&&obj(b)&&Object.keys(a).length===Object.keys(b).length&&
   Object.keys(a).every(k=>own(b,k)&&equalExact(a[k],b[k]));
}
async function verify(proposed,trustedEvidence) {
 try {
  if(!keys(proposed,['schema','material_id','media','captions','table','context','rows','timing','sha256'])||
     proposed.schema!==SCHEMA||!sha(proposed.sha256))return false;
  const rebuilt=await build(trustedEvidence);
  return equalExact(rebuilt,proposed);
 } catch (_) { return false; }
}
module.exports={SCHEMA,OBSERVED_SCHEMA,build,verify};
