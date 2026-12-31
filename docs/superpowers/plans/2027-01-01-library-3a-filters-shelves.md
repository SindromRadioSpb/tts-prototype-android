# Выпуск 3А «Найти и сохранить» Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сузить библиотеку фильтрами на полках и в поиске, ставить ★ и теги одной книге или всем найденным, сохранять любой набор своей полкой.

**Architecture:** Каталог человека уже держится в памяти сервера; фильтр и числа рядом со значениями считаются по нему без новых индексов. Поиск получает готовый набор номеров книг и сводит найденное по книгам. Метки и полки лежат в основной базе с ключом «человек + книга». На экране одна страница списка заменяет страницы полки и поиска.

**Tech Stack:** Node 22, Express, sqlite3 (FTS5), браузерные ES-модули без сборки, node:test, Playwright (Chromium, WebKit).

**Spec:** `docs/superpowers/specs/2027-01-01-library-filters-shelves-finds-design.md` (§5, §6, §7, §10, §12)

## Global Constraints

- Состояния «прочитано» нет нигде: только «не открывал» и «открывал».
- Внутри группы значения складываются, между группами сужают; теги сужают и между собой.
- Рядом со значением число книг при остальных фильтрах; значений с нулём не видно, выбранное видно всегда; группа с одним значением не показывается.
- Книга без года или автора при сортировке всегда в конце.
- Тег до 40 знаков, не больше 30 на книгу; 300 разных тегов и 200 полок на человека; отмена 10 секунд.
- Фильтр без слов до 0,3 с, первая строка поиска с фильтром до 1 с на 6581 книге; главный экран с десятью полками не дольше нынешнего больше чем на 0,1 с.
- Слова поиска, теги и имена полок идут только в теле запроса и никогда в адрес запроса, журнал или сообщение об ошибке.
- Строки интерфейса на ru/en/he; версии файлов меняются вместе; окончания строк файлов сохраняются.
- Замер 2027-01-01 на живой библиотеке: отбор `(rowid>>16) IN (…)` прибавляет к поиску 10–100 мс; слово на 334 тысячи страниц с узким фильтром 1,7 с с `ORDER BY rank` и 79 мс с `ORDER BY rowid`.

## Review Focus

1. Тег переименован или удалён, а он выбран в открытом адресе или в своей полке: полка следует за новым именем; удалённый виден пометкой с крестиком, экран не ломается. (Задачи 3, 4, 5)
2. У человека нет тем, годов или dot: этих групп нет, фильтр остаётся полезным. (Задачи 1, 5)
3. Пока список меняется под рукой (другое устройство сняло тег, пришли новые книги), «Показать ещё» не повторяет и не теряет строки молча. (Задачи 2, 5)
4. «Отметить все» нажато дважды или связь пропала посередине: лишнего не поставлено, отмена возвращает прежнее. (Задачи 3, 6)
5. Тег с `/`, `&`, `#`, эмодзи или на иврите проходит адрес, список и полку без искажений. (Задачи 3, 5)

---

### Task 1: Каталог, фильтр и числа

**Files:** Create `mylibrary/catalog.js`, `mylibrary/filter.js`; Modify `mylibrary/reading.js`, `mylibrary/shelves.js`, `mylibrary/routes.js`; Test `tests/libraryFilter.test.js`, `tests/libraryReading.test.js`

**Interfaces — Produces:**
- `createCatalog({ db, store }).load(userId)` → `{ lib, version, books, byShelf, bySha }`; книга: прежние поля и `id, section, yearN (число|null), size ('s'|'m'|'l'|'x'), scans (число)`. `size`: страниц PDF или экранных страниц ≤20, ≤60, ≤200, больше.
- `yearOf(text)` → первое `(1[5-9]|20)\d\d` числом или `null`.
- `cleanFilter(raw)` → `{ tags, section, shelf, size, read, study: string[]; from, to: number|null; author: string; text: boolean }`; незнакомые ключи и негодные значения отброшены, массивы до 40 значений.
- `isEmpty(filter)`, `choose(books, filter, ctx)` → книги, `facets(books, filter, ctx)` → `{ tags, section, shelf, size, read, study: [{ value, n }], years: { min, max, recent3, recent10 }, text: number }`. `ctx = { tagsOf(sha): Set, opened: Set, studyOf(sha): Set<'ordered'|'parts'|'whole'>, year: number }`.
- `sortBooks(books, sort, ctx)`; `sort`: `title, author, new, old, added, opened, short`.
- `sectionTitle(id)` в `shelves.js`: 13 тем на трёх языках, незнакомая показывается как есть.
- `POST /books/list { filter, sort, offset, facets }` → `{ total, books: card[], facets? }`, по 60; `POST /authors { text, filter }` → `{ authors: [{ name, n }] }`, до 12, по началу любого слова имени, строка с несколькими авторами разделяется по `;` и `,`.

- [ ] **Step 1: Failing tests** `tests/libraryFilter.test.js`: 
  - «перебор фильтров совпадает с простым отбором»: 6581 придуманная книга, 300 случайных фильтров с фиксированным зерном; `choose` равен наивному `filter` с условиями, записанными в тесте отдельно; для каждого значения `facets` число равно длине `choose` с этим значением вместо выбранных в группе (для тегов вместе с выбранными); 300 фильтров с числами быстрее 30 с, один не дольше 150 мс.
  - «год»: `2008→2008`, `2013–2014→2013`, `не ранее 2009→2009`, `б. г.→null`, `''→null`.
  - «без года и автора в конце» для `new`, `old`, `author`.
  - «негодное не ломает»: `cleanFilter(null)`, `{ section: 'x' }`, `{ from: '1e9', tags: [1, {}, 'я'] }`.
  - «авторы»: книга `דוד לוי; שרה כהן` находится по `כהן` и по `דוד לוי`; подсказка `דוד` даёт одно имя с числом.
  - В `libraryReading`: `POST /books/list` с темой и годом; чужой человек получает пустой список; гость 401.
- [ ] **Step 2:** `node --test tests/libraryFilter.test.js tests/libraryReading.test.js` → FAIL «Cannot find module '../mylibrary/filter'».
- [ ] **Step 3:** Реализовать. Каталог переносится из `reading.js` без изменения поведения `home`, `shelf`. Учебные состояния: курс есть → `ordered`; `ready>0` → `parts`; `status==='done'` → `whole`; берутся из `plan.books(user)`, для не-владельца пусто.
- [ ] **Step 4:** те же тесты → PASS. **Step 5:** commit `feat(library): filter the catalogue and count every choice`.

### Task 2: Поиск по книгам с фильтром

**Files:** Modify `mylibrary/searchWorker.mjs`, `mylibrary/search.js`, `mylibrary/routes.js`; Test `tests/librarySearch.test.js`

**Interfaces — Consumes:** `cleanFilter`, `choose`, `createCatalog`. **Produces:**
- `POST /search { q, lang, filter, sort: 'match'|'new'|'old', offset, limit, more }` → `{ books, places, exact, hits: [{ card…, n, snippet, mark, start, end, field: 'title'|'author'|'text'|'about', places }] }`: одна строка на книгу; `books` число книг, `places` число страниц с найденным. Продолжение (`more`) добавляет `better, done`.
- `POST /search/book { q, lang, sha, offset }` → `{ places, hits }`: все места книги по порядку страниц, по 25.
- `search.found(userId, { q, lang, only })` → `sha[]`: досматривает вопрос до конца и отдаёт все книги (для «отметить все»).

- [ ] **Step 1: Failing tests** (прежние проверки поправить на строки-книги; ни одну не удалять):
  - «одна строка на книгу»: журнал с 60 страницами и книга с одной дают 2 строки, `places` 61, у журнала `places` 60 и лучшая страница.
  - «фильтр равен выброшенному лишнему»: на 40 книгах с 25 словами строки поиска с фильтром равны строкам без фильтра, из которых убраны чужие книги, до конца списка.
  - «редкая книга не теряется»: 6000 страниц частого слова, фильтр на одну книгу → она найдена, `exact: true`.
  - «описание»: русское слово только в описании → `field 'about'`, кусок описания с пометкой места; книга с тем же словом в названии стоит выше.
  - «сначала новые»: порядок по году, без года в конце, «ещё» без повторов.
  - «все места книги»: 60 мест по 25, по порядку страниц, без повторов.
  - «набор книг изменился между страницами»: ответ `SEARCH_SUPERSEDED` на `offset>0`, список начинается заново.
- [ ] **Step 2:** `node --test tests/librarySearch.test.js` → FAIL на новых.
- [ ] **Step 3:** Реализовать. Вопрос определяется `lang|sort|q|sha256(ids)`. С набором сначала `ORDER BY rowid LIMIT 4001`; если страниц не больше 4000, они просматриваются все, иначе `ORDER BY rank LIMIT 4000`. На книгу хранится лучшая страница и число мест, поэтому отсечения `KEEP` больше нет. Описания читаются в тот же список, что названия, своим указателем слов; вклад в порядок `1.3/(12+k)+0.010`.
- [ ] **Step 4:** тесты → PASS. **Step 5:** commit `feat(library): search answers with books, inside any filter`.

### Task 3: ★ и теги

**Files:** Create `migrations/156_library_order.sql`, `mylibrary/marks.js`; Modify `mylibrary/routes.js`, `mylibrary/uploads.js`, `mylibrary/store.js`; Test `tests/libraryMarks.test.js`, `tests/libraryUploads.test.js`

**Interfaces — Produces:** таблицы `library_tags(user_id, tag, label, created_at)`, `library_marks(user_id, sha, tag, act, at)`, `library_marks_removed(user_id, act, sha, tag, at)`, `library_own_shelves` (Task 4). `tagKey(label)`: NFKC, пробелы сжаты, нижний регистр, `ё` как `е`; ★ хранится тегом `★`.
- `createMarks({ db, now })`: `of(user)` → `Map<sha, Set<tag>>`; `labels(user)` → `Map<tag, label>`; `set(user, sha, label, on)`; `setAll(user, shas, label, on)` → `{ act, changed }`; `undo(user, act)` → `{ changed }`; `rename(user, tag, label)`; `drop(user, tag)`; `replace(user, pairs, gone: Set)`.
- Адреса: `GET /tags` → `{ tags: [{ tag, label, n }] }`; `PUT /books/:sha/tags { label, on }` → `{ tags }`; `POST /marks/all { q, lang, filter, label, on }` → `{ act, changed }`; `POST /marks/undo { act }`; `POST /tags/rename { tag, label }`; `POST /tags/remove { tag }`. Карточки книг получают `tags: string[]` (подписи), `star: boolean`.
- Ошибки `TAG_INVALID` 400, `TAGS_FULL` 409.

- [ ] **Step 1: Failing tests:** «Курсовая», « курсовая » и «КУРСОВАЯ» один тег с первой подписью; 31-й тег книги и 301-й у человека → `TAGS_FULL`, прежние целы; отмена после массовой метки оставляет поставленное раньше и поставленное позже руками; отмена массового снятия возвращает снятое; повтор отмены ничего не меняет; два одновременных «отметить все» ставят по одному разу; переименование в уже существующий тег объединяет; чужой `act` не действует; тег `a/b&c#💧` и ивритский проходят туда и обратно; замена файла на том же месте переносит метки, прежний файл в другой папке их сохраняет, обмен двух файлов местами не путает метки, пустой взгляд отключённого диска ничего не меняет; удаление аккаунта стирает всё.
- [ ] **Step 2:** `node --test tests/libraryMarks.test.js tests/libraryUploads.test.js` → FAIL.
- [ ] **Step 3:** Реализовать. Метка рукой пишет `act=NULL` поверх, поэтому отмена её не трогает. Замены копятся в таблице `replaced(old, new)` файла библиотеки той же записью, что и список файлов, и применяются после завершения просмотра: прежнего файла больше нет → метки переходят, есть → копируются. Старые записи `library_marks_removed` старше суток убираются при следующем массовом действии.
- [ ] **Step 4:** PASS. **Step 5:** commit `feat(library): stars and tags, for one book or all found, with undo`.

### Task 4: Свои полки

**Files:** Create `mylibrary/ownShelves.js`; Modify `mylibrary/reading.js`, `mylibrary/routes.js`, `mylibrary/marks.js`; Test `tests/libraryOwnShelves.test.js`

**Interfaces — Produces:** `library_own_shelves(user_id, id, name, query_json, position, seen_at, created_at)`; `query = { q, filter, sort }`.
- `POST /own-shelves { id?, name, query }`, `PUT /own-shelves/:id { name?, query?, move?: -1|1 }`, `DELETE /own-shelves/:id`, `POST /own-shelves/:id/seen`. Каждый отвечает `{ own }` новым списком.
- `/home` получает `own: [{ id, name, query, count, fresh, books: card[12] } | { id, name, query, words: true }]`; `id: 'star'` с пустым именем первым, когда есть ★ у книги библиотеки.
- Ошибки `SHELF_INVALID` 400 (пустое условие, имя длиннее 80), `SHELVES_FULL` 409.

- [ ] **Step 1: Failing tests:** полка с условием сама получает новую книгу, `fresh` 1, после `seen` 0; полка со словами не запускает поиск (подсчёт вызовов) и не имеет числа; переименование тега меняет условие полки, удаление оставляет полку с нулём; перестановка на краях ничего не ломает; удалённая полка возвращается с тем же `id` и местом; 201-я → `SHELVES_FULL`; `/home` с десятью полками на 6581 книге дольше прежнего не больше чем на 100 мс; `304` работает, пока ничего не менялось.
- [ ] **Step 2:** `node --test tests/libraryOwnShelves.test.js` → FAIL. **Step 3:** Реализовать. **Step 4:** PASS вместе с `libraryReading`, `libraryRoutes`. **Step 5:** commit `feat(library): own shelves keep a condition, not a list`.

### Task 5: Один список с фильтром на экране

**Files:** Create `public/js/knowledge/cloud/filter.mjs`, `public/js/knowledge/cloud/list.mjs`; Delete `public/js/knowledge/cloud/search.mjs`; Modify `app.mjs`, `home.mjs`, `strings.mjs`, `dom.mjs`, `public/css/my-library.css`; Test `tests/myLibraryPage.test.js`

**Interfaces — Produces:**
- `toHash({ q, filter, sort, own })` ↔ `fromHash(hash)`; адрес `#f/<параметры>`; прежние `#s/<полка>` и `#q/<слова>` читаются как тот же набор. Набор по умолчанию не пишется.
- `listView(state)` с `update(state)`: строка поиска, кнопка «Фильтр · N», порядок, пометки выбранного с крестиком и «Сбросить», число, строки, «Показать ещё».
- `filterPanel({ state, facets, change })`: на узком экране `dialog` снизу с кнопкой «Показать книги: N», с 900 точек колонка сбоку.

- [ ] **Step 1: Failing tests** в `myLibraryPage`: `fromHash(toHash(x))` равно `x` для тега `a/b&c#💧`, иврита, автора с кавычками; `#s/history` и `#q/мир` дают прежний смысл; битый адрес даёт пустой набор; каждая строка на трёх языках, слова «прочитано» в фильтре нет.
- [ ] **Step 2:** FAIL. **Step 3:** Реализовать: перемена фильтра меняет адрес, открытый список обновляется на месте, панель и фокус не прыгают; ответ на прежний вопрос отбрасывается; строка книги в поиске раскрывает остальные места на месте («Ещё 12 мест в этой книге»); «из описания» видна словами; `SEARCH_SUPERSEDED` при «Показать ещё» начинает список заново с сообщением «Список обновился».
- [ ] **Step 4:** PASS; снимки 380 и 1280, три языка, светлая и тёмная, просмотреть глазами. **Step 5:** commit `feat(library): one list with a filter instead of a shelf page and a search page`.

### Task 6: Метки и свои полки на экране

**Files:** Create `public/js/knowledge/cloud/tags.mjs`, `public/js/knowledge/cloud/own.mjs`; Modify `home.mjs`, `list.mjs`, `reader.mjs`, `course.mjs`, `app.mjs`, `strings.mjs`, `public/css/my-library.css`, `scripts/premium/my-library-smoke.cjs`, `scripts/premium/my-library-fixture.cjs`

**Interfaces — Consumes:** Tasks 3–5. **Produces:** `starButton(book)`, `tagsDialog(book)`, `allDialog(state, total)`, `saveShelf(state)`, событие `lib-toast` с `{ text, action: { label, run }, ms }`.

- [ ] **Step 1: Failing smoke** (оба браузера, 380 и 1280, ru и he): выбрать тему и годы → число и адрес; «Назад» возвращает прежний набор; ★ у строки видна в открытой книге и после обновления; тег всем найденным, отмена, повтор; «Отметить все» в поиске ждёт конца досмотра; сохранить полку → она на главном экране после «Вы читаете»; поменять порядок, имя, условие; удалить и вернуть; вторая вкладка другого человека ничего не видит; всё с клавиатуры, касания не меньше 44 точек, без поперечной прокрутки.
- [ ] **Step 2:** `node scripts/premium/my-library-smoke.cjs chromium` → FAIL. **Step 3:** Реализовать. Без сети кнопки меток говорят «Нужен интернет» и ничего не меняют.
- [ ] **Step 4:** смок PASS в Chromium и WebKit; `npm run smoke:i18n` PASS. **Step 5:** commit `feat(library): stars, tags and own shelves on the screen`.

### Task 7: Выпуск 3.11.1157

- [ ] Полный `npm test`, смоки: my-library, study-books, upload, i18n, sw-update, reader-parity. Проверка всей разницы отдельным проходом, исправления одним разом с падающим тестом.
- [ ] Версии: `package.json`, `?v=`, `sw.js`, список целостности; строки уходят в справочник `docs/architecture/AGENT_DOMAIN_GUIDE.md`, если описание поиска там есть.
- [ ] Место на сервере не меньше 8 ГБ, coolify-db healthy; один PR, один пуш; миграция 156 применена; журнал без ошибок.
- [ ] Замеры на живом сервере по §10: 5 фильтров без слов, 5 слов на 3 ширины фильтра, главный экран до и после. Итог в §3 проекта.
