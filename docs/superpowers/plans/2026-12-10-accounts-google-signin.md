# Аккаунты для всех: вход через Google — план реализации

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** любой человек входит в LinguistPro кнопкой «Войти через Google», получает свой аккаунт (`role='learner'`) и свою синхронизацию, и не может открыть ни одного владельческого маршрута.

**Architecture:** вход — полная переадресация на Google (OIDC implicit, `response_type=id_token`, `response_mode=fragment`), без всплывающего окна (страницы отдают COOP `same-origin`) и без секрета клиента. Страница возврата читает токен из `#` и отправляет его same-origin на сервер. Сервер проверяет подпись по JWKS Google и создаёт или находит пользователя по `sub`. Проверка роли встраивается в `requireUser(req, res, policy)`: по умолчанию `'owner'`, и каждый маршрут для учеников явно помечен `'account'`.

**Tech Stack:** Node.js + Express (`server.js`), sqlite3, `node:crypto` (RS256 по JWK, без новых зависимостей), `node:test`, PWA (`public/js/library-ui.js`, `public/js/cloud-sync.js`).

**Spec:** `docs/superpowers/specs/2026-12-10-personal-dot-studio-design.md` §6 (проект 1).

## Global Constraints

- client_id: `691429955217-qd87qtnhpp995fpiq48j6a0jbtfbvkaq.apps.googleusercontent.com` (публичный, константа в коде).
- Redirect URI (зарегистрирован): `https://linguistpro.kolosei.com/api/auth/google/callback`; для локальной проверки добавить в консоли `http://localhost:3000/api/auth/google/callback` (Task 4, шаг 0).
- Хранится только Google `sub`; почту и имя **не хранить**; scope = `openid`.
- Новая роль — ровно `learner`; роль `owner` назначает только `ensureOwnerUser` (вход по секрету). Существующая роль `member` (группы чтения, `db/groupInviteRepo.js:73`) сохраняет доступ.
- Сессия — существующий `identityRepo.createSession` (cookie `lp_session`, CSRF `X-LP-CSRF`).
- Строки интерфейса — только через локали (`public/i18n/locales/{ru,en,he}.js`) + `--write-lock`; любая правка `public/` → bump `?v=` во всех подключениях и `CACHE_VERSION` в `public/sw.js` (память: version lockstep, SW bump).
- Правки `server.js` — через Edit/Node, не Python (CRLF), патч-скрипты с `\` — не через heredoc Bash.
- Миграция — `migrations/119_user_identities.sql` + `migrations/down/119_user_identities.sql` (навык `sqlite-migration-safety`).
- Выпуск — один полный коммит и один пуш (память); до пуша — проверка диска прода (память `feedback_prod_build_cache_prune_authorized`).

## Review Focus

1. Сессия участника группы (`member`) после включения политики «по умолчанию owner» по-прежнему читает свои группы (`/api/group-corpora/*`, `/api/auth/me`) — Task 1, тест `member keeps group routes`.
2. Параметр возврата `return=//evil.example`, `https://evil.example/`, `/\evil` → вход завершается на `/library.html#cloud`, а не на чужом сайте — Task 4, тест `return path is same-origin only`.
3. Повтор того же `id_token`/`state` (кнопка «назад», двойной POST) → второй раз `GOOGLE_STATE_MISMATCH`, вторая сессия не создаётся — Task 4, тест `state is single-use`.
4. Ученик вызывает платный серверный ИИ `/api/agent/plan` → `403 ROLE_FORBIDDEN`, а не 500 и не расход ключа `AGENT_GEMINI_API_KEY` — Task 1, тест `learner is refused owner routes`.
5. Владелец по ошибке жмёт «Удалить аккаунт» → `403 OWNER_DELETE_FORBIDDEN`, данные целы — Task 5, тест `owner cannot delete own account`.

---

### Task 1: Политика ролей в `requireUser` + разметка всех маршрутов

**Files:**
- Create: `auth/rolePolicy.js`
- Modify: `server.js:2194-2199` (`requireUser`), все вызовы `requireUser(req, res)` в `server.js`
- Modify (если передают `requireUser` и обслуживают не-владельца): `yael-staging/routes.cjs`, `news/newsRoutes.js`, `lib/personalCorrections.js`, `lib/atlasReview.js`, `lib/atlasMaterialExport.js`, `yael-staging/backend.cjs`
- Test: `tests/authRolePolicy.test.js`

**Interfaces:**
- Produces: `ROLE_POLICIES = { owner: ['owner'], account: ['owner','learner','member'] }`; `makeRequireUser({ validateSession, getSessionCookie }) → async requireUser(req, res, policy = 'owner') → auth | null` (401 `UNAUTHENTICATED`; 403 `ROLE_FORBIDDEN`; неизвестная политика → бросает `Error('UNKNOWN_ROLE_POLICY')` при вызове).

- [ ] **Step 1: Write the failing tests** в `tests/authRolePolicy.test.js`:
  - `requireUser defaults to owner`: заглушка `validateSession` → `{user:{role:'learner'}}`; без policy → `res.status(403)`, тело `{ok:false,error:'ROLE_FORBIDDEN'}`, возврат `null`.
  - `account admits learner and member`: policy `'account'`, роли `learner`/`member`/`owner` → возвращает auth.
  - `learner is refused owner routes` (статический): в `server.js` вызовы `requireUser` у путей `/api/agent/plan`, `/api/agent/explain`, `/api/niqqud/on-demand`, `/api/agent-access/connections`, `/api/push/test`, `/api/agent/telegram/pair` **не** передают `'account'`.
  - `every account route is deliberate` (статический): извлечь из `server.js` пары «путь → policy» (маршрут `app.<verb>("<path>"` и первый `requireUser(` в его теле); множество путей с `'account'` строго равно списку:
    `/api/auth/me, /api/auth/logout, /api/auth/sessions, /api/auth/sessions/revoke, /api/auth/consent, /api/account/export, /api/account/delete, /api/learner/ingest, /api/learner/projections, /api/learner/projections/rebuild, /api/learner/oracle, /api/learner/due, /api/learner/known, /api/learner/weak, /api/learner/context, /api/learner/keying/resolve, /api/learner/keying/status, /api/learner/artifacts, маршрут записи артефактов (тот, что вызывает `learnerArtifactsRepo.put`; имя пути не сверено), /api/learner/artifacts/get, /api/learner/artifacts/delete, /api/learner/log, /api/learner/counts, /api/push/vapid-key, /api/push/subscribe, /api/push/unsubscribe, /api/push/status, /api/group-corpora, /api/group-corpora/:corpusId/works, /api/group-corpora/:corpusId/learning-index, /api/group-corpora/:corpusId/works/:workId, /api/group-corpora/:corpusId/audio/:assetKey/timing, /api/group-corpora/:corpusId/audio/:assetKey`
    плюс маршруты, которые найдёт Step 3б (добавить в список в том же коммите с обоснованием в комментарии теста).
  - `member keeps group routes`: все пути `/api/group-corpora*` имеют `'account'`.
- [ ] **Step 2: Run** `node --test tests/authRolePolicy.test.js` — Expected: FAIL (`Cannot find module '../auth/rolePolicy'`).
- [ ] **Step 3: Implement** `auth/rolePolicy.js`; в `server.js` заменить тело `requireUser` на `makeRequireUser({ validateSession: identityRepo.validateSession, getSessionCookie })`; расставить `'account'` ровно по списку.
  - **3б. Разведка не-владельческих потребителей:** просмотреть клиентский код групп чтения (`grep -rn "/api/" public/js | grep -i group`), YAEL (`yael-staging/routes.cjs:54` — список разрешённых id), `news/newsRoutes.js:171` (`kind:'user'`), `lib/*` — каждый путь, которым пользуется не-владелец, получает `'account'` и попадает в список теста. Модули, получающие `requireUser` внедрением, вызывают его с явной политикой.
- [ ] **Step 4: Run** `node --test tests/authRolePolicy.test.js` и `npm test` — Expected: PASS, общее число тестов не уменьшилось.
- [ ] **Step 5: Commit** `feat(auth): deny-by-default role policy in requireUser; learner/member reach only account routes`.

### Task 2: Таблица связей Google ↔ пользователь

**Files:**
- Create: `migrations/119_user_identities.sql`, `migrations/down/119_user_identities.sql`, `db/userIdentityRepo.js`
- Test: `tests/userIdentityRepo.test.js`

**Interfaces:**
- Produces: `createUserIdentityRepo({ db }) → { findOrCreateBySubject({provider:'google', subject}) → {user:{id,role}, created:boolean}, linkSubject({userId, provider, subject}) → {ok:true} | throws code 'IDENTITY_ALREADY_LINKED', subjectForUser(userId, provider) → string|null, countSessions(userId) → number }`.
- Схема: `user_identities(provider TEXT NOT NULL, subject TEXT NOT NULL, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, created_at TEXT NOT NULL, PRIMARY KEY(provider, subject))` + `UNIQUE(user_id, provider)`. Колонка `user_id` автоматически включает таблицу в выгрузку и удаление (`identityRepo.listUserScopedTables`).

- [ ] **Step 1: Write the failing tests** (sqlite `:memory:` + `020_identity.sql` + `119`):
  - `first sign-in creates a learner`: `findOrCreateBySubject({provider:'google',subject:'s1'})` → `created:true`, `user.role==='learner'`; в `users` нет `email`/`display_name` (NULL).
  - `second sign-in returns the same user`: повтор с `s1` → `created:false`, тот же `id`.
  - `link refuses a subject owned by another user`: `linkSubject` чужого `s1` → `IDENTITY_ALREADY_LINKED`.
  - `owner linked keeps owner role`: создать owner, `linkSubject(owner,'google','s2')`, `findOrCreateBySubject(s2)` → роль `owner`.
  - `delete cascades`: `DELETE FROM users WHERE id=?` → строк в `user_identities` 0.
- [ ] **Step 2: Run** `node --test tests/userIdentityRepo.test.js` — Expected: FAIL.
- [ ] **Step 3: Implement** миграцию, down-миграцию (DROP TABLE) и репозиторий; создание пользователя и связи — одна транзакция (`BEGIN IMMEDIATE`), гонку двух входов с одним `sub` решает PRIMARY KEY (повторно прочитать при `SQLITE_CONSTRAINT`).
- [ ] **Step 4: Run** тесты — PASS; `node db/migrate-cli.js` на копии базы — миграция применяется и откатывается.
- [ ] **Step 5: Commit** `feat(auth): user_identities (google sub → user), migration 119`.

### Task 3: Проверка ID-токена Google

**Files:**
- Create: `auth/googleIdToken.js`
- Test: `tests/googleIdToken.test.js`

**Interfaces:**
- Produces: `createGoogleVerifier({ clientId, fetchJwks = () => fetch('https://www.googleapis.com/oauth2/v3/certs'), now = Date.now }) → { verify(idToken, { nonce }) → Promise<{ sub }> }`; ошибки — `Error` с `code` из: `GOOGLE_TOKEN_MALFORMED`, `GOOGLE_TOKEN_SIGNATURE`, `GOOGLE_TOKEN_ISSUER`, `GOOGLE_TOKEN_AUDIENCE`, `GOOGLE_TOKEN_EXPIRED`, `GOOGLE_TOKEN_NONCE`, `GOOGLE_JWKS_UNAVAILABLE`.

- [ ] **Step 1: Write the failing tests** (ключ RSA генерируется в тесте `crypto.generateKeyPairSync('rsa',{modulusLength:2048})`, JWKS — `{keys:[{...publicKey.export({format:'jwk'}), kid:'k1', alg:'RS256', use:'sig'}]}`):
  - `valid token yields sub`: `iss:'https://accounts.google.com'`, `aud:clientId`, `exp:now+3600`, `nonce:'n1'` → `{sub:'123'}`.
  - `accepts bare issuer accounts.google.com`.
  - отказ с точным кодом на: чужой `aud`; `iss:'https://evil'`; `exp` < now−60 c; nonce ≠; подпись другим ключом; `alg:'none'`/`HS256` → `GOOGLE_TOKEN_SIGNATURE`; неизвестный `kid` после одного перезапроса JWKS → `GOOGLE_TOKEN_SIGNATURE`.
  - `jwks is cached`: два `verify` подряд → `fetchJwks` вызван 1 раз; неизвестный `kid` вызывает перезапрос не чаще 1 раза в 60 с.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**: разбор JWT, только `RS256`, `crypto.createPublicKey({key: jwk, format:'jwk'})`, `crypto.verify('sha256', ...)`; кэш JWKS по `Cache-Control: max-age` (не меньше 5 мин, не больше 24 ч).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(auth): Google ID token verification without dependencies`.

### Task 4: Маршруты входа через Google

**Files:**
- Create: `auth/googleSignInRoutes.js`, `public/auth-google-return.html`, `public/js/auth-google-return.js`
- Modify: `server.js` (подключение рядом с `/api/auth/bootstrap-login`, :2866)
- Test: `tests/googleSignInRoutes.test.js`

**Interfaces:**
- Consumes: Task 2 `findOrCreateBySubject`, `linkSubject`; Task 3 `verify`; `identityRepo.createSession`, `identityRepo.revokeSession`, `identityRepo.listSessions`, `identityRepo.audit`, `setSessionCookie`, `requireUser` (Task 1).
- Produces: `mountGoogleSignIn(app, { clientId, redirectUri(req) → string, verifier, identities, sessions:{create, revoke, list}, setSessionCookie, readSession(req) → auth|null, audit, limiter })` и маршруты:
  - `GET /api/auth/providers` → `{ok:true, google:{enabled:true}}`.
  - `GET /api/auth/google/start?return=<path>&mode=login|link` → 302 на `https://accounts.google.com/o/oauth2/v2/auth` с `client_id`, `redirect_uri`, `response_type=id_token`, `response_mode=fragment`, `scope=openid`, `state`, `nonce`, `prompt=select_account`; ставит cookie `lp_g_state` = `<state>.<nonce>.<mode>.<base64url(return)>` (`HttpOnly; Secure; SameSite=Lax; Path=/api/auth/google; Max-Age=600`).
  - `GET /api/auth/google/callback` → отдаёт `public/auth-google-return.html` (скрипт только `/js/auth-google-return.js`, совместим с CSP `script-src 'self'`).
  - `POST /api/auth/google/finish` (same-origin JSON `{id_token, state}`) → проверка state против cookie (timing-safe), удаление cookie, `verify(id_token,{nonce})`; `mode=login` → пользователь → `createSession` → `setSessionCookie` → `{ok:true, return, created}`; `mode=link` → нужна текущая сессия (`readSession`) → `linkSubject` → `{ok:true, return, linked:true}`.
  - Коды ошибок: `GOOGLE_STATE_MISMATCH`, `GOOGLE_LINK_NEEDS_SESSION`, `IDENTITY_ALREADY_LINKED`, коды Task 3.

- [ ] **Step 0: Консоль Google** — в клиенте «LinguistPro Web» добавить redirect `http://localhost:3000/api/auth/google/callback` (Claude через Kapture; секрет не нужен).
- [ ] **Step 1: Write the failing tests** (express + заглушки `verifier`, `identities`, `sessions`):
  - `start redirects to google with fragment id_token flow`: Location начинается с `https://accounts.google.com/o/oauth2/v2/auth?`, параметры как выше, `Set-Cookie` содержит `lp_g_state=` и `SameSite=Lax`.
  - `return path is same-origin only`: для `return` из `//evil.example`, `https://evil.example/`, `/\evil`, `javascript:x` → в cookie и в ответе `finish` `return === '/library.html#cloud'`; `/index.html#studio` сохраняется.
  - `finish logs in and sets session`: правильный state → 200, `Set-Cookie: lp_session=`, `created:true` для нового `sub`.
  - `state is single-use`: второй `finish` с тем же телом → 400 `GOOGLE_STATE_MISMATCH`, `sessions.create` вызван 1 раз.
  - `link requires a session` → 401 `GOOGLE_LINK_NEEDS_SESSION`; с сессией владельца → `linked:true`, роль не меняется.
  - `learner sessions capped at 10`: 11-й вход ученика отзывает самую старую сессию (`sessions.revoke` вызван с id самой старой).
  - `finish is rate limited`: 21-й запрос за минуту → 429.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** модуль; `redirectUri(req)` = `https://linguistpro.kolosei.com/api/auth/google/callback` для прода, `http://localhost:3000/...` для `req.hostname==='localhost'`, иначе 400 `GOOGLE_HOST_UNSUPPORTED`. Лимитер `makeRateLimiter({windowMs:60_000,max:20,name:'google-signin'})`. `public/js/auth-google-return.js`: прочитать `id_token`/`state`/`error` из `location.hash`, сразу `history.replaceState` (убрать токен из адреса), POST на `/api/auth/google/finish`, затем `location.replace(return + (ok ? '?signin=ok' : '?signin_error=CODE'))` — query ставится перед `#`.
- [ ] **Step 4: Run** тесты — PASS; локально: `npm start`, открыть `http://localhost:3000/api/auth/google/start?return=/library.html%23cloud`, войти тестовым Google-аккаунтом, `GET /api/auth/me` → `role:'learner'`.
- [ ] **Step 5: Commit** `feat(auth): sign in with Google (redirect, id_token, no client secret)`.

### Task 5: Защита владельца и лимиты ученика

**Files:**
- Modify: `server.js:3154` (`/api/account/delete`), маршрут записи артефактов (тот, что вызывает `learnerArtifactsRepo.put`), `db/learnerArtifactsRepo.js` (`usageBytes`)
- Test: `tests/accountLimits.test.js`

**Interfaces:**
- Produces: `learnerArtifactsRepo.usageBytes(userId) → number` (сумма `length(payload)` живых строк); константа `LEARNER_CLOUD_QUOTA_BYTES = 200 * 1024 * 1024` (решение Claude: по замеру заменить, если у владельца больше; владелец без лимита).

- [ ] **Step 1: Write the failing tests**:
  - `owner cannot delete own account`: роль `owner` → 403 `OWNER_DELETE_FORBIDDEN`, `deleteUserData` не вызван.
  - `learner deletes own account`: роль `learner`, `{confirm:'DELETE'}` → 200, `countUserRows(id).total === 0` (через `identityRepo` на тестовой базе), строк `user_identities` нет.
  - `quota refuses overflow`: ученик с `usageBytes` = квота − 10 и запись 11 байт → 413 `CLOUD_QUOTA_EXCEEDED`, тело содержит `used`, `limit`; владелец с тем же объёмом → 200.
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** проверки в маршрутах (роль берётся из `auth.user.role`).
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `feat(auth): owner cannot self-delete; learner cloud quota`.

### Task 6: Кнопка «Войти через Google» в окне ☁ и привязка у владельца

**Files:**
- Modify: `public/js/library-ui.js:5675-5720` (`roomCloudInit`, `_cloudRender`), разметка окна ☁ в `public/library.html`, `public/js/cloud-sync.js` (`providers()`), локали `public/i18n/locales/{ru,en,he}.js`, `public/sw.js` (`CACHE_VERSION`), `?v=` в `public/index.html` и `public/library.html`
- Test: `tests/cloudSigninUi.test.js`

**Interfaces:**
- Consumes: Task 4 маршруты; `?signin=ok` / `?signin_error=CODE` после возврата.
- Produces: `CloudSync.providers() → Promise<{google:{enabled:boolean}}>`.

- [ ] **Step 1: Write the failing tests** (статические + jsdom по образцу соседних UI-тестов):
  - окно ☁ без сессии: первая кнопка — `#roomCloudGoogle` со ссылкой `/api/auth/google/start?return=%2Flibrary.html%23cloud&mode=login`; поле секрета владельца внутри `<details id="roomCloudOwnerLogin">`, по умолчанию свёрнуто.
  - при сессии владельца без связи — кнопка `#roomCloudGoogleLink` (`mode=link`); со связью — подпись «Google привязан».
  - `?signin=ok` при загрузке → окно ☁ открывается, вызывается `_cloudRunSync(false)`, параметр убирается из адреса.
  - `?signin_error=GOOGLE_STATE_MISMATCH` → сообщение из ключа локали `room.cloud.google.error.state`, остальные коды → `room.cloud.google.error.generic`.
  - все новые ключи есть в `ru`, `en`, `he`; замок локалей обновлён (`--write-lock`).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement**; кнопку Google показывать только если `providers().google.enabled`. Студия уже ведёт за входом на `library.html#cloud` — проверить, что лестница Студии подхватывает нового пользователя.
- [ ] **Step 4: Run** `npm test` — PASS; глазами через `shots.js` (память) — окно ☁ на телефоне и ПК, RU/HE, светлая/тёмная тема.
- [ ] **Step 5: Commit** `feat(room): sign in with Google in the cloud dialog; owner can link Google`.

### Task 7: Страницы конфиденциальности и условий, публикация в Google

**Files:**
- Create: `public/privacy.html`, `public/terms.html` (RU + EN на странице, стиль существующих статических страниц)
- Modify: ссылки на них в окне ☁ (Task 6) и в подвале главной
- Test: `tests/legalPages.test.js`

- [ ] **Step 1: Write the failing test**: обе страницы существуют, отдаются сервером со статусом 200 (express static), на `privacy.html` упомянуты: хранится только идентификатор Google (`sub`) и синхронизируемые данные; почта и имя не хранятся; удаление аккаунта стирает всё; как связаться — через страницу проекта (без личной почты в репозитории).
- [ ] **Step 2: Run** — FAIL.
- [ ] **Step 3: Implement** страницы.
- [ ] **Step 4: Run** — PASS.
- [ ] **Step 5: Commit** `docs(site): privacy and terms pages for Google sign-in`.

### Task 8: Выпуск и живая проверка

- [ ] **Step 1:** bump версии приложения, `?v=`, `CACHE_VERSION`; `npm test` — PASS целиком.
- [ ] **Step 2:** проверка диска прода, `coolify-db` healthy, уборка старого образа и кэша сборки (память) — затем один коммит выпуска и один пуш; дождаться деплоя, сверить живую версию.
- [ ] **Step 3:** консоль Google (Claude через Kapture): Branding — главная `https://linguistpro.kolosei.com/`, `…/privacy.html`, `…/terms.html`, домен `kolosei.com`; Audience — добавить тестовым пользователем аккаунт владельца. **«Publish app» — только после подтверждения владельца.**
- [ ] **Step 4:** живая проверка на проде под тестовым Google-аккаунтом: вход → `role:'learner'` → синхронизация своего текста → `403 ROLE_FORBIDDEN` на `/api/agent/plan` и на владельческих маршрутах Новостей/Медиатеки (создание ключа редактора) → удаление аккаунта → `countUserRows=0`. Вход владельца по секрету работает как прежде, участник группы читает группу.
- [ ] **Step 5:** обновить статус в спеке (§6 → SHIPPED с версией) и память проекта.
