// Serve the actual Studio against a disposable OPFS origin. No accounts or external services.
const { chromium, webkit } = require('playwright');
const express = require('express');
const path = require('node:path');
const fs = require('node:fs');
const assert = require('node:assert/strict');
const out = path.resolve('.tmp/studio-catalog');
fs.mkdirSync(out,{recursive:true});
async function seedCatalog(tiny = false) {
    await window.__localDBInitPromise;
    const db=window.__localDB;
    if ((await db.dbQuery('SELECT id FROM texts LIMIT 1')).length) return;
    await db.execRaw('BEGIN IMMEDIATE');
    try {
      for(let i=0;i<(tiny ? 1 : 10000);i+=500){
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
            CASE WHEN x=1 THEN '2020-01-01' ELSE strftime('%Y-%m-%dT%H:%M:%SZ',CASE WHEN x<=40 THEN '2026-12-10' ELSE '2026-11-10' END,printf('+%d minutes',x)) END,CASE WHEN x=9001 THEN '2026-12-12T14:00:00Z' END FROM n`,[i+1,i+(tiny ? 1 : 500)]);
      }
      await db.dbRun("UPDATE texts SET source='Нахон, выпуск 12, Лея Шахар', source_meta_json=json_object('intake',json_object('batch','Декабрьская поставка')) WHERE id='cat-00001'");
      // Only synthetic rows in this disposable origin. Keep an unfiled intake,
      // a legacy single-topic record, and deep branches with repeated leaf names.
      await db.dbRun(`WITH numbered AS (SELECT id,cast(substr(id,5) AS INTEGER) AS n FROM texts WHERE id LIKE 'cat-%')
        UPDATE texts AS t SET source_meta_json=json_set(t.source_meta_json,'$.catalog_path',
          json(CASE n%6 WHEN 0 THEN json_array('Промышленность и инженерия','Хайфа — карты и инженерные проекты','Порт и железная дорога')
            WHEN 1 THEN json_array('Литература','Короткая проза',printf('Выпуск %03d',n%181))
            WHEN 2 THEN json_array('История городов','Хайфа','Архивные карты')
            WHEN 3 THEN json_array('Язык и общество','Периодика',printf('Выпуск %03d',n%181))
            WHEN 4 THEN json_array('Промышленность и инженерия','Водоснабжение')
            ELSE json_array('Литература','Эссе') END))
          FROM numbered WHERE numbered.id=t.id AND n>40 AND n%31<>0`);
      await db.dbRun(`UPDATE texts SET title='1994 · Учебный пример о картах Шумахера',source='Демонстрационная карточка',
        source_meta_json=json_set(source_meta_json,'$.bibliography',json_object('year',1994,'genre','Картографический материал',
          'title_he','גוטליב שומאכר – מפות ותכניות לפיתוח חיפה בשלהי המאה הי״ט'),'$.catalog_path',json_array('Промышленность и инженерия','Хайфа — карты и инженерные проекты'))
        WHERE id='cat-00049'`);
      await db.dbRun("UPDATE texts SET topic='Архив / редкие издания' WHERE id='cat-00002'");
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
      await db.dbRun(`UPDATE sentences SET he_plain=CASE order_index WHEN 0 THEN 'על השולחן פרושה מפה של חיפה.'
        WHEN 1 THEN 'הקו הכחול מסמן את החוף.' WHEN 2 THEN 'נשווה בין שתי התכניות.' ELSE 'איפה עברה הדרך הישנה?' END,
        ru=CASE order_index WHEN 0 THEN 'На столе разложена карта Хайфы.' WHEN 1 THEN 'Синяя линия обозначает берег.'
        WHEN 2 THEN 'Сравним два плана.' ELSE 'Где проходила старая дорога?' END WHERE text_id='cat-00049'`);
      if (!tiny) await db.dbRun("INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES('cat-09001',2,'2026-12-12')");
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
  assert.equal(new URL(page.url()).searchParams.get('studio'),'materials');
  await page.reload();
  await page.locator('#v3LibraryModal').waitFor({state:'visible'});
  await page.evaluate(()=>{
    for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();
  });
  await page.waitForFunction(()=>document.querySelector('#scQueueCount').textContent==='2');
  await page.locator('#scSaved summary').evaluate(n=>n.parentElement.open=true);
  await page.locator('#scSaved .sc-saved-line button').first().click();
  await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1 && document.querySelector('.sc-title').textContent==='Окно во двор');
  const afterRefresh = await page.evaluate(async()=>{
    const before = v3StudioCatalogSnapshot;
    const start=performance.now();
    await v3LibraryRefresh();
    return { reused:before !== null && before === v3StudioCatalogSnapshot, ms:Math.round(performance.now()-start) };
  });
  assert.equal(afterRefresh.reused,true,'unchanged catalog reuses its existing index');
  console.log(JSON.stringify({label,warmRefreshMs:afterRefresh.ms}));
}
async function checkPortableCatalog(page, bundle) {
  const context=await page.context().browser().newContext({serviceWorkers:'block'});
  try {
    await context.route(/^https:\/\//,r=>r.abort());
    const fresh=await context.newPage();
    await fresh.goto(page.url());
    const result=await fresh.evaluate(async library=>{
      await window.__localDBInitPromise;
      const db=window.__localDB;
      const original=library.texts[0].source_meta.catalog_path;
      const empty=[...original,'Пустой подраздел'];
      const sibling=['Другой раздел',original.at(-1)];
      const imported=await db.importBundle({...library,topic_sections:[empty,sibling]},{userRestore:true});
      const text=library.texts[0], originalRoot=original[0];
      const get=async()=>(await db.dbQuery('SELECT id,json_extract(source_meta_json,\'$.catalog_path\') p FROM texts WHERE text_key=?',[text.text_key]))[0];
      const added=await get();
      const target=['Другой раздел','Инженерия'];
      // Archiving makes a material ineligible for bulk assignment. Moving its actual
      // section must still preserve its place when it is restored from the archive.
      await db.dbRun('UPDATE texts SET is_archived=1 WHERE id=?',[added.id]);
      await db.moveStudioSection([originalRoot],target);
      const renamed=JSON.parse((await get()).p);
      const expected=[...target,...original.slice(1)];
      const others=await db.listStudioSections();
      const archivedSkipped=await db.relocateStudioMaterials([{id:added.id,expected,old:expected,to:[]}]);
      let collision=false,cycle=false;
      try {await db.moveStudioSection(target,sibling);}catch {collision=true;}
      try {await db.moveStudioSection(target,[...target,'Вложенный']);}catch {cycle=true;}
      await db.dbRun('UPDATE texts SET is_archived=0 WHERE id=?',[added.id]);
      const moved=await db.relocateStudioMaterials([{id:added.id,expected,old:expected,to:sibling}]);
      const stale=await db.relocateStudioMaterials([{id:added.id,expected,old:expected,to:[]}]);
      let nonempty=false;try{await db.removeEmptyStudioSection(target);}catch{nonempty=true;}
      const leaf=[...expected,'Пустой подраздел'];
      await db.removeEmptyStudioSection(leaf);
      const saved=(await db.exportBundle({libraryOnly:true})).library;
      return { imported:imported.imported,original:JSON.parse(added.p),renamed,expected,
        protected:archivedSkipped.length===0,collision,cycle,nonempty,
        emptyMoved:others.some(p=>JSON.stringify(p)===JSON.stringify(leaf)),
        siblingKept:others.some(p=>JSON.stringify(p)===JSON.stringify(sibling)),
        removed:!saved.topic_sections.some(p=>JSON.stringify(p)===JSON.stringify(leaf)),
        staleSkipped:stale.length===0,moved:moved.length,
        preserved:saved.texts.find(t=>t.text_key===text.text_key)?.rows.length===text.rows.length};
    },bundle);
    assert.equal(result.imported,bundle.texts.length);
    assert.deepEqual(result.original,bundle.texts[0].source_meta.catalog_path);
    assert.deepEqual(result.renamed,result.expected);
    for(const field of ['protected','collision','cycle','emptyMoved','siblingKept','removed','staleSkipped','nonempty','preserved'])assert.ok(result[field],field);
    assert.equal(result.moved,1);
    console.log('Fresh-profile import, subtree move, protected archive, stale edit, empty sections and export passed');
  }finally{await context.close();}
}

async function checkRowDisclosure(page,label) {
  const card=page.locator('#v3LibraryList [data-text-id]').first();
  const trigger=card.locator('.sc-more');
  const panel=card.locator('.sc-record-details');
  await trigger.scrollIntoViewIfNeeded();
  const cardBox=await card.boundingBox();
  const original=await trigger.boundingBox();
  assert.ok(original.x+original.width>=cardBox.x+cardBox.width-2,'control at row end');
  assert.equal(await trigger.getAttribute('aria-controls'),await panel.getAttribute('id'));
  async function assertPosition() {
    const box=await trigger.boundingBox();
    for(const key of ['x','y','width','height']) assert.ok(Math.abs(original[key]-box[key])<=1,label+' '+key+' '+JSON.stringify({original,box}));
  }
  await trigger.click();
  assert.equal(await trigger.getAttribute('aria-expanded'),'true');
  assert.ok(await panel.locator('[data-act=open]').isVisible());
  await assertPosition();
  assert.ok(await page.locator('#v3LibraryModal .v3-modal-body').evaluate(e=>e.scrollWidth-e.clientWidth)<=1);
  await page.screenshot({path:path.join(out,label+'-row-open.png'),animations:'disabled'});
  await trigger.focus(); await page.keyboard.press('Space');
  assert.equal(await trigger.getAttribute('aria-expanded'),'false');
  assert.ok(await panel.isHidden());
  await assertPosition();
}

async function exerciseTopics(page,label) {
  const topics=page.locator('#scViews [data-view=topics]');
  const panel=page.locator('.sc-topic-panel'), title=panel.locator('h3');
  const dlg=page.locator('#scTopicDialog');
  const engineering='Промышленность и инженерия', haifa='Хайфа — карты и инженерные проекты';
  const search=page.locator('#v3LibrarySearch');
  const child=name=>panel.locator('.sc-topic-children button').filter({has:page.getByText(name,{exact:true})});
  const view=name=>page.locator('#scViews [data-view='+name+']').click();
  await topics.click();
  await child('Архив / редкие издания').waitFor();
  await child(engineering).click();await child(haifa).click();
  await child('Порт и железная дорога').waitFor();
  assert.equal(await panel.getByRole('checkbox').isChecked(),false);
  await panel.getByRole('checkbox').check();
  assert.match(await page.locator('#scRange').innerText(),/1–24/);
  await panel.getByRole('checkbox').uncheck();
  await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1);
  assert.match(await page.locator('.sc-title').innerText(),/Шумахера/);
  await checkRowDisclosure(page,label);
  await page.locator('.sc-title').click();
  await page.waitForFunction(()=>v3ActiveTextId==='cat-00049' && document.querySelector('#v3LibraryModal').classList.contains('hidden'));
  await page.evaluate(()=>v3LibraryOpen());
  await page.waitForFunction(()=>document.querySelector('.sc-title')?.textContent.includes('Шумахера'));
  assert.equal(await title.innerText(),haifa);
  await page.reload();await page.evaluate(async()=>{
    await window.__localDBInitPromise;
    for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();
    v3LibraryOpen();
  });
  await title.waitFor();assert.equal(await title.innerText(),haifa);
  assert.equal(await panel.getByRole('checkbox').isChecked(),false);
  await panel.getByRole('checkbox').check();
  await page.screenshot({path:path.join(out,label+'-topics.png'),animations:'disabled'});
  assert.ok(await panel.evaluate(e=>e.scrollWidth-e.clientWidth)<=1);
  await view('all');
  await search.fill('שומאכר 1994');await page.locator('.sc-location').first().waitFor();
  await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1);
  await page.locator('.sc-peek').click();
  await page.locator('#scProof .sc-topic-crumbs').getByRole('button',{name:haifa,exact:true}).click();
  assert.equal(await title.innerText(),haifa);assert.equal(await search.inputValue(),'');
  // Empty folders, same leaf names under different parents, and punctuation survive edits.
  await panel.locator('.sc-topic-toolbar summary').click();
  await panel.getByRole('button',{name:'Создать подраздел'}).click();
  await dlg.getByLabel('Название раздела').fill('Планы / чертежи');
  await dlg.getByRole('button',{name:'Сохранить раздел'}).click();
  await page.waitForFunction(()=>document.querySelector('.sc-topic-heading h3')?.textContent==='Планы / чертежи');
  await view('inbox');
  await page.locator('.sc-groups button').filter({hasText:'Декабрьская поставка'}).click();
  await page.locator('#scGroup .sc-topic-assign').click();
  await dlg.getByLabel('Найти раздел').fill('планы');
  await dlg.locator('.sc-topic-options button').first().click();
  await dlg.getByRole('button',{name:'Переместить материалы'}).click();
  await page.waitForFunction(()=>document.querySelector('#scTopicFeedback').textContent.includes('40 из 40'));
  await topics.click();
  await page.waitForFunction(()=>document.querySelector('#scRange').textContent.includes('40'));
  if(label==='desktop'){
    await panel.locator('.sc-topic-toolbar summary').click();
    const file=page.waitForEvent('download');
    await panel.getByRole('button',{name:/Экспорт группы/}).click();
    const bundle=JSON.parse(fs.readFileSync(await (await file).path(),'utf8'));
    assert.equal(bundle.texts.length,40);
    assert.equal(bundle.topic_sections,undefined);
    await checkPortableCatalog(page,bundle);
    assert.ok(bundle.texts.every(t=>t.source_meta.catalog_path.join('|')===[engineering,haifa,'Планы / чертежи'].join('|')));
  }
  await page.locator('#scTopicFeedback').getByRole('button',{name:'Отменить перенос'}).click();
  await page.waitForFunction(()=>document.querySelector('#scTopicFeedback').textContent.includes('Возвращено 40 из 40'));
  assert.equal(await page.evaluate(async()=>(await window.__localDB.dbQuery("SELECT json_type(source_meta_json,'$.catalog_path') p FROM texts WHERE id='cat-00002'"))[0].p),null);
  await panel.getByRole('button',{name:'Найти раздел'}).click();
  await dlg.getByLabel('Найти раздел').fill('промышленность хайфа');
  await dlg.locator('.sc-topic-options button').filter({hasText:'Планы / чертежи'}).click();
  await panel.locator('.sc-topic-toolbar summary').click();
  await panel.getByRole('button',{name:'Переименовать раздел'}).click();
  await dlg.getByLabel('Название раздела').fill('Планы порта');
  await dlg.getByRole('button',{name:'Сохранить раздел'}).click();
  await page.waitForFunction(()=>document.querySelector('.sc-topic-heading h3')?.textContent==='Планы порта');
  await view('all');
}

async function searchAndCheckDestinations(page,ctx,row,label) {
  await page.locator('#v3LibrarySearch').fill('Окно во двор');
  await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1 &&
    document.querySelector('.sc-title')?.textContent==='Окно во двор');
  await exerciseDestinations(page,ctx,row,label);
}
async function exerciseDestinations(page,ctx,row,label) {
  const proof = page.locator('#scProof');
  await row.locator('.sc-peek').click();
  const studio = proof.getByRole('button',{name:'Открыть в Студии',exact:true});
  const room = proof.getByRole('link',{name:'Открыть в Читальном зале',exact:true});
  assert.equal(await room.getAttribute('href'),'/library.html?open=catalog%3A1');
  assert.equal(await room.getAttribute('rel'),'noopener');
  await room.scrollIntoViewIfNeeded();
  assert.ok(await proof.evaluate(e=>e.scrollWidth-e.clientWidth)<=1);
  await page.screenshot({path:path.join(out,label+'-destinations.png')});
  const [reader] = await Promise.all([ctx.waitForEvent('page'), room.click()]);
  try {
      await reader.waitForFunction(()=>document.querySelector('#readerTitle')?.textContent==='Окно во двор',null,{timeout:25000});
      assert.match(new URL(reader.url()).pathname,/^\/(?:study-)?library\.html$/);
      await reader.getByText('Ветер дул с моря.',{exact:true}).first().waitFor({state:'visible'});
      assert.equal(await proof.isVisible(),true,'Room keeps the Studio preview open');
  } catch (error) {
    console.error(await reader.evaluate(()=>({path:location.pathname,search:location.search,
      title:document.title, reader:document.querySelector('#readerTitle')?.textContent,
      sample:document.body.innerText.slice(0,500)})));
    throw error;
  } finally { await reader.close(); }
  await studio.click();
  await page.waitForFunction(()=>document.querySelector('#v3LibraryModal').classList.contains('hidden')&&document.querySelectorAll('#proTable tbody tr').length>=4);
  assert.equal(await page.evaluate(()=>v3ActiveTextId),'cat-00001');
  assert.match(new URL(page.url()).pathname,/^\/(?:study-studio\.html)?$/);
  console.log(JSON.stringify({label,destinations:'Studio and Room verified'}));
}

async function run(engine,base,label,options) {
  const browser=await engine.launch();
  try {
    const ctx=await browser.newContext({...options,serviceWorkers:'block'});
    await ctx.addInitScript(() => localStorage.setItem('app.locale', 'ru'));
    await ctx.route(/^https:\/\//,r=>r.abort());
    const page=await ctx.newPage();
    page.setDefaultTimeout(15000);
    page.on('pageerror',e=>console.error(label,e.message));
    await page.goto(base);
    const destinationsOnly = process.argv.includes('--destinations-only');
    await page.evaluate(seedCatalog,destinationsOnly);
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
    if (destinationsOnly) {
      await searchAndCheckDestinations(page,ctx,row,label);
      return;
    }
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
    await exerciseTopics(page,label);
    const t=Date.now();
    await search.fill('Шахар Нахон 12');
    await page.waitForFunction(()=>document.querySelectorAll('.sc-record').length===1);
    assert.equal(await row.locator('.sc-title').innerText(),'Окно во двор');
    const searchMs=Date.now()-t;
    await exerciseDesk(page,label);
    await exerciseDestinations(page,ctx,row,label);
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
    assert.equal(new URL(page.url()).searchParams.has('studio'),false,'opening a lesson clears the catalog route');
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
      assert.ok(backup.topic_sections.some(path=>path.at(-1)==='Планы порта'));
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
   if (!['/study-studio.html','/study-library.html'].includes(q.path)) r.set('Cross-Origin-Embedder-Policy','require-corp');
   next();
 });
 app.get('/study-studio.html',(q,r)=>r.sendFile(path.resolve('public/index.html')));
 app.get('/study-library.html',(q,r)=>r.sendFile(path.resolve('public/library.html')));
 app.use(express.static(path.resolve('public')));
 if (process.argv.includes('--preview')) {
   // This route exists only on the loopback fixture server.
   app.get('/demo',(req,res)=>{
     const script = `<script>addEventListener('load',async()=>{await (${seedCatalog.toString()})();for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();if(new URLSearchParams(location.search).get('view')==='topics')StudioCatalog.showTopics();v3LibraryOpen();});</script>`;
     res.type('html').send(fs.readFileSync('public/index.html','utf8').replace('</body>',script+'</body>'));
   });
   const preview=app.listen(Number(process.env.STUDIO_CATALOG_PORT || 3397),'127.0.0.1',()=>console.log('http://127.0.0.1:'+preview.address().port+'/demo'));
   return;
 }
 const server=app.listen(0,'127.0.0.1');
 await new Promise(resolve=>server.once('listening',resolve));
 try{
 const base='http://127.0.0.1:'+server.address().port;
 if(!process.argv.includes('--webkit-only')){
   await run(chromium,base,'desktop',{viewport:{width:1440,height:900}});
   await run(chromium,base,'android',{viewport:{width:380,height:820},isMobile:true,hasTouch:true});
 }
 await run(webkit,base,'iphone',{viewport:{width:390,height:844},isMobile:true,hasTouch:true});
 }finally{server.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
