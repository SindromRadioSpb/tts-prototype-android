const vendor = "/vendor/study-pdf/4.10.38/";

function usefulLayer(text) {
  const letters = text.match(/[\p{L}\p{N}]/gu)?.length || 0;
  const bad = text.match(/[\p{Co}\ufffd\u0000-\u0008\u000E-\u001F]/gu)?.length || 0;
  return letters > 0 && bad <= letters / 5 && !/^(?:\s*\(cid:\d+\))+\s*$/.test(text);
}

async function textLayer(page) {
  const stream = page.streamTextContent({ disableNormalization: true }).getReader();
  let text = "";
  try {
    for (;;) {
      const { value, done } = await stream.read();
      if (done) break;
      for (const item of value.items) {
        if (item.str == null) continue;
        text += item.str + (item.hasEOL ? "\n" : "");
        if (text.length > 512 * 1024) throw Error("too-large");
      }
    }
  } finally {
    await stream.cancel().catch(() => {});
  }
  return text;
}

function fields(info = {}) {
  const result = {};
  for (const [key, attr] of [["title", "Title"], ["author", "Author"], ["topic", "Subject"]]) {
    const value = info[attr];
    if (typeof value === "string" && value.trim()) result[key] = value.trim().slice(0, 400);
  }
  // CreationDate describes the file, not the publication.
  return result;
}

export async function pdfPages(data, options) {
  const { signal, onProgress, ocrLanguages = [] } = options;
  const { getDocument, PDFWorker, OPS } = await import(vendor + "pdf.min.mjs");
  signal?.throwIfAborted();
  // PDF.js normally expects window.location. Explicitly provide a nested worker
  // so it cannot fall back to binding its message handler to our index worker.
  const port = new Worker(vendor + "pdf.worker.min.mjs", { type: "module" });
  const worker = new PDFWorker({ port, verbosity: 0 });
  let abort, timer, ocr, task;
  const stop = new Promise((_, reject) => {
    abort = () => reject(signal.reason);
    signal?.addEventListener("abort", abort, { once: true });
    port.onerror = () => reject(Error("pdf-worker"));
  });
  function wait(promise, ms = 60000) {
    return Promise.race([promise, stop, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error("pdf-timeout")), ms);
    })]).finally(() => clearTimeout(timer));
  }
  try {
    task = getDocument({
      data, worker, verbosity: 0, isEvalSupported: false, disableFontFace: true,
      useSystemFonts: false, useWorkerFetch: false, enableXfa: false,
      maxImageSize: 32 * 1024 * 1024, canvasMaxAreaInBytes: 64 * 1024 * 1024,
      ownerDocument: {
        createElement(tag) {
          if (tag !== "canvas") throw Error("unsupported-pdf-element");
          return new OffscreenCanvas(1, 1);
        }
      }
    });
    const doc = await wait(task.promise);
    if (doc.numPages > 10000) throw Error("too-large");
    const metadata = fields((await wait(doc.getMetadata().catch(() => null)))?.info);
    const labels = await wait(doc.getPageLabels().catch(() => null));
    const pages = [], warnings = new Set();
    let chars = 0, ocrFailed = false;
    for (let physical = 1; physical <= doc.numPages; physical++) {
      await options.checkpoint?.();
      signal?.throwIfAborted();
      const entry = { text: "", physical, anchor: "pdf:" + physical };
      const label = labels?.[physical - 1]?.trim();
      if (label && /^[\p{L}\p{M}\p{N}. -]{1,32}$/u.test(label)) entry.printed = label;
      let page;
      try {
        page = await wait(doc.getPage(physical));
        entry.text = await wait(textLayer(page));
      } catch (err) {
        signal?.throwIfAborted();
        if (["pdf-timeout","pdf-worker","too-large"].includes(err.message)) throw err;
        warnings.add("unreadable-page");
      }
      // A scan can have an independently added page number. A number alone
      // does not prove a usable text layer when the page is an image.
      let numberOnImage = false;
      if (page && /^\s*[-–—]?\s*\d{1,6}\s*[-–—]?\s*$/.test(entry.text)) {
        const ops = await wait(page.getOperatorList().catch(() => null));
        numberOnImage = ops?.fnArray.some(op =>
          op === OPS.paintImageXObject || op === OPS.paintInlineImageXObject);
      }
      if (numberOnImage || !usefulLayer(entry.text)) {
        entry.needsOcr = true;
        if (page && ocrLanguages.length && !ocrFailed) {
          try {
            const { localOcr } = await import("./extract-ocr.mjs");
            ocr ||= await localOcr(options);
            const text = await wait(ocr.read(page), 120000);
            if (usefulLayer(text) && text.trim() !== entry.text.trim()) {
              entry.originalLayer = entry.text;
              entry.text = text;
              entry.ocr = [...ocrLanguages];
              delete entry.needsOcr;
            }
          } catch (err) {
            signal?.throwIfAborted();
            if (["pdf-timeout","pdf-worker"].includes(err.message)) throw err;
            warnings.add(err.message === "ocr-unavailable" ? "ocr-unavailable" : "ocr-error");
            ocrFailed = true;
          }
        }
        if (entry.needsOcr) warnings.add("needs-ocr");
      }
      page?.cleanup();
      if ((chars += entry.text.length + (entry.originalLayer?.length || 0)) > 16 * 1024 * 1024) throw Error("too-large");
      pages.push(entry);
      onProgress?.(physical, doc.numPages);
    }
    return { metadata, pages, warnings: [...warnings] };
  } finally {
    signal?.removeEventListener("abort", abort);
    ocr?.close();
    // Both ports belong only to this extraction, including abort/timeout paths.
    task?.destroy().catch(() => {});
    worker.destroy();
    port.terminate();
  }
}
