# Ассистент в Студии и Зале (проект 2, этап Б) — план

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** человек выбирает в Студии провайдера «ИИ-ассистент», подключает ассистента и заказывает материал прямо из Студии, следит за заказами, а в Зале находит полученное по провайдеру, имени ассистента и новизне.

**Architecture:** сервер этапа А (`assistant/*`, 3.11.970) остаётся основой; добавляются опции заказа, повтор, имя ассистента и честный провенанс материала (провайдер `assistant` в тексте и строках). В Студии — один новый модуль `public/js/assistant-studio.js` (провайдер, окно подключения, окно заказа, значок заказов); inline-код `index.html` меняется только в точках включения. Зал получает метку, уточнение по имени, две «умные» подборки и две сортировки через существующие механизмы каталога (`local-db.js` + `library-ui.js`).

**Tech Stack:** Node 22, Express 4, sqlite3, `node:test`, linkedom для тестов страниц; ванильный JS в браузере, локали `public/i18n/locales/*.js`.

**Spec:** `docs/superpowers/specs/2026-12-10-personal-dot-studio-design.md` §7.1 (пункты 1–5, 7) и §7.2. Итоги замера: `docs/planning/ASSISTANT_CONNECTOR_PROBE.md`.

**Вне плана (решено):**
- Правки через ассистента (§7.1 п. 6) — отдельный план «этап В»: нужен перенос `lib/personalCorrections.js` и `public/js/personal-corrections.js` с владельца на любого человека, это отдельная проверяемая единица.
- Публикация в каталоге ChatGPT — шаги владельца в OpenAI; здесь только памятка (Task 6).
- Доставка остаётся через облачную копию текстов (решение владельца на этапе А), статуса `RECEIVED` нет.

## Global Constraints

- Провайдер называется «ИИ-ассистент» (`assistant`), рядом имя ассистента из подключения; в Студии имя можно поправить.
- Без входа: «Войдите, чтобы подключить ассистента». Без подключения: сразу окно подключения.
- Окно заказа: число строк, «текст попадёт в ваш ChatGPT (OpenAI)», галочки огласовка / транслит / English / «В контексте (ИИ)» — все включены, название, метки.
- Статусы для человека: «ждёт ассистента» (можно отменить) → «ассистент собирает (взял N мин назад)» → «готово — в Моих материалах» | «брак ×3: <причина>» (повторить) | «ассистент отказался: <причина>».
- «Ассистент заходил N мин назад» видно всегда; при открытых заказах и молчании ассистента дольше 2 часов — подсказка «Напишите ассистенту в чат: проверь заказы».
- Лимиты этапа А не меняются: ≤20 открытых заказов, ≤400 строк.
- Расписание ChatGPT — не чаще раза в час (замер): в текстах «Каждый час проверяй мои заказы LinguistPro», не «каждые 15 минут».
- Строки интерфейса только в локалях ru/en/he + `node tests/i18n.smoke.js --write-lock`; правка локали → bump `?v=` локалей везде; любой выпуск → bump `CACHE_VERSION` (sw.js), `APP_VERSION` (index.html), `#roomFooterVersion` (library.html).
- В русских строках сохранённые карточки — «Мои материалы», не «библиотека» (`tests/myMaterialsName.test.js`).
- Живой код Студии — inline в `public/index.html`; не переносить его, только точки включения.

## Review Focus

1. Текст Студии пустой или длиннее 400 строк → понятное сообщение в окне заказа, заказ не создаётся (Task 3: тест `order dialog refuses empty and over-400 texts`).
2. Сессия истекла между выбором провайдера и заказом (401) → окно просит войти, а не молчит (Task 3: тест `a 401 on ordering turns into the sign-in prompt`).
3. Двойное нажатие «Заказать» или сбой сети → ровно один заказ; при сбое — ошибка и кнопка снова активна (Task 3: тест `double submit creates one order; a network failure re-enables the button`).
4. Имя ассистента с HTML, переводом строки или длиной > 40 → хранится обрезанным, показывается как текст (Task 1: тест `assistant name is trimmed to 40 and stored as plain text`; Task 3: рендер через `textContent`).
5. Материалы без сведений об ассистенте (доставленные 3.11.970 до этого плана) → в Зале всё равно «ИИ-ассистент», сортировки по дате заказа ставят их в конец, ничего не падает (Task 5: тест `materials delivered before provenance still count as assistant`).

---

### Task 1: Сервер — опции заказа, повтор, имя ассистента, провенанс

**Files:**
- Create: `migrations/124_assistant_display_name.sql`, `migrations/124_assistant_display_name.down.sql`
- Modify: `assistant/orderWork.js`, `assistant/ordersRepo.js`, `assistant/oauth.js` (`connection()`), `assistant/routes.js`, `assistant/instruction.md`
- Test: `tests/assistantOrderWork.test.js`, `tests/assistantRoutes.test.js`, `tests/assistantOrdersRepo.test.js`

**Interfaces:**
- Consumes: этап А — `createOrderWork`, `createOrdersRepo`, `createAssistantOAuth().connection(userId)`.
- Produces:
  - `options` заказа: `{ niqqud: bool, translit: bool, en: bool, context: bool }`, отсутствие ключа = `true`. Обязательные поля строки: `he_plain`, `ru` всегда; `he_niqqud` если `niqqud`; `translit`, `translit_ru` если `translit`; `en` если `en`. Слой ИИ принимается только если `context`.
  - `POST /api/me/assistant/orders/:id/retry` (сессия + CSRF): `FAILED|DECLINED` → `QUEUED`, `attempts=0`, `last_error=null`, событие `retried`; иначе 409 `ORDER_STATE`; чужой/нет — 404.
  - `PATCH /api/me/assistant/connection` `{ assistant_name }` → 200 `{ ok, connection }`; без подключения 404 `NO_CONNECTION`; пусто после обрезки → 400 `NAME_REQUIRED`.
  - `GET /api/me/assistant` → `connection.assistant_name` (= `display_name || client_name`).
  - Собранный текст: `source_meta.provider = 'assistant'`, `source_meta.assistant = { name, order_id, ordered_at, delivered_at, gloss_rows }`; каждая строка `translation_provider: 'assistant'`, `translation_meta_json: JSON.stringify({ assistant_name, order_id })`.
  - `INSTRUCTION_VERSION = 2` (инструкция описывает `niqqud`/`translit`/`en`/`context`).

- [ ] **Step 1: Тесты (RED)**

```js
test('options switch required fields: niqqud/translit/en off → only he_plain and ru are required', ...)
  // заказ options {niqqud:false, translit:false, en:false}; часть со строками {he_plain, ru} → ok:true
test('en is required by default (options.en absent) — matches the instruction', ...)
  // строка без en → error 'ROW_FIELD_MISSING', detail.field === 'en'
test('context:false drops a submitted AI layer without a defect', ...)
  // part_accepted, gloss_rows === 0
test('finish marks provider assistant on the text and every row', ...)
  // payload.texts[0].source_meta.provider === 'assistant'
  // payload.texts[0].source_meta.assistant.name === 'dot (ChatGPT)'; .gloss_rows === число строк слоя
  // rows.every(r => r.translation_provider === 'assistant' && JSON.parse(r.translation_meta_json).order_id === o.order_id)
test('retry puts a FAILED order back in the queue with a clean slate', ...)  // routes
  // POST …/retry → 200, order.status 'QUEUED', attempts 0, last_error null; повтор на QUEUED → 409 ORDER_STATE; чужой → 404
test('assistant name is trimmed to 40 and stored as plain text', ...)  // routes
  // PATCH {assistant_name:'  <b>dot</b>\n' + 'x'.repeat(60)} → connection.assistant_name.length === 40, без '\n'
  // PATCH {assistant_name:'   '} → 400 NAME_REQUIRED; без подключения → 404 NO_CONNECTION
test('finish uses the display name once set', ...)  // orderWork: source_meta.assistant.name === display_name
```

- [ ] **Step 2: Прогон — падают**

Run: `node --test tests/assistantOrderWork.test.js tests/assistantRoutes.test.js tests/assistantOrdersRepo.test.js`
Expected: новые тесты FAIL (нет маршрутов/полей), старые PASS.

- [ ] **Step 3: Реализация**

Миграция 124: `ALTER TABLE assistant_connections ADD COLUMN display_name TEXT` (down — пересоздание без колонки по образцу 123.down). Имя: `String(x).replace(/[\u0000-\u001F\u007F]/g,' ').replace(/\s+/g,' ').trim().slice(0,40)`. `ordersRepo.retry(userId, orderId)` — CAS `WHERE status IN ('FAILED','DECLINED')`. Инструкция: раздел про опции, версия 2.

- [ ] **Step 4: Прогон — зелёные**

Run: та же команда. Expected: PASS все.

- [ ] **Step 5: Commit** — `feat(assistant): order options, retry, assistant name, provider provenance`

---

### Task 2: Студия — модуль ассистента (данные и состояние)

**Files:**
- Create: `public/js/assistant-studio.js`
- Test: `tests/assistantStudio.test.js` (linkedom, `fetch` подменён)

**Interfaces:**
- Consumes: Task 1 — `GET /api/me/assistant`, `POST /api/me/assistant/orders`, `…/:id/cancel`, `…/:id/retry`, `PATCH|DELETE /api/me/assistant/connection`; CSRF берётся из `GET /api/auth/me` (`csrf`).
- Produces `window.AssistantStudio`:
  - `load() → Promise<State>`; `State = { signedIn: bool, connection: null | { assistant_name, last_seen_at }, cloud: true|false|'reconsent', orders: Order[], openOrders: number, mcpUrl: string }`; 401 → `{ signedIn:false, ... }`.
  - `statusText(order, now) → string` — фразы из Global Constraints (`ждёт ассистента`, `ассистент собирает (взял N мин назад)`, `готово — в Моих материалах`, `брак ×3: <last_error>`, `ассистент отказался: <причина из события declined>`).
  - `silentTooLong(state, now) → bool` — есть открытые заказы и `last_seen_at` старше 2 ч (или подключения не было).
  - `order({ text, title, tags, options }) → Promise<{ ok, order } | { ok:false, error }>`; один запрос в полёте (повторный вызов во время полёта возвращает тот же промис).
  - `cancel(id)`, `retry(id)`, `rename(name)`, `disconnect()`.

- [ ] **Step 1: Тесты (RED)** — `statusText` на 5 статусах (точные русские строки), `silentTooLong` (1 ч → false, 3 ч → true, нет открытых → false), `load` на 401 → `signedIn:false`, `order` дважды подряд → один `fetch` POST.
- [ ] **Step 2: Прогон** — `node --test tests/assistantStudio.test.js` → FAIL (модуля нет).
- [ ] **Step 3: Реализация** — IIFE без зависимостей, строки через `window.t` (ключи раздела `assistantStudio`, Task 4).
- [ ] **Step 4: Прогон** → PASS.
- [ ] **Step 5: Commit** — `feat(studio): assistant module — state, statuses, ordering`

---

### Task 3: Студия — окна подключения и заказа, значок заказов

**Files:**
- Modify: `public/js/assistant-studio.js` (рендер), `public/css/` — файл стилей Студии, где живут `.v3-*` диалоги (найти по `v3-dialog`; новый блок `.lp-assistant-*`)
- Test: `tests/assistantStudio.test.js`

**Interfaces:**
- Consumes: Task 2 API модуля.
- Produces:
  - `AssistantStudio.openConnect()` — окно по макету §7.1 п. 2: шаги «Плагины → Добавить → Добавить пользовательский сервер MCP → адрес», `[Скопировать]` адрес, фраза для расписания «Каждый час проверяй мои заказы LinguistPro» `[Скопировать]`, статус `⏳ ждём первого обращения ассистента` / `✓ Подключён · заходил N мин назад`, поле имени ассистента `[Сохранить]`, `[Отключить]`. Опрос статуса раз в 15 с, пока окно открыто.
  - `AssistantStudio.openOrder({ text, title })` — окно заказа (Global Constraints); строки = непустые строки `text`; 0 строк → «Нет текста для заказа», >400 → «Не больше 400 строк в одном заказе», кнопка заблокирована. Облако выключено/ждёт согласия → текст и кнопка «Открыть ☁» (`/library.html#cloud`). Успех → окно закрывается, значок обновляется.
  - `AssistantStudio.mountChip(container)` — кнопка «Заказы: N» (скрыта при 0 открытых и без заказов за 7 дней); клик → список заказов со статусами, «Отменить» у QUEUED, «Повторить» у FAILED/DECLINED, строка «Ассистент заходил N мин назад», подсказка молчания.
  - `AssistantStudio.onProviderChosen() → Promise<'ready'|'signin'|'connect'>` — не вошёл: окно «Войдите, чтобы подключить ассистента» с «Войти через Google»; нет подключения: `openConnect()`.

- [ ] **Step 1: Тесты (RED)**

```js
test('order dialog refuses empty and over-400 texts', ...)        // кнопка disabled, видна нужная фраза
test('a 401 on ordering turns into the sign-in prompt', ...)      // fetch → 401; в DOM окно входа
test('double submit creates one order; a network failure re-enables the button', ...)
test('order dialog sends all four options on by default and the title/tags', ...)
  // тело POST: options {niqqud:true, translit:true, en:true, context:true}
test('assistant name is rendered as text, not HTML', ...)        // имя '<img src=x>' → в DOM нет <img>
test('chip shows the open count and the silence hint after 2 h', ...)
```

- [ ] **Step 2: Прогон** → FAIL.
- [ ] **Step 3: Реализация** — только `textContent`/`createElement`; диалоги — `<dialog>` по образцу существующих в Студии; не использовать `alert/confirm`.
- [ ] **Step 4: Прогон** → PASS.
- [ ] **Step 5: Commit** — `feat(studio): connect and order dialogs, orders chip`

---

### Task 4: Студия — точки включения, локали

**Files:**
- Modify: `public/index.html` (опция `#providerSelect`, `initProviderSelect` список допустимых сохранённых значений, ветка в `translateTableRun`, подпись `#btnAiTranslate`, место значка в `.classic-utility-bar`, `<script src="/js/assistant-studio.js?v=…">`), `public/i18n/locales/{ru,en,he}.js` (раздел `assistantStudio`, `assistantPage.schedule` → «каждый час»), `public/assistant.html` (та же фраза), `public/sw.js` (precache `assistant-studio.js`), `server.js` (список ассетов, если там перечислены js Студии — найти по `assistant-page.js`)
- Test: `tests/assistantStudioWiring.test.js`, `tests/i18n.smoke.js`

**Interfaces:**
- Consumes: Task 3 — `onProviderChosen`, `openOrder`, `mountChip`.
- Produces: в `translateTableRun()` первой веткой после `validate()`: `if (requestedProvider === 'assistant') { await AssistantStudio.openOrder({ text: currentText, title: <название текущего текста или ''> }); return; }` — до любой сетевой работы и кэша. При `change` на `#providerSelect` в `assistant` → `onProviderChosen()`; подпись кнопки — `t('assistantStudio.orderButton')` («Заказать у ассистента»), при смене обратно — исходная `classic.buildTable`. Сохранённое `assistant` в `localStorage` принимается.

- [ ] **Step 1: Тесты (RED)** — статический разбор `index.html`: опция `value="assistant"` есть; `initProviderSelect` допускает `"assistant"`; в `translateTableRun` ветка `assistant` стоит раньше `v3ResolveMediaContext`; скрипт подключён; ключи `assistantStudio.*` есть во всех трёх локалях; во фразах ru/en/he нет «15 минут» / «15 minutes».
- [ ] **Step 2: Прогон** → FAIL.
- [ ] **Step 3: Реализация** + `node tests/i18n.smoke.js --write-lock`, bump `?v=` локалей.
- [ ] **Step 4: Прогон** — `node --test tests/assistantStudioWiring.test.js && node tests/i18n.smoke.js` → PASS, `Results: N passed, 0 failed`.
- [ ] **Step 5: Живая проверка Студии** на локальном сервере (`npm start`, порт ≠ 3000): выбрать «ИИ-ассистент» → окно подключения; снимок через `scripts/art/gouache/shots.js` (телефон и ПК). Зелёные node-тесты ≠ живой модуль в браузере.
- [ ] **Step 6: Commit** — `feat(studio): AI assistant provider wired into the Studio`

---

### Task 5: Зал — провайдер, имя, новые, сортировки

**Files:**
- Modify: `public/db/local-db.js` (`_catalogProvidersSql` — без изменений, проверить; facet-запрос рядом с `providerRows` ~строка 1009; `_b6SortSpec` ~668; персональный предикат «умных» подборок), `public/js/catalog-discovery-core.js` (`normalizeProvider` пропускает `assistant`), `public/js/library-ui.js` (`catalogProviderLabel`, подборки, сортировки, уточнение по имени), локали ru/en/he
- Test: `tests/libraryAssistantProvider.test.js` (по образцу существующих тестов каталога с sql.js / в памяти — найти по `_catalogProvidersSql` в `tests/`)

**Interfaces:**
- Consumes: Task 1 — `source_meta.provider='assistant'`, `source_meta.assistant.{name, ordered_at, delivered_at, gloss_rows}`, строки `translation_provider='assistant'`.
- Produces:
  - Метка провайдера `library.providerAssistant` = «ИИ-ассистент».
  - Текст считается материалом ассистента, если `text_key LIKE 'assistant:%'` **или** провайдер `assistant` (покрывает доставленные до Task 1).
  - Facet `assistantNames: [{ value, count }]` из `json_extract(source_meta_json,'$.assistant.name')`; фильтр `f.assistantName` (пусто = все).
  - «Умные» подборки `assistant-new` (материал ассистента и `last_opened_at IS NULL`) и `assistant-ai` (`$.assistant.gloss_rows > 0`), счётчики в `smartCounts`.
  - Сортировки `assistant_ordered_desc` / `assistant_delivered_desc` (материалы без дат — в конце).

- [ ] **Step 1: Тесты (RED)**

```js
test('assistant provider is labelled and counted', ...)                     // providers содержит {value:'assistant'}
test('materials delivered before provenance still count as assistant', ...) // text_key 'assistant:ao_x', meta только {assistant:{name}}
test('assistant name refinement filters by name', ...)
test('assistant-new and assistant-ai smart counts', ...)
test('assistant sorts put dated materials first, newest first', ...)
```

- [ ] **Step 2: Прогон** → FAIL.
- [ ] **Step 3: Реализация**; новые подписи — локали + `--write-lock`.
- [ ] **Step 4: Прогон** — тест + `npm run smoke:reader-parity` (не входит в `npm test`) → PASS.
- [ ] **Step 5: Живая проверка Зала** на копии с материалом «Проба ассистента: день Дани»: фильтр «ИИ-ассистент», имя, «новые».
- [ ] **Step 6: Commit** — `feat(room): AI assistant provider, name, new and AI-layer picks, order-date sorts`

---

### Task 6: Выпуск 3.11.971 и памятка каталога

**Files:**
- Modify: `public/sw.js`, `public/index.html`, `public/library.html` (штампы 3.11.971), `docs/planning/ASSISTANT_CONNECTOR_PROBE.md` (результаты замера, «каждый час»), `docs/superpowers/specs/2026-12-10-personal-dot-studio-design.md` (§7.1 п. 2: «каждый час», режим разработчика не нужен)
- Create: `docs/planning/ASSISTANT_CHATGPT_CATALOG.md` — шаги владельца для публикации приложения в каталоге ChatGPT (что подготовить: название, описание, значок, страницы конфиденциальности/условий, тестовый аккаунт для проверяющих) — сверить с текущей документацией OpenAI Apps SDK на момент написания.

- [ ] **Step 1:** штампы версий; `npm test` → `fail 0`.
- [ ] **Step 2:** финальная проверка всей ветки (ревьюер на самой сильной модели), исправления Critical/Important по TDD.
- [ ] **Step 3:** squash в `main`, проверка диффа на секреты, проверки прода (df, coolify healthy, удалить старейший неиспользуемый образ, builder prune), пуш, ожидание 3.11.971 на `/api/client-config`, prune после сборки.
- [ ] **Step 4:** на проде: Студия → «ИИ-ассистент» → заказ 5 строк → ChatGPT Pro «возьми заказ» → материал в «Моих материалах» с меткой «ИИ-ассистент» и именем; фильтр в Зале.
