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
    for(const {pid,text} of pages){
      const hit=rank(q,{text});
      if(hit) hits.push({pid,...hit});
    }
    send({hits});
  }catch{send({error:'invalid'});}
}
