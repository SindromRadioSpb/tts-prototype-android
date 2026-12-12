const {chromium, webkit, devices} = require('playwright');
const assert = require('node:assert/strict');
const base = 'https://linguistpro.kolosei.com';
const works = [
  ['short','media-193d1830a8f567dcf21e','work-02fc15f70eeb40d82858dde6','0c3af5f87dc77404aec9663c70a7a1142e167fd3f1892b731acca3c6bfc63c5a',147],
  ['long','media-c107c94742cbe8d2fbf0','work-0af7d3f6647c805f98be4a65','a1c6c14343360462cbcd9ba30accb1c1ebeb44357227a0cf224a46411535eba1',1460],
];
(async () => {
  for (const [tag, engine, device] of [['desktop',chromium,'Desktop Chrome'], ['mobile',webkit,'iPhone 13']]) {
    const browser = await engine.launch();
    try {
      for (let sample = 1; sample <= Number(process.argv[2] || 5); sample++) {
        for (const [length,slug,work,snapshot,expectedRows] of works) {
          const context = await browser.newContext({...devices[device], locale:'ru-RU'});
          try {
            const page = await context.newPage();
            const url = new URL('/library.html',base);
            url.search = new URLSearchParams({public_corpus:slug, public_work:work, public_snapshot:snapshot, from:'mediatheque'});
            for (const visit of ['first','repeat']) {
              const start = Date.now();
              await page.goto(url.href,{waitUntil:'commit',timeout:60000});
              const rows = page.locator('#roomReaderTable tbody tr[data-row-idx]');
              await rows.first().waitFor({timeout:120000});
              const elapsed = Date.now()-start;
              assert.equal(await rows.count(), expectedRows);
              console.log(JSON.stringify({tag,sample,length,visit,elapsed}));
            }
          } finally { await context.close(); }
        }
      }
    } finally { await browser.close(); }
  }
})().catch(error => {console.error(error); process.exitCode=1;});
