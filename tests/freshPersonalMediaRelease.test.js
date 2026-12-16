'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const Media=require('../public/js/media-package-core');
const Table=require('../public/js/material-revision-core');
const {rowGlossKey,rowGlossInput}=require('../publication/glossRowKey');
const R=require('../lib/freshPersonalMediaRelease');

async function fixture() {
 const media={sha256:'a'.repeat(64),byte_length:10000,duration_ms:10000,audio_stream_index:0,
   sample_rate_hz:44100,clock:'studio-media-elapsed-ms-v1'};
 const made=await Media.createRawRevision({format:'asr',provider:'fixture',media_sha256:media.sha256,
   segments:[{text:'אני כאן',start_ms:100,end_ms:900},{text:'אני כאן',start_ms:1100,end_ms:1900},
     {text:'עדיין כאן',start_ms:null,end_ms:null,quality_flags:['blind']}]});
 let i=0;
 const correctedSeg=Media.createCorrectedDraft(made.segments,{id_factory:()=> 'cseg:fixture:'+i++});
 const h=await Media.revisionHash(Media.ROLE_CORRECTED,correctedSeg,[]);
 const native=await Table.createTableSnapshot({rows:correctedSeg.map((s,j)=>({
    stable_row_id:'row:'+j,he_plain:s.text,ru:j===2?'Всё ещё здесь.':'Я здесь.',
    caption_segment_id:s.caption_segment_id,source_segment_ids:s.source_segment_ids,
  })),provider_context:{fixture:'local-only-private-provider-configuration'}});
 const context_layer={schema:'word-gloss-ai-layer-v1',rows:native.rows.map((r,i)=>({
  order_index:i,key:rowGlossKey(r),glosses:rowGlossInput(r).words.map(({w})=>({gloss:w==='אני'?'я':w==='כאן'?'здесь':'всё ещё'})),
  mwe:[],model:'fixture'}))};
 return {material_id:'material:fixture-release',media,
  raw:{revision_id:'rev:'+made.canonical_sha256,segments:made.segments,operations:[],canonical_sha256:made.canonical_sha256},
  corrected:{revision_id:'rev:'+h,segments:correctedSeg,operations:[],canonical_sha256:h},
  table:{table_revision_id:'table-revision:fixture',material_id:'material:fixture-release',
    bound_caption_revision_id:'rev:'+h,bound_caption_revision_sha256:h,...native},
  context_layer,timing_gaps:[{stable_row_id:'row:2',reason:'source-untimed'}],
  observed_endpoints:{schema:R.OBSERVED_SCHEMA,media_sha256:media.sha256,clock:media.clock,
   audio_stream_index:media.audio_stream_index,sample_rate_hz:media.sample_rate_hz,
   raw_revision_id:'rev:'+made.canonical_sha256,corrected_revision_id:'rev:'+h,
   rows:made.segments.slice(0,2).map(({source_segment_id,start_ms,end_ms})=>({source_segment_id,start_ms,end_ms}))}};
}
async function refreshTable(a){
 const n=await Table.createTableSnapshot(a.table);
 Object.assign(a.table,n);
}
test('canonical fresh release binds actual caption/table IDs and separate coverage without leaking content/config',async()=>{
 const a=await fixture(), manifest=await R.build(a);
 assert.equal(await R.verify(manifest,a),true);
 assert.deepEqual(manifest,await R.build(structuredClone(a)));
 assert.equal(a.context_layer.rows[0].key,a.context_layer.rows[1].key);
 assert.deepEqual(manifest.rows.map(x=>x.range_ms),[[100,900],[1100,1900],null]);
 assert.equal(manifest.rows[2].timing_gap,'source-untimed');
 assert.deepEqual([manifest.timing.covered_rows,manifest.timing.total_rows,manifest.context.covered_words,manifest.context.total_words],[2,3,6,6]);
 const encoded=JSON.stringify(manifest);
 for(const value of ['אני','Я здесь','local-only-private-provider-configuration','source_meta','opfs'])assert.ok(!encoded.includes(value));
});
test('unproven place, skipped row, same-text swap and forged range fail rather than inherit a duplicate',async()=>{
 const original=await fixture(), good=await R.build(original);
 let f=structuredClone(good);[f.rows[0],f.rows[1]]=[f.rows[1],f.rows[0]];
 assert.equal(await R.verify(f,original),false);
 f=structuredClone(good);f.rows[2].range_ms=[1900,2400];f.rows[2].timing_gap=null;f.timing.covered_rows=3;
 const {sha256,...body}=f;f.sha256=await Table.sha256Hex(body);assert.equal(await R.verify(f,original),false);
 const a=await fixture();a.timing_gaps=[];assert.equal((await R.build(a)).rows[2].timing_gap,'unverified-range');
 a.timing_gaps=[{stable_row_id:'row:0',reason:'source-untimed'},{stable_row_id:'row:2',reason:'source-untimed'}];
 await assert.rejects(R.build(a),/ROW_TIMING_EVIDENCE/);
});
test('context basis changes on RU correction and incomplete/wrong hints are not ready',async()=>{
 const a=await fixture();
 a.table.rows[0].ru='Сейчас я тут.';
 await refreshTable(a);
 await assert.rejects(R.build(a),/CONTEXT_ROW_BASIS/);
 a.context_layer.rows[0].key=rowGlossKey(a.table.rows[0]);
 a.context_layer.rows[1].glosses[0].wrong_hint=true;
 await assert.rejects(R.build(a),/CONTEXT_UNREVIEWED/);
 delete a.context_layer.rows[1].glosses[0].wrong_hint;
 const updated=await R.build(a), old=await R.build(await fixture());
 assert.notEqual(updated.context.basis_sha256,old.context.basis_sha256);
 assert.equal(updated.table.mapping_sha256,old.table.mapping_sha256);
 assert.deepEqual(updated.timing,old.timing);
 a.context_layer.rows.pop();await assert.rejects(R.build(a),/CONTEXT_INCOMPLETE/);
});
test('wrong media, mismatched bound caption/table, and unknown shape are refused',async()=>{
 let a=await fixture(); a.media.sha256='b'.repeat(64);await assert.rejects(R.build(a),/CAPTION_MEDIA/);
 a=await fixture();a.table.bound_caption_revision_id=a.raw.revision_id;await assert.rejects(R.build(a),/TABLE_CAPTION_BINDING/);
 a=await fixture();a.raw.segments[0].text+='!';await assert.rejects(R.build(a),/CAPTION_DIGEST/);
 a=await fixture();a.media.audio=Buffer.from([1]);await assert.rejects(R.build(a),/MEDIA_IDENTITY/);
 a=await fixture();const f=await R.build(a);f.rows[0].extra=undefined;assert.equal(await R.verify(f,a),false);
});
test('same SHA in artifact is not independent evidence and wrong approved gap fails',async()=>{
 const a=await fixture(), f=await R.build(a);
 assert.equal(await R.verify(f,null),false);
 a.timing_gaps.push({stable_row_id:'other',reason:'excluded-range'});
 await assert.rejects(R.build(a),/TIMING_GAP/);
});

test('native-looking endpoints without independent observations never create a playable range',async()=>{
 const trusted=await fixture(), ready=await R.build(trusted);
 const partial=structuredClone(trusted);
 assert.equal(partial.raw.segments[0].end_ms,900); // e.g. normalizer synthesized an end
 partial.observed_endpoints.rows.shift(); // the capture did not see a spoken end for this occurrence
 const without=await R.build(partial);
 assert.deepEqual(without.rows.map(r=>[r.range_ms,r.timing_gap]),
  [[null,'unverified-range'],[[1100,1900],null],[null,'source-untimed']]);
 assert.equal(without.timing.covered_rows,1);
 assert.equal(without.context.covered_rows,3);
 assert.equal(await R.verify(ready,partial),false);
 delete partial.observed_endpoints;
 assert.equal((await R.build(partial)).timing.covered_rows,0);
});

test('observations are fenced to both revisions, selected track/clock and exact source occurrences',async()=>{
 for(const [field,val] of [
  ['raw_revision_id','rev:'+'b'.repeat(64)],['corrected_revision_id','rev:'+'b'.repeat(64)],
  ['clock','youtube-ms'],['media_sha256','b'.repeat(64)],['audio_stream_index',1],['sample_rate_hz',48000],
 ]){
  const a=await fixture();a.observed_endpoints[field]=val;
  await assert.rejects(R.build(a),/OBSERVED_ENDPOINT_BASIS/);
 }
 let a=await fixture();a.observed_endpoints.rows[0].end_ms++;
 await assert.rejects(R.build(a),/OBSERVED_ENDPOINT/);
 a=await fixture();a.observed_endpoints.rows[0].source_segment_id=a.observed_endpoints.rows[1].source_segment_id;
 await assert.rejects(R.build(a),/OBSERVED_ENDPOINT/);
});

async function rebindCorrected(a) {
 const digest=await Media.revisionHash(Media.ROLE_CORRECTED,a.corrected.segments,a.corrected.operations);
 a.corrected.canonical_sha256=digest;a.corrected.revision_id='rev:'+digest;
 a.table.bound_caption_revision_sha256=digest;a.table.bound_caption_revision_id='rev:'+digest;
 a.observed_endpoints.corrected_revision_id='rev:'+digest;
 await refreshTable(a);
}
test('manually shifted boundaries and shared raw ancestors preserve text but not replay',async()=>{
 let a=await fixture();
 a.corrected.segments[0].end_ms-=150;await rebindCorrected(a);
 assert.equal((await R.build(a)).rows[0].timing_gap,'unverified-range');
 a=await fixture();
 const s=a.corrected.segments[1],first=a.corrected.segments[0];
 s.source_segment_ids=[...first.source_segment_ids];
 s.start_ms=first.start_ms;s.end_ms=first.end_ms;
 a.table.rows[1].source_segment_ids=[...s.source_segment_ids];await rebindCorrected(a);
 const result=await R.build(a);
 assert.equal(result.context.covered_rows,3);
 assert.deepEqual(result.rows.map(row=>row.range_ms),[null,null,null]);
});
