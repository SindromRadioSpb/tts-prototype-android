'use strict';
// Run from repository root, after installing Playwright Chrome. Fresh anonymous
// profiles, no microphone, no answers. The playing event measures the player,
// not the listener's hardware. Use --site only to measure the public course.

const pw=require('playwright'),fs=require('fs'),base=process.argv.includes('--site')?'https://linguistpro.kolosei.com':process.argv[2];
if(!/^https:\/\/linguistpro\.kolosei\.com$|^http:\/\/127\.0\.0\.1:\d+$/.test(base||'')) throw Error('Use a local test server or --site');
fs.mkdirSync('.tmp/adaptive',{recursive:true});
(async()=>{
const b=await pw.chromium.launch({channel:'chrome',headless:true});try{
 const metrics=[];
 for(const [label,width,height,slow] of [['pc',1440,932,false],['phone',390,744,false],['slow',390,744,true]]){
 const ctx=await b.newContext({viewport:{width,height},locale:'ru',isMobile:width<=500,hasTouch:width<=500,serviceWorkers:'block'});
 const p=await ctx.newPage();
 if(slow){
  const c=await ctx.newCDPSession(p);
  await c.send('Network.enable');
  await c.send('Network.emulateNetworkConditions',{offline:false,latency:120,downloadThroughput:500*1024,uploadThroughput:160*1024});
  await c.send('Emulation.setCPUThrottlingRate',{rate:4});
 }
 await p.addInitScript(()=>{
   const original=HTMLMediaElement.prototype.play;
   HTMLMediaElement.prototype.play=function(){
     this.addEventListener('playing',()=>window.started=performance.now(),{once:true});
     this.addEventListener('ended',()=>window.finished=performance.now(),{once:true});
     return original.apply(this,arguments)
   };
   document.addEventListener('click',x=>{if(x.target.closest('#listen'))window.press=performance.now()},true);
 });
 for(let round=0;round<3;round++) {
 const t=Date.now();
 await p.goto(base+'/practice.html',{waitUntil:'domcontentloaded',timeout:45000});
 await p.waitForSelector('#lesson:visible #listen');
 const ready=await p.evaluate(()=>Math.round(performance.now()));
 const count=await p.evaluate(()=>Array.from(document.querySelectorAll('a,button,select,summary,input,textarea')).filter(n=>{const r=n.getBoundingClientRect();return r.width>0&&r.height>0&&r.top>=0&&r.top<innerHeight&&!n.matches(':disabled,.skip-link,.sr-only')}).length);
 await p.click('#listen');await p.waitForFunction(()=>window.started>0,null,{timeout:18000});
 await p.waitForFunction(()=>window.finished && !document.querySelector('.option').disabled);
 const row=await p.evaluate(()=>({readyToPlay:Math.round(window.press),played:Math.round(window.started),afterClick:Math.round(window.started-window.press),duration:Math.round(window.finished-window.started),assetBytes:performance.getEntriesByType('resource').reduce((a,r)=>a+r.transferSize,0)}));
 const report={label,width,height,round,ready,count,...row};
 console.log(JSON.stringify(report));metrics.push(report);
 }
 await ctx.close();
 }
 fs.writeFileSync('.tmp/adaptive/experience-release.json',JSON.stringify(metrics,null,2));
}finally{await b.close()}
})().catch(e=>{console.log(e.message?.slice(0,150));process.exitCode=1})
