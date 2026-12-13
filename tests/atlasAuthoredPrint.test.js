'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { parseHTML } = require('linkedom');
const Atlas = require('../public/js/atlas-reader');
const Train = require('../public/js/atlas-train');

const T = (_, fallback) => fallback;
const makeBlock = (id, he, ru, kind) => ({ id, type: 'block', he, ru, kind: kind || 'paragraph', y: 20 });
function fixture(){
 const title=makeBlock('title','כותרת','Заголовок','heading'), question=makeBlock('q','שאלה','Условие'), step=makeBlock('one','צעד','Ход решения'), answer=makeBlock('ok','תשובה','Ответ');
 const fig={ id:'diagram', number:1, bbox:[0,0,690,330], crop:'/data/atlas/lathe97002/assets/p01.svg', caption_he:'תרשים',caption_ru:'Схема',
   regions:[{id:'pin-1',bbox:[8,12,20,26],label_he:'סמל',label_ru:'символ',links:['math#d']}] };
 const table={id:'table', title_he:'טבלה',title_ru:'Таблица',cells:[{id:'c1',row:0,col:0,rowspan:1,colspan:1,he:'ערך',ru:'Величина'}]};
 const formula={id:'math',type:'formula',y:25,mathml:'<math><mi>D</mi></math>',vars:[{ref:'math#d',latex:'D',he:'קוטר',ru:'Диаметр',unit:'мм'}]};
 const ex={id:'check',title_ru:'Самопроверка',title_he:'בדיקה עצמית',question_ref:question.id,step_refs:[step.id],answer_ref:answer.id};
 return {section:{atlas_id:'lathe97002',title_he:'חריטה',title_ru:'Точение',display_title_ru:'Атлас · Токарная обработка',print_profile:'semantic-v2',
   pages:[{ page:8,page_layout:'semantic-v2',source_kind:'original_authored_he',image:'/p8.webp',original_pdf:'/book-he.pdf#page=8',translated:true,
     items:[title,formula,question,answer,step],tables:[table],figures:[fig],examples:[ex],sequence:[title.id,fig.id,formula.id,table.id,ex.id] }]}, ex, step };
}
test('semantic atlas has a distinct Hebrew source, dimensions and one canonical reading/print order',()=>{
 const {document}=parseHTML('<html><head></head><body></body></html>');
 const {section}=fixture(), r=Atlas.factory(document);
 const page=r.renderPage(T,section.pages[0],{});
 const print=r.renderPrint(T,section);
 const refs=el=>Array.from(el.querySelector('.atlas-semantic-content').children).map(n=>n.getAttribute('data-ref'));
 assert.deepEqual(refs(page),['title','diagram','math','table','check']);
 assert.deepEqual(refs(print),refs(page));
 assert.equal(page.querySelector('.atlas-aside a').getAttribute('href'),'/book-he.pdf#page=8');
 assert.equal(page.querySelector('details.atlas-semantic-answer').hasAttribute('open'),false);
 assert.equal(page.querySelectorAll('[data-ref="one"]').length,1);
 assert.equal(print.querySelectorAll('[data-ref="one"]').length,1);
 assert.equal(print.querySelectorAll('math').length,1);
 assert.equal(print.querySelector('img.atlas-print-vector').getAttribute('width'),'690');
 assert.equal(print.querySelector('img.atlas-print-vector').getAttribute('height'),'330');
 assert.equal(print.querySelector('[data-source-page]').getAttribute('data-source-page'),'8');
 const close=Atlas.preparePrint(document,section,T);
 assert.match(document.querySelector('[data-atlas-print]').textContent,/Атлас · Токарная обработка/);
 close();
 assert.equal(document.querySelector('.atlas-print-root'),null);
});
test('authored location training rejects mismatched edition dependencies',()=>{
 const h='a'.repeat(64);
 const index={atlas_id:'lathe97002',sections:[{id:'setup'}],sections_sha256:{setup:h}};
 assert.equal(Train.findBankStatus({atlas_id:'lathe97002',items:[],built_from:{sections:{setup:h}}},index,'lathe97002'),'ready');
 assert.equal(Train.findBankStatus({atlas_id:'lathe97002',items:[],built_from:{sections:{setup:'b'.repeat(64)}}},index,'lathe97002'),'stale');
 assert.equal(Train.findBankStatus({atlas_id:'a97002',items:[],built_from:{sections:{setup:h}}},index,'lathe97002'),'unverified');
});
