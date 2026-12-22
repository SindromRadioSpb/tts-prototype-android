'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const {ensurePublicWork}=require('../public/js/corpus-materialize');

const oldHash='a'.repeat(64), newHash='b'.repeat(64);
const card={public_work_id:'work-fixture',snapshot_sha256:newHash};
function fixture(mark,{local=false}={}){
  const actions=[];
  const db={
    dbQuery:async(_,args)=>args[0].endsWith(oldHash)?[{id:'predecessor-device-id'}]:
      local?[{id:'current-device-id'}]:[],
    rebasePublicText:async()=>{actions.push('rebase');},
    importBundle:async()=>{actions.push('import');},
  };
  const deps={db,Adapter:{
    localTextKey:(slug,id,hash)=>slug+':'+id+':'+hash,
    prepareImportBundle:()=>{actions.push('prepare');return {library:{texts:[{title:'neutral'}]}};},
  },fetch:async()=>({ok:true,json:async()=>({item:{snapshot_sha256:newHash},continuity:mark})})};
  return {deps,actions};
}
test('structural markers refuse both legacy rebase and generic import',async()=>{
  for(const marker of [{structural_v1:{schema:'STRUCTURAL_ROWS_V1',from_snapshot_sha256:oldHash,to_snapshot_sha256:newHash,rows:[]}},
      {structural_v1:null},{schema:'STRUCTURAL_ROWS_V1'},{kind:'STRUCTURAL_ROWS_V1'}]){
    const {deps,actions}=fixture({...marker,predecessors:[{snapshot_sha256:oldHash,changes:[]}]});
    await assert.rejects(ensurePublicWork('fixture',card,deps),{code:'PUBLIC_STRUCTURAL_CONTINUITY_UNAVAILABLE'});
    assert.deepEqual(actions,[]);
  }
});
test('existing exact local version opens read-only; abandoned navigation does nothing',async()=>{
  const mark={structural_v1:{}};
  const existing=fixture(mark,{local:true});
  const current=await ensurePublicWork('fixture',card,existing.deps,{restoreEvidence:true});
  assert.equal(current.localId,'current-device-id');assert.equal(current.imported,false);assert.equal(current.wordGlossAi.pending,true);
  const {deps,actions}=fixture(mark);
  assert.equal(await ensurePublicWork('fixture',card,deps,{isCurrent:()=>false}),null);
  assert.deepEqual(actions,[]);assert.deepEqual(existing.actions,['prepare']);
});
test('legacy TEXT_ONLY path still rebases older copy',async()=>{
  const {deps,actions}=fixture({predecessors:[{snapshot_sha256:oldHash,changes:[]}]});
  assert.deepEqual(await ensurePublicWork('fixture',card,deps),{localId:'predecessor-device-id',imported:false,rebased:true});
  assert.deepEqual(actions,['prepare','rebase']);
});


test('structural timing is checked against revised row order and failed context retries on next open',async()=>{
  const PlaybackSource=require('../public/js/playback-source');
  const RowWordTiming=require('../public/js/row-word-timing');
  const ReaderMorph=require('../public/js/reader-morph');
  const order=newHash;
  const row={order_index:0,hebrew_plain:'ספר',hebrew_niqqud:'סֵפֶר',russian:'книга',translit:'sefer',translit_ru:'сэфер'};
  const words=RowWordTiming.rowWords(ReaderMorph.words(row.hebrew_plain),ReaderMorph.words(row.hebrew_niqqud));
  const w={o:0,k:RowWordTiming.keyOfWords(words),t:100,w:[0,50]};
  const meta={
    structural_rows_v1:true,public_corpus:{slug:'fixture',public_work_id:'work-fixture',snapshot_sha256:newHash},
    source:{audio:{timing:{entries:[{o:0,t:1,end:2}]},timingMap:{authority:'studio-exact-binding',row_caption_segment_ids:['segment']}}},
    word_timing:{schema:RowWordTiming.SCHEMA,rows:[w]},
  };
  const basis=await PlaybackSource.timingBasis(meta.source.audio,[row]);
  meta.playback_source=await PlaybackSource.append(null,{url:'https://www.youtube.com/watch?v=dQw4w9WgXcQ'},{basis_sha256:basis});
  const we={order_index:0,he_plain:row.hebrew_plain,he_niqqud:row.hebrew_niqqud,ru:row.russian,translit:row.translit,translit_ru:row.translit_ru};
  const delta={schema:'STRUCTURAL_ROWS_V1',from_snapshot_sha256:oldHash,to_snapshot_sha256:order,
    rows:[{stable_row_id:'stable-new',from:null,to:we}]};
  const work={title:'neutral',rows:[row],source_meta:meta,word_gloss_ai_layer:{schema:'word-gloss-ai-layer-v1',rows:[{}]}};
  let installed=false, attempts=0, operations=0;
  const db={ dbQuery:async(_,params)=>installed&&params[0].endsWith(newHash)?[{id:'local'}]:[],
    findPublicStructuralBase:async()=>oldHash, getSentences:async()=>[],
    applyPublicStructuralRevision:async()=>{operations++;installed=true;return {localId:'local',imported:true};},
    importBundle:async()=>assert.fail('no fallback') };
  let query;
  const deps={db,PlaybackSource,RowWordTiming,ReaderMorph,WordGlossAI:{rememberStructural:async()=>{
    attempts++;if(attempts===1)throw Error('temporary device quota');return {stored:1,rejected:0};
  }},Adapter:{localTextKey:(s,i,h)=>s+i+h,prepareImportBundle:()=>({library:{texts:[work]}})},
  fetch:async(url,opts)=>{query=url;assert.equal(opts.cache,'no-store');return {ok:true,json:async()=>({
    item:{snapshot_sha256:newHash},snapshot:{library:{texts:[work]}},continuity:{structural_v1:delta}
  })};}};
  w.t=225;
  await assert.rejects(ensurePublicWork('fixture',card,deps),/PUBLIC_STRUCTURAL_TIMING_INVALID/);
  assert.equal(operations,0);
  w.t=100;
  const first=await ensurePublicWork('fixture',card,deps,{restoreEvidence:true});
  assert.match(query,/structural_rows_v1=1/);assert.match(query,new RegExp('structural_from='+oldHash));
  assert.equal(first.wordGlossAi.pending,true);
  const reopened=await ensurePublicWork('fixture',card,deps,{restoreEvidence:true});
  assert.deepEqual(reopened.wordGlossAi,{stored:1,rejected:0});
  assert.equal(attempts,2);assert.equal(operations,1);
});
