'use strict';
const assert=require('node:assert/strict');
const {test}=require('node:test');
const Zip=require('adm-zip');
const {createHash}=require('node:crypto');
const {readSource,matchesRawSegments,matchesLexicalIntervals,validatedSegments}=require('../mediaqueue/asrEvidence');
const {project}=require('../mediaqueue/translationReview');
const hash=b=>createHash('sha256').update(b).digest('hex');
const lexical=[{start:0,end:1,text:'שלום'},{start:1.4,end:2,text:'תודה'}];
const word={start:1,end:1.3,word:'\n',probability:.67};
function fixture(change=()=>{}, {badHash=false, badJsonl=false, legacy=false}={}){
 const blank={start:1,end:1.3,text:'\n',words:[{...word}],source_window_index:0,source_model_segment_index:0,
   word_provenance:[{window_index:0,model_segment_index:0,model_word_index:0,raw_word:{...word}}]};
 const raw=[{...lexical[0]},blank,{...lexical[1]}];
 const w={window_index:0,status:'decoded',selected_by_vad:true,context_start_sample:0,context_end_sample:48000,absolute_offset_seconds:0,
   model_segments_absolute:[{start:1,end:1.3,text:'\n',words:[{...word}]}],
   model_segments_local:[{start:1,end:1.3,text:'\n',words:[{...word}]}]};
 const manifest={completed:true,processing_profile:'windowed-review',segments:3,pcm:{samples:48000,sample_rate:16000,duration_seconds:3}};
 change(raw,blank,w,manifest);
 const members={'raw/segments.json':Buffer.from(JSON.stringify({segments:raw})),
   'raw/segments.jsonl':Buffer.from((badJsonl?raw.slice(0,2):raw).map(x=>JSON.stringify(x)).join('\n')+'\n'),
   'raw/windows.jsonl':Buffer.from(JSON.stringify(w)+'\n')};
 manifest.files=Object.fromEntries(Object.entries(members).map(([k,b])=>[k,{bytes:b.length,sha256:hash(b)}]));
 if(badHash)manifest.files['raw/windows.jsonl'].sha256='0'.repeat(64);
 const z=new Zip();
 for(const [k,b] of Object.entries(members))z.addFile(k,b);
 if(!legacy)z.addFile('manifest.json',Buffer.from(JSON.stringify(manifest)));
 return z.toBuffer();
}
test('exact hashed whitespace decoder token can be excluded, all canonical lexical raw and table intervals remain required',()=>{
 const bytes=fixture(), originalSha=hash(bytes),source=readSource(bytes);
 assert.deepEqual(source.segments,lexical);
 assert.deepEqual(source.sourceIndices,[0,2]);
 assert.deepEqual(source.omitted,[{source_index:1,start_ms:1000,end_ms:1300,kind:'decoder_whitespace_only'}]);
 const raw=lexical.map(x=>({start_ms:Math.round(x.start*1000),end_ms:Math.round(x.end*1000),text:x.text}));
 assert.equal(matchesRawSegments(source,raw),true);
 assert.equal(matchesRawSegments(source,raw.slice(0,1)),false);
 assert.equal(matchesRawSegments(source,[raw[0],{...raw[1],text:'מחר'}]),false);
 assert.equal(matchesRawSegments(source,[...raw,{start_ms:1000,end_ms:1300,text:'מילה'}]),false);
 assert.equal(matchesLexicalIntervals(source,raw),true);
 assert.equal(matchesLexicalIntervals(source,raw.slice(0,1)),false);
 assert.equal(matchesLexicalIntervals(source,[raw[0],{...raw[1],end_ms:1990}]),false);
 assert.equal(hash(bytes),originalSha);
 const snapshot={library:{texts:[{rows:lexical.map(x=>({hebrew_plain:x.text,russian:'перевод'})),source_meta:{source:{audio:{segments:lexical.map((x,i)=>({...x,i}))}}}}]}};
 assert.equal(project(snapshot,source).rows[1].raw[0].i,2);
});
test('no whitespace exception from bare strings, punctuation, bidi, unknown lexical or missing/mismatched provenance',()=>{
 const cases=[
   (_,r)=>{r.text='.';r.words[0].word='.';r.word_provenance[0].raw_word.word='.';},
   (_,r)=>{r.text='\u200f';r.words[0].word='\u200f';r.word_provenance[0].raw_word.word='\u200f';},
   (_,r)=>{r.text='';},
   (_,r)=>{r.words=[];r.word_provenance=[];},
   (_,r)=>{r.words[0].word='לא';},
   (_,r)=>{r.word_provenance[0].raw_word.word='לא';},
   (_,r)=>{r.word_provenance[0].model_word_index=9;},
   (_,r,w)=>{w.model_segments_absolute[0].words[0].word='כן';},
   (_,r,w)=>{w.model_segments_local[0].words[0].word='כן';},
   (_,r,w)=>{w.model_segments_local[0].words[0].start=1.1;},
   (_,r,w)=>{w.selected_by_vad=false;},
   (_,r)=>{r.end=1;},
   (_,r)=>{r.end=4;r.words[0].end=4;r.word_provenance[0].raw_word.end=4;},
   (_,r)=>{r.words[0].text='כן';},
 ];
 for(const change of cases.slice(2)){
   assert.throws(()=>readSource(fixture(change)),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 }
 // Punctuation and bidi remain ordinary source records (not filtered).
 for(const change of cases.slice(0,2)){
   const source=readSource(fixture(change));
   assert.equal(source.segments.length,3);
   assert.deepEqual(source.omitted,[]);
   const raw=lexical.map(x=>({start_ms:Math.round(x.start*1000),end_ms:Math.round(x.end*1000),text:x.text}));
   assert.equal(matchesRawSegments(source,raw),false);
 }
 assert.throws(()=>readSource(fixture(()=>{}, {badHash:true})),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 assert.throws(()=>readSource(fixture(()=>{}, {badJsonl:true})),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 assert.throws(()=>readSource(fixture(()=>{}, {legacy:true})),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
 assert.throws(()=>validatedSegments([{start:1,end:1.3,text:'\n'}]),{code:'MEDIA_REVIEW_ASR_UNAVAILABLE'});
});
