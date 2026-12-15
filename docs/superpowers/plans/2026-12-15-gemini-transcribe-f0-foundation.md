# Gemini Transcribe — Ф0 «Фундамент» Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Браузерные модули для `gemini-transcribe-1` (файл → текст + метки слов) и `gemini-transcribe-live-1` (микрофон → живой текст), необязательный публикуемый слой меток слов, одноразовое пояснение о тарифе, живые проверки и скрипт пилота — без видимых функций для ученика (они в Ф1/Ф2).

**Architecture:** Вариант А спеки: всё в браузере ключом Gemini ученика (тот же ключ, что `geminiKey()` в `public/js/word-gloss-ai.js`). Файл → Files API → `POST /v1beta/interactions`. Live → браузер сам выписывает одноразовый токен (`/v1beta/auth_tokens`, CORS подтверждён) → WebSocket `BidiGenerateContentConstrained?access_token=`. Сервер (`server.js`) не меняется. Все сетевые функции принимают `deps` (`fetch`, `WebSocket`, `apiKey`) — как `public/js/youtube-asr.js`, поэтому тестируются в node без сети.

**Tech Stack:** ванильный JS UMD-модули в `public/js/` (шаблон: `(function(root,factory){… module.exports … root.X = api})`), тесты `node:test` в `tests/*.test.js` (запуск `npm test` → `scripts/test-unit.js`), AudioWorklet.

**Spec:** `docs/superpowers/specs/2026-12-15-gemini-transcribe-design.md`

## Global Constraints

- Модели: `gemini-transcribe-1`, `gemini-transcribe-live-1` (ровно эти строки; без автоматического fallback на другую модель).
- Ключ ученика уходит только в Google: заголовком `x-goog-api-key`; в URL WebSocket — только одноразовый токен, никогда ключ.
- Режим распознавания — только verbatim; `smart` в Ф0 не используется.
- Язык по умолчанию `["he-IL"]`; `customVocabulary` ≤ 1000 строк (лишнее отбрасывать, не слать).
- Метки слов: offsets провайдера вида `"0.560s"` → целые миллисекунды; `start_index`/`end_index` — **байтовые UTF-8** смещения.
- Длинные записи: окна `AsrTranscript.asrWindows(durationSec)` (900 с, перекрытие 30 с) + `Mp3Slice.sliceChunks`; абсолютное время = офсет окна + метка провайдера.
- HTTP 200 без принятого звука — ошибка `AUDIO_NOT_INGESTED`, никогда не успех.
- Слой слов — схема `studio-word-timing-v1`, необязательный; где его нет или хэш строки не совпал — строковое поведение как сейчас.
- Любая новая строка интерфейса — ключ в `public/i18n/locales/{ru,he,en}.js` (fallback `tt()` мёртв); правка локали → в том же коммите `?v=` локалей во всех `public/*.html` с locale-тегами, в `public/sw.js` и `server.js`, затем `node tests/i18n.smoke.js --write-lock`.
- Ничего не пушить: пуш = деплой. Выпуск — отдельным решением владельца.

## Review Focus

1. **Иврит с огласовкой/знаками в тексте и байтовые смещения** — многобайтовые символы (иврит 2 байта, огласовка, `״`, эмодзи 4 байта) должны давать правильные символьные границы; тест в Task 1.
2. **«Успех» без звука** (ссылка YouTube, пустой текст, нет `audio` в `input_tokens_by_modality`) — должно быть `AUDIO_NOT_INGESTED`; тест в Task 1 на реальной форме ответа из зонда 2026-12-15.
3. **Обрыв live `1011 high demand` до окончательного текста** — результат = final + последний interim с `unconfirmed:true` и причиной `overloaded`; тест в Task 4.
4. **Правка строки после построения слоя** (edit_text/split/merge/edit_timing/replace_text_layout) — слой только этой строки (или всех при replace_text_layout) пропадает, остальные целы; `offset`/`retime` пересчитывают метки; тест в Task 3.
5. **Шов окон длинной записи** — слово в зоне перекрытия 30 с не дублируется и не теряется; тест в Task 2.

---

### Task 1: Нормализация ответа transcribe-1, гейт «звук не принят», классификация отказов

**Files:**
- Create: `public/js/transcribe-client.js`
- Test: `tests/transcribeClient.test.js`
- Create: `tests/fixtures/transcribe/he-sample-interaction.json` (копия ответа зонда: текст «וזה שורף אותי…», 37 `word_info`, `usage` с `audio:458`)
- Create: `tests/fixtures/transcribe/youtube-empty-interaction.json` (`status:"completed"`, `usage.input_tokens_by_modality:[{modality:"text",tokens:1}]`, `total_output_tokens:0`, без `steps`)

**Interfaces:**
- Produces (`window.TranscribeClient` / `module.exports`):
  - `MODEL = 'gemini-transcribe-1'`
  - `parseOffsetMs(s: string) -> number|null` — `"0.560s"` → 560; мусор → null.
  - `normalizeInteraction(json) -> { text: string, words: Array<{text, start_ms, end_ms, speaker: string|null, char_start, char_end}>, usage: { audioTokens: number, outputTokens: number } }`
  - `assertAudioIngested(norm, { durationSec }) -> void` — бросает `Error` с `code:'AUDIO_NOT_INGESTED'`, если `usage.audioTokens === 0`, или если `durationSec >= 3` и `text.trim() === ''` и `outputTokens === 0`.
  - `classifyTranscribeError(status: number, bodyText: string) -> { code: 'KEY'|'QUOTA'|'OVERLOADED'|'FORMAT'|'TRUNCATED'|'OTHER', retryable: boolean }` — 400 c `API key`/401/403 → KEY; 429 → QUOTA (retryable:false, если тело упоминает `per day`, иначе true); 500/503 → OVERLOADED (retryable:true); 400 c `mime_type`/`Unsupported` → FORMAT.

- [ ] **Step 1: Write the failing tests** — `tests/transcribeClient.test.js`:
  - `parseOffsetMs('0.560s') === 560`, `parseOffsetMs('12.08s') === 12080`, `parseOffsetMs('x') === null`.
  - `normalizeInteraction(heFixture)`: `words.length === 37`; `words[0]` → `{text:'וזה', start_ms:80, end_ms:560}`; для каждого слова `norm.text.slice(w.char_start, w.char_end) === w.text`; `usage.audioTokens === 458`.
  - Синтетический ответ с текстом `'שָׁלוֹם 😀 עוֹלָם'` и байтовыми индексами, посчитанными через `Buffer.from(...)` — срезы по `char_start/char_end` совпадают с `text` каждого слова.
  - `assertAudioIngested(normalizeInteraction(youtubeEmptyFixture), {durationSec:60})` бросает `code==='AUDIO_NOT_INGESTED'`; на heFixture с `durationSec:18` не бросает.
  - `classifyTranscribeError` на 4 случаях выше, включая тело зонда `"Unsupported mime_type '' in audio content"` → FORMAT.
- [ ] **Step 2: Run** `node --test tests/transcribeClient.test.js` — Expected: FAIL (`Cannot find module`).
- [ ] **Step 3: Implement** функции в `public/js/transcribe-client.js` (UMD, `root.TranscribeClient`). Байт→символ: построить по `TextEncoder` префиксную карту «байтовый офсет → индекс UTF-16» один раз на текст. Текст: `steps[].content[].text` (первый непустой); слова: `annotations[]` с `type==='word_info'`.
- [ ] **Step 4: Run** `node --test tests/transcribeClient.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(transcribe): normalize transcribe-1 interaction + audio-ingest gate`

### Task 2: Сеть transcribe-1 — загрузка, запрос, окна длинной записи

**Files:**
- Modify: `public/js/transcribe-client.js`
- Test: `tests/transcribeClient.test.js`

**Interfaces:**
- Consumes: Task 1; `AsrTranscript.asrWindows`, `Mp3Slice.buildFrameMap/isSliceable/sliceChunks` (как в `public/js/gemini-files.js`).
- Produces:
  - `buildTranscribeRequest({ fileUri, mimeType, languageCodes=['he-IL'], customVocabulary=[], words=true, speakers=false }) -> object` — тело Interactions: `{ model, input:[{type:'audio', uri, mime_type}], generation_config:{ transcription_config:{ language_codes, custom_vocabulary?, mode:{ type:'verbatim', timestamp_granularities?:['word'], diarization_mode?:'speaker' } } } }`; `custom_vocabulary` обрезается до 1000 и опускается, если пуст.
  - `uploadAudio(deps, blob, mimeType) -> Promise<{ uri, mimeType }>` — resumable upload `https://generativelanguage.googleapis.com/upload/v1beta/files`, ждать `state==='ACTIVE'` (опрос `GET files/{name}`, ≤ 60 с).
  - `transcribeOnce(deps, { fileUri, mimeType, durationSec, ...opts }) -> Promise<Norm>` — POST, при не-2xx бросает `Error{code, retryable, status}` из `classifyTranscribeError`; затем `assertAudioIngested`.
  - `transcribeFile(deps, { blob, mimeType, durationSec, ...opts, onProgress? }) -> Promise<{ text, words, windows: number }>` — mp3 и `durationSec > 900` → окна; иначе один вызов. Слова окна сдвигаются на `startSec*1000`.
  - `stitchWindowWords(perWindow: Array<{startSec, endSec, words}>) -> words[]` — шов по середине перекрытия: из окна k берутся слова с `start_ms < seam_k`, из окна k+1 — с `start_ms >= seam_k`, где `seam_k = (windows[k+1].startSec + windows[k].endSec)/2 * 1000`.
- [ ] **Step 1: Write the failing tests:**
  - `buildTranscribeRequest({fileUri:'u', mimeType:'audio/mpeg'})` deep-equals ожидаемому телу (verbatim + `['word']`, `language_codes:['he-IL']`, без `custom_vocabulary`); с 1200 терминами → длина 1000.
  - `transcribeOnce` с fake `fetch`, отдающим heFixture → 37 слов; отдающим youtubeEmptyFixture → reject `AUDIO_NOT_INGESTED`; 429 c `per day` → reject `{code:'QUOTA', retryable:false}`; проверить, что `fetch` получил заголовок `x-goog-api-key` и URL без ключа.
  - `stitchWindowWords`: два окна `[0,900]`, `[870,1800]`, слово `t:'א'` на 880 с в обоих → в результате ровно одно; слова строго возрастают по `start_ms`.
- [ ] **Step 2: Run** `node --test tests/transcribeClient.test.js` — Expected: новые тесты FAIL.
- [ ] **Step 3: Implement** функции; `transcribeFile` повторяет `retryable` ошибки окна до 2 раз с паузой 5 с, `QUOTA` без повтора.
- [ ] **Step 4: Run** `node --test tests/transcribeClient.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(transcribe): files upload, interactions call, windowed long audio`

### Task 3: Слой меток слов `studio-word-timing-v1`

**Files:**
- Create: `public/js/word-timing-layer.js`
- Test: `tests/wordTimingLayer.test.js`

**Interfaces:**
- Consumes: `words[]` формы Task 1 (`{text,start_ms,end_ms}`); сегменты дорожки `studio-caption-track-v1` (`{caption_segment_id, start_ms, end_ms, text}`); операции `public/js/media-package-core.js` (`offset`, `retime`, `edit_timing`, `edit_text`, `split`, `merge`, `replace_text_layout`, `edit_speaker`). В спеке «shift» = операция `offset`.
- Produces (`window.WordTimingLayer`):
  - `SCHEMA = 'studio-word-timing-v1'`, `VERSION = 1`.
  - `linesFromWords(words, { pauseMs=600, maxMs=15000 }={}) -> Array<{ start_ms, end_ms, text, words }>` — новая строка после слова, оканчивающегося на `.?!…`, или перед паузой ≥ pauseMs, или если строка достигла maxMs; `text` = тексты слов через пробел.
  - `async buildLayer(segmentsWithWords: Array<{caption_segment_id, text, words}>) -> { schema, version, entries: Array<{ caption_segment_id, text_sha256, words: Array<{t, s, e}> }> }` — `text_sha256` = sha256 hex от NFC-текста сегмента (тот же алгоритм, что `sha256Hex` в media-package-core).
  - `applyOperation(layer, operation) -> layer` — `offset`: `s,e += delta_ms`; `retime`: `Math.round(x*scale)+delta_ms`; `edit_timing`/`edit_text`/`split`/`merge`: удалить записи затронутых id (`caption_segment_id`, `tombstoned_caption_segment_ids`); `replace_text_layout`: удалить всё; `edit_speaker`: без изменений. Не мутирует вход.
  - `async wordsForSegment(layer, segment) -> Array<{text,start_ms,end_ms}>|null` — null, если записи нет или `text_sha256` ≠ хэш текущего текста.
  - `validateLayer(json) -> { ok: boolean, error?: string }` — для приёма слоя из публикации/синхронизации/архива: схема, версия, монотонность `s<=e`, неотрицательность.
- [ ] **Step 1: Write the failing tests** (на 37 словах heFixture из Task 1):
  - `linesFromWords` даёт строки, где первая кончается на `הלך.`; ни одна строка не длиннее 15000 мс; конкатенация всех слов = исходные слова.
  - `buildLayer` → `wordsForSegment` возвращает слова; после смены текста сегмента (`text+' x'`) → null.
  - `applyOperation(offset 500)` сдвигает все `s/e` на 500; `retime {scale:1.05, delta_ms:-200}` по формуле; `edit_text` на сегменте B удаляет только B; `merge` удаляет оба tombstoned; `replace_text_layout` → `entries.length===0`; `edit_speaker` → тот же слой (deepEqual).
  - `validateLayer` отвергает чужую схему, `s>e`, отрицательные метки.
- [ ] **Step 2: Run** `node --test tests/wordTimingLayer.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `public/js/word-timing-layer.js` (UMD).
- [ ] **Step 4: Run** `node --test tests/wordTimingLayer.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(transcribe): optional publishable word-timing layer v1`

### Task 4: Live-клиент — токен, setup, PCM, редьюсер текста, обрыв

**Files:**
- Create: `public/js/live-transcribe-client.js`
- Create: `public/js/live-pcm-worklet.js` (AudioWorkletProcessor `lp-pcm-capture`: шлёт в `port` Float32 кадры канала 0)
- Test: `tests/liveTranscribeClient.test.js`

**Interfaces:**
- Produces (`window.LiveTranscribeClient`):
  - `MODEL = 'models/gemini-transcribe-live-1'`
  - `buildSetup({ languageCodes=['he-IL'], customVocabulary=[], pushToTalk=false }) -> object` — `{ model, generationConfig:{responseModalities:['TEXT']}, inputAudioTranscription:{ languageCodes, customVocabulary? }, realtimeInputConfig?:{ automaticActivityDetection:{ disabled:true } } }` (последнее только при pushToTalk).
  - `buildTokenRequest(setup, { now=Date.now(), expireMinutes=30 }) -> { uses:1, expireTime: ISO, bidiGenerateContentSetup: setup }`
  - `toPcm16k(float32: Float32Array, inputRate: number) -> Int16Array` — линейный ресемплинг к 16000, клип [-1,1].
  - `createTranscriptReducer() -> { apply(msg), close(code, reason), result() }`; `result() -> { text, finals: string[], lastInterim: string, unconfirmed: boolean, endReason: null|'normal'|'overloaded'|'time_limit'|'network'|'key' }`. Verbatim: final дописывается к `finals`; `text` = finals через пробел + (если закрыто не нормально и `lastInterim` длиннее хвоста) остаток interim, тогда `unconfirmed:true`.
  - `classifyClose(code, reason) -> endReason` — 1000 → normal; 1011 / `high demand` → overloaded; 1008 → key; reason с `duration`/`time limit` → time_limit; прочее → network.
  - `async startSession(deps, { setup, onInterim, onFinal, onEnd }) -> { sendPcm(int16), activityStart(), activityEnd(), end() }` — `deps.fetch` выписывает токен (`POST /v1beta/auth_tokens`, заголовок `x-goog-api-key`), `new deps.WebSocket(WSS_CONSTRAINED + '?access_token=' + encodeURIComponent(token.name))`, первым шлёт `{setup}`, аудио — `{realtimeInput:{audio:{data:base64, mimeType:'audio/pcm;rate=16000'}}}`, `end()` шлёт `{realtimeInput:{audioStreamEnd:true}}`.
  - `async startMicrophone(session, { audioContext? }) -> { stop() }` — `getUserMedia({audio:{channelCount:1, echoCancellation:true, noiseSuppression:true}})` → worklet → `toPcm16k` → `sendPcm` порциями по 1600 сэмплов (100 мс). Только браузер; в node не тестируется.
- [ ] **Step 1: Write the failing tests:**
  - `buildTokenRequest(buildSetup({}), {now: Date.parse('2026-12-15T12:00:00Z')})` → `expireTime==='2026-12-15T12:30:00.000Z'`, `uses===1`.
  - `toPcm16k` из 48000 Гц синуса длиной 4800 → длина 1600; значение 2.0 клипуется в 32767.
  - Редьюсер на последовательности зонда (interim'ы растут, final нет, `close(1011,'This model is currently experiencing high demand…')`) → `unconfirmed:true`, `endReason:'overloaded'`, `text` = последний interim.
  - Редьюсер: два final + `close(1000)` → `text` = два final через пробел, `unconfirmed:false`.
  - `startSession` с fake fetch/WebSocket: URL WebSocket содержит `access_token=` и **не** содержит ключ; первое сообщение — `setup`; `end()` шлёт `audioStreamEnd`.
- [ ] **Step 2: Run** `node --test tests/liveTranscribeClient.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** оба файла.
- [ ] **Step 4: Run** `node --test tests/liveTranscribeClient.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(transcribe): live client with ephemeral token, PCM worklet, drop-safe reducer`

### Task 5: Пояснение о тарифе и тексты ошибок (ru/he/en)

**Files:**
- Create: `public/js/transcribe-notice.js`
- Modify: `public/i18n/locales/ru.js`, `public/i18n/locales/he.js`, `public/i18n/locales/en.js`
- Modify: `?v=` локалей во всех `public/*.html` с locale-тегами, `public/sw.js`, `server.js`; `tests/i18n.locale-version.lock.json` (через `--write-lock`)
- Test: `tests/transcribeNotice.test.js`

**Interfaces:**
- Produces (`window.TranscribeNotice`):
  - `STORAGE_KEY = 'linguistpro.transcribe.notice.v1'`
  - `needsNotice(storage) -> boolean`, `markShown(storage) -> void`
  - `async ensureNoticeShown({ storage, t, mount }) -> void` — если нужно, показывает неблокирующую карточку (кнопка «Понятно» → `markShown`), не ждёт согласия: отправка звука не блокируется (решение владельца 2).
  - `errorMessageKey(code) -> string` — `transcribe.error.<code>` для `AUDIO_NOT_INGESTED, KEY, QUOTA, OVERLOADED, FORMAT, TRUNCATED, OTHER` и `transcribe.live.<endReason>` для `overloaded, time_limit, network, key`.
- Локали — ключи `transcribe.notice.title`, `transcribe.notice.body`, `transcribe.notice.ok`, все `transcribe.error.*`, `transcribe.live.*`. Русский текст пояснения (he/en — перевод по смыслу):
  - title: «Распознавание речи Google»
  - body: «Звук отправляется в Google вашим ключом Gemini. На бесплатном тарифе Google может использовать записи для улучшения своих продуктов, на платном — нет. Платный тариф включается в Google AI Studio → Billing.»
  - ok: «Понятно»
  - `transcribe.error.AUDIO_NOT_INGESTED`: «Google не принял звук: ответ пустой. Материал не создан.»
  - `transcribe.live.overloaded`: «Google сейчас перегружен и оборвал запись. Сохранён последний распознанный текст — он не подтверждён.»
- [ ] **Step 1: Write the failing test** — `needsNotice` true на пустом хранилище, false после `markShown`; `errorMessageKey('QUOTA')==='transcribe.error.QUOTA'`; для каждого кода из списка ключ существует в `require('../public/i18n/locales/ru.js')`, `he.js`, `en.js` (непустая строка).
- [ ] **Step 2: Run** `node --test tests/transcribeNotice.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** модуль и ключи локалей; бамп `?v=` локалей везде; `node tests/i18n.smoke.js --write-lock`.
- [ ] **Step 4: Run** `node --test tests/transcribeNotice.test.js tests/i18n.smoke.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(transcribe): tier notice + error copy in ru/he/en`

### Task 6: Подключение модулей к страницам и проверка в браузере

**Files:**
- Modify: `public/index.html`, `public/library.html` — теги `<script src="/js/transcribe-client.js?v=1">`, `word-timing-layer.js`, `live-transcribe-client.js`, `transcribe-notice.js` после `asr-transcript.js`/`mp3-slice.js`.
- Modify: `public/sw.js` (список precache) и `server.js` (список ассетов рядом со списком локалей) — новые файлы включая `live-pcm-worklet.js`.
- Create: `scripts/premium/transcribe-shell-check.cjs` — Playwright: открыть локальный сервер, Студию и Зал, проверить `typeof window.TranscribeClient.transcribeFile === 'function'`, то же для `WordTimingLayer`, `LiveTranscribeClient`, `TranscribeNotice`; `fetch('/js/live-pcm-worklet.js')` → 200 c `javascript` MIME; нет ошибок в консоли от новых файлов.
- [ ] **Step 1: Run** `node scripts/premium/transcribe-shell-check.cjs` до правок — Expected: FAIL (модули не определены).
- [ ] **Step 2: Add** теги и списки ассетов.
- [ ] **Step 3: Run** `node scripts/premium/transcribe-shell-check.cjs` — Expected: PASS для обеих страниц. Затем `npm test` — Expected: всё зелёное (замки версий ассетов/локалей тоже).
- [ ] **Step 4: Commit** `feat(transcribe): wire foundation modules into Studio and Room`

### Task 7: Живые проверки (бесплатно с `--dry`, платный прогон — по разрешению владельца)

**Files:**
- Create: `scripts/premium/transcribe-live-smoke.cjs`
- Modify: `package.json` — `"smoke:transcribe:live": "node scripts/premium/transcribe-live-smoke.cjs"`

**Interfaces:**
- Consumes: Task 1–4 через `require('../../public/js/…')`, Node 22 global `fetch`/`WebSocket`, ключ `GEMINI_API_KEY` из `.env` (читать, не печатать; в выводе только «ключ найден»).
- Проверки (каждая печатает PASS/FAIL и причину):
  1. `file-words`: `scripts/premium/fixtures/ingest/audio/he-sample.mp3` → `transcribeFile` → ≥ 30 слов, монотонные метки, текст содержит `מחר יום חדש`.
  2. `youtube-not-ingested`: Interactions с `uri: https://www.youtube.com/watch?v=eLYgTqNFn-s`, `mime_type:'audio/mpeg'` → ожидается `AUDIO_NOT_INGESTED` (если вдруг звук принят — печатать `YOUTUBE NOW SUPPORTED`, не FAIL: это сигнал для отдельного решения по спеке §8).
  3. `live-token-stream`: ffmpeg → PCM 16 кГц того же mp3 → `startSession` → ≥ 1 interim, в итоговом тексте `שורף`; `endReason` печатается как есть (`overloaded` = PASS с пометкой).
  - `--dry`: только печатает план запросов и оценку токенов, сеть не трогает.
- [ ] **Step 1: Run** `npm run smoke:transcribe:live -- --dry` — Expected: план из 3 проверок, без сети.
- [ ] **Step 2: Run (только с разрешения владельца)** `npm run smoke:transcribe:live` — Expected: 3 × PASS (пометки допустимы).
- [ ] **Step 3: Commit** `test(transcribe): owner-gated live smoke for file, YouTube gate and live stream`

### Task 8: Скрипт пилота качества иврита (Ф0.4)

**Files:**
- Create: `scripts/research/transcribe-pilot.cjs`
- Create: `docs/research/gemini-transcribe/README.md` — формат манифеста и как запускать.

**Interfaces:**
- Вход: манифест JSON `[{ id, file, category: 'news'|'interview'|'lecture'|'talk'|'noisy', reference?: path-to-text }]` (30 записей подбирает владелец).
- Для каждой записи: (а) нынешний путь — `AsrTranscript.ASR_PROMPT` + `gemini-flash-latest` окнами, как `gemini-files.js`; (б) `TranscribeClient.transcribeFile`. Метрики: CER против `reference` (если есть) и CER между движками; доля длительности без текста (`AsrTranscript.findCoverageGaps`); токены/стоимость из `usage`.
- Отдельный флаг `--long-no-slice <file>` (запись ≥ 1 ч): один вызов transcribe-1 без окон → сравнение меток слов с оконным прогоном (медиана |Δ| по совпавшим словам, доля слов с |Δ| > 2 с) — отвечает, можно ли убрать нарезку.
- Выход: `docs/research/gemini-transcribe/<дата>/results.json` + `summary.md` (таблица по категориям). CER — по согласному скелету: снять огласовку (U+0591–U+05C7), пунктуацию, привести конечные буквы.
- [ ] **Step 1: Write the failing test** `tests/transcribePilot.test.js` — `skeleton('הַמְּכוֹנָה עוֹבֶדֶת.') === 'המכונה עובדת'`; `cer('אבג','אבד') ≈ 1/3`; `summarize` группирует по `category` и считает медиану.
- [ ] **Step 2: Run** `node --test tests/transcribePilot.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** `skeleton`, `cer`, `summarize` (экспортируются из скрипта) и раннер с `--dry` (печатает оценку токенов: 25 ток/с для transcribe-1, 32 ток/с для flash).
- [ ] **Step 4: Run** `node --test tests/transcribePilot.test.js` — Expected: PASS; `node scripts/research/transcribe-pilot.cjs --manifest <пример из README> --dry` — печатает план без сети.
- [ ] **Step 5: Commit** `research(transcribe): Hebrew quality pilot runner (owner-run)`

---

## После Ф0

Запуск пилота на 30 записях и выпуск — решения владельца. Ф1 (пословная синхронизация в Студии, Зале и Медиатеке, словарь терминов) и Ф2 (голосовые упражнения) — отдельные планы поверх интерфейсов этого.
