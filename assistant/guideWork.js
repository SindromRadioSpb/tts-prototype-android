'use strict';
const crypto = require('node:crypto');
const { withTxnLock } = require('../db/txnLock');
const { chapterFrom } = require('./studyChapter');
const limits = { goal:500, explanation:4000, example:3000 };
const err = error => ({ok:false, error});
const digest = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
const keyPattern = /^assistant:ao_[0-9a-f]{24}$/;
function fromUrl(url, base) {
  try {
    const u = new URL(url);
    const key = u.searchParams.get('open');
    return u.origin === new URL(base).origin && ['/library.html', '/api/study-guide/room'].includes(u.pathname) &&
      u.searchParams.getAll('open').length === 1 && keyPattern.test(key) ? key : null;
  } catch { return null; }
}

function createGuideWork({ db, artifacts, cloudState }) {
  function query(method, sql, args) {
    const cx = typeof db === 'function' ? db() : db;
    return new Promise((resolve,reject)=>cx[method](sql,args,function(error,rows){
      if(error) reject(error); else resolve(method === 'run' ? this.changes : rows);
    }));
  }
  async function load(user,key) {
    if (!keyPattern.test(key)) return err('GUIDE_NOT_FOUND');
    if (await cloudState(user) !== 'on') return err('CLOUD_CONSENT_REQUIRED');
    const row = await artifacts.get(user,key);
    if (!row) return err('GUIDE_NOT_FOUND');
    const bundle = JSON.parse(await artifacts.payloadJsonFor(row,false));
    const text = (bundle?.texts || bundle?.library?.texts)?.[0];
    const source = text?.source_meta?.study_chapter;
    const chapter = source && chapterFrom(source);
    if (!chapter || text.text_key !== key || text.is_archived) return err('GUIDE_NOT_FOUND');
    const edits = await query('all','SELECT revision,field,before_value,after_value,undone FROM assistant_chapter_edits WHERE user_id=? AND artifact_key=? ORDER BY revision',[user,key]);
    for (const e of edits) {
      if (chapter[e.field] === e.before_value) chapter[e.field] = e.after_value;
    }
    const latest = edits.at(-1);
    const revision = latest?.revision || 0;
    const version = digest([revision,chapter]);
    const exercise = digest([chapter.question,chapter.choices,chapter.correct]);
    return {ok:true,chapter,version,revision,exercise,image:source.image,latest};
  }
  async function contents(user,key) {
    const member = await query('get','SELECT root_key FROM assistant_guide_contents WHERE user_id=? AND chapter_key=?',[user,key]);
    const root = member?.root_key || key;
    const rows = await query('all',`SELECT g.chapter_key AS key,m.title FROM assistant_guide_contents g
      LEFT JOIN learner_artifact_meta m ON m.user_id=g.user_id AND m.artifact_key=g.chapter_key AND m.kind=g.kind
      WHERE g.user_id=? AND g.root_key=? ORDER BY g.position`,[user,root]);
    if (!rows.length) return [];
    const card = await query('get',"SELECT title FROM learner_artifact_meta WHERE user_id=? AND kind='text_bundle' AND artifact_key=?",[user,root]);
    const chapters=[{key:root,title:card?.title || ''}, ...rows];
    const attempts=await query('all',`SELECT artifact_key,MAX(solved) solved,MAX(updated_at) last_attempt
      FROM assistant_chapter_attempts WHERE user_id=? AND artifact_key IN (SELECT value FROM json_each(?)) GROUP BY artifact_key`,
      [user,JSON.stringify(chapters.map(c=>c.key))]);
    const progress=new Map(attempts.map(a=>[a.artifact_key,a]));
    return chapters.map(c=>({...c,solved:!!progress.get(c.key)?.solved,last_attempt:progress.get(c.key)?.last_attempt || null}));
  }
  async function read(user,key) {
    const g = await load(user,key);
    if (!g.ok) return g;
    const attempt = await query('get','SELECT choice,solved FROM assistant_chapter_attempts WHERE user_id=? AND artifact_key=? AND exercise_hash=?',[user,key,g.exercise]);
    return {ok:true,chapter:g.chapter,version:g.version,revision:g.revision,exercise:g.exercise,
      contents:await contents(user,key),attempt:attempt || null};
  }
  async function change(user,key,a) {
    return withTxnLock(async()=>{
      const g = await load(user,key);
      if (!g.ok) return g;
      if (a.version !== g.version) return err('GUIDE_CHANGED');
      if (a.action === 'remove_link') {
        const count=await query('run','DELETE FROM assistant_guide_contents WHERE user_id=? AND root_key=? AND chapter_key=?',[user,key,a.otherKey]);
        return {ok:true,status:count ? 'unlinked' : 'already_unlinked'};
      }
      if (a.action === 'append') {
        if (key === a.otherKey) return err('GUIDE_LINK_INVALID');
        const other = await load(user,a.otherKey);
        if (!other.ok) return other;
        const rows = await contents(user,key);
        if (rows.some(r=>r.key===a.otherKey) && rows[0]?.key===key) return {ok:true,status:'already_linked'};
        if ((rows.length && rows[0].key !== key) || (await contents(user,a.otherKey)).length) return err('GUIDE_ALREADY_GROUPED');
        if (rows.length >= 40) return err('GUIDE_FULL');
        await query('run',`INSERT INTO assistant_guide_contents(user_id,root_key,chapter_key,position)
          SELECT ?,?,?,COALESCE(MAX(position),0)+1 FROM assistant_guide_contents WHERE user_id=? AND root_key=?`,[user,key,a.otherKey,user,key]);
        return {ok:true,status:'linked'};
      }
      let field=a.field, value=a.value;
      if (a.action === 'undo') {
        if (!g.latest || g.latest.undone || g.latest.revision !== a.revision || g.chapter[g.latest.field] !== g.latest.after_value) return err('GUIDE_UNDO_CONFLICT');
        field=g.latest.field;value=g.latest.before_value;
      } else if (a.action !== 'edit' || !Object.hasOwn(limits,field) || typeof value !== 'string' || !value.trim() || value.length > limits[field]) return err('GUIDE_EDIT_INVALID');
      value=value.trim();
      if (g.chapter[field]===value) return {ok:true,status:'unchanged',revision:g.revision};
      if (g.revision>=500) return err('GUIDE_REVISION_LIMIT');
      await query('run','INSERT INTO assistant_chapter_edits(user_id,artifact_key,revision,field,before_value,after_value,undone) VALUES(?,?,?,?,?,?,?)',
        [user,key,g.revision+1,field,g.chapter[field],value,Number(a.action==='undo')]);
      return {ok:true,status:'saved',revision:g.revision+1};
    });
  }
  async function attempt(user,key,a) {
    const g=await load(user,key);
    if(!g.ok) return g;
    if(a.exercise!==g.exercise || !Number.isInteger(a.choice) || a.choice<1 || a.choice>g.chapter.choices.length) return err('EXERCISE_CHANGED');
    await query('run',`INSERT INTO assistant_chapter_attempts(user_id,artifact_key,exercise_hash,choice,solved,updated_at) VALUES(?,?,?,?,?,?)
      ON CONFLICT(user_id,artifact_key,exercise_hash) DO UPDATE SET choice=excluded.choice, solved=MAX(solved,excluded.solved),updated_at=excluded.updated_at`,
      [user,key,g.exercise,a.choice,Number(a.choice===g.chapter.correct),new Date().toISOString()]);
    return {ok:true};
  }
  return {load,read,change,attempt};
}
module.exports={createGuideWork,fromUrl};
