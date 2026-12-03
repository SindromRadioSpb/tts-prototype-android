'use strict';
// Independent Chromium acceptance against a launched, isolated LinguistPro instance.
// From repository root: YAEL_QA_BASE=http://127.0.0.1:PORT YAEL_QA_DB=/tmp/.../disposable.db node yael-staging/acceptance.cjs
// The runner mints real native member sessions in that disposable DB. No mocked requests.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium } = require('playwright');
const { initDb, getDb } = require('../db/sqlite');
const identity = require('../db/identityRepo');

const base = new URL(process.env.YAEL_QA_BASE || 'http://127.0.0.1:37816');
assert.equal(base.protocol, 'http:');
assert.ok(['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), 'only test against loopback');
assert.ok(process.env.YAEL_QA_DB, 'pass the disposable DB path as YAEL_QA_DB');
const dbFile = fs.realpathSync(process.env.YAEL_QA_DB);
assert.ok(dbFile.startsWith(fs.realpathSync(os.tmpdir()) + path.sep), 'use a disposable DB under the temp directory');
assert.ok(fs.statSync(dbFile).isFile());
assert.equal(fs.readFileSync(path.join(path.dirname(dbFile),'.yael-disposable'),'utf8'),'closed-yael-test-db-v1\n','canonical launcher marker required');
const entry = '/yael';
const api = '/api/yael/attempts';
const mode = process.env.YAEL_QA_MODE || 'enabled';
assert.ok(['off','preview','enabled'].includes(mode),'known YAEL release mode');
const roles = {eligibleA:'u_yael_qa_preview_a',eligibleB:'u_yael_qa_preview_b',ineligible:'u_yael_qa_preview_no'};
const publicFirstView = /подготовк|диагностик|повторить/i;
const availability = '/api/yael/availability';
const authAction = /войти|вход/i;
const content = JSON.parse(fs.readFileSync(process.env.YAEL_QA_BANK||path.join(__dirname, 'private/bank.r1.json'), 'utf8'));
const forbiddenKeys = new Set(['correct','completed','explanation','feedback','evidence','why','rationale','correctIndex','translation','translations','review','gloss','glosses','rubric','rubrics','angles','morph','morphology','lesson','tokens','ru','skill','key','answerKey']);
const answerFixture = Object.fromEntries(content.blocks.flatMap(b => b.items.map(q => [q.id,q.correct])));
const lessonHeading = /Связки|Причина и следствие|Союз/;
const scores = /10\s*(?:из|\/)\s*12/;
const mistaken = 'C01';
const omitted = 'R04';
const answers = { ...answerFixture, [mistaken]: (answerFixture[mistaken] + 1) % 4 };
delete answers[omitted];

function run(db, sql, params) {
  return new Promise((resolve, reject) => db.run(sql, params, e => e ? reject(e) : resolve()));
}
async function makeMember(browser, width, label, fixedId, role='member') {
  const userId = fixedId || ('u_yael_qa_' + crypto.randomUUID().replaceAll('-',''));
  await run(getDb(), 'INSERT OR IGNORE INTO users(id,role,display_name) VALUES(?,?,?)', [userId, role, label]);
  const session = await identity.createSession(userId, {deviceLabel: 'Isolated YAEL Chromium'});
  const context = await browser.newContext({viewport:{width,height:850}});
  await context.addCookies([{name:'lp_session',value:session.cookieValue,url:base.origin,httpOnly:true,sameSite:'Lax'}]);
  const who = await context.request.get(new URL('/api/auth/me',base).href);
  assert.equal(who.status(),200);
  const me = await who.json();
  assert.equal(me.user.id,userId);
  assert.equal(me.user.role,role);
  assert.equal(me.csrf,session.csrf);
  return {context, csrf:me.csrf, userId};
}
function relative(url) {
  const p=new URL(url);
  return p.pathname+p.search+p.hash;
}
function attemptId(page) {
  const match = new URL(page.url()).pathname.match(/^\/yael\/attempt\/([^/]+)\/?$/);
  assert.ok(match, 'URL identifies a specific attempt: ' + page.url());
  return decodeURIComponent(match[1]);
}
async function get(context, suffix, status=200) {
  const response = await context.request.get(new URL(api+suffix,base).href);
  const body = await response.json();
  assert.equal(response.status(),status,JSON.stringify(body).slice(0,300));
  return {body,response};
}
function assertDraftSafe(attempt) {
  assert.equal(attempt.status,'draft');
  assert.equal(attempt.result,null);
  function walk(value, breadcrumb) {
    if (!value || typeof value !== 'object') return;
    for(const [k,v] of Object.entries(value)) {
      assert.ok(!forbiddenKeys.has(k),'pre-submit response exposed '+breadcrumb+'.'+k);
      walk(v,breadcrumb+'.'+k);
    }
  }
  walk(attempt,'attempt');
  assert.equal(attempt.bank.blocks.length,3);
  for(const b of attempt.bank.blocks){
    assert.equal(b.items.length,4);
    assert.ok(b.items.every(r=>typeof r.stem==='string'&&r.options.length===4));
  }
}
async function poll(description, check, timeout=6000) {
  const deadline=Date.now()+timeout;
  let last;
  do {
    try { const got=await check(); if(got)return got; }
    catch(e) { last=e; }
    await new Promise(r=>setTimeout(r,85));
  } while(Date.now()<deadline);
  throw new Error(description+(last?' ('+last.message+')':''));
}
async function noHints(page) {
  assert.equal(await page.locator('.feedback,.evidence,.review-translation,.rubric,[data-word],.result-card').count(),0,'review UI is excluded before submission');
}
async function noOverflow(page) {
  assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'page horizontally overflows viewport');
}
async function trigger(page, label) {
  return page.getByRole('button',{name:label,exact:true}).click();
}
async function fillBlock(page, block) {
  for(const item of block.items){
    if(item.id===omitted)continue;
    await page.locator('input[type=radio][name="'+item.id+'"][value="'+answers[item.id]+'"]').check();
  }
}
const absentAttempt='00000000-0000-4000-8000-000000000001';
const screens=[entry,entry+'/lesson/01',entry+'/attempt/'+absentAttempt,entry+'/client.js',entry+'/return.js',availability,api,api+'/'+absentAttempt];
async function checkOfflineGate(browser,width) {
  const anon=await browser.newContext({viewport:{width,height:850}});
  const member=await makeMember(browser,width,'QA member in off mode',roles.eligibleA);
  try{
    for(const ctx of [anon,member.context]){
      for(const url of screens) {
        const r=await ctx.request.get(new URL(url,base).href,{maxRedirects:0});
        assert.equal(r.status(),404,'off mode blocks '+url);
        const html=await r.text();
        assert.ok(!html.includes(content.blocks[0].items[0].why[0]));
      }
    }
    const oldApi=await member.context.request.get(new URL('/api/yael-staging/attempts',base).href);
    assert.equal(oldApi.status(),404,'old pilot endpoint is not mounted');
    const disabled=await member.context.request.post(new URL(api,base).href,{
      headers:{'x-lp-csrf':member.csrf},data:{withWriting:false}
    });
    assert.equal(disabled.status(),404);
    console.log('PASS off: guest and authentic allowlisted member receive 404 for course, lesson, attempt, assets and API; named legacy route absent');
  }finally{await Promise.all([anon.close(),member.context.close()]);}
}
async function checkGuestAndPreview(browser,width,anon) {
  const guestApi=await anon.request.get(new URL(api,base).href,{maxRedirects:0});
  const guestLesson=await anon.request.get(new URL(entry+'/lesson/01',base).href,{maxRedirects:0});
  const guestAttempt=await anon.request.get(new URL(entry+'/attempt/'+absentAttempt,base).href,{maxRedirects:0});
  const anonAvailability=await anon.request.get(new URL(availability,base).href,{maxRedirects:0});
  if(mode==='preview'){
    for(const r of [guestApi,guestLesson,guestAttempt,anonAvailability])
      assert.equal(r.status(),404,'preview guest cannot access '+r.url());
    assert.equal((await anon.request.get(new URL(entry,base).href,{maxRedirects:0})).status(),404);
    const denied=await makeMember(browser,width,'QA account not allowed in preview',roles.ineligible);
    try{
      for(const url of [entry,entry+'/lesson/01',entry+'/attempt/'+absentAttempt,availability,api]){
        const r=await denied.context.request.get(new URL(url,base).href,{maxRedirects:0});
        assert.equal(r.status(),404,'preview must conceal route from signed-in but uninvited account at '+url);
      }
      const create=await denied.context.request.post(new URL(api,base).href,{
        headers:{'x-lp-csrf':denied.csrf},data:{withWriting:true}
      });
      assert.equal(create.status(),404,'uninvited account cannot create an attempt');
    }finally{await denied.context.close();}
    const owner=await makeMember(browser,width,'QA owner not separately allowlisted',undefined,'owner');
    try{
      const r=await owner.context.request.get(new URL(availability,base).href,{maxRedirects:0});
      assert.equal(r.status(),200);
      assert.equal((await r.json()).available,true);
    }finally{await owner.context.close();}
  }else{
    assert.equal(guestApi.status(),401);
    assert.equal(guestLesson.status(),200);
    assert.equal(guestAttempt.status(),401);
    assert.equal(anonAvailability.status(),200);
    assert.equal((await anonAvailability.json()).available,true);
    const guest=await anon.newPage();
    const seen=[];
    guest.on('request',r=>{if(r.method()!=='GET')seen.push(r.url())});
    const r=await guest.goto(new URL(entry,base).href);
    assert.equal(r.status(),200);
    await guest.getByRole('heading',{level:1}).waitFor();
    assert.match(await guest.getByRole('heading',{level:1}).innerText(),/YAEL/);
    assert.match(await guest.locator('main').innerText(),publicFirstView);
    const login=guest.getByRole('link',{name:authAction}).first();
    await login.waitFor();
    const linkURL=new URL(await login.getAttribute('href'),base);
    assert.equal(linkURL.href,new URL('/library.html#cloud',base).href,'native sign-in call to action');
    assert.equal(await guest.locator('#with-writing').count(),0);
    assert.equal(await guest.locator('[data-review-id],input[name=C01]').count(),0);
    assert.deepEqual(seen,[],'guest landing must not generate writes');
    await noOverflow(guest);
    if(process.env.YAEL_QA_SCREENSHOTS)await guest.screenshot({path:path.join(process.env.YAEL_QA_SCREENSHOTS,'guest-'+width+'.png')});
    assert.equal((await guest.goto(new URL(entry+'/lesson/01',base).href)).status(),200);
    await trigger(guest,'Покажите на примере');
    await guest.locator('main').getByText(/Причина|условие|связк/i).first().waitFor();
    assert.equal((await guest.goto(new URL(entry+'/attempt/'+absentAttempt,base).href)).status(),401);
    await guest.getByRole('link',{name:'Войти в LinguistPro',exact:true}).waitFor();
    assert.equal(await guest.getByRole('link',{name:'Войти в LinguistPro',exact:true}).getAttribute('href'),'/library.html#cloud');
  }
}
async function runFlow(browser,width) {
  const a=await makeMember(browser,width,'QA Alice '+width,mode==='preview'?roles.eligibleA:undefined);
  const b=await makeMember(browser,width,'QA Bob '+width,mode==='preview'?roles.eligibleB:undefined);
  const anon=await browser.newContext({viewport:{width,height:850}});
  const page=await a.context.newPage();
  const snapshot=async label=>{
    if(!process.env.YAEL_QA_SCREENSHOTS)return;
    await page.evaluate(()=>window.scrollTo({top:0,behavior:'instant'}));
    await page.screenshot({path:path.join(process.env.YAEL_QA_SCREENSHOTS,label+'-'+width+'.png')});
  };
  const errors=[];
  const nonLocal=[];
  a.context.on('page',p=>p.on('pageerror',err=>errors.push(String(err))));
  page.on('pageerror',e=>errors.push(String(e)));
  a.context.on('request',r=>{if(/^https?:/.test(r.url())&&new URL(r.url()).origin!==base.origin)nonLocal.push(r.url())});
  try{
    await checkGuestAndPreview(browser,width,anon);
    const visible=await a.context.request.get(new URL(availability,base).href);
    assert.equal(visible.status(),200);
    assert.equal((await visible.json()).available,true);
    assert.equal((await a.context.request.get(new URL('/api/yael-staging/attempts',base).href)).status(),404);
    assert.equal((await a.context.request.get(new URL('/yael/private/bank.r1.json',base).href)).status(),404);
    const noCsrf=await a.context.request.post(new URL(api,base).href,{data:{withWriting:true}});
    assert.equal(noCsrf.status(),403);
    assert.equal((await noCsrf.json()).error,'BAD_CSRF');
    const entryResponse=await page.goto(new URL(entry,base).href);
    assert.equal(entryResponse.status(),200);
    const html=await entryResponse.text();
    assert.ok(!html.includes(content.blocks[0].items[0].why[0]),'entry HTML contains rationale');
    for(const n of ['01','02','03','04']){
      const l=page.locator('.entry-guide a').filter({hasText:new RegExp('^'+n)});
      assert.equal(await l.getAttribute('href'),'/yael/lesson/'+n);
      const lessonResponse=await a.context.request.get(new URL('/yael/lesson/'+n,base).href);
      assert.equal(lessonResponse.status(),200);
      assert.match(lessonResponse.headers()['cache-control'],/no-store/);
    }
    await snapshot('entry');
    await page.locator('#with-writing').check();
    await trigger(page,'Начать диагностику');
    await page.waitForURL('**/yael/attempt/**');
    const id=attemptId(page), suffix='/'+encodeURIComponent(id);
    const directPath=entry+'/attempt'+suffix;
    const initial=(await get(a.context,suffix)).body.attempt;
    assertDraftSafe(initial);
    assert.ok(/\bno-store\b/i.test((await get(a.context,suffix)).response.headers()['cache-control']||''),'private attempt not marked uncacheable');
    await noHints(page);
    assert.equal(await page.locator('#remaining,[role=timer]').count(),0,'beta must not offer a countdown');
    await noOverflow(page);

    await fillBlock(page,content.blocks[0]);
    await poll('first block is saved before reload',async()=>Object.keys((await get(a.context,suffix)).body.attempt.answers).length===4);
    await page.reload();
    await page.locator('input[type=radio][name=C01]:checked').waitFor();
    assert.equal(await page.locator('input:checked').count(),4);
    await page.locator('[data-count=R]').click();
    await fillBlock(page,content.blocks[1]);
    await page.locator('[data-count=G]').click();
    await fillBlock(page,content.blocks[2]);
    await noHints(page);
    await noOverflow(page);
    assert.equal(await page.locator('.passage [data-line]').count(),7);
    assert.equal(await page.locator('.passage [dir=rtl]').first().isVisible(),true);
    if(width===390){
      const toText=page.getByRole('link',{name:'К тексту',exact:true}).first();
      const toQuestions=page.getByRole('link',{name:'К вопросам',exact:true}).first();
      await toText.click(); assert.equal(await page.evaluate(()=>document.activeElement.id),'reading-passage');
      await toQuestions.click(); assert.equal(await page.evaluate(()=>document.activeElement.id),'q-G01');
    }
    await poll('all 11 choices saved to SQLite-backed API',async()=>{
      const d=(await get(a.context,suffix)).body.attempt;
      assert.deepEqual(d.answers,answers);
      return true;
    });

    await snapshot('reading');
    await trigger(page,'К сочинению');
    const essay='לדעתי כדאי לפתוח סדנה בקמפוס. ניסוי '+width+' — '+crypto.randomBytes(6).toString('hex')+'.';
    await page.locator('#essay').fill(essay);
    assert.equal(await page.locator('#essay').getAttribute('dir'),'rtl');
    await noHints(page);
    await page.locator('#essay').fill('א'.repeat(8193));
    await page.locator('#save-status[data-state=error]').waitFor();
    assert.match(await page.locator('#save-status').innerText(),/слишком длинный.*Сократи/);
    await page.locator('#essay').fill(essay);
    await poll('essay saved to SQLite-backed API',async()=>((await get(a.context,suffix)).body.attempt.essay===essay));
    const saveSnapshot=(await get(a.context,suffix)).body.attempt;
    assertDraftSafe(saveSnapshot);
    assert.deepEqual(saveSnapshot.answers,answers);
    const tooLong=await a.context.request.patch(new URL(api+suffix,base).href,{
      headers:{'x-lp-csrf':a.csrf},
      data:{revision:saveSnapshot.revision,answers,essay:'א'.repeat(8193)}
    });
    assert.equal(tooLong.status(),413);
    assert.equal((await tooLong.json()).code,'YAEL_ESSAY_TOO_LONG');
    assert.deepEqual((await get(a.context,suffix)).body.attempt,saveSnapshot);

    // Fresh tab plus reload, no copying localStorage: the route resolves the same native server state.
    await page.reload();
    await page.locator('#essay').waitFor();
    assert.equal(await page.locator('#essay').inputValue(),essay);
    await noHints(page);
    const foreignDraft=await get(b.context,suffix,404);
    assert.ok(!JSON.stringify(foreignDraft.body).includes(essay));

    page.on('dialog',d=>d.accept());
    await trigger(page,'Сдать и открыть разбор');
    await page.locator('#diagnostic-summary').waitFor();
    assert.match(await page.locator('#diagnostic-summary').innerText(),scores);
    const summaryText=await page.locator('#diagnostic-summary').innerText();
    assert.match(summaryText,/ошибок:\s*1/);
    assert.match(summaryText,/без ответа:\s*1/);
    assert.doesNotMatch(summaryText,/балл(?:ы|ов)?|таймер/i,'not an official exam score or timer');
    const finished=(await get(a.context,suffix)).body.attempt;
    assert.equal(finished.status,'submitted');
    assert.deepEqual([finished.result.total,finished.result.correct,finished.result.wrong,finished.result.blank],[12,10,1,1]);
    const missedItem=finished.result.items.find(r=>r.id===omitted);
    const wrongItem=finished.result.items.find(r=>r.id===mistaken);
    assert.notEqual(missedItem.status,wrongItem.status);
    assert.equal(wrongItem.selected,answers[mistaken]);
    assert.equal(wrongItem.correct,answerFixture[mistaken]);
    assert.equal(finished.essay,essay);
    assert.equal(await page.locator('[data-review-id='+mistaken+']').isVisible(),true);
    const word=page.locator('[data-review-id='+mistaken+'] [data-word]').first();
    await word.click();
    const dialog=page.getByRole('dialog');
    assert.match(await dialog.innerText(),/В контексте \(ИИ\)/);
    assert.match(await dialog.innerText(),/Морфология/);
    await page.keyboard.press('Escape');
    await dialog.waitFor({state:'hidden'});
    assert.ok(await word.evaluate(el=>el===el.ownerDocument.activeElement));
    await snapshot('result');
    await noOverflow(page);

    const recommendation=page.locator('.next-step a').first();
    assert.match(await page.locator('.next-step').innerText(),/Причин[аы]|причин[ауые]|следств/);
    const target=new URL(await recommendation.getAttribute('href'),base);
    assert.equal(target.pathname,'/yael/lesson/01');
    assert.equal(target.searchParams.get('return'),id);
    const expectedPosition=await page.locator('.next-step').evaluate(el=>({
      aboveCards:el.compareDocumentPosition(document.querySelector('.dashboard'))===Node.DOCUMENT_POSITION_FOLLOWING,
      linkBottom:el.querySelector('a').getBoundingClientRect().bottom,
    }));
    assert.ok(expectedPosition.aboveCards,'learning recommendation precedes summary cards');
    assert.ok(expectedPosition.linkBottom<850,'next action visible within first viewport');
    await recommendation.click();
    await page.waitForURL('**/yael/lesson/01?*');
    assert.match(await page.locator('h1').first().innerText(),lessonHeading);
    await noOverflow(page);
    await trigger(page,'Покажите на примере');
    await page.locator('main').getByText(/Причина|условие|связк/i).first().waitFor();
    await snapshot('lesson01');
    const practiceKeys=await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('lp-yael:')));
    assert.equal(practiceKeys.length,1);
    assert.ok(!practiceKeys[0].includes('YAEL_LEARNER_SCOPE'));
    // Same browser storage, but a different legitimate account; progress must not leak.
    const lessonStorage=await a.context.storageState();
    lessonStorage.cookies=await b.context.cookies();
    const switchContext=await browser.newContext({viewport:{width,height:850},storageState:lessonStorage});
    try{
      const switchPage=await switchContext.newPage();
      await switchPage.goto(new URL('/yael/lesson/01',base).href);
      await switchPage.getByRole('button',{name:'Покажите на примере',exact:true}).waitFor();
    }finally{await switchContext.close();}
    const goBack=page.getByRole('link',{name:'Вернуться к результату',exact:true}).first();
    assert.equal(new URL(await goBack.getAttribute('href'),base).pathname,directPath);
    await goBack.click();
    await page.locator('#diagnostic-summary').waitFor();
    assert.equal(attemptId(page),id);

    const secondTab=await a.context.newPage();
    await secondTab.goto(new URL(directPath,base).href);
    await secondTab.locator('#diagnostic-summary').waitFor();
    assert.match(await secondTab.locator('#diagnostic-summary').innerText(),scores);
    assert.ok(await secondTab.getByText(essay,{exact:true}).first().count());
    const foreign=await get(b.context,suffix,404);
    assert.ok(!JSON.stringify(foreign.body).includes(essay));
    assert.equal((await anon.request.get(new URL(api+suffix,base).href)).status(),mode==='preview'?404:401);
    const their=(await get(b.context,'')).body.attempts;
    assert.ok(!their.some(r=>r.id===id));
    const rejectedWrite=await b.context.request.patch(new URL(api+suffix,base).href,{headers:{'x-lp-csrf':b.csrf},data:{revision:finished.revision,answers:{},essay:'isolated'}});
    assert.equal(rejectedWrite.status(),404);
    const replay=await a.context.request.post(new URL(api+suffix+'/submit',base).href,{
      headers:{'x-lp-csrf':a.csrf},data:{revision:saveSnapshot.revision,answers:saveSnapshot.answers,essay:saveSnapshot.essay}
    });
    assert.equal(replay.status(),200);
    assert.deepEqual((await replay.json()).attempt,finished);
    const lateWrite=await a.context.request.patch(new URL(api+suffix,base).href,{
      headers:{'x-lp-csrf':a.csrf},data:{revision:finished.revision,answers:{},essay:'late test'}
    });
    assert.equal(lateWrite.status(),409);
    assert.equal((await lateWrite.json()).code,'YAEL_SUBMITTED');
    await secondTab.close();
    const freshBrowserContext=await browser.newContext({viewport:{width,height:850},storageState:{
      cookies:await a.context.cookies(), origins:[],
    }});
    try{
      const freshPage=await freshBrowserContext.newPage();
      await freshPage.goto(new URL(directPath,base).href);
      await freshPage.locator('#diagnostic-summary').waitFor();
      assert.match(await freshPage.locator('#diagnostic-summary').innerText(),scores);
      assert.ok(await freshPage.getByText(essay,{exact:true}).first().count());
    }finally{await freshBrowserContext.close();}

    await page.goto(new URL(entry,base).href);
    await trigger(page,'Начать диагностику');
    await page.waitForURL('**/yael/attempt/**');
    const newId=attemptId(page);
    assert.notEqual(newId,id);
    const next=(await get(a.context,'/'+encodeURIComponent(newId))).body.attempt;
    assertDraftSafe(next);
    assert.deepEqual(next.answers,{});
    assert.equal(next.essay,'');
    const old=(await get(a.context,suffix)).body.attempt;
    assert.deepEqual(old,finished,'starting another attempt does not mutate previous result');
    const history=(await get(a.context,'')).body.attempts;
    assert.ok(history.some(r=>r.id===id&&r.status==='submitted'));
    assert.ok(history.some(r=>r.id===newId&&r.status==='draft'));

    // Simulate disconnection and recovery without mocking API responses:
    // the draft's first click remains visible and persists only after retry.
    const secondAttemptUrl=page.url();
    const correctC01=page.locator('input[name=C01][value="'+answerFixture.C01+'"]');
    await a.context.setOffline(true);
    await correctC01.check();
    await page.locator('#save-status[data-state=error]').waitFor();
    assert.equal(await correctC01.isChecked(),true);
    await a.context.setOffline(false);
    assert.deepEqual((await get(a.context,'/'+newId)).body.attempt.answers,{});
    await trigger(page,'Повторить сохранение');
    await page.locator('#save-status[data-state=saved]').waitFor();
    assert.deepEqual((await get(a.context,'/'+newId)).body.attempt.answers,{C01:answerFixture.C01});

    // Real two-tab edit conflict, resolved by reloading saved version.
    const concurrent=await a.context.newPage();
    await concurrent.goto(secondAttemptUrl);
    await concurrent.locator('input[name=C01][value="'+answerFixture.C01+'"]:checked').waitFor();
    await page.locator('input[name=C02][value="'+answerFixture.C02+'"]').check();
    await page.locator('#save-status[data-state=saved]').waitFor();
    await concurrent.locator('input[name=C03][value="'+answerFixture.C03+'"]').check();
    await concurrent.locator('#save-status[data-state=conflict]').waitFor();
    assert.deepEqual((await get(a.context,'/'+newId)).body.attempt.answers,{C01:answerFixture.C01,C02:answerFixture.C02});
    concurrent.once('dialog',d=>d.accept());
    await trigger(concurrent,'Открыть сохранённую версию');
    await concurrent.locator('input[name=C02][value="'+answerFixture.C02+'"]:checked').waitFor();
    assert.equal(await concurrent.locator('input[name=C03]:checked').count(),0);
    await concurrent.close();

    await page.goto(new URL(entry,base).href);
    await page.getByRole('link',{name:/Открыть результат/}).first().click();
    await page.locator('#diagnostic-summary').waitFor();
    assert.equal(attemptId(page),id);
    assert.deepEqual(errors,[]);
    assert.deepEqual(nonLocal,[]);
    console.log('PASS '+mode+' '+width+'px: regular learner; honest pre-submit state; 10 right/1 wrong/1 blank; saved essay; exact lesson→same result; second tab; isolated second learner; preserved history; offline retry and two-tab conflict recovery; no JS errors or external requests');
  }catch(e){
    console.error('FAILED '+width+'px at '+relative(page.url()));
    if(process.env.YAEL_QA_SCREENSHOTS) await page.screenshot({path:path.join(process.env.YAEL_QA_SCREENSHOTS,'qa-fail-'+width+'.png'),fullPage:true}).catch(()=>{});
    throw e;
  }finally{
    await Promise.all([a.context.close(),b.context.close(),anon.close()]);
  }
}
async function checkActiveWorker(browser) {
  const a=await makeMember(browser,390,'QA worker session');
  try{
    const page=await a.context.newPage();
    assert.equal((await page.goto(new URL('/library.html',base).href,{waitUntil:'domcontentloaded'})).status(),200);
    await page.evaluate(async()=>{await navigator.serviceWorker.register('/sw.js',{scope:'/'});});
    await page.waitForFunction(()=>navigator.serviceWorker.controller?.scriptURL.endsWith('/sw.js'),null,{timeout:45000});
    await page.locator('body.lp-has-app-nav').waitFor({state:'attached'});
    const roomLink=page.getByRole('link',{name:'Подготовка к YAEL · бета',exact:true});
    await roomLink.waitFor({state:'visible'});
    assert.equal(await page.locator('.room-mediatheque-entry').isVisible(),false,'the historical menu suppression is active');
    await Promise.all([page.waitForURL(new URL(entry,base).href),roomLink.click()]);
    assert.equal(await page.evaluate(()=>Boolean(navigator.serviceWorker.controller)),true);
    await trigger(page,'Начать диагностику');
    await page.waitForURL('**/yael/attempt/**');
    await page.locator('input[name=C01]').first().waitFor();
    const id=attemptId(page);
    const suffix='/'+encodeURIComponent(id);
    const urls=[entry,entry+'/attempt'+suffix,entry+'/client.js',entry+'/lesson/01',api+suffix];
    const consulted=await page.evaluate(async urls=>Promise.all(urls.map(async p=>{
      const res=await fetch(p,{credentials:'same-origin'});
      return {status:res.status,hit:!!(await caches.match(p))};
    })),urls);
    assert.ok(consulted.every(x=>x.status===200&&!x.hit),JSON.stringify(consulted));
    const noYaelKeys=await page.evaluate(async()=>{
      const keys=(await Promise.all((await caches.keys()).map(async name=>(await(await caches.open(name)).keys())))).flat();
      return keys.every(r=>!/^\/(?:api\/)?yael(?:\/|$)/i.test(new URL(r.url).pathname));
    });
    assert.equal(noYaelKeys,true,'neither private attempts nor other YAEL pages enter CacheStorage');
    await a.context.setOffline(true);
    const offline=await page.evaluate(async p=>{try{await fetch(p);return false;}catch{return true;}},api+suffix);
    assert.equal(offline,true,'network disconnect must not serve a prior account response from worker cache');
    await a.context.setOffline(false);
    assert.equal((await get(a.context,suffix)).body.attempt.id,id);
    console.log('PASS enabled active service worker: actual Room menu reveals and opens YAEL; YAEL routes not cached; offline read never falls back to a stored attempt');
  }finally{await a.context.close();}
}
async function main(){
  await initDb(dbFile);
  assert.ok(getDb(),'native isolated SQLite available');
  const cloudModule='/tmp/lp-yael-browser/node_modules/@sparticuz/chromium';
  const browserModule=process.env.BROWSER_MODULE||(fs.existsSync(cloudModule)?cloudModule:null);
  const binary=browserModule?require(browserModule):null;
  const widths=process.env.YAEL_QA_WIDTH?[Number(process.env.YAEL_QA_WIDTH)]:mode==='enabled'?[1280,390]:[390];
  for(const width of widths){
    const browser=await chromium.launch(binary?{headless:true,args:binary.args.filter(x=>x!=='--single-process'),executablePath:await binary.executablePath()}:{headless:true});
    try {
      if(mode==='off')await checkOfflineGate(browser,width);
      else await runFlow(browser,width);
      if(mode==='enabled'&&width===390&&process.env.YAEL_QA_SW==='1')await checkActiveWorker(browser);
    }
    finally { await browser.close(); }
  }
}
main().catch(e=>{console.error(e);process.exit(1)});
