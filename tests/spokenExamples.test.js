'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const sqlite3 = require('sqlite3');
const Clock = require('../public/js/playback-source');
const Timing = require('../public/js/row-word-timing');
const { createPublicationRepo } = require('../db/publicationRepo');
const { createSpokenExamples } = require('../db/spokenExamples');
const id = 't3stABC1234';
function text() {
  const row = {hebrew_plain:'שלום, שלום!', hebrew_niqqud:'שָׁלוֹם, שָׁלוֹם!', russian:'Привет, привет!'};
  const layer = Timing.buildVerifiedRow(0,row.hebrew_plain,row.hebrew_niqqud,[{w:'שלום',s:1100,e:1700},{w:'שלום',s:1850,e:2500}]);
  return {rows:[row,{hebrew_plain:'בשלום'},{hebrew_plain:'שלום לך'}], source_meta:{
    source:{audio:{video:{videoId:id},timing:{entries:[{t:1,end:2.7,o:0},{t:3,end:4,o:1},{t:5,end:6,o:2,blind:true}]}}},
    word_timing:{schema:Timing.SCHEMA,rows:[layer]}, forbidden:'PRIVATE'
  }};
}
async function fixture(t) {
  const db = new sqlite3.Database(':memory:');
  t.after(() => new Promise(r=>db.close(r)));
  const run = (sql,params=[])=>new Promise((resolve,reject)=>db.run(sql,params,e=>e?reject(e):resolve()));
  await run('CREATE TABLE published_corpora(slug TEXT,title TEXT,status TEXT,current_edition_id TEXT)');
  await run('CREATE TABLE published_corpus_editions(edition_id TEXT,published_at TEXT)');
  await run('CREATE TABLE published_corpus_edition_items(edition_item_id TEXT,edition_id TEXT,public_work_id TEXT,snapshot_sha256 TEXT,title TEXT,creator TEXT,position_no INTEGER,package_download_allowed INTEGER,public_read_allowed INTEGER,public_stream_allowed INTEGER,snapshot_json TEXT)');
  await run("INSERT INTO published_corpora VALUES('test','Public','PUBLISHED','v1')");
  await run("INSERT INTO published_corpus_editions VALUES('v1','2026-01-01')");
  async function insert(n, value = text()) {
    await run('INSERT INTO published_corpus_edition_items VALUES(?,?,?,?,?,?,?,?,?,?,?)',
      ['id'+n,'v1','work-'+n,'h'+n,'Video '+n,'TV',n,0,1,1, JSON.stringify({library:{texts:[value]}})]);
  }
  return {run, insert, search:createPublicationRepo({db}).searchSpokenExamples};
}
test('current publications only, exact words with and without vowels, RU translation, real offsets, repeat and rotation', async t=>{
  const {search,insert,run} = await fixture(t);
  const data = text();
  data.source_meta.playback_source = Clock.append(null,{url:Clock.canonicalUrl(id),offset_ms:1250});
  await insert(1,data); await insert(2); await insert(3);
  await run('UPDATE published_corpus_edition_items SET public_read_allowed=0 WHERE position_no=3');
  const found = await search({query:'שָׁלוֹם',limit:2});
  assert.equal(found.total,4); assert.equal(found.sources,2); assert.equal(found.next,2);
  assert.deepEqual(found.examples.map(e=>e.line),[1,1]);
  assert.deepEqual(found.examples[0].range,[2250,3950]);
  assert.deepEqual(found.examples[0].matches.map(m=>m.clip),[[2350,2950],[3100,3750]]);
  assert.deepEqual(found.examples[0].matches[1].context,[2350,3750]);
  assert.doesNotMatch(JSON.stringify(found),/PRIVATE|Video 3/);
  const next = await search({query:'שלום',offset:2});
  assert.deepEqual(next.examples.map(e=>e.range),[null,null]);
  assert.equal((await search({query:'לום'})).total,0);
  assert.equal((await search({query:'Привет'})).total,2);
  assert.equal((await search({query:'שלום',prefixes:true})).total,6);
  assert.equal((await search({query:'שלום',limit:1,focus:next.examples[1].id})).examples[0].id,next.examples[1].id);
  assert.equal((await search({query:'שלום עולם'})).ok,false);
  await run('UPDATE published_corpus_edition_items SET public_stream_allowed=0');
  assert.ok((await search({query:'שלום'})).examples.every(e=>!e.range && !e.videoId && !e.matches[0].clip));
  await run("UPDATE published_corpora SET current_edition_id='v2'");
  assert.equal((await search({query:'שלום'})).total,0);
});
test('invalid word clock degrades to line, changed basis or unverified clock degrades to text',async t=>{
  const {search,insert} = await fixture(t);
  const a=text(),b=text(),c=text();
  a.source_meta.word_timing.rows[0].w[1] = 0;
  b.source_meta.playback_source = Clock.append(null,{url:Clock.canonicalUrl(id),offset_ms:0},{basis_sha256:'a'.repeat(64)});
  c.source_meta.source.audio.timingDropReason='ASR_CLOCK_UNVERIFIED';
  await insert(1,a); await insert(2,b); await insert(3,c);
  const {examples}=await search({query:'привет'});
  assert.deepEqual(examples.map(e=>e.range),[[1000,2700],null,null]);
  assert.equal((await search({query:'שלום'})).examples[0].matches[0].clip,null);
});
test('same-sized but conflicting pointed text never acquires a clock or a search hit',async t=>{
  const {search,insert}=await fixture(t);
  const a=text();
  a.rows[0].hebrew_niqqud='אחד שני';
  await insert(1,a);
  await search.prepare();
  assert.equal((await search({query:'אחד'})).total,0);
  const e=(await search({query:'שלום'})).examples[0];
  assert.equal(e.he,'שלום, שלום!');
  assert.equal(e.matches[0].clip,null);
});
test('word checks require current gloss key and exclude revoked, flagged or expression readings',async t=>{
  const {search,insert}=await fixture(t);
  const {rowGlossKey}=require('../publication/glossRowKey');
  for(let i=0;i<4;i++) {
    const a=text();
    const entry={order_index:0,key:rowGlossKey(a.rows[0]),glosses:[{gloss:'привет'},{gloss:'здравствуй',wrong_hint:true}]};
    a.word_gloss_ai_layer={schema:'word-gloss-ai-layer-v1',rows:[entry]};
    if (i===1) a.rows[0].russian='Сменился текст';
    if (i===2) entry.mwe=[{from:0,to:1,gloss:'приветствие'}];
    if (i===3) a.word_gloss_ai_layer.rows.push(entry);
    await insert(i+1,a);
  }
  const results=(await search({query:'שלום'})).examples.filter(e=>e.line===1);
  assert.deepEqual(results.map(x=>x.matches[0].meaning),['привет',null,null,null]);
  assert.ok(results.every(x=>!x.matches[1].meaning));
});
test('progressive results never grant stale access, finish without blocking the first hit and keep full API semantics',async()=>{
  const list=[1,2].map(i=>({media:{videoId:id},slug:'s',public_work_id:'w'+i,snapshot_sha256:'h'+i,
    title:'Public '+i,public_stream_allowed:1,published_at:'2026'}));
  let release, signal;
  const pending=new Promise(r=>release=r);
  const started=new Promise(r=>signal=r);
  let current=list;
  const search=createSpokenExamples({catalog:async()=>current,read:async item=>{
    if (item===list[1]) {signal();await pending;}
    return {text:text()};
  }});
  const ask=()=>search({query:'שלום',progressive:true});
  const cold=await ask();
  assert.ok(cold.building); assert.equal(cold.coverage,0);
  await started;
  const early=await ask();
  assert.ok(early.building); assert.equal(early.coverage,1); assert.equal(early.examples[0].title,'Public 1');
  const full=search({query:'שלום'});
  current=[list[1]];
  const withdrawn=await ask();
  assert.equal(withdrawn.examples.length,0);
  release();
  const ready=await full;
  assert.equal(ready.building,false);assert.equal(ready.total,2);
  assert.equal(ready.examples[0].title,'Public 2');
  assert.equal((await ask()).building,false);
});
test('concurrent build is coalesced, a withdrawn work vanishes before delivery', async()=>{
  const item={media:{videoId:id},slug:'s',public_work_id:'w',snapshot_sha256:'h'};
  let reads=0, current=[item];
  const search=createSpokenExamples({catalog:async()=>current,read:async()=>{reads++;current=[];return {text:text(),stream:1};}});
  const results=await Promise.all([search({query:'שלום'}),search({query:'שלום'})]);
  assert.equal(reads,1);assert.ok(results.every(r=>r.total===0));
});
