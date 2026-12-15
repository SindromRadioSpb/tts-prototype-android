#!/usr/bin/env node
'use strict';
// Mediatheque word sync (plan 2026-12-15): the real Reading Room page loads RowWordTiming, the karaoke paints the
// spoken word's span with the Room's style without reflowing the line, and a word tap while playing seeks.
// Own server + clean Chromium profile; no network to YouTube (a fake media adapter drives the clock).
const { chromium } = require('playwright');
const { spawn } = require('node:child_process');
const fs = require('node:fs'), path = require('node:path');

const ROOT = path.resolve(__dirname, '../..'), PORT = 3352, BASE = 'http://127.0.0.1:' + PORT;
const TEMP = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'word-sync-shell-'));
const delay = ms => new Promise(r => setTimeout(r, ms));

async function main() {
  const server = spawn(process.execPath, ['server.js'], { cwd: ROOT, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PORT: String(PORT), BIND_HOST: '127.0.0.1', DATA_DIR: TEMP, DB_PATH: path.join(TEMP, 'app.db'), AUTH_BOOTSTRAP_SECRET: 'word-sync-shell-' + Date.now() } });
  let browser, failed = 0;
  const check = (name, ok, extra) => { console.log((ok ? 'PASS ' : 'FAIL ') + name + (ok || !extra ? '' : ' — ' + extra)); if (!ok) failed++; };
  try {
    for (let n = 0; n < 150; n++) {
      if (server.exitCode !== null) throw Error('server exited ' + server.exitCode);
      try { if ((await fetch(BASE + '/api/client-config')).ok) break; } catch {}
      await delay(200);
    }
    browser = await chromium.launch();
    const context = await browser.newContext({ serviceWorkers: 'block', viewport: { width: 390, height: 844 } });
    await context.addInitScript(() => { try { localStorage.setItem('localMode', '1'); localStorage.setItem('onboardingSeen_v1', '1'); } catch (_) {} });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(BASE + '/library.html', { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => window.StudioMediaKaraoke && window.RowWordTiming && window.ReaderMorph, null, { timeout: 30000 });
    const r = await page.evaluate(async () => {
      const mount = document.getElementById('roomReaderTable') || document.body.appendChild(Object.assign(document.createElement('div'), { id: 'roomReaderTable' }));
      mount.hidden = false; mount.style.display = 'block';
      const old = document.getElementById('proTable'); if (old) old.remove();
      const he = 'שָׁלוֹם לְכֻלָּם חֲבֵרִים';
      const words = ReaderMorph.words(he);
      // Real word spans and the real word-card tap handler, as the Room attaches them (capture phase on the mount).
      mount.insertAdjacentHTML('beforeend', '<table id="proTable"><tbody><tr data-row-idx="0"><td data-col="niqqud" dir="rtl">' + he + '</td></tr></tbody></table>');
      ReaderMorph.attach(mount, { getRow: () => ({ he: 'שלום לכולם חברים', he_niqqud: he }) });
      const layer = RowWordTiming.buildLayer([{ order_index: 0, words }], [[0, 3000]],
        [{ w: 'שלום', s: 0, e: 800 }, { w: 'לכולם', s: 900, e: 1700 }, { w: 'חברים', s: 1800, e: 2800 }]);
      const listeners = {};
      const ad = { currentTime: 0, _p: true, isYouTube: true, get paused() { return this._p; },
        play() { this._p = false; (listeners.play || []).forEach(f => f()); return Promise.resolve(); },
        pause() { this._p = true; (listeners.pause || []).forEach(f => f()); },
        addEventListener(e, f) { (listeners[e] = listeners[e] || []).push(f); }, removeEventListener() {} };
      const td = document.querySelector('#proTable td'), widthBefore = td.getBoundingClientRect().width;
      await StudioMediaKaraoke.start({ media: ad, entries: [{ o: 0, t: 0, end: 3 }], rowCount: 1,
        wordsForRow: i => RowWordTiming.wordsFor(layer, i, words) });
      ad.currentTime = 1.2; StudioMediaKaraoke.syncCurrent(true);
      const lit = [...document.querySelectorAll('#proTable .smk-word-active')].map(e => e.getAttribute('data-w-offset'));
      const el = document.querySelector('#proTable .smk-word-active');
      const cs = el ? getComputedStyle(el) : null, style = cs ? { backgroundColor: cs.backgroundColor, fontWeight: cs.fontWeight } : null;
      const widthAfter = td.getBoundingClientRect().width;
      StudioMediaKaraoke.seekToMs(1800);
      const afterSeek = { t: ad.currentTime, lit: [...document.querySelectorAll('#proTable .smk-word-active')].map(e => e.getAttribute('data-w-offset')) };
      // A real tap on a word while playing: the clock jumps to the word and the word card still gets the tap.
      ad.currentTime = 0.2; StudioMediaKaraoke.syncCurrent(true);
      const tap = k => { const ev = new MouseEvent('click', { bubbles: true, cancelable: true });
        document.querySelector('#proTable .rm-w[data-w-offset="' + k + '"]').dispatchEvent(ev); return ev.defaultPrevented; };
      const playingTap = { card: tap(2), t: ad.currentTime };
      StudioMediaKaraoke.pause();
      const afterPause = document.querySelectorAll('#proTable .smk-word-active').length;
      ad.currentTime = 0.2;
      const pausedTap = { card: tap(1), t: ad.currentTime };
      StudioMediaKaraoke.stop();
      return { words: words.length, layerRows: layer ? layer.rows.length : 0, lit, bg: style && style.backgroundColor, weight: style && style.fontWeight,
        widthBefore, widthAfter, afterSeek, afterPause, playingTap, pausedTap, spans: document.querySelectorAll('#proTable .rm-w').length, seekToMs: typeof StudioMediaKaraoke.seekToMs };
    });
    check('layer built for the defective-spelling row', r.layerRows === 1, JSON.stringify(r));
    check('second word lit at 1.2 s', JSON.stringify(r.lit) === '["1"]', JSON.stringify(r.lit));
    check('Room style applied (warm spotlight)', r.bg === 'rgb(247, 183, 51)', r.bg);
    check('no bold, line width unchanged', r.weight !== '700' && Math.abs(r.widthBefore - r.widthAfter) < 0.5, r.weight + ' ' + r.widthBefore + '→' + r.widthAfter);
    check('seekToMs moves the clock and the word', r.afterSeek.t === 1.8 && JSON.stringify(r.afterSeek.lit) === '["2"]', JSON.stringify(r.afterSeek));
    check('pause clears the word', r.afterPause === 0, String(r.afterPause));
    check('ReaderMorph wrapped the row into word spans', r.spans === 3, String(r.spans));
    check('tap while playing seeks to the word and the word card gets the tap', r.playingTap.t === 1.8 && r.playingTap.card === true, JSON.stringify(r.playingTap));
    check('tap while paused is only the word card', r.pausedTap.t === 0.2 && r.pausedTap.card === true, JSON.stringify(r.pausedTap));
    const errs = errors.filter(e => /RowWordTiming|StudioMediaKaraoke|row-word-timing|smk/.test(e));
    check('no errors from word sync', errs.length === 0, errs.join(' | '));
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
