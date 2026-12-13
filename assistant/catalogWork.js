'use strict';

// Artifact content and its sync timestamp are deliberately never written by a catalog commit.
// Receipts are account-local journal entries; devices apply them using a separate metadata CAS.
const crypto = require('node:crypto');
const { cleanCatalog, cleanString, isRecord } = require('./catalogFields');
const { withTxnLock } = require('../db/txnLock');
const CAP = 50, TTL = 15 * 60 * 1000;
const ID = /^cp_[a-f0-9]{32}$/;
const textKey = s => typeof s === 'string' && s.length <= 200 && !!s.trim() && !/[\u0000-\u001f\u007f]/u.test(s);
const has = (o, k) => Object.hasOwn(o, k);
const err = error => ({ ok: false, error });
const eq = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
const parse = (s, other) => { try { return JSON.parse(s) ?? other; } catch (_) { return other; } };
const sql = (db, method, query, args = []) => new Promise((resolve, reject) =>
  db[method](query, args, function (e, result) { return e ? reject(e) : resolve(method === 'run' ? this : result); }));
const norm = v => typeof v === 'string' || typeof v === 'number' ? String(v).normalize('NFC').trim().replace(/\s+/gu, ' ') : '';
const issueOf = meta => {
  const b = meta.bibliography || {};
  return [norm(b.publication).toLowerCase(), norm(b.issue), norm(b.year)];
};
const pathOf = (meta, topic) => Array.isArray(meta.catalog_path) ? meta.catalog_path : norm(topic) ? [String(topic).trim()] : [];
const readPath = path => Array.isArray(path) && path.length > 0 && path.length <= 8 && path.every(s => cleanString(s, 120) === s) ? path : null;
const ISSUE_KEYS = ['publication', 'issue', 'year'];
const issueSpec = o => {
  if (!isRecord(o) || Object.keys(o).some(k => !ISSUE_KEYS.includes(k))) return null;
  const v = cleanCatalog(o);
  return v?.publication && v.issue ? v : null;
};
function normalizeSpec(selector, set) {
  if (!isRecord(selector) || !isRecord(set) || !Object.keys(set).length ||
      Object.keys(selector).some(k => !['keys','issue','batch_id','topic','collection'].includes(k)) ||
      Object.keys(set).some(k => !['issue','topic','add_collection'].includes(k))) return null;
  const sel = {}, dst = {};
  for (const [key, value] of Object.entries(selector)) {
    const v = key === 'keys' ? Array.isArray(value) && value.length > 0 && value.length <= CAP && value.every(textKey) && new Set(value).size === value.length && value
      : key === 'issue' ? issueSpec(value)
      : key === 'topic' ? readPath(value) : cleanString(value, key === 'batch_id' ? 100 : 120);
    if (!v) return null;
    sel[key] = v;
  }
  if (!Object.keys(sel).length) return null;
  for (const [key, value] of Object.entries(set)) {
    const v = key === 'issue' ? issueSpec(value) : key === 'topic' ? readPath(value) : cleanString(value, 120);
    if (!v) return null;
    dst[key] = v;
  }
  return [sel, dst];
}

// Project only the fields this feature uses. No lesson rows are returned to this connector.
const privateTexts = `
  WITH bundles AS (
    SELECT artifact_key,user_id,CASE WHEN json_valid(payload_json) THEN payload_json ELSE '{}' END j
    FROM learner_artifacts WHERE user_id=?1 AND kind='text_bundle'
      AND (?2 IS NULL OR artifact_key IN (SELECT value FROM json_each(?2)))
  ), cards AS (
    SELECT artifact_key,user_id,
      CASE WHEN json_array_length(j,'$.texts')=1 AND json_type(j,'$.texts[0]')='object' THEN json_extract(j,'$.texts[0]')
           WHEN json_type(j,'$.texts') IS NULL AND json_array_length(j,'$.library.texts')=1
                AND json_type(j,'$.library.texts[0]')='object' THEN json_extract(j,'$.library.texts[0]') ELSE '{}' END t
    FROM bundles
  ), personal AS (
    SELECT artifact_key,user_id,COALESCE(json_extract(t,'$.title'),'') title,
      COALESCE(json_extract(t,'$.topic'),'') topic,
      json_patch('{}',json_object(
        'bibliography', CASE WHEN json_type(t,'$.source_meta.bibliography')='object'
          THEN json_patch('{}',json_object(
            'publication',json_extract(t,'$.source_meta.bibliography.publication'),
            'issue',json_extract(t,'$.source_meta.bibliography.issue'),
            'year',json_extract(t,'$.source_meta.bibliography.year'),
            'pages',json_extract(t,'$.source_meta.bibliography.pages'),
            'position',json_extract(t,'$.source_meta.bibliography.position')))
          ELSE json_extract(t,'$.source_meta.bibliography') END,
        'intake',json_patch('{}',json_object('batch',json_extract(t,'$.source_meta.intake.batch'))),
        'collections',json_extract(t,'$.source_meta.collections'),
        'catalog_path',json_extract(t,'$.source_meta.catalog_path'),
        '_assistant_catalog_seq',json_extract(t,'$.source_meta._assistant_catalog_seq')
      )) raw
    FROM cards
    WHERE json_type(t)='object' AND json_extract(t,'$.text_key')=artifact_key
      AND COALESCE(json_type(t,'$.source_meta'),'object') IN ('object','null')
      AND COALESCE(CAST(json_extract(t,'$.is_archived') AS INTEGER),0)=0
      AND json_type(t,'$.source_meta.corpus') IS NULL AND json_type(t,'$.source_meta.group_corpus') IS NULL
      AND json_type(t,'$.source_meta.public_corpus') IS NULL
  )`;
const putPath = (m, field, v) => {
  if (field === 'catalog_path' || field === 'collections') m[field] = v;
  else if (v===null) delete m.bibliography?.[field];
  else (m.bibliography ||= {})[field] = v;
};
const valueAt = (m, field) => (['catalog_path', 'collections'].includes(field) ? m[field] : m.bibliography?.[field]) ?? null;
const CATALOG_MARK = '_assistant_catalog_seq';
const projected = (meta, changes, topic, seq) => {
  // A later device export may deliberately restore an OLD value. Its receipt distinguishes
  // the owner's edit from a copy that has simply not yet seen this catalog operation.
  if (Number.isSafeInteger(meta[CATALOG_MARK]) && meta[CATALOG_MARK]>=seq) return;
  if (!changes.every(c => eq(valueAt(meta, c.field), c.after) ||
      eq(valueAt(meta, c.field), c.before) && sameLegacyTopic(c,topic))) return;
  for (const c of changes) putPath(meta, c.field, c.after);
  meta[CATALOG_MARK]=seq;
};
const isEligible = r => isRecord(r.meta) && (!has(r.meta, 'bibliography') || isRecord(r.meta.bibliography)) &&
  (!has(r.meta, 'collections') || Array.isArray(r.meta.collections) && r.meta.collections.every(s => typeof s === 'string')) &&
  (!has(r.meta, 'catalog_path') || !!readPath(r.meta.catalog_path) || eq(r.meta.catalog_path,[]));

function sameLegacyTopic(change,topic) {
  return change.field!=='catalog_path' || !change.legacy_topic || eq(change.legacy_topic,pathOf({},topic));
}

function createCatalogWork({ db, artifacts, clock = Date.now }) {
  const d = () => (typeof db === 'function' ? db() : db);
  const all = (s, p) => sql(d(), 'all', s, p);
  const get = (s, p) => sql(d(), 'get', s, p);
  const run = (s, p) => sql(d(), 'run', s, p);
  const check = async u => {
    const c = await artifacts.hasConsentVersioned(u);
    return c?.ok ? null : err(c?.reconsent ? 'CLOUD_RECONSENT_REQUIRED' : 'CLOUD_CONSENT_REQUIRED');
  };
  async function plan(user, id) {
    if (typeof id !== 'string' || !ID.test(id)) return null;
    return get(`SELECT p.*, c.seq FROM assistant_catalog_plans p LEFT JOIN assistant_catalog_commits c
      ON c.plan_id=p.id AND c.user_id=p.user_id WHERE p.user_id=? AND p.id=?`, [user,id]);
  }
  function status(p) {
    return p.seq != null ? 'committed' : Date.parse(p.expires_at) <= clock() ? 'expired' : 'awaiting_confirmation';
  }
  async function readPlan(user, id) {
    const blocked = await check(user);
    if (blocked) return blocked;
    const p = await plan(user, id);
    if (!p) return err('CATALOG_PLAN_NOT_FOUND');
    const entries = await all(`SELECT artifact_key text_key,title,changes_json FROM assistant_catalog_entries
      WHERE user_id=? AND plan_id=? ORDER BY artifact_key`, [user,id]);
    const state = entries.length < p.entry_count && !p.seq ? 'changed' : status(p);
    return { ok: true, plan_id: id, status: state, count: p.entry_count, expires_at: p.expires_at,
      entries: entries.map(x => ({ text_key: x.text_key, title:x.title, changes: parse(x.changes_json, []) })) };
  }
  async function preview(user, input) {
    const blocked = await check(user);
    if (blocked) return blocked;
    const spec = normalizeSpec(input?.selector, input?.set);
    if (!spec) return err('CATALOG_SELECTION_INVALID');
    const [sel, dst] = spec;
    const raw = await all(privateTexts + ' SELECT * FROM personal ORDER BY artifact_key',
      [user, sel.keys ? JSON.stringify(sel.keys) : null]);
    const accumulated = await all(`SELECT e.artifact_key,e.changes_json,c.seq FROM assistant_catalog_entries e
      JOIN assistant_catalog_commits c ON c.user_id=e.user_id AND c.plan_id=e.plan_id
      WHERE e.user_id=? AND (?2 IS NULL OR e.artifact_key IN (SELECT value FROM json_each(?2))) ORDER BY c.seq`, [user, sel.keys ? JSON.stringify(sel.keys) : null]);
    const map = new Map(raw.map(r => [r.artifact_key, { ...r, meta: parse(r.raw, {}), seq: 0 }]));
    if (sel.keys && sel.keys.length !== map.size) return err('CATALOG_SELECTION_NOT_FOUND');
    for (const e of accumulated) {
      const row = map.get(e.artifact_key);
      if (!row) continue;
      const changes = parse(e.changes_json, []);
      if (isEligible(row)) projected(row.meta, changes,row.topic,e.seq);
      row.seq = e.seq;
    }
    const chosen = [...map.values()].filter(r =>
      (!sel.issue || eq(issueOf(r.meta), issueOf({ bibliography:sel.issue }))) &&
      (!sel.topic || eq(pathOf(r.meta,r.topic), sel.topic)) &&
      (!sel.batch_id || sel.batch_id === r.meta?.intake?.batch) &&
      (!sel.collection || Array.isArray(r.meta?.collections) && r.meta.collections.includes(sel.collection)));
    if (chosen.length > CAP) return { ...err('CATALOG_SELECTION_LIMIT'), matches:chosen.length, limit:CAP };
    if (sel.keys && chosen.length !== sel.keys.length) return err('CATALOG_SELECTION_NOT_FOUND');
    if (chosen.some(r => !isEligible(r))) return err('CATALOG_LEGACY_METADATA_INVALID');
    const planned = chosen.flatMap(r => {
      const edits = dst.issue ? Object.entries(dst.issue) : [];
      if (dst.issue && !has(dst.issue, 'year') && r.meta.bibliography?.year != null) {
        // A number that moved to a different issue without a supplied year must not inherit a wrong year.
        if (!eq(issueOf(r.meta).slice(0,2), issueOf({ bibliography:dst.issue }).slice(0,2))) return [{ ...r, unknownYear: true }];
      }
      // Pages and table-of-contents position belong to the old, verified issue; never carry them
      // silently to a different issue. They are visible removals in the owner’s preview.
      if (dst.issue && issueOf(r.meta).slice(0,2).every(Boolean) &&
          !eq(issueOf(r.meta),issueOf({bibliography:{...r.meta.bibliography,...dst.issue}}))) {
        for (const field of ['pages','position']) if (valueAt(r.meta,field)!=null) edits.push([field,null]);
      }
      if (dst.topic) edits.push(['catalog_path', dst.topic]);
      if (dst.add_collection && !r.meta.collections?.includes(dst.add_collection)) edits.push(['collections', [...(r.meta.collections || []), dst.add_collection]]);
      const changes = edits.map(([field,after]) => ({field,before:valueAt(r.meta,field),after,
        ...(field==='catalog_path' && valueAt(r.meta,field)==null ? { legacy_topic:pathOf(r.meta,r.topic) } : {})
      })).filter(c => !eq(c.legacy_topic || c.before,c.after));
      return changes.length ? [{ ...r, changes }] : [];
    });
    if (planned.some(p => p.unknownYear)) return err('CATALOG_ISSUE_YEAR_REQUIRED');
    if (!planned.length) return { ok: true, status: 'no_changes', count: 0, entries: [] };
    const id = 'cp_' + crypto.randomBytes(16).toString('hex');
    const expires = new Date(clock() + TTL).toISOString(), stamp = new Date(clock()).toISOString();
    const saved = await withTxnLock(async () => {
      await run('BEGIN IMMEDIATE');
      try {
        await run(`DELETE FROM assistant_catalog_plans AS p WHERE user_id=? AND expires_at<=?
          AND NOT EXISTS (SELECT 1 FROM assistant_catalog_commits c WHERE c.user_id=p.user_id AND c.plan_id=p.id)`, [user,stamp]);
        const n = await get(`SELECT count(*) n FROM assistant_catalog_plans p WHERE p.user_id=? AND NOT EXISTS
          (SELECT 1 FROM assistant_catalog_commits c WHERE c.user_id=p.user_id AND c.plan_id=p.id)`, [user]);
        if (n.n >= 20) { await run('ROLLBACK'); return false; }
        await run('INSERT INTO assistant_catalog_plans(id,user_id,created_at,expires_at,entry_count) VALUES (?,?,?,?,?)', [id,user,stamp,expires,planned.length]);
        for (const r of planned) await run(`INSERT INTO assistant_catalog_entries
          (user_id,plan_id,artifact_key,title,expected_meta,expected_title,expected_topic,expected_seq,changes_json) VALUES (?,?,?,?,?,?,?,?,?)`,
          [user,id,r.artifact_key,norm(r.title).slice(0,300),r.raw,r.title,r.topic,r.seq,JSON.stringify(r.changes)]);
        await run('COMMIT');
        return true;
      } catch (e) { await run('ROLLBACK'); throw e; }
    });
    return saved ? readPlan(user,id) : err('CATALOG_PREVIEW_LIMIT');
  }
  async function commit(user,id) {
    const blocked = await check(user);
    if (blocked) return blocked;
    const p = await plan(user,id);
    if (!p) return err('CATALOG_PLAN_NOT_FOUND');
    if (p.seq) return { ok: true, status: 'committed', count:p.entry_count, plan_id:id, replay:true };
    const stamp = new Date(clock()).toISOString();
    if (p.expires_at <= stamp) return err('CATALOG_PLAN_EXPIRED');
    // Single SQL statement makes the ownership, membership and snapshot checks atomic with the append.
    const result = await run(privateTexts + `
      INSERT INTO assistant_catalog_commits(user_id,plan_id,committed_at)
      SELECT ?1, p.id, ?4 FROM assistant_catalog_plans p WHERE p.id=?3 AND p.user_id=?1 AND p.expires_at>?4
        AND p.entry_count=(SELECT count(*) FROM assistant_catalog_entries WHERE user_id=?1 AND plan_id=?3)
        AND NOT EXISTS (
          SELECT 1 FROM assistant_catalog_entries e LEFT JOIN personal v ON v.artifact_key=e.artifact_key
          WHERE e.user_id=?1 AND e.plan_id=?3
            AND (v.artifact_key IS NULL OR e.expected_meta IS NOT v.raw OR e.expected_title IS NOT v.title OR e.expected_topic IS NOT v.topic OR e.expected_seq IS NOT
              COALESCE((SELECT MAX(c.seq) FROM assistant_catalog_entries x JOIN assistant_catalog_commits c
                ON c.plan_id=x.plan_id AND c.user_id=x.user_id WHERE x.user_id=?1 AND x.artifact_key=e.artifact_key), 0))
        )
      ON CONFLICT(user_id,plan_id) DO NOTHING`,
      [user,JSON.stringify((await all('SELECT artifact_key FROM assistant_catalog_entries WHERE user_id=? AND plan_id=?',[user,id])).map(r=>r.artifact_key)), id, stamp]);
    if (result.changes) return { ok: true, status:'committed', count:p.entry_count, plan_id:id };
    const settled = await plan(user,id);
    return settled?.seq ? { ok: true, status:'committed', count:p.entry_count, plan_id:id, replay:true } : err('CATALOG_PLAN_STALE');
  }
  async function changes(user, after) {
    const blocked = await check(user);
    if (blocked) return blocked;
    if (!Number.isSafeInteger(after) || after < 0) return err('CATALOG_CURSOR_INVALID');
    const commits = await all(`SELECT seq,plan_id FROM assistant_catalog_commits WHERE user_id=? AND seq>? ORDER BY seq LIMIT 21`,[user,after]);
    const page = commits.slice(0,20);
    for (const c of page) c.entries = await commitEntries(user,c.plan_id);
    return { ok:true, commits:page, more:commits.length>20 };
  }
  async function commitEntries(user,id) {
    const rows = await all('SELECT artifact_key,changes_json FROM assistant_catalog_entries WHERE user_id=? AND plan_id=? ORDER BY artifact_key', [user,id]);
    return rows.map(r => ({ text_key:r.artifact_key, changes:parse(r.changes_json,[]) }));
  }
  async function oneCommit(user,id) {
    const blocked = await check(user);
    if (blocked) return blocked;
    const p = await plan(user,id);
    if (!p?.seq) return err('CATALOG_PLAN_NOT_FOUND');
    return { ok:true, plan_id:id, seq:p.seq, entries:await commitEntries(user,id) };
  }
  async function projectDownload(user,key,payload) {
    const edits = await all(`SELECT e.changes_json,c.seq FROM assistant_catalog_entries e
      JOIN assistant_catalog_commits c ON c.user_id=e.user_id AND c.plan_id=e.plan_id
      WHERE e.user_id=? AND e.artifact_key=? ORDER BY c.seq`,[user,key]);
    if (!edits.length) return payload;
    const bundle = parse(payload,null), text = (bundle?.texts || bundle?.library?.texts)?.[0];
    if (!text || text.text_key !== key || text.is_archived) return payload;
    const meta = text.source_meta ?? {};
    if (!isEligible({ meta }) || ['corpus','group_corpus','public_corpus'].some(f => has(meta,f))) return payload;
    for (const e of edits) projected(meta,parse(e.changes_json,[]),text.topic,e.seq);
    text.source_meta=meta;
    // A legacy full bundle stored two mirrors of the lesson. No content field is touched.
    const mirror = bundle.texts && bundle.library?.texts?.[0];
    if (mirror?.text_key === key) mirror.source_meta = meta;
    return JSON.stringify(bundle);
  }
  return { preview, readPlan, commit, changes, oneCommit, projectDownload };
}
module.exports = { createCatalogWork, normalizeSpec, issueOf, pathOf, CAP };
