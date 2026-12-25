// tests/mediaKaraoke.test.js
"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { activeSegmentRange } = require("../public/js/studio-media-karaoke.js");
const K = require("../public/js/studio-media-karaoke.js");

test("activeSegmentRange: before first → null, ranges, tail to rowCount", () => {
  const e = [{ o: 0, t: 2 }, { o: 3, t: 10 }, { o: 4, t: 20 }];
  assert.equal(activeSegmentRange(e, 6, 0), null);
  assert.deepEqual(activeSegmentRange(e, 6, 2), { idx: 0, rowStart: 0, rowEnd: 3 });
  assert.deepEqual(activeSegmentRange(e, 6, 11.5), { idx: 1, rowStart: 3, rowEnd: 4 });
  assert.deepEqual(activeSegmentRange(e, 6, 999), { idx: 2, rowStart: 4, rowEnd: 6 });
  assert.equal(activeSegmentRange([], 6, 5), null);
  assert.equal(activeSegmentRange(null, 6, 5), null);
});

test("module exports only the pure part in Node (no DOM)", () => {
  // В Node модуль отдаёт лишь activeSegmentRange — DOM-часть не инициализируется.
  assert.equal(typeof K.activeSegmentRange, "function");
  assert.equal(typeof K.start, "undefined");
});

test("activeSegmentRange is unchanged by the adapter work", () => {
  const e = [{ o: 0, t: 2 }, { o: 3, t: 10 }];
  assert.deepEqual(K.activeSegmentRange(e, 5, 10), { idx: 1, rowStart: 3, rowEnd: 5 });
});

// ---- Browser-mode shim: W2-S5a's actual change lives entirely inside ensureRun()/start()/stop(),
// which only run when window/document exist (everything after the early Node-export return).
// We mirror the DOM-shim technique from tests/studioYtPlayer.test.js — fake globals in-process,
// no real browser needed — to pin the two things Task 6 is about: (1) an adapter source is used
// directly, never wrapped in a new Audio(), and (2) the module never calls destroy() on an
// adapter it did not create. The rAF polling loop / row painting itself stays genuinely
// DOM-dependent and is left to the live smoke + Task 12 owner acceptance (see task-6-report.md).

const MODULE_PATH = require.resolve("../public/js/studio-media-karaoke.js");

function makeFakeAudioEl() {
  var listeners = {};
  var el = {
    currentTime: 0,
    _paused: true,
    play: function () { this._paused = false; return Promise.resolve(); },
    pause: function () { this._paused = true; },
    addEventListener: function (ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    removeEventListener: function (ev, fn) {
      var a = listeners[ev]; if (!a) return;
      var i = a.indexOf(fn); if (i >= 0) a.splice(i, 1);
    },
    _listeners: listeners,
  };
  Object.defineProperty(el, "paused", { get: function () { return this._paused; } });
  return el;
}

function makeFakeAdapter() {
  var el = makeFakeAudioEl();
  el.isYouTube = true;
  el.destroy = function () { this._destroyed = true; }; // must NEVER be called by the karaoke module
  return el;
}

function installBrowserMocks() {
  var createdAudios = [];
  var objectUrls = { created: [], revoked: [] };
  global.window = {
    requestAnimationFrame: function () { return 0; }, // rAF loop itself is out of scope here
    cancelAnimationFrame: function () {},
  };
  global.document = { getElementById: function () { return null; } };
  global.Blob = function Blob() {};
  global.URL = {
    createObjectURL: function (b) {
      var u = "blob:fake-" + objectUrls.created.length;
      objectUrls.created.push({ url: u, blob: b });
      return u;
    },
    revokeObjectURL: function (u) { objectUrls.revoked.push(u); },
  };
  global.Audio = function Audio(url) {
    var el = makeFakeAudioEl();
    el.src = url;
    createdAudios.push(el);
    return el;
  };
  return { createdAudios: createdAudios, objectUrls: objectUrls };
}

function uninstallBrowserMocks() {
  delete global.window;
  delete global.document;
  delete global.Blob;
  delete global.URL;
  delete global.Audio;
  delete require.cache[MODULE_PATH];
}

function freshModule() {
  delete require.cache[MODULE_PATH];
  return require(MODULE_PATH);
}

test('YouTube backward replay arms its end only after confirmed seek and ignores stale completions', async () => {
  installBrowserMocks();
  try {
    const mod=freshModule(),ad=makeFakeAdapter();ad.currentTime=70;
    let resolveSeek; ad.seekAndWait=()=>new Promise(resolve=>{resolveSeek=resolve;});
    const run=mod.bind({media:ad,entries:[{o:0,t:2,end:4},{o:1,t:60,end:80}],rowCount:2});
    const pending=mod.playSegment(0);
    assert.equal(run.stopAtT,null,'old clock cannot end the new fragment');
    ad.currentTime=2;resolveSeek();await pending;assert.equal(run.stopAtT,4);
    const stale=mod.playSegment(0);mod.stop();resolveSeek();await stale;
    assert.equal(ad.paused,true,'late seek resolution cannot restart an abandoned player');
  } finally { uninstallBrowserMocks(); }
});

test('known cue ends leave silence unhighlighted', () => {
  assert.equal(activeSegmentRange([{o:0,t:2,end:4},{o:1,t:8,end:10}],2,6),null);
});

test("ensureRun: a Blob source builds its own Audio+object-URL; an adapter source is used AS the media element with url=null", () => {
  var mocks = installBrowserMocks();
  try {
    var mod = freshModule();

    var blob = new global.Blob();
    var runBlob = mod._ensureRun(blob, [{ o: 0, t: 0 }], 3);
    assert.equal(mocks.createdAudios.length, 1, "a Blob source must construct its own Audio element");
    assert.equal(runBlob.audioEl, mocks.createdAudios[0]);
    assert.ok(runBlob.url, "a Blob source must keep the object URL it created");
    assert.equal(mocks.objectUrls.created.length, 1);

    var adapter = makeFakeAdapter();
    var runAdapter = mod._ensureRun(adapter, [{ o: 0, t: 0 }], 3);
    assert.equal(runAdapter.audioEl, adapter, "an adapter source must be used directly, not wrapped");
    assert.equal(runAdapter.url, null, "an adapter has no blob URL to revoke — url must stay null");
    assert.equal(mocks.createdAudios.length, 1, "no extra Audio element must be created for an adapter source");
  } finally {
    uninstallBrowserMocks();
  }
});

test("stop(): revokes the object URL for a Blob-sourced run, and NEVER calls destroy() on an adapter — the module does not own an adapter's lifetime", () => {
  var mocks = installBrowserMocks();
  try {
    var mod = freshModule();

    var adapter = makeFakeAdapter();
    mod._ensureRun(adapter, [{ o: 0, t: 0 }], 3);
    mod.stop();
    assert.equal(adapter._destroyed, undefined,
      "karaoke must never destroy an adapter handed to it — the caller (Task 8) created it and owns teardown");
    assert.equal(mocks.objectUrls.revoked.length, 0, "nothing to revoke for an adapter run");

    var blob = new global.Blob();
    var runBlob = mod._ensureRun(blob, [{ o: 0, t: 0 }], 3);
    mod.stop();
    assert.deepEqual(mocks.objectUrls.revoked, [runBlob.url], "the module's own blob URL must be revoked on stop");
  } finally {
    uninstallBrowserMocks();
  }
});

test("start(): opts.media routes an adapter through the same path opts.blob routes a Blob through, and the entries-identity resume/restart contract is unaffected", async () => {
  installBrowserMocks();
  try {
    var mod = freshModule();
    var adapter = makeFakeAdapter();
    var entries = [{ o: 0, t: 0 }];

    await mod.start({ media: adapter, entries: entries, rowCount: 3 });
    assert.equal(mod.getAudioEl(), adapter);
    assert.equal(adapter.paused, false);

    // Same entries array by REFERENCE → resume onto the same run, no re-attach.
    await mod.start({ media: adapter, entries: entries, rowCount: 3 });
    assert.equal(mod.getAudioEl(), adapter, "resuming must not swap the media element");

    var adapter2 = makeFakeAdapter();
    await mod.start({ media: adapter2, entries: entries, rowCount: 3 });
    assert.equal(mod.getAudioEl(), adapter2, "the same timing array must never retain a different media source");

    // A structurally-equal but distinct entries array must NOT resume — a fresh ensureRun() runs,
    // and it must not call destroy() on the adapter it is tearing down away from either.
    var blob = new global.Blob();
    await mod.start({ blob: blob, entries: entries.slice(), rowCount: 3 });
    assert.notEqual(mod.getAudioEl(), adapter2, "a different entries array by identity must restart, not resume onto the old element");
    assert.equal(adapter._destroyed, undefined, "switching away from an adapter must still never destroy() it");
    mod.stop();
  } finally {
    uninstallBrowserMocks();
  }
});

test("bind(): a visible local player supports paused row seek and explicit time-to-row sync", () => {
  installBrowserMocks();
  try {
    var mod = freshModule(), adapter = makeFakeAudioEl(), observed = [];
    var entries = [{ o: 0, t: 0 }, { o: 2, t: 10 }];
    mod.bind({ media: adapter, entries: entries, rowCount: 4, onRangeChange: function (range) { observed.push(range); } });
    assert.equal(adapter.paused, true, "binding a visible player must not autoplay");
    mod.seekToRow(2);
    assert.equal(adapter.currentTime, 10, "selecting a table row seeks the visible player even while paused");
    assert.deepEqual(mod.syncCurrent(), { idx: 1, rowStart: 2, rowEnd: 4 });
    assert.deepEqual(observed.at(-1), { idx: 1, rowStart: 2, rowEnd: 4 });
    adapter._listeners.ended[0]();
    assert.equal(mod.getAudioEl(), adapter, "a visible source player stays bound after reaching the end so later row seeks still work");
  } finally {
    uninstallBrowserMocks();
  }
});

test("bound YouTube player follows native-control playback even when no play event arrives", () => {
  installBrowserMocks();
  try {
    var polls = [];
    global.window.setTimeout = function (fn) { polls.push(fn); return polls.length; };
    global.window.clearTimeout = function () {};
    var mod = freshModule(), adapter = makeFakeAdapter(), observed = [];
    mod.bind({ media: adapter, entries: [{ o: 0, t: 2, end: 4 }, { o: 1, t: 8, end: 10 }], rowCount: 2,
      onRangeChange: function (range) { observed.push(range); } });
    assert.equal(polls.length, 1, "a paused YouTube binding keeps one low-rate state probe");

    // Native iframe controls change the underlying clock/state. This intentionally
    // emits no adapter 'play' event, matching the production failure.
    adapter._paused = false;
    adapter.currentTime = 2.25;
    polls.shift()();

    assert.deepEqual(observed.at(-1), { idx: 0, rowStart: 0, rowEnd: 1 });
    mod.stop();
  } finally {
    uninstallBrowserMocks();
  }
});

test("playSegment(): a 1:N mapped row replays the exact cue and stops at its explicit end", async () => {
  installBrowserMocks();
  try {
    var mod = freshModule(), adapter = makeFakeAudioEl();
    var entries = [{ o: 0, t: 0, end: 0.8 }, { o: 1, t: 0.9, end: 1.8 }];
    var run = mod._ensureRun(adapter, entries, 3);

    await mod.playSegment(2);

    assert.equal(adapter.currentTime, 0.9, "the second row in a 1:N group must seek to the shared exact cue");
    assert.equal(run.stopAtT, 1.8, "the last mapped group must stop at the cue end, not play to media EOF");
  } finally {
    uninstallBrowserMocks();
  }
});

test("an excerpt plays to the end of its last line and stops there again after the learner moved inside it", async () => {
  installBrowserMocks();
  try {
    var frame; global.window.requestAnimationFrame = function (fn) { frame = fn; return 1; };
    var mod = freshModule(), adapter = makeFakeAudioEl();
    var entries = [{ o: 0, t: 0, end: 4 }, { o: 1, t: 5, end: 9 }, { o: 2, t: 10, end: 14 }, { o: 3, t: 15, end: 19 }];
    var run = mod._ensureRun(adapter, entries, 4);
    assert.equal(mod.setPart(1, 2), true);
    await mod.playSegment(1, 2);
    assert.equal(adapter.currentTime, 5);
    assert.equal(run.stopAtT, 14);
    mod.seekToMs(11000);
    assert.equal(run.stopAtT, null);
    run.listeners.play(); frame(); adapter.currentTime = 14.1; frame();
    assert.equal(adapter.paused, true, "the end of the excerpt still holds after a seek");
    adapter.play(); run.listeners.play(); adapter.currentTime = 14.6; frame();
    assert.equal(adapter.paused, false, "going on after the excerpt is allowed");
    assert.equal(mod.setPart(1, 9), true, "a line without its own mark belongs to the last cue");
    assert.equal(mod.setPart(null, null), false);
  } finally {
    uninstallBrowserMocks();
  }
});

// Room media player (spec 2026-08-04): взаимоисключение параметризовано — Зал не имеет
// window.v3StopRowAudio, его хук передаётся опцией; Студия без опции работает как раньше.
test("stopOtherAudio hook: used when provided (fresh bind AND playSegment), window fallback otherwise", async () => {
  installBrowserMocks();
  try {
    var mod = freshModule();
    var hookCalls = 0, winCalls = 0;
    global.window.v3StopRowAudio = function () { winCalls++; };
    var el = makeFakeAudioEl();
    var entries = [{ o: 0, t: 0 }];

    mod.bind({ media: el, entries: entries, rowCount: 1, stopOtherAudio: function () { hookCalls++; } });
    assert.equal(hookCalls, 1, "fresh bind with a hook must call the hook");
    assert.equal(winCalls, 0, "the window fallback must NOT fire when a hook is provided");

    await mod.playSegment(0);
    assert.equal(hookCalls, 2, "playSegment must use the run's stored hook");
    assert.equal(winCalls, 0);

    mod.stop();
    mod.bind({ media: el, entries: entries, rowCount: 1 });
    assert.equal(winCalls, 1, "without a hook the прежний window.v3StopRowAudio fallback stays");
    mod.stop();
  } finally {
    uninstallBrowserMocks();
  }
});

test('pause during pending YouTube seek cannot resume after backgrounding', async()=>{
  installBrowserMocks();
  try {
    const mod=freshModule(),adapter=makeFakeAudioEl();let resolveSeek,plays=0;
    adapter.seekAndWait=()=>new Promise(resolve=>{resolveSeek=resolve;});adapter.play=()=>{plays++;return Promise.resolve();};
    mod.bind({media:adapter,entries:[{o:0,t:3,end:5}],rowCount:1});
    const pending=mod.playSegment(0);mod.pause();resolveSeek();
    assert.equal((await pending).reason,'YT_SEEK_CANCELLED');assert.equal(plays,0);
  }finally{uninstallBrowserMocks();}
});

// 2026-09-26 (владелец): после F5 рабочая строка прыгала на первую. YouTube-плеер после
// загрузки стоит на паузе на 0:00; «пробник» сообщал диапазон строки 0, а Студия и Зал
// записывали его как позицию ученика (text_progress). Непроигранная медиа — не позиция.
test("a freshly bound, never-played player reports no row — even when its clock sits inside row 0", () => {
  installBrowserMocks();
  try {
    var polls = [];
    global.window.setTimeout = function (fn) { polls.push(fn); return polls.length; };
    global.window.clearTimeout = function () {};
    var mod = freshModule(), adapter = makeFakeAdapter(), observed = [];
    mod.bind({ media: adapter, entries: [{ o: 0, t: 0, end: 4 }, { o: 1, t: 8, end: 10 }], rowCount: 2,
      onRangeChange: function (range) { observed.push(range); } });
    for (var i = 0; i < 5; i++) polls.shift()();
    assert.deepEqual(observed, [], "paused at the initial clock: no follow, no progress write");
    assert.equal(mod.syncCurrent(), null, "a passive sync (e.g. tab visible again) does not invent a position");

    adapter.currentTime = 8.5;            // native-control seek while paused → a real position
    polls.shift()();
    assert.deepEqual(observed.at(-1), { idx: 1, rowStart: 1, rowEnd: 2 });
    mod.stop();
  } finally {
    uninstallBrowserMocks();
  }
});

test("playback or an explicit row command engages following immediately", () => {
  installBrowserMocks();
  try {
    var polls = [];
    global.window.setTimeout = function (fn) { polls.push(fn); return polls.length; };
    global.window.clearTimeout = function () {};
    var mod = freshModule(), adapter = makeFakeAdapter(), observed = [];
    mod.bind({ media: adapter, entries: [{ o: 0, t: 0, end: 4 }, { o: 1, t: 8, end: 10 }], rowCount: 2,
      onRangeChange: function (range) { observed.push(range); } });
    adapter._paused = false;              // native play at 0:00 (no play event)
    polls.shift()();
    assert.deepEqual(observed.at(-1), { idx: 0, rowStart: 0, rowEnd: 1 });
    mod.stop();
  } finally {
    uninstallBrowserMocks();
  }
});


test('saved row cues once, stale zero clock never follows, native Play follows the restored segment', async () => {
  installBrowserMocks();
  try {
    const polls = [], frames = [], observed = [], cues = [];
    window.setTimeout = fn => { polls.push(fn); return polls.length; };
    window.clearTimeout = () => {};
    window.requestAnimationFrame = fn => { frames.push(fn); return frames.length; };
    const mod = freshModule(), adapter = makeFakeAdapter();
    adapter.cueAt = t => { cues.push(t); }; // cued player keeps a stale clock until Play
    const entries = [{o:0,t:0}, {o:1124,t:2400.25}, {o:1125,t:2404}];
    const opts = {media:adapter, entries, rowCount:1126, initialRow:1124, onRangeChange:r=>observed.push(r)};
    mod.bind(opts);
    assert.deepEqual(cues,[2400.25]); assert.equal(adapter.paused,true);
    for(let i=0;i<3;i++) polls.shift()();
    assert.deepEqual(observed,[]); assert.equal(mod.syncCurrent(true),null);
    adapter._paused=false; polls.shift()(); // native Play, but clock still 0
    assert.deepEqual(observed,[]);
    adapter.currentTime=2399.9; frames.shift()();
    assert.deepEqual(observed,[],"a preceding keyframe is not the saved row");
    adapter.currentTime=2400.4; frames.shift()();
    assert.equal(observed.at(-1).rowStart,1124);
    mod.bind(opts); mod.restoreRow(1124);
    assert.deepEqual(cues,[2400.25],'rerender cannot rec cue or rewind');
    mod.stop();
  } finally { uninstallBrowserMocks(); }
});

test('late saved position supersedes provisional row zero; blind rows are not cued; switching isolates restore', () => {
  installBrowserMocks();
  try {
    const mod=freshModule(), a=makeFakeAdapter(), b=makeFakeAdapter(), cues=[];
    a.cueAt=t=>cues.push(t); b.cueAt=t=>cues.push(t);
    const entries=[{o:0,t:0},{o:1,t:4.5},{o:2,t:9,blind:true}];
    mod.bind({media:a,entries,rowCount:3,initialRow:0}); mod.restoreRow(1); mod.restoreRow(2);
    assert.deepEqual(cues,[0,4.5]);
    mod.bind({media:b,entries,rowCount:3,initialRow:0});
    a.currentTime=4.5;
    assert.equal(mod.getAudioEl(),b); assert.equal(mod.syncCurrent(),null);
    mod.stop();
  } finally { uninstallBrowserMocks(); }
});
