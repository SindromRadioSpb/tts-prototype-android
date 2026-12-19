// public/js/row-word-timing.js
// Пословные метки строки опубликованной карточки (spec 2026-12-15-mediatheque-word-sync §6а).
// Слова whisper сопоставляются со словами строки по согласному скелету; слой привязан к строке ключом
// её слов, поэтому правка слов делает метки строки недействительными, а правка огласовки — нет.
// Чистый модуль: сервер (публикация, достройка) и Зал (подсветка) считают одинаково.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RowWordTiming = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  var SCHEMA = 'row-word-timing-v1';
  var MIN_SHARE = 0.7;      // доля совпавших слов строки
  var GAP_HOLD_MS = 250;    // слово держит подсветку в паузе после себя
  var FINALS = { 'ך': 'כ', 'ם': 'מ', 'ן': 'נ', 'ף': 'פ', 'ץ': 'צ' };

  function skeleton(word) {
    return String(word == null ? '' : word).normalize('NFC')
      .replace(/[֑-ׇ]/g, '')
      .replace(/[^\p{L}\p{N}]/gu, '')
      .replace(/[ךםןףץ]/g, function (c) { return FINALS[c]; })
      .toLowerCase();
  }

  // Comparison form for alignment only: a vocalized row is often spelled without the vowel letters (לְכֻלָּם) where
  // whisper writes them (לכולם), so ו and י are left out when words are compared. The row key keeps the full skeleton.
  function matchForm(word) {
    var k = skeleton(word), loose = k.replace(/[וי]/g, '');
    return loose || k;
  }

  function fnv(str) {
    var h = 0x811c9dc5;
    for (var i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return ('0000000' + h.toString(16)).slice(-8);
  }

  function keyOfWords(words) {
    var list = Array.isArray(words) ? words : [];
    return 'w1' + fnv(list.map(skeleton).join(' ')) + ':' + list.length;
  }

  function countOfKey(key) {
    var m = typeof key === 'string' && key.match(/^w1[0-9a-f]{8}:(\d{1,5})$/);
    return m ? Number(m[1]) : -1;
  }

  // LCS по скелетам → пары [индекс слова строки, индекс слова ASR].
  function lcsPairs(a, b) {
    var n = a.length, m = b.length, dp = [], i, j;
    for (i = 0; i <= n; i++) dp.push(new Uint16Array(m + 1));
    for (i = n - 1; i >= 0; i--) for (j = m - 1; j >= 0; j--)
      dp[i][j] = a[i] && a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    var pairs = []; i = 0; j = 0;
    while (i < n && j < m) {
      if (a[i] && a[i] === b[j]) { pairs.push([i, j]); i++; j++; }
      else if (dp[i + 1][j] >= dp[i][j + 1]) i++; else j++;
    }
    return pairs;
  }

  function alignRow(rowWords, asrWords) {
    if (!Array.isArray(rowWords) || !rowWords.length || !Array.isArray(asrWords) || !asrWords.length) return null;
    if (rowWords.length > 400 || asrWords.length > 800) return null;
    var pairs = lcsPairs(rowWords.map(matchForm), asrWords.map(function (w) { return matchForm(w.w); }));
    var n = rowWords.length;
    if (pairs.length < MIN_SHARE * n) return null;
    var first = pairs[0][0] === 0, last = pairs[pairs.length - 1][0] === n - 1;
    if (!first && !last) return null;
    var out = new Array(n), k;
    for (k = 0; k < pairs.length; k++) { var aw = asrWords[pairs[k][1]]; out[pairs[k][0]] = [Math.round(aw.s), Math.round(aw.e)]; }
    var lo = Math.round(asrWords[0].s), hi = Math.round(asrWords[asrWords.length - 1].e);
    var i = 0;
    while (i < n) {
      if (out[i]) { i++; continue; }
      var j = i; while (j < n && !out[j]) j++;
      var from = i > 0 ? out[i - 1][1] : lo, to = j < n ? out[j][0] : hi;
      if (to < from) to = from;
      var step = (to - from) / (j - i);
      for (k = i; k < j; k++) out[k] = [Math.round(from + step * (k - i)), Math.round(from + step * (k - i + 1))];
      i = j;
    }
    return out;
  }

  function spansFromEntries(entries, rowCount) {
    var n = Math.max(0, Number(rowCount) || 0), out = [], i;
    for (i = 0; i < n; i++) out.push(null);
    if (!Array.isArray(entries)) return out;
    // A row split over two timing entries has no single span: its words would be timed by one part only.
    var perRow = {};
    for (i = 0; i < entries.length; i++) if (entries[i] && Number.isInteger(entries[i].o)) perRow[entries[i].o] = (perRow[entries[i].o] || 0) + 1;
    for (i = 0; i < entries.length; i++) {
      var e = entries[i]; if (!e || e.blind || !Number.isInteger(e.o) || e.o < 0 || e.o >= n || perRow[e.o] > 1) continue;
      var next = i + 1 < entries.length && entries[i + 1] ? entries[i + 1].o : n;
      var endO = Number.isInteger(e.end_o) ? Math.min(e.end_o, next) : next;
      if (endO !== e.o + 1) continue;
      // Studio's own row timing (AsrTranscript.buildRowTiming) records only starts: a row ends where the next entry
      // begins; the last row runs to the end of the recording.
      var t = Number(e.t), end = e.end != null ? Number(e.end)
        : i + 1 < entries.length ? Number(entries[i + 1] && entries[i + 1].t) : Infinity;
      if (!Number.isFinite(t) || !(end > t) || Number.isNaN(end)) continue;
      out[e.o] = [Math.round(t * 1000), end === Infinity ? Infinity : Math.round(end * 1000)];
    }
    return out;
  }

  // Stored compactly (an hour ≈ 7700 words must stay well under 120 KB on a phone): a row is
  // { o: row index, k: key of its words, t: row start in 1/100 s, w: [gap, duration, gap, duration, …] } in 1/100 s,
  // each gap counted from the previous word's end (the first from t). Decoded back to ms pairs by wordsFor.
  var CS = 10;
  function encodeRow(o, words, pairs) {
    var t = Math.round(pairs[0][0] / CS), prev = t, w = [];
    for (var i = 0; i < pairs.length; i++) {
      var s = Math.round(pairs[i][0] / CS), e = Math.max(s, Math.round(pairs[i][1] / CS));
      w.push(s - prev, e - s); prev = e;
    }
    return { o: o, k: keyOfWords(words), t: t, w: w };
  }
  function decodeRow(r) {
    var out = [], prev = r.t;
    for (var i = 0; i < r.w.length; i += 2) { var s = prev + r.w[i], e = s + r.w[i + 1]; out.push([s * CS, e * CS]); prev = e; }
    return out;
  }

  function buildLayer(rows, spans, asrWords) {
    var list = Array.isArray(asrWords) ? asrWords : [], out = [];
    (rows || []).forEach(function (r) {
      var span = spans && spans[r.order_index];
      if (!span || !Array.isArray(r.words) || !r.words.length) return;
      var inside = list.filter(function (w) { var mid = (w.s + w.e) / 2; return mid >= span[0] && mid < span[1]; });
      var w = alignRow(r.words, inside);
      if (w) out.push(encodeRow(r.order_index, r.words, w));
    });
    return out.length ? { schema: SCHEMA, rows: out } : null;
  }

  function rowOk(r, rowCount) {
    if (!r || !Number.isInteger(r.o) || r.o < 0 || r.o >= rowCount || !Number.isInteger(r.t) || r.t < 0) return false;
    var n = countOfKey(r.k);
    if (n < 1 || !Array.isArray(r.w) || r.w.length !== 2 * n) return false;
    var at = r.t;
    for (var i = 0; i < r.w.length; i += 2) {
      if (!Number.isInteger(r.w[i]) || !Number.isInteger(r.w[i + 1]) || r.w[i + 1] < 0) return false;
      at += r.w[i]; if (at < 0) return false; at += r.w[i + 1];
    }
    return true;
  }

  function validateLayer(layer, rowCount) {
    if (!layer || layer.schema !== SCHEMA || !Array.isArray(layer.rows)) return null;
    var seen = {}, rows = layer.rows.filter(function (r) {
      if (!rowOk(r, Number(rowCount) || 0) || seen[r.o]) return false;
      seen[r.o] = true; return true;
    });
    return rows.length ? { schema: SCHEMA, rows: rows } : null;
  }

  // → [[start_ms, end_ms], …] for the row's current words, or null (no row, or its words changed since).
  function wordsFor(layer, orderIndex, rowWords) {
    if (!layer || !Array.isArray(layer.rows) || !Array.isArray(rowWords)) return null;
    for (var i = 0; i < layer.rows.length; i++) {
      var r = layer.rows[i];
      if (r && r.o === orderIndex) return r.k === keyOfWords(rowWords) && Array.isArray(r.w) && r.w.length === 2 * rowWords.length ? decodeRow(r) : null;
    }
    return null;
  }

  // The Room paints word k in both Hebrew cells: plain words are numbered by the plain text, vocalized by the
  // vocalized text. Only when both count the same words is k the same word in each; otherwise the row has no words.
  // Ф1.1: a personal recording recognized word by word keeps its words on the passport (asr.words: [{w,s,e}] ms);
  // its rows are timed only when the card opens, so the layer is built then, from those row times.
  // rowsWords[i] — the words of row i exactly as wordsFor will be asked about them (rowWords below).
  function layerFromPassport(audio, rowsWords) {
    var words = audio && audio.asr && Array.isArray(audio.asr.words) ? audio.asr.words : null;
    var entries = audio && audio.timing && audio.timing.entries;
    if (!words || !words.length || !Array.isArray(entries) || !entries.length || !Array.isArray(rowsWords)) return null;
    var rows = rowsWords.map(function (w, i) { return { order_index: i, words: w || [] }; });
    return buildLayer(rows, spansFromEntries(entries, rowsWords.length), words);
  }

  function rowWords(plainWords, niqqudWords) {
    var p = Array.isArray(plainWords) ? plainWords : [], v = Array.isArray(niqqudWords) ? niqqudWords : [];
    if (!v.length) return p.length ? p : null;
    return !p.length || p.length === v.length ? v : null;
  }

  function activeWord(w, tMs) {
    if (!Array.isArray(w) || !w.length) return -1;
    var t = Number(tMs), k = -1;
    if (!Number.isFinite(t)) return -1;
    for (var i = 0; i < w.length; i++) { if (t >= w[i][0]) k = i; else break; }
    if (k < 0) return -1;
    return t < w[k][1] + GAP_HOLD_MS ? k : -1;
  }


  // Strict path for external agents and recovery imports. A time attached to a
  // different word is worse than missing karaoke: never interpolate or align by index alone.
  function hebrewWords(text) {
    var morph = typeof module === 'object' && module.exports ? require('./reader-morph') : globalThis.ReaderMorph;
    if (morph && typeof morph.words === 'function') return morph.words(String(text || '')).filter(skeleton);
    return (String(text || '').match(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u05D0-\u05EA]+/g) || []).filter(skeleton);
  }

  function buildVerifiedRow(orderIndex, plain, niqqud, asrWords) {
    if (!Number.isInteger(orderIndex) || orderIndex < 0 || !Array.isArray(asrWords) || asrWords.length > 800) return null;
    var p = hebrewWords(plain), v = hebrewWords(niqqud), display = rowWords(p, v);
    if (!p.length || !display || p.length > 400 || p.some(function(w,i){ return skeleton(w) !== skeleton(display[i]); })) return null;
    var words = [], lastS = -1, lastE = -1;
    for (var i=0; i<asrWords.length; i++) {
      var a = asrWords[i], tokens = a && typeof a.w === 'string' ? hebrewWords(a.w) : null;
      if (!tokens || tokens.length > 1 || !Number.isFinite(a.s) || !Number.isFinite(a.e) ||
          a.s < 0 || a.e <= a.s || a.s < lastS || a.e < lastE) return null;
      lastS = a.s; lastE = a.e;
      if (tokens.length) words.push({ w:tokens[0], s:a.s, e:a.e });
    }
    if (words.length !== p.length || p.some(function(w,i){ return skeleton(w) !== skeleton(words[i].w); })) return null;
    var encoded = encodeRow(orderIndex, display, words.map(function(w){return [w.s,w.e];}));
    // Storage rounds to 10 ms. A positive source duration must not become a
    // zero-length highlight after encoding; no invented minimum duration.
    if (decodeRow(encoded).some(function(p){return p[1]<=p[0];})) return null;
    return encoded;
  }

  function noTiming(code) { var err = new Error(code); err.code = code; throw err; }
  function plainLine(s) {
    return String(s || '').normalize('NFC').replace(/[\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u200E\u200F\u202A-\u202E\u2066-\u2069]/g,'').replace(/\s+/g,' ').trim();
  }
  function cueText(s) {
    return String(s || '').replace(/<(?:\d{2,}:)?\d{2}:\d{2}\.\d{3}>/g,'')
      .replace(/<\/?(?:c(?:\.[^>\s]+)*|b|i|u|ruby|rt|v(?:\s+[^>]*)?|lang(?:\s+[^>]*)?)>/gi,'')
      .replace(/&(?:amp|lt|gt|nbsp|lrm|rlm);/g,function(m){return {'&amp;':'&','&lt;':'<','&gt;':'>','&nbsp;':' ','&lrm;':'','&rlm;':''}[m];});
  }

  function vttWords(s, start, end) {
    var pieces = String(s || '').split(/<((?:\d{2,}:)?\d{2}:\d{2}\.\d{3})>/);
    if (pieces.length < 3) return [];
    var out=[], at=start;
    for(var i=0;i<pieces.length;i+=2){
      var next = i+1 < pieces.length ? pieces[i+1].split(':').reduce(function(t,x){return t*60+Number(x);},0) : end;
      if (!Number.isFinite(next) || next < at || next > end) return [];
      var t = hebrewWords(cueText(pieces[i]));
      if(t.length > 1 || (t.length && next <= at)) return [];
      if(t.length) out.push({word:t[0],start:at,end:next});
      at=next;
    }
    return out;
  }

  function importPersonalTiming(opts) {
    opts = opts || {};
    var raw=opts.raw, rows=opts.rows, format=opts.format, out=[], layer=[], unmatched=[];
    if (!Array.isArray(rows) || !rows.length || rows.length > 1000 ||
        typeof raw !== 'string' || raw.length > 4*1024*1024 || !/^[A-Za-z0-9_-]{11}$/.test(String(opts.videoId || '')))
      noTiming('PERSONAL_TIMING_INPUT_INVALID');
    var offset = opts.offsetSeconds == null ? 0 : opts.offsetSeconds;
    if (!Number.isFinite(offset) || Math.abs(offset)>10800) noTiming('PERSONAL_TIMING_OFFSET_INVALID');
    var cap = opts.durationSeconds == null ? Infinity : opts.durationSeconds;
    if (!(cap>0) || (cap!==Infinity && !Number.isFinite(cap))) noTiming('PERSONAL_TIMING_INPUT_INVALID');
    var lines;
    if(format==='json'){
      var data;
      try { data=JSON.parse(raw.replace(/^\uFEFF/,'')); } catch (_) { noTiming('PERSONAL_TIMING_JSON_INVALID'); }
      if(!data || (data.schema != null && data.schema!=='linguistpro-personal-timing-v1') || !Array.isArray(data.lines) || !data.lines.length || data.lines.length>1000)
        noTiming('PERSONAL_TIMING_JSON_INVALID');
      var playback = typeof module === 'object' && module.exports ? require('./playback-source') : globalThis.PlaybackSource;
      var sourceUrl = typeof data.source==='string' ? data.source : data.source && data.source.url;
      if(!playback || playback.parseVideoId(sourceUrl)!==opts.videoId) noTiming('PERSONAL_TIMING_WRONG_VIDEO');
      if(data.offset_seconds!=null && (!Number.isFinite(data.offset_seconds) || Math.round(data.offset_seconds*1000)!==Math.round(offset*1000)))
        noTiming('PERSONAL_TIMING_OFFSET_MISMATCH');
      lines=data.lines;
    } else if((format==='srt'||format==='vtt') && typeof opts.parseSubtitles==='function'){
      var parsed=opts.parseSubtitles(raw,{hint:format});
      if(!parsed || !Array.isArray(parsed.segments) || parsed.segments.length!==rows.length) noTiming('PERSONAL_TIMING_ROW_COUNT_MISMATCH');
      lines=parsed.segments.map(function(s,i){
        var start=s.start_ms/1000,end=s.end_ms/1000;
        return {line:i+1,text:cueText(s.text),start:start,end:end,words:format==='vtt'?vttWords(s.text,start,end):[]};
      });
    } else noTiming('PERSONAL_TIMING_FORMAT_INVALID');

    var seen=new Set(), issues=new Map(), valid=[];
    lines.forEach(function(line){
      if(!line || !Number.isInteger(line.line) || line.line<1 || line.line>rows.length) noTiming('PERSONAL_TIMING_LINE_INVALID');
      if(seen.has(line.line)) noTiming('PERSONAL_TIMING_DUPLICATE_LINE');
      seen.add(line.line);
      var o=line.line-1,row=rows[o],plain=typeof row==='string'?row:row&&(row.he||row.he_plain||row.hebrew_plain||row.hebrew||row.text), niqqud=row&&row.he_niqqud;
      if(typeof line.text!=='string' || !plainLine(plain) || plainLine(line.text)!==plainLine(plain)) {issues.set(line.line,'TEXT_MISMATCH');return;}
      if(!Number.isFinite(line.start)||!Number.isFinite(line.end)||line.start<0||line.start+offset<0||
         line.end+offset>cap||Math.round(line.end*1000)<=Math.round(line.start*1000)) {issues.set(line.line,'INTERVAL_INVALID');return;}
      valid.push({o:o,start:line.start,end:line.end,plain:plain,niqqud:niqqud,words:line.words});
    });
    var lastStart=-1, matchedWords=0, wordFallbackRows=[];
    valid.sort(function(a,b){return a.o-b.o;}).forEach(function(line){
      if(line.start<lastStart){issues.set(line.o+1,'INTERVAL_OUT_OF_ORDER');return;}
      lastStart=line.start;
      out.push({o:line.o,t:Math.round(line.start*1000)/1000,end:Math.round(line.end*1000)/1000,end_o:line.o+1});
      if(line.words==null || (Array.isArray(line.words) && !line.words.length)) return;
      var wordRow=Array.isArray(line.words)&&line.words.length<=800&&line.words.every(function(w){
        return w&&typeof w.word==='string'&&w.word.length<=256&&Number.isFinite(w.start)&&Number.isFinite(w.end)&&w.start>=line.start-1e-8&&w.end<=line.end+1e-8;
      }) ? buildVerifiedRow(line.o,line.plain,line.niqqud,line.words.map(function(w){return {w:w.word,s:w.start*1000,e:w.end*1000};})) : null;
      if(wordRow) { layer.push(wordRow);matchedWords+=wordRow.w.length/2; } else wordFallbackRows.push(line.o+1);
    });
    for(var i=1;i<=rows.length;i++) if(!seen.has(i)) issues.set(i,'MISSING');
    issues.forEach(function(reason,line){unmatched.push({line:line,reason:reason});});
    unmatched.sort(function(a,b){return a.line-b.line;});
    return {entries:out,wordLayer:layer.length?{schema:SCHEMA,rows:layer}:null,matchedRows:out.length,matchedWords:matchedWords,
      unmatchedRows:unmatched,wordFallbackRows:wordFallbackRows};
  }

  // PlaybackSource shifts the row clock; shift any explicit token layer in the same
  // runtime view, leaving the persisted timing untouched.
  function shiftWordTiming(layer, offsetMs, rowCount) {
    var safe=validateLayer(layer,rowCount);
    if(!safe || !Number.isFinite(offsetMs)) return null;
    var cs = Math.round(offsetMs/CS);
    if(!cs) return safe;
    return validateLayer({schema:SCHEMA,rows:safe.rows.map(function(r){return {o:r.o,k:r.k,t:r.t+cs,w:r.w};})},rowCount);
  }

  return { SCHEMA: SCHEMA, skeleton: skeleton, keyOfWords: keyOfWords, alignRow: alignRow, spansFromEntries: spansFromEntries,
    buildLayer: buildLayer, validateLayer: validateLayer, wordsFor: wordsFor, rowWords: rowWords, buildVerifiedRow: buildVerifiedRow, importPersonalTiming: importPersonalTiming, shiftWordTiming: shiftWordTiming, layerFromPassport: layerFromPassport, activeWord: activeWord };
});
