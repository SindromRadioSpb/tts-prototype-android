'use strict';
// Isolated browser fixture: only the exact StudyTimingRepair user entrypoint.
// No media/API traffic, cloud sync, browser profile, or real lessons.
const {chromium}=require('playwright');
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');

const origin='http://localhost:43163';
const id='iG9CE55wbtY';
const text=['שלום עולם','בוקר טוב','לילה טוב'];
const stamp=(name,body)=>({name,mimeType:name.endsWith('.json')?'application/json':'text/plain',buffer:Buffer.from(body)});
const srt=text.map((t,i)=>`${i+1}\n00:00:0${i+1},000 --> 00:00:0${i+3},000\n${t}`).join('\n\n');

(async()=>{
  const chrome=process.env.PLAYWRIGHT_CHROME || 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  const browser=await chromium.launch({headless:true,...(fs.existsSync(chrome)?{executablePath:chrome}:{})});
  try{
    const page=await browser.newPage();
    await page.route('**/*',route=>route.request().url().startsWith(origin+'/')
      ? route.fulfill({contentType:'text/html',body:'<!doctype html><html lang="ru"><body></body></html>'}) : route.abort());
    await page.goto(origin+'/');
    await page.evaluate((plain)=>{
      const key='assistant:ao_'+'1'.repeat(24);
      const raw=plain.map((he_plain,order_index)=>({order_index,he_plain,he_niqqud:null}));
      window.card={id:'rec-1',text_key:key,is_archived:0,title:'Тестовый материал',
        source_meta_json:JSON.stringify({provider:'assistant',assistant:{order_id:key.slice(10)}})};
      window.writes=0;
      window.__localDB={getTextById:async()=>({...window.card}),getSentences:async()=>raw.map(r=>({...r})),
        dbQuery:async sql=>sql.includes('FROM sentences')?raw.map(r=>({...r})):[{...window.card}],
        dbRun:async(sql,args)=>{if(!sql.startsWith('UPDATE texts SET source_meta_json='))throw Error(sql);
          if(args[4]!==window.card.source_meta_json)throw Error('stale fixture');window.writes++;window.card.source_meta_json=args[0];}};
      window.MediaHost={passportFromTextRow:card=>JSON.parse(card.source_meta_json).source?.audio||null,
        restoreForRows:()=>{},pickExactBindingPassport:a=>a};
      window.StudyVideoTransfer={put:async data=>{window.previewData=data;return 'fixture';}};
      window.open=()=>({location:{assign:()=>{}},close:()=>{}});
    },text);
    for (const js of ['playback-source','reader-morph','row-word-timing','media-package-core','study-video-source-ui','study-timing-repair'])
      await page.addScriptTag({path:path.resolve(__dirname,'../../public/js/'+js+'.js')});
    await page.evaluate(()=>StudyTimingRepair.open('rec-1'));
    const dialog=page.locator('dialog'),section=dialog.locator('[data-section="assistant-video-timing"]');
    await section.waitFor();
    await dialog.locator('input[type=url]').fill(`https://youtu.be/${id}?t=40.5`);
    await dialog.locator('input[type=number]').fill('1.5');
    const file=section.locator('input[type=file]');
    const save=section.getByRole('button',{name:'Сохранить привязку'}),check=section.getByRole('checkbox');
    await file.setInputFiles(stamp('wrong.json',JSON.stringify({schema:'linguistpro-personal-timing-v1',source:'https://youtu.be/M7lc1UVf-VE',lines:[{line:1,text:text[0],start:1,end:3}]})));
    await dialog.getByRole('status').filter({hasText:'другому видео'}).waitFor();
    assert.equal(await page.evaluate(()=>window.writes),0);
    await file.setInputFiles(stamp('partial.json',JSON.stringify({schema:'linguistpro-personal-timing-v1',source:'https://youtu.be/'+id,offset_seconds:1.5,lines:[
      {line:1,text:text[0],start:1,end:3,words:[{word:'זר',start:1,end:2}]},
      {line:2,text:'שורה לא מתאימה',start:2,end:4}
    ]})));
    await section.getByText('2 (не совпадает текст), 3 (нет строки в файле)',{exact:false}).waitFor();
    await section.getByText('точные метки слов не подтверждены (1): 1.',{exact:false}).waitFor();
    assert.equal(await save.isDisabled(),true);
    await file.setInputFiles(stamp('captions.srt',srt));
    await section.getByText('Проверено строк в файле: 3 из 3', {exact:false}).waitFor();
    assert.equal(await save.isDisabled(),true);
    await section.getByRole('button',{name:'Проверить видео и строки'}).click();
    assert.equal(await page.evaluate(()=>window.writes),0);
    assert.equal(await page.evaluate(()=>window.previewData.entries[0].t),2.5);
    // The real regression: import/preview accepted overlapping words, save rejected them.
    await file.setInputFiles(stamp('overlap.json',JSON.stringify({schema:'linguistpro-personal-timing-v1',
      source:'https://youtu.be/'+id,offset_seconds:1.5,lines:text.map((value,i)=>({line:i+1,text:value,start:i+1,end:i+3,
        ...(i===1?{words:[{word:'בוקר',start:2,end:2.6},{word:'טוב',start:2.58,end:3.5}]}:{})}))})));
    await section.getByText('меток слов: 2.',{exact:false}).waitFor();
    assert.equal(await save.isDisabled(),true);
    await section.getByRole('button',{name:'Проверить видео и строки'}).click();
    await check.check();await save.click();
    await dialog.getByRole('status').filter({hasText:'Таймкоды сохранены'}).waitFor();
    const saved=await page.evaluate(()=>JSON.parse(window.card.source_meta_json));
    assert.equal(saved.playback_source.history[0].offset_ms,1500);
    assert.equal(saved.source.audio.timing.entries[0].t,1);
    assert.equal(saved.assistant_video_timing.current.start_seconds,40.5);
    assert.equal(saved.source.audio.timing.entries[0].end,3);
    assert.equal(saved.source.audio.timing.entries[1].t,2);
    assert.deepEqual(await page.evaluate(()=>RowWordTiming.wordsFor(JSON.parse(window.card.source_meta_json).word_timing,1,['בוקר','טוב'])),[[2000,2600],[2580,3500]]);
    await dialog.getByRole('button',{name:'Закрыть'}).click();
    await page.evaluate(()=>StudyTimingRepair.open('rec-1'));
    await section.getByRole('button',{name:'Вернуть предыдущую привязку и таймкоды'}).click();
    await dialog.getByRole('status').filter({hasText:'Предыдущая привязка восстановлена'}).waitFor();
    assert.equal(await page.evaluate(()=>window.writes),2);
    assert.equal(await page.evaluate(()=>PlaybackSource.selected(JSON.parse(window.card.source_meta_json).playback_source).source),null);
    console.log('assistant-video-recovery: browser UI passed (mismatch, overlap, preview, consent, offset, rollback)');
  }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
