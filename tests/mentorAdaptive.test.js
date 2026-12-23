'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {setup,spec,outcome}=require('./helpers/learningPlanFixture.cjs');
const {Core,snapshot}=require('../assistant/planModel');
const S=require('../assistant/adaptiveSource');
const L=require('../assistant/adaptiveLexicon');
const E=require('../assistant/adaptiveEvidence');
const W=require('../assistant/adaptiveWorkload');
const {analyze,createRecommendations}=require('../assistant/planRecommendations');
const {createLearningPlans}=require('../assistant/learningPlans');
const {createHash}=require('node:crypto');
const LexCore=require('../public/js/lexical-resolution-core');
const {textEdition}=require('../assistant/planMaterial');
const base='https://example.org';
const day=86400000;
const at=Date.UTC(2026,11,23,9);
const projection=(manual={},scheduled=[])=>({version:'fixture',manual,scheduled:scheduled.map(item_key=>({item_key}))});
const word=(key,count=1)=>({key,count});
const budget=(mode='balanced',min=10,log=[],focus='reading')=>Core.budget(min,mode,log,undefined,focus);
const body='סֵפֶר שָׁנָה בַּיִת סֵפֶר מַיִם';
const row=(i,plain='ספר שנה בית ספר מים',nq=body)=>({order_index:i,row_id:'r'+i,hebrew_plain:plain,hebrew_niqqud:nq});
const lesson=n=>({text_id:'t',text_key:'fixture',rows:Array.from({length:n},(_,i)=>row(i))});
const hit=(k,state,more)=>({key:k,state,...more});
const bookId='book.1.'+'a'.repeat(32);
const url=base+'/library.html?corpus_work=1&public_snapshot='+'1'.repeat(64);
const graph={getCoverageProjection:async()=>projection({'pid:6104':'known','pid:4065':'new','pid:4444':'weak'})};
function exampleDirectory(doc,overrides={}){
  return {planCandidates:async()=>({items:[{title:'Work',source:'test',kind:'literature',material_id:bookId,fragment_available:true,url}],
      unavailable:[],inspect:(_,options)=>S.project(doc,options)}),
    currentPlanItems:async rows=>new Set(rows.map(x=>x.material_id)),...overrides};
}
function attempt(kind,age=0,key='pid:1',fields={}){
  return {item_key:key,kind:'review',channel:'reverse:typed',id:key+'-'+age,reviewed_at:new Date(at-day*age).toISOString(),
    grade:4,meta_json:JSON.stringify({evidence_scope:kind}),...fields};
}
test('disjoint word counts preserve repetitions, ignore, schedule and explicit new without exporting keys',()=>{
  const p=projection({k:'known',n:'new',i:'ignore',l:'l3',w:'stale'},['i','n','s','k']);
  const snapshot=JSON.stringify(p);
  const result=E.summarize([word('k',4),word('n',2),...['i','l','w','s','u'].map(x=>word(x))],E.prepare(p),{unresolved:3,names:1,total:15});
  assert.deepEqual(result.occurrences,{markedKnown:4,learning:1,needsReview:1,scheduleOnly:1,markedNew:2,unmarked:1});
  assert.equal(result.distinct_count,6);assert.equal(result.distinct.markedNew,1);assert.equal(result.eligible,13);
  assert.equal(result.matched,10);assert.equal(JSON.stringify(p),snapshot);
  assert.doesNotMatch(JSON.stringify(result),/pid:|item_key|grade|raw_answer/);
});
test('the released aggregator matches the offline counterfactual for each known mark state',()=>{
  const {evidence}=require('../docs/research/mentor-byoa/2026-12-23-adaptive/evidence.cjs');
  for(const state of ['known','learning','l1','l2','l3','l4','weak','stale','new','ignore','']){
    const p=projection({a:state},['a','b']),entries=[word('a',4),word('b',2)];
    const current=E.summarize(entries,E.prepare(p),{total:8,unresolved:2});
    const compare=evidence({key_frequencies:entries.map(x=>({key:x.key,token_count:x.count})),
      total_token_count:8,unresolved_token_count:2,proper_name_token_count:0},p);
    assert.deepEqual(current.occurrences,compare.occurrences);
    assert.deepEqual(current.distinct,compare.distinct);
  }
});
test('malformed evidence and an absent profile yield no numerical comparison',()=>{
  for(const value of [null,{},projection(),projection({},['sent:1','ft1:z'])])assert.equal(E.prepare(value),null);
  const p=E.prepare(projection({k:'known',bad:'invalid'}));
  for(const [entries,total] of [[[word('k',-1)],1],[[word('k'),word('k')],2],[[word('k')],2],[[word('bad')],1]])
    assert.equal(E.summarize(entries,p,{total}),null);
});
test('delayed retrieval requires a day and explicit independent evidence in the same modality',()=>{
  const prior=attempt('unsupported_production',2);
  const current=attempt('unsupported_production');
  const history=rows=>E.practiceHistory(rows,{at}).get('pid:1');
  assert.deepEqual(history([current,prior]),{reverse:true});
  assert.deepEqual(history([current,attempt('unsupported_production',.99)]),{});
  assert.deepEqual(history([current,attempt('unsupported_production',1)]),{reverse:true});
  assert.deepEqual(history([current,attempt('unsupported_production',2,'pid:1',{channel:'dictate'})]),{});
  assert.deepEqual(history([current,attempt('unsupported_production',.1),prior]),{});
  for(const k of ['context_supported','lexeme','cloze','assisted_production'])
    assert.deepEqual(history([attempt(k),prior]),{assisted:true});
  assert.deepEqual(history([attempt('recognition'),prior]),{recognition:true});
  assert.deepEqual(history([{...current,meta_json:'{"hint_kind":"context","evidence_scope":"unsupported_production"}'},prior]),{assisted:true});
  assert.deepEqual(history([{...current,meta_json:'{}'},prior]),{});
  assert.deepEqual(history([{...current,grade:1},prior]),{difficult:true});
  assert.equal(history([attempt('unsupported_production',91)]),undefined);
  assert.equal(history([attempt('unsupported_production',-1)]),undefined);
  assert.deepEqual(E.practiceHistory([current,prior],{at,annulled:new Set([prior.id])}).get('pid:1'),{});
});
test('annulled and ignored facts cannot become successful repetitions',()=>{
  const prior=attempt('unsupported_production',3),later=attempt('unsupported_production');
  const history=E.practiceHistory([later,prior],{at});
  const p=E.prepare({...projection({'pid:1':'new','pid:2':'ignore'}),plan_practice:history});
  const view=E.summarize([word('pid:1'),word('pid:2')],p,{total:2});
  assert.equal(view.practice.delayed,0);
  assert.equal(view.occurrences.markedNew,1);
});
test('profile with only scheduled words cannot be reported as 100 percent mastered',async()=>{
  const d=await S.project(lesson(5));
  const p=projection({},['pid:6104','pid:4065','pid:4444']);
  const info=await analyze(d,{privateItem:true,projection:p,adaptive:{kind:'text',level:'alef'},budget:budget()});
  assert.equal(info.familiar_min_pct,undefined);assert.equal(info.sparse_profile,true);
  assert.equal(info.word_evidence.occurrences.markedKnown,0);
  assert.ok(info.word_evidence.distinct.scheduleOnly>=2);
});
test('personal occurrence choice is source-, word-, row- and version-bound and never migrates its neighbour',async t=>{
  t.after(()=>require('../db/keyingService').unloadNow());
  const d=lesson(1);d.rows=[row(0,'ספר ספר','')];
  const occ={text_id:'t',text_key:'fixture',sentence_id:'r0',word_offset:0,order_index:0,
    sentence_he:'ספר ספר',surface:'ספר',niqqud:''};
  const candidates=await L.readerCandidates('ספר','');
  const event={...occ,id:'e1',occurrence_id:'lpro:t:r0:0',created_at:'2026-01-01',actor_kind:'owner',
    chosen_analysis:candidates.find(x=>x.pealim_id==='6104'),action:'confirm_candidate',
    source_anchor:await LexCore.sourceAnchor(occ),candidate_fingerprint:await LexCore.candidateFingerprint({alternatives:candidates})};
  const check=async(events,doc=d,marks={'pid:6104':'known'})=>{
    const input=await S.project(doc,{includeContext:true,bundle:{notes_advanced:{lexical_resolution_events:events}}});
    return L.calculate(input.rows.map(x=>({he:x.hebrew_plain,he_niqqud:x.hebrew_niqqud})),
      projection(marks),{details:input.details});
  };
  const yes=await check([event]);assert.equal(yes.provenance.confirmed,1);assert.equal(yes.split.unresolved,1);
  assert.equal(yes.split.occurrences.markedKnown,1);
  for(const changed of [{candidate_fingerprint:'changed'},{sentence_id:'other'},{text_key:'alien'},{order_index:3},{word_offset:1},
    {chosen_analysis:{...event.chosen_analysis,pealim_id:'123456789'}}])
    assert.equal((await check([{...event,...changed}])).provenance.confirmed,0);
  assert.equal((await check([event],{...d,rows:[row(0,'ספר ספר ספר','')]})).provenance.confirmed,0);
  assert.equal((await check([event,{...event,id:'e2',action:'clear',created_at:'2026-01-02'}])).provenance.confirmed,0);
  const name={...event,action:'manual_correction',chosen_analysis:{lemma:'ספר',lp_pos:'propernoun'}};
  assert.equal((await check([name])).counts.proper_names_excluded,1);
  const manual={...event,action:'manual_correction',chosen_analysis:{lemma:'ספר',lp_pos:'noun'}};
  const assigned=await check([manual],d,{'ספר#noun':'new'});
  assert.equal(assigned.split.occurrences.markedNew,1);
  assert.equal(assigned.split.unresolved,1);
  assert.equal((await check([manual])).split.unresolved,2);
});
test('the same spelling with different attested vowels cannot inherit the adverb mark',async()=>{
  const row={he:'שם שם שם',he_niqqud:'שֵׁם שָׁם שָׂם'};
  const p=projection({'pid:3193':'known','pid:3194':'new','pid:45':'weak'});
  const keys=['pid:3194','pid:3193','pid:45'];
  const tokens=['noun','adverb','verb'].map((posDicta,i)=>({
    word:'שם',posDicta,lemma:'שם',niqqud:row.he_niqqud.split(' ')[i]
  }));
  for(const [r,details] of [[row,[]],[row,[{tokens}]],[{he:row.he},[{tokens}]],
    [{he:row.he_niqqud},[]],[{he_niqqud:row.he_niqqud},[]]]){
    const result=await L.calculate([r],p,{details});
    assert.deepEqual(result.units[0].map(x=>x.key),keys);
    assert.equal(result.split.distinct_count,3);
    assert.equal(result.split.occurrences.markedKnown,1);
    assert.equal(result.split.occurrences.markedNew,1);
    assert.equal(result.split.occurrences.needsReview,1);
  }
  const inverse=await L.calculate([row],projection({'pid:3193':'new','pid:3194':'known'}));
  assert.deepEqual(inverse.units[0].map(x=>x.state),['markedKnown','markedNew','unmarked']);
});
test('divergent manual marks cannot pick the meaning of a bare closed-class homograph',async()=>{
  const row={he:'שם ספר'};
  const p=projection({'pid:3193':'known','pid:3194':'new','pid:6104':'known'});
  const conflict=await L.calculate([row],p);
  assert.equal(conflict.units[0][0].state,'unresolved');
  assert.equal(conflict.provenance.conflict,1);
  const agree=await L.calculate([row],projection({'pid:3193':'known','pid:3194':'known'}));
  assert.equal(agree.units[0][0].state,'markedKnown');
  const adverb={word:'שם',posDicta:'adverb',lemma:'שם',niqqud:'שָׁם'};
  const repeated=await L.calculate([{he:'שם שם'}],p,{details:[{tokens:[adverb,
    {...adverb,posDicta:'noun',niqqud:'שֵׁם'}]}]});
  assert.deepEqual(repeated.units[0].map(x=>x.state),['markedKnown','markedNew']);
  const ignored=await L.calculate([row],projection({'pid:3193':'ignore','pid:3194':'new'}));
  assert.equal(ignored.units[0][0].state,'ignore');
});
test('a proper name cannot inherit a common meaning and a conflicting reading cannot override a mark',async()=>{
  const noun={word:'שם',posDicta:'noun',lemma:'שם',niqqud:'שֵׁם'};
  const clash=await L.identify({surface:'שם',niqqud:'שָׁם'},noun,new Map());
  assert.equal(clash.miss,'conflict');
  const adverb={word:'שם',posDicta:'adverb',lemma:'שם',niqqud:'שָׁם'};
  assert.equal((await L.identify({surface:'שם',niqqud:'שֵׁם'},adverb,new Map())).miss,'conflict');
  assert.equal((await L.identify({surface:'שֵׁם',niqqud:'שָׁם'},null,new Map())).miss,'conflict');
  const name={word:'שחר',posDicta:'propernoun',lemma:'שחר',niqqud:'שַׁחַר'};
  const guarded=await L.identify({surface:'שחר',niqqud:'שַׁחַר'},name,new Map());
  assert.equal(guarded.miss,'conflict');
  const ordinary=await L.identify({surface:'שחר',niqqud:'שַׁחַר'},{...name,posDicta:'noun'},new Map());
  assert.equal(ordinary.item?.item_key,'pid:4116');
});
test('pronouns keep their function key and an ambiguous verb stays unresolved',async()=>{
  const particle=await L.identify({surface:'את',niqqud:'אֶת'},
    {word:'את',lemma:'את',posDicta:'preposition',niqqud:'אֶת'},new Map());
  assert.equal(particle.item?.item_key,'את#particle');
  const ambiguous=await L.identify({surface:'שבו',niqqud:'שָׁבוּ'},
    {word:'שבו',lemma:'שבי',posDicta:'verb',niqqud:'שָׁבוּ'},new Map());
  assert.equal(ambiguous.miss,'conflict');
  const actualVerb=await L.identify({surface:'עלה',niqqud:'עָלָה'},
    {word:'עלה',lemma:'עלה',posDicta:'verb',niqqud:'עָלָה'},new Map());
  assert.equal(actualVerb.item?.item_key,'pid:26');
  const locative=await L.identify({surface:'במקום',niqqud:'בְּמָקוֹם'},
    {word:'במקום',lemma:'מקום',prefix:'ב',posDicta:'noun',niqqud:'בְּמָקוֹם'},new Map());
  assert.equal(locative.item?.item_key,'pid:3727');
  assert.equal(locative.split,true);
  const escaped=await L.identify({surface:'במקום',niqqud:'בִּמְקוֹם'},
    {word:'במקום',lemma:'במקום',posDicta:'preposition',niqqud:'בִּמְקוֹם'},new Map());
  assert.equal(escaped.item?.item_key,'במקום#particle');
});
test('source and token alignment guards preserve plene spelling and reject wrong row, wrong word and truncated parse',async()=>{
  assert.equal(L.compatible('חרישי','חֵרִשִׁי'),true);
  assert.equal(L.compatible('שלום','סֵפֶר'),false);
  const year={word:'שנה',lemma:'שנה',posDicta:'noun',niqqud:'שָׁנָה'};
  for(const invalid of [{niqqud:{}},{niqqud:'ש'.repeat(151)},{prefix:[]},{lemmas:['שנה',null]}])
    assert.deepEqual(L.contextByOffset([{surface:'שנה'}],[{...year,...invalid}]),[]);
  assert.deepEqual(L.contextByOffset([{surface:'שלום'}],[year]),[]);
  assert.deepEqual(L.contextByOffset([{surface:'שנה'},{surface:'שנה'}],[year]),[]);
  const hit=await L.identify({surface:'שנה',niqqud:''},year,new Map());
  assert.equal(hit.item?.item_key,'pid:4065');assert.equal(hit.context,true);
  const conflict=await L.identify({surface:'שלום',niqqud:'סֵפֶר'},null,new Map());
  assert.equal(conflict.miss,'alignment');
  const ambiguous=await L.identify({surface:'וחיים',niqqud:'וְחַיִּים'},
    {word:'וחיים',lemma:'חי',lemmas:['חי','חיים'],posDicta:'adjective',niqqud:'וְחַיִּים',prefix:'ו'},new Map());
  assert.equal(ambiguous.miss,'ambiguous');
});
test('public parse is checked against kind, edition, work, line order and plain-text digest',async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const dir=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lp-adaptive-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const file=path.join(dir,'corpus-parse/by');fs.mkdirSync(file,{recursive:true});
  const doc=lesson(1),reference={kind:'by',edition:'a'.repeat(64),work:1};
  const rowHash=createHash('sha256').update(doc.rows[0].hebrew_plain).digest('hex').slice(0,16);
  const token=['ספר','ספר',[],'noun','סֵפֶר','',''];
  const body={v:1,model:'dicta-morph-v2',src:{id:'1',kind:'by',edition:reference.edition},rows:[[rowHash,0,[token]]]};
  const run=async value=>{
    fs.writeFileSync(path.join(file,reference.edition+'.json'),require('node:zlib').gzipSync(JSON.stringify(value)));
    return (await S.project(doc,{root:dir,reference,includeContext:true})).details[0].tokens;
  };
  assert.equal((await run(body))[0].lemma,'ספר');
  assert.equal(await run({...body,src:{...body.src,id:'2'}}),undefined);
  assert.equal(await run({...body,src:{...body.src,edition:'b'.repeat(64)}}),undefined);
  assert.equal(await run({...body,rows:[[rowHash,1,[token]]]}),undefined);
  doc.rows[0].hebrew_plain+=' ש';
  assert.equal(await run(body),undefined);
});

test('timed captions use consecutive line intervals only, no guessed speech or completion on partial media',async()=>{
  const input=lesson(5);
  input.source_meta={source:{audio:{durationSec:70,timing:{entries:input.rows.map((r,i)=>({o:i,t:i*6,end:i*6+5}))}}}};
  const options={projection:null,adaptive:{kind:'video',level:'alef',duration:70},privateItem:true,budget:budget()};
  const measured=await analyze(await S.project(input,{start:2}),options);
  assert.equal(measured.workload.portion.from,2);
  assert.equal(measured.workload.portion.start_seconds,6);
  assert.equal(measured.workload.portion.end_seconds,29);
  assert.equal(measured.workload.portion.span,'resume');
  assert.equal(measured.workload.facts.caption_words_per_minute,52);
  assert.ok(!('estimatedMinutes' in measured.workload));
  for(const change of [{blind:true},{end:null},{end:1000},{t:0},{end_o:4}]){
    const copy=structuredClone(input);
    Object.assign(copy.source_meta.source.audio.timing.entries[2],change);
    const bad=await analyze(await S.project(copy),options);
    assert.equal(bad.workload.portion.timing,'unknown');
    assert.equal(bad.workload.portion.start_seconds,undefined);
    assert.equal(bad.workload.facts.caption_words_per_minute,undefined);
  }
  const one=await S.project(input,{start:5});
  assert.equal((await analyze(one,options)).workload.facts.caption_words_per_minute,undefined);
});
test('absolute time never invents a media interval, repeated terms are not new types',()=>{
  const rows=[{he:'אחד שני שני שני'}, {he:'אחד שני שלישי'}];
  const terms=[[hit('1','unmarked'),...Array.from({length:3},()=>hit('2','markedNew'))],
    [hit('1','unmarked'),hit('2','markedNew'),hit('3','needsReview')]];
  const shape=W.structure(rows,[{line:4},{line:5}],terms);
  assert.deepEqual(shape.facts.focus,{distinct_new:1,distinct_review:1,with_support:0,encounters:5,longest_cluster:3});
  const pick=W.dose(shape,{level:'start',kind:'video',duration:900,totalLines:90,budget:budget()});
  assert.equal(pick.portion.span,'resume');
  assert.equal(pick.portion.timing,'unknown');assert.equal(pick.facts.repeated_forms,4);
  assert.ok(pick.aspects.includes('word_cluster'));
});
test('without a numerical estimate, load changes the suggested volume and scaffolding without reversing the modes',()=>{
  const rows=lesson(48).rows.map(r=>({he:r.hebrew_plain}));
  const shape=W.structure(rows,[],null);
  const before=JSON.stringify(shape);
  const history=['easy','hard','fit','hard','easy','easy'].flatMap((effort,i)=>[
    {effort,channel:'reading',mode:'comfort',outcome:'independent',minutes:7,planned_minutes:5},
    {effort:'hard',channel:'reading',mode:'challenge',outcome:'hint',minutes:10,planned_minutes:5}
  ]);
  for(const minutes of [5,10,15,20,30,60,180])for(const level of Core.levels){
    const picks=Core.modes.map(mode=>W.dose(shape,{level,kind:'literature',totalLines:100,budget:budget(mode,minutes,history)}));
    const sizes=picks.map(p=>p.portion.word_limit||p.portion.words);
    assert.ok(sizes[0]<=sizes[1]&&sizes[1]<=sizes[2],JSON.stringify({sizes,level,minutes}));
    assert.deepEqual(picks.map(p=>p.portion.strategy),['guided','staged','independent']);
    assert.ok(picks.every(p=>p.portion.span!=='full'&&p.portion.to<=48&&p.portion.from===1));
    if(level==='start'&&minutes===10)assert.ok(sizes[0]<sizes[1]&&sizes[1]<sizes[2]);
  }
  assert.equal(JSON.stringify(shape),before);
});
test('a sentence longer than one session is flagged as partial rather than silently presented as a complete line',()=>{
  const shape=W.structure([{he:'שנה '.repeat(300)}],[{line:12,timing:{start:20,end:450}}]);
  for(const kind of ['text','video']){
    const p=W.dose(shape,{level:'start',kind,totalLines:12,budget:budget('comfort',5)});
    assert.equal(p.portion.split,true);
    assert.ok(p.portion.word_limit>0&&p.portion.word_limit<300);
    if(kind==='video')assert.ok(p.portion.end_seconds<450);
    else assert.equal(p.portion.end_seconds,undefined);
  }
});
test('confirmed history is channel-specific, hint-assisted success is never a reason to increase the load',()=>{
  const row={mode:'balanced',effort:'easy',outcome:'hint',channel:'listening',minutes:15,planned_minutes:10};
  const rows=[row,row];
  const current=focus=>budget('balanced',10,rows,focus);
  assert.equal(current('listening').fit.target,85);
  assert.equal(current('listening').adjustment.direction,'support');
  assert.equal(current('reading').adjustment.observations,0);
  assert.equal(current('response').adjustment.direction,'steady');
  assert.equal(Core.channel('reading','video'),'listening');
  assert.equal(Core.channel('speaking','video'),'response');
  rows.push(...Array.from({length:2},()=>({...row,channel:'reading',outcome:'independent',minutes:10})));
  assert.equal(current('reading').adjustment.direction,'extend');
  assert.equal(current('reading').fit.target,81);
  rows.push(...Array.from({length:2},()=>({...row,channel:'response',outcome:'practised',effort:'fit'})));
  assert.equal(current('response').adjustment.direction,'shorten');
  assert.equal(current('response').fit.target,85);
  assert.equal(Core.adjustment('comfort',rows,'reading').observations,0);
});
test('reset, undo and previous results preserve skill-specific adaptation with no history edits',async t=>{
  const h=await setup(t);
  await h.create(spec({lessons:[1,2,3].map(i=>({task:'Q',title:'Step '+i,skill:'reading'}))}));
  for(let i=0;i<2;i++)await h.finish(await h.load(),outcome({effort:'easy'}));
  const v=await h.load();
  assert.equal(v.log[0].policy_version,4);assert.equal(v.log[0].channel,'reading');
  assert.equal(v.budget.adjustment.direction,'extend');
  const history=JSON.stringify(v.log);
  await h.plans.command('ua',{action:'reset_adaptation',plan:snapshot(v)});
  const reset=await h.load();
  assert.equal(reset.budget.adjustment.observations,0);
  assert.equal(JSON.stringify(reset.log),history);
  await h.plans.command('ua',{action:'undo',lesson_id:reset.log.at(-1).lesson_id,plan:snapshot(reset)});
  const after=await h.load();assert.equal(after.budget.adjustment.observations,0);assert.equal(after.log.length,1);
});
test('server receipt keeps a bounded portion but never contains raw words, ratings or personal identifiers',async t=>{
  const h=await setup(t);const plan=await h.create();
  const samples=[];
  const api=createRecommendations({graph,publicDirectory:exampleDirectory(lesson(60))});
  const report=await api.select('ua',await h.load(),{mode:'comfort',minutes:10},base,{collect:x=>samples.push(x)});
  assert.equal(report.policy_version,4);
  const item=report.items[0];assert.ok(item.workload.portion.to<48);
  assert.ok(item.word_evidence.distinct.markedKnown>0);
  assert.equal(item.workload.affinity,undefined);
  assert.equal(samples.length,1);
  assert.doesNotMatch(JSON.stringify(samples),/pid:|word_evidence|hebrew_plain|item_key|entry_id|lexical_resolution|ספר/);
  await h.plans.recordSamples('ua',plan,samples);
  const link=new URL(item.link).pathname+new URL(item.link).search;
  await h.plans.command('ua',{action:'checkpoint',plan,lesson_id:'s1',checkpoint:{stage:'practice',minutes:10,mode:'comfort',link},sample_ref:item.sample_ref});
  const saved=await h.load();
  assert.equal(saved.checkpoint.sample.policy_version,4);
  assert.deepEqual(saved.checkpoint.sample.portion,item.workload.portion);
  await h.plans.command('ua',{action:'checkpoint',plan:snapshot(saved),lesson_id:'s1',checkpoint:{stage:'practice',minutes:20,mode:'balanced',link}});
  const edited=await h.load();assert.equal(edited.checkpoint.measurement,'settings_changed');
  assert.equal(edited.checkpoint.sample.portion,undefined);
  assert.equal(edited.checkpoint.sample.edition,saved.checkpoint.sample.edition);
});
test('withdrawn public source cannot silently contribute its old score on confirmation',async t=>{
  const h=await setup(t);const plan=await h.create(),samples=[];
  const api=createRecommendations({graph,publicDirectory:exampleDirectory(lesson(40))});
  const picks=await api.select('ua',await h.load(),{},base,{collect:x=>samples.push(x)});
  let called=false;
  const plans=createLearningPlans({db:h.db,now:h.now,currentPublic:async(id,link)=>{
    called=true;assert.equal(id,bookId);assert.ok(link.includes('corpus_work=1'));return false;
  }});
  await plans.recordSamples('ua',plan,samples);
  const result=outcome({link:new URL(picks.items[0].link).pathname+new URL(picks.items[0].link).search});
  await plans.command('ua',{action:'finish',plan,lesson_id:'s1',result,sample_ref:picks.items[0].sample_ref});
  assert.equal(called,true);
  const r=(await h.load()).log[0];assert.equal(r.measurement,'changed_source');assert.equal(r.sample,undefined);
});
test('a timing or occurrence correction invalidates the new digest, a private note or reading position never does',()=>{
  const obj={texts:[lesson(3)]},t=obj.texts[0],digest=()=>textEdition(obj,{},true);
  t.source_meta={source:{audio:{timing:{entries:[{o:0,t:1,end:3}]}}}};
  const old=digest();
  t.progress={last_row_idx:1};t.rows[0].note='private';assert.equal(old,digest());
  t.source_meta.source.audio.timing.entries[0].end=4;
  const changed=digest();assert.notEqual(old,changed);
  obj.notes_advanced={lexical_resolution_events:[{id:'ev',occurrence_id:'a',action:'clear'}]};
  const after=digest();assert.notEqual(changed,after);
  obj.notes_advanced.lexical_resolution_events[0].note='personal';assert.equal(digest(),after);
});
test('personal MCP ranking uses permitted evidence internally, never returns counts, raw tokens, marks or clocks',async t=>{
  const h=await setup(t);await h.create();
  const raw={title:'Authorised',kind:'video',internalKey:'private-a',stamp:'private-v',duration_seconds:55};
  const personal={items:[raw],inspect:async()=>S.project(lesson(15)),live:async()=>true,check:async()=>true};
  let grant='aaa',allowed={plan:true,words:true,progress:true,selection:true,catalog:true},reads=0;
  const studyProfile={active:async()=>({allowed,revision:grant}),forPlan:async()=>personal};
  const api=createRecommendations({studyProfile,graph:{...graph,getPlanPractice:async()=>{
    reads++;return {practice:new Map([['pid:6104',{reverse:true}]])};
  }}});
  const plan=await h.load();
  const r=await api.select('ua',plan,{sources:'personal'},base,{connection:'a'});
  assert.equal(reads,1);
  assert.equal(r.items[0].workload.portion.strategy,'staged');
  assert.doesNotMatch(JSON.stringify(r),/word_evidence|assessed_tokens|private-[av]|start_seconds|pid:|ספר|markedKnown|delayed|affinity|partial":/);
  const rival=createRecommendations({publicDirectory:exampleDirectory(lesson(5)),studyProfile,graph:{getCoverageProjection:async()=>{throw Error('forbidden')}}});
  allowed={plan:true,words:false,progress:true};
  const closed=await rival.select('ua',plan,{},base,{connection:'a'});
  assert.ok(closed.warnings.includes('profile_disabled'));assert.equal(closed.items[0].word_evidence,undefined);
  assert.doesNotMatch(JSON.stringify(closed),/pid:|grade|item_key/);
  allowed={plan:true,words:true,progress:true};personal.live=async()=>{grant='changed';return true;};
  await assert.rejects(api.select('ua',plan,{sources:'personal'},base,{connection:'a'}),{code:'PLAN_ACCESS_CHANGED'});
});

test('real SQLite fold reads only this account, respects an out-of-window annulment and changes no row',async t=>{
  const fs=require('node:fs'),path=require('node:path');
  const sqlite=require('../db/sqlite'),graph=require('../db/learnerGraphRepo');
  const {dbRun,dbAll}=require('../db/newsRepo');
  const root=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'lp-practice-test-'));
  t.after(async()=>{await sqlite.closeDb();fs.rmSync(root,{recursive:true,force:true});});
  await sqlite.initDb(path.join(root,'app.db'));
  const db=sqlite.getDb();
  await sqlite._exec(db,"CREATE TABLE users(id TEXT PRIMARY KEY);INSERT INTO users VALUES('qa-adaptive-1'),('qa-adaptive-2');");
  for(const name of ['021_cloud_event_log','022_srs_projections','025_channel_stats'])
    await sqlite._exec(db,fs.readFileSync(path.resolve(__dirname,'../migrations/'+name+'.sql'),'utf8'));
  const record=async(uid,id,item,age,kind='review',meta={evidence_scope:'unsupported_production'})=>{
    await dbRun(db,'INSERT INTO review_log(user_id,id,item_key,kind,reviewed_at,grade,source,channel,meta_json) VALUES(?,?,?,?,?,?,?,?,?)',
      [uid,id,item,kind,new Date(at-day*age).toISOString(),kind==='review'?4:null,'fixture','dictate:typed',JSON.stringify(meta)]);
  };
  for(const uid of ['qa-adaptive-1','qa-adaptive-2']){
    await record(uid,'early','pid:456',8);await record(uid,'later','pid:456',2);
    await record(uid,'f','ft1:456:fake',3);await record(uid,'m','pid:456',1,'mark',{status:'known'});
  }
  await record('qa-adaptive-1','undo','pid:456',150,'annul',{annul_of:'later'});
  await record('qa-adaptive-1','new','pid:457',4,'mark',{status:'new'});
  const snapshot=()=>dbAll(db,'SELECT * FROM review_log ORDER BY user_id,id');
  const original=await snapshot();
  const first=await graph.getPlanPractice('qa-adaptive-1',{nowMs:at});
  const second=await graph.getPlanPractice('qa-adaptive-2',{nowMs:at});
  assert.equal(first.practice.size,1);assert.equal(second.practice.size,1);
  assert.deepEqual(first.practice.get('pid:456'),{});
  assert.deepEqual(second.practice.get('pid:456'),{dictate:true});
  const facts=require('../assistant/planEvidence').createEvidence({db,graph,now:()=>at,display:async()=>null});
  const summary=await facts.review('qa-adaptive-2');
  assert.equal(summary.profile.activity.practice.delayed,1);
  assert.equal(summary.profile.activity.distinct.markedNew,0);
  assert.doesNotMatch(JSON.stringify(summary),/pid:|qa-adaptive|ft1:|meta_json/);
  assert.deepEqual(await snapshot(),original);
});
test('personal signal categories cannot be reconstructed from a partial grant or an expired one',async t=>{
  const h=await setup(t);await h.create();
  let calls=0,revoked=false;
  const profile={active:async()=>revoked?null:{revision:'test',allowed:{plan:true,words:true,progress:false}}};
  const blocked=createRecommendations({publicDirectory:exampleDirectory(lesson(4)),studyProfile:profile,
    graph:{getPlanPractice:async()=>{calls++;},getCoverageProjection:async()=>{calls++;}}});
  const plan=await h.load();
  const p=await blocked.select('ua',plan,{},base,{connection:'a'});
  assert.equal(calls,0);assert.ok(p.items[0].workload);
  assert.equal(p.items[0].word_evidence,undefined);assert.equal(p.items[0].workload.facts.focus,undefined);
  const inFlight=createRecommendations({studyProfile:profile,graph,publicDirectory:exampleDirectory(lesson(4),
    {currentPlanItems:async()=>{revoked=true;return new Set([bookId]);}})});
  await assert.rejects(inFlight.select('ua',plan,{},base,{connection:'a'}),{code:'PLAN_ACCESS_CHANGED'});
});
test('paired policy switch keeps a stable identity and preserves target, clock and approved steps',async t=>{
  const h=await setup(t);await h.create(spec({goal:'Проверка',topics:[]}));
  const p=await h.load(),before=JSON.stringify(p);
  const raw={material_id:bookId,kind:'literature',title:'Для проверки',fragment_available:true,url};
  const directory=exampleDirectory(lesson(42),{planCandidates:async()=>({items:[raw],unavailable:[],inspect:()=>S.project(lesson(42))})});
  const opts={graph,publicDirectory:directory},args={kind:'literature',minutes:10,mode:'challenge'};
  const old=await createRecommendations({...opts,adaptive:false}).select('ua',p,args,base);
  const fresh=await createRecommendations({...opts,adaptive:true}).select('ua',p,args,base);
  assert.equal(old.items[0].id,fresh.items[0].id);
  assert.equal(fresh.policy_version,4);assert.equal(old.policy_version,3);
  assert.equal(old.items[0].workload,undefined);assert.ok(fresh.items[0].workload);
  assert.ok(fresh.items[0].topic.hits.includes('проверки'));
  assert.equal(JSON.stringify(p),before);
  assert.equal(JSON.stringify(await h.load()),before);
});
test('the recommendation starts at a saved checkpoint for the selected edition, and not on a different edition',async t=>{
  const h=await setup(t);await h.create();
  const p=await h.load();
  const link='/library.html?open=assistant%3Aao_'+'a'.repeat(24);
  p.checkpoint={line:12,link};
  const source=lesson(75);const raw={title:'Private',kind:'text',internalKey:'private',stamp:'1',last_line:5,url:base+link};
  const profile={forPlan:async()=>({selection:true,items:[raw],inspect:async(_,o)=>S.project(source,o),live:async()=>true,check:async()=>true})};
  const api=createRecommendations({studyProfile:profile,graph});
  const pick=async()=> (await api.select('ua',p,{sources:'personal'},base)).items[0];
  assert.equal((await pick()).workload.portion.from,12);
  p.checkpoint.link='/library.html?open=assistant%3Aao_'+'b'.repeat(24);
  assert.equal((await pick()).workload.portion.from,5);
});

test('later ratings compare only with an earlier saved recommendation for this learner, mode and practice type',()=>{
  const record={at:new Date(at).toISOString(),channel:'reading',effort:'fit',minutes:10,
    policy_version:4,mode:'balanced',sample:{at:at-10000,portion:{from:1,to:7},minutes:10,
      channel:'reading',adjustment:'support',mode:'balanced',policy_version:4}};
  const previous=JSON.stringify(record);
  const history=[record,{...record,minutes:20,effort:'unrated'},{...record,minutes:7,effort:'hard'},
    {...record,channel:'response'},{...record,measurement:'changed_source'},
    {...record,sample:{...record.sample,at:at+1}},{...record,sample:null},{...record,mode:'challenge'}];
  assert.deepEqual(Core.followThrough('balanced',history,'reading'),{count:3,rated:2,fit:1,within:2,adjusted:3});
  assert.equal(Core.followThrough('comfort',history,'reading'),null);
  assert.equal(Core.followThrough('balanced',history,'response'),null);
  assert.equal(JSON.stringify(record),previous);
  assert.equal(Core.followThrough('balanced',Array(12).fill(record),'reading').count,6);
});
test('practice after a gap and hinted attempts cannot rewrite marks or report an unsupported speaking grade',()=>{
  const words=[{he:'אחד עוד'}],details=[{line:2}];
  const a=hit('a','learning',{assisted:true});
  const without=W.structure(words,details,[[a,hit('b','unmarked')]]);
  const withDelay=W.structure(words,details,[[{...a,delayed:true},hit('b','unmarked')]]);
  assert.equal(without.facts.focus.with_support,1);
  assert.equal(withDelay.facts.focus.with_support,0);
  assert.equal(a.state,'learning');assert.equal(a.delayed,undefined);
  assert.equal(withDelay.facts.focus.distinct_new,0);
});
test('uncertainty and new evidence remain distinguishable even while switching between modes',async t=>{
  const h=await setup(t);await h.create();
  const p=await h.load(),unchanged=JSON.stringify(p);
  const book=lesson(70);
  book.rows.forEach(r=>{r.hebrew_plain='ספר ספר ספר ספר ספר';r.hebrew_niqqud='';});
  const api=createRecommendations({graph,publicDirectory:exampleDirectory(book)});
  const doses=[];
  for(const mode of Core.modes){
    const r=await api.select('ua',p,{mode,minutes:10},base);
    const item=r.items[0];assert.ok(item.partial);
    assert.equal(item.partial.matched,0);assert.equal(item.partial.unresolved,item.sample_tokens);
    assert.equal(item.familiar_min_pct,undefined);assert.equal(item.marked_new,0);
    doses.push(item.workload.portion.words);
  }
  assert.ok(doses[0]<doses[1]&&doses[1]<doses[2]);
  assert.equal(JSON.stringify(p),unchanged);
});

test('chosen portion counts only distinct new keys in range, even with repeated words beyond the boundary',()=>{
  const rows=Array.from({length:20},()=>({he:'אחד אחד שני'}));
  const terms=rows.map((_,i)=>[hit('a','markedNew'),hit('a','markedNew'),hit(i===19?'b':'c',i===19?'markedNew':'unmarked')]);
  const sample=W.structure(rows,[],terms),b=budget('comfort',5);
  const d=W.dose(sample,{kind:'text',level:'start',budget:b,totalLines:20});
  assert.ok(d.portion.to<20);
  assert.equal(d.facts.focus.distinct_new,2);
  assert.equal(d.portion_focus.marked_new,1);
  assert.equal(d.portion_focus.new_occurrences,d.portion.to*2);
  assert.ok(d.portion.read_minutes<=b.practice);
});
test('a missing morphology backend keeps a structural suggestion without an estimate or vocabulary leak',async t=>{
  const h=await setup(t);await h.create();
  const api=createRecommendations({graph,publicDirectory:exampleDirectory(lesson(40)),calculate:async()=>{throw Error('fixture unavailable')}});
  const r=await api.select('ua',await h.load(),{mode:'comfort'},base);
  const item=r.items[0];
  assert.equal(item.word_evidence,undefined);assert.equal(item.familiar_min_pct,undefined);
  assert.ok(r.warnings.includes('partial_analysis'));
  assert.equal(item.workload.portion.strategy,'guided');
  assert.equal(item.workload.portion_focus,undefined);
  assert.ok(item.reasons.includes('no_estimate'));
});

test('one frequent word is not enough for a percentage, even if it covers most of the sample',async()=>{
  const input={rows:[{he:'ספר ספר ספר ספר ספר ספר שנה בית',he_niqqud:'סֵפֶר סֵפֶר סֵפֶר סֵפֶר סֵפֶר סֵפֶר שָׁנָה בַּיִת'}],total:1};
  const partial=await analyze(input,{projection:projection({'pid:6104':'known'}),privateItem:true});
  assert.equal(partial.familiar_min_pct,undefined);assert.equal(partial.sparse_profile,true);
  // שָׁנָה can be a verb as well as "year". Even with marks on both
  // alternatives it is not safe to resolve it without the missing context.
  const ambiguous=await analyze(input,{projection:projection({'pid:6104':'known','pid:4065':'new','pid:2263':'new','pid:4444':'known'}),privateItem:true});
  assert.equal(ambiguous.partial.unresolved,1);
  assert.equal(ambiguous.familiar_min_pct,undefined);
  const clear={rows:[{he:'ספר ספר ספר ספר ספר ספר מים בית',he_niqqud:'סֵפֶר סֵפֶר סֵפֶר סֵפֶר סֵפֶר סֵפֶר מַיִם בַּיִת'}],total:1};
  const repeated=await analyze(clear,{projection:projection({'pid:6104':'known'}),privateItem:true});
  assert.equal(repeated.sparse_profile,true);
  assert.equal(repeated.familiar_min_pct,undefined);
  const sufficient=await analyze(clear,{projection:projection({'pid:6104':'known','pid:4270':'new','pid:4444':'known'}),privateItem:true});
  assert.equal(sufficient.familiar_min_pct,87);
});

test('a very short public sample cannot disclose word-level marks via the chat response',async t=>{
  const h=await setup(t);await h.create();
  const source=lesson(1);source.rows=[row(0,'ספר','סֵפֶר')];
  const permission={allowed:{plan:true,words:true,progress:true},revision:'r'};
  const api=createRecommendations({graph,publicDirectory:exampleDirectory(source),
    studyProfile:{active:async()=>permission}});
  const item=(await api.select('ua',await h.load(),{},base,{connection:'a'})).items[0];
  assert.equal(item.too_short,true);assert.equal(item.word_evidence,undefined);
  assert.equal(item.partial,undefined);assert.equal(item.resolution,undefined);
  assert.equal(item.workload.portion_focus,undefined);assert.equal(item.workload.facts.focus,undefined);
  assert.equal(item.familiar_min_pct,undefined);assert.equal(item.vocabulary,undefined);
});
