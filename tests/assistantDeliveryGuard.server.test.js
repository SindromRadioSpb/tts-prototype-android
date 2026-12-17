'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../scripts/premium/lib/cp0-test-db');
const repo = require('../db/learnerArtifactsRepo');
const {rowGlossKey} = require('../publication/glossRowKey');
const key = 'text-test-delivery';
const at = '2026-01-01T00:00:00.000Z', next = '2026-01-02T00:00:00.000Z';
const meta = {provider:'asr-draft', learning_material_task:{id:'lesson'},
  source:{audio:{asr:{},projection_sha256:'a'.repeat(64)}}};
function draft() {
  return {text_key:key, updated_at:next, source_meta:meta, rows:Array.from({length:4},(_,i)=>({
    order_index:i,source_segment_id:'seg'+i,hebrew_plain:'כן',russian:'',hebrew_niqqud:'כן'
  }))};
}
test('later progress upload cannot erase completed fields on the same recording',async()=>{
  const ctx=await T.setup('delivery-guard');
  try {
    const run=ctx.run;
    await run("INSERT INTO publication_correction_batches(batch_id,label,actor_id,source,created_at) VALUES('b','test','u1','dot',?)",[at]);
    const add=(i,field,before,after,status='applied')=>run(
      "INSERT INTO publication_corrections(correction_id,batch_id,corpus_id,slug,public_work_id,order_index,field,before_text,after_text,status,created_at) VALUES(?,'b','personal:u1','personal',?,?,?,?,?,?,?)",
      [field+i,key,i,field,before,after,status,at]);
    for(let i=0;i<4;i++)await add(i,'russian','','да',i===3?'rolled_back':'applied');
    await add(0,'hebrew_niqqud','כן','כֵּן');
    const save=(uid,t,stamp,opts={})=>repo.put(uid,'pc',{artifact_key:key,updated_at:stamp,payload:{texts:[t]},...opts});
    const read=async uid=>JSON.parse((await repo.get(uid,key)).payload_json).texts[0];
    const done=draft();
    done.updated_at=at;
    done.rows.forEach(r=>{r.russian='да';});
    done.rows[0].hebrew_niqqud='כֵּן';
    done.rows[0].edit_meta={edited:{ru:true},assistant_prior:{ru:false}};
    done.word_gloss_ai_layer={schema:'word-gloss-ai-layer-v1',rows:[{order_index:0,key:rowGlossKey(done.rows[0]),glosses:[{gloss:'да'}]}]};
    for(const uid of ['u1','u2'])assert.ok((await save(uid,done,at)).stored);
    const stale=draft();
    stale.rows[0].note='keep'; stale.rows[0].edit_meta={edited:{translit:true}};
    stale.rows[1].edit_meta={edited:{ru:true}};
    stale.rows[2].source_segment_id='new';
    assert.ok((await save('u1',stale,next)).stored);
    const result=await read('u1');
    assert.deepEqual(result.rows.map(x=>x.russian),['да','','','']);
    assert.equal(result.rows[0].hebrew_niqqud,'כֵּן');
    assert.equal(result.rows[0].note,'keep');
    assert.equal(result.rows[0].edit_meta.edited.translit,true);
    assert.equal(result.rows[0].edit_meta.edited.ru,true);
    assert.equal(result.word_gloss_ai_layer.rows.length,1);
    assert.ok(Date.parse(result.updated_at)>Date.parse(next));
    assert.equal((await save('u1',draft(),'2026-01-03T00:00:00Z',{expected_updated_at:at})).stored,false);
    assert.ok((await save('u2',stale,next)).stored);
    assert.equal((await read('u2')).rows[0].russian,'');
    const intermediate=draft();
    intermediate.rows[0].translit='ken';
    intermediate.word_gloss_ai_layer={schema:'word-gloss-ai-layer-v1',rows:[{
      order_index:0,key:rowGlossKey(intermediate.rows[0]),glosses:[{gloss:'точно',manual:true}]
    }]};
    await save('u1',intermediate,'2026-01-03T00:00:00Z');
    const merged=await read('u1');
    assert.equal(merged.word_gloss_ai_layer.rows[0].key,rowGlossKey(merged.rows[0]));
    assert.equal(merged.word_gloss_ai_layer.rows[0].glosses[0].gloss,'точно');
    assert.equal(merged.rows[0].translit,'ken');
    const own=draft();own.rows[0].russian='конечно';
    await save('u1',own,'2026-01-04T00:00:00Z');
    assert.equal((await read('u1')).rows[0].russian,'конечно');
  }finally{await T.cleanup(ctx);}
});
