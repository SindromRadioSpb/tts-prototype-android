// public/js/studio-media-karaoke.js
// W2-S4 · Караоке по РЕАЛЬНОМУ импортированному аудио: сегмент-уровень (R11 — никакого
// word-level), подсветка ДИАПАЗОНА строк активного сегмента [entries[k].o, entries[k+1].o).
// Собственный new Audio() на blob-URL из OPFS: rowAudioPlayer (index.html:18522) НЕ трогаем —
// его ended-хендлер двигает TTS-плейлист (чужой инвариант). Взаимное исключение: start()
// зовёт window.v3StopRowAudio (hook в index.html), а row-tts обработчик зовёт наш stop().
// W2-S5a: время может идти и от внешнего медиа-адаптера (YouTube, studio-yt-player.js) вместо
// локального блоба — см. комментарий над ensureRun() ниже про утиный тип и владение адаптером.
(function () {
  "use strict";

  function activeSegmentRange(entries, rowCount, currentTime) {
    if (!Array.isArray(entries) || !entries.length) return null;
    var t = Number(currentTime) || 0, k = -1;
    for (var i = 0; i < entries.length; i++) {
      if (t >= (Number(entries[i].t) || 0)) k = i; else break;
    }
    if (k < 0) return null;
    // S12.7: часы чанка остались сжатыми после починки ⇒ внутри него мы НЕ ЗНАЕМ, где идёт
    // воспроизведение. Не подсвечиваем ничего: удерживать последнюю честную строку — это тот же
    // запрещённый путь «уверенно показываем не ту строку», только тише (R11).
    if (entries[k].blind) return null;
    if (entries[k].end != null && Number.isFinite(Number(entries[k].end)) && t >= Number(entries[k].end)) return null;
    var rowStart = entries[k].o;
    var rowEnd = k + 1 < entries.length ? entries[k + 1].o : Math.max(Number(rowCount) || 0, rowStart + 1);
    if(Number.isInteger(entries[k].end_o))rowEnd=Math.min(rowEnd,entries[k].end_o);
    return { idx: k, rowStart: rowStart, rowEnd: rowEnd };
  }

  if (typeof window === "undefined" || typeof document === "undefined") {
    if (typeof module !== "undefined" && module.exports) {
      module.exports = { activeSegmentRange: activeSegmentRange, _segIdxForRow: segIdxForRow };
    }
    return;
  }

  var CLS = "smk-row-active";
  var cur = null; // {source, audioEl, url, entries, rowCount, rafId, pollId, lastIdx, stopAtT, listeners, onRangeChange, persistent}

  function paintRange(range) {
    var table = document.getElementById("proTable");
    if (!table) return;
    var hot = table.querySelectorAll("tr." + CLS);
    for (var i = 0; i < hot.length; i++) hot[i].classList.remove(CLS);
    if (!range) return;
    for (var r = range.rowStart; r < range.rowEnd; r++) {
      var tr = table.querySelector('tbody tr[data-row-idx="' + String(r) + '"]');
      if (tr) tr.classList.add(CLS);
    }
  }

  // Mediatheque word sync (spec 2026-12-15): inside a playing single row the spoken word's span.rm-w gets
  // WORD_CLS. Only class toggles on the word's own spans — no row re-render per frame (Chrome/WebKit on iPhone).
  var WORD_CLS = "smk-word-active";
  var wordEls = [], wordKey = "";
  function paintWord(row, k) {
    var key = k >= 0 ? row + ":" + k : "";
    if (key === wordKey && (!key || (wordEls[0] && wordEls[0].isConnected))) return;   // a re-render replaces spans
    for (var i = 0; i < wordEls.length; i++) wordEls[i].classList.remove(WORD_CLS);
    wordEls = []; wordKey = key;
    if (!key) return;
    var table = document.getElementById("proTable");
    if (!table) return;
    var els = table.querySelectorAll('tbody tr[data-row-idx="' + String(row) + '"] .rm-w[data-w-offset="' + String(k) + '"]');
    for (var j = 0; j < els.length; j++) { els[j].classList.add(WORD_CLS); wordEls.push(els[j]); }
  }
  var LINE_CLS = "smk-row-wordless", lineRow = -1, lineEl = null;
  function paintWordlessRow(row) {
    if (row === lineRow && (row < 0 || (lineEl && lineEl.isConnected))) return;
    if (lineEl) lineEl.classList.remove(LINE_CLS);
    lineRow = row; lineEl = null;
    if (row < 0) return;
    var table = document.getElementById("proTable");
    lineEl = table && table.querySelector('tbody tr[data-row-idx="' + String(row) + '"]');
    if (lineEl) lineEl.classList.add(LINE_CLS);
  }
  function updateWord(run, range, t) {
    var RT = window.RowWordTiming, w = null;
    // A multi-row, blind, or paused segment does not identify one currently sounding line.
    var row = run && range && range.rowEnd - range.rowStart === 1 &&
      run.audioEl && !run.audioEl.paused && !run.audioEl.seeking ? range.rowStart : -1;
    if (row >= 0 && RT && run.wordsForRow) {
      try { w = run.wordsForRow(row); } catch (_) { w = null; }
    }
    var hasWords = Array.isArray(w) && w.length > 0;
    // A gap between valid word marks is not a missing word layer.
    paintWordlessRow(hasWords ? -1 : row);
    paintWord(row, hasWords ? RT.activeWord(w, t * 1000) : -1);
  }

  function cancelLoop(run) {
    if (!run) return;
    if (run.rafId) { try { window.cancelAnimationFrame(run.rafId); } catch (_) {} }
    if (run.pollId && typeof window.clearTimeout === "function") { try { window.clearTimeout(run.pollId); } catch (_) {} }
    run.rafId = 0; run.pollId = 0;
  }

  function scheduleLoop(run) {
    if (!run || cur !== run || run.rafId || run.pollId) return;
    if (run.audioEl && !run.audioEl.paused) {
      run.rafId = window.requestAnimationFrame(tick);
    } else if (run.audioEl && run.audioEl.isYouTube && typeof window.setTimeout === "function") {
      // Some real embeds advance getPlayerState()/getCurrentTime but omit the
      // IFrame API onStateChange callback when playback starts in native controls.
      // A low-rate paused probe notices that transition without burning a 60 Hz
      // loop; once playing, the regular rAF clock resumes precise row following.
      run.pollId = window.setTimeout(function () {
        if (cur !== run) return;
        run.pollId = 0;
        tick();
      }, 250);
    }
  }

  function tick() {
    if (!cur) return;
    var run = cur;
    run.rafId = 0; run.pollId = 0;
    var t = run.audioEl ? run.audioEl.currentTime : 0;
    if (run.restoreTarget != null) {
      // A cued video may report 0 until native Play loads its media. Ignore that
      // stale clock; do not turn it into row 0 or a progress write.
      if (t < run.restoreTarget) { scheduleLoop(run); return; }
      run.restoreTarget = null; run.t0 = t;
    }
    // 2026-09-26: только что привязанный и ни разу не игравший плеер (YouTube после загрузки стоит
    // на 0:00) — это не позиция ученика. Не красим и не сообщаем диапазон, пока не было
    // воспроизведения, явной команды или сдвига часов (перемотка во встроенных контролах).
    if (!run.engaged) {
      if (run.audioEl && !run.audioEl.paused) run.engaged = true;
      else if (run.t0 == null) run.t0 = t;
      else if (Math.abs(t - run.t0) > 0.5) run.engaged = true;
      if (!run.engaged) { if (cur === run) scheduleLoop(run); return; }
    }
    // An excerpt stops once at its own end, however the learner moved inside it. Going on after that is their choice.
    if (run.part) {
      if (t >= run.part.end) { if (run.part.inside && t < run.part.end + 2) { try { run.audioEl.pause(); } catch (_) {} } run.part.inside = false; }
      else run.part.inside = t >= run.part.start - 1;
    }
    if (run.stopAtT != null && t >= run.stopAtT) { try { run.audioEl.pause(); } catch (_) {} run.stopAtT = null; }
    var range = run.seeking ? null : activeSegmentRange(run.entries, run.rowCount, t);
    var idx = range ? range.idx : -1;
    if (idx !== run.lastIdx) {
      paintRange(range); run.lastIdx = idx;
      if (typeof run.onRangeChange === "function") { try { run.onRangeChange(range); } catch (_) {} }
    }
    updateWord(run, range, t);
    if (cur === run) scheduleLoop(run);
  }

  // engage=true — явное действие ученика (перемотка локального плеера, выбор строки).
  function syncCurrent(engage) {
    if (!cur || cur.restoreTarget != null) return null;
    if (engage === true) cur.engaged = true;
    if (!cur.engaged) return null;   // пассивная синхронизация не выдумывает позицию
    var now = cur.audioEl ? cur.audioEl.currentTime : 0;
    var range = cur.seeking ? null : activeSegmentRange(cur.entries, cur.rowCount, now);
    paintRange(range); cur.lastIdx = range ? range.idx : -1;
    updateWord(cur, range, now);
    if (typeof cur.onRangeChange === "function") { try { cur.onRangeChange(range); } catch (_) {} }
    return range;
  }

  function stop() {
    paintWordlessRow(-1);
    paintWord(-1, -1);
    if (!cur) { paintRange(null); return; }
    cancelLoop(cur);
    if (cur.audioEl) {
      try { cur.audioEl.pause(); } catch (_) {}
      if (cur.listeners) for (var ev in cur.listeners) {
        if (Object.prototype.hasOwnProperty.call(cur.listeners, ev)) {
          try { cur.audioEl.removeEventListener(ev, cur.listeners[ev]); } catch (_) {}
        }
      }
    }
    // url === null for an external media adapter (YouTube) — nothing to revoke, that is normal.
    // Note what we deliberately do NOT do here: call cur.audioEl.destroy(). An adapter is not ours
    // to destroy (see ensureRun) — pause() above plus listener removal is the module's whole
    // teardown contract; destroying the adapter itself is the caller's job.
    if (cur.url) { try { URL.revokeObjectURL(cur.url); } catch (_) {} }
    paintRange(null);
    cur = null;
  }

  // segIdxForRow: последний entry с o <= rowIdx (строка внутри его диапазона).
  // S12.7: попал на слепую запись (сжатые часы чанка) ⇒ -1 — «повторить эту строку» нечем, время
  // её сегмента недостоверно. Проигрывать по нему значило бы отдать владельцу чужой звук.
  function segIdxForRow(entries, rowIdx) {
    if (!Array.isArray(entries)) return -1;
    var k = -1;
    for (var i = 0; i < entries.length; i++) { if (entries[i].o <= rowIdx) k = i; else break; }
    return k >= 0 && (entries[k].blind || (Number.isInteger(entries[k].end_o)&&rowIdx>=entries[k].end_o)) ? -1 : k;
  }

  // W2-S5a: источник времени может быть локальным блобом (S4) ИЛИ внешним медиа-адаптером
  // (YouTube-плеер, studio-yt-player.js). Всё ниже работает с любым из них — нужен лишь
  // currentTime/play/pause/paused/addEventListener. Object-URL отзываем только свой (url остаётся
  // null для адаптера — stop() уже отзывает условно). Владение адаптером: модуль его НЕ создаёт и
  // НЕ destroy()-ит — им владеет вызывающая сторона (Task 8, StudioYtPlayer.create()); pause() в
  // stop() достаточно, чтобы остановить цикл, а уничтожение чужого ресурса — не наша забота.
  function ensureRun(source, entries, rowCount, onRangeChange, persistent, stopOtherAudio) {
    stop();
    // Room media player (spec 2026-08-04): хук взаимоисключения параметризован — у Зала нет
    // window.v3StopRowAudio; без опции остаётся прежний студийный фолбэк.
    var stopHook = stopOtherAudio || window.v3StopRowAudio;
    if (typeof stopHook === "function") { try { stopHook(); } catch (_) {} }
    var url = null, audioEl;
    if (source && typeof source.addEventListener === "function" && !(source instanceof Blob)) {
      audioEl = source;                       // внешний адаптер — своего элемента не создаём
    } else {
      url = URL.createObjectURL(source);
      audioEl = new Audio(url);
      audioEl.preload = "auto";
    }
    var run = { source: source, audioEl: audioEl, url: url, entries: entries || null, rowCount: rowCount, rafId: 0, pollId: 0, lastIdx: -2, stopAtT: null, listeners: null, onRangeChange: onRangeChange || null, persistent: !!persistent, stopOtherAudio: stopOtherAudio || null };
    // W2-S4.1 FIX C: пауза ≠ teardown (позиция сохраняется), НО rAF-цикл обязан остановиться —
    // иначе уже запланированный кадр перерисует подсветку поверх paintRange(null) (гонка).
    var onPause = function () {
      if (cur !== run) return;
      cancelLoop(run);
      syncCurrent(); scheduleLoop(run);
    };
    // play (start()/playSegment() resume) → перезапустить цикл; двойной старт исключён проверкой rafId.
    var onPlayResume = function () {
      if (cur !== run) return;
      run.engaged = true;
      cancelLoop(run); scheduleLoop(run);
    };
    var onEnded = function () {
      if (cur !== run) return;
      if (!run.persistent) { stop(); return; }
      cancelLoop(run);
      run.stopAtT = null; syncCurrent(); scheduleLoop(run);
    };
    var onError = function () { if (cur === run) stop(); };
    run.listeners = { pause: onPause, play: onPlayResume, ended: onEnded, error: onError };
    for (var ev in run.listeners) {
      if (Object.prototype.hasOwnProperty.call(run.listeners, ev)) audioEl.addEventListener(ev, run.listeners[ev]);
    }
    cur = run;
    scheduleLoop(run);
    return run;
  }

  function bind(opts) {
    opts = opts || {};
    var source = opts.media || opts.blob;
    if (!source) return null;
    if (cur && cur.source === source && cur.entries === (opts.entries || null)) {
      cur.rowCount = opts.rowCount || 0; cur.onRangeChange = opts.onRangeChange || null; cur.persistent = true;
      cur.stopOtherAudio = opts.stopOtherAudio || null;
      cur.wordsForRow = opts.wordsForRow || null;
      return cur;
    }
    var run = ensureRun(source, opts.entries || null, opts.rowCount || 0, opts.onRangeChange || null, true, opts.stopOtherAudio);
    run.wordsForRow = opts.wordsForRow || null;
    if (opts.initialRow != null) restoreRow(opts.initialRow);
    return run;
  }

  // Cue at the saved row without loading media, autoplay, or progress writes.
  // Rebinding a rendered table must not rewind an already used player.
  function restoreRow(rowIdx) {
    var run = cur, row = Number(rowIdx);
    if (!run || !run.audioEl.isYouTube || run.engaged || rowIdx == null ||
        !Number.isInteger(row) || row < 0 || row >= run.rowCount) return;
    var k = segIdxForRow(run.entries, row);
    if (k < 0 || run.restoredRow === row) return;
    var target = Number(run.entries[k].t);
    if (!Number.isFinite(target) || target < 0 || typeof run.audioEl.cueAt !== 'function') return;
    run.audioEl.cueAt(target);
    run.restoredRow = row; run.restoreTarget = target; run.t0 = target;
  }

  async function start(opts) {
    try {
      var source = opts.media || opts.blob;
      var run = (cur && cur.source === source && cur.entries === (opts.entries || null)) ? cur : ensureRun(source, opts.entries || null, opts.rowCount || 0, opts.onRangeChange || null, false, opts.stopOtherAudio);
      if (opts.onRangeChange) run.onRangeChange = opts.onRangeChange;
      if (opts.wordsForRow !== undefined) run.wordsForRow = opts.wordsForRow || null;
      run.seekSerial = (run.seekSerial || 0) + 1; run.seeking = false; run.engaged = true;
      if (run.audioEl._cancelSeek) run.audioEl._cancelSeek();
      run.stopAtT = null;
      await run.audioEl.play();
    } catch (_) { /* best-effort: никогда не ломаем Студию */ }
  }

  function seekToRow(rowIdx) {
    if (!cur || !cur.entries) return;
    var k = segIdxForRow(cur.entries, Number(rowIdx));
    if (k < 0) return;
    cur.seekSerial = (cur.seekSerial || 0) + 1; cur.seeking = false; cur.restoreTarget = null; cur.stopAtT = null;
    if (cur.audioEl._cancelSeek) cur.audioEl._cancelSeek();
    try { cur.audioEl.currentTime = Number(cur.entries[k].t) || 0; syncCurrent(true); } catch (_) {}
  }

  // Tap on a word while playing (spec 2026-12-15): jump to the word, keep playing, the row target stays as it is.
  function seekToMs(ms) {
    var t = Number(ms);
    if (!cur || !Number.isFinite(t) || t < 0) return;
    cur.seekSerial = (cur.seekSerial || 0) + 1; cur.seeking = false; cur.restoreTarget = null; cur.stopAtT = null;
    if (cur.audioEl._cancelSeek) cur.audioEl._cancelSeek();
    try { cur.audioEl.currentTime = t / 1000; syncCurrent(true); } catch (_) {}
  }

  function rowEnd(entries, rowIdx) {
    var k = segIdxForRow(entries, Number(rowIdx)), end = k < 0 ? NaN : Number(entries[k].end);
    if (k >= 0 && !(end > Number(entries[k].t))) end = k + 1 < entries.length ? Number(entries[k + 1].t) : NaN;
    return Number.isFinite(end) ? end : null;
  }
  // The lines of an excerpt the page was opened with. Returns whether this media has a clock for them.
  function setPart(fromRow, toRow) {
    if (!cur) return false;
    var k = cur.entries && fromRow != null ? segIdxForRow(cur.entries, Number(fromRow)) : -1;
    var start = k < 0 ? NaN : Number(cur.entries[k].t), end = k < 0 ? null : rowEnd(cur.entries, toRow);
    cur.part = end != null && end > start ? { start: start, end: end, inside: false } : null;
    return !!cur.part;
  }

  // YouTube seeks are asynchronous. Arm the segment end only after the adapter confirms
  // its clock reached the target; a newer command or teardown invalidates this request.
  async function playSegment(rowIdx, toRow) {
    if (!cur || !cur.entries) return;
    var k = segIdxForRow(cur.entries, Number(rowIdx));
    if (k < 0) return;
    var stopHook = (cur && cur.stopOtherAudio) || window.v3StopRowAudio;
    if (typeof stopHook === "function") { try { stopHook(); } catch (_) {} }
    var run = cur, serial = run.seekSerial = (run.seekSerial || 0) + 1;
    run.engaged = true; run.restoreTarget = null;
    try {
      var exactEnd = Number(cur.entries[k] && cur.entries[k].end);
      var stopAt = Number.isFinite(exactEnd) && exactEnd > Number(cur.entries[k].t)
        ? exactEnd
        : (k + 1 < cur.entries.length ? Number(cur.entries[k + 1].t) : null);
      if (toRow != null) stopAt = rowEnd(cur.entries, toRow);
      run.stopAtT = null;
      if (typeof run.audioEl.seekAndWait === 'function') {
        run.seeking = true; run.audioEl.pause(); syncCurrent();
        await run.audioEl.seekAndWait(Number(run.entries[k].t) || 0, {end:stopAt});
        if (cur !== run || run.seekSerial !== serial) return {ok:false,reason:'YT_SEEK_CANCELLED'};
        run.seeking = false;
      } else run.audioEl.currentTime = Number(run.entries[k].t) || 0;
      run.stopAtT = stopAt;
      await run.audioEl.play();
      return {ok:true};
    } catch (error) {
      if (cur === run && run.seekSerial === serial) { run.seeking = false; run.stopAtT = null; run.audioEl.pause(); }
      return {ok:false,reason:error && (error.code || error.message) || 'YT_SEEK_FAILED'};
    }
  }

  // Explicit user/lifecycle pause also invalidates a pending asynchronous replay.
  function pause() {
    if (!cur) return;
    cur.seekSerial = (cur.seekSerial || 0) + 1; cur.seeking = false; cur.stopAtT = null;
    if (cur.audioEl._cancelSeek) cur.audioEl._cancelSeek();
    cur.audioEl.pause(); syncCurrent();
  }

  function isActive() { return !!(cur && cur.audioEl && !cur.audioEl.paused); }
  function getAudioEl() { return cur ? cur.audioEl : null; }

  // Word tap while the video plays (owner 2026-12-15): jump to the word and let the tap go on to the word card. The
  // Reading Room's word card listens in the capture phase on its mount and stops the event there, so this listens in
  // the capture phase on the document — before it — and never stops or prevents anything. On pause: no seek.
  function onWordTap(e) {
    try {
      if (!cur || !cur.wordsForRow || !isActive()) return;
      var span = e.target && e.target.closest ? e.target.closest(".rm-w[data-w-offset]") : null;
      var tr = span ? span.closest("#proTable tr[data-row-idx]") : null;
      if (!tr) return;
      var w = cur.wordsForRow(Number(tr.getAttribute("data-row-idx"))), k = Number(span.getAttribute("data-w-offset"));
      if (w && Number.isInteger(k) && w[k]) seekToMs(w[k][0]);
    } catch (_) {}
  }
  if (typeof document.addEventListener === "function") document.addEventListener("click", onWordTap, true);

  var API = { activeSegmentRange: activeSegmentRange, bind: bind, start: start, stop: stop, pause: pause, isActive: isActive,
              restoreRow: restoreRow, seekToRow: seekToRow, seekToMs: seekToMs, playSegment: playSegment, setPart: setPart, syncCurrent: syncCurrent, getAudioEl: getAudioEl,
              _ensureRun: ensureRun };
  window.StudioMediaKaraoke = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})();
