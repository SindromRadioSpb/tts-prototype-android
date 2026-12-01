# dot-редактор, волна 2: Новости и «Обзор дня» — план

> Исполнение: Native (Claude в этой сессии), в конце — независимая проверка ветки.

**Цель:** dot своим ключом правит перевод опубликованных статей Новостей и «Обзора дня»; правка сразу в эфире,
в общем журнале, откатывается; копия статьи у ученика обновляется на месте.

**Спека:** `docs/superpowers/specs/2026-12-01-dot-corrections-design.md` (§6.1–6.4 п.2, §6.6 «выгруженные дни»).

**Опора (как сегодня):** статья = `news_articles.body_json` (`learning.versions[].rows[].ru`, `learning.title_ru`,
`subtitle_ru`) + по снимку на уровень в `news_works` (`work_id = <article>.<level>`, снимок строит
`buildNewsSnapshot`, слой «В контексте (ИИ)» живёт только в снимке). Зал открывает статью тем же
`ensurePublicWork('news-<outlet>')`, что и уроки Медиатеки, — перенос копии (3.11.937) срабатывает, если ответ
несёт `continuity`. «Обзор дня» = строки `news_overview_items` (`title_ru`, `subtitle_ru`, `lead_ru` по `item_key`);
копий у учеников нет.

## Решения

- **Журнал общий** (таблицы миграции 105): статья — `corpus_id='news'`, `slug='news-<outlet>'`,
  `public_work_id=<work_id>`; «Обзор дня» — `corpus_id='news-overview'`, `slug='news-overview-<day>'`,
  `public_work_id=<item_key>`, `order_index=0`. Вкладка «Правки dot» показывает всё; откат с вкладки
  перенаправляется в Новости по `corpus_id`.
- **Одна транзакция** на пакет (тело статьи, снимки, связь отпечатков, журнал — всё в SQLite): нет состояния
  `pending`, пакет пишется сразу `done`. Восстановление Медиатеки (`reconcilePendingCorrections`) не трогает строки
  `news%`.
- **Поля:** строка уровня — `russian`; статья — `title_ru`, `subtitle_ru` (меняют все уровни; связь с пустым
  списком строк — Зал обновит название/метаданные); «Обзор дня» — `title_ru`, `subtitle_ru`, `lead_ru`
  (`subtitle_ru`/`lead_ru` только если есть иврит). Остальное — `CORRECTION_FIELD_FORBIDDEN`.
- **Отказы:** `NEWS_NOT_FOUND`; `NEWS_OFFLOADED` (день выгружен на ПК — повтор после возврата дня);
  `NEWS_NOT_EDITABLE` (карточка без текста, удалённая); `OVERVIEW_ITEM_NOT_FOUND` (в т.ч. дни до 3.11.894);
  коды строк из `applyRowChanges`.
- **Защита правки «Обзора» от следующего пакета dot:** миграция 106 `news_overview_items.corrected_json`; `upsert`
  не перезаписывает исправленное поле, пока издание не сменило заголовок (`it.changed`).
- **Новая ревизия статьи** (dot перезалил статью) заменяет всё — это новая версия, не правка; откат старой правки
  тогда отклоняется по правилу «было».
- **Идемпотентность** как в волне 1: `pcb_`+sha('news'+actor+ключ+попытка); повтор отдаёт тот же пакет, если в нём
  нет `NEWS_OFFLOADED`/`CORRECTION_INTERNAL`.
- После транзакции — обновление поискового индекса Новостей по затронутым ключам.

## Задачи

1. **Миграция 106 + `continuity` вынести в `publication/continuity.js`** (`continuityFor(db, slug, workId, sha)`),
   `publicationRepo` пользуется им; `newsRepo.getWork` добавляет `continuity`. Тест: статья после правки отдаёт
   предшественника с изменениями строк.
2. **`news/newsCorrections.js`** — `createNewsCorrections({ db, transaction, refresh, now })` →
   `{ apply(actor, input, {idempotencyKey, actorLabel}), rollback(actor, {batchId|correctionId}, opts), owns(ref) }`.
   Тесты (`tests/newsCorrections.test.js`): строка применяется, снимок пересобран, слой пояснений переключён на
   новый ключ, `body_json` совпадает со снимком; «было» не совпало → отказ, остальное идёт; title_ru меняет все
   уровни и `news_articles.title_ru`; выгруженный день → `NEWS_OFFLOADED`; карточка → `NEWS_NOT_EDITABLE`;
   «Обзор»: правка, защита от следующего `upsert`, сброс защиты при `changed`; повтор пакета = тот же пакет;
   откат пакета/правки; перезалитая статья → откат отклонён.
3. **Маршруты** `POST|GET /api/news/editor/corrections`, `POST /api/news/editor/corrections/rollback` (редактор
   или владелец с CSRF — `actorFor`); откат с вкладки Медиатеки по `corpus_id news%` → Новости.
   Тесты маршрутов (401 без ключа, 200 с ключом, 400 плохой ввод).
4. **Вкладка «Правки dot»:** ссылка строки статьи → `/library.html?news=<work_id>`, «Обзора» →
   `/news.html?day=<day>`; подпись поля вместо «строка N» для названий; локали ru/en/he.
5. **Задание dot** (`news/harvest/dotTask.md`): раздел «Правки опубликованного» — формат, поля, коды, как читать
   текущие строки (`/api/public-corpora/news-<outlet>/works/<work_id>`, `/api/news/overview?day=`).
6. **Выпуск:** полный прогон, проверка в браузере (статья: прогресс → правка → та же копия), версии, один коммит,
   деплой, проверка миграции 106 на проде.
