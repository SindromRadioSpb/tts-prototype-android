'use strict';
// Real Chromium, original viewer synthetic text/digest only; intercepted network.
const {chromium}=require('playwright'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const root=path.resolve(__dirname,'..');
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
 const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage(),network=[],errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await context.route('**/*',async route=>{
  const u=new URL(route.request().url());network.push(u.href);
  if(u.origin!=='https://fixture.invalid')return route.abort();
  if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><title>fixture</title><button id="open">Open</button><input id="secret" value="SYNTHETIC PRIVATE PARENT">'});
  if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
  return route.fulfill({status:404,body:''});
 });
 await page.goto('https://fixture.invalid/');
 const markup='<html><script>document.body.innerText="EXECUTED";fetch("https://evil.invalid/secret")</script><img src="https://evil.invalid/image"><svg onload="alert(1)"/></html>';
 const hash=crypto.createHash('sha256').update(markup).digest('hex');
 await page.evaluate(async ({markup,hash})=>{
   const {inspectVerifiedOriginal,openVerifiedOriginalTab}=await import('/js/knowledge/remote-file-viewer.mjs');
   const blob=new Blob([markup],{type:'application/octet-stream'});
   const result={blob,totalBytes:blob.size,sha256:hash,filename:'synthetic.txt',mime:'text/plain'};
   window.rejects=[];
   for(const bad of [{...result,filename:'x.html',mime:'text/html'},{...result,filename:'x.svg',mime:'image/svg+xml'},{...result,filename:'x.xml',mime:'application/xml'},{...result,filename:'x.pdf',mime:'application/pdf'},{...result,filename:'../x.txt'},{...result,filename:'x.txt.exe'},{...result,totalBytes:blob.size+1}]){
      const plan=await inspectVerifiedOriginal(bad);window.rejects.push(plan.kind===null);
   }
   const plan=await inspectVerifiedOriginal(result);window.kind=plan.kind;
   window.outcome=null;document.querySelector('#open').onclick=()=>{window.outcome=openVerifiedOriginalTab(plan);};
 },{markup,hash});
 assert.equal(await page.evaluate(()=>window.rejects.every(Boolean)),true);assert.equal(await page.evaluate(()=>window.kind),'text');
 assert.equal(context.pages().length,1);
 const popupPromise=context.waitForEvent('page');await page.click('#open');const popup=await popupPromise;await popup.waitForLoadState('domcontentloaded');
 assert.equal(await page.evaluate(()=>window.outcome.ok),true);
 assert.match(popup.url(),/^blob:/);
 assert.equal(await popup.evaluate(()=>window.opener),null);
 assert.ok((await popup.locator('body').textContent()).includes(markup));
 assert.equal(await popup.locator('script,img,svg').count(),0,'active markup interpreted as HTML');
 assert.equal(await page.locator('#secret').inputValue(),'SYNTHETIC PRIVATE PARENT');
 assert.ok(network.every(x=>x.startsWith('https://fixture.invalid/')),'external resource loaded');assert.deepEqual(errors,[]);
 await popup.close();await context.close();console.log('Whole original native viewer: active types blocked, HTML-like TXT literal, child no opener, no external requests, parent unchanged.');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
