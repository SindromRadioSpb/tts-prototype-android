"use strict";
// dot corpora end to end (spec 2026-12-02-dot-corpora-design.md, K1+K2) on a disposable server and database:
// dot's key creates two corpora in two categories and uploads materials; one material is AI-generated; the owner
// hides a corpus. The Room home shows one shelf per live corpus under its category, the owner's «Управление» marks
// the hidden one, a guest does not see it, and a material shows «Текст создан ИИ». Screenshots go to argv[2] or tmp.
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require("playwright");
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer } = require("../smoke-server-env");

async function main() {
  const out = process.argv[2] || fs.mkdtempSync(path.join(os.tmpdir(), "lp-dotc-shots-"));
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), "lp-dotc-smoke-"));
  const secret = "disposable-dot-corpora-0123456789";
  const child = spawn(process.execPath, ["-e", SMOKE_SERVER_BOOTSTRAP], {
    cwd: path.resolve(__dirname, "..", ".."), stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...smokeServerEnv(scratch, 0), AUTH_BOOTSTRAP_SECRET: secret },
  });
  let logs = ""; child.stdout.on("data", x => logs += x); child.stderr.on("data", x => logs += x);
  let browser = null;
  try {
    const base = "http://127.0.0.1:" + await waitForSmokeServer(child, 30000);
    for (let i = 0; i < 100; i++) {
      const h = await fetch(base + "/healthz").then(r => r.json()).catch(() => ({}));
      if (h.db?.ready && h.migrations?.ready) break;
      await new Promise(r => setTimeout(r, 100));
    }
    const login = await fetch(base + "/api/auth/bootstrap-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }) });
    assert.equal(login.status, 200, "owner login");
    const cookie = login.headers.get("set-cookie").split(";")[0];
    const me = await fetch(base + "/api/auth/me", { headers: { cookie } }).then(r => r.json());
    const owner = { cookie, "x-lp-csrf": me.csrf, origin: base, "Content-Type": "application/json" };
    const ed = await fetch(base + "/api/news/editor/editors", { method: "POST", headers: owner, body: JSON.stringify({ label: "dot" }) }).then(r => r.json());
    assert.ok(ed.key, "editor key: " + JSON.stringify(ed));
    const dot = { authorization: "Bearer " + ed.key, "Content-Type": "application/json" };
    const post = (url, body, headers = dot, method = "POST") => fetch(base + url, { method, headers, body: JSON.stringify(body) }).then(async r => ({ status: r.status, body: await r.json() }));
    const mk = (title, category, titles) => post("/api/corpora/dot/editor/corpora", { title, category, titles });
    const songs = (await mk("Песни о море", "Музыка", { en: "Songs of the sea", he: "שירי ים" })).body.corpus;
    const news = (await mk("Выборы 2026", "Новости")).body.corpus;
    const hiddenC = (await mk("Черновой корпус", "Музыка")).body.corpus;
    const row = (he, ru) => ({ he_plain: he, he_niqqud: he, translit: "x", translit_ru: "икс", ru });
    const up = await post(`/api/corpora/dot/editor/corpora/${songs.corpus_id}/materials`, { materials: [
      { title: "Песня моря", source: { kind: "found", url: "https://example.org/song", author: "Народная", license: "unknown" }, rows: [row("הים הגדול", "Большое море"), row("גלים", "Волны")] },
      { title: "Сочинённая песня", source: { kind: "generated" }, rows: [row("שיר חדש", "Новая песня")] } ] });
    assert.equal(up.status, 200); assert.equal(up.body.results.filter(r => r.ok).length, 2);
    assert.equal((await post(`/api/corpora/dot/editor/corpora/${news.corpus_id}/materials`, { materials: [{ title: "Сюжет", source: { kind: "owner" }, rows: [row("בחירות", "Выборы")] }] })).status, 200);
    assert.equal((await post(`/api/corpora/dot/editor/corpora/${hiddenC.corpus_id}/materials`, { materials: [{ title: "Скрытое", source: { kind: "owner" }, rows: [row("סוד", "Секрет")] }] })).status, 200);
    assert.equal((await post(`/api/corpora/dot/owner/corpora/${hiddenC.corpus_id}`, { status: "hidden" }, owner, "PATCH")).status, 200);
    // K3: dot corrects a dot-corpus material through the Mediatheque corrections route
    const songWork = up.body.results[0];
    const corr = await post("/api/media-queue/editor/corrections", { batch: { label: "корпус dot", reason: "smoke" },
      targets: [{ slug: songWork.slug, public_work_id: songWork.work_id, changes: [{ order_index: 0, field: "russian", expected: "Большое море", replacement: "Великое море" }] }] });
    assert.equal(corr.status, 200, JSON.stringify(corr.body)); assert.equal(corr.body.applied, 1, JSON.stringify(corr.body));
    // K4: covers — emoji on the news corpus, an image on the songs corpus
    assert.equal((await post(`/api/corpora/dot/editor/corpora/${news.corpus_id}`, { cover: { color: "#2b4c7e", emoji: "🗳" } }, dot, "PATCH")).status, 200);
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGNk+M/AwMDAxMDAwMAAAA4WAQXz0LXwAAAAAElFTkSuQmCC", "base64");
    const cov = await fetch(base + `/api/corpora/dot/editor/corpora/${songs.corpus_id}/cover`, { method: "POST", headers: { authorization: dot.authorization, "Content-Type": "image/png" }, body: png }).then(r => r.json());
    assert.match(cov.corpus.cover.image, /^[a-f0-9]{40}\.png$/, JSON.stringify(cov));
    assert.equal((await fetch(base + "/api/dot-corpora/covers/" + cov.corpus.cover.image)).headers.get("content-type"), "image/png");
    const found = await fetch(base + "/api/dot-corpora/search?q=" + encodeURIComponent("הים")).then(r => r.json());
    assert.equal(found.results.length, 1, JSON.stringify(found));
    assert.equal((await fetch(base + "/api/dot-corpora/search?q=" + encodeURIComponent("סוד")).then(r => r.json())).results.length, 0, "hidden corpus not searchable");
    await new Promise(r => setTimeout(r, 5200));   // the public list's dot index caches for 5 s
    const pub = await fetch(base + "/api/public-corpora").then(r => r.json());
    const slugs = pub.corpora.map(c => c.slug);
    assert.ok(slugs.includes(songs.slug + "-v1") && slugs.includes(news.slug + "-v1"), "live corpora public");
    assert.ok(!slugs.includes(hiddenC.slug + "-v1"), "hidden corpus not public");
    assert.equal((await fetch(base + "/api/public-corpora/" + hiddenC.slug + "-v1")).status, 404);

    browser = await chromium.launch();
    const shoot = async (name, ctxOpts, cookies, fn) => {
      const ctx = await browser.newContext({ serviceWorkers: "block", ...ctxOpts });
      if (cookies) await ctx.addCookies([{ name: cookie.split("=")[0], value: cookie.split("=").slice(1).join("="), url: base }]);
      const page = await ctx.newPage();
      const errors = []; page.on("pageerror", e => errors.push(String(e)));
      await page.goto(base + "/library.html", { waitUntil: "domcontentloaded" });
      await page.waitForSelector(".learning-corpus-category-title", { timeout: 20000 });
      const r = fn ? await fn(page) : null;
      await page.screenshot({ path: path.join(out, name + ".png"), fullPage: true });
      await ctx.close();
      assert.deepEqual(errors, [], name + " page errors");
      return r;
    };
    const guest = await shoot("guest-home", { viewport: { width: 390, height: 844 } }, false, async page => ({
      cats: await page.$$eval(".learning-corpus-category-title", n => n.map(x => x.textContent)),
      titles: await page.$$eval(".learning-corpus-category .learning-corpus-title", n => n.map(x => x.textContent)),
      owner: await page.$(".dco") }));
    assert.deepEqual(guest.cats, ["Музыка", "Новости"]);
    assert.deepEqual(guest.titles, ["Песни о море", "Выборы 2026"]);
    assert.equal(guest.owner, null, "guest has no «Управление»");
    const own = await shoot("owner-home", { viewport: { width: 1280, height: 900 } }, true, async page => {
      await page.waitForSelector(".dco-corpus", { timeout: 20000 });
      const badges = await page.$$eval(".dco-badge", n => n.map(x => x.textContent));
      const row = page.locator(".dco-corpus", { hasText: "Песни о море" });
      await row.getByRole("button", { name: "Материалы" }).click();
      await page.waitForSelector(".dco-item");
      return { badges, items: await page.$$eval(".dco-item-title", n => n.map(x => x.textContent)) };
    });
    assert.deepEqual(own.badges, ["Скрыт"]);
    assert.deepEqual(own.items.sort(), ["Песня моря", "Сочинённая песня"]);
    const ai = await shoot("generated-material", { viewport: { width: 390, height: 844 } }, false, async page => {
      await page.locator(".learning-corpus-category .learning-corpus-entry", { hasText: "Песни о море" }).click();
      await page.getByText("Сочинённая песня").first().click();
      await page.waitForSelector(".reader-sub-ai", { timeout: 20000 });
      return page.$eval(".reader-sub-ai", n => n.textContent);
    });
    assert.equal(ai, "Текст создан ИИ");
    const searched = await shoot("search-open", { viewport: { width: 390, height: 844 } }, false, async page => {
      const covers = await page.$$eval(".dot-cover", n => n.map(x => (x.querySelector("img") ? "img" : x.textContent)));
      await page.fill(".dot-corpus-search input", "הים");
      await page.click(".dot-corpus-search button[type=submit]");
      await page.waitForSelector(".dot-search-hit", { timeout: 20000 });
      const hit = await page.$eval(".dot-search-hit", n => n.textContent);
      await page.click(".dot-search-hit");
      await page.waitForFunction(() => [...document.querySelectorAll("td, .reader-row, [class*=row]")].some(n => /Великое море/.test(n.textContent)), null, { timeout: 20000 });
      return { covers, hit };
    });
    assert.deepEqual(searched.covers.sort(), ["img", "🗳"]);
    assert.match(searched.hit, /Песня моря/);
    console.log("dot-corpora smoke OK · screenshots: " + out);
  } catch (e) {
    console.error(logs.slice(-3000));
    throw e;
  } finally {
    if (browser) await browser.close();
    await new Promise(r => { child.once("exit", r); child.kill(); setTimeout(r, 3000); });
    try { fs.rmSync(scratch, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (_) {}
  }
}
main().catch(e => { console.error(e); process.exit(1); });
