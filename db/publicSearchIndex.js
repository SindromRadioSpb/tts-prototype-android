'use strict';

const path=require('node:path');
const {Worker}=require('node:worker_threads');
const {keyOf,queryTerms}=require('./spokenExamples');
const {LEVELS}=require('./speechPassages');

async function withCurrentPublication(catalog, retrieve) {
  const grants=list=>list.map(item=>keyOf(item)+'/'+item.public_stream_allowed).join('|');
  let items=await catalog();
  for (let attempt=0;attempt<3;attempt++) {
    const result=await retrieve(items);
    const fresh=await catalog();
    if (grants(items)===grants(fresh)) return result;
    items=fresh;
  }
  return {ok:false,error:'CATALOG_CHANGED'};
}

// A topic is up to four plain words. Russian words are matched by their stem, Hebrew ones with attached letters.
function topicTerms(query) {
  const words=String(query||'').normalize('NFC').toLowerCase().replace(/ё/g,'е').replace(/[\u0591-\u05c7]/g,'').match(/[а-я]{3,}|[א-ת]{2,}/gu)||[];
  return words.slice(0,4).map(w=>{
    if (/^[א-ת]/.test(w)) return {title:w,ranges:['',...'והבלמשכ'].map(p=>[p+w,p+w+'\u0000'])};
    const stem=w.length<5 ? w : w.replace(/(?:иями|ями|ами|ого|его|ему|ому|ыми|ими|ой|ей|ий|ый|ая|яя|ое|ее|ые|ие|ую|юю|ов|ев|ам|ям|ах|ях|ом|ем|а|я|о|е|у|ю|ы|и|ь)$/u,'');
    return {title:stem,ranges:[[stem,stem+'\uffff']]};
  });
}

// The worker runs the same public catalog reader on its own read-only connection.
// Only bounded pages and projected metadata cross the worker boundary.
function createPublicSearchIndex({filename, dataDir, maxHotBytes=24*1024*1024, maxRowBytes=4*1024*1024}) {
  if (!filename || filename===':memory:' || !dataDir) throw new Error('INDEX_PATH_REQUIRED');
  if (![maxHotBytes,maxRowBytes].every(n=>Number.isSafeInteger(n)&&n>=0)) throw new Error('INDEX_CACHE_LIMIT');
  const options={filename:path.resolve(filename),directory:path.resolve(dataDir,'derived','public-search'),maxHotBytes,maxRowBytes};
  let worker,sequence=0;
  const waiting=new Map();
  function open() {
    const instance=worker=new Worker(path.join(__dirname,'publicSearchWorker.js'),{workerData:options});
    function stopped() {
      if (instance!==worker) return;
      worker=null;
      for (const job of waiting.values()) job.reject(new Error('SEARCH_WORKER_EXIT'));
      waiting.clear();
    }
    instance.on('error',stopped);
    instance.on('exit',stopped);
    instance.on('message',({id,error,value,warning})=>{
      if (warning) {console.warn('[public search]',warning);return;}
      const job=waiting.get(id);
      if (!job) return;
      waiting.delete(id);
      if (!waiting.size) instance.unref();
      if(error) job.reject(new Error(error));
      else job.resolve(value);
    });
    return instance;
  }
  function call(op,payload) {
    return new Promise((resolve,reject)=>{
      if (waiting.size>=64) return reject(new Error('SEARCH_BUSY'));
      const id=++sequence;
      const w=worker || open();
      waiting.set(id,{resolve,reject});
      w.ref();
      try{w.postMessage({id,op,payload});}
      catch(e){waiting.delete(id);if(!waiting.size)w.unref();reject(e);}
    });
  }
  function metadata(rows) {
    return call('metadata',rows.map(({edition_item_id,snapshot_sha256})=>({edition_item_id,snapshot_sha256})));
  }

  function spoken() {
    let starting;
    const prepare=()=>{
      if (!starting) starting=call('prepare').finally(()=>{starting=null;});
      return starting;
    };
    const search=async ({query,prefixes=false,reading='',offset=0,limit=10,focus='',progressive=false}={})=>{
      const terms=queryTerms(query,prefixes,reading);
      if (!terms.length || !Number.isSafeInteger(offset) || offset<0 || !Number.isInteger(limit) || limit<1 || limit>12 ||
          typeof prefixes!=='boolean' || typeof focus!=='string' || (focus && !/^[0-9a-f]{24}$/.test(focus)))
        return {ok:false,error:'BAD_WORD_QUERY'};
      return call('search',{terms,options:{offset,limit,focus,progressive:progressive===true}});
    };
    search.forms=queries=>{
      if(!Array.isArray(queries)||!queries.length||queries.length>56||
          queries.some(q=>typeof q!=='string'||!require('./spokenWordKeys').word.test(q)))return Promise.resolve([]);
      return call('forms',{queries});
    };
    // Which part of which video fits the time and the level. Positions and counts, never the transcript.
    search.passages=async ({seconds,level='alef_plus',query='',words,limit=3,skip=0,works}={})=>{
      const topic=topicTerms(query);
      if (!Number.isInteger(seconds) || seconds<20 || seconds>600 || !LEVELS.includes(level) || typeof query!=='string' || query.length>100 ||
          (words!==undefined && (query || !Array.isArray(words) || !words.length || words.length>12 || words.some(w=>typeof w!=='string' || !/^[א-ת]{2,}$/.test(w)))) ||
          (query.trim() && !topic.length) || !Number.isInteger(limit) || limit<1 || limit>12 || !Number.isInteger(skip) || skip<0 || skip>600 ||
          (works!==undefined && (!Array.isArray(works) || works.length>40 || works.some(x=>!/^[0-9a-f]{64}$/.test(x)))))
        return {ok:false,error:'BAD_PASSAGE_REQUEST'};
      return call('passages',{topic:topic.map(t=>t.ranges),titles:topic.map(t=>t.title),words:words?.map(w=>topicTerms(w)[0].ranges),works,options:{seconds,level,limit,skip}});
    };
    search.prepare=prepare;
    return search;
  }
  return {metadata,spoken,stats:()=>call('stats'),close:async()=>{
    if (!worker) return;
    const current=worker;
    try{await call('close');}finally{await current.terminate();}
  }};
}
module.exports={createPublicSearchIndex,withCurrentPublication};
