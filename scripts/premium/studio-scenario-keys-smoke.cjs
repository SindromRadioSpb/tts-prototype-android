'use strict';
// Fresh profile and fake keys. This test never reaches Google or a live account.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const root=path.resolve(__dirname,'../..');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'studio-key-scenarios-'));
const out=path.join(root,'.tmp/spoken-browser');
const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env:smokeServerEnv(dir,0),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
const fake={studio:'AIzaFIXTURE_STUDIO_0001',file:'AIzaFIXTURE_AUDIO_0002',live:'AQ.test_LIVE_0003',tts:'AIzaFIXTURE_SYNTH_0004',translation:'AIzaFIXTURE_TRANS_0005'};
const slots=['v3.geminiApiKey','v3.geminiAsrKey','lp.speaking.liveKey.v1','v3.gcpTtsApiKey','v3.gcpTranslateApiKey'];
const keys=page=>page.evaluate(slots=>slots.map(k=>localStorage.getItem(k)),slots);
let browser;
(async()=>{
 fs.mkdirSync(out,{recursive:true});
 const base='http://127.0.0.1:'+await waitForSmokeServer(child,30000);
 await waitForSmokeHealth(base,{timeoutMs:30000});
 browser=await chromium.launch({channel:process.env.LP_BROWSER_CHANNEL||'chrome'});
 for(const [lang,width] of [['ru',1366],['ru',380],['he',380],['en',390]]){
   const context=await browser.newContext({viewport:{width,height:940},serviceWorkers:'block'});
   const auth=[],errors=[];
   let mic=0;
   await context.exposeBinding('testMicrophone',()=>{mic++;});
   await context.addInitScript(({lang,slots,fake})=>{
     if(window!==window.top)return;
     localStorage.setItem('app.locale',lang);
     if(!sessionStorage.getItem('fixture')) {
       sessionStorage.setItem('fixture','1');
       if (!localStorage.getItem(slots[0])) slots.forEach((s,i)=>localStorage.setItem(s,Object.values(fake)[i]));
     }
     navigator.mediaDevices.getUserMedia=()=>{window.testMicrophone();return Promise.reject(new Error('Unexpected microphone'));};
     const Original=window.WebSocket;
     window.WebSocket=class {
       constructor(url){
         if(!String(url).startsWith('wss://generativelanguage.googleapis.com/'))return new Original(url);
         setTimeout(()=>this.onopen(),10);
       }
       send(raw) {
         if(!JSON.parse(raw).setup)throw new Error('Unexpected audio or activity');
         if(window.rejectLive) return this.onclose({code:1011,reason:'Your prepayment credits are depleted. Please go to AI Studio'});
         this.onmessage({data:'{"setupComplete":{}}'});
       }
       close(){this.onclose?.({code:1000});}
     };
   },{lang,slots,fake});
   await context.route('**/*',r=>{
     const url=r.request().url(), headers={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'GET, POST, OPTIONS'};
     if(url.startsWith(base+'/')||url.startsWith('blob:'))return r.continue();
     if(url.startsWith('https://generativelanguage.googleapis.com/')){
       if(r.request().method()!=='OPTIONS')auth.push([new URL(url).pathname,r.request().headers()['x-goog-api-key']]);
       return r.fulfill({status:200,headers,json:{name:'fixture-token',models:[]}});
     }
     return r.abort();
   });
   const p=await context.newPage();
   p.setDefaultTimeout(8000);
   p.on('pageerror',e=>errors.push(e.message.slice(0,150)));
   try{
     await p.goto(base+'/',{waitUntil:'domcontentloaded',timeout:45000});
     await p.waitForFunction(()=>!!window.StudioImport && !!window.LiveKeySettings);
     await p.evaluate(()=>{for(const id of ['v3OnboardingModal','v3Phase6Modal']) document.getElementById(id)?.remove();});
     const card=p.locator('#classicKeysCard');
     await card.waitFor({state:'visible'});
     if(!await card.evaluate(d=>d.open))await p.click('#classicKeysCard>summary');
     assert.equal(await card.locator('details.lk-row').count(),5);
     assert.equal(await card.locator('input[data-api-entry][autocomplete="new-password"]').count(),5);
     if(!await p.locator('#providerSelect').isVisible())await p.click('#classicTranslationCard > summary');
     await p.locator('#providerSelect').selectOption('assistant');
     const signin=p.locator('dialog.lp-assistant-signin[open]');
     await signin.waitFor({timeout:3000}).catch(()=>{});
     if (await signin.count()) await p.keyboard.press('Escape');
     await signin.waitFor({state:'hidden'});
     assert.equal(await card.locator('details.lk-row>summary:visible').count(),5);
     assert.deepEqual(await keys(p),Object.values(fake));
     await card.scrollIntoViewIfNeeded();
     await card.screenshot({path:path.join(out,'keys-'+lang+width+'.png')});
     const fits=async()=>assert.ok(await card.evaluate(n=>n.scrollWidth<=n.clientWidth+2));
     await fits();
     await p.click('#liveKeyGroup > summary');
     await p.click('#liveKeyCheck');
     await p.waitForFunction(()=>document.querySelector('#liveKeyFeedback').textContent.length>0 && !document.querySelector('#liveKeyCheck').disabled);
     assert.equal(auth.filter(x=>x[0].endsWith('auth_tokens')).at(-1)[1],fake.live);
     assert.equal(mic,0);
     await p.locator('#liveKeyGroup').screenshot({path:path.join(out,'live-'+lang+width+'.png')});
     await fits();
     if(lang==='ru' && width===1366){
       const nBefore=auth.length;
       await p.evaluate(()=>{
         for (const id of ['v3ImportAsrKey','geminiApiKeyInput','gcpTtsApiKeyInput','gcpTranslateApiKeyInput','liveKeyInput']) {
           const field=document.getElementById(id), original=field.matches;
           field.value='AQ.fake_unwanted_autofill';
           field.matches=sel=>sel===':autofill' || original.call(field,sel);
           field.dispatchEvent(new Event('input',{bubbles:true}));
           if (field.value) throw new Error('Autofill survived');
           field.matches=original;
         }
         document.getElementById('v3ImportAsrKey').value='ordinary-non-key';
         StudioImport.saveAsrKey();
       });
       assert.deepEqual(await keys(p),Object.values(fake));
       assert.equal(auth.length,nBefore);
       await p.evaluate(()=>window.rejectLive=true);
       await p.fill('#liveKeyInput','AQ.test_BAD_0006');await p.click('#liveKeySave');
       await p.waitForFunction(()=>document.querySelector('#liveKeyFeedback').textContent.includes('предоплата'));
       assert.deepEqual(await keys(p),Object.values(fake));
       await p.evaluate(()=>window.rejectLive=false);
       await p.fill('#liveKeyInput',fake.file);await p.click('#liveKeySave');
       await p.waitForFunction(()=>!document.querySelector('#liveKeyInput').value);
       assert.deepEqual(await keys(p),[fake.studio,fake.file,fake.file,fake.tts,fake.translation]);
       await p.click('#studioFileKey>summary');
       const file2='AQ.test_FILE_0007';
       await p.fill('#v3ImportAsrKey',file2);
       await p.click('#studioFileKeySlot button:first-of-type');
       await p.waitForFunction(()=>document.querySelector('#v3ImportAsrKeyState').classList.contains('ok'));
       assert.deepEqual(await keys(p),[fake.studio,file2,fake.file,fake.tts,fake.translation]);
       await p.evaluate(()=>{StudioImport.open();StudioImport.switchTab('file')});
       await p.locator('#v3ImportAudio').setInputFiles(path.join(root,'scripts/premium/fixtures/ingest/audio/he-sample.mp3'));
       await p.waitForSelector('#v3ImportAudioInfo:not([hidden])',{timeout:18000});
       if(!await p.locator('#v3ImportAsrKeyBox').evaluate(d=>d.open))await p.click('#v3ImportAsrKeyBox>summary');
       await p.waitForSelector('#importFileKeySlot #v3ImportAsrKey');
       assert.equal(await p.locator('#v3ImportAsrKey').count(),1);
       await p.fill('#v3ImportAsrKey',fake.file);await p.click('#importFileKeySlot button:first-of-type');
       await p.waitForFunction(()=>document.querySelector('#v3ImportAsrKeyState').classList.contains('ok'));
       assert.equal(await p.locator('#v3ImportAudioInfo').isVisible(),true);
       await p.evaluate(()=>StudioImport.close());
       await p.waitForSelector('#studioFileKeySlot #v3ImportAsrKey',{state:'attached'});
       const s=await context.newPage();
       await s.goto(base+'/speaking.html',{waitUntil:'domcontentloaded'});
       await s.evaluate(()=>{document.querySelector('.workspace').hidden=false;});
       await s.click('#cloud > summary');
       await s.click('#liveKeyGroup>summary');
       await s.click('#liveKeyCheck');
       await s.waitForFunction(()=>document.querySelector('#liveKeyFeedback').textContent.includes('установлено'));
       assert.equal(auth.filter(x=>x[0].endsWith('auth_tokens')).at(-1)[1],fake.file);
       await s.click('#liveKeyClear');
       await p.waitForFunction(()=>document.querySelector('#liveKeySource').textContent.includes('0001'));
       assert.deepEqual(await keys(s),[fake.studio,fake.file,null,fake.tts,fake.translation]);
       await s.click('#liveKeyCheck');
       await s.waitForFunction(()=>document.querySelector('#liveKeyFeedback').textContent.includes('установлено'));
       assert.equal(auth.filter(x=>x[0].endsWith('auth_tokens')).at(-1)[1],fake.studio);
       await s.close();
     }
     assert.equal(mic,0);assert.deepEqual(errors,[]);
     console.log(lang,width,'OK');
   }catch(e){
     await p.screenshot({path:path.join(out,'keys-failure.png')});
     console.log('test failure',lang,width,errors,(await p.locator('#classicKeysCard').innerText({timeout:500}).catch(()=>'')).slice(0,300));
     throw e;
   }finally{await context.close();}
 }
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{
 if(browser)await browser.close();
 if(child.exitCode===null){const ended=new Promise(r=>child.once('exit',r));child.kill();await ended;}
 fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
});
