# Коннектор «ИИ-ассистент», этап А: сервер и замер — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** выпустить на прод узкий коннектор `/mcp/assistant` (OAuth 2.1 + PKCE + динамическая регистрация, вход через Google), очередь заказов и серверную сборку материала, чтобы провести замер §7.2 на ChatGPT Pro и Plus: ассистент берёт заказ по расписанию при закрытом чате и выключенном ПК, сдаёт части, и материал появляется в «Моих материалах» только у хозяина.

**Architecture:** новый модуль `assistant/` со своей схемой БД. Вся логика живёт в модулях с внедрёнными зависимостями, а в `server.js` добавляется одна строка установки маршрутов. Сервер авторизации написан вручную. Токены непрозрачные, в БД хранится только их sha256. Никакого `oidc-provider` и ничего из AA2–AA4. MCP работает через `@modelcontextprotocol/server` с 5 инструментами. Готовый заказ сервер кладёт в облачную копию текстов хозяина (`learner_artifacts`, kind `text_bundle`), и Студия получает материал обычной синхронизацией ☁.

**Tech Stack:** Node.js, Express, sqlite3, `@modelcontextprotocol/server` и `@modelcontextprotocol/node` (уже в зависимостях), `node:test`, linkedom для тестов страницы.

**Spec:** `docs/superpowers/specs/2026-12-10-personal-dot-studio-design.md` §7, особенно §7.2.

**Этап Б** — отдельный план после замера: Студия (провайдер «ИИ-ассистент», окно подключения, «Заказать у ассистента», значок «Заказы: N»), правки, фильтры Библиотеки, каталог ChatGPT. Его параметры (размер части, нужен ли режим разработчика на Plus) даёт замер. Поэтому сейчас он не планируется.

## Решения строителя (отступления от спеки — владелец может отклонить)

1. **Доставка через облачную копию текстов, а не через архив LPLP v2.**
   - В спеке написано: «сервер собирает LPLP v2… `GET /api/me/assistant/deliveries`… квитанция».
   - Нашлось, что текстовые материалы dot уже превращаются в материал без архива. Это `mediaqueue/dotCorpora.js#textMaterial`: строки с `field_meta` плюс слой ИИ дают снимок `{library:{texts:[text]}}`. Личные тексты человека — это `text_bundle` в `learner_artifacts`, и их тянет обычная синхронизация ☁ (её проверили на проде 3.11.968).
   - Сервер кладёт готовый текст туда. Материал сам появляется на всех устройствах человека, без нового пути импорта, без хранения архива и без квитанции.
   - Проверки спеки остаются: `ORDER_TEXT_MISMATCH`, покрытие всех строк, обязательные поля, слой `word-gloss-ai-layer-v1` через `publication/materialArchive.js`.
   - Цена ошибки: если окажется, что Студии нужен именно архив (медиа в проекте 3), добавим его тогда. Заказы с файлами всё равно потребуют отдельной доставки.
2. **Сервер авторизации написан вручную**, без `oidc-provider`. Нужно немного: регистрация клиента, authorize, token, refresh, revoke, PKCE S256 и одна область доступа `orders`. Ручной код проще проверить тестами. Конфигурация `oidc-provider` в AA2 оказалась ловушкой (ресурс, аудитория JWT).
3. **Без переменной окружения-выключателя**: коннектор работает всегда (см. память «env var — не канал включения»). Ссылок на него в интерфейсе нет, кроме служебной страницы `/assistant.html`.
4. **Облачная копия включается сама при входе через Google** (предложение владельца 2026-12-10, утверждено). Если в `consent_records` по `cloud_texts` нет ни одной записи, при входе через Google (новый аккаунт или привязка) сервер записывает согласие текущей версии карты (`v2`, константа из `public/js/cloud-sync.js`). Явный отказ в прошлом уважается. `privacy.html` и окно ☁ говорят об этом прямо, выключить можно в ☁. Заказ без согласия всё равно отвечает `CLOUD_CONSENT_REQUIRED`: такое бывает только у того, кто сам выключил облако.

## Global Constraints

- Провайдер материала — `assistant`, рядом хранится `assistant_name` из подключения (имя клиента при регистрации).
- Токен даёт доступ **только** к заказам своего `user_id` и сессией приложения не становится. Одно активное подключение на пользователя.
- Статусы: `QUEUED → TAKEN → READY → RECEIVED`, плюс `CANCELLED`, `FAILED` (3 брака подряд), `DECLINED` (ассистент отказался с причиной). Аренда 4 ч.
- `inputs_json` — массив типизированных вложений, сейчас только `{type:"text", text}`.
- Лимиты: до 20 открытых заказов на человека, до 400 строк в заказе.
- Инструкция по качеству возвращается в `next_order` и имеет версию. Источник — `mediaqueue/dotTask.md`, но без упаковки, хэшей и ZIP.
- Сверка: `he_plain` строк совпадает с текстом заказа, иначе `ORDER_TEXT_MISMATCH`. Все строки покрыты, обязательные поля есть.
- Повтор той же части идемпотентен, а повтор `finish_order` не создаёт дубль.
- Владелец подключает своего dot тем же путём; `lpne_` и ПК-схема не трогаются.
- Репозиторий PUBLIC: никаких секретов. Тексты для людей пишутся на русском и других языках через локали (`tt()` без запасного текста не работает, ключи добавлять во все три локали).
- Выпуск — один полный коммит и один пуш, перед пушем проверки прода (df, coolify-db healthy, уборка образов, builder prune).

## Review Focus

1. **Чужой токен и чужой заказ.** Токен пользователя A и `order_id` пользователя B → `ORDER_NOT_FOUND`, без утечки статуса. Тест в задаче 4.
2. **ChatGPT регистрируется заново на каждое подключение и шлёт `resource`.** Повторная регистрация допустима. Токен, выданный с `resource` другого адреса, отвергается. Тест в задаче 3.
3. **Сдача после истечения аренды или после отмены человеком** → `ORDER_NOT_TAKEN` или `ORDER_STATE`, и в библиотеку ничего не попадает. Тест в задаче 2.
4. **Строка с иным ивритом.** Пробелы по краям и знаки огласовки в `he_plain`: сверка идёт после `trim` и удаления огласовки (U+0591–U+05C7), иначе честный ассистент получит ложный брак. Тест в задаче 2.
5. **Человек отключил ассистента посреди работы.** Отозванный токен сразу даёт 401 на следующем вызове, а аренда возвращается в очередь по истечении. Тест в задаче 3.

---

### Task 0: Облачная копия включается при входе через Google

**Files:**
- Modify: `auth/googleSignInRoutes.js` (успешный вход, режимы login и link), `public/privacy.html` (RU+EN), `public/library.html` / `public/js/library-ui.js` (строка в ☁: «Облачная копия включена — тексты доступны на любом устройстве после входа»), локали.
- Test: `tests/googleSignInRoutes.test.js`, `tests/legalPages.test.js`

**Interfaces:**
- Consumes: `identityRepo.recordConsent(userId, 'cloud_texts', true, version)`; версия берётся через `require` той же константы, что у сервера для `hasConsentVersioned` (найти grep `CLOUD_TEXTS_CONSENT_VERSION`). Совпадение получается по построению, строка не копируется.
- Produces: `ensureCloudConsentOnSignIn(userId) → 'granted'|'kept'|'refused-before'` в том же файле, внедряется в маршруты.

- [ ] **Step 1:** Тесты: `first Google sign-in grants cloud_texts v2`, `a person who once refused keeps it off`, `an existing grant is not rewritten`, `privacy page says the cloud copy turns on at Google sign-in and how to turn it off`.
- [ ] **Step 2:** `node --test tests/googleSignInRoutes.test.js tests/legalPages.test.js` → FAIL.
- [ ] **Step 3:** Реализовать, добавить ключи локалей и выполнить `--write-lock`.
- [ ] **Step 4:** Тот же запуск → PASS.
- [ ] **Step 5:** Коммит `feat(accounts): cloud copy on at Google sign-in`.

### Task 1: Схема и хранилище заказов

**Files:**
- Create: `migrations/122_assistant_orders.sql`, `migrations/down/122_assistant_orders.down.sql` (перед созданием сверить последний номер в `migrations/`; если 122 занят, взять следующий свободный)
- Create: `assistant/ordersRepo.js`
- Test: `tests/assistantOrdersRepo.test.js` (тестовая БД — как в `tests/accountLimits.test.js`: одна на файл через `test.before`/`test.after`)

**Interfaces:**
- Produces: `createOrdersRepo({ db, now = () => new Date().toISOString(), rid })`, который возвращает:
  - `create(userId, { kind:'material', inputs:[{type:'text',text}], options, title, tags }) → order`
  - `take(userId) → order|null` — старейший `QUEUED` или `TAKEN` с истёкшей арендой. Ставит `TAKEN` и `lease_until = now + 4h`.
  - `get(userId, orderId) → order|null`
  - `listOpen(userId)`, `list(userId, {limit})`
  - `putPart(userId, orderId, {from, to, rows, layer}) → {ok, stored:'new'|'same'}`
  - `parts(orderId)`
  - `setStatus(userId, orderId, from:string[], to, patch) → boolean`
  - `recordFailure(userId, orderId, code) → attempts`
  - `event(orderId, userId, type, detail)`, `events(userId, orderId)`
  - `cancel(userId, orderId)` — только из `QUEUED` или `TAKEN`
- Таблицы:
  - `assistant_orders` — колонки по спеке §7.2.
  - `assistant_order_parts(order_id, row_from, row_to, body_json, body_sha256, PRIMARY KEY(order_id,row_from,row_to))`.
  - `assistant_order_events(id, order_id, user_id, type, detail_json, at)`.
  - Все с `user_id` и `REFERENCES users(id) ON DELETE CASCADE`. Удаление аккаунта (3.11.968) должно чистить их: проверить, что `purge` в `identityRepo` проходит по таблицам с `user_id`, иначе добавить их в список.

- [ ] **Step 1: Написать тесты**
  - `create rejects the 21st open order` → `OPEN_ORDERS_LIMIT`
  - `create rejects more than 400 lines` → `ORDER_TOO_LONG` (строка — непустая строка текста после `split('\n')`)
  - `take leases for 4 hours and re-offers after expiry`: время передаётся через `now`
  - `take never returns another user's order`
  - `putPart same body twice is idempotent, a different body for the same range replaces it`: `stored:'same'`, затем `'new'`
  - `cancel works only from QUEUED/TAKEN`
  - `deleting the user removes orders, parts and events`
- [ ] **Step 2:** `node --test tests/assistantOrdersRepo.test.js` → FAIL (модуля нет).
- [ ] **Step 3:** Реализовать миграцию и `assistant/ordersRepo.js`.
- [ ] **Step 4:** Тот же запуск → PASS. Плюс `node --test tests/migrations*.test.js` → PASS.
- [ ] **Step 5:** Коммит `feat(assistant): orders store`.

### Task 2: Приём частей, сборка и доставка

**Files:**
- Create: `assistant/orderWork.js`, `assistant/instruction.md` (инструкция для ассистента; первая строка `version: 1`)
- Test: `tests/assistantOrderWork.test.js`

**Interfaces:**
- Consumes: ordersRepo (Task 1); `publication/materialArchive.js#{boundedFieldMeta, wordGlossLayerReport}`; `db/learnerArtifactsRepo.js#{put, hasConsent}`; `auth/accountGuards.js#cloudQuotaFor`.
- Produces: `createOrderWork({ repo, artifacts, quotaFor, now })`, который возвращает:
  - `nextOrder(userId) → {order:{order_id,title,lines:[string],options}, instruction:{version,text}} | {order:null}`
  - `submitPart(userId, orderId, {row_from, row_to, rows, word_gloss_ai_layer?}) → {ok:true, accepted_rows, missing_ranges} | {ok:false, error, detail}`
  - `finishOrder(userId, orderId) → {ok:true, status:'READY', text_key} | {ok:false, error, attempts}`
  - `declineOrder(userId, orderId, reason)`
  - `orderStatus(userId, orderId)`
- Поля строки: `he_plain` обязательно; `he_niqqud`, `translit`, `translit_ru`, `ru` обязательны, если опция включена (по умолчанию все включены); `en` по опции; `field_meta` проходит через `boundedFieldMeta`. Карта полей та же, что `FIELDS` в `mediaqueue/dotCorpora.js`: взять оттуда, вынеся в общий модуль, а не копировать.
- Сборка текста делается по образцу `dotCorpora#textMaterial`, со значениями:
  - `text_key = 'assistant:' + order_id`;
  - `source_meta.assistant = { name, order_id, ordered_at, delivered_at }`;
  - `provider: 'assistant'`.
- Запись: `artifacts.put(userId, 'assistant', {artifact_key:text_key, updated_at:now, payload:{library:{texts:[text]}}}, {quotaBytes})`.
- После `READY` части и `inputs_json` стираются, остаётся строка заказа с `title` и событиями.

- [ ] **Step 1: Написать тесты**
  - `submitPart rejects a row whose he_plain differs` → `ORDER_TEXT_MISMATCH`, `detail.row`
  - `he_plain matches after trim and niqqud removal`
  - `submitPart rejects a missing required field` → `ROW_FIELD_MISSING`, `detail:{row, field}`
  - `submitPart outside the order range` → `PART_RANGE_INVALID`
  - `finishOrder with uncovered rows` → `ORDER_ROWS_MISSING`, `missing_ranges`
  - `third failed finish moves the order to FAILED with the last code`
  - `finishOrder writes one text_bundle for the owner only; a second finish returns the same text_key and writes nothing`
  - `a part after lease expiry or cancel is refused` → `ORDER_NOT_TAKEN` / `ORDER_STATE`
  - `a rejected gloss layer is reported but does not fail the order`: `gloss_rows_rejected`
  - `nextOrder returns instruction version 1 and text`
  - `no cloud consent` → `CLOUD_CONSENT_REQUIRED` уже при `create`. Проверка живёт в маршруте задачи 5, тест там же.
- [ ] **Step 2:** `node --test tests/assistantOrderWork.test.js` → FAIL.
- [ ] **Step 3:** Реализовать `assistant/orderWork.js`. Написать `assistant/instruction.md`: поля и `field_meta`, слой `word-gloss-ai-layer-v1`, коды ошибок, части не длиннее 100 строк до замера, «текст исправляй по смыслу, не пересказывай», «если заказ не на иврите или выполнить нельзя — `decline_order` с причиной».
- [ ] **Step 4:** Тот же запуск → PASS.
- [ ] **Step 5:** Коммит `feat(assistant): part checks, assembly into the owner's cloud texts`.

### Task 3: Сервер авторизации для ассистентов

**Files:**
- Create: `migrations/123_assistant_oauth.sql` (+down), `assistant/oauth.js`, `public/assistant-consent.html`, `public/js/assistant-consent.js`
- Test: `tests/assistantOauth.test.js`

**Interfaces:**
- Consumes: `requireUser(req,res)` и `requireCsrf` из сервера (внедряются); вход Google из 3.11.968 (`/api/auth/google/start?return=…&mode=login`; `return` ≤ 200 символов).
- Produces:
  - `createAssistantOAuth({ db, origin, now })`, который возвращает `{ install(app, deps), verifyBearer(req) → {user_id, connection_id, client_name} | null, revokeForUser(userId), connection(userId) → {client_name, created_at, last_seen_at} | null }`
- Таблицы:
  - `assistant_oauth_clients(client_id, client_name, redirect_uris_json, created_at)`
  - `assistant_oauth_requests(id, client_id, redirect_uri, state, code_challenge, resource, expires_at)` — 10 мин
  - `assistant_oauth_codes(code_sha256, request_id, user_id, expires_at, used_at)` — 2 мин
  - `assistant_connections(connection_id, user_id UNIQUE, client_id, client_name, created_at, last_seen_at, revoked_at)`
  - `assistant_tokens(token_sha256, connection_id, kind 'access'|'refresh', expires_at)` — access 1 ч, refresh 30 дней с ротацией
- Маршруты (`ISSUER = origin`, `RESOURCE = origin + '/mcp/assistant'`):
  - `GET /.well-known/oauth-protected-resource/mcp/assistant` → `{resource, authorization_servers:[origin], scopes_supported:['orders']}`
  - `GET /.well-known/oauth-authorization-server` → `issuer`, `authorization_endpoint /assistant-oauth/authorize`, `token_endpoint /assistant-oauth/token`, `registration_endpoint /assistant-oauth/register`, `revocation_endpoint /assistant-oauth/revoke`, `code_challenge_methods_supported:['S256']`, `grant_types_supported:['authorization_code','refresh_token']`, `token_endpoint_auth_methods_supported:['none']`, `scopes_supported:['orders']`. Перед тем как занять этот путь, проверить grep, что его не держит AA2: там путь `/.well-known/oauth-authorization-server/oauth`, это другой путь.
  - `POST /assistant-oauth/register` — открытая регистрация. Только `redirect_uris` с `https:` (или `http://localhost`/`127.0.0.1`), `client_name` до 80 символов. Ответ 201 `{client_id, client_name, redirect_uris, token_endpoint_auth_method:'none'}`. Лимит — 20 регистраций в минуту с одного IP.
  - `GET /assistant-oauth/authorize` проверяет клиента, `redirect_uri`, `response_type=code`, `code_challenge_method=S256`, а `resource`, если он есть, должен быть равен `RESOURCE`. Затем сохраняет запрос и делает 302 на `/assistant-consent.html?i=<id>`.
  - `GET /assistant-oauth/request/:id` (JSON для страницы согласия) → `{client_name, redirect_host, signed_in}`.
  - `POST /assistant-oauth/request/:id/approve` (сессия + CSRF): создаёт или заменяет подключение пользователя (старые токены отзываются) и возвращает `{redirect: redirect_uri?code=…&state=…}`.
  - `POST …/deny` → `{redirect: …?error=access_denied&state=…}`.
  - `POST /assistant-oauth/token`:
    - `authorization_code` с проверкой PKCE, одноразовым кодом и тем же `client_id`/`redirect_uri`;
    - `refresh_token` с ротацией;
    - ответ `{access_token, token_type:'Bearer', expires_in:3600, refresh_token, scope:'orders'}`;
    - ошибки в формате RFC 6749 (`invalid_grant` и т. п.).
  - `POST /assistant-oauth/revoke`.
- Страница согласия:
  - без входа показывает «Войти через Google». Её `return` — это `/assistant-consent.html?i=<id>`.
  - после входа показывает текст «<client_name> сможет: брать ваши заказы LinguistPro и сдавать готовые материалы. Не сможет: видеть остальную библиотеку, ваши настройки и данные других людей.», а под ним кнопки «Разрешить» и «Отказать».
  - Тексты идут через локали `assistantConsent.*` (ru/en/he).

- [ ] **Step 1: Написать тесты** (express + supertest-подобный `fetch` к `app.listen(0)`, как в `tests/googleSignInRoutes.test.js`):
  - `discovery documents name the resource and S256`
  - `register accepts an https redirect and refuses http non-localhost`
  - `authorize refuses a foreign resource`
  - `full flow: register → authorize → approve → token → refresh rotates and the old refresh is dead`
  - `a code works once and only with its verifier`
  - `approving again replaces the connection and kills the old tokens`
  - `revokeForUser makes verifyBearer return null at once`
  - `verifyBearer updates last_seen_at`
  - `approve without a session is 401, without CSRF 403`
  - `consent page shows sign-in to a guest and the allow text to a signed-in person` (linkedom)
- [ ] **Step 2:** `node --test tests/assistantOauth.test.js` → FAIL.
- [ ] **Step 3:** Реализовать миграцию 123, `assistant/oauth.js`, страницу и JS, ключи локалей; затем `node tests/i18n.smoke.js --write-lock`.
- [ ] **Step 4:** Тот же запуск → PASS. Плюс `node --test tests/i18n.smoke.js` → PASS.
- [ ] **Step 5:** Коммит `feat(assistant): OAuth 2.1 for assistants with Google sign-in`.

### Task 4: MCP-точка `/mcp/assistant`

**Files:**
- Create: `assistant/mcp.js`
- Test: `tests/assistantMcp.test.js`

**Interfaces:**
- Consumes: `verifyBearer` (Task 3); `createOrderWork` (Task 2). Образец связки `Server`/`createMcpHandler`/`toNodeHandler`: `agent/access/mcpAdapter.js`. Из него берётся только транспорт, без его гейтов и схем.
- Produces: `installAssistantMcp(app, { oauth, work, origin })`.
  - `POST /mcp/assistant` без токена или с неверным токеном → 401 с `WWW-Authenticate: Bearer resource_metadata="<origin>/.well-known/oauth-protected-resource/mcp/assistant"`.
  - Тело до 512 КБ. На замере это даёт часть примерно на 100 строк с полями и слоем.
  - Инструменты (описания для агента — короткие, по-английски, с указанием «call next_order first»):
    - `next_order {}`
    - `submit_part {order_id, row_from, row_to, rows[], word_gloss_ai_layer?}`
    - `finish_order {order_id}`
    - `decline_order {order_id, reason}`
    - `order_status {order_id}`
  - Каждый вызов пишет событие (`tool`, `order_id`, байты тела, результат) — это доказательство замера.

- [ ] **Step 1: Написать тесты**
  - `no token → 401 with resource_metadata`
  - `tools/list returns exactly the five tools`
  - `next_order → submit_part → finish_order delivers through MCP` (через реальный HTTP)
  - `a token of user A cannot see or touch user B's order` → `ORDER_NOT_FOUND`
  - `body over 512 KB → 413`
- [ ] **Step 2:** `node --test tests/assistantMcp.test.js` → FAIL.
- [ ] **Step 3:** Реализовать `assistant/mcp.js`.
- [ ] **Step 4:** Тот же запуск → PASS.
- [ ] **Step 5:** Коммит `feat(assistant): MCP endpoint with five order tools`.

### Task 5: Маршруты человека, страница замера и подключение к серверу

**Files:**
- Create: `assistant/routes.js`, `public/assistant.html`, `public/js/assistant-page.js`
- Modify: `server.js` — одна установка `require('./assistant/routes').install(app, {db, requireUser, requireCsrf, identityRepo, artifacts, origin})` рядом с маршрутами Google (правка только инструментом Edit; плагин приватности блокирует shell-команды с этим именем файла). Плюс новые файлы в список ассетов `sw.js` и сервера, если страница кэшируется.
- Test: `tests/assistantRoutes.test.js`

**Interfaces:**
- Consumes: всё выше.
- Produces (все под `requireUser` с политикой `account`; изменения с CSRF):
  - `GET /api/me/assistant` → `{connection: {client_name, last_seen_at} | null, mcp_url, open_orders, orders:[…последние 20 со статусом и событиями]}`
  - `POST /api/me/assistant/orders {text, title?, options?}` → 201 `{order}`; без согласия на облако → 409 `CLOUD_CONSENT_REQUIRED`
  - `POST /api/me/assistant/orders/:id/cancel`
  - `DELETE /api/me/assistant/connection` — отзыв
- Страница `/assistant.html` (служебная, без ссылок из разделов; позже её заменит окно Студии в этапе Б):
  - адрес коннектора с кнопкой «Скопировать»;
  - статус «⏳ ждём первого обращения ассистента» / «✓ Подключён · заходил N мин назад» и кнопка «Отключить»;
  - поле текста и кнопка «Заказать»;
  - список заказов со статусами из спеки §7.1 п.4 и их событиями.
  - Тексты через локали `assistantPage.*`.

- [ ] **Step 1: Написать тесты**
  - `guest gets 401; a learner can create, list and cancel own orders`
  - `order without cloud consent → 409 CLOUD_CONSENT_REQUIRED`
  - `disconnect revokes at once`
  - `server installs the assistant routes`: прочитать `server.js` через `fs` и найти `require('./assistant/routes')` (тест пишется инструментом Write)
  - `page renders statuses from the API` (linkedom, как `tests/appNavAccount.test.js`)
- [ ] **Step 2:** `node --test tests/assistantRoutes.test.js` → FAIL.
- [ ] **Step 3:** Реализовать маршруты, страницу, ключи локалей, `--write-lock`, установку в сервер.
- [ ] **Step 4:** Тот же запуск → PASS. Затем полный `npm test` → 0 fail (строки «failed 1/2: HTTP 503» — обычный вывод).
- [ ] **Step 5:** Локально: `npm start` и curl-проход register → authorize (302 на страницу согласия). Снимок `/assistant.html` через `scripts/art/gouache/shots.js`.
- [ ] **Step 6:** Коммит `feat(assistant): orders page and server wiring`.

### Task 6: Выпуск и памятка замера

**Files:**
- Create: `docs/planning/ASSISTANT_CONNECTOR_PROBE.md` — шаги замера для владельца:
  1. ChatGPT Pro → режим разработчика → новое приложение с адресом коннектора → вход Google → «Разрешить».
  2. На `/assistant.html` заказать тестовый текст на 30 строк.
  3. В чате: «возьми заказ LinguistPro и выполни».
  4. Задача по расписанию «Каждые 15 минут проверяй мои заказы LinguistPro»; закрыть чат, выключить ПК, заказать второй текст с телефона.
  5. Повторить на Plus.
  - Плюс таблица «что смотреть в событиях»: взятие, части с байтами, отказы с кодами, `READY`; затем материал в «Моих материалах» на телефоне хозяина и его отсутствие у другого человека.
- Modify: версии выпуска 3.11.970 (`CACHE_VERSION`, `APP_VERSION`, подвал Зала, `?v=` изменённых ассетов в страницах, `sw.js` и списке сервера).

- [ ] **Step 1:** Полный `npm test` → 0 fail.
- [ ] **Step 2:** Squash в `main` одним коммитом `release 3.11.970: assistant connector for the probe`; проверить diff на секреты.
- [ ] **Step 3:** Проверки прода (df, coolify/coolify-db healthy, удаление старого образа без контейнеров, builder prune) → пуш → ждать `3.11.970` в `/api/client-config` → prune после сборки.
- [ ] **Step 4:** На проде: обнаружение отдаёт оба документа; регистрация 201; `POST /mcp/assistant` без токена → 401 с `resource_metadata`.
- [ ] **Step 5:** Передать владельцу памятку замера. Результаты замера записать в `docs/planning/ASSISTANT_CONNECTOR_PROBE.md` и составить план этапа Б.
