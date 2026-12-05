'use strict';
// YAEL trainer v2: catalog, practice mode (hint ladder, context, check + lock), exam mode isolation, normalizeExam.
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const sqlite = require('sqlite3');
const { createYaelService } = require('./backend.cjs');
const { createCatalog } = require('./catalog.cjs');
const { normalizeExam, glossTokens, glossGaps, tokenize } = require('./exams.cjs');

const mig = path.resolve(__dirname, '../migrations');
const open = f => new Promise((res, rej) => { const db = new sqlite.Database(f, e => e ? rej(e) : res(db)); });
const exec = (db, sql) => new Promise((res, rej) => db.exec(sql, e => e ? rej(e) : res()));
const item = (n, correct) => ({ stem: 'הוא התאמן הרבה, ___ לא הצליח ' + n + '.', stem_ru: 'Он много тренировался, ___ не смог.', options: ['ולכן', 'ובכל זאת', 'מפני ש', 'כדי ש'],
  correct, why: ['a', 'b', 'c', 'd'], focus: 'התאמן', glossary: { 'התאמן': 'тренировался' } });
const EXAM = { slug: 'section-qa', kind: 'section', level: 1, title: { ru: 'QA' }, sections: [{ kind: 'C', items: [item(1, 1), item(2, 0)] },
  { kind: 'G', passage: [{ he: 'משפט ראשון בטקסט.', ru: 'Первое.' }, { he: 'משפט שני.', ru: 'Второе.' }], items: [{ ...item(3, 2), focus: undefined, evidence: [2] }] }] };

test('normalizeExam validates the authoring form and points at the bad field', () => {
  const ex = normalizeExam(EXAM);
  assert.equal(ex.item_count, 3);
  assert.deepEqual(ex.sections.map(s => s.id), ['C', 'G']);
  // The item's glossary plus the shared one (function words): הוא, לא; הרבה and הצליח are left for the author.
  assert.deepEqual(ex.bank.blocks[0].items[0].review[0].gloss, ['он', 'тренировался', '', 'не; нет', '', '']);
  assert.ok(glossGaps(ex.bank).some(g => g.word === 'הרבה' && g.where === 'stem'));
  assert.throws(() => normalizeExam({ ...EXAM, slug: 'diagnostic' }), { code: 'YAEL_EXAM_INVALID' });
  assert.throws(() => normalizeExam({ ...EXAM, sections: [{ kind: 'G', items: [item(1, 0)] }] }), e => e.detail.field === 'sections[0].passage');
  assert.throws(() => normalizeExam({ ...EXAM, sections: [{ kind: 'C', items: [{ ...item(1, 0), focus: 'אין' }] }] }), e => e.detail.field === 'sections[0].items[0].focus');
});

test('context gloss: an expression glosses each of its words; a glued ש takes a known word only', () => {
  const g = { 'אף על פי ש': 'хотя', 'המבחן': 'экзамен', 'קשה': 'трудный' };
  assert.deepEqual(glossTokens(tokenize('אף על פי שהמבחן היה קשה'), g),
    ['«אף על פי ש» — хотя', '«אף על פי ש» — хотя', '«אף על פי ש» — хотя', '«אף על פי ש» — хотя · המבחן — экзамен', '', 'трудный']);
  // «לפני שבוע» is «a week ago», not «לפני ש» + «בוע»
  assert.deepEqual(glossTokens(tokenize('לפני שבוע'), { 'לפני ש': 'прежде чем', 'לפני': 'до, перед' }), ['до, перед', '']);
  // a clitic on the first word: «ובכל זאת»
  assert.deepEqual(glossTokens(tokenize('ובכל זאת'), { 'בכל זאת': 'всё же' }), ['«בכל זאת» — всё же', '«בכל זאת» — всё же']);
});

test('practice attempts: hint ladder, context, check locks the answer; exam mode refuses help', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lp-yael-trainer-'));
  const db = await open(path.join(dir, 't.sqlite'));
  try {
    const sql = ['020_identity.sql', '110_yael_attempts.sql', '113_yael_exams.sql'];
    await exec(db, 'PRAGMA foreign_keys=ON;' + (await Promise.all(sql.map(f => readFile(path.join(mig, f), 'utf8')))).join('\n') + " INSERT INTO users(id,role) VALUES ('u1','learner');");
    const catalog = createCatalog({ getDb: () => db });
    await catalog.upsert('dot', EXAM);
    assert.deepEqual((await catalog.list()).map(e => e.slug), ['section-qa']);
    const svc = createYaelService({ getDb: () => db, catalog });
    const a = await svc.create('u1', { exam: 'section-qa', mode: 'practice' });
    assert.doesNotMatch(JSON.stringify(a), /"correct"\s*:/);
    const h1 = await svc.hint('u1', a.id, 'C01'); assert.equal(h1.hint.level, 1);
    const h2 = await svc.hint('u1', a.id, 'C01'); assert.equal(h2.hint.focus, 'התאמן');
    const h3 = await svc.hint('u1', a.id, 'C01'); assert.equal(h3.hint.eliminate.length, 2); assert.ok(!h3.hint.eliminate.includes(1));
    assert.equal(h3.attempt.help.C01.hints.length, 3);
    const g = await svc.hint('u1', a.id, 'G01'); assert.equal((await svc.hint('u1', a.id, 'G01')).hint.line, 2); void g;
    const c = await svc.context('u1', a.id, 'C02'); assert.equal(c.context.words['התאמן'], 'тренировался');
    const chk = await svc.check('u1', a.id, 'C01', 0);
    assert.equal(chk.review.correct, 1); assert.equal(chk.review.selected, 0);
    // a locked answer survives a rewrite
    const after = await svc.write('u1', a.id, { revision: chk.attempt.revision, answers: { C01: 1, C02: 0 }, essay: '' });
    assert.equal(after.answers.C01, 0);
    const done = await svc.write('u1', a.id, { revision: after.revision, answers: after.answers, essay: '' }, true);
    assert.equal(done.result.correct, 1); assert.equal(done.result.support.hinted, 2); assert.equal(done.result.support.context, 1);
    const list = await svc.list('u1');
    assert.equal(list[0].score.correct, 1); assert.equal(list[0].exam, 'section-qa'); assert.equal(list[0].mode, 'practice');
    const e = await svc.create('u1', { exam: 'section-qa', mode: 'exam' });
    await assert.rejects(svc.hint('u1', e.id, 'C01'), { code: 'YAEL_MODE' });
    await assert.rejects(svc.check('u1', e.id, 'C01', 1), { code: 'YAEL_MODE' });
    // mistakes: C01 answered 0 (key 1) is open; C02 answered 0 = key, G01 unanswered
    const m = await svc.mistakes('u1');
    assert.equal(m.count, 1); assert.equal(m.kinds.C, 1);
    const ma = await svc.create('u1', { exam: 'mistakes' });
    assert.equal(ma.mode, 'practice'); assert.equal(ma.bank.blocks[0].items.length, 1);
    const fixed = await svc.check('u1', ma.id, 'C01', 1);
    await svc.write('u1', ma.id, { revision: fixed.attempt.revision, answers: fixed.attempt.answers, essay: '' }, true);
    assert.equal((await svc.mistakes('u1')).count, 0);
    await assert.rejects(svc.create('u1', { exam: 'mistakes' }), { code: 'YAEL_NO_MISTAKES' });
    await catalog.setStatus('section-qa', 'hidden');
    await assert.rejects(svc.create('u1', { exam: 'section-qa' }), { code: 'YAEL_EXAM_NOT_FOUND' });
  } finally { await new Promise(r => db.close(r)); await rm(dir, { recursive: true, force: true }); }
});

test('a timed exam in parts: each part has its clock; a closed part and a closed essay are locked', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lp-yael-parts-'));
  const db = await open(path.join(dir, 't.sqlite'));
  try {
    const sql = ['020_identity.sql', '110_yael_attempts.sql', '113_yael_exams.sql', '118_yael_attempt_parts.sql'];
    await exec(db, 'PRAGMA foreign_keys=ON;' + (await Promise.all(sql.map(f => readFile(path.join(mig, f), 'utf8')))).join('\n') + " INSERT INTO users(id,role) VALUES ('u1','learner');");
    const PARTED = { ...EXAM, slug: 'mock-parts', kind: 'mock', part_minutes: 20,
      sections: [{ ...EXAM.sections[0], part: 1 }, { ...EXAM.sections[1], part: 2, numbering: 'lines',
        passage: [{ he: 'משפט ראשון בטקסט', ru: 'Первое' }, { he: 'ממשיך כאן.', ru: '' }, { he: 'משפט שני.', ru: 'Второе.', para: true }] }],
      writing: { he: 'כתבו חיבור.', ru: 'Напишите.', minutes: 15 } };
    const norm = normalizeExam(PARTED);
    assert.deepEqual(norm.bank.parts.map(p => [p.id, p.minutes, p.blocks]), [['P1', 20, ['C']], ['P2', 20, ['G']]]);
    assert.equal(norm.minutes, 55);
    assert.equal(norm.bank.blocks[1].numbering, 'lines'); assert.equal(norm.bank.blocks[1].lines[2].para, true);
    assert.throws(() => normalizeExam({ ...PARTED, sections: [{ ...EXAM.sections[0], part: 2 }, PARTED.sections[1]] }), e => e.detail.field === 'sections.part');
    assert.throws(() => normalizeExam({ ...PARTED, sections: [EXAM.sections[0], PARTED.sections[1]] }), e => e.detail.field === 'sections.part');
    const catalog = createCatalog({ getDb: () => db });
    await catalog.upsert('dot', PARTED);
    let t = Date.parse('2026-12-05T10:00:00Z');
    const svc = createYaelService({ getDb: () => db, catalog, now: () => new Date(t).toISOString() });
    const a = await svc.create('u1', { exam: 'mock-parts', mode: 'exam', withWriting: true });
    assert.equal(a.timeLimit, 55 * 60);
    assert.deepEqual(a.parts.map(p => [p.id, p.closed]), [['P1', false], ['P2', false], ['W', false]]);
    assert.equal(a.bank.parts.length, 2); assert.equal(a.bank.blocks[1].numbering, 'lines');
    let s = await svc.write('u1', a.id, { revision: a.revision, answers: { C01: 1 }, essay: '' });
    t += 5 * 60000;
    s = await svc.nextPart('u1', a.id);                                    // P1 finished early at 10:05
    assert.equal(s.parts[0].closed, true); assert.equal(s.parts[1].start, '2026-12-05T10:05:00.000Z');
    s = await svc.write('u1', a.id, { revision: s.revision, answers: { C01: 0 }, essay: '' });
    assert.equal(s.answers.C01, 1, 'a part finished early takes no grace');
    t += 60000;
    s = await svc.write('u1', a.id, { revision: s.revision, answers: { C01: 0, C02: 1, G01: 2 }, essay: 'טיוטה' });
    assert.deepEqual(s.answers, { C01: 1, G01: 2 }, 'P1 is locked; P2 is open');
    assert.equal(s.essay, 'טיוטה', 'the essay is written while its part has not closed');
    t = Date.parse('2026-12-05T10:25:10Z');                                 // P2 ran out at 10:25; inside the grace
    s = await svc.write('u1', a.id, { revision: s.revision, answers: { C01: 1, G01: 3 }, essay: 'טיוטה' });
    assert.equal(s.answers.G01, 3);
    assert.deepEqual(s.parts.map(p => p.closed), [true, true, false]);
    t = Date.parse('2026-12-05T10:41:00Z');                                 // the essay closed at 10:40
    s = await svc.write('u1', a.id, { revision: s.revision, answers: { C01: 1, G01: 0 }, essay: 'אחר כך' });
    assert.equal(s.answers.G01, 3); assert.equal(s.essay, 'טיוטה');
    const p = await svc.create('u1', { exam: 'mock-parts', mode: 'practice' });
    assert.deepEqual(p.parts, [], 'practice has no clock');
  } finally { await new Promise(r => db.close(r)); await rm(dir, { recursive: true, force: true }); }
});

test('an essay set: no questions, one timed essay; criteria and arguments only after submitting', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lp-yael-essay-'));
  const db = await open(path.join(dir, 't.sqlite'));
  try {
    const sql = ['020_identity.sql', '110_yael_attempts.sql', '113_yael_exams.sql', '118_yael_attempt_parts.sql'];
    await exec(db, 'PRAGMA foreign_keys=ON;' + (await Promise.all(sql.map(f => readFile(path.join(mig, f), 'utf8')))).join('\n') + " INSERT INTO users(id,role) VALUES ('u1','learner');");
    const ESSAY = { slug: 'writing-qa', kind: 'section', level: 2, title: { ru: 'Сочинение: QA' },
      writing: { title: 'Сочинение: QA', he: 'האם כדאי? נמקו.', ru: 'Стоит ли? Обоснуйте.',
        rubrics: [{ title: 'Позиция', question: 'Ясна ли позиция?' }], angles: [{ label: 'В пользу', he: 'נימוק.', ru: 'Довод.' }] } };
    const norm = normalizeExam(ESSAY);
    assert.deepEqual([norm.item_count, norm.minutes, norm.bank.blocks.length, norm.bank.writing.minutes], [0, 15, 0, 15]);
    assert.throws(() => normalizeExam({ ...ESSAY, writing: undefined }), e => e.detail.field === 'sections');
    assert.throws(() => normalizeExam({ ...ESSAY, writing: undefined, sections: [] }), e => e.detail.field === 'sections');
    const catalog = createCatalog({ getDb: () => db });
    await catalog.upsert('dot', ESSAY);
    const meta = (await catalog.list()).find(e => e.slug === 'writing-qa');
    assert.deepEqual([meta.item_count, meta.minutes, meta.writing, meta.sections], [0, 15, true, []]);
    let t = Date.parse('2026-12-06T10:00:00Z');
    const svc = createYaelService({ getDb: () => db, catalog, now: () => new Date(t).toISOString() });
    const a = await svc.create('u1', { exam: 'writing-qa', mode: 'exam', timed: true });   // withWriting not asked: the essay is on
    assert.equal(a.withWriting, true); assert.equal(a.timeLimit, 15 * 60);
    assert.deepEqual(a.parts.map(p => [p.id, p.minutes]), [['W', 15]]);
    assert.equal(a.bank.writing.he, ESSAY.writing.he);
    assert.equal(a.bank.writing.rubrics, undefined, 'criteria and arguments wait for the submit');
    let s = await svc.write('u1', a.id, { revision: a.revision, answers: {}, essay: 'לדעתי כדאי.' });
    t = Date.parse('2026-12-06T10:16:00Z');                                  // the essay closed at 10:15
    s = await svc.write('u1', a.id, { revision: s.revision, answers: {}, essay: 'שיניתי.' });
    assert.equal(s.essay, 'לדעתי כדאי.');
    const done = await svc.write('u1', a.id, { revision: s.revision, answers: {}, essay: 'לדעתי כדאי.' }, true);
    assert.equal(done.status, 'submitted'); assert.equal(done.result.total, 0);
    assert.equal(done.bank.writing.angles.length, 1); assert.equal(done.bank.writing.rubrics[0].title, 'Позиция');
    const untimed = await svc.create('u1', { exam: 'writing-qa', mode: 'exam', timed: false });
    assert.equal(untimed.timeLimit, null); assert.deepEqual(untimed.parts, []);
  } finally { await new Promise(r => db.close(r)); await rm(dir, { recursive: true, force: true }); }
});

test('importDir retries a busy database instead of losing the exam', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'lp-yael-import-'));
  try {
    require('node:fs').writeFileSync(path.join(dir, 'mock-x.json'), JSON.stringify({ slug: 'mock-x' }));
    const catalog = createCatalog({ getDb: () => null });
    let calls = 0;
    catalog.upsert = async () => { calls++; if (calls < 3) { const e = new Error('busy'); e.code = 'SQLITE_BUSY'; throw e; } };
    assert.deepEqual(await catalog.importDir(dir), { imported: 1, failed: [] });
    assert.equal(calls, 3);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
