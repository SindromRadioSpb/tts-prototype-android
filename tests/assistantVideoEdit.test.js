'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {createVideoEditWork}=require('../assistant/videoEditWork');
const V=require('../assistant/videoOrderSource'),P=require('../public/js/playback-source');
const key='assistant:ao_0123456789abcdef01234567', url='https://www.youtube.com/watch?v=AbCdEfGhI12';
const at='2026-12-18T20:00:00.000Z';
const rows=[0,1].map(order_index=>({id:'row-'+order_index,order_index,hebrew_plain:'שלום עולם',hebrew_niqqud:'שָׁלוֹם עוֹלָם',russian:'Привет, мир',translit:'shalom olam',translit_ru:'шалом олам',edit_meta:{reviewed:true}}));
const timed=i=>({timing:{start:2+i*3,end:4+i*3},words:[{word:'שלום',start:2+i*3,end:3+i*3},{word:'עולם',start:3+i*3,end:4+i*3}]});
async function fixture(){
  const source=V.cleanYoutube({kind:'youtube',url});
  const media=await V.mediaMeta(source,rows.map((r,i)=>V.rowTime(timed(i),source,i,r)),at,rows);
  const bundle={texts:[{id:'same-lesson-id',text_key:key,title:'Isolated video',created_at:at,updated_at:at,source_label:url,
    rows:structuredClone(rows),notes:[{text:'keep'}],bookmarks:[1],progress:{row:1},
    word_gloss_ai_layer:{schema:'word-gloss-ai-layer-v1',rows:[]},
    source_meta:{provider:'assistant',assistant:{order_id:key.slice(10)},...media}}]};
  let stored={updated_at:at,payload_json:JSON.stringify(bundle)},writes=0,interfere;
  const artifacts={hasConsentVersioned:async()=>({ok:true}),get:async(u,k)=>u==='alice'&&k===key?structuredClone(stored):null,
    payloadJsonFor:async s=>s.payload_json,
    put:async(u,d,a)=>{if(interfere)interfere();if(u!=='alice'||a.expected_updated_at!==stored.updated_at||a.expected_payload_json!==stored.payload_json)return {ok:true,stored:false,reason:'VERSION_CHANGED'};
      stored={updated_at:a.updated_at,payload_json:JSON.stringify(a.payload)};writes++;return {ok:true,stored:true};}};
  const work=createVideoEditWork({artifacts,now:()=>at});
  return {work,read:()=>work.read('alice',key),get:()=>JSON.parse(stored.payload_json).texts[0],writes:()=>writes,
    race:()=>{interfere=()=>{const b=JSON.parse(stored.payload_json);b.texts[0].rows[0].russian='concurrent learner edit';stored.payload_json=JSON.stringify(b);};}};
}
const args=(s,patch)=>({expected_revision:s.revision,expected_version:s.version,...patch});
const content={he_plain:'שלום חבר',he_niqqud:'שָׁלוֹם חָבֵר',ru:'Привет, друг',translit:'shalom khaver',translit_ru:'шалом хавер',glosses:[{gloss:'привет'},{gloss:'друг'}]};
test('text and audio edit is atomic, reviewed, same-ID, retryable and reversible',async()=>{
  const f=await fixture(),before=f.get(),s=await f.read();
  const patch={rows:[{order_index:0,...timed(0),content,words:[{word:'שלום',start:2,end:3},{word:'חבר',start:3,end:4}]}]};
  assert.equal((await f.work.preview('alice',key,args(s,patch))).error,'VIDEO_ROW_AUDIO_REVIEW_REQUIRED');
  patch.rows[0].audio_review={row:true,words:false,note:'Test fixture only; not real listening evidence'};
  assert.equal((await f.work.preview('alice',key,args(s,patch))).error,'VIDEO_WORD_AUDIO_REVIEW_REQUIRED');
  patch.rows[0].audio_review.words=true;
  const a=args(s,patch),p=await f.work.preview('alice',key,a);
  assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.row_changes[0].row_number,1);assert.equal(f.writes(),0);
  assert.equal((await f.work.apply('alice',key,{...a,preview:p.preview})).status,'applied');
  assert.equal((await f.work.apply('alice',key,{...a,preview:p.preview})).status,'already_applied');
  const after=f.get();assert.equal(after.rows[0].hebrew_plain,content.he_plain);
  assert.deepEqual(after.rows[1],before.rows[1]);
  for(const k of ['id','text_key','notes','bookmarks','progress'])assert.deepEqual(after[k],before[k]);
  assert.equal(after.word_gloss_ai_layer.rows[0].key,require('../publication/glossRowKey').rowGlossKey(after.rows[0]));
  const undo=args(await f.read(),{action:'undo'}),u=await f.work.preview('alice',key,undo);
  assert.equal(u.ok,true,JSON.stringify(u));
  assert.equal((await f.work.apply('alice',key,{...undo,preview:u.preview})).status,'applied');
  assert.equal((await f.work.apply('alice',key,{...undo,preview:u.preview})).status,'already_applied');
  assert.deepEqual(f.get().rows,before.rows);assert.deepEqual(f.get().word_gloss_ai_layer,before.word_gloss_ai_layer);
  assert.deepEqual(f.get().source_meta.word_timing,before.source_meta.word_timing);
});
test('punctuation edit retains exact word times without a new listening claim',async()=>{
  const f=await fixture(),s=await f.read();
  const a=args(s,{rows:[{order_index:0,timing:timed(0).timing,content:{...content,he_plain:'שלום, עולם!',he_niqqud:'שָׁלוֹם, עוֹלָם!',ru:'Привет, мир!',glosses:[{gloss:'привет'},{gloss:'мир'}]}}]});
  const p=await f.work.preview('alice',key,a);assert.equal(p.ok,true,JSON.stringify(p));assert.equal(p.coverage.rows_with_word_timing,2);
});
test('preview writes nothing; same-ID edit, exact retry and undo preserve all editorial and learner data',async()=>{
  const f=await fixture(),before=f.get(),s=await f.read();assert.equal(s.ok,true);assert.equal(s.revision,1);
  const a=args(s,{source:{offset_seconds:0.25},rows:[{order_index:0,...timed(0)}]});
  const preview=await f.work.preview('alice',key,a);assert.equal(preview.ok,true);assert.equal(f.writes(),0);
  const saved=await f.work.apply('alice',key,{...a,preview:preview.preview});assert.equal(saved.ok,true);assert.equal(saved.revision,2);
  assert.equal((await f.work.apply('alice',key,{...a,preview:preview.preview})).status,'already_applied');assert.equal(f.writes(),1);
  const after=f.get();for(const k of ['id','rows','title','notes','bookmarks','progress','word_gloss_ai_layer','source_label'])assert.deepEqual(after[k],before[k],k);
  assert.equal(P.selected(after.source_meta.playback_source).offset_ms,250);
  const undo=args(await f.read(),{action:'undo'}),up=await f.work.preview('alice',key,undo);
  assert.equal(up.ok,true);assert.equal((await f.work.apply('alice',key,{...undo,preview:up.preview})).revision,3);
  assert.equal((await f.work.apply('alice',key,{...undo,preview:up.preview})).status,'already_applied');assert.equal(f.writes(),2);
  const restored=f.get();assert.deepEqual(restored.source_meta.source,before.source_meta.source);assert.deepEqual(restored.source_meta.word_timing,before.source_meta.word_timing);
  for(const k of ['id','rows','notes','bookmarks','progress'])assert.deepEqual(restored[k],before[k]);
});
test('foreign owner, wrong fingerprint, stale revision and a same-timestamp concurrent body edit never write',async()=>{
  const f=await fixture(),s=await f.read(),a=args(s,{source:{offset_seconds:1}});
  assert.equal((await f.work.read('bob',key)).error,'VIDEO_LESSON_NOT_FOUND');
  assert.equal((await f.work.preview('bob',key,a)).error,'VIDEO_LESSON_NOT_FOUND');
  assert.equal((await f.work.preview('alice',key,{...a,expected_revision:0})).error,'VIDEO_EDIT_CONFLICT');
  const p=await f.work.preview('alice',key,a);
  assert.equal((await f.work.apply('alice',key,{...a,preview:'0'.repeat(64)})).error,'VIDEO_PREVIEW_REQUIRED');
  f.race();assert.equal((await f.work.apply('alice',key,{...a,preview:p.preview})).error,'VIDEO_EDIT_CONFLICT');
  assert.equal(f.writes(),0);assert.equal(f.get().rows[0].russian,'concurrent learner edit');assert.equal(f.get().source_meta.playback_source.revision,1);
});
test('video replacement clears other-video timing; mismatch keeps interval only; undo restores old source',async()=>{
  const f=await fixture(),s=await f.read(),before=f.get();
  const a=args(s,{source:{url:'https://youtu.be/ZyXwVuTsR98?t=9',offset_seconds:0},rows:[{order_index:0,...timed(0),words:[{word:'אחר',start:2,end:4}],audio_review:{row:true,words:false,note:'Synthetic fixture: row interval reviewed; words deliberately mismatched'}}]});
  const p=await f.work.preview('alice',key,a);assert.equal(p.ok,true);assert.deepEqual(p.cleared_timing_rows,[1]);
  assert.deepEqual(p.word_timing_rejected,[{order_index:0,reason:'WORD_TEXT_MISMATCH'}]);
  assert.equal(p.coverage.rows_with_timing,1);assert.equal(p.coverage.rows_with_word_timing,0);
  await f.work.apply('alice',key,{...a,preview:p.preview});
  assert.equal(f.get().source_meta.word_timing,undefined);assert.equal(f.get().source_meta.source.audio.video.videoId,'ZyXwVuTsR98');
  const undo=args(await f.read(),{action:'undo'}),u=await f.work.preview('alice',key,undo);await f.work.apply('alice',key,{...undo,preview:u.preview});
  assert.deepEqual(f.get().source_meta.source,before.source_meta.source);
});
test('reversed row times, invalid offsets, duplicate indices and injected text fields fail without mutation',async()=>{
  const f=await fixture(),s=await f.read();
  for(const patch of [
    {source:{offset_seconds:-4}},
    {rows:[{order_index:1,timing:{start:1,end:2}}]},
    {rows:[{order_index:0,...timed(0)},{order_index:0,...timed(0)}]},
    {rows:[{order_index:0,...timed(0),he_plain:'changed'}]}
  ])assert.equal((await f.work.preview('alice',key,args(s,patch))).ok,false);
  assert.equal(f.writes(),0);
});
