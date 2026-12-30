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
test('synthetic TLS: cold claim and phone pairing, premium connected remote search', {timeout:330000}, async () => {
  const express = require('express');
  const {chromium} = require('playwright');
  const {mount,BASE} = require('../auth/knowledge-remote.cjs');
  const sqlite3 = require('sqlite3');
  const {createRegistry} = require('../db/knowledgeRemoteRepo.js');
  const owner = 'synthetic-remote-a', otherOwner = 'synthetic-remote-b';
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
  let server, mounted, browser, worker, lines, registryDb, relayRouter;
  const violations=[],relayTraffic=[];
  const trafficSummary=()=>{const recent=relayTraffic.filter(x=>Date.now()-x.at<60000);const counts={};for(const x of recent){const key=x.path+':'+x.status;counts[key]=(counts[key]||0)+1;}return {lastMinute:recent.length,rateRejected:relayTraffic.filter(x=>x.status===429).length,counts};};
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
    if(req.path.startsWith(BASE+'/')){const route=req.path.slice(BASE.length);res.on('finish',()=>relayTraffic.push({at:Date.now(),path:route,status:res.statusCode}));}
    const sendRaw=res.send.bind(res);res.send=body=>{if(Buffer.isBuffer(body)&&leaked(body.toString('latin1')))violations.push('plaintext relay binary');return sendRaw(body);};
    const json=res.json.bind(res);
    res.json=body=>{if(leaked(JSON.stringify(body)))violations.push('plaintext relay response');return json(body);};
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
  app.get('/api/auth/me',(req,res)=>{const a=auth(req);if(!a)return res.status(401).json({ok:false});res.json({user:a.user,csrf:a.csrf});});
  app.get('/fixture',(req,res)=>res.type('html').send('<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/knowledge.css"><link rel="stylesheet" href="/css/knowledge-engine.css"><body><main><section id="engine"></section></main><script type="module" src="/fixture.mjs"></script></body></html>'));
  // Actual previous release transport creates the durable browser pin; the
  // updated transport reconnects with this exact non-exportable IndexedDB key.
  const legacy=spawnSync('git',['show','582f46afc03bbc312750498d5a30457470ca964b:public/js/knowledge/remote-transport.mjs'],{cwd:base,encoding:'utf8',timeout:10000,windowsHide:true});
  assert.equal(legacy.status,0,'1145 transport revision missing');
  app.get('/js/knowledge/remote-legacy-transport.mjs',(_req,res)=>res.type('text/javascript').send(legacy.stdout));
  app.get('/fixture.mjs',(req,res)=>res.type('text/javascript').send(`
    import {mountRemoteLibrary} from '/js/knowledge/remote-ui.mjs';
    const legacy=new URL(location.href).searchParams.get('legacy')==='1';
    const {createRemoteTransport}=await import(legacy?'/js/knowledge/remote-legacy-transport.mjs':'/js/knowledge/remote-transport.mjs');
    import {remoteStrings} from '/js/knowledge/remote-strings.mjs';
    const a=await fetch('/api/auth/me').then(r=>r.json());if(a.user){const owner=a.user.id;
    const lang=new URL(location.href).searchParams.get('lang')||'ru';document.documentElement.lang=lang;document.documentElement.dir=lang==='he'?'rtl':'ltr';
    const verifyOwner=async()=>{try{const r=await fetch('/api/auth/me',{cache:'no-store'});return r.ok&&(await r.json()).user?.id===owner;}catch{return false;}};
    const probe={requests:[],searches:[]};
    const transport=createRemoteTransport({owner,verifyOwner,fetcher:async(path,options)=>{probe.requests.push(String(path));return fetch(path,options);}});
    const ask=transport.request.bind(transport);
    transport.request=async(op,args,options)=>{const r=await ask(op,args,options);if(op==='search')probe.searches.push({args:{...args},hits:r.hits.map(h=>({title:h.title,metadata:h.metadata,author:h.author})),more:r.more,nextOffset:r.nextOffset,indexCounts:r.indexCounts,totalExact:r.totalExact,total:r.total,offset:r.offset,mode:r.mode});return r;};
    const controller=mountRemoteLibrary({root:document.querySelector('#engine'),owner,lang,verifyOwner,transport});
    window.fixture={controller,transport,probe,labels:remoteStrings(lang)};controller.activate();}`));
  app.get(/^\/js\/knowledge\/(?:remote-[a-z-]+|lesson|whole-document-order|document-plan|catalog)\.mjs$/,(req,res)=>res.type('text/javascript').sendFile(path.join(base,'public',req.path)));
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
    const result=nextLine();worker.stdin.write(JSON.stringify({action,...extra})+'\n');const response=await result;assert.ok(response?.snapshot&&!response.error,'PC fixture command failed: '+action);return response.snapshot;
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
  async function label(page,key){return page.evaluate(key=>window.fixture.labels[key],key);}
  async function pairAndOpen(page){
    await page.getByRole('button',{name:await label(page,'pair'),exact:true}).click();
    await page.locator('.remote-sas').waitFor({state:'visible',timeout:35000});
    const sas=(await page.locator('.remote-sas').innerText()).replace(/\s/g,'');
    const s=await snapshotWhen(x=>x.pairs?.some(p=>p.sas===sas),'PC comparison code not available');
    const pair=s.pairs.find(p=>p.sas===sas);
    await page.getByRole('button',{name:await label(page,'match'),exact:true}).click();
    await cmd('approve_pair',{pairId:pair.pairId,sas});
    await page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    return pair.phoneId;
  }
  async function connectedLayout(page,viewport,dark=false,rtl=false){
    const q=page.locator('#remoteQuery');await q.waitFor({state:'visible'});
    assert.equal(await page.locator('#remoteSetup').isVisible(),false,'technical onboarding visible while connected');
    assert.equal(await page.locator('#remoteSettingsDialog').isVisible(),false);
    const layout=await page.evaluate(()=>({width:innerWidth,scroll:document.documentElement.scrollWidth,search:document.querySelector('#remoteSearch').getBoundingClientRect().top,controls:document.querySelector('#remoteQuery').getBoundingClientRect().height,dir:getComputedStyle(document.querySelector('#remotePanel')).direction,paper:getComputedStyle(document.documentElement).getPropertyValue('--paper').trim(),status:document.querySelector('#remoteStatus')?.textContent}));
    assert.ok(layout.scroll<=layout.width+1,'horizontal overflow');assert.ok(layout.search<viewport.height/3,'search buried below technical controls');assert.ok(layout.controls>=40,'small touch target');
    assert.equal(layout.dir,rtl?'rtl':'ltr');assert.equal(layout.paper,dark?'#142322':'#f7f8f4');
    assert.ok(layout.status&&layout.status.length<150);
    await page.locator('#remoteSettings').click();await page.locator('#remoteSettingsDialog').waitFor({state:'visible'});
    assert.equal(await page.locator('#remoteDisconnect').isVisible(),true);assert.equal(await page.locator('#remoteRevoke').isVisible(),true);
    assert.equal(await page.locator('#remoteClaimJson').isVisible(),false);
    // Escape is a keyboard dismissal; a touch user can also use explicit close.
    await page.locator('#remoteSettingsClose').click();await page.locator('#remoteSettingsDialog').waitFor({state:'hidden'});
    assert.equal(await q.isVisible(),true);
  }
  async function search(page,size=25){
    await page.locator('#remotePageSize').selectOption(String(size));
    await page.locator('#remoteField').selectOption('text');await page.locator('#remoteMode').selectOption('lexical');
    const prior=await page.evaluate(()=>window.fixture.probe.searches.length);
    await page.locator('#remoteQuery').fill('SyntheticOnboardingQuery');await page.locator('#remoteFind').click();
    await page.waitForFunction(({n,size})=>window.fixture.probe.searches.slice(n).some(s=>s.args.query==='SyntheticOnboardingQuery'&&s.args.field==='text'&&s.args.mode==='lexical'&&s.args.limit===size),{n:prior,size});
    const result=await page.evaluate(()=>window.fixture.probe.searches.at(-1));
    assert.equal(result.hits.length,size,'actual search hit count');
    try{await page.waitForFunction(size=>document.querySelectorAll('#remoteHits .open').length===size,size,{timeout:10000});}
    catch(error){const state=await page.evaluate(()=>({visible:!document.hidden,buttons:document.querySelectorAll('#remoteHits .open').length,searchVisible:!document.querySelector('#remoteSearch')?.closest('.remote-library')?.hidden,status:document.querySelector('#remoteStatus')?.textContent,count:document.querySelector('#remoteResultsTitle')?.textContent,recent:window.fixture.probe.searches.slice(-4).map(({args,hits,more,nextOffset,indexCounts,totalExact,total,offset,mode})=>({args,count:hits.length,more,nextOffset,indexCounts,totalExact,total,offset,mode}))}));throw Error('synthetic search DOM mismatch '+JSON.stringify(state));}
    return result;
  }
  async function assertReloadView(page,lang,pcId,size,at,count){
    const listed=(await listDevices(page)).find(d=>d.pcId===pcId);assert.ok(listed?.profileId);
    const viewPrefix='lp:knowledge:remote-view:v1:'+owner+':'+pcId;
    const viewKey=viewPrefix+':'+listed.profileId;
    assert.equal(await page.evaluate(key=>sessionStorage.getItem(key),viewPrefix),null,'unscoped legacy view must not survive');
    const saved=await page.evaluate(key=>JSON.parse(sessionStorage.getItem(key)||'null'),viewKey);
    assert.ok(saved,'last successful search view not saved');
    assert.equal(saved.query,'SyntheticOnboardingQuery');
    assert.equal(saved.field,'text');
    assert.equal(saved.offset,at);assert.equal(saved.limit,size);assert.equal(saved.mode,'lexical');assert.equal(saved.preferredMode,'lexical');
    // Verify no result data, source paths, titles, hashes or capability handles
    // in any persisted view. Exact query is intentionally allowed by request.
    const string=JSON.stringify(saved);
    assert.doesNotMatch(string,/SyntheticOnboardingTitle|SyntheticOnboardingPage|onboard-\d+\.txt|example\.invalid|"hits"|"handle"|"sha256"|"results"|"path"/);
    await page.reload();
    await page.waitForFunction(()=>!!window.fixture);
    await page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    try{await page.waitForFunction(({size,at})=>window.fixture.probe.searches.some(s=>s.args.query==='SyntheticOnboardingQuery'&&s.args.field==='text'&&s.args.mode==='lexical'&&s.args.limit===size&&s.args.offset===at),{size,at},{timeout:45000});}
    catch(error){const state=await page.evaluate(()=>({visible:!document.hidden,status:document.querySelector('#remoteStatus')?.textContent,searchVisible:!document.querySelector('#remoteSearch')?.closest('.remote-library')?.hidden,requests:window.fixture.probe.requests.slice(-20),searches:window.fixture.probe.searches.map(x=>({limit:x.args.limit,offset:x.args.offset,count:x.hits.length}))}));throw Error('reload view failed '+JSON.stringify({state,traffic:trafficSummary()}));}
    await page.waitForFunction(count=>document.querySelectorAll('#remoteHits .open').length===count,count);
    assert.equal(await page.locator('#remoteQuery').inputValue(),'SyntheticOnboardingQuery');
    assert.equal(await page.locator('#remoteField').inputValue(),'text');assert.equal(await page.locator('#remoteMode').inputValue(),'lexical');
    assert.equal(await page.locator('#remotePageSize').inputValue(),String(size));
    const range=new RegExp((at+1)+'\\s*[-\\u2013]\\s*'+(at+count));
    assert.match(await page.locator('#remoteResultsTitle').innerText(),range);
    assert.equal(await page.evaluate(()=>window.fixture.probe.requests.some(x=>x.endsWith('/claim')||x.endsWith('/pair/start'))),false);
    return viewKey;
  }
  try {
    assert.equal(makeCert.status,0,'fixture TLS certificate generation failed');
    await openRegistry();
    await execSql("PRAGMA foreign_keys=ON; CREATE TABLE users(id TEXT PRIMARY KEY, role TEXT NOT NULL); INSERT INTO users VALUES('synthetic-remote-a','learner'),('synthetic-remote-b','learner');"+fs.readFileSync(path.join(base,'migrations/151_knowledge_remote.sql'),'utf8'));
    attachRelay();
    server=https.createServer({key:fs.readFileSync(key),cert:fs.readFileSync(cert)},app);
    server.listen(0,'127.0.0.1');await once(server,'listening');origin='https://127.0.0.1:'+server.address().port;
    assert.notEqual(server.address().port,47839);
    browser=await chromium.launch({headless:true,channel:process.env.LP_CHROME_CHANNEL||'chromium'});
    const desktopId=makeSession(owner), mobileId=makeSession(owner), bobId=makeSession(otherOwner);
    const desktop=await device(desktopId,{width:1280,height:844},'en');
    assert.equal(await desktop.page.evaluate(async()=>{try{await window.fixture.transport.devices();return false;}catch(e){return e.message==='disabled';}}),true);
    enabled=true;
    worker=spawn('python',['-B','-u',path.join(__dirname,'knowledge-remote-onboarding-e2e-pc.py'),String(server.address().port),cert],{cwd:base,env:{...env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','ignore'],windowsHide:true});
    const ready=nextLine();lines=createInterface({input:worker.stdout});lines.on('line',line=>{const accept=pending.shift();if(accept)try{accept(JSON.parse(line));}catch{accept({error:true});}});
    const readyResult=await ready;assert.equal(readyResult.ready,true);const expected=readyResult.expected;for(const e of Object.values(expected))markers.push(e.sha256,e.file,e.title,e.body,e.title_ru);
    console.log('R1 fixture: synthetic index ready');
    const mobile=await device(mobileId,{width:390,height:844},'ru','light',true);
    assert.equal(await mobile.page.locator('#remoteQuery').isVisible(),false);
    await cmd('enable');
    const state=await snapshotWhen(x=>x.claimAvailable,'PC link code not available');
    assert.equal(state.claimSecret,null,'general status leaked claim secret');
    const claim=await claimData();assert.ok(claim?.claimSecret);
    const values={pcId:claim.pcId,claimId:claim.claimId,claimSecret:claim.claimSecret};
    const bob=await device(bobId,{width:390,height:844},'en');
    assert.deepEqual(await listDevices(bob.page),[]);
    assert.equal(await bob.page.evaluate(async v=>{try{await window.fixture.transport.claim(v);return false;}catch{return true;}},values),true);
    await mobile.page.bringToFront();
    await mobile.page.locator('#remoteClaimAdvanced').waitFor({state:'visible'});
    assert.equal(await mobile.page.locator('#remoteClaimJson').isVisible(),false);
    await mobile.page.locator('#remoteClaimAdvanced').click();
    await mobile.page.locator('#remoteClaimJson').waitFor({state:'visible'});
    await mobile.page.locator('#remoteClaimJson').fill('not valid');assert.equal(await mobile.page.locator('#remoteClaimSubmit').isEnabled(),false);
    assert.equal(await mobile.page.evaluate(()=>window.fixture.probe.requests.filter(x=>x.endsWith('/claim')).length),0);
    await mobile.page.locator('#remoteClaimJson').fill(JSON.stringify(values));
    await mobile.page.locator('#remoteClaimSubmit').click();
    await snapshotWhen(x=>x.claimPending,'PC approval was not requested');
    assert.equal(await mobile.page.locator('#remoteQuery').isVisible(),false);
    await cmd('approve_claim');
    await mobile.page.getByRole('button',{name:await label(mobile.page,'pair'),exact:true}).waitFor({state:'visible',timeout:45000});
    assert.equal(await mobile.page.locator('#remoteQuery').isVisible(),false,'registration skipped explicit phone pairing');
    const phoneMobile=await pairAndOpen(mobile.page);
    // The previous release is used only to create its real durable browser
    // pin. Remote search parity is a new-version behavior: exercise matching
    // current UI and transport assets after reload, not a mixed asset bundle.
    await mobile.page.goto(origin+'/fixture?lang=ru');
    await mobile.page.waitForFunction(()=>!!window.fixture);
    await mobile.page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    assert.equal(await mobile.page.evaluate(()=>window.fixture.probe.requests.some(x=>x.endsWith('/claim')||x.endsWith('/pair/start'))),false);
    await connectedLayout(mobile.page,{width:390,height:844});
    const first=await search(mobile.page);assert.equal(first.args.limit,25);assert.equal(first.offset,0);assert.equal(first.more,true);assert.equal(first.mode,'lexical');
    assert.equal(first.hits.length,25);assert.equal(first.totalExact,true);assert.equal(first.total,61);
    const item=Object.values(expected).find(x=>x.title===first.hits[0].title);assert.ok(item);
    const text=await mobile.page.locator('#remoteHits .remote-result').first().innerText();
    for(const wanted of [item.title_ru,item.title,item.author_ru,item.description_ru,'2024','SyntheticOnboardingSection'])assert.ok(text.includes(wanted),'missing metadata '+wanted);
    assert.ok(!(await mobile.page.locator('#remoteHits').innerText()).includes('example.invalid'),'private source URL exposed');
    assert.match(await mobile.page.locator('#remoteResultsTitle').innerText(),/1\s*[-\u2013]\s*25/);
    const beforeResize=await mobile.page.evaluate(()=>window.fixture.probe.searches.length);
    await mobile.page.locator('#remotePageSize').selectOption('50');
    await mobile.page.waitForFunction(n=>window.fixture.probe.searches.length>n,beforeResize);
    await mobile.page.waitForFunction(()=>document.querySelectorAll('#remoteHits .open').length===50);
    const fifty=await mobile.page.evaluate(()=>window.fixture.probe.searches.at(-1));assert.equal(fifty.args.limit,50);assert.equal(fifty.offset,0);
    assert.equal(fifty.hits.length,50);assert.equal(fifty.total,61);assert.equal(fifty.totalExact,true);
    const seen=new Set(fifty.hits.map(x=>x.title));
    assert.equal(seen.size,50);
    const previous=await mobile.page.evaluate(()=>window.fixture.probe.searches.length);
    await mobile.page.locator('#remoteNext').click();
    await mobile.page.waitForFunction(n=>window.fixture.probe.searches.length>n,previous);
    await mobile.page.waitForFunction(()=>document.querySelectorAll('#remoteHits .open').length===11);
    const last=await mobile.page.evaluate(()=>window.fixture.probe.searches.at(-1));
    assert.equal(last.offset,50);assert.equal(last.hits.length,11);assert.equal(last.more,false);assert.equal(last.total,61);
    for(const h of last.hits){assert.ok(!seen.has(h.title),'duplicate pagination result');seen.add(h.title);}
    assert.equal(seen.size,61);assert.equal(await mobile.page.locator('#remoteNext').isEnabled(),false);
    assert.match(await mobile.page.locator('#remoteResultsTitle').innerText(),/51\s*[-\u2013]\s*61/);
    const mobileViewKey=await assertReloadView(mobile.page,'ru',(await cmd('snapshot')).pcId,50,50,11);
    console.log('mobile 50/page 2 reload restored exact query/filter/mode/offset, no pairing');

    await mobile.page.locator('#remoteHits .open').first().click();
    await mobile.page.locator('#remoteReader').waitFor({state:'visible'});
    assert.match(await mobile.page.locator('.remote-paper').innerText(),/SyntheticOnboardingPage/);
    assert.equal(await mobile.page.locator('#remoteOriginal').isEnabled(),false);
    assert.equal(await mobile.page.locator('#remoteFilePrepare').isEnabled(),false);
    // Independently approve the desktop before existing-only PC restart:
    // the restored worker must not expand its approved phone set.
    // The phone and desktop acceptance scenarios share one loopback IP,
    // whereas independent real devices may not. Preserve the production
    // minute-window limits and wait a genuine window between scenarios (also
    // allows the old phone page's visibility-triggered session end to finish).
    // Do not reset counters, fake time, change grants or bypass rate checks.
    await desktop.page.bringToFront();
    console.log('onboarding mobile phase relay traffic '+JSON.stringify({relay:trafficSummary(),pc:await cmd('rate_counts')}));
    await sleep(65000);
    console.log('onboarding desktop phase starting relay traffic '+JSON.stringify({relay:trafficSummary(),pc:await cmd('rate_counts')}));
    await desktop.page.reload();await desktop.page.waitForFunction(()=>!!window.fixture);
    const phoneDesktop=await pairAndOpen(desktop.page);assert.notEqual(phoneDesktop,phoneMobile);
    await connectedLayout(desktop.page,{width:1280,height:844});
    const desk=await search(desktop.page);assert.equal(desk.hits.length,25);assert.equal(desk.hits[0].title,first.hits[0].title);
    const deskPrior=await desktop.page.evaluate(()=>window.fixture.probe.searches.length);
    await desktop.page.locator('#remoteNext').click();
    await desktop.page.waitForFunction(n=>window.fixture.probe.searches.length>n,deskPrior);
    await desktop.page.waitForFunction(()=>window.fixture.probe.searches.at(-1)?.offset===25);
    const desktopViewKey=await assertReloadView(desktop.page,'en',(await cmd('snapshot')).pcId,25,25,25);
    console.log('desktop 25/page 2 reload restored exact query/filter/mode/offset, no pairing');

    await mobile.page.bringToFront();
    // Actual prior-release pin, connected durable grant, private PC key
    // persisted only in injected synthetic vault. Recreate TLS relay registry
    // instance and restart the worker with existing-only one-shot resume,
    // without a live local-browser lease or any new claim.
    const pcBefore=(await cmd('snapshot')).pcId;
    const pinBefore=await mobile.page.evaluate(()=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('lp-knowledge-remote-v1',1);r.onerror=reject;r.onsuccess=()=>{const db=r.result,q=db.transaction('approved').objectStore('approved').getAll();q.onsuccess=()=>{const rows=q.result;db.close();resolve(rows.map(x=>({phoneId:x.phoneId,publicKey:x.signing.publicKey,privateExtractable:x.signing.privateKey.extractable})));};q.onerror=reject;};
    }));
    assert.equal(pinBefore.length,1);assert.equal(pinBefore[0].phoneId,phoneMobile);assert.equal(pinBefore[0].privateExtractable,false);
    await cmd('disable');await snapshotWhen(x=>!x.closing,'worker suspend did not complete');
    mounted.close();await closeRegistry();await openRegistry();await execSql('PRAGMA foreign_keys=ON;');attachRelay();
    const restored=await cmd('resume_existing');
    await snapshotWhen(x=>x.pcId===pcBefore&&x.phones?.includes(phoneMobile)&&x.phones?.includes(phoneDesktop)&&!x.claimAvailable,'existing-only restart did not restore previous PC and pin');
    assert.equal(restored.claimAvailable,false);assert.equal(restored.claimSecret,null);
    await mobile.page.emulateMedia({colorScheme:'dark'});await mobile.page.goto(origin+'/fixture?lang=he');
    await mobile.page.waitForFunction(()=>!!window.fixture);
    await mobile.page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    assert.equal(await mobile.page.locator('.remote-sas').isVisible(),false);
    const after=await mobile.page.evaluate(()=>new Promise((resolve,reject)=>{
      const r=indexedDB.open('lp-knowledge-remote-v1',1);r.onerror=reject;r.onsuccess=()=>{const db=r.result,q=db.transaction('approved').objectStore('approved').getAll();q.onsuccess=()=>{const rows=q.result;db.close();resolve(rows.map(x=>({phoneId:x.phoneId,publicKey:x.signing.publicKey,privateExtractable:x.signing.privateKey.extractable})));};q.onerror=reject;};
    }));
    assert.deepEqual(after,pinBefore);
    assert.equal(await mobile.page.evaluate(()=>window.fixture.probe.requests.some(x=>x.endsWith('/claim')||x.endsWith('/pair/start'))),false);
    console.log('existing 1145 browser pin and PC grant restored, no claim/pair flow');
    await connectedLayout(mobile.page,{width:390,height:844},true,true);
    await mobile.page.waitForFunction(()=>window.fixture.probe.searches.some(s=>s.args.query==='SyntheticOnboardingQuery'&&s.args.offset===50&&s.args.limit===50));
    const hebrew=await search(mobile.page);assert.equal(hebrew.hits.length,25);
    assert.ok(await mobile.page.locator('#remoteHits .open').first().innerText());
    // Explicit management disconnect persists across reload in this tab; the
    // automatic reconnect must not undo a user action.
    await mobile.page.locator('#remoteSettings').click();await mobile.page.locator('#remoteDisconnect').click();
    await mobile.page.locator('#remoteQuery').waitFor({state:'hidden'});
    await mobile.page.reload();await mobile.page.waitForFunction(()=>!!window.fixture);
    const connectLabel=await label(mobile.page,'connect');
    await mobile.page.getByRole('button',{name:connectLabel,exact:true}).waitFor({state:'visible'});
    assert.equal(await mobile.page.locator('#remoteQuery').isVisible(),false);
    assert.equal(await mobile.page.evaluate(key=>sessionStorage.getItem(key),mobileViewKey),null);
    assert.equal(await mobile.page.evaluate(()=>window.fixture.probe.requests.some(x=>x.endsWith('/session/start'))),false);
    await mobile.page.getByRole('button',{name:connectLabel,exact:true}).click();
    await mobile.page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    await search(mobile.page);assert.ok(await mobile.page.evaluate(key=>sessionStorage.getItem(key),mobileViewKey));
    // Revoke removes this device, not the independent desktop. Automatic
    // reconnect cannot resurrect revoked browser trust.
    mobile.page.once('dialog',dialog=>dialog.accept());
    await mobile.page.locator('#remoteSettings').click();await mobile.page.locator('#remoteRevoke').click();
    await mobile.page.locator('#remoteQuery').waitFor({state:'hidden'});
    await snapshotWhen(x=>!x.phones?.includes(phoneMobile)&&x.phones?.includes(phoneDesktop),'phone revoke failed');
    await mobile.page.reload();await mobile.page.waitForFunction(()=>!!window.fixture);
    await mobile.page.getByRole('button',{name:await label(mobile.page,'pair'),exact:true}).waitFor({state:'visible'});
    assert.equal(await mobile.page.locator('#remoteQuery').isVisible(),false);
    assert.equal(await mobile.page.evaluate(key=>sessionStorage.getItem(key),mobileViewKey),null);
    assert.equal(await mobile.page.evaluate(()=>window.fixture.probe.requests.some(x=>x.endsWith('/session/start')||x.endsWith('/pair/start'))),false);
    await desktop.page.bringToFront();await desktop.page.reload();await desktop.page.waitForFunction(()=>!!window.fixture);
    await desktop.page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    // Same browser tab switches account (synthetic auth fixture). Existing
    // owner-specific view cannot be adopted by the other owner, and is erased.
    assert.ok(await desktop.page.evaluate(key=>sessionStorage.getItem(key),desktopViewKey));
    const authBefore=auths.get(desktopId);
    auths.set(desktopId,{...authBefore,user:{id:otherOwner,role:'learner'}});
    await desktop.page.reload();await desktop.page.waitForFunction(()=>!!window.fixture);
    assert.equal(await desktop.page.locator('#remoteQuery').isVisible(),false);
    assert.equal(await desktop.page.evaluate(key=>sessionStorage.getItem(key),desktopViewKey),null);
    assert.equal(await desktop.page.evaluate(()=>window.fixture.probe.requests.some(x=>x.endsWith('/session/start')||x.endsWith('/pair/start'))),false);
    auths.set(desktopId,authBefore);
    await desktop.page.reload();await desktop.page.waitForFunction(()=>!!window.fixture);
    await desktop.page.locator('#remoteQuery').waitFor({state:'visible',timeout:45000});
    await cmd('disable');
    // Confirmed PC shutdown can now scrub the browser before a new search can
    // be clicked. If it is still visible, attempt the same user search; if
    // shutdown wins that race, require the actual hidden state instead.
    if(await desktop.page.locator('#remoteQuery').isVisible()){
      try{await desktop.page.locator('#remoteQuery').fill('SyntheticOnboardingQuery',{timeout:1500});await desktop.page.locator('#remoteFind').click({timeout:1500});}
      catch(error){if(await desktop.page.locator('#remoteQuery').isVisible())throw error;}
    }
    await desktop.page.locator('#remoteQuery').waitFor({state:'hidden',timeout:45000});
    assert.equal(await desktop.page.locator('#remoteHits').innerText(),'');
    enabled=false;
    console.log('R2 onboarding fixture: 61 indexed records, real cold claim, explicit phone+desktop pairing, mobile RTL/dark, 25 then 50+11 pagination, settings separation, offline scrub');
    checkRegistryContents();
    assert.deepEqual(violations,[],'fixture observed private plaintext or unexpected activity');
  } finally {
    console.log('onboarding final relay traffic '+JSON.stringify(trafficSummary()));
    if(worker){worker.stdin.end(JSON.stringify({action:'stop'})+'\n');if(worker.exitCode===null)await Promise.race([once(worker,'exit'),sleep(6500)]);if(worker.exitCode===null)worker.kill();lines?.close();}
    if(browser)await browser.close();
    mounted?.close();
    if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
    if(registryDb)await closeRegistry();
    assert.equal(path.dirname(fs.realpathSync(dir)),parent);assert.ok(path.basename(dir).startsWith('lp-remote-e2e-'));fs.rmSync(dir,{recursive:true,force:true});
  }
});
