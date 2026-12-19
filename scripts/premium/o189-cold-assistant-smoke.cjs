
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
  for (const route of ['/api/learner/artifacts', '/api/learner/artifacts/get?key='+encodeURIComponent(created)]) {
    const wrong = await context.request.get(base+route,{headers:{'X-LP-Account-Scope':'other-account'}});
    assert.equal(wrong.status(),409);
    assert.equal((await wrong.json()).error,'ARTIFACT_ACCOUNT_CHANGED');
    const matching = await context.request.get(base+route,{headers:{'X-LP-Account-Scope':String(user.user.id)}});
    assert.equal(matching.status(),200);
    assert.equal(matching.headers()['x-lp-account-scope'], String(user.user.id));
    assert.match(matching.headers()['cache-control'], /private, no-store/);
  }

  let targetGets = 0, unrelatedGets = 0, bulkRequests = 0, denySession = false;
  await context.route(base+'/api/learner/**', async route => {
    const u = new URL(route.request().url());
    if (u.pathname === '/api/learner/artifacts/get' && u.searchParams.get('key') === created) {
      targetGets++;
      if (denySession) return route.fulfill({ status: 401, json: { ok: false } });
      const response = await route.fetch();
      assert.equal(response.status(), 200);
      return route.fulfill({ response });
    }
    if (u.pathname === '/api/learner/artifacts/get') {
      unrelatedGets++;
      return route.fulfill({ status: 500, json: { ok: false } });
    }
    bulkRequests++;
    // Remain pending so a cold link tied to fullSync cannot open.
  });
  const coldUrl = base + '/library.html?open=' + encodeURIComponent(created);
  const room = await context.newPage();
  let canonDownloads=0;
  room.on('request',r=>{if(/^\/data\/benyehuda\/canon-v\d+\.zip$/.test(new URL(r.url()).pathname))canonDownloads++;});
  await room.goto(coldUrl, {waitUntil:'domcontentloaded'});
  const table = room.locator('#roomReaderTable');
  await table.locator('tbody tr').first().waitFor({state:'visible',timeout:25000});
  assert.equal(await table.locator('tbody tr[data-row-idx]').count(), 2);
  assert.equal(targetGets,1); assert.equal(unrelatedGets,0);
  // Raw test SQL bypasses the typed write gate. Wait for the real boot
  // boundary, and independently prove that the unrelated ZIP stayed deferred.
  await room.waitForFunction(()=>window.__roomSettled,null,{timeout:10000});
  assert.equal(canonDownloads,0,'a personal lesson must not start a concurrent canon import');
  const before=await room.evaluate(async key => {
    const ldb=window.__localDB;
    const text=(await ldb.dbQuery('SELECT id FROM texts WHERE text_key=?',[key]))[0];
    const row=(await ldb.dbQuery('SELECT id FROM sentences WHERE text_id=? ORDER BY order_index LIMIT 1',[text.id]))[0];
    await ldb.dbRun('UPDATE sentences SET ru = ? WHERE id = ?', ['Local learner correction',row.id]);
    const check=(await ldb.dbQuery('SELECT COUNT(*) n FROM sentences WHERE id=? AND ru=?',[row.id,'Local learner correction']))[0];
    return {stored:check.n,epoch:performance.timeOrigin,backend:localStorage.getItem('opfsVfsPreference_v1')};
  },created);
  assert.equal(before.stored,1,'synthetic edit reached the local database before reopening');
  denySession = true;
  const response=await room.goto(coldUrl,{waitUntil:'domcontentloaded'});
  // O-196. Keep the original UI assertion and deadline. Distinguish a lost
  // edit, a stalled database and a stale render in this synthetic profile.
  const inspect=()=>room.evaluate(async ({key,epoch})=>{
    const local=window.__localDB;
    const state={newDocument:performance.timeOrigin!==epoch,room:document.body.classList.contains('room-reading'),
      rows:document.querySelectorAll('#roomReaderTable tbody tr[data-row-idx]').length,
      shown:document.querySelector('#roomReaderTable')?.innerText.includes('Local learner correction'),
      backend:localStorage.getItem('opfsVfsPreference_v1'),changed:local?.vfsBackendChanged?.(),
      dbError:local?.getDbError?.()?.code||null};
    if(!local)return state;
    try{
      const result=await Promise.race([
        local.dbQuery('SELECT COUNT(*) total, SUM(CASE WHEN s.ru=? THEN 1 ELSE 0 END) kept FROM texts t JOIN sentences s ON s.text_id=t.id WHERE t.text_key=?',['Local learner correction',key]),
        new Promise(resolve=>setTimeout(()=>resolve(null),2500))]);
      state.local=result?.[0]||'query-timeout';
    }catch(e){state.local=e.code||e.name;}
    return state;
  },{key:created,epoch:before.epoch});
  try{
    await table.getByText('Local learner correction').first().waitFor({state:'visible',timeout:25000});
  }catch(error){
    console.error('O-196 second open',JSON.stringify({before:before.backend,http:response?.status(),targetGets,unrelatedGets,
      bulkRequests,state:await inspect().catch(()=>null)}));
    throw error;
  }
  const after=await inspect();
  assert.equal(after.newDocument,true,'reopen must cross a document boundary');
  assert.deepEqual(after.local,{total:2,kept:1});
  assert.equal(after.changed,false);
  assert.equal(canonDownloads,0);
  await room.waitForFunction(()=>window.__roomSettled,null,{timeout:10000});
  assert.equal(canonDownloads,0);
  assert.equal(targetGets,1, 'Existing local material is not pulled/replaced');
  await room.locator('#readerBack').click();
  await room.locator('#tabAccessible').waitFor({state:'visible',timeout:10000});
  assert.equal(canonDownloads,0,'shelves load only when requested');
  const opened=room.waitForRequest(r=>r.url().includes('/data/benyehuda/canon-v4.zip'),{timeout:10000});
  await room.locator('#tabAccessible').click();
  await opened;
  await room.locator('#roomContent .shelf-rail').first().waitFor({state:'visible',timeout:40000});
  assert.equal(canonDownloads,1);
  const afterShelf=await inspect();
  assert.deepEqual(afterShelf.local,{total:2,kept:1});
  console.log('canonical shelf accessible after personal link',canonDownloads);
  console.log(JSON.stringify({pass:true,targetGets,unrelatedGets,bulkRequests,localLinePreserved:true}));
}

main().catch(e=>{console.error(e,log);process.exitCode=1;}).finally(async()=>{
  if(browser)await browser.close();
  if(db)await new Promise(r=>db.close(()=>r()));
  child.kill();
});
