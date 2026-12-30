import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {inspectVerifiedOriginal,openVerifiedOriginalTab,disposeOriginalPlan} from '../public/js/knowledge/remote-file-viewer.mjs';
const result=(bytes,mime='application/pdf',filename='book.pdf')=>{const blob=new Blob([bytes],{type:'application/octet-stream'});return {blob,mime,filename,totalBytes:blob.size,sha256:createHash('sha256').update(Buffer.from(bytes)).digest('hex')};};
const valid='%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF\n';
test('only exact PDF signature/EOF and safe UTF8 plaintext eligible for native viewer',async()=>{
 const pdf=await inspectVerifiedOriginal(result(valid));assert.equal(pdf.kind,'pdf');disposeOriginalPlan(pdf);
 const text=await inspectVerifiedOriginal(result('<html><script>never execute</script></html> שלום','text/plain','sample.txt'));assert.equal(text.kind,'text');disposeOriginalPlan(text);
 for(const v of [result('<html>bad</html>'),result('%PDF-1.7\nnot finished'),result('xx'+valid),result('bad\0text','text/plain','x.txt'),result(Uint8Array.of(255,254),'text/plain','x.txt'),result(valid,'application/pdf','../bad.pdf'),result(valid,'application/pdf','CON.pdf'),{...result(valid),sha256:'wrong'},{...result(valid),sha256:'0'.repeat(64)}])assert.equal((await inspectVerifiedOriginal(v)).kind,null);
 for(const v of [result('<html>hello</html>','text/html','sample.html'),result('zip','application/epub+zip','sample.epub'),result('doc','application/vnd.openxmlformats-officedocument.wordprocessingml.document','sample.docx')])assert.equal((await inspectVerifiedOriginal(v)).reason,'unsupported');
});
test('no URL on invalid plan, unavailable gesture, blocked popup or unsafe opener; isolated child local URL',async()=>{
 const plan=await inspectVerifiedOriginal(result(valid));let opens=0,urls=0,revokes=0,nav='',closed=0,referrer;
 assert.deepEqual(openVerifiedOriginalTab({}, {openWindow:()=>{opens++;}}),{ok:false,reason:'invalid'});
 assert.deepEqual(openVerifiedOriginalTab(plan,{pdfSupported:()=>false,activation:()=>true,openWindow:()=>{opens++;}}),{ok:false,reason:'unsupported'});assert.equal(opens,0);
 assert.deepEqual(openVerifiedOriginalTab(plan,{activation:()=>false,openWindow:()=>{opens++;}}),{ok:false,reason:'gesture'});assert.equal(opens,0);
 assert.deepEqual(openVerifiedOriginalTab(plan,{activation:()=>true,openWindow:()=>null}),{ok:false,reason:'popup'});
 const hostile={get opener(){return {};},set opener(v){},close(){closed++;},URL:{createObjectURL(){urls++;}}};assert.equal(openVerifiedOriginalTab(plan,{openWindow:()=>hostile,activation:()=>true}).ok,false);assert.equal(urls,0);assert.equal(closed,1);
 const popup={opener:{},closed:false,document:{createElement:()=>({}),head:{append(meta){referrer=meta.content;}}},URL:{createObjectURL(blob){assert.equal(blob.type,'application/pdf');urls++;return 'blob:https://example.test/local';},revokeObjectURL(){revokes++;}},location:{replace(url){assert.equal(popup.opener,null);nav=url;}},close(){closed++;}};
 let cleanup;assert.deepEqual(openVerifiedOriginalTab(plan,{activation:()=>true,openWindow:()=>popup,schedule:(f,ms)=>{assert.equal(ms,60000);cleanup=f;}}),{ok:true,kind:'pdf'});assert.equal(nav,'blob:https://example.test/local');assert.equal(referrer,'no-referrer');assert.equal(urls,1);cleanup();assert.equal(revokes,1);assert.equal(openVerifiedOriginalTab(plan,{openWindow:()=>popup,activation:()=>true}).ok,false);
});
