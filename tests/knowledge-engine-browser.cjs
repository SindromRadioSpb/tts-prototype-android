'use strict';
// node tests/knowledge-engine-browser.cjs
// All network traffic is intercepted, including loopback. No real code, PC service,
// model, external account or privately owned file is required for this UI suite.
const { chromium } = require('playwright');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const out = path.join(root, '.tmp/knowledge-engine');
const website = 'https://example.test';
const endpoint = 'http://127.0.0.1:47839/v1/';
const owner = 'synthetic-user';
const code = 'ab3456789012';
const token = 'synthetic-local-token-123456789';
const sha256 = 'f'.repeat(64);
const title = 'История бумажной промышленности';
const text = 'שלום עולם. נייר בישראל';
const anchor = 'pdf:42';
const pageRow = { sha256, anchor, title, author: 'Fixture', text, physical: 42, printed: 'iii',metadata:{title_ru:'Русский заголовок',author_ru:'Русский автор',year:'2026',section:'История',description_ru:'Русское описание'},
  canDownload:true, canReveal:true, canPrintFile:true, fileName:'fixture.pdf',fileBytes:123,
  ocr: true, ocrModel: 'Rivok Hebrew 2.2', quality: 91, prev: 'pdf:41', next: 'pdf:43', documentId: '12345678-1234-1234-1234-123456789abc',
  editionId: '12345678-1234-1234-1234-123456789abd' };
const assets = new Set(['/js/knowledge/trust.mjs','/knowledge-setup.html', '/js/knowledge/setup.mjs', '/css/knowledge-setup.css', '/css/knowledge.css', '/css/knowledge-engine.css', '/css/knowledge-lesson.css',
  '/js/knowledge/catalog.mjs', '/js/knowledge/local-engine.mjs', '/js/knowledge/strings.mjs', '/js/knowledge/lesson.mjs',
  '/js/knowledge/document-order-ui.mjs','/js/knowledge/document-plan.mjs','/js/knowledge/whole-document-order.mjs']);

async function scenario(browser, lang, width, mobile = false) {
  const context = await browser.newContext({
    viewport: { width, height: 850 }, colorScheme: lang === 'en' ? 'dark' : 'light',
    serviceWorkers: 'block', ...(mobile ? { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)' } : {})
  });
  const calls = [], issues = [], lessons = [], documentWrites=[];
  const documentRoot='/api/me/assistant/document-orders', docId='do_'+'1'.repeat(24);
  let docParent=null;const staged=new Map();const parentReply=()=>({ok:true,id:docId,planId:docParent.plan.planId,status:docParent.status,received:staged.size,partsTotal:docParent.plan.chunks.length,counts:{WAITING:docParent.plan.chunks.length-staged.size,STAGED:docParent.status==='STAGING'?staged.size:0,QUEUED:docParent.status==='RUNNING'?staged.size:0},receipts:docParent.plan.chunks.map(chunk=>({chunkId:chunk.id,status:staged.has(chunk.id)?(docParent.status==='STAGING'?'STAGED':'QUEUED'):'WAITING'})),nextCursor:null});
  const alternate = 'טקסט חלופי <img src="/unselected">';
  let state = 'running', model = 'multilingual-e5-large-instruct', png, docPlanMode=false, txtMode=false;
  const headers = { 'Access-Control-Allow-Origin': website, 'Access-Control-Allow-Methods': 'POST',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization', 'Access-Control-Allow-Private-Network': 'true' };
  const page = await context.newPage();
  page.on('pageerror', e => issues.push(e.message));
  page.setDefaultTimeout(6500);
  await context.route('**/*', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const name = url.pathname;
    if (req.url().startsWith(endpoint)) {
      if (req.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
      const action = name.split('/').at(-1), body = req.postDataJSON();
      calls.push({ action, body });
      if (req.method() !== 'POST' || req.headers().cookie || req.headers().referer || body.owner !== owner ||
        (['pair','challenge','reconnect'].includes(action) ? req.headers().authorization : req.headers().authorization !== 'Bearer ' + token)) issues.push('invalid local boundary');
      const reply = (json, status = 200) => route.fulfill({ status, headers, json: { ok: status === 200, ...json } });
      const profileId='a'.repeat(32),deviceId='b'.repeat(32);
      if (action === 'pair') return body.code === code ? reply({ token,profileId,deviceId,expiresIn:600 }) : reply({ error: 'pair' }, 401);
      if (action === 'challenge') return reply({challenge:['LinguistPro-Knowledge-v1',profileId,deviceId,createHash('sha256').update('LinguistPro library/'+owner).digest('hex'),'d'.repeat(43)].join(':')});
      if (action === 'reconnect' || action === 'end-session') return reply({token,expiresIn:600});
      if (action === 'status') return reply({ state, done: 1380, total: 6400, pages: 102200, documents: 1306,
        errors: 3, duplicates: 11, ocrPages: 236, embedded: model ? 71000 : 0, model, device: 'cuda',
        ocrPending: 120, ocrReview: 81, ocrProcessed: 311, ocrFastPages: 6, ocrRivokPages: 230,
        ocrModel: 'Rivok Hebrew 2.2', neuralPending: 31200, ocrLanguages: ['heb_rivok'] });
      if (action === 'pause' || action === 'resume' || action === 'scan') {
        state = action === 'pause' ? 'paused' : 'running';
        return reply({});
      }
      if (action === 'search') {
        if (body.query === 'offline') return route.abort();
        if (body.query === 'expired') return reply({ error: 'revoked' }, 401);
        const hit = { title, anchor, sha256, revision: 77, physical: 42, printed: 'iii', snippet: text, reason: 'vector', start: 0, end: 4 };
        const all=Array.from({length:54},(_,i)=>({...hit,title:i===1?'<img src="/unexpected">':title+' '+i,
          metadata:{title_ru:'Материал №'+(i+1),description_ru:'Проверенное русское описание '+(i+1),year:'2026',format:'pdf',section:'История'}}));
        return reply({ mode: model ? body.mode : 'lexical', hits: all.slice(body.offset,body.offset+body.limit),
          total:54,totalExact:true,matchedPages:54,matchedDocuments:12,more:body.offset+body.limit<54 });
      }
      if(action==='document-info'){docPlanMode=true;return reply({sha256,documentId:pageRow.documentId,editionId:pageRow.editionId,count:1,firstAnchor:'pdf:1',sourceVerified:true});}
      if (action === 'page') {
        if(docPlanMode)return reply({...pageRow,anchor:body.anchor,physical:1,revision:77,prev:null,next:null});
        if (body.anchor.startsWith('docx:')) {
          return reply({ ...pageRow, anchor: body.anchor, physical: null, printed: null, canRender: true,
            next: body.anchor === 'docx:7' ? 'docx:8' : null });
        }
        const physical = Number(body.anchor.split(':')[1]);
        const source = physical === 41 ? { ocr: false, ocrModel: null, quality: null, layer: 'layout' }
          : physical === 43 ? { ocrModel: 'Tesseract Fast', quality: 0 } : {};
        const revisions = physical === 42 ? [
          { model: 'Tesseract Fast', selected: false, status: 'uncertain', quality: 95, text: alternate },
          { model: 'Rivok Hebrew 2.2', selected: true, status: 'ok', quality: 91, text }
        ] : [];
        return reply({ ...pageRow, anchor: body.anchor, physical, revisions, historical: !!body.excerptSha256, ...source,...(txtMode?{fileName:'fixture.txt',canPrintFile:false,fileBytes:62}:{}) });
      }
      if (action === 'original') return route.fulfill({ headers, contentType: 'image/png', body: png });
      if (action === 'reveal') return reply({});
      if (action === 'file') return txtMode?route.fulfill({headers,contentType:'application/octet-stream',body:Buffer.from('<script>window.SYNTHETIC_EXECUTED=true</script> plain text')}):route.fulfill({headers,contentType:'application/pdf',body:Buffer.from('%PDF-1.4\n%%EOF')});
      if (action === 'unpair') return reply({});
    }
    if(url.origin===website&&(name===documentRoot||name.startsWith(documentRoot+'/'))){
      if(req.method()==='GET'){
        if(name===documentRoot)return route.fulfill({json:{ok:true,orders:docParent?[parentReply()]:[]}});
        assert.equal(name,documentRoot+'/'+docId);assert.ok(docParent);return route.fulfill({json:parentReply()});
      }
      assert.equal(req.method(),'POST');assert.equal(req.headers()['x-lp-csrf'],'fake-csrf');
      const body=req.postDataJSON();documentWrites.push({name,body});
      if(name===documentRoot){
        assert.equal(docParent,null);assert.equal(body.confirmed,true);assert.equal(body.privateLesson,true);assert.equal(body.acceptGaps,false);
        assert.equal(body.plan.ownerId,owner);assert.equal(body.plan.sha256,sha256);assert.equal(body.plan.documentId,pageRow.documentId);assert.equal(body.plan.editionId,pageRow.editionId);assert.equal(body.plan.count,1);
        assert.equal(body.plan.chunks.length,1);assert.equal(body.plan.chunks[0].anchor,'pdf:1');assert.ok(!JSON.stringify(body.plan).includes(text),'manifest leaked source text');
        docParent={plan:body.plan,status:'STAGING'};return route.fulfill({json:parentReply()});
      }
      assert.ok(docParent);assert.equal(docParent.status,'STAGING');
      if(name===documentRoot+'/'+docId+'/parts'){
        assert.equal(body.parts.length,1);const part=body.parts[0],chunk=docParent.plan.chunks[0];
        assert.deepEqual(part,{chunkId:chunk.id,text});assert.equal(createHash('sha256').update(part.text).digest('hex'),chunk.excerptSha256);assert.equal(staged.has(part.chunkId),false);staged.set(part.chunkId,part.text);
        return route.fulfill({json:parentReply()});
      }
      assert.equal(name,documentRoot+'/'+docId+'/commit');assert.equal(body.planId,docParent.plan.planId);assert.equal(staged.size,docParent.plan.chunks.length);
      docParent.status='RUNNING';return route.fulfill({json:parentReply()});
    }
    if (url.origin === website && name === '/api/me/assistant/orders' && req.method() === 'POST') {
      lessons.push(req.postDataJSON());
      return route.fulfill({ json: { ok: true, order: { status: 'QUEUED',order_id:'ao_'+String(lessons.length).padStart(24,'0') } } });
    }
    if (url.origin === website && req.method() === 'GET') {
      if (name === '/api/auth/me') return route.fulfill({ json: { ok: true, user: { id: owner }, csrf: 'fake-csrf' } });
      if (req.headers().authorization || req.url().includes(code) || req.url().includes(token)) issues.push('credential leak');
      if (name === '/') return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><html lang="' + lang +
        '" dir="' + (lang === 'he' ? 'rtl' : 'ltr') + '"><meta charset="utf-8">' +
        '<link rel="stylesheet" href="/css/knowledge.css"><link rel="stylesheet" href="/css/knowledge-engine.css">' +
        '<link rel="stylesheet" href="/css/knowledge-lesson.css"><body><main><section id="engine"></section></main></body></html>' });
      if (assets.has(name)) return route.fulfill({ path: path.join(root, 'public', name), contentType: name.endsWith('css') ? 'text/css' : name.endsWith('html') ? 'text/html' : 'application/javascript' });
      if (name === '/api/me/assistant' && !url.search) return route.fulfill({json:{ok:true,cloud:true,open_orders:lessons.length,orders:[]}});
      if (name === '/api/me/assistant' && url.search === '?knowledge=1') return route.fulfill({ json: { ok: true, ownerId: owner, cloud: 'on', connection: null } });
    }
    issues.push('unexpected network ' + name);
    return route.abort();
  });
  await page.addInitScript(lang => { if (location.protocol === 'https:') localStorage.setItem('app.locale', lang); }, lang);
  await page.addInitScript(()=>{
    Object.defineProperty(globalThis,'Translator',{configurable:true,value:{availability:async()=> 'available',create:async()=>({translate:async()=> 'Локальный предварительный перевод',destroy(){}})}});
    window.print=()=>{window.fixturePrinted=(window.fixturePrinted||0)+1;};
  });
  await page.goto(website + '/knowledge-setup.html');
  await page.waitForSelector('h1:not(:empty)');
  assert.equal(await page.locator('html').getAttribute('lang'), lang);
  assert.equal(await page.locator('html').getAttribute('dir'), lang === 'he' ? 'rtl' : 'ltr');
  assert.equal(await page.locator('#download').isVisible(), !mobile);
  assert.equal(await page.getAttribute('#download', 'href'), '/download/knowledge-local.zip');
  assert.equal(await page.getAttribute('#rivokDownload', 'href'),
    'https://huggingface.co/Rivok/tesseract-heb-rivok/resolve/main/tessdata/heb_rivok.traineddata');
  assert.equal(await page.locator('a[href="https://creativecommons.org/licenses/by-sa/4.0/"]').count(), 1);
  assert.equal(await page.locator('a[href="https://huggingface.co/Rivok/tesseract-heb-rivok"]').count(), 1);
  assert.ok(await page.evaluate(() => [...document.querySelectorAll('[data-key]')].every(n => n.textContent && n.textContent !== n.dataset.key)));
  await page.screenshot({ path: path.join(out, lang + '-guide' + (mobile ? '-mobile' : '') + '.png'), fullPage: true });
  for (const summary of await page.locator('details summary').all()) await summary.click();
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  const guide = await page.locator('body').textContent();
  for (const term of ['status;id;title;local;sha256', 'Rivok Hebrew 2.2', 'int8',
    '48119fd81f779b3644103b5726f7e08bedfd33cc7f34fa33e13d8cc13ec56d3e']) assert.ok(guide.includes(term));
  assert.equal(calls.length, 0);
  await page.goto(website);
  png = Buffer.from(await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1]), 'base64');
  await page.evaluate(async ({ owner, lang }) => {
    const { connectLibrary } = await import('/js/knowledge/local-engine.mjs');
    window.mount = async id => {
      window.ui = await connectLibrary({ root: document.querySelector('#engine'), owner: id, lang,
        pendingLink: window.pendingLink,
        onChange: active => { document.body.dataset.active = String(active); } });
    };
    await window.mount(owner);
  }, { owner, lang });
  assert.equal(calls.length, 0);
  if (mobile) {
    assert.equal(await page.locator('#enginePC').count(), 0);
    assert.ok(await page.textContent('#engine'));
    assert.deepEqual(issues, []);
    await context.close();
    return;
  }
  await page.click('#enginePC');
  await page.waitForSelector('#engineCode');
  assert.equal(calls.length, 0);
  await page.screenshot({ path: path.join(out, lang + '-connect.png') });
  await page.fill('#engineCode', 'aaaaaaaaaaaa');
  await page.click('#enginePair');
  await page.waitForSelector('#engineNotice.warn');
  assert.equal(await page.inputValue('#engineCode'), '');
  await page.fill('#engineCode', code);
  await page.press('#engineCode', 'Enter');
  await page.waitForSelector('#engineHits .open');
  assert.match(await page.textContent('#engineModel'), /e5-large-instruct/);
  assert.match(await page.textContent('#engineOCR'), /Rivok Hebrew 2\.2/);
  const counts = await page.locator('.engine-status dd').allTextContents();
  for (const metric of ['120', '81', '311', '6', '230']) assert.ok(counts.includes(metric));
  assert.equal(await page.inputValue('#engineMode'), 'hybrid');
  assert.equal(await page.getAttribute('#enginePC', 'aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await page.locator('#engineHits img').count(), 0);
  const invoke = async () => {
    const last = calls.length;
    await page.click('#enginePause');
    await page.waitForFunction(() => !document.querySelector('#enginePause').disabled);
    return calls.slice(last).map(r => r.action);
  };
  assert.ok((await invoke()).includes('pause'));
  assert.ok((await invoke()).includes('resume'));
  await page.selectOption('#engineField', 'author');
  assert.equal(await page.inputValue('#engineMode'), 'lexical');
  await page.selectOption('#engineField', 'text');
  assert.equal(await page.inputValue('#engineMode'), 'hybrid');
  await page.fill('#engineQuery', 'бумага в Израиле');
  await page.press('#engineQuery', 'Enter');
  await page.waitForSelector('#engineExplain:not(:empty)');
  const sent = calls.filter(r => r.action === 'search').at(-1);
  assert.equal(sent.body.mode, 'hybrid');
  assert.equal(sent.body.query, 'бумага в Израиле');
  assert.equal(await page.locator('#engineHits article').count(),25);
  assert.match(await page.textContent('#engineResultTitle'),/54/);
  assert.ok(await page.getByText('Проверенное русское описание 1',{exact:true}).isVisible());
  await page.screenshot({ path: path.join(out, lang + '-results.png') });
  await page.click('#engineMore');
  await page.waitForFunction(()=>document.querySelector('#engineHits .engine-result-index')?.textContent==='26');
  assert.equal(await page.locator('#engineHits article').count(),25);
  assert.equal(calls.filter(r=>r.action==='search').at(-1).body.offset,25);
  await page.selectOption('#enginePageSize','50');
  await page.waitForFunction(()=>document.querySelectorAll('#engineHits article').length===50);
  await page.selectOption('#enginePageSize','25');
  await page.waitForFunction(()=>document.querySelectorAll('#engineHits article').length===25);
  await page.locator('#engineHits .open').first().click();
  await page.waitForSelector('#engineReader[open]');
  assert.equal(await page.textContent('#enginePassage mark'), 'שלום');
  assert.match(await page.textContent('#enginePageSource'), /Rivok Hebrew 2\.2.*91 \/ 100/);
  await page.screenshot({ path: path.join(out, lang + '-ocr.png') });
  assert.deepEqual(calls.filter(r => r.action === 'page').at(-1).body, { owner, sha256, anchor, revision: 77 });
  assert.equal(await page.isVisible('#engineEarlier'), false);
  await page.click('#engineTranslate');
  await page.waitForFunction(()=>document.querySelector('#engineTranslation .engine-translation-text')?.textContent==='Локальный предварительный перевод');
  assert.equal(lessons.length,0);
  await page.click('#engineReveal');
  assert.deepEqual(calls.filter(r=>r.action==='reveal').at(-1).body,{owner,sha256,anchor,userGesture:true});
  await page.click('#enginePrintPage');
  await page.waitForFunction(()=>window.fixturePrinted===1);
  assert.equal(await page.textContent('#engineBook'),lang==='ru'?'Русский заголовок':title);
  if(lang==='ru'){assert.match(await page.textContent('#engineReaderMetadata'),/Русский автор.*2026.*История/);assert.match(await page.textContent('#engineReaderMetadata'),/Русское описание/);assert.match(await page.textContent('#engineReaderMetadata'),new RegExp(title));}
  await page.click('#engineCompare summary');
  await page.waitForSelector('#engineStudy:disabled');
  assert.equal(await page.locator('#engineCompare .engine-raw').count(), 2);
  assert.equal(await page.textContent('#engineCompare .engine-chosen .engine-raw'), text);
  assert.equal(await page.locator('#engineCompare .engine-raw').first().textContent(), alternate);
  assert.equal(await page.locator('#engineCompare img').count(), 0);
  assert.equal(await page.locator('#engineCompare .warn').count(), 1);
  const cards = await page.locator('#engineCompare section').evaluateAll(nodes => nodes.map(n => n.offsetTop));
  assert.equal(cards[0] === cards[1], width > 680);
  assert.ok(await page.locator('#engineReader').evaluate(n => n.scrollWidth <= n.clientWidth));
  await page.screenshot({ path: path.join(out, lang + '-compare.png') });
  await page.click('#engineCompare summary');
  await page.click('#engineStudy');
  await page.click('#lessonSend');
  await page.waitForSelector('#lessonDialog section[hidden]', { state: 'attached' });
  assert.equal(lessons.length, 1);
  assert.equal(lessons[0].text, text);
  assert.doesNotMatch(JSON.stringify(lessons), /unselected|Tesseract Fast|revisions/);
  await page.keyboard.press('Escape');
  await page.waitForSelector('#lessonDialog', { state: 'detached' });
  await page.click('#engineStudyDocument');
  await page.waitForSelector('#wholeDocumentApproval:visible');
  await page.waitForFunction(()=>document.querySelector('#wholeDocumentSummary')?.textContent.includes('1')&&document.querySelector('#wholeDocumentStatus')?.textContent.length>0);
  assert.equal(lessons.length,1);assert.equal(documentWrites.length,0);assert.equal(await page.isDisabled('#wholeDocumentConfirm'),true);
  await page.locator('#wholeDocumentApproval').check();
  await page.waitForSelector('#wholeDocumentConfirm:enabled');
  assert.equal(documentWrites.length,0,'checking consent must not send text');
  await page.click('#wholeDocumentConfirm');
  await page.waitForFunction(()=>document.querySelector('#wholeDocumentCounts')?.textContent.includes('RUNNING'));
  assert.equal(lessons.length,1,'whole order must use parent API rather than per-page legacy order');
  assert.equal(documentWrites.length,3);assert.deepEqual(documentWrites.map(x=>x.name),[documentRoot,documentRoot+'/'+docId+'/parts',documentRoot+'/'+docId+'/commit']);
  assert.equal(docParent.plan.chunks[0].anchor,'pdf:1');assert.equal(staged.get(docParent.plan.chunks[0].id),text);
  assert.doesNotMatch(JSON.stringify(documentWrites),/unselected|Tesseract Fast|revisions/);
  await page.click('#wholeDocumentClose');
  await page.waitForSelector('#documentOrderDialog',{state:'detached'});
  docPlanMode=false;
  await page.click('#enginePrev');
  await page.waitForFunction(() => document.querySelector('#engineLocator').textContent.includes('41'));
  assert.equal(await page.isVisible('#engineCompare'), false);
  assert.equal(await page.locator('#engineCompare section').count(), 0);
  assert.ok(await page.isVisible('#enginePageSource'));
  assert.match(await page.textContent('#enginePageSource'), /PDF/);
  assert.doesNotMatch(await page.textContent('#enginePageSource'), /Rivok|OCR|100/);
  await page.click('#engineOriginal');
  await page.waitForSelector('#engineImage:visible');
  assert.ok(await page.isDisabled('#engineStudy'));
  await page.click('#engineOriginal');
  await page.click('#engineNext');
  await page.waitForFunction(() => document.querySelector('#engineLocator').textContent.includes('43'));
  assert.match(await page.textContent('#enginePageSource'), /Tesseract Fast.*0 \/ 100/);
  await page.locator('#enginePassage').evaluate(node => {
    const range = document.createRange();
    range.setStart(node.firstChild, 0);
    range.setEnd(node.firstChild, 9);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.click('#engineStudy');
  await page.waitForSelector('#lessonSend:enabled');
  assert.equal(await page.textContent('#lessonDialog blockquote'), 'שלום עולם');
  await page.keyboard.press('Escape');
  await page.waitForSelector('#lessonDialog', { state: 'detached' });
  await page.click('#engineClose');
  await page.waitForSelector('#engineReader', { state: 'hidden' });
  const excerptSha256 = createHash('sha256').update('שלום').digest('hex');
  const deep = { sha256, anchor, start: 0, end: 4, excerptSha256 };
  assert.equal(await page.evaluate(args => window.ui.open(args), { ...deep, excerptSha256: 'a'.repeat(64) }), false);
  assert.equal(await page.evaluate(args => window.ui.open(args), deep), true);
  assert.deepEqual(calls.filter(r => r.action === 'page').at(-1).body, { owner, ...deep });
  assert.equal(await page.isVisible('#engineEarlier'), true);
  assert.ok(await page.isDisabled('#engineStudy'));
  await page.click('#engineLatest');
  await page.waitForSelector('#engineEarlier', { state: 'hidden' });
  assert.ok(await page.isEnabled('#engineStudy'));
  assert.deepEqual(calls.filter(r => r.action === 'page').at(-1).body, { owner, sha256, anchor });
  const combined = text + '\n' + text;
  const span = { sha256, anchor: 'docx:7', endAnchor: 'docx:8', start: 0, end: combined.length,
    excerptSha256: createHash('sha256').update(combined).digest('hex') };
  assert.equal(await page.evaluate(args => window.ui.open(args), span), true);
  assert.deepEqual(calls.filter(r => r.action === 'page').slice(-2).map(r => r.body), [
    { owner, sha256, anchor: 'docx:7' }, { owner, sha256, anchor: 'docx:8' }]);
  assert.equal(await page.isVisible('#engineEarlier'), false);
  assert.equal(await page.textContent('#enginePassage mark'), combined);
  await page.click('#engineOriginal');
  await page.waitForSelector('#engineImage:visible');
  assert.equal(calls.filter(r => r.action === 'original').at(-1).body.anchor, 'docx:7');
  await page.click('#engineClose');
  // Native safe TXT: same confirmed bytes, no external renderer or executable HTML.
  txtMode=true;await page.locator('#engineHits .open').first().click();await page.waitForSelector('#engineReader[open]');
  const textPopupEvent=page.waitForEvent('popup');await page.locator('#engineFile').click();const textPopup=await textPopupEvent;await textPopup.waitForURL(u=>u.toString().startsWith('blob:'));
  assert.equal(await textPopup.evaluate(()=>document.contentType),'text/plain');assert.equal(await textPopup.evaluate(()=>window.opener===null),true);assert.equal(await textPopup.evaluate(()=>window.SYNTHETIC_EXECUTED),undefined);
  assert.match(await textPopup.locator('body').innerText(),/<script>/);await textPopup.close();await page.click('#engineClose');txtMode=false;
  await page.fill('#engineQuery', 'offline');
  await page.press('#engineQuery', 'Enter');
  await page.waitForSelector('#engineRetry');
  model = null;
  state = 'ready';
  await page.click('#engineRetry');
  await page.waitForSelector('#engineScan');
  assert.equal(await page.inputValue('#engineMode'), 'lexical');
  assert.ok(await page.isDisabled('#engineMode option[value=hybrid]'));
  await page.click('#engineScan');
  await page.waitForSelector('#enginePause');
  await page.click('#engineBrowser');
  assert.equal(await page.locator('#engineHits article').count(), 0);
  await page.click('#enginePC');
  await page.waitForSelector('#engineQuery');
  assert.equal(calls.filter(r => r.action === 'pair').length, 2);
  assert.ok(await page.evaluate(() => !Object.keys(localStorage).some(k => k.includes('engine'))));
  await page.fill('#engineQuery', 'expired');
  await page.press('#engineQuery', 'Enter');
  await page.waitForSelector('#engineCode');
  assert.equal(await page.evaluate(() => window.ui.paired), false);
  await page.fill('#engineCode', code);
  await page.click('#enginePair');
  await page.waitForSelector('#engineQuery');
  await page.evaluate(async () => { window.ui.destroy(); await window.mount('other-account'); });
  assert.equal(await page.evaluate(() => window.ui.paired), false);
  await page.evaluate(async id => { window.ui.destroy(); await window.mount(id); }, owner);
  await page.waitForSelector('#engineQuery');
  await page.click('#engine .engine-status summary');
  await page.click('#engineDisconnect');
  await page.waitForFunction(() => !window.ui.paired);
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  assert.equal(calls.at(-1).action, 'unpair');
  await page.evaluate(async ({ owner, deep }) => {
    window.ui.destroy();
    window.pendingLink = deep;
    await window.mount(owner);
  }, { owner, deep });
  await page.click('#enginePC');
  await page.fill('#engineCode', code);
  await page.click('#enginePair');
  await page.waitForSelector('#engineReader[open]');
  assert.equal(await page.textContent('#enginePassage mark'), 'שלום');
  await page.evaluate(() => window.ui.destroy({ forget: true }));
  assert.equal(await page.evaluate(() => sessionStorage.length), 0);
  assert.deepEqual(issues, []);
  await context.close();
}

(async () => {
  fs.mkdirSync(out, { recursive: true });
  const browser = await chromium.launch({ headless: true, ...(process.env.CHROMIUM_EXECUTABLE_PATH?{executablePath:process.env.CHROMIUM_EXECUTABLE_PATH}:{} ) });
  try {
    for (const args of [['ru', 1280], ['he', 380], ['en', 820], ['ru', 380, true]]) {
      await scenario(browser, ...args);
      console.log('PASS local search UI', ...args);
    }
  } finally { await browser.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
