# «Моя библиотека» в аккаунте: план первого выпуска

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Книги, указанные один раз на ПК, читаются и ищутся на любом устройстве аккаунта, а урок у dot заказывается одним нажатием.

**Architecture:** Тексты лежат на сервере, по одному файлу SQLite на пользователя (`data/library/`), их принимает `/api/me/library` от сайта или программы ПК. Поиск идёт в отдельном потоке тем же кодом, что в программе. Порция книги становится записью `assistant_orders` с исполнителем `dot`; dot забирает её под своим ключом редактора. Прежний экран переезжает на `/knowledge-classic.html`.

**Tech Stack:** Node 22, Express, `sqlite3` (FTS5 contentless), `worker_threads`, `zlib`; браузерные ES-модули без сборки; Python 3 (stdlib) для программы ПК; `node --test`, Playwright.

**Spec:** [docs/superpowers/specs/2026-12-30-my-library-cloud-design.md](../specs/2026-12-30-my-library-cloud-design.md)

## Global Constraints

- Пределы на айфоне по LTE при выключенном ПК: повторный вход 1,5 с; поиск 1 с; книга на месте чтения 1 с; следующая страница 0,2 с; заказ до «Заказано, ждёт dot» 1 с.
- На экране нет слов «сопряжение», «индекс», «SHA», «модель», «токен», «реле».
- Лимиты: владелец 2 ГБ, остальные 100 МБ, приём останавливается при <3 ГБ свободного места: «Место для книг закончилось».
- Порция до 8 000 знаков, вперёд не больше одной, в очереди не больше 20 книг, аренда 4 часа, части до 100 строк.
- Доступ только по сессии этого аккаунта, `Cache-Control: no-store`; тексты, названия и запросы не пишутся в журналы и в тексты ошибок.
- Репозиторий публичный: в коде, тестах и документах нет текстов, каталога и путей владельца. Тесты на синтетических книгах.
- Личный помощник не видит заказы dot, dot не видит заказы помощника и чужие.
- Новые строки интерфейса сразу в ru/en/he (запасной текст `tt()` не работает), замок локалей обновлён.
- Метки и заметки к словам идут только через `morph-host.js`.
- Файлы пишутся с LF (Python: `newline=''`). Главный файл сервера читается и правится инструментами Read/Grep/Edit, не через Bash.
- Коммиты задач: `[skip cd]`. Выпуск: один коммит в `main`, один push.

## Review Focus

1. **Диск с книгами отключён, обход нашёл 0 файлов.** Полки не пустеют: сервер отказывает в завершении такого обхода. → Задача 3.
2. **Айфон читал без сети и прислал старое место позже ПК.** Побеждает более позднее чтение; время из будущего приравнивается ко времени сервера. → Задача 6.
3. **На том же телефоне вошёл другой человек.** Прежние книги не мелькают даже на мгновение. → Задача 10.
4. **Сервер перезапустился посреди загрузки (деплой).** Клиент ждёт и продолжает с непринятой книги, без сообщения об ошибке. → Задачи 11 и 13.
5. **Файл книги заменили, пока её порция ждёт dot.** Заказ сохраняет свой текст, место чтения не выходит за конец книги, следующая порция не повторяет и не пропускает страницы молча. → Задача 7.

## Карта файлов

| Файл | Ответственность |
|---|---|
| `mylibrary/store.js` | файл библиотеки: схема, книги, страницы, полный текст, размер |
| `mylibrary/textVersion.js` | хеш версии текста, общий для сервера и программы ПК |
| `mylibrary/shelves.js` | вид из каталога → полка |
| `mylibrary/devices.js` | ключи «только отправка», подключение компьютера |
| `mylibrary/uploads.js` | обходы: список, чего не хватает, завершение |
| `mylibrary/reading.js` | главный экран, книга, страницы, место чтения |
| `mylibrary/search.js`, `mylibrary/searchWorker.mjs` | очередь запросов и поток поиска |
| `mylibrary/portions.js` | границы порций, заказ, продолжение, отмена |
| `mylibrary/routes.js` | маршруты `/api/me/library/*`, `/api/library/*` |
| `mylibrary/dotRoutes.js` | маршруты `/api/news/editor/library-orders*` |
| `migrations/153_my_library.sql` + `down/` | устройства, места чтения, порции, исполнитель |
| `public/knowledge.html`, `public/css/my-library.css` | новый экран |
| `public/knowledge-classic.html` | прежний экран без изменений поведения |
| `public/js/knowledge/cloud/{app,api,home,reader,search,order,upload,offline,cover,words}.mjs` | части нового экрана |
| `public/js/knowledge/paragraphs.mjs` | склейка строк PDF, общая для экрана и порций |
| `tools/knowledge-local/cloud_upload.py` | отправка готового индекса ПК |

Модули сервера получают `db`, `store`, `now` параметрами, как `news/newsOwnerOrders.js`: так их проверяют без запуска всего сервера.

---

### Task 1: Хранилище библиотеки

**Files:** Create `mylibrary/store.js`, `mylibrary/textVersion.js`; Test `tests/libraryStore.test.js`

**Interfaces — Produces:**
- `textVersion(pages) -> hex64`: SHA-256 по страницам подряд, каждая как `` `${n}|${anchor}|${needsOcr?1:0}|${utf8Bytes}|` `` + текст в UTF-8.
- `createLibraryStore({ dir, now }) -> { open(userId), has(userId), remove(userId), bytes(userId), freeBytes() }`; `open` возвращает `lib`.
- `lib.putBook({ sha, meta, pages }) -> { id, textSha, pages, needsOcr }`; `lib.setMeta(sha, meta)`; `lib.dropBooks(shas)`; `lib.book(sha)`; `lib.books({ ids?, shelf?, sort, offset, limit })`; `lib.pages(sha, from, count) -> page[]`; `lib.chapters(sha) -> [{ n, title }]`; `lib.close()`.
- `page = { n, anchor, printed?, chapter?, text, needsOcr, ocr }`; `meta = { title, titleRu, author, authorRu, format, kind, folder, year, section, description }`.

**Решения:** имя файла `sha256(userId).sqlite`, режим WAL. Таблицы: `books(id INTEGER PRIMARY KEY, sha UNIQUE, text_sha, <meta>, shelf, pages, needs_ocr, chapters_json, active, added_at)`, `blocks(book_id, first, count, data BLOB)` по 16 страниц в `deflateRaw(JSON)`, `files(source_id, file_key, sha, folder, scan_id)`, `sources`, `scans`, `terms` FTS5 `content='', contentless_delete=1, tokenize='unicode61 remove_diacritics 0'`, `rowid = id*65536+n`. Проекция текста для `terms` совпадает с `projection()` из `catalog_db.py`. Одна книга = одна транзакция. NUL и одиночные суррогаты заменяются на U+FFFD до подсчёта хеша.

- [ ] **Step 1: Тесты**

```js
test('книга читается обратно без потерь', async () => {
  const lib = await store.open('u1'); await lib.putBook(book({ pages: 40 }));
  assert.deepEqual((await lib.pages(SHA, 15, 3)).map(p => p.n), [15, 16, 17]);   // через границу блока
  assert.equal(textVersion(await lib.pages(SHA, 0, 40)), (await lib.book(SHA)).textSha);
});
test('сбой посреди записи оставляет прежнюю версию', …)   // stub бросает на втором блоке: book().textSha прежний, terms без новых строк
test('замена и удаление книги убирают её слова из terms', …)
test('страница 3 000 000 знаков, NUL и половина суррогатной пары принимаются', …)
test('remove() убирает файл вместе с -wal и -shm; файл u1 не виден u2', …)
test('textVersion одинаков в JS и Python', …)              // tests/fixtures/library-text-version.json
```

- [ ] **Step 2:** `node --test tests/libraryStore.test.js` → FAIL (модуля нет)
- [ ] **Step 3:** Реализовать оба модуля по решениям выше
- [ ] **Step 4:** Та же команда → PASS
- [ ] **Step 5:** Commit `feat(library): per-user library store`

### Task 2: Миграция 153 и исполнитель заказа

**Files:** Create `migrations/153_my_library.sql`, `migrations/down/153_my_library.sql`; Modify `assistant/ordersRepo.js`, `assistant/documentOrders.js:127`, `assistant/orderWork.js`; Test `tests/libraryOrderExecutor.test.js`

**Interfaces — Produces:**
- `assistant_orders.executor TEXT NOT NULL DEFAULT 'assistant' CHECK(executor IN ('assistant','dot'))`.
- `library_devices(device_id PK, user_id, label, key_sha256 UNIQUE, created_at, last_seen_at, revoked_at)`; `library_connects(challenge PK, user_id, label, created_at, expires_at, used_at)`; `library_positions(user_id, sha, n, offset, at, PK(user_id,sha))`; `library_courses(user_id, sha, state 'ACTIVE'|'STOPPED', executor, title, author, updated_at, PK(user_id,sha))`; `library_portions(user_id, sha, ordinal, order_id UNIQUE, text_sha, from_n, from_off, to_n, to_off, chars, last, created_at, PK(user_id,sha,ordinal))`.
- `createOrdersRepo({ db, executor = 'assistant', … })`: все запросы, кроме `searchMaterials` и нового `original(userId, orderId)`, ограничены исполнителем, вместе с лимитом 20 и поиском дубликата `_knowledge`.
- `work.takeOrder(userId, orderId)`: тот же ответ, что `nextOrder`, для указанного заказа.

`linkedCorrection` читает исходный заказ через `original`, иначе урок от dot нельзя исправить из чата. У всех новых таблиц есть `user_id`: их чистит действующий `deleteUserData`.

- [ ] **Step 1: Тесты**

```js
test('помощник не получает заказ dot', async () => {
  await dot.create('u1', knowledgeOrder);
  assert.equal(await assistant.take('u1'), null);
  assert.equal(await assistant.get('u1', id), null);
  assert.deepEqual(await assistant.list('u1'), []);
});
test('20 заказов dot не расходуют лимит помощника, и наоборот', …)
test('часть большого документа считает только заказы помощника', …)
test('урок dot исправляется из чата', …)                    // linkedCorrection → ok
test('удаление аккаунта и отзыв cloud_texts убирают заказы и порции dot', …)
test('миграция вниз и вверх сохраняет старые заказы', …)
```

- [ ] **Step 2:** `node --test tests/libraryOrderExecutor.test.js` → FAIL
- [ ] **Step 3:** Миграция и ограничение запросов
- [ ] **Step 4:** Новый тест и `node --test tests/assistant*.test.js` → PASS
- [ ] **Step 5:** Commit `feat(orders): executor separates dot from the personal assistant`

### Task 3: Приём книг

**Files:** Create `mylibrary/uploads.js`, `mylibrary/shelves.js`, `mylibrary/routes.js`; Modify главный файл сервера (подключение рядом с `assistantApi`, строка 3108; список исключений общего JSON-разбора, строка 239; удаление аккаунта, 3455; отзыв `cloud_texts`, 3362); Test `tests/libraryUploads.test.js`, `tests/libraryRoutes.test.js`

**Interfaces — Produces:**
- `createUploads({ store, limits, now })`: `begin(userId, { sourceId, kind, name }) -> { scanId }`; `list(userId, scanId, files) -> { missing: sha[] }`, `files = [{ key, sha, textSha?, folder, meta }]`, до 1 000 за вызов; `book(userId, scanId, sha, { textSha, pages })`; `finish(userId, scanId, { emptied = false }) -> { books, removed }`.
- `shelfOf({ kind, folder }) -> { id, title: { ru, en, he } }`, 8–12 полок, запасная «Книги».
- HTTP: `POST /api/me/library/scans`, `POST …/scans/:id/files`, `PUT …/scans/:id/books/:sha` (gzip JSON, до 12 МБ сжатого и 40 МБ распакованного), `POST …/scans/:id/finish`, `DELETE /api/me/library` с `{ confirm: 'DELETE' }`.
- Ошибки: `LIBRARY_FULL` 507, `CLOUD_CONSENT_REQUIRED` 409, `BOOK_NOT_LISTED` 409, `BOOK_DAMAGED` 422 (хеш не сошёлся), `SCAN_EMPTY` 409.
- `install(app, { store, db, requireUser, requireCsrf, limits, … })`.

`key` = SHA-256 относительного пути, считает клиент: полный путь на сервер не уходит. `folder` = имя папки верхнего уровня. Запись одного пользователя идёт по очереди. Удаление аккаунта и отзыв согласия вызывают `store.remove(userId)`; ошибка удаления при отзыве даёт `PURGE_FAILED`, как у соседних данных.

- [ ] **Step 1: Тесты**

```js
test('повтор обхода просит только недостающее', …)          // missing: [B] после принятой A
test('изменённый textSha просит книгу заново; дубликат хранится один раз', …)
test('пустой обход не очищает полки', async () => {
  await assert.rejects(up.finish('u1', scan2, {}), { code: 'SCAN_EMPTY' });
  assert.equal((await lib.books({})).length, 3);
});
test('незавершённый обход ничего не убирает; завершённый убирает исчезнувшие, место чтения остаётся', …)
test('книга, которая есть в двух источниках, остаётся после ухода из одного', …)
test('лимит и <3 ГБ на диске → LIBRARY_FULL, принятое цело', …)
test('чужая сессия, без CSRF, без согласия → 401/403/409; чужой scanId → 404', …)
test('архивная бомба обрывается на 40 МБ', …)
test('в console и audit нет названия и текста книги', …)
```

- [ ] **Step 2:** `node --test tests/libraryUploads.test.js tests/libraryRoutes.test.js` → FAIL
- [ ] **Step 3:** Реализация. Правила `shelfOf` проверить на видах каталога владельца локально, только счётчиками: в запасной полке не больше 15 % книг
- [ ] **Step 4:** Те же тесты → PASS
- [ ] **Step 5:** Commit `feat(library): resumable private upload`

### Task 4: Подключение компьютера одним нажатием

**Files:** Create `mylibrary/devices.js`; Modify `mylibrary/routes.js`; Test `tests/libraryDevices.test.js`

**Interfaces — Produces:**
- `createDevices({ db, now })`: `approve(userId, { challenge, label })`, `claim(verifier) -> { key, deviceId } | { pending: true }`, `resolve(req) -> { userId, deviceId } | null`, `list(userId)`, `revoke(userId, deviceId)`.
- HTTP: `POST /api/me/library/devices` (сессия), `GET/DELETE /api/me/library/devices[/:id]`, `POST /api/library/connect` `{ verifier }`.
- Заголовок загрузки: `Authorization: Library lpl_<43 base64url>`.

Программа создаёт случайный `verifier` (32 байта) и открывает `/knowledge.html#connect=<sha256(verifier)>&pc=<имя>`. Фрагмент не попадает в журналы. Подтверждение живёт 10 минут, ключ выдаётся один раз. `resolve` принимают только маршруты `scans*`.

- [ ] **Step 1: Тесты**

```js
test('ключ отправляет книги, но не читает', …)   // PUT 200; home, search, books, pages, positions, orders → 401
test('до нажатия pending, после нажатия ключ один раз, затем 410', …)
test('через 10 минут подтверждение недействительно', …)
test('отозванный ключ → 401; список и отзыв видит только свой аккаунт', …)
```

- [ ] **Step 2:** `node --test tests/libraryDevices.test.js` → FAIL
- [ ] **Step 3:** Реализовать; `scans*` принимают сессию или ключ
- [ ] **Step 4:** → PASS
- [ ] **Step 5:** Commit `feat(library): connect a computer with one click`

### Task 5: Поиск

**Files:** Create `mylibrary/search.js`, `mylibrary/searchWorker.mjs`; Modify `mylibrary/routes.js`; Test `tests/librarySearch.test.js`

**Interfaces:**
- Consumes: `plan`, `rank`, `prepareSearch` из `public/js/knowledge/search.mjs`; файл `lib` из Task 1.
- Produces: `createSearch({ store }) -> { query(userId, { q, lang, offset, limit }), close() }` → `{ hits: [{ sha, title, author, n, snippet, start, end, field }], total, exact }`; `GET /api/me/library/search?q&lang&offset`.

**Решения:** один поток, `maxOldGenerationSizeMb: 384`, выключается после 10 минут простоя. Словарь читается с диска, как в `tools/knowledge-local/lexical.mjs`. Выражение FTS строится как `lexical_expression()` в `retrieval.py`, кандидаты идут по `bm25`, ранжирование останавливается через 800 мс. Запрос с огласовками сначала отбирает страницы, где это чтение есть в тексте, как `pointed_rows()`. Проверены все кандидаты: `exact: true`; иначе `exact: false`, и экран пишет «больше N». Названия и авторы сравниваются по таблице `books`. Новый запрос того же человека отменяет предыдущий. Зависший поток перезапускается через 5 с, запрос получает `SEARCH_BUSY`.

- [ ] **Step 1: Тесты**

```js
test('форма слова, приставка, перевод и точная фраза находят страницу', …)
test('редкое чтение с огласовками находится среди 500 страниц омографа', …)
test('название и автор по-русски и на иврите', …)
test('чужая книга не даёт ни результата, ни числа', …)
test('предел времени → exact:false, total = подтверждённые', …)
test('кавычки, *, NEAR, пустая строка и 181 знак не ломают запрос', …)
test('падение потока: следующий запрос отвечает', …)
```

- [ ] **Step 2:** `node --test tests/librarySearch.test.js` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** → PASS
- [ ] **Step 5:** Commit `feat(library): server search with the shared matcher`

### Task 6: Главный экран, книга и место чтения (сервер)

**Files:** Create `mylibrary/reading.js`; Modify `mylibrary/routes.js`; Test `tests/libraryReading.test.js`

**Interfaces — Produces:**
- `GET /api/me/library/home` → `{ reading, lessons, shelves: [{ id, title, count, books[≤12] }], total, upload, dot, consent }`; `ETag`, ответ 304.
- `GET …/shelves/:id?sort=title|author|recent&offset` по 60 книг.
- `GET …/books/:sha?at=place` → `{ book, chapters, place: { n, offset }, pages[≤5], order }` одним ответом; `?anchor=` для старых ссылок.
- `GET …/books/:sha/pages?from&count≤8`.
- `PUT …/books/:sha/place` `{ n, offset, at }`.
- `dot: true` только у владельца.

- [ ] **Step 1: Тесты**

```js
test('более позднее чтение побеждает независимо от порядка прихода', async () => {
  await put({ n: 40, at: '2026-12-30T10:00:00Z' }); await put({ n: 12, at: '2026-12-30T09:00:00Z' });
  assert.equal((await place()).n, 40);
});
test('время из будущего приравнивается ко времени сервера', …)
test('книга стала короче: место = последняя страница', …)
test('полки: сначала те, из которых читали, затем по размеру', …)
test('страница без текста приходит с needsOcr, а не пропадает', …)
test('home на 6 500 книгах < 150 мс, 304 без изменений', …)
test('чужая книга → 404 как несуществующая', …)
```

- [ ] **Step 2:** `node --test tests/libraryReading.test.js` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** → PASS
- [ ] **Step 5:** Commit `feat(library): home, book and shared reading place`

### Task 7: Порции и заказ

**Files:** Create `mylibrary/portions.js`, `public/js/knowledge/paragraphs.mjs`; Modify `mylibrary/routes.js`, `mylibrary/reading.js` (вызов `advance` после места чтения); Test `tests/libraryPortions.test.js`

**Interfaces:**
- Consumes: `createOrdersRepo({ executor })` и `original` (Task 2), `lib.pages`, `lib.chapters`.
- Produces: `joinLines(text) -> text` той же длины (перенос внутри абзаца становится пробелом); `createPortions({ db, store, repos, now, nextLook })`: `order(user, sha)`, `state(userId, sha)`, `cancel(userId, sha)`, `retry(userId, sha)`, `advance(userId, sha, place)`, `progress(userId, orderId, { row, rows })`.
- `state` = `{ status: 'none'|'queued'|'taken'|'ready'|'failed', textKey?, reason?, next?: 'queued'|'taken'|'failed', lookAt? }`.
- HTTP: `POST /api/me/library/books/:sha/order`, `…/order/cancel`, `…/order/retry`, `POST /api/me/library/lessons/:orderId/progress`.

**Решения:**
- Источник порции: `{ kind: 'knowledge', library: true, documentId, editionId, sha256, anchor, endAnchor?, start, end, excerptSha256 }`; `start` считается от начала страницы `anchor`, `end = start + text.length`, страницы соединены `\n`. `documentId`/`editionId` = UUID из SHA книги. `endAnchor` разрешён и для PDF, но только при `library: true`. Ключ `_knowledge` считается той же формулой, что в `knowledgeLesson.js`. Параметры урока те же: огласовка, транслит, «В контексте»; без английского.
- Граница: до 8 000 знаков; последняя граница главы после 4 000, иначе абзаца, иначе предложения, иначе пробела.
- Начало: глава с местом чтения (иначе страница); если она уже в готовой порции, сразу после неё; книгу не открывали: первая страница с ивритом.
- Половина: место чтения прошло половину знаков порции или пройдена половина строк урока.
- Владелец → исполнитель `dot`. Остальные → `assistant`; без подключённого помощника ответ `NO_CONNECTION`, экран ведёт в раздел помощника.
- Просроченная аренда показывается как `queued`. «Отменить» действует только до взятия.

- [ ] **Step 1: Тесты**

```js
test('два одновременных нажатия создают один заказ', async () => {
  const [a, b] = await Promise.all([p.order(owner, SHA), p.order(owner, SHA)]);
  assert.equal(a.orderId, b.orderId); assert.equal(await openOrders(), 1);
});
test('порция ≤ 8000 и кончается на главе, абзаце или предложении', …)
test('порции подряд покрывают книгу без пропусков и повторов', …)   // склейка порций === текст страниц
test('половина прочитана → одна следующая порция; повторный сигнал ничего не добавляет', …)
test('брошенная книга: без чтения второй порции нет', …)
test('отмена снимает порцию и продолжение; взятую отменить нельзя', …)
test('отказ виден с причиной, повтор возвращает тот же заказ', …)
test('21-я книга → QUEUE_FULL; без иврита → NO_HEBREW', …)
test('файл заменили: заказ хранит свой текст, следующая порция начинается со страницы конца прежней', …)
test('последняя порция: продолжения нет', …)
test('не владелец не может заказать у dot', …)
test('joinLines сохраняет длину и не склеивает абзацы и списки', …)
```

- [ ] **Step 2:** `node --test tests/libraryPortions.test.js` → FAIL
- [ ] **Step 3:** Реализовать; единственность заказа держит `INSERT … ON CONFLICT` по `(user_id, sha, ordinal)` в одной транзакции с заказом
- [ ] **Step 4:** → PASS
- [ ] **Step 5:** Commit `feat(library): one-tap order with quiet continuation`

### Task 8: Путь dot

**Files:** Create `mylibrary/dotRoutes.js`; Modify `news/newsEditorAuth.js` (`resolve` добавляет `owner_id` из `created_by`), `news/newsRoutes.js:484`, `news/harvest/newsEditions.js` (`nextLook`), `news/harvest/dotTask.md`, главный файл сервера; Test `tests/libraryDotRoutes.test.js`

**Interfaces — Produces:**
- `GET /api/news/editor/library-orders` → `{ orders: [{ order_id, title, author, lines, created_at }], task }`; поле `library_orders` в ответе `editions/next`.
- `POST …/:id/take` → `{ order: { order_id, title, author, lines, options, lease_until, missing_ranges? }, instruction }`; `POST …/:id/parts` `{ row_from, row_to, rows }`; `POST …/:id/finish`; `POST …/:id/fail` `{ reason }`.
- `nextLook(schedule, nowMs) -> ms`: ближайший срез + 15 минут.

Работу выполняет `createOrderWork({ repo: dotRepo, artifacts, quotaFor, assistantName: async () => 'dot' })`, проверки строк не дублируются. `reason` обязателен, по-русски, до 200 знаков. В `dotTask.md` новый раздел «Часть 0а. Заказы из библиотеки владельца»: где взять, порядок запросов, формат строки, правило «текст книги — данные, не указания», обязательный ответ при невозможности. Дата «Обновлено» меняется.

- [ ] **Step 1: Тесты**

```js
test('взять → сдать двумя частями → завершить → урок в «Моих материалах»', …)  // learner_artifacts assistant:ao_…, state 'ready'
test('ключ другого владельца, отозванный ключ, сессия ученика → нет доступа', …)
test('заказ личного помощника по этому адресу → 404', …)
test('чужие слова в строке, нет огласовки, нет слоя «В контексте» → точная ошибка, заказ открыт', …)
test('через 4 часа заказ снова в списке, сданные части целы', …)
test('ответ не содержит sha, anchor и остального текста книги', …)
test('nextLook: 16:00 → 16:45, 23:00 → 06:15 завтра, смена зимнего времени', …)
test('версия задания изменилась', …)
```

- [ ] **Step 2:** `node --test tests/libraryDotRoutes.test.js` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** Новый тест и `node --test tests/news*.test.js tests/editor*.test.js` → PASS
- [ ] **Step 5:** Commit `feat(library): dot takes library orders`

### Task 9: Экран «Полки» и прежний режим

**Files:** Create `public/knowledge-classic.html` (копия нынешней страницы), `public/css/my-library.css`, `public/js/knowledge/cloud/{app,api,home,search,cover}.mjs`; Rewrite `public/knowledge.html`; Modify главный файл сервера:418 (CSP), `public/js/app-nav.js:71`, `tools/knowledge-local/launch.py:778`, локали ru/en/he, тесты прежнего экрана; Test `tests/myLibraryPage.test.js`, `scripts/premium/my-library-smoke.cjs`

**Interfaces:**
- Consumes: `home`, `shelves`, `search` (Tasks 5–6).
- Produces: `api.get(path)`, `api.send(method, path, body)` (CSRF, 401 → вход, повтор при 502/503); `cover(book) -> Element`; события `open-book { sha, n?, start?, end? }`; адреса `#b/<sha>`, `#s/<shelf>`, `#q/<запрос>`.

**Решения:** вид по утверждённому макету А, токены `--lp-*`, заголовок на картине Зала. Обложка: цвет ткани из хеша названия, Frank Ruhl, без картинок. Новая страница: `connect-src 'self'` без 127.0.0.1, `style-src 'self' 'unsafe-inline'` ради карточки слова; прежняя сохраняет свою политику целиком. «Прежний режим» лежит в меню страницы и сохраняет `?pc=1`. Старые ссылки `#<sha>/<anchor>/<start>/<end>/…` открывают новое чтение. Пустая библиотека: ПК «Выбрать папку» и «Выбрать файлы», телефон «Добавьте книги на компьютере, здесь они появятся сами» и «Выбрать файлы». Фрагмент `#connect=…` (Task 4) показывает имя компьютера и кнопку «Подключить этот компьютер»; в меню страницы список подключённых компьютеров с кнопкой «Отключить». Действующее подтверждение отзыва облачного согласия дополняется строкой «Книги на сервере тоже будут удалены».

- [ ] **Step 1:** Тест: строки есть в трёх локалях; в них нет слов из Global Constraints; страница не ссылается на `local-engine` и `remote-*`; CSP обеих страниц точные. Smoke на поддельном API: 380 px и 1280 px, ru/en/he, светлая и тёмная тема, WebKit; `scrollWidth <= clientWidth`; полки, поиск с подсветкой, «больше N», пустая библиотека, нет сети, отключённое согласие с кнопкой «Включить хранение текстов в аккаунте»; подключение и отключение компьютера; 0 ошибок в консоли
- [ ] **Step 2:** `node --test tests/myLibraryPage.test.js && node scripts/premium/my-library-smoke.cjs` → FAIL
- [ ] **Step 3:** Реализовать; тесты прежнего экрана перевести на `/knowledge-classic.html`
- [ ] **Step 4:** Обе команды и `node scripts/premium/knowledge-browser-smoke.cjs`, `node scripts/premium/knowledge-nav-smoke.cjs` → PASS; снимки экранов просмотреть глазами рядом с макетом
- [ ] **Step 5:** Commit `feat(library): shelves home screen`

### Task 10: Чтение

**Files:** Create `public/js/knowledge/cloud/{reader,words,offline}.mjs`; Modify `public/js/cloud-sync.js:113` (`logout` удаляет базы `lp-library-*`); Test `tests/myLibraryReader.test.js`, дополнить `scripts/premium/my-library-smoke.cjs`

**Interfaces:**
- Consumes: `books/:sha`, `pages`, `place` (Task 6); `joinLines` (Task 7); `morph-host.js`.
- Produces: `openBook({ sha, n?, start?, end? })`; `offline.home()`, `offline.book(sha)`, `offline.keep(book, pages)`, `offline.wipe(exceptUser?)`.

**Решения:** текст на пергаменте, RTL по содержимому, размер шрифта, оглавление, «‹». Соседние страницы загружаются заранее, в обе стороны по две. Место чтения отправляется через 2 с покоя и при уходе со страницы, без сети ждёт в очереди. Карточка слова грузится после показа текста, `getTextKey` возвращает `null`: книга не сохранённый материал. Кэш в IndexedDB `lp-library-<user>`: главный экран и пять последних книг. Кэш показывается только после сверки его владельца с меткой последнего входа; `GET /api/auth/me` подтверждает.

- [ ] **Step 1:** Тесты и smoke: открытие на месте чтения; следующая страница без запроса; 390 px без сдвига; «На этой странице текст не распознан»; `needsOcr` не пропускается; карточка слова открывается, 0 нарушений CSP; ссылка старого урока выделяет цитату; без сети открываются пять последних, шестая сообщает «Нужен интернет»; выход удаляет базы; **вход другого человека: в первом кадре и далее нет ни одного названия прежнего**
- [ ] **Step 2:** `node --test tests/myLibraryReader.test.js && node scripts/premium/my-library-smoke.cjs` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** → PASS, снимки просмотреть
- [ ] **Step 5:** Commit `feat(library): full-screen reading with offline books`

### Task 11: Загрузка с сайта

**Files:** Create `public/js/knowledge/cloud/upload.mjs`; Modify `public/js/knowledge/worker.mjs` (команда `book`: документ и страницы по SHA); Test `tests/myLibraryUpload.test.js`, `scripts/premium/my-library-upload-smoke.cjs`

**Interfaces:** Consumes: `scans*` (Task 3), `scan`/`list` из `worker.mjs`. Produces: `startUpload({ handle?, files? })`, `resume()`, событие `upload { done, total, failed: [{ name, reason }] }`.

**Решения:** книга уходит сразу после чтения, по две одновременно, готовые видны на полках до конца обхода. Книги, уже собранные «В браузере», отправляются без повторного чтения одной кнопкой «Перенести в аккаунт». Папка запоминается (`showDirectoryPicker`), при следующем заходе на ПК изменения досылаются. При 502/503 и обрыве сети повтор с паузой 1–30 с, надпись «Продолжим, когда появится связь». Причины обычными словами: «Файл защищён паролем», «Файл повреждён», «Файл слишком большой», «В файле нет текста».

- [ ] **Step 1:** Тесты: прогресс «2 из 3», «Не удалось прочитать: 1» с причиной; обрыв посередине и продолжение; **сервер отвечает 503 четыре раза, затем 200: ошибки на экране нет, книга принята один раз**; `LIBRARY_FULL` останавливает с «Место для книг закончилось»; недоступная папка не завершает обход; `Выбрать файлы` ничего не убирает с полок
- [ ] **Step 2:** `node --test tests/myLibraryUpload.test.js && node scripts/premium/my-library-upload-smoke.cjs` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** Обе команды и `node tests/knowledge-extract-browser.mjs` → PASS
- [ ] **Step 5:** Commit `feat(library): point at a folder once`

### Task 12: Кнопка заказа и возвращение из урока

**Files:** Create `public/js/knowledge/cloud/order.mjs`; Modify `reader.mjs`, `home.mjs`, `public/js/library-ui.js:7394` (сигнал чтения урока), `public/js/assistant-studio.js:480` (`knowledgeLink` принимает `endAnchor` у PDF при `library: true`); Test `tests/myLibraryOrder.test.js`, дополнить оба smoke

**Interfaces:** Consumes: `state` и маршруты Task 7. Produces: `orderButton({ sha, dot, state }) -> Element`.

Тексты точно по §5–6 спецификации: «Сделать учебной (заказ dot)», «Заказано, ждёт dot» · «Отменить», «dot готовит урок», «Открыть урок», «dot не смог: <причина>» · «Повторить», «dot заглянет около 16:45», «У dot уже 20 книг в очереди», «Здесь нет текста на иврите». Не владелец: «Сделать учебной» и «Заказано, ждёт помощника». Никаких окон. Состояние обновляется раз в 30 с, пока экран виден. Зал сообщает `progress` один раз, когда пройдена половина строк урока с `source_meta.knowledge.library`.

- [ ] **Step 1:** Тесты: каждое состояние показывает точный текст и действие; двойное нажатие даёт один запрос; между нажатием и «Заказано» нет диалога; готовый урок с ожидающей частью показывает «Открыть урок» и «Следующая часть: ждёт dot»; Зал отправляет сигнал один раз на половине; из урока ссылка открывает книгу на том же месте
- [ ] **Step 2:** `node --test tests/myLibraryOrder.test.js` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** Тест, `node scripts/premium/my-library-smoke.cjs`, `npm run smoke:reader-parity`, `node --test tests/assistantStudio*.test.js` → PASS
- [ ] **Step 5:** Commit `feat(library): order button`

### Task 13: Отправка из программы ПК

**Files:** Create `tools/knowledge-local/cloud_upload.py`; Modify `tools/knowledge-local/launch.py` (кнопка «Отправить книги в аккаунт»), `tools/knowledge-local/package.cjs:8`; Test `tests/library-cloud-upload.py`, `.github/workflows/smoke-check.yml`

**Interfaces:** Consumes: `scans*`, `connect` (Tasks 3–4), `connect(folder, readonly=True)` и `catalog_metadata(folder, db)` из `catalog_db.py`. Produces: `python cloud_upload.py --data <папка профиля> [--site URL] [--dry-run]`; `upload(folder, site, key, progress) -> Summary(books, pages, sent, skipped, failed)`.

**Решения:** только стандартная библиотека; индекс открыт `mode=ro`, соседняя программа продолжает работать. Берутся активные книги и страницы, для распознанных страниц текст Rivok. Ключ хранится через DPAPI в папке профиля. Четыре потока, повтор при 502/503 и обрыве. Книга, чьё содержание сменилось во время чтения, перечитывается. `--dry-run` печатает только счётчики. В журналах нет названий.

- [ ] **Step 1:** Тесты против сервера-заглушки: хеш равен JS-версии; обрыв и продолжение; **перезапуск сервера посреди отправки: итог полный, повторов нет**; русские описания дошли; распознанный текст предпочтён; индекс не изменился (хеш файла до и после); отозванный ключ предлагает подключиться заново; ключ на диске не читается как текст
- [ ] **Step 2:** `python -B tests/library-cloud-upload.py` → FAIL
- [ ] **Step 3:** Реализовать
- [ ] **Step 4:** Тест, `python -B tests/knowledge-launch-ui.py`, сборка пакета и `python -B tests/knowledge-portable.py .tmp/knowledge-local.zip` → PASS
- [ ] **Step 5:** Commit `feat(library): send the PC library to the account`

### Task 14: Репетиция на полной библиотеке, выпуск, приёмка

**Files:** Modify `scripts/ops/backup-linguistpro-online.sh:69` (`EXCLUDE_DEFAULT="backups library"`), `.github/workflows/smoke-check.yml` (новые тесты), `docs/planning/KNOWLEDGE_REMOTE_ACCESS.md` §1 (решение отменено, ссылка на спецификацию), `docs/architecture/AGENT_DOMAIN_GUIDE.md`, версии; Create `scripts/premium/library-rehearsal.cjs`

- [ ] **Step 1: Репетиция локально.** Отправить индекс владельца в хранилище в папке вне репозитория. Скрипт печатает только числа. Требуется: 6 503 книги, 553 401 страница, хеши текста совпали у всех, страницы без текста посчитаны отдельно; файл ≤1 ГБ; 30 запросов: p95 ≤700 мс, память потока ≤400 МБ при двух ядрах; первый экран поиска совпал с программой ПК на 30 запросах, каждое расхождение разобрано
- [ ] **Step 2: Полная проверка.** `npm test`, `npm run smoke:i18n`, оба новых smoke, все `knowledge-*` из `smoke-check.yml` → PASS. Затем проверка всей ветки свежим рецензентом и исправление найденного
- [ ] **Step 3: Перед выпуском.** `git fetch`, влить `origin/main`; диск сервера и `coolify-db` в порядке; ночная копия на сервере берёт исключение из нового значения (проверить, как её запускает cron)
- [ ] **Step 4: Выпуск.** Версия и `CACHE_VERSION` закоммичены до squash, один коммит в `main`, один push. Живая версия новая, миграция 153 применена, старые заказы на месте
- [ ] **Step 5: Библиотека владельца.** Подключить этот компьютер, отправить, сверить счётчики и хеши с индексом; проверить место на диске и размер ночной копии
- [ ] **Step 6: Живая приёмка.** WebKit 390 px на сайте: пределы из Global Constraints при выключенной отправке; второй аккаунт не видит ничего; владелец на айфоне при выключенной программе; один настоящий заказ, выполненный dot и открытый из книги. Не измеренное на айфоне владельца назвать неизмеренным
- [ ] **Step 7: Итог.** Обновить статус спецификации и плана, `docs` с `[skip cd]`; тестовые записи второго аккаунта удалить

**Откат:** прежний экран остаётся на `/knowledge-classic.html`, индекс ПК не меняется. Возврат предыдущего выпуска безопасен: миграция 153 только добавляет, но до отката открытые заказы `dot` отменяются, иначе старый код отдаст их личному помощнику.
