"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
global.WordTimingLayer = require("../public/js/word-timing-layer.js");
const SI = require("../public/js/studio-import.js");

const w = (text, s, e) => ({ text, start_ms: s, end_ms: e });

test("Ф1.1 words become preview lines: sentence ends and pauses split, seconds for the preview", () => {
  const segs = SI.wordsToSegments([w("שלום", 0, 400), w("לכולם.", 450, 900), w("היום", 2000, 2300), w("נדבר", 2350, 2700)]);
  assert.deepEqual(segs, [{ start: 0, end: 0.9, text: "שלום לכולם." }, { start: 2, end: 2.7, text: "היום נדבר" }]);
});

test("Ф1.1 retry wait status: minutes:seconds and the attempt", () => {
  assert.deepEqual(SI.retryWaitParams({ attempt: 4, of: 6, delayMs: 120000 }, 0, 8000), { time: "1:52", attempt: 4, of: 6 });
  assert.deepEqual(SI.retryWaitParams({ attempt: 1, of: 6, delayMs: 10000 }, 0, 20000), { time: "0:00", attempt: 1, of: 6 });
});
