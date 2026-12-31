'use strict';
// Build a portable client from the same checkout as the site. Explicit inputs
// only. Never recursively include a developer's profile, books or model cache.
const fs=require('node:fs'), path=require('node:path'), crypto=require('node:crypto');
const AdmZip=require('adm-zip');
const base=path.resolve(__dirname,'../..');
const stamp=new Date('2026-01-01T00:00:00Z');
const scripts=['catalog_db.py','cloud_upload.py','cloud_sync.py','jobs.py','build.py','bridge.py','retrieval.py','neural.py','neural_query.py',
  'launch.py','verify.cjs','revisions.py','layout.py','neural_audit.py','neural_repair.py','docx_scans.py','ocr.py','ocr-engine.cjs','lexical.mjs','extract-local.mjs','Library.cmd',
  // R1 remote access remains disabled until the owner explicitly enables it.
  // Explicit source-only inclusion. Never package a paired profile, key or credential.
  'remote_router.py','remote_worker.py','remote_crypto.cjs','remote_source.py','remote_vault.py'];
const browser=['catalog.mjs','search.mjs','search-lexicon.mjs','extract-archive.mjs','extract-parser.mjs','extract.mjs','remote-crypto.mjs','remote-file-crypto.mjs'];
const modules=['tesseract.js','tesseract.js-core','bmp-js','regenerator-runtime','is-url','node-fetch',
  'whatwg-url','tr46','webidl-conversions','wasm-feature-detect'];
function createPackage(destination){
  const zip=new AdmZip(),listing=[];
  function add(name,bytes){
    const entry=zip.addFile(name,bytes);
    entry.header.time=stamp;
    listing.push(crypto.createHash('sha256').update(bytes).digest('hex')+'  '+name);
  }
  function copy(name){add(name,fs.readFileSync(path.join(base,name)));}
  for(const item of scripts)copy('tools/knowledge-local/'+item);
  for(const item of browser)copy('public/js/knowledge/'+item);
  copy('public/js/atlas-search.js');
  copy('public/js/corpus-fts.js');
  copy('public/data/inflection/pealim-infl-v12.json.gz');
  for(const mod of modules){
    const root=path.join(base,'node_modules',mod);
    for(const relative of fs.readdirSync(root,{recursive:true}).sort()){
      const file=path.join(root,relative);
      if(!fs.lstatSync(file).isFile())continue;
      const name=relative.split(path.sep).join('/');
      const license=/^(license|notice|copying)/i.test(name);
      if(!license && (!/\.(?:c?js|json|wasm)$/.test(name) || /(^|\/)(?:test|tests|examples|demo|bench|node_modules)\//i.test(name)))continue;
      if(mod==='tesseract.js-core'&&!license&&name!=='package.json'&&!/^tesseract-core(?:-(?:simd|relaxedsimd))?(?:-lstm)?\.(js|wasm)$/.test(name))continue;
      if(mod==='tesseract.js'&&!license&&name!=='package.json'&&!name.startsWith('src/'))continue;
      copy('node_modules/'+mod+'/'+name);
    }
  }
  add('Library.cmd',Buffer.from('@echo off\r\ncd /d "%~dp0"\r\ncall "tools\\knowledge-local\\Library.cmd"\r\n'));
  add('SHA256SUMS.txt',Buffer.from(listing.join('\n')+'\n'));
  fs.mkdirSync(path.dirname(destination),{recursive:true});
  zip.writeZip(destination);
}
if(require.main===module)createPackage(path.resolve(process.argv[2]||'public/download/knowledge-local.zip'));
module.exports={createPackage};
