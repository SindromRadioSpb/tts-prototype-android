'use strict';
const test=require('node:test'), assert=require('node:assert/strict');
const fs=require('node:fs');
const M=require('../public/js/asr-m4a-slice'), T=require('../public/js/transcribe-client');
const {asrWindows: studioWindows}=require('../public/js/asr-transcript');

function ints(values) {
  const b=Buffer.alloc(values.length*4);
  values.forEach((n,i)=>b.writeUInt32BE(n,i*4)); return b;
}
function box(name,...chunks) {
  return Buffer.concat([ints([8+chunks.reduce((s,b)=>s+b.length,0)]),Buffer.from(name),...chunks]);
}
function des(type,b) { if(b.length>=128) throw Error('fixture length');return Buffer.concat([Buffer.from([type,b.length]),b]); }
function fixture(o={}) {
  const scale=8000, count=7040,delta=1024,movieScale=1000, ticks=count*delta/8;
  const ftyp=box('ftyp',Buffer.from('M4A '),ints([0]),Buffer.from('isom'));
  const audio=Buffer.alloc(count*4);
  for(let i=0;i<count;i++) audio.writeUInt32BE(i,i*4);
  const mdat=box('mdat',audio);
  const mvhd=Buffer.alloc(100), tkhd=Buffer.alloc(84), mdhd=Buffer.alloc(24), handler=Buffer.alloc(24);
  mvhd.writeUInt32BE(movieScale,12);mvhd.writeUInt32BE(ticks,16);
  tkhd.writeUInt32BE(ticks,20);
  mdhd.writeUInt32BE(scale,12);mdhd.writeUInt32BE(count*delta,16);
  handler.write('soun',8);
  const enc=Buffer.alloc(28);enc.writeUInt16BE(1,6);
  const decoder=Buffer.alloc(13);decoder[0]=0x40;decoder[1]=0x15;
  const asc=Buffer.alloc(2);asc.writeUInt16BE(((o.objectType||2)<<11)|(11<<7)|(1<<3));
  const es=des(3,Buffer.concat([Buffer.alloc(3),des(4,Buffer.concat([decoder,des(5,asc)]))]));
  const entry=box('mp4a',enc,box('esds',ints([0]),es));
  const stbl=box('stbl',
    box('stsd',ints([0,1]),entry),box('stts',ints([0,1,count,delta])),
    box('stsz',ints([0,4,count])),box('stco',ints([0,1,o.badOffset ? 0 : ftyp.length+8])),
    box('stsc',ints([0,1,1,count,1])));
  const mdia=box('mdia',box('mdhd',mdhd),box('hdlr',handler),box('minf',box('smhd',ints([0,0])),
    box('dinf',box('dref',ints([0,1]),box('url ',ints([1])))),stbl));
  const edts=box('edts',box('elst',ints([0,1,ticks,o.priming || 0,0x10000])));
  const trak=box('trak',box('tkhd',tkhd),edts,mdia);
  const moov=box('moov',box('mvhd',mvhd),trak,...(o.multiTrack ? [trak] : []));
  return new Blob([ftyp,mdat,moov,...(o.fragmented ? [box('moof')] : [])],{type:'audio/mp4'});
}
const asrWindows=d=>[{startSec:0,endSec:900},{startSec:870,endSec:d}];
const options=blob=>({blob,mimeType:'audio/mp4',durationSec:901.12});
const deps={AsrM4aSlice:M,asrWindows};

test('M4A reads only headers/metadata, cuts on access units, and remuxes the unmodified samples',async()=>{
  const input=fixture(), reads=[];
  // Omitting arrayBuffer would fail any whole-file read. Slices only read bytes
  // when their arrayBuffer is explicitly invoked by the parser.
  const blob={size:input.size,slice(a,b){
    const v=input.slice(a,b), ab=v.arrayBuffer.bind(v);
    v.arrayBuffer=()=>{reads.push([a,b]);return ab();};
    return v;
  }};
  const info=await M.inspect(blob);
  assert.equal(info.count,7040);
  const w=M.windowBlob(info,870,901.12);
  assert.equal(w.startSec,869.888);
  assert.equal(w.endSec,901.12);
  assert.equal(reads.length,5); // three root headers and ftyp/moov payloads
  assert.ok(reads.every(([a,b])=>b-a<1024));
  const check=await M.inspect(w.blob);
  assert.equal(check.count,244);
  assert.equal(check.scale,8000);
  const payload=Buffer.from(await w.blob.arrayBuffer());
  for(let i=0;i<check.count;i++) assert.equal(payload.readUInt32BE(check.offsets[i]),6796+i);
});

test('M4A classifier refuses unsupported edits, AAC types, layouts, offsets and truncated containers', async()=>{
  for(const opt of [{priming:1024},{objectType:5},{multiTrack:true},{fragmented:true},{badOffset:true}])
    await assert.rejects(M.inspect(fixture(opt)),e=>e.code==='M4A_SLICE_UNSUPPORTED');
  const a=fixture();await assert.rejects(M.inspect(a.slice(0,a.size-5)), e=>e.code==='M4A_SLICE_UNSUPPORTED');
});

test('Studio plan keys are stable, and the prior single-request result remains usable',async()=>{
  const blob=fixture(),opts=options(blob), a=await T.prepareWindowPlan(deps,opts), b=await T.prepareWindowPlan(deps,opts);
  assert.equal(a.mode,'sliced-m4a');
  assert.equal(a.checkpointVersion,'m4a-aac-lc-v1');
  assert.deepEqual(a.plan,b.plan);
  assert.deepEqual(a.plan,[{startSec:0,endSec:900.096},{startSec:869.888,endSec:901.12}]);
  assert.deepEqual(a.legacy.plan,[{startSec:0,endSec:901.12}]);
  assert.equal(a.legacy.checkpointVersion,null);
  const legacyWords=[{text:'test',start_ms:20,end_ms:50}];
  assert.deepEqual((await T.transcribeFile({}, {...opts, preparedPlan:a.legacy,doneWindows:[{words:legacyWords}]})).words,legacyWords);
  await assert.rejects(T.transcribeFile({}, {...opts, blob:fixture(),preparedPlan:a.legacy}),e=>e.code==='WINDOW_PLAN_MISMATCH');
});

test('fallback is explicit, does not claim windows, and short M4A is unchanged',async()=>{
  const a=await T.prepareWindowPlan(deps,options(fixture({priming:1024})));
  assert.equal(a.mode,'single');assert.equal(a.fallbackReason,'unsupported-m4a-layout');
  assert.deepEqual(a.plan,[{startSec:0,endSec:901.12}]);
  const b=await T.prepareWindowPlan(deps,{...options(fixture()),durationSec:911});
  assert.equal(b.fallbackReason,'duration-mismatch');
  const c=await T.prepareWindowPlan(deps,{...options(fixture()),durationSec:50});
  assert.equal(c.mode,'single');assert.equal(c.fallbackReason,null);
});

test('real local file smoke, when explicitly provided', {skip:!process.env.LP_ASR_TEST_M4A}, async()=>{
  const blob=await fs.openAsBlob(process.env.LP_ASR_TEST_M4A);
  const info=await M.inspect(blob), duration=info.count*info.delta/info.scale;
  const plan=await T.prepareWindowPlan({AsrM4aSlice:M,asrWindows:studioWindows}, {blob,mimeType:'audio/mp4',durationSec:duration});
  assert.equal(plan.mode,'sliced-m4a');
  const expected=studioWindows(duration);
  assert.equal(plan.plan.length, expected.length);
  for(let i=0;i<expected.length;i++){
    const {startSec,endSec}=expected[i];
    const w=M.windowBlob(info,startSec,endSec), sliced=await M.inspect(w.blob);
    assert.equal(w.startSec,plan.plan[i].startSec);assert.equal(w.endSec,plan.plan[i].endSec);
    assert.ok(w.startSec <= startSec && startSec-w.startSec < info.delta/info.scale);
    assert.ok(w.endSec >= endSec && w.endSec-endSec < info.delta/info.scale);
    assert.equal(sliced.delta/info.scale,info.delta/info.scale);
  }
});
test('M4A resumes with only the missing remuxed audio and source-relative timestamps', async()=>{
  const opts=options(fixture()), p=await T.prepareWindowPlan(deps,opts), calls=[], checkpoints=[];
  const mock=async(url,init)=>{
    if(url.endsWith('/upload/v1beta/files')){
      assert.equal(init.headers['X-Goog-Upload-Header-Content-Type'],'audio/mp4');
      calls.push('begin');return Response.json({}, {headers:{'x-goog-upload-url':'https://fixture.test/1'}});
    }
    if(url==='https://fixture.test/1'){
      assert.equal(init.body.type,'audio/mp4');
      assert.equal((await M.inspect(init.body)).count,244);
      calls.push('upload');return Response.json({file:{uri:'https://fixture.test/ready',state:'ACTIVE'}});
    }
    assert.ok(url.endsWith('/interactions'));
    assert.equal(JSON.parse(init.body).input[0].mime_type,'audio/mp4');
    calls.push('decode');
    return Response.json({steps:[{content:[{text:'next',annotations:[{type:'word_info',text:'next',start_index:0,end_index:4,start_offset:'20.0s',end_offset:'20.4s'}]}]}],
      usage:{input_tokens_by_modality:[{modality:'audio',tokens:70}],total_output_tokens:2}});
  };
  const first={text:'before',start_ms:1000,end_ms:1200};
  const result=await T.transcribeFile({apiKey:'not-real',fetch:mock},{...opts,preparedPlan:p,doneWindows:[{words:[first]}],
    onWindowDone(w){checkpoints.push(w);}});
  assert.deepEqual(calls,['begin','upload','decode']);
  assert.equal(result.windows,2);
  assert.deepEqual(result.words.map(w=>[w.text,w.start_ms]),[['before',1000],['next',889888]]);
  assert.equal(checkpoints.length,1);
  assert.equal(checkpoints[0].index,1);
});
