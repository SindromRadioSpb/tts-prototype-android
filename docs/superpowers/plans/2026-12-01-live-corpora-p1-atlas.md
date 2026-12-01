# Живые корпуса, фаза 1: общий указатель + Атлас 97001 — план

> Исполнение: Native (Claude в этой сессии), в конце — независимая проверка ветки.

**Цель:** dot правит `ru` элемента Атласа 97001 и строку слоя «В контексте (ИИ)»; правка сразу на сайте, в общем журнале, откат одной кнопкой; пометки слов ученика не теряются.

**Спецификация:** [2026-12-01-live-corpora-design.md](../specs/2026-12-01-live-corpora-design.md).

## Находки, уточняющие спецификацию

- Пометки слов в Атласе (`atlas-words.js`) ключуются `editionKey(atlas, section, content_pack_sha256 + ':structure:' + structure_revision)` и проверяются по `he/he_niqqud/ru` (`sameSource`, `verifyOccurrence`). Новая ревизия меняет ключ **всех** разделов. Поэтому исправленное издание пишет в каждый раздел `occurrence_compatibility` со scoped-строками (`purposes.lexical`, `purposes.term_context`) и явными прежними `text_key`, плюс `identity:"hebrew"` — с этим флагом `sameSource`/`verifyOccurrence` не сравнивают `ru`. Без флага поведение прежнее (старые издания не меняются).
- Банк «Найди» и `train/terms.json` перевод не используют: `find.json` сохраняется, обновляется только `built_from.sections`; `terms.json` — байт в байт.
- Поиск содержит перевод: пересобирается `scripts/atlas/build-search-index.cjs`.
- Слой ИИ 97001: пакет `atlas-context/a97001/<pin>/`, манифест связан с ревизией и хэшем манифеста издания, файл раздела — с `source_revision` (= `AtlasContextContract.revision(describe(glossRows))`, `ru` входит).
- Издание ~120 МБ из-за картинок: картинки и неизменённые файлы — жёсткие ссылки.

## Задачи

1. **Указатели.** `migrations/107_live_edition_pointers.sql`; `publication/liveEditions.js` → `createLiveEditions({db})` → `{get(corpus, scope), set(corpus, scope, ptr), list(corpus)}`; `GET /api/live-editions/:corpus/:scope` (no-cache, ETag). Тест: нет строки → 404 `LIVE_EDITION_NONE`; после `set` — тот же объект.
2. **Сборщик издания** `lib/atlasLiveEdition.js` → `buildCorrected({editionsDir, contextRoot, gitContextRoot, base:{revision, manifest_sha256, context_pin}, changes, batchId})` → `{revision, manifest_sha256, context_pin, results}`. `changes`: `{item_id, field:'russian'|'gloss', expected, replacement}`. Коды отказа: `ATLAS_ITEM_NOT_FOUND`, `CORRECTION_EXPECTED_MISMATCH`, `CORRECTION_REPLACEMENT_INVALID`, `CORRECTION_ROW_DUPLICATE`, `noop`. Тесты на синтетическом издании: ключи пометок и порядок до/после совпадают для всех элементов обеих целей; исправленный `ru` в разделе и в поиске; картинка — та же inode; слой ИИ проходит `validate` с новым `source_revision`; откат-правка возвращает `ru`.
3. **Журнал и указатель** `lib/atlasCorrections.js` → `createAtlasCorrections({db, transaction, liveEditions, builder, genesis})` → `{apply, rollback, owns, list}` по образцу `news/newsCorrections.js` (идемпотентность, `slug='atlas-a97001'`, `public_work_id=item_id`). Последовательно (замок в процессе). Сборка вне транзакции, затем одна транзакция: журнал + указатель.
4. **Маршруты:** `POST/GET /api/corpora/atlas/editor/corrections`, `POST …/rollback` в `mediaQueueRoutes` (ключ dot); вкладка журнала Медиатеки откатывает правку Атласа через делегата; `reconcile` публикаций не трогает `atlas`.
5. **Клиент:** `AtlasEdition.resolve(id)` (указатель → localStorage → пин кода), `client(id)` использует решённый пин; Зал ждёт `resolve` перед открытием атласа; `/data/atlas-context` читает сначала том; флаг `identity:"hebrew"` в `atlas-words.js`; ссылка на место правки в журнале Медиатеки.
6. **dot:** раздел в `mediaqueue/dotTask.md`; версии, CACHE_VERSION, тесты, E2E на копии прод-издания, выпуск.

## Что проверить отдельно (Review Focus)

- Нет сети при первом открытии после правки → открывается последний известный указатель, а не «пустой» атлас.
- Две правки подряд одного раздела → второй `expected` — текст после первой.
- Откат первой из двух правок одного элемента → отказ `CORRECTION_EXPECTED_MISMATCH` (поздняя правка сохраняется).
- Удаление ревизии-основания с тома не ломает указатель (жёсткие ссылки — копии, не ссылки на путь).
- Пометка ученика на исправленном элементе остаётся действительной.
