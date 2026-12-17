'use strict';
// Stage a sparse overlay for lathe97002-source, never edit the input volume.
// Usage: node scripts/atlas/stage-lathe-reading.cjs <release-directory> <reviewed.json> <new-output-directory>
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseHTML } = require('linkedom');
const { transliterateWithProfile } = require('../../db/premium/translit.js');

const corpus = 'lathe97002-source';
const marks = /[\u0591-\u05bd\u05bf-\u05c2\u05c4-\u05c5\u05c7]/gu;
const vowels = /[\u05b0-\u05bb\u05c7]/u;
const plain = text => text.normalize('NFD').replace(marks, '').normalize('NFC');
const hash = data => createHash('sha256').update(data).digest('hex');
const encode = value => Buffer.from(JSON.stringify(value) + '\n');
const rowsFor = (data, AW, RM) => AW.glossRows(AW.sectionContext(corpus, data, RM));

function put(segment, entry, used) {
  const loc = entry.path;
  assert.ok(Array.isArray(loc) && (
    loc.length === 4 && loc[0] === 'pages' && loc[2] === 'items' ||
    loc.length === 6 && loc[0] === 'pages' && (loc[2] === 'tables' && loc[4] === 'cells' || loc[2] === 'figures' && loc[4] === 'regions')
  ) && loc.filter((_p, i) => i % 2).every(i => Number.isSafeInteger(i) && i >= 0), 'Unsupported reading location');
  const key = loc.join('.');
  assert.ok(!used.has(key), 'Duplicate reviewed reading: ' + key);
  used.add(key);
  const target = loc.reduce((obj, k) => obj?.[k], segment);
  const field = loc[4] === 'regions' ? 'label_he' : 'he';
  assert.ok(target && entry.field === field && typeof entry.id === 'string' && target.id === entry.id &&
    typeof entry.he === 'string' && target[field] === entry.he && /[\u05d0-\u05ea]/u.test(target[field]), 'Original no longer matches ' + key);
  assert.ok(!target.he_niqqud && !target.translit && !target.translit_ru, 'Refuse to replace an existing layer');
  const pointed = entry.he_niqqud;
  assert.ok(typeof pointed === 'string' && vowels.test(pointed) && plain(pointed) === plain(target[field]), 'Pointing changed source ' + key);
  target.he_niqqud = pointed.normalize('NFC');
  target.translit = entry.translit || transliterateWithProfile(target.he_niqqud, 'learner-latin');
  target.translit_ru = entry.translit_ru || transliterateWithProfile(target.he_niqqud, 'ru-phonetic');
}

async function stage(inputArg, reviewedArg, outputArg) {
  assert.ok(inputArg && reviewedArg && outputArg, 'Specify input, reviewed readings and new output folder');
  const input = fs.realpathSync(inputArg);
  const output = path.resolve(outputArg);
  assert.ok(path.relative(input, output).startsWith('..') || path.isAbsolute(path.relative(input, output)), 'Output must be outside the input');
  assert.ok(!fs.existsSync(output), 'Output already exists');
  const read = name => fs.readFileSync(path.join(input, name));
  const reviewed = JSON.parse(fs.readFileSync(reviewedArg, 'utf8').replace(/^\uFEFF/, ''));
  const index = JSON.parse(read('index.json')), manifest = JSON.parse(read('manifest.json'));
  assert.equal(index.atlas_id, corpus);
  assert.equal(manifest.atlas_id, corpus);
  assert.equal(manifest.files['index.json'], hash(read('index.json')));
  const known = new Set(index.sections.map(s => s.id));
  const { window, document } = parseHTML('<body></body>');
  global.window = window; global.document = document;
  const RM = window.ReaderMorph = require('../../public/js/reader-morph.js');
  const AW = require('../../public/js/atlas-words.js');
  require('../../public/js/word-gloss-ai.js');
  const AI = window.WordGlossAI;
  const files = new Map();
  let changed = 0, preserved = 0;
  for (const [sid, entries] of Object.entries(reviewed.sections)) {
    assert.ok(/^[a-z0-9-]+$/.test(sid) && known.has(sid) && Array.isArray(entries), 'Unknown section');
    const approved = entries.filter(entry => entry.approved === true);
    if (!approved.length) continue;
    const file = 'sections/' + sid + '.json';
    const bytes = read(file), section = JSON.parse(bytes);
    assert.equal(section.id, sid);
    assert.equal(section.atlas_id, corpus);
    assert.equal(hash(bytes), index.sections_sha256[sid], 'Source section hash mismatch');
    assert.equal(hash(bytes), manifest.files[file], 'Source manifest hash mismatch');
    const before = rowsFor(section, AW, RM), used = new Set();
    for (const entry of approved) put(section, entry, used);
    const after = rowsFor(section, AW, RM);
    assert.equal(before.length, after.length);
    section.content_pack_sha256 = hash(encode({ pages: section.pages, terms: section.terms }));
    const contextFile = 'context-ai/' + sid + '.json';
    const rawLayer = read(contextFile);
    if (manifest.files[contextFile]) assert.equal(hash(rawLayer), manifest.files[contextFile], 'Source context hash mismatch');
    const layer = JSON.parse(rawLayer);
    assert.equal(layer.schema, AI.LAYER_SCHEMA);
    const original = await AI.remember(layer, before);
    assert.deepEqual([original.stored, original.rejected], [layer.rows.length, 0], 'Existing context must validate');
    const oldByOrder = new Map(before.map(r => [r.order_index, r]));
    const newByOrder = new Map(after.map(r => [r.order_index, r]));
    for (const row of layer.rows) {
      const a = oldByOrder.get(row.order_index), b = newByOrder.get(row.order_index);
      assert.ok(a && b && a.id === b.id && a.he === b.he && a.ru === b.ru, 'Context identity changed');
      const old = AI.rowPayloadFromData(a), next = AI.rowPayloadFromData(b);
      assert.equal(row.key, old?.key);
      assert.deepEqual(old.words.map(w => plain(w.w)), next.words.map(w => plain(w.w)), 'Context token alignment changed');
      row.key = next.key;
    }
    AI._mem.clear();
    const rebound = await AI.remember(layer, after);
    assert.deepEqual([rebound.stored, rebound.rejected], [layer.rows.length, 0], 'Rebound context must validate');
    if (layer.content_pack_sha256) layer.content_pack_sha256 = section.content_pack_sha256;
    files.set(file, encode(section));
    files.set(contextFile, encode(layer));
    index.sections_sha256[sid] = hash(files.get(file));
    changed += approved.length;
    preserved += rebound.stored;
  }
  assert.ok(changed > 0, 'No explicitly approved text readings');
  files.set('index.json', encode(index));
  for (const [file, bytes] of files) manifest.files[file] = hash(bytes);
  files.set('manifest.json', encode(manifest));
  fs.mkdirSync(output);
  for (const [file, bytes] of files) {
    const dest = path.join(output, file);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, bytes, { flag: 'wx' });
  }
  console.log(JSON.stringify({ changed, preserved, files: [...files.keys()], published: false }));
}

stage(...process.argv.slice(2)).catch(error => { console.error(error); process.exitCode = 1; });
