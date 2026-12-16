"use strict";
// Ф1.2c (spec 2026-12-16 Д5–Д6): the «Перевод» order of a recognized recording waits for the cloud copy.
const test = require("node:test");
const assert = require("node:assert/strict");
const AT = require("../public/js/assistant-translation.js");

function memoryStorage() { const m = new Map(); return { getItem: k => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: k => m.delete(k) }; }
function harness({ key = "lt_1", answer = { ok: true, order: { order_id: "ao_1" } } } = {}) {
  const sent = [];
  const q = AT.create({ storage: memoryStorage(), lookupTextKey: async () => key,
    correct: async body => { sent.push(body); return typeof answer === "function" ? answer(body) : answer; } });
  return { q, sent };
}

test("an order goes out once the material has its cloud copy, with the fixed request and fields", async () => {
  const { q, sent } = harness();
  q.enqueue({ text_id: "t1", title: "Серия 7" });
  await q.drive();
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].fields, ["russian", "hebrew_niqqud", "translit", "translit_ru", "gloss"]);
  assert.equal(sent[0].text_key, "lt_1");
  assert.equal(sent[0].note, AT.NOTE);
  const r = q.forText("t1");
  assert.equal(r.state, "ordered"); assert.equal(r.order_id, "ao_1");
  await q.drive();
  assert.equal(sent.length, 1, "an ordered material is not ordered again");
});

test("no cloud copy yet: the order waits and nothing is sent", async () => {
  const { q, sent } = harness({ key: null });
  q.enqueue({ text_id: "t1", title: "x" });
  await q.drive();
  assert.equal(sent.length, 0);
  assert.equal(q.forText("t1").state, "waiting");
});

for (const code of ["PERSONAL_TEXT_NOT_FOUND", "NETWORK", "CORRECTIONS_RATE_LIMIT"]) {
  test(`${code}: the order keeps waiting`, async () => {
    const { q } = harness({ answer: { ok: false, error: code } });
    q.enqueue({ text_id: "t1", title: "x" });
    await q.drive();
    assert.equal(q.forText("t1").state, "waiting");
  });
}

for (const code of ["AUTH_REQUIRED", "NO_CONNECTION", "CLOUD_CONSENT_REQUIRED", "CLOUD_RECONSENT_REQUIRED"]) {
  test(`${code}: blocked with its reason, and tried again later`, async () => {
    let n = 0;
    const { q } = harness({ answer: () => (++n === 1 ? { ok: false, error: code } : { ok: true, order: { order_id: "ao_9" } }) });
    q.enqueue({ text_id: "t1", title: "x" });
    await q.drive();
    assert.equal(q.forText("t1").state, "blocked"); assert.equal(q.forText("t1").error, code);
    await q.drive();
    assert.equal(q.forText("t1").state, "ordered");
  });
}

test("the same material queued twice is one order", async () => {
  const { q, sent } = harness();
  q.enqueue({ text_id: "t1", title: "x" }); q.enqueue({ text_id: "t1", title: "x" });
  assert.equal(q.list().length, 1);
  await q.drive();
  assert.equal(sent.length, 1);
});

test("the queue survives a reload (same storage)", async () => {
  const storage = memoryStorage();
  AT.create({ storage, lookupTextKey: async () => null, correct: async () => ({ ok: true }) }).enqueue({ text_id: "t1", title: "x" });
  const again = AT.create({ storage, lookupTextKey: async () => null, correct: async () => ({ ok: true }) });
  assert.equal(again.forText("t1").state, "waiting");
});

test("statusFor: the order's own state, named by the receiving assistant", () => {
  const s = { connection: { assistant_name: "Dot", client_name: "ChatGPT" }, orders: [{ order_id: "ao_1", status: "TAKEN" }] };
  assert.deepEqual(AT.statusFor({ state: "ordered", order_id: "ao_1" }, s), { phase: "taken", name: "Dot", error: null });
  assert.equal(AT.statusFor({ state: "ordered", order_id: "ao_1" }, { ...s, orders: [{ order_id: "ao_1", status: "QUEUED" }] }).phase, "queued");
  assert.equal(AT.statusFor({ state: "ordered", order_id: "ao_1" }, { ...s, orders: [{ order_id: "ao_1", status: "READY" }] }).phase, "ready");
  assert.equal(AT.statusFor({ state: "ordered", order_id: "ao_1" }, { ...s, orders: [{ order_id: "ao_1", status: "RECEIVED" }] }).phase, "done");
  assert.deepEqual(AT.statusFor({ state: "ordered", order_id: "ao_1" }, { ...s, orders: [{ order_id: "ao_1", status: "DECLINED", last_error: "нет" }] }),
    { phase: "failed", name: "Dot", error: "нет" });
  assert.equal(AT.statusFor({ state: "waiting" }, s).phase, "waiting");
  assert.deepEqual(AT.statusFor({ state: "blocked", error: "NO_CONNECTION" }, {}), { phase: "blocked", name: "", error: "NO_CONNECTION" });
  assert.equal(AT.statusFor({ state: "ordered", order_id: "ao_2" }, s).phase, "queued", "an order not in the list yet is queued");
});

test("forget removes a finished material from the queue", () => {
  const { q } = harness();
  q.enqueue({ text_id: "t1", title: "x" });
  q.forget("t1");
  assert.equal(q.forText("t1"), null);
});

// Live run 2026-12-16: a first pass over an empty queue finished synchronously, its `finally` cleared
// `running` before the assignment, and the queue stayed «busy» for good — no order was ever sent.
test("drive after an empty pass still orders what was queued later", async () => {
  const mem = {};
  const storage = { getItem: k => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); } };
  const sent = [];
  const q = AT.create({ storage, lookupTextKey: async () => "text-1", correct: async b => { sent.push(b.text_key); return { ok: true, order: { order_id: "ao_1" } }; } });
  await q.drive();
  q.enqueue({ text_id: "t1", title: "x" });
  await q.drive();
  assert.deepEqual(sent, ["text-1"]);
  assert.equal(q.forText("t1").state, "ordered");
});
