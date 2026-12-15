# Медиатека: пословная синхронизация из меток whisper — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** В Зале внутри звучащей строки ролика Медиатеки подсвечивается произносимое слово, тап по слову во время воспроизведения перематывает на него; метки слов берутся из меток whisper, которые ПК уже кладёт в ASR-ZIP, — для новых и для уже опубликованных роликов.

**Architecture:** Чистый UMD-модуль `row-word-timing.js` выравнивает слова whisper со словами строки (те же слова, по которым считаются глоссы и `span.rm-w[data-w-offset]` Зала) и строит слой, привязанный к строке ключом её слов. Сервер при публикации из очереди Медиатеки (`dailyPublisher`) читает слова из ASR-ZIP и кладёт слой в `source_meta.word_timing` опубликованной карточки; поэтому слой без новых таблиц доходит до устройства (`importBundle`) и до уже открытых копий (`rebaseOlderCopy` переписывает `source_meta`). Зал красит слово в существующем цикле `studio-media-karaoke.js`. Уже опубликованным ролики достраиваются серверной командой через путь правки карточки (`TEXT_ONLY`).

**Tech Stack:** Node.js (CommonJS на сервере, UMD в `public/js`), `node:test`, AdmZip, sqlite3, браузерный Зал (`library-ui.js`).

**Spec:** `docs/superpowers/specs/2026-12-15-mediatheque-word-sync-design.md` (одобрен владельцем 2026-12-15, включая достройку опубликованных).

## Global Constraints

- Схема слоя: `row-word-timing-v1`; поле карточки: `snapshot.library.texts[0].source_meta.word_timing`.
- Слова строки = `ReaderMorph.words(hebrew_niqqud || hebrew_plain)` — ровно как `rowGlossInput` в `publication/glossRowKey.js`; индекс слова = `data-w-offset` в Зале.
- Строка получает слой, только если совпало **≥ 70 %** её слов и совпало первое **или** последнее слово; иначе — без слоя (строка подсвечивается целиком, как сейчас).
- Несовпавшие слова — время, интерполированное между соседними совпавшими.
- Ключ строки строится по согласному скелету слов (без огласовки) — правка только огласовки слой не ломает; правка слов — ломает (слой этой строки не применяется).
- Запросов к Google нет.
- Каждый новый файл `public/js` — `?v=` в `index.html`/`library.html`, строка в `public/sw.js` precache и в `SHELL_INTEGRITY_PATHS` (`server.js`), как у `word-timing-layer.js` (Ф0). `CACHE_VERSION` поднимается при выпуске, не в этом плане.
- Пуш = деплой: в этом плане ничего не пушится; достройка на проде — отдельный шаг владельца после выпуска.
- Телефон — Chrome на iPhone (WebKit): никакого перестроения DOM строки на кадр, только переключение класса у одного span.

## Review Focus

1. Ролик, где редактор объединил или разрезал сегменты (одна строка ↔ две записи времени или наоборот) — слой у таких строк не строится, ничего не падает.
2. Строка, которую исправили после публикации (правка опубликованного), — у неё нет подсветки слов, у соседних есть.
3. Пауза/перемотка/конец строки — подсвеченное слово гаснет, а не «залипает».
4. Тап по слову, когда видео на паузе, — только карточка морфологии, без перемотки; во время воспроизведения — перемотка и карточка морфологии.
5. Большой ролик (час, ~7700 слов) — слой укладывается в разумный размер (≤ 120 КБ JSON) и не замедляет открытие.

---

### Task 1: Чистый модуль выравнивания и слоя

**Files:**
- Create: `public/js/row-word-timing.js` (UMD: `module.exports` и `window.RowWordTiming`)
- Test: `tests/rowWordTiming.test.js`

**Interfaces:**
- Produces:
  - `SCHEMA = 'row-word-timing-v1'`
  - `skeleton(word: string) → string` — без огласовки/кантилляции (U+0591–U+05C7), без пунктуации и maqaf, конечные буквы ך ם ן ף ץ → כ מ נ פ צ.
  - `keyOfWords(words: string[]) → string` — `'w1' + fnv1a32hex(words.map(skeleton).join(' ')) + ':' + words.length`.
  - `alignRow(rowWords: string[], asrWords: {w, s, e}[]) → number[][] | null` — `[[s,e], …]` длиной `rowWords.length` в мс или null по правилу 70 %/якоря.
  - `spansFromEntries(entries, rowCount) → ([startMs, endMs] | null)[]` — из `passport.timing.entries` (`{o, t, end, end_o?, blind?}`, t/end в секундах): строка получает отрезок, только если её запись покрывает ровно эту одну строку и не `blind`.
  - `buildLayer(rows: {order_index, words: string[]}[], spans, asrWords) → {schema, rows: [{order_index, key, w}]} | null` — слова ASR строки = те, чья середина в `[start, end)`.
  - `validateLayer(layer, rowCount) → layer | null` — отбрасывает строки с неверной формой (order_index вне карточки, `w.length` ≠ числу из ключа, не-числа, s > e).
  - `wordsFor(layer, orderIndex, rowWords) → number[][] | null` — null, если ключ не совпадает с `keyOfWords(rowWords)`.
  - `activeWord(w: number[][], tMs: number) → number` — индекс слова с `s ≤ t < e`, иначе последнее начавшееся слово, если `t` < его `e` + 250 мс; иначе −1.

- [ ] **Step 1: Write the failing tests** — `tests/rowWordTiming.test.js`:
  - `skeleton strips niqqud and final letters`: `skeleton('שָׁלוֹם,') === 'שלומ'`.
  - `alignRow matches by skeleton and interpolates a corrected word`: строка `['אני','הולך','הביתה']`, ASR `[{w:'אני',s:0,e:400},{w:'הולכת',s:400,e:900},{w:'הביתה',s:900,e:1500}]` → `[[0,400],[400,900],[900,1500]]` (среднее интерполировано между соседями).
  - `alignRow refuses below 70 percent`: 3 слова строки, совпало 1 → `null`.
  - `alignRow refuses without first-or-last anchor`: строка из 10 слов; в ASR совпали слова 2–8 (7 из 10 = 70 %), первое и последнее — нет → `null`.
  - `spansFromEntries skips merged and blind entries`: entries `[{o:0,t:0,end:2},{o:1,t:2,end:4,end_o:3},{o:3,t:4,end:6,blind:true}]`, rowCount 4 → `[[0,2000],null,null,null]`.
  - `buildLayer then wordsFor round-trips and a changed word drops the row`.
  - `wordsFor keeps the layer when only niqqud changed`.
  - `activeWord inside, in a gap, and after the row`.
  - `validateLayer drops a row whose w length disagrees with its key`.
- [ ] **Step 2: Run** `node --test tests/rowWordTiming.test.js` — Expected: FAIL «Cannot find module».
- [ ] **Step 3: Implement** `public/js/row-word-timing.js`. Выравнивание — LCS по скелетам (строка ≤ 200 слов, O(n·m) достаточно); интерполяция несовпавшего отрезка слов — равными долями между `e` предыдущего совпавшего и `s` следующего (на краях — от начала/до конца отрезка строки).
- [ ] **Step 4: Run** `node --test tests/rowWordTiming.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(word-sync): row word timing alignment and layer`.

### Task 2: Слой при публикации из очереди Медиатеки

**Files:**
- Modify: `editor/mediaJob.js` — экспорт `asrWordsFromZip(buffer) → {w, s, e}[]` (слова всех сегментов `raw/segments.json`/`.jsonl`, поле `words: [{word|text, start, end}]`, секунды → мс, отсортированы; пусто, если слов нет).
- Modify: `publication/materialArchive.js` — `inspectArchive(bytes, {…, asrWords})`: после `text.rows` и `passport` строит слой `RowWordTiming.buildLayer` (слова строки = `ReaderMorph.words(hebrew_niqqud || hebrew_plain)`, отрезки = `spansFromEntries(passport.timing.entries, rows.length)`) и кладёт в `sourceMeta.word_timing`, если не null; в результат — `wordTimingRows: number`.
- Modify: `db/publicationRepo.js:907` — `prepareMediathequeArchive` пробрасывает `input.asrWords` в `inspectArchive` и `wordTimingRows` в ответ.
- Modify: `mediaqueue/dailyPublisher.js:56` — перед `prepareMediathequeArchive` читает ASR-ZIP задания (`queue.asrZipPath(jobId)`), `asrWordsFromZip`; ошибка чтения → `asrWords: []` (публикация не падает).
- Test: `tests/mediathequeWordTiming.test.js`; фикстура — ASR-ZIP с 3 сегментами и словами, собранная в тесте AdmZip; архив — `buildMediaArchive` (`editor/mediaArchive.js`).

**Interfaces:**
- Consumes: Task 1 `buildLayer`, `spansFromEntries`.
- Produces: `source_meta.word_timing` в снимке публикации (схема Task 1); `asrWordsFromZip(buffer)`.

- [ ] **Step 1: Write the failing tests:**
  - `asrWordsFromZip reads whisper words in ms` — 3 сегмента × 2 слова → 6 слов, `s/e` в мс, по возрастанию.
  - `inspectArchive puts word timing into source_meta for matching rows` — архив из `buildMediaArchive` с `he_plain` = текст сегментов (одна строка с исправленным словом) → `snapshot.library.texts[0].source_meta.word_timing.rows.length === 3`, `wordTimingRows === 3`.
  - `inspectArchive without asrWords leaves no layer` — нет `word_timing`, снимок тот же, что до изменения (sha совпадает с вызовом без опции).
  - `dailyPublisher passes job ASR words` — существующий тест-стенд `dailyPublisher` (найти в `tests/` по `createDailyPublisher`), задание с ASR-ZIP со словами → опубликованный снимок содержит `word_timing`.
- [ ] **Step 2: Run** `node --test tests/mediathequeWordTiming.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** по Files выше.
- [ ] **Step 4: Run** `node --test tests/mediathequeWordTiming.test.js` и существующие тесты `materialArchive`/`dailyPublisher`/`editor` (`node --test tests/*aterialArchive*.test.js tests/*ailyPublisher*.test.js tests/editor*.test.js`) — Expected: PASS.
- [ ] **Step 5: Commit** `feat(word-sync): Mediatheque publish carries whisper word timing`.

### Task 3: Правка опубликованной строки снимает её слой

**Files:**
- Modify: `publication/rowCorrections.js` — при правке `hebrew_plain`/`hebrew_niqqud` строки, если `keyOfWords` новых слов ≠ ключу слоя, удалить запись слоя этой строки; пустой слой → удалить `source_meta.word_timing`.
- Test: `tests/rowCorrectionsWordTiming.test.js`

**Interfaces:**
- Consumes: Task 1 `keyOfWords`, `skeleton`.

- [ ] **Step 1: Write the failing tests:** `word correction drops that row's timing only`; `niqqud-only correction keeps timing`; `translation correction keeps timing`.
- [ ] **Step 2: Run** `node --test tests/rowCorrectionsWordTiming.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** его и `node --test tests/*orrection*.test.js` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(word-sync): row correction drops stale word timing`.

### Task 4: Подсветка слова и тап по слову в Зале

**Files:**
- Modify: `public/js/studio-media-karaoke.js` — `bind`/`start` принимают `wordsForRow(rowIdx) → number[][] | null`; в `tick()` при диапазоне ровно из одной строки считает `RowWordTiming.activeWord` и переключает класс `smk-word-active` на `#proTable tbody tr[data-row-idx=r] .rm-w[data-w-offset=k]` (во всех ячейках строки с таким offset); гасит при смене строки, паузе, `stop()`. Новый экспорт `seekToMs(ms)` — перемотка источника без смены строки-цели.
- Modify: `public/js/library-ui.js` (~6977, ~6989) — передаёт `wordsForRow`: слой из `source_meta.word_timing` текущего текста через `RowWordTiming.validateLayer` + `wordsFor(layer, rowIdx, ReaderMorph.words(row.he_niqqud || row.he))` (кешировать по строке до смены текста). Обработчик в фазе захвата на `#proTable`: если `StudioMediaKaraoke.isActive()` и цель — `.rm-w` строки со словами → `seekToMs(s)` и событие идёт дальше (разбор слова открывается как обычно; решение владельца 2026-12-15: во время воспроизведения тап = перемотка **и** разбор; на паузе — только разбор).
- Modify: CSS рядом с правилом `.smk-row-active` (найти grep'ом в `public/css`) — `.smk-word-active` (подложка цвета подсветки строки, без изменения размеров).
- Modify: `public/library.html`, `public/index.html`, `public/sw.js`, `server.js` (`SHELL_INTEGRITY_PATHS`) — подключить `row-word-timing.js?v=1012` (index — тоже, `studio-media-karaoke` там общий).
- Test: `tests/studioMediaKaraokeWords.test.js` (DOM-заглушка как в существующих тестах караоке — найти `tests/*aroke*.test.js`); живая проверка — `scripts/premium/transcribe-shell-check.cjs`-образный прогон не нужен, проверка в браузере в Step 6.

**Interfaces:**
- Consumes: Task 1 `validateLayer`, `wordsFor`, `activeWord`; Task 2 `source_meta.word_timing`.

- [ ] **Step 1: Write the failing tests:** `tick paints the active word span in a single-row range`; `no word paint when the range spans two rows`; `pause and stop clear the word`; `seekToMs sets currentTime in seconds`.
- [ ] **Step 2: Run** `node --test tests/studioMediaKaraokeWords.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** karaoke, library-ui, CSS, подключение.
- [ ] **Step 4: Run** тест + `npm test` — Expected: PASS, 0 fail (кроме двух известных тестов, падающих в основной папке из-за неотслеживаемых данных корпуса — сверить с чистой копией).
- [ ] **Step 5: Browser check** — локальный сервер, карточка с `word_timing` (импорт снимка из теста Task 2 через «Добавить материал» или публичный корпус на локальной базе), YouTube играет → видно подсвеченное слово; тап во время игры перематывает; тап на паузе открывает морфологию; мобильная ширина 390 px.
- [ ] **Step 6: Commit** `feat(word-sync): Room highlights the spoken word and seeks on tap`.

### Task 5: Достройка уже опубликованных роликов

**Files:**
- Modify: `db/publicationRepo.js:1375` — `updateDraftWork` принимает `fields.word_timing` (объект или null) → `text.source_meta.word_timing` (null — удалить); `updateMediathequeMaterial` пропускает `word_timing` (валидировать `RowWordTiming.validateLayer` по числу строк снимка; иначе `PUBLICATION_INPUT_INVALID`).
- Create: `scripts/premium/backfill-mediatheque-word-timing.cjs` — `--dry` (по умолчанию) / `--apply`; для каждого опубликованного задания очереди с `asr_zip_sha256` и опубликованным материалом (поля задания — найти в `mediaqueue/mediaQueueRepo.js`, как `dailyPublisher` запоминает slug/workId): берёт текущий снимок, строит слой из ASR-ZIP + `passport.timing.entries` снимка, пропускает материал, где слой уже равен; `--apply` вызывает `updateMediathequeMaterial(owner, {slug, workId, expectedSnapshotHash, fields:{word_timing}})` по одному, печатает по строке на материал: `slug/workId rows_with_words/rows`.
- Test: `tests/backfillWordTiming.test.js`

**Interfaces:**
- Consumes: Task 1 `buildLayer`, `spansFromEntries`, `validateLayer`; Task 2 `asrWordsFromZip`.

- [ ] **Step 1: Write the failing tests:** `updateMediathequeMaterial sets word_timing and records TEXT_ONLY lineage`; `invalid word_timing is refused`; `backfill dry run changes nothing and reports counts`; `backfill apply is idempotent` (второй прогон — 0 изменений).
- [ ] **Step 2: Run** `node --test tests/backfillWordTiming.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** тест + `npm test` — Expected: PASS.
- [ ] **Step 5: Commit** `feat(word-sync): backfill word timing for published Mediatheque videos`.

## Порядок выпуска (не часть задач, решение владельца)
1. Слить, поднять `CACHE_VERSION`, выпуск одним коммитом и одним пушем.
2. На проде: `node scripts/premium/backfill-mediatheque-word-timing.cjs --dry` → показать владельцу числа → `--apply`.
