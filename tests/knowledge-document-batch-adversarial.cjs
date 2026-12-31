'use strict';
// Synthetic whole-document order adversarial fixtures. No real accounts, source files or providers.
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),crypto=require('node:crypto');
const sql=require('../db/sqlite');
const sha=s=>crypto.createHash('sha256').update(s).digest('hex');
const base={ownerId:'alice',documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',sha256:sha('synthetic source'),title:'Synthetic document'};
const HE='\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd';
const page=(n,txt=HE)=>({...base,n:n-1,anchor:'pdf:'+n,physical:n,revision:2,text:txt});
async function plan(pages=[page(1),page(2,HE+' 2')],opts={}){
 const {createDocumentPlan}=await import('../public/js/knowledge/document-plan.mjs');
 return createDocumentPlan({...base,...opts,count:pages.length,pages});
}
function rehash(p){const {planId,...rest}=p;p.planId=sha(JSON.stringify(rest));return p;}
function createBody(p,extras={}){return {plan:p,confirmed:true,acceptGaps:true,privateLesson:true,...extras};}
function parts(p,pages){return p.chunks.map(c=>({chunkId:c.id,text:pages[c.index].text.slice(c.start,c.end)}));}
let counter=0;
async function fixture(){
 await sql.initDb(':memory:');const db=sql.getDb();
 const exec=q=>new Promise((r,j)=>db.exec(q,e=>e?j(e):r()));
 const all=(q,p=[])=>new Promise((r,j)=>db.all(q,p,(e,v)=>e?j(e):r(v)));
 const run=(q,p=[])=>new Promise((r,j)=>db.run(q,p,function(e){e?j(e):r(this);}));
 const migrations=path.join(__dirname,'..','migrations');
 for(const n of [20,23,48,50,105,122,123,124,125,130,143,144,145,147,152,153]){
  const f=fs.readdirSync(migrations).find(x=>x.startsWith(String(n).padStart(3,'0')+'_'));await exec(fs.readFileSync(path.join(migrations,f),'utf8'));
 }
 await exec("INSERT INTO users(id, role) VALUES ('alice','learner'),('bob','learner')");
 let millis=Date.now(),tick=0;
 const current=new Map();
 const grant=async(owner,on=true)=>{const id='grant-'+(++counter);const at=new Date(millis+(++tick)*1000).toISOString();await run('INSERT INTO consent_records(id,user_id,consent_key,granted,consent_version,created_at) VALUES(?,?,?,?,?,?)',[id,owner,'cloud_texts',Number(on),require('../db/learnerArtifactsRepo').REQUIRED_CONSENT_VERSION,at]);current.set(owner,on?id:null);return id;};
 await grant('alice');await grant('bob');
 const {createDocumentOrders}=require('../assistant/documentOrders');
 const repository=createDocumentOrders({db,currentGrant:async owner=>current.get(owner),now:()=>new Date(millis).toISOString()});
 return {repository,grant,all,run,advance(ms){millis+=ms;},close:()=>sql.closeDb()};
}
const parentId=x=>x?.id||x?.documentOrderId||x?.order_id||x?.document_order_id||x?.parent?.id||x?.order?.id;
async function rejected(fn){let ret;try{ret=await fn();}catch(e){assert.ok(e?.message);return;}assert.ok(ret===null||ret===false||ret?.ok===false||ret?.error,'Expected rejection, got '+JSON.stringify(ret));}
test('manifest validation rejects recomputed hashes with invalid ranges, duplicate anchors, counters, owner, or hidden fields',async t=>{
 const h=await fixture();t.after(h.close);const r=h.repository,p=await plan();
 await rejected(()=>r.create('bob',createBody(p)));
 await rejected(()=>r.create('alice',createBody(p,{confirmed:false})));
 await rejected(()=>r.create('alice',createBody(p,{privateLesson:false})));
 const edits=[
  v=>{v.pages[0].path='C:/private';},v=>{v.pages[1].anchor=v.pages[0].anchor;v.pages[1].physical=1;},
  v=>{v.chunks[0].start=1;},v=>{v.chunks.push({...v.chunks[0]});},
  v=>{v.chunks.reverse();},v=>{v.coverage.plannedChars--;},
  v=>{v.chunks[0].id='1'.repeat(64);},v=>{v.pages[0].revision=-1;},
  v=>{v.chunks[0].end=24001;},v=>{v.count++;},v=>{v.chunks[0].rows=1001;},
  v=>{v.chunks[0].rawLines=1001;},v=>{v.chunks[0].anchor='file:/private';},v=>{v.gaps.push({index:0,start:0,end:2,reason:'verified-blank',anchor:'pdf:1',physical:1});}
 ];
 for(const edit of edits){const forged=structuredClone(p);edit(forged);rehash(forged);await rejected(()=>r.create('alice',createBody(forged)));}
 assert.equal((await h.all('SELECT * FROM assistant_orders')).length,0);
});
test('staging idempotency, exact part hashes, owner and complete-commit admission',async t=>{
 const h=await fixture();t.after(h.close);const r=h.repository,pages=[page(1),page(2,HE+' 2')],p=await plan(pages),body=createBody(p),chunks=parts(p,pages);
 const created=await r.create('alice',body),id=parentId(created);assert.ok(id,JSON.stringify(created));
 const again=await r.create('alice',body);assert.equal(parentId(again),id);
 await rejected(()=>r.status('bob',id,{}));await rejected(()=>r.append('bob',id,{parts:[chunks[0]]}));await rejected(()=>r.commit('bob',id,{planId:p.planId}));
 await rejected(()=>r.append('alice',id,{parts:[{...chunks[0],text:HE+' tampered'}]}));
 await rejected(()=>r.append('alice',id,{parts:[{...chunks[0],url:'https://invalid.invalid'}]}));
 await rejected(()=>r.commit('alice',id,{planId:p.planId}));
 await r.append('alice',id,{parts:[chunks[0]]});await r.append('alice',id,{parts:[chunks[0]]});
 await rejected(()=>r.commit('alice',id,{planId:p.planId}));
 assert.equal((await h.all('SELECT * FROM assistant_orders')).length,0,'uncommitted stage leaked to mentor');
 const state=await r.status('alice',id,{});assert.ok(!JSON.stringify(state).includes(HE),'status disclosed plaintext stage');
 await r.append('alice',id,{parts:[chunks[1]]});
 await rejected(()=>r.commit('alice',id,{planId:'0'.repeat(64)}));
 await r.commit('alice',id,{planId:p.planId});await r.commit('alice',id,{planId:p.planId});await r.pump('alice');
 const rows=await h.all('SELECT * FROM assistant_orders');assert.equal(rows.length,2);
 assert.ok(rows.every(x=>x.user_id==='alice'));
 assert.equal(new Set(rows.map(x=>JSON.parse(x.options_json)._knowledge)).size,2);
 assert.ok(!JSON.stringify(await r.status('alice',id,{})).includes(HE));
});
test('revoked grant and cancel prevent future admission; prior children remain unique',async t=>{
 const h=await fixture();t.after(h.close);const r=h.repository,pages=Array.from({length:22},(_,i)=>page(i+1,HE+' '+i)),p=await plan(pages),cs=parts(p,pages);
 const id=parentId(await r.create('alice',createBody(p)));
 for(let i=0;i<cs.length;i+=4)await r.append('alice',id,{parts:cs.slice(i,i+4)});
 await h.grant('alice',false);await rejected(()=>r.commit('alice',id,{planId:p.planId}));
 assert.equal((await h.all('SELECT * FROM assistant_orders')).length,0);
 // Explicit fresh grant cannot silently reuse stale approval unless server supports an explicitly reconfirmed new create.
 await h.grant('alice',true);await rejected(()=>r.commit('alice',id,{planId:p.planId}));
 assert.equal((await h.all('SELECT * FROM assistant_orders')).length,0);
 await r.cancel('alice',id,{planId:p.planId});await rejected(()=>r.resume('alice',id,{planId:p.planId}));await r.pump('alice');
 assert.equal((await h.all('SELECT * FROM assistant_orders')).length,0);
});
test('concurrent pumps obey account capacity and cancellation clears staged and owned queued content',async t=>{
 const h=await fixture();t.after(h.close);const r=h.repository,pages=Array.from({length:24},(_,i)=>page(i+1,HE+' '+i)),p=await plan(pages),cs=parts(p,pages);
 const created=await Promise.all(Array.from({length:4},()=>r.create('alice',createBody(p))));const id=parentId(created[0]);assert.ok(created.every(x=>parentId(x)===id));
 for(let i=0;i<cs.length;i+=4)await r.append('alice',id,{parts:cs.slice(i,i+4)});
 await Promise.all(Array.from({length:8},()=>r.commit('alice',id,{planId:p.planId})));
 await Promise.all(Array.from({length:8},()=>r.pump('alice')));
 assert.equal((await h.all("SELECT * FROM assistant_orders WHERE user_id='alice' AND status IN ('QUEUED','TAKEN')")).length,20);
 const partial=await h.all("SELECT * FROM assistant_document_parts WHERE user_id='alice' AND input_json IS NOT NULL");assert.equal(partial.length,4);
 await r.pause('alice',id,{planId:p.planId});
 // Simulate completion of a confirmed queued child, with no real assistant/learner work.
 const [complete]=await h.all("SELECT order_id FROM assistant_orders WHERE user_id='alice' AND status='QUEUED' LIMIT 1");
 await h.run("UPDATE assistant_orders SET status='READY',inputs_json=NULL,result_key=? WHERE order_id=?",['assistant:'+complete.order_id,complete.order_id]);
 await r.pump('alice');assert.equal((await h.all("SELECT * FROM assistant_document_parts WHERE user_id='alice' AND input_json IS NOT NULL")).length,4);
 await r.cancel('alice',id,{planId:p.planId});await r.pump('alice');
 assert.equal((await h.all("SELECT * FROM assistant_document_parts WHERE user_id='alice' AND input_json IS NOT NULL")).length,0);
 assert.equal((await h.all("SELECT * FROM assistant_orders WHERE user_id='alice' AND status IN ('QUEUED','TAKEN')")).length,0);
 assert.equal((await h.all("SELECT status FROM assistant_orders WHERE order_id=?",[complete.order_id]))[0].status,'READY');
 assert.equal((await h.all("SELECT * FROM assistant_document_orders WHERE id=?",[id]))[0].reserved_bytes,0);
});
test('expired staging, per-account parents, exact quota and no indefinite plaintext',async t=>{
 const h=await fixture();t.after(h.close);const r=h.repository,p=await plan(),p2=await plan([page(1)],{title:'Document B'}),p3=await plan([page(1)],{title:'Document C'}),id=parentId(await r.create('alice',createBody(p)));
 assert.ok(parentId(await r.create('alice',createBody(p2))));
 await rejected(()=>r.create('alice',createBody(p3)));
 const b=await plan([page(1)],{ownerId:'bob'});assert.ok(parentId(await r.create('bob',createBody(b))));
 await r.append('alice',id,{parts:[{chunkId:p.chunks[0].id,text:HE}]});
 h.advance(86400001);await r.pump('alice');
 assert.equal((await h.all('SELECT status,reserved_bytes FROM assistant_document_orders WHERE id=?',[id]))[0].status,'EXPIRED');
 assert.equal((await h.all('SELECT * FROM assistant_document_parts WHERE parent_id=? AND input_json IS NOT NULL',[id])).length,0);
 await rejected(()=>r.commit('alice',id,{planId:p.planId}));assert.equal((await h.all('SELECT * FROM assistant_orders')).length,0);
});
