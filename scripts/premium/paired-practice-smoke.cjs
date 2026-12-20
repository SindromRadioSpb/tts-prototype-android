'use strict';
// Two isolated partners. Real hosted or disposable local site. Never opens
// the user's browser, microphone, account, clipboard or native share targets.
const assert=require('node:assert/strict');
const {chromium}=require('playwright');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {spawn}=require('node:child_process');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const scenes=require('../../public-pairs');
const root=path.join(__dirname,'../..'),out=path.join(root,'.tmp/adaptive');
const version=fs.readFileSync(path.join(root,'public/sw.js'),'utf8').match(/CACHE_VERSION = "v([^"]+)"/)[1];
const site=process.argv.includes('--site');
const local=process.argv.find(s=>/^--local=http:\/\/127\.0\.0\.1:\d+$/.test(s));
const prefix=(site?'published-':'tested-')+version+'-pairs-';
let base,browser;
const checks=[];

async function participant(width,lang='ru',theme='light',fallback=false) {
  const ctx=await browser.newContext({serviceWorkers:'block',colorScheme:theme,locale:lang,
    viewport:{width,height:848},isMobile:width<500,hasTouch:width<500,reducedMotion:'reduce'});
  const p=await ctx.newPage(),errors=[],outbound=[],requests=[];
  p.on('pageerror',e=>errors.push(e.message.slice(0,120)));
  p.setDefaultTimeout(14000);
  await ctx.route('**/*',r=>{
    const q=r.request(),u=new URL(q.url());
    if(u.protocol==='blob:'||u.protocol==='data:')return r.continue();
    if(u.origin!==base||q.method()!=='GET'||u.pathname.startsWith('/api/')){
      outbound.push([u.origin,u.pathname.split('/')[1],q.method()]);return r.abort();
    }
    requests.push(u.pathname+u.search);
    if(fallback&&u.pathname==='/db/qrcode.js')return r.abort();
    return r.continue();
  });
  if(process.env.LP_TEST_AXE)await ctx.addInitScript({path:process.env.LP_TEST_AXE});
  await ctx.addInitScript(({lang,fallback})=>{
    localStorage.setItem('app.locale',lang);
    window.played=[];window.intents=[];window.copies=[];
    const play=HTMLMediaElement.prototype.play;
    HTMLMediaElement.prototype.play=function(...args){
      this.addEventListener('ended',()=>{window.played.push([this.currentTime,this.duration]);},{once:true,capture:true});
      return play.apply(this,args);
    };
    Object.defineProperty(navigator,'share',{value:fallback?undefined:async input=>{
      window.intents.push(input);
      if(window.cancelShare)throw new DOMException('cancel','AbortError');
    }});
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async value=>{
      if(fallback)throw new Error('manual');window.copies.push(value);
    }}});
  },{lang,fallback});
  const click=s=>p.locator(s).first().click(),see=s=>p.locator(s).first().waitFor({state:'visible'});
  const step=n=>see('#duo[data-step="'+n+'"]');
  async function snap(name) {
    await p.evaluate(async()=>{await document.fonts.ready;});
    const info=await p.evaluate(async()=>{
      const over=Array.from(document.querySelectorAll('button,a,input,summary,textarea')).filter(x=>{
        const r=x.getBoundingClientRect();return r.width>0&&!x.closest('.skip-link,[hidden]')&&(r.left< -1||r.right>innerWidth+1);
      }).map(x=>x.id||x.localName);
      const failures=window.axe?(await axe.run(document,{runOnly:{type:'tag',values:['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']}}))
        .violations.map(v=>[v.id,v.nodes.map(n=>n.target).slice(0,3)]):[];
      return {fits:document.documentElement.scrollWidth<=innerWidth+1,over,failures};
    });
    await p.screenshot({path:path.join(out,prefix+width+'-'+name+'.png'),scale:'css',caret:'initial'});
    checks.push({width,lang,name,...info});
    assert.ok(info.fits&&!info.over.length,JSON.stringify({width,name,...info}));
    if(info.failures.length)console.warn('a11y',name,width,JSON.stringify(info.failures));
  }
  async function play() {
    const before=await p.evaluate(()=>window.played.length);
    await click('.pair-playback:visible');
    await p.waitForFunction(n=>window.played.length>n,before);
    const [at,duration]=await p.evaluate(()=>window.played.at(-1));
    assert.ok(duration>0.25&&at>=duration-.03);assert.equal(await p.innerText('#audioNote'),'');
  }
  async function finish(){
    assert.deepEqual(errors,[]);assert.deepEqual(outbound,[]);
    assert.ok(!requests.some(x=>/PRIVATE|private_reply|fakeSecret/.test(x)));
    await ctx.close();
  }
  return {ctx,p,click,see,step,snap,play,finish,invite:()=>click(width>760?'#invite':'#inviteQuick')};
}

async function journey(){
  const guest=await participant(380),host=await participant(1366);
  const g=guest.p,h=host.p;
  await g.goto(base+'/together/');await guest.snap('collection');
  await guest.click('.invite-hero a.primary');await guest.step(0);
  assert.ok(await g.isHidden('.example-help .pair-he'));
  await guest.snap('guest');
  await guest.invite();await guest.see('#inviteBody canvas');
  await guest.snap('qr');
  const invitation=await g.inputValue('#inviteBody input');
  assert.equal(invitation,base+'/together/without/1#lead');
  await guest.click('#copyInvite');await guest.click('#nativeShare');
  assert.equal(await g.evaluate(()=>window.copies[0]),invitation);
  assert.deepEqual(await g.evaluate(()=>window.intents.map(x=>x.url)),[invitation]);
  await guest.click('#leave');
  const response=await h.goto(invitation);
  assert.match(response.headers()['permissions-policy'],/microphone=\(\)/);
  assert.equal(response.headers()['referrer-policy'],'no-referrer');
  await host.see('#duo[data-role=lead]');await host.snap('host');await host.play();
  await guest.click('.example-help summary');await guest.play();await guest.snap('hint');
  await guest.click('#turns .primary');await guest.step(1);
  await host.click('#turns .primary');await host.step(1);await host.play();await host.snap('question');
  const hostBefore=await h.innerText('#turns');
  await guest.click('[data-pick="1"]');await guest.snap('secret');
  assert.equal(await h.innerText('#turns'),hostBefore);
  assert.ok(!g.url().includes('pick')&&!g.url().includes('answer'));
  await guest.invite();
  assert.ok(await g.isHidden('#turns'),'keep the selected detail hidden while showing a QR code');
  assert.equal(await g.inputValue('#inviteBody input'),invitation);
  await g.evaluate(()=>window.cancelShare=true);await guest.click('#nativeShare');
  assert.equal(await g.innerText('.copy-feedback'),'');
  await guest.click('#leave');await guest.click('#coachPair');await guest.click('#copyInvite');
  const assistant=await g.evaluate(()=>window.copies.at(-1));await guest.click('#leave');
  await guest.click('[data-pick="0"]');await guest.click('#coachPair');await guest.click('#copyInvite');
  assert.equal(await g.evaluate(()=>window.copies.at(-1)),assistant,'private choice is absent from chat');
  assert.match(assistant,/practice\.html#lesson=without&scene=2&skill=use&from=chat/);
  await guest.click('#leave');await guest.click('[data-pick="1"]');
  await guest.click('.example-help summary');await guest.play();
  await guest.click('#turns .primary');await guest.step(2);
  await host.click('[data-pick="0"]');await host.step(2);
  await host.click('#turns .pair-actions .quiet');await host.step(1);
  await host.click('[data-pick="1"]');await host.step(2);await host.play();
  const s=scenes.activity('without','1');
  assert.equal(await h.innerText('#turns .pair-he'),s.branch.choices[1].end.he);
  for(const f of [guest,host]){
    await f.click('#turns .primary');await f.step(3);await f.snap('done');
    assert.deepEqual(await f.p.evaluate(()=>Object.keys(localStorage)),['app.locale']);
    assert.deepEqual(await f.p.evaluate(()=>Object.keys(sessionStorage)),[]);
  }
  assert.equal(await g.getAttribute('#swapRole','href'),'/together/without/2#lead');
  assert.equal(await h.getAttribute('#swapRole','href'),'/together/without/2#reply');
  await host.click('#swapRole');await host.see('#duo[data-role=reply]');
  await guest.click('#checkSolo');await guest.see('#sheet[data-mode=use]');
  assert.equal(await g.inputValue('#draft'),'');
  assert.equal(await g.innerText('#place'),'Перерыв на обед');
  await guest.snap('transfer');
  await guest.click('#partnerLink');await guest.see('#duo[data-role=reply]');
  assert.equal(new URL(g.url()).pathname,'/together/without/3');
  await guest.finish();await host.finish();
}

async function variants(){
  for(const [width,language,fallback] of [[320,'he',true],[390,'en',false],[768,'ru',false]]){
    const f=await participant(width,language,'dark',fallback);
    const p=f.p;
    await p.goto(base+'/together/');await f.snap('catalog');
    await p.goto(base+'/together/postpone/1#lead');await f.step(0);await f.snap('start');
    await f.click('#coachPair');await f.click('#inviteBody .primary');
    await f.see('#duo[data-role=reply]');await f.see('#copyInvite');await f.snap('chat');
    await f.click('#copyInvite');await f.see('#inviteBody .copy-feedback:not(:empty)');
    if(fallback)assert.ok(await p.isVisible('#inviteBody textarea'));
    await f.click('#leave');
    await f.click('#turns .primary');await f.click('[data-pick="0"]');await f.snap('detail');
    await f.invite();
    if(fallback){
      await f.see('.invite-code p');await f.click('#copyInvite');
      assert.ok(await p.evaluate(()=>document.activeElement instanceof HTMLInputElement&&document.activeElement.selectionEnd===document.activeElement.value.length));
      assert.ok(!await p.isVisible('#nativeShare'));
    }else await f.see('canvas');
    await f.snap('invite');await p.keyboard.press('Escape');
    await f.click('#turns .primary');await f.click('#turns .primary');await f.step(3);await f.snap('done');
    await f.finish();
  }
}
async function tour(){
  // Local, all 72 scenarios. Walk the two possible answers in both roles.
  const f=await participant(360);
  for (const href of scenes.paths.slice(1)){
    const response=await f.p.goto(base+href,{waitUntil:'domcontentloaded'});
    assert.equal(response.status(),200);
    const ok=await f.p.evaluate(async()=>{
      const at=k=>document.querySelector(k);
      const advance=()=>at('#turns button.primary').click();
      const data=JSON.parse(at('#publicScene').textContent);
      const fits=()=>document.documentElement.scrollWidth<=innerWidth;
      for(const role of ['reply','lead']){
        if(at('#duo').dataset.role!==role){
          await new Promise(resolve=>{addEventListener('hashchange',resolve,{once:true});location.hash=role;});
        }
        if(at('#duo').dataset.role!==role)return false;
        for (let i=0;i<2;i++){
          if(!fits())return false;
          advance();at('[data-pick="'+i+'"]').click();
          if(!fits())return false;
          if(role==='reply'){
            if(at('#turns .pair-he').textContent!==data.branch.choices[i].he)return false;
            advance();
          }else if(at('#turns .pair-he').textContent!==data.branch.choices[i].end.he)return false;
          advance();if(!at('#checkSolo')||!fits())return false;
          at('#turns button.quiet').click();
        }
      }
      return true;
    });
    assert.ok(ok,href);
  }
  await f.finish();console.log('72 scenarios x 2 roles x 2 endings OK');
}
(async()=>{
  fs.mkdirSync(out,{recursive:true});
  let child,dir;
  try{
    if(site)base='https://linguistpro.kolosei.com';
    else if(local)base=local.slice(8);
    else{
      dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-pairs-'));
      child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env:smokeServerEnv(dir,0),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
      base='http://127.0.0.1:'+await waitForSmokeServer(child,30000);
      await waitForSmokeHealth(base,{timeoutMs:30000});
    }
    if(site)assert.equal((await(await fetch(base+'/api/client-config?pairs='+Date.now())).json()).version,version);
    browser=await chromium.launch({headless:true,...(process.platform==='win32'?{channel:'chrome'}:{})});
    await journey();console.log('two partners and independent check OK');
    await variants();console.log('RTL, keyboard, copy and role switch OK');
    if(!site&&process.argv.includes('--all'))await tour();
    fs.writeFileSync(path.join(out,prefix+'checks.json'),JSON.stringify(checks,null,2));
    assert.deepEqual(checks.filter(x=>x.failures.length),[]);
    console.log('screens',checks.length,'axe',!!process.env.LP_TEST_AXE);
  }finally{
    await browser?.close();
    if(child&&child.exitCode===null&&child.signalCode===null){
      const ended=new Promise(resolve=>child.once('exit',resolve));child.kill();await ended;
    }
    if(dir)fs.rmSync(dir,{recursive:true,force:true,maxRetries:6});
  }
})().catch(e=>{console.error(e.stack);process.exitCode=1;});
