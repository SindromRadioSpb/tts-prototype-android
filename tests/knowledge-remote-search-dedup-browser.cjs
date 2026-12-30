'use strict';
// Isolated real Chromium, synthetic transport only. No owner data or network.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const root=path.resolve(__dirname,'..');
(async()=>{
 const executablePath=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
 try{
  const page=await browser.newPage({viewport:{width:390,height:844}}),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',r=>{
   const u=new URL(r.request().url());
   if(u.origin!=='https://synthetic.test')return r.abort();
   if(u.pathname==='/')return r.fulfill({contentType:'text/html',body:'<!doctype html><html><meta name="viewport" content="width=device-width,initial-scale=1"><main id="root"></main></html>'});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return r.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   return r.fulfill({status:404,body:''});
  });
  await page.goto('https://synthetic.test/');
  await page.evaluate(async()=>{
   const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');
   const device={pcId:'a'.repeat(32),profileId:'b'.repeat(32),online:true,enabled:true,generation:1};
   let active=false;window.searches=[];window.revokeCount=0;
   const transport={devices:async()=>[device],isPaired:async()=>true,connect:async()=>{active=true;},close:()=>{active=false;},revoke:async()=>{window.revokeCount++;active=false;},request:async(op,args)=>{
    if(!active)throw Error('offline');
    if(op==='status')return {semanticAvailable:true,canDownload:false,canRender:false};
    if(op!=='search')throw Error(op);
    window.searches.push({...args});
    if(args.query==='old')await new Promise(resolve=>{window.releaseOld=resolve;});
    if(args.query==='rate')throw Error('operation-rate-limited');
    return {hits:[{handle:'c'.repeat(32),title:(args.query||'browse')+' '+args.field+' '+args.offset}],more:true,nextOffset:args.offset+args.limit,offset:args.offset,limit:args.limit,mode:args.mode};
   }};
   window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'alice',lang:'en',mobile:true,transport,verifyOwner:async()=>true});
   window.remote.activate();
  });
  const count=()=>page.evaluate(()=>window.searches.length);
  const waitCount=n=>page.waitForFunction(n=>window.searches.length===n,n);
  const title=()=>page.locator('#remoteHits .open').innerText();
  await page.locator('#remoteQuery').waitFor({state:'visible'});await waitCount(1);await page.locator('#remoteHits .open').waitFor({state:'visible'});
  // No-op selects (including empty browse fields ignored by retrieval).
  await page.locator('#remotePageSize').selectOption('25');await page.locator('#remoteField').selectOption('all');await page.locator('#remoteMode').selectOption('hybrid');
  await page.waitForTimeout(350);assert.equal(await count(),1);
  // Batch rapid controls and explicit immediate submit in the same gesture.
  await page.evaluate(()=>{
   const field=document.querySelector('#remoteField'),size=document.querySelector('#remotePageSize'),mode=document.querySelector('#remoteMode');document.querySelector('#remoteQuery').value='alpha';
   for(const [el,value] of [[field,'text'],[size,'50'],[mode,'semantic']]){el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));}
   document.querySelector('#remoteSearch').dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}));
  });
  await waitCount(2);await page.waitForFunction(()=>document.querySelector('#remoteHits .open')?.textContent.includes('alpha'));
  await page.waitForTimeout(350);assert.equal(await count(),2);
  assert.deepEqual(await page.evaluate(()=>window.searches.at(-1)),{query:'alpha',field:'text',mode:'semantic',limit:50,offset:0});
  await page.locator('#remoteNext').click();await waitCount(3);await page.waitForFunction(()=>document.querySelector('#remoteHits .open')?.textContent.endsWith('50'));
  await page.locator('#remotePageSize').selectOption('50');await page.locator('#remoteField').selectOption('text');await page.locator('#remoteMode').selectOption('semantic');
  await page.waitForTimeout(350);assert.equal(await count(),3);assert.match(await title(),/50$/);
  // Rapid changed filters coalesce to exactly one first-page request.
  await page.evaluate(()=>{
   const field=document.querySelector('#remoteField'),size=document.querySelector('#remotePageSize');
   for(const [el,value] of [[field,'title'],[field,'author'],[size,'25']]){el.value=value;el.dispatchEvent(new Event('change',{bubbles:true}));}
  });
  await waitCount(4);await page.waitForFunction(()=>document.querySelector('#remoteHits .open')?.textContent.includes('author'));
  assert.deepEqual(await page.evaluate(()=>window.searches.at(-1)),{query:'alpha',field:'author',mode:'lexical',limit:25,offset:0});
  // An in-flight older result must not render or replace persisted successful view.
  await page.locator('#remoteQuery').fill('old');await page.locator('#remoteFind').click();await waitCount(5);await page.waitForFunction(()=>typeof window.releaseOld==='function');
  await page.locator('#remoteQuery').fill('new');await page.locator('#remoteFind').click();await waitCount(6);await page.waitForFunction(()=>document.querySelector('#remoteHits .open')?.textContent.startsWith('new'));
  await page.evaluate(()=>window.releaseOld());await page.waitForTimeout(80);assert.match(await title(),/^new/);
  const saved=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('lp:knowledge:remote-view:v1:alice:'+'a'.repeat(32)+':'+'b'.repeat(32))));
  assert.equal(saved.query,'new');assert.equal(saved.offset,0);
  // If a stale request already cleared results, reverting a pending filter
  // to the last successful spec must restore that view instead of leaving blank.
  await page.evaluate(()=>{window.releaseOld=null;});await page.locator('#remoteQuery').fill('old');await page.locator('#remoteFind').click();await waitCount(7);await page.waitForFunction(()=>typeof window.releaseOld==='function');
  await page.evaluate(()=>{document.querySelector('#remoteQuery').value='new';const field=document.querySelector('#remoteField');field.value='text';field.dispatchEvent(new Event('change',{bubbles:true}));window.releaseOld();});
  await page.waitForTimeout(30);await page.locator('#remoteField').selectOption('author');await waitCount(8);await page.waitForFunction(()=>document.querySelector('#remoteHits .open')?.textContent.startsWith('new'));
  assert.deepEqual(await page.evaluate(()=>window.searches.at(-1)),{query:'new',field:'author',mode:'lexical',limit:25,offset:0});
  // A verified local operation-rate error should preserve the connection and
  // last safe result, with no retry, no stale view persistence, no fake result.
  await page.locator('#remoteQuery').fill('rate');await page.locator('#remoteFind').click();await waitCount(9);
  await page.waitForFunction(()=>document.querySelector('#remoteStatus')?.textContent.includes('temporarily limited'));
  assert.match(await title(),/^new/);assert.equal(await page.locator('#remoteQuery').inputValue(),'rate');assert.equal(await page.locator('#remotePagination').isVisible(),false);
  const afterRate=await page.evaluate(()=>JSON.parse(sessionStorage.getItem('lp:knowledge:remote-view:v1:alice:'+'a'.repeat(32)+':'+'b'.repeat(32))));
  assert.equal(afterRate.query,'new');await page.waitForTimeout(350);assert.equal(await count(),9);
  await page.locator('#remoteQuery').fill('after-rate');await page.locator('#remoteFind').click();await waitCount(10);await page.waitForFunction(()=>document.querySelector('#remoteHits .open')?.textContent.startsWith('after-rate'));
  assert.match(await page.locator('#remoteStatus').innerText(),/Connected/);


  // Pending timer must not transmit on hidden/pagehide.
  await page.evaluate(()=>{const field=document.querySelector('#remoteField');field.value='text';field.dispatchEvent(new Event('change',{bubbles:true}));window.dispatchEvent(new PageTransitionEvent('pagehide'));});
  await page.waitForTimeout(350);assert.equal(await count(),10);assert.equal(await page.locator('#remoteHits .open').count(),0);
  // Reconnect once; queue a filter, revoke selected device before debounce.
  await page.evaluate(()=>window.remote.activate());await page.locator('#remoteQuery').waitFor({state:'visible'});await waitCount(11);await page.locator('#remoteHits .open').waitFor({state:'visible'});
  await page.evaluate(()=>{window.confirm=()=>true;const field=document.querySelector('#remoteField');field.value='text';field.dispatchEvent(new Event('change',{bubbles:true}));document.querySelector('#remoteRevoke').click();});
  await page.waitForFunction(()=>window.revokeCount===1);await page.waitForTimeout(350);assert.equal(await count(),11);assert.equal(await page.locator('#remoteHits .open').count(),0);
  assert.deepEqual(errors,[]);await page.evaluate(()=>window.remote.destroy());console.log('remote search dedup browser PASS: no-op 0, rapid explicit 1, page 1, rapid filters 1, stale/hide/revoke safe');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
