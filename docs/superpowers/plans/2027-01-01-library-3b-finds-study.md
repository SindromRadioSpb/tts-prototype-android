# Выпуск 3Б «Находки и учебные книги» Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Сохранять место в книге с цитатой и пометкой и возвращаться к нему; дать учебным книгам в Студии и Зале ★, теги, отбор и порядок.

**Architecture:** Находка лежит в основной базе: книга, страница, границы и сама цитата. Открытие идёт через сервер, который ищет цитату, если текст книги с тех пор обновился. Учебные книги берут те же метки книги, что и библиотека; отбор считается на устройстве по уже полученному списку.

**Tech Stack:** как в плане 3А.

**Spec:** `docs/superpowers/specs/2027-01-01-library-filters-shelves-finds-design.md` (§8, §9, §10, §12). Начинается после выпуска 3А.

## Global Constraints

- Все ограничения плана 3А.
- Цитата до 600 знаков, длиннее сокращается с предупреждением; пометка до 2000; 5000 находок на человека; отмена удаления 10 секунд.
- Цитата это текст книги: при отзыве согласия на хранение текстов и при «Удалить все книги» находки стираются, и окно удаления говорит об этом. ★, теги и полки остаются.
- Без сети отбор учебных книг работает по последнему списку, менять метки нельзя.
- Свои полки и находки в Зал и Студию не добавляются.

## Review Focus

1. Выделение через границу абзацев, страниц EPUB, с огласовками и суррогатными парами: сохраняется ровно то, что выделено. (Задача 2)
2. На iPhone нажатие кнопки снимает выделение раньше, чем кнопка сработает: место всё равно сохраняется. (Задача 2)
3. Тот же отрывок сохранён дважды: вторая находка не появляется, открывается прежняя с её пометкой. (Задача 1)
4. Книга заменена или убрана: находка видна, честно говорит, что книги нет или место не нашлось. (Задачи 1, 2)
5. Два человека в одном браузере Зала: метки и отбор первого не видны второму. (Задача 3)

---

### Task 1: Находки на сервере

**Files:** Create `migrations/157_library_finds.sql`, `mylibrary/finds.js`; Modify `mylibrary/routes.js`, `mylibrary/marks.js` (`replace`), `mylibrary/reading.js`; Test `tests/libraryFinds.test.js`

**Interfaces — Produces:** `library_finds(id, user_id, sha, n, start_at, end_at, text_sha, quote, note, title, title_ru, author, author_ru, year, printed, chapter, format, created_at, updated_at)`.
- `POST /finds { sha, n, start?, end?, note? }` → `{ find, already }`: цитату берёт сервер из своей страницы, без границ сохраняется страница; `PUT /finds/:id { note }`; `DELETE /finds/:id` → `{ find }`; `POST /finds/back { find }` возвращает удалённую; `POST /finds/list { text, sha, sort: 'new'|'book', offset }` → `{ total, finds, books: [{ sha, title, n }] }` по 40; `GET /finds/:id/place` → `{ sha, n, start, end, moved: boolean, lost: boolean }`.
- `/home` получает `finds: { total, last: find[3] }`; `find.here` говорит, есть ли книга.
- Ошибки `FIND_INVALID` 400, `FINDS_FULL` 409, `FIND_NOT_FOUND` 404.

- [ ] **Step 1: Failing tests:** цитата равна отрезку страницы с огласовками; 700 знаков сокращены до 600 по границе слова, `cut: true`; повтор того же отрывка → `already: true`, пометка цела; поиск находит по цитате без огласовок и по пометке; текст обновился и сдвинулся на другую страницу → `moved: true` с новыми границами; цитаты больше нет → прежняя страница, `lost: true`; книга убрана → `here: false`, находка цела; замена файла переносит находку; чужая находка 404; отзыв согласия и «Удалить все» стирают находки, метки остаются; 5001-я → `FINDS_FULL`.
- [ ] **Step 2:** `node --test tests/libraryFinds.test.js` → FAIL. **Step 3:** Реализовать: место ищется на прежней странице, потом от неё в обе стороны; сравнение по `projection` с возвратом к настоящим границам. **Step 4:** PASS. **Step 5:** commit `feat(library): finds — a place in a book with its quotation`.

### Task 2: Находки на экране

**Files:** Create `public/js/knowledge/cloud/finds.mjs`; Modify `reader.mjs`, `list.mjs`, `home.mjs`, `app.mjs`, `menu.mjs`, `strings.mjs`, `public/css/my-library.css`, `scripts/premium/my-library-smoke.cjs`

**Interfaces — Produces:** адреса `#n/<find>` (открыть место) и `#finds` (список); `selectionPlace(page, selection)` → `{ n, start, end } | null` в `finds.mjs`; `sourceText(find, lang)` → «цитата» и строка источника: автор, название, год, страница (печатный номер, если он есть; для EPUB глава).

- [ ] **Step 1: Failing tests** в `tests/myLibraryPage.test.js`: `sourceText` для PDF с печатным номером, без автора, для EPUB, на трёх языках; `selectionPlace` на разметке с обёрнутыми словами, для выделения через два абзаца и через две страницы EPUB (берётся первая). В смоке, оба браузера: сохранить из строки поиска; выделить и сохранить; сохранить страницу, страницу-картинку; пометка; главный экран показывает три и «Все»; открытие подсвечивает цитату; поиск и отбор по книге; скопировать с источником; удалить и вернуть.
- [ ] **Step 2:** FAIL. **Step 3:** Реализовать: полоса «Сохранить место» снизу появляется при выделении и помнит последнее место; карточка слова при выделении не открывается. **Step 4:** PASS, снимки просмотреть. **Step 5:** commit `feat(library): save a place, come back to it, copy it with its source`.

### Task 3: Учебные книги в Студии и Зале

**Files:** Modify `mylibrary/routes.js`, `public/js/study-books.js`, `public/js/study-books-ui.js`, `public/css/study-books.css`, `public/js/knowledge/cloud/course.mjs`, `public/i18n/locales/*`, `scripts/premium/study-books-smoke.cjs`; Test `tests/studyBooks.test.js`, `tests/libraryRoutes.test.js`

**Interfaces — Consumes:** `marks.of`, `marks.labels`, `PUT /books/:sha/tags`. **Produces:** `GET /study` книги с `tags, star, opened`; `StudyBooks.setTag(sha, label, on)` → новый список книг; `StudyBooksUI.pick(books, { query, tags, state, sort })` чистой функцией. `state`: `opened, whole, making`; `sort`: `recent, title, author, ready`.

- [ ] **Step 1: Failing tests:** `pick` по каждому состоянию, порядку и двум тегам; метка, поставленная в Зале, видна в библиотеке и наоборот, в том числе у книги, которой в библиотеке уже нет; без сети `setTag` отклоняется, список не меняется; `forget` стирает и метки. Смок `room` и `studio`, оба браузера: ★, тег, отбор, порядок, обновление страницы, другой человек.
- [ ] **Step 2:** FAIL. **Step 3:** Реализовать: отбор и порядок свёрнуты в одну строку, пока книг меньше пяти, видны только ★ и поиск. **Step 4:** PASS. **Step 5:** commit `feat(study-books): the same stars and tags in the Studio and the Reading Room`.

### Task 4: Выпуск 3.11.1158

- [ ] Как задача 7 плана 3А: полный набор проверок, отдельный проход по всей разнице, версии, место на сервере, один PR и один пуш, миграция 157, живая проверка.
- [ ] Владельцу: приёмка на iPhone по §12 проекта.
