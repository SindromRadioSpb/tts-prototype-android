'use strict';
// Offline only. Give one explicitly shared aggregate per participant.
// Accept only explicitly named, small, regular summary files. Never print input.
const fs=require('node:fs'),path=require('node:path');
const fields=['read','listen','recall','use'];
const bounded=(v,max)=>Number.isSafeInteger(v)&&v>=0&&v<=max;
function exact(v,allowed) {
  return !!v && typeof v==='object' && !Array.isArray(v) &&
    Object.keys(v).length===allowed.length && allowed.every(k=>Object.hasOwn(v,k));
}
function isSummary(v) {
  if(!exact(v,['schema','days','day1','day7','situations','totals']) ||
    v.schema!=='practice.indicators.1'||!bounded(v.days,11000)||!bounded(v.situations,72)||
    ![null,true,false].includes(v.day1)||![null,true,false].includes(v.day7)||
    !exact(v.totals,fields))return false;
  return fields.every(k=>{
    const s=v.totals[k];
    return exact(s,['tried','independent','transfer']) && bounded(s.tried,24) &&
      bounded(s.independent,s.tried) && bounded(s.transfer,s.independent);
  });
}
function percent(part,count) {return count?Math.round(1000*part/count)/10:null;}
function summarize(input,invited) {
  if(!bounded(invited,1000000)||!invited||!Array.isArray(input)||input.length>invited||
      !input.every(isSummary)) throw Error('EXPECTED_OPT_IN_SUMMARIES');
  const started=input.filter(x=>x.days>0);
  const result={invited,received:input.length,noFile:invited-input.length,startedAmongReceived:started.length,
    receivedWithoutAttempt:input.length-started.length};
  for(const name of ['day1','day7']) {
    const observed=started.filter(x=>x[name]!=null);
    const seen=observed.filter(x=>x[name]).length;
    result[name]={returned:seen,observed:observed.length,notYetMeasurable:started.length-observed.length,
      percentAmongObserved:percent(seen,observed.length)};
  }
  result.reachedDialogue=started.filter(x=>x.situations>0).length;
  result.skills={};
  for(const k of fields){
    const rows=started.map(x=>x.totals[k]);
    // Count people, not opportunities. One prolific writer cannot supply a cohort.
    result.skills[k]={peopleWhoTried:rows.filter(x=>x.tried>0).length,
      peopleWithIndependentExample:rows.filter(x=>x.independent>0).length,
      peopleWithLaterTransfer:rows.filter(x=>x.transfer>0).length};
  }
  result.readButNoIndependentSpeech=started.filter(x=>x.totals.read.independent>0&&x.totals.use.independent===0).length;
  return result;
}
function cli(args){
  if(!/^--invited=[1-9]\d{0,6}$/.test(args[0]||'')||args.length<2)throw Error('USAGE');
  const files=new Set();
  const reports=args.slice(1).map(name=>{
    if(!/^linguistpro-summary(?:[-_ ()\d]*)\.json$/i.test(path.basename(name)))throw Error('EXPECTED_SUMMARY_FILENAME');
    const file=fs.lstatSync(name);
    const identity=fs.realpathSync(name);
    if(!file.isFile()||file.isSymbolicLink()||file.size>4096||files.has(identity))throw Error('INVALID_FILE');
    files.add(identity);
    return JSON.parse(fs.readFileSync(name,'utf8'));
  });
  return summarize(reports,Number(args[0].slice(10)));
}
if(require.main===module) {
  try{console.log(JSON.stringify(cli(process.argv.slice(2)),null,2));}
  catch{console.error('Нужны только добровольно переданные сводки. Укажите --invited=N и файлы linguistpro-summary*.json. Исключите дубликаты и резервные копии.');process.exitCode=1;}
}
module.exports={summarize,isSummary};
