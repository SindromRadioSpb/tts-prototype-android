// public/js/studio-import.js
// W1 «Импорт»: единая точка входа внешнего контента (URL/файл/фото) в Студию.
// Канон: docs/planning/STUDIO_INGEST_W1_IMPLEMENTATION_PLAN_2026_07_25.md.
// Извлечение делает сервер (/api/ingest/*); модуль приземляет ЧИСТЫЙ ТЕКСТ в
// #inputText и публикует провенанс-паспорт window.v3LastImportMeta (R9: derived).
// Зависимости-глобалы Студии: geminiKeyGet(), showToast(), t(), #inputText.
(function () {
  "use strict";

  var HE_RE = /^(iw|he)\b/i;
  // Mirrors StudioYtPlayer's ID_RE so every generated YouTube href is built from a validated id.
  var VIDEO_ID_RE = /^[A-Za-z0-9_-]{11}$/;
  var DOWNR_INTENT_KEY = "studio.downr-handoff.v1";
  var DOWNR_INTENT_TTL_MS = 24 * 60 * 60 * 1000;
  var OCR_DRAFT_KEY = "studio.ocr-draft.v1";
  var OCR_DRAFT_TTL_MS = 7 * 24 * 60 * 60 * 1000;
  var OCR_DRAFT_MAX_TEXT_CHARS = 1_000_000;

  // OCR is a paid, user-correctable intermediate artifact.  Keep only the explicit provider
  // evidence needed to resume the preview; never persist file bytes or a BYOK credential.  The
  // server remains the immutable model cache keyed by file SHA + model/prompt/schema, while this
  // small browser draft protects the UI against reload/accidental tab closure.
  function discardOcrDraft(storage) {
    try { if (storage && typeof storage.removeItem === "function") storage.removeItem(OCR_DRAFT_KEY); } catch (_) {}
  }

  function cleanOcrPage(page) {
    var p = page && typeof page === "object" && !Array.isArray(page) ? page : {};
    var out = {};
    ["page_index", "pageIndex", "sourcePage"].forEach(function (key) {
      if (Number.isSafeInteger(p[key]) && p[key] > 0) out[key] = p[key];
    });
    ["text", "sourceFilename", "sourceSha256"].forEach(function (key) {
      if (typeof p[key] === "string") out[key] = p[key];
    });
    if (Array.isArray(p.warnings)) out.warnings = p.warnings.map(String).slice(0, 20);
    return out;
  }

  function buildOcrDraft(preview, reviewedText, nowMs) {
    var p = preview && typeof preview === "object" && !Array.isArray(preview) ? preview : null;
    if (!p || ["pdf", "image"].indexOf(p.kind) < 0) return null;
    var rawText = typeof p.text === "string" ? p.text : "";
    var editedText = typeof reviewedText === "string" ? reviewedText : rawText;
    if (!rawText.trim() || rawText.length > OCR_DRAFT_MAX_TEXT_CHARS || editedText.length > OCR_DRAFT_MAX_TEXT_CHARS) return null;
    var savedAt = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();
    var safePreview = {
      kind: p.kind,
      source: typeof p.source === "string" ? p.source.slice(0, 512) : "",
      method: typeof p.method === "string" ? p.method : null,
      model: typeof p.model === "string" ? p.model : null,
      requestedModel: typeof p.requestedModel === "string" ? p.requestedModel : null,
      modelVersion: typeof p.modelVersion === "string" ? p.modelVersion : null,
      promptId: typeof p.promptId === "string" ? p.promptId : null,
      schemaId: typeof p.schemaId === "string" ? p.schemaId : null,
      fileSha256: typeof p.fileSha256 === "string" && /^[a-f0-9]{64}$/i.test(p.fileSha256) ? p.fileSha256.toLowerCase() : null,
      pages: Array.isArray(p.pages) ? p.pages.slice(0, 500).map(cleanOcrPage) : [],
      fromCache: p.fromCache === true,
      cacheKey: typeof p.cacheKey === "string" ? p.cacheKey.slice(0, 256) : null,
      warnings: Array.isArray(p.warnings) ? p.warnings.map(String).slice(0, 100) : [],
      text: rawText,
    };
    return { v: 1, saved_at_ms: savedAt, expires_at_ms: savedAt + OCR_DRAFT_TTL_MS,
             preview: safePreview, reviewed_text: editedText };
  }

  function writeOcrDraft(storage, preview, reviewedText, nowMs) {
    var draft = buildOcrDraft(preview, reviewedText, nowMs);
    if (!draft || !storage || typeof storage.setItem !== "function") return false;
    try { storage.setItem(OCR_DRAFT_KEY, JSON.stringify(draft)); return true; }
    catch (_) { return false; }
  }

  function readOcrDraft(storage, nowMs) {
    var raw = null;
    try { raw = storage && typeof storage.getItem === "function" ? storage.getItem(OCR_DRAFT_KEY) : null; }
    catch (_) { return null; }
    if (!raw) return null;
    var value = null;
    try { value = JSON.parse(raw); } catch (_) { discardOcrDraft(storage); return null; }
    var now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    var rebuilt = value && value.v === 1
      ? buildOcrDraft(value.preview, value.reviewed_text, value.saved_at_ms)
      : null;
    var valid = !!rebuilt && Number.isSafeInteger(value.saved_at_ms) && Number.isSafeInteger(value.expires_at_ms)
      && value.expires_at_ms === value.saved_at_ms + OCR_DRAFT_TTL_MS && value.expires_at_ms > now;
    if (!valid) { discardOcrDraft(storage); return null; }
    return { preview: rebuilt.preview, reviewedText: rebuilt.reviewed_text,
             savedAtMs: value.saved_at_ms, expiresAtMs: value.expires_at_ms };
  }

  // B2: this is an intent to continue, never a download receipt. It deliberately contains no
  // media bytes, credentials or success assertion and expires after one day.
  function discardDownrIntent(storage) {
    try { if (storage && typeof storage.removeItem === "function") storage.removeItem(DOWNR_INTENT_KEY); } catch (_) {}
  }

  function readDownrIntent(storage, nowMs) {
    var raw = null;
    try { raw = storage && typeof storage.getItem === "function" ? storage.getItem(DOWNR_INTENT_KEY) : null; } catch (_) { return null; }
    if (!raw) return null;
    var value = null;
    try { value = JSON.parse(raw); } catch (_) { discardDownrIntent(storage); return null; }
    var allowed = ["video_id", "created_at_ms", "expires_at_ms", "next_action"];
    var keys = value && typeof value === "object" && !Array.isArray(value) ? Object.keys(value) : [];
    var now = Number.isFinite(Number(nowMs)) ? Number(nowMs) : Date.now();
    var valid = keys.length === allowed.length && keys.every(function (key) { return allowed.indexOf(key) >= 0; })
      && VIDEO_ID_RE.test(String(value.video_id || ""))
      && Number.isSafeInteger(value.created_at_ms) && Number.isSafeInteger(value.expires_at_ms)
      && value.expires_at_ms === value.created_at_ms + DOWNR_INTENT_TTL_MS
      && value.next_action === "choose-downloaded-media" && value.expires_at_ms > now;
    if (!valid) { discardDownrIntent(storage); return null; }
    return value;
  }

  function writeDownrIntent(storage, videoId, nowMs) {
    var id = String(videoId || "");
    if (!VIDEO_ID_RE.test(id)) return null;
    var created = Number.isFinite(Number(nowMs)) ? Math.round(Number(nowMs)) : Date.now();
    var value = { video_id: id, created_at_ms: created, expires_at_ms: created + DOWNR_INTENT_TTL_MS,
                  next_action: "choose-downloaded-media" };
    try { if (!storage || typeof storage.setItem !== "function") return null; storage.setItem(DOWNR_INTENT_KEY, JSON.stringify(value)); }
    catch (_) { return null; }
    return value;
  }

  // Целевой язык продукта — иврит (seg-режим работает только he-ru). Алфавитный список дорожек
  // бесполезен: у одного ролика их бывает 64, и нужная тонет. Поэтому иврит проверяется первым.
  // Pure — no DOM — exported below for Node (tests/importTrackHint.test.js) and for the browser
  // via window.StudioImport.chooseTrackHint, following the split used in studio-media-karaoke.js.
  // `more` means the SAME thing in every branch below: how many additional DISTINCT languages
  // (never raw track count — one language routinely has both a manual and an auto-generated
  // track, e.g. English) exist beyond the one(s) already named in the primary message. Whole-
  // branch review 2026-07-28 found the HeManual/HeAuto branches counting tracks while NoHe counted
  // unique names — same word, two different promises. Dedup key: languageCode when present
  // (stable identifier), falling back to languageName only for tracks missing a code.
  function uniqueLangCount(tracks) {
    var ids = tracks.map(function (t) { return String((t && (t.languageCode || t.languageName)) || "").toLowerCase(); })
                     .filter(Boolean);
    return ids.filter(function (v, i) { return ids.indexOf(v) === i; }).length;
  }

  function chooseTrackHint(list, confirmed) {
    var tracks = Array.isArray(list) ? list : [];
    if (!tracks.length) {
      return { key: confirmed ? "studio.import.captionsTracksNone" : "studio.import.captionsTracksPending" };
    }
    var he = tracks.filter(function (t) { return t && HE_RE.test(String(t.languageCode || "")); });
    var heManual = he.filter(function (t) { return t.kind !== "asr"; });
    if (heManual.length) {
      // -1: Hebrew itself is already named by the HeManual key, don't recount it as "more".
      return { key: "studio.import.captionsTracksHeManual", more: Math.max(0, uniqueLangCount(tracks) - 1) };
    }
    if (he.length) {
      return { key: "studio.import.captionsTracksHeAuto", more: Math.max(0, uniqueLangCount(tracks) - 1) };
    }
    var manual = tracks.filter(function (t) { return t.kind !== "asr"; });
    var pool = manual.length ? manual : tracks;
    var names = pool.map(function (t) { return t.languageName || t.languageCode; }).filter(Boolean);
    var uniq = names.filter(function (v, i) { return names.indexOf(v) === i; });
    return { key: "studio.import.captionsTracksNoHe", langs: uniq.slice(0, 3).join(", "),
             more: Math.max(0, uniq.length - 3) };
  }

  // Russian needs three plural forms (1 язык / 2-4 языка / 0,5+,11-14 языков — standard CLDR "one/
  // few/many" split); English and Hebrew only distinguish singular (n===1) from everything else.
  // No ICU/plural machinery exists in this codebase's i18n core (public/i18n/index.js — plain
  // {param} substitution only), so the category is resolved here and mapped to one of three
  // locale keys rather than teaching the whole i18n engine CLDR rules for one string.
  function pluralCategory(n, locale) {
    if (locale === "ru") {
      var mod10 = n % 10, mod100 = n % 100;
      if (mod10 === 1 && mod100 !== 11) return "one";
      if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return "few";
      return "many";
    }
    return n === 1 ? "one" : "many"; // en, he: binary singular/plural
  }

  // B+C hardening: portable row/source identity lives in edit_meta_json, not in a new DB
  // column. This keeps the slice additive while separating three historically-confused facts:
  // the ASR source segment, the original source-line index, and the premium segmenter's own
  // sentence ordinal. Provider indices remain cross-checks; the stable id is derived from the
  // physical media hash when the provider did not supply one.
  function finiteIndex(value) {
    if(value==null||value==='')return null;
    var n = Number(value);
    return Number.isInteger(n) && n >= 0 ? n : null;
  }

  function parseObject(raw) {
    if (!raw) return {};
    if (typeof raw === "object" && !Array.isArray(raw)) return Object.assign({}, raw);
    try {
      var parsed = JSON.parse(String(raw));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch (_) { return {}; }
  }

  function mediaSourceSha(holder) {
    var h = holder && holder.source ? holder.source : holder;
    var audio = h && h.audio ? h.audio : (h && h.captions ? h.captions : h);
    var sha = audio && audio.media && audio.media.sha256;
    return typeof sha === "string" && /^[a-f0-9]{64}$/i.test(sha.trim()) ? sha.trim().toLowerCase() : null;
  }

  function rowEditMetaForSave(row, audio, rowIndex) {
    var r = row || {};
    var meta = parseObject(r.edit_meta_json != null ? r.edit_meta_json : r.edit_meta);
    var glossOrigin = r._v3_sentenceId || r.id || r.stable_row_id || r.row_id || r._lpGlossOccurrenceId;
    if (typeof glossOrigin === "string") meta._word_gloss_origin_id = glossOrigin;
    var timingEntries = audio && audio.timing && Array.isArray(audio.timing.entries)
      ? audio.timing.entries : [];
    var entry = timingEntries.find(function (e) {
      return e && finiteIndex(e.row) === finiteIndex(rowIndex);
    }) || timingEntries[rowIndex] || null;
    var provenIndexes = audio && audio.timingMap && Array.isArray(audio.timingMap.row_seg_idx)
      ? audio.timingMap.row_seg_idx : [];
    var segIndex = finiteIndex(provenIndexes[rowIndex]);
    if (segIndex == null) segIndex = finiteIndex(entry && entry.seg);
    var segments = audio && Array.isArray(audio.segments) ? audio.segments : [];
    if(segIndex==null){
      // Missing timing is not segment zero. Preserve source identity independently of
      // the clock, but only for an unambiguous whole-row match (never ordinal guessing).
      var normalize=function(value){return String(value||'').normalize('NFD').replace(/\p{M}/gu,'').replace(/\s+/g,' ').trim();};
      var rowText=normalize(r.he||r.he_plain),matches=[];
      if(rowText)segments.forEach(function(s,i){if(normalize(s&&s.text)===rowText)matches.push(i);});
      if(matches.length===1)segIndex=matches[0];
    }
    var segment = segIndex != null ? segments[segIndex] : null;
    var sourceLine = finiteIndex(r.source_line_index);
    if (sourceLine == null) sourceLine = segIndex;
    var sourceSegmentIds = segment && Array.isArray(segment.source_segment_ids)
      ? segment.source_segment_ids.map(String).filter(Boolean).filter(function (v, i, a) { return a.indexOf(v) === i; })
      : [];
    var captionSegmentId = r.caption_segment_id || r.captionSegmentId ||
      (segment && segment.caption_segment_id) || null;
    var sourceSegmentId = r.source_segment_id || r.sourceSegmentId ||
      sourceSegmentIds[0] || (segment && (segment.source_segment_id || segment.id)) || null;
    var sha = mediaSourceSha(audio);
    if (!sourceSegmentId && sha && segIndex != null) sourceSegmentId = "asrseg:" + sha + ":" + segIndex;

    var mapSource = String((audio && audio.timingMap && audio.timingMap.source) || "");
    var sentenceIndex = finiteIndex(r.sentence_index);
    // In seg-mode `segment_index` is the source segment; in premium mode it is the
    // segmenter's sentence ordinal. Persist it as sentence_index only in the latter case.
    if (sentenceIndex == null && mapSource.indexOf("segment_index") !== 0) {
      sentenceIndex = finiteIndex(r.segment_index);
    }
    if (!sourceSegmentId && sourceLine == null && sentenceIndex == null) {
      if (meta._word_gloss_origin_id) return JSON.stringify(meta);
      return r.edit_meta_json != null ? r.edit_meta_json : (r.edit_meta != null ? r.edit_meta : null);
    }
    meta._studio_source = captionSegmentId || sourceSegmentIds.length ? {
      schema: "studio-row-source-v2",
      source_segment_id: sourceSegmentId ? String(sourceSegmentId) : null,
      source_segment_ids: sourceSegmentIds.length ? sourceSegmentIds : (sourceSegmentId ? [String(sourceSegmentId)] : []),
      caption_segment_id: captionSegmentId ? String(captionSegmentId) : null,
      source_line_index: sourceLine,
      sentence_index: sentenceIndex,
    } : {
      schema: "studio-row-source-v1",
      source_segment_id: sourceSegmentId ? String(sourceSegmentId) : null,
      source_line_index: sourceLine,
      sentence_index: sentenceIndex,
    };
    return JSON.stringify(meta);
  }

  function restorePortableRowIdentity(row, rawMeta) {
    var out = Object.assign({}, row || {});
    var src = parseObject(rawMeta)._studio_source;
    if (!src || (src.schema !== "studio-row-source-v1" && src.schema !== "studio-row-source-v2")) return out;
    if (src.source_segment_id) out.source_segment_id = String(src.source_segment_id);
    if (src.schema === "studio-row-source-v2") {
      if (Array.isArray(src.source_segment_ids)) out.source_segment_ids = src.source_segment_ids.map(String).filter(Boolean);
      if (src.caption_segment_id) out.caption_segment_id = String(src.caption_segment_id);
    }
    var line = finiteIndex(src.source_line_index);
    var sentence = finiteIndex(src.sentence_index);
    if (line != null) out.source_line_index = line;
    if (sentence != null) out.sentence_index = sentence;
    return out;
  }

  function importSessionResetPatch() {
    // `source` is reset for the same reason as `title`: it describes the PREVIOUS material.
    // Carrying it over made the draft header credit a new import to an unrelated file.
    return { mode: "draft", textId: null, baseTextId: null, resumeSentenceId: null,
             title: null, source: null, openMode: null };
  }

  // Which source string the save dialog should offer. The sticky default (the user's last
  // typed source) exists for hand-written texts; a material that carries its OWN file
  // provenance must never inherit it. This rule used to live inline in the dialog and was
  // keyed to provider === "subtitle-track", so every other media import — a local-companion
  // ASR run, say — silently kept the previous material's filename.
  function saveMetaSourcePrefill(input) {
    var o = input || {};
    var existing = String(o.existingSource == null ? "" : o.existingSource).trim();
    if (existing) return existing;
    var own = materialOwnSource(o.geminiMeta, o.importMeta);
    if (own) return own;
    return String(o.stickyDefault == null ? "" : o.stickyDefault).trim();
  }

  // A material's own provenance, or "" when it has none. Bound media is the proof that the
  // meta describes THIS text: a loose import meta left over from an earlier run must not be
  // allowed to overrule the user's remembered default.
  function materialOwnSource(geminiMeta, importMeta) {
    var g = geminiMeta || null;
    if (g && g.provider === "subtitle-track") {
      var sub = String((g.source && g.source.source) || "").trim();
      if (sub) return sub;
    }
    var im = importMeta || null;
    if (im && im.media_package_ref && im.media_package_ref.package_id) {
      var named = String(im.source == null ? "" : im.source).trim();
      // Bound media proves the meta describes THIS text; it does not prove that `source` is a
      // file name. It can be an internal marker such as "workspace-revision", and offering
      // that as provenance writes a technical token into the user's library — worse than the
      // remembered default it replaced. Provenance is a media FILE, extension included.
      if (looksLikeMediaFileName(named)) return named;
    }
    return "";
  }

  var MEDIA_FILE_NAME = /\.(mp4|m4v|mkv|mov|webm|avi|ts|m4a|mp3|aac|wav|flac|ogg|opus|wma)$/i;

  function looksLikeMediaFileName(value) {
    return MEDIA_FILE_NAME.test(String(value == null ? "" : value).trim());
  }

  // A validated ASR preview deliberately nulls a non-monotonic mark instead of pretending that
  // it is playable. The immutable raw track, however, must retain the provider's actual mark:
  // replacing it with a guessed neighbour/interpolation would turn a local verdict into canon,
  // while persisting null violates the caption-track contract and used to abort the whole Media
  // Package. Keep the asserted mark, label that one segment blind, and let karaoke omit it.
  function mediaSegmentsForPromotion(sourceSegments, validatedSegments) {
    var source = Array.isArray(sourceSegments) ? sourceSegments : [];
    var validated = Array.isArray(validatedSegments) ? validatedSegments : [];
    return source.map(function (segment, index) {
      var raw = segment || {}, checked = validated[index] || null;
      var start = typeof raw.start === "number" && isFinite(raw.start) ? raw.start : null;
      var end = typeof raw.end === "number" && isFinite(raw.end) && start !== null && raw.end > start
        ? raw.end : null;
      var flags = Array.isArray(raw.quality_flags) ? raw.quality_flags.map(String).filter(Boolean) : [];
      var blind = !!raw.blind || !checked || checked.start === null;
      if (blind && flags.indexOf("blind") < 0) flags.push("blind");
      return {
        i: index, id: raw.id || raw.source_segment_id || undefined,
        // Same single-line text as the preview: a raw segment with an embedded break would
        // make the corrected track disagree with the composer line by line.
        start: start, end: end, text: String(raw.text == null ? "" : raw.text).replace(/\s*[\r\n\u2028\u2029]+\s*/g, " ").trim(),
        speaker: raw.speaker == null ? null : String(raw.speaker),
        quality_flags: flags, blind: blind,
      };
    });
  }

  // ── S12.5 T4: STALE-TAB GUARD (чистое сравнение версий) ──────────────────────────────────────
  // Диагностическая сессия 2026-07-29 потратила целую гипотезу (H1) на вопрос «а каким кодом
  // вообще сделан этот прогон?» — вкладка владельца жила 35 минут, за это время прод успел уехать
  // на две версии вперёд, и доказать свежесть удалось только feature-детекцией в консоли.
  //
  // ЧТО С ЧЕМ СРАВНИВАЕТСЯ (разведка §5 дизайн-пакета — наивный вариант НЕ работает):
  //   pageVersion   = window.APP_VERSION — ЛИТЕРАЛ, зашитый в сам документ index.html. Это
  //                   единственное, что стареет ВМЕСТЕ со вкладкой.
  //   serverVersion = j.version из /api/client-config — сервер читает CACHE_VERSION из sw.js.
  // Использовать window.__v3AppVersion (index.html) для guard-а НЕЛЬЗЯ: он заполняется ОТВЕТОМ
  // СЕРВЕРА, т.е. это версия сервера в маске версии страницы — старая вкладка спросит сервер,
  // получит новую версию, запишет её себе и «докажет» собственную свежесть.
  //
  // FAIL-OPEN (R11): устаревание — это ФАКТ, который нужно доказать. Нет одной из версий (старый
  // прод без штампа, сетевая ошибка, урезанный ответ) — доказательства нет, прогон идёт. Выдумать
  // «страница устарела» на пустом месте значит заблокировать владельцу единственную рабочую
  // кнопку по подозрению.
  function isStaleTab(pageVersion, serverVersion) {
    var p = typeof pageVersion === "string" ? pageVersion.trim().replace(/^v/i, "") : "";
    var s = typeof serverVersion === "string" ? serverVersion.trim().replace(/^v/i, "") : "";
    if (!p || !s) return false;
    return p !== s;
  }

  // S12.3 (владелец 2026-07-28, живая 117-мин/8-окон приёмка): транскрипт содержал КРУПНЫЕ
  // ДУБЛИ-БЛОКИ. Диагноз по паре источник/результат: (1) модель «заезжает» за запрошенный
  // диапазон range-промта (ASR_RANGE_PROMPT «ONLY a..b» нарушается) → следующий вызов честно
  // транскрибирует ТОТ ЖЕ звук заново — дубль. (2) каскад: у заехавших сегментов немонотонные
  // метки относительно предыдущего сегмента ЭТОГО ЖЕ вызова → mergeWindowSegments честно обнуляет
  // их start (R11) → findCoverageGaps видит ЛОЖНУЮ «дыру» там, где материал уже покрыт → добор
  // транскрибирует тот же участок ЕЩЁ раз → ещё одна копия; бисекция (S12.2) добавляет свои
  // границы с тем же перехлёстом. Фикс: клиппинг результата КАЖДОГО ranged-вызова (окно/половина
  // бисекции/добор — НЕ single null-диапазон, там нет запрошенного числового диапазона) к его
  // СОБСТВЕННОМУ диапазону сразу после parse, ДО merge/findCoverageGaps:
  //   - числовой start вне [startSec-TOL, endSec+TOL] → модель нарушила SCOPE, этот текст не наш —
  //     его уже честно даёт (или даст) СВОЙ вызов; отбрасываем. (R11-оговорка: «текст всегда
  //     сохраняется» — про ненадёжный тайминг НАШЕГО материала; чужой диапазон — не наш текст.)
  //   - null-start (модель не проставила метку) сохраняется, если БЛИЖАЙШИЙ (по позиции, с любой
  //     стороны) числовой сосед — in-range: он структурно привязан к нашему материалу. Голова/хвост
  //     из сплошных null, чей единственный числовой сосед отброшен, — тоже отбрасывается (это,
  //     скорее всего, продолжение чужого заехавшего блока, а не наш текст).
  // S12.4: у ranged-ОКНА (и половины бисекции) допуск ОСЛАБЛЕН до tolSec = ASR_STITCH_CLIP_TOL_SEC
  // (перекрытие+30). Причина: после S12.4 промт требует ЧЕСТНЫХ меток, и честная метка реплики,
  // начавшейся чуть раньше a или кончившейся чуть позже b, ЛЕГИТИМНО выпадает за диапазон — её
  // нельзя выбрасывать, она нужна шву (stitchWindowSegments ищет по ней якорь). Отбрасывается
  // только «далеко вне» — заезд на минуты, как в живой 117-мин приёмке. Добор (heal) остаётся на
  // СТРОГОМ допуске 2с: у доборной зоны нет соседа, шва там нет, и лишний текст оттуда никто не
  // дедуплицирует.
  var ASR_CLIP_TOLERANCE_SEC = 2; // граница реплики может чуть плавать; большой перехлёст = чужой диапазон

  function clipSegmentsToRange(segments, startSec, endSec, tolSec) {
    var list = Array.isArray(segments) ? segments : [];
    var tol = (typeof tolSec === "number" && isFinite(tolSec)) ? tolSec : ASR_CLIP_TOLERANCE_SEC;
    var lo = startSec - tol, hi = endSec + tol;
    // Pass 1: числовые start классифицируются in-range(true)/out-of-range(false); null (модель не
    // дала метку) остаётся неопределённым (null в этом массиве) до pass 2.
    var inRange = list.map(function (s) {
      if (typeof s.start !== "number" || !isFinite(s.start)) return null;
      return s.start >= lo && s.start <= hi;
    });
    // Pass 2: null-start наследует статус от БЛИЖАЙШЕГО числового соседа с любой стороны (OR —
    // хватает одной подтверждающей стороны, см. комментарий выше); если оба отсутствуют/отброшены
    // (голова/хвост подряд идущих null у отброшенного края) — отбрасываем.
    var out = [];
    for (var i = 0; i < list.length; i++) {
      if (inRange[i] !== null) { if (inRange[i]) out.push(list[i]); continue; }
      var leftOk = false;
      for (var l = i - 1; l >= 0; l--) { if (inRange[l] !== null) { leftOk = inRange[l]; break; } }
      var rightOk = false;
      for (var r = i + 1; r < list.length; r++) { if (inRange[r] !== null) { rightOk = inRange[r]; break; } }
      if (leftOk || rightOk) out.push(list[i]);
    }
    return out;
  }

  // W2-S12: оркестратор окон ASR. Pure-логика с инъекцией transcribe/parse — тестируется в Node
  // фейками (tests/runWindowedAsr.test.js); сетевые вызовы даёт Task 4. Дизайн §4.3.
  // ВАЖНО (R11): добор дыры — ×1 на дыру, максимум maxHeals доборов на прогон; остаток дыр
  // никогда не маскируется — уходит в coverageGaps + warning ASR_COVERAGE_GAP.
  async function runWindowedAsr(deps) {
    var A2 = (typeof window !== "undefined") ? window.AsrTranscript : require("./asr-transcript.js");
    var wins = A2.asrWindows(deps.durationSec);
    var single = wins.length === 1;
    var windowSegments = (deps.priorWindows || []).slice();
    // Провенанс готовых окон переезжает в резюм ВМЕСТЕ с сегментами (whole-branch ревью S12.5).
    // Пересборка «с нуля» ({startSec,endSec,retries:0}) стирала всё, что прошлый заход выяснил об
    // этих окнах: rejectedReplay/skippedRanges/bisected/clippedCount. На стыке задач это давало
    // ложь ровно там, где слайс обещал честность: сводка T4 считает windowsOk по
    // w.rejectedReplay/w.skippedRanges и после резюма рапортовала «Чанков 8/8» о прогоне с
    // подделанным окном, rejectedRanges был пуст («окон забраковано: 0»), а забытый диапазон
    // снова считался годным для добора — платили за заведомо тот же реплей (R16). Длинный файл
    // почти всегда доходит до конца с одним-двумя резюмами, так что это не экзотика.
    // Длина обязана совпасть с числом готовых окон — иначе провенанс не про эти окна, и честнее
    // пересобрать минимальный (потеря деталей заметна, подмена — нет).
    var windowsMeta = (Array.isArray(deps.priorWindowsMeta) && deps.priorWindowsMeta.length === windowSegments.length)
      ? deps.priorWindowsMeta.slice()
      : windowSegments.map(function (_, i) {
          return { startSec: wins[i].startSec, endSec: wins[i].endSec, retries: 0 };
        });
    var warnings = [], language = null;
    var startAt = deps.startWindow || windowSegments.length;

    // S12.5 T3 — АНТИ-РЕПЛЕЙ ГЕЙТ (обоснование порога/шинглов/null — в asr-transcript.js).
    // seenShingles = накопитель 6-словных шинглов ПРИНЯТОГО материала прогона; каждое следующее
    // окно/добор проверяется против него. Резюм (priorWindows) заряжает накопитель готовыми
    // окнами — иначе после возобновления гейт «забывал» всё, что уже в транскрипте, и реплей
    // ранних минут проходил бы как новый материал.
    // R11-ИНВАРИАНТ: брак окна = ЧЕСТНАЯ ДЫРА, а не тихая потеря и не маскировка. Забракованное
    // окно уходит в windowSegments ПУСТЫМ массивом (позиция сохраняется — резюм/швы считают окна
    // по индексу), его диапазон немедленно всплывает в findCoverageGaps → coverageGaps +
    // ASR_COVERAGE_GAP, плюс отдельный warning ASR_WINDOW_REPLAY и rejectedRanges в паспорт.
    // Противоположный выбор (оставить реплей в транскрипте) и есть тот дефект, который убил
    // живой прогон владельца: чужой текст с in-range метками ЗАКРЫВАЛ дыры и делал потерю 47%
    // таймлайна похожей на успех.
    var seenShingles = new Set();
    for (var pw = 0; pw < windowSegments.length; pw++) A2.collectShingles(windowSegments[pw], seenShingles);
    var rejectedRanges = [];
    // Брак, случившийся ДО резюма, восстанавливается из провенанса готовых окон: без этого он
    // исчезал из паспорта и из сводки, а его диапазон снова уходил в добор (см. windowsMeta выше).
    for (var pm = 0; pm < windowsMeta.length; pm++) {
      var pmeta = windowsMeta[pm];
      if (pmeta && pmeta.rejectedReplay != null) {
        rejectedRanges.push({ startSec: pmeta.startSec, endSec: pmeta.endSec,
                              rejectedReplay: pmeta.rejectedReplay });
        if (warnings.indexOf("ASR_WINDOW_REPLAY") < 0) warnings.push("ASR_WINDOW_REPLAY");
      }
    }

    // Диапазон уже забракован как реплей ⇒ повторный запрос ТОГО ЖЕ диапазона тем же промтом
    // вернёт тот же реплей (доказано диагнозом: подделка воспроизводима, w6–w8 прогона-образца
    // не дали своего контента НИ РАЗУ). Поэтому дыра, ПЕРЕСЕКАЮЩАЯСЯ с забракованным диапазоном,
    // в добор не идёт вовсе — она остаётся честной дырой, а мы не платим за заведомый мусор (R16).
    // Пересечение — строгое (открытые интервалы): стык встык (дыра начинается ровно там, где
    // кончается забракованное окно) пересечением НЕ считается, такая дыра добирается нормально.
    function overlapsRejected(fromSec, toSec) {
      for (var i = 0; i < rejectedRanges.length; i++) {
        if (fromSec < rejectedRanges[i].endSec && toSec > rejectedRanges[i].startSec) return true;
      }
      return false;
    }

    // S12.5: контракт deps.transcribe расширен — СТРОКА (legacy ranged-file: метки уже
    // абсолютные, как раньше) ЛИБО {raw, offsetSec} (sliced-mp3: модель получила ОТДЕЛЬНО
    // вырезанный кусок звука и plain ASR_PROMPT, её метки чанк-относительные 0..chunkDur).
    // Сдвиг на offsetSec — ЗДЕСЬ и только здесь: oneCall — единственная точка, через которую
    // проходит КАЖДЫЙ ответ транскрипции (окно, обе половины бисекции, heal-добор), поэтому всё
    // ниже по оркестратору (клип по абсолютным диапазонам, stitch, findCoverageGaps, heal-цикл)
    // получает уже абсолютные метки без единой правки. У половин бисекции offsetSec СВОЙ у
    // каждого вызова — их склейка (stitchWindowSegments по mid) уже работает в абсолютном
    // времени, наследуя сдвиг автоматически. offsetSec неподделываем: это НАШ детерминированный
    // офсет (время первого байта чанка из фрейм-карты Mp3Slice), модель на него повлиять не
    // может — в отличие от меток range-промта, подделку которых закрыл диагноз S12.5.
    // null-start (модель не дала метку) не сдвигается — остаётся честным null (R11).
    function parseTranscribed(resp) {
      var isObj = !!resp && typeof resp === "object" && typeof resp.raw === "string";
      var parsed = deps.parse(isObj ? resp.raw : resp);
      var off = isObj ? resp.offsetSec : null;
      if (typeof off === "number" && isFinite(off)) {
        parsed.segments = parsed.segments.map(function (s) {
          return (typeof s.start === "number" && isFinite(s.start))
            ? { start: s.start + off, text: s.text } : s;
        });
      }
      return parsed;
    }

    async function oneCall(startSec, endSec) { // parse c retry ×1 на ASR_BAD_JSON
      var resp = await deps.transcribe(startSec, endSec);
      try { return { parsed: parseTranscribed(resp), retries: 0 }; }
      catch (e1) {
        if (e1.code !== "ASR_BAD_JSON") throw e1;
        resp = await deps.transcribe(startSec, endSec); // ретрай — свой ответ, свой offsetSec
        return { parsed: parseTranscribed(resp), retries: 1 };
      }
    }

    // S12.2 (владелец 2026-07-28, per-item best-effort): окно, дважды подряд давшее ASR_BAD_JSON
    // (oneCall уже исчерпал свой ретрай), больше НЕ валит весь прогон — полуторачасовой
    // транскрипт блокировался целиком из-за одного битого окна 2/8. Вместо throw — БИСЕКЦИЯ
    // окна [a,b] на две половины, каждая — свой oneCall (свой ретрай ×1, до 4 вызовов сверх
    // исходных двух). Половины конкатенируются по времени. Половина, снова давшая BAD_JSON,
    // ЧЕСТНО пропускается (skippedRanges в meta) — образовавшуюся дыру дальше ловит УЖЕ
    // РЕАЛИЗОВАННЫЙ findCoverageGaps→heal-добор ниже по функции; здесь никакой специальной
    // логики под дыру не добавляется. Любая ДРУГАЯ ошибка половины (429/квота/сеть/HTTP) —
    // прежняя семантика: throw наверх, не маскируется.
    // S12.4: у бисекции свой внутренний шов — mid. Половины тоже получают ПЕРЕКРЫТИЕ (±15с вокруг
    // mid: первая доезжает до mid+15, вторая стартует с mid-15) и склеиваются ТЕМ ЖЕ stitch по
    // тексту, а не встык по меткам — иначе внутренний шов воспроизводил бы ровно ту же болезнь
    // дублей/обрывов, что и шов окон. Перекрытие ограничено четвертью окна, чтобы у короткого
    // окна половины не выродились.
    var BISECT_OVERLAP_SEC = 15;
    async function bisectWindow(a, b) {
      var mid = (a + b) / 2;
      var ov = Math.min(BISECT_OVERLAP_SEC, Math.max(0, (b - a) / 4));
      var halves = [[a, Math.min(b, mid + ov)], [Math.max(a, mid - ov), b]];
      var perHalf = [[], []], warnings2 = [], language2 = null, skippedRanges = [];
      var calls = 2; // исходные 2 вызова [a,b] (оба ASR_BAD_JSON) — привели к бисекции
      var clippedCount = 0; // S12.3 провенанс: сколько сегментов отброшено клиппингом обеих половин
      for (var h = 0; h < halves.length; h++) {
        var hs = halves[h][0], he = halves[h][1];
        try {
          var half = await oneCall(hs, he);
          calls += half.retries + 1;
          // S12.3/S12.4: своя половина — свой диапазон; клипь ДО склейки (ослабленный допуск —
          // половины перекрываются, ближняя к шву зона нужна якорю).
          var halfClipped = clipSegmentsToRange(half.parsed.segments, hs, he, A2.ASR_STITCH_CLIP_TOL_SEC);
          clippedCount += half.parsed.segments.length - halfClipped.length;
          perHalf[h] = halfClipped;
          if (!language2 && half.parsed.language) language2 = half.parsed.language;
          (half.parsed.warnings || []).forEach(function (w) { if (warnings2.indexOf(w) < 0) warnings2.push(w); });
        } catch (e2) {
          if (e2.code !== "ASR_BAD_JSON") throw e2; // не BAD_JSON — не маскируем, throw наверх
          calls += 2; // oneCall половины довалил ретрай — оба BAD_JSON
          skippedRanges.push({ startSec: hs, endSec: he });
        }
      }
      // fix1 M4: ширина перекрытия шва бисекции — ov (±15с), а не 30с окон: зона-предохранитель
      // и доказательство покрытия должны считаться по ФАКТИЧЕСКОЙ зоне этого шва.
      var stitchedHalves = A2.stitchWindowSegments(perHalf, [mid], { overlapSec: ov });
      return { parsed: { segments: stitchedHalves.segments, language: language2, warnings: warnings2 },
               retries: calls - 1, bisected: true, skippedRanges: skippedRanges, clippedCount: clippedCount,
               seamsMeta: stitchedHalves.seamsMeta };
    }

    // ── S12.7: инструменты починки сжатых часов (вердикт выносит AsrTranscript) ──────────────
    // Длина под-среза раунда 2. Замер FINDINGS.md §5: срезы 310с дали покрытие 0.90–0.97 и
    // медиану ошибки 0.46–0.71с (3 из 3), при том что 937-секундные ломались в 2 случаях из 3.
    // Ниже 300с уходить нельзя: DENSITY_BASELINE_MIN_WINDOW_SEC исключил бы срезы из базы
    // плотности, и судить их стало бы нечем.
    var CLOCK_SPLIT_SEC = 310;
    var CLOCK_SPLIT_OVERLAP_SEC = 15;
    // Потолок трат (R16): дробление — самый дорогой раунд (3 вызова на чанк). Больше четырёх
    // чанков за прогон не дробим; недолеченные диапазоны НЕ прячутся, а честно уезжают в
    // clockCompressed и в предупреждение (никаких молчаливых потолков).
    var CLOCK_SPLIT_MAX_WINDOWS = 4;

    // Шинглы ВСЕГО принятого материала, КРОМЕ одного окна. Повторный запрос того же чанка обязан
    // повторить сам себя — это не улика; уликой остаётся совпадение с ЧУЖИМИ окнами (ровно то,
    // что ловит анти-реплей гейт S12.5).
    function shinglesExcept(skipIdx) {
      var s = new Set();
      for (var i = 0; i < windowSegments.length; i++) {
        if (i !== skipIdx) A2.collectShingles(windowSegments[i], s);
      }
      return s;
    }
    function windowWords(segs) {
      var n = 0;
      for (var i = 0; i < (segs || []).length; i++) n += A2.stitchNormalizeWords(segs[i] && segs[i].text).length;
      return n;
    }
    function markCoverage(segs, winSec) {
      var marks = [];
      for (var i = 0; i < (segs || []).length; i++) {
        var t = segs[i] && segs[i].start;
        if (typeof t === "number" && isFinite(t)) marks.push(t);
      }
      if (marks.length < 2 || !(winSec > 0)) return 0;
      return (marks[marks.length - 1] - marks[0]) / winSec;
    }
    async function callRange(a, b) {
      var r;
      try { r = await oneCall(a, b); }
      catch (e) { if (e.code !== "ASR_BAD_JSON") throw e; r = await bisectWindow(a, b); }
      return clipSegmentsToRange(r.parsed.segments, a, b, A2.ASR_STITCH_CLIP_TOL_SEC);
    }
    // Раунд 2: чанк переспрашивается КУСКАМИ по CLOCK_SPLIT_SEC с перекрытием, куски склеиваются
    // ТЕМ ЖЕ швом по тексту, что и окна (stitchWindowSegments) — второго правила склейки в
    // проекте не заводим.
    async function callSplit(a, b) {
      var parts = [], seams = [], n = Math.max(2, Math.ceil((b - a) / CLOCK_SPLIT_SEC));
      var step = (b - a) / n;
      for (var i = 0; i < n; i++) {
        var from = i === 0 ? a : a + i * step - CLOCK_SPLIT_OVERLAP_SEC;
        var to = i === n - 1 ? b : a + (i + 1) * step + CLOCK_SPLIT_OVERLAP_SEC;
        parts.push(await callRange(from, to));
        if (i > 0) seams.push(a + i * step);
      }
      return A2.stitchWindowSegments(parts, seams, { overlapSec: CLOCK_SPLIT_OVERLAP_SEC }).segments;
    }

    // Возврат: диапазоны, оставшиеся сжатыми ПОСЛЕ починки (каждый — {fromSec,toSec,…} вердикта).
    async function repairCompressedClocks() {
      var splitsSpent = 0;
      for (var round = 0; round < 2; round++) {
        var judged = wins.slice(0, windowSegments.length);
        var bad = A2.classifyClockCompression(A2.runSpeechDensity(windowSegments, judged));
        if (!bad.length) return [];
        for (var bi = 0; bi < bad.length; bi++) {
          var idx = bad[bi].windowIdx, w = judged[idx];
          if (!w) continue;
          var meta = windowsMeta[idx] || (windowsMeta[idx] = { startSec: w.startSec, endSec: w.endSec, retries: 0 });
          var prev = windowSegments[idx], winSec = w.endSec - w.startSec;
          if (round === 1 && splitsSpent >= CLOCK_SPLIT_MAX_WINDOWS) {
            meta.clockSplitSkipped = true; // R9: потолок трат виден, а не молчит
            continue;
          }
          var fresh;
          try { fresh = round === 0 ? await callRange(w.startSec, w.endSec) : await callSplit(w.startSec, w.endSec); }
          catch (e) {
            // Починка — best-effort поверх УЖЕ полученного транскрипта: сеть/квота не имеют права
            // отнять то, что прогон уже добыл. Диапазон останется честно недостоверным.
            meta.clockRepairError = String((e && e.message) || e).slice(0, 120);
            continue;
          }
          if (round === 1) splitsSpent++;
          // Принимаем ТОЛЬКО доказанное улучшение (R11 «не ухудшать»): метки обязаны накрыть
          // больше, и при этом текста не должно стать заметно меньше — тайминг не покупается
          // ценой потерянной речи. Плюс тот же анти-реплей гейт против ЧУЖИХ окон.
          var covBefore = markCoverage(prev, winSec), covAfter = markCoverage(fresh, winSec);
          var wordsBefore = windowWords(prev), wordsAfter = windowWords(fresh);
          var replay = A2.replayRatio(fresh, shinglesExcept(idx));
          var accept = covAfter > covBefore &&
                       wordsAfter >= wordsBefore * A2.DENSITY_TEXT_PRESENT_RATIO &&
                       !(replay !== null && replay >= A2.REPLAY_REJECT_RATIO);
          var log = { round: round + 1, covBefore: +covBefore.toFixed(3), covAfter: +covAfter.toFixed(3),
                      wordsBefore: wordsBefore, wordsAfter: wordsAfter, accepted: accept };
          if (replay !== null) log.replay = +replay.toFixed(2);
          meta.clockRepair = (meta.clockRepair || []).concat([log]); // R9: каждая попытка видна
          if (accept) {
            windowSegments[idx] = fresh;
            seenShingles = shinglesExcept(-1); // накопитель прогона пересобирается под новый состав
          }
        }
      }
      return A2.classifyClockCompression(A2.runSpeechDensity(windowSegments, wins.slice(0, windowSegments.length)));
    }

    for (var k = startAt; k < wins.length; k++) {
      deps.onProgress(k + 1, wins.length);
      var r, clippedCount = 0;
      try {
        r = single ? await oneCall(null, null) : await oneCall(wins[k].startSec, wins[k].endSec);
        // S12.3: single отправляет null-диапазон (нет запрошенных числовых границ) — не клипим.
        // Ranged-окно — клипь к СВОЕМУ [startSec,endSec] сразу после parse, до merge/findCoverageGaps.
        if (!single) {
          var clippedSegs = clipSegmentsToRange(r.parsed.segments, wins[k].startSec, wins[k].endSec,
                                                A2.ASR_STITCH_CLIP_TOL_SEC); // S12.4: ближняя зона — шву
          clippedCount = r.parsed.segments.length - clippedSegs.length;
          r.parsed.segments = clippedSegs;
        }
      } catch (e) {
        // windowsMeta уезжает в резюм рядом с сегментами — см. блок про priorWindowsMeta выше.
        if (e.code !== "ASR_BAD_JSON") { e.windowIndex = k; e.windowSegments = windowSegments; e.windowsMeta = windowsMeta; throw e; }
        try {
          // single: явный диапазон [0, durationSec] — первый случай range-промта для короткого
          // файла (иначе он никогда бы не использовался); честно, не молчаливая деградация.
          r = single ? await bisectWindow(0, deps.durationSec)
                     : await bisectWindow(wins[k].startSec, wins[k].endSec);
          clippedCount = r.clippedCount || 0; // bisectWindow клипит обе половины сам, к своим под-диапазонам
        } catch (e2) { e2.windowIndex = k; e2.windowSegments = windowSegments; e2.windowsMeta = windowsMeta; throw e2; }
      }
      var meta = { startSec: wins[k].startSec, endSec: wins[k].endSec, retries: r.retries };
      if (r.bisected) meta.bisected = true; // R9 провенанс: окно потребовало бисекции
      if (r.skippedRanges && r.skippedRanges.length) meta.skippedRanges = r.skippedRanges; // R9: честный пропуск
      if (r.seamsMeta && r.seamsMeta.length) meta.bisectSeams = r.seamsMeta; // S12.4 R9: как склеен внутренний шов бисекции
      // R9 провенанс (S12.3): пишем ТОЛЬКО когда >0 — единообразно с bisected/skippedRanges выше
      // (те тоже присутствуют в meta только когда true/непусто, отсутствие поля = «ничего особого»).
      if (clippedCount > 0) meta.clippedCount = clippedCount;
      // Анти-реплей гейт окна — ПОСЛЕ клипа (судим ровно тот материал, который попал бы в
      // транскрипт) и ДО push в windowSegments. Забракованное окно не отдаёт НИЧЕГО: ни текста,
      // ни языка, ни warnings — его warnings описывают ЧУЖОЙ звук, который модель подставила.
      // Шовное исключение: голова окна, ДОКАЗАННО совпадающая с хвостом предыдущего (якорь
      // S12.4), — это перекрытие, созданное НАМИ (asrWindows), и уликой против модели быть не
      // может; см. replaySeamSkipWords. Предыдущее окно — последнее уже принятое (у брака там
      // пустой массив, якоря не будет, исключать нечего — что и правильно).
      var seamSkip = A2.replaySeamSkipWords(windowSegments[windowSegments.length - 1], r.parsed.segments);
      var replay = A2.replayRatio(r.parsed.segments, seenShingles, seamSkip);
      var rejectedReplay = replay !== null && replay >= A2.REPLAY_REJECT_RATIO;
      if (rejectedReplay) {
        meta.rejectedReplay = +replay.toFixed(2); // R9: почему окно пусто
        rejectedRanges.push({ startSec: wins[k].startSec, endSec: wins[k].endSec,
                              rejectedReplay: meta.rejectedReplay });
        if (warnings.indexOf("ASR_WINDOW_REPLAY") < 0) warnings.push("ASR_WINDOW_REPLAY");
      } else {
        A2.collectShingles(r.parsed.segments, seenShingles);
      }
      windowsMeta.push(meta);
      windowSegments.push(rejectedReplay ? [] : r.parsed.segments);
      if (rejectedReplay) continue;
      if (!language && r.parsed.language) language = r.parsed.language;
      (r.parsed.warnings || []).forEach(function (w) {
        if (w !== "NO_SPEECH" && warnings.indexOf(w) < 0) warnings.push(w);
      });
    }

    // ── S12.7: ПОЧИНКА СЖАТЫХ ЧАСОВ ЧАНКА ───────────────────────────────────────────────────
    // Живая приёмка владельца 2026-07-30 (docs/research/studio-karaoke-clock-drift/2026-07-30):
    // чанк выдал ПОЛНЫЙ текст своих 15 минут, но разметил их 660с меток — модель перестала
    // читать позицию в звуке и начала штамповать почти постоянный шаг. Караоке уехало до 4 мин
    // 17 с на 57% таблицы. Дефект СТОХАСТИЧЕСКИЙ: тот же звук, тот же промт, повтор вызова —
    // и медиана ошибки 55с превращается в 0.58с (замер FINDINGS.md §5, 5 живых прогонов).
    // Поэтому лечение — переспросить, а не выдумывать метки: восстановить их из текста нельзя
    // (все офлайн-стратегии проиграли, FINDINGS.md §6).
    //
    // Раунд 1 — повтор ТОГО ЖЕ чанка (+1 вызов на сжатый чанк). Раунд 2 — тот же чанк, нарезанный
    // на CLOCK_SPLIT_SEC (замер: 3 из 3 коротких срезов здоровы, медиана 0.46–0.71с). Не помогло
    // ⇒ диапазон честно объявляется недостоверным по таймингу, и караоке на нём выключается
    // (R11: отсутствие подсветки лучше уверенно неверной) — текст при этом НЕ страдает.
    var clockCompressed = [];
    if (!single && windowSegments.length > 1) {
      clockCompressed = await repairCompressedClocks();
      if (clockCompressed.length && warnings.indexOf("ASR_CLOCK_COMPRESSED") < 0) {
        warnings.push("ASR_CLOCK_COMPRESSED");
      }
    }

    // S12.4: мульти-оконный путь склеивается ПО ТЕКСТУ (якорь в зоне перекрытия), а не встык по
    // меткам; mergeWindowSegments после stitch остаётся — он честно нулит немонотонные метки
    // (шов может дать метку соседа на пару секунд раньше), но склейкой больше не занимается.
    var merged, seamsMeta = [];
    if (!single && windowSegments.length > 1) {
      var stitched = A2.stitchWindowSegments(windowSegments, A2.asrSeams(wins.slice(0, windowSegments.length)));
      seamsMeta = stitched.seamsMeta;
      merged = A2.mergeWindowSegments([stitched.segments]);
    } else {
      merged = A2.mergeWindowSegments(windowSegments);
    }
    // S12.6: разрывы меток раскладываются на ДВА факта ещё ДО добора (classifyCoverageGaps).
    // Разрыв внутри окна, выдавшего ожидаемый по своей длительности ОБЪЁМ ТЕКСТА, — это не
    // потеря речи, а сжатые метки: добирать нечего (R16 — живой прогон владельца оплатил такой
    // добор впустую, и вернувшийся текст забраковал анти-реплей гейт как уже имеющийся), и в
    // coverageGaps он попасть не имеет права, иначе сводка снова потребует подтвердить
    // несуществующую потерю. Он уходит в unreliableMarkRanges — караоке там уедет, и это
    // показывается ОТДЕЛЬНОЙ формулировкой. Окна и их сегменты берутся СЫРЫМИ (до stitch) — это
    // и есть «что выдало окно»; heal-сегменты в них не попадают, поэтому плотность прогона
    // остаётся суждением о МОДЕЛИ, а не о нашем доборе.
    var densityWins = wins.slice(0, windowSegments.length);
    var gaps = A2.classifyCoverageGaps(merged, deps.durationSec, windowSegments, densityWins).gaps;
    var healedGaps = [], maxHeals = deps.maxHeals == null ? 3 : deps.maxHeals;
    for (var g = 0; g < gaps.length && healedGaps.length < maxHeals; g++) {
      var gap = gaps[g];
      // (а) дыра внутри уже забракованного диапазона — в добор не идёт (см. overlapsRejected).
      if (overlapsRejected(gap.fromSec, gap.toSec)) continue;
      var heal;
      try { heal = await oneCall(gap.fromSec, gap.toSec); }
      catch (_) { continue; } // добор best-effort: неудача = дыра остаётся честной
      // S12.3: добор — тоже ranged-вызов со своим диапазоном [gap.fromSec, gap.toSec]; клипь ДО
      // проверки .length — добор, целиком заехавший за дыру, эквивалентен «ничего не нашёл»
      // (дыра честно остаётся открытой, а не молча зарастает чужим материалом).
      // S12.4: допуск здесь остаётся СТРОГИМ (2с) — у доборной зоны нет соседнего окна, шва нет,
      // якорю не с чем работать, и лишний заехавший текст никто не дедуплицирует.
      heal.parsed.segments = clipSegmentsToRange(heal.parsed.segments, gap.fromSec, gap.toSec);
      // (б) тот же анти-реплей гейт для ДОБОРА — против ВСЕГО уже принятого материала прогона.
      // Именно этим путём пришёл живой брак владельца: добор дыры 55:53–59:30 вернул речь
      // 35:39–39:37 со штампами ВНУТРИ дыры, строгий клип ±2с её пропустил (штампы-то в
      // диапазоне), и дыра «заросла» чужим текстом. Теперь добор-реплей отбрасывается целиком,
      // дыра остаётся честной (healedGaps её не получает → coverageGaps + ASR_COVERAGE_GAP).
      var healReplay = A2.replayRatio(heal.parsed.segments, seenShingles);
      if (healReplay !== null && healReplay >= A2.REPLAY_REJECT_RATIO) {
        rejectedRanges.push({ startSec: gap.fromSec, endSec: gap.toSec,
                              healRejectedReplay: +healReplay.toFixed(2) }); // R9: почему дыра не закрыта
        if (warnings.indexOf("ASR_WINDOW_REPLAY") < 0) warnings.push("ASR_WINDOW_REPLAY");
        continue;
      }
      if (heal.parsed.segments.length) {
        // Позиционная (не по значению start) вставка (fix R11-порядка, ревью после T3): граница
        // дыры — это КОНКРЕТНЫЙ сегмент в merged с start===gap.fromSec (findCoverageGaps берёт
        // fromSec из реального prev-сегмента). Вставляем добор сразу ПОСЛЕ него по ИНДЕКСУ, а не
        // фильтром по значению start — фильтр `start === null || start <= gap.fromSec` относил
        // ВСЕ null-start сегменты (немонотонный стык окон) в «до дыры» независимо от их реальной
        // структурной позиции, из-за чего null-сегмент, стоящий ПОСЛЕ дыры, молча переезжал перед
        // heal-вставкой и портил порядок текста.
        var insertAt = -1;
        for (var mi = 0; mi < merged.length; mi++) { if (merged[mi].start === gap.fromSec) insertAt = mi; }
        // Whole-branch review 2026-07-28 (I1, R11): the gap boundary can vanish from merged
        // between the search above and now — an EARLIER heal in this same loop may have
        // overshot past this gap's fromSec, and the re-merge (mergeWindowSegments below) then
        // nulls out the now-non-monotonic boundary segment's start (see comment above). With
        // insertAt===-1, `merged.slice(0, 0)` silently prepended the heal as a PREFIX of the
        // whole transcript — the exact silent reordering this fix closes. The gap stays
        // honest (best-effort add-on, §4.3); it will surface via coverageGaps/ASR_COVERAGE_GAP
        // instead of being masked by a misplaced insertion.
        if (insertAt < 0) continue;
        var flat = merged.slice(0, insertAt + 1).concat(heal.parsed.segments, merged.slice(insertAt + 1));
        merged = A2.mergeWindowSegments([flat]);
        healedGaps.push(gap);
        // принятый добор — часть транскрипта, значит и часть базы для следующих проверок:
        // второй добор, дословно повторяющий первый, обязан браковаться.
        A2.collectShingles(heal.parsed.segments, seenShingles);
      }
    }
    var finalGaps = A2.classifyCoverageGaps(merged, deps.durationSec, windowSegments, densityWins);
    var remaining = finalGaps.gaps;
    if (remaining.length && warnings.indexOf("ASR_COVERAGE_GAP") < 0) warnings.push("ASR_COVERAGE_GAP");
    // Свой код предупреждения: «тайминг части записи недостоверен» — НЕ то же самое, что
    // ASR_COVERAGE_GAP («текста нет»), и схлопывать их в один код значило бы вернуть ровно ту
    // неразличимость двух фактов, которую чинит S12.6.
    if (finalGaps.unreliableMarkRanges.length && warnings.indexOf("ASR_MARKS_UNRELIABLE") < 0) {
      warnings.push("ASR_MARKS_UNRELIABLE");
    }
    if (!merged.length && warnings.indexOf("NO_SPEECH") < 0) warnings.push("NO_SPEECH");
    return { segments: merged, language: language, warnings: warnings, windows: windowsMeta,
             seams: seamsMeta, // S12.4 R9: как склеен каждый шов (якорь/фолбэк, сколько сегментов срезано)
             coverageGaps: remaining, healedGaps: healedGaps,
             // S12.6 R9: где текст на месте, а метки сжаты (+ плотность прогона, по которой это решено)
             unreliableMarkRanges: finalGaps.unreliableMarkRanges, speechDensity: finalGaps.density,
             // S12.7: чанки, чьи часы остались сжатыми ПОСЛЕ починки. Текст там на месте, а
             // тайминг недостоверен — караоке на этих диапазонах обязано быть выключено (R11).
             clockCompressedRanges: clockCompressed,
             rejectedRanges: rejectedRanges, // S12.5 R9: что забраковано анти-реплей гейтом (окно/добор)
             windowSegments: windowSegments };
  }

  // Ф1.1 (spec 2026-12-15-transcribe-f1-studio-words-design.md): строки превью из слов Gemini Transcribe —
  // та же разбивка, что у слоя меток слов (§8а.1: знак конца фразы, пауза ≥0,6 с, строка ≤15 с).
  function wordsToSegments(words) {
    var WTL = (typeof window !== "undefined" ? window : globalThis).WordTimingLayer;
    return WTL.linesFromWords(words).map(function (l) { return { start: l.start_ms / 1000, end: l.end_ms / 1000, text: l.text }; });
  }
  function retryWaitParams(wait, startedAt, now) {
    var left = Math.max(0, Math.ceil((startedAt + wait.delayMs - now) / 1000));
    return { time: Math.floor(left / 60) + ":" + String(left % 60).padStart(2, "0"), attempt: wait.attempt, of: wait.of };
  }

  // Ф1.2b (spec 2026-12-16 Д2–Д3): the person's YouTube link for a recording. With a link the material plays from
  // YouTube and no copy of the file has to stay on the device (unless asked); without one the recording stays.
  // A non-video link is refused, never dropped in silence.
  function audioYoutubeChoice(raw, keepCopy, parseVideoId) {
    var text = String(raw || "").trim();
    if (!text) return { state: "none", video: null, keepCopy: true, noteKey: "studio.import.audioYtNone" };
    var id = typeof parseVideoId === "function" ? parseVideoId(text) : null;
    if (!id || !VIDEO_ID_RE.test(id)) return { state: "invalid", video: null, keepCopy: true, noteKey: "studio.import.errNotVideoUrl" };
    return { state: "youtube", keepCopy: !!keepCopy, noteKey: keepCopy ? "studio.import.audioYtKeep" : "studio.import.audioYtStream",
      video: { platform: "youtube", videoId: id, url: "https://www.youtube.com/watch?v=" + id, binding: "owner-asserted" } };
  }

  // Ф1.2c (spec 2026-12-16 Д4): who does what, in three lines, before the one button.
  // o: { asr: "gemini"|"gemini-words"|"local", hasKey, translator, translatorName, assistantName }
  function whoLines(o) {
    var x = o || {};
    var asr = x.asr === "local" ? { key: "studio.import.whoAsrLocal" }
      : x.hasKey ? { key: "studio.import.whoAsrGemini" } : { key: "studio.import.whoAsrNoKey" };
    var tr = x.translator === "assistant"
      ? (x.assistantName ? { key: "studio.import.whoTrAssistant", params: { name: x.assistantName } } : { key: "studio.import.whoTrAssistantMissing" })
      : { key: "studio.import.whoTrProvider", params: { name: x.translatorName || String(x.translator || "") } };
    return [asr, tr, { key: "studio.import.whoStore" }];
  }

  // Owner, 2026-12-16: recognition may use its own Gemini key (a free-tier project) — the translation key's
  // project can run out of prepaid credits (HTTP 402). Empty: recognition uses the translation key, as before.
  var ASR_KEY_LS = "v3.geminiAsrKey";
  function asrKey(w) {
    var own = "";
    try { own = String(w.localStorage.getItem(ASR_KEY_LS) || "").trim(); } catch (_) {}
    if (own) return own;
    try { return typeof w.geminiKeyGet === "function" ? String(w.geminiKeyGet() || "") : ""; } catch (_) { return ""; }
  }
  function asrKeySave(w, value) {
    var v = String(value || "").trim();
    try { if (v) w.localStorage.setItem(ASR_KEY_LS, v); else w.localStorage.removeItem(ASR_KEY_LS); } catch (_) {}
  }
  // A saved key is checked at once (models list, no cost) so the person sees it was taken — or why not.
  function asrKeyVerdict(o) {
    var st = Number(o && o.status) || 0;
    if (st >= 200 && st < 300) return { ok: true, key: "studio.import.asrKeyChecked" };
    if (st === 402) return { ok: false, key: "transcribe.error.BILLING" };
    if (st === 400 || st === 401 || st === 403) return { ok: false, key: o && o.sameAsTts ? "studio.import.asrKeyIsTts" : "studio.import.asrKeyDenied" };
    return { ok: null, key: "studio.import.asrKeyUnchecked" };
  }
  // An app update reloads the page: a picked file (it cannot be kept across a reload) and a running
  // recognition would be lost without a word. o: { busy, pendingAudio, pending }
  function importHold(o) {
    var x = o || {};
    if (x.busy) return "busy";
    if (x.pendingAudio || x.pending) return "file";
    return null;
  }
  // A recognition runs in this page; a reload stops it. The marker lives while a run lives — found at load,
  // it means the run was cut by a reload, and the Studio says so with the windows already kept.
  var ASR_RUN_LS = "lp.asrRun.v1", ASR_RUN_TTL = 24 * 3600 * 1000;
  function clockText(sec) {
    var x = Math.max(0, Math.round(Number(sec) || 0)), h = Math.floor(x / 3600);
    var mm = String(Math.floor(x % 3600 / 60)), ss = String(x % 60).padStart(2, "0");
    return h ? h + ":" + mm.padStart(2, "0") + ":" + ss : mm + ":" + ss;
  }
  function asrRunNotice(m, now) {
    if (!m || !m.name || !(Number(m.n) > 0)) return null;
    if (!(now - Number(m.at || 0) < ASR_RUN_TTL)) return null;
    return { name: String(m.name), k: Math.max(0, Number(m.k) || 0), n: Number(m.n), duration: clockText(m.durationSec) };
  }
  function asrRunMark(m) { try { localStorage.setItem(ASR_RUN_LS, JSON.stringify(Object.assign({}, m, { at: Date.now() }))); } catch (_) {} }
  function asrRunRead() { try { return JSON.parse(localStorage.getItem(ASR_RUN_LS) || "null"); } catch (_) { return null; } }
  function asrRunClear() { try { localStorage.removeItem(ASR_RUN_LS); } catch (_) {} }
  function asrKeyOwn(w) {
    try { return !!String(w.localStorage.getItem(ASR_KEY_LS) || "").trim(); } catch (_) { return false; }
  }

  if (typeof window === "undefined") {
    if (typeof module !== "undefined" && module.exports) {
      module.exports = { asrRunNotice: asrRunNotice, importHold: importHold, asrKeyVerdict: asrKeyVerdict, asrKey: asrKey, asrKeySave: asrKeySave, whoLines: whoLines, wordsToSegments: wordsToSegments, retryWaitParams: retryWaitParams, audioYoutubeChoice: audioYoutubeChoice, chooseTrackHint: chooseTrackHint, pluralCategory: pluralCategory, uniqueLangCount: uniqueLangCount,
                          runWindowedAsr: runWindowedAsr, clipSegmentsToRange: clipSegmentsToRange,
                          ASR_CLIP_TOLERANCE_SEC: ASR_CLIP_TOLERANCE_SEC, isStaleTab: isStaleTab,
                          mediaSourceSha: mediaSourceSha, rowEditMetaForSave: rowEditMetaForSave,
                          restorePortableRowIdentity: restorePortableRowIdentity,
                          importSessionResetPatch: importSessionResetPatch,
                          saveMetaSourcePrefill: saveMetaSourcePrefill,
                          materialOwnSource: materialOwnSource,
                          localAsrFailure: localAsrFailure,
                          isBusy: isBusy,
                          closeFromBackdrop: closeFromBackdrop,
                          writeDownrIntent: writeDownrIntent, readDownrIntent: readDownrIntent,
                          discardDownrIntent: discardDownrIntent,
                          buildOcrDraft: buildOcrDraft, writeOcrDraft: writeOcrDraft,
                          readOcrDraft: readOcrDraft, discardOcrDraft: discardOcrDraft,
                          OCR_DRAFT_KEY: OCR_DRAFT_KEY, OCR_DRAFT_TTL_MS: OCR_DRAFT_TTL_MS,
                          mediaSegmentsForPromotion: mediaSegmentsForPromotion };
    }
    return;
  }
  var MAX_FILE_BYTES = 6 * 1024 * 1024;
  var pending = null; // {kind, source, method, model/modelVersion/promptId, fileSha256, pages, warnings, text}

  // W2-S4 — Import → Audio (BYOK Gemini ASR). Канон:
  // docs/planning/STUDIO_INGEST_W2_S4_AUDIO_KARAOKE_DESIGN_2026_07_26.md.
  var MAX_AUDIO_SEC = 3 * 3600;          // решение S12 2026-07-28: 3 часа
  // Потолки размера живут в MediaReadiness: видео идёт в локальный companion (3 ГиБ),
  // аудио — во внешний ASR под прежним лимитом 300 МиБ.
  var pendingAudio = null; // {file, buf, sha256, mime, durationSec, name, parsed, validation}
  var localAsrClient = null;
  var localAsrRunController = null;
  var localAsrConnected = false;
  var mediaJobController = null;

  // W2-S5a — Import → Captions (.vtt/.srt file or pasted YouTube transcript panel) + optional
  // embedded YouTube player for capability preview. Канон:
  // docs/planning/STUDIO_INGEST_W2_S5A_CAPTIONS_KARAOKE_DESIGN_2026_07_27.md.
  // S4b — материал из дорожек субтитров контейнера. Решения принимает SubtitleMaterialCore,
  // байты возит SubtitleMaterialImport; здесь только состояние экрана и вызовы.
  var pendingSubtitleMaterial = null; // {tracks, failed, plan, choice, stored, storedLite, working}

  var pendingCaptions = null; // {parsed, origin, fileName, video}
  var previouslyFocusedElement = null;
  var importInertedElements = [];
  var ytAdapter = null;       // адаптер плеера, если ролик встроен
  var mountGen = 0;           // W2-S5a.1 T3: bumped by close() (and by a fresh mountVideo()) to
                               // invalidate an in-flight mountVideo() still awaiting create() —
                               // guards against a stale async write into #v3ImportYtHint landing
                               // after the dialog has already closed. Pre-existing race, flagged
                               // (not introduced) by task-2-report.md; fixed here.
  var captionsPollTimers = []; // active setTimeout ids for the CURRENT mount's bounded tracklist
                               // poll (CAPTIONS_POLL_DELAYS_MS, near mountVideo()) — cleared by
                               // clearCaptionsPoll() on teardown/re-mount so a superseded schedule
                               // never outlives the mount it belongs to.
  var DOWNR_URL = "https://downr.org/";
  var downrHandoffStarted = false;
  function clearCaptionsPoll() {
    captionsPollTimers.forEach(function (id) { clearTimeout(id); });
    captionsPollTimers = [];
  }

  // W2-S5a.1 T2 — три явные вкладки вместо плоского стека. open() всегда переключает на "url",
  // чтобы поведение диалога было предсказуемым при каждом открытии (канон: task-2-brief.md). Нет
  // отдельного module-level флага активной вкладки (whole-branch review 2026-07-28 — был записан,
  // нигде не читался): реальное состояние — DOM (pane.hidden / aria-selected на кнопках),
  // switchTab() читает именно его, а не дублирующую переменную.
  var TAB_PANE_ID = { url: "v3ImportPaneUrl", video: "v3ImportPaneVideo", file: "v3ImportPaneFile" };
  var TAB_BTN_ID = { url: "v3ImportTabUrl", video: "v3ImportTabVideo", file: "v3ImportTabFile" };

  function $(id) { return document.getElementById(id); }
  function tr(key, params) { return (typeof window.t === "function") ? window.t(key, params) : key; }
  function toast(key, type) { if (typeof window.showToast === "function") window.showToast(tr(key), type || "info"); }

  // Connected: the button steps aside and the status says so. Not connected: one button.
  function renderLocalAsrConnectionState() {
    var button = $("v3ImportLocalAsrAuto");
    if (button) button.hidden = localAsrConnected;
  }

  function showCompanionDownload(visible) {
    var link = $("v3ImportLocalAsrDownload");
    if (!link) return;
    var url = window.LocalAsrClient && window.LocalAsrClient.runtimeConfig().companionDownloadUrl;
    if (url) link.href = url;
    link.hidden = !(visible && url);
  }

  function setLocalAsrConnectionState(value) {
    localAsrConnected = value === true;
    renderLocalAsrConnectionState();
  }

  function setLocalAsrPairStatus(msgKey, extra, kind) {
    var node = $("v3ImportLocalAsrPairStatus");
    if (!node) return;
    var params = extra && typeof extra === "object" ? extra : null;
    node.textContent = msgKey ? (tr(msgKey, params) + (extra && !params ? " " + extra : "")) : "";
    node.hidden = !msgKey;
    node.dataset.kind = kind || "ok";
    if (msgKey) showCompanionDownload(/^studio\.import\.localAsr(PairOld|Unavailable)$/.test(msgKey));
  }

  function onLocalAsrTokenChanged() {
    setLocalAsrConnectionState(false);
    setLocalAsrPairStatus(null);
  }

  function localAsrExperimental() {
    return !!(window.LocalAsrClient && window.LocalAsrClient.isExperimentalEnabled());
  }

  function selectedAudioProvider() {
    var select = $("v3ImportAudioProvider");
    var policy = window.MediaReadiness.deviceAsrPolicy(navigator.userAgent, localAsrExperimental());
    if (policy.allow_local && select && select.value === "local") return "local";
    // Ф1.1: облачный движок по умолчанию — Gemini Transcribe по словам; прежний остаётся в выборе.
    return select && select.value === "gemini" ? "gemini" : "gemini-words";
  }

  function refreshLocalAsrControls() {
    var enabled = localAsrExperimental();
    var policy = window.MediaReadiness.deviceAsrPolicy(navigator.userAgent, enabled);
    var needsCompanionMedia = !!(pendingAudio && pendingAudio.isVideo && !policy.mobile);
    var providerWrap = $("v3ImportAudioProviderWrap");
    if (providerWrap) providerWrap.hidden = !policy.show_provider;
    var offer = $("v3ImportLocalAsrOffer");
    if (offer) offer.hidden = !(window.LocalAsrClient && window.LocalAsrClient.isAvailable() && !enabled && !policy.mobile);
    var select = $("v3ImportAudioProvider"), localOption = select && select.querySelector('option[value="local"]');
    if (localOption) { localOption.disabled = !policy.allow_local; localOption.hidden = !policy.allow_local; }
    if (select && !policy.allow_local && select.value === "local") select.value = "gemini-words";
    var local = policy.allow_local && selectedAudioProvider() === "local";
    var setup = $("v3ImportLocalAsrSetup");
    if (setup) setup.hidden = !(local || needsCompanionMedia);
    if ((enabled && local) || needsCompanionMedia) {
      var input = $("v3ImportLocalAsrToken");
      if (input && !input.value) input.value = window.LocalAsrClient.getPairingToken();
    }
    if (!enabled && !needsCompanionMedia) localAsrConnected = false;
    var truth = $("v3ImportAudioProviderTruth");
    if (truth) {
      if (local) {
        truth.textContent = tr("studio.import.providerTruthLocal");
      } else if (selectedAudioProvider() === "gemini-words") {
        truth.textContent = tr("studio.import.providerTruthWords");
      } else if (pendingAudio) {
        var estimate = window.AsrTranscript.estimateLongJob(pendingAudio.durationSec, {
          video: cloudAsrSendsVideo(), chunkSize: window.TableChunks.CHUNK_SIZE });
        truth.textContent = tr("studio.import.providerTruthCloudReady", {
          cost: Math.max(0.01, estimate.totalUsd).toFixed(2), minutes: estimate.minutes });
      } else {
        truth.textContent = tr("studio.import.providerTruthCloud");
      }
      truth.dataset.detail = pendingAudio ? "ready" : "summary";
    }
    renderLocalAsrConnectionState();
    if (pendingAudio) updateAudioActionLabel();
  }
  window.addEventListener("local-asr-beta-change", refreshLocalAsrControls);

  function localAsrFailure(error) {
    var job = error && error.job;
    var detail = String((job && (job.error_code || job.error_detail)) || (error && error.message) || "");
    if (/WORKER_OOM|CUDA.*OOM|OUT OF MEMORY/i.test(detail)) {
      return { reason: "WORKER_OOM", key: "studio.import.localAsrOom" };
    }
    if (/MODEL_DISK_LOW|DISK.*LOW|NO SPACE/i.test(detail)) {
      return { reason: "MODEL_DISK_LOW", key: "studio.import.localAsrDiskLow" };
    }
    if (/INTEGRITY|HASH|CHECKSUM|PIN_MISMATCH/i.test(detail)) {
      return { reason: "MODEL_INTEGRITY_FAILED", key: "studio.import.localAsrModelIntegrity" };
    }
    if (/PORT_CONFLICT/i.test(detail)) {
      return { reason: "PORT_CONFLICT", key: "studio.import.localAsrPortConflict" };
    }
    // A companion that answers 413 with "source exceeds N MiB" has not gone missing — it has
    // stated the ceiling it enforced. Collapsing that into "companion unavailable" hid both
    // the cause and the remedy, and sent the diagnosis after a service that was up and idle.
    // Its own words travel with the verdict so the limit shown is the limit applied.
    if ((error && error.code === "LOCAL_ASR_HTTP_413") || /SOURCE_TOO_LARGE|exceeds\s+\d+\s*MiB/i.test(detail)) {
      var said = String((job && job.error_detail) || (error && error.message) || detail || "").trim();
      return { reason: "SOURCE_TOO_LARGE", key: "studio.import.localAsrSourceTooLarge", detail: said };
    }
    return { reason: (job && job.error_code) || (error && error.code) || "LOCAL_ASR_FAILED", key: "studio.import.localAsrUnavailable" };
  }

  function onAudioProviderChanged() {
    var select = $("v3ImportAudioProvider");
    if (select && select.value === "local" && pendingAudio) delete pendingAudio.cloudFallbackConsent;
    if (select && /^gemini/.test(select.value) && pendingAudio && pendingAudio.localAttempted) {
      var est = window.AsrTranscript.estimateLongJob(pendingAudio.durationSec, {
        video: cloudAsrSendsVideo(), chunkSize: window.TableChunks.CHUNK_SIZE });
      var consent = window.confirm(tr("studio.import.localAsrCloudConsent", {
        size: (pendingAudio.file.size / (1024 * 1024)).toFixed(1),
        model: window.AsrTranscript.ASR_MODEL,
        cost: Math.max(0.01, est.totalUsd).toFixed(2),
        reason: pendingAudio.localFallbackReason || "LOCAL_NOT_ACCEPTED",
      }));
      if (!consent) select.value = "local";
      else pendingAudio.cloudFallbackConsent = {
        version: 1, at: new Date().toISOString(),
        reason: pendingAudio.localFallbackReason || "LOCAL_NOT_ACCEPTED",
        bytes: pendingAudio.file.size, provider: "gemini", model: window.AsrTranscript.ASR_MODEL,
      };
    }
    refreshLocalAsrControls();
    paintWho();
    setStatus(null);
  }

  function updateAudioActionLabel() {
    var button = $("v3ImportAudioGo");
    if (!button || !pendingAudio) return;
    // Owner, 2026-12-16: one button. The old «recognize» button stays in the page (off screen) for the code that
    // reads it; «Распознать и создать материал» carries its state, its resume count and its price.
    var make = $("v3ImportAudioMake");
    var copyPending = !!(pendingAudio.preparedCopy && pendingAudio.preparedCopy.required && !pendingAudio.preparedCopy.saved);
    button.disabled = !!pendingAudio.isVideo && (!window.MediaReadiness.canStartAsr(pendingAudio.mediaReadiness) || copyPending);
    if (make) make.disabled = button.disabled;
    if (selectedAudioProvider() === "local") {
      button.textContent = tr("studio.import.localAsrGo");
      if (make) make.textContent = tr("studio.import.audioMakeLocal");
      return;
    }
    if (selectedAudioProvider() === "gemini-words") {
      var resuming = wordsResume && wordsResume.done;
      var ready = resuming && wordsResume.done === wordsResume.windowCount;
      button.textContent = ready ? tr("studio.import.wordsGoCached") : resuming
        ? tr("studio.import.wordsGoResume", { k: wordsResume.done, n: wordsResume.windowCount })
        : tr("studio.import.wordsGo");
      if (make) make.textContent = ready ? tr("studio.import.audioMakeCached") : resuming
        ? tr("studio.import.audioMakeResume", { k: wordsResume.done, n: wordsResume.windowCount })
        : tr("studio.import.audioMake");
      return;
    }
    var est = window.AsrTranscript.estimateLongJob(pendingAudio.durationSec, {
      video: cloudAsrSendsVideo(), chunkSize: window.TableChunks.CHUNK_SIZE });
    var price = " (≈$" + Math.max(0.01, est.totalUsd).toFixed(2) + " · ~" + est.minutes + " " + tr("studio.import.minShort") + ")";
    button.textContent = tr("studio.import.audioGo") + price;
    if (make) make.textContent = tr("studio.import.audioMake") + price;
  }

  function preparedCopyPending() {
    return !!(pendingAudio && pendingAudio.preparedCopy && pendingAudio.preparedCopy.required && !pendingAudio.preparedCopy.saved);
  }

  function shortMediaSha(value) {
    var text = String(value || "");
    return text ? text.slice(0, 8) + "…" + text.slice(-6) : "—";
  }

  // One click instead of copying the token (Companion 0.4.0+). The Companion window asks the
  // person to allow it and shows the same code; an older Companion falls back to the token field.
  async function pairLocalAsrAuto() {
    var button = $("v3ImportLocalAsrAuto");
    if (button) button.disabled = true;
    setLocalAsrConnectionState(false);
    setLocalAsrPairStatus(null);
    try {
      if (!localAsrExperimental()) {
        try { window.LocalAsrClient.enroll(); window.dispatchEvent(new CustomEvent("local-asr-beta-change")); } catch (_) {}
      }
      var token = await window.LocalAsrClient.pairAutomatically({
        onCode: function (code, windowState) {
          setLocalAsrPairStatus(windowState === "closed" ? "studio.import.localAsrPairCodeOpen" : "studio.import.localAsrPairCode",
            { code: code }, "warn");
        },
      });
      if (!token) throw new Error("LOCAL_ASR_PAIRING_EXPIRED");
      await pairLocalAsr();
    } catch (error) {
      var key = {
        LOCAL_ASR_PAIRING_UNSUPPORTED: "studio.import.localAsrPairOld",
        LOCAL_ASR_PAIRING_DENIED: "studio.import.localAsrPairDenied",
        LOCAL_ASR_PAIRING_EXPIRED: "studio.import.localAsrPairExpired",
      }[error && error.code] || "studio.import.localAsrUnavailable";
      setLocalAsrPairStatus(key, "", "error");
    } finally {
      if (button) button.disabled = false;
    }
  }

  async function pairLocalAsr() {
    setLocalAsrConnectionState(false);
    setLocalAsrPairStatus(null);
    try {
      if (!window.LocalAsrClient.getPairingToken()) { renderLocalAsrConnectionState(); return; }
      localAsrClient = new window.LocalAsrClient.Client();
      var capabilities = await localAsrClient.capabilities();
      if (pendingAudio && pendingAudio.isVideo) {
        if (!capabilities || !capabilities.media_readiness || !capabilities.media_readiness.enabled) {
          throw new Error("MEDIA_READINESS_UNAVAILABLE");
        }
        setLocalAsrConnectionState(true);
        setLocalAsrPairStatus("studio.import.mediaCompanionReady", "", "ok");
        if (!pendingAudio.mediaJobId) await startMediaPreflight();
        return;
      }
      var model = await localAsrClient.modelStatus();
      setLocalAsrConnectionState(true);
      var key = model && model.verified ? "studio.import.localAsrReady" : "studio.import.localAsrModelMissing";
      var capModel = capabilities && capabilities.local_asr && capabilities.local_asr.model;
      var profile = capModel && ["fast", "quality", "maximum"].includes(capModel.mode)
        ? tr("studio.import.localProfile_" + capModel.mode) : "";
      setLocalAsrPairStatus(key, model && model.verified ? profile : "", model && model.verified ? "ok" : "warn");
    } catch (error) {
      setLocalAsrConnectionState(false);
      // 401: the Companion rotated its token ("Disconnect all browsers") - reconnect, not "not running".
      var stale = error && (error.code === "LOCAL_ASR_PAIRING_REQUIRED" || error.status === 401);
      setLocalAsrPairStatus(stale ? "studio.import.localAsrPairingRequired" : "studio.import.localAsrUnavailable", "", "error");
    }
  }

  // W2-S5a.1 T2-fix (whole-branch review 2026-07-28, IMPORTANT): leaving the Video tab must tear
  // the player down, or two things break. (1) A provenance lie: mountVideo() sets
  // pendingCaptions.video, and acceptCaptions() (`pendingCaptions = pendingCaptions || {}`) never
  // clears it — so mounting video A, switching to Файл, and picking an UNRELATED .vtt stamps that
  // file's provenance with video A. That is exactly the derived-vs-asserted line R9 exists to hold.
  // (2) An audio leak: the iframe is only [hidden]'d (display:none), which does not stop iframe
  // playback in Chrome — audio keeps coming from an invisible player with no reachable control
  // until the whole dialog is closed. Shared by switchTab() (leaving Video for another tab) and
  // close() (the pre-existing single teardown point) so there is exactly one place this logic
  // lives. Safe to call redundantly / when nothing is mounted — every step is null-guarded.
  function teardownVideo() {
    mountGen++; // abandon any in-flight mountVideo() still awaiting create()
    clearCaptionsPoll(); // W2-S5a.1 T2-fix2: stop the bounded tracklist poll (see mountVideo())
    if (ytAdapter) {
      if (window.StudioYtPlayer) window.StudioYtPlayer.destroy(ytAdapter);
      ytAdapter = null;
    }
    var ytm = $("v3ImportYtMount");
    if (ytm) { ytm.hidden = true; ytm.innerHTML = ""; }
    var yth = $("v3ImportYtHint");
    if (yth) yth.textContent = "";
    showCaptionsHow(false);
    if (pendingCaptions) delete pendingCaptions.video;
  }

  function switchTab(name) {
    if (!TAB_PANE_ID[name]) name = "url";
    var videoPane = $(TAB_PANE_ID.video);
    var leavingVideo = !!videoPane && !videoPane.hidden && name !== "video";
    for (var k in TAB_PANE_ID) {
      if (!TAB_PANE_ID.hasOwnProperty(k)) continue;
      var pane = $(TAB_PANE_ID[k]);
      if (pane) pane.hidden = (k !== name);
      var btn = $(TAB_BTN_ID[k]);
      if (btn) btn.setAttribute("aria-selected", k === name ? "true" : "false");
    }
    if (leavingVideo) teardownVideo();
    setStatus(null);
  }

  // `extra` is either trailing text or, as an object, the parameters of the message itself.
  function setStatus(msgKey, extra) {
    var el = $("v3ImportStatus");
    var params = extra && typeof extra === "object" ? extra : null;
    var text = msgKey ? (tr(msgKey, params) + (extra && !params ? " " + extra : "")) : "";
    if (el) el.textContent = text;
    // Owner, 2026-12-16: the dialog's status sits far below the one button; recognition of a long recording
    // looked like nothing happening. The audio path repeats it right under the button.
    var near = $("v3ImportAudioProgress");
    if (near) { near.textContent = pendingAudio ? text : ""; near.hidden = !(pendingAudio && text); }
  }

  // True while this dialog is holding work a stray click must not discard.
  var dialogBusy = false;

  function setBusy(b) {
    dialogBusy = !!b;
    var btn = $("v3ImportUrlBtn");
    if (btn) btn.disabled = b;
    var vb = $("v3ImportVideoBtn");
    if (vb) vb.disabled = b;
    var f = $("v3ImportFile");
    if (f) f.disabled = b;
    var audioPicker = $("v3ImportAudioPicker"), audioInput = $("v3ImportAudio");
    if (audioPicker) audioPicker.disabled = b;
    if (audioInput) audioInput.disabled = b;
    var ab = $("v3ImportAudioGo");
    if (ab) ab.disabled = b;
    var am = $("v3ImportAudioMake");
    if (am) am.disabled = b;
    var ap = $("v3ImportAudioProvider");
    if (ap) ap.disabled = b;
    var at = $("v3ImportLocalAsrToken");
    if (at) at.disabled = b;
    var pair = $("v3ImportLocalAsrPair");
    if (pair) pair.disabled = b;
    var cancel = $("v3ImportLocalAsrCancel");
    if (cancel) cancel.hidden = !b || selectedAudioProvider() !== "local";
    var mediaCancel = $("v3ImportMediaCancel");
    if (mediaCancel) mediaCancel.hidden = !b || !(pendingAudio && pendingAudio.mediaJobId);
  }

  function setDownrStatus(msgKey, danger) {
    var status = $("v3DownrStatus");
    if (!status) return;
    status.hidden = !msgKey;
    status.textContent = msgKey ? tr(msgKey) : "";
    if (danger) status.dataset.danger = "true";
    else delete status.dataset.danger;
  }

  function resetDownrHandoff() {
    downrHandoffStarted = false;
    var choose = $("v3DownrChoose"), discard = $("v3DownrDiscard"), fallback = $("v3DownrFallback");
    if (choose) choose.hidden = true;
    if (discard) discard.hidden = true;
    if (fallback) fallback.hidden = true;
    setDownrStatus(null);
  }

  function restoreDownrHandoff() {
    var intent = readDownrIntent(window.localStorage, Date.now());
    if (!intent) return false;
    var url = $("v3ImportVideoUrl");
    if (url) url.value = "https://www.youtube.com/watch?v=" + intent.video_id;
    switchTab("video");
    downrHandoffStarted = true;
    var choose = $("v3DownrChoose"), discard = $("v3DownrDiscard"), fallback = $("v3DownrFallback");
    if (choose) choose.hidden = false;
    if (discard) discard.hidden = false;
    if (fallback) fallback.hidden = true;
    setDownrStatus("studio.remoteMedia.returnRemembered", false);
    return true;
  }

  function discardDownrHandoff() {
    discardDownrIntent(window.localStorage);
    resetDownrHandoff();
    var url = $("v3ImportVideoUrl");
    if (url) { url.value = ""; try { url.focus({ preventScroll: true }); } catch (_) { url.focus(); } }
  }

  // Synchronous fallback matters on iOS: both copying and opening the new tab still happen inside
  // the original tap. Clipboard API remains the preferred confirmation when Safari allows it.
  function copyTextLegacy(value) {
    if (!document.body || typeof document.execCommand !== "function") return false;
    var active = document.activeElement;
    var area = document.createElement("textarea");
    area.value = value;
    area.readOnly = true;
    area.setAttribute("aria-hidden", "true");
    area.style.cssText = "position:fixed;inset-inline-start:-9999px;top:0;opacity:0";
    document.body.appendChild(area);
    area.select();
    area.setSelectionRange(0, value.length);
    var copied = false;
    try { copied = document.execCommand("copy"); } catch (_) { copied = false; }
    area.remove();
    if (active && typeof active.focus === "function") {
      try { active.focus({ preventScroll: true }); } catch (_) { active.focus(); }
    }
    return copied;
  }

  function openDownrFromField() {
    var raw = ($("v3ImportVideoUrl").value || "").trim();
    var videoId = window.StudioYtPlayer && window.StudioYtPlayer.parseVideoId(raw);
    if (!videoId || !VIDEO_ID_RE.test(videoId)) {
      setStatus("studio.import.errNotVideoUrl");
      setDownrStatus("studio.remoteMedia.invalidLink", true);
      return false;
    }
    setStatus(null);
    var canonicalUrl = "https://www.youtube.com/watch?v=" + videoId;
    // Store before opening the external tab: popup blocking, Safari tab eviction and a full
    // Studio reload must all preserve the same honest next action.
    writeDownrIntent(window.localStorage, videoId, Date.now());
    var legacyCopied = copyTextLegacy(canonicalUrl);
    var clipboardWrite = null;
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      try { clipboardWrite = navigator.clipboard.writeText(canonicalUrl); } catch (_) { clipboardWrite = null; }
    }

    var externalWindow = null;
    try {
      externalWindow = window.open("about:blank", "_blank");
      if (externalWindow) {
        externalWindow.opener = null;
        externalWindow.location.replace(DOWNR_URL);
      }
    } catch (_) { externalWindow = null; }

    downrHandoffStarted = true;
    var choose = $("v3DownrChoose"), discard = $("v3DownrDiscard"), fallback = $("v3DownrFallback");
    if (choose) choose.hidden = false;
    if (discard) discard.hidden = false;
    if (fallback) fallback.hidden = !!externalWindow;
    if (!externalWindow) setDownrStatus("studio.remoteMedia.popupBlocked", true);
    else setDownrStatus(legacyCopied ? "studio.remoteMedia.copiedAndOpened" : "studio.remoteMedia.openedCopyPending", false);

    if (clipboardWrite && typeof clipboardWrite.then === "function") {
      clipboardWrite.then(function () {
        if (downrHandoffStarted && externalWindow) setDownrStatus("studio.remoteMedia.copiedAndOpened", false);
      }).catch(function () {
        if (downrHandoffStarted && externalWindow && !legacyCopied) setDownrStatus("studio.remoteMedia.copyFailedOpened", true);
      });
    }
    return true;
  }

  function chooseDownloadedMedia() {
    switchTab("file");
    setStatus("studio.remoteMedia.chooseHint");
    var input = $("v3ImportAudio");
    if (input) input.click();
  }

  function renderMediaReadiness() {
    var panel = $("v3ImportMediaReadiness");
    if (!panel) return;
    var isVideo = !!(pendingAudio && pendingAudio.isVideo), state = isVideo && pendingAudio.mediaReadiness;
    panel.hidden = !isVideo;
    if (!isVideo || !state) return;
    var badge = $("v3ImportMediaBadge"), detail = $("v3ImportMediaDetail"), progress = $("v3ImportMediaProgress");
    var outcomeKey = "studio.import." + window.MediaReadiness.statusKey(state);
    if (badge) { badge.textContent = tr(outcomeKey); badge.dataset.outcome = state.outcome || "BLOCKED"; }
    var codec = state.codec_summary || {};
    var parts = [codec.video_codec, codec.profile, codec.declared_level ? "L" + (codec.declared_level / 10).toFixed(1) : null,
                 codec.width && codec.height ? codec.width + "×" + codec.height : null,
                 codec.fps ? codec.fps + " fps" : null].filter(Boolean);
    if (detail) detail.textContent = parts.join(" · ") + (state.next_action ? " — " + tr("studio.import.mediaNextAction") + ": " + state.next_action : "");
    if (progress) {
      // The ladder owns progress while it is shown; a second bar would count the same wait twice.
      progress.hidden = !!pendingAudio.ladderView ||
        !(state.state && !["COMPLETE", "WAITING_FOR_DECISION", "BLOCKED", "FAILED", "CANCELED"].includes(state.state));
      progress.value = Math.round((state.progress || 0) * 100);
    }
    var prepare = $("v3ImportMediaPrepare");
    if (prepare) {
      prepare.hidden = window.MediaReadiness.usableSubtitleTracks(state).length > 0 ||
        !["LOSSLESS_REPAIR", "TRANSCODE_REQUIRED", "AUDIO_TRANSCODE_REQUIRED"].includes(state.outcome);
      prepare.disabled = !state.disk_sufficient;
      prepare.textContent = state.outcome === "LOSSLESS_REPAIR" ? tr("studio.import.mediaRepairBtn") : tr("studio.import.mediaConvertBtn");
    }
    var estimate = $("v3ImportMediaEstimate");
    if (estimate) {
      estimate.hidden = !state.estimated_output_bytes;
      estimate.textContent = state.estimated_output_bytes
        ? tr("studio.import.mediaDiskEstimate") + ": " + window.MediaReadiness.humanBytes(state.estimated_output_bytes)
          + (state.disk_free_bytes ? " · " + tr("studio.import.mediaDiskFree") + ": " + window.MediaReadiness.humanBytes(state.disk_free_bytes) : "")
          + (state.estimated_time_seconds ? " · ~" + Math.ceil(state.estimated_time_seconds / 60) + " " + tr("studio.import.minShort") : "") : "";
      estimate.dataset.sufficient = state.disk_sufficient ? "true" : "false";
    }
    renderMediaEncoderChoice(state);
    var technical = $("v3ImportMediaTechnical");
    if (technical) {
      var plan = state.plan || {}, operations = plan.operations || [];
      technical.textContent = parts.join(" · ")
        + (state.error || state.reason ? "\n" + String(state.error || state.reason) : "")
        + (plan.quality_impact ? "\n" + tr("studio.import.mediaQualityImpact") + ": " + plan.quality_impact : "")
        + mediaEncoderTechnicalLine(state)
        + (operations.length ? "\n" + operations.join(" → ") : "");
    }
    var device = $("v3ImportMediaDeviceGate");
    if (device) {
      var mobilePolicy = window.MediaReadiness.deviceAsrPolicy(navigator.userAgent, localAsrExperimental());
      device.hidden = mobilePolicy.mobile
        ? state.outcome === "DEVICE_READY"
        : state.outcome !== "READY";
    }
    var cancelMedia = $("v3ImportMediaCancel");
    if (cancelMedia) cancelMedia.hidden = !(pendingAudio.mediaJobId && state.state && !["COMPLETE", "BLOCKED", "FAILED", "CANCELED"].includes(state.state));
    var transcriptOnly = $("v3ImportMediaTranscriptOnly");
    if (transcriptOnly) transcriptOnly.hidden = !["LOSSLESS_REPAIR", "TRANSCODE_REQUIRED", "BLOCKED"].includes(state.outcome);
    renderPreparedCopy();
    updateAudioActionLabel();
  }

  // Which encoder ran, or would run. Shown whether or not a choice is offered: on a machine
  // with no usable GPU there is nothing to pick, and "what did this conversion use" is still
  // a fair question - the answer used to live only in the companion API.
  function mediaEncoderTechnicalLine(state) {
    var summary = window.MediaReadiness.encoderSummary(state);
    if (!summary) return "";
    var label = tr(summary.stage === "actual" ? "studio.import.mediaEncoderUsed" : "studio.import.mediaEncoderPlanned");
    var line = "\n" + label + ": " + summary.encoder + (summary.quality ? " · " + summary.quality : "");
    if (summary.fallback_reason) line += "\n" + tr("studio.import.mediaEncoderFallback") + ": " + summary.fallback_reason;
    return line;
  }

  function mediaEncoderOptionLabel(option) {
    var name = tr(option.value === "gpu" ? "studio.import.mediaEncoderGpu" : "studio.import.mediaEncoderCpu");
    if (option.available === true) return name;
    return name + " — " + tr(option.available === false
      ? "studio.import.mediaEncoderUnavailable"
      : "studio.import.mediaEncoderUnknown");
  }

  function renderMediaEncoderChoice(state) {
    var row = $("v3ImportMediaEncoderRow"), select = $("v3ImportMediaEncoder"), note = $("v3ImportMediaEncoderNote");
    if (!row || !select) return;
    var options = window.MediaReadiness.encoderOptions(state);
    var selectable = window.MediaReadiness.selectableEncoders(state);
    // Offer the choice only where the conversion re-encodes the picture, where this machine
    // proved more than one encoder, and while the job is still waiting for a decision: after
    // the conversion starts, the encoder is a fact, not a setting.
    var offered = state.outcome === "TRANSCODE_REQUIRED" && selectable.length > 1
      && (!state.state || state.state === "WAITING_FOR_DECISION");
    row.hidden = !offered;
    if (!offered || !pendingAudio) return;
    var planned = (state.plan && state.plan.video_encoder_choice) || "cpu";
    var wanted = pendingAudio.mediaEncoderChoice || planned;
    if (!selectable.some(function (option) { return option.value === wanted; })) wanted = planned;
    pendingAudio.mediaEncoderChoice = wanted;
    select.innerHTML = "";
    options.forEach(function (option) {
      var node = document.createElement("option");
      node.value = option.value;
      node.textContent = mediaEncoderOptionLabel(option);
      node.disabled = option.available !== true;
      select.appendChild(node);
    });
    select.value = wanted;
    if (note) {
      var chosen = options.filter(function (option) { return option.value === wanted; })[0];
      note.textContent = chosen ? chosen.encoder + (chosen.quality ? " · " + chosen.quality : "") : "";
    }
  }

  function onMediaEncoderChanged() {
    var select = $("v3ImportMediaEncoder");
    if (!select || !pendingAudio) return;
    pendingAudio.mediaEncoderChoice = select.value === "gpu" ? "gpu" : "cpu";
    renderMediaReadiness();
  }

  function renderPreparedCopy() {
    var panel = $("v3ImportPreparedCopy");
    if (!panel) return;
    var copy = pendingAudio && pendingAudio.preparedCopy;
    panel.hidden = !(copy && copy.required);
    if (panel.hidden) return;
    var summary = $("v3ImportPreparedCopySummary");
    if (summary) summary.textContent = tr("studio.import.mediaPreparedCopySummary", {
      name: copy.name || pendingAudio.file.name,
      size: window.MediaReadiness.humanBytes(copy.size_bytes || pendingAudio.file.size),
      sha: shortMediaSha(pendingAudio.mediaReadiness && pendingAudio.mediaReadiness.canonical_sha256),
    });
    var save = $("v3ImportPreparedCopySave");
    if (save) {
      var pickerAvailable = typeof window.showSaveFilePicker === "function";
      save.hidden = false;
      save.disabled = copy.saving === true;
      save.textContent = tr(copy.saving
        ? "studio.import.mediaSaveWorking"
        : pickerAvailable && pendingAudio.sourceHandle
          ? "studio.import.mediaSaveBesideBtn"
          : pickerAvailable
            ? "studio.import.mediaChooseSaveBtn"
            : "studio.import.mediaDownloadBtn");
    }
    var result = $("v3ImportPreparedCopyResult");
    if (result) {
      result.dataset.state = copy.error ? "error" : copy.saved ? "saved" : "pending";
      result.textContent = copy.error
        ? tr(copy.error === "cancelled" ? "studio.import.mediaSaveCancelled" : "studio.import.mediaSaveFailed")
        : copy.saved
          ? tr(copy.method === "download" ? "studio.import.mediaDownloadStarted" : "studio.import.mediaSaved", { name: copy.destination_name || copy.name })
          : tr("studio.import.mediaSaveRequired");
    }
  }

  async function savePreparedMedia() {
    if (!pendingAudio || !pendingAudio.preparedCopy || !pendingAudio.preparedCopy.required || !pendingAudio.file) return false;
    var copy = pendingAudio.preparedCopy;
    var alreadySaved = copy.saved === true;
    copy.saving = true;
    copy.error = null;
    renderPreparedCopy();
    try {
      if (typeof window.showSaveFilePicker === "function") {
        var options = {
          id: "linguistpro-studio-media",
          suggestedName: copy.name || pendingAudio.file.name || "mobile-ready.mp4",
          types: [{ description: "MP4 video", accept: { "video/mp4": [".mp4"] } }],
        };
        if (pendingAudio.sourceHandle) options.startIn = pendingAudio.sourceHandle;
        var handle = await window.showSaveFilePicker(options);
        var writable = await handle.createWritable();
        try {
          await writable.write(pendingAudio.file);
          await writable.close();
        } catch (writeError) {
          try { if (typeof writable.abort === "function") await writable.abort(); } catch (_) {}
          throw writeError;
        }
        copy.saved = true;
        copy.method = "file-system";
        pendingAudio.preparedHandle = handle; // a reload resumes from the copy that was recognised
        copy.destination_name = handle.name || options.suggestedName;
      } else {
        var url = URL.createObjectURL(pendingAudio.file);
        var anchor = document.createElement("a");
        anchor.href = url;
        anchor.download = copy.name || pendingAudio.file.name || "mobile-ready.mp4";
        document.body.appendChild(anchor);
        anchor.click();
        anchor.remove();
        setTimeout(function () { URL.revokeObjectURL(url); }, 60000);
        copy.saved = true;
        copy.method = "download";
        copy.destination_name = anchor.download;
      }
      setStatus("studio.import.mediaPreparedSaved");
      return true;
    } catch (error) {
      if (!alreadySaved) copy.error = error && error.name === "AbortError" ? "cancelled" : "failed";
      return false;
    } finally {
      copy.saving = false;
      renderPreparedCopy();
      updateAudioActionLabel();
    }
  }

  function mediaJobStatus(job) {
    if (!pendingAudio) return;
    var previous = pendingAudio.mediaReadiness || {};
    pendingAudio.mediaJobId = job.job_id || pendingAudio.mediaJobId;
    pendingAudio.mediaReadiness = Object.assign({}, previous, window.MediaReadiness.acceptReport(job));
    renderMediaReadiness();
  }

  async function cleanupCompletedMediaJob(state, jobId) {
    try {
      state.cleanup_receipt = await localAsrClient.deleteMediaJob(jobId);
      if (pendingAudio && pendingAudio.mediaJobId === jobId) pendingAudio.mediaJobId = null;
      return true;
    } catch (_) {
      state.cleanup_pending = true;
      setStatus("studio.import.mediaCleanupFailed");
      return false;
    }
  }

  async function startMediaPreflight() {
    if (!pendingAudio || !pendingAudio.isVideo) return;
    if (!window.LocalAsrClient.getPairingToken()) {
      pendingAudio.mediaReadiness = { outcome: "BLOCKED", reason: "pairing_required", next_action: "pair-local-companion" };
      renderMediaReadiness();
      setStatus("studio.import.localAsrPairingRequired");
      return;
    }
    setBusy(true);
    mediaJobController = new AbortController();
    // Each check starts a fresh ladder: a retry re-sends the file, so old counters would lie.
    var checkKey = null;
    pendingAudio.ladder = null;
    setLadderView("check");
    try {
      localAsrClient = localAsrClient || new window.LocalAsrClient.Client();
      checkKey = "upload";
      ladderStep("begin", "upload");
      var uploadOptions = {
        onUploadProgress: function (p) { ladderStep("update", "upload", { done: p.bytes, total: p.total, unit: "bytes" }); },
        signal: mediaJobController.signal,
      };
      var created;
      try {
        created = await localAsrClient.createMediaJob(pendingAudio.file, uploadOptions);
      } catch (error) {
        // A full queue made of this browser's own abandoned checks is released and tried once more.
        if (!(error && error.status === 429) || !(await releaseOwnWaitingJobs(null))) throw error;
        created = await localAsrClient.createMediaJob(pendingAudio.file, uploadOptions);
      }
      rememberMediaJob(created.job_id);
      ladderStep("finish", "upload");
      checkKey = "probe";
      ladderStep("begin", "probe");
      pendingAudio.mediaJobId = created.job_id;
      var job = await localAsrClient.waitForMediaJob(created.job_id, { signal: mediaJobController.signal, onStatus: mediaJobStatus }, created);
      ladderStep("finish", "probe");
      checkKey = null;
      mediaJobStatus(job);
      var report = job.report || {};
      if (report.duration_seconds) pendingAudio.durationSec = report.duration_seconds;
      if (job.state === "COMPLETE") {
        pendingAudio.mediaReadiness = window.MediaReadiness.acceptPrepared(job);
        pendingAudio.sha256 = job.output_sha256;
        // The job stays: its subtitles and its speech track are read from it later, and the
        // companion releases it itself once idle (owner decision 2026-09-28).
      }
      renderAudioMeta();
      renderMediaReadiness();
      await loadSubtitlePlan();
      // The result (plan card or readiness verdict) now speaks for itself; a failed track load
      // keeps the ladder so the failure stays next to its step.
      if (!(pendingAudio && pendingAudio.ladder && ladderApi() && ladderApi().failedKey(pendingAudio.ladder))) setLadderView(null);
    } catch (error) {
      if (error && error.code === "MEDIA_JOB_CANCELED") setLadderView(null);
      else ladderFail(checkKey, error);
      if (pendingAudio) {
        if (error && error.code === "MEDIA_JOB_CANCELED" && pendingAudio.mediaJobId) {
          await cleanupCompletedMediaJob(pendingAudio.mediaReadiness || {}, pendingAudio.mediaJobId);
        }
        pendingAudio.mediaReadiness = error && error.job && error.job.job_id
          ? window.MediaReadiness.acceptReport(error.job)
          : { outcome: "BLOCKED", reason: error && error.code || "preflight_failed", next_action: "check-local-companion" };
        renderMediaReadiness();
      }
      setStatus(error && error.code === "MEDIA_JOB_CANCELED" ? "studio.import.mediaCancelled"
        : error && error.status === 429 ? "studio.import.mediaCompanionBusy" : "studio.import.mediaPreflightFailed");
    } finally {
      mediaJobController = null;
      setBusy(false);
      renderMediaReadiness();
    }
  }

  async function prepareMedia() {
    if (!pendingAudio || !pendingAudio.mediaJobId) return;
    var state = pendingAudio.mediaReadiness || {}, mode = state.plan && state.plan.mode;
    if (!mode || !state.plan_sha256) return;
    mediaJobController = new AbortController();
    setBusy(true);
    try {
      // Only a picture re-encode has an encoder to choose; a copy or an audio-only re-encode
      // must not carry one, or the companion would refuse a plan that offered nothing.
      var chosenEncoder = mode === "transcode" ? pendingAudio.mediaEncoderChoice : null;
      var queued = await localAsrClient.prepareMediaJob(
        pendingAudio.mediaJobId, mode, state.plan_sha256, "full", chosenEncoder);
      var job = await localAsrClient.waitForMediaJob(pendingAudio.mediaJobId, { signal: mediaJobController.signal, onStatus: mediaJobStatus }, queued);
      var blob = await localAsrClient.mediaFile(pendingAudio.mediaJobId);
      var ready = window.MediaReadiness.acceptPrepared(job);
      var preparedFile = new File([blob], ready.canonical_name || "mobile-ready.mp4", { type: "video/mp4", lastModified: Date.now() });
      pendingAudio.originalFile = pendingAudio.originalFile || pendingAudio.file;
      pendingAudio.file = preparedFile;
      pendingAudio.name = preparedFile.name;
      pendingAudio.mime = "video/mp4";
      pendingAudio.buf = null;
      pendingAudio.sha256 = ready.canonical_sha256;
      pendingAudio.mediaReadiness = ready;
      pendingAudio.preparedCopy = {
        required: true,
        saved: false,
        saving: false,
        error: null,
        method: null,
        name: preparedFile.name,
        size_bytes: preparedFile.size,
      };
      pendingAudio.durationSec = job.report && job.report.duration_seconds || pendingAudio.durationSec;
      // Kept for the speech track that paid recognition sends instead of the whole video.
      renderAudioMeta();
      renderMediaReadiness();
      setStatus("studio.import.mediaPrepared");
    } catch (error) {
      if (error && error.job && pendingAudio) {
        pendingAudio.mediaReadiness = window.MediaReadiness.acceptReport(error.job);
      }
      if (error && error.code === "MEDIA_JOB_CANCELED" && pendingAudio && pendingAudio.mediaJobId) {
        await cleanupCompletedMediaJob(pendingAudio.mediaReadiness || {}, pendingAudio.mediaJobId);
        pendingAudio.mediaReadiness = { outcome: "BLOCKED", reason: "MEDIA_JOB_CANCELED", next_action: "repeat-media-preflight" };
      }
      setStatus(error && error.code === "MEDIA_JOB_CANCELED" ? "studio.import.mediaCancelled" : "studio.import.mediaPrepareFailed");
    } finally {
      mediaJobController = null;
      setBusy(false);
      renderMediaReadiness();
    }
  }

  async function cancelMediaJob() {
    if (mediaJobController) mediaJobController.abort();
    else if (pendingAudio && pendingAudio.mediaJobId && localAsrClient) {
      var jobId = pendingAudio.mediaJobId;
      var canceled = await localAsrClient.cancelMediaJob(jobId);
      mediaJobStatus(canceled);
      if (canceled.state === "CANCELED") {
        await cleanupCompletedMediaJob(pendingAudio.mediaReadiness, jobId);
        pendingAudio.mediaReadiness = { outcome: "BLOCKED", state: "CANCELED", reason: "MEDIA_JOB_CANCELED", next_action: "choose-or-probe-media", cleanup_receipt: pendingAudio.mediaReadiness.cleanup_receipt || null };
        renderMediaReadiness();
        setStatus("studio.import.mediaCancelled");
      }
    }
  }

  async function runMediaDeviceGate() {
    if (!pendingAudio || !pendingAudio.isVideo) return;
    var policy = window.MediaReadiness.deviceAsrPolicy(navigator.userAgent, localAsrExperimental());
    if (!policy.mobile && !window.MediaReadiness.canStartAsr(pendingAudio.mediaReadiness)) return;
    var result = $("v3ImportMediaDeviceResult");
    setBusy(true);
    try {
      if (policy.mobile) {
        var bytes = await pendingAudio.file.arrayBuffer();
        pendingAudio.sha256 = await window.MediaStore.sha256Hex(bytes);
        pendingAudio.buf = bytes;
      } else if (!await lockCanonicalMediaIdentity()) return;
      // WebKit does not expose audioTracks/decoded-byte counters. The receipt
      // proves actual selected-byte play + two seeks, without inventing an
      // audio-track claim that Safari cannot report.
      var receipt = await window.MediaReadiness.actualFilePlaySeek(pendingAudio.file, { expectAudio: !policy.mobile });
      if (result) { result.hidden = false; result.textContent = tr("studio.import.mediaDevicePass") + " · " + receipt.device_family + " · " + receipt.browser_family + " / " + receipt.os_family + " · 25%/75% · " + receipt.tested_at; result.dataset.pass = "true"; }
      pendingAudio.mediaReadiness = policy.mobile
        ? window.MediaReadiness.acceptDeviceReady({ file: pendingAudio.file, sha256: pendingAudio.sha256, receipt: receipt })
        : Object.assign({}, pendingAudio.mediaReadiness, { device_session_receipt: receipt });
      renderMediaReadiness();
      setStatus("studio.import.mediaDeviceReady");
    } catch (error) {
      if (result) { result.hidden = false; result.textContent = tr("studio.import.mediaDeviceFail") + " — " + (error && error.message || ""); result.dataset.pass = "false"; }
    } finally {
      setBusy(false);
    }
  }

  async function chooseTranscriptOnly() {
    if (!pendingAudio || !pendingAudio.isVideo) return;
    if (!pendingAudio.durationSec) {
      try { pendingAudio.durationSec = await probeAudioDuration(pendingAudio.file); }
      catch (_) { setStatus("studio.import.errAudioBadFile"); return; }
    }
    pendingAudio.mediaReadiness = window.MediaReadiness.transcriptOnly();
    renderAudioMeta();
    renderMediaReadiness();
    setStatus("studio.import.mediaTranscriptOnlySelected");
  }

  function setSubtitlePlanStatus(key, params, state) {
    var node = $("v3ImportSubtitlePlanStatus");
    if (!node) return;
    node.textContent = key ? tr(key, params || null) : "";
    node.dataset.state = state || "";
  }

  function subtitleTranslationLanguage() {
    var locale = (typeof window.appGetLocale === "function") ? window.appGetLocale() : "ru";
    return locale === "en" ? "en" : "ru"; // ивритский интерфейс учит иврит: перевод остаётся русским
  }

  // Keep all tracks: forced/SDH classification needs the original inventory.
  function subtitlePlanTracks() {
    return (pendingSubtitleMaterial || {}).tracks || [];
  }

  function subtitlePlanChoices() {
    var material = pendingSubtitleMaterial || {};
    return material.trackChoices || (material.choice ? { text: material.choice.index } : {});
  }

  // O-033: a track the person chose is remembered for the same subtitle inventory, so rebuilding
  // the same film does not silently fall back to the automatic refusal of a partial translation.
  var TRACK_CHOICES_LS_KEY = "v3.subtitleTrackChoices";
  function readTrackChoiceStore() {
    try { var parsed = JSON.parse(localStorage.getItem(TRACK_CHOICES_LS_KEY) || "{}"); return parsed && typeof parsed === "object" ? parsed : {}; }
    catch (_) { return {}; }
  }
  function rememberTrackChoices(choices) {
    var key = window.SubtitleMaterialCore.trackChoiceKey(subtitlePlanTracks());
    if (!key) return;
    var store = readTrackChoiceStore();
    var clean = window.SubtitleMaterialCore.restoreTrackChoices(choices, subtitlePlanTracks());
    if (clean) store[key] = Object.assign(clean, { at: Date.now() });
    else delete store[key];
    var keys = Object.keys(store).sort(function (a, b) { return (store[b].at || 0) - (store[a].at || 0); });
    keys.slice(20).forEach(function (old) { delete store[old]; });
    try { localStorage.setItem(TRACK_CHOICES_LS_KEY, JSON.stringify(store)); } catch (_) {}
  }
  function recallTrackChoices(tracks) {
    var key = window.SubtitleMaterialCore.trackChoiceKey(tracks);
    return key ? window.SubtitleMaterialCore.restoreTrackChoices(readTrackChoiceStore()[key], tracks) : null;
  }

  function useRejectedTranslation() {
    var material = pendingSubtitleMaterial;
    var rejected = material && material.plan && material.plan.translation_rejected;
    if (!rejected || material.working || material.preparationPlan || material.applied) return;
    material.trackChoices = Object.assign({}, subtitlePlanChoices(), { translation: rejected.index });
    rememberTrackChoices(material.trackChoices);
    renderSubtitlePlan();
  }

  function renderSubtitlePlanEditor(plan) {
    var material = pendingSubtitleMaterial;
    var locked = !!(material.working || material.preparationPlan || material.applied);
    var button = $("v3ImportSubtitlePlanEdit"), editor = $("v3ImportSubtitlePlanEditor");
    if (!button || !editor) return;
    button.disabled = locked;
    button.setAttribute("aria-expanded", String(!!material.editing && !locked));
    editor.hidden = !material.editing || locked;
    if (editor.hidden) return;
    var state = (pendingAudio && pendingAudio.mediaReadiness) || {};
    var classified = window.SubtitleMaterialCore.classifyTracks(material.tracks);
    // Every track of its kind is listed, in the player's order and numbering, so the owner can
    // match the list against the player; the ones that cannot serve are shown but disabled.
    var byIndex = function (a, b) { return a.index - b.index; };
    var subtitleNote = function (t, wantHebrew) {
      if (t.forced) return "studio.import.trackForced";
      if (t.sdh) return "studio.import.trackSdh";
      if (wantHebrew && t.language !== "he") return "studio.import.trackNotHebrew";
      if (!wantHebrew && t.language === "he") return "studio.import.trackIsHebrew";
      return null;
    };
    var sources = {
      Audio: ((state.track_inventory || {}).audio || state.audio_choices || []).slice().sort(byIndex)
        .map(function (t) { return { track: t, kind: "audio", note: null }; }),
      Text: classified.slice().sort(byIndex).map(function (t) { return { track: t, kind: "subtitle", note: subtitleNote(t, true) }; }),
      Translation: classified.slice().sort(byIndex).map(function (t) { return { track: t, kind: "subtitle", note: subtitleNote(t, false) }; }),
    };
    ["Audio", "Text", "Translation"].forEach(function (kind) {
      var select = $("v3ImportSubtitleEdit" + kind);
      if (!select) return;
      select.innerHTML = "";
      var auto = document.createElement("option");
      auto.value = ""; auto.textContent = tr("studio.import.subtitlePlanAutomatic");
      // Audio selection is resolved by Companion; keep its current choice as the default.
      if (kind !== "Audio") select.appendChild(auto);
      sources[kind].forEach(function (entry) {
        var option = document.createElement("option");
        option.value = String(entry.track.index);
        option.textContent = trackLabel(entry.kind, entry.track) + (entry.note ? " — " + tr(entry.note) : "");
        option.disabled = !!entry.note;
        select.appendChild(option);
      });
      var value = kind === "Audio" ? plan.audio && plan.audio.index : subtitlePlanChoices()[kind.toLowerCase()];
      select.value = value == null ? "" : String(value);
      select.disabled = !sources[kind].some(function (entry) { return !entry.note; });
    });
  }

  function toggleSubtitlePlanEditor() {
    var material = pendingSubtitleMaterial;
    if (!material || material.working || material.preparationPlan || material.applied) return;
    material.editing = !material.editing;
    renderSubtitlePlan();
  }

  async function applySubtitlePlanEdits() {
    var material = pendingSubtitleMaterial;
    if (!material || material.working || material.preparationPlan || material.applied) return;
    var audio = $("v3ImportSubtitleEditAudio").value;
    var choices = {};
    ["Text", "Translation"].forEach(function (kind) {
      var value = $("v3ImportSubtitleEdit" + kind).value;
      if (value !== "" && Number.isInteger(Number(value))) choices[kind.toLowerCase()] = Number(value);
    });
    material.working = true;
    setBusy(true);
    try {
      if (audio !== "" && (!material.plan.audio || Number(audio) !== material.plan.audio.index)) {
        mediaJobStatus(await localAsrClient.chooseMediaAudioStream(pendingAudio.mediaJobId, Number(audio)));
      }
      material.trackChoices = choices;
      rememberTrackChoices(choices);
      material.choice = null;
      material.editing = false;
      setSubtitlePlanStatus(null);
    } catch (error) {
      setSubtitlePlanStatus("studio.import.subtitlePlanFailed", { code: error.code || "MEDIA_AUDIO_CHOICE_FAILED" }, "error");
    } finally {
      material.working = false;
      setBusy(false);
      renderSubtitlePlan();
    }
  }

  async function loadSubtitlePlan() {
    if (!pendingAudio || !pendingAudio.isVideo) return;
    if (!window.SubtitleMaterialImport || !window.SubtitleMaterialCore) return;
    var state = pendingAudio.mediaReadiness || {};
    if (!window.MediaReadiness.usableSubtitleTracks(state).length) {
      ladderStep("skip", "tracks");
      pendingSubtitleMaterial = null;
      renderSubtitlePlan();
      return;
    }
    var host = $("v3ImportSubtitlePlan");
    if (host) host.hidden = false;
    setSubtitlePlanStatus("studio.import.subtitlePlanTracksLoading");
    ladderStep("begin", "tracks");
    try {
      var loaded = await window.SubtitleMaterialImport.loadSubtitleTracks({
        client: localAsrClient, jobId: pendingAudio.mediaJobId, readiness: state,
      });
      pendingSubtitleMaterial = { tracks: loaded.tracks, failed: loaded.failed, choice: null, stored: null };
      var recalled = recallTrackChoices(loaded.tracks);
      if (recalled) pendingSubtitleMaterial.trackChoices = recalled;
      ladderStep("finish", "tracks");
      setSubtitlePlanStatus(null);
    } catch (error) {
      ladderFail("tracks", error);
      pendingSubtitleMaterial = null;
      setSubtitlePlanStatus("studio.import.subtitlePlanFailed",
        { code: (error && error.code) || "SUBTITLE_TRACKS_FAILED" }, "error");
    }
    renderSubtitlePlan();
  }

  function subtitlePlanRowItems(plan) {
    var items = [];
    if (subtitlePlanDiskShort()) {
      var readiness = pendingAudio.mediaReadiness;
      items.push({ state: "error", text: tr("studio.import.subtitlePlanDiskShort", {
        needed: window.MediaReadiness.humanBytes(readiness.estimated_output_bytes),
        free: window.MediaReadiness.humanBytes(readiness.disk_free_bytes),
      }) });
    }
    var videoKey = plan.video.action === "transcode" ? "studio.import.subtitlePlanVideoTranscode"
      : plan.video.action === "copy" ? "studio.import.subtitlePlanVideoCopy"
      : "studio.import.subtitlePlanVideoReady";
    items.push({ text: tr(videoKey) });
    if (plan.audio) {
      items.push({ text: tr("studio.import.subtitlePlanAudio", {
        language: languageName(plan.audio.language), index: trackOrdinal("audio", plan.audio.index) || plan.audio.index }) });
    }
    if (plan.text) {
      items.push({ text: tr("studio.import.subtitlePlanText", {
        index: trackOrdinal("subtitle", plan.text.index) || plan.text.index, count: plan.text.cue_count }) });
    }
    var minCoverage = Number(plan.translation_min_coverage) || 0.85;
    if (plan.translation && plan.translation.coverage < minCoverage) {
      // Taken because the person chose it; the rows it does not cover stay without translation.
      items.push({ state: "warn", text: tr("studio.import.subtitlePlanTranslationPartial", {
        index: trackOrdinal("subtitle", plan.translation.index) || plan.translation.index, language: languageName(plan.translation.language),
        coverage: Math.round(plan.translation.coverage * 100),
      }) });
    } else if (plan.translation) {
      items.push({ text: tr("studio.import.subtitlePlanTranslation", {
        index: trackOrdinal("subtitle", plan.translation.index) || plan.translation.index, coverage: Math.round(plan.translation.coverage * 100),
      }) });
    } else if (plan.translation_rejected) {
      items.push({ state: "warn", action: "useRejectedTranslation",
        actionText: tr("studio.import.subtitlePlanTranslationUse", {
          coverage: Math.round(plan.translation_rejected.coverage * 100) }),
        text: tr("studio.import.subtitlePlanTranslationLow", {
        index: trackOrdinal("subtitle", plan.translation_rejected.index) || plan.translation_rejected.index,
        language: languageName(plan.translation_rejected.language),
        coverage: Math.round(plan.translation_rejected.coverage * 100), min: Math.round(minCoverage * 100),
      }) });
    } else {
      items.push({ text: tr("studio.import.subtitlePlanTranslationNone"), state: "warn" });
    }
    if (plan.size.estimated_output_bytes) {
      items.push({ text: tr("studio.import.subtitlePlanSize", {
        size: window.MediaReadiness.humanBytes(plan.size.estimated_output_bytes),
        minutes: Math.max(1, Math.ceil((plan.size.estimated_time_seconds || 0) / 60)),
      }) });
    }
    items.push(plan.lite.available
      ? { text: tr("studio.import.subtitlePlanLite", {
          height: plan.lite.height, limit: window.MediaReadiness.humanBytes(plan.lite.max_output_bytes),
        }) }
      : { text: tr("studio.import.subtitlePlanLiteNone"), state: "warn" });
    if (plan.status === "blocked") items.push({ text: tr("studio.import.subtitlePlanBlocked"), state: "error" });
    (pendingSubtitleMaterial.failed || []).forEach(function (entry) {
      items.push({ text: tr("studio.import.subtitlePlanTrackFailed", { index: entry.index, code: entry.code }), state: "warn" });
    });
    return items;
  }

  // The companion measured its work folder during the check; a build that cannot fit there
  // failed at 79% on 2026-09-28 (O-031a), so the plan refuses to start and says by how much.
  function subtitlePlanDiskShort() {
    var state = (pendingAudio && pendingAudio.mediaReadiness) || {};
    return state.disk_sufficient === false;
  }

  // A player numbers each kind of track on its own and names its language; the container's
  // stream index ("#5") matched nothing the owner could see (2026-09-28, Sweet Mud).
  var LANGUAGE_ALIASES = { rus: "ru", heb: "he", iw: "he", eng: "en", ara: "ar", fre: "fr", fra: "fr",
    ger: "de", deu: "de", spa: "es", ita: "it", ukr: "uk", yid: "yi", por: "pt", pol: "pl", tur: "tr" };
  function languageName(code) {
    var raw = String(code || "").trim().toLowerCase();
    if (!raw || raw === "und") return tr("studio.import.trackLanguageUnknown");
    var norm = LANGUAGE_ALIASES[raw] || raw;
    try {
      var locale = typeof window.appGetLocale === "function" ? window.appGetLocale() : "ru";
      var name = new Intl.DisplayNames([locale], { type: "language" }).of(norm);
      if (name && name.toLowerCase() !== norm) return name;
    } catch (_) {}
    return norm;
  }
  function trackOrdinal(kind, index) {
    var state = (pendingAudio && pendingAudio.mediaReadiness) || {};
    var list = kind === "audio"
      ? ((state.track_inventory || {}).audio || state.audio_choices || [])
      : (state.subtitle_tracks || (pendingSubtitleMaterial || {}).tracks || []);
    var indexes = list.map(function (t) { return Number(t && t.index); })
      .filter(function (n) { return Number.isInteger(n); }).sort(function (a, b) { return a - b; });
    var position = indexes.indexOf(Number(index));
    return position >= 0 ? position + 1 : null;
  }
  function trackLabel(kind, track) {
    var n = trackOrdinal(kind, track.index);
    return tr("studio.import.trackLabel", { n: n == null ? "?" : n, language: languageName(track.language) })
      + (track.title ? " · " + track.title : "");
  }

  function renderSubtitlePlanQuestion(plan) {
    var box = $("v3ImportSubtitlePlanQuestion"), select = $("v3ImportSubtitlePlanChoice");
    var label = $("v3ImportSubtitlePlanQuestionLabel");
    if (!box || !select) return;
    var question = plan.questions && plan.questions[0];
    box.hidden = !question;
    if (!question) return;
    if (label) label.textContent = tr(question.kind === "audio"
      ? "studio.import.subtitlePlanAudioQuestion" : "studio.import.subtitlePlanTextQuestion");
    select.dataset.kind = question.kind;
    select.dataset.candidates = (question.choices || []).map(function (choice) { return choice.index; }).join(",");
    select.innerHTML = "";
    (question.choices || []).forEach(function (choice) {
      var option = document.createElement("option");
      option.value = String(choice.index);
      option.textContent = trackLabel(question.kind === "audio" ? "audio" : "subtitle", choice)
        + (choice.cue_count != null ? " · " + tr("studio.import.trackCueCount", { count: choice.cue_count }) : "");
      select.appendChild(option);
    });
  }

  function renderSubtitlePlan() {
    var host = $("v3ImportSubtitlePlan");
    if (!host) return;
    if (!pendingSubtitleMaterial || !window.SubtitleMaterialCore) { host.hidden = true; return; }
    host.hidden = false;
    var plan = window.SubtitleMaterialCore.buildMaterialPlan({
      readiness: (pendingAudio && pendingAudio.mediaReadiness) || {},
      tracks: subtitlePlanTracks(),
      targetLanguage: "he",
      translationLanguage: subtitleTranslationLanguage(),
      trackChoices: subtitlePlanChoices(),
    });
    pendingSubtitleMaterial.plan = plan;
    var list = $("v3ImportSubtitlePlanRows");
    if (list) {
      list.innerHTML = "";
      subtitlePlanRowItems(plan).forEach(function (item) {
        var row = document.createElement("li");
        row.textContent = item.text;
        if (item.state) row.dataset.state = item.state;
        if (item.action === "useRejectedTranslation") {
          var take = document.createElement("button");
          take.type = "button";
          take.className = "v3-subtitle-plan-take";
          take.textContent = item.actionText;
          take.disabled = !!(pendingSubtitleMaterial.working || pendingSubtitleMaterial.preparationPlan || pendingSubtitleMaterial.applied);
          take.onclick = useRejectedTranslation;
          row.appendChild(take);
        }
        list.appendChild(row);
      });
    }
    renderSubtitlePlanQuestion(plan);
    renderSubtitlePlanEditor(plan);
    var liteRow = $("v3ImportSubtitlePlanLiteRow"), liteToggle = $("v3ImportSubtitlePlanLite");
    if (liteRow) liteRow.hidden = !plan.lite.available;
    if (liteToggle && liteRow && !liteRow.hidden && liteToggle.dataset.touched !== "1") {
      // Решение владельца D8: лёгкая копия предлагается включённой, когда полная не помещается в её бюджет.
      liteToggle.checked = Number(plan.size.estimated_output_bytes || 0) > Number(plan.lite.max_output_bytes || 0);
      liteToggle.onchange = function () { liteToggle.dataset.touched = "1"; };
    }
    var build = $("v3ImportSubtitlePlanBuild");
    if (build) {
      // While the ladder runs or holds a failure, its own retry is the single way forward.
      build.hidden = plan.status !== "ready" || pendingSubtitleMaterial.applied === true ||
        !!(pendingAudio && pendingAudio.ladderView === "build");
      build.disabled = !!pendingSubtitleMaterial.working || subtitlePlanDiskShort();
    }
  }

  async function applySubtitlePlanChoice() {
    var select = $("v3ImportSubtitlePlanChoice");
    if (!select || !pendingSubtitleMaterial || pendingSubtitleMaterial.working || pendingSubtitleMaterial.preparationPlan) return;
    var index = Number(select.value);
    if (!Number.isInteger(index)) return;
    if (select.dataset.kind === "audio") {
      setBusy(true);
      try {
        var job = await localAsrClient.chooseMediaAudioStream(pendingAudio.mediaJobId, index);
        mediaJobStatus(job);
        setSubtitlePlanStatus(null);
      } catch (error) {
        setSubtitlePlanStatus("studio.import.subtitlePlanFailed",
          { code: (error && error.code) || "MEDIA_AUDIO_CHOICE_FAILED" }, "error");
      } finally {
        setBusy(false);
      }
    } else {
      pendingSubtitleMaterial.choice = {
        kind: "text", index: index,
        candidates: String(select.dataset.candidates || "").split(",").map(Number).filter(Number.isInteger),
      };
      pendingSubtitleMaterial.trackChoices = Object.assign({}, subtitlePlanChoices(), { text: index });
      rememberTrackChoices(pendingSubtitleMaterial.trackChoices);
    }
    renderSubtitlePlan();
  }

  // S4c — из выбранных дорожек собираются строки материала: текст из целевой дорожки, перевод из
  // дорожки перевода по времени, язык речи по forced-дорожке и пометкам. Ни одного платного вызова.
  async function buildSubtitleTable(plan, stored, job) {
    var SMC = window.SubtitleMaterialCore;
    var material = pendingSubtitleMaterial;
    if (!SMC || !material || !plan || !plan.text) return null;
    var byIndex = {};
    subtitlePlanTracks().forEach(function (track) { byIndex[track.index] = track; });
    var textTrack = byIndex[plan.text.index];
    if (!textTrack) return null;
    // Visual-order Hebrew (".נקודה") is put back in reading order before the rows are built; the
    // raw track kept as evidence (rawSource) stays exactly as the file had it (O-032).
    var punctuation = typeof SMC.normalizeVisualPunctuation === "function"
      ? SMC.normalizeVisualPunctuation(textTrack.cues) : { cues: textTrack.cues, applied: false, lines: 0 };
    var textCues = punctuation.cues;
    material.visualPunctuation = { applied: punctuation.applied, lines: punctuation.lines };
    var translationTrack = plan.translation ? byIndex[plan.translation.index] : null;
    var forcedCues = [], languageCues = [];
    var classifiedSignals = SMC.classifyTracks(subtitlePlanTracks());
    (plan.signal_track_indexes || []).forEach(function (index) {
      var signal = classifiedSignals.find(function (track) { return track.index === index; });
      if (!signal || !byIndex[index]) return;
      if (signal.forced) forcedCues = forcedCues.concat(byIndex[index].cues || []);
      if (signal.sdh) languageCues = languageCues.concat(byIndex[index].cues || []);
    });
    var translationCues = translationTrack ? translationTrack.cues : [];
    var verdicts = SMC.speechLanguage(textCues, {
      forcedCues: forcedCues, languageCues: languageCues, translationCues: translationCues, targetLanguage: "he",
    });
    setSubtitlePlanStatus("studio.import.subtitleSyncChecking");
    material.timingAssessment = await window.SubtitleMaterialImport.assessSubtitleSync({
      client: localAsrClient, jobId: pendingAudio.mediaJobId, track: textTrack,
      sourceSha256: job.source_sha256, audioStreamIndex: plan.audio && plan.audio.index,
      cues: textCues.filter(function (_, i) { return verdicts[i] && ["target", "target_assumed"].includes(verdicts[i].value); }),
    });
    var rows = SMC.buildRows({
      textCues: textCues, speechLanguage: verdicts,
      translation: translationCues.length ? SMC.alignTranslation(textCues, translationCues) : null,
      translationCues: translationCues,
    });
    if (!rows.length) return null;
    var tableRows = SMC.buildTableRows(rows, {
      textTrackIndex: textTrack.index, textTrackSha256: textTrack.sha256,
      translationTrackIndex: translationTrack ? translationTrack.index : null,
      translationTrackSha256: translationTrack ? translationTrack.sha256 : null,
      language: "he",
      // A track chosen in another language keeps its own language on the rows it fills.
      translationLanguage: (plan.translation && plan.translation.language) || subtitleTranslationLanguage(),
    });
    // Сегменты паспорта — это ИМЕННО строки материала: соответствие «строка ↔ сегмент» утверждено
    // построением, а исходные реплики остаются в неизменной сырой дорожке (rawSource).
    pendingCaptions = {
      parsed: {
        ok: true, format: textTrack.format || "srt", kindHint: "container-track", rolling: false,
        language: textTrack.language || "he", droppedHeadings: 0, warnings: [],
        segments: rows.map(function (row, index) { return { i: index, start: row.start, end: row.end, text: row.text }; }),
      },
      origin: "container-track",
      subtitleSync: material.timingAssessment,
      subtitleTrackSha256: textTrack.sha256,
      // How many lines had their visual-order punctuation restored (0 when the track was logical).
      visualPunctuationLines: punctuation.lines,
      sourceSha256: job.source_sha256,
      materialImportKey: material.importKey,
      audioStreamIndex: plan.audio && plan.audio.index,
      fileName: (stored && stored.name) || pendingAudio.name || null,
      rawSource: textTrack.raw,
      // The raw track keeps the original cues as evidence, but promotion must build the package
      // from these rows: one row is one segment, which is exactly what the saved card binds to.
      segmentsAreFinalRows: true,
      media: {
        opfsPath: stored.opfsPath, sha256: stored.sha256, mime: stored.mimeType || "video/mp4",
        sizeBytes: stored.sizeBytes, durationSec: pendingAudio.durationSec || null,
        originalName: stored.name || pendingAudio.name || null,
        compatibility: window.MediaReadiness.compatibilityEvidence(pendingAudio.mediaReadiness) || undefined,
        renditions: material.storedLite
          ? [{ role: "lite", sha256: material.storedLite.sha256, opfsPath: material.storedLite.opfsPath,
               sizeBytes: material.storedLite.sizeBytes, derived_from_source_sha256: (job && job.source_sha256) || null }]
          : undefined,
      },
    };
    material.rows = rows;
    material.tableRows = tableRows;
    showPreview({
      kind: "captions", source: (stored && stored.name) || pendingAudio.name || "container",
      method: "container-subtitle-track", model: null, warnings: [],
      text: rows.map(function (row) { return row.text; }).join("\n"),
    });
    return tableRows;
  }

  async function applySubtitleMaterial() {
    var material = pendingSubtitleMaterial;
    if (!material || !material.tableRows || !material.tableRows.length) return false;
    if (!await useText()) return false;
    if (typeof window.v3ApplySubtitleTable !== "function") return false;
    var applied = window.v3ApplySubtitleTable(material.tableRows);
    return !!(applied && applied.applied);
  }

  function showSubtitleSaveStep() {
    if (typeof window.setTimeout !== "function") return;
    // close() restores the old focus asynchronously. Wait for the table state to render,
    // then point to the existing persistent next-step action without saving on behalf of the user.
    window.setTimeout(function () {
      var next = $("classicNextStep");
      var action = $("classicNextActionBtn");
      if (!next || !action || action.dataset.action !== "save" || action.disabled) return;
      next.scrollIntoView({ block: "center" });
      action.focus({ preventScroll: true });
    }, 150);
  }

  // O-033, owner decision 2026-09-28 (a): words the local model pointed impossibly get a second
  // opinion from Dicta. Only those lines leave the browser, and only after one consent per build;
  // declined, signed out or unavailable, the rows stay as they are and the table marks the words.
  // Never fails the build: a second opinion is optional.
  // stage/staged report progress (the build ladder); material carries consent and the note.
  async function secondOpinionForDoubtfulWords(material, rows, cancelSignal, stage, staged) {
    var P = window.NiqqudPlausibility, V = window.SubtitleMaterialVocalization;
    var suspects = P && V && typeof V.applySecondOpinion === "function" ? P.scanRows(rows) : [];
    var words = suspects.reduce(function (sum, s) { return sum + s.words.length; }, 0);
    material.niqqudCheckNote = null;
    if (!words) { ladderStep("skip", "niqqudCheck"); return rows; }
    stage("niqqudCheck");
    ladderStep("update", "niqqudCheck", { done: 0, total: words, unit: "count" });
    if (material.dictaConsent == null) {
      material.dictaConsent = !!window.confirm(tr("studio.import.dictaConsent", { words: words, rows: suspects.length }));
    }
    if (!material.dictaConsent) {
      material.niqqudCheckNote = tr("studio.import.dictaDeclined", { words: words });
      staged("niqqudCheck");
      return rows;
    }
    var lines = V.secondOpinionLines(rows, suspects), answers = [];
    try {
      // Small requests keep one slow answer from holding the whole check; Dicta keeps line breaks.
      for (var start = 0; start < lines.length; start += 40) {
        var chunk = lines.slice(start, start + 40);
        var response = await fetch("/api/niqqud/on-demand", {
          method: "POST", credentials: "same-origin",
          headers: { "Content-Type": "application/json", "X-LP-CSRF": localStorage.getItem("cloud.csrf") || "" },
          body: JSON.stringify({ text: chunk.join("\n"), purpose: "SUBTITLE_CHECK" }),
          signal: cancelSignal,
        });
        var body = await response.json().catch(function () { return {}; });
        if (!response.ok) throw Object.assign(new Error(body.error || ("HTTP_" + response.status)), { status: response.status });
        var answer = String(body.niqqud || "").split("\n");
        if (answer.length !== chunk.length) throw new Error("NAKDAN_LINE_MISMATCH");
        answers = answers.concat(answer);
      }
    } catch (error) {
      if (material.cancelRequested) throw error;
      var code = String(error && error.message || "NAKDAN_UNAVAILABLE");
      material.niqqudCheckNote = error && (error.status === 401 || error.status === 403)
        ? tr("studio.import.dictaSignIn") : tr("studio.import.dictaFailed", { code: code });
      staged("niqqudCheck");
      return rows;
    }
    var merged = V.applySecondOpinion(rows, suspects, answers, {
      wordFaults: P.wordFaults,
      transliterate: window.LocalTranslit && window.LocalTranslit.transliterateWithProfile,
      translitProfile: ($("translitProfileSelect") && $("translitProfileSelect").value) || "learner-latin",
    });
    // Dicta pointing a word exactly as the model did is an independent confirmation; the table
    // stops marking that word on this device.
    if (window.NiqqudSuspectMarks && merged.confirmed.length) {
      window.NiqqudSuspectMarks.confirm(merged.confirmed.map(function (e) { return e.word; }));
    }
    material.niqqudCheck = { suspects: words, replaced: merged.replaced.length,
      confirmed: merged.confirmed.length, kept: merged.kept.length };
    material.niqqudCheckNote = tr("studio.import.dictaChecked", { fixed: merged.replaced.length,
      confirmed: merged.confirmed.length, kept: merged.kept.length });
    ladderStep("update", "niqqudCheck", { done: merged.replaced.length + merged.confirmed.length, total: words, unit: "count" });
    staged("niqqudCheck");
    return merged.rows;
  }

  async function buildSubtitleMaterial() {
    var material = pendingSubtitleMaterial;
    if (!material || !material.plan || material.plan.status !== "ready" || material.working) return;
    var plan = material.preparationPlan || material.plan;
    var ladderKey = null;
    function stage(key) { ladderKey = key; ladderStep("begin", key); }
    function staged(key) { ladderStep("finish", key); ladderKey = null; }
    function secondOpinion(rows) { return secondOpinionForDoubtfulWords(material, rows, cancelSignal, stage, staged); }
    material.preparationPlan = plan;
    material.working = true;
    // One controller per attempt: it cancels the companion job (video, light copy), the OPFS
    // stream (store) and the vocalization loop (niqqud) — whichever step is running.
    material.abort = typeof AbortController === "function" ? new AbortController() : null;
    material.cancelRequested = false;
    material.restartRequired = false;
    var cancelSignal = material.abort ? material.abort.signal : undefined;
    setBusy(true);
    setSubtitlePlanStatus("studio.import.subtitlePlanWorking");
    var ladder = ladderModel();
    if (ladder) {
      // The file check already ran before this plan could exist; an older pass without a ladder
      // still shows it as done rather than as pending work.
      ["upload", "probe", "tracks"].forEach(function (key) {
        if (["done", "skipped"].indexOf(ladder.steps[key].state) < 0) ladderStep("finish", key);
      });
    }
    setLadderView("build");
    renderSubtitlePlan();
    try {
      var sourceJob=material.preparedJob||await localAsrClient.getMediaJob(pendingAudio.mediaJobId);
      material.importKey=await window.SubtitleMaterialImport.materialImportKey({sourceSha256:sourceJob.source_sha256,
        plan:plan,tracks:material.tracks,lite:!!($("v3ImportSubtitlePlanLite")&&$("v3ImportSubtitlePlanLite").checked)});
      if(material.importKey&&typeof window.ensureLocalDB==='function'&&typeof window.v3LibraryOpenText==='function'){
        var existingText=await window.SubtitleMaterialImport.findSavedMaterial(await window.ensureLocalDB(),material.importKey);
        if(existingText){setLadderView(null);await window.v3LibraryOpenText(existingText);material.applied=true;close();return;}
      }
      // The companion reports 0.21 when a preparation starts and 0.94 when it verifies the output;
      // the span in between is the encode the person is actually waiting for.
      function encodeStatus(key) {
        return function (job) {
          mediaJobStatus(job);
          var p = Number(job && job.progress);
          if (Number.isFinite(p)) ladderStep("update", key, { done: Math.max(0, Math.min(1, (p - 0.21) / 0.73)), total: 1, unit: "fraction" });
        };
      }
      function storeProgress(key, fallbackTotal) {
        return function (p) {
          ladderStep("update", key, { done: p && p.bytes, total: (p && p.total) || fallbackTotal, unit: "bytes" });
        };
      }
      if (!material.preparedJob) stage("video");
      var job = material.preparedJob || await window.SubtitleMaterialImport.confirmMediaPlan({
        client: localAsrClient, jobId: pendingAudio.mediaJobId,
        mode: ((pendingAudio.mediaReadiness || {}).plan || {}).mode,
        planSha256: plan.plan_sha256, waitOptions: { onStatus: encodeStatus("video"), signal: cancelSignal },
      });
      material.preparedJob = job;
      staged("video");
      if (!material.stored) stage("store");
      var stored = material.stored || await window.SubtitleMaterialImport.storePreparedMedia({
        client: localAsrClient, jobId: pendingAudio.mediaJobId, job: job,
        maxBytes: window.MediaReadiness.VIDEO_MAX_BYTES,
        onProgress: storeProgress("store", job.output_bytes), signal: cancelSignal,
      });
      material.stored = stored;
      staged("store");
      setSubtitlePlanStatus("studio.import.subtitlePlanStored",
        { size: window.MediaReadiness.humanBytes(stored.sizeBytes) });
      var liteToggle = $("v3ImportSubtitlePlanLite");
      if (!material.storedLite && liteToggle && liteToggle.checked && plan.lite.available && plan.lite_plan_sha256) {
        stage("lite");
        setSubtitlePlanStatus("studio.import.subtitlePlanWorking");
        var liteJob = material.preparedLiteJob || await window.SubtitleMaterialImport.confirmMediaPlan({
          client: localAsrClient, jobId: pendingAudio.mediaJobId, mode: "lite_transcode",
          planSha256: plan.lite_plan_sha256, rendition: "lite", waitOptions: { onStatus: encodeStatus("lite"), signal: cancelSignal },
        });
        material.preparedLiteJob = liteJob;
        material.storedLite = await window.SubtitleMaterialImport.storePreparedMedia({
          client: localAsrClient, jobId: pendingAudio.mediaJobId, job: liteJob, rendition: "lite",
          onProgress: storeProgress("lite", null), signal: cancelSignal,
        });
        staged("lite");
        setSubtitlePlanStatus("studio.import.subtitlePlanStoredLite",
          { size: window.MediaReadiness.humanBytes(material.storedLite.sizeBytes) });
      } else if (material.storedLite) staged("lite");
      else ladderStep("skip", "lite");
      // Каноническим файлом материала становится подготовленная копия, а не исходный контейнер.
      pendingAudio.mediaReadiness = window.MediaReadiness.acceptPrepared(job);
      pendingAudio.sha256 = job.output_sha256;
      pendingAudio.acquiredOpfsPath = stored.opfsPath;
      pendingAudio.mime = "video/mp4";
      pendingAudio.name = stored.name || pendingAudio.name;
      renderMediaReadiness();
      // Таблица собирается и уезжает в Студию тем же путём, что и обычный импорт: useText()
      // создаёт медиа-пакет и закрывает диалог, поэтому итог сообщаем тостом, а не строкой в нём.
      stage("table");
      var tableRows = await buildSubtitleTable(plan, stored, job);
      if (tableRows) staged("table");
      else ladderFail("table", { code: "SUBTITLE_TABLE_EMPTY" });
      setSubtitlePlanStatus("studio.import.subtitlePlanWorking");
      if (tableRows && window.SubtitleMaterialVocalization && window.LocalTranslit) {
        stage("niqqud");
        // The first batch waits for the model to load; show "0 of N" instead of an empty row.
        ladderStep("update", "niqqud", { done: 0, unit: "count", total: tableRows.filter(function (row) {
          return /[א-ת]/.test(String(row.he || ""));
        }).length });
        var derived = await window.SubtitleMaterialVocalization.enrich(tableRows, {
          client: localAsrClient,
          transliterate: window.LocalTranslit.transliterateWithProfile,
          translitProfile: ($("translitProfileSelect") && $("translitProfileSelect").value) || "learner-latin",
          onProgress: function (done, total) { ladderStep("update", "niqqud", { done: done, total: total, unit: "count" }); },
          signal: cancelSignal,
        });
        tableRows = derived.rows;
        material.tableRows = tableRows;
        material.vocalizationWarnings = derived.warnings;
        staged("niqqud");
        tableRows = await secondOpinion(tableRows);
        material.tableRows = tableRows;
      } else if (tableRows) {
        stage("niqqud");
        throw new Error("LOCAL_VOCALIZATION_UNAVAILABLE");
      }
      if (tableRows) stage("open");
      if (tableRows && await applySubtitleMaterial()) {
        staged("open");
        setLadderView(null);
        // The material now holds the video in this browser; the companion's copies are only
        // temporary (owner decision 2026-09-28), so release them instead of waiting for a sweep.
        if (localAsrClient && typeof localAsrClient.deleteMediaJob === "function" && pendingAudio && pendingAudio.mediaJobId) {
          var releasedJob = pendingAudio.mediaJobId;
          try { await localAsrClient.deleteMediaJob(releasedJob); forgetMediaJob(releasedJob); if (pendingAudio.mediaJobId === releasedJob) pendingAudio.mediaJobId = null; }
          catch (_) {}
        }
        material.applied = true;
        showSubtitleSaveStep();
        try {
          if (typeof window.showToast === "function") {
            var syncStatus = (material.timingAssessment || {}).status;
            var syncKey = material.timingCorrectionApplied ? "subtitleSyncCorrected"
              : syncStatus === "aligned" ? "subtitleSyncAligned"
              : syncStatus === "needs_review" ? "subtitleSyncReview" : "subtitleSyncUnverified";
            window.showToast(tr("studio.import.subtitlePlanTableReady", { rows: tableRows.length }) + " " +
              tr("studio.import." + syncKey) + (material.niqqudCheckNote ? " " + material.niqqudCheckNote : ""),
              syncStatus === "needs_review" ? "warning" : "success");
          }
        } catch (_) {}
      } else {
        if (tableRows) ladderFail("open", { code: "SUBTITLE_TABLE_NOT_APPLIED" });
        setSubtitlePlanStatus("studio.import.subtitlePlanFailed", { code: "SUBTITLE_TABLE_NOT_APPLIED" }, "error");
      }
    } catch (error) {
      if (material.cancelRequested) {
        // A cancelled companion job cannot be prepared again; later steps kept their inputs.
        material.restartRequired = ladderKey === "video" || ladderKey === "lite";
        ladderStep("fail", ladderKey, { code: "MATERIAL_CANCELED",
          message: tr(material.restartRequired ? "studio.import.ladderCancelledRestart" : "studio.import.ladderCancelled"),
          action: material.restartRequired ? "restart" : "retry" });
        return;
      }
      // A companion job that failed while encoding is final; only a new check can continue.
      material.restartRequired = ladderKey === "video" || ladderKey === "lite";
      ladderFail(ladderKey, error, material.restartRequired ? "restart" : "retry");
      if (error && (error.name === "QuotaExceededError" || error.code === "OPFS_QUOTA_LOW")) {
        if(Number.isFinite(error.requiredBytes)&&Number.isFinite(error.availableBytes)){
          setSubtitlePlanStatus("studio.import.storageQuotaWithSizes", {required:window.MediaReadiness.humanBytes(error.requiredBytes),available:window.MediaReadiness.humanBytes(error.availableBytes)}, "error");
        }else setSubtitlePlanStatus("studio.import.subtitlePlanStorageFull", {}, "error");
      } else {
        setSubtitlePlanStatus("studio.import.subtitlePlanFailed",
          { code: (error && error.code) || "SUBTITLE_MATERIAL_FAILED" }, "error");
      }
    } finally {
      material.working = false;
      setBusy(false);
      renderSubtitlePlan();
      renderLadder();
    }
  }

  // Лестница этапов: одна модель на выбранный файл и два места показа. «check» — под строкой
  // файла, пока компаньон принимает и читает его; «build» — в карточке «Материал из субтитров»
  // после «Создать материал», вместе с уже пройденной проверкой. Без модуля всё молча отключено.
  var ladderTicker = null, ladderRenderedAt = 0;
  function ladderApi() { return (typeof window !== "undefined" && window.MaterialProgressLadder) || null; }
  function ladderModel() {
    var L = ladderApi();
    if (!L || !pendingAudio) return null;
    if (!pendingAudio.ladder) pendingAudio.ladder = L.create();
    return pendingAudio.ladder;
  }
  function ladderStep(action, key, arg) {
    var L = ladderApi(), m = ladderModel();
    if (!L || !m) return;
    var now = Date.now(), firstSample = action === "update" && m.steps[key] && !(m.steps[key].done > 0);
    if (action === "begin") L.begin(m, key, now);
    else if (action === "update") L.update(m, key, arg, now);
    else if (action === "finish") L.finish(m, key, now);
    else if (action === "skip") L.skip(m, key);
    else if (action === "fail") L.fail(m, key, arg, now);
    // Upload and store callbacks can fire many times a second; a counter redrawn 4×/s is enough.
    // The first number of a step is drawn at once so a counter never starts as an empty row.
    if (action !== "update" || firstSample || now - ladderRenderedAt >= 250) renderLadder();
  }
  function ladderFail(key, error, action) {
    var L = ladderApi();
    if (!L || !key) return;
    var messageKey = L.failureKey(key, error);
    var message = messageKey === "studio.import.ladderErrStorage" && error &&
        Number.isFinite(error.requiredBytes) && Number.isFinite(error.availableBytes)
      ? tr("studio.import.storageQuotaWithSizes", {
          required: window.MediaReadiness.humanBytes(error.requiredBytes),
          available: window.MediaReadiness.humanBytes(error.availableBytes) })
      : tr(messageKey, { code: (error && (error.code || error.name)) || "UNKNOWN" });
    ladderStep("fail", key, { code: error && error.code, message: message, action: action || "retry" });
  }
  function setLadderView(view) {
    if (!pendingAudio) return;
    pendingAudio.ladderView = view || null;
    renderLadder();
  }
  // Media jobs this browser created. After a reload the page forgets its pending check, and two
  // such checks filled the companion queue for a day (O-030); the list lets Studio release them.
  var OWN_MEDIA_JOBS_KEY = "linguistpro.localAsr.ownMediaJobs";
  function ownMediaJobs() {
    try {
      var list = JSON.parse(window.localStorage.getItem(OWN_MEDIA_JOBS_KEY) || "[]");
      return Array.isArray(list) ? list.filter(function (id) { return typeof id === "string"; }) : [];
    } catch (_) { return []; }
  }
  function saveOwnMediaJobs(list) {
    try { window.localStorage.setItem(OWN_MEDIA_JOBS_KEY, JSON.stringify(list.slice(-20))); } catch (_) {}
  }
  function rememberMediaJob(id) {
    if (!id) return;
    saveOwnMediaJobs(ownMediaJobs().filter(function (x) { return x !== id; }).concat([id]));
  }
  function forgetMediaJob(id) {
    saveOwnMediaJobs(ownMediaJobs().filter(function (x) { return x !== id; }));
  }
  async function releaseOwnWaitingJobs(exceptId) {
    var released = 0;
    var list = ownMediaJobs();
    for (var i = 0; i < list.length; i++) {
      var id = list[i];
      if (id === exceptId) continue;
      try {
        var job = await localAsrClient.getMediaJob(id);
        if (job.state === "WAITING_FOR_DECISION") { await localAsrClient.cancelMediaJob(id); released++; forgetMediaJob(id); }
        else if (["COMPLETE", "FAILED", "CANCELED", "BLOCKED"].indexOf(job.state) >= 0) forgetMediaJob(id);
      } catch (error) {
        if (error && error.status === 404) forgetMediaJob(id);
      }
    }
    return released;
  }

  function retryMaterialBuild() {
    var material = pendingSubtitleMaterial;
    if (material && material.restartRequired) return startMediaPreflight();
    return buildSubtitleMaterial();
  }
  function cancelMaterialBuild() {
    var material = pendingSubtitleMaterial;
    if (!material || !material.working || !material.abort || material.cancelRequested) return;
    material.cancelRequested = true;
    material.abort.abort();
  }
  function cancelMediaCheck() {
    if (mediaJobController) mediaJobController.abort();
  }
  function renderLadder() {
    var L = ladderApi();
    if (!L) return;
    var view = pendingAudio && pendingAudio.ladder ? pendingAudio.ladderView || null : null;
    ["check", "build"].forEach(function (name) {
      var host = $(name === "check" ? "v3ImportLadderCheck" : "v3ImportLadderBuild");
      if (!host) return;
      if (view !== name) { host.hidden = true; return; }
      L.renderInto(host, pendingAudio.ladder, {
        tr: tr, now: Date.now(), view: name,
        humanBytes: window.MediaReadiness && window.MediaReadiness.humanBytes,
        onRetry: name === "check" ? startMediaPreflight : retryMaterialBuild,
        onCancel: name === "check" ? cancelMediaCheck : cancelMaterialBuild,
      });
    });
    ladderRenderedAt = Date.now();
    var status = $("v3ImportSubtitlePlanStatus");
    if (status) status.hidden = view === "build";
    // Elapsed time and the estimate move even when no new sample arrives (a model loading, a probe).
    var ticking = !!(view && L.activeKey(pendingAudio.ladder));
    if (ticking && !ladderTicker && typeof window.setInterval === "function") {
      ladderTicker = window.setInterval(renderLadder, 1000);
    } else if (!ticking && ladderTicker) {
      window.clearInterval(ladderTicker);
      ladderTicker = null;
    }
  }

  function renderAudioMeta() {
    if (!pendingAudio) return;
    var dur = Number(pendingAudio.durationSec || 0), rounded = Math.round(dur);
    var mm = Math.floor(rounded / 60), ss = String(rounded % 60).padStart(2, "0");
    var metaText = (dur ? mm + ":" + ss : tr("studio.import.mediaProbing")) + " · " + (pendingAudio.file.size / (1024 * 1024)).toFixed(1) + "MB";
    if (pendingAudio.isVideo) metaText += " · " + tr("studio.import.videoNote");
    $("v3ImportAudioMeta").textContent = metaText;
  }

  function probeAudioDuration(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var a = new Audio();
      var done = false;
      var to = setTimeout(function () { if (!done) { done = true; URL.revokeObjectURL(url); reject(new Error("AUDIO_BAD_FILE")); } }, 10000);
      a.onloadedmetadata = function () {
        if (done) return; done = true; clearTimeout(to); URL.revokeObjectURL(url);
        (isFinite(a.duration) && a.duration > 0) ? resolve(a.duration) : reject(new Error("AUDIO_BAD_FILE"));
      };
      a.onerror = function () { if (!done) { done = true; clearTimeout(to); URL.revokeObjectURL(url); reject(new Error("AUDIO_BAD_FILE")); } };
      a.src = url;
    });
  }

  // A refused file used to leave only a status line at the bottom of the dialog while the media
  // block looked untouched, so the owner believed the file was attached. The refusal now stands
  // under the media button and names the file.
  function showAudioRejection(fileName, msgKey, params) {
    var box = $("v3ImportAudioReject");
    setStatus(msgKey, params);
    if (!box) return;
    if (!msgKey) { box.textContent = ""; box.hidden = true; return; }
    box.textContent = tr("studio.import.audioRejected", { name: fileName || "", reason: tr(msgKey, params || null) });
    box.hidden = false;
  }

  async function acceptAudioFile(file, sourceHandle) {
    if (!file) return;
    var isVideo = window.MediaReadiness.isVideo(file);
    if (file.size > window.MediaReadiness.sizeLimitFor(file)) {
      showAudioRejection(file.name, isVideo ? "studio.import.errVideoTooLarge" : "studio.import.errAudioTooLarge",
        { limit: window.MediaReadiness.humanBytes(window.MediaReadiness.sizeLimitFor(file)) });
      return;
    }
    // Replacing a preflight must release its queue slot. Keep its files; cancellation is not deletion.
    if (pendingAudio && pendingAudio.mediaJobId && localAsrClient &&
        pendingAudio.mediaReadiness && pendingAudio.mediaReadiness.state === "WAITING_FOR_DECISION") {
      try {
        var previousJob = await localAsrClient.getMediaJob(pendingAudio.mediaJobId);
        if (previousJob.state === "WAITING_FOR_DECISION") await localAsrClient.cancelMediaJob(previousJob.job_id);
      } catch (error) {
        if (!error || error.status !== 404) { showAudioRejection(file.name, "studio.import.mediaPreflightFailed"); return; }
      }
    }
    $("v3ImportAudioInfo").hidden = true;
    pendingAudio = null;
    if (!isVideo && selectedAudioProvider() !== "local") {
      var key = asrKey(window);
      if (!key) { showAudioRejection(file.name, "studio.import.errNoKey"); return; }
    } else if (!isVideo && !window.LocalAsrClient.getPairingToken()) {
      showAudioRejection(file.name, "studio.import.localAsrPairingRequired"); return;
    }
    var dur = null;
    if (!isVideo) {
      try { dur = await probeAudioDuration(file); }
      catch (_) { showAudioRejection(file.name, "studio.import.errAudioBadFile"); return; }
      if (dur > MAX_AUDIO_SEC + 1) { showAudioRejection(file.name, "studio.import.errAudioTooLong"); return; }
    }
    var mime = file.type || (isVideo ? "video/mp4" : "audio/mpeg");
    pendingAudio = { file: file, originalFile: file, sourceHandle: sourceHandle || null, buf: null, sha256: null, mime: mime, durationSec: dur, name: file.name, parsed: null, validation: null, isVideo: isVideo,
                     mediaReadiness: window.MediaReadiness.initialForFile(file), mediaJobId: null, windowResults: null,
                     windowMetaResults: null, // провенанс готовых окон для резюма (ревью S12.5)
                     asrTransport: null, sliceLog: null }; // S12.5: транспорт + чанк-лог заполняет transcribeAudio
    renderAudioMeta();
    updateAudioActionLabel();
    $("v3ImportAudioInfo").hidden = false;
    wordsResume = null;
    refreshLocalAsrControls();
    refreshWordsResume().catch(function () {});
    renderMediaReadiness();
    showAudioRejection(null, null);
    // The actual selected File is now the authority; the external-service return hint has done
    // its job. Picker cancellation and rejected files return earlier and keep the hint.
    // Ф1.2b: the remembered video becomes the recording's link (before, it was dropped here).
    var downrIntent = readDownrIntent(window.localStorage, Date.now());
    setAudioYtField(downrIntent ? "https://www.youtube.com/watch?v=" + downrIntent.video_id : "", false);
    discardDownrIntent(window.localStorage);
    downrHandoffStarted = false;
    if (isVideo) {
      var policy = window.MediaReadiness.deviceAsrPolicy(navigator.userAgent, localAsrExperimental());
      if (!policy.mobile) await startMediaPreflight();
    }
  }

  async function onAudioChosen(ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    return acceptAudioFile(file, null);
  }

  async function chooseAudioFile() {
    var selectedHandle = null;
    if (typeof window.showOpenFilePicker === "function") {
      try {
        var handles = await window.showOpenFilePicker({ id: "linguistpro-studio-media", multiple: false, startIn: "videos" });
        var handle = handles && handles[0];
        if (handle && typeof handle.getFile === "function") selectedHandle = handle;
        else return;
      } catch (error) {
        if (error && error.name === "AbortError") return;
      }
    }
    // A processing error must not open a second picker and enqueue the same file again.
    if (selectedHandle) return acceptAudioFile(await selectedHandle.getFile(), selectedHandle);
    var input = $("v3ImportAudio");
    if (input) input.click();
  }

  // S12.5 T4: спрашиваем сервер о его версии ПЕРЕД дорогой операцией. Сеть/формат подвели —
  // молчим и работаем (fail-open, обоснование у isStaleTab).
  async function pageIsStale() {
    try {
      var res = await fetch("/api/client-config", { cache: "no-store" });
      if (!res.ok) return false;
      var j = await res.json();
      return isStaleTab(window.APP_VERSION, j && j.version);
    } catch (_) { return false; }
  }

  function localJobStatus(job) {
    var state = job && job.state;
    var progress = job && job.chunks_total
      ? (job.chunks_completed || 0) + "/" + job.chunks_total : "";
    var key = {
      QUEUED: "studio.import.localAsrQueued",
      PREFLIGHT: "studio.import.localAsrPreflight",
      WAITING_FOR_GPU: "studio.import.localAsrWaitingGpu",
      SLICING: "studio.import.localAsrSlicing",
      TRANSCRIBING: "studio.import.localAsrTranscribing",
      VALIDATING: "studio.import.localAsrValidating",
      COOLING: "studio.import.localAsrCooling",
      CANCEL_REQUESTED: "studio.import.localAsrCanceling",
    }[state];
    if (key) setStatus(key, progress);
  }

  function chooseLocalAudioStream(choices) {
    var rows = (choices || []).map(function (item) {
      return item.index + " — " + (item.codec_name || "audio") + (item.default ? " *" : "");
    });
    var raw = window.prompt(tr("studio.import.localAsrChooseStream") + "\n" + rows.join("\n"),
                            choices && choices[0] ? String(choices[0].index) : "");
    if (raw === null || !/^\d+$/.test(raw.trim())) return null;
    return Number(raw);
  }

  function localRetryPlan(normalized) {
    var gates = normalized && normalized.gates;
    if (!gates || gates.s12_5.verdict !== "PASS") return null;
    var reason = gates.s12_6.verdict === "FAIL" ? "s12_6"
               : (gates.s12_7.verdict === "FAIL" ? "s12_7" : null);
    if (!reason) return null;
    var indexes = new Set(), evidence = gates[reason].evidence || {};
    if (reason === "s12_6") {
      (evidence.replay || []).forEach(function (item) { if (item.rejected) indexes.add(item.windowIdx); });
      (evidence.significant_zero_text_chunks || []).forEach(function (idx) { indexes.add(idx); });
      (evidence.coverage_gaps || []).forEach(function (gap) {
        (pendingAudio.asrWindows || []).forEach(function (win, idx) {
          if (gap.fromSec < win.endSec && gap.toSec > win.startSec) indexes.add(idx);
        });
      });
    } else {
      (evidence.clock_compressed_ranges || []).forEach(function (item) { indexes.add(item.windowIdx); });
    }
    if (!indexes.size) (pendingAudio.asrWindows || []).forEach(function (_, idx) { indexes.add(idx); });
    return { reason: reason, chunkIndexes: Array.from(indexes).slice(0, 12) };
  }

  function localGateScore(normalized, reason) {
    var gate = normalized.gates[reason], rank = { FAIL: 0, NOT_APPLICABLE: 1, PASS: 2 }[gate.verdict] || 0;
    var evidence = gate.evidence || {}, penalty = 0;
    if (reason === "s12_6") {
      penalty += (evidence.coverage_gaps || []).length;
      penalty += (evidence.significant_zero_text_chunks || []).length;
      penalty += (evidence.replay || []).filter(function (item) { return item.rejected; }).length;
    } else {
      penalty += (evidence.clock_compressed_ranges || []).length;
      penalty += (gate.reasons || []).length;
    }
    return rank * 1000 - penalty;
  }

  function localWordCount(normalized) {
    return (normalized.segments || []).reduce(function (total, segment) {
      return total + window.AsrTranscript.stitchNormalizeWords(segment.text).length;
    }, 0);
  }

  function acceptLocalCompletion(completed) {
    var normalized = completed.transcript;
    pendingAudio.localJobId = completed.job.job_id;
    pendingAudio.localResult = normalized;
    pendingAudio.asrWindows = completed.raw.chunks.map(function (chunk) {
      return { startSec: chunk.manifest.start_sec, endSec: chunk.manifest.end_sec };
    });
    var del = $("v3ImportLocalAsrDelete");
    if (del) del.hidden = false;
    var retry = $("v3ImportLocalAsrRetry");
    if (retry) retry.hidden = !localRetryPlan(normalized);
    if (normalized.gates.s12_5.verdict !== "PASS") {
      pendingAudio.localFallbackReason = "S12_5_FAIL";
      setStatus("studio.import.localAsrIntegrityFail");
      return false;
    }
    var parsed = { language: "he", segments: normalized.segments, warnings: normalized.warnings.slice() };
    if (normalized.gates.s12_6.verdict === "FAIL") parsed.warnings.push("ASR_COVERAGE_GAP");
    if (normalized.gates.s12_6.verdict === "NOT_APPLICABLE") parsed.warnings.push("ASR_COMPLETENESS_UNKNOWN");
    if (normalized.gates.s12_7.verdict === "FAIL") parsed.warnings.push("ASR_CLOCK_COMPRESSED");
    pendingAudio.asrMethod = "local-faster-whisper";
    pendingAudio.asrWords = normalized.gates.s12_7.verdict === "PASS" && normalized.words?.length ? normalized.words : null;
    pendingAudio.asrModel = normalized.model.model_id;
    pendingAudio.asrMode = normalized.model.mode || "fast";
    pendingAudio.asrTransport = "physical-pcm-windows";
    pendingAudio.asrSeams = normalized.seams || [];
    pendingAudio.coverageGaps = normalized.gates.s12_6.evidence.coverage_gaps || [];
    pendingAudio.healedGaps = [];
    pendingAudio.rejectedRanges = normalized.gates.s12_6.evidence.replay
      .filter(function (item) { return item.rejected; })
      .map(function (item) { return pendingAudio.asrWindows[item.windowIdx]; });
    pendingAudio.unreliableMarkRanges = normalized.gates.s12_6.evidence.unreliable_mark_ranges || [];
    pendingAudio.speechDensity = normalized.gates.s12_6.evidence.density || null;
    pendingAudio.clockCompressedRanges = normalized.blindRanges || [];
    pendingAudio.asrSummary = normalized.summary;
    pendingAudio.parsed = parsed;
    pendingAudio.validation = window.AsrTranscript.validateSegments(parsed.segments, pendingAudio.durationSec);
    if (normalized.gates.s12_7.verdict !== "PASS") {
      pendingAudio.validation.timingOk = false;
      pendingAudio.validation.dropReason = "LOCAL_S12_7_FAIL";
    }
    if (!parsed.segments.length) { setStatus("studio.import.errNoSpeech"); return false; }
    showPreview({
      kind: "audio", source: pendingAudio.name, method: "local-faster-whisper",
      model: pendingAudio.asrModel,
      warnings: parsed.warnings.concat(pendingAudio.validation.timingOk ? [] : ["ASR_TIMING_INVALID"]),
      summary: pendingAudio.asrSummary,
      text: pendingAudio.validation.segments.map(function (segment) { return segment.text; }).join("\n"),
    });
    return true;
  }

  async function lockCanonicalMediaIdentity(preferStreaming) {
    if (!pendingAudio) return false;
    if (preparedCopyPending()) {
      setStatus("studio.import.mediaSaveRequired");
      return false;
    }
    if (pendingAudio.isVideo && !window.MediaReadiness.canStartAsr(pendingAudio.mediaReadiness)) {
      setStatus("studio.import.mediaBlocksAsr");
      return false;
    }
    // RMA-2: these bytes were hashed incrementally while streaming into this exact
    // content-addressed OPFS file and matched the worker SHA before promotion. Reading a
    // 100–300 MiB file into one ArrayBuffer here would undo the mobile-safe handoff.
    if (pendingAudio.acquiredOpfsPath && pendingAudio.remoteAcquisition && pendingAudio.sha256) {
      var exists = await window.MediaStore.mediaExists(pendingAudio.acquiredOpfsPath);
      var expectedRemoteSha = pendingAudio.mediaReadiness && pendingAudio.mediaReadiness.canonical_sha256;
      if (exists && pendingAudio.sha256 === expectedRemoteSha) { pendingAudio.buf = null; return true; }
      pendingAudio.mediaReadiness = { outcome: "BLOCKED", reason: "acquired_opfs_identity_mismatch", next_action: "repeat-remote-acquisition" };
      renderMediaReadiness(); setStatus("studio.import.mediaShaMismatch"); return false;
    }
    // The MP3 frame slicer uses an ArrayBuffer; blob-window formats need only a streaming hash.
    var streaming = pendingAudio.isVideo || preferStreaming;
    var buf = streaming ? null : await pendingAudio.file.arrayBuffer();
    var actualSha = streaming
      ? await window.MediaStore.sha256File(pendingAudio.file, { chunkBytes: 2 * 1024 * 1024 })
      : await window.MediaStore.sha256Hex(buf);
    var expectedSha = pendingAudio.mediaReadiness && pendingAudio.mediaReadiness.canonical_sha256;
    if (pendingAudio.isVideo && expectedSha && actualSha !== expectedSha) {
      pendingAudio.mediaReadiness = { outcome: "BLOCKED", reason: "canonical_sha_mismatch", next_action: "repeat-media-preflight" };
      pendingAudio.buf = null;
      pendingAudio.sha256 = null;
      renderMediaReadiness();
      setStatus("studio.import.mediaShaMismatch");
      return false;
    }
    pendingAudio.buf = buf;
    pendingAudio.sha256 = actualSha;
    return true;
  }

  async function transcribeAudioLocal() {
    if (!pendingAudio) return;
    if (preparedCopyPending()) { setStatus("studio.import.mediaSaveRequired"); return; }
    if (pendingAudio.isVideo && !window.MediaReadiness.canStartAsr(pendingAudio.mediaReadiness)) { setStatus("studio.import.mediaBlocksAsr"); return; }
    if (!window.LocalAsrClient.getPairingToken()) { setStatus("studio.import.localAsrPairingRequired"); return; }
    if (await pageIsStale()) { setStatus("studio.import.errStaleTab"); return; }
    setBusy(true);
    pendingAudio.localAttempted = true;
    localAsrRunController = new AbortController();
    try {
      if (!await lockCanonicalMediaIdentity()) return;
      localAsrClient = localAsrClient || new window.LocalAsrClient.Client();
      var completed = await localAsrClient.run(pendingAudio.file, {
        codeVersion: window.APP_VERSION || null,
        signal: localAsrRunController.signal,
        onStatus: localJobStatus,
        chooseAudioStream: chooseLocalAudioStream,
      });
      acceptLocalCompletion(completed);
    } catch (error) {
      var failure = localAsrFailure(error);
      pendingAudio.localFallbackReason = failure.reason;
      if (error && error.code === "LOCAL_ASR_CANCELED") setStatus("studio.import.localAsrCanceled");
      else if (error && error.code === "LOCAL_ASR_AUDIO_STREAM_REQUIRED") setStatus("studio.import.localAsrStreamRequired");
      else setStatus(failure.key, failure.detail);
    } finally {
      localAsrRunController = null;
      setBusy(false);
    }
  }

  function cancelLocalAsr() {
    if (localAsrRunController) localAsrRunController.abort();
  }

  async function retryLocalAsr() {
    if (!pendingAudio || !pendingAudio.localJobId || !pendingAudio.localResult || !localAsrClient) return;
    var plan = localRetryPlan(pendingAudio.localResult);
    if (!plan || !plan.chunkIndexes.length) return;
    var previous = pendingAudio.localResult;
    setBusy(true);
    localAsrRunController = new AbortController();
    try {
      var queued = await localAsrClient.retryChunks(
        pendingAudio.localJobId, plan.chunkIndexes, plan.reason
      );
      var completed = await localAsrClient.waitForJob(pendingAudio.localJobId, {
        codeVersion: window.APP_VERSION || null,
        signal: localAsrRunController.signal,
        onStatus: localJobStatus,
        chooseAudioStream: chooseLocalAudioStream,
      }, queued);
      var textRatio = localWordCount(previous) > 0
        ? localWordCount(completed.transcript) / localWordCount(previous) : 1;
      var improved = localGateScore(completed.transcript, plan.reason) > localGateScore(previous, plan.reason);
      if (!improved || textRatio < 0.85) {
        var retryButton = $("v3ImportLocalAsrRetry");
        if (retryButton) retryButton.hidden = true;
        setStatus("studio.import.localAsrRetryNotImproved");
        return;
      }
      acceptLocalCompletion(completed);
      setStatus("studio.import.localAsrRetryAccepted");
    } catch (error) {
      setStatus(error && error.code === "LOCAL_ASR_CANCELED"
        ? "studio.import.localAsrCanceled" : "studio.import.localAsrRetryFailed");
    } finally {
      localAsrRunController = null;
      setBusy(false);
    }
  }

  async function deleteLocalAsrJob() {
    if (!pendingAudio || !pendingAudio.localJobId || !localAsrClient) return;
    try {
      await localAsrClient.deleteJob(pendingAudio.localJobId);
      pendingAudio.localJobId = null;
      var button = $("v3ImportLocalAsrDelete");
      if (button) button.hidden = true;
      var retryButton = $("v3ImportLocalAsrRetry");
      if (retryButton) retryButton.hidden = true;
      setStatus("studio.import.localAsrDeleted");
    } catch (_) { setStatus("studio.import.localAsrDeleteFailed"); }
  }

  // Paid recognition of a video hears only its speech track (owner decision 2026-09-28): with a
  // paired companion that still holds the checked source, the track is extracted as small mono
  // MP3 and sent per window; frames cost about 2.6x the audio and told the model nothing.
  function speechFromCompanion() {
    return !!(pendingAudio && pendingAudio.isVideo && pendingAudio.mediaJobId && localAsrClient &&
      typeof localAsrClient.mediaSpeechAudio === "function");
  }
  function cloudAsrSendsVideo() {
    return !!(pendingAudio && pendingAudio.isVideo) && !speechFromCompanion();
  }

  async function transcribeAudio() {
    if (!pendingAudio) return;
    if (preparedCopyPending()) { setStatus("studio.import.mediaSaveRequired"); return; }
    if (pendingAudio.isVideo && !window.MediaReadiness.canStartAsr(pendingAudio.mediaReadiness)) { setStatus("studio.import.mediaBlocksAsr"); return; }
    pendingAudio.asrWords = null; // слова — только от прогона «по словам», не от прежнего
    if (selectedAudioProvider() === "local") return transcribeAudioLocal();
    // Paid recognition sends this very file; above the provider's per-file limit the upload would
    // fail after the wait, and a bigger file is exactly the one the local paths exist for.
    if (cloudAsrSendsVideo() && !window.MediaReadiness.cloudAsrAllows(pendingAudio.file)) {
      setStatus("studio.import.errCloudAsrTooLarge", { limit: window.MediaReadiness.humanBytes(window.MediaReadiness.CLOUD_ASR_MAX_BYTES) });
      return;
    }
    if (selectedAudioProvider() === "gemini-words") return transcribeAudioWords();
    pendingAudio.asrMethod = "gemini-asr";
    pendingAudio.asrModel = window.AsrTranscript.ASR_MODEL;
    var key = asrKey(window);
    if (!key) { setStatus("studio.import.errNoKey"); return; }
    // Транскрипция длинного файла — десятки минут и реальные деньги владельца (R16); прогон
    // СТАРЫМ кодом стоит ровно столько же, а результат приходится выбрасывать. Проверка стоит
    // один дешёвый GET и делается ДО загрузки байтов.
    if (await pageIsStale()) { setStatus("studio.import.errStaleTab"); return; }
    setBusy(true);
    try {
      setStatus("studio.import.audioUploading");
      if (!await lockCanonicalMediaIdentity()) return;
      var A2 = window.AsrTranscript;
      var wins = A2.asrWindows(pendingAudio.durationSec);
      // S12.5 транспорт-развилка (диагноз DIAGNOSIS_S12_LIVE_DEFECT_2026_07_29: модель на глубоких
      // офсетах одного длинного fileUri возвращает чужой контент с подделанными in-range метками —
      // все метко-ключёванные гейты слепы). Лечение by construction: mp3 с >1 окном режется по
      // фрейм-границам (Mp3Slice), КАЖДЫЙ вызов транскрипции получает ОТДЕЛЬНО вырезанный кусок
      // звука + plain ASR_PROMPT (без range) — модель физически не видит чужой звук, абсолютное
      // время = чанк-относительная метка + наш офсет из фрейм-карты (см. oneCall в runWindowedAsr).
      // Фолбэк ranged-file (видео, не-mp3, не-sliceable mp3, single-window) поведенчески НЕ
      // меняется — его пинуют существующие тесты.
      var sliceCtx = null;
      var speechBlob = null;
      pendingAudio.asrAudioSource = pendingAudio.isVideo ? "video-file" : "audio-file";
      if (speechFromCompanion()) {
        setStatus("studio.import.audioExtracting");
        var speech;
        try {
          speech = await localAsrClient.mediaSpeechAudio(pendingAudio.mediaJobId);
        } catch (speechError) {
          // Never fall back to paying for the frames: say what to do instead.
          var gone = speechError && (speechError.status === 409 || /media job not found/i.test(String(speechError.message || "")));
          setStatus(gone ? "studio.import.audioSpeechSourceGone"
            : speechError && speechError.status === 404 ? "studio.import.audioSpeechNeedsUpdate"
            : "studio.import.audioSpeechFailed");
          return;
        }
        speechBlob = new Blob([speech.bytes], { type: "audio/mpeg" });
        pendingAudio.asrAudioSource = "companion-speech-mp3";
        pendingAudio.asrSpeechSha256 = speech.sha256;
        var speechMap = window.Mp3Slice ? window.Mp3Slice.buildFrameMap(speech.bytes) : null;
        if (wins.length > 1 && speechMap && window.Mp3Slice.isSliceable(speechMap, pendingAudio.durationSec)) {
          sliceCtx = { u8: speech.bytes, map: speechMap };
        }
        setStatus("studio.import.audioUploading");
      } else if (!pendingAudio.isVideo && wins.length > 1 && window.Mp3Slice &&
          (/^audio\/(mpeg|mp3)$/i.test(pendingAudio.mime) || /\.mp3$/i.test(pendingAudio.name || ""))) {
        var u8 = new Uint8Array(pendingAudio.buf);
        var map = window.Mp3Slice.buildFrameMap(u8);
        // не-sliceable (битый/экзотический mp3: мало фреймов или карта расходится с пробой
        // длительности >5%) → честный фолбэк на ranged-file, а не тихо кривые офсеты чанков (R11)
        if (window.Mp3Slice.isSliceable(map, pendingAudio.durationSec)) sliceCtx = { u8: u8, map: map };
      }
      var transcribeFn;
      if (sliceCtx) {
        pendingAudio.asrTransport = "sliced-mp3";
        // Резюм докладывает в ТОТ ЖЕ лог: готовые окна не перевызываются, их записи уже есть;
        // свежий выбор файла пересоздаёт pendingAudio → лог начинается заново.
        pendingAudio.sliceLog = pendingAudio.sliceLog || [];
        // a===null здесь не бывает: slice-транспорт включается ТОЛЬКО при >1 окна, а null-диапазон
        // шлёт лишь single-window путь. Полный ASR_PROMPT прилетает дефолтом GF.transcribeAudio
        // (promptText не передаём) — range-промта в этом транспорте нет вообще.
        transcribeFn = async function (a, b) {
          var from = window.Mp3Slice.byteForTime(sliceCtx.map, a);
          // Хвостовой чанк — до КОНЦА буфера: probe-длительность и фрейм-карта расходятся до
          // секунды, байты за последним offset-марком не должны потеряться.
          var to = (b >= sliceCtx.map.totalSec - 1)
            ? { byte: sliceCtx.u8.length, t: sliceCtx.map.totalSec }
            : window.Mp3Slice.byteForTime(sliceCtx.map, b);
          var blob = new Blob([sliceCtx.u8.subarray(from.byte, to.byte)], { type: "audio/mpeg" });
          var t0 = Date.now();
          var upc = await window.GeminiFiles.uploadFile(key, blob, "audio/mpeg");
          if (upc.state !== "ACTIVE") {
            await window.GeminiFiles.waitActive(key, upc.name,
              { timeoutMs: 60000 + Math.ceil(blob.size / 1048576) * 1000 });
          }
          var t1 = Date.now();
          var raw = await window.GeminiFiles.transcribeAudio(key, upc.fileUri, "audio/mpeg");
          pendingAudio.sliceLog.push({ a: a, b: b, byteFrom: from.byte, byteTo: to.byte,
            offsetSec: from.t, upMs: t1 - t0, asrMs: Date.now() - t1 }); // R9 провенанс чанка
          return { raw: raw, offsetSec: from.t }; // offsetSec — наш, из фрейм-карты; oneCall сдвинет
        };
      } else {
        pendingAudio.asrTransport = "ranged-file";
        pendingAudio.sliceLog = null;
        var rangedBody = speechBlob || pendingAudio.file;
        var rangedMime = speechBlob ? "audio/mpeg" : pendingAudio.mime;
        var up = await window.GeminiFiles.uploadFile(key, rangedBody, rangedMime);
        setStatus("studio.import.audioProcessing");
        if (up.state !== "ACTIVE") {
          await window.GeminiFiles.waitActive(key, up.name, { timeoutMs: 60000 + Math.ceil(rangedBody.size / 1048576) * 1000 });
        }
        transcribeFn = function (a, b) {
          return window.GeminiFiles.transcribeAudio(key, up.fileUri, rangedMime,
            a === null ? undefined : { promptText: A2.ASR_RANGE_PROMPT(a, b) });
        };
      }
      setStatus("studio.import.audioTranscribing");
      var resumeFrom = (pendingAudio.windowResults && pendingAudio.windowResults.length) || 0;
      var result;
      try {
        result = await window.StudioImport.runWindowedAsr({
          durationSec: pendingAudio.durationSec,
          startWindow: resumeFrom,
          priorWindows: pendingAudio.windowResults || [],
          priorWindowsMeta: pendingAudio.windowMetaResults || null, // R9: брак/пропуски прошлого захода
          transcribe: transcribeFn,
          parse: A2.parseAsrResponse,
          onProgress: function (k, m) {
            if (m > 1) setStatus("studio.import.audioWindowProgress", k + "/" + m);
          },
        });
      } catch (e2) {
        if (e2.windowSegments) { // резюм со след. клика — сегменты И их провенанс (ревью S12.5)
          pendingAudio.windowResults = e2.windowSegments;
          pendingAudio.windowMetaResults = e2.windowsMeta || null;
        }
        throw e2;
      }
      pendingAudio.windowResults = null; // успех — резюм-состояние отработано
      pendingAudio.windowMetaResults = null;
      var parsed = { language: result.language, segments: result.segments, warnings: result.warnings };
      pendingAudio.asrWindows = result.windows;
      pendingAudio.asrSeams = result.seams || []; // S12.4 R9: провенанс швов (якорь/фолбэк)
      pendingAudio.coverageGaps = result.coverageGaps;
      pendingAudio.healedGaps = result.healedGaps;
      pendingAudio.rejectedRanges = result.rejectedRanges || []; // S12.5 R9: брак анти-реплей гейта
      // S12.6 R9: диапазоны со сжатыми метками (текст на месте, тайминг недостоверен) + замер
      // плотности, по которому это решено — чтобы следующая живая приёмка судила по числам.
      pendingAudio.unreliableMarkRanges = result.unreliableMarkRanges || [];
      pendingAudio.speechDensity = result.speechDensity || null;
      // S12.7: чанки, чьи часы остались сжатыми после починки — караоке там будет выключено.
      pendingAudio.clockCompressedRanges = result.clockCompressedRanges || [];
      // S12.5 T4 (R11): сводка считается ЗДЕСЬ, из структурных записей прогона, и дальше живёт
      // одним объектом на три роли — показ в превью, гейт подтверждения в useText, паспорт.
      // Одна цифра во всех трёх местах по построению: разойтись им нечем.
      pendingAudio.asrSummary = A2.summarizeAsrRun({
        durationSec: pendingAudio.durationSec, windows: result.windows,
        coverageGaps: result.coverageGaps, healedGaps: result.healedGaps,
        rejectedRanges: result.rejectedRanges, warnings: result.warnings,
        unreliableMarkRanges: result.unreliableMarkRanges, // S12.6: отдельный факт, не потеря
        clockCompressedRanges: result.clockCompressedRanges, // S12.7: караоке там выключено
      });
      if (!parsed.segments.length || parsed.warnings.includes("NO_SPEECH")) { setStatus("studio.import.errNoSpeech"); return; }
      pendingAudio.parsed = parsed;
      pendingAudio.validation = window.AsrTranscript.validateSegments(parsed.segments, pendingAudio.durationSec);
      showPreview({
        kind: "audio", source: pendingAudio.name, method: "gemini-asr",
        model: window.AsrTranscript.ASR_MODEL,
        warnings: parsed.warnings.concat(pendingAudio.validation.timingOk ? [] : ["ASR_TIMING_INVALID"]),
        summary: pendingAudio.asrSummary, // T4: превью рисует ЕЁ, useText гейтит по НЕЙ
        text: pendingAudio.validation.segments.map(function (s) { return s.text; }).join("\n"),
      });
    } catch (e) {
      var code = e && e.code;
      if (!code && e && (e.status != null)) code = window.GeminiError.classifyGeminiError(e).error_code;
      setStatus(errKey(code || "UPLOAD_FAILED"));
    } finally { setBusy(false); }
  }

  // ── S12.5 T4: ЧЕСТНАЯ СВОДКА ПРОГОНА В ПРЕВЬЮ ────────────────────────────────────────────────
  // Владелец видит, СКОЛЬКО записи попало в транскрипт, ДО того как нажмёт «→ В поле ввода».
  // Вся арифметика — в AsrTranscript.summarizeAsrRun (pure, юниты); здесь только форматирование:
  // второй источник чисел означал бы, что превью и паспорт могут разойтись.
  var SUMMARY_GAPS_SHOWN = 6; // на 380px длинный список диапазонов превращает блок в стену текста

  // Диапазон времени в RTL-абзаце БЕЗ bidi-изоляции показывается ивритскому читателю задом
  // наперёд: «33:00–1:00:00» рисуется как «1:00:00–33:00» (алгоритм bidi переставляет два
  // LTR-числа по направлению абзаца, тире между ними нейтрально). Проверено скриншотом he-локали
  // на 380px. Сводка, которая врёт о том, ГДЕ дыра, — тот же класс дефекта, что она чинит.
  // U+2066/U+2069 (LRI/PDI) держат диапазон LTR в любом контексте и невидимы в ru/en.
  // ── Ф1.1: Gemini Transcribe по словам — окна с докачкой и длинные повторы ───────────────────
  var wordsRecognition = null;   // AbortController текущего прогона («Остановить»)
  var wordsResume = null;        // кеш окон этого файла (по имени и длине) — для кнопки
  var wordsCountdown = null;
  var WORDS_REASONS = { AUDIO_NOT_INGESTED: 1, NO_SPEECH: 1, KEY: 1, QUOTA: 1, QUOTA_DAY: 1, BILLING: 1, OVERLOADED: 1, FORMAT: 1, TRUNCATED: 1, ABORTED: 1 };

  function wordsResumeStore() {
    try { return window.TranscribeResumeStore && window.indexedDB ? window.TranscribeResumeStore.createStore(window.TranscribeResumeStore.idbBackend()) : null; }
    catch (_) { return null; }
  }
  async function refreshWordsResume() {
    wordsResume = null;
    var store = wordsResumeStore();
    if (store && pendingAudio) {
      var name = pendingAudio.name, dur = pendingAudio.durationSec;
      var list = await store.list().catch(function () { return []; });
      wordsResume = list.filter(function (e) { return window.TranscribeResumeStore.matchesFile(e, name, dur); })
        .sort(function (a, b) { return b.updatedAt - a.updatedAt; })[0] || null;
    }
    if (pendingAudio) updateAudioActionLabel();
  }
  function stopWordsCountdown() { if (wordsCountdown) clearInterval(wordsCountdown); wordsCountdown = null; }
  function showWordsStop(visible) { var b = $("v3ImportAsrStop"); if (b) b.hidden = !visible; }
  function stopRecognition() { if (wordsRecognition) wordsRecognition.abort(); }

  async function transcribeAudioWords() {
    var TC = window.TranscribeClient, RS = window.TranscribeResumeStore;
    var key = asrKey(window);
    if (!key) { setStatus("studio.import.errNoKey"); return; }
    if (await pageIsStale()) { setStatus("studio.import.errStaleTab"); return; }
    if (window.TranscribeNotice) window.TranscribeNotice.ensureNoticeShown({ t: tr });
    pendingAudio.asrMethod = "gemini-transcribe";
    pendingAudio.asrModel = TC.MODEL;
    var ctrl = new AbortController();
    wordsRecognition = ctrl;
    setBusy(true);
    showWordsStop(true);
    try {
      setStatus("studio.import.audioUploading");
      var pickedMp3 = /^audio\/(mpeg|mp3)$/i.test(pendingAudio.mime || "") || /\.mp3$/i.test(pendingAudio.name || "");
      if (!await lockCanonicalMediaIdentity(!pickedMp3)) return;
      pendingAudio.streamingMediaHash = !pickedMp3;
      var blob, mime, bytes = null;
      pendingAudio.asrAudioSource = pendingAudio.isVideo ? "video-file" : "audio-file";
      if (speechFromCompanion()) {
        setStatus("studio.import.audioExtracting");
        var speech;
        try { speech = await localAsrClient.mediaSpeechAudio(pendingAudio.mediaJobId); }
        catch (speechError) {
          var gone = speechError && (speechError.status === 409 || /media job not found/i.test(String(speechError.message || "")));
          setStatus(gone ? "studio.import.audioSpeechSourceGone"
            : speechError && speechError.status === 404 ? "studio.import.audioSpeechNeedsUpdate"
            : "studio.import.audioSpeechFailed");
          return;
        }
        bytes = speech.bytes; mime = "audio/mpeg"; blob = new Blob([bytes], { type: mime });
        pendingAudio.asrAudioSource = "companion-speech-mp3";
        pendingAudio.asrSpeechSha256 = speech.sha256;
      } else {
        blob = pendingAudio.file;
        mime = pendingAudio.mime || "audio/mpeg";
        if (/^audio\/(mpeg|mp3)$/i.test(mime) || /\.mp3$/i.test(pendingAudio.name || "")) {
          mime = "audio/mpeg";
          bytes = pendingAudio.buf ? new Uint8Array(pendingAudio.buf) : new Uint8Array(await blob.arrayBuffer());
        }
      }
      var planned = await TC.prepareWindowPlan({}, { blob: blob, bytes: bytes, durationSec: pendingAudio.durationSec, mimeType: mime, fileName: pendingAudio.name });
      var store = wordsResumeStore();
      function checkpointMeta(ticket) {
        return { engine: TC.MODEL + (ticket.checkpointVersion ? "@" + ticket.checkpointVersion : ""),
          sha256: pendingAudio.asrSpeechSha256 || pendingAudio.sha256, durationSec: pendingAudio.durationSec,
          plan: ticket.plan, name: pendingAudio.name || "" };
      }
      var meta = checkpointMeta(planned);
      var rkey = store && meta.sha256 ? RS.resumeKey(meta) : null;
      var prior = rkey ? await store.get(rkey).catch(function () { return null; }) : null;
      // A completed legacy whole-file result is still reusable; never pay to recognize it again.
      if (rkey && !prior && planned.legacy) {
        var legacyMeta = checkpointMeta(planned.legacy), legacyKey = RS.resumeKey(legacyMeta);
        var old = await store.get(legacyKey).catch(function () { return null; });
        if (old && old.done === 1 && old.windowCount === 1) {
          planned = planned.legacy; meta = legacyMeta; rkey = legacyKey; prior = old;
        }
      }
      var plan = planned.plan;
      if (planned.fallbackReason && !(prior && prior.done === plan.length)) toast("studio.import.wordsSingleUpload", "warning");
      var runDone = prior ? prior.done || 0 : 0;
      var checkpointWarned = false;
      function warnCheckpoint() {
        if (checkpointWarned) return;
        checkpointWarned = true;
        toast("studio.import.wordsCheckpointUnavailable", "warning");
      }
      if (!rkey) warnCheckpoint();
      function markCheckpoint() {
        asrRunMark({ name: pendingAudio.name || "", durationSec: pendingAudio.durationSec, n: plan.length, k: runDone });
      }
      markCheckpoint();
      setStatus("studio.import.audioTranscribing");
      var result = await TC.transcribeFile({
        apiKey: key, fetch: window.fetch.bind(window),
        onRetryWait: function (wait) {
          stopWordsCountdown();
          var started = Date.now();
          var tick = function () { setStatus("studio.import.wordsRetryWait", retryWaitParams(wait, started, Date.now())); };
          tick(); wordsCountdown = setInterval(tick, 1000);
        },
      }, {
        blob: blob, mimeType: mime, durationSec: pendingAudio.durationSec, signal: ctrl.signal,
        doneWindows: prior ? prior.windows : [], preparedPlan: planned,
        onProgress: function (p) {
          stopWordsCountdown();
          if (p.windows > 1) setStatus("studio.import.wordsWindow", { k: p.window + 1, n: p.windows });
        },
        onWindowDone: async function (win) {
          if (!rkey) return;
          try {
            runDone = Math.max(runDone, await store.putWindow(rkey, meta, win.index, win));
            markCheckpoint();
          } catch (_) { warnCheckpoint(); } // Keep running; do not advertise an unwritten checkpoint.
        },
      });
      stopWordsCountdown();
      wordsResume = null;
      var A2 = window.AsrTranscript;
      var segments = wordsToSegments(result.words);
      var parsed = { language: "he", segments: segments, warnings: [] };
      pendingAudio.asrWords = result.words;
      pendingAudio.asrWindows = plan;
      pendingAudio.asrTransport = planned.mode === "single" ? "single-file" : planned.mode;
      pendingAudio.sliceLog = null;
      pendingAudio.asrSeams = [];
      pendingAudio.coverageGaps = A2.findCoverageGaps(segments, pendingAudio.durationSec);
      pendingAudio.healedGaps = [];
      pendingAudio.rejectedRanges = [];
      pendingAudio.unreliableMarkRanges = [];
      pendingAudio.clockCompressedRanges = [];
      pendingAudio.asrSummary = A2.summarizeAsrRun({
        durationSec: pendingAudio.durationSec, windows: plan, coverageGaps: pendingAudio.coverageGaps,
        healedGaps: [], rejectedRanges: [], warnings: [], unreliableMarkRanges: [], clockCompressedRanges: [],
      });
      if (!segments.length) { setStatus("studio.import.errNoSpeech"); return; }
      pendingAudio.parsed = parsed;
      pendingAudio.validation = A2.validateSegments(segments, pendingAudio.durationSec);
      var snapshotSaved = showPreview({
        kind: "audio", source: pendingAudio.name, method: "gemini-transcribe", model: TC.MODEL,
        warnings: pendingAudio.validation.timingOk ? [] : ["ASR_TIMING_INVALID"],
        summary: pendingAudio.asrSummary,
        text: pendingAudio.validation.segments.map(function (s) { return s.text; }).join("\n"),
      });
      // Do not clear the keyed windows cache here: another import can overwrite the
      // singleton preview snapshot. Keep recent windows until TTL/normal cache eviction.
      if (!await snapshotSaved && runDone < plan.length) warnCheckpoint();
    } catch (e) {
      stopWordsCountdown();
      var code = e && WORDS_REASONS[e.code] ? e.code : "OTHER";
      // the recognition key, when it is its own, is named — not «the Studio settings» where it does not live
      var reasonKey = code === "KEY" && asrKeyOwn(window) ? "studio.import.asrKeyDenied" : "transcribe.error." + code;
      var reason = tr(reasonKey);
      var done = runDone || 0;
      if (e && e.windowCount > 1 && done > 0) setStatus("studio.import.wordsFailedPartial", { reason: reason, k: done, n: e.windowCount });
      else setStatus(reasonKey);
      if (code === "KEY" || code === "BILLING") { var box = $("v3ImportAsrKeyBox"); if (box) box.open = true; }
      refreshWordsResume().catch(function () {});
    } finally {
      asrRunClear();
      wordsRecognition = null;
      showWordsStop(false);
      setBusy(false);
    }
  }

  function ltrRange(a, b) { return "\u2066" + a + "–" + b + "\u2069"; } // U+2066 LRI / U+2069 PDI

  function asrGapList(gaps) {
    var F = window.AsrTranscript.fmtClock;
    var shown = gaps.slice(0, SUMMARY_GAPS_SHOWN).map(function (g) { return ltrRange(F(g.fromSec), F(g.toSec)); });
    var rest = gaps.length - shown.length;
    return shown.join(", ") + (rest > 0 ? ", " + tr("studio.import.asrSummaryGapsMore", { n: rest }) : "");
  }

  function asrSummaryText(sum) {
    var F = window.AsrTranscript.fmtClock;
    var parts = [tr("studio.import.asrSummaryChunks", { ok: sum.windowsOk, total: sum.windowsTotal })];
    if (sum.level === "ok") {
      parts.push(tr("studio.import.asrSummaryCovered", { covered: F(sum.coveredSec) }));
      parts.push(tr("studio.import.asrSummaryNoGaps"));
    } else {
      if (sum.lostSec > 0) parts.push(tr("studio.import.asrSummaryLost", { pct: sum.lostPct }));
      if (sum.gaps.length) parts.push(tr("studio.import.asrSummaryGaps", { list: asrGapList(sum.gaps) }));
      if (sum.rejected) parts.push(tr("studio.import.asrSummaryRejected", { n: sum.rejected }));
      // S12.6: «тайминг ненадёжен» — ОТДЕЛЬНАЯ формулировка рядом с потерей, а не вместо неё.
      // Текст этих минут в транскрипте есть (объём окна это доказал), уехать может только
      // подсветка караоке — и сказать про это надо ровно так, иначе владелец снова прочитает
      // ненадёжный тайминг как потерю записи.
      if (sum.unreliable) {
        parts.push(tr("studio.import.asrSummaryUnreliable", { list: asrGapList(sum.unreliableRanges) }));
      }
      // S12.7: часы чанка сжаты, переспрос и дробление не помогли ⇒ караоке там ВЫКЛЮЧЕНО.
      // Своя строка, а не «может уезжать»: владелец должен знать, что подсветки не будет вовсе,
      // а текст при этом полный (см. summarizeAsrRun — почему это третий факт, а не оттенок).
      if (sum.clockCompressed) {
        parts.push(tr("studio.import.asrSummaryClockCompressed", { list: asrGapList(sum.clockCompressedRanges) }));
      }
      // Блок янтарный, а числовой потери нет — обязаны сказать, ПОЧЕМУ он янтарный (целостность
      // окон/предупреждения конвейера), иначе владелец видит тревогу без причины. Ненадёжный
      // тайминг сам себя объясняет строкой выше — второй раз пугать «распознавание неполное»
      // (текст-то полный) значит врать.
      if (!sum.lostSec && !sum.rejected && !sum.unreliable && !sum.clockCompressed) parts.push(tr("studio.import.asrSummaryFlagged"));
    }
    if (sum.healed) parts.push(tr("studio.import.asrSummaryHealed", { n: sum.healed }));
    return parts.join(" · ");
  }

  function renderAsrSummary(sum) {
    var host = $("v3ImportProv");
    if (!host || !sum) return;
    var box = document.createElement("div");
    box.id = "v3ImportAsrSummary";
    // overflow-wrap:anywhere — список диапазонов на 380px обязан переноситься, а не растягивать
    // модал горизонтально (общая ловушка мобильной вёрстки этого проекта).
    var base = "font-size:12px; margin-top:6px; line-height:1.45; overflow-wrap:anywhere;";
    box.style.cssText = sum.level === "ok"
      ? base + "color:#6c757d;"
      : base + "padding:8px; border-radius:6px; " + (sum.level === "bad"
          ? "background:#fdecea; border:1px solid #f0b3ae; color:#a4231d;"
          : "background:#fff8e6; border:1px solid #f0d69a; color:#7a5a00;");
    box.textContent = (sum.level === "ok" ? "" : "⚠ ") + asrSummaryText(sum);
    host.appendChild(box);
  }

  // R11-гейт: потеря >5% (или подделка-реплей) НЕ проходит одним кликом. Паттерн подтверждения —
  // тот же, что у сметы мультичанка (index.html v3TranslateTableChunked): премиум-модал
  // v3ConfirmModal, с фолбэком на window.confirm (сам v3ConfirmModal падает в него же, если
  // разметки модала нет).
  async function confirmLossy(sum) {
    var title = tr("studio.import.asrSummaryConfirmTitle");
    var body = tr("studio.import.asrSummaryConfirmBody",
                  { pct: sum.lostPct, lost: window.AsrTranscript.fmtClock(sum.lostSec) }) +
               "\n\n" + asrSummaryText(sum);
    if (typeof window.v3ConfirmModal === "function") {
      return await window.v3ConfirmModal({ title: title, body: body, danger: true,
        okText: tr("studio.import.asrSummaryConfirmOk"),
        cancelText: tr("studio.import.asrSummaryConfirmCancel") });
    }
    return window.confirm(title + "\n\n" + body);
  }

  function showPreview(p) {
    var snapshotSaved = null;
    pending = p;
    $("v3ImportPreview").value = p.text;
    if (p.kind === "audio") {
      var editable = $("v3ImportPreview");
      if (editable && editable.dataset.resumeBound !== "1") {
        editable.dataset.resumeBound = "1";
        editable.addEventListener("input", function () { if (pending && pending.kind === "audio") persistRecognitionSoon(); });
      }
      snapshotSaved = persistRecognition();
    }
    var provKey = p.kind === "audio" && p.method === "local-faster-whisper"
      ? "studio.import.provAudioLocal"
      : { url: "studio.import.provUrl", image: "studio.import.provOcr", pdf: "studio.import.provPdf", docx: "studio.import.provDocx", audio: "studio.import.provAudio", captions: "studio.import.provCaptions" }[p.kind];
    var prov = tr(provKey) + " · " + p.source + (p.model ? " · " + p.model : "");
    if (p.fromCache === true) prov += " · " + tr("studio.import.provCacheHit");
    if (p.restoredFromLocalDraft === true) prov += " · " + tr("studio.import.provLocalDraft");
    if (p.warnings && p.warnings.length) prov += " · ⚠ " + tr("studio.import.warnCheck");
    $("v3ImportProv").textContent = prov; // сбрасывает и ранее добавленные дочерние блоки (сводка/хинт)
    if (p.summary) renderAsrSummary(p.summary); // S12.5 T4 — только аудио-путь

    // W2-S11 (решение 7): дефолт-провайдер google-free не задействует seg-путь —
    // мягкая подсказка, БЕЗ автопереключения (дизайн §1.7).
    // NB: this file's tr(key, params) forwards params straight to window.t() for {placeholder}
    // interpolation — it is NOT a (key, fallback) helper, unlike studio-retell.js's own tr(k, f).
    // window.t() returns the KEY ITSELF on a miss (public/i18n/index.js), so tr(key, "русский
    // текст") would have rendered the literal untranslated key until Task 7 adds this string to
    // the locales. Miss-checked here instead, matching the T(key, fb) idiom used elsewhere in
    // this codebase (reader-morph.js tt(), knowledge-map-quiz-loader.js T(), …).
    try { renderBuildProvider(); } catch (_) {}
    // The subtitle plan is still assembling its table. Its generic draft actions would
    // compete with the running job and can land an incomplete card.
    $("v3ImportPreviewWrap").hidden = !!(pendingSubtitleMaterial && pendingSubtitleMaterial.working &&
      p.kind === "captions" && p.method === "container-subtitle-track");
    var exportOcrButton = $("v3ImportExportOcrBtn");
    if (exportOcrButton) exportOcrButton.hidden = !(Array.isArray(p.pages) && p.pages.length && (p.kind === "pdf" || p.kind === "image"));
    renderCaptionsMedia();
    if ((p.kind === "pdf" || p.kind === "image") && writeOcrDraft(window.localStorage, p, p.text, Date.now())) {
      refreshOcrDraftUi();
    }
    setStatus(null);
    return snapshotSaved;
  }

  function refreshOcrDraftUi() {
    var bar = $("v3ImportOcrDraftBar");
    var label = $("v3ImportOcrDraftLabel");
    if (!bar || !label) return null;
    var draft = readOcrDraft(window.localStorage, Date.now());
    bar.hidden = !draft;
    label.textContent = draft ? tr("studio.import.ocrDraftAvailable", { name: draft.preview.source || "PDF" }) : "";
    return draft;
  }

  function restoreOcrDraft() {
    var draft = readOcrDraft(window.localStorage, Date.now());
    if (!draft) { refreshOcrDraftUi(); return false; }
    var preview = Object.assign({}, draft.preview, { restoredFromLocalDraft: true });
    switchTab("file");
    showPreview(preview);
    $("v3ImportPreview").value = draft.reviewedText;
    writeOcrDraft(window.localStorage, preview, draft.reviewedText, Date.now());
    setStatus("studio.import.ocrDraftRestored");
    return true;
  }

  function clearOcrDraft() {
    discardOcrDraft(window.localStorage);
    refreshOcrDraftUi();
    setStatus("studio.import.ocrDraftDeleted");
  }

  function onOcrPreviewEdited() {
    if (!pending || (pending.kind !== "pdf" && pending.kind !== "image")) return;
    writeOcrDraft(window.localStorage, pending, $("v3ImportPreview").value, Date.now());
    refreshOcrDraftUi();
  }

  function safeDownloadStem(value) {
    return String(value || "ocr")
      .replace(/\.[^.]+$/, "")
      .replace(/[^\p{L}\p{N}._-]+/gu, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 96) || "ocr";
  }

  function exportOcrEvidence() {
    if (!pending || !Array.isArray(pending.pages) || !pending.pages.length) return;
    var editedText = ($("v3ImportPreview").value || "").trim();
    var payload = {
      format: "linguistpro-ocr-evidence-v1",
      exported_at: new Date().toISOString(),
      source: {
        filename: pending.source || null,
        kind: pending.kind || null,
        sha256: pending.fileSha256 || null,
        pages: pending.pages,
      },
      ocr: {
        provider: "gemini",
        method: pending.method || null,
        requested_model: pending.requestedModel || pending.model || null,
        response_model: pending.modelVersion || pending.model || null,
        prompt_id: pending.promptId || null,
        schema_id: pending.schemaId || null,
        warnings: Array.isArray(pending.warnings) ? pending.warnings : [],
        cache: pending.cacheKey ? { key: pending.cacheKey, hit: pending.fromCache === true } : null,
      },
      raw_text: pending.text || "",
      reviewed_text: editedText !== String(pending.text || "").trim() ? editedText : null,
    };
    var blob = new Blob([JSON.stringify(payload, null, 2) + "\n"], { type: "application/json;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = safeDownloadStem(pending.source) + "-ocr.json";
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }

  async function postJson(url, body) {
    var res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    var data = null;
    try { data = await res.json(); } catch (_) {}
    if (!res.ok || !data || data.ok !== true) {
      var code = (data && data.error_code) || ("HTTP_" + res.status);
      var err = new Error(code);
      err.code = code;
      throw err;
    }
    return data;
  }

  var ERROR_KEY = {
    BAD_URL: "studio.import.errBadUrl", BAD_SCHEME: "studio.import.errBadUrl", BAD_PORT: "studio.import.errBadUrl",
    PRIVATE_ADDR: "studio.import.errPrivateUrl", NOT_HTML: "studio.import.errNotHtml",
    TOO_LARGE: "studio.import.errTooLarge", FILE_TOO_LARGE: "studio.import.errTooLarge",
    EXTRACT_EMPTY: "studio.import.errEmpty", DOCX_EMPTY: "studio.import.errEmpty", BAD_DOCX: "studio.import.errBadFile",
    BAD_MIME: "studio.import.errBadFile", BAD_KIND: "studio.import.errBadFile",
    GEMINI_KEY_REQUIRED: "studio.import.errNoKey", GEMINI_KEY_INVALID: "studio.import.errNoKey",
    GEMINI_KEY_REJECTED: "studio.import.errKeyRejected",
    GEMINI_QUOTA: "studio.import.errQuota", GEMINI_OVERLOADED: "studio.import.errOverloaded",
    EXTRACT_BAD_JSON: "studio.import.errExtractBadJson",
    // W2-S4 — audio ASR path
    AUDIO_BAD_FILE: "studio.import.errAudioBadFile", AUDIO_TOO_LONG: "studio.import.errAudioTooLong",
    UPLOAD_FAILED: "studio.import.errUpload", FILE_FAILED: "studio.import.errUpload", FILE_TIMEOUT: "studio.import.errUpload",
    // S12.2: errExtractBadJson is worded for photo-OCR ("try a clearer photo") — misinforms on the
    // audio path. By construction (see bisectWindow) runWindowedAsr never lets an ASR_BAD_JSON
    // error escape any more — it always resolves into either a retry, a bisection, or an honest
    // skippedRanges — so this mapping now only guards hypothetical future/other ASR_BAD_JSON
    // callers, but must stay honest regardless.
    ASR_TIMEOUT: "studio.import.errOverloaded", ASR_BAD_JSON: "studio.import.errAsrUnreliable",
    NO_SPEECH: "studio.import.errNoSpeech",
    // W2-S5a — captions parsing path
    CAPTIONS_EMPTY: "studio.import.errCaptionsEmpty",
    CAPTIONS_NO_TIMESTAMPS: "studio.import.errCaptionsNoTimestamps",
    CAPTIONS_UNPARSEABLE: "studio.import.errCaptionsUnparseable",
    CAPTIONS_NEEDS_FPS: "studio.import.errCaptionsNeedsFps",
    CAPTIONS_TOO_MANY: "studio.import.errCaptionsTooMany",
  };
  function errKey(code) { return ERROR_KEY[code] || "studio.import.errGeneric"; }

  function importFocusable(modal) {
    if (!modal) return [];
    return Array.from(modal.querySelectorAll(
      "button:not([disabled]), a[href], input:not([disabled]):not([type='hidden']), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex='-1'])"
    )).filter(function (element) {
      return !element.hidden && element.offsetParent !== null && !element.closest("[hidden]");
    });
  }

  function setImportBackgroundInert(modal) {
    importInertedElements = [];
    Array.from(document.body.children).forEach(function (element) {
      if (element === modal || element.contains(modal) || element.tagName === "SCRIPT" || element.inert) return;
      element.inert = true;
      importInertedElements.push(element);
    });
  }

  function restoreImportBackground() {
    importInertedElements.forEach(function (element) { element.inert = false; });
    importInertedElements = [];
  }

  function onImportModalKeydown(event) {
    var modal = $("v3ImportModal");
    if (!modal || modal.classList.contains("hidden")) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (event.key !== "Tab") return;
    var focusable = importFocusable(modal);
    if (!focusable.length) return;
    var first = focusable[0], last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  }

  // A finished recognition that never reached Studio. Closing the dialog (for example to set
  // up the table provider) used to discard it on the next open, forcing a second 70-minute ASR.
  function resumableRecognition() {
    return !!(pending && !pending.landed && pending.kind === "audio" && pendingAudio && pendingAudio.parsed);
  }

  function showResumeBar(visible) {
    var bar = $("v3ImportResumeBar");
    if (!bar) return;
    bar.hidden = !visible;
    var label = $("v3ImportResumeLabel");
    if (label) label.textContent = visible ? tr("studio.import.resumeLabel", { name: pendingAudio.name || "" }) : "";
  }

  function discardResume() {
    if (pending) pending.landed = true;
    forgetRecognition();
    showResumeBar(false);
    open();
  }

  function renderBuildProvider() {
    var row = $("v3ImportBuildProvider"), select = $("v3ImportBuildProviderSelect");
    var main = document.getElementById("providerSelect");
    var show = !!(row && select && main && pending && (pending.kind === "audio" || pending.kind === "captions"));
    // O-103: with a translation file nobody translates the table — the choice would only mislead.
    var fromFiles = show && captionsTranslationUsable();
    var filesNote = $("v3ImportBuildFromFiles");
    if (filesNote) {
      filesNote.hidden = !fromFiles;
      if (fromFiles) filesNote.textContent = tr("studio.import.buildFromFiles", { name: captionsTranslation.fileName });
    }
    if (row) row.hidden = !show || fromFiles;
    if (!show || fromFiles) return;
    if (main.dataset.importMirrorBound !== "1") {
      main.dataset.importMirrorBound = "1";
      main.addEventListener("change", function () { try { renderBuildProvider(); } catch (_) {} });
    }
    select.textContent = "";
    Array.prototype.forEach.call(main.options, function (option) {
      var copy = document.createElement("option");
      copy.value = option.value;
      copy.textContent = option.textContent;
      select.appendChild(copy);
    });
    select.value = main.value;
    var gemini = main.value === "gemini";
    var hasKey = typeof window.geminiKeyGet === "function" && !!window.geminiKeyGet();
    var keyRow = $("v3ImportBuildKeyRow");
    if (keyRow) keyRow.hidden = !(gemini && !hasKey);
    var hint = $("v3ImportBuildProviderHint");
    if (hint) hint.textContent = !gemini ? tr("studio.retell.providerHint")
      : tr(hasKey ? "studio.import.buildKeyReady" : "studio.import.buildKeyNeeded");
  }

  // The settings panel stays the owner of both values: the mirror writes through its select
  // (whose change handler persists the choice) and through its own key-save routine.
  function onBuildProviderChanged() {
    var main = document.getElementById("providerSelect"), select = $("v3ImportBuildProviderSelect");
    if (!main || !select || main.value === select.value) return;
    main.value = select.value;
    main.dispatchEvent(new Event("change", { bubbles: true }));
    renderBuildProvider();
  }

  function saveBuildKey() {
    var input = $("v3ImportBuildKey"), settingsInput = document.getElementById("geminiApiKeyInput");
    if (!input || !settingsInput || typeof window.geminiKeySave !== "function") return;
    if (window.LiveKeySettings?.rejectAutofill(input)) return;
    settingsInput.value = input.value;
    window.geminiKeySave();
    settingsInput.value = "";
    if (typeof window.geminiKeyGet === "function" && window.geminiKeyGet()) input.value = "";
    renderBuildProvider();
  }

  function open() {
    var m = $("v3ImportModal");
    if (m) {
      var wasHidden = m.classList.contains("hidden");
      if (wasHidden) previouslyFocusedElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      m.classList.remove("hidden");
      if (wasHidden) setImportBackgroundInert(m);
      if (m.dataset.focusContractBound !== "1") {
        m.dataset.focusContractBound = "1";
        m.addEventListener("keydown", onImportModalKeydown);
      }
    }
    if (resumableRecognition()) {
      switchTab("file");
      var resumeInfo = $("v3ImportAudioInfo");
      if (resumeInfo) resumeInfo.hidden = false;
      var resumeWrap = $("v3ImportPreviewWrap");
      if (resumeWrap) resumeWrap.hidden = false;
      refreshLocalAsrControls();
      renderBuildProvider();
      showResumeBar(true);
      window.setTimeout(function () {
        var primary = $("v3ImportPrepareTask");
        if (primary) primary.focus({ preventScroll: false });
      }, 0);
      return;
    }
    showResumeBar(false);
    var pw = $("v3ImportPreviewWrap");
    if (pw) pw.hidden = true;
    var exportOcrButton = $("v3ImportExportOcrBtn");
    if (exportOcrButton) exportOcrButton.hidden = true;
    var ai = $("v3ImportAudioInfo");
    if (ai) ai.hidden = true;
    pendingAudio = null;
    var provider = $("v3ImportAudioProvider");
    // Owner decision 2026-10-18: a browser that opted in and holds a pairing token opens on Local.
    // Gemini stays one explicit choice away; a Local error never switches provider by itself.
    var localPreferred = localAsrExperimental() && !!window.LocalAsrClient.getPairingToken();
    if (provider) provider.value = localPreferred ? "local" : "gemini-words"; // Ф1.1: облако по умолчанию — по словам
    setLocalAsrConnectionState(false);
    setLocalAsrPairStatus(null);
    var deleteButton = $("v3ImportLocalAsrDelete");
    if (deleteButton) deleteButton.hidden = true;
    var retryButton = $("v3ImportLocalAsrRetry");
    if (retryButton) retryButton.hidden = true;
    refreshLocalAsrControls();
    // Say at once whether the Companion answers, instead of after the owner picks a 2 GB file.
    if (localPreferred && selectedAudioProvider() === "local") pairLocalAsr();
    // MINOR (whole-branch review 2026-07-28): reopening the dialog after a captions-paste
    // import showed the PREVIOUS paste sitting in the textarea — clear it, matching the
    // pendingAudio reset just above.
    var cp = $("v3ImportCaptionsPaste");
    if (cp) cp.value = "";
    // W2-S5a.1 T2: same staleness trap for the video-tab URL field — a value left over from a
    // previous auto-switch (fetchUrlOrVideo()) must not greet the user on the next open().
    var vu = $("v3ImportVideoUrl");
    // B2 is the single bounded exception to the old reset-on-open rule. A fresh/expired flow
    // still opens on Article; a valid Downr return restores Video and an explicit file choice.
    resetDownrHandoff();
    if (!restoreDownrHandoff()) {
      if (vu) vu.value = "";
      switchTab("url");
    }
    var preview = $("v3ImportPreview");
    if (preview && preview.dataset.ocrDraftBound !== "1") {
      preview.dataset.ocrDraftBound = "1";
      preview.addEventListener("input", onOcrPreviewEdited);
    }
    refreshOcrDraftUi();
    if (window.StudioMediaPackage && window.StudioMediaPackage.refreshWorkspaceUi) window.StudioMediaPackage.refreshWorkspaceUi();
    window.setTimeout(function () {
      var selectedTab = m && m.querySelector("[role='tab'][aria-selected='true']");
      if (selectedTab) selectedTab.focus({ preventScroll: true });
    }, 0);
  }
  function isBusy() { return !!dialogBusy; }

  // The backdrop used to call close() directly, so a click that merely missed the panel
  // ran the same teardown as an intentional cancel - and close() aborts the local ASR run
  // and the media job it was holding. A stray click is now refused while work is in
  // flight and says so; the Close button and the explicit cancel actions are unchanged.
  function closeFromBackdrop() {
    if (isBusy()) { setStatus("studio.import.dismissBlocked"); return; }
    close();
  }

  function close() {
    var m = $("v3ImportModal");
    var wasOpen = !!(m && !m.classList.contains("hidden"));
    var fileKeyControl = $("v3ImportAsrKeyBox");
    if (fileKeyControl) fileKeyControl.open = false;
    if (m) m.classList.add("hidden");
    cancelLocalAsr();
    if (mediaJobController) mediaJobController.abort();
    // W2-S5a: this modal owns ytAdapter's lifetime (it created it in mountVideo()) — every path
    // that hides the modal (Cancel, backdrop click, post-commit close() at the end of useText())
    // funnels through here. teardownVideo() is the single teardown point, shared with switchTab()
    // leaving the Video tab (T2-fix) — leaving the player live would keep a YouTube iframe (and
    // possibly playing audio) mounted indefinitely.
    teardownVideo();
    resetCaptionsMedia();
    captionsTranslation = null; captionsFps = null; pendingCaptionsFileBytes = null;
    pendingCaptions = null;
    if (wasOpen) {
      restoreImportBackground();
      var returnTo = previouslyFocusedElement;
      previouslyFocusedElement = null;
      if (returnTo && returnTo.isConnected && typeof returnTo.focus === "function") {
        window.setTimeout(function () { returnTo.focus({ preventScroll: true }); }, 0);
      }
    }
  }

  async function fetchUrl() {
    var url = ($("v3ImportUrl").value || "").trim();
    if (!url) { setStatus("studio.import.errBadUrl"); return; }
    setBusy(true); setStatus("studio.import.working");
    try {
      var r = await postJson("/api/ingest/fetch-url", { url: url });
      showPreview({ kind: "url", source: r.sourceUrl, method: r.method, model: null, warnings: r.warnings || [], text: r.text });
    } catch (e) { setStatus(errKey(e.code)); }
    finally { setBusy(false); }
  }

  function kindForFile(file) {
    var name = (file.name || "").toLowerCase();
    if (name.endsWith(".docx")) return { kind: "docx", mimeType: file.type || "application/octet-stream" };
    if (file.type === "application/pdf" || name.endsWith(".pdf")) return { kind: "pdf", mimeType: "application/pdf" };
    if (["image/jpeg", "image/png", "image/webp"].includes(file.type)) return { kind: "image", mimeType: file.type };
    return null;
  }

  function onFileChosen(ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = ""; // тот же файл можно выбрать повторно
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setStatus("studio.import.errTooLarge"); return; }
    var k = kindForFile(file);
    if (!k) { setStatus("studio.import.errBadFile"); return; }
    var needsKey = k.kind !== "docx";
    var key = needsKey && (typeof window.geminiKeyGet === "function" ? window.geminiKeyGet() : "");
    if (needsKey && !key) { setStatus("studio.import.errNoKey"); return; }
    setBusy(true); setStatus("studio.import.working");
    var reader = new FileReader();
    reader.onerror = function () { setBusy(false); setStatus("studio.import.errGeneric"); };
    reader.onload = async function () {
      try {
        var b64 = String(reader.result).split(",")[1] || "";
        var body = { kind: k.kind, mimeType: k.mimeType, dataBase64: b64, filename: file.name };
        if (needsKey) body.geminiApiKey = key;
        var r = await postJson("/api/ingest/extract-file", body);
        showPreview({
          kind: k.kind,
          source: file.name,
          method: r.method,
          model: r.model,
          requestedModel: r.requestedModel || r.model,
          modelVersion: r.modelVersion || null,
          promptId: r.promptId || null,
          schemaId: r.schemaId || null,
          fileSha256: r.fileSha256 || null,
          pages: Array.isArray(r.pages) ? r.pages : [],
          fromCache: r.fromCache === true,
          cacheKey: r.cacheKey || null,
          warnings: r.warnings || [],
          text: r.text,
        });
      } catch (e) { setStatus(errKey(e.code)); }
      finally { setBusy(false); }
    };
    reader.readAsDataURL(file);
  }

  // Возвращает true, ТОЛЬКО если текст реально приземлён в поле ввода. Отказ владельца в
  // R11-подтверждении (потеря >5%) — это НЕ приземление, и вызывающий (useTextAndRetell) обязан
  // это различать, иначе после отмены открылся бы модал пересказа поверх ничего.
  async function useText(openCorrector, keepResumable) {
    if (!pending) return false;
    var text = ($("v3ImportPreview").value || "").trim(); // пользователь мог поправить в превью — это ок
    if (!text) { setStatus("studio.import.errEmpty"); return false; }
    var layoutNormalization = null;
    if (pending.kind === "pdf" && window.TableChunks && typeof window.TableChunks.reflowDocumentText === "function") {
      var reflowedText = window.TableChunks.reflowDocumentText(text);
      if (reflowedText && reflowedText !== text) {
        layoutNormalization = {
          method: "pdf-visual-wrap-reflow-v1",
          source_lines: text.split(/\r?\n/).length,
          table_input_lines: reflowedText.split(/\r?\n/).length,
        };
        text = reflowedText;
      }
    }
    // S12.5 T4: гейт судит по ТОЙ ЖЕ сводке, которую владелец видел в превью (pending.summary) —
    // не по пересчитанной здесь заново.
    if (pending.kind === "audio" && pending.summary && pending.summary.level === "bad") {
      var proceed = await confirmLossy(pending.summary);
      if (!proceed) return false;
    }
    var audioMetaForImport = null;
    if (pending.kind === "audio" && pendingAudio && pendingAudio.validation) {
      var lines = text.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
      var v = pendingAudio.validation;
      var editedAway = lines.length !== v.segments.length;
      // The raw track is provider evidence, not the edited preview. In particular, validated
      // seam marks may be null even though the provider supplied a finite (overlapping) mark;
      // mediaSegmentsForPromotion retains that assertion and marks only that segment blind.
      // Preview edits are applied later as an explicit corrected-track revision.
      var segs = mediaSegmentsForPromotion(pendingAudio.parsed.segments, v.segments);
      var dropReason = editedAway ? "PREVIEW_EDITED" : (v.timingOk ? null : v.dropReason);
      var transcriptOnly = pendingAudio.mediaReadiness && pendingAudio.mediaReadiness.outcome === "TRANSCRIPT_ONLY";
      // Ф1.2b: with a YouTube link the material plays from YouTube; the file stays only if the person asked for it.
      // A copy the app already downloaded for this video (acquiredOpfsPath) is kept as it is.
      var ytChoice = audioYtChoiceNow();
      if (ytChoice.state === "invalid") { setStatus("studio.import.errNotVideoUrl"); return false; }
      var streamOnly = !transcriptOnly && ytChoice.state === "youtube" && !ytChoice.keepCopy && !pendingAudio.acquiredOpfsPath;
      var fileName = transcriptOnly ? null : (pendingAudio.acquiredOpfsPath || window.MediaStore.mediaFileName(pendingAudio.sha256, pendingAudio.mime, pendingAudio.name));
      // OPFS-запись; недоступна (старый Safari) → session-only blob + честный warning
      window.v3SessionMediaBlob = null;
      var acquiredAlreadyStored = !transcriptOnly && pendingAudio.acquiredOpfsPath && await window.MediaStore.mediaExists(pendingAudio.acquiredOpfsPath);
      var saved = acquiredAlreadyStored ? { ok: true, alreadyStored: true }
        : streamOnly ? { ok: false, reason: "YOUTUBE_PLAYBACK" }
        : (!transcriptOnly && window.MediaStore.canWrite()
          ? await window.MediaStore.saveMedia(pendingAudio.buf || pendingAudio.file, fileName)
          : { ok: false, reason: transcriptOnly ? "TRANSCRIPT_ONLY" : "NO_CREATE_WRITABLE" });
      audioMetaForImport = {
        v: 1,
        video: ytChoice.video || undefined,
        media: { opfsPath: saved.ok ? fileName : null, sessionOnly: !saved.ok && !transcriptOnly && !streamOnly,
                 playback: streamOnly ? "youtube" : undefined, sha256: transcriptOnly ? null : pendingAudio.sha256,
                 mime: transcriptOnly ? null : pendingAudio.mime, sizeBytes: transcriptOnly ? null : pendingAudio.file.size,
                 durationSec: pendingAudio.durationSec, originalName: pendingAudio.name,
                 acquisition: pendingAudio.remoteAcquisition || undefined,
                 compatibility: transcriptOnly
                   ? { outcome: "TRANSCRIPT_ONLY", bind_outcome: "not_bound", playback: "not_prepared" }
                   : window.MediaReadiness.compatibilityEvidence(pendingAudio.mediaReadiness) || undefined },
        asr: { method: pendingAudio.asrMethod || "gemini-asr",
               model: pendingAudio.asrModel || window.AsrTranscript.ASR_MODEL,
               ...(pendingAudio.asrMethod === "local-faster-whisper" ? {mode: pendingAudio.asrMode} : {}), at: new Date().toISOString(),
               language: pendingAudio.parsed.language, filesApi: pendingAudio.asrMethod !== "local-faster-whisper",
               warnings: pendingAudio.parsed.warnings,
               transport: pendingAudio.asrTransport || "ranged-file", // S12.5 R9: sliced-mp3 | ranged-file
               chunks: pendingAudio.sliceLog || [], // S12.5 R9: {a,b,byteFrom,byteTo,offsetSec,upMs,asrMs} на чанк
               windows: pendingAudio.asrWindows || null,
               // Ф1.1: слова Gemini Transcribe едут до сохранения карточки; там они становятся слоем
               // word_timing и отсюда убираются (MaterialSave.withWordTiming). Правка превью — слова уже не те.
               words: pendingAudio.asrWords && !editedAway ? pendingAudio.asrWords.map(function (w) { return { w: w.text, s: w.start_ms, e: w.end_ms }; }) : undefined,
               seams: pendingAudio.asrSeams || [],
               coverageGaps: pendingAudio.coverageGaps || [],
               healedGaps: pendingAudio.healedGaps || [],
               // S12.6 R9: где текст на месте, а метки сжаты (караоке в этих диапазонах уедет) +
               // замер плотности прогона, которым это доказано.
               unreliableMarkRanges: pendingAudio.unreliableMarkRanges || [],
               speechDensity: pendingAudio.speechDensity || null,
               // S12.7 R9: чанки, чьи часы остались сжатыми ПОСЛЕ переспроса и дробления. Это
               // не «предупреждение на будущее», а вход гейта караоке: v3AttachAudioTiming
               // отказывается строить тайминг, когда такой диапазон есть (R11).
               clockCompressedRanges: pendingAudio.clockCompressedRanges || [],
               // S12.5 R9: диапазоны, забракованные анти-реплей гейтом (окно/добор) — почему
               // соответствующие дыры остались открытыми; сводка прогона (T4) читает отсюда.
               rejectedRanges: pendingAudio.rejectedRanges || [],
               // S12.5 T4 R9: сводка — ровно та, что была показана владельцу перед подтверждением
               // (одно вычисление, три потребителя), и штамп КОДА, которым сделан прогон. Отсутствие
               // штампа стоило диагностической сессии 2026-07-29 целой гипотезы (H1 stale-tab):
               // «каким кодом это сделано» восстанавливали feature-детекцией в живой вкладке.
               summary: pendingAudio.asrSummary || null,
               codeVersion: window.APP_VERSION || null,
               selectedProvider: pendingAudio.cloudFallbackConsent ? "local"
                                : (pendingAudio.asrMethod === "local-faster-whisper" ? "local" : "gemini"),
               actualProvider: pendingAudio.asrMethod === "local-faster-whisper" ? "local-faster-whisper" : "gemini",
               fallbackReason: pendingAudio.cloudFallbackConsent && pendingAudio.cloudFallbackConsent.reason,
               fallbackConsent: pendingAudio.cloudFallbackConsent || undefined,
               localJobId: pendingAudio.localJobId || undefined,
               normalizationSha256: pendingAudio.asrMethod === "local-faster-whisper" && pendingAudio.localResult && pendingAudio.localResult.normalization_sha256,
               gates: pendingAudio.asrMethod === "local-faster-whisper" && pendingAudio.localResult && pendingAudio.localResult.gates,
               runtime: pendingAudio.asrMethod === "local-faster-whisper" && pendingAudio.localResult && pendingAudio.localResult.provenance && pendingAudio.localResult.provenance.runtime },
        segments: segs, timing: null, timingDropReason: dropReason,
      };
      if (!saved.ok && !transcriptOnly) window.v3SessionMediaBlob = pendingAudio.file;
      if (editedAway) toast("studio.import.audioTimingDropped", "warning");
    }
    // O-096: media chosen for these subtitles must be final before the package fixes its hash.
    if (pending.kind === "captions" && !(await settleCaptionsMedia())) { setStatus(null); return false; }
    var captionsMetaForImport = null;
    if (pending.kind === "captions" && pendingCaptions && pendingCaptions.parsed) {
      var cl = text.split("\n").map(function (s) { return s.trim(); }).filter(Boolean);
      var ps = pendingCaptions.parsed.segments;
      var cEdited = cl.length !== ps.length;
      captionsMetaForImport = {
        v: 1,
        captions: { origin: pendingCaptions.origin, format: pendingCaptions.parsed.format,
                    kindHint: pendingCaptions.parsed.kindHint,
                    kindEvidence: pendingCaptions.parsed.rolling ? "vtt-rolling"
                                : (pendingCaptions.parsed.format === "vtt" || pendingCaptions.parsed.format === "srt" ? "vtt-plain" : "none"),
                    language: pendingCaptions.parsed.language, fileName: pendingCaptions.fileName,
                    at: new Date().toISOString(), droppedHeadings: pendingCaptions.parsed.droppedHeadings,
                    warnings: pending.warnings || [], acquisition: pendingCaptions.acquisition || undefined,
                    subtitle_sync: pendingCaptions.subtitleSync || undefined,
                    subtitle_track_sha256: pendingCaptions.subtitleTrackSha256 || undefined,
                    source_sha256: pendingCaptions.sourceSha256 || undefined,
                    material_import_key: pendingCaptions.materialImportKey || undefined,
                    // O-095: how the file's bytes became the text above.
                    source_encoding: pendingCaptions.decoding ? pendingCaptions.decoding.encoding : undefined,
                    source_encoding_detected_by: pendingCaptions.decoding ? pendingCaptions.decoding.detected_by : undefined,
                    visual_punctuation_lines: pendingCaptions.decoding ? pendingCaptions.decoding.visualPunctuationLines : undefined,
                    // O-096: how the media chosen for this file was prepared and checked.
                    media_attachment: pendingCaptions.mediaAttachment || undefined,
                    translation_file: pendingCaptions.translationFile || undefined,
                    audio_stream_index: pendingCaptions.audioStreamIndex },
        video: pendingCaptions.video || undefined,
        // S4c: субтитры из контейнера приходят вместе с локальным видео — без media паспорт
        // остаётся без привязки, и материал теряет плеер (passportToPromotionInput читает media).
        media: pendingCaptions.media || undefined,
        segments: cEdited ? cl.map(function (t2, k) { return { i: k, start: null, text: t2 }; })
                          : ps.map(function (s, k) { return { i: k, start: s.start, end: s.end, text: cl[k] }; }),
        timing: null,
        timingDropReason: cEdited ? "PREVIEW_EDITED" : null,
      };
      // L3a: retained only long enough to create the browser-local immutable raw track.
      // It is removed from the compatibility passport before that passport can enter sync/export.
      if (pendingCaptions.rawSource) captionsMetaForImport.rawSource = pendingCaptions.rawSource;
      // Carried next to rawSource: it decides which of the two the package is promoted from.
      if (pendingCaptions.segmentsAreFinalRows && !cEdited) captionsMetaForImport.segments_are_final_rows = true;
      if (cEdited) toast("studio.import.audioTimingDropped", "warning");
    }
    var importMeta = {
      kind: pending.kind, source: pending.source, method: pending.method, model: pending.model,
      requested_model: pending.requestedModel || pending.model || null,
      model_version: pending.modelVersion || null,
      prompt_id: pending.promptId || null,
      schema_id: pending.schemaId || null,
      source_file_sha256: pending.fileSha256 || null,
      pages: Array.isArray(pending.pages) ? pending.pages : undefined,
      cache: pending.cacheKey ? { key: pending.cacheKey, hit: pending.fromCache === true } : undefined,
      layout_normalization: layoutNormalization || undefined,
      warnings: pending.warnings, at: new Date().toISOString(), textSnapshot: text,
      audio: audioMetaForImport || undefined,
      captions: captionsMetaForImport || undefined,
    };
    var mediaPackage = null;
    if ((audioMetaForImport || captionsMetaForImport) && window.StudioMediaPackage) {
      try {
        mediaPackage = await window.StudioMediaPackage.createFromImportMeta(importMeta);
        if (pendingSubtitleMaterial) pendingSubtitleMaterial.timingCorrectionApplied = mediaPackage.timing_correction_applied === true;
        var projection = window.StudioMediaPackage.buildCompatibilityProjection(mediaPackage.revision, {
          kind: mediaPackage.input.kind, media: mediaPackage.input.media,
        });
        importMeta.media_package_ref = projection.media_package_ref;
        if (audioMetaForImport) importMeta.audio = Object.assign({}, audioMetaForImport, projection.audio);
        if (captionsMetaForImport) importMeta.captions = Object.assign({}, captionsMetaForImport, projection.captions);
        if (importMeta.captions) delete importMeta.captions.rawSource;
        if (window.StudioMediaPackage.setActiveWorkspace) await window.StudioMediaPackage.setActiveWorkspace(projection.media_package_ref);
        else window.v3LastMediaPackageRef = projection.media_package_ref;
        // The exact corrected revision, not the old merged preview, becomes table input.
        text = mediaPackage.revision.segments.map(function (s) { return s.text; }).join("\n");
        importMeta.textSnapshot = text;
      } catch (e) {
        importMeta.media_package_error = { code: (e && e.code) || "MEDIA_PACKAGE_CREATE_FAILED" };
        if (importMeta.captions) delete importMeta.captions.rawSource;
        // Fail closed while the paid/local ASR result and file are still retained by this modal.
        // Landing a flat transcript here merely defers the failure to the >250 guard and silently
        // severs the only path back to the media. The owner can retry without rerunning ASR.
        setStatus("studio.mediaPackage.createBlocked", "(" + importMeta.media_package_error.code + ")");
        toast("studio.mediaPackage.createFailed", "error");
        return false;
      }
    }
    var input = $("inputText");
    input.value = text;
    input.dispatchEvent(new Event("input", { bubbles: true })); // пусть существующие слушатели Студии отработают
    // B+C: import is a NEW source, never an edit of whichever saved card happened to be
    // active before the modal opened. The input event marks a draft while preserving the old
    // baseTextId; clear that pointer immediately so Save cannot UPDATE an unrelated card.
    try { if (window.v3SessionSet) window.v3SessionSet(importSessionResetPatch()); } catch (_) {}
    window.v3LastImportMeta = importMeta;
    document.dispatchEvent(new CustomEvent("studio:source-context-changed", { detail: { resolve: false } }));
    // From here the result lives in Studio and reopening starts clean — unless the caller still
    // needs it to survive an abandoned build dialog (useTextAndPrepare).
    pending.landed = !keepResumable;
    if (pending.landed) forgetRecognition();
    close();
    toast(pending.warnings && pending.warnings.length ? "studio.import.warnCheck" : "studio.import.done",
          pending.warnings && pending.warnings.length ? "warning" : "success");
    if (openCorrector && mediaPackage && window.StudioMediaEditor) {
      await window.StudioMediaEditor.open(mediaPackage.package.corrected_track_id);
    }
    return true;
  }

  async function useTextAndCorrect() { return useText(true); }
  // The recognition stays resumable until the build task actually exists: the start dialog can
  // still be closed (to fetch a key, for instance) and the import must not be gone by then.
  async function useTextAndPrepare() {
    // O-097: with a translation file the rows come from the two files by time, like film tracks.
    if (captionsTranslationUsable()) { await buildCaptionsFileTable(); return; }
    if (!await useText(false, true)) return;
    var landed = pending;
    var name = landed?.kind === "audio" && titleFromFileName(landed.source);
    await window.LearningMaterialTaskUI.start(undefined, { inputPatch: name ? {title:name} : {}, onCreated: function () {
      if (landed) landed.landed = true;
      forgetRecognition();
    } });
  }

  // ── A finished recognition survives a reload (owner, 2026-10-18) ─────────────────────────
  var resumeStore = window.StudioImportResume ? window.StudioImportResume.createStore() : null;
  var persistTimer = null;

  function persistRecognition() {
    if (!resumeStore || !pending || pending.landed || !pendingAudio) return Promise.resolve(false);
    var preview = $("v3ImportPreview");
    var record = window.StudioImportResume.snapshot(pending, pendingAudio, preview ? preview.value : null);
    return record ? resumeStore.save(record).then(function (saved) { return saved === true; }, function () { return false; }) : Promise.resolve(false);
  }

  // Ф1.2b: the link field under the chosen recording; its value rides on pendingAudio so a resumed recognition keeps it.
  function audioYtChoiceNow() {
    var field = $("v3ImportAudioYtUrl"), keep = $("v3ImportAudioKeepCopy");
    return audioYoutubeChoice(field ? field.value : "", !!(keep && keep.checked),
      window.StudioYtPlayer && window.StudioYtPlayer.parseVideoId);
  }
  function onAudioYtChanged() {
    var field = $("v3ImportAudioYtUrl"), keep = $("v3ImportAudioKeepCopy");
    var c = audioYtChoiceNow(), note = $("v3ImportAudioYtNote"), row = $("v3ImportAudioKeepRow");
    if (note) { note.textContent = tr(c.noteKey); note.dataset.state = c.state; }
    if (row) row.hidden = c.state !== "youtube";
    paintWho();
    if (pendingAudio) {
      pendingAudio.ytLink = field ? String(field.value || "").trim() : "";
      pendingAudio.ytKeepCopy = !!(keep && keep.checked);
      if (pending && pending.kind === "audio") persistRecognitionSoon();
    }
  }
  function paintWho() {
    var box = $("v3ImportWho");
    if (!box) return;
    var sel = $("providerSelect"), s = window.AssistantStudio && window.AssistantStudio.state, c = s && s.connection;
    if (sel && !sel.dataset.whoBound) { sel.dataset.whoBound = "1"; sel.addEventListener("change", paintWho); }
    // the assistant's name arrives with its state; paint again once it is here
    if (!s && window.AssistantStudio && typeof window.AssistantStudio.load === "function" && !paintWho.loading) {
      paintWho.loading = true;
      Promise.resolve(window.AssistantStudio.load()).then(function () { paintWho.loading = false; paintWho(); }, function () { paintWho.loading = false; });
    }
    var opt = sel && sel.options && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;
    var lines = whoLines({ asr: selectedAudioProvider(), hasKey: !!asrKey(window), ownAsrKey: asrKeyOwn(window),
      translator: sel ? sel.value : "", translatorName: opt ? String(opt.textContent || "").trim() : "",
      assistantName: c ? String(c.assistant_name || c.client_name || "") : "" });
    while (box.firstChild) box.removeChild(box.firstChild);
    lines.forEach(function (l) { var p = document.createElement("p"); p.textContent = tr(l.key, l.params); box.appendChild(p); });
    paintAsrKeyState();
    if (asrKeyOwn(window) && !asrKeyCheck && !paintWho.keyChecked) { paintWho.keyChecked = true; checkAsrKey(); }
  }
  var asrKeyCheck = null; // { verdict, tail } of the last check this visit
  function maskKey(k) { k = String(k || ""); return k.length > 12 ? k.slice(0, 6) + "…" + k.slice(-4) : "…"; }
  function paintAsrKeyState() {
    var st = $("v3ImportAsrKeyState"), sum = $("v3ImportAsrKeySummaryState");
    var own = asrKeyOwn(window), text, cls = "";
    if (!own) text = tr("studio.import.asrKeyShared");
    else if (asrKeyCheck && asrKeyCheck.pending) text = tr("studio.import.asrKeyChecking");
    else if (asrKeyCheck) { text = tr(asrKeyCheck.verdict.key) + " (" + asrKeyCheck.tail + ")"; cls = asrKeyCheck.verdict.ok ? "ok" : asrKeyCheck.verdict.ok === false ? "bad" : ""; }
    else text = tr("studio.import.asrKeyOwn") + " (" + maskKey(asrKey(window)) + ")";
    if (selectedAudioProvider() === "local" && own) {
      var lang = document.documentElement.lang;
      text += " · " + ({ru:"Компаньон не использует ключ Gemini",he:"Companion אינו משתמש במפתח Gemini",en:"Companion does not use the Gemini key"}[lang] || "Companion does not use the Gemini key");
    }
    if (st) { st.textContent = text; st.className = "v3-import-asr-key-state " + cls; }
    if (sum) { sum.textContent = own ? (cls === "bad" ? " — ✗" : cls === "ok" ? " — ✓" : " — " + tr("studio.import.asrKeySet")) : ""; }
  }
  async function checkAsrKey() {
    var k = asrKey(window), tts = "";
    try { tts = String(localStorage.getItem("v3.gcpTtsApiKey") || "").trim(); } catch (_) {}
    asrKeyCheck = { pending: true }; paintAsrKeyState();
    var status = 0;
    try {
      var r = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=1", { headers: { "x-goog-api-key": k }, cache: "no-store" });
      status = r.status;
    } catch (_) { status = 0; }
    if (asrKey(window) !== k) return;
    asrKeyCheck = { verdict: asrKeyVerdict({ status: status, sameAsTts: !!tts && tts === k }), tail: maskKey(k) };
    paintAsrKeyState(); paintWho();
  }
  function saveAsrKey() {
    var input = $("v3ImportAsrKey");
    if (!input || window.LiveKeySettings?.rejectAutofill(input)) return;
    var value=String(input.value || "").trim();
    if (!/^(?:AIza\S{16,}|AQ\.\S{7,})$/.test(value)) {
      var state=$("v3ImportAsrKeyState");
      if (state) {state.className="v3-import-asr-key-state bad";state.textContent=tr("classic.geminiKeyErrorFormat");}
      return;
    }
    asrKeySave(window, value);
    input.value = "";
    window.LiveKeySettings?.update();
    asrKeyCheck = { pending:true };
    paintWho();
    return checkAsrKey();
  }
  function clearAsrKey() {
    asrKeySave(window, "");
    window.LiveKeySettings?.update();
    asrKeyCheck = null;
    paintWho();
  }
  // Ф1.2c: one button — recognize, then the material task (its dialog names the title and the translator).
  async function transcribeAndMake() {
    var before = pending;
    await transcribeAudio();
    if (!pending || pending === before || pending.kind !== "audio") return false;
    await useTextAndPrepare();
    return true;
  }
  function setAudioYtField(url, keepCopy) {
    var field = $("v3ImportAudioYtUrl"), keep = $("v3ImportAudioKeepCopy");
    if (field) field.value = url || "";
    if (keep) keep.checked = !!keepCopy;
    onAudioYtChanged();
  }

  function persistRecognitionSoon() {
    clearTimeout(persistTimer);
    persistTimer = setTimeout(persistRecognition, 800);
  }

  function forgetRecognition() {
    clearTimeout(persistTimer);
    if (resumeStore) resumeStore.clear().catch(function () {});
    var host = $("v3ImportResumeHost");
    if (host) { host.hidden = true; host.textContent = ""; }
  }

  function clockOf(sec) {
    var s = Math.max(0, Math.round(Number(sec) || 0)), h = Math.floor(s / 3600);
    var mm = String(Math.floor(s % 3600 / 60)), ss = String(s % 60).padStart(2, "0");
    return h ? h + ":" + mm.padStart(2, "0") + ":" + ss : mm + ":" + ss;
  }

  // A picker needs a fresh click, so a failed check never opens one by itself: it offers a button.
  function pickResumeFile() {
    if (typeof window.showOpenFilePicker === "function") {
      return window.showOpenFilePicker({ id: "linguistpro-studio-media", multiple: false })
        .then(function (handles) {
          var handle = handles && handles[0];
          return handle ? handle.getFile().then(function (file) { return { file: file, handle: handle }; }) : null;
        })
        .catch(function () { return null; });
    }
    return new Promise(function (resolve) {
      var input = document.createElement("input");
      input.type = "file";
      input.accept = "audio/*,video/*,.m4a,.oga,.opus";
      input.onchange = function () { resolve(input.files && input.files[0] ? { file: input.files[0], handle: null } : null); };
      input.click();
    });
  }

  async function resumeFromRecord(record, ui) {
    var file = null, handle = record.fileHandle || null, check = null;
    if (handle && typeof handle.getFile === "function") {
      try {
        var permission = typeof handle.queryPermission === "function" ? await handle.queryPermission({ mode: "read" }) : "granted";
        if (permission !== "granted" && typeof handle.requestPermission === "function") permission = await handle.requestPermission({ mode: "read" });
        if (permission === "granted") file = await handle.getFile();
      } catch (_) { file = null; }
    }
    if (file) {
      ui.say("studio.import.resumeChecking");
      check = await window.StudioImportResume.verifyFile(record, file, window.MediaStore);
    }
    if (!check || !check.ok) { ui.askForFile(check ? "studio.import.resumeFileChanged" : "studio.import.resumePickFile"); return; }
    finishResume(record, file, handle, check.buf);
  }

  async function resumeWithPickedFile(record, ui) {
    var picked = await pickResumeFile();
    if (!picked) return;
    ui.say("studio.import.resumeChecking");
    var check = await window.StudioImportResume.verifyFile(record, picked.file, window.MediaStore);
    if (!check.ok) { ui.askForFile("studio.import.resumeWrongFile"); return; }
    finishResume(record, picked.file, picked.handle || record.fileHandle || null, check.buf);
  }

  function finishResume(record, file, handle, buf) {
    pendingAudio = window.StudioImportResume.restoreAudio(record, file, handle, buf);
    setAudioYtField(pendingAudio.ytLink || "", pendingAudio.ytKeepCopy);
    pending = record.pending;
    pending.landed = false;
    var host = $("v3ImportResumeHost");
    if (host) { host.hidden = true; host.textContent = ""; }
    open();
    showPreview(pending);
    var preview = $("v3ImportPreview");
    if (preview) preview.value = record.previewText;
    var info = $("v3ImportAudioInfo");
    if (info) info.hidden = false;
    renderAudioMeta();
    updateAudioActionLabel();
    renderMediaReadiness();
    showResumeBar(true);
    persistRecognition();
  }

  async function offerStoredRecognition() {
    var host = $("v3ImportResumeHost");
    if (!host || !resumeStore || pending) return;
    var record = await resumeStore.load();
    if (!window.StudioImportResume.usable(record)) { if (record) resumeStore.clear().catch(function () {}); return; }
    if (pending) return; // the owner started something while the record was loading
    var params = { name: record.name, duration: clockOf(record.durationSec) };
    var text = document.createElement("span");
    text.textContent = tr("studio.import.resumeStored", params);
    var note = document.createElement("span");
    note.className = "v3-import-resume-note";
    note.hidden = true;
    var go = document.createElement("button");
    go.type = "button"; go.className = "btn-primary";
    go.textContent = tr("studio.import.resumeContinue");
    var pick = document.createElement("button");
    pick.type = "button"; pick.className = "btn-secondary"; pick.hidden = true;
    pick.textContent = tr("studio.import.resumePickBtn");
    var drop = document.createElement("button");
    drop.type = "button"; drop.className = "btn-secondary";
    drop.textContent = tr("studio.import.resumeForget");
    var ui = {
      say: function (key) { note.textContent = tr(key, params); note.hidden = false; },
      askForFile: function (key) { note.textContent = tr(key, params); note.hidden = false; go.hidden = true; pick.hidden = false; pick.disabled = false; },
    };
    go.onclick = async function () {
      go.disabled = true;
      try { await resumeFromRecord(record, ui); } catch (_) { ui.askForFile("studio.import.resumePickFile"); }
      go.disabled = false;
    };
    pick.onclick = async function () {
      pick.disabled = true;
      try { await resumeWithPickedFile(record, ui); } catch (_) { ui.askForFile("studio.import.resumePickFile"); }
      pick.disabled = false;
    };
    drop.onclick = function () { forgetRecognition(); };
    host.replaceChildren(text, note, go, pick, drop);
    host.hidden = false;
  }

  // P5 — учебный материал прямо из ссылки: медиа не скачивается вовсе, транскрипт делает провайдер
  // по самой ссылке. Здесь только опознание ссылки и имя материала; смета и запуск — в диалоге
  // задачи, чтобы платный шаг не начинался без показанной цены.
  async function prepareFromYoutubeLink() {
    var raw = ($("v3ImportVideoUrl").value || "").trim();
    var target = window.YoutubeAsr && window.YoutubeAsr.canonicalize(raw);
    if (!target) { setStatus("studio.import.errNotVideoUrl"); return; }
    window.v3PendingYoutubeMaterial = { video_id: target.video_id, url: target.url, title: "" };
    // Имя материала берём у самого YouTube (oEmbed, без ключа и без плеера). Не вышло — не беда:
    // владелец увидит поле названия в диалоге и допишет сам, платный шаг от этого не зависит.
    try {
      var r = await fetch("https://www.youtube.com/oembed?format=json&url=" + encodeURIComponent(target.url));
      if (r.ok) {
        var info = await r.json();
        if (window.v3PendingYoutubeMaterial && window.v3PendingYoutubeMaterial.video_id === target.video_id) {
          window.v3PendingYoutubeMaterial.title = String(info.title || "").slice(0, 160);
          window.v3PendingYoutubeMaterial.author = String(info.author_name || "").slice(0, 160);
        }
      }
    } catch (_) {}
    try { await window.LearningMaterialTaskUI.start(); }
    finally { window.v3PendingYoutubeMaterial = null; }
  }

  // W2-S11: «→ В поле ввода» + сразу открыть модал пересказа (шорткат превью импорта).
  async function useTextAndRetell() {
    var t2 = ($("v3ImportPreview").value || "").trim();
    if (!t2) { setStatus("studio.import.errEmpty"); return; }
    var landed = await useText(); // штатное приземление С паспортом импорта (derivedFrom возьмёт его)
    // S12.5 T4: владелец мог отменить R11-подтверждение потерь — тогда в поле ввода ничего не
    // легло, и открывать модал пересказа не над чем.
    if (landed && window.StudioRetell) window.StudioRetell.openFromComposer();
  }

  // W2-S5a — Классификация URL: ссылка на YouTube уходит в ветку S5a, а НЕ в
  // /api/ingest/fetch-url — тот вернул бы либо EXTRACT_EMPTY, либо мусор из SPA-шелла (разведка
  // 2026-07-27).
  // W2-S5a.1 T2: explicit tabs cost a click (owner-accepted trade-off) — this compensates. A
  // YouTube link pasted into the ARTICLE field is rescued instead of sent to fetch-url: carry
  // the value into the Video tab's own field, switch there, explain why in the status line, then
  // mount exactly as the Video tab's own button (mountVideoFromField()) would.
  async function fetchUrlOrVideo() {
    var url = ($("v3ImportUrl").value || "").trim();
    if (!url) { setStatus("studio.import.errBadUrl"); return; }
    var vid = window.StudioYtPlayer && window.StudioYtPlayer.parseVideoId(url);
    if (!vid) return fetchUrl();
    var vf = $("v3ImportVideoUrl");
    if (vf) vf.value = url;
    switchTab("video");
    setStatus("studio.import.switchedToVideo");
    // IMPORTANT 3 (review 2026-07-27): fetchUrl() already disables #v3ImportUrlBtn for the
    // duration of its request (setBusy(true)/finally(false)) — mountVideo()'s create() is just
    // as async (real network + YouTube IFrame API boot) and was missing the same guard. Without
    // it, a second submit while the first create() is in flight races in: ytAdapter is still
    // null (mountVideo()'s own `if (ytAdapter)` destroy-guard hasn't been assigned yet), so BOTH
    // create() calls land in the same #v3ImportYtMount and whichever resolves first is silently
    // orphaned when the second overwrites `ytAdapter`. Disabling the button prevents the second
    // click from ever firing in the first place — same mechanism fetchUrl() already relies on.
    setBusy(true);
    try { await mountVideo(vid, url); }
    finally { setBusy(false); }
  }

  // W2-S5a.1 T2 — the Video tab's own button: mounts directly from #v3ImportVideoUrl, and
  // refuses a non-YouTube string with an honest error (studio.import.errNotVideoUrl) rather than
  // silently doing nothing.
  async function mountVideoFromField() {
    var url = ($("v3ImportVideoUrl").value || "").trim();
    if (!url) { setStatus("studio.import.errBadUrl"); return; }
    var vid = window.StudioYtPlayer && window.StudioYtPlayer.parseVideoId(url);
    if (!vid) { setStatus("studio.import.errNotVideoUrl"); return; }
    setBusy(true); setStatus(null);
    try { await mountVideo(vid, url); }
    finally { setBusy(false); }
  }

  // IMPORTANT 1 (whole-branch review 2026-07-28, FOUR rounds — see history below): YouTube's
  // captions module — the thing getOption("captions","tracklist") reads — can finish loading
  // around ANY player state transition, not on a fixed schedule and not only around PLAYING, and
  // can populate SILENTLY after a transition with no further event marking the moment it happens.
  // Only a genuine PLAYING observation (+ grace window, still empty) licenses concluding absence.
  // Four measurements shaped this function:
  //   1. task-8-report.md: a video with 64 real tracks read tracklist().length === 0 at onReady
  //      AND right after calling play(), populating ~300-500ms into REAL playback. v1 gated the
  //      one-shot upgrade on 'play' + a grace delay — reasonable, but ONLY handled the positive
  //      case fast; a video that BUFFERS (state 3, never reaching PLAYING) never fires 'play', so
  //      the upgrade never ran even though the tracklist was already populated. v2 added a bounded
  //      poll to catch that.
  //   2. Prod v3.11.251, immediately after v2 shipped: mounting iG9CE55wbtY and leaving it CUED
  //      (state 5, never pressed play) — the poll's OWN schedule exhausted, found nothing, and
  //      v2 treated that exhaustion as confirmation of absence. That video has 64 tracks including
  //      manual Hebrew. An empty tracklist means NOTHING until playback has actually had the
  //      chance to populate it — exhausting a timer is not that chance. v2 reintroduced the exact
  //      "тихий 0 ≠ реальный 0" trap this function exists to prevent, through a different door. v3
  //      fixed it by giving the poll and a play-gated check asymmetric authority (poll: upgrade
  //      only; play+grace: the only path allowed to conclude absence) — this part is unchanged.
  //   3. Prod v3.11.251 again, immediately after v3 shipped: pressed play, the player went to
  //      BUFFERING and STAYED there (currentTime stuck at 0) — 'play' fires only for state 1
  //      (PLAYING), never for state 3, so v3's ONLY upgrade-triggering event besides the bounded
  //      poll never fired. tracklist() had all 64 tracks while BUFFERING; the poll's four ticks
  //      had already run out (empty) in the window BEFORE play was pressed. The answer was sitting
  //      there, unread, because nothing re-checked after the state changed. v4 added "statechange"
  //      (studio-yt-player.js forwards EVERY YT.PlayerState transition, not only the three that
  //      already had named events) and one immediate re-check per transition.
  //   4. Prod v3.11.251 again, immediately after v4 shipped: mount at t=0 (ladder's four ticks all
  //      land empty — nothing has played yet), play pressed at t≈12s produces exactly ONE
  //      statechange (the transition INTO BUFFERING) — tracklist still empty at THAT instant.
  //      YouTube populated it a couple of seconds later, SILENTLY, no further transition (the
  //      player just sits in BUFFERING) — so v4's single immediate check at the moment of the
  //      event had nothing to find yet, and nothing checked again afterwards. tracklist() reached
  //      64 tracks and stayed unread.
  // v5 (this version) re-arms the SAME bounded ladder on every "statechange", not just one
  // immediate look — see armCaptionsPoll() below. The authority split from v3 is otherwise
  // UNCHANGED:
  //   - The bounded poll AND every "statechange" may ONLY ever UPGRADE the hint (write the moment
  //     tracklist() is non-empty) — neither can conclude absence. If the video is never played,
  //     the hint rests on "not reported yet" for as long as the dialog stays open — indefinitely.
  //   - Only a real 'play' event (PLAYING specifically), plus RE_CONFIRM_DELAY_MS grace, may
  //     conclude absence — because "playback genuinely started AND the captions module still
  //     reports nothing" is an actual observation, not a timeout. This is the ONLY place
  //     describeTracks(list, true) may be called with an EMPTY list.
  //   - Once upgraded, `upgraded` latches true — no later empty read, from any trigger, may
  //     downgrade a real tracklist back to pending or absence.
  //   - Still bounded, never an unconditional background loop: each arm is the same four capped
  //     ticks (CAPTIONS_POLL_DELAYS_MS), and a fresh arm always cancels any ladder already in
  //     flight first — two rapid state changes can never leave two ladders running at once.
  var CAPTIONS_POLL_DELAYS_MS = [1000, 3000, 6000, 10000]; // upgrade-only — see above
  var RE_CONFIRM_DELAY_MS = 800; // extra nudge after a real 'play' — YouTube's own captions module
                                  // measured populating ~300-500ms into real playback; this leaves
                                  // headroom before the ONLY check allowed to conclude absence.

  // W2-S5a.1 T3 — guided "how to fetch captions" instructions (id="v3ImportCaptionsHow" in the
  // markup, hidden by default). Shown once the embedded player has actually mounted (independent
  // of whether it has reported tracks yet — task-3-brief.md Step 2), hidden on close()/re-mount.
  // href is built ONLY from an id that passes VIDEO_ID_RE (the same shape StudioYtPlayer.
  // parseVideoId already validated) — never from a raw user-typed string.
  function showCaptionsHow(show, videoId) {
    var box = $("v3ImportCaptionsHow");
    var link = $("v3ImportOpenYt");
    var valid = !!show && typeof videoId === "string" && VIDEO_ID_RE.test(videoId);
    if (box) box.hidden = !valid;
    if (link) {
      if (valid) link.href = "https://www.youtube.com/watch?v=" + videoId;
      else link.removeAttribute("href");
    }
  }

  async function mountVideo(videoId, url) {
    var mount = $("v3ImportYtMount"), hint = $("v3ImportYtHint");
    pendingCaptions = pendingCaptions || {};
    pendingCaptions.video = { platform: "youtube", videoId: videoId, url: url };
    if (ytAdapter) { window.StudioYtPlayer.destroy(ytAdapter); ytAdapter = null; }
    clearCaptionsPoll(); // a fresh mount invalidates any previous video's still-running schedule
    mount.innerHTML = "";
    showCaptionsHow(false); // reset — a fresh mount attempt invalidates any previous video's link
    var cap = window.StudioYtPlayer.capability();
    if (!cap.supported) { mount.hidden = true; hint.textContent = tr("studio.import.captionsNoPlayer"); return; }
    mount.hidden = false;
    hint.textContent = tr("studio.import.captionsPlayerLoading");
    // W2-S5a.1 T3 (pre-existing race, flagged by task-2-report.md, fixed here): close() can run
    // while create()'s network + IFrame-API boot is still in flight. Without a guard, that stale
    // continuation would reassign the module-level ytAdapter and repaint #v3ImportYtHint after the
    // dialog is already gone. Same mechanism as the tryUpgrade() guard below (`ytAdapter !==
    // thisAdapter`) — captured BEFORE the await so it survives suspension across close()'s
    // mountGen++.
    var myGen = ++mountGen;
    try {
      var created = await window.StudioYtPlayer.create(mount, videoId);
      if (myGen !== mountGen) { window.StudioYtPlayer.destroy(created); return; } // superseded meanwhile
      ytAdapter = created;
      var thisAdapter = ytAdapter;
      var initialList = thisAdapter.tracklist();
      hint.textContent = describeTracks(initialList, /* confirmed */ false);
      showCaptionsHow(true, videoId);

      // T2-fix3 (whole-branch review — prod v3.11.251, gap found AFTER the T2-fix2 poll shipped):
      // `confirmAbsence` is the ONLY thing that may let this write an EMPTY, confirmed result.
      // The poll (below) always calls with confirmAbsence=false — it can only ever upgrade to a
      // POSITIVE result, never conclude absence. Only the 'play'-triggered check (further below)
      // calls with confirmAbsence=true, and only after real playback + a grace window. `upgraded`
      // makes this write AT MOST ONCE per mount either way.
      var upgraded = initialList.length > 0; // already informative — nothing left to poll for
      var tryUpgrade = function (confirmAbsence) {
        if (upgraded || ytAdapter !== thisAdapter) return; // done, or superseded meanwhile
        var list = thisAdapter.tracklist();
        if (list.length) {
          upgraded = true;
          clearCaptionsPoll();
          hint.textContent = describeTracks(list, /* confirmed */ true);
        } else if (confirmAbsence) {
          // Real playback started, grace window passed, tracklist is STILL empty — a genuine
          // observation, not a timeout. This is the only branch allowed to conclude "no captions".
          upgraded = true;
          clearCaptionsPoll();
          hint.textContent = describeTracks(list, /* confirmed */ true); // → captionsTracksNone
        }
        // else: empty AND not allowed to conclude absence — do nothing. The hint rests on "not
        // reported yet" for as long as it takes, even if that's forever (video never played).
      };
      // T2-fix5 (whole-branch review — fourth prod round): a single check per state change (fix4)
      // still missed the case measured live: mount at t=0 (ladder's four ticks all land empty —
      // nothing has played yet), play pressed at t≈12s → exactly ONE statechange (the transition
      // INTO BUFFERING), tracklist still empty at that instant, then YouTube populates it a couple
      // of seconds later SILENTLY — the player just sits in BUFFERING, no further transition, no
      // further event, nothing left to trigger a re-check. Fix: re-arm the SAME bounded ladder on
      // every statechange, not just take one immediate look. armCaptionsPoll() always cancels any
      // ladder already in flight (clearCaptionsPoll()) before scheduling a fresh one, so two rapid
      // triggers can never leave two ladders running — the second call's clear always wins before
      // either ladder's first tick (1s) could fire. Bounded, not unbounded: each arm is still
      // exactly the same four capped ticks: it costs nothing when nothing happens, and re-arms
      // only in response to a real event, never as an unconditional background loop.
      var armCaptionsPoll = function () {
        if (upgraded || ytAdapter !== thisAdapter) return; // nothing left to check for
        clearCaptionsPoll(); // cancel any ladder already in flight — never stack two
        CAPTIONS_POLL_DELAYS_MS.forEach(function (ms) {
          captionsPollTimers.push(setTimeout(function () { tryUpgrade(false); }, ms)); // upgrade-only, never
        });
      };
      armCaptionsPoll(); // the initial ladder, right after mount
      var onStateChange = function () {
        tryUpgrade(false); // an immediate look — the state change itself might already carry the answer
        armCaptionsPoll(); // AND re-arm — the answer may also arrive silently a few ticks later,
                            // with no further event of its own (the exact case above)
      };
      thisAdapter.addEventListener("statechange", onStateChange);
      var onPlay = function () {
        thisAdapter.removeEventListener("play", onPlay); // one real confirmation is enough as a trigger
        setTimeout(function () { tryUpgrade(true); }, RE_CONFIRM_DELAY_MS); // the ONLY confirmAbsence=true call
      };
      thisAdapter.addEventListener("play", onPlay);
    } catch (e) {
      if (myGen !== mountGen) return; // dialog closed / a newer mount started while we awaited
      mount.hidden = true;
      hint.textContent = tr(e && e.code === "YT_EMBED_DENIED"
        ? "studio.import.captionsEmbedDenied" : "studio.import.captionsNoPlayer");
    }
  }

  // R9: сообщаем, ЧТО есть у ролика — это свидетельство о дорожках, а не о принесённом файле.
  // `confirmed` is moot when `list` is non-empty (a real track IS its own confirmation, regardless
  // of how it was found — poll or play). `confirmed=true` with an EMPTY list is a claim of genuine
  // absence — mountVideo() must only ever make that specific call from its play-triggered check
  // (real playback + grace window), NEVER from the bounded poll (which may only upgrade, never
  // conclude absence — see IMPORTANT 1 above mountVideo()). An empty list with confirmed=false
  // means "not reported yet", and may rest that way indefinitely if the video is never played.
  function describeTracks(list, confirmed) {
    var r = chooseTrackHint(list, confirmed);
    // Bug (whole-branch review 2026-07-28, MINOR): `r.langs ? {...} : null` treated an EMPTY
    // string the same as "no langs field at all" — t()'s {param} replace() is skipped entirely
    // when params is null, so an all-nameless track list leaked the literal "{langs}" into the
    // UI. `.langs` is only ever present (possibly "") on the NoHe branch, so testing `!== undefined`
    // distinguishes "this key has no {langs} placeholder" from "it does, and it's empty".
    var msg = tr(r.key, r.langs !== undefined ? { langs: r.langs } : null);
    if (r.more) {
      var locale = (typeof window.appGetLocale === "function") ? window.appGetLocale() : "ru";
      var cat = pluralCategory(r.more, locale); // "one" | "few" | "many" — see pluralCategory()
      var moreKey = "studio.import.captionsTracksMore" + cat[0].toUpperCase() + cat.slice(1);
      msg += "\n" + tr(moreKey, { n: r.more });
    }
    return msg;
  }

  function acceptCaptions(parsed, origin, fileName, rawSource, decoding) {
    if (!parsed.ok) { setStatus(errKey(parsed.error_code)); return; }
    pendingCaptions = pendingCaptions || {};
    pendingCaptions.parsed = parsed;
    pendingCaptions.origin = origin;
    pendingCaptions.fileName = fileName || null;
    pendingCaptions.rawSource = rawSource == null ? null : String(rawSource);
    // O-095: only a chosen file has bytes; paste and companion tracks are text already.
    pendingCaptions.decoding = decoding || null;
    var warn = [];
    if (parsed.kindHint === "auto") warn.push("AUTO_CAPTIONS");
    if (parsed.droppedHeadings > 0) warn.push("HEADINGS_DROPPED");
    if (decoding && decoding.detected_by === "unrecognized") warn.push("ENCODING_UNRECOGNIZED");
    showPreview({
      kind: "captions", source: fileName || tr("studio.import.captionsSourcePaste"),
      method: origin === "file" ? "captions-file" : "captions-panel", model: null,
      warnings: warn,
      text: parsed.segments.map(function (s) { return s.text; }).join("\n"),
    });
    renderCaptionsEncoding();
    if (captionsTranslation) measureTranslation();
    // Media already chosen stays (a conversion is expensive), but is checked against these cues.
    if (captionsMedia && captionsMedia.media && window.SubtitleMediaAttach) {
      captionsMedia.check = window.SubtitleMediaAttach.durationCheck(parsed.segments, captionsMedia.media.durationSec);
    }
    renderCaptionsMedia();
  }

  // O-095: the file's code page is named next to its source, and another one can be chosen
  // when the text still looks wrong; the retained bytes are decoded again, nothing is re-read.
  function renderCaptionsEncoding() {
    var prov = $("v3ImportProv"), decoding = pendingCaptions && pendingCaptions.decoding;
    if (!prov || !decoding || !window.SubtitleTextDecode) return;
    var label = document.createElement("label");
    label.className = "v3-import-encoding";
    label.appendChild(document.createTextNode(" · " + tr("studio.import.captionsEncodingLabel") + " "));
    var select = document.createElement("select");
    select.id = "v3ImportCaptionsEncoding";
    window.SubtitleTextDecode.ENCODINGS.forEach(function (encoding) {
      var option = document.createElement("option");
      option.value = encoding;
      option.textContent = encoding === decoding.encoding && decoding.detected_by !== "chosen"
        ? tr("studio.import.captionsEncodingAuto", { encoding: encoding }) : encoding;
      select.appendChild(option);
    });
    select.value = decoding.encoding;
    select.addEventListener("change", function () { redecodeCaptions(select.value); });
    label.appendChild(select);
    if (decoding.visualPunctuationLines > 0) {
      label.appendChild(document.createTextNode(" · " + tr("studio.import.captionsVisualOrderFixed", { lines: decoding.visualPunctuationLines })));
    }
    prov.appendChild(label);
  }

  function parseCaptionsFileText(text) {
    var SMC = window.SubtitleMaterialCore;
    var opts = { fps: captionsFps || mediaFps() || undefined, keepEnd: true };
    if (SMC && typeof SMC.normalizeVisualPunctuation === "function") opts.normalizeCueLines = SMC.normalizeVisualPunctuation;
    return window.CaptionsParse.parse(text, opts);
  }

  var pendingCaptionsFileBytes = null;
  function acceptCaptionsBytes(bytes, fileName, encoding) {
    pendingCaptionsFileBytes = { bytes: bytes, name: fileName };
    var decoded = window.SubtitleTextDecode.decodeSubtitleBytes(bytes, encoding ? { encoding: encoding } : undefined);
    var parsed = parseCaptionsFileText(decoded.text);
    renderCaptionsFps(parsed.error_code === "CAPTIONS_NEEDS_FPS");
    var decoding = { bytes: bytes, encoding: decoded.encoding, detected_by: decoded.detected_by,
      visualPunctuationLines: parsed.visualPunctuationLines || 0 };
    // O-099: the file's hash names it to the Companion's speech check and to the passport.
    decoding.shaPromise = bytesSha256(bytes).then(function (sha) { decoding.sha256 = sha; return sha; });
    acceptCaptions(parsed, "file", fileName, decoded.text, decoding);
  }

  // ── O-096: media for a material built from a subtitle file ────────────────────────────────
  // {kind:"local"|"youtube", state:"preparing"|"ready"|"failed", promise, media, video, check,
  //  error, abort, fileName}. Chosen while the subtitles are on screen; useText() waits for it.
  var captionsMedia = null;

  function captionsMediaEligible() {
    return !!(pending && pending.kind === "captions" && pendingCaptions && pendingCaptions.parsed &&
      (pendingCaptions.origin === "file" || pendingCaptions.origin === "paste") &&
      // A video mounted in the Video tab already belongs to these captions.
      !(pendingCaptions.video && !captionsMedia));
  }

  function setCaptionsMediaStatus(text, state) {
    var node = $("v3ImportCaptionsMediaStatus");
    if (!node) return;
    node.textContent = text || "";
    node.dataset.state = state || "";
  }

  // O-099: what the Companion heard, said plainly; only "correctable" will move rows.
  function captionsSyncText(sync) {
    var m = window.SubtitleMediaAttach && window.SubtitleMediaAttach.syncMessage(sync);
    if (!m) return "";
    var params = Object.assign({}, m.params || {}, m.directionKey ? { direction: tr(m.directionKey) } : {});
    return " " + tr(m.key, params);
  }

  function captionsMediaCheckText(check) {
    if (!check || check.status !== "subtitles_outrun_media") return "";
    return " " + tr("studio.import.captionsMediaOutrun", { subs: clockOf(check.subtitle_end_sec), media: clockOf(check.media_sec) });
  }

  function renderCaptionsMedia() {
    var host = $("v3ImportCaptionsMedia");
    if (!host) return;
    host.hidden = !captionsMediaEligible();
    if (host.hidden) return;
    var busy = !!(captionsMedia && captionsMedia.state === "preparing");
    ["v3ImportCaptionsMediaLocal", "v3ImportCaptionsMediaYt", "v3ImportCaptionsMediaUrl", "v3ImportCaptionsMediaLite"].forEach(function (id) {
      var node = $(id); if (node) node.disabled = busy;
    });
    var remove = $("v3ImportCaptionsMediaRemove");
    if (remove) {
      remove.hidden = !captionsMedia;
      remove.textContent = tr(busy ? "studio.import.captionsMediaCancel" : "studio.import.captionsMediaRemove");
    }
    if (!busy) { var bar = $("v3ImportCaptionsMediaProgress"); if (bar) bar.hidden = true; }
    var tbtn = $("v3ImportCaptionsTranslationBtn"); if (tbtn) tbtn.disabled = captionsTableWorking;
    renderCaptionsTranslation();
    try { renderBuildProvider(); } catch (_) {}
    if (!captionsMedia) { setCaptionsMediaStatus(tr("studio.import.captionsMediaNone")); return; }
    if (captionsMedia.state === "failed") {
      setCaptionsMediaStatus(tr("studio.import.captionsMediaFailed", { name: captionsMedia.fileName || "",
        code: (captionsMedia.error || "MEDIA_FAILED") + (captionsMedia.errorDetail ? " · " + captionsMedia.errorDetail : "") }), "error");
    } else if (captionsMedia.state === "ready" && captionsMedia.kind === "youtube") {
      setCaptionsMediaStatus(tr("studio.import.captionsMediaYtReady", { id: captionsMedia.video.videoId }));
    } else if (captionsMedia.state === "ready") {
      var m = captionsMedia.media;
      var outrun = captionsMedia.check && captionsMedia.check.status === "subtitles_outrun_media";
      setCaptionsMediaStatus(tr("studio.import.captionsMediaReady", {
        name: captionsMedia.fileName, size: window.MediaReadiness.humanBytes(m.sizeBytes),
        duration: m.durationSec ? clockOf(m.durationSec) : "?",
      }) + (m.renditions ? " " + tr("studio.import.captionsMediaLiteMade") : "")
        + (m.lite_error ? " " + tr("studio.import.captionsMediaLiteFailed", { code: m.lite_error.code + (m.lite_error.detail ? " · " + m.lite_error.detail : "") }) : "")
        + (m.audio ? " " + tr("studio.import.captionsMediaAudioPicked", { language: languageName(m.audio.language) }) : "")
        + captionsMediaCheckText(captionsMedia.check) + captionsSyncText(m.subtitleSync),
        outrun || (m.subtitleSync && m.subtitleSync.status === "needs_review") ? "warn" : "");
    }
  }

  var CAPTIONS_MEDIA_STEPS = { upload: 0.1, probe: 0.15, video: 0.7, store: 0.85, lite: 0.95, sync: 1 };
  function captionsMediaProgress(step, p) {
    if (!captionsMedia || captionsMedia.state !== "preparing") return;
    var bar = $("v3ImportCaptionsMediaProgress");
    var keys = Object.keys(CAPTIONS_MEDIA_STEPS), at = keys.indexOf(step);
    var from = at > 0 ? CAPTIONS_MEDIA_STEPS[keys[at - 1]] : 0, to = CAPTIONS_MEDIA_STEPS[step] || 1;
    var share = p && Number(p.total) > 0 ? Math.max(0, Math.min(1, Number(p.done) / Number(p.total))) : 0;
    if (bar) { bar.hidden = false; bar.value = Math.round((from + (to - from) * share) * 100); }
    setCaptionsMediaStatus(tr("studio.import.captionsMediaStep_" + step, { name: captionsMedia.fileName }));
  }

  function resetCaptionsMedia() {
    if (captionsMedia && captionsMedia.abort) { try { captionsMedia.abort.abort(); } catch (_) {} }
    if (captionsMedia && pendingCaptions) {
      if (captionsMedia.kind === "youtube") delete pendingCaptions.video;
      delete pendingCaptions.media;
    }
    captionsMedia = null;
  }

  function onCaptionsMediaChosen(ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (!file || !captionsMediaEligible()) return;
    resetCaptionsMedia();
    var A = window.SubtitleMediaAttach;
    var video = A.isVideoFile(file);
    if (video && !window.LocalAsrClient.getPairingToken()) {
      captionsMedia = { kind: "local", state: "failed", fileName: file.name, error: "COMPANION_REQUIRED" };
      renderCaptionsMedia();
      setCaptionsMediaStatus(tr("studio.import.captionsMediaNeedsCompanion"), "error");
      return;
    }
    if (video) localAsrClient = localAsrClient || new window.LocalAsrClient.Client();
    var entry = { kind: "local", state: "preparing", fileName: file.name,
      abort: typeof AbortController === "function" ? new AbortController() : null };
    captionsMedia = entry;
    renderCaptionsMedia();
    entry.promise = A.prepareLocalMedia({
      file: file, client: video ? localAsrClient : null, importer: window.SubtitleMaterialImport,
      readiness: window.MediaReadiness, store: window.MediaStore,
      lite: !!($("v3ImportCaptionsMediaLite") && $("v3ImportCaptionsMediaLite").checked),
      signal: entry.abort ? entry.abort.signal : undefined,
      sha256: async function (buffer) {
        var digest = await crypto.subtle.digest("SHA-256", buffer);
        return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
      },
      probeDuration: probeAudioDuration,
      onStep: captionsMediaProgress,
      syncInput: async function () {
        var d = pendingCaptions && pendingCaptions.decoding, heb = hebrewFileCues();
        var sha = d && (d.sha256 || (d.shaPromise && await d.shaPromise));
        return sha && heb.ok ? { sha256: sha, cueStarts: heb.cues.map(function (c) { return c.start; }) } : null;
      },
    }).then(function (media) {
      if (captionsMedia !== entry) return;
      entry.state = "ready";
      entry.media = media;
      entry.check = A.durationCheck(pendingCaptions && pendingCaptions.parsed && pendingCaptions.parsed.segments, media.durationSec);
      renderCaptionsMedia();
    }, function (error) {
      if (captionsMedia !== entry) return;
      entry.state = "failed";
      entry.error = (error && (error.code || error.message)) || "MEDIA_FAILED";
      entry.errorDetail = error && error.detail || null;
      renderCaptionsMedia();
    });
  }

  function attachCaptionsYoutube() {
    if (!captionsMediaEligible()) return;
    var field = $("v3ImportCaptionsMediaUrl"), url = String(field && field.value || "").trim();
    var videoId = window.StudioYtPlayer && window.StudioYtPlayer.parseVideoId(url);
    if (!videoId || !VIDEO_ID_RE.test(videoId)) {
      setCaptionsMediaStatus(tr("studio.import.captionsMediaYtInvalid"), "error");
      return;
    }
    resetCaptionsMedia();
    // The person states which video these subtitles belong to; the passport says so.
    captionsMedia = { kind: "youtube", state: "ready",
      video: { platform: "youtube", videoId: videoId, url: "https://www.youtube.com/watch?v=" + videoId, binding: "owner-asserted" } };
    renderCaptionsMedia();
  }

  function detachCaptionsMedia() {
    resetCaptionsMedia();
    renderCaptionsMedia();
  }

  // Called by useText() for a captions import: waits for a preparation still running and puts
  // the chosen media into the passport. false = the person chose not to continue.
  async function settleCaptionsMedia() {
    var entry = captionsMedia;
    if (!entry || !pendingCaptions || (pendingCaptions.origin !== "file" && pendingCaptions.origin !== "paste")) return true;
    if (entry.state === "preparing") {
      setStatus("studio.import.captionsMediaWaiting");
      try { await entry.promise; } catch (_) {}
      if (captionsMedia !== entry) return false;
    }
    if (entry.state === "failed") {
      return window.confirm(tr("studio.import.captionsMediaFailedConfirm", { code: entry.error || "MEDIA_FAILED" }));
    }
    if (entry.check && entry.check.status === "subtitles_outrun_media" &&
        !window.confirm(tr("studio.import.captionsMediaOutrunConfirm", { subs: clockOf(entry.check.subtitle_end_sec), media: clockOf(entry.check.media_sec) }))) {
      return false;
    }
    if (entry.kind === "youtube") pendingCaptions.video = entry.video;
    else {
      var m = entry.media;
      pendingCaptions.media = { opfsPath: m.opfsPath, sha256: m.sha256, mime: m.mime, sizeBytes: m.sizeBytes,
        durationSec: m.durationSec, originalName: m.originalName, compatibility: m.compatibility, renditions: m.renditions };
      // The speech check is about the file it was given; another file chosen since is unchecked.
      var fileSha = pendingCaptions.decoding && pendingCaptions.decoding.sha256;
      if (m.subtitleSync && m.subtitleSync.subtitle_sha256 && m.subtitleSync.subtitle_sha256 === fileSha) {
        pendingCaptions.subtitleSync = m.subtitleSync;
        pendingCaptions.subtitleTrackSha256 = fileSha;
        pendingCaptions.sourceSha256 = m.subtitleSync.source_sha256 || undefined;
        pendingCaptions.audioStreamIndex = m.subtitleSync.audio_stream_index;
      } else if (m.subtitleSync) {
        pendingCaptions.subtitleSync = { schema: "subtitle-speech-sync-v1", status: "unverified", apply_offset_ms: 0, reason: "subtitle_file_changed" };
      }
      pendingCaptions.mediaAttachment = { v: 1, method: m.compatibility ? "companion-prepared" : "stored-as-is",
        source_sha256: m.source_sha256 || null, audio_stream: m.audio || null, duration_check: entry.check || null,
        lite: m.renditions ? "made" : (m.lite_error ? { failed: m.lite_error } : (m.lite_requested ? "unavailable" : "not_requested")) };
    }
    return true;
  }

  // ── O-097/O-098: translation file and frame rate for subtitle files ─────────────────────────
  // {fileName, bytes, encoding, detected_by, text, cues, sha256, language, format, coverage, error}
  var captionsTranslation = null;
  var captionsFps = null; // chosen for MicroDVD files that do not declare it

  function bytesSha256(bytes) {
    return crypto.subtle.digest("SHA-256", bytes).then(function (digest) {
      return Array.from(new Uint8Array(digest)).map(function (b) { return b.toString(16).padStart(2, "0"); }).join("");
    });
  }

  function mediaFps() {
    var m = captionsMedia && captionsMedia.media, fps = m && m.compatibility && m.compatibility.codec_summary && Number(m.compatibility.codec_summary.fps);
    return fps > 0 ? fps : null;
  }

  function cueOptions(withVisualOrder) {
    var SMC = window.SubtitleMaterialCore, opts = { fps: captionsFps || mediaFps() || undefined };
    if (withVisualOrder && SMC && typeof SMC.normalizeVisualPunctuation === "function") opts.normalizeCueLines = SMC.normalizeVisualPunctuation;
    return opts;
  }

  // The subtitle file's own cues (not the merged preview lines), with ends, for rows by time.
  function hebrewFileCues() {
    if (!pendingCaptions || pendingCaptions.rawSource == null) return { ok: false, error_code: "CAPTIONS_EMPTY", cues: [] };
    return window.CaptionsParse.parseCues(pendingCaptions.rawSource, cueOptions(true));
  }

  function captionsTranslationUsable() {
    return !!(captionsTranslation && captionsTranslation.cues && captionsTranslation.cues.length && pending &&
      pending.kind === "captions" && pendingCaptions && (pendingCaptions.origin === "file" || pendingCaptions.origin === "paste"));
  }

  function measureTranslation() {
    var SMC = window.SubtitleMaterialCore, t = captionsTranslation;
    if (!t || !t.cues || !SMC) return;
    var heb = hebrewFileCues();
    t.coverage = heb.ok ? SMC.alignTranslation(heb.cues, t.cues).coverage : null;
  }

  function parseTranslation() {
    var t = captionsTranslation, SMC = window.SubtitleMaterialCore;
    var decoded = window.SubtitleTextDecode.decodeSubtitleBytes(t.bytes, t.chosenEncoding ? { encoding: t.chosenEncoding } : undefined);
    t.encoding = decoded.encoding; t.detected_by = decoded.detected_by; t.text = decoded.text;
    var parsed = window.CaptionsParse.parseCues(decoded.text, cueOptions(false));
    t.format = parsed.format || null; t.error = parsed.ok ? null : parsed.error_code; t.cues = parsed.ok ? parsed.cues : null;
    // A file names no language: it is read from the script, and the passport says so.
    t.script = parsed.ok && SMC ? SMC.detectScriptLanguage(parsed.cues.map(function (c) { return c.text; }).join(" ")) : null;
    t.language = ({ cyrillic: "ru", latin: "en", ar: "ar", he: "he" })[t.script] || null;
    measureTranslation();
  }

  function onCaptionsTranslationChosen(ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (!file || !captionsMediaEligible()) return;
    if (file.size > MAX_FILE_BYTES) { setStatus("studio.import.errTooLarge"); return; }
    file.arrayBuffer().then(function (buffer) {
      var bytes = new Uint8Array(buffer);
      captionsTranslation = { fileName: file.name, bytes: bytes };
      parseTranslation();
      return bytesSha256(bytes).then(function (sha) { if (captionsTranslation && captionsTranslation.bytes === bytes) captionsTranslation.sha256 = sha; });
    }).then(renderCaptionsMedia, function () { setStatus("studio.import.errGeneric"); });
  }

  function detachCaptionsTranslation() {
    captionsTranslation = null;
    renderCaptionsMedia();
  }

  function chooseCaptionsFps(value) {
    captionsFps = Number(value) > 0 ? Number(value) : null;
    var decoding = pendingCaptions && pendingCaptions.decoding;
    if (pendingCaptionsFileBytes) acceptCaptionsBytes(pendingCaptionsFileBytes.bytes, pendingCaptionsFileBytes.name, decoding && decoding.detected_by === "chosen" ? decoding.encoding : null);
    if (captionsTranslation) parseTranslation();
    renderCaptionsMedia();
  }

  function renderCaptionsFps(needed) {
    var box = $("v3ImportCaptionsFps"), select = $("v3ImportCaptionsFpsSelect");
    if (!box) return;
    box.hidden = !needed && !captionsFps;
    if (select && captionsFps) select.value = String(captionsFps);
  }

  function renderCaptionsTranslation() {
    var status = $("v3ImportCaptionsTranslationStatus"), remove = $("v3ImportCaptionsTranslationRemove");
    var t = captionsTranslation;
    if (remove) remove.hidden = !t;
    if (!status) return;
    status.dataset.state = "";
    if (!t) { status.textContent = tr("studio.import.captionsTranslationNone"); return; }
    if (t.error) {
      status.textContent = tr(t.error === "CAPTIONS_NEEDS_FPS" ? "studio.import.captionsNeedsFps" : "studio.import.captionsTranslationUnreadable", { name: t.fileName, code: t.error });
      status.dataset.state = "error";
      if (t.error === "CAPTIONS_NEEDS_FPS") renderCaptionsFps(true);
      return;
    }
    // 99.7% must not read as 100%: two rows without a pair are worth seeing.
    var pct = t.coverage == null ? "?" : String(Math.floor(t.coverage * 1000) / 10);
    var text = tr("studio.import.captionsTranslationReady", { name: t.fileName, language: languageName(t.language),
      encoding: t.encoding, cues: t.cues.length, coverage: pct });
    if (t.language === "he") { text += " " + tr("studio.import.captionsTranslationSameLanguage"); status.dataset.state = "warn"; }
    else if (t.coverage != null && t.coverage < 0.85) { text += " " + tr("studio.import.captionsTranslationLow", { coverage: pct }); status.dataset.state = "warn"; }
    status.textContent = text;
  }

  // O-097: the table is built from the two files by time, exactly as from a film's own tracks
  // (rows by sentence, translation by overlap, speech language by the translation's marks), the
  // Companion vocalizes it, Dicta gives a second opinion; no paid translation.
  // O-103 (owner, 2026-10-18): the two files become rows here, at once; the rest is the same task
  // every material goes through — named, saved, bound, packaged, resumable — and its table stage
  // is vocalization (vocalizeSubtitleRows). No build runs blind behind a closed dialog.
  var captionsTableWorking = false;
  async function buildCaptionsFileTable() {
    var SMC = window.SubtitleMaterialCore, t = captionsTranslation;
    if (captionsTableWorking || !captionsTranslationUsable() || !SMC) return false;
    if (!window.LearningMaterialTaskUI || typeof window.LearningMaterialTaskUI.start !== "function") return false;
    var preview = String(($("v3ImportPreview") || {}).value || "").trim();
    var original = pendingCaptions.parsed.segments.map(function (seg) { return seg.text; }).join("\n").trim();
    if (preview !== original && !window.confirm(tr("studio.import.captionsTableEditedConfirm"))) return false;
    if (!window.LocalAsrClient.getPairingToken()) { setStatus("studio.import.captionsTableNeedsCompanion"); return false; }
    if (!(await settleCaptionsMedia())) return false;
    var heb = hebrewFileCues();
    if (!heb.ok) { setStatus(errKey(heb.error_code)); return false; }
    captionsTableWorking = true;
    try {
      var textCues = heb.cues, translationCues = t.cues;
      var verdicts = SMC.speechLanguage(textCues, { translationCues: translationCues, targetLanguage: "he" });
      var alignment = SMC.alignTranslation(textCues, translationCues);
      var rows = SMC.buildRows({ textCues: textCues, speechLanguage: verdicts, translation: alignment, translationCues: translationCues });
      if (!rows.length) { setStatus("studio.import.errCaptionsEmpty"); return false; }
      var decoding = pendingCaptions.decoding || {};
      var textSha = decoding.bytes ? await bytesSha256(decoding.bytes) : null;
      var tableRows = SMC.buildTableRows(rows, {
        textTrackIndex: null, textTrackSha256: textSha, translationTrackIndex: null, translationTrackSha256: t.sha256 || null,
        language: "he", translationLanguage: t.language || subtitleTranslationLanguage(),
      });
      var prev = pendingCaptions, translated = tableRows.filter(function (row) { return String(row.ru || "").trim(); }).length;
      var translationFile = { v: 1, name: t.fileName, sha256: t.sha256 || null, encoding: t.encoding,
        encoding_detected_by: t.detected_by, format: t.format, language: t.language, language_basis: "script", script: t.script, cues: t.cues.length,
        coverage: Math.round(alignment.coverage * 1000) / 1000, rows_translated: translated, rows: tableRows.length,
        fps: (t.format === "microdvd" || prev.parsed.format === "microdvd") ? (captionsFps || mediaFps()) : undefined };
      pendingCaptions = {
        parsed: { ok: true, format: prev.parsed.format, kindHint: "subtitle-file", rolling: false, language: "he",
          droppedHeadings: 0, warnings: [],
          segments: rows.map(function (row, index) { return { i: index, start: row.start, end: row.end, text: row.text }; }) },
        origin: "subtitle-file-table", fileName: prev.fileName, rawSource: prev.rawSource, decoding: prev.decoding,
        subtitleTrackSha256: textSha, visualPunctuationLines: heb.visualPunctuationLines || 0,
        // One row is one segment, as for film tracks; the raw file stays as evidence (rawSource).
        segmentsAreFinalRows: true,
        media: prev.media, video: prev.video, mediaAttachment: prev.mediaAttachment,
        subtitleSync: prev.subtitleSync || { schema: "subtitle-speech-sync-v1", status: "unverified", apply_offset_ms: 0, reason: "external_subtitle_file" },
        sourceSha256: prev.sourceSha256, audioStreamIndex: prev.audioStreamIndex,
        translationFile: translationFile,
      };
      showPreview({ kind: "captions", source: prev.fileName, method: "subtitle-file-table", model: null, warnings: [],
        text: rows.map(function (row) { return row.text; }).join("\n") });
      // Lands the text and the media package (the import dialog closes), then the task takes over.
      if (!await useText(false, true)) return false;
      var landed = pending;
      // The rows ride in the task journal with their per-row provenance, so a reload resumes them.
      var mediaName = prev.media && prev.media.originalName;
      await window.LearningMaterialTaskUI.start(undefined, {
        inputPatch: { provider: "subtitle-files", model: null,
          // A film is named by its file, not by its first spoken line.
          title: titleFromFileName(mediaName) || titleFromFileName(prev.fileName) || undefined,
          subtitle_table: { rows: tableRows, translation_file: translationFile } },
        onCreated: function () { if (landed) landed.landed = true; forgetRecognition(); },
      });
      return true;
    } catch (error) {
      setStatus("studio.import.subtitlePlanFailed", { code: (error && (error.code || error.message)) || "SUBTITLE_TABLE_FAILED" });
      return false;
    } finally {
      captionsTableWorking = false;
    }
  }

  // "Mivtza.Savta.DVDRip.XviD.640x480.Hebrew.srt" → "Mivtza Savta": release tags end the title.
  var RELEASE_TAG = /^(dvdrip|dvd|xvid|divx|x264|x265|h264|h265|hevc|hdtv|web|webrip|web-dl|bluray|brrip|bdrip|hdrip|nf|amzn|\d{3,4}p|\d+x\d+|hebrew|heb|rus|russian|eng|english|\d+cd|subs?)$/i;
  function titleFromFileName(name) {
    var base = String(name || "").replace(/\.[a-z0-9]{2,4}$/i, "");
    if (!base) return "";
    var words = base.split(/[._\s]+/).filter(Boolean), out = [];
    for (var i = 0; i < words.length; i++) { if (RELEASE_TAG.test(words[i])) break; out.push(words[i]); }
    return out.join(" ").trim().slice(0, 160);
  }

  // The table stage of a subtitle-files task: the Companion vocalizes the prepared rows and, with
  // the consent given in the task dialog, Dicta gives its second opinion on doubtful words.
  async function vocalizeSubtitleRows(subtitleTable, options) {
    var opts = options || {}, say = typeof opts.onProgress === "function" ? opts.onProgress : function () {};
    var rows = (subtitleTable && subtitleTable.rows) || [];
    if (!rows.length) throw Object.assign(new Error("TASK_TABLE_INCOMPLETE"), { code: "TASK_TABLE_INCOMPLETE" });
    if (!window.LocalAsrClient || !window.LocalAsrClient.getPairingToken()) {
      throw Object.assign(new Error("COMPANION_REQUIRED"), { code: "COMPANION_REQUIRED" });
    }
    localAsrClient = localAsrClient || new window.LocalAsrClient.Client();
    var total = rows.filter(function (row) { return /[א-ת]/.test(String(row.he || "")); }).length;
    say("niqqud", 0, total);
    var derived = await window.SubtitleMaterialVocalization.enrich(rows, {
      client: localAsrClient,
      transliterate: window.LocalTranslit.transliterateWithProfile,
      translitProfile: opts.translitProfile || "learner-latin",
      onProgress: function (done, all) { say("niqqud", done, all); },
      signal: opts.signal,
    });
    var P = window.NiqqudPlausibility;
    var suspects = P && typeof P.scanRows === "function" ? P.scanRows(derived.rows) : [];
    var words = suspects.reduce(function (sum, x) { return sum + x.words.length; }, 0);
    if (words) say("dicta", 0, words);
    var material = { dictaConsent: !!(subtitleTable && subtitleTable.dicta_consent), cancelRequested: false, niqqudCheckNote: null };
    var checked = await secondOpinionForDoubtfulWords(material, derived.rows, opts.signal, function () {}, function () {});
    if (words) say("dicta", words, words);
    return { rows: checked, note: material.niqqudCheckNote, warnings: derived.warnings || [] };
  }

  function redecodeCaptions(encoding) {
    var decoding = pendingCaptions && pendingCaptions.decoding;
    if (!decoding || !decoding.bytes) return;
    acceptCaptionsBytes(decoding.bytes, pendingCaptions.fileName, encoding);
  }

  function remoteAcquisitionPassport(acquired) {
    var source = acquired.source || {}, option = acquired.option || {}, receipt = acquired.receipt || {};
    return {
      v: 1,
      provider: "youtube",
      source: { video_id: source.video_id || null, canonical_url: source.canonical_url || null,
                title: source.title || null, duration_seconds: source.duration_seconds || null },
      selection: { id: option.id || null, kind: option.kind || null, quality: option.quality || null,
                   container: option.container || null, has_audio: option.has_audio === true,
                   format_ids: (option.format_ids || []).slice() },
      rights_basis: { kind: "rights_holder_permission" },
      output_sha256: receipt.output_sha256 || (acquired.stored && acquired.stored.sha256) || null,
      output_size_bytes: receipt.output_size_bytes || (acquired.stored && acquired.stored.sizeBytes) || null,
      worker_runtime: receipt.worker_runtime || null,
      device_receipt: { stored_in_studio_opfs: receipt.stored_in_studio_opfs === true,
                        owner_saved_copy: receipt.owner_saved_copy === true,
                        deletion_receipt: receipt.deletion_receipt || null },
    };
  }

  async function acceptRemoteAcquisition(acquired) {
    if (!acquired || !acquired.stored || !acquired.receipt || !acquired.option) throw new Error("REMOTE_ACQUISITION_INVALID");
    var path = acquired.stored.opfsPath, file = await window.MediaStore.readMedia(path);
    if (!file) throw new Error("REMOTE_ACQUISITION_FILE_MISSING");
    var sha = String(acquired.receipt.output_sha256 || "").toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(sha) || sha !== String(acquired.stored.sha256 || "").toLowerCase()) throw new Error("REMOTE_ACQUISITION_SHA_MISMATCH");
    if (Number(file.size) !== Number(acquired.receipt.output_size_bytes)) throw new Error("REMOTE_ACQUISITION_SIZE_MISMATCH");
    var option = acquired.option, isVideo = option.kind === "video", mime = acquired.stored.mimeType || (isVideo ? "video/mp4" : "audio/mp4");
    var readiness = isVideo ? {
      outcome: "READY", state: "COMPLETE", canonical_sha256: sha, canonical_name: acquired.downloadName,
      bind_outcome: "bound_pending_import", target_contract: "linguistpro-mobile-v1",
      codec_summary: { container: "mp4", faststart: true, video_codec: "h264", audio_codec: "aac",
                       height: option.quality || null, sdr: true },
      disk_sufficient: true, cleanup_receipt: acquired.receipt.deletion_receipt || null,
    } : { outcome: "AUDIO_READY", state: "COMPLETE", canonical_sha256: sha,
          canonical_name: acquired.downloadName, bind_outcome: "bound_pending_import" };
    pendingAudio = { file: file, originalFile: file, buf: null, sha256: sha, mime: mime,
      durationSec: acquired.source && acquired.source.duration_seconds || null,
      name: acquired.downloadName || file.name, parsed: null, validation: null, isVideo: isVideo,
      mediaReadiness: readiness, mediaJobId: null, windowResults: null, windowMetaResults: null,
      asrTransport: null, sliceLog: null, acquiredOpfsPath: path,
      remoteAcquisition: remoteAcquisitionPassport(acquired) };
    setAudioYtField(acquired.source && acquired.source.video_id ? "https://www.youtube.com/watch?v=" + acquired.source.video_id : "", false);
    renderAudioMeta(); updateAudioActionLabel();
    var info = $("v3ImportAudioInfo"); if (info) info.hidden = false;
    refreshLocalAsrControls(); renderMediaReadiness();
    return { ok: true, opfsPath: path, sha256: sha };
  }

  async function acceptRemoteCaptions(acquired) {
    var file = await window.MediaStore.readMedia(acquired && acquired.stored && acquired.stored.opfsPath);
    if (!file || file.size > MAX_FILE_BYTES) throw new Error("REMOTE_CAPTIONS_INVALID");
    var raw = await file.text(), parsed = window.CaptionsParse.parse(raw);
    if (acquired.option && acquired.option.source_kind === "auto" && parsed.ok) parsed.kindHint = "auto";
    pendingCaptions = pendingCaptions || {};
    pendingCaptions.video = { platform: "youtube", videoId: acquired.source.video_id, url: acquired.source.canonical_url };
    pendingCaptions.acquisition = remoteAcquisitionPassport(acquired);
    acceptCaptions(parsed, "remote-worker", acquired.downloadName || file.name, raw);
    return { ok: !!parsed.ok };
  }

  function recordRemoteSavedCopy(receipt) {
    if (!pendingAudio || !pendingAudio.remoteAcquisition) return false;
    pendingAudio.remoteAcquisition.device_receipt.owner_saved_copy = true;
    pendingAudio.remoteAcquisition.device_receipt.owner_saved_copy_receipt = receipt || null;
    return true;
  }

  function onCaptionsFileChosen(ev) {
    var file = ev.target.files && ev.target.files[0];
    ev.target.value = "";
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) { setStatus("studio.import.errTooLarge"); return; }
    file.arrayBuffer().then(function (buffer) {
      acceptCaptionsBytes(new Uint8Array(buffer), file.name, null);
    }, function () { setStatus("studio.import.errGeneric"); });
  }

  function useCaptionsPaste() {
    var raw = ($("v3ImportCaptionsPaste").value || "");
    if (!raw.trim()) { setStatus("studio.import.errCaptionsEmpty"); return; }
    acceptCaptions(window.CaptionsParse.parse(raw), "paste", null, raw);
  }

  window.StudioImport = { open: open, close: close, switchTab: switchTab,
                           fetchUrl: fetchUrl, fetchUrlOrVideo: fetchUrlOrVideo, mountVideoFromField: mountVideoFromField,
                           prepareFromYoutubeLink: prepareFromYoutubeLink,
                           openDownrFromField: openDownrFromField, chooseDownloadedMedia: chooseDownloadedMedia,
                           discardDownrHandoff: discardDownrHandoff,
                           onFileChosen: onFileChosen, chooseAudioFile: chooseAudioFile, onAudioChosen: onAudioChosen, transcribeAudio: transcribeAudio,
                           stopRecognition: stopRecognition, onAudioYtChanged: onAudioYtChanged, saveAsrKey: saveAsrKey, clearAsrKey: clearAsrKey,
                           updateHold: function () { return importHold({ busy: dialogBusy, pendingAudio: pendingAudio, pending: pending }); }, transcribeAndMake: transcribeAndMake, paintWho: paintWho,
                           discardResume: discardResume, pairLocalAsrAuto: pairLocalAsrAuto, onBuildProviderChanged: onBuildProviderChanged, saveBuildKey: saveBuildKey,
                           onAudioProviderChanged: onAudioProviderChanged, pairLocalAsr: pairLocalAsr,
                           onLocalAsrTokenChanged: onLocalAsrTokenChanged,
                           cancelLocalAsr: cancelLocalAsr, retryLocalAsr: retryLocalAsr,
                           deleteLocalAsrJob: deleteLocalAsrJob,
                           startMediaPreflight: startMediaPreflight, prepareMedia: prepareMedia, savePreparedMedia: savePreparedMedia,
                           onMediaEncoderChanged: onMediaEncoderChanged, mediaEncoderTechnicalLine: mediaEncoderTechnicalLine,
                           cancelMediaJob: cancelMediaJob, runMediaDeviceGate: runMediaDeviceGate,
                           chooseTranscriptOnly: chooseTranscriptOnly,
                           applySubtitlePlanChoice: applySubtitlePlanChoice,
                           toggleSubtitlePlanEditor: toggleSubtitlePlanEditor,
                           applySubtitlePlanEdits: applySubtitlePlanEdits,
                           buildSubtitleMaterial: buildSubtitleMaterial,
                           refreshLocalAsrControls: refreshLocalAsrControls,
                           onCaptionsFileChosen: onCaptionsFileChosen, useCaptionsPaste: useCaptionsPaste,
                           onCaptionsMediaChosen: onCaptionsMediaChosen, attachCaptionsYoutube: attachCaptionsYoutube,
                           detachCaptionsMedia: detachCaptionsMedia,
                           onCaptionsTranslationChosen: onCaptionsTranslationChosen, detachCaptionsTranslation: detachCaptionsTranslation,
                           chooseCaptionsFps: chooseCaptionsFps, buildCaptionsFileTable: buildCaptionsFileTable, vocalizeSubtitleRows: vocalizeSubtitleRows,
                           titleFromFileName: titleFromFileName,
                           exportOcrEvidence: exportOcrEvidence,
                           restoreOcrDraft: restoreOcrDraft, clearOcrDraft: clearOcrDraft,
                           acceptRemoteAcquisition: acceptRemoteAcquisition, acceptRemoteCaptions: acceptRemoteCaptions,
                           recordRemoteSavedCopy: recordRemoteSavedCopy,
                           useText: useText, useTextAndCorrect: useTextAndCorrect, useTextAndPrepare: useTextAndPrepare,
                           useTextAndRetell: useTextAndRetell,
                           chooseTrackHint: chooseTrackHint, runWindowedAsr: runWindowedAsr,
                           clipSegmentsToRange: clipSegmentsToRange, ASR_CLIP_TOLERANCE_SEC: ASR_CLIP_TOLERANCE_SEC,
                           mediaSourceSha: mediaSourceSha, rowEditMetaForSave: rowEditMetaForSave,
                           restorePortableRowIdentity: restorePortableRowIdentity,
                           importSessionResetPatch: importSessionResetPatch,
                           saveMetaSourcePrefill: saveMetaSourcePrefill,
                           materialOwnSource: materialOwnSource,
                           localAsrFailure: localAsrFailure,
                           isBusy: isBusy,
                           closeFromBackdrop: closeFromBackdrop,
                           mediaSegmentsForPromotion: mediaSegmentsForPromotion,
                           // Рендер сводки прогона — тем же путём, что рисует превью. Экспортируется,
                           // чтобы обязательная 380px-проверка вёрстки (правило проекта) снимала
                           // скриншот НАСТОЯЩЕГО блока, а не его копии в тестовом скрипте: копия
                           // разошлась бы с оригиналом ровно тогда, когда это перестанут замечать.
                           renderAsrSummary: renderAsrSummary };
  function showInterruptedRun() {
    var host = $("v3ImportAsrRunHost");
    var info = asrRunNotice(asrRunRead(), Date.now());
    if (!host) return;
    if (!info) { asrRunClear(); host.hidden = true; return; }
    var text = document.createElement("span");
    text.textContent = tr(info.k ? "studio.import.asrRunCut" : "studio.import.asrRunCutNone", info);
    var go = document.createElement("button");
    go.type = "button"; go.className = "btn-primary";
    go.textContent = tr("studio.import.asrRunContinue");
    go.onclick = function () { host.hidden = true; asrRunClear(); open(); chooseAudioFile(); };
    var drop = document.createElement("button");
    drop.type = "button"; drop.className = "btn-secondary";
    drop.textContent = tr("studio.import.asrRunDismiss");
    drop.onclick = function () { host.hidden = true; asrRunClear(); };
    host.replaceChildren(text, go, drop);
    host.hidden = false;
  }
  function onStudioReady() { showInterruptedRun(); offerStoredRecognition().catch(function () {}); }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", onStudioReady, { once: true });
  else setTimeout(onStudioReady, 0);
})();
