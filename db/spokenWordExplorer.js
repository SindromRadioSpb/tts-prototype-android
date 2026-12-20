'use strict';

const Keys=require('./spokenWordKeys');
const {createParadigmLookup}=require('./spokenParadigms');
const defaultLookup=createParadigmLookup();
const clip=s=>String(s||'').replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu,' ').trim().slice(0,90);
const key=({form,reading})=>form+':'+reading;

function makePlan(query,attested,paradigms) {
  const seen=new Set(attested.map(r=>r.reading)),selected=[];
  for (const family of paradigms) {
    const hits=family.cells.filter(x=>seen.has(x.reading));
    if (!hits.length)continue;
    const choices=family.cells.filter(c=>!seen.has(c.reading));
    // Prefer common noun forms over forms with possessive suffixes.
    const cost=cell=>cell.reading===family.lemma?0:cell.kind.includes('-P-')?4:cell.kind.startsWith('IMP')?3:1;
    choices.sort((a,b)=>cost(a)-cost(b));
    selected.push({family,hits,choices});
  }
  const queries=new Set([query]);
  for(let i=0;i<48 && queries.size<56;i++)for(const {choices} of selected) {
    if(choices[i]&&queries.size<56) queries.add(Keys.bare(choices[i].reading));
  }
  return {selected,queries:Array.from(queries)};
}

async function explore(search,{query,expand=false}={},lookup=defaultLookup) {
  const exact=Keys.lookup(query,false);
  if (exact.length!==1 || !Keys.word.test(exact[0]) || typeof expand!=='boolean')return {ok:false,error:'BAD_WORD_QUERY'};
  if(!search?.forms)return {ok:false,error:'FORMS_UNAVAILABLE'};
  const q=exact[0];
  const initial=await search.forms([q]);
  if(!Array.isArray(initial))return {ok:false,error:'CATALOG_CHANGED'};
  const rows=initial.slice(0,16);
  const view={ok:true,query:q,readings:rows,families:[],limited:initial.length>rows.length};
  if(!expand||!rows.length)return view;

  const candidates=await lookup(rows.map(r=>r.reading));
  // Permissions and counts can change while the optional dictionary loads.
  // Regenerate the answer entirely from the last grant-checked inventory.
  const {queries,selected}=makePlan(q,rows,candidates);
  const current=await search.forms(queries);
  if(!Array.isArray(current))return {ok:false,error:'CATALOG_CHANGED'};
  const fresh=current.filter(x=>x.form===q);
  const readings=fresh.slice(0,16);
  const found=new Map(current.map(x=>[key(x),x]));
  const families=[];
  for(const {family,hits,choices} of selected) {
    const related=hits.filter(h=>readings.some(r=>r.reading===h.reading));
    if(!related.length)continue;
    const forms=[];
    for(const part of choices){
      const row=found.get(Keys.bare(part.reading)+':'+part.reading);
      if(!row || !row.lines || row.form===q)continue;
      forms.push({...row,transliteration:clip(part.translit)});
    }
    forms.sort((a,b)=>b.lines-a.lines || b.sources-a.sources);
    families.push({lemma:family.lemma,meaning:clip(family.meaning),reading:related[0].reading,transliteration:clip(related[0].translit),
      variants:forms.slice(0,8)});
  }
  return {ok:true,query:q,readings,families:families.slice(0,6),limited:readings.length<fresh.length || families.length>6};
}
module.exports={explore,makePlan};
