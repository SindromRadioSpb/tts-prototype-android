'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {parseHTML}=require('linkedom');
const Atlas=require('../public/js/atlas-reader');
const T=(_,fb)=>fb;
const row={id:'row',type:'block',kind:'paragraph',he:'מקור',he_niqqud:'מָקוֹר',translit_ru:'макор',translit:'makor',ru:'ПЕРЕВОД'};
const fixture=(id='pa-fixture')=>({atlas_id:id,print_profile:'semantic-v2',title_he:'ספר',title_he_niqqud:'סֵפֶר',title_translit_ru:'сэфэр',title_ru:'КНИГА',pages:[{page:1,page_layout:'semantic-v2',sequence:['row','missing','table','figure','formula'],items:[row,{id:'missing',type:'block',he:'חסר',ru:'НЕПОЛНЫЙ'},{id:'formula',type:'formula',source_text:'D=16',vars:[{he:'קוטר',ru:'ДИАМЕТР',latex:'D',unit:'mm'}]}],tables:[{id:'table',title_he:'טבלה',title_ru:'ТАБЛИЦА',cells:[{id:'cell',row:0,col:0,rowspan:1,colspan:1,he:'ערך',ru:'ЗНАЧЕНИЕ'},{row:0,col:1,rowspan:1,colspan:1,he:'120',ru:'120'}]}],figures:[{id:'figure',crop:'/synthetic.svg',caption_he:'תרשים',caption_ru:'СХЕМА',bbox:[0,0,100,100],regions:[{id:'pin',bbox:[10,10,20,20],label_he:'אות',label_ru:'БУКВА'}]}],examples:[]}]});
test('private print isolates every nonempty subset; missing selected enrichment is explicit',()=>{
 const {document}=parseHTML('<html lang="ru"><body></body></html>');
 const R=Atlas.factory(document),keys=['he','niqqud','translit','ru'];
 for(let mask=1;mask<16;mask++){
  const layers=Object.fromEntries(keys.map((k,i)=>[k,!!(mask&(1<<i))]));layers.script='cyr';
  const expected=keys.filter(k=>layers[k]).sort();
  const print=R.renderPrint(T,fixture(),{layers});
  const cols=Array.from(print.querySelectorAll('[data-ref="row"] [data-print-col]')).map(n=>n.getAttribute('data-print-col')).sort();
  assert.deepEqual(cols,expected);
  assert.ok(Array.from(print.querySelectorAll('[data-print-col]')).every(n=>expected.includes(n.getAttribute('data-print-col'))));
  assert.deepEqual(Array.from(print.querySelectorAll('[data-ref="missing"] [data-missing]')).map(n=>n.getAttribute('data-print-col')).sort(),expected.filter(k=>k==='niqqud'||k==='translit'));
  assert.equal(print.querySelector('[data-cell="0:1"]').textContent,'120');
  assert.equal(print.querySelector('.atlas-latex').textContent,'D=16');
  if(expected.length===1&&expected[0]==='ru')assert.doesNotMatch(print.textContent,/[א-ת]/);
  if(expected.length===1&&expected[0]==='he')assert.doesNotMatch(print.textContent,/ПЕРЕВОД|СХЕМА|ТАБЛИЦА|ДИАМЕТР/);
 }
 assert.throws(()=>R.renderPrint(T,fixture(),{layers:{}}),/ATLAS_PRINT_LAYERS_EMPTY/);
});
test('print-only context requires explicit checkbox, public atlas fallback unchanged',()=>{
 const {document}=parseHTML('<html lang="ru"><body></body></html>'),R=Atlas.factory(document);
 const layers={he:false,niqqud:false,translit:false,ru:true,script:'cyr'},context=new Map([['row',[{word:'מקור',text:'КОНТЕКСТ'}]]]);
 assert.equal(R.renderPrint(T,fixture(),{layers,context}).querySelector('.atlas-paper-context'),null);
 assert.equal(R.renderPrint(T,fixture(),{layers,context,includeContext:true}).querySelector('.atlas-paper-context').textContent,'מקור — КОНТЕКСТ');
 const old=R.renderPrint(T,fixture('lathe97002'),{layers,context});
 assert.equal(old.querySelector('[data-ref="missing"] [data-print-col="he"]').textContent,'חסר');
});
