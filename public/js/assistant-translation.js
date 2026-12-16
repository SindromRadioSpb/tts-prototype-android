// Ф1.2c (spec 2026-12-16 Д5–Д6): the «Перевод» order of a recognized recording.
// The draft material is saved on the device first; the order is a correction of its cloud copy
// (the same machinery as «✎ Попросить ассистента»), so it can only be made once that copy exists.
// Until then the material waits here, in localStorage, and the wait survives a reload.
// The assistant never takes orders by itself: the person asks it in chat («Возьми мои заказы в LinguistPro»).
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.AssistantTranslation = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";
  var KEY = "lp.assistantTranslation.v1";
  // The request the assistant reads with the order (assistant/instruction.md, «Перевод распознанной записи»).
  var NOTE = "Перевод распознанной записи. Заполни «русский» во всех строках. Огласовку, поставленную Dicta, " +
    "проверь и исправь; пустую огласовку построй. Транслит — по итоговой огласовке. Иврит строк не меняй: " +
    "на нём держится время строк и слов. Построй слой «В контексте (ИИ)» во всех строках.";
  var FIELDS = ["russian", "hebrew_niqqud", "translit", "translit_ru", "gloss"];
  var BLOCKING = ["AUTH_REQUIRED", "NO_CONNECTION", "CLOUD_CONSENT_REQUIRED", "CLOUD_RECONSENT_REQUIRED"];

  function create(deps) {
    var d = deps || {};
    var storage = d.storage, now = d.now || function () { return new Date().toISOString(); };
    function read() {
      try { var v = JSON.parse(storage.getItem(KEY) || "[]"); return Array.isArray(v) ? v : []; } catch (_) { return []; }
    }
    function write(list) { try { storage.setItem(KEY, JSON.stringify(list)); } catch (_) {} }
    function patch(textId, change) {
      var list = read();
      list.forEach(function (r) { if (r.text_id === textId) Object.assign(r, change); });
      write(list);
    }
    function enqueue(o) {
      var id = String(o && o.text_id || "");
      if (!id) return null;
      var list = read();
      if (!list.some(function (r) { return r.text_id === id; })) {
        list.push({ text_id: id, title: String(o.title || "").slice(0, 200), queued_at: now(), state: "waiting", order_id: null, error: null });
        write(list);
      }
      return forText(id);
    }
    function forText(id) { return read().find(function (r) { return r.text_id === String(id); }) || null; }
    function forget(id) { write(read().filter(function (r) { return r.text_id !== String(id); })); }
    async function tryOrder(r) {
      var key = null;
      try { key = await d.lookupTextKey(r.text_id); } catch (_) { key = null; }
      if (!key) return;
      var answer;
      try { answer = await d.correct({ text_key: key, note: NOTE, fields: FIELDS.slice() }); } catch (_) { answer = { ok: false, error: "NETWORK" }; }
      if (answer && answer.ok) { patch(r.text_id, { state: "ordered", order_id: answer.order && answer.order.order_id || null, error: null, ordered_at: now() }); return; }
      var code = String(answer && answer.error || "NETWORK");
      if (BLOCKING.indexOf(code) >= 0) patch(r.text_id, { state: "blocked", error: code });
      else patch(r.text_id, { state: "waiting", error: null });
    }
    var running = null;
    // One pass over the waiting materials; overlapping calls share the pass.
    // The pass starts after a tick: an empty pass used to finish synchronously, its `finally` cleared
    // `running` before the assignment, and the queue stayed «busy» for good (live run 2026-12-16).
    function drive() {
      if (running) return running;
      var pass = Promise.resolve().then(async function () {
        var open = read().filter(function (r) { return r.state === "waiting" || r.state === "blocked"; });
        for (var i = 0; i < open.length; i++) await tryOrder(open[i]);
      });
      running = pass;
      pass.then(function () { if (running === pass) running = null; }, function () { if (running === pass) running = null; });
      return pass;
    }
    return { enqueue: enqueue, forText: forText, forget: forget, list: read, drive: drive };
  }

  // What the plaque says: the record's own state, then the order's, named by the receiving assistant.
  function statusFor(record, state) {
    var s = state || {}, c = s.connection;
    var name = c ? String(c.assistant_name || c.client_name || "") : "";
    if (!record) return null;
    if (record.state === "waiting") return { phase: "waiting", name: name, error: null };
    if (record.state === "blocked") return { phase: "blocked", name: name, error: record.error || null };
    var o = (s.orders || []).find(function (x) { return x && x.order_id === record.order_id; });
    var status = o ? o.status : "QUEUED";
    var phase = { QUEUED: "queued", TAKEN: "taken", READY: "ready", RECEIVED: "done", FAILED: "failed", DECLINED: "failed", CANCELLED: "failed" }[status] || "queued";
    return { phase: phase, name: name, error: phase === "failed" ? (o && o.last_error) || status : null };
  }

  // A page installs the queue once with its own way to read a text's cloud key. The queue is driven
  // after each cloud sync (the copy may have appeared), on install, and every minute while a material waits.
  function install(lookupTextKey) {
    var w = typeof window !== "undefined" ? window : null;
    if (!w || w.AssistantTranslationQueue) return w && w.AssistantTranslationQueue;
    var q = create({ storage: w.localStorage, lookupTextKey: lookupTextKey,
      correct: function (body) { return w.AssistantStudio ? w.AssistantStudio.correct(body) : Promise.resolve({ ok: false, error: "NETWORK" }); } });
    var inner = q.drive, timer = null;
    q.drive = function () {
      return inner().then(function () {
        try { w.dispatchEvent(new CustomEvent("lp:assistant-translation")); } catch (_) {}
        var open = q.list().some(function (r) { return r.state === "waiting"; }); // blocked waits for a sync (sign-in, consent)
        if (open && !timer) timer = setInterval(function () { q.drive(); }, 60000);
        if (!open && timer) { clearInterval(timer); timer = null; }
      });
    };
    w.AssistantTranslationQueue = q;
    w.addEventListener("lp:cloud-synced", function () { q.drive(); });
    if (q.list().length) setTimeout(function () { q.drive(); }, 3000);
    return q;
  }

  return { create: create, install: install, statusFor: statusFor, NOTE: NOTE, FIELDS: FIELDS, KEY: KEY };
});
