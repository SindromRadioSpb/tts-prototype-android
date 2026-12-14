'use strict';

// Private atlas input. The learner, not this payload, selects the account.
// Images are opaque private upload references: this module never reads a URL.
const { createHash } = require('node:crypto');
const { words, stripNiqqud } = require('../public/js/reader-morph');
const SCHEMA = 'linguistpro.personal-atlas.v1';
const {SCHEMA_V2,PACKAGE_MAX,checkCoverage}=require('./personalAtlasCoverage');
const MAX_BYTES = 450000;
const LIMITS = Object.freeze({sections:24,pages:90,blocks:48,cells:150});
const id = /^[a-z][a-z0-9-]{0,63}$/;
const assetId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const hash = /^[a-f0-9]{64}$/;
const variants = new Set(['heading','paragraph','definition','example_step']);
const unsafe = /[<>\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/u;
const plain = (x, m) => typeof x === 'string' && !!x.trim() && x.length<=m && !unsafe.test(x);
const obj = x => !!x && Object.getPrototypeOf(x) === Object.prototype;
const shape = (x, required, optional=[]) => obj(x) && required.every(k=>Object.hasOwn(x,k)) &&
  Object.keys(x).every(k=>required.includes(k)||optional.includes(k));
const list = (x,m) => Array.isArray(x) && x.length<=m;
const validId = x=>typeof x==='string'&&id.test(x);
const validAsset = x=>typeof x==='string'&&assetId.test(x);
const validHash = x=>typeof x==='string'&&hash.test(x);
const bi = (x,m=2000)=>shape(x,['he','ru'])&&plain(x.he,m)&&plain(x.ru,m);
const labels = new Set(['source','study']);
const integer = (x,min,max)=>Number.isInteger(x)&&x>=min&&x<=max;

function canonical(x) {
  if (Array.isArray(x)) return '['+x.map(canonical).join(',')+']';
  if (obj(x)) return '{'+Object.keys(x).sort().map(k=>JSON.stringify(k)+':'+canonical(x[k])).join(',')+'}';
  return JSON.stringify(x);
}
function atlasPreflight(input) {
  const errors=[];
  const err=(path,code)=>{if(errors.length<100)errors.push({path,code});};
  const bytes=Buffer.byteLength(JSON.stringify(input) ?? '');
  const fail = (path,code)=>({ok:false,error:'ATLAS_INVALID',errors:[{path,code}]});
  const v2=input?.schema===SCHEMA_V2;
  if(bytes>(v2?PACKAGE_MAX:MAX_BYTES))return fail('$','TOO_LARGE');
  if (!shape(input,['schema','title','source','sections',...(v2?['coverage']:[])],['terms'])||(!v2&&input.schema!==SCHEMA))
    return fail('$','UNSUPPORTED_SCHEMA');
  if(!bi(input.title,200))err('title','BILINGUAL_REQUIRED');
  const s=input.source;
  if(!shape(s,['title','sha256','kind'],['author','year',...(v2?['pages_total']:[])])||!plain(s.title,220)||!validHash(s.sha256)||
    !['user_document','authored'].includes(s.kind)||(s.author!==undefined&&!plain(s.author,200))||
    (s.year!==undefined&&!integer(s.year,1000,2100)))err('source','SOURCE_PROVENANCE_REQUIRED');
  if(!list(input.sections,LIMITS.sections)||!input.sections.length)return fail('sections','SECTIONS_REQUIRED');
  const sectionIds=new Set(), pageIds=new Set(), blocks=new Map(), assets=new Set();
  let pages=0, rows=0, tokens=0, previous=0;
  input.sections.forEach((sec,i)=>{
    const p='sections.'+i;
    if(!shape(sec,['id','title','pages'])||!validId(sec.id)||!bi(sec.title,200)||!list(sec.pages,LIMITS.pages)||!sec.pages.length){err(p,'SECTION_INVALID');return;}
    if(sectionIds.has(sec.id))err(p+'.id','DUPLICATE');sectionIds.add(sec.id);
    sec.pages.forEach((pg,j)=>{
      const q=p+'.pages.'+j;
      if(!shape(pg,['number','image_ref','blocks'],['printed','reference','title'])||!integer(pg.number,1,10000)||
          !validAsset(pg.image_ref)||(pg.printed!==undefined&&!plain(pg.printed,20))||
          (pg.reference!==undefined&&typeof pg.reference!=='boolean')||(pg.title!==undefined&&!bi(pg.title,200))||
          !list(pg.blocks,LIMITS.blocks)||(!pg.reference&&!pg.blocks.length)){err(q,'PAGE_INVALID');return;}
      assets.add(pg.image_ref);pages++;
      if(pageIds.has(pg.number)||pg.number<=previous)err(q+'.number','PAGE_ORDER');
      previous=pg.number;pageIds.add(pg.number);
      pg.blocks.forEach((b,k)=>{
        const x=q+'.blocks.'+k;
        if(!obj(b)||!validId(b.id)||!labels.has(b.origin)){err(x,'BLOCK_INVALID');return;}
        if(blocks.has(b.id))err(x+'.id','DUPLICATE');blocks.set(b.id,pg.number);
        if(b.type==='text'){
          if(!shape(b,['type','id','origin','kind','he','he_niqqud','ru','translit','translit_ru','glosses','mwe'])||
              !variants.has(b.kind)||!plain(b.he,2200)||!plain(b.he_niqqud,2300)||!plain(b.ru,3500)||
              !plain(b.translit,2600)||!plain(b.translit_ru,2600)){err(x,'TEXT_INVALID');return;}
          if(stripNiqqud(b.he_niqqud.normalize('NFC'))!==stripNiqqud(b.he.normalize('NFC')))err(x+'.he_niqqud','SOURCE_MISMATCH');
          const n=words(b.he_niqqud).length;
          if(!n||!list(b.glosses,340)||b.glosses.length!==n||
            !b.glosses.every(g=>plain(g,120)&&!/[א-ת]/u.test(g)))err(x+'.glosses','CONTEXT_INCOMPLETE');
          if(!list(b.mwe,100)||!b.mwe.every(m=>shape(m,['from','to','gloss'])&&integer(m.from,0,n-1)&&integer(m.to,m.from+1,n-1)&&plain(m.gloss,120)&&!/[א-ת]/u.test(m.gloss)))err(x+'.mwe','EXPRESSION_INVALID');
          rows++;tokens+=n;
        } else if(b.type==='figure'){
          if(!shape(b,['type','id','origin','image_ref','caption'],v2?['placement','following_ref','regions']:[])||!validAsset(b.image_ref)||!bi(b.caption))err(x,'FIGURE_INVALID');
          else assets.add(b.image_ref);
        } else if(b.type==='table'){
          const h=b.head;
          if(!shape(b,['type','id','origin','caption','head','rows'],v2?['summary','profiles']:[])||!bi(b.caption)||!list(h,12)||
             !h.length||!h.every(v=>bi(v,300))||!list(b.rows,40)||!b.rows.length||b.rows.length*h.length>(v2?480:LIMITS.cells)||
             !b.rows.every(r=>Array.isArray(r)&&r.length===h.length&&r.every(c=>bi(c,300))))err(x,'TABLE_INVALID');
        } else if(b.type==='formula'){
          // Text math is deliberate; renderer must escape it; authored HTML/MathML is not an upload contract.
          if(!shape(b,['type','id','origin','expression','note'],['variables'])||!plain(b.expression,350)||!bi(b.note)||
             (b.variables!==undefined&&(!list(b.variables,20)||!b.variables.every(v=>shape(v,['symbol','label','unit'])&&plain(v.symbol,24)&&bi(v.label,200)&&plain(v.unit,60)))))err(x,'FORMULA_INVALID');
        } else if(b.type==='exercise'){
          if(!shape(b,['type','id','origin','prompt','solution'])||!bi(b.prompt)||!list(b.solution,12)||
              !b.solution.length||!b.solution.every(v=>bi(v)))err(x,'EXERCISE_INVALID');
        } else err(x+'.type','BLOCK_TYPE_INVALID');
      });
    });
  });
  if(pages>LIMITS.pages)err('sections','PAGE_LIMIT');
  if(!rows)err('sections','NO_LEARNING_ROWS');
  const terms=input.terms===undefined?[]:input.terms;
  const termIds=new Set();
  if(!list(terms,500))err('terms','TERM_LIMIT');
  else terms.forEach((t,i)=>{
    const p='terms.'+i;
    if(!shape(t,['id','label','hits'])||!validId(t.id)||!bi(t.label,400)||!list(t.hits,80)||!t.hits.length||
        !t.hits.every(k=>validId(k)&&blocks.has(k))||new Set(t.hits).size!==t.hits.length){err(p,'TERM_INVALID');return;}
    if(termIds.has(t.id))err(p+'.id','DUPLICATE');
    termIds.add(t.id);
  });
  const coverage=v2?checkCoverage(input,{err,plain,bi,validId,validAsset,assets}):null;
  if(assets.size>(v2?240:100))err('sections','ATLAS_IMAGE_COUNT');
  if(errors.length)return {ok:false,error:'ATLAS_INVALID',errors};
  return {ok:true,sha256:createHash('sha256').update(canonical(input)).digest('hex'),
    counts:{sections:sectionIds.size,pages,blocks:blocks.size,learning_rows:rows,tokens,terms:termIds.size,...(coverage||{})},
    asset_refs:[...assets]};
}
module.exports={SCHEMA,SCHEMA_V2,MAX_BYTES,LIMITS,atlasPreflight};
