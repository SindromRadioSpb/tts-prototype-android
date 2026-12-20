// Read-only resolution of the immutable release deployed with this application image.
'use strict';
const fs = require('fs'), path = require('path'), crypto = require('crypto');
// The release that ships with this image is the one the Room uses (CORPUS_CATALOG_VERSION), not a frozen v8:
// newer catalogs add works the server must also resolve (links, server-side text).
const ROOM_VERSION = Number((fs.readFileSync(path.join(__dirname, '../public/js/library-ui.js'), 'utf8').match(/const CORPUS_CATALOG_VERSION = (\d+);/) || [])[1]);
if (!Number.isInteger(ROOM_VERSION)) throw new Error('CORPUS_CATALOG_VERSION missing');
const MANIFEST = path.join(__dirname, '../public/data/benyehuda/learning-release-v' + ROOM_VERSION + '.json');
let cached;
// Live corpora (plan docs/superpowers/plans/2026-12-02-live-corpora-p3-benyehuda.md): a dot correction moves a work to a
// new immutable body. The server sets the pointers here at start and after each correction; every reader of a body
// (agent sentences, SEO page) resolves through publishedFile and so reads the corrected one.
const live = new Map();
let liveEpoch=0;
function publicPointers(){
  return {epoch:liveEpoch,pointers:Array.from(live,([id,p])=>[id,p.file,p.bundle_sha256])};
}
function isCurrentEpoch(n){return n===liveEpoch;}
function lookup(rows) {
  const index=new Map();
  for(const item of rows||[]) if(!index.has(item.work_id)) index.set(item.work_id,item);
  return index;
}
function setLive(workId, payload) {
  liveEpoch++;
  const id = String(workId);
  if (payload && /^works\/\d{1,8}-[a-f0-9]{32}\.json$/.test(String(payload.file || '')) && /^[a-f0-9]{64}$/.test(String(payload.bundle_sha256 || ''))) live.set(id, payload);
  else live.delete(id);
}
function publishedFile(workId, manifestPath = MANIFEST) {
  if (!/^\d{1,8}$/.test(String(workId))) return null;
  const pointer = manifestPath === MANIFEST && live.get(String(workId));
  if (pointer) {
    const code = codePublishedFile(workId, manifestPath);
    return { name: path.basename(pointer.file), sha256: pointer.bundle_sha256,
      ...(code && code.textKey ? { textKey: code.textKey, rows: code.rows, editionId: code.editionId } : {}) };
  }
  return codePublishedFile(workId, manifestPath);
}
function codePublishedFile(workId, manifestPath = MANIFEST) {
  if (!/^\d{1,8}$/.test(String(workId))) return null;
  if (!fs.existsSync(manifestPath)) return null;
  let manifest;
  if (manifestPath === MANIFEST) {
    const rootPath = path.join(path.dirname(MANIFEST), 'corpus-catalog-v' + ROOM_VERSION + '.json');
    const stamps = [manifestPath, rootPath].map(file => { const s = fs.statSync(file); return s.mtimeMs + ':' + s.size; }).join('|');
    if (!cached || cached.stamps !== stamps) {
      const bytes = fs.readFileSync(manifestPath), root = JSON.parse(fs.readFileSync(rootPath, 'utf8'));
      checkBody(bytes, root.release_manifest_sha256);
      const parsed=JSON.parse(bytes.toString('utf8'));
      if(!Array.isArray(parsed.works))throw Error('Invalid learning manifest');
      cached = { stamps, works:lookup(parsed.works), retained:lookup(parsed.retained_works) };
    }
    manifest = cached;
  } else {
    const parsed=JSON.parse(fs.readFileSync(manifestPath,'utf8'));
    if(!Array.isArray(parsed.works))throw Error('Invalid learning manifest');
    manifest={works:lookup(parsed.works),retained:lookup(parsed.retained_works)};
  }
  const work = manifest.works.get(String(workId));
  const retained = !work && manifest.retained.get(String(workId));
  if (retained) {
    if (retained.body !== 'works/' + workId + '.json' || !/^[a-f0-9]{64}$/.test(retained.sha256)) throw new Error('Invalid retained work reference');
    return { name: path.basename(retained.body), sha256: retained.sha256 };
  }
  if (!work) return null;
  if (!/^\d{1,8}$/.test(String(workId)) || !new RegExp('^works/' + workId + '-[a-f0-9]{32}\\.json$').test(work.body)
    || !/^[a-f0-9]{64}$/.test(work.body_sha256) || !work.body.includes(work.body_sha256.slice(0, 32))) throw new Error('Invalid published work reference');
  return { name: path.basename(work.body), sha256: work.body_sha256, textKey: work.edition_text_key, rows: work.rows, editionId: work.learning_edition_id };
}
function checkBody(bytes, expected) {
  if (crypto.createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('Published work checksum mismatch');
}
module.exports = { publishedFile, codePublishedFile, setLive, checkBody, publicPointers, isCurrentEpoch };
