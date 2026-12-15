// public/js/media-host.js
// Room media player (spec docs/superpowers/specs/2026-08-04-room-media-player-design.md).
// ОБЩИЙ паспорт-пайплайн медиа для ОБЕИХ поверхностей (Студия index.html + Зал library.html) —
// извлечён из inline-кода index.html (24103-24736) БЕЗ изменения логики, чтобы honesty-правила
// (K1-карантин, K3-выравнивание, blind-диапазоны S12.7, R9-провенанс) не разъезжались между
// поверхностями. Dual-export по образцу studio-media-karaoke.js: pure-часть тестируется в Node
// (tests/mediaHost.test.js), DOM-хелперы живут только в браузере.
(function () {
  "use strict";

  // W2-S5a: паспорт медиа лежит в слоте `audio` (импорт аудио/видео-файла, S4) или `captions`
  // (импорт субтитров, S5a). Внутренняя форма одна и та же — {v, segments, timing,
  // timingDropReason, media?}. ЕДИНСТВЕННАЯ точка доступа: любой новый консьюмер обязан
  // ходить сюда, иначе одна из поверхностей молча потеряет тайминг (урок gate-consumers-sweep).
  function passport(holder) {
    if (!holder || typeof holder !== "object") return null;
    return holder.audio || holder.captions || null;
  }

  // timingDropReason: ДВА РАЗНЫХ КЛАССА ПРИЧИН на одном поле (ревью K1 2026-07-30).
  // «Утверждённые» причины (PREVIEW_EDITED / ASR_TIMING_INVALID) — факты САМОГО импорта:
  // сегменты уже непригодны, никакой ответ переводчика этого не изменит. «Производные» (ниже) —
  // вывод ОДНОГО ответа translate-table; жить дольше своего ответа они не имеют права.
  var DERIVED_TIMING_DROPS = ["NO_SEGMENT_MAPPING", "SEG_MAPPING_LOST", "NO_EXACT_SEGMENT_MAPPING"];
  function isDerivedTimingDrop(reason) { return DERIVED_TIMING_DROPS.indexOf(reason) !== -1; }

  // S12.7: диапазоны, чьи часы прогон признал сжатыми и НЕ смог вылечить. Единственный
  // источник — паспорт прогона (`asr.clockCompressedRanges`): вердикт выносился по СЫРЫМ окнам,
  // которых здесь уже нет. Отсутствие поля = «не судили» — молчим, а не объявляем всё сжатым (R11).
  function clockBlindRanges(audio) {
    var raw = audio && audio.asr && audio.asr.clockCompressedRanges;
    if (!Array.isArray(raw)) return [];
    return raw.filter(function (r) { return r && typeof r.fromSec === "number" && typeof r.toSec === "number" && r.toSec > r.fromSec; })
              .map(function (r) { return { fromSec: r.fromSec, toSec: r.toSec }; });
  }

  // K3: паспорт медиа мог быть сохранён в ДРУГУЮ колонку. «Сохранить как новый» пишет
  // tableModelMeta в `source_meta_json`, «Обновить карточку» — в `table_model_meta_json`
  // (замер на живой карточке владельца 2026-07-30: table_model_meta_json = NULL,
  // source_meta_json = 130 КБ с полным паспортом). Фолбэк намеренно узкий: колонка принимается
  // ТОЛЬКО если в ней есть медиа-паспорт — у корпусных текстов в source_meta_json лежит {corpus:…}.
  function passportFromTextRow(textRow) {
    if (!textRow || typeof textRow !== "object") return null;
    var keys = ["table_model_meta_json", "tableModelMetaJson", "source_meta_json", "sourceMetaJson"];
    for (var k = 0; k < keys.length; k++) {
      var raw = textRow[keys[k]];
      if (!raw) continue;
      try {
        var p = passport(JSON.parse(String(raw)).source);
        if (p) return p;
      } catch (_) {}
    }
    return null;
  }

  function resolveDeps(deps) {
    var AT = deps && deps.AT;
    if (!AT && typeof window !== "undefined") AT = window.AsrTranscript;
    var MR = deps && deps.MR;
    if (!MR && typeof window !== "undefined") MR = window.MaterialRevisionCore;
    if (!MR && typeof require === "function") { try { MR = require('./material-revision-core.js'); } catch (_) {} }
    var appVersion = deps && deps.appVersion;
    if (appVersion == null && typeof window !== "undefined") appVersion = window.APP_VERSION || null;
    return { AT: AT || null, MR: MR || null, appVersion: appVersion || null };
  }

  // ── КОМПОЗИТНЫЕ ПАСПОРТА (Import Center / portable-learning-package, живой кейс
  // «В сокрытии - 1» 2026-08-05): сегменты несут start_ms/end_ms (+caption_segment_id),
  // а timing — БУЛЕВУ сводку «у реплик есть метки», не играбельный {entries}. Классический
  // пайплайн (align/buildRowTiming) работает в секундах — даём единый секундный вид.
  function isCompositeSegments(segs) {
    return Array.isArray(segs) && segs.length > 0 && !!segs[0] &&
           segs[0].start == null && segs[0].start_ms != null;
  }
  function segmentsForTiming(audio) {
    var segs = audio && Array.isArray(audio.segments) ? audio.segments : [];
    if (!isCompositeSegments(segs)) return segs;
    return segs.map(function (s, k) {
      return { i: k, start: (Number(s && s.start_ms) || 0) / 1000,
               end: (Number(s && s.end_ms) || 0) / 1000, text: String((s && s.text) || ""),
               blind: !!(s && s.blind),
               quality_flags: Array.isArray(s && s.quality_flags) ? s.quality_flags.slice() : [] };
    });
  }

  // Позиционная идентичность композитного превью: Import Center строит таблицу «одна строка =
  // одна реплика», т.е. соответствие УТВЕРЖДЕНО построением материала (R9 asserted), а не
  // выведено. Строгий K3-align отклоняет ВСЁ караоке из-за одного правленого слова (живой
  // замер: 431/432 строк пословно равны, строка 398 — междометие с лишней буквой). Правило
  // align НЕ ослабляется; позиционный маппинг применяется ТОЛЬКО когда:
  //   (а) сегменты композитные (иначе 1:1 — как раз запрещённая догадка K1),
  //   (б) строк РОВНО столько же, сколько реплик, и их ≥ 8,
  //   (в) почти все строки ПОСЛОВНО равны своей реплике (несовпадений ≤ max(2, 5%)).
  // ДОПУСК 5% (был 1%, поднят 2026-08-05 по живому замеру владельца): карточка «9 сезон | Яир
  // Голан | Кан 11» — 554 реплики = 554 строки, расходятся 11 строк (2%), и все расхождения —
  // варианты РАСПОЗНАВАНИЯ одного слова (ניגשו/היגשו, מרצ/מרץ, עונה/קונה). Порог 1% (=5,5 строк)
  // отказывал на волосок и гасил караоке целиком. Текстовая сверка здесь — предохранитель от
  // ЧУЖОГО материала (перемешанный/другой файл дал бы околонулевое совпадение), а не от
  // вариантов ASR; при 95% пословного совпадения и точном равенстве количеств подмена
  // невозможна. Условия (а) и (б) НЕ ослаблены — именно они держат K1-инвариант.
  // Провенанс R9: timingSource='composite-positional' + счётчики matched/mismatched; вердикт
  // отказавшего align остаётся рядом в timingAlign.
  function compositePositionalTiming(audio, rows, deps) {
    var d = resolveDeps(deps), AT = d.AT;
    if (!AT || typeof AT.stitchNormalizeWords !== "function" || typeof AT.buildRowTiming !== "function") return false;
    var raw = Array.isArray(audio.segments) ? audio.segments : [];
    if (!isCompositeSegments(raw)) return false;
    var list = Array.isArray(rows) ? rows : [];
    if (list.length < 8 || list.length !== raw.length) return false;
    var segs = segmentsForTiming(audio);
    var matched = 0, mismatched = 0;
    for (var i = 0; i < list.length; i++) {
      var rw = AT.stitchNormalizeWords(String((list[i] && (list[i].he || list[i].he_plain || list[i].hebrew)) || "")).join(" ");
      var sw = AT.stitchNormalizeWords(segs[i].text).join(" ");
      if (rw && rw === sw) matched++; else mismatched++;
    }
    if (mismatched > Math.max(2, Math.ceil(list.length * 0.05))) return false;
    var rowSegIdx = list.map(function (_, k) { return k; });
    var timing = AT.buildRowTiming(segs, rowSegIdx, clockBlindRanges(audio));
    if (!timing) return false;
    audio.timing = timing;
    audio.timingSource = "composite-positional";
    audio.timingMap = Object.assign({}, audio.timingMap || {}, {
      source: "composite-positional", rows: list.length, segments: segs.length,
      row_seg_idx: rowSegIdx, matched: matched, mismatched: mismatched,
    });
    audio.timingDropReason = null;
    audio.timingDropDetail = null;
    return true;
  }

  // ── K3 (2026-07-30): ОЖИВЛЕНИЕ КАРАОКЕ У УЖЕ СОХРАНЁННОЙ КАРТОЧКИ ────────────────────────────
  // Связь «строка → сегмент» ВОССТАНАВЛИВАЕТСЯ ОФЛАЙН по тексту (AsrTranscript.alignRowsToSegments —
  // правило и оракул описаны там): ни одного сетевого запроса, ни цента.
  //
  // ПОЧЕМУ ПРОВЕРЕННЫЙ МАППИНГ ЗАМЕЩАЕТ СОХРАНЁННЫЙ ТАЙМИНГ (R11 «источник-истины > самоотчёт»).
  // Тайминг в паспорте — УТВЕРЖДЕНИЕ, сделанное когда-то другим кодом; живой замер показал, что
  // он бывает уверенно неверным и при этом НЕ ловится карантином K1. Результат выравнивания —
  // ДОКАЗАТЕЛЬСТВО с собственным оракулом. Если выравнивание НЕ сошлось — сохранённый тайминг
  // остаётся ровно таким, каким был (мы не узнали ничего нового, R11: не ухудшать).
  //
  // R9 (derived ≠ asserted): восстановленный тайминг помечается timingSource="aligned-offline" +
  // timingAlign{версия ядра, счётчики, что было до него}. В БД он НЕ пишется: детерминированно
  // пересчитывается при каждом открытии за миллисекунды.
  function hasExactRevisionTiming(audio, rows) {
    var map=audio&&audio.timingMap;
    return !!(audio&&audio.timingSource==='studio-exact-binding'&&map&&map.authority==='studio-exact-binding'&&
      audio.projection_of_revision_id&&audio.projection_of_revision_id===map.revision_id&&
      audio.projection_sha256&&audio.projection_sha256===map.revision_sha256&&
      audio.timing&&Array.isArray(audio.timing.entries)&&Array.isArray(map.row_caption_segment_ids)&&
      Array.isArray(rows)&&map.row_caption_segment_ids.length===rows.length);
  }
  function alignSavedTimingOffline(audio, rows, deps) {
    if (!audio) return;
    if (hasExactRevisionTiming(audio, rows)) return;
    // Утверждённые причины импорта (PREVIEW_EDITED / ASR_TIMING_INVALID) — факты о САМИХ метках:
    // выравнивание строк их не опровергает, поэтому молчим.
    if (audio.timingDropReason && !isDerivedTimingDrop(audio.timingDropReason)) return;
    var segs = segmentsForTiming(audio);   // композитные ms-сегменты → секундный вид
    var list = Array.isArray(rows) ? rows : [];
    if (segs.length < 2 || list.length < 2) return;
    var d = resolveDeps(deps);
    var AT = d.AT;
    if (!AT || typeof AT.alignRowsToSegments !== "function" || typeof AT.buildRowTiming !== "function") return;
    // Идемпотентность: та же таблица второй раз не пересчитывается — важно не столько ради 20 мс,
    // сколько ради КОНТРАКТА ССЫЛОЧНОГО РАВЕНСТВА entries (StudioMediaKaraoke.start/bind решают
    // resume-vs-restart строгим ===): новый массив на каждом вызове превращал бы resume в перезапуск.
    if (audio.timingAlign && audio.timingAlign.rows === list.length &&
        audio.timingAlign.segments === segs.length &&
        (audio.timingAlign.v === AT.ALIGN_VERSION || audio.timingAlign.v === AT.ALIGN_PARTIAL_VERSION) &&
        audio.timingMap && Array.isArray(audio.timingMap.row_seg_idx) &&
        audio.timingMap.row_seg_idx.length === list.length) return;
    var texts = list.map(function (r) { return String((r && (r.he || r.he_plain || r.hebrew)) || ""); });
    var al = AT.alignRowsToSegments(texts, segs);
    var hasBlindSegments = segs.some(function (segment) {
      return !!(segment && (segment.blind || (Array.isArray(segment.quality_flags) &&
        segment.quality_flags.indexOf("blind") >= 0)));
    });
    var prov = { v: AT.ALIGN_VERSION, at: new Date().toISOString(), rows: list.length,
                 segments: segs.length, ok: !!al.ok, reason: al.reason || null,
                 alignedSegments: al.alignedSegments, alignedRows: al.alignedRows,
                 codeVersion: d.appVersion };
    if (!al.ok || hasBlindSegments) {
      // W3: the strict verdict remains recorded, then an explicitly named per-row proof gets
      // its own chance. Sparse timing uses canonical segment ends as blind gap boundaries;
      // a row without proof is never painted as part of its neighbour's range.
      // Composite packages normally use the stronger positional contract below. Legacy
      // exports can contain a translated table with split/merged rows, so row and segment
      // counts differ and positional identity is impossible. In that narrow case the same
      // per-row proof is safe: unmatched rows stay blind and never borrow adjacent media.
      var exactMap = audio.timingMap;
      var compositeNeedsNonPositionalRecovery = isCompositeSegments(audio.segments) &&
        list.length !== audio.segments.length && exactMap &&
        exactMap.authority === "studio-exact-binding" &&
        Array.isArray(exactMap.row_caption_segment_ids) &&
        !exactMap.row_caption_segment_ids.some(Boolean);
      if ((!isCompositeSegments(audio.segments) || compositeNeedsNonPositionalRecovery) &&
          typeof AT.alignRowsToSegmentsPartialProven === "function" &&
          typeof AT.buildPartialProvenTiming === "function") {
        var partial = AT.alignRowsToSegmentsPartialProven(texts, segs);
        var pinnedMerge = mergePinnedRows(partial.rowSegIdx, pinnedEditRowSegIdx(audio, list));
        var built = AT.buildPartialProvenTiming(segs, pinnedMerge.rowSegIdx, clockBlindRanges(audio));
        var coverage = d.MR && typeof d.MR.summarizeProvenAlignment === "function"
          ? d.MR.summarizeProvenAlignment(built.rowSegIdx, list.length)
          : { mapped_rows: built.mappedRows, total_rows: list.length,
              unmapped_rows: list.length - built.mappedRows,
              ratio: list.length ? built.mappedRows / list.length : 0,
              label: built.mappedRows + "/" + list.length,
              complete: list.length > 0 && built.mappedRows === list.length };
        if (built.timing) {
          prov = { v: AT.ALIGN_PARTIAL_VERSION, at: prov.at, rows: list.length,
            segments: segs.length, ok: true, mode: "partial-proven",
            strictReason: al.reason || (hasBlindSegments ? "BLIND_CANON_SEGMENT" : null), reason: null,
            alignedSegments: null, alignedRows: coverage.mapped_rows,
            coverage: coverage, codeVersion: d.appVersion, pinnedRows: pinnedMerge.added,
            entries: built.timing.entries.length, replaced: !!audio.timing };
          rememberBasisAlias(audio, audio.timing && audio.timing.entries);
          if (partial.orderProvenRows && partial.orderProvenRows.length) {
            // Та же форма, какой её выводило правило v1, — для отпечатков, записанных до v2.
            var legacy = AT.alignRowsToSegmentsPartialProven(texts, segs, { orderProof: false });
            var legacyBuilt = AT.buildPartialProvenTiming(segs, legacy.rowSegIdx, clockBlindRanges(audio));
            if (legacyBuilt && legacyBuilt.timing) rememberBasisAlias(audio, legacyBuilt.timing.entries);
          }
          audio.timing = built.timing;
          audio.timingSource = "aligned-partial-proven";
          audio.timingAlign = prov;
          var partialMap = Object.assign({}, audio.timingMap || {});
          // This timing is derived from per-row proof, not from the persisted exact map.
          // Keeping the old authority (especially with an empty exact-id array) makes the
          // replay renderer veto every otherwise proven partial row.
          delete partialMap.authority;
          delete partialMap.row_caption_segment_ids;
          audio.timingMap = Object.assign(partialMap, {
            source: "aligned-partial-proven", rows: list.length, segments: segs.length,
            row_seg_idx: built.rowSegIdx.slice(), align_version: AT.ALIGN_PARTIAL_VERSION,
            coverage: coverage,
          });
          audio.timingDropReason = null; audio.timingDropDetail = null;
          return;
        }
        prov.partial = { mode: "partial-proven", version: AT.ALIGN_PARTIAL_VERSION,
          mappedRows: coverage.mapped_rows, totalRows: coverage.total_rows,
          coverage: coverage, reason: "NOT_ENOUGH_SAFE_TIMING_ENTRIES" };
      }
      audio.timingAlign = prov;                  // R9: вердикт выравнивания виден ВСЕГДА, отдельным полем
      if (!audio.timing) {                       // тайминга нет — честно объясняем, почему его нет
        if (!audio.timingDropReason) audio.timingDropReason = "SEG_MAPPING_LOST";
        // Диагноз, поставленный РАНЬШЕ (карантин K1 → DEGENERATE_1_TO_1), точнее и первичнее.
        if (!audio.timingDropDetail) audio.timingDropDetail = "ALIGN_" + (al.reason || "FAILED");
      }
      return;
    }
    // S12.7: тот же гейт сжатых часов, что и на свежем ответе. Выравнивание доказывает «строка
    // принадлежит своему сегменту», но НЕ доказывает, что метка сегмента верна.
    var timing = AT.buildRowTiming(segs, al.rowSegIdx, clockBlindRanges(audio));
    if (!timing) {                                // маппинг доказан, но меток <2 — записывать нечего
      prov.entries = 0;
      audio.timingAlign = prov;
      if (!audio.timing && !audio.timingDropReason) {
        audio.timingDropReason = "SEG_MAPPING_LOST";
        audio.timingDropDetail = "ALIGN_NO_ENTRIES";
      }
      return;
    }
    prov.entries = timing.entries.length;
    prov.replaced = !!audio.timing;               // R9: заменили непроверяемое утверждение
    rememberBasisAlias(audio, audio.timing && audio.timing.entries);
    audio.timing = timing;
    audio.timingSource = "aligned-offline";
    audio.timingAlign = prov;
    audio.timingMap = Object.assign({}, audio.timingMap || {}, {
      source: "aligned-offline", rows: list.length, segments: segs.length,
      row_seg_idx: al.rowSegIdx.slice(), align_version: AT.ALIGN_VERSION,
    });
    audio.timingDropReason = null;
    audio.timingDropDetail = null;
  }

  // W4 (2026-08-17): Studio persists the proven row→source identity in each sentence's
  // edit_meta_json. Room used to discard that assertion and retry text-only alignment. A
  // legitimately edited 544-row learning table then recovered only 176 textual matches even
  // though Studio still had 510 exact playable rows. The player stayed visible, but Room had
  // neither per-row replay buttons nor a usable row seek map.
  //
  // This recovery is deliberately projection-only: no DB write, no rebinding, no timing
  // interpolation. A row is playable only when its persisted `_studio_source` resolves to one
  // canonical segment and that segment has honest marks. Conflicting ids fail closed. The
  // resulting sparse map uses the same partial-timing builder as W3 so a hole gets a canonical
  // end boundary and can never borrow a neighbour's audio.
  function persistedRowSource(row) {
    var parsed = null;
    try {
      var raw = row && (row.edit_meta_json != null ? row.edit_meta_json : row.edit_meta);
      parsed = raw && typeof raw === "object" ? raw : JSON.parse(String(raw || "null"));
    } catch (_) { parsed = null; }
    var src = parsed && parsed._studio_source;
    if (!src || (src.schema !== "studio-row-source-v1" && src.schema !== "studio-row-source-v2")) return null;
    return src;
  }

  // O-036 (вариант Б, владелец 2026-10-17): ручная правка иврита рвёт доказательство строки по тексту, и ▶ пропадало.
  // В момент правки строка закрепляет реплику, доказанную ДО правки (pinned_by: "manual-edit"); здесь — её чтение.
  function mediaShaOf(audio) {
    return String(audio && audio.media && (audio.media.sha256 || audio.media.media_sha256) || "").toLowerCase();
  }
  function segmentSourceId(segment) { return segment ? (segment.source_segment_id || segment.id || null) : null; }
  // the source of the row's proven segment, to pin before its text changes; null when not proven by text, ambiguous,
  // or the row's old text is not inside that segment (an independent check of the index)
  function provenRowSource(audio, rowIdx, oldText, deps) {
    var map = audio && audio.timingMap, how = String(audio && audio.timingSource || "");
    if (!map || !Array.isArray(map.row_seg_idx) || (how !== "aligned-offline" && how !== "aligned-partial-proven")) return null;
    var pos = map.row_seg_idx[rowIdx];
    if (!Number.isInteger(pos) || map.row_seg_idx.filter(function (x) { return x === pos; }).length !== 1) return null;
    var raw = Array.isArray(audio.segments) ? audio.segments : [], segment = raw[pos];
    if (!segment || segment.blind || (Array.isArray(segment.quality_flags) && segment.quality_flags.indexOf("blind") >= 0)) return null;
    var AT = resolveDeps(deps).AT, seg = segmentsForTiming(audio)[pos];
    if (!AT || typeof AT.alignRowsToSegmentsPartialProven !== "function" || !seg) return null;
    var check = AT.alignRowsToSegmentsPartialProven([String(oldText || "")], [seg]);
    if (!check || !Array.isArray(check.rowSegIdx) || check.rowSegIdx[0] !== 0) return null;
    var sid = segmentSourceId(segment);
    return { schema: "studio-row-source-v2", pinned_by: "manual-edit", media_sha256: mediaShaOf(audio) || null,
      source_segment_id: sid ? String(sid) : null, source_segment_ids: sid ? [String(sid)] : [],
      caption_segment_id: segment.caption_segment_id ? String(segment.caption_segment_id) : null,
      source_line_index: pos, sentence_index: null };
  }
  // rows pinned at a manual edit → their segment position (timing index), else null
  function pinnedEditRowSegIdx(audio, rows) {
    var raw = Array.isArray(audio && audio.segments) ? audio.segments : [], timingSegments = segmentsForTiming(audio), sha = mediaShaOf(audio);
    return (Array.isArray(rows) ? rows : []).map(function (row) {
      var src = persistedRowSource(row);
      if (!src || src.pinned_by !== "manual-edit") return null;
      if (src.media_sha256 && sha && String(src.media_sha256).toLowerCase() !== sha) return null;
      var pos = Number(src.source_line_index), segment = raw[pos];
      if (!Number.isInteger(pos) || !segment || segment.blind || (Array.isArray(segment.quality_flags) && segment.quality_flags.indexOf("blind") >= 0)) return null;
      if (src.caption_segment_id && String(segment.caption_segment_id || "") !== String(src.caption_segment_id)) return null;
      if (src.source_segment_id && String(segmentSourceId(segment) || "") !== String(src.source_segment_id)) return null;
      return Number.isInteger(timingSegments[pos] && timingSegments[pos].i) ? timingSegments[pos].i : pos;
    });
  }
  // a pinned row fills only its own gap: its segment is not another row's and keeps the rows' order
  function mergePinnedRows(rowSegIdx, pinned) {
    var out = rowSegIdx.slice(), used = new Set(rowSegIdx.filter(Number.isInteger)), added = 0;
    for (var r = 0; r < out.length; r++) {
      var p = pinned[r];
      if (out[r] != null || !Number.isInteger(p) || used.has(p)) continue;
      var prev = null, next = null, k;
      for (k = r - 1; k >= 0; k--) if (Number.isInteger(out[k])) { prev = out[k]; break; }
      for (k = r + 1; k < out.length; k++) if (Number.isInteger(out[k])) { next = out[k]; break; }
      if ((prev != null && p <= prev) || (next != null && p >= next)) continue;
      out[r] = p; used.add(p); added++;
    }
    return { rowSegIdx: out, added: added };
  }

  function restorePersistedRowIdentityTiming(audio, rows, deps) {
    if (!audio || !Array.isArray(audio.segments) || !audio.segments.length) return false;
    var list = Array.isArray(rows) ? rows : [];
    if (!list.length) return false;
    if (audio.timingSource === "persisted-row-identity" && audio.timing &&
        audio.timingMap && Array.isArray(audio.timingMap.row_seg_idx) &&
        audio.timingMap.row_seg_idx.length === list.length) return true;

    var d = resolveDeps(deps), AT = d.AT;
    if (!AT || typeof AT.buildPartialProvenTiming !== "function") return false;
    var rawSegments = audio.segments, timingSegments = segmentsForTiming(audio);
    var captionMap = new Map(), sourceMap = new Map();
    function uniquePut(map, key, value) {
      key = key == null ? "" : String(key);
      if (!key) return;
      if (map.has(key) && map.get(key) !== value) map.set(key, null);
      else if (!map.has(key)) map.set(key, value);
    }
    rawSegments.forEach(function (segment, index) {
      if (!segment) return;
      uniquePut(captionMap, segment.caption_segment_id, index);
      uniquePut(sourceMap, segment.source_segment_id || segment.id, index);
      if (Array.isArray(segment.source_segment_ids)) {
        segment.source_segment_ids.forEach(function (id) { uniquePut(sourceMap, id, index); });
      }
    });
    var mediaSha = String(audio.media && (audio.media.sha256 || audio.media.media_sha256) || "").toLowerCase();
    var conflicts = 0, asserted = 0;
    var rowSegIdx = list.map(function (row) {
      var src = persistedRowSource(row);
      if (!src) return null;
      var candidates = [];
      function addCandidate(value) {
        if (!Number.isInteger(value) || value < 0 || value >= rawSegments.length) return;
        if (candidates.indexOf(value) < 0) candidates.push(value);
      }
      var captionId = src.caption_segment_id || src.corrected_caption_segment_id;
      if (captionId && captionMap.has(String(captionId))) addCandidate(captionMap.get(String(captionId)));
      var sourceIds = [];
      if (src.source_segment_id) sourceIds.push(String(src.source_segment_id));
      if (Array.isArray(src.source_segment_ids)) sourceIds = sourceIds.concat(src.source_segment_ids.map(String));
      sourceIds.forEach(function (id) { if (sourceMap.has(id)) addCandidate(sourceMap.get(id)); });
      var lineRaw = src.source_line_index;
      var line = lineRaw == null || lineRaw === "" ? NaN : Number(lineRaw);
      if (Number.isInteger(line) && line >= 0 && line < rawSegments.length) {
        var generated = sourceIds.find(function (id) { return /^asrseg:[a-f0-9]{64}:\d+$/i.test(id); });
        if (generated) {
          var match = generated.match(/^asrseg:([a-f0-9]{64}):(\d+)$/i);
          if (!match || (mediaSha && match[1].toLowerCase() !== mediaSha) || Number(match[2]) !== line) {
            conflicts++; return null;
          }
        }
        addCandidate(line);
      }
      if (candidates.length !== 1) { if (candidates.length > 1) conflicts++; return null; }
      var position = candidates[0], segment = rawSegments[position];
      if (!segment || segment.blind || (Array.isArray(segment.quality_flags) && segment.quality_flags.indexOf("blind") >= 0)) return null;
      var start = segment.start == null ? Number(segment.start_ms) / 1000 : Number(segment.start);
      if (!Number.isFinite(start) || start < 0) return null;
      asserted++;
      return Number.isInteger(timingSegments[position] && timingSegments[position].i)
        ? timingSegments[position].i : position;
    });
    if (asserted < 2) return false;
    var built = AT.buildPartialProvenTiming(timingSegments, rowSegIdx, clockBlindRanges(audio));
    if (!built || !built.timing) return false;
    var safeMap = Array.isArray(built.rowSegIdx) ? built.rowSegIdx.slice() : rowSegIdx.slice();
    var candidate = {
      timing: built.timing,
      timingMap: { source: "persisted-row-identity", row_seg_idx: safeMap },
    };
    var nextCoverage = replayCoverage(candidate, list.length);
    var currentCoverage = replayCoverage(audio, list.length);
    if (nextCoverage.playable_rows < currentCoverage.playable_rows) return false;

    var map = Object.assign({}, audio.timingMap || {});
    delete map.authority;
    delete map.row_caption_segment_ids;
    rememberBasisAlias(audio, audio.timing && audio.timing.entries);
    audio.timing = built.timing;
    audio.timingSource = "persisted-row-identity";
    audio.timingMap = Object.assign(map, {
      source: "persisted-row-identity", rows: list.length, segments: rawSegments.length,
      row_seg_idx: safeMap,
      coverage: {
        mapped_rows: nextCoverage.playable_rows, total_rows: list.length,
        unmapped_rows: list.length - nextCoverage.playable_rows,
        ratio: list.length ? nextCoverage.playable_rows / list.length : 0,
        label: nextCoverage.label, complete: nextCoverage.complete,
      },
    });
    audio.timingIdentity = {
      schema: "studio-row-source-v2", rows: list.length, segments: rawSegments.length,
      asserted_rows: asserted, playable_rows: nextCoverage.playable_rows,
      conflicts: conflicts, codeVersion: d.appVersion,
    };
    audio.timingDropReason = null;
    audio.timingDropDetail = null;
    return true;
  }

  // Восстановление паспорта при открытии сохранённой карточки: K1-карантин вырожденного тайминга,
  // сохранённого ДО фикса (AsrTranscript.timingLooksDegenerate — точный отпечаток, не порог),
  // затем K3-довыравнивание. Обе поверхности (Студия reload-путь, Зал openReader) обязаны звать
  // ЭТУ функцию — вторая реализация правил и есть тот дрейф, ради которого модуль извлечён.
  function restoreForRows(audio, rows, deps) {
    if (!audio) return;
    var list = Array.isArray(rows) ? rows : [];
    // The selected immutable revision already owns row mapping and segment ends.
    // Legacy heuristics must not replace that verified projection after restore/open.
    if (hasExactRevisionTiming(audio, list)) return;
    // Import verdicts are not alignment errors. Preserve the reason on reopen and do not
    // reconstruct a clock explicitly withdrawn by ASR (diagnostic evidence is not timing).
    if (audio.timingDropReason === 'ASR_CLOCK_UNVERIFIED' ||
        audio.captions && audio.captions.timing && audio.captions.timing.verdict === 'suspect') {
      audio.timing = null;
      audio.timingDropReason = 'ASR_CLOCK_UNVERIFIED';
      return;
    }
    var AT = resolveDeps(deps).AT;
    // Портативный/композитный паспорт хранит timing БУЛЕВОЙ сводкой («у реплик есть метки»),
    // а не {entries} — играть по нему нечем: честно считаем «тайминга нет» и строим заново.
    if (audio.timing && !Array.isArray(audio.timing.entries)) audio.timing = null;
    if (audio.timing && AT && typeof AT.timingLooksDegenerate === "function") {
      if (AT.timingLooksDegenerate(audio.timing, segmentsForTiming(audio), list.length)) {
        audio.timing = null;
        audio.timingDropReason = "SEG_MAPPING_LOST";
        audio.timingDropDetail = "DEGENERATE_1_TO_1";
      }
    }
    try { alignSavedTimingOffline(audio, list, deps); } catch (_) {}
    try { restorePersistedRowIdentityTiming(audio, list, deps); } catch (_) {}
    // Композитное превью «одна строка = одна реплика»: позиционная идентичность утверждена
    // построением — включается ТОЛЬКО когда align не сошёлся (доказательство сильнее).
    if (!audio.timing) { try { compositePositionalTiming(audio, list, deps); } catch (_) {} }
  }

  // ── L3a: ТОЧНАЯ ПРИВЯЗКА против ВЫВЕДЕННОГО ТАЙМИНГА ─────────────────────────────────────────
  // Живой дефект владельца 2026-08-05 («g_transl ynet»): привязка покрывает 8 строк из 236 и,
  // замещая ПОЛНЫЙ офлайн-тайминг (кнопка на каждой строке), оставляет 8 кнопок из 236.
  // Точная привязка сильнее ПО ПРИРОДЕ (утверждённые caption-id против выведенного выравнивания)
  // — но только ТАМ, ГДЕ ОНА ЕСТЬ. Неполная привязка не «точнее», она беднее, и менять на неё
  // полный тайминг — ровно то ухудшение, которое запрещает R11 (do-no-harm).
  //
  // Мера сравнения — ИГРАБЕЛЬНЫЕ СТРОКИ, т.е. сколько строк реально получит кнопку ▶︎:
  // у точной привязки это строки с caption-id (renderRowReplay режет остальные), у выведенного
  // тайминга — все строки таблицы. Ничья решается в пользу привязки (утверждение > вывод).
  function rowReplayAllowed(p, rowIndex) {
    if (!p || !p.timing || !Array.isArray(p.timing.entries) || !p.timing.entries.length) return false;
    var idx = Number(rowIndex);
    if (!Number.isInteger(idx) || idx < 0) return false;
    var map = p.timingMap;
    if (map && map.authority === "studio-exact-binding" && Array.isArray(map.row_caption_segment_ids)) {
      var caption=map.row_caption_segment_ids[idx];
      return !!caption && p.timing.entries.some(function(entry){
        return !entry.blind && entry.o<=idx && (entry.end_o==null||idx<entry.end_o) && map.row_caption_segment_ids[entry.o]===caption;
      });
    }
    if (map && Array.isArray(map.row_seg_idx)) {
      var segmentIndex = map.row_seg_idx[idx];
      // A sparse clock is not a clock for every intervening row. Gemini may return
      // hundreds of text-mapped rows but only a few verified ASR timestamps.
      return Number.isInteger(segmentIndex) && p.timing.entries.some(function(entry){
        return !entry.blind && Number.isInteger(entry.o) && map.row_seg_idx[entry.o] === segmentIndex;
      });
    }
    // Derived timing entries are sparse boundary markers, not one entry per row. With no
    // restrictive exact/partial map, the established renderer contract makes every table row
    // replayable against those boundaries (rowCount is supplied by replayCoverage/caller).
    return true;
  }

  // One measure for the provenance note, exact-vs-derived choice and the rendered buttons.
  // `timing.entries.length` cannot be used for partial timing: blind placeholders deliberately
  // preserve row boundaries, but must not become playable rows.
  function replayCoverage(p, rowCount) {
    var n = Math.max(0, Number(rowCount) || 0);
    if (!n && p && p.timing && Array.isArray(p.timing.entries)) n = p.timing.entries.length;
    var playable = 0;
    for (var i = 0; i < n; i++) if (rowReplayAllowed(p, i)) playable++;
    return { playable_rows: playable, total_rows: n, blind_rows: Math.max(0, n - playable),
      ratio: n ? playable / n : 0, label: playable + "/" + n,
      complete: n > 0 && playable === n };
  }

  function rowsNeedReplayAugment(p, rowCount, renderedIndexes) {
    var n = Math.max(0, Number(rowCount) || 0);
    var rendered = new Set((Array.isArray(renderedIndexes) ? renderedIndexes : [])
      .map(Number).filter(Number.isInteger));
    for (var i = 0; i < n; i++) {
      if (rowReplayAllowed(p, i) !== rendered.has(i)) return true;
    }
    return false;
  }

  function playableRows(p, rowCount) {
    return replayCoverage(p, rowCount).playable_rows;
  }
  function hasLocalMediaReference(media) {
    if (!media || typeof media !== "object") return false;
    return !!(media.sha256 || media.media_sha256 || media.opfsPath || media.opfs_path ||
      media.sessionOnly || media.session_only);
  }
  // Вытесненная форма тайминга того же материала остаётся псевдонимом для сверки отпечатка
  // YouTube-привязки (PlaybackSource.basisMatches). Без этого улучшение выравнивания, которое
  // выигрывает выбор кандидата, молча снимало все ▶ у сохранённых карточек (владелец, 2026-09-24).
  // entries — записи, которые сейчас будут вытеснены (снимок ДО замены тайминга).
  function rememberBasisAlias(target, entries) {
    if (!target || !Array.isArray(entries) || !entries.length) return;
    var list = Array.isArray(target.timingBasisAliases) ? target.timingBasisAliases : [];
    var key = JSON.stringify(entries);
    if (list.some(function (known) { return known === entries || JSON.stringify(known) === key; })) return;
    // Неперечислимо: только для сверки в этом сеансе. Паспорт сохраняется в карточку по ссылке
    // (table_model_meta_json), а копии тайминга в базе не нужны — их выведут заново при открытии.
    Object.defineProperty(target, "timingBasisAliases", { value: list.concat([entries]).slice(-4),
      writable: true, configurable: true, enumerable: false });
  }
  function pickExactBindingPassport(prev, exact, rowCount) {
    if (!exact) return prev || null;
    var e = playableRows(exact, rowCount);
    var p = playableRows(prev, rowCount);
    if (e >= p) { rememberBasisAlias(exact, prev && prev.timing && prev.timing.entries); return exact; }
    rememberBasisAlias(prev, exact.timing && exact.timing.entries);
    // R9: отказ виден в провенансе — бар/мета честно объясняют, что привязка неполная.
    try {
      prev.exactBindingSkipped = {
        playableRows: e, insteadOf: p,
        revisionId: (exact.timingMap && exact.timingMap.revision_id) || null,
        at: new Date().toISOString(),
      };
    } catch (_) {}
    return prev;
  }

  // ── ЧЕСТНАЯ ПРИЧИНА ОТСУТСТВИЯ КАРАОКЕ (одна реализация на обе поверхности) ──────────────────
  // До 2026-08-05 и Студия, и Зал показывали одну общую строку «Караоке недоступно для этого
  // импорта», пряча настоящий диагноз (владелец не мог понять, что именно сломалось, и решил,
  // что карточки надо пересобирать). Код причины у нас есть всегда — показываем его словами,
  // с числами выравнивания: по ним видно, разошёлся текст (пересобрать/переимпортировать) или
  // метки не проверяемы. Ключи общие для обеих поверхностей.
  var TIMING_WHY_KEY = "studio.media.timingWhy.";   // рядом с studio.media.noTiming/fileMissing
  function timingDropExplain(audio, t) {
    if (!audio) return "";
    if (audio.timing && Array.isArray(audio.timing.entries) && audio.timing.entries.length) return "";
    var tr = typeof t === "function" ? t : function (k) { return k; };
    var reason = String(audio.timingDropReason || "");
    var detail = String(audio.timingDropDetail || "");
    var key;
    if (detail === "DEGENERATE_1_TO_1") key = "degenerate";
    else if (detail.indexOf("ALIGN_") === 0) key = "diverged";
    else if (reason === "NO_EXACT_SEGMENT_MAPPING") key = "noExactMapping";
    else if (reason === "ASR_TIMING_INVALID") key = "asrInvalid";
    else if (reason === "PREVIEW_EDITED") key = "previewEdited";
    else if (reason === "NO_SEGMENT_MAPPING" || reason === "SEG_MAPPING_LOST") key = "noMapping";
    else if (reason) key = "unknown";
    else return "";
    var out = String(tr(TIMING_WHY_KEY + key) || "");
    // Числа приписываются ОТДЕЛЬНО от перевода: они обязаны дойти до владельца при любой локали
    // (и при неподгруженном i18n), а не зависеть от того, есть ли в строке {плейсхолдер}.
    var al = audio.timingAlign;
    if (al && Number(al.rows) > 0 && al.alignedRows != null) out += " · " + Number(al.alignedRows) + "/" + Number(al.rows);
    return out;
  }

  function timingCoverageExplain(audio, t) {
    var map = audio && audio.timingMap;
    var asserted = map && map.coverage;
    var total = Number((asserted && asserted.total_rows) || (map && map.rows) ||
      (audio && audio.timingAlign && audio.timingAlign.rows) || 0);
    var coverage = replayCoverage(audio, total);
    if (coverage.complete || !(coverage.playable_rows > 0) || !(coverage.total_rows > 0)) return "";
    var tr = typeof t === "function" ? t : function (key) { return key; };
    return String(tr("studio.media.partialCoverage", {
      mapped: coverage.playable_rows, total: coverage.total_rows,
    }) || "");
  }

  // D5 (2026-08-06): паспорт сегментов существует ТОЛЬКО в памяти вкладки. Переоткрыл сохранённый
  // транскрипт или перезагрузил страницу — v3LastImportMeta исчез, хотя ревизия с сегментами лежит
  // на устройстве. Текст в поле при этом построчно тождественен ей, но приложение считает его
  // «плоским»: чанк-путь не включается, и длинный транскрипт упирается в guard >250 строк без
  // выхода. Здесь — гейт честности для восстановления identity: тождество ПОЛНОЕ и построчное.
  // Одна расходящаяся строка означает, что текст переразбивали, и номер строки больше НЕ равен
  // номеру сегмента — тот же инвариант, что держит v3MediaLineIdentity.
  function lineMatchesSegment(AT, line, segment) {
    var rawLine = String(line == null ? "" : line);
    var rawSeg = String((segment && segment.text) || "");
    var a = AT.stitchNormalizeWords(rawLine).join(" ");
    var b = AT.stitchNormalizeWords(rawSeg).join(" ");
    // Реплика без слов («...», «♪») сверяется как есть: пустое против пустого ещё не тождество.
    if (!a && !b) {
      var ra = rawLine.replace(/\s+/g, ""), rb = rawSeg.replace(/\s+/g, "");
      return !!ra && ra === rb;
    }
    return a === b;
  }

  // Номер первой строки, на которой текст перестаёт совпадать с ревизией; -1 — совпадает целиком.
  // Нехватка или лишняя строка — расхождение там, где кончается более короткий список.
  function firstMismatchLine(segments, lines, deps) {
    var AT = resolveDeps(deps).AT;
    if (!AT || typeof AT.stitchNormalizeWords !== "function") return 0;
    if (!Array.isArray(segments) || !Array.isArray(lines)) return 0;
    var n = Math.min(segments.length, lines.length);
    for (var i = 0; i < n; i++) if (!lineMatchesSegment(AT, lines[i], segments[i])) return i;
    return segments.length === lines.length ? -1 : n;
  }

  function revisionMatchesLines(segments, lines, deps) {
    if (!Array.isArray(segments) || !segments.length) return false;
    return firstMismatchLine(segments, lines, deps) === -1;
  }

  // W1 (honest import -> card, 2026-08-06): pure authority gate for the browser
  // resolver. Ambient refs and the workspace catalog may both lead to the same
  // revision, so dedupe by revision identity first. Two DIFFERENT exact revisions
  // are an ambiguity, never a licence to pick the newest/first one.
  function resolveUniqueRevisionContext(candidates, lines, deps) {
    var input = Array.isArray(candidates) ? candidates : [];
    var unique = new Map();
    for (var i = 0; i < input.length; i++) {
      var candidate = input[i];
      var revision = candidate && candidate.revision;
      var pkg = candidate && candidate.package;
      var track = candidate && candidate.track;
      if (!revision || !pkg || !track) continue;
      if (!revisionMatchesLines(revision.segments, lines, deps)) continue;
      var key = String(revision.revision_id || "") || [
        String(pkg.package_id || ""), String(track.track_id || ""),
        String(revision.canonical_sha256 || ""),
      ].join("|");
      if (!key || unique.has(key)) continue;
      unique.set(key, candidate);
    }
    var matches = Array.from(unique.values());
    if (!matches.length) return { context: null, reason: "NO_EXACT_REVISION", match_count: 0 };
    if (matches.length > 1) {
      return { context: null, reason: "AMBIGUOUS_EXACT_REVISIONS", match_count: matches.length };
    }
    return { context: matches[0], reason: null, match_count: 1 };
  }

  // One resource owner per surface. Table rerenders keep it; material/source
  // changes dispose it. Each pending iframe has its own mount, so an obsolete
  // completion can remove only its resources, never the replacement player.
  function createLifecycle(options) {
    options = options || {};
    var generation = 0, youtube = null;
    function safely(fn) { try { if (fn) fn(); } catch (_) {} }
    function dispose(attempt) {
      if (!attempt) return;
      attempt.controller.abort();
      if (attempt.adapter) {
        var adapter = attempt.adapter; attempt.adapter = null;
        safely(function () { attempt.destroy(adapter); });
      }
      safely(function () { attempt.host.remove(); });
    }
    function reset() {
      generation++;
      var previous = youtube; youtube = null;
      safely(options.stop);
      dispose(previous);
      if (previous) previous.mount.hidden = true;
      safely(options.destroyLocal);
      safely(options.clearResolver);
      safely(function () { if (options.onAdapter) options.onAdapter(null, null); });
    }
    function discard(attempt) {
      dispose(attempt);
      // A temporarily obsolete projection can become current again without a
      // material switch. Do not retain its resolved-null/failed create promise.
      if (youtube === attempt) {
        youtube = null;
        attempt.mount.hidden = true;
        safely(function () { if (options.onAdapter) options.onAdapter(null, null); });
      }
    }
    async function ensureYoutube(spec) {
      if (!spec.isCurrent()) return null;
      if (youtube && (youtube.owner !== spec.owner || youtube.videoId !== spec.videoId)) reset();
      if (youtube) return youtube.promise;
      var attempt = { owner: spec.owner, videoId: spec.videoId, mount: spec.mount,
        host: spec.mount.ownerDocument.createElement('div'), controller: new AbortController(),
        destroy: spec.destroy, adapter: null };
      var epoch = generation;
      var current = function () { return youtube === attempt && generation === epoch && spec.isCurrent(); };
      youtube = attempt;
      spec.mount.hidden = false;
      spec.mount.appendChild(attempt.host);
      attempt.promise = Promise.resolve().then(function () {
        if (!current()) return null;
        return spec.create(attempt.host, spec.videoId, { signal: attempt.controller.signal });
      }).then(function (adapter) {
        attempt.adapter = adapter;
        if (!current()) { discard(attempt); return null; }
        if (options.onAdapter) options.onAdapter(adapter, spec.videoId);
        if (spec.onReady) spec.onReady(adapter);
        return adapter;
      }).catch(function (error) {
        var wasCurrent = current();
        discard(attempt);
        if (!wasCurrent) return null;
        throw error;
      });
      return attempt.promise;
    }
    return { reset: reset, ensureYoutube: ensureYoutube };
  }

  var PURE = {
    createLifecycle: createLifecycle,
    passport: passport,
    DERIVED_TIMING_DROPS: DERIVED_TIMING_DROPS,
    isDerivedTimingDrop: isDerivedTimingDrop,
    clockBlindRanges: clockBlindRanges,
    passportFromTextRow: passportFromTextRow,
    revisionMatchesLines: revisionMatchesLines,
    firstMismatchLine: firstMismatchLine,
    resolveUniqueRevisionContext: resolveUniqueRevisionContext,
    alignSavedTimingOffline: alignSavedTimingOffline,
    restorePersistedRowIdentityTiming: restorePersistedRowIdentityTiming,
    provenRowSource: provenRowSource,
    pinnedEditRowSegIdx: pinnedEditRowSegIdx,
    mergePinnedRows: mergePinnedRows,
    restoreForRows: restoreForRows,
    rowReplayAllowed: rowReplayAllowed,
    replayCoverage: replayCoverage,
    rowsNeedReplayAugment: rowsNeedReplayAugment,
    playableRows: playableRows,
    hasLocalMediaReference: hasLocalMediaReference,
    pickExactBindingPassport: pickExactBindingPassport,
    timingDropExplain: timingDropExplain,
    timingCoverageExplain: timingCoverageExplain,
  };

  if (typeof window === "undefined" || typeof document === "undefined") {
    if (typeof module !== "undefined" && module.exports) module.exports = PURE;
    return;
  }

  // ── БРАУЗЕРНАЯ ЧАСТЬ: DOM-хелперы плеера, общие для Студии и Зала ──────────────────────────

  function mediaCompat(media, camel, snake) {
    if (!media) return null;
    return media[camel] == null ? media[snake] : media[camel];
  }
  function mediaIdentity(media) {
    var renditions = media && media.renditions;
    var lite = Array.isArray(renditions) ? renditions.filter(function (r) { return r && r.role === 'lite'; })[0]
      : renditions && renditions.lite;
    return String(mediaCompat(media, "sha256", "media_sha256") || mediaCompat(media, "opfsPath", "opfs_path") || "session-media") +
      ':' + String(lite && lite.sha256 || '');
  }

  // Резолвер блоба: OPFS (MediaStore) или session-блоб поверхности; кэш по identity —
  // состояние ИНСТАНСА (у каждой поверхности свой), а не модуля.
  function createBlobResolver(opts) {
    var getSessionBlob = (opts && opts.getSessionBlob) || function () { return null; };
    var cache = null, generation = 0; // {identity, blob}
    return {
      resolve: async function (audio) {
        var epoch = generation;
        if (!audio || !audio.media) return null;
        // Same-origin, permission-checked publication assets stream with HTTP ranges.
        // Do not buffer a complete public movie in a mobile browser.
        if (/^\/api\/public-corpora\/[a-z0-9-]+\/assets\/[a-f0-9]{64}$/.test(audio.media.publicStreamUrl || ''))
          return { publicStreamUrl: audio.media.publicStreamUrl, type: audio.media.mime };
        var identity = mediaIdentity(audio.media);
        if (cache && cache.identity === identity && cache.role !== 'lite') return cache.blob;
        var blob = null;
        var sessionOnly = !!mediaCompat(audio.media, "sessionOnly", "session_only");
        var opfsPath = mediaCompat(audio.media, "opfsPath", "opfs_path");
        var MS = typeof window.MediaStore !== "undefined" ? window.MediaStore : null;
        var role = 'full';
        if (sessionOnly) blob = getSessionBlob() || null;
        else if (MS) {
          if (opfsPath) blob = await MS.readMedia(opfsPath);
          // Content-addressed фолбэк (2026-08-05, «В сокрытии - 1»): portable/text-card
          // паспорта несут ТОЛЬКО sha256 — opfsPath отсутствует ПО КОНТРАКТУ media-ref
          // (media_included:false, релинк по SHA). Файл в OPFS ИМЕНУЕТСЯ своим SHA-256
          // (MediaStore.mediaFileName), поэтому производный путь корректен by construction.
          if (!blob && typeof MS.mediaFileName === "function") {
            var sha = mediaCompat(audio.media, "sha256", "media_sha256");
            if (sha) blob = await MS.readMedia(MS.mediaFileName(sha,
              mediaCompat(audio.media, "mime", "mime"),
              mediaCompat(audio.media, "originalName", "original_name")));
          }
          // A verified lite rendition keeps the canonical package SHA intact.
          // It is used only when the full copy is absent on this device.
          if (!blob && cache && cache.identity === identity && cache.role === 'lite') {
            blob = cache.blob; role = 'lite';
          }
          if (!blob) {
            var renditions = audio.media.renditions;
            var lite = Array.isArray(renditions) ? renditions.filter(function (r) { return r && r.role === 'lite'; })[0]
              : renditions && renditions.lite;
            var liteSha = String(lite && lite.sha256 || '').toLowerCase();
            var litePath = String(lite && (lite.opfsPath || lite.opfs_path) || '');
            if (/^[a-f0-9]{64}$/.test(liteSha) && new RegExp('^media/' + liteSha + '\\.[a-z0-9]{1,5}$').test(litePath)) {
              var candidate = await MS.readMedia(litePath);
              if (candidate && candidate.size === Number(lite.sizeBytes == null ? lite.size_bytes : lite.sizeBytes)) {
                blob = candidate; role = 'lite';
              }
            }
          }
        }
        if (blob && epoch === generation) cache = { identity: identity, blob: blob, role: role };
        return blob;
      },
      clear: function () { generation++; cache = null; },
    };
  }

  // Стейдж локального плеера: audio↔video своп по MIME (id сохраняется), objectURL-менеджмент,
  // bind караоке. Контейнеры — параметры инстанса, никакой жёсткой привязки к поверхности.
  function createStage(opts) {
    var stageId = opts.stageId, playerId = opts.playerId;
    var t = opts.t || function (k) { return k; };
    var ariaKey = opts.ariaKey || "studio.media.sourcePlayer";
    var getRowCount = opts.getRowCount || function () { return 0; };
    var onRangeChange = opts.onRangeChange || null;
    var stopOtherAudio = opts.stopOtherAudio || null;
    // Word sync for a local/streamed original (Ф1.1): the Room's per-row word times; without it only rows follow.
    var getWordsForRow = typeof opts.getWordsForRow === "function" ? opts.getWordsForRow : null;
    var url = null, identity = null;
    function playerEl() { return document.getElementById(playerId); }
    function destroy() {
      var stage = document.getElementById(stageId);
      var player = playerEl();
      try {
        if (player && window.StudioMediaKaraoke && window.StudioMediaKaraoke.getAudioEl() === player) window.StudioMediaKaraoke.stop();
      } catch (_) {}
      if (player) { try { player.pause(); player.removeAttribute("src"); player.load(); } catch (_) {} }
      if (url) { try { URL.revokeObjectURL(url); } catch (_) {} }
      url = null; identity = null;
      if (stage) stage.hidden = true;
    }
    function ensure(audio, blob) {
      var stage = document.getElementById(stageId);
      var player = playerEl();
      if (!stage || !player || !audio || !audio.media || !blob) return null;
      var mime = String(mediaCompat(audio.media, "mime", "mime") || blob.type || "");
      var desiredTag = mime.startsWith("video/") ? "video" : "audio";
      if (player.tagName.toLowerCase() !== desiredTag) {
        try { if (window.StudioMediaKaraoke && window.StudioMediaKaraoke.getAudioEl() === player) window.StudioMediaKaraoke.stop(); } catch (_) {}
        var replacement = document.createElement(desiredTag);
        replacement.id = playerId; replacement.controls = true; replacement.preload = "metadata";
        replacement.setAttribute("data-i18n-aria-label", ariaKey);
        if (desiredTag === "video") {
          // iOS: без playsinline тап по ▶ разворачивает видео в полный экран — текст перестаёт
          // быть виден (живой баг владельца, iPhone 2026-08-05). Десктоп атрибут игнорирует.
          replacement.playsInline = true;
          replacement.setAttribute("playsinline", "");
          replacement.setAttribute("webkit-playsinline", "");
        }
        player.replaceWith(replacement); player = replacement;
      }
      player.setAttribute("aria-label", t(ariaKey));
      var id = mediaIdentity(audio.media) + ":" + desiredTag + ':' + (blob.publicStreamUrl || '');
      if (identity !== id || !player.getAttribute("src")) {
        if (url) { try { URL.revokeObjectURL(url); } catch (_) {} }
        url = /^\/api\/public-corpora\/[a-z0-9-]+\/assets\/[a-f0-9]{64}$/.test(blob.publicStreamUrl || '') ? blob.publicStreamUrl : URL.createObjectURL(blob); identity = id;
        player.src = url;
      }
      stage.hidden = false;
      // REFERENCE EQUALITY CONTRACT: entries — ссылка на audio.timing.entries, не копия.
      var entries = audio.timing ? audio.timing.entries : null;
      var syncNote = stage.querySelector('[data-i18n="studio.media.sourceSync"]');
      if (syncNote) syncNote.hidden = !entries;
      window.StudioMediaKaraoke.bind({ media: player, entries: entries, rowCount: getRowCount(), onRangeChange: onRangeChange, stopOtherAudio: stopOtherAudio,
        wordsForRow: getWordsForRow ? getWordsForRow() : undefined });
      player.onseeked = function () { try { window.StudioMediaKaraoke.syncCurrent(true); } catch (_) {} };   // перемотка ученика = позиция
      return player;
    }
    return { ensure: ensure, destroy: destroy, getPlayer: playerEl };
  }

  // Per-row «▶︎ повторить сегмент», POST-render (parity-locked билдер не тронут).
  // Гейт честности: паспорт + тайминг + .media (captions-only паспорт кнопок не получает —
  // IMPORTANT 2) И реально доступный блоб (E1, R11: text-card-получатель без байтов видит
  // объяснение в баре, а не тупиковую кнопку).
  function augmentRows(opts) {
    try {
      var table = opts.table, audio = opts.audio;
      var resolveBlob = opts.resolveBlob, t = opts.t || function (k) { return k; };
      var onReplay = opts.onReplay, stillActive = opts.stillActive || function () { return true; };
      if (!table) return;
      table.querySelectorAll(".smk-row-replay").forEach(function (b) {
        var glue = b.previousSibling; // the no-break space renderRowReplay put before it
        if (glue && glue.nodeType === 3 && glue.textContent === " ") glue.remove();
        b.remove();
      });
      if (!audio || !audio.timing) return;
      // A YouTube-only workspace projection still has a `media` descriptor (duration and
      // compatibility metadata), but no local bytes. Treating object presence as a local file
      // sent unsaved Import Center tables down resolveBlob(), which hid every row replay button.
      if (audio.video && !hasLocalMediaReference(audio.media) && opts.onReplayVideo) {
        if (stillActive(audio)) renderRowReplay(table,audio,()=>Promise.resolve(stillActive(audio)),t,(idx)=>opts.onReplayVideo(idx,audio));
        return;
      }
      if (!audio.media) return;
      Promise.resolve(resolveBlob(audio)).then(function (blob) {
        if (!blob) return;
        if (!stillActive(audio)) return; // текст сменился, пока резолвили
        renderRowReplay(table, audio, async function(a) { var b=await resolveBlob(a);return stillActive(a)?b:null; }, t, onReplay);
      }).catch(function () {});
    } catch (_) {}
  }

  function renderRowReplay(table, audio, resolveBlob, t, onReplay) {
    try {
      table.querySelectorAll("tbody tr[data-row-idx]").forEach(function (tr) {
        var cell = tr.querySelector("td:last-child") || tr.lastElementChild;
        if (!cell) return;
        if (tr.querySelector(".smk-row-replay")) return; // повторный async-проход не дублирует
        var idx = Number(tr.getAttribute("data-row-idx"));
        // Exact/partial holes are intentional. This is the same predicate used by coverage and
        // the MutationObserver, so a blind row cannot become either a button or an endless retry.
        if (!rowReplayAllowed(audio, idx)) return;
        var btn = document.createElement("button");
        btn.type = "button";
        btn.className = "smk-row-replay";
        btn.textContent = "▶︎";
        btn.title = t("studio.media.replaySegment");
        btn.setAttribute("aria-label", t("studio.media.replaySegment"));
        btn.addEventListener("click", async function (e) {
          e.stopPropagation();
          try {
            var b = await resolveBlob(audio); // повторный резолв: файл мог исчезнуть между рендером и кликом
            if (!b) return;
            if (onReplay) await onReplay(idx, audio, b);
          } catch (_) {}
        });
        // Owner D3 (UI release program R2): the next glyph after the last word, glued by a
        // no-break space — it takes no width from the text and carries no duration.
        cell.appendChild(document.createTextNode(" "));
        cell.appendChild(btn);
      });
    } catch (_) {}
  }

  var API = Object.assign({}, PURE, {
    mediaIdentity: mediaIdentity,
    createBlobResolver: createBlobResolver,
    createStage: createStage,
    augmentRows: augmentRows,
    __renderRowReplayForTest: renderRowReplay,
  });
  window.MediaHost = API;
  if (typeof module !== "undefined" && module.exports) module.exports = API;
})();
