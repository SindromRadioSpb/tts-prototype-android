'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {create,keys}=require('../public/js/studio-session.js');
const storage=initial=>{const map=new Map(Object.entries(initial||{}));return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,String(v)),removeItem:k=>map.delete(k)};};
test('A to B then a fresh tab restores B, never the legacy A again',()=>{
  const local=storage({[keys.SESSION]:JSON.stringify({mode:'library',textId:'A'})});
  const first=create(local,storage());assert.equal(first.bootstrap().textId,'A');
  first.write({mode:'library',textId:'B'});first.remember('B');
  assert.equal(create(local,storage()).bootstrap().textId,'B');
  assert.equal(JSON.parse(local.getItem(keys.SESSION)).textId,'A','legacy bytes are preserved');
});
test('independent tab drafts survive pointer changes and migration',()=>{
  const local=storage(),a=create(local,storage()),b=create(local,storage());
  a.bootstrap();a.write({mode:'draft',baseTextId:'A',textId:null});b.bootstrap();b.write({mode:'draft',baseTextId:'B',textId:null});
  b.remember('C');assert.equal(a.bootstrap().baseTextId,'A');assert.equal(b.bootstrap().baseTextId,'B');
  assert.equal(create(local,storage()).bootstrap().textId,'C');
});
test('ordinary session writes and reload do not overwrite a later explicit selection in another tab',()=>{
  const local=storage(),a=create(local,storage()),b=create(local,storage());a.bootstrap();a.write({mode:'library',textId:'A'});a.remember('A');
  b.bootstrap();b.write({mode:'library',textId:'B'});b.remember('B');a.write({mode:'library',textId:'A'});a.bootstrap();
  assert.equal(create(local,storage()).bootstrap().textId,'B');
});
test('deleting the last pointer cannot revive the legacy session or discard another pointer',()=>{
  const local=storage({[keys.SESSION]:JSON.stringify({mode:'library',textId:'A'})});const session=create(local,storage());session.bootstrap();session.remember('B');session.forget('A');
  assert.equal(create(local,storage()).bootstrap().textId,'B');session.forget('B');assert.equal(create(local,storage()).bootstrap(),null);
});
test('unavailable persistence does not prevent reading a live tab session',()=>{
  const denied={getItem(){throw new Error('denied');},setItem(){throw new Error('quota');}};
  const session=create(denied,storage());session.write({mode:'draft',baseTextId:'A'});assert.equal(session.bootstrap().baseTextId,'A');session.remember('B');
});
test('a page closed by the system does not reopen the heavy text by itself; an ordinary reload does',()=>{
  const local=storage(),tab=storage();let clock=1000;const handlers={};
  const page=()=>({win:{addEventListener:(k,f)=>{handlers[k]=f;},setInterval:f=>{handlers.beat=f;}},doc:{visibilityState:'visible',addEventListener:(k,f)=>{handlers[k]=f;}}});
  const boot=()=>{const s=create(local,tab);s.bootstrap();const p=page();return {s,p,held:s.guard(p.win,p.doc,()=>clock)};};
  let one=boot();assert.equal(one.held,null);one.s.write({mode:'saved',textId:'big'});one.s.remember('big');
  clock+=60000;handlers.beat();handlers.pagehide();
  let two=boot();assert.equal(two.held,null);assert.equal(two.s.read().textId,'big');          // an ordinary reload
  clock+=58000;handlers.beat();                                                                // …and the system closes the page
  clock+=2000;let three=boot();assert.deepEqual(three.held,{textId:'big',times:1});assert.equal(three.s.read(),null);
  three.s.write({mode:'library',textId:'big'});clock+=50000;handlers.beat();
  clock+=2000;let four=boot();assert.deepEqual(four.held,{textId:'big',times:2});              // again, with the text opened by hand
  handlers.pagehide();clock+=1000;let five=boot();assert.equal(five.held,null);assert.equal(five.s.read().textId,'big');
  five.p.doc.visibilityState='hidden';handlers.visibilitychange();clock+=1000;                 // a hidden page may be closed at any time
  assert.equal(boot().held,null);
  boot().s.write({mode:'draft',textId:null,baseTextId:'big'});clock+=1000;let draft=boot();assert.equal(draft.held,null);assert.equal(draft.s.read().mode,'draft');
});
