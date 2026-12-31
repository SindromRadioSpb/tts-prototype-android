/* cloud-sync.js — CLG-P3 Browser Sync Bridge engine (AI_MENTOR_RECON_2026_07_04.md §4.3).
 *
 * Two-way review_log sync between the OPFS canon and the Cloud Learner Graph:
 *   UP:   outbox = rowid-watermark over the append-only review_log itself (cursor-over-log —
 *         no separate queue, so every existing writer is in-scope by construction);
 *         batches are idempotent (deterministic key from the page's row ids) and CONTENT
 *         meta keys are stripped CLIENT-side before upload (§5 B5 — the local copy stays full;
 *         the server enforces the same allowlist independently).
 *   DOWN: server rows after the ingested_at high-water mark are merged into the local log via
 *         appendReviewLog (INSERT OR IGNORE by PK); projections for the NEW item_keys are
 *         recomputed from the merged log BEFORE the caller repaints (§4.3 down-sync rule).
 *   CUTOVER (§4.3): the up-cursor is trusted only after a full-scan VERIFY pass reports
 *         0 new rows server-side (verify uses fresh idempotency keys so the batch-replay
 *         cache cannot mask a hole).
 *
 * DORMANT BY DEFAULT: nothing calls this engine without an explicit user action (login +
 * sync) — local-first Tier 1 behavior is untouched (recon §5 tiers). Owner-only bootstrap.
 *
 * UMD + injected deps (ldb module, fetch) — Node gates drive it headless.
 */
(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof root === "object") root.CloudSync = api;
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  // DOWN cursor v2 = server ROWID (hole-free; the v1 ingested_at cursor could skip rows whose
  // batch committed after the read — found live on the owner's iPhone). The old "down_cursor"
  // key is simply abandoned: an empty rid cursor restarts from 0, INSERT OR IGNORE dedupes.
  var UP_CURSOR = "up_cursor", DOWN_CURSOR = "down_cursor_rid", CUTOVER_OK = "cutover_ok", LAST_SYNC = "last_sync_at", ALIAS_REPULL = "alias_repull_v1";
  var DOWN_RECONCILED = "artifact_down_reconciled_v1";   // key → server updated_at already folded into a local corpus copy
  var BATCH_UP = 400, BATCH_DOWN = 500;
  // Negative batch results used to be cached under the same deterministic key.
  // Version the envelope so a repaired server contract can revalidate the same
  // append-only rows; row IDs still make the replay idempotent.
  var INGEST_KEY_VERSION = "v2";
  // B7 cross-device repair. review_log is the event truth; word_status is a disposable
  // local projection. Bump this version whenever projection semantics change so every
  // signed-in device performs one idempotent rebuild before claiming convergence.
  var PROJECTION_HEAL_KEY = "review_projection_heal_v";
  var PROJECTION_HEAL_VERSION = "v1";

  // Lock-step with db/learnerLogRepo.js META_STRIP (server enforces independently).
  var CONTENT_META_KEYS = ["surface", "answer", "expected", "word", "lemma", "usage", "translation", "gloss", "niqqud"];

  var _csrf = null;
  function csrf() {
    if (_csrf) return _csrf;
    try { _csrf = localStorage.getItem("cloud.csrf") || null; } catch (_) {}
    return _csrf;
  }
  function setCsrf(v) {
    _csrf = v || null;
    try { if (v) localStorage.setItem("cloud.csrf", v); else localStorage.removeItem("cloud.csrf"); } catch (_) {}
  }

  async function jfetch(method, path, body, opts) {
    var h = { "Content-Type": "application/json" };
    if (method !== "GET" && csrf()) h["X-LP-CSRF"] = csrf();
    if (opts?.accountScope) h["X-LP-Account-Scope"] = opts.accountScope;
    var res = await fetch(path, {
      method: method, headers: h, credentials: "same-origin",
      signal: opts?.signal, cache: opts?.cache,
      body: body != null ? JSON.stringify(body) : undefined,
    });
    var json = null; try { json = await res.json(); } catch (_) {}
    return { status: res.status, json: json, retryAfter: res.headers?.get("Retry-After") || null,
      accountScope: res.headers?.get("X-LP-Account-Scope") || null };
  }

  // ── session ──────────────────────────────────────────────────────────────
  // O-025: boot-time callers asked for the session three times in a row (~130 ms each). Share
  // one answer for a few seconds; login/logout forget it.
  var ME_SHARE_MS = 3000;
  var _meShared = null, _meSharedAt = 0;
  async function me() {
    var now = Date.now();
    if (_meShared && now - _meSharedAt <= ME_SHARE_MS) return _meShared;
    _meSharedAt = now;
    _meShared = (async function () {
      var r = await jfetch("GET", "/api/auth/me");
      if (r.status !== 200 || !r.json || !r.json.ok) return null;
      setCsrf(r.json.csrf);
      if (r.json.user) forgetLibrary(r.json.user.id);
      return r.json;
    })();
    _meShared.catch(function () { _meShared = null; });
    return _meShared;
  }
  function notifySessionChange(){
    try {
      var channel = new BroadcastChannel("lp-mentor-refresh");
      channel.postMessage("session-changed"); channel.close();
    } catch (_) {}
  }
  async function login(secret, deviceLabel) {
    _meShared = null;
    var r = await jfetch("POST", "/api/auth/bootstrap-login", { secret: secret, deviceLabel: deviceLabel || "" });
    if (r.status !== 200 || !r.json || !r.json.ok) return { ok: false, status: r.status, error: (r.json && r.json.error) || "LOGIN_FAILED" };
    setCsrf(r.json.csrf);notifySessionChange();
    if (r.json.user) await forgetLibrary(r.json.user.id);
    return { ok: true, user: r.json.user };
  }
  // Accounts for everyone: which sign-in providers the server offers, and whether the signed-in
  // account already has Google linked. A failure means "no Google button", never an error state.
  async function providers() {
    try {
      var r = await jfetch("GET", "/api/auth/providers");
      var g = r.status === 200 && r.json && r.json.google;
      var d = r.status === 200 && r.json && r.json.demo;
      return { google: { enabled: !!(g && g.enabled), linked: !!(g && g.linked) }, demo: { enabled: !!(d && d.enabled) } };
    } catch (_) { return { google: { enabled: false, linked: false }, demo: { enabled: false } }; }
  }
  async function logout() {
    _meShared = null;
    try { await jfetch("POST", "/api/auth/logout"); } catch (_) {}
    setCsrf(null);notifySessionChange();
    await forgetLibrary();
    return { ok: true };
  }
  // «Моя библиотека» keeps the last books on the device for the person who is signed in, and for nobody else.
  // Signing out ends when the copy is gone; another open tab closes its own connection when asked to.
  // With an id: only when the copy belongs to somebody else.
  function forgetLibrary(except) {
    return new Promise(function (done) {
      try {
        // Study books: the server names their owner again at the next sign-in.
        localStorage.removeItem("lp.studybooks.list"); localStorage.removeItem("lp.studybooks.who");
        var user = localStorage.getItem("lp.library.user");
        if (!user || user === String(except)) return done();
        localStorage.removeItem("lp.library.user");
        var r = indexedDB.deleteDatabase("lp-library-" + user);
        r.onsuccess = r.onerror = done;
        setTimeout(done, 3000);
      } catch (_) { done(); }
    });
  }

  // ── upload ───────────────────────────────────────────────────────────────
  function stripMeta(metaJson) {
    var meta = {};
    try { meta = typeof metaJson === "string" ? JSON.parse(metaJson || "{}") : (metaJson || {}); } catch (_) { meta = {}; }
    for (var i = 0; i < CONTENT_META_KEYS.length; i++) delete meta[CONTENT_META_KEYS[i]];
    return JSON.stringify(meta);
  }
  function rowForUpload(w) {
    return {
      id: w.id, item_key: w.item_key, kind: w.kind, reviewed_at: w.reviewed_at,
      grade: w.grade == null ? null : Number(w.grade), source: w.source,
      channel: w.channel != null ? w.channel : null,
      latency_ms: w.latency_ms != null ? Number(w.latency_ms) : null,
      meta_json: stripMeta(w.meta_json),
    };
  }
  // One page up. keyPrefix distinguishes the normal pass ('up') from the cutover VERIFY pass
  // ('vf': fresh idempotency keys → the server reports TRUE dup counts instead of replaying
  // the stored result of the original batch).
  // The ChatGPT plugin review account takes no uploads from devices (auth/reviewAccountGuard.js): the data stays on
  // this device by design, so the refusal is not a sync failure.
  function reviewReadOnly(r) { return !!(r && r.status === 403 && r.json && r.json.error === "REVIEW_ACCOUNT_READ_ONLY"); }

  async function _uploadFrom(ldb, fromRowid, keyPrefix, totals) {
    var LC = (typeof window !== "undefined") ? window.LemmaCanon : (typeof require === "function" ? null : null);
    var cur = fromRowid;
    for (;;) {
      var rows = await ldb.listReviewLogAfterRowid(cur, BATCH_UP);
      if (!rows.length) break;
      var payload = rows.map(rowForUpload);
      var idsFlat = rows.map(function (w) { return w.id; }).join("\n");
      var key = keyPrefix + ":" + INGEST_KEY_VERSION + ":" + (LC && LC.sha1Hex ? LC.sha1Hex(idsFlat).slice(0, 24) : String(cur) + "-" + rows.length);
      var r = await jfetch("POST", "/api/learner/ingest", {
        idempotency_key: key, schema_version: 1,
        keyer_version: LC ? LC.KEYER_VERSION : undefined,
        source_client_version: (typeof window !== "undefined" && window.APP_VERSION) || undefined,
        review_log: payload,
      });
      if (reviewReadOnly(r)) { totals.readOnly = true; return { ok: true, readOnly: true, at: cur }; }
      if (r.status !== 200 || !r.json || r.json.ok === false) {
        return { ok: false, status: r.status, error: (r.json && r.json.error) || "INGEST_FAILED", at: cur };
      }
      totals.sent += rows.length;
      totals.new += (r.json.review_log && r.json.review_log.new) || 0;
      totals.dup += (r.json.review_log && r.json.review_log.dup) || 0;
      var rejectedRows = (r.json.review_log && Number(r.json.review_log.rejected)) || 0;
      totals.rejected += rejectedRows;
      // A row-level reject is not a successful upload. Advancing the rowid cursor here
      // permanently skipped the rejected tail while the UI still said "synced". Valid
      // rows in a mixed page are idempotent on retry, so keep the cursor before the page
      // and make the failure explicit until the bad row or server contract is repaired.
      if (rejectedRows > 0) {
        return { ok: false, error: "INGEST_REJECTED", status: r.status, at: cur,
          rejectedRows: rejectedRows, rejected: Array.isArray(r.json.rejected) ? r.json.rejected.slice(0, 20) : [] };
      }
      cur = Number(rows[rows.length - 1].rid) || cur;
    }
    return { ok: true, cursor: cur };
  }
  async function syncUp(ldb) {
    var totals = { sent: 0, new: 0, dup: 0, rejected: 0 };
    var cur = Number(await ldb.getSyncState(UP_CURSOR)) || 0;
    var up = await _uploadFrom(ldb, cur, "up", totals);
    if (!up.ok) return { ...up, totals: totals };
    // review account: nothing went up, so the cursor stays where it was (the browser's own account still gets it all)
    if (up.readOnly) return { ok: true, readOnly: true, totals: totals };
    if (await ldb.setSyncState(UP_CURSOR, String(up.cursor)) === false) return syncIssue("review_cursor", "SYNC_CURSOR_WRITE_FAILED", ldb.getDbError?.());
    // §4.3 cutover: trust the cursor only after a full-scan verify reports 0 new server-side.
    var cutover = await ldb.getSyncState(CUTOVER_OK);
    if (!cutover) {
      var vTotals = { sent: 0, new: 0, dup: 0, rejected: 0 };
      var vf = await _uploadFrom(ldb, 0, "vf-" + Date.now(), vTotals);
      if (!vf.ok) return { ok: false, error: vf.error, status: vf.status, totals: totals };
      if (vTotals.new === 0) {
        if (await ldb.setSyncState(CUTOVER_OK, "1") === false) return syncIssue("review_cursor", "SYNC_CURSOR_WRITE_FAILED", ldb.getDbError?.());
      } else {
        // rows landed mid-scan (or a hole) — cursor catches up; next sync re-verifies
        if (await ldb.setSyncState(UP_CURSOR, String(vf.cursor)) === false) return syncIssue("review_cursor", "SYNC_CURSOR_WRITE_FAILED", ldb.getDbError?.());
        totals.new += vTotals.new;
      }
    }
    return { ok: true, totals: totals };
  }

  // Error codes cross the UI boundary, not SQL, text content or raw exceptions.
  function syncIssue(stage, fallback, error) {
    const code = [error?.code, error?.message].find(value =>
      typeof value === "string" && /^(DB_[A-Z0-9_]{1,60}|SYNC_EVENT_[A-Z0-9_]{1,40}|SRS_ENGINE_UNAVAILABLE)$/.test(value));
    return { ok: false, error: fallback, stage, ...(code ? { cause: code } : {}) };
  }

  // ── download ─────────────────────────────────────────────────────────────
  function syncProgress(callback, update) {
    try { if (typeof callback === "function") callback(update); } catch (_) {}
  }
  async function syncDown(ldb, opts = {}) {
    // Д8-К3: a device that ran an older version skipped the 'alias' events it did not know (appendReviewLog refused
    // them, the cursor moved on) — once, re-read the log from the start; INSERT OR IGNORE dedupes the rest
    if (!(await ldb.getSyncState(ALIAS_REPULL))) {
      if (await ldb.setSyncState(DOWN_CURSOR, "0") === false ||
          await ldb.setSyncState(ALIAS_REPULL, new Date().toISOString()) === false)
        return syncIssue("review_cursor", "SYNC_CURSOR_WRITE_FAILED");
    }
    var afterRid = Number(await ldb.getSyncState(DOWN_CURSOR)) || 0;
    var addedKeys = new Set(); var pulled = 0; var lwwApplied = 0;
    for (;;) {
      var r = await jfetch("GET", "/api/learner/log?limit=" + BATCH_DOWN + "&after_rid=" + afterRid);
      if (r.status !== 200 || !r.json || !r.json.ok) return { ok: false, status: r.status, error: (r.json && r.json.error) || "READ_FAILED" };
      var rows = r.json.rows || [];
      if (!Array.isArray(rows) || rows.length > BATCH_DOWN) return syncIssue("review_page", "SYNC_EVENT_PAGE_INVALID");
      if (!rows.length) break;
      const nextRid = Number(r.json.next_rid);
      if (!Number.isSafeInteger(nextRid) || nextRid <= afterRid) return syncIssue("review_cursor", "SYNC_CURSOR_STALLED");
      // Projection keys include rows already inserted by an interrupted prior attempt.
      // The cursor is the commit boundary, not INSERT novelty: retrying a page must retry
      // every derived write that was supposed to precede that cursor.
      var pageSrsKeys = new Set(); var pageMarkKeys = new Set(); var pageAliasKeys = new Set();
      const collect = (w, added) => {
        if (added) { addedKeys.add(String(w.item_key)); pulled++; }
        if (w.kind === "seed" || w.kind === "review" || w.kind === "annul") pageSrsKeys.add(String(w.item_key));
        if (w.kind === "mark") pageMarkKeys.add(String(w.item_key));
      };
      try {
        if (typeof ldb.appendCloudReviewPage === "function" && !rows.some(w => w?.kind === "alias")) {
          const batch = await ldb.appendCloudReviewPage(rows);
          if (batch?.accepted !== rows.length || !Array.isArray(batch.insertedIds))
            return { ...syncIssue("review_append", "SYNC_EVENT_REJECTED"), pulled };
          const ids = new Set(batch.insertedIds);
          for (const w of rows) collect(w, ids.delete(String(w.id).trim()));
        } else {
          for (const w of rows) {
            if (w.kind === "alias" && typeof ldb.aliasTouchedKeys === "function")
              (await ldb.aliasTouchedKeys([w], { strict: true })).forEach(k => pageAliasKeys.add(k));
            const isNew = !(await ldb.hasReviewLogRow(w.id));
            const res = await ldb.appendReviewLog({
              id: w.id, item_key: w.item_key, kind: w.kind, reviewed_at: w.reviewed_at,
              grade: w.grade, source: w.source, channel: w.channel, latency_ms: w.latency_ms, meta_json: w.meta_json,
            });
            if (res?.accepted !== 1) return { ...syncIssue("review_append", "SYNC_EVENT_REJECTED", ldb.getDbError?.()), pulled };
            collect(w, isNew);
          }
        }
      } catch (e) { return { ...syncIssue("review_append", "SYNC_EVENT_WRITE_FAILED", e), pulled }; }
      // P7.0c (критика R13, crash-window): recompute ключей СТРАНИЦЫ ДО продвижения
      // курсора. Раньше один recompute шёл ПОСЛЕ всего цикла — краш вкладки между
      // сохранением курсора и рекомпьютом терял addedKeys НАВСЕГДА: для annul-to-null
      // это значило «сервер память удалил, клиент планирует слово по отменённому грейду
      // вечно» (counts-reconcile равен, engine-heal не срабатывает, новых событий по
      // слову нет). Recompute идемпотентен — повтор страницы после ретрая безопасен;
      // провал вызова НЕ продвигает курсор (следующий sync дотянет, OR IGNORE дедупит).
      if (pageAliasKeys.size && typeof ldb.applyAliasProjection === "function") {
        try { await ldb.applyAliasProjection(Array.from(pageAliasKeys), { strict: true }); }
        catch (e) { return { ...syncIssue("review_alias", "ALIAS_PROJECTION_FAILED", e), pulled }; }
      }
      if (pageSrsKeys.size && typeof ldb.recomputeSrsFromLog === "function") {
        try { await ldb.recomputeSrsFromLog(Array.from(pageSrsKeys), { strict: true }); }
        catch (e) { return { ...syncIssue("review_srs", "RECOMPUTE_FAILED", e), pulled }; }
      }
      // Manual-axis LWW is part of the same page projection commit. Applying it after
      // setSyncState created a permanent stale-state hole when the tab/PWA closed there.
      if (pageMarkKeys.size) {
        if (typeof ldb.lastMarkStatus !== "function" || typeof ldb.getWordStatus !== "function" || typeof ldb.applyWordStatusFromSync !== "function") {
          return { ok: false, error: "MARK_PROJECTION_FAILED", pulled: pulled };
        }
        for (const mk0 of pageMarkKeys) {
          try {
            var mk = typeof ldb.canonicalKey === "function" ? await ldb.canonicalKey(mk0, { strict: true }) : mk0;   // Д8-К3
            var target = await ldb.lastMarkStatus(mk, { strict: true });
            if (target == null) continue;
            var current = await ldb.getWordStatus(mk, { strict: true });
            if (String(current || "") !== String(target)) {
              var applied = await ldb.applyWordStatusFromSync(mk, String(target));
              if (applied !== true) return { ...syncIssue("review_mark", "MARK_PROJECTION_FAILED", ldb.getDbError?.()), pulled };
              lwwApplied++;
            }
          } catch (e) { return { ...syncIssue("review_mark", "MARK_PROJECTION_FAILED", e), pulled }; }
        }
      }
      if (await ldb.setSyncState(DOWN_CURSOR, String(nextRid)) === false)
        return { ...syncIssue("review_cursor", "SYNC_CURSOR_WRITE_FAILED", ldb.getDbError?.()), pulled };
      afterRid = nextRid;
      syncProgress(opts.onProgress, { stage: "review_download", pulled });
      if (rows.length < BATCH_DOWN) break;
    }
    // recompute уже прошёл по-странично ДО каждого продвижения курсора (см. цикл выше).
    return { ok: true, pulled: pulled, lwwApplied: lwwApplied, recomputedKeys: Array.from(addedKeys) };
  }

  // One-time repair for devices whose old down cursor already crossed a projection crash-window.
  // It rebuilds SRS from the complete event log and folds the manual axis by (reviewed_at,id).
  // No review/mark events are created; only the disposable local word_status cache is repaired.
  async function healLocalProjections(ldb) {
    if (!ldb || typeof ldb.dbQuery !== "function" || typeof ldb.recomputeSrsFromLog !== "function" ||
        typeof ldb.getAllWordStatuses !== "function" || typeof ldb.applyWordStatusFromSync !== "function") {
      return { ok: false, error: "PROJECTION_HEAL_UNSUPPORTED" };
    }
    let stage = "projection_keys";
    try {
      var srsRows = await ldb.dbQuery(
        "SELECT DISTINCT item_key FROM review_log WHERE kind IN ('seed','review','annul') AND item_key NOT LIKE 'sent:%'", []);
      var srsKeys = Array.from(new Set((srsRows || []).map(function (r) { return String(r.item_key || ""); }).filter(Boolean)));
      stage = "projection_srs";
      if (srsKeys.length) await ldb.recomputeSrsFromLog(srsKeys, { strict: true });

      stage = "projection_marks";
      var markRows = await ldb.dbQuery(
        "SELECT item_key, meta_json FROM review_log WHERE kind = 'mark' ORDER BY reviewed_at ASC, id ASC", []);
      var latest = new Map();
      for (var i = 0; i < (markRows || []).length; i++) {
        var row = markRows[i]; var status = null;
        try { var meta = JSON.parse(row.meta_json || "{}"); if (meta.status != null) status = String(meta.status); } catch (_) {}
        // Д8-К3: a mark on an aliased-away key belongs to its word (ascending order → the word's latest mark wins)
        var rkey = String(row.item_key || ""), mkey = rkey;
        if (mkey && typeof ldb.canonicalKey === "function") mkey = await ldb.canonicalKey(mkey, { strict: true });
        if (mkey !== rkey && status === "") continue;   // an absorbed spelling's clear is not the word's (KeyAliasCore.foldMarks)
        if (mkey && status != null) latest.set(mkey, status);
      }
      var current = await ldb.getAllWordStatuses({ strict: true }); var applied = 0;
      for (const entry of latest.entries()) {
        if (String((current && current[entry[0]]) || "") === entry[1]) continue;
        if (await ldb.applyWordStatusFromSync(entry[0], entry[1]) !== true) {
          return syncIssue(stage, "MARK_PROJECTION_FAILED", ldb.getDbError?.());
        }
        applied++;
      }
      return { ok: true, srsKeys: srsKeys.length, markKeys: latest.size, applied: applied };
    } catch (e) {
      return syncIssue(stage, "PROJECTION_HEAL_FAILED", e);
    }
  }

  // ── CLG-P5.5 class-B artifact sync («Мои тексты») + Sync-hardening P0 (slim/state) ────────
  // Consent-gated on BOTH sides: the engine checks the session's consents (server enforces 403
  // independently). Payload = per-text bundle exportBundle({textIds, slim}) — P0: slim несёт
  // ТОЛЬКО данные этого текста; text-независимое состояние (заметки/полки/overrides/anki/
  // study_day) едет ОДНИМ артефактом kind='state_bundle' (см. _syncState ниже). Merge на
  // приёмнике = importBundle (skip для нового, delete+import при server-NEWER — LWW по
  // updated_at текста; P0 §6.1: importBundle теперь СОХРАНЯЕТ updated_at бандла — пинг-понг
  // погашен). Corpus works never travel (listOwnTextsForSync excludes them).
  // Откат без редеплоя: sync_state['sync_slim_disabled']='1' → старое поведение (fat, без state).
  var STATE_KEY = "__state__", STATE_KIND = "state_bundle";
  var STATE_UP_MIN_MS = 10 * 60 * 1000;   // троттлинг авто-UP state (§6.2; ручной синк — сразу)
  // P1 (§2/§6.7) — ЕДИНСТВЕННЫЙ источник версии consent-карты cloud_texts: сервер require'ит
  // эту же константу (config-string-match-by-construction). Bump версии = новая карта =
  // обязательный re-consent (грант старой версии НЕ переносится молча — решение владельца).
  var CLOUD_TEXTS_CONSENT_VERSION = "v2";
  // O-088 (2026-10-14): state_bundle владельца вырос до 44,9 МБ (заметки 24 тыс., вхождения 136 тыс.) —
  // больше парсера /put (32 МБ) и капа (24 МБ); gzip сжимает его в 7,6 раза. Конверт хранится на
  // сервере как есть (сервер содержимое состояния не читает); GET без ?enc=gzip отдаёт распакованное
  // (старые вкладки). Строку формата сервер require'ит отсюда же (совпадение по построению).
  var STATE_ENVELOPE_FORMAT = "lp-gzip-b64-v1";
  function _b64FromBytes(u8) {
    var s = "", CH = 0x8000;
    for (var i = 0; i < u8.length; i += CH) s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
    return btoa(s);
  }
  function _bytesFromB64(b64) {
    var s = atob(b64), u8 = new Uint8Array(s.length);
    for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
    return u8;
  }
  async function _pipe(bytes, stream) {
    return new Uint8Array(await new Response(new Blob([bytes]).stream().pipeThrough(stream)).arrayBuffer());
  }
  // state payload → конверт (без CompressionStream — как раньше, открытым JSON)
  async function packState(payload) {
    if (typeof CompressionStream !== "function") return payload;
    var raw = new TextEncoder().encode(JSON.stringify(payload));
    var gz = await _pipe(raw, new CompressionStream("gzip"));
    return { format: STATE_ENVELOPE_FORMAT, inner_format: payload && payload.format || null, raw_bytes: raw.length, data: _b64FromBytes(gz) };
  }
  async function unpackState(payload) {
    if (!payload || payload.format !== STATE_ENVELOPE_FORMAT) return payload;
    if (typeof DecompressionStream !== "function") throw new Error("STATE_ENVELOPE_UNSUPPORTED");
    var raw = await _pipe(_bytesFromB64(String(payload.data || "")), new DecompressionStream("gzip"));
    return JSON.parse(new TextDecoder().decode(raw));
  }
  // Older slim uploads omitted the assistant's word hints. Reconcile the one lesson being
  // read, even if the text timestamps already match. The repair upload can only fill
  // missing hints of the same cloud revision. It never uploads the local text or state.
  var repairedLesson = '', lastLayerCheck = '', lastLayerCheckAt = 0;
  async function repairOpenAssistantLayer(ldb, local, server, userId) {
    if (typeof location === 'undefined' || !globalThis.WordGlossAI || typeof ldb.getSentences !== 'function') return;
    var query = new URLSearchParams(location.search);
    var key = query.get('open'), id = query.get('my_text');
    if ((!key || !key.startsWith('assistant:ao_')) && !id) return;
    var item = local.find(function (x) { return (key ? x.text_key === key : String(x.id) === id) && /^assistant:ao_[0-9a-f]{24}$/.test(x.text_key); });
    if (!item || item.updated_at !== server.get(item.text_key)) return;
    var version = JSON.stringify([userId, item.text_key, item.updated_at]);
    if (repairedLesson === version || (lastLayerCheck === version && Date.now() - lastLayerCheckAt < 30000)) return;
    lastLayerCheck = version; lastLayerCheckAt = Date.now();
    var got = await jfetch("GET", "/api/learner/artifacts/get?key=" + encodeURIComponent(item.text_key));
    if (got.status !== 200 || !got.json.ok || got.json.updated_at !== item.updated_at) return;
    var text = got.json.payload?.texts?.[0];
    if (!text || text.text_key !== item.text_key) return;
    var ai = globalThis.WordGlossAI;
    var rows = await ldb.getSentences(item.id);
    var remote = text.word_gloss_ai_layer;
    var restored = remote?.rows?.length ? await ai.remember(remote, rows) : null;
    if (restored?.stored) window.dispatchEvent(new CustomEvent('lp:assistant-layer-restored', { detail: { textId: item.id } }));
    var layer = await ai.portable(rows);
    var known = new Set((remote?.rows || []).map(function (r) { return JSON.stringify([r.order_index, r.key]); }));
    var missing = (layer?.rows || []).filter(function (r) { return !known.has(JSON.stringify([r.order_index, r.key])); });
    if (missing.length) {
      var saved = await jfetch("POST", "/api/learner/artifacts/put", { artifact_key: item.text_key, updated_at: item.updated_at,
        restore_assistant_layer: true, payload: { word_gloss_ai_layer: { schema: layer.schema, rows: missing } } });
      if (!saved.json?.ok || saved.json.reason === 'VERSION_CHANGED') return;
    }
    // A second device may backfill the missing layer after this one opened the lesson.
    if (!restored?.rejected && (remote?.rows?.length || 0) + missing.length >= rows.length) repairedLesson = version;
  }
  // Separate stream: a bibliographic edit never forces a content/row re-import.
  async function syncPersonalCatalog(ldb, session, out) {
    if (typeof ldb.applyPersonalCatalogPlan !== 'function' || !session.user?.id) return;
    const work = () => syncPersonalCatalogLocked(ldb,session,out);
    return globalThis.navigator?.locks?.request ? navigator.locks.request('personal-catalog:'+session.user.id,work) : work();
  }
  async function syncPersonalCatalogLocked(ldb, session, out) {
    // Watermark, unresolved plans and conflict receipts are persisted together. An unavailable
    // lesson never blocks unrelated plans; a later plan for the same keys waits for its predecessor.
    const key = 'personal_catalog_state:' + session.user.id;
    let state = {};
    try { state = JSON.parse(await ldb.getSyncState(key)) || {}; } catch (_) {}
    let cursor = Number(state.cursor) || 0;
    const pending = Array.isArray(state.pending) ? state.pending : [];
    const conflicts = Array.isArray(state.conflicts) ? state.conflicts : [];
    const put = () => ldb.setSyncState(key, JSON.stringify({cursor,pending,conflicts}));
    const revisit = 10;
    out.catalog = { applied:0, conflicts:0, pending:pending.length>0 };
    const unresolved = new Map(pending.map(p=>[p.id,p]));
    const defer = p => { pending.push(p); unresolved.set(p.id,p); };
    async function deliver(plan) {
      let result;
      const planKeys = plan.entries.map(e=>e.text_key);
      const prior = [...unresolved.values()].some(p=>p.seq<plan.seq && (p.keys||[]).some(k=>planKeys.includes(k)));
      if (prior) result = {status:'retry'};
      else result = await ldb.applyPersonalCatalogPlan(plan.entries,plan.seq);
      if (result.status==='missing' || result.status==='retry') {
        defer({id:plan.plan_id,seq:plan.seq,keys:planKeys});
        return;
      }
      if (result.status==='invalid' || result.status==='conflict') {
        if (!conflicts.includes(plan.plan_id)) conflicts.push(plan.plan_id);
        if (conflicts.length>20) conflicts.shift();
        out.catalog.conflicts++;
        out.failed.push({key:plan.plan_id,error:result.status==='invalid'?'CATALOG_SYNC_INVALID':'CATALOG_SYNC_CONFLICT'});
      }
      if (result.status==='applied') out.catalog.applied+=result.count;
    }
    // Revisit boundedly, but not out of order for overlapping plans.
    const before = pending.splice(0,revisit);
    for (const saved of before) {
      unresolved.delete(saved.id);
      const r = await jfetch('GET','/api/me/assistant/catalog/commits/'+encodeURIComponent(saved.id));
      if (r.status===404) continue;  // data deleted or account consent purge
      if (r.status===200 && Array.isArray(r.json?.entries)) await deliver(r.json);
      else defer(saved);
    }
    if (before.length && !await put()) return;
    let more=false;
    for (let page=0; page<5; page++) {
      const feed = await jfetch('GET','/api/me/assistant/catalog/commits?after=' + cursor);
      if (feed.status===404) return;  // rolling deploy / old server
      if (feed.status!==200 || !Array.isArray(feed.json?.commits)) { out.failed.push({error:'CATALOG_SYNC_HTTP_'+feed.status}); return; }
      for (const plan of feed.json.commits) {
        if (!Number.isSafeInteger(plan.seq) || plan.seq<=cursor || !Array.isArray(plan.entries)) return;
        await deliver(plan);
        cursor=plan.seq;
        if (!await put()) return;
      }
      more=!!feed.json.more;
      if (!more) break;
    }
    out.catalog.pending = more || pending.length>0;
    out.catalog.conflict_batches = conflicts.slice();
  }
  // Cold assistant deep links need one private artifact, not an account-wide sync.
  // The existing server route enforces the authenticated owner and current consent.
  async function fetchAssistantMaterial(key, session) {
    const fromPlan = /^plan:pm_[0-9a-f]{32}$/.test(String(key || ""));
    if (!fromPlan && !/^assistant:ao_[0-9a-f]{24}$/.test(String(key || ""))) return { ok: false, error: "NOT_FOUND" };
    if (!session?.user?.id) return { ok: false, error: "UNAUTHENTICATED" };
    const grant = session.consents?.cloud_texts;
    if (grant?.granted !== true || String(grant.version || "") !== CLOUD_TEXTS_CONSENT_VERSION)
      return { ok: false, error: "ARTIFACT_CONSENT_REQUIRED" };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const got = await jfetch("GET", "/api/learner/artifacts/get?" + (fromPlan ? "plan_ref=" : "key=") + encodeURIComponent(key) + "&catalog=1",
        undefined, { signal: controller.signal, cache: "no-store", accountScope: session.user.id });
      if (got.status === 404) return { ok: false, error: "NOT_FOUND" };
      if (got.status !== 200 || !got.json?.ok) return { ok: false, error: "ARTIFACT_HTTP_" + got.status };
      const payload = got.json.payload;
      const texts = payload?.library?.texts || payload?.texts;
      if (fromPlan) {
        if (got.accountScope !== session.user.id || typeof got.json.artifact_key !== "string" || !got.json.artifact_key)
          return { ok: false, error: "ARTIFACT_ACCOUNT_CHANGED" };
        key = got.json.artifact_key;
      }
      if (got.json.artifact_key !== key || !Array.isArray(texts) || texts.length !== 1 ||
          String(texts[0]?.text_key || texts[0]?.text?.text_key || "") !== key)
        return { ok: false, error: "ARTIFACT_KEY_MISMATCH" };
      // The server's assistant payload has exactly one text; import only that subset,
      // so ancillary bundle fields never reconcile canon or mutate other materials.
      return { ok: true, ...(fromPlan ? { textKey: key } : {}), payload: { texts, audio_assets: payload.library?.audio_assets || payload.audio_assets || [] } };
    } catch (e) {
      return { ok: false, error: controller.signal.aborted ? "ARTIFACT_TIMEOUT" : "ARTIFACT_NETWORK_FAILED" };
    } finally { clearTimeout(timer); }
  }

  // Retry-After may be delay-seconds or an HTTP date. Never retry early,
  // and never park an active sync for more than one normal rate-limit window.
  function artifactRetryDelay(value) {
    const raw = String(value ?? '').trim();
    if (!raw) return 60000;
    if (/^\d+$/.test(raw)) return Number(raw) * 1000;
    const at = Date.parse(raw);
    return Number.isFinite(at) ? Math.max(0, at - Date.now()) : 60000;
  }

  let artifactDownloadCooldown = { userId: '', until: 0 };
  function artifactRateLimited(response, session) {
    const retryAfterMs = artifactRetryDelay(response.retryAfter);
    artifactDownloadCooldown = { userId: String(session.user?.id || ''), until: Date.now() + retryAfterMs };
    return { ok: false, error: 'ARTIFACT_DOWNLOAD_RATE_LIMITED', retryAfterMs };
  }

  const isPoisonedDatabase = code => ["DB_TRANSACTION_ABORTED", "DB_STORAGE_CLOSE_FAILED", "DB_WORKER_CRASHED"].includes(code);
  function isolateArtifactPayload(payload, key) {
    const lib = payload?.library || payload;
    if (!Array.isArray(lib?.texts) || lib.texts.length !== 1) return null;
    const row = lib.texts[0];
    if (String(row?.text_key || row?.text?.text_key || "") !== key) return null;
    return { texts: [row], audio_assets: Array.isArray(lib.audio_assets) ? lib.audio_assets : [] };
  }
  async function getArtifactBounded(path, accountScope) {
    const signal = typeof globalThis.AbortSignal?.timeout === "function" ? AbortSignal.timeout(45000) : undefined;
    try { return await jfetch("GET", path, undefined, { signal, accountScope, cache: "no-store" }); }
    catch (e) {
      if (signal?.aborted) throw Object.assign(new Error("ARTIFACT_TIMEOUT"), { code: "ARTIFACT_TIMEOUT" });
      throw e;
    }
  }

  async function syncArtifacts(ldb, session, opts) {
    opts = opts || {};
    var consents = (session && session.consents) || {};
    if (!consents.cloud_texts || consents.cloud_texts.granted !== true) {
      return { ok: true, skipped: "no_consent" };
    }
    if (typeof ldb.listOwnTextsForSync !== "function" || typeof ldb.exportBundle !== "function") {
      return { ok: true, skipped: "no_ldb_support" };
    }
    // P1 — грант СТАРОЙ версии карты: синк честно приостановлен до re-consent (сервер и сам
    // 403-ит list/get/put), но delete-интенты дренируются — right-to-delete работает под
    // любой версией (§6.7). ☁-модал показывает амбер-строку re-consent.
    if (String(consents.cloud_texts.version || "") !== CLOUD_TEXTS_CONSENT_VERSION) {
      if (!opts.downloadOnly && typeof ldb.listArtifactIntents === "function") {
        try {
          var vIntents = await ldb.listArtifactIntents();
          for (var vi = 0; vi < vIntents.length; vi++) {
            var vit = vIntents[vi];
            var vres = await jfetch("POST", "/api/learner/artifacts/delete",
              vit.op === "undelete"
                ? { artifact_key: vit.artifact_key, restore: true }
                : { artifact_key: vit.artifact_key, deleted_at: vit.deleted_at || undefined });
            if (vres.status === 200 || vres.status === 400) await ldb.removeArtifactIntent(vit.id);
          }
        } catch (_) {}
      }
      return { ok: true, skipped: "reconsent_required" };
    }
    if (artifactDownloadCooldown.userId === String(session.user?.id || '') && artifactDownloadCooldown.until > Date.now()) {
      return { ok: false, error: 'ARTIFACT_DOWNLOAD_RATE_LIMITED', retryAfterMs: artifactDownloadCooldown.until - Date.now() };
    }
    var slim = typeof ldb.exportStateBundle === "function";
    try { if ((await ldb.getSyncState("sync_slim_disabled")) === "1") slim = false; } catch (_) {}
    var out = { ok: true, uploaded: 0, downloaded: 0, updated: 0, upSkipped: 0, failed: [], nearCap: 0, state: null, intents: 0, tombstoned: 0 };
    // P2 §6.6 — разовый heal dangling occurrences (годы delete+reimport копили строки с
    // мёртвыми sentence-id; mode:'replace' далее не создаёт новых).
    if (!opts.downloadOnly && typeof ldb.healDanglingOccurrences === "function") {
      try {
        if ((await ldb.getSyncState("occ_dangle_healed_v1")) !== "1") {
          await ldb.healDanglingOccurrences();
          await ldb.setSyncState("occ_dangle_healed_v1", "1");
        }
      } catch (_) {}
    }
    // P2 §6.5 — дренаж delete/undelete-интентов ДО list (и до любого UP): удаление, сделанное
    // в Студии офлайн, доезжает раньше, чем чей-либо UP успеет ресурректить. Per-intent
    // best-effort: 4xx-ответ снимает интент (не ретраить вечно), сбой сети оставляет в очереди.
    if (!opts.downloadOnly && typeof ldb.listArtifactIntents === "function") {
      try {
        var intents = await ldb.listArtifactIntents();
        for (var ii = 0; ii < intents.length; ii++) {
          var it = intents[ii];
          var dres = await jfetch("POST", "/api/learner/artifacts/delete",
            it.op === "undelete"
              ? { artifact_key: it.artifact_key, restore: true }
              : { artifact_key: it.artifact_key, deleted_at: it.deleted_at || undefined });
          if (dres.status === 200 || dres.status === 400) {
            await ldb.removeArtifactIntent(it.id);
            if (dres.status === 200) out.intents++;
          }
        }
      } catch (_) {}
    }
    const accountScope = opts.downloadOnly ? String(session.user?.id || "") : null;
    if (opts.downloadOnly && !accountScope) return { ok: false, error: "ARTIFACT_ACCOUNT_CHANGED" };
    var listRes = await jfetch("GET", "/api/learner/artifacts", undefined, { accountScope, cache: "no-store" });
    if (listRes.status === 429) return artifactRateLimited(listRes, session);
    if (listRes.status !== 200 || !listRes.json || !listRes.json.ok) {
      return { ok: false, error: (listRes.json && listRes.json.error) || "ARTIFACTS_LIST_FAILED", status: listRes.status };
    }
    if (accountScope && listRes.accountScope !== accountScope) return { ok: false, error: "ARTIFACT_ACCOUNT_CHANGED" };
    var server = new Map((listRes.json.rows || []).map(function (r) { return [String(r.artifact_key), String(r.updated_at)]; }));
    var serverState = listRes.json.state || null;   // additive-поле; старый сервер его не шлёт
    var local = await ldb.listOwnTextsForSync();
    var localByKey = new Map(local.map(function (t) { return [t.text_key, t]; }));
    // P2 §6.4 — применение серверных tombstones СТРОГО ДО UP (иначе стейл-девайс ресурректит
    // удалённое своим UP'ом раньше, чем узнает об удалении). LWW: локальная копия НОВЕЕ
    // deleted_at → живёт, её UP снимет tombstone («правка воскрешает»).
    var tombs = (listRes.json.tombstones || []);
    if (!opts.downloadOnly && tombs.length && typeof ldb.deleteText === "function") {
      var deadKeys = new Set();
      for (var ti = 0; ti < tombs.length; ti++) {
        var tb = tombs[ti];
        var locT = localByKey.get(String(tb.artifact_key));
        if (!locT) continue;
        if (Date.parse(locT.updated_at) <= Date.parse(tb.deleted_at)) {
          try { await ldb.deleteText(locT.id); deadKeys.add(String(tb.artifact_key)); out.tombstoned++; } catch (_) {}
        }
      }
      if (deadKeys.size) {
        local = local.filter(function (t) { return !deadKeys.has(String(t.text_key)); });
        deadKeys.forEach(function (k) { localByKey.delete(k); });
      }
    }
    // Одноразовая миграция формата (§1.5): равный updated_at + slim ⇒ replace_equal
    // (тот же контентный момент, меняется только состав) — 7,5-МБ fat-артефакты
    // перезаписываются слимами БЕЗ клок-игр. Флаг ставится после полного прохода без провалов.
    var migrated = "1";
    if (slim) { try { migrated = (await ldb.getSyncState("slim_migrated")) || ""; } catch (_) { migrated = ""; } }
    // UP: new or locally-newer texts. PER-TEXT BEST-EFFORT: один негабаритный/битый текст не
    // должен абортить остальные 80 (урок owner-верифи 2026-07-05: «в облаке 0» при 81 локально —
    // и ошибка была НЕВИДИМА). Каждый провал — в failed[] с причиной, наружу и в console.
    for (var i = 0; !opts.downloadOnly && i < local.length; i++) {
      var t = local[i];
      try {
        var srvAt = server.get(t.text_key);
        var needMigrate = slim && !migrated && srvAt && Date.parse(srvAt) === Date.parse(t.updated_at);
        if (srvAt && Date.parse(srvAt) >= Date.parse(t.updated_at) && !needMigrate) { out.upSkipped++; continue; }
        var bundle = typeof ldb.exportTextArtifactSnapshot === 'function'
          ? await ldb.exportTextArtifactSnapshot(t.id, t.updated_at, slim)
          : await ldb.exportBundle({ textIds: [t.id], slim: slim });
        if (!bundle) { out.failed.push({ key: t.text_key, error: 'ARTIFACT_LOCAL_VERSION_CHANGED' }); continue; }
        // O-088: exportBundle кладёт тот же список текстов дважды (library.texts и верхний texts —
        // один объект, сериализуется дважды). В slim полки пусты; приёмник (importBundle) и серверные
        // читатели берут верхний texts — дубль удваивал вес длинного медиатекста (11,4 → 6,7 МБ).
        if (slim && bundle && bundle.library && Array.isArray(bundle.texts)) delete bundle.library;
        if (slim && /^assistant:ao_[0-9a-f]{24}$/.test(t.text_key) && globalThis.WordGlossAI && bundle?.texts?.length === 1) {
          var lesson = bundle.texts[0];
          lesson.word_gloss_ai_layer = await globalThis.WordGlossAI.portable(lesson.rows);
        }
        if (slim && bundle?.texts?.length === 1 && globalThis.PersonalMedia?.eligible(bundle.texts[0])) {
          const mediaText = bundle.texts[0];
          const replay = await globalThis.PersonalMedia.project(mediaText,mediaText.rows,globalThis.StudioMediaPackage).catch(() => null);
          if (replay) mediaText.source_meta.personal_replay = replay;
          if (globalThis.WordGlossAI) {
            const hints = await globalThis.WordGlossAI.portable(mediaText.rows).catch(() => null);
            if (hints) mediaText.word_gloss_ai_layer = hints;
          }
        }
        var put = await jfetch("POST", "/api/learner/artifacts/put", {
          artifact_key: t.text_key, updated_at: t.updated_at, payload: bundle,
          replace_equal: needMigrate ? true : undefined,
        });
        if (put.status === 200 && put.json && put.json.stored) {
          out.uploaded++;
          if (put.json.warn === "NEAR_CAP") out.nearCap++;   // тикающий кап больше НЕ молчит
        }
        else if (put.status === 200 && put.json && put.json.reason === "DELETED_NEWER") {
          // P2 §6.4 — текст удалён на другом устройстве ПОЗЖЕ нашей версии: LWW deletion-wins,
          // применяем удаление локально (наша копия старее события удаления).
          try { await ldb.deleteText(t.id); out.tombstoned++; } catch (_) {}
        }
        else if (put.status === 200) out.upSkipped++;   // OLDER_OR_EQUAL race — уже на сервере
        else if (reviewReadOnly(put)) { out.upSkipped++; out.readOnly = true; }
        else {
          out.failed.push({ key: t.text_key, title: t.title, error: (put.json && put.json.error) || ("HTTP_" + put.status) });
          try { console.warn("[cloud-sync] artifact PUT failed:", t.title, put.status, put.json); } catch (_) {}
        }
      } catch (e) {
        out.failed.push({ key: t.text_key, title: t.title, error: String(e && e.message || e) });
        try { console.warn("[cloud-sync] artifact export/PUT threw:", t.title, e); } catch (_) {}
      }
    }
    if (!opts.downloadOnly && slim && !migrated && !out.failed.length) { try { await ldb.setSyncState("slim_migrated", "1"); } catch (_) {} }
    // DOWN: missing or server-newer texts
    // Perf 2026-10-31: a server artifact whose key exists locally only as a CORPUS copy (excluded
    // from `local` above) imported as mode:'skip' on every sync — 35 GET + import per open on the
    // owner profile. The server version already reconciled into that local copy is remembered and
    // not refetched while the copy exists; a new server version or a vanished copy fetches again.
    var reconciled = {}, reconciledDirty = false, presentKeys = null;
    try { reconciled = JSON.parse((await ldb.getSyncState(DOWN_RECONCILED)) || "{}") || {}; } catch (_) { reconciled = {}; }
    try {
      if (typeof ldb.dbQuery === "function") {
        presentKeys = new Set(((await ldb.dbQuery("SELECT text_key FROM texts WHERE text_key IS NOT NULL", [])) || [])
          .map(function (r) { return String(r.text_key); }));
      }
    } catch (_) { presentKeys = null; }
    let downRetryUsed = false;
    const downEntries = Array.from(server);
    const usable = (key, stamp) => {
      const row = localByKey.get(key);
      return !!row && (opts.downloadOnly || Date.parse(row.updated_at) >= Date.parse(stamp));
    };
    out.coverage = { total: server.size, pending: downEntries.filter(([key, stamp]) =>
      !usable(key, stamp) && !(presentKeys?.has(key) && !localByKey.has(key) && reconciled[key] === stamp)).length };
    const notify = () => syncProgress(opts.onProgress, { stage: "artifacts", ...out.coverage });
    notify();
    let sinceNotify = 0;
    const seenSynchronized = (key, stamp) => {
      localByKey.set(key, { text_key: key, updated_at: stamp });
      out.coverage.pending = Math.max(0, out.coverage.pending - 1);
      if (++sinceNotify % 16 === 0 || !out.coverage.pending) notify();
    };
    for (let downIndex = 0; downIndex < downEntries.length; downIndex++) {
      const entry = downEntries[downIndex];
      var key = entry[0], srvUpdated = entry[1];
      var loc = localByKey.get(key);
      if (usable(key, srvUpdated)) continue;
      var presentAsCorpus = !loc && !!presentKeys && presentKeys.has(key);
      if (presentAsCorpus && reconciled[key] === srvUpdated) continue;
      const artifactPath = "/api/learner/artifacts/get?key=" + encodeURIComponent(key)
        + (typeof ldb.applyPersonalCatalogPlan === 'function' ? '&catalog=1' : '');
      let got;
      try {
        got = await getArtifactBounded(artifactPath, accountScope);
        if (got.status === 429 && !downRetryUsed) {
          const delay = artifactRetryDelay(got.retryAfter);
          if (delay <= 60000) {
            downRetryUsed = true;
            await new Promise(resolve => setTimeout(resolve, delay));
            const renewed = await jfetch("GET", "/api/auth/me");
            if (renewed.status !== 200 || !renewed.json?.ok || String(renewed.json?.user?.id || '') !== String(session.user?.id || ''))
              return { ...out, ok: false, error: 'ARTIFACT_ACCOUNT_CHANGED' };
            // An edit may have landed locally while the bulk sync was waiting.
            local = await ldb.listOwnTextsForSync();
            localByKey = new Map(local.map(t => [t.text_key,t]));
            loc = localByKey.get(key);
            if (usable(key, srvUpdated)) { seenSynchronized(key, srvUpdated); continue; }
            got = await getArtifactBounded(artifactPath, accountScope);
          }
        }
      } catch (e) {
        out.failed.push({ key, error: e?.code === 'ARTIFACT_TIMEOUT' ? e.code : 'ARTIFACT_NETWORK_FAILED' });
        continue;
      }
      if (got.status === 429) {
        Object.assign(out, artifactRateLimited(got, session));
        out.failed.push({ key, error: out.error });
        break; // next sync recomputes pending keys; do not burn the remaining budget
      }
      if (got.status === 401 || got.json?.error === "ARTIFACT_ACCOUNT_CHANGED" ||
          (got.status === 200 && accountScope && got.accountScope !== accountScope)) {
        out.failed.push({ key, error: "ARTIFACT_ACCOUNT_CHANGED" });
        out.error = "ARTIFACT_ACCOUNT_CHANGED";
        break;
      }
      if (got.status !== 200 || !got.json || !got.json.ok) {
        out.failed.push({ key, error: got.status !== 200 ? 'ARTIFACT_GET_HTTP_' + got.status : 'ARTIFACT_GET_INVALID' });
        continue;
      }
      const installPayload = opts.downloadOnly ? isolateArtifactPayload(got.json.payload, key) : got.json.payload;
      if (!installPayload) {
        out.failed.push({ key, error: "ARTIFACT_GET_INVALID" });
        continue;
      }
      if (!opts.downloadOnly && loc && /^assistant:ao_[0-9a-f]{24}$/.test(key)) {
        const payload=got.json.payload;
        const installer=globalThis.PlaybackSource?.applySyncedAssistantTiming;
        if (!installer && (payload?.texts || payload?.library?.texts)?.[0]?.source_meta?.assistant_video_timing) continue;
        if (installer) {
          try {
            let refusal;
            const media=await installer(ldb,loc,payload,got.json.updated_at,code=>{refusal=code;});
            if (media==='applied'||media==='editorial-applied') {
              out.mediaUpdated=(out.mediaUpdated||0)+1;
              seenSynchronized(key, srvUpdated);
              if (typeof window!=='undefined') window.dispatchEvent(new CustomEvent('playback-source-changed',{detail:{textId:String(loc.id),editorial:media==='editorial-applied'}}));
              continue;
            }
            if (media!=='ordinary') {
              // A concurrent tab may already have committed the same server revision.
              const current=typeof ldb.dbQuery==='function'?
                (await ldb.dbQuery('SELECT updated_at,source_meta_json FROM texts WHERE id=?',[loc.id]))[0]:null;
              const remoteText=(payload?.texts || payload?.library?.texts)?.[0];
              const remoteRevision=remoteText?.source_meta?.playback_source?.revision||0;
              const localRevision=globalThis.PlaybackSource?.parseMeta(current?.source_meta_json)?.playback_source?.revision||0;
              const currentEnough = current && (Date.parse(current.updated_at) >= Date.parse(srvUpdated)
                || (remoteRevision > 0 && localRevision >= remoteRevision));
              if (currentEnough) seenSynchronized(key, srvUpdated);
              else out.failed.push({key,title:loc.title,error:refusal||'ASSISTANT_VIDEO_SYNC_STALE'});
              continue; // Never replace the bundle after a refused in-place merge.
            }
          } catch(error) {
            out.failed.push({key,error:error.code||'ASSISTANT_VIDEO_SYNC_UNSAFE'});
            continue; // An unsafe/raced media-only merge must not fall through to replace.
          }
        }
      }
      try {
        // P2 §6.6 — server NEWER → mode:'replace': удаление старой версии АТОМАРНО с вставкой
        // внутри sp_text (сбой импорта откатывает — старый текст цел; раньше deleteText шёл ДО
        // импорта и сбой глотался = локальная потеря) + снапшот в lww_replace_backups + чистка
        // occurrences; закладки/occurrences восстанавливаются из самого slim-бандла.
        var imp = await ldb.importBundle(installPayload, {
          mode: loc ? "replace" : "skip",
          ...(opts.downloadOnly ? { reconcileCanon: false } : {}),
          expectedVersion: loc ? { id: loc.id, updated_at: loc.updated_at } : null,
        });
        if (imp?.conflicts > 0) out.failed.push({ key, error: 'ARTIFACT_LOCAL_VERSION_CHANGED' });
        else if (imp && imp.imported >= 1) { if (loc) out.updated++; else out.downloaded++; seenSynchronized(key, srvUpdated); }
        else if (presentAsCorpus && imp?.skipped >= 1 && !imp.errors?.length) {
          reconciled[key] = srvUpdated; reconciledDirty = true; seenSynchronized(key, srvUpdated);
        } else if (imp?.skipped >= 1 && !imp.errors?.length) {
          // Another tab can win the import while this request is in flight.
          const current = (await ldb.listOwnTextsForSync()).find(row => row.text_key === key);
          if (current && (opts.downloadOnly || Date.parse(current.updated_at) >= Date.parse(srvUpdated)))
            seenSynchronized(key, srvUpdated);
          else out.failed.push({ key, error: 'ARTIFACT_RECONCILIATION_PENDING' });
        } else out.failed.push({ key, error: 'ARTIFACT_LOCAL_IMPORT_FAILED' });
      } catch (e3) {
        out.failed.push({ key, error: e3?.code || 'ARTIFACT_LOCAL_IMPORT_FAILED' });
        if (isPoisonedDatabase(e3?.code)) { out.error = e3.code; break; }
      }
    }
    if (isPoisonedDatabase(out.error) || out.error === "ARTIFACT_ACCOUNT_CHANGED") return { ...out, ok: false };
    try { if (!opts.downloadOnly) await syncPersonalCatalog(ldb, session, out); }
    catch (e) { out.failed.push({error:'CATALOG_SYNC_FAILED',detail:String(e && e.message || e)}); }
    try { if (!opts.downloadOnly && !out.retryAfterMs && out.error !== 'ARTIFACT_DOWNLOAD_RATE_LIMITED') await repairOpenAssistantLayer(ldb, local, server, session.user?.id); }
    catch (e) { out.failed.push({ error: 'ASSISTANT_LAYER_SYNC', detail: String(e && e.message || e) }); }
    if (reconciledDirty) {
      try {
        var keep = {};
        server.forEach(function (_v, k) { if (reconciled[k]) keep[k] = reconciled[k]; });
        await ldb.setSyncState(DOWN_RECONCILED, JSON.stringify(keep));
      } catch (_) {}
    }
    if (out.coverage.pending && !out.failed.length) out.failed.push({ error: "ARTIFACT_RECONCILIATION_PENDING" });
    if (out.failed.length) out.ok = false;
    if (out.error === 'ARTIFACT_DOWNLOAD_RATE_LIMITED') return out;
    // state_bundle — ПОСЛЕ текстов (§1.3: якоря state-occurrences резолвятся по text_key
    // уже-импортированных текстов). forceDown после LWW-replace: replace снёс occurrences
    // канонических заметок этого текста — state re-apply их возвращает (merge идемпотентен).
    if (!opts.downloadOnly && slim) {
      try {
        out.state = await _syncState(ldb, serverState, { manual: !opts.auto, forceDown: out.updated > 0 });
        if (out.state && out.state.nearCap) out.nearCap++;
      } catch (e2) {
        out.state = { ok: false, error: String(e2 && e2.message || e2) };
      }
    }
    return out;
  }

  // state-синк (§6.2): change-signal вместо слепого ts (occurrence-only действия и удаления
  // видимы); DOWN при ЛЮБОМ изменении серверного ts относительно запомненного (ловит
  // равный-ts-новый-контент); merge-back публикует union СТРОГО новее серверного ts —
  // replace_equal здесь НЕ используется (критика F1-2: равный ts не идентифицирует контент).
  async function _syncState(ldb, serverState, o) {
    var st = { ok: true, action: "none" };
    var lastServerTs = (await ldb.getSyncState("state_server_ts")) || "";
    var lastSig = (await ldb.getSyncState("state_up_sig")) || "";
    var lastUpAt = Number(await ldb.getSyncState("state_up_at")) || 0;
    var sig = await ldb.stateChangeSignal();
    var needDown = !!serverState && String(serverState.updated_at || "") !== lastServerTs;
    if (o.forceDown && serverState) needDown = true;
    var localChanged = sig.signal !== lastSig;
    // P2: сервер потерял state (revoke→purge→re-grant) — сигнал не менялся, но перезалить надо
    var serverLost = !serverState && !!lastServerTs;
    if (serverLost) { localChanged = true; lastUpAt = 0; }
    if (!needDown && !localChanged) return st;
    if (!needDown && localChanged && !o.manual && Date.now() - lastUpAt < STATE_UP_MIN_MS) {
      st.action = "deferred";   // авто-троттлинг: правки заметок не молотят 5-МБ PUT каждые 90 с
      return st;
    }
    var _finish = async function (serverTs, exp2) {
      await ldb.setSyncState("state_server_ts", String(serverTs));
      await ldb.setSyncState("state_up_sig", exp2 && exp2.signal ? exp2.signal : (await ldb.stateChangeSignal()).signal);
      await ldb.setSyncState("state_up_at", String(Date.now()));
    };
    if (needDown) {
      var got = await jfetch("GET", "/api/learner/artifacts/get?kind=" + STATE_KIND + "&key=" + encodeURIComponent(STATE_KEY) + "&enc=gzip");
      if (got.status !== 200 || !got.json || !got.json.ok) {
        st.ok = false; st.error = (got.json && got.json.error) || ("STATE_GET_HTTP_" + got.status);
        return st;
      }
      var srvPayload = await unpackState(got.json.payload);
      st.merged = await ldb.importStateBundle(srvPayload);
      var expAfter = await ldb.exportStateBundle();
      var serverCanon = JSON.stringify((srvPayload && srvPayload.state) || null);
      if (JSON.stringify(expAfter.state) === serverCanon) {
        await _finish(serverState.updated_at, expAfter);
        st.action = "downloaded";
        return st;
      }
      // union отличается → merge-back строго-новее серверного (другие устройства детектируют)
      var srvTsMs = Date.parse(serverState.updated_at) || 0;
      var upTs = (expAfter.updated_at && Date.parse(expAfter.updated_at) > srvTsMs)
        ? expAfter.updated_at
        : new Date(srvTsMs + 1).toISOString();
      var putM = await jfetch("POST", "/api/learner/artifacts/put", {
        kind: STATE_KIND, artifact_key: STATE_KEY, updated_at: upTs, payload: await packState(expAfter),
      });
      if (putM.status === 200 && putM.json && putM.json.stored) {
        if (putM.json.warn === "NEAR_CAP") st.nearCap = true;
        await _finish(upTs, expAfter);
        st.action = "merged";
      } else if (reviewReadOnly(putM)) {
        st.action = "read-only";
      } else if (putM.status === 200) {
        // OLDER_OR_EQUAL: сервер успел уйти вперёд (гонка второго устройства) — честно
        // отложить до следующего цикла (state_server_ts не обновляем → DOWN повторится).
        st.action = "conflict-deferred";
      } else {
        st.ok = false; st.error = (putM.json && putM.json.error) || ("STATE_PUT_HTTP_" + putM.status);
      }
      return st;
    }
    // локальные изменения без серверных: обычный UP
    var exp = await ldb.exportStateBundle();
    if (!exp.updated_at) { st.action = "empty"; return st; }
    var put2 = await jfetch("POST", "/api/learner/artifacts/put", {
      kind: STATE_KIND, artifact_key: STATE_KEY, updated_at: exp.updated_at, payload: await packState(exp),
    });
    if (put2.status === 200 && put2.json && put2.json.stored) {
      if (put2.json.warn === "NEAR_CAP") st.nearCap = true;
      await _finish(exp.updated_at, exp);
      st.action = "uploaded";
    } else if (reviewReadOnly(put2)) {
      st.action = "read-only";
    } else if (put2.status === 200) {
      // OLDER_OR_EQUAL: сервер держит равный/новее ts, о котором мы не знали (lastServerTs
      // стейл) — сбросить память серверного ts, следующий цикл сделает DOWN+merge.
      await ldb.setSyncState("state_server_ts", "");
      st.action = "conflict-deferred";
    } else {
      st.ok = false; st.error = (put2.json && put2.json.error) || ("STATE_PUT_HTTP_" + put2.status);
    }
    return st;
  }

  // ── full cycle + reconciliation ──────────────────────────────────────────
  async function syncReviewTransport(ldb, opts) {
    try {
      if (!(await ldb.getSyncState(CUTOVER_OK)) && typeof ldb.backfillMarkRows === "function")
        await ldb.backfillMarkRows();
    } catch (_) {}
    let up;
    try { up = await syncUp(ldb); }
    catch (e) { return syncIssue("review_upload", "SYNC_REVIEW_UPLOAD_FAILED", e); }
    if (!up.ok) return { stage: "review_upload", ...up };
    let down;
    try { down = await syncDown(ldb, opts); }
    catch (e) { return syncIssue("review_download", "SYNC_REVIEW_DOWNLOAD_FAILED", e); }
    if (!down.ok) return { stage: "review_download", ...down, up: up.totals };
    let healed = false, localN = null, serverN = null;
    try {
      localN = await ldb.countReviewLog();
      const c = await jfetch("GET", "/api/learner/counts");
      serverN = c.json && c.json.ok ? Number(c.json.review_log) : null;
      if (serverN != null && serverN !== localN && !opts.noHeal) {
        // A bounded re-verify of the event log only: never re-download artifacts
        // or enter the projection stage twice from this reconciliation.
        for (const k of [UP_CURSOR, CUTOVER_OK, DOWN_CURSOR]) {
          if (await ldb.setSyncState(k, "") === false)
            return syncIssue("review_cursor", "SYNC_CURSOR_WRITE_FAILED", ldb.getDbError?.());
        }
        const again = await syncReviewTransport(ldb, { ...opts, noHeal: true });
        if (!again.ok) return again;
        healed = true;
        up = { ok: true, totals: again.up };
        down.pulled += again.down.pulled || 0;
        down.lwwApplied += again.down.lwwApplied || 0;
        localN = again.counts.local; serverN = again.counts.cloud;
      }
    } catch (_) {}
    return { ok: true, healed, up: up.totals, down: { pulled: down.pulled, lwwApplied: down.lwwApplied || 0 },
      counts: { local: localN, cloud: serverN } };
  }

  async function syncReviewProjections(ldb) {
    let stage = "projection_marker";
    try {
      if (String(await ldb.getSyncState(PROJECTION_HEAL_KEY) || "") !== PROJECTION_HEAL_VERSION) {
        const result = await healLocalProjections(ldb);
        if (!result.ok) return result;
        if (await ldb.setSyncState(PROJECTION_HEAL_KEY, PROJECTION_HEAL_VERSION) === false)
          return syncIssue(stage, "PROJECTION_HEAL_FAILED", ldb.getDbError?.());
      }
      stage = "projection_annul";
      const FCv = typeof self !== "undefined" ? self.FsrsCore : null;
      if (FCv && typeof ldb.dbQuery === "function" && typeof ldb.recomputeSrsFromLog === "function" &&
          String(await ldb.getSyncState("annul_engine_v") || "") !== String(FCv.ENGINE_VERSION)) {
        const rows = await ldb.dbQuery("SELECT DISTINCT item_key FROM review_log WHERE kind = 'annul'", []);
        const keys = Array.from(new Set((rows || []).map(row => String(row.item_key || "")).filter(Boolean)));
        if (keys.length) await ldb.recomputeSrsFromLog(keys, { strict: true });
        if (await ldb.setSyncState("annul_engine_v", String(FCv.ENGINE_VERSION)) === false)
          return syncIssue(stage, "PROJECTION_HEAL_FAILED", ldb.getDbError?.());
      }
      return { ok: true };
    } catch (e) { return syncIssue(stage, "PROJECTION_HEAL_FAILED", e); }
  }

  const recoveryFlights = new WeakMap();
  async function waitForRecovery(ldb) {
    let run = recoveryFlights.get(ldb);
    if (!run) {
      run = Promise.resolve().then(() => ldb.recoverLocalDB())
        .then(() => ({ ok: true }), e => syncIssue("database_recovery", "SYNC_LOCAL_RECOVERY_FAILED", e))
        .finally(() => { if (recoveryFlights.get(ldb) === run) recoveryFlights.delete(ldb); });
      recoveryFlights.set(ldb, run);
    }
    let timer;
    try {
      return await Promise.race([run, new Promise(resolve => {
        timer = setTimeout(() => resolve(syncIssue("database_recovery", "SYNC_LOCAL_RECOVERY_PENDING")), 12000);
        timer?.unref?.();
      })]);
    } finally { clearTimeout(timer); }
  }

  async function fullSync(ldb, opts = {}) {
    const session = await me();
    if (!session) return { ok: false, error: "UNAUTHENTICATED" };
    let recoveryAttempted = false;
    async function recoverIfPoisoned(problem) {
      const workerCode = ldb.getDbError?.()?.code;
      const cause = problem?.cause || workerCode;
      // The page-cache quarantine intentionally rejects stale transaction
      // continuations with the same code, but does not mark the worker poisoned.
      // Only a recorded worker-origin failure may trigger a background close.
      const workerPoisoned = isPoisonedDatabase(cause) && isPoisonedDatabase(workerCode);
      if ((!recoveryFlights.has(ldb) && !workerPoisoned) ||
          recoveryAttempted || typeof ldb.recoverLocalDB !== "function") return null;
      recoveryAttempted = true;
      try {
        // recoverLocalDB awaits the worker's physical-close acknowledgement.
        // Do not force-reset storage or release its Web Lock from this layer.
        return await waitForRecovery(ldb);
      } catch (e) { return syncIssue("database_recovery", "SYNC_LOCAL_RECOVERY_FAILED", e); }
    }
    syncProgress(opts.onProgress, { stage: "review_start" });
    let recovery = await recoverIfPoisoned();
    let memory = recovery?.ok === false ? recovery : await syncReviewTransport(ldb, opts);
    if (!memory.ok && memory.status !== 401) {
      recovery = (await recoverIfPoisoned(memory)) || recovery;
    }
    let artifacts = null;
    if (memory.status !== 401 && recovery?.ok !== false) {
      let sameAccount = true;
      if (!memory.ok) {
        try {
          const active = await jfetch("GET", "/api/auth/me", undefined, { cache: "no-store" });
          sameAccount = active.status === 200 && active.json?.ok && String(active.json.user?.id || "") === String(session.user?.id || "");
        }
        catch (_) { sameAccount = false; }
      }
      if (sameAccount) {
        try { artifacts = await syncArtifacts(ldb, session, { auto: !!opts.auto, downloadOnly: !memory.ok, onProgress: opts.onProgress }); }
        catch (e) { artifacts = syncIssue("artifacts", "ARTIFACT_SYNC_FAILED", e); }
      } else artifacts = syncIssue("artifacts", "ARTIFACT_ACCOUNT_CHANGED");
    }
    // Independent data lane: the one-time projection rebuild is intentionally
    // after the library phase. A failed rebuild still stays pending next sync.
    if (isPoisonedDatabase(artifacts?.error)) recovery = (await recoverIfPoisoned({ cause: artifacts.error })) || recovery;
    if (memory.ok && recovery?.ok !== false) syncProgress(opts.onProgress, { stage: "projection" });
    let projection = memory.ok && recovery?.ok !== false ? await syncReviewProjections(ldb) : null;
    if (projection?.ok === false) {
      const repaired = await recoverIfPoisoned(projection);
      if (repaired) recovery = repaired;
      if (repaired?.ok) projection = await syncReviewProjections(ldb);
    }
    const issue = recovery?.ok === false ? recovery : (!memory.ok ? memory : projection?.ok === false ? projection : null);
    const artifactFailed = artifacts?.ok === false || artifacts?.state?.ok === false;
    if (!issue && !artifactFailed) {
      try { await ldb.setSyncState(LAST_SYNC, new Date().toISOString()); } catch (_) {}
    }
    if (typeof window !== "undefined" && window.dispatchEvent && (!issue || artifacts?.downloaded || artifacts?.updated || artifacts?.mediaUpdated)) {
      try { window.dispatchEvent(new CustomEvent("lp:cloud-synced")); } catch (_) {}
    }
    return { ...memory, ...(issue || {}), ok: !issue, partial: !!issue || artifactFailed,
      artifacts, projection, recovery, user: session.user };
  }
  // Permanent reconciliation (§4.3): after a full two-way sync the local log and the server log
  // are the SAME SET — compare counts; on mismatch re-verify-upload from 0 + full re-download.
  async function reconcile(ldb) {
    var counts = await jfetch("GET", "/api/learner/counts");
    if (counts.status !== 200 || !counts.json || !counts.json.ok) return { ok: false, error: "COUNTS_FAILED" };
    var localCount = await ldb.countReviewLog();
    if (Number(counts.json.review_log) === localCount) return { ok: true, equal: true, count: localCount };
    await ldb.setSyncState(UP_CURSOR, "");               // retry any row the old cursor skipped/rejected
    await ldb.setSyncState(CUTOVER_OK, "");            // force a fresh full-scan verify
    await ldb.setSyncState(DOWN_CURSOR, "");           // full re-download
    var again = await fullSync(ldb);
    if (!again.ok) return again;
    var counts2 = await jfetch("GET", "/api/learner/counts");
    var local2 = await ldb.countReviewLog();
    return { ok: true, equal: Number(counts2.json && counts2.json.review_log) === local2, count: local2 };
  }

  return {
    me: me, login: login, logout: logout, jfetch: jfetch, providers: providers,
    syncUp: syncUp, syncDown: syncDown, fullSync: fullSync, reconcile: reconcile,
    healLocalProjections: healLocalProjections,
    syncArtifacts: syncArtifacts, fetchAssistantMaterial: fetchAssistantMaterial,
    syncCatalogOnly: async function(ldb,session) {
      const out = {failed:[]};
      const grant = session?.consents?.cloud_texts;
      if (grant?.granted && String(grant.version || '')===CLOUD_TEXTS_CONSENT_VERSION)
        await syncPersonalCatalog(ldb,session,out);
      return out;
    },
    stripMeta: stripMeta,
    CONTENT_META_KEYS: CONTENT_META_KEYS, INGEST_KEY_VERSION: INGEST_KEY_VERSION,
    PROJECTION_HEAL_KEY: PROJECTION_HEAL_KEY, PROJECTION_HEAL_VERSION: PROJECTION_HEAL_VERSION,
    CLOUD_TEXTS_CONSENT_VERSION: CLOUD_TEXTS_CONSENT_VERSION,
    STATE_ENVELOPE_FORMAT: STATE_ENVELOPE_FORMAT, packState: packState, unpackState: unpackState,
    KEYS: { UP_CURSOR: UP_CURSOR, DOWN_CURSOR: DOWN_CURSOR, CUTOVER_OK: CUTOVER_OK, LAST_SYNC: LAST_SYNC },
  };
});
