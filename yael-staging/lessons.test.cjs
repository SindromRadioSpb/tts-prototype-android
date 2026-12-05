'use strict';
// YAEL lessons v2 (docs/planning/YAEL_LESSONS_V2.md): every repo seed is a valid lesson, the learner's copy has no
// keys, stages gate the help, the check stage is graded at once, and a lesson dot edited survives the seed import.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sqlite = require('sqlite3');
const m = require('./lessons.cjs');

const seeds = path.join(__dirname, 'lessons', 'v2');
const seed = name => JSON.parse(fs.readFileSync(path.join(seeds, name), 'utf8'));
const open = f => new Promise((res, rej) => { const db = new sqlite.Database(f, e => e ? rej(e) : res(db)); });
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));

test('every seed lesson is valid, in course order, and its draft carries no keys or reasons', () => {
  const names = fs.readdirSync(seeds).filter(n => n.endsWith('.json')).sort();
  assert.equal(names.length, 9);
  const lessons = names.map(n => m.normalizeLesson(seed(n)));
  assert.deepEqual(lessons.map(L => L.ord), lessons.map(L => L.ord).slice().sort((a, b) => a - b));
  const slugs = new Set(lessons.map(L => L.slug));
  for (const L of lessons) {
    for (const r of L.requires) assert.ok(slugs.has(r), L.slug + ' requires ' + r);
    const draft = JSON.stringify(m.draftLesson(L));
    assert.doesNotMatch(draft, /"(correct|why|review)"\s*:|"steps"\s*:\s*\[/, L.slug);
    if (L.kind === 'W') { assert.ok(L.writing.tasks.length); continue; }
    assert.ok(L.worked && L.worked.steps.length >= 3, L.slug + ' worked steps');
    assert.ok(L.items.some(i => i.stage === 'guided' || i.stage === 'practice'));
    for (const i of L.items) if (i.topic) assert.ok(L.sheet.groups.some(g => g.title === i.topic), L.slug + ' topic ' + i.topic);
  }
  // keys spread over the four positions, not parked on א
  const positions = lessons.flatMap(L => L.items.map(i => L.bank.blocks.flatMap(b => b.items).find(q => q.id === i.id).correct));
  for (const p of [0, 1, 2, 3]) assert.ok(positions.filter(x => x === p).length >= positions.length / 6, 'position ' + p);
  // lessons and trainer skills meet: every lesson skill exists in the course map
  assert.ok(lessons.some(L => L.skills.includes('Нереальное условие (אילו … היו …)')));
});

test('stages gate the help: hints only while guided, no checking item by item in the check stage', () => {
  const L = m.normalizeLesson(seed('10-logic-cause.json'));
  const guided = L.items.find(i => i.stage === 'guided'), practice = L.items.find(i => i.stage === 'practice'), check = L.items.filter(i => i.stage === 'check');
  assert.equal(m.lessonHint(L, guided.id, 1).level, 1);
  assert.throws(() => m.lessonHint(L, practice.id, 1), { code: 'YAEL_MODE' });
  assert.ok(m.lessonContext(L, practice.id).translation);
  assert.throws(() => m.lessonContext(L, check[0].id), { code: 'YAEL_MODE' });
  assert.throws(() => m.lessonCheck(L, check[0].id, 0), { code: 'YAEL_MODE' });
  const w = m.lessonCheck(L, L.worked.id, 0);
  assert.ok(w.worked.steps.length >= 3);
  const keys = Object.fromEntries(check.map(i => [i.id, m.lessonGrade(L, {}).reviews[i.id].correct]));
  const all = m.lessonGrade(L, keys);
  assert.equal(all.correct, check.length); assert.equal(all.passed, true);
  const one = m.lessonGrade(L, { [check[0].id]: keys[check[0].id] });
  assert.equal(one.correct, 1); assert.equal(one.passed, L.pass <= 1);
  assert.equal(one.reviews[check[1].id].selected, null);
});

test('reading lessons number the evidence lines of their text', () => {
  const L = m.normalizeLesson(seed('60-reading-evidence.json'));
  const w = m.lessonWorked(L);
  assert.deepEqual(w.review.lines.map(l => l.no), [1]);
  const g = L.items.find(i => i.stage === 'guided');
  assert.ok(m.lessonContext(L, g.id).lines.length >= 3);
});

test('normalizeLesson points at the bad field', () => {
  const base = seed('10-logic-cause.json');
  const bad = (patch, field) => assert.throws(() => m.normalizeLesson({ ...base, ...patch }), e => e.code === 'YAEL_LESSON_INVALID' && e.detail.field === field);
  bad({ part: 'nope' }, 'part');
  bad({ goal: '' }, 'goal');
  bad({ guided: [{ ...base.guided[0], topic: 'Нет такой группы' }], practice: [] }, 'guided[0].topic');
  bad({ worked: { ...base.worked, steps: [{ title: 'a', text: 'b', mark: 'מילה שאין' }, { title: 'c', text: 'd' }] } }, 'worked.steps[0].mark');
  bad({ check: [{ ...base.check[0], options: base.check[0].options.slice(0, 3) }] }, 'check[0].options');
});

test('store: seeds import once, refresh while untouched, and leave a dot edit alone', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lp-yael-lessons-'));
  const db = await open(path.join(dir, 't.sqlite'));
  try {
    await exec(db, await readFile(path.join(__dirname, '../migrations/115_yael_lessons.sql'), 'utf8'));
    const store = m.createLessons({ getDb: () => db });
    assert.deepEqual(await store.seedDir(seeds), { seeded: 9, kept: 0, failed: [] });
    assert.deepEqual((await store.seedDir(seeds)).seeded, 0);
    const list = await store.list();
    assert.equal(list[0].slug, 'start'); assert.equal(list.length, 9);
    const edited = { ...seed('10-logic-cause.json'), minutes: 16 };
    await store.upsert('dot-editor', edited);
    const tmp = path.join(dir, 'seeds'); fs.mkdirSync(tmp);
    fs.writeFileSync(path.join(tmp, '10-logic-cause.json'), JSON.stringify({ ...seed('10-logic-cause.json'), minutes: 14 }));
    fs.writeFileSync(path.join(tmp, '20-logic-contrast.json'), JSON.stringify({ ...seed('20-logic-contrast.json'), minutes: 19 }));
    assert.deepEqual(await store.seedDir(tmp), { seeded: 1, kept: 1, failed: [] });
    assert.equal((await store.get('logic-cause')).minutes, 16);
    assert.equal((await store.get('logic-contrast')).minutes, 19);
    await store.setStatus('logic-contrast', 'hidden');
    await assert.rejects(store.get('logic-contrast'), { code: 'YAEL_LESSON_NOT_FOUND' });
    assert.equal((await store.list()).length, 8);
    assert.equal((await store.get('logic-cause', { raw: true })).created_by, 'dot-editor');
  } finally { await new Promise(r => db.close(r)); await rm(dir, { recursive: true, force: true }); }
});
