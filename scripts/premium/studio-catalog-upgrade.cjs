// In-place browser upgrade on a disposable origin. The old Studio and new Studio
// share OPFS, but run in separate tabs with fresh workers and no service worker.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const express = require('express');
const { chromium } = require('playwright');
const baseline = '56ee73af';
const out = path.resolve('.tmp/studio-catalog');
fs.mkdirSync(out,{recursive:true});

async function seedLegacy() {
  const db = await window.ensureLocalDB();
  const records = [
    ['a','Второй рассказ',{publication:'Нахон',issue:2,year:2020,position:2}],
    ['b','Первый рассказ',{publication:' нахон ',issue:'2',year:'2020',position:1}],
    ['c','Поздний рассказ',{publication:'Нахон',issue:2,year:2021}],
    ['d','Другой журнал',{publication:'Еженедельник',issue:2,year:2020}],
    ['e','Уточнить номер',{publication:'Нахон'}],
    ['f','Уточнить издание',{issue:2}],
    ['g','Карты Хайфы',{year:1994,genre:'Карта'}],
    ['h','Архивный урок',{}],
    ['i','Старая запись',null],
    ['j','Описание прежнего формата',null],
    ['k','Отдельное книжное издание',{publication:'Издательство книг',year:1994}],
  ];
  await db.execRaw('BEGIN IMMEDIATE');
  try {
    for (const [id,title,book] of records) {
      const meta = id==='j' ? '{legacy' : book && JSON.stringify({bibliography:book,legacy_field:{keep:true}});
      await db.dbRun(`INSERT INTO texts(id,text_key,title,source_text,source,topic,tags_json,source_meta_json,is_archived,
        last_opened_at,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        [id,'old:'+id,title,'Исходник '+id,id==='i'?'Нахон, выпуск 7':'Тестовый источник','Инженерия','["тег"]',meta,
        id==='h'?1:0,id==='a'?'2020-01-03':null,'2020-01-01','2020-01-02']);
      for(let n=0;n<3;n++) await db.dbRun(
        'INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru,translit,meta_json) VALUES(?,?,?,?,?,?,?,?)',
        [id+n,id,n,'שלום','שָׁלוֹם','Моя правка '+n,'shalom','{"user_edit":true}']);
    }
    await db.dbRun("INSERT INTO text_progress(text_id,last_row_idx,updated_at) VALUES('a',1,'2020-01-04')");
    await db.dbRun("INSERT INTO notes_v2(id,target_kind,target_id,text_id,body_json) VALUES('note','sentence','a1','a',?)",[JSON.stringify({markdown:'Личная учебная заметка'})]);
    await db.dbRun("INSERT INTO bookmarks(id,text_id,text_key,sentence_id,order_index,note) VALUES('mark','a','old:a','a1',1,'Вернуться сюда')");
    await db.dbRun("INSERT INTO srs_cards(id,entity_type,entity_id,template_id,source_sentence_id,state,reps,interval_days) VALUES('card','sentence','a1','tpl_ru_to_he','a1','review',5,12)");
    await db.dbRun("INSERT INTO review_log(id,item_key,source,reviewed_at,grade) VALUES('review','card','studio','2020-01-05',4)");
    await db.dbRun("INSERT INTO audio_assets(id,asset_key,asset_type,relative_path,size_bytes) VALUES('audio','old-audio','sentence','media/old.mp3',8)");
    await db.dbRun("INSERT INTO sentence_audio(sentence_id,audio_id) VALUES('a1','audio')");
    await db.execRaw('COMMIT');
  } catch(error) {await db.execRaw('ROLLBACK');throw error;}
  const media=await (await navigator.storage.getDirectory()).getDirectoryHandle('media',{create:true});
  const file=await media.getFileHandle('old.mp3',{create:true});
  const writer=await file.createWritable();
  await writer.write(new Uint8Array([73,68,51,4,1,2,3,4]));
  await writer.close();
}

async function snapshot() {
  const db=await window.ensureLocalDB();
  const data={};
  for(const table of ['texts','sentences','text_progress','notes_v2','bookmarks','srs_cards','review_log','audio_assets','sentence_audio']) {
    data[table]=await db.dbQuery('SELECT * FROM '+table+' ORDER BY rowid');
  }
  const dir=await (await navigator.storage.getDirectory()).getDirectoryHandle('media');
  data.media=Array.from(new Uint8Array(await (await (await dir.getFileHandle('old.mp3')).getFile()).arrayBuffer()));
  return data;
}

async function checkIssues(page) {
  const group=page.locator('#scGroup');
  const tile=name=>group.locator('.sc-groups button').filter({has:page.getByText(name,{exact:true})});
  const titles=()=>page.locator('.sc-title').allTextContents();
  await page.locator('#scViews [data-view=issues]').click();
  assert.deepEqual(await group.locator('.sc-groups strong').allTextContents(),['Еженедельник','Нахон','Издание не указано']);
  await tile('Нахон').click();
  assert.deepEqual(await group.locator('.sc-groups strong').allTextContents(),['№ 2 · 2021','№ 2 · 2020','Номер не указан']);
  await page.screenshot({path:path.join(out,'publication-issues.png'),animations:'disabled'});
  await tile('№ 2 · 2020').click();
  assert.deepEqual(await titles(),['Первый рассказ','Второй рассказ']);
  await group.getByRole('button',{name:'Нахон',exact:true}).click();
  await tile('Номер не указан').click();
  assert.deepEqual(await titles(),['Уточнить номер']);
  await group.getByRole('button',{name:'Все издания',exact:true}).click();
  await tile('Еженедельник').click(); await tile('№ 2 · 2020').click();
  assert.deepEqual(await titles(),['Другой журнал']);
  await group.getByRole('button',{name:'Все издания',exact:true}).click();
  await tile('Издание не указано').click();
  assert.deepEqual(await titles(),['Уточнить издание']);
  await page.locator('#scViews [data-view=all]').click();
  const search=page.locator('#v3LibrarySearch');
  await search.fill('Нахон выпуск 7');
  await page.waitForFunction(()=>document.querySelectorAll('.sc-title').length===1 && document.querySelector('.sc-title').textContent==='Старая запись');
  await search.fill('Первый рассказ');
  await page.waitForFunction(()=>document.querySelector('.sc-title')?.textContent==='Первый рассказ');
  await page.locator('.sc-peek').click();
  await page.locator('#scProof').getByRole('button',{name:'2',exact:true}).click();
  assert.deepEqual(await titles(),['Первый рассказ','Второй рассказ']);
  await page.locator('#scViews [data-view=topics]').click();
  await page.locator('.sc-topic-children button').filter({hasText:'Инженерия'}).click();
}

async function main() {
  const oldAssets=new Map();
  const changed=execFileSync('git',['diff','--name-only','--diff-filter=M',baseline,'--','public'],{encoding:'utf8'}).trim().split(/\r?\n/);
  for(const file of changed) {
    oldAssets.set('/'+file.slice(7),execFileSync('git',['show',baseline+':'+file],{maxBuffer:32*1024*1024}));
  }
  let old=true;
  const app=express();
  app.use((req,res,next)=>{
    res.set('Cache-Control','no-store');
    res.set('Cross-Origin-Opener-Policy','same-origin');
    res.set('Cross-Origin-Embedder-Policy','require-corp');
    const target=req.path==='/' ? '/index.html' : req.path;
    if(old && oldAssets.has(target)) return res.type(path.extname(target)).send(oldAssets.get(target));
    next();
  });
  app.use(express.static(path.resolve('public'),{etag:false,lastModified:false}));
  const server=app.listen(0,'127.0.0.1');
  await new Promise(resolve=>server.once('listening',resolve));
  const url='http://127.0.0.1:'+server.address().port;
  const browser=await chromium.launch();
  try {
    const ctx=await browser.newContext({viewport:{width:1440,height:900},serviceWorkers:'block',reducedMotion:'reduce'});
    await ctx.route(/^https:\/\//,r=>r.abort());
    async function open() {
      const page=await ctx.newPage();
      await page.goto(url);await page.evaluate(()=>window.__localDBInitPromise);
      return page;
    }
    const version=page=>page.evaluate(async()=>(await (await ensureLocalDB()).dbQuery('SELECT MAX(version) v FROM schema_migrations'))[0].v);
    const first=await open();
    await first.evaluate(seedLegacy);
    const before=await first.evaluate(snapshot), from=await version(first);
    await first.close();old=false;
    const next=await open(), to=await version(next);
    assert.equal(to,from+2);
    assert.deepEqual(await next.evaluate(snapshot),before);
    await next.evaluate(()=>{
      for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();
      v3LibraryOpen();
    });
    await next.locator('.sc-title').first().waitFor();
    assert.equal(await next.locator('.sc-title').count(),10);
    await checkIssues(next);
    assert.deepEqual(await next.evaluate(snapshot),before);
    const checks=await next.evaluate(async()=>{
      const db=await ensureLocalDB();
      return [await db.dbQuery('PRAGMA integrity_check'),await db.dbQuery('PRAGMA foreign_key_check')];
    });
    assert.deepEqual(checks,[[{integrity_check:'ok'}],[]]);
    await next.close();
    const reopened=await open();
    assert.equal(await version(reopened),to);
    assert.deepEqual(await reopened.evaluate(snapshot),before);
    await reopened.evaluate(()=>{for(const id of ['v3OnboardingModal','v3Phase6Modal'])document.getElementById(id)?.remove();v3LibraryOpen();});
    await reopened.locator('#scResume button').click();
    await reopened.waitForFunction(()=>v3ActiveTextId==='a' && document.querySelector('#proTable .row-selected')?.dataset.rowIdx==='1');
    console.log(JSON.stringify({from,to,texts:before.texts.length,sentences:before.sentences.length,unchangedTables:9,mediaBytes:before.media.length,integrity:'ok',resume:'a / row 2'}));
  } finally {await browser.close();server.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
