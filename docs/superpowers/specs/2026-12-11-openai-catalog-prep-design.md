# Подготовка коннектора к каталогу OpenAI (ChatGPT plugins)

Дата: 2026-12-11. Утверждено владельцем («Утверждаю такой состав»). Выпуск 3.11.987.

## Зачем

Коннектор «LinguistPro — заказы» работает у владельца в режиме разработчика ChatGPT. Цель — подать его в каталог
плагинов ChatGPT, чтобы любой человек мог подключить своего ассистента. Проверка OpenAI требует того, чего у нас нет:
входа по логину и паролю для проверяющего, подтверждения домена, страницы поддержки, сценариев проверки, пакета ZIP.

## Требования OpenAI (прочитаны 2026-12-11, developers.openai.com/apps-sdk/deploy/submission и app-submission-guidelines)

- Подача — ZIP: корневые `plugin.json` (настройки в `extensions.com.openai`) и `mcp.json` (один удалённый сервер,
  `auth.type: "oauth"`, `client.mode: "dcr"`, `authorizationUrl`, `tokenUrl`, `registrationUrl`). Без секретов, без хуков.
- Подтверждение домена: `https://<host>/.well-known/openai-apps-challenge` отдаёт ровно токен простым текстом.
  Токен выдаётся в кабинете («Connect MCP server»).
- Обязательны `privacyPolicyURL`, `termsOfServiceURL`, `supportURL`, `websiteURL` (HTTPS), `review.demo_recording_url`,
  ровно 5 положительных (`description, prompt, tools_triggered, expected_behavior`) и 3 отрицательных (`description, prompt`)
  сценария, иконка (квадрат ≥ 48 px), `displayName` ≤ 30, `shortDescription` ≤ 30, `longDescription` ≤ 4000.
- Демо-аккаунт с примерами данных: логин и пароль, без MFA, кодов из почты, магических ссылок. Вводится в форме
  «Review details» кабинета, не в ZIP.
- Пометки инструментов: `destructiveHint: true` для удаления, **перезаписи**, отмены; обратимость не довод.
  `openWorldHint: false` для своего ограниченного аккаунта.
- Без «MCP»/«Plugin» в имени; аудитория 13+; минимум данных; честная политика (что, зачем, кому, сколько хранится, как удалить).

## Решения

1. **Вход для проверки.** Новый модуль `auth/demoReviewLogin.js`: `POST /api/auth/demo-login {login, password}`.
   Включён, только если в окружении заданы `DEMO_REVIEW_LOGIN` и `DEMO_REVIEW_PASSWORD` (пароль ≥ 16 символов);
   иначе 404. Сравнение timing-safe; ограничение 10 попыток в минуту с IP и общий счётчик неудач (после 20 неудач
   за 15 минут — 429). Пользователь фиксированный: `u_demo_review`, роль `learner`, создаётся при первом входе.
   Сессия — `identityRepo.createSession` (метка «Review»), согласие на облако — тот же `cloudConsent.ensure`, что у Google.
   `GET /api/auth/providers` дополнительно отдаёт `demo: { enabled }`.
   Страница `/review-login.html?return=<path>` — форма логин/пароль (ru/en), возврат через `safeReturn`.
   Ссылка «Вход для проверки» видна только при `demo.enabled` — на странице согласия ассистента и в окне ☁ Зала.
   *Почему не провайдер в `user_identities`:* CHECK разрешает только `google`; фиксированный id без миграции проще.
2. **Пример данных.** При входе демо-аккаунта, если у него нет ни одного заказа ассистента, сервер собирает один
   готовый материал из файла `assistant/demo/sample-material.json` через те же `createMaterial → submitPart → finishOrder`.
   Ошибка засева не мешает входу.
3. **Подтверждение домена.** `GET /.well-known/openai-apps-challenge` → `OPENAI_APPS_CHALLENGE` из окружения,
   `text/plain`, без кэша; не задан — 404. Владелец задаёт переменную в Coolify и перезапускает без пуша.
4. **Поддержка.** `/support.html` (ru/en): что это, как подключить, частые вопросы, связь peter@kolosei.com.
5. **Политика и условия.** В `/privacy.html` раздел «ИИ-ассистент»: что получает ассистент (тексты заказов, строки
   материала для правки, ничего иного), что хранит сервер (заказы, части, журнал событий, хэши токенов подключения),
   что ассистент (ChatGPT и др.) обрабатывает по своей политике, срок хранения — пока жив аккаунт, удаление — вместе с
   аккаунтом или отключением; связь — peter@kolosei.com. В `/terms.html` — пункт об ассистенте и та же связь.
   Дата «Действует с 11 декабря 2026».
6. **Пометки инструментов.** `destructiveHint: true` у `decline_order`, `submit_correction`, `finish_order`
   (правка перезаписывает материал человека); `readOnlyHint` только у `order_status`; `openWorldHint: false` у всех.
7. **Текст согласия** называет всё, что теперь умеет ассистент: заказы с сайта, материалы из чата, правки материалов.
8. **Ошибка облака** (`CLOUD_CONSENT_REQUIRED`/`CLOUD_RECONSENT_REQUIRED`) ведёт на `/library.html#cloud`, не на `/assistant.html`.
9. **Пакет.** `catalog/openai/`: `plugin.json`, `mcp.json`, `assets/logo.png` (из иконки PWA 512), `README.md`
   (тексты ru/en, сценарий видео, что ввести в «Review details»), скрипт `scripts/build-openai-plugin-zip.js`
   собирает `catalog/openai/dist/linguistpro-orders.zip` (dist в .gitignore).
   Имя: «LinguistPro» (displayName), shortDescription «Hebrew study tables from chat».

## Вне объёма

Отправка в кабинете и принятие условий (владелец), запись видео (владелец), YouTube, аудио.
