# Учебная книга: заказ всего файла и урок по страницам (выпуск 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Одно нажатие заказывает у dot учебный материал по всей книге; dot делает его часть за частью по страницам оригинала, а человек читает готовое сразу.

**Architecture:** Сервер режет книгу на порции не заранее, а когда dot просит следующую, поэтому заказ на 47 000 строк не создаёт сотен записей. dot получает строки порции, вырезанные страницы и картинки, а сдаёт выверенные строки со ссылкой на исходные. Готовая книга лежит на сервере, в `app.db`, как закрытый корпус одного человека; Зал и Студия берут список с сервера, часть загружается на устройство при открытии.

**Tech Stack:** Node 22, Express, sqlite3 (`app.db`), `qpdf` (вырезка), Poppler `pdftocairo` (картинки, уже есть), модули ES без сборки, `node:test`, Playwright (Chromium, WebKit).

**Spec:** [2026-12-31-library-originals-design.md](../specs/2026-12-31-library-originals-design.md), §8, §8а и пределы §2.

## Global Constraints

- По умолчанию заказывается весь файл. Страницы: одна открытая или промежуток, опция.
- Порция: до 8 000 знаков и не больше 12 страниц. dot сдаёт до 40 строк за раз.
- Работа идёт с первой страницы файла подряд. Сервер и сайт ничего не пропускают; пропускает только dot и только с причиной словами.
- Для исполнителя `assistant` (не владелец) всё остаётся как в 3.11.1155.
- Адреса страниц и файла работают только с ключом dot, для владельца заказа и пока заказ закреплён. Иначе 404 без подробностей.
- Исходные строки не меняются. Урок хранит выверенный текст отдельно и показывает исправления.
- Готовое хранится на сервере. На устройство: открытая часть и две следующие.
- Учебные книги отделены от «Моих текстов»: свой раздел в Студии, свой корпус в Зале. В облачную копию «Моих текстов» они не уходят.
- Прогноз срока только по измеренной скорости: от трёх сданных частей за семь дней.
- Название, текст книги и словарь не попадают в журналы и ночные отчёты.
- Новые строки интерфейса на ru, en, he без технических слов. Кнопки от 44 px. Проверка на 380 px, в темах, в иврите, в WebKit.
- Подпись кнопки остаётся «Сделать учебной (заказ dot)».
- Выпуск: версии сдвигаются до слияния, squash с собственным описанием, перед push на сервере свободно не меньше 8 ГБ.

## Review Focus

1. Порция, которую dot трижды сдал с ошибкой или отклонил: остальная книга идёт дальше, часть видна с причиной. → Task 2.
2. Книгу заменили на ПК новой редакцией посреди работы: готовые части остаются, остальное режется по новому тексту, взятая порция дорабатывается по своему. → Task 2.
3. Человек открыл часть 40, когда на устройстве есть 1–3: она приходит сразу и без дублей, а место чтения то же, что на другом устройстве. → Task 5.
4. dot объединил строки через границу своей сдачи по 40 или прислал часть второй раз: ничего не теряется и не удваивается. → Task 3.
5. Человек нажал «Остановить», затем «Продолжить», пока dot держит порцию: она не пропадает и не заказывается дважды. → Task 2.

---

### Task 1: Страницы для dot

**Files:** Create `mylibrary/pageCut.js`, `tests/libraryPageCut.test.js`. Modify `Dockerfile` (`+ qpdf`, в проверку `qpdf --version`), `mylibrary/pageImages.js`, `mylibrary/routes.js`, `mylibrary/dotRoutes.js`, `tests/libraryDotRoutes.test.js`.

**Interfaces**
- Consumes: `createPageImages(...).page(userId, sha, n, { signal })`, `originals.state/open` (выпуск 1).
- Produces: `pageImages.file(userId, sha) -> Promise<path>` (скачанный целиком PDF, та же защита от удаления, что у рисования); `cutPages({ file, from, to, run }) -> Promise<Buffer>` (`qpdf --empty --pages file from-to -- --object-streams=generate`, предел 20 с и 60 МБ, ошибка `PAGES_UNREADABLE`).
- Маршруты под `/api/news/editor/library-orders/:id`: `GET /pages.pdf` (страницы порции и по одной до и после), `GET /pages/:n.jpg` (любая страница этой книги), `GET /file` (только EPUB, DOCX, HTML, до 60 МБ).

- [ ] **Step 1: Падающие тесты.** `cutPages`: из PDF в 5 страниц `2–4` получается 3 страницы (пропуск, если `qpdf` не установлен); повреждённый файл даёт `PAGES_UNREADABLE`; предел времени убивает процесс. Маршруты: взятый заказ отдаёт все три вида; невзятый, просроченный, сданный и чужой отвечают 404; `/file` для PDF отвечает 404; хранилище молчит → 503 `BOX_OFFLINE`; ответы `Cache-Control: no-store`.
- [ ] **Step 2:** `node --test tests/libraryPageCut.test.js tests/libraryDotRoutes.test.js`. Expected: FAIL, модуля и маршрутов нет.
- [ ] **Step 3: Реализация.** Право проверяет одна функция `heldPages(ownerId, orderId)`: `status='TAKEN'`, `lease_until` в будущем, `user_id` совпадает; по ней берутся `sha` и границы порции. Вырезка идёт по одной за раз.
- [ ] **Step 4:** те же тесты. Expected: PASS. Затем тот же файл в контейнере `node:22-alpine` с настоящим `qpdf`. Expected: 0 skipped.
- [ ] **Step 5: Commit** `feat(library): dot sees the pages of the portion it holds`.

---

### Task 2: Заказ всей книги и очередь

**Files:** Create `migrations/155_library_book_lessons.sql`, `migrations/down/155_…`, `mylibrary/bookPlan.js`, `tests/libraryBookPlan.test.js`. Modify `mylibrary/portions.js`, `mylibrary/routes.js`, `tests/libraryPortions.test.js`.

**Interfaces**
- Миграция: `library_courses` + `scope TEXT NOT NULL DEFAULT 'follow' CHECK (scope IN ('follow','book','pages'))`, `rows_total INTEGER`, `chars_total INTEGER`, `terms_json TEXT`. `library_portions` + `scope TEXT NOT NULL DEFAULT 'follow'`, `skipped_json TEXT`, `rows INTEGER`, `fixed INTEGER`, `forced INTEGER NOT NULL DEFAULT 0`, `finished_at TEXT`, `place_row INTEGER`, `place_at TEXT`. Новая таблица `library_lessons(order_id PRIMARY KEY, user_id, sha, payload BLOB, payload_sha256, created_at)`; `payload`: gzip JSON материала. И `library_lesson_marks(order_id, user_id, row, kind CHECK (kind IN ('note','bookmark')), body, at, deleted, PRIMARY KEY (order_id, row, kind))`.
- Produces: `estimate(lib, book) -> { rows, chars, scans }` (тем же `lessonRows`, что и урок);
  `orderBook(user, sha)`, `orderPages(user, sha, from, to)`, `stop(user, sha)`, `resume(user, sha)`, `force(user, sha, ordinal)`;
  `nextFor(ownerId) -> order | null`: выбирает, режет и берёт порцию;
  `contents(userId, sha) -> { status, percent, parts: [{ ordinal, orderId, chapter, from, to, status, reason, progress, rows, fixed }], skipped: [{ from, to, reason, ordinal }], days }`.
- `POST /books/:sha/order` принимает `{ scope: 'book' }` (по умолчанию для владельца) или `{ scope: 'pages', from, to }` (страницы с 0, включительно). `GET /books/:sha/lessons` отдаёт `contents`. `POST /books/:sha/order/stop`, `/resume`, `/parts/:ordinal/retry`, `/parts/:ordinal/force`.

**Порядок выбора в `nextFor`:** своя незаконченная порция → заказы страниц по времени → первые две части каждой книги → книга, которую сейчас читают (до конца готового не больше двух частей) → остальные книги по времени заказа. Внутри книги строго по порядку, одна порция за раз; одновременно закреплено не больше трёх порций разных книг.

- [ ] **Step 1: Падающие тесты** (`libraryBookPlan.test.js`), имена задают поведение:
  - `вся книга: порции покрывают каждую страницу ровно один раз` (книга в 40 страниц, открыта на 20: первая порция начинается со страницы 1, дальше подряд);
  - `книга на 47 000 строк: одно нажатие создаёт не больше одной записи` (`assistant_orders` = 0 до запроса dot);
  - `ничего не пропущено`: титул, оглавление, список литературы, страница на английском и пустая распознанная страница входят в порции;
  - `срочное раньше длинного`: книга A на 100 порций, затем страницы книги B → `nextFor` отдаёт B; затем первые две части книги C; затем A;
  - `неудачная часть не останавливает книгу`: после `FAILED` и `DECLINED` `nextFor` отдаёт следующую; `retry` возвращает именно эту;
  - `остановить и продолжить`: взятая порция доделывается, новых нет; после `resume` границы продолжаются без повтора и пропуска;
  - `новая редакция книги`: готовое остаётся, следующая порция режется по новому `text_sha`;
  - `страницы: промежуток длиннее порции делится, соседние страницы не берутся`;
  - `нераспознанные страницы входят в порцию, не больше 12 страниц`; книга целиком из картинок заказывается;
  - `прогноз`: 2 сданные части → `days` нет; 3 части за 7 дней → остаток знаков, делённый на темп;
  - `прежний заказ (follow) и помощник работают как раньше`: существующий `libraryPortions.test.js` без правок ожиданий для `assistant`.
- [ ] **Step 2:** `node --test tests/libraryBookPlan.test.js`. Expected: FAIL, модуля нет.
- [ ] **Step 3: Реализация.** Резка: существующий `cut()` получает `{ scans: true, maxPages: 12, until }`; для `assistant` вызывается без них. Для книги и страниц `cut()` не ищет первую ивритскую страницу и не требует иврита (`NO_HEBREW` остаётся только у `assistant`). Каждая исходная строка порции: `{ line, page, text }`, у нераспознанной страницы одна запись с `text: null`. Все шаги книги идут через имеющийся `alone(user+sha)`, выбор между книгами через `alone(user+':queue')`.
- [ ] **Step 4:** `node --test tests/libraryBookPlan.test.js tests/libraryPortions.test.js tests/libraryRoutes.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(library): one press orders the whole book; pages are an option`.

---

### Task 3: Два слоя строки и проверка сервера

**Files:** Create `mylibrary/lessonCheck.js`, `tests/libraryLessonCheck.test.js`. Modify `assistant/orderWork.js` (экспорт `tableRow`, `glossRow` без изменения поведения).

**Interfaces**
- Строка от dot: `{ src: [номера исходных строк], page, kind: 'heading'|'text'|'note'|'caption', he_plain, he_niqqud, translit, translit_ru, ru, glosses, mwe, fixed?: 'что исправлено', unread?: true, lang? }`. При `lang`, отличном от `he`, в `he_plain` стоит исходная строка, обязательны только она и `ru`.
- Сдача: `{ src_from, src_to, rows, skipped: [{ src: […], reason }] }`, `reason`: причина словами по-русски, от 5 до 200 знаков.
- Produces: `checkPart(source, part) -> { ok, rows, skipped } | { error, detail }`; `assemble(source, parts) -> { rows, skipped, missing, layers }`, где `layers[i] = { src, page, kind, was, fixed }`.

**Правила:** строка `src` лежит в `src_from…src_to`; каждая исходная строка либо в `src` хотя бы одной строки, либо в `skipped`, но не там и там (`SOURCE_LOST`, `SOURCE_TWICE`). Для группы строк, связанных общими `src`, сравниваются еврейские буквы без учёта порядка: если пропало или прибавилось больше 15 %, нужна пометка `fixed` (`TEXT_CHANGED`). Так перевёрнутая строка проходит без лишних вопросов, а сокращение нет. Нераспознанная страница: хотя бы одна строка с этой `page` или пропуск с причиной. Огласовка и слой слов проверяются действующими функциями по `he_plain`.

- [ ] **Step 1: Падающие тесты:** объединение двух строк; деление одной на три; перевёрнутое имя `ןהכ` → `כהן` без `fixed` проходит; потерянная половина строки без `fixed` → `TEXT_CHANGED` с номером, с `fixed` проходит; потерянная строка → `SOURCE_LOST` с номером; колонтитул в `skipped` с причиной, без причины `REASON_REQUIRED`; строка на английском с `lang: 'en'` без огласовки проходит, ивритская без огласовки нет; страница-картинка; вторая сдача того же промежутка заменяет первую; объединение через границу 40 строк отклоняется с `PART_BORDER` и допустимыми границами; `was` хранит исходный текст группы.
- [ ] **Step 2:** `node --test tests/libraryLessonCheck.test.js`. Expected: FAIL.
- [ ] **Step 3: Реализация** чистыми функциями без базы.
- [ ] **Step 4:** тот же тест и `node --test tests/assistantOrderWork*.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(library): a lesson keeps what the file said and what the page shows`.

---

### Task 4: Работа dot: взять, сдать, завершить, словарь книги

**Files:** Create `mylibrary/bookWork.js`, `tests/libraryBookWork.test.js`. Modify `mylibrary/dotRoutes.js`, `mylibrary/dotInstruction.md`, `news/harvest/dotTask.md` (Часть 0а), `tests/newsDotTask.test.js`.

**Interfaces**
- `POST /api/news/editor/library-orders/next` → `{ order | null, instruction }`; `order`: `order_id, title, author, about, chapter, pages: { from, to, pdf, images: [url] } | file, lines: [{ i, page, text }], terms: [{ he, ru, kind }], before: [последние 5 строк предыдущей части: he, ru], lease_until, missing_ranges, forced, left: { parts, percent }`.
- `POST /:id/parts` (Task 3), `POST /:id/finish` с `{ terms: [{ he, ru, kind: 'name'|'term' }], review: { fixed: [номера строк], note } }`, `POST /:id/fail` как сейчас.
- `finish` пишет материал в `library_lessons` (в `learner_artifacts` он не попадает), `rows`, `fixed`, `skipped_json` в порцию, переводит заказ в `READY` одной транзакцией. Порция, пропущенная целиком, становится `READY` без материала.
- Прежние заказы, взятые до выпуска, доделываются через `orderWork` по старым правилам: их отличает отсутствие `library_portions.scope <> 'follow'`.

- [ ] **Step 1: Падающие тесты:** полный путь `next → parts → finish`, материал в `library_lessons`, в `learner_artifacts` его нет; `finish` с дырой → `SOURCE_LOST` и диапазоны; без `review` → `REVIEW_REQUIRED`; у порции с `forced` пропуск отклоняется; словарь: первое написание остаётся, ответ называет `terms_kept`, следующая порция получает его, не больше 300 записей; истёкшая аренда → порция снова в очереди, сданное сохранено; сбой между записью материала и статусом не оставляет половины; старый взятый заказ доделывается по-старому; в журнале нет текста.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Реализация и инструкция.** В `dotInstruction.md`: сначала посмотри картинку, потом текст; когда верить картинке; виды строк; делай всё подряд, включая оглавление, сноски, список литературы и другие языки; пропуск только с твоей причиной словами, её увидит владелец; при `forced` владелец уже видел причину и просит сделать, пропускать нельзя; строки не длиннее 350 знаков; единство имён по `terms`; второй проход перед `finish` (перевод, огласовка, транслитерация, сочетания) и честный список исправленного. В «Части 0а»: после обязанностей по новостям бери `/library-orders/next` одну за другой, пока ответ не `null` или пока не пора готовить следующий выпуск.
- [ ] **Step 4:** `node --test tests/libraryBookWork.test.js tests/libraryDotRoutes.test.js tests/newsDotTask*.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(library): dot goes through a book part by part with its own dictionary`.

---

### Task 5: Учебные книги на сервере

**Files:** Create `mylibrary/studyBooks.js`, `tests/libraryStudyBooks.test.js`, `public/js/study-books.js`, `tests/studyBooks.test.js`. Modify `mylibrary/routes.js`, `public/db/local-db.js`, `public/sw.js`.

**Interfaces**
- Сервер, только сессия владельца данных:
  `GET /api/me/library/study → { books: [{ sha, title, author, cover, parts: { ready }, percent, rows, reading: { orderId, ordinal, row }, updatedAt }] }`;
  `GET /study/:sha → contents` (Task 2);
  `GET /study/parts/:orderId → bundle` (тот же вид, что у закрытых корпусов: `{ library: { texts: [text] } }`), `ETag` по `payload_sha256`;
  `PUT /study/parts/:orderId/place { row, rows, at }`: позднее побеждает раннее;
  `GET /study/parts/:orderId/marks` и `PUT` с `{ marks: [{ row, kind, body, at, deleted }] }`: заметки к строкам и закладки, по каждой строке позднее побеждает раннее, до 1 000 за раз.
- Устройство, один модуль на все страницы, `StudyBooks`: `list()`, `contents(sha)`, `ensurePart(orderId, { db, fetch }) → { localId }`, `ahead(sha, ordinal)` (две следующие, тихо), `place(orderId, row, rows)`, `marks(orderId)`: при открытии и после правки, без сети ждёт следующего раза.
- `text_key` части: `studybook:<orderId>`. Признак в `source_meta.study_book = { sha256, order_id, ordinal }`. Его, как `corpus` и `group_corpus`, учитывают все места `public/db/local-db.js`, где свои тексты отделяются от корпусов: `_PERSONAL_TEXT_PREDICATE`, выборка каталога «Моих материалов», `_sourceClassSql` (класс `book`), `listOwnTextsForSyncUnlocked`, `queueArtifactDeleteForText`. Перед правкой `git grep group_corpus -- public` даёт полный список. Материал несёт также `source_meta.knowledge` + `{ part, chapter, scope }` и `source_meta.layers` (Task 3).

- [ ] **Step 1: Падающие тесты.** Сервер: чужой аккаунт получает пустой список и 404 на часть; список книг не читает `payload`; место позднее не затирается ранним; удаление библиотеки спрашивает и стирает и учебные книги, удаление одной книги с полки их оставляет; экспорт и удаление аккаунта видят `library_lessons`. Устройство: открытие части 40 загружает её одну и 41–42; повторное открытие без сети; те же части не попадают в `listOwnTextsForSync` и в «Мои тексты»; отметки слов общие с остальными материалами; заметка и закладка с первого устройства видны на втором, удалённая не возвращается, сделанная без сети доезжает; очистка устройства их не теряет.
- [ ] **Step 2:** `node --test tests/libraryStudyBooks.test.js tests/studyBooks.test.js`. Expected: FAIL.
- [ ] **Step 3:** Реализация по образцу `openGroupCorpusWork` (`public/js/library-ui.js`): `importBundle(…, { mode: 'skip' })`. Первый готовый урок (заказ до выпуска) остаётся в «Моих текстах» как есть.
- [ ] **Step 4:** Expected: PASS вместе с `tests/libraryRoutes.test.js`.
- [ ] **Step 5: Commit** `feat(library): study books live on the server`.

---

### Task 6: Экран книги

**Files:** Create `public/js/knowledge/cloud/course.mjs`. Modify `order.mjs`, `reader.mjs`, `home.mjs`, `strings.mjs`, `app.mjs`, `public/css/my-library.css`, `public/sw.js`, `scripts/premium/my-library-fixture.cjs`, `scripts/premium/my-library-smoke.cjs`.

**Interfaces**
- Адрес `#c/<sha>`: содержание учебной книги по рисунку §8а. `courseView(sha)`.
- Под кнопкой заказа: объём («1 344 строки») и ссылка «Только страницы…» → окно с двумя полями, по умолчанию открытая страница, рядом число строк.
- Раздел «Учебные книги» на странице «Моя библиотека» (вместо «Учебные»): одна карточка на книгу, «Готово 5 частей · 31 %», продолжение с места чтения.
- У книги `scope: follow` с готовым уроком: кнопка «Сделать всю книгу».

- [ ] **Step 1: Падающие шаги проверки** (`course`, `pages`): одно нажатие → «Заказана вся книга»; вторая часть готова → содержание показывает её без перезагрузки; пропуск dot с его причиной и «Всё равно сделать»; неудачная часть с причиной и «Повторить»; «Остановить» и «Продолжить»; страницы 3–4; содержание из 384 частей прокручивается, строк в DOM не больше 80; 380 px, иврит, тёмная тема, WebKit.
- [ ] **Step 2:** `LP_LIBRARY_ONLY=course,pages node scripts/premium/my-library-smoke.cjs`. Expected: FAIL.
- [ ] **Step 3:** Реализация. **Step 4:** Expected: PASS, затем вся проверка целиком и `node --test tests/myLibraryPage.test.js`.
- [ ] **Step 5: Commit** `feat(library): the study book — contents, progress, pages as an option`.

---

### Task 7: Корпус в Зале и раздел в Студии

**Files:** Modify `public/js/corpus-registry.js`, `public/js/library-ui.js`, `public/library.html`, `public/index.html` (панель «Мои материалы»), `public/js/assistant-studio.js`, `public/i18n/locales/{ru,en,he}.js`, стили Зала и Студии. Create `scripts/premium/study-books-smoke.cjs`.

**Interfaces**
- Зал: корпус `studybooks` «Мои учебные книги» в «Все библиотеки», виден вошедшему, когда заказана хотя бы одна книга. Уровни: книги → части по порядку → чтение. Адреса `#room=studybooks`, `library.html?study=<orderId>`.
- Студия: в «Моих материалах» переключатель «Мои тексты | Учебные книги». Раздел показывает книги с сервера, книга раскрывается в части; часть открывается в Студии как обычный материал. Нижняя панель и поиск раздела действуют внутри раздела.
- Чтение: в шапке «Книга тоски · часть 3», «Содержание», «Следующая часть».
- У строки с `fixed` или отличием от `was` тихая отметка: «Было в файле», «Что исправлено», страница книги картинкой (`/books/:sha/image/:n`) и «Открыть в книге». `kind: heading` и `note` видны как заголовок и сноска, без новой колонки.

- [ ] **Step 1: Падающие шаги `study-books-smoke`:** корпус в Зале виден владельцу и не виден гостю и второму аккаунту; 12 частей идут по порядку и не попали в «Мои тексты»; место, оставленное на первом устройстве, открывается на втором; «Следующая часть» работает и у части, которой на устройстве не было; раздел в Студии открывает ту же часть; отметка только у исправленной строки, без сети вместо картинки «Нужен интернет»; список из 300 книг и книга из 384 частей не строят больше 80 строк сразу; 380 px, иврит, тёмная тема, WebKit.
- [ ] **Step 2:** `node scripts/premium/study-books-smoke.cjs`. Expected: FAIL.
- [ ] **Step 3:** Реализация. Отметки рисуются с видимыми строками таблицы, без прохода по всей книге.
- [ ] **Step 4:** Expected: PASS; `npm run smoke:reader-parity`, `npm run smoke:i18n`; таблица в 1 000 строк не медленнее 3.11.1155 больше чем на 5 %.
- [ ] **Step 5: Commit** `feat(room, studio): my study books — a corpus in the Room, a section in the Studio`.

---

### Task 8: Выпуск, первая книга, приёмка

- [ ] **Step 1: Проверка.** `npm test`, `smoke:i18n`, обе проверки библиотеки и `study-books-smoke` в двух браузерах, `smoke:sw-update`, `smoke:reader-parity`. Свежая проверка всей ветки одним рецензентом, исправление найденного.
- [ ] **Step 2: Выпуск** одним push, миграция 155 применена, `qpdf` в образе, рост образа меньше 15 МБ.
- [ ] **Step 3: Пробная часть.** Владелец заказывает одну страницу той же книги, что и первый урок. Expected: имя автора и «женщина» верны, сноска и колонтитул не в диалоге, исправления видны.
- [ ] **Step 4: Первая целая книга** средней длины (около 500 строк) по выбору владельца. Замеряются: строк в минуту, частей за один заход dot, доля отклонённых сдач, доля строк с `fixed`, одинаковость имён между частями. По замеру уточняются порция, предел 15 % и таблица времени §8а.
- [ ] **Step 5: Большая книга** (от 3 000 строк) ставится в очередь, рядом заказываются страницы другой книги. Expected: страницы сделаны раньше остатка большой книги.
- [ ] **Step 6: Итог.** Числа в спецификацию, журнал наблюдений, память; следующий план: выпуск 3, «Исправить урок».

**Откат:** прежний образ. Миграция 155 только добавляет столбцы и таблицу; готовые учебные книги остаются на сервере и появятся снова после возврата выпуска.
