const test=require('node:test');
const assert=require('node:assert/strict');
const initSqlJs=require('sql.js');
const P=require('../public/js/playback-source');
const R=require('../public/js/row-word-timing');

const A='iG9CE55wbtY',B='M7lc1UVf-VE',KEY='assistant:ao_'+'1'.repeat(24);
const rows=[{order_index:0,he_plain:'שלום עולם',he_niqqud:'שָׁלוֹם עוֹלָם'},
  {order_index:1,he_plain:'בוקר טוב',he_niqqud:'בּוֹקֶר טוֹב'},
  {order_index:2,he_plain:'לילה טוב',he_niqqud:'לַיְלָה טוֹב'}];
const rowKey=xs=>JSON.stringify(xs.map(r=>[r.order_index,r.he_plain,r.he_niqqud]));
const e=(o,t,end)=>({o,t,end,end_o:o+1});
const meta={provider:'assistant',assistant:{order_id:KEY.slice(10),name:'Fixture'},other:{preserve:true}};

async function fixture(start=meta){
  const {Database}=await initSqlJs();const db=new Database();
  db.run(`CREATE TABLE texts(id TEXT PRIMARY KEY,text_key TEXT,is_archived INTEGER,source_meta_json TEXT,updated_at TEXT);
    CREATE TABLE sentences(id TEXT,text_id TEXT,order_index INTEGER,he_plain TEXT,he_niqqud TEXT,ru TEXT,progress INTEGER,
      translit TEXT,translit_ru TEXT,edit_meta_json TEXT,meta_json TEXT,translation_provider TEXT,translation_meta_json TEXT);
    CREATE TABLE reviews(text_id TEXT,score INTEGER);`);
  db.run("INSERT INTO texts VALUES ('aaa',?,0,?,'old')",[KEY,JSON.stringify(start)]);
  db.run("INSERT INTO texts VALUES ('bbb','public:1',0,'{}','old')");
  rows.forEach(r=>db.run("INSERT INTO sentences(text_id,order_index,he_plain,he_niqqud,ru,progress) VALUES ('aaa',?,?,?,'Перевод',4)",[r.order_index,r.he_plain,r.he_niqqud]));
  db.run("INSERT INTO reviews VALUES ('aaa',9)");
  const adapter={dbQuery:(sql,args=[])=>{const q=db.prepare(sql);try{q.bind(args);const r=[];while(q.step())r.push(q.getAsObject());return r;}finally{q.free();}},dbRun:(sql,args)=>db.run(sql,args)};
  const card=async id=>(await adapter.dbQuery('SELECT * FROM texts WHERE id=?',[id||'aaa']))[0];
  const expected=async()=>({textKey:KEY,sourceMeta:(await card()).source_meta_json,rowKey:rowKey(rows),record:null});
  return {db,adapter,card,expected,repo:P.createRepository(adapter)};
}

test('same assistant card: atomic apply, partial repair, rollback; no changes to rows or learner state',async()=>{
  const x=await fixture();const sentences=()=>x.adapter.dbQuery('SELECT * FROM sentences');
  const before=await sentences(), other=await x.card('bbb');
  const first=await P.prepareAssistantTiming(await x.card(),rows,null,null,A,{entries:[e(0,4,6),e(2,20,23)]},R);
  const binding=await x.repo.saveAssistantTiming('aaa',await x.expected(),{...first,start_seconds:32});
  let saved=JSON.parse((await x.card()).source_meta_json),audio=saved.source.audio;
  assert.equal(saved.assistant_video_timing.current.start_seconds,32);
  assert.equal(P.selected(binding).offset_ms,0);
  let view=await P.playbackAudio(audio,rows,await x.card());
  assert.equal(view.playbackStartSeconds,32);assert.deepEqual(view.timing.entries,[e(0,4,6),e(2,20,23)]);
  assert.equal(view.timing.entries.find(z=>z.o===1),undefined);
  const second=await P.prepareAssistantTiming(await x.card(),rows,audio,binding,A,{entries:[e(1,11,14)]},R);
  assert.deepEqual(second.entries,[e(0,4,6),e(1,11,14),e(2,20,23)]);
  await x.repo.saveAssistantTiming('aaa',await x.expected(),second);
  await x.repo.rollbackAssistantTiming('aaa',await x.expected());
  saved=JSON.parse((await x.card()).source_meta_json); audio=saved.source.audio;
  assert.equal(saved.playback_source.history.length,3);
  assert.deepEqual(audio.timing.entries,first.entries);
  assert.deepEqual(saved.other,meta.other);
  assert.deepEqual(await sentences(),before);assert.deepEqual(await x.adapter.dbQuery('SELECT * FROM reviews'),[{text_id:'aaa',score:9}]);
  assert.deepEqual(await x.card('bbb'),other);x.db.close();
});

test('overlapping word intervals survive import, preview, save and a fresh repository read',async()=>{
  const x=await fixture(), before=await x.adapter.dbQuery('SELECT * FROM sentences');
  const imported=R.importPersonalTiming({format:'json',videoId:A,rows,raw:JSON.stringify({
    schema:'linguistpro-personal-timing-v1',source:P.canonicalUrl(A),lines:[
      {line:1,text:rows[0].he_plain,start:7.74,end:10.62,words:[{word:'אחר',start:8,end:9}]},
      {line:2,text:rows[1].he_plain,start:11.76,end:13.42,words:[
        {word:'בוקר',start:11.76,end:12.5},{word:'טוב',start:12.48,end:13.42}]},
      {line:3,text:rows[2].he_plain,start:4616.57,end:4618.27,words:[
        {word:'לילה',start:4616.57,end:4617},{word:'טוב',start:4617,end:4618.27}]}
    ]})});
  assert.equal(imported.matchedRows,3);assert.equal(imported.matchedWords,4);
  assert.deepEqual(imported.wordFallbackRows,[1]);
  const proposal=await P.prepareAssistantTiming(await x.card(),rows,null,null,A,imported,R,0);
  await x.repo.saveAssistantTiming('aaa',await x.expected(),proposal);
  const fresh=P.createRepository(x.adapter), record=await fresh.read('aaa'), card=await x.card();
  const saved=JSON.parse(card.source_meta_json);
  assert.equal(saved.assistant_video_timing.playback_revision,record.revision);
  for(let reopen=0;reopen<2;reopen++) {
    const view=await P.playbackAudio(saved.source.audio,rows,card);
    assert.deepEqual(view.timing.entries,imported.entries);
    assert.equal(R.wordsFor(saved.word_timing,0,rows[0].he_niqqud.split(' ')),null);
    const words=R.wordsFor(saved.word_timing,1,rows[1].he_niqqud.split(' '));
    assert.deepEqual(words,[[11760,12500],[12480,13420]]);
    assert.equal(R.activeWord(words,12490),1);
  }
  assert.deepEqual(await x.adapter.dbQuery('SELECT * FROM sentences'),before);
  assert.deepEqual(await x.adapter.dbQuery('SELECT * FROM reviews'),[{text_id:'aaa',score:9}]);
  x.db.close();
});

test('preview and save both reject reversed word clocks and out-of-row times',async()=>{
  const x=await fixture(), card=await x.card(), snapshot=await x.expected();
  const base=R.buildVerifiedRow(0,rows[0].he_plain,rows[0].he_niqqud,[
    {w:'שלום',s:1000,e:2000},{w:'עולם',s:1800,e:2500}]);
  for(const w of [[0,100,-110,160],[0,100,-50,20],[0,100,0,200]]) {
    const imported={entries:[e(0,1,3)],wordLayer:{schema:R.SCHEMA,rows:[{...base,w}]}};
    await assert.rejects(P.prepareAssistantTiming(card,rows,null,null,A,imported,R),/ASSISTANT_VIDEO_WORDS_INVALID/);
    await assert.rejects(x.repo.saveAssistantTiming('aaa',snapshot,{video_id:A,entries:imported.entries,
      word_layer:imported.wordLayer,offset_ms:0,basis_sha256:await P.timingBasis({timing:{entries:imported.entries}},rows)}),/ASSISTANT_VIDEO_WORDS_INVALID/);
    assert.deepEqual(await x.card(),card);
  }
  x.db.close();
});

test('refuse wrong video, stale rows and a public assistant-like card; reject cross-row stretches',async()=>{
  const x=await fixture();const original=await x.card();const snapshot=await x.expected();
  const valid=await P.prepareAssistantTiming(original,rows,null,null,A,{entries:[e(0,4,6)]},R);
  await x.repo.saveAssistantTiming('aaa',snapshot,valid);
  const current=await x.card(), m=JSON.parse(current.source_meta_json), chosen=m.playback_source;
  await assert.rejects(P.prepareAssistantTiming(current,rows,m.source.audio,chosen,B,{entries:[e(0,4,6)]},R),/ASSISTANT_VIDEO_MISMATCH/);
  await assert.rejects(P.prepareAssistantTiming(current,rows,m.source.audio,chosen,A,{entries:[{o:0,t:4,end:6,end_o:2}]},R),/ASSISTANT_VIDEO_TIMING_INVALID/);
  await assert.rejects(x.repo.saveAssistantTiming('aaa',snapshot,valid),/PLAYBACK_SOURCE_STALE/);
  x.db.run("UPDATE sentences SET he_plain='אחר' WHERE text_id='aaa' AND order_index=0");
  const changed=rows.map((r,i)=>i===0?{...r,he_plain:'אחר'}:r);
  const broken=await P.playbackAudio(m.source.audio,changed,current);assert.equal(broken.timing,null);
  assert.equal((await P.playbackAudio(m.source.audio,rows,current)).timing.entries[0].t,4);
  await assert.rejects(x.repo.saveAssistantTiming('aaa',await x.expected(),valid),/ASSISTANT_VIDEO_ROWS_CHANGED/);
  await assert.rejects(x.repo.saveAssistantTiming('bbb',snapshot,valid),/ASSISTANT_VIDEO_READ_ONLY/);
  await assert.rejects(P.prepareAssistantTiming({...current,source_meta_json:JSON.stringify({...m,public_corpus:{id:'x'}})},rows,m.source.audio,chosen,A,{entries:[e(0,4,6)]},R),/ASSISTANT_VIDEO_READ_ONLY/);
  x.db.close();
});

test('opening cue is scoped to the selected video and never shifts row time', async()=>{
  assert.equal(P.parseStartSeconds('https://youtu.be/'+A+'?t=1m20s'),80);
  assert.equal(P.parseStartSeconds('https://youtu.be/'+A+'?t=5&start=7'),null);
  assert.equal(P.parseStartSeconds('https://youtu.be/'+A+'?start=-1'),null);
  const audio={video:{videoId:A},timing:{entries:[e(0,4,6)]}};
  const basis=await P.timingBasis(audio,rows);
  const record=P.append(null,{url:P.canonicalUrl(A),offset_ms:1000},{basis_sha256:basis});
  const m={...meta,assistant:{...meta.assistant,source:{video_id:A,start_seconds:90}},playback_source:record};
  const card={text_key:KEY,source_meta:m};
  let view=await P.playbackAudio(audio,rows,card);assert.equal(view.playbackStartSeconds,90);assert.equal(view.timing.entries[0].t,5);
  view=await P.playbackAudio(audio,rows,{...card,source_meta:{...m,assistant:{...m.assistant,source:{video_id:B,start_seconds:90}}}});
  assert.equal(view.playbackStartSeconds,undefined);
});

test('overlapping rows, nonzero offsets and partial updates keep the same unshifted source clock', async()=>{
  const x=await fixture();
  const first=await P.prepareAssistantTiming(await x.card(),rows,null,null,A,{entries:[e(0,1,4),e(2,3.2,5)]},R,500);
  const record=await x.repo.saveAssistantTiming('aaa',await x.expected(),first);
  const card=await x.card(), audio=JSON.parse(card.source_meta_json).source.audio;
  const partial={entries:[e(1,2,4.5)]};
  await assert.rejects(P.prepareAssistantTiming(card,rows,audio,record,A,partial,R,3000),/ASSISTANT_VIDEO_OFFSET_MISMATCH/);
  const merged=await P.prepareAssistantTiming(card,rows,audio,record,A,partial,R);
  assert.equal(merged.offset_ms,500);
  assert.deepEqual(merged.entries,[e(0,1,4),e(1,2,4.5),e(2,3.2,5)]);
  await x.repo.saveAssistantTiming('aaa',await x.expected(),merged);
  const done=await x.card(), m=JSON.parse(done.source_meta_json);
  const view=await P.playbackAudio(m.source.audio,rows,done);
  assert.deepEqual(view.timing.entries,[e(0,1.5,4.5),e(1,2.5,5),e(2,3.7,5.5)]);
  assert.equal(m.source.audio.timing.entries[0].t,1);
  const wrong=P.append(m.playback_source,{url:P.canonicalUrl(B),offset_ms:500},{basis_sha256:merged.basis_sha256});
  const tampered=await P.playbackAudio(m.source.audio,rows,{...done,source_meta_json:JSON.stringify({...m,playback_source:wrong})});
  assert.equal(tampered.timing,null);assert.equal(tampered.video.videoId,B);
  x.db.close();
});

test('metadata-only cloud install keeps the second device IDs, study state and existing notes',async()=>{
  const a=await fixture(), b=await fixture();
  const initial='2026-12-01T12:00:00.000Z';
  b.db.run("UPDATE texts SET id='device-b',updated_at=? WHERE id='aaa'",[initial]);
  b.db.run("UPDATE reviews SET text_id='device-b',score=10 WHERE text_id='aaa'");
  b.db.run("UPDATE sentences SET text_id='device-b',progress=5 WHERE text_id='aaa'");
  const localRows=()=>b.adapter.dbQuery("SELECT * FROM sentences WHERE text_id='device-b' ORDER BY order_index");
  const card=await a.card(), change=await P.prepareAssistantTiming(card,rows,null,null,A,{entries:[e(0,1,4),e(2,3.2,5)]},R,500);
  await a.repo.saveAssistantTiming('aaa',await a.expected(),change);
  const newCard=await a.card();
  const portable=(text,scope)=>({text_id:text.id,text_key:text.text_key,title:'A',tags:['Nondefault'],
    ...(scope==='B'?{level:null,topic:null,source_text:'',is_pinned:0}:{level:'',topic:''}),
    source_meta:JSON.parse(text.source_meta_json),updated_at:text.updated_at,is_archived:!!text.is_archived,
    rows:rows.map((r,i)=>({row_id:scope+i,order_index:i,hebrew_plain:r.he_plain,hebrew_niqqud:r.he_niqqud,russian:'Перевод',
      translit:'',translit_ru:'',note:scope==='B'?'My local note':null,
      ...(scope==='B'?{niqqud_authority:'ASSERTED',edit_meta:{_studio_source:{schema:'studio-row-source-v1',source_segment_id:null,source_line_index:0,sentence_index:0}},
        source_line_index:0,sentence_index:0}:{source_line_index:null,sentence_index:null})})),progress:{last_row_idx:scope==='B'?2:0}});
  const incoming={texts:[portable(newCard,'A')]};
  const before=await localRows(), head=await b.card('device-b');
  b.adapter.exportBundle=async()=>({texts:[portable(await b.card('device-b'),'B')]});
  assert.equal(await P.applySyncedAssistantTiming(b.adapter,head,incoming,newCard.updated_at),'applied');
  const updated=await b.card('device-b');
  assert.equal(updated.id,'device-b');assert.equal(updated.updated_at,newCard.updated_at);
  assert.deepEqual(await localRows(),before);
  assert.deepEqual(await b.adapter.dbQuery('SELECT * FROM reviews'),[{text_id:'device-b',score:10}]);
  const installed=JSON.parse(updated.source_meta_json);
  assert.deepEqual(installed.source.audio.timing.entries,change.entries);
  assert.deepEqual(installed.other,{preserve:true});
  const unrelated={texts:[{...incoming.texts[0],tags:['Real change']}]};
  let refusal;
  assert.equal(await P.applySyncedAssistantTiming(b.adapter,updated,unrelated,'2099-01-01T00:00:00.000Z',code=>{refusal=code;}),'stale');
  assert.equal(refusal,'ASSISTANT_VIDEO_EDITORIAL_HISTORY_GAP');
  assert.deepEqual(await localRows(),before);

  const oldWithNewTimestamp={texts:[{...incoming.texts[0],source_meta:meta}]};
  assert.equal(await P.applySyncedAssistantTiming(b.adapter,updated,oldWithNewTimestamp,'2099-01-01T00:00:00.000Z'),'stale');
  const genuine=JSON.parse(JSON.stringify(incoming));genuine.texts[0].rows[0].russian='Исправленный перевод';
  assert.equal(await P.applySyncedAssistantTiming(b.adapter,updated,genuine,'2099-01-01T00:00:00.000Z'),'stale');
  const actualProvenance=JSON.parse(JSON.stringify(incoming));actualProvenance.texts[0].rows[0].edit_meta={_studio_source:{
    schema:'studio-row-source-v1',source_segment_id:'provider-line-1',source_line_index:0,sentence_index:0}};
  actualProvenance.texts[0].rows[0].source_segment_id='provider-line-1';
  assert.equal(await P.applySyncedAssistantTiming(b.adapter,updated,actualProvenance,'2099-01-01T00:00:00.000Z'),'stale');
  b.adapter.exportBundle=async()=>{
    const bundle={texts:[portable(await b.card('device-b'),'B')]};
    b.db.run("UPDATE sentences SET ru='Concurrent change' WHERE text_id='device-b' AND order_index=2");return bundle;
  };
  assert.equal(await P.applySyncedAssistantTiming(b.adapter,updated,incoming,'2099-01-01T00:00:00.000Z'),'stale');
  assert.equal((await localRows())[2].ru,'Concurrent change');
  assert.equal((await b.card('device-b')).updated_at,newCard.updated_at);
  a.db.close();b.db.close();
});
