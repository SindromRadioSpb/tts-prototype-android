'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const {fixture,publication}=require('./helpers/publicSearchFixture.cjs');
const {startupFileCheck}=require('../db/integrity');

test('public index preserves the catalog, glossary binding, distinct hits, placement, translations and exact selection',async t=>{
  const f=await fixture();t.after(f.dispose);
  for(let i=0;i<5;i++)await f.insert(i);
  const {repo,index}=f.open();
  assert.deepEqual(await repo.getPublicMediatheque(),await f.original.getPublicMediatheque());
  assert.deepEqual(await repo.getPublicCorpus('s'),await f.original.getPublicCorpus('s'));
  const results=await Promise.all([repo.searchSpokenExamples.prepare(),repo.searchSpokenExamples.prepare()]);
  assert.deepEqual(results,[5,5]);
  const picks=await f.original.searchSpokenExamples({query:'שלום'});
  for (const q of [{query:'שָׁלוֹם'},{query:'עבודה',prefixes:true},{query:'Привет',limit:2,offset:1},
    {query:'שלום',focus:picks.examples.at(-1).id,limit:2},{query:'יום'},{query:'שלום עולם'}]) {
    const r=await repo.searchSpokenExamples(q);
    assert.deepEqual(r,await f.original.searchSpokenExamples(q));
    assert.doesNotMatch(JSON.stringify(r),/UNLISTED_SOURCE_FIELD/);
  }
  assert.equal((await index.stats()).builds,5);
});

test('new process reuses public word positions and metadata without reprocessing the catalog; hot bodies are bounded',async t=>{
  const f=await fixture();t.after(f.dispose);
  for(let i=0;i<13;i++)await f.insert(i,publication(i,12));
  const first=f.open();await first.repo.searchSpokenExamples.prepare();
  await f.stop(first.index);
  const {repo,index}=f.open({maxHotBytes:12000});
  await repo.searchSpokenExamples.prepare();
  const stats=await index.stats();
  assert.equal(stats.builds,0);assert.equal(stats.reads,0);assert.equal(stats.reuses,13);
  const r=await repo.searchSpokenExamples({query:'שלום'});
  assert.equal(r.sources,13);
  assert.ok((await index.stats()).retainedBytes<=12000);
  await f.insert(14);
  assert.equal((await repo.searchSpokenExamples({query:'שלום'})).sources,14);
  assert.equal((await index.stats()).builds,1);
  await f.stop(index);
  const folder=path.join(f.dir,'derived','public-search');
  for(const file of fs.readdirSync(folder)) {
    const content=fs.readFileSync(path.join(folder,file));
    for(const value of ['UNLISTED_SOURCE_FIELD','Привет, мир','שלום עולם','word_gloss_ai_layer']) assert.equal(content.includes(Buffer.from(value)),false);
  }
});

test('cache never grants permission and withdrawal beats an earlier link',async t=>{
  const f=await fixture();t.after(f.dispose);await f.insert(0);
  const {repo}=f.open();
  const ask=focus=>repo.searchSpokenExamples({query:'שלום',focus});
  const result=await ask();
  const id=result.examples[0].id;
  await f.sql('UPDATE published_corpus_edition_items SET public_stream_allowed=0');
  const restricted=await ask(id);
  assert.ok(restricted.examples.every(x=>!x.range && !x.videoId && !x.matches[0].clip));
  await f.sql('UPDATE published_corpus_edition_items SET public_read_allowed=0');
  assert.deepEqual((await ask(id)).examples,[]);
  await f.sql("UPDATE published_corpora SET status='WITHDRAWN'");
  assert.equal((await ask()).coverage,0);
  await f.sql("UPDATE published_corpora SET current_edition_id='e2',status='PUBLISHED'");
  await f.sql("INSERT INTO published_corpus_editions VALUES ('e2','2026-12-02',?,2,0,0,0,1)",['b'.repeat(64)]);
  await f.insert(3,publication(3,6),'e2');
  assert.ok((await ask(id)).examples.every(x=>x.id!==id));
  assert.equal(await repo.searchSpokenExamples.prepare(),1);
});

test('a changed right while preparing a page is rechecked, no stale title, text or count escapes',async t=>{
  const f=await fixture();t.after(f.dispose);await f.insert(1);
  const {repo}=f.open();
  const get=async()=> (await repo.getPublicMediatheque()).items;
  const {withCurrentPublication}=require('../db/publicSearchIndex');
  let reads=0;
  const r=await withCurrentPublication(get,async items=>{
    reads++;
    if(reads===1)await f.sql('UPDATE published_corpus_edition_items SET public_read_allowed=0');
    return items;
  });
  assert.equal(reads,2);assert.deepEqual(r,[]);
});

test('startup integrity uses an independent connection without write access',async t=>{
  const f=await fixture();t.after(f.dispose);
  const r=await startupFileCheck(f.db,f.filename,{check:async reader=>{
    assert.notEqual(reader,f.db);
    await assert.rejects(new Promise((resolve,reject)=>reader.run('CREATE TABLE unexpected(x)',e=>e?reject(e):resolve())),/readonly/i);
    await f.sql("UPDATE published_corpora SET title='during-check'");
    return {ok:true};
  }});
  assert.equal(r.ok,true);
  assert.equal((await f.query('SELECT title FROM published_corpora'))[0].title,'during-check');
});

test('cold reads reject a simultaneous withdrawal, including swaps with the same total number of works',async t=>{
  const f=await fixture();t.after(f.dispose);
  await f.insert(1);await f.insert(2);
  await f.sql("UPDATE published_corpus_edition_items SET public_read_allowed=0 WHERE public_work_id='work-2'");
  const {index}=f.open();
  const searchIndex={...index,metadata:async rows=>{
    const result=await index.metadata(rows);
    await f.sql('UPDATE published_corpus_edition_items SET public_read_allowed=1-public_read_allowed');
    return result;
  }};
  const repo=require('../db/publicationRepo').createPublicationRepo({db:f.db, dataDir:f.dir, searchIndex});
  await assert.rejects(repo.getPublicCorpus('s'),/CORPUS_NOT_FOUND/);
  assert.deepEqual((await repo.getPublicMediatheque()).items,[]);
});

test('two servers can share the index; progressive and complete requests converge to the same view',async t=>{
  const f=await fixture();t.after(f.dispose);
  for(let n=0;n<18;n++)await f.insert(n,publication(n,22));
  const a=f.open(),b=f.open();
  const query={query:'שלום',limit:3};
  const [early,r]=await Promise.all([a.repo.searchSpokenExamples({...query,progressive:true}),b.repo.searchSpokenExamples(query)]);
  assert.equal(early.available,18);
  assert.ok(early.building || early.coverage===18);
  assert.equal(r.coverage,18);
  assert.deepEqual(await a.repo.searchSpokenExamples(query),r);
  assert.equal((await a.index.stats()).builds+(await b.index.stats()).builds,18);
});

test('a damaged derivative is disposable; a mismatched source is never indexed',async t=>{
  const f=await fixture();t.after(f.dispose);await f.insert(3);
  const folder=path.join(f.dir,'derived','public-search');
  fs.mkdirSync(folder,{recursive:true});
  fs.writeFileSync(path.join(folder,'public-search-v1.sqlite'),'invalid index'.repeat(128));
  const {repo,index}=f.open();
  assert.deepEqual(await repo.searchSpokenExamples({query:'שלום'}),await f.original.searchSpokenExamples({query:'שלום'}));
  await f.stop(index);
  await f.sql("UPDATE published_corpus_edition_items SET snapshot_json='{}'");
  await assert.rejects(f.open().repo.searchSpokenExamples({query:'שלום'}),/EDITION_HASH_MISMATCH/);
});

test('a result page larger than the source cache reuses detached rows and still revokes playback immediately',async t=>{
  const f=await fixture();t.after(f.dispose);
  for(let n=0;n<12;n++)await f.insert(n,publication(n,60));
  const {repo,index}=f.open({maxHotBytes:150000,maxRowBytes:12000});
  await repo.searchSpokenExamples.prepare();
  const first=await repo.searchSpokenExamples({query:'שלום'});
  assert.equal(first.examples.length,10);
  assert.ok(first.examples.some(x=>x.matches[0].clip));
  const a=await index.stats();
  assert.ok(a.retained<10 && a.rows===10 && a.rowBytes<=12000);
  for(let i=0;i<3;i++)assert.deepEqual(await repo.searchSpokenExamples({query:'שלום'}),first);
  assert.equal((await index.stats()).reads,a.reads,'no full bodies reloaded after cache churn');
  await f.sql('UPDATE published_corpus_edition_items SET public_stream_allowed=0');
  const withdrawn=await repo.searchSpokenExamples({query:'שלום'});
  assert.ok(withdrawn.examples.every(x=>!x.range && !x.videoId && !x.matches[0].clip));
  await f.sql('UPDATE published_corpus_edition_items SET public_read_allowed=0');
  assert.deepEqual((await repo.searchSpokenExamples({query:'שלום'})).examples,[]);
  await repo.searchSpokenExamples.prepare();
  assert.equal((await index.stats()).rowBytes,0);
});

test('very small budgets are hard limits and do not hide matches',async t=>{
  const f=await fixture();t.after(f.dispose);await f.insert(1);
  const {repo,index}=f.open({maxHotBytes:0,maxRowBytes:1});
  const result=await repo.searchSpokenExamples({query:'שלום'});
  assert.ok(result.examples.length>0);
  const a=await index.stats();
  assert.equal(a.rows,0);assert.equal(a.retained,0);
});

test('five concurrent cold openers share the on-disk schema rather than silently creating temporary copies',async t=>{
  const f=await fixture();t.after(f.dispose);
  for (let n=0;n<12;n++)await f.insert(n,publication(n,17));
  const readers=Array.from({length:5},()=>f.open());
  const results=await Promise.all(readers.map(x=>x.repo.searchSpokenExamples({query:'שלום'})));
  for(const result of results)assert.deepEqual(result,results[0]);
  const stats=await Promise.all(readers.map(x=>x.index.stats()));
  assert.equal(stats.reduce((sum,row)=>sum+row.builds,0),12);
});
