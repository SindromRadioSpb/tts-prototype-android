'use strict';
// Isolated real Chromium touch viewport. No actual iPhone, account or PC access.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:3,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[],network=[];
  page.on('pageerror',e=>errors.push(e.message));
  page.on('dialog',d=>d.accept());
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());assert.equal(u.origin,'https://fixture.invalid');
   network.push(u.pathname);
   if(u.pathname==='/'||u.pathname==='/away')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="local"><label>Local fixture<input id="local-query" value="LOCAL UNCHANGED"></label></main><main id="root"></main></html>'});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   return route.fulfill({status:404,body:''});
  });
  await page.goto('https://fixture.invalid/');
  await page.evaluate(async()=>{
    const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');let active=false;
    window.validOwner=true;window.revoked=false;window.closedCount=0;window.pairStarts=0;window.pairApprovals=0;window.pairDeadlineMs=115000;window.pairCode='A1B2C3D4E5F60718';window.initialUnpaired=true;window.ownerChecks=0;const nativeTimeout=window.setTimeout.bind(window);window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===15000?50:ms,...args);
    const device={pcId:'a'.repeat(32),profileId:'b'.repeat(32),online:true,enabled:true,generation:1},handle='c'.repeat(32);
    const transport={devices:async()=>[device],isPaired:async()=>!window.revoked&&!window.initialUnpaired,pair:async(_,options)=>{window.pairStarts++;const deadline=Date.now()+window.pairDeadlineMs;if(!await options.compare(window.pairCode,deadline))throw Error('revoked');if(!await options.foreground(deadline))throw Error('expired');window.pairApprovals++;window.initialUnpaired=false;},connect:async()=>{active=true;},
      close:()=>{active=false;window.closedCount++;},revoke:async()=>{window.revoked=true;active=false;},
      request:async(op)=>{if(!active)throw Error('offline');if(op==='status')return{};if(op==='search')return{more:false,hits:[{handle,title:'SYNTHETIC-PRIVATE-TITLE',snippet:'SYNTHETIC-PRIVATE-SNIPPET'}]};if(op==='page')return{handle,text:'SYNTHETIC-PRIVATE-PAGE',title:'SYNTHETIC-PRIVATE-TITLE'};throw Error('bad');}};
    window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'fixture-A',lang:'en',verifyOwner:async()=>{window.ownerChecks++;return window.validOwner;},transport});
    window.remote.activate();
  });
  async function open(){
    await page.locator('#remoteSearch').waitFor({state:'visible'});
    await page.locator('#remoteQuery').fill('SYNTHETIC-PRIVATE-QUERY');
    await page.locator('#remoteFind').click();
    await page.locator('#remoteHits button').click();
    await page.locator('#remoteReader').waitFor({state:'visible'});
    assert.equal(await page.locator('.remote-paper').textContent(),'SYNTHETIC-PRIVATE-PAGE');
  }
  async function clear(){
    assert.equal(await page.locator('#remoteQuery').inputValue(),'');
    assert.equal(await page.locator('#remoteHits').textContent(),'');
    assert.equal(await page.locator('.remote-paper').textContent(),'');
    assert.equal(await page.locator('#local-query').inputValue(),'LOCAL UNCHANGED');
    assert.equal(await page.getByText('SYNTHETIC-PRIVATE-PAGE',{exact:true}).count(),0);
  }
  // Ordinary app switch after SAS display must preserve this exact handshake.
  const startPair=async()=>{await page.locator('#remoteDevices button').first().click();await page.locator('.remote-sas').waitFor({state:'visible'});};
  const hidePair=()=>page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  const showPair=()=>page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await startPair();const sas=await page.locator('.remote-sas').textContent(),closed=await page.evaluate(()=>window.closedCount),checks=await page.evaluate(()=>window.ownerChecks);
  await hidePair();assert.equal(await page.locator('.remote-sas').count(),0);assert.equal(await page.evaluate(()=>window.closedCount),closed);assert.equal(await page.evaluate(()=>window.pairApprovals),0);
  await showPair();await page.locator('.remote-sas').waitFor({state:'visible'});assert.equal(await page.locator('.remote-sas').textContent(),sas);assert.equal(await page.evaluate(()=>window.pairStarts),1);assert.ok(await page.evaluate(()=>window.ownerChecks)>checks);
  await hidePair();await showPair();await page.locator('.remote-sas').waitFor({state:'visible'});assert.equal(await page.locator('.remote-sas').textContent(),sas);assert.equal(await page.evaluate(()=>window.pairStarts),1);
  await page.locator('#remotePairState button.primary').click();await page.locator('#remoteSearch').waitFor({state:'visible'});assert.equal(await page.evaluate(()=>window.pairApprovals),1);
  // Expiry, full pagehide and changed identity are not resumable.
  await page.evaluate(()=>{window.initialUnpaired=true;window.pairDeadlineMs=800;window.remote.activate();});await startPair();await hidePair();await page.waitForTimeout(950);await showPair();assert.equal(await page.locator('.remote-sas').count(),0);assert.equal(await page.evaluate(()=>window.pairApprovals),1);
  await page.evaluate(()=>{window.pairDeadlineMs=115000;window.remote.activate();});await startPair();await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));assert.equal(await page.locator('.remote-sas').count(),0);await showPair();assert.equal(await page.locator('.remote-sas').count(),0);
  await page.evaluate(()=>window.remote.activate());await startPair();await hidePair();await page.evaluate(()=>window.validOwner=false);await showPair();await page.waitForFunction(()=>document.querySelector('#remotePairState').hidden);assert.equal(await page.locator('.remote-sas').count(),0);assert.equal(await page.evaluate(()=>window.pairApprovals),1);
  await page.evaluate(()=>{window.validOwner=true;window.initialUnpaired=false;window.remote.activate();});
  await open();
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  await clear();
  await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await page.locator('#remoteSearch').waitFor({state:'visible'});
  // Authorized resume may restore only the query; no cached reader/page is permitted.
  assert.equal(await page.locator('.remote-paper').textContent(),'');assert.equal(await page.locator('#remoteReader').isVisible(),false);
  assert.equal(await page.getByText('SYNTHETIC-PRIVATE-PAGE',{exact:true}).count(),0);
  await page.evaluate(()=>window.remote.activate());await open();
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await clear();
  await page.evaluate(()=>window.remote.activate());await open();
  await page.evaluate(()=>{window.validOwner=false;});
  await page.waitForFunction(()=>document.querySelector('#remoteQuery').value==='');
  await clear();
  await page.evaluate(()=>{window.validOwner=true;window.remote.activate();});
  await page.locator('#remoteSearch').waitFor({state:'visible'});await page.locator('#remoteSettings').click();await page.locator('#remoteRevoke').click();
  await page.waitForFunction(()=>window.revoked===true);
  await clear();
  await page.goto('https://fixture.invalid/away');await page.goBack();
  assert.equal(await page.locator('#local-query').inputValue(),'LOCAL UNCHANGED');
  assert.equal(await page.getByText('SYNTHETIC-PRIVATE-PAGE',{exact:true}).count(),0);
  const storage=await page.evaluate(()=>({local:Object.entries(localStorage),session:Object.entries(sessionStorage)}));assert.deepEqual(storage.local,[]);
  for(const [key,value] of storage.session){
    assert.match(key,/^lp:knowledge:remote-(?:selected:v1:|stop:v1:|view:v1:|view-owner:v1)/);
    if(key.includes('remote-view:v1:')){const v=JSON.parse(value);assert.deepEqual(Object.keys(v).sort(),['field','limit','mode','offset','preferredMode','query'].sort());assert.ok(v.query.length<=180&&[25,50].includes(v.limit)&&Number.isSafeInteger(v.offset));}
    else assert.match(value,/^(?:1|fixture-A|A)$/);
    assert.doesNotMatch(value,/PRIVATE-PAGE|PRIVATE-SNIPPET|PRIVATE-TITLE|SYNTHETIC PAGE|SYNTHETIC SNIPPET|SYNTHETIC TITLE|SYNTHETIC PRIVATE FILE|blob:|claimSecret|ciphertext/i);
  }
  assert.ok(!network.some(p=>p.startsWith('/api/')));
  assert.deepEqual(errors,[]);
  console.log('R1 independent mobile lifecycle: hidden/resume, BFCache pageshow, account switch, revoke, navigation Back, local sentinel and no storage/transfer passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
