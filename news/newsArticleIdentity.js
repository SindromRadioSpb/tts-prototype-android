'use strict';

// Presentation identity only. Neither the harvest URL nor item_key is rewritten. Haaretz's
// internal UUID, not its slug/date/paywall marker, identifies the same publisher article.
const HAARETZ_HOST = new Set(['haaretz.co.il', 'www.haaretz.co.il']);
const ARTICLE = /\/ty-article\/(?:\.premium\/)?([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/?$/i;
function publisherArticleIdentity(row) {
  if (!row || row.outlet_id !== 'haaretz' || typeof row.url !== 'string') return null;
  let url;
  try { url = new URL(row.url); } catch (_) { return null; }
  if (url.protocol !== 'https:' || url.port || url.username || url.password || !HAARETZ_HOST.has(url.hostname)) return null;
  const article = ARTICLE.exec(url.pathname);
  const id = article && article[1].toLowerCase();
  return id && id !== '00000000-0000-0000-0000-000000000000' ? 'haaretz:' + id : null;
}

const WORD = /[\p{L}\p{N}]+/gu;
const COMMON = new Set(['של', 'את', 'על', 'עם', 'כי', 'לא', 'גם', 'זה', 'זו', 'זאת', 'הוא', 'היא', 'הם', 'הן',
  'יש', 'היה', 'כל', 'או', 'אם', 'עד', 'אל', 'כך', 'רק', 'עוד', 'כדי', 'לפי', 'אחרי', 'לפני', 'היום']);
function contentWords(text) {
  return String(text || '').normalize('NFC').replace(/\p{M}/gu, '').toLowerCase().match(WORD) || [];
}
function distinctive(words) {
  return new Set(words.filter(w => w.length >= 3 && !COMMON.has(w) && !/^\p{N}+$/u.test(w))).size;
}
function commonPrefix(a, b) {
  let count = 0;
  while (count < a.length && count < b.length && a[count] === b[count]) count++;
  return count;
}

// Same candidate story is not sufficient. Require an unambiguous shared publisher lead,
// not general bags of words about a place/person nor repeated words in generic headings.
// Distinct articles with rewritten/missing lead stay separately visible: false negatives
// are acceptable, accidental hiding of independent events is not.
function strictUpdatePair(a, b) {
  const la = contentWords(a.lead_he), lb = contentWords(b.lead_he);
  const short = Math.min(la.length, lb.length);
  const prefix = commonPrefix(la, lb);
  // A shared preamble followed by contradictory endings is not the same event.
  if (short < 9 || prefix !== short) return false;
  if (distinctive(la.slice(0, prefix)) < 5) return false;
  const ta = contentWords(a.title_he), tb = contentWords(b.title_he);
  const tbWords = new Set(tb);
  const sharedTitle = ta.filter(word => tbWords.has(word));
  // With substantially rewritten titles, the shorter lead itself must be preserved completely
  // and long enough; even then require two matching nontrivial title terms as a cross-check.
  if (distinctive(sharedTitle) < 2) return false;
  return distinctive(sharedTitle) >= 3 || short >= 14;
}

function value(s) { return typeof s === 'string' && s.trim() ? s : null; }
function bucketOf(row) {
  return row && (row.kind === 'slice' && !row.work_id || row.kind === 'learn' && value(row.work_id))
    && value(row.item_key) && value(row.outlet_id)
    && typeof row.day === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.day)
    ? JSON.stringify([row.day, row.outlet_id]) : null;
}

const fields = ['title_he', 'title_ru', 'subtitle_he', 'subtitle_ru', 'lead_he', 'lead_ru'];
const sameCardText = (a, b) => fields.every(k => String(a[k] || '').trim() === String(b[k] || '').trim());

// Project already-filtered, already-sorted rows, before slicing a page. First eligible row
// stays the visible lead, except that a study row always takes precedence over its own URL alias.
// All originals remain accessible and retain their established IDs. exactStoryKey scopes
// candidates; strictUpdatePair must still pass even for certified keys.
function projectOverviewUpdates(rows, { exactStoryKey = r => r.exact_story_key } = {}) {
  const byScope = new Map();
  rows.forEach((row, index) => {
    const scope = bucketOf(row);
    if (!scope) return;
    if (!byScope.has(scope)) byScope.set(scope, []);
    const identity = publisherArticleIdentity(row);
    if (row.kind === 'learn' && !identity) return; // a study row only absorbs a proven URL alias
    byScope.get(scope).push({ row, index, identity, story: value(exactStoryKey(row)) });
  });

  const grouped = new Map(); // source index -> projected primary, or null for an attached row
  for (const entries of byScope.values()) {
    const units = [], byIdentity = new Map();
    for (const e of entries) {
      if (e.identity && byIdentity.has(e.identity)) byIdentity.get(e.identity).members.push(e);
      else {
        const unit = { members: [e] };
        units.push(unit);
        if (e.identity) byIdentity.set(e.identity, unit);
      }
    }
    const perStory = new Map(), groups = [];
    for (const unit of units) {
      const displayedStudies = unit.members.filter(e => e.row.kind === 'learn');
      if (displayedStudies.length) {
        // Neither an inferred story relationship nor a UUID alias may hide another lesson.
        // Attach only slice aliases of this exact article to the first study row.
        const studiesExceptLead = new Set(displayedStudies.slice(1));
        groups.push([{ members: unit.members.filter(e => !studiesExceptLead.has(e)) }]);
        continue;
      }
      const keys = new Set(unit.members.map(e => e.story).filter(Boolean));
      const members = unit.members;
      const key = keys.size === 1 ? keys.values().next().value : null;
      const peers = key === null ? [] : (perStory.get(key) || []);
      // Complete-link across primary payloads of distinct identities; no transitive
      // A~B~C merge when there is no A~C evidence. Conflicting alias stories cannot bridge.
      const group = peers.find(g => g.every(p => strictUpdatePair(members[0].row, p.members[0].row)));
      if (group) group.push(unit);
      else {
        const next = [unit];
        groups.push(next);
        if (key !== null) perStory.set(key, [...peers, next]);
      }
    }
    for (const group of groups) {
      const members = group.flatMap(u => u.members).sort((a, b) => a.index - b.index);
      if (members.length < 2) continue;
      const primary = members.find(e => e.row.kind === 'learn') || members[0];
      const updates = members.filter(e => e !== primary).map(e => {
        grouped.set(e.index, null);
        const samePublisherArticle = e.identity !== null && e.identity === primary.identity;
        return { ...e.row, overview_link_only: samePublisherArticle && sameCardText(e.row, primary.row) };
      });
      grouped.set(primary.index, { ...primary.row, overview_updates: updates });
    }
  }
  return rows.flatMap((row, index) => grouped.has(index) ? (grouped.get(index) ? [grouped.get(index)] : []) : [row]);
}
module.exports = { publisherArticleIdentity, strictUpdatePair, projectOverviewUpdates };