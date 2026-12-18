'use strict';
// Production assets + isolated synthetic responses. No owner data or provider calls.
const { chromium, webkit } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const production = process.argv.includes('--production');
const out = path.join(__dirname, production ? 'production' : 'local');
fs.mkdirSync(out, { recursive: true });
const date = (day, hour = 12) => `2026-12-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00+02:00`;
const jobs = Array.from({ length: 20 }, (_, i) => ({ job_id:'job'+i, video_id:'v'+String(i).padStart(10,'0'), url:'https://youtu.be/abcdefghijk', title:'אנשים מאבדים הכול: ההתמכרויות שמסתתרות גם בציבור החרדי '+i, title_ru:'Городские истории '+i, status:i<3 ? ['queued','failed_asr','asr_ready'][i] : 'published', created_at:date(i<3?1:18-Math.floor((i-3)/4)), channel_title:'Новости города', duration_sec:57*60 }));
const candidates = Array.from({length:24}, (_,i)=>({video_id:'c'+String(i).padStart(10,'0'), title:'מבט על העיר והאנשים שלה '+i, title_ru:'История города '+i, published_at:date(i<10?18:i<16?17:24-i), channel_title:'Канал', preview_ru:'Описание видео', preview_state:'ready'}));
const batches = Array.from({length:35},(_,i)=>({batch_id:'batch'+i,label:'Проверка перевода '+i,created_at:date(18-Math.floor(i/8)),source:'dot',applied:0,rejected:0,corrections:[]}));
const assets = ['/mediatheque.html','/js/mediatheque-ui.js','/js/mediatheque-video-queue.js','/css/mediatheque.css','/i18n/locales/ru.js','/i18n/locales/en.js','/i18n/locales/he.js'];
(async()=>{
 const results=[];
 for(const [engine,width,lang] of [[chromium,380,'ru'],[webkit,390,'he'],[chromium,1440,'ru'],[chromium,320,'en']]){
  const browser=await engine.launch();
  let page;
  try {
   const ctx=await browser.newContext({viewport:{width,height:740},locale:lang,timezoneId:'Asia/Jerusalem',serviceWorkers:'block',...(width<600?{isMobile:true,hasTouch:true}: {})});
   await ctx.addInitScript(lang=>localStorage.setItem('app.locale',lang),lang);
   let newCandidate=false, hideToday=false, reads=0, olderReads=0, unauthorizedWrites=0;
   await ctx.route('**/*',async route=>{
    const req=route.request(),u=new URL(req.url());
    if(!['GET','HEAD'].includes(req.method())){ unauthorizedWrites++; return route.abort(); }
    const reply=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,...data})});
    if(u.pathname==='/api/auth/me')return reply({user:{id:'synthetic-owner',role:'owner'}});
    if(u.pathname==='/api/media-queue/jobs')return reply({jobs,worker:{seen_at:date(18,23)}});
    if(u.pathname==='/api/media-queue/candidates'){reads++;return reply({candidates:hideToday?candidates.slice(10):newCandidate?[{...candidates[0],video_id:'new',title_ru:'Новая запись'},...candidates]:candidates,quota:{used:1,limit:5}});}
    if(u.pathname==='/api/media-queue/channels')return reply({channels:[{channel_id:'kan11',title:'כאן 11',last_ok_at:date(18)}]});
    if(u.pathname==='/api/media-queue/editor/corrections'){if(u.searchParams.has('before'))olderReads++;return reply({batches:u.searchParams.has('before')?batches.slice(30):batches.slice(0,30)});}
    if(u.pathname.startsWith('/api/publication/'))return reply({ok:false});
    if(!production && assets.includes(u.pathname)) return route.fulfill({path:'public'+u.pathname});
    return route.continue();
   });
   page=await ctx.newPage();page.setDefaultTimeout(60000);
   const errors=[];page.on('pageerror',e=>errors.push(e.message));
   await page.clock.install({time:new Date(date(18,23))});
   const load=async()=>{await page.goto('https://linguistpro.kolosei.com/mediatheque.html',{waitUntil:'domcontentloaded'});await page.locator('[data-action=video-queue]').click();};
   await load();
   await page.locator('.ml-vq-current .ml-vq-row').first().waitFor();
   assert.equal(await page.locator('.ml-vq-current .ml-vq-row').count(),3,'old unfinished tasks stay in Now');
   assert.equal(await page.locator('#ml-vq-list [data-vq-day][open]').count(),1);
   assert.equal(await page.locator('[data-vq-panel=queue] [data-vq-page]:visible').count(),0);
   await page.screenshot({animations:'disabled',path:path.join(out,`queue-${width}-${lang}.png`)});
   await page.locator('[data-vq-tab=candidates]').click();
   const list=page.locator('#ml-vq-cands'),today=list.locator('[data-vq-day="2026-12-18"]'),yesterday=list.locator('[data-vq-day="2026-12-17"]');
   await today.locator('.ml-vq-row').first().waitFor();
   assert.equal(await today.locator('.ml-vq-row').count(),4);
   assert.equal(await list.locator('[data-vq-day]').count(),7);
   await today.locator('[data-vq-more]').click();
   assert.equal(await today.locator('.ml-vq-row').count(),8);
   await yesterday.locator('summary').first().click();
   assert.equal(await list.locator('[data-vq-day][open]').count(),2,'days expand independently');
   await list.locator('[data-vq-dates]').click();
   assert.equal(await list.locator('[data-vq-day]').count(),10);
   const search=page.locator('[data-vq-panel=candidates] [data-vq-search]');
   await search.fill('История города 23');
   assert.equal(await list.locator('[data-vq-day][open] .ml-vq-row').count(),1,'search reveals a closed older day');
   await search.press('Enter');
   assert.equal(await page.locator('#ml-form-error').isVisible(),false);
   await search.fill('');
   assert.equal(await list.locator('[data-vq-day][open]').count(),2,'clearing search restores expanded dates');
   const anchor=list.locator('[data-vq-key="candidates:c0000000002"]');
   await anchor.evaluate(el=>{const list=el.closest('#ml-vq-cands');list.scrollTop+=el.getBoundingClientRect().top-list.getBoundingClientRect().top;});
   const top=await anchor.evaluate(el=>el.getBoundingClientRect().top-el.closest('#ml-vq-cands').getBoundingClientRect().top);
   newCandidate=true;
   const before=reads;
   await page.clock.runFor(16000);
   await page.waitForFunction(()=>document.querySelector('#ml-vq-cands').textContent.includes('Новая запись'));
   assert.ok(reads>before);
   assert.ok(Math.abs(await anchor.evaluate(el=>el.getBoundingClientRect().top-el.closest('#ml-vq-cands').getBoundingClientRect().top)-top)<3,'poll preserves visible record despite insertion');
   // A full return preserves tab, open days, loaded count and anchor.
   await load();
   await today.locator('.ml-vq-row').first().waitFor();
   assert.equal(await list.locator('[data-vq-day][open]').count(),2);
   assert.equal(await today.locator('.ml-vq-row').count(),8);
   assert.ok(Math.abs(await anchor.evaluate(el=>el.getBoundingClientRect().top-el.closest('#ml-vq-cands').getBoundingClientRect().top)-top)<3,'reload restores anchor');
   const headings=await list.locator('[data-vq-day]>summary').allTextContents();
   await page.clock.fastForward(2*60*60*1000);
   assert.deepEqual(await list.locator('[data-vq-day]>summary').allTextContents(),headings,'midnight keeps headings and order stable');
   await page.locator('[data-vq-tab=corrections]').click();
   await page.locator('#ml-vq-corr .ml-corr-batch').first().waitFor();
   await page.locator('[data-vq-older]').click();
   await page.locator('[data-vq-older]').waitFor({state:'hidden'});
   const corrSearch=page.locator('[data-vq-panel=corrections] [data-vq-search]');
   await corrSearch.fill('Проверка перевода 34');
   assert.equal(await page.locator('#ml-vq-corr [data-batch-id=batch34]:visible').count(),1);
   const beforeOlder=olderReads;
   await load();
   await page.locator('#ml-vq-corr [data-batch-id=batch34]').waitFor();
   assert.ok(olderReads>beforeOlder,'return reloads older correction window');
   await corrSearch.fill('');
   await page.screenshot({animations:'disabled',path:path.join(out,`corrections-${width}-${lang}.png`)});
   await page.locator('[data-vq-tab=channels]').click();
   await page.locator('#ml-vq-channels .ml-vq-row').first().waitFor();
   assert.equal(await page.locator('#ml-vq-channels [data-vq-day]').count(),0);
   await page.locator('[data-vq-tab=candidates]').click();
   await list.evaluate(el=>el.scrollTop=0);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
   assert.ok(await list.evaluate(el=>el.clientHeight)>(width<600?400:340));
   await page.screenshot({animations:'disabled',path:path.join(out,`candidates-${width}-${lang}.png`)});
   // Whole summary remains a keyboard target, and dark palette is inspectable.
   await yesterday.locator('summary').first().focus();
   await page.keyboard.press('Enter');
   assert.equal(await yesterday.getAttribute('open'),null);
   await page.evaluate(()=>document.body.classList.add('ml-dark'));
   await page.screenshot({animations:'disabled',path:path.join(out,`dark-${width}-${lang}.png`)});
   assert.equal(unauthorizedWrites,0);
   assert.deepEqual(errors,[]);
   // Save the default view as well, after the interaction/return scenarios.
   newCandidate=false;
   await page.clock.setFixedTime(new Date(date(18,23)));
   await page.evaluate(()=>sessionStorage.removeItem('lp.videoQueue.calendar.v1'));
   await load();
   await page.locator('.ml-vq-current .ml-vq-row').first().waitFor();
   await page.screenshot({animations:'disabled',path:path.join(out,`queue-${width}-${lang}.png`)});
   await page.locator('[data-vq-tab=candidates]').click();
   await today.locator('.ml-vq-row').first().waitFor();
   await page.screenshot({animations:'disabled',path:path.join(out,`candidates-${width}-${lang}.png`)});
   await today.locator('summary').first().click();
   await page.screenshot({animations:'disabled',path:path.join(out,`dates-${width}-${lang}.png`)});
   if(width===320){
    hideToday=true;
    await page.evaluate(()=>sessionStorage.removeItem('lp.videoQueue.calendar.v1'));
    await load();
    await page.locator('[data-vq-tab=candidates]').click();
    await yesterday.locator('.ml-vq-row').first().waitFor();
    assert.equal(await list.locator('[data-vq-day][open]').count(),1,'nearest day opens when today is empty');
   }
   results.push({width,lang,engine:engine===webkit?'webkit':'chromium',production,calendar:true,search:true,return:true,pollAnchor:true,midnight:true,olderCorrections:true});
   console.log(results.at(-1));
  } catch(error) {
   if(page){
    await page.screenshot({animations:'disabled',path:path.join(out,`failure-${width}-${lang}.png`)}).catch(()=>{});
    console.error('Page failure:',await page.locator('body').innerText().catch(()=>''));
   }
   throw error;
  } finally {await browser.close();}
 }
 fs.writeFileSync(path.join(out,'results.json'),JSON.stringify(results,null,2));
})().catch(e=>{console.error(e);process.exitCode=1;});
