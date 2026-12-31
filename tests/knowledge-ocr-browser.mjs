// Offline browser acceptance. Run: node tests/knowledge-ocr-browser.mjs <local model directory>.
// Requires Python, PyMuPDF, Pillow, Arial, Chromium, and only the selected local heb_rivok.traineddata model.
import { chromium } from "playwright";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join,resolve } from "node:path";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";

const require = createRequire(import.meta.url);
const model = join(resolve(process.argv[2]), "heb_rivok.traineddata");
const pdf = execFileSync(process.env.PYTHON || "python", ["-B","-c",[
  "import runpy,sys,fitz",
  "sample=runpy.run_path('tests/knowledge-ocr-raster.py')['make_sample']('arial.ttf')",
  "doc=fitz.open(stream=sample,filetype='pdf')",
  "assert len(doc)==2 and all(not p.get_text().strip() for p in doc)",
  "sys.stdout.buffer.write(sample)"
].join("\n")], {maxBuffer:8*1024*1024, windowsHide:true});
const sample = {name:"two-pages.pdf",mimeType:"application/pdf",buffer:pdf};
const vendor = new Map([
  ["/vendor/study-pdf/4.10.38/pdf.min.mjs","pdfjs-dist/legacy/build/pdf.min.mjs"],
  ["/vendor/study-pdf/4.10.38/pdf.worker.min.mjs","pdfjs-dist/legacy/build/pdf.worker.min.mjs"],
  ["/knowledge-vendor/ocr/worker.min.js","tesseract.js/dist/worker.min.js"],
  ["/knowledge-vendor/ocr/tesseract-core-lstm.wasm.js","tesseract.js-core/tesseract-core-lstm.wasm.js"]
]);
const observed = [];
const app = createServer((req,res) => {
  const path = req.url.split("?")[0];
  observed.push(req.method + " " + req.url);
  res.setHeader("Content-Security-Policy","default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'");
  if (path === "/api/auth/me") return res.writeHead(200,{"Content-Type":"application/json"}).end('{"user":{"id":"test-reader"}}');
  const type = path.endsWith(".css") ? "text/css" : path.endsWith(".html") ? "text/html" : "text/javascript";
  res.setHeader("Content-Type",type);
  if (vendor.has(path)) return res.end(readFileSync(require.resolve(vendor.get(path))));
  if (/^\/(?:knowledge\.html|css\/knowledge(?:-lesson)?\.css|js\/(?:atlas-search\.js|knowledge\/[a-z-]+\.mjs))$/.test(path)) {
    return res.end(readFileSync("public" + path));
  }
  res.writeHead(404).end();
});
await new Promise(resolve => app.listen(0,"127.0.0.1",resolve));
let browser;
try {
  browser = await chromium.launch({channel:process.env.LP_CHROME_CHANNEL || "chromium"});
  const context = await browser.newContext();
  const origin = "http://127.0.0.1:" + app.address().port;
  const external = [];
  await context.route("**/*",route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && route.request().method() === "GET") return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror",e => console.error(e.message));
  await page.goto(origin + "/knowledge-classic.html");
  await page.locator("#pickFiles").waitFor();
  const select = async id => {
    const event = page.waitForEvent("filechooser");
    await page.click(id);
    await (await event).setFiles(sample);
    await page.waitForFunction(() => !document.querySelector("#manage").disabled && !document.querySelector("#catalog").hidden);
  };
  await select("#pickFiles");
  await page.locator("#results .warn").waitFor();
  assert.match(await page.innerText("#results .warn"),/2/);
  assert.ok(!observed.some(s => s.includes("/ocr/")));
  await page.click("#manage");
  await page.click("[data-t=ocr]");
  await page.setInputFiles("#ocrFiles",model);
  assert.equal(await page.innerText("#languages"),"heb_rivok");
  await select("#newFiles");
  assert.equal(await page.locator("#results .warn").count(),0,await page.innerText("#results"));
  const restored = await page.evaluate(async () => {
    const db = await import("/js/knowledge/db.mjs");
    const {backup} = await import("/js/knowledge/backup.mjs");
    const source = await db.open("test-reader");
    const blob = await backup(source,"test-reader");
    const body = await new Response(blob.stream().pipeThrough(new DecompressionStream("gzip"))).text();
    source.close();
    return body.trim().split("\n").map(line => JSON.parse(line)).filter(v => v.ocr).map(v => v.ocr);
  });
  assert.deepEqual(restored,[["heb_rivok"],["heb_rivok"]]);
  const samples = [["ספרייה מקומית","472815"],["תעשיית הנייר","936254"]];
  const hashes = new Set();
  for (const [i,[phrase,number]] of samples.entries()) {
    await page.fill("#query",number);
    await page.press("#query","Enter");
    await page.locator("#results article").filter({hasText:number}).locator(".open").click();
    await page.locator("#reader[open]").waitFor();
    const text = (await page.innerText("#passage")).replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g,"");
    assert.ok(text.includes(phrase) && text.includes(number) && !text.includes(samples[1-i][1]),text);
    assert.ok(text.includes("מחקר איכות המוצר בישראל"),text);
    assert.ok((await page.innerText("#locator")).includes((i+1) + " / 2"));
    await page.click("#original");
    await page.locator("#pdf:not([hidden])").waitFor();
    hashes.add(await page.locator("#pdf").evaluate(async c => {
      const pixels = c.getContext("2d").getImageData(0,0,c.width,c.height).data;
      return [...new Uint8Array(await crypto.subtle.digest("SHA-256",pixels))].join(".");
    }));
    await page.click("#reader [data-close]");
  }
  assert.equal(hashes.size,2);
  assert.deepEqual(external,[]);
  assert.ok(observed.every(s => s.startsWith("GET ") && !/traineddata|two-pages|472815|936254/.test(s)));
  console.log("Offline Hebrew OCR: missing → local model, two page references, markers, two originals and no upload OK");
} finally {
  await browser?.close();
  app.close();
}
