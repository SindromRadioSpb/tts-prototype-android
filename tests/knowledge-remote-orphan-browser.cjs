'use strict';
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),old='a'.repeat(32),fresh='b'.repeat(32);
const code=()=>({pcId:fresh,claimId:crypto.randomBytes(16).toString('hex'),claimSecret:crypto.randomBytes(32).toString('base64url')});
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
 for(const mobile of [false,true]){
  const ctx=await browser.newContext({viewport:{width:mobile?390:1280,height:844},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'}),page=await ctx.newPage();let approve=false;
  page.on('dialog',d=>approve?d.accept():d.dismiss());const errs=[];page.on('pageerror',e=>errs.push(e.message));
  await ctx.route('**/*',async route=>{
   const u=new URL(route.request().url());assert.equal(u.origin,'https://fixture.invalid');
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="root"></main>'});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   return route.fulfill({status:404,body:''});
  });
  await page.goto('https://fixture.invalid/');
  await page.evaluate(async({mobile,old,fresh})=>{
   const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');
   window.calls=[];window.available=true;window.registered=false;window.ownerValid=true;
   const previous={pcId:old,profileId:'c'.repeat(32),generation:1,online:false,enabled:true};
   const current={pcId:fresh,profileId:previous.profileId,generation:1,online:true,enabled:true};
   const transport={devices:async()=>window.registered?[current]:[previous],isPaired:async()=>false,close:()=>{},
    claim:async()=>{const err=Error('profile-conflict');err.conflict={pcId:old,profileId:previous.profileId,generation:1,canReplace:window.available};throw err;},
    replaceOrphan:async(data,c)=>{window.calls.push({pcId:data.pcId,oldPcId:c.pcId,generation:c.generation});return {ok:true};}
   };
   window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'A',lang:'en',mobile,claimWaitMs:5000,claimPollMs:50,verifyOwner:async()=>window.ownerValid,transport});window.remote.activate();
  },{mobile,old,fresh});
  await page.locator('#remoteDevices article').waitFor();if(mobile){/* mobile hides initial registration when old grant exists; recover by managing PC on desktop */ assert.equal(await page.locator('#remoteClaimJson').isVisible(),false);await ctx.close();continue;}
  await page.locator('.remote-claim > summary').click();
  const enter=async()=>{await page.locator('#remoteClaimJson').fill(JSON.stringify(code()));await page.locator('#remoteClaimSubmit').click();};
  await page.evaluate(()=>window.available=false);await enter();await page.waitForFunction(()=>document.querySelector('#remoteClaimStatus').textContent.includes('already registered'));assert.equal(await page.locator('#remoteReplaceOrphan').isVisible(),false);
  await page.locator('#remoteClaimRetry').click();await page.evaluate(()=>window.available=true);await enter();
  await page.locator('#remoteReplaceOrphan').waitFor({state:'visible'});assert.match(await page.locator('#remoteClaimStatus').textContent(),/aaaaaaaa/);
  for(const id of ['remoteClaimPc','remoteClaimId','remoteClaimSecret','remoteClaimJson'])assert.equal(await page.locator('#'+id).inputValue(),'');
  await page.locator('#remoteReplaceOrphan').click();assert.equal(await page.evaluate(()=>window.calls.length),0);
  approve=true;await page.locator('#remoteReplaceOrphan').click();
  await page.locator('#remoteClaimPending').waitFor({state:'visible'});assert.deepEqual(await page.evaluate(()=>window.calls),[{pcId:fresh,oldPcId:old,generation:1}]);
  await page.evaluate(()=>window.registered=true);await page.waitForFunction(x=>document.querySelector('#remoteDevices article strong')?.textContent.includes(x.slice(-8)),fresh);
  assert.deepEqual(errs,[]);await ctx.close();
 }
 console.log('orphan conflict confirmation fixture passed desktop; mobile registration remains intentionally hidden for already-registered PC');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

