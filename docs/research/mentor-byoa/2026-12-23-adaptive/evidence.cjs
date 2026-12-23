'use strict';
// Counterfactual measurement only. No proficiency score, status migration or writes.
// Distinguish an explicit learner statement from a review schedule entry. Count
// both occurrences and distinct resolved keys, never disclose the keys themselves.
const buckets=['markedKnown','learning','needsReview','scheduleOnly','markedNew','unmarked'];
const has=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const validCount=n=>Number.isSafeInteger(n)&&n>=0&&n<=250000;
const empty=()=>Object.fromEntries(buckets.map(k=>[k,0]));
function evidence(ingredients,projection) {
  if(!projection?.version||!Array.isArray(projection.scheduled)||!projection.manual||
     typeof projection.manual!=='object'||Array.isArray(projection.manual))return null;
  const {key_frequencies:rows,total_token_count:total,proper_name_token_count:names,
    unresolved_token_count:unresolved}=ingredients||{};
  if(!Array.isArray(rows)||rows.length>50000||![total,names,unresolved].every(validCount))return null;
  const scheduled=new Set(projection.scheduled.map(x=>x?.item_key).filter(x=>typeof x==='string'&&x));
  if(!scheduled.size&&!Object.keys(projection.manual).length)return null;
  const tokens=empty(),distinct=empty(),seen=new Set();
  let ignored=0,assigned=0;
  for(const row of rows){
    const {key,token_count:n}=row||{};
    if(!validCount(n)||!n||typeof key!=='string'||!key||seen.has(key))return null;
    seen.add(key);
    const status=has(projection.manual,key)?projection.manual[key]:'';
    let group;
    switch(status){
      case 'ignore':ignored+=n;continue;
      case 'new':group='markedNew';break;
      case 'known':group='markedKnown';break;
      case 'l1':case 'l2':case 'l3':case 'l4':case 'learning':group='learning';break;
      case 'weak':case 'stale':group='needsReview';break;
      case '':group=scheduled.has(key)?'scheduleOnly':'unmarked';break;
      default:return null;
    }
    tokens[group]+=n;distinct[group]++;assigned+=n;
  }
  if(total!==assigned+unresolved+names+ignored||assigned+unresolved===0)return null;
  return Object.freeze({eligible:assigned+unresolved,unresolved,markedIgnore:ignored,properNames:names,
    occurrences:Object.freeze(tokens),distinct:Object.freeze(distinct)});
}
module.exports={evidence};
