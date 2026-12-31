import test from 'node:test';
import assert from 'node:assert/strict';
import {candidates,clean,csvRows,enrich} from '../public/js/knowledge/catalog.mjs';
import {readFile} from 'node:fs/promises';
import {languages,translator} from '../public/js/knowledge/strings.mjs';

test('knowledge records keep edition identities and treat similarity as a prompt only',()=>{
  const rows=[
    {sha256:'1',workId:'a',editionId:'x',metadata:{title:'ספר חדש',translator:'א',year:'1971',isbn:'978-1-2345-6789-7'}},
    {sha256:'2',workId:'b',editionId:'y',metadata:{title:'סֵפֶר חָדָשׁ',translator:'ב',year:'2010'}},
    {sha256:'3',workId:'c',editionId:'z',metadata:{title:'Другая запись',isbn:'9781234567897'}},
  ];
  const before=structuredClone(rows);
  candidates(rows);
  assert.deepEqual(rows[0].related.sort(),['2','3']);
  assert.deepEqual(rows.map(({related,...d})=>d),before);
});
test('unknown fields are not invented, samples remain partial, Hebrew maqaf separates words',()=>{
  for(const title of ['Оглавление','תוכן העניינים','Sample text']){
    const m=enrich({name:'test.pdf'},{title},[{text:'דג־ים '.repeat(55)}]);
    assert.equal(m.type,'partial');
    assert.equal(m.difficulty,'easy');
    assert.equal(m.author,undefined);
    assert.equal(m.license,undefined);
  }
  assert.equal(enrich({name:'unknown.txt'},{},[]).type,'unknown');
  assert.deepEqual(clean({title:'Title',path:'disk/path',type:'unrecognized'}),{title:'Title'});
});
test('catalogue imports quoted UTF-8 rows, filters non-catalog fields and validates headers',()=>{
  assert.deepEqual(csvRows('Название;Автор;url;path\r\n"Заголовок; ""два""";א;https://example.invalid;hidden'),[
    {title:'Заголовок; "два"',author:'א',source:'https://example.invalid'}]);
  assert.deepEqual(csvRows('כותרת,מחבר,שנה\nספר,א,2024'),[{title:'ספר',author:'א',year:'2024'}]);
  assert.throws(()=>csvRows('wrong,field\na,b'),/csv/);
  assert.throws(()=>csvRows('title\n"no end'),/csv/);
});
test('every knowledge page static label and local storage warning has three locales',async()=>{
  const html=await readFile(new URL('../public/knowledge-classic.html',import.meta.url),'utf8');
  for(const lang of languages){
    const translate=translator(lang);
    for(const [,key] of html.matchAll(/data-t="([^"]+)"/g))assert.notEqual(translate(key),key);
    for(const key of ['access','invalidBackup','quota','storage','stale','unavailable','offline'])assert.notEqual(translate(key),key);
  }
});
