'use strict';
// Usage: node scripts/premium/studio-asr-resume-browser-smoke.cjs <local-media-file-with-three-windows>
// Starts a disposable local Studio and a guest Chrome profile; Gemini is replaced with a deterministic fixture.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const {spawn} = require('node:child_process');
const {chromium}=require('playwright');
const ROOT=path.resolve(__dirname, '..', '..'), AUDIO=process.argv[2];
if (!AUDIO || !fs.statSync(AUDIO).isFile()) throw new Error('Pass a local media fixture with a three-window plan.');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer}=require(path.join(ROOT,'scripts/smoke-server-env.js'));
const data=fs.mkdtempSync(path.join(os.tmpdir(),'lp-studio-asr-isolated-'));
const env={...smokeServerEnv(data,0), NODE_PATH:process.env.NODE_PATH||''};
const server=spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:ROOT,env,stdio:['ignore','ignore','inherit','ipc'],windowsHide:true});
(async()=>{
 const port=await waitForSmokeServer(server,35000), origin='http://127.0.0.1:'+port;
 const browser=await chromium.launch({headless:true,...(process.env.LP_CHROMIUM_CHANNEL ? {channel:process.env.LP_CHROMIUM_CHANNEL} : {})});
 try {
  const context=await browser.newContext({viewport:{width:1380,height:950},serviceWorkers:'block'});
  await context.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await context.addInitScript(()=>{ localStorage.setItem('app.locale','ru');localStorage.setItem('v3.geminiAsrKey','test-no-provider'); });
  const page=await context.newPage();
  async function setup(fail) {
   await page.evaluate(({fail})=>{
    for(const id of ['v3OnboardingModal','v3Phase6Modal']) document.getElementById(id)?.remove();
    const t=window.TranscribeClient, run=t.transcribeFile;
    let win=0;window.__asrFixtureCalls=0;
    const json=(status,value,headers={})=>({ok:status<300,status,headers:{get:k=>headers[k.toLowerCase()]??null},json:async()=>value,text:async()=>JSON.stringify(value)});
    t.transcribeFile=function(d,o){
      return run({...d,sleep:async()=>{},fetch:async(url)=>{
        if(/\/upload\/v1beta\/files$/.test(url)){window.__asrFixtureCalls++;return json(200,{}, {'x-goog-upload-url':'https://fixture.invalid/'})}
        if(url==='https://fixture.invalid/')return json(200,{file:{uri:'https://fixture.invalid/f',name:'files/mock',state:'ACTIVE'}});
        if(/interactions/.test(url)){if(fail&&win++===1)return json(400,'simulated 400 on the second window');const x='שלום.';return json(200,{steps:[{content:[{text:x,annotations:[{type:'word_info',text:x,start_index:0,end_index:x.length,start_offset:'50.000s',end_offset:'50.500s'}]}]}],usage:{input_tokens_by_modality:[{modality:'audio',tokens:9}],total_output_tokens:1}})}
        throw Error('Unexpected fixture request: '+url);
      }},o);
    };
    window.StudioImport.open();
    window.StudioImport.switchTab('file');
   },{fail});
   await page.locator('#v3ImportAudio').setInputFiles(AUDIO);
   await page.waitForSelector('#v3ImportAudioInfo:not([hidden])',{timeout:20000});
  }
  await page.goto(origin+'/',{waitUntil:'load',timeout:60000});
  await setup(true);
  await page.evaluate(()=>window.StudioImport.transcribeAudio());
  const saved=await page.evaluate(async()=>{
    const r=window.TranscribeResumeStore, st=r.createStore(r.idbBackend());
    return {calls:window.__asrFixtureCalls,windows:(await st.list()).map(v=>[v.done,v.windowCount])};
  });
  assert.deepEqual(saved,{calls:2,windows:[[1,3]]});
  await page.reload({waitUntil:'load'});
  await setup(false);
  await page.evaluate(()=>window.StudioImport.transcribeAudio());
  const done=await page.evaluate(async()=>{
    const r=window.TranscribeResumeStore, st=r.createStore(r.idbBackend());
    return {calls:window.__asrFixtureCalls,windows:(await st.list()).map(v=>[v.done,v.windowCount]),
    preview:document.querySelector('#v3ImportPreview').value};
  });
  assert.deepEqual(done.windows,[[3,3]]);
  assert.equal(done.calls,2);
  assert.match(done.preview,/שלום/);
  let legacy = null;
  if (/\.m4a$/i.test(AUDIO)) {
   await page.evaluate(async ()=>{
     const r=window.TranscribeResumeStore, st=r.createStore(r.idbBackend());
     const [entry]=await st.list(), [,sha256,durationMs]=entry.key.split('|');
     const durationSec=Number(durationMs)/1000;
     const meta={engine:window.TranscribeClient.MODEL,name:entry.name,sha256,durationSec,plan:[{startSec:0,endSec:durationSec}]};
     await st.clear(entry.key);
     await st.putWindow(r.resumeKey(meta),meta,0,{words:[{text:'קודם.',start_ms:2000,end_ms:2500}]});
   });
   await page.reload({waitUntil:'load'});
   await setup(false);
   await page.evaluate(()=>window.StudioImport.transcribeAudio());
   legacy=await page.evaluate(()=>({calls:window.__asrFixtureCalls,preview:document.querySelector('#v3ImportPreview').value}));
   assert.equal(legacy.calls,0);
   assert.match(legacy.preview,/קודם/);
  }
  console.log(JSON.stringify({phase1:saved,phase2:{calls:done.calls,windows:done.windows},legacyReused:legacy?.calls===0,previewPresent:true,realAsrRequests:0}));
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>server.kill());
