"use strict";
// YAEL lessons v2.1 end to end (docs/planning/YAEL_LESSONS_V2.md): a fresh temporary SQLite and a loopback app.
// dot saves a draft → learners do not see it → dot cannot approve itself → a second editor approves → publish →
// the learner sees the new version; the owner previews another draft in the trainer; a learner walks a lesson on a
// phone and a desktop viewport without console errors; account progress round-trips.
// Usage: node scripts/premium/yael-lessons-smoke.js [screenshot-dir]
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require("../smoke-server-env");

const ROOT = path.resolve(__dirname, "..", "..");
const SEEDS = path.join(ROOT, "yael-staging", "lessons", "v2");
const seed = n => JSON.parse(fs.readFileSync(path.join(SEEDS, n), "utf8"));
const LB = "/api/corpora/dot/editor/yael/lessons";

async function json(base, url, { method = "GET", headers = {}, body } = {}) {
  const r = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
}
async function waitForLessons(base) {
  for (let i = 0; i < 60; i++) {
    const r = await json(base, "/api/yael/lessons");
    if (r.status === 200 && r.body.lessons.length >= 9) return r.body;
    await new Promise(x => setTimeout(x, 500));
  }
  throw new Error("lesson seeds were not imported");
}

async function checks(browser, base, secret, out) {
  const course = await waitForLessons(base);
  assert.equal(Object.keys(course.skills).length >= 17, true, "skill registry is public");
  const login = await fetch(base + "/api/auth/bootstrap-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }) });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const me = await json(base, "/api/auth/me", { headers: { cookie } });
  const owner = { cookie, "x-lp-csrf": me.body.csrf, origin: base };
  const key = async label => (await json(base, "/api/news/editor/editors", { method: "POST", headers: owner, body: { label } })).body.key;
  const dot = { authorization: "Bearer " + await key("dot") }, reviewer = { authorization: "Bearer " + await key("reviewer") };

  // 1. dot's edit is a draft: learners keep the live lesson
  const edit = { ...seed("20-logic-contrast.json"), minutes: 21 };
  const put = await json(base, LB, { method: "PUT", headers: dot, body: edit });
  assert.equal(put.status, 200); assert.equal(put.body.lint.ok, true, JSON.stringify(put.body.lint.errors));
  assert.equal((await json(base, "/api/yael/lessons/logic-contrast")).body.lesson.minutes, seed("20-logic-contrast.json").minutes);
  assert.equal((await json(base, "/api/yael/lessons/logic-contrast?draft=1")).status, 404, "a guest never sees a draft");
  // 2. no self-review; an independent editor approves; publish
  const version = (await json(base, LB + "/logic-contrast", { headers: dot })).body.draft.draft.version;
  assert.equal((await json(base, LB + "/logic-contrast/review", { method: "POST", headers: dot, body: { version, verdict: "approve" } })).status, 403);
  assert.equal((await json(base, LB + "/logic-contrast/publish", { method: "POST", headers: dot })).body.error, "YAEL_REVIEW_REQUIRED");
  assert.equal((await json(base, LB + "/logic-contrast/review", { method: "POST", headers: reviewer, body: { version, verdict: "approve", notes: "smoke" } })).status, 200);
  assert.equal((await json(base, LB + "/logic-contrast/publish", { method: "POST", headers: dot })).status, 200);
  assert.equal((await json(base, "/api/yael/lessons/logic-contrast")).body.lesson.minutes, 21);
  // 3. a draft with a lint error cannot be published even when approved
  const broken = JSON.parse(JSON.stringify(seed("40-restate-scope.json"))); broken.check[0].why[0] = "нет";
  const bp = await json(base, LB, { method: "PUT", headers: dot, body: broken });
  assert.equal(bp.body.lint.ok, false);
  await json(base, LB + "/restate-scope/review", { method: "POST", headers: reviewer, body: { version: bp.body.lesson.version, verdict: "approve" } });
  assert.equal((await json(base, LB + "/restate-scope/publish", { method: "POST", headers: dot })).body.error, "YAEL_LESSON_LINT");

  const errors = [];
  const watch = page => { page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error" && !/401|404/.test(m.text())) errors.push(m.text()); }); };
  // 4. the owner sees the draft list and the banner, with a lint error and no publish
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
    const [name, ...v] = cookie.split("=");
    await ctx.addCookies([{ name, value: v.join("="), url: base, httpOnly: true, sameSite: "Lax" }]);
    const page = await ctx.newPage(); watch(page);
    await page.goto(base + "/yael#lessons");
    await page.locator(".drafts a[href='/yael#draft=restate-scope']").waitFor();
    await page.locator(".drafts a[href='/yael#draft=restate-scope']").click();
    await page.locator(".draft-banner").waitFor();
    assert.match(await page.locator(".draft-banner").innerText(), /Ошибок проверки: 1/);
    assert.equal(await page.getByRole("button", { name: /Одобрить и опубликовать/ }).isDisabled(), true);
    if (out) await page.screenshot({ path: path.join(out, "yael-lessons-owner-draft.png"), fullPage: false });
    // progress of a signed-in learner reaches the account
    await page.goto(base + "/yael#lesson=logic-cause/guided");
    await page.locator(".lesson-page .opt").first().click();
    await page.waitForTimeout(1800);
    const prog = await ctx.request.get(base + "/api/yael/lesson-progress");
    assert.equal(Object.keys((await prog.json()).progress["logic-cause"].answers).length, 1);
    await ctx.close();
  }
  // 5. a guest walks a lesson on a phone and a desktop
  for (const width of [390, 1280]) {
    const ctx = await browser.newContext({ viewport: { width, height: 850 }, serviceWorkers: "block" });
    const page = await ctx.newPage(); watch(page);
    await page.goto(base + "/yael#lesson=restate-roles");
    await page.locator(".lesson-page h1").waitFor();
    for (const stage of ["idea", "worked", "guided", "practice", "check", "summary"]) {
      await page.goto(base + "/yael#lesson=restate-roles/" + stage);
      await page.locator(`.lesson-page[data-stage=${stage}]`).waitFor();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
      assert.ok(overflow <= 1, stage + " overflows by " + overflow + "px at " + width);
    }
    if (out) await page.screenshot({ path: path.join(out, "yael-lessons-summary-" + width + ".png"), fullPage: false });
    await page.goto(base + "/yael/lesson/02");
    await page.waitForURL(/#lesson=restate-scope/);
    await ctx.close();
  }
  // 6. every word of a question explains itself: «אף» of «אף על פי ש־» (lesson 1, «Сам») shows the expression;
  //    a mastered lesson is taken again from the lesson page (3.11.963)
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 850 }, serviceWorkers: "block" });
    const page = await ctx.newPage(); watch(page);
    await page.goto(base + "/yael#lesson=start/practice");
    const item = page.locator(".litem", { hasText: "אף על פי" }).first();
    await item.locator(".chip.ctx").click();
    await item.locator(".stem button.w", { hasText: /^אף$/ }).waitFor();
    await item.locator(".stem button.w", { hasText: /^אף$/ }).click();
    const card = page.locator("dialog[open]");
    assert.match(await card.innerText(), /אף על פי ש» — хотя/);
    assert.equal(await card.locator("p bdi[dir=rtl]", { hasText: "אף על פי ש" }).count(), 1, "the Hebrew of a gloss is isolated (bidi)");
    if (out) await page.screenshot({ path: path.join(out, "yael-lessons-word-card.png"), fullPage: false });
    await card.getByRole("button", { name: "Закрыть" }).click();
    await page.goto(base + "/yael#lesson=start/summary");
    await page.locator(".lesson-done").waitFor();
    await page.getByRole("button", { name: /Пройти заново/ }).click();
    if (out) await page.screenshot({ path: path.join(out, "yael-lessons-take-again.png"), fullPage: false });
    await page.getByRole("button", { name: /Да, пройти заново/ }).click();
    await page.locator(".lesson-page[data-stage=why]").waitFor();
    assert.equal(await page.locator(".lesson-done").count(), 0);
    await page.goto(base + "/yael#lessons");
    await page.locator(".course-lesson").first().waitFor();
    assert.doesNotMatch(await page.locator(".course-lesson").first().innerText(), /Освоено/);
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS lessons v2.1: draft → independent review → publish, lint gate, owner preview, account progress, phone + desktop walk, word glosses, take a lesson again");
}

async function main() {
  const out = process.argv[2] && path.resolve(process.argv[2]);
  if (out) fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-yael-lessons-smoke-"));
  const secret = "temporary-qa-owner-with-no-production-authority";
  const child = spawn(process.execPath, ["-e", SMOKE_SERVER_BOOTSTRAP], { cwd: ROOT, stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: { ...smokeServerEnv(dir, 0), AUTH_BOOTSTRAP_SECRET: secret, YAEL_BETA_MODE: "enabled" } });
  let logs = "";
  for (const s of [child.stdout, child.stderr]) s.on("data", x => { logs = (logs + x.toString()).slice(-6000); });
  const stopped = new Promise(r => { child.once("exit", r); child.once("error", r); });
  const browser = await chromium.launch({ headless: true });
  try {
    const base = "http://127.0.0.1:" + await waitForSmokeServer(child, 30000);
    await waitForSmokeHealth(base, { timeoutMs: 30000 });
    await checks(browser, base, secret, out);
  } catch (err) { console.error(logs); throw err; }
  finally {
    await browser.close();
    if (child.exitCode === null && child.signalCode === null) { child.kill("SIGTERM"); await Promise.race([stopped, new Promise(r => setTimeout(r, 3000))]); if (child.exitCode === null) child.kill("SIGKILL"); }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 });
  }
}
main().catch(e => { console.error(e); process.exitCode = 1; });
