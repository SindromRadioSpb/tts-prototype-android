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

test('midnight recovery: hourly PC → durable outbox → relay HTTP → live day, no edition rewrite', async t => {
  const express = require('express');
  const { createRelayIntake } = require('../news/newsRelayIntake');
  const { createRelayAuth } = require('../news/newsRelayAuth');
  const { createNewsIndex } = require('../db/newsIndex');
  const { createNewsList } = require('../db/newsList');
  const { pushPending } = require('../news/harvest/newsRelayClient');
  const { mountNewsRoutes } = require('../news/newsRoutes');
  const pc = await openDb(), db = await openDb();
  const exec = (d, sql) => new Promise((ok, no) => d.exec(sql, e => e ? no(e) : ok()));
  const time = Date.parse('2026-12-13T00:10:00+02:00'), now = () => time;
  const published = '2026-12-12T21:55:00.000Z';
  await exec(pc, `CREATE TABLE relay_window (feed TEXT PRIMARY KEY, through_ms INTEGER NOT NULL);
    INSERT INTO relay_window VALUES ('https://www.c14.co.il/feed/', ${time - 4 * H})`);
  const source = sourceFor('c14');
  const h = createNewsHarvester({ db: pc, dataDir: __dirname, homeRecovery: true, sources: [source], now, delayMs: 0,
    fetchImpl: async url => {
      if (url.endsWith('/robots.txt')) return new Response('');
      if (url === source.feeds[0].url) return new Response(rss([[73, 0], [50, 50]]).replace(new Date(NOW).toUTCString(), new Date(published).toUTCString()));
      return new Response('<html></html>');
    } });
  assert.equal((await h.poll()).outlets.c14.new, 1);
  const index = createNewsIndex({ db, now }), outletState = createOutletState({ db, now }), relayAuth = createRelayAuth({ db, now });
  const app = express();
  mountNewsRoutes(app, { repo: {}, list: createNewsList({ db, now }), outletState, relayAuth, resolveUser: async () => null,
    relayIntake: createRelayIntake({ db, outletState, index, now }) });
  const server = await new Promise(ok => { const s = app.listen(0, '127.0.0.1', () => ok(s)); });
  t.after(() => { server.close(); db.close(); pc.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const day = async d => (await (await fetch(origin + '/api/news/list?day=' + d)).json()).items;
  const { key } = await relayAuth.issue('test PC', 'owner');
  await exec(db, `INSERT INTO news_editions(edition_id,day,slot,trigger,status,closed_at) VALUES
    ('closed','2026-12-12','late','schedule','published','2026-12-12T20:00:00Z')`);
  const before = await read(db, 'SELECT * FROM news_editions');
  const send = () => pushPending({ db: pc, now, origin, key, outletId: 'c14', harvestedAt: new Date(time).toISOString(), sleep: async () => {} });
  assert.equal((await send()).accepted, 1);
  const prev = await day('2026-12-12');
  assert.equal(prev.length, 1);
  assert.equal(prev[0].published_at, published);
  assert.equal(prev[0].edition_slot, null);
  assert.equal((await day('2026-12-13')).length, 0);
  assert.equal((await day('2026-12-12&edition=late')).length, 0);
  assert.equal((await h.poll()).outlets.c14.new, 0);
  assert.equal((await send()).accepted, 0);
  assert.deepEqual(await read(db, 'SELECT * FROM news_editions'), before);
  assert.deepEqual(await read(db, 'SELECT first_seen_at FROM news_harvest_items'), [{ first_seen_at: new Date(time).toISOString() }]);
  assert.equal(await index.prune(time + 45 * 24 * H - 1), 0);
  assert.equal(await index.prune(time + 46 * 24 * H), 1);
});

test('ordinary, future, malformed, and out-of-window relay timestamps cannot backdate a card', async t => {
  const { createRelayIntake } = require('../news/newsRelayIntake');
  const { createNewsIndex } = require('../db/newsIndex');
  const { pilotBatch } = require('./helpers/newsRelayFixture.cjs');
  const db = await openDb();
  t.after(() => db.close());
  const time = Date.parse('2026-07-15T00:10:00+03:00'), now = () => time, at = new Date(time).toISOString();
  const index = createNewsIndex({ db, now });
  const intake = createRelayIntake({ db, outletState: createOutletState({ db, now }), index, now });
  const batch = pilotBatch({ harvestedAt: at });
  const pub = new Date(time - H).toISOString();
  const stamps = [pub, pub, new Date(time - 37 * H).toISOString(), new Date(time + 25 * H).toISOString(), 'bad', '2026-06-31T20:55:00.000Z'];
  batch.items = stamps.map((feed_pub_at, i) => ({ ...batch.items[i], feed_pub_at, first_seen_at: at, recovered: i !== 1 }));
  await intake.accept('test', batch);
  const rows = await read(db, 'SELECT day, body_until FROM news_index ORDER BY url');
  assert.deepEqual(rows.map(r => r.day), ['2026-07-14', ...Array(5).fill('2026-07-15')]);
  assert.equal(rows[0].body_until, new Date(time + 45 * 24 * H).toISOString());
  const again = { ...batch, batch_id: 'c'.repeat(64), items: [{ ...batch.items[1], recovered: true }] };
  assert.equal((await intake.accept('test', again)).kept, 1);
  await index.backfill();
  assert.deepEqual(await read(db, 'SELECT day, body_until FROM news_index ORDER BY url'), rows);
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
