'use strict';
const fs=require('node:fs'),path=require('node:path'),os=require('node:os');
const {createHash}=require('node:crypto');
const test=require('node:test'),assert=require('node:assert/strict');
const Release=require('../db/benyehudaLearningRelease');
const SEO=require('../public-work-seo');
const {currentBooks}=require('../lib/publicSitemap');

test('concurrent sitemap readers share only a live scan, follow revised pointers, and recheck the actual body',async t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-sitemap-contract-'));
  const id='194',folder=path.join(dir,'benyehuda','works');
  fs.mkdirSync(folder,{recursive:true});
  t.after(()=>{Release.setLive(id,null);fs.rmSync(dir,{recursive:true,force:true});});
  const entry=Release.codePublishedFile(id);
  assert.ok(entry && entry.textKey);
  function published(label,wrong=false){
    const work={text_key:wrong?'invalid':entry.textKey,corpus:{byehuda_id:id},
      rows:Array.from({length:entry.rows},()=>({hebrew_plain:'דוגמה',russian:label})),
      source_meta:{public_learning:{edition_id:entry.editionId}}};
    const bytes=Buffer.from(JSON.stringify({library:{texts:[work]}}));
    const hash=createHash('sha256').update(bytes).digest('hex');
    const name=id+'-'+hash.slice(0,32)+'.json';
    const dest=path.join(folder,name);
    fs.writeFileSync(dest,bytes,{flag:'wx'});
    return {dest,point:{file:'works/'+name,bundle_sha256:hash,unrelated:'PRIVATE'}};
  }
  const a=published('Версия один'),b=published('Версия два');
  Release.setLive(id,a.point);
  assert.ok(!JSON.stringify(Release.publicPointers()).includes('PRIVATE'));
  const pending=Promise.all(Array.from({length:6},()=>currentBooks(dir)));
  Release.setLive(id,b.point);
  fs.unlinkSync(a.dest);
  const rows=await pending;
  assert.ok(rows.every(r=>r===rows[0]&&Release.isCurrentEpoch(r.epoch)));
  assert.ok(rows[0].ids.includes(id));
  const publicItems=[{ref:{kind:'public',slug:'test',workId:'current'}},{ref:{kind:'personal',slug:'private',workId:'hidden'}}];
  assert.equal(SEO.formatSitemap(publicItems,rows[0].ids),SEO.sitemap(publicItems,dir));
  assert.doesNotMatch(SEO.formatSitemap(publicItems,rows[0].ids),/private|hidden/);
  fs.appendFileSync(b.dest,' ');
  await assert.rejects(currentBooks(dir),/checksum mismatch/);
  const wrong=published('Чужое издание',true);Release.setLive(id,wrong.point);
  await assert.rejects(currentBooks(dir),/identity mismatch/);
  fs.unlinkSync(wrong.dest);
  assert.ok(!(await currentBooks(dir)).ids.includes(id));
  Release.setLive(id,null);
  assert.ok(!Release.isCurrentEpoch(rows[0].epoch));
});

test('the shared manifest lookup preserves the first exact key and rejects a malformed retained reference',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'lp-sitemap-reference-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'manifest.json');
  const entry={work_id:'3',body:'works/3-'+'c'.repeat(32)+'.json',body_sha256:'c'.repeat(64)};
  fs.writeFileSync(file,JSON.stringify({works:[entry,{work_id:'3',body:'bad'}],retained_works:[{work_id:'4',body:'bad'}]}));
  assert.equal(Release.codePublishedFile('3',file).sha256,entry.body_sha256);
  assert.throws(()=>Release.codePublishedFile('4',file),/retained work/);
  assert.equal(Release.codePublishedFile('5',file),null);
});
