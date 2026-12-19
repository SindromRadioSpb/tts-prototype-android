'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {cleanYoutube,rowTime,mediaMeta}=require('../assistant/videoOrderSource');
const Playback=require('../public/js/playback-source.js'), Timing=require('../public/js/row-word-timing.js');
const {createOrderWork}=require('../assistant/orderWork');
const at='2026-12-18T20:00:00.000Z';
const watch='https://www.youtube.com/watch?v=abcdefghijk';
const source=cleanYoutube({kind:'youtube',url:watch+'&t=2m3s',offset_seconds:-0.25});
const text='שלום עולם', vowels='שָׁלוֹם עוֹלָם';
const cell={hebrew_plain:text,hebrew_niqqud:vowels};
const valid={timing:{start:2.1,end:4},words:[{word:'שלום',start:2.15,end:2.7},{word:'עולם',start:2.85,end:3.26}]};

test('canonically separates YouTube share timestamps from signed clock alignment, and rejects non-YouTube origins', ()=>{
  assert.deepEqual(source,{kind:'youtube',url:watch,video_id:'abcdefghijk',offset_seconds:-0.25,start_seconds:123});
  assert.equal(cleanYoutube({kind:'youtube',url:'https://youtu.be/abcdefghijk#t=6'}).start_seconds,6);
  assert.throws(()=>cleanYoutube({kind:'youtube',url:'https://www.youtube.com.example.invalid/watch?v=abcdefghijk'}),{code:'ORDER_YOUTUBE_SOURCE_INVALID'});
  assert.throws(()=>cleanYoutube({kind:'youtube',url:watch+'&t=1&t=2'}),{code:'ORDER_YOUTUBE_URL_TIME_INVALID'});
  assert.throws(()=>cleanYoutube({kind:'youtube',url:watch,offset_seconds:Infinity}),{code:'ORDER_YOUTUBE_OFFSET_INVALID'});
});
test('rejects harmful/malformed boundaries but leaves row playback for unconfirmed word alignment',()=>{
  for(const timing of [{start:3,end:2},{start:0.1,end:3},{start:'2',end:3}])
    assert.throws(()=>rowTime({timing},source,0,cell),{code:'ORDER_VIDEO_TIMING_INVALID'});
  assert.throws(()=>rowTime(valid,null,0,cell),{code:'ORDER_VIDEO_SOURCE_REQUIRED'});
  assert.throws(()=>rowTime({...valid,words:[{word:'שלום',start:2.2,end:5}]},source,0,cell),{code:'ORDER_VIDEO_WORDS_INVALID'});
  const mismatch=rowTime({...valid,words:[{word:'שלום',start:2.2,end:2.3}]},source,0,cell);
  assert.deepEqual(mismatch,{entry:{o:0,t:2.1,end:4,end_o:1},word_mismatch:true});
});
test('builds the existing playback and word timing layers on the source clock', async()=>{
  const timed=rowTime(valid,source,0,cell);
  const meta=await mediaMeta(source,[timed],at,[cell]);
  assert.deepEqual(meta.source.audio.timing.entries,[{o:0,t:2.1,end:4,end_o:1}]);
  assert.equal(Playback.selected(meta.playback_source).timing.status,'unverified');
  assert.equal(meta.assistant_video_timing.current.basis_sha256,Playback.selected(meta.playback_source).timing.basis_sha256);
  assert.deepEqual(meta.source.audio.timingMap.row_seg_idx,[0]);
  const p=await Playback.youtubeView(meta.source.audio,[cell],meta.playback_source);
  assert.equal(p.entries[0].t,1.85);
  assert.equal(p.entries[0].end,3.75);
  assert.deepEqual(Timing.wordsFor(meta.word_timing,0,vowels.split(' ')),[[2150,2700],[2850,3260]]);
});
function repoFixture() {
  const records=new Map(), parts=new Map(), writes=[]; let serial=0;
  const key=(u,id)=>u+':'+id;
  const grab=(u,id)=>records.get(key(u,id));
  const repo={
    async get(u,id){return grab(u,id);},
    async findChat(u,k){return [...records.values()].find(r=>r.u===u && r.options._chat.key===k);},
    async countChatSince(){return 0;},
    async create(u,r){const order_id='fixture-'+(++serial);records.set(key(u,order_id),{...r,u,order_id,status:'QUEUED',created_at:at});return {order_id};},
    async takeById(u,id){const o=grab(u,id);o.status='TAKEN';o.lease_until='2026-12-18T23:00:00.000Z';return o;},
    async event(){},
    async putPart(u,id,p){let a=parts.get(key(u,id))||[];a=a.filter(r=>r.from!==p.from||r.to!==p.to);parts.set(key(u,id),[...a,p]);return {stored:true};},
    async parts(u,id){return parts.get(key(u,id))||[];},
    async setStatus(u,id,from,to,data){const o=grab(u,id);if(!o||!from.includes(o.status))return false;Object.assign(o,data,{status:to});if(data.options_json) o.options=JSON.parse(data.options_json);return true;},
    async dropParts(u,id){parts.delete(key(u,id));}
  };
  const artifacts={hasConsentVersioned:async()=>({ok:true}),put:async(u,device,artifact)=>{writes.push({u,device,artifact});return {ok:true};}};
  return {work:createOrderWork({repo,artifacts,now:()=>at}),writes,parts};
}
const row=(extra={})=>({he_plain:text,he_niqqud:vowels,translit:'shalom olam',translit_ru:'шалом олам',ru:'Привет, мир',en:'Hello, world',glosses:[{gloss:'привет'},{gloss:'мир'}],...extra});
test('create, re-submit and finish retain private video and text, do not duplicate writes',async()=>{
  const {work,writes}=repoFixture();
  const args={text,title:'video fixture',source:{kind:'youtube',url:watch+'&t=123',offset_seconds:-0.25}};
  const {order:o}=await work.createMaterial('owner',args);
  assert.deepEqual(o.source,source);
  const duplicate=await work.createMaterial('owner',{...args,source:{...args.source,url:'https://youtu.be/abcdefghijk?t=2m3s&si=ignored'}});
  assert.equal(duplicate.order.order_id,o.order_id);
  const otherSource=await work.createMaterial('owner',{...args,source:{kind:'youtube',url:watch+'&t=124'}});
  assert.notEqual(otherSource.order.order_id,o.order_id);
  const other=await work.submitPart('another-owner',o.order_id,{row_from:0,row_to:0,rows:[row(valid)]});
  assert.equal(other.error,'ORDER_NOT_FOUND');
  const part={row_from:0,row_to:0,rows:[row(valid)]};
  await work.submitPart('owner',o.order_id,part);
  assert.equal((await work.submitPart('owner',o.order_id,part)).ok,true);
  const done=await work.finishOrder('owner',o.order_id);
  assert.equal(done.status,'READY');
  const expected={rows_total:1,rows_with_timing:1,rows_with_word_timing:1,words_with_timing:2,rows_without_word_timing:0};
  assert.deepEqual(done.video_timing_coverage,expected);
  assert.deepEqual((await work.finishOrder('owner',o.order_id)).video_timing_coverage,expected);
  assert.deepEqual((await work.orderStatus('owner',o.order_id)).video_timing_coverage,expected);
  assert.equal((await work.finishOrder('owner',o.order_id)).text_key,done.text_key);
  assert.equal(writes.length,1);
  const [w]=writes;
  assert.equal(w.u,'owner');
  const [delivered]=w.artifact.payload.texts;
  assert.equal(delivered.rows[0].hebrew_plain,text);
  assert.equal(delivered.rows[0].russian,'Привет, мир');
  assert.deepEqual(delivered.source_meta.assistant.source,source);
  assert.equal(delivered.source_meta.playback_source.revision,1);
  assert.equal(delivered.source_meta.word_timing.rows.length,1);
  assert.equal(delivered.source_meta.source.audio.timing.entries[0].end,4);
});
test('legacy source name stays a label, and editing parts clears absent video timing',async()=>{
  const {work,writes}=repoFixture();
  const old=await work.createMaterial('owner',{text,source:{kind:'document',name:watch}});
  assert.deepEqual(old.warnings,['YOUTUBE_URL_IN_SOURCE_NAME_IGNORED_USE_YOUTUBE_SOURCE']);
  assert.equal((await work.submitPart('owner',old.order.order_id,{row_from:0,row_to:0,rows:[row(valid)]})).error,'ORDER_VIDEO_SOURCE_REQUIRED');
  const {order:o}=await work.createMaterial('owner',{text,source:{kind:'youtube',url:watch}});
  for(const v of [valid,{}]) assert.equal((await work.submitPart('owner',o.order_id,{row_from:0,row_to:0,rows:[row(v)]})).ok,true);
  await work.finishOrder('owner',o.order_id);
  const [delivered]=writes[0].artifact.payload.texts;
  assert.equal(delivered.source_meta.source.audio.timing,undefined);
  assert.equal(delivered.source_meta.word_timing,undefined);
  assert.equal(delivered.source_meta.playback_source.history[0].source.url,watch);
});

test('only explicit sparse rows replay; partial overlap is fine but reverse starts across parts fail',async()=>{
  const {work,writes}=repoFixture();
  const {order:o}=await work.createMaterial('owner',{text:[text,text,text].join('\n'),source:{kind:'youtube',url:watch}});
  const part=(i,v)=>work.submitPart('owner',o.order_id,{row_from:i,row_to:i,rows:[row(v)]});
  assert.equal((await part(0,valid)).ok,true);
  assert.equal((await part(1,{})).ok,true);
  assert.equal((await part(2,{timing:{start:2,end:5}})).ok,true);
  assert.equal((await work.finishOrder('owner',o.order_id)).error,'ORDER_VIDEO_TIMING_CONFLICT');
  assert.equal(writes.length,0);
  assert.equal((await part(2,{timing:{start:3,end:5}})).ok,true);
  assert.equal((await work.finishOrder('owner',o.order_id)).status,'READY');
  const [delivered]=writes[0].artifact.payload.texts;
  const audio=delivered.source_meta.source.audio, MediaHost=require('../public/js/media-host');
  assert.deepEqual(audio.timingMap.row_seg_idx,[0,null,2]);
  assert.equal(MediaHost.rowReplayAllowed(audio,0),true);
  assert.equal(MediaHost.rowReplayAllowed(audio,1),false);
  assert.equal(MediaHost.rowReplayAllowed(audio,2),true);
});
test('same part accepts overlapping SRT cues and overlapping verified words, but rejects reversed starts', async()=>{
  const {work,writes}=repoFixture();
  const {order:o}=await work.createMaterial('owner',{text:[text,text].join('\n'),source:{kind:'youtube',url:watch}});
  const first={...valid,timing:{start:1693.890,end:1695.500},
    words:valid.words.map((word,i)=>({...word,start:[1694,1694.4][i],end:[1694.6,1695][i]}))};
  const submit=(start)=>work.submitPart('owner',o.order_id,{row_from:0,row_to:1,rows:[
    row(first), row({timing:{start,end:1697.030}})]});
  assert.throws(()=>rowTime({...first,words:[first.words[0],{...first.words[1],end:1694.5}]},source,0,cell),
    {code:'ORDER_VIDEO_WORDS_INVALID'});
  assert.throws(()=>rowTime({...first,words:[first.words[0],{...first.words[1],start:1693.99}]},source,0,cell),
    {code:'ORDER_VIDEO_WORDS_INVALID'});
  assert.equal((await submit(1693.88)).error,'ORDER_VIDEO_TIMING_CONFLICT');
  assert.deepEqual((await submit(1695.32)).word_timing_rows_rejected,undefined);
  const done=await work.finishOrder('owner',o.order_id);
  assert.deepEqual(done.video_timing_coverage,{rows_total:2,rows_with_timing:2,rows_with_word_timing:1,words_with_timing:2,rows_without_word_timing:1});
  const meta=writes[0].artifact.payload.texts[0].source_meta;
  assert.deepEqual(meta.source.audio.timing.entries.map(e=>[e.t,e.end]),[[1693.89,1695.5],[1695.32,1697.03]]);
  assert.deepEqual(Timing.wordsFor(Timing.validateLayer(meta.word_timing,2),0,vowels.split(' ')),
    [[1694000,1694600],[1694400,1695000]]);
});

test('YouTube context completion blocks placeholders but remains repairable; punctuation is exempt',async()=>{
  const {work,writes}=repoFixture();
  const {order:o}=await work.createMaterial('owner',{text:[text,text,'...'].join('\n'),source:{kind:'youtube',url:watch}});
  const submit=(i,r)=>work.submitPart('owner',o.order_id,{row_from:i,row_to:i,rows:[r]});
  assert.equal((await submit(0,row({glosses:[]}))).ok,true);
  assert.equal((await submit(1,row({glosses:[{gloss:'—'},{gloss:'…'}]}))).ok,true);
  assert.equal((await submit(2,row({he_plain:'...',he_niqqud:'...',glosses:[]}))).ok,true);
  const refused=await work.finishOrder('owner',o.order_id);
  assert.equal(refused.error,'ORDER_VIDEO_CONTEXT_MISSING');assert.deepEqual(refused.missing_context_ranges,[[0,1]]);
  assert.equal(refused.video_quality.context.complete,false);
  assert.equal(writes.length,0);
  assert.equal((await submit(0,row())).ok,true);
  assert.deepEqual((await work.finishOrder('owner',o.order_id)).missing_context_ranges,[[1,1]]);
  assert.equal((await submit(1,row({glosses:[{gloss:''},{gloss:''}],mwe:[{from:0,to:1,gloss:'приветствие'}]}))).ok,true);
  assert.equal((await work.finishOrder('owner',o.order_id)).status,'READY');
  assert.equal(writes.length,1);
});
test('ordinary text and explicit context opt-out still finish without glosses',async()=>{
  const {work}=repoFixture();
  for (const args of [{text},{text,source:{kind:'youtube',url:watch},options:{context:false}}]) {
    const {order:o}=await work.createMaterial('owner',args);
    assert.equal((await work.submitPart('owner',o.order_id,{row_from:0,row_to:0,rows:[row({glosses:[]})]})).ok,true);
    assert.equal((await work.finishOrder('owner',o.order_id)).status,'READY');
  }
});

test('quality preview requires context for every word; staged evidence is rechecked after final Hebrew changes',async()=>{
  const {work,writes,parts}=repoFixture();
  const {order:o}=await work.createMaterial('owner',{text,source:{kind:'youtube',url:watch}});
  await work.submitPart('owner',o.order_id,{row_from:0,row_to:0,rows:[row({...valid,glosses:[{gloss:'привет'},{gloss:''}]})]});
  const p=await work.previewVideoOrder('owner',o.order_id);
  assert.equal(p.ready,false);assert.equal(p.video_quality.full_word_timing,true);
  assert.deepEqual(p.video_quality.context.missing[0].word_indices,[1]);
  assert.equal((await work.finishOrder('owner',o.order_id)).error,'ORDER_VIDEO_CONTEXT_MISSING');assert.equal(writes.length,0);
  await work.submitPart('owner',o.order_id,{row_from:0,row_to:0,rows:[row(valid)]});
  assert.equal((await work.previewVideoOrder('owner',o.order_id)).ready,true);
  const part=parts.get('owner:'+o.order_id)[0];
  part.body.table[0].hebrew_niqqud='שָׁלוֹם חָבֵר';
  const changed=await work.previewVideoOrder('owner',o.order_id);
  assert.deepEqual(changed.video_quality.rows_without_reliable_words,[{order_index:0,reason:'WORD_TEXT_MISMATCH'}]);
  assert.equal(changed.video_quality.rows_with_timing,1);
  assert.equal(changed.video_quality.context.complete,false);
});

test('a merged final row keeps known boundaries and a short word; missing or changed tokens have explicit reasons',()=>{
  const V=require('../assistant/videoOrderSource');
  const final={hebrew_plain:'מה אתה עושה',hebrew_niqqud:'מָה אַתָּה עוֹשֶׂה'};
  const input={timing:{start:23.76,end:24.92},words:[{word:'מה',start:23.76,end:24.18},{word:'אתה',start:24.18,end:24.38},{word:'עושה',start:24.38,end:24.92}]};
  const t={...rowTime(input,source,0,final),word_evidence:input.words};
  const checked=V.finalTimes([t],[final],source);
  assert.equal(V.qualityReport(checked,[final],[],false).full_word_timing,true);
  const changed={...final,hebrew_plain:'מה היא עושה',hebrew_niqqud:'מָה הִיא עוֹשָׂה'};
  const rejected=V.finalTimes([t],[changed],source);
  assert.equal(rejected[0].word,undefined);assert.deepEqual(rejected[0].entry,t.entry);
  assert.equal(V.qualityReport(rejected,[changed],[],false).rows_without_reliable_words[0].reason,'WORD_TEXT_MISMATCH');
});

test('1000 video rows survive ten parts, repeats and final quality with complete context',async()=>{
  const {work,writes}=repoFixture();
  const {order:o}=await work.createMaterial('owner',{text:Array(1000).fill(text).join('\n'),source:{kind:'youtube',url:watch}});
  const make=i=>row({timing:{start:i*3,end:i*3+2},words:[{word:'שלום',start:i*3,end:i*3+1},{word:'עולם',start:i*3+1,end:i*3+2}]});
  for(let start=0;start<1000;start+=100){
    const part={row_from:start,row_to:start+99,rows:Array.from({length:100},(_,k)=>make(start+k))};
    assert.equal((await work.submitPart('owner',o.order_id,part)).ok,true);
    if(start===400)assert.equal((await work.submitPart('owner',o.order_id,part)).ok,true);
  }
  const preview=await work.previewVideoOrder('owner',o.order_id);assert.equal(preview.ready,true);
  assert.equal(preview.video_quality.rows_total,1000);assert.equal(preview.video_quality.full_word_timing,true);
  assert.equal(preview.video_quality.context.words_covered,2000);
  const done=await work.finishOrder('owner',o.order_id);assert.equal(done.status,'READY');
  assert.equal((await work.finishOrder('owner',o.order_id)).status,'READY');assert.equal(writes.length,1);
  assert.deepEqual(writes[0].artifact.payload.texts[0].rows.map(r=>r.order_index),Array.from({length:1000},(_,i)=>i));
  assert.equal(writes[0].artifact.payload.texts[0].source_meta.source.audio.timing.entries.length,1000);
});

test('early row boundary is visible by human row number and blocks delivery until audio review',async()=>{
  const {work,writes}=repoFixture();
  const {order:o}=await work.createMaterial('owner',{text,source:{kind:'youtube',url:watch}});
  const input=row({timing:{start:1,end:5},words:[{word:'שלום',start:3,end:4},{word:'עולם',start:4,end:5}]});
  assert.equal((await work.submitPart('owner',o.order_id,{row_from:0,row_to:0,rows:[input]})).ok,true);
  const p=await work.previewVideoOrder('owner',o.order_id);
  assert.equal(p.ready,false);assert.deepEqual(p.video_quality.rows_needing_boundary_review,[1]);
  assert.equal(p.video_quality.row_diagnostics[0].first_word_start,3);
  assert.equal((await work.finishOrder('owner',o.order_id)).error,'ORDER_VIDEO_BOUNDARY_REVIEW_REQUIRED');assert.equal(writes.length,0);
  input.audio_review={row:true,words:true,note:'Synthetic fixture: silence before the same utterance; not real listening evidence'};
  assert.equal((await work.submitPart('owner',o.order_id,{row_from:0,row_to:0,rows:[input]})).ok,true);
  assert.equal((await work.previewVideoOrder('owner',o.order_id)).ready,true);
});

test('packed zero duration and out-of-row words cannot survive final publication validation',()=>{
  const V=require('../assistant/videoOrderSource'),R=require('../public/js/row-word-timing');
  const final={hebrew_plain:'שלום עולם',hebrew_niqqud:'שָׁלוֹם עוֹלָם'};
  const t=rowTime({timing:{start:1,end:3},words:[{word:'שלום',start:1,end:2},{word:'עולם',start:2,end:3}]},source,0,final);
  const zero=structuredClone(t);zero.word.w[1]=0;
  assert.equal(V.finalTimes([zero],[final],source)[0].word,undefined);
  const outside=structuredClone(t);outside.entry.end=2.5;
  assert.equal(V.finalTimes([outside],[final],source)[0].word_reason,'WORD_OUTSIDE_ROW');
  assert.equal(R.buildVerifiedRow(0,'שלום','שָׁלוֹם',[{w:'שלום',s:1000,e:1001}]),null);
  assert.equal(R.buildVerifiedRow(0,'היא','הוּא',[{w:'היא',s:1000,e:1500}]),null,'vowel letters must not make a different pronoun look aligned');
});
