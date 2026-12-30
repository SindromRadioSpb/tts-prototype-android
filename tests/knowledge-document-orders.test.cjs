'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {fixture,response}=require('./knowledge-lesson-fixture.cjs');
const {validatePlan}=require('../assistant/documentOrders');
const {createHash}=require('node:crypto');
const base='/api/me/assistant/document-orders';
const text='\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd';
async function plan(n=23,ownerId='alice',blank=false){
 const {createDocumentPlan}=await import('../public/js/knowledge/document-plan.mjs');
 return createDocumentPlan({ownerId,documentId:'b2acdc90-1122-4133-a38c-80c2420ec3e9',editionId:'cf50a38d-b888-4f00-8e13-56c3f451b599',sha256:'f'.repeat(64),title:'Synthetic',count:n,
 pages:Array.from({length:n},(_,i)=>({n:i,anchor:'pdf:'+(i+1),physical:i+1,revision:1,text:blank&&i===n-1?'':text,...(blank&&i===n-1?{needsOcr:true}:{})}))});
}
const req=async(h,path='',body,owner='alice',csrf='csrf-'+owner)=>{
 const r=await fetch(h.base+base+path,{method:body===undefined?'GET':'POST',headers:{'x-test-user':owner,'X-LP-CSRF':csrf,'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)})});
 return {http:r.status,...await r.json()};
};
const create=p=>({plan:p,confirmed:true,acceptGaps:true,privateLesson:true});
const part=(p,i)=>({chunkId:p.chunks[i].id,text});
test('durable explicit whole-document staging, idempotent commit, quota, paging and pause/resume',async t=>{
 const h=await fixture();t.after(h.close);const p=await plan();
 assert.ok(validatePlan(p,'alice',true));
 assert.equal((await req(h,'',create(p),'alice','bad')).http,403);
 assert.equal((await req(h,'',create(p),'bob')).http,400);
 const created=await req(h,'',create(p));assert.equal(created.http,201,JSON.stringify(created));
 const {id}=created;assert.equal(created.received,0);assert.equal(created.partsTotal,23);
 assert.equal((await req(h,'/'+id,undefined,'bob')).http,404);
 assert.equal((await req(h,'/'+id+'/commit',{planId:p.planId})).error,'DOCUMENT_PARTS_MISSING');
 assert.equal((await h.repo.list('alice')).length,0);
 assert.equal((await req(h,'/'+id+'/parts',{parts:[{...part(p,0),text:'changed'}]})).http,400);
 assert.equal((await req(h,'/'+id+'/parts',{parts:[part(p,0),part(p,0)]})).http,400);
 for(let i=0;i<p.chunks.length;i+=4){const r=await req(h,'/'+id+'/parts',{parts:p.chunks.slice(i,i+4).map((_,k)=>part(p,i+k))});assert.ok(r.ok,JSON.stringify(r))}
 const again=await req(h,'/'+id+'/parts',{parts:[part(p,0)]});assert.equal(again.received,23);
 assert.equal((await req(h,'',create(p))).id,id);
 const run=await req(h,'/'+id+'/commit',{planId:p.planId});assert.ok(run.ok,JSON.stringify(run));assert.equal(run.counts.QUEUED,20);assert.equal(run.counts.STAGED,3);
 assert.equal((await req(h,'/'+id+'/commit',{planId:p.planId})).id,id);
 const pg=await req(h,'/'+id+'?cursor=20&limit=2');assert.equal(pg.receipts.length,2);assert.equal(pg.nextCursor,22);assert.equal(pg.receipts[0].status,'STAGED');
 const pause=await req(h,'/'+id+'/pause',{planId:p.planId});assert.equal(pause.status,'PAUSED');
 const child=run.receipts[0].order_id;assert.ok(await h.repo.cancel('alice',child));
 assert.equal((await req(h,'/'+id)).counts.STAGED,3);
 const resumed=await req(h,'/'+id+'/resume',{planId:p.planId});assert.equal(resumed.counts.STAGED,2);
 assert.equal(resumed.counts.QUEUED,20);
 const cancel=await req(h,'/'+id+'/cancel',{planId:p.planId});assert.equal(cancel.status,'CANCELLED');
 assert.equal((await h.repo.listOpen('alice')).length,0);
 assert.equal((await req(h,'/'+id+'/resume',{planId:p.planId})).http,409);
 assert.equal((await req(h,'',create(p))).status,'CANCELLED');
 assert.ok(!(JSON.stringify(cancel).includes(text)));
});
test('manifest tampering and revoked grant cannot resume or expose staged work',async t=>{
 const h=await fixture();t.after(h.close);const p=await plan(2,'alice',true);
 assert.equal(validatePlan(p,'alice',false),null);
 const altered=structuredClone(p);altered.pages[0].revision++;
 assert.equal(validatePlan(altered,'alice',true),null);
 const a=await req(h,'',create(p));assert.ok(a.ok,JSON.stringify(a));
 assert.ok((await req(h,'/'+a.id+'/parts',{parts:[part(p,0)]})).ok);
 await h.grant('alice',false);await h.grant('alice',true);
 const status=await req(h,'/'+a.id);assert.equal(status.status,'REVOKED');
 assert.equal(status.received,0);
 assert.equal((await req(h,'/'+a.id+'/commit',{planId:p.planId})).http,409);
 assert.equal((await h.repo.listOpen('alice')).length,0);
 assert.equal((await req(h,'',create(p))).status,'REVOKED');
});

test('actual private child delivery advances parent to COMPLETE and reuses exact lesson',async t=>{
 const h=await fixture();t.after(h.close);const p=await plan(1);
 const a=await req(h,'',create(p));await req(h,'/'+a.id+'/parts',{parts:[part(p,0)]});
 const committed=await req(h,'/'+a.id+'/commit',{planId:p.planId});assert.equal(committed.counts.QUEUED,1);
 const {order}=await h.work.nextOrder('alice');assert.deepEqual(order.lines,[text]);
 assert.ok((await h.work.submitPart('alice',order.order_id,response)).ok);
 assert.equal((await h.work.finishOrder('alice',order.order_id)).status,'READY');
 const done=await req(h,'/'+a.id);assert.equal(done.status,'COMPLETE');assert.equal(done.counts.READY,1);
 assert.equal(done.receipts[0].text_key,'assistant:'+order.order_id);
 const {createDocumentPlan}=await import('../public/js/knowledge/document-plan.mjs');
 const revision=await createDocumentPlan({ownerId:p.ownerId,documentId:p.documentId,editionId:p.editionId,sha256:p.sha256,title:p.title,count:1,pages:[{n:0,anchor:'pdf:1',physical:1,revision:2,text}]});
 const b=await req(h,'',create(revision));await req(h,'/'+b.id+'/parts',{parts:[part(revision,0)]});
 const second=await req(h,'/'+b.id+'/commit',{planId:revision.planId});
 assert.equal(second.status,'COMPLETE');assert.equal(second.receipts[0].order_id,order.order_id);
 assert.equal((await h.repo.list('alice')).length,1);
});
