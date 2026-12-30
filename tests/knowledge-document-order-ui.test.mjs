// Deterministic interaction test with a tiny DOM shim. Real browser fixture is
// tests/knowledge-document-order-ui.py; both use only synthetic data.
import test from 'node:test';
import assert from 'node:assert/strict';
import {openDocumentOrder,documentProgressKey,documentProgressCounts} from '../public/js/knowledge/document-order-ui.mjs';
class Element{
 constructor(tag){this.tag=tag;this.children=[];this.attrs={};this.textContent='';this.hidden=false;this.disabled=false;this.checked=false;this.open=false;this.listeners={};}
 setAttribute(k,v){this.attrs[k]=v; if(k==='id')this.id=v;}
 append(...e){this.children.push(...e);}
 replaceChildren(...e){this.children=e;}
 insertBefore(e,b){let i=this.children.indexOf(b);this.children.splice(i<0?this.children.length:i,0,e);}
 addEventListener(k,fn){this.listeners[k]=fn;}
 showModal(){this.open=true;}
 close(){this.open=false;this.listeners.close?.();}
 remove(){this.removed=true;}
 focus(){}
}
function walk(e,fn){if(!e||e.removed)return null;if(fn(e))return e;for(const c of e.children||[]){const r=walk(c,fn);if(r)return r;}return null;}
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){let x=fn();if(x)return x;await sleep(5);}throw Error('timed out');}
test('whole-document UI has explicit scope and one-part send, owner-scoped local resume and stale rejection',async()=>{
 const savedGlobals={document:globalThis.document,localStorage:globalThis.localStorage,fetch:globalThis.fetch};
 const root=new Element('body'),map=new Map();
 const get=id=>walk(root,e=>e.id===id);
 globalThis.document={body:root,createElement:tag=>new Element(tag),createTextNode:s=>({textContent:s}),getElementById:get};
 globalThis.localStorage={getItem:k=>map.get(k)||null,setItem:(k,v)=>map.set(k,v)};
 const sha='a'.repeat(64),ids={sha256:sha,documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'};
 const parts=[
  {...ids,anchor:'pdf:1',physical:1,text:'שלום עולם',revision:1,next:'pdf:2',prev:null},
  {...ids,anchor:'pdf:2',physical:2,text:'',revision:1,needsOcr:true,next:'pdf:3',prev:'pdf:1'},
  {...ids,anchor:'pdf:3',physical:3,text:'ספר חדש',revision:1,next:null,prev:'pdf:2'}
 ];
 const info={...ids,count:3,firstAnchor:'pdf:1',sourceVerified:true};
 const calls=[],posts=[],serverOrders=[];
 let valid=true;
 globalThis.fetch=async(path,options={})=>{
  calls.push(path);
  let result;
  if(path==='/api/auth/me')result={ok:true,user:{id:'alice'},csrf:'csrf'};
  else if(path==='/api/me/assistant')result={ok:true,cloud:true,open_orders:serverOrders.length,orders:serverOrders};
  else if(path==='/api/me/assistant/orders'){
   const body=JSON.parse(options.body);posts.push(body);
   const order={status:'QUEUED',order_id:'ao_'+String(posts.length).padStart(24,'0')};
   serverOrders.push(order);result={ok:true,order};
  }else throw Error(path);
  return {ok:true,status:200,json:async()=>result};
 };
 const options={ownerId:'alice',current:{...ids,title:'ספר',anchor:'pdf:3'},verifyOwner:async()=>valid,
  local:async(act,arg)=>structuredClone(act==='document-info'?info:parts.find(p=>p.anchor===arg.anchor))};
 function approve(){
  const checks=get('documentOrderPlan').children.filter(x=>x.tag==='label').map(x=>x.children[0]);
  checks[0].checked=true;checks[0].onchange();assert.equal(get('documentOrderConfirm').disabled,true);
  checks[1].checked=true;checks[1].onchange();assert.equal(get('documentOrderConfirm').disabled,false);
 }
 try{
  const first=openDocumentOrder(options);
  await until(()=>get('documentOrderPlan')?.children.some(x=>x.tag==='label'&&!x.hidden));
  assert.equal(calls.length,0);assert.equal(posts.length,0);
  approve();await get('documentOrderConfirm').onclick();
  assert.equal(posts.length,0);
  await get('documentOrderPreview').onclick();
  assert.equal(walk(get('documentOrderQuote'),e=>e.tag==='blockquote').textContent,'שלום עולם');
  assert.equal(posts.length,0);
  await get('documentOrderSend').onclick();
  assert.equal(posts.length,1);assert.equal(posts[0].text,'שלום עולם');
  assert.equal(posts[0].knowledge.anchor,'pdf:1');
  const [key]=map.keys();
  assert.ok(key.startsWith('lp:knowledge:whole-document:v1:alice:'));
  assert.ok(!map.get(key).includes('שלום עולם'));
  get('documentOrderDialog').close();await first;
  const second=openDocumentOrder({...options,lang:'he'});
  await until(()=>get('documentOrderPlan')?.children.some(x=>x.tag==='label'&&!x.hidden));
  assert.equal(get('documentOrderDialog').attrs.dir,'rtl');
  approve();await get('documentOrderConfirm').onclick();
  await get('documentOrderPreview').onclick();
  assert.equal(walk(get('documentOrderQuote'),e=>e.tag==='blockquote').textContent,'ספר חדש');
  parts[2].revision=2;
  await get('documentOrderSend').onclick();
  assert.equal(posts.length,1);
  get('documentOrderDialog').close();await second;
  info.sourceVerified=false;
  const third=openDocumentOrder({...options,lang:'en'});
  await until(()=>walk(get('documentOrderDialog'),e=>e.attrs['aria-live']==='polite')?.textContent.includes('blocked'));
  assert.equal(get('documentOrderConfirm').disabled,true);
  get('documentOrderDialog').close();await third;
  assert.equal(posts.length,1);
 }finally{
  for(const [k,v] of Object.entries(savedGlobals)){if(v===undefined)delete globalThis[k];else globalThis[k]=v;}
 }
});
test('owner/plan storage keys and progress summaries isolate snapshots',()=>{
 const planId='b'.repeat(64);
 assert.notEqual(documentProgressKey('alice',planId),documentProgressKey('bob',planId));
 assert.notEqual(documentProgressKey('alice',planId),documentProgressKey('alice','a'.repeat(64)));
 const counts=documentProgressCounts({chunks:[{id:'1'},{id:'2'},{id:'3'},{id:'4'},{id:'5'}]},
  {receipts:{'1':{status:'RECEIVED'},'2':{status:'QUEUED'},'3':{status:'FAILED'},'4':{status:'UNCERTAIN'}}});
 assert.deepEqual(counts,{pending:1,ready:1,open:1,failed:1,uncertain:1});
});
