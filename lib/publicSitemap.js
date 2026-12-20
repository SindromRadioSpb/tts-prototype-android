'use strict';
// Sitemaps enumerate every public book. All stat, decode and integrity work
// runs outside the HTTP event loop. Concurrent readers share only the current
// job, never another request's publication permissions or prior XML.
const {isMainThread,parentPort,Worker,workerData}=require('node:worker_threads');
const release=require('../db/benyehudaLearningRelease');
const pending=new Map();
function scan(dir){
  const active=pending.get(dir);
  if(active)return active;
  const {epoch,pointers}=release.publicPointers();
  const job=new Promise((resolve,reject)=>{
    const child=new Worker(__filename,{
      workerData:{kind:'sitemap-books',dir,pointers},env:{},
      resourceLimits:{maxOldGenerationSizeMb:384}
    });
    let ids;
    child.once('message',rows=>{ids=rows;});
    child.once('error',reject);
    child.once('exit',code=>{
      if(code||!Array.isArray(ids))reject(new Error('SITEMAP_SCAN_FAILED'));
      else resolve({epoch,ids});
    });
  }).finally(()=>pending.delete(dir));
  pending.set(dir,job);
  return job;
}
async function currentBooks(dir){
  let result=await scan(dir);
  if(!release.isCurrentEpoch(result.epoch))result=await scan(dir);
  if(!release.isCurrentEpoch(result.epoch))throw Error('SITEMAP_REVISION_CHANGED');
  return result;
}
if(!isMainThread&&workerData?.kind==='sitemap-books'){
  for(const [id,file,bundle_sha256] of workerData.pointers)release.setLive(id,{file,bundle_sha256});
  const ids=require('../public-work-seo').verifiedBooks(workerData.dir);
  parentPort.postMessage(ids);
}
module.exports={currentBooks};
