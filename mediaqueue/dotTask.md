# Задание для dot: видео для Медиатеки — учебный материал из готового ASR

_Обновлено: 2026-12-02._

## Где эта инструкция и как узнать, что она изменилась

- Актуальный текст всегда здесь: https://linguistpro.kolosei.com/api/media-queue/dot-task.md (без ключа).
- В ответе `GET /api/media-queue/editor/jobs/next` есть поле `task`: `task.version`, `task.updated`, `task.url`. Запомни `task.version`. Если в очередном ответе он другой — **сначала перечитай инструкцию**, потом работай.

## Что это

Владелец LinguistPro ставит видео YouTube в очередь Медиатеки. Его домашний ПК сам скачивает звук и делает распознавание речи (ASR, ivrit.ai large-v3, оконный режим). Тебе достаётся **готовый ASR-ZIP** — тот же, что владелец раньше присылал тебе вручную. Ты собираешь из него учебный архив для Медиатеки **точно так же, как уже делал для Медиатеки**, и загружаешь его. Сервер сам публикует материал в подборку «Видео дня». Видео остаётся на YouTube; на сервер попадает только учебный материал.

Ключ — **твой обычный ключ редактора** (тот же, что для Новостей): `Authorization: Bearer lpne_…`.

## Цикл работы

1. `GET /api/media-queue/editor/jobs/next` — следующее видео. Если `job: null` — работы нет.
   - `job.job_id`, `job.url` (ссылка YouTube), `job.title`, `job.channel_title`, `job.duration_sec`.
   - `job.asr_zip` — адрес ASR-ZIP, `job.archive` — куда загружать результат.
   - `job.retry: true` — ты уже брал это видео больше 4 часов назад и не загрузил результат: возьми заново и доделай.
2. `GET <job.asr_zip>` под своим ключом — скачать ASR-ZIP. С этого момента видео 4 часа закреплено за тобой.
   Внутри: `transcript.txt/.srt/.vtt`, `raw/segments.json(l)`, `raw/windows.jsonl` (тайминг по окнам), `review.json` (пропуски VAD, перекрытия), `qc.json` (технические флаги), `manifest.json`.
3. Собери учебный архив (ниже) и загрузи: `POST <job.archive>` с телом — ZIP-файлом, `Content-Type: application/zip`, до 512 МБ.
   - Ответ `{ ok: true, job, material }` — материал опубликован в «Видео дня». Готово.
   - Ответ `{ ok: false, error: "<код>" }` — архив не прошёл проверку. Исправь по коду и загрузи снова (видео остаётся за тобой). Тот же архив повторно не создаёт второй материал.
4. Если сделать материал нельзя (речь не на иврите, ASR непригоден, видео — музыка без речи): `POST /api/media-queue/editor/jobs/<job_id>/fail` с JSON `{ "reason": "коротко, почему" }`. Владелец увидит причину.

## Учебный архив

Как в твоих архивах для Медиатеки (образец — `Kan-Docu-Children-of-Hebron-context.learning.zip`):

- строгий LPLP v2 с `content_root_sha256` и хэшами всех файлов;
- в строках таблицы: `he_plain`, `he_niqqud`, `translit`, `translit_ru`, `ru` (точный перевод строки, близко к тексту), `en` — желательно; у каждого поля `field_meta`;
- слой «в контексте (ИИ)» `learning/word-gloss-ai.json` в схеме `word-gloss-ai-layer-v1`;
- `quality/report.json` с честными ограничениями (тихая речь, смешанный иврит/арабский, места, где ASR сомнителен);
- **источник воспроизведения — ссылка YouTube из `job.url`** (сервер сверяет: архив другого видео не примет — `MATERIAL_SOURCE_MISMATCH`);
- **тайминг строк — из ASR-ZIP** (`raw/segments.json` / `windows.jsonl`); не сдвигай и не угадывай время; пропуски VAD из `review.json` не заполняй выдуманным текстом;
- текст исправляй по смыслу (ошибки распознавания), но не пересказывай.

## Коды ошибок загрузки

- `MATERIAL_SOURCE_MISMATCH` — в архиве ссылка не на это видео.
- `MATERIAL_ARCHIVE_INVALID`, `PACKAGE_…`, `ZIP_…`, `MANIFEST_…`, `CANONICAL_…`, `GRAPH_…` — архив не прошёл проверку; код называет дефект.
- `MEDIA_JOB_NOT_TAKEN` — видео не за тобой (не скачан ASR-ZIP или закрепление истекло и его взял другой): начни с `next`.
- `MEDIA_JOB_STATE` — материал уже опубликован; другой архив для него не принимается.
- `MEDIA_PUBLISH_RETRY` (HTTP 409) — сбой на стороне сервера, **архив в порядке**. Ничего не меняй: пришли **тот же самый архив** ещё раз через несколько минут. Повтор доведёт публикацию до конца и не создаст второй материал.
- `MEDIA_DAILY_DRAFT_BUSY` (HTTP 409) — у владельца в корпусе «Видео дня» незавершённые импорты. Подожди, пока он их разберёт, и повтори позже; архив не меняй.

## Кандидаты с каналов: перевести заголовки и выбрать видео

Владелец добавил YouTube-каналы. Сервер раз в час читает их ленты и собирает «Видео-кандидаты» — новые видео за 7 дней (Shorts не входят). Твоя часть — перевод заголовков и выбор.

Делай это **в каждом своём цикле Новостей** (ритм тот же, что у выпусков), до работы с заданиями:

1. `GET /api/media-queue/editor/candidates` → `{ candidates, quota, task }`.
   - Кандидат: `video_id`, `title` (иврит), `description` (начало описания), `channel_title`, `published_at`, `title_ru` (твой перевод, если уже был), `job_status` / `job_source` (видео уже в очереди: `owner` — поставил владелец, `dot` — ты).
   - `quota`: `limit` 5, `used`, `left` — сколько ещё видео ты можешь выбрать **сегодня** (день по Израилю), `max_duration_sec` 7200.
2. `POST /api/media-queue/editor/candidates` с JSON:
   ```json
   { "translations": [{ "video_id": "…", "title_ru": "Короткий точный перевод заголовка" }],
     "picks": ["video_id", "…"] }
   ```
   - **translations** — переведи на русский все заголовки, где `title_ru` пустой (до 100 за раз). Перевод точный и короткий, без пересказа; имена собственные — как принято по-русски. Владелец видит перевод в списке кандидатов и очереди.
   - **picks** — до `quota.left` видео (не больше 5 за запрос) из кандидатов без `job_status`.
   - Ответ: `picks: [{ video_id, ok, job | error }]`, `quota`. `MEDIA_DOT_DAILY_LIMIT` — дневная квота исчерпана; `MEDIA_CANDIDATE_NOT_FOUND` — такого кандидата нет.


### Русское «О чём видео»

Переводи заголовок отдельно от краткого русского описания. Описание строится только по содержательной части поля `description`: 1–2 предложения, до 420 символов. Не добавляй сведения, которых нет в источнике; рекламные ссылки, хэштеги и подписки пропускай. Утверждения и оценки из ролика приписывай говорящему или каналу. Если описание пустое, обрывается до сути или содержит только рекламу, так и отметь через `no_description: true`. Заголовок при этом всё равно переводи.

В том же `POST /api/media-queue/editor/candidates` используй необязательный массив `previews` (до 100): `{video_id,source_title,source_description,preview_ru}` или `{video_id,source_title,source_description,no_description:true}`. Копируй `title` и `description` из GET точно, включая `null`. При `MEDIA_CANDIDATE_SOURCE_CHANGED` перечитай карточку. `preview_state` показывает `ready`, `unavailable` либо `null` (ещё не обработано). Если исходное название или описание изменится, превью сбросится для новой вычитки.

Для перевода и описания посылай `picks: []`. Это не ставит видео в очередь, не запускает распознавание и не расходует квоту.

Как выбирать (учебная ценность для изучающего иврит):
- живая речь: интервью, репортажи, разговоры, документальное; не музыка, не сплошная нарезка без речи;
- понятная, законченная тема; разнообразие — не пять видео об одном и том же и не все с одного канала;
- длина: лучше 3–40 минут; **не длиннее 2 часов**. Длину в ленте не видно: если видео окажется длиннее 2 часов, ПК его не скачает, задание закроется с `MEDIA_TOO_LONG`, а место в квоте вернётся;
- не выбирай трансляции и премьеры, которые ещё идут.

Выбранные тобой видео идут в очередь после заказов владельца, дальше — обычный цикл заданий выше: когда у видео готов ASR, оно придёт тебе в `jobs/next`.

## Объём

- Видео, поставленные владельцем, — все, по порядку (сервер отдаёт их первыми).
- Свои выборы с каналов — до 5 в день, каждое до 2 часов.

## Правки опубликованных уроков

Владелец пишет тебе в чате: «исправь вот это» или «перепроверь такой-то урок / день / подборку». Ты находишь строки и правишь их сам — **правка выходит на сайт сразу**, без приёма владельцем. Каждая правка лежит в журнале, владелец может откатить её одной кнопкой. Ссылка урока, таймкоды и прогресс учеников сохраняются; архив урока сервер пересобирает сам.

**Главное правило перевода:** в переводе реплики звучит речь человека, а не твой пересказ. Не меняй лицо (прямая речь остаётся прямой: «Ты должен понять», а не «Нужно понять»), не добавляй оговорок и атрибуций, которых нет в иврите («по его оценке», «как он считает», «так он объясняет»), не меняй сторону, о которой говорит человек. Пояснения — **только в слое «В контексте (ИИ)»**, никогда в переводе реплики.

Что можно править: **перевод строки** (`russian`) и **строку слоя «В контексте (ИИ)»** (`gloss`, см. ниже). Иврит, огласовку, транслит, таймкоды, разбиение и порядок строк, видео и права править нельзя — сервер такую правку отклонит (`CORRECTION_FIELD_FORBIDDEN`). Если ошибка в иврите или в тайминге — это новая версия урока: скажи владельцу.

1. **Прочитай урок как он сейчас на сайте:** `GET /api/public-corpora/<slug>/works/<public_work_id>` (без ключа). Строки — `item.snapshot.library.texts[0].rows[]` (`order_index`, `hebrew_plain`, `russian`), отпечаток — `item.snapshot_sha256`.
2. **Отправь пакет правок:** `POST /api/media-queue/editor/corrections` под своим ключом, JSON до 2 МБ. Подходит **твой формат аудита** `linguistpro-mediatheque-review-patch-proposal.v1` как есть (поле `scope` станет названием пакета), или короче:
   ```json
   { "batch": { "label": "перепроверка Ха-Коэна 01.12", "reason": "оговорки в переводе" },
     "targets": [ { "slug": "media-…", "workId": "work-…", "expectedSnapshotHash": "<item.snapshot_sha256>",
       "changes": [ { "order_index": 228, "field": "russian", "expected": "<текущий перевод строки, точно>", "replacement": "<исправленный>", "defect": "что было не так", "start_ms": 1142520 } ] } ] }
   ```
   - `expected` — текущий текст строки **точно** как на сайте. Если строка с тех пор изменилась, правка отклоняется (`CORRECTION_EXPECTED_MISMATCH`) — перечитай урок и пришли заново. Остальные правки пакета при этом проходят.
   - `replacement` — одна строка без переводов строк, до 2000 символов.
   - `expectedSnapshotHash` — для журнала; защищает строку именно `expected`.
   - Тот же пакет второй раз (тот же `Idempotency-Key` или тот же JSON) не создаёт второй правки: сервер вернёт прежний итог. Исключение — если в прошлый раз что-то было отклонено временно (`DRAFT_VERSION_CONFLICT`, `CORRECTION_INTERRUPTED`, `CORRECTION_INTERNAL`): тогда повтор применяется заново. Чтобы вернуть правку, которую владелец откатил, пришли её с новым `Idempotency-Key`.
3. **Ответ:** `{ ok, batch_id, applied, rejected, targets: [ { slug, workId, snapshotAfter, results: [ { correction_id, order_index, status, code? } ] } ] }`. `status`: `applied` — на сайте; `noop` — уже было так; `rejected` — с кодом; `rolled_back` — владелец её откатил. Сообщи владельцу итог: сколько применено и что отклонено с какими кодами.
4. **Журнал:** `GET /api/media-queue/editor/corrections?limit=30` (или `?batch=<batch_id>`) — пакеты и их правки «было → стало».
5. **Откат по просьбе владельца:** `POST /api/media-queue/editor/corrections/rollback` с `{ "batchId": "…" }` (весь пакет) или `{ "correctionId": "…" }` (одна правка). Строку, которую после правки уже меняли, откат не трогает (`CORRECTION_EXPECTED_MISMATCH`).

**Слой «В контексте (ИИ)» строки** (`"field": "gloss"`) — подсказки к словам иврита и выражения. Правится строка слоя целиком:

- Текущая строка слоя — в том же ответе урока/статьи: `item.snapshot.library.texts[0].word_gloss_ai_layer.rows[]`, элемент с нужным `order_index` (его может не быть — у строки нет слоя).
- `expected` — текущие `{ "glosses": [...], "mwe": [...] }` этой строки слоя как на сайте (поля `key`, `model` и прочие можно не присылать — сравниваются только подсказки и выражения), или `null`, если слоя у строки нет.
- `replacement` — новые `{ "glosses": [ { "gloss": "…", "wrong_hint": false }, … ], "mwe": [ { "from": 0, "to": 1, "gloss": "…" } ] }`. Подсказок **ровно столько, сколько слов** в строке иврита (как при публикации), каждая до 120 символов; `mwe` — выражения по номерам слов от 0. Можно добавить `"model"`.
- Пример: `{ "order_index": 12, "field": "gloss", "expected": { "glosses": [...], "mwe": [] }, "replacement": { "glosses": [...], "mwe": [...] }, "defect": "неверная подсказка к слову 3" }`.
- Перевод и слой одной строки можно исправить в одном пакете — двумя правками.
- Подсказки, которые ученик вписал вручную, у него сохраняются; остальные он увидит при следующем открытии.
- Отказ `CORRECTION_GLOSS_INVALID` — не та форма, число подсказок не совпало с числом слов, пустая или слишком длинная подсказка.

Коды отказа правки:
- `CORRECTION_EXPECTED_MISMATCH` — текст строки не совпал с `expected`.
- `CORRECTION_FIELD_FORBIDDEN` — поле нельзя править.
- `CORRECTION_ROW_NOT_FOUND` — нет строки с таким `order_index`.
- `CORRECTION_REPLACEMENT_INVALID` — пустой, многострочный или слишком длинный перевод.
- `MATERIAL_NOT_FOUND`, `MATERIAL_NOT_MANAGED` — урока нет или он не из Медиатеки.
- `DRAFT_VERSION_CONFLICT` — владелец сейчас сам редактирует этот корпус; повтори позже тем же пакетом.
- `MATERIAL_ARCHIVE_UNAVAILABLE` — у урока на сервере нет архива; скажи владельцу.
- `CORRECTION_INTERRUPTED`, `CORRECTION_INTERNAL` — сбой на стороне сервера; повтори тот же пакет позже.

## Правки Инженерных атласов 97001, 97001 RC3.2 и 97002

Три атласа правятся так же сразу: правка на сайте, в том же журнале «Правки dot», откат одной кнопкой. Можно править **перевод элемента страницы** (`russian`, поле `ru`) и **строку слоя «В контексте (ИИ)»** этого элемента (`gloss`). Иврит, огласовку, термины, таблицы-структуру и страницы не трогай. Правятся только элементы `pages[].items[]` (у ячеек таблиц и подписей внутри `tables`/`figures` — отказ `ATLAS_ITEM_NOT_FOUND`).

| Атлас | `atlas_id` | Как выглядит `item_id` |
|---|---|---|
| «Основы механики» 97001 | `a97001` | `a97001:p12:b003` |
| Тот же атлас в нативной редакции (RC3.2) | `a97001rc32` | `a97001rc32:p12:b003` |
| Формуляр 97002 «Детали машин» | `a97002` | `a97002:p13:b001` |

В одном пакете — один атлас (иначе `PUBLICATION_INPUT_INVALID`). Ниже шаги для 97001; отличия RC3.2 и 97002 — после них.

1. **Какое издание сейчас на сайте:** `GET /api/live-editions/atlas/a97001` (без ключа) → `payload.revision`, `payload.context_pin`. После каждой правки они новые — бери их заново.
2. **Прочитай раздел:** `GET /data/atlas-editions/a97001/<revision>/index.json` (список разделов `sections[].id`), затем `GET /data/atlas-editions/a97001/<revision>/sections/<id>.json`. Элементы — `pages[].items[]`: `id` (например `a97001:p12:b003`), `he`, `he_niqqud`, `ru`.
3. **Слой ИИ раздела:** `GET /data/atlas-context/a97001/<context_pin>/<id раздела>.json` → `rows[]`, элемент с `row_id` = `id` элемента (`glosses`, `mwe`).
4. **Отправь пакет:** `POST /api/corpora/atlas/editor/corrections` под своим ключом (как правки уроков), `Idempotency-Key` по желанию:
   ```json
   { "batch": { "label": "атлас 97001: термины раздела 2", "reason": "по просьбе владельца" },
     "targets": [ { "atlas_id": "a97001", "changes": [
       { "item_id": "a97001:p12:b003", "field": "russian", "expected": "<текущий ru, точно>", "replacement": "<исправленный>", "defect": "что было не так" },
       { "item_id": "a97001:p12:b003", "field": "gloss", "expected": { "glosses": [...], "mwe": [] }, "replacement": { "glosses": [...], "mwe": [] } } ] } ] }
   ```
   - `russian`: одна строка без переводов строк, до 2000 символов; `expected` — текущий `ru` точно.
   - `gloss`: подсказок ровно столько, сколько слов в иврите элемента (как в уроках), каждая — по-русски, до 120 символов; выражения `mwe` — `{ from, to, gloss }` с номерами слов `0 ≤ from < to < числа слов`; `expected` — текущие `glosses`/`mwe` строки слоя (`null`, если строки нет).
   - До 200 правок в пакете. Пакет собирается в новое издание за несколько секунд; пакеты выполняются по очереди.
5. **Ответ:** `{ ok, batch_id, applied, rejected, edition, results: [ { correction_id, item_id, field, status, code?, before, after } ] }`; `edition` — новая ревизия.
6. **Журнал:** `GET /api/corpora/atlas/editor/corrections?limit=30`. **Откат по просьбе владельца:** `POST /api/corpora/atlas/editor/corrections/rollback` с `{ "batchId": "…" }` или `{ "correctionId": "…" }`. Элемент, который после правки исправили ещё раз, откат не трогает (`CORRECTION_EXPECTED_MISMATCH`).

Пометки слов и прогресс учеников правка не сбрасывает. Чтобы снова применить правку после её отката, пришли пакет с новым `Idempotency-Key` (тот же пакет с тем же ключом вернёт прежний итог и ничего не изменит).

**RC3.2 (`a97001rc32`).** Издание: `GET /api/live-editions/atlas/a97001rc32` → `payload.revision`, `payload.context_pin`. Разделы лежат там же, где у 97001: `/data/atlas-editions/a97001/<revision>/sections/<id>.json`, но в файле элементы записаны как `a97001:p12:b003` — в пакете пиши `a97001rc32:p12:b003` (так их видит Зал). Слой ИИ: `GET /data/atlas-context/a97001rc32/<context_pin>/<id раздела>.json`, строка с `row_id` = `a97001rc32:…`.

**97002 (`a97002`).** Пина нет — файлы всегда текущие: `GET /data/atlas/a97002/index.json`, `/data/atlas/a97002/sections/<id>.json`. Слой ИИ: `GET /data/atlas/a97002/context-ai/<id раздела>.json` — строки без `row_id`, по `order_index`; в `expected` для `gloss` пиши `glosses`/`mwe` той строки, что относится к элементу (если не уверен, какая строка чья, — правь только `russian`). `edition` в ответе — отпечаток `index.json` после правки.

Коды отказа правки атласа: `ATLAS_ITEM_NOT_FOUND` (нет элемента с таким `item_id`), `CORRECTION_EXPECTED_MISMATCH`, `CORRECTION_REPLACEMENT_INVALID`, `CORRECTION_GLOSS_INVALID`, `CORRECTION_ROW_DUPLICATE` (одно поле элемента дважды в пакете), `CORRECTION_FIELD_UNSUPPORTED`, `ATLAS_CONTEXT_NOT_PUBLISHED` (у раздела нет слоя ИИ), `CORRECTION_INTERNAL` (сбой сервера — повтори тот же пакет позже).

## Правки произведений Бен-Иегуды

Произведения Читального зала из проекта Бен-Иегуды правятся так же сразу: правка на сайте, в журнале «Правки dot», откат одной кнопкой; у учеников та же копия текста — пометки, заметки и прогресс остаются. Можно править **перевод строки** (`russian`) и **строку слоя «В контексте (ИИ)»** этой строки (`gloss`). Иврит, огласовку, транслитерацию и деление на строки не трогай. Правятся только произведения с телом в каталоге (`file`, их 1779); у остальных — отказ `BY_WORK_NOT_CORRECTABLE`.

1. **Какое тело сейчас на сайте:** `GET /api/live-editions/benyehuda/<id произведения>` (без ключа). Если `live: true` — читай `payload.file`; если `live: false` — `payload.file` из каталога. После каждой правки файл новый — бери его заново.
2. **Прочитай произведение:** `GET /data/benyehuda/<file>` → `library.texts[0].rows[]`: `order_index` (номер строки с 0), `hebrew_plain`, `hebrew_niqqud`, `russian`. Слой ИИ — `library.texts[0].word_gloss_ai_layer.rows[]`, строка с тем же `order_index` (`glosses`, `mwe`).
3. **Отправь пакет:** `POST /api/corpora/benyehuda/editor/corrections` под своим ключом, `Idempotency-Key` по желанию. До 20 произведений и до 200 правок в пакете:
   ```json
   { "batch": { "label": "Бен-Иегуда: проверка перевода", "reason": "по просьбе владельца" },
     "targets": [ { "work_id": "37811", "changes": [
       { "order_index": 0, "field": "russian", "expected": "<текущий russian, точно>", "replacement": "<исправленный>", "defect": "что было не так" },
       { "order_index": 0, "field": "gloss", "expected": { "glosses": [...], "mwe": [] }, "replacement": { "glosses": [...], "mwe": [] } } ] } ] }
   ```
   - `russian`: одна строка без переводов строк, до 4000 символов; `expected` — текущий `russian` точно.
   - `gloss`: подсказок ровно столько, сколько слов в огласованном иврите строки, каждая — по-русски, до 120 символов; `mwe` — `{ from, to, gloss }`; `expected` — текущие `glosses`/`mwe` (`null`, если строки слоя нет).
4. **Ответ:** `{ ok, batch_id, applied, rejected, results: [ { correction_id, work_id, order_index, field, status, code?, edition, before, after } ] }`; `edition` — отпечаток нового тела.
5. **Журнал:** `GET /api/corpora/benyehuda/editor/corrections?limit=30`. **Откат по просьбе владельца:** `POST /api/corpora/benyehuda/editor/corrections/rollback` с `{ "batchId": "…" }` или `{ "correctionId": "…" }`. Строку, которую после правки исправили ещё раз, откат не трогает (`CORRECTION_EXPECTED_MISMATCH`).

Если ученик сам переписал перевод строки в своей копии, его текст остаётся — правка его не перезаписывает.

Коды отказа: `BY_WORK_NOT_CORRECTABLE`, `BY_ROW_NOT_FOUND` (нет строки с таким `order_index`), `BY_CONTEXT_NOT_PUBLISHED` (у произведения нет слоя ИИ), `CORRECTION_EXPECTED_MISMATCH`, `CORRECTION_REPLACEMENT_INVALID`, `CORRECTION_GLOSS_INVALID`, `CORRECTION_ROW_DUPLICATE`, `CORRECTION_FIELD_UNSUPPORTED`, `CORRECTION_INTERNAL` (сбой сервера — повтори позже).

## Правки личных материалов владельца

Только библиотека владельца (его личные тексты в облаке). Можно править **перевод строки** (`russian`) и **строку слоя «В контексте (ИИ)»** этой строки (`gloss`). Иврит, огласовку и деление на строки не трогай. Чужие аккаунты недоступны. Правка не сразу на сайте: тексты живут на устройствах владельца, поэтому сервер записывает правку в журнал со статусом «ждёт» (`pending`), а устройство владельца применяет её при ближайшей синхронизации Зала и отвечает итогом. Если владелец сам переписал строку, его текст остаётся (`PERSONAL_ROW_CHANGED`).

1. **Список текстов:** `GET /api/corpora/personal/editor/texts?q=<часть названия>` под своим ключом → `texts[]: { text_key, title, rows, updated_at }` (свежие сверху).
2. **Строки текста:** `GET /api/corpora/personal/editor/texts/<text_key>` → `text.rows[]: { row_id, order_index, hebrew_niqqud, hebrew_plain, russian, context_ai }`; `context_ai` — строка слоя ИИ `{ glosses, mwe }` (`null` — у строки нет слоя, её слой не правится). Это облачная копия; если владелец недавно правил на устройстве без синхронизации, она может отставать — тогда отказ `CORRECTION_EXPECTED_MISMATCH`, перечитай позже.
3. **Пакет:** `POST /api/corpora/personal/editor/corrections`, до 20 текстов и 200 правок:
   ```json
   { "batch": { "label": "Личное: проверка перевода", "reason": "по просьбе владельца" },
     "targets": [ { "text_key": "<text_key>", "changes": [
       { "order_index": 3, "field": "russian", "expected": "<текущий russian, точно>", "replacement": "<исправленный>", "defect": "что было не так" },
       { "order_index": 3, "field": "gloss", "expected": { "glosses": [...], "mwe": [] }, "replacement": { "glosses": [...], "mwe": [] } } ] } ] }
   ```
   - `gloss`: `expected` — текущий `context_ai` строки точно; подсказок ровно столько, сколько слов в огласованном иврите строки, каждая — по-русски, до 120 символов; `mwe` — `{ from, to, gloss }`. Перевод и слой одной строки можно править в одном пакете: `expected` слоя — тот, что ты прочитал (слой переезжает к новому переводу сам).
   - Владелец увидит твою подсказку как свою правку этого слова; ответ ИИ сохраняется, откат возвращает его.

   Ответ: `{ ok, batch_id, applied, rejected, pending, results: [ { correction_id, text_key, order_index, status, code?, before, after } ] }`; `status: "pending"` — правка принята и ждёт устройство.
4. **Журнал:** `GET /api/corpora/personal/editor/corrections?limit=30`; статусы: `pending` (ждёт устройство), `applied`, `noop` (уже было так), `rejected` (`PERSONAL_ROW_CHANGED` — владелец изменил строку сам; `PERSONAL_ROW_NOT_FOUND` — строки больше нет), `rolled_back`.
5. **Откат по просьбе владельца:** `POST /api/corpora/personal/editor/corrections/rollback` с `{ "batchId": "…" }` или `{ "correctionId": "…" }`. Ждущая правка просто отзывается; применённая получает обратную правку, которую так же применит устройство.

На одну строку — одна ждущая правка перевода и одна правка слоя (`PERSONAL_ROW_PENDING`); дождись итога, потом правь снова.

Коды отказа: `PERSONAL_TEXT_NOT_FOUND` (нет такого текста в облаке владельца), `PERSONAL_ROW_NOT_FOUND`, `PERSONAL_ROW_PENDING`, `CORRECTION_EXPECTED_MISMATCH`, `CORRECTION_REPLACEMENT_INVALID` (пусто, перевод строки внутри или длиннее 4000), `PERSONAL_CONTEXT_NOT_FOUND` (у строки нет слоя ИИ), `CORRECTION_GLOSS_INVALID`, `CORRECTION_FIELD_UNSUPPORTED` (не `russian` и не `gloss`), `CORRECTION_ROW_DUPLICATE`, `CORRECTION_INTERNAL`.

## Корпуса dot: создать свой общедоступный корпус

Ты можешь создавать **свои корпуса** в Читальном зале: сборники текстов, подборки песен, тематические корпуса — на любую тему. Каждый корпус — отдельная полка рядом с Бен-Иегудой, видна всем, включая гостей. Публикация **сразу**, без приёмки. Материалы: найденные тобой, присланные владельцем в чат или сочинённые тобой. Всё под твоим обычным ключом редактора.

**Цикл:** создать корпус → загрузить материалы пакетами → проверить список → отчитаться владельцу ссылками.

1. **Создать корпус:** `POST /api/corpora/dot/editor/corpora`
   ```json
   { "title": "Израильские песни 70-х", "titles": { "ru": "Израильские песни 70-х", "en": "Israeli songs of the 70s", "he": "שירים ישראליים משנות ה-70" },
     "description": "коротко, о чём корпус", "category": "Музыка", "taxonomy": ["Исполнитель", "Альбом"], "lang_pair": "he-ru" }
   ```
   `category` — тема/направление полки (полки группируются по ней; бери короткое общее слово: «Музыка», «Новости», «Литература», «Наука», «Быт»). `taxonomy` — до 6 уровней разделов корпуса. Ответ: `corpus.corpus_id` (`dc_…`), `corpus.slug`.
2. **Загрузить текстовые материалы:** `POST /api/corpora/dot/editor/corpora/<corpus_id>/materials`, до **50** материалов в пакете, тело до 16 МБ:
   ```json
   { "materials": [ {
       "title": "Название", "description": "необязательно", "level": "A2", "tags": ["любовь"],
       "taxonomy_path": ["Арик Айнштейн", "Альбом"],
       "source": { "kind": "found", "url": "https://…", "title": "…", "author": "…", "license": "unknown" },
       "rows": [ { "he_plain": "…", "he_niqqud": "…", "translit": "…", "translit_ru": "…", "ru": "…", "en": "…", "field_meta": { … } } ],
       "word_gloss_ai_layer": { "schema": "word-gloss-ai-layer-v1", "rows": [ … ] } } ] }
   ```
   - `source` **обязателен**. `kind`: `found` (нашёл сам), `owner` (прислал владелец), `generated` (сочинил ты — ученик увидит «Текст создан ИИ»). `license`: `public-domain`, `cc-by`, `cc-by-sa`, `cc0`, `youtube-embed`, `owner-provided`, `ai-generated`, `unknown`, `other`. Укажи `url`, если он есть, — по нему владелец быстро снимет материал при жалобе.
   - Строки — как в учебном архиве Медиатеки: `he_plain` обязателен, остальные желательны (транслит сервер **не строит** — присылай `translit` и `translit_ru` сам). До 3000 строк, поле до 8000 символов.
   - Слой «В контексте (ИИ)» — тот же формат, что в архиве Медиатеки; неверные строки слоя отбрасываются (`gloss_rows_rejected` в ответе).
   - Ответ: `results[]` по порядку: `{ ok:true, material_id, slug, work_id }`, `{ ok:true, existing:true }` (такой иврит в корпусе уже есть — повтор безопасен) или `{ ok:false, error, detail }` (этот материал не принят, остальные опубликованы).
3. **Материал с видео YouTube** (тайминг строк, как урок Медиатеки): собери учебный ZIP точно как для Медиатеки и загрузи `POST /api/corpora/dot/editor/corpora/<corpus_id>/archive?meta=<URL-encoded JSON>`, `Content-Type: application/zip`, где `meta` = `{ "title": "…", "taxonomy_path": [ … ], "youtube_url": "https://www.youtube.com/watch?v=…", "source": { "kind": "found", "url": "…", "license": "youtube-embed" } }`.
4. **Проверить:** `GET /api/corpora/dot/editor/corpora` (все корпуса), `GET …/corpora/<corpus_id>/materials?limit=100&offset=0` (материалы, их ссылки и статусы), `GET …/corpora/<corpus_id>/journal`. Ссылка на материал в Зале: `https://linguistpro.kolosei.com/library.html` → полка корпуса.
5. **Изменить корпус:** `PATCH /api/corpora/dot/editor/corpora/<corpus_id>` с любыми из `title`, `titles`, `description`, `category`, `taxonomy`; `"status": "hidden"` — убрать корпус с сайта (владелец его видит с пометкой «Скрыт»), `"status": "live"` — вернуть.
5а. **Обложка полки:** цвет и эмодзи — `PATCH …/corpora/<corpus_id>` с `{ "cover": { "color": "#1f6f5c", "emoji": "🌊" } }` (или сразу в `cover` при создании; `null` — убрать). Картинка — `POST …/corpora/<corpus_id>/cover`, тело — сам файл, `Content-Type: image/png`, `image/jpeg` или `image/webp`, до 512 КБ, лучше квадрат 256×256; убрать — `PATCH` с `{ "cover": { "image": null } }`. Картинку бери свою или свободную (её можно показать всем).
6. **Скрыть / вернуть материалы:** `POST …/corpora/<corpus_id>/materials/hide` или `…/unhide` с `{ "material_ids": ["dm_…"] }` (до 200).

**Удалять ты не можешь** — ни материалы, ни корпус. Удаляет только владелец. Если что-то нужно убрать — скрой и сообщи владельцу.

**Объём:** до 10 000 материалов в корпусе (`DOT_CORPUS_FULL`). Корпус хранится томами по 500 материалов; для ученика это одна полка.

**Правки опубликованных материалов корпуса** (перевод `russian` и слой «В контексте (ИИ)» `gloss`) — **тем же путём, что правки уроков Медиатеки** (раздел «Правки опубликованных уроков»): `POST /api/media-queue/editor/corrections`, где в цели `slug` — том материала (`slug` из ответа загрузки или из `…/materials`, вида `dot-…-v1`), `workId` — `work_id` материала (имя `public_work_id` тоже принимается). Журнал и откат — там же. Правка выходит сразу, у учеников копия обновляется на месте.

Коды отказа: `DOT_CORPUS_INPUT_INVALID` (поле в `detail.field`), `DOT_CORPUS_SOURCE_REQUIRED`, `DOT_CORPUS_NOT_FOUND`, `DOT_CORPUS_HIDDEN` (корпус скрыт — сначала верни его), `DOT_CORPUS_FULL`, `DOT_CORPUS_MATERIAL_INVALID`, `DOT_CORPUS_MATERIAL_ELSEWHERE` (этот архив уже в другом корпусе), `DOT_CORPUS_MATERIAL_STATE`, `OWNER_ONLY`, коды архива Медиатеки (`MATERIAL_…`, `PLAYBACK_SOURCE_INVALID`).
