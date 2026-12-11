'use strict';
// Editor connector, Task 4: the server-side workspace of a taken News edition or order (plan 2026-12-11-editor-connector).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const AdmZip = require('adm-zip');
const { createWorkspace } = require('../editor/workspace');

const DRAFT = (title, rows = 3) => ({ learning: { title_he: title, title_ru: '', summary_ru: '', versions: [{ level: 'OR', rows: Array.from({ length: rows }, (_, i) => ({ p: 1, he_plain: 'שורה ' + i, ru: '' })) }] },
  images: [{ file: 'img-1.jpg', role: 'hero', source_url: 'https://x/1.jpg', caption_he: 'כיתוב', caption_ru: '', alt_ru: '' }] });
function editionZip({ extra = {} } = {}) {
  const z = new AdmZip();
  z.addFile('ynet-0001.draft.json', Buffer.from(JSON.stringify(DRAFT('כותרת א'))));
  z.addFile('ynet-0001/img-1.jpg', Buffer.from([1, 2, 3]));
  z.addFile('rework/kan-0002.draft.json', Buffer.from(JSON.stringify(DRAFT('כותרת ב', 2))));
  z.addFile('harvest.json', Buffer.from(JSON.stringify({ edition_id: 'ne_aaaaaaaaaaaaaaaaaa', rework: [{ draft: 'rework/kan-0002.draft.json', reason: 'STUDY_LAYER_INVALID' }] })));
  for (const [k, v] of Object.entries(extra)) z.addFile(k, Buffer.from(v));
  return z.toBuffer();
}
function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lp-editor-ws-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const clock = { t: Date.parse('2026-12-11T20:00:00Z') };
  return { root, clock, ws: createWorkspace({ root, now: () => clock.t }) };
}

test('open unpacks once; opening again keeps what was filled', t => {
  const { ws } = setup(t);
  const { work_id } = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip());
  assert.equal(work_id, 'e_ne_aaaaaaaaaaaaaaaaaa');
  const dir = ws.dir('ned_1', work_id);
  const f = path.join(dir, 'ynet-0001.draft.json');
  const d = JSON.parse(fs.readFileSync(f, 'utf8')); d.learning.title_ru = 'Заголовок'; fs.writeFileSync(f, JSON.stringify(d));
  assert.equal(ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip()).work_id, work_id);
  assert.equal(JSON.parse(fs.readFileSync(f, 'utf8')).learning.title_ru, 'Заголовок');
});

test('a zip entry climbing out of the folder is refused and nothing is left behind', t => {
  const { ws, root } = setup(t);
  const z = new AdmZip(editionZip());
  z.addFile('x.txt', Buffer.from('x')); z.getEntry('x.txt').entryName = '../escape.txt';
  assert.throws(() => ws.open('ned_1', 'order', 'no_1', z.toBuffer()), e => e.code === 'ZIP_ENTRY_INVALID');
  assert.equal(fs.existsSync(path.join(root, 'ned_1', 'escape.txt')), false);
  assert.equal(ws.dir('ned_1', 'o_no_1'), null);
});

test('another editor does not see the folder; bad ids give null', t => {
  const { ws } = setup(t);
  const { work_id } = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip());
  assert.ok(ws.dir('ned_1', work_id));
  assert.equal(ws.dir('ned_2', work_id), null);
  assert.equal(ws.dir('ned_1', '../ned_2'), null);
  assert.equal(ws.dir('../x', work_id), null);
});

test('sweep removes folders untouched for 24 hours and keeps fresh ones', t => {
  const { ws, clock } = setup(t);
  const old = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip()).work_id;
  clock.t += 23 * 3600e3;
  const fresh = ws.open('ned_1', 'order', 'no_2', editionZip()).work_id;
  clock.t += 2 * 3600e3;
  ws.sweep();
  assert.equal(ws.dir('ned_1', old), null);
  assert.ok(ws.dir('ned_1', fresh));
});

test('drafts lists the main and rework drafts with the rework reason and what is still to fill', t => {
  const { ws } = setup(t);
  const { work_id } = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip());
  const list = ws.drafts(ws.dir('ned_1', work_id));
  assert.deepEqual(list.map(d => [d.draft, d.title_he, d.rows, d.rework_reason]), [
    ['rework/kan-0002.draft.json', 'כותרת ב', 2, 'STUDY_LAYER_INVALID'], ['ynet-0001.draft.json', 'כותרת א', 3, null]]);
  assert.deepEqual(list[1].filled, { rows_done: 0, gloss_rows: 0, fields_missing: ['title_ru', 'summary_ru', 'images[0].caption_ru', 'images[0].alt_ru'] });
});

test('merge adds new drafts and never overwrites an existing file', t => {
  const { ws } = setup(t);
  const { work_id } = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip());
  const dir = ws.dir('ned_1', work_id), f = path.join(dir, 'ynet-0001.draft.json');
  fs.writeFileSync(f, '{"kept":true}');
  const z = new AdmZip(); z.addFile('ynet-0001.draft.json', Buffer.from('{}')); z.addFile('ynet-0009.draft.json', Buffer.from(JSON.stringify(DRAFT('ט'))));
  ws.merge('ned_1', work_id, z.toBuffer());
  assert.equal(fs.readFileSync(f, 'utf8'), '{"kept":true}');
  assert.ok(fs.existsSync(path.join(dir, 'ynet-0009.draft.json')));
});

test('close removes the folder', t => {
  const { ws } = setup(t);
  const { work_id } = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip());
  ws.close('ned_1', work_id);
  assert.equal(ws.dir('ned_1', work_id), null);
});

// Final review I3: a folder untouched for 24 hours is gone even if nobody opens another one.
test('a folder past 24 hours is not found and keep() renews it', t => {
  const { ws, clock } = setup(t);
  const a = ws.open('ned_1', 'edition', 'ne_aaaaaaaaaaaaaaaaaa', editionZip()).work_id;
  const b = ws.open('ned_1', 'order', 'no_2', editionZip()).work_id;
  clock.t += 23 * 3600e3; ws.keep('ned_1', b);
  clock.t += 2 * 3600e3;
  assert.equal(ws.dir('ned_1', a), null);
  assert.ok(ws.dir('ned_1', b));
});
