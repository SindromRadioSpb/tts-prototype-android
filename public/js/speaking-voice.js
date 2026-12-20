(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const {t} = SpeakingCopy;
  let current, url, transcriptSource = 'none';
  const controls=['mentor','saved','easy','hard','line','single','around','hear'];
  const lockButtons=locked=>{
    for (const id of controls) if ($(id)) $(id).disabled=locked;
  };
  // Both the public dictionary and the lesson player use the same capture
  // lifecycle. The notification never carries audio, text or a key.
  const notify=()=>document.dispatchEvent(new Event('lp:voice-change'));
  function connectionError(code) {
    if (['NO_CREDITS','BILLING','KEY','QUOTA','key'].includes(code)) {
      LiveKeySettings.failure(code);
      note(code==='NO_CREDITS' ? 'noCredit' : 'checkKey');
      $('voiceNote').dataset.keyError='true';
    } else note(code==='overloaded' ? 'busy' : 'notStarted');
  }
  const locale = SpeakingCopy.lang;
  const translate = key => key.split('.').reduce((value,k) => value?.[k],window.I18N_LOCALES?.[locale]);

  $('cloud').ontoggle = async () => {
    if (!$('cloud').open) { LiveKeySettings.cancel(); return; }
    LiveKeySettings.update();
    if (!LiveKeySettings.active()) $('liveKeyGroup').open=true;
    $('live').disabled=true;
    try {
      await import('/i18n/locales/'+locale+'.js?v=1074');
      await TranscribeNotice.ensureNoticeShown({t:translate,mount(card) {
        const body=document.createElement('p'), ok=document.createElement('button');
        body.textContent=card.body;
        ok.textContent=card.ok;
        ok.onclick=()=>{card.onOk(); $('disclosure').replaceChildren();};
        $('disclosure').replaceChildren(body,ok);
      }});
      LiveKeySettings.update();
    } catch (_) {note('liveError');}
  };

  function note(key) {
    delete $('voiceNote').dataset.keyError;
    $('voiceNote').textContent=t(key);
  }
  function clearKeyError() {
    if (!current && $('voiceNote').dataset.keyError) note('private');
  }
  const stopTracks = stream => stream?.getTracks().forEach(track => track.stop());
  function idle() {
    lockButtons(false);
    LiveKeySettings.update();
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
    LiveKeySettings.cancel();
    const a = current;
    current = null;
    if (a) {
      a.cancel.abort();
      clearTimeout(a.finish);
      release(a);
    }
    idle();
    transcriptSource='none';
    discard();
    $('draft').value = '';
    if ($('comparison')) $('comparison').textContent='';
    $('textAnswer').open = $('cloud').open = false;
    note('private');
    notify();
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
      const complete = text && !error && !result?.lastInterim && result?.finals.length;
      transcriptSource = complete ? 'live' : text ? 'partial' : 'none';
      note(!text ? 'noText' : complete ? 'verify' : 'liveError');
    } else note(error ? 'micError' : 'listenBack');
    notify();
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
    a.finish = setTimeout(()=>{
      if (a.cloud && !a.failed && a.session?.result().lastInterim)
        a.finish = setTimeout(()=>finish(a,a.failed),1900);
      else finish(a,a.failed);
    },a.cloud && !error ? 2600 : 1200);
  }
  async function start(cloud) {
    if (current) { stop(); return; }
    const apiKey = cloud ? LiveKeySettings.active() : '';
    if (cloud && !apiKey) { $('setup').hidden=false; $('live').hidden=true; return; }
    window.SpeakingPractice.stopReference();
    const previousDraft=$('draft').value;
    reset();
    const a = current = { cloud, cancel:new AbortController(), parts:[] };
    LiveKeySettings.update();
    function failedStart(code) {
      reset();
      if (previousDraft) {
        $('draft').value=previousDraft;
        $('textAnswer').open=true;
        transcriptSource='typed';
      }
      $('cloud').open=true;
      connectionError(code);
      notify();
    }
    lockButtons(true);
    $('live').disabled=true;
    notify();
    $('draft').readOnly = $('compare').disabled = true;
    $('record').textContent = t('cancel');
    note('wait');
    a.deadline = setTimeout(()=>{
      if (a!==current) return;
      if (cloud && !a.session) failedStart('timeout');
      else {reset(); note('micError');}
    },25000);
    try {
      if (cloud) {
        a.context = new AudioContext();
        await a.context.resume();
        if (a !== current) return;
        a.session = await LiveTranscribeClient.connectForRecording({apiKey, fetch:window.fetch.bind(window), WebSocket},{
          signal:a.cancel.signal,
          onRetry() { if(a===current) note('retry'); },
          setup:LiveTranscribeClient.buildSetup({pushToTalk:true}),
          onInterim(text) { if (a===current) $('draft').value = [...a.session.result().finals,text].join(' '); },
          onFinal() { if (a===current) $('draft').value = a.session.result().text; },
          onTurnComplete() {
            if (a!==current || !a.stopping) return;
            a.turnDone=true;
            if (a.audioDone) finish(a,a.failed);
          },
          onEnd(result) {
            if (a!==current) return;
            if (!a.recorder) {failedStart(result.endReason);return;}
            if (!a.stopping) stop(true);
            else if (result.endReason!=='normal') a.failed=true;
            if (a.audioDone) finish(a,a.failed);
          }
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
        a.audioDone=true;
        if (!cloud || a.failed || a.turnDone) finish(a,a.failed || !a.parts.length);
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
    } catch (error) {
      if (a !== current) return;
      if (cloud && !a.session) failedStart(error.code);
      else {reset(); note('micError');}
    }
  }
  $('mic').onclick = ()=>start(false);
  $('live').onclick = ()=>start(true);
  $('audio').onplay = ()=>window.SpeakingPractice.stopReference();
  $('discard').onclick = reset;
  $('draft').oninput = ()=>{transcriptSource='typed'; if ($('comparison')) $('comparison').textContent='';notify();};
  // Explicit on-device comparison. It can only start with a completed
  // recording. Finishing, cancelling or changing a turn cannot reopen a mic.
  function comparePlayback({available,reference,label}) {
    const button=$('compareAudio'),audio=$('audio');
    if(!button)return;
    let pair=null;
    const enabled=()=>!!url && !current && !audio.hidden && available();
    function end(cancel=false){
      const previous=pair;
      pair=null;
      button.textContent=t(label);
      button.setAttribute('aria-pressed','false');
      button.hidden=!enabled();
      if(cancel&&previous)audio.pause();
    }
    function fail(token){
      if(pair!==token)return;
      end(true);
      note('compareFailed');
    }
    button.onclick=async()=>{
      if(pair){end(true);return;}
      if(!enabled()||document.hidden)return;
      window.SpeakingPractice.stopReference();
      const token=pair={url,played:false};
      button.textContent=t('pairStop');
      button.setAttribute('aria-pressed','true');
      try{
        audio.currentTime=0;
        await audio.play();
      }catch{fail(token);}
    };
    audio.addEventListener('playing',()=>{
      if(pair&&pair.url===url)pair.played=true;
    });
    audio.addEventListener('ended',()=>{
      if(!pair)return;
      const heard=pair.played&&pair.url===url&&enabled()&&!document.hidden&&
        !audio.muted&&audio.volume>0&&audio.currentTime>0;
      const token=pair;
      if(!heard){fail(token);return;}
      end();
      // Use the existing player and all of its playback/permission guards.
      // Only the public reference is requested. The recorded URL stays here.
      reference();
    });
    audio.addEventListener('pause',()=>{if(pair&&!audio.ended&&audio.paused)end();});
    audio.addEventListener('error',()=>{if(pair)fail(pair);});
    document.addEventListener('lp:voice-change',()=>{if(!pair || !enabled()||pair.url!==url)end(true);});
    document.addEventListener('visibilitychange',()=>{if(document.hidden&&pair)end(true);});
    // A deliberate action elsewhere (recording, changing reference, following
    // a link, opening a panel) cancels the second sound, even during loading.
    document.addEventListener('click',e=>{
      if(pair&&e.target!==button&&e.target!==audio)end(true);
    },true);
    end();
  }
  window.SpeakingVoice = {reset, comparePlayback, clearKeyError, busy:()=>!!current, stop, source:()=>transcriptSource, recorded:()=>!!url};
  document.addEventListener('visibilitychange',()=>{ if(document.hidden && current) stop(); });
  window.addEventListener('pagehide',reset);
  reset();
})();
