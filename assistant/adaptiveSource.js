'use strict';
// Bounded, read-only projection of an edition already admitted by publicDirectory
// or the learner's cloud grant. No external morphology service and no writes.
const fs=require('node:fs/promises');
const path=require('node:path');
const {promisify}=require('node:util');
const unzip=promisify(require('node:zlib').gunzip);
const {createHash}=require('node:crypto');
const Parse=require('../public/js/corpus-place-parse');
const playback=require('../public/js/playback-source');
const personalMedia=require('../public/js/personal-media');
const DIGEST=/^[0-9a-f]{64}$/;
const sha=s=>createHash('sha256').update(s).digest('hex');
const plain=r=>String(r?.hebrew_plain??r?.he_plain??r?.he??'').trim();
const pointed=r=>String(r?.hebrew_niqqud??r?.he_niqqud??'').trim();
const bounded=(x,n)=>Array.isArray(x)&&x.length<=n?x:[];
const lineId=r=>String(r?.row_id??r?.sentence_id??r?.id??'');
const validOrder=r=>Number.isSafeInteger(r?.order_index)&&r.order_index>=0;
const listKey=(r)=>sha(plain(r)).slice(0,16)+':'+r.order_index;

async function readParse(root,kind,edition,work,rows){
  if(!root||!['pc','by'].includes(kind)||!DIGEST.test(edition))return null;
  const filename=path.join(root,'corpus-parse',kind,edition+'.json');
  try{
    const stat=await fs.stat(filename);
    if(!stat.isFile()||stat.size>4*1024*1024)return null;
    let bytes=await fs.readFile(filename);
    if(bytes[0]===31&&bytes[1]===139)bytes=await unzip(bytes,{maxOutputLength:12*1024*1024});
    const parsed=JSON.parse(bytes);
    if(parsed?.v!==1||parsed.src?.edition!==edition||parsed.src?.kind!==kind||
        (kind==='by'&&String(parsed.src.id)!==String(work))||
        typeof parsed.model!=='string'||!parsed.model.startsWith('dicta-morph-'))return null;
    const wanted=new Set(rows.filter(validOrder).map(listKey)),found=new Map();
    for(const value of bounded(parsed.rows,60000)){
      if(!Array.isArray(value)||value.length<3)continue;
      const key=value[0]+':'+value[1];
      if(!wanted.has(key))continue;
      if(found.has(key)){found.set(key,null);continue;}
      const packed=bounded(value[2],400);
      if(!packed.length||packed.some(t=>!Array.isArray(t)||typeof t[0]!=='string'||t[0].length>150))continue;
      found.set(key,packed.map(Parse.unpack));
    }
    return found;
  }catch{return null;}
}

async function timings(doc,rows){
  const m=doc?.source_meta||{};
  const a=m.source?.audio||m.source?.captions||m.audio;
  if(!a||a.timingDropReason||!rows.length||rows.length>50000)return null;
  try{
    if(personalMedia.eligible(doc)){
      const result=await personalMedia.verify(doc,rows,m.personal_replay);
      return result?.entries||null;
    }
    if(m.playback_source){
      const view=await playback.youtubeView(a,rows,m.playback_source);
      if(!view?.entries||view.reason)return null;
      return view.entries;
    }
    return playback.safeEntries(a,rows.length);
  }catch{return null;}
}

function boundClock(rows,entries){
  // Require a one-to-one, monotonic clock. A missing end never means the
  // next line begins when this one ends. Do not extrapolate over a blind gap.
  const times=new Map();
  if(!Array.isArray(entries)||!entries.length)return times;
  let last=-1;
  for(const e of entries){
    if(!Number.isSafeInteger(e?.o)||e.o<=last)return new Map();
    last=e.o;
    if(e.blind||!Number.isFinite(e.t)||!Number.isFinite(e.end)||e.t<0||e.end<=e.t||
        e.end>86400||e.end_o!=null&&e.end_o!==e.o+1||rows[e.o]?.order_index!==e.o)continue;
    times.set(e.o,{start:e.t,end:e.end});
  }
  return times;
}

function privateContext(doc,rows,bundle){
  const id=String(doc.text_id??doc.id??''),key=String(doc.text_key||'');
  if(!id||!key||id.length>300||key.length>300)return null;
  const ids=new Set(rows.map(lineId).filter(Boolean)), events=new Map(), parses=new Map();
  const advanced=bundle?.notes_advanced;
  for(const x of bounded(advanced?.lexical_resolution_events,30000)){
    const sid=String(x?.sentence_id||'');
    if(!ids.has(sid)||String(x.text_id)!==id||x.text_key!==key||
       !Number.isInteger(x.word_offset)||x.word_offset<0||x.word_offset>3600)continue;
    const k='lpro:'+id+':'+sid+':'+x.word_offset;
    if(x.occurrence_id!==k||!Number.isInteger(x.order_index))continue;
    if(!events.has(k))events.set(k,[]);
    events.get(k).push(x);
  }
  for(const x of bounded(advanced?.sentence_morph,50000)){
    const sid=String(x?.sentence_id||'');
    if(!ids.has(sid)||String(x.text_id)!==id||!String(x.model_version||'').startsWith('dicta-morph-'))continue;
    const tokens=bounded(x.tokens,400);
    // Only complete token sequences are considered. Stale data cannot
    // disambiguate a homograph after surrounding text changed.
    if(tokens.length)parses.set(sid,parses.has(sid)?null:tokens);
  }
  return {id,key,events,parses};
}

async function project(doc,{start=1,root,reference,bundle,includeContext=false}={}){
  const full=Array.isArray(doc?.rows)?doc.rows:doc?.sentences;
  if(!Array.isArray(full)||!full.length)return null;
  const first=Number.isInteger(start)&&start>=1&&start<=full.length?start:1;
  const rows=full.slice(first-1,first-1+48);
  const parse=includeContext&&reference?await readParse(root,reference.kind,reference.edition,reference.work,rows):null;
  const saved=includeContext&&bundle?privateContext(doc,rows,bundle):null;
  const clock=boundClock(full,await timings(doc,full));
  const gloss=doc.word_gloss_ai_layer?.rows;
  const annotations=Array.isArray(gloss)?new Map(gloss.filter(x=>validOrder(x)).map(x=>[x.order_index,x])):null;
  const seenIds=new Set(),duplicates=new Set();
  if(saved)for(const r of full){
    const key=lineId(r);if(seenIds.has(key))duplicates.add(key);seenIds.add(key);
  }
  const details=rows.map((r,i)=>{
    const order=first-1+i,sid=lineId(r);
    if(!validOrder(r)||r.order_index!==order)return {};
    const personal=saved&&sid&&!duplicates.has(sid)?saved:null;
    const tokens=personal?.parses.get(sid)||parse?.get(listKey(r));
    return {order,timing:clock.get(order),tokens,gloss:annotations?.get(order),
      ...(personal?{sourceId:personal.id,key:personal.key,sid,events:personal.events}:{})};
  });
  return {rows,total:full.length,first,details,
    gloss:details.map((v,i)=>v.gloss&&({...v.gloss,order_index:i})).filter(Boolean)};
}
module.exports={project,plain,pointed,readParse,boundClock,privateContext};
