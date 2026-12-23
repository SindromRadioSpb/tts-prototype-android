'use strict';
// Same token rendering in an isolated browser without the learner's account.
// No sentence overlay or owner overrides. Cross-engine consistency is not an accuracy label.
const assert=require('node:assert/strict');
const path=require('node:path');
const {sources}=require('./sources.cjs');
const {predictor,synthetic}=require('./benchmark.cjs');
const {add,ownGold,udGold,category}=require('./reference.cjs');
const {analyze}=require('../../../../assistant/planRecommendations');
const coverage=require('../../../../agent/access/textCoverageResolver');
const room=require('../../../../public/js/learning-compass-ingredients');
const functions=require('../../../../public/data/inflection/pealim-function-links.v1.json');
const {DATASET_PATH}=require('../../../../agent/access/wordMorphologyResolver');

async function isolatedReader(tokens) {
  const {chromium}=require('playwright');
  const express=require('express');
  const server=express().use(express.static(path.resolve(__dirname,'../../../../public'))).listen(0,'127.0.0.1');
  let browser;
  try{
    await new Promise((ok,no)=>{server.once('listening',ok);server.once('error',no);});
    const origin='http://127.0.0.1:'+server.address().port;
    browser=await chromium.launch({channel:process.env.CHROME_CHANNEL||'chrome'});
    const page=await browser.newPage({serviceWorkers:'block'});
    await page.route('**/*',r=>{
      const u=new URL(r.request().url());
      if(u.origin!==origin||r.request().method()!=='GET')return r.abort();
      if(u.pathname.startsWith('/api/'))return r.fulfill({status:401,json:{ok:false}});
      return r.continue();
    });
    await page.goto(origin+'/library.html',{waitUntil:'domcontentloaded'});
    await page.waitForFunction(()=>!!(window.ReaderMorph&&window.LemmaCanon&&window.InflectionDict&&window.PealimFunctionLinks));
    const keys=await page.evaluate(async pairs=>{
      const R=window.ReaderMorph,engine=await R.ensureEngine(),out=[];
      for(const [surface,nq] of pairs) {
        const card=await R.resolveCore(engine,surface,nq);
        out.push({key:R.statusKeyForCard(engine.NA,card,nq,surface)||'',
          exact:card.label==='exact'&&!card.selectionRequired,pos:card.pos||''});
      }
      return out;
    },tokens);
    assert.equal(keys.length,tokens.length);
    assert.ok(keys.some(k=>k.key.startsWith('pid:')),'No dictionary key produced by Reader');
    return keys;
  }finally{if(browser)await browser.close();server.close();}
}
async function run(){
  const {examples,external}=await sources(false);
  const predictorFn=predictor(), projection=synthetic(),pairs=new Map(),corpus=[];
  const roomResolver=room.buildResolver(JSON.parse(require('node:zlib').gunzipSync(require('node:fs').readFileSync(DATASET_PATH))),functions);
  for(const [domain,items] of Object.entries(examples)){
    for(const input of items){
      let sourceRows;
      await analyze(input,{projection,privateItem:false,match:()=>({points:0}),budget:{terms:0},
        calculate:async(rows,...args)=>{sourceRows=rows;return coverage.calculate(rows,...args)}});
      for(const {surface,vocalized,freq} of coverage.collectTokenTypes(sourceRows).types.values()){
        const pred=await predictorFn(surface,vocalized);
        if(pred.route==='name')continue;
        const roomId=room.resolveToken(vocalized||surface,roomResolver);
        const planKey=pred.assigned?pred.itemKey:null,roomKey=roomId?'pid:'+roomId:null;
        const key=JSON.stringify([surface,vocalized]);
        if(!pairs.has(key))pairs.set(key,pairs.size);
        corpus.push({domain,index:pairs.get(key),freq,planKey,roomKey,route:pred.route});
      }
    }
  }
  const tokens=pairs.size;
  // Secondary ablation. Can matching Reader and Compass IDs recover an
  // unresolved occurrence? Their shared dictionary makes this a weak signal.
  const samples={owner:ownGold()};
  for(const [id,t] of Object.entries(external))samples[id]=udGold(t).observations;
  for(const rows of Object.values(samples)){
    for(const row of rows){
      const key=JSON.stringify([row.surface,row.vocalized]);
      if(!pairs.has(key))pairs.set(key,pairs.size);
    }
  }
  const keys=await isolatedReader([...pairs.keys()].map(k=>JSON.parse(k)));
  const recovered={};
  for(const [id,rows] of Object.entries(samples)){
    const group=recovered[id]={missed:0,agree:0,disagreePos:0,agreeStrict:0,disagreeStrictPos:0};
    for(const row of rows){
      const p=await predictorFn(row.surface,row.vocalized);
      if(p.assigned||p.route==='name')continue;
      group.missed++;
      const pid=room.resolveToken(row.vocalized||row.surface,roomResolver);
      const match=keys[pairs.get(JSON.stringify([row.surface,row.vocalized]))];
      if(!pid||match.key!=='pid:'+pid)continue;
      group.agree++;
      const bad=category(match.pos)!==row.expected;
      if(bad)group.disagreePos++;
      if(match.exact){
        group.agreeStrict++;
        if(bad)group.disagreeStrictPos++;
      }
    }
  }
  const results={};
  for(const {domain,index,freq,planKey,roomKey,route} of corpus){
    const group=results[domain]??={comparisons:{},conflicts:{},functionConflicts:{}};
    const {key:actual,exact}=keys[index];
    const addTo=(target,what)=>add(group[target],what,freq);
    addTo('comparisons','n');
    if(actual)addTo('comparisons','readerAssigned');
    if(planKey&&actual===planKey)addTo('comparisons','agreesPlan');
    if(roomKey&&actual===roomKey)addTo('comparisons','agreesRoom');
    if(!planKey&&roomKey&&actual===roomKey){
      addTo('comparisons','recoverable');
      if(exact)addTo('comparisons','recoverableStrict');
    }
    if(planKey&&roomKey&&planKey!==roomKey){
      const side=actual===planKey?'plan':actual===roomKey?'room':actual?'other':'none';
      addTo('conflicts',side);
      if(route==='function'&&!planKey.startsWith('pid:'))addTo('functionConflicts',side);
    }
  }
  return {distinctPairs:tokens,results,recovered};
}
if(require.main===module)run().then(r=>console.log(JSON.stringify(r,null,2))).catch(e=>{console.error(e);process.exitCode=1;});
module.exports={isolatedReader,run};
