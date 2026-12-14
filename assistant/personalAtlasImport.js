'use strict';
const {createHash}=require('node:crypto');
const {atlasPreflight}=require('./personalAtlas');
const {MAX_FILE,MAX_DRAFT}=require('./personalAtlasDrafts');
const {validJPEG}=require('./studyChapter');
const shape=x=>!!x&&Object.getPrototypeOf(x)===Object.prototype;
const result=error=>({ok:false,error});
async function importOwnerPackage(body,{u,grant,commit}){
  if(!shape(body)||Object.keys(body).sort().join(',')!=='images,package'||!shape(body.images))return result('ATLAS_UPLOAD_INVALID');
  const check=atlasPreflight(body.package);
  if(!check.ok)return check;
  const refs=Object.keys(body.images);
  if(refs.length!==check.asset_refs.length||!check.asset_refs.every(r=>Object.hasOwn(body.images,r)))return result('ATLAS_IMAGES_MISSING');
  const assets=new Map();
  let n=0;
  for(const ref of refs){
    const b64=body.images[ref];
    if(typeof b64!=='string'||b64.length>Math.ceil(MAX_FILE/3)*4||!/^\/9j\/[A-Za-z0-9+/=]+$/.test(b64))return result('ATLAS_JPEG_REQUIRED');
    const bytes=Buffer.from(b64,'base64');
    if(bytes.length>MAX_FILE||bytes.toString('base64')!==b64||!validJPEG(bytes))return result('ATLAS_JPEG_REQUIRED');
    n+=bytes.length;if(n>MAX_DRAFT)return result('ATLAS_IMAGE_QUOTA');
    assets.set(ref,{bytes,sha256:createHash('sha256').update(bytes).digest('hex')});
  }
  return commit(u,{payload:body.package,assets,grant});
}
module.exports={importOwnerPackage};
