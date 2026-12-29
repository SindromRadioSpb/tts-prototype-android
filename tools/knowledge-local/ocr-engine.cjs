"use strict";
// One persistent Tesseract.js LSTM worker. Receive PGM rasters on stdin; send replies
// only to the private coordinator pipe, never to a terminal or a log.
const { createHash } = require("node:crypto");
const { readFileSync } = require("node:fs");
const { resolve, join } = require("node:path");
const { createWorker, OEM, PSM } = require("tesseract.js");

const official = Object.freeze({
  heb_rivok: "48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e",
  heb: "11f9e43ab227f786352a50f75c94c2e9906f1baba86d93276da19da7ce0904db",
  eng: "7d4322bd2a7749724879683fc3912cb542f19906c83bcc1a52132556427170b2",
  rus: "e16e5e036cce1d9ec2b00063cf8b54472625b9e14d893a169e2b0dedeb4df225",
});
async function run() {
  if (process.stdin.isTTY || process.stdout.isTTY || !process.argv[2]) throw Error("pipe-only");
  const langPath = resolve(process.argv[2]);
  const langs = (process.argv[3] || "heb_rivok").split("+");
  if (langs.includes("heb_rivok") && langs.length !== 1) throw Error("rivok-only");
  if (!langs.length || langs.length > 3 || new Set(langs).size !== langs.length) throw Error("models");
  for (const code of langs) {
    if (!Object.hasOwn(official,code)) throw Error("models");
    const model = readFileSync(join(langPath,code + ".traineddata"));
    if (code === "heb_rivok" && model.length !== 5679029) throw Error("models");
    if (createHash("sha256").update(model).digest("hex") !== official[code]) throw Error("models");
  }
  // Absolute local langPath, no dynamic URLs, gzip, network or filesystem cache.
  const worker = await createWorker(langs, OEM.LSTM_ONLY, {
    langPath, gzip:false, cacheMethod:"none", errorHandler:() => {}
  });
  const psm = process.argv[4] === "block" ? PSM.SINGLE_BLOCK : PSM.AUTO;
  await worker.setParameters({ tessedit_pageseg_mode:psm, user_defined_dpi:"200", debug_file:"/dev/null" });
  process.stdout.write('{"ready":true}\n');
  const header = Buffer.alloc(4);
  let image, index = 0;
  try {
    for await (const chunk of process.stdin) {
      for (let pos=0; pos < chunk.length;) {
        const target = image || header;
        const len = Math.min(target.length-index,chunk.length-pos);
        chunk.copy(target,index,pos,pos+len);
        index += len;
        pos += len;
        if (index !== target.length) continue;
        index = 0;
        if (!image) {
          const n = header.readUInt32BE(0);
          if (!n || n > 32 * 1024 * 1024) throw Error("bounds");
          image = Buffer.allocUnsafe(n);
          continue;
        }
        const {data} = await worker.recognize(image);
        image = null;
        process.stdout.write(JSON.stringify({body:data.text, quality:data.confidence}) + "\n");
      }
    }
  } finally {
    await worker.terminate();
  }
}
run().catch(() => process.exit(2));
