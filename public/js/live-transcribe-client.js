// Gemini Transcribe Live 1 — речь ученика в реальном времени (BYOK, браузер→Google).
// Спека: docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md (§6.1).
// Браузер сам выписывает одноразовый токен своим ключом (CORS подтверждён 2026-12-15);
// в URL WebSocket уходит только токен, ключ — только заголовком при выписке.
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.LiveTranscribeClient = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var MODEL = 'models/gemini-transcribe-live-1';
  var GL = 'https://generativelanguage.googleapis.com';
  var WSS_CONSTRAINED = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContentConstrained';
  var VOCAB_MAX = 1000;
  var TARGET_RATE = 16000;

  function buildSetup(opts) {
    var o = opts || {};
    var iat = { languageCodes: o.languageCodes || ['he-IL'] };
    var vocab = (o.customVocabulary || []).filter(Boolean).slice(0, VOCAB_MAX);
    if (vocab.length) iat.customVocabulary = vocab;
    var setup = { model: MODEL, generationConfig: { responseModalities: ['TEXT'] }, inputAudioTranscription: iat };
    if (o.pushToTalk) setup.realtimeInputConfig = { automaticActivityDetection: { disabled: true } };
    return setup;
  }

  function buildTokenRequest(setup, opts) {
    var now = (opts && opts.now) || Date.now();
    var minutes = (opts && opts.expireMinutes) || 30;
    return { uses: 1, expireTime: new Date(now + minutes * 60000).toISOString(), bidiGenerateContentSetup: setup };
  }

  function toPcm16k(float32, inputRate) {
    var ratio = inputRate / TARGET_RATE;
    var n = Math.floor(float32.length / ratio);
    var out = new Int16Array(n);
    for (var i = 0; i < n; i++) {
      var pos = i * ratio, i0 = Math.floor(pos), frac = pos - i0;
      var a = float32[i0], b = i0 + 1 < float32.length ? float32[i0 + 1] : a;
      var v = Math.max(-1, Math.min(1, a + (b - a) * frac));
      out[i] = v < 0 ? Math.round(v * 32768) : Math.round(v * 32767);
    }
    return out;
  }

  // Потоковый ресемплер: AudioWorklet отдаёт кадры по 128 сэмплов; без переноса дробной позиции
  // и хвоста 48 кГц давали 42 вместо 42,67 сэмпла на кадр — речь сжималась на ≈1,6 % (ревью Ф0).
  function createResampler(inputRate) {
    var ratio = inputRate / TARGET_RATE;
    var pos = 0;
    var tail = 0;
    return function (chunk) {
      var out = [];
      while (Math.floor(pos) + 1 < chunk.length) {
        var i0 = Math.floor(pos), frac = pos - i0;
        var a = i0 < 0 ? tail : chunk[i0], b = chunk[i0 + 1];
        var v = Math.max(-1, Math.min(1, a + (b - a) * frac));
        out.push(v < 0 ? Math.round(v * 32768) : Math.round(v * 32767));
        pos += ratio;
      }
      pos -= chunk.length;
      if (chunk.length) tail = chunk[chunk.length - 1];
      return Int16Array.from(out);
    };
  }

  // Google may accept the token request, then refuse setup on the socket
  // with 1011. Preserve the billing reason without exposing provider text.
  function billingReason(reason) {
    var r = String(reason || '');
    if (/prepay(?:ment)? credits? (?:are |is |have been )?depleted|(?:prepay|prepaid) balance (?:is )?(?:depleted|exhausted)|insufficient (?:prepaid )?credits/i.test(r)) return 'NO_CREDITS';
    if (/billing (?:account )?(?:is )?(?:disabled|not enabled|required)|payment required/i.test(r)) return 'BILLING';
    return null;
  }

  function classifyClose(code, reason) {
    var r = String(reason || '');
    if (code === 1000) return 'normal';
    var billing = billingReason(r);
    if (billing) return billing;
    if (/time limit|duration/i.test(r)) return 'time_limit';
    if (/quota|resource.exhausted|rate limit/i.test(r)) return 'QUOTA';
    if (/high demand|overload|capacity exhausted/i.test(r)) return 'overloaded';
    if (code === 1008 || /unauthenticated|invalid api key/i.test(r)) return 'key';
    // RFC 6455 §7.4.1: 1011 alone means an unexpected server condition.
    if (code === 1011 || code === 1012 || code === 1013) return 'service';
    return 'network';
  }

  function createTranscriptReducer() {
    var finals = [];
    var lastInterim = '';
    var endReason = null;
    return {
      apply: function (msg) {
        var sc = (msg && msg.serverContent) || {};
        if (sc.inputTranscription && typeof sc.inputTranscription.text === 'string') {
          finals.push(sc.inputTranscription.text.trim());
          lastInterim = '';
        } else if (sc.interimInputTranscription && typeof sc.interimInputTranscription.text === 'string') {
          lastInterim = sc.interimInputTranscription.text.trim();
        }
      },
      close: function (code, reason) { if (!endReason) endReason = classifyClose(code, reason); },
      // Ученик нажал «Стоп» до окончательного текста: последний промежуточный сохраняется как неподтверждённый.
      closeAs: function (reason) { if (!endReason) endReason = reason; },
      result: function () {
        var text = finals.filter(Boolean).join(' ');
        var unconfirmed = false;
        if (endReason !== 'normal' && lastInterim) {
          text = text ? text + ' ' + lastInterim : lastInterim;
          unconfirmed = true;
        }
        return { text: text, finals: finals.slice(), lastInterim: lastInterim, unconfirmed: unconfirmed, endReason: endReason };
      },
    };
  }

  function base64OfInt16(int16) {
    var bytes = new Uint8Array(int16.buffer, int16.byteOffset, int16.byteLength);
    if (typeof Buffer !== 'undefined') return Buffer.from(bytes).toString('base64');
    var s = '';
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function startSession(deps, opts) {
    var o = opts || {};
    var resp = await deps.fetch(GL + '/v1beta/auth_tokens', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-goog-api-key': deps.apiKey },
      body: JSON.stringify(buildTokenRequest(o.setup)),
      signal: o.signal,
    });
    if (!resp.ok) {
      var e = new Error('TOKEN_HTTP_' + resp.status);
      var billing = null;
      try {
        var failure = await resp.json();
        billing = billingReason(failure && failure.error && failure.error.message);
      } catch (_) {}
      e.code = billing || (resp.status === 402 ? 'BILLING' : resp.status === 429 ? 'QUOTA' :
        resp.status === 401 || resp.status === 403 ? 'KEY' : resp.status >= 500 ? 'service' : 'request');
      throw e;
    }
    var token = await resp.json();
    if (o.signal) o.signal.throwIfAborted();
    var ws = new deps.WebSocket(WSS_CONSTRAINED + '?access_token=' + encodeURIComponent(token.name));
    // Синхронная расшифровка кадров: при Blob и async-обработчике окончательный текст, пришедший
    // прямо перед закрытием, расшифровывался уже после onEnd и терялся (ревью Ф0).
    ws.binaryType = 'arraybuffer';
    var abort = function () { try { ws.close(); } catch (_) {} };
    if (o.signal) o.signal.addEventListener('abort', abort, { once:true });
    var stoppedByUser = false;
    var reducer = createTranscriptReducer();
    var send = function (obj) {
      if (ws.readyState != null && ws.readyState !== 1) throw new Error('LIVE_CLOSED');
      ws.send(JSON.stringify(obj));
    };
    return new Promise(function (resolve, reject) {
      var ready = false;
      ws.onopen = function () {
        if (o.signal && o.signal.aborted) { abort(); return; }
        send({ setup: o.setup });
      };
      ws.onmessage = function (ev) {
        var raw = ev.data;
        if (typeof raw !== 'string') raw = new TextDecoder().decode(raw instanceof ArrayBuffer ? new Uint8Array(raw) : raw);
        var msg;
        try { msg = JSON.parse(raw); } catch (_) { return; }
        if (!ready && msg.error && (billingReason(msg.error.message) || msg.error.code === 402)) {
          reducer.closeAs(billingReason(msg.error.message) || 'BILLING');
          abort();
          return;
        }
        if (msg.setupComplete && !ready) {
          ready = true;
          resolve({
            sendPcm: function (int16) { send({ realtimeInput: { audio: { data: base64OfInt16(int16), mimeType: 'audio/pcm;rate=16000' } } }); },
            activityStart: function () { send({ realtimeInput: { activityStart: {} } }); },
            activityEnd: function () { send({ realtimeInput: { activityEnd: {} } }); },
            end: function () { send({ realtimeInput: { audioStreamEnd: true } }); },
            close: function () { stoppedByUser = true; try { ws.close(1000); } catch (_) {} },
            result: reducer.result,
          });
          return;
        }
        reducer.apply(msg);
        var sc = msg.serverContent || {};
        if (sc.interimInputTranscription && o.onInterim) o.onInterim(sc.interimInputTranscription.text);
        if (sc.inputTranscription && o.onFinal) o.onFinal(sc.inputTranscription.text);
        if (sc.turnComplete && o.onTurnComplete) o.onTurnComplete();
      };
      ws.onclose = function (ev) {
        if (o.signal) o.signal.removeEventListener('abort', abort);
        if (stoppedByUser && ev && ev.code === 1000) reducer.closeAs('stopped');
        else reducer.close(ev && ev.code, ev && ev.reason);
        if (!ready) { var err = new Error('LIVE_CLOSED_BEFORE_SETUP'); err.code = reducer.result().endReason; reject(err); return; }
        if (o.onEnd) o.onEnd(reducer.result());
      };
      ws.onerror = function () {};
    });
  }

  // Only retry a failed handshake. Each attempt needs a new single-use token.
  // The caller still owns the microphone and has not started it yet.
  async function connectForRecording(deps, opts) {
    var o = opts || {}, signal = o.signal;
    try { return await startSession(deps, o); }
    catch (error) {
      if (signal && signal.aborted) throw error;
      if (!['overloaded', 'service', 'network'].includes(error.code)) throw error;
      if (o.onRetry) o.onRetry(error.code);
      await new Promise(function (resolve, reject) {
        var timer = setTimeout(function () {
          if (signal) signal.removeEventListener('abort', stop);
          resolve();
        }, deps.retryDelayMs == null ? 1200 + Math.random()*600 : deps.retryDelayMs);
        function stop() { clearTimeout(timer); reject(signal.reason); }
        if (signal) {
          if (signal.aborted) stop();
          else signal.addEventListener('abort', stop, {once:true});
        }
      });
      if (signal) signal.throwIfAborted();
      return startSession(deps, o);
    }
  }

  async function startMicrophone(session, opts) {
    var ctx = (opts && opts.audioContext) || new AudioContext();
    var stream = opts && opts.stream || await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
    await ctx.audioWorklet.addModule((opts && opts.workletUrl) || '/js/live-pcm-worklet.js');
    var source = ctx.createMediaStreamSource(stream);
    var node = new AudioWorkletNode(ctx, 'lp-pcm-capture');
    var pending = [];
    var pendingLen = 0;
    var resample = createResampler(ctx.sampleRate);
    node.port.onmessage = function (ev) {
      var pcm = resample(ev.data);
      pending.push(pcm); pendingLen += pcm.length;
      if (pendingLen >= 1600) {
        var joined = new Int16Array(pendingLen), off = 0;
        pending.forEach(function (p) { joined.set(p, off); off += p.length; });
        pending = []; pendingLen = 0;
        session.sendPcm(joined);
      }
    };
    source.connect(node);
    return {
      stop: function () {
        node.port.onmessage = null;
        try { source.disconnect(); node.disconnect(); } catch (_) {}
        pending.forEach(function (p) { session.sendPcm(p); });
        pending = [];
        stream.getTracks().forEach(function (t) { t.stop(); });
        if (!(opts && opts.audioContext)) ctx.close();
      },
    };
  }

  return {
    MODEL: MODEL,
    WSS_CONSTRAINED: WSS_CONSTRAINED,
    buildSetup: buildSetup,
    buildTokenRequest: buildTokenRequest,
    toPcm16k: toPcm16k,
    createResampler: createResampler,
    classifyClose: classifyClose,
    createTranscriptReducer: createTranscriptReducer,
    startSession: startSession,
    connectForRecording: connectForRecording,
    startMicrophone: startMicrophone,
  };
});
