'use strict';
// No learner payload, network or data volume. This reads the bundled Hebrew
// paradigms on demand. Only exact, fully spelled forms enter the response.
// A family offer is not an assignment of meaning to an ambiguous occurrence.
const {pointed}=require('./spokenWordKeys');

function pronounced(cell) {
  const text=typeof cell.translit==='string'?cell.translit.trim():'';
  // Read the stress index from the bundled dictionary. Never pass markup
  // into a page, and fall back to plain transcription if the texts differ.
  const m=typeof cell.translit_html==='string'&&cell.translit_html.match(/^([^<>]*)<b class="v3-conj-stress">([аеёиоуыэюя])<\/b>([^<>]*)$/iu);
  return m && (m[1]+m[2]+m[3]).trim()===text ? (m[1]+m[2]+'\u0301'+m[3]).trim() : text;
}
function compact(lexicon) {
  const forms=new Map();
  function attach(index,key,value) {
    const list=index.get(key);
    if(!list)index.set(key,[value]);
    else if(!list.includes(value))list.push(value);
  }
  for(const p of lexicon.paradigms) {
    const lemma=pointed(p.lemma_niqqud);
    if(!lemma||typeof p.meaning!=='string'||!p.meaning)continue;
    const c=new Map();
    const include=(token,kind,latin)=>{
      if (!token||c.has(token))return;
      c.set(token,{reading:token,kind,translit:typeof latin==='string'?latin.slice(0,50):''});
    };
    for(const [key,cell] of Object.entries(p.cells||{})){
      if(!cell?.he||typeof cell.he!=='string')continue;
      include(pointed(cell.he.replace(/־$/u,'')),key,pronounced(cell));
    }
    include(lemma,'base','');
    const row={lemma,meaning:p.meaning.split(';').slice(0,2).join(',').trim().slice(0,80),
      part:p.pos||'',binyan:p.binyan||'',cells:Array.from(c.values())};
    for(const cell of row.cells){
      attach(forms,cell.reading,row);
    }
  }
  function lookup(readings) {
    const matches=new Set();
    for(const r of readings){
      for(const x of forms.get(r)||[])matches.add(x);
    }
    return Array.from(matches).slice(0,12);
  }
  return {lookup,size:forms.size};
}

const {isMainThread,parentPort,Worker,workerData}=require('node:worker_threads');
if (!isMainThread && workerData?.kind==='spoken-paradigms') {
  const path=require('node:path'),fs=require('node:fs'),zlib=require('node:zlib');
  const file=path.join(__dirname,'../public/data/inflection/pealim-infl-v12.json.gz');
  const dictionary=compact(JSON.parse(zlib.gunzipSync(fs.readFileSync(file))));
  parentPort.on('message',({id,readings})=>parentPort.postMessage({id,families:dictionary.lookup(readings)}));
}

function createParadigmLookup() {
  let worker,sequence=0,idle;
  const requests=new Map();
  function open() {
    const instance=worker=new Worker(__filename,{workerData:{kind:'spoken-paradigms'}});
    const closed=()=>{
      if(instance!==worker)return;
      worker=null;
      for(const job of requests.values()) {clearTimeout(job.timer);job.reject(new Error('FORMS_UNAVAILABLE'));}
      requests.clear();
    };
    instance.on('error',closed);
    instance.on('exit',closed);
    instance.on('message',({id,families})=>{
      const job=requests.get(id);
      if(!job||worker!==instance)return;
      clearTimeout(job.timer);
      requests.delete(id);job.resolve(families);
      if (!requests.size) {
        instance.unref();
        idle=setTimeout(()=>{if(worker===instance&&!requests.size){worker=null;instance.terminate();}},300000);
        idle.unref();
      }
    });
    return instance;
  }
  function lookup(readings) {
    if(!readings.length)return Promise.resolve([]);
    if(requests.size>=32)return Promise.reject(new Error('FORMS_BUSY'));
    clearTimeout(idle);
    const active=worker||open(),id=++sequence;
    return new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>{
        if(worker===active)active.terminate();
      },20000);
      requests.set(id,{resolve,reject,timer});
      active.ref();active.postMessage({id,readings});
    });
  }
  lookup.close=()=>{clearTimeout(idle);return worker?.terminate();};
  return lookup;
}
module.exports={compact,createParadigmLookup};
