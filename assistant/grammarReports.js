'use strict';
// Notes from readers about mistakes on the grammar pages. No account, address or
// device is stored. The text is someone else's words: it is only ever read as data.
const {dbRun,dbGet}=require('../db/newsRepo');
const LIMIT={text:600,perDay:200};
function createGrammarReports({db,known,now=Date.now}){
  const d=()=>typeof db==='function'?db():db;
  return async body=>{
    const {topic,part='',text}=body&&typeof body==='object'?body:{};
    const words=typeof text==='string'?text.replace(/[\u0000-\u001f\u007f]+/g,' ').trim():'';
    if(typeof topic!=='string'||typeof part!=='string'||!known(topic,part)||words.length<3||words.length>LIMIT.text)return {ok:false,error:'BAD_REPORT'};
    const day=new Date(now()).toISOString().slice(0,10);
    // The daily limit is part of the insert, so parallel requests cannot pass it.
    await dbRun(d(),`INSERT INTO grammar_reports(day,topic,part,text)
      SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM grammar_reports WHERE day=?)<${LIMIT.perDay}
      ON CONFLICT(day,topic,part,text) DO NOTHING`,[day,topic,part,words,day]);
    const saved=await dbGet(d(),'SELECT 1 AS ok FROM grammar_reports WHERE day=? AND topic=? AND part=? AND text=?',[day,topic,part,words]);
    return saved?{ok:true}:{ok:false,error:'REPORTS_FULL'};
  };
}
module.exports={createGrammarReports,LIMIT};
