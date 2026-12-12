'use strict';
// Only used by the Windows relay. No shared cookies, inferred endpoints or off-site links.
// A PC poll resumes each feed independently; the existing local URL queue is its durable outbox.
const PAGE_LIMIT = 32;
const OVERLAP = 15 * 60 * 1000;
const LATE_POLL = 90 * 60 * 1000; // hourly relay with 30 minutes of scheduling slack
const RECOVERY_WINDOW = 36 * 3600 * 1000;
const RECOVERED = 'relay:recovered';

function parsePosts(text) {
  const rows = JSON.parse(text);
  if (!Array.isArray(rows)) throw new Error('BAD_POSTS');
  return rows.map(row => {
    if (!row || !row.link || !row.date_gmt) throw new Error('BAD_POST');
    return { link: row.link, title: String(row.title && row.title.rendered || '').replace(/<[^>]*>/g, ''),
      pubDate: row.date_gmt + 'Z' };
  });
}

async function resumeFeed({ feed, started, maxAgeMs, previous, load, parseFeed, parseNewsSitemap, pause }) {
  const floor = started - maxAgeMs;
  const target = previous == null ? floor : Math.max(floor, Math.min(started, previous) - OVERLAP);
  const items = [], seen = new Set();
  // The checkpoint advances only after a bounded window was covered, never after an empty
  // challenge page, a failed continuation or a looping publisher. A longer outage is reported.
  const result = (covered, reason = null) => ({ items, covered, reason: reason || (previous != null && previous < floor ? 'WINDOW_LIMIT' : null) });
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const url = new URL(feed.url);
    if (feed.kind === 'posts') {
      url.searchParams.set('per_page', '100');
      url.searchParams.set('_fields', 'link,date_gmt,title');
      if (page > 1) url.searchParams.set('page', page);
    } else if (page > 1) url.searchParams.set('paged', page);
    let rows;
    try {
      if (page > 1) await pause();
      const text = await load(url.href);
      if (feed.kind === 'posts') rows = parsePosts(text);
      else if (feed.kind === 'sitemap') {
        if (!/<urlset\b/.test(text) || !/<\/urlset>/.test(text)) throw new Error('BAD_SITEMAP');
        rows = parseNewsSitemap(text).items;
        if (!rows.length && /<url\b/.test(text)) throw new Error('BAD_DATE');
      } else {
        rows = parseFeed(text);
        if (!rows.length || !/<\/rss>/.test(text)) throw new Error('EMPTY_FEED');
      }
    } catch (err) {
      if (page === 1) throw err;
      if (err.challenge) return result(false, 'BOT_CHALLENGE');
      return result(false, 'PAGE_UNAVAILABLE');
    }
    let oldest = Infinity, added = 0;
    for (const row of rows) {
      const at = Date.parse(row.pubDate);
      if (Number.isFinite(at)) oldest = Math.min(at, oldest);
      if (seen.has(row.link)) continue;
      seen.add(row.link); added++;
      // Only a continuation, or the actual missed interval after an interrupted hourly
      // schedule. Never mark an ordinary first page or an overlapping earlier record.
      const missed = previous != null && started - previous > LATE_POLL && at >= previous;
      if (Number.isFinite(at) && at >= floor && at <= started && (page > 1 || missed)) row.recovered = true;
      if (!Number.isFinite(at) || at >= floor) items.push(row);
    }
    if (rows.length && !added) return result(false, 'REPEATED_PAGE');
    if (rows.some(r => !Number.isFinite(Date.parse(r.pubDate)))) return result(false, 'MISSING_DATE');
    // The dedicated 48h Google News file is a window, not a paginated sitemap index.
    if (oldest <= target || feed.kind === 'sitemap' || (feed.kind === 'posts' && rows.length < 100)) return result(true);
  }
  return result(false, 'PAGE_LIMIT');
}

module.exports = { resumeFeed, RECOVERY_WINDOW, RECOVERED };
