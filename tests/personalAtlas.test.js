'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {atlasPreflight,SCHEMA}=require('../assistant/personalAtlas');
const image='12345678-abcd-1234-abcd-1234567890ab';
const bi=(he='כוח',ru='Сила')=>({he,ru});
const make=()=>({schema:SCHEMA,title:bi(),source:{kind:'user_document',title:'Synthetic',sha256:'a'.repeat(64)},sections:[{id:'intro',title:bi(),pages:[{number:3,printed:'1',image_ref:image,blocks:[
  {type:'text',id:'force',origin:'source',kind:'definition',he:'כוח פועל',he_niqqud:'כּוֹחַ פּוֹעֵל',ru:'Действует сила',translit:'Koakh poel',translit_ru:'Коах поэль',glosses:['сила','действует'],mwe:[{from:0,to:1,gloss:'действует сила'}]},
  {type:'figure',id:'sketch',origin:'source',image_ref:image,caption:bi()},
  {type:'table',id:'units',origin:'source',caption:bi(),head:[bi()],rows:[[bi()]]},
  {type:'formula',id:'calculation',origin:'source',expression:'F = m × a',note:bi(),variables:[{symbol:'F',label:bi(),unit:'N'}]},
  {type:'exercise',id:'task',origin:'study',prompt:bi(),solution:[bi()]}
]}]}],terms:[{id:'force-term',label:bi(),hits:['force','calculation']}]});
function invalid(mutate,code){
  const p=make();mutate(p);
  const r=atlasPreflight(p);
  assert.equal(r.ok,false);
  assert.ok(r.errors.some(e=>e.code===code),JSON.stringify(r.errors));
}
test('counts and fingerprints a valid structured package',()=>{
  const p=make(),q={terms:p.terms,source:p.source,sections:p.sections,title:p.title,schema:p.schema};
  const a=atlasPreflight(p),b=atlasPreflight(q);
  assert.deepEqual(a,b);
  assert.deepEqual(a.counts,{sections:1,pages:1,blocks:5,learning_rows:1,tokens:2,terms:1});
  assert.deepEqual(a.asset_refs,[image]);
  p.sections[0].pages[0].blocks[0].ru='Приложена сила';
  assert.notEqual(atlasPreflight(p).sha256,a.sha256);
});
test('requires proof of provenance and rejects agent-chosen owner/visibility',()=>{
  invalid(p=>delete p.source.sha256,'SOURCE_PROVENANCE_REQUIRED');
  invalid(p=>p.owner_id=2,'UNSUPPORTED_SCHEMA');
  invalid(p=>p.visibility='public','UNSUPPORTED_SCHEMA');
});
test('rejects unresolved source reference formats and markup fields',()=>{
  invalid(p=>p.sections[0].pages[0].image_ref='https://example.com/a.jpg','PAGE_INVALID');
  invalid(p=>p.sections[0].pages[0].blocks[1].image_ref='/data/a.jpg','FIGURE_INVALID');
  invalid(p=>p.sections[0].pages[0].blocks[3].expression='<math>F</math>','FORMULA_INVALID');
  invalid(p=>p.sections[0].pages[0].blocks[2].rows[0].push(bi()),'TABLE_INVALID');
});
test('checks source alignment and every word without falling back to a dictionary',()=>{
  invalid(p=>p.sections[0].pages[0].blocks[0].he_niqqud='כּוֹחַ','SOURCE_MISMATCH');
  invalid(p=>p.sections[0].pages[0].blocks[0].glosses.pop(),'CONTEXT_INCOMPLETE');
  invalid(p=>p.sections[0].pages[0].blocks[0].mwe[0].to=2,'EXPRESSION_INVALID');
});
test('rejects repeated IDs, reordered pages and detached terms',()=>{
  invalid(p=>p.sections[0].pages[0].blocks[1].id='force','DUPLICATE');
  invalid(p=>p.sections[0].pages.push({...p.sections[0].pages[0],number:2}),'PAGE_ORDER');
  invalid(p=>p.terms[0].hits=['missing'],'TERM_INVALID');
});
test('caps payload by UTF-8 bytes',()=>{
  invalid(p=>p.title.ru='Ж'.repeat(230000),'TOO_LARGE');
});


const {projectPersonalAtlas}=require('../assistant/personalAtlasProjection');
test('projects the same source, paired blocks and closed exercise into the atlas reader shape',()=>{
  const atlas='pa-'+'8'.repeat(24);
  const base='/api/me/assistant/atlases/'+atlas+'/images/';
  const source=base+'a'.repeat(64);
  const p=make(),r=projectPersonalAtlas(p,atlas,()=>source);
  const s=r.sections.get('intro'),page=s.pages[0];
  assert.equal(page.image,source);
  assert.equal(page.printed_page,'1');
  assert.deepEqual(page.sequence,['force','sketch','units','calculation','task']);
  assert.equal(page.figures[0].crop,source);
  assert.equal(page.tables[0].cells.length,2);
  assert.equal(page.items.find(x=>x.id==='calculation').source_text,'F = m × a');
  assert.equal(page.examples[0].step_refs[0],'task:step1');
  assert.equal(s.private_context[0].row_id,'force');
  assert.deepEqual(s.terms[0].hits,[{id:'force',page:3},{id:'calculation',page:3}]);
  assert.throws(()=>projectPersonalAtlas(p,atlas,()=>'/data/atlas/a.jpg'),/PRIVATE_IMAGE/);
  assert.throws(()=>projectPersonalAtlas(p,atlas,()=>base+'../other'),/PRIVATE_IMAGE/);
});
