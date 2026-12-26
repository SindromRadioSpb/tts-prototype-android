'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),zlib=require('node:zlib');
const {map,lessons}=require('../assistant/mentorLessons');
const Grammar=require('../assistant/grammarTopics');
const paradigms=new Map(JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname,'../public/data/inflection/pealim-infl-v12.json.gz')))).paradigms.map(p=>[String(p.pealim_id),p]));

test('every form in a card is the dictionary form',()=>{
  let n=0;
  for(const t of map.topics)for(const f of t.forms){
    assert.equal(f.word,paradigms.get(f.pealim_id).lemma_niqqud.normalize('NFC'),t.id);
    for(const [cell,he] of Object.entries(f.cells)){assert.equal(he,paradigms.get(f.pealim_id).cells[cell].he.normalize('NFC'),t.id+' '+cell);assert.doesNotMatch(Grammar.label(cell),/undefined/);n++;}
  }
  assert.ok(n>200,String(n));
});
test('cards are complete, ids are unique and earlier topics come first',()=>{
  const seen=new Set();
  for(const t of map.topics){
    assert.ok(!seen.has(t.id));
    for(const r of t.requires)assert.ok(seen.has(r),t.id+' needs '+r+' before it');
    seen.add(t.id);
    assert.match(t.id,/^grammar:hebrew\.[a-z.-]+$/);assert.match(t.level,/^(alef|alef_plus|bet)$/);
    assert.ok(t.rule_ru.length>80&&t.rule_ru.length<700,t.id+' '+t.rule_ru.length);
    assert.ok(t.examples.length>=3&&t.mistakes.length&&t.tasks.length>=3,t.id);
    assert.ok(t.sources.some(s=>s.kind==='textbook'&&map.references[s.ref]&&/^\d/.test(s.pages)),t.id);
    // Hebrew shown to a learner has vowels.
    for(const he of [...t.examples.map(e=>e.he),...t.mistakes.map(m=>m.right)])if(/[\u05d0-\u05ea]/.test(he))assert.match(he,/[\u05b0-\u05bc]/,t.id);
  }
  for(const l of lessons)for(const id of l.grammar)assert.ok(seen.has(id),id);
});
test('a learner’s own words for a topic find its card',()=>{
  for(const [q,id] of [['будущее время','future.person-prefixes'],['смихут','construct.smichut'],['итпаэль','binyan.hitpael'],['хитпаэль','binyan.hitpael'],['прошедшее время','past.person-suffixes'],
    ['инфинитив','infinitive.after-modal'],['определённый артикль','article.ha'],['повелительное наклонение','imperative.requests'],['סמיכות','construct.smichut'],['числительные','numeral.cardinal'],['биньяны','binyan.overview']])
    assert.ok(Grammar.find(q).some(t=>t.id==='grammar:hebrew.'+id),q+' → '+Grammar.find(q).map(t=>t.id));
  const r=Grammar.read({query:'смихут'});
  assert.equal(r.topic.id,'grammar:hebrew.construct.smichut');
  assert.equal(r.topic.tasks,undefined);assert.ok(r.coach_only.tasks.length>=3);
  assert.ok(!Grammar.find('предлоги').some(t=>/nominal/.test(t.id)));
});
test('every sentence and form of a grammar page has its own recording, and nothing is left over',()=>{
  const A=require('../assistant/grammarAudio');
  const C=require('../assistant/grammarChapters');
  const texts=A.texts(map.topics,[...[...C.chapters.values()].flatMap(C.texts),...require('../assistant/lifeProgram').texts()]),files=fs.readdirSync(A.dir);
  assert.ok(texts.length>400);
  assert.deepEqual(texts.filter(s=>!A.url(s)),[],'record with scripts/premium/grammar-audio.cjs');
  // Lessons about situations are heard too, their dialogues in two voices and as one recording.
  const L=require('../assistant/mentorLessons'),said=L.recordings(),talks=L.dialogues();
  assert.deepEqual(said.filter(x=>!A.url(x.he,x.voice)),[]);assert.deepEqual(talks.filter(x=>!A.dialogueUrl(x)),[]);
  const used=new Set([...texts.map(s=>A.file(s)),...said.map(x=>A.file(x.he,x.voice)),...talks.map(A.dialogueFile)]);
  assert.deepEqual(files.filter(f=>!used.has(f)),[]);
  assert.equal(A.url('какой-то мальчик'),null);assert.equal(A.url('שָׁלוֹם לְכֻלָּם'),null);
  for(const t of map.topics)for(const e of t.examples)assert.ok(A.url(e.he),t.id+' '+e.he);
});
test('a card links to its page and starts a lesson when one is asked for',()=>{
  const r=Grammar.read({query:'итпаэль'});
  assert.equal(r.page_url,'https://linguistpro.kolosei.com/grammar/?topic='+r.topic.id);
  assert.match(r.instruction,/просит урок, сразу начни/);
  assert.equal(Grammar.read({query:'похожие буквы'}).topic.id,'grammar:hebrew.spelling.same-sound');
});
test('unknown topics are stated, and bad input is refused',()=>{
  assert.match(Grammar.read({query:'квантовая физика'}).instruction,/no checked card/);
  assert.equal(Grammar.read({id:'grammar:hebrew.none'}).error,'GRAMMAR_TOPIC_NOT_FOUND');
  assert.equal(Grammar.read().topics.length,map.topics.length);
  for(const bad of [{x:'1'},{query:5},[]])assert.equal(Grammar.read(bad).error,'BAD_GRAMMAR_REQUEST');
});
test('a list of topics names their ready lessons',()=>{
  const r=Grammar.read({query:'предлоги'}),own=r.topics.find(t=>t.id==='grammar:hebrew.preposition.system');
  assert.deepEqual(own.ready_lessons.map(l=>l.lesson),['bet-forgotten-backpack']);
  assert.match(r.instruction,/read_learning_plan/);
  assert.ok(!r.topics.some(t=>t.ready_lessons&&!t.ready_lessons.length));
});
