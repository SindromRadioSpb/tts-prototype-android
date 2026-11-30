'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { segment } = require('../../db/premium/segmenter.js');
const { parseCsv, stripFooter, stripNiqqud } = require('./lib/benyehuda.js');
const { cfg, data, work, write, price } = require('./generate-benyehuda-luna-context.js');

const cachedDir = path.resolve(process.argv[2]);
const throughput = process.argv.includes('--throughput');
const corpus = new Map(parseCsv(fs.readFileSync(path.join(cachedDir, 'pseudocatalogue.csv'), 'utf8')).rows.map((x) => [String(x.ID), x.path]));
const order = (id) => createHash('sha256').update('luna-cost-probe/' + id).digest('hex');
const wordCount = (s) => (stripNiqqud(s).match(/[\p{L}\p{N}]+/gu) || []).length;
const textFormat = {
  type: 'json_schema', name: 'study_translation', strict: true,
  schema: { type: 'object', additionalProperties: false, required: ['ru'], properties: { ru: { type: 'array', items: { type: 'string' } } } },
};
const instructions = 'Переведи учебный текст с иврита на русский. Верни строго одну непустую русскую строку на каждую строку he, в том же порядке. Сохрани значения, регистр и грамматику. Соседние строки учитывай для связности. Сохраняй имена, числа и факты. Не добавляй примечаний.';
async function provenance(card) {
  const rel = corpus.get(String(card.id)).replace(/^\//, '') + '.txt';
  const local = path.join(cachedDir, 'txt', rel);
  if (fs.existsSync(local)) return fs.readFileSync(local, 'utf8');
  const r = await fetch('https://raw.githubusercontent.com/projectbenyehuda/public_domain_dump/master/txt/' + rel, { signal: AbortSignal.timeout(30000) });
  if (!r.ok) throw Error('Source ' + card.id + ' HTTP ' + r.status);
  return r.text();
}
async function translate(card, key) {
  const original = stripFooter(await provenance(card)).body;
  const lines = segment(original).slice(0, 24).map((row) => row.he);
  const words = wordCount(lines.join(' '));
  if (!words) return { workId: card.id, genre: card.genre, words, skipped: true };
  const started = Date.now();
  const r = await fetch('https://api.openai.com/v1/responses', {
    method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-6-luna', store: false, reasoning: { mode: 'standard', effort: 'medium' },
      instructions, input: JSON.stringify({ title: card.title, he: lines }), max_output_tokens: 4600, text: { format: textFormat },
    }), signal: AbortSignal.timeout(150000),
  });
  const d = await r.json();
  if (!r.ok) throw Error('Translation API HTTP ' + r.status + ' ' + (d.error?.code || ''));
  const raw = d.output?.flatMap((o) => o.content || []).find((p) => p.type === 'output_text')?.text;
  let output = [], parseError;
  try { if (d.status === 'completed' && raw) output = JSON.parse(raw).ru; }
  catch (error) { parseError = error.message; }
  return {
    workId: card.id, genre: card.genre, lines: lines.length, words, input: lines, output, usage: d.usage,
    milliseconds: Date.now() - started, status: d.status, parseError,
    cost: price(d.usage), valid: output.length === lines.length && output.every((s) => s.trim()),
  };
}
(async () => {
  const key = process.env.LP_CONTEXT_OPENAI_KEY;
  if (!key) throw Error('Missing temporary OpenAI key');
  const untranslated = cfg.manifests.flatMap((m) => require(path.join(data, m.file)).works).filter((r) => r.coverage.translation === 'none' && corpus.has(String(r.id)));
  const groups = Map.groupBy(untranslated, (c) => c.orig_language !== 'he' ? 'translations-into-hebrew' : c.genre);
  const choices = [...groups.values()].flatMap((g) => g.sort((a, b) => order(a.id).localeCompare(order(b.id)))
    .slice(throughput ? 2 : 0, throughput ? 12 : 2)).slice(0, 88);
  const started = Date.now();
  const results = await Promise.all(choices.map(async (card) => {
    try { return await translate(card, key); } catch (error) { return { workId: card.id, error: error.message }; }
  }));
  write(path.join(work, throughput ? 'forecast-translation-throughput.json' : 'forecast-translation-probe.json'), results);
  const valid = results.filter((r) => r.valid);
  const sortedTimes = valid.map((r) => r.milliseconds).sort((a, b) => a - b);
  console.log(JSON.stringify({ works: results.length, valid: valid.length, lines: valid.reduce((n, r) => n + r.lines, 0),
    words: valid.reduce((n, r) => n + r.words, 0), costValid: valid.reduce((n, r) => n + r.cost, 0),
    waveMilliseconds: Date.now() - started, medianRequestMs: sortedTimes[Math.floor(sortedTimes.length / 2)],
    costAll: results.reduce((n, r) => n + (r.cost || 0), 0), invalid: results.filter((r) => !r.valid).map(({ workId, error, skipped }) => ({ workId, error, skipped })) }));
})().catch((e) => { console.error(e.message); process.exitCode = 1; });
