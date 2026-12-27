// Supplemental read-only checks via scripts/art/gouache/shots.js.
// Simulate an unavailable video in management mode and the 40-character language limit.
// The synthetic item and Hebrew input only exist in this disposable browser profile.
'use strict';
const assert = require('node:assert/strict');

module.exports = async ({open, ORIGIN}) => {
  const {page, context} = await open({
    mobile: true, viewport: {width: 380, height: 844},
    storage: {'app.locale': 'ru', appTheme_v1: 'dark', onboardingSeen_v1: 'yes'}
  });
  try {
    await context.route('**/*', r => r.request().method() === 'GET' && r.request().url().startsWith(ORIGIN + '/') ? r.fallback() : r.abort());
    await context.routeWebSocket('**/*', socket => socket.close());
    page.setDefaultTimeout(25000);
    await page.goto(ORIGIN + '/mediatheque.html', {waitUntil: 'domcontentloaded'});
    await page.locator('.ml-section .ml-item .ml-open').first().waitFor();
    await page.evaluate(() => {
      const item = document.querySelector('.ml-section .ml-item');
      const cover = item.querySelector('.ml-cover');
      cover.querySelector('img')?.remove();
      delete cover.dataset.loaded;
      if (cover.parentElement.localName === 'a') cover.parentElement.replaceWith(cover);
      const language = document.createElement('span');
      language.dir = 'auto';
      language.textContent = 'x'.repeat(40);
      item.querySelector('.ml-item-status').append(language);
      const selection = document.createElement('label');
      selection.className = 'ml-selection';
      selection.textContent = 'Выбрать';
      item.prepend(selection);
    });
    for (const width of [320,380,430,699]) {
      await page.setViewportSize({width,height:880});
      const result = await page.evaluate(() => {
        const host = document.querySelector('.ml-section .ml-item');
        const [cover,title,selection] = ['.ml-cover','h3','.ml-selection'].map(sel => host.querySelector(sel).getBoundingClientRect());
        const meta = host.querySelector('.ml-item-status');
        return {
          separate: cover.right <= title.left,
          noOverlap: selection.top >= cover.bottom || selection.bottom <= cover.top,
          wrap: meta.scrollWidth <= meta.clientWidth + 1,
          noScroll: document.documentElement.scrollWidth <= innerWidth
        };
      });
      console.log(width,result);
      assert.ok(Object.values(result).every(Boolean));
    }
    await page.goto(ORIGIN + '/', {waitUntil: 'domcontentloaded'});
    await page.locator('#classicNextActionBtn').waitFor();
    await page.locator('#inputText').fill('שָׁלוֹם עוֹלָם');
    await page.waitForSelector('#classicNextActionBtn[data-action="table"]');
    await page.evaluate(() => localStorage.setItem('lp_look_v1','classic'));
    await page.reload({waitUntil: 'domcontentloaded'});
    await page.evaluate(() => window.v3OnboardingShow());
    await page.waitForSelector('#v3OnboardingModal[data-open="1"]');
    assert.equal(await page.locator('.v3-onb-landscape').isVisible(),false);
    await page.locator('.v3-onb-close').click();
    assert.equal(await page.locator('#v3OnboardingModal').isVisible(),false);
    console.log('Input and Classic mode OK');
  } finally {
    await context.close();
  }
};
