// node tests/knowledge-extract-browser.mjs. No model is installed or downloaded.
// Set LP_LOCAL_TESSERACT_ENG to an existing eng.traineddata file to run the OCR-positive case.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);

function sample(number = false) {
  // Page 2 is a bitmap with no text layer, enclosed by pages with valid text.
  const stream = str => "<< /Length " + str.length + " >>\nstream\n" + str + "\nendstream";
  const page = n => "<< /Type /Page /Parent 2 0 R /Contents " + n + " 0 R /MediaBox [0 0 300 130] " +
    "/Resources << /Font << /F1 6 0 R >> >> >>";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R /PageLabels << /Nums [0 << /S /D /St 7 >>] >> >>",
    "<< /Type /Pages /Kids [3 0 R 4 0 R 5 0 R] /Count 3 >>", page(7), page(8), page(9),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    stream("BT /F1 20 Tf 20 60 Td (First page) Tj ET"),
    stream("q 80 0 0 80 10 10 cm BI /W 2 /H 2 /BPC 8 /CS /G /F /AHx ID\nff0000ff>\nEI Q" + (number ? " BT /F1 10 Tf 20 8 Td (123) Tj ET" : "")),
    stream("BT /F1 20 Tf 20 60 Td (Final page) Tj ET"),
    "<< /Title (Sample) /Author (Tester) >>"
  ];
  let body = "%PDF-1.7\n";
  let offsets = "0000000000 65535 f \n";
  objects.forEach((obj, i) => {
    offsets += String(body.length).padStart(10, "0") + " 00000 n \n";
    body += (i + 1) + " 0 obj\n" + obj + "\nendobj\n";
  });
  const start = body.length;
  return body + "xref\n0 11\n" + offsets + "trailer\n<< /Size 11 /Root 1 0 R /Info 10 0 R >>\nstartxref\n" +
    start + "\n%%EOF";
}

const vendor = new Map([
  ["/vendor/study-pdf/4.10.38/pdf.min.mjs", "pdfjs-dist/legacy/build/pdf.min.mjs"],
  ["/vendor/study-pdf/4.10.38/pdf.worker.min.mjs", "pdfjs-dist/legacy/build/pdf.worker.min.mjs"],
  ["/knowledge-vendor/ocr/worker.min.js", "tesseract.js/dist/worker.min.js"],
  ["/knowledge-vendor/ocr/tesseract-core-lstm.wasm.js", "tesseract.js-core/tesseract-core-lstm.wasm.js"]
]);
const observed = [];
const app = createServer((req, res) => {
  observed.push(req.method + " " + req.url);
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'");
  if (req.url === "/") {
    res.setHeader("Content-Type","text/html");
    res.end("<!doctype html><title>Test</title>");
    return;
  }
  res.setHeader("Content-Type","text/javascript");
  if (vendor.has(req.url)) res.end(readFileSync(require.resolve(vendor.get(req.url))));
  else if (/^\/js\/knowledge\/extract(?:-[a-z]+)?\.mjs$/.test(req.url)) res.end(readFileSync("public" + req.url));
  else if (req.url === "/extract-test.mjs") res.end([
    'import { extract } from "/js/knowledge/extract.mjs";',
    'import { localOcr } from "/js/knowledge/extract-ocr.mjs";',
    'self.onmessage = async ({data}) => {',
    ' try {',
    '   if (data.canvas) {',
    '     const ocr = await localOcr(data.options);',
    '     const text = await ocr.read({getViewport: () => ({width:800,height:160}),',
    '       render: ({canvasContext:c}) => {c.fillStyle="white"; c.fillRect(0,0,800,160);',
    '       c.fillStyle="black"; c.font="76px sans-serif"; c.fillText("HELLO WORLD",30,105);return {promise:Promise.resolve()}}});',
    '     ocr.close(); postMessage({text});',
    '   } else postMessage(await extract(data.file,data.options));',
    ' } catch(e) { postMessage({error:e.name,stack:e.stack}); }',
    '};'
  ].join("\n"));
  else res.writeHead(404).end();
});
await new Promise(resolve => app.listen(0,"127.0.0.1",resolve));
let browser;
try {
  browser = await chromium.launch({channel: process.env.LP_CHROME_CHANNEL || "chromium"});
  const context = await browser.newContext();
  const origin = "http://127.0.0.1:" + app.address().port;
  const external = [];
  await context.route("**/*", route => {
    const url = route.request().url();
    if (new URL(url).origin === origin) return route.continue();
    external.push(url);
    return route.abort();
  });
  const page = await context.newPage();
  page.on("pageerror", err => console.error(err.message));
  await page.goto(origin);
  async function run(pdf, model, canvas=false) {
    return page.evaluate(({pdf,model,canvas}) => new Promise((resolve,reject) => {
      const worker = new Worker("/extract-test.mjs", {type:"module"});
      const timer = setTimeout(() => { worker.terminate(); reject(Error("timeout")); },30000);
      worker.onmessage = e => {clearTimeout(timer);worker.terminate();resolve(e.data);};
      worker.onerror = e => {clearTimeout(timer);worker.terminate();reject(Error(e.message));};
      const options = model == null ? {} : {ocrLanguages:["eng"],ocrFiles: model ?
        [new File([Uint8Array.from(atob(model), c => c.charCodeAt(0))],"eng.traineddata")] : []};
      worker.postMessage({file:new File([pdf],"sample.pdf"),options,canvas});
    }), {pdf,model,canvas});
  }
  const doc = await run(sample());
  assert.equal(doc.error, undefined, doc.stack);
  assert.deepEqual(doc.metadata, {title:"Sample", author:"Tester"});
  assert.deepEqual(doc.pages.map(p => [p.anchor,p.physical,p.printed,p.text.trim(),!!p.needsOcr]), [
    ["pdf:1",1,"7","First page",false],["pdf:2",2,"8","",true],["pdf:3",3,"9","Final page",false]
  ]);
  assert.deepEqual(doc.warnings, ["needs-ocr"]);
  assert.ok(!observed.some(line => line.includes("/ocr/")));
  const numeric = await run(sample(true));
  assert.equal(numeric.pages[1].text.trim(), "123");
  assert.equal(numeric.pages[1].needsOcr, true);
  assert.ok((await run("broken")).error);
  assert.ok((await run(sample(),"")).warnings.includes("ocr-unavailable"));
  assert.ok(!observed.some(line => line.includes("/ocr/")));
  const invalid = await run(sample(), Buffer.alloc(512).toString("base64"));
  assert.ok(invalid.warnings.includes("ocr-error"), JSON.stringify({invalid, observed}));
  assert.ok(!observed.some(line => line.includes("tesseract-core-lstm.wasm.js")));
  const model = process.env.LP_LOCAL_TESSERACT_ENG;
  if (model) {
    const data = readFileSync(model).toString("base64");
    const result = await run("", data, true);
    assert.match(result.text, /HELLO WORLD/i);
    const scan = await run(sample(), data);
    assert.ok(!scan.warnings.includes("ocr-error"));
  }
  assert.deepEqual(external,[]);
  assert.ok(observed.every(line => line.startsWith("GET ") && !/traineddata/.test(line)));
  console.log("PDF pages, labels, scanner fallback, local OCR errors, no upload: OK. Positive OCR:", model ? "OK" : "no local model supplied");
} finally {
  await browser?.close();
  app.close();
}
