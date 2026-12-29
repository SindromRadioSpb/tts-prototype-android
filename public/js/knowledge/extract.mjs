// Executed in a dedicated module worker. No URLs from a document are fetched.
import { archive, decode } from "./extract-archive.mjs";
import { Parser } from "./extract-parser.mjs";

const MiB = 1024 * 1024;
function parse(text, handlers, xml = true) {
  let depth = 0;
  const parser = new Parser({
    ...handlers,
    onopentag(name, attrs) {
      if (++depth > 256) throw Error("too-deep");
      handlers.onopentag?.(name, attrs);
    },
    onclosetag(name) {
      depth--;
      handlers.onclosetag?.(name);
    },
  }, { xmlMode: xml, recognizeSelfClosing: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
  parser.end(text);
}

function field(meta, key, value) {
  if (!key || Object.hasOwn(meta, key) || !value?.trim()) return;
  meta[key] = value.trim().slice(0, key === "summary" ? 2048 : 512);
}

function bookFields(xml, meta, open) {
  const fields = new Map([
    ["dc:title","title"], ["dc:creator","author"], ["dc:publisher","publisher"],
    ["dc:description","summary"], ["dc:subject","topic"], ["dc:rights","rights"],
    ["dc:language","language"], ["cp:keywords","topic"]
  ]);
  let tag = "", text = "";
  parse(xml, {
    onopentag(name, attrs) {
      open?.(name, attrs);
      if (name.startsWith("dc:") || name === "cp:keywords") {
        tag = name;
        text = "";
      }
    },
    ontext(chunk) { if (tag && text.length < 2048) text += chunk; },
    onclosetag(name) {
      if (!tag || tag !== name) return;
      if (tag === "dc:date" && /^\d{4}(?:-\d\d(?:-\d\d)?)?$/.test(text.trim())) {
        field(meta, "year", text.trim().slice(0, 4));
      } else if (tag === "dc:identifier" && /^(urn:)?isbn:/i.test(text.trim())) {
        field(meta, "isbn", text.trim().split(":").at(-1));
      } else {
        field(meta, fields.get(name), text);
      }
      tag = "";
    },
  });
}

function htmlPages(source, meta, add, spine = null) {
  const block = /^(?:p|div|h[1-6]|li|td|th|tr|section|article|hr|blockquote|pre|main|aside|figure|figcaption|header|footer|address|dt|dd)$/;
  let skip = 0, readingTitle = false, title = "", heading = false, chapter;
  let paragraph = 0, text = "";
  function flush() {
    if (text.trim()) {
      if (heading) chapter = text.trim().slice(0, 200);
      const anchor = (spine == null ? "html:" : "epub:" + spine + ":") + (++paragraph);
      add({ text, anchor, ...(chapter ? { chapter } : {}) });
    }
    text = "";
  }
  parse(source, {
    onopentag(tag, attrs) {
      if (skip || /^(script|style|template|iframe|noscript|object|svg|canvas|audio|video)$/.test(tag) ||
          Object.hasOwn(attrs, "hidden") || attrs["aria-hidden"] === "true") { skip++; return; }
      if (tag === "title") readingTitle = true;
      if (tag === "meta" && spine == null) {
        const key = attrs.name?.toLowerCase();
        if (key === "author" || key === "description" || key === "keywords") {
          field(meta, key === "description" ? "summary" : key === "keywords" ? "topic" : "author", attrs.content);
        }
      }
      if (block.test(tag)) flush();
      if (/^h[1-3]$/.test(tag)) heading = true;
      if (tag === "br") text += "\n";
    },
    ontext(chunk) {
      if (skip) return;
      if (readingTitle) {
        if (title.length < 512) title += chunk;
      } else text += chunk;
    },
    onclosetag(tag) {
      if (skip) { skip--; return; }
      if (tag === "title") {
        readingTitle = false;
        if (spine == null) field(meta, "title", title);
      }
      if (block.test(tag)) flush();
      if (/^h[1-3]$/.test(tag)) heading = false;
    }
  }, false);
  flush();
}

function docxPages(xml, add) {
  let paragraph = 0, inside = false, reading = false, text = "", chapter, heading;
  parse(xml, {
    onopentag(tag, attrs) {
      if (tag === "w:p") { inside = true; paragraph++; text = ""; heading = false; }
      if (!inside) return;
      if (tag === "w:pstyle" && /^heading[1-3]$/i.test(attrs["w:val"])) heading = true;
      if (tag === "w:t") reading = true;
      if (tag === "w:tab") text += "\t";
      if (tag === "w:br" || tag === "w:cr") text += "\n";
      if (tag === "w:nobreakhyphen") text += "\u2011";
    },
    ontext(chunk) { if (reading) text += chunk; },
    onclosetag(tag) {
      if (tag === "w:t") reading = false;
      if (tag !== "w:p" || !inside) return;
      if (heading && text.trim()) chapter = text.trim().slice(0, 200);
      add({ text, anchor: "docx:" + paragraph, ...(chapter ? { chapter } : {}) });
      inside = false;
    },
  });
}

function part(base, target) {
  const path = decodeURIComponent(target.split(/[?#]/, 1)[0]);
  if (!path || /[:\\\0]/.test(path) || path.startsWith("/")) throw Error("invalid-epub-link");
  const stack = base.split("/").slice(0, -1);
  for (const segment of path.split("/")) {
    if (segment === "..") {
      if (!stack.length) throw Error("invalid-epub-link");
      stack.pop();
    } else if (segment && segment !== ".") stack.push(segment);
  }
  return stack.join("/");
}

async function epubPages(read, metadata, add, onProgress, warnings) {
  let pkg;
  parse(await read("META-INF/container.xml"), {
    onopentag(tag, attrs) { if (tag === "rootfile") pkg ||= attrs["full-path"]; }
  });
  if (!pkg) throw Error("invalid-epub");
  const manifest = new Map(), spine = [];
  bookFields(await read(part("", pkg)), metadata, (name, attrs) => {
    if (name === "item") manifest.set(attrs.id, attrs);
    if (name === "itemref") spine.push(attrs.idref);
  });
  if (!spine.length || spine.length > 10000) throw Error("invalid-epub");
  for (const [i, id] of spine.entries()) {
    const item = manifest.get(id);
    if (!item?.href || !/^(?:application\/xhtml\+xml|text\/html)$/i.test(item["media-type"] || "") ||
        /^[a-z]+:|^\/\//i.test(item.href)) {
      warnings.add("partial-text");
    } else {
      htmlPages(await read(part(pkg, item.href)), metadata, add, i + 1);
    }
    onProgress?.(i + 1, spine.length);
  }
}

export async function extract(file, options = {}) {
  const { signal, onProgress } = options;
  signal?.throwIfAborted();
  const ext = file.name.split(".").at(-1).toLowerCase();
  if (file.size > (ext === "pdf" ? 256 : /^(docx|epub)$/.test(ext) ? 128 : 32) * MiB) throw Error("too-large");
  const bytes = new Uint8Array(await file.arrayBuffer());
  signal?.throwIfAborted();
  if (ext === "pdf") {
    const { pdfPages } = await import("./extract-pdf.mjs");
    return pdfPages(bytes, options);
  }

  const metadata = {}, pages = [], warnings = new Set();
  let chars = 0;
  function add(page) {
    signal?.throwIfAborted();
    if (!page.text.trim()) return;
    if ((chars += page.text.length) > 16 * MiB) throw Error("too-large");
    // Keep long single-line works navigable. Offsets use JS UTF-16 indexing.
    let start = 0;
    while (start < page.text.length) {
      if (pages.length >= 100000) throw Error("too-large");
      let end = Math.min(start + 8192, page.text.length);
      if (end < page.text.length) {
        const space = page.text.lastIndexOf(" ", end - 1);
        if (space > start + 6144) end = space + 1;
        else if (/[\ud800-\udbff]/.test(page.text[end - 1])) end--;
      }
      pages.push({ ...page, text: page.text.slice(start, end),
        anchor: page.anchor + (start ? ":" + start : "") });
      start = end;
    }
  }

  if (ext === "txt") {
    let n = 0;
    for (const row of decode(bytes).matchAll(/[^\r\n]*(?:\r\n?|\n|$)/g)) {
      add({ text: row[0].replace(/[\r\n]+$/, ""), anchor: "txt:" + (++n) });
    }
  } else if (ext === "html" || ext === "htm") {
    htmlPages(decode(bytes, true), metadata, add);
  } else if (ext === "docx") {
    const read = archive(bytes, signal);
    docxPages(await read("word/document.xml"), add);
    bookFields(await read("docProps/core.xml", true), metadata);
  } else if (ext === "epub") {
    await epubPages(archive(bytes, signal), metadata, add, onProgress, warnings);
  } else throw Error("unsupported-format");
  if (!pages.length) throw Error("no-text");
  if (ext !== "epub") onProgress?.(1, 1);
  return { metadata, pages, warnings: [...warnings] };
}
