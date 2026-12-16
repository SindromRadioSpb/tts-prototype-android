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

// Owner, live run 2026-12-16: two buttons («Распознать и создать материал» and «Распознать по словам») — one stays.
test("one button: the old recognize button is off screen, the new one carries its resume count and state", () => {
  const fs = require("node:fs"), path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  assert.match(html, /<button type="button" id="v3ImportAudioGo" class="btn-secondary" hidden style="display:none"/);
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "js", "studio-import.js"), "utf8");
  const fn = js.slice(js.indexOf("function updateAudioActionLabel"), js.indexOf("function preparedCopyPending"));
  assert.match(fn, /\$\("v3ImportAudioMake"\)/);
  assert.match(fn, /studio\.import\.audioMakeResume/);
  assert.match(fn, /studio\.import\.audioMakeLocal/);
  const busy = js.slice(js.indexOf('var ab = $("v3ImportAudioGo");'), js.indexOf('var ab = $("v3ImportAudioGo");') + 200);
  assert.match(busy, /v3ImportAudioMake/);
});

// Owner, 2026-12-16: recognition needs its own key — the translation key's project can be out of credits (402).
test("asrKey: own recognition key first, the translation key otherwise", () => {
  const store = {}, w = { localStorage: { getItem: k => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: k => { delete store[k]; } },
    geminiKeyGet: () => "TRANSLATE" };
  assert.equal(SI.asrKey(w), "TRANSLATE");
  SI.asrKeySave(w, "  ASR1  ");
  assert.equal(store["v3.geminiAsrKey"], "ASR1");
  assert.equal(SI.asrKey(w), "ASR1");
  SI.asrKeySave(w, "");
  assert.equal(SI.asrKey(w), "TRANSLATE");
  const js = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "js", "studio-import.js"), "utf8");
  for (const fn of ["function transcribeAudioWords", "async function transcribeAudio()"]) {
    const body = js.slice(js.indexOf(fn), js.indexOf(fn) + 1200);
    assert.match(body, /asrKey\(window\)/, fn);
  }
});

// Owner, 2026-12-16: «key pasted, Save pressed, no sign it was taken» — and it was the Cloud TTS key.
test("asrKeyVerdict: a checked key says plainly whether Google took it", () => {
  assert.deepEqual(SI.asrKeyVerdict({ status: 200 }), { ok: true, key: "studio.import.asrKeyChecked" });
  assert.deepEqual(SI.asrKeyVerdict({ status: 200, sameAsTts: true }), { ok: true, key: "studio.import.asrKeyChecked" });
  assert.deepEqual(SI.asrKeyVerdict({ status: 403, sameAsTts: true }), { ok: false, key: "studio.import.asrKeyIsTts" });
  assert.deepEqual(SI.asrKeyVerdict({ status: 403 }), { ok: false, key: "studio.import.asrKeyDenied" });
  assert.deepEqual(SI.asrKeyVerdict({ status: 400 }), { ok: false, key: "studio.import.asrKeyDenied" });
  assert.deepEqual(SI.asrKeyVerdict({ status: 402 }), { ok: false, key: "transcribe.error.BILLING" });
  assert.deepEqual(SI.asrKeyVerdict({ status: 0 }), { ok: null, key: "studio.import.asrKeyUnchecked" });
});

test("recognition progress is shown under the one button, not only at the bottom of the dialog", () => {
  const fs = require("node:fs"), path = require("node:path");
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  const at = html.indexOf('id="v3ImportAudioMake"');
  assert.ok(html.indexOf('id="v3ImportAudioProgress"') > at && html.indexOf('id="v3ImportAudioProgress"') - at < 1500);
  const js = fs.readFileSync(path.join(__dirname, "..", "public", "js", "studio-import.js"), "utf8");
  const fn = js.slice(js.indexOf("  function setStatus("), js.indexOf("  var dialogBusy"));
  assert.match(fn, /v3ImportAudioProgress/);
});

// Owner, 2026-12-16: pressed «Обновить» with a 40-min recording picked — the page reloaded and the import was gone.
test("importHold: an open import with a file, or a running recognition, holds the update", () => {
  assert.equal(SI.importHold({}), null);
  assert.equal(SI.importHold({ pendingAudio: { name: "a.mp3" } }), "file");
  assert.equal(SI.importHold({ pending: { kind: "audio" } }), "file");
  assert.equal(SI.importHold({ busy: true, pendingAudio: {} }), "busy");
  const html = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "index.html"), "utf8");
  const prep = html.slice(html.indexOf("window.v3PrepareForAppUpdate = async function"), html.indexOf("window.__v3ApplyUpdate = async function"));
  assert.match(prep, /StudioImport\.updateHold\(\)/);
  assert.match(prep, /UPDATE_DEFERRED_IMPORT/);
});

// Owner, 2026-12-16: after a reload mid-recognition the run must be visible, never a silent blind spot.
test("asrRunNotice: a run marker left by a reload is shown as an interrupted run", () => {
  const now = Date.parse("2026-12-16T03:00:00Z");
  assert.equal(SI.asrRunNotice(null, now), null);
  const m = { name: "rec.mp3", durationSec: 2394, n: 3, k: 1, at: now - 60000 };
  assert.deepEqual(SI.asrRunNotice(m, now), { name: "rec.mp3", k: 1, n: 3, duration: "39:54" });
  assert.equal(SI.asrRunNotice(Object.assign({}, m, { at: now - 25 * 3600 * 1000 }), now), null);
  const js = require("node:fs").readFileSync(require("node:path").join(__dirname, "..", "public", "js", "studio-import.js"), "utf8");
  const run = js.slice(js.indexOf("async function transcribeAudioWords"), js.indexOf("async function transcribeAudioWords") + 9000);
  assert.match(run, /asrRunMark\(/);
  assert.match(run, /asrRunClear\(\)/);
});
