'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs');
const crypto=require('node:crypto'),path=require('node:path');
const {fixture}=require('./helpers/publicSearchFixture.cjs');
const {createPublicDirectory}=require('../assistant/publicDirectory');
const Practice=require('../assistant/publicPractice');
const {createPublicationAgentRightsRepo}=require('../db/publicationAgentRightsRepo');
const base='https://example.org',sha=data=>crypto.createHash('sha256').update(data).digest('hex');
async function setup(t) {
  const f=await fixture();t.after(f.dispose);
  await f.sql('CREATE TABLE published_corpus_agent_rights_facts(fact_seq INTEGER PRIMARY KEY, allowed INTEGER,edition_id TEXT,target_kind TEXT,target_id TEXT,use_class TEXT)');
  await f.sql('CREATE TABLE physics_task_resources(current_revision_id TEXT,corpus_id TEXT,public_work_id TEXT,status TEXT)');
  await f.sql('CREATE TABLE physics_task_resource_revisions(revision_id TEXT,edition_id TEXT,edition_item_id TEXT,work_snapshot_sha256 TEXT)');
  await f.sql('CREATE TABLE physics_task_resource_rights_facts(revision_id TEXT,allowed INTEGER,permission TEXT,created_at TEXT,fact_id TEXT)');
  await f.sql('CREATE TABLE dot_corpora(corpus_id TEXT,status TEXT)');
  await f.sql('CREATE TABLE dot_corpus_volumes(corpus_id TEXT,volume_no INTEGER,pub_slug TEXT)');
  await f.sql('CREATE TABLE dot_corpus_materials(corpus_id TEXT,volume_no INTEGER,public_work_id TEXT,status TEXT)');
  await f.sql("ALTER TABLE published_corpus_editions ADD COLUMN corpus_id TEXT DEFAULT 'cid'");
  const grant=(n,kind,ok=1)=>f.sql("INSERT INTO published_corpus_agent_rights_facts(allowed,edition_id,target_kind,target_id,use_class) VALUES(?,'e','EDITION_ITEM',?,?)",[ok,'item-'+n,kind]);
  const rights=createPublicationAgentRightsRepo({db:f.db});
  const options={dataDir:f.dir,localDir:f.dir,rights:()=>rights,getIndex:()=>({version:1,ready:[]})};
  return {...f,grant,options,d:createPublicDirectory(options)};
}
test('assistant public catalog requires discovery and checks current text rights again after discovery',async t=>{
  const f=await setup(t);
  const {hash}=await f.insert(1);
  await f.sql("UPDATE published_corpora SET slug='study-songs', title='Учебные песни'");
  const search=()=>f.d.search({kind:'song'},base);
  const read=id=>f.d.fragment({material_id:id,line:2,count:2},base);
  assert.deepEqual((await search()).items,[]);
  await f.grant(1,'DISCOVER');
  const a=(await search()).items[0];
  assert.equal(a.fragment_available,false);
  assert.equal(new URL(a.url).searchParams.get('public_snapshot'),hash);
  assert.equal((await read(a.material_id)).ok,false);
  await f.grant(1,'DERIVATIVE_TEXT');await f.grant(1,'SOURCE_BINARY');
  assert.equal((await read(a.material_id)).ok,false);
  await f.grant(1,'SOURCE_TEXT');
  const b=(await search()).items[0];
  assert.equal(b.fragment_available,true);
  const got=await read(b.material_id);
  assert.equal(got.lines.length,2);
  assert.equal(got.lines[0].line,2);
  assert.match(got.lines[0].hebrew,/תודה/);
  assert.equal(got.next_line,4);
  assert.equal(got.simplify,undefined);
  const easier=await f.d.fragment({material_id:b.material_id,line:2,count:2,level:'alef'},base);
  assert.deepEqual(easier.lines,got.lines);
  assert.deepEqual([easier.simplify.level,easier.simplify.lines.map(x=>x.line)],['alef',[2,3]]);
  assert.match(easier.instruction,/simplified version, not the original/);
  assert.equal((await f.d.fragment({material_id:b.material_id,level:'vav'},base)).ok,false);
  assert.doesNotMatch(JSON.stringify(got),/UNLISTED_SOURCE|source_meta|gloss|audio|asset_key|order_id/);
  await f.grant(1,'SOURCE_TEXT',0);
  assert.equal((await read(b.material_id)).ok,false);
  await f.grant(1,'SOURCE_TEXT');await f.grant(1,'DISCOVER',0);
  assert.deepEqual((await search()).items,[]);
  assert.equal((await read(b.material_id)).ok,false);
  await f.grant(1,'DISCOVER');
  await f.sql("UPDATE published_corpora SET status='WITHDRAWN'");
  assert.equal((await read(b.material_id)).ok,false);
});

test('hidden, absent and deleted dot volumes stay out of public results, even with grants',async t=>{
  const f=await setup(t);await f.insert(0);await f.grant(0,'DISCOVER');await f.grant(0,'SOURCE_TEXT');
  const slug='dot-0123456789ab-v1';
  await f.sql('UPDATE published_corpora SET slug=?,title=?',[slug,'Подготовка к YAEL']);
  const search=async()=> (await f.d.search({query:'Яэль',kind:'lesson'},base)).items;
  assert.deepEqual(await search(),[]);
  await f.sql("INSERT INTO dot_corpora VALUES('d','live')");
  await f.sql("INSERT INTO dot_corpus_volumes VALUES('d',1,?)",[slug]);
  assert.deepEqual(await search(),[]);
  await f.sql("INSERT INTO dot_corpus_materials VALUES('d',1,'work-0','live')");
  const [row]=await search();
  assert.equal(row.kind,'lesson');assert.equal(row.fragment_available,true);
  await f.sql("UPDATE dot_corpora SET status='hidden'");
  assert.deepEqual(await search(),[]);
  assert.equal((await f.d.fragment({material_id:row.material_id},base)).ok,false);
  await f.sql("UPDATE dot_corpora SET status='live'");
  await f.sql("UPDATE dot_corpus_materials SET status='deleted'");
  assert.deepEqual(await search(),[]);
});

test('publication switches, read withdrawal and concurrent revocation invalidate cards and cursors',async t=>{
  const f=await setup(t);
  for(let i=0;i<8;i++){await f.insert(i);await f.grant(i,'DISCOVER');}
  const args={kind:'lesson',limit:3};
  const p1=await f.d.search(args,base);
  assert.equal(p1.items.length,3);assert.ok(p1.next_cursor);
  const p2=await f.d.search({...args,cursor:p1.next_cursor},base);
  assert.equal(new Set([...p1.items,...p2.items].map(x=>x.material_id)).size,6);
  assert.equal((await f.d.search({...args,query:'другое',cursor:p1.next_cursor},base)).ok,false);
  await f.sql("UPDATE published_corpus_edition_items SET public_read_allowed=0 WHERE edition_item_id='item-0'");
  assert.equal((await f.d.search({...args,cursor:p1.next_cursor},base)).error,'CATALOG_CHANGED');
  let calls=0;
  const rights=f.options.rights();
  const d=createPublicDirectory({...f.options,rights:()=>({assistantCatalogItems:async()=>{
    if(++calls===2)await f.sql("UPDATE published_corpora SET current_edition_id='new'");
    return rights.assistantCatalogItems();
  }})});
  assert.equal((await d.search(args,base)).error,'CATALOG_CHANGED');
  assert.deepEqual((await f.d.search(args,base)).items,[]);
});

test('lightweight book discovery supports Russian author aliases and exact live Hebrew editions only',async t=>{
  const f=await setup(t);
  const id='101',folder=path.join(f.dir,'benyehuda','works');
  fs.mkdirSync(folder,{recursive:true});
  const book={library:{texts:[{text_key:'known',source_meta:{public_learning:{edition_id:'old'}},
    rows:[{hebrew_plain:'שלום',hebrew_niqqud:'שָׁלוֹם',russian:'Привет',private:'not included'},{hebrew_plain:'ים',russian:'Море'}]}]}};
  const file=Buffer.from(JSON.stringify(book));fs.writeFileSync(path.join(folder,id+'.json'),file);
  const current={name:id+'.json',textKey:'known',editionId:'old',rows:2,sha256:sha(file)};
  const row={id,title:'עציץ פרחים',author:'חיים נחמן ביאליק',orig_language:'he',genre:'poetry',segments:2,bundle_sha256:current.sha256};
  const d=createPublicDirectory({...f.options,getIndex:()=>({version:13,ready:[row,{...row,id:'222',orig_language:'pl'},{...row,id:'444',segments:70}]}),
    editionFor:num=>num===id?current:null});
  const found=await d.search({query:'короткие стихи Бялика'},base);
  assert.equal(found.items.length,1);
  const item=found.items[0];
  assert.ok(item.fragment_available);
  assert.equal(new URL(item.url).searchParams.get('corpus_work'),id);
  assert.equal((await d.search({kind:'literature',query:'בִּיאָלִיק'},base)).items[0].title,'עציץ פרחים');
  const got=await d.fragment({material_id:item.material_id,count:1},base);
  assert.equal(got.next_line,2);assert.deepEqual(got.lines,[{line:1,hebrew:'שָׁלוֹם',russian:'Привет'}]);
  current.editionId='moved';assert.equal((await d.fragment({material_id:item.material_id},base)).ok,false);
  current.sha256=sha('replaced');
  assert.equal((await d.fragment({material_id:item.material_id},base)).ok,false);
  fs.unlinkSync(path.join(folder,id+'.json'));
  assert.deepEqual((await d.search({kind:'literature'},base)).items,[]);
});

test('only readable translated news is returned, with no source body or editor metadata',async t=>{
  const f=await setup(t);
  const card={tier:'fresh',work_id:'na_'+'b'.repeat(24)+'.a1',readable:true,snapshot_sha256:sha('x'),title_ru:'Открыта новая станция',
    summary_ru:'MUST_NOT_LEAK',selection_note_ru:'OWNER_ONLY',original_url:'untrusted',outlet_id:'example'};
  const news=()=>({list:{list:async opts=>{
    assert.equal(opts.kind,'learn');assert.equal(opts.translatedOnly,true);
    return {items:[{kind:'learn',card},{kind:'slice',card},{kind:'learn',card:{...card,readable:false}}]};
  }},repo:{getCard:async()=>card}});
  const d=createPublicDirectory({...f.options,news});
  const p=await d.search({kind:'news'},base);
  assert.equal(p.items.length,1);assert.equal(p.items[0].fragment_available,false);
  assert.equal(new URL(p.items[0].url).searchParams.get('news'),card.work_id);
  assert.doesNotMatch(JSON.stringify(p),/MUST_NOT_LEAK|OWNER_ONLY|untrusted/);
  card.offloaded=true;
  assert.deepEqual((await d.search({kind:'news'},base)).items,[]);
  card.offloaded=false;card.tier='withdrawn';
  assert.deepEqual((await d.search({kind:'news'},base)).items,[]);
});

test('role links contain only a valid assignment in a new scene, with no grades or learner inputs',async t=>{
  const f=await setup(t);
  for(const [query,id] of [['без сахара','without'],['перенести встречу','postpone'],['שלום','hello'],['תחנה','stop']]) {
    const r=await f.d.search({kind:'practice',query},base);
    assert.equal(r.items[0].lesson_id,id);
  }
  assert.equal((await f.d.search({query:'https://outside.example'},base)).ok,false);
  assert.equal((await f.d.search({query:'интересно',user_id:'private'},base)).ok,false);
  assert.equal((await f.d.search({limit:6},base)).ok,false);
  assert.equal(Practice.start({scene:3},base).ok,false);
  for (const l of Practice.course.lessons) for(let i=0;i<3;i++) {
    const x=Practice.start({lesson_id:l.id,scene:i},base);
    const u=new URL(x.after_conversation.independent_url);
    assert.equal(u.origin,base);assert.equal(u.search,'');
    const task=require('../public/js/practice-language').parseAssignment(Practice.course,u.hash);
    assert.equal(task.lesson,l.id);assert.notEqual(task.scene,i);
  }
});

test('latest news can include a previous edition after midnight, explicit dates never move',async t=>{
  const f=await setup(t);
  const calls=[];
  const news=()=>({list:{list:async input=>{calls.push(input);return {items:[]};}}});
  const d=createPublicDirectory({...f.options,news});
  await d.search({kind:'news'},base);
  assert.match(calls.at(-1).from,/^\d{4}-\d{2}-\d{2}$/);
  await d.search({kind:'news',day:'2026-12-19'},base);
  assert.equal(calls.at(-1).day,'2026-12-19');
  assert.equal(calls.at(-1).from,undefined);
  assert.equal((await d.search({kind:'news',day:'2026-02-30'},base)).ok,false);
  assert.equal((await d.search({kind:'lesson',day:'2026-12-19'},base)).ok,false);
  assert.equal(calls.length,2);
});

test('every public video is listed and readable, up to 20 lines at once. A refusal survives a new edition of the shelf',async t=>{
  const f=await setup(t);
  await f.sql("UPDATE published_corpora SET slug='media-fixture'");
  const {hash}=await f.insert(1,require('./helpers/publicSearchFixture.cjs').publication(1,30));await f.insert(2);
  const list=async()=>(await f.d.search({kind:'video'},base)).items;
  assert.deepEqual((await list()).map(x=>x.fragment_available),[true,true]);
  const id=(await list()).find(x=>x.url.includes('work-1&')).material_id;
  const lines=await f.d.fragment({material_id:id,line:5,count:20},base);
  assert.deepEqual([lines.lines.length,lines.next_line],[20,25]);
  assert.equal((await f.d.fragment({material_id:id,count:21},base)).ok,false);
  assert.deepEqual(await f.d.videoRefs([{slug:'media-fixture',work:'work-1',snapshot:hash},{slug:'media-fixture',work:'work-1',snapshot:'0'.repeat(64)}]),[id,null]);
  // The separate agent interface still needs an explicit permission.
  const key={slug:'media-fixture',editionId:'e',editionItemId:'item-1'},rights=f.options.rights();
  assert.equal(await rights.getTextReadableItem(key),null);
  assert.ok(await rights.getTextReadableItem({...key,assistant:true}));
  // The text of one video is refused, another is hidden, then the shelf gets a new edition.
  await f.grant(1,'SOURCE_TEXT',0);await f.grant(2,'DISCOVER',0);
  await f.sql("INSERT INTO published_corpus_editions VALUES ('e2','2026-12-02',?,2,2,0,0,1,'cid')",['b'.repeat(64)]);
  await f.sql("INSERT INTO published_corpus_edition_items SELECT edition_item_id||'-new','e2',public_work_id,snapshot_sha256,title,creator,position_no,1,1,1,snapshot_json,NULL,NULL,0,0,0,1 FROM published_corpus_edition_items WHERE edition_id='e'");
  await f.sql("UPDATE published_corpora SET current_edition_id='e2'");
  assert.deepEqual((await list()).map(x=>x.fragment_available),[false]);
  assert.equal(await rights.getTextReadableItem({slug:'media-fixture',editionId:'e2',editionItemId:'item-1-new',assistant:true}),null);
  await f.sql("INSERT INTO published_corpus_agent_rights_facts(allowed,edition_id,target_kind,target_id,use_class) VALUES(1,'e2','EDITION_ITEM','item-1-new','SOURCE_TEXT')");
  assert.deepEqual((await list()).map(x=>x.fragment_available),[true]);
});

test('plan comparisons filter by metadata, check current rights and avoid rescanning the catalog for every sample',async t=>{
  const f=await setup(t);
  await f.sql("UPDATE published_corpora SET slug='media-fixture'");
  for(let i=0;i<3;i++){await f.insert(i);await f.grant(i,'DISCOVER');await f.grant(i,'SOURCE_TEXT');}
  const rights=f.options.rights();
  let reads=0;
  const d=createPublicDirectory({...f.options,rights:()=>({...rights,assistantCatalogItems:async()=>{
    reads++;return rights.assistantCatalogItems();
  }})});
  const pool=await d.planCandidates({kind:'video',score:item=>item.work==='work-2'?-1:0},base);
  assert.equal(pool.items.length,2);
  assert.equal(reads,1);
  for(const item of pool.items){
    const evidence=await pool.inspect(item.material_id);
    assert.equal(evidence.duration_seconds,8);
    assert.equal(evidence.rows.length,4);
  }
  assert.equal(reads,1);
  await f.grant(1,'SOURCE_TEXT',0);await f.grant(0,'DISCOVER',0);
  assert.equal((await d.currentPlanItems(pool.items,base)).size,0);
  assert.equal(reads,2);
});

test('material exclusions are applied before the result cap',async t=>{
  const h=await setup(t);
  for(let i=0;i<16;i++){await h.insert(i);await h.grant(i,'DISCOVER');}
  const first=await h.d.planCandidates({kind:'lesson',score:()=>2},base);
  const shown=new Set(first.items.map(x=>x.material_id));
  const second=await h.d.planCandidates({kind:'lesson',score:()=>2,accept:x=>!shown.has(x.material_id)},base);
  assert.equal(shown.size,12);
  assert.equal(second.items.length,4);
  assert.ok(second.items.every(x=>!shown.has(x.material_id)));
});