#!/usr/bin/env node
"use strict";

// R0 (UI release program 2026-09-25): does a new release reach tabs that already run the app?
// A local server serves release N. A rewriting proxy in front of it can switch to "release N+1"
// (the same files with the version string bumped in sw.js, /api/client-config and the HTML shells)
// or to a "mixed" rolling-deploy state (new sw.js, old client-config), where the new worker's
// install must fail closed. Scenarios mirror what an installed user meets after a deploy.

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const { spawn, spawnSync } = require("node:child_process");
const { chromium, webkit, devices } = require("playwright");
// --webkit: the engine of every browser on an iPhone.
const WEBKIT = process.argv.includes("--webkit");
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer } = require("../smoke-server-env");

const ROOT = path.resolve(__dirname, "..", "..");
let SERVER_PORT = 0, PROXY_PORT = 0, BASE = 'http://127.0.0.1';
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function bounded(promise, timeoutMs, code) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(code)), timeoutMs);
  })]).finally(() => clearTimeout(timer));
}
const CURRENT = (fs.readFileSync(path.join(ROOT, "public", "sw.js"), "utf8").match(/CACHE_VERSION = "v([^"]+)"/) || [])[1];
if (!CURRENT) throw new Error("CACHE_VERSION not found in public/sw.js");
const NEXT = CURRENT.replace(/(\d+)$/, (n) => String(Number(n) + 1));
const only = (process.argv.find((a) => a.startsWith("--only=")) || "").slice(7).split(",").filter(Boolean);
const caseIds = new Set(["A", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", ...["A", "E", "F", "I", "J"].flatMap(prefix => ["studio", "room", "mediatheque"].map(surface => prefix + ":" + surface))]);
if (only.some(id => !caseIds.has(id))) throw new Error("SW_SMOKE_UNKNOWN_CASE");

let phase = "N"; // "N" | "N+1" | "mixed"
let holdInstall = false; // K: the new worker's install check still sees release N (it fails closed)
const isShell = (pathname) => pathname === "/" || pathname.endsWith(".html");
function rewriteTarget(pathname) {
  if (isShell(pathname) || pathname === "/api/client-config") return true; // shells carry the marker; config carries their hashes
  if (phase === "N") return false;
  if (pathname === "/sw.js") return true;
  if (phase === "mixed") return false;
  return pathname === "/api/client-config" || pathname === "/" || pathname.endsWith(".html");
}

// What this phase serves for a rewritten path. Shells always carry a test-only marker saying which
// release's HTML bytes the document got.
function transform(pathname, text, search = "") {
  if (holdInstall && pathname === "/api/client-config" && search.includes("sw_install=")) return text;
  if (phase === "N+1" || (phase === "mixed" && pathname === "/sw.js")) text = text.split(CURRENT).join(NEXT);
  if (isShell(pathname)) text = text.replace(/<head>/i, `<head><meta name="lp-test-release" content="${phase === "N+1" ? NEXT : CURRENT}">`);
  return text;
}

// A real deploy publishes integrity for the bytes it serves. The proxy changes shell bytes, so it
// recomputes those hashes the same way (sha256 of the served body) — otherwise every install fails.
async function withIntegrity(jsonText) {
  const json = JSON.parse(jsonText);
  if (!json.shellIntegrity) return jsonText;
  const signal = AbortSignal.timeout(30000);
  for (const key of Object.keys(json.shellIntegrity)) {
    const pathname = new URL(key, BASE).pathname;
    if (!rewriteTarget(pathname) || pathname === "/api/client-config") continue;
    const raw = await (await fetch(`http://127.0.0.1:${SERVER_PORT}${key}`, { signal, headers: { "accept-encoding": "identity" } })).text();
    json.shellIntegrity[key] = require("node:crypto").createHash("sha256").update(Buffer.from(transform(pathname, raw), "utf8")).digest("hex");
  }
  return JSON.stringify(json);
}

function startServer() {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-sw-server-"));
  const child = spawn(process.execPath, ["-e", SMOKE_SERVER_BOOTSTRAP], {
    cwd: ROOT, env: smokeServerEnv(dataDir, SERVER_PORT), stdio: ["ignore", "pipe", "pipe", "ipc"], windowsHide: true,
  });
  const logs = [];
  child.stdout.on("data", (c) => logs.push(String(c)));
  child.stderr.on("data", (c) => logs.push(String(c)));
  return { child, logs };
}

function startProxy() {
  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url, BASE).pathname;
    const rewrite = rewriteTarget(pathname);
    const headers = { ...req.headers, host: `127.0.0.1:${SERVER_PORT}` };
    if (rewrite) {
      // A rewritten body must be fetched in full: a 304 from upstream would hide the new bytes.
      headers["accept-encoding"] = "identity";
      delete headers["if-none-match"]; delete headers["if-modified-since"];
    }
    const upstream = http.request({ host: "127.0.0.1", port: SERVER_PORT, method: req.method, path: req.url, headers }, (up) => {
      if (!rewrite) { res.writeHead(up.statusCode, up.headers); up.pipe(res); return; }
      const chunks = [];
      up.on("data", (c) => chunks.push(c));
      up.on("end", async () => {
        try {
          let text = transform(pathname, Buffer.concat(chunks).toString("utf8"), new URL(req.url, BASE).search);
          if (pathname === "/api/client-config" && up.statusCode === 200) text = await withIntegrity(text);
          const body = Buffer.from(text, "utf8");
          const out = { ...up.headers, "content-length": String(body.length) };
          delete out["content-encoding"]; delete out.etag; delete out["last-modified"];
          res.writeHead(up.statusCode, out);
          res.end(body);
        } catch (_) {
          if (!res.headersSent) res.writeHead(502, { "cache-control": "no-store" });
          res.end("SW_SMOKE_PROXY_INTEGRITY_FAILED");
        }
      });
    });
    upstream.setTimeout(30000, () => upstream.destroy(new Error("SW_SMOKE_PROXY_TIMEOUT")));
    upstream.on("error", () => { if (!res.headersSent) res.writeHead(502); res.end(); });
    req.pipe(upstream);
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, "127.0.0.1", () => {
      PROXY_PORT = server.address().port; BASE = `http://127.0.0.1:${PROXY_PORT}`;
      resolve(server);
    });
  });
}

async function stopServer(child) {
  if (!child || child.killed) return;
  child.kill("SIGTERM");
  const exited = await new Promise((resolve) => { const t = setTimeout(() => resolve(false), 5000); child.once("exit", () => { clearTimeout(t); resolve(true); }); });
  if (!exited && process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
}

async function waitForServer(url, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if ((await fetch(url, { signal: AbortSignal.timeout(1500) })).ok) return true; } catch (_) {}
    await sleep(250);
  }
  return false;
}

// Each surface: where it lives, how its shell reports its version, how its update control looks.
const SURFACES = {
  studio: {
    url: "/",
    toast: "#v3PwaUpdateToast",
    click: async (page) => page.locator("#v3PwaUpdateToast button").first().click(),
  },
  room: {
    url: "/library.html",
    toast: ".room-update-toast",
    click: async (page) => page.locator(".room-update-toast .ru-upd").click(),
  },
  mediatheque: {
    url: "/mediatheque.html",
    toast: "[data-action='update-app']",
    click: async (page) => page.locator("[data-action='update-app']").first().click(),
  },
};

async function preDismiss(page) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem("phase6FirstOpenSeen", "decline");
      localStorage.setItem("v3.byokOnboardingDismissed", "1");
      localStorage.setItem("onboardingSeen_v1", "1");
    } catch (_) {}
  });
}

async function swState(page) {
  return bounded(page.evaluate(async () => {
    const reg = await navigator.serviceWorker.getRegistration("/");
    const s = (w) => (w ? w.state : null);
    return { controller: !!navigator.serviceWorker.controller, active: s(reg && reg.active), waiting: s(reg && reg.waiting), installing: s(reg && reg.installing) };
  }), 10000, "SW_SMOKE_STATE_TIMEOUT");
}

async function readVersion(page) {
  return bounded(page.evaluate(() => (document.querySelector('meta[name="lp-test-release"]') || {}).content || ""), 10000, "SW_SMOKE_VERSION_TIMEOUT").catch(() => "");
}

async function waitFor(fn, timeoutMs, stepMs = 250) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try { if (await bounded(Promise.resolve().then(fn), Math.min(5000, Math.max(1, timeoutMs - (Date.now() - started))), "SW_SMOKE_POLL_TIMEOUT")) return true; } catch (_) {}
    await sleep(stepMs);
  }
  return false;
}

async function freshContext(name) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `lp-sw-${name}-`));
  // Service workers do not register in a persistent WebKit context of this Playwright.
  const ctx = WEBKIT ? await (await webkit.launch({ timeout: 45000 })).newContext({ ...devices["iPhone 14"] })
    : await chromium.launchPersistentContext(dir, { viewport: { width: 1280, height: 800 }, timeout: 45000 });
  const page = ctx.pages()[0] || await ctx.newPage();
  page.setDefaultTimeout(15000);
  page.setDefaultNavigationTimeout(30000);
  const diagnostics = { pageErrors: [], failedScripts: [], workerErrors: [] };
  const keep = (entries, value) => { if (entries.length < 12) entries.push(value); };
  page.on("pageerror", error => keep(diagnostics.pageErrors, String(error).slice(0, 240)));
  page.on("response", response => {
    if (response.status() >= 400 && response.request().resourceType() === "script") {
      keep(diagnostics.failedScripts, { path: new URL(response.url()).pathname, status: response.status() });
    }
  });
  if (!WEBKIT) {
    const cdp = await ctx.newCDPSession(page);
    cdp.on("ServiceWorker.workerErrorReported", event => {
      const error = event.errorMessage || {};
      let source = "";
      try { source = new URL(error.sourceURL).pathname; } catch (_) {}
      keep(diagnostics.workerErrors, { message: String(error.errorMessage || "").slice(0, 240), source, line: error.lineNumber });
    });
    await bounded(cdp.send("ServiceWorker.enable"), 10000, "SW_SMOKE_CDP_TIMEOUT");
  }
  page.__swSetupDiagnostics = () => diagnostics;
  await preDismiss(page);
  if (process.env.SW_SMOKE_DEBUG) {
    page.on("console", (m) => { if (m.type() === "error" || m.type() === "warning") console.log("  [console]", m.type(), m.text().slice(0, 180)); });
    page.on("pageerror", (e) => console.log("  [pageerror]", String(e).slice(0, 180)));
    ctx.on("serviceworker", (w) => console.log("  [sw]", w.url()));
    page.on("requestfailed", (r) => console.log("  [reqfail]", r.url().slice(0, 120), r.failure() && r.failure().errorText));
    const open = new Map();
    page.on("request", (r) => open.set(r, Date.now()));
    page.on("requestfinished", (r) => open.delete(r));
    page.on("requestfailed", (r) => open.delete(r));
    page.__openRequests = () => [...open.entries()].map(([r, t]) => [r.method(), r.url().slice(-70), Math.round((Date.now() - t) / 1000) + "s"]);
  }
  return { ctx, page };
}

async function installN(page, surface, firstVisit = false) {
  phase = "N";
  await page.goto(BASE + SURFACES[surface].url);
  if (firstVisit) {
    // O-016: the tab loaded uncontrolled and is claimed mid-session; no reload before the release.
    const controlled = await waitFor(async () => (await swState(page)).controller, 45000, 500);
    await page.waitForTimeout(1500);
    const version = await readVersion(page);
    return { controlled: controlled && version === CURRENT, firstVisit: true, version };
  }
  // The Studio registers its worker on window "load"; never reload before that, just wait.
  const firstControlled = await waitFor(async () => (await swState(page)).controller, 45000, 500);
  // An installed user's tab starts controlled. Reload once so the shell under test boots under
  // release N's worker (the first-visit claim race is a different case, see OBSERVATIONS_LOG).
  await page.reload();
  await waitFor(async () => (await swState(page)).controller, 20000, 500);
  await page.waitForTimeout(1500);
  const state = await swState(page);
  const version = await readVersion(page);
  const controlled = state.controller && version === CURRENT;
  return { controlled, firstControlled, version,
    ...(!controlled ? { sw: state, diagnostics: page.__swSetupDiagnostics() } : {}) };
}

async function deployNext(page) {
  phase = "N+1";
  await bounded(page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration("/"); if (reg) await reg.update().catch(() => {}); }), 20000, "SW_SMOKE_UPDATE_TIMEOUT");
}

// Known, tracked gaps: reported loudly, but they do not fail the gate. Each entry names its log.
const KNOWN = {};
const results = [];
function record(name, ok, detail) {
  // O-015 covers only a genuinely installed/waiting release surviving plain reload.
  // A failed initial install or a broken page is never absorbed by that exception.
  const known = !ok && detail.start?.controlled && detail.waiting && detail.after === CURRENT ? KNOWN[name] : null;
  results.push({ name, ok: ok || !!known, known });
  console.log(`${ok ? "PASS" : known ? "KNOWN" : "FAIL"} ${name} ${JSON.stringify(detail)}${known ? " — " + known : ""}`);
}

async function scenarioToastUpdate(surface, staleController = false, firstVisit = false) {
  const { ctx, page } = await freshContext(surface);
  try {
    const start = await installN(page, surface, firstVisit);
    await deployNext(page);
    if (process.env.SW_SMOKE_TRACE) for (let i = 0; i < 6; i++) { await page.waitForTimeout(3000); console.log("  [state]", JSON.stringify(await swState(page))); }
    const toast = await waitFor(async () => (await page.locator(SURFACES[surface].toast).count()) > 0, 30000);
    let after = "";
    if (toast) {
      if (staleController) await page.evaluate(() => {
        const send = ServiceWorker.prototype.postMessage; let injected = false;
        ServiceWorker.prototype.postMessage = function (message, ...args) {
          if (message?.type === 'SKIP_WAITING' && !injected) {
            injected = true;
            setTimeout(() => send.call(this, message, ...args), 1000);
            navigator.serviceWorker.dispatchEvent(new Event('controllerchange'));
            return;
          }
          return send.call(this, message, ...args);
        };
      });
      if (process.env.SW_SMOKE_DEBUG) console.log("  [before-click]", JSON.stringify(await page.evaluate(() => ({ dialogOpen: !!(document.getElementById("ml-dialog") || {}).open, buttons: document.querySelectorAll("[data-action='update-app']").length }))));
      const nav = page.waitForNavigation({ timeout: Number(process.env.SW_SMOKE_NAV_MS || 20000) }).catch(() => null);
      await SURFACES[surface].click(page);
      await nav;
      await page.waitForTimeout(1500);
      if (process.env.SW_SMOKE_DEBUG) console.log("  [after-click]", JSON.stringify(await page.evaluate(() => ({ href: location.href.slice(0, 90), navType: (performance.getEntriesByType("navigation")[0] || {}).type, marker: (document.querySelector('meta[name="lp-test-release"]') || {}).content, status: (document.getElementById("ml-status") || {}).textContent || "", buttons: document.querySelectorAll("[data-action='update-app']").length }))));
      after = await readVersion(page);
    }
    record(staleController ? 'H:room stale controller notification before activation' : `${firstVisit ? 'I' : 'A'}:${surface} ${firstVisit ? 'first visit, ' : ''}toast → one click → N+1`, start.controlled && toast && after === NEXT, { start, toast, after, sw: await swState(page), ...(!toast ? { diagnostics: page.__swSetupDiagnostics() } : {}) });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}

async function scenarioReturnAfterAbsence() {
  const { ctx, page } = await freshContext("absence");
  try {
    const start = await installN(page, "room");
    await page.close();
    phase = "N+1";
    const again = await ctx.newPage();
    await again.goto(BASE + SURFACES.room.url);
    const first = await readVersion(again);
    const toast = await waitFor(async () => (await again.locator(SURFACES.room.toast).count()) > 0, 15000);
    record("D:return after absence → toast within 15s", start.controlled && toast, { start, first, toast, sw: await swState(again) });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}

// O-001: the rolling deploy serves the new sw.js before client-config converges; the worker's
// install fails closed. After the deploy converges, does the tab ever reach N+1?
async function scenarioRollingDeploy(surface) {
  const { ctx, page } = await freshContext("rolling-" + surface);
  try {
    const start = await installN(page, surface);
    phase = "mixed";
    await bounded(page.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration("/"); if (reg) await reg.update().catch(() => {}); }), 20000, "SW_SMOKE_UPDATE_TIMEOUT");
    await page.waitForTimeout(12000); // install retries 6 × 1.5 s, then fails
    const failed = await swState(page);
    phase = "N+1";
    const seen = [];
    for (let i = 0; i < 2; i++) {
      await page.reload();
      await page.waitForTimeout(4000);
      seen.push(await readVersion(page));
    }
    const toast = await waitFor(async () => (await page.locator(SURFACES[surface].toast).count()) > 0, 20000);
    let after = "";
    if (toast) {
      const nav = page.waitForNavigation({ timeout: Number(process.env.SW_SMOKE_NAV_MS || 20000) }).catch(() => null);
      await SURFACES[surface].click(page);
      await nav;
      await page.waitForTimeout(2000);
      after = await readVersion(page);
    }
    record(`E:${surface} rolling deploy → reaches N+1`, start.controlled && (seen.includes(NEXT) || after === NEXT), { start, afterFailedInstall: failed, reloads: seen, toast, after, sw: await swState(page) });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}


// J (O-122): the user returns after a deploy. The old worker serves the old shell, the page sees
// the server's new version and offers Update before the new worker has finished installing. One
// press must bring N+1, and no second offer may follow.
async function scenarioReturnClickOnce(surface) {
  const { ctx, page } = await freshContext("return-once-" + surface);
  try {
    const start = await installN(page, surface);
    await page.close();
    phase = "N+1";
    const again = await ctx.newPage();
    await again.goto(BASE + SURFACES[surface].url);
    const first = await readVersion(again);
    const toast = await waitFor(async () => (await again.locator(SURFACES[surface].toast).count()) > 0, 20000, 100);
    let after = "", secondToast = false, navigations = 0;
    if (toast) {
      again.on("framenavigated", (f) => { if (f === again.mainFrame()) navigations++; });
      await SURFACES[surface].click(again);
      await waitFor(async () => (await readVersion(again)) === NEXT, 40000, 500);
      await again.waitForTimeout(1500);
      after = await readVersion(again);
      // A second offer would come once the new worker finishes installing in the background.
      secondToast = await waitFor(async () => (await again.locator(SURFACES[surface].toast).count()) > 0, 15000, 250);
    }
    record(`J:${surface} return after deploy → one click → N+1, no second offer`,
      start.controlled && toast && after === NEXT && !secondToast,
      { start, first, toast, after, secondToast, navigations, sw: await swState(again) });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}

// K (O-122 fallback): the press finds no installable worker (its install fails closed), so the Room
// reloads its shell from the network. When the worker installs later, it is applied silently: no
// second offer and no extra reload.
async function scenarioFallbackThenSilent() {
  const { ctx, page } = await freshContext("fallback-room");
  try {
    const start = await installN(page, "room");
    await page.close();
    holdInstall = true; phase = "N+1";
    const again = await ctx.newPage();
    await again.goto(BASE + SURFACES.room.url);
    const toast = await waitFor(async () => (await again.locator(SURFACES.room.toast).count()) > 0, 20000, 100);
    let reloaded = "", after = "", secondToast = false, navigationsAfterInstall = -1;
    if (toast) {
      await SURFACES.room.click(again);
      await waitFor(async () => (await readVersion(again)) === NEXT, 45000, 500);
      reloaded = await readVersion(again);
      await again.waitForTimeout(1500);
      const origin = await again.evaluate(() => performance.timeOrigin);
      holdInstall = false;
      await bounded(again.evaluate(async () => { const reg = await navigator.serviceWorker.getRegistration("/"); if (reg) await reg.update().catch(() => {}); }), 20000, "SW_SMOKE_UPDATE_TIMEOUT");
      await waitFor(async () => { const st = await swState(again); return !st.waiting && !st.installing; }, 30000, 500);
      secondToast = await waitFor(async () => (await again.locator(SURFACES.room.toast).count()) > 0, 8000, 250);
      after = await readVersion(again);
      navigationsAfterInstall = (await again.evaluate(() => performance.timeOrigin)) === origin ? 0 : 1;
    }
    const sw = await swState(again);
    record("K:room fallback network reload → N+1, late worker applied silently",
      start.controlled && toast && reloaded === NEXT && after === NEXT && !secondToast && !sw.waiting && navigationsAfterInstall === 0,
      { start, toast, reloaded, after, secondToast, navigationsAfterInstall, sw });
  } finally { holdInstall = false; await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}

// F: one tab, the new worker is already waiting (installed while the user read), plain reload →
// the reload itself brings N+1 (no toast click). G: two tabs → a plain reload must NOT swap the
// other tab's code; the toast stays the way to update.
async function waitForWaiting(page) { return waitFor(async () => (await swState(page)).waiting === "installed", 30000, 500); }
async function scenarioReloadSoleTab(surface) {
  const { ctx, page } = await freshContext("reload-" + surface);
  try {
    const start = await installN(page, surface);
    await deployNext(page);
    const waiting = await waitForWaiting(page);
    if (process.env.SW_SMOKE_CDP) {
      const cdp = await page.context().newCDPSession(page);
      cdp.on("ServiceWorker.workerVersionUpdated", (e) => console.log("  [cdp]", JSON.stringify(e.versions.map((v) => ({ id: v.versionId, run: v.runningStatus, st: v.status, clients: (v.controlledClients || []).length })))));
      await cdp.send("ServiceWorker.enable");
    }
    if (process.env.SW_SMOKE_DEBUG) console.log("  [open-before-reload]", JSON.stringify(page.__openRequests ? page.__openRequests() : []));
    await page.reload();
    const t0 = Date.now();
    await waitFor(async () => (await readVersion(page)) === NEXT, Number(process.env.SW_SMOKE_F_MS || 20000), 500);
    const after = await readVersion(page);
    if (process.env.SW_SMOKE_DEBUG) console.log("  [open]", JSON.stringify(page.__openRequests ? page.__openRequests() : []));
    if (process.env.SW_SMOKE_DEBUG) console.log("  [F-ms]", Date.now() - t0, JSON.stringify(await page.evaluate(() => performance.getEntriesByType("resource").filter((e) => !e.responseEnd || e.duration > 5000).map((e) => [e.name.slice(-60), Math.round(e.duration)]))));
    record(`F:${surface} one tab: plain reload → N+1`, start.controlled && waiting && after === NEXT, { start, waiting, after, sw: await swState(page) });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}
async function scenarioReloadTwoTabs() {
  const { ctx, page } = await freshContext("two-tabs");
  try {
    const start = await installN(page, "room");
    const other = await ctx.newPage();
    await other.goto(BASE + SURFACES.studio.url);
    const otherControlled = await waitFor(async () => (await swState(other)).controller, 30000, 500);
    await deployNext(page);
    const waiting = await waitForWaiting(page);
    await page.reload();
    await page.waitForTimeout(6000);
    const reloaded = await readVersion(page), untouched = await readVersion(other);
    const toast = await waitFor(async () => (await page.locator(SURFACES.room.toast).count()) > 0, 15000);
    record("G:two tabs: plain reload keeps N, toast offered", start.controlled && otherControlled && waiting && reloaded === CURRENT && untouched === CURRENT && toast, { start, otherControlled, waiting, reloaded, untouched, toast });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}

// L: «О LinguistPro» → «Очистить кэш» after a deploy must bring N+1, and the footer must stop
// speaking of a newer version. M: the same with the Reading Room open in another tab.
async function scenarioClearCache(twoTabs) {
  const { ctx, page } = await freshContext("clear-cache");
  try {
    const start = await installN(page, "studio");
    let other = null;
    if (twoTabs) { other = await ctx.newPage(); await other.goto(BASE + SURFACES.room.url); await waitFor(async () => (await swState(other)).controller, 30000, 500); await page.bringToFront(); }
    phase = "N+1";
    const footer = () => bounded(page.evaluate(() => (document.querySelector(".lp-footer-version") || {}).textContent || ""), 10000, "SW_SMOKE_FOOTER_TIMEOUT").catch(() => "");
    const seen = [];
    await page.reload(); await page.waitForTimeout(2500);
    seen.push({ step: "returned", html: await readVersion(page), footer: await footer() });
    for (let i = 0; i < 2; i++) {
      await page.evaluate(() => window.v3AboutOpen());
      const about = await page.evaluate(() => document.getElementById("v3AboutVersion").textContent);
      const nav = page.waitForNavigation({ timeout: 20000 }).catch(() => null);
      await page.locator("#v3AboutClearCacheBtn").click();
      await nav; await page.waitForTimeout(12000);
      seen.push({ step: "cleared", about, html: await readVersion(page), footer: await footer(), sw: await swState(page) });
    }
    await page.reload(); await page.waitForTimeout(4000);
    seen.push({ step: "reloaded", html: await readVersion(page), footer: await footer(), sw: await swState(page) });
    const first = seen[1], last = seen[seen.length - 1];
    record(`${twoTabs ? "M:clear cache with the Room in another tab" : "L:clear cache"} → N+1`, start.controlled && first.html === NEXT && first.footer.includes(NEXT) && !first.footer.includes("·")
      && last.html === NEXT && last.footer.includes(NEXT) && !last.footer.includes("·") && !last.sw.waiting, { start, seen });
  } finally { await bounded(ctx.close(), 15000, "SW_SMOKE_CONTEXT_CLOSE_TIMEOUT"); }
}

(async () => {
  const { child, logs } = startServer();
  let proxy = null;
  try {
    SERVER_PORT = await waitForSmokeServer(child, 30000);
    if (!(await waitForServer(`http://127.0.0.1:${SERVER_PORT}/healthz`))) throw new Error("server did not start:\n" + logs.join("").slice(-2000));
    proxy = await startProxy();
    console.log(`fixture server=${SERVER_PORT} proxy=${PROXY_PORT} owner=${child.pid}`);
    console.log(`release N=${CURRENT} → N+1=${NEXT}`);
    const run = (id) => !only.length || only.includes(id);
    const runCase = async (id, fn) => {
      try { await fn(); }
      catch (error) { record(`${id} fixture/error`, false, { error: String(error).slice(0, 300) }); }
    };
    for (const surface of ["studio", "room", "mediatheque"]) if (run("A") || run("A:" + surface)) await runCase("A:" + surface, () => scenarioToastUpdate(surface));
    if (run("D")) await runCase("D", scenarioReturnAfterAbsence);
    for (const surface of ["studio", "room", "mediatheque"]) if (run("E") || run("E:" + surface)) await runCase("E:" + surface, () => scenarioRollingDeploy(surface));
    for (const surface of ["studio", "room", "mediatheque"]) if (run("F") || run("F:" + surface)) await runCase("F:" + surface, () => scenarioReloadSoleTab(surface));
    if (run("G")) await runCase("G", scenarioReloadTwoTabs);
    for (const surface of ["studio", "room", "mediatheque"]) if (run("I") || run("I:" + surface)) await runCase("I:" + surface, () => scenarioToastUpdate(surface, false, true));
    if (run("H")) await runCase("H", () => scenarioToastUpdate('room', true));
    for (const surface of ["studio", "room", "mediatheque"]) if (run("J") || run("J:" + surface)) await runCase("J:" + surface, () => scenarioReturnClickOnce(surface));
    if (run("K")) await runCase("K", scenarioFallbackThenSilent);
    if (run("L")) await runCase("L", () => scenarioClearCache(false));
    if (run("M")) await runCase("M", () => scenarioClearCache(true));
  } finally {
    if (proxy) proxy.close();
    await stopServer(child);
  }
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} scenarios passed`);
  process.exit(failed.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
