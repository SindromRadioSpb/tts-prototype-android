// Disposable OPFS only. Production mode never creates a real account or sends materials.
const {chromium}=require('playwright');
const {spawn}=require('node:child_process');
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),assert=require('node:assert/strict');
const {smokeServerEnv,SMOKE_SERVER_BOOTSTRAP,waitForSmokeServer,waitForSmokeHealth}=require('../smoke-server-env');
const root=path.resolve(__dirname,'../..');
const live=process.argv.includes('--public');
const child=live?null:spawn(process.execPath,['-e',SMOKE_SERVER_BOOTSTRAP],{cwd:root,
  env:smokeServerEnv(fs.mkdtempSync(path.join(os.tmpdir(),'studio-test-')),0),stdio:['ignore','ignore','pipe','ipc'],windowsHide:true});
child?.stderr.resume();
let browser;
async function main(){
  const base=live?'https://linguistpro.kolosei.com':'http://127.0.0.1:'+await waitForSmokeServer(child,45000);
  if(!live)await waitForSmokeHealth(base,{timeoutMs:45000});
  browser=await chromium.launch({channel:'chrome'});
  const p=await browser.newPage({locale:'ru-RU',viewport:{width:1280,height:850},serviceWorkers:'block'});
  p.setDefaultTimeout(14000);
  await p.route('**/*',r=>r.request().url().startsWith(base+'/')&&r.request().method()==='GET'?r.continue():r.abort());
  p.on('pageerror',e=>console.error(e.message.slice(0,150)));
  await p.addInitScript(()=>Object.defineProperty(navigator,'clipboard',{value:{writeText:async s=>window.copied=s}}));
  await p.goto(base+'/index.html',{waitUntil:'domcontentloaded'});
  await p.waitForFunction(()=>window.ensureLocalDB&&window.__localDB);
  await p.evaluate(async()=>{
    const db=await window.ensureLocalDB();
    for(const [id,title,meta] of [['txt','Первая поездка',{bibliography:{author:'Бялик'}}],['yt','На вокзале',{source:{audio:{video:{videoId:'abcdefghijk',channelTitle:'Учебное ТВ'}}}}],['non','В городе',{}],['pub','Чужой корпус',{public_corpus:{slug:'demo'}}]]){
      await db.createText({id,text_key:'test-'+id,title,topic:id==='non'?'Транспорт':'Город',source_meta_json:JSON.stringify(meta)});
      await db.dbRun('INSERT INTO sentences(id,text_id,order_index,he_plain,ru) VALUES(?,?,?,?,?)',[id+'-s',id,0,'מה השעה','Не копировать']);
    }
  });
  const dialog=p.locator('#scStudy');
  for(const [video,width] of [[false,1280],[true,390]]){
    await p.setViewportSize({width,height:850});
    await p.goto(base+'/chatgpt/?lang=ru#examples',{waitUntil:'domcontentloaded'});
    await p.locator('#topics button').nth(video?7:5).click();
    await p.locator('#action').selectOption('retell');
    await p.locator('#try').click();
    await dialog.waitFor({timeout:30000});
    const items=dialog.locator('.study-results button');
    await items.first().waitFor();
    assert.equal(await items.count(),video?1:2);
    const input=dialog.locator('input');
    if(!video){
      await input.fill('Транспорт');
      assert.deepEqual(await items.locator('b').allTextContents(),['В городе']);
    }
    await input.fill(video?'Учебное ТВ':'Бялик');
    assert.equal(await items.count(),1);
    if(!video){
      await dialog.locator('.study-filters button').click();
      await dialog.getByText(/мало данных/).waitFor();
      await input.fill('');
      await p.evaluate(async()=>{
        const db=await window.ensureLocalDB(), core=window.LearningCompassCore;
        await db.dbRun("INSERT INTO word_status(lemma_key,status,updated_at) VALUES('p:1','known',datetime('now'))",[]);
        const gen=await window.TextKeyScan.generation(db);
        for(const [id,n] of [['txt',3],['non',1]]){
          const item=await db.getTextByIdLite(id);
          const desc=window.LocalTextFamiliarity.descriptor(item,core,gen);
          const ingredients={source_class:desc.source_class,source_key:desc.source_key,content_revision:desc.content_revision,schema_version:core.INGREDIENTS_SCHEMA,
            resolver_version:core.RESOLVER_VERSION,content_sha256:'a'.repeat(64),
            key_frequencies:[['p:1',n],['p:2',4-n]],unresolved_token_count:0,
            proper_name_token_count:0,total_token_count:4};
          await db.putLearningCompassIngredients({...desc,ingredients,content_sha256:ingredients.content_sha256});
        }
      });
      await dialog.locator('.study-filters button').click();
      await dialog.getByText(/Надёжная оценка/).waitFor();
      assert.match(await items.first().innerText(),/75%/);
      assert.match(await items.last().innerText(),/25%/);
    }
    await items.first().click();
    const source=dialog.locator('section textarea').first();
    await source.waitFor();
    assert.equal(await source.inputValue(),'מה השעה');
    assert.equal(await dialog.locator('section select').first().inputValue(),'retell');
    await dialog.locator('section button').click();
    const copied=await p.evaluate(()=>window.copied);
    assert.match(copied,/Перескажи/);
    assert.match(copied,/מה השעה/);
    assert.doesNotMatch(copied,/Не копировать|abcdefghijk/);
    assert.ok(await dialog.evaluate(n=>n.scrollWidth<=n.clientWidth+1));
    fs.mkdirSync(path.join(root,'.tmp'),{recursive:true});
    await dialog.screenshot({path:path.join(root,'.tmp','picker'+width+'.png')});
    console.log('PASS',width,video?'video':'text');
  }
}
main().catch(e=>{console.error(e);process.exitCode=1;}).finally(async()=>{await browser?.close();child?.kill();});
