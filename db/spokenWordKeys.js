'use strict';
// Typed words and lexical metadata only. Synthetic search keys never appear
// in a returned URL, and are never supplied by a client as SQL fragments.
const word=/^[א-ת][א-ת״׳]{0,48}$/u;
const mark=/[\u05b0-\u05bc\u05c1\u05c2\u05c7]/u;
const canonical=s=>String(s||'').normalize('NFC')
  .replace(/[\u0591-\u05af\u05bd\u05bf\u05c4\u05c5]/gu,'')
  .replace(/['’]/g,'׳').replace(/"/g,'״');
const bare=s=>canonical(s).replace(/[\u05b0-\u05bc\u05c1\u05c2\u05c7]/gu,'');
function pointed(text){
  const s=canonical(text);
  return s.length<=126 && mark.test(s) && word.test(bare(s)) && /^[א-ת]/u.test(s) ? s : '';
}
const numbered=(surface,reading)=>'V'+surface+':'+reading;
const translated=s=>'G'+s;
const isExtra=key=>key[0]==='V'||key[0]==='G';
function split(key){
  const i=key.indexOf(':');
  return key[0]==='V' && i>1 ? {form:key.slice(1,i),reading:key.slice(i+1)} : null;
}
function lookup(query,prefixes,reading=''){
  if (typeof query!=='string'||query.length>80||typeof reading!=='string'||reading.length>126)return [];
  const q=bare(query.trim()).toLowerCase().replace(/ё/g,'е');
  if (/^[а-я]{1,48}$/u.test(q))return reading?[]:[q,translated(q)];
  if (!word.test(q)||q.length>48) return [];
  if (reading) {
    const r=pointed(reading);
    if (prefixes||!r||bare(r).replace(/[יו]/g,'')!==q.replace(/[יו]/g,''))return [];
    return [numbered(q,r)];
  }
  return prefixes?[q,...Array.from('והבכלמש',p=>p+q)]:[q];
}
// Do not pick a Russian noun out of an idiom or a grammatical explanation.
// This receives only occurrence glosses validated by the publication layer.
function glosses(text){
  if(typeof text!=='string'||text.length>120)return [];
  return text.toLowerCase().replace(/ё/g,'е').split(/[,;]/,4)
    .map(s=>s.trim()).filter(s=>/^[а-я]{2,42}$/u.test(s));
}
function add(terms,tokens,plain,meanings){
  for (let i=0; i<tokens.length; i++){
    const r=pointed(tokens[i]);
    if(r){
      const a=bare(r), b=bare(plain[i]);
      terms.add(numbered(a,r));
      if(a!==b && word.test(b))terms.add(numbered(b,r));
    }
    if (meanings?.[i])for (const g of glosses(meanings[i]))terms.add(translated(g));
  }
}
function matched(terms,token,surface,meaning) {
  const selected=split(terms[0]);
  if(selected)return pointed(token)===selected.reading &&
    (bare(token)===selected.form || bare(surface)===selected.form);
  if(terms[1]?.[0]==='G')return glosses(meaning).includes(terms[0]);
  return terms.includes(bare(token))||terms.includes(bare(surface));
}
function queryOf(terms){return split(terms[0])?.form||terms[0];}
const TRANSLATION_PENALTY=2800;
function prioritize(terms,key) {
  const preferred=terms[1]?.[0]==='G'?terms[1]:terms[0];
  return key===preferred ? 0 : preferred[0]==='G'?TRANSLATION_PENALTY:300;
}
module.exports={canonical,bare,pointed,word,lookup,numbered,translated,isExtra,split,glosses,add,matched,queryOf,prioritize,TRANSLATION_PENALTY};
