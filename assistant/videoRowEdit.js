'use strict';
// A complete editorial replacement is reviewed together with its audio evidence.
const R=require('../public/js/row-word-timing');
const M=require('../public/js/reader-morph');
const {rowGlossKey}=require('../publication/glossRowKey');
const fields={he_plain:'hebrew_plain',he_niqqud:'hebrew_niqqud',ru:'russian',en:'english',translit:'translit',translit_ru:'translit_ru'};
const fail=code=>{throw Object.assign(new Error(code),{code});};
const signature=s=>M.words(s||'').map(R.skeleton).join(' ');
function replace(row,content,index){
  if(!content||typeof content!=='object'||Array.isArray(content)||Object.keys(content).some(k=>!Object.hasOwn(fields,k)&&!['glosses','mwe'].includes(k)))fail('VIDEO_CONTENT_INVALID');
  const next=structuredClone(row);
  for(const [from,to] of Object.entries(fields)){
    if(from==='en'&&!row.english&&!Object.hasOwn(content,from))continue;
    if(typeof content[from]!=='string'||!content[from].trim()||content[from].length>12000)fail('VIDEO_CONTENT_INCOMPLETE');
    next[to]=content[from].trim();
    if(Object.hasOwn(next,from))next[from]=next[to];
  }
  const plain=M.words(next.hebrew_plain),pointed=M.words(next.hebrew_niqqud);
  if(!plain.length||plain.length>256||plain.length!==pointed.length||plain.some((w,i)=>R.skeleton(w)!==R.skeleton(pointed[i])))fail('VIDEO_HEBREW_FORMS_MISMATCH');
  const count=M.words(next.hebrew_niqqud).length;
  if(!Array.isArray(content.glosses)||content.glosses.length!==count||content.glosses.some(g=>!g||typeof g.gloss!=='string'||!/[\p{L}\p{N}]/u.test(g.gloss)||g.gloss.length>2000))fail('VIDEO_CONTEXT_INCOMPLETE');
  const mwe=content.mwe||[];
  if(!Array.isArray(mwe)||mwe.some(m=>!m||!Number.isInteger(m.from)||!Number.isInteger(m.to)||m.from<0||m.to<m.from||m.to>=count||typeof m.gloss!=='string'||!m.gloss.trim()))fail('VIDEO_CONTEXT_INVALID');
  return {row:next,lexical:signature(row.hebrew_plain??row.he_plain)!==signature(next.hebrew_plain),
    gloss:{order_index:index,key:rowGlossKey(next),model:'assistant-video-edit',glosses:content.glosses.map(g=>({gloss:g.gloss.trim()})),mwe}};
}
module.exports={replace};
