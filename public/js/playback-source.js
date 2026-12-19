// Per-card playback source. Canon: texts.source_meta_json.playback_source.
// Media package external_ref is historical acquisition provenance, not a second editor.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.PlaybackSource = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';
  const SCHEMA = 'studio-playback-source-v1', ID = /^[A-Za-z0-9_-]{11}$/, HASH = /^[a-f0-9]{64}$/;
  const MAX_REVISIONS = 128, MAX_OFFSET_MS = 10800000;
  const copy = value => JSON.parse(JSON.stringify(value));
  function fail(code) { const error = new Error(code); error.code = code; throw error; }
  function parseVideoId(value) {
    if (typeof value !== 'string' || value.length > 2048) return null;
    let u; try { u = new URL(value.trim()); } catch (_) { return null; }
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.port) return null;
    const host = u.hostname.replace(/^www\./, '').replace(/^m\./, '');
    const parts = u.pathname.split('/').filter(Boolean);
    if (host === 'youtu.be') return parts.length === 1 && ID.test(parts[0]) ? parts[0] : null;
    if (!['youtube.com', 'music.youtube.com', 'youtube-nocookie.com'].includes(host)) return null;
    if (parts.length === 1 && parts[0] === 'watch') {
      const ids = u.searchParams.getAll('v'); return ids.length === 1 && ID.test(ids[0]) ? ids[0] : null;
    }
    return parts.length === 2 && ['embed', 'shorts', 'live'].includes(parts[0]) && ID.test(parts[1]) ? parts[1] : null;
  }
  function canonicalUrl(id) { if (!ID.test(String(id || ''))) fail('PLAYBACK_SOURCE_INVALID'); return 'https://www.youtube.com/watch?v=' + id; }
  function parseStartSeconds(value, options={}) {
    if (!parseVideoId(value)) return null;
    const u = new URL(value.trim());
    const fragment=new URLSearchParams(u.hash.slice(1));
    const params=[...u.searchParams.getAll('t'),...u.searchParams.getAll('start'),...fragment.getAll('t'),...fragment.getAll('start')];
    if(!params.length)return null;
    const invalid=()=>{if(options.strict)fail('PLAYBACK_START_INVALID');return null;};
    if (params.length !== 1 || params[0].length > 20) return invalid();
    const raw = params[0];
    const hms = raw.match(/^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/);
    const n = /^\d+(?:\.\d+)?s?$/.test(raw) ? Number(raw.replace(/s$/,'')) : raw && hms ? Number(hms[1]||0)*3600 + Number(hms[2]||0)*60 + Number(hms[3]||0) : NaN;
    return Number.isFinite(n) && n >= 0 && n <= 86400 ? Math.round(n*1000)/1000 : invalid();
  }
  function playbackStart(meta,active) {
    const id=active?.source?.video_id;
    if (!id) return null;
    const selectedTiming=meta.assistant_video_timing?.current;
    if (selectedTiming?.video_id===id && typeof selectedTiming.start_seconds==='number' &&
        Number.isFinite(selectedTiming.start_seconds) && selectedTiming.start_seconds>=0 && selectedTiming.start_seconds<=86400)
      return selectedTiming.start_seconds;
    const source=meta.assistant?.source;
    return !!source && (source.video_id===id || (!source.video_id&&parseVideoId(source.url)===id)) &&
      (!source.url||parseVideoId(source.url)===id) && typeof source.start_seconds==='number' &&
      Number.isFinite(source.start_seconds) && source.start_seconds>=0 && source.start_seconds<=86400 ? source.start_seconds : null;
  }
  function sourceShareUrl(meta, active) {
    if (!active?.source) return '';
    const base=canonicalUrl(active.source.video_id), start=playbackStart(meta,active);
    return start>0?base+'&t='+encodeURIComponent(String(start))+'s':base;
  }
  function exactKeys(value, keys) {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))) fail('PLAYBACK_SOURCE_INVALID');
  }
  function validate(record) {
    exactKeys(record, ['schema', 'revision', 'history']);
    if (record.schema !== SCHEMA || !Number.isSafeInteger(record.revision) || !Array.isArray(record.history) ||
        !record.history.length || record.history.length > MAX_REVISIONS || record.revision !== record.history.length) fail('PLAYBACK_SOURCE_INVALID');
    record.history.forEach((entry, index) => {
      exactKeys(entry, ['revision', 'source', 'offset_ms', 'timing', 'created_at']);
      if (entry.revision !== index + 1 || !Number.isSafeInteger(entry.offset_ms) || Math.abs(entry.offset_ms) > MAX_OFFSET_MS) fail('PLAYBACK_SOURCE_INVALID');
      if (entry.source !== null) {
        exactKeys(entry.source, ['kind', 'video_id', 'url']);
        if (entry.source.kind !== 'youtube' || !ID.test(String(entry.source.video_id || '')) || entry.source.url !== canonicalUrl(entry.source.video_id)) fail('PLAYBACK_SOURCE_INVALID');
      }
      exactKeys(entry.timing, ['status', 'basis_sha256']);
      if (!['unverified', 'owner-confirmed', 'source-captions'].includes(entry.timing.status)) fail('PLAYBACK_SOURCE_INVALID');
      if (entry.timing.basis_sha256 !== null && !HASH.test(String(entry.timing.basis_sha256))) fail('PLAYBACK_SOURCE_INVALID');
      if (entry.timing.status === 'owner-confirmed' && !entry.timing.basis_sha256) fail('PLAYBACK_SOURCE_INVALID');
      if (entry.created_at !== null && (typeof entry.created_at !== 'string' || entry.created_at.length > 40 || !Number.isFinite(Date.parse(entry.created_at)))) fail('PLAYBACK_SOURCE_INVALID');
    });
    return copy(record);
  }
  function selected(record) { const safe = validate(record); return safe.history[safe.revision - 1]; }
  function append(previous, input, options) {
    options = options || {}; input = input || {};
    const history = previous ? validate(previous).history : [];
    if (history.length >= MAX_REVISIONS) fail('PLAYBACK_HISTORY_LIMIT');
    const id = input.remove ? null : parseVideoId(input.url);
    if (!input.remove && !id) fail('PLAYBACK_SOURCE_INVALID');
    const offset = input.offset_ms == null ? 0 : input.offset_ms;
    if (!Number.isSafeInteger(offset) || Math.abs(offset) > MAX_OFFSET_MS) fail('PLAYBACK_OFFSET_INVALID');
    const confirmed = !input.remove && input.confirmed === true;
    if (confirmed && !HASH.test(String(options.basis_sha256 || ''))) fail('PLAYBACK_BASIS_REQUIRED');
    history.push({ revision: history.length + 1,
      source: id ? { kind: 'youtube', video_id: id, url: canonicalUrl(id) } : null,
      offset_ms: input.remove ? 0 : offset,
      // A default mapping may retain a basis without claiming a human checked it.
      timing: { status: confirmed ? 'owner-confirmed' : 'unverified', basis_sha256: !input.remove && HASH.test(String(options.basis_sha256 || '')) ? options.basis_sha256 : null },
      created_at: options.now || new Date().toISOString() });
    return validate({ schema: SCHEMA, revision: history.length, history });
  }
  function fromLegacy(audio) {
    const raw = audio && audio.video;
    const id = raw && (ID.test(String(raw.videoId || '')) ? raw.videoId : parseVideoId(raw.url));
    if (!id) return null;
    return { schema: SCHEMA, revision: 1, history: [{ revision: 1, source: { kind: 'youtube', video_id: id, url: canonicalUrl(id) },
      offset_ms: 0, timing: { status: 'source-captions', basis_sha256: null }, created_at: null }] };
  }
  function parseMeta(raw) {
    if (raw == null || raw === '') return {};
    let value; try { value = typeof raw === 'string' ? JSON.parse(raw) : copy(raw); } catch (_) { fail('PLAYBACK_METADATA_INVALID'); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) fail('PLAYBACK_METADATA_INVALID');
    return value;
  }
  function fromText(text, legacyAudio) {
    const meta = parseMeta(text && (text.source_meta_json || text.sourceMetaJson || text.source_meta));
    if (Object.prototype.hasOwnProperty.call(meta, 'playback_source')) return validate(meta.playback_source);
    return fromLegacy(legacyAudio);
  }
  function fromPackageReference(reference) {
    const ref = reference && (reference.source || reference);
    return ref ? fromLegacy({video:ref}) : null;
  }
  async function digest(text) {
    const c = typeof crypto !== 'undefined' && crypto.subtle ? crypto : require('node:crypto').webcrypto;
    const hash = await c.subtle.digest('SHA-256', new TextEncoder().encode(text));
    return Array.from(new Uint8Array(hash), value => value.toString(16).padStart(2,'0')).join('');
  }
  function rowText(row) { return String(row && (row.he || row.he_plain || row.hebrew_plain || row.hebrew) || ''); }
  function safeEntries(audio, rowCount) {
    const entries = audio && audio.timing && audio.timing.entries;
    if (!Array.isArray(entries) || !entries.length || entries.length > 50000) return null;
    let lastTime = -1, lastRow = -1;
    const out = [];
    for (const entry of entries) {
      if (!entry || !Number.isInteger(entry.o) || entry.o < 0 || entry.o > rowCount || !Number.isFinite(entry.t) || entry.t < 0 ||
          entry.t < lastTime || entry.o < lastRow) return null;
      if (entry.o === rowCount && !entry.blind) return null;
      const value = {o:entry.o,t:Math.round(entry.t*1000)/1000};
      if(entry.end_o!=null){if(!Number.isInteger(entry.end_o)||entry.end_o<=entry.o||entry.end_o>rowCount)return null;value.end_o=entry.end_o;}
      if (entry.blind) value.blind = true;
      if (entry.end != null) {
        if (!Number.isFinite(entry.end) || entry.end <= entry.t) return null;
        value.end = Math.round(entry.end*1000)/1000;
      }
      lastTime = entry.t; lastRow = entry.o; out.push(value);
    }
    return out;
  }
  async function timingBasis(audio, rows, options) {
    const entries = safeEntries(audio, (rows || []).length);
    if (!entries || !entries.some(entry => !entry.blind)) return null;
    const withEnds = !(options && options.startsOnly);
    // No text IDs, provider diagnostics or object-key ordering: stable across package import.
    return digest(JSON.stringify({ media: audio && audio.media && audio.media.sha256 || null,
      rows: (rows || []).map(rowText), entries: entries.map(entry => [entry.o, Math.round(entry.t*1000), !withEnds || entry.end == null ? null : Math.round(entry.end*1000), !!entry.blind]) }));
  }
  // Подтверждения до того, как проекция стала нести концы интервалов, хешировали end=null.
  // Те же медиа, строки и начала — та же разметка: концы выведены из той же ревизии позже.
  async function basisMatches(audio, rows, basis) {
    if (!basis) return true;
    if (await timingBasis(audio, rows) === basis || await timingBasis(audio, rows, { startsOnly: true }) === basis) return true;
    // Владелец, 2026-09-24: лучший кандидат тайминга того же материала (улучшенное выравнивание)
    // вытеснил тот, по которому записан отпечаток, — и все ▶ пропали. Вытесненный кандидат жив
    // (MediaHost кладёт его в timingBasisAliases), значит привязка держится; играет лучший.
    const aliases = Array.isArray(audio && audio.timingBasisAliases) ? audio.timingBasisAliases.slice(0, 8) : [];
    for (const entries of aliases) {
      const alias = { ...audio, timing: { entries } };
      if (await timingBasis(alias, rows) === basis || await timingBasis(alias, rows, { startsOnly: true }) === basis) return true;
    }
    return false;
  }
  // Новая карточка из архива получает разметку, пересобранную из ревизии архива: та же
  // ревизия, другая форма записи (концы, склейки строк без конца). Отпечаток источника
  // перепривязывается к этой форме; подтверждение владельца на неё не переносится.
  async function rebindBasis(record, audio, rows, options) {
    if (!record) return record;
    const current = selected(record);
    if (!current.source || !current.timing.basis_sha256 || await basisMatches(audio, rows, current.timing.basis_sha256)) return record;
    const basis = await timingBasis(audio, rows);
    if (!basis || record.history.length >= MAX_REVISIONS) return record;
    return append(record, { url: current.source.url, offset_ms: current.offset_ms }, { basis_sha256: basis, now: options && options.now });
  }
  async function youtubeView(audio, rows, record) {
    const binding = record || fromLegacy(audio);
    if (!binding) return {video:null,entries:null,reason:'PLAYBACK_SOURCE_MISSING',revision:0};
    const current = selected(binding);
    if (!current.source) return {video:null,entries:null,reason:'PLAYBACK_SOURCE_MISSING',revision:binding.revision};
    const result = {video:{platform:'youtube',videoId:current.source.video_id,url:current.source.url},entries:null,reason:null,revision:binding.revision,offset_ms:current.offset_ms};
    // Product default: the selected YouTube video uses the local source clock.
    // This is a runtime policy, NOT an owner-confirmed assertion or a DB migration.
    result.timingPolicy = current.timing.status === 'unverified' ? 'same-video-default' : current.timing.status;
    if (!await basisMatches(audio,rows,current.timing.basis_sha256)) { result.reason = 'PLAYBACK_TIMING_CHANGED'; return result; }
    const entries = safeEntries(audio,(rows||[]).length);
    if (!entries) { result.reason = audio && audio.timingDropReason === 'ASR_CLOCK_UNVERIFIED'
      ? 'ASR_CLOCK_UNVERIFIED' : 'PLAYBACK_TIMING_MISSING'; return result; }
    const offset = current.offset_ms/1000;
    // Do not clip a partial segment to zero: that would assert an unverified new boundary.
    if (entries.some(entry => entry.t + offset < 0)) { result.reason = 'PLAYBACK_OFFSET_OUTSIDE'; return result; }
    result.entries = entries.map(entry => ({...entry,t:entry.t+offset,...(entry.end==null?{}:{end:entry.end+offset})}));
    return result;
  }
  // Runtime projection only. Never persist it over the original acquisition passport:
  // local bytes and their clock remain available when the learner switches back.
  async function playbackAudio(audio, rows, text, preference) {
    if (preference === 'local' && audio && audio.media) return {...audio,video:null,playbackKind:'local'};
    const meta=parseMeta(text && (text.source_meta_json || text.sourceMetaJson || text.source_meta));
    const explicit=Object.prototype.hasOwnProperty.call(meta,'playback_source');
    if (!explicit && preference !== 'youtube') return audio;
    const record=explicit?validate(meta.playback_source):fromLegacy(audio);
    if (!record) return audio;
    const entry=selected(record);
    if (!entry.source) return audio ? {...audio,video:null} : null;
    const view=await youtubeView(await guardAssistantTiming(text, rows, audio, record),rows,record);
    const start=assistantEligible(text,meta)?playbackStart(meta,entry):null;
    return {...(audio || {}),media:null,video:view.video,
      timing:view.entries?{...(audio && audio.timing || {}),entries:view.entries}:null,
      playbackKind:'youtube',playbackReason:view.reason,playbackRevision:view.revision,playbackTimingPolicy:view.timingPolicy,
      ...(start!=null?{playbackStartSeconds:start}:{})};
  }
  function isPublished(meta) { return !!(meta && (meta.corpus || meta.public_corpus || meta.group_corpus)); }
  const ASSISTANT_TIMING = 'assistant-video-timing-v1';
  function assistantEligible(text, meta) {
    return /^assistant:ao_[0-9a-f]{24}$/.test(String(text?.text_key || '')) &&
      !isPublished(meta) && !text?.is_archived && meta.provider === 'assistant' &&
      meta.assistant?.order_id === text.text_key.slice('assistant:'.length);
  }
  function strictAssistantEntries(entries, count) {
    const safe = safeEntries({timing:{entries}}, count);
    if (!safe || safe.length > count || safe.some((e,i) => e.blind || e.end_o !== e.o + 1 ||
        !Number.isFinite(e.end) || e.end <= e.t || (i && safe[i-1].o >= e.o)))
      fail('ASSISTANT_VIDEO_TIMING_INVALID');
    return safe;
  }
  function checkedAssistantWords(layer,rows,entries) {
    if(layer==null)return null;
    const timing=typeof module==='object'&&module.exports?require('./row-word-timing'):globalThis.RowWordTiming;
    const morph=typeof module==='object'&&module.exports?require('./reader-morph'):globalThis.ReaderMorph;
    const clean=timing?.validateLayer(layer,rows.length);
    if(!clean||!morph||clean.rows.length!==layer.rows.length)fail('ASSISTANT_VIDEO_WORDS_INVALID');
    const spans=new Map(entries.map(e=>[e.o,e]));
    for(const entry of clean.rows){
      const span=spans.get(entry.o), row=rows[entry.o];
      const words=timing.rowWords(morph.words(rowText(row)),morph.words(row.he_niqqud||row.hebrew_niqqud||''));
      const times=timing.wordsFor(clean,entry.o,words);
      // Match buildVerifiedRow: natural ASR overlap is valid when both clocks
      // remain ordered. Karaoke selects the latest word start during overlap.
      if(!span||!times?.length||times.some(([s,e],i)=>e<=s||(i&&(times[i-1][0]>s||times[i-1][1]>e))||
        s<Math.round(span.t*100)*10||e>Math.round(span.end*100)*10))fail('ASSISTANT_VIDEO_WORDS_INVALID');
    }
    return clean;
  }
  async function guardAssistantTiming(text, rows, audio, record) {
    const meta = parseMeta(text?.source_meta_json || text?.source_meta);
    const receipt = meta.assistant_video_timing;
    if (!assistantEligible(text,meta) || !receipt || !record) return audio;
    const active = selected(record), timing = receipt.current, passport = meta.source?.audio;
    // After rolling back to a legacy source there is no imported timing to certify.
    if (receipt.schema === ASSISTANT_TIMING && timing === null) return audio;
    try {
      if (receipt.schema === ASSISTANT_TIMING && timing?.video_id && timing.video_id === active.source?.video_id &&
          passport?.video?.videoId === timing.video_id && active.timing.basis_sha256 === timing.basis_sha256 &&
          HASH.test(String(timing.basis_sha256 || ''))) {
        const entries = strictAssistantEntries(passport.timing?.entries, rows.length);
        const projection = {...audio, media:null, timing:{entries}, timingDropReason:null};
        if (await timingBasis(projection,rows) === timing.basis_sha256) return projection;
      }
    } catch (_) { /* bad or stale metadata must not create a playable interval */ }
    return {...audio, timing:null, timingDropReason:'ASSISTANT_VIDEO_TIMING_STALE'};
  }
  async function prepareAssistantTiming(text, rows, audio, record, videoId, imported, wordTiming, offsetMs) {
    const meta = parseMeta(text?.source_meta_json || text?.source_meta);
    if (!assistantEligible(text,meta) || meta.source?.media_package_ref || meta.source?.audio?.media || audio?.media)
      fail('ASSISTANT_VIDEO_READ_ONLY');
    if (!ID.test(String(videoId || ''))) fail('PLAYBACK_SOURCE_INVALID');
    const chosen = record ? selected(record) : null;
    if (chosen?.source && chosen.source.video_id !== videoId) fail('ASSISTANT_VIDEO_MISMATCH');
    offsetMs=offsetMs??chosen?.offset_ms??0;
    if(!Number.isSafeInteger(offsetMs)||Math.abs(offsetMs)>MAX_OFFSET_MS)fail('PLAYBACK_OFFSET_INVALID');
    const incoming = strictAssistantEntries(imported?.entries, rows.length);
    const merged = new Map(), words = new Map();
    const guarded = await guardAssistantTiming(text,rows,audio,record);
    const prior = chosen?.source ? await youtubeView(guarded,rows,record) : null;
    // Merge only independent row spans on this same video; never turn a legacy
    // span that covers multiple rows into a newly asserted per-row interval.
    if (prior?.entries) {
      const replaced = new Set(incoming.map(e => e.o));
      if (chosen.offset_ms!==offsetMs&&incoming.length!==rows.length) fail('ASSISTANT_VIDEO_OFFSET_MISMATCH');
      const retained = guarded.timing.entries.filter(e => !e.blind && !replaced.has(e.o));
      if (retained.length) for (const e of strictAssistantEntries(retained,rows.length)) merged.set(e.o,e);
      if (wordTiming) {
        const layer = wordTiming.validateLayer(meta.word_timing,rows.length);
        const replacement=new Map(incoming.map(e=>[e.o,e]));
        const original=new Map(guarded.timing.entries.map(e=>[e.o,e]));
        for (const row of layer?.rows || []) {
          const next=replacement.get(row.o), before=original.get(row.o);
          if (merged.has(row.o) || (next && before && next.t===before.t && next.end===before.end)) words.set(row.o,row);
        }
      }
    }
    for (const entry of incoming) merged.set(entry.o,entry);
    if (wordTiming && imported?.wordLayer) {
      const checked = wordTiming.validateLayer(imported.wordLayer, rows.length);
      const on = new Set(incoming.map(e => e.o));
      for (const row of checked?.rows || []) if (on.has(row.o)) words.set(row.o,row);
    }
    const entries = strictAssistantEntries([...merged.values()].sort((x,y) => x.o-y.o),rows.length);
    if(entries.some(e=>Math.round(e.t*1000)+offsetMs<0)) fail('PLAYBACK_OFFSET_OUTSIDE');
    const word_layer = words.size ? {schema:'row-word-timing-v1',rows:[...words.values()].sort((a,b)=>a.o-b.o)} : null;
    // Preview and persistence must accept the same candidate, including merged layers.
    checkedAssistantWords(word_layer,rows,entries);
    return {video_id:videoId,entries,word_layer,offset_ms:offsetMs,basis_sha256:await timingBasis({timing:{entries}},rows)};
  }
  function stableJson(value) {
    if (value == null || typeof value !== 'object') return JSON.stringify(value??null);
    if (Array.isArray(value)) return '['+value.map(stableJson).join(',')+']';
    return '{'+Object.keys(value).sort().map(k=>JSON.stringify(k)+':'+stableJson(value[k])).join(',')+'}';
  }
  function withoutAssistantClock(raw) {
    const m=parseMeta(raw);delete m.playback_source;delete m.word_timing;delete m.assistant_video_timing;
    if(m.source?.audio){
      for(const key of ['v','video','timing','timingMap','timingSource']) delete m.source.audio[key];
      if(!Object.keys(m.source.audio).length)delete m.source.audio;
    }
    if(m.source&&!Object.keys(m.source).length)delete m.source;
    return m;
  }
  function compareAssistantBody(local, incoming) {
    const rowShape = r => {
      let edit=r.edit_meta??null, sourceLine=r.source_line_index??null, sentence=r.sentence_index??null;
      const s=edit?._studio_source;
      // Bundle re-import maps null positions through Number(null) to zero.
      // Normalize only the exact synthetic v1 placeholder it creates, never
      // real segment identities or other provenance. The raw local wrapper
      // is still included in the SQL compare-and-swap and never overwritten.
      if(s?.schema==='studio-row-source-v1' && s.source_segment_id===null &&
          s.source_line_index===0 && s.sentence_index===0 && sourceLine===0 && sentence===0 &&
          !r.source_segment_id && !r.caption_segment_id && !r.source_segment_ids?.length &&
          Object.keys(s).sort().join(',')==='schema,sentence_index,source_line_index,source_segment_id'){
        edit={...edit};delete edit._studio_source;
        if(!Object.keys(edit).length)edit=null;
        sourceLine=sentence=null;
      }
      const niqqud=r.hebrew_niqqud ?? r.he_niqqud ?? '';
      // OPFS export projects stored niqqud as ASSERTED; assistant wire rows
      // already supply that exact value but omit the redundant authority flag.
      // Do not equate a real DERIVED or differently-sourced layer.
      const authority=r.niqqud_authority ?? (String(niqqud).trim() || edit?.edited?.he_niqqud ? 'ASSERTED' : null);
      return [r.order_index,r.hebrew_plain ?? r.he_plain ?? '',niqqud,
        r.russian ?? r.ru ?? '',r.translit ?? '',r.translit_ru ?? '',edit,r.meta ?? null,
        r.audio_asset_key ?? null,r.translation_provider ?? null,r.translation_meta ?? null,
        authority,r.niqqud_provenance ?? null,r.source_segment_id ?? null,r.source_segment_ids ?? null,
        r.caption_segment_id ?? null,sourceLine,sentence];
    };
    const same=(x,y)=>stableJson(x)===stableJson(y);
    if(!Array.isArray(local.rows)||!Array.isArray(incoming.rows)||!local.rows.length||local.rows.length!==incoming.rows.length||
        !local.rows.every((r,i)=>same(rowShape(r),rowShape(incoming.rows[i]))))return false;
    // Progress, bookmarks and notes are independently owned learner state, not
    // part of an artifact's media edit. They are deliberately never applied here.
    // The connector's original delivery omits optional wire defaults that
    // exportBundle materializes; an empty level/topic also round-trips as null.
    // These are the only accepted equivalences. A real setting/content difference
    // still refuses the whole in-place merge and never falls through to replace.
    const headValue=(t,k)=>{
      const v=t[k];
      if(k==='level'||k==='topic')return v===''?null:v;
      if(k==='source_text')return v??'';
      if(k==='is_pinned')return v==null||v===false?0:v===true?1:v;
      return v;
    };
    return ['text_key','title','level','tags','source_label','topic','source_text','corpus','table_model_meta',
      'text_audio_asset_key','created_at','is_pinned','pin_order','manual_smart_tag','tts_profile_json'].every(k=>same(headValue(local,k),headValue(incoming,k))) &&
      same(withoutAssistantClock(local.source_meta),withoutAssistantClock(incoming.source_meta));
  }
  function oneBundleText(bundle) {
    const list=bundle?.texts || bundle?.library?.texts;
    return Array.isArray(list)&&list.length===1?list[0]:null;
  }
  async function applySyncedAssistantTiming(ldb, localHead, bundle, at, reportRefusal) {
    const stale=code=>{reportRefusal?.(code);return 'stale';};
    if(!/^assistant:ao_[0-9a-f]{24}$/.test(localHead?.text_key || ''))return 'ordinary';
    const incoming=oneBundleText(bundle), id=String(localHead.id), key=localHead.text_key;
    if(incoming?.text_key!==key)return 'ordinary';
    const remote=parseMeta(incoming.source_meta), receipt=remote.assistant_video_timing;
    const row=(await ldb.dbQuery('SELECT id,text_key,is_archived,source_meta_json,updated_at FROM texts WHERE id=?',[id]))[0];
    if(!row || row.text_key!==key || row.is_archived || incoming.is_archived)return stale('ASSISTANT_VIDEO_CARD_UNAVAILABLE');
    const local=parseMeta(row.source_meta_json);
    if(!receipt&&!local.assistant_video_timing)return 'ordinary';
    if(!assistantEligible(row,local)||!assistantEligible(incoming,remote))return stale('ASSISTANT_VIDEO_CARD_INELIGIBLE');
    if(!Number.isFinite(Date.parse(at))||row.updated_at!==localHead.updated_at||Date.parse(row.updated_at)>=Date.parse(at))return stale('ASSISTANT_VIDEO_TIMESTAMP_CONFLICT');
    // Snapshot raw editorial columns before the async portable export. Compare
    // them again inside the update so an OPFS edit cannot race the merge.
    const columns='id,order_index,he_plain,he_niqqud,ru,translit,translit_ru,edit_meta_json,meta_json,translation_provider,translation_meta_json';
    const rowsSql='SELECT '+columns+' FROM sentences WHERE text_id=? ORDER BY order_index';
    const rows=await ldb.dbQuery(rowsSql,[id]);
    const version=JSON.stringify(rows.map(r=>columns.split(',').map(k=>r[k]??null)));
    const portable=oneBundleText(await ldb.exportBundle({textIds:[id],slim:true}));
    if(!portable||portable.text_key!==key||portable.updated_at!==row.updated_at)return stale('ASSISTANT_VIDEO_LOCAL_SNAPSHOT_CHANGED');
    let editorialRows=[];
    if(!compareAssistantBody(portable,incoming)){
      // A content edit never falls through to destructive bundle replacement.
      // Reconstruct the exact predecessor for this device from bounded revision history.
      const localRevision=local.playback_source?.revision||0;
      const events=(receipt?.editorial_history||[]).filter(e=>e.to_revision>localRevision);
      let cursor=localRevision;
      for(const e of events){if(e.from_revision!==cursor||e.to_revision!==cursor+1||!Array.isArray(e.rows))return stale('ASSISTANT_VIDEO_EDITORIAL_HISTORY_GAP');cursor=e.to_revision;}
      if(!events.length||cursor!==remote.playback_source?.revision)return stale('ASSISTANT_VIDEO_EDITORIAL_HISTORY_GAP');
      const before=JSON.parse(JSON.stringify(incoming));
      const changed=new Set();
      for(const e of [...events].reverse())for(const c of e.rows){
        if(!Number.isInteger(c.order_index)||!before.rows[c.order_index]||!compareAssistantBody({rows:[before.rows[c.order_index]]},{rows:[c.after]}))return stale('ASSISTANT_VIDEO_BAD_EDITORIAL_HISTORY');
        before.rows[c.order_index]=c.before;changed.add(c.order_index);
      }
      if(!compareAssistantBody(portable,before))return stale('ASSISTANT_VIDEO_LOCAL_CONTENT_CONFLICT');
      editorialRows=[...changed].map(i=>incoming.rows[i]);
      if(typeof ldb.applyAssistantVideoEdit!=='function')return stale('ASSISTANT_VIDEO_CLIENT_OUTDATED');
    }
    if(!receipt || receipt.schema!==ASSISTANT_TIMING || !remote.playback_source)return stale('ASSISTANT_VIDEO_REMOTE_TIMING_MISSING');
    const record=validate(remote.playback_source), active=selected(record);
    if(receipt.playback_revision!==record.revision || remote.source?.media_package_ref || remote.source?.audio?.media ||
        local.source?.media_package_ref || local.source?.audio?.media)return 'stale';
    if(local.playback_source){
      const previous=validate(local.playback_source);
      // Timing revisions are append-only; an old or divergent attachment must
      // never erase a newer local attachment just because its wall clock wins.
      if(previous.history.length>record.history.length ||
          !previous.history.every((entry,i)=>stableJson(entry)===stableJson(record.history[i])))return 'stale';
    }
    if(receipt.current){
      const current=receipt.current, audio=remote.source?.audio;
      if(!active.source||active.source.video_id!==current.video_id||audio?.video?.videoId!==current.video_id||
          parseVideoId(audio.video.url)!==current.video_id||active.timing.basis_sha256!==current.basis_sha256)return 'stale';
      if(current.start_seconds!=null&&(!Number.isFinite(current.start_seconds)||current.start_seconds<0||current.start_seconds>86400))return 'stale';
      if(current.basis_sha256===null){if(audio.timing?.entries?.length||remote.word_timing)return 'stale';}
      else {
        const timingRows=editorialRows.length?incoming.rows:rows;
        const candidate=await guardAssistantTiming(incoming,timingRows,audio,record);
        if(!candidate?.timing || !((await youtubeView(candidate,timingRows,record)).entries))return stale('ASSISTANT_VIDEO_TIMING_INVALID');
        checkedAssistantWords(remote.word_timing,timingRows,candidate.timing.entries);
      }
    }else if(receipt.current!==null||receipt.previous!==null) return 'stale';
    const next=parseMeta(local);
    for(const k of ['assistant_video_timing','playback_source','word_timing']){
      if(Object.prototype.hasOwnProperty.call(remote,k))next[k]=remote[k];else delete next[k];
    }
    if(remote.source?.audio)next.source={...next.source,audio:remote.source.audio};
    else if(next.source){delete next.source.audio;if(!Object.keys(next.source).length)delete next.source;}
    const serialized=JSON.stringify(next);
    if(editorialRows.length){
      // Cache by final content key before SQL: a failed CAS leaves only harmless
      // derived entries, never a partially edited row or a stale context on it.
      if(incoming.word_gloss_ai_layer){
        if(!globalThis.WordGlossAI?.remember)return stale('ASSISTANT_VIDEO_CONTEXT_UNAVAILABLE');
        const finalRows=incoming.rows.map((r,i)=>({...r,id:rows[i].id,text_id:id}));
        const hints=await globalThis.WordGlossAI.remember(incoming.word_gloss_ai_layer,finalRows);
        if(hints.rejected)return stale('ASSISTANT_VIDEO_CONTEXT_MISMATCH');
      }
      const result=await ldb.applyAssistantVideoEdit({id,key,updatedAt:row.updated_at,sourceMeta:row.source_meta_json??null,version,nextMeta:serialized,at,rows:editorialRows});
      return result==='applied'?'editorial-applied':stale('ASSISTANT_VIDEO_DB_CONFLICT');
    }
    await ldb.dbRun(`UPDATE texts SET source_meta_json=?,updated_at=? WHERE id=? AND text_key=?
      AND COALESCE(is_archived,0)=0 AND updated_at IS ? AND source_meta_json IS ?
      AND (SELECT json_group_array(json_array(${columns})) FROM (${rowsSql}))=?`,
      [serialized,at,id,key,row.updated_at,row.source_meta_json??null,id,version]);
    const saved=(await ldb.dbQuery('SELECT source_meta_json,updated_at FROM texts WHERE id=?',[id]))[0];
    return saved?.source_meta_json===serialized&&saved.updated_at===at?'applied':'stale';
  }
  function createRepository(adapter) {
    const one = async id => (await adapter.dbQuery('SELECT id,source_meta_json FROM texts WHERE id=?',[String(id)]))[0] || null;
    async function assistantChange(id, expected, proposal, rollback) {
      id = String(id);
      const row = (await adapter.dbQuery('SELECT id,text_key,is_archived,source_meta_json,updated_at FROM texts WHERE id=?',[id]))[0];
      if (!row) fail('PLAYBACK_TEXT_MISSING');
      const raw = row.source_meta_json ?? null, meta = parseMeta(raw);
      if (!assistantEligible(row,meta) || meta.source?.media_package_ref || meta.source?.audio?.media)
        fail('ASSISTANT_VIDEO_READ_ONLY');
      if (raw !== expected.sourceMeta || row.text_key !== expected.textKey) fail('PLAYBACK_SOURCE_STALE');
      const records = meta.playback_source ? validate(meta.playback_source) : null;
      const source = records ? selected(records) : (expected.record ? selected(expected.record) : null);
      const old = meta.assistant_video_timing;
      const rows = await adapter.dbQuery('SELECT order_index,he_plain,he_niqqud FROM sentences WHERE text_id=? ORDER BY order_index',[id]);
      const rowKey = JSON.stringify(rows.map(r => [r.order_index,r.he_plain,r.he_niqqud]));
      if (rowKey !== expected.rowKey) fail('ASSISTANT_VIDEO_ROWS_CHANGED');
      let sourceInput, basis, current, previous;
      if (rollback) {
        if (old?.schema !== ASSISTANT_TIMING || !old.previous || old.playback_revision !== records?.revision)
          fail('ASSISTANT_VIDEO_ROLLBACK_UNAVAILABLE');
        const past = old.previous;
        sourceInput = past.source ? {url:past.source.url,offset_ms:past.source.offset_ms} : {remove:true};
        current = past.current || null;
        basis = current?.basis_sha256 || past.source?.basis_sha256 || null;
        if (current && (current.video_id !== parseVideoId(sourceInput.url) ||
            await timingBasis({timing:{entries:strictAssistantEntries(past.audio?.timing?.entries,rows.length)}},rows) !== basis))
          fail('ASSISTANT_VIDEO_ROWS_CHANGED');
        if (past.audio) meta.source.audio = past.audio; else delete meta.source.audio;
        if (past.word_timing) meta.word_timing = past.word_timing; else delete meta.word_timing;
        if (!past.had_source && !Object.keys(meta.source).length) delete meta.source;
        previous = null;
      } else {
        if (!proposal || !ID.test(String(proposal.video_id || ''))) fail('ASSISTANT_VIDEO_TIMING_INVALID');
        if (source?.source && source.source.video_id !== proposal.video_id) fail('ASSISTANT_VIDEO_MISMATCH');
        const entries = strictAssistantEntries(proposal.entries,rows.length);
        basis = await timingBasis({timing:{entries}},rows);
        if (!basis || basis !== proposal.basis_sha256) fail('ASSISTANT_VIDEO_ROWS_CHANGED');
        const explicitStart=proposal.start_seconds;
        if(explicitStart!=null&&(!Number.isFinite(explicitStart)||explicitStart<0||explicitStart>86400))fail('PLAYBACK_START_INVALID');
        const offset=proposal.offset_ms??source?.offset_ms??0;
        if(!Number.isSafeInteger(offset)||Math.abs(offset)>MAX_OFFSET_MS||entries.some(e=>Math.round(e.t*1000)+offset<0))
          fail('PLAYBACK_OFFSET_INVALID');
        const start=explicitStart??playbackStart(meta,{source:{video_id:proposal.video_id}});
        current = {video_id:proposal.video_id,basis_sha256:basis,...(start!=null?{start_seconds:start}:{})};
        if (old?.schema === ASSISTANT_TIMING && current.video_id === old.current?.video_id && basis === old.current?.basis_sha256 &&
            current.start_seconds === old.current?.start_seconds && source?.offset_ms === offset &&
            JSON.stringify(meta.word_timing || null) === JSON.stringify(proposal.word_layer || null)) return records;
        previous = {had_source:!!meta.source,audio:meta.source?.audio || null,word_timing:meta.word_timing || null,
          current:old?.schema === ASSISTANT_TIMING && old.current?.video_id === source?.source?.video_id ? old.current : null,
          source:source?.source ? {url:source.source.url,offset_ms:source.offset_ms,basis_sha256:source.timing.basis_sha256} : null};
        const url = canonicalUrl(proposal.video_id);
        const timed=new Set(entries.map(e=>e.o));
        meta.source = {...meta.source,audio:{...meta.source?.audio,v:1,video:{platform:'youtube',videoId:proposal.video_id,url},timing:{entries},
          timingSource:'assistant-video-timing',timingMap:{source:'assistant-video-timing',row_seg_idx:rows.map((_,i)=>timed.has(i)?i:null)}}};
        if (proposal.word_layer) meta.word_timing = checkedAssistantWords(proposal.word_layer,rows,entries); else delete meta.word_timing;
        sourceInput = {url,offset_ms:offset,confirmed:true};
      }
      const next = append(records,sourceInput,{basis_sha256:basis});
      meta.playback_source = next;
      meta.assistant_video_timing = {schema:ASSISTANT_TIMING,playback_revision:next.revision,current,previous};
      const serialized = JSON.stringify(meta);
      const touched=new Date(Math.max(Date.now(),(Date.parse(row.updated_at)||0)+1)).toISOString();
      await adapter.dbRun(`UPDATE texts SET source_meta_json=?,updated_at=? WHERE id=? AND text_key=?
        AND COALESCE(is_archived,0)=0 AND source_meta_json IS ? AND updated_at IS ?
        AND (SELECT json_group_array(json_array(order_index,he_plain,he_niqqud))
          FROM (SELECT order_index,he_plain,he_niqqud FROM sentences WHERE text_id=? ORDER BY order_index))=?`,
        [serialized,touched,id,row.text_key,raw,row.updated_at,id,rowKey]);
      const after = await one(id);
      if (!after || after.source_meta_json !== serialized) fail('PLAYBACK_SOURCE_STALE');
      return next;
    }
    return {
      saveAssistantTiming: (id, expected, proposal) => assistantChange(id,expected,proposal,false),
      rollbackAssistantTiming: (id, expected) => assistantChange(id,expected,null,true),
      async read(id) { const row = await one(id); if (!row) fail('PLAYBACK_TEXT_MISSING'); const meta = parseMeta(row.source_meta_json); return meta.playback_source ? validate(meta.playback_source) : null; },
      async save(id, input, options) {
        options = options || {};
        const row = await one(id); if (!row) fail('PLAYBACK_TEXT_MISSING');
        const meta = parseMeta(row.source_meta_json); if (isPublished(meta)) fail('PLAYBACK_PUBLISHED_READ_ONLY');
        const previous = meta.playback_source ? validate(meta.playback_source) : null;
        if (options.expected_revision !== (previous ? previous.revision : 0)) fail('PLAYBACK_SOURCE_STALE');
        const next = append(previous,input,options); meta.playback_source = next;
        const serialized = JSON.stringify(meta);
        // One atomic statement; no SELECT ... then unconditional overwrite of another tab's edit.
        await adapter.dbRun('UPDATE texts SET source_meta_json=?,updated_at=? WHERE id=? AND source_meta_json IS ?',
          [serialized,new Date().toISOString(),String(id),row.source_meta_json == null ? null : row.source_meta_json]);
        const after = await one(id);
        if (!after || after.source_meta_json !== serialized) fail('PLAYBACK_SOURCE_STALE');
        return next;
      }
    };
  }
  return {SCHEMA,MAX_REVISIONS,parseVideoId,parseStartSeconds,canonicalUrl,sourceShareUrl,validate,selected,append,fromLegacy,fromText,fromPackageReference,
    parseMeta,isPublished,timingBasis,basisMatches,rebindBasis,youtubeView,playbackAudio,safeEntries,digest,createRepository,
    assistantEligible,guardAssistantTiming,prepareAssistantTiming,applySyncedAssistantTiming};
});
