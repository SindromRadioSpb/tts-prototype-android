// LinguistPro Service Worker — Direction 7 Phase C, v3.1.0.
//
// ── Strategies ───────────────────────────────────────────────────────────
//   • Precache (install): app shell + locales + DB layer + TTS layer +
//     fonts + icons + manifest. Everything needed for offline cold start.
//   • Runtime cache (fetch, GET only): stale-while-revalidate for any
//     additional same-origin static asset not in precache (e.g. lazy
//     modules added later, /typo-test.html). Bounded by purge of old
//     versions on activate.
//   • Network-first with cache fallback (timeout 2.5s): /api/client-config
//     — needed at startup but not user-critical; tolerates stale config.
//   • Network-only (no caching): all other /api/* — translations, TTS,
//     audio, transliterate, export/import, feedback. These either change
//     state, depend on quotas, or upload data; caching them would be wrong.
//
// ── Update lifecycle ─────────────────────────────────────────────────────
// On install we precache and integrity-check a versioned shell. A first-ever
// worker activates normally because no prior controller exists; an update
// remains waiting. Room/Studio surface that state and send
// {type:'SKIP_WAITING'} only after the owner chooses Update and the active
// surface reaches its canonical-write safe point. Their guarded
// `controllerchange` handlers then perform exactly one reload.
// On activate we purge any cache whose name doesn't match
// the current versioned set, then claim clients so the controlled page
// uses the new SW immediately.
//
// ── Cache names ──────────────────────────────────────────────────────────
// Bumping CACHE_VERSION invalidates all caches. The version is derived
// from the deploy: bump on every release that ships new shell assets.

const CACHE_VERSION = "v3.11.1160";
const PRECACHE = `linguistpro-precache-${CACHE_VERSION}`;
const RUNTIME = `linguistpro-runtime-${CACHE_VERSION}`;
const CONFIG_CACHE = `linguistpro-config-${CACHE_VERSION}`;
const PUBLIC_CORPUS_CACHE = `linguistpro-public-corpus-${CACHE_VERSION}`;
// Workstream A1 Phase 2 — opt-in extended morphology dict. Held in its
// own bucket so the ~5 MB gzipped full-tier blob (~75 MB after browser-
// side decompression) can be evicted independently of the app shell when
// the device hits storage quota pressure.
const MORPH_CACHE = `linguistpro-morph-${CACHE_VERSION}`;
// Quota threshold above which we serve the morph response but skip caching
// it (iOS Safari friendliness). 80 % matches the "Add to Home Screen"
// quota recommendation in the Safari Web Content Guide.
const MORPH_QUOTA_THRESHOLD = 0.80;

// Offline Pealim inflection dataset (~4-5 MB gzipped). Own bucket (evictable
// independently, like MORPH_CACHE). Lazy — NOT in PRECACHE_URLS; fetched on
// first conjugation table open via window.InflectionDict. Filename is
// model-versioned (pealim-infl-<model>.json.gz) so a model bump can't stale.
const INFLECTION_CACHE = `linguistpro-inflection-${CACHE_VERSION}`;

// v3.3.6 Direction 14 — Knowledge Graph lazy chunks. Held in their own
// bucket, versioned INDEPENDENTLY of CACHE_VERSION so a graph-asset
// bump (e.g. a d3 patch / renderer change) evicts only the graph cache
// and does not churn the whole precache. Bump GRAPH_CACHE_VERSION
// whenever public/vendor/d3-graph.min.js or public/js/notes-graph*.js
// change materially (see docs/PHASE_PLAN_v3_3_6_KNOWLEDGE_GRAPH.md
// "Pre-C0 Blind Spots Closed" §H). The 3 chunks are NOT in
// PRECACHE_URLS — they load only on first LinguistProGraph.open().
const GRAPH_CACHE_VERSION = "v3.3.6-1";
const GRAPH_CACHE = `linguistpro-graph-${GRAPH_CACHE_VERSION}`;
const GRAPH_CHUNK_RE = /^\/(vendor\/d3-graph\.min\.js|js\/notes-graph(-loader|-render)?\.js)$/;

// Precache list — relative paths only. Keep this in sync with the modules
// imported at startup. qrcode.js stays lazy (rare). jszip.min.js IS precached:
// Library ZIP import/export is a core flow and the on-demand <script> injection
// proved flaky on iOS WebKit with a freshly-activated SW — precaching makes the
// loader hit cache (reliable + offline-capable). It's still executed lazily.
const PRECACHE_URLS = [
  "/tutor-connect.html",
  "/css/tutor-connect.css?v=1",
  "/js/tutor-connect.js?v=1",
  "/js/tutor-client.js?v=2",
  "/js/tutor-notebook.js?v=718",
  "/js/tutor-panel.js?v=9",
  "/js/tutor-practice.js?v=2",
  "/mediatheque.html",
  "/speaking.html",
  "/practice.html",
  "/practice/course.json?v=1073",
  "/practice/clips.json?v=1070",
  "/practice/reading-examples.json?v=1073",
  "/css/together.css?v=1073",
  "/js/together-copy.js?v=1073",
  "/js/together.js?v=1073",
  "/css/practice.css?v=1073",
  "/js/practice-language.js?v=1073",
  "/js/practice-program.js?v=1070",
  "/js/practice-device.js?v=1070",
  "/js/practice-audio.js?v=1071",
  "/js/practice-copy.js?v=1073",
  "/js/practice-ui.js?v=1073",
  "/js/practice-panels.js?v=1073",
  "/js/practice.js?v=1073",
  "/css/speaking.css?v=1073",
  "/js/speaking-core.js?v=1072",
  "/js/speaking-copy.js?v=1073",
  "/js/speaking-voice.js?v=1072",
  "/js/live-key-settings.js?v=1068",
  "/css/live-key-settings.css?v=1067",
  "/js/speaking-skills.js?v=1073",
  "/js/speaking-check.js?v=1073",
  "/js/practice-bridge.js?v=1072",
  "/js/spoken-readings.js?v=1073",
  "/js/speaking.js?v=1073",
  "/dictionary.html",
  "/css/dictionary.css?v=770",
  "/js/dictionary-core.js?v=805",
  "/js/form-drill-core.js?v=753",
  "/js/dictionary-progress-core.js?v=774",
  "/js/xlsx-core.js?v=753",
  "/js/dictionary-workbook.js?v=763",
  "/js/dictionary-ui.js?v=1160",
  "/css/mediatheque.css?v=1083",
  "/js/mediatheque-ui.js?v=1160",
  "/js/mediatheque-video-queue.js?v=1086",
  "/js/mentor-library.js?v=1086",
  "/js/mediatheque-lesson-revisions.js?v=1",
  "/js/mediatheque-placement.js?v=929",
  "/js/mediatheque-core.js",
  "/js/mediatheque-editorial-core.js",
  "/js/mediatheque-publisher.js",
  "/js/mediatheque-api.js?v=802",
  "/data/mediatheque/editorial-seed-v1.json",
  "/data/mediatheque/research-reserve-v1.json",
  "/js/mediatheque-local-repository.js",
  "/js/mediatheque-metadata.js",
  "/js/product-telemetry.js?v=669",

  "/study-video.html",
  "/study-studio.html",
  "/study-library.html",
  "/css/study-video.css",
  "/css/study-video-source.css?v=788",
  "/js/playback-source.js?v=1060",
  "/js/personal-media.js?v=1048",
  "/js/youtube-timing.js?v=593",
  "/js/youtube-full-timing.js?v=1159",
  "/js/subtitle-text-decode.js?v=794",
  "/js/study-timing-repair.js?v=795",
  "/js/study-video-transfer.js",
  "/js/study-video.js",
  "/js/subtitle-row-language.js?v=582",
  "/js/subtitle-timing-status.js?v=587",
  "/js/room-media-attach.js?v=796",
  "/js/study-video-source-ui.js?v=1160",
  "/js/youtube-asr.js?v=1159",
  "/js/table-source-recovery.js?v=551",
  "/js/learning-material-task.js?v=1048",
  "/js/asr-draft-table.js?v=1039",
  "/js/assistant-translation.js?v=1041",
  "/js/learning-material-task-ui.js?v=1048",

  "/css/catalog-discovery.css?v=643",
  "/js/catalog-discovery-core.js?v=975",
  "/js/catalog-discovery-ui.js?v=971",
  "/js/benyehuda-learning-edition.js?v=731",
  "/js/corpus-materialize.js?v=1086",
  "/js/work-parts.js?v=820",
  "/js/work-zip.js?v=810",
  "/js/benyehuda-learning-niqqud.js?v=734",
  "/js/benyehuda-learning-niqqud-manifest.js?v=734",
  "/js/corpus-discovery-core.js?v=731",
  "/js/corpus-discovery-browser.js?v=1139",
  "/css/room-discovery.css?v=1070",
  "/data/benyehuda/author-aliases-v1.json?v=730",
  "/js/text-key-scan.js?v=777",
  "/js/local-text-familiarity.js?v=884",
  "/js/studio-library-discovery.js?v=780",
  "/",
  "/index.html",
  "/manifest.json",
  // Own Room manifest — установка PWA из Зала открывает Зал, не Студию
  "/manifest-room.json",
  // ROOM-UX-VF/VF0 — shared visual primitives and the bounded same-origin
  // icon sprite are available before any serialized component adoption.
  "/css/visual-foundations.css",
  "/css/publication-center.css?v=643",
  "/icons/linguistpro-ui.svg",
  // BRR-P0-002/002a — Reading Room surface (clean sub-brand). Shares this SW
  // (scope "/") for v1; a separate lightweight sw-room.js is deferred to P0-002b.
  "/library.html",
  // C1-X — production shell only; models/profile/audio stay in the local companion.
  "/pronunciation.html",
  "/css/pronunciation.css",
  "/js/pronunciation-lab.js",
  "/js/pronunciation-entry.js",
  "/js/fresh-media-hall-view.mjs?v=1156",
  "/js/fresh-media-studio-client.mjs?v=1",
  "/js/fresh-media-native-source.js?v=1",
  "/js/fresh-media-cold-link.js?v=1156",
  "/db/fresh-media-hall-session.mjs?v=1",
  "/db/fresh-media-snapshot.mjs?v=1",
  "/db/fresh-media-receipt.mjs?v=1",
  "/js/library-ui.js?v=1160",
  // News section (3.11.885)
  "/js/news-outlets.js?v=918",
  "/js/news-reader.js?v=912",
  "/js/news-local-sweep.js?v=885",
  "/css/news-reader.css?v=895",
  "/news.html",
  "/js/news-marks-local.js?v=913",
  "/js/news-list-ui.js?v=1016",
  "/js/news-prefs.js?v=920",
  "/js/news-ui.js?v=1016",
  "/css/news.css?v=952",
  "/js/atlas-progress-export.js?v=876",
  "/js/atlas-edition.js?v=941",
  "/js/corpus-registry.js?v=1156",
  "/js/course-hebrew.js?v=854",
  "/js/course-checker.js?v=861",
  "/js/course-format.js?v=861",
  "/js/course-review.js?v=861",
  "/js/course-evidence.js?v=861",
  "/js/course-store.js?v=861",
  "/js/course-sync.js?v=858",
  "/js/course-keyboard.js?v=854",
  "/js/course-audio.js?v=859",
  "/js/course-tasks.js?v=859",
  "/js/course-scene.js?v=859",
  "/js/course-media.js?v=859",
  "/js/course-review-reader.js?v=861",
  "/js/course-reader.js?v=861",
  "/css/course-reader.css?v=859",
  "/js/room-b6-core.js?v=1156",
  "/js/learning-compass-core.js",
  "/js/learning-compass-ingredients.js",
  "/js/learning-compass-worker.js",
  "/js/corpus-item-presenter.js?v=877",
  // BRR-P0-002b Stage 1 — embedded warm reader (same-page reader inside library.html).
  // reader-core.css carries the table fidelity + Hebrew @font-face; both offline-precached.
  "/js/reader-core.js?v=1024",
  "/js/reader-row-work.js?v=935",
  "/css/reader-core.css?v=661",
  "/css/reader-morph.css?v=1081",
  "/css/lexical-resolution.css?v=6",
  // «Моя библиотека»: the last opened books are on the device, so the screen itself must open without a network too
  "/knowledge.html",
  "/css/my-library.css?v=1159",
  "/js/knowledge/paragraphs.mjs",
  "/js/knowledge/cloud/boot.js?v=1150",
  "/js/knowledge/cloud/app.mjs?v=1159",
  "/js/knowledge/cloud/dom.mjs",
  "/js/knowledge/cloud/strings.mjs",
  "/js/knowledge/cloud/api.mjs",
  "/js/knowledge/cloud/offline.mjs",
  "/js/knowledge/cloud/home.mjs",
  "/js/knowledge/cloud/cover.mjs",
  "/js/knowledge/cloud/names.mjs",
  "/js/knowledge/cloud/filter.mjs",
  "/js/knowledge/cloud/list.mjs",
  "/js/knowledge/cloud/tags.mjs",
  "/js/knowledge/cloud/own.mjs",
  "/js/knowledge/cloud/finds.mjs",
  "/js/knowledge/cloud/original.mjs",
  "/js/knowledge/cloud/reader.mjs",
  "/js/knowledge/cloud/words.mjs",
  "/js/knowledge/cloud/order.mjs",
  "/js/knowledge/cloud/course.mjs",
  "/js/knowledge/cloud/menu.mjs",
  "/js/knowledge/cloud/upload.mjs",
  "/js/knowledge/cloud/books-worker.mjs",
  // Knowledge Map v3.8 (root-centric, always on)
  "/js/knowledge-map-data.js",
  "/js/knowledge-map-view.js",
  // Knowledge Map v3.8 Phase 4 — generative graph-quiz (loader eager; heavy
  // module + connection-recall bridge precached but executed lazily via the
  // loader, like jszip)
  "/js/knowledge-map-quiz-loader.js",
  "/js/knowledge-map-quiz.js",
  "/js/notes-graph-srs-candidates.js",
  // Offline Pealim inflection dict loader (dataset itself is lazy, not precached)
  "/js/inflection-dict.js",
  // Function-word → Pealim dict-page link map loader (map JSON is lazy via /data/inflection/)
  "/js/pealim-function-links.js?v=802",
  // Epic-3b — curated function-word USAGE loader (store JSON is lazy via /data/usage/)
  "/js/function-usage.js",
  "/js/pealim-identity-overrides.js",
  // ②-note autogen resolver core (pure; shared with Node audit/parity smoke)
  "/js/notes-autogen.js",
  "/js/atlas-speech.js?v=1019",
  "/js/atlas-reader.js?v=1148",
  "/js/atlas-search.js?v=879",
  "/js/atlas-words.js?v=1051",
  "/js/atlas-context-contract.js?v=879",
  "/js/atlas-context-addressed.js?v=879",
  "/js/atlas-context-rc32-loader.js?v=879",
  "/js/atlas-train.js?v=1026",
  "/js/atlas-train-ui.js?v=876",
  "/css/atlas-reader.css?v=1051",
  "/js/obsidian-lexical-preview.js?v=10",
  "/js/lexical-resolution-core.js",
  "/js/lexical-resolution-repository.js",
  "/js/learning-targets.js?v=804",
  "/js/learning-target-repository.js?v=804",
  "/js/lexical-resolution-service.js?v=802",
  "/js/lexical-resolution-ui.js?v=12",
  // Retention P0 — canonical word-memory keyer + review-log content ids (pure, tiny)
  "/js/lemma-canon.js",
  // Retention P2 — pure FSRS-6 scheduler core (recall-loop engine)
  "/js/fsrs-core.js",
  "/js/key-alias-core.js?v=804",
  "/js/grade-policy.js",
  "/js/train-queue.js?v=461",
  "/js/retention-report.js?v=461",
  // CLG-P3 — Cloud Sync engine (dormant until explicit login+sync)
  "/js/cloud-sync.js?v=1156",
  "/js/personal-corrections.js?v=1040",
  "/js/assistant-studio.js?v=1150",
  "/js/study-books.js?v=1159",
  "/js/study-books-ui.js?v=1159",
  "/css/study-books.css?v=1159",
  "/css/assistant-studio.css?v=1099",
  "/js/dot-corpora-owner.js?v=946",
  "/js/publication-center.js?v=520",
  "/js/public-corpus-adapter.js?v=935",
  // CLG-P9 — «Дом наставника»: API-only модуль (данные из cloud API, действия через host-adapter)
  "/js/mentor-connection-core.js?v=414",
  "/js/mentor-home.js?v=1108",
  "/js/mentor-today.js?v=1138",
  "/js/lesson-artifact.js",
  // BRR-P1-011 — Reading-Room light morphology-on-tap (reuses the three loaders above;
  // the 3.3 MB Pealim dataset itself stays lazy via the inflection runtime cache).
  "/js/dicta-lexicon.js?v=769",
  "/js/dicta-enrich.js?v=1156",
  "/js/dicta-autoparse-offer.js?v=781",
  "/js/learning-field-provenance.js?v=802",
  "/js/learning-bidi.js?v=1024",
  "/js/reader-morph.js?v=1153",
  "/js/ru-forms.js?v=739",
  "/js/word-gloss.js?v=908",
  "/js/word-gloss-ai.js?v=1159",
  "/js/public-word-audio.js?v=453",
  "/js/corpus-place-parse.js?v=785",
  "/js/morph-host.js?v=807",
  "/js/studio-morph.js?v=1153",
  // BRR-P1-008d — Studio per-row word-karaoke driver (reuses ReaderMorph.tokenize for
  // offset parity with the server's SSML marks; timing sidecars are lazy, not precached).
  "/js/studio-karaoke.js",
  // Studio Ingest W1 — import panel (URL/file → text, client-side extraction UI).
  "/js/studio-import-resume.js?v=1042",
  "/js/studio-import.js?v=1068",
  "/js/iphone-downloader-core.js?v=1",
  "/js/iphone-downloader-entry.js?v=1",
  "/download-media.html",
  "/css/iphone-downloader.css?v=1",
  "/js/iphone-downloader.js?v=1",
  "/js/iphone-downloader-release.js?v=1",
  // W2-S11 — «Упростить до моего уровня» graded-пересказ (cost estimate, coverage,
  // provenance passport; pure-core is dual-exported for tests/studioRetell.test.js).
  "/js/studio-retell.js",
  // Studio Ingest W2-S4 — media ingest (Gemini error taxonomy, ASR transcript,
  // OPFS media store, Gemini Files upload, media karaoke driver).
  "/js/gemini-error.js",
  "/js/asr-transcript.js",
  // L1-D default-off local companion adapter; inert without explicit browser-local opt-in.
  "/js/local-asr-normalizer.js",
  "/js/local-asr-client.js?v=796",
  "/js/media-readiness.js?v=671",
  "/vendor/hash-wasm/sha256.umd.min.js",
  "/js/media-stream-store.js?v=584",
  "/js/subtitle-material-core.js?v=684",
  "/js/subtitle-material-import.js?v=584",
  "/js/subtitle-media-attach.js?v=796",
  "/js/local-translit-bundle.js?v=1138",
  "/js/translit-display.js?v=817",
  "/js/subtitle-material-vocalization.js?v=735",
  "/js/niqqud-plausibility.js?v=735",
  "/js/niqqud-suspect-marks.js?v=685",
  "/js/material-progress-ladder.js?v=685",
  "/js/media-bundle-core.js?v=575",
  "/js/media-bundle-io.js?v=560",
  "/js/local-asr-onboarding.js",
  "/js/local-mt-client.js",
  "/js/local-mt-table.js",
  "/js/local-mt-onboarding.js",
  "/js/table-niqqud-normalizer.js?v=735",
  "/docs/LOCAL_ASR_COMPANION_GUIDE.md",
  "/docs/LOCAL_ASR_COMPANION_GUIDE.en.md",
  "/docs/LOCAL_ASR_COMPANION_GUIDE.he.md",
  // W2-S12 — pure чанк-математика длинной таблицы (buildChunks/offsetRows/coverage), consumed
  // by translateTable()'s chunk-cycle fork; must precache like its ASR-windowing sibling above,
  // or an offline session after a CACHE_VERSION bump loses window.TableChunks silently.
  "/js/table-chunks.js",
  "/js/table-job.js",
  // Бюджет кеша в localStorage и лестница повторов куска: без них переполненное хранилище
  // снова начнёт молча ронять чужие записи, а разовая перегрузка провайдера — стоить куска.
  "/js/local-cache-budget.js?v=519",
  "/js/chunk-retry.js?v=519",
  "/js/media-store.js?v=671",
  "/js/media-package-core.js?v=796",
  "/js/media-package-repository.js?v=796",
  "/js/material-revision-core.js",
  "/js/material-revision-repository.js?v=783",
  "/js/portable-learning-package-core.js?v=742",
  "/js/import-center-core.js?v=527",
  "/js/portable-learning-package-repository.js?v=1156",
  "/js/studio-media-package.js?v=796",
  "/js/material-open.js?v=1156",
  "/js/material-save.js?v=1043",
  "/js/studio-session.js?v=1153",
  "/js/studio-media-editor.js?v=628",
  "/js/studio-material-revision.js",
  "/js/studio-portable-learning-package.js?v=756",
  "/js/library-transfer-core.js?v=720",
  "/js/library-transfer-io.js?v=721",
  "/js/library-transfer.js?v=721",
  "/js/library-transfer-ui.js?v=722",
  "/js/media-rebind-core.js?v=677",
  "/js/media-rebind-ui.js?v=723",
  "/js/gemini-files.js",
  // W2-S12.5 — mp3 frame-map slicer (sliced-mp3 ASR transport). Must precache with its
  // consumer studio-import.js: a stale-SW page without window.Mp3Slice silently falls back
  // to the ranged-file transport — the very transport S12.5 exists to retire (T2 review).
  "/js/mp3-slice.js",
  // Gemini Transcribe Ф0 (docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md).
  "/js/asr-m4a-slice.js?v=1042",
  "/js/transcribe-client.js?v=1042",
  "/js/transcribe-resume-store.js?v=1042",
  "/js/word-timing-layer.js?v=1010",
  "/js/row-word-timing.js?v=1059",
  "/js/live-transcribe-client.js?v=1067",
  "/js/transcribe-notice.js?v=1010",
  "/js/live-pcm-worklet.js",
  // E1 — формат «карточки текста» v1/v2 (share/import). Без него inline-код шаринга
  // молча деградировал бы до v1 (потеря паспорта), а импорт — до generic-бандла.
  "/js/text-card-format.js?v=742",
  // MASS-ACCESS I3 — one Send or save contract for Studio and Reading Room.
  // Package bytes, file hand-off and browser save remain separate outcomes.
  "/js/share-service.js",
  "/js/material-actions.js?v=1",
  "/js/studio-media-karaoke.js?v=1138",
  // Room media player (spec 2026-08-04) — общий паспорт-пайплайн/DOM-хелперы (window.MediaHost).
  // Без precache офлайн-сессия после бампа молча теряет медиа-бар на ОБЕИХ поверхностях.
  "/js/table-presets.js?v=782",
  "/js/world-activity.js?v=799",
  "/js/memorial-adapter.js?v=856",
  "/js/world-boot.js?v=908",
  "/js/ulpan-world.js?v=856",
  "/js/world-engine.js?v=908",
  "/js/world-render.js?v=856",
  "/css/world-skin.css?v=908",
  "/js/app-nav.js?v=1150",
  // «Гуашь» look (3.11.898): the stylesheet and the one-breath canvas; paintings are fetched on demand
  "/css/lp-gouache.css?v=1139",
  "/js/lp-gouache.js?v=907",
  "/js/app-footer.js?v=669",
  "/js/original-title.js?v=657",
  "/css/app-nav.css?v=1142",
  "/js/media-host.js?v=1031",
  // Studio Ingest W2-S5a — captions ingest (parser core + YouTube player adapter).
  "/js/captions-parse.js?v=796",
  "/js/studio-yt-player.js?v=1064",
  // PAS-B — Studio agent UI (per-row 🤖 explain; весь агент-код Студии в этом модуле).
  "/js/studio-agent.js",
  // 3.11.904 — Studio row bookmarks (shared bookmarks table with the Room).
  "/js/studio-bookmarks.js?v=909",
  // Wave 2 C3a — browser-owned voice -> editable role-play draft.
  "/js/voice-draft.js",
  // Tier-3 «точный режим» — client-side Dicta context morphology (opt-in; no outbound until enabled).
  "/js/reader-dicta.js",
  // BRR-P1-007 S2 «Следующий для тебя» (i+1) — pure client coverage engine (the vocab sidecar
  // DATA stays lazy via /data/benyehuda/corpus-vocab-v<N>.json, NOT precached).
  "/js/corpus-vocab.js",
  "/js/scaffold-advisor.js",
  // BRR-P1-009 Stage 2 — ported Pealim inflection-table renderer (1:1 with Studio).
  "/js/inflection-render.js",
  "/js/inflection-render.js?v=763",
  // BRR Phase-3 — proclitic segmentation detector (offline FSA + bake-Dicta overlay).
  "/js/proclitic-segment.js",
  // BRR-P2-002 «Продолжить чтение» — pure resume helpers (window.ReaderProgress).
  "/js/reader-progress.js",
  // BRR-P2-001 full-text search — query engine + THIN manifest precached (era taxonomy of the
  // index); the per-first-letter shards + lemma index stay lazy/runtime-cached on first search.
  "/js/corpus-fts.js",
  "/data/benyehuda/corpus-fts-v7.json",
  // BRR-P1-015 A3 — ONLY the thin Корпус root is precached (≈4KB: era taxonomy +
  // manifest map → period grid works offline). The sidecar (author index/ready rail,
  // ~160KB) and per-era manifests/works are NEVER precached — lazy, on-demand (D5).
  // Versioned filename (corpus-catalog-v<N>) → each re-publish (new baked batch) bumps
  // the catalog version so the immutable-cached lazy files (?v=N) cache-bust; the SW
  // CACHE_VERSION bump refreshes this precached root + library-ui.js in lockstep.
  "/data/benyehuda/corpus-catalog-v13.json",
  // i18n
  "/i18n/index.js",
  "/i18n/index.js?v=999",
  "/i18n/locales/ru.js?v=1160",
  "/i18n/locales/en.js?v=1160",
  "/i18n/locales/he.js?v=1160",
  // Local DB layer (OPFS + wa-sqlite WASM glue)
  "/db/wa-sqlite.mjs",
  "/db/wa-sqlite.wasm",
  "/db/wa-sqlite-async.mjs",
  "/db/wa-sqlite-async.wasm",
  "/db/sqlite-api.js",
  "/db/sqlite-constants.js",
  "/db/IDBBatchAtomicVFS.js",
  "/db/IDBContext.js",
  "/db/AccessHandlePoolVFS.js",
  "/db/VFS.js",
  "/db/WebLocks.js",
  "/css/studio-catalog.css?v=1108",
  "/js/studio-topics.js?v=1009",
  "/js/studio-catalog.js?v=1108",
  "/plan/index.html",
  "/plan/program.js?v=1138",
  "/plan/ui.js?v=1138",
  "/plan/views.js?v=1138",
  "/plan/journal.js?v=1138",
  "/plan/today.js?v=1138",
  "/plan/course.js?v=1138",
  "/plan/life.js?v=1138",
  "/plan/continuity.js?v=1138",
  "/plan/agenda.js?v=1138",
  "/plan/position.js?v=1138",
  "/plan/calendar.js?v=1138",
  "/plan/adapt.js?v=1138",
  "/plan/insights.js?v=1138",
  "/plan/editor.js?v=1138",
  "/plan/adaptive.js?v=1138",
  "/plan/picker.js?v=1138",
  "/plan/excerpt.js?v=1138",
  "/plan/session.js?v=1138",
  "/plan/app.js?v=1138",
  "/plan/plan.css?v=1138",
  "/grammar/index.html",
  "/grammar/grammar.js?v=1138",
  "/grammar/grammar.css?v=1138",
  "/chatgpt/materials.js?v=1094",
  "/chatgpt/studio-picker.js?v=1094",
  "/db/local-db.js?v=1160",
  "/js/nakdan-derived-core.js",
  "/db/migrations.js?v=1086",
  "/db/tag.js",
  "/db/vfs-order.js",
  "/db/db-worker.js",
  "/db/db-worker-runtime.js?v=1086",
  "/db/assistant-video-edit.mjs?v=1",
  "/db/public-structural-revision.mjs?v=1",
  "/db/material-read.js?v=1009",
  "/db/sqlite-api.js?v=1063",
  "/db/operation-lease.js?v=1063",
  "/db/atlas-progress-snapshot.js?v=869",
  "/db/change-scope.js?v=727",
  "/db/IDBBatchAtomicVFS.js?v=543",
  "/db/IDBContext.js?v=543",
  "/db/operation-lease.js",
  "/db/runtime-diagnostics.js",
  "/db/runtime-diagnostics.js?v=544",
  "/db/diagnostic-journal.js?v=1063",
  "/db/diagnostic-page.js?v=1063",
  "/db-diagnostics.html",
  "/db/storage-identity.js",
  "/db/jszip.min.js",
  // ⑤ Anki-sync A2b — client .apkg export (small UMD core + builders). sql.js (/db/sql-wasm.*) is LAZY
  // (~700KB, fetched only on first export) → intentionally NOT precached.
  "/db/anki-apkg-core.js",
  "/db/anki-identity.js",
  "/db/anki-models.js",
  "/db/anki-apkg.js",
  "/db/anki-srs-export.js?v=681",
  // TTS layer
  "/tts/core.js",
  "/tts/backends.js?v=736",
  "/tts/providerPolicy.js",
  "/tts/settings.js",
  // Fonts (Hebrew typography, Direction 1)
  "/fonts/frank-ruhl-libre-400.woff2",
  "/fonts/golos-text/golos-text-cyrillic-ext.woff2",
  "/fonts/golos-text/golos-text-cyrillic.woff2",
  "/fonts/golos-text/golos-text-latin-ext.woff2",
  "/fonts/golos-text/golos-text-latin.woff2",
  "/fonts/frank-ruhl-libre-500.woff2",
  "/fonts/frank-ruhl-libre-700.woff2",
  "/fonts/assistant-400.woff2",
  "/fonts/assistant-500.woff2",
  "/fonts/assistant-700.woff2",
  "/fonts/noto-sans-hebrew-400.woff2",
  "/fonts/noto-sans-hebrew-500.woff2",
  "/fonts/noto-sans-hebrew-700.woff2",
  // Icons
  "/icons/icon.svg",
  "/icons/icon-192.png",
  "/icons/icon-512.png",
  "/icons/icon-512-maskable.png",
  "/icons/apple-touch-icon-180.png",
  "/icons/favicon-32.png",
  "/favicon.ico",
];

const CONFIG_URL_RE = /\/api\/client-config(\?|$)/;
const NETWORK_FIRST_TIMEOUT_MS = 2500;

// ── install ──────────────────────────────────────────────────────────────
self.addEventListener("install", (event) => {
  event.waitUntil((async () => {
    // Coolify can briefly serve a new sw.js while an old application container
    // still answers parallel asset requests. Refuse that mixed precache: a
    // failed install leaves the previous complete worker active and the browser
    // retries later, after the deployment converges.
    const expectedVersion = CACHE_VERSION.slice(1);
    let deploymentReady = false;
    let expectedIntegrity = null;
    for (let attempt = 0; attempt < 6 && !deploymentReady; attempt++) {
      try {
        const check = await fetch(`/api/client-config?sw_install=${encodeURIComponent(CACHE_VERSION)}&attempt=${attempt}`, { cache: "no-store" });
        const json = check.ok ? await check.json() : null;
        deploymentReady = !!(json && String(json.version) === expectedVersion && json.shellIntegrity && typeof json.shellIntegrity === "object");
        if (deploymentReady) expectedIntegrity = json.shellIntegrity;
      } catch (_) {}
      if (!deploymentReady && attempt < 5) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    if (!deploymentReady) throw new Error("deployment version not converged");
    const cache = await caches.open(PRECACHE);
    // Use { cache: 'reload' } to bypass HTTP cache for the precache fetch
    // — we want fresh assets at install time, not whatever the browser
    // has stored.
    await Promise.all(
      PRECACHE_URLS.map((url) =>
        cache.add(new Request(url, { cache: "reload" })).catch((err) => {
          // Don't fail the whole install if one optional asset is missing
          // (e.g. a renamed file). Log and continue.
          console.warn("[sw] precache miss:", url, err && err.message);
        })
      )
    );
    // /api and static requests can hit different old/new containers during a
    // rolling deploy. Verify the exact bytes of the critical shell cohort;
    // otherwise reject this worker and keep the previous coherent cache.
    for (const [url, expected] of Object.entries(expectedIntegrity)) {
      const hit = await cache.match(url);
      if (!hit || !/^[a-f0-9]{64}$/.test(String(expected))) throw new Error("shell integrity manifest invalid");
      const bytes = await hit.arrayBuffer();
      const digest = await crypto.subtle.digest("SHA-256", bytes);
      const actual = Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
      if (actual !== expected) throw new Error("shell integrity mismatch");
    }
  })());
});

// ── activate ─────────────────────────────────────────────────────────────
self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    const keep = new Set([PRECACHE, RUNTIME, CONFIG_CACHE, PUBLIC_CORPUS_CACHE, MORPH_CACHE, GRAPH_CACHE, INFLECTION_CACHE, 'linguistpro-library-audio-v1', 'linguistpro-benyehuda-learning-v1', 'linguistpro-practice-voices-v1']);
    const names = await caches.keys();
    await Promise.all(
      names
        // Evicts stale precache/runtime/config/morph AND any OLD
        // linguistpro-graph-* bucket whose version no longer matches
        // GRAPH_CACHE — so a graph-asset bump cleans itself up here.
        .filter((n) => n.startsWith("linguistpro-") && !keep.has(n))
        .map((n) => caches.delete(n))
    );
    await self.clients.claim();
  })());
});

// ── message ──────────────────────────────────────────────────────────────
// Receive {type:'SKIP_WAITING'} only after the app has reached a safe point.
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "SKIP_WAITING") {
    self.skipWaiting();
  }
  // R12: the shared footer shows the version this worker serves (the page's running version).
  if (event.data && event.data.type === "GET_VERSION" && event.ports && event.ports[0]) {
    event.ports[0].postMessage({ version: CACHE_VERSION.replace(/^v/, "") });
  }
});

// ── fetch ────────────────────────────────────────────────────────────────
self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // never intercept mutations

  const url = new URL(req.url);

  // Only handle same-origin requests. Cross-origin (e.g. dev tools, future
  // CDN) goes straight to network.
  if (url.origin !== self.location.origin) return;

  // The practice player validates its audio packs before adding them to
  // its own offline store. Do not copy them into the runtime cache too.
  if (url.pathname.startsWith('/practice/packs/')) return;

  // Bounded corpus previews are native range requests. Never tee the response
  // into CacheStorage: that would keep downloading after the page cancels.
  // Normal work reads keep their existing runtime/offline strategy.
  if (/^\/data\/benyehuda\/works\/[0-9]+\.json$/.test(url.pathname)
    && url.searchParams.get('preview') === 'bounded-v1'
    && req.headers.get('Range') === 'bytes=0-131071') return;

  // CLG-P8.1: the Telegram Mini App shell is an AUTH surface — never serve it
  // (or its JS) from SW caches: a stale shell could break the initData exchange
  // or resurrect a disabled feature. Network-only. The Telegram webview itself
  // has no SW; this guard is for a regular browser sharing the origin.
  if (url.pathname === "/miniapp.html" || url.pathname.startsWith("/js/miniapp-")) return;

  // Agent Access is also an authorization/consent surface. Never combine a
  // fresh consent shell with stale JS/CSS: that can leave newly introduced
  // controls visible but inert during a one-time OAuth ceremony.
  if (url.pathname === "/agent-access.html" || url.pathname === "/js/agent-access.js" || url.pathname === "/css/agent-access.css") return;

  // Permission changes must use the current form. Never store a draft link or
  // a learner-scoped reference as a CacheStorage key. The anonymous static
  // HTML can show an offline message. Private API calls stay network-only.
  if (url.pathname === '/assistant.html' || url.pathname === '/js/study-access.js' || url.pathname === '/js/study-items.js') return;
  if (url.pathname === '/plan/' || url.pathname === '/plan/index.html') {
    event.respondWith(fetch('/plan/index.html', { cache: 'no-cache' })
      .catch(async () => (await caches.open(PRECACHE)).match('/plan/index.html')));
    return;
  }
  if (url.pathname === '/grammar/' || url.pathname === '/grammar/index.html') {
    event.respondWith(fetch('/grammar/index.html', { cache: 'no-cache' })
      .catch(async () => (await caches.open(PRECACHE)).match('/grammar/index.html')));
    return;
  }
  // Short recordings with permanent names. Safari asks for byte ranges, which CacheStorage cannot answer.
  if (url.pathname.startsWith('/data/grammar/')) return;
  if (url.pathname === '/library.html' && /^plan:pm_/.test(url.searchParams.get('open') || '')) {
    event.respondWith(fetch(req).catch(async () => (await caches.open(PRECACHE)).match('/library.html')));
    return;
  }

  // Product Pulse is an owner-only operational shell. Never let CacheStorage
  // bypass the server-side auth boundary or serve an old contract after deploy.
  if (url.pathname === "/pulse.html") return;

  // YAEL HTML/assets and attempt responses are account-scoped, online-only.
  if (/^\/(?:api\/)?yael(?:\/|$)/i.test(url.pathname)) return;

  // O-015: a plain reload of the only open tab brings a waiting release. The
  // reloading document is already leaving, so nothing else runs this worker's
  // code: answer with an instant self-refresh and activate the waiting worker,
  // whose shell the refresh then loads. Another open tab keeps the toast path.
  if (req.mode === "navigate" && self.registration.waiting && !url.pathname.startsWith("/api/")) {
    event.respondWith(reloadIntoWaitingRelease(req, url));
    return;
  }

  // O-122: the Room's Update fallback asks for its shell from the network (?room_update=). A
  // precached shell matched by pathname would bring the old release back and offer it again.
  if (req.mode === "navigate" && url.pathname === "/library.html" && url.searchParams.has("room_update")) {
    event.respondWith(fetch(req).catch(async () => (await caches.open(PRECACHE)).match("/library.html")));
    return;
  }

  // Refresh the TV preview shell online, keeping the cached shell for offline reads.
  if (req.mode === 'navigate' && url.searchParams.get('tv') === '1' &&
    (url.pathname === '/mediatheque.html' || url.pathname === '/study-library.html')) {
    event.respondWith(fetch(req).catch(async () => (await caches.open(PRECACHE)).match(url.pathname)));
    return;
  }
  // Public work HTML contains work-specific canonical metadata and source
  // text. A cached generic /library.html shell must not replace it online.
  if (req.mode === 'navigate' && url.pathname === '/library.html'
    && (url.searchParams.has('corpus_work') || (url.searchParams.has('public_corpus') && url.searchParams.has('public_work')))) {
    event.respondWith(fetch(req).catch(async () => (await caches.open(PRECACHE)).match('/library.html')));
    return;
  }

  // /api/client-config — network-first with timeout, fall back to cache.
  if (CONFIG_URL_RE.test(url.pathname + url.search)) {
    event.respondWith(networkFirst(req, CONFIG_CACHE, NETWORK_FIRST_TIMEOUT_MS));
    return;
  }

  // MASS-ACCESS I4: public publication reads are the sole API exception.
  // Pointer/catalog reads are network-first with an offline fallback; immutable
  // work snapshots and content-hash audio are cache-first after first access.
  // Corpus ZIPs remain network-only to avoid silently retaining a large archive.
  // Д8-К4 v2: a corpus work's baked Dicta facts go straight into the device's database once — never into a PWA cache
  // (a second copy of the same facts; plan F4_D8K4_V2 К4.2)
  if (url.pathname.startsWith("/data/corpus-parse/") || /^\/api\/public-corpora\/[^/]+\/works\/[^/]+\/parse$/.test(url.pathname)) return;
  // News: an opened article lives in the device database (and the daily sweep removes it); a second copy in
  // CacheStorage would grow by every article read and outlive withdrawal. Network-only.
  if (/^\/api\/public-corpora\/news-[a-z0-9]+\//.test(url.pathname)) return;
  if (req.method === "GET" && url.pathname.startsWith("/api/public-corpora")) {
    if (url.pathname.endsWith("/package")) return;
    // Owner-curated task PDFs are immutable but can be large and are served
    // with byte ranges. Keep them network-only: CacheStorage must never retain
    // a partial 206 response as though it were the complete document, and the
    // app shell must not silently consume the resource-storage quota.
    if (/\/resources\/[A-Za-z0-9_.:-]+\/file$/.test(url.pathname)) return;
    const asset = /\/assets\/[0-9a-f]{64}$/.test(url.pathname);
    const learningSupport = /\/works\/[^/]+\/learning-support$/.test(url.pathname);
    // Под одним workId выходят новые снимки: cache-first только для адреса конкретного снимка.
    const versionedWork = /\/works\/[^/]+$/.test(url.pathname) && /^[a-f0-9]{64}$/.test(url.searchParams.get("snapshot") || "");
    const immutable = versionedWork || learningSupport || asset;
    event.respondWith(asset ? publicCorpusAsset(req) : immutable ? publicCorpusCacheFirst(req) : networkFirst(req, PUBLIC_CORPUS_CACHE, NETWORK_FIRST_TIMEOUT_MS));
    return;
  }

  // Explicitly restored personal MP3 persist independently of shell versions. A miss
  // keeps the normal server path; no provider call or server upload is made by restore.
  if (req.method === 'GET' && /^\/api\/audio\/[a-f0-9]{64}$/.test(url.pathname)) {
    event.respondWith((async () => {
      const cached = await (await caches.open('linguistpro-library-audio-v1')).match(url.pathname);
      if (!cached) return fetch(req);
      const range = req.headers.get('Range');
      if (!range) return cached;
      const file = await cached.blob(), match = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!match || (!match[1] && !match[2])) return new Response(null, {status:416,headers:{'Content-Range':`bytes */${file.size}`}});
      const start = match[1] ? Number(match[1]) : Math.max(0,file.size-Number(match[2]));
      const end = match[1] && match[2] ? Math.min(Number(match[2]),file.size-1) : file.size-1;
      if (start>end || start>=file.size) return new Response(null,{status:416,headers:{'Content-Range':`bytes */${file.size}`}});
      return new Response(file.slice(start,end+1),{status:206,headers:{'Content-Type':'audio/mpeg','Content-Length':String(end-start+1),'Content-Range':`bytes ${start}-${end}/${file.size}`,'Accept-Ranges':'bytes'}});
    })());
    return;
  }
  // All other /api/* — network-only. Don't cache responses (would mask
  // quota/state/upload semantics).
  if (url.pathname.startsWith("/api/")) return;

  // /morph/* — dedicated cache bucket so the opt-in full-tier dict
  // (~5 MB gzipped, ~75 MB decompressed) can be evicted independently of
  // the app shell when quota pressure hits, and so MorphProvider can
  // surgically purge it via caches.delete('/morph/...') in clearCache().
  if (url.pathname.startsWith("/morph/")) {
    event.respondWith(morphCacheStrategy(req));
    return;
  }

  // /data/inflection/* — offline Pealim dataset, dedicated evictable bucket,
  // cache-first with quota guard (same posture as /morph/).
  if (url.pathname.startsWith("/data/inflection/")) {
    event.respondWith(inflectionCacheStrategy(req));
    return;
  }

  // v3.3.6 Knowledge Graph lazy chunks — dedicated versioned bucket.
  // Stale-while-revalidate: first open fetches over the network and
  // populates GRAPH_CACHE; subsequent opens are served instantly from
  // cache (offline-capable). Bumping GRAPH_CACHE_VERSION makes activate
  // evict the old bucket so a graph-asset change is never stale-loaded.
  if (GRAPH_CHUNK_RE.test(url.pathname)) {
    event.respondWith(graphCacheStrategy(req));
    return;
  }

  // The revision namespace survives shell upgrades and rollback workers. Its
  // cache name intentionally does not use the shell's linguistpro-* eviction prefix.
  // The reader verifies the code-pinned manifest and every JSON's bytes.
  if (req.method === 'GET' && /^\/data\/atlas-(?:editions|context)\/a97001(?:rc32)?\/[a-f0-9]{64}\//.test(url.pathname)) {
    event.respondWith((async () => {
      const cache = await caches.open('atlas-editions-v1');
      const cached = await cache.match(req); if (cached) return cached;
      const response = await fetch(req);
      if (response.ok && response.type === 'basic') { try { await cache.put(req, response.clone()); } catch (_) {} }
      return response;
    })());
    return;
  }

  // Static + shell — stale-while-revalidate. Precached assets resolve
  // immediately from cache; runtime assets get cached on first hit.
  event.respondWith(staleWhileRevalidate(req));
});

// ── strategies ───────────────────────────────────────────────────────────
// O-015. Only when no other top-level window runs this worker's code: the
// sole window must be the visible tab reloading this same page (a new tab
// opened beside an old one hides the old one). A refused or stalled activation
// is tried once per 15 s, so the refresh can never loop; the toast stays.
let reloadActivationAt = 0;
async function reloadIntoWaitingRelease(req, url) {
  const normal = () => (url.pathname === "/library.html"
    && (url.searchParams.has("corpus_work") || (url.searchParams.has("public_corpus") && url.searchParams.has("public_work"))))
    ? fetch(req).catch(async () => (await caches.open(PRECACHE)).match("/library.html"))
    : staleWhileRevalidate(req);
  try {
    const waiting = self.registration.waiting;
    if (!waiting || Date.now() - reloadActivationAt < 15000) return normal();
    const windows = (await self.clients.matchAll({ type: "window", includeUncontrolled: true }))
      .filter((c) => c.frameType !== "nested");
    const sole = windows.length === 0 || (windows.length === 1
      && windows[0].visibilityState === "visible"
      && new URL(windows[0].url).pathname === url.pathname);
    if (!sole) return normal();
    reloadActivationAt = Date.now();
    waiting.postMessage({ type: "SKIP_WAITING" });
    // Never await activation here: it waits for this very fetch event to end.
    // The placeholder reloads once the new worker claims it (or after 3 s).
    return new Response(
      '<!doctype html><meta charset="utf-8"><meta name="color-scheme" content="light dark">'
      + "<script>(function(){var done=false;function go(){if(!done){done=true;location.reload();}}"
      + "try{navigator.serviceWorker.addEventListener('controllerchange',go);}catch(e){}setTimeout(go,3000);})();</script>"
      + '<noscript><meta http-equiv="refresh" content="1"></noscript>',
      { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
  } catch (_) {
    return normal();
  }
}

async function staleWhileRevalidate(req) {
  // Try precache first, then runtime cache, then network.
  const precache = await caches.open(PRECACHE);
  const runtime = await caches.open(RUNTIME);
  const navigationShell = req.mode === "navigate" ? await precache.match(new URL(req.url).pathname) : null;
  const cached = (await precache.match(req)) || (await runtime.match(req)) || navigationShell;

  const fetchPromise = fetch(req).then((res) => {
    // Only cache successful, basic (same-origin), non-opaque responses.
    if (res && res.ok && res.type === "basic") {
      // CRITICAL: clone EAGERLY before returning res. Otherwise the
      // page consumes res.body via res.text()/json() and the deferred
      // precache.match(...).then(...) cascade tries res.clone() AFTER
      // the body is already consumed → "Response body is already used"
      // TypeError, which propagates as an unhandled rejection out of
      // event.respondWith and turns the whole FetchEvent into a
      // network error. This breaks every uncached same-origin runtime
      // fetch (heb_morphology.bin, fonts on first hit, etc.).
      const cacheable = res.clone();
      precache.match(req).then((alreadyPrecached) => {
        if (!alreadyPrecached) runtime.put(req, cacheable).catch(() => {});
      });
    }
    return res;
  }).catch((err) => {
    // Network failed. If we have a cached response, the caller already
    // got it; otherwise propagate the error to the page.
    if (cached) return cached;
    throw err;
  });

  // Return cached immediately if available; otherwise wait for network.
  return cached || fetchPromise;
}

async function publicCorpusCacheFirst(req) {
  const cache = await caches.open(PUBLIC_CORPUS_CACHE);
  const cached = await cache.match(req);
  if (cached) return cached;
  const response = await fetch(req);
  if (response && response.ok && response.type === "basic") await cache.put(req, response.clone());
  return response;
}

async function publicCorpusAsset(req) {
  const range = req.headers.get("range");
  if (!range) return publicCorpusCacheFirst(req);
  const cache = await caches.open(PUBLIC_CORPUS_CACHE);
  const fullRequest = new Request(req.url, { method: "GET", credentials: req.credentials, mode: req.mode, redirect: req.redirect });
  let fullResponse = await cache.match(fullRequest);
  if (!fullResponse) {
    fullResponse = await fetch(fullRequest);
    if (!fullResponse || !fullResponse.ok) return fullResponse;
    if (fullResponse.type === "basic") await cache.put(fullRequest, fullResponse.clone());
  }
  const bytes = await fullResponse.arrayBuffer();
  const total = bytes.byteLength;
  const match = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  let start = match && match[1] ? Number(match[1]) : null;
  let end = match && match[2] ? Number(match[2]) : null;
  if (match && start == null && end != null) { start = Math.max(0, total - end); end = total - 1; }
  else { if (start == null) start = 0; if (end == null || end >= total) end = total - 1; }
  if (!match || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || start > end || start >= total) {
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${total}` } });
  }
  const headers = new Headers(fullResponse.headers);
  headers.set("Accept-Ranges", "bytes");
  headers.set("Content-Range", `bytes ${start}-${end}/${total}`);
  headers.set("Content-Length", String(end - start + 1));
  return new Response(bytes.slice(start, end + 1), { status: 206, statusText: "Partial Content", headers });
}

// Knowledge Graph chunk strategy — stale-while-revalidate against the
// versioned GRAPH_CACHE bucket. Cache hit returns instantly while a
// background fetch refreshes the entry; cache miss waits for network
// and stores it. Only same-origin GET (guaranteed by the fetch-handler
// guards above).
async function graphCacheStrategy(req) {
  const cache = await caches.open(GRAPH_CACHE);
  const cached = await cache.match(req);
  const fetchPromise = fetch(req).then((res) => {
    if (res && res.ok && res.type === "basic") {
      const cacheable = res.clone();
      cache.put(req, cacheable).catch(() => {});
    }
    return res;
  }).catch((err) => {
    if (cached) return cached;
    throw err;
  });
  return cached || fetchPromise;
}

async function networkFirst(req, cacheName, timeoutMs) {
  const cache = await caches.open(cacheName);
  let timeoutId;
  const networkPromise = fetch(req).then((res) => {
    if (res && res.ok) cache.put(req, res.clone()).catch(() => {});
    return res;
  });
  const timeoutPromise = new Promise((resolve) => {
    timeoutId = setTimeout(() => resolve(null), timeoutMs);
  });

  try {
    const winner = await Promise.race([networkPromise, timeoutPromise]);
    clearTimeout(timeoutId);
    if (winner) return winner;
    // Timeout — try cache, fall back to a slower network wait.
    const cached = await cache.match(req);
    if (cached) return cached;
    return await networkPromise; // last resort
  } catch (e) {
    const cached = await cache.match(req);
    if (cached) return cached;
    throw e;
  }
}

// Cache-first strategy for /morph/*. Background-revalidates so the dict
// stays fresh when a new tier is deployed. Bound to MORPH_CACHE so callers
// can purge the entire morph bucket atomically. Skips caching when the
// device is within MORPH_QUOTA_THRESHOLD of its storage quota — pertinent
// for iOS Safari where the per-origin quota can be as low as 50-200 MB.
async function morphCacheStrategy(req) {
  const cache = await caches.open(MORPH_CACHE);
  const cached = await cache.match(req);
  const fetchPromise = fetch(req).then(async (res) => {
    if (res && res.ok && res.type === "basic") {
      const ok = await isStorageQuotaSafe();
      if (ok) {
        // Eager-clone before returning res, same caveat as
        // staleWhileRevalidate above.
        const copy = res.clone();
        cache.put(req, copy).catch(() => {});
      }
    }
    return res;
  }).catch((err) => {
    if (cached) return cached;
    throw err;
  });
  return cached || fetchPromise;
}

// Cache-first for /data/inflection/* — identical posture to morphCacheStrategy,
// bound to INFLECTION_CACHE so the dataset can be purged atomically.
async function inflectionCacheStrategy(req) {
  const cache = await caches.open(INFLECTION_CACHE);
  const cached = await cache.match(req);
  const fetchPromise = fetch(req).then(async (res) => {
    if (res && res.ok && res.type === "basic") {
      const ok = await isStorageQuotaSafe();
      if (ok) { const copy = res.clone(); cache.put(req, copy).catch(() => {}); }
    }
    return res;
  }).catch((err) => { if (cached) return cached; throw err; });
  return cached || fetchPromise;
}

async function isStorageQuotaSafe() {
  try {
    if (!self.navigator || !self.navigator.storage || !self.navigator.storage.estimate) {
      // No quota API — assume safe (e.g. old browser). Fail-open.
      return true;
    }
    const est = await self.navigator.storage.estimate();
    if (!est || !est.quota || !est.usage) return true;
    return (est.usage / est.quota) < MORPH_QUOTA_THRESHOLD;
  } catch (_) { return true; }
}

// ── CLG-P4.5 — Web Push (AI_MENTOR_RECON §8): ежедневный нудж «N слов ждут повторения».
// Payload несёт только СЧЁТЧИК (без содержимого, §5/§8); тап открывает Зал (deep-link).
self.addEventListener("push", (event) => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch (_) {}
  const title = data.title || "LinguistPro";
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || "",
    icon: "/icons/icon-192.png",
    badge: "/icons/icon-192.png",
    tag: data.tag || "lp-due-nudge",
    data: { url: data.url || "/library.html" },
  }));
});
self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const url = (event.notification.data && event.notification.data.url) || "/library.html";
  event.waitUntil((async () => {
    const wins = await clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (w.url && w.url.includes("library.html") && "focus" in w) return w.focus();
    }
    return clients.openWindow(url);
  })());
});
