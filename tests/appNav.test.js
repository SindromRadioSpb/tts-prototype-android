"use strict";

// R6 (UI release program, audit P0-2, P1-2, P2-11): one navigation for the three surfaces —
// Зал · Медиатека · Студия · Повторение — a bottom bar on phones (hidden in an open text, owner
// option 2 of 2026-09-26) and a top strip on desktops. Icons come from the shared sprite.

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8").replace(/\r\n/g, "\n");
const SHELLS = ["public/index.html", "public/library.html", "public/mediatheque.html", "public/news.html", "public/knowledge.html"];

test("the nav module renders the sections with sprite icons and marks the current one", () => {
  const { parseHTML } = require("linkedom");
  const vm = require("node:vm");
  for (const [url, current] of [["/knowledge.html", "knowledge"], ["/library.html", "room"], ["/mediatheque.html", "mediatheque"], ["/news.html", "news"], ["/", "studio"], ["/library.html#review", "review"], ["/dictionary.html", "dictionary"], ["/assistant.html", "assistant"]]) {
    const u = new URL("https://x" + url);
    const { window, document } = parseHTML("<!doctype html><html><body></body></html>");
    const sandbox = { window, document, location: { pathname: u.pathname, hash: u.hash } };
    window.location = sandbox.location;
    vm.runInNewContext(read("public/js/app-nav.js"), sandbox);
    window.LpAppNav.mount();
    const nav = document.querySelector("nav.lp-app-nav");
    assert.ok(nav, "nav mounted");
    const links = [...nav.querySelectorAll("a[data-nav-id]")];
    assert.deepEqual(links.map((a) => a.getAttribute("data-nav-id")), ["room", "knowledge", "mediatheque", "practice", "learn", "news", "studio", "assistant", "review", "dictionary"]);
    assert.deepEqual(links.map((a) => a.getAttribute("href")), ["/library.html", "/knowledge.html", "/mediatheque.html", "/practice.html", "/plan/", "/news.html", "/", "/assistant.html", "/library.html#review", "/dictionary.html"]);
    assert.equal(nav.querySelector('[aria-current="page"]').getAttribute("data-nav-id"), current, url);
    for (const a of links) assert.match(a.innerHTML, /<use href="\/icons\/linguistpro-ui\.svg#lp-/);
    assert.ok(document.body.classList.contains("lp-has-app-nav"));
  }
});

test("every shell loads the nav, and the service worker precaches it", () => {
  const sw = read("public/sw.js");
  for (const shell of SHELLS) {
    const html = read(shell);
    // Its own line right after the real <body> line — never inside an inline script (a comment
    // mentioning "<body>" once caught a naive insertion).
    assert.match(html, /^<body[^>]*>\n<script src="\/js\/app-nav\.js\?v=\d+"><\/script>$/m, shell + ": mounted right after <body>");
    assert.equal((html.match(/app-nav\.js\?v=/g) || []).length, 1, shell + ": loaded once");
    assert.match(html, /<link rel="stylesheet" href="\/css\/app-nav\.css\?v=\d+">/, shell);
  }
  assert.match(sw, /"\/js\/app-nav\.js\?v=\d+",/);
  assert.match(sw, /"\/css\/app-nav\.css\?v=\d+",/);
});

test("phone bar: 56px plus the safe area, 44px targets, hidden in an open text", () => {
  const css = read("public/css/app-nav.css");
  assert.match(css, /@media \(max-width: 599px\)/);
  assert.match(css, /env\(safe-area-inset-bottom/);
  assert.match(css, /min-height: 44px/);
  assert.match(css, /body\.room-reading \.lp-app-nav \{ display: none; \}/);
  assert.match(css, /body\.lp-has-app-nav \.room-mediatheque-entry,/, "the nav replaces the Room entry");
  assert.match(css, /body\.lp-has-app-nav \.ml-crossnav/, "and the Mediatheque cross links");
});

// R7: on a desktop the sticky strip covered every scrollIntoView({ block: "start" }) target
// (the Studio result panel landed at top 0, under a 45px nav).
// 3.11.908: html.lp-b-nav (set by app-nav.js) instead of html:has(> body.lp-has-app-nav) — a :has()
// on <html> was re-checked on every node inserted into a long table.
test("desktop: scroll targets land below the sticky strip", () => {
  const css = read("public/css/app-nav.css");
  assert.match(css, /@media \(min-width: 600px\) \{[\s\S]*?html\.lp-b-nav \{ scroll-padding-top: 56px; \}/);
  const js = read("public/js/app-nav.js");
  assert.ok(js.includes('["lp-b-nav", /(?:^|\\s)lp-has-app-nav(?:\\s|$)/]'), "the class mirrors body.lp-has-app-nav");
});

// R7 verification: on a phone the fixed toasts and the Mediatheque selection bar sat on the bar.
test("phone: toasts and the selection bar clear the navigation bar", () => {
  const css = read("public/css/app-nav.css");
  assert.match(css, /body\.lp-has-app-nav:not\(\.room-reading\) \.room-toast \{ bottom: calc\(72px \+ env\(safe-area-inset-bottom, 0px\)\); \}/);
  assert.match(css, /body\.lp-has-app-nav \.ml-toast \{ inset-block-end: calc\(72px \+ env\(safe-area-inset-bottom, 0px\)\); \}/);
  assert.match(css, /body\.lp-has-app-nav \.ml-bulk\[data-has-selection=true\] \{ bottom: calc\(68px \+ env\(safe-area-inset-bottom, 0px\)\); \}/);
});

test("desktop: the study-mode reader starts below the strip", () => {
  const css = read("public/css/app-nav.css");
  assert.match(css, /@media \(min-width: 600px\) \{[\s\S]*?body\.room-study\.lp-has-app-nav #roomReader \{ top: 45px; \}/);
});

test("nav labels exist in every locale and the Room is called the same everywhere", () => {
  for (const locale of ["ru", "en", "he"]) {
    const src = read(`public/i18n/locales/${locale}.js`);
    for (const key of ["room", "mediatheque", "studio", "review", "label"]) {
      assert.match(src, new RegExp(`appNav: \\{[^}]*\\b${key}:`), `${locale}: appNav.${key}`);
    }
  }
  assert.doesNotMatch(read("public/i18n/locales/ru.js"), /room: "Учебный зал"/);
});

test("the Room opens review from #review", () => {
  assert.match(read("public/js/library-ui.js"), /location\.hash === '#review'[\s\S]{0,200}startDueReview\(\)/);
});

// R11a verification: leaving the Room for Studio/Mediatheque through the old links flushed the
// reading position and closed the local DB worker first (a bfcached Room must not keep the OPFS
// lock). The R6 nav links were plain anchors — they now go through the same exit.
test("leaving the Room through the nav flushes progress and closes the local DB", () => {
  const ui = read("public/js/library-ui.js");
  const init = ui.slice(ui.indexOf("function _roomStudioNavInit()"), ui.indexOf("function _roomStudioNavInit()") + 2600);
  assert.match(init, /const leaveRoom = \(ev, url\) => \{/);
  assert.match(init, /flushReaderProgress\(\)[\s\S]{0,120}localDb\.closeLocalDB\(\)/);
  assert.match(init, /document\.querySelector\('nav\.lp-app-nav'\)/);
  assert.match(init, /nav\.addEventListener\('click', \(ev\) => \{[\s\S]{0,300}closest\('a\[href\]'\)[\s\S]{0,300}\/library\.html/);
});
