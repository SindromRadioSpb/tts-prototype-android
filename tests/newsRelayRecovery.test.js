'use strict';
const test = require('node:test'), assert = require('node:assert/strict');
const { openDb } = require('./helpers/newsDb.cjs');
const { createNewsHarvester, parseFeed, parseNewsSitemap, LIMITS } = require('../news/harvest/newsHarvest');
const { sourceFor } = require('../news/harvest/newsHarvestSources');
const { resumeFeed } = require('../news/harvest/newsRelayRecovery');
const { createOutletState } = require('../db/newsOutletState');
const NOW = Date.parse('2026-12-12T16:00:00Z'), H = 3600000;
const read = (db, sql) => new Promise((ok, no) => db.all(sql, (e, r) => e ? no(e) : ok(r)));
const rss = pairs => '<rss><channel>' + pairs.map(([id, age]) => `<item><link>https://www.c14.co.il/article/${id}</link>
  <title>ידיעה ${id}</title><pubDate>${new Date(NOW - age * H).toUTCString()}</pubDate></item>`).join('') + '</channel></rss>';
const windowOf = (id, load, previous = NOW - 2 * H) => resumeFeed({ feed: sourceFor(id).feeds[0],
  load, previous, started: NOW, maxAgeMs: LIMITS.maxAgeMs, parseFeed, parseNewsSitemap, pause: async () => {} });

test('Windows poll covers a missed interval across overlapping pages, resumes after restart, never creates an edition', async t => {
  const db = await openDb();
  t.after(() => db.close());
  let now = NOW - 8 * H;
  const pages = [], articles = [];
  const fetchImpl = async (url, opts) => {
    const u = new URL(url);
    if (u.pathname === '/robots.txt') return new Response('User-agent: *\\nAllow: /');
    if (u.pathname === '/feed/') {
      assert.equal(opts.redirect, 'error');
      const n = +(u.searchParams.get('paged') || 1);
      pages.push(n);
      return new Response(now < NOW ? rss([[1, 9], [0, 50]]) : n === 1 ? rss([[4, 1], [3, 2]]) : rss([[3, 2], [2, 5], [1, 9]]));
    }
    articles.push(u.pathname);
    return new Response('<html><body></body></html>');
  };
  const poll = () => createNewsHarvester({ db, sources: [sourceFor('c14')], dataDir: __dirname, homeRecovery: true,
    now: () => now, delayMs: 0, fetchImpl }).poll();
  assert.equal((await poll()).outlets.c14.new, 1);
  now = NOW;
  assert.equal((await poll()).outlets.c14.new, 3);
  now += H;
  assert.equal((await poll()).outlets.c14.new, 0);
  assert.deepEqual(pages, [1, 1, 2, 1]);
  assert.equal(new Set(articles).size, 4);
  assert.equal(articles.length, 4);
  assert.deepEqual(await read(db, 'SELECT * FROM news_editions'), []);
  assert.deepEqual(await read(db, 'SELECT through_ms FROM relay_window'), [{ through_ms: now }]);
});

test('closed continuation keeps valid URLs queued without another request or a false success', async t => {
  const db = await openDb();
  t.after(() => db.close());
  const calls = [];
  const h = createNewsHarvester({ db, sources: [sourceFor('c14')], dataDir: __dirname, homeRecovery: true,
    now: () => NOW, delayMs: 0, fetchImpl: async url => {
      calls.push(url);
      if (url.endsWith('robots.txt')) return new Response('');
      if (url.endsWith('feed/')) return new Response(rss([[1, 1]]));
      return new Response('closed', { status: 403 });
    } });
  const report = await h.poll();
  assert.deepEqual(report.outlets.c14.errors, ['BACKFILL_INCOMPLETE:BOT_CHALLENGE']);
  assert.equal(calls.length, 3);
  assert.deepEqual(await read(db, 'SELECT status FROM news_harvest_items'), [{ status: 'queued' }]);
  assert.deepEqual(await read(db, 'SELECT through_ms FROM relay_window'), []);
});

test('no infinite pagination, unavailable history is not reported as zero news', async () => {
  let calls = 0;
  const r = await windowOf('haipo', async () => { calls++; return rss([[1, 1]]); });
  assert.equal(calls, 2);
  assert.equal(r.covered, false);
  assert.equal(r.reason, 'REPEATED_PAGE');
  assert.equal(r.items.length, 1);
  const gap = await windowOf('c14', async () => rss([[1, 1], [2, 42]]), NOW - 55 * H);
  assert.equal(gap.reason, 'WINDOW_LIMIT');
  assert.equal(gap.items.length, 1);
  await assert.rejects(windowOf('geektime', async () => '<html>Oops</html>'), /EMPTY_FEED/);
});

test('approved catalogs: REST UTC, dedicated news sitemap, no arbitrary child URLs', async () => {
  for (const id of ['kolhair', 'colbo']) {
    const r = await windowOf(id, async u => {
      assert.equal(new URL(u).pathname, '/wp-json/wp/v2/posts');
      return JSON.stringify([{ link: new URL(u).origin + '/news/123/', date_gmt: '2026-12-12T11:01:00', title: { rendered: 'חדש' } }]);
    });
    assert.equal(r.items[0].pubDate, '2026-12-12T11:01:00Z');
    assert.equal(r.covered, true);
  }
  const r = await windowOf('hayadan', async u => {
    assert.equal(new URL(u).pathname, '/news-sitemap.xml');
    return '<urlset><url><loc>https://www.hayadan.org.il/item</loc><news:publication_date>2026-12-12T15:00:00Z</news:publication_date></url></urlset>';
  });
  assert.equal(r.items.length, 1);
});

test('server still polls its own outlets without relay traffic', async t => {
  const db = await openDb();
  t.after(() => db.close());
  const requests = [];
  const outletState = createOutletState({ db, now: () => NOW });
  await createNewsHarvester({ db, dataDir: __dirname, outletState, delayMs: 0, now: () => NOW,
    sources: [sourceFor('c14'), sourceFor('ynet')], fetchImpl: async u => { requests.push(u); return new Response('<rss></rss>'); } }).poll();
  assert.ok(requests.length);
  assert.ok(requests.every(u => !u.includes('c14')));
  assert.equal((await outletState.get('ynet')).last_ok_at, new Date(NOW).toISOString());
  assert.equal((await outletState.get('c14')).last_ok_at, null);
  assert.equal((await read(db, "SELECT name FROM sqlite_master WHERE name='relay_window'")).length, 0);
});
