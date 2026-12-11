# Редакторское подключение `/mcp/editor` — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** личный ассистент владельца (Claude, ChatGPT, dot) через OAuth-подключение делает всю редакторскую работу dot — выпуски Новостей, заказы, «Обзор дня», оперативные переводы карточек, правки, очередь Медиатеки — без ключа `lpne_…`, без zip и без выполнения кода у себя, в том числе с iPhone.

**Architecture:** второй защищённый ресурс `/mcp/editor` на том же сервере авторизации, что и `/mcp/assistant` (`assistant/oauth.js`), со scope `editor`, который выдаётся только пользователю с ролью `owner`. Каждое редакторское подключение получает свою запись в `news_editors` (label = имя клиента, например «Claude»), поэтому аренды, квитанции и журналы работают так же, как у dot. Всё, что dot делает с zip у себя, сервер делает сам в рабочей папке `DATA_DIR/editor-work/`: распаковывает выпуск, принимает от ассистента поля по частям через JSON, проверяет и собирает пакет теми же `scripts/news/build-pack.js` и `public/js/portable-learning-package-core.js` и публикует через `repo.ingestPack` и `dailyPublisher.publish`.

**Tech Stack:** Node.js, Express, sqlite3, `@modelcontextprotocol/server` (Streamable HTTP, stateless, как в `assistant/mcp.js`), adm-zip, `node:test`.

**Spec:** разговор с владельцем 2026-12-11 (утверждено: «План и редакторское подключение для новостей, „Обзора дня“ и медиатеки подтверждаю»). Правила содержания — действующие `news/harvest/dotTask.md` и `mediaqueue/dotTask.md`, форматы — `docs/planning/NEWS_PACK_FORMAT_V1_2026_11_12.md` (§5, §15).

## Global Constraints

- Ключ редактора `lpne_…` и маршруты `/api/news/editor/*`, `/api/media-queue/editor/*` остаются как есть: dot продолжает работать по-старому.
- Scope `editor` получает только `users.role === 'owner'`. Учётная запись проверяющего OpenAI и обычные аккаунты получают отказ `access_denied`.
- Подключение `/mcp/assistant` (scope `orders`) не видит редакторских инструментов, `/mcp/editor` не видит личных заказов.
- Лимит подключений — 5 **на каждый scope** (сейчас 5 на пользователя, `CONNECTIONS_MAX` в `assistant/oauth.js`).
- Правила содержания (что нельзя менять, что заполнять, главное правило перевода) берутся из dotTask-файлов. Новый текст инструкции не переписывает эти правила, а ссылается на них и включает их.
- Каждая новая строка интерфейса добавляется в локали ru/en/he: фолбэк `tt()` не работает. Любая правка `public/` — это bump `CACHE_VERSION` в SW, `?v=` в lockstep и `--write-lock` для замка локалей.
- Выпуск = один полный коммит и один пуш. Перед пушем — продовые проверки (df, coolify-db healthy, rmi предыдущего образа, builder prune).
- Тексты, которые видит владелец, — по-русски. Комментарии в коде — по-английски, как в соседних файлах.

## Review Focus

1. **Два ассистента берут одно и то же.** dot по ключу и Claude по подключению одновременно вызывают `editions/next` и take. Ожидание: аренда выпуска, заказа или видео достаётся одному, второй получает `edition: null` или код занятости, а не второй архив. Тест — в Task 5 и Task 9.
2. **Брошенная работа.** Ассистент взял выпуск и пропал (закрыли чат на iPhone). Ожидание: через 4 часа выпуск возвращается dot (`retry: true`), рабочая папка удаляется уборкой через 24 часа и не копит диск. Тест — в Task 4.
3. **Повтор вызова.** Сеть на телефоне оборвалась, ассистент повторил `news_publish` или `media_publish`. Ожидание: второй пакет и второй материал не создаются, возвращается прежняя квитанция. Тест — в Task 7 и Task 9.
4. **Не владелец.** Аккаунт learner или проверяющего проходит OAuth на `/mcp/editor`. Ожидание: `access_denied` при согласии и 401 на вызовах, даже с действующим токеном `orders`. Тест — в Task 1.
5. **Ответ инструмента слишком большой.** В выпуске 30 статей по 200 строк. Ожидание: `news_take_edition` возвращает только оглавление, строки читаются частями (не больше 100 строк), ни один ответ не превышает примерно 200 КБ. Тест — в Task 5.

---

## Фаза A — основа и операции без zip (выпуск 1)

После выпуска 1 Claude уже может переводить карточки между выпусками, править опубликованное, видеть и отклонять заказы.

### Task 1: scope `editor` на сервере авторизации

**Files:**
- Create: `migrations/125_assistant_connection_scope.sql`, `migrations/down/125_assistant_connection_scope.sql`
- Modify: `assistant/oauth.js` (константы, `meta`, `PR_PATH`-маршрут, authorize, approve, `verifyBearer`, лимит)
- Modify: `public/assistant-consent.html` (+ скрипт страницы, если вынесен) и локали ru/en/he — текст согласия для редактора
- Test: `tests/assistantOauth.test.js` (дополнить)

**Interfaces:**
- Produces: `EDITOR_MCP_PATH = '/mcp/editor'`, `EDITOR_SCOPE = 'editor'`, `EDITOR_PR_PATH = '/.well-known/oauth-protected-resource/mcp/editor'` — экспорт из `assistant/oauth.js`.
- Produces: `oauth.verifyBearer(req, { scope = 'orders' } = {}) → { user_id, connection_id, client_name, scope } | null`. Возвращает principal только если `connection.scope === scope`, а для `editor` ещё и если `users.role === 'owner'` на момент вызова.
- Produces: `GET /assistant-oauth/request/:id` отдаёт ещё и `scope`.

- [ ] **Step 1: Write the failing tests** в `tests/assistantOauth.test.js`:
  - `editor resource metadata`: `GET /.well-known/oauth-protected-resource/mcp/editor` → `resource === origin + '/mcp/editor'`, `scopes_supported` равно `['editor']`. AS-метаданные содержат `scopes_supported` с обоими scope: `['orders','editor']`.
  - `authorize with resource=/mcp/editor stores scope editor`; `scope=editor` без resource даёт то же самое. `scope=orders editor` → `invalid_scope` (смешивать нельзя).
  - `approve editor by learner → access_denied redirect, no connection row`.
  - `approve editor by owner → token works on verifyBearer(req,{scope:'editor'}) and returns null for scope 'orders'`. Обратная проверка: токен `orders` с `scope:'editor'` даёт null.
  - `owner demoted → editor token stops verifying` (UPDATE users SET role='learner').
  - `limit is per scope`: 5 подключений `orders` + 1 `editor` → все 6 живы. Шестое `editor`-подключение отзывает самое старое `editor`.
- [ ] **Step 2: Run** `node --test tests/assistantOauth.test.js` → новые тесты FAIL.
- [ ] **Step 3: Migration** `ALTER TABLE assistant_connections ADD COLUMN scope TEXT NOT NULL DEFAULT 'orders'` и `ALTER TABLE assistant_oauth_requests ADD COLUMN scope TEXT NOT NULL DEFAULT 'orders'`. Индекс `(user_id, scope, revoked_at)`. Down-миграция по образцу соседних в `migrations/down/` (skill `sqlite-migration-safety`).
- [ ] **Step 4: Implement** в `assistant/oauth.js`. В authorize: `resource` принимается равным `origin+MCP_PATH` или `origin+EDITOR_MCP_PATH`; scope выводится из resource, а без resource — из `q.scope`. В approve: при scope `editor` и `auth.user.role !== 'owner'` — redirect `access_denied`, запросу `requireUser(req,res,'account')` достаточно. `liveConnections` и `retire` считаются в пределах scope. Токены не меняются: scope берётся из подключения через JOIN в `verifyBearer`.
- [ ] **Step 5: Consent page.** При `scope==='editor'` вместо обычного текста показывается: «Ассистент «{client}» получит права редактора LinguistPro: выпуски Новостей, заказы, «Обзор дня», правки опубликованного и очередь Медиатеки. Опубликованное увидят все». Ключи `assistantConsent.editorTitle` и `assistantConsent.editorBody` в трёх локалях.
- [ ] **Step 6: Run** `node --test tests/assistantOauth.test.js tests/assistantMcp.test.js` → PASS (старые тесты `orders` не сломаны).
- [ ] **Step 7: Commit** `feat(assistant): editor scope for the owner's assistant connection`.

### Task 2: личность редактора для подключения

**Files:**
- Create: `editor/identity.js`
- Modify: `news/newsEditorAuth.js` (`ensureConnectionEditor`, `revokeConnectionEditor`)
- Test: `tests/editorIdentity.test.js`

**Interfaces:**
- Consumes: principal из Task 1.
- Produces: `editorAuth.ensureConnectionEditor({ connection_id, client_name, owner_id }) → { editor_id, label }`. Идемпотентно: `editor_id = 'ned_' + sha256('conn:' + connection_id).slice(0,16)`, `INSERT OR IGNORE` в `news_editors`, `key_sha256 = sha(random 32 байта)` (ключ нигде не выдаётся, войти им нельзя), `label = client_name.slice(0,80) || 'assistant'`.
- Produces: `editorActor(principal, editorAuth) → { id: 'editor:'+editor_id, editor_id, label, kind: 'editor', via: 'connection' }` — форма `actor`, которую ждут `orders.take`, `repo.ingestPack`, `repo.applyCorrections`, `queue.takeForDot`.
- Produces: при отзыве подключения (`oauth.revokeForUser`, retire) вызывается `editorAuth.revokeConnectionEditor(connection_id)`, который ставит запись редактора в REVOKED.

- [ ] **Step 1: Tests:** повторный `ensureConnectionEditor` с тем же `connection_id` возвращает тот же `editor_id` и не создаёт вторую строку; `editorByKey` не находит такого редактора ни по какому ключу; после revoke статус `REVOKED`, а следующий `ensureConnectionEditor` для того же подключения возвращает `null` (отозванное не воскресает).
- [ ] **Step 2: Run** `node --test tests/editorIdentity.test.js` → FAIL.
- [ ] **Step 3: Implement** по Interfaces.
- [ ] **Step 4: Run** → PASS. **Step 5: Commit** `feat(editor): a news editor per assistant connection`.

### Task 3: сервер `/mcp/editor` и операции без zip

**Files:**
- Create: `editor/mcp.js` (транспорт как в `assistant/mcp.js`: `readBody`, `createMcpHandler`, stateless, `PROTOCOLS`, `MAX_BODY_BYTES = 2 MB`), `editor/tools.js` (список инструментов + диспетчер), `editor/instruction.md`, `editor/routes.js` (`installEditorConnector(app, deps)`)
- Modify: `assistant/routes.js` (вернуть `oauth` наружу или принимать готовый) и место в `server.js`, где монтируется `assistant/routes.js`: туда добавляется `installEditorConnector` с ленивыми `newsStore()`, `mediaQueue()`, `dailyPublisher()` и сервисами правок Медиатеки, как их получает `mountMediaQueueRoutes`. **Правки `server.js` — через Edit-тул**, CRLF не трогать.
- Test: `tests/editorMcp.test.js`

**Interfaces:**
- Consumes: `verifyBearer(req,{scope:'editor'})`, `editorActor`.
- Produces: `TOOLS` (имена ниже), `callEditorTool(actor, name, args) → object` (тело ответа; `{ok:false,error}` → `isError`). Аннотации: `readOnlyHint` для `editor_status`, `editor_instructions`, `*_read_*`, `*_journal`, `news_check`; `destructiveHint` для `*_fail_*`, `news_drop_article`, `*_publish`, `*_corrections_submit`, `*_corrections_rollback`; `openWorldHint: false` у всех.
- Инструменты фазы A (каждый — тонкая обёртка над тем же вызовом сервиса, что и маршрут, номер строки маршрута указан):
  - `editor_status()` → `{ news: { edition: harvester.nextEdition() (только id/slot/retry/counts), orders_open: orders.list({status:'open'}).length, card_translations_waiting }, media: { job: queue.nextForDot() (id/title/duration/retry), candidates_untranslated }, instruction: { version, updated } }`.
  - `editor_instructions({ topic: 'workflow' | 'news' | 'media' })` → `{ version, text }`: `workflow` = `editor/instruction.md`, `news` = текущий `createDotTask().get().text`, `media` = текст `mediaqueue/mediaDotTask`.
  - `news_orders_list({status})` → `orders.list` (`news/newsRoutes.js:146`); `news_fail_order({order_id, reason})` → `orders.fail(actor, id, reason)` (`:185`).
  - `news_card_translations_next({limit≤50})` → `cardTranslations.next` (`:66`); `news_card_translations_submit({items})` → `cardTranslations.submit` (`:79`).
  - `news_corrections_submit({batch, targets, idempotency_key?})` → `repo.applyCorrections(actor, body, meta)` (`:377`). `meta.source = 'editor:' + label`, `actorLabel = 'editor:' + editor_id`. `news_corrections_journal({limit})`; `news_corrections_rollback({batchId|correctionId})` (`:392`).
  - `media_corrections_submit` / `media_corrections_journal` / `media_corrections_rollback` → `corrections.apply`, `corrections.rollback` с `{ editorId }` (`mediaqueue/mediaQueueRoutes.js:471,483`) и журнал оттуда же.
  - `media_candidates()` / `media_candidates_submit({translations, previews, picks})` → то же, что `GET/POST /api/media-queue/editor/candidates` (`mediaQueueRoutes.js:203-215`).
- `editor/instruction.md` (по-русски, `_Обновлено: 2026-12-11_`, версия = sha256 текста, первые 12 символов): цикл работы через инструменты. Сначала `editor_status`. Порядок: заказы владельца → выпуск → «Обзор дня» → карточки → Медиатека. Таблица «REST dot → инструмент». Отсылка «правила содержания — `editor_instructions({topic:'news'|'media'})`, разделы про zip и `build-pack.js` к тебе не относятся: это делает сервер». Правило «не бери заказ или видео, если не собираешься доделать в этом чате: аренда 4 часа отнимает его у dot».

- [ ] **Step 1: Tests** в `tests/editorMcp.test.js` (харнесс как в `tests/assistantMcp.test.js`):
  - `401 without token`, `401 with orders-scope token`, `tools/list returns the phase-A names`.
  - `news_card_translations_submit` пишет через подставной `cardTranslations` и передаёт тело без изменений.
  - `news_corrections_submit` вызывает `applyCorrections` с `actor.kind==='editor'` и `actor.editor_id` подключения.
  - `editor_instructions({topic:'news'})` возвращает текст, начинающийся с `# Задание для dot`; `workflow` — с версией из 12 hex-символов.
  - `unknown tool → isError UNKNOWN_TOOL`; исключение сервиса → `SERVER_ERROR`, процесс жив.
- [ ] **Step 2: Run** `node --test tests/editorMcp.test.js` → FAIL.
- [ ] **Step 3: Implement** по Interfaces.
- [ ] **Step 4: Run** `node --test tests/editorMcp.test.js tests/assistantMcp.test.js` → PASS; `npm test` → зелёный.
- [ ] **Step 5: Commit** `feat(editor): /mcp/editor with status, instructions, card translations, corrections, candidates`.

**Выпуск 1:** версия +1, `CHANGELOG.md`, bump SW/`?v=`, `--write-lock`; продовые проверки → один коммит → пуш → деплой. Живая проверка: в Claude добавить коннектор `https://linguistpro.kolosei.com/mcp/editor`, выполнить `editor_status`, перевести 3 карточки и убедиться в `/api/news/list?kind=slice`.

---

## Фаза B — выпуски Новостей без zip у ассистента (выпуск 2)

### Task 4: рабочая папка выпуска на сервере

**Files:**
- Create: `editor/workspace.js`
- Test: `tests/editorWorkspace.test.js`

**Interfaces:**
- Produces: `createWorkspace({ root, now }) → ws`:
  - `ws.open(editorId, kind: 'edition'|'order', refId, zipBuffer) → { work_id }`: распаковка в `root/<editorId>/<work_id>/` (`work_id = kind[0] + '_' + refId`); повтор с тем же refId отдаёт существующую папку, не перетирая заполненное. Защита от zip-slip: имена с `..` и абсолютные пути → `ZIP_ENTRY_INVALID`.
  - `ws.merge(work_id, zipBuffer)` — добавить черновики (extras) без перезаписи существующих файлов.
  - `ws.dir(editorId, work_id) → path | null` — только своя папка; чужой editorId → null.
  - `ws.drafts(dir) → [{ draft, title_he, rows, rework_reason|null, filled: { rows_done, gloss_rows, fields_missing[] } }]` — по `*.draft.json` в корне и в `rework/`, причины из `harvest.json` → `rework[].reason`.
  - `ws.sweep()` — удалить папки старше 24 ч (по mtime метки `.touched`); вызывается при каждом `open`.
  - `ws.close(editorId, work_id)` — удалить папку после публикации.

- [ ] **Step 1: Tests:** `open twice keeps filled draft`; `zip-slip entry refused`; `other editor cannot see dir`; `sweep removes 25h-old, keeps 1h-old`; `drafts lists rework with reason`. Фикстура — маленький zip, собранный в тесте: 1 черновик + `rework/` + `harvest.json` по образцу из `tests/newsBuildPack.test.js`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(editor): server-side news workspace`.

### Task 5: взять выпуск, заказ, добор

**Files:**
- Modify: `editor/tools.js`
- Test: `tests/editorNewsTake.test.js`

**Interfaces:**
- Consumes: `ws` из Task 4, `editorActor`.
- Produces инструменты:
  - `news_take_edition()` → `harvester.nextEdition()`; если не null — `harvester.downloadEdition(id, { lease: true })` (аренда как у dot), файл → `ws.open(editor_id,'edition',id,buf)`. Ответ: `{ work_id, edition: {edition_id, slot, retry}, articles: ws.drafts(...), overview_items: n, candidates: n, orders_open: n }`. Строк статей в ответе нет.
  - `news_take_order({order_id})` → `orders.take(actor,id)` → `harvester.orderForOwner(o, actor)` → `orders.setArchiveOrder` (повторяет `news/newsRoutes.js:157-170`, при ошибке `orders.noteError`) → `ws.open(editor_id,'order',order_id,r.buffer)`.
  - `news_order_extras({work_id, items:[{item_key,note_ru}] ≤10})` → `harvester.orderExtras(edition_id, items)` → `ws.merge`. Коды отказов — `EXTRAS_STATUS` из `newsRoutes.js` как есть.
  - `news_candidates({work_id})` → содержимое `candidates.json`, `interests.md`, `reading.json` из папки (усечённое до 200 КБ).

- [ ] **Step 1: Tests** (подставной harvester с zip-фикстурой):
  - `take_edition leases with lease:true and returns toc without rows`; размер JSON ответа на 30 черновиках по 200 строк < 200 КБ.
  - `second editor after lease gets edition:null` (подставной `nextEdition` возвращает null после аренды); `same editor again returns same work_id`.
  - `take_order failure notes error on the order`.
  - `extras >10 → ORDER_TOO_LARGE without calling harvester`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(editor): take news edition, owner order, extras into the workspace`.

### Task 6: чтение и заполнение статьи и «Обзора дня»

**Files:**
- Create: `editor/newsDraft.js` (чистые функции над объектом черновика)
- Modify: `editor/tools.js`
- Test: `tests/editorNewsDraft.test.js`

**Interfaces:**
- Produces `editor/newsDraft.js`:
  - `readArticle(draft, { from = 0, to = from + 99 }) → { fields: { title_he, subtitle_he, title_ru, subtitle_ru, summary_ru, sensitive, glossary, questions… }, photos: [{ file, caption_he, caption_ru, alt_ru }], rows: [{ i, p, he_plain, he_niqqud, ru, translit, translit_ru, has_gloss }], row_count }` — версия `OR` по формату §5. Не больше 100 строк за раз.
  - `applyArticle(draft, glossLayer, { fields?, photos?, rows?: { from, to, items }, gloss_rows? }) → { draft, glossLayer, problems: [{ row?, code }] }`. Запись только в разрешённые поля (список «Заполнить» в `news/harvest/dotTask.md` Часть 1). Попытка тронуть `he_plain`, `p`, `source*`, `title_he`, `subtitle_he`, `learning.story_key`, фото `file/source_url/credit_he/caption_he/after_p` → `FIELD_FORBIDDEN` по этой строке, остальное применяется. Число `items` должно быть равно `to - from + 1`, иначе `ROWS_RANGE_MISMATCH`. Слой пишется в `or.word-gloss-ai.json` в папке статьи, ссылка `word_gloss_ai` на версии `OR` ставится автоматически. Проверка строки слоя — `MaterialArchive.wordGlossLayerReport`, как в `assistant/orderWork.js:300`.
  - `readOverview(ov) → [{ idx, item_key, title_he, subtitle_he, lead_he, title_ru, subtitle_ru, lead_ru, changed, context_title_ru }]` — только элементы с пустыми `*_ru` или с `changed: true`.
  - `applyOverview(ov, { items: [{ item_key, title_ru?, subtitle_ru?, lead_ru? }], excluded_items? }) → { ov, problems }`. Иврит, порядок и сюжеты не меняются. Если есть `excluded_items` → `schema_version: 3` по правилу из `dotTask.md`. Неизвестный `item_key` → `OVERVIEW_ITEM_NOT_FOUND`.
- Инструменты: `news_read_article({work_id, draft, from, to})`, `news_submit_article({work_id, draft, fields?, photos?, rows?, gloss_rows?})` (запись атомарная: tmp + rename), `news_drop_article({work_id, draft, reason})` (удаляет черновик и его папку; в `rework/` — то же самое), `news_read_overview({work_id})`, `news_submit_overview({work_id, items, excluded_items?})`.

- [ ] **Step 1: Tests** (`tests/editorNewsDraft.test.js`, черновик-фикстура из `tests/newsBuildPack.test.js`):
  - `applyArticle writes ru/he_niqqud/translit for rows 0..2 and leaves he_plain/p byte-identical`.
  - `he_plain in items → FIELD_FORBIDDEN for that row, others applied`.
  - `gloss_rows with wrong word count rejected with reason, others stored, OR.word_gloss_ai set`.
  - `readArticle caps at 100 rows`.
  - `applyOverview fills only *_ru; hebrew and order unchanged`; `excluded_items switches schema_version to 3`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(editor): read and fill news drafts and the day overview`.

### Task 7: проверка и публикация пакета

**Files:**
- Modify: `editor/tools.js`, `scripts/news/build-pack.js` (только если `buildPack` не возвращает отчёт при `checkOnly` в машинном виде — тогда добавить возврат `{ articles: [{ draft, ok, problems }], overview, rejected }` не меняя CLI-вывод)
- Test: `tests/editorNewsPublish.test.js`

**Interfaces:**
- Consumes: `buildPack(dir, { checkOnly, out, producer })` из `scripts/news/build-pack.js`, `repo.ingestPack(actor, buffer)` (`db/newsRepo.js:379`, через `ingestPackIndexed`, как маршрут), лимит пакетов в час — тот же счётчик, что `overPackLimit`. Счётчик выносится из `mountNewsRoutes` в `news/newsPackRate.js` и используется в обоих местах.
- Produces инструменты:
  - `news_check({work_id})` → `buildPack(dir,{checkOnly:true, producer: label})` → `{ articles: [{ draft, ok, problems }], overview_ok, missing: [...] }`.
  - `news_publish({work_id})` → `buildPack(dir,{ out: dir/'.pack.zip', producer: label })` → `ingestPack(actor, bytes)` → `{ receipt, links: [/news.html?…] }`. После успеха — `ws.close`. Квитанция сохраняется в `dir/.receipt.json` **до** `close`, а `close` откладывается на 1 час. Повтор `news_publish` в этот час возвращает сохранённую квитанцию, а не ошибку «нет папки».

- [ ] **Step 1: Tests** (реальная БД новостей по образцу `tests/newsBuildPack.test.js` + `createNewsRepo`):
  - `check reports missing translation per draft`.
  - `publish ingests, receipt.totals.published ≥ 1, producer.name === 'Claude'`.
  - `publish twice → same receipt, one row in news_packs`.
  - `rate limit shared with HTTP route → NEWS_PACK_RATE_LIMIT`.
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm test` зелёный. **Step 5: Commit** `feat(editor): check and publish a news pack built on the server`.

**Выпуск 2:** в `editor/instruction.md` — раздел «Выпуск Новостей» (take → по статьям read/submit частями по 100 строк → overview → check → publish → сообщи владельцу квитанцию). Версия +1, CHANGELOG, проверки, пуш, деплой. Живая проверка: с iPhone Claude делает заказ владельца одной статьи («Сделать учебной»), статья видна в ленте, dot в это время получает заказ занятым.

---

## Фаза C — очередь Медиатеки (выпуск 3)

### Task 8: ASR-ZIP → сегменты в рабочей папке

**Files:**
- Create: `editor/mediaJob.js`
- Modify: `editor/tools.js`
- Test: `tests/editorMediaJob.test.js`

**Interfaces:**
- Consumes: `queue.nextForDot()`, `queue.takeForDot(jobId, editorId)`, `queue.asrZipPath(jobId)`, `queue.dotFail(jobId, editorId, {reason})` (`mediaqueue/mediaQueueRepo.js:209-288`), `ws`.
- Produces `editor/mediaJob.js`:
  - `segmentsFromAsrZip(buffer) → { segments: [{ i, start_ms, end_ms, text }], gaps: [...], qc: {...} }`. Источник — `raw/segments.json` (`{segments:[{start,end,text}]}` в секундах) или `raw/segments.jsonl`; `review.json` → `gaps`; `qc.json` как есть. Пустые сегменты отбрасываются, порядок по `start_ms`.
  - `media_next_job()`, `media_take_job({job_id})` → `{ work_id, job: {job_id, url, title, channel_title, duration_sec}, segment_count, gaps, qc }`. `media_read_segments({work_id, from, to})` — не больше 100.
  - `media_submit_rows({work_id, from, to, rows})`: строка = сегмент один к одному (v1 без слияния и разбиения) `{ he_plain, he_niqqud, translit, translit_ru, ru, en?, gloss?, drop? }`. `drop: true` — сегмент без речи. Тайминг не принимается: он всегда из ASR.
  - `media_set_quality({work_id, limitations: [string ≤ 300] ≤ 30})`, `media_fail_job({job_id, reason})`.

- [ ] **Step 1: Tests:** `segments.json seconds → ms, sorted, empty dropped`; `jsonl variant`; `take_job leases via takeForDot with connection editor_id`; `submit with start_ms in row ignored, timing stays ASR`; `fail passes reason`.
- [ ] **Step 2–4:** FAIL → implement → PASS. **Step 5: Commit** `feat(editor): mediatheque job segments in the workspace`.

### Task 9: сборка учебного архива на сервере и публикация

**Files:**
- Create: `editor/mediaArchive.js`
- Modify: `editor/tools.js`
- Test: `tests/editorMediaArchive.test.js`

**Interfaces:**
- Consumes: `Core.buildPackageFiles(input, {mode:'snapshot'})` (`public/js/portable-learning-package-core.js:308`), `Portable.zipFiles(files,'nodebuffer')` (`public/js/studio-portable-learning-package.js`), `Playback.append(null, {url})`, `dailyPublisher.publish(jobId, editorId, bytes)`.
- Produces: `buildMediaInput({ job, segments, rows, limitations, label, now }) → input` той же формы, что `tests/helpers/mediathequeArchiveFixture.cjs`:
  - raw-ревизия = сегменты ASR (`authority.text:'import'`), corrected = `he_plain` строк без `drop` (`authority.text:'assistant'`, тайминг `'import'`);
  - строки таблицы с `field_meta` `{authority:'assistant', status:'current'}`; `word_gloss_ai_layer` из `gloss` строк;
  - `playback_source` — YouTube `job.url`; `quality_report` = `{ ok, row_count, limitations }`;
  - `canonical_sha256` и прочие хеши считаются честно (sha256 канонического JSON), а не заглушками фикстуры.
  - `media_sha256`: взять то, что принимает `inspectArchive` для YouTube-материала. Сначала посмотреть, что в архивах dot (материалы «Видео дня» на проде, `publication_archive` в `source_meta`), а не выдумывать.
- Инструмент `media_publish({work_id, title_ru?, tags?})` → buildMediaInput → zip → `dailyPublisher.publish` → `{ material, url }`. Повтор возвращает тот же материал (publish идемпотентен по архиву). Поэтому архив собирается детерминированно: `exported_at` = время первого `media_publish`, сохранённое в папке.

- [ ] **Step 1: Tests** (харнесс `setup()` из `tests/mediaDailyPublisher.test.js`):
  - `publish from 3 ASR segments → material in m_daily_video, rows 3, timings equal ASR`.
  - `dropped segment absent from table, raw track keeps it`.
  - `publish twice → one material, second answer repeat:true`.
  - `archive for another video → MATERIAL_SOURCE_MISMATCH` (подменённый `job.url`).
- [ ] **Step 2–4:** FAIL → implement → PASS; `npm test` зелёный. **Step 5: Commit** `feat(editor): build and publish a mediatheque lesson from the assistant's rows`.

**Выпуск 3:** раздел «Медиатека» в `editor/instruction.md`; версия +1, CHANGELOG, проверки, пуш, деплой. Живая проверка: короткое видео (3–5 мин), поставленное владельцем → Claude делает урок → он открывается в Зале, видео YouTube играет, строки идут по таймингу. До этого dot тем же заданием не получает.

---

## После выпуска 3

- Обновить `docs/planning/ASSISTANT_CHATGPT_CATALOG.md`: раздел «Редакторское подключение (только владелец, в каталог не подаётся)».
- Запись в память: `/mcp/editor`, scope `editor`, Claude подключён.
- Наблюдение в `docs/planning/OBSERVATIONS_LOG.md`: страница `/agents/` и `llms-full.txt` (на которые ссылался Claude) в репозитории не найдены. Выяснить, откуда их отдаёт прод, и описать на них оба подключения.
