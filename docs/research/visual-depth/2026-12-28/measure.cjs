// node docs/research/visual-depth/2026-12-28/measure.cjs [pairs=5] [--studio] [--motion] [--same-page]
// Isolate the two shared stylesheets by default. With --studio compare the
// Russian Studio HTML and locale as well. Other resources stay identical.
// Disposable Chromium profiles, local static files, no API and no SW.
// Style/layout use renderer thread time. FCP and tableMs are wall times.
// earlyShifts sums layout shifts during startup only, not full-session CLS.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { once } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const express = require('express');
const { chromium } = require('playwright');

const root = path.resolve(__dirname, '../../../..');
const baseline = 'f716d0e80';
const pairs = Number(process.argv.slice(2).find(arg => !arg.startsWith('--')) ?? 5);
assert(Number.isSafeInteger(pairs) && pairs > 0);
const samePage = process.argv.includes('--same-page');
const reducedMotion = process.argv.includes('--motion') ? 'no-preference' : 'reduce';
const css = ['/css/lp-gouache.css', '/css/app-nav.css'];
const files = process.argv.includes('--studio') ? [...css, '/index.html', '/i18n/locales/ru.js'] : css;
const overrides = {};
const sizes = {};
for (const arm of ['before', 'after']) {
  overrides[arm] = new Map();
  sizes[arm] = { bytes: 0, gzipBytes: 0, cssBytes: 0, cssGzipBytes: 0 };
  for (const file of files) {
    const data = arm === 'before'
      ? execFileSync('git', ['show', baseline + ':public' + file], { cwd: root, maxBuffer: 8 * 1024 * 1024 })
      : fs.readFileSync(path.join(root, 'public', file));
    overrides[arm].set(file, data);
    const compressed = gzipSync(data).length;
    sizes[arm].bytes += data.length;
    sizes[arm].gzipBytes += compressed;
    if (css.includes(file)) {
      sizes[arm].cssBytes += data.length;
      sizes[arm].cssGzipBytes += compressed;
    }
  }
}

function serve(arm) {
  const app = express();
  app.use((req, res, next) => {
    res.set('Cross-Origin-Opener-Policy', 'same-origin');
    res.set('Cross-Origin-Embedder-Policy', 'require-corp');
    next();
  });
  app.get(files, (req, res) => res.type(path.extname(req.path)).send(overrides[arm].get(req.path)));
  app.use(express.static(path.join(root, 'public')));
  app.use((req, res) => res.status(404).json({}));
  return app.listen(0, '127.0.0.1');
}

async function sample(browser, origin, width) {
  const mobile = width === 380;
  const context = await browser.newContext({
    viewport: { width, height: mobile ? 844 : 900 }, isMobile: mobile, hasTouch: mobile,
    serviceWorkers: 'block', locale: 'ru-RU', colorScheme: 'light', reducedMotion
  });
  try {
    await context.route(url => url.origin !== origin, route => route.abort());
    await context.routeWebSocket('**/*', ws => ws.close());
    await context.addInitScript(() => {
      localStorage.setItem('app.locale', 'ru');
      localStorage.setItem('onboardingSeen_v1', '1');
      localStorage.setItem('phase6Decision_v1', 'declined');
      performance.setResourceTimingBufferSize(1000);
      window.earlyShifts = 0;
      new PerformanceObserver(list => {
        for (const e of list.getEntries()) if (!e.hadRecentInput) window.earlyShifts += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send('Performance.enable', { timeDomain: 'threadTicks' });
    async function metrics() {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const values = Object.fromEntries(metrics.map(m => [m.name, m.value]));
      return { style: values.RecalcStyleDuration * 1000, layout: values.LayoutDuration * 1000 };
    }
    await page.goto(origin + '/index.html', { waitUntil: 'load' });
    await page.evaluate(() => document.fonts.ready);
    // Sample a bounded quiet window before deliberately inserting the table.
    await page.waitForTimeout(500);
    const shell = await page.evaluate(() => {
      const assets = performance.getEntriesByType('resource')
        .filter(e => e.responseStatus === 200 && /\.(?:css|woff2?|webp|png|svg|jpe?g|avif|gif)$/i.test(new URL(e.name).pathname));
      return {
        assets: assets.map(e => new URL(e.name).pathname).sort(),
        assetRequests: assets.length,
        assetBytes: assets.reduce((n, e) => n + e.encodedBodySize, 0),
        fcpMs: performance.getEntriesByName('first-contentful-paint')[0]?.startTime,
        earlyShifts: window.earlyShifts,
        overflowPx: document.documentElement.scrollWidth - innerWidth,
        pigment: getComputedStyle(document.body).getPropertyValue('--lp-primary').trim()
      };
    });
    assert(shell.pigment && shell.fcpMs > 0 && css.every(file => shell.assets.includes(file)), JSON.stringify(shell));
    const loaded = await metrics();
    // Exercise the real row builder. A layout read includes synchronous styling
    // and sizing. Later annotation batches, audio and scrolling are out of scope.
    const draw = () => page.evaluate(() => {
      const rows = Array.from({ length: 1000 }, (_, i) => ({
        he: 'היום אני קורא ספר', he_niqqud: 'הַיּוֹם אֲנִי קוֹרֵא סֵפֶר',
        translit: 'hayom ani kore sefer', ru: 'Сегодня я читаю книгу ' + i,
        _v3_sentenceId: 'row' + i, _v3_textId: 'sample'
      }));
      const start = performance.now();
      window.renderTable(rows);
      const table = document.querySelector('#tableContainer #proTable');
      if (!table?.offsetHeight || table.tBodies[0].rows.length !== rows.length) throw Error('Missing Studio table');
      return performance.now() - start;
    });
    if (samePage) {
      // Reuse the actual renderer and the same content to isolate just the style
      // difference. Clear the last table before switching, outside the timer.
      const sheets = ['before','after'].map(arm => overrides[arm].get(css[0]).toString());
      await page.evaluate(styles => {
        const link = Array.from(document.styleSheets).find(s => s.href?.includes('lp-gouache.css'));
        link.disabled = true;
        window.comparison = styles.map(source => {
          const style = document.createElement('style');
          style.textContent = source;
          link.ownerNode.after(style);
          style.sheet.disabled = true;
          return style.sheet;
        });
      }, sheets);
      const runs = {before:[], after:[]};
      for (let pair = 0; pair <= pairs; pair++) {
        for (const index of pair % 2 ? [1,0] : [0,1]) {
          await page.evaluate(i => {
            window.renderTable([]);
            window.comparison.forEach((s, k) => { s.disabled = i !== k; });
            void document.body.offsetHeight;
          },index);
          await page.waitForTimeout(90);
          const start = await metrics();
          const tableMs = await draw();
          const end = await metrics();
          if (pair) runs[index ? 'after' : 'before'].push({
            tableMs, tableStyleMs: end.style - start.style, tableLayoutMs: end.layout - start.layout
          });
        }
      }
      assert.deepEqual(errors, []);
      const result = {width, runs};
      for (const metric of ['tableMs','tableStyleMs','tableLayoutMs']) {
        const a = runs.before.map(v => v[metric]), b = runs.after.map(v => v[metric]);
        const diff = b.map((v,i) => v - a[i]), delta = median(diff);
        result[metric] = {before:median(a), after:median(b), pairedDelta:delta, mad:median(diff.map(v => Math.abs(v-delta)))};
      }
      return result;
    }
    const tableMs = await draw();
    const rendered = await metrics();
    assert.deepEqual(errors, []);
    return {
      ...shell, shellStyleMs: loaded.style, shellLayoutMs: loaded.layout,
      tableMs, tableStyleMs: rendered.style - loaded.style, tableLayoutMs: rendered.layout - loaded.layout
    };
  } finally {
    await context.close();
  }
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return +((sorted[mid] + sorted[sorted.length - 1 - mid]) / 2).toFixed(4);
}

function summarize(samples) {
  const result = {};
  for (const key of Object.keys(samples[0])) {
    if (typeof samples[0][key] !== 'number') continue;
    result[key] = median(samples.map(s => s[key]));
  }
  result.maxOverflowPx = Math.max(...samples.map(s => s.overflowPx));
  result.uniqueAssets = new Set(samples.flatMap(s => s.assets)).size;
  return result;
}

// Pair adjacent runs to reduce sensitivity to changing machine load. MAD
// describes the observed scatter around the paired median, not a confidence bound.
function compare({ before, after }) {
  const delta = {}, mad = {};
  for (const key of Object.keys(before[0]).filter(k => k.endsWith('Ms') || k === 'earlyShifts')) {
    const diffs = after.map((s, i) => s[key] - before[i][key]);
    delta[key] = median(diffs);
    mad[key] = median(diffs.map(d => Math.abs(d - delta[key])));
  }
  const oldAssets = new Set(before.flatMap(s => s.assets)), newAssets = new Set(after.flatMap(s => s.assets));
  return {
    before: summarize(before), after: summarize(after), pairedDelta: delta, pairedMAD: mad,
    added: [...newAssets].filter(file => !oldAssets.has(file)),
    removed: [...oldAssets].filter(file => !newAssets.has(file))
  };
}

(async () => {
  const browser = await chromium.launch();
  const servers = { before: serve('before'), after: serve('after') };
  try {
    await Promise.all(Object.values(servers).map(server => once(server, 'listening')));
    const report = { baseline, files, samePage, chromium: browser.version(), reducedMotion, pairs, sizes, medians: {} };
    for (const width of [1440, 380]) {
      if (samePage) {
        const origin = 'http://127.0.0.1:' + servers.after.address().port;
        report.medians[width] = await sample(browser,origin,width);
        continue;
      }
      const runs = { before: [], after: [] };
      for (let i = 0; i <= pairs; i++) {
        for (const arm of i % 2 ? ['after', 'before'] : ['before', 'after']) {
          const origin = 'http://127.0.0.1:' + servers[arm].address().port;
          const data = await sample(browser, origin, width);
          if (i > 0) runs[arm].push(data); // discard one warm-up pair per viewport
        }
      }
      report.medians[width] = compare(runs);
    }
    console.log(JSON.stringify(report, null, 2));
  } finally {
    for (const server of Object.values(servers)) server.close();
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
