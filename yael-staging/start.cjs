'use strict';
// Start the real LinguistPro application with no deployment secrets or user data.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname,'..');
const tmp = fs.realpathSync(os.tmpdir());
const portArg = process.argv[3] || '31886';
if (!/^[0-9]{4,5}$/.test(portArg) || Number(portArg) < 1024 || Number(portArg) > 65535) {
  throw new Error('Please specify a loopback port from 1024 to 65535.');
}
if (fs.existsSync(path.join(root,'.env'))) throw new Error('Use a clean checkout without .env for closed staging.');
const state = process.argv[2] ? fs.realpathSync(process.argv[2]) : fs.mkdtempSync(path.join(tmp,'lp-yael-'));
if (path.dirname(state) !== tmp || !path.basename(state).startsWith('lp-yael-')) {
  throw new Error('Choose a fresh lp-yael-* sandbox directory directly under the system temp directory.');
}
const marker = path.join(state,'.yael-disposable');
const known = 'closed-yael-test-db-v1\n';
if (fs.existsSync(marker)) {
  if (fs.lstatSync(marker).isSymbolicLink() || fs.readFileSync(marker,'utf8')!==known) throw new Error('Invalid staging state marker.');
} else {
  if (fs.readdirSync(state).length) throw new Error('A new staging directory must be empty.');
  fs.writeFileSync(marker,known,{mode:0o600,flag:'wx'});
}
for(const name of ['app.db','app.db-wal','app.db-shm']){
  const item=path.join(state,name);
  if(fs.existsSync(item)&&(!fs.lstatSync(item).isFile()||fs.lstatSync(item).isSymbolicLink())) throw new Error('Unsafe staging database path.');
}
if (process.platform!=='win32') fs.chmodSync(state,0o700);
const env = Object.fromEntries(['PATH','HOME','USERPROFILE','TEMP','TMP','TMPDIR','SYSTEMROOT','SystemRoot','ComSpec','LANG'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
Object.assign(env,{NODE_ENV:'test',BIND_HOST:'127.0.0.1',PORT:portArg,DATA_DIR:state,DB_PATH:path.join(state,'app.db'),YAEL_BETA_MODE:'enabled'});
console.log('YAEL staging: http://127.0.0.1:'+portArg+'/yael');
console.log('Isolated state: '+state);
const bankSource=process.env.YAEL_QA_BANK||path.join(__dirname,'private','bank.r1.json');
const bankTarget=path.join(state,'yael','bank.r1.json');
if(fs.existsSync(bankSource)&&!fs.existsSync(bankTarget)){
  fs.mkdirSync(path.dirname(bankTarget),{recursive:true,mode:0o700});
  fs.copyFileSync(bankSource,bankTarget,fs.constants.COPYFILE_EXCL);
  if(process.platform!=='win32')fs.chmodSync(bankTarget,0o600);
}
// Exams of the catalog (operator-provisioned like the bank): private/exams/*.json → DATA_DIR/yael/exams.
const examsSource=path.join(__dirname,'private','exams'), examsTarget=path.join(state,'yael','exams');
if(fs.existsSync(examsSource)){
  fs.mkdirSync(examsTarget,{recursive:true,mode:0o700});
  for(const name of fs.readdirSync(examsSource).filter(n=>/^[a-z0-9-]+\.json$/.test(n)))fs.copyFileSync(path.join(examsSource,name),path.join(examsTarget,name));
}
const child=spawn(process.execPath,['server.js'],{cwd:root,env,stdio:'inherit'});
child.on('error',err=>{console.error(err.message);process.exitCode=1;});
child.on('exit',(code)=>{process.exitCode=code??0;});
for(const sig of ['SIGINT','SIGTERM'])process.once(sig,()=>child.kill(sig));
