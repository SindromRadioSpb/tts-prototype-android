'use strict';
// Serve the real Reading Room entry point and an existing immutable copy of
// the original supplier atlas from disk. No requests to production, no uploads.
const assert = require('node:assert/strict');
const { createServer } = require('node:http');
const { once } = require('node:events');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require(process.env.LP_PLAYWRIGHT || 'playwright');
const { seedWordStatus, assertStatusPaint } = require('./atlasWordStatusBrowserHelper.cjs');

const id = 'lathe97002-source', route = '/data/atlas/' + id + '/';
const supplier = process.env.LP_ATLAS_SOURCE_DATA;
const overlay = process.env.LP_ATLAS_READING_OVERLAY;
if (!supplier) throw new Error('Set LP_ATLAS_SOURCE_DATA to an existing original-booklet release directory');
const publicDir = path.resolve(__dirname, '../public');
const mime = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.css':'text/css', '.json':'application/json',
  '.png':'image/png', '.svg':'image/svg+xml', '.webp':'image/webp', '.wasm':'application/wasm' };
let layerRequests = 0;
const server = createServer(async (req, res) => {
  try {
    let name = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
    if (req.method !== 'GET') { res.writeHead(405).end(); return; }
    if (name === '/study-library.html') name = '/library.html';
    const isData = name.startsWith(route);
    if (name === route + 'context-ai/external.json') layerRequests++;
    const dir = isData ? path.resolve(supplier) : publicDir;
    const file = path.resolve(dir, isData ? name.slice(route.length) : '.' + name);
    if (!file.startsWith(dir + path.sep)) { res.writeHead(404).end(); return; }
    const candidate = isData && overlay ? path.resolve(overlay, name.slice(route.length)) : null;
    const bytes = candidate && candidate.startsWith(path.resolve(overlay) + path.sep)
      ? await fs.readFile(candidate).catch(() => fs.readFile(file)) : await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': mime[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-store' }).end(bytes);
  } catch (_) { res.writeHead(404).end(); }
});

(async () => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch(process.env.LP_CHROME_EXE ? { executablePath: process.env.LP_CHROME_EXE } : {});
    const sectionData = JSON.parse(await fs.readFile(path.join(supplier, 'sections/external.json'), 'utf8'));
    const sample = sectionData.pages.find(p => p.page === 194).items.find(i => i.id === id + ':p194:facing-motion');
    assert.ok(sample && !sample.he_niqqud && !sample.translit && !sample.translit_ru);
    for (const width of [1440, 390]) {
      const context = await browser.newContext({ viewport: { width, height: 900 }, serviceWorkers: 'block' });
      try {
        await context.route('**/*', handler => new URL(handler.request().url()).origin === origin ? handler.continue() : handler.abort());
        const tab = await context.newPage(), errors = [], requests = [];
        tab.on('pageerror', error => errors.push(error.message));
        tab.on('response', response => {
          if (response.status() >= 400 || response.url().includes(route)) requests.push(response.status() + ' ' + new URL(response.url()).pathname);
        });
        await tab.goto(origin + '/study-library.html#room=atlas%3A' + id + '&sec=external&pg=194', { waitUntil: 'domcontentloaded' });
        const row = tab.locator('[data-ref="' + sample.id + '"]').first();
        try { await row.waitFor({ state:'visible', timeout:12000 }); }
        catch (error) { console.error({ errors, requests, body:(await tab.locator('body').innerText()).slice(0,1200) }); throw error; }
        await tab.locator('.atlas-view-btn').click();
        await tab.locator('.atlas-view-panel [data-preset="three"]').click();
        assert.equal(await tab.locator('.atlas-source-columns-note').isVisible(), true);
        assert.equal(await row.locator('.atlas-he-sole').isVisible(), true);
        assert.equal(await row.locator('.atlas-niqqud, .atlas-translit').count(), 0);
        assert.equal(await row.locator('.atlas-ru').innerText(), sample.ru);
        await tab.locator('.atlas-view-panel [data-atlas-reading-toggle="on"]').check();
        const word = row.locator('.rm-w[data-atlas-reading-source="context"], .rm-w[data-atlas-reading-source="expression"]').first();
        await row.scrollIntoViewIfNeeded();
        await word.waitFor({ state:'visible', timeout:15000 });
        const label = await word.evaluate(node => ({
          attr:node.getAttribute('data-atlas-reading-gloss'),
          css:getComputedStyle(node, '::before').content,
          source:node.getAttribute('data-atlas-reading-source'),
          display:getComputedStyle(node).display,
        }));
        assert.ok(label.attr && label.attr !== '—' && label.css.includes(label.attr));
        assert.equal(label.display, 'inline-flex');
        assert.ok(layerRequests >= 1);
        console.log(width, sample.id, label.source, label.attr);
        if (overlay && process.env.LP_ATLAS_ACCEPT_STATUS === '1') {
          const pageURL = origin + '/study-library.html#room=atlas%3A' + id + '&sec=cutting-examples&pg=206';
          await tab.goto(pageURL, { waitUntil:'domcontentloaded' });
          const screenshot = tab.locator('[data-ref="' + id + ':p206:parallel"]').first();
          await tab.locator('.atlas-view-btn').click();
          await tab.locator('.atlas-view-panel [data-preset="three"]').click();
          const colour = tab.locator('[data-atlas-colours]');
          await colour.uncheck();
          await tab.locator('[data-atlas-reading-toggle="on"]').check();
          await screenshot.scrollIntoViewIfNeeded();
          const word = screenshot.locator('.atlas-niqqud .rm-w[data-atlas-reading-gloss]:visible').first();
          try { await word.waitFor({timeout:15000}); }
          catch (error) { console.error({ url:tab.url(), errors, row:await screenshot.innerHTML().catch(()=>null) }); throw error; }
          const mark = await seedWordStatus(word);
          const target = screenshot.locator('.atlas-niqqud .rm-w[data-w-offset="' + mark.offset + '"]');
          const glossLabel = await target.getAttribute('data-atlas-reading-gloss');
          await assertStatusPaint(target, false, glossLabel);
          await colour.check();
          try { await assertStatusPaint(target, true, glossLabel); }
          catch (error) { console.error(mark, await target.evaluate(el=>({html:el.outerHTML,parent:el.closest('section')?.className,bg:getComputedStyle(el).backgroundColor}))); throw error; }
          await colour.uncheck();
          await assertStatusPaint(target, false, glossLabel);
          assert.equal(await tab.evaluate(async key => (await window.__localDB.getKnownWordStates())[key], mark.key), 'known');
          await colour.check();
          await tab.reload({waitUntil:'domcontentloaded'});
          await tab.locator('.atlas-view-btn').click();
          assert.equal(await colour.isChecked(), true);
          await target.scrollIntoViewIfNeeded();
          await screenshot.locator('.atlas-niqqud .rm-w[data-w-offset="' + mark.offset + '"][data-atlas-reading-gloss]').waitFor({timeout:15000});
          await assertStatusPaint(target, true, glossLabel);
          assert.equal(await target.evaluate(el => getComputedStyle(el.closest('[data-col]')).direction), 'rtl');
          if (width === 390) {
            const column = screenshot.locator('.atlas-niqqud');
            assert.equal(await column.evaluate(el => {
              const bounds = el.getBoundingClientRect();
              return [...el.querySelectorAll('.rm-w[data-atlas-reading-gloss]')].every(word => {
                const b = word.getBoundingClientRect();
                return b.left >= bounds.left - 2 && b.right <= bounds.right + 2 && word.scrollWidth <= word.clientWidth + 2;
              });
            }), true, 'Hebrew interlinear hints fit the narrow source column');
          }
          assert.equal(await tab.evaluate(async key => (await window.__localDB.getKnownWordStates())[key], mark.key), 'known');
          console.log(width, 'p206 saved word paint, independent hint, off/on, refresh and RTL OK');
        }
        if (overlay && process.env.LP_ATLAS_OBJECTS_ONLY === '1') {
          await tab.goto(origin + '/study-library.html#room=atlas%3A' + id + '&sec=resistance&pg=270', { waitUntil:'domcontentloaded' });
          const table = tab.locator('[data-ref="' + id + ':p270:specific-cutting-resistance-values"]').first();
          const caption = table.locator('caption .atlas-row');
          const header = table.locator('td[data-cell="0:0"]');
          await caption.waitFor({timeout:15000});
          assert.equal(await header.getAttribute('colspan'), '7');
          assert.equal(await table.locator('td[data-cell="1:0"]').innerText(), '3.2');
          assert.equal(await table.locator('td[data-cell="1:7"]').innerText(), 'σ [N/mm²]');
          assert.equal(await table.locator('td[data-cell="1:0"] .rm-w, td[data-cell="1:7"] .rm-w').count(), 0);
          await tab.locator('.atlas-view-btn').click();
          await tab.locator('.atlas-view-panel [data-preset="all"]').click();
          await tab.locator('[data-atlas-reading-toggle="on"]').check();
          for (const obj of [caption,header]) {
            await obj.scrollIntoViewIfNeeded();
            for (const col of ['.atlas-he:not(.atlas-niqqud)', '.atlas-niqqud', '.atlas-translit[lang=he-Latn]', '.atlas-ru']) {
              assert.equal(await obj.locator(col).isVisible(), true, col);
            }
            await obj.locator('.atlas-niqqud .rm-w[data-atlas-reading-source="missing"]').first().waitFor({timeout:15000});
            assert.equal(await obj.locator('[data-atlas-reading-source="context"], [data-atlas-reading-source="expression"]').count(), 0);
          }
          await tab.evaluate(() => { window.print = () => { window.__atlasPrinted = true; }; });
          const scope = tab.locator('select').filter({has:tab.locator('option[value="range"]')});
          await scope.selectOption('range');
          await tab.locator('input[maxlength="12"]').fill('270-270');
          await tab.locator('.atlas-print-btn').click();
          await tab.waitForFunction(() => window.__atlasPrinted === true, null, {timeout:15000});
          await tab.emulateMedia({media:'print'});
          const printed = tab.locator('.atlas-print-root [data-ref="' + id + ':p270:specific-cutting-resistance-values"]').first();
          const printedHead=printed.locator('td[data-cell="0:0"]');
          assert.equal(await printedHead.getAttribute('colspan'), '7');
          assert.equal(await printed.locator('td[data-cell="1:0"]').innerText(), '3.2');
          for (const obj of [printed.locator('caption'),printedHead]) {
            assert.equal(await obj.locator('[data-print-col="he"]').isVisible(), true);
            assert.equal(await obj.locator('[data-print-col="niqqud"]').isVisible(), true);
            assert.equal(await obj.locator('[data-print-col="translit"]').isVisible(), true);
            assert.equal(await obj.locator('.atlas-paper-translation').isVisible(), true);
            assert.equal(await obj.locator('.atlas-paper-context').count(), 0);
          }
          console.log(width, 'real p270 caption and merged cell multilayer, numeric and math geometry, no invented context, print OK');
        }
        if (overlay && process.env.LP_ATLAS_OBJECTS_ONLY !== '1') {
          await tab.goto(origin + '/study-library.html#room=atlas%3A' + id + '&sec=cutting-examples&pg=207', { waitUntil:'domcontentloaded' });
          const legend = tab.locator('.atlas-regions li[data-region="' + id + ':p207:chip-length:curled"] .rm-w:visible').first();
          await legend.click({timeout:15000});
          assert.equal(await tab.locator('.atlas-rg[data-region="' + id + ':p207:chip-length:curled"].atlas-hl').count(), 1);
          assert.equal(await tab.locator('.rm-sheet.rm-open').count(), 0);
          await legend.click();
          const card = tab.locator('.rm-sheet.rm-open .rm-head-form');
          await card.locator('.rm-head-translit').getByText('shvav',{exact:true}).waitFor({timeout:12000});
          assert.equal((await card.locator('.rm-word').innerText()).normalize('NFC'), 'שְׁבָב'.normalize('NFC'));
          const enriched = tab.locator('[data-ref="' + id + ':p206:relative"]').first();
          assert.equal(await enriched.locator('.atlas-niqqud').isVisible(), true);
          assert.equal(await enriched.locator('.atlas-translit[lang=he-Latn]').isVisible(), true);
          console.log(width, 'exact reviewed figure legend and reading overlay');
          if (process.env.LP_ATLAS_ACCEPT_SCREENSHOT === '1') {
            await tab.keyboard.press('Escape');
            await tab.locator('.atlas-view-btn').click();
            for (const key of ['he', 'niqqud', 'translit', 'ru']) {
              await tab.locator('.atlas-col-group input[data-col="' + key + '"]').check();
            }
            await tab.locator('.atlas-view-panel [data-atlas-reading-toggle="on"]').check();
            await tab.locator('.atlas-view-btn').click();
            const screenshotRows = ['parallel','one-revolution','feed-example'];
            for (const sid of screenshotRows) {
              const material = tab.locator('[data-ref="' + id + ':p206:' + sid + '"]').first();
              await material.scrollIntoViewIfNeeded();
              for (const col of ['.atlas-he:not(.atlas-niqqud)', '.atlas-niqqud', '.atlas-translit[lang=he-Latn]', '.atlas-ru']) {
                assert.equal(await material.locator(col).isVisible(), true, sid + col);
              }
              const hint = material.locator('.atlas-niqqud [data-atlas-reading-source="context"], .atlas-niqqud [data-atlas-reading-source="expression"]').first();
              await hint.waitFor({timeout:12000});
              assert.ok(await hint.evaluate(el => {
                const label=el.getAttribute('data-atlas-reading-gloss');
                return label && label !== '—' && getComputedStyle(el,'::before').content.includes(label);
              }), sid + ' displays real context');
            }
            await tab.evaluate(() => { window.print = () => { window.__atlasPrinted = true; }; });
            const scope = tab.locator('select').filter({has:tab.locator('option[value="range"]')});
            await scope.selectOption('range');
            await tab.locator('input[maxlength="12"]').fill('206-206');
            await tab.locator('.atlas-print-btn').click();
            await tab.waitForFunction(() => window.__atlasPrinted === true, null, {timeout:15000});
            await tab.emulateMedia({media:'print'});
            for (const sid of screenshotRows) {
              const pair = tab.locator('.atlas-print-root [data-ref="' + id + ':p206:' + sid + '"]');
              for (const col of ['he','niqqud','translit']) assert.equal(await pair.locator('[data-print-col="' + col + '"]').isVisible(), true, sid + col);
              assert.equal(await pair.locator('.atlas-paper-translation').isVisible(), true);
              assert.equal(await pair.locator('.atlas-paper-context').isVisible(), true);
            }
            if (process.env.LP_ATLAS_PRINT_OUTPUT && width === 1440) await tab.pdf({path:process.env.LP_ATLAS_PRINT_OUTPUT,preferCSSPageSize:true});
            console.log(width, 'all four columns and actual context in screenshot rows and print');
          }
        }
      } finally { await context.close(); }
    }
  } finally { await browser?.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
