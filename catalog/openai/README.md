# LinguistPro: пакет для каталога плагинов ChatGPT

Проект: [docs/superpowers/specs/2026-12-11-openai-catalog-prep-design.md](../../docs/superpowers/specs/2026-12-11-openai-catalog-prep-design.md).
Обновление 1.2.1 для существующей [карточки ChatGPT](https://chatgpt.com/plugins/plugin_asdk_app_6b1c03877ff0819196088765f24a56bc). Сохраняем идентификатор linguistpro, адрес сервера и OAuth. [Правила обновлений OpenAI](https://developers.openai.com/plugins/deploy/submission) проверены 22 декабря 2026 г.

## Обновление опубликованного плагина

1. В Plugins → LinguistPro → MCP проверить подключение и Rescan. Сверить доступность каждого инструмента. Ожидаются 33 инструмента assistant/mcp.js и 9 из mediaqueue/mentorTools.js при tools(false). Права редактора не добавлять. Сканирование может обновить публичные инструменты до выпуска новой карточки.
2. Запустить node --test tests/openaiPluginPackage.test.js tests/assistantMcp.test.js tests/mentorArchive.test.js tests/mentorHandoffPrivate.test.js. Эти тесты проверяют контракт и изолированные сценарии. Для живого теста нужны отдельные учебные данные. Никогда не отклонять настоящие заказы ради проверки. При отсутствии плейлиста проверить пустой список и сообщение о необходимости открыть доступ.
3. Для загрузки черновика без записи использовать node scripts/build-openai-plugin-zip.js --draft. Для подачи приложить доступную проверяющему запись. В существующей карточке выбрать Upload new version, проверить название, значок, русские примеры, замечания, импорт материалов и доступность инструментов. Переводы хранятся в translations.json вне ZIP. В версии 1.2.0 они находились в publication.translations. У одобренной 1.2.0 публикация вернула HTTP 400 Invalid plugin bundle без указания поля. В 1.2.1 сокращены описания и примеры, а JSON использует экранирование Unicode, как в 1.0.1. Причина ошибки 1.2.0 неизвестна.
4. Перед отправкой сверить фактическое поведение с обещаниями в карточке. Не заявлять недоступные функции. После одобрения опубликовать пакет на прежней странице и проверить подключение нового пользователя.

## Состав

| Файл | Что это |
|---|---|
| `plugin.json` | Описание для каталога, адреса, 5 + 3 сценария проверки, заметки к выпуску |
| `mcp.json` | Один сервер `https://linguistpro.kolosei.com/mcp/assistant`, OAuth с динамической регистрацией клиента |
| `assets/logo.png` | Иконка 512×512 (вариант 03, исходник assets/logo.svg) |
| `../../public/review/sample-photo.png` | Фото с ивритом для сценария 3 |

Сборка ZIP (ссылка на видео подставляется при сборке):

```
node scripts/build-openai-plugin-zip.js --video https://…
```

Результат будет в `catalog/openai/dist/linguistpro.zip` (в git не попадает).

## Первичная регистрация и подготовка проверки

1. **Переменные окружения в Coolify.** Вписать, затем перезапустить приложение (пуш не нужен):
   - `DEMO_REVIEW_LOGIN`: логин проверяющего, любой;
   - `DEMO_REVIEW_PASSWORD`: пароль не короче 16 символов. Пока его нет, вход для проверки выключен (404).
2. **Проверка входа.** Открыть `https://linguistpro.kolosei.com/review-login.html` и войти. В Зале появится пример «Утро в городе (пример)».
3. **Организация.** Проверить, что она подтверждена: platform.openai.com → Settings → Organization → General → Verification.
4. **Загрузка.** Загрузить ZIP в Plugins dashboard и выбрать организацию и проект. В «Connect MCP server» появится токен подтверждения домена.
5. **Подтверждение домена.** Вписать токен в Coolify как `OPENAI_APPS_CHALLENGE` и перезапустить. Убедиться, что `https://linguistpro.kolosei.com/.well-known/openai-apps-challenge` отдаёт ровно этот токен, и нажать проверку в кабинете.
6. **Review details** (форма кабинета, не ZIP):
   - Логин и пароль: те, что в шаге 1.
   - Как войти: «On the LinguistPro consent page press “Reviewer sign-in” (under the Google button) and enter the login and password. To open a material link signed out, use ☁ → “Reviewer sign-in” in the Reading Room.»
   - Пример данных: материал «Утро в городе (пример)» в аккаунте. Он нужен для сценария 5. Сценарий 1
     использует свой двухстрочный личный урок с вымышленной библиографией: после предпросмотра подтвердите
     раскладку на сайте, затем попросите проверить статус. Уроки других пользователей не нужны.
7. **Видео.** Записать по сценарию ниже и выложить так, чтобы проверяющий мог открыть (YouTube «по ссылке» или Google Drive «всем, у кого есть ссылка»). Собрать ZIP с `--video` и загрузить заново.
8. **Отправка.** Пройти проверки кабинета, отправить на проверку и принять условия OpenAI. Это делает только владелец.

## Сценарий видео (2–3 минуты, ChatGPT на компьютере или телефоне)

1. Настройки ChatGPT → Плагины: подключить LinguistPro. Откроется страница согласия: войти, показать список «Сможет / Не сможет», нажать «Разрешить».
2. В чате вставить две строки иврита из сценария 1: «Make a LinguistPro study material from this Hebrew text: …». Показать вызовы create_material → submit_part → finish_order и ссылку.
3. Открыть ссылку: Читальный зал, таблица с огласовкой, транскрипцией, переводом. Нажать на слово и показать его перевод.
4. Приложить `sample-photo.png`: «Turn the Hebrew in this photo into a LinguistPro material». Показать ссылку и пометку «распознан с фото».
5. В материале нажать «Попросить ассистента» и описать правку. В чате написать «Do my LinguistPro orders». Показать, что правка применилась и её можно отменить в «Правках ассистента».
6. Страница «Мой ИИ-ассистент» → «Отключить»: доступ отозван.

## Заметки

- Категория `Education & Research` — из списка кабинета (Productivity, Creativity, Developer Tools, Business & Operations, Data & Analytics, Communication, Education & Research, Security, Finance, Healthcare, Travel, Entertainment, Other). Слов о цене («free», подписки, скидки) в описании быть не должно — кабинет их помечает.
- `developerName` должен совпадать с подтверждённой личностью (Developer identity) организации. Если кабинет покажет другое имя, исправить в `plugin.json`.
- Имена и пометки инструментов сверять с assistant/mcp.js и mediaqueue/mentorTools.js. Выпуск карточки и публикация инструментов проверяются отдельно.
