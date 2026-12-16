'use strict';
// Real SQLite and Hall, empty mobile-sized profile. Mock only network responses.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const express=require('express');
const path=require('node:path');
const P=require('../../public/js/playback-source');
const {rowGlossKey}=require('../../publication/glossRowKey');
async function main(){
 const app=express();
 const server=app.use(express.static(path.resolve(__dirname,'../../public'))).listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 let browser;
 try{
  const origin='http://127.0.0.1:'+server.address().port;
  browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||undefined});
  const ctx=await browser.newContext({serviceWorkers:'block',viewport:{width:390,height:844}});
  const page=await ctx.newPage();
  const errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const words=['כן עכשיו','לא','כן עכשיו'];
  const rows=words.map((w,i)=>({order_index:i,hebrew_plain:w,hebrew_niqqud:w,russian:'слово'}));
  const entries=[{o:0,t:1,end:1.7},{o:2,t:5,end:5.7}];
  const audio={v:2,media:{sha256:'a'.repeat(64)},projection_sha256:'b'.repeat(64),projection_of_revision_id:'r',
    asr:{words:words.flatMap((line,i)=>line.split(' ').map((w,k)=>({w,s:1000+i*2000+k*350,e:1350+i*2000+k*350})))}};
  const basis=await P.timingBasis({...audio,timing:{entries}},rows);
  const meta={provider:'asr-draft',source:{audio,media_package_ref:{package_id:'p'}},learning_material_task:{id:'t'},
    media_binding_outcome:{status:'bound_verified',provenance_checked:true,package_id:'p'},
    playback_source:P.append(null,{url:'https://youtu.be/W0PNddM-0vE'},{basis_sha256:basis})};
  const layer={schema:'word-gloss-ai-layer-v1',rows:rows.map(r=>({order_index:r.order_index,key:rowGlossKey(r),glosses:r.hebrew_plain.split(' ').map(()=>({gloss:'слово'})),mwe:[]}))};
  let stamp, reads=0;
  await ctx.route('**/*',async route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin)return route.abort();
    if(url.pathname==='/api/auth/me')return route.fulfill({json:{ok:true,user:{id:'tester'},consents:{cloud_texts:{granted:true,version:'v2'}}}});
    if(url.pathname==='/api/learner/artifacts/get' && url.searchParams.get('key')==='text-test'){
      reads++;
      return route.fulfill({json:{ok:true,updated_at:stamp,payload:{texts:[{text_key:'text-test',rows,
        source_meta:{...meta,personal_replay:{revision:audio.projection_sha256,basis,entries}},word_gloss_ai_layer:layer}]}}});
    }
    if(url.pathname.startsWith('/api/'))return route.fulfill({json:{ok:false},status:404});
    return route.continue();
  });
  await page.addInitScript(()=>{localStorage.setItem('localMode','1');localStorage.setItem('cloud.account_user_id','tester');localStorage.setItem('onboardingSeen_v1','1');});
  await page.goto(origin+'/library.html',{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>!!window.__localDB?.dbQuery&&!!window.PersonalMedia);
  stamp=await page.evaluate(async({meta,rows})=>{
    const db=window.__localDB;
    await db.initLocalDB();
    await db.createText({id:'testlesson',text_key:'text-test',title:'Test lesson',source_text:'כן לא כן',source_meta_json:JSON.stringify(meta)});
    await db.addSentences('testlesson',rows.map((r,i)=>({id:'row'+i,he_plain:r.hebrew_plain,he_niqqud:r.hebrew_niqqud,ru:r.russian})));
    return (await db.getTextByIdLite('testlesson')).updated_at;
  },{meta,rows});
  await page.goto(origin+'/library.html?open=text-test',{waitUntil:'domcontentloaded'});
  try{
    await page.waitForFunction(()=>document.querySelectorAll('#proTable .smk-row-replay').length===2,null,{timeout:15000});
    assert.deepEqual(await page.locator('#proTable .smk-row-replay').evaluateAll(bs=>bs.map(b=>b.closest('tr').dataset.rowIdx)),['0','2']);
    const hints=await page.evaluate(async()=> (await WordGlossAI.portable(await __localDB.getSentences('testlesson')))?.rows.length);
    assert.equal(hints,3);
    assert.ok(reads>=1);
    assert.deepEqual(errors,[]);
    console.log('PASS mobile Hall: remote replay on 0/2, absent on 1, three contextual rows');
    await page.setViewportSize({width:1280,height:860});
    await page.goto(origin+'/index.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>window.ensureLocalDB && window.StudioYtPlayer && window.v3LibraryOpenText);
    const opened=await page.evaluate(async()=>{
      await ensureLocalDB();
      StudioYtPlayer.capability=()=>({supported:true});
      StudioYtPlayer.create=async()=>{
        const player=new EventTarget();
        Object.assign(player,{currentTime:0,paused:true,isYouTube:true,
          play(){this.paused=false;this.dispatchEvent(new Event('play'));return Promise.resolve();},
          pause(){this.paused=true;this.dispatchEvent(new Event('pause'));},
          async seekAndWait(t){this.currentTime=t;}});
        return player;
      };
      await v3LibraryOpenText('testlesson');
      const a=v3MediaCurrentAudio();
      return {count:a?.timing?.entries?.length,reason:a?.playbackReason,rows:document.querySelectorAll('#proTable tr[data-row-idx]').length};
    });
    console.log('Studio loaded',opened);
    await page.waitForFunction(()=>document.querySelectorAll('#proTable .smk-row-replay').length===2,null,{timeout:6000});
    assert.deepEqual(await page.locator('#proTable .smk-row-replay').evaluateAll(bs=>bs.map(b=>b.closest('tr').dataset.rowIdx)),['0','2']);
    for(const [index,start] of [[0,1],[2,5]]){
      const row='#proTable tr[data-row-idx="'+index+'"]';
      await page.locator(row+' .smk-row-replay').click({timeout:5000});
      await page.waitForFunction(t=>StudioMediaKaraoke.isActive()&&StudioMediaKaraoke.getAudioEl().currentTime===t,start,{timeout:4000});
      for(const k of [0,1]){
        await page.evaluate(t=>{StudioMediaKaraoke.getAudioEl().currentTime=t;},start+k*.4);
        const lit=page.locator(row+' .rm-w.smk-word-active[data-w-offset="'+k+'"]').first();
        await lit.waitFor({state:'visible',timeout:4000});
        assert.equal(await lit.evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(247, 183, 51)');
      }
      await page.evaluate(t=>{StudioMediaKaraoke.getAudioEl().currentTime=t+.71;},start);
      await page.waitForFunction(()=>StudioMediaKaraoke.getAudioEl()?.paused,null,{timeout:3000});
    }
    assert.deepEqual(errors,[]);
    console.log('PASS Studio: both repeats, word highlighting, automatic stop and a skipped row');
  }catch(e){
    console.error({reads,errors,dom:await page.evaluate(()=>[document.querySelectorAll('#proTable tr').length,document.querySelectorAll('.smk-row-replay').length,document.querySelector('#roomMediaBarNote')?.textContent,document.querySelector('#readerTitle')?.textContent])});throw e;
  }
 } finally {await browser?.close();server.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
