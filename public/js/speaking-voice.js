(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const {t} = SpeakingCopy;
  let current, url;
  const note = key => $('voiceNote').textContent = t(key);
  const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
  function idle() {
    for (const id of ['live','mentor','saved','easy','hard','line','single','around','hear']) $(id).disabled=false;
    $('mic').removeAttribute('data-active');
    $('record').textContent = t('record');
    $('draft').readOnly = false;
    $('compare').disabled = false;
  }
  function discard() {
    $('audio').pause();
    $('audio').removeAttribute('src');
    $('audio').load();
    $('audio').hidden = $('discard').hidden = true;
    if (url) URL.revokeObjectURL(url);
    url = null;
  }
  function release(a) {
    clearTimeout(a.deadline);
    clearInterval(a.tick);
    try { a.pump?.stop(); } catch (_) {}
    if (a.recorder?.state === 'recording') a.recorder.stop();
    stopTracks(a.stream);
    if (a.context && a.context.state !== 'closed') a.context.close().catch(()=>{});
  }
  function reset() {
    const a = current;
    current = null;
    if (a) {
      a.cancel.abort();
      clearTimeout(a.finish);
      release(a);
    }
    idle();
    discard();
    $('key').value = $('draft').value = $('comparison').textContent = '';
    $('textAnswer').open = $('cloud').open = false;
    note('private');
  }
  function finish(a, error) {
    if (a !== current) return;
    clearTimeout(a.finish);
    current = null;
    a.cancel.abort();
    idle();
    if (a.cloud) {
      const result = a.session?.result();
      const text = [...(result?.finals || []),result?.lastInterim || ''].join(' ').trim();
      $('draft').value = text;
      $('textAnswer').open = true;
      note(error || !text || result?.lastInterim ? 'liveError' : 'verify');
    } else note(error ? 'micError' : 'listenBack');
  }
  function stop(error = false) {
    const a = current;
    if (!a || a.stopping) return;
    if (!a.recorder) { reset(); return; }
    a.stopping = true;
    release(a);
    $('record').textContent = t('wait');
    if (a.cloud && !error) {
      try { a.session.activityEnd(); } catch (_) { error = true; }
    }
    // Allow the tail transcript and the last MediaRecorder blob to arrive.
    a.failed = error;
    a.finish = setTimeout(()=>finish(a,error),a.cloud && !error ? 2600 : 1200);
  }
  async function start(cloud) {
    if (current) { stop(); return; }
    const apiKey = cloud ? $('key').value.trim() : '';
    if (cloud && !apiKey) {note('key'); $('key').focus(); return;}
    window.SpeakingPractice.stopReference();
    reset();
    const a = current = { cloud, cancel:new AbortController(), parts:[] };
    for (const id of ['live','mentor','saved','easy','hard','line','single','around','hear']) $(id).disabled=true;
    $('draft').readOnly = $('compare').disabled = true;
    $('record').textContent = t('cancel');
    note('wait');
    a.deadline = setTimeout(()=>{ if (a === current) { reset(); note(cloud?'liveError':'micError'); } },25000);
    try {
      if (cloud) {
        a.context = new AudioContext();
        await a.context.resume();
        if (a !== current) return;
        a.session = await LiveTranscribeClient.startSession({apiKey, fetch:window.fetch.bind(window), WebSocket},{
          signal:a.cancel.signal,
          setup:LiveTranscribeClient.buildSetup({pushToTalk:true}),
          onInterim(text) { if (a===current) $('draft').value = [...a.session.result().finals,text].join(' '); },
          onFinal() { if (a===current) $('draft').value = a.session.result().text; },
          onEnd() { if (a===current && !a.stopping) { if (a.recorder) stop(true); else {reset();note('liveError');} } }
        });
        if (a !== current) { a.session.close(); return; }
        $('textAnswer').open = true;
      }
      const stream = await navigator.mediaDevices.getUserMedia({audio:{channelCount:1,echoCancellation:true,noiseSuppression:true}});
      if (a !== current) { stopTracks(stream); return; }
      a.stream = stream;
      if (cloud) {
        a.session.activityStart();
        a.pump = await LiveTranscribeClient.startMicrophone({sendPcm(p) {
          if (a === current) try { a.session.sendPcm(p); } catch (_) { if (!a.stopping) stop(true); }
        }},{audioContext:a.context,stream});
        if (a !== current) {a.pump.stop();return;}
      }
      const rec = a.recorder = new MediaRecorder(stream);
      rec.ondataavailable = e => { if (a===current && e.data.size) a.parts.push(e.data); };
      rec.onerror = ()=>{ if (a===current) stop(true); };
      rec.onstop = ()=>{
        if (a !== current) return;
        if (!a.stopping) stop(true);
        if (a.parts.length) {
          url = URL.createObjectURL(new Blob(a.parts,{type:rec.mimeType || a.parts[0].type}));
          $('audio').src = url;
          $('audio').hidden = $('discard').hidden = false;
        }
        if (!cloud || a.failed) finish(a,a.failed || !a.parts.length);
      };
      rec.start();
      clearTimeout(a.deadline);
      const since = Date.now();
      $('record').textContent = t('stop');
      $('mic').dataset.active='true';
      const show = () => { $('voiceNote').textContent = (cloud?'Gemini Live · ':'') + t('recording') + ' · ' + Math.floor((Date.now()-since)/1000) + ' / 30'; };
      show();
      a.tick = setInterval(show,500);
      a.deadline = setTimeout(stop,30000);
    } catch (_) {
      if (a !== current) return;
      reset();
      note(cloud && !a.stream ? 'liveError' : 'micError');
    }
  }
  $('mic').onclick = ()=>start(false);
  $('live').onclick = ()=>start(true);
  $('audio').onplay = ()=>window.SpeakingPractice.stopReference();
  $('discard').onclick = reset;
  $('draft').oninput = ()=>$('comparison').textContent='';
  window.SpeakingVoice = {reset, busy:()=>!!current, stop};
  document.addEventListener('visibilitychange',()=>{ if(document.hidden && current) stop(); });
  window.addEventListener('pagehide',reset);
  reset();
})();
