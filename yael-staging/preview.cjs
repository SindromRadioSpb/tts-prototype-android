'use strict';
// Convenience viewer for the isolated loopback sandbox. No real logins/secrets.
const fs=require('node:fs');
const path=require('node:path');
const os=require('node:os');
const {chromium}=require('playwright');

async function main(){
  if(!process.argv[2])throw new Error('Pass the isolated state directory printed by start.cjs.');
  const dir=fs.realpathSync(process.argv[2]);
  if(path.dirname(dir)!==fs.realpathSync(os.tmpdir())||!path.basename(dir).startsWith('lp-yael-')||
     fs.readFileSync(path.join(dir,'.yael-disposable'),'utf8')!=='closed-yael-test-db-v1\n'){
    throw new Error('Refusing to open anything other than the disposable closed YAEL instance.');
  }
  const port=process.argv[3]||'31886';
  if(!/^[0-9]{4,5}$/.test(port)||+port<1024||+port>65535)throw new Error('Invalid localhost port.');
  const base='http://127.0.0.1:'+port;
  const endpoint=base+'/yael';
  if((await fetch(endpoint,{redirect:'error',signal:AbortSignal.timeout(3000)})).status!==401)
    throw new Error('The protected staging route is not available at that port.');
  const dbFile=path.join(dir,'app.db');
  if(!fs.lstatSync(dbFile).isFile())throw new Error('Expected a regular temporary database file.');
  const {initDb,getDb}=require('../db/sqlite');
  const identity=require('../db/identityRepo');
  await initDb(dbFile);
  const uid='u_yael_staging_preview';
  await new Promise((ok,no)=>getDb().run(
    "INSERT OR IGNORE INTO users(id,role,display_name) VALUES(?,'member','Локальный ученик YAEL')",[uid],err=>err?no(err):ok()));
  const session=await identity.createSession(uid,{deviceLabel:'YAEL local preview'});
  const browser=await chromium.launch({headless:false});
  try{
    const ctx=await browser.newContext({viewport:null});
    await ctx.addCookies([{name:'lp_session',value:session.cookieValue,url:base,httpOnly:true,sameSite:'Lax'}]);
    const res=await ctx.request.get(base+'/api/auth/me');
    if(!res.ok()||(await res.json()).user.id!==uid)throw new Error('Wrong instance or session.');
    const page=await ctx.newPage();
    await page.goto(endpoint);
    await new Promise(resolve=>{browser.on('disconnected',resolve);page.on('close',resolve);});
  }finally{
    await browser.close();
    await identity.revokeSession(uid,session.sessionId);
    await new Promise((resolve,reject)=>getDb().close(e=>e?reject(e):resolve()));
  }
}
main().catch(e=>{console.error(e.message);process.exitCode=1;});
