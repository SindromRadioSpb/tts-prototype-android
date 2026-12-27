// Run via node scripts/art/gouache/shots.js docs/research/visual-depth/2026-12-28/review.cjs
// Disposable anonymous browser. Only public reads on the product origin.
// Default: local public/ over the existing public API. LIVE=1: deployed site.
'use strict';
const assert = require('node:assert/strict');
const routes = {
  studio: ['/', '#classicNextStep:not(.is-state-pending)'],
  library: ['/library.html', '.learning-home-primary'],
  mediatheque: ['/mediatheque.html', '.ml-item .ml-open'],
  news: ['/news.html', '.nw-tile'],
  dictionary: ['/dictionary.html', '#dict-q']
};

function inspect() {
  const issues = [];
  const box = el => el.getBoundingClientRect();
  const visible = el => box(el).width && box(el).height;
  const name = el => el.id || el.className || el.nodeName;
  const controls = document.querySelectorAll('.lp-app-nav-item, .lp-quick-links a, .room-tab, .dict-seg, .ml-space button, .ml-tabs button, #classicNextActionBtn, .v3-onb-go, .classic-nav-card, .classic-nav-tool, .ml-searchbar button, .nw-prefs-open, .nw-group-toggle');
  for (const el of controls) {
    if (!visible(el)) continue;
    const r = box(el);
    if (r.height < 43.9) issues.push([name(el), 'height', r.height]);
    if (r.left < -1 || r.right > innerWidth + 1) issues.push([name(el), 'bounds', r.left, r.right]);
    if (el.scrollWidth - el.clientWidth > 2) issues.push([name(el), 'overflow', el.scrollWidth - el.clientWidth]);
  }
  for (const icon of document.querySelectorAll('.classic-nav-card svg')) {
    if (!visible(icon)) continue;
    const r = box(icon), host = icon.closest('button'), b = box(host);
    if (r.top < b.top || r.bottom > b.bottom || r.left < b.left || r.right > b.right) issues.push([name(host),'icon outside']);
  }
  const a = document.querySelector('#classicComposerPanel'), b = document.querySelector('#classicResultPanel');
  if (a && b && visible(a) && visible(b)) {
    const x = box(a), y = box(b);
    if (x.left < y.right && x.right > y.left && x.top < y.bottom && x.bottom > y.top) issues.push('overlap');
  }
  if (document.documentElement.scrollWidth > innerWidth + 1) issues.push(['viewport', document.documentElement.scrollWidth]);
  return issues;
}

module.exports = async ({ open, shot, ORIGIN }) => {
  const lang = process.env.LANGUI || 'ru', scheme = process.env.SCHEME || 'light';
  const sizes = (process.env.WIDTHS || '1440,380').split(',').map(Number);
  const errors = [];
  const pages = (process.env.CASES || Object.keys(routes).join(',')).split(',');
  const prefix = [process.env.LIVE === '1' ? 'live' : 'draft', process.env.ENGINE || 'chromium', lang, scheme].join('-');
  for (const name of pages) {
    const [route, selector] = routes[name];
    const mobile = sizes[0] < 600;
    const { page, context } = await open({ mobile, scheme, viewport: {width:sizes[0],height:mobile?854:925},
      storage: {'app.locale': lang, appTheme_v1: scheme, phase6Decision_v1: 'declined'} });
    try {
      // The legacy harness passes POST through. Explicitly block all writes.
      await context.route('**/*', r => new URL(r.request().url()).origin === ORIGIN && ['GET','HEAD'].includes(r.request().method()) ? r.fallback() : r.abort());
      await context.routeWebSocket('**/*', socket => socket.close());
      page.on('pageerror', e => errors.push([name, e.message.slice(0,120)]));
      page.setDefaultTimeout(20000);
      await page.emulateMedia({ reducedMotion: process.env.MOTION ? 'no-preference' : 'reduce' });
      await page.goto(ORIGIN + route, {waitUntil:'domcontentloaded',timeout:40000});
      await page.waitForSelector(selector);
      await page.waitForSelector('.lp-app-nav-item[aria-current="page"]');
      await page.evaluate(() => document.fonts.ready);
      if (process.env.LIVE === '1') {
        // Wait for the guest action and late API data to avoid comparing a
        // loading state against a completely rendered screen.
        await page.waitForSelector('.lp-app-nav-account-signin');
        if (name === 'news') await page.locator('.nw-ov-teaser').waitFor({timeout:5000}).catch(() => {});
        if (name === 'dictionary') await page.locator('.dict-empty').first().waitFor({timeout:5000}).catch(() => {});
        await page.waitForTimeout(600);
      }
      const capture = async (id,width) => {
        await page.setViewportSize({width,height:width<600?854:925});
        await page.waitForTimeout(330);
        const issues = await page.evaluate(inspect);
        if (issues.length) errors.push([id, width, issues]);
        assert.equal(await page.locator('html').getAttribute('dir'),lang==='he'?'rtl':'ltr');
        if (!process.env.MOTION) assert.equal(await page.locator('.lp-gouache-air').count(),0);
        await shot(page, prefix+'-'+id+'-'+width, {quality:92});
      };
      if (name==='studio') {
        await page.waitForSelector('#v3OnboardingModal[data-open="1"]');
        for(const width of sizes) await capture('welcome',width);
        await page.locator('#v3OnbTitle').focus();
        await page.keyboard.press('Tab');
        assert.equal(await page.evaluate(()=>document.activeElement.dataset.onbGo),'room');
        assert.ok(await page.evaluate(()=>parseFloat(getComputedStyle(document.activeElement).outlineWidth)>=2));
        await page.keyboard.press('Shift+Tab');
        assert.ok(await page.locator('.v3-onb-close:focus').count());
        await page.keyboard.press('Shift+Tab');
        assert.ok(await page.locator('#v3OnbSignin:focus,[data-onb-go="studio"]:focus').count());
        await page.keyboard.press('Tab');
        assert.ok(await page.locator('.v3-onb-close:focus').count());
        await page.locator('[data-onb-go="studio"]').click();
        await page.waitForSelector('#v3OnboardingModal',{state:'hidden'});
        await page.evaluate(()=>{document.activeElement.blur();scrollTo(0,0);});
      }
      for(const width of sizes) await capture(name,width);
      if (name==='studio') {
        await page.locator('#classicNextActionBtn[data-action="add"]').click();
        await page.waitForSelector('#v3ImportModal:visible');
        await page.keyboard.press('Escape');
        await page.waitForSelector('#v3ImportModal',{state:'hidden'});
      } else if (name==='library') {
        await page.locator('#roomHubSearch').focus();
        assert.ok(await page.evaluate(()=>parseFloat(getComputedStyle(document.activeElement).outlineWidth)>=2));
        await page.locator('#tabLiterary').click();
        await page.waitForSelector('#tabLiterary[aria-selected="true"]');
      } else if (name==='mediatheque') {
        await page.locator('.ml-tabs [data-section="catalog"]').click();
        await page.waitForSelector('[data-section="catalog"][aria-current="page"]');
      } else if (name==='dictionary') {
        await page.locator('#dict-filter-btn').click();
        await page.waitForSelector('#dict-filter-btn[aria-expanded="true"]');
      } else {
        const toggle = page.locator('.nw-group-toggle').first();
        const old = await toggle.getAttribute('aria-expanded');
        await toggle.click();
        assert.notEqual(await toggle.getAttribute('aria-expanded'),old);
      }
    } catch(error) { errors.push([name, String(error).slice(0,300)]); }
    finally { await context.close(); }
  }
  if (errors.length) throw Error(JSON.stringify(errors));
};
