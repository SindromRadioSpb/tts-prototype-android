'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const P=require('../db/speechPassages');
const {createVideoExcerpts}=require('../assistant/videoExcerpts');
const {fixture,publication}=require('./helpers/publicSearchFixture.cjs');
const Program=require('../public/plan/program');

const view=(rows)=>({count:rows.length,at:i=>rows[i]});
const line=(i,text,{len=4,step=4}={})=>({p:text.replace(/[.?]/g,'').split(' '),plain:text,range:[i*step*1000,(i*step+len)*1000]});
const easy='אני לא יודע מה זה.',hard='אני לא יודע אבל הפרוטוקול מסורבל.';

test('a line survives packing, and a line without a clock or clean Hebrew is not offered',()=>{
  const rows=P.unpack(P.pack(view([line(0,easy),{p:['שלום'],plain:'שלום',range:null},line(2,'[לא ברור]')])));
  assert.deepEqual([rows[0].s,rows[0].e,rows[0].w,rows[0].end],[0,4000,5,true]);
  assert.equal(rows[0].c,5);
  assert.equal(rows[1].e,0);
  assert.equal(rows[2].bad,true);
});

test('an excerpt starts after a finished sentence, ends with one and keeps to the time',()=>{
  const rows=P.unpack(P.pack(view(Array.from({length:60},(_,i)=>line(i,i%3===2?easy:easy.slice(0,-1))))));
  const found=P.windows(rows,60);
  assert.ok(found.length>5);
  for(const w of found){
    assert.equal(w.from%3,0);assert.equal(w.to%3,2);
    assert.ok(w.end-w.start>=36000&&w.end-w.start<=75000);
  }
});

test('a lower level gets the easier video, and the topic narrows the choice',()=>{
  const doc=(n,text,step)=>({item:{slug:'s'+n,public_work_id:'w'+n,published_at:''},rows:P.unpack(P.pack(view(Array.from({length:30},(_,i)=>line(i,text,{len:step,step})))))});
  const docs=[doc(1,hard,2),doc(2,easy,4)];
  const first=(level,extra={})=>P.choose(docs,{seconds:50,level,limit:1,...extra}).items[0].item.slug;
  assert.equal(first('alef'),'s2');
  assert.equal(first('vav'),'s1');
  docs[0].hits=[3];docs[1].hits=null;
  const only=P.choose(docs,{seconds:50,level:'alef',limit:3,topic:true});
  assert.deepEqual(only.items.map(x=>x.item.slug),['s1']);
});

test('every subject is open to a beginner when the excerpt itself is easy enough',()=>{
  assert.ok(['ממשלה','והממשלה','שבבחירות','המפלגות','צה"ל'].every(P.aboutAffairs));
  assert.ok(!['שוק','לחם','אמא','במבצע','ימינה','ביבימבאפ'].some(P.aboutAffairs));
  const everyday='אני לא יודע מה זה אמא.',affairs='אני לא יודע מה זה ממשלה.',heavy=hard;
  const doc=(n,text,title='')=>({item:{slug:'s'+n,public_work_id:'w'+n,published_at:'',title},rows:P.unpack(P.pack(view(Array.from({length:30},(_,i)=>line(i,text,{len:4,step:4})))))});
  const order=(docs,o)=>P.choose(docs,{seconds:50,limit:3,...o}).items.map(x=>x.item.slug);
  const docs=[doc(1,affairs),doc(2,everyday),doc(3,everyday,'Рассказ о плене')];
  // Words of public affairs are not easy ones, so the same speech without them goes first. Nothing is hidden.
  assert.deepEqual(order(docs,{level:'alef_plus'}).sort(),['s1','s2','s3']);
  const quick=(n,text)=>({...doc(n,text),rows:P.unpack(P.pack(view(Array.from({length:60},(_,i)=>line(i,text,{len:2,step:2})))))});
  assert.deepEqual(order([quick(1,affairs),quick(2,everyday)],{level:'start'}),['s2','s1']);
  // A slow political excerpt still beats hard speech about home life, and the easy part of such a video counts by itself.
  assert.equal(order([doc(1,affairs),doc(2,heavy)],{level:'alef_plus'})[0],'s1');
  const half=doc(4,everyday);half.rows=P.unpack(P.pack(view(Array.from({length:60},(_,i)=>line(i,i<30?affairs:everyday,{len:2,step:2})))));
  const part=P.choose([half],{seconds:50,level:'start',limit:1}).items[0];
  assert.equal(part.affairs,0);assert.equal(P.subject(part.about),'public_affairs');
  assert.equal(P.subject(P.choose(docs,{seconds:50,level:'alef_plus',limit:3}).items.find(x=>x.item.slug==='s1').about),'public_affairs');
  docs[0].hits=[3,4,5];
  assert.deepEqual(order(docs,{level:'alef_plus',topic:true}),['s1']);
  // For a situation several different words count more than one word many times.
  const near=[doc(1,everyday),doc(2,everyday)];near[0].words=[[0,1,2,3,4,5,6,7,8,9],[],[]];near[1].words=[[2],[3],[4]];
  assert.deepEqual(order(near,{level:'alef_plus',topic:true}),['s2','s1']);
  // A grave title changes nothing.
  const score=t=>order([doc(1,everyday,t),doc(2,everyday,'Рынок')],{level:'bet'});
  assert.deepEqual(score('На войне'),score('На рынке'));
});

test('the public index measures videos once, answers without text and drops withdrawn ones',async t=>{
  const f=await fixture();t.after(f.dispose);
  for(let i=0;i<3;i++)await f.insert(i,publication(i,40));
  const {repo,index}=f.open(),search=repo.searchSpokenExamples;
  await search.prepare();
  const ask=(o={})=>search.passages({seconds:40,level:'alef',limit:3,...o});
  const r=await ask();
  assert.equal(r.ok,true);assert.equal(r.measured,3);assert.equal(r.items.length,3);
  assert.doesNotMatch(JSON.stringify(r),/שלום|Привет|UNLISTED/);
  assert.ok(r.items.every(x=>x.to>x.from&&x.end>x.start));
  assert.deepEqual((await ask({limit:1,skip:1})).items[0],r.items[1]);
  assert.equal((await ask({query:'Хайфа'})).total,3);
  assert.equal((await ask({query:'חיפה'})).total,3);
  assert.equal((await ask({query:'крокодил'})).total,0);
  // A situation: any of its words is enough, and the answer counts the different ones.
  const heard=await ask({words:['חיפה','תנין']});
  assert.equal(heard.total,3);assert.equal(heard.items[0].said,1);
  assert.equal((await ask({words:['תנין']})).total,0);
  for(const bad of [{words:[]},{words:['x']},{words:['חיפה'],query:'Хайфа'}])assert.equal((await ask(bad)).ok,false);
  assert.equal((await ask({works:[r.items[2].snapshot]})).items[0].work,r.items[2].work);
  for(const bad of [{seconds:5},{level:'x'},{query:'!!!'},{limit:50},{works:['x']}])assert.equal((await ask(bad)).ok,false);
  const reads=(await index.stats()).reads;
  await ask();assert.equal((await index.stats()).reads,reads);
  await f.sql('UPDATE published_corpus_edition_items SET public_stream_allowed=0');
  assert.equal((await ask()).total,0);
  await f.sql('UPDATE published_corpus_edition_items SET public_stream_allowed=1,public_read_allowed=0');
  assert.equal((await ask()).total,0);
});

test('the chat gets a place, a link and, when allowed, a handle for the lines; the link opens the same lines',async()=>{
  const asked=[],x={slug:'media-a',work:'w1',snapshot:'a'.repeat(64),title:'Заголовок',creator:'כאן',from:10,to:25,start:725000,end:860000,words:200,speed:90,common:80};
  const e=createVideoExcerpts(async o=>{asked.push(o);return {ok:true,total:4,items:[x]};});
  const r=await e.tool({kind:'video',minutes:20,level:'bet',limit:1},'https://site.test');
  assert.equal(asked[0].seconds,240);
  assert.deepEqual([r.items[0].start,r.items[0].end,r.items[0].from_line,r.items[0].to_line,r.items[0].pace],['12:05','14:20',11,26,'slow']);
  assert.equal(r.next_cursor,'clip.1');assert.equal(r.level_assumed,undefined);
  const link=Program.materialLink(new URL(r.items[0].url).pathname+new URL(r.items[0].url).search);
  assert.match(link,/at=10&to=25$/);
  await e.tool({minutes:20,cursor:'clip.1'},'https://site.test');assert.equal(asked[1].skip,1);
  assert.equal((await e.tool({minutes:20},'x')).level_assumed,true);
  // A theme of the program stands for the words of its situation.
  const situation=createVideoExcerpts(async o=>{asked.push(o);return {ok:true,total:1,items:[{...x,said:4}]};});
  const themed=await situation.tool({minutes:20,query:'life-meet-time'},'https://site.test');
  assert.ok(asked.at(-1).words.includes('שעה'));assert.equal(asked.at(-1).query,undefined);
  assert.equal(themed.items[0].situation_words,4);assert.equal(themed.items[0].topic_lines,undefined);assert.match(themed.instruction,/words of today’s situation/);
  assert.equal((await situation.tool({minutes:20,query:'life-none'},'x')).error,'BAD_EXCERPT_REQUEST');
  for(const bad of [{kind:'text',minutes:20},{minutes:20,topic:'x'},{minutes:3},{minutes:20,cursor:'zzz'},{cursor:'clip.2'}])
    assert.equal((await e.tool(bad,'x')).error,'BAD_EXCERPT_REQUEST');
  assert.equal(r.items[0].material_id,undefined);assert.match(r.instruction,/no transcript for you/);assert.equal(r.clips,undefined);
  const seen=[],open=createVideoExcerpts(async()=>({ok:true,total:1,items:[x]}),async clips=>{seen.push(clips);return ['pub.'+'b'.repeat(32)];});
  const readable=await open.tool({minutes:20,level:'bet'},'https://site.test');
  assert.deepEqual(seen,[[{slug:'media-a',work:'w1',snapshot:'a'.repeat(64)}]]);
  assert.equal(readable.items[0].material_id,'pub.'+'b'.repeat(32));
  assert.match(readable.instruction,/read_public_fragment/);assert.doesNotMatch(readable.instruction,/no transcript for you/);
  const closed=createVideoExcerpts(async()=>({ok:true,total:1,items:[x]}),async()=>{throw Error('db');});
  assert.equal((await closed.tool({minutes:20},'https://site.test')).items[0].material_id,undefined);
  const down=createVideoExcerpts(async()=>{throw Error('worker');});
  assert.equal((await down.find({minutes:20})).error,'EXCERPTS_UNAVAILABLE');
});

test('a link keeps both ends of an excerpt or neither',()=>{
  const base='/library.html?public_corpus=media-a&public_work=w1&public_snapshot='+'a'.repeat(64);
  assert.match(Program.materialLink(base+'&at=3&to=9'),/&at=3&to=9$/);
  for(const x of ['&at=3','&to=9','&at=9&to=3'])assert.doesNotMatch(Program.materialLink(base+x),/at=|to=/);
});
