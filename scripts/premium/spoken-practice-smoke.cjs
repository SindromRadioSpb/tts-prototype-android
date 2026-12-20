'use strict';
// Disposable public corpus, actual server and Chromium, synthetic mic, no external traffic.
const fs=require('node:fs'),os=require('node:os'),path=require('node:path');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {chromium}=require('playwright');
const sqlite=require('sqlite3');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const Timing=require('../../public/js/row-word-timing');

const root=path.resolve(__dirname,'../..');
const out=path.join(root,'.tmp/spoken-browser');
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-spoken-'));
async function seed() {
  const db=new sqlite.Database(path.join(dir,'app.db'));
  const run=(sql,p=[])=>new Promise((res,rej)=>db.run(sql,p,e=>e?rej(e):res()));
  const sha='a'.repeat(64);
  try {
    await run("INSERT INTO users (id,role) VALUES ('speak-test','owner')");
    await run("INSERT INTO published_corpora VALUES ('s','s','Series','','DRAFT_ACTIVE',NULL,'speak-test','speak-test','2026','2026')");
    await run("INSERT INTO publication_drafts VALUES ('d','s',1,1,'PUBLISHED',NULL,'speak-test','speak-test','2026','2026')");
    await run("INSERT INTO published_corpus_editions VALUES ('e','s',1,'d','{}',?,7,0,0,1,'x',1,?,'speak-test','2026')",[sha,sha]);
    const fixtures=[
      ['שלום, מה נשמע היום?', 'שָׁלוֹם, מַה נִּשְׁמָע הַיּוֹם?', 'Привет, как сегодня дела?', 'Разговор в начале рабочего дня'],
      ['שלום לכולם, בוקר טוב!', 'שָׁלוֹם לְכֻלָּם, בֹּקֶר טוֹב!', 'Всем привет, доброе утро!', 'Утреннее интервью'],
      ['הוא אמר שלום ויצא.', 'הוּא אָמַר שָׁלוֹם וְיָצָא.', 'Он поздоровался и вышел.', 'На улице в Тель-Авиве'],
      ['זה ספר חדש', 'זֶה סֵפֶר חָדָשׁ', 'Это новая книга', 'В книжном магазине'],
      ['הוא סיפר לי', 'הוּא סִפֵּר לִי', 'Он рассказал мне', 'Вечерняя встреча'],
      ['יש ספרים בבית', 'יֵשׁ סְפָרִים בַּבַּיִת', 'Дома есть книги', 'Что читаем'],
      ['זה בית ספר חדש', 'זֶה בֵּית סֵפֶר חָדָשׁ', 'Это новая школа', 'Пешком по району'],
    ];
    for(const [i,[plain,he,ru,title]] of fixtures.entries()) {
      const words=plain.replace(/[.?!,]/g,'').split(' ').map((w,k)=>({w,s:10000+k*500,e:10500+k*500}));
      const text={rows:[{hebrew_plain:plain,hebrew_niqqud:he,russian:ru,order_index:0}],source_meta:{
        source:{audio:{video:{videoId:'LPtest1234'+i},timing:{entries:[{t:10,end:12,o:0}]}}},
        word_timing:i===0||i>2?{schema:Timing.SCHEMA,rows:[Timing.buildVerifiedRow(0,plain,he,words)]}:null
      }};
      text.word_gloss_ai_layer={schema:'word-gloss-ai-layer-v1',rows:[{order_index:0,
        key:require('../../publication/glossRowKey').rowGlossKey(text.rows[0]),
        glosses:[['привет','что','слышно','сегодня'],['привет','всем','утро','доброе'],['он','сказал','привет','и вышел'],['это','книга','новая'],['он','рассказал','мне'],['есть','книги','дома'],['это','дом','книга','новая']][i].map(gloss=>({gloss}))}]};
      if(i===6)text.word_gloss_ai_layer.rows[0].mwe=[{from:1,to:2,gloss:'школа'}];
      const snapshot=JSON.stringify({library:{texts:[text]}});
      const digest=require('node:crypto').createHash('sha256').update(snapshot).digest('hex');
      await run("INSERT INTO published_corpus_edition_items VALUES (?,'e',?,?,?,?,?, ?,?,1,1,0,'test','2026',0,0,0,1)",
        ['i'+i,'source'+i,'work-'+i,i+1,title,'Channel',snapshot,digest]);
    }
    await run("UPDATE published_corpora SET status='PUBLISHED',current_edition_id='e' WHERE corpus_id='s'");
  } finally {await new Promise(r=>db.close(r));}
}

(async()=>{
  fs.mkdirSync(out,{recursive:true});
  const child=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,env:smokeServerEnv(dir,0),stdio:['ignore','ignore','pipe','ipc']});
  let browser;
  const log=[];
  child.stderr.on('data',x=>log.push(String(x).slice(-400)));
  try {
    const base='http://127.0.0.1:'+await waitForSmokeServer(child,30000);
    await waitForSmokeHealth(base,{timeoutMs:30000});
    await seed();
    const api=await fetch(base+'/api/mediatheque/examples?q='+encodeURIComponent('שלום'));
    assert.equal(api.headers.get('cache-control'),'no-store');
    const result=await api.json();
    assert.equal(result.total,3,JSON.stringify(result));
    assert.equal((await fetch(base+'/api/mediatheque/examples?q=123')).status,400);
    browser=await chromium.launch({channel:process.env.LP_BROWSER_CHANNEL || 'chrome',args:['--use-fake-device-for-media-stream','--use-fake-ui-for-media-stream']});
    for(const [lang,width] of [['ru',1366],['ru',380],['he',380],['en',390]]) {
      const context=await browser.newContext({viewport:{width,height:900},permissions:['microphone'],colorScheme:lang==='he'?'dark':'light'});
      const p=await context.newPage(), errors=[], outbound=[];
      p.setDefaultTimeout(6000);
      p.on('pageerror',e=>errors.push(e.message));
      await p.route('**/*',r=>{
        const url=r.request().url();
        if(url.startsWith(base+'/') || url.startsWith('blob:')) return r.continue();
        outbound.push(url.split('?')[0]);
        if(url.startsWith('https://generativelanguage.googleapis.com/v1beta/auth_tokens'))
          return r.fulfill({json:{name:'test'},headers:{'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'POST, OPTIONS'}});
        return r.abort();
      });
      await p.addInitScript(locale=>{
        if (window!==top) return;
        localStorage.setItem('app.locale',locale);
        const gum=navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
        window.calls=0;window.micCalls=0;
        navigator.mediaDevices.getUserMedia=async opts=>{window.micCalls++;window.stream=await gum(opts);return window.stream;};
        window.YT={Player:class {
          constructor(el,{events}) {this.events=events;setTimeout(()=>events.onReady(),0);}
          loadVideoById(x) {window.fragment=x;this.since=performance.now();this.events.onStateChange({data:1});}
          getCurrentTime() {return Math.min(window.fragment.endSeconds,window.fragment.startSeconds+(performance.now()-this.since)/1000);}
          getAvailablePlaybackRates(){return [1,0.75];}
          setPlaybackRate(rate){window.rate=rate;}
          pauseVideo(){} destroy(){}
        }};
        window.WebSocket=class {
          constructor(){setTimeout(()=>this.onopen(),10);}
          send(input) {
            const msg=JSON.parse(input);
            if(msg.setup) {
              window.calls++;
              if(window.refuse>0){window.refuse--;this.onclose({code:1011,reason:window.refusal || 'high demand'});return;}
              this.onmessage({data:'{"setupComplete":{}}'});
            }
            if(msg.realtimeInput?.audio)window.pcm=true;
            if(msg.realtimeInput?.activityEnd)this.onmessage({data:JSON.stringify({serverContent:{inputTranscription:{text:window.reply || 'שלום מה נשמע היום'}}})});
          }
          close(){this.onclose?.({code:1000});}
        };
      },lang);
      try {
        const resp=await p.goto(base+'/speaking.html');
        assert.match(resp.headers()['permissions-policy'],/microphone=\(self\)/);
        await p.waitForSelector('#he mark');
        assert.equal(await p.locator('#list button').count(),3);
        assert.equal(await p.locator('html').getAttribute('dir'),lang==='he'?'rtl':'ltr');
        const fits=async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),lang+' '+width);
        await fits();
        await p.screenshot({path:path.join(out,lang+'-'+width+'.png'),fullPage:true});
        await p.click('#skillsLabel');
        await p.screenshot({path:path.join(out,lang+'-skills-'+width+'.png'),fullPage:true});
        await p.click('[data-skill=read]');
        assert.ok(await p.isHidden('#ru') && await p.isHidden('#word'));
        await fits();
        await p.locator('#skillOptions button').filter({hasText:'привет'}).click();
        await p.click('#finishTest');
        assert.equal(await p.evaluate(()=>localStorage.getItem('lp.spoken.public.v1')),null);
        await p.click('[data-skill=listen]');
        assert.ok(await p.isHidden('#he') && await p.isHidden('#list'));
        assert.ok(await p.isDisabled('#skillOptions button:first-child'));
        await p.click('#hearWord');
        await p.waitForSelector('#skillOptions button:enabled');
        await p.locator('#skillOptions button').filter({hasText:'שלום'}).click();
        await p.click('#cancelSkill');
        await p.click('[data-skill=recall]');
        assert.ok(await p.isHidden('#he'));
        await p.fill('#draft','שלום');await p.click('#submitSkill');
        await p.click('#finishTest');
        await p.click('[data-skill=use]');
        await fits();
        await p.screenshot({path:path.join(out,lang+'-use-'+width+'.png'),fullPage:true});
        await p.click('#submitSkill');
        assert.ok(await p.isHidden('#cancelSkill'));
        await p.click('#textAnswer summary');
        await p.fill('#draft','אני אומר שלום לכולם');
        await p.click('#submitSkill');
        await p.waitForSelector('#cancelSkill');
        if(lang==='ru')assert.match(await p.innerText('#skillResult'),/Устная речь пока не проверена/);
        await p.click('#cancelSkill');
        await p.click('#skillsLabel');
        if(lang==='ru' && width===1366) {
          await p.waitForSelector('#studyVoice:visible');
          await p.evaluate(()=>{
            const start=HTMLMediaElement.prototype.play;
            HTMLMediaElement.prototype.play=function(){
              if(this.src.startsWith('blob:'))this.addEventListener('ended',()=>window.studyWordPlayed=true,{once:true});
              return start.call(this);
            };
          });
          await p.waitForSelector('#sample:visible');
          await p.click('#studyVoice');await p.waitForFunction(()=>window.studyWordPlayed===true);
          assert.match(await p.innerText('#playerNote'),/Синтезированная/);
          assert.ok(await p.isHidden('#player'));
          await p.click('#slow'); await p.click('#single');
          await p.waitForFunction(()=>window.rate===0.75);
          assert.deepEqual(await p.evaluate(()=>window.fragment),{videoId:'LPtest12340',startSeconds:10,endSeconds:10.5});
          await p.click('#around'); await p.waitForFunction(()=>window.fragment.endSeconds===11.5);
          await p.click('#line');await p.waitForFunction(()=>window.fragment.endSeconds===12);
          await p.click('#mic');await p.waitForSelector('#mic[data-active]');await p.waitForTimeout(400);await p.click('#mic');
          await p.waitForSelector('#audio:visible');
          assert.ok(await p.evaluate(()=>window.stream.getTracks().every(x=>x.readyState==='ended')));
          await p.waitForSelector('#compareAudio:visible');
          const microphoneCount=await p.evaluate(()=>{window.fragment=null;return window.micCalls;});
          await p.click('#compareAudio');
          await p.waitForFunction(()=>window.fragment?.endSeconds===12);
          assert.equal(await p.evaluate(()=>window.micCalls),microphoneCount);
          assert.equal(await p.evaluate(()=>localStorage.getItem('lp.spoken.public.v1')),null);
          assert.ok(outbound.every(x=>x.startsWith('https://www.youtube.com/embed/')));
          await p.click('#discard');assert.ok(await p.isHidden('#audio'));
          await p.click('#cloud > summary');await p.waitForSelector('#setup:visible');
          await p.waitForSelector('#disclosure p');await p.click('#disclosure button');
          assert.equal(await p.inputValue('#liveKeyInput'),'');
          await p.click('#cloud > summary');
          await p.evaluate(()=>{localStorage.setItem('v3.geminiApiKey','TEST-ONLY');window.refuse=1;window.refusal='Your prepayment credits are depleted. Please go to AI Studio';});
          const priorCalls=await p.evaluate(()=>window.micCalls);
          await p.click('#cloud > summary');await p.click('#live');
          await p.waitForFunction(()=>document.querySelector('#voiceNote').textContent.includes('предоплата'));
          assert.equal(await p.evaluate(()=>window.calls),1);
          assert.equal(await p.evaluate(()=>window.micCalls),priorCalls);
          await p.waitForSelector('#liveKeyGroup[open]');
          await p.evaluate(()=>{window.refuse=2;window.refusal='high demand';});
          await p.click('#live');
          await p.waitForFunction(()=>document.querySelector('#voiceNote').textContent.includes('высокой нагрузке'));
          assert.equal(await p.evaluate(()=>window.calls),3);
          assert.equal(await p.evaluate(()=>window.micCalls),priorCalls);
          assert.doesNotMatch(await p.innerText('#voiceNote'),/Сохранён/);
          await p.evaluate(()=>{window.refuse=1;window.refusal='internal error';});
          await p.click('#live');
          await p.waitForSelector('#mic[data-active]');await p.waitForFunction(()=>window.pcm);
          await p.click('#mic'); await p.waitForSelector('#compare:enabled'); await p.click('#compare');
          assert.match(await p.innerText('#comparison'),/4 \/ 4/);
          assert.equal(await p.evaluate(()=>localStorage.getItem('v3.geminiApiKey')),'TEST-ONLY');
          await p.fill('#draft','שלום сегодня');await p.click('#compare');
          assert.match(await p.innerText('#comparison'),/1 \/ 4/);
          await p.click('#mentor');assert.doesNotMatch(await p.inputValue('#prompt'),/сегодня$/);
          await p.check('#include');assert.match(await p.inputValue('#prompt'),/сегодня$/);
          await p.click('#close');
          assert.equal(await p.evaluate(()=>window.calls),5);
          await p.click('#save');
          await p.click('#skillsLabel');
          await p.click('[data-skill=use]');
          await p.evaluate(()=>{window.reply='אני אומר שלום לכולם';window.pcm=false;});
          await p.click('#cloud > summary');await p.click('#live');
          await p.waitForSelector('#mic[data-active]');await p.waitForFunction(()=>window.pcm);
          await p.click('#mic');await p.waitForFunction(()=>!document.querySelector('#draft').readOnly);
          await p.click('#submitSkill');assert.match(await p.innerText('#skillResult'),/расшифровку/);
          assert.doesNotMatch(await p.innerText('#skillResult'),/[א-ת]/u);
          await p.click('#submitSkill');await p.waitForSelector('#cancelSkill:visible');
          const saved=await p.evaluate(()=>localStorage.getItem('lp.spoken.public.v1'));
          assert.doesNotMatch(saved,/אני אומר|TEST-ONLY|blob:/);
          const history=JSON.parse(saved)[0].skills;
          assert.equal(history.use[0].kind,'voice');
          assert.equal(history.recall[0].kind,'typed');
          assert.equal(history.read[0].kind,'match');
          assert.ok(!history.listen);
          await p.click('#finishTest');await p.click('#skillsLabel');
          await p.reload({waitUntil:'domcontentloaded'});
          await p.waitForSelector('#he mark');
          assert.ok(history.use[0].assisted && history.read[0].assisted && history.recall[0].assisted);
          await p.click('#saved');assert.ok(await p.isHidden('#savedList'));
          assert.doesNotMatch(await p.innerText('#shelf'),/שלום|שָׁלוֹם|привет/u);
          assert.match(await p.innerText('#reviewHint'),/10 минут/);
          await p.click('#shelfWords summary');await p.waitForSelector('.savedSkills');
          assert.match(await p.innerText('.savedSkills'),/Говорю · С опорой/);
          await p.selectOption('#skillFilter','recall');await p.click('#blindCheck');
          await p.waitForSelector('body[data-check="recall"]');
          assert.ok(await p.isHidden('#word') && await p.isHidden('#he'));
          assert.ok(await p.isHidden('#entry'));
          assert.ok(!new URL(p.url()).hash.includes('q='));
          await p.reload({waitUntil:'domcontentloaded'});await p.waitForSelector('body[data-check=recall]');
          assert.ok(await p.isHidden('#entry'));
          await p.click('#finishTest');
          await p.click('#easy');
          assert.ok(await p.isHidden('#he'));await p.click('#reveal');assert.ok(await p.isVisible('#he'));
          await p.click('#saved');await p.click('#shelfWords summary');await p.click('#savedList button:first-child');
          await p.waitForSelector('#save[aria-pressed=true]');
          await p.click('#list button:nth-child(2)');assert.ok(await p.isHidden('#single'));
          await p.click('#mic');await p.waitForSelector('#mic[data-active]');
          await p.click('#list button:nth-child(3)');
          assert.ok(await p.evaluate(()=>window.stream.getTracks().every(x=>x.readyState==='ended')));
          await p.fill('#word','привет');await p.click('#search button.primary');
          await p.waitForFunction(()=>document.querySelectorAll('#list button').length===3 && document.querySelector('#entryNote').textContent.includes('разборе'));
          assert.equal(await p.innerText('#entryMeaning'),'привет');
          assert.equal((await p.innerText('#entryForm')).normalize('NFC'),'שָׁלוֹם'.normalize('NFC'));
          await p.click('#save');await p.waitForSelector('#save[aria-pressed=true]');
          const review=await p.evaluate(()=>{
            const key='lp.spoken.public.v1',rows=JSON.parse(localStorage.getItem(key));
            const ru=rows.find(x=>x.q==='привет');
            // Simulate a later day on this isolated profile.
            for(const row of rows){
              row.savedAt=Date.now()-90000000;
              for(const event of Object.values(row.skills||{}).flat())event.at-=90000000;
            }
            localStorage.setItem(key,JSON.stringify(rows));
            sessionStorage.removeItem('lp.spoken.shown.1');
            return PracticeBridge.link({id:ru.id,slot:ru.slot,skill:'recall'});
          });
          assert.doesNotMatch(decodeURIComponent(review),/привет|שלום/);
          await p.goto(base+'/practice.html',{waitUntil:'domcontentloaded'});
          await p.goto(base+review,{waitUntil:'domcontentloaded'});
          await p.waitForSelector('body[data-check=recall]');
          assert.ok(await p.isHidden('#entry') && await p.isHidden('#word'));
          assert.equal(await p.innerText('#skillPrompt'),'привет');
          await p.fill('#draft','שלום');await p.click('#submitSkill');
          await p.waitForSelector('#cancelSkill:visible');
          assert.match(await p.innerText('#skillResult'),/Вспомнили письменно/);
          const lastAnswer=await p.evaluate(()=>JSON.parse(localStorage.getItem('lp.spoken.public.v1')).find(x=>x.q==='привет').skills.recall.at(-1));
          assert.equal(lastAnswer.kind,'typed');assert.ok(!lastAnswer.assisted);
          await p.click('#finishTest');await p.waitForSelector('#entryForm:visible');
          await p.click('#chooseReading');
          await p.waitForSelector('#formList .reading-choice',{timeout:15000});
          await p.click('#formList .reading-choice');
          await p.waitForFunction(()=>location.hash.includes('reading=')&&!document.querySelector('.workspace').hidden);
          await p.reload({waitUntil:'domcontentloaded'});
          await p.waitForSelector('#entryForm:visible');
          assert.match(await p.innerText('#entryNote'),/огласовкой/);
          await p.click('#chooseReading');await p.click('#formList > button');
          await p.waitForFunction(()=>!location.hash.includes('reading=')&&!document.querySelector('.workspace').hidden);
          const scene=require('../../public/js/speaking-core').encodeScene(['איפה אתה?', 'איך הגעת?', 'מה תרצה?'].map(question=>({question,starter:'אני…'})));
          const focus=result.examples[0].id;
          await p.goto(base+'/speaking.html#'+new URLSearchParams({q:'שלום',focus,scene}));
          await p.waitForSelector('#conversation:visible');
          assert.equal(await p.innerText('#question'),'איפה אתה?');
          for(const s of ['#he','#ru','#list','#word','#wordSkills','#help','#scene','#modes'])assert.ok(await p.isHidden(s),s);
          await p.click('#hint');assert.equal(await p.innerText('#help'),'אני…');
          await p.click('#turn');assert.equal(await p.innerText('#question'),'איך הגעת?');
          assert.ok(await p.isHidden('#help'));
          await p.click('#showSource');assert.ok(await p.isVisible('#he'));
          await p.click('#resumeScene');assert.equal(await p.innerText('#question'),'איך הגעת?');
          await p.click('#turn');await p.click('#finishScene');
          assert.ok(await p.isVisible('#scene'));assert.match(await p.innerText('#advice'),/не меняет оценок/);
          await p.selectOption('#scene','work');
          assert.match(await p.innerText('#question'),/מחלקה/);
          await p.goto(base+'/speaking.html#'+new URLSearchParams({q:'שלום',focus:'f'.repeat(24)}));
          await p.waitForFunction(()=>document.querySelector('#notice').textContent.includes('недоступна'));
          assert.ok(await p.isHidden('.workspace'));
          let phase=0;
          await p.route('**/api/mediatheque/examples?*',r=>{
            if (++phase===1) return r.fulfill({status:503,body:'temporary startup',contentType:'text/html'});
            const batch=phase===2 ? {...result,building:true,coverage:1,examples:result.examples.slice(0,1)} : result;
            return r.fulfill({json:batch});
          });
          await p.goto(base+'/speaking.html#q='+encodeURIComponent('שלום'));
          await p.waitForSelector('#notice:visible');
          assert.equal(result.available,7);
          await p.waitForFunction(n=>document.querySelector('#notice').textContent.includes('1 / '+n),result.available);
          assert.ok(await p.isHidden('#he'), 'saved recall level still applies to an early example');
          await p.click('#textAnswer summary');
          await p.fill('#draft','שלום');
          await p.waitForFunction(()=>document.querySelectorAll('#list button').length===3 && !document.querySelector('#notice').textContent);
          assert.equal(await p.inputValue('#draft'),'שלום');
          assert.equal(phase,3);
          await p.unroute('**/api/mediatheque/examples?*');
          await p.goto(base+'/mediatheque.html');
          await p.waitForSelector('a[href="/speaking.html"]');
          await p.click('a[href="/speaking.html"]');await p.waitForSelector('.sheet');
        }
        await p.click('[data-level="2"]');await p.click('#hint');await p.click('#turn');
        assert.match(await p.innerText('#instruction'),/2 \/.?3/);
        await fits();
        if (width===380) {
          await p.click('#save');await p.click('#saved');
          await p.screenshot({path:path.join(out,lang+'-shelf-'+width+'.png'),fullPage:false});
          await fits();await p.click('#close');
        }
        await p.fill('#word','ספר');await p.click('#search button.primary');
        await p.waitForFunction(()=>document.querySelectorAll('#list button').length===3 && !document.querySelector('.workspace').hidden);
        assert.ok(await p.isHidden('#expression'));
        await p.locator('#list button').filter({hasText:'Пешком по району'}).click();
        await p.waitForSelector('#expressionPlay');
        assert.equal(await p.innerText('#entryMeaning'),'');
        assert.equal(await p.innerText('#expressionMeaning'),'школа');
        await p.screenshot({path:path.join(out,lang+'-phrase-'+width+'.png'),fullPage:false});
        await p.waitForSelector('#sample:visible');
        await p.click('#sample summary');
        assert.equal((await p.innerText('#sampleWord')).normalize('NFC'),'בֵּית סֵפֶר'.normalize('NFC'));
        await p.click('#samplePlay');
        await p.waitForSelector('#samplePlay[aria-pressed=true]');
        await p.waitForSelector('#samplePlay[aria-pressed=false]');
        await p.click('#sample summary');
        await p.click('#expressionPlay');
        await p.waitForFunction(()=>window.fragment?.videoId==='LPtest12346');
        assert.deepEqual(await p.evaluate(()=>window.fragment),{videoId:'LPtest12346',startSeconds:10.5,endSeconds:11.5});
        await fits();
        assert.ok(await p.locator('#player').evaluate(x=>x.getBoundingClientRect().width<=x.parentElement.clientWidth));
        if (!await p.locator('#wordSkills').evaluate(x=>x.open))await p.click('#skillsLabel');
        await p.click('[data-skill=recall]');
        assert.equal(await p.innerText('#skillPrompt'),'школа');
        await p.fill('#draft','ספר');await p.click('#submitSkill');
        assert.ok(await p.isHidden('#cancelSkill'));
        await p.fill('#draft','בית ספר');await p.click('#submitSkill');await p.waitForSelector('#cancelSkill');
        await p.click('#finishTest');
        if(width===1366) {
          await p.click('#save');
          const row=await p.evaluate(()=>JSON.parse(localStorage.getItem('lp.spoken.public.v1'))[0]);
          assert.equal(row.form,'בית ספר');assert.ok(row.skills.recall[0].assisted);
          await p.click('#mentor');assert.match(await p.inputValue('#prompt'),/сочетание целиком/);await p.click('#close');
          // Delay and fail optional morphology to prove the primary list is
          // usable without it. The default fixture below still uses the API.
          let release;
          const pending=new Promise(resolve=>{release=resolve;});
          await p.route('**/api/mediatheque/word-forms?*',async r=>{
            if(new URL(r.request().url()).searchParams.get('expand')==='1'){
              await pending;return r.fulfill({status:503,json:{ok:false}});
            }
            return r.continue();
          });
          await p.click('#chooseReading');await p.waitForSelector('.main-readings button');
          await p.locator('.main-readings button').first().focus();
          release();
          await p.waitForFunction(()=>document.querySelector('#formList').innerText.includes('не загрузились'));
          assert.ok(await p.evaluate(()=>document.activeElement?.classList.contains('reading-choice')));
          await p.click('#closeReadings');await p.unroute('**/api/mediatheque/word-forms?*');
        }
        await p.click('#chooseReading');
        await p.locator('#formList .reading-choice').filter({hasText:'книга'}).waitFor({timeout:25000});
        await p.waitForSelector('.reading-play');
        const hash=p.url();
        await p.click('.reading-play');
        await p.waitForSelector('.reading-play[aria-pressed=true]');
        await p.waitForFunction(()=>!document.querySelector('.reading-play[aria-pressed=true]'));
        assert.equal(p.url(),hash);
        await p.screenshot({path:path.join(out,lang+'-forms-'+width+'.png'),fullPage:false});
        await fits();
        await p.locator('#formList .reading-choice').filter({hasText:'рассказал'}).click();
        await p.waitForFunction(()=>document.querySelectorAll('#list button').length===1 && document.querySelector('#entryMeaning').textContent==='рассказал');
        await p.click('#save');
        await p.waitForSelector('#save[aria-pressed=true]');
        await p.reload({waitUntil:'domcontentloaded'});
        await p.waitForSelector('#save[aria-pressed=true]');
        assert.equal((await p.innerText('#entryForm')).normalize('NFC'),'סִפֵּר'.normalize('NFC'));
        await p.click('#chooseReading');
        await p.locator('#formList .reading-choice').filter({hasText:'סְפָרִים'}).click({timeout:20000});
        await p.waitForFunction(()=>document.querySelector('#entryMeaning').textContent==='книги' && document.querySelector('#word').value==='ספרים');
        await fits();
        assert.deepEqual(errors,[]);
        console.log(lang,width,'OK');
      } catch(err) {
        console.error(errors,await p.locator('body').innerText().then(s=>s.slice(0,600)));
        throw err;
      } finally { await context.close(); }
    }
  } catch(e) { console.error(log.slice(-3));throw e; }
  finally {
    if(browser)await browser.close();
    if (child.exitCode===null) {const end=new Promise(r=>child.once('exit',r));child.kill();await end;}
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:3});
  }
})().catch(e=>{console.error(e);process.exitCode=1;});
