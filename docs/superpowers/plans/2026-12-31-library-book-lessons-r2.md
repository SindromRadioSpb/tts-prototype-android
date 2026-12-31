# Учебная книга: заказ всего файла и урок по страницам (выпуск 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Одно нажатие заказывает у dot учебный материал по всей книге; dot делает его часть за частью по страницам оригинала, а человек читает готовое сразу.

**Architecture:** Сервер режет книгу на порции не заранее, а когда dot просит следующую, поэтому заказ на 47 000 строк не создаёт сотен записей. dot получает строки порции, вырезанные страницы и картинки, а сдаёт выверенные строки со ссылкой на исходные. Готовые части лежат сжатыми в `app.db` и попадают на устройства по мере чтения.

**Tech Stack:** Node 22, Express, sqlite3 (`app.db`), `qpdf` (вырезка), Poppler `pdftocairo` (картинки, уже есть), модули ES без сборки, `node:test`, Playwright (Chromium, WebKit).

**Spec:** [2026-12-31-library-originals-design.md](../specs/2026-12-31-library-originals-design.md), §8, §8а и пределы §2.

## Global Constraints

- По умолчанию заказывается весь файл. Страницы: одна открытая или промежуток, опция.
- Порция: до 8 000 знаков и не больше 12 страниц. dot сдаёт до 40 строк за раз.
- Для исполнителя `assistant` (не владелец) всё остаётся как в 3.11.1155.
- Адреса страниц и файла работают только с ключом dot, для владельца заказа и пока заказ закреплён. Иначе 404 без подробностей.
- Исходные строки не меняются. Урок хранит выверенный текст отдельно и показывает исправления.
- На устройство: открытая часть и две следующие.
- Прогноз срока только по измеренной скорости: от трёх сданных частей за семь дней.
- Название, текст книги и словарь не попадают в журналы и ночные отчёты.
- Новые строки интерфейса на ru, en, he без технических слов. Кнопки от 44 px. Проверка на 380 px, в темах, в иврите, в WebKit.
- Подпись кнопки остаётся «Сделать учебной (заказ dot)».
- Выпуск: версии сдвигаются до слияния, squash с собственным описанием, перед push на сервере свободно не меньше 8 ГБ.

## Review Focus

1. Порция, которую dot трижды сдал с ошибкой или отклонил: остальная книга идёт дальше, часть видна с причиной. → Task 2.
2. Книгу заменили на ПК новой редакцией посреди работы: готовые части остаются, остальное режется по новому тексту, взятая порция дорабатывается по своему. → Task 2.
3. Человек открыл часть 40, когда на устройстве есть 1–3: она приходит сразу, без ожидания очереди и без дублей. → Task 5.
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
- Миграция: `library_courses` + `scope TEXT NOT NULL DEFAULT 'follow' CHECK (scope IN ('follow','book','pages'))`, `rows_total INTEGER`, `chars_total INTEGER`, `start_n INTEGER`, `terms_json TEXT`. `library_portions` + `scope TEXT NOT NULL DEFAULT 'follow'`, `skipped_json TEXT`, `rows INTEGER`, `fixed INTEGER`, `forced INTEGER NOT NULL DEFAULT 0`, `finished_at TEXT`. Новая таблица `library_lessons(order_id PRIMARY KEY, user_id, sha, payload BLOB, created_at)`; `payload`: gzip JSON материала.
- Produces: `estimate(lib, book) -> { rows, chars, scans }` (тем же `lessonRows`, что и урок);
  `orderBook(user, sha)`, `orderPages(user, sha, from, to)`, `stop(user, sha)`, `resume(user, sha)`, `force(user, sha, ordinal)`;
  `nextFor(ownerId) -> order | null`: выбирает, режет и берёт порцию;
  `contents(userId, sha) -> { status, percent, parts: [{ ordinal, orderId, chapter, from, to, status, reason, progress, rows, fixed }], skipped: [{ from, to, reason, ordinal }], days }`.
- `POST /books/:sha/order` принимает `{ scope: 'book' }` (по умолчанию для владельца) или `{ scope: 'pages', from, to }` (страницы с 0, включительно). `GET /books/:sha/lessons` отдаёт `contents`. `POST /books/:sha/order/stop`, `/resume`, `/parts/:ordinal/retry`, `/parts/:ordinal/force`.

**Порядок выбора в `nextFor`:** своя незаконченная порция → заказы страниц по времени → части в пределах двух от места чтения → первые две части каждой книги → остальное, книги по времени заказа. Одновременно закреплено не больше трёх порций.

- [ ] **Step 1: Падающие тесты** (`libraryBookPlan.test.js`), имена задают поведение:
  - `вся книга: порции покрывают каждую страницу ровно один раз` (книга в 40 страниц с главами, открыта на 20: порядок глава с 20 → конец → начало → 19);
  - `книга на 47 000 строк: одно нажатие создаёт не больше одной записи` (`assistant_orders` = 0 до запроса dot);
  - `срочное раньше длинного`: книга A на 100 порций, затем страницы книги B → `nextFor` отдаёт B; затем первые две части книги C; затем A;
  - `неудачная часть не останавливает книгу`: после `FAILED` и `DECLINED` `nextFor` отдаёт следующую; `retry` возвращает именно эту;
  - `остановить и продолжить`: взятая порция доделывается, новых нет; после `resume` границы продолжаются без повтора и пропуска;
  - `новая редакция книги`: готовое остаётся, следующая порция режется по новому `text_sha`;
  - `страницы: промежуток длиннее порции делится, соседние страницы не берутся`;
  - `нераспознанные страницы входят в порцию, не больше 12 страниц`; книга целиком из картинок заказывается;
  - `прогноз`: 2 сданные части → `days` нет; 3 части за 7 дней → остаток знаков, делённый на темп;
  - `прежний заказ (follow) и помощник работают как раньше`: существующий `libraryPortions.test.js` без правок ожиданий для `assistant`.
- [ ] **Step 2:** `node --test tests/libraryBookPlan.test.js`. Expected: FAIL, модуля нет.
- [ ] **Step 3: Реализация.** Резка: существующий `cut()` получает `{ scans: true, maxPages: 12, until }`; для `assistant` вызывается без них. Каждая исходная строка порции: `{ line, page, text }`, у нераспознанной страницы одна запись с `text: null`. Все шаги книги идут через имеющийся `alone(user+sha)`, выбор между книгами через `alone(user+':queue')`.
- [ ] **Step 4:** `node --test tests/libraryBookPlan.test.js tests/libraryPortions.test.js tests/libraryRoutes.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(library): one press orders the whole book; pages are an option`.

---

### Task 3: Два слоя строки и проверка сервера

**Files:** Create `mylibrary/lessonCheck.js`, `tests/libraryLessonCheck.test.js`. Modify `assistant/orderWork.js` (экспорт `tableRow`, `glossRow` без изменения поведения).

**Interfaces**
- Строка от dot: `{ src: [номера исходных строк], page, kind: 'heading'|'text'|'note'|'caption', he_plain, he_niqqud, translit, translit_ru, ru, glosses, mwe, fixed?: 'что исправлено', unread?: true }`.
- Сдача: `{ src_from, src_to, rows, skipped: [{ src: […], reason }] }`, `reason`: `header|page_number|junk|contents|bibliography|index|foreign|picture`.
- Produces: `checkPart(source, part) -> { ok, rows, skipped } | { error, detail }`; `assemble(source, parts) -> { rows, skipped, missing, layers }`, где `layers[i] = { src, page, kind, was, fixed }`.

**Правила:** строка `src` лежит в `src_from…src_to`; каждая исходная строка либо в `src` хотя бы одной строки, либо в `skipped`, но не там и там (`SOURCE_LOST`, `SOURCE_TWICE`). Для группы строк, связанных общими `src`, сравниваются еврейские буквы без учёта порядка: если пропало или прибавилось больше 15 %, нужна пометка `fixed` (`TEXT_CHANGED`). Так перевёрнутая строка проходит без лишних вопросов, а сокращение нет. Нераспознанная страница: хотя бы одна строка с этой `page` или пропуск с причиной. Огласовка и слой слов проверяются действующими функциями по `he_plain`.

- [ ] **Step 1: Падающие тесты:** объединение двух строк; деление одной на три; перевёрнутое имя `ןהכ` → `כהן` без `fixed` проходит; потерянная половина строки без `fixed` → `TEXT_CHANGED` с номером, с `fixed` проходит; потерянная строка → `SOURCE_LOST` с номером; колонтитул в `skipped`; страница-картинка; вторая сдача того же промежутка заменяет первую; объединение через границу 40 строк отклоняется с `PART_BORDER` и допустимыми границами; `was` хранит исходный текст группы.
- [ ] **Step 2:** `node --test tests/libraryLessonCheck.test.js`. Expected: FAIL.
- [ ] **Step 3: Реализация** чистыми функциями без базы.
- [ ] **Step 4:** тот же тест и `node --test tests/assistantOrderWork*.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(library): a lesson keeps what the file said and what the page shows`.

---

### Task 4: Работа dot: взять, сдать, завершить, словарь книги

**Files:** Create `mylibrary/bookWork.js`, `tests/libraryBookWork.test.js`. Modify `mylibrary/dotRoutes.js`, `mylibrary/dotInstruction.md`, `news/harvest/dotTask.md` (Часть 0а), `tests/newsDotTask.test.js`.

**Interfaces**
- `POST /api/news/editor/library-orders/next` → `{ order | null, instruction }`; `order`: `order_id, title, author, about, chapter, pages: { from, to, pdf, images: [url] } | file, lines: [{ i, page, text }], terms: [{ he, ru, kind }], before: [последние 5 строк предыдущей части: he, ru], lease_until, missing_ranges, left: { parts, percent }`.
- `POST /:id/parts` (Task 3), `POST /:id/finish` с `{ terms: [{ he, ru, kind: 'name'|'term' }], review: { fixed: [номера строк], note } }`, `POST /:id/fail` как сейчас.
- `finish` пишет материал в `library_lessons`, `rows`, `fixed`, `skipped_json` в порцию, переводит заказ в `READY` одной транзакцией. Порция, пропущенная целиком, становится `READY` без материала.
- Прежние заказы, взятые до выпуска, доделываются через `orderWork` по старым правилам: их отличает отсутствие `library_portions.scope <> 'follow'`.

- [ ] **Step 1: Падающие тесты:** полный путь `next → parts → finish`, материал в `library_lessons`, в `learner_artifacts` его ещё нет; `finish` с дырой → `SOURCE_LOST` и диапазоны; без `review` → `REVIEW_REQUIRED`; словарь: первое написание остаётся, ответ называет `terms_kept`, следующая порция получает его, не больше 300 записей; истёкшая аренда → порция снова в очереди, сданное сохранено; сбой между записью материала и статусом не оставляет половины; старый взятый заказ доделывается по-старому; в журнале нет текста.
- [ ] **Step 2:** Expected: FAIL.
- [ ] **Step 3: Реализация и инструкция.** В `dotInstruction.md`: сначала посмотри картинку, потом текст; когда верить картинке; виды строк; что пропускать и с какой причиной; строки не длиннее 350 знаков; единство имён по `terms`; второй проход перед `finish` (перевод, огласовка, транслитерация, сочетания) и честный список исправленного. В «Части 0а»: после обязанностей по новостям бери `/library-orders/next` одну за другой, пока ответ не `null` или пока не пора готовить следующий выпуск.
- [ ] **Step 4:** `node --test tests/libraryBookWork.test.js tests/libraryDotRoutes.test.js tests/newsDotTask*.test.js`. Expected: PASS.
- [ ] **Step 5: Commit** `feat(library): dot goes through a book part by part with its own dictionary`.

---

### Task 5: Части приходят на устройство по мере чтения

**Files:** Create `mylibrary/lessonDelivery.js`, `tests/libraryLessonDelivery.test.js`. Modify `mylibrary/portions.js` (`progress`), `mylibrary/routes.js`, `db/learnerArtifactsRepo.js` только если `knowledgeOrder` не пускает готовый заказ.

**Interfaces**
- `deliver(userId, orderId) -> { textKey }`: кладёт материал в `learner_artifacts` один раз; повтор возвращает тот же ключ и не затирает более новую копию.
- `POST /api/me/library/lessons/:orderId/open → { textKey }`: доставляет эту часть и две следующие готовые. `progress` от 50 % доставляет две следующие.
- Материал: `source_meta.knowledge` + `{ part, chapter, scope }`, `source_meta.layers` = слои Task 3.

- [ ] **Step 1: Падающие тесты:** из 10 готовых частей после заказа на устройство попадают 2 первые; открытие части 8 даёт 8–10, а 3–7 нет; удалённая человеком часть не возвращается сама, но открывается по нажатию; предел 2 000 материалов → часть открыть нельзя, ответ `MATERIALS_FULL`, остальные целы; удаление библиотеки стирает недоставленное, доставленное остаётся; экспорт и удаление аккаунта видят `library_lessons`.
- [ ] **Step 2:** Expected: FAIL. **Step 3:** Реализация. **Step 4:** Expected: PASS вместе с `tests/libraryRoutes.test.js`.
- [ ] **Step 5: Commit** `feat(library): ready parts come to the device as the book is read`.

---

### Task 6: Экран книги

**Files:** Create `public/js/knowledge/cloud/course.mjs`. Modify `order.mjs`, `reader.mjs`, `home.mjs`, `strings.mjs`, `app.mjs`, `public/css/my-library.css`, `public/sw.js`, `scripts/premium/my-library-fixture.cjs`, `scripts/premium/my-library-smoke.cjs`.

**Interfaces**
- Адрес `#c/<sha>`: содержание учебной книги по рисунку §8а. `courseView(sha)`.
- Под кнопкой заказа: объём («1 344 строки») и ссылка «Только страницы…» → окно с двумя полями, по умолчанию открытая страница, рядом число строк.
- «Учебные» на главной: одна карточка на книгу, «Готово 5 частей · 31 %».
- У книги `scope: follow` с готовым уроком: кнопка «Сделать всю книгу».

- [ ] **Step 1: Падающие шаги проверки** (`course`, `pages`): одно нажатие → «Заказана вся книга»; вторая часть готова → содержание показывает её без перезагрузки; пропущенный список литературы и «Всё равно сделать»; неудачная часть с причиной и «Повторить»; «Остановить» и «Продолжить»; страницы 3–4; содержание из 384 частей прокручивается, строк в DOM не больше 80; 380 px, иврит, тёмная тема, WebKit.
- [ ] **Step 2:** `LP_LIBRARY_ONLY=course,pages node scripts/premium/my-library-smoke.cjs`. Expected: FAIL.
- [ ] **Step 3:** Реализация. **Step 4:** Expected: PASS, затем вся проверка целиком и `node --test tests/myLibraryPage.test.js`.
- [ ] **Step 5: Commit** `feat(library): the study book — contents, progress, pages as an option`.

---

### Task 7: Урок в Зале: исправления, страница, следующая часть

**Files:** Modify `public/js/library-ui.js`, `public/js/assistant-studio.js`, `public/library.html`, `public/i18n/locales/{ru,en,he}.js`, `public/css/*` Зала, проверка в `scripts/premium/my-library-smoke.cjs` (шаг `lesson`).

**Interfaces**
- У строки с `fixed` или отличием от `was` тихая отметка. Нажатие: «Было в файле», «Что исправлено», страница книги картинкой (`/books/:sha/image/:n`) и ссылка «Открыть в книге».
- `kind: heading` и `note` видны в таблице как заголовок и сноска, без новой колонки.
- В шапке урока «Книга тоски · часть 3», «Содержание» → `#c/<sha>`, «Следующая часть» → `/lessons/:id/open`.
- «Мои материалы»: части одной книги (`knowledge.library`, один `sha256`) свёрнуты в карточку, внутри части по порядку. Поиск по материалам находит и отдельные части.

- [ ] **Step 1: Падающий шаг `lesson`:** отметка видна только у исправленной строки; открывается «Было в файле» и картинка; следующая часть открывается и приходит, если её не было; 12 частей в «Моих материалах» дают одну карточку; без сети отметка показывает текст, а вместо картинки «Нужен интернет»; прежний урок без `layers` выглядит как раньше.
- [ ] **Step 2:** Expected: FAIL. **Step 3:** Реализация. Отметка рисуется с видимыми строками таблицы, без прохода по всей книге. **Step 4:** Expected: PASS; `npm run smoke:reader-parity`, `npm run smoke:i18n`; длинная таблица в 1 000 строк не медленнее 3.11.1155 больше чем на 5 %.
- [ ] **Step 5: Commit** `feat(room): a corrected line shows what the file said and its page`.

---

### Task 8: Выпуск, первая книга, приёмка

- [ ] **Step 1: Проверка.** `npm test`, `smoke:i18n`, обе проверки библиотеки в двух браузерах, `smoke:sw-update`, `smoke:reader-parity`. Свежая проверка всей ветки одним рецензентом, исправление найденного.
- [ ] **Step 2: Выпуск** одним push, миграция 155 применена, `qpdf` в образе, рост образа меньше 15 МБ.
- [ ] **Step 3: Пробная часть.** Владелец заказывает одну страницу той же книги, что и первый урок. Expected: имя автора и «женщина» верны, сноска и колонтитул не в диалоге, исправления видны.
- [ ] **Step 4: Первая целая книга** средней длины (около 500 строк) по выбору владельца. Замеряются: строк в минуту, частей за один заход dot, доля отклонённых сдач, доля строк с `fixed`, одинаковость имён между частями. По замеру уточняются порция, предел 15 % и таблица времени §8а.
- [ ] **Step 5: Большая книга** (от 3 000 строк) ставится в очередь, рядом заказываются страницы другой книги. Expected: страницы сделаны раньше остатка большой книги.
- [ ] **Step 6: Итог.** Числа в спецификацию, журнал наблюдений, память; следующий план: выпуск 3, «Исправить урок».

**Откат:** прежний образ. Миграция 155 только добавляет столбцы и таблицу; части, уже пришедшие на устройства, остаются обычными материалами.
