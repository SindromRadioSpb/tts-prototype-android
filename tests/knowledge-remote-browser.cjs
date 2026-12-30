'use strict';
// Real Chromium in an isolated ephemeral profile, intercepted example.test only.
const { chromium }=require('playwright');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');
const root=path.resolve(__dirname,'..');const {execFileSync}=require('node:child_process');function asset(name){const local=path.join(root,'public',name);return fs.existsSync(local)?fs.readFileSync(local):execFileSync('git',['show','HEAD:public'+name],{cwd:root});}
(async()=>{
 const executablePath=process.env.LP_TEST_CHROMIUM|| (process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(executablePath?{executablePath}:{})});
 try{for(const [lang,width] of [['ru',1360],['he',390],['en',390]]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',isMobile:width<500,hasTouch:width<500,deviceScaleFactor:1});
  const page=await context.newPage();const errors=[],posts=[];page.on('pageerror',e=>errors.push(e.message));
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());if(u.origin!=='https://example.test')throw Error('unexpected origin');
   if(u.pathname==='/'){return route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="'+lang+'" dir="'+(lang==='he'?'rtl':'ltr')+'"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/css/knowledge.css"><link rel="stylesheet" href="/css/knowledge-engine.css"><main id="engine"></main></html>'});}
   if(u.pathname==='/api/me/assistant'){return route.fulfill({json:{ok:true,ownerId:'alice',cloud:'on'}});}
   if(u.pathname.startsWith('/api/')){posts.push(u.pathname);return route.fulfill({status:403,json:{ok:false}});}
   if(/^\/(js\/knowledge\/[a-z-]+\.mjs|css\/knowledge(?:-engine)?\.css)$/.test(u.pathname))return route.fulfill({contentType:u.pathname.endsWith('.mjs')?'application/javascript':'text/css',body:asset(u.pathname)});
   return route.fulfill({status:404,body:''});
  });
  await page.goto('https://example.test/');
  await page.evaluate(async lang=>{const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');let active=false;const pcId='a'.repeat(32),handle='b'.repeat(32),device={pcId,profileId:'c'.repeat(32),online:true,enabled:true,generation:1};window.calls=[];window.revokedURLs=[];const originalRevoke=URL.revokeObjectURL.bind(URL);URL.revokeObjectURL=url=>{window.revokedURLs.push(url);originalRevoke(url);};
   const canvas=document.createElement('canvas');canvas.width=120;canvas.height=160;const cx=canvas.getContext('2d');cx.fillStyle='#ffffff';cx.fillRect(0,0,120,160);cx.fillStyle='#333333';cx.fillRect(15,15,80,8);const raster=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));const rasterBytes=new Uint8Array(await raster.arrayBuffer());const rasterSha=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',rasterBytes)),x=>x.toString(16).padStart(2,'0')).join('');const transferId='d'.repeat(32),base64=btoa(String.fromCharCode(...rasterBytes));
   const transport={devices:async()=>[device],isPaired:async()=>true,connect:async()=>{active=true;},close:()=>{active=false;},request:async(op,args)=>{window.calls.push({op,args});if(!active)throw Error('offline');if(op==='status')return{semanticAvailable:false,canRender:true};if(op==='search')return{hits:[{handle,title:'Synthetic <img src="/leak">',metadata:{title_ru:'Синтетическая книга'},snippet:'synthetic snippet'}],more:true};if(op==='original_start')return{transferId,mime:'image/png',sha256:rasterSha,totalBytes:rasterBytes.length,chunkBytes:73728,count:1};if(op==='original_chunk')return{transferId,index:0,base64,final:true};if(op==='original_cancel')return{ok:true,cancelled:true};if(op==='page')return{handle,canRender:true,title:'Synthetic',physical:1,text:'שלום עולם\nSynthetic page',lessonSource:{documentId:'12345678-1234-1234-1234-123456789abc',editionId:'12345678-1234-1234-1234-123456789abd',sha256:'e'.repeat(64),anchor:'pdf:1',physical:1},prev:null,next:null};}};
   window.remote=mountRemoteLibrary({root:document.querySelector('#engine'),owner:'alice',lang,verifyOwner:async()=>true,transport});window.remote.activate();},lang);
  await page.locator('#remoteDevices button').first().click();await page.locator('#remoteQuery').fill('Synthetic');await page.locator('#remoteFind').click();await page.locator('#remoteHits button').click();await page.locator('#remoteReader').waitFor({state:'visible'});assert.ok(await page.locator('.remote-paper').textContent());assert.equal(await page.locator('#remoteHits img').count(),0);
  assert.equal(await page.evaluate(()=>window.calls.some(c=>c.op==='original_start')),false);await page.locator('#remoteOriginal').click();await page.locator('#remoteOriginalImage').waitFor({state:'visible'});assert.equal(await page.locator('#remoteOriginalImage').evaluate(img=>img.naturalWidth),120);const imageURL=await page.locator('#remoteOriginalImage').getAttribute('src');assert.ok(imageURL.startsWith('blob:'));assert.equal(await page.locator('.remote-paper').isVisible(),false);
  await page.locator('#remoteOriginalText').click();assert.equal(await page.locator('#remoteOriginalImage').getAttribute('src'),null);assert.equal(await page.locator('.remote-paper').isVisible(),true);assert.equal(await page.evaluate(url=>window.revokedURLs.includes(url),imageURL),true);
  const dimensions=await page.evaluate(()=>({scroll:document.documentElement.scrollWidth,width:innerWidth}));assert.ok(dimensions.scroll<=dimensions.width+1,JSON.stringify(dimensions));
  assert.equal(posts.length,0);await page.locator('#remoteOriginal').click();await page.locator('#remoteOriginalImage').waitFor({state:'visible'});const secondURL=await page.locator('#remoteOriginalImage').getAttribute('src');await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));assert.equal(await page.locator('#remoteOriginalImage').getAttribute('src'),null);assert.equal(await page.evaluate(url=>window.revokedURLs.includes(url),secondURL),true);await page.locator('#remoteRefresh').click();await page.locator('#remoteDevices button').first().click();await page.locator('#remoteQuery').fill('Synthetic');await page.locator('#remoteFind').click();await page.locator('#remoteHits button').click();await page.locator('#remoteStudy').click();await page.locator('#lessonDialog').waitFor({state:'visible'});assert.equal(posts.length,0);await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pagehide')));assert.equal(await page.locator('#lessonDialog').count(),0);assert.equal(await page.locator('#remoteHits').textContent(),'');assert.equal(await page.locator('#remoteQuery').inputValue(),'');assert.equal(posts.length,0);assert.deepEqual(errors,[]);
  await context.close();console.log('remote browser',lang,width,'passed');
 }
 for(const [lang,width] of [['ru',1360],['he',390]]){
  const context=await browser.newContext({viewport:{width,height:844},serviceWorkers:'block',...(width<500?{userAgent:'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',isMobile:true,hasTouch:true}: {})});
  const page=await context.newPage();const assets=[],api=[],unexpected=[];
  await context.route('**/*',async route=>{
   const req=route.request(),u=new URL(req.url());if(u.origin!=='https://example.test'){unexpected.push(u.href);return route.abort();}
   if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:'<!doctype html><html><meta charset="utf-8"><main id="engine"></main></html>'});
   if(u.pathname==='/api/auth/me'){api.push(u.pathname);return route.fulfill({json:{ok:true,user:{id:'alice'},csrf:'synthetic'}});}
   if(u.pathname==='/api/knowledge-remote/v1/devices'){api.push(u.pathname);assert.equal(req.method(),'POST');assert.equal(req.headers()['x-lp-csrf'],'synthetic');return route.fulfill({status:404,json:{ok:false,error:'KR_DISABLED'}});}
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname)){assets.push(u.pathname);return route.fulfill({contentType:'application/javascript',body:asset(u.pathname)});}
   unexpected.push(u.pathname);return route.fulfill({status:404,body:''});
  });
  await page.goto('https://example.test/');await page.evaluate(async lang=>{const {connectLibrary}=await import('/js/knowledge/local-engine.mjs');window.local=await connectLibrary({root:document.querySelector('#engine'),owner:'alice',lang,verifyOwner:async()=>true});},lang);
  assert.equal(assets.some(x=>x.includes('/remote-')),false);assert.equal(api.length,0);
  await page.locator('#engineRemote').click();const off=await page.evaluate(async lang=>(await import('/js/knowledge/remote-strings.mjs')).remoteStrings(lang).off,lang);await page.waitForFunction(off=>document.querySelector('#remoteStatus')?.textContent===off,off);
  assert.ok(assets.includes('/js/knowledge/remote-ui.mjs'));assert.deepEqual(api,['/api/auth/me','/api/knowledge-remote/v1/devices']);assert.equal(await page.locator('.remote-claim').isVisible(),false);
  await page.locator('#engineBrowser').click();assert.equal(await page.locator('#remotePanel').isVisible(),false);assert.deepEqual(unexpected,[]);await context.close();console.log('lazy disabled remote',lang,width,'passed');
 }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
