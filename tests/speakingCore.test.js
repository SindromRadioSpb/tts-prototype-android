'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const {compare,step,choose} = require('../public/js/speaking-core');

test('word comparison preserves duplicates and lexical order without grading silence, stress or vowels',()=>{
  assert.deepEqual(compare('אֲנִי רוֹצֶה ללמוד עברית', 'אני רוצה עברית!'),{matched:3,total:4,missing:['ללמוד'],extra:[]});
  assert.deepEqual(compare('בוא בוא', 'בוא כאן'),{matched:1,total:2,missing:['בוא'],extra:['כאן']});
  assert.equal(compare('שָׁלוֹם','...'),null);
  assert.equal(compare('בית־ספר','בית ספר').matched,2);
  assert.equal(compare('בית','בית '.repeat(200)),null);
  assert.equal(compare('סֵפֶר','סָפַר').matched,1);
});
test('change context before raising difficulty, protect repeated or assisted success and schedule a shorter retry',()=>{
  const a=step(null,{level:0,result:'easy',id:'one',now:0});
  assert.equal(a.level,1);
  const b=step(a,{level:1,result:'easy',id:'one',now:500});
  assert.equal(b.level,1);assert.equal(b.streak,1);
  const c=step(b,{level:1,result:'easy',id:'two',now:1000});
  assert.equal(c.level,2);assert.equal(c.streak,2);
  const d=step(c,{level:2,result:'easy',hinted:true,id:'three',now:2000});
  assert.equal(d.level,1);assert.equal(d.due,602000);
  const e=step(d,{level:1,result:'hard',id:'three',now:3000});
  assert.equal(e.level,0);
  const chosen=choose([{id:1,plain:'א ב ג ד',range:[1,2]},{id:2,plain:'א ב ג ד ה ו ז ח',range:[1,2]},{id:3,plain:'א ב ג ד',range:[1,2]}],e,1);
  assert.equal(chosen.id,3);
  assert.equal(choose([{id:'one'},{id:'two'},{id:'three'}],c,'two').id,'three');
  assert.equal(step(c,{level:1,result:'easy',id:'one',now:2000}).streak,c.streak);
});
