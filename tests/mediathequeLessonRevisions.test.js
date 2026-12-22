
'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const {safeLink,active,diffHtml,mutation,startRequest,pageState}=require('../public/js/mediatheque-lesson-revisions');
const h=c=>c.repeat(64), public_url='/library.html?public_corpus=media-test&public_work=work-test';
const item={id:'rev_test',job_id:'mj_test',workId:'work-test',state:'published',base_hash:h('a'),public_url,can_start:true,can_review:true,can_rollback:true};
const revision={id:item.id,base_hash:h('a'),draft_hash:h('b'),preview_hash:h('c'),current_hash:h('b'),rollback_preview_hash:h('d')};
test('deleted, withdrawn, invalid and external items cannot start or mutate',()=>{
  assert.equal(safeLink('javascript:alert(1)'),null);
  assert.equal(safeLink('//other.invalid/library.html?public_corpus=x&public_work=y'),null);
  assert.equal(safeLink('/library.html?open=private'),null);
  for(const state of ['withdrawn','deleted','terminal','archived']){
    const inactive={...item,state};
    assert.equal(active(inactive),false);
    assert.equal(startRequest(inactive,'editor:test',[{id:'editor:test'}],true),null);
    assert.equal(mutation(inactive,revision,'rollback',true,true),null);
  }
  assert.equal(startRequest(item,'editor:test',[],true),null);
  assert.equal(startRequest(item,'editor:test',[{id:'editor:test'}],false),null);
  assert.equal(startRequest(item,'editor:test',[{id:'editor:test'}],true)[1].eligible_content,true);
});
test('every layer rendered exactly with escaping; added/removed distinct; no active HTML',()=>{
  const row={row_id:'abc',he_plain:'שלום',he_niqqud:'שָׁלוֹם',translit:'shalom',translit_ru:'шалом',ru:'Привет <img src=x>',en:'hello',glosses:[{gloss:'привет'}],mwe:[{gloss:'выражение'}],words:[{start:1,end:2}],start_ms:1000,end_ms:2000};
  const out=diffHtml([{kind:'added',old:null,new:row},{kind:'removed',old:row,new:null}], 'ru');
  for(const val of ['Добавлено','Удалено','שָׁלוֹם','shalom','шалом','Привет &lt;img src=x&gt;','hello','привет','выражение','Тайминг слов','1000'])assert.ok(out.includes(val),val);
  assert.ok(!out.includes('<img'));
  assert.ok(out.includes('dir="rtl"'));
});
test('no publish or rollback until consent and exact preview; reject carries only pinned draft identity',()=>{
  for(const mode of ['publish','rollback']){
    assert.equal(mutation(item,revision,mode,false,true),null);
    assert.equal(mutation(item,revision,mode,true,false),null);
  }
  assert.equal(mutation(item,{...revision,rollback_preview_hash:null},'rollback',true,true),null);
  assert.deepEqual(mutation(item,revision,'publish',true,true)[1],{expected_base_hash:h('a'),expected_draft_hash:h('b'),expected_preview_hash:h('c'),approved_content:true});
  assert.deepEqual(mutation(item,revision,'rollback',true,true)[1],{expected_current_hash:h('b'),expected_rollback_preview_hash:h('d'),approved_content:true});
  assert.deepEqual(mutation(item,revision,'reject',false,false)[1],{expected_draft_hash:h('b')});
});
test('paged diff cannot skip, reorder or switch revision; rollback needs its own oriented diff',()=>{
  const row={kind:'added',old:null,new:{he_plain:'שלום'}};
  const first=pageState(null,{...revision,diff:{rows:[row],offset:0,total:2,next_offset:1}});
  assert.equal(first.complete,false);
  const next={rows:[row],offset:1,total:2,next_offset:null};
  assert.equal(pageState(first,{...revision,diff:next}).complete,true);
  assert.equal(pageState(first,{...revision,preview_hash:h('d'),diff:next}),null);
  assert.equal(pageState(first,{...revision,diff:{...next,offset:2}}),null);
  assert.equal(pageState(null,{...revision,diff:next},'rollback'),null);
  assert.equal(pageState(null,{...revision,rollback_diff:{rows:[row],offset:0,total:1,next_offset:null}},'rollback').complete,true);
});


test('mounted owner dialog requests pinned publish only after page two and explicit confirmation',async t=>{
  const {parseHTML}=require('linkedom');
  const {open}=require('../public/js/mediatheque-lesson-revisions');
  const {window,document}=parseHTML('<html lang="ru"><body><dialog><div id="body"></div></dialog></body></html>');
  const oldDoc=globalThis.document, oldConfirm=globalThis.confirm;
  globalThis.document=document;globalThis.confirm=()=>true;
  t.after(()=>{globalThis.document=oldDoc;globalThis.confirm=oldConfirm;});
  const dialog=document.querySelector('dialog'),body=document.getElementById('body');
  const requests=[];
  const row={kind:'added',old:null,new:{he_plain:'ספר',ru:'книга'}};
  const api=async(p,data)=>{
    requests.push({p,data});
    if(p.endsWith('/lesson-revisions'))return {items:[{...item,state:'preview',can_start:false,can_rollback:false},{...item,id:'gone',state:'deleted',title:'Removed'}],targets:[]};
    if(p.endsWith('/publish'))return {};
    const off=Number(new URL(p,'https://fixture.invalid').searchParams.get('offset'));
    return {revision:{...revision,diff:{rows:[row],offset:off,total:2,next_offset:off===0?1:null}}};
  };
  const settle=()=>new Promise(resolve=>setImmediate(resolve));
  const send=(node,type='click')=>node.dispatchEvent(new window.Event(type,{bubbles:true}));
  await open({dialog,body,api,back:()=>{},announce:()=>{},errorText:String,showDialog:(title,html)=>{body.innerHTML=html;}});
  assert.equal(body.textContent.includes('Removed'),false);
  send(body.querySelector('[data-lpr-act="view"]'));await settle();
  assert.equal(body.querySelector('[data-lpr-act="publish"]'),null);
  send(body.querySelector('[data-lpr-act="more"]'));await settle();
  const publish=body.querySelector('[data-lpr-act="publish"]');
  assert.equal(publish.disabled,true);
  send(publish);await settle();
  assert.equal(requests.filter(x=>x.data).length,0);
  const approve=body.querySelector('[data-lpr-approved]');approve.checked=true;send(approve,'change');
  assert.equal(publish.disabled,false);
  send(publish);await settle();
  const post=requests.filter(x=>x.data);
  assert.equal(post.length,1);
  assert.equal(post[0].data.expected_preview_hash,h('c'));
  assert.equal(post[0].data.approved_content,true);
});
