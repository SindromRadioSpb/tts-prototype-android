# Оригиналы книг, выпуск 1: хранилище, догрузка с ПК, просмотр — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Оригинал любой книги владельца лежит в Storage Box, сам догружается с ПК и открывается постранично на ПК и айфоне.

**Architecture:** ПК отправляет файл частями через сайт своим действующим ключом; сервер дописывает части в Storage Box по SFTP и показывает файл только после сверки SHA-256. Страница PDF рисуется на сервере отдельным процессом Poppler и хранится в ограниченном кэше. Состояние оригиналов лежит в `app.db`, сами файлы на диске сервера не остаются.

**Tech Stack:** Node 22, Express, sqlite3, `ssh2` (новая зависимость), `poppler-utils` в образе Alpine, Python 3.14 (стандартная библиотека) на ПК, Playwright.

**Spec:** [2026-12-31-library-originals-design.md](../specs/2026-12-31-library-originals-design.md) (§5–7, §10)

## Global Constraints

- Первая страница: 2 с для книги до 16 МБ, 10 с для 221 МБ; следующая 0,3 с.
- Части по 8 МБ. Временный кэш 1 ГБ, очищается при свободных меньше 7 ГБ.
- Оригиналы только у роли `owner`. Другой пользователь получает 404, как для чужой книги.
- Ключ компьютера умеет отправлять и спрашивать, чего не хватает; читать оригиналы он не может.
- Имена, пути, авторы и адрес хранилища не попадают в журналы, ошибки и имена файлов в хранилище. Репозиторий публичный: без каталога, путей и текстов владельца.
- Пропавший файл хранится 30 дней. Недоступный диск удалением не считается.
- Новые строки сразу на ru, en, he. Версии `CACHE_VERSION`, `APP_VERSION`, `?v=` меняются вместе, локали под замком.
- Пароль хранилища вносит владелец: `LIBRARY_BOX_HOST`, `LIBRARY_BOX_USER`, `LIBRARY_BOX_PASSWORD`. Без них сайт работает как раньше, оригиналы скрыты.

## Review Focus

- PDF с паролем или повреждённый: видно «Эту страницу показать нельзя» и «Открыть файл», сайт не падает (Task 4).
- Файл изменился, пока отправлялся: старые части не склеиваются с новыми (Task 2, 6).
- Хранилище не отвечает посреди чтения: текст книги и поиск работают, у страницы есть «Повторить» (Task 3, 5).
- Быстрое листание на айфоне: устаревшие запросы отменяются, последней показана нужная страница (Task 5).
- Каталог на ПК перезаписан наполовину: догрузка ничего не удаляет и ждёт следующего прохода (Task 6).

---

### Task 1: Проверить пределы на сервере

**Files:** Create: `docs/research/library-originals/2026-12-31.md`

- [ ] **Step 1: Доступ.** Владелец создаёт субаккаунт с каталогом `library-originals`: SSH включён, внешний доступ выключен. Проверить: `ls` видит пустой каталог, `ls ..` не показывает `linguistpro/`. Expected: резервные копии недоступны. Иначе остановиться.
- [ ] **Step 2: Отрисовка.** На сервере, в одноразовом контейнере `node:22-alpine` с `--cpus 1 -m 400m`: `pdftoppm -jpeg -scale-to 1600 -f N -l N` на 20 PDF разного размера, включая скан и самый большой. Файлы передаются с ПК во временный каталог и удаляются. Expected: медиана до 1 с, 95 % до 1,5 с, память до 300 МБ.
- [ ] **Step 3: Чтение.** SFTP: 1, 16 и 221 МБ. Expected: 16 МБ до 1 с, 221 МБ до 9 с.
- [ ] **Step 4: Решение.** Записать числа без названий книг. Если Step 2 не прошёл, для чтения берётся вариант Б спецификации (PDF открывает браузер) и Task 4–5 правятся до начала. Commit с `[skip cd]`.

### Task 2: Состояние и приём файлов

**Files:** Create: `migrations/154_library_originals.sql`, `migrations/down/154_library_originals.sql`, `mylibrary/box.js`, `mylibrary/originals.js`; Test: `tests/libraryOriginals.test.js`; Modify: `package.json`

**Interfaces — Produces:**
- `createFolderBox(dir)` и `createSftpBox({host,user,password})` с одинаковыми методами: `size(path) → number|null`, `append(path, offset, buffer)`, `read(path, {start,end}?) → Readable`, `rename(from, to)`, `remove(path)`, `list(prefix) → [{path,size}]`. Недоступность: ошибка с `code: 'BOX_OFFLINE'`.
- `createOriginals({db, store, box, now})`: `wanted(userId, files:[{sha,bytes,format}]) → {missing:[{sha,offset}], first:[sha]}`, `append(userId, sha, {offset,total}, buffer) → {offset, ready}`, `state(userId, sha) → {bytes,format}|null`, `open(userId, sha, range?) → Readable`, `counts(userId) → {ready,total}`, `sweep()`, `verify()`, `forget(userId)`.
- Таблица `library_originals(user_id, sha, format, bytes, received, state, seen_at, gone_at, verified_at, PRIMARY KEY(user_id,sha))`, `state`: `PART | READY | LOST`.
- Путь в хранилище: `<sha256(user_id)[0..16]>/<sha[0..2]>/<sha>`, незавершённый с `.part`.

- [ ] **Step 1: Падающие тесты** (на `createFolderBox`):
  - `файл из трёх частей виден только после сверки`: до последней части `state` → null, после → `{bytes, format}`, содержимое равно исходному;
  - `повтор и пропуск части`: повторная часть → тот же `offset`; часть с `offset` впереди → `ORIGINAL_OFFSET` с нужным `offset`;
  - `другие байты под тем же хешем`: последняя часть → `ORIGINAL_DAMAGED`, `.part` удалён, `wanted` снова просит с 0;
  - `после перезапуска`: новый `createOriginals` на той же базе продолжает с сохранённого места; если `.part` короче записанного, верить размеру в хранилище;
  - `только владелец`: роль `learner` → `BOOK_NOT_FOUND`;
  - `сначала нужное`: `first` содержит читаемые и заказанные книги из недостающих, поздние первыми;
  - `книга ушла с полки`: `sweep` ставит `gone_at`, через 29 дней файл есть, через 31 нет; вернулась на 10-й день → `gone_at` пуст;
  - `еженедельная сверка`: файл пропал из хранилища или его размер другой → `LOST`, `wanted` просит снова; хранилище недоступно → состояния не меняются;
  - `forget`: файлы и строки удалены сразу.
- [ ] **Step 2:** `node --test tests/libraryOriginals.test.js` → FAIL «Cannot find module».
- [ ] **Step 3: Реализовать.** Одна очередь записи на файл. SHA-256 считается при завершении чтением из хранилища, поэтому перезапуск сервера не важен. SFTP держит одно соединение, закрывает через 60 с простоя, один повтор при обрыве. `verify()` раз в неделю сверяет список и хеши 50 случайных файлов.
- [ ] **Step 4:** тесты → PASS. Отдельно `createSftpBox` против локального SFTP-сервера из `ssh2` в том же файле: те же первые два теста.
- [ ] **Step 5: Commit.**

### Task 3: Маршруты

**Files:** Modify: `mylibrary/routes.js`, `mylibrary/reading.js`, главный файл сервера (только передача настроек; через Read/Edit); Test: `tests/libraryRoutes.test.js`

**Interfaces — Consumes:** `createOriginals`. **Produces:**
- `POST /api/me/library/originals/wanted {files, unlisted}` и `PUT /api/me/library/originals/:sha?offset=&total=` (тело до 8 МБ): только ключ компьютера;
- `GET /api/me/library/books/:sha/original`: Range, `Content-Disposition: attachment`, `Content-Security-Policy: sandbox`, `nosniff`, `private, no-store`;
- `/home` → `originals: {ready,total,seenAt,unlisted}|null`; `/books/:sha` → `original: {format,bytes}|null`.

- [ ] **Step 1: Падающие тесты:** чужая сессия → 404; ключ компьютера на `GET …/original` → 401; Range `bytes=0-99` → 206 и 100 байт; HTML отдаётся как вложение; `BOX_OFFLINE` → 503, а `/books/:sha` при этом 200 с текстом; без настроек хранилища `original` и `originals` равны null; отзыв согласия и «Удалить все книги» вызывают `forget`; в журнале нет названия и пути.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** `node --test tests/libraryRoutes.test.js tests/libraryReading.test.js` → PASS.
- [ ] **Step 5: Commit.**

### Task 4: Страница картинкой

**Files:** Create: `mylibrary/pageImages.js`; Test: `tests/libraryPageImages.test.js`; Modify: `mylibrary/routes.js`, `Dockerfile` (`poppler-utils`)

**Interfaces — Consumes:** `originals.open`, `originals.state`. **Produces:** `createPageImages({originals, dir, limitBytes, minFree, render})`: `page(userId, sha, n, {ahead}) → {file, width, height}`; маршрут `GET /api/me/library/books/:sha/image/:n` (JPEG, `private, max-age=86400`). `render(pdfFile, n, outFile, signal)` по умолчанию запускает `pdftoppm`.

- [ ] **Step 1: Падающие тесты** (с подменным `render`, один с настоящим `pdftoppm`, если он установлен): два одновременных запроса одной страницы → одна отрисовка; рисуется по одной; запрошенная страница обгоняет заранее загружаемые; больше 20 с → `PAGE_UNREADABLE`, процесс завершён; PDF с паролем → `PAGE_UNREADABLE`; кэш выше предела вытесняет давние; `forget` удаляет картинки этого человека; оборванная скачка не оставляет файл в кэше.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать → **Step 4:** PASS.
- [ ] **Step 5: Commit.**

### Task 5: «Текст | Страница» в чтении

**Files:** Create: `public/js/knowledge/cloud/original.mjs`; Modify: `reader.mjs`, `strings.mjs` (там же), `public/css/my-library.css`; Test: `scripts/premium/my-library-smoke.cjs`

**Interfaces — Consumes:** `original` из `/books/:sha`, маршрут картинки. **Produces:** `originalView({sha, pages, onPage}) → {el, show(n), close()}`.

- [ ] **Step 1: Падающий smoke** (Chromium и WebKit 390 px, на `my-library-fixture.cjs`): переключатель есть только у PDF с оригиналом; страница открывается на месте чтения, и после возврата к тексту место то же; нераспознанная страница сразу картинкой; «дальше» меняет картинку до 0,3 с при загруженной соседней; десять быстрых нажатий показывают последнюю; ошибка 503 показывает «Оригинал сейчас недоступен» и «Повторить»; выбор вида помнится для книги; у EPUB есть «Открыть файл»; иврит листается справа налево; горизонтальной прокрутки нет.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать. В памяти не больше трёх картинок: iPhone закрывает страницу при перерасходе (O-171, O-211). Увеличение масштабирует только картинку, не страницу сайта.
- [ ] **Step 4:** smoke и `my-library-upload-smoke.cjs` → PASS. Посмотреть снимки: ПК, 390 px, иврит, тёмная тема.
- [ ] **Step 5: Commit.**

### Task 6: Догрузка с ПК

**Files:** Create: `tools/knowledge-local/cloud_sync.py`; Modify: `tools/knowledge-local/cloud_upload.py`, `tools/knowledge-local/package.cjs`, `public/js/knowledge/cloud/menu.mjs`, `strings.mjs`; Test: `tests/library-cloud-upload.py`, `tests/library-cloud-sync.py`

**Interfaces — Consumes:** маршруты Task 3. **Produces:**
- `cloud_upload.send_originals(folder, site, key, progress, stop) → Summary`;
- `cloud_sync.py --data DIR [--once | --install | --remove]`; `--install` добавляет ярлык в автозагрузку Windows, `--remove` убирает.

- [ ] **Step 1: Падающие тесты:**
  - файл уходит частями по 8 МБ, обрыв продолжается с `offset` сервера;
  - размер или время файла изменились во время отправки → файл отложен до следующего прохода;
  - перед отправкой SHA-256 файла равен индексу, иначе отложен;
  - корень каталога недоступен → проход не начинается, `finish` не вызван;
  - каталог короче прежнего больше чем на 5 % или не разбирается → проход отложен;
  - каталог изменился → один раз запущен `build.py`; если `writer.lock` держит программа библиотеки, вместо запуска создан `scan-request`;
  - второй экземпляр сразу завершается;
  - порядок: сначала `first` из ответа `wanted`, затем остальные;
  - в выводе нет имён и путей.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать. Проход каждые 15 минут, низкий приоритет, без окна, две параллельные отправки.
- [ ] **Step 4:** `python -B -m unittest tests/library-cloud-upload.py tests/library-cloud-sync.py` → PASS. На экране «Книги с компьютера»: «Оригиналы: 3 120 из 6 503», время связи, число файлов вне каталога, строка после 7 дней молчания.
- [ ] **Step 5: Commit.**

### Task 7: Поиск досматривает всё

**Files:** Modify: `mylibrary/searchWorker.mjs`, `mylibrary/search.js`, `mylibrary/routes.js`, `public/js/knowledge/cloud/search.mjs`, `strings.mjs`; Test: `tests/librarySearch.test.js`, `scripts/premium/my-library-smoke.cjs`

**Interfaces — Produces:** `POST /search` с `more: true` продолжает последний вопрос этого человека до конца и возвращает `{total, exact: true, hits, better}`; `better` — сколько страниц обогнали показанные.

- [ ] **Step 1: Падающие тесты:** слово на 5 000 страницах: первый ответ в пределах 450 мс с `exact:false`, продолжение даёт `total` 5 000 и `exact:true`; лучшая страница, стоявшая за пределом, есть в продолжении; новый вопрос прерывает продолжение; продолжение не задерживает вопрос другого человека больше чем на 50 мс; «Ещё» не повторяет и не теряет книг.
- [ ] **Step 2:** FAIL → **Step 3:** реализовать: снять предел отбора в продолжении, обходить порциями с уступкой очереди, хранить только оценку и адрес страницы, отрывок строить для показанных.
- [ ] **Step 4:** PASS. На экране «Досматриваю…», затем точное число; строка «Нашлись страницы лучше. Показать» не сдвигает список. Память процесса на копии полной библиотеки: рост до 60 МБ.
- [ ] **Step 5: Commit.**

### Task 8: Выпуск и загрузка библиотеки

- [ ] **Step 1: Проверка.** `npm test`, `smoke:i18n`, оба `my-library` smoke, `smoke:sw-update`, тесты Python. Свежая проверка всей ветки, исправление найденного.
- [ ] **Step 2: Перед выпуском.** Настройки хранилища внесены владельцем; свободно не меньше 8 ГБ; `coolify-db` исправна; размер образа с Poppler вырос меньше чем на 60 МБ.
- [ ] **Step 3: Выпуск** одним коммитом и одним push, живая версия новая, миграция 154 применена.
- [ ] **Step 4: Догрузка.** `cloud_sync.py --install` на ПК владельца, первая загрузка до конца. Expected: все книги индекса `READY`, каждое расхождение объяснено.
- [ ] **Step 5: Живая приёмка.** Пределы на 20 книгах разного размера; второй аккаунт не видит ничего; ПК выключен, айфон владельца открывает страницу; новая книга в каталоге появляется на полке за 20 минут.
- [ ] **Step 6: Итог.** Замеры в спецификацию, журнал наблюдений, память, `docs` с `[skip cd]`.

**Откат:** убрать `LIBRARY_BOX_*`, и сайт работает как 3.11.1153. Миграция 154 только добавляет таблицу, файлы в хранилище остаются.

**Следующие планы:** выпуск 2 (страницы для dot, два слоя, новые правила строк) и выпуск 3 (исправление готового урока) пишутся после приёмки этого.
