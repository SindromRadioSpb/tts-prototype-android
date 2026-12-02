# Живые корпуса, фаза 3: Бен-Иегуда — план

> Исполнение: Native (Claude в этой сессии). Спецификация: [2026-12-01-live-corpora-design.md](../specs/2026-12-01-live-corpora-design.md) §5. Фазы 1–2 — 3.11.940–941.

**Цель:** dot правит `russian` строки произведения Бен-Иегуды и строку слоя «В контексте (ИИ)» (`gloss`); правка сразу на сайте, в общем журнале, откат одной кнопкой; у ученика та же копия (тот же `texts.id`), пометки, заметки и прогресс целы.

## Находки (2026-12-02)

- 1779 произведений с телом (`card.file = works/<id>-<sha32>.json`, `bundle_sha256`), из них 1050 — учебные издания (`learning_edition_id`, `previous_text_keys`). Тело — `library.texts[0]` с `rows[]` (`order_index`, `hebrew_plain`, `hebrew_niqqud`, `russian`, …) и встроенным `word_gloss_ai_layer` (строки по `order_index`, `key` = `rowGlossKey`, в нём `russian`).
- Рядом с телом: превью `preview_file`/`preview_sha256` (первые строки тела) и отдельный слой `card.word_gloss_ai = {file, sha256, rows}` — свёрток того же вида, Зал перечитывает его для уже скачанной копии (`restoreBenYehudaLayer`).
- Тела лежат на томе (`DATA_DIR/benyehuda/works/`, кэш навсегда). Все серверные читатели (агент `db/corpusSentenceRepo.js`, SEO `public-work-seo.js`) идут через один резолвер `db/benyehudaLearningRelease.publishedFile(id)`.
- Зал проверяет тело `verifyBundle(card, bytes)`: хэш = `card.bundle_sha256`, тот же `text_key`, `edition_id`, число строк.
- Копию урока Медиатеки на месте уже обновляет `db.rebasePublicText` (строки, где текст ученика равен прежнему опубликованному).

## Решения

1. **Новое издание произведения** = новое тело `works/<id>-<sha32>.json` (+ новое превью, если затронуты его строки, + новый файл слоя), старые файлы остаются. `text_key`, `learning_edition_id`, число строк не меняются (правило 3).
2. **Указатель** `live_edition_pointers('benyehuda', <id>)`: `{work_id, file, bundle_sha256, preview_file, preview_sha256, word_gloss_ai, segments, revision, basis, changes}`. `basis` = `bundle_sha256` тела из каталога в коде — выпуск каталога с новым телом обнуляет старые правки. `changes` — накопленный список `{order_index, field, from:[все прежние опубликованные тексты], to}` от тела-основания: по нему Зал обновляет копию любой давности.
3. **Сервер:** `publishedFile(id)` учитывает указатели (карта в памяти, заполняется при старте и после каждой правки). `GET /api/live-editions/benyehuda/:id` (есть), пакетный `?ids=` для полки — по мере надобности.
4. **Журнал:** `lib/benyehudaCorrections.js` по образцу атласа: `corpus_id='benyehuda'`, `slug='benyehuda'`, `public_work_id=<id>`, `order_index`. Маршруты `POST/GET /api/corpora/benyehuda/editor/corrections`, `POST …/rollback`. Один пакет — до 20 произведений, до 200 правок; каждое произведение — своё издание.
5. **Клиент:** перед открытием Зал спрашивает указатель (2,5 с, без сети — последний известный) и подменяет в карточке `file/bundle_sha256/preview/word_gloss_ai`. Копия есть, а её `source_meta.public_learning.correction_revision` старше указателя → скачать новое тело, проверить, `rebasePublicText` (тот же ключ; `from` — список), `WordGlossAI.remember`/`forgetImported` для слоя.

## Задачи

1. `lib/benyehudaLive.js` — сборка издания произведения (+ тесты на синтетическом теле).
2. `lib/benyehudaCorrections.js` + маршруты + `mediaCorrections` (журнал Медиатеки).
3. `publishedFile` с указателями.
4. Клиент: `corpus-materialize.js` (обновление копии), `library-ui.js` (указатель перед открытием), `local-db.js` (`from` списком).
5. `dotTask.md`, версии, тесты, проверка на настоящем теле с прода, выпуск.

## Review Focus

- Пометки и прогресс на исправленной строке сохраняются (тот же `texts.id`, строка по `order_index`).
- Строка, которую ученик изменил сам, не перезаписывается.
- Откат первой из двух правок строки → `CORRECTION_EXPECTED_MISMATCH`.
- Без сети открывается последняя известная правка; новый выпуск каталога не перекрывается старыми правками.
