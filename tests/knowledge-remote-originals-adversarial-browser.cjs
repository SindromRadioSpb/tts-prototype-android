'use strict';
// Actual Chromium in a disposable mobile context; synthetic raster/transport only.
const {chromium}=require('playwright'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto'),zlib=require('node:zlib');
const root=path.resolve(__dirname,'..'),CHUNK=72*1024;
function crc32(bytes){let c=0xffffffff;for(const b of bytes){c^=b;for(let i=0;i<8;i++)c=(c>>>1)^((c&1)?0xedb88320:0);}return (c^0xffffffff)>>>0;}
function part(name,data){const t=Buffer.from(name),n=Buffer.alloc(4),crc=Buffer.alloc(4);n.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([t,data])));return Buffer.concat([n,t,data,crc]);}
function png(){const w=300,h=300,head=Buffer.alloc(13);head.writeUInt32BE(w);head.writeUInt32BE(h,4);head[8]=8;head[9]=2;const raw=Buffer.alloc((1+3*w)*h),rnd=crypto.randomBytes(w*h*3);for(let y=0;y<h;y++)rnd.copy(raw,(1+3*w)*y+1,3*w*y,3*w*(y+1));return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),part('IHDR',head),part('IDAT',zlib.deflateSync(raw)),part('IEND',Buffer.alloc(0))]);}
const image=png(),transferId='f'.repeat(32),manifest={transferId,mime:'image/png',totalBytes:image.length,sha256:crypto.createHash('sha256').update(image).digest('hex'),chunkBytes:CHUNK,count:Math.ceil(image.length/CHUNK)};
const chunks=Array.from({length:manifest.count},(_,i)=>({transferId,index:i,base64:image.subarray(i*CHUNK,(i+1)*CHUNK).toString('base64'),final:i===manifest.count-1}));
(async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
  const context=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,serviceWorkers:'block'});
  const page=await context.newPage(),errors=[],network=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('dialog',d=>d.accept());
  await context.route('**/*',async route=>{
   const u=new URL(route.request().url());
   assert.equal(u.origin,'https://fixture.invalid');
   network.push(u.pathname);
   if(u.pathname==='/'||u.pathname==='/away')return route.fulfill({contentType:'text/html',body:'<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><main id="local">LOCAL SENTINEL</main><main id="root"></main>'});
   if(/^\/js\/knowledge\/[a-z-]+\.mjs$/.test(u.pathname))return route.fulfill({contentType:'application/javascript',body:fs.readFileSync(path.join(root,'public',u.pathname))});
   return route.fulfill({status:404,body:''});
  });
  await page.goto('https://fixture.invalid/');
  await page.evaluate(async({manifest,chunks})=>{
    const {mountRemoteLibrary}=await import('/js/knowledge/remote-ui.mjs');
    const realCreate=URL.createObjectURL.bind(URL),realRevoke=URL.revokeObjectURL.bind(URL);
    window.created=[];window.revokedUrls=[];window.calls=[];window.deny=false;window.ownerValid=true;window.delay=false;window.off=false;window.serverRevoked=false;
    const nativeTimeout=window.setTimeout.bind(window);window.setTimeout=(fn,ms,...args)=>nativeTimeout(fn,ms===15000?50:ms,...args);
    URL.createObjectURL=blob=>{const u=realCreate(blob);window.created.push(u);return u;};
    URL.revokeObjectURL=u=>{window.revokedUrls.push(u);realRevoke(u);};
    let active=false;
    const handle='a'.repeat(32),device={pcId:'b'.repeat(32),profileId:'c'.repeat(32),online:true,enabled:true,generation:1};
    const transport={devices:async()=>[device],isPaired:async()=>!window.off,connect:async()=>{active=true;},close:()=>active=false,
      revoke:async()=>{active=false;window.off=true;},
      request:async(op,args)=>{
        window.calls.push({op,args});
        if(!active)throw Error('offline');
        if(op==='status'){if(window.serverRevoked)throw Error('revoked');return {canRender:!window.deny};}
        if(op==='search')return {more:false,hits:[{handle,title:'SYNTHETIC TITLE',snippet:'SYNTHETIC SNIPPET'}]};
        if(op==='page')return {handle,text:'SYNTHETIC PAGE',title:'SYNTHETIC TITLE',canRender:!window.deny};
        if(op==='original_start')return manifest;
        if(op==='original_chunk'){
          if(window.delay&&args.index===1)return new Promise(resolve=>{window.resumeChunk=()=>resolve(chunks[args.index]);});
          return chunks[args.index];
        }
        if(op==='original_cancel')return {cancelled:true};
        throw Error('invalid');
      }};
    window.remote=mountRemoteLibrary({root:document.querySelector('#root'),owner:'A',lang:'en',verifyOwner:async()=>window.ownerValid,transport});window.remote.activate();
  },{manifest,chunks});
  async function connectPage(){
    await page.locator('#remoteSearch').waitFor({state:'visible'});await page.locator('#remoteQuery').fill('fixture');await page.locator('#remoteFind').click();await page.locator('#remoteHits button').click();await page.locator('#remoteReader').waitFor({state:'visible'});
  }
  async function show(){
    await page.locator('#remoteOriginal').click();await page.locator('#remoteOriginalImage').waitFor({state:'visible'});
    assert.match(await page.locator('#remoteOriginalImage').getAttribute('src'),/^blob:/);
    assert.equal(await page.locator('#remoteOriginalImage').evaluate(e=>e.naturalWidth),300);
  }
  async function scrubbed(){
    assert.equal(await page.locator('#remoteOriginalImage').getAttribute('src'),null);
    assert.equal(await page.locator('#remoteOriginalImage').isVisible(),false);
    assert.equal(await page.locator('#local').textContent(),'LOCAL SENTINEL');
    const state=await page.evaluate(()=>({created:window.created?.length||0,revoked:window.revokedUrls?.length||0}));
    assert.equal(state.created,state.revoked);
  }
  await connectPage();await show();
  await page.locator('#remoteOriginalText').click();await scrubbed();
  assert.equal(await page.locator('.remote-paper').isVisible(),true);
  await show();
  await page.evaluate(()=>{window.deny=true;});await page.waitForFunction(()=>document.querySelector('#remoteOriginalImage').getAttribute('src')===null);await scrubbed();
  await page.evaluate(()=>{window.deny=false;window.remote.activate();});await connectPage();await show();
  await page.evaluate(()=>{window.serverRevoked=true;});await page.waitForFunction(()=>document.querySelector('#remoteOriginalImage').getAttribute('src')===null);await scrubbed();
  await page.evaluate(()=>{window.serverRevoked=false;window.remote.activate();});await connectPage();await show();
  await page.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
  await scrubbed();
  await page.evaluate(()=>window.remote.activate());await connectPage();
  await page.evaluate(()=>{window.delay=true;});
  await page.locator('#remoteOriginal').click();await page.waitForFunction(()=>typeof window.resumeChunk==='function');
  assert.equal(await page.locator('#remoteOriginalImage').getAttribute('src'),null);
  const before=await page.evaluate(()=>window.created.length);
  await page.evaluate(()=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>true});document.dispatchEvent(new Event('visibilitychange'));window.resumeChunk();});
  await page.waitForTimeout(200);
  assert.equal(await page.evaluate(()=>window.created.length),before);await scrubbed();
  await page.evaluate(()=>{delete document.hidden;window.delay=false;window.remote.activate();});await connectPage();await show();
  await page.evaluate(()=>{window.ownerValid=false;});
  await page.waitForFunction(()=>document.querySelector('#remoteQuery').value==='');await scrubbed();
  await page.evaluate(()=>{window.ownerValid=true;window.deny=true;window.remote.activate();});await connectPage();assert.equal(await page.locator('#remoteOriginal').isDisabled(),true);
  await page.goto('https://fixture.invalid/away');await page.goBack();
  assert.equal(await page.locator('#remoteOriginalImage').count(),0);
  assert.equal(await page.locator('#local').textContent(),'LOCAL SENTINEL');
  const storage=await page.evaluate(()=>({local:Object.entries(localStorage),session:Object.entries(sessionStorage)}));assert.deepEqual(storage.local,[]);
  for(const [key,value] of storage.session){
    assert.match(key,/^lp:knowledge:remote-(?:selected:v1:|stop:v1:|view:v1:|view-owner:v1)/);
    if(key.includes('remote-view:v1:')){const v=JSON.parse(value);assert.deepEqual(Object.keys(v).sort(),['field','limit','mode','offset','preferredMode','query'].sort());assert.ok(v.query.length<=180&&[25,50].includes(v.limit)&&Number.isSafeInteger(v.offset));}
    else assert.match(value,/^(?:1|fixture-A|A)$/);
    assert.doesNotMatch(value,/PRIVATE-PAGE|PRIVATE-SNIPPET|PRIVATE-TITLE|SYNTHETIC PAGE|SYNTHETIC SNIPPET|SYNTHETIC TITLE|SYNTHETIC PRIVATE FILE|blob:|claimSecret|ciphertext/i);
  }
  assert.ok(!network.some(p=>p.startsWith('/api/')));assert.deepEqual(errors,[]);
  console.log('R1c independent Chromium mobile original: verified Blob, text return, BFCache/hide/delayed reply/account switch, disabled opt-in, Back, URL revocation passed');
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
