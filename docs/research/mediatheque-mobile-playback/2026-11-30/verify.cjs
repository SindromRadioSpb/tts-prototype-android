'use strict';
// Usage from the repository root: node <this-file> iphone|android|desktop daily|short 30
// A fresh anonymous browser context uses the served application and its normal cache.
const assert = require('node:assert/strict');
const { chromium, webkit, devices } = require('playwright');
const [profile = 'iphone', material = 'daily', count = '30', vocabulary = 'empty'] = process.argv.slice(2);
const profiles = {iphone: [webkit, 'iPhone 13'], android: [chromium, 'Pixel 7'], desktop: [chromium, 'Desktop Chrome']};
const [engine, device] = profiles[profile];
const base = 'https://linguistpro.kolosei.com';
const chars = material === 'daily' ? 'Эди Коэн' : 'ЭРАН. Входящий звонок -1';
const ready = '#ml-root[aria-busy=false]';

async function goToMaterial(page) {
  await page.goto(base + '/mediatheque.html?space=public&section=catalog', {waitUntil:'domcontentloaded'});
  await page.locator(ready).waitFor();
  await page.locator('.ml-item h3 a').first().waitFor();
  console.log('catalog ready',profile);
  if (material === 'daily') {
    const daily = page.locator('a[href*="category=m_daily_video"]:visible').first();
    if (await daily.count()) await daily.click();
    else {
      await page.locator('[data-action="open-filters"]:visible').click();
      await page.locator('#ml-picker-search').fill('Видео дня');
      await page.locator('button[data-id="m_daily_video"]:visible').first().click();
      await page.locator('#ml-form button[type="submit"]').click();
    }
    await page.locator('#ml-scope-search').fill(chars);
  } else await page.locator('#ml-search').fill(chars);
  await page.waitForFunction(q => JSON.parse(new URL(location.href).searchParams.get('filters') || '{}').q === q,chars);
  const card = page.locator('.ml-item h3 a').filter({hasText: chars}).first();
  await card.waitFor();
  return card;
}

async function run() {
  const browser = await engine.launch();
  const report = { profile, device, vocabulary, material: chars, runs: [], errors: [], blockedEmbedAdRequests:0 };
  try {
    const iosChrome = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/140.0.0.0 Mobile/15E148 Safari/604.1';
    const ctx = await browser.newContext({...devices[device], locale:'ru-RU',
      ...(profile === 'iphone' ? {userAgent:iosChrome} : {})});
    report.userAgent = profile === 'iphone' ? iosChrome : devices[device].userAgent;
    const page = await ctx.newPage();
    page.setDefaultTimeout(90000);
    page.on('crash', () => report.errors.push('page crashed'));
    page.on('pageerror', e => {
      if (/google\.com\/pagead\/.*access control/i.test(e.message)) report.blockedEmbedAdRequests++;
      else report.errors.push(e.message);
    });
    const card = await goToMaterial(page).catch(async error => {
      console.error('catalog', page.url(), (await page.locator('body').innerText({timeout:3000})).slice(0,800));
      throw error;
    });
    // This isolated guest profile is destroyed when its browser closes.
    async function localMark(write) {
      return page.evaluate(async write => {
        const script = performance.getEntriesByType('resource').find(r => new URL(r.name).pathname === '/db/local-db.js');
        const db = await import(script.name);
        await db.initLocalDB();
        if (write) await db.setWordStatus('pid:1','known');
        return db.getWordStatus('pid:1');
      },write);
    }
    if (vocabulary === 'marked') assert.equal(await localMark(true),'known');
    for (const visit of ['first','repeat']) {
      const url = new URL(await card.getAttribute('href'), base);
      const documents = [];
      const trackPage = request => {
        if (request.isNavigationRequest() && request.frame() === page.mainFrame()) documents.push(new URL(request.url()).pathname);
      };
      page.on('request', trackPage);
      console.log('open',visit,url.pathname);
      const start = Date.now();
      await card.click({noWaitAfter:true});
      try {
        await page.locator('#roomReaderTable tbody tr[data-row-idx]').first().waitFor({timeout:150000});
      } catch (error) {
        console.error('reader',page.url(),(await page.locator('body').innerText({timeout:3000})).slice(0,1400));
        throw error;
      }
      const run = {visit, firstRowsMs:Date.now()-start, documents, work:url.searchParams.get('public_work')};
      report.runs.push(run);
      const rows = page.locator('#roomReaderTable tbody tr[data-row-idx]');
      run.rows = await rows.count();
      console.log(visit, "rows", run.rows, "after", run.firstRowsMs, "ms");
      assert.ok(run.rows > 100);
      await page.waitForFunction(() => !!window.StudioMediaKaraoke?.getAudioEl()?.isYouTube);
      run.playerReadyMs = Date.now()-start;
      assert.equal(new URL(page.url()).searchParams.get('public_work'),run.work);
      const player = page.frameLocator('#roomMediaYtMount iframe');
      const play = player.locator('.ytmCuedOverlayPlayButton:visible,.ytp-large-play-button:visible').first();
      const playing = () => (window.StudioMediaKaraoke?.getAudioEl()?.currentTime || 0) > 0.25 &&
        window.StudioMediaKaraoke.isActive();
      const bringPlayerIntoView = () => page.locator('#roomMediaYtMount iframe').evaluate(frame => {
        const r = frame.getBoundingClientRect();
        if (document.elementFromPoint(r.left + r.width/2, r.top + r.height/2) === frame) return false;
        frame.scrollIntoView({block:'center', behavior:'instant'});
        return true;
      });
      run.scrolledToPlayer = await bringPlayerIntoView();
      const pressed = Date.now();
      run.playPresses = 0;
      async function pressPlay() {
        if (profile === 'desktop') await play.click({timeout:12000});
        else await play.tap({timeout:12000});
        run.playPresses++;
      }
      try {
        if (await page.evaluate(playing)) run.alreadyPlaying = true;
        else {
          try { await pressPlay(); }
          catch (err) {
            if (!await page.evaluate(playing)) throw err;
            run.alreadyPlaying = true;
          }
        }
        try { await page.waitForFunction(playing, null, {timeout:8000}); }
        catch (err) {
          // A cued YouTube embed can keep its native Play button after the first tap.
          // Record the extra user action separately from a successful one-tap start.
          if (!await play.isVisible() || await page.locator('#roomMediaBarNote[data-youtube-error]').count()) throw err;
          if (await bringPlayerIntoView()) run.scrolledToPlayer = true;
          await pressPlay();
          await page.waitForFunction(playing, null, {timeout:27000});
        }
      } catch (err) {
        run.playerMessage = await player.locator('body').innerText({timeout:3000}).then(s => s.slice(0,500)).catch(()=>null);
        run.videoState = await player.locator('video').first().evaluate(v => ({
          time:v.currentTime, paused:v.paused, ready:v.readyState, error:v.error?.code
        }),undefined,{timeout:3000}).catch(()=>null);
        run.adapterState = await page.evaluate(()=>({time:window.StudioMediaKaraoke?.getAudioEl()?.currentTime,
          active:window.StudioMediaKaraoke?.isActive(), row:document.querySelector('.smk-row-active')?.dataset.rowIdx,
          hint:document.querySelector('#roomMediaBarNote')?.innerText, youtubeError:document.querySelector('#roomMediaBarNote')?.dataset.youtubeError}));
        throw err;
      }
      if (!run.alreadyPlaying) run.playAfterPressMs = Date.now()-pressed;
      const target = visit === 'first' ? Number(count) : 1;
      Object.assign(run, await page.evaluate(async limit => {
        const seen = new Set();
        const start = Date.now();
        const firstTime = window.StudioMediaKaraoke.getAudioEl().currentTime;
        while (Date.now()-start < 210000 && seen.size < limit) {
          const idx = document.querySelector('#proTable .smk-row-active')?.dataset.rowIdx;
          if (idx != null) seen.add(Number(idx));
          await new Promise(resolve=>setTimeout(resolve,200));
        }
        return {firstTime,endTime:window.StudioMediaKaraoke.getAudioEl()?.currentTime,
          activeRows:[...seen], nodes:document.getElementsByTagName('*').length,
          heap:performance.memory?.usedJSHeapSize, serviceWorker:!!navigator.serviceWorker?.controller};
      },target));
      console.log(JSON.stringify(run));
      assert.ok(run.activeRows.length >= target, 'video clock and row highlight progress');
      if (visit === 'repeat' && material === 'daily' && Number(count) >= 20) {
        const previous = report.runs[0].activeRows.at(-1);
        assert.ok(run.activeRows[0] >= previous-4, 'reopening resumes near the previous line');
      }
      if (vocabulary === 'marked') assert.equal(await localMark(false),'known');
      page.off('request',trackPage);
      if (visit === 'first') {
        await page.locator('#readerBack').click();
        await page.locator(ready).waitFor();
        assert.equal(new URL(page.url()).pathname,'/mediatheque.html');
        if (material === 'daily') assert.equal(await page.locator('#ml-scope-search').inputValue(),chars);
        await card.waitFor();
      }
    }
    assert.deepEqual(report.errors,[]);
  } finally { console.log(JSON.stringify(report)); await browser.close(); }
}

run().catch(e=>{console.error(e);process.exitCode=1;});
