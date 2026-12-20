'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const path=require('node:path');
const {DatabaseSync}=require('node:sqlite');
const {fixture,publication}=require('./helpers/publicSearchFixture.cjs');
const {rowGlossKey}=require('../publication/glossRowKey');
const Timing=require('../public/js/row-word-timing');
const Keys=require('../db/spokenWordKeys');
const {explore}=require('../db/spokenWordExplorer');
const {createParadigmLookup}=require('../db/spokenParadigms');

function textFor(n,data){
  const text=publication(n,data.length);
  text.rows=data.map(([plain,he,ru],i)=>({order_index:i,hebrew_plain:plain,hebrew_niqqud:he,russian:ru}));
  text.source_meta.word_timing.rows=text.rows.map((r,i)=>Timing.buildVerifiedRow(i,r.hebrew_plain,r.hebrew_niqqud,
    r.hebrew_plain.split(' ').map((w,k)=>({w,s:2000*i+320*k,e:2000*i+320*k+280}))));
  text.word_gloss_ai_layer.rows=text.rows.map((r,i)=>({
    order_index:i,key:rowGlossKey(r),glosses:data[i][3].map(gloss=>({gloss}))}));
  return text;
}
async function setup(t) {
  const f=await fixture();t.after(f.dispose);
  const first=[
    ['הוא סיפר סיפור','הוּא סִפֵּר סִפּוּר','Он рассказал историю',['он','рассказал','историю']],
    ['ספר חדש','סֵפֶר חָדָשׁ','Новая книга',['книга','новая']],
    ['יש ספרים','יֵשׁ סְפָרִים','Тут есть книги',['есть','книги']],
    ['ספר ספר','סֵפֶר סִפֵּר','Встречаются оба чтения',['книга','рассказал']],
    ['ספר','ספר','Без огласовок',['неоднозначно']]
  ];
  await f.insert(0,textFor(0,first));
  await f.insert(1,textFor(1,[['זה ספר','זֶה סֵפֶר','Вот она',['это','книга']]]));
  const {index,repo}=f.open();
  return {...f,search:repo.searchSpokenExamples,index};
}
test('readings are distinct within one line and an exact reading must be attested, including matres and reordered marks',async t=>{
  const {search,original}=await setup(t);
  const forms=await explore(search,{query:'ספר'});
  assert.equal(forms.readings.length,2);
  const book=forms.readings.find(r=>r.reading==='סֵפֶר'.normalize('NFC'));
  assert.deepEqual([book.lines,book.sources],[3,2]);
  assert.equal((await search({query:'ספר'})).total,5);
  const verb=await search({query:'ספר',reading:'סִפֵּר'});
  assert.equal(verb.total,2);assert.equal(verb.query,'ספר');
  assert.deepEqual(verb.examples.map(x=>x.matches.length),[1,1]);
  const together=verb.examples.find(e=>e.line===4);
  assert.equal(together.matches[0].start,'סֵפֶר '.length);
  assert.equal(together.matches[0].meaning,'рассказал');
  const selected=await search({query:'ספר',reading:'סֵפֶר',focus:together.id,limit:1});
  assert.equal(selected.examples[0].id,together.id);
  assert.equal(selected.examples[0].matches[0].start,0);
  assert.deepEqual((await search({query:'ספר',reading:'סַפָּר'})).examples,[]);
  assert.equal((await search({query:'סיפר',reading:'סִפֵּר'})).total,1);
  for (const input of [{query:'ספר',reading:'שָׁלוֹם'},{query:'ספר',reading:'ספר'},
      {query:'ספר',reading:'סֵפֶר',prefixes:true},{query:'ספר',reading:['סֵפֶר']},{query:'book'},{query:'книга',reading:'סֵפֶר'}]){
    assert.equal((await search(input)).ok,false);
  }
  assert.deepEqual(await original.searchSpokenExamples({query:'ספר',reading:'סִפֵּר'}),verb);
  assert.deepEqual(await explore(original.searchSpokenExamples,{query:'ספר'}),forms);
});
test('Russian results prioritize linked glosses, never deduce a clip from row translation or a rejected reading',async t=>{
  const f=await setup(t);
  const fake=textFor(2,[
    ['עבודה','עֲבוֹדָה','Книга о работе',['книга']],
    ['אור','אוֹר','Где-то есть книга',['книга']],
    ['ים','יָם','На пляже',['книга']],
    ['מכתב','מִכְתָּב','В переводе слово книга',['это книга']],
  ]);
  fake.word_gloss_ai_layer.rows[0].glosses[0].wrong_hint=true;
  fake.word_gloss_ai_layer.rows[1].key='stale';
  fake.word_gloss_ai_layer.rows[2].mwe=[{from:0,to:0}];
  await f.insert(2,fake);
  const r=await f.search({query:'КНИГА'});
  assert.equal(r.total,6);
  assert.equal(r.examples.slice(0,3).filter(e=>e.matches.length===1).length,3);
  assert.equal(r.examples.find(e=>e.ru==='Вот она').matches[0].meaning,'книга');
  for (const row of r.examples.filter(e=>e.ref.workId==='work-2'))assert.deepEqual(row.matches,[]);
  assert.equal(r.examples.find(e=>e.ru==='На пляже'),undefined);
  assert.ok(r.examples.some(e=>e.matches[0]?.clip));
  assert.deepEqual(await f.original.searchSpokenExamples({query:'книга'}),r);
  await f.sql('UPDATE published_corpus_edition_items SET public_stream_allowed=0');
  assert.ok((await f.search({query:'книга'})).examples.every(e=>!e.videoId&&!e.matches.some(m=>m.clip)));
});
test('the bundled Hebrew dictionary supplies labels and related forms only when these forms occur in permitted public material',async t=>{
  const f=await setup(t);
  const lookup=createParadigmLookup();t.after(()=>lookup.close());
  const result=await explore(f.search,{query:'ספר',expand:true},lookup);
  const book=result.families.find(c=>c.meaning==='книга');
  assert.ok(book);assert.ok(book.variants.some(item=>item.reading==='סְפָרִים'));
  assert.ok(result.families.some(c=>c.meaning.includes('рассказывать')));
  assert.ok(!JSON.stringify(result).includes('парикмахер'));
  for (const r of result.families.flatMap(x=>x.variants)){
    assert.equal((await f.search({query:r.form,reading:r.reading})).total,r.lines);
  }
  const moved=await explore(f.search,{query:'ספר',expand:true},async readings=>{
    await f.sql('UPDATE published_corpus_edition_items SET public_read_allowed=0');
    return lookup(readings);
  });
  assert.deepEqual(moved.readings,[]);assert.deepEqual(moved.families,[]);
  assert.equal((await explore(f.search,{query:'книга'})).ok,false);
});
test('after an upgrade, old snapshots backfill only missing layers and the next process reads zero bodies',async t=>{
  const f=await setup(t);await f.search.prepare();await f.stop(f.index);
  const db=new DatabaseSync(path.join(f.dir,'derived','public-search','public-search-v1.sqlite'));
  db.exec("DELETE FROM terms WHERE term GLOB 'V*' OR term GLOB 'G*';DROP TABLE lexical;");
  db.close();
  const next=f.open();await next.repo.searchSpokenExamples.prepare();
  assert.equal((await next.index.stats()).builds,2);
  const r=await next.repo.searchSpokenExamples({query:'ספר',reading:'סֵפֶר'});
  assert.equal(r.total,3);
  await f.stop(next.index);const last=f.open();
  await last.repo.searchSpokenExamples.prepare();
  assert.equal((await last.index.stats()).reads,0);
  assert.equal((await last.repo.searchSpokenExamples({query:'книга'})).total,3);
});
test('do not index a Russian phrase as a translation of one isolated token',()=>{
  assert.deepEqual(Keys.glosses('это мир'),[]);
  assert.deepEqual(Keys.glosses('КНИГА; учебник'),['книга','учебник']);
  assert.deepEqual(Keys.glosses('быстро; במהירות האפשרית — как можно скорее'),['быстро']);
});

test('a row-bound expression has its own boundaries, never one word’s gloss or a playback grant',async t=>{
  const f=await fixture();t.after(f.dispose);
  const he='זֶה בֵּית סֵפֶר חָדָשׁ';
  const span={from:1,to:2,gloss:'школа'};
  const list=[[span],[{...span,uncertain:true}],[{...span,wrong_hint:true}],[{...span,to:20}],
    [span,{from:2,to:3,gloss:'пересечение'}],[{...span,from:2}],[span]];
  const raw=textFor(0,list.map(()=>['זה בית ספר חדש',he,'Это новое учебное заведение',['это','дом','книга','новое']]));
  raw.word_gloss_ai_layer.rows.forEach((row,i)=>{row.mwe=list[i];});
  raw.word_gloss_ai_layer.rows.at(-1).key='other';
  await f.insert(0,raw);
  const {repo}=f.open(), opts={query:'ספר'};
  const found=await repo.searchSpokenExamples(opts);
  const subset=found.examples.filter(x=>x.matches[0].expression);
  assert.equal(subset.length,1);
  const word=subset[0].matches[0],spanResult=word.expression;
  assert.equal(word.meaning,null);assert.deepEqual(word.clip,[640,920]);
  assert.equal(subset[0].he.slice(spanResult.start,spanResult.end),'בֵּית סֵפֶר');
  assert.equal(spanResult.meaning,'школа');
  assert.equal(spanResult.plain,'בית ספר');
  assert.deepEqual(spanResult.clip,[320,920]);
  assert.equal((await repo.searchSpokenExamples({query:'школа'})).total,0);
  assert.deepEqual(await f.original.searchSpokenExamples(opts),found);
  await f.sql('UPDATE published_corpus_edition_items SET public_stream_allowed=0');
  const next=await repo.searchSpokenExamples(opts);
  const m=next.examples.find(e=>e.line===1).matches[0];
  assert.equal(m.expression.clip,null);assert.equal(m.clip,null);
  await f.sql('UPDATE published_corpus_edition_items SET public_read_allowed=0');
  assert.equal((await repo.searchSpokenExamples(opts)).total,0);
});
