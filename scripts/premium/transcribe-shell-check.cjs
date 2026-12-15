#!/usr/bin/env node
'use strict';
// Gemini Transcribe Ф0: модули фундамента реально загружены в Студии и Зале (не только в node).
// Свой сервер + чистый профиль Chromium; сеть к Google не трогается.
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');

const ROOT = path.resolve(__dirname, '../..'), PORT = 3351, BASE = 'http://127.0.0.1:' + PORT;
const TEMP = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'transcribe-shell-'));
const delay = ms => new Promise(r => setTimeout(r, ms));
const NEW_FILES = ['transcribe-client.js', 'word-timing-layer.js', 'live-transcribe-client.js', 'transcribe-notice.js'];

async function main() {
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), BIND_HOST: '127.0.0.1', DATA_DIR: TEMP, DB_PATH: path.join(TEMP, 'app.db'), AUTH_BOOTSTRAP_SECRET: 'transcribe-shell-' + Date.now() } });
  let log = ''; server.stdout.on('data', b => log += b); server.stderr.on('data', b => log += b);
  let browser, failed = 0;
  const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !extra ? '' : ' — ' + extra)); if (!ok) failed++; };
  try {
    for (let n = 0; n < 150; n++) {
      if (server.exitCode !== null) throw Error('server exited ' + server.exitCode);
      try { if ((await fetch(BASE + '/api/client-config')).ok) break; } catch {}
      await delay(200);
    }
    browser = await chromium.launch();
    const context = await browser.newContext({ serviceWorkers: 'block' });
    await context.addInitScript(() => { try { localStorage.setItem('localMode', '1'); localStorage.setItem('onboardingSeen_v1', '1'); } catch (_) {} });
    for (const pagePath of ['/index.html', '/library.html']) {
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error' && NEW_FILES.some(f => m.text().includes(f))) errors.push(m.text()); });
      await page.goto(BASE + pagePath, { waitUntil: 'load', timeout: 60000 });
      const types = await page.evaluate(() => ({
        transcribeFile: typeof (window.TranscribeClient && window.TranscribeClient.transcribeFile),
        buildLayer: typeof (window.WordTimingLayer && window.WordTimingLayer.buildLayer),
        startSession: typeof (window.LiveTranscribeClient && window.LiveTranscribeClient.startSession),
        ensureNoticeShown: typeof (window.TranscribeNotice && window.TranscribeNotice.ensureNoticeShown),
        noticeTitle: typeof window.t === 'function' ? window.t('transcribe.notice.title') : null,
      }));
      check(pagePath + ' TranscribeClient', types.transcribeFile === 'function', JSON.stringify(types));
      check(pagePath + ' WordTimingLayer', types.buildLayer === 'function');
      check(pagePath + ' LiveTranscribeClient', types.startSession === 'function');
      check(pagePath + ' TranscribeNotice', types.ensureNoticeShown === 'function');
      check(pagePath + ' notice copy localized', !!types.noticeTitle && types.noticeTitle !== 'transcribe.notice.title', String(types.noticeTitle));
      const errs = errors.filter(e => NEW_FILES.concat('live-pcm-worklet.js').some(f => e.includes(f)) || /TranscribeClient|WordTimingLayer|LiveTranscribe|TranscribeNotice/.test(e));
      check(pagePath + ' no errors from new modules', errs.length === 0, errs.join(' | '));
      await page.close();
    }
    const w = await fetch(BASE + '/js/live-pcm-worklet.js');
    check('worklet served as JavaScript', w.ok && /javascript/.test(w.headers.get('content-type') || ''), w.status + ' ' + w.headers.get('content-type'));
  } catch (e) { failed++; console.log('FAIL ' + e.message); }
  finally {
    if (browser) await browser.close();
    server.kill();
    await new Promise(r => server.exitCode !== null ? r() : server.once('exit', r));
    try { fs.rmSync(TEMP, { recursive: true, force: true }); } catch (_) {}
  }
  console.log(failed ? `RESULT: FAIL (${failed})` : 'RESULT: PASS');
  process.exitCode = failed ? 1 : 0;
}
main();
