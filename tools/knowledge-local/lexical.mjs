// The same matcher as the browser. Local pipes only, no remote dictionary.
import {createInterface} from 'node:readline';
import {readFile} from 'node:fs/promises';
import {plan,rank,prepareSearch} from '../../public/js/knowledge/search.mjs';
globalThis.fetch=async path=>{
  if(path!=='/data/inflection/pealim-infl-v12.json.gz')throw Error('offline');
  return new Response(await readFile(new URL('../../public'+path,import.meta.url)));
};
await prepareSearch();
const send=value=>process.stdout.write(JSON.stringify(value)+'\n');
send({ready:true});
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
  try{
    const {query,pages,stop}=JSON.parse(line);
    if(stop)break;
    const q=plan(query);
    if(!pages){send({groups:q.groups,exact:q.exact});continue;}
    const hits=[];
    const canonical=s=>s.normalize('NFKC').replace(/[\u0591-\u05af\u05bd\u05bf\u05c4\u05c5\u200c-\u200f\u202a-\u202e\u2066-\u2069]/g,'');
    const tokens=s=>canonical(s).match(/[א-ת][א-ת\u05b0-\u05bc\u05c1\u05c2\u05c7]*/gu)||[];
    const marked=tokens(query).filter(w=>/[\u05b0-\u05bc\u05c1\u05c2\u05c7]/u.test(w));
    for(const {pid,text} of pages){
      const hit=rank(q,{text});
      if(hit){
        if(marked.length){
          const actual=tokens(text.slice(hit.start,hit.end));
          if(marked.every(word=>actual.includes(word)))hit.reading='pointed';
          else if(marked.some(word=>actual.includes(word.replace(/\p{M}/gu,''))))hit.reading='unpointed';
        }
        hits.push({pid,...hit});
      }
    }
    send({hits});
  }catch{send({error:'invalid'});}
}
