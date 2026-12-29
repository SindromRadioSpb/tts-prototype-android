import { test } from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { extract } from "../public/js/knowledge/extract.mjs";

const input = (body, ext) => new File([body], "test." + ext);
async function pack(entries, ext, compression = "DEFLATE") {
  const zip = new JSZip();
  for (const [name, text] of Object.entries(entries)) zip.file(name, text);
  return input(await zip.generateAsync({ type: "uint8array", compression }), ext);
}

test("TXT preserves maqaf, marks, whitespace, blank-line offsets and UTF-16 chunks", async () => {
  const body = "  בקרת־איכות סֵפֶר  \r\n\r\n" + "א".repeat(8191) + "🗺️abc";
  for (const data of [body, Buffer.from("\ufeff" + body, "utf16le")]) {
    const { pages } = await extract(input(data, "TXT"));
    assert.deepEqual(pages.map(p => p.anchor), ["txt:1", "txt:3", "txt:3:8191"]);
    assert.equal(pages[0].text, "  בקרת־איכות סֵפֶר  ");
    assert.equal(pages[1].text + pages[2].text, body.split("\r\n")[2]);
    assert.deepEqual((await extract(input(data, "TXT"))).pages, pages);
  }
});

test("HTML entities and sections are text only, hidden/executable blocks omitted", async () => {
  const file = input('<title>A &amp; B</title><meta name="author" content="Имя"><h1>Глава</h1>' +
    '<script>secret()</script><style>private</style><p>מֵסַב&nbsp;&amp; <b>мир</b><br>next</p>' +
    '<p hidden>invisible</p><iframe src="https://invalid.example/">raw</iframe>', "html");
  const { metadata, pages } = await extract(file);
  assert.deepEqual(metadata, { title:"A & B", author:"Имя" });
  assert.deepEqual(pages[1], { chapter:"Глава", anchor:"html:2", text:"מֵסַב\u00a0& мир\nnext" });
  assert.equal(pages.length, 2);
});

test("DOCX retains paragraph numbers including empty paragraphs, table order, runs and hard breaks", async () => {
  const docx = await pack({
    "word/document.xml": "<w:document><w:p/><w:tbl><w:tc><w:p><w:r><w:t>בקרת</w:t></w:r>" +
      "<w:r><w:t>־איכות</w:t><w:tab/><w:t>&#x5D0;</w:t></w:r></w:p></w:tc></w:tbl>" +
      "<w:p><w:t>A</w:t><w:br/><w:t>B</w:t></w:p></w:document>",
    "docProps/core.xml": "<cp:coreProperties><dc:title>Книга</dc:title><dc:creator>И.</dc:creator></cp:coreProperties>"
  }, "docx");
  const { metadata, pages } = await extract(docx);
  assert.deepEqual(metadata, { title: "Книга", author: "И." });
  assert.deepEqual(pages, [
    { anchor: "docx:2", text: "בקרת־איכות\tא" }, { anchor: "docx:3", text: "A\nB" }
  ]);
});

test("EPUB reads spine order, metadata, relative paths and external targets without following them", async () => {
  const file = await pack({
    "META-INF/container.xml": '<container><rootfile full-path="OPS/my.opf"/></container>',
    "OPS/my.opf": '<package><metadata><dc:title>Story</dc:title><dc:identifier>urn:isbn:1234567890</dc:identifier></metadata>' +
      '<manifest><item id="a" href="../A%20A.xhtml" media-type="application/xhtml+xml"/>' +
      '<item id="b" href="b.xhtml" media-type="application/xhtml+xml"/>' +
      '<item id="remote" href="https://invalid.example/" media-type="text/html"/></manifest>' +
      '<spine><itemref idref="b"/><itemref idref="remote"/><itemref idref="a"/></spine></package>',
    "A A.xhtml": "<body><p>Second</p></body>",
    "OPS/b.xhtml": "<title>Not title</title><body><p>First</p></body>"
  }, "epub", "STORE");
  const ticks = [];
  const result = await extract(file, { onProgress: (...pair) => ticks.push(pair) });
  assert.deepEqual(result.metadata, { title: "Story", isbn: "1234567890" });
  assert.deepEqual(result.pages, [
    { anchor: "epub:1:1", text: "First" }, { anchor: "epub:3:1", text: "Second" }
  ]);
  assert.deepEqual(result.warnings, ["partial-text"]);
  assert.deepEqual(ticks.at(-1), [3,3]);
});

test("Rejects broken archives, inflated streams exceeding claimed size, unsupported text and cancellations", async () => {
  await assert.rejects(extract(input("invalid", "docx")), /invalid-archive/);
  await assert.rejects(extract(input(new Uint8Array([0xff]), "txt")), /unsupported-encoding/);
  const archive = await pack({ "word/document.xml": "<w:p><w:t>" + "x".repeat(100000) + "</w:t></w:p>" }, "docx");
  const bytes = Buffer.from(await archive.arrayBuffer());
  bytes.writeUInt32LE(10, bytes.lastIndexOf("PK\x01\x02") + 24);
  await assert.rejects(extract(input(bytes, "docx")), /too-large/);
  await assert.rejects(extract(input("test", "txt"), {signal: AbortSignal.abort()}), {name: "AbortError"});
});
