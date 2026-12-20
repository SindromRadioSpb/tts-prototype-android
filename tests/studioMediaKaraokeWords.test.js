'use strict';
// Mediatheque word sync, Task 4: the Room paints the spoken word inside the playing row (span.rm-w[data-w-offset]).
const test = require('node:test'), assert = require('node:assert/strict');
const MODULE_PATH = require.resolve('../public/js/studio-media-karaoke.js');
const RowWordTiming = require('../public/js/row-word-timing.js');

function fakeAdapter() {
  const el = { currentTime: 0, _paused: true, isYouTube: true, listeners: {},
    play() { this._paused = false; (this.listeners.play || []).forEach(f => f()); return Promise.resolve(); },
    pause() { this._paused = true; (this.listeners.pause || []).forEach(f => f()); },
    addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
    removeEventListener(ev, fn) { const a = this.listeners[ev] || []; const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1); } };
  Object.defineProperty(el, 'paused', { get() { return this._paused; } });
  return el;
}
function span() { const set = new Set(); return { isConnected: true, classList: { add: c => set.add(c), remove: c => set.delete(c), contains: c => set.has(c) } }; }
// Two Hebrew cells per row (plain and vocalized) carry the same word offsets.
function install(rows) {
  const spans = new Map();
  for (const [r, n] of rows) for (let k = 0; k < n; k++) spans.set(r + ':' + k, [span(), span()]);
  const rowEls = new Map(rows.map(([r]) => [r, span()]));
  const table = {
    querySelectorAll(sel) { if (sel === 'tr.smk-row-active') return [...rowEls.values()].filter(el => el.classList.contains('smk-row-active')); const m = sel.match(/data-row-idx="(\d+)"\][^\]]*data-w-offset="(\d+)"/); return m ? (spans.get(m[1] + ':' + m[2]) || []) : []; },
    querySelector(sel) { return rowEls.get(Number(sel.match(/data-row-idx="(\d+)"/)?.[1])) || null; },
  };
  global.window = { requestAnimationFrame: () => 0, cancelAnimationFrame() {}, RowWordTiming };
  global.document = { getElementById: id => id === 'proTable' ? table : null };
  global.Blob = function Blob() {};
  delete require.cache[MODULE_PATH];
  const mod = require(MODULE_PATH);
  const active = () => [...spans].filter(([, s]) => s[0].classList.contains('smk-word-active')).map(([k, s]) => k + (s[1].classList.contains('smk-word-active') ? '' : '!'));
  const rerender = (r, k) => { for (const old of spans.get(r + ':' + k)) old.isConnected = false; spans.set(r + ':' + k, [span(), span()]); };
  const wordless = () => [...rowEls].filter(([, el]) => el.classList.contains('smk-row-wordless')).map(([k]) => k);
  const rerenderRow = r => { rowEls.get(r).isConnected = false; rowEls.set(r, span()); };
  return { mod, active, rerender, wordless, rerenderRow };
}
function uninstall() { delete global.window; delete global.document; delete global.Blob; delete require.cache[MODULE_PATH]; }

const ENTRIES = [{ o: 0, t: 0, end: 2 }, { o: 1, t: 2, end: 5, end_o: 3 }];
const WORDS = { 0: [[0, 500], [600, 1500]] };
const wordsForRow = r => WORDS[r] || null;

test('tick paints the active word span in a single-row range', async () => {
  const { mod, active } = install([[0, 2], [1, 1], [2, 1]]);
  try {
    const ad = fakeAdapter();
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 3, wordsForRow });
    ad.currentTime = 0.2; mod.syncCurrent(true);
    assert.deepEqual(active(), ['0:0']);
    ad.currentTime = 0.9; mod.syncCurrent(true);
    assert.deepEqual(active(), ['0:1']);
  } finally { uninstall(); }
});

test('no word paint when the range spans two rows', async () => {
  const { mod, active } = install([[0, 2], [1, 1], [2, 1]]);
  try {
    const ad = fakeAdapter();
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 3, wordsForRow: () => [[2000, 3000]] });
    ad.currentTime = 2.5; mod.syncCurrent(true);
    assert.deepEqual(active(), []);
  } finally { uninstall(); }
});

test('pause and stop clear the word', async () => {
  const { mod, active } = install([[0, 2]]);
  try {
    const ad = fakeAdapter();
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 1, wordsForRow });
    ad.currentTime = 0.2; mod.syncCurrent(true);
    assert.deepEqual(active(), ['0:0']);
    mod.pause();
    assert.deepEqual(active(), []);
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 1, wordsForRow });
    mod.syncCurrent(true);
    assert.deepEqual(active(), ['0:0']);
    mod.stop();
    assert.deepEqual(active(), []);
  } finally { uninstall(); }
});

test('a fully wordless lesson paints a whole row, including when it rerenders', async () => {
  const { mod, active, wordless, rerenderRow } = install([[0, 2]]);
  try {
    const ad = fakeAdapter();
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 1 });
    ad.currentTime = 0.2; mod.syncCurrent(true);
    assert.deepEqual(active(), []);
    assert.deepEqual(wordless(), [0]);
    rerenderRow(0);
    assert.deepEqual(wordless(), []);
    mod.syncCurrent(true);
    assert.deepEqual(wordless(), [0]);
  } finally { uninstall(); }
});

test('seekToMs sets currentTime in seconds and repaints the word', async () => {
  const { mod, active } = install([[0, 2]]);
  try {
    const ad = fakeAdapter();
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 1, wordsForRow });
    mod.seekToMs(600);
    assert.equal(ad.currentTime, 0.6);
    assert.deepEqual(active(), ['0:1']);
  } finally { uninstall(); }
});

test('a re-rendered row lights the new spans of the same word', async () => {
  const { mod, active, rerender } = install([[0, 2]]);
  try {
    const ad = fakeAdapter();
    await mod.start({ media: ad, entries: ENTRIES, rowCount: 1, wordsForRow });
    ad.currentTime = 0.2; mod.syncCurrent(true);
    rerender(0, 0);
    assert.deepEqual(active(), []);
    ad.currentTime = 0.3; mod.syncCurrent(true);
    assert.deepEqual(active(), ['0:0']);
  } finally { uninstall(); }
});

test('only an actively playing single wordless row gets the fallback: not word gaps, blind ranges, or legacy multi-row ranges', async () => {
  const { mod, active, wordless } = install([[0, 2], [1, 1], [2, 1], [3, 1], [4, 1]]);
  try {
    const ad = fakeAdapter();
    const entries = [{ o: 0, t: 0, end: 5 }, { o: 1, t: 5, end: 7 }, { o: 2, t: 7, end: 8, blind: true }, { o: 3, t: 8, end: 10 }];
    await mod.start({ media: ad, entries, rowCount: 5, wordsForRow: r => r === 0 ? [[0, 200], [3500, 4500]] : null });
    ad.currentTime = 2.5; mod.syncCurrent(true);
    assert.deepEqual(active(), []);
    assert.deepEqual(wordless(), [], 'no fallback between real word marks');
    mod.seekToRow(1);
    assert.deepEqual(wordless(), [1]);
    assert.deepEqual(active(), []);
    ad.seeking = true; mod.syncCurrent(true);
    assert.deepEqual(wordless(), [], 'no fallback during a native seek');
    ad.seeking = false; mod.syncCurrent(true);
    assert.deepEqual(wordless(), [1]);
    mod.pause();
    assert.deepEqual(wordless(), []);
    await mod.start({ media: ad, entries, rowCount: 5 });
    mod.syncCurrent(true);
    assert.deepEqual(wordless(), [1]);
    ad.currentTime = 7.5; mod.syncCurrent(true);
    assert.deepEqual(wordless(), [], 'blind range');
    ad.currentTime = 8.5; mod.syncCurrent(true);
    assert.deepEqual(wordless(), [], 'range spans rows 3 and 4');
    ad.currentTime = 5.5; mod.syncCurrent(true);
    assert.deepEqual(wordless(), [1]);
    mod.stop();
    assert.deepEqual(wordless(), []);
  } finally { uninstall(); }
});

test('bounded single-row replay discards old fallback while awaiting seek and clears it at the boundary', async () => {
  const { mod, active, wordless } = install([[0, 1], [1, 1]]);
  try {
    const ad = fakeAdapter();
    let resolveSeek, frame;
    window.requestAnimationFrame = fn => { frame = fn; return 1; };
    ad.seekAndWait = t => new Promise(resolve => { resolveSeek = () => { ad.currentTime = t; resolve(); }; });
    const entries = [{ o: 0, t: 0, end: 2 }, { o: 1, t: 2, end: 3 }];
    await mod.start({ media: ad, entries, rowCount: 2, wordsForRow: () => [] });
    mod.syncCurrent(true);
    assert.deepEqual(wordless(), [0]);
    const pending = mod.playSegment(1);
    assert.deepEqual(wordless(), []);
    resolveSeek();
    assert.deepEqual(await pending, { ok: true });
    ad.currentTime = 2.5; frame();
    assert.deepEqual(wordless(), [1]);
    assert.deepEqual(active(), []);
    ad.currentTime = 3; frame();
    assert.equal(ad.paused, true);
    assert.deepEqual(wordless(), []);
  } finally { uninstall(); }
});
