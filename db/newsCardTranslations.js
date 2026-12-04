'use strict';

const { withTxnLock } = require('./txnLock');
const { israelDay } = require('./newsIndex');
const { ARTICLE_ID } = require('../news/newsArchiveOrder');

const FIELDS = ['title', 'subtitle', 'lead'];
const MAX_ITEMS = 50, MAX_TEXT = 6000;
const get = (db, sql, args) => new Promise((resolve, reject) => db.get(sql, args, (err, row) => err ? reject(err) : resolve(row)));
const all = (db, sql, args) => new Promise((resolve, reject) => db.all(sql, args, (err, rows) => err ? reject(err) : resolve(rows)));
const run = (db, sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function (err) { err ? reject(err) : resolve(this); }));
const plain = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const str = x => typeof x === 'string' && x.trim().length > 0 && x.length <= MAX_TEXT && !x.includes('\x00');
const need = (row, f) => str(row[f + '_he']) && !row[f + '_ru'];
const dayFrom = now => israelDay(new Date(now - 48 * 60 * 60_000).toISOString());

function validateBatch(body) {
  if (!plain(body) || !Array.isArray(body.items) || body.items.length < 1 || body.items.length > MAX_ITEMS) return false;
  const keys = new Set();
  for (const i of body.items) {
    if (!plain(i) || typeof i.item_key !== 'string' || !ARTICLE_ID.test(i.item_key) || keys.has(i.item_key) || !plain(i.fields)) return false;
    keys.add(i.item_key);
    const fields = Object.keys(i.fields);
    if (!fields.length || fields.some(f => !FIELDS.includes(f))) return false;
    for (const f of fields) {
      const v = i.fields[f];
      if (!plain(v) || !str(v.source) || !str(v.translation) || (Object.hasOwn(v, 'expected') && !str(v.expected)) || /[\r\n]/.test(v.translation)) return false;
    }
  }
  return true;
}

function createNewsCardTranslations({ db, index, now = Date.now }) {
  async function next(limit = 25) {
    const n = Number(limit);
    if (!Number.isInteger(n) || n < 1 || n > MAX_ITEMS) return null;
    // news_index is the same projection the public UI uses. Prioritize cards without any Russian title,
    // then older items within each priority so a burst of fresh cards cannot hide the backlog.
    const rows = await all(db, `SELECT item_key, title_he,title_ru,subtitle_he,subtitle_ru,lead_he,lead_ru
      FROM news_index WHERE kind='slice' AND day>=? AND length(item_key)=27 AND item_key LIKE 'na_%'
        AND (${FIELDS.map(f => `(length(trim(${f}_he)) BETWEEN 1 AND ${MAX_TEXT} AND COALESCE(${f}_ru,'')='')`).join(' OR ')})
      ORDER BY CASE WHEN COALESCE(title_ru,'')='' THEN 0 ELSE 1 END, fresh_at ASC, rid ASC LIMIT ?`, [dayFrom(now()), n]);
    return rows.filter(r => ARTICLE_ID.test(r.item_key)).map(r => ({
      item_key: r.item_key,
      fields: Object.fromEntries(FIELDS.filter(f => need(r, f)).map(f => [f + '_he', r[f + '_he']])),
    })).filter(r => Object.keys(r.fields).length);
  }

  async function submit(body) {
    if (!validateBatch(body)) return null;
    return withTxnLock(async () => {
      await run(db, 'BEGIN IMMEDIATE');
      try {
        const dest = [];
        for (const i of body.items) {
          // Resolve the canonical/raw pair the same way as newsIndex. Read actual harvest fields, not
          // only the previous projection: a feed update could have committed just before its reindex.
          const h = await get(db, `SELECT title_he,feed_title,subtitle_he,lead_he,first_seen_at,status FROM news_harvest_items
            WHERE url_key=? OR canonical_key=? ORDER BY (status='failed') LIMIT 1`, [i.item_key, i.item_key]);
          const row = await get(db, "SELECT kind, title_ru,subtitle_ru,lead_ru FROM news_index WHERE item_key=? AND day>=?", [i.item_key, dayFrom(now())]);
          const outcomes = {};
          for (const [field, v] of Object.entries(i.fields)) {
            if (!row || row.kind !== 'slice' || !h || h.status === 'failed') { outcomes[field] = 'not_found'; continue; }
            const current = field === 'title' ? h.title_he || h.feed_title : h[field + '_he'];
            if (current !== v.source) { outcomes[field] = 'source_changed'; continue; }
            const saved = await get(db, 'SELECT source_text,translation FROM news_card_translations WHERE item_key=? AND field=?', [i.item_key, field]);
            const editorial = await get(db, `SELECT ${field}_he AS he,${field}_ru AS ru FROM news_overview_items WHERE item_key=?`, [i.item_key]);
            if (editorial && editorial.he === current && editorial.ru) { outcomes[field] = 'already_translated'; continue; }
            const matchesSource = saved && saved.source_text === current;
            const replacement = v.translation.trim();
            if (Object.hasOwn(v, 'expected')) {
              if (matchesSource && saved.translation === replacement) { outcomes[field] = 'already_translated'; continue; }
              if (!matchesSource || saved.translation !== v.expected) { outcomes[field] = 'translation_changed'; continue; }
            } else if (matchesSource) { outcomes[field] = 'already_translated'; continue; }
            await run(db, `INSERT INTO news_card_translations(item_key,field,source_text,translation,updated_at) VALUES (?,?,?,?,?)
              ON CONFLICT(item_key,field) DO UPDATE SET source_text=excluded.source_text,
              translation=excluded.translation,updated_at=excluded.updated_at`, [i.item_key, field, current, replacement, new Date(now()).toISOString()]);
            outcomes[field] = 'published';
          }
          if (Object.values(outcomes).includes('published')) await index.refresh([i.item_key]);
          dest.push({ item_key: i.item_key, fields: outcomes });
        }
        await run(db, 'COMMIT');
        return dest;
      } catch (e) {
        await run(db, 'ROLLBACK').catch(() => {});
        throw e;
      }
    });
  }
  return { next, submit };
}

module.exports = { createNewsCardTranslations, validateBatch };
