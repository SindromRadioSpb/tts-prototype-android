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
            CASE x WHEN 1 THEN 'Окно во двор' WHEN 9001 THEN 'Тихая улица' ELSE CASE x%11
              WHEN 0 THEN 'Дорога через сад' WHEN 1 THEN 'До первой электрички' WHEN 2 THEN 'מכתב מן העיר'
              WHEN 3 THEN 'Письмо из Хайфы' WHEN 4 THEN 'Последний паром' WHEN 5 THEN 'ליד הים'
              WHEN 6 THEN 'Сторож маяка' WHEN 7 THEN 'Записка на полях' WHEN 8 THEN 'Дом напротив'
              WHEN 9 THEN 'החלון הפתוח' ELSE 'Три письма' END ||
              CASE WHEN x%11 IN(2,5,9) THEN CASE (x/11)%5 WHEN 1 THEN ' בסתיו' WHEN 2 THEN ' לפני עלות השחר' ELSE '' END
              ELSE CASE (x/11)%5 WHEN 1 THEN ' в ноябре' WHEN 2 THEN ' на рассвете' WHEN 3 THEN ' после дождя' ELSE '' END END END,
            'שלום עולם','Синтетический журнал','["fixture"]',
            json_object('bibliography',json_object('author',CASE WHEN x=1 THEN 'Лея Шахар' ELSE CASE (x/3)%7 WHEN 0 THEN 'דנה לב' WHEN 1 THEN 'Мира Кедем' WHEN 2 THEN 'Илан Сегев' WHEN 3 THEN 'נועם גפן' WHEN 4 THEN 'Эстер Бар' WHEN 5 THEN 'Тамар Эрез' ELSE 'רות שחר' END END,
                'publication','Нахон','issue',CASE WHEN x<=40 THEN 12 ELSE 1+(x%80) END,'position',x,'pages',printf('%d–%d',4+(x%40)*5,8+(x%40)*5),'genre','Рассказ'),
              'intake',json_object('batch',CASE WHEN x<=40 THEN 'Декабрьская поставка' ELSE printf('Поставка %03d',1+(x-41)/20) END)),
            strftime('%Y-%m-%dT%H:%M:%SZ',CASE WHEN x<=40 THEN '2026-12-10' ELSE '2026-11-10' END,printf('+%d minutes',x)),
            CASE WHEN x=1 THEN '2020-01-01' ELSE strftime('%Y-%m-%dT%H:%M:%SZ',CASE WHEN x<=40 THEN '2026-12-10' ELSE '2026-11-10' END,printf('+%d minutes',x)) END,CASE WHEN x=9001 THEN '2026-12-12T14:00:00Z' END FROM n`,[i+1,i+500]);
      }
      await db.dbRun("UPDATE texts SET source='Нахон, выпуск 12, Лея Шахар', source_meta_json=json_object('intake',json_object('batch','Декабрьская поставка')) WHERE id='cat-00001'");
      await db.dbRun(`WITH lines(v,n,he,ru) AS (VALUES
        (0,0,'הרחוב היה שקט.','Улица была тихой.'),(0,1,'החלון היה פתוח.','Окно было открыто.'),
        (0,2,'היא פתחה את הספר.','Она открыла книгу.'),(0,3,'הוא קרא בקול.','Он читал вслух.'),
        (1,0,'הרוח באה מן הים.','Ветер дул с моря.'),(1,1,'על הספסל חיכה מכתב.','На скамейке ждало письмо.'),
        (1,2,'היא זיהתה את כתב היד.','Она узнала почерк.'),(1,3,'הגשם כבר פסק.','Дождь уже кончился.'),
        (2,0,'הרכבת יצאה בחמש.','Поезд отправился в пять.'),(2,1,'בתחנה נשאר ילד אחד.','На станции остался один мальчик.'),
        (2,2,'בידו היה מפתח קטן.','В руке он держал маленький ключ.'),(2,3,'השעון מעליו עמד.','Часы над ним остановились.'))
        INSERT INTO sentences(id,text_id,order_index,he_plain,ru,created_at)
        SELECT t.id || '-' || lines.n,t.id,lines.n,he,ru,'2026-11-10'
        FROM texts t JOIN lines ON lines.v=CASE WHEN t.id='cat-09001' THEN 0 ELSE CAST(substr(t.id,5) AS INTEGER)%3 END WHERE t.id LIKE 'cat-%'`);
      await db.dbRun("INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES('cat-09001',2,'2026-12-12')");
      await db.execRaw('COMMIT');
    } catch (error) { await db.execRaw('ROLLBACK'); throw error; }
}
async function exerciseDesk(page,label) {
  const search = page.locator('#v3LibrarySearch');
  const proof = page.locator('#scProof');
  const first = page.locator('.sc-record').first();
  const state = () => page.evaluate(()=>window.__localDB.dbQuery(
    "SELECT t.last_opened_at,tp.last_row_idx FROM texts t LEFT JOIN text_progress tp ON tp.text_id=t.id WHERE t.id='cat-00001'"));
  const before = await state();
  await page.locator('#scSaveSearch').click();
  await page.locator('#scSaved .sc-saved-line').waitFor();
  await first.locator('.sc-peek').click();
  await proof.locator('.sc-excerpt [lang=he]').first().waitFor();
  await proof.getByRole('button',{name:'В очередь чтения',exact:true}).click();
  await proof.getByRole('button',{name:'Убрать из очереди'}).waitFor();
  await proof.getByRole('button',{name:'Выбрать для сверки'}).click();
  await search.fill('Тихая улица');
  await page.waitForFunction(()=>document.querySelector('.sc-title')?.textContent==='Тихая улица');
  await first.locator('.sc-peek').click();
  assert.equal(await proof.locator('.sc-sheet').count(),2);
  assert.ok(await proof.locator('.sc-difference').count()>0);
  await proof.locator('.sc-sheet').nth(1).locator('.sc-excerpt [lang=he]').first().waitFor();
  assert.ok(await proof.evaluate(e=>e.scrollWidth-e.clientWidth)<=1);
  await page.screenshot({path:path.join(out,label+'-compare.png')});
  await proof.getByRole('button',{name:'В очередь чтения',exact:true}).click();
  await proof.getByRole('button',{name:'Читать первым'}).click();
  await page.waitForFunction(()=>!Array.from(document.querySelectorAll('#scProof button')).some(b=>b.textContent==='Читать первым'));
  await proof.getByRole('button',{name:'Отменить сверку'}).click();
  assert.deepEqual(await state(),before);
  await search.fill('');
  await page.locator('#scViews [data-view=queue]').click();
  await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===2);
  assert.equal(await first.locator('.sc-title').innerText(),'Тихая улица');
  await page.reload();
  await page.evaluate(async()=>{
    await window.__localDBInitPromise;
    for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();
    v3LibraryOpen();
  });
  await page.waitForFunction(()=>document.querySelector('#scQueueCount').textContent==='2');
  await page.locator('#scSaved summary').evaluate(n=>n.parentElement.open=true);
  await page.locator('#scSaved .sc-saved-line button').first().click();
  await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1 && document.querySelector('.sc-title').textContent==='Окно во двор');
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
    const density=page.locator('#scDensity');
    const card=list.locator('.v3-lib-card').first();
    const roomy=await card.evaluate(e=>e.offsetHeight);
    await density.click();
    assert.ok(await card.evaluate(e=>e.offsetHeight)<roomy,'compact rows occupy less space');
    await density.click();
    await page.locator('#scFacet').selectOption('started');
    await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1 && document.querySelector('.sc-title').textContent==='Тихая улица');
    await page.locator('#scFacet').selectOption('all');
    await row.nth(23).waitFor();
    const t=Date.now();
    await search.fill('Шахар Нахон 12');
    await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1);
    assert.equal(await row.locator('.sc-title').innerText(),'Окно во двор');
    const searchMs=Date.now()-t;
    await exerciseDesk(page,label);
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
    await page.locator('#scGroup').getByRole('button',{name:'В очередь (40)',exact:true}).click();
    await page.waitForFunction(()=>document.querySelector('#scQueueCount').textContent==='41');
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
