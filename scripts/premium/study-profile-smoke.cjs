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
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'lp-mentor-profile-'));
const secret = randomBytes(24).toString('hex');
const env = {...smokeServerEnv(dir,0), AUTH_BOOTSTRAP_SECRET:secret, TTS_ENABLED:'false'};
if(process.env.NODE_PATH) env.NODE_PATH=process.env.NODE_PATH;
const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
let browser,db,log='';
child.stderr.on('data',chunk=>{log=(log+chunk).slice(-3500);});
const run=(s,args)=>new Promise((resolve,reject)=>db.run(s,args,e=>e?reject(e):resolve()));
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

  await run("INSERT INTO review_log(user_id,id,item_key,kind,reviewed_at,source,meta_json) VALUES(?,?,?,'mark',?,'test',?)",[user.user.id,'event1','pid:5402',at,JSON.stringify({status:'known'})]);
  const videoData=JSON.stringify({texts:[{title:'Private test',text_key:'private',topic:'Кафе',rows:[{he_plain:'שלום',he_niqqud:'שָׁלוֹם'},{he_plain:'מה השעה'}],source_meta:{bibliography:{author:'Бялик'},source:{audio:{video:{videoId:'abcdefghijk'}}}},progress:{last_row_idx:0}}]});
  await run("INSERT INTO learner_artifacts(user_id,kind,artifact_key,updated_at,payload_json) VALUES(?,'text_bundle','private',?,?)",[user.user.id,at,videoData]);
  await run("INSERT INTO learner_artifact_meta(user_id,kind,artifact_key,title,rows_count) VALUES(?,'text_bundle','private','Private test',2)",[user.user.id]);
  const read=section=>rpc('read_study_profile',{section});
  const denied=await read('summary');
  assert.equal(denied.error,'STUDY_ACCESS_REQUIRED');
  await run("INSERT INTO assistant_connections(connection_id,user_id,client_id,client_name,created_at,scope) VALUES(?,?,?,?,?,?)",['duplicate',user.user.id,'fixture','Fixture',new Date(Date.now()+10000).toISOString(),'orders']);
  const page=await context.newPage();
  await page.goto(base+'/assistant.html#mentor');
  const provider=page.locator('#mentor .study-provider');
  await provider.waitFor();
  assert.equal(await provider.count(),1);
  await provider.locator(':scope > summary').click();
  assert.equal(await provider.locator('fieldset:visible').count(),1);
  assert.equal(await provider.locator('fieldset').count(),2);
  await provider.locator(':scope > fieldset input[name=words]').check();
  await provider.locator(':scope > fieldset button.ap-primary').click();
  await provider.locator(':scope > fieldset button:not(.ap-primary)').waitFor();
  assert.equal((await read('summary')).allowed.words,true);
  assert.equal(await provider.locator('.study-others input:checked').count(),0);
  await provider.locator(':scope > fieldset button:not(.ap-primary)').click();
  await provider.locator(':scope > fieldset button:not(.ap-primary)').waitFor({state:'detached'});
  await page.goto('about:blank');
  await page.goto(base+'/assistant.html#mentor=fixture');
  const panel=page.locator('#mentor fieldset');
  await panel.waitFor({timeout:9000});
  assert.equal(await panel.locator('input:checked').count(),0);
  for(const k of ['catalog','selection','progress','words'])await panel.locator('input[name='+k+']').check();
  await panel.locator('button.ap-primary').click();
  await panel.locator('button:not(.ap-primary)').waitFor({timeout:8000});
  const summary=await read('summary');
  assert.equal(summary.marked_known,1,JSON.stringify(summary));
  assert.equal(summary.review.due,0);
  assert.equal((await read('words')).words.length,1);
  const catalog=await read('catalog');
  assert.deepEqual(catalog.items,[{title:'Private test',kind:'video',rows:2,author:'Бялик',topic:'Кафе',last_line:1,finished:false}]);
  const found=await rpc('read_study_profile',{section:'catalog',medium:'video',query:'бялик',familiarity:true});
  assert.equal(found.items.length,1,JSON.stringify(found));assert.equal(found.comparison_enabled,true)
  assert.equal((await rpc('read_study_profile',{section:'catalog',medium:'text'})).items.length,0);
  assert(!JSON.stringify(found).includes('מה השעה'));
  assert.equal(found.items[0].familiar_min_pct,33); // מה is marked known out of three tokens.

  await panel.locator('button:not(.ap-primary)').click();
  await panel.locator('button:not(.ap-primary)').waitFor({state:'detached',timeout:8000});
  assert.equal((await read('catalog')).error,'STUDY_ACCESS_REQUIRED');
  console.log('PASS isolated real server, test bearer, grant UI, video catalog, known word, progress, revoke');
}
main().catch(e=>{console.error(e,log);process.exitCode=1;}).finally(async()=>{
  if(browser)await browser.close();
  if(db)await new Promise(r=>db.close(()=>r()));
  child.kill();
});
