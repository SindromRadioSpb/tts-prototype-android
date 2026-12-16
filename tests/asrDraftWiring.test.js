"use strict";
// Ф1.2c: the material task takes the assistant as its translator (spec 2026-12-16 Д5).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs"), path = require("node:path");
const read = p => fs.readFileSync(path.join(__dirname, "..", p), "utf8");

test("the task's table stage for the assistant: Dicta through the subtitle pointing, translation left empty", () => {
  const html = read("public/index.html");
  const tr = html.slice(html.indexOf("  async translate(input) {"), html.indexOf("    document.getElementById('providerSelect').value=input.provider;"));
  assert.match(tr, /input\.provider==='assistant'/);
  assert.match(tr, /AsrDraftTable\.rows\(/);
  assert.match(tr, /AsrDraftTable\.dictaClient\(/);
  assert.match(tr, /purpose:'ASR_DRAFT'/);
  assert.match(tr, /SubtitleMaterialVocalization\.enrich\(/);
  assert.match(tr, /v3ApplySubtitleTable\(/);
  const save = html.slice(html.indexOf("  async save(job) {"), html.indexOf("  async completeSourceRecovery("));
  assert.match(save, /AssistantTranslationQueue\.enqueue\(/, "the saved draft waits for its order");
  for (const src of ["/js/asr-draft-table.js", "/js/assistant-translation.js", "/js/subtitle-material-vocalization.js"]) assert.ok(html.includes('src="' + src), src);
});

test("the task dialog accepts the assistant for a recording, not for a bare YouTube link", () => {
  const ui = read("public/js/learning-material-task-ui.js");
  assert.match(ui, /if\(provider==='assistant'\)return link\?\{canContinue:false,message:t\('assistantNotForTask'\)\}:null;/);
  assert.match(ui, /assistantDraftNote/);
});
