// Gemini Transcribe 1 — готовые записи → текст + метки слов (BYOK, браузер→Google).
// Спека: docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md (§6.1).
// Наш сервер не участвует: ключ ученика уходит только в Google заголовком x-goog-api-key.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.TranscribeClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MODEL = 'gemini-transcribe-1';

  function fail(code, message, extra) {
    var e = new Error(message || code);
    e.code = code;
    if (extra) Object.keys(extra).forEach(function (k) { e[k] = extra[k]; });
    return e;
  }

  function parseOffsetMs(s) {
    var m = typeof s === 'string' ? /^(\d+(?:\.\d+)?)s$/.exec(s.trim()) : null;
    return m ? Math.round(Number(m[1]) * 1000) : null;
  }

  // Карта «байтовый офсет UTF-8 → индекс UTF-16», чтобы срезать text по start_index/end_index.
  function byteToCharMap(text) {
    var map = new Map();
    var bytes = 0;
    map.set(0, 0);
    for (var i = 0; i < text.length;) {
      var cp = text.codePointAt(i);
      var units = cp > 0xffff ? 2 : 1;
      bytes += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
      i += units;
      map.set(bytes, i);
    }
    return map;
  }

  function normalizeInteraction(json) {
    var contents = [];
    ((json && json.steps) || []).forEach(function (s) { (s.content || []).forEach(function (c) { contents.push(c); }); });
    var content = contents.find(function (c) { return typeof c.text === 'string' && c.text.trim(); }) || contents[0] || {};
    var text = typeof content.text === 'string' ? content.text : '';
    var map = byteToCharMap(text);
    var words = (content.annotations || []).filter(function (a) { return a && a.type === 'word_info'; }).map(function (a) {
      var cs = map.has(a.start_index) ? map.get(a.start_index) : null;
      var ce = map.has(a.end_index) ? map.get(a.end_index) : null;
      return {
        text: String(a.text || ''),
        start_ms: parseOffsetMs(a.start_offset),
        end_ms: parseOffsetMs(a.end_offset),
        speaker: a.speaker != null ? String(a.speaker) : null,
        char_start: cs,
        char_end: ce,
      };
    });
    var usage = (json && json.usage) || {};
    var audio = (usage.input_tokens_by_modality || []).filter(function (m) { return m && String(m.modality).toLowerCase() === 'audio'; });
    return {
      text: text,
      words: words,
      usage: {
        audioTokens: audio.reduce(function (a, m) { return a + (Number(m.tokens) || 0); }, 0),
        outputTokens: Number(usage.total_output_tokens) || 0,
      },
    };
  }

  function assertAudioIngested(norm, opts) {
    var durationSec = Number(opts && opts.durationSec) || 0;
    // Звук принят (есть аудиотокены), но речи нет — это тишина/музыка, а не отказ: решает вызывающий
    // (transcribeFile даёт NO_SPEECH, только если пусто ВСЁ). Ревью Ф0: тихий хвост ронял всю запись.
    if (!norm || norm.usage.audioTokens === 0) throw fail('AUDIO_NOT_INGESTED', 'Provider did not ingest audio' + (durationSec ? ' (' + durationSec + ' s)' : ''));
  }

  function classifyTranscribeError(status, bodyText) {
    var body = String(bodyText || '');
    if (status === 401 || status === 403 || (status === 400 && /api key/i.test(body))) return { code: 'KEY', retryable: false };
    if (status === 429) return /per day/i.test(body) ? { code: 'QUOTA_DAY', retryable: false } : { code: 'QUOTA', retryable: true };
    // 402: the key's AI Studio project ran out of prepaid credits — every call fails until it is topped up.
    if (status === 402) return { code: 'BILLING', retryable: false };
    if (status === 500 || status === 503) return { code: 'OVERLOADED', retryable: true };
    if (status === 400 && /mime_type|unsupported/i.test(body)) return { code: 'FORMAT', retryable: false };
    return { code: 'OTHER', retryable: false };
  }

  var GL = 'https://generativelanguage.googleapis.com';
  var VOCAB_MAX = 1000;
  var WINDOW_SEC = 900;

  function buildTranscribeRequest(opts) {
    var o = opts || {};
    var mode = { type: 'verbatim' };
    if (o.words !== false) mode.timestamp_granularities = ['word'];
    if (o.speakers) mode.diarization_mode = 'speaker';
    var tc = { language_codes: o.languageCodes || ['he-IL'] };
    var vocab = (o.customVocabulary || []).filter(Boolean).slice(0, VOCAB_MAX);
    if (vocab.length) tc.custom_vocabulary = vocab;
    tc.mode = mode;
    return { model: MODEL, input: [{ type: 'audio', uri: o.fileUri, mime_type: o.mimeType }], generation_config: { transcription_config: tc } };
  }

  async function throwHttp(resp) {
    var body = '';
    try { body = await resp.text(); } catch (_) {}
    var c = classifyTranscribeError(resp.status, body);
    throw fail(c.code, 'HTTP ' + resp.status, { retryable: c.retryable, status: resp.status });
  }

  function sleepOf(deps) { return deps.sleep || function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); }; }

  async function uploadAudio(deps, blob, mimeType) {
    var start = await deps.fetch(GL + '/upload/v1beta/files', {
      method: 'POST',
      headers: {
        'x-goog-api-key': deps.apiKey, 'content-type': 'application/json',
        'X-Goog-Upload-Protocol': 'resumable', 'X-Goog-Upload-Command': 'start',
        'X-Goog-Upload-Header-Content-Length': String(blob.size), 'X-Goog-Upload-Header-Content-Type': mimeType,
      },
      body: JSON.stringify({ file: { display_name: 'linguistpro-transcribe' } }),
    });
    if (!start.ok) await throwHttp(start);
    var upUrl = start.headers.get('x-goog-upload-url');
    if (!upUrl) throw fail('OTHER', 'No upload URL');
    var fin = await deps.fetch(upUrl, { method: 'POST', headers: { 'X-Goog-Upload-Command': 'upload, finalize', 'X-Goog-Upload-Offset': '0' }, body: blob });
    if (!fin.ok) await throwHttp(fin);
    var file = (await fin.json()).file || {};
    var state = file.state;
    var sleep = sleepOf(deps);
    for (var i = 0; state !== 'ACTIVE' && i < 60; i++) {
      if (state === 'FAILED') throw fail('FORMAT', 'File processing failed');
      await sleep(1000);
      var g = await deps.fetch(GL + '/v1beta/' + file.name, { headers: { 'x-goog-api-key': deps.apiKey } });
      if (!g.ok) await throwHttp(g);
      state = (await g.json()).state;
    }
    if (state !== 'ACTIVE') throw fail('OVERLOADED', 'File not ACTIVE in time', { retryable: true });
    return { uri: file.uri, mimeType: mimeType };
  }

  async function transcribeOnce(deps, opts) {
    var resp = await deps.fetch(GL + '/v1beta/interactions', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': deps.apiKey },
      body: JSON.stringify(buildTranscribeRequest(opts)),
    });
    if (!resp.ok) await throwHttp(resp);
    var norm = normalizeInteraction(await resp.json());
    assertAudioIngested(norm, { durationSec: opts.durationSec });
    return norm;
  }

  // Шов по середине перекрытия с допуском: окна могут дать одному слову время по разные стороны
  // шва (±десятки мс). Берём слова обоих окон в зоне [шов−допуск, шов+допуск) и выкидываем копию
  // соседнего окна с тем же текстом и близким временем — слово не теряется и не задваивается.
  var SEAM_TOL_MS = 300;
  function seamKey(text) { return String(text || '').normalize('NFC').replace(/[\u0591-\u05C7]/g, '').replace(/[^\p{L}\p{N}]/gu, ''); }

  function seamOverlap(a, b) {
    if (!seamKey(a.text) || seamKey(a.text) !== seamKey(b.text) ||
        Math.abs(a.start_ms - b.start_ms) > SEAM_TOL_MS ||
        !Number.isFinite(a.end_ms) || !Number.isFinite(b.end_ms)) return 0;
    var shortest = Math.min(a.end_ms - a.start_ms, b.end_ms - b.start_ms);
    var intersection = Math.min(a.end_ms, b.end_ms) - Math.max(a.start_ms, b.start_ms);
    if (shortest <= 0 || intersection < shortest / 2) return 0;
    var union = Math.max(a.end_ms, b.end_ms) - Math.min(a.start_ms, b.start_ms);
    var ratio = intersection / union;
    return ratio >= 0.35 ? ratio : 0;
  }
  function bestSeamMatch(word, options) {
    var best = null, high = 0, other = 0;
    options.forEach(function (candidate) {
      var score = seamOverlap(word, candidate);
      if (score > high) { other = high; high = score; best = candidate; }
      else if (score > other) other = score;
    });
    return best && (other === 0 || high - other >= 0.15) ? best : null;
  }
  function stitchWindowWords(perWindow) {
    var out = [];
    for (var k = 0; k < perWindow.length; k++) {
      var w = perWindow[k];
      var lo = k === 0 ? -Infinity : (w.startSec + perWindow[k - 1].endSec) / 2 * 1000;
      var hi = k === perWindow.length - 1 ? Infinity : (perWindow[k + 1].startSec + w.endSec) / 2 * 1000;
      var prevZone = out.filter(function (x) { return x.start_ms >= lo - SEAM_TOL_MS; });
      var incoming = (w.words || []).filter(function (x) {
        return x.start_ms != null && x.start_ms >= lo - SEAM_TOL_MS && x.start_ms < hi + SEAM_TOL_MS;
      });
      var nearSeam = incoming.filter(function (x) { return x.start_ms < lo + SEAM_TOL_MS; });
      // A repeated word is not a duplicate unless the two source observations
      // support the same occurrence. Keep nonoverlapping and ambiguous timings.
      // Reciprocal matching prevents one old observation erasing multiple words.
      var matched = new Set(nearSeam.filter(function (x) {
        var old = bestSeamMatch(x, prevZone);
        return old && bestSeamMatch(old, nearSeam) === x;
      }));
      incoming.forEach(function (x) { if (!matched.has(x)) out.push(x); });
    }
    return out.sort(function (a, b) { return a.start_ms - b.start_ms; });
  }

  function shiftWords(words, ms) {
    return words.map(function (w) {
      return Object.assign({}, w, { start_ms: w.start_ms == null ? null : w.start_ms + ms, end_ms: w.end_ms == null ? null : w.end_ms + ms });
    });
  }

  // Пилот 2026-12-15: на свежей модели 503 «перегрузка» шли сериями дольше 10 с — повтор через
  // 5 с дважды не спасал. Паузы растут: 10 с, 30 с, 60 с.
  // Ф1.1 (пилот 2026-12-15: окно ждало ~20 мин): бесплатный тариф часто перегружен — повторяем
  // терпеливо, ≈18 мин на окно, и объявляем каждое ожидание, чтобы ученик видел, что происходит.
  var RETRY_DELAYS_MS = [10000, 30000, 60000, 120000, 300000, 600000];

  function aborted() { return fail('ABORTED', 'Stopped', { retryable: false }); }
  function waitFor(deps, ms, signal) {
    if (deps.sleep) return deps.sleep(ms);
    return new Promise(function (resolve, reject) {
      if (signal && signal.aborted) { reject(aborted()); return; }
      var timer = setTimeout(function () { if (signal) signal.removeEventListener('abort', onAbort); resolve(); }, ms);
      function onAbort() { clearTimeout(timer); reject(aborted()); }
      if (signal) signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function withRetry(deps, fn, signal) {
    var delays = deps.retryDelaysMs || RETRY_DELAYS_MS;
    for (var attempt = 0; ; attempt++) {
      if (signal && signal.aborted) throw aborted();
      try { return await fn(); } catch (e) {
        if (signal && signal.aborted) throw aborted();
        if (!e.retryable || attempt >= delays.length) throw e;
        if (deps.onRetryWait) deps.onRetryWait({ attempt: attempt + 1, of: delays.length, delayMs: delays[attempt], code: e.code });
        await waitFor(deps, delays[attempt], signal);
      }
    }
  }

  function chunksOf(deps, u8, o) {
    var durationSec = Number(o.durationSec) || 0;
    var slicer = deps.Mp3Slice || (typeof globalThis !== 'undefined' && globalThis.Mp3Slice);
    var windowsOf = deps.asrWindows || (typeof globalThis !== 'undefined' && globalThis.AsrTranscript && globalThis.AsrTranscript.asrWindows);
    if (!(durationSec > WINDOW_SEC && /mpeg|mp3/i.test(o.mimeType || '') && slicer && windowsOf && u8)) return null;
    var map = slicer.buildFrameMap(u8);
    return slicer.isSliceable(map, durationSec) ? slicer.sliceChunks(u8, windowsOf(durationSec), map) : null;
  }

  // Окна, на которые transcribeFile разрежет запись: ключ докачки (Ф1.1). opts: { bytes, durationSec, mimeType }.
  function windowPlan(deps, opts) {
    var chunks = chunksOf(deps || {}, opts.bytes, opts);
    if (!chunks || chunks.length < 2) return [{ startSec: 0, endSec: Number(opts.durationSec) || 0 }];
    return chunks.map(function (c) { return { startSec: c.startSec, endSec: c.endSec }; });
  }

  // Opt-in file planner: hashes/leases remain owned by the caller. Prepared plans cannot be
  // reused for a different Blob. M4A v1 and the old one-request checkpoint have distinct keys.
  var SHELL_M4A_PLAN = 'm4a-aac-lc-v1', prepared = new WeakMap();
  function recordPlan(o, mode, reason, chunks, legacy) {
    var duration = Number(o.durationSec) || 0;
    var plan = chunks ? chunks.map(function (c) {
      return Object.freeze({ startSec: c.startSec, endSec: c.endSec });
    }) : [Object.freeze({ startSec: 0, endSec: duration })];
    var ticket = Object.freeze({
      plan: Object.freeze(plan), mode: mode, fallbackReason: reason || null,
      checkpointVersion: mode === 'sliced-m4a' ? SHELL_M4A_PLAN : null,
      legacy: legacy || null
    });
    prepared.set(ticket, { blob: o.blob, duration: duration, mime: o.mimeType, chunks: chunks });
    return ticket;
  }
  function isM4a(o) {
    return /^audio\/(?:mp4|m4a|x-m4a)(?:\s*;|$)/i.test(o.mimeType || '') || /\.m4a$/i.test(o.fileName || (o.blob && o.blob.name) || '');
  }
  async function prepareWindowPlan(deps, o) {
    deps = deps || {}; o = o || {};
    var duration = Number(o.durationSec) || 0;
    if (duration <= WINDOW_SEC) return recordPlan(o, 'single', null, null);
    if (isM4a(o)) {
      var lib = deps.AsrM4aSlice || globalThis.AsrM4aSlice;
      var wf = deps.asrWindows || (globalThis.AsrTranscript && globalThis.AsrTranscript.asrWindows);
      if (!lib || !wf) return recordPlan(o, 'single', 'splitter-unavailable', null);
      if (!o.blob) return recordPlan(o, 'single', 'source-unavailable', null);
      try {
        var meta = await lib.inspect(o.blob);
        var mediaDuration = meta.count * meta.delta / meta.scale;
        // At most one AAC frame between browser metadata and the verified timeline.
        if (Math.abs(duration - mediaDuration) > meta.delta / meta.scale)
          return recordPlan(o, 'single', 'duration-mismatch', null);
        var req = wf(mediaDuration);
        if (!Array.isArray(req) || req.length < 2 || req.length > 32)
          return recordPlan(o, 'single', 'window-layout', null);
        var c = req.map(function (w) { return lib.windowBlob(meta, w.startSec, w.endSec); });
        if (c[0].startSec !== 0 || Math.abs(c[c.length - 1].endSec - mediaDuration) > meta.delta / meta.scale ||
            c.some(function(w,i){ return i && !(w.startSec > c[i-1].startSec && w.startSec < c[i-1].endSec && w.endSec > c[i-1].endSec); }))
          return recordPlan(o, 'single', 'window-layout', null);
        return recordPlan(o, 'sliced-m4a', null, c, recordPlan(o, 'single', 'legacy-checkpoint', null));
      } catch (e) {
        return recordPlan(o, 'single', e && e.code === 'M4A_SLICE_UNSUPPORTED' ? 'unsupported-m4a-layout' : 'm4a-metadata-read-failed', null);
      }
    }
    if (/mpeg|mp3/i.test(o.mimeType || '')) {
      var mp3 = chunksOf(deps, o.bytes || (o.blob && new Uint8Array(await o.blob.arrayBuffer())), o);
      if (mp3 && mp3.length >= 2) return recordPlan(o, 'sliced-mp3', null, mp3);
    }
    return recordPlan(o, 'single', 'unsupported-format', null);
  }

  // opts.doneWindows — готовые окна прошлого захода (по индексу, слова уже в абсолютном времени): не запрашиваются.
  // opts.onWindowDone — после каждого нового окна; opts.signal — «Остановить». Ошибка несёт doneWindows и windowCount.
  async function transcribeFile(deps, opts) {
    var o = opts || {};
    var durationSec = Number(o.durationSec) || 0;
    var progress = o.onProgress || function () {};
    var signal = o.signal || null;
    var done = Array.isArray(o.doneWindows) ? o.doneWindows : [];
    var net = signal ? Object.assign({}, deps, { fetch: function (url, init) { return deps.fetch(url, Object.assign({}, init, { signal: signal })); } }) : deps;
    var storedPlan = o.preparedPlan && prepared.get(o.preparedPlan);
    if (o.preparedPlan && (!storedPlan || storedPlan.blob !== o.blob || storedPlan.duration !== durationSec || storedPlan.mime !== o.mimeType))
      throw fail('WINDOW_PLAN_MISMATCH', 'Window plan does not match this source file');
    var needsBytes = !storedPlan && durationSec > WINDOW_SEC && /mpeg|mp3/i.test(o.mimeType || '');
    var chunks = storedPlan ? storedPlan.chunks : (needsBytes ? chunksOf(deps, new Uint8Array(await o.blob.arrayBuffer()), o) : null);
    var call = async function (blob, dur, mimeType) {
      var up = await withRetry(deps, function () { return uploadAudio(net, blob, mimeType || o.mimeType); }, signal);
      return withRetry(deps, function () { return transcribeOnce(net, Object.assign({}, o, { fileUri: up.uri, mimeType: up.mimeType, durationSec: dur })); }, signal);
    };
    var ready = function (w) { return w && Array.isArray(w.words); };
    if (!chunks || chunks.length < 2) {
      progress({ window: 0, windows: 1 });
      var one;
      if (ready(done[0])) one = { text: done[0].words.map(function (w) { return w.text; }).join(' '), words: done[0].words };
      else {
        try { one = await call(o.blob, durationSec); }
        catch (e) { e.doneWindows = [null]; e.windowCount = 1; throw e; }
        if (o.onWindowDone) await o.onWindowDone({ index: 0, windows: 1, startSec: 0, endSec: durationSec, words: one.words });
      }
      if (!one.words.length && !one.text.trim()) throw fail('NO_SPEECH', 'No speech recognized');
      return { text: one.text, words: one.words, windows: 1 };
    }
    var per = chunks.map(function () { return null; });
    for (var k = 0; k < chunks.length; k++) {
      var c = chunks[k];
      if (ready(done[k])) { per[k] = { startSec: c.startSec, endSec: c.endSec, words: done[k].words }; continue; }
      progress({ window: k, windows: chunks.length });
      var n;
      try { n = await call(c.blob || new Blob([c.bytes], { type: o.mimeType }), c.endSec - c.startSec, c.blob && c.blob.type); }
      catch (e) { e.doneWindows = per.slice(); e.windowCount = chunks.length; throw e; }
      // char_start/char_end относятся к тексту окна; после шва текст собирается из слов заново.
      per[k] = { startSec: c.startSec, endSec: c.endSec, words: shiftWords(n.words, Math.round(c.startSec * 1000)).map(function (w) { return Object.assign(w, { char_start: null, char_end: null }); }) };
      if (o.onWindowDone) await o.onWindowDone({ index: k, windows: chunks.length, startSec: c.startSec, endSec: c.endSec, words: per[k].words });
    }
    var words = stitchWindowWords(per);
    if (!words.length) throw fail('NO_SPEECH', 'No speech in any window');
    return { text: words.map(function (w) { return w.text; }).join(' '), words: words, windows: chunks.length };
  }

  return {
    MODEL: MODEL,
    buildTranscribeRequest: buildTranscribeRequest,
    uploadAudio: uploadAudio,
    transcribeOnce: transcribeOnce,
    transcribeFile: transcribeFile,
    windowPlan: windowPlan,
    prepareWindowPlan: prepareWindowPlan,
    RETRY_DELAYS_MS: RETRY_DELAYS_MS,
    stitchWindowWords: stitchWindowWords,
    shiftWords: shiftWords,
    parseOffsetMs: parseOffsetMs,
    normalizeInteraction: normalizeInteraction,
    assertAudioIngested: assertAudioIngested,
    classifyTranscribeError: classifyTranscribeError,
    _fail: fail,
  };
});
