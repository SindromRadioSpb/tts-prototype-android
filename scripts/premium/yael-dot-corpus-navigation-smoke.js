"use strict";
// Real Room / YAEL integration. Only a fresh temporary SQLite and loopback
// application are used; the fixture has no production content or credentials.
// Usage: node scripts/premium/yael-dot-corpus-navigation-smoke.js [screenshot-dir]
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const sqlite = require("sqlite3");
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require("../smoke-server-env");

const ROOT = path.resolve(__dirname, "..", "..");
const CANON = { id: "dc_0c0237ae62ac34d16936212b", slug: "dot-0c0237ae62ac", title: "Подготовка к YAEL", cover: { emoji: "📘", color: "#14534f" },
  titleWork: "Учебная строка YAEL для навигационной проверки", he: "בדיקת ניווט מקורית", ru: "Контрольный перевод только для локальной проверки" };
const DECOY = { id: "dc_725fac955158da0f40d337e7", slug: "dot-725fac955158", title: "YAEL: другой независимый корпус",
  titleWork: "Независимый материал с похожим названием", he: "מבחן נפרד", ru: "Независимый перевод" };
const OTHER = { id: "dc_d760f21ec9416631471eeafb", slug: "dot-d760f21ec941", title: "Обычный корпус dot",
  titleWork: "Обычный словарный материал", he: "קובץ רשמי", ru: "Обычный перевод" };
const roomPath = "/library.html";

async function launchBrowser() {
  const binary = process.env.BROWSER_MODULE ? require(process.env.BROWSER_MODULE) : null;
  return await chromium.launch(binary ? {
    args: binary.args.filter(x => x !== "--single-process"),
    executablePath: await binary.executablePath(), headless: true,
  } : { headless: true });
}
function dbRun(db, sql, params) {
  return new Promise((resolve, reject) => db.run(sql, params, err => err ? reject(err) : resolve()));
}
function dbClose(db) {
  return new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()));
}
function readUrl(base, work, withWork = true) {
  const value = new URL(roomPath, base);
  value.searchParams.set("public_corpus", work.volume);
  if (withWork) value.searchParams.set("public_work", work.work);
  return value.href;
}
async function seed(base, dir, secret, mode) {
  const login = await fetch(base + "/api/auth/bootstrap-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }) });
  assert.equal(login.status, 200, "local bootstrap owner login");
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const me = await fetch(base + "/api/auth/me", { headers: { cookie } }).then(r => r.json());
  const owner = { cookie, "x-lp-csrf": me.csrf, origin: base, "Content-Type": "application/json" };
  const editor = await fetch(base + "/api/news/editor/editors", { method: "POST", headers: owner, body: JSON.stringify({ label: "local-fixture" }) }).then(r => r.json());
  assert.ok(editor.key, "editor key issued in temporary database");
  const dot = { authorization: "Bearer " + editor.key, "Content-Type": "application/json" };
  // Production creates opaque corpus IDs; set only the fixture identity directly.
  // All publication volumes and their work bodies go through the real Dot route.
  const db = new sqlite.Database(path.join(dir, "app.db"));
  db.configure("busyTimeout", 5000);
  const result = {};
  try {
    for (const fixture of [CANON, DECOY, OTHER]) {
      const now = new Date().toISOString();
      await dbRun(db, `INSERT INTO dot_corpora(corpus_id,slug,title,category,cover_json,created_by,created_at,updated_at)
        VALUES (?,?,?,?,?,?,?,?)`, [fixture.id, fixture.slug, fixture.title, "Навигационные фикстуры", JSON.stringify(fixture.cover || {}), "local-fixture", now, now]);
      const resp = await fetch(base + "/api/corpora/dot/editor/corpora/" + fixture.id + "/materials", { method: "POST", headers: dot,
        body: JSON.stringify({ materials: [{ title: fixture.titleWork, source: { kind: "generated" }, rows: [{ he_plain: fixture.he, ru: fixture.ru }] }] }) });
      const body = await resp.json();
      assert.equal(resp.status, 200, JSON.stringify(body));
      assert.ok(body.results[0].ok, JSON.stringify(body));
      result[fixture.id] = { ...fixture, volume: body.results[0].slug, work: body.results[0].work_id };
      assert.equal(result[fixture.id].volume, fixture.slug + "-v1");
      assert.match(result[fixture.id].work, /^work-[\da-f]+$/);
    }
  } finally { await dbClose(db); }

  const deadline = Date.now() + 12000;
  let pub = [];
  do {
    pub = (await fetch(base + "/api/public-corpora").then(r => r.json())).corpora;
    if (Object.values(result).every(x => pub.some(p => p.slug === x.volume))) break;
    await new Promise(r => setTimeout(r, 180));
  } while (Date.now() < deadline);
  for (const fixture of Object.values(result)) {
    const publicVolume = pub.find(p => p.slug === fixture.volume);
    assert.ok(publicVolume);
    assert.equal(publicVolume.dot_corpus.corpus_id, fixture.id);
    assert.equal(publicVolume.dot_corpus.interactive_entry, fixture.id === CANON.id && mode === "enabled" ? "yael" : undefined);
    const read = await fetch(base + "/api/public-corpora/" + fixture.volume + "/works/" + fixture.work);
    assert.equal(read.status, 200, "the original published reader API still resolves");
    const payload = JSON.stringify(await read.json());
    assert.ok(payload.includes(fixture.he) && payload.includes(fixture.ru));
  }
  return { fixtures:result, owner };
}
async function readNavigation(page, base, work, viaShelf) {
  if (!viaShelf) await page.goto(readUrl(base, work), { waitUntil: "domcontentloaded" });
  else {
    const row=page.locator('[data-public-work="' + work.work + '"]').filter({ hasText: work.titleWork });
    await row.waitFor({ timeout: 30000 });
    await row.getByRole("link").filter({ hasText: work.titleWork }).click();
  }
  await page.getByText(work.ru,{exact:true}).first().waitFor({ timeout: 30000 });
  const uri = new URL(page.url());
  assert.equal(uri.pathname, roomPath);
  assert.equal(uri.searchParams.get("public_corpus"), work.volume);
  assert.equal(uri.searchParams.get("public_work"), work.work);
}
async function checks(browser, base, {fixtures, owner}, mode, out) {
  const canonical = fixtures[CANON.id];
  const decoy = fixtures[DECOY.id];
  const ordinary = fixtures[OTHER.id];
  const widths = mode === "enabled" ? [1280, 390] : [390];
  for (const width of widths) {
    const ctx = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: "block" });
    try {
      const page = await ctx.newPage();
      const errors = [];
      page.on("pageerror", e => errors.push(String(e)));
      const home = async () => {
        await page.goto(base + roomPath + "#room=hub", { waitUntil: "domcontentloaded" });
        await page.locator(`.learning-corpus-category .learning-corpus-entry[data-corpus="public:${canonical.volume}"]`).waitFor({ timeout: 15000 });
      };
      const save = async stage => {
        if (out) await page.screenshot({ path: path.join(out, mode + "-" + stage + "-" + width + ".png") });
      };
      await home();
      const category = page.locator(".learning-corpus-category").filter({ hasText: "Навигационные фикстуры" });
      const primary = category.locator(`.learning-corpus-entry[data-corpus="public:${canonical.volume}"]`).filter({ hasText: canonical.title });
      assert.equal(await primary.count(), 1, "one authoritative card in its real Dot category");
      assert.equal(await primary.locator(".dot-cover").innerText(), canonical.cover.emoji, "native cover kept");
      const nativeDecoy = category.locator(".learning-corpus-entry").filter({ hasText: decoy.title });
      const nativeOrdinary = category.locator(".learning-corpus-entry").filter({ hasText: ordinary.title });
      assert.equal(await nativeDecoy.count(), 1);
      assert.equal(await nativeOrdinary.count(), 1);
      assert.notEqual(await nativeDecoy.getAttribute("href"), "/yael", "similar title is not authority");
      assert.notEqual(await nativeOrdinary.getAttribute("href"), "/yael");
      await primary.scrollIntoViewIfNeeded();
      await save("shelf");

      if (mode === "enabled") {
        assert.equal(await primary.evaluate(el => el.tagName), "A", "authoritative card is a keyboard-capable link");
        const href = new URL(await primary.getAttribute("href"), base);
        assert.equal(href.origin, base);
        assert.equal(href.pathname, "/yael");
        assert.equal(await category.locator('a[href="/yael"]').count(), 1, "only the authentic card launches the trainer");
        if (width === 390) { await primary.focus(); await primary.press("Enter"); }
        else await primary.click();
        await page.waitForURL(u => u.pathname === "/yael", { timeout: 20000 });
        await page.getByRole("heading", { level: 1, name: /YAEL/ }).waitFor();
        assert.equal((await ctx.request.get(base + "/api/yael/attempts")).status(), 401, "navigation does not grant diagnostic access");
        await save("trainer");
        // A trainer corpus (owner decision 2026-12-05): the trainer does not send learners to the corpus texts,
        // and the corpus page itself is the way into the trainer, not a list of texts.
        assert.equal(await page.locator('a[href*="public_corpus="]').count(), 0, "trainer offers no raw corpus texts");
        await page.goto(base + roomPath + "?public_corpus=" + encodeURIComponent(canonical.volume), { waitUntil: "domcontentloaded" });
        await page.waitForURL(u => u.pathname === "/yael", { timeout: 20000 });
        // A restored Room state (Back, saved presentation) shows the way into the trainer instead of texts.
        await page.goto(base + roomPath + "#room=" + encodeURIComponent("public:" + canonical.volume), { waitUntil: "domcontentloaded" });
        const landing = page.locator(".trainer-corpus-card");
        await landing.waitFor({ timeout: 30000 });
        assert.equal(await landing.locator('a[href="/yael"]').count(), 1, "trainer corpus page opens the trainer");
        assert.equal(await page.locator('[data-public-work]').count(), 0, "trainer corpus page lists no texts");
        await save("trainer-corpus");
      } else {
        assert.notEqual(await primary.getAttribute("href"), "/yael", "disabled trainer must not produce a dead course link");
        await primary.click();
        await readNavigation(page, base, canonical, true);
      }
      await save("reader");
      await readNavigation(page, base, canonical, false);
      await home();
      await nativeDecoy.click();
      await readNavigation(page, base, decoy, true);
      await home();
      await nativeOrdinary.click();
      await readNavigation(page, base, ordinary, true);
      assert.deepEqual(errors, []);
      console.log("PASS " + mode + " " + width + "px: canonical Room entry + existing native support/deep-link; ordinary and similarly titled Dot corpora stay native");
    } finally { await ctx.close(); }
  }
  if(mode==="enabled"){
    const post=await fetch(base+"/api/yael/attempts",{method:"POST",headers:owner,body:JSON.stringify({withWriting:true})});
    assert.equal(post.status,201);
    const {attempt}=await post.json();
    const existing={revision:attempt.revision, answers:{C01:2},essay:"טיוטה קיימת"};
    const draft=await fetch(base+"/api/yael/attempts/"+attempt.id,{method:"PATCH",headers:owner,body:JSON.stringify(existing)});
    assert.equal(draft.status,200);
    const ctx=await browser.newContext({viewport:{width:1280,height:850}, serviceWorkers:"block"});
    try{
      const [name,...parts]=owner.cookie.split("=");
      await ctx.addCookies([{name,value:parts.join("="),url:base,httpOnly:true,sameSite:"Lax"}]);
      const ownerPage=await ctx.newPage();
      await ownerPage.goto(base+roomPath+"#room=hub",{waitUntil:"domcontentloaded"});
      await ownerPage.locator(`.learning-corpus-category a[data-corpus="public:${canonical.volume}"]`).click();
      await ownerPage.getByRole("heading",{name:"Мои попытки"}).waitFor();
      const resume=ownerPage.getByRole("link",{name:/^Продолжить ·/});
      assert.equal(await resume.getAttribute("href"),"/yael/attempt/"+attempt.id);
      await resume.click();
      await ownerPage.locator('input[name=opt-C01][value="2"]:checked').waitFor();
      const continued=await ctx.request.get(base+"/api/yael/attempts/"+attempt.id);
      assert.equal(continued.status(),200);
      assert.deepEqual((await continued.json()).attempt.answers,existing.answers);
      console.log("PASS enabled signed-in: native Room tile reunites learner with exact existing draft and its saved answer");
    }finally{await ctx.close();}
  }
}
async function runServer(browser, mode, out) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-yael-dot-smoke-"));
  const secret = "temporary-qa-owner-with-no-production-authority";
  fs.mkdirSync(path.join(dir,"yael"));
  fs.writeFileSync(path.join(dir,"yael","bank.r1.json"),JSON.stringify(require("../../yael-staging/test-bank.cjs")()),{mode:0o600});
  const child = spawn(process.execPath, ["-e", SMOKE_SERVER_BOOTSTRAP], {
    cwd: ROOT, stdio: ["ignore", "pipe", "pipe", "ipc"], env: {
      ...smokeServerEnv(dir, 0), AUTH_BOOTSTRAP_SECRET: secret, YAEL_BETA_MODE: mode,
    },
  });
  let logs = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", x => { logs = (logs + x.toString()).slice(-6000); });
  const stopped = new Promise(r => { child.once("exit", r); child.once("error", r); });
  try {
    const base = "http://127.0.0.1:" + await waitForSmokeServer(child, 30000);
    await waitForSmokeHealth(base, { timeoutMs: 30000 });
    await checks(browser, base, await seed(base, dir, secret, mode), mode, out);
  } catch (err) {
    console.error(logs);
    throw err;
  } finally {
    if (child.pid && child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
      let stopper;
      await Promise.race([stopped, new Promise(r => { stopper = setTimeout(r, 3000); })]);
      clearTimeout(stopper);
      if (child.exitCode === null && child.signalCode === null) { child.kill("SIGKILL"); await stopped; }
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
}
async function main() {
  const out = process.argv[2] && path.resolve(process.argv[2]);
  if (out) fs.mkdirSync(out, { recursive: true });
  const modes = String(process.env.YAEL_DOT_SMOKE_MODES || "enabled,off,preview").split(",");
  assert.ok(modes.every(x => ["enabled","off","preview"].includes(x)));
  const browser = await launchBrowser();
  try {
    for (const mode of modes) await runServer(browser, mode, out);
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
