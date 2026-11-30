'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { loadClient } = require('./build-modern-release.js');
const { validateOutput } = require('../../ingest/wordGlossCtx.js');

const data = path.resolve('public/data/benyehuda');
const work = path.resolve('.tmp/benyehuda-luna-context');
const source = 'https://linguistpro.kolosei.com/data/benyehuda/';
const model = 'gpt-6-luna';
const from = 12;
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const cfg = read(path.join(data, 'corpus-catalog-v' + from + '.json'));
const idx = read(path.join(data, cfg.index_file));
const release = read(path.join(data, cfg.release_manifest));
const eligible = idx.ready.filter((c) => !c.word_gloss_ai?.rows);
const retained = new Map(release.retained_works.map((w) => [String(w.work_id), w]));
const client = loadClient();

function write(file, value) {
  const bytes = Buffer.from(JSON.stringify(value));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.pending';
  fs.writeFileSync(temp, bytes);
  fs.renameSync(temp, file);
  return { sha256: sha(bytes), bytes: bytes.length };
}
function baseline(card) {
  const prior = retained.get(String(card.id));
  if (card.toc_file || !prior || prior.body !== card.file || !prior.sha256) throw Error('Unexpected edition ' + card.id);
  return { file: card.file, sha256: prior.sha256 };
}
async function fetchBaseline(card) {
  const prior = baseline(card);
  const file = path.join(work, 'baseline', prior.file);
  if (fs.existsSync(file) && sha(fs.readFileSync(file)) === prior.sha256) return;
  const res = await fetch(source + prior.file, { signal: AbortSignal.timeout(30000) });
  if (!res.ok) throw Error(prior.file + ' HTTP ' + res.status);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (sha(bytes) !== prior.sha256) throw Error('Unexpected body hash ' + prior.file);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, bytes);
}
async function parallel(items, count, run) {
  let next = 0;
  await Promise.all(Array.from({ length: count }, async () => {
    while (next < items.length) await run(items[next++]);
  }));
}
function sourceRows(card) {
  const saved = baseline(card);
  const bytes = fs.readFileSync(path.join(work, 'baseline', saved.file));
  if (sha(bytes) !== saved.sha256) throw Error('Changed baseline ' + card.id);
  const bundle = JSON.parse(bytes);
  const text = bundle.library.texts[0];
  if (String(text.corpus.byehuda_id) !== String(card.id) || text.rows.length !== card.segments || text.word_gloss_ai_layer?.rows?.length) throw Error('Unexpected source rows ' + card.id);
  const rows = text.rows.map((r, i) => {
    const payload = client.rowPayloadFromData(r);
    if (!payload) return null;
    return { order: Number(r.order_index ?? i), i, he: r.hebrew_niqqud || r.hebrew_plain || payload.he,
      ru: payload.ru.replace(/\s*\[Примечание:.*$/, ''), key: payload.key, words: Array.from(payload.words, (w) => w.w) };
  });
  return { rows, text, bundle };
}
function pack(rows, title) {
  const chunks = [];
  let current = [], words = 0;
  for (const row of rows.filter(Boolean)) {
    if (current.length && (words + row.words.length > 185 || current.length >= 22)) {
      chunks.push(current);
      current = [];
      words = 0;
    }
    current.push(row);
    words += row.words.length;
  }
  if (current.length) chunks.push(current);
  return chunks.map((chunk) => {
    const first = chunk[0].i, last = chunk.at(-1).i;
    return { title, before: rows[first - 1]?.he || '', after: rows[last + 1]?.he || '', rows: chunk };
  });
}
const instructions = [
  'Ты лексикограф учебного иврита. Дай русские глоссы для каждого элемента words в исходном порядке, строго одна на токен, даже для частиц, имён и чисел. Используй написанную форму в данном предложении, окружающий контекст и русский перевод как подсказку.',
  'Учитывай лицо, число, род, время, притяжательный суффикс и смысл приставок, когда они меняют перевод. Примеры: שֶׁשָּׁמַעְתִּי — что я слышал, מֵאִשְׁתִּי — от моей жены. Имена транскрибируй по-русски. 1–5 русских слов на глоссу, без иврита, без комментариев. Только если форма нечитаема, дай "?".',
  'Устойчивые сочетания дополнительно запиши в mwe с естественным русским переводом, from и to — включительные индексы words с нуля. Если сочетаний нет, верни пустой массив. Для каждой строки верни тот же i. before и after даны только для контекста.',
].join('\n');
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });
const array = (items) => ({ type: 'array', items });
const string = { type: 'string' }, integer = { type: 'integer' };
const schema = obj({ rows: array(obj({ i: integer, glosses: array(string), mwe: array(obj({ from: integer, to: integer, gloss: string })) })) });

function request(job) {
  const { title, before, after, rows } = job;
  const input = JSON.stringify({ title, before, after, rows: rows.map(({ i, he, ru, words }) => ({ i, he, ru, words })) });
  const count = rows.reduce((n, r) => n + r.words.length, 0);
  return { model, store: false, reasoning: { mode: 'standard', effort: 'medium' },
    max_output_tokens: Math.min(24000, 1700 + 13 * count),
    instructions, input, text: { format: { type: 'json_schema', name: 'contextual_glosses', strict: true, schema } } };
}
function reservation(body) {
  // One token per UTF-8 byte is an upper bound for the serialized request before fixed framing.
  return ((Buffer.byteLength(JSON.stringify(body)) + 1024) * 0.125 + body.max_output_tokens * 0.50) / 1e6;
}
function price(usage) {
  if (!usage) return null;
  const written = usage.input_tokens_details?.cache_write_tokens || 0;
  const cached = usage.input_tokens_details?.cached_tokens || 0;
  return ((usage.input_tokens - cached - written) * 0.10 + written * 0.125 + cached * 0.01 + usage.output_tokens * 0.50) / 1e6;
}
function makeJobs() {
  const jobs = [];
  let skipped = 0;
  for (const card of eligible) {
    const { rows } = sourceRows(card);
    skipped += rows.filter((r) => !r).length;
    pack(rows, card.title).forEach((job, n) => jobs.push({ ...job, id: card.id + '-' + n }));
  }
  return { jobs, skipped };
}
function resultFile(job) { return path.join(work, 'results', job.id + '.json'); }
function stats(jobs) {
  const totals = { jobs: jobs.length, rows: 0, words: 0, input: 0, output: 0, billedEstimate: 0, completed: 0, doneRows: 0, doneWords: 0, upperBound: 0, failures: 0 };
  for (const j of jobs) {
    const count = j.rows.reduce((n, r) => n + r.words.length, 0);
    totals.rows += j.rows.length;
    totals.words += count;
    totals.upperBound += reservation(request(j));
    if (!fs.existsSync(resultFile(j))) continue;
    const saved = read(resultFile(j));
    if (saved.signature !== sha(JSON.stringify(request(j)))) throw Error('Result does not match input ' + j.id);
    for (const attempt of saved.attempts) {
      totals.input += attempt.usage?.input_tokens || 0;
      totals.output += attempt.usage?.output_tokens || 0;
      totals.billedEstimate += attempt.cost;
    }
    if (saved.rows?.length === j.rows.length) {
      totals.completed++;
      totals.doneRows += j.rows.length;
      totals.doneWords += count;
    } else totals.failures++;
  }
  return totals;
}
function translated(job, data) {
  const content = data.output?.flatMap((item) => item.content || []).find((c) => c.type === 'output_text');
  if (data.status !== 'completed' || !content) throw Error('Incomplete provider output ' + (data.incomplete_details?.reason || data.status));
  const parsed = JSON.parse(content.text);
  const seen = new Set(), duplicates = new Set();
  for (const row of parsed.rows) {
    if (seen.has(row.i)) duplicates.add(row.i);
    seen.add(row.i);
  }
  const unique = parsed.rows.filter((r) => !duplicates.has(r.i));
  const validated = validateOutput(job.rows, { rows: unique.map((r) => ({ ...r, tokens: r.glosses.map((gloss, k) => ({ k, gloss })) })) });
  return validated.rows.filter((r) => !r.glosses.some((g) => g.gloss === '?')).map(({ i, ...result }) => {
    const row = job.rows.find((r) => r.i === i);
    return { order_index: row.order, key: row.key, ...result, model };
  });
}
async function generate(jobs, all, rescue = false) {
  const key = process.env.LP_CONTEXT_OPENAI_KEY;
  if (!key) throw Error('Missing temporary OpenAI key');
  let spend = stats(all).billedEstimate;
  let stopped = false, completed = 0, failed = 0;
  await parallel(jobs, Number(process.env.LP_CONTEXT_CONCURRENCY || 24), async (job) => {
    if (stopped) return;
    const file = resultFile(job);
    const signature = sha(JSON.stringify(request(job)));
    const saved = fs.existsSync(file) ? read(file) : { signature, attempts: [] };
    if (saved.rows?.length === job.rows.length || saved.attempts.length >= (rescue ? 18 : 4)) return;
    const accepted = new Map((saved.rows || []).map((r) => [r.order_index, r]));
    if (!accepted.size && saved.attempts.length === 1 && saved.attempts[0].output) {
      try {
        for (const row of translated(job, { output: saved.attempts[0].output, status: 'completed' })) accepted.set(row.order_index, row);
      } catch (_) {}
    }
    const missing = job.rows.filter((r) => !accepted.has(r.order));
    const pending = { ...job, rows: rescue ? missing.slice(0, 8) : missing };
    const body = request(pending);
    if (rescue) {
      const count = pending.rows.reduce((n, r) => n + r.words.length, 0);
      body.max_output_tokens = Math.max(body.max_output_tokens, 2600 + 24 * count);
      body.instructions += '\nВ старых изданиях эта строка может быть на идише, содержать фамилии, сокращения или опечатки. Переводи идиш по смыслу. Распознавай имена и даты. Если конкретный токен действительно обрывок или неразборчив в источнике, отметь это кратко словами по-русски. Не пропускай ни одной позиции.';
      const input = JSON.parse(body.input);
      for (const row of input.rows) row.numberedWords = row.words.map((word, index) => [index, word]);
      body.input = JSON.stringify(input);
    }
    const cap = reservation(body);
    if (spend + cap > 47) { stopped = true; return; }
    spend += cap;
    let charged = cap;
    const attempt = { rows: pending.rows.map((r) => r.i), rescue };
    try {
      const res = await fetch('https://api.openai.com/v1/responses', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(body), signal: AbortSignal.timeout(180000),
      });
      const d = await res.json();
      if (!res.ok) {
        charged = res.status < 500 ? 0 : cap;
        if (res.status === 401 || res.status === 403 || d.error?.code === 'insufficient_quota') stopped = true;
        throw Error('HTTP ' + res.status + ' ' + (d.error?.code || d.error?.type || ''));
      }
      charged = price(d.usage) ?? cap;
      Object.assign(attempt, { usage: d.usage, providerId: d.id, output: d.output });
      for (const row of translated(pending, d)) accepted.set(row.order_index, row);
      if (accepted.size !== job.rows.length) throw Error('Validated ' + accepted.size + '/' + job.rows.length + ' rows');
      completed++;
    } catch (error) {
      attempt.error = error.message;
      failed++;
      if (failed <= 15 || failed % 25 === 0) console.log(JSON.stringify({ job: job.id, error: error.message }));
    } finally {
      spend += charged - cap;
      saved.rows = Array.from(accepted.values());
      saved.attempts.push({ ...attempt, cost: charged });
      write(file, saved);
      if (completed && completed % 100 === 0) console.log(JSON.stringify({ completed, failed, spend }));
    }
  });
  console.log(JSON.stringify({ ...stats(all), stopped }));
  return stopped;
}
async function main() {
  const mode = process.argv[2];
  if (mode === 'inventory') await parallel(eligible, 12, fetchBaseline);
  const { jobs, skipped } = makeJobs();
  if (mode === 'inventory' || mode === 'status') console.log(JSON.stringify({ works: eligible.length, skipped, ...stats(jobs) }));
  else if (mode === 'pilot') await generate(jobs.filter((j) => /^(101|145|159|107)-0$/.test(j.id)).concat(jobs.filter((j) => j.rows.some((r) => r.words.length > 100)).slice(0, 2)), jobs);
  else if (mode === 'generate' || mode === 'rescue') {
    const rescue = mode === 'rescue';
    for (let round = 0; round < (rescue ? 14 : 4); round++) {
      const prior = stats(jobs);
      if (prior.completed === jobs.length) break;
      if (await generate(jobs, jobs, rescue)) break;
    }
  }
  else throw Error('Use inventory, status, pilot, generate or rescue');
}
if (require.main === module) main().catch((error) => { console.error(error.message); process.exitCode = 1; });
module.exports = { write, sha, read, sourceRows, eligible, baseline, makeJobs, resultFile, stats, price, work, data, cfg, idx, release };
