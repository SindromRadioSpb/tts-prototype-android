'use strict';
// Read the isolated acceptance preview; never targets production.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const dir=process.env.LP_VIDEO_ACCEPTANCE_DIR;if(!dir)throw Error('LP_VIDEO_ACCEPTANCE_DIR required');
const access=JSON.parse(fs.readFileSync(path.join(dir,'access.json'),'utf8'));
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});
 const report={environment:'physical PC Chrome, isolated preview, fresh browser contexts',freshProfiles:[]};
 try{
  for(let n=0;n<2;n++){
   const context=await browser.newContext({locale:'ru-RU'}),page=await context.newPage(),errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.goto(access.phone_start,{waitUntil:'domcontentloaded'});
   const started=Date.now();await page.locator('a').nth(1).click();
   await page.waitForFunction(()=>document.querySelectorAll('#proTable tbody tr').length===1000&&document.querySelectorAll('.smk-row-replay').length===1000,{},{timeout:90000});
   const state=await page.evaluate(async()=>{
     const key=new URL(location.href).searchParams.get('open');
     const ldb=window.__localDB||await ensureLocalDB();
     const texts=await ldb.dbQuery('SELECT id,text_key FROM texts');
     const text=texts.find(t=>t.text_key===key)||texts.find(t=>t.id===new URL(location.href).searchParams.get('my_text'));
     const rows=await ldb.dbQuery('SELECT order_index FROM sentences WHERE text_id=? ORDER BY order_index',[text.id]);
     return {rows:rows.length,ordered:rows.every((r,i)=>r.order_index===i),buttons:document.querySelectorAll('.smk-row-replay').length,
       contextLabel:document.body.innerText.match(/Контекстный перевод[^\n]*/)?.[0]};
   });
   assert.equal(state.rows,1000);assert.equal(state.ordered,true);
   await page.reload({waitUntil:'domcontentloaded'});await page.waitForFunction(()=>document.querySelectorAll('.smk-row-replay').length===1000,{},{timeout:90000});
   report.freshProfiles.push({...state,loadMs:Date.now()-started,errors});
   if(n===0){
    await page.screenshot({path:path.join(dir,'pc-long.png'),fullPage:false});
    const origin=new URL(access.phone_start).origin;
    await page.goto(origin+access.links.short,{waitUntil:'domcontentloaded'});
    await page.waitForSelector('.smk-row-replay',{timeout:60000});
    const first=page.locator('#proTable tr[data-row-idx="0"] .smk-row-replay');
    await first.click();await page.waitForTimeout(4500);
    const frame=page.frames().find(f=>f.url().includes('youtube.com/embed/'));
    assert.ok(frame,'YouTube frame');
    await frame.evaluate(()=>{window.__videoFrames=[];let start=performance.now();function tick(now){const v=document.querySelector('video');window.__videoFrames.push({ms:Math.round(now-start),t:v?.currentTime,paused:v?.paused});if(now-start<6500)requestAnimationFrame(tick)}requestAnimationFrame(tick)});
    await first.click();
    await page.waitForFunction(()=>{let a=StudioMediaKaraoke.getAudioEl();return a&&!a.paused&&a.currentTime>=24&&a.currentTime<24.9;},{},{timeout:15000});
    const block=await page.evaluate(()=>{const a=StudioMediaKaraoke.getAudioEl(),before=a.currentTime,start=performance.now();while(performance.now()-start<2500){}return {before,after:a.currentTime,blockedMs:performance.now()-start}});
    await page.waitForTimeout(2200);
    report.o190={block,parent:await page.evaluate(()=>{const a=StudioMediaKaraoke.getAudioEl();return {t:a.currentTime,paused:a.paused}}),iframeFrames:await frame.evaluate(()=>window.__videoFrames)};
    console.log(JSON.stringify({o190:report.o190.parent,block}));
   }
   await context.close();
  }
  fs.writeFileSync(path.join(dir,'pc-acceptance-evidence.json'),JSON.stringify(report,null,2));
  console.log(JSON.stringify({freshProfiles:report.freshProfiles}));
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
