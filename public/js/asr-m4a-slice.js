/* Bounded MP4 AAC-LC audio remux. Reads box headers + moov only;
   payloads stay in Blob slices. Unsupported input is reported to the caller. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.AsrM4aSlice = factory();
})(globalThis, function () {
  'use strict';
  const MAX_META = 12 * 1024 * 1024;
  const MAX_SAMPLES = 600000;
  const MAX_DURATION = 4 * 3600;
  const fail = reason => { const e = new Error(reason); e.code = 'M4A_SLICE_UNSUPPORTED'; throw e; };
  const demand = (x, reason) => { if (!x) fail(reason); };
  const view = x => new DataView(x.buffer, x.byteOffset, x.byteLength);
  const bytesAt = (v, i, n) => new Uint8Array(v.buffer, v.byteOffset + i, n);
  const literal = (v, i) => String.fromCharCode(...bytesAt(v, i, 4));
  function parseBox(v, start, end) {
    demand(start + 8 <= end, 'Invalid box header');
    const tag = literal(v, start + 4);
    let size = v.getUint32(start), head = 8;
    if (size === 1) {
      demand(start + 16 <= end, 'Invalid extended box header');
      size = Number(v.getBigUint64(start + 8)); head = 16;
    } else if (size === 0) size = end - start;
    demand(Number.isSafeInteger(size) && size >= head && size <= end - start, 'Invalid box length');
    return { tag, start, head, end: start + size };
  }
  function list(v, start, end) {
    const boxes = [];
    while (start < end) {
      demand(boxes.length < 4096, 'Too many boxes');
      const b = parseBox(v, start, end); boxes.push(b); start = b.end;
    }
    return boxes;
  }
  function only(boxes, tag, optional) {
    const hits = boxes.filter(b => b.tag === tag);
    demand(hits.length === 1 || (optional && !hits.length), 'Unsupported ' + tag + ' layout');
    return hits[0];
  }
  async function roots(blob) {
    let i = 0;
    const out = [];
    while (i < blob.size) {
      demand(out.length < 1024 && blob.size - i >= 8, 'Invalid file box layout');
      const v = view(new Uint8Array(await blob.slice(i, i + Math.min(16, blob.size - i)).arrayBuffer()));
      const b = parseBox(v, 0, blob.size - i);
      out.push({ tag:b.tag, start:i, head:b.head, end:i + b.end });
      i += b.end;
    }
    return out;
  }
  function pack32(nums) {
    const out = new Uint8Array(nums.length * 4), v = view(out);
    nums.forEach((n, i) => v.setUint32(i * 4, n));
    return out;
  }
  function head(tag, size) {
    demand(size <= 0xffffffff, 'Container too large');
    const out = new Uint8Array(8); view(out).setUint32(0, size);
    for (let i = 0; i < 4; i++) out[i + 4] = tag.charCodeAt(i);
    return out;
  }
  function box(tag, ...data) {
    const size = 8 + data.reduce((s, x) => s + x.length, 0);
    const out = new Uint8Array(size); out.set(head(tag,size));
    let i = 8;
    for (const x of data) { out.set(x,i); i += x.length; }
    return out;
  }
  // MPEG-4 ES descriptors use variable, up to four, 7-bit size bytes.
  function descriptor(d, start, end, type) {
    demand(start+2<=end && d.getUint8(start++)===type,'Unsupported ES descriptors');
    let size=0, cont=true;
    for(let i=0;i<4 && cont;i++){
      demand(start<end,'Truncated ES descriptor');
      const x=d.getUint8(start++);size=size*128+(x&127);cont=!!(x&128);
    }
    demand(!cont && start+size<=end,'Invalid ES descriptor length');
    return [start,start+size];
  }
  function checkLc(desc, scale) {
    demand(desc.byteLength>=72 && desc.getUint16(24)===0 && desc.getUint16(22)===1,
      'Unsupported MP4 audio sample entry version/reference');
    const ds=only(list(desc,44,desc.byteLength),'esds'), off=ds.start+ds.head;
    demand(ds.end>=off+5 && desc.getUint32(off)===0,'Invalid ES descriptor box');
    const [es,esEnd]=descriptor(desc,off+4,ds.end,3);
    demand(es+3<=esEnd && desc.getUint8(es+2)===0,'External or dependent audio track');
    const [dc,dcEnd]=descriptor(desc,es+3,esEnd,4);
    demand(dc+13<=dcEnd && desc.getUint8(dc)===0x40 && desc.getUint8(dc+1)===0x15,'Not plain MPEG-4 audio');
    const [a,b]=descriptor(desc,dc+13,dcEnd,5);
    demand(b>=a+2 && b-a<=64,'Invalid AAC configuration');
    const word=desc.getUint16(a),rates=[96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
    const rate=rates[(word>>7)&15],ch=(word>>3)&15;
    demand(word>>11===2 && rate===scale && (ch===1 || ch===2) && (word&7)===0 &&
      !bytesAt(desc,a+2,b-a-2).some(Boolean),'Only plain AAC-LC mono/stereo without extension is supported');
  }
  // AAC single-track (cover art is not copied), ordinary sample tables, unit-rate and zero-offset edits only.
  async function inspect(blob) {
    const top = await roots(blob);
    demand(!top.some(x => x.tag === 'moof'), 'Fragmented input');
    const moov = only(top,'moov'), f = only(top,'ftyp'), data = top.filter(x => x.tag === 'mdat');
    demand(data.length && moov.end - moov.start <= MAX_META && f.end - f.start <= 4096, 'Metadata limit');
    const ftyp = new Uint8Array(await blob.slice(f.start, f.end).arrayBuffer());
    const v = view(new Uint8Array(await blob.slice(moov.start,moov.end).arrayBuffer()));
    const children = b => list(v,b.start+b.head,b.end);
    const body = b => b.start+b.head;
    const raw = b => bytesAt(v,b.start,b.end-b.start);
    const dv = b => view(bytesAt(v,body(b),b.end-body(b)));
    const ver0 = (b,min) => { const d=dv(b); demand(d.byteLength >= min && d.getUint8(0) === 0, 'Unsupported ' + b.tag + ' version'); return d; };
    const mv = children(parseBox(v,0,v.byteLength));
    const mvhd = only(mv,'mvhd'), movieScale = ver0(mvhd,100).getUint32(12);
    const trackList = mv.filter(x => x.tag === 'trak').map(children).map(t => {
      const m=children(only(t,'mdia')), h=only(m,'hdlr'), d=dv(h);
      demand(d.byteLength >= 12,'Invalid handler');
      return { t,m,h, tag:literal(d,8) };
    });
    const audio = trackList.filter(x=>x.tag==='soun');
    demand(audio.length === 1 && trackList.length === 1,'Exactly one audio track required');
    const {t,m,h}=audio[0], tkhd=only(t,'tkhd'), mdhd=only(m,'mdhd'), md=ver0(mdhd,24);
    ver0(tkhd,84);
    const scale = md.getUint32(12), minf=children(only(m,'minf')), smhd = only(minf,'smhd'), dinf=only(minf,'dinf');
    demand(movieScale > 0 && scale > 0,'Invalid timescale');
    const edts=only(t,'edts',true);
    const editDuration=edts ? (function () {
      const d=ver0(only(children(edts),'elst'),20);
      demand(d.getUint32(4)===1 && d.getInt32(12)===0 && d.getUint32(16)===0x10000, 'Non-zero start offset/complex edit list');
      demand(d.byteLength===20,'Invalid edit list length');
      return d.getUint32(8);
    })() : null;
    const tab=children(only(minf,'stbl')), stsd=only(tab,'stsd');
    const desc=ver0(stsd,16);
    demand(desc.getUint32(4)===1 && literal(desc,12)==='mp4a' && desc.getUint32(8)===desc.byteLength-8, 'Unsupported codec or sample descriptions');
    checkLc(desc,scale);
    const descRefs=children(dinf);const refs=ver0(only(descRefs,'dref'),20);
    demand(refs.getUint32(4)===1 && refs.getUint32(8)===12 && refs.byteLength===20 && literal(refs,12)==='url ' && refs.getUint32(16)===1,'External data references');
    demand(!tab.some(x=>['ctts','stss','stz2','senc','saio','saiz'].includes(x.tag)), 'Unsupported audio sample layout');
    const time=ver0(only(tab,'stts'),16), ntime=time.getUint32(4);
    demand(ntime===1 && time.byteLength===16,'Only constant-size time steps supported');
    const count=time.getUint32(8), delta=time.getUint32(12);
    demand(count > 0 && count <= MAX_SAMPLES && delta > 0 && (count * delta / scale) <= MAX_DURATION,'Invalid audio duration');
    demand(delta===1024 && count*delta===md.getUint32(16),'Audio metadata duration mismatch');
    const expectedTicks=count*delta*movieScale/scale;
    const ticks = [ver0(mvhd,100).getUint32(16), ver0(tkhd,84).getUint32(20)];
    if(editDuration!==null) ticks.push(editDuration);
    demand(ticks.every(n=>Math.abs(n-expectedTicks)<=1),'Audio track/movie duration mismatch');
    const sz=ver0(only(tab,'stsz'),12), constant=sz.getUint32(4);
    demand(sz.getUint32(8)===count && sz.byteLength===12+(constant ? 0:count*4),'Invalid sample size table');
    const oc=only(tab,'stco',true), co=ver0(oc || only(tab,'co64'),8), width=oc ? 4:8, nc=co.getUint32(4);
    demand(nc>0 && nc<=count && co.byteLength===8+nc*width,'Invalid chunk offsets');
    const sc=ver0(only(tab,'stsc'),20), ns=sc.getUint32(4);
    demand(ns>0 && ns<=nc && sc.byteLength===8+ns*12 && sc.getUint32(8)===1,'Invalid chunk map');
    const map=Array.from({length:ns},(_,i)=>[sc.getUint32(8+i*12),sc.getUint32(12+i*12),sc.getUint32(16+i*12)]);
    demand(map.every(([a,b,c],i)=>a<=nc && b>0 && c===1 && (!i || map[i-1][0]<a)),'Invalid sample mapping');
    const sizes = new Uint32Array(count), offsets = new Float64Array(count);
    let sample=0, k=0, mi=0;
    for(let i=0;i<nc;i++){
      if(map[k+1] && map[k+1][0]===i+1) k++;
      const off=8+i*width;
      let ptr=oc ? co.getUint32(off):Number(co.getBigUint64(off));
      while(mi<data.length && ptr>=data[mi].end) mi++;
      const media=data[mi];
      demand(media && Number.isSafeInteger(ptr) && ptr>=media.start+media.head,'Chunk outside media');
      for (let j=0;j<map[k][1];j++) {
        demand(sample<count,'Too many samples');
        if(sample) demand(ptr>=offsets[sample-1]+sizes[sample-1],'Non-monotonic audio');
        const n=constant || sz.getUint32(12+sample*4);
        demand(n>0 && ptr+n<=media.end,'Sample outside media');
        offsets[sample]=ptr;sizes[sample]=n;ptr+=n;sample++;
      }
    }
    demand(sample===count,'Incomplete sample map');
    return {blob,count,delta,scale,movieScale,sizes,offsets,ftyp,mvhd:raw(mvhd),tkhd:raw(tkhd),mdhd:raw(mdhd),hdlr:raw(h),smhd:raw(smhd),dinf:raw(dinf),stsd:raw(stsd),
      mvhdHead:mvhd.head,tkhdHead:tkhd.head,mdhdHead:mdhd.head};
  }
  function patch32(src,offset,n) {
    demand(n <= 0xffffffff,'Track duration exceeds v0 header');
    const out=src.slice();view(out).setUint32(offset,n);return out;
  }
  function windowBlob(meta, from, to) {
    const { count,delta,scale,movieScale,blob,sizes,offsets }=meta;
    demand(Number.isFinite(from) && Number.isFinite(to) && from>=0 && to>from && from<count*delta/scale && to<=count*delta/scale+0.001,'Invalid window bounds');
    const a=Math.floor(from*scale/delta), b=Math.min(count,Math.ceil(to*scale/delta)), n=b-a;
    const payload=[];let total=0,lo=offsets[a],hi=lo;
    for(let i=a;i<b;i++){
      if (offsets[i]!==hi) {
        demand(payload.length<4096,'Too many discontinuities in audio window');
        payload.push(blob.slice(lo,hi));lo=offsets[i];
      }
      hi=offsets[i]+sizes[i];total+=sizes[i];
    }
    payload.push(blob.slice(lo,hi));
    const mdat=head('mdat',total+8), dur=n*delta, durMovie=Math.round(dur*movieScale/scale);
    const stbl = box('stbl',meta.stsd,box('stts',pack32([0,1,n,delta])),box('stsc',pack32([0,1,1,n,1])),
      box('stsz',pack32([0,0,n]),pack32(sizes.subarray(a,b))),box('stco',pack32([0,1,meta.ftyp.length+mdat.length])));
    const minf=box('minf',meta.smhd,meta.dinf,stbl);
    const mdia=box('mdia',patch32(meta.mdhd,meta.mdhdHead+16,dur),meta.hdlr,minf);
    const trak=box('trak',patch32(meta.tkhd,meta.tkhdHead+20,durMovie),mdia);
    const moov=box('moov',patch32(meta.mvhd,meta.mvhdHead+16,durMovie),trak);
    return {startSec:a*delta/scale,endSec:b*delta/scale,blob:new Blob([meta.ftyp,mdat,...payload,moov],{type:'audio/mp4'})};
  }
  return { inspect,windowBlob };
});
