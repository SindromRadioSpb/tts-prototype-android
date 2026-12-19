const { test } = require('node:test');
const assert = require('node:assert/strict');
const L = require('../public/js/live-transcribe-client');

test('buildTokenRequest: single use, 30 minute expiry, setup embedded', () => {
  const setup = L.buildSetup({});
  const r = L.buildTokenRequest(setup, { now: Date.parse('2026-12-15T12:00:00Z') });
  assert.equal(r.uses, 1);
  assert.equal(r.expireTime, '2026-12-15T12:30:00.000Z');
  assert.deepEqual(r.bidiGenerateContentSetup, setup);
  assert.equal(setup.model, 'models/gemini-transcribe-live-1');
  assert.deepEqual(setup.inputAudioTranscription, { languageCodes: ['he-IL'] });
  assert.equal(setup.realtimeInputConfig, undefined);
  assert.deepEqual(L.buildSetup({ pushToTalk: true }).realtimeInputConfig, { automaticActivityDetection: { disabled: true } });
  assert.equal(L.buildSetup({ customVocabulary: Array.from({ length: 1100 }, (_, i) => 't' + i) }).inputAudioTranscription.customVocabulary.length, 1000);
});

test('toPcm16k: 48 kHz -> 16 kHz length and clipping', () => {
  const src = new Float32Array(4800).map((_, i) => Math.sin(i / 10));
  assert.equal(L.toPcm16k(src, 48000).length, 1600);
  const loud = L.toPcm16k(new Float32Array([2, -2, 0]), 16000);
  assert.deepEqual(Array.from(loud), [32767, -32768, 0]);
});

test('reducer: 1011 high demand before final keeps last interim as unconfirmed', () => {
  const r = L.createTranscriptReducer();
  r.apply({ serverContent: { interimInputTranscription: { text: 'וזה שורף' } } });
  r.apply({ serverContent: { interimInputTranscription: { text: 'וזה שורף אותי ואז' } } });
  r.close(1011, 'This model is currently experiencing high demand. Spikes in demand are usually temporary.');
  const out = r.result();
  assert.equal(out.unconfirmed, true);
  assert.equal(out.endReason, 'overloaded');
  assert.equal(out.text, 'וזה שורף אותי ואז');
});

test('reducer: verbatim finals append, normal close is confirmed', () => {
  const r = L.createTranscriptReducer();
  r.apply({ serverContent: { inputTranscription: { text: 'מחר יום חדש,' } } });
  r.apply({ serverContent: { interimInputTranscription: { text: 'מחר יום' } } });
  r.apply({ serverContent: { inputTranscription: { text: 'מחר יום חדש.' } } });
  r.close(1000, '');
  assert.deepEqual(r.result(), { text: 'מחר יום חדש, מחר יום חדש.', finals: ['מחר יום חדש,', 'מחר יום חדש.'], lastInterim: '', unconfirmed: false, endReason: 'normal' });
});

test('classifyClose', () => {
  assert.equal(L.classifyClose(1000, ''), 'normal');
  assert.equal(L.classifyClose(1011, 'high demand'), 'overloaded');
  assert.equal(L.classifyClose(1008, 'token'), 'key');
  assert.equal(L.classifyClose(1011, 'session time limit reached'), 'time_limit');
  assert.equal(L.classifyClose(1006, ''), 'network');
});

test('depleted Google prepayment before setup is final even with a 1011 socket code',async()=>{
  const rejection='Your prepayment credits are depleted. Please go to AI Studio to manage your project';
  assert.equal(L.classifyClose(1011,rejection),'NO_CREDITS');
  assert.equal(L.classifyClose(1008,'Your prepay balance is depleted'),'NO_CREDITS');
  assert.equal(L.classifyClose(1011,'Billing account is disabled'),'BILLING');
  let n=0;
  class NoCredits extends ScriptedWS {
    send(){this.onclose({code:1011,reason:rejection});}
  }
  const opts={setup:L.buildSetup({pushToTalk:true}),onRetry:()=>assert.fail('must not retry')};
  await assert.rejects(L.connectForRecording({fetch:async()=>{n++;return tokenFetch()},WebSocket:NoCredits},opts),{code:'NO_CREDITS'});
  assert.equal(n,1);
  for(const [status,message,code] of [[402,'','BILLING'],[403,rejection,'NO_CREDITS'],[429,rejection,'NO_CREDITS'],[503,rejection,'NO_CREDITS']]){
    await assert.rejects(L.connectForRecording({fetch:async()=>({ok:false,status,json:async()=>({error:{message}})})},opts),{code});
  }
});
test('explicit billing message in the setup frame wins over a generic socket close',async()=>{
  class Billing extends ScriptedWS {
    send(){this.onmessage({data:JSON.stringify({error:{code:402,message:'Your prepayment credits are depleted.'}})});}
  }
  await assert.rejects(L.connectForRecording({fetch:tokenFetch,WebSocket:Billing},{setup:L.buildSetup({})}),{code:'NO_CREDITS'});
});

test('a server close is not proof of overload; retry only before setup with a fresh token',async()=>{
  assert.equal(L.classifyClose(1011,'internal error'),'service');
  assert.equal(L.classifyClose(1011,'quota exceeded'),'QUOTA');
  let calls=0, retries=0;
  class RefuseOnce extends ScriptedWS {
    send(s) {
      if (calls===1) this.onclose({code:1011,reason:'high demand'});
      else super.send(s);
    }
  }
  const session=await L.connectForRecording({fetch:async()=>{calls++;return tokenFetch();},WebSocket:RefuseOnce,retryDelayMs:1},
    {setup:L.buildSetup({pushToTalk:true}),onRetry:()=>retries++});
  assert.equal(calls,2);assert.equal(retries,1);
  ScriptedWS.last.onclose({code:1011,reason:'high demand'});
  assert.equal(calls,2);assert.equal(session.result().endReason,'overloaded');
});
test('a quota refusal, cancellation or second rejection does not start another session',async()=>{
  const probe=async (status,cancel,max)=>{
    const ctrl=new AbortController();
    let calls=0;
    await assert.rejects(L.connectForRecording({fetch:async()=>{calls++;return {ok:false,status};},retryDelayMs:1},
      {signal:ctrl.signal,onRetry(){if(cancel)ctrl.abort();}}));
    assert.equal(calls,max);
  };
  await probe(403,false,1);await probe(429,false,1);await probe(503,true,1);await probe(503,false,2);
});

test('startSession: token minted with header key, WebSocket gets only the token, setup first, end sends audioStreamEnd', async () => {
  const calls = [];
  const sent = [];
  class FakeWS {
    constructor(url) { this.url = url; FakeWS.last = this; setTimeout(() => this.onopen && this.onopen(), 0); }
    send(s) { const m = JSON.parse(s); sent.push(m); if (m.setup) setTimeout(() => this.onmessage({ data: '{"setupComplete":{}}' }), 0); }
    close() {}
  }
  const deps = {
    apiKey: 'SECRET',
    WebSocket: FakeWS,
    fetch: async (url, init) => { calls.push({ url, init }); return { ok: true, status: 200, json: async () => ({ name: 'auth_tokens/abc' }) }; },
  };
  const s = await L.startSession(deps, { setup: L.buildSetup({}) });
  assert.match(calls[0].url, /\/v1beta\/auth_tokens$/);
  assert.equal(calls[0].init.headers['x-goog-api-key'], 'SECRET');
  assert.match(FakeWS.last.url, /BidiGenerateContentConstrained\?access_token=auth_tokens%2Fabc$/);
  assert.ok(!FakeWS.last.url.includes('SECRET'));
  assert.ok(sent[0].setup);
  s.sendPcm(new Int16Array([1, 2]));
  assert.equal(sent[1].realtimeInput.audio.mimeType, 'audio/pcm;rate=16000');
  assert.equal(Buffer.from(sent[1].realtimeInput.audio.data, 'base64').length, 4);
  s.end();
  assert.deepEqual(sent.at(-1), { realtimeInput: { audioStreamEnd: true } });
});

test('review #2: streaming resampler keeps the true 16 kHz rate across 128-sample frames', () => {
  for (const rate of [48000, 44100]) {
    const rs = L.createResampler(rate);
    let total = 0, frames = 0;
    const frame = new Float32Array(128).fill(0.1);
    for (let i = 0; i < rate / 128; i++) { total += rs(frame).length; frames++; }
    const expected = frames * 128 * 16000 / rate; // ≈16 000 per second of input
    assert.ok(Math.abs(total - expected) <= 2, `${rate}: ${total} vs ${expected}`);
  }
});

class ScriptedWS {
  constructor(url) { this.url = url; ScriptedWS.last = this; setTimeout(() => this.onopen && this.onopen(), 0); }
  send(s) { const m = JSON.parse(s); if (m.setup) setTimeout(() => this.onmessage({ data: '{"setupComplete":{}}' }), 0); }
  close(code) { setTimeout(() => this.onclose({ code: code || 1000, reason: '' }), 0); }
}
const tokenFetch = async () => ({ ok: true, status: 200, json: async () => ({ name: 'auth_tokens/t' }) });

test('review #3a: binary final right before a 1011 close is not lost', async () => {
  let ended;
  const done = new Promise(r => { ended = r; });
  await L.startSession({ apiKey: 'k', fetch: tokenFetch, WebSocket: ScriptedWS }, { setup: L.buildSetup({}), onEnd: ended });
  const ws = ScriptedWS.last;
  assert.equal(ws.binaryType, 'arraybuffer');
  const bin = new TextEncoder().encode(JSON.stringify({ serverContent: { inputTranscription: { text: 'מחר יום חדש.' } } })).buffer;
  ws.onmessage({ data: bin });
  ws.onclose({ code: 1011, reason: 'high demand' });
  const r = await done;
  assert.deepEqual(r.finals, ['מחר יום חדש.']);
});

test('review #3b: user Stop before the final keeps the last interim as unconfirmed', async () => {
  let ended;
  const done = new Promise(r => { ended = r; });
  const s = await L.startSession({ apiKey: 'k', fetch: tokenFetch, WebSocket: ScriptedWS }, { setup: L.buildSetup({}), onEnd: ended });
  ScriptedWS.last.onmessage({ data: JSON.stringify({ serverContent: { interimInputTranscription: { text: 'צריך לבדוק' } } }) });
  s.close();
  const r = await done;
  assert.equal(r.endReason, 'stopped');
  assert.equal(r.unconfirmed, true);
  assert.equal(r.text, 'צריך לבדוק');
});
