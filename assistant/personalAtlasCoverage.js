'use strict';

// v2 is opt-in. This verifies the inventory against the payload, not the
// correctness of text seen in a PDF nor the author's permission to use it.
const SCHEMA_V2='linguistpro.personal-atlas.v2';
const PACKAGE_MAX=2_000_000;
const PART_MAX=400_000;
const MAX_SOURCE_LEAVES=300;
const box=x=>Array.isArray(x)&&x.length===4&&x.every(n=>Number.isInteger(n)&&0<=n&&n<=10000)&&x[0]<x[2]&&x[1]<x[3];
const pos=(x,a,b)=>Number.isInteger(x)&&a<=x&&x<=b;
const kinds=new Set(['text','figure','table','formula','exercise']);
const omit=new Set(['handwritten','unreadable','outside_scope','intentionally_omitted']);
const object=(x,req,opt=[])=>!!x&&Object.getPrototypeOf(x)===Object.prototype&&req.every(k=>Object.hasOwn(x,k))&&Object.keys(x).every(k=>req.includes(k)||opt.includes(k));
function checkCoverage(input, {err,plain,bi,validId,validAsset,assets}) {
  const leafCount=input.source?.pages_total;
  if(!pos(leafCount,1,MAX_SOURCE_LEAVES)){err('source.pages_total','SOURCE_LEAF_COUNT_REQUIRED');return null;}
  const ledger=input.coverage;
  if(!Array.isArray(ledger)||ledger.length!==leafCount){err('coverage','COVERAGE_INCOMPLETE');return null;}
  const pages=new Map(), objectIds=new Set();
  const counts={source_leaves:leafCount,translated_pages:0,reference_pages:0,omitted_pages:0,source_objects:0};
  for(const [i,entry] of ledger.entries()){
    const at='coverage.'+i;
    if(!object(entry,['number','status','objects'],['reason','note'])||entry.number!==i+1||
        !['translated','reference','omitted'].includes(entry.status)||
        !Array.isArray(entry.objects)||entry.objects.length>48||
        (entry.note!==undefined&&!plain(entry.note,240))){
      err(at,'COVERAGE_ENTRY_INVALID');continue;
    }
    if(entry.status==='omitted'){
      counts.omitted_pages++;
      if(!omit.has(entry.reason)||entry.objects.length)err(at,'OMISSION_REASON_REQUIRED');
    } else {
      counts[entry.status+'_pages']++;
      if(entry.reason!==undefined||entry.status==='reference'&&entry.objects.length)err(at,'COVERAGE_ENTRY_INVALID');
    }
    const expected=new Map();
    for(const [j,x] of entry.objects.entries()){
      if(!object(x,['id','type','bbox'])||!validId(x.id)||!kinds.has(x.type)||!box(x.bbox)||objectIds.has(x.id)){
        err(at+'.objects.'+j,'SOURCE_OBJECT_INVALID');continue;
      }
      objectIds.add(x.id);
      expected.set(x.id,x);
      counts.source_objects++;
    }
    pages.set(entry.number,{entry,expected,matched:new Set(),hasSource:false});
  }
  const blockPage=new Map(), links=[];
  for(const [i,s] of input.sections.entries())for(const [j,p] of (Array.isArray(s?.pages)?s.pages:[]).entries()){
    const at=`sections.${i}.pages.${j}`;
    const rec=pages.get(p?.number);
    if(!rec||rec.entry.status==='omitted'||!!p.reference!==(rec.entry.status==='reference')){
      err(at,'PAGE_OUTSIDE_LEDGER');continue;
    }
    rec.delivered=true;
    for(const [k,b] of (Array.isArray(p?.blocks)?p.blocks:[]).entries()){
      const where=`${at}.blocks.${k}`;
      if(!b||typeof b!=='object')continue;
      blockPage.set(b.id,p.number);
      if(b.origin==='source'){
        const x=rec.expected.get(b.id);
        if(!x||x.type!==b.type){err(where+'.id','SOURCE_OBJECT_NOT_IN_LEDGER');}
        else{rec.matched.add(b.id);rec.hasSource=true;}
      }
      if(b.type==='figure'){
        if(b.placement!==undefined&&b.placement!=='reference')err(where+'.placement','FIGURE_PLACEMENT_INVALID');
        if(b.placement==='reference'){
          if(!validId(b.following_ref))err(where+'.following_ref','FIGURE_REFERENCE_REQUIRES_NATIVE_BLOCK');
          else links.push({where,from:b.id,target:b.following_ref,page:p.number,native:true,order:p.blocks});
        }else if(b.following_ref!==undefined)err(where+'.following_ref','FIGURE_PLACEMENT_INVALID');
        if(b.regions!==undefined){
          if(!Array.isArray(b.regions)||b.regions.length>40){err(where+'.regions','FIGURE_REGIONS_INVALID');continue;}
          const keys=new Set();
          for(const [z,g] of b.regions.entries()){
            if(!object(g,['id','bbox','label'],['targets'])||!validId(g.id)||keys.has(g.id)||!box(g.bbox)||!bi(g.label,240)||
                (g.targets!==undefined&&(!Array.isArray(g.targets)||g.targets.length>6||!g.targets.every(validId)||new Set(g.targets).size!==g.targets.length))){
              err(where+'.regions.'+z,'FIGURE_REGION_INVALID');continue;
            }
            keys.add(g.id);
            for(const target of g.targets||[])links.push({where:where+'.regions.'+z,from:b.id,target,page:p.number});
          }
        }
      }
      if(b.type==='table'){
        if(b.summary!==undefined&&(!object(b.summary,['head','rows'])||!Array.isArray(b.summary.head)||!pos(b.summary.head.length,1,4)||
          !b.summary.head.every(c=>bi(c,300))||!Array.isArray(b.summary.rows)||!pos(b.summary.rows.length,1,40)||
          !b.summary.rows.every(row=>Array.isArray(row)&&row.length===b.summary.head.length&&row.every(c=>bi(c,300)))))
          err(where+'.summary','TABLE_SUMMARY_INVALID');
        if(b.profiles!==undefined){
          if(!Array.isArray(b.profiles)||b.profiles.length>40||!Array.isArray(b.rows)||!Array.isArray(b.head)||b.head.length>11){
            err(where+'.profiles','TABLE_PROFILES_INVALID');continue;
          }
          const used=new Set();
          for(const [z,g] of b.profiles.entries()){
            if(!object(g,['row','image_ref','alt'])||!pos(g.row,0,b.rows.length-1)||used.has(g.row)||!validAsset(g.image_ref)||!bi(g.alt,160)){
              err(where+'.profiles.'+z,'TABLE_PROFILE_INVALID');continue;
            }
            used.add(g.row);assets.add(g.image_ref);
          }
        }
      }
    }
  }
  for(const {entry,expected,matched,hasSource,delivered} of pages.values()){
    const at='coverage.'+(entry.number-1);
    if(entry.status!=='omitted'&&!delivered)err(at,'SOURCE_PAGE_NOT_DELIVERED');
    if(entry.status==='translated'&&!hasSource)err(at,'NATIVE_TRANSLATION_REQUIRED');
    for(const k of expected.keys())if(!matched.has(k))err(at+'.objects','DECLARED_SOURCE_OBJECT_MISSING');
  }
  for(const r of links){
    if(r.target===r.from||blockPage.get(r.target)!==r.page){err(r.where,'FIGURE_TARGET_NOT_FOUND');continue;}
    if(r.native){
      const i=r.order.findIndex(b=>b?.id===r.target), f=r.order.findIndex(b=>b?.id===r.from);
      if(i>=f||!['table','text','formula'].includes(r.order[i]?.type))err(r.where,'NATIVE_BLOCK_MUST_PRECEDE_SCAN');
    }
  }
  return counts;
}
module.exports={SCHEMA_V2,PACKAGE_MAX,PART_MAX,checkCoverage};
