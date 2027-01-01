'use strict';
// What a person is told before a paid Gemini request: one price for all estimates, checked on the official page
// 2027-01-01 (gemini-3.8-flash, Standard: 1.50 in, 7.50 out with thinking, USD per million tokens).
const { test } = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const A = require('../public/js/asr-transcript'), Y = require('../public/js/youtube-asr'), F = require('../public/js/youtube-full-timing');
const near = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} is not ${b}`);
const source = { video_id: 'cPooKT5rFxc', url: 'https://www.youtube.com/watch?v=cPooKT5rFxc', durationSec: 150 };
const rows = [{ text: 'שלום עולם חדש היום', startSec: null, endSec: null }];
const counted = { apiKey: 'fixture', fetch: async () => ({ ok: true, text: async () => JSON.stringify({ totalTokens: 1000 }) }) };

test('the price stands in one place', () => {
  assert.deepEqual(A.GEMINI_PRICE, { model: 'gemini-3.8-flash', inUsd: 1.5, outUsd: 7.5, checked: '2027-01-01' });
  for (const f of ['youtube-asr', 'youtube-full-timing']) assert.doesNotMatch(fs.readFileSync(path.join(__dirname, '../public/js', f + '.js'), 'utf8'), /\b0?\.75\b|\b3\.75\b/, f);
});
test('the full pass names its highest cost at the price of today', async () => {
  const q = await F.estimate(counted, source, rows);
  near(q.maxUsd, (q.windows.length * 1000 * 1.5 + q.windows.length * 8192 * 7.5) / 1e6);
});
test('the sample check is counted at the same price', () => {
  const q = Y.verificationQuote({ ...source, inputTokens: 15000 }), seconds = q.windows.reduce((n, w) => n + w.endSec - w.startSec, 0);
  near(q.estimatedUsd, (15000 * seconds / 150 * 1.5 + seconds * 7.5 * 7.5) / 1e6);
});
test('a quote lives half an hour whatever the calendar says', async t => {
  for (const day of ['2026-12-31T23:59:00Z', '2027-01-01T05:00:00Z', '2031-06-01T00:00:00Z']) {
    t.mock.timers.enable({ apis: ['Date'], now: Date.parse(day) });
    const q = await F.estimate(counted, source, rows);
    assert.equal(q.expiresAt - Date.now(), 30 * 60000, day);
    t.mock.timers.reset();
  }
});
