'use strict';
// The spelling without vowel marks (ktiv male) of a vocalised word, as people write it: דִּבַּרְתִּי → דיברתי.
// Checked for the forms this site teaches, see tests/hebrewSpelling.test.js. It is not a general converter.
const VOWEL=/[\u05b1-\u05bb\u05c7]/,MARKS=/[\u0591-\u05bd\u05bf-\u05c7]/g;
const split=w=>(w.normalize('NFD').match(/[א-ת][\u0591-\u05bd\u05bf-\u05c7]*|[^א-ת]/g)||[]).map(x=>({c:x[0],m:x.slice(1)}));
const has=(x,mark)=>!!x&&x.m.includes(mark);
const DAGESH='\u05bc',HIRIK='\u05b4',TSERE='\u05b5',HOLAM='\u05b9',QUBUTS='\u05bb';
function word(w){
  const a=split(w),letter=x=>x&&/[א-ת]/.test(x.c);
  const mater=a.map((x,i)=>x.c==='ו'&&(has(x,HOLAM)&&!VOWEL.test(a[i-1]?.m||'')&&i>0&&!has(a[i-1],'\u05b0')
    ||has(x,DAGESH)&&!VOWEL.test(x.m)&&!has(x,'\u05b0')&&i>0&&!VOWEL.test(a[i-1].m)&&!has(a[i-1],'\u05b0')));
  let out='';
  a.forEach((x,i)=>{
    const next=a[i+1],before=a[i-1];
    const consonant=(x.c==='ו'&&!mater[i]&&(x.m||letter(next)))||(x.c==='י'&&x.m.length>0);
    const beside=before&&mater[i-1]||next&&mater[i+1]; // טיול, קיוו
    out+=x.c;
    if(consonant&&i>0&&letter(next)&&!beside&&!out.endsWith(x.c+x.c))out+=x.c;
    if(!letter(next))return;
    if(has(x,HIRIK)&&next.c!=='י'&&(has(next,DAGESH)||VOWEL.test(next.m)))out+='י';
    // בֵּרֵךְ, תֵּאֵר: the lengthened vowel of piel is still written with a yod.
    if(i===0&&has(x,TSERE)&&/[רא]/.test(next.c)&&(has(next,TSERE)||has(next,'\u05b7')||has(next,'\u05b0')||has(next,'\u05b2')||mater[i+2])&&a.length>2)out+='י';
    if(has(x,QUBUTS)||has(x,HOLAM)&&!mater[i]&&next.c!=='ו'&&next.c!=='א'&&x.c!=='ו')out+='ו';
  });
  return out.replace(MARKS,'');
}
const full=s=>String(s).split(/(\s+|־)/).map(w=>/[א-ת]/.test(w)?word(w):w).join('');
module.exports={full};
