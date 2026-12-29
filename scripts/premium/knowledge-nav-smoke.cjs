'use strict';
// Disposable Studio shell and in-memory guest profile, no network to providers.
// LP_NAV_CAPTURE=1 writes screenshots of these synthetic states under .tmp/.
const {chromium}=require('playwright');
const path=require('node:path');
const os=require('node:os');
const fs=require('node:fs');
const {spawn}=require('node:child_process');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const root=path.resolve(__dirname,'../..');
const data=fs.mkdtempSync(path.join(os.tmpdir(),'lp-nav-fixture-'));
const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{
  cwd:root,env:smokeServerEnv(data,0),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true,
});
const capture=process.env.LP_NAV_CAPTURE==='1';
const out=path.join(root,'.tmp','knowledge-nav');
const widths=[320,380,481,550,600,768,1280];
const names={ru:'Моя библиотека',en:'My library',he:'הספרייה שלי'};
const problems=[];
let browser,base;

async function profile(lang,theme) {
  const context=await browser.newContext({viewport:{width:380,height:820},locale:lang,colorScheme:theme,serviceWorkers:'block'});
  await context.route('**/*',route=>{
    const url=route.request().url();
    if(!url.startsWith(base+'/'))return route.abort();
    if(url.startsWith(base+'/api/auth/providers'))return route.fulfill({json:{google:{enabled:true}}});
    return route.continue();
  });
  await context.addInitScript(({lang,theme})=>{
    localStorage.setItem('app.locale',lang);
    localStorage.setItem('appTheme_v1',theme);
    localStorage.setItem('onboardingSeen_v1','1');
  },{lang,theme});
  return context;
}

async function layout(page,width,lang,theme,section) {
  await page.setViewportSize({width,height:820});
  await page.evaluate(async()=>{
    await document.fonts.ready;
    await new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)));
  });
  const label=names[lang];
  const result=await page.evaluate(({section,label})=>{
    const errors=[];
    const nav=document.querySelector('.lp-app-nav');
    const selector='.lp-app-nav a, .lp-quick-links a, .room-knowledge-entry a';
    const links=[...document.querySelectorAll(selector)].filter(a=>a.getClientRects().length);
    const targets=links.filter(a=>a.pathname==='/knowledge.html');
    if(!targets.length)errors.push('missing library link');
    for(const a of targets){
      if(a.innerText.replace(/\s+/g,' ').trim()!==label)errors.push('wrong label '+a.innerText);
      if(section==='knowledge') {
        if(a.getAttribute('aria-current')!=='page')errors.push('wrong current');
        const luminance=value=>value.match(/\d+/g).slice(0,3).map(v=>Number(v)/255)
          .map(c=>c<=.04045?c/12.92:((c+.055)/1.055)**2.4)
          .reduce((n,c,i)=>n+c*[.2126,.7152,.0722][i],0);
        const style=getComputedStyle(a);
        const fg=luminance(style.color),bg=luminance(style.backgroundColor);
        if((Math.max(fg,bg)+.05)/(Math.min(fg,bg)+.05)<4.5)errors.push('active label contrast');
      }
    }
    if(!nav?.querySelector('[data-nav-id="'+section+'"][aria-current="page"]'))errors.push('wrong section');
    if(nav?.scrollWidth>nav?.clientWidth+1)errors.push('strip overflow '+nav.scrollWidth+'/'+nav.clientWidth);
    for(const a of links){
      const b=a.getBoundingClientRect();
      const id=a.dataset.navId||a.dataset.quickId||a.className;
      if(b.left<-.5||b.right>innerWidth+.5||b.height<44||b.width<44)
        errors.push('target '+id+' '+[b.x,b.y,b.width,b.height].map(Math.round));
      if(a.scrollWidth>a.clientWidth+1)errors.push('overflow '+id+' '+a.scrollWidth+'/'+a.clientWidth);
      for(const span of a.querySelectorAll('span')){
        if(!span.getClientRects().length)continue;
        const r=span.getBoundingClientRect();
        if(r.left<b.left-1||r.right>b.right+1||r.bottom>b.bottom+1||r.top<b.top-1)errors.push('label '+id);
      }
    }
    return errors;
  },{section,label});
  if(result.length)problems.push({width,lang,theme,section,result});
  if(capture) {
    await page.screenshot({path:path.join(out,[section,lang,theme,width].join('-')+'.png'),animations:'disabled'});
  }
}

async function run(lang,theme) {
  const context=await profile(lang,theme);
  try {
    const page=await context.newPage();
    await page.goto(base+'/',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.LpAppNav&&document.querySelector('.lp-quick-links'));
    await page.evaluate(()=>window.LpAppNav.accountReady);
    for(const width of widths) await layout(page,width,lang,theme,'studio');
    if(lang==='ru'&&theme==='dark') {
      const accountPath=base+'/api/auth/me';
      await page.route(accountPath,route=>route.fulfill({json:{user:{id:'nav-fixture',role:'learner'}}}));
      await page.evaluate(()=>window.LpAppNav.refreshAccount());
      await page.unroute(accountPath);
      for(const w of [320,380,600,1181,1280,1561])await layout(page,w,lang,theme,'studio');
    }
    if(lang==='ru'&&theme==='light') {
      for (const section of ['assistant','dictionary','mediatheque','news','room']) {
        const url=section==='room'?'/library.html':'/'+section+'.html';
        await page.goto(base+url,{waitUntil:'domcontentloaded'});
        await page.waitForFunction(()=>window.LpAppNav&&document.querySelector('.lp-quick-links'));
        await page.evaluate(()=>window.LpAppNav.accountReady);
        for(const width of widths)await layout(page,width,lang,theme,section);
      }
      await page.goto(base+'/',{waitUntil:'domcontentloaded'});
    }
    const width=theme==='light'?380:1280;
    await page.setViewportSize({width,height:820});
    await page.evaluate(()=>window.LpAppNav.accountReady);
    const open=page.locator((width<600?'.lp-quick-links':'.lp-app-nav')+' a[href="/knowledge.html"]');
    await open.focus();
    await page.keyboard.press('Enter');
    await page.waitForURL(base+'/knowledge.html',{waitUntil:'domcontentloaded'});
    await page.locator('.lp-app-nav [data-nav-id="knowledge"]').waitFor({state:'attached',timeout:5000});
    await page.waitForFunction(()=>document.querySelector('.lp-quick-links [data-quick-id="knowledge"]'));
    for(const w of widths)await layout(page,w,lang,theme,'knowledge');
    await page.setViewportSize({width,height:820});
    await page.locator('.lp-app-nav a[data-nav-id="studio"]').click();
    await page.waitForURL(base+'/',{waitUntil:'domcontentloaded'});
  } finally {await context.close();}
}

async function main(){
  base='http://127.0.0.1:'+await waitForSmokeServer(child,45000);
  await waitForSmokeHealth(base,{timeoutMs:65000});
  if(capture)fs.mkdirSync(out,{recursive:true});
  browser=await chromium.launch({headless:true});
  for(const lang of Object.keys(names))for(const theme of ['light','dark'])await run(lang,theme);
  if(problems.length)throw Error(JSON.stringify(problems));
  console.log('PASS: Studio navigation at '+widths.join(', ')+' px, RU/EN/HE, light/dark, keyboard round-trips');
}
main().catch(e=>{console.error(e);process.exitCode=1;})
.finally(async()=>{if(browser)await browser.close();child.kill();});
