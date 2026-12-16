const { test } = require('node:test');
const assert = require('node:assert/strict');
const T = require('../public/js/transcribe-client');
const HE = require('./fixtures/transcribe/he-sample-interaction.json');
const YT_EMPTY = require('./fixtures/transcribe/youtube-empty-interaction.json');

test('parseOffsetMs reads provider second strings as integer ms', () => {
  assert.equal(T.parseOffsetMs('0.560s'), 560);
  assert.equal(T.parseOffsetMs('12.08s'), 12080);
  assert.equal(T.parseOffsetMs('x'), null);
  assert.equal(T.parseOffsetMs(undefined), null);
});

test('normalizeInteraction maps real Hebrew word_info with char boundaries', () => {
  const n = T.normalizeInteraction(HE);
  assert.equal(n.words.length, 37);
  assert.equal(n.words[0].text, 'וזה');
  assert.equal(n.words[0].start_ms, 80);
  assert.equal(n.words[0].end_ms, 560);
  for (const w of n.words) assert.equal(n.text.slice(w.char_start, w.char_end), w.text);
  assert.equal(n.usage.audioTokens, 458);
  assert.equal(n.usage.outputTokens, 82);
});

test('byte offsets survive niqqud and 4-byte emoji', () => {
  const text = 'שָׁלוֹם 😀 עוֹלָם';
  const parts = text.split(' ');
  let pos = 0;
  const annotations = parts.map((p, i) => {
    const charStart = text.indexOf(p, pos); pos = charStart + p.length;
    const b0 = Buffer.byteLength(text.slice(0, charStart)), b1 = b0 + Buffer.byteLength(p);
    return { type: 'word_info', text: p, start_index: b0, end_index: b1, start_offset: `${i}.000s`, end_offset: `${i}.500s` };
  });
  const n = T.normalizeInteraction({ steps: [{ content: [{ text, annotations }] }], usage: { input_tokens_by_modality: [{ modality: 'audio', tokens: 50 }], total_output_tokens: 5 } });
  assert.deepEqual(n.words.map(w => text.slice(w.char_start, w.char_end)), parts);
});

test('assertAudioIngested rejects the silent YouTube "success"', () => {
  assert.throws(() => T.assertAudioIngested(T.normalizeInteraction(YT_EMPTY), { durationSec: 60 }), e => e.code === 'AUDIO_NOT_INGESTED');
  assert.doesNotThrow(() => T.assertAudioIngested(T.normalizeInteraction(HE), { durationSec: 18 }));
});

test('classifyTranscribeError names the reason', () => {
  assert.deepEqual(T.classifyTranscribeError(401, '{}'), { code: 'KEY', retryable: false });
  assert.deepEqual(T.classifyTranscribeError(400, '{"error":{"message":"API key not valid"}}'), { code: 'KEY', retryable: false });
  assert.deepEqual(T.classifyTranscribeError(429, 'Quota exceeded for requests per day'), { code: 'QUOTA_DAY', retryable: false });
  assert.deepEqual(T.classifyTranscribeError(429, 'Resource exhausted per minute'), { code: 'QUOTA', retryable: true });
  assert.deepEqual(T.classifyTranscribeError(503, 'overloaded'), { code: 'OVERLOADED', retryable: true });
  assert.deepEqual(T.classifyTranscribeError(400, "Unsupported mime_type '' in audio content."), { code: 'FORMAT', retryable: false });
  assert.deepEqual(T.classifyTranscribeError(418, 'teapot'), { code: 'OTHER', retryable: false });
});

// ---- Task 2: network, request shape, windows ----
function fakeFetch(routes, log) {
  return async (url, init = {}) => {
    log && log.push({ url, init });
    for (const [re, fn] of routes) if (re.test(url)) return fn(url, init);
    throw new Error('unrouted ' + url);
  };
}
const jsonResp = (status, obj, headers = {}) => ({ ok: status < 300, status, headers: { get: k => headers[k.toLowerCase()] ?? null }, json: async () => obj, text: async () => (typeof obj === 'string' ? obj : JSON.stringify(obj)) });

test('buildTranscribeRequest: verbatim + word timestamps, vocabulary capped at 1000', () => {
  assert.deepEqual(T.buildTranscribeRequest({ fileUri: 'u', mimeType: 'audio/mpeg' }), {
    model: 'gemini-transcribe-1',
    input: [{ type: 'audio', uri: 'u', mime_type: 'audio/mpeg' }],
    generation_config: { transcription_config: { language_codes: ['he-IL'], mode: { type: 'verbatim', timestamp_granularities: ['word'] } } },
  });
  const many = Array.from({ length: 1200 }, (_, i) => 'w' + i);
  const r = T.buildTranscribeRequest({ fileUri: 'u', mimeType: 'audio/mpeg', customVocabulary: many });
  assert.equal(r.generation_config.transcription_config.custom_vocabulary.length, 1000);
});

test('transcribeOnce: key only in header, real Hebrew response, YouTube-style empty rejected', async () => {
  const log = [];
  const deps = { apiKey: 'SECRET', fetch: fakeFetch([[/interactions/, () => jsonResp(200, HE)]], log) };
  const n = await T.transcribeOnce(deps, { fileUri: 'u', mimeType: 'audio/mpeg', durationSec: 18 });
  assert.equal(n.words.length, 37);
  assert.equal(log[0].init.headers['x-goog-api-key'], 'SECRET');
  assert.ok(!log[0].url.includes('SECRET'));
  const empty = { apiKey: 'k', fetch: fakeFetch([[/interactions/, () => jsonResp(200, YT_EMPTY)]]) };
  await assert.rejects(T.transcribeOnce(empty, { fileUri: 'u', mimeType: 'audio/mpeg', durationSec: 60 }), e => e.code === 'AUDIO_NOT_INGESTED');
  const quota = { apiKey: 'k', fetch: fakeFetch([[/interactions/, () => jsonResp(429, 'Quota exceeded for requests per day')]]) };
  await assert.rejects(T.transcribeOnce(quota, { fileUri: 'u', mimeType: 'audio/mpeg', durationSec: 60 }), e => e.code === 'QUOTA_DAY' && e.retryable === false);
});

test('uploadAudio: resumable upload then waits for ACTIVE', async () => {
  let polls = 0;
  const deps = { apiKey: 'k', sleep: async () => {}, fetch: fakeFetch([
    [/upload\/v1beta\/files$/, () => jsonResp(200, {}, { 'x-goog-upload-url': 'https://up/1' })],
    [/^https:\/\/up\/1/, () => jsonResp(200, { file: { uri: 'https://f/abc', name: 'files/abc', state: 'PROCESSING' } })],
    [/v1beta\/files\/abc/, () => jsonResp(200, { state: ++polls < 2 ? 'PROCESSING' : 'ACTIVE' })],
  ]) };
  const r = await T.uploadAudio(deps, new Blob([new Uint8Array(10)]), 'audio/mpeg');
  assert.deepEqual(r, { uri: 'https://f/abc', mimeType: 'audio/mpeg' });
  assert.equal(polls, 2);
});

test('stitchWindowWords: overlap word kept once, order strictly increasing', () => {
  const w = (t, s) => ({ text: t, start_ms: s, end_ms: s + 300 });
  const out = T.stitchWindowWords([
    { startSec: 0, endSec: 900, words: [w('a', 100000), w('א', 880000), w('b', 899000)] },
    { startSec: 870, endSec: 1800, words: [w('c', 871000), w('א', 880000), w('b', 899000), w('d', 1000000)] },
  ]);
  // seam = (870 + 900) / 2 = 885 s: window 0 owns < 885 000 ms, window 1 owns >= 885 000 ms.
  assert.deepEqual(out.map(x => x.text), ['a', 'א', 'b', 'd']);
  assert.equal(out.filter(x => x.text === 'א').length, 1);
  for (let i = 1; i < out.length; i++) assert.ok(out[i].start_ms > out[i - 1].start_ms);
});

test('transcribeFile: long mp3 is windowed, words shifted by real chunk start', async () => {
  const slicer = {
    buildFrameMap: () => ({}), isSliceable: () => true,
    sliceChunks: () => [{ startSec: 0, endSec: 900, bytes: new Uint8Array(4) }, { startSec: 870.5, endSec: 1200, bytes: new Uint8Array(4) }],
  };
  let call = 0;
  const win = [
    { steps: [{ content: [{ text: 'א', annotations: [{ type: 'word_info', text: 'א', start_index: 0, end_index: 2, start_offset: '1.000s', end_offset: '1.500s' }] }] }], usage: { input_tokens_by_modality: [{ modality: 'audio', tokens: 9 }], total_output_tokens: 1 } },
    { steps: [{ content: [{ text: 'ב', annotations: [{ type: 'word_info', text: 'ב', start_index: 0, end_index: 2, start_offset: '100.000s', end_offset: '100.400s' }] }] }], usage: { input_tokens_by_modality: [{ modality: 'audio', tokens: 9 }], total_output_tokens: 1 } },
  ];
  const deps = { apiKey: 'k', sleep: async () => {}, Mp3Slice: slicer, asrWindows: () => [], fetch: fakeFetch([
    [/upload\/v1beta\/files$/, () => jsonResp(200, {}, { 'x-goog-upload-url': 'https://up/1' })],
    [/^https:\/\/up\/1/, () => jsonResp(200, { file: { uri: 'https://f/x', name: 'files/x', state: 'ACTIVE' } })],
    [/interactions/, () => jsonResp(200, win[call++])],
  ]) };
  const r = await T.transcribeFile(deps, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 1200 });
  assert.equal(r.windows, 2);
  assert.deepEqual(r.words.map(w => [w.text, w.start_ms]), [['א', 1000], ['ב', 970500]]);
  assert.equal(r.text, 'א ב');
});

test('transcribeOnce failures marked retryable are retried with growing pauses (503 overload)', async () => {
  const pauses = [];
  let n = 0;
  const deps = { apiKey: 'k', sleep: async ms => { pauses.push(ms); }, fetch: fakeFetch([
    [/upload\/v1beta\/files$/, () => jsonResp(200, {}, { 'x-goog-upload-url': 'https://up/1' })],
    [/^https:\/\/up\/1/, () => jsonResp(200, { file: { uri: 'https://f/x', name: 'files/x', state: 'ACTIVE' } })],
    [/interactions/, () => (++n <= 3 ? jsonResp(503, 'overloaded') : jsonResp(200, HE))],
  ]) };
  const r = await T.transcribeFile(deps, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 18 });
  assert.equal(r.words.length, 37);
  assert.deepEqual(pauses, [10000, 30000, 60000]);
});

test('review #4: seam word timed ±20 ms around the cut is kept exactly once', () => {
  const w = (t, s) => ({ text: t, start_ms: s, end_ms: s + 300 });
  const wins = (a, b) => T.stitchWindowWords([
    { startSec: 0, endSec: 900, words: [w('a', 100000), w('גשר', a)] },
    { startSec: 870, endSec: 1800, words: [w('גשר', b), w('d', 1000000)] },
  ]).map(x => x.text);
  assert.deepEqual(wins(884980, 885020), ['a', 'גשר', 'd'], 'was duplicated');
  assert.deepEqual(wins(885020, 884980), ['a', 'גשר', 'd'], 'was lost');
});

test('review #5: a silent window (audio ingested, no speech) does not fail a long job', async () => {
  const slicer = { buildFrameMap: () => ({}), isSliceable: () => true,
    sliceChunks: () => [{ startSec: 0, endSec: 900, bytes: new Uint8Array(4) }, { startSec: 870, endSec: 901, bytes: new Uint8Array(4) }] };
  const silent = { steps: [{ content: [{ text: '' }] }], usage: { input_tokens_by_modality: [{ modality: 'audio', tokens: 775 }], total_output_tokens: 0 } };
  let call = 0;
  const deps = { apiKey: 'k', sleep: async () => {}, Mp3Slice: slicer, asrWindows: () => [], fetch: fakeFetch([
    [/upload\/v1beta\/files$/, () => jsonResp(200, {}, { 'x-goog-upload-url': 'https://up/1' })],
    [/^https:\/\/up\/1/, () => jsonResp(200, { file: { uri: 'https://f/x', name: 'files/x', state: 'ACTIVE' } })],
    [/interactions/, () => jsonResp(200, call++ === 0 ? HE : silent)],
  ]) };
  const r = await T.transcribeFile(deps, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 901 });
  assert.equal(r.words.length, 37);
  const allSilent = { apiKey: 'k', sleep: async () => {}, fetch: fakeFetch([
    [/upload\/v1beta\/files$/, () => jsonResp(200, {}, { 'x-goog-upload-url': 'https://up/1' })],
    [/^https:\/\/up\/1/, () => jsonResp(200, { file: { uri: 'https://f/x', name: 'files/x', state: 'ACTIVE' } })],
    [/interactions/, () => jsonResp(200, silent)],
  ]) };
  await assert.rejects(T.transcribeFile(allSilent, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 30 }), e => e.code === 'NO_SPEECH');
});

// ── Ф1.1: окна с докачкой и длинные повторы ──────────────────────────────────────────────
function oneWord(text, sec) {
  return { steps: [{ content: [{ text, annotations: [{ type: 'word_info', text, start_index: 0, end_index: Buffer.byteLength(text), start_offset: sec + '.000s', end_offset: sec + '.400s' }] }] }], usage: { input_tokens_by_modality: [{ modality: 'audio', tokens: 9 }], total_output_tokens: 1 } };
}
const threeChunks = {
  buildFrameMap: () => ({}), isSliceable: () => true,
  sliceChunks: () => [{ startSec: 0, endSec: 900, bytes: new Uint8Array(4) }, { startSec: 870, endSec: 1770, bytes: new Uint8Array(4) }, { startSec: 1740, endSec: 2000, bytes: new Uint8Array(4) }],
};
function windowedDeps(answers, extra = {}) {
  let call = 0; const calls = [];
  const deps = { apiKey: 'k', sleep: async () => {}, Mp3Slice: threeChunks, asrWindows: () => [], ...extra, fetch: fakeFetch([
    [/upload\/v1beta\/files$/, () => jsonResp(200, {}, { 'x-goog-upload-url': 'https://up/1' })],
    [/^https:\/\/up\/1/, () => jsonResp(200, { file: { uri: 'https://f/x', name: 'files/x', state: 'ACTIVE' } })],
    [/interactions/, () => { calls.push(call); return answers[call++](); }],
  ]) };
  return { deps, calls };
}
const long = { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 2000 };

test('Ф1.1 windowPlan gives the same windows the slicer cuts', () => {
  const plan = T.windowPlan({ Mp3Slice: threeChunks, asrWindows: () => [] }, { ...long, bytes: new Uint8Array(8) });
  assert.deepEqual(plan, [{ startSec: 0, endSec: 900 }, { startSec: 870, endSec: 1770 }, { startSec: 1740, endSec: 2000 }]);
});

test('Ф1.1 finished windows are not requested again and every new window is reported', async () => {
  const { deps, calls } = windowedDeps([() => jsonResp(200, oneWord('ג', 20))]);
  const done = [];
  const r = await T.transcribeFile(deps, { ...long,
    doneWindows: [{ startSec: 0, endSec: 900, words: [{ text: 'א', start_ms: 1000, end_ms: 1400 }] }, { startSec: 870, endSec: 1770, words: [{ text: 'ב', start_ms: 900000, end_ms: 900400 }] }],
    onWindowDone: w => done.push([w.index, w.windows, w.words.map(x => [x.text, x.start_ms])]) });
  assert.equal(calls.length, 1);
  assert.deepEqual(done, [[2, 3, [['ג', 1760000]]]]);
  assert.deepEqual(r.words.map(w => w.text), ['א', 'ב', 'ג']);
});

test('Ф1.1 a window that fails carries the finished ones', async () => {
  const { deps } = windowedDeps([() => jsonResp(200, oneWord('א', 1)), () => jsonResp(400, 'bad')]);
  await assert.rejects(T.transcribeFile(deps, long), e => {
    assert.equal(e.windowCount, 3);
    assert.equal(e.doneWindows.filter(Boolean).length, 1);
    assert.deepEqual(e.doneWindows[0].words.map(w => w.text), ['א']);
    return true;
  });
});

test('Ф1.1 long retries: six growing pauses, each announced first', async () => {
  const pauses = [], waits = [];
  const answers = Array.from({ length: 6 }, () => () => jsonResp(503, 'overloaded')).concat([() => jsonResp(200, HE)]);
  const { deps } = windowedDeps(answers, { sleep: async ms => { pauses.push(ms); }, onRetryWait: w => waits.push([w.attempt, w.of, w.delayMs, w.code]) });
  await T.transcribeFile(deps, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 18 });
  assert.deepEqual(pauses, [10000, 30000, 60000, 120000, 300000, 600000]);
  assert.deepEqual(waits[3], [4, 6, 120000, 'OVERLOADED']);
});

test('Ф1.1 the daily quota stops at once', async () => {
  let n = 0;
  const { deps } = windowedDeps([() => { n++; return jsonResp(429, 'Quota exceeded for requests per day'); }]);
  await assert.rejects(T.transcribeFile(deps, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 18 }), e => e.code === 'QUOTA_DAY' && !e.retryable);
  assert.equal(n, 1);
});

test('Ф1.1 Stop during a retry pause ends the wait without another request', async () => {
  const ctrl = new AbortController();
  let n = 0;
  const { deps } = windowedDeps(Array.from({ length: 7 }, () => () => { n++; return jsonResp(503, 'x'); }), {
    sleep: undefined, onRetryWait: () => setTimeout(() => ctrl.abort(), 5) });
  const t0 = Date.now();
  await assert.rejects(T.transcribeFile(deps, { blob: new Blob([new Uint8Array(8)]), mimeType: 'audio/mpeg', durationSec: 18, signal: ctrl.signal }), e => e.code === 'ABORTED');
  assert.equal(n, 1);
  assert.ok(Date.now() - t0 < 2000);
});

// Live run 2026-12-16: a key whose AI Studio project ran out of prepaid credits answers 402 to every call.
// Retrying cannot help; the person has to top up or use another key — it is named, not «try again».
test('402 prepayment depleted is BILLING, not retryable', () => {
  const r = T.classifyTranscribeError(402, '{"error":{"code":402,"message":"Your prepayment credits are depleted.","status":"RESOURCE_EXHAUSTED"}}');
  assert.deepEqual(r, { code: 'BILLING', retryable: false });
});

test('checkpoint is awaited before another provider request', async () => {
  const { deps, calls } = windowedDeps([1, 40, 40].map(sec => () => jsonResp(200, oneWord('word', sec))));
  let release, arrived;
  const checkpoint = new Promise(resolve => { release = resolve; });
  const first = new Promise(resolve => { arrived = resolve; });
  const work = T.transcribeFile(deps, { ...long, async onWindowDone(win) {
    if (win.index !== 0) return;
    arrived();
    await checkpoint;
  } });
  try {
    await first;
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(calls.length, 1);
  } finally { release(); }
  const result = await work;
  assert.equal(calls.length, 3);
  assert.equal(result.windows, 3);
});

test('single-window completion waits for checkpoint; a rejection propagates', async () => {
  const { deps, calls } = windowedDeps([() => jsonResp(200, oneWord('word', 1))]);
  const err = new Error('checkpoint write failed');
  await assert.rejects(T.transcribeFile(deps, { ...long, durationSec: 25, async onWindowDone() {
    await Promise.resolve();
    throw err;
  } }), e => e === err);
  assert.equal(calls.length, 1);
});

function seamReading(start,end,text='כן') {
  return {steps:[{content:[{text,annotations:[{type:'word_info',text,start_index:0,
    end_index:Buffer.byteLength(text),start_offset:(start/1000).toFixed(3)+'s',end_offset:(end/1000).toFixed(3)+'s'}]}]}],
    usage:{input_tokens_by_modality:[{modality:'audio',tokens:9}],total_output_tokens:1}};
}

async function checkSeamResume(left,right,expected) {
  const Mp3Slice={...threeChunks,sliceChunks:()=>[
    {startSec:0,endSec:900,bytes:new Uint8Array(4)},
    {startSec:870,endSec:1100,bytes:new Uint8Array(4)},
  ]};
  const src={...long,durationSec:1100};
  const first=()=>jsonResp(200,seamReading(...left));
  const second=()=>jsonResp(200,seamReading(right[0]-870000,right[1]-870000));
  const fresh=windowedDeps([first,second],{Mp3Slice});
  const done=[];
  const uninterrupted=await T.transcribeFile(fresh.deps,{...src,onWindowDone:w=>done.push(w)});
  assert.equal(fresh.calls.length,2);
  assert.equal(done.length,2);
  const resumed=windowedDeps([second],{Mp3Slice});
  const resumedDone=[];
  const continued=await T.transcribeFile(resumed.deps,{...src,doneWindows:[done[0]],onWindowDone:w=>resumedDone.push(w)});
  const times=r=>r.words.map(({text,start_ms,end_ms})=>[text,start_ms,end_ms]);
  assert.equal(resumed.calls.length,1);
  assert.deepEqual(resumedDone.map(w=>w.index),[1]);
  assert.deepEqual(times(continued),times(uninterrupted));
  assert.deepEqual(times(uninterrupted),expected.map(pair=>['כן',...pair]));
}

test('seam: two actual short repetitions stay distinct and resume does not request a stored window', async()=>{
  await checkSeamResume([884920,885005],[885075,885160],[[884920,885005],[885075,885160]]);
});

test('seam: a single jittered token collapses in fresh and resumed runs',async()=>{
  await checkSeamResume([884930,885020],[884950,885035],[[884930,885020]]);
});

test('seam: one overlapping observation collapses once without swallowing a second token',()=>{
  const word=(start_ms,end_ms)=>({text:'כן',start_ms,end_ms});
  const words=T.stitchWindowWords([
    {startSec:0,endSec:900,words:[word(884930,885020)]},
    {startSec:870,endSec:1100,words:[word(884950,885035),word(885075,885160)]},
  ]);
  assert.deepEqual(words.map(w=>[w.start_ms,w.end_ms]),[[884930,885020],[885075,885160]]);
});

test('seam: conflicting or ambiguous observations are not treated as a certain duplicate',()=>{
  const w=(text,start_ms,end_ms)=>({text,start_ms,end_ms});
  const windows=(a,b)=>[{startSec:0,endSec:900,words:a},{startSec:870,endSec:1100,words:b}];
  assert.equal(T.stitchWindowWords(windows([w('כן',884930,885020)],[w('כאן',884950,885035)])).length,2);
  const notCertain=T.stitchWindowWords(windows([w('כן',884930,885020)],
    [w('כן',884938,885028),w('כן',884940,885030)]));
  assert.equal(notCertain.length,3);
});
