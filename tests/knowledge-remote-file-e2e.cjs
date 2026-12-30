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
// Separate relay instances ensure production per-account file-open quotas are
// exercised without fixture overrides. Optional 64MiB uses the identical cap.
const modes=(process.env.LP_TEST_FILE_MODE||'small,multi').split(',');
for(const mode of modes)test('synthetic HTTPS R2: '+mode, {timeout: 300000}, async () => {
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
  app.get('/fixture',(req,res)=>res.type('html').send('<!doctype html><html lang="en"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/css/knowledge-engine.css"><body><main id="root"></main><script type="module" src="/fixture.mjs"></script></body></html>'));
  app.get('/fixture.mjs',(req,res)=>res.type('text/javascript').send(`
    import {mountRemoteLibrary} from '/js/knowledge/remote-ui.mjs';
    import {createRemoteTransport} from '/js/knowledge/remote-transport.mjs';
    const a=await fetch('/api/auth/me').then(r=>r.json());if(a.user){const owner=a.user.id;
    const verifyOwner=async()=>{try{const r=await fetch('/api/auth/me',{cache:'no-store'});return r.ok&&(await r.json()).user?.id===owner;}catch{return false;}};
    const probe={events:[],pause:false,pauseAfter:false,release:null,rasters:[],revoked:[],files:[],heapPeak:0};
    const create=URL.createObjectURL.bind(URL),revoke=URL.revokeObjectURL.bind(URL);
    URL.createObjectURL=blob=>{const url=create(blob);probe.rasters.push({url,mime:blob.type,bytes:blob.size});return url;};
    URL.revokeObjectURL=url=>{probe.revoked.push(url);revoke(url);};
    const fetcher=async(path,options)=>{
      const isPull=String(path).endsWith('/file-pull');
      if(isPull){
        const args=JSON.parse(options.body);
        if(args.expectedIndex>0&&probe.pause){probe.events.push({op:'paused'});await new Promise(resolve=>{probe.release=resolve;});}
      }
      if(String(path).endsWith('/file-ack'))probe.events.push({op:'ack'});
      const r=await fetch(path,options);
      if(isPull&&r.status===200){probe.events.push({op:'batch',bytes:Number(r.headers.get('content-length'))||0});probe.heapPeak=Math.max(probe.heapPeak,performance.memory?.usedJSHeapSize||0);if(probe.pauseAfter&&JSON.parse(options.body).expectedIndex>0){probe.events.push({op:'paused'});await new Promise(resolve=>{probe.release=resolve;});}}
      return r;
    };
    const transport=createRemoteTransport({owner,verifyOwner,fetcher});
    const send=transport.request.bind(transport);
    transport.request=async(op,args,options)=>{
      const result=await send(op,args,options);
      if(op.startsWith('file_'))probe.events.push({op});
      return result;
    };
    const dl=transport.downloadFile.bind(transport);
    transport.downloadFile=async(...args)=>{
      try{
      const result=await dl(...args);
      // Test-only async SHA of completed Blob, never a partial file or buffer
      // held in persistent storage. Do not modify production return object.
      const record={filename:result.filename,bytes:result.blob.size,mime:result.blob.type};
      probe.files.push(record);
      result.blob.arrayBuffer().then(bytes=>crypto.subtle.digest('SHA-256',bytes)).then(value=>{record.sha256=[...new Uint8Array(value)].map(x=>x.toString(16).padStart(2,'0')).join('');});
      return result;
      }finally{probe.events.push({op:'download-settled'});}
    };
    const controller=mountRemoteLibrary({root:document.querySelector('#root'),owner,lang:'en',verifyOwner,transport});
    window.fixture={controller,transport,probe};controller.activate();}`));
  app.get(/^\/js\/knowledge\/(?:remote-[a-z-]+|lesson|whole-document-order|document-plan|catalog)\.mjs$/,(req,res)=>res.type('text/javascript').sendFile(path.join(base,'public',req.path)));
  app.get('/css/knowledge-engine.css',(_req,res)=>res.sendFile(path.join(base,'public/css/knowledge-engine.css')));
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
  async function snapshotWhen(predicate, label){
    for(let i=0;i<120;i++){const s=await cmd('snapshot');if(predicate(s))return s;await sleep(250);}
    throw Error(label);
  }
  async function device(id,viewport){
    const context=await browser.newContext({viewport,ignoreHTTPSErrors:true,serviceWorkers:'block',locale:'en-US',acceptDownloads:true});
    await context.addCookies([{name:'fixtureSid',value:id,url:origin,httpOnly:true,secure:true,sameSite:'Strict'}]);
    await context.route('**/*',route=>{if(new URL(route.request().url()).origin!==origin){violations.push('external request');return route.abort();}return route.continue();});
    const page=await context.newPage();page.on('pageerror',()=>violations.push('browser error'));await page.goto(origin+'/fixture');
    await page.waitForFunction(()=>!!window.fixture);return {context,page};
  }
  // Inspect server listing independently of the transport's view lifecycle
  // (which may legitimately abort an inspection when visibility changes).
  async function listDevices(page){return page.evaluate(async()=>{
    const a=await fetch('/api/auth/me',{cache:'no-store'}).then(r=>r.json());
    const r=await fetch('/api/knowledge-remote/v1/devices',{method:'POST',headers:{'Content-Type':'application/json','X-LP-CSRF':a.csrf},body:'{}'});
    if(!r.ok)throw Error('fixture listing failed');return (await r.json()).devices;
  });}
  async function closeReader(page){
    const reader=page.locator('#remoteReader');
    if(await reader.isVisible()){
      await reader.getByRole('button',{name:'Close',exact:true}).click();
      await reader.waitFor({state:'hidden'});
    }
  }
  // Search preferences are now deliberately persisted per owner/device/profile.
  // Permit only the exact approved fixture query in that six-field view; reject
  // all source text, hashes, handles, metadata and other storage locations.
  async function checkedStorage(page,allowedQueries){
    const value=await page.evaluate(()=>({local:{...localStorage},session:{...sessionStorage},url:location.href}));
    const prefix='lp:knowledge:remote-view:v1:'+encodeURIComponent(owner)+':';
    for(const [key,raw] of Object.entries(value.session)){
      if(!key.startsWith(prefix))continue;
      assert.match(key.slice(prefix.length),/^[a-f0-9]{32}:[a-f0-9]{32}$/);
      const view=JSON.parse(raw);assert.deepEqual(Object.keys(view).sort(),['field','limit','mode','offset','preferredMode','query']);
      assert.ok(allowedQueries.includes(view.query),'unexpected saved view query');
      assert.ok(['','all','text','title','author'].includes(view.field));assert.ok(['lexical','semantic','hybrid'].includes(view.mode));assert.ok(['lexical','semantic','hybrid'].includes(view.preferredMode));
      assert.ok([25,50].includes(view.limit));assert.ok(Number.isSafeInteger(view.offset)&&view.offset>=0&&view.offset<=1000000&&view.offset%view.limit===0);
      // Remove only the explicitly allowed synthetic query from a copy, not
      // actual browser data; other fields still checked for plaintext markers.
      value.session[key]=JSON.stringify({...view,query:''});
    }
    return JSON.stringify(value);
  }
  async function pairAndOpen(page){
    console.log('R1 fixture: independent pairing');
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
  async function searchAndOpen(page, item){
    await closeReader(page);
    await page.locator('#remoteField').selectOption('title');await page.locator('#remoteQuery').fill(item.query);await page.locator('#remoteFind').click();
    await page.locator('#remoteHits .open').filter({hasText:item.title}).first().waitFor({state:'visible',timeout:35000});
    await page.locator('#remoteHits .open').filter({hasText:item.title}).first().click();
    await page.locator('#remoteReader').waitFor({state:'visible',timeout:35000});
    assert.ok((await page.locator('#remoteReader').innerText()).includes(item.visible));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'viewport horizontal overflow');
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
    const desktop=await device(desktopId,{width:1280,height:800});
    assert.equal(await desktop.page.evaluate(async()=>{try{await window.fixture.transport.devices();return false;}catch(e){return e.message==='disabled';}}),true);
    enabled=true;
    worker=spawn('python',['-B','-u',path.join(__dirname,'knowledge-remote-file-e2e-pc.py'),String(server.address().port),cert,...(mode==='large'?['large']:[])],{cwd:base,env:{...env,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1'},stdio:['pipe','pipe','ignore'],windowsHide:true});
    const ready=nextLine();lines=createInterface({input:worker.stdout});lines.on('line',line=>{const accept=pending.shift();if(accept)try{accept(JSON.parse(line));}catch{accept({error:true});}});
    const readyResult=await ready;assert.equal(readyResult.ready,true);const expected=readyResult.expected;for(const e of Object.values(expected))markers.push(e.sha256,e.filename,e.title);
    console.log('R1 fixture: synthetic index ready');
    await cmd('enable');
    const claim=await snapshotWhen(x=>x.claimId&&x.claimSecret,'PC link code not available');
    const values={pcId:claim.pcId,claimId:claim.claimId,claimSecret:claim.claimSecret};
    const bob=await device(bobId,{width:390,height:844});
    assert.deepEqual(await listDevices(bob.page),[]);
    assert.equal(await bob.page.evaluate(async v=>{try{await window.fixture.transport.claim(v);return false;}catch{return true;}},values),true);
    await desktop.page.evaluate(v=>window.fixture.transport.claim(v),values);
    console.log('R1 fixture: owner claim received');
    await snapshotWhen(x=>x.claimPending,'PC approval not requested');
    await cmd('approve_claim');
    await snapshotWhen(x=>!x.claimPending,'PC never approved link');
    let listed=[];
    for(let i=0;i<20&&!listed.length;i++){listed=await listDevices(desktop.page);if(!listed.length)await sleep(500);}
    assert.equal(listed.length,1);
    const phoneDesktop=await pairAndOpen(desktop.page);
    const mobile=await device(mobileId,{width:390,height:844});
    const phoneMobile=await pairAndOpen(mobile.page);
    assert.notEqual(phoneDesktop,phoneMobile);
    assert.deepEqual(await listDevices(bob.page),[]);
    const one=(await listDevices(mobile.page))[0];
    assert.equal(await bob.page.evaluate(async pcId=>{const a=await fetch('/api/auth/me').then(r=>r.json());const x=await fetch('/api/knowledge-remote/v1/revoke',{method:'POST',headers:{'Content-Type':'application/json','X-LP-CSRF':a.csrf},body:JSON.stringify({pcId})});return x.status;},one.pcId),404);
    await searchAndOpen(mobile.page,expected.multi);
    assert.equal(await mobile.page.locator('#remoteFilePrepare').isEnabled(),false);
    assert.deepEqual(await mobile.page.evaluate(()=>window.fixture.probe.events),[]);
    // Separate server gate and separate PC consent.
    await cmd('file_allow',{allowed:true});
    if(mode==='small'){
      const denied=await mobile.page.evaluate(async()=>{
        const t=window.fixture.transport,info=await t.request('status',{});let error;
        try{await t.request('file_prepare',{handle:'a'.repeat(32)});}catch(e){error=e.message;}
        return {pcPermission:info.canDownload,serverEnabled:info.serverFileEnabled,error};
      });
      assert.deepEqual(denied,{pcPermission:true,serverEnabled:false,error:'file-server-disabled'});
      assert.equal(await mobile.page.locator('#remoteFilePrepare').isEnabled(),false);
      assert.equal(await mobile.page.locator('#remoteFileConfirm').isVisible(),false);
      assert.match(await mobile.page.locator('#remoteFileHint').textContent(),/disabled on the server/);
    }
    fileEnabled=true;
    await searchAndOpen(mobile.page,expected.multi);
    await mobile.page.waitForFunction(()=>!document.querySelector('#remoteFilePrepare').disabled,{},{timeout:45000});
    // Manifest alone must not release binary content.
    await mobile.page.locator('#remoteFilePrepare').click();
    await mobile.page.locator('#remoteFileConfirm').waitFor({state:'visible'});
    assert.equal(mounted.relay.stats().filePendingBytes,0);
    assert.equal(mounted.relay.stats().fileTransfers,0);
    assert.deepEqual(await mobile.page.evaluate(()=>window.fixture.probe.files),[]);
    await mobile.page.locator('#remoteFileCancel').click();
    await mobile.page.waitForFunction(()=>!document.querySelector('#remoteFilePrepare').disabled);
    async function prepare(item){
      await searchAndOpen(mobile.page,item);
      await mobile.page.evaluate(()=>{const p=window.fixture.probe;p.events=[];p.files=[];p.heapPeak=0;});
      await mobile.page.locator('#remoteFilePrepare').click();
      await mobile.page.locator('#remoteFileConfirm').waitFor({state:'visible',timeout:45000});
    }
    async function complete(item){
      await prepare(item);
      assert.equal(await mobile.page.locator('#remoteFileSave').isVisible(),false);
      let peak=process.memoryUsage().rss,baseline=peak,wirePeak=0,pendingPeak=0;
      const timer=setInterval(()=>{
        peak=Math.max(peak,process.memoryUsage().rss);
        const q=mounted.relay.stats();pendingPeak=Math.max(pendingPeak,q.filePendingBytes||0);
        wirePeak=Math.max(wirePeak,(q.filePendingBytes||0)+(q.fileIngressBytes||0)+(q.fileOutboundBytes||0));
      },50);
      const started=Date.now();
      console.log('R2 fixture: confirming '+item.bytes+' synthetic bytes');
      try{
        await mobile.page.locator('#remoteFileConfirm').click();
        for(let poll=0;;poll++){
          if(await mobile.page.locator('#remoteFileSave').isVisible())break;
          if(poll%10===0){
            const progress=await mobile.page.evaluate(()=>({batches:window.fixture.probe.events.filter(x=>x.op==='batch').length,reader:!document.querySelector('#remoteReader')?.hidden,status:document.querySelector('#remoteFileStatus')?.textContent||''}));
            if(!progress.reader||/failed|could not|expired|cancelled|unable/i.test(progress.status))throw Error('file completion failed; received batches='+progress.batches);
            if(item.bytes>=64*1024*1024)console.log('R2 large fixture batches received: '+progress.batches);
          }
          if(Date.now()-started>260000)throw Error('file completion timeout');await sleep(1000);
        }
        await mobile.page.waitForFunction(()=>!!window.fixture.probe.files.at(-1)?.sha256,{},{timeout:30000});
      }finally{clearInterval(timer);}
      const took=Date.now()-started;
      const measured=await mobile.page.evaluate(()=>({file:window.fixture.probe.files.at(-1),events:window.fixture.probe.events,heapPeak:window.fixture.probe.heapPeak}));
      assert.equal(measured.file.bytes,item.bytes);assert.equal(measured.file.sha256,item.sha256);assert.equal(measured.file.filename,item.filename);assert.equal(measured.file.mime,'application/octet-stream');
      const batches=measured.events.filter(x=>x.op==='batch');
      assert.equal(batches.length,Math.ceil(item.bytes/(8*262144)));assert.ok(batches.every(x=>x.bytes<=2097378));assert.ok(took<600000);assert.ok(pendingPeak<=2097378);assert.ok(wirePeak<=16*1024*1024);
      const downloadPromise=mobile.page.waitForEvent('download');await mobile.page.locator('#remoteFileSave').click();
      const download=await downloadPromise;assert.equal(download.suggestedFilename(),item.filename);
      const saved=await download.path();assert.equal(fs.statSync(saved).size,item.bytes);
      const hash=crypto.createHash('sha256');for await(const part of fs.createReadStream(saved))hash.update(part);assert.equal(hash.digest('hex'),item.sha256);
      await download.delete();
      console.log('R2 measured '+item.bytes+' bytes, '+batches.length+' batches, '+took+' ms; relay RSS delta peak '+Math.max(0,peak-baseline)+', JS heap sampled '+measured.heapPeak+', protocol buffer sampled '+wirePeak);
      assert.equal(mounted.relay.stats().filePendingBytes,0);
    }
    async function pauseTransfer(){
      await prepare(expected.multi);
      await mobile.page.evaluate(after=>{window.fixture.probe.pause=!after;window.fixture.probe.pauseAfter=after;},mode==='account-after-pull');
      await mobile.page.locator('#remoteFileConfirm').click();
      await mobile.page.waitForFunction(()=>window.fixture.probe.events.some(x=>x.op==='paused'),{},{timeout:45000});
      assert.equal(await mobile.page.locator('#remoteFileSave').isVisible(),false);
      assert.deepEqual(await mobile.page.evaluate(()=>window.fixture.probe.files),[]);
    }
    async function release(){await mobile.page.evaluate(()=>{window.fixture.probe.pause=false;window.fixture.probe.pauseAfter=false;window.fixture.probe.release?.();});}
    if(mode==='small'){await complete(expected.tiny);await complete(expected.boundary);}
    else if(mode==='large'){await complete(expected.large);}
    else{
      if(mode==='multi')await complete(expected.multi);
      await pauseTransfer();
      const settledBefore=await mobile.page.evaluate(()=>window.fixture.probe.events.filter(x=>x.op==='download-settled').length);
      if(mode==='multi'||mode==='cancel')await mobile.page.locator('#remoteFileCancel').click();
      else if(mode==='revoke')await cmd('revoke_phone',{phoneId:phoneMobile});
      else if(mode==='offline')await cmd('disable');
      else if(mode==='hide')await mobile.page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));
      else if(mode==='account'||mode==='account-after-pull')auths.delete(mobileId);
      else if(mode==='consent')await cmd('file_allow',{allowed:false});
      else throw Error('unknown test mode');
      const ackBefore=await mobile.page.evaluate(()=>window.fixture.probe.events.filter(x=>x.op==='ack').length);
      await release();
      await mobile.page.waitForFunction(before=>window.fixture.probe.events.filter(x=>x.op==='download-settled').length>before,settledBefore,{timeout:60000});
      for(let i=0;i<100&&mounted.relay.stats().fileTransfers;i++)await sleep(300);
      assert.equal(mounted.relay.stats().fileTransfers,0,'interrupted transfer slot survived');
      assert.equal(mounted.relay.stats().filePendingBytes,0);
      assert.equal(await mobile.page.locator('#remoteFileSave').isVisible(),false);
      assert.deepEqual(await mobile.page.evaluate(()=>window.fixture.probe.files),[]);
      if(mode==='account-after-pull')assert.equal(await mobile.page.evaluate(()=>window.fixture.probe.events.filter(x=>x.op==='ack').length),ackBefore,'stale cookie accepted a binary batch after the protected response');
    }
    await cmd('disable');fileEnabled=false;enabled=false;
    const storage=await checkedStorage(mobile.page,['',...Object.values(expected).map(x=>x.query)]);
    assert.ok(!leaked(storage));
    checkRegistryContents();
    assert.deepEqual(violations,[],'fixture observed private plaintext or unexpected activity');
  } finally {
    if(worker){worker.stdin.end(JSON.stringify({action:'stop'})+'\n');if(worker.exitCode===null)await Promise.race([once(worker,'exit'),sleep(6500)]);if(worker.exitCode===null)worker.kill();lines?.close();}
    if(browser)await browser.close();
    mounted?.close();
    if(server){server.closeAllConnections();await new Promise(r=>server.close(r));}
    if(registryDb)await closeRegistry();
    assert.equal(path.dirname(fs.realpathSync(dir)),parent);assert.ok(path.basename(dir).startsWith('lp-remote-e2e-'));fs.rmSync(dir,{recursive:true,force:true});
  }
});
