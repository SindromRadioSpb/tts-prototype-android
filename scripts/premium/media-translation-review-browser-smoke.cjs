'use strict';
const assert=require('node:assert/strict');
const path=require('node:path');
const fs=require('node:fs');
const {chromium}=require('playwright');
(async()=>{
 const edge='C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
 const browser=await chromium.launch(fs.existsSync(edge)?{executablePath:edge}:{});
 try {
  for(const width of [360,1280]){
   const page=await browser.newPage({viewport:{width,height:740},isMobile:width===360,hasTouch:width===360});
   await page.setContent('<meta name="viewport" content="width=device-width,initial-scale=1"><dialog open style="position:static;box-sizing:border-box;width:calc(100% - 24px);padding:12px"><div class="ml-form" id="body"></div></dialog>');
   const root=path.join(__dirname,'..','..');
   await page.addStyleTag({path:path.join(root,'public/css/mediatheque.css')});
   await page.addScriptTag({path:path.join(root,'public/js/mediatheque-video-queue.js')});
   await page.evaluate(()=>{
    const job={status:'published',job_id:'mj_1234567890123456',url:'https://youtu.be/aaaaaaaaaaa',title:'Репортаж',source:'owner'};
    const review={rows:[{order_index:15,start_ms:89800,he:'הרוצח סמארה',ru:'Самара, которого репортёр называет убийцей'}],signals:[{order_index:15,field:'russian',code:'ADDITION'}],verdict:{evidence:'asr',checked_rows:1,issues:[{order_index:15,code:'ADDITION',reason:'<img src=x onerror=alert(1)>',source_quote:'הרוצח סמארה',replacement:'убийца Самара'}]}};
    window.calls=[];
    window.MediathequeVideoQueue.open({body:document.querySelector('#body'),dialog:document.querySelector('dialog'),
      showDialog:(_t,html)=>document.querySelector('#body').innerHTML=html,
      api:async url=>{window.calls.push(url);return url.endsWith('/translation-review')?{review}:{jobs:[job]}},
      t:k=>k,esc:s=>String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/"/g,'&quot;'),announce:()=>{},errorText:String});
   });
   const button=page.getByRole('button',{name:'videoQueue.reviewOpen'});
   await button.focus(); await page.keyboard.press('Enter');
   const panel=page.locator('.ml-vq-review');
   await panel.getByText('убийца Самара',{exact:false}).waitFor();
   assert.equal(await panel.locator('img').count(),0);
   assert.equal(await panel.getByText('1:29 · videoQueue.reviewCode.ADDITION',{exact:true}).count(),2);
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   assert.equal(await button.getAttribute('aria-expanded'),'true');
   if(width===360) await button.tap(); else await button.click();
   assert.equal(await panel.isVisible(),false);
   assert.deepEqual(await page.evaluate(()=>window.calls),['/api/media-queue/jobs','/api/media-queue/jobs/mj_1234567890123456/translation-review']);
   await page.close(); console.log('PASS',width);
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1});
