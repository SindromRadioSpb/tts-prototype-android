# Ф1.2a — выбранный помощник получает заказы. План реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** выбор помощника на «Мой ИИ-ассистент» становится настоящим: заказы из очереди получает только выбранный помощник, Студия и страница называют его верно, сменить можно в любой момент.

**Architecture:** выбор хранится у пользователя как имя клиента (`client_name`: «ChatGPT», «Claude» — переподключение создаёт новую строку подключения, имя остаётся). `oauth.connection(userId)` возвращает подключение получателя вместо последнего созданного. MCP `next_order` отдаёт заказы только получателю; остальным — пустой ответ с объяснением. API и страница показывают список подключённых и позволяют сменить получателя.

**Tech Stack:** Node/Express, sqlite3, миграции `migrations/*.sql` + `migrations/down`, node:test, браузерный ES5 (`assistant-page.js`, `assistant-studio.js`), локали `public/i18n/locales/{ru,he,en}.js`.

**Spec:** `docs/superpowers/specs/2026-12-16-media-to-material-assistant-flow-design.md` (Д1).

## Global Constraints

- Учитываются только живые подключения scope `orders` (`revoked_at IS NULL`); подключения `editor` в выбор не входят.
- Получатель: выбранное имя, если у него есть живое подключение; иначе — имя подключения с самым свежим `last_seen_at` (затем `created_at`); нет живых — нет получателя. (Ruling: спека говорила «иначе никто»; самый активный ближе к правде и не останавливает заказы у тех, кто ещё не выбирал.)
- Заказ, уже взятый (`TAKEN`) другим помощником, этот помощник доделывает: `submit_part`, `submit_correction`, `finish_order`, `decline_order`, `order_status` не ограничиваются. Заказы из чата (`create_material`, `open_line_correction`) не ограничиваются.
- Переименование (`PATCH /api/me/assistant/connection`) меняет имя только подключений получателя.
- Новые строки интерфейса — в трёх локалях; правка локали → `?v=` везде + `node tests/i18n.smoke.js --write-lock`.
- Выпуск 3.11.1032: CACHE_VERSION, APP_VERSION, подвал Зала, `?v=` изменённых скриптов в html, `sw.js` и списке ресурсов `server.js` (правки `server.js` — только Edit-инструментом).

## Review Focus

1. Два подключения одного клиента (ChatGPT переподключён) — это один помощник в списке, не два.
2. Выбранный помощник отключён (`revoked_at`) — получателем становится самый активный оставшийся, Студия показывает его имя.
3. Помощник-не-получатель зовёт `next_order`, когда в очереди есть заказы — не получает их и не продлевает аренду чужого `TAKEN`.
4. Отключение одного помощника из списка не отключает остальных; общий «Отключить» без имени работает как раньше.
5. Выбор имени, у которого нет живого подключения, отклоняется (`UNKNOWN_ASSISTANT`), а не сохраняется молча.

---

### Task 1: хранение выбора и правило получателя (`assistant/oauth.js`)

**Files:**
- Create: `migrations/130_assistant_receiver.sql`, `migrations/down/130_assistant_receiver.down.sql`
- Modify: `assistant/oauth.js` (`connection`, `rename`, новые `connections`, `setReceiver`, `revokeForUser`)
- Test: `tests/assistantOauth.test.js` (harness грузит миграцию 130)

**Interfaces:**
- Produces:
  - таблица `assistant_receiver(user_id TEXT PRIMARY KEY, client_name TEXT NOT NULL, chosen_at TEXT NOT NULL)`;
  - `oauth.connections(userId) → [{ client_name, assistant_name, created_at, last_seen_at, receiver: boolean }]` — по одному на имя (свежайшая строка имени), получатель первым;
  - `oauth.connection(userId)` → подключение получателя (форма прежняя: `{connection_id, client_id, client_name, display_name, created_at, last_seen_at, assistant_name}`) или `null`;
  - `oauth.setReceiver(userId, clientName) → { ok: true } | { ok: false, error: 'UNKNOWN_ASSISTANT' }`;
  - `oauth.revokeForUser(userId, clientName?)` — с именем отзывает только подключения этого имени.

- [ ] **Step 1: тесты** (заменить тест «another client keeps its own connection alongside; the newest names the assistant»):
  - `receiver: without a choice the most recently seen assistant receives` — ChatGPT виден позже Claude → `connection().client_name === 'ChatGPT'`;
  - `receiver: a choice wins and survives reconnecting` — `setReceiver('Claude')`, затем ChatGPT виден позже → всё равно Claude; Claude переподключился → всё равно Claude;
  - `receiver: a revoked choice falls back to the most active live one`;
  - `receiver: an unknown name is refused` → `{ok:false, error:'UNKNOWN_ASSISTANT'}`, таблица пуста;
  - `connections: one entry per assistant name, the receiver first, editor scope excluded`;
  - `rename touches only the receiver's connections`;
  - `revokeForUser with a name leaves the other assistant connected`.
- [ ] **Step 2:** `node --test tests/assistantOauth.test.js` → новые FAIL.
- [ ] **Step 3:** миграция 130 (+ down `DROP TABLE assistant_receiver`); реализация в `oauth.js`.
- [ ] **Step 4:** `node --test tests/assistantOauth.test.js` → PASS; `grep -rln "125_assistant_connection_scope.sql" tests` — добавить 130 во все harness, которые грузят 125 и вызывают `connection`.
- [ ] **Step 5:** коммит `feat(assistant): Ф1.2a task 1 — the chosen assistant receives orders (storage + rule)`.

### Task 2: заказы получает только получатель (`assistant/mcp.js`)

**Files:**
- Modify: `assistant/mcp.js` (ветка `next_order`; описание инструмента `next_order`)
- Test: `tests/assistantMcp.test.js`

**Interfaces:**
- Consumes: `oauth.connection(userId)` (Task 1), `principal.client_name`.
- Produces: ответ `next_order` для не-получателя: `{ order: null, not_receiver: true, receiver: '<имя>', message: 'Заказы сейчас получает <имя>. Сменить помощника можно на странице «Мой ИИ-ассистент»: <base>/assistant.html' }`.

- [ ] **Step 1: тесты:**
  - `next_order: only the receiver takes orders` — заказ в очереди, зовёт не-получатель → `not_receiver`, заказ остаётся `QUEUED`; зовёт получатель → заказ выдан;
  - `next_order: a taken order of the former receiver is finished by it` — сменили получателя после взятия → прежний помощник `submit_part`/`finish_order` проходит;
  - `next_order: a chat order is not affected` — `create_material` у не-получателя работает.
- [ ] **Step 2:** `node --test tests/assistantMcp.test.js` → FAIL.
- [ ] **Step 3:** в `next_order`: `const r = await oauth.connection(u); if (r && r.client_name !== principal.client_name) return {...}`; в описание инструмента — одна фраза: «If the person chose another assistant to receive orders, this returns not_receiver with a message to relay.»
- [ ] **Step 4:** тесты → PASS.
- [ ] **Step 5:** коммит.

### Task 3: API выбора (`assistant/routes.js`)

**Files:**
- Modify: `assistant/routes.js` (`GET /api/me/assistant`, новый `POST /api/me/assistant/receiver`, `DELETE /api/me/assistant/connection`)
- Test: `tests/assistantRoutes.test.js`

**Interfaces:**
- Produces: `GET` добавляет `connections: oauth.connections(u)` (поле `connection` — как было, теперь получатель); `POST /api/me/assistant/receiver {client_name}` (CSRF, write) → `200 {ok:true, connection}` | `409 {ok:false, error:'UNKNOWN_ASSISTANT'}`; `DELETE …/connection` с телом `{client_name}` отключает только его.

- [ ] **Step 1: тесты:** `GET lists both assistants and marks the receiver`; `POST receiver switches the Studio name`; `POST receiver refuses an unknown name with 409`; `DELETE with a name leaves the other`; без CSRF → 403.
- [ ] **Step 2:** FAIL. **Step 3:** реализация (`STATUS_HTTP.UNKNOWN_ASSISTANT = 409`). **Step 4:** PASS. **Step 5:** коммит.

### Task 4: страница «Мой ИИ-ассистент» и Студия

**Files:**
- Modify: `public/assistant.html` (контейнер `#apAssistants` над `#apSetup`), `public/js/assistant-page.js` (рендер списка, «Сделать основным», «Отключить» у строки), `public/js/assistant-studio.js` (без изменения логики — имя уже из `connection`; проверить), локали ru/he/en
- Test: `tests/assistantStudio.test.js` или новый `tests/assistantReceiverPage.test.js` (linkedom, как существующие тесты страницы)

**Interfaces:**
- Consumes: `GET /api/me/assistant`.`connections`, `POST /api/me/assistant/receiver`, `DELETE …/connection {client_name}`.
- Produces: ключи `assistantPage.receiver.{title, receives, makeMain, disconnectOne, switched}`:
  - ru: «Подключённые помощники» / «получает заказы» / «Сделать основным» / «Отключить» / «Теперь заказы получает {name}.»;
  - en: «Connected assistants» / «receives orders» / «Make main» / «Disconnect» / «Orders now go to {name}.»;
  - he: «עוזרים מחוברים» / «מקבל הזמנות» / «להפוך לראשי» / «ניתוק» / «ההזמנות עוברות עכשיו אל {name}.».
- Переключатель «Где вы общаетесь с помощником?» остаётся инструкцией подключения; блок `#apSetup` переименовывается в «Подключить помощника» (существующий ключ `assistantPage.choose` → текст «Подключить помощника»).

- [ ] **Step 1: тест** — список из двух помощников: получатель с меткой «получает заказы», у второго кнопка «Сделать основным»; клик шлёт `POST receiver` и перерисовывает; при одном помощнике кнопки нет.
- [ ] **Step 2:** FAIL. **Step 3:** реализация + локали + `--write-lock`. **Step 4:** PASS + `node tests/i18n.smoke.js`. **Step 5:** коммит.

### Task 5: выпуск 3.11.1032

- [ ] `npm test` полный → 0 fail.
- [ ] Версии (Global Constraints), сквош в один коммит, предполётная проверка прода (df, healthz, coolify-db), пуш в main без `[skip cd]`, ожидание `CACHE_VERSION v3.11.1032`.
- [ ] Живая проверка на проде под аккаунтом владельца: `/assistant.html` показывает ChatGPT и Claude; «Сделать основным» на ChatGPT → Студия «ИИ-ассистент: ChatGPT».
