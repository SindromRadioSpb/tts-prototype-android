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
    for (const [lang,width] of [['ru',1440],['ru',380],['he',360],['en',320]]) {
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
        const prompt=await p.locator('#request').textContent();
        assert.equal(await p.evaluate(()=>window.copied),prompt);
        samples.add(prompt);
        assert.ok((await p.locator('#try').getAttribute('href')).startsWith('/'));
        await fits();
      }
      assert.equal(samples.size,8);
      const buttons = p.locator('#topics button');
      for(const [index,kind] of [[5,'text'],[7,'video']]){
        await buttons.nth(index).click();
        const action=p.locator('#action');
        assert.equal(await action.inputValue(),'list');
        assert.ok((await p.locator('#try').getAttribute('href')).startsWith('/?studio=materials&study='+kind));
        assert.ok(await p.locator('#alternate').isVisible());
        await action.selectOption('find');
        assert.equal(await p.locator('#copy').isDisabled(),true);
        await p.locator('#query').fill('מחבר');
        assert.ok((await p.locator('#request').textContent()).includes('מחבר'));
        assert.ok(!(await p.locator('#try').getAttribute('href')).includes('מחבר'));
        await action.selectOption('next');
        assert.ok(!(await p.locator('#request').textContent()).includes('מחבר'));
        await action.selectOption('card');
        assert.equal(await p.locator('#phrase').inputValue(),'');
        await p.locator('#phrase').fill('שלום '+kind);
        for(const mode of ['card','lesson','retell']){
          await action.selectOption(mode);
          await p.locator('#copy').click();
          const prompt=await p.evaluate(()=>window.copied);
          assert.ok(prompt.endsWith('שלום '+kind));
          assert.ok(prompt.includes(await p.locator('#level').inputValue()));
          await fits();
        }
      }
      await buttons.nth(3).click();
      assert.equal(await p.locator('#personalPlan a').getAttribute('href'),'/assistant.html?plan_access=2#mentor');
      const plan=await p.locator('#request').textContent();
      assert.doesNotMatch(plan,/плейлист|playlist|פלייליסט/i);
      assert.match(plan,/одну тему для трёх занятий|one theme for three lessons|נושא אחד לשלושה שיעורים/);
      assert.match(plan,/Дождись моего подтверждения|Wait for my confirmation|חכה לאישור שלי/);
      assert.equal(await p.locator('#try').getAttribute('href'),'/plan/?lang='+lang);
      assert.equal(await p.locator('#release').textContent(),'1.5.0');
      assert.equal(await p.locator('#groups details').count(),await p.evaluate(()=>LinguistProDirectory.groups.length));
      assert.equal(await p.locator('#groups code').count(),await p.evaluate(()=>LinguistProDirectory.groups.reduce((n,g)=>n+g.tools.length,0)));
      await p.locator('#resume').click();
      assert.equal(await p.locator('#planAction').inputValue(),'resume');
      await p.selectOption('#planMinutes','15');
      await p.click('#copy');
      assert.match(await p.evaluate(()=>window.copied),/15/);
      await p.selectOption('#planAction','find');
      assert.equal(await p.locator('#planScope').inputValue(),'public');
      await p.selectOption('#planScope','personal');
      const recommendations=new Set();
      for(const mode of ['comfort','balanced','challenge']){
        await p.selectOption('#planMode',mode);
        await p.click('#copy');
        const copied=await p.evaluate(()=>window.copied);
        assert.ok(copied.includes('15'));
        for (const id of ['planMode','planScope']) assert.ok(copied.toLowerCase().includes((await p.locator('#'+id+' option:checked').textContent()).toLowerCase()));
        recommendations.add(copied);
        await fits();
      }
      assert.equal(recommendations.size,3);
      await p.locator('.sample').screenshot({path:path.join(out,lang+width+'-find.png')});
      await p.selectOption('#planAction','finish');
      assert.equal(await p.locator('#planPace').isVisible(),false);
      assert.match(await p.locator('#request').textContent(),/подтверждения|confirm|לאישור/);
      await buttons.first().click();
      assert.equal(await p.locator('#planOptions').isVisible(),false);
      assert.equal(await p.locator('#personalPlan').isVisible(),false);
      await p.goto(origin+'/chatgpt/?lang='+lang+'&plan=resume#examples');
      assert.equal(await p.locator('#planAction').inputValue(),'resume');
      await p.locator('#guideLink').click();
      await p.locator('#groups summary').first().focus();
      await p.keyboard.press('Enter');
      assert.equal(await p.locator('#groups details[open] li').count(),4);
      assert.equal(await p.locator('#groups code:visible').count(),0);
      await p.locator('#technical').check();
      assert.equal(await p.locator('#groups code:visible').count(),4);
      for (const summary of (await p.locator('#groups summary').all()).slice(1)) await summary.click();
      assert.equal(await p.locator('#groups code:visible').count(),await p.evaluate(()=>LinguistProDirectory.groups.reduce((n,g)=>n+g.tools.length,0)));
      await fits();
      await p.goto(origin+'/assistant.html');
      assert.equal(await p.locator('#apPublicChat').getAttribute('href'),listing);
      assert.equal(await p.locator('#apDirectory strong').textContent(),'Learn Hebrew with Kolosei.com');
      await p.click('[data-ap-sample="resume"]');
      await p.click('#apExampleCopy');
      assert.match(await p.evaluate(()=>window.copied),/20/);
      await p.locator('#apPublicChat').waitFor();
      assert.equal(await p.locator('#apPlan').getAttribute('href'),'/plan/?view=program');
      assert.equal(await p.locator('#apPlan').textContent(),{ru:'План',en:'Plan',he:'תוכנית'}[lang]);
      signed=true;
      await p.reload();
      await p.locator('#apConnectNow').click();
      await p.locator('#apSettings').waitFor();
      assert.equal(await p.locator('#apSettings').getAttribute('href'),listing);
      assert.match(await p.locator('#apProviderHelp').textContent(),/Learn Hebrew with Kolosei\.com/);
      await p.locator('[value=claude]').check();
      assert.equal(await p.locator('#apSettings').getAttribute('href'),'https://claude.ai/settings/connectors');
      await p.locator('[value=other]').check();
      assert.equal(await p.locator('#apSettings').isVisible(),false);
      await p.goto(origin+'/support.html');
      assert.equal(await p.locator('a[href="'+listing+'"]').count(),2);
      assert.equal(await p.locator('a[href$="#tools"]').count(),2);
      assert.deepEqual(errors,[]);
      console.log('PASS',lang,width);
      await p.close();
    }
  } finally { await browser?.close(); server?.close(); }
}
check().catch(e=>{console.error(e);process.exitCode=1;});
