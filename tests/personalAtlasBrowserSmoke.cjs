
'use strict';
// Synthetic fixture only. No production account, user files or private content.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { createServer } = require('node:http');
const { readFile } = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.LP_PLAYWRIGHT || 'playwright');
const { seedWordStatus, assertStatusPaint } = require('./atlasWordStatusBrowserHelper.cjs');
const { projectPersonalAtlas } = require('../assistant/personalAtlasProjection');
const id='pa-'+'1'.repeat(24), ref='12345678-abcd-abcd-abcd-0123456789ab';
const api='/api/me/assistant/atlases';
const base=api+'/'+id+'/';
const image='a'.repeat(64);
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCACgAHgDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3CiiitCAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooAKKKKACiiigAooooA/9k=','base64');
const v2=process.env.LP_ATLAS_V2==='1';
const Fixture = {
 schema:'linguistpro.personal-atlas.v1',
 source:{title:'Synthetic source',sha256:'0'.repeat(64),kind:'authored'},
 title:{he:'אטלס מדומה',ru:'Синтетический личный атлас'},
 terms:[{id:'family-peace',label:{he:'שלום בית',ru:'Семейный мир'},hits:['text-one']}],
 sections:[{
   id:'intro',title:{he:'מבוא',ru:'Вводный раздел'},
   pages:[{number:3,printed:'1',image_ref:ref,blocks:[
     {type:'text',id:'text-one',origin:'source',kind:'paragraph',he:'שלום בית',he_niqqud:'שָׁלוֹם בַּיִת',ru:'Мир в доме',translit:'shalom bayit',translit_ru:'шалом байит',glosses:['мир','дом'],mwe:[{from:0,to:1,gloss:'семейный мир'}]},
     {type:'table',id:'units',origin:'study',caption:{he:'טבלה',ru:'Таблица'},head:[{he:'ערך',ru:'Величина'}],rows:[[{he:'שבע',ru:'Семь'}]]},
     {type:'formula',id:'formula',origin:'study',expression:'A = 7',note:{he:'נוסחה',ru:'Формула'}},
     {type:'figure',id:'figure',origin:'source',caption:{he:'איור',ru:'Рисунок'},image_ref:ref},
     {type:'exercise',id:'task',origin:'study',prompt:{he:'כמה?',ru:'Сколько?'},solution:[{he:'שבע',ru:'Ответ: семь'}]}
   ]}]
 },{
   id:'section-two',title:{he:'פרק שני',ru:'Второй раздел'},
   pages:[{number:4,image_ref:ref,blocks:[
     {type:'text',id:'text-two',origin:'source',kind:'paragraph',he:'שלום',he_niqqud:'שָׁלוֹם',ru:'Приветствие',translit:'shalom',translit_ru:'шалом',glosses:['приветствие'],mwe:[]}
   ]}]
 }]
};
if(v2){
  Fixture.schema='linguistpro.personal-atlas.v2';Fixture.source.pages_total=4;
  Fixture.coverage=[
    {number:1,status:'omitted',reason:'handwritten',objects:[]},
    {number:2,status:'omitted',reason:'outside_scope',objects:[]},
    ...Fixture.sections.map(s=>s.pages[0]).map(page=>({number:page.number,status:'translated',
      objects:page.blocks.filter(b=>b.origin==='source').map(b=>({id:b.id,type:b.type,bbox:[40,40,9000,9000]}))}))
  ];
  const blocks=Fixture.sections[0].pages[0].blocks,table=blocks[1],fig=blocks[3];
  table.summary={head:[{he:'ערך',ru:'Величина'}],rows:[[{he:'שבע',ru:'Семь'}]]};
  table.profiles=[{row:0,image_ref:ref,alt:{he:'חתך',ru:'Профиль'}}];
  fig.placement='reference';fig.following_ref=table.id;fig.regions=[{id:'profile',bbox:[10,20,4000,4000],label:{he:'חתך',ru:'Профиль'},targets:['units']}];
}
const projection=projectPersonalAtlas(Fixture,id,()=>base+'images/'+image);
assert.equal(projection.ok,true,JSON.stringify(projection));
const fixtureSearch=require('../public/js/atlas-search').buildIndex([...projection.sections.values()],{});
fixtureSearch.atlas_id=id;
const reference=projection.sections.get('section-two');
reference.pages.push({page:5, image:base+'images/'+image, printed_page:'3', reference:true,
  title_he:'דף עזר',title_ru:'Справочный лист',page_layout:'semantic-v2',items:[],figures:[],examples:[],tables:[],sequence:[]});
reference.last=5;
projection.index.sections[1].last=5;
projection.index.source={title:'Synthetic source',kind:'authored'};

const root=path.resolve(__dirname,'../public');
const types={'.mjs':'text/javascript','.js':'text/javascript','.html':'text/html','.css':'text/css','.json':'application/json','.wasm':'application/wasm','.png':'image/png','.svg':'image/svg+xml','.webp':'image/webp'};
let denied=false, calls=[], imports=0, importCsrf=null, studioSession='original';
const server=createServer(async(req,res)=>{
  const url = new URL(req.url,'http://localhost');
  const name=url.pathname, owns=req.headers.cookie?.includes('fixture_owner=one');
  if(name==='/api/auth/me'){
    res.writeHead(owns?200:401,{'Content-Type':'application/json','Cache-Control':'no-store'});
    res.end(JSON.stringify(owns?{ok:true,user:{id:11,role:'member'},session:{id:studioSession},csrf:'synthetic-token'}:{ok:false}));return;
  }
  if(name===api+'/import' && req.method==='POST'){
    imports++; importCsrf=req.headers['x-lp-csrf'];
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    let body; try {body=JSON.parse(Buffer.concat(chunks));} catch (_) {}
    const valid=owns&&importCsrf==='synthetic-token'&&body?.package?.schema===Fixture.schema&&body?.images?.[ref]===jpeg.toString('base64');
    res.writeHead(valid?201:400,{'Content-Type':'application/json','Cache-Control':'no-store, private'});
    res.end(JSON.stringify(valid?{ok:true,status:'READY',id,url:'/library.html?personal_atlas='+id}:{ok:false,error:'ATLAS_IMAGES_MISSING'}));return;
  }

  if (name==='/'||name==='/library.html'||name==='/index.html') res.setHeader('Cache-Control','no-store');
  if(name===api||name.startsWith(base)){
    calls.push({name,owns:!!owns,cache:req.headers['cache-control']});
    res.setHeader('Cache-Control','no-store, private');
    if(!owns||denied){res.writeHead(!owns?401:404,{'Content-Type':'application/json'}).end('{"ok":false}');return;}
    if(name===base+'images/'+image){res.writeHead(200,{'Content-Type':'image/jpeg'}).end(jpeg);return;}
    const s=/sections\/([a-z0-9-]+)\.json$/.exec(name)?.[1];
    const data=name===api?{ok:true,atlases:[{id,title_ru:Fixture.title.ru,title_he:Fixture.title.he,counts:{sections:2,pages:2}}]}
      : name===base+'index.json'?projection.index:name===base+'search.json'?fixtureSearch:s?projection.sections.get(s):null;
    if(!data){res.writeHead(404).end();return;}
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify(data)); return;
  }
  const f=path.resolve(root,'.'+(name==='/'?'/index.html':name));
  if(!f.startsWith(root+path.sep)){res.writeHead(404).end();return;}
  try { res.writeHead(200,{'Content-Type':types[path.extname(f)]||'application/octet-stream'}).end(await readFile(f)); }
  catch (_) { if(!res.headersSent)res.writeHead(404);res.end(); }
});
(async()=>{
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  const origin='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch({headless:true,...(process.env.LP_BROWSER_EXECUTABLE?{executablePath:process.env.LP_BROWSER_EXECUTABLE}:{})});
  try {
    for (const width of [1440,390]) {
      const ctx=await browser.newContext({viewport:{width,height:820},locale:'ru-RU',serviceWorkers:'block'});
      await ctx.addCookies([{name:'fixture_owner',value:'one',url:origin}]);
      await ctx.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
      const p=await ctx.newPage(); const errors=[], sent=[], outbound=[];
      p.on('request',r=>{
        if(r.method()!=='GET') sent.push(r.method()+' '+new URL(r.url()).pathname);
        if(!r.url().startsWith(origin+'/')) outbound.push(r.url());
      });
      p.on('pageerror',e=>errors.push(e.message)); calls=[];
      await p.addInitScript(() => { window.print=() => {
        const print = document.querySelector('.atlas-print-root');
        window.__printCheck={text:print?.textContent,tables:print?.querySelectorAll('table').length,
          allImagesReady:!!print?.querySelector('img')&&Array.from(print.querySelectorAll('img')).every(img=>img.complete&&img.naturalWidth>0)};
        window.dispatchEvent(new Event('afterprint'));
      }; });
      await p.goto(origin+'/library.html?personal_atlas='+id,{waitUntil:'domcontentloaded'});
      await p.getByText(Fixture.title.ru,{exact:false}).first().waitFor({timeout:25000});
      assert.equal(calls.filter(c=>c.name.includes('/sections/')).length,0);
      if(v2){
        await p.locator('.atlas-source-coverage summary').click();
        await p.locator('.atlas-source-coverage').getByText(/1: Не включено.*Рукописный/).waitFor();
        await p.getByLabel('Лист исходника',{exact:true}).fill('1');
        await p.locator('.atlas-jump button').click();
        await p.locator('#atlasHomeJumpStatus').getByText(/Такой страницы/).waitFor();
      }
      await p.getByText('Вводный раздел',{exact:false}).first().click();
      await p.locator('.atlas-page[data-page="3"]').waitFor();
      await p.locator('.private-atlas-page-note').filter({hasText:'Печатная страница 1'}).waitFor();
      await p.locator('summary').filter({hasText:'Термины раздела (1)'}).click();
      await p.locator('dd').getByText('Семейный мир',{exact:false}).waitFor();
      await p.locator('.private-atlas-term-link').click();
      await p.locator('.atlas-view-btn').click();
      await p.locator('[data-private-gloss]').check();
      await p.locator('.atlas-row[data-ref="text-one"]').scrollIntoViewIfNeeded();
      await p.locator('[data-atlas-reading-gloss="семейный мир"]').first().waitFor();
      const personalWord = p.locator('.atlas-row[data-ref="text-one"] [data-col="niqqud"] .rm-w').first();
      await personalWord.waitFor({timeout:15000});
      const mark = await seedWordStatus(personalWord);
      const privateColours = p.locator('[data-atlas-colours]');
      const personalGloss = await personalWord.getAttribute('data-atlas-reading-gloss');
      await assertStatusPaint(personalWord, false, personalGloss);
      await privateColours.check();
      await assertStatusPaint(personalWord, true, personalGloss);
      await privateColours.uncheck();
      await assertStatusPaint(personalWord, false, personalGloss);
      assert.equal(await p.evaluate(async key => (await window.__localDB.getKnownWordStates())[key], mark.key), 'known');
      await p.locator('[data-atlas-reading-gloss="семейный мир"]').first().waitFor();
      await p.locator('.atlas-view-btn').click();
      await p.locator('.atlas-semantic-content table').first().waitFor();
      if(v2){
        const tab=p.locator('[data-ref="units"]');
        assert.match(await p.locator('[data-ref="units:summary"]').innerText(),/кратко/);
        assert.equal(await tab.locator('img').count(),1);
        const fig=p.locator('details[data-ref="figure"]');
        assert.equal(await fig.evaluate(x=>x.open),false);
        assert.equal(await tab.evaluate(el=>!!(el.compareDocumentPosition(document.querySelector('details[data-ref="figure"]'))&4)),true);
        await fig.locator('summary').click();
        const labelWord=fig.locator('.atlas-regions .rm-w').first();
        await labelWord.click();
        assert.equal(await fig.locator('.atlas-rg.atlas-hl').count(),1);
        assert.equal(await p.locator('.rm-sheet.rm-open').count(),0,'first tap only highlights the authored zone');
        await labelWord.click();
        await p.locator('.rm-sheet.rm-open .rm-head .rm-word').waitFor({timeout:15000});
        await p.keyboard.press('Escape');
        await fig.locator('summary').click();
      }
      await p.getByText('A = 7',{exact:true}).waitFor();
      assert.equal(await p.locator('.atlas-semantic-answer').first().evaluate(x=>x.open),false);
      await p.locator('.atlas-semantic-answer summary').first().click();
      await p.getByText('Ответ: семь',{exact:true}).waitFor();
      const heWord = p.locator('.atlas-row[data-ref="text-one"] [data-col="he"] .rm-w').first();
      await heWord.click();
      const card = p.locator('.rm-sheet.rm-open');
      await card.locator('.rm-ai-gloss').getByText('мир',{exact:true}).waitFor();
      await card.getByText(/семейный мир/).last().waitFor();
      assert.equal(await card.locator('[data-rm-ai-edit]').count(),0);
      assert.equal(await card.locator('[data-rm-refine]').count(),0);
      assert.equal(await p.locator('dialog.private-atlas-word').count(),0);
      await p.keyboard.press('Escape');
      assert.equal(await card.count(),0);
      assert.equal(await heWord.evaluate(w=>w===document.activeElement),true);
      const pointedWord = p.locator('.atlas-row[data-ref="text-one"] [data-col="niqqud"] .rm-w').last();
      await pointedWord.focus();
      await p.keyboard.press('Enter');
      await card.locator('.rm-ai-gloss').getByText('дом',{exact:true}).waitFor();
      await p.keyboard.press('Escape');
      await p.locator('.atlas-thumb').first().click();
      await p.locator('.atlas-overlay img').waitFor();
      assert.equal(await p.locator('.atlas-overlay img').evaluate(x=>x.complete&&x.naturalWidth>0),true);
      await p.keyboard.press('Escape');
      assert.equal(await p.locator('.atlas-overlay').count(),0);
      await p.locator('.atlas-print-btn').click();
      await p.waitForFunction(() => window.__printCheck?.allImagesReady);
      const print=await p.evaluate(()=>window.__printCheck);
      assert.ok(print.tables>=1); assert.match(print.text,/Ответ: семь/); assert.match(print.text,/Мир в доме/);
      assert.equal(calls.filter(c=>/section-two/.test(c.name)).length,0);
      assert.equal(calls.filter(c=>/audio/.test(c.name)).length,0);
      const horizontal=await p.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
      assert.ok(horizontal<4,'horizontal overflow: '+horizontal+' @ '+width);
      await p.locator('.atlas-nav-next').click();
      await p.getByText('Приветствие',{exact:true}).waitFor();
      await p.locator('.atlas-row[data-ref="text-two"] [data-col="he"] .rm-w').first().click();
      await card.locator('.rm-ai-gloss').getByText('приветствие',{exact:true}).waitFor();
      assert.equal(await card.getByText('семейный мир',{exact:true}).count(),0);
      await p.keyboard.press('Escape');
      await p.getByText('Справочная страница: доступен оригинал, без перевода.',{exact:true}).waitFor();
      assert.equal(await p.locator('[data-page="5"] .atlas-reference-source img').count(),1);
      await p.locator('.atlas-print-btn').click();
      await p.waitForFunction(() => window.__printCheck?.text?.includes('Справочный лист'));
      assert.equal((await p.evaluate(()=>window.__printCheck)).allImagesReady,true);
      await p.locator('.atlas-search').fill('Мир в доме');
      await p.locator('.atlas-search').press('Enter');
      await p.locator('[data-search-result="text-one"]').click();
      await p.getByText('Мир в доме',{exact:true}).waitFor();
      assert.deepEqual(errors,[]);
      assert.deepEqual(sent,[]);
      assert.deepEqual(outbound,[]);
      denied=true;
      await p.evaluate(()=>{Object.defineProperty(document,'visibilityState',{value:'visible',configurable:true});document.dispatchEvent(new Event('visibilitychange'));});
      await p.getByText('Атлас недоступен для этого аккаунта.',{exact:false}).waitFor({timeout:6000}).catch(async e=>{console.error({calls,errors,url:p.url(), live:await p.evaluate(()=>document.querySelector('#roomContent')?.innerText.slice(0,360))});throw e;});
      assert.equal(await p.getByText('Приветствие',{exact:true}).count(),0);
      assert.equal(await p.locator('.atlas-overlay,.atlas-print-root').count(),0);
      denied=false;
      await ctx.close();
      console.log('personal-room',width,'OK');
    }
    const p=await browser.newPage({locale:'ru-RU',serviceWorkers:'block'});
    await p.goto(origin+'/library.html?personal_atlas='+id,{waitUntil:'domcontentloaded'});
    await p.getByText('Войдите в аккаунт',{exact:false}).first().waitFor();
    assert.equal(await p.getByText(Fixture.title.ru,{exact:false}).count(),0);
    await p.close();
    console.log('guest denied OK');
    const ctx=await browser.newContext({viewport:{width:390,height:820},locale:'ru-RU',serviceWorkers:'block'});
    await ctx.addCookies([{name:'fixture_owner',value:'one',url:origin}]);
    await ctx.route('**/*',route=>route.request().url().startsWith(origin)?route.continue():route.abort());
    const st=await ctx.newPage();
    await st.addInitScript(() => localStorage.setItem('v3OnboardingSeenV1','1'));
    await st.goto(origin+'/index.html?studio=materials',{waitUntil:'domcontentloaded'});
    await st.waitForFunction(() => !!window.StudioMorph && !!window.ReaderMorph && !!window.LocalTranslit);
    await st.evaluate(() => {
      window.StudioMorph.attachOnce();
      void window.ReaderMorph.openWordCard('לצלם', 'לְצַלֵּם');
    });
    const studioHead = st.locator('.rm-sheet.rm-open .rm-head-form');
    await studioHead.locator('.rm-head-translit').getByText('letsalem',{exact:true}).waitFor({timeout:15000});
    assert.equal((await studioHead.locator('.rm-word').innerText()).normalize('NFC'),'לְצַלֵּם'.normalize('NFC'));
    assert.equal(await studioHead.evaluate(el => el.firstElementChild.matches('.rm-head-translit')),true);
    await st.keyboard.press('Escape');
    const link=st.locator('#v3PersonalAtlases a');
    await link.waitFor({timeout:35000});
    assert.equal(await link.getAttribute('href'),'/library.html?personal_atlas='+id);

    const input=st.locator('#v3PersonalAtlasFile'), confirm=st.locator('#v3PersonalAtlasSave');
    await input.setInputFiles({name:'broken.atlas.json',mimeType:'application/json',buffer:Buffer.from('{')});
    await st.getByText('Нужен подготовленный пакет',{exact:false}).waitFor();
    assert.equal(imports,0); assert.equal(await confirm.isVisible(),false);
    const prepared=images=>({name:'synthetic.atlas.json',mimeType:'application/json',
      buffer:Buffer.from(JSON.stringify({package:Fixture,images}))});
    await input.setInputFiles(prepared({}));
    await confirm.waitFor(); assert.equal(imports,0);
    await confirm.click(); await st.getByText('Пакет не принят.',{exact:false}).waitFor();
    assert.equal(imports,1); assert.equal(importCsrf,'synthetic-token');
    await input.setInputFiles(prepared({[ref]:jpeg.toString('base64')}));
    await confirm.waitFor(); assert.equal(imports,1);
    studioSession='changed'; await confirm.click();
    await st.getByText('Сеанс изменился.',{exact:false}).waitFor(); assert.equal(imports,1);
    await input.setInputFiles(prepared({[ref]:jpeg.toString('base64')}));
    await confirm.waitFor(); await confirm.click();
    const ready=st.locator('#v3PersonalAtlasImportStatus a');
    await ready.waitFor(); assert.equal(await ready.getAttribute('href'),'/library.html?personal_atlas='+id);
    assert.equal(imports,2);
    console.log('Studio owner preview, invalid files, server denial, changed session, CSRF and explicit commit OK');
    await link.click();
    await st.getByText(Fixture.title.ru,{exact:false}).first().waitFor();
    await ctx.close();
    console.log('Studio catalogue links to correct private atlas OK');
  } finally { await browser.close();server.close(); }
})().catch(e=>{console.error(e);server.close();process.exitCode=1;});
