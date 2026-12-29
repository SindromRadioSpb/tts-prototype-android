import { boundedBytes } from "./extract-archive.mjs";

// One short-lived, same-origin Tesseract worker per document, only after opt-in
// and a missing/unusable text layer. No model download or shared language cache.
export async function localOcr({ ocrLanguages, ocrFiles, signal }) {
  const codes = [...new Set(ocrLanguages)];
  if (!codes.length || codes.length > 4 || typeof OffscreenCanvas !== "function") throw Error("ocr-unavailable");
  if (codes.includes("heb_rivok") && codes.length !== 1) throw Error("ocr-error");
  const langs = [];
  const limit = 32 * 1024 * 1024;
  for (const code of codes) {
    const file = ocrFiles?.find(f => f.name.toLowerCase().replace(/\.gz$/, "") === code + ".traineddata");
    if (!/^(?:[a-z]{3}|heb_rivok)$/.test(code) || !file || file.size > limit) throw Error("ocr-unavailable");
    const input = file.stream();
    const stream = /\.gz$/i.test(file.name) ? input.pipeThrough(new DecompressionStream("gzip")) : input;
    const data = await boundedBytes(stream, limit, signal);
    if (code === "heb_rivok") {
      // Accept only the user-selected full int8 Rivok Hebrew 2.2 revision.
      if (data.length !== 5679029) throw Error("ocr-error");
      const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256",data));
      const digest = [...bytes].map(x => x.toString(16).padStart(2,"0")).join("");
      if (digest !== "48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e") throw Error("ocr-error");
    }
    // Tesseract 4+ traineddata: count then 64-bit component offsets, LSTM is 17.
    // Some malformed files otherwise initialize as an empty, unusable engine.
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const components = data.length >= 4 && view.getUint32(0, true);
    if (components < 18 || components > 64 || data.length < 4 + 8 * components) throw Error("ocr-error");
    const lstm = Number(view.getBigUint64(4 + 8 * 17, true));
    if (lstm < 4 + 8 * components || lstm >= data.length) throw Error("ocr-error");
    // Object form is intentional: passing language codes here enables remote
    // downloads in the library. Tesseract receives only the selected bytes.
    langs.push({ code, data });
  }
  const worker = new Worker("/knowledge-vendor/ocr/worker.min.js");
  let job = 0;
  async function call(action, payload) {
    signal?.throwIfAborted();
    const jobId = String(++job);
    let timer, abort;
    try {
      return await new Promise((resolve, reject) => {
        const fail = () => reject(Error("ocr-error"));
        abort = () => reject(signal.reason);
        signal?.addEventListener("abort", abort, { once: true });
        timer = setTimeout(fail, 90000);
        worker.onerror = fail;
        worker.onmessage = ({ data }) => {
          if (data.jobId !== jobId) return;
          if (data.status === "resolve") resolve(data.data);
          if (data.status === "reject") fail();
        };
        worker.postMessage({ action, payload, jobId, workerId: "local" });
      });
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  try {
    await call("load", { options: { lstmOnly: true, corePath: "/knowledge-vendor/ocr/tesseract-core-lstm.wasm.js" } });
    await call("loadLanguage", { langs, options: { cacheMethod: "none", gzip: false, lstmOnly: true } });
    await call("initialize", { langs: codes.join("+"), oem: 1 });
    // PSM.AUTO separates page numbers from nearby paragraphs and detects
    // independent columns instead of forcing the entire scan into one block.
    await call("setParameters", { params: { tessedit_pageseg_mode: "3", user_defined_dpi: "200" } });
    return {
      close: () => worker.terminate(),
      async read(page) {
        const { width, height } = page.getViewport({ scale: 1 });
        const scale = Math.min(200 / 72, 4096 / Math.max(width, height), Math.sqrt(8000000 / (width * height)));
        const viewport = page.getViewport({ scale });
        const canvas = new OffscreenCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
        const canvasContext = canvas.getContext("2d");
        await page.render({ canvasContext, viewport, annotationMode: 0 }).promise;
        const image = new Uint8Array(await (await canvas.convertToBlob()).arrayBuffer());
        const result = await call("recognize", { image, options: {}, output: { text: true } });
        return result.text;
      }
    };
  } catch (err) {
    worker.terminate();
    throw err;
  }
}
