'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const http=require('node:http'),fs=require('node:fs'),path=require('node:path');
let chromium;
try{({chromium}=require('playwright'));}catch{}
const chrome=process.env.LP_UI_CHROME||chromium?.executablePath();
const skip=!chromium||!chrome||!fs.existsSync(chrome)?'Playwright Chromium is not installed':false;
test('public structural OPFS install, archives and forward inverse retain user state on reload',{skip,timeout:30000},async()=>{
  const root=path.resolve(__dirname,'../public');
  const server=http.createServer((req,res)=>{
    res.setHeader('Cross-Origin-Opener-Policy','same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy','require-corp');
    const pathname=new URL(req.url,'http://localhost').pathname;
    if(pathname==='/'){res.setHeader('Content-Type','text/html');res.end('<!DOCTYPE html>');return;}
    const file=path.resolve(root,'.'+pathname);
    if(!file.startsWith(root+path.sep)||!fs.existsSync(file)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type',file.endsWith('.wasm')?'application/wasm':'text/javascript');
    fs.createReadStream(file).pipe(res);
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  let b;
  try{
    b=await chromium.launch({executablePath:chrome,headless:true});
    const page=await b.newPage();page.on('pageerror',e=>console.error(e.stack));
    await page.goto('http://127.0.0.1:'+server.address().port+'/');
    const loadGloss=async p=>{
      await p.addScriptTag({path:path.join(root,'js/reader-morph.js')});
      await p.addScriptTag({path:path.join(root,'js/word-gloss-ai.js')});
    };
    await loadGloss(page);
    const common=async()=>{
      const db=await import('/db/local-db.js'); await db.initLocalDB();
      const scope='public:fixture:work:', h=x=>x.repeat(64);
      const meta=x=>({public_corpus:{slug:'fixture',public_work_id:'work',snapshot_sha256:h(x)}});
      const field=(he,i)=>({order_index:i,he_plain:he,he_niqqud:he,ru:he,translit:he,translit_ru:he});
      const a=field('בית יפה',0),c=field('שולחן',1),d=field('ספר',0), ar={...field('בית יפה',1),ru:'красивый дом'};
      const entry=(stable_row_id,from,to)=>({stable_row_id,from,to});
      const req=(from,to,rows)=>({id:'t',scope,fromKey:scope+h(from).slice(0,12),toKey:scope+h(to).slice(0,12),
        delta:{schema:'STRUCTURAL_ROWS_V1',from_snapshot_sha256:h(from),to_snapshot_sha256:h(to),rows},
        nextMeta:meta(to),remoteRows:rows.filter(e=>e.to).map(e=>e.to).sort((a,b)=>a.order_index-b.order_index)});
      return {db,scope,h,meta,a,c,d,ar,entry,req};
    };
    const staged=await page.evaluate(async source=>{
      const {db,scope,h,meta,a,c,d,ar,entry,req}=await(eval(source))();
      const r=db.dbRun,q=db.dbQuery;
      await r('INSERT INTO texts(id,text_key,title,source_text,source_meta_json) VALUES(?,?,?,?,?)',['t',scope+h('a').slice(0,12),'Fixture','',JSON.stringify(meta('a'))]);
      for(const [sid,f] of [['sa',a],['sc',c]])await r('INSERT INTO sentences(id,text_id,order_index,he_plain,he_niqqud,ru,translit,translit_ru) VALUES(?,?,?,?,?,?,?,?)',[sid,'t',f.order_index,f.he_plain,f.he_niqqud,f.ru,f.translit,f.translit_ru]);
      await r("INSERT INTO notes_v2(id,target_kind,target_id,text_id,title) VALUES('n','sentence','sc','t','keep note')");
      await r("INSERT INTO note_occurrences(note_id,text_id,sentence_id,surface) VALUES('n','t','sc','שולחן')");
      await r("INSERT INTO bookmarks(id,text_id,sentence_id,order_index,note) VALUES('b','t','sc',1,'keep bookmark'),('ba','t','sa',0,'survives')");
      await r("INSERT INTO text_progress(text_id,last_row_idx,last_step_id,updated_at) VALUES('t',1,'step','progress-v1')");
      const delta=[entry('a',a,ar),entry('c',c,null),entry('d',null,d)];
      await r("UPDATE sentences SET ru='wrong' WHERE id='sa'");
      let refused;
      try{await db.applyPublicStructuralRevision(req('a','b',delta));}catch(e){refused=e.message;}
      const untouched=await q("SELECT count(*) AS n FROM texts");
      await r("UPDATE sentences SET ru=he_plain WHERE id='sa'");
      const original=(await db.getSentences('t'))[0];
      if(WordGlossAI.rowPayloadFromData(original)?.words.length!==2) throw Error(JSON.stringify({original,p:WordGlossAI.rowPayloadFromData(original),words:ReaderMorph.words('בית יפה')}));
      await WordGlossAI.writeData(original,{glosses:[{gloss:'личная заметка',manual:true,wrong_hint:false},{gloss:'красивый',wrong_hint:false}],mwe:[],model:'old'});
      const result=await db.applyPublicStructuralRevision(req('a','b',delta));
      const projected=await db.getSentences('t');
      const canonical=[d,ar];
      const layer={schema:'word-gloss-ai-layer-v1',rows:canonical.map((row,order_index)=>({
        order_index,key:WordGlossAI.rowPayloadFromData(row).key,model:'revised',
        glosses:order_index===0?[{gloss:'книга',wrong_hint:false}]:[{gloss:'дом',wrong_hint:false},{gloss:'красивый',wrong_hint:false}],
        mwe:order_index===0?[]:[{from:0,to:1,gloss:'красивый дом'}]
      }))};
      const checked=await WordGlossAI.rememberStructural(layer,projected,canonical,await db.publicStructuralGlossPredecessors('t'));
      const gloss=await WordGlossAI.readData(projected[1]);
      const entries=await db.listPublicStructuralArchive('fixture','work');
      const archived=await db.readPublicStructuralArchive(entries[0].id,'fixture','work');
      const outOfScope=await db.readPublicStructuralArchive(entries[0].id,'wrong','work');
      return {result,refused,untouched,checked,gloss,entries,archived,outOfScope, sync:await db.listOwnTextsForSync(), active:await q("SELECT id,he_plain FROM sentences WHERE text_id='t' ORDER BY order_index"),
        visible:await q("SELECT id FROM texts WHERE is_archived=0"),
        note:await q("SELECT n.id,n.target_id,n.text_id,o.text_id occurrence_text,b.note,b.sentence_id,s.is_archived FROM notes_v2 n JOIN note_occurrences o ON o.note_id=n.id JOIN bookmarks b ON b.id='b' JOIN texts s ON s.id=n.text_id"),
        bookmark:await q("SELECT order_index FROM bookmarks WHERE id='ba'"),
        progress:await q("SELECT last_row_idx FROM text_progress WHERE text_id='t'")};
    },common.toString());
    assert.equal(staged.result.archivedRows,1);
    assert.match(staged.refused,/PUBLIC_STRUCTURAL_ROW_ID_UNPROVEN/);
    assert.equal(staged.untouched[0].n,1);
    assert.equal(staged.active[1].id,'sa');
    assert.equal(staged.active[0].he_plain,'ספר');
    assert.deepEqual(staged.visible,[{id:'t'}]);
    assert.equal(staged.note[0].is_archived,1);
    assert.equal(staged.note[0].target_id,'sc');
    assert.equal(staged.note[0].occurrence_text,staged.note[0].text_id);
    assert.equal(staged.note[0].note,'keep bookmark');
    assert.deepEqual(staged.checked,{stored:2,rejected:0});
    assert.equal(staged.gloss.glosses[0].gloss,'личная заметка');
    assert.equal(staged.gloss.glosses[0].ai_gloss,'дом');
    assert.equal(staged.gloss.mwe[0].gloss,'красивый дом');
    assert.equal(staged.entries[0].row_count,1);
    assert.equal(staged.archived.notes[0].title,'keep note');
    assert.equal(staged.archived.bookmarks[0].note,'keep bookmark');
    assert.equal(staged.outOfScope,null);
    assert.equal(staged.sync.length,0);
    assert.equal(staged.bookmark[0].order_index,1);
    assert.equal(staged.progress[0].last_row_idx,null);
    await page.reload();
    await loadGloss(page);
    const rolled=await page.evaluate(async source=>{
      const {db,a,c,d,ar,entry,req}=await(eval(source))();
      const afterReload=await WordGlossAI.readData((await db.getSentences('t'))[1]);
      await db.dbRun("UPDATE sentences SET ru='local learner override' WHERE id='sa'");
      const delta=[entry('a',ar,a),entry('c',null,c),entry('d',d,null)];
      await db.applyPublicStructuralRevision(req('b','c',delta));
      return {afterReload,active:await db.dbQuery("SELECT id,ru FROM sentences WHERE text_id='t' ORDER BY order_index"),
        progress:await db.dbQuery("SELECT last_row_idx,last_step_id FROM text_progress WHERE text_id='t'"),
        attachments:await db.dbQuery("SELECT n.text_id,n.title,o.sentence_id,b.note FROM notes_v2 n JOIN note_occurrences o ON o.note_id=n.id JOIN bookmarks b ON b.id='b'")};
    },common.toString());
    assert.equal(rolled.afterReload.mwe[0].gloss,'красивый дом');
    assert.deepEqual(rolled.active,[{id:'sa',ru:'local learner override'},{id:'sc',ru:'שולחן'}]);
    assert.deepEqual(rolled.progress,[{last_row_idx:1,last_step_id:'step'}]);
    assert.deepEqual(rolled.attachments,[{text_id:'t',title:'keep note',sentence_id:'sc',note:'keep bookmark'}]);
    const second=await b.newPage();
    await second.goto('http://127.0.0.1:'+server.address().port+'/');
    const fresh=await second.evaluate(async source=>{
      const {db,a,c,d,ar,entry,req}=await(eval(source))();
      const initial=await db.applyPublicStructuralRevision({...req('a','b',[entry('a',a,ar),entry('c',c,null),entry('d',null,d)]),id:null,title:'Fresh device'});
      const base=await db.findPublicStructuralBase('fixture','work');
      let prevented;
      try{await db.applyPublicStructuralRevision({...req('b','c',[entry('a',ar,a),entry('c',null,c),entry('d',d,null)]),id:null,title:'Must not recreate'});}
      catch(e){prevented=e.message;}
      const following=await db.applyPublicStructuralRevision({...req('b','c',[entry('a',ar,a),entry('c',null,c),entry('d',d,null)]),id:initial.localId});
      return {initial,following,base,prevented, count:(await db.dbQuery('SELECT COUNT(*) AS n FROM texts WHERE is_archived=0'))[0].n};
    },common.toString());
    assert.equal(fresh.initial.imported,true);
    assert.equal(fresh.following.localId,fresh.initial.localId);
    assert.equal(fresh.base,'b'.repeat(64));
    assert.match(fresh.prevented,/PUBLIC_STRUCTURAL_PREDECESSOR_REQUIRED/);
    assert.equal(fresh.count,1);
  }finally{await b?.close();await new Promise(r=>server.close(r));}
});
