'use strict';
// Actual Chromium mobile/desktop onboarding fixture, synthetic data and fake transport.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..'),pcId='a'.repeat(32);
const code=()=>({pcId,claimId:crypto.randomBytes(16).toString('hex'),claimSecret:crypto.randomBytes(32).toString('base64url')});
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
  for(const mobile of [true,false]){
   const context=await browser.newContext({viewport:{width:mobile?390:1280,height:844},isMobile:mobile,hasTouch:mobile,serviceWorkers:'block'});
   const page=await context.newPage(),errors=[],network=[];
   page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
   await context.route('**/*',async route=>{
    const u=new URL(route.request().url());assert.equal(u.origin,'https://fixture.invalid');network.push(u.pathname);
    if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="local">LOCAL SENTINEL</main><main id="root"></main>'});
    if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
    return route.fulfill({status:404,body:''});
   });
   await page.goto('https://fixture.invalid/');
   await page.evaluate(async({mobile,pcId})=>{
    const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');
    window.calls=[];window.registered=false;window.paired=false;window.rejectClaim=false;window.ownerValid=true;window.ranked=false;window.stale=false;
    const device={pcId,profileId:'b'.repeat(32),online:true,enabled:true,generation:1};
    const transport={
      devices:async()=>window.registered?[device]:[],isPaired:async()=>window.paired,
      claim:async values=>{window.calls.push({op:'claim',values});if(window.rejectClaim)throw Error('expired');return {expiresAt:Math.floor(Date.now()/1000)+100};},
      pair:async(d,{compare})=>{window.calls.push({op:'pair'});if(!await compare('1234567890ABCDEF'))throw Error('cancelled');window.paired=true;},
      connect:async()=>window.calls.push({op:'connect'}),close:()=>window.calls.push({op:'close'}),
      revoke:async()=>{window.calls.push({op:'revoke'});window.paired=false;},
      request:async(op,args)=>{window.calls.push({op,args});if(op==='status')return {semanticAvailable:true};
        if(op==='search'){const limit=args.limit,at=args.offset,all=window.ranked?123:1200;const n=Math.min(limit,Math.max(0,all-at));return {
          hits:Array.from({length:n},(_,i)=>({handle:(at+i+1).toString(16).padStart(32,'0'),title:'SYNTHETIC '+(at+i+1),snippet:'PRIVATE FIXTURE'})),
          mode:window.ranked?'hybrid':'lexical',more:at+n<all,nextOffset:at+n<all?at+n:null,offset:at,limit,scanned:n,skippedUnavailable:0,
          indexCounts:!window.stale,countUnit:'pages',totalExact:!window.ranked,total:window.ranked?null:all,matchedPages:all,matchedDocuments:17,countScope:window.ranked?'semantic-shortlist':'exact'
        };}throw Error('invalid');}
    };
    window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'A',lang:'en',mobile,claimWaitMs:350,claimPollMs:25,verifyOwner:async()=>window.ownerValid,transport});
    window.remote.activate();
   },{mobile,pcId});
   await page.getByText('2. Pair this device',{exact:true}).waitFor({state:'visible'});
   if(mobile){
     assert.equal(await page.locator('#remoteClaimJson').isVisible(),false);
     await page.locator('#remoteClaimAdvanced').click();
   }else await page.locator('#remoteClaimJson').waitFor({state:'visible'});
   const first=code();
   await page.locator('#remoteClaimJson').fill(JSON.stringify(first));
   assert.equal(await page.locator('#remoteClaimJson').inputValue(),'');
   assert.match(await page.locator('#remoteClaimStatus').textContent(),/Nothing has been sent/);
   assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.op==='claim').length),0);
   assert.equal(await page.locator('#remoteClaimSecret').getAttribute('type'),'password');
   await page.locator('#remoteClaimSubmit').click();
   await page.locator('#remoteClaimPending').waitFor({state:'visible'});
   assert.match(await page.locator('#remoteStatus').textContent(),/Return to the PC app/);
   for(const id of ['remoteClaimPc','remoteClaimId','remoteClaimSecret','remoteClaimJson'])assert.equal(await page.locator('#'+id).inputValue(),'');
   await page.locator('#remoteClaimRetry').waitFor({state:'visible'});
   assert.match(await page.locator('#remoteClaimStatus').textContent(),/code may have expired|fresh code/i);
   assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.op==='pair'||x.op==='connect').length),0);
   await page.locator('#remoteClaimRetry').click();
   const second=code();await page.locator('#remoteClaimJson').fill(JSON.stringify(second));await page.locator('#remoteClaimSubmit').click();
   await page.locator('#remoteClaimPending').waitFor({state:'visible'});await page.evaluate(()=>window.registered=true);
   await page.locator('#remoteDevices button').first().waitFor({state:'visible'});
   assert.match(await page.locator('#remoteDevices button').first().textContent(),/Pair this device/);
   assert.equal(await page.evaluate(()=>window.calls.filter(x=>x.op==='connect').length),0);
   await page.locator('#remoteDevices button').first().click();
   await page.getByRole('button',{name:'Codes match',exact:true}).click();
   await page.locator('#remoteSearch').waitFor({state:'visible'});
   assert.equal(await page.locator('#remoteSetup').isVisible(),false);
   assert.match(await page.locator('#remoteStatus').textContent(),/Connected/);
   await page.locator('#remoteQuery').fill('synthetic');await page.locator('#remoteFind').click();
   await page.locator('#remoteHits article').first().waitFor({state:'visible'});
   assert.equal(await page.locator('#remoteHits article').count(),25);
   assert.match(await page.locator('#remoteResultsTitle').textContent(),/1,200.*in the index/);
   await page.locator('#remotePageSize').selectOption('50');
   await page.waitForFunction(()=>document.querySelectorAll('#remoteHits article').length===50);
   await page.locator('#remotePageJump').fill('12');await page.locator('#remoteJump').click();
   await page.waitForFunction(()=>window.calls.some(x=>x.op==='search'&&x.args.offset===550));
   await page.waitForFunction(()=>document.querySelector('#remoteResultsTitle').textContent.includes('551'));
   assert.equal(await page.locator('#remoteHits article').count(),50);
   await page.evaluate(()=>{window.ranked=true;});await page.locator('#remoteQuery').fill('ranked');await page.locator('#remoteFind').click();
   await page.waitForFunction(()=>document.querySelector('#remoteResultsExplain').textContent.includes('Found within ranked results'));
   assert.match(await page.locator('#remoteResultsExplain').textContent(),/123.*in the index/);
   assert.doesNotMatch(await page.locator('#remoteResultsTitle').textContent(),/\/\s*123/);
   assert.equal(await page.locator('#remotePageJump').isVisible(),false);
   await page.evaluate(()=>{window.ranked=false;window.stale=true;});await page.locator('#remoteQuery').fill('stale');await page.locator('#remoteFind').click();
   await page.waitForFunction(()=>document.querySelector('#remoteResultsExplain').textContent.includes('Total count not available'));
   assert.doesNotMatch(await page.locator('#remoteResultsTitle').textContent(),/1,200/);

   await page.locator('#remoteSettings').click();await page.locator('#remoteSettingsDialog').waitFor({state:'visible'});
   await page.locator('#remoteRevoke').click();await page.waitForFunction(()=>window.calls.some(x=>x.op==='revoke'));
   assert.equal(await page.locator('#remoteHits article').count(),0);
   assert.equal(await page.locator('#remoteQuery').inputValue(),'');
   assert.equal(await page.locator('#remoteSearch').isVisible(),false);
   assert.equal(await page.locator('#local').textContent(),'LOCAL SENTINEL');
   assert.deepEqual(await page.evaluate(()=>({local:Object.entries(localStorage),session:Object.entries(sessionStorage)})),{local:[],session:[['lp:knowledge:remote-stop:v1:A','1']]},'Only the explicit stop-autoconnect preference may remain after revoke; no query, selection, claim, or content');assert.ok(!network.some(p=>p.startsWith('/api/')));assert.deepEqual(errors,[]);
   await context.close();console.log('Onboarding '+(mobile?'mobile':'desktop')+': paste distinct from send, pending/expiry/fresh code, PC registered distinct from pairing, explicit SAS, remote search and revoke scrub passed.');
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});

