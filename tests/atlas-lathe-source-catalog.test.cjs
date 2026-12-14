'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const read=f=>fs.readFileSync(path.resolve(__dirname,'..',f),'utf8');
test('registers source-based lathe atlas without replacing authored atlas',async()=>{
 const mod=await import(pathToFileURL(path.resolve(__dirname,'../public/js/corpus-registry.js')).href);
 assert.equal(mod.CORPORA.filter(c=>c.id==='atlas:lathe97002').length,1);
 assert.equal(mod.CORPORA.filter(c=>c.id==='atlas:lathe97002-source').length,1);
 assert.equal(mod.corpusById('atlas:lathe97002').kind,'atlas');
 assert.equal(mod.corpusById('atlas:lathe97002-source').kind,'atlas');
 assert.match(mod.corpusById('atlas:lathe97002').desc.fb,/Авторский/);
 assert.match(mod.corpusById('atlas:lathe97002-source').desc.fb,/71 страница/);
});
test('same cached asset versions in routes and service worker',()=>{
 const html=read('public/library.html');
 const host=read('public/js/library-ui.js');
 const assets=[
  html.match(/\/js\/library-ui\.js\?v=\d+/)?.[0],
  html.match(/\/js\/atlas-train\.js\?v=\d+/)?.[0],
  host.match(/\/js\/corpus-registry\.js\?v=\d+/)?.[0],
  host.match(/\/js\/room-b6-core\.js\?v=\d+/)?.[0],
 ];
 for(const asset of assets){
  assert.ok(asset);
  for(const n of ['public/sw.js','server.js']) assert.ok(read(n).includes('"'+asset+'"'), n+' '+asset);
 }
 assert.match(read('public/js/library-ui.js'),/\['a97001rc32','lathe97002','lathe97002-source'\]\.includes\(atlasId\)/);
});

