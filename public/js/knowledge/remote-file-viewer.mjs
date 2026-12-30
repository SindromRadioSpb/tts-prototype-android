// Native viewer handoff for an explicitly verified R2 source. No source file
// is ever written to local storage or sent to any external viewer.
import {sha256Hex} from './remote-crypto.mjs';
import {hasVerifiedRemoteFile} from './remote-file.mjs';
const plans=new WeakMap();
const FILE_MAX=64*1024*1024,TEXT_VIEW_MAX=8*1024*1024;
const bytesText=bytes=>new TextDecoder('ascii').decode(bytes);
const safeName=name=>typeof name==='string'&&name.length>0&&new TextEncoder().encode(name).length<=180&&!/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069<>:"/\\|?*]/u.test(name)&&!/^[ .]|[ .]$/.test(name)&&!/[\ud800-\udfff]/u.test(name)&&!/^(CON|PRN|AUX|NUL|COM[1-9¹²³]|LPT[1-9¹²³])$/i.test(name.split('.')[0].trim());
function verifiedShape(v){return v&&v.blob instanceof Blob&&v.blob.type==='application/octet-stream'&&Number.isSafeInteger(v.totalBytes)&&v.totalBytes>0&&v.totalBytes<=FILE_MAX&&v.blob.size===v.totalBytes&&safeName(v.filename)&&typeof v.sha256==='string'&&/^[a-f0-9]{64}$/.test(v.sha256);}
export async function inspectVerifiedOriginal(result){
  if(!verifiedShape(result))return {kind:null,reason:'invalid'};
  let mime,kind;
  if(result.mime==='application/pdf'&&/\.pdf$/i.test(result.filename)){
    if(result.totalBytes<20)return {kind:null,reason:'invalid'};
    const header=bytesText(await result.blob.slice(0,16).arrayBuffer());
    const tail=bytesText(await result.blob.slice(Math.max(0,result.totalBytes-2048)).arrayBuffer());
    if(!/^%PDF-(?:1\.[0-7]|2\.0)(?:\r|\n)/.test(header)||!/%%EOF[\x00\t\n\f\r ]*$/.test(tail))return {kind:null,reason:'invalid'};
    kind='pdf';mime='application/pdf';
  }else if(result.mime==='text/plain'&&/\.txt$/i.test(result.filename)){
    if(result.totalBytes>TEXT_VIEW_MAX)return {kind:null,reason:'unsupported'};
    try{const text=new TextDecoder('utf-8',{fatal:true}).decode(await result.blob.arrayBuffer());if(/[\u0000-\u0008\u000b\u000e-\u001f\u007f-\u009f]/u.test(text))return {kind:null,reason:'invalid'};}
    catch{return {kind:null,reason:'invalid'};}
    kind='text';mime='text/plain;charset=utf-8';
  }else return {kind:null,reason:'unsupported'};
  // Normally the R2 receiver's opaque Blob identity proves the exact same
  // manifest/bytes. An alternate consumer without that proof must hash its
  // actual Blob; never trust a caller-supplied digest string alone.
  if(!hasVerifiedRemoteFile(result)){let bytes;try{bytes=new Uint8Array(await result.blob.arrayBuffer());if(bytes.byteLength!==result.totalBytes||await sha256Hex(bytes)!==result.sha256)return {kind:null,reason:'invalid'};}catch{return {kind:null,reason:'invalid'};}finally{bytes?.fill(0);}}
  const plan=Object.freeze({kind,reason:null});plans.set(plan,result.blob.slice(0,result.totalBytes,mime));return plan;
}
export function disposeOriginalPlan(plan){if(plan)plans.delete(plan);}
// This is synchronous and must be invoked only on a current explicit gesture,
// after the caller has freshly verified account + E2E session + PC permission.
// A blank tab initially contains no script or data; clear its opener and set
// a no-referrer policy before a child-owned object URL is created. The native
// viewer is an explicitly released temporary local copy, just like a download:
// the source tab retains no object URL or raw bytes after the handoff.
export function openVerifiedOriginalTab(plan,{openWindow=(...args)=>window.open(...args),activation=()=>globalThis.navigator?.userActivation?.isActive!==false,schedule=(fn,ms)=>setTimeout(fn,ms),pdfSupported=()=>globalThis.navigator?.pdfViewerEnabled!==false}={}){
  const blob=plans.get(plan);if(!(blob instanceof Blob))return {ok:false,reason:'invalid'};
  if(plan.kind==='pdf'&&!pdfSupported())return {ok:false,reason:'unsupported'};
  if(!activation())return {ok:false,reason:'gesture'};
  let popup,url,revoke;
  try{
    popup=openWindow('about:blank','_blank');if(!popup||popup.closed)return {ok:false,reason:'popup'};
    popup.opener=null;if(popup.opener!==null)throw Error('opener');
    const doc=popup.document,meta=doc.createElement('meta');meta.name='referrer';meta.content='no-referrer';doc.head.append(meta);
    if(!popup.URL?.createObjectURL||!popup.URL?.revokeObjectURL)throw Error('blob');
    revoke=popup.URL.revokeObjectURL.bind(popup.URL);url=popup.URL.createObjectURL(blob);if(typeof url!=='string'||!url.startsWith('blob:'))throw Error('blob');
    // No arbitrary URL, path, external PDF renderer, HTML or script is loaded.
    popup.location.replace(url);plans.delete(plan);
    // The child/document owns the URL and unload revokes it. This is a bounded
    // best-effort extra cleanup, not a promise to erase a rendered native tab.
    try{schedule(()=>{try{revoke(url);}catch{}},60000);}catch{}
    return {ok:true,kind:plan.kind};
  }catch{
    if(url&&revoke)try{revoke(url);}catch{}try{popup?.close();}catch{}return {ok:false,reason:'popup'};
  }
}
