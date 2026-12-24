'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const {map}=require('../assistant/mentorLessons');
const {chapters,task,full}=require('../assistant/grammarChapters');
const {fill}=require('../scripts/premium/grammar-chapter.cjs');
const Grammar=require('../assistant/grammarTopics');
const VOWEL=/[\u05b0-\u05bb]/;

test('forms of every chapter are the dictionary forms, apart from the stated corrections',()=>{
  assert.ok(chapters.size);
  for(const c of chapters.values()){
    assert.deepEqual(fill(structuredClone(c)).verbs,c.verbs,'run scripts/premium/grammar-chapter.cjs');
    assert.ok(Object.values(c.corrections||{}).flatMap(Object.keys).length<=6,c.id);
  }
});
test('a chapter is complete: parts, tasks, forms and references exist',()=>{
  for(const c of chapters.values()){
    assert.ok(map.topics.some(t=>t.id===c.id),c.id);
    assert.equal(new Set(c.parts.map(s=>s.id)).size,c.parts.length);
    for(const s of c.parts){
      const at=c.id+'#'+s.id;
      assert.match(s.id,/^[a-z-]+$/);assert.ok(at.length<=80&&s.title_ru&&s.title_he&&s.goal_ru&&s.body.length,at);
      assert.ok(s.tasks.length>=5||s.body.some(b=>b.trainer),at);
      for(const b of s.body){
        assert.equal(Object.keys(b).length,1,at);
        if(b.table)for(const r of b.table.rows)assert.equal(r.length,b.table.head.length,at+' '+r[0]);
        if(b.forms)for(const v of b.forms.verbs)for(const r of b.forms.rows)assert.ok(c.verbs[v].cells[r],at+' '+v+' '+r);
        if(b.examples)for(const e of b.examples)assert.match(e.he,VOWEL,at);
      }
      for(const k of s.tasks){
        const x=task(c,k),name=at+' '+k.ask_ru;
        if(k.conjugate){assert.ok(x.answers.length>2&&x.answers.every(Boolean),name);continue;}
        if(k.sort){assert.ok(k.sort.items.every(([he,g])=>he&&k.sort.groups[g]),name);continue;}
        assert.ok(x.answer,name);
        if(k.options){assert.ok(k.options.includes(k.answer)&&new Set(k.options).size===k.options.length&&k.note_ru,name);continue;}
        // The answer is not visible in the question.
        const shown=full(k.ask_ru).split(/[^א-ת]+/);
        if(k.form)assert.ok(!shown.includes(full(x.answer)),name);
        if(k.part)assert.ok(c.parts.some(p=>p.id===k.part),name);
      }
    }
  }
});
test('a tutor reads a chapter part by part',()=>{
  for(const c of chapters.values()){
    const whole=Grammar.read({id:c.id});
    assert.deepEqual(whole.chapter_parts.map(p=>p.id),c.parts.map(s=>c.id+'#'+s.id));
    let next=whole.chapter_parts[0].id,n=0;
    while(next){
      const r=Grammar.read({id:next}),size=JSON.stringify(r).length;
      assert.ok(r.ok&&size<14000,next+' '+size);
      assert.match(r.page_url,/&part=/);
      assert.ok(r.coach_only.tasks.every(k=>k.ask_ru&&(k.answer||k.answers)&&!k.hear&&!k.form),next);
      next=r.next?.id;n++;
    }
    assert.equal(n,c.parts.length);
    assert.equal(Grammar.read({id:c.id+'#none'}).error,'GRAMMAR_PART_NOT_FOUND');
  }
  assert.equal(Grammar.read({id:'grammar:hebrew.article.ha#signs'}).error,'GRAMMAR_PART_NOT_FOUND');
});
