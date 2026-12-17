const {chromium,webkit}=require('playwright');
const fs=require('fs');
const assert=require('node:assert/strict');
const jobs=Array.from({length:37},(_,i)=>({id:'job'+i,title:'אנשים מאבדים הכול: ההתמכרויות שמסתתרות גם בציבור החרדי '+i,title_ru:'Как меняется город',status:i%3?'queued':'published',video_id:'abcdefghijk',created_at:'2026-12-18',channel_title:'Городские истории'}));
const batches=Array.from({length:31},(_,i)=>({batch_id:'batch'+i,label:'Редакторская проверка '+i,created_at:'2026-12-18',source:'dot',applied:0,rejected:0,corrections:[]}));
(async()=>{
 for(const [engine,width,lang] of [[chromium,1440,'ru'],[chromium,380,'ru'],[webkit,390,'he']]){
 const browser=await engine.launch();
 try {
 const ctx=await browser.newContext({viewport:{width,height:740},serviceWorkers:'block'});
 await ctx.addInitScript(lang=>localStorage.setItem('app.locale',lang),lang);
 await ctx.route('**/*',async route=>{
  const req=route.request(), u=new URL(req.url());
  if(!['GET','HEAD'].includes(req.method())) return route.abort();
  const reply=data=>route.fulfill({contentType:'application/json',body:JSON.stringify({ok:true,...data})});
  if(u.pathname==='/api/auth/me')return reply({ok:true,user:{id:'synthetic-owner',role:'owner'}});
  if(u.pathname==='/api/media-queue/jobs')return reply({jobs,worker:{seen_at:new Date().toISOString()}});
  if(u.pathname==='/api/media-queue/channels')return reply({channels:jobs.map(j=>({channel_id:j.id,title:j.title,last_ok_at:new Date().toISOString()}))});
  if(u.pathname==='/api/media-queue/candidates')return reply({candidates:jobs.map(j=>({...j,job_status:j.status})),quota:{used:1,limit:10}});
  if(u.pathname==='/api/media-queue/editor/corrections')return reply({batches:u.searchParams.has('before')?batches.slice(30):batches.slice(0,30)});
  if(u.pathname.startsWith('/api/publication/'))return reply({ok:false});
  if(!process.argv.includes('--production') && ['/mediatheque.html','/js/mediatheque-ui.js','/js/mediatheque-video-queue.js','/css/mediatheque.css','/i18n/locales/ru.js','/i18n/locales/en.js','/i18n/locales/he.js'].includes(u.pathname))
   return route.fulfill({path:'public'+u.pathname});
  return route.continue();
 });
 const page=await ctx.newPage();page.setDefaultTimeout(60000);
 await page.goto('https://linguistpro.kolosei.com/mediatheque.html',{waitUntil:'domcontentloaded'});
 await page.locator('[data-action="video-queue"]').click();
 await page.locator('#ml-vq-list > li').first().waitFor();
 assert.equal(await page.locator('#ml-vq-list > li').count(),12);
 await page.locator('[data-vq-panel=queue] [data-vq-page=next]').click();
 await page.locator('[data-vq-panel=queue] [data-vq-search]').fill('החרדי 36');
 assert.equal(await page.locator('#ml-vq-list > li').count(),1);
 await page.locator('[data-vq-panel=queue] [data-vq-search]').press('Enter');
 assert.equal(await page.locator('#ml-form-error').isVisible(),false);
 await page.locator('[data-vq-panel=queue] [data-vq-search]').fill('');
 for(const tab of ['candidates','channels','corrections']){
  await page.locator('[data-vq-tab='+tab+']').click();
  await page.locator('[data-vq-panel='+tab+'] > ul > li').first().waitFor();
  assert.equal(await page.locator('[data-vq-panel='+tab+'] > ul > li').count(),12);
  const listHeight=await page.locator('[data-vq-panel='+tab+'] > ul').evaluate(el=>el.clientHeight);
  if(width<600)assert.ok(listHeight>400,tab+' list height');
  await page.screenshot({path:'.tmp/queue-'+tab+'-'+width+'-'+lang+'.png'});
 }
 await page.locator('[data-vq-older]').click();
 await page.locator('[data-vq-older]').waitFor({state:'hidden'});
 await page.locator('[data-vq-panel=corrections] [data-vq-search]').fill('проверка 30');
 assert.equal(await page.locator('#ml-vq-corr > li').count(),1);
 assert.match(await page.locator('#ml-vq-corr').innerText(),/проверка 30/);
 await page.locator('[data-vq-tab=queue]').click();
 await page.locator('#ml-vq-list > li').first().waitFor();
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 const geometry=await page.locator('#ml-vq-list').evaluate(el=>({height:el.clientHeight,visible:Array.from(el.children).filter(row=>row.getBoundingClientRect().top>=el.getBoundingClientRect().top && row.getBoundingClientRect().bottom<=el.getBoundingClientRect().bottom).length}));
 console.log({width,lang,geometry});
 if(width<600) assert.ok(geometry.height>400,'mobile list retains more than 400px');
 await page.screenshot({path:'.tmp/queue-entry-'+width+'-'+lang+'.png'});
 console.log(JSON.stringify({width,lang,normalEntry:true,paging:true,search:true,olderCorrections:true,production:process.argv.includes('--production')}));
 }finally{await browser.close();}
 }
})().catch(e=>{console.error(e);process.exit(1)});

