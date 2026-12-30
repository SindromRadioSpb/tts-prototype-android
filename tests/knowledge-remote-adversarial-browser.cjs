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
    window.validOwner=true;window.revoked=false;window.closedCount=0;
    const device={pcId:'a'.repeat(32),profileId:'b'.repeat(32),online:true,enabled:true,generation:1},handle='c'.repeat(32);
    const transport={devices:async()=>[device],isPaired:async()=>!window.revoked,connect:async()=>{active=true;},
      close:()=>{active=false;window.closedCount++;},revoke:async()=>{window.revoked=true;active=false;},
      request:async(op)=>{if(!active)throw Error('offline');if(op==='status')return{};if(op==='search')return{hits:[{handle,title:'SYNTHETIC-PRIVATE-TITLE',snippet:'SYNTHETIC-PRIVATE-SNIPPET'}]};if(op==='page')return{handle,text:'SYNTHETIC-PRIVATE-PAGE',title:'SYNTHETIC-PRIVATE-TITLE'};throw Error('bad');}};
    window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'fixture-A',lang:'en',verifyOwner:async()=>window.validOwner,transport});
    window.remote.activate();
  });
  async function open(){
    await page.locator('#remoteDevices button').first().click();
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
  await open();
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));});
  await clear();
  await page.evaluate(()=>{delete document.hidden;document.dispatchEvent(new Event('visibilitychange'));});
  await clear(); // no silent restoration
  await page.evaluate(()=>window.remote.activate());await open();
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await clear();
  await page.evaluate(()=>window.remote.activate());await open();
  await page.evaluate(()=>{window.validOwner=false;});
  await page.locator('#remoteFind').click();
  await page.waitForFunction(()=>document.querySelector('#remoteQuery').value==='');
  await clear();
  await page.evaluate(()=>{window.validOwner=true;window.remote.activate();});
  await page.locator('#remoteDevices button').last().click();
  await page.waitForFunction(()=>window.revoked===true);
  await clear();
  await page.goto('https://fixture.invalid/away');await page.goBack();
  assert.equal(await page.locator('#local-query').inputValue(),'LOCAL UNCHANGED');
  assert.equal(await page.getByText('SYNTHETIC-PRIVATE-PAGE',{exact:true}).count(),0);
  assert.equal(await page.evaluate(()=>localStorage.length+sessionStorage.length),0);
  assert.ok(!network.some(p=>p.startsWith('/api/')));
  assert.deepEqual(errors,[]);
  console.log('R1 independent mobile lifecycle: hidden/resume, BFCache pageshow, account switch, revoke, navigation Back, local sentinel and no storage/transfer passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
