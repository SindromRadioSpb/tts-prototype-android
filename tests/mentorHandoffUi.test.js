'use strict';

const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'), path=require('node:path');

let chromium;
try {({chromium}=require('playwright'));} catch {}
const chrome=process.env.LP_UI_CHROME||chromium?.executablePath();
const skip=!chromium||!chrome||!fs.existsSync(chrome)?'Playwright Chromium is not installed':false;
const script=path.join(__dirname,'../public/js/mentor-library.js');

async function fixture(page,{lang='ru',state='dot_taken',canHandoff=true,stale=false,privateOrder=false,owner=false,editorAssigned=false}={}) {
  await page.setContent('<html lang="'+lang+'" dir="'+(lang==='he'?'rtl':'ltr')+'"><dialog open><h1 id="ml-dialog-title"></h1><div id="body"></div></dialog></html>');
  await page.addScriptTag({path:script});
  await page.evaluate(({state,canHandoff,stale,privateOrder,owner,editorAssigned})=>{
    const prefix=!privateOrder||editorAssigned?'editor':'assistant', opposite=prefix==='editor'?'assistant':'editor';
    const targets=[
      {id:prefix+':*',role:prefix,name:'Wildcard'},
      {id:prefix+':alpha',role:prefix,name:'Original mentor'},
      {id:prefix+':beta',role:prefix,name:'Other mentor'},
      ...(!privateOrder||owner?[{id:opposite+':gamma',role:opposite,name:'Other role'}]:[]),
    ];
    const task={task_id:'tid',asset_id:'aid',status:state,updated_at:'2026-12-22T09:00:00Z',
      assignee:prefix+':alpha',active_editor:prefix+':alpha',can_handoff:canHandoff,
      lease_until:'2026-12-22T10:00:00Z',checkpoint_rows:27};
    const batch={title:'Exact source',recipient:'Original mentor',audience:privateOrder?'private':'public',count:1,seconds:90,collections:[],
      rows:[{asset_id:'aid',ordinal:1,url:'https://example.invalid/original',title:'Original',seconds:90,metrics:{gaps:0,unresolved:0,wpm:22}}],events:[]};
    window.posts=[];
    const root=document.querySelector('dialog'), body=document.querySelector('#body');
    const esc=s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;');
    LpMentor.open({esc,t:s=>s,dialog:root,body,errorText:e=>e.message,showDialog:(_,html)=>{body.innerHTML=html;},api:async(p,body)=>{
      if(p.endsWith('/library'))return {items:[],categories:[],collections:[]};
      if(p.endsWith('/batch/bid'))return {...batch,targets,tasks:[{...task}]};
      if(p.endsWith('/tasks/handoff')){
        window.posts.push(body);
        if(stale){task.updated_at='2026-12-22T09:10:00Z';task.checkpoint_rows=31;throw new Error('MENTOR_HANDOFF_STALE');}
        task.assignee=body.target||task.assignee.split(':')[0]+':*'; task.active_editor=null;task.lease_until=null;
        task.updated_at='2026-12-22T09:01:00Z';task.status=privateOrder?'waiting':'asr_ready';
        return {ok:true,task};
      }
      throw new Error(p);
    }},{request:'bid'});
  },{state,canHandoff,stale,privateOrder,owner,editorAssigned});
  await page.locator('.ma-record').waitFor();
}

test('mentor handoff: explicit transfer, cancel, wildcard release and audience filtering',{skip},async()=>{
  const browser=await chromium.launch({executablePath:chrome,headless:true});
  try {
    const page=await browser.newPage({viewport:{width:390,height:844}});
    await fixture(page,{});
    const row=page.locator('.ma-record');
    assert.match(await row.innerText(),/Сохранённые строки: 27/);
    assert.match(await row.innerText(),/Сейчас работает: Original mentor/);
    const click=id=>page.locator('[data-ma='+id+']').click();
    await click('transfer-task');
    const chooser=page.locator('[data-handoff-target]');
    assert.deepEqual(await chooser.locator('option').allTextContents(),['Выберите наставника','Other mentor']);
    assert.equal(await page.locator('[data-ma=confirm-handoff]').isDisabled(),true);
    await chooser.selectOption('editor:beta');
    await page.keyboard.press('Escape');
    assert.equal(await chooser.count(),0);
    assert.deepEqual(await page.evaluate(()=>window.posts),[]);
    await click('transfer-task');
    await chooser.selectOption('editor:beta');
    await click('confirm-handoff');
    await page.waitForFunction(()=>document.querySelector('[data-handoff-result]')?.textContent==='Задание передано.');
    assert.deepEqual(await page.evaluate(()=>window.posts),[{task_id:'tid',expected_updated_at:'2026-12-22T09:00:00Z',target:'editor:beta'}]);
    assert.match(await row.innerText(),/Назначен: Other mentor/);
    assert.equal(await row.locator('a').getAttribute('href'),'https://example.invalid/original');
    await click('release-task');
    await click('confirm-handoff');
    await page.waitForFunction(()=>document.querySelector('[data-handoff-result]')?.textContent==='Назначение снято.');
    assert.equal((await page.evaluate(()=>window.posts))[1].target,null);
    assert.match(await row.innerText(),/Сохранённые строки: 27/);
  }finally{await browser.close();}
});

test('mentor handoff: stale data reloads, private role filters, publishing cannot transfer',{skip},async()=>{
  const browser=await chromium.launch({executablePath:chrome,headless:true});
  try{
    const page=await browser.newPage();
    await fixture(page,{lang:'en',state:'working',stale:true,privateOrder:true});
    await page.locator('[data-ma=transfer-task]').click();
    const chooser=page.locator('[data-handoff-target]');
    assert.deepEqual(await chooser.locator('option').allTextContents(),['Choose a mentor','Other mentor']);
    await chooser.selectOption('assistant:beta');
    await page.locator('[data-ma=confirm-handoff]').click();
    await page.locator('.ma-error').waitFor();
    assert.match(await page.locator('.ma-error').innerText(),/The task changed/);
    assert.match(await page.locator('.ma-record').innerText(),/Saved rows: 31/);
    assert.equal(await chooser.count(),0);
    assert.equal((await page.evaluate(()=>window.posts)).length,1);
    await fixture(page,{lang:'he',state:'delivering'}); // Defensive UI even if backend erroneously says canHandoff
    assert.match(await page.locator('.ma-record').innerText(),/בפרסום/);
    assert.equal(await page.locator('[data-ma=release-task],[data-ma=transfer-task]').count(),0);
  }finally{await browser.close();}
});


test('private owner can transfer from editor to assistant and release to the current assignment role',{skip},async()=>{
  const browser=await chromium.launch({executablePath:chrome,headless:true});
  try{
    const page=await browser.newPage();
    await fixture(page,{lang:'en',state:'working',privateOrder:true,owner:true,editorAssigned:true});
    const click=id=>page.locator('[data-ma='+id+']').click(), row=page.locator('.ma-record');
    await click('release-task');
    assert.match(await row.innerText(),/Any eligible editor can take/);
    await click('confirm-handoff');
    await page.waitForFunction(()=>document.querySelector('.ma-record')?.textContent.includes('Any editor'));
    await click('transfer-task');
    const chooser=page.locator('[data-handoff-target]');
    await chooser.selectOption('assistant:gamma');
    await click('confirm-handoff');
    await page.waitForFunction(()=>document.querySelector('.ma-record')?.textContent.includes('Assigned to: Other role'));
    await click('release-task');
    assert.match(await row.innerText(),/Any connected personal mentor can take/);
    await click('confirm-handoff');
    await page.waitForFunction(()=>document.querySelector('.ma-record')?.textContent.includes('Any personal mentor'));
    assert.deepEqual((await page.evaluate(()=>window.posts)).map(x=>x.target),[null,'assistant:gamma',null]);
  }finally{await browser.close();}
});
