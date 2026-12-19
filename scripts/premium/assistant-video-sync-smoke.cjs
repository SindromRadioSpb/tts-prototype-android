
'use strict';
// Disposable server, synthetic material and browser. No external requests or real account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes, createHash } = require('node:crypto');
const { spawn } = require('node:child_process');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require('../smoke-server-env');
const { REQUIRED_CONSENT_VERSION } = require('../../db/learnerArtifactsRepo');
const root = path.resolve(__dirname,'../..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lp-assistant-video-smoke-'));
const secret = randomBytes(24).toString('hex');
const env = {...smokeServerEnv(dir,0), AUTH_BOOTSTRAP_SECRET:secret, TTS_ENABLED:'false'};
if(process.env.NODE_PATH) env.NODE_PATH=process.env.NODE_PATH;
const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
let browser,db,log='';
child.stderr.on('data',chunk=>{log=(log+chunk).slice(-3500);});
const run=(s,args)=>new Promise((resolve,reject)=>db.run(s,args,e=>e?reject(e):resolve()));
const video='AbcDef12345', url='https://www.youtube.com/watch?v='+video+'&t=1695s';
const sourceRows=[
  {he_plain:'שלום עולם',he_niqqud:'שָׁלוֹם עוֹלָם',translit:'shalom olam',translit_ru:'шалом олам',ru:'Привет, мир',en:'Hello, world'},
  {he_plain:'בוקר טוב',he_niqqud:'בֹּקֶר טוֹב',translit:'boker tov',translit_ru:'бокер тов',ru:'Доброе утро',en:'Good morning'}
];
const oldRows=[
  {he_plain:'ספר חדש',he_niqqud:'סֵפֶר חָדָשׁ',translit:'sefer khadash',translit_ru:'сефер хадаш',ru:'Новая книга',en:'A new book'},
  {he_plain:'יום נעים',he_niqqud:'יוֹם נָעִים',translit:'yom naim',translit_ru:'йом наим',ru:'Приятный день',en:'A pleasant day'}
];
const clockRows=[
  {timing:{start:1694.5,end:1695.4},words:[{word:'שלום',start:1694.5,end:1694.9},{word:'עולם',start:1694.9,end:1695.3}]},
  // Synthetic row-boundary review; the mismatched word layer must still be dropped.
  {timing:{start:1695.3,end:1696.3},audio_review:{row:true,words:false,note:'Synthetic fixture: row bounds reviewed; word timing deliberately untrusted'},words:[{word:'בוקר',start:1695.3,end:1695.7},{word:'רע',start:1695.7,end:1696.1}]}
];
async function main() {
  const base='http://127.0.0.1:'+await waitForSmokeServer(child,45000);
  await waitForSmokeHealth(base,{timeoutMs:65000});
  browser=await chromium.launch(process.env.LP_TEST_CHROME?{channel:'chrome',headless:true}:{headless:true});
  const context=await browser.newContext({locale:'ru-RU',serviceWorkers:'block'});
  await context.route('**/*',route=>route.request().url().startsWith(base+'/')?route.continue():route.abort());
  const login=await context.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
  assert.equal(login.status(),200); const user=await login.json();
  assert.ok(user.user?.id && user.csrf);
  assert.equal((await context.request.post(base+'/api/auth/consent',{headers:{'X-LP-CSRF':user.csrf},
    data:{key:'cloud_texts',granted:true,version:REQUIRED_CONSENT_VERSION}})).status(),200);
  db=new sqlite3.Database(path.join(dir,'app.db'));
  await run('PRAGMA busy_timeout=5000',[]);
  const token=randomBytes(24).toString('hex'), at=new Date().toISOString(), until=new Date(Date.now()+600000).toISOString();
  await run('INSERT INTO assistant_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES(?,?,?,?)',['fixture','Fixture','[]',at]);
  await run('INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES(?,?,?,?,?,?)',['fixture',user.user.id,'fixture','Fixture',at,'orders']);
  await run('INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,?,?)',[createHash('sha256').update(token).digest('hex'),'fixture',user.user.id,'access',until]);
  async function rpc(name,args) {
    const r=await fetch(base+'/mcp/assistant',{method:'POST',headers:{authorization:'Bearer '+token,
      accept:'application/json, text/event-stream','content-type':'application/json','mcp-protocol-version':'2025-11-25'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    assert.equal(r.status,200);
    const body=await r.text(), output=body.startsWith('event:')?body.split(/\r?\n/).filter(x=>x.startsWith('data:')).at(-1).slice(5):body;
    return JSON.parse(output).result.structuredContent;
  }
  const deliveredUrls=new Map();
  async function make(name,withVideo){
    const lesson=withVideo?sourceRows:oldRows;
    const opts={title:name,text:lesson.map(x=>x.he_plain).join('\n'), options:{context:false},
      ...(withVideo?{tags:['acceptance-fixture','keep me'],source:{kind:'youtube',url,offset_seconds:0}}:{})};
    const order=(await rpc('create_material',opts)).order;
    assert.ok(order?.order_id);
    const part=await rpc('submit_part',{order_id:order.order_id,row_from:0,row_to:1,rows:lesson.map((r,i)=>({...r,...(withVideo?clockRows[i]:{})}))});
    assert.equal(part.ok,true,JSON.stringify(part));
    const ready=await rpc('finish_order',{order_id:order.order_id});
    assert.equal(ready.status,'READY',JSON.stringify(ready));
    deliveredUrls.set(ready.text_key,ready.url);
    return ready.text_key;
  }
  const created=await make('Видео с MCP',true), old=await make('Текстовая карточка',false);
  assert.notEqual(old,created);
  const studio=await context.newPage();
  await studio.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await studio.waitForFunction(()=>window.ensureLocalDB && window.CloudSync && window.RowWordTiming && window.StudyVideoSourceUI);
  async function materialRows(page,key){
    return page.evaluate(async k=>{
      const ldb=await ensureLocalDB();
      const ids=await ldb.dbQuery('SELECT id FROM texts WHERE text_key=?',[k]);if(!ids.length)return null;
      const rows=await ldb.dbQuery('SELECT id FROM sentences WHERE text_id=? ORDER BY order_index',[ids[0].id]);
      return {id:ids[0].id, rows:rows.map(x=>x.id)};
    },key);
  }
  async function syncStudio(page){
    return page.evaluate(async()=>{
      const ldb=await ensureLocalDB();
      await ldb.setSyncState('slim_migrated','1');
      return CloudSync.syncArtifacts(ldb,await CloudSync.me(),{auto:true});
    });
  }
  assert.equal((await syncStudio(studio)).ok,true);
  assert.equal((await materialRows(studio,old)).rows.length,2);
  assert.equal((await materialRows(studio,created)).rows.length,2);
  const other=await browser.newContext({locale:'ru-RU',viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  let otherOnline=false;
  await other.route('**/*',route=>{
    const u=route.request().url();
    return u.startsWith(base+'/')&&(otherOnline||!u.startsWith(base+'/api/learner/'))?route.continue():route.abort();
  });
  const otherLogin=await other.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
  assert.equal(otherLogin.status(),200); assert.equal((await otherLogin.json()).user.id,user.user.id);
  const otherStudio=await other.newPage();
  await otherStudio.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await otherStudio.waitForFunction(()=>window.ensureLocalDB && window.CloudSync);
  const cached=await studio.evaluate(async key=>{
    const ldb=await ensureLocalDB(),row=(await ldb.dbQuery('SELECT id FROM texts WHERE text_key=?',[key]))[0];
    const bundle=await ldb.exportBundle({textIds:[row.id],slim:true});delete bundle.library;return bundle;
  },old);
  assert.equal(cached.texts[0].rows.length,2);
  const seeded=await otherStudio.evaluate(async bundle=>(await ensureLocalDB()).importBundle(bundle,{mode:'skip'}),cached);
  assert.equal(seeded.imported,1);
  const otherBefore=await materialRows(otherStudio,old);
  assert.equal(otherBefore.rows.length,2);
  await otherStudio.evaluate(async ({id,rows,key})=>{
    const ldb=await ensureLocalDB(), at=new Date().toISOString();
    await ldb.dbRun('INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES(?,?,?)',[id,1,at]);
    await ldb.dbRun("INSERT INTO bookmarks(id,text_id,text_key,sentence_id,order_index,note) VALUES('timing-smoke-mark',?,?,?,?,?)",[id,key,rows[1],1,'Unchanged bookmark']);
    await ldb.dbRun("INSERT INTO notes_v2(id,target_kind,target_id,text_id,body_json) VALUES('timing-smoke-note','sentence',?,?,?)",[rows[1],id,JSON.stringify({markdown:'Unchanged note'})]);
  },{...otherBefore,key:old});
  const outcome=await studio.evaluate(async ({created,old,video,url})=>{
    const ldb=await window.ensureLocalDB();
    async function card(key){
      const id=(await ldb.dbQuery('SELECT id FROM texts WHERE text_key=?',[key]))[0]?.id;
      if(!id) throw Error('Missing browser card');
      return StudyVideoSourceUI.context(id);
    }
    async function project(ctx){return PlaybackSource.playbackAudio(ctx.audio,ctx.rows,ctx.card,'youtube');}
    async function immutable(id){
      const sentences=await ldb.dbQuery('SELECT * FROM sentences WHERE text_id=? ORDER BY order_index',[id]);
      const progress=await ldb.dbQuery('SELECT * FROM text_progress WHERE text_id=?',[id]);
      const bookmarks=await ldb.dbQuery('SELECT * FROM bookmarks WHERE text_id=?',[id]);
      return {sentences,progress,bookmarks};
    }
    const fresh=await card(created), freshAudio=await project(fresh);
    const freshMeta=PlaybackSource.parseMeta(fresh.card.source_meta_json);
    const prior=await card(old), before=await immutable(prior.card.id);
    if(prior.rows.length!==2 || fresh.rows.length!==2) throw Error(JSON.stringify({phase:'rows after sync',prior:prior.rows.length,fresh:fresh.rows.length}));
    const oldMeta=PlaybackSource.parseMeta(prior.card.source_meta_json);
    const rep={schema:'linguistpro-personal-timing-v1',source:url,offset_seconds:0,lines:[
      {line:1,start:1694.5,end:1695.4,text:'ספר חדש',words:[{word:'ספר',start:1694.5,end:1694.9},{word:'חדש',start:1694.88,end:1695.3}]},
      {line:2,start:1695.3,end:1696.3,text:'יום נעים',words:[{word:'יום',start:1695.3,end:1695.7},{word:'רע',start:1695.7,end:1696.1}]}
    ]};
    const imported=RowWordTiming.importPersonalTiming({format:'json',raw:JSON.stringify(rep),videoId:video,rows:prior.rows});
    const proposed=await PlaybackSource.prepareAssistantTiming(prior.card,prior.rows,prior.audio,prior.record||null,video,imported,RowWordTiming);
    proposed.start_seconds=1695;
    const expected={sourceMeta:prior.card.source_meta_json??null,textKey:prior.card.text_key,
      rowKey:JSON.stringify(prior.rows.map(r=>[r.order_index,r.he_plain,r.he_niqqud])),record:prior.record||null};
    const repo=PlaybackSource.createRepository(ldb);
    await repo.saveAssistantTiming(prior.card.id,expected,proposed);
    const recovered=await card(old), recoveredAudio=await project(recovered);
    const unchanged=JSON.stringify(await immutable(prior.card.id))===JSON.stringify(before);
    let stale=false;
    try{await repo.saveAssistantTiming(prior.card.id,expected,proposed);}catch(e){stale=e.code==='PLAYBACK_SOURCE_STALE';}
    return {
      oldHadVideo:!!oldMeta.playback_source, unchanged, stale, id:recovered.card.id,
      fresh:freshAudio?.timing?.entries, freshStart:freshAudio?.playbackStartSeconds, freshWords:freshMeta.word_timing?.rows?.length, freshSource:fresh.card.source,
      recovered:recoveredAudio?.timing?.entries, recoveredStart:recoveredAudio?.playbackStartSeconds,
      recoveredWords:PlaybackSource.parseMeta(recovered.card.source_meta_json).word_timing?.rows?.length,
    };
  },{created,old,video,url});
  assert.ok(outcome.unchanged && outcome.stale);
  assert.equal(outcome.oldHadVideo,false);
  assert.equal(outcome.freshSource,url);
  assert.equal(outcome.freshStart,1695); assert.equal(outcome.recoveredStart,1695);
  assert.equal(outcome.freshWords,1); assert.equal(outcome.recoveredWords,1);
  assert.deepEqual(outcome.fresh,outcome.recovered);
  assert.equal(outcome.fresh.length,2);
  const push=await syncStudio(studio);
  assert.equal(push.ok,true); assert.deepEqual(push.failed,[]); assert.ok(push.uploaded>=1);
  otherOnline=true;
  const pull=await syncStudio(otherStudio);
  assert.equal(pull.ok,true); assert.deepEqual(pull.failed,[]); assert.equal(pull.mediaUpdated,1);
  const onOther=await otherStudio.evaluate(async key=>{
    const ldb=await ensureLocalDB();
    const id=(await ldb.dbQuery('SELECT id FROM texts WHERE text_key=?',[key]))[0].id;
    const ctx=await StudyVideoSourceUI.context(id);
    const projected=await PlaybackSource.playbackAudio(ctx.audio,ctx.rows,ctx.card,'youtube');
    const meta=PlaybackSource.parseMeta(ctx.card.source_meta_json);
    return {entries:projected?.timing?.entries,words:meta.word_timing?.rows?.length,start:projected?.playbackStartSeconds};
  },old);
  assert.deepEqual(onOther,{entries:outcome.recovered,words:1,start:1695});
  assert.deepEqual(await materialRows(otherStudio,old),otherBefore);
  assert.deepEqual(await otherStudio.evaluate(async id=>{
    const ldb=await ensureLocalDB();
    return {
      progress:(await ldb.dbQuery('SELECT last_row_idx FROM text_progress WHERE text_id=?',[id]))[0]?.last_row_idx,
      bookmark:(await ldb.dbQuery("SELECT sentence_id,note FROM bookmarks WHERE id='timing-smoke-mark'"))[0],
      note:(await ldb.dbQuery("SELECT target_id,body_json FROM notes_v2 WHERE id='timing-smoke-note'"))[0]
    };
  },otherBefore.id),{progress:1,bookmark:{sentence_id:otherBefore.rows[1],note:'Unchanged bookmark'},note:{target_id:otherBefore.rows[1],body_json:'{"markdown":"Unchanged note"}'}});
  // Real MCP preview/apply/undo against the isolated server, then canonical sync.
  async function snapshot(page){return page.evaluate(async key=>{
    const ldb=await ensureLocalDB(),t=(await ldb.dbQuery('SELECT * FROM texts WHERE text_key=?',[key]))[0];
    const out={id:t.id};
    for(const table of ['sentences','text_progress','bookmarks','notes_v2'])out[table]=await ldb.dbQuery('SELECT * FROM '+table+' WHERE text_id=?'+(table==='sentences'?' ORDER BY order_index':''),[t.id]);
    return out;
  },old);}
  const immutableBefore=await snapshot(otherStudio);
  // Use the exact connector link; transport still targets this disposable server.
  const lessonUrl=deliveredUrls.get(old);
  const progressPosition = rows => rows.map(({updated_at,...rest})=>rest);
  const beforeEdit=await rpc('read_video_lesson',{url:lessonUrl});assert.equal(beforeEdit.ok,true,JSON.stringify(beforeEdit));
  const edit={url:lessonUrl,expected_revision:beforeEdit.revision,expected_version:beforeEdit.version,source:{offset_seconds:0.25}};
  const preview=await rpc('preview_video_edit',edit);assert.equal(preview.ok,true,JSON.stringify(preview));
  assert.equal((await rpc('read_video_lesson',{url:lessonUrl})).revision,beforeEdit.revision);
  const applied=await rpc('apply_video_edit',{...edit,preview:preview.preview});assert.equal(applied.ok,true,JSON.stringify(applied));
  assert.equal(applied.revision,beforeEdit.revision+1);
  assert.equal((await rpc('apply_video_edit',{...edit,preview:preview.preview})).status,'already_applied');
  const mediaPull=await syncStudio(otherStudio);assert.equal(mediaPull.mediaUpdated,1,JSON.stringify(mediaPull));
  assert.deepEqual(await snapshot(otherStudio),immutableBefore);
  const undo={url:lessonUrl,expected_revision:applied.revision,expected_version:applied.version,action:'undo'};
  const undoPreview=await rpc('preview_video_edit',undo);assert.equal(undoPreview.ok,true,JSON.stringify(undoPreview));
  const undone=await rpc('apply_video_edit',{...undo,preview:undoPreview.preview});assert.equal(undone.ok,true,JSON.stringify(undone));
  assert.equal(undone.revision,applied.revision+1);
  assert.equal((await rpc('apply_video_edit',{...undo,preview:undoPreview.preview})).status,'already_applied');
  assert.equal((await syncStudio(otherStudio)).mediaUpdated,1);
  assert.deepEqual(await snapshot(otherStudio),immutableBefore);
  assert.deepEqual(await materialRows(otherStudio,old),otherBefore);
  // Existing-profile Hall must repaint while it is already showing the local copy.
  // Studio alone is insufficient: a media refresh did not replace readerRows.
  const existingHall=await other.newPage();
  await existingHall.goto(base+'/library.html?open='+encodeURIComponent(old)+'&nocloudauto=1',{waitUntil:'domcontentloaded'});
  const hallFirstRow=existingHall.locator('#roomReaderTable tbody tr[data-row-idx="0"]');
  await hallFirstRow.waitFor({state:'visible',timeout:30000});
  assert.match(await hallFirstRow.innerText(), /ספר חדש|סֵפֶר חָדָשׁ/);
  const textState=await rpc('read_video_lesson',{url:lessonUrl});
  const textEdit={url:lessonUrl,expected_revision:textState.revision,expected_version:textState.version,rows:[{
    order_index:0,timing:{start:1694.5,end:1695.4},words:[{word:'ספר',start:1694.5,end:1694.9},{word:'ישן',start:1694.9,end:1695.4}],
    content:{he_plain:'ספר ישן',he_niqqud:'סֵפֶר יָשָׁן',ru:'Старая книга',en:'An old book',translit:'sefer yashan',translit_ru:'сефер яшан',glosses:[{gloss:'книга'},{gloss:'старая'}]},
    audio_review:{row:true,words:true,note:'Synthetic browser test only, not listening evidence'}
  }]};
  const textPreview=await rpc('preview_video_edit',textEdit);assert.equal(textPreview.ok,true,JSON.stringify(textPreview));
  const textApplied=await rpc('apply_video_edit',{...textEdit,preview:textPreview.preview});assert.equal(textApplied.ok,true,JSON.stringify(textApplied));
  assert.equal((await rpc('apply_video_edit',{...textEdit,preview:textPreview.preview})).status,'already_applied');
  const progressBeforeSync=(await snapshot(otherStudio)).text_progress;
  const textPull=await existingHall.evaluate(async()=>CloudSync.syncArtifacts(window.__localDB,await CloudSync.me(),{auto:true}));
  assert.equal(textPull.mediaUpdated,1,JSON.stringify(textPull));
  assert.deepEqual(textPull.failed,[],JSON.stringify(textPull));
  await existingHall.waitForFunction(()=>document.querySelector('#roomReaderTable tbody tr[data-row-idx="0"]')?.textContent.includes('Старая книга'));
  assert.equal(await hallFirstRow.getAttribute('data-sentence-id'),otherBefore.rows[0]);
  assert.deepEqual(progressPosition((await snapshot(otherStudio)).text_progress),progressPosition(progressBeforeSync));
  await existingHall.reload({waitUntil:'domcontentloaded'});
  await existingHall.waitForFunction(()=>document.querySelector('#roomReaderTable tbody tr[data-row-idx="0"]')?.textContent.includes('Старая книга'));
  assert.equal(await hallFirstRow.getAttribute('data-sentence-id'),otherBefore.rows[0]);
  await existingHall.close();
  // The first test recovered a legacy lesson and uploaded it once, which makes
  // the wire shape equal to exportBundle. New connector lessons have not.
  const originalWire=await other.request.get(base+'/api/learner/artifacts/get?key='+encodeURIComponent(created));
  const freshText=(await originalWire.json()).payload.texts[0];
  assert.equal(freshText.level,'');assert.equal(freshText.topic,'');
  assert.equal(Object.hasOwn(freshText,'source_text'),false);assert.equal(Object.hasOwn(freshText,'is_pinned'),false);
  const freshBefore=await materialRows(otherStudio,created);
  assert.equal(freshBefore.rows.length,2);
  await otherStudio.evaluate(async ({id,rows,key})=>{
    const ldb=await window.ensureLocalDB(), at=new Date().toISOString();
    await ldb.dbRun('INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES(?,?,?)',[id,1,at]);
    await ldb.dbRun("INSERT INTO bookmarks(id,text_id,text_key,sentence_id,order_index,note) VALUES('wire-smoke-mark',?,?,?,?,?)",[id,key,rows[0],0,'Unchanged wire bookmark']);
    await ldb.dbRun("INSERT INTO notes_v2(id,target_kind,target_id,text_id,body_json) VALUES('wire-smoke-note','sentence',?,?,?)",[rows[0],id,JSON.stringify({markdown:'Unchanged wire note'})]);
  },{...freshBefore,key:created});
  async function freshLearnerState(){
    return otherStudio.evaluate(async id=>{
      const ldb=await window.ensureLocalDB(), out={};
      for(const table of ['text_progress','bookmarks','notes_v2'])out[table]=await ldb.dbQuery('SELECT * FROM '+table+' WHERE text_id=?',[id]);
      const t=(await ldb.dbQuery('SELECT title,source,tags_json,source_meta_json FROM texts WHERE id=?',[id]))[0];
      const meta=JSON.parse(t.source_meta_json);
      out.metadata={title:t.title,source:t.source,tags:t.tags_json,provider:meta.provider,assistant:meta.assistant};
      return out;
    },freshBefore.id);
  }
  const freshHall=await other.newPage();
  await freshHall.goto(base+'/library.html?my_text='+encodeURIComponent(freshBefore.id)+'&nocloudauto=1',{waitUntil:'domcontentloaded'});
  const freshFirst=freshHall.locator('#roomReaderTable tbody tr[data-row-idx="0"]');
  await freshFirst.waitFor({state:'visible',timeout:30000});
  const freshOriginalLearner=await freshLearnerState();
  const freshUrl=deliveredUrls.get(created), freshState=await rpc('read_video_lesson',{url:freshUrl});
  const sourceRow=sourceRows[0];
  const freshEdit={url:freshUrl,expected_revision:freshState.revision,expected_version:freshState.version,rows:[{
    order_index:0,timing:clockRows[0].timing, content:{...sourceRow,
      he_plain:sourceRow.he_plain+'…',he_niqqud:sourceRow.he_niqqud+'…',ru:sourceRow.ru+'…',glosses:[{gloss:'привет'},{gloss:'мир'}]}
  }]};
  const freshPreview=await rpc('preview_video_edit',freshEdit);assert.equal(freshPreview.ok,true,JSON.stringify(freshPreview));
  const freshApplied=await rpc('apply_video_edit',{...freshEdit,preview:freshPreview.preview});assert.equal(freshApplied.ok,true,JSON.stringify(freshApplied));
  const freshBeforeSync=await freshLearnerState();
  assert.deepEqual({...freshBeforeSync,text_progress:progressPosition(freshBeforeSync.text_progress)},
    {...freshOriginalLearner,text_progress:progressPosition(freshOriginalLearner.text_progress)});
  const projected=await freshHall.evaluate(async()=>CloudSync.syncArtifacts(window.__localDB,await CloudSync.me(),{auto:true}));
  assert.equal(projected.mediaUpdated,1,JSON.stringify(projected));
  assert.deepEqual(projected.failed,[],JSON.stringify(projected));
  await freshHall.waitForFunction(ru=>document.querySelector('#roomReaderTable tbody tr[data-row-idx="0"]')?.textContent.includes(ru),sourceRow.ru+'…');
  assert.equal(await freshFirst.getAttribute('data-sentence-id'),freshBefore.rows[0]);
  const updatedFreshLearner=await freshLearnerState();
  assert.deepEqual({...updatedFreshLearner,text_progress:progressPosition(updatedFreshLearner.text_progress)},
    {...freshBeforeSync,text_progress:progressPosition(freshBeforeSync.text_progress)});
  await freshHall.reload({waitUntil:'domcontentloaded'});
  await freshHall.waitForFunction(ru=>document.querySelector('#roomReaderTable tbody tr[data-row-idx="0"]')?.textContent.includes(ru),sourceRow.ru+'…');
  assert.equal(await freshFirst.getAttribute('data-sentence-id'),freshBefore.rows[0]);
  assert.deepEqual(await materialRows(otherStudio,created),freshBefore);
  const reopenedFreshLearner=await freshLearnerState();
  assert.deepEqual({...reopenedFreshLearner,text_progress:progressPosition(reopenedFreshLearner.text_progress)},
    {...freshBeforeSync,text_progress:progressPosition(freshBeforeSync.text_progress)});
  await freshHall.close();
  const edited=await snapshot(otherStudio);
  assert.deepEqual(progressPosition(edited.text_progress),progressPosition(immutableBefore.text_progress));
  for(const field of ['id','bookmarks','notes_v2'])assert.deepEqual(edited[field],immutableBefore[field]);
  assert.deepEqual(edited.sentences[1],immutableBefore.sentences[1]);
  assert.equal(edited.sentences[0].id,immutableBefore.sentences[0].id);assert.equal(edited.sentences[0].he_plain,'ספר ישן');
  await otherStudio.reload({waitUntil:'domcontentloaded'});
  await otherStudio.waitForFunction(()=>typeof ensureLocalDB==='function');
  assert.equal((await snapshot(otherStudio)).sentences[0].he_plain,'ספר ישן');
  const textUndo={url:lessonUrl,expected_revision:textApplied.revision,expected_version:textApplied.version,action:'undo'};
  const textUndoPreview=await rpc('preview_video_edit',textUndo);assert.equal(textUndoPreview.ok,true,JSON.stringify(textUndoPreview));
  assert.equal((await rpc('apply_video_edit',{...textUndo,preview:textUndoPreview.preview})).ok,true);
  assert.equal((await rpc('apply_video_edit',{...textUndo,preview:textUndoPreview.preview})).status,'already_applied');
  // Reload starts canonical background sync too. Either pull may own the update;
  // the exact persisted rows and learner data below are the acceptance criterion.
  const undoPull=await syncStudio(otherStudio);
  assert.equal(undoPull.ok,true,JSON.stringify(undoPull));
  assert.deepEqual(undoPull.failed,[],JSON.stringify(undoPull));
  const restored=await snapshot(otherStudio);
  assert.deepEqual({...restored,text_progress:progressPosition(restored.text_progress)},
    {...immutableBefore,text_progress:progressPosition(immutableBefore.text_progress)});
  assert.equal((await syncStudio(studio)).ok,true);
  const room=await context.newPage();
  await room.goto(base+'/library.html?open='+encodeURIComponent(old),{waitUntil:'domcontentloaded'});
  await room.locator('#roomMediaBar').waitFor({state:'visible',timeout:30000});
  await room.locator('button.smk-row-replay').first().waitFor({state:'visible',timeout:15000});
  await room.reload({waitUntil:'domcontentloaded'});
  await room.locator('button.smk-row-replay').first().waitFor({state:'visible',timeout:30000});
  console.log('PASS: MCP → sync → OPFS → Studio; same-ID timing recovery and MCP preview/apply/retry/undo → second browser, exact editorial/progress/bookmark/note preservation → Room reload. No external player traffic.');
}
main().catch(e=>{console.error(e,log);process.exitCode=1;}).finally(async()=>{
  if(browser)await browser.close();
  if(db)await new Promise(r=>db.close(()=>r()));
  child.kill();
});
