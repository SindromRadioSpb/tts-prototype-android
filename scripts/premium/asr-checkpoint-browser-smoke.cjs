'use strict';
/* Real Chromium storage smoke. Serves only test HTML and the ASR checkpoint module
 * on localhost; it never sends media or requests to the ASR provider. */
const assert = require('node:assert/strict');
const http = require('node:http');
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');
const script = fs.readFileSync(path.join(__dirname, '../../public/js/transcribe-resume-store.js'));
const meta = {
  engine: 'gemini-transcribe-1',
  sha256: 'a'.repeat(64),
  name: 'fixture.m4a',
  durationSec: 1600,
  plan: [{ startSec: 0, endSec: 900 }, { startSec: 870, endSec: 1600 }],
};
const server = http.createServer((req, res) => {
  if (req.url === '/resume.js') {
    res.setHeader('Content-Type', 'application/javascript');
    return res.end(script);
  }
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    return res.end('<!doctype html><script src="/resume.js"></script><title>ASR resume test</title>');
  }
  res.writeHead(404).end();
});
async function write(page, index, source = meta) {
  return page.evaluate(async ({ input, index }) => {
    const api = window.TranscribeResumeStore;
    const store = api.createStore(api.idbBackend(window.indexedDB));
    const key = api.resumeKey(input);
    const sample = { index, ...input.plan[index], words: [{ text: 'word' + index, start_ms: index * 900000 + 1, end_ms: index * 900000 + 2 }] };
    await store.putWindow(key, input, index, sample);
  }, { input: source, index });
}
async function read(page) {
  return page.evaluate(async input => {
    const api = window.TranscribeResumeStore;
    return api.createStore(api.idbBackend(window.indexedDB)).get(api.resumeKey(input));
  }, meta);
}
(async () => {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  let browser;
  try {
    browser = await chromium.launch({ headless: true, ...(process.env.LP_CHROMIUM_CHANNEL ? { channel: process.env.LP_CHROMIUM_CHANNEL } : {}) });
    const context = await browser.newContext();
    await context.route('**/*', r => r.request().url().startsWith(origin + '/') ? r.continue() : r.abort());
    const page = await context.newPage();
    const second = await context.newPage();
    await Promise.all([page.goto(origin), second.goto(origin)]);
    await write(page, 0);
    await page.reload();
    const restored = await read(page);
    assert.equal(restored.done, 1);
    assert.equal(restored.windows[0].words[0].text, 'word0');
    await page.evaluate(async input => {
      const api = window.TranscribeResumeStore;
      await api.createStore(api.idbBackend(window.indexedDB)).clear(api.resumeKey(input));
    }, meta);
    // Two independent pages (no shared lock in JS) write to the same IDB record.
    await Promise.all([write(page, 0), write(second, 1)]);
    await write(second, 0, { ...meta, name: 'other.m4a', sha256: 'b'.repeat(64) });
    await page.reload();
    const merged = await read(page);
    assert.equal(merged.done, 2);
    assert.deepEqual(merged.windows.map(w => w.words[0].text), ['word0', 'word1']);
    console.log('ASR checkpoint Chromium smoke: reload and two-tab merge passed');
  } finally {
    await browser?.close();
    server.close();
  }
})().catch(error => { console.error(error); server.close(); process.exitCode = 1; });
