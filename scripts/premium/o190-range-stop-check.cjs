'use strict';
// Private isolated preview only; inject the candidate adapter in this browser.
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const dir=process.env.LP_VIDEO_ACCEPTANCE_DIR;if(!dir)throw Error('LP_VIDEO_ACCEPTANCE_DIR required');
const access=JSON.parse(fs.readFileSync(path.join(dir,'access.json'),'utf8'));
(async()=>{
 const browser=await chromium.launch({channel:'chrome',headless:true});const runs=[];
 try{
  const context=await browser.newContext({serviceWorkers:'block'}),page=await context.newPage();
  await page.route('**/js/studio-yt-player.js*',route=>route.fulfill({path:path.resolve(__dirname,'../../public/js/studio-yt-player.js'),contentType:'application/javascript'}));
  await page.goto(access.phone_start,{waitUntil:'domcontentloaded'});
  await page.goto(new URL(access.links.short,access.phone_start).href,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('.smk-row-replay',{timeout:60000});
  const first=page.locator('#proTable tr[data-row-idx="0"] .smk-row-replay');
  await first.click();await page.waitForTimeout(4000);
  const frame=page.frames().find(f=>f.url().includes('youtube.com/embed/'));assert.ok(frame);
  for(let n=0;n<3;n++){
   await frame.evaluate(()=>{window.__rangeFrames=[];let start=performance.now();function tick(now){const v=document.querySelector('video');window.__rangeFrames.push({ms:Math.round(now-start),t:v?.currentTime,paused:v?.paused});if(now-start<6000)requestAnimationFrame(tick)}requestAnimationFrame(tick)});
   await first.click();
   await page.waitForFunction(()=>{const a=StudioMediaKaraoke.getAudioEl();return a&&!a.paused&&a.currentTime>=24&&a.currentTime<24.8;},{},{timeout:15000});
   const block=await page.evaluate(()=>{const a=StudioMediaKaraoke.getAudioEl(),before=a.currentTime,start=performance.now();while(performance.now()-start<2500){}return {before,blockedMs:performance.now()-start}});
   await page.waitForTimeout(3000);
   const frames=await frame.evaluate(()=>window.__rangeFrames),playing=frames.filter(f=>!f.paused&&f.t>=23.76);
   const maxPlaying=Math.max(...playing.map(f=>f.t)),last=frames.at(-1);
   runs.push({block,maxPlaying,last,frames});console.log(JSON.stringify({n,block,maxPlaying,last}));
   assert.ok(maxPlaying<=25.12,'Playing must stop within 200ms of the supplied end even under parent-thread load');
   assert.ok(last.paused);
  }
 }finally{fs.writeFileSync(path.join(dir,'o190-candidate-evidence.json'),JSON.stringify(runs,null,2));await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
