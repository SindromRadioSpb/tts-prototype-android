'use strict';

// Supplemental release gates. Run from a complete checkout, with existing npm
// dependencies and exclusively synthetic state. This is not a real-iPhone test.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {spawn, spawnSync} = require('node:child_process');
const {createInterface} = require('node:readline');
const {once} = require('node:events');
const https = require('node:https');

const base = path.resolve(__dirname, '..');
// Actual relay mount, actual browser transport and UI, actual PC worker and
// index. Authentication is a disposable fixture (not the production account DB).
// A locally generated certificate is trusted only by these temporary endpoints.
test('synthetic TLS PC + browser + actual assistant parent routes, missing-only resume and commit', {timeout:360000}, async () => {
  const express = require('express');
  const {chromium} = require('playwright');
  const {mount,BASE} = require('../auth/knowledge-remote.cjs');
  const sqlite3 = require('sqlite3');
  const {createRegistry} = require('../db/knowledgeRemoteRepo.js');
  const owner='alice',otherOwner='bob';
  const markers = ['SyntheticRemotePrivateTitle','SyntheticRemotePageBody','SyntheticRemoteQuery',
    crypto.createHash('sha256').update('SyntheticRemotePageBody. SyntheticRemoteQuery. שלום עולם.').digest('hex')];
  const parent = fs.realpathSync(os.tmpdir());
  const dir = fs.mkdtempSync(path.join(parent,'lp-remote-e2e-'));
  const cert = path.join(dir,'fixture-cert.pem'), key = path.join(dir,'fixture-key.pem');
  const env = {};
  for (const [k,v] of Object.entries(process.env)) {
    if (/^(?:path|systemroot|windir|systemdrive|comspec|temp|tmp|lang|lc_all|appdata|userprofile)$/i.test(k)) env[k]=v;
  }
  const makeCert = spawnSync('openssl',['req','-x509','-newkey','rsa:2048','-nodes','-days','1','-subj','/CN=127.0.0.1','-addext','subjectAltName=IP:127.0.0.1','-keyout',key,'-out',cert],{env:{...env,MSYS_NO_PATHCONV:'1'},stdio:'ignore',timeout:15000,windowsHide:true});
  let server,mounted,browser,worker,lines,registryDb,relayRouter,assistant;
  let loseFirstPart=true;const posted=[],timings=[];const relayErrors=[];
  const violations=[];
  let enabled=false,fileEnabled=false, origin='';
  const auths = new Map();
  function makeSession(id){const sid=crypto.randomBytes(16).toString('hex'), csrf=crypto.randomBytes(16).toString('hex');auths.set(sid,{user:{id,role:'learner'},session:{id:sid},csrf});return sid;}
  function auth(req){return auths.get(/(?:^|;\s*)fixtureSid=([a-f0-9]{32})(?:;|$)/.exec(req.headers.cookie||'')?.[1]);}
  const leaked=value=>markers.some(m=>String(value).includes(m));
  function checkRegistryContents(){
    for(const suffix of ['', '-wal', '-shm']){
      const file=registryPath+suffix;if(fs.existsSync(file))assert.ok(!leaked(fs.readFileSync(file).toString('latin1')),'private marker in persisted registry');
    }
  }
  const app=express();
  app.disable('x-powered-by');
  app.use((req,res,next)=>{
    if(leaked(req.originalUrl))violations.push('plaintext URL');
    res.on('finish',()=>{if(req.originalUrl.startsWith(BASE)&&res.statusCode>=400)relayErrors.push({path:req.originalUrl,status:res.statusCode});});
    const sendRaw=res.send.bind(res);res.send=body=>{if(Buffer.isBuffer(body)&&leaked(body.toString('latin1')))violations.push('plaintext relay binary');return sendRaw(body);};
    const json=res.json.bind(res);
    res.json=body=>{if(req.originalUrl.startsWith(BASE)&&leaked(JSON.stringify(body)))violations.push('plaintext relay response');return json(body);};
    res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data: blob:; base-uri 'none'; object-src 'none'; frame-ancestors 'none'; form-action 'none'"});
    next();
  });
  const registryPath=path.join(dir,'registry.sqlite');
  const execSql=sql=>new Promise((resolve,reject)=>registryDb.exec(sql,e=>e?reject(e):resolve()));
  function openRegistry(){return new Promise((resolve,reject)=>{registryDb=new sqlite3.Database(registryPath,e=>e?reject(e):resolve());});}
  function closeRegistry(){return new Promise((resolve,reject)=>registryDb.close(e=>e?reject(e):resolve()));}
  function attachRelay(){
    relayRouter=express.Router();
    mounted=mount(relayRouter,{
    requireUser:async(req,res)=>{const a=auth(req);if(!a){res.status(401).json({ok:false});return null;}return a;},
    requireCsrf:(req,res,a)=>{if(req.get('X-LP-CSRF')===a.csrf)return true;res.status(403).json({ok:false});return false;},
    sessionActive:async(id,sid)=>auths.get(sid)?.user.id===id,
    enabled:()=>enabled,fileEnabled:()=>fileEnabled,allowedAccounts:()=>[owner,otherOwner],origin:()=>origin,
    registry:createRegistry({getDb:()=>registryDb}),
    rawParser:options=>express.raw({...options,verify:(_req,_res,buf)=>{if(leaked(buf.toString('utf8')))violations.push('plaintext relay request');}}),
    });
  }
  app.use((req,res,next)=>relayRouter(req,res,next));
  // The browser's own same-origin HTTPS account/CSRF boundary remains real.
  // Forward only synthetic document-order requests to the real assistant route
  // fixture, which persists actual parents/parts in disposable SQLite.
  app.use('/api/me/assistant/document-orders',express.json({limit:'12mb'}),async(req,res)=>{
    const a=auth(req);if(!a)return res.status(401).json({ok:false});
    if(req.method==='POST'&&req.get('X-LP-CSRF')!==a.csrf)return res.status(403).json({ok:false});
    const body=req.method==='POST'?req.body:undefined;
    if(body)posted.push({path:req.originalUrl,partIds:body.parts?.map(p=>p.chunkId),bytes:Buffer.byteLength(JSON.stringify(body))});
    const r=await fetch(assistant.base+req.originalUrl,{method:req.method,headers:{'x-test-user':a.user.id,'X-LP-CSRF':'csrf-'+a.user.id,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
    const data=await r.json();
    // Deliberate lost response AFTER real server accepted first batch.
    if(loseFirstPart&&req.method==='POST'&&req.originalUrl.endsWith('/parts')&&r.ok){loseFirstPart=false;return res.status(503).json({ok:false,error:'SYNTHETIC_LOST_RESPONSE'});}
    return res.status(r.status).json(data);
  });
  app.get('/api/auth/me',(req,res)=>{const a=auth(req);if(!a)return res.status(401).json({ok:false});res.json({user:a.user,csrf:a.csrf});});
  app.get('/fixture',(req,res)=>res.type('html').send('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/knowledge.css"><link rel="stylesheet" href="/css/knowledge-engine.css"><body><main><section id="engine"></section></main><script type="module" src="/fixture.mjs"></script></body></html>'));
  app.get('/fixture.mjs',(req,res)=>res.type('text/javascript').send(`
    import {mountRemoteLibrary} from '/js/knowledge/remote-ui.mjs';
    import {createRemoteTransport} from '/js/knowledge/remote-transport.mjs';
    import {openWholeDocumentOrdersOverview} from '/js/knowledge/whole-document-order.mjs';
    const a=await fetch('/api/auth/me').then(r=>r.json());if(a.user){const owner=a.user.id;
    const lang='en',verifyOwner=async()=>{try{const r=await fetch('/api/auth/me',{cache:'no-store'});return r.ok&&(await r.json()).user?.id===owner;}catch{return false;}};
    const probe={ops:[],errors:[]};
    const transport=createRemoteTransport({owner,verifyOwner});
    const ask=transport.request.bind(transport);
    transport.request=async(op,args,options)=>{const at=performance.now();try{return await ask(op,args,options);}catch(error){probe.errors.push({op,error:error.message});throw error;}finally{if(op.startsWith('document_'))probe.ops.push({op,ms:performance.now()-at});}};
    const root=document.querySelector('#engine');const overview=document.createElement('button');overview.id='fixtureOverview';overview.textContent='My document orders';overview.onclick=()=>openWholeDocumentOrdersOverview({ownerId:owner,lang,verifyOwner});root.append(overview);
    const controller=mountRemoteLibrary({root,owner,lang,verifyOwner,transport});
    window.fixture={controller,transport,probe};controller.activate();}`));
  app.get(/^\/js\/knowledge\/[a-z-]+\.mjs$/,(req,res)=>res.type('text/javascript').sendFile(path.join(base,'public',req.path)));
  app.get('/css/knowledge-engine.css',(_req,res)=>res.sendFile(path.join(base,'public/css/knowledge-engine.css')));
  app.get('/css/knowledge.css',(_req,res)=>res.sendFile(path.join(base,'public/css/knowledge.css')));
  app.get('/favicon.ico',(_req,res)=>res.status(204).end());
  app.use((_req,res)=>{violations.push('unexpected fixture endpoint');res.status(404).end();});

  const sleep=ms=>new Promise(r=>setTimeout(r,ms));
  const pending=[];
  const nextLine=()=>new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('PC fixture IPC timeout')),35000);
    pending.push(v=>{clearTimeout(timer);resolve(v);});
  });
  async function cmd(action,extra={}){
    const result=nextLine();worker.stdin.write(JSON.stringify({action,...extra})+'\n');return (await result).snapshot;
  }
  async function claimData(){const response=nextLine();worker.stdin.write(JSON.stringify({action:'claim_data'})+'\n');return (await response).claim;}
  async function snapshotWhen(predicate, label){
    for(let i=0;i<120;i++){const s=await cmd('snapshot');if(predicate(s))return s;await sleep(250);}
    throw Error(label);
  }
  async function device(id,viewport,lang,colorScheme="light",legacy=false){
    const context=await browser.newContext({viewport,ignoreHTTPSErrors:true,serviceWorkers:'block',locale:lang==='he'?'he-IL':lang==='ru'?'ru-RU':'en-US',colorScheme,hasTouch:viewport.width<500,isMobile:viewport.width<500,...(viewport.width<500?{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 Safari/604.1'}:{})});
    await context.addCookies([{name:'fixtureSid',value:id,url:origin,httpOnly:true,secure:true,sameSite:'Strict'}]);
    await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){violations.push('external request');return route.abort();}return route.continue();});
    const page=await context.newPage();page.on('pageerror',()=>violations.push('browser error'));await page.goto(origin+'/fixture?lang='+lang+(legacy?'&legacy=1':''));
    await page.waitForFunction(()=>!!window.fixture);return {context,page};
  }
  // Inspect server listing independently of the transport's view lifecycle
  // (which may legitimately abort an inspection when visibility changes).
  async function listDevices(page){return page.evaluate(async()=>{
    const a=await fetch('/api/auth/me',{cache:'no-store'}).then(r=>r.json());
    const r=await fetch('/api/knowledge-remote/v1/devices',{method:'POST',headers:{'Content-Type':'application/json','X-LP-CSRF':a.csrf},body:'{}'});
    if(!r.ok)throw Error('fixture listing failed');return (await r.json()).devices;
  });}
  async function pairAndOpen(page){
    await page.locator('#remoteRefresh').click();
    await page.getByRole('button',{name:'Pair this device',exact:true}).click();
    await page.locator('.remote-sas').waitFor({state:'visible',timeout:35000});
    const sas=(await page.locator('.remote-sas').innerText()).replace(/\s/g,'');
    const s=await snapshotWhen(x=>x.pairs?.some(p=>p.sas===sas),'PC comparison code not available');
    const pair=s.pairs.find(p=>p.sas===sas);
    await page.getByRole('button',{name:'Codes match',exact:true}).click();
    await cmd('approve_pair',{pairId:pair.pairId,sas});
    await page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    return pair.phoneId;
  }
  async function parentStatus(id){const r=await fetch(assistant.base+'/api/me/assistant/document-orders/'+id,{headers:{'x-test-user':owner,'X-LP-CSRF':'csrf-'+owner}});return r.json();}
  async function parents(){const r=await fetch(assistant.base+'/api/me/assistant/document-orders',{headers:{'x-test-user':owner,'X-LP-CSRF':'csrf-'+owner}});return (await r.json()).orders;}
  try {
    assert.equal(makeCert.status,0,'fixture TLS certificate generation failed');
    assistant=await require('./knowledge-lesson-fixture.cjs').fixture();
    await openRegistry();
    await execSql("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY, role TEXT NOT NULL); INSERT INTO users VALUES('alice','learner'),('bob','learner');"+fs.readFileSync(path.join(base,'migrations/151_knowledge_remote.sql'),'utf8'));
    attachRelay();
    server=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},app);
    server.listen(0,'127.0.0.1');await once(server,'listening');origin='https://127.0.0.1:'+server.address().port;
    assert.notEqual(server.address().port,47839);
    browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chromium'});
    const desktopId=makeSession(owner), mobileId=makeSession(owner), bobId=makeSession(otherOwner);
    const desktop=await device(desktopId,{width:1280,height:844},'en');
    assert.equal(await desktop.page.evaluate(async()=>{try{await window.fixture.transport.devices();return false;}catch(e){return e.message==='disabled';}}),true);
    enabled=true;
    worker=spawn('python',['-B','-u',path.join(__dirname,'knowledge-whole-document-e2e-pc.py'),String(server.address().port),cert],{cwd:base,env:{...env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','ignore'],windowsHide:true});
    const ready=nextLine();lines=createInterface({input:worker.stdout});lines.on('line',line=>{const accept=pending.shift();if(accept)try{accept(JSON.parse(line));}catch{accept({error:true});}});
    const readyResult=await ready;assert.equal(readyResult.ready,true);const expected=readyResult.expected;markers.push(expected.sha256,expected.filename,...expected.parts);
    console.log('R1 fixture: synthetic index ready');
    await cmd('enable');await snapshotWhen(x=>x.claimAvailable,'PC link code not available');
    const claim=await claimData(),values={pcId:claim.pcId,claimId:claim.claimId,claimSecret:claim.claimSecret};
    await desktop.page.evaluate(v=>window.fixture.transport.claim(v),values);
    await snapshotWhen(x=>x.claimPending,'PC approval not requested');await cmd('approve_claim');
    await snapshotWhen(x=>!x.claimPending,'PC never approved link');
    let listed=[];for(let i=0;i<30&&!listed.length;i++){listed=await listDevices(desktop.page);if(!listed.length)await sleep(500);}assert.equal(listed.length,1);
    const mobile=await device(mobileId,{width:390,height:844},'en');await pairAndOpen(mobile.page);
    await mobile.page.locator('#remoteQuery').fill(expected.title);await mobile.page.locator('#remoteField').selectOption('title');
    await mobile.page.locator('#remoteFind').click();await mobile.page.locator('#remoteHits .open').filter({hasText:expected.title}).first().click();
    await mobile.page.locator('#remoteReader').waitFor({state:'visible'});
    const previewStart=Date.now();
    await mobile.page.locator('#remoteWholeDocumentOrder').click();
    await mobile.page.locator('#wholeDocumentSummary').waitFor({state:'visible'});
    await mobile.page.waitForFunction(()=>document.querySelector('#wholeDocumentSummary')?.textContent.includes('Parts: 8'),{},{timeout:60000});
    const previewMs=Date.now()-previewStart;console.log('whole document preview '+previewMs+' ms');
    assert.equal(posted.length,0,'no source text before explicit consent');assert.equal((await parents()).length,0);
    assert.equal(await mobile.page.locator('#wholeDocumentConfirm').isEnabled(),false);
    await mobile.page.locator('#wholeDocumentApproval').check();assert.equal(await mobile.page.locator('#wholeDocumentConfirm').isEnabled(),false,'gap consent required');
    await mobile.page.locator('#wholeDocumentAcceptGaps').check();assert.equal(await mobile.page.locator('#wholeDocumentConfirm').isEnabled(),true);
    const stageStart=Date.now();await mobile.page.locator('#wholeDocumentConfirm').click();
    // First accepted batch loses its response. No duplicate/commit before
    // explicit user resumes the same verified plan.
    await mobile.page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus')?.textContent.includes('Could not confirm'),{},{timeout:60000});
    const [created]=await parents();console.log('actual parent first batch staged '+created.received);assert.equal(created.received,4);assert.equal(created.partsTotal,8);assert.equal(created.status,'STAGING');
    assert.equal((await assistant.repo.list('alice')).length,0,'children admitted before commit');
    const firstIds=posted.find(x=>x.path.endsWith('/parts')).partIds;assert.equal(firstIds.length,4);
    await mobile.page.locator('#wholeDocumentClose').click();
    // Separate interrupted/reopened scenario. Respect production edge rate,
    // renew selected source via ordinary approved-device reload and search.
    await sleep(65000);await mobile.page.reload();await mobile.page.waitForFunction(()=>!!window.fixture);
    await mobile.page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    await mobile.page.locator('#remoteHits .open').filter({hasText:expected.title}).first().click();
    await mobile.page.locator('#remoteWholeDocumentOrder').click();
    try{await mobile.page.locator('#wholeDocumentResume').waitFor({state:'visible',timeout:45000});}
    catch(error){throw Error('reopen staging UI '+JSON.stringify(await mobile.page.evaluate(()=>({status:document.querySelector('#wholeDocumentStatus')?.textContent,summary:document.querySelector('#wholeDocumentSummary')?.textContent,counts:document.querySelector('#wholeDocumentCounts')?.textContent,ops:window.fixture.probe.ops.map(x=>x.op)}))));}
    assert.equal(await mobile.page.locator('#wholeDocumentConfirm').isVisible(),false);
    await mobile.page.locator('#wholeDocumentResume').click();
    console.log('resume pressed; parent '+JSON.stringify({status:created.status,received:created.received,partsTotal:created.partsTotal}));
    try{await mobile.page.waitForFunction(()=>document.querySelector('#wholeDocumentStatus')?.textContent.includes('All parts staged'),{},{timeout:45000});}
    catch(error){const src=await parentStatus(created.id);throw Error('resume state '+JSON.stringify({parent:{status:src.status,received:src.received,partsTotal:src.partsTotal,counts:src.counts},posted:posted.map(x=>({path:x.path,partCount:x.partIds?.length})),ui:await mobile.page.evaluate(()=>({status:document.querySelector('#wholeDocumentStatus')?.textContent,remote:document.querySelector('#remoteStatus')?.textContent,dialog:!!document.querySelector('#documentOrderDialog'),ops:window.fixture.probe.ops.map(x=>x.op)}))}));}
    const completed=await parentStatus(created.id);assert.equal(completed.received,8);assert.equal(completed.partsTotal,8);assert.equal(completed.status,'RUNNING');assert.equal(completed.counts.QUEUED,8);
    const sends=posted.filter(x=>x.path.endsWith('/parts'));assert.equal(sends.length,2);assert.equal(sends.flatMap(x=>x.partIds).length,8);assert.equal(new Set(sends.flatMap(x=>x.partIds)).size,8);
    assert.ok(sends.every(x=>x.bytes<=256*1024&&x.partIds.length<=4));assert.equal(posted.filter(x=>x.path.endsWith('/commit')).length,1);
    assert.equal((await assistant.repo.list('alice')).length,8);
    assert.equal(JSON.stringify(completed).includes(expected.parts[0]),false);
    console.log('document transport preview '+previewMs+' ms; staged including simulated interruption/resume '+(Date.now()-stageStart)+' ms, '+JSON.stringify(await mobile.page.evaluate(()=>window.fixture.probe.ops.map(x=>({op:x.op,ms:Math.round(x.ms)})))));
    // A page source handle is intentionally short lived. After a full staging
    // cycle reopen via fresh authenticated search, not reuse an old capability.
    await mobile.page.locator('#wholeDocumentClose').click();
    await mobile.page.locator('#remoteReader').getByRole('button',{name:'Close',exact:true}).click();
    // Separate scenario: preserve the production relay 240/min edge and
    // short-lived source capability; do not raise/disable rate gates in tests.
    await sleep(65000);
    await mobile.page.locator('#remoteQuery').fill(expected.title);await mobile.page.locator('#remoteFind').click();
    try{await mobile.page.locator('#remoteHits .open').filter({hasText:expected.title}).first().click({timeout:15000});}
    catch(error){throw Error('post-order search '+JSON.stringify({relayErrors,ui:await mobile.page.evaluate(()=>({status:document.querySelector('#remoteStatus')?.textContent,search:document.querySelector('#remoteQuery')?.value,field:document.querySelector('#remoteField')?.value,count:document.querySelector('#remoteResultsTitle')?.textContent,errors:window.fixture.probe.errors,hidden:document.hidden}))}));}
    await mobile.page.locator('#remoteWholeDocumentOrder').click();
    try{await mobile.page.waitForFunction(()=>document.querySelector('#wholeDocumentCounts')?.textContent.includes('RUNNING'),{},{timeout:45000});}
    catch(error){throw Error('completed document reopen '+JSON.stringify(await mobile.page.evaluate(()=>({status:document.querySelector('#wholeDocumentStatus')?.textContent,remote:document.querySelector('#remoteStatus')?.textContent,dialog:!!document.querySelector('#documentOrderDialog'),ops:window.fixture.probe.ops.map(x=>x.op)}))));}
    assert.equal(await mobile.page.locator('#wholeDocumentConfirm').isVisible(),false);assert.equal((await parents()).length,1);
    await mobile.page.locator('#wholeDocumentClose').click();await cmd('disable');
    await desktop.page.bringToFront();await desktop.page.locator('#fixtureOverview').click();
    await desktop.page.waitForFunction(()=>document.querySelector('#documentOrdersOverviewList')?.textContent.includes('8 / 8'));
    assert.ok((await desktop.page.locator('#documentOrdersOverviewList').innerText()).includes(created.id));
    assert.equal((await desktop.page.locator('#documentOrdersOverviewList').innerText()).includes(expected.parts[0]),false);
    await desktop.page.locator('#documentOrdersOverviewClose').click();
    const bob=await device(bobId,{width:390,height:844},'en');await bob.page.locator('#fixtureOverview').click();
    await bob.page.waitForFunction(()=>document.querySelector('#documentOrdersOverviewStatus')?.textContent.includes('No eligible'));
    assert.equal((await bob.page.locator('#documentOrdersOverviewList').innerText()).includes(created.id),false);
    enabled=false;
    console.log('whole-document actual parent stages 8/8, resumes only missing 4, one commit, one durable parent, OCR/non-Hebrew gap explicit, separate account isolated, offline overview visible');
    checkRegistryContents();
    assert.deepEqual(violations,[],'fixture observed private plaintext or unexpected activity');
  } finally {
    if(worker){worker.stdin.end(JSON.stringify({action:'stop'})+'\n');if(worker.exitCode===null)await Promise.race([once(worker,'exit'),sleep(6500)]);if(worker.exitCode===null)worker.kill();lines?.close();}
    if(browser)await browser.close();
    mounted?.close();
    if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
    if(registryDb)await closeRegistry();if(assistant)await assistant.close();
    assert.equal(path.dirname(fs.realpathSync(dir)),parent);assert.ok(path.basename(dir).startsWith('lp-remote-e2e-'));fs.rmSync(dir,{recursive:true,force:true});
  }
});
