const test=require('node:test'),a=require('node:assert/strict');
const sha='8'.repeat(64),slug='physics-year1-problems', id='work-'+'a'.repeat(24), card={public_work_id:id,snapshot_sha256:sha};
const layer={schema:'word-gloss-ai-layer-v1',rows:[{order_index:0,key:'actual-key',glosses:[{gloss:'пример'}]}]};
const full={schema:'physics-year1-condition-context-v1',slug,works:{[id]:{snapshot_sha256:sha,layer}}};
const path='../public/js/corpus-materialize.js';
function instance({existing=true,doc=full,offline=false}={}){
 delete require.cache[require.resolve(path)];
 const m=require(path); const calls=[]; let saved=existing,notes=['note']; const rows=[{id:930,text:'דוגמה'}];
 const deps={db:{
   dbQuery:async (sql)=>{a.match(sql,/SELECT/);return saved?[{id:74}]:[]},
   getSentences:async (id)=>{a.equal(id,74);return rows;},
   importBundle:async (bundle,options)=>{calls.push(['import',bundle]);a.deepEqual(options,{mode:'skip'});saved=true;return{}},
 },Adapter:{localTextKey:()=> 'kept',prepareImportBundle:(x)=>x},WordGlossAI:{remember:async(l,r)=>{calls.push(['remember',l]);a.equal(r,rows);return{stored:1,rejected:0};}},
 fetch:async(url,options)=>{
   if(url.startsWith('/data/')){calls.push(['sidecar',url]);if(offline)throw Error('offline');a.equal(options.cache,'force-cache');return{ok:true,json:async()=>doc};}
   calls.push(['snapshot',url]);return{ok:true,json:async()=>({item:{snapshot_sha256:sha},plain:'unchanged'})};
 }};
 return {m,deps,calls,notes,rows};
}
test('existing work keeps local id and notes; same sidecar fetched once',async()=>{
 const {m,deps,calls,notes}=instance();
 a.deepEqual(await m.ensurePublicWork(slug,card,deps),{localId:74,imported:false,wordGlossAi:{stored:1,rejected:0}});
 await m.ensurePublicWork(slug,card,deps);
 a.deepEqual(calls.map(c=>c[0]),['sidecar','remember','remember']);a.deepEqual(notes,['note']);
});
test('a fresh work imports its untouched snapshot before applying the layer',async()=>{
 const {m,deps,calls}=instance({existing:false});
 const r=await m.ensurePublicWork(slug,card,deps);a.equal(r.imported,true);a.equal(r.localId,74);
 a.deepEqual(calls.map(c=>c[0]),['snapshot','import','sidecar','remember']);
 a.deepEqual(calls[1][1],{item:{snapshot_sha256:sha},plain:'unchanged'});
});
test('missing/mismatched supplement leaves original work available',async()=>{
 for(const config of [{offline:true},{doc:null},{doc:{...full,works:{[id]:{...full.works[id],snapshot_sha256:'9'.repeat(64)}}}}]){
   const {m,deps,calls}=instance(config);
   a.deepEqual(await m.ensurePublicWork(slug,card,deps),{localId:74,imported:false});
   a.deepEqual(calls.map(c=>c[0]),['sidecar']);
 }
});
test('another corpus never requests the supplement',async()=>{
 const {m,deps,calls}=instance();
 a.deepEqual(await m.ensurePublicWork('other',card,deps),{localId:74,imported:false});a.deepEqual(calls,[]);
});
test('stale navigation never adds a layer',async()=>{
 const {m,deps,calls}=instance();let trail=0;
 a.equal(await m.ensurePublicWork(slug,card,deps,{isCurrent:()=>++trail<2}),null);
 a.deepEqual(calls.map(c=>c[0]),['sidecar']);
});
test('shipped supplement covers exactly 74 unchanged snapshot identities and 425 distinct condition rows',()=>{ const x=require('../public/data/physics-year1-condition-context-v1.json');a.equal(x.schema,full.schema);a.equal(x.slug,slug);a.equal(x.edition_id,'ed_c345975244ff7bd33d86fcb9');const entries=Object.entries(x.works);a.equal(entries.length,74);let seen=0;for(const [id,w] of entries){a.match(id,/^work-[a-f0-9]{24}$/);a.match(w.snapshot_sha256,/^[a-f0-9]{64}$/);a.equal(w.layer.schema,'word-gloss-ai-layer-v1');a(w.layer.rows.length>0);w.layer.rows.forEach((r,i)=>{a.equal(r.order_index,i);a(r.key&&r.glosses.length&&r.glosses.every(g=>g.gloss&&g.gloss.trim()));for(const m of r.mwe||[]){a(m.from>=0&&m.to>=m.from&&m.to<r.glosses.length&&m.gloss.trim());}seen++;});}a.equal(seen,425);});

test('Room, Dictionary, integrity manifest, and service worker agree on context loader cache key',()=>{const fs=require('node:fs'),path=require('node:path'),v=require('./helpers/releaseLock');const file=p=>fs.readFileSync(path.join(__dirname,'..',p),'utf8');const room=file('public/library.html'),sw=file('public/sw.js'),server=file('server.js'), studio=file('public/index.html');v.lockstepVersion({studio,room,sw});const loader='/js/corpus-materialize.js',url=v.requestedUrl(room,loader);a.equal(url,v.requestedUrl(file('public/dictionary.html'),loader));v.assertPrecachedExactly(url,{sw,server});});
