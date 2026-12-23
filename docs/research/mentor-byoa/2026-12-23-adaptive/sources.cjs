'use strict';
// Offline by default. Only public GETs, no authentication or inference provider.
// The archive, captions and UD text stay outside Git. Report aggregates only.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const root = path.resolve(__dirname, '../../../..');
const { publishedFile, checkBody } = require('../../../../db/benyehudaLearningRelease');
const { stripNiqqud } = require('../../../../public/js/reader-morph');
const folder = path.join(root, '.tmp/mentor/adaptive');
const works = path.join(root, '.tmp/mentor/catalog/benyehuda/works');
const origin = 'https://linguistpro.kolosei.com';
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const reference = [101,279,1246,1405,1207,55752,160,220,19313,226,1527,295];
// v13, four works per genre, 12–100 rows, excluding reference. See report for sample selection.
const comparison = [57888,29718,34941,34677,34894,43383,54300,35080,8367,41636,30953,47264,
  55933,55919,56013,56017,54888,55017,54927,54936,59976,60994,41720,30948];
const queries = ['עכשיו','עבודה','ספר','זמן','בית','חבר','עיר','ללכת','היום','שלום','מים','מקום','צריך','שנה','איפה','דרך'];
const ud = {
  IAHLTwiki:'316cf579ce1c2d0c7ec89b39734b8928cd090045fb0831d5b7b634f042f8bf54',
  IAHLTknesset:'b3434dbac02463f5e8b19140a1f1b3e1d1f95ad1d1c82e4e189e1e972cf099d8'
};
const datasetName = key => 'he_' + key.toLowerCase() + '-ud-test.conllu';
const clipDigest = 'ce76a2135af21341265654844a0dd0a0385b1985d987d9b9bfb6979007700f15';

async function get(url) {
  const r = await fetch(url, {redirect:'error',signal:AbortSignal.timeout(20000)});
  assert.equal(r.status, 200, 'Public fixture unavailable: HTTP ' + r.status);
  const bytes = Buffer.from(await r.arrayBuffer());
  assert.ok(bytes.length && bytes.length <= 12 * 1024 * 1024);
  return bytes;
}
async function verified(file, url, sha, online) {
  if (!fs.existsSync(file)) {
    if (!online) throw new Error('Missing fixture ' + path.basename(file) + '. Use --public to fetch published data.');
    const bytes = await get(url);
    checkBody(bytes,sha);
    fs.writeFileSync(file,bytes,{flag:'wx'});
  }
  const bytes = fs.readFileSync(file);
  checkBody(bytes,sha);
  return bytes;
}
async function book(id, online, records) {
  const release = publishedFile(String(id));
  assert.match(release?.name || '',/^[0-9]{1,8}(?:-[a-f0-9]{32})?\.json$/);
  const bytes = await verified(path.join(works,release.name),
    origin+'/data/benyehuda/works/'+release.name+'?snapshot='+release.sha256,release.sha256,online);
  const texts = JSON.parse(bytes).library.texts;
  assert.equal(texts.length,1);
  const t=texts[0];
  if (release.textKey) {
    assert.equal(t.text_key,release.textKey);
    assert.equal(t.rows.length,release.rows);
    // Older published works have only a pinned content hash, no learning-edition field.
    assert.equal(t.source_meta?.public_learning?.edition_id,release.editionId);
  }
  records.push([id,release.sha256]);
  return {rows:t.rows, total:t.rows.length};
}
async function spoken(online) {
  const file = path.join(folder,'public-clips.json');
  let rows;
  if(fs.existsSync(file))rows=JSON.parse(fs.readFileSync(file,'utf8'));
  else {
    if(!online) throw new Error('Public caption fixture missing. Run with --public.');
    rows=[];
    const ids=new Set();
    for(const q of queries){
      const data=JSON.parse(await get(origin+'/api/mediatheque/examples?q='+encodeURIComponent(q)));
      assert.ok(data.ok && Array.isArray(data.examples));
      for(const {he,id} of data.examples.slice(0,3)){
        if(!id || ids.has(id) || !he || he.length>1000 || rows.includes(he))continue;
        rows.push(he); ids.add(id);
      }
    }
    assert.equal(digest(JSON.stringify(rows)),clipDigest,'The public selection changed. Start a separate measurement.');
    fs.writeFileSync(file,JSON.stringify(rows),{flag:'wx'});
  }
  assert.equal(digest(JSON.stringify(rows)),clipDigest,'Unexpected caption set');
  return rows.map(he=>({kind:'video',rows:[{hebrew_plain:stripNiqqud(he),hebrew_niqqud:he}],total:1}));
}
async function sources(online=false) {
  if(online){fs.mkdirSync(folder,{recursive:true});fs.mkdirSync(works,{recursive:true});}
  const records=[], examples={reference:[],comparison:[]}, external={};
  for(const [group,ids] of Object.entries({reference,comparison})){
    for(const id of ids)examples[group].push(await book(id,online,records));
  }
  examples.spoken=await spoken(online);
  for(const [domain,sha] of Object.entries(ud)){
    const name=datasetName(domain);
    const url='https://raw.githubusercontent.com/UniversalDependencies/UD_Hebrew-'+domain+'/r2.17/'+name;
    external[domain]=(await verified(path.join(folder,name),url,sha,online)).toString('utf8');
  }
  return {examples,external,hashes:{books:digest(JSON.stringify(records)),spoken:clipDigest,...ud}};
}
module.exports={sources,reference,comparison,queries,ud,clipDigest};
