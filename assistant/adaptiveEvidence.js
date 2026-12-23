'use strict';
// Internal, read-only fold. Nothing here creates a study record or changes a due date.
const policy=require('../public/js/grade-policy');
const aliases=require('../public/js/key-alias-core');
const DAY=86400000;
const groups=['markedKnown','learning','needsReview','scheduleOnly','markedNew','unmarked'];
const empty=()=>Object.fromEntries(groups.map(k=>[k,0]));
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const valid=n=>Number.isSafeInteger(n)&&n>=0&&n<=250000;
const wordKey=k=>typeof k==='string'&&!!k&&k.length<=512&&!/^(?:ft1:|at1:|sent:)/.test(k);
const effective=(map,k)=>map instanceof Map&&map.size?aliases.canonical(map,k):k;

function practiceHistory(rows,{at,aliasMap,annulled=new Set()}){
  // Input in descending replay order. The latest attempt in that channel
  // decides the signal. A second response in the same drill is not a delayed test.
  const latest=new Map();
  for(const row of rows){
    const t=Date.parse(row.reviewed_at);
    if(row.kind!=='review'||annulled.has(String(row.id))||!Number.isFinite(t)||t>at||
       t<at-90*DAY||!wordKey(row.item_key))continue;
    const channel=policy.channelPrefix(row.channel);
    if(!['dictate','reverse','read','listen','cloze','reading'].includes(channel))continue;
    const key=effective(aliasMap,row.item_key);
    if(!wordKey(key))continue;
    let entry=latest.get(key);
    if(!entry){entry=new Map();latest.set(key,entry);}
    const previous=entry.get(channel);
    if(previous){
      if(previous.checked)continue;
      previous.checked=true;
      if(previous.kind==='independent'&&previous.at-t>=DAY&&Number(row.grade)>=1&&Number(row.grade)<=4)previous.kind='delayed';
      continue;
    }
    let meta;
    try{meta=JSON.parse(row.meta_json||'{}');}catch{meta=null;}
    const grade=Number(row.grade);
    const scope=meta?.evidence_scope;
    let kind='unknown';
    if(grade>=1&&grade<=2)kind='difficult';
    else if((grade===3||grade===4)&&meta&&typeof meta==='object'){
      if(meta.hint_kind||meta.input_mode==='tiles'||scope==='assisted_production'||scope==='context_supported'||
         scope==='lexeme'||scope==='cloze'||channel==='cloze')kind='assisted';
      else if(scope==='recognition'||!policy.isProductionChannel(channel))kind='recognition';
      else if(scope==='unsupported_production'&&meta.input_mode!=='tiles')kind='independent';
    }
    entry.set(channel,{kind,at:t,checked:false});
  }
  const outcomes=new Map();
  for(const [key,perChannel] of latest){
    const facts={};
    for(const [channel,v] of perChannel){
      if(v.kind==='delayed')facts[channel]=true;
      if(['assisted','recognition','difficult'].includes(v.kind))facts[v.kind]=true;
    }
    outcomes.set(key,facts);
  }
  return outcomes;
}

function prepare(p){
  if(!p?.version||!Array.isArray(p.scheduled)||!p.manual||typeof p.manual!=='object'||Array.isArray(p.manual))return null;
  const scheduled=new Set(p.scheduled.map(x=>x?.item_key).filter(wordKey));
  let tracked=scheduled.size;
  for(const k of Object.keys(p.manual))if(wordKey(k)&&!scheduled.has(k))tracked++;
  if(!tracked)return null;
  return {manual:p.manual,scheduled,aliases:p.plan_aliases,practice:p.plan_practice,
    tracked,hard:p.plan_difficult};
}
function state(prepared,key){
  const status=has(prepared.manual,key)?prepared.manual[key]:'';
  switch(status){
    case 'ignore':return 'ignore';
    case 'new':return 'markedNew';
    case 'known':return 'markedKnown';
    case 'l1':case 'l2':case 'l3':case 'l4':case 'learning':return 'learning';
    case 'weak':case 'stale':return 'needsReview';
    case '':return prepared.scheduled.has(key)?'scheduleOnly':'unmarked';
    default:return null;
  }
}

// A word may have a manual mark and a practice observation. Only the mark
// buckets are mutually exclusive. No key, answer or grade leaves this fold.
function summarize(entries,p,{unresolved=0,names=0,total}={}){
  if(!p||![unresolved,names,total].every(valid)||!Array.isArray(entries))return null;
  const occurrences=empty(),distinct=empty(),seen=new Set();
  const practice={delayed:0,reverse:0,dictate:0,assisted:0,recognition:0,difficult:0};
  let matched=0,ignored=0;
  for(const {key,count} of entries){
    if(!wordKey(key)||!valid(count)||!count||seen.has(key))return null;
    seen.add(key);
    const bucket=state(p,key);
    if(bucket==='ignore'){ignored+=count;continue;}
    if(!bucket)return null;
    matched+=count;occurrences[bucket]+=count;distinct[bucket]++;
    const facts=p.practice?.get(key);
    if(!facts)continue;
    // An explicit "new" mark always wins. A recall event never overwrites it.
    if(bucket!=='markedNew'){
      if(facts.dictate||facts.reverse)practice.delayed++;
      if(facts.dictate)practice.dictate++;
      if(facts.reverse)practice.reverse++;
    }
    for(const k of ['assisted','recognition','difficult'])if(facts[k])practice[k]++;
  }
  if(total!==matched+ignored+unresolved+names||!(matched+unresolved))return null;
  return {eligible:matched+unresolved,unresolved,matched,distinct_count:Object.values(distinct).reduce((a,b)=>a+b,0),
    occurrences,distinct,...(p.practice instanceof Map?{practice}:{})};
}
module.exports={prepare,state,summarize,practiceHistory,effective,wordKey,groups};
