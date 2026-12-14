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
const {DatabaseSync}=require('node:sqlite');
const {readFileSync}=require('node:fs');
const {join}=require('node:path');
const {createAtlasDrafts}=require('../assistant/personalAtlasDrafts');
const {atlasStore}=require('../assistant/personalAtlasStore');
const jpeg=Buffer.from('/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFAEBAAAAAAAAAAAAAAAAAAAAAP/EABQRAQAAAAAAAAAAAAAAAAAAAAD/2gAMAwEAAhEDEQA/AL+AD//Z','base64');
test('owner scoped drafts, one-time JPEG tickets, sqlite atomic persistence and revoke',async()=>{
  const sql=new DatabaseSync(':memory:');sql.exec(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE users(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('a'),('b');
    CREATE TABLE consent_records(id INTEGER PRIMARY KEY, user_id TEXT, consent_key TEXT, consent_version TEXT, granted INTEGER, created_at TEXT);
    INSERT INTO consent_records VALUES (1,'a','cloud_texts','test-v',1,'2026-12-10'),(2,'b','cloud_texts','test-v',1,'2026-12-10');`);
  sql.exec(readFileSync(join(__dirname,'../migrations/129_assistant_personal_atlases.sql'),'utf8'));
  const db={};
  for(const k of ['all','get','run'])db[k]=(q,args,cb)=>{
    let x;try{x=sql.prepare(q)[k](...args);}catch(e){cb(e);return;}
    if(k==='run')cb.call(x,null);else cb(null,x);
  };
  const store=atlasStore({db,consentKey:'cloud_texts',consentVersion:'test-v'});
  const ds=createAtlasDrafts({consent:store.currentGrant,commit:store.commit});
  const {draft}=await ds.start('a');
  assert.equal((await ds.start('guest')).ok,false);
  assert.equal((await ds.prepareImage('b',draft)).error,'ATLAS_DRAFT_NOT_FOUND');
  assert.equal((await ds.putImage('a',draft,Buffer.from('not a jpeg'))).error,'ATLAS_JPEG_REQUIRED');
  const grant=await ds.prepareImage('a',draft),token=grant.authorization.split(' ')[1];
  const uploaded=await ds.uploadImage(token,jpeg);
  assert.equal(uploaded.ok,true,JSON.stringify(uploaded));
  assert.equal((await ds.uploadImage(token,jpeg)).error,'ATLAS_UPLOAD_EXPIRED');
  const p=make(),page=p.sections[0].pages[0];
  page.image_ref=uploaded.image_ref;page.blocks[1].image_ref=uploaded.image_ref;
  const v=await ds.validate('a',draft,p);
  assert.equal(v.ok,true);
  assert.deepEqual((await store.list('a')).atlases,[]);
  assert.equal((await ds.finish('b',draft,v.fingerprint)).ok,false);
  assert.equal((await ds.finish('a',draft,'different')).error,'ATLAS_VALIDATION_CHANGED');
  const ready=await ds.finish('a',draft,v.fingerprint);
  assert.equal(ready.status,'READY');
  assert.equal((await ds.finish('a',draft,v.fingerprint)).idempotent,true);
  assert.equal((await store.list('a')).atlases.length,1);
  assert.deepEqual((await store.list('b')).atlases,[]);
  assert.equal(await store.file('b',ready.id,'index'),null);
  assert.equal(await store.file('b',ready.id,'image',uploaded.sha256),null);
  assert.deepEqual(await store.file('a',ready.id,'image',uploaded.sha256),jpeg);
  assert.equal((await store.file('a',ready.id,'section','intro')).private_context[0].glosses.length,2);
  assert.equal((await store.file('a',ready.id,'search')).schema,'linguistpro.atlas-search.1');
  const again=await ds.start('a'),img2=await ds.putImage('a',again.draft,jpeg);
  page.image_ref=img2.image_ref;page.blocks[1].image_ref=img2.image_ref;
  const rv=await ds.validate('a',again.draft,p);
  assert.equal((await ds.finish('a',again.draft,rv.fingerprint)).id,ready.id);
  const orphan=(await ds.start('a')).draft;
  sql.exec("INSERT INTO consent_records VALUES (3,'a','cloud_texts','test-v',0,'2026-12-11')");
  assert.equal((await store.list('a')).atlases.length,0);
  assert.equal(await store.file('a',ready.id,'image',uploaded.sha256),null);
  assert.equal(sql.prepare('SELECT count(*) AS n FROM assistant_personal_atlases').get().n,0);
  sql.close();
});


test('personal atlas HTTP routes enforce session and serve only authorized private resources',async t=>{
  const express=require('express');
  const {install}=require('../assistant/routes');
  const sql=new DatabaseSync(':memory:');
  sql.exec("CREATE TABLE users(id TEXT PRIMARY KEY); INSERT INTO users VALUES('a'),('b'); CREATE TABLE consent_records(id INTEGER PRIMARY KEY, user_id TEXT, consent_key TEXT, consent_version TEXT, granted INTEGER, created_at TEXT); INSERT INTO consent_records VALUES (1,'a','cloud_texts','test-v',1,'2026-12-10'),(2,'b','cloud_texts','test-v',1,'2026-12-10');");
  sql.exec(readFileSync(join(__dirname,'../migrations/129_assistant_personal_atlases.sql'),'utf8'));
  const db={};for(const k of ['all','get','run'])db[k]=(q,args,cb)=>{try{const v=sql.prepare(q)[k](...args);if(k==='run')cb.call(v,null);else cb(null,v);}catch(e){cb(e);}};
  const privateStore=atlasStore({db,consentKey:'cloud_texts',consentVersion:'test-v'});
  const ds=createAtlasDrafts({consent:privateStore.currentGrant,commit:privateStore.commit});
  const {draft}=await ds.start('a'), uploaded=await ds.putImage('a',draft,jpeg), p=make();
  const pg=p.sections[0].pages[0];pg.image_ref=uploaded.image_ref;pg.blocks[1].image_ref=uploaded.image_ref;
  const ready=await ds.finish('a',draft,(await ds.validate('a',draft,p)).fingerprint);
  const app=express();
  install(app,{db,origin:()=> 'http://127.0.0.1',requireUser:(req,res)=>{
    if(!['a','b'].includes(req.get('Test-Owner'))){res.status(401).json({error:'AUTH_REQUIRED'});return null;}
    return {user:{id:req.get('Test-Owner')}};
  },requireCsrf:(req,res)=>{if(req.get('Test-CSRF')==='ok')return true;res.status(403).json({error:'CSRF_REQUIRED'});return false;},artifacts:{CONSENT_KEY:'cloud_texts',REQUIRED_CONSENT_VERSION:'test-v',hasConsentVersioned:async()=>({ok:true})}});
  const server=await new Promise((resolve,reject)=>{const s=app.listen(0,'127.0.0.1',()=>resolve(s));s.on('error',reject);});
  t.after(()=>{server.close();sql.close();});
  const b='http://127.0.0.1:'+server.address().port+'/api/me/assistant/atlases';
  const get=(suffix='',user)=>fetch(b+suffix,{headers:user?{'Test-Owner':user}:{}});
  const guest=await get('/'+ready.id+'/index.json');
  assert.equal(guest.status,401);
  assert.equal(guest.headers.get('Cache-Control'),'private, no-store');
  assert.equal((await get('/'+ready.id+'/images/'+uploaded.sha256,'b')).status,404);
  assert.equal((await get('/'+ready.id+'/search.json','b')).status,404);
  assert.equal((await get('', 'b').then(r=>r.json())).atlases.length,0);
  const localPackage={package:p,images:{[uploaded.image_ref]:jpeg.toString('base64')}};
  const send=(csrf,body=localPackage,user='a')=>fetch(b+'/import',{method:'POST',headers:{
    'Content-Type':'application/json',...(user?{'Test-Owner':user}:{}),...(csrf?{'Test-CSRF':csrf}:{})},body:JSON.stringify(body)});
  assert.equal((await send(null)).status,403);
  assert.equal((await send('ok',localPackage,null)).status,401);
  assert.equal((await send('ok',{...localPackage,images:{}})).status,400);
  const imported=await send('ok');
  assert.equal(imported.status,201);
  assert.equal((await imported.json()).id,ready.id);
  const section=await get('/'+ready.id+'/sections/intro.json','a');
  assert.equal(section.status,200);
  assert.equal((await section.json()).pages[0].page,3);
  const image=await get('/'+ready.id+'/images/'+uploaded.sha256,'a');
  assert.equal(image.headers.get('Content-Type'),'image/jpeg');
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),jpeg);
});

const {SCHEMA_V2}=require('../assistant/personalAtlas');
const box=[20,60,9000,9500];
const photo='33333333-abcd-1234-abcd-1234567890ab';
function makeV2(){
  const p=make();p.schema=SCHEMA_V2;p.source.pages_total=4;
  const page=p.sections[0].pages[0];
  const table=page.blocks.find(b=>b.type==='table'), figure=page.blocks.find(b=>b.type==='figure');
  figure.placement='reference';figure.following_ref=table.id;
  page.blocks.splice(page.blocks.indexOf(figure),1);page.blocks.push(figure);
  table.summary={head:[bi()],rows:[[bi()]]};
  table.profiles=[{row:0,image_ref:photo,alt:bi('חתך','Профиль')}];
  figure.regions=[{id:'mark-one',bbox:[100,200,500,800],label:bi(),targets:[table.id]}];
  p.sections[0].pages.unshift({number:2,image_ref:image,reference:true,blocks:[]});
  p.coverage=[
    {number:1,status:'omitted',reason:'handwritten',objects:[]},
    {number:2,status:'reference',objects:[]},
    {number:3,status:'translated',objects:page.blocks.filter(b=>b.origin==='source').map(b=>({id:b.id,type:b.type,bbox:box}))},
    {number:4,status:'omitted',reason:'outside_scope',objects:[]},
  ];
  return p;
}
function badV2(edit, code){
  const p=makeV2();edit(p,p.sections[0].pages[1]);
  const r=atlasPreflight(p);
  assert.equal(r.ok,false);
  assert(r.errors.some(e=>e.code===code),JSON.stringify(r.errors));
}
test('v2 accounts for omitted, reference and translated source leaves and source objects',()=>{
  const x=atlasPreflight(makeV2());
  assert.equal(x.ok,true,JSON.stringify(x));
  assert.deepEqual(x.counts,{sections:1,pages:2,blocks:5,learning_rows:1,tokens:2,terms:1,source_leaves:4,
    translated_pages:1,reference_pages:1,omitted_pages:2,source_objects:4});
  assert.deepEqual(x.asset_refs,[image,photo]);
  badV2(p=>p.coverage.pop(),'COVERAGE_INCOMPLETE');
  badV2(p=>delete p.coverage[0].reason,'OMISSION_REASON_REQUIRED');
  badV2(p=>p.sections[0].pages.shift(),'SOURCE_PAGE_NOT_DELIVERED');
  badV2(p=>{p.coverage[1].status='omitted';p.coverage[1].reason='unreadable'},'PAGE_OUTSIDE_LEDGER');
  badV2(p=>p.coverage[2].objects[0].bbox=[80,0,20,200],'SOURCE_OBJECT_INVALID');
  badV2(p=>p.coverage[2].objects.push({id:'unread-table',type:'table',bbox:box}),'DECLARED_SOURCE_OBJECT_MISSING');
  badV2((p,page)=>page.blocks[0].id='substitution','SOURCE_OBJECT_NOT_IN_LEDGER');
});
test('v2 projects compact native tables before expandable source, safe pins and private images',()=>{
  const id='pa-'+'c'.repeat(24), base='/api/me/assistant/atlases/'+id+'/images/';
  const p=makeV2(),r=projectPersonalAtlas(p,id,v=>base+(v===image?'a':'b').repeat(64));
  assert.equal(r.ok,true,JSON.stringify(r));
  const s=r.sections.get('intro'), page=s.pages[1];
  assert.equal(r.index.source_coverage.omitted_pages,2);
  assert.equal(r.index.source_coverage.entries[0].reason,'handwritten');
  assert.equal(page.source_objects[0].id,'force');
  assert(page.sequence.indexOf('units:summary')<page.sequence.indexOf('units'));
  assert(page.sequence.indexOf('units')<page.sequence.indexOf('sketch'));
  assert.equal(page.figures[0].is_table,true);
  assert.deepEqual(page.figures[0].regions[0].links,['units']);
  assert.equal(page.tables.find(t=>t.id==='units').cells.find(c=>c.figure_images).figure_images[0].crop,base+'b'.repeat(64));
  badV2((_p,pg)=>pg.blocks.unshift(pg.blocks.pop()),'NATIVE_BLOCK_MUST_PRECEDE_SCAN');
  badV2((_p,pg)=>pg.blocks.find(b=>b.id==='sketch').regions[0].targets=['foreign-page'],'FIGURE_TARGET_NOT_FOUND');
  badV2((_p,pg)=>pg.blocks.find(b=>b.id==='units').profiles[0].image_ref='https://remote/image.jpg','TABLE_PROFILE_INVALID');
  badV2((_p,pg)=>pg.blocks.find(b=>b.id==='units').summary.rows[0].push(bi()),'TABLE_SUMMARY_INVALID');
});
test('v2 split parts are connection-and-owner scoped, incomplete drafts invisible and stale validations rejected',async()=>{
  let commits=0;
  const ds=createAtlasDrafts({consent:async()=> 'grant',commit:async (_u,p)=>{
    commits++;assert.equal(p.connection,'a-connection');return {ok:true,status:'READY',url:'/private'};}});
  try{
    const {draft}=await ds.start('a','a-connection');
    const u=await ds.putImage('a',draft,jpeg,'a-connection');
    const p=makeV2(), raw=p.sections[0].pages[1];
    p.sections[0].pages.forEach(page=>{page.image_ref=u.image_ref;});
    raw.blocks.find(b=>b.type==='figure').image_ref=u.image_ref;
    raw.blocks.find(b=>b.type==='table').profiles[0].image_ref=u.image_ref;
    const {sections,...header}=p;
    const one={part:0,total:3,patch:header};
    const two={part:1,total:3,patch:{section:{...sections[0],pages:[sections[0].pages[0]]}}};
    const three={part:2,total:3,patch:{section:{...sections[0],pages:[raw]}}};
    assert.equal((await ds.stagePart('b',draft,one,'b-connection')).error,'ATLAS_DRAFT_NOT_FOUND');
    assert.equal((await ds.stagePart('a',draft,one,'second-agent')).error,'ATLAS_DRAFT_NOT_FOUND');
    assert.equal((await ds.prepareImage('a',draft,'second-agent')).error,'ATLAS_DRAFT_NOT_FOUND');
    assert.equal((await ds.stagePart('a',draft,three,'a-connection')).received,1);
    assert.deepEqual((await ds.validate('a',draft,undefined,'a-connection')).missing,[0,1]);
    assert.equal((await ds.stagePart('a',draft,one,'a-connection')).received,2);
    assert.equal((await ds.stagePart('a',draft,one,'a-connection')).idempotent,true);
    assert.equal((await ds.stagePart('a',draft,two,'a-connection')).received,3);
    const a=await ds.validate('a',draft,undefined,'a-connection');
    assert.equal(a.ok,true,JSON.stringify(a));
    assert.equal(commits,0);
    const replacement=structuredClone(three);replacement.patch.section.pages[0].blocks[0].ru='Сила действует';
    assert.equal((await ds.stagePart('a',draft,replacement,'a-connection')).ok,true);
    assert.equal((await ds.finish('a',draft,a.fingerprint,'a-connection')).error,'ATLAS_VALIDATION_CHANGED');
    const next=await ds.validate('a',draft,undefined,'a-connection');
    assert.equal(next.ok,true,JSON.stringify(next));
    assert.notEqual(a.fingerprint,next.fingerprint);
    assert.equal((await ds.finish('a',draft,next.fingerprint,'second-agent')).error,'ATLAS_DRAFT_NOT_FOUND');
    assert.equal((await ds.finish('a',draft,next.fingerprint,'a-connection')).status,'READY');
    assert.equal((await ds.finish('a',draft,next.fingerprint,'a-connection')).idempotent,true);
    assert.equal(commits,1);
    const closed=await ds.start('a','retired');ds.retireConnections(['retired']);
    assert.equal((await ds.stagePart('a',closed.draft,one,'retired')).error,'ATLAS_DRAFT_NOT_FOUND');
  }finally{ds.dispose();}
});

test('standard personal MCP creates v2 private atlas for a member and rejects other bearer or retired connection',async t=>{
  const express=require('express');
  const {installAssistantMcp}=require('../assistant/mcp');
  const sql=new DatabaseSync(':memory:');
  sql.exec(`CREATE TABLE users(id TEXT PRIMARY KEY);
    INSERT INTO users VALUES ('a'),('b');
    CREATE TABLE consent_records(id INTEGER PRIMARY KEY, user_id TEXT, consent_key TEXT, consent_version TEXT, granted INTEGER, created_at TEXT);
    INSERT INTO consent_records VALUES (1,'a','cloud_texts','test-v',1,'2026-12-10'),(2,'b','cloud_texts','test-v',1,'2026-12-10');
    CREATE TABLE assistant_connections(user_id TEXT,connection_id TEXT,scope TEXT,revoked_at TEXT);
    INSERT INTO assistant_connections VALUES ('a','a1','orders',NULL),('b','b1','orders',NULL),('a','a2','orders',NULL);`);
  sql.exec(readFileSync(join(__dirname,'../migrations/129_assistant_personal_atlases.sql'),'utf8'));
  const db={};
  for(const k of ['all','get','run'])db[k]=(q,args,cb)=>{try{const v=sql.prepare(q)[k](...args);if(k==='run')cb.call(v,null);else cb(null,v);}catch(e){cb(e);}};
  const store=atlasStore({db,consentKey:'cloud_texts',consentVersion:'test-v'});
  const ds=createAtlasDrafts({consent:store.currentGrant,commit:store.commit});
  const app=express();
  let origin;
  installAssistantMcp(app,{origin:()=>origin,atlasDrafts:ds,oauth:{verifyBearer:async req=>{
    const bearer=req.get('authorization');
    return /^Bearer (a1|a2|b1)$/.test(bearer||'')?{user_id:bearer[7],connection_id:bearer.slice(7),client_name:'personal-test'}:null;
  }},work:{}});
  const server=await new Promise(r=>{const s=app.listen(0,'127.0.0.1',()=>r(s));});
  origin='http://127.0.0.1:'+server.address().port;
  t.after(()=>{server.close();ds.dispose();sql.close();});
  async function call(name,args,who='a1'){
    const res=await fetch(origin+'/mcp/assistant',{method:'POST',headers:{authorization:'Bearer '+who,accept:'application/json, text/event-stream',
      'content-type':'application/json','mcp-protocol-version':'2025-11-25'},
      body:JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/call',params:{name,arguments:args}})});
    assert.equal(res.status,200);
    const raw=await res.text();
    const payload=raw.startsWith('event:')?JSON.parse(raw.split(/\r?\n/).filter(x=>x.startsWith('data:')).at(-1).slice(5)):JSON.parse(raw);
    return payload.result?.structuredContent || payload;
  }
  const {draft}=await call('start_personal_atlas',{});
  const ticket=await call('prepare_personal_atlas_image_upload',{draft});
  assert.equal(ticket.upload_url,origin+'/api/assistant/personal-atlas-image');
  const file=await ds.uploadImage(ticket.authorization.split(' ')[1],jpeg);
  assert.equal(file.ok,true);
  const p=makeV2(),pg=p.sections[0].pages[1];
  for(const page of p.sections[0].pages)page.image_ref=file.image_ref;
  pg.blocks.find(b=>b.type==='figure').image_ref=file.image_ref;
  pg.blocks.find(b=>b.type==='table').profiles[0].image_ref=file.image_ref;
  const {sections,...header}=p;
  const headerPart={draft,total:2,part:0,patch:header};
  const bodyPart={draft,total:2,part:1,patch:{section:sections[0]}};
  assert.equal((await call('submit_personal_atlas_part',headerPart,'b1')).error,'ATLAS_DRAFT_NOT_FOUND');
  assert.equal((await call('submit_personal_atlas_part',headerPart,'a2')).error,'ATLAS_DRAFT_NOT_FOUND');
  assert.equal((await call('submit_personal_atlas_part',headerPart)).received,1);
  assert.equal((await call('submit_personal_atlas_part',bodyPart)).received,2);
  const v=await call('validate_personal_atlas',{draft});
  assert.equal(v.counts.omitted_pages,2,JSON.stringify(v));
  assert.equal((await store.list('a')).atlases.length,0);
  const r=await call('finish_personal_atlas',{draft,fingerprint:v.fingerprint});
  assert.equal(r.status,'READY',JSON.stringify(r));
  assert.match(r.url,/library\.html\?personal_atlas=pa-/);
  assert.equal((await store.list('a')).atlases.length,1);
  assert.equal((await store.list('b')).atlases.length,0);
  assert.equal(await store.file('b',r.id,'index'),null);
  assert.equal(await store.file('b',r.id,'image',file.sha256),null);
  assert.equal((await store.file('a',r.id,'index')).source_coverage.source_leaves,4);
  sql.exec("UPDATE assistant_connections SET revoked_at='2026-12-14' WHERE connection_id='a1'");
  assert.equal((await store.commit('a',{connection:'a1',grant:'1',payload:p,assets:new Map()})).error,'ATLAS_CONNECTION_RETIRED');
});
