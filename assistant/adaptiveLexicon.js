'use strict';
// Keep occurrences separate until disambiguation is complete. An edition, a
// row, the position within it and a verified occurrence decision form one unit.
const Reader=require('../public/js/reader-morph');
const Notes=require('../public/js/notes-autogen');
const Prefix=require('../public/js/proclitic-segment');
const LexCore=require('../public/js/lexical-resolution-core');
const LexService=require('../public/js/lexical-resolution-service');
const morph=require('../agent/access/wordMorphologyResolver');
const coverage=require('../agent/access/textCoverageResolver');
const evidence=require('./adaptiveEvidence');
const engineCache=new WeakMap();
const letters=x=>Reader.stripNiqqud(x).replace(/[^\u05d0-\u05ea]/g,'');
const vowel=x=>Notes.normVowels(x||'');
const hasVowels=s=>/[\u05b0-\u05bb\u05c7]/u.test(s||'');
function compatible(surface,reading){
  if(!reading)return true;
  const a=letters(surface),b=letters(reading);
  if(a===b)return true;
  // Plene/defective spelling. Require a substantial common consonantal
  // frame. One short spelling is not evidence that an adjacent word fits.
  const k=a.replace(/[יו]/g,'');
  return k.length>=2&&k===b.replace(/[יו]/g,'')&&Math.abs(a.length-b.length)<=2;
}
function contextByOffset(terms,tokens){
  if(!Array.isArray(tokens)||tokens.length!==terms.length)return [];
  const out=[];
  for(let i=0;i<terms.length;i++){
    const token=tokens[i],word=letters(terms[i].surface);
    if(!token||typeof token.word!=='string'||!word||word!==letters(token.word))return [];
    if(typeof token.lemma!=='string'||token.lemma.length>96||typeof token.posDicta!=='string')return [];
    out.push(token);
  }
  return out;
}
function supportedReading(token,surface,reading){
  return !!token && hasVowels(token.niqqud)&&compatible(surface,token.niqqud)&&
    (!hasVowels(reading)||vowel(token.niqqud)===vowel(reading));
}
function forContext(data,token,surface,reading){
  if(!token||!['noun','verb','adjective','numeral','adverb'].includes(token.posDicta))return null;
  const lemma=Reader.stripNiqqud(token.lemma);
  if(!lemma||!supportedReading(token,surface,reading))return null;
  if(data.prefix&&(!token.prefix||!surface.startsWith(letters(token.prefix))))return null;
  const matches=data.entries.filter(c=>c.pos===token.posDicta&&
    (lemma===c.lemma||c.pos==='verb'&&c.past===lemma)&&
    (!token.binyan||!c.binyan||token.binyan===c.binyan));
  if(matches.length!==1)return null;
  const winner=matches[0];
  // A form can be both a substantive and an inflected adjective. Preserve
  // the ambiguity when the stored parser itself lists the other citation.
  const nominal=pos=>['noun','adjective','participle'].includes(pos);
  const alternatives=new Set(Array.isArray(token.lemmas)?token.lemmas.slice(0,20)
    .filter(x=>typeof x==='string').map(x=>Reader.stripNiqqud(x)):[]);
  if(data.entries.some(x=>x.id!==winner.id&&nominal(x.pos)&&nominal(winner.pos)&&
     alternatives.has(x.lemma)))return null;
  return winner;
}

async function lookup(spelling,cache){
  if(!cache.has(spelling))cache.set(spelling,await morph.planCandidates(spelling));
  return cache.get(spelling);
}
// A prefix is not licensed by the first letter alone. Require a legal
// segmentation, a row-bound parse and agreement with the source vowels.
async function stemAt(token,surface,reading,cache){
  if(!supportedReading(token,surface,reading))return null;
  const prefix=letters(token.prefix);
  if(!prefix||prefix.length>5||!surface.startsWith(prefix)||surface.length-prefix.length<2)return null;
  if(!Prefix.enumerateParses(Prefix.skeleton(surface)).some(p=>Prefix.verdictOf(p.segments)===prefix))return null;
  const units=String(token.niqqud).normalize('NFC').match(/[א-ת][֑-ׇ]*/gu)||[];
  if(letters(units.slice(0,prefix.length).join(''))!==prefix)return null;
  const stem=units.slice(prefix.length).join(''),base=letters(stem);
  if(!hasVowels(stem)||!compatible(surface.slice(prefix.length),stem))return null;
  const gate=Reader.functionGate(base);
  if(gate.isFunc&&gate.pos==='particle'&&['preposition','conjunction','pronoun','adverb','particle'].includes(token.posDicta)&&
      Reader.stripNiqqud(token.lemma)===base&&gate.via==='flat')return coverage.functionItem(base,gate);
  // The article may add a dagesh to the initial consonant. Require
  // a single dictionary identity, even when multiple slots agree.
  const variants=new Set([stem]);
  if(/[הבכל]$/.test(prefix)&&units[prefix.length]?.includes('\u05bc'))
    variants.add(stem.replace('\u05bc',''));
  const choices=new Map();
  for(const form of variants){
    const found=await lookup(form,cache);
    if(found.prefix||!found.pointed)continue;
    const entry=forContext(found,token,surface,reading);
    if(entry)choices.set(entry.id,entry);
  }
  return choices.size===1?[...choices.values()][0]:null;
}

async function readerCandidates(surface,nq){
  // Load the same index as the reader only for an actual learner choice.
  // The keying service already owns its lifetime and idle unloading.
  const b=await require('../db/keyingService').ensureLoaded();
  let eng=engineCache.get(b);
  if(!eng){
    const pidMap=new Map();
    for(const p of b.ds.paradigms)if(p.pealim_id)pidMap.set(String(p.pealim_id),p);
    eng={NA:Notes,maps:b.maps,pidMap};
    engineCache.set(b,eng);
  }
  return Reader.analysisCandidates(eng,surface,nq);
}

async function decision(d,off,unit,row,getCandidates=readerCandidates){
  if(!d?.events?.size||!d.key||!d.sid||!d.sourceId)return null;
  const id='lpro:'+d.sourceId+':'+d.sid+':'+off;
  const events=d.events.get(id);
  if(!events?.length)return null;
  const reject={reject:true};
  try{
    const last=LexCore.latest(events,id);
    if(!last||last.action==='clear')return null;
    if(last.text_key!==d.key||last.text_id!==d.sourceId||last.sentence_id!==d.sid||
        last.order_index!==d.order||last.word_offset!==off||!unit)return reject;
    const input={text_key:d.key,text_id:d.sourceId,sentence_id:d.sid,word_offset:off,
      order_index:d.order,surface:unit.surface,niqqud:unit.niqqud,
      sentence_he_niqqud:row.he_niqqud||'',sentence_he:row.he};
    // Never perform a combinatorial search over a user-supplied mark sequence.
    if((await LexCore.sourceAnchor(input))!==last.source_anchor)return reject;
    if(!['confirm_candidate','manual_correction'].includes(last.action))return reject;
    const chosen=last.chosen_analysis;
    let candidates;
    if(last.action==='confirm_candidate'){
      candidates=await getCandidates(unit.surface,unit.niqqud);
      if(!Array.isArray(candidates)||!candidates.some(x=>String(x.pealim_id)===String(chosen.pealim_id)&&
        x.lemma===chosen.lemma&&x.lp_pos===chosen.lp_pos))return reject;
    }
    const confirmed=await LexService.projectExactOccurrence(input,[last],LexCore,candidates);
    if(confirmed?.state!=='resolved')return reject;
    if(chosen.lp_pos==='propernoun')return {name:true};
    if(!/^[א-ת֑-ׇ ״׳'-]{1,90}$/u.test(chosen.lemma)||!/[א-ת]/u.test(chosen.lemma))return reject;
    if(last.action==='manual_correction'&&!chosen.pealim_id&&
        ['noun','adjective','verb','adverb'].includes(chosen.lp_pos)&&!Reader.functionGate(letters(unit.surface)).isFunc){
      // A learner can supply a lemma outside Pealim. Use only the existing
      // canonical mark, at the exact saved location. No new key is persisted.
      const key=Notes.lemmaKey({lemma:chosen.lemma,pos:chosen.lp_pos,word:unit.surface});
      return {manualKey:true,item:{item_key:key,lemma:chosen.lemma,pos:chosen.lp_pos}};
    }
    if(!/^\d{1,10}$/.test(chosen.pealim_id))return reject;
    const options=candidates||await getCandidates(unit.surface,unit.niqqud);
    const exact=options.find(x=>String(x.pealim_id)===chosen.pealim_id&&x.lemma===chosen.lemma&&x.lp_pos===chosen.lp_pos);
    if(!exact)return reject;
    return {item:{item_key:'pid:'+chosen.pealim_id,lemma:chosen.lemma,pos:chosen.lp_pos}};
  }catch{return reject;}
}

function safeForm(t){
  const surface=Reader.stripNiqqud(t.surface);
  return surface&&/[א-ת]/.test(surface)&&surface.length<=90&&
    (t.niqqud||'').length<=150&&compatible(t.surface,t.niqqud);
}

async function identify(t,token,cache){
  const surface=Reader.stripNiqqud(t.surface),reading=t.niqqud||'';
  if(!safeForm(t))return {miss:'alignment'};
  const gate=Reader.functionGate(surface);
  if(gate.isFunc){
    if(gate.pos==='propernoun')return {name:true};
    return {item:coverage.functionItem(surface,gate)};
  }
  const spelling=reading||surface;
  const data=await lookup(spelling,cache);
  const contextual=forContext(data,token,surface,reading);
  if(data.entries.length!==1||data.prefix||!data.pointed){
    const stem=await stemAt(token,surface,reading,cache);
    if(stem)return {item:stem,context:true,split:true};
  }
  if(data.entries.length!==1){
    if(contextual){
      // Independent check on the actual vowel marks. Multiple entries
      // with the same reading and competing meanings remain uncertain.
      const sounded=await lookup(token.niqqud,cache);
      const exact=sounded.pointed&&forContext(sounded,token,surface,reading)?.id===contextual.id;
      if(exact)return {item:contextual,context:true};
    }
    return {miss:data.entries.length?'ambiguous':'missing',cue:!!contextual};
  }
  const item=data.entries[0];
  // Do not assign a learner mark when a guessed prefix or a skeleton
  // lookup disagrees with a verified parse at this precise location.
  const tentative=data.prefix||hasVowels(reading)&&!data.pointed;
  if(tentative&&!contextual&&supportedReading(token,surface,reading)&&token.lemma&&
    ['noun','verb','adjective','propernoun','preposition','pronoun','numeral'].includes(token.posDicta)&&
    token.posDicta!==item.pos){
    return {miss:'conflict'};
  }
  return {item,context:!!contextual&&tentative,tentative:tentative&&!contextual};
}

async function calculate(rows,projection,{details=[],topUnknownLimit=20}={}){
  const prepared=projection?.prepared||evidence.prepare(projection);
  if(!prepared)return {status:'UNAVAILABLE',rank_eligible:false};
  const resolved=new Map(),cache=new Map(),units=[];
  const provenance={confirmed:0,context:0,prefix:0,uncertain:0,ambiguous:0,missing:0,conflict:0,alignment:0};
  let unresolved=0,names=0,total=0;
  for(const [i,row] of rows.entries()){
    const plain=row.he||row.he_niqqud||'';
    const pairs=Reader.alignSurfaceNiqqud(plain,row.he_niqqud||'');
    const d=details[i];
    const context=contextByOffset(pairs,d?.tokens);
    const positions=d?.events?.size?new Map(Reader.joinSplitWords(Reader.tokenize(plain),pairs.map(x=>[x.surface,x.niqqud])).map(x=>[x.off,x])):null;
    const line=[];
    for(const [offset,t] of pairs.entries()){
      if(!Reader.stripNiqqud(t.surface))continue;
      total++;
      const unit=positions?.get(offset);
      const manual=positions?await decision(d,offset,unit,row):null;
      const hit=manual||await identify(t,context[offset],cache);
      if(hit.name){names++;line.push({state:'name'});if(manual)provenance.confirmed++;continue;}
      const key=hit.item&&evidence.effective(prepared.aliases,hit.item.item_key);
      if(!key||!evidence.wordKey(key)||hit.manualKey&&evidence.state(prepared,key)==='unmarked'){
        unresolved++;provenance[hit.miss||'conflict']++;
        line.push({state:'unresolved'});continue;
      }
      if(manual)provenance.confirmed++;
      if(hit.context)provenance.context++;
      if(hit.split)provenance.prefix++;
      const state=evidence.state(prepared,key);
      if(hit.tentative&&state!=='ignore')provenance.uncertain++;
      const entry=resolved.get(key);
      if(entry)entry.freq++;
      else resolved.set(key,{...hit.item,item_key:key,freq:1});
      const practice=prepared.practice?.get(key);
      line.push({key,state,tentative:!!hit.tentative,struggle:!!prepared.hard?.has(key),
        assisted:practice?.assisted===true,delayed:!!(practice?.reverse||practice?.dictate)});
    }
    units.push(line);
  }
  const entries=[...resolved.values()].map(x=>({key:x.item_key,count:x.freq}));
  const split=evidence.summarize(entries,prepared,{unresolved,names,total});
  if(!split)return {status:'UNAVAILABLE',rank_eligible:false};
  const report=coverage.reportForResolved({resolved,projection:projection.prepared?projection:{...projection,prepared},
    forPlan:true,topUnknownLimit,
    unresolvedTokens:unresolved,properNameTokens:names,tokenTotal:total});
  if(!report.counts||report.counts.eligible_denominator!==split.eligible)return {status:'UNAVAILABLE',rank_eligible:false};
  // These transient per-line units are for workload calculation only. Do
  // not spread the internal result into any user, assistant or log payload.
  return {...report,split,provenance,units};
}
module.exports={calculate,decision,identify,readerCandidates,contextByOffset,forContext,compatible};
