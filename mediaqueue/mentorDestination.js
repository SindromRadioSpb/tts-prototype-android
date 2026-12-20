'use strict';
// IDs are allocated once per proposal. Only the approved publication can create
// the category and collection, including when the second clip finishes first.
const { randomBytes } = require('node:crypto');
const C = require('../public/js/mediatheque-core');
const { INBOX_IDS } = require('../public/js/mediatheque-placement');
const { MediaQueueError } = require('./mediaQueueRepo');
const reject = (code = 'COLLECTION') => { throw new MediaQueueError('MENTOR_' + code, 409); };
const id = () => 'm_' + randomBytes(16).toString('hex');
const normalized = s => C.normalize(s).replace(/\s+/g,' ');
const title = s => {
  if (typeof s !== 'string' || !s.trim() || s.trim().length > 120 || /[\x00-\x1f]/.test(s)) reject('NAME');
  return s.trim().normalize('NFC');
};

function choices(s) {
  if (!s) return {categories:[], collections:[]};
  const categories=s.categories.filter(c=>!INBOX_IDS.includes(c.id)).map(c=>{
    const trail=C.categoryPath(s,c.id);
    return {id:c.id,title:c.title,parentId:c.parentId||null,path:trail.map(x=>x.title).join(' / '),depth:trail.length};
  });
  const paths=new Map(categories.map(c=>[c.id,c.path]));
  const collections=s.collections.map(c=>({id:c.id,title:c.title,categoryId:c.categoryId||null,category:paths.get(c.categoryId)||''}));
  return {categories,collections};
}

function validate(dest, options) {
  const {collections,create,createCategory:category,categoryTarget}=dest;
  const byId=new Map(options.categories.map(c=>[c.id,c]));
  const ids=new Set(options.collections.map(c=>c.id));
  if(collections.length>12 || collections.some(k=>!ids.has(k))) reject();
  if(category) {
    const parent=byId.get(category.parentId);
    if(category.parentId && (!parent || parent.depth>=C.LIMITS.depth)) reject('CATEGORY');
    if(!byId.has(category.id) && options.categories.some(c=>c.parentId===category.parentId &&
        normalized(c.title)===normalized(category.title))) reject('CATEGORY_EXISTS');
  }
  for(const target of [categoryTarget,create?.categoryId]) {
    if(target && category?.id!==target && !byId.has(target)) reject('CATEGORY');
  }
  if(create && !ids.has(create.id) && options.collections.some(c=>c.categoryId===create.categoryId &&
      normalized(c.title)===normalized(create.title))) reject('COLLECTION_EXISTS');
}

function destination(q, options, isPublic) {
  const none={collections:[],create:null,createCategory:null,categoryTarget:null};
  if(!isPublic) return none;
  if(q.collections!=null && !Array.isArray(q.collections))reject();
  const collections=[...new Set(q.collections||[])];
  const createCategory=q.new_category ? {id:id(),title:title(q.new_category),parentId:q.parent_category_id||null} : null;
  if(createCategory && q.category_id)reject('CATEGORY');
  const categoryId=createCategory?.id || q.category_id || null;
  const create=q.new_collection ? {id:id(),title:title(q.new_collection),categoryId} : null;
  const categoryTarget=!create && (!collections.length || createCategory) ? categoryId : null;
  const result={collections,create,createCategory,categoryTarget};
  validate(result,options);
  return result;
}

const permanent = cfg => !!(cfg && (cfg.collections?.length || cfg.create || cfg.categoryTarget));
module.exports={choices,validate,destination,permanent};
