import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {remoteDocumentSource} from '../public/js/knowledge/whole-document-order.mjs';
const sha=x=>createHash('sha256').update(x).digest('hex');
const identity={documentId:'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',editionId:'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',sha256:sha('fixture')};
const handle='c'.repeat(32),documentHandle='d'.repeat(32),signal=new AbortController().signal;
const value='\u05e9\u05dc\u05d5\u05dd \u05e2\u05d5\u05dc\u05dd \ud83d\ude00';
const info={...identity,sourceVerified:true,count:1,firstAnchor:'txt:1',documentHandle};
const first={...identity,index:0,n:0,anchor:'txt:1',revision:4,text:value.slice(0,5),segment:0,segments:2,totalLength:value.length,textSha256:sha(value),needsOcr:false,unreadable:false,historical:false,prev:null,next:null};
const second={...first,text:value.slice(5),segment:1};
function fixture({initial={},patch0={},patch1={},firstOverride=null}={}){
 const calls=[];const request=async(op,args)=>{
  calls.push({op,args});
  if(op==='document_info')return {...info,...initial};
  if(op==='document_page')return args.segment===0?(firstOverride||{...first,...patch0}):{...second,...patch1};
  if(op==='document_cancel')return {cancelled:true};
  throw Error('unexpected');
 };
 const source=remoteDocumentSource({handle,lessonSource:{...identity,anchor:'txt:1'}},request);
 return {source,calls};
}
test('opaque document handle, valid assembly across Unicode segments, scoped cancellation',async()=>{
 const {source,calls}=fixture();const i=await source.info(signal);const p=await source.page(i,0,'txt:1',signal);assert.equal(p.text,value);
 assert.deepEqual(calls.map(x=>x.args),[{handle},{documentHandle,index:0,segment:0},{documentHandle,index:0,segment:1}]);
 await source.close();assert.deepEqual(calls.at(-1),{op:'document_cancel',args:{documentHandle}});
 await assert.rejects(()=>source.page(i,0,'txt:1',signal),/source-changed/);
});
test('selected document identity and source metadata cannot be substituted',async()=>{
 for(const initial of [{sha256:sha('different')},{documentId:'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee'},{editionId:'ffffffff-ffff-ffff-ffff-ffffffffffff'},{sourceVerified:false},{count:10001},{documentHandle:'../malicious'}]){
  const {source}=fixture({initial});await assert.rejects(()=>source.info(signal),/source-changed/);
 }
});
test('wrong segment identity/hash/position/revision/history/navigation rejected',async()=>{
 for(const options of [
  {patch1:{index:1}},{patch1:{sha256:sha('different')}},{patch1:{revision:5}},{patch1:{text:'corrupted'}},{patch1:{segment:0}},
  {patch1:{unreadable:true}},{patch1:{historical:true}},{patch1:{next:'txt:2'}},{patch1:{prev:'txt:0'}},{patch1:{textSha256:sha('different')}},
  {patch0:{historical:true}},{patch0:{segments:4097}},{patch0:{totalLength:3*1024*1024}}
 ]){
  const {source}=fixture(options);const i=await source.info(signal);await assert.rejects(()=>source.page(i,0,'txt:1',signal),/source-changed/,JSON.stringify(options));
 }
});
