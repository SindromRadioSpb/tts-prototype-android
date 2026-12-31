// One navigation for Studio, Reading Room and Mediatheque (UI release program R6).
// Phone: a bottom bar (hidden in an open text — the screen belongs to video and table).
// Desktop: a top strip. Icons come from the shared sprite; labels from the locale files.
(function () {
  "use strict";
  var SPRITE = "/icons/linguistpro-ui.svg";
  var ITEMS = [
    { id: "room", href: "/library.html", icon: "lp-mark-room", key: "appNav.room", fallback: "Зал" },
    { id: "knowledge", href: "/knowledge.html", icon: "lp-icon-bookmark", key: "room.knowledgeLibrary", fallback: "Моя библиотека" },
    { id: "mediatheque", href: "/mediatheque.html", icon: "lp-icon-play", key: "appNav.mediatheque", fallback: "Медиатека" },
    { id: "practice", href: "/practice.html", icon: "lp-icon-audio", key: "appNav.practice", fallback: "Разговоры" },
    { id: "learn", href: "/plan/", icon: "lp-icon-calendar", key: "", fallback: "Обучение" },
    { id: "news", href: "/news.html", icon: "lp-icon-note", key: "appNav.news", fallback: "Новости" },
    { id: "studio", href: "/", icon: "lp-mark-studio", key: "appNav.studio", fallback: "Студия" },
    { id: "assistant", href: "/assistant.html", icon: "lp-icon-sparkle", key: "assistantStudio.provider", fallback: "ИИ-ассистент" },
    { id: "review", href: "/library.html#review", icon: "lp-icon-train", key: "appNav.review", fallback: "Повторение" },
    { id: "dictionary", href: "/dictionary.html", icon: "lp-icon-dictionary", key: "appNav.dictionary", fallback: "Словарь" },
  ];

  // «Гуашь» (css/lp-gouache.css): the look is static CSS keyed on <html data-look="gouache">.
  // localStorage lp_look_v1 = "classic" switches it off on this device (support / weak phones).
  var GOUACHE_URL = "/js/lp-gouache.js?v=907"; // lockstep with the sw.js precache key
  try {
    if (localStorage.getItem("lp_look_v1") === "classic") document.documentElement.removeAttribute("data-look");
  } catch (_) {}
  function gouacheAir() {
    var root = document.documentElement;
    if (root.getAttribute("data-look") !== "gouache" || root.hasAttribute("data-world")) return;
    // the browser bar takes the colour of the sky at the top of the section's painting
    try {
      var sec = root.getAttribute("data-lp-section") || "studio", cl = document.body.className;
      var dark = /(theme-dark|nw-dark|ml-dark)/.test(cl) || (sec !== "news" && sec !== "mediatheque" && !/theme-light/.test(cl) &&
        window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches);
      var SKY = { studio: ["#6a90c0", "#0b1433"], room: ["#0b2a36", "#050d22"], mediatheque: ["#3fb8b0", "#04061a"], news: ["#5a4c20", "#0d0b2a"], dictionary: ["#3aa4d6", "#070c2e"] };
      var meta = document.querySelector('meta[name="theme-color"]');
      if (meta && SKY[sec]) meta.setAttribute("content", SKY[sec][dark ? 1 : 0]);
    } catch (_) {}
    var s = document.createElement("script");
    s.src = GOUACHE_URL; s.async = true;
    document.head.appendChild(s);
  }

  // Standalone sections such as the local library intentionally omit the
  // full i18n bundle. Read the same preference without loading that bundle.
  function locale() {
    var lang = document.documentElement.lang;
    try { lang = window.appGetLocale ? window.appGetLocale() : localStorage.getItem('app.locale') || lang; } catch (_) {}
    return lang === 'he' || lang === 'en' ? lang : 'ru';
  }
  var FALLBACK = {
    en: { 'appNav.label':'Sections', 'appNav.room':'Reading', 'room.knowledgeLibrary':'My library',
      'appNav.mediatheque':'Media', 'appNav.studio':'Studio', 'appNav.news':'News',
      'assistantStudio.provider':'AI assistant', 'appNav.review':'Review', 'appNav.dictionary':'Dictionary' },
    he: { 'appNav.label':'אזורים', 'appNav.room':'קריאה', 'room.knowledgeLibrary':'הספרייה שלי',
      'appNav.mediatheque':'מדיה', 'appNav.studio':'סטודיו', 'appNav.news':'חדשות',
      'assistantStudio.provider':'עוזר AI', 'appNav.review':'חזרה', 'appNav.dictionary':'מילון' }
  };

  function label(key, fallback) {
    var copy = FALLBACK[locale()];
    if (copy && copy[key]) fallback = copy[key];
    try {
      var v = typeof window.t === "function" ? window.t(key) : "";
      return v && v !== key ? v : fallback;
    } catch (_) { return fallback; }
  }

  function currentId() {
    var loc = window.location || {};
    var p = String(loc.pathname || "/");
    if (p === "/knowledge.html" || p === "/knowledge-classic.html") return "knowledge";
    if (p === "/mediatheque.html") return "mediatheque";
    if (p === "/assistant.html") return "assistant";
    if (p === "/practice.html") return "practice";
    if (p === "/plan/" || p === "/grammar/") return "learn";
    if (p === "/news.html") return "news";
    if (p === "/dictionary.html") return "dictionary";
    if (p === "/library.html" || p === "/study-library.html") return loc.hash === "#review" ? "review" : "room";
    if (p === "/" || p === "/index.html" || p === "/study-studio.html") return "studio";
    return "";
  }

  // Accounts for everyone (owner 2026-12-10): sign-in in plain sight in every section. A guest gets
  // "Войти" straight to Google and back to this page; a signed-in person gets "Аккаунт" (the ☁
  // dialog of the Room); the owner without Google linked is asked to link it (signing in with Google
  // before linking would create a separate empty learner account).
  var account = null; // { kind: "signin" | "account" | "link" }
  function isRoomPage() { var p = String((window.location || {}).pathname || ""); return p === "/library.html" || p === "/study-library.html"; }
  function returnPath() {
    var loc = window.location || {};
    return String(loc.pathname || "/") + String(loc.hash || "");
  }
  function renderAccount(nav) {
    var old = nav.querySelector(".lp-app-nav-account"); if (old) old.remove();
    if (!account) return;
    var a = document.createElement("a");
    a.className = "lp-app-nav-item lp-app-nav-account lp-app-nav-account-" + account.kind;
    var text, short, icon;
    if (account.kind === "signin") {
      a.setAttribute("href", "/api/auth/google/start?return=" + encodeURIComponent(returnPath()) + "&mode=login");
      text = short = label("appNav.signIn", "Войти"); icon = "G";
    } else {
      a.setAttribute("href", "/library.html#cloud");
      if (account.kind === "link") { a.className += " lp-app-nav-account-alert"; text = label("appNav.linkGoogle", "Привяжите Google"); short = "Google"; icon = "G"; }
      else { text = short = label("appNav.account", "Аккаунт"); icon = "☁"; }
    }
    // the phone bar is narrow: the long label on a desktop strip, the short one under the icon
    a.setAttribute("aria-label", text);
    var mark = document.createElement("span"); mark.className = "lp-app-nav-account-mark"; mark.setAttribute("aria-hidden", "true"); mark.textContent = icon;
    var span = document.createElement("span"); span.className = "lp-app-nav-label lp-app-nav-label-long"; span.textContent = text;
    var sh = document.createElement("span"); sh.className = "lp-app-nav-label lp-app-nav-label-short"; sh.setAttribute("aria-hidden", "true"); sh.textContent = short;
    a.appendChild(mark); a.appendChild(span); a.appendChild(sh);
    nav.appendChild(a);
  }
  function getJson(url) {
    return fetch(url, { credentials: "same-origin", cache: "no-store" })
      .then(function (r) { return r.json().then(function (j) { return { status: r.status, json: j }; }); })
      .catch(function () { return { status: 0, json: null }; });
  }
  function loadAccount() {
    // The private library verifies its own session. Do not repeat account requests
    // or include a local quotation hash in a Google login return parameter.
    if (currentId() === "knowledge" || typeof fetch !== "function") return Promise.resolve();
    return Promise.all([getJson("/api/auth/me"), getJson("/api/auth/providers")]).then(function (r) {
      var me = r[0].status === 200 && r[0].json && r[0].json.user;
      var g = (r[1].json && r[1].json.google) || {};
      if (me && me.id) forgetOtherLibrary(String(me.id));
      if (!me) account = g.enabled ? { kind: "signin" } : null;
      else account = { kind: String(me.role || "").toLowerCase() === "owner" && g.enabled && !g.linked ? "link" : "account" };
      var nav = document.querySelector("nav.lp-app-nav"); if (nav) renderAccount(nav);
      accountKnown = true;
      applyGuestOnly();
    });
  }
  // «Моя библиотека» keeps the last books on the device for one person: when another one is signed in, the copy goes.
  function forgetOtherLibrary(id) {
    try {
      var owner = localStorage.getItem("lp.library.user");
      if (!owner || owner === id) return;
      localStorage.removeItem("lp.library.user");
      indexedDB.deleteDatabase("lp-library-" + owner);
    } catch (_) {}
  }
  // Other sign-in offers on the page (the Studio welcome sheet) are for a guest only. Run again at
  // DOMContentLoaded: on the long Studio page the answer can arrive before the sheet is parsed.
  var accountKnown = false;
  function applyGuestOnly() {
    if (!accountKnown) return;
    var guest = !!account && account.kind === "signin";
    var offers = document.querySelectorAll("[data-lp-guest-only]");
    for (var i = 0; i < offers.length; i++) { if (guest) offers[i].removeAttribute("hidden"); else offers[i].setAttribute("hidden", ""); }
  }
  // Back from Google outside the Room (the Room's library-ui handles its own return): an error goes to
  // the ☁ dialog that explains it; success just leaves the address clean.
  function handleSigninReturn() {
    if (isRoomPage()) return;
    var loc = window.location || {}, q;
    try { q = new URLSearchParams(String(loc.search || "")); } catch (_) { return; }
    var code = q.get("signin_error"), ok = q.get("signin") === "ok";
    if (code) { loc.replace("/library.html?signin_error=" + encodeURIComponent(code) + "#cloud"); return; }
    if (!ok) return;
    q.delete("signin");
    var rest = q.toString();
    try { window.history.replaceState(null, "", String(loc.pathname || "/") + (rest ? "?" + rest : "") + String(loc.hash || "")); } catch (_) {}
  }

  function practiceName() {
    var lang = locale();
    return lang === "en" ? "Speaking" : lang === "he" ? "שיחה" : "Разговоры";
  }

  function learnName() {
    var lang = locale();
    return lang === "en" ? "Learning" : lang === "he" ? "לימוד" : "Обучение";
  }

  // Phones use the existing shortcuts above the page, keeping the bottom
  // bar's touch targets intact. The Room already has a dedicated library link.
  function mobileLinks() {
    var group = document.querySelector('.lp-quick-links');
    if (!group) {
      var source = document.querySelector('body > .lp-assistant-shortcut, .room-head-controls > .lp-assistant-shortcut');
      if (!source && currentId() !== 'knowledge' && currentId() !== 'assistant') return;
      group = document.createElement('div');
      group.className = 'lp-quick-links';
      if (source) source.before(group);
      else document.querySelector('nav.lp-app-nav').after(group);
      var shortcuts = isRoomPage() ? ['learn', 'practice', 'assistant'] : ['knowledge', 'learn', 'practice', 'assistant'];
      if (!isRoomPage()) group.classList.add('lp-quick-library');
      shortcuts.forEach(function (id) {
        var entry = document.querySelector('nav.lp-app-nav [data-nav-id="' + id + '"]');
        var link = id === 'assistant' && source ? source : document.createElement('a');
        if (link !== source) {
          link.href = entry.getAttribute('href');
          link.className = id === 'learn' ? 'lp-practice-shortcut lp-learn-shortcut' : 'lp-' + id + '-shortcut';
          link.append(entry.querySelector('svg').cloneNode(true), document.createElement('span'));
        }
        if (link !== source && entry.hasAttribute('aria-current')) link.setAttribute('aria-current', 'page');
        link.setAttribute('data-quick-id', id);
        group.appendChild(link);
      });
    }
    group.setAttribute('role', 'navigation');
    group.setAttribute('aria-label', { ru: 'Быстрый доступ', en: 'Quick links', he: 'קישורים מהירים' }[locale()]);
    group.querySelectorAll('[data-quick-id]').forEach(function (link) {
      var id = link.getAttribute('data-quick-id');
      var text = link.querySelector('span');
      if (!text || text.hasAttribute('data-i18n')) return;
      var entry = document.querySelector('nav.lp-app-nav [data-nav-id="' + id + '"]');
      text.textContent = entry.querySelector('.lp-app-nav-label').textContent;
    });
  }

  function compactLabel(it) {
    var lang = locale();
    var short = {mediatheque:['Медиа','Media','מדיה'], review:['Повтор','Review','חזרה'],dictionary:['Слова','Words','מילים'],
      assistant:['Ассистент','Assistant','עוזר']};
    return short[it.id] ? short[it.id][Math.max(0,['ru','en','he'].indexOf(lang))] : '';
  }

  function render(nav) {
    var cur = currentId();
    nav.setAttribute("aria-label", label("appNav.label", "Разделы"));
    nav.innerHTML = ITEMS.map(function (it) {
      var short = compactLabel(it);
      var text = (it.id === "practice" ? practiceName() : it.id === "learn" ? learnName() : label(it.key, it.fallback)).replace(/[<>&]/g, "");
      return '<a class="lp-app-nav-item" data-nav-id="' + it.id + '" href="' + it.href + '"' +
        (it.id === cur ? ' aria-current="page"' : "") + ">" +
        '<svg class="lp-app-nav-icon" aria-hidden="true" focusable="false"><use href="' + SPRITE + "#" + it.icon + '"></use></svg>' +
        '<span class="lp-app-nav-label' + (short ? ' lp-nav-wide' : '') + '">' + text + '</span>' +
        (short ? '<span class="lp-app-nav-label lp-nav-narrow">' + short + '</span>' : '') + '</a>';
    }).join("");
    renderAccount(nav);
  }

  function mount() {
    if (!document.body || document.querySelector("nav.lp-app-nav")) return;
    var nav = document.createElement("nav");
    nav.className = "lp-app-nav";
    render(nav);
    document.body.insertBefore(nav, document.body.firstChild);   // top strip on a desktop; fixed bottom bar on a phone
    document.body.classList.add("lp-has-app-nav");
    document.addEventListener("i18n:changed", function () { render(nav); mobileLinks(); });
    // The Room switches #review without a reload; keep the current section honest.
    if (typeof window.addEventListener === "function") window.addEventListener("hashchange", function () { render(nav); });
  }

  // Page-level states as classes on <html>, for CSS that used html:has(body…) / body:has(.sheet…).
  // A :has() whose subject is <html> or <body> is re-checked by the browser on every node inserted
  // anywhere in the page; a long table inserts tens of thousands of word spans and the whole
  // document's style was recalculated over and over (≈1.4 s per pass, CPU ×4, 1000 rows).
  // Only the <body> class and the two bottom sheets (direct children of <body>) are watched.
  var ROOT_STATES = [
    ["lp-b-night", /(?:^|\s)(?:theme-dark|nw-dark|ml-dark)(?:\s|$)/],
    ["lp-b-day", /(?:^|\s)theme-light(?:\s|$)/],
    ["lp-b-reading", /(?:^|\s)(?:room-reading|room-study)(?:\s|$)/],
    ["lp-b-nav", /(?:^|\s)lp-has-app-nav(?:\s|$)/],
  ];
  function syncRootStates() {
    var b = document.body; if (!b) return;
    var cls = b.className || "", root = document.documentElement.classList;
    ROOT_STATES.forEach(function (s) { var on = s[1].test(cls); if (root.contains(s[0]) !== on) root.toggle(s[0], on); });
  }
  function sheetOpen(el, cls, open) { return el.classList.contains(cls) && el.classList.contains(open) && !el.hidden; }
  function syncSheets() {
    var b = document.body; if (!b) return;
    var word = false, study = false;
    for (var el = b.firstElementChild; el; el = el.nextElementSibling) {
      if (!word && sheetOpen(el, "rm-sheet", "rm-open")) word = true;
      if (!study && sheetOpen(el, "room-study", "room-study-open")) study = true;
    }
    if (b.classList.contains("lp-wordcard-up") !== word) b.classList.toggle("lp-wordcard-up", word);
    if (b.classList.contains("lp-studysheet-up") !== study) b.classList.toggle("lp-studysheet-up", study);
  }
  var watchedSheets = typeof WeakSet === "function" ? new WeakSet() : null, sheetObserver = null;
  function watchSheets() {
    var b = document.body; if (!b || !watchedSheets || typeof MutationObserver !== "function") return;
    if (!sheetObserver) sheetObserver = new MutationObserver(syncSheets);
    for (var el = b.firstElementChild; el; el = el.nextElementSibling) {
      if (watchedSheets.has(el) || !(el.classList.contains("rm-sheet") || el.classList.contains("room-study"))) continue;
      watchedSheets.add(el);
      sheetObserver.observe(el, { attributes: true, attributeFilter: ["class", "hidden"] });
    }
    syncSheets();
  }
  var rootWatched = false;
  function watchRoot() {
    if (rootWatched || !document.body) return;
    rootWatched = true;
    syncRootStates(); watchSheets();
    if (typeof MutationObserver !== "function") return;
    new MutationObserver(syncRootStates).observe(document.body, { attributes: true, attributeFilter: ["class"] });
    new MutationObserver(watchSheets).observe(document.body, { childList: true });
  }
  if (document.body) watchRoot();
  else if (typeof MutationObserver === "function") {
    // loaded in <head>: start as soon as <body> exists, before its first paint
    var early = new MutationObserver(function () { if (document.body) { early.disconnect(); watchRoot(); } });
    early.observe(document.documentElement, { childList: true });
  }

  handleSigninReturn();
  var accountReady = loadAccount();
  window.LpAppNav = { mount: mount, currentId: currentId, syncRootStates: syncRootStates, accountReady: accountReady, refreshAccount: loadAccount };
  // Loaded right after <body>: mount at once (no late jump on a heavy page), then re-render when
  // the locale scripts further down have defined window.t.
  if (document.body) mount();
  document.addEventListener("DOMContentLoaded", function () {
    watchRoot();
    mount();
    var nav = document.querySelector("nav.lp-app-nav");
    if (nav) render(nav);
    mobileLinks();
    applyGuestOnly();
    setTimeout(gouacheAir, 350);
  });
})();
