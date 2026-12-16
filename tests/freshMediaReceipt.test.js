'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createHash}=require('node:crypto');
const mod=import('../public/db/fresh-media-receipt.mjs');
const id='fm-'+'b'.repeat(32);
function packet() {
 const manifest={schema:'personal-media-release-v1', material_id:'m', captions:{}, table:{},sha256:'a'.repeat(64),
   media:{duration_ms:1200,sha256:'c'.repeat(64),clock:'studio-media-elapsed-ms-v1'},
   context:{covered_rows:3},timing:{basis:'original-media-only',covered_rows:2,total_rows:3}};
 const lesson_rows=[0,1,2].map(i=>({ stable_row_id:'row:'+i, order_index:i, he_plain:'כן',he_niqqud:'כֵּן',
   translit:'ken',translit_ru:'кен',ru:'Да'}));
 manifest.rows=lesson_rows.map((r,i)=>({ stable_row_id:r.stable_row_id,order_index:i,
   range_ms:i===2?null:[i*300,i*300+150],timing_gap:i===2?'unverified-range':null }));
 const context_layer={schema:'word-gloss-ai-layer-v1', rows:lesson_rows.map((_,i)=>({order_index:i, glosses:[{gloss:'да'}]}))};
 return {manifest,lesson_rows,context_layer};
}
const ordered=(_,x)=>x!==null&&typeof x==='object'&&!Array.isArray(x)?
 Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x;
function make(payload=packet()) {
 return {ok:true,id,replay:false,revision:'rev:'+createHash('sha256').update(JSON.stringify(payload,ordered)).digest('hex'),payload};
}
test('receiver preserves repeated spoken rows and an unverified gap in the exact committed snapshot',async()=>{
 const r=make(),{validateFreshMediaReceipt}=await mod;
 const result=await validateFreshMediaReceipt(id,r);
 assert.deepEqual(JSON.parse(result.payloadJson),r.payload);
 assert.equal(result.revision,r.revision);
 assert.deepEqual(JSON.parse(result.payloadJson).manifest.rows.map(v=>v.range_ms),[[0,150],[300,450],null]);
});
test('rejects stale IDs, unexpected body fields, broken text/layer integrity and partial payload',async()=>{
 const {validateFreshMediaReceipt}=await mod;
 const cases=[{...make(),id:'fm-'+'e'.repeat(32)}, {...make(),owner:'account'}, {...make(),revision:'rev:'+'e'.repeat(64)}];
 const bad=make(); bad.payload.lesson_rows[1].ru='Нет'; cases.push(bad);
 const partial=packet(); partial.context_layer.rows.pop(); cases.push(make(partial));
 for(const c of cases) await assert.rejects(validateFreshMediaReceipt(id,c),{code:'INVALID_RELEASE_RECEIPT'});
});
test('rejects internally inconsistent timing and row identity even with matching transport checksum',async()=>{
 const {validateFreshMediaReceipt}=await mod;
 for(const mutate of [
   p=>{p.manifest.rows[2].timing_gap=null;},
   p=>{p.manifest.rows[0].range_ms=[0,1201];},
   p=>{p.manifest.rows[1].stable_row_id='row:0';},
   p=>{p.context_layer.rows[0].order_index=1;},
   p=>{p.manifest.timing.covered_rows=3;},
   p=>{p.audio='extra';},
 ]) {
   const p=packet();mutate(p);
   await assert.rejects(validateFreshMediaReceipt(id,make(p)),{code:'INVALID_RELEASE_RECEIPT'});
 }
});
