'use strict';
// How often each tool succeeds or fails, per day. Totals for the whole site only:
// no learner, connection, assistant, argument, title or text is stored.
const {dbRun}=require('../db/newsRepo');
const code=/^[A-Z][A-Z0-9_]{1,59}$/;
function createToolUsage({db,now=Date.now}){
  const d=()=>typeof db==='function'?db():db;
  return async(tool,outcome)=>{
    const result=outcome==='ok'?'ok':code.test(String(outcome))?outcome:'ERROR';
    await dbRun(d(),`INSERT INTO mentor_tool_usage(day,tool,outcome,calls) VALUES(?,?,?,1)
      ON CONFLICT(day,tool,outcome) DO UPDATE SET calls=calls+1`,[new Date(now()).toISOString().slice(0,10),tool,result]);
  };
}
module.exports={createToolUsage};
