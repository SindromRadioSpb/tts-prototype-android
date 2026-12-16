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
  context_layer,timing_gaps:[{stable_row_id:'row:2',reason:'source-untimed'}]};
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
 const a=await fixture();a.timing_gaps=[];await assert.rejects(R.build(a),/ROW_TIMING_EVIDENCE/);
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
