# dot-редактор, волна 1: правки Медиатеки — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** dot ключом редактора правит перевод строк опубликованных уроков Медиатеки; правка выходит сразу, лежит в журнале, откатывается; ссылка, таймкоды, архив и прогресс ученика сохраняются; 121 правка аудита 28–30.11 применена на проде.

**Architecture:** Чистые модули (правка снимка, пересборка архива, ключ слоя пояснений) + одна функция репозитория публикации, которая применяет пакет правок одной ревизией на корпус, пишет журнал и связь отпечатков. Публичный API урока отдаёт `continuity`, по которой Зал обновляет локальную копию на месте (тот же `texts.id`).

**Tech Stack:** Node.js, sqlite3, node:test, adm-zip/jszip; клиент — ESM `public/db/local-db.js` (OPFS SQLite), UMD-модули `public/js/*`.

**Spec:** `docs/superpowers/specs/2026-12-01-dot-corrections-design.md`

## Global Constraints

- Разрешённое поле волны 1: только `russian` строки (в архиве `ru`). Любое другое поле → отказ `CORRECTION_FIELD_FORBIDDEN`.
- Правило «было»: строка меняется, только если текущее значение **точно** равно `expected`; иначе `rejected{code:'CORRECTION_EXPECTED_MISMATCH'}`, остальные правки идут.
- `replacement` — непустая строка ≤ 2000 символов, без `\n`; одинаковое с текущим → `noop`.
- Все правки одного корпуса в пакете → одна ревизия (одна новая редакция).
- dot пишет «от имени владельца» (как `mediaqueue/dailyPublisher.js`), в журнале и аудите — `editor:<editor_id>`.
- Ключ `lpne_` принимается только на `/api/media-queue/editor/*` (новые маршруты там же).
- Таймкоды/иврит/строки/медиа/права не меняются — тест сравнивает их до/после.
- Выпуск: один полный коммит и один пуш; bump версий + `CACHE_VERSION` SW по `docs/architecture/AGENT_OPERATIONS_GUIDE.md`; i18n-строки сразу в ru/en/he.
- Миграция — следующий номер `105_publication_corrections.sql`.

## Review Focus

1. Второй пакет по тому же уроку после первого (отпечаток уже сменился) — строки, не тронутые первым, должны применяться (Task 4 тест `second batch on changed snapshot`).
2. Откат правки, поверх которой уже легла более поздняя правка той же строки — откат этой строки отклоняется, не затирает (Task 5 тест `rollback refuses overwritten row`).
3. У владельца открыт свой черновик в корпусе `DAILY_SLUG` — правка отказывает `DRAFT_VERSION_CONFLICT`, черновик владельца не тронут (Task 4 тест `owner draft blocks`).
4. Ученик открыл урок со старой локальной копией и сам правил строку — его строка остаётся, остальные обновлены, `texts.id` тот же (Task 7 тест `learner edit wins`).
5. Урок, опубликованный двумя ревизиями назад (цепочка из 2 звеньев) — Зал переносит по составной цепочке (Task 6 тест `two-hop continuity`).

---

### Task 1: Миграция журнала и связи отпечатков

**Files:**
- Create: `migrations/105_publication_corrections.sql`, `migrations/down/105_publication_corrections.sql` (если в `down/` есть пары — следовать образцу 104)
- Test: `tests/publicationCorrections.test.js`

**Interfaces — Produces:**
- `publication_correction_batches(batch_id PK, label, reason, actor_id, source TEXT 'dot'|'owner', created_at, applied INT, rejected INT, rolled_back_of TEXT NULL)`
- `publication_corrections(correction_id PK, batch_id FK, corpus_id, slug, public_work_id, order_index INT, field TEXT, before_text, after_text, defect, status TEXT CHECK IN ('applied','rejected','noop','rolled_back'), reject_code, snapshot_before, snapshot_after, created_at)`, индекс `(slug, public_work_id, order_index)`
- `publication_snapshot_lineage(slug, public_work_id, from_sha256, to_sha256, kind TEXT CHECK IN ('TEXT_ONLY'), changes_json, created_at, PRIMARY KEY(slug, public_work_id, to_sha256))`

- [ ] Step 1: тест `migration 105 creates correction tables` — после MIGRATIONS (+105) все три таблицы есть, CHECK статуса отвергает `'x'`.
- [ ] Step 2: прогнать `node --test tests/publicationCorrections.test.js` → FAIL.
- [ ] Step 3: написать миграцию; добавить её в список миграций, который грузит прод (проверить, как `db/sqlite.js` находит миграции).
- [ ] Step 4: тест → PASS.
- [ ] Step 5: commit `feat(corrections): migration 105 — correction journal + snapshot lineage`.

### Task 2: Ключ строки слоя пояснений на сервере

**Files:**
- Create: `public/js/word-gloss-key.js` (UMD: `window.WordGlossKey` / `module.exports`)
- Modify: `public/js/word-gloss-ai.js` — `keyOf`/`fnv`/`normText` берутся из `WordGlossKey` (один источник), поведение браузера неизменно
- Test: `tests/wordGlossKey.test.js`

**Interfaces — Produces:** `rowGlossKey(row, ReaderMorph) -> string|null` — тот же ключ `"r2"+fnv(he+"\u0001"+ru)+":"+n`, что `rowPayloadFromData(row).key` (слова из `he_niqqud`/`hebrew_niqqud`, иначе из `he_plain`; `ru` через `normText`).

- [ ] Step 1: тест `server key equals browser key` — для 3 строк (с огласовкой, без, с лишними пробелами в ru) `rowGlossKey(row, require('../public/js/reader-morph.js'))` равен ключу, вычисленному кодом `word-gloss-ai.js` под jsdom/глобальным `window` (или зафиксированным эталоном из фикстуры архива `tests/helpers/mediathequeArchiveFixture.cjs`, если там есть слой).
- [ ] Step 2: FAIL. Step 3: реализовать; подключить `<script>` в `public/library.html` и `public/index.html` перед `word-gloss-ai.js` с `?v=`. Step 4: PASS + `npm test` зелёный.
- [ ] Step 5: commit `feat(gloss): word-gloss-key — one row-key implementation for browser and server`.

### Task 3: Правка снимка и пересборка архива (чистые функции)

**Files:**
- Create: `publication/rowCorrections.js`
- Test: `tests/publicationRowCorrections.test.js`

**Interfaces — Produces:**
- `applyRowChanges(snapshot, changes) -> { snapshot, results }` — `changes: [{order_index, field, expected, replacement, defect}]`; `results[i]: {status:'applied'|'rejected'|'noop', code?, before, after}`. Меняет `texts[0].rows[order_index].russian`; для применённых строк переключает ключ в `texts[0].word_gloss_ai_layer.rows` (`rowGlossKey`) и помечает `edit_meta._studio_material.field_meta.ru` = `{authority:'provider', provider:'dot', status:'current', locked:false}`. Не трогает другие поля.
- `patchPackage(packageBytes, appliedRows:[{order_index, ru}], glossLayer|null) -> Promise<{ bytes:Buffer, sha256, contentRoot }>` — меняет `ru` строки в корневой ревизии таблицы и `russian` в `learning/text-card.json`, пересчитывает `portable_body_sha256` ревизии (и имя файла/узел графа, если завязаны на хеш), слой пояснений (`WORD_GLOSS_PATH`), записи манифеста, `content_root_sha256`. Результат обязан проходить `Portable.verifyZip`.

- [ ] Step 1: тесты:
  - `applies only matching rows` — 3 правки: совпадает / `expected` не совпадает / уже равно → `applied`/`rejected CORRECTION_EXPECTED_MISMATCH`/`noop`; `hebrew_*`, `translit*`, порядок и число строк до/после равны.
  - `forbidden field` — `field:'hebrew_plain'` → `rejected CORRECTION_FIELD_FORBIDDEN`.
  - `gloss layer follows the row` — строка со слоем: после правки `key === rowGlossKey(newRow)`, `glosses` те же.
  - `patched package verifies` — пакет из фикстуры (`archiveBytes` как в `tests/mediathequeMaterialCommands.test.js`), после `patchPackage` `verifyZip` проходит, `text_card.rows[i].russian === table.rows[i].ru === replacement`, `inspectArchive` даёт тот же `rowCount`, `playback` basis не меняется (`Playback.timingBasis` до/после равны).
- [ ] Step 2: FAIL. Step 3: реализовать. Step 4: PASS.
- [ ] Step 5: commit `feat(corrections): pure row-correction + package re-pack`.

### Task 4: Применение пакета правок в репозитории публикации

**Files:**
- Modify: `db/publicationRepo.js` (новая функция рядом с `updateMediathequeMaterial`, экспорт)
- Test: `tests/publicationCorrections.test.js`

**Interfaces:**
- Consumes: Task 1 таблицы; Task 3 `applyRowChanges`, `patchPackage`.
- Produces: `correctMediathequeRows(actor, { batch:{ id?, label, reason, source:'dot'|'owner', actorLabel }, targets:[{ slug, workId, expectedSnapshotHash, changes }] }, { idempotencyKey }) -> { batch_id, targets:[{ slug, workId, snapshotBefore, snapshotAfter|null, results:[{order_index, status, code?}] }] }`

Поведение: `mediathequeOwner(actor)`; группировка целей по корпусу; на корпус — `draftState`: `none` → `createRevisionDraft`; `identical` → использовать; иначе → все правки корпуса `rejected DRAFT_VERSION_CONFLICT`. Для каждой цели: если `expectedSnapshotHash` ≠ текущему — всё равно применять построчно по `expected` (Review Focus 1). Изменённый снимок: пересобранный архив сохраняется по `publication-imports/packages/<sha>.zip` (тот же путь, что читает `mediathequeMaterialArchive`), `source_meta.publication_archive.package_sha256` обновляется; `UPDATE publication_draft_items` как в `updateDraftWork`; затем один `publish`. Журнал: батч + строки на каждое изменение (включая rejected/noop); `publication_snapshot_lineage` на каждый изменённый урок (`changes_json` = `[{order_index, field:'russian', from, to}]`). Корпус без применённых правок — черновик не создаётся/не публикуется. Идемпотентность через `withIdempotency`.

- [ ] Step 1: тесты (харнес `setup`/`publishArchive` из `tests/mediathequeMaterialCommands.test.js`, вынести в `tests/helpers/` если нужно):
  - `applies, republishes same link` — после правки `getPublicMediatheque` содержит тот же `slug/workId`, `getPublicWork` отдаёт новый `russian`, `snapshot_sha256` сменился, журнал 1 батч/1 строка `applied`, lineage 1 запись.
  - `two lessons one corpus → one edition` — 2 цели в одном корпусе → номер редакции вырос на 1.
  - `second batch on changed snapshot` — второй пакет со старым `expectedSnapshotHash` по другой строке → `applied`.
  - `owner draft blocks` — открыть черновик владельца с правкой другой работы → `DRAFT_VERSION_CONFLICT`, черновик владельца без изменений.
  - `archive follows the lesson` — `mediathequeMaterialArchive({part:'package'})` отдаёт архив, где `verifyZip` даёт новый `ru`.
  - `idempotent` — тот же ключ дважды → одна редакция, одинаковый ответ.
  - `non-owner refused` — `PUBLISHER_FORBIDDEN`.
- [ ] Step 2: FAIL. Step 3: реализовать. Step 4: PASS + `npm test`.
- [ ] Step 5: commit `feat(corrections): correctMediathequeRows — one revision per corpus, journal, lineage, re-packed archive`.

### Task 5: Откат правки и пакета

**Files:** Modify `db/publicationRepo.js`; Test `tests/publicationCorrections.test.js`

**Interfaces — Produces:** `rollbackCorrections(actor, { batchId } | { correctionId }, { idempotencyKey }) -> same shape as correctMediathequeRows` — строит обратные правки (`expected = after_text`, `replacement = before_text`) из строк `applied`, применяет через `correctMediathequeRows` с `batch.rolled_back_of`, помечает исходные строки `rolled_back` только для применённых откатов.

- [ ] Step 1: тесты: `rollback batch restores text` (текст = исходный, исходные строки `rolled_back`, новый батч `rolled_back_of`); `rollback refuses overwritten row` (после правки A строку правит B; откат A → эта строка `rejected CORRECTION_EXPECTED_MISMATCH`, текст = B); `rollback single correction`.
- [ ] Step 2: FAIL. Step 3: реализовать. Step 4: PASS.
- [ ] Step 5: commit `feat(corrections): rollback by batch or single correction`.

### Task 6: `continuity` в публичном API урока

**Files:** Modify `db/publicationRepo.js` (`getPublicWork`); Test `tests/publicationCorrections.test.js`

**Interfaces — Produces:** `getPublicWork(...)` добавляет `continuity: { predecessors: [{ snapshot_sha256, changes:[{order_index, field, from, to}] }] }` — до 20 предшественников по `publication_snapshot_lineage`, новейший первый; `changes` составные от предшественника к текущему (`from` — значение в предшественнике, `to` — текущее; строки, вернувшиеся к исходному, исключаются). Нет lineage → `continuity` отсутствует. Ответ кэшируемого маршрута `/api/public-corpora/:slug/works/:id` несёт поле без изменения кэш-заголовков (проверить, что `?snapshot=` адресует неизменяемый ответ — continuity для старого snapshot тоже указывает на его предков, не на будущее).

- [ ] Step 1: тесты `one-hop continuity`, `two-hop continuity` (A→B→C: у C предшественники B и A, у A-предшественника составные changes), `reverted row dropped`.
- [ ] Step 2: FAIL. Step 3: реализовать. Step 4: PASS.
- [ ] Step 5: commit `feat(corrections): public work continuity (snapshot lineage)`.

### Task 7: Зал переносит прогресс — обновление локальной копии на месте

**Files:**
- Modify: `public/db/local-db.js` — новый экспорт `rebasePublicText(localId, { textKey, title, sourceMetaJson, rowChanges, glossLayer })`
- Modify: `public/js/corpus-materialize.js` (`ensurePublicWork`)
- Test: `tests/corpusMaterializeContinuity.test.js` (fake `db` с `dbQuery`/`rebasePublicText`/`importBundle`, как остальные тесты corpus-materialize, если есть — следовать им)

**Interfaces:**
- Consumes: Task 6 `payload.continuity`.
- `rebasePublicText`: в одной транзакции `UPDATE texts SET text_key, title, source_meta_json, updated_at`; для каждого `{order_index, from, to}` — `UPDATE sentences SET ru=? WHERE text_id=? AND order_index=? AND COALESCE(ru,'')=?` (`from`); возвращает `{ updated, keptLearnerRows }`; затем `rememberGloss(glossLayer, sentences, title)` (существующая функция) — слой с новыми ключами.
- `ensurePublicWork`: если по новому ключу копии нет и в ответе есть `continuity` — для предшественников (по порядку) искать `localTextKey(slug, workId, pred.snapshot_sha256)`; найден → `rebasePublicText` с `pred.changes`, вернуть `{ localId, imported:false, rebased:true }`, `importBundle` не звать. Не найден ни один → текущее поведение.

- [ ] Step 1: тесты: `rebases older copy in place` (localId тот же, importBundle не вызван, rowChanges переданы); `learner edit wins` (на уровне SQL-условия — тест `rebasePublicText` через существующий харнес local-db, если он есть в tests; иначе юнит на сборку SQL/параметров и ручная проверка в браузере в Task 9); `no predecessor → import as before`.
- [ ] Step 2: FAIL. Step 3: реализовать; `?v=` у `corpus-materialize.js`/`local-db.js` по правилам lockstep. Step 4: PASS + `npm test` + `npm run smoke:reader-parity`.
- [ ] Step 5: commit `feat(room): public lesson correction keeps the learner's copy (rebase in place)`.

### Task 8: Маршруты редактора, журнал владельца, задание dot

**Files:**
- Modify: `mediaqueue/mediaQueueRoutes.js` (+ передать `repo` при создании роутов, если ещё не передан)
- Modify: `mediaqueue/dotTask.md` — раздел «Правки опубликованного»
- Modify: UI владельца Медиатеки (там же, где «Видео дня»/управление материалами; найти по `media-queue/jobs/:id/withdraw` во фронтенде) — блок «Правки dot»
- Modify: `public/locales/{ru,en,he}.json` (или где лежат локали) + `--write-lock`
- Test: `tests/mediaQueueRoutes.test.js`

**Interfaces — Produces:**
- `POST /api/media-queue/editor/corrections` (editor, mutating; body = `{batch, targets}` в форме Task 4; принимает и `linguistpro-mediatheque-review-patch-proposal.v1` — адаптер: `public_work_id→workId`, `expected_snapshot_sha256→expectedSnapshotHash`, `expected_current_ru→expected`, `replacement_ru→replacement`, `field:'russian'`). Ответ Task 4. Аудит `media_corrections_applied`.
- `GET /api/media-queue/editor/corrections?limit&batch` (editor или owner) — батчи → строки (было/стало/статус/ссылка с `t=start_ms`, если известен).
- `POST /api/media-queue/editor/corrections/rollback` (editor или owner; `{batchId}|{correctionId}`).
- UI: список батчей (метка, дата, применено/отклонено/откачено), раскрытие → строки «было → стало», кнопки «Откатить правку» / «Откатить пакет». Строки через `tt()` с ключами в трёх локалях.
- dotTask.md: как читать урок (`/api/public-corpora/<slug>/works/<workId>` — строки и `snapshot_sha256`), формат пакета, разрешено только `russian`, пояснения — только в слое «В контексте (ИИ)», обработка кодов отказа, откат по просьбе владельца.

- [ ] Step 1: тесты маршрутов: без ключа 401; ключ редактора → 200 и правка применена; формат v1 dot принимается; rollback ключом редактора; ключ `lpne_` не проходит на `/api/media-queue/jobs/:id/withdraw` (владельческий).
- [ ] Step 2: FAIL. Step 3: реализовать. Step 4: PASS + `npm test`.
- [ ] Step 5: commit `feat(corrections): editor routes, owner journal UI, dot task`.

### Task 9: Проверка в браузере, выпуск, 121 правка

- [ ] Step 1: локальный сервер; опубликовать урок фикстуры, открыть в Зале (непустой профиль: статус слов, заметка к строке, прогресс), применить правку через маршрут, перезагрузить Зал (обойти SW-кэш) → новый текст, заметка/прогресс на месте, `texts.id` тот же; журнал в UI, откат работает. Скриншоты ru/he 380px.
- [ ] Step 2: bump версии/`?v=`/`CACHE_VERSION`, `npm test` полностью; один коммит выпуска, пуш; деплой по `AGENT_OPERATIONS_GUIDE.md` (df + coolify-db healthy + rmi + builder prune ДО пуша).
- [ ] Step 3: на проде — сухой прогон невозможен, поэтому сначала **один** урок из JSON dot (20 целей → взять 1), проверить урок в Зале и архив; затем остальные 19 одним пакетом с меткой «аудит 28–30 ноября». Отчёт: применено/отклонено с кодами.
- [ ] Step 4: обновить спеку/наблюдения (O-номер про правку названия, если подтвердится), memory.
