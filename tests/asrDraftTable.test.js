"use strict";
// Ф1.2c (spec 2026-12-16 Д5а): the rows of a recognized recording whose translation goes to the assistant.
const test = require("node:test");
const assert = require("node:assert/strict");
const D = require("../public/js/asr-draft-table.js");

test("rows: one row per line, numbered as segments, translation empty", () => {
  const rows = D.rows(["שלום לכם", "", "  מה נשמע "]);
  assert.equal(rows.length, 2, "empty lines are not rows");
  assert.deepEqual(rows.map(r => [r.segment_index, r.source_line_index, r.he, r.ru]), [[0, 0, "שלום לכם", ""], [1, 1, "מה נשמע", ""]]);
  assert.equal(rows[0].translation_provider, null);
  assert.equal(JSON.parse(rows[0].translation_meta_json).provider, "asr-draft");
  assert.equal(JSON.parse(rows[0].translation_meta_json).translation_source, "missing");
});

test("dictaClient: a short text is one request, lines answered in order", async () => {
  const calls = [];
  const client = await D.dictaClient(["שלום", "מה"], async text => { calls.push(text); return text.split("\n").map(l => l + "!"); });
  assert.equal(calls.length, 1);
  assert.deepEqual((await client.vocalizeTexts(["מה", "שלום"])).results, ["מה!", "שלום!"]);
});

test("dictaClient: pieces of at most 30000 characters", async () => {
  const line = "א".repeat(10000);
  const calls = [];
  await D.dictaClient([line, line, line, line], async text => { calls.push(text.length); return text.split("\n"); });
  assert.ok(calls.length >= 2 && calls.every(n => n <= 30000), JSON.stringify(calls));
});

test("dictaClient: a failed piece leaves only its own lines unpointed", async () => {
  const line = "ב".repeat(2998);
  let n = 0; // the first piece fails twice (its one retry too); the second answers
  const client = await D.dictaClient([line, "שלום"], async text => { n++; if (n <= 2) throw new Error("NAKDAN_UNAVAILABLE"); return text.split("\n").map(l => "*" + l); }, { sleep: async () => {} });
  const got = (await client.vocalizeTexts([line, "שלום"])).results;
  assert.deepEqual(got, ["", "*שלום"]);
  assert.equal(client.failed, 1);
});

test("dictaClient: an answer with another number of lines is not used", async () => {
  const client = await D.dictaClient(["א", "ב"], async () => ["אַ"]);
  assert.deepEqual((await client.vocalizeTexts(["א", "ב"])).results, ["", ""]);
});

test("dictaClient: a line the pieces never saw answers empty, not undefined", async () => {
  const client = await D.dictaClient(["א"], async t => t.split("\n"));
  assert.deepEqual((await client.vocalizeTexts(["ג"])).results, [""]);
});

test("fromDicta: the pointing is named by its source, not as the Companion's", () => {
  const out = D.fromDicta([{ niqqud_status: "local_model" }, { niqqud_status: "partial_local_model" }, { niqqud_status: "not_vocalized" }]);
  assert.deepEqual(out.map(r => r.niqqud_status), ["dicta", "partial_dicta", "not_vocalized"]);
  assert.equal(out[0].niqqud_model_version, "dicta");
});

// Live run 2026-12-16: 21 000 characters in one request outran the server's 10 s Dicta timeout (503).
test("dictaClient: pieces stay small, a failed piece is tried again, a rate limit waits, progress is told", async () => {
  assert.ok(D.PIECE_CHARS <= 3000);
  const lines = Array.from({ length: 30 }, (_, i) => "שורה " + i + " " + "א".repeat(240));
  let calls = 0; const waits = [], told = [];
  const client = await D.dictaClient(lines, async text => {
    calls++;
    if (calls === 1) throw new Error("NAKDAN_UNAVAILABLE");
    if (calls === 2) throw new Error("HTTP_429");
    return text.split("\n").map(l => l + "!");
  }, { sleep: async ms => { waits.push(ms); }, onPiece: (done, total) => told.push([done, total]) });
  assert.equal(client.failed, 0);
  assert.ok(waits.some(ms => ms >= 60000), "rate limit waits a minute");
  const out = await client.vocalizeTexts(lines);
  assert.ok(out.results.every((r, i) => r === lines[i] + "!"));
  assert.deepEqual(told[told.length - 1], [lines.length, lines.length]);
});

// Owner, 2026-12-16: a draft row without niqqud got a consonant-only transliteration («H'vlm hshtnh») — worse than none.
test("fromDicta: a row without full niqqud keeps no transliteration; the assistant builds it from the final niqqud", () => {
  const out = D.fromDicta([
    { niqqud_status: "local_model", translit: "ha'olam", translit_ru: "хаолам" },
    { niqqud_status: "partial_local_model", translit: "gdolot vhfytvyym", translit_ru: "гдолот" },
    { niqqud_status: "not_vocalized", translit: "H'vlm", translit_ru: "хвлм", translit_sbl: "x" },
  ]);
  assert.equal(out[0].translit, "ha'olam");
  for (const r of out.slice(1)) { assert.equal(r.translit, ""); assert.equal(r.translit_ru, ""); }
  assert.equal(out[2].translit_sbl, "");
});
