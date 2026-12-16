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

// Ф1.2b (spec 2026-12-16 Д2–Д3): a YouTube link next to the recording decides where it plays from and whether a copy stays.
const parse = s => { const m = /(?:v=|youtu\.be\/)([A-Za-z0-9_-]{11})/.exec(s); return m ? m[1] : null; };
test("Ф1.2b no link: the recording stays on this device", () => {
  assert.deepEqual(SI.audioYoutubeChoice("  ", false, parse), { state: "none", video: null, keepCopy: true, noteKey: "studio.import.audioYtNone" });
});
test("Ф1.2b a link: YouTube plays, no copy unless asked", () => {
  const c = SI.audioYoutubeChoice("https://www.youtube.com/watch?v=D_AshyGgtzY&t=5", false, parse);
  assert.deepEqual(c, { state: "youtube", keepCopy: false, noteKey: "studio.import.audioYtStream",
    video: { platform: "youtube", videoId: "D_AshyGgtzY", url: "https://www.youtube.com/watch?v=D_AshyGgtzY", binding: "owner-asserted" } });
  assert.equal(SI.audioYoutubeChoice("https://youtu.be/D_AshyGgtzY", true, parse).noteKey, "studio.import.audioYtKeep");
  assert.equal(SI.audioYoutubeChoice("https://youtu.be/D_AshyGgtzY", true, parse).keepCopy, true);
});
test("Ф1.2b not a video link is refused, never silently dropped", () => {
  assert.deepEqual(SI.audioYoutubeChoice("https://example.com/x", false, parse), { state: "invalid", video: null, keepCopy: true, noteKey: "studio.import.errNotVideoUrl" });
});

test("Ф1.2b the Studio wires the link field and carries the import's facts over the package passport", () => {
  const fs = require("node:fs"), path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  for (const id of ["v3ImportAudioYtUrl", "v3ImportAudioYtNote", "v3ImportAudioKeepRow", "v3ImportAudioKeepCopy"]) assert.ok(html.includes('id="' + id + '"'), id);
  assert.match(html, /const priorImportMeta = window\.v3LastImportMeta;/);
  assert.match(html, /MaterialSave\.carryImportFacts\(priorImportMeta, media\.package_id, passport\)/);
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "js", "studio-import.js"), "utf8");
  assert.match(js, /setAudioYtField\(downrIntent \?/, "the remembered video becomes the link");
  assert.match(js, /streamOnly \? \{ ok: false, reason: "YOUTUBE_PLAYBACK" \}/);
});

// Ф1.2c (spec 2026-12-16 Д4): who does what, in three lines, before the one button.
test("whoLines: recognition, translation and storage, each named", () => {
  const SI = require("../public/js/studio-import.js");
  const lines = SI.whoLines({ asr: "gemini", hasKey: true, translator: "assistant", assistantName: "Dot", translatorName: "" });
  assert.deepEqual(lines.map(l => l.key), ["studio.import.whoAsrGemini", "studio.import.whoTrAssistant", "studio.import.whoStore"]);
  assert.deepEqual(lines[1].params, { name: "Dot" });
  assert.equal(SI.whoLines({ asr: "gemini", hasKey: false, translator: "gemini", translatorName: "Gemini" })[0].key, "studio.import.whoAsrNoKey");
  assert.equal(SI.whoLines({ asr: "local", hasKey: false, translator: "gemini", translatorName: "Gemini" })[0].key, "studio.import.whoAsrLocal");
  const other = SI.whoLines({ asr: "gemini", hasKey: true, translator: "google-free", translatorName: "Google Translate" })[1];
  assert.deepEqual(other, { key: "studio.import.whoTrProvider", params: { name: "Google Translate" } });
  assert.equal(SI.whoLines({ asr: "gemini", hasKey: true, translator: "assistant", assistantName: "" })[1].key, "studio.import.whoTrAssistantMissing");
});

test("Ф1.2c the one button chains recognition and the material task", () => {
  const fs = require("node:fs"), path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /id="v3ImportWho"/);
  assert.match(html, /id="v3ImportAudioMake"[^>]*onclick="StudioImport\.transcribeAndMake\(\)"/);
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "js", "studio-import.js"), "utf8");
  const fn = js.slice(js.indexOf("async function transcribeAndMake"), js.indexOf("async function transcribeAndMake") + 900);
  assert.match(fn, /await transcribeAudio\(\)/);
  assert.match(fn, /await useTextAndPrepare\(\)/);
});
