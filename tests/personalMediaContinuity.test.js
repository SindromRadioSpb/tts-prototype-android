'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const M = require('../public/js/personal-media');
const P = require('../public/js/playback-source');
const Studio = require('../public/js/studio-media-package');
const W = require('../public/js/row-word-timing');
const T = require('../scripts/premium/lib/cp0-test-db');
const repo = require('../db/learnerArtifactsRepo');
const { rowGlossKey } = require('../publication/glossRowKey');
const at = '2026-10-01T00:00:00.000Z', key = 'text-synthetic';
async function fixture() {
  const rows = ['כן','אולי','כן'].map((hebrew_plain,i) => ({
    hebrew_plain, russian:'слово', order_index:i, source_segment_id:'s'+i, caption_segment_id:'c'+i
  }));
  const media = { package_id:'package', media_sha256:'a'.repeat(64) };
  const rev = { revision_id:'rev',canonical_sha256:'b'.repeat(64),track_id:'track',
    segments:rows.map((r,i)=>({caption_segment_id:r.caption_segment_id,source_segment_ids:[r.source_segment_id],
      text:r.hebrew_plain,start_ms:1000+i*2000,end_ms:1700+i*2000,quality_flags:i===1?['blind']:[]})) };
  const studio = { ...Studio, browserRepository:()=>({ getRevision:async()=>rev,getPackage:async()=>media }) };
  const audio = {media:{sha256:media.media_sha256},projection_of_revision_id:'rev',projection_sha256:rev.canonical_sha256,
    asr:{words:rows.map((r,i)=>({w:r.hebrew_plain,s:1000+i*2000,e:1700+i*2000}))}};
  const entries = [{o:0,t:1,end:1.7},{o:2,t:5,end:5.7}];
  const basis_sha256 = await P.timingBasis({...audio,timing:{entries}},rows);
  const text = {text_key:key,updated_at:at,rows,source_meta:{provider:'asr-draft',learning_material_task:{id:'task'},
    source:{audio,media_package_ref:{package_id:'package'}},media_binding_outcome:{package_id:'package',status:'bound_verified',provenance_checked:true},
    playback_source:P.append(null,{url:'https://youtu.be/W0PNddM-0vE'},{basis_sha256})}};
  const layer = {schema:'word-gloss-ai-layer-v1',rows:rows.map(r=>({order_index:r.order_index,
    key:rowGlossKey(r),glosses:[{gloss:'слово'}],mwe:[]}))};
  return {text,rows,studio,layer,rev,audio};
}
test('restore from the caption occurrence after local id replacement, never from equal words', async()=>{
  const {text,rows,studio,audio} = await fixture();
  const local = rows.map(r=>({he_plain:r.hebrew_plain,edit_meta_json:JSON.stringify({_studio_source:r})}));
  const replay = await M.project(text,local,studio);
  assert.deepEqual(replay.entries.map(x=>[x.o,x.end_o]),[[0,1],[2,3]]);
  const yt = await P.playbackAudio({...audio,timing:replay},local,text,'youtube');
  assert.equal(yt.playbackReason,null);
  const words = rows.map(r=>[r.hebrew_plain]);
  const layer = W.layerFromPassport({...audio,timing:yt.timing},words);
  assert.deepEqual(words.map((r,i)=>W.wordsFor(layer,i,r)),[[[1000,1700]],null,[[5000,5700]]]);
  assert.equal(await M.project(text,local.reverse(),studio),null);
  assert.equal(await M.verify(text,[{he:'אחר'},...rows.slice(1)],replay),null);
  replay.entries[0].end+=1;
  assert.equal(await M.verify(text,rows,replay),null);
  audio.timingDropReason='ASR_CLOCK_UNVERIFIED';
  assert.equal(await M.project(text,rows,studio),null);
});
test('cloud fill is bound to user and version, preserves manual hints and does not replace the text',async()=>{
  const ctx = await T.setup('personal-media-continuity');
  try {
    const {text,rows,studio,layer}=await fixture();
    const replay=await M.project(text,rows,studio);
    const original=structuredClone(text);
    original.word_gloss_ai_layer={schema:layer.schema,rows:[{...layer.rows[0],glosses:[{gloss:'мой',manual:true}]}]};
    const put=(uid,stamp,payload,repair=false)=>repo.put(uid,'device',{artifact_key:key,updated_at:stamp,payload,restore_media_layer:repair});
    const get=async()=>JSON.parse((await repo.get('u1',key)).payload_json).texts[0];
    assert.ok((await put('u1',at,{texts:[original]})).stored);
    const delta={personal_replay:replay,word_gloss_ai_layer:layer,texts:[{title:'ignore me'}]};
    assert.equal((await put('u2',at,delta,true)).stored,false);
    assert.equal((await put('u1','2026-10-02T00:00:00.000Z',delta,true)).stored,false);
    assert.ok((await put('u1',at,delta,true)).stored);
    const repaired=await get();
    assert.deepEqual(repaired.rows,rows);
    assert.deepEqual(repaired.source_meta.personal_replay,replay);
    assert.equal(repaired.word_gloss_ai_layer.rows.length,3);
    assert.equal(repaired.word_gloss_ai_layer.rows[0].glosses[0].gloss,'мой');
    assert.equal((await put('u1',at,delta,true)).stored,false);
    assert.ok((await put('u1','2026-10-02T00:00:00.000Z',{texts:[text]})).stored);
    assert.deepEqual(await get(),repaired);
  } finally { await T.cleanup(ctx); }
});
test('PC to second device with no package, denied consent and account mismatch', async t=>{
  const {text,rows,studio,layer}=await fixture();
  let owner='one', granted=true, reads=0, writes=0, received=0;
  global.localStorage={getItem:()=>owner}; t.after(()=>delete global.localStorage);
  const remote=structuredClone(text);
  const sync={CLOUD_TEXTS_CONSENT_VERSION:'v',me:async()=>({user:{id:'one'},consents:{cloud_texts:{granted,version:'v'}}}),
    jfetch:async(method,url,body)=>{
      if(method==='GET'){reads++;return {status:200,json:{ok:true,updated_at:at,payload:{texts:[structuredClone(remote)]}}};}
      assert.equal(body.restore_media_layer,true);
      assert.deepEqual(Object.keys(body.payload).sort(),['personal_replay','word_gloss_ai_layer']);
      remote.source_meta.personal_replay=body.payload.personal_replay;
      remote.word_gloss_ai_layer=body.payload.word_gloss_ai_layer;
      writes++;return {json:{ok:true}};
    }};
  const opts={text,db:{getSentences:async()=>rows},sync,current:()=>true,ai:{portable:async()=>layer,
    remember:async l=>{received+=l.rows.length;return {stored:l.rows.length};}}};
  await M.resolve({...opts,studio});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(writes,1);
  const second=await M.resolve(opts);
  assert.equal(second.entries.length,2);
  assert.equal(received,3);
  owner='two';assert.equal(await M.resolve(opts),null);
  owner='one';granted=false;assert.equal(await M.resolve(opts),null);
  assert.equal(reads,2);
  assert.equal(writes,1);
});
