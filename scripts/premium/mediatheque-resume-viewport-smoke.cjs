#!/usr/bin/env node
'use strict';

// O-182: exercise the actual Mediatheque Continue link in a fresh iPhone WebKit
// profile. Local synthetic material, no live accounts, providers or media needed.
const assert = require('node:assert/strict');
const { fork, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, webkit, devices } = require('playwright');
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require('../smoke-server-env');

const SAVED_ROW = 29;
const TEXT_ID = 'media-resume-viewport-test';
const TITLE = 'iPhone resume proof';

async function run(origin, browser, device, engine) {
  const context = await browser.newContext({ ...device, serviceWorkers: 'block', locale: 'ru-RU' });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/mediatheque.html?space=personal&section=catalog');
    await page.locator('#ml-root[aria-busy="false"]').waitFor({ timeout: 60000 });
    await page.evaluate(async ({ id, title, row }) => {
      const db = window.__localDB || await import('/db/local-db.js?v=1010');
      const source = '\u05d1\u05d5\u05e7\u05e8 \u05d8\u05d5\u05d1';
      const cues = Array.from({ length: 54 }, (_, i) => source + ' ' + (i + 1));
      const video = { source: { audio: { v: 1,
        media: { opfsPath: 'media/resume-viewport.mp4', sha256: 'fixture', mime: 'video/mp4', originalName: 'fixture.mp4' },
        segments: cues.map((text, i) => ({ i, text, start: i * 2, end: i * 2 + 1 })),
        timing: { v: 1, unit: 'row', entries: cues.map((_, i) => ({ o: i, t: i * 2, end: i * 2 + 1 })) },
      } } };
      await db.createText({ id, text_key: id, title, source_text: cues.join('\n'), table_model_meta_json: JSON.stringify(video) });
      for (let i = 0; i < cues.length; i++) await db.addSentence(id, { id: id + '-' + i, order_index: i, he_plain: cues[i], ru: 'A synthetic translated row ' + (i + 1) });
      await db.setProgress(id, { last_row_idx: row, last_step_id: null });
      await db.touchOpened(id);
    }, { id: TEXT_ID, title: TITLE, row: SAVED_ROW });
    // Delay the real media resolver until the test releases it. Only the byte
    // blob is a stub; the native stage, scroll containers and navigation are real.
    await page.route(/\/js\/media-host\.js(?:\?|$)/, async route => {
      const upstream = await route.fetch();
      await route.fulfill({ response: upstream, body: await upstream.text() + `
        ;(() => {
          const original = MediaHost.createBlobResolver;
          MediaHost.createBlobResolver = function (...args) {
            const resolver = original.apply(this, args);
            const resolve = resolver.resolve.bind(resolver);
            resolver.resolve = function (candidate) {
              if (candidate?.media?.opfsPath !== 'media/resume-viewport.mp4') return resolve(candidate);
              if (!window.__fixtureMediaReady) window.__fixtureMediaReady = new Promise(done => window.__releaseFixtureMedia = done);
              return window.__fixtureMediaReady.then(() => new Blob(['fixture'], {type: 'video/mp4'}));
            };
            return resolver;
          };
        })();
      ` });
    });
    const continueLesson = async () => {
      await page.goto(origin + '/mediatheque.html?space=personal&section=catalog');
      const link = page.locator('.ml-item', { hasText: TITLE }).locator('a.ml-open');
      await link.filter({ hasText: /(?:Продолжить|Continue)/ }).waitFor({ timeout: 30000 });
      await link.click();
      await page.waitForURL(url => /\/(?:study-)?library\.html$/.test(url.pathname) && url.searchParams.get('from') === 'mediatheque');
      await page.waitForFunction(() => typeof window.__releaseFixtureMedia === 'function', null, { timeout: 30000 });
      await page.locator(`#roomReaderTable tr[data-row-idx="${SAVED_ROW}"][aria-current="location"]`).waitFor({ state: 'attached' });
      // Give any document scroll initiated before media mounting time to finish.
      await page.waitForTimeout(550);
    };
    const snapshot = () => page.evaluate(async rowIndex => {
      const viewport = window.visualViewport;
      const stage = document.getElementById('roomMediaLocalStage');
      const player = document.getElementById('roomMediaLocalPlayer');
      const wrap = document.getElementById('roomReaderTable');
      const row = wrap.querySelector('tr[data-row-idx="' + rowIndex + '"]');
      const wr = wrap.getBoundingClientRect(), rr = row.getBoundingClientRect();
      const pr = (player || stage).getBoundingClientRect();
      const progress = await window.__localDB.getProgress('media-resume-viewport-test');
      const clip = Math.min(viewport?.height || innerHeight, innerHeight);
      const top = Math.max(wr.top, 0, document.querySelector('#roomReader .reader-bar').getBoundingClientRect().bottom);
      const topRow = Array.from(wrap.querySelectorAll('tr[data-row-idx]')).find(r => r.getBoundingClientRect().bottom > top);
      return { pageY: scrollY, tableY: wrap.scrollTop, playerTop: pr.top, playerBottom: pr.bottom,
        availableTop: document.querySelector('#roomReader .reader-bar').getBoundingClientRect().bottom,
        viewport: clip, rowVisible: rr.bottom > Math.max(wr.top, 0) && rr.top < Math.min(wr.bottom, clip),
        current: row.getAttribute('aria-current'), paused: player?.paused, saved: progress?.last_row_idx,
        nested: wrap.classList.contains('room-media-scroll'), topRow: Number(topRow?.dataset.rowIdx) };
    }, SAVED_ROW);
    await continueLesson();
    const before = await snapshot();
    assert.ok(before.rowVisible && !before.nested, 'saved row is still usable while the video is loading');
    await page.evaluate(() => window.__releaseFixtureMedia());
    await page.locator('#roomMediaLocalStage:not([hidden]) video').waitFor({ state: 'attached' });
    await page.waitForTimeout(650);
    const after = await snapshot();
    console.log(engine, 'resume before/after media initialized', JSON.stringify({ before, after }));
    assert.equal(after.paused, true, 'opening a lesson never starts playback');
    assert.equal(after.saved, SAVED_ROW, 'the durable working row remains unchanged');
    assert.equal(after.current, 'location', 'the highlighted current row remains unchanged');
    assert.ok(after.nested && after.tableY > 0 && after.rowVisible, 'saved row is visible inside the nested transcript scroller');
    assert.ok(after.playerTop >= after.availableTop - 1 && after.playerBottom <= after.viewport + 1,
      'player stays fully visible before Play');
    const manual = await page.evaluate(async () => {
      const table = document.getElementById('roomReaderTable');
      table.dispatchEvent(new Event('touchstart', { bubbles: true }));
      const start = table.scrollTop;
      table.scrollTop += 140;
      const moved = table.scrollTop;
      await new Promise(done => setTimeout(done, 400));
      return { start, moved, kept: table.scrollTop };
    });
    assert.ok(manual.moved > manual.start && manual.kept === manual.moved, 'manual transcript scrolling is not snapped back');
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}

const BOOTSTRAP_SECRET = 'fixture-mediatheque-viewport-local-only';

async function publicYoutube(origin, browser) {
  const editor = await browser.newContext({ serviceWorkers: 'block' });
  const title = 'Public iPhone resume proof';
  try {
    const page = await editor.newPage();
    await page.goto(origin + '/healthz');
    const published = await page.evaluate(async ({ secret, title }) => {
      let csrf = '';
      async function post(url, payload) {
        const response = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json',
          'X-LP-CSRF': csrf, 'X-Idempotency-Key': crypto.randomUUID() }, body: JSON.stringify(payload) });
        const body = await response.json();
        if (!response.ok || !body.ok) throw new Error(url + ' ' + response.status + ': ' + JSON.stringify(body));
        return body;
      }
      const auth = await post('/api/auth/bootstrap-login', { secret });
      csrf = auth.csrf;
      const corpus = await post('/api/publication/corpora', { slug: 'media-viewport-fixture', title });
      const videoId = 'iG9CE55wbtY';
      const cues = Array.from({ length: 54 }, (_, i) => String.fromCharCode(1489, 1493, 1511, 1512) + ' ' + (i + 1));
      const source = { kind: 'youtube', video_id: videoId, url: 'https://www.youtube.com/watch?v=' + videoId };
      const audio = { v: 1, video: { videoId }, durationSec: 108,
        segments: cues.map((text, i) => ({ i, text, start: i * 2, end: i * 2 + 1 })),
        timing: { v: 1, unit: 'row', entries: cues.map((_, i) => ({ o: i, t: i * 2, end: i * 2 + 1 })) } };
      const record = { schema: 'studio-playback-source-v1', revision: 1,
        history: [{ revision: 1, source, offset_ms: 0, timing: { status: 'source-captions', basis_sha256: null }, created_at: null }] };
      const base = '/api/publication/corpora/' + corpus.corpus_id;
      const copied = await post(base + '/draft/items:copy', { expectedVersion: corpus.draft_version, items: [{
        sourceWorkId: 'public-media-viewport', title, expectedAudioCount: 0, snapshot: { library: { texts: [{
          text_key: 'public-media-viewport', source_meta: { source: { audio }, playback_source: record },
          rows: cues.map((hebrew_plain, order_index) => ({ order_index, hebrew_plain, russian: 'Synthetic translation ' + order_index })),
        }], audio_assets: [] } },
      }] });
      const rights = await post(base + '/draft/rights:apply-study-songs-preset', { expectedVersion: copied.draft_version,
        itemIds: copied.items.map(i => i.item_id),
        preset: { public_read_allowed: true, public_stream_allowed: true, package_download_allowed: true,
          basis: 'OWNER_ATTESTATION_SYNTHETIC_LOCAL_TEST_2026_09_12', asserted_at: '2026-09-12' } });
      return post(base + ':publish', { expectedVersion: rights.draft_version });
    }, { secret: BOOTSTRAP_SECRET, title });
    assert.equal(published.ok, true);
  } finally { await editor.close(); }

  const context = await browser.newContext({ ...devices['iPhone 13'], serviceWorkers: 'block', locale: 'ru-RU' });
  try {
    await context.route('https://i.ytimg.com/**', route => route.abort());
    await context.route('https://www.youtube.com/embed/**', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>Local mocked player</title>' }));
    await context.route('https://www.youtube.com/iframe_api', async route => {
      await route.fulfill({ contentType: 'text/javascript', body: `
        window.__releaseFixtureYoutube = () => {
          window.__fixtureYoutube = { plays: 0, cue: null };
          window.YT = { Player: class {
            constructor(frame, options) { this.frame = frame; this.options = options; setTimeout(() => options.events.onReady(), 0); }
            cueVideoById(cue) { window.__fixtureYoutube.cue = cue.startSeconds; }
            getPlayerState() { return window.__fixtureYoutube.plays ? 1 : 5; }
            getCurrentTime() { return window.__fixtureYoutube.cue || 0; }
            getDuration() { return 108; }
            playVideo() { window.__fixtureYoutube.plays++; this.options.events.onStateChange({ data: 1 }); }
            pauseVideo() {}
            unloadModule() {}
            destroy() {}
          } };
          window.onYouTubeIframeAPIReady();
        };
      ` });
    });
    const page = await context.newPage();
    const url = origin + '/mediatheque.html?space=public&section=catalog';
    const link = page.locator('.ml-item', { hasText: title }).locator('a.ml-open');
    const open = async () => {
      await link.click({ timeout: 30000 });
      await page.waitForURL(next => next.pathname === '/study-library.html' && next.searchParams.has('public_work'));
      await page.waitForFunction(() => typeof window.__releaseFixtureYoutube === 'function',
        null, { timeout: 30000 });
    };
    await page.goto(url);
    await open();
    await page.evaluate(() => window.__releaseFixtureYoutube());
    await page.locator('#roomMediaYtMount iframe').waitFor({ state: 'attached' });
    const localId = await page.evaluate(async ({ saved, title }) => {
      const db = window.__localDB;
      const rows = await db.dbQuery('SELECT id FROM texts WHERE title=?', [title]);
      if (rows.length !== 1) throw new Error('Public fixture not materialized: ' + JSON.stringify(rows));
      const id = rows[0].id;
      await db.setProgress(id, { last_row_idx: saved, last_step_id: null });
      await db.touchOpened(id);
      return id;
    }, { saved: SAVED_ROW, title });
    await page.goto(url);
    await link.filter({ hasText: /(?:Продолжить|Continue)/ }).waitFor({ timeout: 30000 });
    await open();
    await page.locator(`#roomReaderTable tr[data-row-idx="${SAVED_ROW}"][aria-current="location"]`).waitFor({ state: 'attached' });
    await page.waitForTimeout(550);
    assert.equal(await page.locator('#roomMediaYtMount iframe').count(), 0, 'resume is established before YouTube iframe exists');
    await page.evaluate(() => window.__releaseFixtureYoutube());
    const frame = page.locator('#roomMediaYtMount iframe');
    await frame.waitFor({ state: 'attached' });
    await page.waitForTimeout(650);
    const after = await frame.evaluate(async (iframe, { saved, localId }) => {
      const rect = iframe.getBoundingClientRect();
      const wrap = document.getElementById('roomReaderTable'), bounds = wrap.getBoundingClientRect();
      const row = wrap.querySelector('tr[data-row-idx="' + saved + '"]');
      const rowBounds = row.getBoundingClientRect();
      const progress = await window.__localDB.getProgress(localId);
      return { plays: window.__fixtureYoutube.plays, cue: window.__fixtureYoutube.cue, pageY: scrollY,
        top: rect.top, bottom: rect.bottom, viewport: visualViewport.height, tableY: wrap.scrollTop,
        current: row.getAttribute('aria-current'), saved: progress.last_row_idx,
        rowVisible: rowBounds.bottom > Math.max(0, bounds.top) && rowBounds.top < Math.min(bounds.bottom, visualViewport.height) };
    }, { saved: SAVED_ROW, localId });
    console.log('iPhone 13 WebKit public iframe before Play', JSON.stringify(after));
    assert.ok(after.top >= 0 && after.bottom <= after.viewport, 'public YouTube iframe stays visible before Play');
    assert.ok(after.rowVisible && after.tableY > 0 && after.current === 'location');
    assert.equal(after.saved, SAVED_ROW);
    assert.equal(after.cue, SAVED_ROW * 2, 'public YouTube is cued at the saved row time without playing');
    assert.equal(after.plays, 0);
  } finally { await context.close(); }
}

async function main() {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-media-resume-viewport-'));
  const child = fork('-e', [SMOKE_SERVER_BOOTSTRAP], { cwd: path.resolve(__dirname, '../..'),
    env: { ...smokeServerEnv(data, 0), AUTH_BOOTSTRAP_SECRET: BOOTSTRAP_SECRET }, silent: true, windowsHide: true });
  const logs = [];
  child.stdout.on('data', chunk => logs.push(String(chunk)));
  child.stderr.on('data', chunk => logs.push(String(chunk)));
  try {
    const port = await waitForSmokeServer(child, 30000);
    const origin = 'http://127.0.0.1:' + port;
    await waitForSmokeHealth(origin, { timeoutMs: 30000 });
    const publicOnly = process.argv.includes('--public-only');
    for (const [api, device, label] of [[webkit, devices['iPhone 13'], 'iPhone 13 WebKit'], [chromium, devices['Pixel 7'], 'Pixel 7 Chromium']]) {
      if (publicOnly && api !== webkit) continue;
      const browser = await api.launch();
      try {
        if (!publicOnly) await run(origin, browser, device, label);
        if (api === webkit && !process.argv.includes('--local-only')) await publicYoutube(origin, browser);
      }
      finally { await browser.close(); }
    }
  } catch (error) {
    console.error(logs.slice(-8).join(''));
    throw error;
  } finally {
    if (child.exitCode === null) {
      if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore', windowsHide: true });
      else child.kill();
    }
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
