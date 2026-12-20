'use strict';
// Local app in a fresh data directory, or anonymous read-only browser checks
// against the public site. No real credentials, cloud voice or user profile.
const path=require('node:path'),fs=require('node:fs'),os=require('node:os'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const pw=require('playwright');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const dir=path.resolve(__dirname,'../..'),dest=path.join(dir,'.tmp','adaptive');
const real=process.argv.includes('--public');
const course=require('../../public/practice/course.json');
const release=fs.readFileSync(path.join(dir,'public/sw.js'),'utf8').match(/CACHE_VERSION = "v([^"]+)"/)[1];
const server=process.argv.find(x=>/^--local=http:\/\/127\.0\.0\.1:\d+$/.test(x));
const prefix=real?'site-'+release+'-':'app-';
const basePath='/practice.html';
const progress=[];
let browser,base;

async function open({w=1366,h=845,language='ru',dark=false,setup=null,sw=false,fake=false,offlineAudio=false}={}) {
  const options={viewport:{width:w,height:h},locale:language,serviceWorkers:sw?'allow':'block',
    isMobile:w<=500,hasTouch:w<=500,colorScheme:dark?'dark':'light',reducedMotion:'reduce'};
  if(fake)options.permissions=['microphone'];
  const ctx=await browser.newContext(options);
  const p=await ctx.newPage(),errors=[],network=[];
  p.setDefaultTimeout(10000);
  p.on('pageerror',e=>errors.push(e.name+': '+e.message.slice(0,180)));
  ctx.on('request',r=>{
    const url=new URL(r.url());
    if(['http:','https:'].includes(url.protocol))network.push({origin:url.origin,method:r.method(),path:url.pathname});
  });
  await ctx.addInitScript(lang=>{if(window===top)try{localStorage.setItem('app.locale',lang);}catch{}},language);
  if(setup)await ctx.addInitScript(setup);
  if(!sw)await ctx.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin===base && url.pathname.startsWith('/practice/packs/') && offlineAudio)
      return route.fulfill({body:'not an audio pack',status:200});
    if(url.origin===base)return route.continue();
    if(fake && url.origin==='https://generativelanguage.googleapis.com'&&url.pathname==='/v1beta/auth_tokens'){
      return route.fulfill({json:{name:'test'},headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'POST, OPTIONS'}});
    }
    return route.abort();
  });
  const click=sel=>p.locator(sel).first().click();
  const visible=sel=>p.locator(sel).first().waitFor({state:'visible'});
  const fits=async()=>{
    const size=await p.evaluate(()=>({width:innerWidth,doc:document.documentElement.scrollWidth,
      over:[...document.querySelectorAll('button,a,select,textarea,input:not([type=file])')].filter(el=>{
        const b=el.getBoundingClientRect();
        return b.width>0&&(b.left< -1||b.right>innerWidth+1)&&!el.closest('.skip-link,[hidden]');
      }).map(el=>el.id || el.tagName)}));
    assert.ok(size.width>=size.doc && !size.over.length,JSON.stringify(size));
  };
  const snap=async name=>{
    await p.evaluate(async()=>{await document.fonts.ready;
      await Promise.all([...document.querySelectorAll('img')].filter(i=>i.getBoundingClientRect().top<innerHeight&&i.offsetHeight).map(i=>i.decode().catch(()=>{})));});
    await fits();
    await p.screenshot({path:path.join(dest,prefix+name+'.png'),scale:'css',caret:'initial'});
  };
  async function visit(fragment='') {
    const start=Date.now();
    const response=await p.goto(base+basePath+fragment,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    assert.match(response.headers()['permissions-policy'],/microphone=\(self\)/);
    assert.equal(response.headers()['referrer-policy'],'no-referrer');
    assert.match(response.headers()['content-security-policy'],/frame-ancestors 'none'/);
    await visible('#lesson:visible,#summary:visible');
    const ms=Date.now()-start;
    assert.equal(await p.getAttribute('html','dir'),language==='he'?'rtl':'ltr');
    await fits();
    return ms;
  }
  async function saved(){
    return p.evaluate(async()=>{
      const db=await new Promise((resolve,reject)=>{
        const req=indexedDB.open('linguistpro.hebrew.practice.v1');
        req.onerror=()=>reject(req.error);req.onsuccess=()=>resolve(req.result);
      });
      try{return await new Promise((ok,no)=>{
        const req=db.transaction('profiles').objectStore('profiles').get('guest');
        req.onsuccess=()=>ok(req.result?.data || null);req.onerror=()=>no(req.error);
      });}finally{db.close();}
    });
  }
  async function assertPrivate(){
    assert.deepEqual(errors,[]);
    // Only the local test stub sees Gemini Live calls. No transcript/answer
    // payload may go back to LinguistPro.
    const bad=network.filter(r=>r.origin===base ? r.method!=='GET' && r.method!=='HEAD' :
      !(fake&&r.origin==='https://generativelanguage.googleapis.com'&&r.path==='/v1beta/auth_tokens'));
    assert.deepEqual(bad,[]);
  }
  const mode=skill=>visible('#sheet[data-mode="'+skill+'"]');
  const word=async v=>{await p.locator('#choices button').filter({hasText:v}).first().click();};
  const next=async skill=>{await click('#actions .primary');await mode(skill);};
  async function type(text) {
    if(!await p.locator('#draft').isVisible())await click('#type');
    await p.fill('#draft',text);
    await click('#compare');
  }
  return {ctx,p,visit,visible,click,word,mode,next,type,saved,snap,fits,assertPrivate,errors,network};
}

async function lessonRun(width,height) {
  const f=await open({w:width,h:height}),{p,ctx,click,visit,visible,word,mode,next,saved,snap,type}=f;
  try {
    const ready=await visit();
    await snap('listening-'+width);
    assert.equal(await saved(),null);
    assert.equal(await p.locator('#choices button:enabled').count(),0);
    const top=await p.locator('#listen').evaluate(el=>Math.round(el.getBoundingClientRect().top));
    assert.ok(top+45<height);
    await click('#listen');await visible('#listen.is-playing');
    await click('#listen');assert.equal(await p.locator('#choices button:enabled').count(),0);
    assert.equal(await p.locator('#listen.is-playing').count(),0);
    await click('#speakSlow');
    await p.locator('#speakSlow[aria-pressed=true]').waitFor();
    await click('#listen');await word('Кофе без сахара');
    await p.locator('#playLabel').filter({hasText:'Послушать слово'}).waitFor();
    assert.equal((await saved()).log.length,0);
    assert.equal(await p.locator('#choices button:enabled').count(),0);
    assert.ok(!/בלי/.test(await p.locator('#lesson').innerText()));
    await p.reload();await visible('#listen');
    assert.equal(await p.getAttribute('#speakSlow','aria-pressed'),'true');
    await click('#listen');await word(/^без$/);
    await visible('#feedback .verdict.right');
    await snap('listening-ok-'+width);
    await next('read');await snap('reading-'+width);
    assert.match(await p.textContent('#query mark'),/ב/);
    await word(/^без$/);await visible('#feedback .verdict');
    await next('recall');
    await click('#type');await click('#keyboard');
    for(const c of ['ב','ל','י'])await click('[data-course-key="'+c+'"]');
    assert.equal(await p.inputValue('#draft'),'בלי');
    await snap('keyboard-'+width);
    await click('#compare');await visible('.verdict');
    await next('use');await snap('speaking-'+width);
    await type('עם חלב בלי סוכר');
    await visible('#answerOptions .outlined');
    assert.equal((await saved()).log.length,3);
    await type('בלי חלב');
    await mode('follow');
    assert.equal(await p.inputValue('#draft'),'');
    await p.reload();await mode('follow');
    await click('#help');await visible('.reply-choice');
    await click('.reply-choice button');
    await visible('#feedback h2');
    assert.match(await p.innerText('#feedback'),/столу/);
    await click('#actions .primary');await visible('#summary');
    const log=(await saved()).log;
    assert.deepEqual(log.map(x=>x.kind),['match','guided','guided','guided']);
    assert.equal(log[3].turn,'choice');
    await snap('summary-'+width);
    await p.reload();await visible('#summary');
    assert.deepEqual((await saved()).log,log);
    await click('[data-nav=progress]');await snap('progress-'+width);
    assert.equal(await p.locator('#results .skill-status').count(),4);
    await click('#results .skill-status[data-skill=use]');
    await visible('#panel[open] .record');await click('#panelClose');
    await click('[data-nav=topics]');await snap('topics-'+width);
    assert.equal(await p.locator('.topic').count(),24);
    await p.fill('#collection input','встречу');
    await click('.topic[data-lesson=postpone]');await visible('#panel[open] .start-grid');
    await click('.start-grid button:nth-child(4)');await mode('use');
    assert.equal(await p.textContent('#place'),'Планёрка в мастерской');
    await click('#coach');await p.locator('#panel .coach-preview').waitFor({state:'attached'});
    const text=await p.locator('.coach-preview').inputValue();
    assert.match(text,/practice\.html#lesson=postpone&scene=1&skill=use&from=chat/);
    assert.doesNotMatch(text,/בלי חלב|עם חלב|lp\.speaking|transcript|user_id|history|score/);
    await click('#panelClose');
    await f.assertPrivate();
    progress.push({case:'guided',width,height,ready,playTop:top,results:log.map(x=>x.kind)});
  }finally{await ctx.close();}
}

async function voiceRun() {
  const f=await open({fake:true,setup:()=>{
    localStorage.setItem('lp.speaking.liveKey.v1','test-voice-only-123456789');
    localStorage.setItem('v3.geminiApiKey','test-studio-unchanged');
    window.providerCalls=0;window.syntheticMic=0;
    const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getUserMedia=async opts=>{
      window.syntheticMic++;
      if(window.blockMic)throw new DOMException('test','NotAllowedError');
      const stream=await gum(opts);window.testStream=stream;return stream;
    };
    window.WebSocket=class {
      constructor(){window.providerCalls++;setTimeout(()=>this.onopen?.(),5);}
      send(raw) {
        const message=JSON.parse(raw);
        if(message.setup)this.onmessage({data:'{"setupComplete":{}}'});
        const frame=message.realtimeInput;
        if(frame?.audio)window.frames=true;
        if(frame?.activityEnd) {
          const text=window.voiceTestReply||'קפה בלי חלב לקחת בבקשה';
          const serverContent=window.partial?{interimInputTranscription:{text},turnComplete:true}:
            {inputTranscription:{text},turnComplete:true};
          this.onmessage({data:JSON.stringify({serverContent})});
        }
      }
      close(){this.onclose?.({code:1000});}
    };
  }});
  const {p,ctx,saved,visit,visible,click,mode,snap}=f;
  try{
    await visit('#lesson=without&scene=0&skill=use&from=chat');
    assert.deepEqual(await p.evaluate(()=>[window.providerCalls,window.syntheticMic]),[0,0]);
    const record=async()=>{
      await click('#cloud>summary');await click('#live');
      await visible('#mic[data-active]');
      await p.waitForFunction(()=>window.frames);
      await click('#mic');await visible('#audio');
      await p.waitForFunction(()=>!SpeakingVoice.busy());
    };
    await record();
    await click('#compare');await visible('#comparison:not(:empty)');
    assert.equal(await saved(),null);
    assert.match(await p.textContent('#compare'),/Распознано верно/);
    await snap('confirmed-draft');
    await click('#compare');await visible('#feedback h2');
    assert.match(await p.innerText('#feedback'),/упаковываю/);
    const data=await saved();
    assert.equal(data.log[0].kind,'voice');
    assert.equal(data.log[0].turn,'said');assert.equal(data.log[0].from,'chat');
    assert.doesNotMatch(JSON.stringify(data),/[א-ת]|voice-only|studio-unchanged|blob:/);
    assert.equal(await p.evaluate(()=>window.testStream.getAudioTracks()[0].readyState),'ended');
    await click('#extra .quiet');await mode('use');
    await p.waitForFunction(()=>document.querySelector('#inputArea:not([hidden])'));
    assert.equal((await saved()).log.length,0);
    await p.evaluate(()=>{window.partial=true;window.frames=false;});
    await record();await click('#compare');
    await p.waitForFunction(()=>document.getElementById('comparison').textContent.includes('неполная'));
    assert.equal((await saved()).log.length,0);
    await click('#discard');
    await p.evaluate(()=>{window.partial=false;window.frames=false;});
    await record();await click('#compare');
    await p.fill('#draft','בלי חלב');
    await click('#compare');await mode('follow');
    const typed=(await saved()).log[0];
    assert.equal(typed.method,'typed');assert.notEqual(typed.kind,'voice');
    await f.type('לקחת');await visible('#feedback h2');await click('#actions .primary');await visible('#summary');
    const second=await open({w:380,h:812,fake:true});
    try{
      const q=second.p;
      await second.visit('#lesson=hello&scene=0&skill=use');
      await second.click('#mic');await second.visible('#mic[data-active]');await q.waitForTimeout(450);
      await second.click('#mic');await second.visible('#audio');
      await q.waitForFunction(()=>!SpeakingVoice.busy());
      await second.click('#compare');await second.visible('#answerOptions .primary');
      await second.click('#answerOptions .primary');await second.visible('.verdict');
      const before=await second.saved();
      assert.equal(before.log[0].kind,'self');
      await second.click('#actions .outlined');await second.mode('shadow');
      assert.ok(await q.isHidden('#compareAudio'));
      await second.click('#mic');await second.visible('#mic[data-active]');await q.waitForTimeout(900);
      await second.click('#mic');await second.visible('#compareAudio');
      assert.ok(await q.isHidden('#compare'));
      await second.snap('recorded-replay');
      await q.evaluate(()=>{
        window.playOrder=[];
        const play=HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play=function(...args){
          window.playOrder.push(this.id==='audio'?'mine':'model');
          return play.apply(this,args);
        };
      });
      await second.click('#compareAudio');await second.visible('#compareAudio[aria-pressed=true]');
      await second.click('#compareAudio');
      assert.ok(await q.evaluate(()=>document.querySelector('#audio').paused));
      await q.waitForTimeout(1100);
      assert.deepEqual(await q.evaluate(()=>window.playOrder),['mine']);
      await second.click('#compareAudio');
      await q.waitForFunction(()=>window.playOrder.length>=3);
      await q.waitForFunction(()=>document.querySelector('#listen').getAttribute('aria-pressed')==='false');
      assert.deepEqual(await q.evaluate(()=>window.playOrder),['mine','mine','model']);
      assert.deepEqual((await second.saved()).log,before.log);
      await second.click('#discard');assert.ok(await q.isHidden('#compareAudio'));
      assert.ok(!second.network.some(n=>n.origin!==base));
      await second.assertPrivate();
    } finally {await second.ctx.close();}
    assert.equal(await p.evaluate(()=>localStorage.getItem('v3.geminiApiKey')),'test-studio-unchanged');
    await f.assertPrivate();
    progress.push({case:'synthetic local recording and stub Live',privacy:'no captured input persisted'});
  }finally{await ctx.close();}
}

async function recovery() {
  const slow=await open();
  try{
    let release;
    const gate=new Promise(r=>{release=r;});
    await slow.p.route('**/practice/packs/**',async route=>{await gate;await route.continue();});
    await slow.visit();
    await slow.click('#listen');await slow.visible('#listen.is-playing');
    await slow.click('#listen');
    assert.equal(await slow.p.locator('#listen.is-playing').count(),0,'can cancel before any bytes arrive');
    await slow.click('#listen');release();
    await slow.visible('#choices button:enabled');
    assert.equal(await slow.saved(),null,'no credit for a completed playback alone');
    await slow.assertPrivate();
  }finally{await slow.ctx.close();}
  const blocked=await open({w:380,h:740,offlineAudio:true});
  try{
    await blocked.visit();
    await blocked.click('#listen');await blocked.visible('#playWarning');
    assert.equal(await blocked.p.locator('.option:enabled').count(),0);
    assert.equal(await blocked.saved(),null);
    await blocked.click('#extra button');await blocked.mode('read');
    assert.equal((await blocked.saved()).log.length,0);
    await blocked.assertPrivate();
  }finally{await blocked.ctx.close();}
  const memory=await open({setup:()=>{
    Object.defineProperty(window,'indexedDB',{value:{open(){throw new Error('Storage denied');}}});
  }});
  try{
    await memory.visit('#lesson=hello&skill=read');
    await memory.visible('#storageWarning');
    await memory.word('здравствуйте');await memory.visible('.verdict');
    await memory.click('#actions .primary');await memory.visible('#summary');
    await memory.assertPrivate();
  }finally{await memory.ctx.close();}
  const f=await open({w:390,h:740});
  try{
    await f.visit('#lesson=without&skill=use&scene=1');
    await f.click('#type');await f.p.fill('#draft','לא לשמור את התשובה הזאת');
    await f.click('#help');await f.visible('#assistance .target');
    await f.p.reload();await f.visible('#assistance .target');
    assert.equal(await f.p.inputValue('#draft'),'');
    const data=await f.saved();assert.ok(!JSON.stringify(data).includes('לשמור'));
    const other=await f.ctx.newPage();
    await other.goto(base+basePath);await other.waitForSelector('#lesson');
    await f.click('#help');await f.visible('#assistance .example');
    await other.waitForSelector('#storageWarning');
    assert.equal(await other.isVisible('#lesson'),false);
    await f.p.evaluate(()=>localStorage.setItem('cloud.account_user_id','other-profile'));
    await f.p.reload();await f.visible('#lesson');
    // A public deep link still opens its requested scene, without the guest's hint or history.
    assert.equal(await f.p.textContent('#place'),'Кафе на пляже');
    assert.equal(await f.p.locator('#assistance .example').count(),0);
    assert.equal(await f.p.locator('#assistance .target').count(),0);
    assert.equal((await f.saved()).current.step.help,2);
    await other.close();
    await f.assertPrivate();
    progress.push({case:'audio, storage failure, account separation and concurrent tabs'});
  } finally {await f.ctx.close();}
}

async function variants() {
  for(const [width,height,lang,dark] of [[320,640,'ru',false],[380,844,'he',true],[390,844,'en',false],[768,1024,'ru',true],[1280,900,'he',false]]){
    const f=await open({w:width,h:height,language:lang,dark});
    try{
      const ready=await f.visit('#lesson=postpone&scene=0&skill=use&from=chat');
      const name=lang+'-'+width;
      await f.snap(name+'-role');
      assert.equal(await f.p.locator('#query .quote').getAttribute('dir'),'rtl');
      await f.click('#type');await f.click('#keyboard');await f.fits();
      await f.click('#prefs');await f.snap(name+'-preferences');await f.click('#panelClose');
      await f.click('[data-nav=topics]');await f.snap(name+'-catalog');
      await f.click('[data-lesson=without]');await f.snap(name+'-selection');
      await f.click('#panelClose');await f.click('[data-nav=today]');
      await f.type('אפשר לדחות את הפגישה למחר בבוקר');await f.visible('#feedback h2');
      assert.equal((await f.saved()).log[0].kind,'written');
      await f.click('[data-nav=progress]');await f.snap(name+'-stats');
      await f.assertPrivate();
      progress.push({case:'layout',width,lang,dark,ready});
    }finally{await f.ctx.close();}
  }
}

async function offlineLesson(){
  const f=await open({w:390,h:844,sw:true});
  const {p,visit,visible,click,saved,word}=f;
  try{
    await visit();
    await p.waitForFunction(()=>!!navigator.serviceWorker.controller,null,{timeout:120000});
    await p.waitForFunction(async()=>!!(await caches.match('/practice.html')));
    await click('#prefs');
    await click('#panelBody .fold:first-of-type summary');
    await click('#panelBody .fold:first-of-type button.outlined');
    await p.waitForFunction(()=>/доступны без сети|нужно ещё загрузить|Не удалось скачать/.test(document.querySelector('#panelBody [role=status]').textContent),null,{timeout:120000});
    assert.match(await p.innerText('#panelBody [role=status]'),/доступны без сети/);
    await p.waitForFunction(async()=> (await Promise.all(PracticeUI.atlases.map(path=>caches.match(path)))).every(Boolean));
    assert.ok(await p.evaluate(async()=>{const tag=document.querySelector('script[src*="/js/practice.js?"]');return !!await caches.match(tag.src);}));
    await click('#panelClose');
    await f.ctx.setOffline(true);
    await p.reload({waitUntil:'domcontentloaded'});
    await visible('#listen');await click('#listen');await word('Кофе без сахара');
    await visible('#choices button:disabled');
    await p.waitForFunction(()=>document.querySelector('#playLabel').textContent.includes('слово'));
    await click('#listen');await word(/^без$/);
    await visible('.verdict');
    assert.equal((await saved()).log[0].kind,'match');
    await f.assertPrivate();
    await click('[data-nav=topics]');
    await p.waitForFunction(()=>document.querySelector('#collection img[src*="town.webp"]')!=null);
    const town=p.locator('#collection img[src*="town.webp"]').first();
    await town.scrollIntoViewIfNeeded();await town.evaluate(el=>el.decode());
    assert.ok(await town.evaluate(el=>el.naturalWidth>0));
    await click('#prefs');await click('#panelBody .fold:first-of-type summary');
    await p.waitForFunction(()=>document.querySelector('#panelBody [role=status]').textContent.includes('доступны без сети'));
    progress.push({case:'all 24 lesson packs, both illustrations, offline reload, real playback and saved result'});
  }finally{await f.ctx.close();}
}

async function run(){
  const only=process.argv.find(x=>x.startsWith('--case='))?.slice(7);
  const target=process.argv.find(x=>x.startsWith('--engine='))?.slice(9)||'chromium';
  if(!['webkit','chromium'].includes(target))throw Error('Unknown browser');
  const cases={guided:()=>lessonRun(380,804),desktop:()=>lessonRun(1366,830),
    voices:voiceRun,recovery,variants,offline:offlineLesson};
  if(only&&!cases[only])throw Error('Unknown case');
  let child,temp;
  fs.mkdirSync(dest,{recursive:true});
  try{
    if(real)base='https://linguistpro.kolosei.com';
    else if(server)base=server.slice(8);
    else{
      temp=fs.mkdtempSync(path.join(os.tmpdir(),'lp-practice-browser-'));
      child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:dir,env:smokeServerEnv(temp,0),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
      base='http://127.0.0.1:'+await waitForSmokeServer(child,45000);
      await waitForSmokeHealth(base,{timeoutMs:40000});
    }
    if(real){
      const cfg=await (await fetch(base+'/api/client-config?verify='+Date.now())).json();
      assert.equal(cfg.version,release);
    }
    browser=await pw[target].launch({headless:true,...(target==='chromium'?{
      ...(process.platform==='win32'?{channel:'chrome'}:{}),
      args:['--use-fake-ui-for-media-stream','--use-fake-device-for-media-stream']}:{})});
    for(const [key,fn] of Object.entries(cases)){
      if((only&&only!==key)||(target!=='chromium'&&key==='voices')||(real&&['voices','offline'].includes(key)))continue;
      await fn();
      console.log(key,'OK');
    }
    fs.writeFileSync(path.join(dest,prefix+target+'-'+(only||'all')+'.json'),JSON.stringify(progress,null,2));
  }finally{
    await browser?.close();
    if(child && child.exitCode===null && child.signalCode===null){
      const stopped=new Promise(resolve=>child.once('exit',resolve));
      child.kill();await stopped;
    }
    if(temp)fs.rmSync(temp,{recursive:true,force:true,maxRetries:5,retryDelay:250});
  }
}
run().catch(e=>{console.error(e.stack);process.exitCode=1;});
