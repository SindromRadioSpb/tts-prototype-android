'use strict';
const test=require('node:test'), assert=require('node:assert/strict'),path=require('node:path'),fs=require('node:fs');
const {chromium}=require('playwright');
const reader=path.resolve(__dirname,'../public/js/atlas-reader.js');
test('private semantic print: 15 combinations, missing marker, native controls and unchanged legacy',async()=>{
 const exe=process.env.LP_TEST_CHROMIUM||(process.platform==='win32'&&fs.existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')?'C:/Program Files/Google/Chrome/Application/chrome.exe':undefined);
 const browser=await chromium.launch({headless:true,...(exe?{executablePath:exe}:{})});
 try{
  const page=await browser.newPage();await page.setContent('<html lang="ru"><body><main id="root"></main></body></html>');await page.addScriptTag({path:reader});
  const checks=await page.evaluate(()=>{
   const A=AtlasReader,T=(_,f)=>f;
   const block=(id,he,niqqud,translit,ru)=>({id,type:'block',kind:'paragraph',he,he_niqqud:niqqud,translit_ru:translit,translit:'lat-'+id,ru,y:20});
   const row=block('r','מקור','מָקוֹר','макор','ПЕРЕВОД'), missing=block('missing','חסר','','','НЕПОЛНЫЙ');
   const fig={id:'fig',number:1,bbox:[0,0,100,100],crop:'data:image/svg+xml,%3Csvg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/%3E',caption_he:'תרשים',caption_he_niqqud:'תַּרְשִׁים',caption_translit_ru:'таршим',caption_ru:'СХЕМА',regions:[{id:'pin',bbox:[10,10,20,20],label_he:'אות',label_ru:'БУКВА',he_niqqud:'אוֹת',translit_ru:'от'}]};
   const table={id:'table',title_he:'טבלה',title_he_niqqud:'טַבְלָה',title_translit_ru:'тавла',title_ru:'ТАБЛИЦА',cells:[{id:'cell',row:0,col:0,rowspan:1,colspan:1,he:'ערך',ru:'ЗНАЧЕНИЕ'},{id:'num',row:0,col:1,rowspan:1,colspan:1,he:'120',ru:'120'}]};
   const math={id:'math',type:'formula',source_text:'D=16',vars:[{ref:'var',latex:'D',he:'קוטר',ru:'ДИАМЕТР',unit:'mm'}],note:'ПРИМЕЧАНИЕ'};
   const q=block('q','שאלה','שְׁאֵלָה','шеэла','ВОПРОС'),answer=block('a','תשובה','תְּשׁוּבָה','тшува','ОТВЕТ');
   const check={id:'check',title_he:'בדיקה',title_ru:'ПРОВЕРКА',question_ref:'q',answer_ref:'a',step_refs:[]};
   const pg={page:1,page_layout:'semantic-v2',translated:true,items:[row,missing,math,q,answer],figures:[fig],tables:[table],examples:[check],sequence:['r','missing','fig','table','math','check']};
   const data={id:'s',atlas_id:'pa-synthetic',print_profile:'semantic-v2',title_he:'ספר',title_he_niqqud:'סֵפֶר',title_translit_ru:'сэфэр',title_ru:'КНИГА',first:1,last:1,translated:true,pages:[pg]};
   window.fixture={data};
   const keys=['he','niqqud','translit','ru'],cases=[];
   for(let mask=1;mask<16;mask++){
    const layers=Object.fromEntries(keys.map((k,i)=>[k,!!(mask&(1<<i))]));layers.script='cyr';
    const paper=A.factory(document).renderPrint(T,data,{layers,context:new Map([['r',[{word:'מקור',text:'КОНТЕКСТ'}]]]),includeContext:false});
    const got=Array.from(paper.querySelectorAll('[data-ref="r"] [data-print-col]')).map(n=>[n.dataset.printCol,n.textContent]);
    const missingCols=Array.from(paper.querySelectorAll('[data-ref="missing"] [data-missing]')).map(n=>n.dataset.printCol);
    const header=Array.from(paper.querySelectorAll('.atlas-shead [data-print-col]')).map(n=>n.dataset.printCol);
    const allCols=Array.from(paper.querySelectorAll('[data-print-col]')).map(n=>n.dataset.printCol);
    cases.push({mask,selected:keys.filter(k=>layers[k]),got,missingCols,header,allCols,context:paper.querySelectorAll('.atlas-paper-context').length,numeric:paper.querySelector('[data-cell="0:1"]').textContent,math:paper.querySelector('.atlas-latex').textContent,text:paper.textContent});
   }
   let empty=false;try{A.factory(document).renderPrint(T,data,{layers:{}});}catch(e){empty=e.message==='ATLAS_PRINT_LAYERS_EMPTY';}
   const ruOnly={he:false,niqqud:false,translit:false,ru:true,script:'cyr'},context=new Map([['r',[{word:'מקור',text:'КОНТЕКСТ'}]]]);
   const opt=A.factory(document).renderPrint(T,data,{layers:ruOnly,context,includeContext:true});
   const old=A.factory(document).renderPrint(T,{...data,atlas_id:'lathe97002'},{layers:ruOnly});
   return {cases,empty,context:opt.querySelector('.atlas-paper-context')?.textContent,legacy:old.querySelector('[data-ref="missing"] [data-print-col="he"]')?.textContent};
  });
  assert.equal(checks.cases.length,15);assert.equal(checks.empty,true);assert.equal(checks.context,'מקור — КОНТЕКСТ');assert.equal(checks.legacy,'חסר');
  for(const c of checks.cases){
   assert.deepEqual(c.got.map(x=>x[0]).sort(),[...c.selected].sort());
   assert.ok(c.allCols.every(k=>c.selected.includes(k)),JSON.stringify(c));
   assert.deepEqual(c.header.sort(),[...c.selected].sort());
   assert.deepEqual(c.missingCols.sort(),c.selected.filter(k=>['niqqud','translit'].includes(k)).sort());assert.equal(c.context,0);
   assert.equal(c.numeric,'120');assert.equal(c.math,'D=16');
   if(c.selected.length===1&&c.selected[0]==='ru'){assert.doesNotMatch(c.text,/[א-ת]/);assert.match(c.text,/ПЕРЕВОД/);}
   if(c.selected.length===1&&c.selected[0]==='he'){assert.doesNotMatch(c.text,/ПЕРЕВОД|СХЕМА|ТАБЛИЦА|ДИАМЕТР|ПРИМЕЧАНИЕ|ПРОВЕРКА/);}
  }
  // Actual mount supplies print controls, independent of the on-screen selection.
  await page.evaluate(async()=>{
    const data=window.fixture.data;window.printed=[];
    window.print=()=>{const root=document.querySelector('.atlas-print-root');window.printed.push({cols:[...root.querySelectorAll('[data-ref="r"] [data-print-col]')].map(n=>n.dataset.printCol),context:root.querySelectorAll('.atlas-paper-context').length});window.dispatchEvent(new Event('afterprint'));};
    const idx={atlas_id:data.atlas_id,title_he:'ספר',title_ru:'КНИГА',sections:[{id:'s',he:'ספר',ru:'Книга',first:1,last:1,translated:true,part:'p'}],parts:[{id:'p',ru:'часть',he:'חלק'}]};
    window.controller=AtlasReader.mount(document.querySelector('#root'),{atlasId:data.atlas_id,layers:{he:true,niqqud:true,translit:true,ru:false,script:'cyr'},fetchJson:async url=>url.includes('index.json')?idx:data,words:{printContext:async()=>new Map([['r',[{word:'מקור',text:'КОНТЕКСТ'}]]])}});
    await window.controller.openSection('s');
  });
  await page.locator('.atlas-print-layers summary').click();assert.equal(await page.locator('[data-print-layer]').count(),4);
  for(const key of ['he','niqqud','translit'])await page.locator('[data-print-layer="'+key+'"]').uncheck();
  await page.locator('[data-print-layer="ru"]').check();await page.locator('.atlas-print-btn').click();
  await page.waitForFunction(()=>window.printed.length===1);assert.deepEqual(await page.evaluate(()=>window.printed[0]),{cols:['ru'],context:0});
  await page.locator('[data-print-layer="ru"]').uncheck();await page.locator('.atlas-print-btn').click();assert.equal(await page.evaluate(()=>window.printed.length),1);assert.match(await page.locator('.atlas-print-status').textContent(),/Выберите хотя бы/);
  const screenClass=await page.locator('.atlas-section').getAttribute('class');assert.match(screenClass,/atlas-hebrew-only/);
 }finally{await browser.close();}
});
