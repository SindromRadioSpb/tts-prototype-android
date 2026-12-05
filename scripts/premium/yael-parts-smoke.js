"use strict";
// YAEL timed exam in parts (docs/planning/YAEL_EXAM_BLUEPRINT.md §1): a fresh temporary SQLite and a loopback app.
// dot uploads an exam of two parts with a line-numbered passage; a guest runs it on a phone — part 1 only, finishes it
// early, part 2 shows the passage by printed lines; the part clock runs out (fake browser clock) and the next part
// opens; an account attempt keeps the schedule on the server and locks a closed part.
// Usage: node scripts/premium/yael-parts-smoke.js [screenshot-dir]
const assert = require("node:assert/strict");
const fs = require("node:fs"), os = require("node:os"), path = require("node:path");
const { spawn } = require("node:child_process");
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || "playwright");
const { smokeServerEnv, SMOKE_SERVER_BOOTSTRAP, waitForSmokeServer, waitForSmokeHealth } = require("../smoke-server-env");

const ROOT = path.resolve(__dirname, "..", "..");
const item = (stem, ru, skill, key = 1) => ({
  stem, stem_ru: ru, skill, correct: key,
  options: [{ he: "אבל", ru: "но" }, { he: "לכן", ru: "поэтому" }, { he: "אילו", ru: "если бы" }, { he: "כדי", ru: "чтобы" }],
  why: ["Здесь нужна причина, а не контраст.", "Верно: второе следует из первого.", "Это нереальное условие, не следствие.", "Это цель, а не следствие."],
});
const lines = ["העירייה פתחה השנה ספרייה חדשה", "במרכז השכונה, ליד בית הספר.", "בספרייה יש חדר שקט ללימוד",
  "ופינה לילדים עם משחקים.", "בשבוע הראשון הגיעו מאות תושבים.", "רבים מהם ביקשו שעות פתיחה",
  "ארוכות יותר בערב.", "העירייה הבטיחה לבדוק את הבקשה."];
const EXAM = {
  slug: "mock-parts-qa", kind: "mock", level: 2, title: { ru: "Полный экзамен QA" }, part_minutes: 20,
  glossary: { "המבחן": "экзамен", "העירייה": "мэрия", "פתחה": "открыла", "ספרייה": "библиотека", "חדשה": "новая", "במרכז": "в центре",
    "השכונה": "района", "חדר": "комната", "שקט": "тихая", "ללימוד": "для учёбы", "ופינה": "и уголок", "לילדים": "для детей",
    "משחקים": "игры", "הראשון": "первую", "הגיעו": "пришли", "מאות": "сотни", "תושבים": "жителей", "מהם": "из них", "ביקשו": "просили",
    "שעות": "часы", "פתיחה": "работы", "ארוכות": "длинные", "בערב": "вечером", "הבטיחה": "обещала", "לבדוק": "проверить", "הבקשה": "просьбу",
    "בספרייה": "в библиотеке", "הגשם": "дождь", "ירד": "шёл", "נשארנו": "мы остались", "בבית": "дома", "מה": "что", "ביקשו התושבים": "о чём просили жители",
    "שעות פתיחה ארוכות": "долгие часы работы", "ספרים": "книги", "חדשים": "новые", "יותר": "больше", "חניה": "парковка", "בערב?": "вечером", "לפי": "согласно", "שורות": "строкам" },
  sections: [
    { kind: "C", part: 1, items: [item("הגשם ירד כל היום, ___ נשארנו בבית.", "Дождь шёл весь день, ___ мы остались дома.", "cause"),
      item("ירד גשם, ___ נשארנו בבית.", "Шёл дождь, ___ мы остались дома.", "cause")] },
    { kind: "G", part: 2, numbering: "lines", passage: lines.map((he, i) => ({ he, ru: "", ...(i === 4 ? { para: true } : {}) })),
      items: [{ stem: "לפי שורות 6–7, מה ביקשו התושבים?", stem_ru: "Согласно строкам 6–7, о чём просили жители?", skill: "evidence", correct: 2, evidence: [6, 7],
        options: [{ he: "ספרים חדשים", ru: "новые книги" }, { he: "חדר שקט", ru: "тихую комнату" }, { he: "שעות פתיחה ארוכות", ru: "долгие часы работы" }, { he: "חניה", ru: "парковку" }],
        why: ["О книгах в тексте не сказано.", "Комната уже есть (строка 3).", "Верно: строки 6–7.", "О парковке не сказано."] }] },
  ],
  writing: { he: "כתבו חיבור קצר.", ru: "Напишите короткое сочинение.", minutes: 15 },
};

async function json(base, url, { method = "GET", headers = {}, body } = {}) {
  const r = await fetch(base + url, { method, headers: { ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...headers }, body: body !== undefined ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => null) };
}

async function checks(browser, base, secret, out) {
  const login = await fetch(base + "/api/auth/bootstrap-login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ secret }) });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const me = await json(base, "/api/auth/me", { headers: { cookie } });
  const owner = { cookie, "x-lp-csrf": me.body.csrf, origin: base };
  const key = (await json(base, "/api/news/editor/editors", { method: "POST", headers: owner, body: { label: "dot" } })).body.key;
  const put = await json(base, "/api/corpora/dot/editor/yael/exams", { method: "PUT", headers: { authorization: "Bearer " + key }, body: EXAM });
  assert.equal(put.status, 200, JSON.stringify(put.body));
  assert.equal(put.body.exam.minutes, 55);
  const errors = [];
  const watch = page => { page.on("pageerror", e => errors.push(String(e))); page.on("console", m => { if (m.type() === "error" && !/401|404/.test(m.text())) errors.push(m.text()); }); };

  // 1. guest on a phone: part 1 only → finish it early → part 2 with the passage by lines → the clock runs out
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 850 }, serviceWorkers: "block" });
    const page = await ctx.newPage(); watch(page);
    await page.clock.install();
    await page.goto(base + "/yael#exam=mock-parts-qa");
    await page.locator("#exam-mock-parts-qa").getByRole("button", { name: "⏱ Экзамен" }).click();
    await page.locator("#opt-writing").check();
    await page.locator("dialog[open]").getByRole("button", { name: "Начать", exact: true }).click();
    await page.locator(".mode-chip", { hasText: "Раздел 1 из 2" }).waitFor();
    assert.equal(await page.locator(".tabs .tab").count(), 1, "only the blocks of part 1");
    assert.match(await page.locator(".timer").innerText(), /⏱ (20:00|19:5\d)/);
    await page.locator(".opt").nth(1).click();
    await page.getByRole("button", { name: "Закончить раздел →" }).first().click();
    await page.locator("dialog[open]").getByRole("button", { name: "Закончить раздел" }).click();
    await page.locator(".mode-chip", { hasText: "Раздел 2 из 2" }).waitFor();
    assert.equal(await page.locator(".pline.by-line").count(), 8);
    assert.equal(await page.locator(".pline.by-line.para").count(), 1);
    assert.equal(await page.locator(".pline.by-line.n5 .no").innerText(), "5");
    // 3.11.966: on a phone the printed lines flow as paragraphs with small line markers
    assert.equal(await page.locator(".pline.by-line").first().evaluate(e => getComputedStyle(e).display), "inline");
    assert.equal(await page.locator(".plines.by-lines").evaluate(e => getComputedStyle(e).direction), "rtl");
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - innerWidth);
    assert.ok(overflow <= 1, "part 2 overflows by " + overflow + "px");
    if (out) await page.screenshot({ path: path.join(out, "yael-parts-part2.png"), fullPage: false });
    await page.clock.fastForward("20:05");
    await page.locator("dialog[open]", { hasText: "Время вышло: раздел 2" }).waitFor();
    await page.locator("dialog[open]").getByRole("button", { name: "Дальше" }).click();
    await page.locator(".mode-chip", { hasText: "Сочинение" }).waitFor();
    assert.equal(await page.locator("textarea.essay").count(), 1);
    if (out) await page.screenshot({ path: path.join(out, "yael-parts-essay.png"), fullPage: false });
    await page.clock.fastForward("15:05");
    await page.locator(".runner h1", { hasText: "Результат" }).waitFor({ timeout: 15000 });
    await ctx.close();
  }
  // 2. an account attempt: the server keeps the schedule and locks a closed part
  {
    const a = (await json(base, "/api/yael/attempts", { method: "POST", headers: owner, body: { exam: "mock-parts-qa", mode: "exam", withWriting: true } })).body.attempt;
    assert.deepEqual(a.parts.map(p => p.id), ["P1", "P2", "W"]);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
    const [name, ...v] = cookie.split("=");
    await ctx.addCookies([{ name, value: v.join("="), url: base, httpOnly: true, sameSite: "Lax" }]);
    const page = await ctx.newPage(); watch(page);
    await page.goto(base + "/yael/attempt/" + a.id);
    await page.locator(".mode-chip", { hasText: "Раздел 1 из 2" }).waitFor();
    await page.locator(".opt").nth(1).click();
    await page.waitForTimeout(900);
    await page.getByRole("button", { name: "Закончить раздел →" }).first().click();
    await page.locator("dialog[open]").getByRole("button", { name: "Закончить раздел" }).click();
    await page.locator(".mode-chip", { hasText: "Раздел 2 из 2" }).waitFor();
    if (out) await page.screenshot({ path: path.join(out, "yael-parts-desktop.png"), fullPage: false });
    const r = (await json(base, "/api/yael/attempts/" + a.id, { headers: owner })).body.attempt;
    assert.equal(r.parts[0].closed, true);
    assert.equal(r.answers.C01, 1);
    const w = await json(base, "/api/yael/attempts/" + a.id, { method: "PATCH", headers: owner, body: { revision: r.revision, answers: { C01: 0, C02: 1 }, essay: "" } });
    assert.equal(w.body.attempt.answers.C01, 1, "a closed part keeps its answer");
    assert.equal(w.body.attempt.answers.C02, undefined, "a closed part takes no new answer");
    await ctx.close();
  }
  // 4. practice on a phone: the range in the stem reads 6–7 left to right; the support of lines 6–7 is one box
  {
    const ctx = await browser.newContext({ viewport: { width: 390, height: 850 }, serviceWorkers: "block" });
    const page = await ctx.newPage(); watch(page);
    await page.goto(base + "/yael#exam=mock-parts-qa");
    await page.locator("#exam-mock-parts-qa").getByRole("button", { name: /Тренировка/ }).click();
    await page.locator("dialog[open]").getByRole("button", { name: /Начать/ }).first().click();
    await page.locator(".tabs .tab").nth(1).click();
    const six = page.locator(".stem .w", { hasText: /^6$/ }), seven = page.locator(".stem .w", { hasText: /^7$/ });
    const [x6, x7] = [await six.boundingBox(), await seven.boundingBox()];
    assert.ok(x6.x < x7.x, "the range shows 6–7, not 7–6");
    await page.locator(".opt").nth(2).click();
    await page.getByRole("button", { name: "Проверить" }).click();
    await page.locator(".feedback").waitFor();
    assert.deepEqual(await page.locator(".feedback .evidence .lbl").allInnerTexts(), ["Опора в тексте · строки 6–7"]);
    if (out) await page.locator(".feedback").screenshot({ path: path.join(out, "yael-parts-evidence.png") });
    if (out) await page.screenshot({ path: path.join(out, "yael-parts-phone-practice.png"), fullPage: true });
    await ctx.close();
  }
  // 3. an exam without parts keeps one clock and every block at once (the format before 3.11.965)
  {
    const PLAIN = { ...EXAM, slug: "mock-plain-qa", minutes: 30, part_minutes: undefined, sections: EXAM.sections.map(({ part, ...s }) => s) };
    assert.equal((await json(base, "/api/corpora/dot/editor/yael/exams", { method: "PUT", headers: { authorization: "Bearer " + key }, body: PLAIN })).status, 200);
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 850 }, serviceWorkers: "block" });
    const page = await ctx.newPage(); watch(page);
    await page.goto(base + "/yael#exam=mock-plain-qa");
    await page.locator("#exam-mock-plain-qa").getByRole("button", { name: "⏱ Экзамен" }).click();
    await page.locator("dialog[open]").getByRole("button", { name: "Начать", exact: true }).click();
    await page.locator(".mode-chip", { hasText: "Экзамен" }).waitFor();
    assert.equal(await page.locator(".tabs .tab").count(), 2);
    assert.match(await page.locator(".timer").innerText(), /(30:00|29:5\d)/);
    assert.equal(await page.getByRole("button", { name: "Закончить раздел →" }).count(), 0);
    await ctx.close();
  }
  assert.deepEqual(errors, []);
  console.log("PASS YAEL parts: per-part clock, early finish, timeout → next part → essay → result, line-numbered passage, server lock, plain exam unchanged, phone flow, ranges, grouped support");
}

async function main() {
  const out = process.argv[2] && path.resolve(process.argv[2]);
  if (out) fs.mkdirSync(out, { recursive: true });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lp-yael-parts-smoke-"));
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
