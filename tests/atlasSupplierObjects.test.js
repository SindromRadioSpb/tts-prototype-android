'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const path = require('node:path');
const { parseHTML } = require('linkedom');
const Atlas = require('../public/js/atlas-reader');
const AW = require('../public/js/atlas-words');
const RM = require('../public/js/reader-morph');
const root = 'lathe97002-source';
const T = (_key, fallback) => fallback;
const layers = { he:true, niqqud:true, translit:true, ru:true, script:'lat' };
const prefix = root + ':p270:';
const id = ['block','table','head','number','math','figure','label','example','duplicate'].reduce((o,k)=>(o[k]=prefix+k,o),{});
const unit = 'σ [N/mm²]';
const cells = [
  {id:id.head,row:0,col:0,colspan:7,rowspan:1,he:'קידמה',he_niqqud:'קִידְמָה',translit:'kidma',translit_ru:'кидма',ru:'Подача'},
  {id:id.number,row:1,col:0,colspan:1,rowspan:1,he:'3.2',ru:'3.2'},
  {id:id.math,row:1,col:1,colspan:1,rowspan:1,he:unit,ru:unit},
];
const table = {id:id.table,cells,caption_he:'טבלה',caption_ru:'Таблица',caption_he_niqqud:'טַבְלָה',caption_translit:'tavla',caption_translit_ru:'тавла'};
const duplicate = {...table,id:id.duplicate,cells:[],title_he:table.caption_he,title_he_niqqud:table.caption_he_niqqud,title_translit:table.caption_translit,title_translit_ru:table.caption_translit_ru};
const figure = {id:id.figure,bbox:[0,0,100,60],crop:'/fig.svg', caption_he:'איור', caption_he_niqqud:'אִיּוּר',
 caption_translit:'iyur',caption_translit_ru:'ийур',caption_ru:'Схема',
 regions:[{id:id.label,label_he:'שבב',label_ru:'Стружка',he_niqqud:'שְׁבָב',translit:'shvav',translit_ru:'швав',bbox:[0,0,20,20]}]};
const ex = {id:id.example,title_he:'דוגמה',title_he_niqqud:'דּוּגְמָה',title_translit:'dugma',title_translit_ru:'дугма',title_ru:'Пример'};
const block = {id:id.block,type:'block',kind:'paragraph',he:'חריטה',ru:'Точение'};
const page = {page:270,page_layout:'semantic-v2',items:[block],figures:[figure],tables:[table,duplicate],examples:[ex],
 sequence:[id.block,id.table,id.figure,id.example,id.duplicate]};
const section = {id:'resistance',atlas_id:root,print_profile:'semantic-v2',pages:[page]};
const extra = [id.head,id.table+':caption',id.duplicate+':title',id.figure+':caption',id.label,id.example+':title'];

test('supplier captions, merged cell, figure label and example expose the exact supplied reading in room and paper', ()=>{
  const renderer = Atlas.factory(parseHTML('<body></body>').document);
  const screen = renderer.renderSection(T,section,{});
  const context = new Map([[id.head,[{word:'קִידְמָה',text:'подача'}]]]);
  const paper = renderer.renderPrint(T,section,{layers,context});
  const one = (host,k) => host.querySelector('[data-ref="'+k+'"]');
  for (const key of extra) {
    assert.ok(one(screen,key).querySelector('[data-col="he"]'));
    assert.ok(one(screen,key).querySelector('[data-col="niqqud"]'));
    assert.ok(one(screen,key).querySelector('.atlas-translit[lang="he-Latn"]'));
    assert.ok(one(screen,key).querySelector('.atlas-translit[lang="he-Cyrl"]'));
    assert.ok(one(paper,key).querySelector('[data-print-col="he"]'));
    assert.ok(one(paper,key).querySelector('[data-print-col="niqqud"]'));
    assert.ok(one(paper,key).querySelector('[data-print-col="translit"]'));
  }
  for (const host of [screen,paper]) {
    assert.equal(one(host,id.head).closest('td').getAttribute('colspan'),'7');
    assert.equal(one(host,id.number).textContent,'3.2');
    assert.equal(one(host,id.math).textContent,unit);
    assert.equal(one(host,id.number).querySelector('.atlas-he, .atlas-paper-source'),null);
    assert.equal(one(host,id.math).querySelector('.atlas-he, .atlas-paper-source'),null);
    assert.equal(one(host,id.duplicate+':caption'),null);
  }
  assert.equal(one(paper,id.head).querySelector('.atlas-paper-context').textContent,'קִידְמָה — подача');
  assert.equal(one(paper,id.label).querySelector('.atlas-paper-context'),null);
  assert.equal(screen.querySelectorAll('[data-region="'+id.label+'"]').length,2);
});

test('the supplemental projection is appended and source-bound even before layers are supplied', ()=>{
  const {window} = parseHTML('<body></body>');
  global.window=window; global.document=window.document;
  window.ReaderMorph = RM;
  require('../public/js/word-gloss-ai');
  const ctx = AW.sectionContext(root,section,RM);
  assert.deepEqual([...ctx.items.keys()],[id.block,...extra]);
  const baseline = structuredClone(section);
  for (const object of [baseline.pages[0].tables[0], baseline.pages[0].tables[1], baseline.pages[0].figures[0], baseline.pages[0].examples[0]]) {
    for (const key of Object.keys(object)) if (/niqqud|translit/.test(key)) delete object[key];
  }
  const old = AW.sectionContext(root,baseline,RM);
  assert.deepEqual([...old.order],[...ctx.order]);
  const legacy = row => window.WordGlossAI.rowPayloadFromData(AW.glossRows(row)[0]).key;
  assert.equal(legacy(old),legacy(ctx));
  const renderer = Atlas.factory(window.document);
  const row=renderer.renderSection(T,section,{}).querySelector('[data-ref="'+id.head+'"]');
  AW.bindGlossRow(row,ctx);
  assert.equal(row.__lpAllowPreparedGloss(),false,'a supplemental row shows no stale cache entry');
  ctx.contextLayerStatus = { covered:new Set([id.head]) };
  assert.equal(row.__lpAllowPreparedGloss(),true);
});

test('the 579 supplied block contexts still have identical exact row keys relative to the archived source', {skip:!process.env.LP_ATLAS_SOURCE_DATA}, ()=>{
  const {window} = parseHTML('<body></body>'); const AI=global.window.WordGlossAI;
  window.ReaderMorph=RM;
  const home=process.env.LP_ATLAS_SOURCE_DATA;
  const load=file=>JSON.parse(readFileSync(path.join(home,file),'utf8'));
  let accepted=0;
  for (const {id:sid} of load('index.json').sections) {
    const sectionData=load('sections/'+sid+'.json');
    const ctx=AW.sectionContext(root,sectionData,RM);
    const rows=new Map(AW.glossRows(ctx).map(row=>[row.order_index,row]));
    const saved=load('context-ai/'+sid+'.json');
    for (const answer of saved.rows) {
      const row = rows.get(answer.order_index);
      assert.ok(row, sid+':'+answer.order_index);
      assert.equal(AI.rowPayloadFromData(row)?.key,answer.key,row.id);
      accepted++;
    }
  }
  assert.equal(accepted,579);
});


test('supplied reading holds are editorial text, not new readings, and are omitted in a translation-only print request', ()=>{
  const copy = structuredClone(section);
  const p = copy.pages[0];
  p.items[0].reading_notes = [{he:'חריטה',reason:'<отдельное примечание>'}];
  p.tables[0].caption_reading_notes = [{he:'טבלה',reason:'Проверить чтение'}];
  p.tables[0].cells[0].reading_notes = [{he:'קידמה',reason:'Термин в источнике'}];
  p.figures[0].caption_reading_notes = [{he:'איור',reason:'Редакторская помета'}];
  p.figures[0].regions[0].reading_notes = [{he:'שבב',reason:'Чтение сверено'}];
  p.examples[0].title_reading_notes = [{he:'דוגמה',reason:'Чтение без догадки'}];
  const renderer = Atlas.factory(parseHTML('<body></body>').document);
  for (const dom of [renderer.renderSection(T,copy,{}), renderer.renderPrint(T,copy,{layers})]) {
    assert.equal(dom.querySelectorAll('.atlas-reading-notes').length,6);
    const note=dom.querySelector('[data-ref="'+id.block+'"] .atlas-reading-notes');
    assert.equal(note.getAttribute('role'),'note');
    assert.equal(note.querySelector('bdi[lang="he"]').textContent,'חריטה');
    assert.equal(note.querySelector('bdi[dir="auto"]').textContent,'<отдельное примечание>');
    assert.equal(dom.querySelectorAll('script').length,0);
  }
  const print = renderer.renderPrint(T,copy,{layers:{he:false,niqqud:false,translit:false,ru:true}});
  assert.equal(print.querySelector('.atlas-reading-notes'),null);
  assert.ok(print.querySelector('[data-ref="'+id.block+'"] [data-print-col="he"]'),'preserve existing source fallback');
});
