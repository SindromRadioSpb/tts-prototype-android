// Fresh profiles only. No real OAuth grants, clipboard writes or account mutations.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname,'../..');
const target = process.argv.includes('--public') ? 'https://linguistpro.kolosei.com' : '';
const listing = 'https://chatgpt.com/plugins/plugin_asdk_app_6b1c03877ff0819196088765f24a56bc';
async function check() {
  const server = target ? null : require('express')().use(require('express').static(path.join(root,'public'))).listen(0,'127.0.0.1');
  if (server) await new Promise(resolve=>server.once('listening',resolve));
  const origin = target || 'http://127.0.0.1:'+server.address().port;
  const out = path.join(root,'.tmp','chatgpt-entry');
  fs.mkdirSync(out,{recursive:true});
  let browser;
  try {
    browser = await chromium.launch({channel:process.env.CHROME_CHANNEL || 'chrome'});
    for (const [lang,width] of [['ru',1440],['ru',390],['he',360],['en',320]]) {
      const p = await browser.newPage({viewport:{width,height:900},serviceWorkers:'block',locale:lang});
      p.setDefaultTimeout(8000);
      const errors = [];
      p.on('pageerror',e=>errors.push(e.message));
      await p.addInitScript(language=>{
        localStorage.setItem('app.locale',language);
        Object.defineProperty(navigator,'clipboard',{value:{writeText:async t=>{window.copied=t;}}});
      },lang);
      let signed = false;
      await p.route('**/api/**', r => {
        const u = new URL(r.request().url()).pathname;
        if (u === '/api/auth/me' && signed) return r.fulfill({json:{ok:true,user:{id:'fixture'},csrf:'fixture'}});
        if (u === '/api/me/assistant' && signed) return r.fulfill({json:{ok:true,orders:[],mcp_url:origin+'/mcp/assistant'}});
        return r.fulfill({status:401,json:{ok:false}});
      });
      const response = await p.goto(origin+'/chatgpt?lang='+lang);
      assert.equal(response.status(),200);
      const fits = async()=>assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),lang+' '+width);
      await p.evaluate(()=>document.fonts.ready);
      await fits();
      await p.screenshot({path:path.join(out,lang+width+'.png'),fullPage:true});
      assert.equal(await p.locator('html').getAttribute('dir'),lang==='he'?'rtl':'ltr');
      assert.deepEqual(await p.locator('a.action').evaluateAll(links=>links.map(a=>a.href)),[listing,listing]);
      const first = p.locator('.sentence button').first();
      await first.focus();
      await p.keyboard.press('Enter');
      assert.equal(await first.getAttribute('aria-pressed'),'true');
      assert.equal(await p.locator('#topics button').count(),8);
      const samples = new Set();
      for (const button of await p.locator('#topics button').all()) {
        await button.click();
        await p.locator('#copy').click();
        const phrase = p.locator('#phrase');
        const prompt = await p.locator('#request').textContent() + (await phrase.isVisible() ? '\n\n'+await phrase.inputValue() : '');
        assert.equal(await p.evaluate(()=>window.copied),prompt);
        samples.add(prompt);
        assert.ok((await p.locator('#try').getAttribute('href')).startsWith('/'));
        await fits();
      }
      assert.equal(samples.size,8);
      const buttons = p.locator('#topics button');
      await buttons.nth(5).click();
      assert.equal(await p.locator('#try').getAttribute('href'),'/library.html#room=mytexts');
      await buttons.nth(7).click();
      assert.equal(await p.locator('#try').getAttribute('href'),'/mediatheque.html?space=personal');
      assert.equal(await p.locator('#phrase').inputValue(),'רגע, אני כבר בא!');
      await p.locator('#phrase').fill('איפה התחנה?');
      await p.locator('#copy').click();
      assert.ok((await p.evaluate(()=>window.copied)).endsWith('איפה התחנה?'));
      await buttons.nth(5).click();
      assert.equal(await p.locator('#phrase').inputValue(),'מחר אין לימודים.');
      await p.locator('#phrase').fill('   ');
      assert.equal(await p.locator('#copy').isDisabled(),true);
      await p.locator('#restore').click();
      assert.equal(await p.locator('#phrase').inputValue(),'מחר אין לימודים.');
      await buttons.nth(7).click();
      assert.equal(await p.locator('#phrase').inputValue(),'איפה התחנה?');
      await buttons.nth(3).click();
      assert.equal(await p.locator('#personalPlan a').getAttribute('href'),'/assistant.html#mentor');
      const plan=await p.locator('#request').textContent();
      assert.doesNotMatch(plan,/плейлист|playlist|פלייליסט/i);
      assert.match(plan,/одну тему для трёх занятий|one theme for three lessons|נושא אחד לשלושה שיעורים/);
      assert.match(plan,/Дождись моего подтверждения|Wait for my confirmation|חכה לאישור שלי/);
      assert.equal(await p.locator('#try').getAttribute('href'),'/practice.html#lesson=can&scene=0&from=chat');
      await p.goto(origin+'/assistant.html');
      assert.equal(await p.locator('#apPublicChat').getAttribute('href'),listing);
      await p.locator('#apPublicChat').waitFor();
      signed=true;
      await p.reload();
      await p.locator('#apSettings').waitFor();
      assert.equal(await p.locator('#apSettings').getAttribute('href'),listing);
      await p.locator('[value=claude]').check();
      assert.equal(await p.locator('#apSettings').getAttribute('href'),'https://claude.ai/settings/connectors');
      await p.locator('[value=other]').check();
      assert.equal(await p.locator('#apSettings').isVisible(),false);
      assert.deepEqual(errors,[]);
      console.log('PASS',lang,width);
      await p.close();
    }
  } finally { await browser?.close(); server?.close(); }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
