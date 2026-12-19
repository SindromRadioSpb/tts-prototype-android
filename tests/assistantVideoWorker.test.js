const test=require('node:test'),assert=require('node:assert/strict'),initSqlJs=require('sql.js');
const key='assistant:ao_'+'1'.repeat(24);
async function fixture(){
  const {Database}=await initSqlJs(),db=new Database();
  db.run(`CREATE TABLE texts(id TEXT,text_key TEXT,updated_at TEXT,source_meta_json TEXT,is_archived INTEGER);
    CREATE TABLE sentences(id TEXT,text_id TEXT,order_index INTEGER,he_plain TEXT,he_niqqud TEXT,ru TEXT,translit TEXT,translit_ru TEXT,edit_meta_json TEXT,meta_json TEXT,translation_provider TEXT,translation_meta_json TEXT);
    CREATE TABLE studio_learning_materials(text_id TEXT);
    CREATE TABLE bookmarks(sentence_id TEXT,note TEXT);
    INSERT INTO bookmarks VALUES('stable-1','keep');`);
  db.run('INSERT INTO texts VALUES(?,?,?,?,0)',['lesson',key,'before','{}']);
  for(let i=0;i<2;i++)db.run('INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru,translit,translit_ru) VALUES(?,?,?,?,?,?,?,?)',['stable-'+i,'lesson',i,'שלום','שָׁלוֹם','Привет','shalom','шалом']);
  const query=async(sql,args=[])=>{const q=db.prepare(sql);try{q.bind(args);const out=[];while(q.step())out.push(q.getAsObject());return out;}finally{q.free();}};
  const cols='id,order_index,he_plain,he_niqqud,ru,translit,translit_ru,edit_meta_json,meta_json,translation_provider,translation_meta_json';
  const records=await query('SELECT '+cols+' FROM sentences ORDER BY order_index');
  const request={id:'lesson',key,updatedAt:'before',sourceMeta:'{}',version:JSON.stringify(records.map(r=>cols.split(',').map(k=>r[k]??null))),nextMeta:'{"revision":2}',at:'after',rows:[{order_index:0,hebrew_plain:'בוקר טוב',hebrew_niqqud:'בֹּקֶר טוֹב',russian:'Доброе утро',translit:'boker tov',translit_ru:'бокер тов'}]};
  const {applyAssistantVideoEdit}=await import('../public/db/assistant-video-edit.mjs');
  const ops={query,run:async(s,a)=>db.run(s,a),exec:async s=>db.run(s),inTransaction:()=>false};
  return {db,query,request,ops,apply:extra=>applyAssistantVideoEdit({request,...ops,...extra})};
}
test('worker atomically keeps sentence IDs and rejects a changed predecessor',async()=>{
  const f=await fixture(),before=await f.query('SELECT * FROM sentences WHERE order_index=1');
  assert.equal(await f.apply(),'applied');
  assert.deepEqual(await f.query('SELECT * FROM sentences WHERE order_index=1'),before);
  assert.deepEqual(await f.query('SELECT id,he_plain FROM sentences WHERE order_index=0'),[{id:'stable-0',he_plain:'בוקר טוב'}]);
  assert.deepEqual(await f.query('SELECT * FROM bookmarks'),[{sentence_id:'stable-1',note:'keep'}]);
  assert.equal(await f.apply(),'stale');f.db.close();
});
test('a late failure rolls back text and timing together; concurrent editorial data survives',async()=>{
  const f=await fixture(),before=await f.query('SELECT * FROM sentences');
  await assert.rejects(f.apply({run:async(s,a)=>{if(s.startsWith('UPDATE texts'))throw Error('injected disk failure');return f.ops.run(s,a);}}),/injected disk failure/);
  assert.deepEqual(await f.query('SELECT * FROM sentences'),before);
  assert.equal((await f.query('SELECT updated_at FROM texts'))[0].updated_at,'before');
  f.db.run("UPDATE sentences SET ru='my new translation' WHERE order_index=0");
  assert.equal(await f.apply(),'stale');assert.equal((await f.query('SELECT ru FROM sentences WHERE order_index=0'))[0].ru,'my new translation');f.db.close();
});
