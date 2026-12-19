'use strict';
// No operator credentials, user data, remote traffic or production changes. Real app, MCP and Chromium OPFS.
const assert = require('node:assert/strict');
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {randomBytes,createHash} = require('node:crypto');
const sqlite3 = require('sqlite3');
const {chromium} = require('playwright');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth} = require('../smoke-server-env');
const {REQUIRED_CONSENT_VERSION} = require('../../db/learnerArtifactsRepo');
const root=path.resolve(__dirname,'../..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-catalog-mcp-'));
const secret=randomBytes(24).toString('hex');
const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env:{...smokeServerEnv(dir,0),AUTH_BOOTSTRAP_SECRET:secret,TTS_ENABLED:'false'},
  stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
const sql = (db,method,s,args=[])=>new Promise((yes,no)=>db[method](s,args,function(e,r){if(e)no(e);else yes(method==='run'?this:r);}));
let browser, db, serverLog='';
child.stderr.on('data',d=>{serverLog=(serverLog+d).slice(-6000);});
const issue={publication:'כתב עת כוכב',issue:'7',year:2025};
function text(title,key,meta,topic='') {
  return {text_key:key,title,topic,source_meta:meta,source_text:'שלום',tags:[],created_at:'2026-10-01T00:00:00Z',updated_at:'2026-10-01T00:00:00Z',
    rows:[{order_index:0,he_plain:'שלום',he_niqqud:'שָׁלוֹם',russian:'Привет',translit:'shalom'}]};
}
async function snapshot() {
  const ldb=await window.ensureLocalDB();
  const tables=['texts','sentences','text_progress','notes_v2','bookmarks','srs_cards','review_log'];
  const rows={};
  for(const name of tables) rows[name]=await ldb.dbQuery('SELECT * FROM '+name+(name==='text_progress'?' ORDER BY text_id':' ORDER BY id'));
  return rows;
}
async function sync() {
  const ldb=await window.ensureLocalDB();
  return CloudSync.syncArtifacts(ldb,await CloudSync.me(),{auto:true});
}
async function catalogVisible(page, publication, issueName, expected) {
  await page.locator('#v3LibraryModal').waitFor({state:'hidden'});
  await page.locator('#v3OnboardingModal[data-open="1"] [data-onb-go="studio"]').click({timeout:2500}).catch(()=>{});
  await page.getByRole('button',{name:'Мои материалы',exact:true}).first().click();
  await page.locator('#scViews [data-view=issues]').click();
  await page.locator('#scGroup .sc-groups button').filter({hasText:publication}).click();
  await page.locator('#scGroup .sc-groups button').filter({hasText:issueName}).click();
  assert.deepEqual(await page.locator('.sc-title').allTextContents(),expected);
}
async function main() {
  const base='http://127.0.0.1:'+await waitForSmokeServer(child,40000);
  await waitForSmokeHealth(base,{timeoutMs:65000});
  browser=await chromium.launch({headless:true});
  const context=await browser.newContext({locale:'ru-RU',serviceWorkers:'block'});
  const context2=await browser.newContext({locale:'ru-RU',viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  for(const c of [context,context2]) await c.route('**/*',r=>r.request().url().startsWith(base+'/')?r.continue():r.abort());
  const login=async c=>{
    const r=await c.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
    assert.equal(r.status(),200);
    return r.json();
  };
  const u=await login(context);
  assert.ok(u.user?.id && u.csrf);
  const grant=await context.request.post(base+'/api/auth/consent',{headers:{'X-LP-CSRF':u.csrf},
    data:{key:'cloud_texts',granted:true,version:REQUIRED_CONSENT_VERSION}});
  assert.equal(grant.status(),200);

  db=new sqlite3.Database(path.join(dir,'app.db'));
  await sql(db,'run','PRAGMA busy_timeout=5000');
  // The fixture creates a synthetic live orders-scope connection instead of going to an external OAuth client.
  const testToken=randomBytes(24).toString('hex'), ts=new Date().toISOString(), until=new Date(Date.now()+360000).toISOString();
  await sql(db,'run','INSERT INTO assistant_oauth_clients(client_id,client_name,redirect_uris_json,created_at) VALUES(?,?,?,?)',
    ['fixture','Fixture','[]',ts]);
  await sql(db,'run','INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES(?,?,?,?,?,?)',
    ['fixture',u.user.id,'fixture','Fixture',ts,'orders']);
  await sql(db,'run','INSERT INTO assistant_tokens(token_sha256,connection_id,user_id,kind,expires_at) VALUES(?,?,?,?,?)',
    [createHash('sha256').update(testToken).digest('hex'),'fixture',u.user.id,'access',until]);

  const rpc=async (name,args)=>{
    const r=await fetch(base+'/mcp/assistant',{method:'POST',headers:{authorization:'Bearer '+testToken,
      accept:'application/json, text/event-stream','content-type':'application/json','mcp-protocol-version':'2025-11-25'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    assert.equal(r.status,200);
    const data=await r.text(), message=data.startsWith('event:') ? data.split(/\r?\n/).filter(x=>x.startsWith('data:')).at(-1).slice(5) : data;
    const rpc=JSON.parse(message);
    assert.ok(rpc.result?.structuredContent,JSON.stringify(rpc));
    return rpc.result.structuredContent;
  };
  const make=async (title,he,pos)=>{
    const input={title,text:he,catalog:{...issue,author:'שירי נבון',pages:'9–13',genre:'סיפור',position:pos,batch_id:'issue-7-test'}};
    const r=await rpc('create_material',input);
    assert.ok(r.order?.order_id,JSON.stringify(r));
    const order_id=r.order.order_id;
    assert.equal((await rpc('submit_part',{order_id,row_from:0,row_to:0,rows:[{he_plain:he,he_niqqud:he,translit:'x',translit_ru:'х',ru:'Привет',en:'Hello'}]})).ok,true);
    const ready=await rpc('finish_order',{order_id});
    assert.equal(ready.status,'READY');
    assert.equal((await rpc('create_material',input)).text_key,ready.text_key);
    return ready.text_key;
  };
  const a=await make('Третий рассказ','שלום',3), b=await make('Десятый рассказ','בוקר טוב',10);
  await sql(db,'run',"INSERT INTO learner_artifacts(user_id,kind,artifact_key,updated_at,payload_json) VALUES(?,'text_bundle',?,?,?)",
    [u.user.id,'old:legacy','2026-10-01T00:00:00Z',JSON.stringify({texts:[text('Старый рассказ','old:legacy',{},'Исходная тема')]})]);

  const studio=await context.newPage();
  await studio.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await studio.waitForFunction(()=>window.ensureLocalDB&&window.CloudSync);
  const init=await studio.evaluate(sync);
  assert.equal(init.ok,true);
  await studio.evaluate(async key=>{
    const ldb=await window.ensureLocalDB();
    const row=(await ldb.dbQuery('SELECT t.id,s.id sid FROM texts t JOIN sentences s ON t.id=s.text_id WHERE t.text_key=?',[key]))[0];
    await ldb.dbRun('INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES(?,0,?)',[row.id,'2026-12-01T00:00:00Z']);
    await ldb.dbRun("INSERT INTO bookmarks(id,text_id,text_key,sentence_id,order_index,note) VALUES('mark',?,?,?,0,'Сохранить')",[row.id,key,row.sid]);
    await ldb.dbRun("INSERT INTO notes_v2(id,target_kind,target_id,text_id,body_json) VALUES('note','sentence',?,?,?)",[row.sid,row.id,JSON.stringify({markdown:'Живая заметка'})]);
    await ldb.dbRun("INSERT INTO srs_cards(id,entity_type,entity_id,template_id,source_sentence_id,state,reps,interval_days) VALUES('card','sentence',?,'tpl_ru_to_he',?,'review',4,8)",[row.sid,row.sid]);
    await ldb.dbRun("INSERT INTO review_log(id,item_key,source,reviewed_at,grade) VALUES('study-review','card','studio','2026-12-01T00:00:00Z',4)");
  },a);
  // Real same-profile browser lock: an unrelated tab with the import gate must hold
  // the bulk export snapshot until it leaves, without modifying the visible relation.
  const interleaveTab=await context.newPage();
  await interleaveTab.goto(base+'/assistant.html',{waitUntil:'domcontentloaded'});
  await interleaveTab.evaluate(() => {
    navigator.locks.request('linguistpro-artifact-db', async () => {
      await new Promise(resolve => { window.releaseImportGate=resolve; });
    });
  });
  await interleaveTab.waitForFunction(() => !!window.releaseImportGate);
  const capture=studio.evaluate(async key=>{
    const ldb=await window.ensureLocalDB();
    const [row]=await ldb.dbQuery('SELECT id,updated_at FROM texts WHERE text_key=?',[key]);
    const snap=await ldb.exportTextArtifactSnapshot(row.id,row.updated_at,true);
    const delayed=await ldb.importBundle(snap,{mode:'replace', expectedVersion:{id:row.id,updated_at:'stale'}});
    const [after]=await ldb.dbQuery('SELECT id,updated_at FROM texts WHERE text_key=?',[key]);
    return {rows:snap.texts[0].rows.length, declined:(await ldb.exportTextArtifactSnapshot(row.id,'stale',true))===null,
      conflicted:delayed.conflicts===1 && delayed.imported===0, unchanged:after.id===row.id && after.updated_at===row.updated_at};
  },a);
  await interleaveTab.waitForFunction(async () => (await navigator.locks.query()).pending.some(x=>x.name==='linguistpro-artifact-db'));
  await interleaveTab.evaluate(() => window.releaseImportGate());
  assert.deepEqual(await capture,{rows:1,declined:true,conflicted:true,unchanged:true});
  await interleaveTab.close();
  const before=await studio.evaluate(snapshot);
  const item=before.texts.find(t=>t.text_key===a), meta=JSON.parse(item.source_meta_json);
  assert.deepEqual(meta.bibliography,{...issue,author:'שירי נבון',genre:'סיפור',pages:'9–13',position:3});
  assert.equal(meta.intake.batch,'issue-7-test');
  await catalogVisible(studio,issue.publication,'№ 7 · 2025',['Третий рассказ','Десятый рассказ']);
  console.log('Studio renders the two delivered works in TOC order');
  const draft=await rpc('preview_personal_catalog',{selector:{keys:[a,b],issue,batch_id:'issue-7-test'},set:{topic:['Литература','Утопия'],add_collection:'Тестовая пачка'}});
  assert.equal(draft.status,'awaiting_confirmation');
  assert.equal(draft.count,2);
  assert.equal(draft.entries,undefined); // Exact titles/values are not exported by the connector.
  assert.deepEqual(draft.changed_fields,['catalog_path','collections']);
  const bad=await context.request.post(base+'/api/me/assistant/catalog/'+draft.plan_id+'/commit',{data:{}});
  assert.equal(bad.status(),403);
  assert.equal((await rpc('personal_catalog_status',{plan_id:draft.plan_id})).status,'awaiting_confirmation');

  const approve=await context.newPage();
  const link=new URL(draft.confirmation_url);
  assert.equal(link.pathname,'/assistant.html');
  assert.equal(link.searchParams.get('catalog_plan'),draft.plan_id);
  await login(context2);
  const mobilePreview=await context2.newPage();
  await mobilePreview.goto(base+link.pathname+link.search,{waitUntil:'domcontentloaded'});
  await mobilePreview.locator('#apCatalogApply').waitFor();
  assert.equal(await mobilePreview.evaluate(()=>document.documentElement.scrollWidth-innerWidth),0);
  assert.match(await mobilePreview.locator('#apCatalogState').innerText(),/Материалов: 2/);

  await approve.goto(base+link.pathname+link.search,{waitUntil:'domcontentloaded'});
  await approve.locator('#apCatalogApply').waitFor();
  assert.equal(await approve.locator('#apCatalogList > li').count(),2);
  assert.match(await approve.locator('#apCatalogState').innerText(),/Ни один материал ещё не изменён/);
  assert.deepEqual(await studio.evaluate(snapshot),before);
  await approve.locator('#apCatalogApply').click();
  await approve.locator('#apCatalogStudio').waitFor();
  assert.equal((await rpc('personal_catalog_status',{plan_id:draft.plan_id})).status,'committed');
  const syncResponse=approve.waitForResponse(r=>r.url().includes('/api/me/assistant/catalog/commits?'));
  await approve.locator('#apCatalogStudio').click();
  await syncResponse;
  await approve.waitForFunction(()=>document.body.innerText.includes('Раскладка синхронизирована'));
  await approve.close();
  const after=await studio.evaluate(snapshot);
  const expected=structuredClone(before);
  for(const row of expected.texts.filter(t=>[a,b].includes(t.text_key))) {
    const source=JSON.parse(row.source_meta_json);
    source.catalog_path=['Литература','Утопия']; source.collections=['Тестовая пачка']; source._assistant_catalog_seq=1;
    row.source_meta_json=JSON.stringify(source);
  }
  assert.deepEqual(after,expected);
  const replay=await studio.evaluate(async ()=>CloudSync.syncCatalogOnly(await ensureLocalDB(),await CloudSync.me()));
  assert.equal(replay.catalog.applied,0);
  await studio.reload({waitUntil:'domcontentloaded'});
  await studio.waitForFunction(()=>window.ensureLocalDB);
  assert.deepEqual(await studio.evaluate(snapshot),after);

  // A second disposable device gets only projection metadata over the same stable text key.
  await mobilePreview.reload({waitUntil:'domcontentloaded'});
  await mobilePreview.locator('#apCatalogStudio').waitFor();
  assert.match(await mobilePreview.locator('#apCatalogState').innerText(),/Раскладка подтверждена. Синхронизируйте Студию/);
  assert.equal(await mobilePreview.locator('#apCatalogApply').isVisible(),false);
  await mobilePreview.close();
  const phone=await context2.newPage();
  await phone.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await phone.waitForFunction(()=>window.ensureLocalDB&&window.CloudSync);
  assert.equal((await phone.evaluate(sync)).ok,true);
  const second=await phone.evaluate(snapshot);
  const secondary=second.texts.find(t=>t.text_key===a);
  assert.deepEqual(JSON.parse(secondary.source_meta_json),JSON.parse(after.texts.find(t=>t.text_key===a).source_meta_json));
  assert.equal(second.texts.filter(t=>[a,b,'old:legacy'].includes(t.text_key)).length,3);
  const restored=await studio.evaluate(async key=>{
    const ldb=await ensureLocalDB();
    const r=(await ldb.dbQuery('SELECT id,source_meta_json FROM texts WHERE text_key=?',[key]))[0];
    // Use Studio's established metadata edit rather than replacing the text/rows.
    const changed=await ldb.relocateStudioMaterials([{id:r.id,expected:['Литература','Утопия'],old:['Литература','Утопия'],to:null}]);
    if (changed.length!==1) throw new Error('manual return did not apply');
    const source=JSON.parse((await ldb.dbQuery('SELECT source_meta_json FROM texts WHERE id=?',[r.id]))[0].source_meta_json);
    // Clear the collection to its original state too; leave the applied-plan receipt.
    delete source.collections;
    await ldb.updateText(r.id,{source_meta_json:JSON.stringify(source)});
    return source;
  },a);
  assert.equal(restored._assistant_catalog_seq,1);
  assert.equal(restored.catalog_path,undefined);
  assert.equal(restored.collections,undefined);
  const uploaded=await studio.evaluate(sync);
  assert.ok(uploaded.uploaded>0,JSON.stringify(uploaded));
  await phone.evaluate(sync);
  const final=await phone.evaluate(snapshot);
  assert.deepEqual(JSON.parse(final.texts.find(t=>t.text_key===a).source_meta_json),restored);
  const finalReplay=await phone.evaluate(async()=>CloudSync.syncCatalogOnly(await ensureLocalDB(),await CloudSync.me()));
  assert.equal(finalReplay.catalog.applied,0);
  console.log('PASS: migrations, real MCP, CSRF, private preview/commit, Studio TOC, OPFS immutability and idempotency; second device keeps manual return to original topic and collection');
}
main().catch(e=>{console.error(e.message,e.stack,serverLog);process.exitCode=1;}).finally(async()=>{if(browser)await browser.close();if(db)await new Promise(ok=>db.close(ok));child.kill();});
