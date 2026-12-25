'use strict';
// What to change in a short text for a lower level. The server only marks the places:
// words outside the most frequent ones of the public library and lines that are too long.
// The wording is the assistant's own, and the learner always comes back to the original.
const {rank}=require('../db/speechPassages');
const {words}=require('../public/js/reader-morph');
// Size of the frequent list and words per sentence. Working limits of this service, not a standard of any course.
const LIMITS={start:[300,6],alef:[600,8],alef_plus:[1000,10],bet:[1600,13],bet_plus:[2400,16],gimel:[3500,20]};
const levels=Object.keys(LIMITS);
function marks(lines,level){
  const [frequent,long]=LIMITS[level];
  return {level,frequent_words:frequent,words_per_sentence:long,
    lines:lines.map(({line,hebrew})=>{
      const all=words(hebrew).filter(w=>/[א-ת]/u.test(w));
      const rare=[...new Set(all.filter(w=>rank(w)>=frequent))].slice(0,12);
      const longest=Math.max(0,...hebrew.split(/[.?!…]+/u).map(s=>words(s).filter(w=>/[א-ת]/u.test(w)).length));
      return {line,...(rare.length?{less_frequent:rare}:{}),...(longest>long?{long_sentence:longest}:{})};
    })};
}
const instruction='To simplify: write your own version of these lines and call it a simplified version, not the original. Keep the facts, the order and the names. '+
  'Replace a word from less_frequent only when a simpler one keeps the meaning, otherwise keep it and explain it once. Split a long_sentence. Use forms you are sure of. '+
  'Then: 1) the learner reads the simplified version and answers one question about the meaning; 2) show the original line and find together what was changed; 3) the learner reads the original. '+
  'less_frequent means rare in the videos of this library: names and simple words can be there too, so judge yourself. '+
  'Save it only if the learner asks: create_material with the title «Упрощённо: …» and the link to the original.';
module.exports={marks,levels,instruction};
