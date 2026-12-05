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
  assert.ok(lessons.some(L => L.skills.includes('unreal-condition')));
  // every lesson passes its own quality lint, and every registry skill of a C/R/G lesson has a home
  for (const n of names) { const i = seed(n), L = m.normalizeLesson(i); assert.deepEqual(m.lintLesson(i, L).errors, [], n); }
  for (const code of ['cause', 'concession', 'pairs', 'condition', 'unreal-condition', 'scope', 'certainty', 'roles', 'evidence', 'inference', 'essay'])
    assert.ok(lessons.some(L => L.skills.includes(code)), 'no lesson teaches ' + code);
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
    await exec(db, (await Promise.all(['020_identity.sql', '115_yael_lessons.sql', '116_yael_lesson_drafts.sql'].map(f => readFile(path.join(__dirname, '../migrations', f), 'utf8')))).join('\n'));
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

test('lint: blocks clustered keys, copied check items and missing translations', async () => {
  const base = seed('10-logic-cause.json');
  const lint = (input, ctx) => m.lintLesson(input, m.normalizeLesson(input), ctx);
  const allFirst = JSON.parse(JSON.stringify(base));
  for (const q of [allFirst.worked.item, ...allFirst.guided, ...allFirst.practice, ...allFirst.check]) {
    const c = q.correct; [q.options[0], q.options[c]] = [q.options[c], q.options[0]]; [q.why[0], q.why[c]] = [q.why[c], q.why[0]]; q.correct = 0;
  }
  assert.ok(lint(allFirst).errors.some(e => e.field === 'correct'));
  // a word without a context gloss blocks publishing; adding it to the glossary clears the error
  const ungl = JSON.parse(JSON.stringify(base)); ungl.practice[0].stem = ungl.practice[0].stem.replace(/\.$/, '') + ' קרנף.';
  const ge = lint(ungl).errors.find(e => e.field === 'glossary');
  assert.ok(ge && /קרנף/.test(ge.text), JSON.stringify(lint(ungl).errors));
  ungl.glossary = { ...ungl.glossary, 'קרנף': 'носорог' };
  assert.equal(lint(ungl).errors.some(e => e.field === 'glossary'), false);
  const noRu = JSON.parse(JSON.stringify(base)); delete noRu.check[0].stem_ru;
  assert.ok(lint(noRu).errors.some(e => e.field === 'check[0].stem_ru'));
  const stems = new Map([[m.normStem(base.check[0].stem), 'экзамене «QA»']]);
  assert.ok(lint(base, { otherStems: stems }).errors.some(e => e.field === 'check[0].stem' && /экзамене/.test(e.text)));
  const few = { ...base, check: base.check.slice(0, 1), pass: 1 };
  assert.ok(lint(few).errors.some(e => e.field === 'check'));
  assert.throws(() => m.normalizeLesson({ ...base, skills: ['нет-такого'] }), e => e.detail.field === 'skills[0]');
  // a check item reusing the worked item's four options, and a translation that hides the blank, are flagged
  const same = JSON.parse(JSON.stringify(base)); same.check[0].options = JSON.parse(JSON.stringify(same.worked.item.options)); same.check[0].stem_ru = same.check[0].stem_ru.replace('___', '…');
  const sw = lint(same).warnings.map(w => w.field);
  assert.ok(sw.includes('check[0].options')); assert.ok(sw.includes('check[0].stem_ru'));
  // a fixed explanation keeps items_version (learner progress survives); a changed key does not
  const typo = JSON.parse(JSON.stringify(base)); typo.check[0].why[0] += ' Уточнено.';
  assert.equal(m.normalizeLesson(typo).items_version, m.normalizeLesson(base).items_version);
  const key = JSON.parse(JSON.stringify(base)); key.check[0].correct = (key.check[0].correct + 1) % 4;
  assert.notEqual(m.normalizeLesson(key).items_version, m.normalizeLesson(base).items_version);
});

test('drafts: an author edit waits for an independent review; the live lesson stays meanwhile', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lp-yael-drafts-'));
  const db = await open(path.join(dir, 't.sqlite'));
  try {
    await exec(db, (await Promise.all(['020_identity.sql', '115_yael_lessons.sql', '116_yael_lesson_drafts.sql'].map(f => readFile(path.join(__dirname, '../migrations', f), 'utf8')))).join('\n') + " INSERT INTO users(id,role) VALUES ('u1','learner');");
    const store = m.createLessons({ getDb: () => db });
    await store.seedDir(seeds);
    // a new lesson: invisible to learners until published
    const fresh = { ...seed('50-restate-roles.json'), slug: 'restate-roles-2', ord: 55, title: { ru: 'Кто, кому и когда · 2', he: '' } };
    const s1 = await store.saveDraft('dot', fresh);
    assert.equal(s1.lint.ok, false, 'copied items are flagged');
    assert.ok(s1.lint.errors.some(e => /уроке/.test(e.text)));
    assert.equal((await store.list()).some(l => l.slug === 'restate-roles-2'), false);
    await assert.rejects(store.get('restate-roles-2'), { code: 'YAEL_LESSON_NOT_FOUND' });
    assert.equal((await store.get('restate-roles-2', { draft: true })).title.ru, 'Кто, кому и когда · 2');
    assert.equal((await store.list({ editor: true })).find(l => l.slug === 'restate-roles-2').status, 'draft');
    await store.discardDraft('restate-roles-2');
    assert.equal((await store.list({ editor: true })).some(l => l.slug === 'restate-roles-2'), false);
    // an edit of a live lesson
    const edit = { ...seed('10-logic-cause.json'), minutes: 17 };
    const d = await store.saveDraft('dot', edit);
    assert.equal(d.lint.ok, true, JSON.stringify(d.lint.errors));
    assert.equal((await store.get('logic-cause')).minutes, 15, 'live lesson untouched');
    await assert.rejects(store.publish('dot', 'logic-cause'), { code: 'YAEL_REVIEW_REQUIRED' });
    await assert.rejects(store.review('dot', 'logic-cause', { version: d.lesson.version, verdict: 'approve' }), { code: 'YAEL_REVIEW_NOT_INDEPENDENT' });
    await assert.rejects(store.review('codex', 'logic-cause', { version: 'x'.repeat(64), verdict: 'approve' }), { code: 'YAEL_DRAFT_CHANGED' });
    await assert.rejects(store.review('codex', 'logic-cause', { version: d.lesson.version, verdict: 'changes' }), { code: 'YAEL_INVALID_INPUT' });
    await store.review('codex', 'logic-cause', { version: d.lesson.version, verdict: 'changes', notes: 'C02: перевод' });
    await assert.rejects(store.publish('dot', 'logic-cause'), { code: 'YAEL_REVIEW_REQUIRED' });
    await store.review('codex', 'logic-cause', { version: d.lesson.version, verdict: 'approve', notes: 'ok' });
    // a new save of the draft drops the approval of the old version
    const d2 = await store.saveDraft('dot', { ...edit, minutes: 18 });
    await assert.rejects(store.publish('dot', 'logic-cause'), { code: 'YAEL_REVIEW_REQUIRED' });
    await store.review('owner:o1', 'logic-cause', { version: d2.lesson.version, verdict: 'approve' }, { owner: true });
    const pub = await store.publish('dot', 'logic-cause');
    assert.equal(pub.minutes, 18);
    assert.equal((await store.get('logic-cause')).minutes, 18);
    await assert.rejects(store.get('logic-cause', { draft: true }), { code: 'YAEL_DRAFT_NOT_FOUND' });
    // the seed no longer overwrites what dot published
    assert.equal((await store.seedDir(seeds)).seeded, 0);
    // account progress: the newer copy wins
    await store.saveProgress('u1', 'logic-cause', { at: 200, stage: 'check' });
    await store.saveProgress('u1', 'logic-cause', { at: 100, stage: 'why' });
    assert.equal((await store.progress('u1'))['logic-cause'].stage, 'check');
    await assert.rejects(store.saveProgress('u1', 'logic-cause', { at: 300, essay: 'x'.repeat(70000) }), { code: 'YAEL_REQUEST_TOO_LARGE' });
  } finally { await new Promise(r => db.close(r)); await rm(dir, { recursive: true, force: true }); }
});
