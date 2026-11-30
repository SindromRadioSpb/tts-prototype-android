'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { parseCsv, stripFooter, stripNiqqud } = require('./lib/benyehuda.js');

const cachedDir = path.resolve(process.argv[2]);
const data = path.resolve('public/data/benyehuda');
const root = require(path.join(data, 'corpus-catalog-v12.json'));
const out = path.resolve('.tmp/benyehuda-luna-context/forecast-source.json');
const rank = (id) => createHash('sha256').update('benyehuda-forecast-2026-11-30/' + id).digest('hex');
const measure = (text) => {
  const body = stripNiqqud(stripFooter(text).body);
  return { chars: body.length, words: (body.match(/[א-ת\p{L}\p{N}]+/gu) || []).length };
};

(async () => {
  const catalog = root.manifests.flatMap((m) => require(path.join(data, m.file)).works).filter((r) => r.coverage.translation === 'none');
  const list = new Map(parseCsv(fs.readFileSync(path.join(cachedDir, 'pseudocatalogue.csv'), 'utf8')).rows.map((r) => [String(r.ID), r.path]));
  const groups = new Map();
  for (const row of catalog) {
    const group = row.orig_language === 'he' ? row.genre : 'translations-into-hebrew';
    if (!groups.has(group)) groups.set(group, { local: [], remote: [], unmatched: 0 });
    const g = groups.get(group), candidate = list.get(String(row.id));
    if (!candidate) { g.unmatched++; continue; }
    const rel = candidate.replace(/^\//, '') + '.txt';
    const file = path.join(cachedDir, 'txt', rel);
    if (fs.existsSync(file)) g.local.push(measure(fs.readFileSync(file, 'utf8')));
    else g.remote.push({ id: row.id, rel, rank: rank(row.id) });
  }
  const plans = [...groups].map(([group, g]) => ({
    group, g, sample: g.remote.sort((a, b) => a.rank.localeCompare(b.rank)).slice(0, Math.max(12, Math.ceil(g.remote.length / 25))),
    measured: [], failed: [],
  }));
  const queue = plans.flatMap((p) => p.sample.map((x) => [p, x]));
  let cursor = 0;
  await Promise.all(Array.from({ length: 20 }, async () => {
    while (cursor < queue.length) {
      const [p, x] = queue[cursor++];
      for (let attempt = 0; attempt < 3; attempt++) {
        try {
          const res = await fetch('https://raw.githubusercontent.com/projectbenyehuda/public_domain_dump/master/txt_stripped/' + x.rel, { signal: AbortSignal.timeout(15000) });
          if (!res.ok) throw Error(String(res.status));
          p.measured.push(measure(await res.text()));
          break;
        } catch (e) { if (attempt === 2) p.failed.push({ id: x.id, error: e.message }); }
      }
    }
  }));
  const values = plans.map(({ group, g, measured, failed }) => {
    const estimates = {};
    for (const field of ['chars', 'words']) {
      const localSum = g.local.reduce((n, x) => n + x[field], 0);
      const mean = measured.reduce((n, x) => n + x[field], 0) / (measured.length || 1);
      const variance = measured.reduce((n, x) => n + (x[field] - mean) ** 2, 0) / Math.max(1, measured.length - 1);
      estimates[field] = {
        total: Math.round(localSum + (g.remote.length + g.unmatched) * mean),
        standardError: Math.round((g.remote.length + g.unmatched) * Math.sqrt(variance / Math.max(1, measured.length))),
      };
    }
    return { group, local: g.local.length, remotePopulation: g.remote.length, unmatched: g.unmatched, sampled: measured.length, failed, ...estimates };
  });
  const summary = {
    works: catalog.length, byGroup: values,
    totals: Object.fromEntries(['words', 'chars'].map((field) => [field, {
      estimate: values.reduce((sum, v) => sum + v[field].total, 0),
      standardError: Math.round(Math.sqrt(values.reduce((sum, v) => sum + v[field].standardError ** 2, 0))),
    }])),
  };
  fs.writeFileSync(out, JSON.stringify(summary, null, 2));
  console.log(JSON.stringify(summary));
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
