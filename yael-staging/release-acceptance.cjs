'use strict';
// Local acceptance for the production-configured app in three actual rollout modes.
// No production target, shared config, account state, credentials, or externally reachable listener.
const assert=require('node:assert/strict');
const { spawn }=require('node:child_process');
const fs=require('node:fs');
const net=require('node:net');
const os=require('node:os');
const path=require('node:path');
const { setTimeout: sleep }=require('node:timers/promises');
const bankFixture=path.resolve(process.env.YAEL_QA_BANK||path.join(__dirname,'private/bank.r1.json'));
const repo=path.resolve(__dirname,'..');
assert.ok(!fs.existsSync(path.join(repo,'.env')),'clean checkout without a .env file required');
const host='127.0.0.1';
const stateRoot=fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()),'lp-yael-release-qa-'));
const envKeys=['PATH','HOME','USERPROFILE','TEMP','TMP','TMPDIR','SYSTEMROOT','SystemRoot','ComSpec','LANG','PLAYWRIGHT_BROWSERS_PATH','BROWSER_MODULE'];
const safeEnv=Object.fromEntries(envKeys.filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
const modeArgs=process.argv.slice(2);
const modes=modeArgs.length?modeArgs:['off','preview','enabled'];
assert.ok(modes.every(x=>['off','preview','enabled'].includes(x)));
const screenshotRoot=process.env.YAEL_QA_SCREENSHOTS;
function choosePort(){
  return new Promise((resolve,reject)=>{
    const s=net.createServer();
    s.once('error',reject);
    s.listen(0,host,()=>{const {port}=s.address();s.close(err=>err?reject(err):resolve(port));});
  });
}
function boot(databaseDir,port,mode){
  if(mode!=='off'){
    fs.mkdirSync(path.join(databaseDir,'yael'));
    fs.copyFileSync(bankFixture,path.join(databaseDir,'yael','bank.r1.json'));
  }
  const env={
    ...safeEnv, HOME:databaseDir, USERPROFILE:databaseDir, NODE_ENV:'production', BIND_HOST:host, DATA_DIR:databaseDir,
    DB_PATH:path.join(databaseDir,'app.db'), PORT:String(port),
    YAEL_BETA_MODE:mode, YAEL_BETA_PREVIEW_USER_IDS:'u_yael_qa_preview_a,u_yael_qa_preview_b',
  };
  if(mode==='off'||mode==='enabled')delete env.YAEL_BETA_MODE;
  if(mode==='enabled')fs.writeFileSync(path.join(databaseDir,'yael','beta.mode'),'enabled\n',{mode:0o600});
  const child=spawn(process.execPath,['server.js'],{cwd:repo,env,stdio:['ignore','pipe','pipe']});
  let log='';
  for(const io of [child.stdout,child.stderr])io.on('data',b=>{log=(log+b.toString()).slice(-10000);});
  let started=false, ec;
  const exited=new Promise(resolve=>{child.once('error',e=>{ec=e;resolve();});child.once('exit',(code,signal)=>{ec=code??signal;resolve();});});
  const failure=()=>ec!=null?String(ec):null;
  const ready=async()=>{
    const origin='http://'+host+':'+port;
    for(let i=0;i<100&&!failure();i++){
      try{
        const response=await fetch(origin+'/healthz',{signal:AbortSignal.timeout(750),redirect:'error'});
        if(response.ok&&fs.existsSync(path.join(databaseDir,'app.db'))&&log.includes('[integrity] DB OK')){started=true;return;}
      }catch{}
      await sleep(120);
    }
    throw new Error('application did not reach migrated local readiness (exit='+failure()+')\n'+log);
  };
  const stop=async()=>{
    if(child.pid&&ec==null){
      child.kill('SIGTERM');
      await Promise.race([exited,sleep(2500)]);
      if(ec==null){child.kill('SIGKILL');await exited;}
    }
    if(started&&ec!=='SIGTERM'&&ec!==0&&ec!==null&&ec!=='SIGKILL')throw new Error('unexpected exit '+failure()+'\n'+log);
  };
  return {ready,stop};
}
function test(port,mode,db){
  const env={
    ...safeEnv, YAEL_QA_BASE:'http://'+host+':'+port, YAEL_QA_MODE:mode, YAEL_QA_DB:db, YAEL_QA_BANK:bankFixture, YAEL_QA_SW:process.env.YAEL_QA_SW||''
  };
  if(screenshotRoot){
    env.YAEL_QA_SCREENSHOTS=path.join(screenshotRoot,mode);
    fs.mkdirSync(env.YAEL_QA_SCREENSHOTS,{recursive:true});
  }
  return new Promise((resolve,reject)=>{
    const child=spawn(process.execPath,[path.join(__dirname,'acceptance.cjs')],{cwd:repo,env,stdio:'inherit'});
    child.once('error',reject);
    child.once('exit',(code,signal)=>code===0?resolve():reject(new Error('YAEL '+mode+' QA exit '+(code??signal))));
  });
}
async function main(){
  try{
    for(const mode of modes){
      const port=await choosePort();
      const state=fs.mkdtempSync(path.join(stateRoot,mode+'-'));
      fs.writeFileSync(path.join(state,'.yael-disposable'),'closed-yael-test-db-v1\n',{mode:0o600,flag:'wx'});
      const staged=boot(state,port,mode);
      try{
        await staged.ready();
        await test(port,mode,path.join(state,'app.db'));
      }finally{await staged.stop();}
    }
  }finally{fs.rmSync(stateRoot,{recursive:true,force:true});}
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
