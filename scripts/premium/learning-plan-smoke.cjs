'use strict';
// Real Express + disposable SQLite + two OAuth clients. The optional --public check
// fetches only the public shell as a guest. It never signs in to a real account.
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {spawn}=require('node:child_process');
const {randomBytes}=require('node:crypto');
const sqlite=require('sqlite3');
const {chromium,webkit}=require('playwright');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const {REQUIRED_CONSENT_VERSION}=require('../../db/learnerArtifactsRepo');
const root=path.resolve(__dirname,'../..');
const target=process.argv.includes('--public');
const out=path.join(root,'.tmp','mentor',target?'served':'isolated');
fs.mkdirSync(out,{recursive:true});
const baseTime=new Date().toISOString();
const key=()=>randomBytes(24).toString('hex');
let server,db,chrome,safari,safariHost,base,log='',dataPath,secret;
const errors=[];
const query=(sql,args=[])=>new Promise((resolve,reject)=>db.all(sql,args,(e,r)=>e?reject(e):resolve(r)));
async function start(){
  if(target){base='https://linguistpro.kolosei.com';return;}
  dataPath=fs.mkdtempSync(path.join(os.tmpdir(),'lp-plan-flow-'));
  secret=key();
  const env={...smokeServerEnv(dataPath,0),AUTH_BOOTSTRAP_SECRET:secret,TTS_ENABLED:'false'};
  if(process.env.NODE_PATH)env.NODE_PATH=process.env.NODE_PATH;
  server=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env,stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
  server.stderr.on('data',chunk=>{log=(log+chunk).slice(-1800);});
  base='http://127.0.0.1:'+await waitForSmokeServer(server,45000);
  await waitForSmokeHealth(base,{timeoutMs:65000});
  db=new sqlite.Database(path.join(dataPath,'app.db'));
  await query('PRAGMA busy_timeout=5000');
}
const {authorize}=require('./mentor-client.cjs');
async function context(browser,width,lang,dark=false){
  const c=await browser.newContext({locale:lang,viewport:{width,height:850},serviceWorkers:'block',reducedMotion:'reduce',
    ...(width<500?{hasTouch:true,isMobile:true}:{}),colorScheme:dark?'dark':'light'});
  await c.route('**/*',route=>{
    const r=route.request();
    if(!r.url().startsWith(base+'/')||target&&r.method()!=='GET'){
      errors.push('unexpected request '+r.method()+' '+new URL(r.url()).origin);return route.abort();
    }
    return route.continue();
  });
  c.on('page',page=>{
    page.setDefaultTimeout(target?20000:9500);
    page.on('pageerror',e=>errors.push(e.stack||e.message));
    page.on('console',m=>{if(m.type()==='error'&&!/401|403|409|404|410|429|ERR_FAILED|Fetch API cannot load/.test(m.text()))errors.push(m.text().slice(0,260)+' '+(m.location().url||'').slice(0,120));});
  });
  return c;
}
async function fits(page,name,save=true){
  await page.evaluate(async()=>{await document.fonts.ready;});
  const problems=await page.evaluate(()=>{
    const issues=[];
    const raw=document.createTreeWalker(document.body,NodeFilter.SHOW_TEXT);
    for(let x=raw.nextNode();x;x=raw.nextNode()){
      const wrapper=x.parentElement;
      if(wrapper?.closest('main')&&!wrapper.closest('textarea,script,style')&&wrapper.getClientRects().length&&/^(?:null|false|true|undefined|\[object Object\])$/.test(x.data.trim()))
        issues.push('Unexpected UI text '+x.data.trim());
    }
    if(document.documentElement.scrollWidth>innerWidth+1)issues.push('page overflows '+document.documentElement.scrollWidth+' > '+innerWidth);
    for(const x of document.querySelectorAll('a, button, input, select, textarea')){
      if(!x.getClientRects().length||x.classList.contains('skip'))continue;
      // A wide table scrolls inside its own box, so the box has to fit, not every cell.
      const r=(x.closest('.wide')||x).getBoundingClientRect();
      if(r.right>innerWidth+2||r.left< -2)issues.push('outside '+x.outerHTML.slice(0,130));
      if(!x.matches('input,select,textarea')&&x.scrollWidth>x.clientWidth+3)issues.push('overflow '+x.outerHTML.slice(0,100));
      if(!x.getAttribute('aria-label')&&!x.textContent.trim()&&!x.labels?.length)issues.push('unnamed '+x.tagName);
    }
    return issues;
  });
  assert.deepEqual(problems,[],name+' '+JSON.stringify(problems));
  if(process.env.LP_PLAN_AXE&&!target&&page.context().browser()===chrome){
    if(!await page.evaluate(()=>!!window.axe))await page.evaluate(fs.readFileSync(process.env.LP_PLAN_AXE,'utf8'));
    const issues=await page.evaluate(async()=>{
      const audit=await window.axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}});
      return audit.violations.map(x=>[x.id,x.nodes.slice(0,6).map(y=>y.target.join(' '))]);
    });
    if(issues.length)errors.push({name,issues});
    console.log('axe',name,issues.length);
  }
  // WebKit's full-page screenshot helper injects its own inline stylesheet.
  // Check real layout there without injecting anything into our strict-CSP page.
  if(!name.startsWith('support-'))
    assert.equal(await page.locator('header').evaluate(x=>getComputedStyle(x).backgroundColor==='rgba(0, 0, 0, 0)'),false);
  if(save&&page.context().browser()===chrome)await page.screenshot({path:path.join(out,name+'.png'),fullPage:true,caret:'initial'});
}
async function timing(page,label){
  const data=await page.evaluate(async()=>{
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    const first=performance.getEntriesByType('navigation')[0];
    return {response_ms:Math.round(first.responseStart),action_visible_ms:Math.round(performance.now())};
  });
  console.log('TIMING',label,JSON.stringify(data));
}
async function guest(browser,width,lang,theme){
  const c=await context(browser,width,lang,theme);
  const page=await c.newPage();
  const r=await page.goto(base+'/plan/?lang='+lang);
  assert.equal(r.status(),200);
  assert.ok(r.headers()['content-security-policy']?.includes("frame-ancestors 'none'"));
  const auth=page.locator('a[href^="/api/auth/google/start"]');
  await auth.waitFor();assert.match(await auth.getAttribute('href'),/return=%2Fplan%2F/);
  assert.equal(await page.locator('html').getAttribute('dir'),lang==='he'?'rtl':'ltr');
  await timing(page,'guest-'+width+'-'+lang);
  await fits(page,'guest-'+width+'-'+lang);
  if(!target){
    // Detached local components only. An incomplete reason summary from a
    // different server version must never mislead the reader.
    const lists=await page.evaluate(async()=>{
      const entry=new URL(document.querySelector('script[type="module"]').src);
      const api=await import(new URL('adaptive.js'+entry.search,entry).href);
      const data={distinct:{},occurrences:{},distinct_count:0,matched:0,unresolved:7};
      const reasons={ambiguous:1,missing:2,alignment:3,conflict:1};
      return [reasons,{...reasons,conflict:2},{...reasons,alignment:-2},{missing:7},null]
        .map(origin=>Array.from(api.wordLedger(data,origin).querySelectorAll('dd'),node=>node.textContent));
    });
    assert.deepEqual(lists,[['1','2','1','3'],[],[],[],[]]);
  }
  await page.locator('header button').click();
  assert.equal(await page.locator('html').getAttribute('data-theme'),theme?'light':'dark');
  if(browser===chrome&&lang==='ru'){
    const back='/assistant.html?plan_access=2#mentor=Assistant1';
    await page.goto(base+back);
    const signup=page.locator('#apSignin a');
    await signup.waitFor();
    assert.equal(new URL(await signup.getAttribute('href'),base).searchParams.get('return'),back);
  }
  const help=await page.goto(base+'/support.html#'+lang+'-adaptive');
  assert.equal(help.status(),200);
  assert.ok(help.headers()['content-security-policy']?.includes("default-src 'none'"));
  assert.equal(help.headers()['referrer-policy'],'no-referrer');
  const example=page.locator('section[lang="'+lang+'"] #'+lang+'-adaptive + .readings');
  await example.waitFor();
  assert.equal(await example.evaluate(x=>getComputedStyle(x).borderInlineStartWidth),'4px');
  assert.equal(await example.evaluate(x=>getComputedStyle(x).direction),lang==='he'?'rtl':'ltr');
  assert.deepEqual(await example.locator('bdi').allTextContents(),['שֵׁם','שָׁם']);
  await fits(page,'support-'+width+'-'+lang,false);
  await c.close();
}
async function login(c){
  const r=await c.request.post(base+'/api/auth/bootstrap-login',{data:{secret}});
  assert.equal(r.status(),200);return r.json();
}
const btn=(page,name)=>page.getByRole('button',{name,exact:true});
const field=(page,name)=>page.locator('[name="'+name+'"]');
// Results and settings are inside the plan section.
const tab=async(page,id)=>{
  const inner=page.locator('#subnav [data-view="'+id+'"]');
  if(['results','settings'].includes(id)&&!await inner.isVisible())await page.locator('nav [data-tab="program"]').click();
  await (['results','settings'].includes(id)?inner:page.locator('nav [data-tab="'+id+'"]')).click();
};
async function grant(c,id,allow=true){
  const p=await c.newPage();
  await p.goto(base+'/assistant.html?plan_access=2#mentor='+id);
  const panel=p.locator('#mentor fieldset');
  await panel.waitFor();
  if(allow){
    // Everything is chosen in advance. This scenario shares the plan only.
    assert.equal(await panel.locator('input[name=plan]').isChecked(),true);
    await panel.locator('details > summary').click();
    for(const x of await panel.locator('input:not([name=plan])').all())if(await x.isEnabled())await x.uncheck();
    await panel.locator('.ap-primary').click();
    await panel.locator('button:not(.ap-primary)').waitFor();
    assert.equal(await panel.locator('input:checked').count(),1);
  }else{
    await panel.locator('button:not(.ap-primary)').click();
    await panel.locator('button:not(.ap-primary)').waitFor({state:'detached'});
  }
  await p.close();
}
async function legacyConsent(c,id){
  // Reproduce the previous navigation cache: hash fragments never reach CacheStorage.
  // This isolated origin has a stale /assistant.html, but has never seen the plan-specific URL.
  const worker=[
      "self.addEventListener('install', e=>e.waitUntil(caches.open('legacy').then(c=>c.put('/assistant.html',new Response('old grant form',{headers:{'content-type':'text/html'}})))));",
      "self.addEventListener('activate', e=>e.waitUntil(self.clients.claim()));",
      "self.addEventListener('fetch', e=>{if(e.request.mode==='navigate')e.respondWith(caches.match(e.request).then(hit=>hit||fetch(e.request)));});"
    ].join('\n');
  const profile=await chrome.newContext({locale:'ru-RU',serviceWorkers:'allow'});
  await profile.addCookies(await c.cookies());
  try{
    await profile.route(base+'/legacy-scope.js',route=>route.fulfill({contentType:'application/javascript',body:worker}));
    const p=await profile.newPage();
    await p.goto(base+'/plan/?lang=ru&view=settings');
    await p.evaluate(()=>navigator.serviceWorker.register('/legacy-scope.js').then(()=>true));
    await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==='activated',null,{timeout:15000});
    const go=p.getByRole('link',{name:'Настроить доступ',exact:true});
    await go.waitFor();
    const address=await go.getAttribute('href');
    await p.goto(base+'/assistant.html#mentor');
    assert.equal(await p.locator('body').innerText(),'old grant form');
    await p.goto(base+address+'='+id);
    await p.locator('#mentor[open] fieldset[data-target] .study-seen li').first().waitFor({state:'visible',timeout:5000});
    console.log('PASS a stale pre-plan worker still reaches the current permission form on first click');
  }finally{await profile.close();}
}
async function checkWorker(c,offerUrl){
  const profile=await chrome.newContext({locale:'ru-RU',serviceWorkers:'allow'});
  await profile.addCookies(await c.cookies());
  try{
    const p=await profile.newPage();
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(base+'/plan/?lang=ru');
    await p.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js');});
    await p.waitForFunction(()=>navigator.serviceWorker.controller?.state==='activated',null,{timeout:65000});
    const draft=base+'/plan/'+new URL(offerUrl).search;
    await p.goto(draft);
    await p.locator('[name=goal]').waitFor({timeout:15000});
    const state=await p.evaluate(async()=>{
      const key='plan:pm_'+'1'.repeat(32);
      const html=await fetch('/library.html?open='+encodeURIComponent(key));
      await html.text();
      const stored=await Promise.all((await caches.keys()).map(async name=>(await (await caches.open(name)).keys()).map(x=>x.url)));
      const urls=stored.flat().map(u=>new URL(u));
      return {controlled:!!navigator.serviceWorker.controller,html:html.status,
        plan:urls.some(u=>u.pathname==='/plan/index.html'),sensitive:urls.filter(u=>u.searchParams.has('offer')||
           u.searchParams.has('inspect')||u.searchParams.get('open')===key||u.pathname.startsWith('/api/me/learning-plan')).length};
    });
    assert.deepEqual(state,{controlled:true,html:200,plan:true,sensitive:0});
    await profile.setOffline(true);
    await p.goto(draft,{waitUntil:'domcontentloaded'});
    await p.locator('#feedback').waitFor({timeout:12000});
    assert.equal(await p.locator('[name=goal]').count(),0);
    console.log('PASS service worker, no proposal or material reference cache, offline shell does not restore private data');
  }finally{await profile.close();}
}
async function openOnAnotherDevice(c,chosen,alias,key){
  // Blank device state, only the disposable login is shared. Block every
  // external request and ensure no bulk import is required for this link.
  const second=await chrome.newContext({locale:'ru-RU',serviceWorkers:'block',viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  await second.addCookies(await c.cookies());
  let selected=0,unrelated=0;
  await second.route('**/*',async route=>{
    const r=route.request(),url=new URL(r.url());
    if(url.origin!==base)return route.abort();
    if(url.pathname==='/api/learner/artifacts/get'){
      if(url.searchParams.get('plan_ref')===alias){selected++;return route.continue();}
      unrelated++;return route.fulfill({status:404,json:{ok:false}});
    }
    if(url.pathname.startsWith('/api/learner/')&&r.method()!=='GET')return route.fulfill({status:403,json:{ok:false}});
    return route.continue();
  });
  try{
    const p=await second.newPage();
    p.on('pageerror',e=>errors.push(e.message));
    await p.goto(base+chosen,{waitUntil:'domcontentloaded'});
    const table=p.locator('#roomReaderTable tbody tr[data-row-idx]');
    await table.first().waitFor({state:'visible',timeout:25000});
    assert.equal(await table.count(),4);
    assert.equal(selected,1);assert.equal(unrelated,0);
    assert.equal(new URL(p.url()).searchParams.get('open'),alias);
    assert.equal(new URL(p.url()).searchParams.get('at'),'1');
    const count=await p.evaluate(async k=>{
      const rows=await window.__localDB.dbQuery('SELECT id FROM texts WHERE text_key=?',[k]);
      return rows.length;
    },key);
    assert.equal(count,1);
    console.log('PASS Studio video selected by plan opened by private reference on a blank device');
  }finally{await second.close();}
}
// Synthetic indices exercise the editor limit without authoring course content.
async function fullEditor(c){
  const p=await c.newPage();
  await p.goto(base+'/plan/?lang=ru');
  await p.setViewportSize({width:380,height:824});
  await btn(p,'Поставить цель').click();
  await field(p,'goal').fill('QA');
  await p.locator('summary').filter({hasText:'Вставить свою программу'}).click();
  await field(p,'paste').fill(Array.from({length:90},(_,i)=>'QA-'+(i+1)).join('\n'));
  const count=await p.evaluate(async()=>{
    const start=performance.now();
    document.querySelector('textarea[name=paste]').closest('details').querySelector('button').click();
    await new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done())));
    return {ms:Math.round(performance.now()-start),nodes:document.querySelectorAll('main *').length,
      height:document.body.scrollHeight,entries:Number(document.querySelector('[data-agenda-total]').dataset.agendaTotal)};
  });
  console.log('EDITOR LIMIT',JSON.stringify(count));
  assert.equal(count.entries,90);
  assert.ok(count.height<7200&&count.nodes<2500);
  await fits(p,'large-editor',false);
  const search=field(p,'search_steps');
  await search.fill('QA-89');
  await p.locator('.agendaToggle').click();
  await field(p,'title').fill('');
  await search.fill('QA-12');
  await btn(p,'Проверить план').click();
  assert.equal(await field(p,'title').count(),1);
  assert.equal(await field(p,'title').inputValue(),'');
  await field(p,'title').fill('QA-89 restored');
  await btn(p,'Предыдущие занятия').click();
  await btn(p,'Проверить план').click();
  await btn(p,'Утвердить программу').waitFor();
  assert.equal(await p.locator('.timeline li').count(),90);
  await p.close();
}
async function chapterSession(){
  const open=await context(safari,390,'ru'),g=await open.newPage();
  // A full chapter: its parts, every kind of exercise and the summary of one part.
  const piel=base+'/grammar/?lang=ru&topic=grammar:hebrew.binyan.piel';
  await g.goto(piel);await g.locator('.parts .topicCard').first().waitFor();await fits(g,'grammar-chapter');
  for(const id of await g.locator('.parts .topicCard').evaluateAll(l=>l.map(x=>new URL(x.href).searchParams.get('part')))){
    await g.goto(piel+'&part='+id);await g.locator('h1').waitFor();await fits(g,'grammar-part-'+id);
  }
  const paal=base+'/grammar/?lang=ru&topic=grammar:hebrew.binyan.paal';
  for(const [name,url] of [['paal',paal],['hifil',paal.replace('paal','hifil')],['preposition',paal.replace('binyan.paal','preposition.system')],['clause',paal.replace('binyan.paal','clause.she')],['hitpael',paal.replace('binyan.paal','binyan.hitpael')],['nifal',paal.replace('binyan.paal','binyan.nifal')],['noun',paal.replace('binyan.paal','noun.gender-number')],['adjective',paal.replace('binyan.paal','adjective.agreement')],['smichut',paal.replace('binyan.paal','construct.smichut')],['numbers',paal.replace('binyan.paal','numeral.cardinal')],['ordinal',paal.replace('binyan.paal','numeral.ordinal')],['passive',paal.replace('binyan.paal','passive.pual-hufal')]]){
    await g.goto(url);await g.locator('.parts .topicCard').first().waitFor();await fits(g,'grammar-'+name);
    for(const id of await g.locator('.parts .topicCard').evaluateAll(l=>l.map(x=>new URL(x.href).searchParams.get('part')))){
      await g.goto(url+'&part='+id);await g.locator('h1').waitFor();await fits(g,'grammar-'+name+'-'+id);
    }
  }
  await g.goto(paal+'&part=present');
  const they=g.locator('.exercise').filter({hasText:'Они спрашивают'}).first();
  await they.locator('input').fill('הן שואלות');await g.keyboard.press('Enter');await they.getByText('Верно',{exact:true}).waitFor();
  await g.goto(piel+'&part=regular');
  const part=name=>g.locator('.exercise').filter({hasText:name}).first();
  const lines=['חיפשתי','חיפשת','חפשת','חיפש','חיפשו','חיפשנו','חיפשתם','חיפשו'],cell=n=>part('Проспрягайте לְחַפֵּשׂ').locator('input').nth(n);
  for(const [i,x] of lines.entries())await cell(i).fill(x);
  await part('Проспрягайте לְחַפֵּשׂ').getByRole('button',{name:'Проверить'}).click();
  await part('Проспрягайте לְחַפֵּשׂ').getByText('7 / 8').waitFor();
  assert.equal(await cell(4).getAttribute('aria-invalid'),'true');
  await cell(4).fill('היא חיפשה');await g.keyboard.press('Enter');await part('Проспрягайте לְחַפֵּשׂ').getByText('8 / 8').waitFor();
  await part('Я заплатил').locator('input').fill('שילמנו');await g.keyboard.press('Enter');
  await part('Я заплатил').getByText('Это другая форма: прошедшее, мы.',{exact:false}).waitFor();
  await part('Я заплатил').locator('input').fill('אני שלמתי');await g.keyboard.press('Enter');await part('Я заплатил').getByText('Верно',{exact:true}).waitFor();
  await part('Кто это сказал').getByRole('button',{name:'мужчина'}).click();await part('Кто это сказал').getByText('Неверно',{exact:true}).waitFor();
  await g.getByRole('button',{name:'Без огласовок'}).click();assert.ok(await g.locator('.unpointed').first().isVisible());
  // WebKit for Windows does not report media requests, so a form is played in Chrome.
  const loud=await context(chrome,390,'ru'),h=await loud.newPage();await h.goto(piel+'&part=regular');
  const form=h.waitForResponse(r=>r.url().includes('/data/grammar/he-v1-'));
  await h.locator('.sayForm').first().click();assert.ok([200,206].includes((await form).status()));
  await h.locator('.sayForm[aria-pressed=true]').waitFor();await loud.close();
  await g.getByRole('button',{name:'Закончить и сохранить'}).click();
  await g.locator('a[href^="/api/auth/google/start"]').waitFor();
  await g.goto(piel+'&part=signs');
  const sort=part('Распределите');
  for(const [i,x] of ['пиэль','ифиль','пааль','итпаэль','пиэль','итпаэль','пааль','ифиль'].entries())await sort.locator('.sortRow').nth(i).getByRole('button',{name:x}).click();
  await sort.getByRole('button',{name:'Проверить'}).click();await sort.getByText('8 / 8').waitFor();
  await g.goto(piel+'&part=verbs');await g.getByRole('button',{name:'Начать подход'}).click();
  await g.getByRole('button',{name:'Показать ответ'}).click();await g.getByRole('button',{name:'Дальше'}).click();await g.getByText('2 / 10').waitFor();
  await g.locator('summary').filter({hasText:'Заметили ошибку?'}).click();
  await g.locator('.report').getByRole('button',{name:'Отправить'}).click();await g.getByText('Напишите хотя бы пару слов.').waitFor();
  await g.locator('.report textarea').fill('Проверка: опечатка');await g.locator('.report').getByRole('button',{name:'Отправить'}).click();
  await g.getByText('Спасибо, сообщение получено.').waitFor();
  assert.deepEqual((await query('SELECT topic,part,text FROM grammar_reports')).map(x=>Object.values(x)),[['grammar:hebrew.binyan.piel','verbs','Проверка: опечатка']]);
  await g.goto(piel+'&part=none');await g.locator('.parts').waitFor();
  await open.close();
  console.log('PASS a full grammar chapter on a phone');
}
// A learner who studies on the site: no plan, no assistant.
async function siteSession(){
  const c=await context(chrome,1280,'ru');
  await login(c);
  const page=await c.newPage(),b=name=>btn(page,name);
  await page.goto(base+'/plan/?lang=ru');
  await page.locator('.hero').getByText('Завтрашняя встреча',{exact:false}).waitFor();
  // The disposable library holds no videos, so the answer is empty and the card stays away.
  const empty=await page.evaluate(()=>fetch('/api/video-excerpts?minutes=20&level=alef').then(r=>r.json()));
  assert.deepEqual([empty.ok,empty.total,empty.items],[true,0,[]]);
  assert.equal((await page.request.get(base+'/api/video-excerpts?minutes=2')).status(),400);
  await page.locator('.clip').waitFor({state:'hidden'});
  const clip=n=>({title:'Беседа '+n,source:'כאן',path:'/library.html?public_corpus=media-a&public_work=w'+n+'&public_snapshot='+'a'.repeat(64)+'&at=10&to=25',
    from_line:11,to_line:26,start:'12:05',end:'14:20',seconds:135,words_per_minute:90,pace:'slow',common_words_pct:81,topic_lines:n});
  await page.route('**/api/video-excerpts?*',r=>{const q=new URL(r.request().url()).searchParams,n=Number(q.get('skip'));
    return r.fulfill({json:q.get('q')==='крокодил'?{ok:true,total:0,items:[],next:null}:{ok:true,total:2,items:[clip(n+1)],next:null}});});
  await page.reload();
  await page.locator('.clip').getByText('Беседа 1').waitFor();
  assert.match(await page.locator('.clip a.accent').getAttribute('href'),/at=10&to=25$/);
  await b('Другой отрывок').click();await page.locator('.clip').getByText('Беседа 2').waitFor();
  assert.equal(await b('Другой отрывок').count(),0);
  await page.locator('.clip summary').click();await page.locator('.clip input').fill('крокодил');await b('Подобрать').click();
  await page.locator('.clip').getByText('Видео с такой темой нет.',{exact:false}).waitFor();
  await page.locator('.clip input').fill('');await b('Подобрать').click();await page.locator('.clip').getByText('Беседа 1').waitFor();
  await fits(page,'site-today');
  await page.locator('nav [data-tab=lessons]').click();
  await page.locator('.lessonCard').nth(23).waitFor();
  assert.equal(await page.locator('.lessonCard').getByText('или два занятия по 15',{exact:false}).count(),10);await fits(page,'site-lessons');
  await page.goto(base+'/plan/?lang=ru');await page.locator('.hero').waitFor();
  await page.locator('nav [data-tab=grammar]').click();
  await page.waitForURL(/\/grammar\//);
  await page.locator('.topicCard').filter({hasText:'Итпаэль'}).waitFor();await fits(page,'grammar-list');
  await page.locator('[name=q]').fill('будущее время');
  assert.equal(await page.locator('.topicCard').count(),1);
  await page.locator('[name=q]').fill('квант');await page.getByText('Такой темы пока нет.').waitFor();
  const old=await page.goto(base+'/plan/?lang=ru&topic=grammar:hebrew.spelling.same-sound');assert.equal(old.status(),200);
  await page.waitForURL(/\/grammar\/\?topic=.*same-sound/);await page.locator('.sentence').first().waitFor();await fits(page,'grammar-letters');
  await page.goto(base+'/grammar/?lang=ru&topic=grammar:hebrew.binyan.hitpael');
  const task=n=>page.locator('.exercise').nth(n);
  await task(0).locator('input').fill('היא התקשרה');await page.keyboard.press('Enter');
  await task(0).getByText('Верно',{exact:true}).waitFor();
  await task(1).locator('input').fill('אני מצטער');await task(1).getByRole('button',{name:'Проверить'}).click();
  await task(1).getByRole('button',{name:'Была ошибка'}).click();
  await task(2).getByRole('button',{name:'Показать ответ'}).click();
  await task(2).getByText('Отмечено: повторить').waitFor();
  await page.locator('details summary').filter({hasText:'Таблицы форм'}).click();
  await fits(page,'grammar-topic');
  // The recording really plays: a file, a type the browser accepts and a policy that lets it through.
  const heard=page.waitForResponse(r=>r.url().includes('/data/grammar/he-v1-'));
  await page.locator('.sentence .play').first().click();
  assert.ok([200,206].includes((await heard).status()));
  await page.locator('.sentence .play[aria-pressed=true]').first().waitFor();
  await page.locator('.sentence .play[aria-pressed=false]').first().waitFor();
  await page.waitForFunction(()=>!document.querySelector('.play[aria-pressed=true]'),null,{timeout:15000});
  assert.equal(await page.locator('.play[data-failed]').count(),0);
  await b('Закончить и сохранить').click();await page.waitForURL(/\/plan\//);
  await page.locator('main form').waitFor();
  assert.match(await field(page,'summary').inputValue(),/Верно 1 из 3/);
  await fits(page,'site-journal');
  await b('Подтвердить итог').click();await page.getByText('Занятие записано.',{exact:false}).waitFor();
  await page.goto(base+'/plan/?lang=ru');
  await page.locator('.hero').getByText('В прошлый раз здесь были ошибки.').waitFor();
  await fits(page,'site-warmup');
  // A guest reads the same pages and has no marks.
  const open=await context(safari,390,'ru'),g=await open.newPage();
  await g.goto(base+'/grammar/?lang=ru');await g.locator('.topicCard').first().waitFor();
  assert.equal(await g.locator('.badge.amber').count(),0);
  await g.locator('.topicCard').filter({hasText:'Итпаэль'}).click();
  await g.locator('.exercise').nth(0).locator('input').fill('היא התקשרה');await g.keyboard.press('Enter');
  await g.getByText('Верно',{exact:true}).waitFor();await fits(g,'grammar-guest');
  await g.getByRole('button',{name:'Закончить и сохранить'}).click();
  assert.match(await g.locator('a[href^="/api/auth/google/start"]').getAttribute('href'),/finish%3D1/);
  await open.close();
  // The start screens name the same step.
  await page.goto(base+'/library.html');
  await page.locator('.learning-corpus-entry[href="/grammar/"]').waitFor({timeout:30000});
  await page.locator('.learning-home-action[href="/grammar/"]').waitFor();
  const line=page.locator('.learning-home-action[href="/plan/"]');
  await line.getByText('Повторить: Итпаэль',{exact:false}).waitFor({timeout:30000});
  await page.screenshot({path:path.join(out,'site-room.png')});
  await page.goto(base+'/?studio=materials');
  await page.locator('#scToday a').getByText('Повторить: Итпаэль',{exact:false}).waitFor({timeout:30000});
  await page.getByText('Добро пожаловать в LinguistPro').waitFor();await page.keyboard.press('Escape');
  await page.screenshot({path:path.join(out,'site-studio.png')});
  console.log('STUDIO LINE',await page.locator('#scToday a').evaluate(x=>[x.getBoundingClientRect().height,getComputedStyle(x).padding,...[...x.children].map(y=>y.getBoundingClientRect().height)].join(' ')));
  for(const [browser,width,lang] of [[chrome,320,'ru'],[safari,390,'he'],[chrome,360,'en']]){
    const small=await context(browser,width,lang,true);await small.addCookies(await c.cookies());
    const s=await small.newPage();
    await s.goto(base+'/plan/?lang='+lang);await s.locator('.session .timeChoice[aria-pressed=true]').waitFor();await fits(s,'site-today-'+width);
    await s.goto(base+'/plan/?view=lessons&lang='+lang);await s.locator('.lessonCard').first().waitFor();await fits(s,'site-lessons-'+width);
    await s.goto(base+'/plan/?view=course&lang='+lang);await s.locator('.course .timeline').waitFor({state:'attached'});await fits(s,'site-course-'+width);
    await s.goto(base+'/grammar/?lang='+lang+'&topic=grammar:hebrew.binyan.hitpael');await s.locator('.exercise').first().waitFor();
    await s.locator('.badge.amber').first().waitFor();await s.locator('details').first().evaluate(d=>{d.open=true;});await fits(s,'grammar-topic-'+width);
    await s.goto(base+'/grammar/?lang='+lang);await s.locator('.topicCard .badge.amber').waitFor();await fits(s,'grammar-list-'+width);
    await s.goto(base+'/plan/?lang='+lang+'&ready=bet-tomorrow-meeting');
    for(let stage=1;stage<=6;stage++){
      await s.locator('.eyebrow').filter({hasText:new RegExp(stage+'.*6')}).waitFor();
      await s.locator('main').evaluate(m=>m.querySelectorAll('details').forEach(d=>{d.open=true;}));
      await fits(s,'site-lesson-'+width+'-'+stage);
      if(stage<6)await s.locator('.formActions .btn').first().click();
    }
    for(const lesson of width===320?['alef-plus-weekend','bet-sorry-i-mixed-up','bet-two-apartments']:[])for(const stage of [2,3,5]){
      await s.goto(base+'/plan/?lang='+lang+'&ready='+lesson+'&stage='+stage);
      await s.locator('.eyebrow').filter({hasText:new RegExp(stage+'.*6')}).waitFor();
      await s.locator('main').evaluate(m=>m.querySelectorAll('details').forEach(d=>{d.open=true;}));
      await fits(s,lesson+'-'+stage);
    }
    // The four earlier lessons were viewed at release; two stay as samples next to the beginner's lessons.
    for(const lesson of width===320?['alef-plus-agree-on-time','bet-understand-the-task','alef-nice-to-meet-you','alef-order-at-a-cafe','alef-at-the-shop']:width===360?['alef-find-the-way','alef-my-day','alef-whose-is-it']:['alef-nice-to-meet-you']){
      // One request opens the whole lesson, so the stages are turned with the button.
      await s.goto(base+'/plan/?lang='+lang+'&ready='+lesson);
      for(let stage=1;stage<=8;stage++){
        await s.locator('.eyebrow').filter({hasText:new RegExp(stage+'.*8')}).waitFor();
        await s.locator('main').evaluate(m=>m.querySelectorAll('details').forEach(d=>{d.open=true;}));
        await fits(s,lesson+'-'+width+'-'+stage);
        if(stage<8)await s.locator('.formActions .btn').first().click();
      }
    }
    await small.close();
  }
  await page.goto(base+'/plan/?lang=ru&ready=bet-tomorrow-meeting&stage=3');
  await b('Следующий этап').click();await b('Закончить и сохранить').click();
  await page.locator('main form').waitFor();await b('Подтвердить итог').click();
  await page.getByText('Занятие записано.',{exact:false}).waitFor();
  await page.goto(base+'/plan/?lang=ru');
  await page.getByText('Вы остановились перед этапом 5 из 6.').waitFor();
  const {journal}=await (await c.request.get(base+'/api/me/learning-plan')).json();
  assert.equal(journal.length,2);assert.equal(journal[0].from,'');assert.equal(journal[1].topics[0].status,'again');
  // A lesson about a situation: the conversation is heard before it is read, and the first half is a whole session.
  await page.goto(base+'/plan/?lang=ru&ready=alef-plus-agree-on-time');
  await page.locator('.eyebrow').getByText('Этап 1 из 8',{exact:false}).waitFor();await fits(page,'site-half-1');
  await b('Следующий этап').click();await page.locator('.hearAll .play').waitFor();
  assert.equal(await page.getByText('הַמִּבְחָן בְּעוֹד יוֹמַיִם').isVisible(),false);
  const talk=page.waitForResponse(r=>r.url().includes('/data/grammar/he-v1-'));
  await page.locator('.hearAll .play').click();assert.ok([200,206].includes((await talk).status()));
  await page.locator('.hearAll .play[aria-pressed=true]').waitFor();
  assert.ok(await page.evaluate(()=>document.querySelectorAll('.play[data-failed]').length===0));
  await fits(page,'site-half-2');
  await b('Следующий этап').click();await b('Следующий этап').click();
  await page.getByText('Первая половина урока пройдена.',{exact:false}).waitFor();await fits(page,'site-half-4');
  await b('Закончить и сохранить').click();await page.locator('main form').waitFor();
  assert.match(await field(page,'summary').inputValue(),/этап 4 из 8/);await b('Подтвердить итог').click();
  await page.getByText('Занятие записано.',{exact:false}).waitFor();
  await page.goto(base+'/plan/?lang=ru&view=lessons');await page.getByText('Вы остановились перед этапом 5 из 8.').waitFor();
  await page.goto(base+'/plan/?lang=ru&ready=alef-plus-agree-on-time&stage=8');await page.locator('.clip').waitFor();await fits(page,'site-half-8');
  // A beginner answers in Russian letters, hears the reading text and one more recording at the end.
  await page.goto(base+'/plan/?lang=ru&ready=alef-order-at-a-cafe');await page.getByText('Нет ивритской клавиатуры?',{exact:false}).waitFor();
  const typed=page.locator('.exercise').first();
  await typed.locator('input').fill('Ани роцэ лиштот кафе');await typed.locator('button').first().click();
  await typed.getByText('אֲנִי רוֹצֶה לִשְׁתּוֹת קָפֶה').first().waitFor();await fits(page,'site-alef-1');
  await page.goto(base+'/plan/?lang=ru&ready=alef-order-at-a-cafe&stage=5');await page.getByText('Послушать текст').waitFor();
  assert.equal(await page.getByText('майа, ани раев!',{exact:false}).isVisible(),false);await fits(page,'site-alef-5');
  await page.goto(base+'/plan/?lang=ru&ready=alef-order-at-a-cafe&stage=8');await page.getByText('Послушать запись').waitFor();
  const again=page.waitForResponse(r=>r.url().includes('/data/grammar/he-v1-'));
  await page.locator('.hearAll .play').last().click();assert.ok([200,206].includes((await again).status()));await fits(page,'site-alef-8');
  await page.goto(base+'/plan/?lang=ru');
  // The whole grammar as a plan: one press, the first step opens its page, the confirmed summary closes the step.
  await page.locator('nav [data-tab=today]').waitFor();await fits(page,'site-course-invite');
  await b('Выбрать этап и дни').click();await page.locator('.stageChoice').nth(2).waitFor();
  await page.locator('[data-stage=bet]').click();await b('Начать этап «Бет»').waitFor();await fits(page,'site-course');
  await page.locator('[data-minutes="45"]').click();await page.locator('[data-minutes="45"][aria-pressed=true]').waitFor();
  await b('Начать этап «Бет»').click();
  const go=page.locator('.hero a.accent');await go.waitFor();await page.locator('.clip').getByText('Беседа 1').waitFor();await fits(page,'site-course-today');
  assert.match(await go.getAttribute('href'),/^\/grammar\/\?topic=.*&part=.*&to=/);
  await go.click();await page.waitForURL(/\/grammar\//);
  await page.getByText('В занятии плана есть ещё часть',{exact:false}).waitFor();
  while(new URL(page.url()).searchParams.has('to')){
    const u=new URL(page.url());
    if(u.searchParams.get('part')===u.searchParams.get('to'))break;
    await page.locator('.pager a').last().click();await page.waitForURL(x=>x.href!==u.href);await page.locator('h1').waitFor();
  }
  await page.getByText('Это последняя часть занятия по плану.',{exact:false}).waitFor();await fits(page,'site-course-part');
  await b('Закончить и сохранить').click();await page.locator('main form').waitFor();
  assert.ok(await page.locator('[name=step]').isChecked());await field(page,'minutes').fill('30');await fits(page,'site-course-finish');
  await b('Подтвердить итог').click();await page.locator('.hero a.accent').waitFor();
  const {plan}=await (await c.request.get(base+'/api/me/learning-plan')).json();
  assert.equal(plan.log.length,1);assert.ok(plan.program.lessons.length>50);
  const {stages}=await (await c.request.get(base+'/api/me/learning-plan/course')).json();
  assert.ok(stages[2].done>=2);
  await c.close();
  await query('DELETE FROM learning_plan_results');await query('DELETE FROM learning_plans');
  await query('DELETE FROM learning_journal');
  console.log('PASS a session without a plan or an assistant, and the same step in the Room and the Studio');
}
// «Иврит для жизни и учёбы»: choose days and time, take the first check and one day of a theme.
async function lifeSession(){
  const c=await context(chrome,1280,'ru');
  await login(c);
  const page=await c.newPage(),b=name=>btn(page,name);
  const board=async()=>(await c.request.get(base+'/api/me/learning-plan')).json();
  await page.goto(base+'/plan/?lang=ru');
  await b('Выбрать дни и время').click();await b('Начать программу').waitFor();await fits(page,'life-choose');
  await page.locator('[data-minutes="50"][aria-pressed=true]').waitFor();
  await page.locator('[data-minutes="30"]').click();await page.locator('[data-minutes="30"][aria-pressed=true]').waitFor();
  await page.locator('[name=yael]').check();await page.locator('.course[aria-busy=false]').waitFor();
  await b('Начать программу').click();
  const go=page.locator('.hero .accent').first();await go.waitFor();
  await page.locator('.hero').getByText('Входная проверка',{exact:false}).first().waitFor();await fits(page,'life-today');
  let plan=(await board()).plan;
  assert.equal(plan.program.lessons.length,77);assert.deepEqual(plan.program.long_days,[5,6]);assert.equal(plan.program.long_minutes,50);
  await go.click();await page.locator('h1').filter({hasText:'Входная проверка'}).waitFor();
  await page.waitForURL(/ready=life-check-start&day=1/);
  // Points only for what was really done: listening is ticked as watched, speaking is left alone.
  const box=name=>page.locator('label').filter({hasText:name}).locator('input');
  await box('Отрывок посмотрен один раз').check();await box('Понятно, о чём речь').check();
  const tasks=page.locator('.exercise');assert.equal(await tasks.count(),3);
  await tasks.nth(0).locator('input').fill('הזמן והמרחק');await page.keyboard.press('Enter');await tasks.nth(0).getByText('Верно',{exact:true}).waitFor();
  for(const n of [1,2])await tasks.nth(n).getByRole('button',{name:'Показать ответ'}).click();
  await fits(page,'life-check');
  await b('Закончить и сохранить').click();await page.locator('main form').waitFor();
  assert.ok(await page.locator('[name=step]').isChecked());await field(page,'minutes').fill('20');await fits(page,'life-check-finish');
  await b('Подтвердить итог').click();await page.locator('.hero .accent').first().waitFor();
  const after=await board();
  assert.deepEqual(after.plan.log[0].probes,{listening:1,task:1});
  await page.locator('.hero').getByText('Договориться о времени',{exact:false}).first().waitFor();
  await tab(page,'results');await page.locator('table.probes').waitFor();await fits(page,'life-results');
  for(let day=1;day<=6;day++){
    await page.goto(base+'/plan/?lang=ru&ready=life-meet-time&day='+day);
    await page.locator('.eyebrow').filter({hasText:'занятие '+day+' из 6'}).waitFor();
    await page.locator('main').evaluate(m=>m.querySelectorAll('details').forEach(d=>{d.open=true;}));
    await fits(page,'life-day-'+day);
  }
  await page.goto(base+'/plan/?lang=ru&ready=life-meet-time&day=1');
  const play=page.locator('.play').first();
  if(await play.count()){
    const heard=page.waitForResponse(r=>r.url().includes('/data/grammar/he-v1-'));await play.click();
    assert.ok([200,206].includes((await heard).status()));assert.equal(await page.locator('.play[data-failed]').count(),0);
  }else console.log('NOTE no recordings yet');
  for(const [browser,width,lang] of [[chrome,320,'ru'],[safari,390,'he'],[chrome,360,'en']]){
    const small=await context(browser,width,lang,true);await small.addCookies(await c.cookies());
    const s=await small.newPage();
    await s.goto(base+'/plan/?view=life&lang='+lang);await s.locator('.course[aria-busy=false] .timeline').waitFor({state:'attached'});await fits(s,'life-choose-'+width);
    for(const url of ['ready=life-check-2&day=1','ready=life-choose&day=1','ready=life-choose&day=2','ready=life-choose&day=3','ready=life-choose&day=5']){
      await s.goto(base+'/plan/?lang='+lang+'&'+url);await s.locator('.formActions .btn').waitFor();
      await s.locator('main').evaluate(m=>m.querySelectorAll('details').forEach(d=>{d.open=true;}));
      await fits(s,'life-'+url.replace(/ready=life-|&day=/g,'-')+width);
    }
    await s.goto(base+'/plan/?view=results&lang='+lang);await s.locator('table.probes').waitFor();await fits(s,'life-results-'+width);
    await small.close();
  }
  await c.close();
  await query('DELETE FROM learning_plan_results');await query('DELETE FROM learning_plans');await query('DELETE FROM learning_journal');
  console.log('PASS the program for life and study: choice, first check, six days, points');
}
async function scenario(){
  const c=await context(chrome,1366,'ru');
  const me=await login(c),uid=me.user.id;
  const api=base+'/api/me/learning-plan',headers={'X-LP-CSRF':me.csrf};
  const load=async()=>{const r=await c.request.get(api,{headers});assert.equal(r.status(),200);return r.json();};
  const post=async data=>{const r=await c.request.post(api,{headers:{...headers,'X-LP-Plan-Audience':(await load()).audience},data});assert.equal(r.status(),200);return r.json();};
  assert.equal((await c.request.post(base+'/api/auth/consent',{headers,data:{key:'cloud_texts',granted:true,version:REQUIRED_CONSENT_VERSION}})).status(),200);
  if(process.env.LP_PLAN_LARGE)await fullEditor(c);
  const one=await authorize(c,base,'Assistant1'),two=await authorize(c,base,'Assistant2');
  assert.notEqual(one.id,two.id);
  const read='read_learning_plan';
  assert.equal((await one(read)).error,'PLAN_ACCESS_REQUIRED');
  const page=await c.newPage(),statuses=[];
  c.on('response',r=>{if(r.url().includes('/api/me/learning-plan')){statuses.push(r.status());if(r.status()===429)console.log('429 after',statuses.length,r.url().slice(base.length,base.length+70));}});
  const b=name=>btn(page,name),f=name=>field(page,name);
  await page.goto(base+'/plan/?lang=ru');
  await b('Поставить цель').waitFor();
  await page.locator('.session[aria-busy=false]').waitFor();
  await timing(page,'account-empty');
  await fits(page,'empty');
  await b('Поставить цель').focus();await page.keyboard.press('Enter');
  await fits(page,'goal-start');
  await f('goal').fill('Проверка цели');
  await page.locator('summary').filter({hasText:'Профессия, темы'}).click();
  await f('profession').fill('Engineering');
  await page.locator('[name=priority_skills][value=listening]').check();
  await page.locator('summary').filter({hasText:'Настроить знакомость'}).click();
  await f('target_comfort').fill('80');await b('Проверить план').click();
  assert.equal(await f('target_balanced').evaluate(x=>x.validity.valid),false);
  await f('target_comfort').fill('96');await f('target_balanced').fill('86');
  await fits(page,'custom-targets');
  await f('level').selectOption('alef_plus');await f('target').selectOption('bet');
  await f('topics').fill('Тема А, тема Б');await f('preferences').fill('Проверка предпочтений');
  // A lost acknowledgement after COMMIT must not duplicate a private draft.
  await page.locator('summary').filter({hasText:'Вставить свою программу'}).click();
  await f('paste').fill('Unfinished A\nUnfinished B');
  await page.route('**/api/me/learning-plan',async route=>{
    const response=await route.fetch();assert.equal(response.status(),200);await route.abort();
  },{times:1});
  await b('Сохранить черновик').click();
  await page.locator('#feedback').waitFor();
  assert.equal((await load()).drafts.length,1);
  assert.equal((await load()).active,null);
  await page.route('**/api/me/learning-plan',r=>r.fulfill({status:429,json:{ok:false}}),{times:1});
  await b('Сохранить черновик').click();await page.locator('#feedback').filter({hasText:'через минуту'}).waitFor();
  await b('Сохранить черновик').click();
  await b('Продолжить правку').waitFor();
  assert.match(await page.locator('#status').innerText(),/уже был принят/);
  assert.equal((await load()).drafts.length,1);
  await fits(page,'private-drafts');
  await b('Продолжить правку').click();
  await f('goal').fill('Вторая копия');
  const remote=await context(safari,380,'ru');
  await remote.addCookies(await c.cookies());
  const remotePage=await remote.newPage();
  await remotePage.goto(base+'/plan/?lang=ru');
  await btn(remotePage,'Продолжить правку').click();
  assert.equal(await field(remotePage,'goal').inputValue(),'Проверка цели');
  assert.equal(await field(remotePage,'paste').inputValue(),'Unfinished A\nUnfinished B');
  await field(remotePage,'paste').fill('');
  await btn(remotePage,'Сохранить черновик').click();
  await btn(remotePage,'Продолжить правку').waitFor();await remote.close();
  await b('Сохранить черновик').click();
  await b('Сохранить отдельную копию').waitFor();
  assert.equal(await f('goal').inputValue(),'Вторая копия');
  await b('Сохранить отдельную копию').click();
  const secondDraft=page.locator('main .listRow').filter({hasText:'Вторая копия'});
  await secondDraft.waitFor();assert.equal((await load()).drafts.length,2);
  await secondDraft.getByRole('button',{name:'Удалить черновик'}).click();
  await page.locator('dialog .danger').click();await secondDraft.waitFor({state:'detached'});
  assert.equal((await load()).drafts.length,1);
  await b('Продолжить правку').click();
  assert.equal(await f('goal').inputValue(),'Проверка цели');
  await b('Проверить план').click();
  await fits(page,'first-preview');
  // The learner changes a permission on another device after opening preview.
  const permission=async (plan,extra={})=>{
    const state=await (await c.request.get(base+'/api/me/assistant/study-access')).json();
    const expected=state.connections.find(x=>x.id===two.id).expected;
    const r=await c.request.post(base+'/api/me/assistant/study-access',{headers,
      data:{connection:two.id,expected,plan,catalog:false,words:false,progress:false,...extra}});
    assert.equal(r.status(),200);
  };
  await permission(true);await b('Сохранить цель').click();
  await page.locator('#feedback .visibilityInfo').filter({hasText:'Assistant2'}).waitFor();
  assert.equal((await two(read)).status,'NO_ACTIVE_PLAN');
  assert.equal((await load()).drafts.length,1);
  await fits(page,'changed-consent');
  await permission(false);await b('Сохранить цель').click();
  await page.locator('#feedback .visibilityInfo').filter({hasText:'только вы'}).waitFor();
  assert.equal((await load()).active,null);
  await b('Сохранить цель').click();
  console.log('PASS approval stopped on a recipient change, new audience shown, edits preserved');
  await b('Добавить занятия').waitFor();
  assert.equal((await load()).drafts.length,0);
  console.log('PASS lost reply after commit, cross-device draft, concurrent edit recovery and confirmed activation');
  await b('Добавить занятия').waitFor();
  const original=(await load()).plan;assert.equal(original.state,'planning');
  assert.equal(original.program.lessons.length,0);
  await legacyConsent(c,one.id);
  await grant(c,one.id);
  const current=await one(read);assert.equal(current.profile.goal,'Проверка цели');
  assert.equal(current.profile.profession,'Engineering');assert.deepEqual(current.profile.priority_skills,['listening']);
  assert.equal(current.profile.targets.balanced,86);
  assert.equal((await two(read)).error,'PLAN_ACCESS_REQUIRED');
  const start=new Date(Date.now()-4*86400000).toISOString().slice(0,10);
  const program={...current.profile,start,lessons:[1,2,3].map(i=>({
    title:'Проверка №'+i,task:'Шаг '+i,skill:'reading',module:'Раздел A',keywords:['Проверка']
  }))};
  const staged=await one('propose_learning_plan',{program,expected:current.expected,replace_remaining:true});
  assert.equal(staged.status,'pending');assert.equal((await load()).plan.revision,original.revision);
  assert.ok(staged.review_url.startsWith('https://linguistpro.kolosei.com/plan/?offer='));
  await checkWorker(c,staged.review_url);
  await page.goto(base+'/plan/'+new URL(staged.review_url).search);
  await page.getByText('Что предложил помощник',{exact:true}).waitFor();
  assert.equal(await b('Сохранить черновик').count(),0);
  await f('goal').fill('Утверждённая цель <b> & עברית');
  await b('Проверить план').click();await b('Сохранить изменения').click();
  await b('Начать занятие').waitFor();
  assert.equal(await page.locator('main b').count(),0);
  const updated=await one(read);
  assert.equal(updated.completed,0);assert.equal(updated.overdue,true);
  assert.equal(updated.profile.goal,'Утверждённая цель <b> & עברית');
  await fits(page,'today');
  await b('Перенести занятия').click();
  await b('Проверить даты').click();
  await b('Сохранить даты').click();
  await b('Начать занятие').waitFor();
  const moved=await one(read);assert.equal(moved.overdue,false);
  assert.equal(moved.completed,0);
  await b('Начать занятие').click();
  await f('minutes').fill('15');await f('mode').selectOption('challenge');
  const adapt=page.locator('details').filter({has:f('adapt_action')});
  await adapt.locator('summary').click();
  const prompts=new Set();
  for(const action of ['simple','retell','terms','bilingual','drills','separateLesson']){
    await f('adapt_action').selectOption(action);await f('adapt_level').selectOption('bet');
    const prompt=await adapt.locator('textarea').inputValue();
    assert.ok(prompt.includes('Бет')&&prompt.includes('Оригинал оставь без изменений'));
    assert.ok(!prompt.includes('Утверждённая цель'));prompts.add(prompt);
  }
  assert.equal(prompts.size,6);
  await f('appendAfter').check();
  assert.match(await adapt.locator('textarea').inputValue(),/Сохрани все оставшиеся занятия/);
  await fits(page,'adapt-choices');await adapt.locator('summary').click();
  await page.locator('.stages button').nth(1).click();
  await f('resume').fill('Место продолжения');
  await page.locator('.picker summary').first().click();
  await f('sources').selectOption('personal');
  await b('Найти варианты').click();await page.getByText('Подходящих вариантов пока нет.',{exact:false}).waitFor();
  await page.locator('.picker summary').first().click();
  await fits(page,'checkpoint');
  await b('Сохранить место').click();await b('Продолжить').waitFor();
  await grant(c,two.id);
  const continued=await two(read,{minutes:10});
  assert.equal(continued.checkpoint.stage,'practice');assert.equal(continued.checkpoint.resume,'Место продолжения');
  assert.equal(continued.budget.minutes,10);assert.equal(continued.budget.fit.mode,'challenge');
  assert.equal((await one('read_study_profile',{section:'summary'})).error,'STUDY_ACCESS_REQUIRED');
  const result={summary:'Итог проверки',minutes:11,mode:'challenge',effort:'hard',outcome:'hint',advice:'Рекомендация',revisit:['повторение']};
  Object.assign(result,{difficulties:['Общая трудность'],next_step:'Место продолжения',hypothesis:'Проверить гипотезу'});
  const r=await two('propose_learning_result',{expected:continued.expected,lesson_id:'s1',result});
  assert.equal(r.status,'pending');assert.equal((await load()).plan.log.length,0);
  await page.goto(base+'/plan/'+new URL(r.review_url).search);await b('Подтвердить итог').waitFor();
  // The assistant has filled everything in: the rest is folded, on a phone too.
  assert.equal(await f('advice').isVisible(),false);
  await page.setViewportSize({width:390,height:844});await fits(page,'step-offer-390');await page.setViewportSize({width:1366,height:900});
  await f('summary').fill('Уточнённый итог');
  await b('Подтвердить итог').click();await b('Начать занятие').waitFor();
  await one.restart();
  console.log('PASS two independent MCP SDK clients, OAuth authorization screens and a fresh session after token refresh');
  const resume=await one(read);
  assert.equal(resume.next.id,'s2');assert.equal(resume.last.summary,'Уточнённый итог');
  assert.equal(resume.last.hypothesis,'Проверить гипотезу');
  assert.equal(resume.last.next_step,'Место продолжения');
  assert.equal(resume.last.from,'Assistant2');assert.equal(resume.checkpoint,null);
  await tab(page,'results');await fits(page,'results');
  await page.getByText('72% → 74%').waitFor();
  const axis=field(page,'practice_channel');
  const originalAxis=await axis.inputValue();
  const anotherAxis=originalAxis==='listening'?'reading':'listening';
  await axis.selectOption(anotherAxis);
  assert.equal(await page.getByText('72% → 74%').count(),0);
  await axis.selectOption(originalAxis);
  await page.getByText('72% → 74%').waitFor();
  await b('Вернуть исходную нагрузку').click();await page.locator('dialog .primary').click();
  await page.getByText('72%',{exact:true}).waitFor();
  await tab(page,'settings');
  const [download]=await Promise.all([page.waitForEvent('download'),b('Скачать план с итогами').click()]);
  const exported=JSON.parse(fs.readFileSync(await download.path(),'utf8'));
  assert.equal(exported.plan.log[0].summary,'Уточнённый итог');assert.ok(!JSON.stringify(exported).includes(me.csrf));
  await fits(page,'settings');
  // Check cross-engine, small screen editing and merge boundaries.
  for(const [browser,width,lang] of [[safari,390,'ru'],[chrome,320,'ru'],[chrome,360,'he'],[safari,320,'en']]){
    const small=await context(browser,width,lang,true);
    await small.addCookies(await c.cookies());
    const mobile=await small.newPage();
    await mobile.goto(base+'/plan/?lang='+lang);
    await mobile.locator('nav:visible').waitFor();
    await fits(mobile,'today-'+width+'-'+lang);
    await tab(mobile,'results');await fits(mobile,'results-'+width+'-'+lang);
    await tab(mobile,'program');await fits(mobile,'program-'+width+'-'+lang);
    await mobile.locator('main .primary').first().click();
    await field(mobile,'goal').waitFor();
    assert.equal(await field(mobile,'title').count(),2);
    await fits(mobile,'form-'+width+'-'+lang);
    await small.close();
  }
  // The old cards and review state stay independent from learning plan state.
  const privateKey='fixture-personal-video';
  const video=JSON.stringify({texts:[{title:'Видео проверки',text_key:privateKey,
    topic:'Проверка',rows:Array.from({length:4},(_,i)=>({order_index:i,he_plain:'שלום מה השעה שם',he_niqqud:'שָׁלוֹם מָה הַשָּׁעָה שם'})),
    source_meta:{source:{audio:{durationSec:48,video:{videoId:'abcdefghijk'},timing:{entries:Array.from({length:4},(_,o)=>({o,t:o*10,end:o*10+8}))}}}},progress:{last_row_idx:1}}]});
  await query("INSERT INTO learner_artifacts(user_id,kind,artifact_key,updated_at,payload_json) VALUES(?,'text_bundle',?,?,?)",[uid,privateKey,baseTime,video]);
  await query("INSERT INTO learner_artifact_meta(user_id,kind,artifact_key,title,rows_count) VALUES(?,'text_bundle',?,'Видео проверки',4)",[uid,privateKey]);
  // Seed only this disposable server. No personal source or account is imported.
  for(const [i,[word,kind,days,grade,meta]] of [
    ['pid:3126','mark',5,null,{status:'known'}],['pid:5402','mark',5,null,{status:'new'}],
    ['pid:3193','mark',5,null,{status:'known'}],['pid:3194','mark',5,null,{status:'new'}],
    ['pid:3126','review',4,4,{evidence_scope:'unsupported_production'}],
    ['pid:3126','review',1,4,{evidence_scope:'unsupported_production'}],
    ['pid:5402','review',1,3,{evidence_scope:'context_supported'}]
  ].entries())await query(`INSERT INTO review_log(user_id,id,item_key,kind,reviewed_at,grade,source,channel,meta_json)
    VALUES(?,?,?,?,?,?,'fixture','reverse:typed',?)`,[uid,'qa'+i,word,kind,new Date(Date.now()-days*86400000).toISOString(),grade,JSON.stringify(meta)]);
  const initialReviews=await query('SELECT * FROM review_log WHERE user_id=? ORDER BY id',[uid]);
  const suggestions=await one('suggest_plan_materials',{expected:(await one(read)).expected,sources:'personal'});
  assert.ok(suggestions.warnings.includes('catalog_disabled'));assert.equal(suggestions.items.length,0);
  await permission(true,{words:true,progress:true,catalog:true,selection:true});
  const args={expected:(await two(read)).expected,sources:'personal',kind:'video',minutes:15};
  const choice=await two('suggest_plan_materials',args);
  assert.equal(choice.policy_version,4);assert.equal(choice.items.length,1);
  assert.ok(choice.items[0].workload.portion.strategy);
  assert.doesNotMatch(JSON.stringify(choice),/pid:|word_evidence|"resolution"|fixture-personal-video|שלום|item_key|start_seconds|markedKnown/);
  await permission(true);
  assert.ok((await two('suggest_plan_materials',args)).warnings.includes('catalog_disabled'));
  console.log('PASS live SDK adaptive selection, scoped metadata and revocation in a disposable account');
  // The tab was opened before both changes to the receiving connection.
  // Reload the actual audience before starting a new session.
  await page.reload();await page.locator('nav:visible').waitFor();
  await tab(page,'today');await b('Начать занятие').click();
  await page.locator('.picker summary').first().click();await f('sources').selectOption('personal');await f('kind').selectOption('video');
  await f('query').fill('проверки');
  await b('Найти варианты').click();await b('Выбрать для занятия').first().waitFor();
  await page.locator('.pick .loadAdvice').waitFor();
  await page.locator('.pick summary').filter({hasText:'Как оценена нагрузка'}).click();
  const wordTable=page.locator('.pick .wordBreakdown');
  await page.locator('.pick summary').filter({hasText:'Что известно о словах'}).click();
  await wordTable.waitFor();
  assert.deepEqual(await wordTable.locator('tbody tr').first().locator('td').allTextContents(),['1','3']);
  assert.equal(await wordTable.locator('tbody tr').count(),6);
  assert.deepEqual(await page.locator('.pick .wordGaps dd').allTextContents(),['3']);
  assert.match(await page.locator('.pick .wordGaps dt').innerText(),/уточнить разбор/);
  await page.getByText('После перерыва от суток',{exact:false}).waitFor();
  await page.getByText('С опорой на контекст',{exact:false}).waitFor();
  assert.ok(!(await page.locator('.pick').first().innerText()).includes('%'));
  await fits(page,'adaptive-results');
  await page.locator('.pick').first().screenshot({path:path.join(out,'adaptive-card.png')});
  for(const [browser,width,lang] of [[chrome,380,'ru'],[chrome,360,'he'],[safari,320,'en']]){
    const mobile=await context(browser,width,lang,true);await mobile.addCookies(await c.cookies());
    const q=await mobile.newPage();await q.goto(base+'/plan/?lang='+lang);
    await q.locator('main .hero button.accent').first().click().catch(async e=>{console.log('PAGE',await q.locator('body').innerText());throw e;});
    await q.locator('.picker summary').first().click();
    await field(q,'sources').selectOption('personal');await field(q,'kind').selectOption('video');
    await field(q,'query').fill('проверки');await field(q,'query').press('Enter');
    await q.locator('.pick .loadAdvice').first().waitFor();
    for(const summary of await q.locator('.pick summary').all())await summary.click();
    await q.locator('.wordBreakdown').waitFor();
    const help=q.locator('.pick .gapHelp');
    if(lang==='he')assert.equal(await q.locator('.pick .loadAdvice strong').first().innerText(),'משורה 2 עד שורה 4');
    assert.equal(await help.getAttribute('href'),'/support.html#'+lang+'-adaptive');
    assert.equal(await help.getAttribute('rel'),'noopener noreferrer');
    assert.deepEqual(await q.locator('.pick .wordGaps dd').allTextContents(),['3']);
    const [guide]=await Promise.all([mobile.waitForEvent('page'),help.click()]);
    await guide.waitForURL(base+'/support.html#'+lang+'-adaptive');
    await guide.locator('#'+lang+'-adaptive + .readings').waitFor();
    await guide.close();
    await fits(q,'adaptive-'+width+'-'+lang);
    if(browser===chrome)await q.locator('.pick').first().screenshot({path:path.join(out,'adaptive-'+lang+'.png')});
    await mobile.close();
  }
  await page.locator('.pick summary').filter({hasText:'Как оценена нагрузка'}).click();
  await page.locator('.pick summary').filter({hasText:'Что известно о словах'}).click();
  await fits(page,'picker');
  await b('Выбрать для занятия').first().click();
  const chosen=await page.locator('.selected a.material').getAttribute('href');
  const alias=new URL(chosen,base).searchParams.get('open');
  assert.match(alias,/^plan:pm_[0-9a-f]{32}$/);assert.ok(!chosen.includes(privateKey));
  const artifact=base+'/api/learner/artifacts/get?plan_ref='+encodeURIComponent(alias)+'&catalog=1';
  const scoped={'X-LP-Account-Scope':uid};
  assert.equal((await c.request.get(artifact)).status(),400);
  assert.equal((await c.request.get(artifact,{headers:{'X-LP-Account-Scope':'other'}})).status(),409);
  const accountItem=await c.request.get(artifact,{headers:scoped});
  assert.equal(accountItem.status(),200);assert.equal((await accountItem.json()).artifact_key,privateKey);
  await b('Взять из Зала').click();
  await b('Сохранить место').waitFor();
  await page.getByRole('link',{name:'Открыть со строки 2'}).waitFor();
  assert.equal(await f('line').inputValue(),'2');
  assert.equal((await load()).plan.checkpoint,null);
  await openOnAnotherDevice(c,chosen+'&at=1',alias,privateKey);
  // No profile or content permission is inferred from the checkpoint.
  await b('Сохранить место').click();
  await b('Продолжить').waitFor().catch(async error=>{
    console.log('checkpoint status',await page.locator('#feedback').innerText());throw error;
  });
  const point=await two(read);
  assert.ok((await load()).plan.checkpoint.sample?.portion);
  assert.equal(point.checkpoint.sample,undefined);
  assert.equal(point.checkpoint.line,2);assert.ok(point.checkpoint.resume_url.endsWith(chosen+'&at=1'));
  assert.ok(point.checkpoint.link.endsWith(chosen));assert.ok(!JSON.stringify(point).includes(privateKey));
  assert.ok(!JSON.stringify(point).includes('השעה'));
  await b('Продолжить').click();await b('Подвести итог').click();
  await f('summary').fill('Проверка записи');await f('minutes').fill('9');await f('effort').selectOption('easy');
  // Network failure must not claim an outcome. Repeating a successful response cannot duplicate a result.
  await page.route('**/api/me/learning-plan',route=>route.abort(),{times:1});
  await b('Подтвердить итог').click();await page.locator('#feedback').waitFor();
  assert.match(await page.locator('#feedback').innerText(),/подтвердить сохранение/);
  assert.equal((await load()).plan.log.length,1);
  assert.equal(await f('summary').inputValue(),'Проверка записи');
  await b('Подтвердить итог').click();await b('Начать занятие').waitFor();
  assert.equal((await load()).plan.log.length,2);
  await tab(page,'results');
  const rated=(await load()).plan.log.at(-1);
  await f('practice_channel').selectOption(rated.channel);
  await page.getByText('После выбора материала',{exact:true}).waitFor();
  await fits(page,'adaptive-follow-through');
  await b('Отменить последний итог').click();
  await page.locator('dialog .danger').click();await page.getByText('1 / 3',{exact:true}).waitFor();
  const restoredPoint=(await load()).plan;
  assert.equal(restoredPoint.log.length,1);assert.equal(restoredPoint.checkpoint.line,2);
  await tab(page,'today');await b('Убрать отметку места').click();
  await page.locator('dialog .danger').click();await b('Начать занятие').waitFor();
  await tab(page,'program');
  const dates=page.locator('.calendarGrid button');
  assert.ok(await dates.count()>=1);
  await dates.first().focus();await page.keyboard.press('End');
  assert.equal(await dates.last().getAttribute('aria-pressed'),'true');
  await b('К ближайшему занятию').click();
  assert.equal(await page.locator('.calendarGrid button.next').getAttribute('aria-pressed'),'true');
  await fits(page,'calendar');
  await b('Изменить программу').click();
  await f('goal').fill('Изменения ученика');
  await tab(page,'today');await page.locator('dialog .secondary').click();
  assert.equal(await f('goal').inputValue(),'Изменения ученика');
  await b('Проверить план').click();
  const other=await one(read);
  const movedDay=new Date(other.next.date+'T00:00:00Z');movedDay.setUTCDate(movedDay.getUTCDate()+2);
  await post({action:'schedule',plan:other.expected,start:movedDay.toISOString().slice(0,10)});
  await b('Сохранить изменения').click();
  await page.locator('#feedback').waitFor();assert.match(await page.locator('#feedback').innerText(),/другом окне/);
  assert.equal((await load()).plan.program.goal,updated.profile.goal);
  await tab(page,'today');await page.locator('dialog .danger').click();
  await b('Начать занятие').waitFor();
  // An external write invalidates the stale draft. A page refresh gets the current state.
  await page.reload();await b('Начать занятие').waitFor();
  await tab(page,'settings');await b('Поставить на паузу').click();await page.locator('dialog .primary').click();
  await b('Сделать активным').waitFor();assert.equal((await two(read)).status,'NO_ACTIVE_PLAN');
  await b('Сделать активным').click();await page.locator('dialog .primary').click();
  await b('Начать занятие').waitFor();assert.equal((await one(read)).next.id,'s2');
  await b('У меня меньше времени').click();
  await page.waitForFunction(()=>document.activeElement?.name==='minutes');
  assert.equal(await f('minutes').inputValue(),'15');
  await tab(page,'today');await page.locator('dialog .danger').click();
  await b('Подобрать материал').click();assert.ok(await f('query').isVisible());
  await tab(page,'today');await b('Показать слова').click();
  await b('Обновить сводку').waitFor();
  await page.getByText('Отметили «Знаю»',{exact:true}).waitFor();
  await page.locator('summary').filter({hasText:'Изучение и самостоятельные ответы'}).click();
  await page.getByText('Самостоятельно после перерыва от суток',{exact:true}).waitFor();
  await fits(page,'word-summary');
  // Existing guide exercise fixture. Verify the real scoring route, then let the account owner
  // attach only the cumulative solved state. No raw answers or grades are trusted from chat.
  const gkey='assistant:ao_'+'3'.repeat(24);
  const chapter={title:'Fixture guide',source_name:'fixture',page:1,source_he:'אב',translation:'X',goal:'X',
    explanation:'X',example:'X',question:'Fixture Q1',choices:['choice-1','choice-2'],correct:2,feedback:'X'};
  await query("INSERT INTO learner_artifacts(user_id,artifact_key,updated_at,payload_json) VALUES(?,?,?,?)",
    [uid,gkey,baseTime,JSON.stringify({texts:[{text_key:gkey,title:chapter.title,source_meta:{study_chapter:chapter},rows:[]}]})]);
  await query("INSERT INTO learner_artifact_meta(user_id,artifact_key,title) VALUES(?,?,?)",[uid,gkey,chapter.title]);
  const route=base+'/api/me/assistant/guides/'+encodeURIComponent(gkey);
  const exercise=(await (await c.request.get(route)).json()).exercise;
  assert.ok(exercise);
  assert.equal((await c.request.post(route+'/attempt',{headers,data:{exercise,choice:1}})).status(),200);
  await b('Подобрать материал').click();
  await f('sources').selectOption('personal');await f('kind').selectOption('guide');
  await b('Найти варианты').click();await b('Выбрать для занятия').click();
  await b('Подвести итог').click();await f('summary').fill('Итог проверки');await f('minutes').fill('12');
  await f('difficulties').fill('Общая трудность');
  await b('Проверить упражнение в пособии').click();
  await f('attachVerified').waitFor();assert.equal(await f('attachVerified').isChecked(),false);
  await f('attachVerified').check();await fits(page,'exercise-verified');
  await b('Подтвердить итог').click();await b('Начать занятие').waitFor();
  const record=await one(read);
  assert.equal(record.last.exercise.solved,false);assert.equal(record.budget.review_reason,'exercise');
  assert.equal(record.recurring[0].count,2);assert.equal(record.last.exercise.stamp,undefined);
  assert.doesNotMatch(JSON.stringify(record),/choice-1|choice-2|Fixture Q1/);
  await tab(page,'results');await page.getByText('Повторяющиеся трудности',{exact:true}).waitFor();
  await fits(page,'analysis');
  await b('Отменить последний итог').click();await page.locator('dialog .danger').click();
  await page.getByText('1 / 3',{exact:true}).waitFor();
  await tab(page,'program');await b('Включить готовый материал в программу').click();
  await f('query').last().waitFor();
  assert.equal(await f('sources').last().inputValue(),'personal');
  await tab(page,'settings');await page.locator('dialog .danger').click();
  assert.equal((await load()).plan.program.lessons.length,3);
  await tab(page,'program');await b('Изменить программу').click();
  const beforeRestore=(await load()).plan;
  await f('goal').fill('Другая версия');
  await f('task').first().fill('Правка');
  await b('Проверить план').click();
  await page.getByText('Что изменится',{exact:true}).waitFor();
  await fits(page,'program-changes');
  await b('Сохранить изменения').click();await b('Начать занятие').waitFor();
  await tab(page,'program');
  await page.locator('summary').filter({hasText:'Версии программы'}).click();
  await b('Сравнить').first().click();
  await b('Подготовить восстановление').waitFor();
  assert.equal((await one(read)).profile.goal,'Другая версия');
  await fits(page,'compare-versions');
  await b('Подготовить восстановление').click();
  await b('Проверить план').click();await b('Сохранить изменения').click();
  await b('Начать занятие').waitFor();const afterRestore=(await load()).plan;
  assert.deepEqual(beforeRestore.log,afterRestore.log);
  assert.equal(afterRestore.program.goal,beforeRestore.program.goal);
  assert.equal(afterRestore.next.task,beforeRestore.next.task);
  await tab(page,'settings');
  console.log('PASS previous-version review, confirmed restore and unchanged history');
  console.log('PASS priority skills, custom targets, six adaptation requests, shorter day, vocabulary summary, exercise provenance and repeat analysis');
  await b('Новый план').click();await f('goal').fill('Проверка второй цели');
  await page.locator('details summary').filter({hasText:'Вставить свою программу'}).click();
  await f('paste').fill('A — A1\nB — B2');
  await b('Добавить строки').click();
  await b('Ниже · Занятие 1').click();
  assert.equal(await f('title').first().inputValue(),'B');
  const entry=page.locator('.lesson-fields').first();
  await entry.locator('.picker summary').first().click();
  await entry.locator('[name=sources]').selectOption('personal');
  await entry.locator('[name=query]').fill('проверки');
  await entry.getByText('Найти варианты',{exact:true}).click();
  await entry.getByText('Выбрать для занятия',{exact:true}).first().click();
  assert.equal(await entry.locator('[name=source]').inputValue(),'Видео проверки');
  assert.equal(await entry.locator('[name=link]').inputValue(),chosen);
  assert.equal((await load()).items.length,1);
  await entry.locator('[name=link]').fill('/library.html?my_text=fixture');
  await entry.getByText('Эта ссылка открывается только в исходном браузере.',{exact:false}).waitFor();
  await entry.locator('[name=link]').fill('https://example.org/');
  await b('Проверить план').click();
  assert.ok(await entry.locator('[name=link]').evaluate(x=>!x.validity.valid));
  await entry.locator('[name=link]').fill(chosen);
  await b('Проверить план').click();await b('Утвердить программу').click();
  await b('Начать занятие').waitFor();
  const changed=await two(read);
  assert.equal(changed.profile.goal,'Проверка второй цели');assert.equal(changed.next.task,'B2');
  assert.ok(changed.next.link.endsWith(chosen));
  // A session beside the plan: the server adds words, the learner confirms with one press.
  await query('INSERT INTO assistant_word_reviews(id,user_id,connection_id,created_ms,tasks_json,results_json) VALUES(?,?,?,?,?,?)',
    ['wr_fixture',uid,two.id,Date.now(),JSON.stringify([{he:'ספר',shown:'סֵפֶר'},{he:'לקוח',shown:'לָקוֹחַ'}]),'{"1":{"recorded":true,"correct":true},"2":{"recorded":true,"correct":false}}']);
  const topic='grammar:hebrew.binyan.hitpael';
  const free=await two('propose_learning_result',{result:{summary:'Разобрали итпаэль на пяти глаголах',next_step:'Диалог на почте',
    topics:[{id:topic,status:'again',mistake:'переставляет ת и ש'}],ready_lesson:{id:'bet-tomorrow-meeting',stage:3}}});
  assert.equal(free.status,'pending');
  const freePath='/plan/'+new URL(free.review_url).search;
  for(const [browser,width,lang] of [[chrome,320,'ru'],[safari,390,'he'],[chrome,360,'en']]){
    const small=await context(browser,width,lang,true);await small.addCookies(await c.cookies());
    const s=await small.newPage();await s.goto(base+freePath+'&lang='+lang);
    await s.locator('main form').waitFor();await fits(s,'journal-offer-'+width);
    await small.close();
  }
  // The access gets a new version, as after a reconnect. The summary still waits, first on the page and in the start screens.
  await query("UPDATE assistant_study_access SET revision=revision||'x' WHERE connection_id=?",[two.id]);
  assert.equal((await (await c.request.get(base+'/api/me/learning-plan/today?brief=1')).json()).waiting,free.review_url.split('offer=')[1]);
  assert.equal((await two(read)).session.unconfirmed.review_url,free.review_url);
  await page.goto(base+'/plan/');await page.getByText('Итог занятия ждёт подтверждения').waitFor();await fits(page,'waiting-result');
  await b('Открыть итог').click();await b('Подтвердить итог').waitFor();await fits(page,'journal-offer');
  await page.getByText('לָקוֹחַ').waitFor();
  await b('Подтвердить итог').click();await page.getByText('Занятие записано.',{exact:false}).waitFor();
  await page.getByText('Дневник занятий').waitFor();await fits(page,'journal');
  const memory=(await two(read)).session;
  assert.equal(memory.last_session.next_step,'Диалог на почте');
  assert.deepEqual(memory.last_session.facts.words,{recalled:['סֵפֶר'],again:['לָקוֹחַ']});
  assert.equal(memory.warm_up.start.arguments.id,topic);
  assert.equal((await load()).plan.log.length,0);
  console.log('PASS free session draft, one-press journal entry and memory in the next session');
  const pending=await two('propose_learning_result',{expected:changed.expected,lesson_id:changed.next.id,result});
  assert.equal(pending.status,'pending');
  const portable=await (await c.request.get(base+'/api/account/export')).json();
  assert.equal(portable.tables.learning_plans.length,2);assert.equal(portable.tables.learning_plan_results.length,1);
  assert.equal(portable.tables.learning_plan_offers.length,1);assert.equal(portable.tables.learning_journal.length,1);
  assert.ok(!('fingerprint' in portable.tables.learning_plan_offers[0]));
  assert.ok(!('token_sha256' in portable.tables.assistant_tokens[0]));
  await grant(c,two.id,false);
  assert.equal((await two(read)).error,'PLAN_ACCESS_REQUIRED');
  assert.deepEqual((await load()).offers.map(x=>x.kind),['result']);
  await tab(page,'settings');await b('Удалить план').click();
  await page.locator('dialog .danger').click();await page.getByText('План удалён',{exact:true}).waitFor();await b('Сделать активным').waitFor();
  assert.equal((await load()).offers.length,0);
  const items=(await load()).items;
  assert.equal(items.length,1);assert.equal(items[0].done,1);
  assert.equal(JSON.stringify(await query('SELECT * FROM review_log WHERE user_id=? ORDER BY id',[uid])),JSON.stringify(initialReviews));
  assert.equal((await query('SELECT payload_json FROM learner_artifacts WHERE user_id=? AND artifact_key=?',[uid,privateKey]))[0].payload_json,video);
  await tab(page,'results');await b('Удалить запись').click();
  await page.locator('dialog .danger').click();await page.getByText('Запись удалена.').waitFor();
  assert.equal((await load()).journal.length,0);
  await one.close();await two.close();
  const downloadTab=await c.newPage();
  await downloadTab.goto(base+'/plan/?lang=ru&view=settings&inspect='+items[0].id);
  const saveFile=btn(downloadTab,'Скачать план с итогами');
  await saveFile.waitFor();
  let leaked=false;
  downloadTab.on('download',()=>{leaked=true;});
  await c.clearCookies();
  await saveFile.click();
  await downloadTab.getByText(/Учётная запись изменилась/).waitFor();
  assert.equal(leaked,false);
  assert.equal(await downloadTab.locator('main').textContent(),'');
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await page.getByText(/Учётная запись изменилась/).waitFor();
  assert.equal(await page.locator('main').textContent(),'');
  await c.close();
  console.log('PASS session expiry, reset, offline submit, CAS, export, paused plans, deletion, revocation, source and review-log preservation');
}
async function main(){
  await start();
  chrome=await chromium.launch({channel:'chrome',headless:true});
  // Separate WebKit host so a Windows pipe held by an exited helper cannot
  // keep the runner alive after the browser itself and all contexts close.
  safariHost=await webkit.launchServer({headless:true});
  safari=await webkit.connect(safariHost.wsEndpoint());
  // The guest pages are the same for every part, so parts run side by side check them once.
  const only=process.env.LP_PLAN_ONLY;
  if(!only||only==='chapter')for(const [browser,width,lang,dark] of [[chrome,1280,'ru',false],[chrome,360,'he',true],[safari,390,'ru',true],[safari,320,'en',false]]){
    await guest(browser,width,lang,dark);
  }
  if(!only||only==='chapter')console.log('PASS guest, language, theme, CSP, no overflow, Chromium and WebKit');
  if(!target&&(!only||only==='chapter'))await chapterSession();
  if(!target&&(!only||only==='site'))await siteSession();
  if(!target&&(!only||only==='life'))await lifeSession();
  if(!target&&(!only||only==='main'))await scenario();
  assert.deepEqual(errors,[]);
  console.log('PASS '+(target?'served guest shell only':'two assistants and a disposable account'));
}
main().catch(e=>{console.error(e,errors,log);process.exitCode=1;}).finally(async()=>{
  if(db)await new Promise(resolve=>db.close(resolve));
  if(process.env.LP_PLAN_DIAG)console.log('DB closed');
  if(server&&server.exitCode===null){
    const exit=new Promise(resolve=>server.once('exit',resolve));server.kill();await exit;
  }
  if(process.env.LP_PLAN_DIAG)console.log('Server stopped');
  if(dataPath&&path.dirname(dataPath)===path.resolve(os.tmpdir())&&path.basename(dataPath).startsWith('lp-plan-flow-')){
    fs.rmSync(dataPath,{recursive:true,force:true,maxRetries:3});
  }
  if(process.env.LP_PLAN_DIAG)console.log('Temporary DB removed');
  const shut=async (browser,name)=>{
    if(!browser)return;
    await browser.close();
    if(process.env.LP_PLAN_DIAG)console.log(name+' closed');
  };
  await Promise.all([shut(chrome,'Chrome'),shut(safari,'WebKit')]);
  if(safariHost){
    const proc=safariHost.process();
    const exited=new Promise(r=>proc.once('exit',r));
    const finished=safariHost.close();
    if(proc.exitCode===null&&proc.signalCode===null)await Promise.race([exited,finished]);
    if(process.env.LP_PLAN_DIAG)console.log('WebKit host stopped',proc.exitCode,proc.signalCode);
    if(process.platform==='win32'&&proc.exitCode===0){
      for(const stream of proc.stdio)stream?.destroy?.();
    }
    await finished;
  }
});
