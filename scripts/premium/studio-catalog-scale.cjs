// Serve the actual Studio against a disposable OPFS origin. No accounts or external services.
const { chromium, webkit } = require('playwright');
const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const out = path.resolve('.tmp/studio-catalog');
fs.mkdirSync(out,{recursive:true});
async function seedCatalog() {
    await window.__localDBInitPromise;
    const db=window.__localDB;
    if ((await db.dbQuery('SELECT id FROM texts LIMIT 1')).length) return;
    await db.execRaw('BEGIN IMMEDIATE');
    try {
      for(let i=0;i<10000;i+=500){
        await db.dbRun(`WITH RECURSIVE n(x) AS (VALUES(?) UNION ALL SELECT x+1 FROM n WHERE x<?)
          INSERT INTO texts(id,text_key,title,source_text,source,tags_json,source_meta_json,created_at,updated_at,last_opened_at)
          SELECT printf('cat-%05d',x),printf('catalog:%d',x),
            CASE x WHEN 1 THEN 'Окно во двор' WHEN 9001 THEN 'Тихая улица' ELSE (CASE x%7 WHEN 0 THEN 'Дорога через сад' WHEN 1 THEN 'До первой электрички' WHEN 2 THEN 'מכתב מן העיר' WHEN 3 THEN 'Письмо из Хайфы' WHEN 4 THEN 'Последний паром' WHEN 5 THEN 'ליד הים' ELSE 'Открытая дверь' END) || ' / ' || x END,
            'שלום עולם','Синтетический журнал','["fixture"]',
            json_object('bibliography',json_object('author',CASE WHEN x=1 THEN 'Лея Шахар' ELSE 'דנה לב' END,
                'publication','Нахон','issue',CASE WHEN x<=40 THEN 12 ELSE 1+(x%80) END,'position',x,'pages','4–8','genre','Рассказ'),
              'intake',json_object('batch',CASE WHEN x<=40 THEN 'Декабрьская поставка' ELSE printf('Поставка %03d',1+(x-41)/20) END)),
            '2026-11-10T12:00:00Z',CASE WHEN x=1 THEN '2020-01-01' ELSE '2026-11-10T12:00:00Z' END,CASE WHEN x=9001 THEN '2026-12-12T14:00:00Z' END FROM n`,[i+1,i+500]);
      }
      await db.dbRun("UPDATE texts SET source='Нахон, выпуск 12, Лея Шахар', source_meta_json=json_object('intake',json_object('batch','Декабрьская поставка')) WHERE id='cat-00001'");
      await db.dbRun(`WITH lines(n,he,ru) AS (VALUES
        (0,'הרחוב היה שקט.','Улица была тихой.'),(1,'החלון היה פתוח.','Окно было открыто.'),
        (2,'היא פתחה את הספר.','Она открыла книгу.'),(3,'הוא קרא בקול.','Он читал вслух.'))
        INSERT INTO sentences(id,text_id,order_index,he_plain,ru,created_at)
        SELECT t.id || '-' || lines.n,t.id,lines.n,he,ru,'2026-11-10'
        FROM texts t CROSS JOIN lines WHERE t.id LIKE 'cat-%'`);
      await db.dbRun("INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES('cat-09001',2,'2026-12-12')");
      await db.execRaw('COMMIT');
    } catch (error) { await db.execRaw('ROLLBACK'); throw error; }
}
async function run(engine,base,label,options) {
  const browser=await engine.launch();
  try {
    const ctx=await browser.newContext({...options,serviceWorkers:'block'});
    await ctx.route(/^https:\/\//,r=>r.abort());
    const page=await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>console.error(label,e.message));
    await page.goto(base);
    await page.evaluate(seedCatalog);
    await page.evaluate(()=>{
      for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();
    });
    if (!await page.locator('#btnLibrary').isVisible()) await page.locator('#classicSecondaryNav > summary').click();
    const openStart = Date.now();
    await page.locator('#btnLibrary').click();
    const list=page.locator('#v3LibraryList');
    const row=list.locator('.sc-record');
    await row.first().waitFor();
    const openMs = Date.now()-openStart;
    assert.equal(await row.count(),24);
    assert.match(await page.locator('#scRange').innerText(),/10\D?000/);
    const search=page.locator('#v3LibrarySearch');
    const t=Date.now();
    await search.fill('Шахар Нахон 12');
    await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1);
    assert.equal(await row.locator('.sc-title').innerText(),'Окно во двор');
    const searchMs=Date.now()-t;
    await row.locator('.sc-title').click();
    await page.waitForFunction(()=>document.querySelector('#v3LibraryModal').classList.contains('hidden')&&document.querySelectorAll('#proTable tbody tr').length>=4);
    await page.evaluate(()=>v3LibraryOpen());
    await search.fill('');
    await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===24);
    // Reading a result may become the newest session. Set the fixture's last visit
    // explicitly so resume proves the saved row as well as the target lesson.
    await page.evaluate(async()=>{
      await window.__localDB.dbRun("UPDATE texts SET last_opened_at='2099-12-12' WHERE id='cat-09001'");
      await v3LibraryRefresh();
    });
    await page.locator('#scResume button').click();
    await page.waitForFunction(()=>document.querySelector('#v3LibraryModal').classList.contains('hidden') &&
      document.querySelector('#proTable tbody tr.row-selected')?.dataset.rowIdx==='2');
    const state=await page.evaluate(()=>({row:document.querySelector('#proTable tbody tr.row-selected').dataset.rowIdx,
      id:v3ActiveTextId}));
    assert.equal(state.id,'cat-09001');
    await page.evaluate(()=>v3LibraryOpen());
    await page.locator('#scViews [data-view=inbox]').click();
    await page.locator('.sc-groups button').filter({hasText:'Декабрьская поставка'}).click();
    await page.locator('.sc-tag input').first().fill('Читать зимой');
    await page.locator('.sc-tag summary').click();
    await page.locator('.sc-tag input').nth(1).fill('Нахон');
    await page.locator('.sc-tag input').nth(2).fill('12');
    await page.locator('.sc-tag button[type=submit]').click();
    await page.waitForFunction(()=>document.querySelector('.sc-tag [role=status]')?.textContent.includes('40 из 40'));
    await page.locator('#scViews [data-view=collections]').click();
    await page.locator('.sc-groups button').filter({hasText:'Читать зимой'}).click();
    if (label==='desktop') {
      const download = page.waitForEvent('download');
      await page.locator('#scGroup button').filter({hasText:'Экспорт группы'}).click();
      const data = JSON.parse(fs.readFileSync(await (await download).path(),'utf8'));
      assert.equal(data.texts.length,40);
      assert.ok(data.texts.every(t=>String(t.source_meta.bibliography.issue)==='12'));
      assert.ok(data.texts.every(t=>t.source_meta.collections.includes('Читать зимой')));
      assert.equal(data.texts.find(t=>t.text_id==='cat-00001').rows.length,4);
    }
    await page.locator('#scPager button').last().click();
    assert.match(await page.locator('#scRange').innerText(),/25–40/);
    assert.equal(await row.count(),16);
    await page.locator('#scViews [data-view=all]').click();
    const overflow=await page.locator('#v3LibraryModal .v3-modal-body').evaluate(e=>e.scrollWidth-e.clientWidth);
    assert.ok(overflow<=1,'horizontal overflow '+overflow);
    await page.screenshot({path:path.join(out,label+'.png')});
    await page.locator('.sc-tools summary').click();
    assert.ok(await page.locator('.sc-tools [onclick="v3LibraryExport()"]').isVisible());
    assert.ok(await page.locator('.sc-tools [onclick*="cardrequest"]').isVisible());
    if (label==='desktop' && process.argv.includes('--full-export')) {
      await page.evaluate(()=>window.__localDB.dbRun(
        "INSERT INTO texts(id,text_key,title,source_text,created_at,updated_at) VALUES('scale-extra','scale:extra','Хвост каталога','','2000-01-01','2000-01-01')"));
      const pending=page.waitForEvent('download',{timeout:300000});
      await page.locator('.sc-tools [onclick="v3LibraryExport()"]').click();
      const backup=JSON.parse(fs.readFileSync(await (await pending).path(),'utf8'));
      assert.equal(backup.texts.length,10001);
      assert.ok(backup.texts.some(t=>t.text_id==='scale-extra'));
      console.log('Full JSON download: 10001 materials');
    }
    await page.locator('.sc-tools [onclick*="cardrequest"]').click();
    await page.locator('#v3FeedbackModal').waitFor();
    if (label==='iphone') {
      await page.evaluate(()=>{v3FeedbackClose();document.querySelector('.sc-tools').open=false;window.appSetLocale('he');v3LibraryApplyFilter();});
      await page.waitForFunction(()=>document.querySelector('#scViews [data-view=issues]').textContent==='גיליונות' && document.documentElement.dir==='rtl');
      const rtlOverflow=await page.locator('#v3LibraryModal .v3-modal-body').evaluate(e=>e.scrollWidth-e.clientWidth);
      assert.ok(rtlOverflow<=1);
    }
    console.log(JSON.stringify({label,openMs,searchMs,overflow,resume:state}));
  } finally {await browser.close();}
}
(async()=>{
 const app=express();
 app.use((q,r,next)=>{
   r.set('Cross-Origin-Opener-Policy','same-origin');
   if (q.path !== '/study-studio.html') r.set('Cross-Origin-Embedder-Policy','require-corp');
   next();
 });
 app.get('/study-studio.html',(q,r)=>r.sendFile(path.resolve('public/index.html')));
 app.use(express.static(path.resolve('public')));
 if (process.argv.includes('--preview')) {
   // This route exists only on the loopback fixture server.
   app.get('/demo',(req,res)=>{
     const script = `<script>addEventListener('load',async()=>{await (${seedCatalog.toString()})();for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();v3LibraryOpen();});</script>`;
     res.type('html').send(fs.readFileSync('public/index.html','utf8').replace('</body>',script+'</body>'));
   });
   const preview=app.listen(Number(process.env.STUDIO_CATALOG_PORT || 3397),'127.0.0.1',()=>console.log('http://127.0.0.1:'+preview.address().port+'/demo'));
   return;
 }
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 try{
 const base='http://127.0.0.1:'+server.address().port;
 await run(chromium,base,'desktop',{viewport:{width:1440,height:900}});
 await run(chromium,base,'android',{viewport:{width:380,height:820},isMobile:true,hasTouch:true});
 await run(webkit,base,'iphone',{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 }finally{server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
