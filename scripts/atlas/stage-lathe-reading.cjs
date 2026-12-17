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

function checkedReadings(text, holds, RM, identity) {
  assert.ok(Array.isArray(holds) && holds.length <= 15, 'Invalid unresolved-reading notes');
  const notes = new Map();
  for (const note of holds) {
    assert.ok(typeof note?.he === 'string' && /[\u05d0-\u05ea]/u.test(note.he) &&
      typeof note.reason === 'string' && note.reason.trim() === note.reason && note.reason.length > 0 &&
      note.reason.length <= 420 && !/[\r\n]/.test(note.reason), 'Unclear source-reading caveat');
    assert.ok(!notes.has(plain(note.he)) || notes.get(plain(note.he)) === note.reason, 'Conflicting notes for source token: ' + identity);
    notes.set(plain(note.he), note.reason);
  }
  if (!notes.size) return { text, restore: x => x };
  assert.ok(!text.includes('@@LPHOLD'));
  const seen = new Set(), replacements = [];
  const acceptedPrefixes = new RegExp('^(?:' + ['הַ','בְּ','בַּ','לְ','מִ','שֶׁ','וְ','כְּ','כַּ','וּ'].map(part => part.normalize('NFC')).join('|') + ')', 'u');
  const tokens = RM.tokenize(text);
  const maxLength = Math.max(...Array.from(notes.keys()).map(value => value.length));
  let safe = '';
  for (let index = 0; index < tokens.length; index++) {
    let last = -1, match = '', noteKey = '', chunk = '';
    if (tokens[index].isWord) {
      for (let end = index; end < tokens.length; end++) {
        chunk += tokens[end].text;
        const key = plain(chunk);
        if (key.length > maxLength + 3) break;
        const stem = plain(chunk.normalize('NFC').replace(acceptedPrefixes, ''));
        const acronym = stem.replace(/["״]/g, '״');
        const localAcronym = [...notes.keys()].find(n => /["״]/.test(n) &&
          ['','ים','ות'].some(suffix => acronym === n.replace(/["״]/g, '״') + suffix));
        const known = notes.has(key) ? key : notes.has(stem) ? stem : localAcronym || '';
        if (tokens[end].isWord && known) { last = end; match = chunk; noteKey = known; }
      }
    }
    if (last === -1) { safe += tokens[index].text; continue; }
    const key = plain(match);
    const displayed = match.normalize('NFC');
    const withoutKnownPrefix = displayed.replace(acceptedPrefixes, prefix => plain(prefix));
    assert.equal(withoutKnownPrefix.replace(/[\u05c1\u05c2]/gu, ''), key, 'An unresolved stem was already given vowel marks: ' + identity);
    seen.add(noteKey);
    const placeholder = '@@LPHOLD' + replacements.length + '@@';
    replacements.push([placeholder, '〔' + key + '〕']);
    safe += placeholder;
    index = last;
  }
  assert.equal(seen.size, notes.size, 'An unresolved-reading note does not identify a source token: ' + identity + ' [' + [...notes.keys()].join(', ') + ']');
  return { text: safe, restore: value => {
    for (const [placeholder, output] of replacements) {
      assert.ok(value.includes(placeholder), 'Transliterator changed an editorial placeholder');
      value = value.replaceAll(placeholder, output);
    }
    return value;
  } };
}

function put(segment, entry, used, RM) {
  const loc = entry.path;
  assert.ok(Array.isArray(loc) && loc[0] === 'pages' &&
    loc.filter((_p, i) => i % 2).every(i => Number.isSafeInteger(i) && i >= 0), 'Unsupported reading location');
  const object = loc[2], subtype = loc[4], field = entry.field;
  const caption = field === 'caption_he' && loc.length === 4 && ['figures','tables'].includes(object);
  const title = field === 'title_he' && loc.length === 4 && object === 'tables';
  const region = field === 'label_he' && loc.length === 6 && object === 'figures' && subtype === 'regions';
  const row = field === 'he' && (loc.length === 4 && object === 'items' ||
    loc.length === 6 && object === 'tables' && subtype === 'cells');
  assert.ok(caption || title || region || row, 'Unsupported reading location or field');
  const key = loc.join('.') + ':' + field;
  assert.ok(!used.has(key), 'Duplicate reviewed reading: ' + key);
  used.add(key);
  const target = loc.reduce((obj, k) => obj?.[k], segment);
  assert.ok(target && typeof entry.id === 'string' && target.id === entry.id &&
    typeof entry.he === 'string' && target[field] === entry.he && /[\u05d0-\u05ea]/u.test(target[field]), 'Original no longer matches ' + key);
  const prefix = caption ? 'caption_' : title ? 'title_' : '';
  const destinations = ['he_niqqud','translit','translit_ru'].map(name => prefix + name);
  assert.ok(destinations.every(name => !target[name]), 'Refuse to replace an existing layer');
  const pointed = entry.he_niqqud;
  assert.ok(typeof pointed === 'string' && vowels.test(pointed) && plain(pointed) === plain(target[field]), 'Pointing changed source ' + key);
  const pointedNFC = pointed.normalize('NFC');
  const [niqqud, latin, cyrillic] = destinations;
  const notes = entry.reading_holds || [];
  const guarded = checkedReadings(pointedNFC, notes, RM, entry.id);
  if (notes.length) {
    assert.ok(!entry.translit && !entry.translit_ru && !target[prefix + 'reading_notes'], 'Unresolved reading cannot use an unverified manual transliteration');
    target[prefix + 'reading_notes'] = [...new Map(notes.map(({he, reason}) => [plain(he), {he, reason}])).values()];
  }
  const exactLatin = entry.exact_latin_tokens || [];
  assert.ok(Array.isArray(exactLatin) && exactLatin.length <= 30);
  for (const token of exactLatin) {
    assert.ok(typeof token.value === 'string' && /[A-Za-z]/.test(token.value) &&
      Number.isInteger(token.start) && Number.isInteger(token.end) && entry.he.slice(token.start, token.end) === token.value,
      'A protected Latin token does not exactly match the original');
  }
  let transcribe = guarded.text;
  const latinRestore = [];
  assert.ok(!transcribe.includes('@@LPKEEP'));
  for (const value of [...new Set(exactLatin.map(token => token.value))].sort((a, b) => b.length - a.length)) {
    const quoted = Array.from(value, c => '^$.*+?()[]{}|\\'.includes(c) ? '\\' + c : c).join('');
    const whole = new RegExp('(?<![\\p{L}\\p{N}])' + quoted + '(?![\\p{L}\\p{N}])', 'gu');
    const placeholder = '@@LPKEEP' + latinRestore.length + '@@';
    assert.ok(whole.test(transcribe), 'Protected Latin token missing from pointed text: ' + key + ' ' + value);
    transcribe = transcribe.replace(whole, () => placeholder);
    latinRestore.push([placeholder, value]);
  }
  function reading(profile) {
    let text = guarded.restore(transliterateWithProfile(transcribe, profile));
    for (const [placeholder, value] of latinRestore) {
      assert.ok(text.includes(placeholder), 'Transliterator changed a protected Latin placeholder');
      text = text.replaceAll(placeholder, value);
    }
    return text;
  }
  target[niqqud] = pointedNFC;
  target[latin] = entry.translit || reading('learner-latin');
  target[cyrillic] = entry.translit_ru || reading('ru-phonetic');
  for (const token of exactLatin) {
    assert.ok(target[latin].includes(token.value) && target[cyrillic].includes(token.value),
      'Transliteration altered a protected Latin value: ' + key + ' ' + token.value);
  }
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
    for (const entry of approved) put(section, entry, used, RM);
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
