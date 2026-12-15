// AudioWorklet для live-transcribe-client.js: отдаёт в port копию Float32-кадров канала 0.
// Ресемплинг к 16 кГц и упаковка в PCM16 — на главном потоке (LiveTranscribeClient.toPcm16k).
class LpPcmCapture extends AudioWorkletProcessor {
  process(inputs) {
    var ch = inputs[0] && inputs[0][0];
    if (ch && ch.length) this.port.postMessage(new Float32Array(ch));
    return true;
  }
}
registerProcessor('lp-pcm-capture', LpPcmCapture);
