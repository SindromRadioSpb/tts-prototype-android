# Команды и production-навигация

Перенесено из CLAUDE.md 2026-09-13. Открывай команды для нужной проверки, production-раздел — только при подготовке или проверке разрешённого релиза. Описание инфраструктуры является снимком; живое состояние нужно проверять перед операцией.

## Ключевые команды (npm)
```
npm start                # node server.js
npm run start:all        # scripts/start_all.ps1 (всё окружение)
npm test                 # scripts/test-unit.js: все tests/*.test.* рекурсивно, изолированное хранилище
npm run test:api-smoke           # smoke API
npm run test:tts-browser-smoke   # smoke TTS в браузере
npm run db:migrate / db:backup / db:restore / db:integrity
npm run build:morphology[:basic|:full]   # сборка морфологии
npm run smoke:morph / smoke:quiz / smoke:crosstext  # доменные smoke-наборы
npm run smoke:reader-morph        # Зал: морфология-на-тапе (honesty/homograph-gate)
npm run smoke:reader-morph:audit  # Зал: precision-аудит резолвера vs Dicta-silver (R10 measure-before-code)
npm run smoke:ingest              # Студия: инжест-эндпоинты (SSRF-guard/валидация, детерминированный офлайн-гейт)
npm run smoke:studio-chunks       # Студия: чанк-таблица + тайминг караоке (10 сценариев, fault-инъекция)
npm run smoke:text-card           # Экспорт/импорт карточки text-card-v1/v2 (33 проверки против живой БД)
npm run smoke:ingest-slice-live   # ЖИВОЙ гейт длинного ASR (--file=<mp3> [--subs=<эталон>] [--dry]); ключ INGEST_SMOKE_GEMINI_KEY
npm run pwa:icons                # генерация PWA-иконок
npm run tts:models:check         # проверка TTS-моделей/чексумм
```


## Продакшн-деплой

По указанию владельца (2026-10-23) перед каждым деплоем проверяй свободное место, текущие сборки и Docker inventory; выполняй безопасную очистку неиспользуемого build cache, когда нет активной сборки. Дополнение владельца (2026-10-24, местная дата): безопасную очистку разрешено выбирать и выполнять самостоятельно без повторного запроса. В этой области допустимы build cache и проверенные точные ID неиспользуемых старых образов приложения; сохраняй текущий runtime, последний рабочий rollback, все контейнеры, volumes, БД и backups. Перед удалением образа проверь отсутствие ссылок из любых контейнеров и активных сборок; удаляй только выбранные exact ID, без force и широкого system prune. Данные и backups в разрешение не входят. После очистки и сборки повторно проверяй сохранность retention set, место и health. Нулевой build cache означает, что в этой области очищать нечего.

**Автоуборка после выпусков (2026-12-15):** ежечасный root-cron `/etc/cron.d/linguistpro-docker-cleanup` запускает `/opt/linguistpro-docker-release-cleanup.sh <app-image-repo> --apply` (копия в репо: `scripts/docker-release-cleanup.sh`, без `--apply` — только план). Удаляет весь build cache и образы приложения, на которые не ссылается ни один контейнер, кроме самого нового из них (откат); пока идёт сборка (контейнер coolify-helper или процесс docker build) — ничего не делает. Лог: `journalctl -t linguistpro-docker-cleanup` / syslog. Ручная очистка перед пушем обычно уже не нужна, но проверка места остаётся.

Cold build 3.11.815 показал, что прежних ≥4 GiB available недостаточно: при старте с 4.21 GiB распаковка временно довела available до нуля. Для текущего размера образа следующий runtime push требует ≥6 GiB available как исходного capacity gate (свежие inventory, оценка пика и отсутствие другой сборки обязательны). Если cache пуст и места меньше, сначала согласованный точный набор старых images либо расширение диска; не использовать системный резерв root как плановый запас. См. O-055 и [результаты первого этапа](../planning/MATERIAL_COLD_OPEN_STABILITY.md). Документационный `[skip cd]` push не требует сборки.

Squash-слияние: всегда передавай своё описание (`gh pr merge --squash --body "…"`). Иначе GitHub складывает туда заголовки всех коммитов ветки, и один прежний `[skip cd]` отменяет сборку: так 3.11.1155 попал в `main`, а на сайт не ушёл. После слияния проверь, что в очереди Coolify появилась сборка.

**URL:** `https://linguistpro.kolosei.com`\
**Инфраструктура:** Hetzner CX23 (4 vCPU / 8 GB RAM, Falkenstein DE), Coolify, Traefik + Let's Encrypt\
**Деплой:** git push в `main` → GitHub webhook → Coolify автосборка Docker (Dockerfile в корне)\
**Данные:** Docker volume `<DOCKER_VOLUME>` → `/app/data` в контейнере\
**Бэкап:** `<BACKUP_SCRIPT>` → `<BACKUP_DIR>` ежедневно в 03:00 UTC (14 дней)\
**Мониторинг:** UptimeRobot → `https://linguistpro.kolosei.com/healthz`, алерты на `<OWNER_EMAIL>`\
**Ресурсы контейнера:** CPU 1.5 cores, RAM hard limit 1536 MB\
**SSH:** `ssh -i ~/.ssh/<SSH_KEY> <SSH_USER>@<PROD_IP>`\
**Coolify UI:** `http://<PROD_IP>:8000` — ⚠ ограничить VPN/allowlist + HTTPS\

> 🔒 Конкретные координаты прод-хоста (IP, SSH-ключ, имя volume, slug, admin-URL) — в `.claude/PROD_OPS_PRIVATE.md` (gitignored, не публикуется).\

> ⚠ Данные пользователей (библиотека, прогресс) хранятся в браузере (OPFS), не на сервере.\
> На сервере только research-когорты (`/app/data/research/`) и TTS audio-кэш (`/app/data/audio/`).
